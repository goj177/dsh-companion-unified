import {isPlainObject} from './contracts.mjs'

const sourceType='native_optional_module'
export const tiebaModerationModuleId='tieba_moderation'
const managedModules={
  qq:{title:'QQ',description:'提供 QQ 会话、连接与回复。',section:'platforms/qq'},
  tieba:{title:'贴吧',description:'提供贴吧收件、浏览和自动回复。',section:'platforms/tieba'},
  [tiebaModerationModuleId]:{title:'贴吧-吧务管理',description:'提供吧规、处罚和吧务黑名单管理。',
    parent_id:'tieba',section:'platforms/tieba/moderation'},
  bilibili:{title:'B 站',description:'提供 B 站浏览、评论和私信。',section:'platforms/bilibili'},
  appearance:{title:'主题外观',description:'提供可切换的界面主题。',section:'modules/appearance'},
}
export const optionalModuleIds=Object.freeze(Object.keys(managedModules))
export const channelModuleIds=Object.freeze(['qq','tieba','bilibili'])
const operations=new Set(['install','uninstall'])
const statePrefix=id=>'optional-module:'+id+':'

export function previousTiebaModerationStatus(bundles){
  if(!Array.isArray(bundles))return null
  const bundle=bundles.find(row=>row?.name==='dsh-tieba-moderation')
  if(!bundle||bundle.availability==='missing')return null
  if(bundle.error||!['installation','profile'].includes(bundle.availability))return null
  return typeof bundle.enabled==='boolean'?(bundle.enabled?'enabled':'disabled'):null
}

function stateOf(store,id){
  const row=store.db.prepare(`SELECT event_key,metadata_json FROM journal_events
    WHERE event_key GLOB ? AND source_type=? AND platform='harness' AND visibility='owner'
      AND direction='internal' AND status='recorded' ORDER BY rowid DESC LIMIT 1`).get(statePrefix(id)+'*',sourceType)
  if(!row){
    const installed=id!==tiebaModerationModuleId
    return {installed,enabled:installed,revision:0}
  }
  try{
    const state=JSON.parse(row.metadata_json)
    if(isPlainObject(state)&&Object.keys(state).length===3&&typeof state.installed==='boolean'&&typeof state.enabled==='boolean'&&
      (state.installed||!state.enabled)&&Number.isSafeInteger(state.revision)&&state.revision>0&&
      row.event_key===statePrefix(id)+state.revision)return state
  }catch{}
  return null
}

export function nativePlatformDocument(store,id,settings=store.getDocument('settings')?.value){
  const row=store.getDocument(settings?.platform_document_ids?.[id]??id)
  return row?.type==='platform_settings'&&row.value.platform===id?row:null
}

// Older rows retain both flags. Only an active selection is installed in the
// current catalog; a former paused module still keeps all of its native data.
const selected=state=>state?.installed===true&&state.enabled===true

export function nativeModuleInstalled(store,id){
  return Object.hasOwn(managedModules,id)&&selected(stateOf(store,id))&&
    (!channelModuleIds.includes(id)||nativePlatformDocument(store,id)?.value.enabled===true)
}

export const nativeModuleActivationEnabled=nativeModuleInstalled

export function nativeModuleEnabled(store,id){
  if(!nativeModuleInstalled(store,id))return false
  if(id==='appearance')return true
  if(id===tiebaModerationModuleId)return nativeModuleEnabled(store,'tieba')
  return store.getDocument('settings')?.value.enabled!==false
}

function writeState(store,id,state){
  store.appendJournalEvent({
    event_key:statePrefix(id)+state.revision,event_type:'log',platform:'harness',visibility:'owner',direction:'internal',
    status:'recorded',source_type:sourceType,source_at:store.now(),text:'',metadata:state,
  })
}

export function needsLegacyTiebaModerationMigration(store){
  return !store.readOnly&&stateOf(store,tiebaModerationModuleId)?.revision===0
}

export function adoptLegacyTiebaModeration(store,status,{holder_id,now}){
  if(status!=='enabled'&&status!=='disabled')return
  store.transaction(()=>{
    if(!needsLegacyTiebaModerationMigration(store))return
    const lease=store.getDocument('runtime-lease:channels')
    if(lease?.type!=='runtime_lease'||lease.value.holder_id!==holder_id||lease.value.lease_until<=now)return
    const enabled=status==='enabled'
    writeState(store,tiebaModerationModuleId,{installed:enabled,enabled,revision:enabled?2:1})
  })
}

/** Called inside fresh installation initialization, before its transaction commits. */
export function seedFreshOptionalModules(store){
  for(const id of optionalModuleIds)writeState(store,id,{installed:false,enabled:false,revision:1})
}

export class NativeChannelModules{
  constructor({store,writable=()=>true}){
    this.store=store
    this.writable=writable
  }

  #available(value,document,id){
    return value!==null&&(!channelModuleIds.includes(id)||typeof document?.value.enabled==='boolean')
  }

  list(){
    const {store}=this,settings=store.getDocument('settings')?.value
    return optionalModuleIds.map(id=>{
      const state=stateOf(store,id),document=channelModuleIds.includes(id)?nativePlatformDocument(store,id,settings):null
      const available=this.#available(state,document,id),installed=available&&selected(state)&&document?.value.enabled!==false
      const status=!available?'unavailable':installed?'enabled':'not_installed'
      return {id,...managedModules[id],kind:'managed',managed:true,revision:(state?.revision??0)+(document?.revision??0),
        editable:available&&!store.readOnly&&this.writable(),installed,enabled:installed,status,
        active:installed&&(id===tiebaModerationModuleId?nativeModuleEnabled(store,'tieba'):id==='appearance'||settings?.enabled!==false)}
    })
  }

  change({id,operation,expected_revision}){
    const {store}=this
    if(typeof id!=='string'||!Object.hasOwn(managedModules,id)||!operations.has(operation)||!Number.isSafeInteger(expected_revision)||expected_revision<0)
      throw new Error('模块操作参数无效')
    if(store.readOnly||!this.writable())throw Object.assign(new Error('当前实例无法管理模块'),{httpStatus:503})
    return store.transaction(()=>{
      const state=stateOf(store,id),document=channelModuleIds.includes(id)?nativePlatformDocument(store,id):null
      if(!this.#available(state,document,id))throw new Error('此模块当前不可管理')
      if(state.revision+(document?.revision??0)!==expected_revision)throw new Error('模块版本冲突，请刷新后再操作')
      const installed=operation==='install'
      if(id===tiebaModerationModuleId&&installed&&!nativeModuleInstalled(store,'tieba'))throw new Error('请先安装贴吧模块')
      const installationChanged=installed!==state.installed||installed!==state.enabled
      const settingsChanged=!!document&&installed!==document.value.enabled
      if(installationChanged)writeState(store,id,{installed,enabled:installed,revision:state.revision+1})
      if(settingsChanged)store.putDocument({id:document.id,type:document.type,schema_id:document.schema_id,
        schema_version:document.schema_version,expected_revision:document.revision,value:{...document.value,enabled:installed}})
      return {changed:installationChanged||settingsChanged,document_id:document?.id}
    })
  }
}
