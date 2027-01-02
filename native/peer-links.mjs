import {randomUUID} from 'node:crypto'
import {digest} from './memory-rules.mjs'
import {nativeModuleEnabled} from './channel-modules.mjs'

const labels={tieba:'贴吧',bilibili:'B站',qq:'QQ'}
const operations={'确认同一熟人':'link','解除熟人关联':'unlink','查看熟人关联':'show'}
const source='native_peer_link'
const prefix=id=>'peer-link:'+digest(id)+':'
const key=row=>JSON.stringify([row.namespace,row.platform_uid,row.id,row.entity_id])
const token=row=>digest(key(row))

// There is no model tool for this command. The host additionally checks the
// committed single owner message and the private primary workspace session.
export function peerLinkCommand(text){
  if(typeof text!=='string'||text.length>200)return null
  const match=/^(确认同一熟人|解除熟人关联|查看熟人关联)[ \t]+(.+)$/u.exec(text.trim())
  if(!match)return null
  const op=operations[match[1]],parts=match[2].split(/[ \t]+/u)
  const accounts=parts.map(part=>{
    const m=/^(贴吧|B站|QQ)[:：]([1-9]\d{0,29})$/iu.exec(part)
    if(!m)return null
    return {namespace:m[1]==='贴吧'?'tieba':m[1].toUpperCase()==='QQ'?'qq':'bilibili',uid:m[2]}
  })
  if(accounts.some(a=>!a)||accounts.length>3||new Set(accounts.map(a=>a.namespace)).size!==accounts.length||
    (op==='link'?accounts.length<2:accounts.length!==1))return {op:'invalid'}
  return {op,accounts}
}

function latest(store,id){
  const start=prefix(id)
  const row=store.db.prepare(`SELECT metadata_json FROM journal_events WHERE event_key>=? AND event_key<?
    AND source_type=? AND direction='internal' AND visibility='owner' AND platform='harness'
    ORDER BY rowid DESC LIMIT 1`).get(start,start+'~',source)
  if(!row)return null
  const value=JSON.parse(row.metadata_json)
  if(value.operation==='unlink')return null
  if(value.operation!=='link'||typeof value.group!=='string'||!Array.isArray(value.members)||
    value.members.length<2||value.members.length>3||!value.members.some(m=>m.id===id))throw Error('熟人关联记录无效')
  return value
}
function currentMember(store,member){
  const identity=store.db.prepare("SELECT namespace,platform_uid FROM platform_identities WHERE id=? AND role='person'").get(member.id)
  if(!identity)return null
  const row=store.getPlatformIdentity(identity.namespace,identity.platform_uid)
  return token(row)===member.token?row:null
}
function person(store,row){
  if(row?.role!=='person'||!Object.hasOwn(labels,row.namespace))return false
  const entity=store.getEntity(row.entity_id)
  return entity?.kind==='person'&&!entity.metadata?.owner_confirmed&&
    !store.db.prepare("SELECT 1 FROM platform_identities WHERE entity_id=? AND role<>'person' LIMIT 1").get(row.entity_id)
}

// Bindings supplement existing exact global identities. Never change an
// account's entity, permissions, moderator powers or historical evidence.
export function linkedPeers(store,context){
  const {platform,actor_uid,actor_entity_id}=context
  if(!actor_uid||!actor_entity_id||!Object.hasOwn(labels,platform))return []
  const settings=store.getDocument('settings')?.value
  if(settings?.familiarity?.sharing==='platform'||settings?.memory?.enabled===false||context.read_memory===false)return []
  const current=store.getPlatformIdentity(platform,actor_uid)
  if(current?.entity_id!==actor_entity_id||!person(store,current)||!nativeModuleEnabled(store,platform))return []
  const link=latest(store,current.id)
  const rows=link?link.members.map(member=>currentMember(store,member)):
    store.listPlatformIdentities({entity_id:actor_entity_id,role:'person',limit:4}).filter(r=>Object.hasOwn(labels,r.namespace))
  if(rows.length<2||rows.some(row=>!person(store,row)||link&&latest(store,row.id)?.group!==link.group)||
    !rows.some(row=>row.id===current.id)||new Set(rows.map(row=>row.namespace)).size!==rows.length)return []
  return rows.filter(row=>nativeModuleEnabled(store,row.namespace))
}

export function applyPeerLinkCommand(store,command,owner){
  const local=store.getPlatformIdentity('harness','local-owner')
  if(!local||local.role!=='owner'||local.entity_id!==owner?.actor_entity_id||owner?.platform!=='harness'||
    owner.conversation_id!=='local-owner'||owner.actor_uid!=='local-owner'||owner.source_scope!=='user:'+owner.source_message_id||
    !owner.source_message_id||JSON.stringify(peerLinkCommand(owner.text))!==JSON.stringify(command))throw Error('需要本机主人在私有主会话确认')
  const {op,accounts}=command
  if(op==='invalid')return '请用“确认同一熟人 贴吧:数字UID B站:数字UID”，可补上 QQ:数字UID。查询或解除时指定一个账号。'
  return store.transaction(()=>{
    const rows=accounts.map(a=>store.getPlatformIdentity(a.namespace,a.uid))
    if(rows.some(row=>!person(store,row)))return '只能关联已登记的普通熟人，请核对平台和 UID。未修改任何身份。'
    const prior=rows.map(row=>latest(store,row.id))
    if(op==='show'){
      const r=rows[0]
      const peers=linkedPeers(store,{platform:r.namespace,actor_uid:r.platform_uid,actor_entity_id:r.entity_id})
      return peers.length>1?'已共享熟人记忆的平台：'+peers.map(row=>labels[row.namespace]).join('、')+'。':
        prior[0]?'已有本机关联，当前未开启跨平台共享或账号绑定已变更。':'没有找到生效的跨平台熟人关联。'
    }
    if(op==='unlink'&&!prior[0])return '没有可解除的本机熟人关联。'
    if(op==='link'){
      const keys=rows.map(token)
      if(prior.every(link=>link&&link.group===prior[0]?.group&&link.members.length===rows.length&&link.members.every(m=>keys.includes(m.token))))return '这些账号已经关联，无需重复设置。'
      if(prior.some(Boolean))return '已有其他关联，请先确认并解除旧关联，再一次列出同一人的全部账号。'
      if(new Set(rows.map(row=>row.entity_id)).size===1)return '这些账号本来就属于同一个熟人，无需重复设置。'
      if(rows.some(row=>store.listPlatformIdentities({entity_id:row.entity_id,limit:2}).length!==1))return '存在其他已绑定身份，不能覆盖原有熟人关系。'
    }
    const members=op==='link'?rows.map(row=>({id:row.id,token:token(row)})):prior[0].members
    const group=randomUUID(),at=store.now()
    for(const m of members){
      if(op==='unlink'&&latest(store,m.id)?.group!==prior[0].group)continue
      store.appendJournalEvent({event_key:prefix(m.id)+group,event_type:'log',platform:'harness',direction:'internal',
        visibility:'owner',status:'recorded',source_at:at,source_type:source,text:'',
        metadata:{operation:op,group,members:op==='link'?members:[],source_message_hash:digest(owner.source_message_id)}})
    }
    return op==='link'?'已确认是同一位熟人。开启全局共享后，亲疏和公开经历可跨平台接续。私聊、群聊和账号权限仍各自独立。':
      '已解除这组熟人关联，保留各平台原有记录。'
  })
}
