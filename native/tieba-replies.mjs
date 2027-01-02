/** Public reply notifications. Protocol reference: lumina37/aiotieba get_replys (Unlicense). */
import {createHash} from 'node:crypto'
import {NativeMemory} from './memory.mjs'
import {NATIVE_OUTBOX_STATUS_SQL} from './outbox.mjs'
import {TiebaError,tiebaId,pbFields,pbInt,pbBytes,pbString,encodeSubRequest,encodePageRequest,parseSubPage,parsePostPage,parseTiebaContent} from './tieba-http.mjs'
import {parseTiebaReadText} from './tieba-content.mjs'
import {redactText} from './memory-rules.mjs'
import {accountSourceUid,publicSourceContext,explicitSourceReplyUid} from './source-context.mjs'
import {tiebaBarRepliesIgnored,tiebaReplyPaused,tiebaThreadReplyPaused} from './tieba-target.mjs'
import {packTiebaIncomingImageContext} from './tieba-vision.mjs'
import {lowInformationTiebaReply,tiebaContextRecord,tiebaMentionLabels,tiebaReplyContextLimits,verifiedTiebaSelfRecipient,TIEBA_INCOMING_CONTEXT_CHARS} from './tieba-incoming.mjs'
import {recordNativeReplyFeedback} from './reply-feedback.mjs'

const hash=value=>createHash('sha256').update(value).digest('hex')
const str=bytes=>{try{return new TextDecoder('utf-8',{fatal:true}).decode(bytes)}catch{throw new TiebaError('回复通知文字编码无法核验','invalid_response')}}
const fields=bytes=>{const rows=pbFields(bytes);return {rows,int:n=>rows.find(x=>x.field===n)?.value??0n,text:n=>{const b=rows.find(x=>x.field===n)?.bytes;return b?str(b):''},bytes:n=>rows.find(x=>x.field===n)?.bytes}}
const safe=(value,max=16000)=>redactText(String(value??'').slice(0,max))
const uid=value=>typeof value==='string'&&/^[1-9]\d*$/.test(value)?value:''
const user=bytes=>{const x=fields(bytes??Buffer.alloc(0));return {uid:x.int(2).toString(),name:safe(x.text(4)||x.text(3),240)}}
export function encodeReplyNotifications({page=1,bduss=''}){return pbBytes(1,Buffer.concat([pbInt(1,page),pbBytes(3,Buffer.concat([pbInt(1,2),pbString(2,'22.12.1.0'),pbString(10,bduss)]))]))}
export function parseReplyNotifications(bytes){
  const top=fields(bytes),error=top.bytes(1),data=top.bytes(2)
  if(error){const code=fields(error).int(1);if(code!==0n)throw new TiebaError('官方评论回复通知读取被拒绝','read_failed',{server_code:Number(code)})}
  if(!data)throw new TiebaError('官方评论回复通知数据缺失','invalid_response')
  const body=fields(data),pageBytes=body.bytes(1);if(!pageBytes)throw new TiebaError('评论回复通知缺少分页信息','invalid_response')
  const page=fields(pageBytes),items=[]
  for(const row of body.rows.filter(x=>x.field===2&&x.bytes)){
    const x=fields(row.bytes),fragments=x.rows.filter(x=>x.field===28&&x.bytes).map(part=>parseTiebaContent(pbFields(part.bytes).filter(c=>c.field===1&&c.bytes).map(c=>c.bytes))),current=fragments.at(-1)?.text?fragments.at(-1):parseTiebaReadText(x.text(6))
    const seconds=Number(x.int(3));if(!Number.isSafeInteger(seconds)||seconds<=0)throw new TiebaError('回复通知时间无法核验','invalid_response')
    items.push({thread_id:tiebaId(x.int(1).toString()),reply_id:tiebaId(x.int(2).toString()),source_at:seconds*1000,bar:safe(x.text(5),160),text:safe(current.text),content_parts:current.content_parts,is_sub_reply:x.int(7)!==0n,quote_post_id:x.int(14).toString(),actor:user(x.bytes(9)),quote_author:user(x.bytes(15)),context:safe(fragments.slice(0,-1).map(part=>part.text).join('\n'),1600),context_content_parts:fragments.slice(0,-1).map((part,index)=>({fragment:index,content_parts:part.content_parts}))})
  }
  const current_page=Number(page.int(3));if(!Number.isSafeInteger(current_page)||current_page<1)throw new TiebaError('回复通知页码无法核验','invalid_response')
  return {items,page:current_page,has_more:page.int(6)!==0n}
}

export class NativeTiebaReplies{
  constructor(service){this.service=service;this.memory=service.memory??new NativeMemory(service.store,{now:service.now});this.flight=null;this.health=null}
  get store(){return this.service.store}
  settings(){return this.service._settings().config.comment_inbox??{}}
  accountKey(){const s=this.service._settings().value;return hash(s.account_entity_id??s.credential_ref??'unbound')}
  state(){const key=this.accountKey(),id='tieba-replies-state-'+key,doc=this.store.getDocument(id);return {id,revision:doc?.revision??0,value:doc?.value??{platform:'tieba',account_key:key,baseline:false,watermark_at:0,seen_ids:[],last_poll_at:null}}}
  async readPage(page,cred){const s=this.service,r=await s._pb('/c/u/feed/replyme?cmd=303007',encodeReplyNotifications({page,bduss:cred.bduss}),cred),data=s._readPageEnvelope(r.bytes,parseReplyNotifications);if(data.page!==page)throw new TiebaError('官方回复通知页码没有前进','invalid_response');return data}
  async refreshIncomingBatch(batch){
    const self_uid=accountSourceUid(this.store,'tieba',this.service._settings().value.account_entity_id)
    const tasks=[]
    let cred
    for(const task of batch.tasks){
      const target=task.target
      let context;try{context=JSON.parse(task.metadata?.public_context??'null')}catch{}
      const source=context?.source_context
      if(!self_uid||!source||source.platform!=='tieba'||source.visibility!=='public'||source.account_self_uid!==self_uid||source.current_speaker_uid!==target.actor_uid||target.channel!=='comment'||context.thread_context?.thread_id===target.thread_id||!task.source_evidence_id){tasks.push(task);continue}
      const evidence=this.store.db.prepare("SELECT actor_uid,conversation_id,source_message_id,text FROM evidence WHERE id=? AND platform='tieba' AND direction='in' AND visibility='public'").get(task.source_evidence_id)
      if(!evidence||evidence.actor_uid!==target.actor_uid||evidence.conversation_id!==target.conversation_id||evidence.source_message_id!=='reply:'+target.source_message_id||evidence.text!==task.body){tasks.push(task);continue}
      try{
        const quote=context.quoted_context?.records?.find(record=>record.source_id!==target.post_id&&['server_read','confirmed_local_receipt'].includes(record.verification))
        cred??=await this.service._credential()
        const read=await this.resolve({bar:target.bar,thread_id:target.thread_id,reply_id:target.source_message_id,actor:{uid:target.actor_uid,name:context.speaker?.name??''},is_sub_reply:!!target.sub_reply_id,text:task.body,quote_post_id:quote?.source_id,quote_author:{uid:quote?.author_uid}},cred,{self_uid})
        if(read.target.post_id!==target.post_id||read.target.sub_reply_id!==target.sub_reply_id||read.text!==task.body){tasks.push(task);continue}
        const {public_image_sources,thread_context,quoted_context,nearby_context,source_context,mention_labels,speaker}=read
        const fresh={source_context,speaker,thread_context,quoted_context,nearby_context,mention_labels,...(context.notification_kind?{notification_kind:context.notification_kind}:{})}
        tasks.push({...task,metadata:{...task.metadata,public_context:packTiebaIncomingImageContext(fresh,public_image_sources,TIEBA_INCOMING_CONTEXT_CHARS)}})
      }catch(error){
        this.service._assertRun()
        if(['verification_required','risk_pause','authentication_required','account_changed'].includes(error.code))throw error
        tasks.push(task)
      }
    }
    return {...batch,tasks}
  }
  async resolve(row,cred,{self_uid,readTopic=true}={}){
    const s=this.service,target={bar:row.bar,thread_id:row.thread_id,post_id:row.reply_id},children=[];let current=null
    if(!row.bar||row.actor.uid==='0'||!row.text.trim())throw new TiebaError('回复通知缺少真实作者、吧名或正文','target_not_resolved')
    if(row.is_sub_reply){
      // The feed quote can point to another child. Ask the official floor API
      // for this actual child and retain its returned parent, never guess it.
      const raw=await s._pb('/c/f/pb/floor?cmd=302002',encodeSubRequest({thread_id:row.thread_id,post_id:row.reply_id,bduss:cred.bduss}),cred),page=s._readPageEnvelope(raw.bytes,parseSubPage)
      if(page.thread_id!==row.thread_id||!page.parent_post_id)throw new TiebaError('通知楼中楼父坐标无法核验','target_not_resolved')
      children.push(...page.posts)
      let found=page.posts.find(x=>x.post_id===row.reply_id),foundPage=page.page.current_page
      for(let n=1;!found&&n<=Math.min(page.page.total_page,10);n++){if(n===page.page.current_page)continue;const next=await s._subPage(row.thread_id,page.parent_post_id,n,cred);children.push(...next.posts);found=next.posts.find(x=>x.post_id===row.reply_id);if(found)foundPage=n}
      if(!found||found.author_uid!==row.actor.uid)throw new TiebaError('原子评论已不可定位，不改发新楼','target_not_resolved')
      current=found
      s._rememberLocations('sub',row.thread_id+':'+page.parent_post_id,[{sub_reply_id:row.reply_id}],'sub_reply_id',foundPage)
      Object.assign(target,{post_id:page.parent_post_id,sub_reply_id:row.reply_id,reply_uid:row.actor.uid})
    }
    // The submitter rereads both parent and child. Cache the server-returned
    // parent page too, so a reply on page 2+ cannot accidentally look on page 1.
    const page=await s._postPage(row.thread_id,0,cred,target.post_id),found=page.posts.find(x=>x.post_id===target.post_id)
    if(!found||!found.author_uid||!row.is_sub_reply&&found.author_uid!==row.actor.uid)throw new TiebaError('原楼层已不可定位，不改发新楼','target_not_resolved')
    s._rememberLocations('post',row.thread_id,[found],'post_id',page.page.current_page)
    current??=found
    const mentions=(current.mention_uids??[]).map(uid).filter(Boolean),explicitRecipient=explicitSourceReplyUid(current),parent_author_uid=row.is_sub_reply?found.author_uid:'',quoteId=uid(row.quote_post_id),quoteUid=uid(row.quote_author?.uid),selfMention=!!self_uid&&mentions.includes(self_uid)
    const rootOf=posts=>{const roots=posts.filter(post=>post.floor===1);return roots.length===1?roots[0]:undefined}
    let topic=rootOf(page.posts),threadTitle=page.thread_id===row.thread_id?safe(page.thread_title,200).toWellFormed():''
    const needsTopic=!row.is_sub_reply&&self_uid&&!explicitRecipient&&!selfMention
    if(!topic&&(readTopic||needsTopic))try{
      const rootPage=await s._postPage(row.thread_id,1,cred)
      if(rootPage.thread_id&&rootPage.thread_id!==row.thread_id)throw new TiebaError('主题页与来信帖子不一致','target_not_resolved')
      topic=rootOf(rootPage.posts)
      if(rootPage.thread_id===row.thread_id)threadTitle=safe(rootPage.thread_title,200).toWellFormed()||threadTitle
    }catch(error){s._assertRun?.();if(needsTopic)throw error}
    const topic_author_uid=topic?.author_uid??'',text=safe(current.text)||row.text,records=[],currentAt=current.source_at??0,currentId=BigInt(row.reply_id)
    const earlier=(at,id)=>Number.isSafeInteger(at)&&at>0&&Number.isSafeInteger(currentAt)&&currentAt>0&&/^[1-9]\d*$/.test(id??'')&&(at<currentAt||at===currentAt&&BigInt(id)<currentId)
    const contextRecord=(candidate,max_chars=360,isChild=false,allow_empty=false)=>{
      const record=tiebaContextRecord(candidate,{self_uid,topic_author_uid,thread_id:row.thread_id,parent_post_id:isChild?target.post_id:'',max_chars,allow_empty});if(!record||record.author_uid!==self_uid||record.reply_to_uid)return record
      const reply_to_uid=verifiedTiebaSelfRecipient(this.store,{source_id:record.source_id,self_uid,thread_id:row.thread_id,parent_post_id:target.post_id})
      return reply_to_uid?{...record,reply_to_uid,recipient_verification:'confirmed_local_receipt'}:record
    }
    // The parent or topic can be useful context but does not establish who
    // the speaker is addressing. Verify an independent quote against an
    // earlier message with the exact same author UID and server coordinate.
    const container=row.is_sub_reply?found:topic,containerRecord=contextRecord(container)
    if(containerRecord&&containerRecord.source_id!==row.reply_id&&(!Number.isSafeInteger(container.source_at)||container.source_at<=0||earlier(container.source_at,container.post_id)))records.push(containerRecord)
    const matchesQuote=item=>quoteId&&quoteUid&&item?.post_id===quoteId&&item.author_uid===quoteUid&&earlier(item.source_at,item.post_id)&&(row.is_sub_reply?item.post_id!==target.post_id:item.floor!==1)
    let quote=(row.is_sub_reply?children:page.posts).find(matchesQuote),quoteVerification='server_read'
    if(!quote&&row.is_sub_reply&&self_uid&&quoteUid===self_uid&&quoteId&&quoteId!==target.post_id&&quoteId!==row.reply_id){
      const prior=this.store.db.prepare("SELECT body,body_digest,target_json,receipt_json FROM actions WHERE platform='tieba' AND kind='tieba.reply' AND status='confirmed' AND json_extract(receipt_json,'$.server_id')=? LIMIT 2").all(quoteId),stored=prior.length===1?prior[0]:null,receipt=stored?JSON.parse(stored.receipt_json):null,read=receipt?.readback,location=stored?JSON.parse(stored.target_json):null
      if(stored&&receipt.source==='server_receipt'&&receipt.accepted===true&&receipt.rejected!==true&&(receipt.code===undefined||receipt.code===0)&&read?.author_uid===self_uid&&read.post_id===quoteId&&read.thread_id===row.thread_id&&read.parent_post_id===target.post_id&&location.thread_id===row.thread_id&&location.post_id===target.post_id&&read.body_sha256===stored.body_digest&&hash(stored.body)===stored.body_digest&&earlier(read.source_at,quoteId)){quote={post_id:quoteId,author_uid:self_uid,text:stored.body,source_at:read.source_at};quoteVerification='confirmed_local_receipt'}
    }
    const quoteRecord=contextRecord(quote,640,row.is_sub_reply)
    if(quoteRecord)records.push({...quoteRecord,verification:quoteVerification})
    const feedbackEligible=row.is_sub_reply&&self_uid&&(!explicitRecipient||explicitRecipient===self_uid)&&
      mentions.every(mentioned=>mentioned===self_uid)&&(!/@\S/.test(text)||selfMention)
    let feedbackParent=feedbackEligible&&quoteRecord?.author_uid===self_uid?{message_id:quoteRecord.source_id,author_uid:self_uid}:null
    if(feedbackEligible&&!feedbackParent&&found.author_uid===self_uid&&found.floor>1&&earlier(found.source_at,found.post_id)&&
      (!quoteId||quoteId===found.post_id)&&(!quoteUid||quoteUid===self_uid)&&topic_author_uid===row.actor.uid&&
      page.posts.filter(post=>post.floor===1).length===1){
      // The already-read page supplies the topic author when it includes the first floor.
      feedbackParent={message_id:found.post_id,author_uid:self_uid,topic_author_uid}
    }
    const reply_to_uid=explicitRecipient||quote?.author_uid||'',recipient_verification=explicitRecipient?'explicit_reply_uid':quote?(row.is_sub_reply?'verified_sub_reply_quote':'verified_post_quote'):selfMention?'structured_mention_uid':'none'
    const notification_relation=self_uid&&row.is_sub_reply&&parent_author_uid===self_uid?'own_parent':self_uid&&!row.is_sub_reply&&topic_author_uid===self_uid?'own_topic':'none'
    const addressed=!!self_uid&&(reply_to_uid?reply_to_uid===self_uid:selfMention),thirdParty=!addressed&&!selfMention&&(!!reply_to_uid||mentions.length>0||(!row.is_sub_reply&&!!topic_author_uid&&topic_author_uid!==self_uid))
    const source_context={...publicSourceContext({platform:'tieba',source_kind:row.is_sub_reply?'comment_reply':'topic_comment',self_uid,topic_author_uid,author_uid:row.actor.uid,parent_author_uid,reply_to_uid,mentioned_uids:mentions,text}),addressed_to_self:addressed,address_kind:addressed?'account_self':thirdParty?'third_party':'unknown',recipient_verification,notification_relation}
    // The comment feed can arrive before the at-me notification. Preserve
    // explicit @ parts even when the reply has a separate quoted recipient.
    if(selfMention&&current.content_parts?.some(part=>part.kind==='mention'&&part.uid===self_uid&&
      current.text.slice(part.start,part.end).trimStart().startsWith('@')))source_context.explicit_self_mention=true
    const mention_labels=tiebaMentionLabels(current,source_context.mentioned_uids,self_uid)
    const topicRecord=contextRecord(topic,1200,false,true)
    const topicVerified=topicRecord&&topicRecord.source_id!==row.reply_id&&
      (!Number.isSafeInteger(topic.source_at)||topic.source_at<=0||earlier(topic.source_at,topic.post_id))
    const thread_context=threadTitle||topicVerified?{thread_id:row.thread_id,...(threadTitle?{title:threadTitle,title_source:'server_read'}:{}),...(topicVerified?{topic:topicRecord}:{})}:null
    const seen=new Set([row.reply_id,thread_context?.topic?.source_id,...records.map(record=>record.source_id)])
    const {nearby_reply_limit}=tiebaReplyContextLimits(this.store)
    const nearby=nearby_reply_limit===0?[]:(row.is_sub_reply?children:page.posts).filter(item=>earlier(item.source_at,item.post_id))
      .sort((a,b)=>a.source_at-b.source_at||(BigInt(a.post_id)<BigInt(b.post_id)?-1:BigInt(a.post_id)>BigInt(b.post_id)?1:0))
      .filter(item=>{if(seen.has(item.post_id))return false;seen.add(item.post_id);return true}).slice(-nearby_reply_limit).map(item=>contextRecord(item,260,row.is_sub_reply)).filter(Boolean)
    const public_image_sources=s.imageSources?.(current,{thread_id:row.thread_id,...(row.is_sub_reply?{post_id:target.post_id}:{})})??[]
    if(public_image_sources.some(source=>source.source_message_id!==row.reply_id||source.author_uid!==row.actor.uid))throw new TiebaError('图片原楼ID或作者与已核验通知不一致','target_not_resolved')
    const addImages=(candidate,record,source_role,post_id)=>{
      if(!record||public_image_sources.some(source=>source.source_message_id===record.source_id))return
      for(const source of s.imageSources?.(candidate,{thread_id:row.thread_id,...(post_id?{post_id}:{})})??[]){
        if(source.source_message_id!==record.source_id||source.author_uid!==record.author_uid)throw new TiebaError('上下文附图与已核验楼层不符','target_not_resolved')
        public_image_sources.push({...source,source_role})
      }
    }
    if(row.is_sub_reply&&records.includes(containerRecord))addImages(container,containerRecord,'parent')
    if(quoteVerification==='server_read')addImages(quote,quoteRecord,'quote',row.is_sub_reply?target.post_id:'')
    if(topicVerified)addImages(topic,topicRecord,'topic')
    return {target,text,source_context,mention_labels,speaker:{uid:row.actor.uid,name:row.actor.name,role:'counterpart'},thread_context,quoted_context:{records:records.slice(0,2),authority:'quoted_public_source'},nearby_context:{records:nearby,authority:row.is_sub_reply?'public_same_floor':'public_same_thread'},public_image_sources,feedbackParent}
  }
  existing(row){
    return this.store.db.prepare(`SELECT id,status FROM
      (SELECT id,(${NATIVE_OUTBOX_STATUS_SQL}) AS status FROM actions WHERE platform='tieba' AND kind='tieba.reply'
        AND json_extract(target_json,'$.thread_id')=?
        AND (json_extract(target_json,'$.sub_reply_id')=? OR (json_extract(target_json,'$.post_id')=? AND json_extract(target_json,'$.sub_reply_id') IS NULL)))
      WHERE status IN ('confirmed','queued','leased','submitting','submitted','unknown') LIMIT 1`).get(row.thread_id,row.reply_id,row.reply_id)
  }
  async poll({force=false}={}){if(this.flight)return this.flight;const work=this._poll({force});this.flight=work;try{const result=await work;this.health={...result,checked_at:this.service._now()};return result}catch(error){this.health={polled:false,queued:0,unresolved:1,reason:typeof error.code==='string'?error.code:'check_failed',checked_at:this.service._now(),model_calls:0};throw error}finally{this.flight=null}}
  async _poll({force}){
    const s=this.service;s._assertRun?.();const cfg=this.settings(),state=this.state(),now=s._now()
    if(!force&&cfg.enabled!==true)return {enabled:false,polled:false,queued:0,model_calls:0}
    if(!force&&state.value.last_poll_at&&now-state.value.last_poll_at<(cfg.poll_interval_ms??60000))return {polled:false,queued:0,model_calls:0}
    const cred=await s._credential(),account=await s._self(cred),bound=this.store.listPlatformIdentities({namespace:'tieba',role:'account',entity_id:s._settings().value.account_entity_id,limit:10})
    s._assertRun?.()
    if(!bound.some(row=>row.platform_uid===account.uid))throw new TiebaError('评论监测登录账号与绑定身份不一致','account_mismatch')
    if(!s.activity?.enqueueIncoming)throw new TiebaError('评论回复统一队列尚未就绪','queue_unavailable')
    const first=await this.readPage(1,cred),seed=!state.value.baseline&&cfg.seed_on_start!==false,seen=new Set(state.value.seen_ids),rows=new Map(first.items.map(x=>[x.reply_id,x]));let pages=1,complete=!first.has_more,tail=first
    s._assertRun?.()
    const before=row=>row.source_at<state.value.watermark_at||row.source_at===state.value.watermark_at&&seen.has(row.reply_id)
    if(seed){for(const row of first.items)seen.add(row.reply_id);complete=true}
    else while(tail.has_more&&!tail.items.every(before)&&pages<(cfg.max_pages??10)){s._assertRun?.();tail=await this.readPage(++pages,cred);s._assertRun?.();for(const row of tail.items)rows.set(row.reply_id,row);complete=!tail.has_more}
    if(!seed&&tail.items.length&&tail.items.every(before))complete=true
    const errors=[];let queued=0,observed=0,already_handled=0,filtered_low_information=0
    if(!seed)for(const row of [...rows.values()].sort((a,b)=>a.source_at-b.source_at||a.reply_id.localeCompare(b.reply_id))){
      s._assertRun?.()
      if(seen.has(row.reply_id)||row.source_at<state.value.watermark_at)continue
      const config=s._settings().config
      if(tiebaBarRepliesIgnored(config,row.bar)||tiebaReplyPaused(config,row.actor.uid,s._now(),row.source_at)||row.actor.uid===account.uid||this.existing(row)){seen.add(row.reply_id);already_handled++;continue}
      observed++
      try{
        if(lowInformationTiebaReply(row)){
          const prior=row.quote_author?.uid===account.uid&&/^[1-9]\d*$/.test(row.quote_post_id)?this.store.db.prepare("SELECT body,body_digest,receipt_json FROM actions WHERE platform='tieba' AND kind='tieba.reply' AND status='confirmed' AND json_extract(receipt_json,'$.server_id')=? ORDER BY confirmed_at DESC LIMIT 1").get(row.quote_post_id):null,receipt=prior?JSON.parse(prior.receipt_json):null,previous_text=prior&&receipt.source==='server_receipt'&&receipt.accepted===true&&(receipt.code===undefined||receipt.code===0)&&hash(prior.body)===prior.body_digest?prior.body:''
          if(lowInformationTiebaReply(row,{previous_text})){
            this.store.appendJournalEvent({event_key:'tieba:low-information:'+this.accountKey()+':'+row.reply_id,event_type:'log',platform:'tieba',actor_uid:row.actor.uid,direction:'internal',status:'recorded',visibility:'owner',text:safe(row.text,240),source_at:row.source_at,source_type:'native_tieba_replies',metadata:{subtype:'low_information_skipped',thread_id:row.thread_id,source_message_id:row.reply_id,reason:'仅有水经验或无实际内容的短反应',model_calls:0,no_publication:true}})
            seen.add(row.reply_id);filtered_low_information++;continue
          }
        }
        const {target,source_context,mention_labels,public_image_sources,speaker,thread_context,quoted_context,nearby_context,feedbackParent,text= row.text}=await this.resolve(row,cred,{self_uid:account.uid}),conversation_id='thread:'+row.thread_id+':'+target.post_id
        s._assertRun?.()
        if(tiebaBarRepliesIgnored(s._settings().config,target.bar)){seen.add(row.reply_id);already_handled++;continue}
        if(tiebaThreadReplyPaused(s._settings().config,row.thread_id,s._now(),row.source_at,{unknown_source_blocks:true})||tiebaReplyPaused(s._settings().config,row.actor.uid,s._now(),row.source_at)||s.participation?.paused({platform:'tieba',actor_uid:row.actor.uid,conversation_id:'thread:'+row.thread_id+':'+target.post_id,source_at:row.source_at,source_message_id:row.reply_id})){seen.add(row.reply_id);already_handled++;continue}
        if(!source_context.addressed_to_self&&(source_context.address_kind==='third_party'||!source_context.mentioned_self&&!['own_parent','own_topic'].includes(source_context.notification_relation))){seen.add(row.reply_id);already_handled++;continue}
        if(feedbackParent&&this.accountKey()===state.value.account_key&&s._settings().value.credential_ref===cred.secret_ref)try{recordNativeReplyFeedback(this.store,{platform:'tieba',self_uid:account.uid,actor_uid:row.actor.uid,parent_author_uid:feedbackParent.author_uid,
          source_message_id:row.reply_id,parent_message_id:feedbackParent.message_id,source_at:row.source_at,conversation_id,text,
          location:{thread_id:target.thread_id,post_id:target.post_id,topic_author_uid:feedbackParent.topic_author_uid}})}catch{/* Feedback never changes reply delivery. */}
        s._rememberForum?.(row.thread_id,row.bar)
        let evidence
        if(s.memoryRuntime?.ingestHumanMessage)evidence=await s.memoryRuntime.ingestHumanMessage({platform:'tieba',conversation_id,actor_uid:row.actor.uid,display_name:row.actor.name,text,source_message_id:'reply:'+row.reply_id,source_at:row.source_at,visibility:'public'})
        else{const prior=this.store.getPlatformIdentity('tieba',row.actor.uid),identity=this.store.upsertPlatformIdentity({namespace:'tieba',platform_uid:row.actor.uid,...(prior?{entity_id:prior.entity_id,role:prior.role}:{role:'person'}),display_name:row.actor.name});evidence=this.memory.recordEvidence({platform:'tieba',conversation_id,actor_uid:row.actor.uid,actor_entity_id:identity.entity_id,direction:'in',kind:'message',text,source_message_id:'reply:'+row.reply_id,source_at:row.source_at,source_type:'user',visibility:'public',source:{kind:'user',explicit:false,pipeline:'native-tieba-replies'}})}
        s._assertRun?.()
        const publicContext={source_context,...(mention_labels?.length?{mention_labels}:{}),...(speaker?{speaker}:{}),...(thread_context?{thread_context}:{}),...(quoted_context?{quoted_context}:{}),...(nearby_context?.records.length?{nearby_context}:{})}
        const packed=packTiebaIncomingImageContext(publicContext,public_image_sources,TIEBA_INCOMING_CONTEXT_CHARS)
        const delivery=s.activity.enqueueIncoming({platform:'tieba',kind:'incoming',trigger:'incoming',human:true,heavy:false,idempotency_key:'tieba:replies:'+this.accountKey()+':'+row.reply_id,source_evidence_id:evidence.id,target:{...target,channel:'comment',conversation_id,actor_uid:row.actor.uid,source_message_id:row.reply_id},body:text},{public_context:packed})
        s._assertRun?.()
        if(!delivery.duplicate)queued++;seen.add(row.reply_id)
      }catch(error){s._assertRun?.();errors.push({reply_id:row.reply_id,code:typeof error.code==='string'?error.code:'queue_failed'});if(['verification_required','risk_pause','authentication_required','account_changed'].includes(error.code))break}
    }
    s._assertRun?.()
    if(this.accountKey()!==state.value.account_key||s._settings().value.credential_ref!==cred.secret_ref)throw new TiebaError('评论监测期间账号发生变化，检查点保持原样','account_changed')
    const watermark_at=seed?Math.max(0,...first.items.map(x=>x.source_at),first.items.length?0:now):complete&&!errors.length?Math.max(state.value.watermark_at,...[...rows.values()].map(x=>x.source_at)):state.value.watermark_at
    const current=this.state();this.store.putDocument({id:state.id,type:'tieba_reply_inbox_state',expected_revision:current.revision,value:{...current.value,baseline:true,seen_ids:[...seen].slice(-2000),watermark_at,last_poll_at:s._now()}})
    return {polled:true,seeded:seed,observed,queued,already_handled,filtered_low_information,pages,scan_complete:complete,unresolved:errors.length,errors,model_calls:0}
  }
}
