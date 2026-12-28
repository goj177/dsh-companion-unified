import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { Readable } from 'node:stream'
import { createCanvas } from '@napi-rs/canvas'
import { NativeStore } from '../native/store.mjs'
import { NativeProfileService } from '../native/profile-service.mjs'
import { NativeAssets } from '../native/assets.mjs'
import { NativeExpressionLibrary } from '../native/expression-library.mjs'
import { createNativeAdminApi,NATIVE_ADMIN_BASE,nativeAdminRequestAllowed } from '../native/admin-api.mjs'
import {HORMONE_DEFAULTS} from '../native/hormone.mjs'
import {LEARNING_LOOP_DEFAULTS} from '../native/learning-loop.mjs'
import {nativeLearningItems} from './fixtures/native-admin-snapshot.mjs'

const root=fs.mkdtempSync(path.join(fs.realpathSync(os.tmpdir()),'companion-admin-api-'));let store,readonly
const request=async(api,pathname,{method='GET',body,headers={},remote='127.0.0.1'}={})=>{
  const req=Readable.from(body===undefined?[]:[Buffer.from(JSON.stringify(body))]);Object.assign(req,{method,url:NATIVE_ADMIN_BASE+pathname,
    headers:{host:'localhost:9876',origin:'http://localhost:9876',...(body===undefined?{}:{'content-type':'application/json'}),...headers},socket:{remoteAddress:remote}})
  const response={writeHead(status,headers){this.status=status;this.headers=headers},end(text){this.body=JSON.parse(text)}}
  await api.handle(req,response);return response
}
try{
  store=new NativeStore({file:path.join(root,'native.sqlite'),create:true})
  store.putDocument({id:'settings',type:'settings',value:{enabled:true,memory:{enabled:true,hit_limit:3}}})
  store.putDocument({id:'activity',type:'activity',value:{enabled:true,budget:{daily_wake_limit:18,daily_token_limit:300000}}})
  store.putDocument({id:'mood',type:'mood',value:{enabled:true,shared:true,state:{value:74,reason:'保留的原心情'}}})
  store.putDocument({id:'hormone',type:'hormone',value:structuredClone(HORMONE_DEFAULTS)})
  store.putDocument({id:'learning',type:'learning',value:{enabled:true,evidence_required:true,shared_interests:true,active_revision:0}})
  store.putDocument({id:'learning-loop',type:'learning_loop',value:structuredClone(LEARNING_LOOP_DEFAULTS)})
  const hormoneValues={stress:18,energy:78,reward:35,boredom:12},at=1793160000000
  store.putDocument({id:'hormone-state',type:'hormone_state',value:{version:1,updated_at:at,day:'2026-10-28',last_work_at:at,last_user_at:at,values:hormoneValues,debts:[],emit:{active:[],at:0},rounds:[],history:[]}})
  store.putDocument({id:'bilibili',type:'platform_settings',value:{platform:'bilibili',enabled:true,credential_ref:'secret-bili',bilibili:{permissions:{comment:true}}}})
  const profiles=new NativeProfileService({store})
  for(const platform of ['main','qq','bilibili','tieba'])profiles.save(platform,{expected_revision:0,reason:'虚构初始化',follow_main:false,main_profile_id:null,name:'欧鲸鲸',self_ref:'我',owner_address:'主人',body_md:platform==='bilibili'?'B站独立原稿':'其他平台稿',traits:{},voice:{samples:['虚构参考句']}},{owner_authorized:true})
  let calls=0,seenOptions,seenMaintenance
  const activity={enqueue:input=>{seenMaintenance=input;return {task:{id:'memory-manual',status:'queued'}}},status:()=>({tasks:[],blocks:[],budget:{wakes:1,tokens:200}}),runOneRound:(platform,options)=>{calls++;seenOptions=options;return {task:{id:'task-a',platform,status:'queued'},duplicate:calls>1}}}
  const api=createNativeAdminApi({store,activity,profiles,hormone:{status:()=>({enabled:true,mode:store.getDocument('hormone').value.mode,values:hormoneValues,sleep_debt:0,energy_ceiling:100,computed_at:at,updated_at:at,history:[]})}})
  store.putDocument({id:'qq',type:'platform_settings',value:{platform:'qq',enabled:true,qq:{}}});const manual=await request(api,'/documents/qq',{method:'POST',body:{expected_revision:1,patch:{qq:{relationships:{liked_uids:['10001']}}}}});assert.equal(manual.body.ok,false);assert.match(manual.body.error,/自主决定/);
  const source=await request(api,'/documents/qq',{method:'POST',body:{expected_revision:1,patch:{qq:{expression:{persona_source:'tieba'}}}}})
  assert.equal(source.status,200)
  const originalQQ=profiles.ownProfile('qq'),originalTieba=profiles.ownProfile('tieba')
  const follow=await request(api,'/profiles/qq/follow-main',{method:'POST',body:{expected_revision:originalQQ.revision,expected_qq_revision:source.body.document.revision,follow_main:true}})
  assert.equal(follow.status,200)
  assert.equal(follow.body.effective.effective_profile_id,'persona-main')
  assert.equal(follow.body.effective.source_platform,undefined)
  assert.deepEqual(follow.body.document,source.body.document)
  assert.equal(follow.body.profile.body_md,originalQQ.body_md)
  const stale=await request(api,'/profiles/qq/follow-main',{method:'POST',body:{expected_revision:follow.body.profile.revision,expected_qq_revision:source.body.document.revision-1,follow_main:false}})
  assert.equal(stale.status,409)
  assert.equal(profiles.resolve('qq').effective_profile_id,'persona-main')
  const unfollow=await request(api,'/profiles/qq/follow-main',{method:'POST',body:{expected_revision:follow.body.profile.revision,expected_qq_revision:follow.body.document.revision,follow_main:false}})
  assert.equal(unfollow.status,200)
  assert.equal(unfollow.body.effective.effective_profile_id,'persona-qq')
  assert.deepEqual(profiles.ownProfile('tieba'),originalTieba)
  assert.equal((await request(api,'/profiles/qq/follow-main',{method:'POST',remote:'192.0.2.5',body:{follow_main:true}})).status,403)
  const covered=await request(api,'/rounds',{method:'POST',body:{platform:'tieba',read_per_round:20,reply_per_round:10}});assert.equal(covered.status,200);assert.deepEqual(seenOptions,{trigger:'manual',read_per_round:20,reply_per_round:10});calls=0;
  const targeted=await request(api,'/rounds',{method:'POST',body:{platform:'tieba',bar:'群星'}});assert.equal(targeted.status,200);assert.deepEqual(seenOptions,{trigger:'manual',bar:'群星'});calls=0
  store.putDocument({id:'tieba',type:'platform_settings',value:{platform:'tieba',enabled:true,tieba:{bars:['群星','做饭'],permissions:{new_thread:true}}}})
  const saveTieba=(expected_revision,tieba)=>request(api,'/documents/tieba',{method:'POST',body:{expected_revision,patch:{tieba}}})
  const oldTieba=await saveTieba(1,{keywords:['菜谱']})
  assert.equal(oldTieba.status,200);assert.equal(oldTieba.body.document.value.tieba.proactive_post_bars,undefined)
  const selection=await saveTieba(2,{proactive_post_bars:[encodeURIComponent('群星'),'做饭']})
  assert.equal(selection.status,200);assert.deepEqual(selection.body.document.value.tieba.proactive_post_bars,[encodeURIComponent('群星'),'做饭'])
  const unknownBar=await saveTieba(3,{proactive_post_bars:['别的吧']})
  assert.equal(unknownBar.status,400);assert.match(unknownBar.body.error,/只能从常逛的吧中选择/)
  assert.equal((await saveTieba(3,{proactive_post_bars:'群星'})).status,400)
  const removedBar=await saveTieba(3,{bars:['做饭']})
  assert.equal(removedBar.status,200);assert.deepEqual(removedBar.body.document.value.tieba.proactive_post_bars,['做饭'])
  assert.equal(removedBar.body.document.value.tieba.permissions.new_thread,true)
  const addedBar=await saveTieba(4,{bars:['做饭','群星']})
  assert.equal(addedBar.status,200);assert.deepEqual(addedBar.body.document.value.tieba.proactive_post_bars,['做饭'])
  const memoryRound=await request(api,'/memory/consolidate',{method:'POST',body:{query:'虚构主题'}});assert.equal(memoryRound.status,200);assert.equal(seenMaintenance.trigger,'manual');assert.equal(seenMaintenance.kind,'maintenance')
  const snapshot=await request(api,'/snapshot')
  assert.equal(snapshot.status,200);assert.equal(snapshot.body.ok,true)
  assert.equal(snapshot.body.profiles.bilibili.effective.follow_main,false)
  assert.equal(snapshot.body.profiles.bilibili.effective.body_md,'B站独立原稿')
  assert.equal(snapshot.body.documents.bilibili.value.credential_ref,undefined)
  assert.equal(snapshot.body.overview.budget.tokens,200)
  assert.equal(snapshot.body.overview.hormone.values.energy,78)
  assert.equal(snapshot.body.documents.hormone.value.mode,'active')
  assert.equal(snapshot.body.documents['hormone-state'],undefined,'computed state is not exposed as an editable document')
  assert.equal(Object.hasOwn(snapshot.body,'workflow_control'),false)
  const summaryTask={id:'compact-task',status:'completed',updated_at:at,reason:'本轮来信均已提交回复或明确跳过，停止追加模型确认'}
  const summaryStatus={tasks:[summaryTask],blocks:[],budget:{wakes:1,tokens:200},total_tasks:12}
  const summaryApi=createNativeAdminApi({store,profiles,activity:{status:()=>summaryStatus}})
  let statusReads=0
  const isolated=createNativeAdminApi({store,profiles,platforms:{tieba:{status(){statusReads++;throw Error('offline')}}},
    activity:{status(){statusReads++;return summaryStatus}},workflow_tools(){statusReads++;return []}})
  const shell=await request(isolated,'/snapshot?compact=1&view=shell')
  assert.equal(shell.status,200);assert.equal(shell.body.deferred,true);assert.equal(statusReads,0)
  assert.equal((await request(isolated,'/profiles')).body.profiles.main.own.revision,shell.body.profiles.main.own.revision)
  assert.equal((await request(isolated,'/panel-part?name=workflow')).status,200);assert.equal(statusReads,1)
  const localSummary={budget:{known_tokens:25,autonomous_wakes:2},concurrency:{platforms:{}}}
  let fullActivity=0,slowReads=0,overviewReads=0,finishStatus
  const fastHome=createNativeAdminApi({store,profiles,activity:{overview(){overviewReads++;return localSummary},status(){fullActivity++;return summaryStatus}},
    platforms:{qq:{status:()=>({status:'connected',authenticated:true,account:{uid:'private-detail',name:'测试账号'}})},tieba:{status(){slowReads++;return new Promise(resolve=>{finishStatus=resolve})}}}})
  const homes=await Promise.all([request(fastHome,'/snapshot?compact=1&view=home'),request(fastHome,'/panel-part?name=overview')])
  assert.equal(homes[0].status,200);assert.equal(homes[0].body.home_summary.platforms.tieba.status,'pending')
  assert.deepEqual(homes[0].body.home_summary.budget,localSummary.budget)
  assert.deepEqual(homes[1].body.overview.platforms.qq,{status:'connected'})
  assert.deepEqual(homes[0].body.overview.platforms.qq,{status:'connected',authenticated:true,account:{name:'测试账号'}})
  assert.ok(!Object.hasOwn(homes[0].body.overview.platforms,'tieba'),'未返回的账号状态交由平台页继续读取')
  assert.ok(!JSON.stringify(homes).includes('private-detail'))
  assert.equal(fullActivity,0);assert.equal(slowReads,1);assert.equal(overviewReads,2)
  assert.ok(!Object.hasOwn(homes[0].body.home_summary,'tasks'))
  const details=request(fastHome,'/panel-part?name=tieba')
  await new Promise(resolve=>setImmediate(resolve))
  assert.equal(slowReads,1,'打开平台复用首页仍在读取的账号状态')
  finishStatus({status:'ready',account:{name:'已绑定'}})
  assert.equal((await details).body.state.account.name,'已绑定')
  const nextDetails=request(fastHome,'/panel-part?name=tieba')
  await new Promise(resolve=>setImmediate(resolve))
  assert.equal(slowReads,2,'再次进入平台重新读取账号状态')
  finishStatus({status:'paused'})
  assert.equal((await nextDetails).body.state.status,'paused')
  const compact=await request(summaryApi,'/snapshot?compact=1')
  assert.equal(compact.status,200)
  assert.equal(compact.body.activity_details,false)
  assert.equal(compact.body.updates.installation,null)
  assert.equal(compact.body.capabilities.update_install,false)
  assert.deepEqual(compact.body.overview.budget,snapshot.body.overview.budget)
  assert.deepEqual(compact.body.profiles,snapshot.body.profiles)
  assert.deepEqual(compact.body.activity,{...summaryStatus,tasks:[{...summaryTask,reason:''}]})
  assert.deepEqual((await request(summaryApi,'/activity?compact=1')).body,
    {ok:true,activity_details:false,...compact.body.activity})
  assert.equal(Object.hasOwn((await request(summaryApi,'/activity')).body,'activity_details'),false)
  assert.equal((await request(api,'/workflow-controls',{method:'POST',body:{expected_revision:0,key:'enabled',enabled:true}})).status,503)
  const initialWorkflow={revision:0,enabled:false,active:false,editable:true,compare_available:false,
    channels:Object.fromEntries(['qq','bilibili','tieba','activity'].map(key=>[key,{enabled:false,active:false,since:null}]))}
  let workflow=structuredClone(initialWorkflow),workflowReads=0,workflowUpdates=0,workflowDenied=false
  const workflowOptions={
    workflow_control_status:()=>{workflowReads++;return workflow},
    configure_workflow_control:({expected_revision,key,enabled})=>{
      workflowUpdates++
      if(expected_revision!==workflow.revision)throw new Error('工作流设置版本冲突，请刷新后再改')
      workflow=structuredClone(workflow)
      workflow.revision++
      if(key==='enabled')workflow.enabled=enabled
      else if(key==='origin_reminder')workflow.origin_reminder={configured:false,active:false,source:'unset'}
      else workflow.channels[key]={enabled,active:false,since:enabled?at:null}
      return workflow
    },
  }
  const workflowApi=createNativeAdminApi({store,...workflowOptions,connection:{requestRejection:()=>workflowDenied}})
  const editWorkflow=(body,options)=>request(workflowApi,'/workflow-controls',{method:'POST',body,...options})
  const desiredWorkflow={expected_revision:0,key:'qq',enabled:true}
  for(const options of [{remote:'192.0.2.1'},{headers:{origin:'https://foreign.invalid'}},{headers:{host:'foreign.invalid'}},{headers:{'sec-fetch-site':'cross-site'}}]){
    assert.equal((await editWorkflow(desiredWorkflow,options)).status,403)
    assert.equal((await request(workflowApi,'/snapshot',options)).status,403)
  }
  workflowDenied=true
  assert.equal((await editWorkflow(desiredWorkflow)).status,403)
  assert.equal((await request(workflowApi,'/snapshot')).status,403)
  workflowDenied=false
  assert.equal(workflowReads,0)
  assert.deepEqual((await request(workflowApi,'/snapshot')).body.workflow_control,initialWorkflow)
  for(const patch of [{expected_revision:'0'},{expected_revision:-1},{expected_revision:undefined},{key:'harness'},
    {key:'__proto__'},{key:undefined},{enabled:'true'},{enabled:1},{enabled:undefined},{owner_authorized:true}]){
    assert.equal((await editWorkflow({...desiredWorkflow,...patch})).status,400)
  }
  assert.equal((await request(workflowApi,'/workflow-controls?key=enabled',{method:'POST',body:desiredWorkflow})).status,400)
  assert.equal((await request(workflowApi,'/workflow-controls')).status,405)
  assert.equal(workflowUpdates,0)
  const workflowSaved=await editWorkflow(desiredWorkflow,{headers:{origin:'dsh-app://app'}})
  assert.equal(workflowSaved.status,200)
  assert.deepEqual(workflowSaved.body,{ok:true,workflow_control:{...initialWorkflow,revision:1,channels:{...initialWorkflow.channels,qq:{enabled:true,active:false,since:at}}}})
  const staleWorkflow=await editWorkflow({...desiredWorkflow,enabled:false})
  assert.equal(staleWorkflow.status,409);assert.equal(staleWorkflow.body.conflict,true)
  assert.deepEqual((await request(workflowApi,'/snapshot')).body.workflow_control,workflowSaved.body.workflow_control)
  const clearReminder={expected_revision:1,key:'origin_reminder',enabled:false}
  assert.equal((await editWorkflow({...clearReminder,enabled:true})).status,400)
  assert.equal((await editWorkflow({...clearReminder,session_id:'from-browser-body'})).status,400)
  assert.equal((await editWorkflow(clearReminder,{headers:{origin:'https://foreign.invalid'}})).status,403)
  const reminderCleared=await editWorkflow(clearReminder,{headers:{origin:'dsh-app://app'}})
  assert.equal(reminderCleared.status,200)
  assert.deepEqual(reminderCleared.body.workflow_control.origin_reminder,{configured:false,active:false,source:'unset'})
  assert.equal(reminderCleared.body.workflow_control.revision,2)

  assert.equal(snapshot.body.capabilities.workflow_trace,false)
  assert.equal((await request(api,'/workflow-trace')).status,503)

  const traceCursor='event:'+'a'.repeat(64),traceNext='event:'+'b'.repeat(64),traceQueries=[]
  const workflowTrace=async query=>{
    traceQueries.push(query)
    return {items:[{id:traceCursor,platform:'qq',decisions:[]}],next_cursor:traceNext,internal:'不应暴露的服务字段'}
  }
  const traceApi=createNativeAdminApi({store,workflow_trace:workflowTrace,connection:{requestRejection:()=>workflowDenied}})
  assert.equal((await request(traceApi,'/snapshot')).body.capabilities.workflow_trace,true)
  for(const options of [{remote:'192.0.2.1'},{headers:{origin:'https://foreign.invalid'}},{headers:{host:'foreign.invalid'}},{headers:{'sec-fetch-site':'cross-site'}}]){
    assert.equal((await request(traceApi,'/workflow-trace',options)).status,403)
  }
  workflowDenied=true
  assert.equal((await request(traceApi,'/workflow-trace')).status,403)
  workflowDenied=false
  for(const query of ['platform=','platform=QQ','platform=activity','platform=qq%0a','limit=','limit=0','limit=51','limit=1.5','limit=1e1',
    'limit=0x10','limit=%201','limit=1%0a','cursor=','cursor=event:bad','cursor=event:'+'A'.repeat(64),'cursor='+traceCursor+'%0a',
    'owner_scope=owner','session_id=session','limit=10&limit=20','platform=qq&platform=tieba']){
    assert.equal((await request(traceApi,'/workflow-trace?'+query)).status,400,query)
  }
  assert.equal((await request(traceApi,'/workflow-trace',{method:'POST',body:{}})).status,405)
  assert.deepEqual(traceQueries,[],'denied or malformed trace requests do not read the service')
  const traceStart=await request(traceApi,'/workflow-trace',{headers:{origin:'dsh-app://app'}})
  assert.equal(traceStart.status,200)
  assert.deepEqual(traceStart.body,{ok:true,items:[{id:traceCursor,platform:'qq',decisions:[]}],next_cursor:traceNext})
  assert.deepEqual(traceQueries,[{platform:undefined,limit:20,cursor:undefined}])
  for(const platform of ['qq','tieba','bilibili','harness']){
    const limit=platform==='qq'?1:50
    const page=await request(traceApi,'/workflow-trace?'+new URLSearchParams({platform,limit,cursor:traceCursor}))
    assert.equal(page.status,200)
    assert.deepEqual(traceQueries.at(-1),{platform,limit,cursor:traceCursor})
  }
  const moduleById=(response,id)=>response.body.modules.find(row=>row.id===id)
  assert.equal(moduleById(snapshot,'core').status,'enabled')
  assert.equal(moduleById(snapshot,'memory').section,'memory/settings')
  assert.equal(moduleById(snapshot,'diary').section,'memory/diary')
  assert.equal(moduleById(snapshot,'bilibili').status,'enabled')
  const modulesApi=createNativeAdminApi({store,workflow_module_status:()=> 'enabled'})
  const moduleChangesBefore=store.db.prepare('SELECT total_changes() n').get().n
  assert.equal((await request(modulesApi,'/snapshot',{remote:'192.0.2.5'})).status,403)
  const moduleSnapshots=await Promise.all([request(modulesApi,'/snapshot'),request(modulesApi,'/snapshot')])
  const moderation=moduleById(moduleSnapshots[0],'tieba_moderation')
  assert.equal(moderation.kind,'managed')
  assert.equal(moderation.status,'not_installed')
  assert.equal(moderation.parent_id,'tieba')
  assert.equal(moderation.section,'platforms/tieba/moderation')
  assert.equal(moderation.release_url,undefined)
  assert.deepEqual(moduleById(moduleSnapshots[1],'tieba_moderation'),moderation)
  assert.equal(moduleById(moduleSnapshots[0],'workflow').status,'enabled')
  assert.equal(store.db.prepare('SELECT total_changes() n').get().n,moduleChangesBefore,'module inventory must remain read-only')
  const hormoneStateBefore=store.getDocument('hormone-state'),moodBefore=store.getDocument('mood')
  const hormoneSaved=await request(api,'/documents/hormone',{method:'POST',body:{expected_revision:1,patch:{mode:'observe',policy:{energy_low:15}}}})
  assert.equal(hormoneSaved.status,200);assert.equal(store.getDocument('hormone').value.policy.energy_low,15)
  assert.equal(store.getDocument('hormone').value.policy.daily_token_budget,HORMONE_DEFAULTS.policy.daily_token_budget)
  assert.deepEqual(store.getDocument('hormone-state'),hormoneStateBefore,'changing policy cannot change the current state')
  assert.deepEqual(store.getDocument('mood'),moodBefore,'hormone settings preserve the independent mood record')
  assert.equal((await request(api,'/documents/hormone',{method:'POST',body:{expected_revision:1,patch:{enabled:false}}})).status,409)
  for(const patch of [{state:{values:{energy:100}}},{values:{energy:100}},{history:[]},{policy:{state:{energy:100}}},{policy:{debt_max:81}},{policy:{daily_token_budget:0}},{policy:{reward_stress_decay:1}},{mode:'unknown'}]){
    assert.equal((await request(api,'/documents/hormone',{method:'POST',body:{expected_revision:2,patch}})).status,400)
  }
  assert.equal((await request(api,'/documents/hormone-state',{method:'POST',body:{expected_revision:1,patch:{values:{energy:100}}}})).status,404)
  let learnedRequests=[],consolidations=0,noSources=false
  const learnedItem=structuredClone(nativeLearningItems[0]),learningApi=createNativeAdminApi({store,activity,profiles,learning_loop:{
    list(input,context){learnedRequests.push({kind:'list',input,context});return {items:[learnedItem]}},
    status(context){learnedRequests.push({kind:'status',context});return {enabled:true,revision:3,pending_sources:2,counts:{trial:0,active:1,paused:0,retired:0}}},
    manage(input,context){learnedRequests.push({kind:'manage',input,context});if(input.expected_revision!==learnedItem.revision)throw Error('版本冲突');return {ok:true,item:learnedItem}},
  },consolidate_learning(){consolidations++;return noSources?{queued:false,status:'no_new_sources'}:{queued:true,task:{id:'learning-review-fixture',kind:'activity.maintenance',status:'queued'}}}})
  const learned=await request(learningApi,'/learning/items?query='+encodeURIComponent('反差')+'&status=active&limit=20')
  assert.equal(learned.status,200);assert.equal(learned.body.items[0].value.status,'active');assert.equal(learned.body.summary.pending_sources,2)
  assert.equal(learnedRequests[0].context.owner_authorized,true);assert.equal(learnedRequests[0].context.include_secret,false);assert.deepEqual(learnedRequests[0].input,{query:'反差',status:'active',limit:20});assert.equal(consolidations,0,'opening learned records never starts a model task')
  const learningStatus=await request(learningApi,'/learning/status');assert.equal(learningStatus.status,200);assert.equal(learningStatus.body.counts.active,1);assert.equal(learningStatus.body.items,undefined)
  for(const suffix of ['?status=verified','?limit=101','?evidence_ids=fabricated','?owner_authorized=true'])assert.equal((await request(learningApi,'/learning/items'+suffix)).status,400)
  assert.equal((await request(learningApi,'/learning/consolidate',{method:'POST',body:{evidence_ids:['fake-source']}})).status,400);assert.equal(consolidations,0)
  const review=await request(learningApi,'/learning/consolidate',{method:'POST',body:{}});assert.equal(review.status,200);assert.equal(review.body.task.id,'learning-review-fixture');assert.equal(review.body.queued,true)
  noSources=true;const nothingToReview=await request(learningApi,'/learning/consolidate',{method:'POST',body:{}});assert.equal(nothingToReview.body.status,'no_new_sources');assert.equal(nothingToReview.body.task,undefined)
  const paused=await request(learningApi,'/learning/manage',{method:'POST',body:{id:learnedItem.id,operation:'pause',expected_revision:7}});assert.equal(paused.status,200)
  assert.equal(learnedRequests.at(-1).context.owner_authorized,true);assert.equal(learnedRequests.at(-1).input.expected_revision,7)
  assert.equal((await request(learningApi,'/learning/manage',{method:'POST',body:{id:learnedItem.id,operation:'pause',expected_revision:2}})).status,409,'semantic version cannot stand in for current document CAS')
  for(const extra of [{used:999},{positive:100},{evidence_ids:['fake']},{visibility:'public'},{content:{label:'伪造'}}])assert.equal((await request(learningApi,'/learning/manage',{method:'POST',body:{id:learnedItem.id,operation:'pause',expected_revision:7,...extra}})).status,400)
  assert.equal((await request(learningApi,'/learning/manage',{method:'POST',body:{id:learnedItem.id,operation:'publish',expected_revision:7}})).status,400)
  assert.equal((await request(learningApi,'/learning/manage',{method:'POST',body:{id:learnedItem.id,operation:'rollback',expected_revision:7,version:1}})).status,200)
  assert.equal((await request(learningApi,'/documents/learning-loop-state',{method:'POST',body:{expected_revision:1,patch:{usages:[]}}})).status,404)
  assert.equal((await request(learningApi,'/documents/'+learnedItem.id,{method:'POST',body:{expected_revision:7,patch:{used:100}}})).status,404)
  assert.equal((await request(learningApi,'/documents/learning',{method:'POST',body:{expected_revision:1,patch:{active_revision:100}}})).status,400)
  assert.equal((await request(learningApi,'/documents/learning-loop',{method:'POST',body:{expected_revision:1,patch:{state:{offers:[]}}}})).status,400)
  const loopSaved=await request(learningApi,'/documents/learning-loop',{method:'POST',body:{expected_revision:1,patch:{policy:{review_interval_minutes:300,review_max_per_day:2}}}});assert.equal(loopSaved.status,200);assert.equal(store.getDocument('learning-loop').value.policy.review_interval_minutes,300)
  for(const patch of [{policy:{review_sources_per_batch:0}},{policy:{trial_uses_required:0}},{policy:{max_cards:1001}}])assert.equal((await request(learningApi,'/documents/learning-loop',{method:'POST',body:{expected_revision:2,patch}})).status,400)
  const brokenHormoneApi=createNativeAdminApi({store,activity,profiles,hormone:{status(){throw Error('PRIVATE_STATE_DETAIL')}}})
  const withBrokenHormone=await request(brokenHormoneApi,'/snapshot');assert.equal(withBrokenHormone.status,200);assert.equal(withBrokenHormone.body.overview.hormone.available,false);assert.equal(JSON.stringify(withBrokenHormone.body).includes('PRIVATE_STATE_DETAIL'),false)
  const slowPlatform=createNativeAdminApi({store,activity,profiles,platforms:{bilibili:{status:()=>new Promise(()=>{})},tieba:{status:()=>({status:'ready',authenticated:true})}}})
  const partial=await request(slowPlatform,'/snapshot');assert.equal(partial.status,200);assert.ok(partial.body.documents.settings);assert.equal(partial.body.overview.platforms.tieba.status,'ready');assert.equal(partial.body.overview.platforms.bilibili.status,'error')
  assert.equal(snapshot.body.capabilities.rounds.bilibili,true)
  for(const options of [{remote:'192.0.2.5'},{headers:{origin:'https://attacker.invalid'}},{headers:{host:'attacker.invalid'}},{headers:{'sec-fetch-site':'cross-site'}}]){
    assert.equal((await request(api,'/snapshot',options)).status,403);assert.equal((await request(api,'/activity',options)).status,403)
  }
  assert.equal(nativeAdminRequestAllowed({headers:{host:'127.0.0.1:9876',origin:'dsh-app://app'},socket:{remoteAddress:'127.0.0.1'}}),false)
  assert.equal(nativeAdminRequestAllowed({headers:{host:'127.0.0.1:9876',origin:'dsh-app://app'},socket:{remoteAddress:'127.0.0.1'}},{requestRejection:()=>false}),true)
  const assets=new NativeAssets({store}),expression_library=new NativeExpressionLibrary({store,assets})
  const galleryApi=createNativeAdminApi({store,expression_library})
  const imageInput=(color,visibility,manifest)=>{
    const canvas=createCanvas(32,32),ctx=canvas.getContext('2d')
    ctx.fillStyle='#fff'
    ctx.fillRect(0,0,32,32)
    if(color){ctx.fillStyle=color;ctx.fillRect(8,8,16,16)}
    return {bytes:canvas.toBuffer('image/png'),kind:'image',media_type:'image/png',visibility,manifest}
  }
  const publicPhoto=imageInput('#8250df','public',{platform:'bilibili',source_kind:'public_comment_image'})
  const image=assets.put({...publicPhoto,source_ref:'https://example.com/raw.jpg?token=hidden'})
  const privateImage=assets.put(imageInput('#0969da','conversation',{platform:'qq'}))
  assets.put(imageInput('#1a7f37','public',{platform:'bilibili',source_kind:'avatar'}))
  const stickerInput=imageInput('#cf222e','owner',{catalog_entries:[{collection:'tieba_images',display_name:'旧标签',enabled:false},{collection:'shared_stickers',display_name:'收藏梗图',enabled:true,learned_on:'tieba'}]})
  const sticker=assets.put(stickerInput)
  const chosenPhoto=imageInput('#9a6700','public',{platform:'bilibili',source_kind:'public_comment_image'})
  const collected=assets.put(chosenPhoto)
  assets.put({...chosenPhoto,kind:'sticker',manifest:{catalog_entries:[{collection:'shared_stickers',display_name:'收进表情包的评论图片',enabled:true,learned_on:'bilibili'}]}})
  const retired=assets.put(imageInput('#475569','owner',{catalog_entries:[{collection:'tieba_images',enabled:false}]}))
  const blank=assets.put(imageInput(null,'owner',{catalog_entries:[{collection:'shared_stickers',enabled:true}]}))
  await expression_library.screenExistingStickers()
  const beforeGallery=store.db.prepare('SELECT total_changes() AS count').get().count
  const page=await request(galleryApi,'/media/gallery?limit=1')
  assert.equal(page.status,200);assert.equal(page.body.items.length,1);assert.ok(page.body.next_cursor)
  const next=await request(galleryApi,'/media/gallery?limit=1&cursor='+encodeURIComponent(page.body.next_cursor))
  assert.equal(next.status,200);assert.equal(next.body.next_cursor,null);assert.equal(next.body.items.length,1)
  assert.deepEqual(new Set([...page.body.items,...next.body.items].map(row=>row.id)),new Set([sticker.id,collected.id]))
  const numberedFirst=await request(galleryApi,'/media/gallery?limit=1&page=1')
  assert.equal(numberedFirst.status,200)
  assert.deepEqual(numberedFirst.body,{...page.body,page:1,total_pages:2,total_count:2})
  const numberedSecond=await request(galleryApi,'/media/gallery?limit=1&page=2')
  assert.deepEqual(numberedSecond.body,{...next.body,page:2,total_pages:2,total_count:2})
  assert.deepEqual((await request(galleryApi,'/media/gallery?limit=1&page=99')).body,numberedSecond.body)
  const byKind=await request(galleryApi,'/media/gallery?kind=sticker')
  assert.deepEqual(byKind.body.items.find(item=>item.id===sticker.id),{id:sticker.id,kind:'sticker',name:'收藏梗图',platform:'tieba',created_at:sticker.created_at})
  assert.equal(byKind.body.items.find(item=>item.id===collected.id).kind,'sticker')
  const photos=await request(galleryApi,'/media/gallery?kind=image')
  assert.deepEqual(photos.body.items,[])
  assert.deepEqual((await request(galleryApi,'/media/gallery?kind=image&page=3')).body,{ok:true,items:[],page:1,total_pages:0,total_count:0,next_cursor:null})
  const preview=(id,options)=>request(galleryApi,'/media/gallery/preview?id='+encodeURIComponent(id),options)
  const collectedPreview=await preview(collected.id)
  assert.equal(collectedPreview.body.src,'data:image/png;base64,'+chosenPhoto.bytes.toString('base64'))
  assert.equal(collectedPreview.headers['cache-control'],'no-store')
  assert.equal((await preview(sticker.id)).status,200)
  for(const asset of [image,privateImage,retired,blank])assert.equal((await preview(asset.id)).status,404)
  assert.equal((await preview('not-an-asset')).status,400)
  assert.equal((await preview(image.id,{headers:{origin:'https://foreign.invalid'}})).status,403)
  assert.equal((await request(galleryApi,'/media/gallery',{remote:'192.0.2.1'})).status,403)
  for(const suffix of ['?kind=avatar','?cursor=invalid','?limit=31','?page=0','?page=1.5','?page=0x2','?page=9007199254740992','?page=1&cursor='+encodeURIComponent(page.body.next_cursor)])assert.equal((await request(galleryApi,'/media/gallery'+suffix)).status,400)
  assert.equal(store.db.prepare('SELECT total_changes() AS count').get().count,beforeGallery)
  let r=await request(api,'/documents/activity',{method:'POST',body:{expected_revision:1,patch:{budget:{daily_token_limit:280000}}}})
  assert.equal(r.status,200);assert.equal(r.body.document.value.budget.daily_wake_limit,18)
  assert.equal(store.getDocument('activity').value.budget.daily_token_limit,280000)
  r=await request(api,'/documents/activity',{method:'POST',body:{expected_revision:1,patch:{enabled:false}}})
  assert.equal(r.status,409);assert.equal(store.getDocument('activity').value.enabled,true)
  r=await request(api,'/documents/bilibili',{method:'POST',body:{expected_revision:1,patch:{credential_ref:'changed'}}})
  assert.equal(r.status,400);assert.equal(store.getDocument('bilibili').value.credential_ref,'secret-bili')
  r=await request(api,'/documents/activity',{method:'POST',body:{expected_revision:2,patch:{unknown:'x'}}})
  assert.equal(r.status,400)
  r=await request(api,'/rounds',{method:'POST',body:{platform:'bilibili'}})
  assert.equal(r.status,200);assert.equal(r.body.task.status,'queued');assert.equal(seenOptions.trigger,'manual')
  r=await request(api,'/rounds',{method:'POST',body:{platform:'bilibili'}});assert.equal(r.body.duplicate,true)
  assert.equal((await request(api,'/rounds',{method:'POST',body:{platform:'qq'}})).status,400)
  assert.equal((await request(api,'/profiles/bilibili',{method:'POST',body:{expected_revision:1,reason:'修改独立稿',body_md:'独立新稿'}})).status,200)
  assert.equal(profiles.resolve('bilibili').follow_main,false);assert.equal(profiles.resolve('main').body_md,'其他平台稿')
  assert.equal((await request(api,'/profiles/bilibili',{method:'POST',body:{expected_revision:1,reason:'旧版本覆盖',follow_main:true,main_profile_id:'persona-main'}})).status,409)
  assert.equal((await request(api,'/memory/search?mode=pending')).status,200)
  assert.equal((await request(api,'/platforms/bilibili/login',{method:'POST',body:{operation:'start'}})).status,503)
  let imported,authority
  const loginApi=createNativeAdminApi({store,activity,profiles,platforms:{tieba:{login:async(value,context)=>{imported=value;authority=context;return {status:value.operation==='start'?'manual_required':'confirmed',account:{uid:'9007199254740993555',name:'真实账号'},credential_ref:'PRIVATE_REF_MUST_NOT_ESCAPE',cookie_header:value.cookie_header,verification_required:true}},resume:async(value,context)=>{assert.equal(value.official_check_completed,true);assert.equal(context.local_settings,true);assert.equal(context.owner_authorized,true);return {resumed:true,activity_unblocked:true,old_actions_replayed:false}}}}})
  const secret='BDUSS=PRIVATE_COOKIE_FOR_LOCAL_BINDING'
  const bound=await request(loginApi,'/platforms/tieba/credentials',{method:'POST',body:{cookie_header:secret}})
  assert.equal(bound.status,200);assert.equal(bound.body.status,'confirmed');assert.equal(bound.body.verification_required,true);assert.equal(bound.body.automatic_resume,false);assert.equal(imported.operation,'import_cookie');assert.equal(imported.cookie_header,secret);assert.equal(authority.local_settings,true);assert.equal(authority.owner_authorized,true);assert.equal(authority.platform,'harness');assert.equal(authority.conversation_id,'local-settings');assert.equal(JSON.stringify(bound.body).includes(secret),false);assert.equal(JSON.stringify(bound.body).includes('PRIVATE_REF'),false)
  assert.equal((await request(loginApi,'/platforms/tieba/credentials',{method:'POST',body:{cookie_header:secret,owner_authorized:true}})).status,400)
  assert.equal((await request(loginApi,'/platforms/tieba/credentials?cookie_header='+encodeURIComponent(secret),{method:'POST',body:{cookie_header:secret}})).status,400)
  assert.equal((await request(loginApi,'/platforms/tieba/credentials',{method:'POST',body:{cookie_header:secret},remote:'192.0.2.1'})).status,403)
  assert.equal((await request(loginApi,'/platforms/bilibili/credentials',{method:'POST',body:{cookie_header:secret}})).status,404)
  assert.equal((await request(loginApi,'/platforms/tieba/login',{method:'POST',body:{operation:'import_cookie',cookie_header:secret}})).status,400,'credentials are accepted only by the dedicated local route')
  assert.equal((await request(loginApi,'/platforms/tieba/resume',{method:'POST',body:{official_check_completed:false}})).status,400)
  const resume=await request(loginApi,'/platforms/tieba/resume',{method:'POST',body:{official_check_completed:true}});assert.equal(resume.status,200);assert.equal(resume.body.activity_unblocked,true);assert.equal(resume.body.old_actions_replayed,false)
  assert.equal((await request(api,'/people/detail?entity_id=fixture-person')).status,503)
  let peopleDetailCalls=0
  const peopleDetail=(input,context)=>{peopleDetailCalls++;assert.equal(context.owner_authorized,true);assert.equal(context.platform,'harness');assert.equal(context.include_secret,false);assert.equal(input.entity_id,'fixture-person');return{found:true,person:{id:input.entity_id,display_name:'虚构熟人'},impressions:[],recent_events:[],read_only:true,model_calls:0}}
  const safePersonSource=(input,context)=>{assert.equal(context.owner_authorized,true);assert.equal(input.entity_id,'fixture-person');return{found:true,entity_id:input.entity_id,id:input.id,kind:input.kind,text:'已打码的来源',redacted:true,read_only:true,model_calls:0}}
  let summaryRequests=0
  const summarizePeople=(input,context)=>{summaryRequests++;assert.equal(context.owner_authorized,true);assert.equal(input.entity_id,'fixture-person');return{ok:true,entity_id:input.entity_id,status:'queued',task_id:'synthetic-people-summary'}}
  const detailedApi=createNativeAdminApi({store,people_detail:peopleDetail,people_source:safePersonSource,people_summarize:summarizePeople})
  assert.equal((await request(detailedApi,'/snapshot')).body.capabilities.people_detail,true)
  const detail=await request(detailedApi,'/people/detail?entity_id=fixture-person&event_limit=3');assert.equal(detail.status,200);assert.equal(detail.body.found,true);assert.equal(detail.body.read_only,true)
  assert.equal((await request(detailedApi,'/people/detail?entity_id=fixture-person',{remote:'192.0.2.1'})).status,403)
  assert.equal((await request(detailedApi,'/people/detail?entity_id=fixture-person&owner_authorized=true')).status,400)
  assert.equal((await request(detailedApi,'/people/detail?entity_id=fixture-person&event_limit=100')).status,400)
  assert.equal((await request(detailedApi,'/people/detail?entity_id=fixture-person&event_limit=NaN')).status,400)
  assert.equal((await request(detailedApi,'/people/detail')).status,400)
  assert.equal(peopleDetailCalls,1,'invalid or foreign requests never reach owner detail callback')
  const sum=await request(detailedApi,'/people/summarize',{method:'POST',body:{entity_id:'fixture-person',force:false}});assert.equal(sum.body.status,'queued');assert.equal((await request(detailedApi,'/snapshot')).body.capabilities.people_summary,true)
  assert.equal((await request(detailedApi,'/people/summarize',{method:'POST',body:{entity_id:'fixture-person',force:'true'}})).status,400)
  assert.equal((await request(detailedApi,'/people/summarize',{method:'POST',body:{entity_id:'fixture-person',impression:'不能手填'}})).status,400)
  assert.equal((await request(detailedApi,'/people/summarize',{method:'POST',body:{entity_id:'fixture-person'},remote:'192.0.2.1'})).status,403)
  const summaryDisabled=createNativeAdminApi({store,people_summarize:summarizePeople,people_summary_enabled:()=>false});assert.equal((await request(summaryDisabled,'/snapshot')).body.capabilities.people_summary,false);assert.equal((await request(summaryDisabled,'/people/summarize',{method:'POST',body:{entity_id:'fixture-person'}})).status,503);assert.equal(summaryRequests,1)
  const personSource=await request(detailedApi,'/people/source?entity_id=fixture-person&kind=journal&id=fixture-journal&offset=0&max_chars=1200');assert.equal(personSource.status,200);assert.equal(personSource.body.redacted,true)
  assert.equal((await request(detailedApi,'/people/source?entity_id=fixture-person&kind=file&id=fixture-journal')).status,400)
  assert.equal((await request(detailedApi,'/people/source?entity_id=fixture-person&kind=journal&id=fixture-journal&max_chars=10000')).status,400)
  assert.equal((await request(detailedApi,'/people/source?entity_id=fixture-person&kind=journal&id=fixture-journal',{remote:'192.0.2.1'})).status,403)
  assert.equal((await request(api,'/people')).status,503)
  assert.equal((await request(api,'/portability/export',{method:'POST',body:{include_credentials:false}})).status,503)
  assert.equal((await request(api,'/unknown')).status,404)
  assert.equal((await request(api,'/snapshot',{method:'POST',body:{}})).status,405)
  const qqBeforeSplit=store.getDocument('qq')
  assert.equal(qqBeforeSplit.value.qq.conversation?.split_final_reply,undefined,'older QQ configuration may omit the toggle')
  const patchQQSplit=split_final_reply=>request(api,'/documents/qq',{method:'POST',body:{expected_revision:qqBeforeSplit.revision,patch:{qq:{conversation:{split_final_reply}}}}})
  assert.equal((await patchQQSplit('true')).status,400)
  const qqSplitEnabled=await patchQQSplit(true)
  assert.equal(qqSplitEnabled.status,200)
  assert.equal(qqSplitEnabled.body.document.value.qq.conversation.split_final_reply,true)
  assert.deepEqual(store.getDocument('qq').value.qq,{...qqBeforeSplit.value.qq,conversation:{...qqBeforeSplit.value.qq.conversation,split_final_reply:true}})
  readonly=new NativeStore({file:store.file,readOnly:true})
  const ro=createNativeAdminApi({store:readonly,activity})
  assert.equal((await request(ro,'/rounds',{method:'POST',body:{platform:'tieba'}})).status,403)
  assert.equal((await request(ro,'/learning/consolidate',{method:'POST',body:{}})).status,403)
  assert.equal((await request(ro,'/learning/manage',{method:'POST',body:{id:learnedItem.id,operation:'pause',expected_revision:7}})).status,403)
  assert.equal((await request(ro,'/snapshot')).body.capabilities.rounds.tieba,false)
  const workflowRo=createNativeAdminApi({store:readonly,...workflowOptions})
  assert.deepEqual((await request(workflowRo,'/snapshot')).body.workflow_control,{...workflow,editable:false})
  assert.equal((await request(workflowRo,'/workflow-controls',{method:'POST',body:{...desiredWorkflow,expected_revision:workflow.revision}})).status,403)
  assert.equal(workflowUpdates,3,'only authenticated, validated writes reach the control service')
  const traceRo=createNativeAdminApi({store:readonly,workflow_trace:workflowTrace})
  assert.equal((await request(traceRo,'/snapshot')).body.capabilities.workflow_trace,true)
  assert.deepEqual((await request(traceRo,'/workflow-trace')).body,traceStart.body)
  const peopleRo=createNativeAdminApi({store:readonly,people_detail:peopleDetail,people_source:safePersonSource,people_summarize:summarizePeople});assert.equal((await request(peopleRo,'/people/detail?entity_id=fixture-person')).status,200);assert.equal((await request(peopleRo,'/snapshot')).body.capabilities.people_summary,false);assert.equal((await request(peopleRo,'/people/summarize',{method:'POST',body:{entity_id:'fixture-person'}})).status,403)
  assert.equal(calls,2,'only the two authorized round requests reached the shared activity entry')
  console.log('PASS native settings API: local owner/origin checks, typed CAS patches, workflow control and read-only trace, independent B persona, shared manual-round entry, truthful capabilities, hormone policy without mood/state mutation, blocked state/history writes, isolated state-read failure, owner-only learning list and CAS management, blocked learning evidence/count edits, explicit common-review callback, read-only mode')
}finally{readonly?.close();store?.close();fs.rmSync(root,{recursive:true,force:true})}
