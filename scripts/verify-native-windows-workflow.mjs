import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import os from 'node:os'
import {NativeWorkflowMcp,windowsDockerOptions} from '../native/workflow-mcp.mjs'
const docker='C:\\Program Files\\Docker\\Docker\\resources\\bin\\docker.exe'
const socket='npipe:////./pipe/docker_engine',config='D:\\助手\\配置\\.docker'
const {common,options}=windowsDockerOptions(docker,socket,config,'C:\\Windows')
assert.deepEqual(common,['--host='+socket,'--config='+config])
assert.equal(options.shell,false);assert.equal(options.windowsHide,true)
assert.equal(options.env.PATH,'C:\\Windows\\System32')
assert.equal(options.env.DOCKER_HOST,undefined)
for(const url of ['tcp://127.0.0.1:2375','npipe:////remote/pipe/docker_engine','npipe:////./pipe/other'])assert.throws(()=>windowsDockerOptions(docker,url,config,'C:\\Windows'))
assert.throws(()=>windowsDockerOptions('docker.exe',socket,config,'C:\\Windows'))
const root=fs.mkdtempSync(path.join(fs.realpathSync(os.tmpdir()),'组件 QA-'))
try{
  const mcp=new NativeWorkflowMcp({artifactDirectory:path.join(root,'工作目录'),docker,image:'sha256:'+'a'.repeat(64)})
  const source='// offline artifact'
  const {digest}=await mcp.stage({taskId:'local',source})
  await mcp.stage({taskId:'local',source})
  const {file,directory}=mcp.artifact(digest)
  if(process.platform==='win32')mcp.runtime(directory)
  fs.chmodSync(file,0o600)
  assert.throws(()=>mcp.artifact(digest))
  console.log('Docker Desktop options and read-only artifacts passed on '+process.platform)
}finally{fs.rmSync(root,{force:true,recursive:true})}
