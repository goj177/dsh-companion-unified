import {isPlainObject} from './contracts.mjs'

const SOURCE='native_workflow_control'
const CHANNELS=['qq','bilibili','tieba','activity']
const OFFLINE_TOOLS='offline_tools'
const PUBLIC_TOOLS='public_tools'
export const ORIGIN_REMINDER_BIND_COMMAND='将当前会话设为延期提醒会话'
export const isOriginReminderSessionId=value=>typeof value==='string'&&/^(?:session-)?[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/u.test(value)
const MAX_TIME=8_640_000_000_000_000
const epoch=value=>Number.isSafeInteger(value)&&value>0&&value<=MAX_TIME

function startupSettings(options){
  const channels=Object.fromEntries(CHANNELS.map(channel=>[channel,options.channelControl?.[channel]??null]))
  channels.tieba=options.tiebaTestAfter===undefined?null:{since:options.tiebaTestAfter,thread:options.tiebaTestThread??null}
  return {revision:0,enabled:options.enabled===true,enabled_at:null,channels}
}

function verifySettings(value){
  if(!isPlainObject(value)||!Number.isSafeInteger(value.revision)||value.revision<1||typeof value.enabled!=='boolean'||
    (value[PUBLIC_TOOLS]!==undefined&&typeof value[PUBLIC_TOOLS]!=='boolean')||
    (value[OFFLINE_TOOLS]!==undefined&&typeof value[OFFLINE_TOOLS]!=='boolean')||
    (value.enabled_at!==undefined&&value.enabled_at!==null&&!epoch(value.enabled_at))||
    !isPlainObject(value.channels)||Object.keys(value.channels).length!==CHANNELS.length||
    CHANNELS.some(channel=>!Object.hasOwn(value.channels,channel)))throw new Error('本机工作流配置无法核验')
  for(const channel of CHANNELS){
    const selection=value.channels[channel]
    if(selection===null)continue
    if(channel!=='tieba'&&epoch(selection))continue
    if(channel==='tieba'&&isPlainObject(selection)&&epoch(selection.since)&&
      (selection.thread===null||typeof selection.thread==='string'&&/^[1-9]\d{0,99}$/.test(selection.thread)))continue
    throw new Error('本机工作流渠道配置无法核验')
  }
  const target=value.origin_reminder
  if(target!==undefined&&target!==null&&(!isPlainObject(target)||!isOriginReminderSessionId(target.session_id)||
    !Number.isSafeInteger(target.revision)||target.revision<0||target.revision>value.revision))
    throw new Error('本机延期提醒会话配置无法核验')
  return value
}

/** Uses an owner-only native journal row so older runtimes and existing data
 * exports can keep the settings without new main-database schema or secrets. */
export class NativeWorkflowControls{
  constructor({store,startup,now=Date.now}){
    this.store=store
    this.startup=startup
    this.now=now
    this.initial=startupSettings(startup)
    this.refresh()
  }

  refresh(){
    try{
      const row=this.store.db.prepare(`SELECT metadata_json FROM journal_events WHERE event_key GLOB 'workflow-control:*' AND source_type=?
        AND platform='harness' AND visibility='owner' AND direction='internal' AND status='recorded'
        ORDER BY rowid DESC LIMIT 1`).get(SOURCE)
      this.value=row?verifySettings(JSON.parse(row.metadata_json)):this.initial
      this.readable=true
    }catch{
      this.value=startupSettings({enabled:false})
      this.readable=false
    }
    return this.value
  }

  status({active=false,editable=false,platforms={}}={}){
    const {revision,enabled,channels}=this.value,now=this.now(),target=this._originReminderSelection()
    return {revision,enabled,active,editable:editable&&this.readable,compare_available:this.startup.allowCompare===true,
      public_tools:{enabled:this.value[PUBLIC_TOOLS]===true,active:active&&this.value[PUBLIC_TOOLS]===true},
      offline_tools:{enabled:this.value[OFFLINE_TOOLS]===true,active:active&&this.value[OFFLINE_TOOLS]===true},
      origin_reminder:{configured:!!target,active:!!target&&active,source:target?(this.value.origin_reminder===undefined?'startup':'local'):'unset'},
      channels:Object.fromEntries(CHANNELS.map(channel=>{
        const selection=channels[channel],since=this.since(channel)
        return [channel,{enabled:since!==null,active:active&&since!==null&&since<=now&&platforms[channel]===true,since,
          ...(channel==='tieba'&&selection?{scope:selection.thread?'fixed':'all'}:{})}]
      }))}
  }

  since(channel){
    const selection=this.value.channels[channel],at=channel==='tieba'?selection?.since:selection
    return epoch(at)?Math.max(at,this.value.enabled_at??0):null
  }

  _originReminderSelection(){
    if(!this.readable)return null
    if(this.value.origin_reminder!==undefined)return this.value.origin_reminder
    return this.startup.originReminderSession?{session_id:this.startup.originReminderSession,revision:0}:null
  }

  originReminderSelection(){
    this.refresh()
    return this._originReminderSelection()
  }

  bindOriginReminder({expected_revision,session_id}){
    if(!isOriginReminderSessionId(session_id))throw new Error('延期提醒需要已核验的本机私有会话')
    this._update(expected_revision,(current,revision)=>{
      const selected=this._originReminderSelection()
      if(current.origin_reminder?.session_id===session_id)return null
      // Claiming the existing startup destination preserves its already scheduled reminders.
      return {...current,origin_reminder:{session_id,revision:selected?.session_id===session_id?selected.revision:revision}}
    })
  }

  _update(expected_revision,update){
    if(!Number.isSafeInteger(expected_revision)||expected_revision<0)throw new Error('工作流设置版本无效')
    this.value=this.store.transaction(()=>{
      const current=this.refresh()
      if(!this.readable)throw new Error('本机工作流配置无法核验')
      if(expected_revision!==current.revision)throw new Error('工作流设置版本冲突，请刷新后再改')
      const now=this.now(),revision=current.revision+1
      if(!epoch(now))throw new Error('工作流设置无法核验保存时间')
      const changed=update(current,revision,now)
      if(!changed)return current
      const next={...changed,revision}
      this.store.appendJournalEvent({event_key:'workflow-control:'+revision,event_type:'log',platform:'harness',
        visibility:'owner',direction:'internal',status:'recorded',source_type:SOURCE,source_at:now,text:'',metadata:next})
      return next
    })
  }

  set({expected_revision,key,enabled}){
    if(key==='origin_reminder'&&enabled===false){
      this._update(expected_revision,current=>current.origin_reminder===null?null:{...current,origin_reminder:null})
      return
    }
    if((key===OFFLINE_TOOLS||key===PUBLIC_TOOLS)&&typeof enabled==='boolean'){
      this._update(expected_revision,current=>(current[key]===true)===enabled?null:{...current,[key]:enabled})
      return
    }
    if(typeof enabled!=='boolean'||(key!=='enabled'&&!CHANNELS.includes(key)))throw new Error('工作流开关参数无效')
    this._update(expected_revision,(current,_revision,now)=>{
      if((key==='enabled'?current.enabled:current.channels[key]!==null)===enabled)return null
      const next={...current,channels:{...current.channels}}
      if(key==='enabled'){
        next.enabled=enabled
        if(enabled)next.enabled_at=now
      }
      else if(!enabled)next.channels[key]=null
      else if(key==='tieba')next.channels.tieba={since:now,thread:this.initial.channels.tieba?.thread??null}
      else next.channels[key]=now
      return next
    })
  }
}
