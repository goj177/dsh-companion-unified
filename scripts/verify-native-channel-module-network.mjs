import assert from 'node:assert/strict'
import {mkdtempSync,realpathSync,rmSync} from 'node:fs'
import {tmpdir} from 'node:os'
import {join} from 'node:path'
import {NativeStore} from '../native/store.mjs'
import {initNativeDefaults} from '../native/defaults.mjs'
import {NativeChannelModules,nativeModuleEnabled,nativeModuleInstalled} from '../native/channel-modules.mjs'
import {NativeQQ} from '../native/qq.mjs'
import {NativeMemoryRuntime} from '../native/memory-runtime.mjs'
import {NativeTieba} from '../native/tieba.mjs'
import {NativeBilibili} from '../native/bilibili.mjs'

const root=mkdtempSync(join(realpathSync(tmpdir()),'companion-channel-module-network-'))
let clock=1_780_000_000_000
const now=()=>clock
const store=new NativeStore({file:join(root,'fixture.sqlite'),create:true,now})
const priorFetch=globalThis.fetch
const calls=[]
globalThis.fetch=()=>{throw new Error('Fixture forbids real HTTP')}
const saved=new Map()
const credentials=async ref=>saved.get(ref)
credentials.save=async(ref,value)=>saved.set(ref,value)
const owner={platform:'harness',conversation_id:'local-settings',owner_authorized:true,local_settings:true}
const modules=new NativeChannelModules({store})
const change=(id,operation)=>modules.change({id,operation,expected_revision:modules.list().find(item=>item.id===id).revision})
const setPlatform=(id,patch)=>{
  const document=store.getDocument(id)
  return store.putDocument({id:document.id,type:document.type,expected_revision:document.revision,value:{...document.value,...patch(document.value)}})
}
const packet=()=>({post_type:'message',message_type:'private',message_id:'6001',self_id:'789',user_id:'456',raw_message:'合成来信'})
const json=data=>Response.json(data)
const transport={connected:false,start(){calls.push('qq:start');this.connected=true},stop(){this.connected=false},
  async call(action){calls.push('qq:'+action);return {status:'ok',retcode:0,data:{user_id:'789',nickname:'合成QQ账号'}}}}
const qq=new NativeQQ({store,now,memory_runtime:new NativeMemoryRuntime({store,now}),credentials,connection_factory:()=>transport,
  session_controller:{create(){throw new Error('Unexpected QQ session')},resume(){throw new Error('Unexpected QQ session')},
    prompt(){throw new Error('Unexpected QQ turn')}}})
const tieba=new NativeTieba({store,credentials,now,fetcher(url){
  const path=new URL(url).pathname;calls.push('tieba:'+path)
  if(path==='/dc/common/tbs')return json({is_login:'1',tbs:'test-only-tbs'})
  if(path==='/mo/q/newmoindex')return json({data:{id:'1234',name:'合成贴吧账号'}})
  throw new Error('Unexpected synthetic Tieba route')
}})
const bili=new NativeBilibili({store,credentials,now,qr_render:async()=> 'data:image/png;base64,AA==',
  websocket_factory(){throw new Error('Unexpected Bilibili websocket')},fetcher(url){
    clock+=500
    const path=new URL(url).pathname;calls.push('bilibili:'+path)
    if(path.endsWith('/generate'))return json({code:0,data:{url:'https://passport.bilibili.com/h5/login',qrcode_key:'fixture-key'}})
    if(path.endsWith('/poll'))return new Response('{"code":0,"data":{"code":0}}',{headers:[
      ['set-cookie','SESSDATA=fixture; Path=/'],['set-cookie','bili_jct='+'a'.repeat(32)+'; Path=/'],['set-cookie','DedeUserID=12345; Path=/'],
    ]})
    if(path==='/x/web-interface/nav')return json({code:0,data:{isLogin:true,mid:'12345',uname:'合成B站账号'}})
    if(path==='/x/web-interface/popular')return json({code:0,data:{list:[]}})
    throw new Error('Unexpected synthetic Bilibili route')
  }})

try{
  initNativeDefaults(store,{now:clock,optionalModules:true})
  setPlatform('tieba',value=>({tieba:{...value.tieba,bars:['合成吧'],requests:{...value.tieba.requests,gap_ms:0}}}))
  setPlatform('bilibili',value=>({bilibili:{...value.bilibili,risk:{...value.bilibili.risk,min_gap_ms:0}}}))
  saved.set('fixture:qq',{access_token:'fixture'})
  setPlatform('qq',value=>({qq:{...value.qq,transport:{...value.qq.transport,credential_ref:'fixture:qq'}}}))
  await assert.rejects(qq.login({operation:'start'}),/尚未安装/)
  assert.equal((await qq.start()).connected,false)
  assert.deepEqual(await qq.receive(packet()),{accepted:false,reason:'channel_disabled'})
  await assert.rejects(tieba.login({operation:'import_cookie',cookie_header:'BDUSS=fixture'},owner),/尚未安装/)
  await assert.rejects(tieba.inspectOfficialPage(owner),/尚未安装/)
  await assert.rejects(tieba.resume({official_check_completed:true},owner),/尚未安装/)
  await assert.rejects(bili.login({operation:'start'}),/尚未安装/)
  await assert.rejects(bili.startLive(),/尚未安装/)
  await assert.rejects(bili.pollInbox({force:true}),/尚未安装/)
  assert.deepEqual(calls,[])

  for(const id of ['qq','tieba','bilibili']){
    change(id,'install')
    assert.equal(nativeModuleInstalled(store,id),true)
    assert.equal(nativeModuleEnabled(store,id),true)
    assert.equal(store.getDocument(id).value.enabled,true)
  }
  const configuredQQ=await qq.login({operation:'start'})
  assert.equal(configuredQQ.status,'waiting')
  assert.equal((await qq.start()).connected,true)
  assert.equal((await tieba.login({operation:'import_cookie',cookie_header:'BDUSS=fixture'},owner)).status,'confirmed')
  const configuredBili=await bili.login({operation:'start'})
  clock+=2_100
  assert.equal((await bili.login({operation:'poll',login_id:configuredBili.login_id})).status,'confirmed')
  assert.equal((await tieba.whoami()).authenticated,true)
  assert.deepEqual((await bili.feed({mode:'popular'})).items,[])
  const pausedCalls=calls.length
  let release
  bili.httpQueue=new Promise(resolve=>{release=resolve})
  const waitingRead=bili.feed({mode:'popular'})
  const rejectedRead=assert.rejects(waitingRead,/尚未安装/)
  try{
    await new Promise(resolve=>setImmediate(resolve))
    for(const id of ['qq','tieba','bilibili'])change(id,'uninstall')
  }finally{release()}
  await rejectedRead
  assert.deepEqual(await qq.receive(packet()),{accepted:false,reason:'channel_disabled'})
  await qq.flush()
  await assert.rejects(tieba.directContacts({},owner),/尚未安装/)
  await assert.rejects(bili.startLive(),/尚未安装/)
  await assert.rejects(qq.login({operation:'start'}),/尚未安装/)
  await assert.rejects(tieba.resume({official_check_completed:true},owner),/尚未安装/)
  await assert.rejects(bili.login({operation:'poll',login_id:configuredBili.login_id}),/尚未安装/)
  assert.equal(calls.length,pausedCalls)
  for(const id of ['qq','tieba','bilibili']){
    assert.equal(nativeModuleInstalled(store,id),false)
    assert.equal(nativeModuleEnabled(store,id),false)
    assert.equal(store.getDocument(id).value.enabled,false)
  }
  const refs={
    tieba:store.getDocument('tieba').value.credential_ref,
    bilibili:store.getDocument('bilibili').value.credential_ref,
    qq:store.getDocument('qq').value.qq.transport.credential_ref,
  }
  assert.deepEqual(Object.values(refs).map(ref=>saved.has(ref)),[true,true,true])
  await qq.stop()
  for(const id of ['qq','tieba','bilibili'])change(id,'install')
  assert.equal((await qq.start()).connected,true)
  assert.equal((await tieba.whoami()).authenticated,true)
  assert.deepEqual((await bili.feed({mode:'popular'})).items,[])
  assert.ok(calls.slice(pausedCalls).every(call=>!call.includes('qrcode')),'reinstallation reuses saved authentication')
  console.log('PASS channel module network gates: install immediately enables, uninstall cancels waiting work, login and transport stay offline until installed, reinstalls reuse credentials')
}finally{
  await qq.stop()
  tieba.close()
  bili.close()
  store.close()
  globalThis.fetch=priorFetch
  rmSync(root,{recursive:true,force:true})
}
