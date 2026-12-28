import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { installNativeTools } from '../native/tools.mjs'
import { NativeStore,NATIVE_TABLES } from '../native/store.mjs'
import { NativeMemoryRuntime } from '../native/memory-runtime.mjs'
import { NativeDiary } from '../native/diary.mjs'
import { NativeMood } from '../native/mood.mjs'
import { NativeSpeech } from '../native/speech.mjs'
import { NativeSocial } from '../native/social.mjs'

// Synthetic SDK registry/Core boundary fixture, with real native diary, mood,
// speech and evidence storage. This is not a live SDK, DOM or platform test.
const root=fs.mkdtempSync(path.join(fs.realpathSync(os.tmpdir()),'native-tools-')),originalFetch=globalThis.fetch
let network=0,clock=Date.parse('2026-10-29T00:30:00Z'),mutable=true
globalThis.fetch=async()=>{network++;throw new Error('native tools fixture forbids network and model')}
const store=new NativeStore({file:path.join(root,'fixture','native.sqlite'),create:true,now:()=>clock}),memory=new NativeMemoryRuntime({store,now:()=>clock})
store.putDocument({id:'settings',type:'settings',value:{enabled:true}})
const calls=[],active=new Map(),attachments=[],asset='asset:'+'a'.repeat(64),asset2='asset:'+'b'.repeat(64)
const owner={platform:'harness',conversation_id:'local-owner',actor_uid:'owner',owner_authorized:true,can_manage:true,source_scope:'user:real-1',task_id:'task:real-1',session_id:'sdk:owner',idempotency_key:'sdk-call:real',allow_observe:true,visibility:'owner'}
let authority={...owner}
const diary=new NativeDiary({store,now:()=>clock}),mood=new NativeMood({store,now:()=>clock}),speech=new NativeSpeech({store,now:()=>clock})
const invoke=(service,operation,input,context)=>{calls.push({service,operation,input,context});return {ok:true,service,operation}}
const core={services:{store,diary,mood,speech,qq:{send(){throw new Error('direct QQ sending forbidden')},observeRelationship(input,context){return invoke('qq','relationship',input,context)}},social:{execute:async(input,options)=>{calls.push({service:'social',input,options});return {ok:true,status:options.mode==='dry'?'draft':'queued',published:false}}},learning:Object.fromEntries(['status','propose','feedback','rollback'].map(operation=>[operation,(input,context)=>operation==='status'?invoke('learning',operation,{},input):invoke('learning',operation,input,context)]))},
  context:()=>authority,assertMutable:()=>{if(!mutable)throw new Error('审计保护')},
  read:async(platform,operation,args,context)=>{calls.push({service:'read',platform,operation,args,context});if(operation==='bad')throw new Error('未知operation');return {ok:true,platform,operation}},
  sharing:(operation,input,context)=>invoke('sharing',operation,input,context),
  expressionList:(input,context)=>invoke('expressions','list',input,context),adoptExpression:(input,context)=>invoke('expressions','adopt',input,context),
  saveExpression:(operation,input,context)=>invoke('expressions',operation,input,context),
  readImage:async(id,context)=>{calls.push({service:'image',id,context});if(context.platform==='bilibili'&&id===asset2)throw new Error('private asset');return {bytes:Buffer.from([1,2,3]),media_type:'image/png'}}}
const ctx={tools:{register(tool){assert.ok(!active.has(tool.name));active.set(tool.name,tool);return()=>active.delete(tool.name)}},attachments:{saveImages:async images=>{assert.ok(images[0].data instanceof Uint8Array);attachments.push(images);return [{attachmentId:'synthetic:attachment',name:images[0].name,mediaType:images[0].mediaType}]}}}
core.services.scheduled_rounds={bind:(input,_exec,context)=>invoke('scheduled_rounds','bind',input,context),run:(input,_exec,context)=>invoke('scheduled_rounds','run',input,context)}
core.services.workflow={}
core.workflowAvailable=()=>true
core.workflowAction=(input,exec)=>invoke('workflow',input.operation,input,exec)
let registration
const run=(name,args,exec={callId:'synthetic:call'})=>active.get(name).execute(args,exec)
const last=()=>calls.at(-1)
try{
  assert.throws(()=>installNativeTools(),/注册器/)
  registration=installNativeTools(ctx,{core});assert.equal(installNativeTools(ctx,{core}),registration)
  assert.throws(()=>installNativeTools(ctx,{core:{...core}}),/不同原生Core/)
  assert.deepEqual([...active.keys()].sort(),['companion_people_summary','companion_participation','companion_read','companion_action','companion_rounds','companion_sharing','companion_expression','companion_diary','companion_learning','companion_mood','companion_speech','companion_image','companion_tieba_event','companion_workflow','qq_send_image','qq_send_voice','qq_send_video','qq_send_forward'].sort())
  assert.equal(active.has('memory_search'),false);assert.equal(active.has('companion_persona'),false);assert.equal(active.has('qq_read_asset'),false)
  for(const tool of active.values()){assert.equal(tool.parameters.additionalProperties,false);assert.ok(tool.output.render&&tool.output.schema)}
  await run('companion_rounds',{operation:'bind',schedule_id:'fixture-schedule',ends_at:'2026-10-31T08:00:00+08:00'});assert.equal(last().operation,'bind');assert.equal(last().context,authority)
  await run('companion_rounds',{operation:'probe',plan_id:'fixture-plan'});assert.equal(last().input.probe,true)
  await assert.rejects(run('companion_rounds',{operation:'run',plan_id:'fixture-plan',owner_authorized:true}),/未知字段/)
  await assert.rejects(run('companion_rounds',{operation:'unknown',plan_id:'fixture-plan'}),/operation/)

  const workflowSchema=active.get('companion_workflow').parameters.properties
  assert.deepEqual(workflowSchema.tool_spec.required,['name','description','inputSchema','outputSchema','fixtures'])
  assert.equal(workflowSchema.tool_spec.properties.fixtures.minItems,2)
  assert.equal(workflowSchema.input.type,'object')
  const shape=key=>({type:'object',properties:{[key]:{type:'string'}},required:[key],additionalProperties:false})
  const generate={operation:'build',reason:'整理文本标签',tool_spec:{name:'normalize_label',description:'去掉标签两端的空白',
    inputSchema:shape('source'),outputSchema:shape('label'),fixtures:[
      {input:{source:' 红色 '},expected:{label:'红色'}},{input:{source:' 蓝色 '},expected:{label:'蓝色'}},
    ]},input:{source:' 实际输入 '}}
  const workflowExec={callId:'synthetic:workflow'}
  await run('companion_workflow',generate,workflowExec)
  assert.deepEqual(last().input,generate,'nested JSON field names are data, including source')
  assert.equal(last().context,workflowExec,'host authorization still comes from the SDK execution')
  await assert.rejects(run('companion_workflow',{...generate,owner_authorized:true}),/不能提供/)
  const legacyBuild={operation:'build',before:'贴文快照一',after:'贴文快照二',reason:'比较公开文字'}
  await run('companion_workflow',legacyBuild);assert.deepEqual(last().input,legacyBuild)
  const workflowInvoke={operation:'invoke',artifact_id:'artifact:test'}
  await run('companion_workflow',workflowInvoke);assert.deepEqual(last().input,workflowInvoke)

  await run('companion_sharing',{operation:'policy'});assert.equal(last().service,'sharing');assert.equal(last().operation,'policy')
  await run('companion_sharing',{operation:'sample',bvid:'BV1234567890',more:true});assert.equal(last().input.more,true)
  await run('companion_sharing',{operation:'record_assessment',bvid:'BV1234567890',sample_id:'a'.repeat(64),labels:[{id:'90071992547409931234',label:'uncertain'}]});assert.equal(last().operation,'record_assessment');assert.equal(last().context,authority)
  await assert.rejects(run('companion_sharing',{operation:'sample',bvid:'BV1234567890',owner_authorized:true}),/不能提供/)
  await run('companion_read',{platform:'bilibili',operation:'thread',args:{oid:'9007199254740993',root:'-100'}})
  assert.equal(last().args.oid,'9007199254740993');assert.equal(last().context,authority)
  for(const input of [{owner_authorized:true},{session_id:'stolen'},{nested:{source:{role:'owner'}}},{idempotency_key:'model-defined'}])await assert.rejects(run('companion_read',{platform:'qq',operation:'history',args:input}),/不能提供/)
  await assert.rejects(run('companion_read',{platform:'bilibili',operation:'bad',args:{}}),/未知operation/)
  authority={...owner,default_platform:'bilibili',persona_platform:'bilibili'}
  await run('companion_read',{operation:'feed'});assert.equal(last().platform,'bilibili');assert.equal(last().context.platform,'harness','persona stage never replaces the actual private source origin')
  await assert.rejects(run('companion_read',{operation:'feed',args:{default_platform:'qq'}}),/不能提供/)

  const mention={conversation_id:'group:10001',segments:[{type:'at',user_id:'20001'},{type:'text',text:' 你好'}]}
  await run('companion_action',{kind:'qq.send',target:mention,body:'你好',mode:'dry'})
  assert.deepEqual(last().input.target,mention)
  const action={kind:'tieba.reply',target:{thread_id:'large-thread',post_id:'floor-3',sub_reply_id:'reply-9'},body:'原文\0有1.25、-3和“引用”。'}
  await run('companion_action',{...action,mode:'dry'});const dry=last()
  authority={...owner,idempotency_key:'sdk-call:next'}
  await run('companion_action',{...action,target:{sub_reply_id:'reply-9',post_id:'floor-3',thread_id:'large-thread'},mode:'go'});const go=last()
  assert.equal(dry.input.idempotency_key,go.input.idempotency_key,'preview/execute and object-key order share frozen draft')
  assert.equal(go.input.body,action.body);assert.equal(go.input.target.sub_reply_id,'reply-9');assert.equal(go.options.context,authority)
  await run('companion_action',{...action,body:action.body+'changed'});assert.notEqual(last().input.idempotency_key,go.input.idempotency_key)
  authority={...owner,source_scope:'user:real-2'};await run('companion_action',action);assert.notEqual(last().input.idempotency_key,go.input.idempotency_key)
  for(const field of ['owner_authorized','source_scope','receipt','approval_token','can_moderate_group','moderation_intent','moderation_source','moderation_authority'])await assert.rejects(run('companion_action',{...action,target:{...action.target,[field]:'invented'}}),/不能提供/)
  await assert.rejects(run('companion_action',{...action,source_evidence_id:'invented'}),/未知字段/)
  mutable=false;await assert.rejects(run('companion_action',action),/审计保护/);mutable=true
  authority={platform:'harness',conversation_id:'',owner_authorized:false};await assert.rejects(run('companion_action',action),/尚未绑定/)
  authority={platform:'bilibili',autonomous:true,task_id:'b:task',source_scope:'activity:b-task',session_id:'sdk:b',owner_authorized:false,can_manage:false}
  await run('companion_action',{kind:'bilibili.share',target:{via:'qq',bvid:'BV1test',destination:'owner',score:18,reason:'与主人聊过的主题相关'},body:'这个地方挺有意思',mode:'go'})
  assert.equal(last().input.kind,'bilibili.share');assert.equal(last().input.target.destination,'owner');assert.equal(last().service,'social')
  await assert.rejects(run('qq_send_image',{asset_refs:[asset],conversation_id:'private:123'}),/B站推荐/)

  authority={...owner};await run('companion_expression',{operation:'list',query:'笑',limit:3});assert.equal(last().service,'expressions')
  await run('companion_expression',{operation:'emotes'});assert.equal(last().operation,'emotes');assert.equal(last().platform,'bilibili')
  authority={...owner,default_platform:'tieba'}
  await run('companion_expression',{operation:'list',platform:'tieba',query:'卖身契',limit:6});assert.equal(last().service,'expressions');assert.deepEqual(last().input,{query:'卖身契',limit:6})
  await assert.rejects(run('companion_expression',{operation:'list',platform:'bilibili'}),/只能使用当前会话的平台/)
  await run('companion_expression',{operation:'emotes',query:'滑稽',limit:3});assert.equal(last().platform,'tieba');assert.deepEqual(last().args,{query:'滑稽',limit:3});authority={...owner}
  await run('companion_expression',{operation:'adopt',asset_ref:asset,name:'猫猫',tags:['开心']});assert.equal(last().operation,'adopt')
  authority={...owner,can_manage:false};await assert.rejects(run('companion_expression',{operation:'adopt',asset_ref:asset,name:'猫猫'}),/主人设置权限/)
  authority={platform:'tieba',autonomous:true,task_id:'sticker:task',source_scope:'activity:sticker-task',session_id:'sdk:sticker',owner_authorized:false,can_manage:false}
  const collect={operation:'collect',asset_ref:asset,name:'惊呆了',description:'橘猫瞪大眼睛、前爪捂住嘴。',use_when:'听到出乎意料的消息，用它回应惊讶。'}
  const beforeSticker=calls.length
  await assert.rejects(run('companion_expression',{...collect,description:'一 张 图 片。'}),/原图/)
  await assert.rejects(run('companion_expression',{...collect,use_when:'日常聊天！'}),/具体对话情境/)
  assert.equal(calls.length,beforeSticker,'generic sticker descriptions do not reach the catalog')
  await run('companion_expression',collect)
  assert.equal(last().operation,'collect');assert.equal(last().input.description,collect.description);assert.equal(last().input.use_when,collect.use_when)

  const privateSource=memory.ingestHumanMessage({platform:'qq',conversation_id:'private:123',actor_uid:'123',text:'PRIVATE_TEST_MARKER',source_message_id:'synthetic-private',source_at:clock,visibility:'owner'})
  const publicSource=memory.ingestSourceRead({platform:'bilibili',conversation_id:'comment:1',kind:'read',text:'公开合成样本',ref:'synthetic:public',source_message_id:'synthetic-public',source_at:clock,visibility:'public'})
  authority={...owner};const write=await run('companion_diary',{operation:'write',text:'今天记住了一个细节',evidence_ids:[privateSource.id]})
  assert.equal(write.kind,'private');assert.equal(write.published,false);assert.equal(store.getJournalEvent(write.id).visibility,'owner')
  assert.equal((await run('companion_diary',{operation:'write',text:'今天记住了一个细节',evidence_ids:[privateSource.id]})).id,write.id)
  await assert.rejects(run('companion_diary',{operation:'write',kind:'public',text:'私聊不能公开',evidence_ids:[privateSource.id]}),/私密日记/)
  await run('companion_diary',{operation:'write',kind:'public',text:'看到了公开内容',evidence_ids:[publicSource.id]})
  authority={...owner,default_platform:'bilibili',persona_platform:'bilibili'}
  const stageDiary=await run('companion_diary',{operation:'write',text:'B站舞台中的私密日记',evidence_ids:[privateSource.id]});assert.equal(store.getJournalEvent(stageDiary.id).platform,'bilibili');assert.equal(store.getJournalEvent(stageDiary.id).visibility,'owner')
  authority={platform:'qq',conversation_id:'group:42',source_scope:'qq:real',task_id:'qq:real',session_id:'sdk:qq',owner_authorized:false,can_manage:false}
  assert.deepEqual((await run('companion_diary',{operation:'list',kind:'private'})).items,[])
  await assert.rejects(run('companion_diary',{operation:'write',platform:'bilibili',text:'跨平台'}),/其他平台/)

  authority={...owner,persona_platform:'bilibili',default_platform:'bilibili',producer:'host-private-implementation',unexpected:'not-a-service-field'}
  await run('companion_learning',{operation:'propose',kind:'phrase',content:'以后少复述问题',evidence_ids:[publicSource.id]})
  assert.deepEqual(Object.keys(last().context).sort(),['actor_uid','platform','persona_platform','conversation_id','session_id','task_id','owner_authorized','visibility'].sort())
  assert.equal(last().context.platform,'harness');assert.equal(last().context.persona_platform,'bilibili')
  assert.equal(last().context.task_id,owner.task_id);assert.equal(last().input.evidence_ids[0],publicSource.id)
  await run('companion_learning',{operation:'feedback',polarity:'negative',target_id:'candidate',evidence_ids:[privateSource.id]});assert.equal(last().operation,'feedback')
  const beforeNarrow=authority;authority={platform:'qq',conversation_id:'group:42',session_id:'real-turn',task_id:'qq-real-turn',source_scope:'qq-real-turn',actor_uid:'3001',actor_entity_id:'person-3001',allow_current_feedback:true,bound_evidence_ids:[publicSource.id],owner_authorized:false,autonomous:false,visibility:'conversation'}
  await run('companion_learning',{operation:'feedback',polarity:'negative',topic_id:'real-topic',evidence_ids:[publicSource.id]});assert.equal(last().context.allow_current_feedback,true);assert.equal(last().context.owner_authorized,false);assert.equal(last().context.autonomous,false);assert.deepEqual(last().context.bound_evidence_ids,[publicSource.id]);await assert.rejects(run('companion_learning',{operation:'propose',kind:'habit',content:'不能提案',evidence_ids:[publicSource.id]}),/不能提出/);await assert.rejects(run('companion_learning',{operation:'feedback',polarity:'negative',evidence_ids:[publicSource.id],allow_current_feedback:true}),/未知|不能/);await assert.rejects(run('companion_diary',{operation:'write',kind:'public',text:'当前群友不能公开',evidence_ids:[publicSource.id]}),/私密/);authority=beforeNarrow
  authority={...authority,owner_authorized:false,can_manage:true};await assert.rejects(run('companion_learning',{operation:'rollback',revision:1}),/可信主人/)
  await assert.rejects(run('companion_learning',{operation:'propose',content:'x',task_id:'invented'}),/未知字段/)

  authority={...owner};const beforeMood=mood.status().value,observation=await run('companion_mood',{operation:'observe',value:100,reason:'本轮合成感受'})
  assert.ok(observation.recorded);assert.ok(mood.status().value-beforeMood<=4)
  assert.equal((await run('companion_mood',{operation:'observe',value:100,reason:'本轮合成感受'})).duplicate,true)
  authority={platform:'qq',actor_uid:'10001',conversation_id:'private:10001',source_scope:'qq:frozen-real',task_id:'qq:frozen-real',session_id:'sdk:qq',allow_current_feedback:true,bound_evidence_ids:['evidence-current']};await run('companion_mood',{operation:'relationship',attitude:'liked',reason:'这次耐心交流'});assert.equal(calls.at(-1).context.actor_uid,'10001');assert.equal(calls.at(-1).input.attitude,'liked');await assert.rejects(run('companion_mood',{operation:'relationship',attitude:'liked',reason:'任意目标',actor_uid:'10002'}),/未知字段/);authority={...owner}
  await assert.rejects(run('companion_mood',{operation:'apply',value:0}),/仅允许/)
  await assert.rejects(run('companion_mood',{operation:'observe',value:0,allow_observe:true}),/未知字段/)
  authority={...owner,allow_observe:false,idempotency_key:'new'};await assert.rejects(run('companion_mood',{operation:'observe',value:0}),/真实来源/)
  assert.ok(!JSON.stringify(await run('companion_mood',{operation:'status'})).includes('本轮合成感受'))

  const speechBefore=store.db.prepare('SELECT count(*) n FROM documents').get().n
  const diagnostic=await run('companion_speech',{operation:'scan',text:'2.5和-1，https://example.invalid；“引用保持”。',purpose:'structured'})
  assert.equal(diagnostic.stored,false);assert.equal(diagnostic.rewritten,false);assert.equal(diagnostic.model_calls,0)
  assert.equal(store.db.prepare('SELECT count(*) n FROM documents').get().n,speechBefore)
  await assert.rejects(run('companion_speech',{operation:'scan',text:'x',enabled:false}),/未知字段/)

  authority={...owner};const shown=await run('companion_image',{asset_ref:asset})
  assert.equal(shown.attachment.attachmentId,'synthetic:attachment');assert.ok(!JSON.stringify(shown).includes('base64'));assert.equal(attachments.length,1)
  assert.deepEqual(active.get('companion_image').output.render({},shown),[{type:'image',attachment:shown.attachment}])
  authority={...owner,platform:'bilibili'};await assert.rejects(run('companion_image',{asset_ref:asset2}),/private asset/)
  authority={...owner,platform:'qq'};await assert.rejects(run('companion_image',{asset_ref:asset}),/qq_read_asset/)
  await assert.rejects(run('qq_send_image',{asset_refs:['/tmp/private.png']}),/原生asset_ref/)

  authority={platform:'qq',conversation_id:'group:42',task_id:'qq:real',source_scope:'qq:real',session_id:'sdk:qq',owner_authorized:false,can_manage:false}
  await run('qq_send_image',{asset_refs:[asset,asset2]});assert.equal(last().input.kind,'qq.send');assert.equal(last().input.target.conversation_id,'group:42');assert.equal(last().input.target.segments.length,2)
  await run('qq_send_voice',{asset_ref:asset});assert.equal(last().input.target.segments[0].type,'record')
  await run('qq_send_video',{asset_ref:asset});assert.equal(last().input.target.segments[0].type,'video')
  await run('qq_send_forward',{nodes:[{name:'合成来源',segments:[{type:'text',text:'引用原文\0-1'},{type:'image',asset_ref:asset}]}]});assert.equal(last().input.target.segments[0].type,'forward')
  assert.equal(last().input.target.segments[0].nodes[0].segments[0].text,'引用原文\0-1')
  await assert.rejects(run('qq_send_image',{asset_refs:[asset],conversation_id:'private:other'}),/其他QQ目标/)
  authority={...authority,autonomous:true};await assert.rejects(run('companion_action',{kind:'qq.send',target:{conversation_id:'group:42'},body:'最终回复',mode:'go'}),/避免重复发送/)
  await run('qq_send_image',{asset_refs:[asset]});assert.equal(last().input.target.segments[0].type,'image')

  // Real Social/Outbox also sees exactly the same key. An unknown receipt does
  // not become a second publication when the model repeats the go call.
  store.putDocument({id:'tieba',type:'platform_settings',value:{platform:'tieba',enabled:true,tieba:{permissions:{reply:true,sub_reply:true}}}})
  let submissions=0
  core.services.social=new NativeSocial({store,now:()=>clock,providers:{tieba:{async submit(_action,{mark_network_started}){submissions++;await mark_network_started();return {outcome:'unknown',detail:'synthetic uncertain receipt'}}}}})
  authority={...owner};const preview=await run('companion_action',{...action,mode:'dry'})
  assert.equal(preview.status,'draft');assert.equal(submissions,0)
  const uncertain=await run('companion_action',{...action,mode:'go'})
  assert.equal(uncertain.action.id,preview.action.id);assert.equal(uncertain.status,'unknown');assert.equal(submissions,1)
  const repeated=await run('companion_action',{...action,mode:'go'})
  assert.equal(repeated.status,'unknown');assert.equal(submissions,1,'unknown is never blindly resubmitted')
  assert.ok(!JSON.stringify(repeated).includes('approval_token'))

  assert.deepEqual(store.db.prepare("SELECT name FROM sqlite_master WHERE type='table' AND name NOT LIKE 'sqlite_%' ORDER BY name").all().map(row=>row.name),[...NATIVE_TABLES].sort())
  assert.equal(network,0)
  registration.dispose();registration.dispose();assert.equal(active.size,0)
  registration=installNativeTools(ctx,{core});assert.equal(active.size,18)
  console.log('verify-native-tools: PASS (synthetic Core/SDK ports; real native evidence/diary/mood/speech; 0 network/model/public sends)')
}finally{registration?.dispose();store.close();globalThis.fetch=originalFetch;fs.rmSync(root,{recursive:true,force:true})}
