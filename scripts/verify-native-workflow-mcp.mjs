import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import {EventEmitter} from 'node:events'
import {PassThrough} from 'node:stream'
import {NativeWorkflowMcp} from '../native/workflow-mcp.mjs'

const image = `sha256:${'a'.repeat(64)}`
const otherImage = `sha256:${'b'.repeat(64)}`
const privateRoot = fs.mkdtempSync(path.join(fs.realpathSync(os.tmpdir()), 'oujingjing-mcp-test-'))
const source = '// fixture source retained as an artifact and never executed by this test\n'
const trace = []
const requests = []
const behavior = {schemaError: false, resultError: false, nontext: false, unsolicited: false, stall: false, cleanupError: false,
  createError: false, imageVolumes: null, invalidInput: 'tool_error', protocolVersion: '2025-11-25'}

class FakeChild extends EventEmitter {
  constructor() {
    super()
    this.stdin = new PassThrough()
    this.stdout = new PassThrough()
    this.stderr = new PassThrough()
    this.finished = false
  }

  finish(code) {
    if (this.finished) return
    this.finished = true
    this.stdin.destroy()
    this.stdout.end()
    this.stderr.end()
    this.emit('close', code)
  }

  kill(signal) {
    assert.equal(signal, 'SIGKILL')
    queueMicrotask(() => this.finish(null))
    return true
  }
}

function expectedFixture({before, after}) {
  const split = text => text ? text.split(/\r\n|\r|\n/) : []
  const changes = (left, right) => {
    const remaining = split(right)
    const result = []
    for (const line of split(left)) {
      const same = remaining.indexOf(line)
      if (same === -1) result.push(line)
      else remaining.splice(same, 1)
    }
    return result
  }
  return {removed: changes(before, after), added: changes(after, before)}
}

function spawnProcess(command, args, options) {
  const child = new FakeChild()
  trace.push({command, args, options})
  const verb = args[2]
  assert.equal(command, '/opt/test/bin/docker')
  assert.equal(args[0], '--host=unix:///var/run/docker.sock')
  assert.match(args[1], /^--config=.+\/\.docker$/)
  assert.deepEqual(Object.keys(options.env).sort(), ['HOME', 'LANG', 'PATH'])
  assert.equal(options.shell, false)
  if (verb !== 'start') {
    queueMicrotask(() => {
      const create = verb === 'create'
      if (verb === 'image') {
        assert.ok(args[5].includes('index .Config "Volumes"'), 'allow a Docker image to omit its Volumes field')
        child.stdout.write(`${JSON.stringify({id: args.at(-1), volumes: behavior.imageVolumes})}\n`)
      }
      if (create && !behavior.createError) child.stdout.write(`${'e'.repeat(64)}\n`)
      if (verb === 'rm' && behavior.createError && !behavior.cleanupError) child.stderr.write(`Error response from daemon: No such container: ${args.at(-1)}\n`)
      child.finish(behavior.cleanupError && verb === 'rm' || behavior.createError && ['create', 'rm'].includes(verb) ? 1 : 0)
    })
    return child
  }
  let data = ''
  child.stdin.on('data', chunk => {
    data += chunk.toString('utf8')
    let next
    while ((next = data.indexOf('\n')) !== -1) {
      const message = JSON.parse(data.slice(0, next))
      data = data.slice(next + 1)
      requests.push(message)
      const {method, id, params} = message
      if (method === 'notifications/initialized') continue
      if (behavior.stall) continue
      if (behavior.unsolicited) {
        child.stdout.write('{"jsonrpc":"2.0","id":77,"method":"sampling/createMessage"}\n')
        continue
      }
      let result
      if (method === 'initialize') {
        assert.equal(params.protocolVersion, '2025-11-25')
        result = {protocolVersion: behavior.protocolVersion, capabilities: {tools: {}}, serverInfo: {name: 'fixture', version: '1'}}
      }
      if (method === 'tools/list') result = {tools: [{name: 'compare_thread_text', inputSchema: {type: 'object',
        properties: {before: {type: 'string'}, after: {type: 'string'}}, required: ['before', 'after'], additionalProperties: behavior.schemaError}}]}
      if (method === 'tools/call') {
        assert.equal(params.name, 'compare_thread_text')
        if (!Object.hasOwn(params.arguments, 'after')) {
          if (behavior.invalidInput === 'protocol_error') {
            child.stdout.write(`${JSON.stringify({jsonrpc: '2.0', id, error: {code: -32602, message: 'Missing after'}})}\n`)
            continue
          }
          result = behavior.invalidInput === 'tool_error' ? {isError: true, content: [{type: 'text', text: 'Missing after'}]} :
            {structuredContent: {removed: [], added: []}}
        } else {
          const value = behavior.resultError ? {removed: ['invented'], added: []} : expectedFixture(params.arguments)
          result = behavior.nontext ? {content: [{type: 'image', data: 'unused'}]} : id % 2 ? {structuredContent: value} :
            {content: [{type: 'text', text: JSON.stringify(value)}]}
        }
      }
      assert.ok(result, method)
      const wire = Buffer.from(`${JSON.stringify({jsonrpc: '2.0', id, result})}\n`)
      const split = wire.findIndex(byte => byte >= 128)
      if (split !== -1) {
        child.stdout.write(wire.subarray(0, split + 1))
        child.stdout.write(wire.subarray(split + 1))
      } else child.stdout.write(wire)
    }
  })
  return child
}

function make(overrides = {}) {
  return new NativeWorkflowMcp({artifactDirectory: path.join(privateRoot, 'artifacts'), docker: '/opt/test/bin/docker', image,
    spawnProcess, timeoutMs: 200, cleanupTimeoutMs: 200, ...overrides})
}

try {
  if(process.platform==='darwin'&&fs.existsSync('/Applications/OrbStack.app/Contents/MacOS/xbin/docker-tools')){
    const home=process.env.HOME,commands=[],bin='/Applications/OrbStack.app/Contents/MacOS'
    try{
      process.env.HOME=privateRoot
      const socket=path.join(privateRoot,'.orbstack/run/docker.sock')
      const simulated=make({docker:path.join(bin,'xbin/docker-tools'),socket,spawnProcess(command,args,options){
        commands.push([command,args[0],options.shell])
        const child=new FakeChild()
        queueMicrotask(()=>{
          if(args[2]==='image')child.stdout.write(JSON.stringify({id:image,volumes:null}))
          child.finish(0)
        })
        return child
      }})
      await simulated.preflight()
      assert.equal(commands.length,1)
      assert.equal(commands[0][1],'--host=unix://'+socket)
      await simulated.preflight({startOrbStack:true})
      assert.deepEqual(commands[1],[path.join(bin,'bin/orbctl'),'start',false])
      assert.deepEqual(commands[2],commands[0])
      await assert.rejects(make({socket}).preflight({startOrbStack:true}),{code:'mcp_sandbox_unavailable'})
    }finally{process.env.HOME=home}
  }
  const mcp = make()
  const {digest} = await mcp.stage({taskId: 'task:origin', source})
  assert.match(digest, /^[a-f0-9]{64}$/)
  assert.deepEqual(await mcp.stage({taskId: 'task:another', source}), {digest})
  assert.equal(trace.length, 0, 'staging performs no Docker calls')
  const input = {digest, before: '甲\n保留\n重复\n重复\n尾', after: '乙\n保留\n重复\n尾'}
  await assert.rejects(mcp.call(input), {code: 'mcp_artifact_unverified'})
  await assert.rejects(mcp.verify({digest: '../../outside'}), {code: 'mcp_artifact_invalid'})
  await assert.rejects(make({docker: 'docker'}).verify({digest}), {code: 'mcp_sandbox_unavailable'})
  await assert.rejects(make({image: 'node:latest'}).verify({digest}), {code: 'mcp_sandbox_unavailable'})
  assert.equal(trace.length, 0, 'bad or unverified inputs never start the container')
  behavior.imageVolumes = {'/unexpected': {}}
  await assert.rejects(mcp.verify({digest}), {code: 'mcp_sandbox_unavailable'})
  assert.equal(trace.length, 1, 'declared volumes are rejected before container creation')
  behavior.imageVolumes = null

  const receipt = await mcp.verify({digest})
  assert.ok(receipt.fixtures >= 5)
  assert.equal(receipt.digest, digest)
  assert.equal(receipt.tool, 'compare_thread_text')
  assert.equal(requests.filter(row => row.method === 'tools/call').length, receipt.fixtures)
  assert.deepEqual(requests.find(row => row.method === 'tools/call').params.arguments, {before: ''})
  assert.ok(requests.every(row => row.params?.arguments?.before !== input.before), 'verification only supplies fixtures')
  const created = trace.find(row => row.args[2] === 'create')
  for (const arg of ['--pull=never', '--network=none', '--read-only', '--cap-drop=ALL', '--security-opt=no-new-privileges=true',
    '--user=65534:65534', '--log-driver=none', '--permission', '--allow-fs-read=/artifact/server.mjs', image]) assert.ok(created.args.includes(arg), arg)
  assert.deepEqual(created.args.filter(arg => arg.startsWith('--mount=')),
    [`--mount=type=bind,src=${path.join(mcp.artifactDirectory, `${digest}.mjs`)},dst=/artifact/server.mjs,readonly`])
  assert.ok(trace.some(row => row.args[2] === 'rm' && row.args[3] === '--force'))

  const afterRestart = make()
  assert.deepEqual(await afterRestart.call(input), {removed: ['甲', '重复'], added: ['乙']})
  await assert.rejects(make({image: otherImage}).call(input), {code: 'mcp_artifact_unverified'})
  await assert.rejects(mcp.call({...input, before: 'x'.repeat(128 * 1024)}), {code: 'mcp_input_invalid'})

  behavior.invalidInput = 'protocol_error'
  behavior.protocolVersion = '2025-03-26'
  assert.deepEqual(await mcp.verify({digest}), receipt)
  behavior.protocolVersion = '2099-01-01'
  await assert.rejects(mcp.verify({digest}), {code: 'mcp_protocol_invalid'})
  behavior.protocolVersion = '2025-11-25'
  behavior.invalidInput = 'accepted'
  await assert.rejects(mcp.verify({digest}), {code: 'mcp_protocol_invalid'})
  behavior.invalidInput = 'tool_error'
  behavior.schemaError = true
  await assert.rejects(mcp.verify({digest}), {code: 'mcp_protocol_invalid'})
  behavior.schemaError = false
  behavior.resultError = true
  await assert.rejects(mcp.call(input), {code: 'mcp_result_invalid'})
  behavior.resultError = false
  behavior.nontext = true
  await assert.rejects(mcp.call(input), {code: 'mcp_protocol_invalid'})
  behavior.nontext = false
  behavior.unsolicited = true
  await assert.rejects(mcp.call(input), {code: 'mcp_protocol_invalid'})
  behavior.unsolicited = false
  behavior.stall = true
  await assert.rejects(make({timeoutMs: 20}).call(input), {code: 'mcp_timeout'})
  const cancel = new AbortController()
  const pending = mcp.call({...input, signal: cancel.signal})
  setTimeout(() => cancel.abort(), 10)
  await assert.rejects(pending, {code: 'mcp_cancelled'})
  behavior.stall = false
  behavior.cleanupError = true
  await assert.rejects(mcp.call(input), {code: 'mcp_sandbox_cleanup_failed'})
  behavior.cleanupError = false
  behavior.createError = true
  await assert.rejects(mcp.call(input), {code: 'mcp_sandbox_unavailable'})
  behavior.createError = false
  const artifact = path.join(mcp.artifactDirectory, `${digest}.mjs`)
  fs.chmodSync(artifact, 0o600)
  fs.writeFileSync(artifact, 'tampered')
  fs.chmodSync(artifact, 0o444)
  await assert.rejects(mcp.call(input), {code: 'mcp_artifact_invalid'})
  assert.equal(trace.filter(row => row.args[2] === 'create').length, trace.filter(row => row.args[2] === 'rm').length)
  console.log('Native workflow MCP protocol, artifact integrity, isolation arguments, receipt and cleanup passed (fake Docker).')
} finally {
  fs.rmSync(privateRoot, {recursive: true, force: true})
}
