import {tiebaRelationship} from './social-participation.mjs'
/** Conservative pre-model checks for official Tieba reply notifications. */
import {createHash} from 'node:crypto'
import {explicitSourceReplyUid} from './source-context.mjs'
import {redactText} from './memory-rules.mjs'
import {semanticMessageText} from './memory-query.mjs'
import {decodeTiebaPublicText,tiebaThreadUsesEncryptedReplies} from './tieba-encoded-text.mjs'
import {pendingTopicReference} from './continuity.mjs'
import {nativeStanceContinuity} from './stance-continuity.mjs'
import {tiebaEventsForIncoming,tiebaPublicEventAccount} from './tieba-public-events.mjs'
import {nativeTiebaPeerReplyReceipts} from './action-recall.mjs'
import {nativePlatformDocument} from './channel-modules.mjs'
import {historyStart} from './history-window.mjs'
import {canonicalBar} from './tieba-atmosphere.mjs'
import {tiebaConversationCoordinates as peerConversation} from './tieba-target.mjs'
export const TIEBA_INCOMING_CONTEXT_CHARS=20000
export function tiebaIncomingQuestionFocus(body,source){
  if(source?.platform!=='tieba'||source.visibility!=='public'||source.addressed_to_self!==true||!source.account_self_uid||
    source.reply_to_uid!==source.account_self_uid&&!source.mentioned_uids?.includes(source.account_self_uid))return ''
  const question=String(body??'').normalize('NFKC').replace(/^\s*回复\s+[^:\n]{1,80}:\s*/u,'')
  return /(?:感觉|感受|心情)(?:是|有)?(?:怎么样|如何|怎样|啥样)|(?:什么|啥|有何)(?:感受|感觉|感想)|(?:说说|讲讲)(?:你|这次)?(?:的)?(?:感受|感觉)/u.test(question)?'own_experience':''
}
export function tiebaQuestionAccusesRepeatContact(task,body){
  let source;try{source=JSON.parse(task?.metadata?.public_context??'null')?.source_context}catch{return false}
  if(tiebaIncomingQuestionFocus(task?.body,source)!=='own_experience')return false
  // Avoid treating a single question as a pattern of targeting the account.
  const plain=String(body??'').replace(/「[^」]*」|“[^”]*”|『[^』]*』|"[^"\n]*"/gu,'')
  return /(?:我|本人)一[^。！？；\n]{1,26}就(?:又|来|要|开始)?追着(?:我|本人)?问|你(?:每次|总是|老是|三天两头|天天)(?:都|又)?(?:来)?(?:追着(?:我|本人)?问|找(?:我|本人)茬)/u.test(plain)
}
export function tiebaReplyPerspectiveIssue(task,target,body){
  const incoming=task?.target
  if(!incoming?.sub_reply_id||target.thread_id!==incoming.thread_id||target.post_id!==incoming.post_id||target.sub_reply_id!==incoming.sub_reply_id||target.reply_uid!==incoming.actor_uid)return ''
  let source;try{source=JSON.parse(task.metadata?.public_context??'null')?.source_context}catch{return ''}
  if(!source?.account_self_uid||source.reply_to_uid!==source.account_self_uid||source.current_speaker_uid!==incoming.actor_uid)return ''
  const question=String(task.body??'').normalize('NFKC').replace(/^\s*回复\s+[^:\n]{1,80}:\s*/u,'')
  if(/[「」『』“”‘’"'《》]/u.test(question))return ''
  // This check only covers an explicit time-to-capability question followed by
  // the same condition being assigned back to the questioner in the draft.
  const condition=question.match(/(?:发展到|等到?|做到)你((?:有|能|会|可以|拿到|取得)[^,.!?，。！？；;\n]{1,16}?)(?:大概|预计|还)?(?:需要|要|得等)(?:多长时间|多少年|多久|几年)/u)?.[1]
  if(!condition)return ''
  const clause=String(body??'').normalize('NFKC').trim().match(/^(?:等到?|等哪天|要是|如果)你(?:真的?|终于|也)?([^,.!?，。！？；;\n]+)/u)?.[1]
  return clause&&(clause===condition||clause===condition+'了')?condition:''
}
const numericQuestion=/多少|几个|几条|几次|几岁|几点|数值|答案|选(?:择)?(?:第|哪|几|项)|(?:回|给|填|报).{0,8}(?:数字|编号|序号)|[1-9一二三].{0,6}(?:还是|或)/u
export function lowInformationTiebaReply(row,{previous_text=''}={}){
  if(typeof row?.text!=='string'||row.content_parts?.some(part=>part.type===3)||/https?:\/\/|\[图片\]|\[贴吧图片\]|[?？]/i.test(row.text))return false
  const body=row.text.normalize('NFKC').replace(/^\s*回复\s+[^:：\n]{1,80}[:：]\s*/u,'').replace(/\[贴吧表情\]/g,'').replace(/[\s!。，、…~]/gu,'')
  if(!body||body.length>64||!/^(?:3+|6+|233+|顶+|帮顶|路过|签到|打卡|水(?:一波|一下)?经验|经验\+?\d+)$/u.test(body))return false
  if(/^\d+$/.test(body)&&numericQuestion.test(previous_text))return false
  return true
}

/** Each text fragment carries its own verified speaker; notification prose is never split into invented authors. */
export function tiebaContextRecord(row,{self_uid='',topic_author_uid='',thread_id='',parent_post_id='',verification='server_read',max_chars=360,allow_empty=false}={}){
  const source_id=String(row?.post_id??row?.sub_reply_id??''),author_uid=String(row?.author_uid??row?.author?.uid??''),raw=typeof row?.text==='string'?row.text:''
  if(!/^[1-9]\d*$/.test(source_id)||!/^[1-9]\d*$/.test(author_uid)||!raw.trim()&&!allow_empty)return null
  const decoded=decodeTiebaPublicText(raw),text=decoded??raw
  const image_count=row.content_parts?.filter(part=>part.type===3).length??0
  return {source_id,...(thread_id?{thread_id}:{}),...(parent_post_id?{parent_post_id}:{}),author_uid,author_name:String(row.name??row.author?.name_show??row.author?.name??'').replace(/[\r\n\t]/g,' ').slice(0,80),author_role:author_uid===self_uid?'account_self':author_uid===topic_author_uid?'topic_author':'participant',...(Number.isSafeInteger(row.floor)&&row.floor>0?{floor:row.floor}:{}),...(Number.isSafeInteger(row.source_at)&&row.source_at>0?{source_at:row.source_at}:{}),reply_to_uid:explicitSourceReplyUid(row)||null,...(image_count?{image_count}:{}),text:text.slice(0,max_chars).toWellFormed(),...(!raw.trim()?{body_empty:true}:{}),...(text.length>max_chars?{text_truncated:true,total_chars:text.length}:{}),...(decoded!==null?{text_encoding:'base64_aes_256_gcm'}:{}),verification}
}

function restoreEncodedTopicQuote(store,record,{thread_id,bar,self_uid}){
  if(record.verification!=='server_read'||record.author_uid!==self_uid||record.text_truncated!==true||!record.text?.startsWith('eyJ'))return record
  const row=store.db.prepare("SELECT body,body_digest,target_json,receipt_json FROM actions WHERE kind='tieba.post' AND platform='tieba' AND status='confirmed' AND json_extract(receipt_json,'$.thread_id')=? AND json_extract(receipt_json,'$.server_id')=? LIMIT 2").all(thread_id,record.source_id)
  if(row.length!==1)return record
  const {body,body_digest,target_json,receipt_json}=row[0],target=JSON.parse(target_json),receipt=JSON.parse(receipt_json),read=receipt.readback
  if(target.bar!==bar||receipt.source!=='server_receipt'||receipt.accepted!==true||read?.author_uid!==self_uid||read.thread_id!==thread_id||read.post_id!==record.source_id||read.floor!==1||read.body_sha256!==body_digest||body.length!==record.total_chars||!body.startsWith(record.text)||createHash('sha256').update(body).digest('hex')!==body_digest)return record
  const text=decodeTiebaPublicText(body)
  if(text===null)return record
  return {...record,text:text.slice(0,480).toWellFormed(),text_truncated:text.length>480,total_chars:text.length,text_encoding:'base64_aes_256_gcm'}
}

/** Only a matching confirmed receipt may recover our own reply's recipient. */
export function verifiedTiebaSelfRecipient(store,{source_id,self_uid,thread_id,parent_post_id}={}){
  if(![source_id,self_uid,thread_id,parent_post_id].every(value=>typeof value==='string'&&/^[1-9]\d*$/.test(value)))return ''
  const rows=store.db.prepare("SELECT body,body_digest,target_json,receipt_json FROM actions WHERE platform='tieba' AND kind='tieba.reply' AND status='confirmed' AND json_extract(receipt_json,'$.server_id')=? LIMIT 2").all(source_id)
  if(rows.length!==1)return ''
  const row=rows[0];let target,receipt
  try{target=JSON.parse(row.target_json);receipt=JSON.parse(row.receipt_json)}catch{return ''}
  const read=receipt?.readback,recipient=target?.reply_uid
  if(!/^[1-9]\d*$/.test(recipient??'')||target.thread_id!==thread_id||target.post_id!==parent_post_id||receipt.source!=='server_receipt'||receipt.accepted!==true||receipt.rejected===true||receipt.code!==undefined&&receipt.code!==0||receipt.reply_uid!==recipient||read?.author_uid!==self_uid||read.post_id!==source_id||read.thread_id!==thread_id||read.parent_post_id!==parent_post_id||read.reply_uid!==recipient||read.body_sha256!==row.body_digest||createHash('sha256').update(row.body).digest('hex')!==row.body_digest)return ''
  return recipient
}

/** Small factual continuity across public threads, bound to this exact UID. No private summaries, learned cards or generated memory. */
const samePeerConversation=(row,conversation)=>{const current=peerConversation(conversation);return !!current&&row.thread_id===current.thread_id&&(row.parent_post_id??null)===current.parent_post_id}
const peerTime=row=>row.fact.source_at??row.recorded_at??0
function trimPeerDialogue(peer,conversation_id){const rows=peer.recent_public_dialogue,index=rows.findIndex(row=>!samePeerConversation(row,conversation_id));rows.splice(index<0?0:index,1)}

function tiebaPendingTopic(incoming,{text,source_at,actor_uid,entity_id}){
  const records=incoming.filter(row=>row.actor_entity_id===entity_id&&(
    row.status==='confirmed'&&row.confirmation==='user_statement'||row.status==='pending'&&
    ['trusted-human-inbound','native-tieba-replies','native-tieba-mentions'].includes(row.pipeline)
  )).map(row=>({
    source_id:row.source_message_id.replace(/^reply:/u,''),source_at:row.source_at,
    text:semanticMessageText(row.text,{platform:'tieba',conversation_id:row.conversation_id}).slice(0,280).toWellFormed(),
    ...peerConversation(row.conversation_id),
  }))
  const reference=pendingTopicReference({text,source_at,records})
  if(!reference)return null
  const record=records.find(row=>row.source_id===reference.source_id&&row.source_at===reference.source_at)
  if(!record)return null
  return {author_uid:actor_uid,author_role:'counterpart',thread_id:record.thread_id,parent_post_id:record.parent_post_id,
    source_id:reference.source_id,source_at:reference.source_at,text:reference.text,
    guide:'这是当前来者以前说的待续事项。只有来信在接着谈这件事时才参考，进展以本人本轮说法为准。'}
}

// Keep continuity tied to a prior publication, following the dsh-spine idea.
function tiebaFollowUp(context,{target,body,source_at},self_uid){
  const {source_context:current,peer_context:peer}=context
  if(target.channel!=='comment'||!target.sub_reply_id||current.source_kind!=='comment_reply'||current.addressed_to_self!==true||current.reply_to_uid!==self_uid||context.encrypted_reply)return null
  if(target.conversation_id!==`thread:${target.thread_id}:${target.post_id}`||!['explicit_reply_uid','verified_sub_reply_quote'].includes(current.recipient_verification))return null
  const text=semanticMessageText(body,{platform:'tieba',conversation_id:target.conversation_id}).replace(/[\p{P}\p{S}\s]+$/gu,'')
  if(!/\p{L}[\s\S]*\p{L}/u.test(text)||/^(?:[嗯哦啊呃哈呵]+|好[吧的]?|行[吧啊]?|对对?|收到|明白了?|晚安|再见)$/u.test(text))return null
  const quote=context.quoted_context?.records?.find(row=>row.source_id!==target.post_id)
  if(quote&&quote.author_uid!==self_uid||current.recipient_verification==='verified_sub_reply_quote'&&!quote)return null
  const prior=peer?.recent_public_dialogue.findLast(row=>
    row.thread_id===target.thread_id&&row.parent_post_id===target.post_id&&row.author_uid===self_uid&&
    row.author_role==='account_self'&&row.reply_to_uid===target.actor_uid&&row.verification==='server_receipt'&&
    row.source_at<source_at&&(!quote||row.source_id===quote.source_id))
  if(!prior)return null
  return {previous_self_reply_source_id:prior.source_id,guide:'仅在来信接着谈同一个观点时，参考你这条已发表的原话继续说。有新事实可以说明具体哪一点改变了看法。'}
}

const mentionLabel=value=>typeof value==='string'?redactText(value.replace(/[\r\n\t]/g,' ').trim()).slice(0,80).toWellFormed():''
/** Names come from the same verified protocol part as the UID, never by scanning @ in prose. */
export function tiebaMentionLabels(row,mentioned_uids,self_uid){
  const labels=[],seen=new Set([self_uid,row.author_uid])
  for(const part of row.content_parts??[]){
    if(part.kind!=='mention'||seen.has(part.uid)||!mentioned_uids.includes(part.uid)||!Number.isSafeInteger(part.start)||!Number.isSafeInteger(part.end)||part.start<0||part.end<=part.start||part.end>row.text.length)continue
    const text=mentionLabel(row.text.slice(part.start,part.end));if(!text)continue
    labels.push({uid:part.uid,text});seen.add(part.uid);if(labels.length===4)break
  }
  return labels
}
export function tiebaReplyContextLimits(store){
  const id=store.getDocument('settings')?.value.platform_document_ids?.tieba??'tieba'
  const config=store.getDocument(id)?.value.tieba?.reply_context
  return {peer_history_limit:config?.peer_history_limit??3,nearby_reply_limit:config?.nearby_reply_limit??4}
}

function tiebaPeerInbound(store,{actor_uid,self_uid,entity_id,conversation,exclude_evidence_id,since_at,before_at,bar,anchored,limit}){
  const sourceId="CASE WHEN e.source_message_id LIKE 'reply:%' THEN substr(e.source_message_id,7) ELSE e.source_message_id END"
  const storedContext="CASE WHEN json_valid(json_extract(link.metadata_json,'$.public_context')) THEN json_extract(link.metadata_json,'$.public_context') END"
  const source=key=>`json_extract(${storedContext},'$.source_context.${key}')`
  const binding=`link.platform='tieba' AND link.kind='activity.incoming' AND link.source_evidence_id=e.id
    AND json_extract(link.metadata_json,'$.execution')='model' AND json_extract(link.metadata_json,'$.human')=1
    AND json_extract(link.target_json,'$.channel')='comment' AND json_extract(link.target_json,'$.actor_uid')=e.actor_uid
    AND json_extract(link.target_json,'$.conversation_id')=e.conversation_id
    AND ('thread:'||json_extract(link.target_json,'$.thread_id')||coalesce(':'||NULLIF(json_extract(link.target_json,'$.post_id'),''),''))=e.conversation_id
    AND json_extract(link.target_json,'$.source_message_id')=(${sourceId})
    AND CAST(link.body AS BLOB)=CAST(e.text AS BLOB)`
  return store.db.prepare(`SELECT e.id,e.conversation_id,e.source_message_id,e.source_at,e.recorded_at,e.text,e.status,e.confirmation,e.actor_entity_id,
      json_extract(e.source_json,'$.nickname') nickname,json_extract(e.source_json,'$.pipeline') pipeline FROM evidence e
    WHERE e.platform='tieba' AND e.actor_uid=? AND e.direction='in' AND e.source_type='user' AND e.visibility='public'
      AND e.status IN ('confirmed','pending','uncertain') AND e.id<>? AND (e.actor_entity_id IS NULL OR e.actor_entity_id=?)
      AND json_extract(e.source_json,'$.kind') IN ('user','human','user_statement')
      AND e.source_at>=? AND (? IS NULL OR e.source_at<?) AND NOT EXISTS (
        SELECT 1 FROM actions link WHERE ${binding} AND ${source('account_self_uid')} IS NOT NULL AND ${source('account_self_uid')}<>?
      ) AND (EXISTS (
        SELECT 1 FROM actions link WHERE ${binding} AND ${source('account_self_uid')}=? AND ${source('current_speaker_uid')}=e.actor_uid
          AND ${source('platform')}='tieba' AND ${source('visibility')}='public' AND coalesce(${source('address_kind')},'')<>'third_party'
          AND (${source('addressed_to_self')}=1 OR ${source('reply_to_uid')}=? OR ${source('mentioned_self')}=1)
          AND (? IS NULL OR json_extract(link.target_json,'$.bar')=?)
      ) OR EXISTS (
        SELECT 1 FROM json_each(?) prior WHERE json_extract(prior.value,'$.conversation_id')=e.conversation_id
          AND json_extract(prior.value,'$.source_id')=(${sourceId}) AND e.source_at<=json_extract(prior.value,'$.at')
      )) ORDER BY CASE WHEN e.conversation_id=? THEN 0 ELSE 1 END,e.source_at DESC,e.recorded_at DESC,e.id DESC LIMIT ?`)
    .all(actor_uid,exclude_evidence_id,entity_id,since_at,before_at,before_at,self_uid,self_uid,self_uid,bar??null,bar??null,JSON.stringify(anchored),conversation,limit)
}

export function publicTiebaPeerContext(store,{actor_uid,self_uid,conversation_id='',bar,since_at=0,exclude_evidence_id='',history_limit=tiebaReplyContextLimits(store).peer_history_limit,max_chars=Math.max(1000,history_limit*330),before_at=null,include_public_name=false,pending_topic_text=''}={}){
  if(history_limit===0||store.getDocument('settings')?.value.memory?.enabled===false||!/^[1-9]\d*$/.test(actor_uid??'')||!/^[1-9]\d*$/.test(self_uid??'')||actor_uid===self_uid||self_uid!==tiebaPublicEventAccount(store))return null
  const identity=store.getPlatformIdentity('tieba',actor_uid);if(!identity||identity.role==='account')return null
  const forum=bar===undefined?undefined:canonicalBar(bar),since=Math.max(historyStart(store),since_at)
  const entity=store.db.prepare("SELECT short_ref FROM entities WHERE id=? AND kind='person'").get(identity.entity_id),current=peerConversation(conversation_id),current_thread=current?.thread_id??'',records=[],anchored=[],key=id=>String(id??'').replace(/^reply:/,'')
  const outgoing=nativeTiebaPeerReplyReceipts({store,account_uid:self_uid,peer_uid:actor_uid,bar:forum,since_at:since,before_at:before_at??undefined,thread_id:current?.thread_id,parent_post_id:current?.parent_post_id})
  for(const row of outgoing){
    const parent=row.parent_post_id??null,conversation='thread:'+row.thread_id+(parent?':'+parent:'')
    if(parent)anchored.push({conversation_id:conversation,source_id:row.parent_sub_reply_id??parent,at:row.at})
    records.push({conversation_id:conversation,recorded_at:row.at,fact:{thread_id:row.thread_id,parent_post_id:parent,source_id:row.post_id,author_uid:self_uid,author_role:'account_self',reply_to_uid:actor_uid,text:row.text.slice(0,120).toWellFormed(),...(row.total_chars>120?{text_truncated:true,total_chars:row.total_chars}:{}),source_at:row.at,verification:'server_receipt'}})
    if(records.length>=Math.max(12,history_limit*2))break
  }
  const incoming=tiebaPeerInbound(store,{actor_uid,self_uid,entity_id:identity.entity_id,conversation:conversation_id,exclude_evidence_id,since_at:since,
    before_at,bar:forum,anchored,limit:Math.max(40,history_limit*2)}).filter(row=>peerConversation(row.conversation_id)&&/^[1-9]\d*$/.test(key(row.source_message_id)))
  for(const row of incoming){const coordinates=peerConversation(row.conversation_id),source_id=key(row.source_message_id);if(lowInformationTiebaReply({text:row.text}))continue;records.push({conversation_id:row.conversation_id,recorded_at:row.recorded_at,fact:{...coordinates,source_id,author_uid:actor_uid,author_role:'counterpart',text:row.text.slice(0,120).toWellFormed(),...(row.text.length>120?{text_truncated:true,total_chars:row.text.length}:{}),source_at:row.source_at,verification:'public_user_statement'}})}
  const conversation=String(conversation_id??'')
  records.sort((a,b)=>Number(b.conversation_id===conversation)-Number(a.conversation_id===conversation)||peerTime(b)-peerTime(a)||(b.recorded_at??0)-(a.recorded_at??0))
  const selected=[],seen=new Set();for(const row of records){const key=row.fact.thread_id+':'+row.fact.source_id;if(seen.has(key))continue;seen.add(key);selected.push(row);if(selected.length===history_limit)break}
  const public_name=include_public_name?incoming.map(row=>mentionLabel(row.nickname)).find(Boolean):''
  const result={uid:actor_uid,entity_ref:entity?.short_ref??identity.entity_id,known_before:incoming.length>0||records.length>0,seen_in_other_threads:!!current_thread&&(incoming.some(row=>peerConversation(row.conversation_id).thread_id!==current_thread)||records.some(row=>row.fact.thread_id!==current_thread)),recent_public_dialogue:selected.map(row=>row.fact),...(public_name?{public_name}:{})}
  while(selected.length&&JSON.stringify(result).length>max_chars){selected.pop();result.recent_public_dialogue=selected.map(row=>row.fact)}
  result.recent_public_dialogue=selected.sort((a,b)=>peerTime(a)-peerTime(b)||(a.recorded_at??0)-(b.recorded_at??0)).map(row=>row.fact)
  if(pending_topic_text&&current&&Number.isSafeInteger(before_at)){
    const pending_topic=tiebaPendingTopic(incoming,{text:pending_topic_text,source_at:before_at,actor_uid,entity_id:identity.entity_id})
    if(pending_topic&&JSON.stringify({...result,pending_topic}).length<=max_chars)result.pending_topic=pending_topic
  }
  return result
}

function mentionedTiebaPeople(store,context,source,self_uid){
  const {mention_labels,source_context}=context,seen=new Set([self_uid,source.actor_uid]),people=[]
  if(source_context.platform!=='tieba'||source_context.visibility!=='public'||!Array.isArray(source_context.mentioned_uids)||!peerConversation(source.conversation_id))return people
  for(const uid of source_context.mentioned_uids){
    if(typeof uid!=='string'||!/^[1-9]\d*$/.test(uid)||seen.has(uid))continue
    seen.add(uid)
    const peer=publicTiebaPeerContext(store,{actor_uid:uid,self_uid,conversation_id:source.conversation_id,before_at:source.source_at,include_public_name:true,history_limit:3,max_chars:900})
    const mention_text=mentionLabel(Array.isArray(mention_labels)?mention_labels.find(label=>label?.uid===uid)?.text:'')
    people.push({uid,...(mention_text?{mention_text}:peer?.public_name?{public_name:peer.public_name}:{}),known_before:peer?.known_before??false,seen_in_other_threads:peer?.seen_in_other_threads??false,recent_public_dialogue:(peer?.recent_public_dialogue??[]).map(fact=>fact.author_uid===uid?{...fact,author_role:'mentioned_person'}:fact)})
    if(people.length===4)break
  }
  return people
}

/** Refresh a model-only view when a queued notification predates the current context format. Stored evidence remains unchanged. */
export function currentTiebaIncomingView(store,batch,self_uid){
  if(batch.platform!=='tieba'||batch.kind!=='activity.incoming'||!/^[1-9]\d*$/.test(self_uid??''))return batch
  const {peer_history_limit,nearby_reply_limit}=tiebaReplyContextLimits(store)
  const tasks=batch.tasks.map(task=>{
    let envelope;try{envelope=JSON.parse(task.metadata?.public_context??'null')}catch{return task}
    const source=task.source_evidence_id?store.db.prepare("SELECT actor_uid,conversation_id,text,source_at FROM evidence WHERE id=? AND platform='tieba' AND direction='in' AND source_type='user' AND visibility='public'").get(task.source_evidence_id):null
    if(!source||source.actor_uid!==task.target.actor_uid||source.conversation_id!==task.target.conversation_id||source.text!==task.body||envelope?.source_context?.account_self_uid!==self_uid||envelope.source_context.current_speaker_uid!==source.actor_uid)return task
    const {public_image_sources=[],...context}=envelope
    if(!Array.isArray(public_image_sources))return task
    let events=tiebaEventsForIncoming(store,task.target,task.body,context,source.source_at??undefined)
    const campaignThread=nativePlatformDocument(store,'tieba')?.value.tieba?.avatar_campaign_thread_id
    if(task.metadata.avatar_followup_of&&task.target.thread_id===campaignThread&&context.source_context.topic_author_uid===self_uid){
      // Drawing instructions apply when the image is made, including older sign-ups.
      const campaignId='avatar-campaign-impression-'+campaignThread
      const campaign=tiebaEventsForIncoming(store,task.target,task.body,context).find(event=>event.id===campaignId)
      const rules=campaign?.facts.filter(fact=>fact.source==='owner_confirmed'&&fact.source_thread_id===campaignThread&&
        fact.bar===task.target.bar&&fact.target==='本帖报名者'&&!fact.withhold_operator)
      if(rules?.length)events=[{...campaign,facts:rules},...events.filter(event=>event.id!==campaignId)].slice(0,2)
    }
    if(events.length)context.shared_events=events
    const decoded=decodeTiebaPublicText(task.body)
    if(decoded!==null)context.incoming_text_encoding='base64_aes_256_gcm'
    if(tiebaThreadUsesEncryptedReplies(store,task.target.thread_id))context.encrypted_reply=true
    if(context.quoted_context?.authorship==='mixed_or_unresolved')context.quoted_context={records:[],unresolved_notification_excerpt_omitted:true,authority:'quoted_public_source'}
    const restoreRecord=raw=>{
      const record=decoded===null&&!context.encrypted_reply?raw:restoreEncodedTopicQuote(store,raw,{thread_id:task.target.thread_id,bar:task.target.bar,self_uid})
      if(record.author_uid!==self_uid||record.reply_to_uid)return record
      const reply_to_uid=verifiedTiebaSelfRecipient(store,{source_id:record.source_id,self_uid,thread_id:task.target.thread_id,parent_post_id:task.target.post_id})
      return reply_to_uid?{...record,reply_to_uid,recipient_verification:'confirmed_local_receipt'}:record
    }
    if(Array.isArray(context.quoted_context?.records))context.quoted_context={...context.quoted_context,records:context.quoted_context.records.map(restoreRecord)}
    if(context.thread_context?.topic)context.thread_context={...context.thread_context,topic:restoreRecord(context.thread_context.topic)}
    const identity=store.getPlatformIdentity('tieba',source.actor_uid);context.speaker={uid:source.actor_uid,name:identity?.display_name??'',role:'counterpart'};delete context.peer_context
    if(Number.isSafeInteger(source.source_at)&&source.source_at>0){
      const target=task.target,current=context.source_context
      const eligibleTopic=target.channel==='comment'&&source.conversation_id===`thread:${target.thread_id}:${target.post_id}`&&
        current.platform==='tieba'&&current.visibility==='public'&&current.address_kind!=='third_party'&&
        !context.encrypted_reply&&decoded===null
      const pending_topic_text=eligibleTopic?semanticMessageText(task.body,{platform:'tieba',conversation_id:source.conversation_id}):''
      const peer=publicTiebaPeerContext(store,{actor_uid:source.actor_uid,self_uid,conversation_id:source.conversation_id,exclude_evidence_id:task.source_evidence_id,
        history_limit:peer_history_limit,max_chars:Math.max(1200,peer_history_limit*450+500),before_at:source.source_at,pending_topic_text})
      if(peer)context.peer_context=peer
    }
    const relationship=tiebaRelationship(store,{account_uid:self_uid,actor_uid:source.actor_uid,before_at:source.source_at})
    if(relationship)context.relationship=relationship
    else delete context.relationship
    if(Array.isArray(context.nearby_context?.records)){
      const records=context.nearby_context.records
      if(!nearby_reply_limit)delete context.nearby_context
      else context.nearby_context={...context.nearby_context,records:records.slice(Math.max(0,records.length-nearby_reply_limit))}
    }
    const mentioned=mentionedTiebaPeople(store,context,source,self_uid);delete context.mention_labels;delete context.mentioned_people
    if(mentioned.length)context.mentioned_people=mentioned
    const pack=()=>JSON.stringify({...context,...(public_image_sources.length?{public_image_sources}:{})})
    const tooLong=()=>pack().length>TIEBA_INCOMING_CONTEXT_CHARS
    // Current target, topic and parent are immutable. Trim other mentioned
    // participants before reducing either of the two reply history windows.
    if(context.relationship&&tooLong())delete context.relationship
    while(mentioned.length&&tooLong())mentioned.pop()
    if(!mentioned.length)delete context.mentioned_people
    if(context.peer_context?.pending_topic&&tooLong())delete context.peer_context.pending_topic
    while(tooLong()){
      const peerCount=context.peer_context?.recent_public_dialogue?.length??0
      const nearbyCount=context.nearby_context?.records?.length??0
      if(peerCount>1&&peerCount>=nearbyCount)trimPeerDialogue(context.peer_context,source.conversation_id)
      else if(nearbyCount>1)context.nearby_context.records.shift()
      else break
    }
    const continuity=tiebaFollowUp(context,{target:task.target,body:decoded??task.body,source_at:source.source_at},self_uid)
    if(continuity){
      context.peer_context.continuity=continuity
      if(tooLong())delete context.peer_context.continuity
    }
    const address=context.source_context,target=task.target
    if(peer_history_limit>0&&target.channel==='comment'&&target.sub_reply_id===target.source_message_id&&address.addressed_to_self===true&&address.reply_to_uid===self_uid&&decoded===null&&!context.encrypted_reply){
      const stance=nativeStanceContinuity(store,{platform:'tieba',self_uid,actor_uid:source.actor_uid,conversation_id:source.conversation_id,
        source_message_id:target.source_message_id,source_at:source.source_at,text:source.text})
      if(stance){context.stance_continuity=stance;if(tooLong())delete context.stance_continuity}
    }
    const public_context=pack();if(public_context.length>TIEBA_INCOMING_CONTEXT_CHARS)return task
    return {...task,...(decoded!==null?{body:decoded}:{}),metadata:{...task.metadata,public_context}}
  })
  return {...batch,tasks}
}
