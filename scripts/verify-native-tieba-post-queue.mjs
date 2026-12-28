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
  update('activity',v=>({...v,enabled:true,idle:{...v.idle,enabled:false}}))
  fixture=createNativeCoreSdkFixture({now,script:async ctx=>{await check(ctx);return {text:'合成验证完成'}}})
  const register=fixture.ctx.tools.register
  fixture.ctx.tools.register=(def,options)=>{if(def.name===tool)available=options.when;return register(def,options)}
  core=createNativeCore(fixture.ctx,{store,sdk:fixture.sdk,now,schedule:false,audit_only:false,runtime_root:path.join(root,'runtime'),fetcher:offline})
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
  await turn('伪造的优先发送指令',async execute=>{
    await assert.rejects(execute(tool,request),/主人|授权/)
  },{kind:'plugin:companion-tieba'})
  await turn('刚才活动公告那篇优先发',async execute=>{
    const list=async()=>(await execute(tool,{operation:'list'})).items
    const queued=await list()
    assert.deepEqual(queued.map(row=>row.title),['普通主题','活动公告'])
    assert.doesNotMatch(JSON.stringify(queued),/原稿|approval_token|lease_token/)
    await assert.rejects(execute(tool,{operation:'prioritize'}),/action_id/)
    await assert.rejects(execute(tool,{...request,owner_authorized:true}),/权限/)
    await assert.rejects(execute(tool,{...request,action_id:reply.action.id}),/主题帖/)
    await assert.rejects(execute(tool,{...request,action_id:draft.action.id}),/draft/)
    allowPosts(false)
    await assert.rejects(execute(tool,request),/关闭/)
    allowPosts(true)
    const result=await execute(tool,request)
    assert.equal(result.changed,true)
    assert.equal(result.status,'queued')
    assert.equal(result.published,false)
    assert.equal((await execute(tool,request)).changed,false)
    assert.deepEqual((await list()).map(row=>[row.action_id,row.priority]),[[action_id,true],[first.action.id,false]])
    assert.deepEqual(social.outbox.get(action_id,{internal:true}),before)
  })
  let cooldown=true
  tieba.submit=async(action,{mark_network_started})=>{
    if(cooldown){cooldown=false;return {outcome:'not_started',not_before:clock+60000,detail:'模拟冷却'}}
    await mark_network_started()
    writes.push(action.id)
    assert.throws(()=>activity.prioritizeTiebaPost(action.id),/找不到/)
    if(action.id===first.action.id)return {outcome:'unknown',detail:'模拟回执丢失'}
    return {outcome:'confirmed',proof:{source:'server_receipt',accepted:true,server_id:String(1000+writes.length)}}
  }
  assert.equal((await tick()).status,'queued')
  assert.deepEqual(writes,[])
  const delayed=activity.get(second.task.id)
  assert.equal(delayed.not_before,clock+60000)
  await turn('再确认优先活动公告',async execute=>{
    assert.equal((await execute(tool,request)).changed,false)
    assert.equal(activity.get(second.task.id).not_before,delayed.not_before)
  })
  clock+=60000
  assert.equal((await tick()).status,'completed')
  assert.deepEqual(writes,[action_id])
  assert.equal((await tick()).status,'completed')
  assert.equal((await tick()).status,'unknown')
  await turn('核对原稿',async execute=>{
    await assert.rejects(execute(tool,request),/confirmed/)
    await assert.rejects(execute(tool,{...request,action_id:first.action.id}),/unknown/)
    assert.deepEqual((await execute(tool,{operation:'list'})).items,[])
  })
  assert.deepEqual(writes,[action_id,reply.action.id,first.action.id])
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
