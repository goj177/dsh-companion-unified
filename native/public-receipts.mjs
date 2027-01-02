import {nativeModuleEnabled} from './channel-modules.mjs'
import {nativeActionConfirmation} from './action-recall.mjs'
import {actionVisibility} from './outbox.mjs'
import {digest} from './memory-rules.mjs'
import {journalCandidateIndex} from './journal-search-index.mjs'
import {nativeMemorySourceReadPolicy} from './memory-provenance.mjs'

const numeric=value=>typeof value==='string'&&/^[1-9]\d{0,29}$/.test(value)
const publicKinds={tieba:['tieba.reply','tieba.post'],bilibili:['bilibili.comment','bilibili.reply','bilibili.dynamic']}
const parse=value=>{try{return JSON.parse(value)}catch{return null}}
export const normalizedQuote=value=>typeof value==='string'?value.normalize('NFKC').replace(/[\s\p{Cf}\uFE00-\uFE0F]/gu,''):''
const select=`SELECT id,platform,kind,status,body,body_digest,target_json,receipt_json,confirmed_at,source_evidence_id,
  json_extract(metadata_json,'$.prepared_in.round_id') round_id FROM actions`
const publicFilter=`WHERE platform=? AND status='confirmed'
  AND kind IN ('tieba.reply','tieba.post','bilibili.comment','bilibili.reply','bilibili.dynamic')
  AND coalesce(json_extract(target_json,'$.channel'),'comment') IN ('comment','dynamic')
  AND (json_extract(target_json,'$.conversation_id') IS NULL OR
    (platform='bilibili' AND kind='bilibili.reply' AND coalesce(json_extract(target_json,'$.channel'),'comment')='comment'
      AND json_extract(target_json,'$.conversation_id')='comment:'||json_extract(target_json,'$.object_type')||':'||
        json_extract(target_json,'$.object_id')||':'||json_extract(target_json,'$.root_reply_id')))
  AND json_extract(target_json,'$.via') IS NULL
  AND coalesce(json_extract(metadata_json,'$.prepared_in.visibility'),'public')='public'
  AND coalesce(json_extract(metadata_json,'$.sharing.origin.visibility'),'public')='public'
  AND (source_evidence_id IS NULL OR EXISTS (SELECT 1 FROM evidence WHERE id=actions.source_evidence_id AND visibility='public'))`

// The keyword index is only a locator. Never return an indexed snippet or
// trust an old index to determine visibility, text, authorship or delivery.
function indexedPublications(store,platform,terms,since){
  const index=journalCandidateIndex(store)
  if(!index||!terms.length)return []
  const tail=store.db.prepare('SELECT max(rowid) n FROM evidence').get().n
  const hit=index.candidates('dialogue',terms.slice(0,3),0,tail)
  if(!hit?.ids.length)return []
  // The service journal may have no text. Locate the actual retained public
  // receipt evidence instead, then join by platform + server ID.
  const items=store.db.prepare(`SELECT e.id,e.source_message_id,e.text FROM json_each(?) j
    CROSS JOIN evidence e ON e.rowid=j.value
    WHERE e.platform=? AND e.visibility='public' AND e.direction='out' AND e.status='confirmed'
      AND e.source_type='server_action' AND e.confirmation='server_receipt' AND e.source_at>=?
    ORDER BY e.source_at DESC LIMIT 32`).all(JSON.stringify(hit.ids.slice(-512)),platform,since)
  return items.filter(e=>numeric(e.source_message_id)&&typeof e.text==='string'&&terms.some(t=>e.text.toLowerCase().includes(t))&&
    usablePublicSource(store,e.id,since)).map(e=>e.source_message_id)
}

export function publicReceiptRows(store,platform,{publication_id,since=0,until=8640000000000000,limit=300,terms=[]}={}){
  if(!Object.hasOwn(publicKinds,platform))return []
  if(publication_id)return store.db.prepare(select+' '+publicFilter+
    " AND json_extract(receipt_json,'$.server_id') IS NOT NULL AND json_extract(receipt_json,'$.server_id')=? LIMIT 4").all(platform,publication_id)
  const indexed=store.db.prepare("SELECT 1 FROM sqlite_master WHERE type='index' AND name='idx_action_confirmed_recent'").get()
  const rows=store.db.prepare(select+(indexed?' INDEXED BY idx_action_confirmed_recent ':' ')+publicFilter+
    ' AND updated_at IS NOT NULL AND updated_at BETWEEN ? AND ? ORDER BY updated_at DESC LIMIT ?').all(platform,since,until,limit)
  if(terms.length){
    const seen=new Set(rows.map(r=>r.id))
    for(const id of new Set(indexedPublications(store,platform,terms,since))){
      for(const row of publicReceiptRows(store,platform,{publication_id:id}))if(!seen.has(row.id)){
        rows.push(row);seen.add(row.id)
      }
    }
  }
  return rows
}

export function usablePublicSource(store,id,since){
  const row=store.db.prepare(`SELECT id,platform,conversation_id,visibility,source_at,source_type,direction,status
    FROM evidence WHERE id=? AND visibility='public' AND status IN ('confirmed','pending','uncertain')`).get(id)
  if(!row||since&&!(row.source_at>=since)||!nativeMemorySourceReadPolicy({store,evidence:row}).allowed)return false
  return !store.db.prepare(`SELECT 1 FROM relations r JOIN memory_entries m ON r.subject_id=m.id
    WHERE r.object_kind='evidence' AND r.object_id=? AND r.relation='supported_by' AND r.subject_kind='memory_entry'
    AND m.status IN ('forgotten','stale','expired','pending_conflict') LIMIT 1`).get(id)
}

// Some pre-UID Bilibili receipts can be paired with a later official thread
// read. Cache only candidate IDs. Re-read and validate every proof in the
// same snapshot as the action. Never amend an immutable historical receipt.
const quoteIndexes=new WeakMap()
export function historicalQuoteIndex(store){
  const ids=new Map()
  const rows=store.db.prepare(`SELECT id,json_extract(metadata_json,'$.public_context') context FROM actions
    WHERE platform='bilibili' AND kind='activity.incoming' AND json_extract(metadata_json,'$.execution')='model'
      AND json_extract(target_json,'$.parent_reply_id') IS NOT NULL ORDER BY created_at DESC LIMIT 4096`)
  for(const row of rows.iterate()){
    const q=parse(row.context)?.quoted_context
    if(!numeric(q?.source_id)||q.verification!=='server_read')continue
    if(!ids.has(q.source_id))ids.set(q.source_id,[])
    const bucket=ids.get(q.source_id)
    if(bucket.length<4)bucket.push(row.id)
  }
  return ids
}

// Desktop reads run on the existing serial reader. While warming up, report
// only the old receipt instead of delaying a turn or guessing its author.
export async function warmHistoricalQuotes(store,reader){
  if(!nativeBiliHistory(store))return
  if(!quoteIndexes.has(store))quoteIndexes.set(store,new Map())
  const ids=await reader.run('bilibili_quoted_authors')
  if(ids instanceof Map)quoteIndexes.set(store,ids)
}
function nativeBiliHistory(store){
  return store.getDocument('settings')?.value.memory?.enabled!==false&&nativeModuleEnabled(store,'bilibili')
}
function quoteIds(store,post){
  if(!quoteIndexes.has(store))quoteIndexes.set(store,historicalQuoteIndex(store))
  return quoteIndexes.get(store).get(post)??[]
}
function historicalAuthor(store,row,target,receipt,account,since){
  if(row.platform!=='bilibili'||row.kind==='bilibili.dynamic'||!numeric(target.object_type)||!row.body||row.body.length>=300)return false
  for(const id of quoteIds(store,receipt.server_id)){
    const saved=store.db.prepare(`SELECT a.target_json,json_extract(a.metadata_json,'$.public_context') context,
      e.id,e.actor_uid,e.conversation_id,e.source_at,e.source_message_id FROM actions a JOIN evidence e ON e.id=a.source_evidence_id
      WHERE a.id=? AND a.platform='bilibili' AND a.kind='activity.incoming' AND json_extract(a.metadata_json,'$.execution')='model'
      AND e.platform='bilibili' AND e.source_type='user' AND e.direction='in' AND e.visibility='public' AND a.body=e.text`).get(id)
    if(!saved)continue
    const t=parse(saved.target_json),ctx=parse(saved.context),s=ctx?.source_context,q=ctx?.quoted_context
    if(!t||t.channel&&t.channel!=='comment'||t.object_type!==target.object_type||t.object_id!==target.object_id||
      t.root_reply_id!==(target.root_reply_id||receipt.server_id)||!numeric(t.parent_reply_id)||
      t.conversation_id!=='comment:'+t.object_type+':'+t.object_id+':'+t.root_reply_id||
      saved.conversation_id!==t.conversation_id||t.actor_uid!==saved.actor_uid||t.actor_uid===account||
      saved.source_message_id!=='comment:'+t.parent_reply_id||saved.source_at<row.confirmed_at-60000||
      s?.platform!=='bilibili'||s.visibility!=='public'||s.account_self_uid!==account||s.current_speaker_uid!==t.actor_uid||
      s.reply_to_uid!==account||q?.authority!=='quoted_public_source'||q.verification!=='server_read'||
      q.source_id!==receipt.server_id||q.author_uid!==account||q.text!==row.body)continue
    if(usablePublicSource(store,saved.id,since))return true
  }
  return false
}

// Some older replies retain their public parent comment as a conversation.
// Only the exact public coordinates used by the Bilibili reader are valid.
function publicConversation(row,target){
  if(target.conversation_id==null)return true
  return row.platform==='bilibili'&&row.kind==='bilibili.reply'&&(target.channel??'comment')==='comment'&&
    ['object_type','object_id','root_reply_id','parent_reply_id'].every(k=>numeric(target[k]))&&
    (target.actor_uid===undefined||numeric(target.actor_uid))&&
    target.conversation_id==='comment:'+target.object_type+':'+target.object_id+':'+target.root_reply_id
}

export function verifiedPublicReceipt(store,row,account_uid,{args={},phrase='',since=0}={}){
  const {platform}=row
  if(!numeric(account_uid)||!Object.hasOwn(publicKinds,platform))return
  const target=parse(row.target_json),receipt=parse(row.receipt_json),read=receipt?.readback??{}
  if(!target||typeof row.body!=='string'||!Number.isSafeInteger(row.confirmed_at)||row.confirmed_at>store.now()||
    !publicKinds[platform].includes(row.kind)||!numeric(receipt?.server_id)||
    !nativeActionConfirmation(store,{...row,target,receipt})||row.confirmed_at<since||
    target.channel&&target.channel!=='comment'&&target.channel!=='dynamic'||
    target.recipient_uid||!publicConversation(row,target)||target.room_id||target.via||
    read.source_at!=null&&read.source_at<since||actionVisibility({...row,target}).visibility!=='public')return
  const authors=[receipt.account_uid,read.author_uid].filter(v=>v!=null)
  if(authors.some(id=>id!==account_uid))return
  if(platform==='tieba'){
    const thread=target.thread_id??receipt.thread_id??read.thread_id
    if(!numeric(thread)||[receipt.thread_id,read.thread_id,args.thread_id].some(id=>id!=null&&id!==thread)||
      read.post_id!=null&&read.post_id!==receipt.server_id||!authors.length)return
  }else if(row.kind!=='bilibili.dynamic'&&!numeric(target.object_id))return
  if(digest(row.body)!==row.body_digest||read.body_sha256!=null&&read.body_sha256!==row.body_digest)return
  const title=row.kind==='tieba.post'?normalizedQuote(target.title):''
  const body=target.video_asset_id?'':normalizedQuote(row.body)
  if(phrase&&!body.includes(phrase)&&!title.includes(phrase))return
  if(row.source_evidence_id&&!usablePublicSource(store,row.source_evidence_id,since))return
  if(!authors.length&&!historicalAuthor(store,row,target,receipt,account_uid,since))return {status:'historical_only',detail:'有同内容或同编号的历史回执，但未记录发件 UID，不能认定是当前账号。'}
  const restricted=[receipt.visible,read.visible].some(value=>value===false||value===0)
  return {status:'confirmed',platform,kind:row.kind,author_proof:authors.length?'receipt':'verified_parent_quote',match:args.publication_id?'publication_id':phrase===body||phrase===title?'same_text':'excerpt',
    visibility:restricted?'platform_restriction_hint':'not_verified',
    detail:'已核对本人账号的发送回执。'+(args.publication_id?'':'仅确认曾发表相同文字，不能据此认定截图作者。')+'不证明截图真伪、当前可见性或文中所述事情属实。'}
}
