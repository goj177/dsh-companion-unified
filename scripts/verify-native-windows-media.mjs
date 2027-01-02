import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import {NativeResources,windowsMediaTools} from '../native/resources.mjs'
import {NativeStore} from '../native/store.mjs'
import {NativeAssets} from '../native/assets.mjs'
import {NativeQQMedia} from '../native/qq-media.mjs'

const tools=windowsMediaTools('D:\\用户\\companion-runtime','ffprobe',{ProgramFiles:'C:\\Program Files',Path:';.;relative;C:tmp;\\\\server\\bin;"E:/视频 工具/bin/";F:\\tools'})
assert.deepEqual(tools,['D:\\用户\\companion-runtime\\bin\\ffprobe.exe','C:\\Program Files\\ffmpeg\\bin\\ffprobe.exe','E:\\视频 工具\\bin\\ffprobe.exe','F:\\tools\\ffprobe.exe'])
const temp=fs.mkdtempSync(path.join(fs.realpathSync(os.tmpdir()),'QQ 图片-'))
const png=Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVQIHWP4z8DwHwAFgAI/ScLbtAAAAABJRU5ErkJggg==','base64')
let store,resources
try{
  const runtime=path.join(temp,'runtime'),cache=path.join(temp,'cache'),bindings=path.join(runtime,'bindings')
  fs.mkdirSync(bindings,{recursive:true,mode:0o700});fs.mkdirSync(cache)
  fs.writeFileSync(path.join(cache,'图片.png'),png)
  const file=path.join(bindings,'qq-media.json'),url='ws://127.0.0.1:3001'
  const bind=dirs=>fs.writeFileSync(file,JSON.stringify({schema_id:'companion.qq_image_cache_binding',schema_version:2,bridge_url:url,roots:dirs.map(bridge_root=>({cache_root:cache,bridge_root}))}),{mode:0o600})
  store=new NativeStore({file:path.join(temp,'data','companion.sqlite'),create:true})
  store.putDocument({id:'qq',type:'platform_settings',value:{platform:'qq',enabled:true,qq:{transport:{mode:'forward',url}}}})
  bind(['D:\\我的 QQ\\Pic','d:/我的 QQ/PIC/Child'])
  resources=new NativeResources({store,runtime_root:runtime})
  assert.equal(resources.qq_cache_state,'invalid');resources.close()
  bind(['D:\\我的 QQ\\Pic','/container/pic'])
  resources=new NativeResources({store,runtime_root:runtime})
  assert.equal(resources.qq_cache_state,'bound')
  const read=bridge_file=>resources.qqBridgeCacheReader({bridge_file,kind:'image',max_bytes:1024})
  for(const name of ['D:\\我的 QQ\\Pic\\图片.png','d:/我的 QQ/PIC/图片.png','/container/pic/图片.png'])assert.deepEqual(read(name).bytes,png)
  for(const name of ['D:\\我的 QQ\\Pic2\\图片.png','D:/我的 QQ/Pic/../图片.png','D:/我的 QQ/Pic/NUL','D:/我的 QQ/Pic/图片.png:stream','\\\\server\\share\\图片.png','D:/我的 QQ/Pic/图片.png.','/container/pic/../图片.png'])assert.throws(()=>read(name))
  const assets=new NativeAssets({store}),media=new NativeQQMedia({store,assets,bridge_cache_reader:resources.qqBridgeCacheReader,download:async()=>assert.fail()})
  let calls=0
  const bridgeFile='D:\\我的 QQ\\Pic\\图片.png'
  const options={settings:{inbound_file_max_bytes:1024},call:async action=>{calls++;assert.equal(action,'get_image');return {file:bridgeFile}}}
  const image=await media.resolve({kind:'image',file:'token.png'},options)
  assert.deepEqual(assets.read(image.asset_ref).bytes,png)
  await assert.rejects(media.resolve({kind:'image',file:bridgeFile},options))
  assert.equal(calls,1)
  console.log('Windows media discovery, OneBot bindings and image read passed on '+process.platform)
}finally{
  resources?.close();store?.close();fs.rmSync(temp,{recursive:true,force:true})
}
