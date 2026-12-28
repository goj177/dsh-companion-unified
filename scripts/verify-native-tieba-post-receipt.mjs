import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import {readNativeTiebaSelfRecall} from '../native/action-recall.mjs'
import {NativeStore} from '../native/store.mjs'
import {nativeTiebaExploreHistory} from '../native/self-action-evidence.mjs'
import {readTiebaAccountHistory} from '../native/tieba-sign-state.mjs'
import {NativeOutbox} from '../native/outbox.mjs'
import {NativeTieba} from '../native/tieba.mjs'
import {parsePostPage,pbFields,pbInt,pbBytes,pbString} from '../native/tieba-http.mjs'
const dir=fs.mkdtempSync(path.join(fs.realpathSync(os.tmpdir()),'tieba-post-receipt-')),store=new NativeStore({file:path.join(dir,'data.sqlite'),create:true}),outbox=new NativeOutbox({store}),now=1794297600900,body='我以后不乱说话了。\n\n能不能把我加回去呀。',tid='9007199254740993111',pid='9007199254740993222',me='100',join=parts=>Buffer.concat(parts);let mode='match',writes=0,reads=0,posted=false
const identity=store.upsertPlatformIdentity({namespace:'tieba',platform_uid:me,role:'account',display_name:'合成账号'})
store.putDocument({id:'settings',type:'settings',value:{enabled:true,memory:{enabled:false}}});store.putDocument({id:'tieba',type:'platform_settings',value:{platform:'tieba',enabled:true,account_entity_id:identity.entity_id,credential_ref:'synthetic',tieba:{permissions:{new_thread:true,topic_mention:true,edit_signature:true},limits:{new_thread_per_day:100,reply_per_day:100,reply_gap_ms:0}}}})
const provider=new NativeTieba({store,now:()=>now,credentials:()=>{throw Error('no real credentials')},fetcher:()=>{throw Error('no real network')}})
provider._credential=async()=>({header:'synthetic',bduss:'synthetic',secrets:[]});provider._tbs=async()=>({tbs:'synthetic-tbs'});provider._self=async()=>({uid:me,name:'合成账号'});provider._bar=async()=>({forum_id:mode==='feed-forum'&&posted?'999':'123',threads:mode.startsWith('feed-')?posted?[{thread_id:tid,title:mode==='feed-title'?'另一个标题':'合成委屈帖子'}]:[{thread_id:mode==='feed-reused'?tid:mode==='feed-high-water'?'9007199254740993999':'9007199254740993000',title:'旧标题'}]:[]})
provider._http=async(url,options)=>{assert.ok(url.endsWith('/f/commit/thread/add'));assert.equal(options.method,'POST');assert.equal(options.body.get('content'),'我以后不乱说话了。[br][br]能不能把我加回去呀。');assert.equal(options.body.get('basilisk'),'1');writes++;await options.onWrite();posted=true;const text=JSON.stringify({no:0,data:{tid:mode==='no-thread-id'||mode.startsWith('feed-')?'0':tid,pid:mode==='has-post-id'?pid:'0',...(mode==='captcha'?{vcode_url:'https://example.invalid/captcha'}:{})}});return{response:{ok:true},text,bytes:Buffer.from(text)}}
provider._postPage=async()=>{reads++;const caseMode=mode.replace(/^feed-/,'');const post=(id,uid,text,time)=>pbBytes(6,join([pbInt(1,id),pbInt(3,1),pbInt(4,Math.floor(time/1000)),pbInt(19,uid),pbBytes(5,pbString(2,text))])),rows=[post(pid,caseMode==='other-author'?'200':me,caseMode==='other-body'?body+'不同正文':caseMode==='changed-spaces'?body.replace('我以后','我 以后'):body,caseMode==='stale'?now-3600000:caseMode==='future'?now+60000:now)];if(caseMode==='duplicate')rows.push(post('9007199254740993333',me,body,now));return parsePostPage(pbBytes(2,join([pbBytes(2,pbInt(1,caseMode==='other-forum'?'999':'123')),pbBytes(8,pbInt(1,caseMode==='other-thread'?'999':tid)),pbBytes(3,join([pbInt(3,1),pbInt(5,1)])),...rows])))}
const results=[]
try{
 for(const value of ['match','other-author','other-body','changed-spaces','other-forum','other-thread','stale','future','duplicate','no-thread-id','feed-match','feed-other-author','feed-stale','feed-reused','feed-title','feed-forum','feed-high-water','has-post-id','captcha']){
  mode=value;posted=false;const p=outbox.prepare({platform:'tieba',kind:'tieba.post',target:{bar:'合成吧',title:'合成委屈帖子'},body,approval:'authorized',idempotency_key:'post-receipt:'+mode}),lease=outbox.lease(p.action.id,{authorization:p.authorization,expected_digest:p.action.request_digest}),w=writes,r=reads,result=await provider.submit(lease.action,{mark_network_started:()=>outbox.markNetworkStarted(p.action.id,lease.lease_token)});assert.equal(writes-w,1,'a readback must never resubmit the post');assert.equal(result.outcome,value==='match'||value==='feed-match'||value==='has-post-id'?'confirmed':'unknown',value)
  if(value==='match'){assert.equal(result.proof.server_id,pid);assert.equal(result.proof.thread_id,tid);assert.equal(result.proof.id_source,'exact_server_readback');assert.equal(reads-r,1)}
  if(value==='has-post-id'||value==='no-thread-id'||value==='captcha')assert.equal(reads-r,0)
  results.push({mode:value,outcome:result.outcome})
 }
 provider._saveState({verification_required:false,paused_until:0})

 const oldBar=provider._bar,oldHttp=provider._http
 mode='match'
 for(const [requested,official,secondId,expected] of [['合成吧','合成','123','confirmed'],['正式吧','正式吧','123','confirmed'],['错吧','错','456','blocked']]){
  provider._bar=async bar=>({forum_id:bar===requested?'123':secondId,official_name:official,threads:[]})
  provider._http=async(url,options)=>{assert.equal(options.body.get('kw'),official);return oldHttp(url,options)}
  const p=outbox.prepare({platform:'tieba',kind:'tieba.post',target:{bar:requested,title:'核验吧名'},body,approval:'authorized',idempotency_key:'forum-name:'+requested})
  const lease=outbox.lease(p.action.id,{authorization:p.authorization,expected_digest:p.action.request_digest})
  const before=writes
  const result=await provider.submit(lease.action,{mark_network_started:()=>outbox.markNetworkStarted(p.action.id,lease.lease_token)})
  assert.equal(result.outcome,expected,result.detail)
  assert.equal(writes-before,expected==='confirmed'?1:0)
 }
 provider._bar=oldBar;provider._http=oldHttp

 const uid='200',portrait='tb.1.fixture'
 provider._profile=async value=>{assert.equal(value,portrait);return {uid,name:'合成吧友',portrait}}
 let realMention=true,mentionWrites=0
 provider._http=async(url,options)=>{
  assert.match(url,/\/c\/c\/thread\/add\?format=protobuf$/)
  assert.equal(options.protobuf,true)
  const packet=Buffer.from(await options.body.get('data').arrayBuffer()),fields=pbFields(pbFields(packet)[0].bytes)
  assert.equal(fields.find(field=>field.field===19).bytes.toString(),`#(at,${portrait},合成吧友) ${body}`)
  await options.onWrite();mentionWrites++
  const text=JSON.stringify({no:0,data:{tid,pid}})
  return {response:{ok:true},text,bytes:Buffer.from(text)}
 }
 provider._postPage=async()=>{
  const mentionBytes=realMention?join([pbInt(1,4),pbString(2,'@合成吧友'),pbInt(15,uid)]):pbString(2,`#(at,${portrait},合成吧友)`)
  const post=pbBytes(6,join([pbInt(1,pid),pbInt(3,1),pbInt(4,Math.floor(now/1000)),pbInt(19,me),pbBytes(5,mentionBytes),pbBytes(5,pbString(2,body))]))
  return parsePostPage(pbBytes(2,join([pbBytes(2,pbInt(1,'123')),pbBytes(8,pbInt(1,tid)),pbBytes(3,join([pbInt(3,1),pbInt(5,1)])),post])))
 }
 for(const expected of ['confirmed','unknown']){
  realMention=expected==='confirmed'
  const action=outbox.prepare({platform:'tieba',kind:'tieba.post',target:{bar:'合成吧',title:'合成话题帖子',mention:{uid,profile_id:portrait}},body,approval:'authorized',idempotency_key:'topic-mention:'+expected})
  const lease=outbox.lease(action.action.id,{authorization:action.authorization,expected_digest:action.action.request_digest})
  const result=await provider.submit(lease.action,{mark_network_started:()=>outbox.markNetworkStarted(action.action.id,lease.lease_token)})
  assert.equal(result.outcome,expected,result.detail)
  if(realMention)assert.equal(result.proof.readback.mention_uid,uid)
 }
 assert.equal(mentionWrites,2)
 let intro='原签名',signatureWrites=0
 let profileOverride={}
 provider._selfData=async()=>({is_login:true,id:me,intro,name_show:'原昵称',user_sex:2,...profileOverride})
 provider._http=async(url,options)=>{
  assert.match(url,/\/c\/c\/profile\/modify$/)
  assert.equal(options.body.get('nick_name'),'原昵称');assert.equal(options.body.get('sex'),'2')
  await options.onWrite();signatureWrites++
  intro=options.body.get('intro')
  return {response:{ok:true},text:'{"error_code":0}',bytes:Buffer.from('{"error_code":0}')}
 }
 for(const login of [false,0,'0','false','true',[1],null,undefined]){
  profileOverride={is_login:login}
  await assert.rejects(()=>provider.updateSignature('我只改这句签名',{assertActive(){}}),/尚未提交。贴吧账号资料未确认登录/)
 }
 for(const [override,reason] of [[{id:'200'},/绑定账号不一致/],[{intro:null},/现有签名/],[{user_sex:null},/性别/],[{name_show:''},/昵称/]]){
  profileOverride=override
  await assert.rejects(()=>provider.updateSignature('我只改这句签名',{assertActive(){}}),reason)
 }
 for(const login of [1,'1',true]){
  profileOverride={is_login:login}
  assert.deepEqual(await provider.updateSignature(intro,{assertActive(){}}),{ok:true,status:'unchanged'})
 }
 assert.equal(signatureWrites,0)
 assert.equal(provider.signatureAvailable(me),true)
 assert.deepEqual(await provider.updateSignature('我只改这句签名',{assertActive(){}}),{ok:true,status:'confirmed'})
 await assert.rejects(()=>provider.updateSignature('另一条签名',{assertActive(){}}),/更新间隔/)
 assert.equal(signatureWrites,1)
 store.putDocument({id:'settings',type:'settings',value:{enabled:true,memory:{enabled:true}}})
 const profileEvents=readTiebaAccountHistory({store,account_uid:me,args:{kind:'tieba.signature'},through_at:now})
 assert.deepEqual(profileEvents.items,[{kind:'tieba.signature',at:now,result:'confirmed',text:'我只改这句签名'}])
 for(const [code,expected] of [[17,{ok:false,status:'rejected',server_code:17}],[0,{ok:false,status:'unknown'}]]){
  provider._saveState({signature_attempt_at:0})
  provider._http=async(_url,options)=>{
   await options.onWrite()
   signatureWrites++
   return {bytes:Buffer.from(JSON.stringify({error_code:code}))}
  }
  assert.deepEqual(await provider.updateSignature('另一条签名',{assertActive(){}}),expected)
  assert.equal(provider.signatureAvailable(me),false)
 }
 assert.equal(signatureWrites,3)
 assert.deepEqual(readTiebaAccountHistory({store,account_uid:me,args:{kind:'tieba.signature'},through_at:now}).items,profileEvents.items)
 const legacyEvent={event_type:'log',source_type:'native_tieba',platform:'tieba',visibility:'owner',direction:'state',status:'confirmed',source_at:now-1000,recorded_at:now-1000,text:''}
 store.appendJournalEvent({...legacyEvent,event_key:'fixture:legacy-signature',metadata:{subtype:'profile_signature_updated',account_uid:me}})
 store.appendJournalEvent({...legacyEvent,event_key:'fixture:wrong-signature-hash',metadata:{subtype:'profile_signature_updated',account_uid:me,source:'server_state_read',signature:'不应使用的虚构签名',signature_sha256:'a'.repeat(64)}})
 store.appendJournalEvent({...legacyEvent,event_key:'fixture:different-signature-owner',metadata:{subtype:'profile_signature_updated',account_uid:'200'}})
 assert.deepEqual(readTiebaAccountHistory({store,account_uid:me,args:{kind:'tieba.signature',before_ms:now-1},through_at:now}).items,[{kind:'tieba.signature',at:now-1000,result:'confirmed'}])
 assert.deepEqual(readTiebaAccountHistory({store,account_uid:me,args:{bar:'合成吧'},through_at:now}).items,[])

 let historyId=BigInt(pid)
 function recordHistory(name,account,{confirmed=true,visible=true,readback,kind='tieba.post',target={},reply_uid}={}){
  const action=outbox.prepare({platform:'tieba',kind,target:{bar:'合成吧',...(kind==='tieba.post'?{title:name}:{thread_id:tid}),...target},body,approval:'authorized',idempotency_key:'history:'+name})
  const lease=outbox.lease(action.action.id,{authorization:action.authorization,expected_digest:action.action.request_digest})
  outbox.markNetworkStarted(action.action.id,lease.lease_token)
  return outbox.finish(action.action.id,{lease_token:lease.lease_token,outcome:confirmed?'confirmed':'unknown',proof:{accepted:true,source:'server_receipt',thread_id:tid,server_id:String(++historyId),account_uid:account,visible,...(readback?{readback}:{}),...(reply_uid?{reply_uid}:{})}})
 }
 const ownTopic=recordHistory('合成已确认主题',me)
 recordHistory('他人账号主题','200')
 recordHistory('仍未确认主题',me,{confirmed:false})
 recordHistory('被限制不可见主题',me,{visible:false})
 recordHistory('回读作者和落库账号不一致',me,{readback:{author_uid:'200'}})
 recordHistory('回读帖子坐标冲突',me,{readback:{thread_id:'400'}})
 recordHistory('回读标记私密',me,{readback:{visible:false}})
 recordHistory('回读正文冲突',me,{readback:{body_sha256:'a'.repeat(64)}})
 recordHistory('非公开动作',me,{target:{channel:'dm'}})
 recordHistory('回读原帖过久',me,{readback:{source_at:store.now()-8*86400000}})
 const goodReply=recordHistory('回给合成吧友',me,{kind:'tieba.reply',reply_uid:uid,target:{reply_uid:uid}})
 const badReply=recordHistory('回读对象和发表回执不一致',me,{kind:'tieba.reply',reply_uid:'201',readback:{reply_uid:'202'}})
 const recent=nativeTiebaExploreHistory({store,bar:'合成吧',now:store.now()})
 assert.equal(recent.length,3)
 assert.deepEqual(recent.filter(row=>row.kind==='tieba.post').map(row=>row.title),['合成已确认主题'])
 assert.deepEqual(new Map(recent.filter(row=>row.kind==='tieba.reply').map(row=>[row.post_id,row.peer_uid])),new Map([
  [goodReply.receipt.server_id,uid],[badReply.receipt.server_id,undefined]
 ]))
 assert.ok(recent.every(row=>!Object.hasOwn(row,'text')&&!Object.hasOwn(row,'body')))
 const peers=nativeTiebaExploreHistory({store,bar:'合成吧',now:store.now(),peers:true})
 assert.deepEqual(peers.map(row=>[row.peer_uid,row.thread_id]),[[uid,tid]])
 const actionRecall=readNativeTiebaSelfRecall({store,account_uid:me,args:{thread_id:tid,after_ms:store.now()-7*86400000}}).items
 assert.deepEqual(new Set(actionRecall.map(row=>row.post_id)),new Set([ownTopic,goodReply,badReply].map(row=>row.receipt.server_id)))
 assert.deepEqual(nativeTiebaExploreHistory({store,bar:'另外的吧',now:store.now()}),[])
 const settings=store.getDocument('settings')
 store.putDocument({id:'settings',type:settings.type,expected_revision:settings.revision,value:{...settings.value,memory:{enabled:true,visible_since:store.now()+1000}}})
 assert.deepEqual(nativeTiebaExploreHistory({store,bar:'合成吧',now:store.now()}),[])
 const beforeCode=reads;assert.equal(await provider._confirmNewThread({thread_id:tid,fid:'123',cred:{},body:'```code with spaces```',me:{uid:me},started_at:now}),null);assert.equal(reads,beforeCode,'code formatting is not silently normalized by the fallback')
 console.log(JSON.stringify({ok:true,results,submissions:writes,readbacks:reads,no_second_submission:true,author_body_forum_thread_time_and_unique_first_floor_required:true,existing_nonzero_post_id_path_unchanged:true,real_network_calls:0,model_calls:0}))
}finally{provider.close();store.close();fs.rmSync(dir,{recursive:true,force:true})}
