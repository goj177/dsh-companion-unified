import {createHash} from 'node:crypto'
import {isPlainObject} from './contracts.mjs'
import {verifiedOwnTiebaTopicAnchor} from './social-participation.mjs'

const activityId=/^activity:[a-f0-9]{64}$/
const platformId=/^[1-9]\d{0,99}$/
const qqMessageId=/^-?\d{1,100}$/
const reference=/^[a-zA-Z0-9][a-zA-Z0-9._:-]{0,239}$/
const routes=/^[a-z][a-z0-9_-]{0,63}$/
const originalSources=new Set(['manual','idle','wake','task_result','tool_result'])
const pending=new Set(['queued','leased','running'])
const inboundEvidenceStatuses=new Set(['confirmed','pending','uncertain'])

const valid=(pattern,value)=>typeof value==='string' && pattern.test(value)
const uid=value=>valid(platformId,value)
const time=value=>Number.isSafeInteger(value) && value>0 && value<=8_640_000_000_000_000
const hash=value=>createHash('sha256').update(value).digest('hex')

function publicContext(row){
  if(typeof row.metadata.public_context!=='string')return null
  try{
    const context=JSON.parse(row.metadata.public_context)
    return isPlainObject(context) && isPlainObject(context.source_context)?context:null
  }catch{return null}
}

function evidenceMatches(row,evidence,actor,conversation,message,visibility){
  return isPlainObject(evidence) && valid(reference,row.source_evidence_id) && evidence.id===row.source_evidence_id &&
    evidence.platform===row.platform && evidence.actor_uid===actor && evidence.conversation_id===conversation &&
    evidence.direction==='in' && evidence.source_type==='user' && evidence.source_message_id===message &&
    evidence.visibility===visibility && inboundEvidenceStatuses.has(evidence.status)
}

function publicAccount(row,context,accountId){
  const source=context?.source_context
  if(source?.platform!==row.platform || source.visibility!=='public' ||
    source.current_speaker_uid!==row.target.actor_uid || !uid(source.account_self_uid) ||
    accountId!==undefined && accountId!==source.account_self_uid)return null
  return source.account_self_uid
}

function verifiedTiebaRecipient(source){
  if(source.addressed_to_self!==true || source.address_kind!=='account_self')return false
  switch(source.recipient_verification){
    case 'explicit_reply_uid':
      return source.reply_to_uid===source.account_self_uid
    case 'verified_sub_reply_quote':
      return source.source_kind==='comment_reply' && source.reply_to_uid===source.account_self_uid
    case 'verified_post_quote':
      return source.source_kind==='topic_comment' && source.reply_to_uid===source.account_self_uid
    case 'structured_mention_uid':
      return source.mentioned_self===true && Array.isArray(source.mentioned_uids) &&
        source.mentioned_uids.includes(source.account_self_uid) && (!source.reply_to_uid || source.reply_to_uid===source.account_self_uid)
    default:return false
  }
}

function privateAccount(row,accountId){
  if(!uid(accountId))return null
  const frozen=row.metadata.private_account_uid
  if(frozen!==undefined&&frozen!==accountId)return null
  return {account_uid:accountId,reply_to_uid:accountId,...(frozen===accountId?{account_verification:'private_inbox'}:{})}
}

function mentionUids(value){return Array.isArray(value)?[...new Set(value.filter(uid))].slice(0,100):[]}

function publicRecipients(source){
  const mentioned_uids=mentionUids(source.mentioned_uids)
  return {...(uid(source.reply_to_uid)?{reply_to_uid:source.reply_to_uid}:{}),...(mentioned_uids.length?{mentioned_uids}:{})}
}

function tiebaReplyContext(context,target,account_uid){
  const source=context.source_context
  if(source.address_kind!=='unknown'||source.addressed_to_self!==false||source.recipient_verification!=='none'||
    source.reply_to_uid||source.mentioned_self!==false||!Array.isArray(source.mentioned_uids)||source.mentioned_uids.length||
    source.has_unresolved_text_mentions!==false||target.actor_uid===account_uid)return null
  const {thread_id,post_id,sub_reply_id,source_message_id,actor_uid,conversation_id}=target
  if(!sub_reply_id){
    if(context.thread_context?.thread_id!==thread_id)return null
    const source_id=verifiedOwnTiebaTopicAnchor(context,{account_uid,actor_uid,conversation_id},source_message_id)
    return source_id?{kind:'own_topic',source_id}:null
  }
  const records=context.quoted_context?.records
  if(source.notification_relation!=='own_parent'||source.parent_author_uid!==account_uid||!Array.isArray(records))return null
  // For nested comments the model will still have to cite this exact parent
  // when it records a reply decision. This anchor alone grants no send.
  const parent=records.find(row=>row?.source_id===post_id&&row.thread_id===thread_id&&row.author_uid===account_uid&&
    row.verification==='server_read'&&row.parent_post_id===undefined&&typeof row.text==='string'&&row.text.trim())
  return parent?{kind:'own_parent',source_id:post_id}:null
}

function tiebaIncoming(row,{accountId,evidence}){
  const target=row.target
  const {actor_uid,conversation_id,channel,source_message_id}=target
  if(!uid(source_message_id))return null
  if(channel==='dm'){
    const account=privateAccount(row,accountId)
    if(!account || target.recipient_uid!==actor_uid || conversation_id!==`dm:${actor_uid}` ||
      !evidenceMatches(row,evidence,actor_uid,conversation_id,`dm:${source_message_id}`,'conversation'))return null
    return {...account,source_message_id,visibility:'conversation',addressed_to_self:true,target:{channel,recipient_uid:actor_uid}}
  }
  const {thread_id,post_id,sub_reply_id}=target
  if(channel!=='comment' || !uid(thread_id) || !uid(post_id) || conversation_id!==`thread:${thread_id}:${post_id}` ||
    (sub_reply_id==null ? source_message_id!==post_id : !uid(sub_reply_id) || sub_reply_id===post_id || source_message_id!==sub_reply_id))return null
  const context=publicContext(row),account_uid=publicAccount(row,context,accountId)
  if(!account_uid || evidence && !evidenceMatches(row,evidence,actor_uid,conversation_id,`reply:${source_message_id}`,'public'))return null
  const source=context.source_context,topic=context.thread_context?.topic
  if(source.source_kind!==(sub_reply_id==null?'topic_comment':'comment_reply'))return null
  const isTopic=!sub_reply_id && context.thread_context?.thread_id===thread_id && topic?.verification==='server_read' &&
    topic.floor===1 && topic.thread_id===thread_id &&
    topic.source_id===post_id && topic.author_uid===actor_uid
  const addressed_to_self=verifiedTiebaRecipient(source),reply_context=addressed_to_self||isTopic?null:tiebaReplyContext(context,target,account_uid)
  return {account_uid,source_message_id,visibility:'public',addressed_to_self,...publicRecipients(source),...(reply_context?{reply_context}:{}),target:{channel,thread_id,post_id,
    location:sub_reply_id?'sub_reply':isTopic?'topic':'floor',...(sub_reply_id?{sub_reply_id}:{})}}
}

function bilibiliIncoming(row,{accountId,evidence}){
  const target=row.target
  const {actor_uid,conversation_id}=target
  if(target.channel==='dm'){
    const message=evidence?.source_message_id,source_message_id=typeof message==='string' && message.startsWith('dm:') ? message.slice(3) : ''
    const account=privateAccount(row,accountId)
    if(!account || !(uid(source_message_id) || /^sequence:\d{1,100}$/.test(source_message_id)) ||
      target.recipient_uid!==actor_uid || conversation_id!==`dm:${actor_uid}` ||
      !evidenceMatches(row,evidence,actor_uid,conversation_id,message,'conversation'))return null
    return {...account,source_message_id,visibility:'conversation',addressed_to_self:true,target:{channel:'dm',recipient_uid:actor_uid}}
  }
  const context=publicContext(row),account_uid=publicAccount(row,context,accountId)
  if(!account_uid)return null
  const source=context.source_context,addressed_to_self=source.addressed_to_self===true && source.address_kind==='account_self'
  if(target.channel==='live'){
    const {room_id,reply_dmid}=target
    if(!uid(room_id) || !uid(reply_dmid) || target.reply_uid!==actor_uid || conversation_id!==`live:${room_id}` ||
      source.source_kind!=='live_comment' || evidence && !evidenceMatches(row,evidence,actor_uid,conversation_id,`live:${reply_dmid}`,'public'))return null
    return {account_uid,source_message_id:reply_dmid,visibility:'public',addressed_to_self,...publicRecipients(source),target:{channel:'live',room_id,reply_dmid}}
  }
  const {channel,object_type,object_id,root_reply_id,parent_reply_id}=target
  if(channel!==undefined && channel!=='comment' || ![object_type,object_id,root_reply_id,parent_reply_id].every(uid) ||
    conversation_id!==`comment:${object_type}:${object_id}:${root_reply_id}` || !['topic_comment','comment_reply'].includes(source.source_kind) ||
    evidence && !evidenceMatches(row,evidence,actor_uid,conversation_id,`comment:${parent_reply_id}`,'public'))return null
  return {account_uid,source_message_id:parent_reply_id,visibility:'public',addressed_to_self,...publicRecipients(source),target:{channel:'comment',object_type,object_id,root_reply_id,parent_reply_id}}
}

function qqIncoming(row,{sessionId,accountId,evidence}){
  const {conversation_id,session_id}=row.target
  const {actor_uid,source_message_id,source_at,record_type,schema_version,evidence_id}=row.metadata
  const chat=/^(private|group):([1-9]\d{0,99})$/.exec(conversation_id??'')
  if(row.kind!=='qq.inbound' || record_type!=='qq_inbound' || schema_version!==1 || !uid(accountId) || !uid(actor_uid) ||
    actor_uid===accountId || !chat || chat[1]==='private' && chat[2]!==actor_uid || session_id!==sessionId ||
    (evidence_id??'')!==(row.source_evidence_id??'') ||
    !valid(qqMessageId,source_message_id) || BigInt(source_message_id)===0n || row.id!=='qq-inbound:'+hash(`${conversation_id}\0${source_message_id}`) || !time(source_at))return null
  if(evidence && (!evidenceMatches(row,evidence,actor_uid,conversation_id,source_message_id,'conversation') ||
    evidence.source_at!==null && evidence.source_at!==source_at))return null
  const privateChat=chat[1]==='private',mentioned_uids=mentionUids(row.metadata.mention_uids)
  const addressed_to_self=privateChat || mentioned_uids.includes(accountId)
  return {account_uid:accountId,actor_uid,conversation_id,source_message_id,source_at,visibility:'conversation',addressed_to_self,
    ...(privateChat?{reply_to_uid:accountId}:{}),...(mentioned_uids.length?{mentioned_uids}:{}),target:{channel:chat[1],chat_id:chat[2]}}
}

function incomingActivity(row,options){
  const {metadata,target}=row
  if(row.kind!=='activity.incoming' || !valid(activityId,row.id) || metadata.record_type!=='activity_task' || metadata.schema_version!==1 ||
    metadata.human!==true || metadata.execution!=='model' || !['incoming','manual'].includes(metadata.trigger) ||
    !uid(target.actor_uid) || !valid(reference,target.conversation_id))return null
  const adapt=row.platform==='tieba'?tiebaIncoming:row.platform==='bilibili'?bilibiliIncoming:null
  const result=adapt?.(row,options)
  if(!result || result.account_uid===target.actor_uid)return null
  const source_at=options.evidence?.source_at
  const raw=options.evidence?.source_time_raw
  const exactRaw=typeof raw==='string' && /^(?:\d{1,100}|\d{4}-\d{2}-\d{2} \d{2}:\d{2}:\d{2})$/.test(raw)
  return {...result,actor_uid:target.actor_uid,conversation_id:target.conversation_id,source_at:time(source_at)?source_at:null,
    ...(exactRaw?{source_time_raw:raw}:{})}
}

/** Only call with rows already admitted by the platform's trusted inbox. */
export function workflowInboundEvent(row,{sessionId,accountId,evidence}={}){
  if(!isPlainObject(row) || !isPlainObject(row.target) || !isPlainObject(row.metadata) || !valid(reference,sessionId) ||
    row.source_evidence_id!=null && !evidence)return null
  const options={sessionId,accountId,evidence}
  const values=row.platform==='qq'?qqIncoming(row,options):incomingActivity(row,options)
  if(!values)return null
  return {source:row.platform,source_key:`${values.account_uid}:${row.id}`,platform:row.platform,
    original_task_id:row.id,source_evidence_id:valid(reference,row.source_evidence_id)?row.source_evidence_id:null,session_id:sessionId,...values}
}

/** An already bound native model round may be observed without granting it any tools. */
export function workflowAutonomousEvent(row,{sessionId,accountId,batchId}={}){
  if(!isPlainObject(row) || !valid(activityId,row.id) || !valid(reference,sessionId) || !uid(accountId) ||
    !valid(reference,batchId) || !['leased','running'].includes(row.status) || !time(row.created_at) ||
    !isPlainObject(row.metadata) || !isPlainObject(row.target) || row.source_evidence_id!=null)return null
  const {platform,kind,target,metadata}=row
  const {record_type,schema_version,execution,trigger,human,heavy,batch_id,dedupe_key}=metadata
  if(record_type!=='activity_task' || schema_version!==1 || execution!=='model' || human!==false || heavy!==true ||
    batch_id!==batchId || row.id.slice('activity:'.length)!==dedupe_key)return null

  const explore=kind==='activity.explore' && ['tieba','bilibili'].includes(platform) &&
    ['autonomous','manual'].includes(trigger) && target.autonomous===true
  const qqDestination=target.target==='group'?/^group:[1-9]\d{0,99}$/:/^private:[1-9]\d{0,99}$/
  const chat=kind==='activity.chat' && platform==='qq' && trigger==='autonomous' &&
    ['owner','group','contact'].includes(target.target) && valid(qqDestination,target.conversation_id)
  if(!explore&&!chat)return null

  return {source:'activity',source_key:`${platform}:${accountId}:${row.id}`,platform,original_task_id:row.id,
    session_id:sessionId,account_uid:accountId,round_id:batchId,source_at:row.created_at,visibility:'owner',
    activity_kind:kind,trigger,target:{channel:explore?'explore':'chat'}}
}

export function isTiebaWorkflowReplySource(event){
  const target=event?.target,context=event?.reply_context
  if(event?.visibility!=='public'||target?.channel!=='comment')return false
  if(event.addressed_to_self===true)return true
  if(event.addressed_to_self!==false||!uid(context?.source_id))return false
  if(context.kind==='own_topic')return target.location==='floor'&&target.sub_reply_id==null&&context.source_id!==target.post_id
  return context.kind==='own_parent'&&target.location==='sub_reply'&&uid(target.sub_reply_id)&&context.source_id===target.post_id
}

/** Fail closed and keep the original worker in charge of any ambiguous row. */
export function workflowCanaryEligible(row,{enabledAt,threadId,allThreads=false,accountId,evidence}={}){
  const sourceThread=row?.target?.thread_id
  const matchesScope=allThreads===true?threadId===undefined:allThreads===false&&threadId===sourceThread
  if(row?.platform!=='tieba' || !matchesScope || !uid(sourceThread) || !uid(accountId) || !time(enabledAt) ||
    !pending.has(row.status) || row.metadata?.trigger!=='incoming' || !time(row.created_at) || row.created_at<enabledAt ||
    row.no_publication===true || row.metadata?.no_publication===true || row.target?.no_publication===true ||
    !isPlainObject(row.target) || !isPlainObject(row.metadata) || !evidence)return false
  const incoming=incomingActivity(row,{accountId,evidence})
  return isTiebaWorkflowReplySource(incoming)&&incoming.source_at>=enabledAt
}

/** Local requests and wakes pass only durable references. Keep original text in its host store. */
export function workflowLocalEvent(source,{sessionId,sourceId,actorUid,accountId,ownerScope,sourceAt,originalTaskId,route,conversationId,target}={}){
  if(!originalSources.has(source) || !valid(reference,sourceId) || !valid(reference,sessionId) || !time(sourceAt) ||
    [actorUid,accountId,ownerScope,originalTaskId,conversationId].some(value=>value!==undefined && !valid(reference,value)) ||
    route!==undefined && !valid(routes,route) || target!==undefined && !isPlainObject(target))return null
  const allowedTarget=['channel','platform','action_id','schedule_id','wake_id','task_id','tool_id','request_id']
  const references=Object.fromEntries(allowedTarget.filter(key=>valid(reference,target?.[key])).map(key=>[key,target[key]]))
  return {source,source_key:`${sessionId}:${sourceId}`,platform:'harness',session_id:sessionId,source_message_id:sourceId,
    source_at:sourceAt,original_task_id:originalTaskId??sourceId,visibility:'owner',target:references,
    ...(actorUid?{actor_uid:actorUid}:{}),...(accountId?{account_uid:accountId}:{}),...(ownerScope?{owner_scope:ownerScope}:{}),
    ...(route?{route}:{}),...(conversationId?{conversation_id:conversationId}:{})}
}
