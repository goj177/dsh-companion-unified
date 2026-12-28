import {nativeActionConfirmation,nativeRecentTiebaSelfReceipts,readNativeActionRecall,readNativeTiebaSelfRecall,tiebaPublicationVisibilityFacts} from './action-recall.mjs'
import {NativeOutbox} from './outbox.mjs'
import {nativeReplyFeedbackParent} from './reply-feedback.mjs'
import {maskSpeechText} from './speech-core.mjs'
import {accountSourceUid} from './source-context.mjs'
import {NativeStore} from './store.mjs'
import {redactText} from './memory-rules.mjs'
import {historyStart} from './history-window.mjs'
import {tiebaRelationship} from './social-participation.mjs'
import {tiebaBarRepliesIgnored,tiebaReplyPaused,tiebaThreadReplyPaused} from './tieba-target.mjs'

const labels={confirmed:'平台回执已确认',submitted_unconfirmed:'已发起提交，结果待确认',not_executed:'本次未执行',rejected:'平台明确拒绝',state_verified:'已核对官方状态，本次操作未获独立确认'}
const actionKinds=['qq.send','qq.recall','qq.mute','qq.unmute','qq.profile','tieba.reply','tieba.post','tieba.message','tieba.sign','tieba.follow','tieba.unfollow','bilibili.comment','bilibili.reply','bilibili.dynamic','bilibili.like','bilibili.coin','bilibili.share']
const publicKinds=['tieba.reply','tieba.post','bilibili.comment','bilibili.reply','bilibili.dynamic','bilibili.like','bilibili.coin']
const platforms=['qq','tieba','bilibili']
const limit=3
const positiveId=value=>typeof value==='string'&&/^[1-9]\d{0,159}$/.test(value)
const serverId=value=>typeof value==='string'&&/^-?[1-9]\d{0,159}$/.test(value)&&value!=='-1'
const timestamp=value=>Number.isSafeInteger(value)&&value>0
const bvid=value=>typeof value==='string'&&/^BV[A-Za-z0-9]{10}$/.test(value)
const readJson=value=>JSON.parse(value??'{}')
const targetAt=key=>`json_extract(a.target_json,'$.${key}')`
const proofAt=key=>`json_extract(a.receipt_json,'$.${key}')`
const actionAt='COALESCE(a.confirmed_at,a.updated_at)'
const scopeCheck=(context,home)=>!!home&&context.workspace_id===home&&!!context.session_id&&context.memory_only!==true

const queryKinds=[
  [/回[帖贴]|回.{0,8}楼|回.{0,8}评[论論]|回复|评论/u,['qq.send','tieba.reply','bilibili.comment','bilibili.reply']],
  [/发[帖贴]|发(?:布)?主题|开(?:个|了个|了)?新帖|发表/u,['tieba.post','tieba.reply','bilibili.comment','bilibili.reply','bilibili.dynamic']],
  [/发(?:了|过|出|送|给|没|了没|成功)|(?:发|回)了什么|发消息|发私信|私聊/u,['qq.send','tieba.post','tieba.reply','tieba.message','bilibili.comment','bilibili.reply','bilibili.dynamic']],
  [/点(?:了|过|好|没|一个)?赞/u,['bilibili.like']], [/投(?:了|过|没)?币/u,['bilibili.coin']], [/发动态/u,['bilibili.dynamic']],
  [/撤回/u,['qq.recall']], [/关注|取关/u,['tieba.follow','tieba.unfollow']], [/签(?:了|过|没)?到/u,['tieba.sign']],
  [/禁言/u,['qq.mute']], [/解禁/u,['qq.unmute']], [/改资料|改名片/u,['qq.profile']], [/分享/u,['bilibili.share']],
]

function queryIntent(query){
  if(typeof query!=='string'||!query.trim()||query.length>1200)return null
  const wording=maskSpeechText(query.replace(/^\[(?:引用|回复)\]\s*/u,'')).text.normalize('NFKC').trim()
  const question=/[?？]|(?:有没有|是否|是不是|没[有成功成]|过吗|了吗|了没|了没有|成没成|没回|没发|没点|真(?:的|没)|怎么(?:没|还没)|做了什么|干了什么|发了什么|回了什么|点了什么|你.{0,10}(?:说过|说已经|说你|自称))/u
  const kinds=[...new Set(queryKinds.flatMap(([pattern,items])=>pattern.test(wording)?items:[]))]
  if(!question.test(wording)||!kinds.length&&!/(?:你|助手|欧鲸鲸).{0,16}(?:做了|干了|执行了).{0,6}(?:什么|哪些|哪几件)/u.test(wording))return null
  return {kinds:kinds.length?kinds:actionKinds,wording}
}

function readActions(store,{kinds=actionKinds,filters=[],params=[],platform,filterPublic=false,action_id}={}){
  if(!kinds.length)return []
  const conditions=[`a.kind IN (${kinds.map(()=>'?').join(',')})`,"COALESCE(e.visibility,'owner')<>'secret'", "COALESCE(json_extract(a.metadata_json,'$.sharing.origin.visibility'),'owner')<>'secret'",...filters]
  const bound=[...kinds,...params]
  if(platform){conditions.push('a.platform=?');bound.push(platform)}
  if(action_id){conditions.push('a.id=?');bound.push(action_id)}
  if(filterPublic)conditions.push(`COALESCE(${targetAt('channel')},'comment') NOT IN ('dm','live') AND COALESCE(${targetAt('via')},'')<>'dm' AND COALESCE(${targetAt('conversation_id')},'') NOT LIKE 'dm:%'`)
  const rows=store.db.prepare(`SELECT a.id FROM actions a LEFT JOIN evidence e ON e.id=a.source_evidence_id WHERE ${conditions.join(' AND ')} ORDER BY ${actionAt} DESC,a.id DESC LIMIT ${limit}`).all(...bound)
  const outbox=new NativeOutbox({store})
  return rows.map(row=>outbox.get(row.id)).filter(Boolean)
}

function publicCoordinates(action){
  const {target,receipt}=action,thread=target.thread_id??receipt.thread_id??receipt.readback?.thread_id
  return {...(positiveId(thread)?{thread_id:thread}:{}),...(positiveId(target.object_id)?{object_id:target.object_id}:{}),...(bvid(target.bvid)?{bvid:target.bvid}:{})}
}

function actionFact(store,action,{include_coordinates=false,private_channel=false,verification=false}={}){
  const {status,kind,receipt,metadata,target}=action
  const verified=nativeActionConfirmation(store,action)
  const rejected=receipt.source==='server_receipt'&&receipt.rejected===true
  const targetState=receipt.source==='server_state_read'&&receipt.state_verified===true&&receipt.kind===kind&&bvid(target.bvid)&&receipt.target_bvid===target.bvid&&
    (kind==='bilibili.like'&&receipt.like===(target.like!==false)||kind==='bilibili.coin'&&Number.isSafeInteger(receipt.coin)&&receipt.coin>=(target.multiply??1))
  let result='not_executed'
  if(verified==='server_state_read'&&kind==='tieba.sign'&&receipt.write_attempted===false||targetState)result='state_verified'
  else if(verified)result='confirmed'
  else if(rejected)result='rejected'
  else if(metadata.network_started===true||status==='submitted'||status==='submitting'||timestamp(action.submitted_at))result='submitted_unconfirmed'
  let label=labels[result]
  if(result==='not_executed'&&status==='draft')label='仅生成原稿，本次未执行'
  if(result==='not_executed'&&['queued','leased'].includes(status))label='正在排队或准备，本次尚未提交'
  if(result==='not_executed'&&['confirmed','unknown'].includes(status))label='缺少可核验的提交记录，无法确认是否执行'
  if(result==='state_verified'&&kind==='bilibili.like')label=receipt.like?'当前状态已点赞，无本次操作回执':'当前状态未点赞，无本次操作回执'
  if(result==='state_verified'&&kind==='bilibili.coin')label='当前投币状态已核对，无本次操作回执'
  if(result==='confirmed'&&kind==='tieba.post'&&target.video_asset_id&&receipt.followup_required===true)
    label='视频主题已确认，原稿正文或艾特仍待发表'
  if(result==='state_verified'&&kind==='tieba.sign')label='官方显示已签到，这次未重复提交'
  const record_status=!verified&&status==='confirmed'?'unverified':status
  const report={action_id:action.id,kind,status:result,record_status,label}
  if(result==='confirmed')Object.assign(report,tiebaPublicationVisibilityFacts(kind,receipt)??
    (receipt.visible===false?{public_visible:false}:{}))
  if(result==='confirmed'&&!private_channel&&serverId(receipt.server_id))report.receipt_id=receipt.server_id
  if(include_coordinates)Object.assign(report,publicCoordinates(action))
  if(verification){
    const keys=['bar','title','thread_id','post_id','sub_reply_id','object_id','object_type','bvid','root_reply_id','parent_reply_id','conversation_id','channel']
    report.verification_target={kind,...Object.fromEntries(keys.filter(key=>typeof target[key]==='string').map(key=>[key,target[key]])),...publicCoordinates(action)}
  }
  return report
}

function result(scope,operations=[]){
  return {scope,status:operations.length?'recorded':scope==='owner_history'?'no_matching_receipt':'not_executed',operations}
}

const storedTurnFilters=context=>({filters:["json_extract(a.metadata_json,'$.prepared_in.task_id')=?","json_extract(a.metadata_json,'$.prepared_in.round_id')=?"],params:[context.task_id,context.round_id]})
const currentRound=context=>typeof context.task_id==='string'&&!!context.task_id&&typeof context.round_id==='string'&&!!context.round_id
const localOwner=context=>context.platform==='harness'&&context.conversation_id==='local-owner'&&context.actor_uid==='local-owner'&&context.owner_authorized===true&&context.can_manage===true&&context.autonomous!==true&&typeof context.source_scope==='string'&&context.source_scope.startsWith('user:')

function readHumanEvidence(store,id){
  if(typeof id!=='string'||!id.startsWith('evidence:'))return null
  const row=store.db.prepare("SELECT platform,conversation_id,actor_uid,source_message_id,source_at,visibility,text,source_json FROM evidence WHERE id=? AND direction='in' AND kind='message' AND source_type='user' AND visibility IN ('conversation','public') AND status NOT IN ('unknown','rejected')").get(id)
  if(!row||!positiveId(row.actor_uid))return null
  const source=readJson(row.source_json)
  return source.kind==='user'&&['trusted-human-inbound','native-tieba-private','native-tieba-replies','native-tieba-mentions','native-bilibili-inbox'].includes(source.pipeline)?row:null
}

function incomingLocation(platform,target,source){
  const {conversation_id,actor_uid,source_message_id,visibility}=source
  if(target.actor_uid!==actor_uid||target.conversation_id!==conversation_id)return null
  if(conversation_id==='dm:'+actor_uid&&visibility==='conversation'&&target.channel==='dm'&&target.recipient_uid===actor_uid){
    if(!/^dm:[1-9]\d*$/u.test(source_message_id)||target.source_message_id&&source_message_id!=='dm:'+target.source_message_id)return null
    return {kinds:[platform==='tieba'?'tieba.message':'bilibili.reply'],filters:[`${targetAt('conversation_id')}=?`,`${targetAt('recipient_uid')}=?`,...(platform==='bilibili'?[`${targetAt('channel')}='dm'`]:[])],params:[conversation_id,actor_uid],private_channel:true}
  }
  if(visibility!=='public')return null
  if(platform==='tieba'&&['comment','mention'].includes(target.channel)&&positiveId(target.thread_id)&&positiveId(target.post_id)&&conversation_id===`thread:${target.thread_id}:${target.post_id}`&&positiveId(target.source_message_id)&&source_message_id==='reply:'+target.source_message_id){
    if(target.sub_reply_id&&target.sub_reply_id!==target.source_message_id||!target.sub_reply_id&&target.post_id!==target.source_message_id)return null
    return {kinds:['tieba.reply'],filters:[`${targetAt('thread_id')}=?`,`${targetAt('post_id')}=?`,...(target.sub_reply_id?[`${targetAt('sub_reply_id')}=?`,`${targetAt('reply_uid')}=?`]:[`COALESCE(${targetAt('sub_reply_id')},'')=''`])],params:[target.thread_id,target.post_id,...(target.sub_reply_id?[target.sub_reply_id,actor_uid]:[])],feedback_id:target.source_message_id}
  }
  if(platform==='bilibili'&&(target.channel??'comment')==='comment'&&[target.object_type,target.object_id,target.root_reply_id,target.parent_reply_id].every(positiveId)&&conversation_id===`comment:${target.object_type}:${target.object_id}:${target.root_reply_id}`&&source_message_id==='comment:'+target.parent_reply_id){
    const keys=['object_type','object_id','root_reply_id','parent_reply_id']
    return {kinds:['bilibili.reply'],filters:[`COALESCE(${targetAt('channel')},'comment')='comment'`,...keys.map(key=>`${targetAt(key)}=?`)],params:keys.map(key=>target[key]),feedback_id:target.parent_reply_id}
  }
  return null
}

function previousPublicReply(store,platform,location,source){
  if(!location.feedback_id||!timestamp(source.source_at))return []
  const platformDoc=store.getDocument(store.getDocument('settings')?.value.platform_document_ids?.[platform]??platform)
  const self_uid=accountSourceUid(store,platform,platformDoc?.value.account_entity_id)
  if(!self_uid)return []
  const action_id=nativeReplyFeedbackParent(store,{platform,self_uid,conversation_id:source.conversation_id,source_message_id:location.feedback_id,source_at:source.source_at})
  return action_id?readActions(store,{platform,kinds:location.kinds,filters:['a.id=?'],params:[action_id],filterPublic:true}):[]
}

/** Read only a registered incoming task currently assigned to this native model round. */
export function nativeIncomingSelfActionEvidence({store,context={},task,home_workspace_id,current_only=false,action_id}={}){
  if(!(store instanceof NativeStore)||!scopeCheck(context,home_workspace_id)||!currentRound(context)||!['tieba','bilibili'].includes(context.platform)||task?.kind!=='activity.incoming'||task.platform!==context.platform)return null
  const row=store.db.prepare("SELECT target_json,source_evidence_id FROM actions WHERE id=? AND platform=? AND kind='activity.incoming' AND status IN ('leased','running') AND json_extract(metadata_json,'$.record_type')='activity_task' AND json_extract(metadata_json,'$.execution')='model' AND json_extract(metadata_json,'$.human')=1 AND json_extract(metadata_json,'$.batch_id')=?").get(task.id,context.platform,context.task_id)
  if(!row||!row.source_evidence_id||row.source_evidence_id!==task.source_evidence_id)return null
  const source=readHumanEvidence(store,row.source_evidence_id)
  if(!source||source.platform!==context.platform)return null
  const location=incomingLocation(context.platform,readJson(row.target_json),source)
  if(!location)return null
  const turn=storedTurnFilters(context),actions=readActions(store,{platform:context.platform,kinds:location.kinds,filters:[...turn.filters,...location.filters],params:[...turn.params,...location.params],action_id})
  if(actions.length)return result('current_turn',actions.map(action=>actionFact(store,action,{...location,verification:current_only})))
  if(current_only)return null
  const intent=queryIntent(source.text)
  if(!intent)return null
  const prior=previousPublicReply(store,context.platform,location,source).filter(action=>intent.kinds.includes(action.kind))
  if(prior.length)return result('quoted_reply',prior.map(action=>actionFact(store,action)))
  return result('current_turn')
}

function currentQQEvidence(store,context,{current_only=false,action_id}={}){
  const ids=context.bound_evidence_ids
  if(!Array.isArray(ids)||ids.length!==1||context.source_scope!=='qq:'+context.task_id||!/^qq-turn:[a-f0-9]{64}$/.test(context.task_id??''))return null
  const id=ids[0],source=readHumanEvidence(store,id)
  if(!source||source.platform!=='qq'||source.visibility!=='conversation'||source.conversation_id!==context.conversation_id||source.actor_uid!==context.actor_uid)return null
  const turn=store.db.prepare("SELECT metadata_json FROM actions WHERE id=? AND platform='qq' AND kind='qq.turn' AND status='running' AND json_extract(target_json,'$.conversation_id')=? AND json_extract(target_json,'$.session_id')=?").get(context.task_id,context.conversation_id,context.session_id)
  const actor=readJson(turn?.metadata_json).actor
  if(!turn||actor?.actor_uid!==context.actor_uid||actor.evidence_id!==id)return null
  const filters=[`${targetAt('conversation_id')}=?`,'a.source_evidence_id=?',`${targetAt('origin')}='reply'`]
  const current=readActions(store,{platform:'qq',kinds:['qq.send'],filters,params:[context.conversation_id,id],action_id})
  const private_channel=context.conversation_id.startsWith('private:')
  if(current.length)return result('current_turn',current.map(action=>actionFact(store,action,{private_channel,verification:current_only})))
  if(current_only)return null
  const intent=queryIntent(source.text)
  if(!intent)return null
  if(intent.kinds.includes('qq.send')){
    const quoted=store.db.prepare("SELECT metadata_json FROM actions WHERE platform='qq' AND kind='qq.inbound' AND status='running' AND source_evidence_id=? AND json_extract(target_json,'$.session_id')=? AND json_extract(target_json,'$.conversation_id')=? LIMIT 2").all(id,context.session_id,context.conversation_id)
    const meta=quoted.length===1?readJson(quoted[0].metadata_json):{}
    if(serverId(meta.stance_quote_id)&&positiveId(meta.stance_quote_author_uid)&&meta.actor_uid===source.actor_uid){
      const prior=readActions(store,{platform:'qq',kinds:['qq.send'],filters:[`${targetAt('conversation_id')}=?`,`${proofAt('server_id')}=?`,`${targetAt('origin')}='reply'`,"e.platform='qq' AND e.conversation_id=? AND e.actor_uid=? AND e.direction='in' AND e.source_type='user'"],params:[context.conversation_id,meta.stance_quote_id,context.conversation_id,source.actor_uid]})
      if(prior.length)return result('quoted_reply',prior.map(action=>actionFact(store,action,{private_channel})))
    }
  }
  return result('current_turn')
}

function ownerDestination(query){
  const matches=[...query.matchAll(/https?:\/\/[^\s\])}>，。！？；]+/giu)]
  const targets=[]
  for(const match of matches){
    let url;try{url=new URL(match[0])}catch{continue}
    if(url.username||url.password)continue
    const thread=/^\/p\/([1-9]\d{0,29})(?:\/|$)/.exec(url.pathname),video=/^\/video\/(BV[A-Za-z0-9]{10})(?:\/|$)/.exec(url.pathname)
    if(url.hostname==='tieba.baidu.com'&&thread)targets.push({platform:'tieba',thread_id:thread[1],...(positiveId(url.searchParams.get('pid'))?{post_id:url.searchParams.get('pid')}:{})})
    if(['www.bilibili.com','bilibili.com'].includes(url.hostname)&&video)targets.push({platform:'bilibili',bvid:video[1]})
  }
  const deduped=[...new Map(targets.map(row=>[JSON.stringify(row),row])).values()]
  if(deduped.length>1)return {ambiguous:true}
  if(deduped.length===1)return deduped[0]
  const ids=[...new Set([...query.matchAll(/(?:帖号|帖子\s*(?:编号|ID)|贴吧\s*帖子|thread_id)\s*[：:=#]?\s*([1-9]\d{3,29})(?!\d)/giu)].map(match=>match[1]))]
  if(ids.length>1)return {ambiguous:true}
  if(ids.length===1)return {platform:'tieba',thread_id:ids[0]}
  const videos=[...new Set([...query.matchAll(/\bBV[A-Za-z0-9]{10}\b/g)].map(match=>match[0]))]
  if(videos.length>1)return {ambiguous:true}
  if(videos.length===1)return {platform:'bilibili',bvid:videos[0]}
  if(matches.length)return {ambiguous:true}
  return null
}

function ownerHistory(store,context,home_workspace_id,query,now,intent){
  if(/私聊|私信|群聊|QQ群|qq\s*群/iu.test(intent.wording))return result('owner_history')
  const destination=ownerDestination(query),kinds=intent.kinds.filter(kind=>publicKinds.includes(kind))
  if(!kinds.length||destination?.ambiguous)return result('owner_history')
  const scopes=[/贴吧/u.test(intent.wording)?'tieba':null,/(?:B\s*站|哔哩哔哩|bilibili)/iu.test(intent.wording)?'bilibili':null].filter(Boolean)
  if(!destination&&!scopes.length&&/QQ/iu.test(intent.wording))return result('owner_history')
  const explicit=destination?.platform??(scopes.length===1?scopes[0]:undefined)
  if(explicit&&scopes.length===1&&explicit!==scopes[0])return result('owner_history')
  let actions=[]
  const bounds=/刚刚|刚才|此次|这次|方才/u.test(intent.wording)?{after_ms:Math.max(0,now-30*60000),before_ms:now}:/最近/u.test(intent.wording)?{after_ms:Math.max(0,now-48*3600000),before_ms:now}:{}
  if(destination){
    const outbox=new NativeOutbox({store})
    actions=kinds.filter(kind=>kind.startsWith(destination.platform+'.')).flatMap(kind=>readNativeActionRecall({store,context,home_workspace_id,args:{...destination,...bounds,kind,limit,include_draft:true}}).items)
      .map(item=>outbox.get(item.action_id)).filter(Boolean).sort((a,b)=>(b.confirmed_at??b.updated_at)-(a.confirmed_at??a.updated_at)).slice(0,limit)
  }else{
    const span=/(?:最近|上次|之前|昨晚|昨天)/u.test(intent.wording)?48*3600000:30*60000
    actions=readActions(store,{kinds,platform:explicit,filters:[`${actionAt}>=?`,`${actionAt}<=?`,"a.status<>'draft'"],params:[Math.max(0,now-span),now],filterPublic:true})
  }
  return result('owner_history',actions.map(action=>actionFact(store,action,{include_coordinates:true})))
}

export function renderNativeSelfActionEvidence(value,maxChars=640){
  if(!value)return ''
  const none=value.status==='not_executed'?'当前已核验的任务尚未执行该操作。不要推断其他轮次。':value.status==='no_matching_receipt'?'已查范围内没有匹配回执。需要时用 companion_read 的 system/action_recall 进一步按准确目标核对。':''
  const header='【本人操作核对】只按这一范围的回执描述已完成的操作。聊天、自述、草稿与排队都不算做过。'
  if(none)return header.length+none.length+1<=maxChars?header+' '+none:''
  const operations=[]
  for(const {action_id,verification_target,...operation} of value.operations){
    const next=header+'\n'+JSON.stringify({...value,operations:[...operations,operation]})
    if(next.length<=maxChars)operations.push(operation)
  }
  return operations.length?header+'\n'+JSON.stringify({...value,operations}):''
}

const ownerActionFact=(store,action)=>actionFact(store,action,{include_coordinates:true,private_channel:/^(?:private|dm):/.test(action.target.conversation_id??''),verification:true})

const publicPeerName=(store,uid)=>redactText(String(store.getPlatformIdentity('tieba',uid)?.display_name??'')).replace(/\s+/g,' ').trim().slice(0,100).toWellFormed()

export function nativeTiebaExploreHistory({store,bar,now=store.now(),peers=false,after_ms,acceptPeer}={}){
  const items=[],seenPeers=new Set()
  const label=value=>redactText(String(value??'')).replace(/\s+/g,' ').trim().slice(0,100).toWellFormed()
  for(const {kind,at,bar:forum,thread_id,post_id,title,peer_uid} of nativeRecentTiebaSelfReceipts({store,bar,now,peers,after_ms})){
    if(peers){
      if(seenPeers.has(peer_uid)||acceptPeer&&!acceptPeer({peer_uid,bar:forum,thread_id}))continue
      seenPeers.add(peer_uid)
      const name=publicPeerName(store,peer_uid)
      items.push({peer_uid,...(name?{name}:{}),at,bar:label(forum),thread_id})
    }else items.push({kind,at,bar:label(forum),thread_id,...(kind==='tieba.post'?{title:label(title)}:{post_id}),...(peer_uid?{peer_uid}:{})})
    if(items.length===5)break
  }
  return items
}

export function nativeTiebaExplorePeers({store,bar,now=store.now()}={}){
  const settings=store.getDocument('settings')?.value
  if(settings?.memory?.enabled===false)return []
  const platform=store.getDocument(settings?.platform_document_ids?.tieba??'tieba')?.value
  const account_uid=accountSourceUid(store,'tieba',platform?.account_entity_id)
  if(!account_uid)return []
  const ignoredPeers=new Set(store.db.prepare(`SELECT json_extract(value_json,'$.actor_uid') AS uid FROM documents
    WHERE type='tieba_blacklist_entry' AND json_extract(value_json,'$.account_uid')=? AND
    json_extract(value_json,'$.status')='blocked' AND json_extract(value_json,'$.official_verified_at')>0`)
    .all(account_uid).map(row=>row.uid))
  const config=platform.tieba
  const acceptPeer=({peer_uid,bar:forum,thread_id})=>{
    if(ignoredPeers.has(peer_uid)||tiebaBarRepliesIgnored(config,forum)||
      tiebaReplyPaused(config,peer_uid,now)||tiebaThreadReplyPaused(config,thread_id,now))return false
    return tiebaRelationship(store,{account_uid,actor_uid:peer_uid,before_at:now})?.attitude!=='disliked'
  }
  const options={store,bar,now,peers:true,acceptPeer},recent=nativeTiebaExploreHistory(options)
  const candidates=new Map(recent.slice(0,2).map(item=>[item.peer_uid,item]))
  const likely=store.db.prepare(`SELECT json_extract(value_json,'$.actor_uid') AS uid FROM documents WHERE type='tieba_relationship'
    AND json_extract(value_json,'$.account_uid')=? AND json_extract(value_json,'$.attitude')='liked'
    AND json_extract(value_json,'$.source_at') BETWEEN ? AND ? ORDER BY updated_at DESC,id LIMIT 8`).all(account_uid,historyStart(store),now)
  for(const {uid} of likely){
    if(candidates.has(uid)||!positiveId(uid)||uid===account_uid)continue
    const known=readNativeTiebaSelfRecall({store,account_uid,bar,through_at:now,args:{peer_uid:uid,kind:'tieba.reply',limit:5}})
      .items.find(item=>acceptPeer({...item,peer_uid:uid}))
    if(!known)continue
    const name=publicPeerName(store,uid)
    candidates.set(uid,{peer_uid:uid,...(name?{name}:{}),at:known.at,bar:known.bar,thread_id:known.thread_id})
    break
  }
  const base=recent.length>=3?recent:nativeTiebaExploreHistory({...options,after_ms:0})
  for(const item of base)if(candidates.size<3&&!candidates.has(item.peer_uid))candidates.set(item.peer_uid,item)
  return [...candidates.values()]
}

/** Return only persisted actions belonging to this active SDK turn, never historical matches. */
export function nativeCurrentSelfActionEvidence({store,context={},home_workspace_id,tasks=[],action_id}={}){
  if(!(store instanceof NativeStore)||!scopeCheck(context,home_workspace_id)||!currentRound(context)||action_id!==undefined&&!/^action:[a-f0-9]{64}$/.test(action_id))return null
  if(localOwner(context)){
    const actions=readActions(store,{...storedTurnFilters(context),action_id})
    return actions.length?result('current_turn',actions.map(action=>ownerActionFact(store,action))):null
  }
  if(context.platform==='qq'&&context.source_scope==='qq:'+context.task_id)return currentQQEvidence(store,context,{current_only:true,action_id})
  if(context.source_scope!=='activity:'+context.task_id||!platforms.includes(context.platform))return null
  if(Array.isArray(tasks)&&tasks.some(task=>task?.kind==='activity.incoming')){
    const rows=tasks.flatMap(task=>nativeIncomingSelfActionEvidence({store,context,task,home_workspace_id,current_only:true,action_id})?.operations??[])
    const operations=[...new Map(rows.map(row=>[row.action_id,row])).values()].slice(0,limit)
    return operations.length?result('current_turn',operations):null
  }
  const explore=store.db.prepare("SELECT 1 FROM actions WHERE platform=? AND kind='activity.explore' AND status IN ('leased','running') AND json_extract(metadata_json,'$.record_type')='activity_task' AND json_extract(metadata_json,'$.execution')='model' AND json_extract(metadata_json,'$.batch_id')=? LIMIT 1").get(context.platform,context.task_id)
  if(!explore)return null
  const actions=readActions(store,{...storedTurnFilters(context),platform:context.platform,action_id})
  return actions.length?result('current_turn',actions.map(action=>ownerActionFact(store,action))):null
}

/** Sync hook for the verified local owner or the active, consumed QQ turn. */
export function nativeSelfActionContext({store,context={},home_workspace_id,query='',now=Date.now()}={}){
  if(!(store instanceof NativeStore)||!scopeCheck(context,home_workspace_id)||!currentRound(context))return ''
  if(context.platform==='qq')return renderNativeSelfActionEvidence(currentQQEvidence(store,context))
  if(!localOwner(context))return ''
  const current=nativeCurrentSelfActionEvidence({store,context,home_workspace_id})
  if(current)return renderNativeSelfActionEvidence(current)
  const intent=queryIntent(query)
  return intent&&timestamp(now)?renderNativeSelfActionEvidence(ownerHistory(store,context,home_workspace_id,query,now,intent)):''
}
