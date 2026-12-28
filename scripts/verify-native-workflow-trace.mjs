import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import {createHash} from 'node:crypto'
import {DatabaseSync} from 'node:sqlite'
import {NativeMemory} from '../native/memory.mjs'
import {NativeOutbox} from '../native/outbox.mjs'
import {NativeStore} from '../native/store.mjs'
import {NativeWorkflowStore} from '../native/workflow-store.mjs'
import {workflowLocalEvent} from '../native/workflow-events.mjs'
import {recordLocalWorkflowInput,finishLocalWorkflowInput} from '../native/workflow-local-observation.mjs'
import {readNativeWorkflowTrace} from '../native/workflow-trace.mjs'
import {readNativeWorkflowToolCatalog} from '../native/workflow-catalog.mjs'
import {createNativeAdminApi} from '../native/admin-api.mjs'

const root=fs.mkdtempSync(path.join(fs.realpathSync(os.tmpdir()),'companion-workflow-trace-'))
const file=path.join(root,'workflow.sqlite')
const now=()=>1_800_000_000_000
const store=new NativeStore({file:path.join(root,'companion.sqlite'),create:true,now})
const outbox=new NativeOutbox({store,now})
const memory=new NativeMemory(store,{now})
const trace=query=>readNativeWorkflowTrace({file,store,...query})
const toolCatalog=(options={})=>readNativeWorkflowToolCatalog({file,now,ownerScope:'fixture-owner',...options})
const privateMarker='WORKFLOW_TRACE_PRIVATE_MARKER'
const digest=value=>createHash('sha256').update(value).digest('hex')
let state

function confirmed(platform,kind,target,receipt){
  const prepared=outbox.prepare({platform,kind,target,body:privateMarker,approval:'authorized'})
  const {id,request_digest:expected_digest}=prepared.action
  const {lease_token}=outbox.lease(id,{authorization:prepared.authorization,expected_digest})
  outbox.markNetworkStarted(id,lease_token)
  return outbox.finish(id,{lease_token,outcome:'confirmed',proof:{accepted:true,source:'server_receipt',...receipt}})
}

function event(envelope){return state.recordEvent({...envelope,session_id:privateMarker,actor_uid:'99'}).event}
function decide(event,kind,data){return state.putDecision({event_id:event.id,expected_revision:0,kind,data})}
function joinAction(action,decision){return state.bindChannelAction({action_id:action.id,platform:action.platform,
  request_digest:action.request_digest,decisions:[{event_id:decision.event_id,decision_revision:decision.revision}]})}

function originalTieba(n,{status='completed',kind='reply',sameEvidence=true,admitted=true,sourceVerified=true,reply_context}={}){
  const taskId='activity:'+String(n).padStart(64,'0'),batch='incoming-batch',conversation='thread:51:52'
  const target={channel:'comment',thread_id:'51',post_id:'52',sub_reply_id:String(n),reply_uid:'99'}
  const evidence=memory.recordEvidence({platform:'tieba',conversation_id:conversation,actor_uid:'99',direction:'in',
    kind:'message',text:privateMarker,source_type:'user',source:{kind:'user'},source_at:now()-1000,source_message_id:'reply:'+n,visibility:'public'}).id
  const metadata={execution:'model',batch_id:batch,model_started:true,completed_at:status==='running'?null:now(),
    ...(admitted?{workflow_admission:{channel:'tieba'}}:{})}
  store.db.prepare('INSERT INTO actions(id,platform,kind,target_json,body,body_digest,request_digest,status,created_at,updated_at,metadata_json,source_evidence_id) VALUES(?,?,?,?,?,?,?,?,?,?,?,?)')
    .run(taskId,'tieba','activity.incoming',JSON.stringify(target),privateMarker,digest(privateMarker),digest(taskId),status,now()-1000,now(),JSON.stringify(metadata),evidence)
  const source=event({source:'tieba',source_key:'fixture-tieba-'+n,platform:'tieba',visibility:'public',account_uid:'100',
    conversation_id:conversation,target:{...target,...(reply_context?{location:'sub_reply'}:{})},original_task_id:taskId,
    source_evidence_id:sameEvidence?evidence:'different',addressed_to_self:sourceVerified,...(reply_context?{reply_context}:{})})
  const decision=decide(source,kind,{task_id:batch,addressee:'self'})
  return {taskId,batch,evidence,target,source,decision}
}

try{
  assert.deepEqual(trace(),{items:[],next_cursor:null})
  assert.deepEqual(toolCatalog(),[])
  assert.equal(fs.existsSync(file),false,'reading an unused trace does not initialize a workflow database')
  state=new NativeWorkflowStore({file,now})
  const qq=event({source:'qq',source_key:'fixture-qq',platform:'qq',visibility:'conversation',account_uid:'100',conversation_id:'private:99'})
  const qqDecision=decide(qq,'reply',{reason:privateMarker})
  const qqAction=confirmed('qq','qq.send',{conversation_id:'private:99'},{server_id:'10',visible:false})
  joinAction(qqAction,qqDecision)

  const target={channel:'comment',thread_id:'51',post_id:'52',sub_reply_id:'53',reply_uid:'99'}
  const tieba=event({source:'tieba',source_key:'fixture-tieba',platform:'tieba',visibility:'public',account_uid:'100',target})
  decide(tieba,'reply',{task_id:'legacy-batch'})
  const tiebaAction=confirmed('tieba','tieba.reply',target,{server_id:'54',visible:false})
  const setPreparation=store.db.prepare("UPDATE actions SET metadata_json=json_set(metadata_json,'$.prepared_in',json(?)) WHERE id=?")
  setPreparation.run(JSON.stringify({round_id:'legacy-batch',task_id:'legacy-batch'}),tiebaAction.id)

  const local=event({source:'manual',source_key:'fixture-manual',platform:'harness',visibility:'owner'})
  decide(local,'silence',{reason:privateMarker})
  const page=trace({limit:2})
  assert.deepEqual(page.items.map(row=>row.id),[local.id,tieba.id])
  assert.equal(page.next_cursor,tieba.id)
  assert.deepEqual(page.items[1].deliveries,[{kind:'tieba.reply',status:'confirmed',at:now(),visibility:'pending'}])
  assert.deepEqual(page.items[0].deliveries,[])
  const delivered=trace({cursor:page.next_cursor}).items[0]
  assert.deepEqual(delivered.deliveries,[{kind:'qq.send',status:'confirmed',at:now(),visibility:'not_applicable'}])
  assert.equal(trace({platform:'qq'}).items.length,1)
  assert.equal(trace({cursor:'event:'+'a'.repeat(64)}).items.length,0)
  assert.throws(()=>trace({limit:51}),/筛选参数/)
  assert.throws(()=>trace({platform:'bili'}),/筛选参数/)
  assert.throws(()=>trace({cursor:'other'}),/筛选参数/)
  const serialized=JSON.stringify(trace())
  for(const secret of [privateMarker,'private:99','server_id','actor_uid','receipt_json','approval_token','source_key'])
    assert.equal(serialized.includes(secret),false,secret)

  for(const [postId,receipt,visibility] of [['55',{server_id:'56',visible:true},'public'],['57',{server_id:'58'},'pending']]){
    const position={...target,post_id:postId}
    const original=event({source:'tieba',source_key:'fixture-visibility-'+postId,platform:'tieba',visibility:'public',
      account_uid:'100',conversation_id:'thread:51:'+postId,target:position})
    const action=confirmed('tieba','tieba.reply',position,receipt)
    joinAction(action,decide(original,'reply'))
    const observed=trace({platform:'tieba'}).items.find(row=>row.id===original.id)
    assert.deepEqual(observed.deliveries,[{kind:'tieba.reply',status:'confirmed',at:now(),visibility}])
  }

  const original=event({source:'manual',source_key:'fixture-development',platform:'harness',visibility:'owner'})
  const {tool}=state.putDecisionWithTool({event_id:original.id,expected_revision:0,kind:'build_tool'},
    {key:'comparison',operation:'fixture',input:{source:privateMarker}})
  const claim=state.claimTool(tool.id,{holder:'fixture'})
  state.finishTool(tool.id,{token:claim.token,status:'completed',result:{development_text:privateMarker}})
  assert.deepEqual(trace({platform:'harness'}).items[0].continuation,{status:'pending',updated_at:now()})
  assert.equal(JSON.stringify(trace()).includes(privateMarker),false)

  const historicLocal=['wake','task_result','tool_result'].map(source=>event({source,source_key:'fixture-'+source,parent_event_id:local.id}))
  const snapshot=event({source:'tieba',source_key:'fixture-snapshot',type:'public_snapshot',platform:'tieba',thread_id:'51'})
  const main=()=>new Map(trace({platform:'harness'}).items.map(item=>[item.id,item]))
  for(const item of historicLocal)assert.equal(main().get(item.id)?.source,item.source,'historically unset platforms still belong in the local filter')
  assert.equal(main().has(snapshot.id),false)
  assert.equal(trace({platform:'tieba'}).items.find(item=>item.id===snapshot.id)?.source,'public_snapshot')

  const sessionId='fixture-private-session-id',messageId='fixture-private-message-id'
  assert.equal(recordLocalWorkflowInput(state,{sessionId,messageId:'invalid:message',at:now()}),null)
  const observation=recordLocalWorkflowInput(state,{sessionId,messageId,at:now(),body:privateMarker})
  assert.match(observation,/^event:[a-f0-9]{64}$/)
  assert.equal(recordLocalWorkflowInput(state,{sessionId,messageId,at:now()+1}),observation)
  assert.deepEqual(main().get(observation),{
    id:observation,platform:'harness',source:'local_turn',scope:'owner',received_at:now(),
    decision:null,continuation:null,deliveries:[],local_turn:{status:'received',at:now(),output_committed:false},
  })
  assert.equal(finishLocalWorkflowInput(state,{id:local.id,at:now()+1,reasonKind:'completed',outputCommitted:true}),false)
  assert.equal(finishLocalWorkflowInput(state,{id:observation,at:now()-1,reasonKind:'completed',outputCommitted:true}),false)
  assert.equal(finishLocalWorkflowInput(state,{id:observation,at:now()+1,reasonKind:'completed',outputCommitted:true}),true)
  assert.equal(finishLocalWorkflowInput(state,{id:observation,at:now()+2,reasonKind:'error',outputCommitted:false}),false)
  assert.deepEqual(main().get(observation).local_turn,{status:'completed',at:now()+1,output_committed:true})
  assert.equal(main().get(observation).decision,null,'a local visible reply cannot imply a model decision')

  const explicitMessage='fixture-explicit-message-id'
  const explicitObservation=recordLocalWorkflowInput(state,{sessionId,messageId:explicitMessage,at:now()})
  const explicit=state.recordEvent(workflowLocalEvent('manual',{sessionId,sourceId:explicitMessage,
    ownerScope:'fixture-owner',sourceAt:now()+1})).event
  const {tool:explicitTool}=state.putDecisionWithTool({event_id:explicit.id,expected_revision:0,kind:'build_tool'},
    {key:'comparison',operation:'fixture',input:{source:privateMarker}})
  const lease=state.claimTool(explicitTool.id,{holder:'fixture'})
  state.finishTool(explicitTool.id,{token:lease.token,status:'completed'})
  assert.equal(finishLocalWorkflowInput(state,{id:explicitObservation,at:now()+2,reasonKind:'max-tokens',outputCommitted:false}),true)
  const explicitTrace=main().get(explicitObservation)
  assert.equal(main().has(explicit.id),false,'the trace shows one original row when an explicit task exists')
  assert.deepEqual(explicitTrace.decision,{kind:'build_tool',revision:1,at:now()})
  assert.deepEqual(explicitTrace.continuation,{status:'pending',updated_at:now()})
  assert.deepEqual(explicitTrace.local_turn,{status:'incomplete',at:now()+2,output_committed:false})
  assert.deepEqual(trace({platform:'harness',limit:1}).items.map(item=>item.id),[explicitObservation])
  assert.equal(trace({platform:'harness',cursor:explicitObservation,limit:1}).items[0].id,observation)

  const resumed=state.claimContinuation(explicit.id,{holder:'fixture'})
  const resumeMessage='fixture-continuation-message-id'
  state.markContinuationDispatched(explicit.id,{token:resumed.token,message_id:resumeMessage})
  const resumeInput={request_id:resumed.continuation.request_id,message_id:resumeMessage}
  state.acknowledgeContinuation(explicit.id,resumeInput)
  assert.deepEqual(main().get(explicitObservation).continuation,{status:'completed',updated_at:now()})
  state.recordContinuationDecision(explicit.id,resumeInput.request_id,'silence','结束测试回合')
  const end={...resumeInput,session_id:sessionId,reason_kind:'max-tokens',at:now()+3}
  assert.equal(state.recordContinuationTurnResult(explicit.id,{...end,session_id:'unrelated-session'}),false)
  assert.equal(state.recordContinuationTurnResult(explicit.id,{...end,message_id:'unrelated-message'}),false)
  assert.equal(state.recordContinuationTurnResult(explicit.id,end),true)
  assert.equal(state.recordContinuationTurnResult(explicit.id,{...end,reason_kind:'completed'}),false)
  assert.deepEqual(main().get(explicitObservation).continuation,{status:'completed',updated_at:now(),
    outcome:{status:'incomplete',at:now()+3},decision:'silence'})
  assert.equal(JSON.stringify(trace()).includes(resumeMessage),false)

  const records=new DatabaseSync(file,{readOnly:true})
  try{
    const observed=records.prepare("SELECT source,source_key,envelope FROM events WHERE source IN ('local_turn','local_turn_result')").all()
    assert.equal(observed.length,4,'one intake and one terminal receipt per observed message')
    const json=JSON.stringify(observed)
    for(const secret of [privateMarker,sessionId,messageId,explicitMessage,'fixture-owner','owner_scope','session_id','source_message_id'])
      assert.equal(json.includes(secret),false,secret)
    assert.equal(records.prepare('SELECT COUNT(*) count FROM decisions WHERE event_id=?').get(observation).count,0)
  }finally{records.close()}

  const missing=originalTieba(101),alreadyUnknown=originalTieba(102,{status:'unknown'})
  const active=originalTieba(103,{status:'running'}),quiet=originalTieba(104,{kind:'silence'})
  const wrongEvidence=originalTieba(105,{sameEvidence:false}),legacyOnly=originalTieba(106,{admitted:false})
  const thirdParty=originalTieba(107,{sourceVerified:false}),withDraft=originalTieba(108)
  const contextOnly=originalTieba(109,{sourceVerified:false,reply_context:{kind:'own_parent',source_id:'52'}})
  const wrongAnchor=originalTieba(110,{sourceVerified:false,reply_context:{kind:'own_parent',source_id:'51'}})
  const unrelatedReceipt=confirmed('tieba','tieba.reply',missing.target,{server_id:'60',visible:true})
  setPreparation.run(JSON.stringify({round_id:missing.batch,task_id:'different-prepare-task'}),unrelatedReceipt.id)
  const incompletePreparation=outbox.prepare({platform:'tieba',kind:'tieba.reply',target:alreadyUnknown.target,body:privateMarker,
    source_evidence_id:alreadyUnknown.evidence,approval:'authorized'}).action
  setPreparation.run(JSON.stringify({round_id:alreadyUnknown.batch}),incompletePreparation.id)
  const draft=outbox.prepare({platform:'tieba',kind:'tieba.reply',target:withDraft.target,body:privateMarker,
    source_evidence_id:withDraft.evidence,approval:'authorized'}).action
  store.db.prepare('UPDATE actions SET status=?,metadata_json=? WHERE id=?').run('blocked',JSON.stringify({
    workflow_pending:'queued',workflow_channel_action:true,prepared_in:{round_id:withDraft.batch,task_id:withDraft.batch},
  }),draft.id)
  joinAction(draft,withDraft.decision)
  const byOriginal=()=>new Map(trace({platform:'tieba'}).items.map(item=>[item.id,item]))
  const traced=byOriginal()
  for(const result of [missing,alreadyUnknown,contextOnly]){
    assert.equal(traced.get(result.source.id).reply_draft_missing,true)
    assert.deepEqual(traced.get(result.source.id).deliveries,[])
  }
  for(const result of [active,quiet,wrongEvidence,legacyOnly,thirdParty,withDraft,wrongAnchor])
    assert.equal(traced.get(result.source.id).reply_draft_missing,undefined,result.source.id)
  assert.deepEqual(traced.get(withDraft.source.id).deliveries,[{kind:'tieba.reply',status:'queued',at:now(),visibility:'not_applicable'}])
  assert.equal(store.db.prepare('SELECT status FROM actions WHERE id=?').get(missing.taskId).status,'completed','historical projection does not change the native task')
  assert.equal(JSON.stringify([...traced.values()]).includes(privateMarker),false)

  function registerCatalogTool(name,{key='generated_mcp',module,ownerScope='fixture-owner',verified=true}={}){
    const source=event({source:'manual',source_key:'catalog-'+name,platform:'harness',visibility:'owner'})
    const {tool}=state.putDecisionWithTool({event_id:source.id,expected_revision:0,kind:'build_tool',
      data:{reason:privateMarker,...(module===undefined?{}:{catalog_module:module})}},
    {key,operation:name,input:{spec:{description:'比较公开标题。'},input:{private:privateMarker}}})
    const artifact=state.putArtifact({event_id:source.id,decision_revision:1,key:'fixture',owner_scope:ownerScope,
      body:{job_id:tool.id,verified,fixtures:verified?3:null,description:'Cookie: '+privateMarker},expires_at:now()+1000})
    return {source,artifact}
  }
  const declaredTool=registerCatalogTool('arrange_tieba_titles',{module:'tieba'})
  const olderTool=registerCatalogTool('old_local_tool',{verified:false})
  const tiebaCompare=registerCatalogTool('compare_thread_text',{key:'compare_thread_text'})
  const hiddenTool=registerCatalogTool('other_owner_tool',{module:'bilibili',ownerScope:'other-owner'})
  const stoppedTool=registerCatalogTool('stopped_qq_tool',{module:'qq'})
  state.approveArtifact(declaredTool.artifact.id,{owner_scope:'fixture-owner',digest:declaredTool.artifact.digest})
  state.putDecision({event_id:stoppedTool.source.id,expected_revision:1,kind:'stop',data:{}})
  const catalog=toolCatalog(),byId=new Map(catalog.map(item=>[item.id,item]))
  assert.equal(catalog.length,4)
  assert.equal(byId.has(hiddenTool.artifact.id),false)
  assert.deepEqual(byId.get(declaredTool.artifact.id),{id:declaredTool.artifact.id,name:'arrange_tieba_titles',description:'Cookie: [已隐藏]',
    module:'tieba',verified:true,fixtures:3,status:'approved',created_at:now(),expires_at:now()+1000})
  assert.equal(byId.get(tiebaCompare.artifact.id).module,'tieba')
  assert.equal(byId.get(olderTool.artifact.id).module,'general')
  assert.equal(byId.get(olderTool.artifact.id).verified,false)
  assert.equal(byId.get(stoppedTool.artifact.id).status,'stale')
  assert.equal(toolCatalog({now:()=>now()+1001}).find(item=>item.id===declaredTool.artifact.id).status,'expired')
  assert.equal(JSON.stringify(catalog).includes(privateMarker),false)
  const settings=createNativeAdminApi({store,workflow_tools:toolCatalog})
  assert.deepEqual((await settings.snapshot({compact:true})).workflow_tools,catalog)

  state.close();state=null
  const old=new DatabaseSync(file)
  try{
    old.exec('DROP TABLE channel_actions')
    const legacy=byOriginal()
    assert.deepEqual(legacy.get(tieba.id).deliveries,[{kind:'tieba.reply',status:'confirmed',at:now(),visibility:'pending'}])
    assert.equal(legacy.get(withDraft.source.id).reply_draft_missing,undefined,'an exact legacy draft still counts without sidecar bindings')
    assert.equal(legacy.get(missing.source.id).reply_draft_missing,true)
    assert.deepEqual(legacy.get(missing.source.id).deliveries,[],'a same-round receipt from another prepare task stays unassociated')
    assert.deepEqual(legacy.get(alreadyUnknown.source.id).deliveries,[],'a round-only draft stays unassociated')
    assert.equal(old.prepare("SELECT name FROM sqlite_schema WHERE name='channel_actions'").get(),undefined,
      'reading a legacy audit must not initialize the new binding table')
  }finally{old.close()}
  console.log('只读任务追踪可分页核对已保存的决定、旧发件箱与正式回执，未泄露原文或账号')
}finally{
  state?.close();store.close();fs.rmSync(root,{recursive:true,force:true})
}
