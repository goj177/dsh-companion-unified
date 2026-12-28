import assert from 'node:assert/strict'
import {mkdtempSync,rmSync,realpathSync} from 'node:fs'
import {tmpdir} from 'node:os'
import {join} from 'node:path'
import {NativeStore} from '../native/store.mjs'
import {NativeMemory} from '../native/memory.mjs'
import {NativeActivity} from '../native/activity.mjs'
import {initNativeDefaults,NATIVE_WORKSPACE_IDS} from '../native/defaults.mjs'
import {createNativeCore} from '../native/core.mjs'
import {NativeSocialParticipation,tiebaRelationship} from '../native/social-participation.mjs'
import {NativeTiebaModeration} from '../native/tieba-moderation.mjs'
import {NativeChannelModules} from '../native/channel-modules.mjs'
import {exactTiebaJson,parsePcBar} from '../native/tieba-http.mjs'
import {inspectTiebaBlacklist,reviewTiebaBlacklist} from '../native/tieba-blacklist.mjs'
import {apply,createTiebaModerationProvider} from '../packages/dsh-tieba-moderation/index.js'
import {createNativeCoreSdkFixture} from './fixtures/native-core-sdk.mjs'

const root=mkdtempSync(join(realpathSync(tmpdir()),'tieba-moderation-fixture-')),clock=Date.parse('2026-12-02T07:00:00Z')
const store=new NativeStore({file:join(root,'data','data.sqlite'),create:true,now:()=>clock})
const write=()=>{throw Error('fixture network must be provided explicitly')}
globalThis.fetch=write
try{
  initNativeDefaults(store,{now:clock,owner:{id:'owner-fixture',display_name:'虚构主人',identities:[]}})
  store.upsertPlatformIdentity({namespace:'tieba',platform_uid:'999',role:'account',entity_id:'account-tieba'})
  store.upsertPlatformIdentity({namespace:'tieba',platform_uid:'111',role:'person',display_name:'虚构来者'})
  const memory=new NativeMemory(store),activity=new NativeActivity({store}),participation=new NativeSocialParticipation({store})
  function incoming(actor,n){
    const source_message_id=String(n),conversation_id=`thread:123:${n}`,body='测试来信 与违规规则一致'
    const evidence=memory.recordEvidence({platform:'tieba',conversation_id,actor_uid:actor,kind:'message',direction:'in',source_type:'user',source:{kind:'user'},visibility:'public',source_at:clock-n,source_message_id:'reply:'+n,text:body}).evidence
    const row=activity.enqueueIncoming({platform:'tieba',kind:'incoming',trigger:'incoming',human:true,idempotency_key:'test:'+n,target:{actor_uid:actor,conversation_id,source_message_id,thread_id:'123',post_id:source_message_id,bar:'示例',channel:'comment'},body,source_evidence_id:evidence.id},{public_context:JSON.stringify({source_context:{account_self_uid:'999',addressed_to_self:true}})}).task
    const task_id=`batch:${n}`
    store.db.prepare("UPDATE actions SET status='leased',metadata_json=? WHERE id=?").run(JSON.stringify({...row.metadata,batch_id:task_id,lease_token:'example',lease_until:clock+60000}),row.id)
    return {platform:'tieba',actor_uid:actor,conversation_id,account_uid:'999',autonomous:true,task_id,source_scope:'activity:'+task_id,session_id:'fake-session',incoming_task_id:row.id,source_evidence_id:evidence.id}
  }
  for(let n=400;n<407;n++)incoming('111',n)
  assert.throws(()=>participation.decide({action:'blacklist',reason:'样本理由'},{}),/真实|当前/)
  const proposal=participation.decide({action:'blacklist',reason:'基于当前已核验来信'},incoming('111',410))
  assert.equal(proposal.blacklist_status,'pending')
  const [row]=inspectTiebaBlacklist(store).items
  assert.equal(row.interactions.length,5)
  const permissions=new Map(),blacklistWrites=[]
  let unknownWrite=false
  const reviewOptions={assertActive(){},tieba:{async personalBlacklist({actor_uid,blocked,readOnly,onWrite,assertActive}){
    assertActive()
    if(!readOnly){onWrite();blacklistWrites.push([actor_uid,blocked]);permissions.set(actor_uid,blocked?'all':'none')}
    if(!readOnly&&unknownWrite)throw Error('synthetic response lost')
    return permissions.get(actor_uid)??'none'
  }}}
  const review=(row,operation,automatic=false)=>reviewTiebaBlacklist(store,{id:row.id,expected_revision:row.revision,operation,automatic},reviewOptions)
  assert.deepEqual(blacklistWrites,[])
  const blocked=await review(row,'approve');assert.equal(blocked.value.status,'blocked')
  assert.ok(blocked.value.official_verified_at)
  await assert.rejects(()=>review(row,'approve'),/已变化/)
  unknownWrite=true
  const active=inspectTiebaBlacklist(store).items[0],unblocking=await review(active,'unblock')
  assert.equal(unblocking.value.sync,'unknown')
  await assert.rejects(()=>review(unblocking,'unblock'),/无法执行/)
  assert.equal((await review(unblocking,'recheck')).value.status,'revoked')
  assert.deepEqual(blacklistWrites,[['111',true],['111',false]])
  unknownWrite=false
  const ts=store.getDocument('tieba');store.putDocument({id:'tieba',type:ts.type,expected_revision:ts.revision,value:{...ts.value,enabled:true,credential_ref:'credential:tieba:fixture',tieba:{...ts.value.tieba,blacklist_mode:'auto'}}})
  const autoProposal=participation.decide({action:'blacklist',reason:'自动模式证据'},incoming('112',411))
  assert.equal(autoProposal.blacklist_status,'pending');assert.ok(autoProposal.blacklist_auto)
  const autoEntry=store.getDocument(autoProposal.blacklist_auto.id)
  assert.equal((await review(autoEntry,'approve',true)).value.status,'blocked')
  const preferenceSource=incoming('111',390)
  assert.throws(()=>participation.observeRelationship({attitude:'liked',reason:'具体来信'},{}),/当前/)
  assert.deepEqual(participation.observeRelationship({attitude:'liked',reason:'这次讨论让我愿意接着聊'},preferenceSource),{recorded:true,attitude:'liked'})
  assert.equal(participation.observeRelationship({attitude:'disliked',reason:'同一条重复更新'},preferenceSource).recorded,false)
  assert.equal(tiebaRelationship(store,{actor_uid:'111',account_uid:'999',before_at:clock}).attitude,'liked')
  assert.equal(tiebaRelationship(store,{actor_uid:'111',account_uid:'998',before_at:clock}),null)
  assert.equal(tiebaRelationship(store,{actor_uid:'111',account_uid:'999',before_at:clock-390}),null)
  assert.equal(participation.observeRelationship({attitude:'neutral',reason:'现在聊得平和'},incoming('111',389)).recorded,true)
  assert.equal(tiebaRelationship(store,{actor_uid:'111',account_uid:'999',before_at:clock}),null)
  const ext=createTiebaModerationProvider(),legacy=apply({provide:(name,value)=>{assert.equal(name,'companionTiebaModeration');return value}})
  assert.equal(ext.catalog().length,15)
  assert.deepEqual(ext.catalog(),legacy.catalog())
  let writes=0,role='assistant_moderator',lost=false,managers=[{id:'222'}]
  const official=exactTiebaJson('{"forum":{"id":234,"name":"示例","managers":[{"id":9007199254740993}]}}')
  assert.equal(parsePcBar(official,'示例').owner_uids,undefined)
  assert.deepEqual(parsePcBar(official,'示例',{includeOwnerUids:true}).owner_uids,['9007199254740993'])
  assert.equal(parsePcBar(official,'其他吧',{includeOwnerUids:true}).owner_uids,undefined)
  assert.equal(parsePcBar({forum:{id:234,name:'示例',managers:[{id:[111]}]}},'示例',{includeOwnerUids:true}).owner_uids,undefined)
  let discoveryRole='assistant_moderator',followedReads=0
  const fake={currentForumRole:async bar=>bar==='示例'&&discoveryRole==='unknown'?{bar,role:'unknown'}:
    {bar,role:bar==='示例'?discoveryRole:'ordinary_user',account_uid:'999'},followedPage:async({page})=>{
      followedReads++
      return {items:page<3?Array.from({length:50},(_,i)=>'普通论坛'+((page-1)*50+i)):['示例'],has_more:page<3}
    },_credential:async()=>({bduss:'simulated-credential'}),_self:async()=>({uid:'999'}),
    _pcBar:async(bar,_page,_cred,options)=>({...parsePcBar({forum:{id:234,name:'示例',managers}},bar,options),forum_role:{role,account_uid:'999'},threads:[{thread_id:'123',title:'示例吧规'}]}),_tbs:async()=>({tbs:'mock-tbs'}),
    _profile:async()=>({uid:'111',name:'虚构来者'}),_postPage:async(tid)=>({thread_id:tid,forum_id:'234',forum_name:'示例',thread_title:'示例吧规',posts:[{floor:1,text:'第一条规则：禁止示例行为。'}]}),
    _resolvePostTarget:async()=>({floor:2,author_uid:'111',author:{uid:'111',portrait:'tb.1.fixture'},text:'测试来信 与违规规则一致'}),
    _http:async(url,options)=>{assert.match(url,/^https:\/\/tiebac\.baidu\.com\/c\/c\/bawu\//);await options.onWrite();writes++;if(lost)throw Error('timeout');return {response:{ok:true},bytes:Buffer.from('{"error_code":0}'),text:'{"error_code":0}'}}}
  const moderation=new NativeTiebaModeration({store,tieba:fake,extension:()=>ext,assertActive:()=>{}})
  assert.equal(moderation.discoverForums().discovery_status,'scanning')
  for(let i=0;i<30&&moderation.managedForums().discovery_status==='scanning';i++)await new Promise(resolve=>setImmediate(resolve))
  assert.deepEqual(moderation.managedForums().forums,[{bar:'示例',role:'assistant_moderator'}])
  assert.equal(moderation.managedForums().discovery_checked,101)
  assert.equal(followedReads,3)
  const restored=new NativeTiebaModeration({store,tieba:fake,extension:()=>ext,assertActive:()=>{}})
  assert.equal(restored.discoverForums().discovery_status,'ready')
  assert.equal(followedReads,3)
  discoveryRole='unknown'
  assert.deepEqual(restored.discoverForums({refresh:true}).forums,[{bar:'示例',role:'assistant_moderator'}])
  for(let i=0;i<30&&restored.managedForums().discovery_status==='scanning';i++)await new Promise(resolve=>setImmediate(resolve))
  assert.equal(restored.managedForums().discovery_status,'partial')
  assert.deepEqual(restored.managedForums().forums,[{bar:'示例',role:'assistant_moderator'}])
  discoveryRole='ordinary_user'
  restored.discoverForums({refresh:true})
  for(let i=0;i<30&&restored.managedForums().discovery_status==='scanning';i++)await new Promise(resolve=>setImmediate(resolve))
  assert.deepEqual(restored.managedForums().forums,[])
  assert.deepEqual(moderation._savedForums('999').value.forums,[])
  discoveryRole='assistant_moderator'
  restored.discoverForums({refresh:true})
  for(let i=0;i<30&&restored.managedForums().discovery_status==='scanning';i++)await new Promise(resolve=>setImmediate(resolve))
  assert.deepEqual(restored.managedForums().forums,[{bar:'示例',role:'assistant_moderator'}])
  assert.equal(moderation.mode(),'confirm')
  const ban={operation:'ban',bar:'示例',portrait:'tb.1.fixture',days:1,reason:'示例原因'}
  const banCheck={bar:ban.bar,portrait:ban.portrait}
  const ownerBanError={message:'小吧不能封禁吧主！！！！！！！！！！！！！！'}
  const ordinaryBan=await moderation.preview(ban)
  assert.equal(ordinaryBan.value.target.user_uid,'111')
  const moderationRecordCount=()=>store.db.prepare("SELECT COUNT(*) AS n FROM documents WHERE type='tieba_moderation_action'").get().n
  const beforeCheck=moderationRecordCount()
  assert.equal((await moderation.checkBan(banCheck)).ok,true)
  managers=[{id:111}]
  assert.deepEqual(await moderation.checkBan(banCheck),{ok:false,...ownerBanError})
  assert.equal(moderationRecordCount(),beforeCheck)
  await assert.rejects(()=>moderation.preview(ban),ownerBanError)
  await assert.rejects(()=>moderation.execute({id:ordinaryBan.id,expected_revision:ordinaryBan.revision}),ownerBanError)
  managers=undefined
  await assert.rejects(()=>moderation.preview(ban),/未能核验本吧吧主名单/)
  managers=[{id:'222'}]
  assert.equal(writes,0)
  const plan=await moderation.preview({operation:'delete_thread',bar:'示例',thread_id:'123'})
  assert.equal(writes,0)
  const accepted=await moderation.execute({id:plan.id,expected_revision:plan.revision});assert.equal(accepted.value.status,'accepted')
  await moderation.execute({id:plan.id,expected_revision:plan.revision});assert.equal(writes,1)
  role='ordinary_user';await assert.rejects(()=>moderation.preview({operation:'delete_thread',bar:'示例',thread_id:'123'}),/吧务身份/);role='assistant_moderator'
  const drafted=await moderation.fetchRules({bar:'示例'});assert.equal(drafted.thread_id,'123')
  const rules=await moderation.saveRules({bar:'示例',text:drafted.rules,thread_id:'123',expected_revision:0})
  const reopenedStore=new NativeStore({file:store.file,readOnly:true})
  try{
    const readsBeforeReopen=followedReads
    const reopened=new NativeTiebaModeration({store:reopenedStore,tieba:fake,extension:()=>ext,assertActive:()=>{}})
    assert.deepEqual(reopened.managedForums().forums,[{bar:'示例',role:'assistant_moderator'}])
    assert.equal(reopened.discoverForums().discovery_status,'ready')
    assert.deepEqual(reopened.rules('示例'),rules)
    assert.equal(followedReads,readsBeforeReopen)
  }finally{reopenedStore.close()}
  const context=participation._trusted(incoming('111',420)),assessment={action:'delete_reply',rule_number:1,quote:'与违规规则一致',reason:'合成测试理由'}
  await assert.rejects(()=>moderation.assess({...assessment,quote:'伪造引文'},{...context,rules_revision:rules.revision}),/逐字引用/)
  const beforeDisabled=moderationRecordCount()
  let moderationEnabled=true
  const stoppingService=new NativeTiebaModeration({store,extension:()=>moderationEnabled?ext:null,
    assertActive:()=>{if(!moderationEnabled)throw Error('吧务管理已停用')},
    tieba:{...fake,_resolvePostTarget:async (...args)=>{const result=await fake._resolvePostTarget(...args);moderationEnabled=false;return result}}})
  const stoppingContext=participation._trusted(incoming('111',423))
  await assert.rejects(()=>stoppingService.assess(assessment,{...stoppingContext,rules_revision:rules.revision}),/吧务管理已停用/)
  assert.equal(moderationRecordCount(),beforeDisabled,'revoking the module while resolving a target cannot save a new proposal')
  const pending=await moderation.assess(assessment,{...context,rules_revision:rules.revision});assert.equal(pending.status,'prepared');assert.equal(writes,1)
  const proposalDoc=store.getDocument(pending.id);assert.equal(moderation.list().actions[0].id,pending.id)
  moderation.setMode('auto');assert.equal(moderation.list().mode,'auto')
  const auto=await moderation.saveRules({bar:'示例',text:drafted.rules,thread_id:'123',expected_revision:rules.revision})
  await assert.rejects(()=>moderation.execute({id:pending.id,expected_revision:proposalDoc.revision}),/吧规或处罚模式已变化/)
  managers=[{id:'111'}]
  const ownerReply=participation._trusted(incoming('111',422))
  await assert.rejects(()=>moderation.assess({...assessment,action:'ban',days:1},{...ownerReply,rules_revision:auto.revision}),ownerBanError)
  assert.equal(writes,1)
  lost=true
  const next=participation._trusted(incoming('111',421)),unknown=await moderation.assess(assessment,{...next,rules_revision:auto.revision})
  assert.equal(unknown.status,'unknown');assert.equal(writes,2)
  await moderation.assess(assessment,{...next,rules_revision:auto.revision});assert.equal(writes,2)

  const toolName='companion_tieba_ban_check'
  const beforeToolCheck=moderationRecordCount()
  const ownerOnlyError=/本机主人在当前会话/
  let banToolVisible
  const sdkFixture=createNativeCoreSdkFixture({now:()=>clock,script:async({agent,assembly,execute})=>{
    if(agent.id!=='local-owner-fixture'){
      assert.equal(banToolVisible({agent}),false)
      await assert.rejects(execute(toolName,banCheck),ownerOnlyError)
      return
    }
    assert.equal(banToolVisible({agent}),true)
    assert.ok(assembly.tools.some(tool=>tool.name===toolName))
    assert.equal(ownerCore.context({agent}).owner_authorized,true)
    assert.deepEqual(await execute(toolName,banCheck),{ok:false,...ownerBanError})
    const result=agent.session.snapshotEvents().findLast(event=>event.type==='tool/result')
    assert.deepEqual(result.data.message.content,[{type:'text',text:ownerBanError.message}])
  }})
  const modules=new NativeChannelModules({store})
  const relation=modules.list().find(row=>row.id==='tieba_moderation')
  modules.change({id:relation.id,operation:'install',expected_revision:relation.revision})
  const register=sdkFixture.ctx.tools.register
  sdkFixture.ctx.tools.register=(tool,activation)=>{
    if(tool.name===toolName)banToolVisible=activation?.when
    return register(tool,activation)
  }
  const ownerCore=createNativeCore(sdkFixture.ctx,{store,sdk:sdkFixture.sdk,runtime_root:join(root,'runtime'),schedule:false,audit_only:false,fetcher:write})
  try{
    await ownerCore.start()
    Object.assign(ownerCore.services.tieba,fake)
    await ownerCore.services.session_controller.create({session_id:'local-owner-fixture',workspace_id:NATIVE_WORKSPACE_IDS.main,platform:'main',purpose:'user'})
    const ownerAgent=ownerCore.services.session_controller.get('local-owner-fixture')
    const outsideAgent=(await sdkFixture.ctx.agents.create({sessionId:'outside-owner-fixture',meta:{cwd:root}})).agent
    for(const agent of [ownerAgent,outsideAgent]){
      agent.followup(sdkFixture.sdk.createUserMessage({source:{kind:'user'},content:[{type:'text',text:'检查示例吧是否可以封禁 tb.1.fixture'}]}))
      await sdkFixture.idle()
      assert.equal(agent.error,undefined,agent.error?.stack)
    }
    await assert.rejects(sdkFixture.execute(ownerAgent,toolName,banCheck),ownerOnlyError)
    assert.equal(moderationRecordCount(),beforeToolCheck)
    assert.equal(writes,2)
  }finally{await ownerCore.close();sdkFixture.dispose()}
  console.log('PASS Tieba blacklist, role checks, owner chat tool authorization and exact output, and at-most-once submissions using synthetic data only')
}finally{store.close();rmSync(root,{recursive:true,force:true})}
