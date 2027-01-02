import assert from 'node:assert/strict'
import {tiebaFirstRequestLimit} from '../native/tieba-rate-limit.mjs'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { spawn } from 'node:child_process'
import { NativeStore,NATIVE_TABLES } from '../native/store.mjs'
import { NativeActivity } from '../native/activity.mjs'
import { NativeOutbox } from '../native/outbox.mjs'
import { NativeMemory } from '../native/memory.mjs'

const root=fs.mkdtempSync(path.join(fs.realpathSync(os.tmpdir()),'companion-native-activity-'))
const originalFetch=globalThis.fetch,previousHome=process.env.DSH_HOME,previousData=process.env.DSH_COMPANION_HOME
process.env.DSH_HOME=path.join(root,'absent-harness');process.env.DSH_COMPANION_HOME=path.join(root,'absent-json')
let network=0,clock=Date.parse('2026-10-28T04:30:00Z'),modelCalls=0,publicationCalls=0
globalThis.fetch=async()=>{network++;throw new Error('activity fixture forbids real network/model/publication')}
const stores=[],captures=[]
const basePolicy={enabled:true,holidays:[],budget:{daily_wake_limit:18,daily_token_limit:300000,reserve_tokens:100,human_reserve_tokens:30,max_task_tokens:1000,max_steps:4,urgent_human_allowed:true},
  batching:{batch_ms:0,human_batch_ms:0,max_batch:5,max_concurrent:1,lease_ms:1000,task_timeout_ms:200,min_valley_remaining_ms:1000},
  idle:{enabled:false,min_idle_ms:0,explore_every_ms:100,chat_every_ms:200,explore_platforms:['bilibili','tieba'],qq_targets:['owner','group']},
  qq:{owner_conversation:'private:owner',group_conversations:['group:one','group:two'],quiet_start_hour:1,quiet_end_hour:8},model:{reasoning_effort:'low',max_output_tokens:100,peak_max_output_tokens:50}}
const sleep=ms=>new Promise(resolve=>setTimeout(resolve,ms))
const fakeRunner=async(batch,{mark_started,record_usage})=>{modelCalls++;captures.push(batch);mark_started();record_usage({total_tokens:11});return {status:'completed'}}
function fixture(name,{policy,runner=fakeRunner,publication_runner,channel_available}={}){
  const store=new NativeStore({file:path.join(root,name,'native.sqlite'),create:true,now:()=>clock});stores.push(store)
  store.putDocument({id:'activity',type:'activity',value:policy??structuredClone(basePolicy)})
  return {store,activity:new NativeActivity({store,now:()=>clock,runner,publication_runner,channel_available})}
}
function quota(store,{tokens=0,wakes=0}={}){const day='2026-10-28';for(const[metric,used]of Object.entries({tokens,wakes}))store.putDocument({id:'quota:system:activity:'+metric+':'+day,type:'quota',value:{platform:'system',category:'activity',metric,day,used,reserved:0}})}
function childTick(file){const code=`import {NativeStore} from ${JSON.stringify(new URL('../native/store.mjs',import.meta.url).href)};import {NativeActivity} from ${JSON.stringify(new URL('../native/activity.mjs',import.meta.url).href)};const store=new NativeStore({file:${JSON.stringify(file)},now:()=>${clock}});const activity=new NativeActivity({store,now:()=>${clock},runner:async(batch,c)=>{c.mark_started();await new Promise(r=>setTimeout(r,50));c.record_usage({total_tokens:5});return{status:'completed'}}});const result=await activity.tick({idle:false});process.stdout.write(JSON.stringify(result));store.close();`
  return new Promise((resolve,reject)=>{const child=spawn(process.execPath,['--input-type=module','-e',code],{stdio:['ignore','pipe','pipe']});let output='',errors='';child.stdout.on('data',data=>output+=data);child.stderr.on('data',data=>errors+=data);child.on('error',reject);child.on('close',exit=>{if(exit!==0)reject(new Error(errors));else{try{resolve(JSON.parse(output))}catch(error){reject(error)}}})})
}
try{
  assert.throws(()=>new NativeActivity(),/NativeStore/)
  {
    let model={provider:'workbuddy-cn',model:'hy4.1-flash'},calls=0
    const error={code:'WORKBUDDY_MODEL_RATE_LIMIT',message:'429: 2026-10-28 13:14:52 UTC+8'}
    const events=[
      {type:'turn/start',data:{turn:1}},
      {type:'user/message',data:{source:{kind:'plugin:companion-autonomy',activity_task_id:'batch'}}},
      {type:'request/context',data:model},
      {type:'assistant/attempt',data:{step:1,stream:[{chunk:{type:'usage',usage:{totalTokens:0}}},{chunk:{type:'finish',reason:{kind:'error',failure:error}}}]}},
      {type:'turn/end',data:{turn:1,reason:{kind:'error',error}}}
    ]
    const limit=tiebaFirstRequestLimit(events,'batch',clock)
    assert.equal(limit.until,Date.parse('2026-10-28T05:14:53Z'))
    assert.equal(tiebaFirstRequestLimit(events,'other',clock),null)
    const reused=events.with(2,{type:'request/header',data:{header:{config:model}}})
    assert.deepEqual(tiebaFirstRequestLimit(reused,'batch',clock),limit)
    const notice='近 7 天免费额度已用完，预计1月1日 15:53 恢复。开通订阅畅享更多额度。[开通豆包订阅](https://www.doubao.com/member/subscription?example)'
    const doubao=[...events.slice(0,2),{type:'request/context',data:{provider:'doubao-work',model:'auto'}},
      {type:'assistant/message',data:{step:1,message:{content:[{type:'text',text:notice}]}}},{type:'turn/end',data:{turn:1,reason:{kind:'completed'}}}]
    assert.equal(tiebaFirstRequestLimit(doubao,'batch',Date.parse('2026-12-27T02:00Z')).until,Date.parse('2027-01-01T07:54Z'))
    assert.equal(tiebaFirstRequestLimit([...doubao.slice(0,-1),{type:'tool/call'},doubao.at(-1)],'batch',clock),null)
    for(const type of ['assistant/message','tool/call','tool/result'])
      assert.equal(tiebaFirstRequestLimit([...events.slice(0,-1),{type},events.at(-1)],'batch',clock),null)
    const test=fixture('limited',{runner:async(batch,controls)=>{
      calls++;controls.mark_started();controls.record_usage({total_tokens:0})
      return calls===1?{status:'unknown',reason:'429',rate_limit:limit}:{status:'completed'}
    }})
    test.activity.dsh_model=()=>model
    const target={channel:'comment',bar:'测试',thread_id:'123',post_id:'456',actor_uid:'1234',source_message_id:'456',conversation_id:'thread:123:456'}
    const source=new NativeMemory(test.store).recordEvidence({platform:'tieba',conversation_id:target.conversation_id,actor_uid:'1234',direction:'in',kind:'message',text:'测试',visibility:'public',source_type:'user',source:{kind:'user'},source_message_id:'reply:456',source_at:clock})
    const task=test.activity.enqueueIncoming({kind:'incoming',platform:'tieba',trigger:'incoming',human:true,source_evidence_id:source.id,target,body:'测试',idempotency_key:'limited'}).task
    assert.equal((await test.activity.tick()).status,'queued')
    assert.equal(test.activity.get(task.id).metadata.model_started,false)
    assert.equal((await test.activity.tick()).next_eligible_at,limit.until)
    assert.equal(calls,1)
    model={provider:'doubao-work',model:'auto'}
    assert.equal((await test.activity.tick()).status,'completed')
    assert.equal(test.activity.get(task.id).metadata.attempts,2)
    assert.equal(calls,2)
  }
  const main=fixture('main'),{activity,store}=main
  assert.throws(()=>new NativeActivity({store,state_file:'/old.json'}),/未知字段/)
  const manual=activity.runOneRound('bilibili',{trigger:'manual'}),autonomous=activity.runOneRound('bilibili',{trigger:'autonomous'})
  assert.equal(manual.task.id,autonomous.task.id);assert.equal(autonomous.duplicate,true)
  assert.deepEqual(manual.task.target,{autonomous:true})
  assert.equal((await activity.tick()).status,'completed')
  const next=activity.runOneRound('bilibili',{trigger:'autonomous'})
  assert.notEqual(next.task.id,manual.task.id)
  assert.equal((await activity.tick()).status,'completed')
  assert.equal(captures[0].kind,captures[1].kind);assert.deepEqual(captures[0].tasks[0].target,captures[1].tasks[0].target)
  assert.deepEqual(captures[0].model,captures[1].model);assert.equal(activity.status().budget.wakes,2);assert.equal(activity.status().budget.total_tokens,22)
  assert.throws(()=>activity.runOneRound('qq'),/探索平台/)
  assert.throws(()=>activity.enqueue({platform:'tieba',kind:'incoming',target:{items:[{object_id:90071992547409930000}]}}),/JSON|精确|安全整数|标识/)

  const enabledChannels=new Set(['tieba'])
  const managed=fixture('managed-channels',{channel_available:platform=>enabledChannels.has(platform)}).activity
  const parked=managed.runOneRound('tieba').task
  enabledChannels.delete('tieba')
  assert.throws(()=>managed.runOneRound('tieba'),/模块管理/)
  assert.equal((await managed.tick({idle:false,platform:'tieba'})).reason,'module_paused')
  assert.deepEqual(managed.get(parked.id),parked,'disabled modules leave queued work intact')
  const maintenance=managed.enqueue({platform:'qq',kind:'maintenance',trigger:'manual',target:{maintenance_kind:'mood',evidence_ids:[]},human:false,heavy:false}).task
  assert.deepEqual((await managed.tick({idle:false,platform:'qq'})).task_ids,[maintenance.id],'shared maintenance does not require a QQ module')
  enabledChannels.add('tieba')
  assert.deepEqual((await managed.tick({idle:false,platform:'tieba'})).task_ids,[parked.id],'enabling resumes the same task once')
  assert.equal((await managed.tick({idle:false,platform:'tieba'})).dispatched,false)

  const batching=fixture('batching')
  for(let index=0;index<3;index++){const evidence=new NativeMemory(batching.store).recordEvidence({platform:'bilibili',conversation_id:'comment:'+index,actor_uid:'peer'+index,direction:'in',kind:'message',text:'虚构公开回复',visibility:'public',source_type:'user',source:{kind:'user'},source_message_id:String(index),source_at:clock})
    batching.activity.enqueue({platform:'bilibili',kind:'incoming',idempotency_key:'incoming:'+index,source_evidence_id:evidence.id,body:'原文\0尾部 '+index,target:{items:[{source_id:String(index),object_id:'90071992547409931234',root_reply_id:'888',parent_reply_id:'999',source_text:'虚构评论'}]},human:true,heavy:false})}
  const beforeBatch=captures.length,batchResult=await batching.activity.tick({idle:false})
  assert.equal(batchResult.task_ids.length,3);assert.equal(captures.length,beforeBatch+1);assert.equal(batching.activity.status().budget.wakes,1)
  const wholeJson=fixture('whole-message-json'),wholeTasks=[]
  for(let index=0;index<2;index++){const body='有实际内容的长消息。'.repeat(600),evidence=new NativeMemory(wholeJson.store,{now:()=>clock}).recordEvidence({platform:'tieba',conversation_id:'thread:1001:2001',actor_uid:'3001',direction:'in',kind:'message',source_type:'user',source_message_id:'reply:'+String(4001+index),source_at:clock,text:body,visibility:'public',source:{kind:'user',explicit:true}});wholeTasks.push(wholeJson.activity.enqueueIncoming({platform:'tieba',kind:'incoming',trigger:'manual',idempotency_key:'whole-json:'+index,source_evidence_id:evidence.id,human:true,heavy:false,body,target:{bar:'合成吧',thread_id:'1001',post_id:'2001',sub_reply_id:String(4001+index),actor_uid:'3001',conversation_id:'thread:1001:2001'}}).task)}
  assert.equal((await wholeJson.activity.tick({idle:false,platform:'tieba'})).task_ids.length,1,'oversized batches split between complete messages rather than clipping their JSON');assert.equal(wholeTasks.filter(task=>wholeJson.activity.get(task.id).status==='queued').length,1);assert.equal((await wholeJson.activity.tick({idle:false,platform:'tieba'})).task_ids.length,1);assert.equal(wholeJson.activity.get(wholeTasks[0].id).body,wholeTasks[0].body)
  const domains=fixture('bili-domains'),domainMemory=new NativeMemory(domains.store)
  for(const [index,conversation_id,visibility]of [[1,'dm:100','conversation'],[2,'comment:200','public'],[3,'dm:300','conversation']]){
    const proof=domainMemory.recordEvidence({platform:'bilibili',conversation_id,actor_uid:String(index),direction:'in',kind:'message',text:'不同域的实际入站来源',visibility,source_type:'user',source:{kind:'user'},source_message_id:String(index),source_at:clock})
    domains.activity.enqueue({platform:'bilibili',kind:'incoming',human:true,heavy:false,source_evidence_id:proof.id,target:{conversation_id},body:'不能泄漏到另一个私信或公开评论'})
  }
  for(let index=0;index<3;index++){const result=await domains.activity.tick({idle:false});assert.equal(result.task_ids.length,1,'private DM and public comments cannot share a model batch')}
  assert.ok(captures[beforeBatch].tasks.every(task=>task.body.includes('\0尾部')))
  const separated=fixture('qq-separated')
  for(const conversation_id of ['private:a','private:b'])separated.activity.enqueue({platform:'qq',kind:'incoming',human:true,heavy:false,target:{conversation_id},body:'不同私聊不能同批'})
  assert.equal((await separated.activity.tick()).task_ids.length,1);assert.equal((await separated.activity.tick()).task_ids.length,1)
  for(let index=0;index<2;index++)separated.activity.enqueue({platform:'qq',kind:'incoming',human:true,heavy:false,target:{},body:'会话来源未知时不能合并私聊'})
  assert.equal((await separated.activity.tick()).task_ids.length,1);assert.equal((await separated.activity.tick()).task_ids.length,1)

  clock=Date.parse('2026-10-28T01:30:00Z') // 09:30 Beijing, weekday peak.
  const peak=fixture('peak');peak.activity.runOneRound('tieba',{trigger:'autonomous'})
  const beforePeak=modelCalls,waiting=await peak.activity.tick({idle:false})
  assert.equal(waiting.dispatched,false);assert.equal(waiting.reason,'peak');assert.ok(waiting.next_eligible_at>clock);assert.equal(modelCalls,beforePeak)
  const promoted=peak.activity.runOneRound('tieba',{trigger:'manual'});assert.equal(promoted.duplicate,true);assert.equal(promoted.task.metadata.trigger,'manual');assert.equal((await peak.activity.tick({idle:false})).status,'completed');assert.equal(modelCalls,beforePeak+1)
  const peakBili=fixture('peak-bilibili-promote');const pendingBili=peakBili.activity.runOneRound('bilibili',{trigger:'autonomous'}).task
  assert.equal((await peakBili.activity.tick({idle:false})).reason,'peak')
  const manualBili=peakBili.activity.runOneRound('bilibili',{trigger:'manual'});assert.equal(manualBili.task.id,pendingBili.id);assert.equal(manualBili.task.metadata.trigger,'manual')
  assert.equal((await peakBili.activity.tick({idle:false})).status,'completed');assert.equal(peakBili.activity.status().budget.autonomous_wakes,0);assert.equal(peakBili.activity.status().budget.manual_wakes,1);assert.equal(peakBili.activity.status().budget.tokens,0,'promoted manual work does not consume automatic token budget')
  peak.activity.enqueue({platform:'bilibili',kind:'incoming',human:true,heavy:false,body:'主人明确来信'})
  assert.equal((await peak.activity.tick({idle:false})).status,'completed');assert.equal(captures.at(-1).model.max_output_tokens,undefined,'the plugin leaves provider output settings unchanged')
  const directedPolicy=structuredClone(basePolicy);directedPolicy.model.tieba_incoming_max_output_tokens=24000
  const directed=fixture('tieba-directed',{policy:directedPolicy}),directedMemory=new NativeMemory(directed.store)
  const queueDirected=(post_id,source_context)=>{
    const conversation_id='thread:1212:'+post_id,body='公开来信 '+post_id
    const evidence=directedMemory.recordEvidence({platform:'tieba',conversation_id,actor_uid:'8234',direction:'in',kind:'message',text:body,visibility:'public',source_type:'user',source:{kind:'user'},source_message_id:post_id,source_at:clock})
    return directed.activity.enqueueIncoming({platform:'tieba',kind:'incoming',trigger:'incoming',human:true,heavy:false,body,source_evidence_id:evidence.id,idempotency_key:post_id,target:{channel:'comment',thread_id:'1212',post_id,conversation_id,actor_uid:'8234'}},{public_context:JSON.stringify({source_context})}).task
  }
  const ordinary=queueDirected('4541',{addressed_to_self:false,recipient_verification:'none'});clock++
  const verifiedMention=queueDirected('4542',{addressed_to_self:true,recipient_verification:'structured_mention_uid'})
  assert.equal((await directed.activity.tick({idle:false})).status,'completed')
  assert.equal(captures.at(-1).tasks[0].id,verifiedMention.id);assert.equal(captures.at(-1).model.max_output_tokens,undefined)
  assert.equal(directed.activity.get(ordinary.id).status,'queued')
  directed.activity.enqueue({platform:'bilibili',kind:'incoming',human:true,heavy:false,body:'B站公开来信'})
  assert.equal((await directed.activity.tick({idle:false,platform:'bilibili'})).status,'completed');assert.equal(captures.at(-1).model.max_output_tokens,undefined)
  clock=Date.parse('2026-10-27T18:30:00Z') // 02:30 Beijing, quiet hours.
  const quiet=fixture('quiet');quiet.activity.enqueue({platform:'qq',kind:'chat',target:{target:'owner',conversation_id:'private:owner'}})
  const asleep=await quiet.activity.tick({idle:false});assert.equal(asleep.reason,'qq_quiet');assert.ok(asleep.next_eligible_at>clock)
  quiet.activity.enqueue({platform:'qq',kind:'incoming',human:true,heavy:false,target:{conversation_id:'private:owner'},body:'当前主动发来的真实消息'})
  assert.equal((await quiet.activity.tick({idle:false})).status,'completed')
  const closedQuiet=fixture('closed-maintenance-at-night')
  closedQuiet.activity.enqueue({platform:'qq',kind:'maintenance',target:{maintenance_kind:'mood',evidence_ids:[]},human:false,heavy:true})
  assert.equal((await closedQuiet.activity.tick({idle:false})).status,'completed','closed maintenance has no outbound chat and is allowed during valley quiet hours')
  assert.equal(captures.at(-1).kind,'activity.maintenance')
  const idleQuietPolicy=structuredClone(basePolicy);idleQuietPolicy.idle={...idleQuietPolicy.idle,enabled:true,explore_platforms:['bilibili']}
  const idleQuiet=fixture('quiet-chat-does-not-starve-exploration',{policy:idleQuietPolicy})
  const quietChat=idleQuiet.activity.enqueue({platform:'qq',kind:'chat',target:{target:'owner',conversation_id:'private:owner'}}).task
  idleQuiet.store.putDocument({id:'activity:state',type:'activity_state',value:{idle:{last_activity_at:0,next_explore_at:0,next_chat_at:0,explore_cursor:0,chat_cursor:0},blocks:[]}})
  assert.equal((await idleQuiet.activity.tick({idle:true})).status,'completed')
  assert.equal(captures.at(-1).platform,'bilibili');assert.equal(captures.at(-1).kind,'activity.explore')
  assert.equal(idleQuiet.activity.get(quietChat.id).status,'queued','the unrelated QQ chat still waits through quiet hours')

  clock=Date.parse('2026-10-28T04:30:00Z')
  const blocked=fixture('blocked');const blockedTask=blocked.activity.runOneRound('tieba').task
  blocked.activity.blockPlatform('tieba',{reason:'验证码5，需要人工确认',until:null})
  assert.equal((await blocked.activity.tick()).reason,'platform_blocked');assert.equal(blocked.activity.status().blocks[0].until,null)
  assert.equal(blocked.activity.status().counters.blocked,1);assert.equal(blocked.activity.status().tasks[0].display_status,'blocked')
  assert.equal(blocked.activity.runOneRound('tieba').task.id,blockedTask.id)
  blocked.activity.clearPlatformBlock('tieba');assert.equal((await blocked.activity.tick()).status,'completed')
  {
    const {store,activity}=fixture('recent-blocked')
    const older=activity.runOneRound('bilibili').task
    store.db.prepare("UPDATE actions SET status='blocked',updated_at=? WHERE id=?").run(clock-10,older.id)
    activity.blockPlatform('bilibili',{until:clock+10000})
    activity.runOneRound('tieba')
    activity.blockPlatform('tieba',{until:clock+20000})
    store.ensureActivityQueryIndexes()
    const full=activity.status(),list=activity._list.bind(activity)
    activity._list=(statuses,...args)=>{
      assert.ok(statuses&&!statuses.includes('blocked'),'recent status must not hydrate historical blocked messages')
      return list(statuses,...args)
    }
    const recent=activity.status({recent_limit:1})
    assert.equal(recent.total_tasks,2)
    assert.deepEqual(recent.counters,full.counters)
    assert.equal(recent.counters.blocked,2,'stored blocks and queued tasks blocked by platform must both count')
    assert.equal(recent.next_eligible_at,clock+10000,'the earliest retry may be off the current page')
    assert.equal(recent.next_eligible_at,full.next_eligible_at)
    assert.deepEqual(activity.status({recent_limit:2}).tasks.find(t=>t.id===older.id),full.tasks.find(t=>t.id===older.id))
  }
  const noModel=fixture('not-started',{runner:async()=>({status:'not_started',retry:false,total_tokens:0})})
  noModel.activity.runOneRound('bilibili');assert.equal((await noModel.activity.tick()).status,'cancelled');assert.equal(noModel.activity.status().budget.wakes,0);assert.equal(noModel.activity.status().budget.total_tokens,0)
  const badProtocol=fixture('invalid-runner-result',{runner:async()=>({status:'completed',total_tokens:3})})
  badProtocol.activity.runOneRound('bilibili');assert.equal((await badProtocol.activity.tick()).status,'unknown');assert.equal(badProtocol.activity.status().budget.total_tokens,3);assert.equal(badProtocol.activity.status().budget.reserved_tokens,0)
  let lateUsage
  const uncertain=fixture('uncertain',{runner:async(batch,controls)=>{controls.mark_started();lateUsage=controls.record_usage;throw new Error('开始之后未知')}})
  const uncertainTask=uncertain.activity.runOneRound('bilibili').task
  assert.equal((await uncertain.activity.tick()).status,'unknown');assert.equal(uncertain.activity.status().budget.total_tokens,100)
  lateUsage({total_tokens:7});assert.equal(uncertain.activity.status().budget.total_tokens,7)
  const callsBeforeUnknown=modelCalls;assert.equal((await uncertain.activity.tick({idle:false})).dispatched,false);assert.equal(uncertain.activity.get(uncertainTask.id).status,'unknown');assert.equal(modelCalls,callsBeforeUnknown)
  const timeoutPolicy=structuredClone(basePolicy);timeoutPolicy.batching.task_timeout_ms=10
  const timed=fixture('timeout',{policy:timeoutPolicy,runner:async(batch,c)=>{c.mark_started();await sleep(40);c.record_usage({total_tokens:9});return {status:'completed'}}})
  timed.activity.runOneRound('tieba');assert.equal((await timed.activity.tick()).status,'unknown');assert.equal(timed.activity.status().budget.total_tokens,100)
  await sleep(50);assert.equal(timed.activity.status().budget.total_tokens,9,'late exact usage settles the original reservation without replay')

  const expired=fixture('expired')
  const expiredTask=expired.activity.runOneRound('bilibili').task,claim=expired.activity._claim({idle:false})
  assert.ok(claim.batch);assert.equal(expired.activity.status().budget.wakes,1)
  clock+=1001;assert.equal((await expired.activity.tick({idle:false})).status,'completed');assert.equal(expired.activity.get(expiredTask.id).metadata.attempts,2)
  assert.equal(expired.activity.status().budget.wakes,1);assert.equal(expired.activity.status().budget.total_tokens,11)
  const concurrent=fixture('cross-process');concurrent.activity.runOneRound('tieba')
  const concurrentResults=await Promise.all([childTick(concurrent.store.file),childTick(concurrent.store.file)])
  assert.equal(concurrentResults.filter(result=>result.dispatched).length,1,'SQLite lease permits only one cross-process runner')
  assert.equal(concurrent.activity.status().budget.wakes,1);assert.equal(concurrent.activity.status().budget.total_tokens,5)

  const idlePolicy=structuredClone(basePolicy);idlePolicy.idle.enabled=true
  for(const platform of ['bilibili','tieba']){
    const policy=structuredClone(idlePolicy);policy.idle.min_idle_ms=100;policy.idle.explore_platforms=[platform];policy.batching.max_batch=1
    const inboxIdle=fixture('incoming-does-not-reset-idle-'+platform,{policy}),last=clock-1000
    inboxIdle.store.putDocument({id:'activity:state',type:'activity_state',value:{idle:{last_activity_at:last,next_explore_at:clock-200,next_chat_at:clock+10000,explore_cursor:0,chat_cursor:0},blocks:[]}})
    const evidence=new NativeMemory(inboxIdle.store).recordEvidence({platform,conversation_id:'comment:one',actor_uid:'123',direction:'in',kind:'message',text:'新评论',visibility:'public',source_type:'user',source:{kind:'user'},source_message_id:'one',source_at:clock})
    inboxIdle.activity.enqueueIncoming({platform,kind:'incoming',trigger:'incoming',idempotency_key:'fresh-comment',source_evidence_id:evidence.id,body:'新评论',target:{conversation_id:'comment:one',actor_uid:'123'},human:true,heavy:false})
    inboxIdle.activity.enqueueIncoming({platform,kind:'incoming',trigger:'incoming',idempotency_key:'another-comment',source_evidence_id:evidence.id,body:'第二条新评论',target:{conversation_id:'comment:one',actor_uid:'123'},human:true,heavy:false})
    assert.equal(inboxIdle.store.getDocument('activity:state').value.idle.last_activity_at,last,'inbox enqueue does not reset idle')
    inboxIdle.activity.scheduleIdle()
    assert.ok(inboxIdle.activity.status().tasks.some(x=>x.kind==='activity.explore'&&x.status==='queued'),'ready inbox work does not suppress a due opportunity')
    assert.equal((await inboxIdle.activity.tick({idle:false,platform,execution:'model'})).status,'completed')
    assert.equal(inboxIdle.store.getDocument('activity:state').value.idle.last_activity_at,last,'inbox model dispatch does not reset idle')
    assert.equal((await inboxIdle.activity.tick({idle:false,platform,execution:'model'})).status,'completed')
    assert.equal(inboxIdle.store.getDocument('activity:state').value.idle.last_activity_at,clock,'autonomous dispatch still records real activity')
    assert.equal(captures.at(-1).kind,'activity.explore','continuous ready comments yield a turn to due exploration after one inbox batch')
  }
  const idle=fixture('idle',{policy:idlePolicy})
  idle.store.putDocument({id:'qq',type:'platform_settings',value:{platform:'qq',enabled:true,qq:{access:{group_policy:'open'}}}})
  idle.store.putDocument({id:'activity:state',type:'activity_state',value:{idle:{last_activity_at:clock-1000,next_explore_at:clock-200,next_chat_at:clock-100,explore_cursor:0,chat_cursor:0},blocks:[]}})
  assert.equal((await idle.activity.tick()).platform,'bilibili');assert.equal(idle.store.getDocument('activity:state').value.idle.explore_cursor,1)
  assert.equal((await idle.activity.tick()).platform,'qq');assert.equal(captures.at(-1).tasks[0].target.target,'owner')
  clock+=201
  assert.equal((await idle.activity.tick()).platform,'tieba');assert.equal((await idle.activity.tick()).platform,'qq');assert.equal(captures.at(-1).tasks[0].target.conversation_id,'group:one')

  {
    const policy=structuredClone(idlePolicy)
    policy.idle.explore_platforms=[];policy.idle.qq_targets=['group']
    policy.qq.group_conversations=['group:20001','group:20002']
    const {store,activity}=fixture('qq-group-access',{policy})
    const allow=ids=>store.putDocument({id:'qq',type:'platform_settings',expected_revision:store.getDocument('qq')?.revision??0,
      value:{platform:'qq',enabled:true,qq:{access:{group_policy:'allowlist',allowed_group_uids:ids}}}})
    allow(['20001'])
    const old=activity.enqueue({platform:'qq',kind:'chat',target:{target:'group',conversation_id:'group:20001'}}).task
    allow(['20002'])
    for(let i=0;i<3;i++)assert.equal((await activity.tick({idle:false})).dispatched,false)
    const paused=activity.status().tasks.find(t=>t.id===old.id)
    assert.equal(paused.display_status,'blocked');assert.match(paused.reason,/群消息授权/)
    assert.equal(store.db.prepare("SELECT COUNT(*) n FROM actions WHERE kind='model.reservation'").get().n,0)
    clock+=policy.idle.chat_every_ms+1
    assert.equal((await activity.tick()).status,'completed')
    assert.equal(captures.at(-1).tasks[0].target.conversation_id,'group:20002')
    assert.equal(activity.get(old.id).status,'queued')
    assert.equal(activity.get(old.id).target.conversation_id,'group:20001')
    allow(['20001'])
    assert.equal((await activity.tick({idle:false})).status,'completed')
    assert.equal(captures.at(-1).tasks[0].id,old.id)
  }

  const publishing=fixture('publication',{publication_runner:async(batch,c)=>{
    publicationCalls++;c.mark_started();c.record_usage({total_tokens:0})
    const outbox=new NativeOutbox({store:publishing.store,now:()=>clock}),action=batch.publication
    const leased=outbox.lease(action.id,{authorization:action.approval_token,expected_digest:action.request_digest})
    outbox.markNetworkStarted(action.id,leased.lease_token)
    outbox.finish(action.id,{lease_token:leased.lease_token,outcome:'confirmed',proof:{accepted:true,server_id:'fake-server-reply',source:'server_receipt'}})
    return {status:'completed'}
  }})
  quota(publishing.store,{tokens:300000,wakes:18})
  const outbox=new NativeOutbox({store:publishing.store,now:()=>clock})
  const draft=outbox.prepare({platform:'tieba',kind:'tieba.reply',target:{thread_id:'90071992547409931234',post_id:'2',sub_reply_id:'3'},body:'虚构已准备正文\0尾部',idempotency_key:'ready-one',approval:'required'}).action
  const carrier=publishing.activity.enqueuePublication({platform:'tieba',action_id:draft.id}).task
  assert.equal(carrier.status,'draft');assert.equal(carrier.body,draft.body)
  assert.throws(()=>publishing.activity.activatePublication(carrier.id,{expected_digest:carrier.request_digest}),/授权/)
  assert.equal((await publishing.activity.tick({idle:false})).dispatched,false);assert.equal(publicationCalls,0)
  outbox.approve(draft.id,{expected_digest:draft.request_digest});publishing.activity.activatePublication(carrier.id,{expected_digest:carrier.request_digest})
  publishing.activity.runOneRound('bilibili',{trigger:'autonomous'})
  const beforePublicationBudget=publishing.activity.status().budget,beforePublicationModel=modelCalls
  assert.equal((await publishing.activity.tick({idle:false})).status,'completed');assert.equal(publicationCalls,1);assert.equal(modelCalls,beforePublicationModel)
  assert.equal(publishing.activity.status().budget.wakes,beforePublicationBudget.wakes);assert.equal(publishing.activity.status().budget.total_tokens,beforePublicationBudget.total_tokens)
  assert.equal(publishing.activity.enqueuePublication({platform:'tieba',action_id:draft.id}).task.id,carrier.id)
  assert.equal((await publishing.activity.tick({idle:false})).reason,'budget')

  const prioritized=fixture('tieba-priority',{publication_runner:async(batch,c)=>{
    const action=batch.publication,lease=priorityOutbox.lease(action.id,{authorization:action.approval_token,expected_digest:action.request_digest})
    c.mark_started()
    priorityOutbox.markNetworkStarted(action.id,lease.lease_token)
    priorityOutbox.finish(action.id,{lease_token:lease.lease_token,outcome:'confirmed',proof:{accepted:true,server_id:'priority-'+action.target.post_id,source:'server_receipt'}})
    return {status:'completed'}
  }})
  const priorityOutbox=new NativeOutbox({store:prioritized.store,now:()=>clock}),priorityMemory=new NativeMemory(prioritized.store)
  prioritized.store.upsertPlatformIdentity({namespace:'tieba',platform_uid:'90071992547409931234',metadata:{owner_priority_reply:true}})
  const queuePeer=(uid,postId,{withoutProof=false}={})=>{
    const body='合成来信 '+postId,conversation_id='thread:123:'+postId
    const proof=priorityMemory.recordEvidence({platform:'tieba',conversation_id,actor_uid:withoutProof?'200':uid,direction:'in',kind:'message',text:body,visibility:'public',source_type:'user',source:{kind:'user'},source_message_id:postId,source_at:clock})
    return prioritized.activity.enqueueIncoming({platform:'tieba',kind:'incoming',human:true,heavy:false,body,source_evidence_id:proof.id,idempotency_key:postId,target:{channel:'comment',thread_id:'123',post_id:postId,conversation_id,actor_uid:uid}}).task
  }
  const normalPeer=queuePeer('200','21');clock++
  const unverifiedPeer=queuePeer('90071992547409931234','22',{withoutProof:true});clock++
  const priorityPeer=queuePeer('90071992547409931234','23')
  await prioritized.activity.tick({idle:false,execution:'model'})
  const priorityBatch=captures.at(-1)
  assert.equal(priorityBatch.tasks[0].id,priorityPeer.id)
  assert.equal(prioritized.activity.get(normalPeer.id).status,'queued')
  assert.equal(prioritized.activity.get(unverifiedPeer.id).status,'queued')
  const priorityUntil=clock+1
  prioritized.store.putDocument({id:'tieba',type:'platform_settings',value:{platform:'tieba',enabled:true,tieba:{reply_tone_overrides:[{actor_uid:'200',until:priorityUntil,instruction:'合成语气',priority:true}]}}})
  assert.deepEqual([...prioritized.activity._tiebaReplyOrder([normalPeer,unverifiedPeer,priorityPeer]).priority],[[normalPeer.id,2],[priorityPeer.id,4]])
  clock=priorityUntil
  assert.deepEqual([...prioritized.activity._tiebaReplyOrder([normalPeer,unverifiedPeer,priorityPeer]).priority],[[priorityPeer.id,4]])
  const queuePublication=(postId,batch)=>{
    const prepared=priorityOutbox.prepare({platform:'tieba',kind:'tieba.reply',target:{thread_id:'123',post_id:postId},body:'合成回复',approval:'authorized',idempotency_key:'pub:'+postId}).action
    if(batch){
      const original=priorityOutbox.get(prepared.id,{internal:true})
      prioritized.store.db.prepare('UPDATE actions SET metadata_json=? WHERE id=?').run(JSON.stringify({...original.metadata,prepared_in:{round_id:batch}}),prepared.id)
    }
    const pending=prioritized.activity.enqueuePublication({platform:'tieba',action_id:prepared.id}).task
    prioritized.activity.activatePublication(pending.id,{expected_digest:pending.request_digest})
    return prepared.id
  }
  const regularPublication=queuePublication('21');clock++
  const priorityPublication=queuePublication('23',priorityBatch.id)
  assert.equal((await prioritized.activity.tick({idle:false,execution:'publication'})).status,'completed')
  assert.equal(priorityOutbox.get(priorityPublication).status,'confirmed')
  assert.equal(priorityOutbox.get(regularPublication).status,'queued')

  const priorityDocument=prioritized.store.getDocument('tieba')
  prioritized.store.putDocument({id:priorityDocument.id,type:priorityDocument.type,expected_revision:priorityDocument.revision,value:{...priorityDocument.value,tieba:{...priorityDocument.value.tieba,priority_reply_threads:['123']}}})
  assert.deepEqual([...prioritized.activity._tiebaReplyOrder([normalPeer,unverifiedPeer,priorityPeer]).priority],[[normalPeer.id,3],[priorityPeer.id,4]])
  assert.equal(prioritized.activity._tiebaReplyOrder([{...normalPeer,target:{...normalPeer.target,thread_id:'456'}}]).priority.has(normalPeer.id),false)
  const pendingPublication=prioritized.activity._get(prioritized.store.db.prepare("SELECT id FROM actions WHERE json_extract(target_json,'$.action_id')=?").get(regularPublication).id)
  assert.equal(prioritized.activity._tiebaReplyOrder([pendingPublication]).priority.get(pendingPublication.id),3)

  {
    const policy=structuredClone(basePolicy)
    policy.batching.max_publications_per_platform=4
    const self='90071992547409931234',peer='201',pinned='202'
    const {activity,store}=fixture('tieba-mention-order',{policy,publication_runner:async(batch,c)=>{
      const action=batch.publication,lease=box.lease(action.id,{authorization:action.approval_token,expected_digest:action.request_digest})
      if(action.id===atDraft.id)await hold
      c.mark_started()
      box.markNetworkStarted(action.id,lease.lease_token)
      box.finish(action.id,{lease_token:lease.lease_token,outcome:'confirmed',proof:{accepted:true,server_id:'sent-'+action.id,source:'server_receipt'}})
      return {status:'completed'}
    }})
    const memory=new NativeMemory(store),box=new NativeOutbox({store,now:()=>clock})
    store.upsertPlatformIdentity({namespace:'tieba',platform_uid:self,role:'account'})
    const queue=(id,actor_uid,source,notification_kind)=>{
      const conversation_id='thread:123:45',body='合成来信 @助手 '+id
      const evidence=memory.recordEvidence({platform:'tieba',conversation_id,actor_uid,direction:'in',kind:'message',text:body,
        visibility:'public',source_type:'user',source:{kind:'user'},source_message_id:'reply:'+id,source_at:clock++})
      const target={bar:'合成',channel:'comment',thread_id:'123',post_id:'45',sub_reply_id:id,source_message_id:id,conversation_id,actor_uid,reply_uid:actor_uid}
      const source_context={platform:'tieba',visibility:'public',account_self_uid:self,current_speaker_uid:actor_uid,
        addressed_to_self:true,recipient_verification:'explicit_reply_uid',mentioned_self:true,mentioned_uids:[self],reply_to_uid:self,...source}
      return activity.enqueueIncoming({platform:'tieba',kind:'incoming',trigger:'incoming',human:true,heavy:false,body,
        idempotency_key:id,source_evidence_id:evidence.id,target},{public_context:JSON.stringify({source_context,notification_kind})}).task
    }
    const ordinary=queue('101',peer,{}),other=queue('102','203',{mentioned_uids:['777']},'mention')
    const wrongAccount=queue('103','204',{account_self_uid:'777',mentioned_uids:['777']},'mention')
    const at=queue('104',peer,{recipient_verification:'structured_mention_uid',reply_to_uid:null},'mention')
    const mixed=queue('105','205',{reply_to_uid:'777',addressed_to_self:false,explicit_self_mention:true})
    assert.deepEqual([...activity._tiebaReplyOrder([ordinary,other,wrongAccount,at,mixed]).mentions],[at.id,mixed.id])
    const pinnedTask=queue('106',pinned,{})
    store.upsertPlatformIdentity({namespace:'tieba',platform_uid:pinned,metadata:{owner_priority_reply:true}})
    const tick=execution=>activity.tick({idle:false,platform:'tieba',execution})
    assert.deepEqual((await tick('model')).task_ids,[pinnedTask.id])
    const batch=await tick('model')
    assert.deepEqual(batch.task_ids,[at.id,ordinary.id],'the @ leads even within one sender and floor')
    const draft=(id,uid=peer)=>{
      const action=box.prepare({platform:'tieba',kind:'tieba.reply',target:{thread_id:'123',post_id:'45',sub_reply_id:id,reply_uid:uid},
        body:'回复 '+id,approval:'authorized',idempotency_key:'reply:'+id+':'+uid}).action
      store.db.prepare("UPDATE actions SET metadata_json=json_set(metadata_json,'$.prepared_in.round_id',?) WHERE id=?").run(batch.batch_id,action.id)
      const carrier=activity.enqueuePublication({platform:'tieba',action_id:action.id}).task
      activity.activatePublication(carrier.id,{expected_digest:carrier.request_digest})
      clock++
      return {id:action.id,carrier:activity.get(carrier.id)}
    }
    const older=draft('101'),wrongPeer=draft('104','206'),atDraft=draft('104')
    assert.deepEqual([...activity._tiebaReplyOrder([older.carrier,wrongPeer.carrier,atDraft.carrier]).mentions],[atDraft.carrier.id])
    let release
    const hold=new Promise(resolve=>{release=resolve})
    const sending=tick('publication')
    try{
      assert.equal(activity.get(atDraft.carrier.id).status,'leased')
      assert.equal((await tick('publication')).dispatched,false,'a parallel slot cannot take the cooldown from the @ reply')
      assert.equal(box.get(older.id).status,'queued')
    }finally{release()}
    assert.equal((await sending).status,'completed')
    assert.equal(box.get(atDraft.id).status,'confirmed')
    assert.equal((await tick('publication')).status,'completed')
    assert.equal(box.get(older.id).status,'confirmed')
  }

  const failedPublish=fixture('publication-unknown',{publication_runner:async(batch,c)=>{publicationCalls++;c.mark_started();return {status:'unknown'}}})
  const unknownOutbox=new NativeOutbox({store:failedPublish.store,now:()=>clock}),unknownDraft=unknownOutbox.prepare({platform:'bilibili',kind:'bilibili.comment',target:{object_id:'5'},body:'未知发表结果',approval:'authorized'}).action
  const unknownCarrier=failedPublish.activity.enqueuePublication({platform:'bilibili',action_id:unknownDraft.id}).task
  failedPublish.activity.activatePublication(unknownCarrier.id,{expected_digest:unknownCarrier.request_digest})
  assert.equal((await failedPublish.activity.tick({idle:false})).status,'unknown')
  const beforeUnknownPublish=publicationCalls;assert.equal((await failedPublish.activity.tick({idle:false})).dispatched,false);assert.equal(publicationCalls,beforeUnknownPublish)
  assert.throws(()=>failedPublish.activity.activatePublication(unknownCarrier.id,{expected_digest:unknownCarrier.request_digest}),/重新激活/)
  assert.equal(failedPublish.activity.status().budget.wakes,0);assert.equal(failedPublish.activity.status().budget.total_tokens,0)

  for(const target of stores)assert.deepEqual(target.db.prepare("SELECT name FROM sqlite_schema WHERE type='table' ORDER BY name").all().map(row=>row.name),[...NATIVE_TABLES].sort())
  assert.equal(fs.existsSync(process.env.DSH_HOME),false);assert.equal(fs.existsSync(process.env.DSH_COMPANION_HOME),false);assert.equal(network,0)
  console.log('PASS native activity: one manual/autonomous exploration pipeline, durable cross-process leases, batched incoming and QQ isolation, valley/quiet/latches/daily budget, actual-start accounting and late usage, idle cursors, zero-model prepared-publication approval and unknown no-replay; synthetic only, no network/model/public send')
}finally{
  for(const store of stores.reverse())store.close();globalThis.fetch=originalFetch
  if(previousHome===undefined)delete process.env.DSH_HOME;else process.env.DSH_HOME=previousHome
  if(previousData===undefined)delete process.env.DSH_COMPANION_HOME;else process.env.DSH_COMPANION_HOME=previousData
  fs.rmSync(root,{recursive:true,force:true})
}
