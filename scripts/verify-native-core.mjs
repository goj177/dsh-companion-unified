import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import {NativeStore} from '../native/store.mjs'
import {NativeProfileService} from '../native/profile-service.mjs'
import {initNativeDefaults,NATIVE_WORKSPACE_IDS} from '../native/defaults.mjs'
import {createNativeCore,NATIVE_READ_OPERATIONS} from '../native/core.mjs'
import {createNativeCoreSdkFixture} from './fixtures/native-core-sdk.mjs'

// Cold native graph, fake SDK provider, HTTP and QQ transport only. No installed
// Harness, legacy roots, real provider, real socket or production data is used.
const root=fs.mkdtempSync(path.join(fs.realpathSync(os.tmpdir()),'native-core-')),oldFetch=globalThis.fetch,oldHome=process.env.DSH_HOME,oldData=process.env.DSH_COMPANION_HOME
process.env.DSH_HOME=path.join(root,'absent-harness');process.env.DSH_COMPANION_HOME=path.join(root,'absent-json')
let qqMemoryId='',qqOldEvidence='',feedbackTopic='',feedbackProposal='',otherMemoryId='',privateEvidenceId='',privateProposalId='',inferenceId='',ownerEvidenceId='';
let network=0,clock=Date.parse('2026-10-28T04:30:00Z'),mode='capture',core,secondary,anonymous,qqStarts=0,qqStops=0,fakePosts=0,tiebaLoginValid=true
const stores=[],cores=[],captures=[],httpCalls=[],results=[]
globalThis.fetch=async()=>{network++;throw new Error('Core fixture forbids real network/model')}
const patch=(store,id,update)=>{const d=store.getDocument(id);return store.putDocument({id,type:d.type,expected_revision:d.revision,value:update(structuredClone(d.value))})}
const open=(name,owner=true)=>{const store=new NativeStore({file:path.join(root,name,'native.sqlite'),create:true,now:()=>clock});stores.push(store);initNativeDefaults(store,owner?{owner:{id:'explicit-owner',display_name:'虚构主人',identities:[]}}:{});if(owner){const p=store.getPersonaProfile('persona-bilibili');new NativeProfileService({store}).save('bilibili',{body_md:'B站独立稿：合成验证专用。',follow_main:false,expected_revision:p.revision,reason:'合成平台隔离配置'},{owner_authorized:true})}return store}
const fakeHttp=async(input,options={})=>{const u=new URL(input);httpCalls.push({path:u.pathname,method:options.method??'GET'});clock+=2000;let data
  if(u.pathname==='/dc/common/tbs')return new Response(JSON.stringify({is_login:tiebaLoginValid?'1':'0',tbs:'FAKE_TBS_CORE_LOGIN_ONLY'}),{status:200})
  if(u.pathname==='/mo/q/newmoindex')return new Response(JSON.stringify({data:{id:'90000004',name:'fixture-tieba',name_show:'虚构贴吧账号'}}),{status:200})
  if(u.pathname==='/x/web-interface/nav')data={isLogin:true,mid:'90000001',uname:'虚构B账号',wbi_img:{img_url:'https://i0.hdslb.com/bfs/wbi/7cd084941338484aae1ad9425b84077c.png',sub_url:'https://i0.hdslb.com/bfs/wbi/4932caff0ff746eab6f01bf08b70ac45.png'}}
  else if(u.pathname==='/x/web-interface/wbi/view')data={aid:'90071992547409931234',cid:'8001',title:'虚构视频',desc:'仅用于本地采样委托验证',duration:60,owner:{mid:'8002',name:'虚构作者'}}
  else if(u.pathname==='/x/v2/reply')data={replies:Array.from({length:20},(_,i)=>({rpid_str:String(7000+i),mid:String(8000+i),root:'0',parent:'0',content:{message:'第'+i+'条虚构样本，只是普通内容，未作真人身份判断。'},member:{uname:'虚构样本'},ctime:Math.floor(clock/1000)}))}
  else if(u.pathname==='/x/v2/reply/main')data={replies:[],cursor:{is_end:true}}
  else if(u.pathname==='/x/v2/reply/add'){fakePosts++;const args=new URLSearchParams(options.body);assert.equal(args.get('oid'),'90071992547409931234');assert.equal(args.get('root'),'0');assert.equal(args.get('parent'),'0');assert.equal(args.get('message'),'这个虚构视频的转场有点意思🙂');data={rpid_str:'90071992547409939999'}}
  else throw new Error('unexpected fake HTTP '+u.pathname)
  return new Response(JSON.stringify({code:0,data}),{status:200,headers:{'content-type':'application/json'}})
}
const fakeQQ=()=>({connected:false,async start(){qqStarts++;this.connected=true},async stop(){qqStops++;this.connected=false},async call(action,_args,callbacks={}){if(action==='get_login_info')return {status:'ok',retcode:0,data:{user_id:'90000002',nickname:'虚构QQ账号'}};if(action==='get_image')return {status:'ok',retcode:0,data:{base64:'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+aXxkAAAAASUVORK5CYII='}};if(action.startsWith('send_')){await callbacks.mark_started?.();return {status:'ok',retcode:0,data:{message_id:'90000003'}}}throw new Error('unexpected fake QQ '+action)}})
const fake=createNativeCoreSdkFixture({now:()=>clock,script:async({agent,assembly,execute})=>{
  const context=core.context({agent,callId:'context-inspection'});captures.push({id:agent.id,context,assembly})
  if(mode==='capture')return
  if(mode==='tieba-login-status'){results.push(await execute('companion_read',{platform:'tieba',operation:'status',args:{}}));return}
  if(mode==='directed-read-only'){await assert.rejects(execute('companion_action',{kind:'bilibili.dynamic',target:{},body:'不应发表',mode:'go'}),/未授权/);await assert.rejects(execute('Bash',{command:'no command is run'}),/未授权/);const p=await execute('companion_persona',{});assert.equal(p.requested_platform,'bilibili');return{text:'虚构只读观察完成'}}
  if(mode==='audit-block')await assert.rejects(execute('companion_action',{kind:'bilibili.comment',target:{object_id:'90071992547409931234'},body:'不应发出',mode:'go'}),/审计保护/)
  if(mode==='image'){const ref=core.fixtureImage;const read=await execute('companion_image',{asset_ref:ref});assert.ok(read.attachment.attachmentId);assert.equal(read.attachment.mediaType,'image/png');results.push(read)}
  if(mode==='qq-owner'||mode==='qq-owner-forged'){
    if(mode==='qq-owner'){assert.equal(context.owner_authorized,true);assert.equal(context.can_manage,true);assert.equal(core.services.memory.context({agent}).owner_authorized,true);ownerEvidenceId=context.bound_evidence_ids[0];const profile=await execute('companion_persona',{platform:'main'});assert.equal(profile.effective_profile_id,'persona-main')}
    else{assert.equal(context.owner_authorized,false);assert.equal(core.services.memory.context({agent}).owner_authorized,false);await assert.rejects(execute('Bash',{command:'no command is run'}),/问答/);await assert.rejects(execute('memory_forget',{id:qqMemoryId}),/问答/);await assert.rejects(execute('companion_persona',{platform:'main'}),/问答/);await assert.rejects(execute('memory_remember',{level:'user',entity_type:'person',content:'绿茶',object:'绿茶',evidence_ids:[ownerEvidenceId]}),/本轮|本人/)}
    return{text:'[[COMPANION_SKIP]]'}
  }
  if(mode==='sharing-delegates'){const policy=await execute('companion_sharing',{operation:'policy'}),sample=await execute('companion_sharing',{operation:'sample',bvid:'BV1234567890'});assert.equal(policy.model_calls,0);assert.equal(sample.rows.length,20);const assessed=await execute('companion_sharing',{operation:'record_assessment',bvid:sample.bvid,sample_id:sample.sample_id,labels:sample.rows.map(row=>({id:row.id,label:'other'}))});assert.equal(assessed.recorded,true);assert.equal(assessed.model_calls,0);results.push(assessed)}
  if(mode==='qq-record'||mode==='qq-update'||mode==='qq-forged'||mode==='qq-quote'){
    assert.equal(context.platform,'qq');assert.equal(context.owner_authorized,false);assert.equal(context.autonomous,false);assert.equal(context.can_manage,false)
    for(const [name,args] of [['companion_persona',{}],['memory_forget',{id:qqMemoryId||'fake'}],['memory_restore',{id:qqMemoryId||'fake'}],['companion_learning',{operation:'propose',kind:'habit',content:'普通群友不能设全局行为',evidence_ids:context.bound_evidence_ids??[]}],['companion_learning',{operation:'rollback',revision:0}],['companion_diary',{operation:'write',kind:'public',text:'群聊不能公开'}]])await assert.rejects(execute(name,args),/未授权|问答|不能|仅可|只记录|主人/)
    if(mode==='qq-forged'){assert.notEqual(context.allow_current_feedback,true);await assert.rejects(execute('memory_remember',{level:'user',entity_type:'person',content:'绿茶',object:'绿茶',evidence_ids:[qqOldEvidence]}),/本轮|真实|当前/);await assert.rejects(execute('companion_learning',{operation:'feedback',polarity:'negative',topic_id:feedbackTopic,evidence_ids:[qqOldEvidence]}),/可信活动|真实|本轮/);return{text:'[[COMPANION_SKIP]]'}}
    assert.equal(context.allow_current_feedback,true);if(mode==='qq-quote'){await assert.rejects(execute('companion_learning',{operation:'feedback',polarity:'negative',topic_id:feedbackTopic,evidence_ids:context.bound_evidence_ids}),/引用|原话/);return{text:'[[COMPANION_SKIP]]'}}
assert.equal(context.bound_evidence_ids.length,1)
    if(mode==='qq-record'){
      const privateRead=await execute('memory_read',{id:privateEvidenceId});assert.equal(privateRead.found,false);await assert.rejects(execute('memory_update',{id:otherMemoryId,content:'绿茶',object:'绿茶'}),/他人|本人/);await assert.rejects(execute('companion_learning',{operation:'feedback',polarity:'negative',target_id:privateProposalId,evidence_ids:context.bound_evidence_ids}),/私域/);await assert.rejects(execute('companion_learning',{operation:'feedback',polarity:'negative',topic_id:feedbackTopic,evidence_ids:[inferenceId]}),/模型|本轮|他人/);
      qqOldEvidence=context.bound_evidence_ids[0];const remembered=await execute('memory_remember',{level:'user',entity_type:'person',predicate:'喜欢的饮料',content:'绿茶',object:'绿茶'});assert.equal(remembered.ok,true);qqMemoryId=remembered.id
      await execute('companion_learning',{operation:'feedback',polarity:'negative',topic_id:feedbackTopic,target_id:feedbackProposal,evidence_ids:context.bound_evidence_ids})
      await execute('companion_mood',{operation:'observe',value:72,reason:'这轮聊天有些轻松。'});const diary=await execute('companion_diary',{operation:'write',text:'聊了绿茶和说话长短。',evidence_ids:context.bound_evidence_ids});assert.equal(diary.kind,'private');assert.equal(diary.published,false)
    }else{
      const updated=await execute('memory_update',{id:qqMemoryId,content:'咖啡',object:'咖啡'});assert.equal(updated.ok,true);assert.notEqual(updated.id,qqMemoryId);assert.equal(core.services.memory_store._entry(qqMemoryId).status,'stale');qqMemoryId=updated.id
      await assert.rejects(execute('memory_remember',{level:'user',entity_type:'person',content:'绿茶',object:'绿茶',evidence_ids:[qqOldEvidence]}),/本轮|当前|历史/)
      await assert.rejects(execute('memory_update',{id:qqMemoryId,status:'active'}),/状态|正文/)
      await assert.rejects(execute('memory_update',{id:qqMemoryId,content:'咖啡',importance:100}),/元数据|正文/)
      await assert.rejects(execute('companion_learning',{operation:'feedback',polarity:'positive',topic_id:feedbackTopic,evidence_ids:[qqOldEvidence]}),/他人|历史|本轮/)
    }
    await assert.rejects(execute('memory_remember',{level:'user',entity_type:'person',actor_uid:'someone-else',content:'绿茶',object:'绿茶',evidence_ids:context.bound_evidence_ids}),/身份|actor/)
    await assert.rejects(execute('companion_diary',{operation:'write',platform:'bilibili',text:'不能跨域'}),/其他平台/)
    return{text:'[[COMPANION_SKIP]]'}
  }
  if(mode==='autonomous'){
    assert.equal(context.platform,'bilibili');assert.equal(context.autonomous,true);assert.equal(context.can_manage,false);assert.ok(context.source_scope.startsWith('activity:'));assert.ok(assembly.tools.some(t=>t.name==='companion_learning'));assert.ok(assembly.tools.some(t=>t.name==='companion_expression'));assert.ok(assembly.tools.some(t=>t.name==='companion_sharing'));assert.ok(assembly.contexts.some(c=>c.text.includes('companion_sharing')));assert.ok(!assembly.tools.some(t=>t.name==='Bash'))
    await assert.rejects(fake.tools.get('companion_persona').execute({platform:'main'},{agent}),/其他平台稿/);const own=await execute('companion_persona',{});assert.equal(own.effective_profile_id,'persona-bilibili');
    const action={kind:'bilibili.comment',target:{object_id:'90071992547409931234',object_type:'1',root_reply_id:'0',parent_reply_id:'0'},body:'这个虚构视频的转场有点意思🙂'}
    const dry=await execute('companion_action',{...action,mode:'dry'}),go=await execute('companion_action',{...action,mode:'go'}),duplicate=await execute('companion_action',{...action,mode:'go'})
    assert.equal(dry.action.id,go.action.id);assert.equal(duplicate.action.id,go.action.id);assert.equal(go.published,false);assert.equal(go.action.body,action.body);results.push(go)
  }
}})
const settle=async c=>{for(let i=0;i<3;i++){await Promise.allSettled([...c.running]);await fake.idle()}}
const human=async({id='local-owner',platform='bilibili',source={kind:'user'},text='完全虚构的测试消息'}={})=>{
  if(!core.services.session_controller.get(id))await core.services.session_controller.create({session_id:id,workspace_id:NATIVE_WORKSPACE_IDS[platform],platform,purpose:'user'})
  const agent=core.services.session_controller.get(id);agent.followup(fake.sdk.createUserMessage({content:[{type:'text',text}],source}));await fake.idle();assert.equal(agent.error,undefined,agent.error?.stack);return agent
}
try{
  assert.throws(()=>createNativeCore(fake.ctx,{}),/显式打开原生数据库/)
  const store=open('primary');core=createNativeCore(fake.ctx,{store,sdk:fake.sdk,runtime_root:path.join(root,'runtime'),now:()=>clock,schedule:false,audit_only:true,fetcher:fakeHttp,qq_connection_factory:fakeQQ});cores.push(core)
  assert.equal(createNativeCore(fake.ctx,{store}),core,'one Core per SDK host, no duplicate memory/hooks')
  const cold=await core.start();assert.equal(cold.fully_wired,true);assert.deepEqual(cold.missing_interfaces,[]);assert.equal(cold.audit_only,true);assert.equal(cold.leader,false);assert.ok(fake.tools.has('game_wiki_search'));assert.ok(fake.tools.has('companion_interests'));assert.ok(fake.tools.has('companion_commitments'));assert.equal(fake.stats.model_streams,0);assert.equal(httpCalls.length,0);assert.equal(qqStarts,0);assert.ok(cold.process_registered);assert.throws(()=>core.services.social.before_send({kind:'qq.send',target:{}}),/审计保护/)
  assert.ok(Object.values(cold.services).every(Boolean));assert.ok(fake.routes.size>0);assert.ok(!fs.existsSync(process.env.DSH_HOME));assert.ok(!fs.existsSync(process.env.DSH_COMPANION_HOME));assert.ok(NATIVE_READ_OPERATIONS.bilibili.includes('direct_messages'))
  await core.pulse();assert.equal(fake.stats.model_streams,0);assert.equal(qqStarts,0,'audit hold never opens listeners')
  mode='audit-block';const local=await human();const localCapture=captures.at(-1)
  assert.equal(localCapture.context.platform,'harness');assert.equal(localCapture.context.persona_platform,'bilibili')
  assert.equal(localCapture.context.default_platform,'system','the local persona does not authorize a default platform')
  assert.equal(localCapture.context.actor_uid,'local-owner');assert.equal(localCapture.context.can_manage,true)
  assert.equal(store.getPlatformIdentity('harness','local-owner').entity_id,'explicit-owner');assert.equal(store.getPlatformIdentity('bilibili','local-owner'),null)
  assert.ok(localCapture.assembly.sections.find(x=>x.name==='companion:persona').text.includes('B站独立稿'));assert.ok(!localCapture.assembly.sections.find(x=>x.name==='companion:persona').text.includes('你叫欧鲸鲸。好奇，有自己的主意'))
  assert.equal(core.context({agent:local}).owner_authorized,false,'operator capability expires with real SDK turn')
  // Explicit model status reads must verify the official session even when the
  // cheap dashboard cache is cold or has expired. A real logout stays false.
  const tiebaBefore=structuredClone(store.getDocument('tieba').value),tiebaCredentials=core.services.tieba.credentials
  core.services.tieba.credentials=()=>({cookie_header:'BDUSS=FAKE_NATIVE_CORE_TIEBA_LOGIN_ONLY'})
  patch(store,'tieba',v=>({...v,enabled:true,credential_ref:'fixture-tieba-login-only'}))
  assert.equal((await core.services.tieba.status()).authenticated,false)
  mode='tieba-login-status';await human({id:'tieba-cold-login-status'});assert.equal(results.at(-1).authenticated,true);assert.equal(results.at(-1).account.uid,'90000004')
  clock+=600001;assert.equal((await core.services.tieba.status()).authenticated,false)
  const loginReads=()=>httpCalls.filter(x=>['/dc/common/tbs','/mo/q/newmoindex'].includes(x.path)).length,beforeDashboard=loginReads();await core.status();assert.equal(loginReads(),beforeDashboard,'dashboard snapshots do not poll the login endpoints')
  await human({id:'tieba-expired-login-cache'});assert.equal(results.at(-1).authenticated,true);assert.equal(loginReads(),beforeDashboard+2)
  tiebaLoginValid=false;await human({id:'tieba-session-really-signed-out'});assert.equal(results.at(-1).authenticated,false);assert.match(results.at(-1).reason,/官方未认可/)
  tiebaLoginValid=true;core.services.tieba.credentials=tiebaCredentials;patch(store,'tieba',()=>tiebaBefore);mode='capture'
  mode='capture';const physical=await fake.ctx.agents.create({sessionId:'physical-native-workspace',meta:{cwd:core.services.resources.workspace(NATIVE_WORKSPACE_IDS.bilibili)}});physical.agent.followup(fake.sdk.createUserMessage({content:[{type:'text',text:'物理原生工作区的虚构输入'}],source:{kind:'user'}}));await fake.idle();assert.equal(captures.at(-1).context.platform,'harness');assert.equal(captures.at(-1).context.persona_platform,'main','a bare SDK window does not acquire a channel persona from its path')
  const guessed=await fake.ctx.agents.create({sessionId:'unmapped-bili-name',meta:{cwd:path.join(root,'bili-whale','old-looking-name')}});guessed.agent.followup(fake.sdk.createUserMessage({content:[{type:'text',text:'不能从目录名字猜人格'}],source:{kind:'user'}}));await fake.idle();assert.equal(captures.at(-1).context.persona_platform,null,'sessions outside the home do not receive the companion persona')
  await human({id:'plugin-spoof',source:{kind:'plugin:fixture',role:'owner',nickname:'主人'}});assert.equal(captures.at(-1).context.owner_authorized,false);assert.equal(captures.at(-1).context.can_manage,false);assert.equal(captures.at(-1).context.source_scope,'')
  const blank=open('unknown-owner',false),anonFake=createNativeCoreSdkFixture({now:()=>clock});anonymous=createNativeCore(anonFake.ctx,{store:blank,sdk:anonFake.sdk,runtime_root:path.join(root,'anon-runtime'),now:()=>clock,schedule:false});cores.push(anonymous);assert.ok((await anonymous.start()).missing_interfaces.includes('operator.owner_principal'));assert.equal(blank.getPlatformIdentity('harness','local-owner'),null)

  const pixels=Buffer.alloc(24);Buffer.from([137,80,78,71,13,10,26,10]).copy(pixels);pixels.write('IHDR',12);pixels.writeUInt32BE(1,16);pixels.writeUInt32BE(1,20)
  const privateImage=core.services.assets.put({kind:'image',bytes:pixels,media_type:'image/png',visibility:'owner',source_ref:'qq:private:synthetic',manifest:{schema_version:1,platform:'qq',conversation_id:'private:9001'}})
  const publicImage=core.services.assets.put({kind:'image',bytes:Buffer.concat([pixels,Buffer.from('public')]),media_type:'image/png',visibility:'public',source_ref:'fixture:public',manifest:{schema_version:1,platform:'bilibili'}})
  assert.throws(()=>core.readImage(privateImage.id,{...localCapture.context,default_platform:'bilibili'}),/公共平台|QQ私图/);core.fixtureImage=publicImage.id;mode='image';await human({id:'image-view'});assert.equal(fake.stats.attachments,1);assert.ok(!JSON.stringify(results.at(-1)).includes('base64'))

  // Activate exactly one channel owner. A slow task or expired TTL cannot cause
  // another live registered process to take its listeners/publication lease.
  mode='capture';await core.activate();await settle(core);assert.equal(core.leader,true)
  const secondFake=createNativeCoreSdkFixture({now:()=>clock});secondary=createNativeCore(secondFake.ctx,{store,sdk:secondFake.sdk,runtime_root:path.join(root,'separate-runtime-root'),now:()=>clock,schedule:false,audit_only:false,fetcher:fakeHttp,qq_connection_factory:fakeQQ});cores.push(secondary)
  await secondary.start();await settle(secondary);assert.equal(secondary.leader,false);assert.throws(()=>secondary.services.social.before_send({kind:'qq.send',target:{}}),/渠道主租约/);clock+=31000;await secondary.pulse();assert.equal(secondary.leader,false,'a live holder PID wins over TTL even if another trusted host uses a different registry root')
  await core.start({audit_only:true});await secondary.pulse();await settle(secondary);assert.equal(secondary.leader,true,'explicit release permits next instance');await secondary.start({audit_only:true});await core.activate();await settle(core);assert.equal(core.leader,true)

  patch(store,'qq',v=>{v.enabled=true;v.qq.transport.mode='forward';return v});await core._syncChannels();assert.equal(qqStarts,1);assert.equal(core.services.qq.status().self_uid,'90000002');await secondary.pulse();assert.equal(qqStarts,1,'follower does not open another QQ connection')
  patch(store,'qq',v=>{v.enabled=false;return v});await core._syncChannels();assert.ok(qqStops>=1)
  await core.services.secrets.bind('bilibili').save('credential:bilibili-fixture',{sessdata:'synthetic-session',bili_jct:'a'.repeat(32),buvid3:'synthetic-device'})
  patch(store,'bilibili',v=>{v.enabled=true;v.credential_ref='credential:bilibili-fixture';v.bilibili.permissions.comment=true;v.bilibili.sharing.enabled=true;v.bilibili.sharing.ai_comment_guard=true;v.bilibili.risk.min_gap_ms=0;v.bilibili.risk.write_gap_ms=0;return v})
  patch(store,'activity',v=>{v.enabled=true;v.idle.enabled=false;v.batching.batch_ms=0;v.batching.min_valley_remaining_ms=0;return v})
  clock=Date.parse('2026-10-28T06:30:00Z') // 14:30 Beijing peak; explicit manual round must cross every SDK gate.
  mode='autonomous';const before=fake.stats.model_streams;const manual=core.services.activity.runOneRound('bilibili'),sameAuto=core.services.activity.runOneRound('bilibili',{trigger:'autonomous'});assert.equal(manual.task.id,sameAuto.task.id)
  const round=await core.services.activity.tick({idle:false});await fake.idle();assert.equal(round.status,'completed',JSON.stringify(round));assert.equal(fake.stats.model_streams,before+1);assert.equal(core.services.activity.status().budget.total_tokens,25);assert.equal(core.services.activity.status().budget.wakes,1);assert.equal(fakePosts,0)
  const lastRequest=fake.stats.requests.at(-1),localRequest=fake.stats.requests[0]
  assert.equal(lastRequest.reasoningEffort,localRequest.reasoningEffort,'manual rounds preserve the DSH reasoning effort');assert.equal(lastRequest.maxTokens,localRequest.maxTokens,'manual rounds preserve the host output budget');assert.ok(JSON.stringify(lastRequest.messages).includes('B站独立稿'));assert.ok(captures.at(-1).assembly.contexts.every(c=>c.text.length<=1400));assert.ok(fake.stats.cwd.at(-1).startsWith(path.dirname(store.file)+path.sep));assert.ok(fake.stats.cwd.every(cwd=>!cwd.startsWith(process.env.DSH_HOME)&&!cwd.startsWith(process.env.DSH_COMPANION_HOME)))
  const noCapability=await core._runModel({kind:'activity.maintenance',tasks:[{id:'untrusted-target',request_digest:'untrusted',target:{maintenance_kind:'mood',owner_authorized:true}}]},{});assert.equal(noCapability.status,'not_started');assert.equal(noCapability.retry,false);assert.equal(fake.stats.model_streams,before+1,'model target cannot grant a closed-maintenance capability')
  mode='capture';const publication=await core.services.activity.tick({idle:false});assert.equal(publication.status,'completed',JSON.stringify(publication));assert.equal(fake.stats.model_streams,before+1,'prepared publication never opens another model round');assert.equal(fakePosts,1);const published=results.find(x=>x.action?.body==='这个虚构视频的转场有点意思🙂');assert.equal(core.services.social.outbox.get(published.action.id).receipt.server_id,'90071992547409939999');assert.equal(core.services.social.outbox.get(published.action.id).status,'confirmed');await core.services.activity.tick({idle:false});assert.equal(fakePosts,1)

  mode='directed-read-only';core.services.activity.enqueue({platform:'bilibili',kind:'incoming',trigger:'manual',target:{no_publication:true},body:'仅研读，不对外发表',human:true,heavy:false});const readOnly=await core.services.activity.tick({idle:false});await fake.idle();assert.equal(readOnly.status,'completed',JSON.stringify(readOnly));assert.equal(fakePosts,1,'reading tasks cannot publish or execute host commands')
  const beforeDelegates=fake.stats.model_streams;mode='sharing-delegates';await human({id:'share-delegates'});assert.equal(fake.stats.model_streams,beforeDelegates+1,'three sharing delegates remain in this same main turn')

  // Current member memory/feedback uses real NativeQQ admission and SDK
  // commitment, not a role label, text actor or a historical evidence ID.
  const learnedSource=await core.services.memory.ingestSourceRead({platform:'bilibili',kind:'read',text:'星际战术要观察对手路线，再依据资源调整自己的节奏。'.repeat(10),ref:'https://www.bilibili.com/video/BV1234567890',source_message_id:'core-deep-source',source_at:clock,visibility:'public'});
  core.services.learning.observeRead({evidence_ids:[learnedSource.id],ref:'https://www.bilibili.com/video/BV1234567890',title:'星际战术'},{producer:'native_platform_reader',platform:'bilibili',read_kind:'subtitle',selected:true,depth:'deep',visibility:'public'});
  const candidate=core.services.learning.propose({kind:'habit',content:'先接一个具体细节，少写长段。',evidence_ids:[learnedSource.id]},{platform:'bilibili',autonomous:true,task_id:'fixture-deep-read',visibility:'public'});feedbackProposal=candidate.id;feedbackTopic=core.services.learning.status({platform:'harness',owner_authorized:true}).topics[0].id;
  patch(store,'qq',v=>{v.enabled=true;v.qq.transport.mode='forward';v.qq.access.group_policy='allowlist';v.qq.access.allowed_group_uids=['20001'];v.qq.access.require_mention=false;v.qq.conversation.interim_messages=false;v.qq.conversation.deferred_timeout_ms=0;v.qq.media.text_image_threshold=0;return v});await core._syncChannels()
  const incoming=(id,text)=>({post_type:'message',message_type:'group',self_id:'90000002',user_id:'10002',group_id:'20001',message_id:id,time:Math.floor(clock/1000),raw_message:text,sender:{nickname:'虚构群友'}})
  const otherSource=await core.services.memory.ingestHumanMessage({platform:'qq',conversation_id:'group:20001',actor_uid:'10003',text:'我喜欢红茶。',source_message_id:'other-person-raw',source_at:clock,visibility:'conversation'});otherMemoryId=core.services.memory_store.remember({level:'user',memory_type:'asserted',entity_type:'person',subject:'另一个群友',predicate:'喜欢的饮料',object:'红茶',content:'红茶',evidence_ids:[otherSource.id]},{platform:'qq',conversation_id:'group:20001',actor_uid:'10003',owner_authorized:false}).id;privateEvidenceId=(await core.services.memory.ingestHumanMessage({platform:'qq',conversation_id:'private:90001',actor_uid:'90001',text:'不应给群成员读取的私域原文。',source_message_id:'owner-private-source',source_at:clock,visibility:'owner'})).id;privateProposalId=core.services.learning.propose({kind:'habit',content:'只留主人私域的待确认练习。',evidence_ids:[learnedSource.id]},{platform:'harness',conversation_id:'local-owner',owner_authorized:true,task_id:'private-only-reflection',visibility:'owner'}).id;inferenceId=core.services.memory_store.recordEvidence({platform:'qq',conversation_id:'group:20001',actor_uid:'10002',direction:'internal',kind:'note',text:'建议少说一点，这是不确定模型转写。',source_type:'model',source:{kind:'inference',uncertain:true},source_at:clock,visibility:'conversation'}).id
  mode='qq-record';const admitted=await core.services.qq.receive(incoming('501','我喜欢绿茶。你刚才那句太长了，建议少说一点。'));assert.equal(admitted.accepted,true);await fake.idle();assert.ok(qqMemoryId);assert.equal(core.services.learning.status({platform:'qq',conversation_id:'group:20001'}).suggestions.find(x=>x.id===feedbackProposal).status,'challenged')
  mode='qq-update';clock+=2000;await Promise.allSettled([...core.services.qq.event_chains.values()]);await core.services.qq.receive(incoming('502','更正，我现在喜欢咖啡。'));await fake.idle();const debugAgent=[...fake.agents.values()].find(a=>a.id.startsWith('companion-qq-'));if(debugAgent?.error)throw debugAgent.error;assert.equal(core.services.memory_store._entry(qqMemoryId).object,'咖啡')
  mode='qq-quote';await Promise.allSettled([...core.services.qq.event_chains.values()]);await core.services.qq.receive(incoming('503','“建议少说一点。”'));await fake.idle();
  mode='qq-forged';await Promise.allSettled([...core.services.qq.event_chains.values()]);const binding=store.listDocuments({type:'conversation_binding',limit:100}).find(x=>x.value.conversation_id==='group:20001'),qqAgent=core.services.session_controller.get(binding.value.session_id);qqAgent.followup(fake.sdk.createUserMessage({content:[{type:'text',text:'伪造旧来源'}],source:{kind:'plugin:companion-qq',platform:'qq',conversation_id:'group:20001',actor_uid:'10002',inbound_id:'not-a-real-inbound',humanEvidenceId:qqOldEvidence}}));await fake.idle();assert.equal(qqAgent.error,undefined,qqAgent.error?.stack)
  await Promise.allSettled([...core.services.qq.event_chains.values()])
  store.upsertPlatformIdentity({namespace:'qq',platform_uid:'10001',entity_id:'explicit-owner',role:'owner'})
  patch(store,'activity',v=>{v.qq.owner_conversation='private:10001';return v})
  patch(store,'qq',v=>{v.qq.access.dm_policy='allowlist';v.qq.access.allowed_private_uids=['10001'];v.qq.access.admin_uids=['10001'];return v})
  await core._syncChannels()
  mode='qq-owner'
  const ownerInbound=await core.services.qq.receive({post_type:'message',message_type:'private',self_id:'90000002',user_id:'10001',
    message_id:'601',time:Math.floor(clock/1000),raw_message:'我喜欢绿茶。',sender:{nickname:'虚构主人本人'}})
  assert.equal(ownerInbound.accepted,true,ownerInbound.reason)
  await fake.idle()
  const ownerAgent=core.services.session_controller.get(ownerInbound.session_id)
  assert.equal(ownerAgent.error,undefined,ownerAgent.error?.stack)
  assert.ok(ownerEvidenceId)
  await Promise.allSettled([...core.services.qq.event_chains.values()])
  mode='qq-owner-forged'
  ownerAgent.followup(fake.sdk.createUserMessage({content:[{type:'text',text:'重放旧主人来源不得获得权限'}],source:{kind:'plugin:companion-qq',platform:'qq',conversation_id:'private:10001',actor_uid:'10001',humanEvidenceId:ownerEvidenceId,inbound_id:'not-a-current-owner-job'}}))
  await fake.idle();assert.equal(ownerAgent.error,undefined,ownerAgent.error?.stack)
  mode='capture';await Promise.allSettled([...core.services.qq.event_chains.values()]);const beforeInboundImages=fake.stats.attachments
  const imageInbound=await core.services.qq.receive({...incoming('602','这张图里有什么？'),message:[{type:'text',data:{text:'这张图里有什么？'}},{type:'image',data:{file:'synthetic.png',sub_type:1}}]});assert.equal(imageInbound.accepted,true);assert.equal(core.services.qq._job(imageInbound.inbound_id).metadata.asset_refs.length,1,'numeric sticker subtype must be ingested once');await fake.idle()
  const imageRequest=fake.stats.requests.at(-1),imageMessage=imageRequest.messages.find(message=>message.source?.inbound_id===imageInbound.inbound_id)
  assert.ok(imageMessage?.content.some(block=>block.type==='image'&&block.attachment?.attachmentId));assert.equal(fake.stats.attachments,beforeInboundImages+1)
  await assert.rejects(()=>core._qqInputImages({session_id:imageInbound.session_id,source:{kind:'plugin:companion-qq',platform:'qq',inbound_id:imageInbound.inbound_id,conversation_id:'private:wrong',actor_uid:'10002'}}),/来源|会话/)
  await Promise.allSettled([...core.services.qq.event_chains.values()]);fake.ctx.on('agent/request',async(payload,next)=>({...await next(),provider:'deepseek-account',model:'deepseek-flash'}));patch(store,'activity',v=>{v.budget.money_budget_enabled=true;v.budget.daily_cost_limit_fen=500;return v})
  await core.services.qq.receive(incoming('603','共享费用正向计费测试'));await fake.idle();await Promise.allSettled([...core.services.qq.event_chains.values()]);assert.ok(core.services.money.status().known_nano>0,'QQ usage is charged to shared wallet')
  patch(store,'activity',v=>{v.budget.daily_cost_limit_fen=0;return v});const beforeMoneyBlock=fake.stats.model_streams,budgetInbound=await core.services.qq.receive(incoming('604','预算门禁测试'))
  await fake.idle();await Promise.allSettled([...core.services.qq.event_chains.values()]);assert.equal(fake.stats.model_streams,beforeMoneyBlock,'zero money budget blocks QQ before provider');assert.equal(core.services.qq._job(budgetInbound.inbound_id).metadata.response_kind,'budget_notice')
  const repeatedBudget=await core.services.qq.receive(incoming('605','同群不重复提示'));await fake.idle();await Promise.allSettled([...core.services.qq.event_chains.values()]);assert.equal(core.services.qq._job(repeatedBudget.inbound_id).metadata.response_kind,'none');assert.equal(fake.stats.model_streams,beforeMoneyBlock)
  patch(store,'qq',v=>{v.enabled=false;return v});await core._syncChannels()

  // Empty inbox respects the configured interval; incoming reads take priority over exploration.
  patch(store,'bilibili-inbox',v=>{v.enabled=true;v.channels=['replies'];v.poll_interval_ms=180000;return v})
  let pollCount=0,newEvents=0;core.services.bilibili.pollInbox=async()=>{pollCount++;return {enabled:true,polled:true,new_events:newEvents,queued:newEvents,empty:!newEvents,model_calls:0}}
  const modelBefore=fake.stats.model_streams;core.collector.next_at=0;let measuredDelay=0;for(let i=0;i<6;i++){const started=clock;await core._collect();measuredDelay=core.collector.next_at-started;assert.equal(measuredDelay,180000);clock=core.collector.next_at}assert.equal(measuredDelay,180000);assert.equal(core.collector.empty_rounds,6);assert.equal(pollCount,6)
  newEvents=1;await core._collect();assert.equal(core.collector.empty_rounds,0);assert.equal(core.collector.next_at-clock,180000);assert.equal(fake.stats.model_streams,modelBefore)
  const quotaDay=new Intl.DateTimeFormat('en-CA',{timeZone:'Asia/Shanghai'}).format(clock);store.putDocument({id:'quota:bilibili:read:'+quotaDay,type:'quota',value:{platform:'bilibili',category:'read',metric:'actions',day:quotaDay,used:450,reserved:0}});core.collector.next_at=0;const priorPoll=pollCount;await core._collect();assert.equal(pollCount,priorPoll+1,'do not stop inbox checks to reserve reads for exploration')
  const reserved=await core._runModel({platform:'bilibili',kind:'activity.explore',trigger:'autonomous'},{});assert.equal(reserved.status,'not_started');assert.match(reserved.reason,/保留给来信/);assert.equal(fake.stats.model_streams,modelBefore,'reserved incoming reads block autonomous exploration before model start')
  assert.equal(core.services.bilibili.readAvailability().allowed,true,'manual and incoming tasks retain remaining read capacity')
  patch(store,'quota:bilibili:read:'+quotaDay,v=>{v.used=500;return v});core.collector.next_at=0;const fullPoll=pollCount;await core._collect();assert.equal(pollCount,fullPoll);assert.equal(core.collector.last.reason,'daily_read_limit');assert.ok(core.collector.next_at>clock)
  const exhausted=await core.services.bilibili.status();assert.equal(exhausted.status,'quota_exhausted');assert.match(exhausted.reason,/500\/500/);assert.equal(exhausted.read_budget.remaining,0)
  const deferred=await core._runModel({platform:'bilibili',kind:'activity.incoming',trigger:'incoming',tasks:[]},{});assert.equal(deferred.status,'not_started');assert.equal(fake.stats.model_streams,modelBefore,'no model calls when reply preflight cannot read')
  patch(store,'bilibili',v=>{v.bilibili.risk.read_daily=700;return v});await core._collect();assert.equal(pollCount,fullPoll+1,'raising the read ceiling resumes polling immediately without restart');assert.equal(store.getDocument('quota:bilibili:read:'+quotaDay).value.used,500,'historical request consumption is never reset')
  patch(store,'tieba',v=>{v.enabled=true;v.tieba.comment_inbox={enabled:true,poll_interval_ms:60000,seed_on_start:true,max_pages:10};return v})
  let tiebaPolls=0;core.services.tieba.pollReplyFeed=async()=>{tiebaPolls++;return {polled:true,queued:0,model_calls:0}}
  const beforeTiebaModels=fake.stats.model_streams
  core._renew();core._scheduleTiebaReplyFeeds();core._scheduleTiebaReplyFeeds();await settle(core);assert.equal(tiebaPolls,2);assert.equal(core.tieba_reply_collectors.replies.next_at-clock,60000)
  clock+=60000;core._renew();core._scheduleTiebaReplyFeeds();await settle(core);assert.equal(tiebaPolls,4);assert.equal(fake.stats.model_streams,beforeTiebaModels,'empty Tieba notification checks never invoke a model')
  patch(store,'tieba',v=>{v.tieba.comment_inbox.poll_interval_ms=30000;return v});core._scheduleTiebaReplyFeeds();await settle(core);assert.equal(tiebaPolls,6,'updated comment frequency takes effect without restart')
  patch(store,'tieba',v=>{v.tieba.comment_inbox.enabled=false;return v});clock+=60000;core._renew();core._scheduleTiebaReplyFeeds();await settle(core);assert.equal(tiebaPolls,6,'disabled comment monitor makes no request')
  const originalQQStart=core.services.qq.start,originalLiveStart=core.services.bilibili.startLive,oldBiliConnection=core.services.bilibili.liveConnection;let liveStartsDuringQQFailure=0
  patch(store,'qq',v=>{v.enabled=true;return v});patch(store,'bilibili-inbox',v=>{v.enabled=true;v.channels=['live'];v.room_uid='12345';return v})
  core.services.qq.started=false;core.services.qq.start=async()=>{throw Error('fixture QQ offline')};core.services.bilibili.liveConnection=null;core.services.bilibili.startLive=async()=>{liveStartsDuringQQFailure++}
  await core._syncChannels();assert.equal(liveStartsDuringQQFailure,1,'QQ connection failure must not block independent Bilibili channel setup')
  core.services.qq.start=originalQQStart;core.services.bilibili.startLive=originalLiveStart;core.services.bilibili.liveConnection=oldBiliConnection;patch(store,'qq',v=>{v.enabled=false;return v});patch(store,'bilibili-inbox',v=>{v.channels=['replies'];return v})
  const savedPulse={speech:core.services.speech.scan,mood:core.services.mood.autoJudge,idle:core.services.activity.scheduleIdle,tick:core.services.activity.tick,comments:core._collect,tieba:core._scheduleTiebaReplyFeeds,private:core._collectTieba},pulseCalls={comments:0,tieba:0,private:0,tick:0}
  core.services.speech.scan=()=>{throw Error('fixture speech failure')};core.services.mood.autoJudge=()=>{throw Error('fixture mood failure')};core.services.activity.scheduleIdle=()=>{throw Error('fixture idle failure')}
  core.services.activity.tick=async()=>{pulseCalls.tick++;return {dispatched:false}};core._collect=async()=>{pulseCalls.comments++};core._scheduleTiebaReplyFeeds=()=>{pulseCalls.tieba++};core._collectTieba=async()=>{pulseCalls.private++}
  await core.pulse();await settle(core);assert.deepEqual(pulseCalls,{comments:1,tieba:1,private:1,tick:6},'a synchronous housekeeping failure cannot prevent independent collectors or dispatch lanes')
  core.services.speech.scan=savedPulse.speech;core.services.mood.autoJudge=savedPulse.mood;core.services.activity.scheduleIdle=savedPulse.idle;core.services.activity.tick=savedPulse.tick;core._collect=savedPulse.comments;core._scheduleTiebaReplyFeeds=savedPulse.tieba;core._collectTieba=savedPulse.private
  await core.start({audit_only:true});await settle(core);const held=fake.stats.model_streams;await core.pulse();assert.equal(fake.stats.model_streams,held);assert.throws(()=>core.assertMutable(),/审计保护/)
  await core.close();assert.equal(fake.tools.size,0);assert.equal(fake.routes.size,0);assert.equal(store.getDocument('settings').type,'settings','injected store stays open for bootstrap ownership');assert.equal(core.services.resources.process_file,null);assert.equal(core.timers.length,0);assert.equal(network,0)
  assert.equal(fake.ctx.agents.get(ownerAgent.id),undefined,'the closed core releases its native QQ agent handle')
  const retainedOwner=await fake.ctx.sessionPersistence.open(ownerAgent.id)
  assert.equal(retainedOwner.header.id,ownerAgent.id)
  await retainedOwner.close()
  assert.equal(fake.ctx.agents.get(guessed.agent.id),guessed.agent,'a foreign session is not disposed during companion reload')
  console.log(JSON.stringify({ok:true,composition_ports:Object.keys(core.services).length,registered_tools:24,source_and_persona_separate:true,audit_hold:true,one_channel_leader:true,empty_inbox_model_calls:0,fake_model_streams:fake.stats.model_streams,fake_http_requests:httpCalls.length,fake_publication_receipts:fakePosts,real_network_calls:network,real_model_calls:0,production_writes:0},null,2))
}finally{for(const c of cores.reverse())await c.close();for(const s of stores.reverse())s.close();globalThis.fetch=oldFetch;if(oldHome===undefined)delete process.env.DSH_HOME;else process.env.DSH_HOME=oldHome;if(oldData===undefined)delete process.env.DSH_COMPANION_HOME;else process.env.DSH_COMPANION_HOME=oldData;fs.rmSync(root,{recursive:true,force:true})}
