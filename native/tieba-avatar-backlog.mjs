import { nativePlatformDocument, nativeModuleEnabled } from './channel-modules.mjs'
import { isPlainObject } from './contracts.mjs'
import { NATIVE_OUTBOX_STATUS_SQL } from './outbox.mjs'
import { NativeSocialParticipation } from './social-participation.mjs'
import { tiebaPublicEventAccount, tiebaPublicEventDocument } from './tieba-public-events.mjs'
import { tiebaBarRepliesIgnored, tiebaThreadReplyPaused } from './tieba-target.mjs'

const validId = value => typeof value === 'string' && /^[1-9]\d{0,29}$/u.test(value)
const open = new Set(['draft','queued','leased','running','submitting','submitted'])
const protectedImage = new Set([...open,'confirmed','unknown'])
// Both expressions must match for an unranked entry. The owner's ranked list
// can also contain brief or contextual sign-ups that are not recognizable here.
const requestPicture = /(?:给我|帮我|替我|给咱|帮咱)[^，。！？\n]{0,8}画|画画?我(?:的|呀|呗|吧|啊)?|(?:求|蹲)(?:(?:一个|一张|张|个))?(?:画|头像)|(?:报名|排个队)[^。！？\n]{0,16}(?:画|头像)|(?:按|照|参考)(?:你对我的印象|我的头像)[^。！？\n]{0,12}画/u
const queuedInText = /排(?:上(?:队)?了|上队|进|在|到|着|队|后头)|(?:等|下一轮|下轮)[^。！？\n]{0,10}(?:再画|给你画|画你|画)|等(?:下一轮|下轮)|(?:第)?[一二三四五六七八九十百\d]{1,9}(?:号|位)|(?:登记|记上|算上)了|(?:欠你|补你)一张/u
export const TIEBA_AVATAR_BATCH_SIZE=2
const avatarScopeKey = (post, actor) => `${post}:${actor}`

function rankings(store, thread_id, account_uid, now) {
  const doc = tiebaPublicEventDocument(store)
  const event = doc.value.events.find(row => row.id === 'avatar-campaign-pending-order-' + thread_id &&
    row.account_uid === account_uid && row.thread_ids.length === 1 && row.thread_ids[0] === thread_id)
  const result = new Map()
  for (const fact of event?.facts ?? []) {
    if (fact.source !== 'owner_confirmed' || fact.source_thread_id !== thread_id || !fact.bar || fact.at > now) continue
    for (const entry of (fact.result ?? '').matchAll(/第\s*(\d{1,3})\s*名?\s*[:：、]?\s*([^。；;\n]+)/gu)) {
      const label = entry[2].split(/[（(]/u,1)[0].trim()
      const id = /(?:^|\s)([1-9]\d{8,29})$/u.exec(label)?.[1]
      const rank = Number(entry[1])
      if (id && rank > 0) result.set(id, Math.min(rank, result.get(id) ?? Infinity))
    }
  }
  return result
}

function existingAvatarScopes(store, thread_id) {
  const scopes = new Set()
  const rows = store.db.prepare(`SELECT manifest_json FROM assets WHERE kind='image' AND media_type LIKE 'image/%' AND
    (json_extract(manifest_json,'$.avatar_reply.thread_id')=? OR EXISTS (SELECT 1 FROM json_each(manifest_json,'$.registrations') r
      WHERE json_extract(r.value,'$.manifest.avatar_reply.thread_id')=?))`).all(thread_id,thread_id)
  for (const row of rows) {
    const manifest = JSON.parse(row.manifest_json)
    const grants = [manifest.avatar_reply,...(Array.isArray(manifest.registrations) ? manifest.registrations : []).map(item=>item?.manifest?.avatar_reply)]
    for (const grant of grants) {
      if (grant?.bar && grant.thread_id === thread_id && validId(grant.post_id) && validId(grant.reply_uid))
        scopes.add(avatarScopeKey(grant.post_id,grant.reply_uid))
    }
  }
  return scopes
}

function qualifies(row, target, metadata, context, thread_id, account_uid, now) {
  const source = context?.source_context, topic = context?.thread_context?.topic
  const {post_id,sub_reply_id,source_message_id,actor_uid,conversation_id} = target
  if (target.no_publication === true || metadata.no_publication === true || target.channel !== 'comment' || !target.bar ||
    target.thread_id !== thread_id || !validId(post_id) || !validId(actor_uid) || actor_uid === account_uid ||
    conversation_id !== `thread:${thread_id}:${post_id}` || source_message_id !== (sub_reply_id || post_id) ||
    sub_reply_id && (!validId(sub_reply_id) || sub_reply_id === post_id || target.reply_uid !== actor_uid)) return false
  return source?.platform === 'tieba' && source.visibility === 'public' && source.current_speaker_uid === actor_uid &&
    source.account_self_uid === account_uid && source.topic_author_uid === account_uid && source.source_kind === (sub_reply_id?'comment_reply':'topic_comment') &&
    context.thread_context?.thread_id === thread_id && topic?.verification === 'server_read' && topic.thread_id === thread_id &&
    topic.floor === 1 && topic.author_uid === account_uid && validId(topic.source_id) && topic.source_id !== post_id &&
    row.actor_uid === actor_uid && row.conversation_id === conversation_id &&
    row.source_message_id === `reply:${source_message_id}` && row.text === row.body && Number.isSafeInteger(row.source_at) && row.source_at > 0 && row.source_at <= now
}

function isAcknowledgement(reply, target, batchId, account_uid, source_at) {
  const receipt = reply.receipt
  return reply.status === 'confirmed' && !reply.target.asset_ids?.length && reply.metadata.prepared_in?.round_id === batchId &&
    (reply.target.sub_reply_id ?? '') === (target.sub_reply_id ?? '') && reply.target.reply_uid === target.actor_uid &&
    receipt.source === 'server_receipt' && receipt.accepted === true && receipt.account_uid === account_uid && validId(receipt.server_id) &&
    receipt.readback?.thread_id === target.thread_id && receipt.readback.parent_post_id === target.post_id &&
    (receipt.readback.parent_sub_reply_id ?? '') === (target.sub_reply_id ?? '') && receipt.readback.author_uid === account_uid &&
    receipt.readback.post_id === receipt.server_id && Number.isSafeInteger(receipt.readback.source_at) && receipt.readback.source_at >= source_at &&
    queuedInText.test(reply.body)
}

/** This grouping is only for verified public signups in the account's own campaign. */
export function isNativeTiebaAvatarBatchCandidate(task,{thread_id,account_uid,now},readEvidence){
  const target=task.target, metadata=task.metadata
  if(!thread_id||!account_uid||task.platform!=='tieba'||task.kind!=='activity.incoming'||
    metadata.execution!=='model'||metadata.trigger!=='incoming'||metadata.human!==true||metadata.heavy||
    target.thread_id!==thread_id||!task.source_evidence_id||
    (!metadata.avatar_followup_of&&!requestPicture.test(task.body)))return false
  let context
  try{context=JSON.parse(metadata.public_context)}catch{return false}
  const evidence=readEvidence(task.source_evidence_id)
  return !!evidence&&qualifies({...evidence,body:task.body},target,metadata,context,thread_id,account_uid,now)
}

export function findNativeTiebaAvatarFollowup(store,options){
  return findNativeTiebaAvatarFollowups(store,options,1)[0]??null
}

/** Select untouched applications already acknowledged. Enqueue in the same transaction. */
export function findNativeTiebaAvatarFollowups(store,{thread_id,account_uid,now=store.now()}={},limit=TIEBA_AVATAR_BATCH_SIZE) {
  const config = nativePlatformDocument(store,'tieba')?.value.tieba
  if (!validId(thread_id) || !validId(account_uid) || !Number.isSafeInteger(now) || !nativeModuleEnabled(store,'tieba') ||
    config?.avatar_campaign_thread_id !== thread_id || tiebaPublicEventAccount(store) !== account_uid ||
    config.permissions?.reply !== true || config.permissions?.sub_reply !== true || config.permissions?.images !== true ||
    tiebaThreadReplyPaused(config,thread_id,now)) return []

  const followups = store.db.prepare(`SELECT id,status,target_json,metadata_json FROM actions
    WHERE platform='tieba' AND kind='activity.incoming' AND json_extract(target_json,'$.thread_id')=?
    AND json_type(metadata_json,'$.avatar_followup_of')='text'`).all(thread_id)
  if (followups.some(row=>open.has(row.status))) return []
  const consumed = new Set(followups.map(row=>JSON.parse(row.metadata_json).avatar_followup_of))
  const batchIds = new Set(followups.map(row=>JSON.parse(row.metadata_json).batch_id).filter(Boolean))
  const occupied = new Set(followups.map(row=>{
    const {post_id,actor_uid}=JSON.parse(row.target_json)
    return avatarScopeKey(post_id,actor_uid)
  }))
  for (const scope of existingAvatarScopes(store,thread_id)) occupied.add(scope)

  const repliesByFloor = new Map(), followupPublications = new Set()
  const replyRows = store.db.prepare(`SELECT id,(${NATIVE_OUTBOX_STATUS_SQL}) status,target_json,body,metadata_json,receipt_json FROM actions
    WHERE platform='tieba' AND kind='tieba.reply' AND json_extract(target_json,'$.thread_id')=?`).all(thread_id)
  for (const row of replyRows) {
    const target = JSON.parse(row.target_json), metadata = JSON.parse(row.metadata_json), receipt = JSON.parse(row.receipt_json)
    if (batchIds.has(metadata.prepared_in?.round_id)) {
      if (open.has(row.status)) return []
      followupPublications.add(row.id)
    }
    if (target.asset_ids?.length && protectedImage.has(row.status)) {
      const recipient = target.reply_uid ?? receipt.reply_uid ?? receipt.readback?.reply_uid
      if (validId(recipient)) occupied.add(avatarScopeKey(target.post_id,recipient))
      else if (!target.sub_reply_id) occupied.add(avatarScopeKey(target.post_id,''))
    }
    let list = repliesByFloor.get(target.post_id)
    if (!list) repliesByFloor.set(target.post_id,list=[])
    list.push({status:row.status,target,metadata,receipt,body:row.body})
  }
  if (followupPublications.size) {
    const carriers=store.db.prepare(`SELECT json_extract(target_json,'$.action_id') id FROM actions
      WHERE platform='tieba' AND kind='activity.incoming' AND status IN ('draft','queued','leased','running','submitting','submitted')
      AND json_extract(metadata_json,'$.execution')='publication'`).all()
    if (carriers.some(row=>followupPublications.has(row.id))) return []
  }

  const rank = rankings(store,thread_id,account_uid,now), participation = new NativeSocialParticipation({store,now:()=>now})
  const candidates = []
  const inbox = store.db.prepare(`SELECT a.id,a.target_json,a.metadata_json,a.body,a.source_evidence_id,
    e.actor_uid,e.conversation_id,e.source_message_id,e.text,e.source_at FROM actions a JOIN evidence e ON e.id=a.source_evidence_id
    WHERE a.platform='tieba' AND a.kind='activity.incoming' AND a.status='completed' AND json_extract(a.target_json,'$.thread_id')=?
    AND json_extract(a.metadata_json,'$.execution')='model' AND json_extract(a.metadata_json,'$.trigger')='incoming'
    AND json_extract(a.metadata_json,'$.human')=1 AND json_extract(a.metadata_json,'$.model_started')=1
    AND json_extract(a.metadata_json,'$.avatar_followup_of') IS NULL AND e.platform='tieba' AND e.kind='message'
    AND e.direction='in' AND e.source_type='user' AND e.visibility='public' AND e.status IN ('confirmed','pending','uncertain')
    AND json_extract(e.source_json,'$.kind') IN ('user','human','user_statement')
    ORDER BY e.source_at,a.id`).all(thread_id)
  for (const row of inbox) {
    if (consumed.has(row.id)) continue
    const target = JSON.parse(row.target_json), metadata = JSON.parse(row.metadata_json), public_context = metadata.public_context
    let context
    try {context=JSON.parse(public_context)} catch {continue}
    if (tiebaBarRepliesIgnored(config,target.bar) || !isPlainObject(context) || !qualifies(row,target,metadata,context,thread_id,account_uid,now) ||
      occupied.has(avatarScopeKey(target.post_id,target.actor_uid)) || occupied.has(avatarScopeKey(target.post_id,'')) ||
      tiebaThreadReplyPaused(config,thread_id,now,row.source_at,{unknown_source_blocks:true}) ||
      participation.paused({platform:'tieba',account_uid,actor_uid:target.actor_uid,conversation_id:target.conversation_id,source_evidence_id:row.source_evidence_id,source_at:row.source_at})) continue
    const priority = rank.get(target.source_message_id) ?? (target.sub_reply_id ? undefined : rank.get(target.post_id))
    if (priority === undefined && (!requestPicture.test(row.body) || !(repliesByFloor.get(target.post_id) ?? []).some(reply=>isAcknowledgement(reply,target,metadata.batch_id,account_uid,row.source_at)))) continue
    candidates.push({id:row.id,target,body:row.body,source_evidence_id:row.source_evidence_id,public_context,source_at:row.source_at,rank:priority??Number.MAX_SAFE_INTEGER})
  }
  candidates.sort((a,b)=>a.rank-b.rank||a.source_at-b.source_at||a.id.localeCompare(b.id))
  const selected=[],floors=new Set()
  for(const {rank:_,...candidate} of candidates){
    if(floors.has(candidate.target.post_id))continue
    floors.add(candidate.target.post_id)
    selected.push(candidate)
    if(selected.length>=limit)break
  }
  return selected
}
