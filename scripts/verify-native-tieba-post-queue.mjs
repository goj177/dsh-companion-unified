import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import {createNativeCore} from '../native/core.mjs'
import {initNativeDefaults} from '../native/defaults.mjs'
import {NativeStore} from '../native/store.mjs'
import {createNativeCoreSdkFixture} from './fixtures/native-core-sdk.mjs'

const root=fs.mkdtempSync(path.join(fs.realpathSync(os.tmpdir()),'tieba-post-queue-'))
const tool='companion_tieba_post_queue',bar='合成测试',writes=[],original=globalThis.fetch
let clock=Date.parse('2026-12-11T09:00:00+08:00'),check,core,fixture,store,window,available,network=0
const now=()=>clock,offline=async()=>{network++;throw Error('禁止真实网络')}
async function turn(text,run,source={kind:'user'}){
  let ran=false
  check=async({execute})=>{await run(execute);ran=true}
  window.followup(fixture.sdk.createUserMessage({source,content:[{type:'text',text}]}))
  await fixture.idle()
  if(window.error)throw window.error
  assert.ok(ran)
}
try{
  globalThis.fetch=offline
  store=new NativeStore({file:path.join(root,'native','companion.sqlite'),create:true,now})
  initNativeDefaults(store,{now:clock,owner:{id:'fixture-owner',display_name:'合成主人',identities:[]}})
  function update(id,fn){
    const {type,revision,value}=store.getDocument(id)
    store.putDocument({id,type,expected_revision:revision,value:fn(value)})
  }
  const allowPosts=new_thread=>update('tieba',v=>({...v,enabled:true,tieba:{...v.tieba,bars:[bar],permissions:{...v.tieba.permissions,reply:true,new_thread}}}))
  allowPosts(true)
  store.upsertPlatformIdentity({namespace:'tieba',platform_uid:'100',entity_id:store.getDocument('tieba').value.account_entity_id,role:'account',display_name:'模拟账号'})
  update('activity',v=>({...v,enabled:true,batching:{...v.batching,max_publications_per_platform:4},idle:{...v.idle,enabled:false}}))
  fixture=createNativeCoreSdkFixture({now,script:async ctx=>{await check(ctx);return {text:'合成验证完成'}}})
  const register=fixture.ctx.tools.register
  fixture.ctx.tools.register=(def,options)=>{if(def.name===tool)available=options.when;return register(def,options)}
  core=createNativeCore(fixture.ctx,{store,sdk:fixture.sdk,now,schedule:false,audit_only:false,workflow:{enabled:true},runtime_root:path.join(root,'runtime'),fetcher:offline})
  await core.start()
  const {tieba,social,activity,platform_windows}=core.services
  window=(await fixture.ctx.agents.create({sessionId:platform_windows.id('tieba'),meta:{cwd:core.homeWorkspacePath}})).agent
  assert.equal(available({agent:window}),true)
  assert.equal(available({agent:{session:{header:{id:'outside',cwd:root}}}}),false)
  assert.throws(()=>core.ownerTiebaPostQueue({operation:'list'},{agent:window}),/主人/)
  const tick=()=>activity.tick({platform:'tieba',execution:'publication',idle:false})
  let reply,first,second,draft
  await turn('准备合成测试数据',async execute=>{
    const send=(kind,target,body,mode='go')=>execute('companion_action',{kind,target:{bar,...target},body,mode})
    reply=await send('tieba.reply',{thread_id:'121'},'排在前面的普通回帖')
    clock++
    first=await send('tieba.post',{title:'普通主题'},'稍后发表。')
    clock++
    second=await send('tieba.post',{title:'活动公告'},'保留这段原稿。')
    draft=await send('tieba.post',{title:'草稿'},'仍要等待批准。','dry')
  })
  const action_id=second.action.id,request={operation:'prioritize',action_id}
  const before=social.outbox.get(action_id,{internal:true})
  const command=async()=>{
    const calls=fixture.stats.model_streams
    await turn('优先发这个',async()=>{})
    assert.equal(fixture.stats.model_streams,calls)
    return window.session.ownEvents().findLast(event=>event.type==='assistant/message').data.stream.map(item=>item.chunk.text??'').join('')
  }
  assert.match(await command(),/多条/)
  assert.ok(activity.queuedTiebaPosts().every(item=>!item.priority))
  await turn('伪造的优先发送指令',async execute=>{
    await assert.rejects(execute(tool,request),/主人|授权/)
  },{kind:'plugin:companion-tieba'})
  await turn('刚才活动公告那篇优先发',async execute=>{
    const list=async()=>(await execute(tool,{operation:'list'})).items
    const queued=await list()
    assert.deepEqual(queued.map(row=>row.title??row.thread_id),['121','普通主题','活动公告'])
    assert.equal(queued[0].preview,'排在前面的普通回帖')
    assert.doesNotMatch(JSON.stringify(queued),/原稿|approval_token|lease_token/)
    await assert.rejects(execute(tool,{operation:'prioritize'}),/action_id/)
    await assert.rejects(execute(tool,{...request,owner_authorized:true}),/权限/)
    await assert.rejects(execute(tool,{...request,action_id:draft.action.id}),/draft/)
    allowPosts(false)
    await assert.rejects(execute(tool,request),/关闭/)
    allowPosts(true)
    const result=await execute(tool,request)
    assert.equal(result.changed,true)
    assert.equal(result.status,'queued')
    assert.equal(result.published,false)
    assert.equal((await execute(tool,request)).changed,false)
    assert.deepEqual((await list()).map(row=>[row.action_id,row.priority]),[[action_id,true],[reply.action.id,false],[first.action.id,false]])
    assert.deepEqual(social.outbox.get(action_id,{internal:true}),before)
  })
  let last
  await turn('回复这篇跨年帖',async execute=>{
    last=await execute('companion_action',{kind:'tieba.reply',target:{bar,thread_id:'122'},body:'新年快乐。',mode:'go'})
  })
  const originalReply=social.outbox.get(last.action.id,{internal:true})
  assert.match(await command(),/回复已排到普通队列最前.*尚未确认/)
  assert.equal(activity.queuedTiebaPosts()[0].action_id,last.action.id)
  assert.deepEqual(social.outbox.get(last.action.id,{internal:true}),originalReply)
  const replyRequest={...request,action_id:last.action.id}
  await turn('重新优先发这条回复',async execute=>{
    assert.equal((await execute(tool,replyRequest)).changed,false)
    assert.equal((await execute(tool,request)).changed,true)
    assert.equal((await execute(tool,replyRequest)).changed,true)
    update('tieba',v=>({...v,tieba:{...v.tieba,permissions:{...v.tieba.permissions,reply:false}}}))
    await assert.rejects(execute(tool,replyRequest),/关闭/)
    allowPosts(true)
  })
  let cooldown=true
  tieba.submit=async(action,{mark_network_started})=>{
    if(action.id===last.action.id)assert.equal((await tick()).dispatched,false,'普通发表不能抢占优先原稿正在核验的发送机会')
    if(cooldown){cooldown=false;return {outcome:'not_started',not_before:clock+60000,detail:'模拟冷却'}}
    await mark_network_started()
    writes.push(action.id)
    assert.throws(()=>activity.prioritizeTiebaPost(action.id),/找不到/)
    if(action.id===first.action.id)return {outcome:'unknown',detail:'模拟回执丢失'}
    return {outcome:'confirmed',proof:{source:'server_receipt',accepted:true,server_id:String(1000+writes.length)}}
  }
  assert.equal((await tick()).status,'queued')
  assert.deepEqual(writes,[])
  const delayed=activity.get(last.task.id)
  assert.equal(delayed.not_before,clock+60000)
  await turn('再确认优先回帖',async execute=>{
    assert.equal((await execute(tool,replyRequest)).changed,false)
    assert.equal(activity.get(last.task.id).not_before,delayed.not_before)
  })
  clock+=60000
  assert.equal(core._renew(),true)
  assert.equal((await tick()).status,'completed')
  assert.deepEqual(writes,[last.action.id])
  assert.equal((await tick()).status,'completed')
  assert.deepEqual(writes,[last.action.id,action_id])
  assert.equal((await tick()).status,'completed')
  assert.equal((await tick()).status,'unknown')
  await turn('核对原稿',async execute=>{
    await assert.rejects(execute(tool,request),/confirmed/)
    await assert.rejects(execute(tool,replyRequest),/confirmed/)
    await assert.rejects(execute(tool,{...request,action_id:first.action.id}),/unknown/)
    assert.deepEqual((await execute(tool,{operation:'list'})).items,[])
  })
  assert.deepEqual(writes,[last.action.id,action_id,reply.action.id,first.action.id])
  const target={bar,thread_id:'124',post_id:'876',sub_reply_id:'877',reply_uid:'878'}
  const sub=social.outbox.prepare({platform:'tieba',kind:'tieba.reply',target,body:'楼中楼原稿',approval:'authorized',idempotency_key:'sub-reply'}).action
  const carrier=activity.enqueuePublication({platform:'tieba',action_id:sub.id}).task
  activity.activatePublication(carrier.id,{expected_digest:carrier.request_digest})
  await turn('先发这条楼中楼',async execute=>{
    const [item]=(await execute(tool,{operation:'list'})).items
    for(const [key,value] of Object.entries(target))assert.equal(item[key],value)
    const promote=()=>execute(tool,{...request,action_id:sub.id})
    const permit=sub_reply=>update('tieba',v=>({...v,tieba:{...v.tieba,permissions:{...v.tieba.permissions,sub_reply}}}))
    permit(false)
    await assert.rejects(promote(),/楼中楼/)
    permit(true)
    assert.equal((await promote()).changed,true)
    assert.equal((await promote()).changed,false)
    assert.deepEqual(social.outbox.get(sub.id).target,target)
  })
  const object=properties=>({type:'object',additionalProperties:false,properties,required:Object.keys(properties)})
  const tool_spec={name:'select_only',description:'唯一候选才返回序号',inputSchema:object({queue:{type:'string'}}),
    outputSchema:object({choice:{type:'integer'}}),fixtures:[{input:{queue:'[]'},expected:{choice:0}},
      {input:{queue:'[{"choice":1}]'},expected:{choice:1}}]}
  const build={operation:'build',catalog_module:'tieba',reason:'合成选择',tool_spec,input:{},tieba_priority:[sub.id]}
  for(const text of ['他说“优先发这个”','不要插队','为什么不能插队？'])
    await turn(text,async execute=>{await assert.rejects(execute('companion_workflow',build),/明确的优先发送指令/)})
  await turn('优先发唯一符合条件的回复',async execute=>{
    const check=value=>execute('companion_workflow',{...build,...value})
    await assert.rejects(check({input:{queue:'伪造队列'}}),/宿主填充/)
    await assert.rejects(check({tool_spec:{...tool_spec,access:{save_result:true}}}),/离线计算/)
    await assert.rejects(check({tieba_priority:[sub.id,sub.id]}),/不重复/)
    await assert.rejects(check({tieba_priority:[draft.action.id]}),/候选/)
    await assert.rejects(check({tieba_priority:[last.action.id]}),/候选/)
  })
  const binding={account_uid:'100',ids:[sub.id]},queue=core._readTiebaQueue(binding)
  assert.doesNotMatch(queue,/action:|approval|lease_token/)
  const apply=(choice,event_id='synthetic')=>core._applyTiebaQueue({binding,queue,choice,event_id})
  assert.throws(()=>core._readTiebaQueue({...binding,account_uid:'200'}),/账号/)
  assert.throws(()=>apply(2),/选择结果/)
  assert.equal(apply(0).status,'no_match')
  assert.throws(()=>apply(1),/已经处理/)
  update('tieba',v=>({...v,tieba:{...v.tieba,permissions:{...v.tieba.permissions,sub_reply:false}}}))
  assert.throws(()=>apply(1,'revoked'),/楼中楼/)
  social.outbox.cancel(sub.id,{expected_digest:sub.request_digest,reason:'模拟开发期间原任务取消'})
  assert.throws(()=>apply(1,'stale'),/候选/)
  assert.equal(social.outbox.get(draft.action.id).status,'draft')
  assert.equal(network,0)
  console.log('PASS fixed owner window: priority ahead of earlier replies and topics, cooldown, scope, idempotence, no replay, zero real sends')
}finally{
  await core?.close()
  fixture?.dispose()
  store?.close()
  globalThis.fetch=original
  fs.rmSync(root,{recursive:true,force:true})
}
