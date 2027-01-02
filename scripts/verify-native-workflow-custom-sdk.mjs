import assert from 'node:assert/strict'
import {spawn} from 'node:child_process'
import {createHash} from 'node:crypto'
import fs from 'node:fs'
import {tmpdir} from 'node:os'
import path from 'node:path'
import {fileURLToPath,pathToFileURL} from 'node:url'

const script=fileURLToPath(import.meta.url),repository=path.join(path.dirname(script),'..')
const fixture=process.env.NATIVE_WORKFLOW_CUSTOM_SDK_ROOT
const provider='native-workflow-custom-sdk-fixture',sessionId='workflow-custom-sdk-owner',ownerScope='workflow-custom-sdk-fixture-owner'
const sandbox={docker:process.env.NATIVE_WORKFLOW_SDK_DOCKER,image:process.env.NATIVE_WORKFLOW_SDK_IMAGE,socket:process.env.NATIVE_WORKFLOW_SDK_SOCKET}
assert.ok(sandbox.docker&&sandbox.socket&&/^sha256:[a-f0-9]{64}$/.test(sandbox.image??''),
  'Set NATIVE_WORKFLOW_SDK_DOCKER, NATIVE_WORKFLOW_SDK_IMAGE (immutable image ID) and NATIVE_WORKFLOW_SDK_SOCKET')
const sdk=fixture?await import(pathToFileURL(path.join(process.env.NATIVE_WORKFLOW_SDK_MODULES,'@deepseek-ai/dsh-llm/lib/index.js')).href):{}
const pendingCalls=[],proposedTools=[]
const evidence={networkCalls:0,offlineModelCalls:0,developmentTurns:0,developmentRequests:[],
  exhaustedDevelopmentTurns:0,recoveredTurns:0,sandbox:'docker',tools:[]}

const objectSchema=properties=>({type:'object',properties,required:Object.keys(properties),additionalProperties:false})
const integer={type:'integer'},string={type:'string'}
const privateNotes='OWNER_SYNTHETIC_ASSET_5049'
const inputAsset='asset:'+createHash('sha256').update(privateNotes).digest('hex')
const fixtures=[{
  spec:{name:'inventory_available_count',description:'从合成库存总数扣除已预留数量。',
    inputSchema:objectSchema({total:integer,reserved:integer}),outputSchema:objectSchema({available:integer}),
    fixtures:[{input:{total:7,reserved:2},expected:{available:5}},
      {input:{total:12,reserved:12},expected:{available:0}}]},
  exampleInput:{total:467381,reserved:233107},expected:{available:234274},privateInputMarker:'467381',
  exhaustInitialBudget:true,
  compute:({total,reserved})=>({available:total-reserved}),
},{
  spec:{name:'normalize_inventory_label',description:'将合成库存标签两端及内部的空白规范化。',
    inputSchema:objectSchema({label:string,notes:string}),outputSchema:objectSchema({normalized:string}),
    fixtures:[{input:{label:'  blue   box  ',notes:'synthetic one'},expected:{normalized:'blue box synthetic one'}},
      {input:{label:'ready',notes:'synthetic two'},expected:{normalized:'ready synthetic two'}}],
    access:{reads:[{kind:'text_asset',id:inputAsset,input_field:'notes'}],save_result:true}},
  exampleInput:{label:'  INVOCATION_ONLY_LABEL_8409    test  '},
  expected:{normalized:'INVOCATION_ONLY_LABEL_8409 test '+privateNotes},privateInputMarker:'INVOCATION_ONLY_LABEL_8409',
  compute:({label,notes})=>({normalized:(label+' '+notes).trim().replace(/\s+/g,' ')}),
},{
  spec:{name:'extract_public_title',description:'从公开网页的文本中读取页面标题。',
    inputSchema:objectSchema({page:string}),outputSchema:objectSchema({title:string}),
    fixtures:[{input:{page:'<title>First</title>'},expected:{title:'First'}},
      {input:{page:'<title>Second</title>'},expected:{title:'Second'}}],
    access:{reads:[{kind:'public_https',id:'https://example.com/',input_field:'page'}]}},
  exampleInput:{},expected:{title:'Example Domain'},privateInputMarker:'https://example.com/',
  automatic:true,compute:({page})=>({title:page.match(/<title>([^<]*)/i)?.[1]??''}),
},{
  spec:{name:'select_repeated_word',description:'从 queue JSON 数组中找出 preview 恰好包含两次 word 的唯一条目，返回 choice，否则为零。',
    inputSchema:objectSchema({queue:string,word:string}),outputSchema:objectSchema({choice:integer}),
    fixtures:[{input:{queue:'[{"choice":1,"preview":"aa"}]',word:'a'},expected:{choice:1}},
      {input:{queue:'[{"choice":1,"preview":"b"}]',word:'a'},expected:{choice:0}}]},
  priority:true,automatic:true,exampleInput:{word:'合成关键词'},privateInputMarker:'QUEUE_FIXTURE_BODY',
  expected:{choice:2},compute:({queue,word})=>{
    const matches=JSON.parse(queue).filter(row=>row.preview?.split(word).length===3)
    return {choice:matches.length===1?matches[0].choice:0}
  },
}]

function syntheticMcpSource({spec,compute}){
  const {name,description,inputSchema,outputSchema}=spec
  return `import {createInterface} from 'node:readline'
const tool=${JSON.stringify({name,description,inputSchema,outputSchema})}
const compute=${String(compute)}
const protocols=['2024-11-05','2025-03-26','2025-06-18','2025-11-25']
function reply({method,params}){
  if(method==='initialize'){
    const protocolVersion=protocols.includes(params?.protocolVersion)?params.protocolVersion:protocols.at(-1)
    return {result:{protocolVersion,capabilities:{tools:{}},serverInfo:{name:tool.name,version:'1.0.0'}}}
  }
  if(method==='ping')return {result:{}}
  if(method==='tools/list')return {result:{tools:[tool]}}
  if(method!=='tools/call')return {error:{code:-32601,message:'Unknown method'}}
  const input=params?.arguments
  const fields=Object.entries(tool.inputSchema.properties)
  if(params?.name!==tool.name||!input||Array.isArray(input)||typeof input!=='object'||Object.keys(input).length!==fields.length||
    fields.some(([key,schema])=>!Object.hasOwn(input,key)||(schema.type==='integer'?!Number.isSafeInteger(input[key]):typeof input[key]!==schema.type)))
    return {error:{code:-32602,message:'Invalid arguments for the declared tool'}}
  const value=compute(input)
  return {result:{structuredContent:value,content:[{type:'text',text:JSON.stringify(value)}]}}
}
for await(const line of createInterface({input:process.stdin,crlfDelay:Infinity})){
  const request=JSON.parse(line)
  if(Object.hasOwn(request,'id'))process.stdout.write(JSON.stringify({jsonrpc:'2.0',id:request.id,...reply(request)})+'\\n')
}`
}

class OfflineModel extends (sdk.LlmAdapter??class{}){
  async listModels(provider){return [{provider,id:'offline',name:'offline'}]}
  async resolveModel(provider,model){return {provider,id:model,name:model}}
  async *stream(request){
    evidence.offlineModelCalls++
    if(request.sessionId.startsWith('companion-development-')){
      const proposal=proposedTools[0],attempt=Number(request.sessionId.split('-').at(-1))
      assert.ok(proposal,'the isolated authoring session must come from a scheduled proposal')
      assert.ok(attempt===1||attempt===2&&proposal.exhaustInitialBudget)
      assert.equal(request.tools?.length??0,0)
      assert.deepEqual(authoringPermissions.get(request.sessionId),{sandbox:'read-only',approval:'never'})
      const prompt=JSON.stringify(request.messages)
      assert.ok(prompt.includes(proposal.spec.name),'the proposed tool name must reach the actual development request')
      assert.ok(!prompt.includes(proposal.privateInputMarker),'the development request must omit the saved invocation input')
      assert.ok(!prompt.includes(inputAsset)&&!prompt.includes(privateNotes),'development sees schema and synthetic fixtures only')
      evidence.developmentTurns++
      evidence.developmentRequests.push({name:proposal.spec.name,attempt,maxTokens:request.maxTokens})
      if(attempt===1&&proposal.exhaustInitialBudget){
        yield {type:'reasoning-delta',index:0,text:'合成推理用完了首轮输出额度。'}
        yield {type:'finish',reason:{kind:'max-tokens'}}
        return
      }
      proposedTools.shift()
      yield {type:'text-delta',index:0,text:'```js\n'+syntheticMcpSource(proposal)+'\n```'}
    }else{
      assert.equal(request.sessionId,sessionId)
      const next=pendingCalls.shift()
      if(next){
        assert.ok(request.tools?.some(item=>item.name==='companion_workflow'))
        next.id='custom-workflow-'+next.args.operation+'-'+evidence.offlineModelCalls
        yield {type:'tool-call-delta',index:0,id:next.id,name:'companion_workflow',argumentsDelta:JSON.stringify(next.args)}
      }else yield {type:'text-delta',index:0,text:'已处理合成工作流。'}
    }
    yield {type:'finish',reason:{kind:'stop'}}
  }
}

const call=(operation,args={})=>({args:{operation,...args}})
const authoringPermissions=new Map()
export const name=provider
export const inject=['llm','systemPrompt','tools','agents','sessions','attachments','agentPresets','workspaceRegistry','agentDefaultModel','sessionPersistence','schedule']

export function apply(ctx){
  assert.ok(fixture&&process.env.HOME===path.join(fixture,'os-home')&&process.env.DSH_HOME===path.join(fixture,'dsh-home'),
    'This fixture requires an isolated DSH profile')
  globalThis.fetch=async()=>{evidence.networkCalls++;throw new Error('Custom MCP SDK fixture forbids external requests')}
  ctx.llm.registerAdapter([provider],new OfflineModel())
  const replies=new Map(),recovered=[],errors=[]
  ctx.on('session/event',(session,event)=>{
    if(session.id!==sessionId&&!session.id.startsWith('companion-development-'))return
    if(session.id.startsWith('companion-development-')){
      const permissions=authoringPermissions.get(session.id)??{}
      if(event.type==='sandbox/mode')permissions.sandbox=event.data.mode
      if(event.type==='approval/policy')permissions.approval=event.data.policy
      if(event.type==='turn/end'&&event.data?.reason?.kind==='max-tokens')evidence.exhaustedDevelopmentTurns++
      authoringPermissions.set(session.id,permissions)
    }
    const message=event.data?.message??event.data
    if(event.type==='turn/end'&&event.data?.reason?.kind==='error')errors.push(event.data.reason.error)
    if(event.type==='tool/result'){
      const callId=message.source?.callId??message.toolCallId
      if(callId)replies.set(callId,message)
      if(message.isError)errors.push(message.content)
    }
    if(session.id===sessionId&&event.type==='user/message'&&message.source?.kind==='plugin:companion-workflow'){
      recovered.push(message.source)
      evidence.recoveredTurns++
    }
  })
  setTimeout(async()=>{
    let store,core
    try{
      await ctx.get('loader')?.await?.()
      const load=file=>import(pathToFileURL(path.join(repository,file+'.mjs')).href)
      await load('host-peers')
      const [{NativeStore},{initNativeDefaults},{createNativeCore}]=await Promise.all(['store','defaults','core'].map(file=>load('native/'+file)))
      store=new NativeStore({file:path.join(fixture,'companion/native.sqlite'),create:true})
      initNativeDefaults(store,{owner:{id:ownerScope,display_name:'合成主人',identities:[]}})
      for(const id of ['activity','qq','tieba','bilibili']){
        const document=store.getDocument(id)
        store.putDocument({id,type:document.type,expected_revision:document.revision,value:{...document.value,enabled:false}})
      }
      core=createNativeCore(ctx,{store,runtime_root:path.join(fixture,'runtime'),audit_only:false,schedule:false,
        workflow:{enabled:true,...sandbox},fetcher:globalThis.fetch})
      await core.start()
      await Promise.allSettled([...core.running])
      const {workflow:flow,session_controller:sessions,activity}=core.services
      core._configureWorkflowControl({expected_revision:0,key:'public_tools',enabled:true})
      const live=process.env.NATIVE_WORKFLOW_WEB_SAMPLE==='1'
      const originalReader=flow.readPublicResource
      flow.readPublicResource=async input=>{
        assert.equal(input.kind,'public_https')
        assert.equal(input.id,'https://example.com/')
        evidence.publicReads=(evidence.publicReads??0)+1
        evidence.realPublicSample=live
        return live?originalReader(input):'<title>Example Domain</title>'
      }
      const registered=core.services.assets.put({kind:'file',media_type:'text/plain',bytes:Buffer.from(privateNotes),visibility:'owner'})
      assert.equal(registered.id,inputAsset)
      assert.equal(core._ownerEntity(),ownerScope)
      const tieba=store.getDocument('tieba')
      store.putDocument({id:tieba.id,type:tieba.type,expected_revision:tieba.revision,value:{...tieba.value,enabled:true,
        tieba:{...tieba.value.tieba,permissions:{...tieba.value.tieba.permissions,reply:true}}}})
      store.upsertPlatformIdentity({namespace:'tieba',platform_uid:'100',entity_id:tieba.value.account_entity_id,role:'account',display_name:'合成账号'})
      const backlog=Array.from({length:5},(_,index)=>activity.enqueueIncoming({
        platform:'tieba',kind:'incoming',trigger:'incoming',idempotency_key:'synthetic-tieba-backlog-'+index,
        target:{thread_id:String(123+index)},body:'隔离测试来信',human:true,
      }).task)
      assert.equal(core._memoryIdle(),true)
      assert.equal(core._workflowIdle(),false)
      await sessions.create({session_id:sessionId,workspace_id:core.workspace_ids.main,platform:'main',purpose:'workflow-native-custom-sdk-fixture'})
      let agent=sessions.get(sessionId)
      function assertIdleCalls(){
        assert.deepEqual(errors,[])
        assert.deepEqual(pendingCalls,[])
      }
      async function send(text,request){
        pendingCalls.push(request)
        agent.followup(sdk.createUserMessage({source:{kind:'user'},content:[{type:'text',text}]}))
        await agent.whenIdle()
        assertIdleCalls()
        return payload(request)
      }
      function payload(request){
        const message=replies.get(request.id)
        assert.ok(message&&message.isError!==true,'official host returned a successful tool result')
        return JSON.parse(message.content.filter(part=>part.type==='text').map(part=>part.text).join(''))
      }
      for(const [index,proposal] of fixtures.entries()){
        proposedTools.push(proposal)
        let candidates
        if(proposal.priority){
          core._configureWorkflowControl({expected_revision:1,key:'offline_tools',enabled:true})
          candidates=['合成关键词','合成关键词，合成关键词'].map((text,i)=>{
            const {action}=core.services.social.outbox.prepare({platform:'tieba',kind:'tieba.reply',
              target:{bar:'合成吧',thread_id:String(400+i)},body:'QUEUE_FIXTURE_BODY '+text,approval:'authorized',idempotency_key:'selector-'+i})
            const {task}=activity.enqueuePublication({platform:'tieba',action_id:action.id})
            activity.activatePublication(task.id,{expected_digest:task.request_digest})
            return action.id
          })
          await send('请自己写工具，优先发唯一提到两次合成关键词的贴吧回帖',call('build',{
            tool_spec:proposal.spec,input:proposal.exampleInput,reason:'筛选唯一两次命中的回复',catalog_module:'tieba',tieba_priority:candidates}))
        }else await send('为这次合成请求开发独立计算工具。',call('build',{
          tool_spec:proposal.spec,input:proposal.exampleInput,reason:'验证固定帖文比较器以外的安全工具'}))
        const [job]=flow.state.listReadyTools({limit:1})
        assert.ok(job,'the official local tool call created a durable authoring job')
        core.activeTurns.add(sessionId)
        try{
          await flow.pulse()
          assert.equal(flow.state.getTool(job.id).status,'pending','the initiating turn still blocks its own job')
        }finally{core.activeTurns.delete(sessionId)}
        await flow.pulse()
        evidence.progressDuringUnrelatedActivity=true
        if(proposal.exhaustInitialBudget){
          const retry=flow.state.getTool(job.id)
          assert.equal(retry.status,'pending',retry.result?.status)
          assert.equal(evidence.exhaustedDevelopmentTurns,1,'the DSH authoring turn exhausted its output tokens')
          assert.equal(retry.attempts,1)
          assert.equal(retry.result?.status,'开发模型用完输出额度，未交付完整源码')
          assert.equal(retry.result?.artifact_id,undefined)
          assert.deepEqual(flow.state.listArtifacts({owner_scope:ownerScope}),[])
          const staging=flow.mcp.artifactDirectory
          const stagedFiles=fs.existsSync(staging)?fs.readdirSync(staging).filter(name=>name.endsWith('.mjs')||name.endsWith('.verified')):[]
          assert.deepEqual(stagedFiles,[],'exhausted reasoning did not stage source or a Docker receipt')
          assert.ok(!flow.state.getContinuation(job.event_id),'the original session cannot resume while development is pending')
          await flow.pulse()
          assert.equal(flow.state.getTool(job.id).attempts,2)
        }
        assert.equal(flow.state.getTool(job.id).status,'completed')
        const artifacts=flow.state.listArtifacts({owner_scope:ownerScope}).filter(item=>item.event_id===job.event_id)
        assert.equal(artifacts.length,1,'one custom tool artifact was registered')
        const [artifact]=artifacts
        assert.equal(artifact.status,proposal.automatic?'approved':'pending')
        assert.equal(artifact.body.verified,true)
        assert.equal(artifact.body.tool,proposal.spec.name)
        if(proposal.spec.access?.save_result){
          assert.deepEqual(artifact.body.access,proposal.spec.access)
          const beforeApproval=await send('查看工具待授权的访问范围。',call('status'))
          assert.ok(beforeApproval.artifacts.find(item=>item.id===artifact.id).requested_permissions.some(label=>label.includes(inputAsset)))
          assert.equal(flow.state.latestToolResult(artifact.id,{owner_scope:ownerScope}),null)
        }
        const proofDir=flow.mcp.artifactDirectory
        const [proofFile]=fs.readdirSync(proofDir).filter(name=>name.startsWith(artifact.body.digest+'.')&&name.endsWith('.verified'))
        assert.ok(proofFile,'the actual Docker backend wrote an immutable verification receipt')
        const proof=JSON.parse(fs.readFileSync(path.join(proofDir,proofFile),'utf8'))
        assert.deepEqual(proof,{digest:artifact.body.digest,image:sandbox.image,tool:proposal.spec.name,
          fixtureVersion:3,fixtures:proposal.spec.fixtures.length+1,spec_digest:artifact.body.contract_digest})
        if(proposal.priority){
          assert.equal(artifact.body.auto_priority,true)
          assert.ok(activity.queuedTiebaPosts().every(item=>!item.priority))
          assert.ok(!JSON.stringify(job.input).includes(proposal.privateInputMarker))
        }else if(proposal.automatic){
          assert.equal(artifact.body.auto_public,true)
          assert.equal(evidence.publicReads??0,0)
        }else{
          await flow.pulse()
          assert.equal(recovered.length,index,'an unapproved custom tool cannot wake the original task')
          await send('允许启用工具 '+artifact.id,call('approve',{artifact_id:artifact.id}))
          assert.equal(flow.state.getArtifact(artifact.id,{owner_scope:ownerScope}).status,'approved')
          assert.equal(recovered.length,index,'approval does not itself invoke code')
        }

        if(index===0){
          await ctx.sessions.flush(agent.session)
          assert.equal((await sessions.dispose({session_id:sessionId})).disposed,true)
          assert.equal(ctx.agents.get(sessionId),undefined)
        }
        const invoke=call('invoke',{artifact_id:artifact.id})
        pendingCalls.push(invoke,call('decide',{decision:'stop',reason:'已得到合成计算结果'}))
        await flow.pulse()
        agent=ctx.agents.get(sessionId)
        assert.ok(agent,'the host used the original persisted session')
        if(index===0)evidence.reopenedDetachedSession=true
        await agent.whenIdle()
        assertIdleCalls()
        assert.equal(recovered.length,index+1)
        assert.equal(recovered[index].event_id,job.event_id)
        const value=payload(invoke)
        assert.equal(value.tool_name,proposal.spec.name)
        assert.deepEqual(value.output,proposal.expected,
          'actual Docker invocation must use the saved input, not a verification fixture')
        assert.equal(value.artifact_id,artifact.id)
        if(proposal.priority){
          assert.equal(value.tieba_priority.action_id,candidates[1])
          assert.equal(value.tieba_priority.published,false)
          assert.equal(value.tieba_priority.status,'queued')
          assert.deepEqual(activity.queuedTiebaPosts().map(item=>[item.action_id,item.priority]),[[candidates[1],true],[candidates[0],false]])
          evidence.priorityVerified=true
        }
        if(proposal.spec.access?.save_result){
          assert.match(value.result_asset_id,/^asset:[a-f0-9]{64}$/)
          const saved=await send('查看这个工具保存的私有结果。',call('read_result',{artifact_id:artifact.id}))
          assert.deepEqual(saved.output,proposal.expected)
          assert.equal(core.services.assets.read(value.result_asset_id).manifest.visibility,'owner')
          evidence.approvedPrivateResourceAndResult=true
        }
        const continuation=flow.state.getContinuation(job.event_id)
        assert.equal(continuation.status,'completed')
        assert.equal(continuation.dispatch_revision,1)
        await ctx.sessions.flush(agent.session)
        const original=flow.state.getEvent(job.event_id)
        assert.equal(await flow.host.checkContinuation(original,continuation),true)
        await flow.pulse()
        assert.equal(recovered.length,index+1,'the original task does not resume twice')
        evidence.tools.push({name:proposal.spec.name,verifiedFixtures:proof.fixtures,explicitApproval:!proposal.automatic,originalReceipt:true,expectedResult:true})
      }
      assert.deepEqual(proposedTools,[])
      assert.deepEqual(backlog.map(task=>activity.get(task.id)),backlog)
      assert.equal(store.db.prepare('SELECT COUNT(*) AS count FROM actions').get().count,backlog.length+4)
      evidence.retainedQueuedTiebaTasks=backlog.length
      assert.equal(evidence.networkCalls,0)
      assert.equal(evidence.tools.length,fixtures.length)
    }catch(error){evidence.error=String(error.stack??error)}
    finally{
      try{await core?.close()}finally{store?.close();evidence.done=true;fs.writeFileSync(path.join(fixture,'evidence.json'),JSON.stringify(evidence)+'\n',{mode:0o600})}
    }
  },250)
}

if(!fixture){
  const resources='/Applications/DeepSeek Harness.app/Contents/Resources'
  const cli=path.join(resources,'runtime/cli/bin/dsh'),modules=path.join(resources,'app.asar/dsh/node_modules')
  assert.ok(fs.existsSync(cli),'installed DSH CLI required')
  const root=fs.mkdtempSync(path.join(fs.realpathSync(tmpdir()),'native-workflow-custom-sdk-'))
  const home=path.join(root,'dsh-home'),osHome=path.join(root,'os-home'),work=path.join(root,'work'),profile=path.join(home,'profiles/web')
  for(const dir of [profile,osHome,work])fs.mkdirSync(dir,{recursive:true})
  fs.writeFileSync(path.join(profile,'package.json'),JSON.stringify({name:provider,private:true,dsh:{profile:{bundles:['@deepseek-ai/dsh-base','@deepseek-ai/dsh-web-app']}}}))
  fs.writeFileSync(path.join(profile,'cordis.yml'),'[]\n')
  const disable=['authorization','deepseek-account','webserver','web-runtime','open-in-app','directory-picker','harness-dev-context','client-hmr']
  const patch=disable.map(id=>`- id: ${id}\n  disabled: true\n`).join('')+
    `- id: agent-default-model\n  config:\n    provider: ${provider}\n    model: offline\n- insert:\n    - id: ${provider}\n      name: ${script}\n`
  fs.writeFileSync(path.join(profile,'cordis.patch.yml'),patch)
  fs.writeFileSync(path.join(home,'AGENTS.md'),'Offline custom MCP fixture. Use only synthetic task data.')
  const log=fs.openSync(path.join(root,'host.log'),'w',0o600)
  const child=spawn(cli,['--profile','web','--host','127.0.0.1','--port','0','--no-open'],{cwd:work,
    env:{PATH:process.env.PATH,LANG:'zh_CN.UTF-8',TMPDIR:root,HOME:osHome,DSH_HOME:home,
      NATIVE_WORKFLOW_WEB_SAMPLE:process.env.NATIVE_WORKFLOW_WEB_SAMPLE??'0',NATIVE_WORKFLOW_CUSTOM_SDK_ROOT:root,NATIVE_WORKFLOW_SDK_MODULES:modules,
      NATIVE_WORKFLOW_SDK_DOCKER:sandbox.docker,NATIVE_WORKFLOW_SDK_IMAGE:sandbox.image,NATIVE_WORKFLOW_SDK_SOCKET:sandbox.socket},stdio:['ignore',log,log]})
  const timeout=setTimeout(()=>child.kill('SIGTERM'),90_000),file=path.join(root,'evidence.json')
  const poll=setInterval(()=>{try{if(JSON.parse(fs.readFileSync(file,'utf8')).done)child.kill('SIGINT')}catch{}},50)
  try{
    await new Promise((resolve,reject)=>{child.once('close',resolve);child.once('error',reject)})
    const result=JSON.parse(fs.readFileSync(file,'utf8'))
    assert.equal(result.error,undefined,result.error)
    assert.equal(result.developmentTurns,5)
    assert.equal(result.exhaustedDevelopmentTurns,1)
    assert.deepEqual(result.developmentRequests,[
      {name:fixtures[0].spec.name,attempt:1,maxTokens:12_288},
      {name:fixtures[0].spec.name,attempt:2,maxTokens:16_384},
      {name:fixtures[1].spec.name,attempt:1,maxTokens:12_288},
      {name:fixtures[2].spec.name,attempt:1,maxTokens:12_288},
      {name:fixtures[3].spec.name,attempt:1,maxTokens:12_288},
    ])
    assert.equal(result.recoveredTurns,4)
    assert.equal(result.priorityVerified,true)
    assert.equal(result.publicReads,1)
    assert.equal(result.reopenedDetachedSession,true)
    assert.equal(result.progressDuringUnrelatedActivity,true)
    assert.equal(result.approvedPrivateResourceAndResult,true)
    assert.equal(result.retainedQueuedTiebaTasks,5)
    assert.equal(result.networkCalls,0)
    console.log(JSON.stringify({ok:true,...result}))
    if(!process.argv.includes('--keep'))fs.rmSync(root,{recursive:true,force:true})
  }catch(error){
    const diagnostics=fs.readFileSync(path.join(root,'host.log'),'utf8').slice(-4000)
    console.error(JSON.stringify({ok:false,fixture:root,error:error.message,diagnostics},null,2))
    process.exitCode=1
  }finally{clearTimeout(timeout);clearInterval(poll);fs.closeSync(log)}
}
