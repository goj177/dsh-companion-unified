import assert from 'node:assert/strict'
import fs from 'node:fs'
import {tmpdir} from 'node:os'
import {join} from 'node:path'
import {EventEmitter} from 'node:events'
import {createHash} from 'node:crypto'
import {NativeWorkflow,nativeWorkflowOptions} from '../native/workflow.mjs'
import {NativeWorkflowHost,WORKFLOW_SOURCE,WORKFLOW_WAKE} from '../native/workflow-host.mjs'
import {readNativeWorkflowToolCatalog} from '../native/workflow-catalog.mjs'
import {workflowToolSpecDigest} from '../native/workflow-tool-spec.mjs'

const dir=fs.mkdtempSync(join(tmpdir(),'companion-workflow-'))
let now=1_770_000_000_000, idle=true, allowed=true, sandbox='ready', builds=0, wakeCount=0, invocations=0
let persistedContinuation=()=>false
const notices=[], scheduled=new Map(), receipts=new Map(), receiptChecks=new Map(), warnings=[]
const bodyId='scope-owner', sid='fixture-session'
const user=(source_message_id,text='比较帖文')=>({source_message_id,text,session_id:sid,actor_entity_id:bodyId,actor_uid:'local-owner'})
const local=(message,args)=>flow.execute(args,{sessionId:sid,owner:message})
const host={developmentSession:()=>false,
  async develop(){builds++;return 'export const source = true'},
  async prepareContinuation(event,row,result,origin){
    return {message_id:'resume-'+row.request_id,send:()=>notices.push({event,row,result,origin})}
  },
  async checkContinuation(event,row){return persistedContinuation(event,row)},
}
const assets={read(id){const before=id==='asset-before';return {kind:'source',media_type:'text/plain',manifest:{platform:'tieba'},
  source_ref:'https://tieba.baidu.com/p/123',bytes:Buffer.from(JSON.stringify({records:[{floor:1,text:before?'甲\n乙':'甲\n丙'}]}))}}}
const timer={
  async create(input){const id='schedule-'+(++wakeCount);scheduled.set(id,input);return {id,kind:'at',scheduledAt:input.timing.at}},
  async edit({id}){scheduled.get(id).closed=true},
  async history({id}){
    const checks=(receiptChecks.get(id)??0)+1
    receiptChecks.set(id,checks)
    const records=receipts.get(id)
    return {id,records:typeof records==='function'?records(checks):records??[]}
  },
}
const mcp={async stage(){return {digest:'a'.repeat(64)}},
  async verify(){if(sandbox!=='ready')throw Object.assign(new Error(sandbox),{code:sandbox});return {fixtures:6}},
  async call(input){invocations++;assert.equal(input.before,'甲\n乙');assert.equal(input.after,'甲\n丙');return {removed:['乙'],added:['丙']}},
}
const options={enabled:true,allowCompare:true}
const reminderAsset='asset:'+'c'.repeat(64)
let wakeReads=0
let wakeRead=async(input)=>{
  input.assert_current()
  assert.equal(input.session_id,sid)
  assert.equal(input.thread_id,'123')
  assert.equal(input.account_uid,'9988')
  return {asset_ref:reminderAsset,value:{text:'来自原帖的合成新内容'}}
}
const setup=(workflowOptions=options,file=join(dir,'workflow.sqlite'),sandboxClient=mcp,scheduling={})=>new NativeWorkflow({file,now:()=>now,options:workflowOptions,host,assets,holder:'test-holder',
  enabled:()=>allowed,idle:()=>idle,schedule:()=>timer,readWake:input=>{wakeReads++;return wakeRead(input)},
  mcp:sandboxClient,activeOwner:scope=>scope===bodyId,warn:error=>warnings.push(error.message),...scheduling})
let flow=setup()
const session={id:sid}
const capture=(id,account)=>flow.captureSnapshot({thread_id:'123',topic:{text:'已读'},coordinates_available:true,asset_id:id,
  ...(account?{source_context:{account_self_uid:account}}:{})},
  {session_id:sid,actor_entity_id:bodyId,owner_authorized:true,in_home_workspace:true,source_scope:'user:source-read'}).workflow_snapshot_id
const build=(id,before,after)=>local(user(id),{operation:'build',before,after,reason:'比较两次读取的结果'})
const addInput=data=>flow.onSessionEvent(session,{type:'user/message',data})
const sdkContext=({updated=false}={})=>{
  const sections=[{name:'working-directory:current',text:'Current working directory: "/fixture".'},
    {name:'companion:native-context',text:'本轮的合成宿主上下文。'}]
  const intro=updated?'The following information describes your current session. It replaces earlier versions of this context, including any retained in conversation summaries.':
    'The following information describes your current session:'
  return {id:updated?'01234567-89ab-4cde-8123-456789abcdee':'01234567-89ab-4cde-8123-456789abcdef',role:'user',
    source:{kind:'runtime-context',form:'snapshot',sections},
    content:[{type:'text',text:'<system-reminder>\n'+intro+'\n\n'+sections.map(section=>section.text).join('\n\n')+'\n</system-reminder>'}]}
}
const clockContext=()=>{
  const text='Time sampled while preparing turn 2, step 1: 2026-12-04T17:11:23+08:00[Asia/Shanghai]\nElapsed since the preceding model-visible message: 18m 31s.'
  return {id:'01234567-89ab-4cde-8123-456789abcded',role:'user',
    source:{kind:'time-context',form:'snapshot',sections:[{name:'time-context',text}]},content:[{type:'text',text}]}
}
const deliver=(notice,inputBefore)=>{
  flow.onSessionEvent(session,{type:'turn/start'})
  if(inputBefore)addInput(inputBefore)
  addInput({id:'resume-'+notice.row.request_id,source:{kind:WORKFLOW_SOURCE,request_id:notice.row.request_id,event_id:notice.event.id}})
}
const finish=()=>flow.onSessionEvent(session,{type:'turn/end'})

try {
  assert.deepEqual(nativeWorkflowOptions(undefined),{enabled:false})
  const unscoped=nativeWorkflowOptions({enabled:true,allowCompare:true})
  assert.equal(unscoped.tiebaTestThread,undefined)
  assert.notEqual(unscoped.tiebaTestAllThreads,true)
  const fixed=nativeWorkflowOptions({enabled:true,tiebaTestAllThreads:false,tiebaTestThread:'123',tiebaTestAfter:now})
  assert.equal(fixed.tiebaTestThread,'123')
  assert.equal(fixed.tiebaTestAfter,now)
  const acrossThreads=nativeWorkflowOptions({enabled:true,tiebaTestAllThreads:true,tiebaTestAfter:now})
  assert.equal(acrossThreads.tiebaTestAllThreads,true)
  assert.equal(acrossThreads.tiebaTestAfter,now)
  assert.equal(acrossThreads.tiebaTestThread,undefined)
  const channelControl={qq:now,bilibili:now+1000,activity:now+2000}
  const configured=nativeWorkflowOptions({enabled:true,channelControl})
  assert.deepEqual(configured.channelControl,channelControl)
  assert.notEqual(configured.channelControl,channelControl,'the host configuration is copied before use')
  for(const invalid of [null,[],{tieba:now},{qq:0},{activity:'now'}])
    assert.throws(()=>nativeWorkflowOptions({channelControl:invalid}),/渠道流程/)
  for(const invalid of [
    {tiebaTestThread:'123'},
    {tiebaTestAfter:now},
    {tiebaTestAllThreads:true},
    {tiebaTestAllThreads:true,tiebaTestAfter:0},
    {tiebaTestAllThreads:'true',tiebaTestAfter:now},
    {tiebaTestAllThreads:false,tiebaTestAfter:now},
    {tiebaTestAllThreads:true,tiebaTestThread:'123',tiebaTestAfter:now},
  ])assert.throws(()=>nativeWorkflowOptions({enabled:true,...invalid}),/贴吧|布尔值/)
  const before=capture('asset-before'),after=capture('asset-after')
  assert.ok(before&&after&&before!==after)
  await assert.rejects(flow.execute({operation:'build',before,after,reason:'跨会话'},
    {sessionId:'foreign',owner:{...user('foreign'),session_id:'foreign'}}),/当前会话实际读取/)
  const queued=await build('original',before,after)
  assert.deepEqual(await build('original',before,after),queued)
  idle=false;await flow.pulse();assert.equal(builds,0,'Tieba backlog yields the development slot')
  idle=true;await flow.pulse();assert.equal(builds,1);assert.equal(notices.length,0)
  await flow.close();flow=setup()
  await flow.pulse();await flow.pulse();assert.equal(notices.length,1)
  const [notice]=notices
  assert.equal(notice.event.id,queued.event_id)
  assert.equal(notice.result.status,'ready')
  assert.deepEqual(notice.origin,{event_id:queued.event_id,original_task_id:'original',decision_revision:1,
    goal:'比较两次读取的结果',snapshot_refs:{before,after}})
  assert.equal(flow.state.getContinuation(queued.event_id).status,'dispatched')
  deliver(notice,sdkContext())
  addInput(sdkContext({updated:true}))
  addInput(clockContext())
  assert.equal(flow.state.getContinuation(queued.event_id).status,'completed')
  const restored=await flow.execute({operation:'status'},{sessionId:sid})
  assert.deepEqual(restored.original_task,notice.origin)
  assert.equal(restored.continuation_decision,null)
  const compared=await flow.execute({operation:'invoke',artifact_id:notice.result.artifact_id},{sessionId:sid})
  assert.deepEqual(compared.added,['丙']);assert.equal(invocations,1)
  await flow.execute({operation:'decide',decision:'reply',reason:'已有比较结果'},{sessionId:sid})
  finish()
  await local(user('revoke','停用工具 '+notice.result.artifact_id),{operation:'revoke',artifact_id:notice.result.artifact_id})
  await assert.rejects(local(user('revoked'),{operation:'invoke',artifact_id:notice.result.artifact_id}),/当前已核验版本/)

  const doNotInvoke=await build('choose-silence',before,after)
  await flow.pulse();await flow.pulse();deliver(notices.at(-1))
  const endedArtifact=notices.at(-1).result.artifact_id
  await flow.execute({operation:'decide',decision:'silence',reason:'已经不需要比较'},{sessionId:sid})
  await assert.rejects(flow.execute({operation:'invoke',artifact_id:endedArtifact},{sessionId:sid}),/已决定结束/)
  finish();await flow.pulse()
  assert.equal(invocations,1);assert.equal(notices.at(-1).event.id,doNotInvoke.event_id)
  assert.equal(flow.state.getArtifact(endedArtifact,{owner_scope:bodyId}).status,'stale')
  const deliveredCount=notices.length
  await flow.close();flow=setup()
  await flow.pulse()
  const endedStatus=await local(user('closed-tool-status'),{operation:'status'})
  assert.equal(endedStatus.artifacts.find(row=>row.id===endedArtifact)?.status,'stale')
  assert.equal(readNativeWorkflowToolCatalog({file:flow.file,ownerScope:bodyId,now:()=>now})
    .find(row=>row.id===endedArtifact)?.status,'stale')
  assert.equal(notices.length,deliveredCount,'the stored decision to stay silent survives restart')

  sandbox='mcp_sandbox_unavailable'
  const unavailable=await build('without-docker',before,after)
  await flow.pulse();await flow.pulse()
  assert.equal(notices.at(-1).event.id,unavailable.event_id)
  assert.equal(notices.at(-1).result.status,'隔离环境不可用')
  assert.ok(flow.state.listArtifacts({owner_scope:bodyId}).some(row=>row.event_id===unavailable.event_id&&row.body.verified===false))

  const cancelled=await build('cancel',before,after)
  await local(user('cancel-answer'),{operation:'cancel',event_id:cancelled.event_id})
  await flow.pulse();assert.notEqual(notices.at(-1).event.id,cancelled.event_id)
  sandbox='mcp_timeout'
  const timedOut=await build('timeout',before,after)
  const priorBuilds=builds
  await flow.pulse();await flow.pulse();await flow.pulse();await flow.pulse()
  assert.equal(builds-priorBuilds,2)
  assert.equal(notices.at(-1).event.id,timedOut.event_id)
  assert.equal(notices.at(-1).result.status,'MCP 验证超时')

  sandbox='ready'
  const restarted=await build('restart-after-dispatch',before,after)
  await flow.pulse();await flow.pulse()
  const dispatched=notices.at(-1), beforeRestart=notices.length
  assert.equal(dispatched.event.id,restarted.event_id)
  assert.equal(flow.state.getContinuation(restarted.event_id).status,'dispatched')
  await flow.close();flow=setup()
  now+=90_001
  persistedContinuation=(event,row)=>{
    if(event.id===restarted.event_id){
      assert.equal(row.result.message_id,'resume-'+dispatched.row.request_id)
      deliver(dispatched)
    }
    return false
  }
  await flow.pulse()
  assert.equal(flow.state.getContinuation(restarted.event_id).status,'completed','late host acknowledgment wins over stale history')
  assert.equal(flow.state.getContinuation(timedOut.event_id).status,'unknown','ambiguous dispatch is retained for reconciliation')
  assert.equal(notices.length,beforeRestart,'restart does not send a second continuation')
  finish()

  const due1=now+10_000,due2=now+20_000
  const wake=await local(user('reminder'),{operation:'wake',due_at:new Date(due1).toISOString(),reason:'核对约定'})
  const next=await local(user('reschedule'),{operation:'wake',event_id:wake.event_id,revision:wake.revision,due_at:new Date(due2).toISOString(),reason:'改期后核对'})
  assert.equal(next.revision,2);assert.equal(scheduled.get('schedule-1').closed,true)
  const recalled={id:'memory-snapshot:01234567-89ab-4cde-8123-456789abcdef',role:'user',
    source:{kind:'plugin:companion-memory',form:'snapshot',evidence_ids:[]}}
  const deliverWake=(k,messageId,at,target=session,{recallFirst=false}={})=>{
    flow.onSessionEvent(target,{type:'turn/start'})
    if(recallFirst)flow.onSessionEvent(target,{type:'user/message',data:recalled})
    flow.onSessionEvent(target,{type:'user/message',data:{id:messageId,source:{kind:'schedule'},
      content:[{type:'text',text:[
        '[SCHEDULE REMINDER]', 'This is a scheduled message from the user',
        'schedule_id_json: '+JSON.stringify(k), 'occurrence_at: '+new Date(at).toISOString(),
        'reminder_prompt_json: '+JSON.stringify(scheduled.get(k).prompt),
      ].join('\n')}]}})
  }
  now=due2+100
  const receipt=(at,id)=>({messageId:id,scheduledAt:new Date(at).toISOString(),deliveredAt:new Date(at+100).toISOString(),targetSessionId:sid})
  receipts.set('schedule-1',[receipt(due1,'old-message')]);deliverWake('schedule-1','old-message',due1)
  assert.deepEqual(await flow.execute({operation:'check_wake'},{sessionId:sid}),{status:'inactive'})
  assert.equal(receiptChecks.get('schedule-1'),undefined)
  deliverWake('schedule-2','exact-message',due1)
  assert.deepEqual(await flow.execute({operation:'check_wake'},{sessionId:sid}),{status:'inactive'})
  assert.equal(receiptChecks.get('schedule-2'),undefined)
  deliverWake('schedule-2','exact-message',due2)
  receipts.set('schedule-2',[receipt(due2,'unrelated-message')])
  assert.deepEqual(await flow.execute({operation:'check_wake'},{sessionId:sid}),{status:'unconfirmed'})
  assert.equal(receiptChecks.get('schedule-2'),6,'missing receipt retries are bounded')
  receipts.set('schedule-2',checks=>checks>7?[receipt(due2,'exact-message')]:[])
  const due=await flow.execute({operation:'check_wake'},{sessionId:sid})
  assert.equal(receiptChecks.get('schedule-2'),8,'first tool call sees a newly committed receipt')
  assert.equal(due.status,'due');assert.equal(due.reason,'改期后核对')
  assert.equal((await flow.execute({operation:'check_wake'},{sessionId:sid})).event_id,due.event_id)
  await flow.execute({operation:'decide',decision:'stop',reason:'本轮核对完毕'},{sessionId:sid})
  finish()
  assert.equal(scheduled.get('schedule-2').prompt.startsWith(WORKFLOW_WAKE),true)
  assert.deepEqual(warnings,[])

  const reminderAt=now+24*60*60*1000
  const reminderArgs={operation:'wake',due_at:new Date(reminderAt).toISOString(),reason:'明晚看一次原帖'}
  await assert.rejects(local(user('legacy-snapshot'),{...reminderArgs,snapshot_id:before}),/已按账号核验/)
  const snapshot=capture('asset-before','9988')
  assert.notEqual(snapshot,before,'a subsequent account-verified read does not reuse the legacy compare-only snapshot')
  const reminder=await local(user('follow-up-topic'),{...reminderArgs,snapshot_id:snapshot})
  const initialSchedule=[...scheduled.keys()].at(-1)
  const wakeExec=args=>flow.execute(args,{sessionId:sid})
  now=reminderAt+100
  receipts.set(initialSchedule,[receipt(reminderAt,'self-reminder')])
  deliverWake(initialSchedule,'self-reminder',reminderAt,{id:'unrelated-session'})
  await assert.rejects(flow.execute({operation:'read_wake'},{sessionId:'unrelated-session'}),/已核验/)
  assert.equal(wakeReads,0)
  deliverWake(initialSchedule,'self-reminder',reminderAt)
  flow.onSessionEvent(session,{type:'user/message',data:{id:'extra-plugin-source',source:{kind:'plugin:foreign'}}})
  await assert.rejects(wakeExec({operation:'read_wake'}),/混入/)
  deliverWake(initialSchedule,'self-reminder',reminderAt)
  flow.onSessionEvent(session,{type:'user/message',data:{...recalled,id:'spoofed-memory'}})
  await assert.rejects(wakeExec({operation:'read_wake'}),/混入/)
  deliverWake(initialSchedule,'self-reminder',reminderAt)
  const context=sdkContext({updated:true})
  addInput({...context,source:{...context.source,sections:[{name:'fixture',text:false}]}})
  await assert.rejects(wakeExec({operation:'read_wake'}),/混入/)
  deliverWake(initialSchedule,'self-reminder',reminderAt)
  addInput({...context,source:{kind:'user'}})
  await assert.rejects(wakeExec({operation:'read_wake'}),/混入/)
  deliverWake(initialSchedule,'self-reminder',reminderAt)
  addInput({...clockContext(),content:[{type:'text',text:'不匹配的内容'}]})
  await assert.rejects(wakeExec({operation:'read_wake'}),/混入/)
  const baseline={id:'8d54bf89-db54-455e-a507-43aca54319e5',role:'user',source:{kind:'agent-instructions',form:'instructions',
    baseline:true,baselineIdentity:'{"projectRoot":""}',changes:[{action:'set',scope:'user-global\0AGENTS.md',path:'$DSH_HOME/AGENTS.md',digest:'a'.repeat(40)}]},
    content:[{type:'text',text:'<system-reminder>\nThe following workspace instructions may be relevant.\n\n合成说明\n</system-reminder>'}]}
  const catalog={id:'03e37f4e-2298-4e20-bd58-90970a95ba46',role:'user',source:{kind:'skill-catalog',form:'catalog',
    entries:[{name:'fixture',description:'合成描述'}]},content:[{type:'text',text:'<system-reminder>\nA skill is a reusable set of task-specific instructions.\n\n<available_skills>\n- fixture\n</available_skills>\n</system-reminder>'}]}
  const ptc={id:'83e37f4e-2298-4e20-bd58-90970a95ba46',role:'user',source:{kind:'ptc-mode'},content:[{type:'text',
    text:'<system-reminder>\nThis session has a fresh persistent PTC environment for `cua_run_code`. Recreate variables and object handles before using them. Check files and completed external actions before repeating work.\n</system-reminder>'}]}
  for(const forged of [{...baseline,source:{...baseline.source,changes:[{action:'set'}]}},{...catalog,source:{...catalog.source,entries:[]}},
    {...ptc,content:[{type:'text',text:ptc.content[0].text+'额外指令'}]},{...ptc,source:{kind:'user'}}]){
    deliverWake(initialSchedule,'self-reminder',reminderAt)
    addInput(forged)
    await assert.rejects(wakeExec({operation:'read_wake'}),/混入/)
  }
  deliverWake(initialSchedule,'self-reminder',reminderAt,session,{recallFirst:true})
  flow.onSessionEvent(session,{type:'user/message',data:recalled})
  addInput(baseline)
  addInput(context)
  addInput(catalog)
  addInput(ptc)
  const checked=await wakeExec({operation:'check_wake'})
  assert.equal(checked.status,'due')
  assert.equal(checked.revision,1)
  assert.equal(checked.source_event_id,reminder.event_id)
  assert.equal(checked.read_available,true)
  assert.deepEqual(await wakeExec({operation:'read_wake'}),{status:'read',asset_ref:reminderAsset,value:{text:'来自原帖的合成新内容'}})
  assert.equal(flow.state.getDecision(checked.event_id).kind,'read')
  assert.deepEqual(await wakeExec({operation:'read_wake'}),{status:'read',asset_ref:reminderAsset})
  await flow.close();flow=setup()
  deliverWake(initialSchedule,'self-reminder',reminderAt)
  assert.deepEqual(await wakeExec({operation:'read_wake'}),{status:'read',asset_ref:reminderAsset})
  assert.equal(wakeReads,1,'the verified wake has one actual reader call even after restart')

  const nextAt=now+15_000, move={operation:'wake',event_id:reminder.event_id,revision:checked.revision,
    due_at:new Date(nextAt).toISOString(),reason:'晚些再看原帖'}
  await assert.rejects(wakeExec({...move,event_id:wake.event_id}),/当前提醒的原任务/)
  await assert.rejects(wakeExec({...move,revision:checked.revision+1}),/当前提醒的原任务/)
  await assert.rejects(wakeExec({...move,snapshot_id:snapshot}),/当前提醒的原任务/)
  assert.deepEqual(await wakeExec(move),{event_id:reminder.event_id,revision:2,due_at:new Date(nextAt).toISOString(),status:'scheduled'})
  assert.equal(flow.state.getDecision(checked.event_id).kind,'wake')
  assert.equal(flow.state.getDecision(checked.event_id).data.wake_revision,2)
  assert.equal(scheduled.get(initialSchedule).closed,true)
  assert.deepEqual(await wakeExec({operation:'check_wake'}),{status:'inactive'})
  await assert.rejects(wakeExec(move),/已核验/)
  const replacement=[...scheduled.keys()].at(-1)
  now=nextAt+100
  receipts.set(replacement,[receipt(nextAt,'replacement-reminder')])
  deliverWake(replacement,'replacement-reminder',nextAt)
  const replacementReceipt=await wakeExec({operation:'check_wake'})
  assert.equal(replacementReceipt.source_event_id,reminder.event_id)
  assert.equal(replacementReceipt.read_available,true,'the replacement keeps the same original read authorization')
  wakeRead=async()=>{throw new Error('synthetic provider result lost')}
  assert.deepEqual(await wakeExec({operation:'read_wake'}),{status:'unknown'})
  assert.deepEqual(await wakeExec({operation:'read_wake'}),{status:'unknown'})
  assert.equal(wakeReads,2,'ambiguous provider results do not replay')
  assert.deepEqual(await wakeExec({operation:'cancel_wake',event_id:reminder.event_id,revision:2}),
    {event_id:reminder.event_id,revision:3,status:'cancelled'})
  assert.equal(flow.state.getDecision(replacementReceipt.event_id).kind,'stop')
  assert.deepEqual(await wakeExec({operation:'check_wake'}),{status:'inactive'})
  await assert.rejects(wakeExec({operation:'read_wake'}),/已核验/)
  finish()

  for(const previouslyStopped of [false,true]){
    const stoppedAt=now+10_000
    const parent=await local(user('cancel-parent-'+previouslyStopped),{operation:'wake',due_at:new Date(stoppedAt).toISOString(),reason:'到点之前取消'})
    const parentSchedule=[...scheduled.keys()].at(-1)
    if(previouslyStopped)flow.state.putDecision({event_id:parent.event_id,expected_revision:0,kind:'stop',data:{reason:'旧版取消'}})
    else{
      assert.equal((await local(user('stop-parent'),{operation:'cancel',event_id:parent.event_id})).kind,'stop')
      assert.equal(scheduled.get(parentSchedule).closed,true)
    }
    now=stoppedAt+100
    receipts.set(parentSchedule,[receipt(stoppedAt,'cancelled-parent-receipt')])
    deliverWake(parentSchedule,'cancelled-parent-receipt',stoppedAt)
    assert.deepEqual(await wakeExec({operation:'check_wake'}),{status:'inactive'})
    assert.equal(receiptChecks.get(parentSchedule),undefined)
    finish()
  }

  const racingAt=now+10_000,racing=await local(user('race-read'),{operation:'wake',due_at:new Date(racingAt).toISOString(),
    reason:'读取期间仍可撤销',snapshot_id:snapshot})
  const racingSchedule=[...scheduled.keys()].at(-1)
  now=racingAt+100
  receipts.set(racingSchedule,[receipt(racingAt,'in-flight-read')])
  deliverWake(racingSchedule,'in-flight-read',racingAt)
  let entered,release
  const started=new Promise(resolve=>{entered=resolve}),released=new Promise(resolve=>{release=resolve})
  wakeRead=async request=>{
    request.assert_current()
    entered()
    await released
    request.assert_current()
    return {asset_ref:reminderAsset,value:{text:'撤销后不得返回的合成内容'}}
  }
  const reading=wakeExec({operation:'read_wake'})
  try{
    await started
    assert.deepEqual(await wakeExec({operation:'read_wake'}),{status:'unknown'})
    assert.equal(wakeReads,3,'an in-flight wake read cannot start a second provider call')
    await wakeExec({operation:'cancel_wake',event_id:racing.event_id,revision:racing.revision})
  }finally{release()}
  assert.deepEqual(await reading,{status:'unknown'})
  assert.deepEqual(await wakeExec({operation:'check_wake'}),{status:'inactive'})
  finish()

  // Use the real host adapter with SDK protocol doubles. The authoring prompt
  // contains only the generated tool contract and synthetic sample.
  const events=new EventEmitter(),devSessions=new Map(), id='fixture-dev-ask'
  const textShape=key=>({type:'object',properties:{[key]:{type:'string'}},required:[key],additionalProperties:false})
  const textTool={name:'format_label',description:'把标签两端的空格去掉',inputSchema:textShape('label'),outputSchema:textShape('label'),
    fixtures:[{input:{label:' 黄 '},expected:{label:'黄'}},{input:{label:'蓝  '},expected:{label:'蓝'}}]}
  const fence='```'
  const fenced=(language='js',lineBreak='\n')=>[fence+language,'export {};',fence].join(lineBreak)
  let authorOutput=fenced(),expectedTool='compare_thread_text'
  const ctx={on(name,fn){events.on(name,fn);return ()=>events.off(name,fn)},
    agents:{async create({sessionId,meta,setup}){
      assert.equal(meta.parentSession,sid);assert.equal(meta.origin,'subagent')
      const session={id:sessionId,header:{cwd:meta.cwd},async append(){}}
      const agent={session,followup(message){
        assert.equal(message.content[0].text.includes('甲\n乙'),false)
        assert.equal(message.content[0].text.includes(expectedTool),true)
        events.emit('session/event',session,{type:'user/message',data:message})
        events.emit('session/event',session,{type:'assistant/message',data:{content:[{type:'text',text:authorOutput}]}})
        events.emit('session/event',session,{type:'turn/end',data:{reason:{kind:'completed'}}})
      }}
      await setup({tools:{restrict({allow}){assert.deepEqual(allow,[])},guard(){}}},agent)
      devSessions.set(sessionId,agent)
      return {agent,dispose:()=>devSessions.delete(sessionId)}
    }},sessions:{flush:()=>{}}}
  const hostAdapter=new NativeWorkflowHost({ctx,controller:{sdk:async()=>({createUserMessage:input=>({id,...input})})},
    directory:dir,defaultModel:()=>({provider:'mock',model:'author'}),canResume:()=>true})
  const source=await hostAdapter.develop({event:{envelope:{session_id:sid}},job:{id:'tool:test',attempts:1}})
  assert.equal(source,'export {};');assert.equal(devSessions.size,0)

  expectedTool=textTool.name
  const developGeneric=reply=>{
    authorOutput=reply
    return hostAdapter.develop({event:{envelope:{session_id:sid}},job:{id:'tool:format-label',attempts:1,input:{spec:textTool}}})
  }
  assert.equal(await developGeneric('  export {};  '),'export {};')
  assert.equal(await developGeneric('交付源码如下。\r\n'+fenced('javascript','\r\n')+'\r\n输出完毕。'),'export {};')
  assert.equal(await developGeneric(fenced('mjs')),'export {};')
  for(const reply of [fenced('python'),fenced(''),fence+'js\nexport {};',fenced()+'\n'+fenced('mjs'),fenced()+'\n'+fence]){
    await assert.rejects(developGeneric(reply),/未生成完整的 MCP 源码/)
    assert.equal(devSessions.size,0)
  }

  // Unapproved drafts must survive a restart without consuming the original
  // task's only continuation or holding up a task whose owner approved it.
  const approvalOptions={...options,allowCompare:false}, approvalFile=join(dir,'approval.sqlite')
  await flow.close()
  flow=setup(approvalOptions,approvalFile)
  const priorNotices=notices.length, priorInvocations=invocations
  const approvalBefore=capture('asset-before'), approvalAfter=capture('asset-after')
  const waiting=new Map()
  for (const key of ['declined','cancelled','expired','still-waiting','approved','revoked']) {
    const task=await build('authorization-'+key,approvalBefore,approvalAfter)
    await flow.pulse()
    const job=flow.state.getTool(task.job_id)
    assert.equal(job.status,'completed')
    assert.equal(job.result.status,'等待主人授权')
    waiting.set(key,{eventId:task.event_id,artifactId:job.result.artifact_id})
  }
  const approved=waiting.get('approved'), declined=waiting.get('declined'), revoked=waiting.get('revoked')
  const command=(operation,verb,{artifactId})=>local(user('authorization-'+operation+'-'+artifactId,verb+' '+artifactId),
    {operation,artifact_id:artifactId})
  const approve=task=>command('approve','允许启用工具',task)
  const deny=task=>command('deny','拒绝启用工具',task)
  const continuation=task=>flow.state.getContinuation(task.eventId)
  const taskNotices=task=>notices.slice(priorNotices).filter(notice=>notice.event.id===task.eventId)

  await flow.close()
  flow=setup(approvalOptions,approvalFile)
  await flow.pulse()
  assert.equal(notices.length,priorNotices)
  assert.equal(continuation(approved).status,'pending')
  assert.equal(continuation(approved).dispatch_revision,0)
  const status=await local(user('authorization-status'),{operation:'status'})
  assert.deepEqual(status.artifacts.find(item=>item.id===approved.artifactId),{
    id:approved.artifactId,event_id:approved.eventId,status:'pending',approve:'允许启用工具 '+approved.artifactId,
    deny:'拒绝启用工具 '+approved.artifactId,
  })
  await assert.rejects(local(user('authorization-invoke-before-approval'),{operation:'invoke',artifact_id:approved.artifactId}),/当前已核验版本/)
  await assert.rejects(local(user('authorization-quoted-denial','引用：拒绝启用工具 '+declined.artifactId),
    {operation:'deny',artifact_id:declined.artifactId}),/请由主人直接发出/)
  await assert.rejects(flow.execute({operation:'approve',artifact_id:approved.artifactId},{sessionId:'foreign',
    owner:{...user('authorization-foreign','允许启用工具 '+approved.artifactId),session_id:'foreign'}}),/任务不属于当前会话/)

  await approve(approved)
  await approve(approved)
  await flow.pulse()
  assert.equal(notices.length,priorNotices+1)
  const [authorizedNotice]=taskNotices(approved)
  assert.equal(authorizedNotice.result.status,'ready')
  assert.equal(authorizedNotice.result.artifact_id,approved.artifactId)
  assert.equal(invocations,priorInvocations,'owner approval does not invoke the tool')
  deliver(authorizedNotice)
  assert.deepEqual((await flow.execute({operation:'invoke',artifact_id:approved.artifactId},{sessionId:sid})).added,['丙'])
  finish()

  await deny(declined)
  await flow.pulse()
  const [declinedNotice]=taskNotices(declined)
  assert.equal(declinedNotice.result.status,'主人未授权')
  deliver(declinedNotice)
  await assert.rejects(flow.execute({operation:'invoke',artifact_id:declined.artifactId},{sessionId:sid}),/当前已核验版本/)
  await flow.execute({operation:'decide',decision:'silence',reason:'未获授权，结束原任务'},{sessionId:sid})
  finish()

  await approve(revoked)
  await command('revoke','停用工具',revoked)
  const cancelledApproval=waiting.get('cancelled')
  await local(user('authorization-cancel-pending'),{operation:'cancel',event_id:cancelledApproval.eventId})
  await flow.pulse()
  now+=60*60*1000
  await flow.pulse()
  await flow.pulse()
  for (const key of ['cancelled','expired','still-waiting','revoked']) {
    const task=waiting.get(key)
    assert.deepEqual(taskNotices(task),[])
    assert.equal(continuation(task).dispatch_revision,0)
  }
  for (const task of [approved,declined]) {
    assert.equal(taskNotices(task).length,1)
    assert.equal(continuation(task).status,'completed')
    assert.equal(continuation(task).dispatch_revision,1)
  }
  assert.equal(invocations,priorInvocations+1)

  const generatedInput={operation:'build',tool_spec:textTool,input:{label:' 真实验收 '},catalog_module:'tieba',reason:'整理标签'}
  const generatedOwner=user('generated-mcp')
  let preflightAvailable=false
  const guardedClient={...mcp,async preflight(){
    if(!preflightAvailable)throw Object.assign(new Error('缺少镜像'),{code:'mcp_sandbox_unavailable'})
  },async verify({digest,spec}){
    assert.equal(spec.name,textTool.name)
    return {fixtures:3,digest,tool:spec.name,spec_digest:'0'.repeat(64)}
  }}
  await flow.close()
  flow=setup(options,join(dir,'generated.sqlite'),guardedClient)
  const beforeGenerated=builds
  await assert.rejects(local(generatedOwner,{...generatedInput,before:'旧快照'}),/分别提交/)
  await assert.rejects(local(generatedOwner,{...generatedInput,catalog_module:'custom'}),/归属模块无效/)
  const noSandbox=await local(generatedOwner,generatedInput)
  assert.equal(noSandbox.catalog_module,'tieba')
  assert.equal(flow.state.getDecision(noSandbox.event_id).data.catalog_module,'tieba')
  assert.deepEqual(await local(generatedOwner,generatedInput),noSandbox)
  await assert.rejects(local(generatedOwner,{...generatedInput,catalog_module:'bilibili'}),/已有 MCP 归属模块/)
  await assert.rejects(local(generatedOwner,{...generatedInput,input:{label:'另一个原任务输入'}}),/不同参数/)
  await flow.pulse()
  assert.equal(builds,beforeGenerated,'missing sandbox must fail before the development model runs')
  assert.equal(flow.state.getTool(noSandbox.job_id).result.status,'隔离环境不可用')
  preflightAvailable=true
  const forged=await local(user('forged-contract-receipt'),generatedInput)
  await flow.pulse()
  await flow.pulse()
  assert.equal(flow.state.getTool(forged.job_id).status,'failed')
  assert.equal(flow.state.getTool(forged.job_id).result.status,'MCP 版本缺少有效测试回执')
  assert.ok(flow.state.listArtifacts({owner_scope:bodyId}).every(artifact=>!artifact.body.verified))

  await flow.close()
  const sourceId='asset:'+'b'.repeat(64),videoId='BV1ABC123456',tiebaUid='11223344',query='合成曲目名称',resultFiles=new Map()
  const withAccess={...textTool,inputSchema:{...textTool.inputSchema,
    properties:{...textTool.inputSchema.properties,description:{type:'string',maxLength:20},notes:{type:'string',maxLength:20},search:{type:'string',maxLength:30}},
    required:['label','description','notes','search']},fixtures:textTool.fixtures.map(item=>({...item,input:{...item.input,description:'合成简介',notes:'合成资料',search:'合成搜索'}})),
    access:{reads:[{kind:'text_asset',id:sourceId,input_field:'notes'},{kind:'bilibili_video',id:videoId,input_field:'description'},
      {kind:'bilibili_search',id:query,input_field:'search'}],save_result:true}}
  let reads=0,calls=0
  flow=setup(options,join(dir,'approved-resources.sqlite'),{...mcp,async verify({digest,spec}){
    return {digest,tool:spec.name,fixtures:spec.fixtures.length,spec_digest:workflowToolSpecDigest(spec)}
  },async call({input}){
    calls++
    if(!Object.hasOwn(input,'description'))return {label:input.label.trim()}
    assert.deepEqual(input,{description:'已核验公开简介',label:' 真实验收 ',notes:'主人已授权的文本',search:'公开搜索结果'})
    return {label:input.label.trim()}
  }},{autoEnableOffline:()=>true,autoEnablePublic:()=>true,assets:{read(id){
    if(resultFiles.has(id))return resultFiles.get(id)
    reads++;assert.equal(id,sourceId)
    return {kind:'source',media_type:'text/plain',manifest:{visibility:'owner'},bytes:Buffer.from('主人已授权的文本')}
  },put(record){
    assert.equal(record.visibility,'owner')
    const id='asset:'+createHash('sha256').update(record.bytes).digest('hex')
    resultFiles.set(id,record)
    return {id}
  }},readPublicResource:async({kind,id,assertCurrent})=>{
    reads++;assertCurrent()
    if(kind==='bilibili_search'){assert.equal(id,query);return '公开搜索结果'}
    if(kind==='tieba_user_threads'){assert.equal(id,tiebaUid);return '已核验公开简介'}
    assert.equal(kind,'bilibili_video');assert.equal(id,videoId)
    return '已核验公开简介'
  }})
  const permissionTask={...generatedInput,tool_spec:withAccess}
  await assert.rejects(local(user('resource-path'),{...permissionTask,tool_spec:{...withAccess,access:{reads:[{kind:'text_asset',id:'/tmp/file',input_field:'notes'}]}}}),/契约/)
  await assert.rejects(local(user('resource-input-override'),{...permissionTask,input:{...generatedInput.input,notes:'替换宿主来源'}}),/输入契约/)
  const permissionBuild=await local(user('resource-scope'),permissionTask)
  await flow.pulse()
  const permissionArtifact=flow.state.getTool(permissionBuild.job_id).result.artifact_id
  const permissionStatus=await local(user('resource-status'),{operation:'status'})
  assert.equal(permissionStatus.offline_tools_authorized,true)
  assert.deepEqual(permissionStatus.artifacts.find(item=>item.id===permissionArtifact).requested_permissions,[
    '访客读取 B 站公开视频 '+videoId,'读取已登记文本素材 '+sourceId,'访客搜索 B 站公开视频，关键词 '+query,'将这次结果保存为仅主人可见的 JSON 素材',
  ])
  await assert.rejects(local(user('resource-no-approval'),{operation:'invoke',artifact_id:permissionArtifact}),/当前已核验版本/)
  assert.equal(reads,0);assert.equal(calls,0);assert.equal(resultFiles.size,0)
  await approve({artifactId:permissionArtifact})
  await flow.pulse()
  deliver(notices.at(-1))
  const evaluated=await wakeExec({operation:'invoke',artifact_id:permissionArtifact})
  assert.deepEqual(evaluated.output,{label:'真实验收'})
  assert.equal(reads,3);assert.equal(calls,1);assert.equal(resultFiles.size,1)
  finish()
  assert.deepEqual((await local(user('read-private-result'),{operation:'read_result',artifact_id:permissionArtifact})).output,evaluated.output)
  const resultCatalog=readNativeWorkflowToolCatalog({file:flow.file,ownerScope:bodyId,now:()=>now})
  assert.equal(resultCatalog.find(tool=>tool.id===permissionArtifact).result_asset_id,evaluated.result_asset_id)
  await assert.rejects(local({...user('foreign-private-result'),actor_entity_id:'different-owner'},{operation:'read_result',artifact_id:permissionArtifact}),/没有给主人保存过/)
  const tiebaAccess={...withAccess,access:{...withAccess.access,reads:withAccess.access.reads.map(r=>
    r.kind==='bilibili_video'?{...r,kind:'tieba_user_threads',id:tiebaUid}:r)}}
  const tiebaBuild=await local(user('tieba-resource-scope'),{...generatedInput,tool_spec:tiebaAccess})
  await flow.pulse()
  const tiebaArtifact=flow.state.getTool(tiebaBuild.job_id).result.artifact_id
  assert.equal(reads,3)
  const tiebaStatus=await local(user('tieba-resource-status'),{operation:'status'})
  assert.ok(tiebaStatus.artifacts.find(item=>item.id===tiebaArtifact).requested_permissions.includes('访客读取贴吧用户公开主题帖，用户 UID '+tiebaUid))
  await assert.rejects(local(user('tieba-resource-no-approval'),{operation:'invoke',artifact_id:tiebaArtifact}),/当前已核验版本/)
  await approve({artifactId:tiebaArtifact})
  await flow.pulse()
  deliver(notices.at(-1))
  assert.deepEqual((await wakeExec({operation:'invoke',artifact_id:tiebaArtifact})).output,{label:'真实验收'})
  assert.equal(reads,6);assert.equal(calls,2)
  finish()
  const pure=await local(user('standing-pure-approval'),generatedInput)
  await flow.pulse()
  const pureArtifact=flow.state.getTool(pure.job_id).result.artifact_id
  assert.equal(flow.state.getArtifact(pureArtifact,{owner_scope:bodyId}).status,'approved')
  await flow.pulse()
  assert.equal(notices.at(-1)?.event.id,pure.event_id)
  deliver(notices.at(-1))
  assert.deepEqual((await wakeExec({operation:'invoke',artifact_id:pureArtifact})).output,{label:'真实验收'})
  assert.equal(reads,6);assert.equal(calls,3);assert.equal(resultFiles.size,1)
  finish()

  await flow.close()
  idle=false
  const secondSession='fixture-second-owner-session',busy=new Set([sid,secondSession])
  const firstStarted=Promise.withResolvers(),firstFinished=Promise.withResolvers(),laneStarts=[]
  const laneHost={...host,async develop(input){
    laneStarts.push(input.job.id)
    if(laneStarts.length===1){
      firstStarted.resolve()
      await firstFinished.promise
    }
    return host.develop()
  }}
  const laneMcp={...mcp,async verify({digest,spec}){
    if(!spec)return mcp.verify()
    return {fixtures:3,digest,tool:spec.name,spec_digest:workflowToolSpecDigest(spec)}
  }}
  flow=setup(options,join(dir,'owner-scheduling.sqlite'),laneMcp,{
    host:laneHost,ownerIdle:event=>!busy.has(event.envelope.session_id),
  })
  const backloggedComparison={operation:'build',before:capture('asset-before'),after:capture('asset-after'),reason:'模拟未核验来源'}
  const legacy=await local({...user('backlogged-legacy'),actor_uid:'other-source'},backloggedComparison)
  now++
  const unrelated=await local({...user('no-direct-local-owner'),actor_uid:'other-source'},generatedInput)
  now++
  const first=await local(user('owner-first'),generatedInput)
  await flow.pulse()
  assert.equal(flow.state.getTool(first.job_id).status,'pending','the initiating owner session still has an active turn')
  assert.deepEqual(laneStarts,[])

  busy.delete(sid)
  const running=flow.pulse()
  try{
    await Promise.race([firstStarted.promise,running])
    assert.deepEqual(laneStarts,[first.job_id],'the explicit local request can use the slot during platform backlog')
    const second=await flow.execute(generatedInput,{sessionId:secondSession,owner:{...user('owner-second'),session_id:secondSession}})
    busy.delete(secondSession)
    await flow.pulse()
    assert.deepEqual(laneStarts,[first.job_id],'an unrelated idle origin cannot start a second development flight')
    assert.equal(flow.state.getTool(second.job_id).status,'pending')
    busy.add(secondSession)
    assert.equal(flow.state.getTool(legacy.job_id).status,'pending','comparison without a trusted local origin still yields to the platform backlog')
    assert.equal(flow.state.getTool(unrelated.job_id).status,'pending','only verified local owner requests bypass the platform backlog')
  }finally{firstFinished.resolve()}
  await running
  const built=flow.state.getTool(first.job_id), beforeOwnerNotice=notices.length
  assert.equal(built.status,'completed')
  assert.equal(flow.state.getArtifact(built.result.artifact_id,{owner_scope:bodyId}).status,'pending')
  await flow.pulse()
  assert.equal(notices.length,beforeOwnerNotice,'verification does not bypass explicit authorization')
  await approve({artifactId:built.result.artifact_id})
  busy.add(sid)
  await flow.pulse()
  assert.equal(notices.length,beforeOwnerNotice,'authorization does not dispatch while the initiating session is busy')
  busy.delete(sid)
  await flow.pulse()
  const [ownerNotice]=notices.slice(beforeOwnerNotice)
  assert.equal(ownerNotice?.event.id,first.event_id)
  assert.equal(ownerNotice.result.status,'ready')
  deliver(ownerNotice)
  finish()
  await flow.pulse()
  assert.equal(notices.length,beforeOwnerNotice+1)
  assert.equal(flow.state.getContinuation(first.event_id).dispatch_revision,1)
  assert.equal(flow.state.getTool(legacy.job_id).status,'pending')
  idle=true
  await flow.pulse()
  assert.equal(flow.state.getTool(legacy.job_id).status,'completed','comparison without a trusted local origin starts when the platform queue clears')

  await flow.close()
  idle=false
  let comparisonOriginIdle=false, blockBackgroundDuringDelivery=false
  const comparisonHost={...host,async prepareContinuation(event,row,result,origin){
    if (blockBackgroundDuringDelivery) {
      idle=false
      blockBackgroundDuringDelivery=false
    }
    return host.prepareContinuation(event,row,result,origin)
  }}
  flow=setup(approvalOptions,join(dir,'owner-comparison-scheduling.sqlite'),mcp,
    {host:comparisonHost,ownerIdle:()=>comparisonOriginIdle})
  const compareRequest={...backloggedComparison,before:capture('asset-before'),after:capture('asset-after')}
  const background=await local({...user('background-comparison'),actor_uid:'other-source'},compareRequest)
  now++
  const foreground=await local(user('foreground-comparison'),compareRequest)
  const compareNotices=notices.length,compareBuilds=builds,compareInvocations=invocations
  await flow.pulse()
  assert.equal(builds,compareBuilds,'the initiating session must finish its turn before comparison development')

  comparisonOriginIdle=true
  await flow.pulse()
  assert.equal(builds,compareBuilds+1)
  assert.equal(flow.state.getTool(background.job_id).status,'pending')
  const {artifact_id:comparisonArtifact}=flow.state.getTool(foreground.job_id).result
  await flow.pulse()
  assert.equal(notices.length,compareNotices,'a verified comparison must still wait for explicit approval')
  await approve({artifactId:comparisonArtifact})
  comparisonOriginIdle=false
  await flow.pulse()
  assert.equal(notices.length,compareNotices,'authorization must wait for its own session to become idle')
  comparisonOriginIdle=true
  await flow.pulse()
  const [comparisonNotice]=notices.slice(compareNotices)
  assert.equal(comparisonNotice?.event.id,foreground.event_id)
  deliver(comparisonNotice)
  assert.deepEqual((await flow.execute({operation:'invoke',artifact_id:comparisonArtifact},{sessionId:sid})).added,['丙'])
  finish()
  await flow.pulse()
  assert.equal(invocations,compareInvocations+1)
  assert.equal(notices.length,compareNotices+1)
  assert.equal(flow.state.getContinuation(foreground.event_id).dispatch_revision,1)

  idle=true
  await flow.pulse()
  const {artifact_id:backgroundArtifact}=flow.state.getTool(background.job_id).result
  await approve({artifactId:backgroundArtifact})
  blockBackgroundDuringDelivery=true
  await flow.pulse()
  assert.equal(flow.state.getContinuation(background.event_id).status,'pending','background delivery must recheck the global gate after host preparation')
  assert.equal(flow.state.getContinuation(background.event_id).dispatch_revision,0)
  assert.equal(notices.length,compareNotices+1)
  idle=true
  await flow.pulse()
  assert.equal(notices.at(-1)?.event.id,background.event_id)
  assert.equal(flow.state.getContinuation(background.event_id).dispatch_revision,1)

  await flow.close()
  idle=false
  let personalOriginIdle=false,personalInvocations=0
  flow=setup(options,join(dir,'self-directed-tool.sqlite'),{...laneMcp,async call({input}){
    personalInvocations++
    return {label:input.label.trim()}
  }},{ownerIdle:()=>personalOriginIdle})
  const assertToolStatus=async(artifactId,expected)=>{
    const catalog=readNativeWorkflowToolCatalog({file:flow.file,ownerScope:bodyId,now:()=>now})
    const status=await local(user('inspect-artifact-status'),{operation:'status'})
    const item=status.artifacts.find(item=>item.id===artifactId)
    assert.deepEqual({catalog:catalog.find(item=>item.id===artifactId)?.status,workflow:item?.status},
      {catalog:expected,workflow:expected})
    assert.equal(item.approve,expected==='pending'?'允许启用工具 '+artifactId:undefined)
    assert.equal(item.deny,expected==='pending'?'拒绝启用工具 '+artifactId:undefined)
  }
  const personalDue=now+10_000
  const personalWake=await local(user('revisit-notes','稍后看看能怎么整理我记录的标签。'),{
    operation:'wake',due_at:new Date(personalDue).toISOString(),reason:'继续整理有杂空格的标签',
  })
  const personalSchedule='schedule-'+wakeCount,personalRequest={...generatedInput,catalog_module:'general'}
  now=personalDue+100
  receipts.set(personalSchedule,[receipt(personalDue,'real-tool-wake')])
  deliverWake(personalSchedule,'real-tool-wake',personalDue,{id:'foreign-session'})
  await assert.rejects(flow.execute(personalRequest,{sessionId:'foreign-session'}),/已核验/)
  deliverWake(personalSchedule,'forged-tool-wake',personalDue)
  await assert.rejects(wakeExec(personalRequest),/已核验/)
  deliverWake(personalSchedule,'real-tool-wake',personalDue)
  await assert.rejects(wakeExec(backloggedComparison),/单独授权的离线工具/)
  const selfTask=await wakeExec(personalRequest)
  assert.deepEqual(await wakeExec(personalRequest),selfTask)
  const selfEvent=flow.state.getEvent(selfTask.event_id).envelope
  assert.equal(selfEvent.parent_event_id,personalWake.event_id)
  assert.equal(selfEvent.original_task_id,'revisit-notes')
  assert.equal(selfEvent.session_id,sid)
  finish()
  await flow.pulse()
  assert.equal(flow.state.getTool(selfTask.job_id).status,'pending')
  personalOriginIdle=true
  await flow.pulse()
  const selfVersion=flow.state.getTool(selfTask.job_id).result.artifact_id
  assert.equal(flow.state.getArtifact(selfVersion,{owner_scope:bodyId}).status,'pending')
  await assertToolStatus(selfVersion,'pending')
  await flow.pulse()
  assert.equal(flow.state.getContinuation(selfTask.event_id).dispatch_revision,0)
  await approve({artifactId:selfVersion})
  await assertToolStatus(selfVersion,'approved')
  await flow.pulse()
  const selfNotice=notices.at(-1)
  assert.equal(selfNotice.event.id,selfTask.event_id)
  deliver(selfNotice)
  assert.deepEqual((await wakeExec({operation:'invoke',artifact_id:selfVersion})).output,{label:'真实验收'})
  assert.equal(personalInvocations,1)
  finish()
  await flow.pulse()
  assert.equal(flow.state.getContinuation(selfTask.event_id).dispatch_revision,1)
  const movedWake=await local(user('revisit-notes-change'),{operation:'wake',event_id:personalWake.event_id,revision:personalWake.revision,
    due_at:new Date(now+20_000).toISOString(),reason:'下次再继续'})
  await assertToolStatus(selfVersion,'stale')
  await assert.rejects(local(user('stale-wake-invoke'),{operation:'invoke',artifact_id:selfVersion}),/当前已核验版本/)

  const manual=await local(user('independent-manual-tool'),personalRequest)
  await flow.pulse()
  const manualArtifact=flow.state.getTool(manual.job_id).result.artifact_id
  await approve({artifactId:manualArtifact})
  await flow.pulse()

  const buildReminderArtifact=async(label,wake)=>{
    wake??=await local(user('artifact-reminder-'+label),{
      operation:'wake',due_at:new Date(now+10_000).toISOString(),reason:'继续整理标签',
    })
    const schedule='schedule-'+wakeCount,message='artifact-reminder-delivery-'+label,at=Date.parse(wake.due_at)
    now=at+100
    receipts.set(schedule,[receipt(at,message)])
    deliverWake(schedule,message,at)
    const task=await wakeExec(personalRequest)
    finish()
    await flow.pulse()
    const artifactId=flow.state.getTool(task.job_id).result.artifact_id
    const firedEventId=flow.state.getEvent(task.event_id).envelope.wake_scope.fired_event_id
    return {artifactId,firedEventId,wake}
  }
  const cancelReminder=({wake})=>local(user('cancel-artifact-reminder'),{operation:'cancel',event_id:wake.event_id})
  const pendingWake=await buildReminderArtifact('cancelled',movedWake)
  await assertToolStatus(pendingWake.artifactId,'pending')
  await cancelReminder(pendingWake)
  await assertToolStatus(pendingWake.artifactId,'stale')

  const stoppedWake=await buildReminderArtifact('terminated')
  flow.state.putDecision({event_id:stoppedWake.firedEventId,expected_revision:0,kind:'stop',data:{reason:'放下这次提醒'}})
  await assertToolStatus(stoppedWake.artifactId,'stale')
  await assertToolStatus(manualArtifact,'approved')

  const deniedWake=await buildReminderArtifact('denied')
  await deny(deniedWake)
  await cancelReminder(deniedWake)
  const revokedWake=await buildReminderArtifact('revoked')
  await approve(revokedWake)
  await command('revoke','停用工具',revokedWake)
  await cancelReminder(revokedWake)

  const expiringWake=await buildReminderArtifact('expired')
  await assertToolStatus(expiringWake.artifactId,'pending')
  now=flow.state.getArtifact(expiringWake.artifactId,{owner_scope:bodyId}).expires_at
  await assertToolStatus(expiringWake.artifactId,'expired')
  await assertToolStatus(deniedWake.artifactId,'denied')
  await assertToolStatus(revokedWake.artifactId,'revoked')
  console.log('PASS native workflow: scoped development, restart-safe owner approval and denial, one continuation per origin, verified wake receipts, rescheduling and cancellation')
} finally {
  await flow.close()
  fs.rmSync(dir,{recursive:true,force:true})
}
