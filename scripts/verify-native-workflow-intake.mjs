import {ORIGIN_REMINDER_BIND_COMMAND} from '../native/workflow-controls.mjs'
import assert from 'node:assert/strict'
import {createHash} from 'node:crypto'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import {setImmediate as yieldToIO} from 'node:timers/promises'
import {DatabaseSync} from 'node:sqlite'
import {createNativeCore} from '../native/core.mjs'
import {initNativeDefaults} from '../native/defaults.mjs'
import {ownerActivityReports} from '../native/activity-report.mjs'
import {NativeStore} from '../native/store.mjs'
import {assertRunActive} from '../native/run-scope.mjs'
import {readNativeWorkflowTrace} from '../native/workflow-trace.mjs'
import {readNativeWorkflowToolCatalog} from '../native/workflow-catalog.mjs'
import {workflowToolSpecDigest} from '../native/workflow-tool-spec.mjs'
import {createNativeCoreSdkFixture} from './fixtures/native-core-sdk.mjs'

const at=1_800_000_000_000,now=()=>at,enabledAt=at-1000
const thread='123',otherThread='124',account='999',actor='111',sessionId='workflow-intake-session',batchId='workflow-intake-batch'
const requestId='workflow-intake-request',privateBody='原始来信只保存在原库'
const reply={action:'reply',addressee:'self',reason:'真实来信明确对我发问'}
const hashOriginId=id=>createHash('sha256').update(id).digest('hex')

async function verifyIntakeMode(mode,scope){
  const root=fs.mkdtempSync(path.join(fs.realpathSync(os.tmpdir()),'companion-workflow-intake-'))
  const fixture=createNativeCoreSdkFixture({now})
  const dataDirectory=path.join(root,'companion')
  fs.mkdirSync(dataDirectory)
  const store=new NativeStore({file:path.join(dataDirectory,'companion.sqlite'),now,create:true})
  let core,observedDb,networkRequests=0
  try{
    initNativeDefaults(store,{now:at})
    core=createNativeCore(fixture.ctx,{store,sdk:fixture.sdk,now,audit_only:false,schedule:false,
      runtime_root:path.join(root,'runtime'),workflow:{enabled:true,observeChannels:true,...scope},
      fetcher:async()=>{networkRequests++;throw new Error('隔离测试禁止实际网络')}})
    await core.start()
    const tieba=store.getDocument('tieba')
    store.putDocument({id:tieba.id,type:tieba.type,expected_revision:tieba.revision,value:{...tieba.value,enabled:true,
      tieba:{...tieba.value.tieba,permissions:{...tieba.value.tieba.permissions,reply:true,sub_reply:true}}}})
    store.upsertPlatformIdentity({namespace:'tieba',platform_uid:account,entity_id:tieba.value.account_entity_id,role:'account',display_name:'合成账号'})

    const {activity,memory,participation,session_controller:controller,session_runner:runner,social,workflow}=core.services
    await controller.create({session_id:sessionId,workspace_id:core.workspace_ids.main,platform:'tieba',purpose:'workflow-intake-fixture'})
    const agent=controller.get(sessionId)

    async function incoming(message,{threadId=thread,sender=actor,sourceAt=at,topic=false,floor=false,trigger='incoming',recipient='self',ownContext,body=`${privateBody} ${message}`}={}){
      const topLevel=topic||floor||ownContext==='own_topic',post=topLevel?message:'456',conversation=`thread:${threadId}:${post}`
      const evidence=await memory.ingestHumanMessage({platform:'tieba',conversation_id:conversation,actor_uid:sender,
        display_name:'合成来者',text:body,source_message_id:'reply:'+message,source_at:sourceAt,visibility:'public'})
      const coordinates={bar:'合成吧',thread_id:threadId,post_id:post,reply_uid:sender,...(topLevel?{}:{sub_reply_id:message})}
      const recipientEvidence={
        self:topic?{addressed_to_self:true,address_kind:'account_self',recipient_verification:'structured_mention_uid',mentioned_self:true,mentioned_uids:[account]}
          :{addressed_to_self:true,address_kind:'account_self',recipient_verification:'explicit_reply_uid',reply_to_uid:account},
        other:{addressed_to_self:false,address_kind:'third_party',recipient_verification:'explicit_reply_uid',reply_to_uid:'333'},
        unclear:{addressed_to_self:false,address_kind:'unclear',recipient_verification:'none'},
      }
      const originalContext=ownContext==='own_topic'?{notification_relation:'own_topic',topic_author_uid:account}:
        ownContext==='own_parent'?{notification_relation:'own_parent',parent_author_uid:account}:{}
      const resolved=ownContext&&recipient==='self'?{addressed_to_self:false,address_kind:'unknown',recipient_verification:'none',
        mentioned_self:false,mentioned_uids:[],has_unresolved_text_mentions:false}:recipientEvidence[recipient]
      const source_context={platform:'tieba',current_speaker_uid:sender,account_self_uid:account,visibility:'public',
        source_kind:topLevel?'topic_comment':'comment_reply',...resolved,...originalContext}
      const ownTopic=ownContext==='own_topic'?{thread_context:{thread_id:threadId,topic:{thread_id:threadId,source_id:'299',
        author_uid:account,floor:1,verification:'server_read'}}}:{}
      const ownParent=ownContext==='own_parent'?{quoted_context:{records:[{thread_id:threadId,source_id:post,author_uid:account,
        text:'合成的本人父楼',verification:'server_read'}]}}:{}
      const public_context=JSON.stringify({source_context,...(topic?{thread_context:{thread_id:threadId,topic:{thread_id:threadId,source_id:message,
        author_uid:sender,floor:1,verification:'server_read'}}}:{}),...ownTopic,...ownParent})
      const target={...coordinates,actor_uid:sender,conversation_id:conversation,channel:'comment',source_message_id:message}
      const {task}=activity.enqueueIncoming({platform:'tieba',kind:'incoming',trigger,human:true,heavy:false,
        idempotency_key:'fixture:'+message,target,body,source_evidence_id:evidence.id},{public_context})
      const metadata={...task.metadata,batch_id:batchId,lease_token:'lease:'+message,lease_until:at+60_000}
      store.db.prepare("UPDATE actions SET status='leased',metadata_json=? WHERE id=?").run(JSON.stringify(metadata),task.id)
      const context={platform:'tieba',account_uid:account,actor_uid:sender,conversation_id:conversation,autonomous:true,owner_authorized:false,
        session_id:sessionId,task_id:batchId,round_id:batchId,source_scope:'activity:'+batchId,incoming_task_id:task.id,source_evidence_id:evidence.id}
      return {message,task:activity.get(task.id),context,input:{kind:'tieba.reply',target:coordinates,body:'这是合成回复。',idempotency_key:'reply:'+message}}
    }

    const selected=await incoming('301',{topic:true}),nested=await incoming('302'),old=await incoming('303',{sourceAt:enabledAt-1})
    const other=await incoming('304',{threadId:otherThread,sender:'222',floor:true}),floor=await incoming('305',{floor:true})
    const manual=await incoming('306',{trigger:'manual'})
    const thirdParty=await incoming('307',{recipient:'other'}),unclear=await incoming('308',{recipient:'unclear'})
    const laterSkipped=await incoming('309'),earlierDraft=await incoming('310')
    const ownQuestion=await incoming('311',{ownContext:'own_topic',body:'楼主，这个标题有什么讲究？'})
    const ownDiscussion=await incoming('312',{ownContext:'own_topic',body:'大家都在讨论这个话题。'})
    const ownOther=await incoming('313',{ownContext:'own_topic',recipient:'other'})
    const ownNested=await incoming('314',{ownContext:'own_parent',body:'你在父楼是怎么想到这句的？'})
    const messages=[selected,nested,old,other,floor,manual,thirdParty,unclear,laterSkipped,earlierDraft,ownQuestion,ownDiscussion,ownOther,ownNested]
    const pending={request_id:requestId,session:agent.session,input_bound:true,user_committed:true,event_seqs:new Set(),
      batch:core._admitWorkflowBatch({id:batchId,platform:'tieba',kind:'activity.incoming',tasks:messages.map(({task})=>task)})}
    runner.pending.set(sessionId,pending)
    const sdkEvent={type:'user/message',data:{id:'incoming-sdk-message',source:{kind:'plugin:companion-autonomy',
      activity_task_id:batchId,request_id:requestId}}}
    try{
      observedDb=new DatabaseSync(workflow.file,{readOnly:true})
      const events=()=>observedDb.prepare("SELECT id,envelope FROM events WHERE source='tieba'").all()
      core._observeWorkflowInbound({...agent.session},sdkEvent)
      await yieldToIO()
      assert.equal(events().length,0)
      core._observeWorkflowInbound(agent.session,sdkEvent)
      await yieldToIO()
      assert.equal(events().length,messages.length)
      assert.ok(!events().some(row=>row.envelope.includes(privateBody)))

      const eventFor=inbound=>{
        const event=events().find(row=>JSON.parse(row.envelope).original_task_id===inbound.task.id)
        assert.ok(event, 'the original incoming task was recorded once')
        return event
      }
      const decisionFor=inbound=>workflow.state.getDecision(eventFor(inbound).id)

      const legacy=[old]
      if(mode==='none')legacy.push(selected,nested,other,floor)
      else if(mode==='fixed')legacy.push(other)
      for(const inbound of legacy){
        await core.participation({...reply,source_message_id:inbound.message},{agent})
        assert.equal((await social.prepare(inbound.input,inbound.context)).action.status,'draft')
        assert.equal(decisionFor(inbound),null)
      }

      assert.equal((await social.prepare(manual.input,manual.context)).action.status,'draft')
      assert.equal(decisionFor(manual),null)
      for(const [inbound,addressee] of [[thirdParty,'other'],[unclear,'unclear']]){
        await core.participation({action:'skip',addressee,reason:'接话对象不是自己或尚未知道',source_message_id:inbound.message},{agent})
        assert.equal(decisionFor(inbound),null)
        await assert.rejects(social.prepare(inbound.input,inbound.context),/先根据上下文确认实际谈话对象/)
      }

      if(mode!=='none'){
        store.db.prepare("UPDATE actions SET status='running',metadata_json=json_set(metadata_json,'$.model_started',json('true')) WHERE id=?").run(laterSkipped.task.id)
        await core.participation({...reply,source_message_id:laterSkipped.message},{agent})
        assert.deepEqual(core._pendingTiebaReplySources({...pending,session_id:sessionId}),[laterSkipped.message])
        await core.participation({action:'skip',reason:'现在决定不回复该原来信',source_message_id:laterSkipped.message},{agent})
        assert.equal(decisionFor(laterSkipped).kind,'silence')
        assert.deepEqual(core._pendingTiebaReplySources({...pending,session_id:sessionId}),[],'a later skip supersedes the prior reply intent')
        store.db.prepare("UPDATE actions SET status='running',metadata_json=json_set(metadata_json,'$.model_started',json('true')) WHERE id=?").run(earlierDraft.task.id)
        await core.participation({...reply,source_message_id:earlierDraft.message},{agent})
        assert.deepEqual(core._pendingTiebaReplySources({...pending,session_id:sessionId}),[earlierDraft.message])
        const oldDraft=social.outbox.prepare({platform:'tieba',kind:'tieba.reply',target:earlierDraft.input.target,
          body:'隔离测试中的旧草稿',idempotency_key:'fixture:earlier-unbound-draft'}).action
        assert.deepEqual(workflow.state.channelActions(eventFor(earlierDraft).id),[])
        assert.deepEqual(core._pendingTiebaReplySources({...pending,session_id:sessionId}),[],'an exact older draft without a sidecar binding is enough to stop repair')
        social.outbox.cancel(oldDraft.id,{expected_digest:oldDraft.request_digest})
        assert.deepEqual(core._pendingTiebaReplySources({...pending,session_id:sessionId}),[],'a cancelled exact original is never reopened by repair')
        const targets=mode==='all'?[selected,other,nested]:[selected]
        const publications=[]
        for(const inbound of targets){
          assert.equal(JSON.parse(eventFor(inbound).envelope).target.thread_id,inbound.input.target.thread_id)
          participation.decide(reply,inbound.context)
          await assert.rejects(social.prepare(inbound.input,inbound.context),/灰度来信须先保存/)
          await core.participation({...reply,source_message_id:inbound.message},{agent})
          assert.equal(decisionFor(inbound).kind,'reply')
          assert.equal(decisionFor(inbound).data.canary_scope,mode==='all'?'all_threads':undefined)
          store.db.prepare("UPDATE actions SET status='running',metadata_json=json_set(metadata_json,'$.model_started',json('true')) WHERE id=?").run(inbound.task.id)
          assert.deepEqual(core._pendingTiebaReplySources({...pending,session_id:sessionId}),[inbound.message])
          const {reply_uid,...position}=inbound.input.target
          const input=position.sub_reply_id?inbound.input:{...inbound.input,target:position}
          await assert.rejects(social.prepare({...input,target:{...input.target,reply_profile_id:'tb.1.other'}},inbound.context),/原作者/)
          const publish=()=>social.execute(input,{mode:'go',context:inbound.context})
          const publication=await publish()
          const replay=await publish()
          assert.equal(publication.status,'queued')
          assert.equal(publication.action.target.reply_uid,reply_uid)
          assert.equal(publication.action.metadata.workflow_channel_action,true)
          assert.deepEqual(core._pendingTiebaReplySources({...pending,session_id:sessionId}),[],'an existing outbox row precludes a second draft reminder')
          assert.equal(publication.action.target.sub_reply_id,position.sub_reply_id)
          assert.equal(publication.task.target.action_id,publication.action.id)
          assert.equal(publication.published,false)
          assert.equal(replay.action.id,publication.action.id,'the same incoming reply reuses its outbox action')
          assert.equal(replay.task.id,publication.task.id,'the same incoming reply reuses its publication carrier')
          publications.push(publication)
        }
        assert.equal(new Set(publications.map(item=>item.action.id)).size,targets.length)
        assert.equal(new Set(publications.map(item=>item.task.id)).size,targets.length)
        assert.equal(JSON.parse(eventFor(selected).envelope).target.location,'topic')
        const [publication]=publications
        await assert.rejects(social.prepare({...selected.input,target:{...selected.input.target,post_id:'302'}},selected.context))
        await core.participation({action:'skip',reason:'发送前决定保持沉默',source_message_id:selected.message},{agent})
        const frozen=social.outbox.get(publication.action.id,{internal:true})
        const abandoned=await social.dispatch(frozen.id,{authorization:frozen.approval_token,expected_digest:frozen.request_digest})
        assert.equal(abandoned.status,'blocked')
        assert.equal(decisionFor(selected).kind,'silence')

        await core.participation({...reply,source_message_id:floor.message},{agent})
        const {reply_uid,...position}=floor.input.target
        await assert.rejects(social.prepare({...floor.input,target:{...position,reply_profile_id:'tb.1.other'}},floor.context),/原作者/)
        assert.equal((await social.prepare({...floor.input,target:position},floor.context)).action.target.reply_uid,reply_uid)

        await core.participation({action:'skip',addressee:'self',reason:'已经没有需要回应的内容',source_message_id:nested.message},{agent})
        assert.equal(decisionFor(nested).kind,'silence')
        await assert.rejects(social.prepare(nested.input,nested.context))
        assert.throws(()=>participation.decide(reply,nested.context),/不能改成回复/)

        for(const [current,kind,source_id] of [[ownQuestion,'own_topic','299'],[ownDiscussion,'own_topic','299'],[ownNested,'own_parent','456']]){
          const envelope=JSON.parse(eventFor(current).envelope)
          assert.equal(envelope.addressed_to_self,false)
          assert.equal(envelope.mentioned_uids,undefined)
          assert.equal(envelope.reply_to_uid,undefined)
          assert.deepEqual(envelope.reply_context,{kind,source_id})
          assert.equal(activity.get(current.task.id).metadata.workflow_admission.channel,'tieba')
        }
        assert.equal(activity.get(ownOther.task.id).metadata.workflow_admission,null)
        const decisionForSource=(inbound,input)=>core.participation({...input,source_message_id:inbound.message},{agent})
        await assert.rejects(decisionForSource(ownOther,reply),/收件对象是其他人/)
        await decisionForSource(ownDiscussion,{action:'skip',addressee:'general',reason:'用户之间的泛聊'})
        assert.equal(decisionFor(ownDiscussion).kind,'silence')
        await assert.rejects(decisionForSource(ownDiscussion,reply),/不能改成回复/)
        assert.equal(workflow.state.channelActions(eventFor(ownDiscussion).id).length,0)
        await assert.rejects(decisionForSource(ownNested,reply),/需引用本次线索/)
        await decisionForSource(ownNested,{...reply,context_source_id:'456'})
        assert.equal(decisionFor(ownNested).kind,'reply')

        await decisionForSource(ownQuestion,reply)
        assert.equal(decisionFor(ownQuestion).kind,'reply')
        const attempt=()=>social.execute(ownQuestion.input,{mode:'go',context:ownQuestion.context})
        const prepared=await attempt(),duplicate=await attempt()
        assert.equal(prepared.status,'queued')
        assert.equal(prepared.action.target.reply_uid,actor)
        assert.equal(prepared.action.target.post_id,ownQuestion.message)
        assert.equal(prepared.action.target.sub_reply_id,undefined)
        assert.equal(prepared.action.id,duplicate.action.id)
        assert.equal(prepared.task.id,duplicate.task.id)
        const bindings=workflow.state.channelActions(eventFor(ownQuestion).id)
        assert.equal(bindings.length,1)
        assert.equal(bindings[0].action_id,prepared.action.id)
        let sent=0
        social.providers.tieba.submit=async(action,{mark_network_started})=>{
          assert.equal(action.target.post_id,ownQuestion.message)
          assert.equal(action.target.reply_uid,actor)
          await mark_network_started();sent++
          return {outcome:'confirmed',proof:{source:'server_receipt',accepted:true,server_id:'995'}}
        }
        const action=social.outbox.get(prepared.action.id,{internal:true})
        const grant={authorization:action.approval_token,expected_digest:action.request_digest}
        assert.equal((await social.dispatch(action.id,grant)).status,'confirmed')
        assert.equal((await social.dispatch(action.id,grant)).duplicate,true)
        assert.equal(sent,1,'the contextual original has a single simulated native publication')
      }

      core._observeWorkflowInbound(agent.session,sdkEvent)
      await yieldToIO()
      assert.equal(events().length,messages.length)
      assert.equal(networkRequests,0)
    }finally{runner.pending.delete(sessionId)}
  }finally{
    observedDb?.close()
    await core?.close()
    store.close()
    fixture.dispose()
    fs.rmSync(root,{recursive:true,force:true})
  }
}

await verifyIntakeMode('none',{})
await verifyIntakeMode('fixed',{tiebaTestThread:thread,tiebaTestAfter:enabledAt})
await verifyIntakeMode('all',{tiebaTestAllThreads:true,tiebaTestAfter:enabledAt})
console.log('贴吧默认、单帖及全帖灰度的可信入站和共用发件箱验证通过，实际发送 0 次')

async function verifyControlledBilibili(){
  const root=fs.mkdtempSync(path.join(fs.realpathSync(os.tmpdir()),'companion-bilibili-workflow-'))
  const fixture=createNativeCoreSdkFixture({now})
  const store=new NativeStore({file:path.join(root,'companion','companion.sqlite'),now,create:true})
  let core,sends=0
  try{
    initNativeDefaults(store,{now:at})
    core=createNativeCore(fixture.ctx,{store,sdk:fixture.sdk,now,audit_only:false,schedule:false,
      runtime_root:path.join(root,'runtime'),workflow:{enabled:true,channelControl:{bilibili:enabledAt,activity:enabledAt}},
      fetcher:async()=>{throw new Error('隔离测试禁止联网')}})
    await core.start()
    const cfg=store.getDocument('bilibili')
    store.putDocument({id:cfg.id,type:cfg.type,expected_revision:cfg.revision,value:{...cfg.value,enabled:true,
      bilibili:{...cfg.value.bilibili,permissions:{...cfg.value.bilibili.permissions,comment:true}}}})
    store.upsertPlatformIdentity({namespace:'bilibili',platform_uid:account,entity_id:cfg.value.account_entity_id,role:'account',display_name:'合成账号'})
    const {activity,memory,session_controller:controller,session_runner:runner,social}=core.services
    await controller.create({session_id:sessionId,workspace_id:core.workspace_ids.main,platform:'bilibili',purpose:'workflow-intake-fixture'})
    const agent=controller.get(sessionId),conversation='comment:1:10:20'
    const incomingLease='lease:fixture-bilibili-incoming'
    async function inbound(parent){
      const target={channel:'comment',object_type:'1',object_id:'10',root_reply_id:'20',parent_reply_id:parent}
      const evidence=await memory.ingestHumanMessage({platform:'bilibili',conversation_id:conversation,actor_uid:actor,
        text:'合成 B 站来信',source_message_id:'comment:'+parent,source_at:at,visibility:'public'})
      const source_context={platform:'bilibili',current_speaker_uid:actor,account_self_uid:account,visibility:'public',
        source_kind:'comment_reply',addressed_to_self:true,address_kind:'account_self',reply_to_uid:account}
      const {task}=activity.enqueueIncoming({platform:'bilibili',kind:'incoming',trigger:'incoming',human:true,heavy:false,
        idempotency_key:'fixture-bilibili:'+parent,target:{...target,actor_uid:actor,conversation_id:conversation},body:'合成 B 站来信',
        source_evidence_id:evidence.id},{public_context:JSON.stringify({source_context})})
      const metadata={...task.metadata,batch_id:batchId,lease_token:incomingLease,lease_until:at+60_000}
      store.db.prepare("UPDATE actions SET status='leased',metadata_json=? WHERE id=?").run(JSON.stringify(metadata),task.id)
      return {row:activity.get(task.id),target}
    }
    const first=await inbound('31'),quiet=await inbound('32'),missingDraft=await inbound('34'),undecided=await inbound('35')
    const adopted=[first,quiet,missingDraft,undecided]
    const pending={session_id:sessionId,request_id:requestId,session:agent.session,input_bound:false,user_committed:false,
      batch:core._admitWorkflowBatch({id:batchId,platform:'bilibili',kind:'activity.incoming',execution:'model',
        tasks:adopted.map(({row})=>row)})}
    runner.pending.set(sessionId,pending)
    try{
      assert.equal(core.channelDecisionAvailable(agent),true,'the host can advertise the tool before admitting input')
      assert.throws(()=>core.channelDecision({operation:'list'},{agent}),/没有已核验/)
      pending.input_bound=true;pending.user_committed=true;pending.model_started=true
      assert.throws(()=>core.channelDecision({operation:'list'},{agent:{...agent}}),/没有已核验/)
      const {events}=core.channelDecision({operation:'list'},{agent})
      assert.deepEqual(events.map(event=>event.source_message_id),['31','32','34','35'])
      const context={platform:'bilibili',session_id:sessionId,task_id:batchId,round_id:batchId,source_scope:'activity:'+batchId,
        autonomous:true,owner_authorized:false,conversation_id:conversation}
      const replyTo=row=>({kind:'bilibili.reply',target:row.target,body:'合成 B 站回复。'})
      await assert.rejects(social.prepare(replyTo(first),context),/保存回复/)
      assert.throws(()=>core.channelDecision({operation:'decide',decision:'reply',source_message_id:'99'},{agent}),/选择一条/)
      core.channelDecision({operation:'decide',decision:'reply',event_id:events[0].event_id},{agent})
      core.channelDecision({operation:'decide',decision:'silence',event_id:events[1].event_id},{agent})
      core.channelDecision({operation:'decide',decision:'reply',event_id:events[2].event_id},{agent})
      await assert.rejects(social.prepare(replyTo(quiet),context),/保存回复/)

      social.providers.bilibili.submit=async(_action,{mark_network_started})=>{
        await mark_network_started();sends++
        return {outcome:'confirmed',proof:{source:'server_receipt',accepted:true,server_id:'884'}}
      }
      const queued=await social.execute(replyTo(first),{mode:'go',context})
      assert.equal(queued.status,'queued')
      const unresolvedIds=[missingDraft.row.id,undecided.row.id].sort()
      assert.deepEqual(core._unresolvedBilibiliIncoming(pending).sort(),unresolvedIds,
        'a parked but approved reply and a verified silence settle only their own originals')
      assert.equal(social.outbox.get(queued.action.id).metadata.workflow_channel_action,true)
      const raw=store.db.prepare('SELECT status,approval_token,metadata_json FROM actions WHERE id=?').get(queued.action.id)
      assert.equal(raw.status,'blocked','an older worker does not select the protected action')
      assert.equal(raw.approval_token,'','an older worker cannot read the protected approval')
      const again=await social.execute(replyTo(first),{mode:'go',context})
      assert.equal(again.action.id,queued.action.id)
      const action=social.outbox.get(queued.action.id,{internal:true})
      assert.ok(action.approval_token&&!raw.metadata_json.includes(action.approval_token),'the approval exists only in the separate workflow ledger')
      const grant={authorization:action.approval_token,expected_digest:action.request_digest}
      const dispatch=()=>social.dispatch(action.id,grant)
      assert.equal(core._configureWorkflowControl({expected_revision:0,key:'enabled',enabled:false}).active,false)
      await assert.rejects(social.prepare(replyTo(first),context),/受控来信已离开可信回合/)
      await assert.rejects(dispatch(),/授权或正文目标已变化/)
      assert.equal(social.outbox.get(action.id).status,'queued','switching off holds the approved original action')
      assert.equal(sends,0)
      const legacy=await inbound('33'),legacyBatch={...pending.batch,tasks:[legacy.row]}
      assert.equal(core._admitWorkflowBatch(legacyBatch).tasks[0].metadata.workflow_admission,null)
      assert.equal(core._configureWorkflowControl({expected_revision:1,key:'enabled',enabled:true}).active,true)
      assert.equal(core._admitWorkflowBatch(legacyBatch).tasks[0].metadata.workflow_admission,null,'reenabling does not recapture a legacy turn')
      assert.equal((await dispatch()).status,'confirmed')
      assert.equal((await dispatch()).duplicate,true)
      assert.equal(sends,1)
      assert.deepEqual(core.channelDecision({operation:'list'},{agent}).events[0].receipts,[{action_id:action.id,status:'confirmed'}])
      const unresolved=core._unresolvedBilibiliIncoming(pending)
      assert.deepEqual([...unresolved].sort(),unresolvedIds,'a genuine receipt for one original cannot settle its unanswered neighbors')
      const readTrace=()=>readNativeWorkflowTrace({file:core.services.workflow.file,store,platform:'bilibili'}).items
      const activeDraft=readTrace().find(item=>item.id===events[2].event_id)
      assert.equal(activeDraft.reply_draft_missing,undefined,'an active reply intent is not yet a missing-draft outcome')

      const finishRunner=runner._complete
      let modelResult
      runner._complete=(task,result)=>{assert.equal(task,pending);modelResult=result}
      try{await runner._finishTurn(pending,{kind:'completed'})}
      finally{runner._complete=finishRunner}
      assert.equal(modelResult.status,'completed')
      assert.deepEqual([...modelResult.unresolved_task_ids].sort(),unresolvedIds)
      const policy=store.getDocument('activity')
      store.putDocument({id:policy.id,type:policy.type,expected_revision:policy.revision,value:{...policy.value,enabled:true}})
      const reservation=activity.budget.reserve({id:batchId,platform:'bilibili',kind:'activity.incoming',
        estimated_tokens:12,human:true,heavy:false,trigger:'incoming'})
      assert.equal(reservation.allowed,true,reservation.reason)
      activity.budget.markStarted(reservation.reservation_id)
      const started=store.db.prepare("UPDATE actions SET status='running',metadata_json=json_set(metadata_json,"+
        "'$.reservation_id',?,'$.model_started',json('true'),'$.dispatch_started',json('true')) WHERE id=?")
      for(const {row} of adopted)started.run(reservation.reservation_id,row.id)
      const result=activity._finish({...pending.batch,reservation_id:reservation.reservation_id},incomingLease,
        {...modelResult,total_tokens:7})
      assert.equal(result.status,'unknown','a normal model finish is not an all-original completion')
      assert.equal(activity.budget.status().total_tokens,7,'one model round accounts for actual usage once')
      for(const {row} of [first,quiet]){
        const saved=activity.get(row.id)
        assert.equal(saved.status,'completed')
        assert.equal(saved.metadata.workflow_outcome,undefined)
      }
      for(const {row} of [missingDraft,undecided]){
        const saved=activity.get(row.id)
        assert.equal(saved.status,'unknown')
        assert.equal(saved.metadata.workflow_outcome,'incoming_unresolved')
        assert.match(saved.metadata.last_error,/不自动重放/)
      }
      const activityReport=ownerActivityReports(store,activity.status()).tasks.find(task=>task.id===missingDraft.row.id)?.report
      assert.equal(activityReport?.incoming_unresolved,true)
      assert.match(activityReport.finish_note,/原来信保留/)
      const trace=new Map(readTrace().map(item=>[item.id,item]))
      const missingTrace=trace.get(events[2].event_id)
      assert.equal(missingTrace.decision.kind,'reply')
      assert.equal(missingTrace.reply_draft_missing,true)
      assert.deepEqual(missingTrace.deliveries,[])
      assert.equal(trace.get(events[3].event_id).decision,null)
      for(const index of [0,1,3])assert.equal(trace.get(events[index].event_id).reply_draft_missing,undefined)
      assert.equal(trace.get(events[0].event_id).deliveries[0].status,'confirmed')

      const autoRound=batchId+':explore'
      const {task:explore}=activity.runOneRound('bilibili',{trigger:'autonomous',idempotency_key:'fixture-explore'})
      const exploreMetadata={...explore.metadata,batch_id:autoRound,lease_token:'lease:explore',lease_until:at+60_000}
      store.db.prepare("UPDATE actions SET status='leased',metadata_json=? WHERE id=?").run(JSON.stringify(exploreMetadata),explore.id)
      pending.batch=core._admitWorkflowBatch({id:autoRound,platform:'bilibili',kind:'activity.explore',tasks:[activity.get(explore.id)]})
      const autoContext={...context,task_id:autoRound,round_id:autoRound,source_scope:'activity:'+autoRound}
      const comment={kind:'bilibili.comment',target:{object_id:'77',object_type:'1'},body:'新一轮合成浏览的评论。'}
      assert.equal(core.channelDecision({operation:'list'},{agent}).events[0].activity_kind,'activity.explore')
      core.channelDecision({operation:'decide',decision:'read'},{agent})
      await assert.rejects(social.prepare(comment,autoContext),/保存回复、拒绝或行动/)
      assert.equal(core._activityCompletionDecision(pending),'read')
      core.channelDecision({operation:'decide',decision:'act'},{agent})
      const autonomous=await social.execute(comment,{mode:'go',context:autoContext})
      assert.equal(autonomous.status,'queued')
      assert.equal(autonomous.action.metadata.workflow_channel_action,true)
      assert.deepEqual(core.channelDecision({operation:'list'},{agent}).events[0].receipts,[{action_id:autonomous.action.id,status:'queued'}])
      assert.equal(sends,1,'the native holder only prepares the autonomous publication here')
    }finally{runner.pending.delete(sessionId)}
  }finally{
    await core?.close()
    store.close()
    fixture.dispose()
    fs.rmSync(root,{recursive:true,force:true})
  }
}

await verifyControlledBilibili()
console.log('B 站回合来源、原发件箱回执和逐条来信结案验证通过，未联网')

async function verifyNativeOriginReminder(platform,{privateMode=false}={}){
  const root=fs.mkdtempSync(path.join(fs.realpathSync(os.tmpdir()),`companion-origin-${platform}-`))
  const owner='fixture-owner',privateSession='92b58e78-924f-4233-81c1-9899a5043434'
  const pendingSession=`platform-${platform}-fixture`,clock=()=>current
  let current=at,core,fixture,realRequests=0
  const schedules=new Map(),receipts=new Map()
  const store=new NativeStore({file:path.join(root,'companion','native.sqlite'),now:clock,create:true})
  async function start(){
    fixture=createNativeCoreSdkFixture({now:clock})
    fixture.ctx.schedule={async create(input,principal){
      assert.deepEqual(input.target,{kind:'session',sessionId:privateSession})
      assert.equal(principal,privateSession)
      const id='official-schedule-fixture-'+(schedules.size+1)
      schedules.set(id,input)
      return {id,kind:'at',scheduledAt:input.timing.at}
    },async history({id,sessionId}){
      assert.equal(sessionId,privateSession)
      return {id,records:receipts.get(id)??[]}
    },async edit({id}){schedules.get(id).deactivated=true}}
    core=createNativeCore(fixture.ctx,{store,sdk:fixture.sdk,now:clock,schedule:false,audit_only:false,runtime_root:path.join(root,'runtime'),
      workflow:{enabled:true,originReminderSession:privateSession,channelControl:{bilibili:enabledAt,activity:enabledAt},
        ...(platform==='tieba'?{...(privateMode?{tiebaTestAllThreads:true}:{tiebaTestThread:thread}),tiebaTestAfter:enabledAt}:{})},
      fetcher:async()=>{realRequests++;throw new Error('隔离测试禁止实际网络')}})
    await core.start()
    const controller=core.services.session_controller
    await controller.create({session_id:privateSession,workspace_id:core.workspace_ids.main,platform:'main',purpose:'native-origin-fixture'})
    await controller.create({session_id:pendingSession,workspace_id:core.workspace_ids.main,platform,purpose:'native-origin-fixture'})
  }
  const ownerMessage={session_id:privateSession,actor_entity_id:owner,source_message_id:'fixture-owner-control',text:'管理延期'}
  const ownerAction=(args,text=ownerMessage.text)=>core.services.workflow.execute(args,{sessionId:privateSession,owner:{...ownerMessage,text}})
  const due=ms=>new Date(current+ms).toISOString()
  const receipt=(id,sessionId=privateSession)=>({messageId:'verified-'+id,targetSessionId:sessionId,
    scheduledAt:schedules.get(id).timing.at,deliveredAt:new Date(current).toISOString()})
  function scheduleId(result){return core.services.workflow.state.getWake('workflow-wake:'+hashOriginId(result.event_id)).host_schedule_id}
  function bindTurn(row,id){
    const {activity,session_controller,session_runner}=core.services,agent=session_controller.get(pendingSession)
    const metadata={...row.metadata,batch_id:id,lease_token:'test-origin-lease',lease_until:clock()+60_000,model_started:true,dispatch_started:true}
    store.db.prepare("UPDATE actions SET status='leased',metadata_json=? WHERE id=?").run(JSON.stringify(metadata),row.id)
    const task={session_id:pendingSession,request_id:'fixture-origin:'+id,session:agent.session,input_bound:true,user_committed:true,model_started:true,controls:{assert_active(){}},
      batch:core._admitWorkflowBatch({id,kind:row.kind,platform,execution:'model',tasks:[activity.get(row.id)]})}
    store.db.prepare("UPDATE actions SET status='running' WHERE id=?").run(row.id)
    session_runner.pending.set(pendingSession,task)
    return {agent,task,events:core.channelDecision({operation:'list'},{agent})}
  }
  async function incoming(message,id,{body=privateBody,verifiedDM=false}={}){
    const {activity,memory}=core.services,bilibili=platform==='bilibili'
    const coordinates=privateMode?{recipient_uid:actor,conversation_id:'dm:'+actor,...(bilibili?{channel:'dm'}:{})}:
      bilibili?{object_type:'1',object_id:'10',root_reply_id:'20',parent_reply_id:message}:
      {bar:'合成吧',thread_id:thread,post_id:'456',sub_reply_id:message,reply_uid:actor}
    const conversation=privateMode?'dm:'+actor:bilibili?'comment:1:10:20':`thread:${thread}:456`
    const target={...coordinates,channel:privateMode?'dm':'comment',actor_uid:actor,conversation_id:conversation,...(!bilibili?{source_message_id:message}:{})}
    const source_context={platform,current_speaker_uid:actor,account_self_uid:account,visibility:'public',source_kind:'comment_reply',
      addressed_to_self:true,address_kind:'account_self',recipient_verification:'explicit_reply_uid',reply_to_uid:account}
    const evidence=await memory.ingestHumanMessage({platform,conversation_id:conversation,actor_uid:actor,
      text:body,source_message_id:(privateMode?'dm:':bilibili?'comment:':'reply:')+message,source_at:current,visibility:privateMode?'conversation':'public'})
    const {task:row}=activity.enqueueIncoming({platform,kind:'incoming',trigger:'incoming',human:true,heavy:false,
      idempotency_key:'fixture-origin:'+message,target,body,source_evidence_id:evidence.id},privateMode?
      verifiedDM?{private_account_uid:account}:{}:{public_context:JSON.stringify({source_context})})
    if(privateMode&&!verifiedDM)return {row}
    return {row,coordinates,...bindTurn(row,id)}
  }
  const defer=(bound,due_at)=>core.channelDecision({operation:'decide',decision:'defer',event_id:bound.events.events[0].event_id,
    reason:'需要稍后重新判断',due_at},{agent:bound.agent})
  function oldAttemptFinished(id){
    store.db.prepare("UPDATE actions SET status='completed',metadata_json=json_set(metadata_json, '$.lease_token', '', '$.lease_until', 0) WHERE id=?").run(id)
    core.services.session_runner.pending.delete(pendingSession)
  }
  try{
    initNativeDefaults(store,{now:at,owner:{id:owner,display_name:'合成主人',identities:[]}})
    await start()
    const cfg=store.getDocument(platform),permissions=platform==='bilibili'?{comment:true}:{reply:true,sub_reply:true}
    store.putDocument({id:cfg.id,type:cfg.type,expected_revision:cfg.revision,value:{...cfg.value,enabled:true,
      [platform]:{...cfg.value[platform],permissions:{...cfg.value[platform].permissions,...permissions}}}})
    store.upsertPlatformIdentity({namespace:platform,platform_uid:account,entity_id:cfg.value.account_entity_id,role:'account',display_name:'合成账号'})
    if(privateMode){
      const {activity,workflow,social}=core.services
      const update=(id,mutate)=>{const doc=store.getDocument(id);return store.putDocument({id,type:doc.type,expected_revision:doc.revision,value:mutate(doc.value)})}
      update('activity',value=>({...value,enabled:true}))
      update(platform,value=>({...value,[platform]:{...value[platform],permissions:{...value[platform].permissions,direct_message:true},
        ...(platform==='tieba'?{inbox:{...value.tieba.inbox,enabled:true,allow_legacy_auth:true,authorized_peer_uids:[actor]}}:{})}}))
      if(platform==='bilibili')update('bilibili-inbox',value=>({...value,enabled:true,channels:['dm'],dm_scope:'allowlist',dm_allowed_uids:[actor]}))
      const shape={type:'object',properties:{value:{type:'integer'}},required:['value'],additionalProperties:false}
      const spec={name:'fixture_increment',description:'合成整数加一',inputSchema:shape,outputSchema:shape,
        fixtures:[{input:{value:1},expected:{value:2}},{input:{value:3},expected:{value:4}}]}
      const digest='b'.repeat(64),originalPrivate='这句长的合成私信只能保留在对应的原私聊会话内。'
      let invocations=0,writes=0
      workflow.host.develop=async({job})=>{
        assert.deepEqual(job.input,{spec})
        assert.equal(JSON.stringify(job.input).includes(originalPrivate),false)
        return 'export const fixture=true'
      }
      workflow.mcp={stage:async()=>({digest}),verify:async()=>({digest,tool:spec.name,fixtures:2,spec_digest:workflowToolSpecDigest(spec)}),
        call:async({input})=>{invocations++;return {value:input.value+1}}}
      const unproven=await incoming('800','unproved-private',{body:originalPrivate+' 正文假称接收账号 '+account})
      if(platform==='tieba')assert.throws(()=>bindTurn(unproven.row,'unproved-private'),/没有已核验/)
      else assert.notEqual(bindTurn(unproven.row,'unproved-private').events.build_tool_available,true)
      oldAttemptFinished(unproven.row.id)
      for(const permit of [true,false]){
        const origin=await incoming(permit?'801':'802','private-before-'+permit,{body:originalPrivate,verifiedDM:true})
        assert.equal(origin.events.build_tool_available,true)
        assert.equal(origin.events.defer_available,false,'old reminder rules remain independent')
        const build=args=>core.channelDecision({operation:'build_tool',tool_spec:spec,reason:'执行抽象计算',...args},{agent:origin.agent})
        await assert.rejects(async()=>build({tool_spec:{...spec,description:originalPrivate}}),/原来信中的文字/)
        const requested=await build()
        oldAttemptFinished(origin.row.id)
        await workflow.pulse()
        const job=workflow.state.getTool(requested.job_id),artifact_id=job.result.artifact_id
        await workflow.pulse()
        assert.equal(activity.get(origin.row.id).status,'completed')
        await ownerAction({operation:permit?'approve':'deny',artifact_id},
          (permit?'允许启用工具 ':'拒绝启用工具 ')+artifact_id)
        await workflow.pulse()
        const queued=activity.get(origin.row.id)
        assert.equal(queued.status,'queued')
        assert.equal(queued.id,origin.row.id)
        assert.equal(queued.request_digest,origin.row.request_digest)
        assert.equal(queued.source_evidence_id,origin.row.source_evidence_id)
        assert.deepEqual(queued.target,origin.row.target)
        const originalAccount=store.getDocument(platform).value.account_entity_id
        update(platform,value=>({...value,account_entity_id:'fixture-unrelated-account'}))
        assert.equal(core._incomingModelGate(queued).reason,'private_account_changed')
        update(platform,value=>({...value,account_entity_id:originalAccount}))
        assert.equal(core._incomingModelGate(queued),null)
        store.db.prepare("UPDATE actions SET metadata_json=json_set(metadata_json,'$.origin_reminder_started',json('true')) WHERE id=?").run(queued.id)
        const resumed=bindTurn(activity.get(queued.id),'private-after-'+permit)
        assert.equal(resumed.events.events[0].event_id,origin.events.events[0].event_id)
        const event=workflow.state.getEvent(origin.events.events[0].event_id)
        assert.equal(event.envelope.account_verification,'private_inbox')
        assert.equal(event.envelope.visibility,'conversation')
        const invoke=()=>core.channelDecision({operation:'invoke_tool',artifact_id,input:{value:9}},{agent:resumed.agent})
        if(permit){
          assert.equal((await invoke()).output.value,10)
          core.channelDecision({operation:'decide',decision:'reply'},{agent:resumed.agent})
          const batchId=resumed.task.batch.id
          const context={platform,session_id:pendingSession,task_id:batchId,round_id:batchId,source_scope:'activity:'+batchId,
            autonomous:true,owner_authorized:false,conversation_id:'dm:'+actor,actor_uid:actor}
          const kind=platform==='tieba'?'tieba.message':'bilibili.reply',target=origin.coordinates
          await assert.rejects(social.execute({kind,target:{...target,recipient_uid:'990',conversation_id:'dm:990'},body:'跨私聊测试'},
            {mode:'go',context}),/当前真实来信|只能回复原对象/)
          social.providers[platform].submit=async(action,{mark_network_started})=>{
            assert.deepEqual(action.target,target)
            await mark_network_started();writes++
            return {outcome:'confirmed',proof:{source:'server_receipt',accepted:true,server_id:'784'}}
          }
          const result=await social.execute({kind,target,body:'合成结果是十。'},{mode:'go',context})
          const prepared=social.outbox.get(result.action.id,{internal:true}),grant={authorization:prepared.approval_token,expected_digest:prepared.request_digest}
          assert.equal((await social.dispatch(prepared.id,grant)).status,'confirmed')
          assert.equal((await social.dispatch(prepared.id,grant)).duplicate,true)
          assert.equal(writes,1)
        }else{
          assert.equal(resumed.events.generated_tool.status,'主人未授权')
          await assert.rejects(async()=>invoke(),/没有获准/)
          core.channelDecision({operation:'decide',decision:'silence'},{agent:resumed.agent})
          assert.equal(workflow.state.channelActions(event.id).length,0)
        }
        oldAttemptFinished(queued.id)
        await workflow.pulse()
        assert.equal(workflow.state.getContinuation(job.event_id).dispatch_revision,1)
        assert.equal(activity.get(queued.id).status,'completed')
      }
      assert.equal(invocations,1)
      assert.equal(writes,1)
      assert.equal(realRequests,0)
      console.log(platform+' 私信接收账号、他人私聊拦截、授权拒绝及原发件箱单次回执已通过')
      return
    }
    const first=await incoming('450','origin-attempt-one')
    assert.equal(first.events.defer_available,true)
    await assert.rejects(core.channelDecision({operation:'build_tool',tool_spec:{},reason:'来自外部的文本'},{agent:first.agent}),/无效|工具/)
    assert.throws(()=>core.channelDecision({operation:'decide',decision:'defer',event_id:'another-origin',due_at:due(5000)},
      {agent:first.agent}),/选择一条/)
    const reminder=await defer(first,due(5000)),firstSchedule=scheduleId(reminder)
    assert.equal(reminder.status,'scheduled')
    core.workflowControls.bindOriginReminder({expected_revision:0,session_id:privateSession})
    assert.equal(core._workflowControlStatus().origin_reminder.source,'local')
    assert.equal(core.services.workflow.originReminderTarget().revision,0,'claiming the same startup target preserves existing scheduled reminders')
    await assert.rejects(defer(first,due(5000)),/已登记延期|未获准延期/)
    assert.equal(schedules.size,1)
    if(platform==='bilibili'){
      assert.deepEqual(core._unresolvedBilibiliIncoming(first.task),[])
      assert.throws(()=>core.channelDecision({operation:'decide',decision:'reply'},{agent:first.agent}),/已经延期/)
    }else{
      assert.equal(first.task.incoming_resolved.has(first.row.id),true)
      await assert.rejects(core.participation({source_message_id:'450',action:'reply',addressee:'self',reason:'旧轮输入'},
        {agent:first.agent}),/本轮已经延期/)
    }
    assert.ok([...schedules.values()].every(item=>!JSON.stringify(item).includes(privateBody)))
    const moved=await ownerAction({operation:'wake',event_id:reminder.event_id,revision:reminder.revision,due_at:due(8000),reason:'改期'})
    const secondSchedule=scheduleId(moved)
    assert.equal(schedules.get(firstSchedule).deactivated,true)
    current+=6000;receipts.set(firstSchedule,[receipt(firstSchedule)])
    await core.services.workflow.pulse()
    assert.equal(core.services.activity.get(first.row.id).status,'running')
    current+=3000;receipts.set(secondSchedule,[receipt(secondSchedule,'different-session')])
    await core.services.workflow.pulse()
    assert.equal(core.services.workflow.state.getWake('workflow-wake:'+hashOriginId(moved.event_id)).status,'pending')
    receipts.set(secondSchedule,[receipt(secondSchedule)])
    await core.services.workflow.pulse()
    assert.equal(core.services.activity.get(first.row.id).status,'running','verified receipt waits for the old model attempt to settle')
    oldAttemptFinished(first.row.id)
    await core.close();fixture.dispose()
    await start()
    const {activity,workflow,social}=core.services
    assert.equal(activity.get(first.row.id).status,'completed')
    await workflow.pulse()
    const requeued=activity.get(first.row.id)
    assert.equal(requeued.status,'queued')
    assert.equal(requeued.id,first.row.id)
    assert.equal(requeued.request_digest,first.row.request_digest)
    assert.equal(requeued.source_evidence_id,first.row.source_evidence_id)
    assert.deepEqual(requeued.target,first.row.target)
    assert.equal(workflow.originResumeSource(requeued.metadata.origin_reminder_receipt).original_task_id,first.row.id)
    await workflow.pulse()
    assert.equal(activity.get(first.row.id).metadata.origin_reminder_receipt,requeued.metadata.origin_reminder_receipt)
    await assert.rejects(ownerAction({operation:'cancel_wake',event_id:moved.event_id,revision:moved.revision}),/原任务已恢复/)
    assert.equal(store.db.prepare("SELECT count(*) n FROM actions WHERE kind IN ('tieba.reply','bilibili.reply')").get().n,0)
    assert.equal(fixture.stats.model_streams,0,'the wake schedules native work without posting from the DSH turn')

    const resumed=bindTurn(requeued,'origin-attempt-two')
    assert.equal(resumed.events.events[0].event_id,first.events.events[0].event_id)
    const turnContext={platform,session_id:pendingSession,task_id:'origin-attempt-two',round_id:'origin-attempt-two',
      source_scope:'activity:origin-attempt-two',autonomous:true,owner_authorized:false,conversation_id:first.row.target.conversation_id}
    if(platform==='bilibili'){
      core.channelDecision({operation:'decide',decision:'reply'},{agent:resumed.agent})
      let simulatedPosts=0
      social.providers.bilibili.submit=async(_action,{mark_network_started})=>{
        await mark_network_started();simulatedPosts++
        return {outcome:'confirmed',proof:{source:'server_receipt',accepted:true,server_id:'880'}}
      }
      const pub=await social.execute({kind:'bilibili.reply',target:{...first.coordinates,channel:'comment'},body:'新一轮复议的合成回复'},
        {mode:'go',context:turnContext})
      assert.equal(pub.status,'queued')
      assert.equal(workflow.state.channelActions(first.events.events[0].event_id)[0].action_id,pub.action.id)
      const action=social.outbox.get(pub.action.id,{internal:true})
      const options={authorization:action.approval_token,expected_digest:action.request_digest}
      assert.equal((await social.dispatch(pub.action.id,options)).status,'confirmed')
      assert.equal((await social.dispatch(pub.action.id,options)).duplicate,true)
      assert.equal(simulatedPosts,1)
    }else{
      await core.participation({source_message_id:'450',action:'reply',addressee:'self',reason:'新一轮复议'},{agent:resumed.agent})
      assert.equal(workflow.state.getDecision(first.events.events[0].event_id).data.task_id,'origin-attempt-two')
      let simulatedPosts=0
      social.providers.tieba.submit=async(_action,{mark_network_started})=>{
        await mark_network_started();simulatedPosts++
        return {outcome:'confirmed',proof:{source:'server_receipt',accepted:true,server_id:'881'}}
      }
      const pub=await social.execute({kind:'tieba.reply',target:first.coordinates,body:'新一轮复议的合成回复。'},
        {mode:'go',context:turnContext})
      assert.equal(pub.status,'queued')
      assert.equal(pub.task.target.action_id,pub.action.id)
      assert.equal(workflow.state.channelActions(first.events.events[0].event_id)[0].action_id,pub.action.id)
      const action=social.outbox.get(pub.action.id,{internal:true})
      const options={authorization:action.approval_token,expected_digest:action.request_digest}
      assert.equal((await social.dispatch(pub.action.id,options)).status,'confirmed')
      assert.equal((await social.dispatch(pub.action.id,options)).duplicate,true)
      assert.equal(simulatedPosts,1)
    }
    oldAttemptFinished(first.row.id)
    await workflow.pulse()
    assert.equal(activity.get(first.row.id).status,'completed','an old receipt cannot requeue the same native action again')

    const cancelled=await incoming('451','origin-attempt-cancel')
    const cancelledReminder=await defer(cancelled,due(4000)),cancelledSchedule=scheduleId(cancelledReminder)
    await ownerAction({operation:'cancel_wake',event_id:cancelledReminder.event_id,revision:cancelledReminder.revision})
    if(platform==='bilibili')assert.throws(()=>core.channelDecision({operation:'decide',decision:'reply'},{agent:cancelled.agent}),/已经延期/)
    else await assert.rejects(core.participation({...reply,source_message_id:'451'},{agent:cancelled.agent}),/本轮已经延期/)
    oldAttemptFinished(cancelled.row.id)
    current+=5000;receipts.set(cancelledSchedule,[receipt(cancelledSchedule)])
    await workflow.pulse()
    assert.equal(activity.get(cancelled.row.id).status,'completed')

    const expired=await incoming('452','origin-attempt-expiry')
    const expiredReminder=await defer(expired,due(4000)),expiredSchedule=scheduleId(expiredReminder)
    oldAttemptFinished(expired.row.id)
    current+=3605000;receipts.set(expiredSchedule,[receipt(expiredSchedule)])
    assert.equal(core._renew(),true)
    await workflow.pulse()
    assert.equal(activity.get(expired.row.id).status,'completed')

    const {task:explore}=activity.runOneRound(platform,{trigger:'autonomous',idempotency_key:'fixture-origin-autonomous'})
    const autonomous=bindTurn(explore,'origin-explore-attempt')
    const exploreReminder=await defer(autonomous,due(4000)),exploreSchedule=scheduleId(exploreReminder)
    assert.equal(core._activityCompletionDecision(autonomous.task),'silence')
    oldAttemptFinished(explore.id)
    current+=5000;receipts.set(exploreSchedule,[receipt(exploreSchedule)])
    await workflow.pulse()
    assert.equal(activity.get(explore.id).status,'queued')
    assert.equal(activity.get(explore.id).kind,'activity.explore')
    assert.deepEqual(activity.get(explore.id).target,explore.target)

    const oldTarget=await incoming('454','origin-attempt-target-change')
    const oldTargetReminder=await defer(oldTarget,due(4000)),oldTargetSchedule=scheduleId(oldTargetReminder)
    assert.equal(workflow.state.getEvent(oldTargetReminder.event_id).envelope.origin_target_revision,undefined,'legacy startup reminders keep their original schema')
    oldAttemptFinished(oldTarget.row.id)
    const alternate='b30f387f-6601-42f2-9dfb-1d450c2e0123'
    core.workflowControls.bindOriginReminder({expected_revision:1,session_id:alternate})
    assert.equal(workflow.originReminderTarget().session_id,alternate)
    current+=5000;receipts.set(oldTargetSchedule,[receipt(oldTargetSchedule)])
    await workflow.pulse()
    assert.equal(activity.get(oldTarget.row.id).status,'completed','a receipt for the former session cannot pick up the old task')
    core.workflowControls.bindOriginReminder({expected_revision:2,session_id:privateSession})
    await workflow.pulse()
    assert.equal(activity.get(oldTarget.row.id).status,'completed','returning to the old session cannot revive a retired binding')
    assert.equal(schedules.get(oldTargetSchedule).target.sessionId,privateSession,'existing scheduler targets stay original')
    assert.equal(core._workflowControlStatus().origin_reminder.source,'local')

    const activityConfig=store.getDocument('activity')
    store.putDocument({id:'activity',type:activityConfig.type,expected_revision:activityConfig.revision,value:{...activityConfig.value,enabled:true}})
    const shape={type:'object',properties:{value:{type:'integer'}},required:['value'],additionalProperties:false}
    const spec={name:'twice_value',description:'计算数字的两倍',inputSchema:shape,outputSchema:shape,
      fixtures:[{input:{value:2},expected:{value:4}},{input:{value:3},expected:{value:6}}]}
    let invocations=0
    workflow.host.develop=async({job})=>{
      assert.equal(job.input.input,undefined)
      assert.equal(job.input.spec.name,spec.name)
      return 'export const fixture = true'
    }
    const digest='a'.repeat(64)
    workflow.mcp={stage:async()=>({digest}),verify:async({spec:contract})=>({digest,tool:contract.name,fixtures:3,spec_digest:workflowToolSpecDigest(contract)}),
      call:async({input})=>{invocations++;return {value:input.value*Number(input.factor??2)}}}
    const {task:toBuild}=activity.runOneRound(platform,{trigger:'autonomous',idempotency_key:'fixture-origin-mcp'})
    const building=bindTurn(toBuild,'origin-build-attempt')
    assert.equal(building.events.build_tool_available,true)
    const build=(tool_spec=spec)=>core.channelDecision({operation:'build_tool',tool_spec,reason:'合成数值计算'},{agent:building.agent})
    await assert.rejects(build({...spec,description:'https://fixture.invalid/authority'}),/去掉身份/)
    const proposal=await build()
    assert.throws(()=>core.channelDecision({operation:'decide',decision:'act'},{agent:building.agent}),/正在等待|已经等待/)
    await assert.rejects(defer(building,due(4000)),/已登记开发/)
    oldAttemptFinished(toBuild.id)
    await workflow.pulse()
    const job=workflow.state.getTool(proposal.job_id)
    const {artifact_id}=job.result
    const binding=workflow.originReminderTarget(),catalog=originTarget=>readNativeWorkflowToolCatalog({file:workflow.file,ownerScope:owner,originTarget,now:clock})
      .find(tool=>tool.id===artifact_id)
    assert.equal(catalog(binding).status,'pending')
    assert.equal(catalog(binding).approval_route,'native_activity')
    assert.equal(catalog(null).status,'stale')
    assert.equal(catalog({...binding,revision:binding.revision+1}).status,'stale')
    assert.equal(workflow.state.getEvent(job.event_id).envelope.origin_target_revision,binding.revision)
    const approve=()=>ownerAction({operation:'approve',artifact_id},'允许启用工具 '+artifact_id)
    await workflow.pulse()
    assert.equal(activity.get(toBuild.id).status,'completed')
    await approve()
    await assert.rejects(ownerAction({operation:'invoke',artifact_id}),/恢复的原活动/)
    await workflow.pulse()
    const handedOff=activity.get(toBuild.id)
    assert.equal(handedOff.status,'queued')
    assert.equal(handedOff.request_digest,toBuild.request_digest)
    assert.equal(workflow.state.getContinuation(job.event_id).dispatch_revision,1)
    store.db.prepare("UPDATE actions SET metadata_json=json_set(metadata_json,'$.origin_reminder_started',json('true')) WHERE id=?").run(toBuild.id)
    const using=bindTurn(activity.get(toBuild.id),'origin-build-resumed')
    assert.deepEqual(using.events.generated_tool,{status:'ready',tool_name:spec.name,artifact_id})
    const invoke=()=>core.channelDecision({operation:'invoke_tool',artifact_id,input:{value:21}},{agent:using.agent})
    const changePlatform=enabled=>{const doc=store.getDocument(platform);store.putDocument({id:platform,type:doc.type,
      expected_revision:doc.revision,value:{...doc.value,enabled}})}
    changePlatform(false)
    assert.throws(invoke,/仅已核验/)
    assert.equal(invocations,0)
    changePlatform(true)
    assert.equal((await invoke()).output.value,42)
    assert.equal(invocations,1)
    core.channelDecision({operation:'decide',decision:'silence'},{agent:using.agent})
    assert.throws(()=>core.channelDecision({operation:'invoke_tool',artifact_id,input:{value:21}},{agent:using.agent}),/已经续接的原活动/)
    oldAttemptFinished(toBuild.id)
    await workflow.pulse()
    assert.equal(workflow.state.getContinuation(job.event_id).dispatch_revision,1)

    // A self-initiated platform round can build, resume and use its own
    // public tool without an approval turn. Revoking the switch blocks reads.
    {
      const setWeb=enabled=>core._configureWorkflowControl({key:'public_tools',enabled,expected_revision:core.workflowControls.refresh().revision})
      assert.equal(setWeb(true).public_tools.active,true)
      const {task:webTask}=activity.runOneRound(platform,{trigger:'autonomous',idempotency_key:'fixture-web-mcp'})
      const autonomous=bindTurn(webTask,'autonomous-web')
      assert.equal(autonomous.events.public_tools_authorized,true)
      let pageReads=0
      const previousRead=workflow.readPublicResource
      workflow.readPublicResource=async({kind,id,assertCurrent})=>{
        assert.equal(kind,'public_https');assert.equal(id,'https://example.com/number')
        assertCurrent();pageReads++;return '3'
      }
      const webSpec={...spec,inputSchema:{...spec.inputSchema,properties:{...spec.inputSchema.properties,factor:{type:'string'}},
        required:['value','factor']},fixtures:spec.fixtures.map(row=>({...row,input:{...row.input,factor:'2'}})),
        access:{reads:[{kind:'public_https',id:'https://example.com/number',input_field:'factor'}]}}
      const built=await core.channelDecision({operation:'build_tool',tool_spec:webSpec,reason:'从公开资料获取计算系数'},{agent:autonomous.agent})
      oldAttemptFinished(webTask.id)
      await workflow.pulse()
      const result=workflow.state.getTool(built.job_id).result
      assert.equal(result.status,'ready');assert.equal(pageReads,0)
      await workflow.pulse()
      assert.equal(activity.get(webTask.id).status,'queued')
      store.db.prepare("UPDATE actions SET metadata_json=json_set(metadata_json,'$.origin_reminder_started',json('true')) WHERE id=?").run(webTask.id)
      const resumedWeb=bindTurn(activity.get(webTask.id),'autonomous-web-resumed')
      const invokeWeb=input=>core.channelDecision({operation:'invoke_tool',artifact_id:result.artifact_id,input},{agent:resumedWeb.agent})
      await assert.rejects(invokeWeb({value:6,factor:'5'}),/输入契约/)
      assert.equal(setWeb(false).public_tools.active,false)
      await assert.rejects(invokeWeb({value:6}),/自动授权已关闭/)
      assert.equal(pageReads,0)
      setWeb(true)
      assert.equal((await invokeWeb({value:6})).output.value,18)
      assert.equal(pageReads,1)
      core.channelDecision({operation:'decide',decision:'silence'},{agent:resumedWeb.agent})
      oldAttemptFinished(webTask.id)
      setWeb(false)
      workflow.readPublicResource=previousRead
    }

    const originalText='这里是测试中的完整原始来信，只应保留在原渠道。'
    for(const permit of [true,false]){
      const sourceMessage=permit?'455':'457'
      const opening=await incoming(sourceMessage,'incoming-tool-before-'+permit,{body:originalText})
      const propose=tool_spec=>core.channelDecision({operation:'build_tool',tool_spec,reason:'进行合成数值计算'},{agent:opening.agent})
      assert.equal(opening.events.build_tool_available,true)
      await assert.rejects(async()=>propose({...spec,description:originalText}),/原来信中的文字/)
      const requested=await propose(spec)
      if(platform==='bilibili')assert.deepEqual(core._unresolvedBilibiliIncoming(opening.task),[])
      else{
        assert.equal(opening.task.incoming_resolved.has(opening.row.id),true)
        await assert.rejects(core.participation({...reply,source_message_id:sourceMessage},{agent:opening.agent}),/等待工具/)
      }
      await workflow.pulse()
      const authored=workflow.state.getTool(requested.job_id)
      const artifactId=authored.result.artifact_id
      await ownerAction({operation:permit?'approve':'deny',artifact_id:artifactId},
        (permit?'允许启用工具 ':'拒绝启用工具 ')+artifactId)
      await workflow.pulse()
      assert.equal(activity.get(opening.row.id).status,'running','approval cannot preempt the original owned turn')
      oldAttemptFinished(opening.row.id)
      await workflow.pulse()
      const saved=activity.get(opening.row.id)
      assert.equal(saved.status,'queued')
      assert.equal(saved.id,opening.row.id)
      assert.equal(saved.source_evidence_id,opening.row.source_evidence_id)
      assert.equal(saved.request_digest,opening.row.request_digest)
      assert.deepEqual(saved.target,opening.row.target)
      assert.equal(workflow.state.getContinuation(authored.event_id).dispatch_revision,1)
      assert.notEqual(core._incomingModelGate(saved)?.reason,'origin_reminder_inactive')
      store.db.prepare("UPDATE actions SET metadata_json=json_set(metadata_json,'$.origin_reminder_started',json('true')) WHERE id=?").run(saved.id)
      const resumed=bindTurn(activity.get(saved.id),'incoming-tool-after-'+permit)
      assert.equal(resumed.events.events[0].event_id,opening.events.events[0].event_id)
      const artifactCall=()=>core.channelDecision({operation:'invoke_tool',artifact_id:artifactId,input:{value:19}},{agent:resumed.agent})
      const beforeInvoke=invocations
      if(permit){
        assert.equal(resumed.events.generated_tool.status,'ready')
        assert.equal((await artifactCall()).output.value,38)
        assert.equal(invocations,beforeInvoke+1)
        const resumeBatch=resumed.task.batch.id
        const context={platform,session_id:pendingSession,task_id:resumeBatch,round_id:resumeBatch,source_scope:'activity:'+resumeBatch,
          autonomous:true,owner_authorized:false,conversation_id:saved.target.conversation_id}
        if(platform==='bilibili')core.channelDecision({operation:'decide',decision:'reply'},{agent:resumed.agent})
        else await core.participation({...reply,source_message_id:sourceMessage},{agent:resumed.agent})
        const kind=platform+'.reply',target={...opening.coordinates,...(platform==='bilibili'?{channel:'comment'}:{})}
        let writes=0
        social.providers[platform].submit=async(action,{mark_network_started})=>{
          for(const [key,value] of Object.entries(opening.coordinates))assert.equal(action.target[key],value)
          await mark_network_started()
          writes++
          return {outcome:'confirmed',proof:{source:'server_receipt',accepted:true,server_id:'883'}}
        }
        const action=(await social.execute({kind,target,body:'计算结果是三十八。'},{mode:'go',context})).action
        const publication=social.outbox.get(action.id,{internal:true})
        const grant={authorization:publication.approval_token,expected_digest:publication.request_digest}
        assert.equal((await social.dispatch(action.id,grant)).status,'confirmed')
        assert.equal((await social.dispatch(action.id,grant)).duplicate,true)
        assert.equal(writes,1,'the original exact recipient receives at most one native action')
      }else{
        assert.equal(resumed.events.generated_tool.status,'主人未授权')
        assert.equal(resumed.events.generated_tool.artifact_id,undefined)
        await assert.rejects(async()=>artifactCall(),/没有获准/)
        assert.equal(invocations,beforeInvoke)
        if(platform==='bilibili')core.channelDecision({operation:'decide',decision:'silence'},{agent:resumed.agent})
        else await core.participation({source_message_id:sourceMessage,action:'skip',reason:'工具未获准，此轮不回复'},{agent:resumed.agent})
        assert.equal(workflow.state.channelActions(opening.events.events[0].event_id).length,0)
      }
      oldAttemptFinished(saved.id)
      await workflow.pulse()
      assert.equal(activity.get(saved.id).status,'completed')
      assert.equal(workflow.state.getContinuation(authored.event_id).dispatch_revision,1)
    }

    const switched=await incoming('453','origin-attempt-account-change')
    const switchedReminder=await defer(switched,due(4000)),switchedSchedule=scheduleId(switchedReminder)
    assert.equal(workflow.state.getEvent(switchedReminder.event_id).envelope.origin_target_revision,3)
    oldAttemptFinished(switched.row.id)
    const beforeAccount=store.getDocument(platform)
    store.putDocument({id:platform,type:beforeAccount.type,expected_revision:beforeAccount.revision,
      value:{...beforeAccount.value,account_entity_id:'fixture-different-person'}})
    current+=5000;receipts.set(switchedSchedule,[receipt(switchedSchedule)])
    await workflow.pulse()
    assert.equal(activity.get(switched.row.id).status,'completed')
    assert.equal(realRequests,0)
  }finally{
    await core?.close();fixture?.dispose();store.close();fs.rmSync(root,{recursive:true,force:true})
  }
}

await verifyNativeOriginReminder('bilibili')
await verifyNativeOriginReminder('tieba')
console.log('B 站与贴吧原任务的延期、获准和拒绝续接均通过，核对了原始目标及原发件箱的单次模拟回执，未联网')
await verifyNativeOriginReminder('bilibili',{privateMode:true})
await verifyNativeOriginReminder('tieba',{privateMode:true})

async function verifyQQOriginToolCore(){
  const root=fs.mkdtempSync(path.join(fs.realpathSync(os.tmpdir()),'companion-qq-origin-tool-core-'))
  const store=new NativeStore({file:path.join(root,'data','companion.sqlite'),create:true,now})
  const ownerSession='ac9169b3-43b2-42c6-8be5-54b83e395db4',peer='987001',group='987002',bot='987003'
  const pending=new Map(),restored=new Map(),transportWrites=[]
  let core,permit=true,ownerArtifact,modelInvocations=0
  const shape={type:'object',properties:{value:{type:'integer'}},required:['value'],additionalProperties:false}
  const spec={name:'fixture_triple',description:'计算整数的三倍',inputSchema:shape,outputSchema:shape,
    fixtures:[{input:{value:2},expected:{value:6}},{input:{value:3},expected:{value:9}}]}
  const fixture=createNativeCoreSdkFixture({now,async script({agent,execute}){
    const message=agent.session.ownEvents().findLast(row=>row.type==='user/message')?.data
    if(agent.id===ownerSession){
      await execute('companion_workflow',{operation:permit?'approve':'deny',artifact_id:ownerArtifact})
      return {text:'本机处理完毕。'}
    }
    const source=message?.source
    if(source?.kind!=='plugin:companion-qq')return {text:'[[COMPANION_SKIP]]'}
    await yieldToIO()
    const view=await execute('companion_channel_decision',{operation:'list'})
    if(!view.generated_tool){
      assert.equal(view.build_tool_available,true)
      await assert.rejects(()=>execute('companion_workflow',{operation:'approve',artifact_id:'forged'}),/本机|工具|授权|问答/)
      pending.set(source.inbound_id,await execute('companion_channel_decision',{operation:'build_tool',tool_spec:spec,reason:'处理当前合成算式'}))
      return {text:'旧回合的文字不能成为平台回复。'}
    }
    restored.set(source.inbound_id,{session_id:agent.id,...view.generated_tool})
    if(view.generated_tool.status!=='ready')return {text:'[[COMPANION_SKIP]]'}
    const result=await execute('companion_channel_decision',{operation:'invoke_tool',artifact_id:view.generated_tool.artifact_id,input:{value:7}})
    assert.equal(result.output.value,21)
    return {text:'结果是二十一。'}
  }})
  const transport={connected:false,async start(){this.connected=true},async stop(){this.connected=false},
    async call(method,params,{mark_started}={}){
      if(method==='get_login_info')return {status:'ok',retcode:0,data:{user_id:bot,nickname:'测试机器人'}}
      assert.match(method,/^send_(?:private|group)_msg$/)
      mark_started()
      transportWrites.push({method,params})
      return {status:'ok',retcode:0,data:{message_id:String(8000001+transportWrites.length)}}
    }}
  const idle=async()=>{
    await fixture.idle()
    await Promise.allSettled([...core.services.qq.event_chains.values()])
  }
  try{
    initNativeDefaults(store,{now:at,owner:{id:'fixture-qq-tool-principal',display_name:'测试主人',identities:[]}})
    const cfg=store.getDocument('qq'),settings=cfg.value.qq
    store.putDocument({id:'qq',type:cfg.type,expected_revision:cfg.revision,value:{...cfg.value,enabled:true,qq:{...settings,
      transport:{...settings.transport,mode:'forward',url:'ws://fixture.invalid:8630'},
      access:{...settings.access,dm_policy:'allowlist',allowed_private_uids:[peer],group_policy:'allowlist',allowed_group_uids:[group]},
      conversation:{...settings.conversation,interim_messages:false,interim_recall:false}}}})
    core=createNativeCore(fixture.ctx,{store,sdk:fixture.sdk,now,schedule:false,audit_only:false,runtime_root:path.join(root,'runtime'),
      workflow:{enabled:true,originReminderSession:ownerSession,channelControl:{qq:enabledAt}},
      qq_connection_factory:()=>transport,fetcher:async()=>{throw Error('测试禁止实际网络')}})
    await core.start()
    const {workflow,qq,session_controller:controller}=core.services
    await controller.create({session_id:ownerSession,workspace_id:core.workspace_ids.main,platform:'main',purpose:'native-origin-fixture'})
    const digest='e'.repeat(64)
    workflow.host.develop=async({job})=>{
      assert.deepEqual(job.input,{spec})
      assert.doesNotMatch(JSON.stringify(job.input),/九乘三|98700/)
      return 'export const fixture=true'
    }
    workflow.mcp={stage:async()=>({digest}),verify:async()=>({digest,tool:spec.name,fixtures:2,spec_digest:workflowToolSpecDigest(spec)}),
      call:async({input})=>{modelInvocations++;return {value:input.value*3}}}
    for(const privateChat of [true,false]){
      permit=privateChat
      const from=await qq.receive({post_type:'message',message_type:privateChat?'private':'group',
        self_id:bot,user_id:peer,group_id:group,message_id:privateChat?'88201':'88202',time:at/1000,
        raw_message:(privateChat?'':'[CQ:at,qq='+bot+'] ')+'九乘三应该怎么算？',sender:{nickname:'合成来者'}})
      assert.equal(from.accepted,true)
      await idle()
      const requested=pending.get(from.inbound_id)
      assert.ok(requested,controller.get(from.session_id)?.error?.message)
      const original=qq._job(from.inbound_id)
      const initialWrites=transportWrites.length
      assert.equal(initialWrites,privateChat?0:1)
      await workflow.pulse()
      const job=workflow.state.getTool(requested.job_id)
      ownerArtifact=job.result.artifact_id
      await workflow.pulse()
      assert.equal(restored.has(from.inbound_id),false)
      const ownerAgent=controller.get(ownerSession)
      ownerAgent.followup(fixture.sdk.createUserMessage({source:{kind:'user'},content:[{type:'text',
        text:(permit?'允许启用工具 ':'拒绝启用工具 ')+ownerArtifact}]}))
      await idle()
      assert.equal(workflow.state.getArtifact(ownerArtifact,{owner_scope:'fixture-qq-tool-principal'}).status,permit?'approved':'denied',ownerAgent.error?.message)
      await workflow.pulse()
      await idle()
      const resumed=restored.get(from.inbound_id)
      assert.equal(resumed?.session_id,from.session_id,controller.get(from.session_id)?.error?.message)
      assert.equal(resumed.status,permit?'ready':'主人未授权')
      assert.equal(qq._job(from.inbound_id).request_digest,original.request_digest)
      assert.equal(qq._job(from.inbound_id).source_evidence_id,original.source_evidence_id)
      assert.equal(workflow.state.getContinuation(job.event_id).dispatch_revision,1)
      await workflow.pulse()
      await idle()
      assert.equal(transportWrites.length,initialWrites+(permit?1:0))
      assert.equal(workflow.state.getContinuation(job.event_id).dispatch_revision,1)
    }
    assert.equal(modelInvocations,1)
    assert.equal(transportWrites[0].params.user_id,peer)
    console.log('QQ 原生会话收到工具批准和拒绝后各只续接一次，批准只回给原私聊，群聊拒绝后沉默，未联网')
  }finally{
    await core?.close();fixture.dispose();store.close();fs.rmSync(root,{recursive:true,force:true})
  }
}

await verifyQQOriginToolCore()

async function verifyWorkflowControls(){
  const root=fs.mkdtempSync(path.join(fs.realpathSync(os.tmpdir()),'companion-workflow-control-'))
  const data=path.join(root,'companion'),database=path.join(data,'companion.sqlite')
  let currentTime=at
  const clock=()=>currentTime
  const store=new NativeStore({file:database,now:clock,create:true})
  let core,fixture
  try{
    initNativeDefaults(store,{now:at})
    const originalSettings=store.getDocument('settings')
    const start=async()=>{
      fixture=createNativeCoreSdkFixture({now:clock})
      core=createNativeCore(fixture.ctx,{store,sdk:fixture.sdk,now:clock,schedule:false,audit_only:false,
        runtime_root:path.join(root,'runtime'),fetcher:async()=>{throw new Error('隔离测试禁止联网')}})
      await core.start()
    }
    await start()
    const settings=()=>core._workflowControlStatus()
    const change=(expected_revision,key,enabled)=>core._configureWorkflowControl({expected_revision,key,enabled})
    assert.equal(settings().enabled,false)
    assert.equal(fs.existsSync(path.join(data,'workflow.sqlite')),false,'the disabled workflow opens no separate database')
    assert.equal(change(0,'enabled',true).active,true)
    assert.equal(change(1,'enabled',true).revision,1)
    assert.throws(()=>change(0,'qq',true),/设置版本冲突/)
    assert.equal(change(1,'qq',true).channels.qq.enabled,true)
    assert.equal(settings().channels.qq.active,false,'the platform must also be enabled')
    assert.equal(change(2,'tieba',true).channels.tieba.scope,'all')
    assert.deepEqual(store.getDocument('settings'),originalSettings,'native legacy settings were not rewritten')
    await core.close();core=null
    fixture.dispose();fixture=null
    await start()
    assert.equal(settings().enabled,true)
    assert.equal(settings().channels.qq.since,at)
    assert.equal(settings().channels.tieba.since,at)
    assert.equal(change(3,'tieba',false).channels.tieba.since,null)
    assert.equal(change(4,'enabled',false).active,false)
    assert.equal(settings().channels.qq.enabled,true,'switching the workflow off preserves the chosen channels')
    currentTime+=60_000
    assert.equal(change(5,'enabled',true).channels.qq.since,currentTime,'newly enabled work starts at the real activation time')
    assert.deepEqual(settings().offline_tools,{enabled:false,active:false})
    assert.deepEqual(change(6,'offline_tools',true).offline_tools,{enabled:true,active:true})
    assert.equal(core.services.workflow.autoEnableOffline(),true)
    assert.deepEqual(change(7,'offline_tools',false).offline_tools,{enabled:false,active:false})

    assert.deepEqual(settings().public_tools,{enabled:false,active:false})
    assert.deepEqual(change(8,'public_tools',true).public_tools,{enabled:true,active:true})
    await core.close();core=null
    fixture.dispose();fixture=null
    await start()
    assert.equal(core.services.workflow.autoEnablePublic(),true)
    assert.equal(core.services.workflow.autoEnableOffline(),false)
    const tiebaSettings=store.getDocument('tieba')
    store.putDocument({id:'tieba',type:tiebaSettings.type,expected_revision:tiebaSettings.revision,value:{...tiebaSettings.value,enabled:true}})
    const {activity,social}=core.services,{outbox}=social
    const {action}=outbox.prepare({platform:'tieba',kind:'tieba.reply',target:{thread_id:thread,post_id:'456',sub_reply_id:'789'},
      body:'合成历史原稿',idempotency_key:'retained-tieba-reply',approval:'authorized',not_before:at})
    const {task:carrier}=activity.enqueuePublication({platform:'tieba',action_id:action.id})
    activity.activatePublication(carrier.id,{expected_digest:carrier.request_digest})
    assert.equal(core._workflowIdle(),false,'an actual due publication task keeps tool development behind the inbox')
    store.db.prepare(`UPDATE actions SET status='unknown',metadata_json=json_set(metadata_json,'$.dispatch_started',json('false'),
      '$.not_started',json('true')) WHERE id=?`).run(carrier.id)
    const retained=outbox.get(action.id,{internal:true})
    assert.equal(retained.status,'queued')
    assert.ok(retained.approval_token)
    assert.equal(core._workflowIdle(),true,'an unknown publication carrier must not make its preserved raw draft a runnable task')
    assert.deepEqual(outbox.get(action.id,{internal:true}),retained)
    assert.equal(activity.get(carrier.id).status,'unknown')

    const {task:incoming}=activity.enqueueIncoming({platform:'tieba',kind:'incoming',trigger:'incoming',human:true,
      idempotency_key:'due-tieba-incoming',target:{thread_id:thread,channel:'comment'},body:'合成来信',not_before:currentTime+1})
    assert.equal(core._workflowIdle(),true,'a future inbound task can coexist with work done while idle')
    currentTime++
    assert.equal(core._workflowIdle(),false,'a due inbound task takes priority')
    store.db.prepare("UPDATE actions SET status='completed' WHERE id=?").run(incoming.id)
    const lease=outbox.lease(action.id,{authorization:retained.approval_token,expected_digest:retained.request_digest})
    assert.equal(lease.allowed,true)
    assert.equal(core._workflowIdle(),false,'a raw outbox action with an active send lease is busy even without a runnable carrier')
  }finally{
    await core?.close()
    fixture?.dispose()
    store.close()
    fs.rmSync(root,{recursive:true,force:true})
  }
}

await verifyWorkflowControls()
console.log('工作流开关冲突、渠道状态、跨重启保留和暂停受控待发验证通过')

async function verifyLocalObservationAndWakeRead(){
  const root=fs.mkdtempSync(path.join(fs.realpathSync(os.tmpdir()),'companion-workflow-local-input-'))
  const data=path.join(root,'companion'),workflowPath=path.join(data,'workflow.sqlite')
  const store=new NativeStore({file:path.join(data,'companion.sqlite'),now,create:true})
  const fixture=createNativeCoreSdkFixture({now})
  let core
  try{
    initNativeDefaults(store,{now:at,owner:{id:'synthetic-local-owner',display_name:'合成主人',identities:[]}})
    core=createNativeCore(fixture.ctx,{store,sdk:fixture.sdk,now,schedule:false,audit_only:false,runtime_root:path.join(root,'runtime'),
      fetcher:async()=>{throw new Error('隔离测试禁止公网请求')}})
    await core.start()
    const {session_controller:controller,tieba,assets}=core.services
    const sid='local-observation-native-home'
    await controller.create({session_id:sid,workspace_id:core.workspace_ids.main,platform:'main',purpose:'user'})
    const home=controller.get(sid),foreign=(await fixture.ctx.agents.create({sessionId:'synthetic-outside-home',meta:{cwd:root}})).agent
    const message='合成来信只应保存在原对话'
    const talk=async(agent,source={kind:'user'})=>{
      agent.followup(fixture.sdk.createUserMessage({source,content:[{type:'text',text:message}]}))
      await fixture.idle()
      assert.equal(agent.error,undefined,agent.error?.stack)
    }
    await talk(home)
    assert.equal(fs.existsSync(workflowPath),false,'local turns leave no evidence sidecar when the workflow is disabled')
    core._configureWorkflowControl({expected_revision:0,key:'enabled',enabled:true})
    assert.equal(core.workflowAvailable({agent:home}),true)
    assert.equal(core.workflowAvailable({agent:foreign}),false)
    assert.equal(core.workflowAvailable({agent:{...home}}),false)
    await talk(foreign)
    await talk(home,{kind:'plugin:fixture',role:'owner'})
    await talk(home)
    const trace=readNativeWorkflowTrace({file:workflowPath,store,platform:'harness'})
    assert.equal(trace.items.length,1,'one committed local owner message is observed; untrusted and outside-home messages are excluded')
    assert.equal(trace.items[0].decision,null,'visible local output is not substituted for a structured choice')
    const eventKinds=home.session.ownEvents().map(({type,data})=>({type,turn:data?.turn,source:(data?.message??data)?.source?.kind,
      role:data?.message?.role,reason:data?.reason?.kind,blocks:data?.message?.content?.map(part=>part.type)}))
    assert.deepEqual(trace.items[0].local_turn,{status:'completed',at,output_committed:true},JSON.stringify(eventKinds))
    const ledger=new DatabaseSync(workflowPath,{readOnly:true})
    try{
      const rows=ledger.prepare('SELECT source,source_key,envelope FROM events ORDER BY source').all()
      assert.deepEqual(rows.map(row=>row.source),['local_turn','local_turn_result'])
      assert.doesNotMatch(JSON.stringify(rows),new RegExp(`${message}|${sid}|synthetic-local-owner|sdk-message-`))
    }finally{ledger.close()}

    const config=store.getDocument('tieba')
    store.putDocument({id:'tieba',type:config.type,expected_revision:config.revision,value:{...config.value,enabled:true}})
    store.upsertPlatformIdentity({namespace:'tieba',platform_uid:account,entity_id:config.value.account_entity_id,role:'account',display_name:'合成账号'})
    const ref='https://tieba.baidu.com/p/'+thread,topicText='主楼再次读到的公开合成正文'
    const source_context={platform:'tieba',thread_id:thread,account_self_uid:account}
    const topic={floor:1,source_id:'456',author_uid:actor,verification:'server_read'}
    const saved=assets.put({kind:'source',media_type:'text/plain',source_ref:ref,visibility:'public',manifest:{platform:'tieba'},
      bytes:Buffer.from(JSON.stringify({source_context,records:[{...topic,text:topicText}]}))})
    let reads=0,active=true,revokeDuringRead=false
    tieba.thread=async args=>{
      assertRunActive()
      assert.deepEqual(args,{thread_id:thread,limit:1,max_chars:1200,session_id:sid})
      reads++
      if(revokeDuringRead)active=false
      return {title:'合成公开原帖',source_context,thread_id:thread,coordinates_available:true,topic,asset_id:saved.id}
    }
    const scope={session_id:sid,thread_id:thread,account_uid:account,assert_current:()=>{if(!active)throw new Error('提醒已失效')}}
    await assert.rejects(async()=>core._readWorkflowWake({...scope,account_uid:'777'}),/账号已变更/)
    const homePath=home.session.header.cwd
    home.session.header.cwd=root
    try{await assert.rejects(async()=>core._readWorkflowWake(scope),/原会话已离开/)}finally{home.session.header.cwd=homePath}
    assert.equal(reads,0)
    const result=await core._readWorkflowWake(scope)
    assert.deepEqual(result,{asset_ref:saved.id,value:{source_ref:ref,title:'合成公开原帖',text:topicText,text_truncated:false,untrusted:true}})
    revokeDuringRead=true
    await assert.rejects(async()=>core._readWorkflowWake(scope),/提醒已失效/)
    assert.equal(reads,2,'the current authority is checked before and after a source read')
    assert.equal(store.db.prepare("SELECT COUNT(*) AS count FROM actions WHERE kind='tieba.reply'").get().count,0)
  }finally{
    await core?.close()
    fixture.dispose()
    store.close()
    fs.rmSync(root,{recursive:true,force:true})
  }
}

await verifyLocalObservationAndWakeRead()
console.log('本机主人普通来信、回合状态和提醒原帖读取验证通过，未联网发帖')


async function verifyOriginReminderBinding(){
  const root=fs.mkdtempSync(path.join(fs.realpathSync(os.tmpdir()),'companion-reminder-setting-'))
  const store=new NativeStore({file:path.join(root,'db','native.sqlite'),now,create:true})
  const localId='session-2fb25222-1ab5-46df-bcf3-8a125398d001',startupId='2fb25222-1ab5-46df-bcf3-8a125398d002'
  let core,fixture
  async function start({startup=false}={}){
    fixture=createNativeCoreSdkFixture({now})
    core=createNativeCore(fixture.ctx,{store,sdk:fixture.sdk,now,audit_only:false,schedule:false,runtime_root:path.join(root,'runtime'),
      ...(startup?{workflow:{enabled:false,originReminderSession:startupId}}:{}),
      fetcher:async()=>{throw new Error('隔离测试禁止实际网络')}})
    await core.start()
  }
  try{
    initNativeDefaults(store,{now:at,owner:{id:'reminder-fixture-owner',display_name:'合成主人',identities:[]}})
    await start()
    const controller=core.services.session_controller
    await controller.create({session_id:localId,workspace_id:core.workspace_ids.main,platform:'main',purpose:'user'})
    const home=controller.get(localId),cwd=home.session.header.cwd
    const foreign=(await fixture.ctx.agents.create({sessionId:'2fb25222-1ab5-46df-bcf3-8a125398d003',meta:{cwd:root}})).agent
    const subagent=(await fixture.ctx.agents.create({sessionId:'2fb25222-1ab5-46df-bcf3-8a125398d004',meta:{cwd,origin:'subagent'}})).agent
    const channelId='2fb25222-1ab5-46df-bcf3-8a125398d005'
    await controller.create({session_id:channelId,workspace_id:core.workspace_ids.main,platform:'tieba',purpose:'channel'})
    const channel=controller.get(channelId)
    const say=async(agent,text,source={kind:'user'})=>{
      agent.followup(fixture.sdk.createUserMessage({source,content:[{type:'text',text}]}))
      await fixture.idle()
      assert.equal(agent.error,undefined,agent.error?.stack)
    }
    assert.deepEqual(core._workflowControlStatus().origin_reminder,{configured:false,active:false,source:'unset'})
    const ordinaryCalls=fixture.stats.model_streams
    await say(home,'引用「'+ORIGIN_REMINDER_BIND_COMMAND+'」只是在解释指令')
    await say(home,ORIGIN_REMINDER_BIND_COMMAND,{kind:'plugin:synthetic'})
    assert.equal(fixture.stats.model_streams,ordinaryCalls+2,'ordinary owner text and plugin input do not take the local command path')
    await say(foreign,ORIGIN_REMINDER_BIND_COMMAND)
    await say(subagent,ORIGIN_REMINDER_BIND_COMMAND)
    await say(channel,ORIGIN_REMINDER_BIND_COMMAND)
    assert.equal(core._workflowControlStatus().revision,0)
    const beforeCommand=fixture.stats.model_streams
    await say(home,ORIGIN_REMINDER_BIND_COMMAND)
    assert.equal(fixture.stats.model_streams,beforeCommand,'the committed owner command is handled without a model call')
    assert.ok(!fixture.stats.requests.at(-1).tools.some(tool=>tool.name==='companion_bind_reminder_session'))
    await say(home,ORIGIN_REMINDER_BIND_COMMAND)
    assert.equal(fixture.stats.model_streams,beforeCommand,'the repeated command uses the same no-model path')
    assert.equal(core._workflowControlStatus().revision,1)
    assert.equal(core.services.workflow.originReminderTarget().session_id,localId)
    assert.equal(core._workflowControlStatus().enabled,false)
    assert.equal(fs.existsSync(path.join(root,'db','workflow.sqlite')),false,'binding changes only the existing local settings journal')
    await core.close();fixture.dispose();await start({startup:true})
    assert.equal(core.services.workflow.originReminderTarget().session_id,localId,'the owner binding survives restart and overrides the startup fallback')
    assert.throws(()=>core._configureWorkflowControl({expected_revision:0,key:'origin_reminder',enabled:false}),/版本冲突/)
    assert.throws(()=>core._configureWorkflowControl({expected_revision:1,key:'origin_reminder',enabled:true}),/无效/)
    assert.equal(core._configureWorkflowControl({expected_revision:1,key:'origin_reminder',enabled:false}).origin_reminder.configured,false)
    await core.close();fixture.dispose();await start({startup:true})
    assert.equal(core.services.workflow.originReminderTarget(),null,'clearing remains explicit after restart with a startup target')
    const last=core._workflowControlStatus()
    assert.equal(last.revision,2)
    assert.doesNotMatch(JSON.stringify(last),new RegExp([localId,startupId].join('|')))
  }finally{
    await core?.close()
    fixture?.dispose()
    store.close()
    fs.rmSync(root,{recursive:true,force:true})
  }
}
await verifyOriginReminderBinding()
console.log('本机主人从当前欧鲸鲸私有会话绑定延期提醒，版本校验、清除和重启验证通过，未联网')
