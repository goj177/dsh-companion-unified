import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import {createHash} from 'node:crypto'
import {initNativeDefaults} from '../native/defaults.mjs'
import {NativeMemoryRuntime} from '../native/memory-runtime.mjs'
import {NativeQQ} from '../native/qq.mjs'
import {NativeStore} from '../native/store.mjs'
import {workflowAutonomousEvent,workflowInboundEvent} from '../native/workflow-events.mjs'
import {NativeWorkflowStore} from '../native/workflow-store.mjs'
import {configureNativeWorkflowApprovals} from '../native/outbox.mjs'

const root=fs.mkdtempSync(path.join(fs.realpathSync(os.tmpdir()),'native-qq-channel-workflow-'))
const oldFetch=globalThis.fetch
let networkCalls=0,clock=Date.parse('2026-11-30T04:00:00Z'),store,workflow,qq,enabled=true
globalThis.fetch=async()=>{networkCalls++;throw new Error('synthetic QQ fixture forbids network')}
const bot='30001',member='10002',other='10003',group='20001',cutoff=clock
const agents=new Map(),submitted=[],sent=[],turnSources=[]
const controlledActivities=new Map(),deferredTurns=new Set(),reminderSources=new Map(),toolSources=new Map(),sdkRequests=new Set()
const restoredSessions=[]
let beforeSyntheticSubmit
const sessions={
  async create({session_id}){
    const events=[]
    agents.set(session_id,{events,session:{header:{id:session_id},snapshotEvents:()=>[...events]}})
    return {session_id}
  },
  async resume(input){restoredSessions.push(input.session_id);return this.create(input)},
  get(id){return agents.get(id)},
  async prompt(input){
    const key=input.session_id+':'+(input.request_id??input.source.inbound_id)
    if(sdkRequests.has(key))return {accepted:true,duplicate:true}
    beforeSyntheticSubmit?.(input)
    input.before_submit?.()
    sdkRequests.add(key);submitted.push(input)
    return {accepted:true}
  },
  async status(){return {busy:false}},
  async flush(){},
}
const deliverEvent=async(sid,event)=>{
  const agent=agents.get(sid)
  agent.events.push(event)
  await qq.onSessionEvent(agent.session,event)
}
const begin=async(sid,turn)=>deliverEvent(sid,{type:'turn/start',data:{turn}})
const committed=async(sid,inboundIds)=>{
  for(const inboundId of inboundIds){
    const input=submitted.findLast(row=>row.source.inbound_id===inboundId)
    assert.ok(input)
    const message={id:'sdk:'+(input.request_id??inboundId),role:'user',source:input.source,content:input.content}
    await deliverEvent(sid,{type:'user/message',data:{message}})
  }
}
const end=async(sid,turn,text,{assistantTurn=turn}={})=>{
  await deliverEvent(sid,{type:'assistant/message',data:{turn:assistantTurn,message:{role:'assistant',content:[{type:'text',text}]}}})
  await deliverEvent(sid,{type:'turn/end',data:{turn,reason:{kind:'completed'}}})
}
const incoming=async(id,actor=member,{privateChat=false,old=false}={})=>qq.receive({post_type:'message',message_type:privateChat?'private':'group',
  self_id:bot,user_id:actor,group_id:group,message_id:String(id),time:(old?cutoff-1000:clock)/1000,
  raw_message:(privateChat?'':'[CQ:at,qq='+bot+'] ')+'合成的对话 '+id,sender:{nickname:'合成测试者'}})
const reply=(sid,conversation,id)=>({session_id:sid,conversation_id:conversation,origin:'reply',
  segments:[{type:'text',text:'合成发件 '+id}],idempotency_key:id})

try{
  store=new NativeStore({file:path.join(root,'companion.sqlite'),create:true,now:()=>clock})
  workflow=new NativeWorkflowStore({file:path.join(root,'workflow.sqlite'),now:()=>clock})
  configureNativeWorkflowApprovals(store,()=>workflow)
  initNativeDefaults(store,{now:clock})
  const change=(id,mutate)=>{const current=store.getDocument(id);store.putDocument({id,type:current.type,expected_revision:current.revision,value:mutate(current.value)})}
  change('qq',value=>({...value,enabled:true,qq:{...value.qq,transport:{...value.qq.transport,mode:'forward',url:'ws://fixture.invalid:3001'},
    access:{...value.qq.access,dm_policy:'allowlist',allowed_private_uids:[member],group_policy:'allowlist',allowed_group_uids:[group]},
    conversation:{...value.qq.conversation,interim_messages:true,interim_recall:false}}}))
  change('activity',value=>({...value,qq:{...value.qq,group_conversations:['group:'+group],quiet_start_hour:1,quiet_end_hour:8}}))
  const memory=new NativeMemoryRuntime({store,now:()=>clock})
  const transport={connected:true,async start(){this.connected=true},async stop(){this.connected=false},
    async call(api,args,{mark_started}={}){
      if(api==='get_login_info')return {status:'ok',retcode:0,data:{user_id:bot,nickname:'合成机器人'}}
      assert.match(api,/^send_(?:private|group)_msg$/)
      mark_started()
      sent.push({api,args})
      return {status:'ok',retcode:0,data:{message_id:String(1_000_000+sent.length)}}
    }}
  const events=source=>source.activity?source.scope.envelopes.map(envelope=>workflow.recordEvent(envelope).event):source.records.map(row=>{
    const evidence=row.evidence_ref?store.db.prepare(`SELECT id,platform,actor_uid,conversation_id,direction,source_type,
      source_message_id,source_at,visibility,status FROM evidence WHERE id=?`).get(row.evidence_ref):null
    const envelope=workflowInboundEvent(row,{sessionId:source.session_id,accountId:source.account_uid,evidence})
    assert.ok(envelope)
    return workflow.recordEvent(envelope).event
  })
  function decide(source,kind){
    turnSources.push(source)
    for(const event of events(source)){
      const prior=workflow.getDecision(event.id)
      if(!prior||['wake','build_tool'].includes(prior.kind)&&prior.data.turn_id!==source.turn_id)workflow.putDecision({
        event_id:event.id,expected_revision:prior?.revision??0,kind,data:{session_id:source.session_id,turn_id:source.turn_id},
      })
    }
  }
  const makeQQ=()=>new NativeQQ({store,session_controller:sessions,memory_runtime:memory,connection_factory:()=>transport,now:()=>clock,
    channel_workflow:{enabled:({source_at,received_at})=>enabled&&received_at>=cutoff&&source_at>=cutoff,
      decide:({source,kind})=>decide(source,kind),authorize:({source})=>({decisions:events(source).map(event=>{
        const decision=workflow.getDecision(event.id)
        if(!(source.activity?decision?.kind==='act'&&decision.data?.session_id===source.session_id&&decision.data?.turn_id===source.scope.turn_id
          :['reply','refuse'].includes(decision?.kind)))throw Error('当轮没有授权发件决定')
        return {event_id:event.id,decision_revision:decision.revision}
      })}),bindAction:input=>workflow.bindChannelAction(input),assertAction:input=>workflow.assertChannelAction(input),
      originReminderSource:id=>reminderSources.get(id),
      originToolSource:id=>toolSources.get(id),
      deferred:source=>deferredTurns.has(source.turn_id),
      isControlledActivity:id=>controlledActivities.has(id),activityScope:({session_id,sdk_turn_id,conversation_id})=>{
        const source=controlledActivities.get(session_id)
        return source?.turn_id===sdk_turn_id&&source?.conversation_id===conversation_id?source:null
      }}})
  qq=makeQQ()
  await qq.start()
  const first=await incoming(1)
  assert.deepEqual(qq._job(first.inbound_id).metadata.workflow_account,{account_uid:bot,provider:'onebot'})
  assert.equal((await incoming(1)).reason,'duplicate')
  await begin(first.session_id,1)
  await assert.rejects(qq.prepare(reply(first.session_id,'group:'+group,'before-sdk-commit')),/未绑定本轮真实来源/)
  await committed(first.session_id,[first.inbound_id])
  const firstScope=qq.workflowSource(first.session_id,{agent:agents.get(first.session_id)})
  assert.deepEqual(firstScope.inbound_ids,[first.inbound_id]);assert.equal(firstScope.records[0].evidence_ref,first.evidence_id)
  await assert.rejects(qq.prepare(reply(first.session_id,'group:'+group,'media-before-decision')),/没有授权发件决定/)
  await end(first.session_id,1,'已阅读合成来源。')
  assert.equal(sent.length,1);assert.equal(sent[0].api,'send_group_msg');assert.equal(sent[0].args.group_id,group)
  const firstEvent=events(firstScope)[0],firstAction=workflow.channelActions(firstEvent.id)[0]
  assert.equal(qq.outbox.get(firstAction.action_id).status,'confirmed')
  assert.equal(workflow.getDecision(firstEvent.id).kind,'reply')

  const silence=await incoming(2)
  await begin(silence.session_id,2);await committed(silence.session_id,[silence.inbound_id])
  const silenceScope=qq.workflowSource(silence.session_id)
  await end(silence.session_id,2,'[[COMPANION_SKIP]]')
  assert.equal(workflow.getDecision(events(silenceScope)[0].id).kind,'silence');assert.equal(sent.length,1)

  const stale=await incoming(3)
  await begin(stale.session_id,3);await committed(stale.session_id,[stale.inbound_id])
  const staleScope=qq.workflowSource(stale.session_id)
  await end(stale.session_id,3,'上一轮残留正文。',{assistantTurn:2})
  assert.equal(workflow.getDecision(events(staleScope)[0].id).kind,'silence');assert.equal(sent.length,1)

  const [left,right]=[await incoming(4),await incoming(5,other)]
  await begin(left.session_id,4);await committed(left.session_id,[left.inbound_id,right.inbound_id])
  assert.equal(qq.workflowSource(left.session_id),null,'mixed author group rounds have no shared outbound grant')
  await end(left.session_id,4,'混合作者不能互用原文。');assert.equal(sent.length,1)

  change('settings',value=>({...value,memory:{...value.memory,enabled:false}}))
  const pending=await incoming(6,member,{privateChat:true})
  await begin(pending.session_id,5);await committed(pending.session_id,[pending.inbound_id])
  const pendingScope=qq.workflowSource(pending.session_id)
  assert.ok(pendingScope);assert.equal(pendingScope.records[0].evidence_ref,null)
  decide(pendingScope,'reply')
  const action=await qq.prepare(reply(pending.session_id,'private:'+member,'authorized-but-revoked'),{approval:'authorized'})
  const pendingEvent=events(pendingScope)[0]
  const before=workflow.getDecision(pendingEvent.id)
  assert.deepEqual(action.action.target.channel_workflow,{turn_id:pendingScope.turn_id,account_uid:bot,provider:'onebot'})
  workflow.putDecision({event_id:pendingEvent.id,expected_revision:before.revision,kind:'silence'})
  enabled=false
  assert.equal((await qq.dispatch(action.action.id)).status,'blocked','stored workflow proof remains mandatory after disable')
  assert.equal(sent.length,1)
  await end(pending.session_id,5,'[[COMPANION_SKIP]]')

  enabled=true
  const queued=await incoming(7,member,{privateChat:true})
  await begin(queued.session_id,6);await committed(queued.session_id,[queued.inbound_id]);decide(qq.workflowSource(queued.session_id),'reply')
  const accountAction=await qq.prepare(reply(queued.session_id,'private:'+member,'changed-bot'),{approval:'authorized'})
  qq.self_uid='30002'
  assert.equal((await qq.dispatch(accountAction.action.id)).status,'blocked','the durable action cannot follow a changed QQ bot')
  qq.self_uid=bot
  await end(queued.session_id,6,'[[COMPANION_SKIP]]')

  const old=await incoming(8,member,{old:true})
  assert.equal(qq._job(old.inbound_id).metadata.workflow_account,undefined)

  const conversation='group:'+group
  const proactive=async(turn,{controlled=true,withSource=true}={})=>{
    const {session_id:sid}=await qq.prepareAutonomous(conversation)
    const dedupe_key=createHash('sha256').update('fixture-activity:'+turn).digest('hex'),task_id='activity:'+dedupe_key
    const batchId='activity-batch:fixture-'+turn
    const envelope=workflowAutonomousEvent({id:task_id,platform:'qq',kind:'activity.chat',status:'leased',created_at:clock,
      target:{target:'group',conversation_id:conversation},metadata:{record_type:'activity_task',schema_version:1,
        execution:'model',trigger:'autonomous',human:false,heavy:true,batch_id:batchId,dedupe_key}},
    {sessionId:sid,accountId:bot,batchId})
    assert.ok(envelope)
    const source={activity:true,scope:{session_id:sid,turn_id:batchId,envelopes:[envelope]},
      session_id:sid,turn_id:String(turn),account_uid:bot,provider:'onebot',conversation_id:conversation,task_id}
    if(controlled)controlledActivities.set(sid,withSource?source:null)
    await begin(sid,turn)
    const recordDecision=kind=>{
      const [event]=events(source)
      const decision=workflow.putDecision({event_id:event.id,expected_revision:workflow.getDecision(event.id)?.revision??0,
        kind,data:{session_id:sid,turn_id:batchId}})
      return {event,decision}
    }
    return {sid,source,turn,recordDecision}
  }
  const sentBeforeActivity=sent.length
  const act=await proactive(11)
  await assert.rejects(qq.prepare(reply(act.sid,conversation,'activity-before-decision'),{approval:'authorized'}),/没有授权发件决定/)
  const {event:actEvent}=act.recordDecision('act')
  await deliverEvent(act.sid,{type:'assistant/message',data:{turn:act.turn,message:{role:'assistant',content:[{type:'text',text:'中间候选不发送。'}]}}})
  await end(act.sid,act.turn,'合成主动最终消息。')
  assert.equal(sent.length,sentBeforeActivity+1,'only the final authorized proactive message may send')
  const actAction=qq.outbox.get(workflow.channelActions(actEvent.id)[0].action_id)
  assert.equal(actAction.status,'confirmed')
  assert.equal(actAction.target.channel_workflow.activity,true)
  assert.equal(actAction.target.channel_workflow.task_id,act.source.task_id)

  for(const [turn,kind] of [[12,'read'],[13,'silence'],[14,'stop'],[15,null]]){
    const task=await proactive(turn)
    if(kind)task.recordDecision(kind)
    await end(task.sid,turn,'没有行动决定时不应该发出这句话。')
    assert.equal((await qq.awaitDelivery(task.sid,turn)).status,'skipped')
  }
  const missing=await proactive(16,{withSource:false})
  await assert.rejects(qq.prepare(reply(missing.sid,conversation,'activity-unbound'),{approval:'authorized'}),/缺少本轮已核验的活动来源/)
  await end(missing.sid,missing.turn,'受控但没有本机来源。')
  const failure=await proactive(17)
  failure.recordDecision('act')
  await deliverEvent(failure.sid,{type:'assistant/message',data:{turn:failure.turn,message:{role:'assistant',content:[{type:'text',text:'失败前的局部候选。'}]}}})
  await deliverEvent(failure.sid,{type:'turn/end',data:{turn:failure.turn,reason:{kind:'error'}}})
  assert.equal(sent.length,sentBeforeActivity+1,'missing source, non-action decisions, and model failures emit no replies or notices')

  const revoked=await proactive(18)
  revoked.recordDecision('act')
  const revokedAction=await qq.prepare({...reply(revoked.sid,conversation,'activity-revoked'),origin:'proactive'},{approval:'authorized'})
  revoked.recordDecision('silence')
  await end(revoked.sid,revoked.turn,'[[COMPANION_SKIP]]')
  await qq.releaseAutonomous(revoked.sid)
  await qq.flush()
  assert.equal(qq.outbox.get(revokedAction.action.id).status,'blocked','delayed delivery rechecks the current saved act')
  assert.equal(sent.length,sentBeforeActivity+1)

  const delayed=await proactive(19)
  delayed.recordDecision('act')
  const delayedAction=await qq.prepare({...reply(delayed.sid,conversation,'activity-valid-delayed'),origin:'proactive'},{approval:'authorized'})
  await end(delayed.sid,delayed.turn,'[[COMPANION_SKIP]]')
  await qq.releaseAutonomous(delayed.sid)
  await qq.flush()
  assert.equal(qq.outbox.get(delayedAction.action.id).status,'confirmed','an approved outbox action can safely outlive its SDK session')
  assert.equal(sent.length,sentBeforeActivity+2)

  const legacy=await proactive(20,{controlled:false})
  await end(legacy.sid,legacy.turn,'已有自主任务按原方式发送。')
  assert.equal(sent.length,sentBeforeActivity+3)
  change('settings',value=>({...value,memory:{...value.memory,enabled:true}}))
  const deferredInbound=async(sourceId,turn,{tool=false,privateChat=true}={})=>{
    clock+=1000
    const received=await incoming(sourceId,member,{privateChat})
    await begin(received.session_id,turn)
    assert.equal(qq.deferredInboundSource(received.session_id),null,'SDK must consume the real original input before deferring')
    await committed(received.session_id,[received.inbound_id])
    const source=qq.deferredInboundSource(received.session_id,{agent:agents.get(received.session_id)})
    assert.ok(source)
    const event=events(qq.workflowSource(received.session_id))[0]
    const handoff_id='event:'+createHash('sha256').update((tool?'synthetic-tool-handoff:':'synthetic-official-reminder:')+sourceId).digest('hex')
    workflow.putDecision({event_id:event.id,expected_revision:0,kind:tool?'build_tool':'wake',data:{session_id:source.session_id,turn_id:source.turn_id}})
    deferredTurns.add(source.turn_id)
    if(tool)toolSources.set(handoff_id,{source,dispatch_ready:false})
    else reminderSources.set(handoff_id,source)
    return {...received,turn,source,event,handoff_id}
  }
  const handoff=entry=>qq.requeueDeferredInbound({handoff_id:entry.handoff_id,...entry.source})
  const oldSendCount=sent.length
  const deferred=await deferredInbound(31,31)
  assert.equal(qq.deferredInboundSource(deferred.session_id,{agent:{session:agents.get(deferred.session_id).session}}),null)
  assert.equal(qq.requeueDeferredInbound({...deferred.source,handoff_id:'event:'+'b'.repeat(64)}),'blocked')
  assert.equal(qq.requeueDeferredInbound({...deferred.source,handoff_id:deferred.handoff_id,request_digest:'f'.repeat(64)}),'blocked')
  assert.equal(qq.requeueDeferredInbound({...deferred.source,handoff_id:deferred.handoff_id,actor_uid:other}),'blocked')
  assert.equal(handoff(deferred),'waiting','leave a still-running old turn untouched')
  await assert.rejects(qq.prepare(reply(deferred.session_id,'private:'+member,'time-to-defer')),/已延期/)
  await end(deferred.session_id,31,'这段旧回合的正文不能发。')
  assert.equal(qq._job(deferred.source.turn_id).metadata.workflow_deferred,true)
  assert.equal(qq._job(deferred.source.turn_id).metadata.delivery_status,'skipped')
  assert.equal(sent.length,oldSendCount)
  assert.equal(qq._job(deferred.inbound_id).status,'completed')
  const original=qq._job(deferred.inbound_id)
  const priorInboundCount=store.db.prepare("SELECT COUNT(*) n FROM actions WHERE kind='qq.inbound'").get().n
  const priorEvidenceCount=store.db.prepare("SELECT COUNT(*) n FROM evidence WHERE platform='qq' AND direction='in'").get().n
  qq.self_uid=other
  assert.equal(handoff(deferred),'blocked')
  qq.self_uid=bot
  transport.connected=false
  assert.equal(handoff(deferred),'waiting')
  transport.connected=true
  change('qq',value=>({...value,enabled:false}))
  assert.equal(handoff(deferred),'blocked')
  change('qq',value=>({...value,enabled:true}))
  change('qq',value=>({...value,qq:{...value.qq,access:{...value.qq.access,allowed_private_uids:[]}}}))
  assert.equal(handoff(deferred),'blocked')
  change('qq',value=>({...value,qq:{...value.qq,access:{...value.qq.access,allowed_private_uids:[member]}}}))
  const bindingId=qq._binding('private:'+member).id
  change(bindingId,value=>({...value,retired:true}))
  assert.equal(handoff(deferred),'blocked')
  change(bindingId,value=>({...value,retired:false,session_id:'other-companion-session'}))
  assert.equal(handoff(deferred),'blocked')
  change(bindingId,value=>({...value,session_id:deferred.session_id}))
  assert.equal(handoff(deferred),'requeued')
  assert.equal(handoff(deferred),'duplicate')
  const claimed=qq._job(deferred.inbound_id)
  assert.equal(claimed.status,'queued')
  assert.equal(claimed.metadata.assigned_turn,null)
  assert.equal(claimed.metadata.origin_reminder_receipt,deferred.handoff_id)
  for(const key of ['id','request_digest','body_digest','body','source_evidence_id','created_at'])assert.equal(claimed[key],original[key])
  assert.deepEqual(claimed.target,original.target)
  assert.equal((await qq.drain('private:'+member)).submitted,true)
  assert.equal(submitted.at(-1).request_id,'qq-origin-resume:'+deferred.handoff_id)
  assert.equal(submitted.at(-1).source.inbound_id,deferred.inbound_id)
  assert.equal(submitted.at(-1).source.humanEvidenceId,deferred.evidence_id)
  await begin(deferred.session_id,32)
  await committed(deferred.session_id,[deferred.inbound_id])
  const resumed=qq.workflowSource(deferred.session_id)
  assert.equal(resumed.inbound_id,deferred.inbound_id)
  assert.notEqual(resumed.turn_id,deferred.source.turn_id)
  assert.equal(events(resumed)[0].id,deferred.event.id)
  assert.equal(qq.deferredInboundSource(deferred.session_id),null,'this original inbound has already spent its reminder fence')
  await assert.rejects(qq.prepare(reply(deferred.session_id,'private:'+member,'resumed-before-current-decision')),/没有授权发件决定/)
  await end(deferred.session_id,32,'已按原来的合成问题继续回复。')
  const [resumedBinding]=workflow.channelActions(deferred.event.id),resumedAction=qq.outbox.get(resumedBinding.action_id)
  assert.equal(sent.length,oldSendCount+1)
  assert.equal(sent.at(-1).args.user_id,member)
  assert.equal(resumedAction.status,'confirmed')
  assert.equal(resumedAction.source_evidence_id,deferred.evidence_id)
  assert.equal(resumedAction.receipt.accepted,true)
  assert.equal(resumedAction.target.channel_workflow.turn_id,resumed.turn_id)
  assert.equal(workflow.getDecision(deferred.event.id).data.turn_id,resumed.turn_id)
  assert.equal(handoff(deferred),'duplicate')
  const originalProvider=qq.connectionProvider
  qq.connectionProvider='official'
  assert.throws(()=>qq._officialReminderReplyAnchor({read:()=>null},resumedAction),/未改为主动发送/)
  assert.throws(()=>qq._officialReminderReplyAnchor({read:()=>({kind:'message',scope:'private:'+member,user:other})},resumedAction),/未改为主动发送/)
  assert.equal(qq._officialReminderReplyAnchor({read:id=>id===deferred.source.source_message_id?{kind:'message',scope:'private:'+member,user:member}:null},resumedAction),deferred.source.source_message_id)
  qq.connectionProvider=originalProvider
  assert.equal(await qq.drain('private:'+member),undefined)
  assert.equal(store.db.prepare("SELECT COUNT(*) n FROM actions WHERE kind='qq.inbound'").get().n,priorInboundCount)
  assert.equal(store.db.prepare("SELECT COUNT(*) n FROM evidence WHERE platform='qq' AND direction='in'").get().n,priorEvidenceCount)
  const secondReceipt={...deferred,handoff_id:'event:'+'c'.repeat(64)}
  reminderSources.set(secondReceipt.handoff_id,secondReceipt.source)
  assert.equal(handoff(secondReceipt),'blocked')

  const canceled=await deferredInbound(33,33)
  await end(canceled.session_id,33,'原轮不自动发送。')
  assert.equal(handoff(canceled),'requeued')
  beforeSyntheticSubmit=input=>{if(input.request_id===('qq-origin-resume:'+canceled.handoff_id))reminderSources.delete(canceled.handoff_id)}
  assert.equal((await qq.drain('private:'+member)).status,'blocked')
  assert.equal(qq._job(canceled.inbound_id).status,'blocked')
  assert.equal(handoff(canceled),'blocked')
  beforeSyntheticSubmit=undefined

  const writes=await deferredInbound(34,34)
  await end(writes.session_id,34,'原轮不自动发送。')
  const priorWrite=qq.outbox.prepare({platform:'qq',kind:'qq.send',target:{conversation_id:'private:'+member,session_id:writes.session_id,origin:'reply'},body:'合成旧写入',approval:'required',idempotency_key:'fixture-existing-origin-write',source_evidence_id:writes.evidence_id}).action
  for(const status of ['draft','queued','leased','unknown','confirmed']){
    store.db.prepare('UPDATE actions SET status=? WHERE id=?').run(status,priorWrite.id)
    assert.equal(handoff(writes),'blocked','old '+status+' native write disallows reopening the inbound')
  }
  assert.equal(qq._job(writes.inbound_id).status,'completed')
  assert.equal(sent.length,oldSendCount+1)

  const beforeToolSends=sent.length,privateConversation='private:'+member
  const tool=await deferredInbound(35,35,{tool:true})
  assert.equal(handoff(tool),'waiting')
  await end(tool.session_id,35,'旧 SDK 回合不得发表。')
  const toolOriginal=qq._job(tool.inbound_id)
  const setReady=entry=>toolSources.set(entry.handoff_id,{source:entry.source,dispatch_ready:true})
  assert.equal(qq._job(tool.source.turn_id).metadata.workflow_deferred,true)
  assert.equal(qq._job(tool.source.turn_id).metadata.delivery_status,'skipped')
  assert.equal(sent.length,beforeToolSends)
  assert.equal(handoff(tool),'requeued')
  assert.equal(handoff(tool),'duplicate')
  reminderSources.set(tool.handoff_id,tool.source)
  assert.equal(handoff(tool),'blocked','dual authorities for a single receipt are rejected')
  reminderSources.delete(tool.handoff_id)
  const priorSubmissions=submitted.length
  assert.deepEqual(await qq.drain(privateConversation),{queued:true})
  await qq.stop()
  agents.delete(tool.session_id)
  qq=makeQQ()
  await qq.start()
  assert.deepEqual(await qq.drain(privateConversation),{queued:true})
  assert.equal(submitted.length,priorSubmissions,'restarting before workflow completion leaves the native job held')
  assert.equal(restoredSessions.includes(tool.session_id),false,'a held handoff does not resume the SDK session')
  assert.equal(qq._job(tool.inbound_id).status,'queued')
  assert.deepEqual(qq._job(tool.inbound_id).target,toolOriginal.target)
  assert.equal(qq._job(tool.inbound_id).request_digest,toolOriginal.request_digest)
  assert.equal(qq._job(tool.inbound_id).source_evidence_id,toolOriginal.source_evidence_id)

  setReady(tool)
  beforeSyntheticSubmit=input=>{
    if(input.request_id==='qq-origin-resume:'+tool.handoff_id)toolSources.set(tool.handoff_id,{source:tool.source,dispatch_ready:false})
  }
  assert.deepEqual(await qq.drain(privateConversation),{submitted:false,status:'queued'})
  assert.equal(submitted.length,priorSubmissions,'the final pre-submit check can release a waiting handoff without consuming it')
  beforeSyntheticSubmit=undefined
  setReady(tool)
  assert.equal((await qq.drain(privateConversation)).submitted,true)
  assert.deepEqual(restoredSessions.filter(id=>id===tool.session_id),[tool.session_id])
  assert.equal(submitted.at(-1).request_id,'qq-origin-resume:'+tool.handoff_id)
  assert.equal(submitted.at(-1).source.inbound_id,toolOriginal.id)
  await begin(tool.session_id,36)
  await committed(tool.session_id,[toolOriginal.id])
  assert.equal(events(qq.workflowSource(tool.session_id))[0].id,tool.event.id)
  await end(tool.session_id,36,'原来信工具任务复议后的最终回复。')
  const toolActions=workflow.channelActions(tool.event.id)
  assert.equal(toolActions.length,1)
  assert.equal(qq.outbox.get(toolActions[0].action_id).receipt.accepted,true)
  assert.equal(handoff(tool),'duplicate')
  await qq.flush()
  assert.equal(sent.length,beforeToolSends+1)

  const groupTool=await deferredInbound(37,37,{tool:true,privateChat:false})
  await end(groupTool.session_id,37,'申请隔离工具之后旧群聊不会发。')
  const groupJob=qq._job(groupTool.inbound_id)
  const replaceMetadata=store.db.prepare('UPDATE actions SET metadata_json=? WHERE id=?')
  replaceMetadata.run(JSON.stringify({...groupJob.metadata,mention_uids:[]}),groupJob.id)
  assert.equal(handoff(groupTool),'blocked','a callback cannot substitute for evidence that a group message actually mentioned the bot')
  replaceMetadata.run(JSON.stringify(groupJob.metadata),groupJob.id)
  assert.equal(handoff(groupTool),'requeued')
  assert.deepEqual(await qq.drain(conversation),{queued:true})
  setReady(groupTool)
  assert.equal((await qq.drain(conversation)).submitted,true)
  await begin(groupTool.session_id,38)
  await committed(groupTool.session_id,[groupTool.inbound_id])
  assert.equal(qq.workflowSource(groupTool.session_id).conversation_id,conversation)
  await end(groupTool.session_id,38,'[[COMPANION_SKIP]]')
  assert.equal(handoff(groupTool),'duplicate')
  assert.equal(sent.length,beforeToolSends+1,'a resolved handoff can resume the original group and still choose silence')

  const revokedTool=await deferredInbound(39,39,{tool:true})
  await end(revokedTool.session_id,39,'原回合保持静默。')
  assert.equal(handoff(revokedTool),'requeued')
  toolSources.delete(revokedTool.handoff_id)
  assert.equal((await qq.drain(privateConversation)).status,'blocked')
  assert.equal(qq._job(revokedTool.inbound_id).status,'blocked')
  assert.equal(handoff(revokedTool),'blocked')
  assert.equal(sent.length,beforeToolSends+1)
  // An owner mention arriving mid-answer must not invalidate the first
  // source or become a submitted message with no turn of its own.
  change('activity',v=>({...v,qq:{...v.qq,owner_conversation:'private:'+member}}))
  change('qq',v=>({...v,qq:{...v.qq,conversation:{...v.qq.conversation,new_message_policy:'steer'}}}))
  let steers=0
  sessions.steer=async input=>{steers++;return sessions.prompt(input)}
  const active=await incoming(401)
  await begin(active.session_id,401)
  await committed(active.session_id,[active.inbound_id])
  const follow=await incoming(402)
  assert.equal(qq._job(follow.inbound_id).metadata.is_admin,true)
  assert.equal(steers,0)
  assert.equal(qq._job(follow.inbound_id).status,'queued')
  assert.equal(qq.workflowSource(active.session_id).inbound_id,active.inbound_id)
  await end(active.session_id,401,'[[COMPANION_SKIP]]')
  assert.equal(qq._job(follow.inbound_id).status,'submitted')
  await begin(follow.session_id,402)
  await committed(follow.session_id,[follow.inbound_id])
  assert.equal(qq.workflowSource(follow.session_id).inbound_id,follow.inbound_id)
  const count=sent.length
  await end(follow.session_id,402,'单独回复第二条。')
  await qq.flush()
  assert.equal(sent.length,count+1)
  assert.equal(qq._job(follow.inbound_id).status,'completed')
  assert.equal(submitted.filter(x=>x.source.inbound_id===follow.inbound_id).length,1)
  const priorStatus=sessions.status
  sessions.status=async()=>({busy:true})
  const afterRestart=await incoming(403)
  assert.equal(qq._job(afterRestart.inbound_id).status,'queued')
  sessions.status=priorStatus
  await qq.stop()
  agents.delete(afterRestart.session_id)
  qq=makeQQ()
  await qq.start()
  assert.equal(restoredSessions.at(-1),afterRestart.session_id)
  assert.equal(qq._job(afterRestart.inbound_id).status,'submitted')
  await begin(afterRestart.session_id,403)
  await committed(afterRestart.session_id,[afterRestart.inbound_id])
  assert.equal(qq.workflowSource(afterRestart.session_id).inbound_id,afterRestart.inbound_id)
  await end(afterRestart.session_id,403,'重启后只回一遍。')
  await qq.flush()
  assert.equal(sent.length,count+2)
  assert.equal(submitted.filter(x=>x.source.inbound_id===afterRestart.inbound_id).length,1)
  assert.equal(networkCalls,0)
  assert.ok(turnSources.length>=4)
  console.log('PASS native QQ workflow: authenticated incoming and autonomous decisions, only current act can send, durable send fence; synthetic transport only')
  console.log('PASS native QQ origin reminder: authenticated old source and exact handoff, no prior or duplicate delivery, native original-conversation receipt after a fresh decision; synthetic transport only')
  console.log('PASS native QQ MCP handoff: private and mentioned group origins, restart with uncommitted continuation, final proof recheck, duplicate and revoked handoffs; synthetic transport only')
}finally{
  await qq?.stop()
  workflow?.close()
  store?.close()
  globalThis.fetch=oldFetch
  fs.rmSync(root,{recursive:true,force:true})
}
