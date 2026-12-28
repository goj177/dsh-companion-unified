import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import {NativeStore} from '../native/store.mjs'
import {NativeTieba} from '../native/tieba.mjs'
import {NativeActivity} from '../native/activity.mjs'
import {NativeSocial} from '../native/social.mjs'
import {pbInt,pbBytes,pbString,pbFields,parseAddReceipt} from '../native/tieba-http.mjs'
const dir=fs.mkdtempSync(path.join(fs.realpathSync(os.tmpdir()),'tieba-web-receipt-')),tid='9007199254740993111',oldPid='9007199254740993222',me='10001',body='只核对这条完整原文，不自动改写。\n\n原文里的两段也要保留。',wireBody='只核对这条完整原文，不自动改写。\r\n\r\n原文里的两段也要保留。'
let newPid='9007199254740993333',store,provider,now=Date.parse('2026-11-03T23:58:55+08:00'),mode='missing-id',posted=false,writes=0,afterReads=0
const parentPid='9007199254740993001',childUid='20002';const paths=[],json=x=>new Response(JSON.stringify(x)),post=(id,floor,uid,content,time=now)=>pbBytes(6,Buffer.concat([pbInt(1,id),pbInt(3,floor),pbInt(4,Math.floor(time/1000)),pbInt(19,uid),pbBytes(5,pbString(2,content))]))
function page(pn){
 let rows=[post(oldPid,29,me,body,now-3600000)],total=1
 if(posted){
  if(mode==='rollover'){total=2;rows=pn===1?[...rows,post(newPid,30,me,body)]:[post('9007199254740993444',31,'20001','别人的新评论')]}
  else if(mode==='missing-id'||mode==='duplicate-match'||mode==='flattened-paragraphs')rows.push(post(newPid,30,me,mode==='flattened-paragraphs'?body.replace(/\n/g,''):body))
  else if(mode==='other-author')rows.push(post(newPid,30,'20001',body))
  else if(mode==='other-body')rows.push(post(newPid,30,me,body+'不是同一句'))
  else if(mode==='stale-time')rows.push(post(newPid,30,me,body,now-3600000))
  if(mode==='duplicate-match')rows.push(post('9007199254740993444',31,me,body))
 }
 return pbBytes(2,Buffer.concat([pbBytes(2,pbInt(1,mode==='wrong-forum'?999:123)),pbBytes(3,Buffer.concat([pbInt(3,pn),pbInt(5,total)])),...rows]))
}
const fetcher=async(input,options={})=>{const url=new URL(input)
 if(url.pathname==='/dc/common/tbs')return json({is_login:1,tbs:'FAKE_TBS_ONLY'})
 if(url.pathname==='/mo/q/newmoindex')return json({data:{id:me,name:'机器人',name_show:'机器人'}})
 if(url.pathname==='/c/f/frs/page_pc')return json({error_code:0,forum:{id:'123'},page_data:{feed_list:[{feed:{business_info_map:{thread_id:tid,title:'虚构话题',forum_id:'123'}}}]}})
 if(url.pathname==='/c/u/user/profile')return new Response(pbBytes(2,pbBytes(1,Buffer.concat([pbInt(2,childUid),pbString(4,'子楼作者'),pbString(5,mode==='nested-profile-wrong-portrait'?'tb.1.another':'tb.1.fixture_portrait')]))))
 if(url.pathname==='/c/f/pb/page'){
  if(posted)afterReads++
  const bytes=Buffer.from(await options.body.get('data').arrayBuffer()),rows=pbFields(pbFields(bytes)[0].bytes),pn=Number(rows.find(x=>x.field===18).value)
  const limit=Number(rows.find(x=>x.field===13).value);assert.equal(limit,30,'parent lookup and saved page coordinates use the same page size')
  if(mode.startsWith('nested')&&!posted)return new Response(pbBytes(2,Buffer.concat([pbBytes(2,pbInt(1,123)),pbBytes(3,Buffer.concat([pbInt(3,1),pbInt(5,1)])),post(parentPid,mode==='nested-op-floor'?1:6,mode.startsWith('nested-own')||mode.startsWith('nested-profile')?me:'20001','真实父楼')])))
  return new Response(page(pn))
 }
 if(url.pathname==='/c/f/pb/floor'){
  if(posted)afterReads++
  const author=uid=>pbBytes(7,Buffer.concat([pbInt(2,uid),pbString(3,'子楼作者'),pbString(4,'子楼作者'),pbString(5,'tb.1.fixture_portrait')]))
  const sub=(id,uid,value,mention=false)=>pbBytes(4,Buffer.concat([pbInt(1,id),pbInt(3,Math.floor(now/1000)),author(uid),...(mention?[pbBytes(2,pbString(2,'回复 ')),pbBytes(2,Buffer.concat([pbInt(1,4),pbString(2,'子楼作者'),pbInt(15,['nested-wrong-mention','nested-profile-wrong-mention'].includes(mode)?'99998':childUid)])),pbBytes(2,pbString(2,' :'+value))]:[pbBytes(2,pbString(2,value))])]))
  const rows=mode==='nested-empty'&&!posted?[]:[sub(oldPid,childUid,'原始子评论')]
  if(posted)rows.push(sub(newPid,me,body,!['nested-parent','nested-empty','nested-own-followup'].includes(mode)))
  return new Response(pbBytes(2,Buffer.concat([pbBytes(1,rows.length?Buffer.concat([pbInt(3,1),pbInt(4,rows.length),pbInt(5,1)]):Buffer.alloc(0)),pbBytes(3,pbInt(1,mode==='nested-wrong-parent'?'99999':parentPid)),pbBytes(5,pbInt(1,tid)),pbBytes(8,pbInt(1,123)),...rows])))
 }
 if(url.pathname==='/f/commit/post/add'||url.pathname==='/c/c/post/add'){
  paths.push(url.pathname);writes++
  assert.ok(store.db.prepare("SELECT 1 FROM actions WHERE kind='tieba.reply' AND status='submitting' AND json_extract(metadata_json,'$.network_started')=1").get())
  if(mode.startsWith('nested')){
   assert.equal(url.pathname,'/f/commit/post/add')
   assert.equal(options.body.get('quote_id'),parentPid);assert.equal(options.body.get('repostid'),['nested-parent','nested-empty','nested-op-floor','nested-own-followup','nested-own-explicit-self','nested-profile','nested-profile-wrong-uid','nested-profile-wrong-portrait','nested-profile-wrong-mention'].includes(mode)?parentPid:oldPid);assert.ok(options.body.get('content').endsWith(wireBody))
   assert.equal(options.body.get('tid'),tid);assert.equal(options.body.get('files'),'[]');assert.ok(options.headers.cookie.includes('BDUSS='));assert.equal(options.headers.origin,'https://tieba.baidu.com')
  }else{
   assert.equal(url.pathname,'/c/c/post/add')
   const packet=Buffer.from(await options.body.get('data').arrayBuffer())
   const fields=pbFields(pbFields(packet)[0].bytes)
   assert.equal(fields.find(field=>field.field===19).bytes.toString(),body)
   assert.equal(fields.find(field=>field.field===45).bytes.toString(),tid)
  }
  if(mode==='nested-child')assert.equal(options.body.get('content'),'回复 #(reply, tb.1.fixture_portrait, 子楼作者) :'+wireBody)
  if(mode==='code5')return json({no:5,error:'验证码不正确'})
  if(mode==='captcha-success-code')return json({no:0,data:{need_vcode:'1',vcode_url:'https://tieba.baidu.com/vcode'}})
  posted=true;return json({no:0,data:{need_vcode:'0',vcode:{need_vcode:0,str_reason:''}}})
 }
 throw Error('unexpected fictional route '+url.pathname)
}
try{
 assert.equal(parseAddReceipt(Buffer.from(JSON.stringify({no:0,error_msg:'',data:{errno:2000,errmsg:'图片参数不完整'}}))).message,'图片参数不完整')
 store=new NativeStore({file:path.join(dir,'native.sqlite'),create:true,now:()=>now})
 store.putDocument({id:'settings',type:'settings',value:{enabled:true}})
 store.putDocument({id:'tieba',type:'platform_settings',value:{platform:'tieba',enabled:true,tieba:{permissions:{reply:true,sub_reply:true},limits:{reply_per_day:100,sub_reply_per_day:100,reply_gap_ms:0},requests:{gap_ms:0}}}})
 provider=new NativeTieba({store,credentials:()=>({cookie_header:'BDUSS=FAKE_ONLY'}),fetcher,now:()=>now})
 // _credential needs an explicit local vault reference, even in a fixture.
 const doc=store.getDocument('tieba');store.putDocument({id:doc.id,type:doc.type,expected_revision:doc.revision,value:{...doc.value,credential_ref:'fictional'}})
 const social=new NativeSocial({store,providers:{tieba:provider},now:()=>now}),context={owner_authorized:true,platform:'harness',task_id:'fixture-web-test'}
 assert.equal(parseAddReceipt(Buffer.from('{"no":0,"data":{"need_vcode":"0"}}')).captcha_present,false)
 for(const value of ['missing-id','flattened-paragraphs','rollover','other-author','other-body','stale-time','old-match','duplicate-match','wrong-forum','captcha-success-code','code5','nested-parent','nested-empty','nested-child','nested-wrong-mention','nested-wrong-parent','nested-op-floor','nested-own-followup','nested-own-explicit-self','nested-profile','nested-profile-wrong-uid','nested-profile-wrong-portrait','nested-profile-wrong-mention','nested-profile-child']){
  mode=value;posted=false;afterReads=0;now+=60000;newPid=(BigInt(newPid)+1n).toString()
  const state=store.getDocument('platform-state-tieba');if(state)store.putDocument({id:state.id,type:state.type,expected_revision:state.revision,value:{platform:'tieba',verification_required:false,paused_until:null}})
  const before=writes,request={kind:'tieba.reply',target:{bar:'测试',thread_id:tid,...(value.startsWith('nested')?{post_id:parentPid,...(value==='nested-own-explicit-self'?{reply_uid:me}:{}),...(value.startsWith('nested-profile')?{reply_profile_id:'tb.1.fixture_portrait',reply_uid:value==='nested-profile-wrong-uid'?'99999':childUid}:{}),...(!['nested-parent','nested-empty','nested-op-floor','nested-own-followup','nested-own-explicit-self','nested-profile','nested-profile-wrong-uid','nested-profile-wrong-portrait','nested-profile-wrong-mention'].includes(value)?{sub_reply_id:oldPid,reply_uid:childUid}:{})}:{})},body:value==='nested-child'?'回复 子楼作者 :回复 子楼作者：'+body:body,idempotency_key:'fixture-'+value},result=await social.execute(request,{mode:'go',context})
  if(value==='nested-child'){assert.equal(result.action.body,request.body);assert.match(result.action.metadata.published_body_sha256,/^[a-f0-9]{64}$/)}
  if(['missing-id','flattened-paragraphs','rollover','nested-parent','nested-empty','nested-child','nested-own-followup','nested-profile'].includes(value)){assert.equal(result.status,'confirmed',value);assert.equal(result.action.receipt.server_id,newPid);assert.equal(result.action.receipt.id_source,'exact_server_readback');assert.equal(result.action.receipt.readback.author_uid,me);assert.equal(result.action.receipt.readback.before_max_post_id,value==='nested-empty'?'0':oldPid);if(!value.startsWith('nested'))assert.equal(result.action.receipt.readback.paragraphs_preserved,value!=='flattened-paragraphs');if(['nested-child','nested-profile'].includes(value))assert.equal(result.action.receipt.readback.mention_uid,childUid);if(value==='nested-profile'){assert.equal(result.action.receipt.parent_sub_reply_id,undefined);assert.equal(result.action.receipt.reply_profile_id,'tb.1.fixture_portrait')};if(value==='nested-own-followup'){assert.equal(result.action.receipt.parent_post_id,parentPid);assert.equal(result.action.receipt.reply_uid,undefined);assert.equal(result.action.receipt.parent_sub_reply_id,undefined)}}
  else if(['wrong-forum','nested-wrong-parent','nested-op-floor','nested-own-explicit-self','nested-profile-wrong-uid','nested-profile-wrong-portrait','nested-profile-child'].includes(value)){assert.equal(result.status,'blocked');assert.equal(writes,before)}
  else if(value==='code5'){assert.equal(result.status,'blocked');assert.equal(afterReads,0,'explicit rejection never triggers another write or success readback')}
  else assert.equal(result.status,'unknown',value)
  if(value==='captcha-success-code')assert.equal(afterReads,0,'a challenge is never replaced by readback success')
  if(!['wrong-forum','nested-wrong-parent','nested-op-floor','nested-own-explicit-self','nested-profile-wrong-uid','nested-profile-wrong-portrait','nested-profile-child'].includes(value))assert.equal(writes,before+1,'one action uses exactly one publication path')
  const count=writes;await social.execute(request,{mode:'go',context});assert.equal(writes,count,'unknown and confirmed actions are never replayed')
  if(value==='missing-id'){
   const cfg=store.getDocument('tieba');store.putDocument({id:cfg.id,type:cfg.type,expected_revision:cfg.revision,value:{...cfg.value,tieba:{...cfg.value.tieba,limits:{...cfg.value.tieba.limits,reply_per_day:1,reply_gap_ms:60000}}}})
   const yesterday='quota:tieba:reply:2026-11-03',today='quota:tieba:reply:2026-11-04',notBefore=now+60000
   const previousQuota=store.getDocument(yesterday)
   assert.equal(previousQuota.value.used,1)
   now+=55592
   assert.equal(now,Date.parse('2026-11-04T00:00:50.592+08:00'))
   store.putDocument({id:'activity',type:'activity',value:{enabled:true,budget:{daily_token_limit:0,daily_wake_limit:0}}});const activity=new NativeActivity({store,now:()=>now,publication_runner:batch=>social.publicationRunner(batch)});social.activity=activity;posted=false
   const second=await social.execute({...request,idempotency_key:'cooldown-second'},{mode:'go',context}),tick=await activity.tick({idle:false})
   assert.equal(writes,count,'cross-midnight cooldown must not reach the transport')
   assert.equal(tick.status,'queued')
   assert.equal(social.outbox.get(second.action.id).metadata.attempts,0,'cross-midnight cooldown must not take a send lease')
   assert.equal(social.outbox.get(second.action.id).not_before,notBefore)
   assert.throws(()=>provider._reserveAction(second.action,false),error=>error.code==='minimum_gap'&&error.not_before===notBefore)
   assert.equal(store.getDocument(today),null,'cooldown must not reserve or carry over a daily quota')
   store.db.prepare("UPDATE actions SET status='unknown' WHERE id=?").run(second.task.id)
   const queued=social.outbox.get(second.action.id,{internal:true});store.db.prepare('UPDATE actions SET metadata_json=? WHERE id=?').run(JSON.stringify({...queued.metadata,network_started:true}),queued.id)
   assert.throws(()=>activity.resumeUnsentPublication(second.task.id,{expected_digest:second.task.request_digest}),/未发送/)
   store.db.prepare('UPDATE actions SET metadata_json=? WHERE id=?').run(JSON.stringify(queued.metadata),queued.id)
   assert.equal(activity.resumeUnsentPublication(second.task.id,{expected_digest:second.task.request_digest}).network_replayed,false)
   now=notBefore;newPid=(BigInt(newPid)+1n).toString();posted=false;assert.equal((await activity.tick({idle:false})).status,'completed');assert.equal(social.outbox.get(second.action.id).status,'confirmed');assert.equal(writes,count+1);assert.equal(activity.status().budget.wakes,0)
   assert.equal(store.getDocument(today).value.used,1)
   assert.deepEqual(store.getDocument(yesterday),previousQuota)
   assert.equal(provider.nextIncomingReplyAt({sub:false}),Date.parse('2026-11-05T00:00:00+08:00'))
   await social.execute({...request,idempotency_key:'cooldown-second'},{mode:'go',context});assert.equal(writes,count+1)
   social.activity=undefined;const current=store.getDocument('tieba');store.putDocument({id:current.id,type:current.type,expected_revision:current.revision,value:{...current.value,tieba:{...current.value.tieba,limits:cfg.value.tieba.limits}}})
  }
  assert.ok(afterReads<=3)
 }
 assert.ok(paths.includes('/f/commit/post/add')&&paths.includes('/c/c/post/add'))
 const migratedAt=Date.parse('2026-12-01T22:00:00+08:00'),longGap=3*86400000
 const eligible=migratedAt+longGap,post={id:'action:'+'f'.repeat(64),kind:'tieba.post'}
 now=Date.parse('2026-12-04T00:00:06+08:00')
 store.appendJournalEvent({event_key:'fixture:migrated-tieba-counters',event_type:'log',platform:'tieba',direction:'state',
  status:'recorded',visibility:'owner',text:'',source_at:migratedAt,source_type:'fixture_legacy',
  metadata:{subtype:'tieba_daily_counters',day:'2026-12-01',last_reply_at:migratedAt,replies:8,post_count:3}})
 const setGap=reply_gap_ms=>{const cfg=store.getDocument('tieba');store.putDocument({id:cfg.id,type:cfg.type,expected_revision:cfg.revision,
  value:{...cfg.value,tieba:{...cfg.value.tieba,limits:{...cfg.value.tieba.limits,reply_gap_ms}}}})}
 setGap(longGap)
 assert.equal(provider.nextPublicationAt(post),eligible,'migrated replies also delay posts over a gap longer than one day')
 assert.throws(()=>provider._reserveAction(post,false),error=>error.code==='minimum_gap'&&error.not_before===eligible)
 const postQuota='quota:tieba:post:2026-12-04'
 assert.equal(store.getDocument(postQuota),null)
 now=eligible;provider._reserveAction(post,false)
 assert.equal(store.getDocument(postQuota).value.used,1,'older date counts do not enter the current day cap')
 now++
 assert.throws(()=>provider._reserveAction(post,false),error=>error.code==='minimum_gap'&&error.not_before===eligible+longGap)
 const retryGap=60000
 setGap(retryGap);now=eligible+retryGap;provider._reserveAction(post,false)
 assert.equal(store.getDocument(postQuota).value.used,1,'an already reserved unsent post does not consume quota again')
 const nested={id:'action:'+'e'.repeat(64),kind:'tieba.reply'}
 assert.equal(provider.nextPublicationAt(nested),now+retryGap,'another reply waits after a reserved post actually starts')
 assert.throws(()=>provider._reserveAction(nested,true,1),error=>error.code==='minimum_gap'&&error.not_before===now+retryGap)
 now+=retryGap;provider._reserveAction(nested,true,1)
 const nestedQuotas=['quota:tieba:reply:2026-12-04','quota:tieba:subreply:2026-12-04','quota:tieba:image:2026-12-04']
 const originalCharges=nestedQuotas.map(id=>store.getDocument(id).value.used)
 assert.deepEqual(originalCharges,[1,1,1])
 now+=retryGap;provider._reserveAction(nested,true,1)
 assert.deepEqual(nestedQuotas.map(id=>store.getDocument(id).value.used),originalCharges,'a reserved reply refreshes the gap without charging the reply, child, or image twice')
 assert.equal(provider.nextPublicationAt(post),now+retryGap)
 console.log(JSON.stringify({ok:true,fictional_http_only:true,strict_new_post_readback:true,cooldown_before_lease:true,cross_midnight_cooldown:true,migrated_counters_preserve_long_gap:true,reserved_retry_refreshes_cooldown:true,known_unsent_recovery_only:true,nested_parent_and_child_coordinates:true,server_mention_uid_checked:true,empty_parent_first_reply:true,page_rollover:true,old_identical_text_not_new_success:true,wrong_author_body_time_and_multiple_matches_unknown:true,no_fallback_no_replay:true,real_network_calls:0,real_model_calls:0,real_publications:0}))
}finally{provider?.close();store?.close();fs.rmSync(dir,{recursive:true,force:true})}
