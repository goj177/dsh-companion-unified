import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import {NativeActivity} from '../native/activity.mjs'
import {NativeBilibili} from '../native/bilibili.mjs'
import {NativeChannelModules} from '../native/channel-modules.mjs'
import {createNativeCore} from '../native/core.mjs'
import {initNativeDefaults} from '../native/defaults.mjs'
import {NativeOutbox} from '../native/outbox.mjs'
import {NativeStore} from '../native/store.mjs'
import {NativeChannelWorkflow} from '../native/workflow-channels.mjs'
import {workflowInboundEvent} from '../native/workflow-events.mjs'
import {NativeWorkflowStore} from '../native/workflow-store.mjs'

const directory=fs.mkdtempSync(path.join(fs.realpathSync(os.tmpdir()),'bilibili-workflow-backfill-'))
const dataDirectory=path.join(directory,'data')
const primary=path.join(dataDirectory,'companion.sqlite'),file=path.join(dataDirectory,'workflow.sqlite')
const at=Date.parse('2026-11-30T04:00:00Z'),serverTime=Math.floor(at/1000)
let clock=at
const now=()=>clock
const accountId='100',actorUid='500',objectId='9999',rootId='300',sessionId='bilibili-backfill-fixture'
const owner={owner_authorized:true,local_settings:true}
const targets={quiet:'701',unanswered:'702',unknownSend:'703',differentAccount:'704',differentRoot:'705',fresh:'706',
  deferred:'707',cancelledDeferral:'708',failedRegistration:'709',terminalStop:'710',differentReminderDigest:'711'}
const makeComment=(id,uid,parent=rootId)=>({rpid_str:id,root_str:parent==='0'?'0':rootId,parent_str:parent,
  mid:uid,member:{mid:uid,uname:'合成来者'},ctime:serverTime,content:{message:'合成公开评论 '+id}})
const rootComment=makeComment(rootId,accountId,'0')
const notice=id=>({id:'100'+id,reply_time:serverTime,user:{mid:actorUid},
  item:{subject_id:objectId,business_id:'1',source_id:id,root_id:rootId}})
let notices=Object.values(targets).map(notice),transport=[],provider,store,workflow
const originalFetch=globalThis.fetch
globalThis.fetch=async()=>{throw new Error('回归测试禁止真实网络')}

const fetcher=async(url,options={})=>{
  const target=new URL(url)
  assert.equal(options.method??'GET','GET','补查只能读取公开来源')
  transport.push(target.pathname)
  let data
  if(target.pathname==='/x/web-interface/nav')data={isLogin:true,mid:accountId,uname:'合成账号'}
  else if(target.pathname==='/x/msgfeed/reply')data={items:notices,cursor:{is_end:true}}
  else if(target.pathname==='/x/msgfeed/at')data={items:[],cursor:{is_end:true}}
  else if(target.pathname==='/x/v2/reply/reply'){
    assert.equal(target.searchParams.get('oid'),objectId)
    assert.equal(target.searchParams.get('root'),rootId)
    data={root:rootComment,replies:notices.map(item=>makeComment(item.item.source_id,actorUid))}
  }else throw new Error('意外的模拟请求 '+target.pathname)
  return Response.json({code:0,data})
}

const reopen=({create=false}={})=>{
  store=new NativeStore({file:primary,create,now})
  const activity=new NativeActivity({store,now})
  provider=new NativeBilibili({store,activity,fetcher,now,
    credentials:async()=>({sessdata:'fake-test-session',bili_jct:'a'.repeat(32)})})
  return activity
}
const finish=()=>{provider?.close();workflow?.close();store?.close();provider=store=workflow=undefined}
const reportStatus=result=>Object.fromEntries(result.items.map(item=>[item.rpid,item.status]))
const tasksFor=id=>store.db.prepare(`SELECT id,status,source_evidence_id,metadata_json FROM actions WHERE platform='bilibili'
  AND kind='activity.incoming' AND json_extract(target_json,'$.parent_reply_id')=? ORDER BY rowid`).all(id)

try{
  let activity=reopen({create:true})
  initNativeDefaults(store,{now:at})
  const modules=new NativeChannelModules({store})
  const current=modules.list().find(module=>module.id==='bilibili')
  modules.change({id:current.id,operation:'install',expected_revision:current.revision})
  store.upsertPlatformIdentity({namespace:'bilibili',platform_uid:accountId,entity_id:'account-bilibili',role:'account',display_name:'合成账号'})
  const settings=store.getDocument('bilibili')
  store.putDocument({id:settings.id,type:settings.type,expected_revision:settings.revision,value:{...settings.value,credential_ref:'fictional',
    bilibili:{...settings.value.bilibili,risk:{...settings.value.bilibili.risk,min_gap_ms:0,read_hourly:1000,read_daily:1000}}}})

  workflow=new NativeWorkflowStore({file,now})
  const channels=new NativeChannelWorkflow({workflow:{enabled:()=>true,state:workflow},readAction:()=>null})
  let registeredOrigin
  for(const [kind,id] of Object.entries(targets)){
    if(kind==='fresh')continue
    const row=await provider._resolveInbox(notice(id),{self_uid:accountId})
    assert.equal(row.source_context.addressed_to_self,true)
    const boundAccount=kind==='differentAccount'?'200':accountId
    const context=JSON.parse(row.context_text)
    context.source_context={...context.source_context,account_self_uid:boundAccount,reply_to_uid:boundAccount}
    const {task}=await provider._incoming({channel:'comment',key:row.rpid,uid:row.uid,name:row.name,
      body:row.text,context_text:JSON.stringify(context),conversation_id:`comment:${row.type}:${row.oid}:${row.root}`,
      source_at:row.ctime*1000,source_time_raw:String(row.ctime),visibility:'public',
      target:{object_type:row.type,object_id:row.oid,root_reply_id:row.root,parent_reply_id:row.rpid}})
    const metadata={...task.metadata,workflow_admission:{channel:'bilibili',since:at-1000},
      batch_id:'original-bilibili-round:'+id,model_started:true,dispatch_started:true,completed_at:at}
    store.db.prepare("UPDATE actions SET status='completed',metadata_json=? WHERE id=?").run(JSON.stringify(metadata),task.id)
    if(['quiet','differentAccount','differentRoot'].includes(kind)){
      const original=activity.get(task.id)
      const evidence=store.db.prepare('SELECT * FROM evidence WHERE id=?').get(original.source_evidence_id)
      const envelope=workflowInboundEvent(original,{sessionId,accountId:boundAccount,evidence})
      assert.equal(envelope.addressed_to_self,true)
      if(kind==='differentRoot')envelope.target.root_reply_id='999'
      const saved=channels.decide({session_id:sessionId,turn_id:metadata.batch_id,envelopes:[envelope]},
        {decision:'silence',reason:'此条无需回复'})
      assert.equal(saved.kind,'silence')
    }
    if(['deferred','cancelledDeferral','failedRegistration','terminalStop','differentReminderDigest'].includes(kind)){
      const row=activity.get(task.id),scope={session_id:sessionId,turn_id:metadata.batch_id}
      const evidence=store.db.prepare('SELECT * FROM evidence WHERE id=?').get(row.source_evidence_id)
      const envelope=workflowInboundEvent(row,{sessionId,accountId,evidence})
      const origin=workflow.recordEvent(envelope).event
      if(kind==='terminalStop'){
        workflow.putDecision({event_id:origin.id,expected_revision:0,kind:'stop',data:scope})
        continue
      }
      const original={batch_id:scope.turn_id,request_digest:kind==='differentReminderDigest'?'b'.repeat(64):row.request_digest,
        platform:row.platform,kind:row.kind,admission:metadata.workflow_admission}
      const reminder=workflow.putOriginReminder({origin,scope,original,owner_scope:'fixture-owner',session_id:'fixture-owner-reminder',
        due_at:at+300_000,expires_at:at+900_000,reason:'先处理另一项任务'})
      const scheduleId='fixture-native-reminder-'+kind
      if(kind!=='failedRegistration')workflow.bindWakeSchedule(reminder.wake.id,{expected_revision:1,schedule_id:scheduleId})
      if(kind==='cancelledDeferral'||kind==='failedRegistration')workflow.cancelWake(reminder.wake.id,{expected_revision:1})
      if(kind==='deferred')registeredOrigin={id:row.id,original,reminder,scheduleId}
    }
  }

  const outbox=new NativeOutbox({store,now})
  const unknown=outbox.prepare({platform:'bilibili',kind:'bilibili.reply',approval:'authorized',
    target:{object_type:'1',object_id:objectId,root_reply_id:rootId,parent_reply_id:targets.unknownSend},
    body:'仅用于核验未知发送不会重放'}).action
  const {authorization}=outbox.approve(unknown.id,{expected_digest:unknown.request_digest})
  const {lease_token}=outbox.lease(unknown.id,{authorization,expected_digest:unknown.request_digest})
  outbox.markNetworkStarted(unknown.id,lease_token)
  outbox.finish(unknown.id,{lease_token,outcome:'unknown'})
  const quietBefore=tasksFor(targets.quiet)
  finish()

  const workflowBytes=fs.readFileSync(file)
  activity=reopen()
  const report=await provider.reconcileToday(owner)
  assert.deepEqual(reportStatus(report),{[targets.quiet]:'original_silence',[targets.unanswered]:'queued',
    [targets.unknownSend]:'unknown_write_not_repeated',[targets.differentAccount]:'queued',
    [targets.differentRoot]:'queued',[targets.fresh]:'queued',[targets.deferred]:'original_deferred',
    [targets.cancelledDeferral]:'original_stopped',[targets.failedRegistration]:'queued',
    [targets.terminalStop]:'original_stopped',[targets.differentReminderDigest]:'queued'})
  assert.equal(report.silenced,1)
  assert.equal(report.deferred,1)
  assert.equal(report.stopped,2)
  assert.equal(report.unknown_write,1)
  assert.equal(report.queued,6)
  assert.equal(report.model_calls,0)
  assert.deepEqual(tasksFor(targets.quiet),quietBefore)
  assert.equal(tasksFor(targets.unknownSend).length,1)
  assert.equal(tasksFor(targets.unanswered).length,2)
  assert.equal(tasksFor(targets.deferred).length,1)
  assert.equal(tasksFor(targets.cancelledDeferral).length,1)
  assert.equal(tasksFor(targets.failedRegistration).length,2)
  assert.equal(tasksFor(targets.differentReminderDigest).length,2)
  assert.equal(JSON.parse(tasksFor(targets.unanswered)[1].metadata_json).trigger,'manual')
  assert.equal(tasksFor(targets.fresh).length,1)
  assert.equal(new NativeOutbox({store,now}).get(unknown.id).status,'unknown')
  const repeated=await provider.reconcileToday(owner)
  assert.equal(repeated.silenced,1)
  assert.equal(repeated.deferred,1)
  assert.equal(repeated.stopped,2)
  assert.equal(repeated.queued,0)
  assert.deepEqual(tasksFor(targets.quiet),quietBefore)
  assert.deepEqual(fs.readFileSync(file),workflowBytes,'补查只读历史决定')

  const savedFile=path.join(dataDirectory,'paused-workflow.sqlite')
  fs.renameSync(file,savedFile)
  notices=[notice(targets.quiet),notice(targets.deferred),notice(targets.cancelledDeferral)]
  const missing=await provider.reconcileToday(owner)
  assert.deepEqual(reportStatus(missing),{[targets.quiet]:'workflow_decision_unavailable',
    [targets.deferred]:'workflow_decision_unavailable',[targets.cancelledDeferral]:'workflow_decision_unavailable'})
  assert.equal(missing.unresolved,3)
  assert.equal(missing.queued,0)
  assert.equal(fs.existsSync(file),false,'补查不能创建缺失的工作流库')
  assert.deepEqual(tasksFor(targets.quiet),quietBefore)
  fs.renameSync(savedFile,file)

  const fromNotification=id=>provider._resolveInbox(notice(id),{self_uid:accountId})
  const quiet=await fromNotification(targets.quiet),deferred=await fromNotification(targets.deferred)
  const cancelledDeferral=await fromNotification(targets.cancelledDeferral)
  const oldRepair=async (date,source=quiet)=>{
    const {task}=await provider._incoming({channel:'comment',key:source.rpid,manual:true,
      dispatch_key:`today-repair:${date}:${source.rpid}`,uid:source.uid,name:source.name,body:source.text,
      context_text:source.context_text,conversation_id:`comment:${source.type}:${source.oid}:${source.root}`,
      source_at:source.ctime*1000,source_time_raw:String(source.ctime),visibility:'public',
      target:{object_type:source.type,object_id:source.oid,root_reply_id:source.root,parent_reply_id:source.rpid}})
    return task
  }
  const queuedRepair=await oldRepair('2026-11-30')
  const deferredRepair=await oldRepair('2026-11-30',deferred)
  const stoppedRepair=await oldRepair('2026-11-30',cancelledDeferral)
  const runnableRepair=activity.get(tasksFor(targets.unanswered)[1].id)
  assert.equal(provider.legacyBackfillDecision(queuedRepair),'silence')
  assert.equal(provider.legacyBackfillDecision(deferredRepair),'deferred')
  assert.equal(provider.legacyBackfillDecision(stoppedRepair),'stop')
  assert.equal(provider.legacyBackfillDecision(runnableRepair),'none')
  assert.equal(provider.legacyBackfillDecision({...queuedRepair,id:runnableRepair.id}),'none','手动任务标签不能替代精确的旧补查键')

  const activitySettings=store.getDocument('activity')
  store.putDocument({id:activitySettings.id,type:activitySettings.type,expected_revision:activitySettings.revision,
    value:{...activitySettings.value,enabled:true}})
  const core=createNativeCore({},{store,now,schedule:false,audit_only:true,runtime_root:path.join(directory,'fixture-runtime')})
  try{
    const selected=[]
    core.services.activity.runner=async batch=>{
      selected.push(...batch.tasks.map(task=>task.id))
      return {status:'not_started',retry:false,reason:'隔离验收仅记录模型收到的任务'}
    }
    const tick=await core.services.activity.tick({platform:'bilibili',execution:'model'})
    assert.equal(tick.dispatched,true)
    if(!selected.includes(runnableRepair.id))await core.services.activity.tick({platform:'bilibili',execution:'model'})
    assert.ok(selected.includes(runnableRepair.id))
    assert.ok(!selected.includes(queuedRepair.id))
    const stopped=activity.get(queuedRepair.id)
    assert.equal(stopped.status,'cancelled')
    assert.equal(stopped.metadata.attempts,0)
    assert.equal(stopped.metadata.model_started,false)
    assert.match(stopped.metadata.last_error,/原来信已决定沉默/)
    for(const repair of [deferredRepair,stoppedRepair]){
      assert.ok(!selected.includes(repair.id))
      assert.equal(activity.get(repair.id).status,'cancelled')
      assert.equal(activity.get(repair.id).metadata.attempts,0)
    }
  }finally{await core.close()}

  // A scan straddling midnight can already have made a draft under the prior day’s repair key.
  const currentOutbox=new NativeOutbox({store,now})
  for(const [source,decision,reason] of [[quiet,'silence',/原来信已决定沉默/],
    [deferred,'deferred',/原来信已延期或结束/],[cancelledDeferral,'stop',/原来信已延期或结束/]]){
    const finishedRepair=await oldRepair('2026-11-29',source),roundId='previous-backfill-run:'+source.rpid
    const metadata={...finishedRepair.metadata,batch_id:roundId,model_started:true,completed_at:at}
    store.db.prepare("UPDATE actions SET status='completed',metadata_json=? WHERE id=?").run(JSON.stringify(metadata),finishedRepair.id)
    assert.equal(provider.legacyBackfillDecision(activity.get(finishedRepair.id)),decision)
    const prepared=currentOutbox.prepare({platform:'bilibili',kind:'bilibili.reply',approval:'authorized',
      source_evidence_id:finishedRepair.source_evidence_id,
      target:{object_type:source.type,object_id:source.oid,root_reply_id:source.root,parent_reply_id:source.rpid},
      body:'旧补查已经保存但仍未提交的假设回帖'})
    store.db.prepare("UPDATE actions SET metadata_json=json_set(metadata_json,'$.prepared_in',json(?)) WHERE id=?").run(
      JSON.stringify({task_id:roundId,round_id:roundId}),prepared.action.id)
    const beforeSubmit=transport.length
    const lease=currentOutbox.lease(prepared.action.id,{authorization:prepared.authorization,expected_digest:prepared.action.request_digest})
    let marks=0
    const blocked=await provider.submit(lease.action,{mark_network_started:()=>{marks++}})
    assert.equal(blocked.outcome,'blocked')
    assert.match(blocked.detail,reason)
    assert.equal(marks,0)
    assert.equal(transport.length,beforeSubmit)
    currentOutbox.finish(prepared.action.id,{lease_token:lease.lease_token,...blocked})
    assert.equal(currentOutbox.get(prepared.action.id).status,'blocked')
  }
  assert.equal(currentOutbox.get(unknown.id).status,'unknown')

  const {id,original,reminder,scheduleId}=registeredOrigin
  workflow=new NativeWorkflowStore({file,now})
  const receipt={expected_revision:1,schedule_id:scheduleId,message_id:'fixture-original-due-delivery'}
  assert.equal(workflow.fireWake(reminder.wake.id,receipt),null)
  assert.equal(activity.get(id).status,'completed')
  clock=reminder.wake.due_at
  const fired=workflow.fireWake(reminder.wake.id,receipt)
  assert.ok(fired.event.id)
  assert.equal(activity.resumeOriginReminder({id,...original,receipt_id:fired.event.id}),'requeued')
  const originalAgain=activity.get(id)
  assert.equal(originalAgain.id,id)
  assert.equal(originalAgain.request_digest,original.request_digest)
  assert.equal(originalAgain.metadata.origin_reminder_receipt,fired.event.id)
  assert.equal(provider.legacyBackfillDecision(originalAgain),'none','核验到期回执只恢复原任务')
  assert.equal(provider.legacyBackfillDecision(activity.get(deferredRepair.id)),'deferred','到期不解锁旧补查副本')
  assert.ok(transport.length>0)
  console.log(JSON.stringify({ok:true,verifiedSilenceSurvivedRestartAndBackfill:true,wrongAccountAndCoordinatesNotBorrowed:true,
    unansweredRecovered:true,unknownWritePreserved:true,workflowFileUnchanged:true,missingWorkflowFileNotCreated:true,
    legacyRepairCancelledBeforeModel:true,legacyDraftBlockedBeforeSending:true,genuineRepairStillRunnable:true,
    registeredDeferralAndCancellationHeld:true,failedRegistrationDidNotHold:true,originalDueHandoffKeptIdentity:true,
    mockReadCalls:transport.length,realNetworkCalls:0,modelCalls:0,platformWrites:0}))
}finally{
  finish()
  globalThis.fetch=originalFetch
  fs.rmSync(directory,{recursive:true,force:true})
}
