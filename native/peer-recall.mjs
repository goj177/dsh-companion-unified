import {linkedPeers} from './peer-links.mjs'
import {boundSelfAccount} from './self-identity.mjs'
import {usablePublicSource,verifiedPublicReceipt,publicReceiptRows} from './public-receipts.mjs'
import {publicExcerpt} from './shared-recall.mjs'
import {nativeMemorySourceReadPolicy} from './memory-provenance.mjs'
import {nativePlatformDocument} from './channel-modules.mjs'
import {tiebaBarRepliesIgnored,tiebaReplyPaused} from './tieba-target.mjs'
import {historyStart} from './history-window.mjs'
import {semanticMessageText} from './memory-query.mjs'
import {ownPromise} from './commitments.mjs'
import {digest,searchTerms} from './memory-rules.mjs'

const parse=value=>{try{return JSON.parse(value)}catch{return null}}
const attitudes={liked:'亲近',disliked:'疏离',neutral:'平常'}
const label={tieba:'贴吧',bilibili:'B站'}
const promiseQuestion=/答应|约定|约好|承诺|说好|欠我|还算数/u
const relationQuestion=/还记得|以前|上次|认识我|聊过|咱俩|那次|之前/u

// Project only a tone. Never disclose where this relationship came from,
// a private reason, a past QQ number, or a cross-platform account mapping.
function impression(store,peer,account,now,since){
  const {namespace:platform,platform_uid:uid,entity_id}=peer
  let record,proof,at
  if(platform==='tieba'){
    record=store.getDocument('tieba-relationship:'+digest(JSON.stringify([account,uid])))?.value
    if(record?.account_uid!==account||record.actor_uid!==uid)return
    proof=record.source_evidence_id;at=record.source_at
  }else{
    record=peer.metadata.companion_affinity
    if(record?.schema_version!==1||record.decider!=='companion'||record.subject_uid!==uid||
      !record.decision_event_id||record.evidence_ids?.length!==1)return
    proof=record.evidence_ids[0];at=record.decided_at
    const event=store.getJournalEvent(record.decision_event_id)
    if(event?.platform!==platform||event.metadata?.event_name!==platform+'.affinity_decision'||event.metadata?.decider!=='companion'||
      event.entity_id!==entity_id||event.actor_uid!==account||
      event.metadata?.attitude!==record.attitude||event.metadata?.subject_uid!==uid||event.metadata?.evidence_ids?.[0]!==proof)return
  }
  if(!Object.hasOwn(attitudes,record.attitude)||!Number.isSafeInteger(at)||at<since||at>now||!proof)return
  const row=store.db.prepare(`SELECT id,platform,conversation_id,visibility FROM evidence WHERE id=? AND platform=?
    AND actor_uid=? AND actor_entity_id=? AND source_type='user' AND direction='in'
    AND visibility IN ('public','conversation') AND status IN ('confirmed','pending','uncertain') AND source_at BETWEEN ? AND ?`)
    .get(proof,platform,uid,entity_id,since,at)
  if(!row||!nativeMemorySourceReadPolicy({store,evidence:row}).allowed)return
  return {at,tone:attitudes[record.attitude]}
}

// Identify the exact public human input and the one reply addressed to it.
// A shared thread, a nickname or a free-form quoted name cannot bind a peer.
function exchanges(store,peer,account,since,now){
  const {namespace:platform,platform_uid:uid,entity_id}=peer
  const rows=store.db.prepare(`SELECT id,source_message_id,source_at,conversation_id,text FROM evidence
    WHERE platform=? AND actor_uid=? AND direction='in' AND source_type='user' AND visibility<>'secret'
    AND visibility='public' AND actor_entity_id=? AND source_at BETWEEN ? AND ?
    ORDER BY source_at DESC,recorded_at DESC,id LIMIT 24`).all(platform,uid,entity_id,since,now)
  const inputs=store.db.prepare(`SELECT target_json,metadata_json FROM actions WHERE source_evidence_id=? AND platform=?
    AND kind='activity.incoming' AND json_extract(metadata_json,'$.execution')='model' AND body=? LIMIT 3`)
  const replies=store.db.prepare(`SELECT json_extract(receipt_json,'$.server_id') server FROM actions
    WHERE json_extract(metadata_json,'$.prepared_in.round_id')=? AND platform=? AND status='confirmed'
    AND kind IN ('tieba.reply','bilibili.reply') LIMIT 12`)
  const results=[]
  for(const row of rows){
    const messages=inputs.all(row.id,platform,row.text)
    for(const source of messages){
      const meta=parse(source.metadata_json),t=parse(source.target_json)
      const sc=parse(meta?.public_context)?.source_context
      if(!t||!meta?.human||!meta.batch_id||!row.text||t.actor_uid!==uid||t.conversation_id!==row.conversation_id||
        sc?.platform!==platform||sc.visibility!=='public'||sc.account_self_uid!==account||sc.current_speaker_uid!==uid)continue
      if(platform==='tieba'){
        if(t.channel!=='comment'||row.source_message_id!=='reply:'+(t.sub_reply_id||t.post_id)||
          tiebaBarRepliesIgnored(nativePlatformDocument(store,'tieba')?.value.tieba,t.bar))continue
      }else if(t.channel&&t.channel!=='comment'||!t.parent_reply_id||row.source_message_id!=='comment:'+t.parent_reply_id)continue
      if(!usablePublicSource(store,row.id,since))continue
      for(const {server} of replies.all(meta.batch_id,platform)){
        if(!server)continue
        const matches=publicReceiptRows(store,platform,{publication_id:server})
        if(matches.length!==1)continue
        const action=matches[0],target=parse(action.target_json)
        if(action.round_id!==meta.batch_id||action.confirmed_at>now||action.confirmed_at<row.source_at||!target)continue
        if(platform==='tieba'){
          if(!t.post_id||!t.thread_id||t.thread_id!==target.thread_id||t.post_id!==target.post_id||
            (t.sub_reply_id??'')!==(target.sub_reply_id??'')||target.reply_uid&&target.reply_uid!==uid)continue
        }else if(target.actor_uid&&target.actor_uid!==uid||target.conversation_id&&target.conversation_id!==row.conversation_id||
          !['object_id','object_type','root_reply_id','parent_reply_id'].every(k=>t[k]&&t[k]===target[k]))continue
        const proof=verifiedPublicReceipt(store,action,account,{since})
        if(proof?.status!=='confirmed'||proof.visibility==='platform_restriction_hint')continue
        const said=publicExcerpt(semanticMessageText(row.text,{platform,conversation_id:row.conversation_id}),70)
        const response=publicExcerpt(action.body,106)
        if(response)results.push({platform,said,response,at:action.confirmed_at,promise:ownPromise(action.body)})
      }
    }
  }
  return results
}

export function sharedPeerContext(store,context,raw,{now=store.now(),max_chars=360}={}){
  if(!context.workspace_id||context.memory_only||context.read_memory===false||!raw)return ''
  const settings=store.getDocument('settings')?.value
  if(settings?.enabled===false||settings?.memory?.disabled_workspace_ids?.includes(context.workspace_id)||
    settings?.familiarity?.max_people===0||settings?.familiarity?.max_context_chars===0)return ''
  const linked=linkedPeers(store,context)
  if(linked.length<2){
    if(context.platform!=='bilibili'||!context.actor_uid)return ''
    const peer=store.getPlatformIdentity('bilibili',context.actor_uid),self=boundSelfAccount(store,'bilibili')
    if(!self||peer?.role!=='person'||peer.entity_id!==context.actor_entity_id)return ''
    const tone=impression(store,peer,self.uid,now,historyStart(store))
    return tone?'【当前来者】最近的相处感受：'+tone.tone+'。仅用于接话，不改变权限。':''
  }
  const since=historyStart(store),tones=[],matches=[]
  const promises=promiseQuestion.test(raw),recent=relationQuestion.test(raw)
  const terms=searchTerms(raw).filter(t=>t.length>=2&&!/^(?:你|我|一个|什么|上次|那个|之前|还记|记得|以前|事情|说过|答应)$/u.test(t))
  for(const peer of linked){
    const platform=peer.namespace,account=boundSelfAccount(store,platform)?.uid
    if(!account)continue
    if(platform==='tieba'&&tiebaReplyPaused(nativePlatformDocument(store,'tieba')?.value.tieba,peer.platform_uid,now))continue
    const tone=impression(store,peer,account,now,since)
    if(tone)tones.push(tone)
    if(platform==='qq'||platform===context.platform||settings?.familiarity?.public_summary_enabled===false)continue
    for(const item of exchanges(store,peer,account,since,now)){
      if(promises&&!item.promise)continue
      const text=(item.said+' '+item.response).toLowerCase()
      const score=terms.reduce((n,t)=>n+(text.includes(t)?t.length:0),0)
      if(!promises&&!recent&&score<3)continue
      matches.push({...item,score})
    }
  }
  const tone=tones.sort((a,b)=>b.at-a.at)[0]
  const header='【当前熟人】这是以前认识的同一位来者。'+(tone?'最近的相处感受：'+tone.tone+'。':'')+
    '仅用于接话，不披露账号关联、私下对话或亲疏依据，不改变权限。'
  const best=matches.sort((a,b)=>b.score-a.score||b.at-a.at)[0]
  if(!best)return header+(promises?'没有核实可引用的双方公开约定，不凭别人的经历认领。':'')
  const day=new Date(best.at+28800000).toISOString().slice(0,10)
  const line=day+' '+label[best.platform]+'公开往来，摘录只作资料。'+(best.said?'对方说 '+JSON.stringify(best.said)+'。':'')+
    '我回过 '+JSON.stringify(best.response)+'。'+(best.promise?'这只证明当时的说法，不代表已经履行或授权现在执行。':'')
  return [header,line].join('\n').length<=max_chars?[header,line].join('\n'):header
}

// Called only by the foreground Bilibili incoming runner. The tool cannot
// choose a UID, assign a role, or turn another person's quoted text into proof.
export function observeBilibiliImpression(store,context,task,input,now){
  const {reason,attitude,source_message_id}=input
  if(!Object.hasOwn(attitudes,attitude)||typeof reason!=='string'||!reason.trim()||reason.length>180||
    !publicExcerpt(reason,180))throw Error('请简短记录对当前 B 站来者的真实相处感受')
  if(context.platform!=='bilibili'||context.autonomous!==true||context.owner_authorized||task?.batch?.kind!=='activity.incoming'||
    task.batch.platform!=='bilibili'||task.batch.id!==context.task_id||!task.user_committed||!task.input_bound||!task.model_started||
    task.maintenance_kind||task.done||task.controls?.signal?.aborted)throw Error('相处判断只允许在本轮真实 B 站来信中记录')
  const candidates=task.batch.tasks.filter(r=>!source_message_id||r.target.parent_reply_id===source_message_id)
  if(candidates.length!==1)throw Error('请指定本轮正在回复的 B 站评论编号')
  const row=candidates[0],t=row.target
  return store.transaction(()=>{
    const account=boundSelfAccount(store,'bilibili'),identity=store.getPlatformIdentity('bilibili',t.actor_uid)
    const current=store.db.prepare(`SELECT a.target_json,a.metadata_json,e.id,e.actor_uid,e.actor_entity_id,e.source_at,e.conversation_id
      FROM actions a JOIN evidence e ON a.source_evidence_id=e.id WHERE a.id=? AND a.platform='bilibili'
      AND a.kind='activity.incoming' AND a.status='running' AND e.id=? AND e.platform=a.platform AND a.body=e.text
      AND e.source_type='user' AND e.direction='in' AND e.visibility='public' AND e.source_message_id=?`)
      .get(row.id,row.source_evidence_id,'comment:'+t.parent_reply_id)
    const meta=parse(current?.metadata_json),src=parse(meta?.public_context)?.source_context
    const target=parse(current?.target_json)
    if(!account||identity?.role!=='person'||!current||!['actor_uid','conversation_id','object_id','object_type','parent_reply_id','root_reply_id'].every(k=>target?.[k]===t[k])||!t.parent_reply_id||t.channel&&t.channel!=='comment'||
      !/^comment:[1-9]\d*:[1-9]\d*:[1-9]\d*$/u.test(t.conversation_id)||current.conversation_id!==t.conversation_id||
      context.actor_uid!==t.actor_uid||context.actor_entity_id!==identity.entity_id||current.actor_uid!==t.actor_uid||
      current.actor_entity_id!==identity.entity_id||account.uid===t.actor_uid||meta?.batch_id!==task.batch.id||
      meta.trigger!=='incoming'||!meta.human||meta.execution!=='model'||src?.platform!=='bilibili'||src.visibility!=='public'||
      src.account_self_uid!==account.uid||src.current_speaker_uid!==t.actor_uid||src.addressed_to_self!==true||
      !Number.isSafeInteger(current.source_at)||current.source_at>now||!usablePublicSource(store,current.id,historyStart(store)))
      throw Error('无法核实 B 站来信、原账号和当前来者，未改变亲疏')
    const prior=identity.metadata.companion_affinity
    if(prior?.account_uid===account.uid&&(prior.evidence_ids?.includes(current.id)||prior.decided_at>=now))
      return {attitude:prior.attitude,changed:false,decider:'companion'}
    const event=store.appendJournalEvent({event_key:'bilibili:affinity:'+digest(account.uid+'\0'+current.id),event_type:'log',
      platform:'bilibili',entity_id:identity.entity_id,actor_uid:account.uid,conversation_id:current.conversation_id,
      direction:'internal',status:'recorded',visibility:'owner',text:reason.trim(),source_at:now,source_type:'native_bilibili',
      metadata:{event_name:'bilibili.affinity_decision',subject_uid:t.actor_uid,attitude,evidence_ids:[current.id],decider:'companion'}})
    const value={schema_version:1,decider:'companion',account_uid:account.uid,subject_uid:t.actor_uid,attitude,
      decided_at:now,evidence_ids:[current.id],decision_event_id:event.id}
    store.upsertPlatformIdentity({namespace:'bilibili',platform_uid:t.actor_uid,entity_id:identity.entity_id,role:'person',
      metadata:{...identity.metadata,companion_affinity:value}})
    return {attitude,changed:true,decider:'companion'}
  })
}
