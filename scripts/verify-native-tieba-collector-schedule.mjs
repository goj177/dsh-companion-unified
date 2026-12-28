import assert from 'node:assert/strict'
import {mkdtempSync,realpathSync,rmSync} from 'node:fs'
import {tmpdir} from 'node:os'
import {join} from 'node:path'
import {Readable} from 'node:stream'
import {NATIVE_ADMIN_BASE} from '../native/admin-api.mjs'
import {NativeChannelModules} from '../native/channel-modules.mjs'
import {createNativeCore} from '../native/core.mjs'
import {initNativeDefaults} from '../native/defaults.mjs'
import {assertRunActive} from '../native/run-scope.mjs'
import {NativeStore} from '../native/store.mjs'
import {createNativeCoreSdkFixture} from './fixtures/native-core-sdk.mjs'

const root=mkdtempSync(join(realpathSync(tmpdir()),'tieba-collector-schedule-'))
const interval=30_000
let clock=Date.parse('2026-10-30T01:15:00Z'),core,network=0
const now=()=>clock
const store=new NativeStore({file:join(root,'companion','companion.sqlite'),create:true,now})
const fixture=createNativeCoreSdkFixture({now})
const calls=[],transitions=[]
const completed={polled:true,queued:0}
const replyGate=Promise.withResolvers()
const rebindGate=Promise.withResolvers()
let failNextMention=false
const count=feed=>calls.filter(call=>call.feed===feed).length

function configure(change){
  const document=store.getDocument('tieba')
  store.putDocument({id:document.id,type:document.type,expected_revision:document.revision,
    value:change(structuredClone(document.value))})
}

async function tick(advance=0,holdReplies=false){
  clock+=advance
  await core.pulse()
  await Promise.allSettled([...core.running].filter(work=>!(holdReplies&&work===core.flights.tieba_replies)))
  await fixture.idle()
}

async function manualCheck(){
  const req=Readable.from(['{}'])
  Object.assign(req,{method:'POST',url:NATIVE_ADMIN_BASE+'/platforms/tieba/check-inbox',
    headers:{host:'localhost:9876',origin:'http://localhost:9876','content-type':'application/json'},socket:{remoteAddress:'127.0.0.1'}})
  const response={writeHead(status){this.status=status},end(value){this.body=JSON.parse(value)}}
  await core.admin.routes.handle(req,response)
  return response
}

try{
  initNativeDefaults(store,{now:clock})
  configure(value=>({...value,enabled:true,credential_ref:'synthetic-predecessor',tieba:{...value.tieba,
    comment_inbox:{...value.tieba.comment_inbox,enabled:true,poll_interval_ms:interval}}}))
  core=createNativeCore(fixture.ctx,{store,sdk:fixture.sdk,now,audit_only:false,schedule:false,
    runtime_root:join(root,'runtime'),fetcher:async()=>{network++;throw new Error('测试禁止真实网络')}})
  core.services.tieba.pollReplyFeed=async feed=>{
    assertRunActive()
    const credential=store.getDocument('tieba').value.credential_ref
    calls.push({feed,at:clock,credential})
    if(feed==='replies'&&count(feed)===1)return replyGate.promise
    if(feed==='replies'&&count(feed)===2){
      await rebindGate.promise
      assertRunActive()
      transitions.push('stale-account-processed')
    }
    if(feed==='mentions'&&failNextMention){failNextMention=false;throw new Error('合成艾特读取失败')}
    return completed
  }
  await core.start()
  await tick(0,true)
  assert.deepEqual([count('replies'),count('mentions')],[1,1])
  const slowReply=core.flights.tieba_replies
  assert.ok(slowReply)
  await tick(interval,true)
  await tick(interval,true)
  assert.deepEqual([count('replies'),count('mentions')],[1,3],'a slow reply cannot occupy the mention scheduling lane')
  assert.equal(core.flights.tieba_replies,slowReply,'the original reply request is still the sole reply flight')
  replyGate.reject(new Error('合成评论通知读取失败'))
  await tick()
  const retryState=core.tieba_reply_collectors.replies
  assert.equal(retryState.failures,1)
  assert.equal(retryState.next_at,clock+2*interval)
  assert.equal(core.tieba_reply_collectors.mentions.failures,0)
  assert.equal(core.tieba_reply_collectors.mentions.next_at,clock+interval)
  await tick(interval)
  assert.deepEqual([count('replies'),count('mentions')],[1,4])
  await tick(interval,true)
  assert.deepEqual([count('replies'),count('mentions')],[2,5])

  const oldFlight=core.flights.tieba_replies
  configure(value=>({...value,credential_ref:'synthetic-rebound'}))
  failNextMention=true
  await tick(0,true)
  assert.equal(core.flights.tieba_replies,oldFlight,'rebinding does not start another reply for an occupied lane')
  assert.deepEqual([count('replies'),count('mentions')],[2,6])
  assert.equal(calls.at(-1).credential,'synthetic-rebound')
  rebindGate.resolve()
  await tick()
  assert.deepEqual(transitions,[],'the old provider scope stops before applying an account-stale result')
  assert.equal(core.tieba_reply_collectors.replies.failures,0,'obsolete completion cannot delay the new account')
  await tick()
  assert.deepEqual([count('replies'),count('mentions')],[3,6],'mention backoff does not delay the rebound reply feed')
  assert.equal(calls.at(-1).credential,'synthetic-rebound')
  await tick(interval)
  assert.deepEqual([count('replies'),count('mentions')],[4,6])

  let manual=0
  core.services.tieba.pollReplies=async input=>{assert.deepEqual(input,{force:true});manual++;return completed}
  assert.equal((await manualCheck()).status,200)
  assert.equal(manual,1,'administrator manual check keeps the combined forced-read entry')
  configure(value=>({...value,tieba:{...value.tieba,comment_inbox:{...value.tieba.comment_inbox,enabled:false}}}))
  await tick(2*interval)
  assert.deepEqual([count('replies'),count('mentions')],[4,6],'disabled comment monitoring stays disabled')
  configure(value=>({...value,tieba:{...value.tieba,comment_inbox:{...value.tieba.comment_inbox,enabled:true}}}))
  const lease=store.getDocument('runtime-lease:channels')
  const displaced=store.putDocument({id:lease.id,type:lease.type,expected_revision:lease.revision,
    value:{...lease.value,holder_id:'fixture-other-holder'}})
  assert.equal(core.leader,true,'the in-memory leader has not observed the lease change yet')
  core._scheduleTiebaReplyFeeds()
  assert.deepEqual([count('replies'),count('mentions')],[4,6],'only the persisted lease holder can start either feed')
  store.putDocument({id:lease.id,type:lease.type,expected_revision:displaced.revision,value:lease.value})
  const modules=new NativeChannelModules({store})
  const {revision}=modules.list().find(row=>row.id==='tieba')
  modules.change({id:'tieba',operation:'uninstall',expected_revision:revision})
  await tick()
  assert.deepEqual([count('replies'),count('mentions')],[4,6],'an uninstalled channel module never starts its feeders')

  const order=[]
  const phase=name=>{
    order.push(name)
    setImmediate(()=>order.push('io:'+name))
  }
  core.services.speech.scan=()=>phase('speech')
  core.services.learning_runtime.scanPublications=()=>phase('learning')
  core.services.activity.scheduleIdle=()=>phase('idle')
  core.services.memory_consolidation.pulse=()=>phase('memory')
  core.services.activity.tick=async({platform,execution})=>phase(platform+':'+execution)
  await tick()
  await new Promise(resolve=>setImmediate(resolve))
  const phases=['speech','learning','idle','memory','qq:model','qq:publication','tieba:model','tieba:publication','bilibili:model','bilibili:publication']
  assert.deepEqual(order.filter(name=>!name.startsWith('io:')),phases,'the host keeps all lanes and their established order')
  for(let index=0;index<phases.length-1;index++){
    const current=phases[index],next=phases[index+1]
    const served=order.indexOf('io:'+current)
    assert.ok(served>order.indexOf(current)&&served<order.indexOf(next),'gateway I/O is serviced between '+current+' and '+next)
  }

  order.length=0
  const beforeLoss=store.getDocument('runtime-lease:channels')
  core.services.speech.scan=()=>{
    order.push('speech')
    setImmediate(()=>{
      const active=store.getDocument(beforeLoss.id)
      store.putDocument({id:active.id,type:active.type,expected_revision:active.revision,value:{...active.value,holder_id:'fixture-displaced-during-io'}})
    })
  }
  assert.deepEqual(await core.pulse(),{active:false})
  assert.deepEqual(order,['speech'],'a stale in-memory leader launches no new work after the IO callback changes its durable lease')
  const following=store.getDocument(beforeLoss.id)
  store.putDocument({id:following.id,type:following.type,expected_revision:following.revision,value:beforeLoss.value})
  await core.start({audit_only:true})
  await tick()
  assert.deepEqual([count('replies'),count('mentions')],[4,6],'the audit-only host does not poll')
  assert.equal(network,0)
  assert.equal(fixture.stats.model_streams,0)
  console.log('PASS Tieba collector scheduling: independent feeds, per-feed backoff, stale account fence, module/audit gates, gateway IO between phases, and durable lease recheck')
}finally{
  replyGate.resolve()
  rebindGate.resolve()
  await core?.close()
  fixture.dispose()
  store.close()
  rmSync(root,{recursive:true,force:true})
}
