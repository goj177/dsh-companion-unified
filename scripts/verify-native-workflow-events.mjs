import assert from 'node:assert/strict'
import {createHash} from 'node:crypto'
import {mkdtempSync,realpathSync,rmSync} from 'node:fs'
import {tmpdir} from 'node:os'
import {join} from 'node:path'
import {NativeActivity} from '../native/activity.mjs'
import {normalizeDirectMessage,normalizeLiveMessage} from '../native/bilibili-inbox.mjs'
import {initNativeDefaults} from '../native/defaults.mjs'
import {NativeMemoryRuntime} from '../native/memory-runtime.mjs'
import {publicSourceContext} from '../native/source-context.mjs'
import {NativeStore} from '../native/store.mjs'
import {tiebaContextRecord} from '../native/tieba-incoming.mjs'
import {workflowAutonomousEvent,workflowCanaryEligible,workflowInboundEvent,workflowLocalEvent} from '../native/workflow-events.mjs'

const actor='9500010000200001',account='9800010000220002',thread='11234567890',post='906000000000000001'
const at=1_800_000_000_000,sessionId='fixture:tieba-session',ownerScope='fixture:owner-entity'
const options={sessionId,accountId:account}
const canaryOptions={enabledAt:at-1,threadId:thread,accountId:account}
const allThreadOptions={enabledAt:at-1,allThreads:true,accountId:account}
const body='模拟私密原文，不复制到工作流数据库'

function publicContext(platform,{source_kind,reply_to_uid,mentioned_uids,...verified}={},context={}){
  const source_context=publicSourceContext({platform,source_kind,self_uid:account,author_uid:actor,reply_to_uid,mentioned_uids,text:body})
  return JSON.stringify({source_context:{...source_context,...verified},...context})
}

function activity(platform,target,source={},context={}){
  return {id:`activity:${'a'.repeat(64)}`,platform,kind:'activity.incoming',status:'running',created_at:at,source_evidence_id:'evidence:fixture',
    target:{actor_uid:actor,...target},body,
    metadata:{record_type:'activity_task',schema_version:1,human:true,execution:'model',trigger:'incoming',
      public_context:publicContext(platform,source,context)}}
}

function evidence(row,source_message_id,overrides={}){
  return {id:row.source_evidence_id,platform:row.platform,actor_uid:row.target.actor_uid??row.metadata.actor_uid,
    conversation_id:row.target.conversation_id,direction:'in',source_type:'user',source_at:at,source_message_id,
    visibility:'public',status:'pending',text:body,...overrides}
}

function enqueueTopicMention(target,source){
  const {thread_id:threadId,post_id:postId}=target
  const workspace=mkdtempSync(join(realpathSync(tmpdir()),'companion-workflow-inbox-'))
  const store=new NativeStore({file:join(workspace,'companion.sqlite'),create:true,now:()=>at})
  const memory=new NativeMemoryRuntime({store,now:()=>at})
  try{
    initNativeDefaults(store,{now:at})
    const recorded=memory.ingestHumanMessage({platform:'tieba',conversation_id:target.conversation_id,actor_uid:actor,
      text:body,source_message_id:`reply:${postId}`,source_at:at,visibility:'public'})
    assert.equal(recorded.status,'pending')
    const topic=tiebaContextRecord({post_id:postId,author_uid:actor,floor:1,source_at:at,text:body},
      {self_uid:account,topic_author_uid:actor,thread_id:threadId})
    const inbox=new NativeActivity({store,now:()=>at})
    const {task}=inbox.enqueueIncoming({platform:'tieba',kind:'incoming',trigger:'incoming',human:true,heavy:false,
      idempotency_key:`tieba:replies:fixture-account:${postId}`,source_evidence_id:recorded.id,target:{actor_uid:actor,...target},body},
      {public_context:publicContext('tieba',source,{notification_kind:'mention',thread_context:{thread_id:threadId,topic}})})
    const proof=store.db.prepare(`SELECT id,platform,actor_uid,conversation_id,direction,source_type,source_message_id,
      source_at,source_time_raw,visibility,status FROM evidence WHERE id=?`).get(recorded.id)
    return {task,proof}
  }finally{
    memory.close()
    store.close()
    rmSync(workspace,{recursive:true,force:true})
  }
}

const floor={forum_id:'6300000001',thread_id:thread,post_id:post,source_message_id:post,conversation_id:`thread:${thread}:${post}`,
  channel:'comment',query:body,bar:body}
const mention={source_kind:'topic_comment',recipient_verification:'structured_mention_uid',mentioned_uids:[account]}
const {task:root,proof:rootProof}=enqueueTopicMention(floor,mention)
const topicEvent=workflowInboundEvent(root,{...options,evidence:rootProof})
assert.deepEqual(topicEvent,{source:'tieba',source_key:`${account}:${root.id}`,platform:'tieba',original_task_id:root.id,
  source_evidence_id:rootProof.id,session_id:sessionId,account_uid:account,source_message_id:post,visibility:'public',
  addressed_to_self:true,mentioned_uids:[account],target:{channel:'comment',thread_id:thread,post_id:post,location:'topic'},actor_uid:actor,
  conversation_id:floor.conversation_id,source_at:at})
assert.equal(workflowCanaryEligible(root,{...canaryOptions,evidence:rootProof}),true)
assert.equal(workflowCanaryEligible(root,canaryOptions),false)
assert.equal(workflowCanaryEligible(root,{...canaryOptions,evidence:rootProof,threadId:'11234567891'}),false)
assert.equal(workflowCanaryEligible(root,{...canaryOptions,evidence:rootProof,enabledAt:at+1}),false)
assert.equal(workflowCanaryEligible(root,{...canaryOptions,evidence:{...rootProof,source_at:at-2}}),false)
assert.equal(workflowCanaryEligible(root,{...canaryOptions,evidence:{...rootProof,source_at:null}}),false)
assert.equal(workflowCanaryEligible({...root,created_at:at-2},{...canaryOptions,evidence:rootProof}),false)
assert.equal(workflowCanaryEligible({...root,status:'completed'},{...canaryOptions,evidence:rootProof}),false)
assert.equal(workflowCanaryEligible({...root,metadata:{...root.metadata,trigger:'manual'}},{...canaryOptions,evidence:rootProof}),false)
assert.equal(workflowCanaryEligible({...root,metadata:{...root.metadata,no_publication:true}},{...canaryOptions,evidence:rootProof}),false)

const secondThread='11234567891',secondPost='906000000000000009'
const {task:secondRoot,proof:secondProof}=enqueueTopicMention({...floor,thread_id:secondThread,post_id:secondPost,
  source_message_id:secondPost,conversation_id:`thread:${secondThread}:${secondPost}`},mention)
assert.notEqual(root.id,secondRoot.id)
assert.equal(workflowCanaryEligible(secondRoot,{...canaryOptions,evidence:secondProof}),false)
assert.equal(workflowCanaryEligible(root,{...allThreadOptions,evidence:rootProof}),true)
assert.equal(workflowCanaryEligible(secondRoot,{...allThreadOptions,evidence:secondProof}),true)
for(const invalidScope of [
  {allThreads:undefined},{allThreads:false},{allThreads:'true'},{threadId:thread},{enabledAt:undefined},{enabledAt:0},{enabledAt:at+1},{accountId:'333'},
])assert.equal(workflowCanaryEligible(root,{...allThreadOptions,evidence:rootProof,...invalidScope}),false)
assert.equal(workflowCanaryEligible(root,{...allThreadOptions,evidence:{...rootProof,source_at:at-2}}),false)
assert.equal(workflowCanaryEligible({...root,created_at:at-2},{...allThreadOptions,evidence:rootProof}),false)
assert.equal(workflowCanaryEligible({...root,metadata:{...root.metadata,trigger:'manual'}},{...allThreadOptions,evidence:rootProof}),false)
assert.equal(workflowCanaryEligible({...root,target:{...root.target,no_publication:true}},{...allThreadOptions,evidence:rootProof}),false)
assert.equal(workflowInboundEvent(root,options),null)
for(const status of [undefined,'failed','rejected']){
  const invalidProof={...rootProof,status}
  assert.equal(workflowInboundEvent(root,{...options,evidence:invalidProof}),null)
  assert.equal(workflowCanaryEligible(root,{...canaryOptions,evidence:invalidProof}),false)
}

const spoofProof={...rootProof,actor_uid:'1111'}
assert.equal(workflowInboundEvent(root,{...options,evidence:spoofProof}),null)
assert.equal(workflowInboundEvent(root,{...options,accountId:actor,evidence:rootProof}),null)
assert.equal(workflowInboundEvent({...root,id:post},{...options,evidence:rootProof}),null)
assert.equal(workflowInboundEvent({...root,target:{...root.target,post_id:Number(post)}},{...options,evidence:rootProof}),null)
assert.equal(workflowCanaryEligible(root,{...canaryOptions,evidence:{...rootProof,source_message_id:'reply:123'}}),false)

const ordinaryFloor=activity('tieba',floor,{...mention,mentioned_uids:['333']})
const ordinaryProof=evidence(ordinaryFloor,`reply:${post}`)
assert.equal(workflowInboundEvent(ordinaryFloor,{...options,evidence:ordinaryProof}).target.location,'floor')
assert.equal(workflowCanaryEligible(ordinaryFloor,{...canaryOptions,evidence:ordinaryProof}),false)
const conflictingRecipient=activity('tieba',floor,{...mention,reply_to_uid:'333'})
assert.equal(workflowCanaryEligible(conflictingRecipient,{...canaryOptions,evidence:ordinaryProof}),false)
const unverified=activity('tieba',floor,{source_kind:'topic_comment',addressed_to_self:true,address_kind:'account_self',recipient_verification:'none'})
assert.equal(workflowCanaryEligible(unverified,{...canaryOptions,evidence:ordinaryProof}),false)
for(const row of [ordinaryFloor,conflictingRecipient,unverified])
  assert.equal(workflowCanaryEligible(row,{...allThreadOptions,evidence:ordinaryProof}),false,'all-thread mode still requires a verified recipient or own-post context')

const ownRoot='906000000000000008'
const ownTopicContext={thread_context:{thread_id:thread,topic:{source_id:ownRoot,thread_id:thread,author_uid:account,floor:1,verification:'server_read'}}}
const ownTopicSource={source_kind:'topic_comment',notification_relation:'own_topic',topic_author_uid:account,recipient_verification:'none'}
const ownFloor=activity('tieba',floor,ownTopicSource,ownTopicContext)
const ownFloorEvent=workflowInboundEvent(ownFloor,{...options,evidence:ordinaryProof})
assert.equal(ownFloorEvent.target.location,'floor')
assert.deepEqual(ownFloorEvent.reply_context,{kind:'own_topic',source_id:ownRoot})
assert.equal(ownFloorEvent.addressed_to_self,false)
assert.equal(ownFloorEvent.reply_to_uid,undefined)
assert.equal(ownFloorEvent.mentioned_uids,undefined)
assert.equal(workflowCanaryEligible(ownFloor,{...canaryOptions,evidence:ordinaryProof}),true)
assert.equal(workflowCanaryEligible(ownFloor,{...allThreadOptions,evidence:ordinaryProof}),true)
for(const source of [
  {...ownTopicSource,has_unresolved_text_mentions:true},
  {...ownTopicSource,reply_to_uid:'333'},
  {...ownTopicSource,mentioned_uids:['333']},
  {...ownTopicSource,notification_relation:'none'},
])assert.equal(workflowCanaryEligible(activity('tieba',floor,source,ownTopicContext),{...canaryOptions,evidence:ordinaryProof}),false)
for(const invalid of [{author_uid:'333'},{verification:'source_observation'},{source_id:post},{thread_id:secondThread},{floor:2}]){
  const context={thread_context:{...ownTopicContext.thread_context,topic:{...ownTopicContext.thread_context.topic,...invalid}}}
  assert.equal(workflowCanaryEligible(activity('tieba',floor,ownTopicSource,context),{...canaryOptions,evidence:ordinaryProof}),false)
}
const wrongQuoteKind=activity('tieba',floor,{source_kind:'topic_comment',recipient_verification:'verified_sub_reply_quote',reply_to_uid:account})
assert.equal(workflowCanaryEligible(wrongQuoteKind,{...canaryOptions,evidence:ordinaryProof}),false)
const sub='906000000000000002',nested=activity('tieba',{...floor,sub_reply_id:sub,source_message_id:sub},
  {source_kind:'comment_reply',recipient_verification:'verified_sub_reply_quote',reply_to_uid:account})
const nestedProof=evidence(nested,`reply:${sub}`)
const nestedEvent=workflowInboundEvent(nested,{...options,evidence:nestedProof})
assert.equal(nestedEvent.target.location,'sub_reply')
assert.equal(nestedEvent.target.post_id,post)
assert.equal(nestedEvent.target.sub_reply_id,sub)
assert.equal(nestedEvent.source_message_id,sub)
assert.equal(nestedEvent.reply_to_uid,account)
assert.equal(workflowCanaryEligible(nested,{...canaryOptions,evidence:nestedProof}),true)
assert.equal(workflowInboundEvent({...nested,target:{...nested.target,source_message_id:post}},{...options,evidence:nestedProof}),null)

const ownParentSource={source_kind:'comment_reply',notification_relation:'own_parent',parent_author_uid:account,recipient_verification:'none'}
const parentAnchor={source_id:post,thread_id:thread,author_uid:account,verification:'server_read',text:'合成父楼正文'}
const parentContext={quoted_context:{authority:'quoted_public_source',records:[parentAnchor]}}
const contextualNested=activity('tieba',nested.target,ownParentSource,parentContext)
const contextualEvent=workflowInboundEvent(contextualNested,{...options,evidence:nestedProof})
assert.deepEqual(contextualEvent.reply_context,{kind:'own_parent',source_id:post})
assert.equal(contextualEvent.addressed_to_self,false)
assert.equal(contextualEvent.mentioned_uids,undefined)
assert.equal(workflowCanaryEligible(contextualNested,{...canaryOptions,evidence:nestedProof}),true)
for(const invalid of [{author_uid:'333'},{source_id:sub},{thread_id:secondThread},{parent_post_id:post},{text:''}]){
  const context={quoted_context:{records:[{...parentAnchor,...invalid}]}}
  assert.equal(workflowCanaryEligible(activity('tieba',nested.target,ownParentSource,context),{...canaryOptions,evidence:nestedProof}),false)
}
const nestedForOther=activity('tieba',nested.target,{...ownParentSource,reply_to_uid:'333'},parentContext)
assert.equal(workflowCanaryEligible(nestedForOther,{...canaryOptions,evidence:nestedProof}),false)

const bili=activity('bilibili',{object_type:'11',object_id:thread,root_reply_id:post,parent_reply_id:sub,conversation_id:`comment:11:${thread}:${post}`},
  {source_kind:'comment_reply',reply_to_uid:account})
const biliProof=evidence(bili,`comment:${sub}`,{source_time_raw:'1800000000'})
const biliEvent=workflowInboundEvent(bili,{...options,evidence:biliProof})
assert.equal(biliEvent.platform,'bilibili')
assert.equal(biliEvent.source_message_id,sub)
assert.equal(biliEvent.source_time_raw,'1800000000')
assert.equal(biliEvent.target.channel,'comment')
assert.equal(biliEvent.target.root_reply_id,post)
assert.equal(workflowCanaryEligible(bili,{...canaryOptions,evidence:biliProof}),false)
assert.equal(workflowCanaryEligible(bili,{...allThreadOptions,evidence:biliProof}),false)
const direct=normalizeDirectMessage({sender_uid:actor,msg_seqno:'123456',timestamp:'1800000000',content:body})
const biliPrivate=activity('bilibili',{channel:'dm',recipient_uid:direct.uid,conversation_id:`dm:${direct.uid}`})
const biliPrivateProof=evidence(biliPrivate,`dm:${direct.key}`,{visibility:'conversation',source_at:null,source_time_raw:direct.timestamp_raw})
const privateEvent=workflowInboundEvent(biliPrivate,{...options,evidence:biliPrivateProof})
assert.equal(privateEvent.source_message_id,'sequence:123456')
assert.equal(privateEvent.source_at,null)
assert.equal(privateEvent.visibility,'conversation')
assert.equal(privateEvent.owner_scope,undefined)
assert.equal(workflowInboundEvent(biliPrivate,{...options,evidence:{...biliPrivateProof,source_message_id:`dm:observation:${'a'.repeat(64)}`}}),null)
const live=normalizeLiveMessage({uid:actor,id_str:sub,text:body,timeline:'2027-01-15 16:00:00',mention_uids:[account]})
const biliLive=activity('bilibili',{channel:'live',room_id:thread,reply_uid:live.uid,reply_dmid:live.server_id,conversation_id:`live:${thread}`},
  {source_kind:'live_comment',mentioned_uids:live.mention_uids})
const liveProof=evidence(biliLive,`live:${live.key}`,{source_at:live.source_at,source_time_raw:live.source_time_raw})
const liveEvent=workflowInboundEvent(biliLive,{...options,evidence:liveProof})
assert.deepEqual(liveEvent.target,{channel:'live',room_id:thread,reply_dmid:sub})
assert.equal(liveEvent.source_message_id,sub)
assert.equal(liveEvent.addressed_to_self,true)
assert.equal(workflowInboundEvent({...biliLive,target:{...biliLive.target,reply_dmid:undefined}},{...options,evidence:liveProof}),null)

const qqGroup='group:9767777700000000000',qqMessage='-9499999999999999300'
const qq={id:'qq-inbound:'+createHash('sha256').update(`${qqGroup}\0${qqMessage}`).digest('hex'),platform:'qq',kind:'qq.inbound',
  source_evidence_id:'evidence:qq',target:{conversation_id:qqGroup,session_id:sessionId},body,metadata:{actor_uid:actor,
    record_type:'qq_inbound',schema_version:1,source_at:at,source_message_id:qqMessage,evidence_id:'evidence:qq',
    mention_uids:[account],moderation_text:body,is_admin:true}}
const qqProof=evidence(qq,qqMessage,{visibility:'conversation'})
const qqEvent=workflowInboundEvent(qq,{...options,evidence:qqProof})
assert.equal(qqEvent.original_task_id,qq.id)
assert.equal(qqEvent.source_message_id,qqMessage)
assert.equal(qqEvent.actor_uid,actor)
assert.equal(qqEvent.account_uid,account)
assert.equal(qqEvent.owner_scope,undefined)
assert.equal(qqEvent.addressed_to_self,true)
assert.deepEqual(workflowInboundEvent({...qq,metadata:{...qq.metadata,is_admin:false}},{...options,evidence:qqProof}),qqEvent)
assert.equal(workflowInboundEvent(qq,{...options,sessionId:'different-session',evidence:qqProof}),null)
assert.equal(workflowInboundEvent({...qq,kind:'qq.turn'},{...options,evidence:qqProof}),null)
assert.equal(workflowInboundEvent({...qq,metadata:{...qq.metadata,source_message_id:'event:fallback'}},{...options,evidence:qqProof}),null)
assert.equal(workflowInboundEvent({...qq,metadata:{...qq.metadata,evidence_id:'evidence:foreign'}},{...options,evidence:qqProof}),null)
assert.equal(workflowInboundEvent(qq,{...options,evidence:{...qqProof,source_at:at+1}}),null)
assert.equal(workflowInboundEvent({...qq,source_evidence_id:null},options),null)
const qqWithoutMemory=workflowInboundEvent({...qq,source_evidence_id:null,metadata:{...qq.metadata,evidence_id:''}},options)
assert.equal(qqWithoutMemory.source_evidence_id,null)
assert.equal(qqWithoutMemory.source_key,qqEvent.source_key)

async function captureNativeActivityBatches(){
  const workspace=mkdtempSync(join(realpathSync(tmpdir()),'companion-workflow-autonomous-'))
  const now=()=>Date.parse('2026-10-28T04:30:00Z')
  const store=new NativeStore({file:join(workspace,'companion.sqlite'),create:true,now})
  const batches=[]
  try{
    initNativeDefaults(store,{now:now()})
    const policy=store.getDocument('activity')
    store.putDocument({id:'qq',type:'platform_settings',expected_revision:store.getDocument('qq')?.revision??0,
      value:{platform:'qq',enabled:true,qq:{access:{group_policy:'allowlist',allowed_group_uids:['9041124']}}}})
    store.putDocument({id:policy.id,type:policy.type,expected_revision:policy.revision,value:{...policy.value,enabled:true,
      qq:{...policy.value.qq,group_conversations:['group:9041124']},
      batching:{...policy.value.batching,batch_ms:0},idle:{...policy.value.idle,enabled:false,qq_targets:['group']}}})
    const activity=new NativeActivity({store,now,runner:async(batch,controls)=>{
      controls.assert_active()
      controls.mark_started()
      batches.push(batch)
      return {status:'completed'}
    }})
    activity.runOneRound('tieba',{trigger:'autonomous'})
    activity.runOneRound('bilibili',{trigger:'manual'})
    activity.enqueue({platform:'qq',kind:'chat',trigger:'autonomous',target:{target:'group',conversation_id:'group:9041124'},body,heavy:true})
    for(const platform of ['tieba','bilibili','qq'])
      assert.equal((await activity.tick({platform,execution:'model',idle:false})).status,'completed')
    return batches
  }finally{
    store.close()
    rmSync(workspace,{recursive:true,force:true})
  }
}

const autonomousBatches=await captureNativeActivityBatches()
assert.deepEqual(autonomousBatches.map(({platform,kind,trigger})=>[platform,kind,trigger]),[
  ['tieba','activity.explore','autonomous'],['bilibili','activity.explore','manual'],['qq','activity.chat','autonomous'],
])
for(const batch of autonomousBatches){
  const [row]=batch.tasks,scope={...options,batchId:batch.id}
  const channel=batch.platform==='qq'?'chat':'explore'
  const event=workflowAutonomousEvent({...row,body,target:{...row.target,suggested_bar:body,private_prompt:body},
    metadata:{...row.metadata,credential:body}},scope)
  assert.deepEqual(event,{source:'activity',source_key:`${row.platform}:${account}:${row.id}`,platform:row.platform,original_task_id:row.id,
    session_id:sessionId,account_uid:account,round_id:batch.id,source_at:row.created_at,visibility:'owner',
    activity_kind:row.kind,trigger:row.metadata.trigger,target:{channel}})
  assert.ok(!JSON.stringify(event).includes(body))
  const retryBatch='activity-batch:retry-fixture'
  const retry=workflowAutonomousEvent({...row,status:'running',metadata:{...row.metadata,batch_id:retryBatch}},
    {...scope,batchId:retryBatch,sessionId:'new:fixture-session'})
  assert.equal(retry.source_key,event.source_key)
  assert.equal(retry.round_id,retryBatch)
  assert.notEqual(workflowAutonomousEvent(row,{...scope,accountId:'444'}).source_key,event.source_key)
  for(const badScope of [{batchId:'activity-batch:foreign'},{batchId:undefined},{sessionId:''},{accountId:undefined}])
    assert.equal(workflowAutonomousEvent(row,{...scope,...badScope}),null)
  for(const badRow of [
    {id:'activity:'+ '0'.repeat(64)},{status:'queued'},{status:'completed'},{kind:'activity.maintenance'},
    {source_evidence_id:rootProof.id},{metadata:{...row.metadata,human:true}},{metadata:{...row.metadata,execution:'publication'}},
  ])assert.equal(workflowAutonomousEvent({...row,...badRow},scope),null)
}
const [qqAuto]=autonomousBatches.at(-1).tasks,qqAutoScope={...options,batchId:autonomousBatches.at(-1).id}
assert.equal(workflowAutonomousEvent({...qqAuto,target:{target:'owner',conversation_id:'group:9041124'}},qqAutoScope),null)
assert.equal(workflowAutonomousEvent({...qqAuto,metadata:{...qqAuto.metadata,trigger:'manual'}},qqAutoScope),null)
assert.equal(workflowAutonomousEvent(root,{...options,batchId:'activity-batch:incoming'}),null)

const local=workflowLocalEvent('manual',{sessionId,sourceId:'fixture-message-1',sourceAt:at,actorUid:'local-owner',ownerScope,
  route:'owner',target:{tool_id:'fixture-tool',text:body},text:body})
assert.equal(local.source_key,`${sessionId}:fixture-message-1`)
assert.deepEqual(local.target,{tool_id:'fixture-tool'})
assert.equal(workflowLocalEvent('unknown',{sessionId,sourceId:'fixture-message-1',sourceAt:at}),null)
assert.equal(workflowLocalEvent('manual',{sessionId,sourceId:body,sourceAt:at}),null)
assert.ok(!JSON.stringify([topicEvent,nestedEvent,biliEvent,privateEvent,liveEvent,qqEvent,local]).includes(body))

console.log('贴吧试跑筛选、QQ和B站来信、自主活动的可信来源与正文隔离验证通过')
