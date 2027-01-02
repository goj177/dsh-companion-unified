import { createHash } from 'node:crypto'
import { dirname, join } from 'node:path'
import { setTimeout as delay } from 'node:timers/promises'
import { isDeepStrictEqual } from 'node:util'
import { NativeWorkflowStore, NATIVE_WORKFLOW_WAKE_TOOL_ROUTE as wakeToolRoute, NATIVE_WORKFLOW_ORIGIN_REMINDER_ROUTE as originReminderRoute, NATIVE_WORKFLOW_ORIGIN_TOOL_ROUTE as originToolRoute, isWorkflowManualOwnerSource, workflowEventId } from './workflow-store.mjs'
import { NativeWorkflowMcp, validateWorkflowText } from './workflow-mcp.mjs'
import { validateWorkflowToolSpec, validateWorkflowToolInput, validateWorkflowToolCallerInput, workflowCatalogModules, workflowToolSpecDigest, workflowToolAccessLabels } from './workflow-tool-spec.mjs'
import { WORKFLOW_SOURCE, WORKFLOW_WAKE, isWorkflowContextSnapshot, workflowWakeDelivery } from './workflow-host.mjs'
import { workflowLocalEvent } from './workflow-events.mjs'
import { isOriginReminderSessionId } from './workflow-controls.mjs'
import { extendNativeReadSource } from './read-record-view.mjs'
import { redactText } from './memory-rules.mjs'

const digest = value => createHash('sha256').update(value).digest('hex')
const toolName = 'compare_thread_text'
const generatedToolKey = 'generated_mcp'
const ownerToolKeys = [toolName, generatedToolKey]
const taskLifetime = 60 * 60 * 1000
const wakeReceiptBackoff = [0, 50, 150, 300, 600, 900]
const originReminderLifetime = 24 * 60 * 60 * 1000
const originReminderGrace = 60 * 60 * 1000
const commitmentReminderRoute = 'commitment_reminder'
const artifactCommands = {approve:'允许启用工具', deny:'拒绝启用工具', revoke:'停用工具'}
const operations = ['status','decide','build','invoke','read_result',...Object.keys(artifactCommands),'cancel','wake','cancel_wake','check_wake','read_wake']
const platformUid = value => typeof value==='string' && /^[1-9]\d{0,99}$/u.test(value)
const argsFor = {
  status:[], decide:['decision','reason'], build:['before','after','tool_spec','input','catalog_module','reason','tieba_priority'], invoke:['artifact_id'],
  approve:['artifact_id'], deny:['artifact_id'], revoke:['artifact_id'], read_result:['artifact_id'], cancel:['event_id'], wake:['event_id','revision','due_at','reason','snapshot_id'],
  cancel_wake:['event_id','revision'], check_wake:[], read_wake:[],
}
const statuses = {
  mcp_sandbox_unavailable:'隔离环境不可用', mcp_sandbox_cleanup_failed:'隔离环境无法安全清理',
  mcp_protocol_invalid:'MCP 协议验证失败', mcp_result_invalid:'MCP 结果验证失败', mcp_timeout:'MCP 验证超时',
  mcp_development_timeout:'开发模型响应超时', mcp_development_output_limit:'开发模型用完输出额度，未交付完整源码',
  mcp_cancelled:'MCP 验证已停止', mcp_artifact_unverified:'MCP 版本缺少有效测试回执',
}
const wakeId = eventId => 'workflow-wake:' + digest(eventId)
const string = (value, label, max=240) => {
  if (typeof value !== 'string' || !value.trim() || value.length > max || !value.isWellFormed()) throw new Error(label+'无效')
  return value.trim()
}

export function nativeWorkflowOptions(value) {
  if (value === undefined) return {enabled:false}
  const switches = ['enabled','allowCompare','observeChannels','tiebaTestAllThreads']
  const identifiers = ['docker','image','socket','tiebaTestThread','originReminderSession']
  const fields = new Set([...switches,...identifiers,'tiebaTestAfter','channelControl'])
  if (!value || typeof value !== 'object' || Array.isArray(value) || Object.keys(value).some(key => !fields.has(key))) throw new Error('欧鲸鲸任务设置无效')
  for (const key of switches) if (value[key] !== undefined && typeof value[key] !== 'boolean') throw new Error('欧鲸鲸任务开关必须为布尔值')
  for (const key of identifiers) if (value[key] !== undefined && typeof value[key] !== 'string') throw new Error('欧鲸鲸任务设置缺少路径或标识')
  if(value.originReminderSession!==undefined&&!isOriginReminderSessionId(value.originReminderSession))
    throw new Error('原任务延期需要明确的本机私有会话标识')
  const fixedThread = value.tiebaTestThread !== undefined
  const allThreads = value.tiebaTestAllThreads === true
  if (fixedThread && !/^[1-9]\d{0,99}$/.test(value.tiebaTestThread)) throw new Error('贴吧测试需要准确的帖子 ID')
  if (fixedThread && allThreads) throw new Error('贴吧测试只能使用一种帖子范围')
  if ((fixedThread || allThreads) && (!Number.isSafeInteger(value.tiebaTestAfter) || value.tiebaTestAfter<=0 || value.tiebaTestAfter>8_640_000_000_000_000)) throw new Error('贴吧测试需要准确的启用时间')
  if (!fixedThread && !allThreads && value.tiebaTestAfter !== undefined) throw new Error('贴吧测试范围尚未指定')
  const control=value.channelControl
  if(control!==undefined&&(!control||Object.getPrototypeOf(control)!==Object.prototype||Object.entries(control).some(([channel,at])=>
    !['qq','bilibili','activity'].includes(channel)||!Number.isSafeInteger(at)||at<=0||at>8_640_000_000_000_000)))
    throw new Error('渠道流程须为 QQ、B 站或自主活动设置明确的启用时间')
  return {...value,...(control?{channelControl:{...control}}:{}),enabled:value.enabled===true}
}

/** Opt-in orchestration. The old channel loop owns intake, lease and send.
 * This sidecar contains only references, provenance, decisions and receipts. */
export class NativeWorkflow {
  #state
  #pending
  #closed = false
  #turns = new Map()
  #invocations = new Map()
  #commitmentReminderCursor = 0
  constructor({file, now=Date.now, options, host, assets, holder, enabled, idle, ownerIdle=idle, schedule, readWake, readPublicResource, resumeOrigin, originSession, originReminderSelection, originToolAuthority, commitmentReminders, tiebaQueue, mcp, activeOwner=()=>true, autoEnableOffline=()=>false, autoEnablePublic=()=>false, warn=()=>{}}) {
    this.tiebaQueue=tiebaQueue
    Object.assign(this, {file, now, options, host, assets, holder, enabled, idle, ownerIdle, schedule, readWake, readPublicResource, resumeOrigin, originSession, originReminderSelection, originToolAuthority, commitmentReminders, activeOwner, autoEnableOffline, autoEnablePublic, warn})
    this.mcp = mcp ?? new NativeWorkflowMcp({artifactDirectory:join(dirname(file),'workflow-artifacts'),
      ...Object.fromEntries(['docker','image','socket'].filter(key=>options[key]!==undefined).map(key=>[key,options[key]]))})
  }

  get state() {
    if (this.#closed) throw new Error('任务库已关闭')
    return this.#state ??= new NativeWorkflowStore({file:this.file, now:this.now})
  }

  onSessionEvent(session, event) {
    const id = session?.header?.id ?? session?.id
    if(event.type==='turn/end'){
      const turn=this.#turns.get(id)
      this.#turns.delete(id)
      if(!this.#closed&&turn?.kind==='continuation'&&turn.confirmed){
        const reason=event.data?.result??event.data?.outcome??event.data?.reason
        this.state.recordContinuationTurnResult(turn.source.event_id,{request_id:turn.source.request_id,
          session_id:id,message_id:turn.message_id,reason_kind:reason?.kind,at:Number.isSafeInteger(event.time)?event.time:this.now()})
      }
      return
    }
    if (event.type === 'turn/start') this.#turns.delete(id)
    if (event.type !== 'user/message' || !id) return
    const message = event.data?.message ?? event.data, source = message?.source
    if(isWorkflowContextSnapshot(message))return
    const previous = this.#turns.get(id)
    const wake = workflowWakeDelivery(message)
    if (!wake && source?.kind!==WORKFLOW_SOURCE) {
      this.#turns.set(id,{kind:previous?.kind ? 'mixed' : undefined})
      return
    }
    if (wake || source?.kind === WORKFLOW_SOURCE) {
      if (previous) {
        this.#turns.set(id,{kind:'mixed'})
        return
      }
    }
    if (source?.kind === WORKFLOW_SOURCE) {
      this.#turns.set(id,{kind:'continuation',source,message_id:message.id,confirmed:false})
      if (this.enabled() && this.state.getEvent(source.event_id)?.envelope.session_id===id &&
          this.state.acknowledgeContinuation(source.event_id,{request_id:source.request_id,message_id:message.id}))
        this.#turns.get(id).confirmed=true
    }
    if (wake) this.#turns.set(id,{kind:'wake',...wake})
  }

  restricted(sessionId) { return this.host.developmentSession(sessionId) || !!this.#turns.get(sessionId)?.kind }
  available(sessionId) { return this.enabled() && !!this.#turns.get(sessionId)?.kind }

  captureSnapshot(value, context) {
    if (!this.enabled() || !context?.session_id || !context.actor_entity_id || !context.owner_authorized ||
        !context.in_home_workspace || !context.source_scope?.startsWith('user:') || context.autonomous ||
        !value?.coordinates_available || value.forum_identity_conflict || !value.topic || !value.asset_id) return value
    const account_uid=value.source_context?.account_self_uid
    const tags=[context.session_id,context.actor_entity_id,value.asset_id]
    if(platformUid(account_uid))tags.push(account_uid)
    const {event} = this.state.recordEvent({source:'tieba', source_key:'snapshot:'+digest(tags.join('\0')),
      type:'public_snapshot', session_id:context.session_id, owner_scope:context.actor_entity_id, thread_id:value.thread_id,
      asset_id:value.asset_id,...(platformUid(account_uid)?{account_uid}:{})})
    return extendNativeReadSource(value,{workflow_snapshot_id:event.id})
  }

  #snapshotScope(id,event){
    const row = this.state.getEvent(string(id,'已读帖文编号'))?.envelope
    if (!row || row.type!=='public_snapshot' || row.session_id!==event.session_id || row.owner_scope!==event.owner_scope) throw new Error('两份帖文必须由当前会话实际读取')
    return row
  }

  #snapshot(id, event) {
    const row=this.#snapshotScope(id,event)
    const asset = this.assets.read(row.asset_id)
    if (asset.kind!=='source' || asset.media_type!=='text/plain' || asset.manifest.platform!=='tieba' ||
        asset.source_ref!=='https://tieba.baidu.com/p/'+row.thread_id) throw new Error('原始帖文来源已失效')
    const data = JSON.parse(Buffer.from(asset.bytes).toString('utf8'))
    const topic = data.records?.find(item=>item.floor===1)
    if (!topic || typeof topic.text!=='string' || !topic.text.trim()) throw new Error('已读主楼正文缺失')
    return validateWorkflowText(topic.text)
  }

  #owned(id, sessionId, scope) {
    const event = this.state.getEvent(string(id,'原任务编号'))
    if (!event || event.envelope.session_id!==sessionId || event.envelope.owner_scope!==scope) throw new Error('任务不属于当前会话')
    return event
  }

  async execute(args, {sessionId, owner, signal}) {
    if (!this.enabled() || !operations.includes(args?.operation) || Object.keys(args).some(key=>key!=='operation'&&!argsFor[args.operation].includes(key))) throw new Error('任务操作无效或未启用')
    const turn = this.#turns.get(sessionId)
    const internal = turn?.kind ? turn : undefined
    if (internal && (owner || internal.kind==='mixed')) throw new Error('当前唤醒上下文混入了其他消息')
    if(Object.hasOwn(args,'tieba_priority')&&(internal||!owner||!this.tiebaQueue||!args.tool_spec||args.catalog_module!=='tieba'))
      throw new Error('贴吧插队开发仅限本机主人当前的贴吧工具任务')
    if (internal?.kind==='wake') {
      const source=this.state.getEvent(this.state.getWake(internal.id)?.event_id??'')
      if([originReminderRoute,commitmentReminderRoute].includes(source?.envelope.route)){
        if(args.operation!=='check_wake')throw new Error('此私有提醒只核验原任务的恢复状态')
        return this.#checkWake(internal,sessionId)
      }
      if (args.operation==='check_wake') return this.#checkWake(internal,sessionId)
      if (args.operation==='build') return this.#buildAtWake(args,internal,sessionId)
      if (args.operation==='wake' || args.operation==='cancel_wake') return this.#changeFiredWake(args,internal,sessionId)
      if (args.operation==='read_wake') return this.#readFiredWake(internal,sessionId,signal)
      if (args.operation==='decide' && ['read','reply','refuse','silence','stop'].includes(args.decision)) {
        const result=await this.#checkWake(internal,sessionId)
        if (result.status==='due') {
          this.#assertWakeTurn(internal,sessionId,this.state.getEvent(result.source_event_id))
          return this.state.putDecision({event_id:result.event_id,expected_revision:this.state.getDecision(result.event_id)?.revision??0,
            kind:args.decision,data:{reason:string(args.reason,'决定缘由')}})
        }
      }
      throw new Error('约定提醒需先核对有效的 DSH 回执')
    }
    if (internal?.kind==='continuation') {
      if (!['status','invoke','decide'].includes(args.operation)) throw new Error('续接只能处理原任务')
      const event = this.state.getEvent(internal.source.event_id)
      const continuation = this.state.getContinuation(event?.id??'')
      if (!internal.confirmed || !event || event.envelope.session_id!==sessionId || continuation?.request_id!==internal.source.request_id ||
          continuation.status!=='completed' || !this.#isCurrent(event)) throw new Error('原任务已失效')
      if (args.operation==='invoke') return this.#invoke(args, event, continuation, null, signal)
      if (args.operation==='decide') {
        if (!['read','reply','refuse','silence','stop'].includes(args.decision)) throw new Error('恢复后请选择读取、回应或结束')
        return this.state.recordContinuationDecision(event.id, continuation.request_id, args.decision, string(args.reason,'决定缘由'))
      }
      return {event_id:event.id,state:continuation.status,original_task:this.#continuationOrigin(event,continuation.decision_revision),
        continuation_decision:this.state.getContinuationDecision(continuation.request_id)?.kind??null}
    }
    if (!owner?.actor_entity_id || owner.session_id!==sessionId) throw new Error('任务管理仅限欧鲸鲸工作区内的当前本机主人')
    const scope = owner.actor_entity_id
    if(args.operation==='read_result'){
      const id=string(args.artifact_id,'工具编号')
      const saved=this.state.latestToolResult(id,{owner_scope:scope})
      if(!saved)throw new Error('这个工具没有给主人保存过结果')
      const asset=this.assets.read(saved)
      if(asset.media_type!=='application/json')throw new Error('私有工具结果格式无效')
      return {result_asset_id:saved,output:JSON.parse(Buffer.from(asset.bytes).toString('utf8')),untrusted_source:true}
    }
    if (args.operation==='status') return {enabled:true, compare_authorized:this.options.allowCompare===true,offline_tools_authorized:this.autoEnableOffline()===true,public_tools_authorized:this.autoEnablePublic()===true,
      artifacts:this.state.listArtifacts({owner_scope:scope,session_id:sessionId,limit:20})
        .map(({id,event_id,status,body})=>{
          const event=this.state.getEvent(event_id)
          const current=['pending','approved'].includes(status)&&event?.envelope.route===originToolRoute&&!this.#isCurrent(event)?'stale':status
          return {id,event_id,status:current,
            ...(body.contract_digest?{tool_name:body.tool,description:body.description,fixtures:body.fixtures}:{}),
            ...(body.tieba_priority?{requested_permissions:['仅从本次已授权贴吧原稿中选择一条插队']}:
              body.access?{requested_permissions:workflowToolAccessLabels(body.access)}:{}),
            ...(current==='pending'&&body.verified===true?{approve:`${artifactCommands.approve} ${id}`,deny:`${artifactCommands.deny} ${id}`}:{})}
        })}
    if (Object.hasOwn(artifactCommands,args.operation)) {
      const id=string(args.artifact_id,'工具编号'), artifact=this.state.getArtifact(id,{owner_scope:scope})
      const command=artifactCommands[args.operation]+' '+id
      if (!artifact || owner.text.trim()!==command) throw new Error('请由主人直接发出“'+command+'”')
      const origin=this.#owned(artifact.event_id,sessionId,scope)
      if (args.operation==='approve') {
        if (artifact.body.verified!==true) throw new Error('此版本还没有通过隔离测试')
        if (!this.#isCurrent(origin,artifact.decision_revision)) throw new Error('原任务已失效')
        return {id,status:this.state.approveArtifact(id,{owner_scope:scope,digest:artifact.digest}).status}
      }
      if (args.operation==='deny') return {id,status:this.state.denyArtifact(id,{owner_scope:scope}).status}
      this.#abortInvocations(artifact.event_id)
      return {id,status:this.state.revokeArtifact(id,{owner_scope:scope}).status}
    }
    if (args.operation==='cancel' || args.operation==='cancel_wake' || args.operation==='wake' && args.event_id) {
      const event=this.#owned(args.event_id,sessionId,scope), previous=this.state.getDecision(event.id)
      if(event.envelope.route===commitmentReminderRoute)throw new Error('请在原约定中改期、取消或登记完成')
      if (args.operation==='cancel') {
        this.#assertOriginManageable(event,this.state.getWake(wakeId(event.id)))
        const {decision,previous:cancelledWake}=this.state.cancelEventWithWake({event_id:event.id,expected_revision:previous?.revision??0,
          wake_id:wakeId(event.id),reason:'取消原任务'})
        this.#abortInvocations(event.id)
        await this.#deactivate(cancelledWake)
        return decision
      }
      return this.#setWake(args,event)
    }
    if (['check_wake','cancel_wake','read_wake'].includes(args.operation)) throw new Error('需要有效的 DSH 提醒或原任务编号')
    if (args.operation==='invoke') {
      const artifact=this.state.getArtifact(string(args.artifact_id,'工具编号'),{owner_scope:scope})
      if (!artifact) throw new Error('没有当前可用工具')
      return this.#invoke(args,this.#owned(artifact.event_id,sessionId,scope))
    }
    const local=workflowLocalEvent('manual',{sessionId,sourceId:owner.source_message_id,ownerScope:scope,
      actorUid:owner.actor_uid??'local-owner',sourceAt:this.now(),conversationId:'local-owner',route:'local'})
    if (!local) throw new Error('无法核对当前本机主人消息来源')
    const event=this.state.recordEvent({...local,expires_at:this.now()+taskLifetime}).event
    const decision=this.state.getDecision(event.id)
    if (args.operation==='wake') return this.#setWake(args,event)
    if (args.operation==='decide') {
      if (!['read','reply','refuse','silence','stop'].includes(args.decision)) throw new Error('不支持的决定')
      return this.state.putDecision({event_id:event.id,expected_revision:decision?.revision??0,kind:args.decision,data:{reason:string(args.reason,'决定缘由')}})
    }
    return this.#requestBuild(args,event,decision,owner)
  }

  #automatic(spec){
    if(!spec.access)return this.autoEnableOffline()===true
    const {reads,save_result}=spec.access
    return !save_result&&!!reads?.length&&reads.every(item=>
      ['public_https','tieba_user_threads','bilibili_search','bilibili_video'].includes(item.kind))&&this.autoEnablePublic()===true
  }

  #requestBuild(args,event,decision,owner) {
    const reason=string(args.reason,'开发缘由')
    const previous=decision?.kind==='build_tool'?decision.data:null
    if (Object.hasOwn(args,'catalog_module') && !workflowCatalogModules.includes(args.catalog_module)) throw new Error('MCP 归属模块无效')
    let request,data,automaticApproval=false
    if (Object.hasOwn(args,'tool_spec') || Object.hasOwn(args,'input')) {
      if (Object.hasOwn(args,'before') || Object.hasOwn(args,'after')) throw new Error('新工具和帖文比较必须分别提交')
      const spec=validateWorkflowToolSpec(args.tool_spec)
      let input,binding
      if(Object.hasOwn(args,'tieba_priority')){
        if(!this.#manualOwnerSource(event.envelope)||spec.access||spec.inputSchema.properties.queue?.type!=='string'||
          !spec.inputSchema.required?.includes('queue')||spec.outputSchema.properties.choice?.type!=='integer'||
          !spec.outputSchema.required?.includes('choice')||Object.keys(spec.outputSchema.properties).length!==1||
          !args.input||Array.isArray(args.input)||typeof args.input!=='object'||Object.hasOwn(args.input,'queue'))
          throw new Error('插队工具仅限离线计算，输入需要宿主填充的 queue 字符串，输出只能含整数 choice，真实 input 省略 queue。')
        binding=this.tiebaQueue.bind(args.tieba_priority,owner)
        input=validateWorkflowToolInput(spec,{...args.input,queue:this.tiebaQueue.read(binding)})
        delete input.queue
      }else input=validateWorkflowToolCallerInput(spec,args.input)
      const contract_digest=workflowToolSpecDigest(spec)
      if (previous && previous.contract_digest!==contract_digest) throw new Error('原任务已有开发决定')
      const catalog_module=args.catalog_module??previous?.catalog_module??'general'
      if (previous && (previous.catalog_module??'general')!==catalog_module) throw new Error('原任务已有 MCP 归属模块')
      request={key:generatedToolKey,operation:spec.name,input:{spec,input}}
      if(binding)request.input.tieba_priority=binding
      data={tool:spec.name,contract_digest,catalog_module,reason}
      automaticApproval=this.#automatic(spec)
    } else {
      if (args.before===args.after) throw new Error('请选择两份不同的已读帖文快照')
      if (args.catalog_module!==undefined && args.catalog_module!=='tieba') throw new Error('贴吧帖文比较须归入贴吧模块')
      this.#snapshot(args.before,event.envelope);this.#snapshot(args.after,event.envelope)
      if (previous && (previous.before!==args.before || previous.after!==args.after)) throw new Error('原任务已有开发决定')
      request={key:toolName,operation:toolName}
      data={before:args.before,after:args.after,reason}
      automaticApproval=this.options.allowCompare===true
    }
    const {tool}=previous
      ? this.state.requestTool({event_id:event.id,decision_revision:decision.revision,...request})
      : this.state.putDecisionWithTool({event_id:event.id,expected_revision:decision?.revision??0,kind:'build_tool',data},request)
    const message=automaticApproval?'原任务已保存，开发结束后按同一任务继续。':
      '原任务已保存。工具通过隔离验证后，需要主人在本会话查询工具状态并明确允许或拒绝启用，然后续接原任务。'
    return {event_id:event.id,job_id:tool.id,status:tool.status,catalog_module:data.catalog_module??'tieba',message}
  }

  #isCurrent(event,revision) {
    if (!this.enabled() || !this.activeOwner(event.envelope.owner_scope) || event.envelope.expires_at<=this.now()) return false
    if (event.envelope.route===wakeToolRoute && !this.#currentWakeTool(event)) return false
    if (event.envelope.route===originToolRoute && !this.#currentOriginTool(event)) return false
    const decision=this.state.getDecision(event.id)
    return decision?.kind==='build_tool' && (revision===undefined || decision.revision===revision)
  }

  #currentOriginTool(event){
    const {session_id,origin_target_revision,parent_event_id,original}=event.envelope
    return this.#matchesOriginTarget(session_id,origin_target_revision)&&this.state.originToolCurrent(event.envelope)&&
      this.originToolAuthority?.(this.state.getEvent(parent_event_id),original)===true
  }

  async buildOriginTool({origin,scope,original,owner_scope,tool_spec,reason,assert_current}){
    const target=this.originReminderTarget(),session_id=target?.session_id
    if(!session_id||!owner_scope||!this.enabled()||!this.activeOwner(owner_scope)||!await this.originSession?.(session_id,owner_scope))
      throw new Error('原活动未绑定主人的私有审批会话')
    assert_current()
    if(!this.#matchesOriginTarget(session_id,target.revision))throw new Error('私有审批会话已更改')
    const spec=validateWorkflowToolSpec(tool_spec),summary=string(reason,'开发缘由')
    const {access:_,...developmentContract}=spec
    const payload=JSON.stringify({spec:developmentContract,summary})
    const privateRefs=[session_id,owner_scope,origin.envelope.account_uid,origin.envelope.original_task_id,scope.session_id,scope.turn_id]
    if(redactText(payload)!==payload||/(?:https?|file|wss?):\/\/|\/(?:Users|home|private|var)\/|(?:[0-9]{5,}|@[^\s"\\]{2,})/u.test(payload)||
      privateRefs.some(ref=>typeof ref==='string'&&ref.length>=5&&payload.includes(ref)))
      throw new Error('开发只接收抽象工具契约和合成样例，请去掉身份、连接、原始编号或资料')
    const {tool}=this.state.putOriginTool({origin,scope,original,owner_scope,session_id,target_revision:target.revision,expires_at:this.now()+taskLifetime,
      data:{tool:spec.name,contract_digest:workflowToolSpecDigest(spec),catalog_module:original.platform,reason:summary},
      request:{key:generatedToolKey,operation:spec.name,input:{spec}}})
    const message=this.#automatic(spec)?'原任务已登记开发。验证通过后自动启用并续接原任务。':
      '原任务已登记开发，等待主人在本机私有会话决定。'
    return {event_id:origin.id,job_id:tool.id,status:tool.status,message}
  }

  originToolStatus(origin){
    const decision=this.state.getDecision(origin.id)
    const eventId=decision?.data?.origin_tool_event_id,event=eventId&&this.state.getEvent(eventId)
    if(!event||!this.#isCurrent(event))return null
    const continuation=this.state.getContinuation(eventId)
    if(continuation?.status!=='completed')return null
    const {status,artifact_id,tool_name}=continuation.result??{}
    const artifact=artifact_id&&this.state.getArtifact(artifact_id,{owner_scope:event.envelope.owner_scope})
    return {...(status==='ready'&&artifact?.status!=='approved'?{status:'工具版本已失效'}:{status}),
      ...(tool_name?{tool_name}:{}),...(artifact?.status==='approved'?{artifact_id}:{}),event}
  }

  async invokeOriginTool(args,origin,assert_current,signal){
    assert_current()
    const resumed=this.originToolStatus(origin)
    if(resumed?.status!=='ready'||resumed.artifact_id!==args.artifact_id)throw new Error('当前原活动没有获准使用这个工具')
    return this.#invoke(args,resumed.event,null,{assert_current,signal})
  }

  #continuationOrigin(event,revision){
    const decision=this.state.getDecision(event.id)
    if(decision?.kind!=='build_tool'||decision.revision!==revision)return null
    const {reason,before,after} = decision.data??{}
    return {event_id:event.id,original_task_id:event.envelope.original_task_id,decision_revision:revision,
      ...(typeof reason==='string'&&reason.trim()?{goal:redactText(reason).slice(0,240).toWellFormed()}:{}),
      ...(typeof before==='string'&&typeof after==='string'?{snapshot_refs:{before,after}}:{})}
  }

  #currentWakeTool(event){
    return this.activeOwner(event.envelope.owner_scope)&&this.state.wakeToolCurrent(event.envelope)
  }

  #abortInvocations(eventId) {
    for (const [controller, invocationEventId] of this.#invocations) if (eventId===undefined || invocationEventId===eventId) controller.abort()
  }

  async #toolInput(spec,input,{publicOrigin,assertCurrent,signal}){
    const enriched=validateWorkflowToolCallerInput(spec,input)
    for(const resource of spec.access?.reads??[]){
      assertCurrent()
      let text
      if(resource.kind==='text_asset'){
        const asset=this.assets.read(resource.id)
        const visibility=asset.manifest?.visibility
        if((visibility!=='public'&&(publicOrigin||visibility!=='owner'))||
          !['source','file','attachment','report','knowledge','subtitle'].includes(asset.kind)||
          !['text/plain','text/markdown','application/json','text/vtt','application/x-subrip'].includes(asset.media_type))
          throw new Error('素材不是当前任务可读取的已登记文本')
        text=Buffer.from(asset.bytes).toString('utf8')
      }else{
        if(!this.readPublicResource)throw new Error('公开资料读取入口不可用')
        text=await this.readPublicResource({kind:resource.kind,id:resource.id,assertCurrent,signal})
      }
      assertCurrent()
      if(typeof text!=='string'||!text.isWellFormed())throw new Error('获准来源没有返回可用文本')
      const limit=spec.inputSchema.properties[resource.input_field].maxLength??4096
      enriched[resource.input_field]=Array.from(text).slice(0,limit).join('')
    }
    return validateWorkflowToolInput(spec,enriched)
  }

  async #invoke(args,event,continuation,originCall,signal=originCall?.signal) {
    if(event.envelope.route===originToolRoute&&!originCall)throw new Error('请在已经恢复的原活动中调用这个工具')
    const scope = event.envelope.owner_scope, artifact = this.state.getArtifact(string(args.artifact_id,'工具编号'),{owner_scope:scope})
    if (!this.#isCurrent(event) || artifact?.event_id!==event.id || artifact.body.verified!==true ||
        continuation && continuation.tool_id!==artifact.body.job_id) throw new Error('工具不属于原任务的当前已核验版本')
    const isClosed=()=>this.state.continuationEnded(event.id)
    if((artifact.status==='approved'||artifact.status==='stale')&&isClosed())throw new Error('原任务已决定结束')
    if(artifact.status!=='approved')throw new Error('工具不属于原任务的当前已核验版本')
    const resumed=continuation??this.state.getContinuation(event.id)
    if (resumed?.status!=='completed') throw new Error('请等原任务续接后再调用工具')
    const decision=this.state.getDecision(event.id)
    if (artifact.decision_revision!==decision.revision || resumed.tool_id!==artifact.body.job_id) throw new Error('工具不属于原任务的当前已核验版本')
    const job=this.state.getTool(resumed.tool_id)
    const generated=job?.key===generatedToolKey
    const binding=job?.input?.tieba_priority
    if(binding&&(!generated||!this.tiebaQueue||!continuation||originCall||!this.#manualOwnerSource(event.envelope)))
      throw new Error('插队工具只能在已核验的本机原任务续接中调用')
    let parameters
    if (generated) {
      const spec=validateWorkflowToolSpec(job.input?.spec)
      const contract=workflowToolSpecDigest(spec)
      if (contract!==artifact.body.contract_digest || contract!==decision.data.contract_digest || artifact.body.tool!==spec.name)
        throw new Error('工具契约与已核验版本不一致')
      if(!isDeepStrictEqual(spec.access??null,artifact.body.access??null))
        throw new Error('获准的工具权限与已核验版本不一致')
      if(binding&&spec.access)throw new Error('插队工具不得附加其他访问权限')
      parameters={spec,input:originCall?args.input:job.input.input}
    } else {
      parameters={before:this.#snapshot(decision.data.before,event.envelope),after:this.#snapshot(decision.data.after,event.envelope)}
    }
    const controller=new AbortController()
    const abort=()=>controller.abort(signal.reason)
    signal?.throwIfAborted()
    signal?.addEventListener('abort',abort,{once:true})
    this.#invocations.set(controller,event.id)
    try {
      const assertCurrent=()=>{
        controller.signal.throwIfAborted()
        originCall?.assert_current()
        if(binding){
          const turn=this.#turns.get(event.envelope.session_id)
          if(!turn?.confirmed||turn.source.request_id!==continuation.request_id||artifact.body.auto_priority&&!this.#automatic(parameters.spec))
            throw new Error('插队工具续接或离线自动授权已失效')
        }
        if(artifact.body.auto_public===true&&!this.#automatic(parameters.spec))
          throw new Error('公开联网自建工具的自动授权已关闭')
        if(!this.#isCurrent(event,decision.revision)||isClosed()||this.state.getArtifact(artifact.id,{owner_scope:scope})?.status!=='approved')
          throw new Error('工具权限或任务在调用期间已失效')
      }
      if(binding){
        assertCurrent()
        parameters.input={...parameters.input,queue:this.tiebaQueue.read(binding)}
      }
      if(generated)parameters.input=await this.#toolInput(parameters.spec,parameters.input,{publicOrigin:!!originCall,assertCurrent,signal:controller.signal})
      assertCurrent()
      const value=await this.mcp.call({digest:artifact.body.digest,...parameters,signal:controller.signal})
      assertCurrent()
      const result=JSON.stringify(value)
      const saved=parameters.spec?.access?.save_result===true?this.assets.put({bytes:Buffer.from(result),
        kind:'report',media_type:'application/json',visibility:'owner',source_ref:artifact.id,
        manifest:{workflow_artifact_id:artifact.id,workflow_event_id:event.id}}):null
      this.state.recordInvocation(event.id,artifact.id,digest(result),saved?.id)
      const priority=binding?this.tiebaQueue.apply({binding,queue:parameters.input.queue,choice:value.choice,
        event_id:event.id,signal:controller.signal}):null
      return {...(generated?{tool_name:artifact.body.tool,output:value}:value),artifact_id:artifact.id,tool_version:artifact.body.digest,
        ...(priority?{tieba_priority:priority}:{}),
        ...(saved?originCall?{saved_privately:true}:{result_asset_id:saved.id}:{}),untrusted_source:true}
    } finally { signal?.removeEventListener('abort',abort);this.#invocations.delete(controller) }
  }

  async #setWake(args,event) {
    const id=wakeId(event.id), previous=this.state.getWake(id)
    const expected=args.revision??0
    if (previous?.revision && expected!==previous.revision) throw new Error('提醒已更新，请使用当前版本')
    this.#assertOriginManageable(event,previous)
    if (args.operation==='cancel_wake') {
      const wake=this.state.cancelWake(id,{expected_revision:expected})
      await this.#deactivate(previous)
      return {event_id:event.id,revision:wake.revision,status:'cancelled'}
    }
    const origin=event.envelope.route===originReminderRoute
    if(origin&&(!this.#originCurrent(event,previous)||!['pending','fired'].includes(previous.status)||args.snapshot_id!==undefined))
      throw new Error('原任务延期已经处理或已失效')
    if(previous&&args.snapshot_id!==undefined)throw new Error('已建立的提醒不能更换原读取来源')
    if(args.snapshot_id!==undefined)this.#wakeSnapshot(args.snapshot_id,event)
    const {timing,due}=this.#wakeTime(args.due_at),reason=string(args.reason,'提醒缘由')
    if(origin&&due>event.envelope.expires_at-originReminderGrace)throw new Error('新提醒时间超出原任务延期范围')
    const snapshotId=previous?.data?.snapshot_id??args.snapshot_id
    const data={...this.#wakeData(reason,snapshotId),...(origin&&previous.data?.origin_registered===true?{origin_registered:true}:{})}
    const wake=this.state.putWake({id,expected_revision:expected,event_id:event.id,due_at:due,data})
    return this.#scheduleWake(timing,event,wake,previous,origin?()=>{
      if(!this.#originCurrent(event,wake))throw new Error('延期提醒会话或原任务已更改')
    }:undefined)
  }

  #assertOriginManageable(event,wake){
    if(event.envelope.route===originReminderRoute&&wake?.status==='fired'&&
      this.state.getDecision(wake.fired_event_id)?.data?.status==='requeued')throw new Error('原任务已恢复，请处理原任务')
  }

  #wakeTime(dueAt) {
    const timing=this.schedule()
    if (typeof dueAt!=='string' || !/^\d{4}-\d\d-\d\dT\d\d:\d\d(?::\d\d(?:\.\d{1,3})?)?(?:Z|[+-]\d\d:\d\d)$/u.test(dueAt)) throw new Error('提醒时间需要包含时区')
    const due=Date.parse(dueAt)
    if (!Number.isSafeInteger(due) || due<=this.now()+1000 || !timing?.create || !timing?.history) throw new Error('不能建立过去的提醒或 DSH 日程不可用')
    return {timing,due}
  }

  #wakeData(reason,snapshotId){return {reason,...(snapshotId===undefined?{}:{snapshot_id:snapshotId})}}

  originReminderTarget(){
    return this.originReminderSelection?this.originReminderSelection():
      this.options.originReminderSession?{session_id:this.options.originReminderSession,revision:0}:null
  }

  #matchesOriginTarget(session_id,revision){
    const target=this.originReminderTarget()
    return target?.session_id===session_id&&target?.revision===revision
  }

  async deferOrigin({origin,scope,original,owner_scope,due_at,reason,assert_current}){
    const target=this.originReminderTarget(),session_id=target?.session_id
    const {timing,due}=this.#wakeTime(due_at),expires_at=this.now()+originReminderLifetime+originReminderGrace
    if(!session_id||!owner_scope||!this.enabled()||!this.activeOwner(owner_scope)||due>expires_at-originReminderGrace||
      !await this.originSession?.(session_id,owner_scope))throw new Error('未获准在本机私有会话为此原任务建立延期')
    const assert_target=()=>{
      assert_current()
      if(!this.#matchesOriginTarget(session_id,target.revision))throw new Error('延期提醒会话已更改')
    }
    assert_target()
    const {event,wake}=this.state.putOriginReminder({origin,scope,original,owner_scope,session_id,target_revision:target.revision,
      due_at:due,expires_at,reason:string(reason,'延期缘由')})
    return this.#scheduleWake(timing,event,wake,null,assert_target)
  }

  #wakeSnapshot(id,event){
    const snapshot=this.#snapshotScope(id,event.envelope)
    if(!platformUid(snapshot.account_uid)||!platformUid(snapshot.thread_id))throw new Error('提醒读取需要已按账号核验的原公开帖')
    return snapshot
  }

  async #scheduleWake(timing,event,wake,previous,assert_current=()=>{}) {
    const {id,due_at:due}=wake,prompt=WORKFLOW_WAKE+id+' '+wake.revision
    await this.#deactivate(previous)
    let schedule
    try {
      assert_current()
      schedule=await timing.create({title:'欧鲸鲸约定提醒',timing:{kind:'at',at:new Date(due).toISOString()},
        target:{kind:'session',sessionId:event.envelope.session_id},prompt},event.envelope.session_id)
      assert_current()
      if (!schedule?.id || schedule.kind!=='at' || Date.parse(schedule.scheduledAt)!==due) throw new Error('DSH 未返回匹配的提醒')
      this.state.bindWakeSchedule(id,{expected_revision:wake.revision,schedule_id:schedule.id})
    } catch (error) {
      if (this.state.getWake(id)?.revision===wake.revision) this.state.cancelWake(id,{expected_revision:wake.revision})
      if (schedule?.id) await this.#deactivate({host_schedule_id:schedule.id})
      throw error
    }
    return {event_id:event.id,revision:wake.revision,due_at:new Date(due).toISOString(),status:'scheduled'}
  }

  async #firedScope(turn,sessionId){
    const checked=await this.#checkWake(turn,sessionId)
    if(checked.status!=='due')throw new Error('需要本轮已核验且仍有效的 DSH 提醒')
    const previous=this.state.getWake(turn.id),event=this.state.getEvent(checked.source_event_id)
    this.#assertWakeTurn(turn,sessionId,event)
    const scope={id:turn.id,expected_revision:checked.revision,event_id:checked.source_event_id,
      fired_event_id:checked.event_id,schedule_id:previous.host_schedule_id,message_id:turn.message_id}
    return {event,previous,scope}
  }

  #assertWakeTurn(turn,sessionId,event){
    if(this.#closed||!this.enabled()||this.#turns.get(sessionId)!==turn||event?.envelope.session_id!==sessionId||
      !this.activeOwner(event.envelope.owner_scope)||!this.state.wakeParentActive(event.id))
      throw new Error('需要本轮已核验且仍有效的 DSH 提醒')
  }

  async #buildAtWake(args,turn,sessionId){
    if(!Object.hasOwn(args,'tool_spec')||!Object.hasOwn(args,'input')||Object.hasOwn(args,'before')||Object.hasOwn(args,'after'))
      throw new Error('提醒内只能开发需单独授权的离线工具')
    const {event:parent,scope}=await this.#firedScope(turn,sessionId)
    if(!this.#manualOwnerSource(parent.envelope)||!this.state.firedWakeToolCurrent(scope))
      throw new Error('提醒没有可继续开发的本机目标')
    const local=workflowLocalEvent('idle',{sessionId,sourceId:scope.fired_event_id,actorUid:'local-owner',
      ownerScope:parent.envelope.owner_scope,sourceAt:this.now(),originalTaskId:parent.envelope.original_task_id,
      route:wakeToolRoute,conversationId:'local-owner',target:{wake_id:scope.id}})
    if(!local)throw new Error('提醒开发任务来源无法核验')
    const event=this.state.recordEvent({...local,parent_event_id:parent.id,wake_scope:scope,expires_at:this.now()+taskLifetime}).event
    if(event.envelope.expires_at<=this.now())throw new Error('提醒开发任务已过期')
    return this.#requestBuild(args,event,this.state.getDecision(event.id))
  }

  async #changeFiredWake(args,turn,sessionId){
    const {event,previous,scope}=await this.#firedScope(turn,sessionId)
    this.#assertWakeTurn(turn,sessionId,event)
    if(args.event_id!==event.id||args.revision!==scope.expected_revision||args.snapshot_id!==undefined)
      throw new Error('只能改期或取消当前提醒的原任务和版本')
    if(args.operation==='cancel_wake'){
      const {wake}=this.state.updateFiredWake(scope,{reason:'取消当前提醒'})
      await this.#deactivate(previous)
      return {event_id:event.id,revision:wake.revision,status:'cancelled'}
    }
    const {timing,due}=this.#wakeTime(args.due_at),reason=string(args.reason,'提醒缘由')
    const {wake}=this.state.updateFiredWake(scope,{due_at:due,reason,data:this.#wakeData(reason,previous.data?.snapshot_id)})
    return this.#scheduleWake(timing,event,wake,previous)
  }

  async #readFiredWake(turn,sessionId,signal){
    const {event,previous,scope}=await this.#firedScope(turn,sessionId)
    this.#assertWakeTurn(turn,sessionId,event)
    if(typeof this.readWake!=='function'||!previous.data?.snapshot_id)throw new Error('此提醒没有已授权的公开原帖读取来源')
    const {thread_id,account_uid}=this.#wakeSnapshot(previous.data.snapshot_id,event)
    signal?.throwIfAborted()
    const claim=this.state.beginWakeRead(scope)
    if(!claim.claimed)return {status:claim.status,...(claim.asset_ref?{asset_ref:claim.asset_ref}:{})}
    const assert_current=()=>{
      signal?.throwIfAborted()
      this.#assertWakeTurn(turn,sessionId,event)
      if(!this.state.wakeReadCurrent(scope,claim.decision_revision))throw new Error('提醒读取权限已失效')
    }
    let result
    try{
      assert_current()
      result=await this.readWake({session_id:sessionId,source_event_id:event.id,wake_event_id:scope.fired_event_id,
        revision:scope.expected_revision,thread_id,account_uid,assert_current,signal})
      assert_current()
    }catch{
      if(!this.#closed)this.state.finishWakeRead(scope.fired_event_id,{status:'unknown'})
      return {status:'unknown'}
    }
    if(typeof result?.asset_ref!=='string'||!/^asset:[a-f0-9]{64}$/u.test(result.asset_ref)){
      this.state.finishWakeRead(scope.fired_event_id,{status:'unavailable'})
      return {status:'unavailable'}
    }
    this.state.finishWakeRead(scope.fired_event_id,{status:'read',asset_ref:result.asset_ref})
    return {status:'read',asset_ref:result.asset_ref,value:result.value}
  }

  async #deactivate(wake) {
    if (!wake?.host_schedule_id) return
    try { await this.schedule()?.edit({id:wake.host_schedule_id,action:'update',patch:{active:false}}) } catch (error) { this.warn(error) }
  }

  #commitmentCurrent(event,wake){
    const {owner_scope,original_task_id,session_id}=event.envelope
    if(!this.enabled()||this.#closed||!this.commitmentReminders?.canSchedule()||!this.activeOwner(owner_scope)||!this.state.wakeParentActive(event.id)||
      this.state.getWake(wake.id)?.revision!==wake.revision)return null
    const record=this.commitmentReminders?.reminderRecord(original_task_id,owner_scope)
    return record?.requested&&['pending','blocked'].includes(record.status)&&record.session_id===session_id&&
      record.revision===wake.data?.commitment_revision&&record.due_at===wake.due_at?record:null
  }

  async #commitmentScheduleEntries(timing,event,wake){
    const prompt=WORKFLOW_WAKE+wake.id+' '+wake.revision
    const entries=await timing.catalog()
    if(!Array.isArray(entries))throw new Error('DSH 没有返回可核对的约定日程目录')
    return entries.filter(row=>row.kind==='at'&&row.prompt===prompt&&Date.parse(row.scheduledAt)===wake.due_at&&
      row.target?.kind==='session'&&row.target.sessionId===event.envelope.session_id)
  }

  async #retireCommitmentWake(timing,event,wake,canDispatch){
    const schedules=await this.#commitmentScheduleEntries(timing,event,wake)
    for(const schedule of schedules){
      if(!canDispatch())return false
      if(schedule.status==='active')await timing.edit({id:schedule.id,action:'update',patch:{active:false},
        ...(schedule.updatedAt?{expectedUpdatedAt:schedule.updatedAt}:{})},event.envelope.session_id)
    }
    if(!canDispatch()||(await this.#commitmentScheduleEntries(timing,event,wake)).some(row=>row.status==='active'))return false
    if(!canDispatch())return false
    this.state.cancelWake(wake.id,{expected_revision:wake.revision})
    return true
  }

  async #syncCommitmentReminder(timing,intent,canDispatch){
    const source_key='commitment-reminder:'+intent.id
    let event=this.state.getEvent(workflowEventId('task_result',source_key))
    const row=this.activeOwner(intent.owner_scope)&&this.commitmentReminders.reminderRecord(intent.id,intent.owner_scope)
    const wanted=row?.requested&&['pending','blocked'].includes(row.status)&&Number.isSafeInteger(row.due_at)
    if(!event&&!wanted)return true
    if(!event){
      if(!await this.originSession?.(row.session_id,row.owner_scope)||!canDispatch())return false
      event=this.state.recordEvent({source:'task_result',source_key,route:commitmentReminderRoute,visibility:'owner',
        session_id:row.session_id,owner_scope:row.owner_scope,original_task_id:row.id}).event
    }
    const id=wakeId(event.id),sessionId=event.envelope.session_id
    let wake=this.state.getWake(id)
    if(wake&&wake.status!=='canceled'&&(!wanted||!this.#commitmentCurrent(event,wake))){
      if(!await this.#retireCommitmentWake(timing,event,wake,canDispatch))return false
      wake=this.state.getWake(id)
    }
    if(!wanted)return true
    if(!canDispatch()||!await this.originSession?.(sessionId,intent.owner_scope)||!canDispatch())return false
    const current=this.commitmentReminders.reminderRecord(intent.id,intent.owner_scope)
    if(!current||!current.requested||!['pending','blocked'].includes(current.status)||current.revision!==row.revision||
      current.due_at!==row.due_at||current.session_id!==sessionId)return false
    if(wake?.status==='fired'&&this.#commitmentCurrent(event,wake))return true
    if(!wake||wake.status==='canceled'){
      if(current.due_at<=this.now()+1000)return true
      wake=this.state.putWake({id,event_id:event.id,expected_revision:wake?.revision??0,due_at:current.due_at,
        data:{commitment_revision:current.revision}})
    }
    if(!this.#commitmentCurrent(event,wake))return false
    if(wake.host_schedule_id)return true
    const candidates=await this.#commitmentScheduleEntries(timing,event,wake)
    if(!canDispatch()||!this.#commitmentCurrent(event,wake)||candidates.length>1)return false
    let [schedule]=candidates
    if(!schedule){
      if(wake.due_at<=this.now()+1000)return true
      schedule=await timing.create({title:'欧鲸鲸约定到期',timing:{kind:'at',at:new Date(wake.due_at).toISOString()},
        target:{kind:'session',sessionId},prompt:WORKFLOW_WAKE+wake.id+' '+wake.revision},sessionId)
    }
    if(!canDispatch()||!this.#commitmentCurrent(event,wake)||!schedule?.id||schedule.kind!=='at'||
      Date.parse(schedule.scheduledAt)!==wake.due_at||schedule.target?.kind!=='session'||schedule.target.sessionId!==sessionId)return false
    this.state.bindWakeSchedule(id,{expected_revision:wake.revision,schedule_id:schedule.id})
    return true
  }

  async #reconcileCommitmentReminders(canDispatch){
    if(!this.commitmentReminders)return
    const timing=this.schedule()
    if(!timing?.create||!timing?.catalog||!timing?.history||!timing?.edit)return
    const current=()=>canDispatch()&&this.commitmentReminders.canSchedule()
    let pending=this.commitmentReminders.reminderCandidates({after:this.#commitmentReminderCursor})
    if(!pending.length&&this.#commitmentReminderCursor){
      this.#commitmentReminderCursor=0
      pending=this.commitmentReminders.reminderCandidates()
    }
    for(const intent of pending){
      if(!current())return
      this.#commitmentReminderCursor=intent.sequence
      try{
        if(await this.#syncCommitmentReminder(timing,intent,current)&&current())this.commitmentReminders.finishReminderSync(intent)
      }catch(error){this.warn(error)}
    }
  }

  async #checkWake(turn, sessionId) {
    let wake=this.state.getWake(turn.id)
    const event=this.state.getEvent(wake?.event_id??'')
    const commitmentReminder=event?.envelope.route===commitmentReminderRoute
    // A host delivery can race process restart before its schedule ID was stored.
    // Only the exact existing catalog entry can repair that missing binding.
    if(commitmentReminder&&wake?.revision===turn.revision&&!wake.host_schedule_id&&wake.status==='pending'&&
      turn.scheduleId&&turn.occurrenceAt===wake.due_at&&event.envelope.session_id===sessionId&&this.#commitmentCurrent(event,wake)){
      const timing=this.schedule()
      const matches=timing?.catalog?await this.#commitmentScheduleEntries(timing,event,wake):[]
      if(matches.length!==1||matches[0].id!==turn.scheduleId||this.#turns.get(sessionId)!==turn||!this.#commitmentCurrent(event,wake))
        return {status:'inactive'}
      wake=this.state.getWake(wake.id)
      if(!wake.host_schedule_id)wake=this.state.bindWakeSchedule(wake.id,{expected_revision:wake.revision,schedule_id:turn.scheduleId})
    }
    if (wake?.revision!==turn.revision || event?.envelope.session_id!==sessionId || !wake?.host_schedule_id || wake.due_at>this.now() ||
        !this.state.wakeParentActive(event.id) ||
        turn.scheduleId!==undefined && (turn.scheduleId!==wake.host_schedule_id || turn.occurrenceAt!==wake.due_at)) return {status:'inactive'}
    const origin=event.envelope.route===originReminderRoute
    const current=()=>!this.#closed && this.enabled() && this.#turns.get(sessionId)===turn &&
      this.activeOwner(event.envelope.owner_scope) && this.state.wakeParentActive(event.id) && this.state.getWake(wake.id)?.revision===turn.revision&&
      (!origin||this.#originCurrent(event,wake))&&
      (!commitmentReminder||!!this.#commitmentCurrent(event,wake))
    // The host wakes the agent before committing the matching delivery receipt.
    for (const wait of wakeReceiptBackoff) {
      if (wait) await delay(wait)
      if (!current()) return {status:'inactive'}
      const receipt=await this.schedule()?.history({id:wake.host_schedule_id,limit:4,sessionId})
      if (!current()) return {status:'inactive'}
      if(!this.#matchingWakeReceipt(receipt,wake,sessionId,turn.message_id))continue
      const fired=this.state.fireWake(wake.id,{expected_revision:turn.revision,schedule_id:wake.host_schedule_id,message_id:turn.message_id})
      if (!fired) return {status:'inactive'}
      if(origin)return this.#resumeOrigin(event,wake,fired)
      if(commitmentReminder){
        const commitment=this.#commitmentCurrent(event,wake)
        return commitment?{status:'due',commitment_id:commitment.id,revision:commitment.revision,quote:commitment.quote,
          due_at:new Date(commitment.due_at).toISOString()}: {status:'inactive'}
      }
      return {status:'due',event_id:fired.event.id,reason:wake.data.reason,source_event_id:event.id,
        revision:wake.revision,read_available:typeof this.readWake==='function'&&!!wake.data.snapshot_id}
    }
    return {status:'unconfirmed'}
  }

  #matchingWakeReceipt(receipt,wake,sessionId,messageId){
    if(receipt?.id!==wake.host_schedule_id||!Array.isArray(receipt.records))return null
    return receipt.records.find(row=>typeof row.messageId==='string'&&row.messageId&&
      (messageId===undefined||row.messageId===messageId)&&row.targetSessionId===sessionId&&
      Date.parse(row.scheduledAt)===wake.due_at&&Date.parse(row.deliveredAt)>=wake.due_at)
  }

  #originCurrent(event,wake){
    const source=event?.envelope
    return !!wake&&this.enabled()&&!this.#closed&&source?.route===originReminderRoute&&
      this.#matchesOriginTarget(source.session_id,source.origin_target_revision??0)&&source.expires_at>this.now()&&this.activeOwner(source.owner_scope)&&
      this.state.wakeParentActive(event.id)&&this.state.getWake(wake.id)?.revision===wake.revision&&this.state.originReminderCurrent(event)
  }

  originResumeSource(receiptId){
    const fired=this.state.getEvent(receiptId)
    if(fired?.source!=='wake'||!fired.envelope.wake_id||!fired.envelope.parent_event_id)return null
    const event=this.state.getEvent(fired.envelope.parent_event_id),wake=this.state.getWake(fired.envelope.wake_id)
    if(wake?.status!=='fired'||wake.fired_event_id!==receiptId||fired.envelope.wake_revision!==wake.revision||
      this.now()>=wake.due_at+originReminderGrace||!this.#originCurrent(event,wake))return null
    const settled=this.state.getDecision(receiptId)
    return settled&&settled.data?.status!=='requeued'?null:event.envelope
  }

  originToolHandoff(eventId){
    const event=this.state.getEvent(eventId)
    if(event?.envelope.route!==originToolRoute)return null
    const continuation=this.state.getContinuation(eventId)
    if(!this.#isCurrent(event)||!['claimed','pending','completed'].includes(continuation?.status))return {status:'inactive'}
    return {status:continuation.status==='completed'?'ready':'waiting',source:event.envelope}
  }

  async #resumeOrigin(event,wake,fired){
    const previous=this.state.getDecision(fired.event.id)
    if(previous)return {status:previous.data?.status??'inactive'}
    if(!this.#originCurrent(event,wake)||this.now()>=wake.due_at+originReminderGrace)return {status:'inactive'}
    const {session_id,owner_scope,parent_event_id,original}=event.envelope
    if(!await this.originSession?.(session_id,owner_scope)||!this.#originCurrent(event,wake)||
      this.now()>=wake.due_at+originReminderGrace)return {status:'inactive'}
    const current=this.state.getDecision(fired.event.id)
    if(current)return {status:current.data?.status??'inactive'}
    const origin=this.state.getEvent(parent_event_id)
    const status=this.resumeOrigin?.(origin,original,fired.event.id)??'inactive'
    if(status!=='waiting')this.state.putDecision({event_id:fired.event.id,expected_revision:0,kind:'stop',data:{status}})
    return {status}
  }

  async #reconcileOriginReminders(canDispatch){
    if(!this.originReminderTarget())return
    for(const wake of this.state.listDueOriginReminders({limit:4})){
      if(!canDispatch())return
      const event=this.state.getEvent(wake.event_id)
      this.state.markOriginReminderChecked(wake)
      if(!this.#originCurrent(event,wake)||this.now()>=wake.due_at+originReminderGrace)continue
      const sessionId=event.envelope.session_id
      let history
      try{history=await this.schedule()?.history({id:wake.host_schedule_id,limit:4,sessionId})}
      catch(error){this.warn(error);continue}
      if(!canDispatch()||!this.#originCurrent(event,wake))continue
      const receipt=this.#matchingWakeReceipt(history,wake,sessionId)
      if(!receipt)continue
      const fired=this.state.fireWake(wake.id,{expected_revision:wake.revision,schedule_id:wake.host_schedule_id,message_id:receipt.messageId})
      if(fired)await this.#resumeOrigin(event,wake,fired)
    }
  }

  async #runTool(row, signal) {
    const claim=this.state.claimTool(row.id,{holder:this.holder,lease_ms:180_000})
    if (claim.status==='reconcile') {
      this.state.reconcileTool(row.id,{attempt:row.attempts,status:'not_started',result:{status:'interrupted'}})
      return
    }
    if (claim.status!=='claimed') return
    const event=this.state.getEvent(row.event_id), finish=(status,result)=>this.state.finishTool(row.id,{token:claim.token,status,result})
    const stillCurrent=()=>!!event&&this.#isCurrent(event,row.decision_revision)
    if (!stillCurrent()) return finish('failed',{status:'原任务已失效'})
    let staged,spec,metadata={}
    try {
      if (row.key===generatedToolKey) {
        spec=validateWorkflowToolSpec(claim.tool.input?.spec)
        const contract_digest=workflowToolSpecDigest(spec)
        if (spec.name!==row.operation || contract_digest!==this.state.getDecision(event.id)?.data.contract_digest)
          throw new Error('开发任务与工具契约不一致')
        metadata={tool_name:spec.name,description:spec.description,...(claim.tool.input.tieba_priority?{tieba_priority:true}:{})}
        await this.mcp.preflight?.({signal,startOrbStack:metadata.tieba_priority===true&&this.#manualOwnerSource(event.envelope)})
        if (!stillCurrent()) return finish('failed',{status:'原任务已失效',...metadata})
      }
      const source=await this.host.develop({event,job:claim.tool,signal})
      if (!stillCurrent()) return finish('failed',{status:'原任务已失效',...metadata})
      staged=await this.mcp.stage({taskId:row.id,source})
      const proof=await this.mcp.verify({digest:staged.digest,...(spec?{spec}:{}),signal})
      if (spec && (proof.spec_digest!==workflowToolSpecDigest(spec) || proof.tool!==spec.name || proof.digest!==staged.digest))
        throw Object.assign(new Error('工具验证回执与开发任务不一致'),{code:'mcp_artifact_unverified'})
      if (!stillCurrent()) return finish('failed',{status:'原任务已失效',...metadata})
      const scope=event.envelope.owner_scope
      const mayAutoEnable=spec?this.#automatic(spec):this.options.allowCompare===true
      let artifact=this.state.putArtifact({event_id:event.id,decision_revision:row.decision_revision,key:staged.digest,
        owner_scope:scope,body:{digest:staged.digest,job_id:row.id,tool:spec?.name??toolName,verified:true,fixtures:proof.fixtures,
          ...(mayAutoEnable&&spec?.access?{auto_public:true}:{}),
          ...(metadata.tieba_priority?{tieba_priority:true,auto_priority:mayAutoEnable}:{}),
          ...(spec?{contract_digest:proof.spec_digest,description:spec.description,...(spec.access?{access:spec.access}:{})}:{})},expires_at:event.envelope.expires_at})
      if(mayAutoEnable)artifact=this.state.approveArtifact(artifact.id,{owner_scope:scope,digest:artifact.digest})
      return finish('completed',{status:artifact.status==='approved'?'ready':'等待主人授权',artifact_id:artifact.id,...metadata})
    } catch (error) {
      const status=statuses[error?.code]??'开发会话未完成'
      if (staged && stillCurrent()) this.state.putArtifact({event_id:event.id,decision_revision:row.decision_revision,key:'draft:'+staged.digest,
        owner_scope:event.envelope.owner_scope,body:{digest:staged.digest,job_id:row.id,tool:spec?.name??toolName,verified:false},expires_at:event.envelope.expires_at})
      const retryable=!signal.aborted && stillCurrent() && !['mcp_sandbox_unavailable','mcp_sandbox_cleanup_failed'].includes(error?.code)
      return finish(retryable?'retryable':'failed',{status,...metadata})
    }
  }

  async #resume(row, ownerQueue) {
    const event=this.state.getEvent(row.event_id)
    if (!event) return
    const claim=this.state.claimContinuation(row.event_id,{holder:this.holder,lease_ms:90_000})
    if (claim.status==='reconcile') {
      let recorded=false
      try { recorded=await this.host.checkContinuation(event,claim.continuation) } catch (error) { this.warn(error) }
      const current=this.state.getContinuation(event.id)
      if (current?.status!=='dispatched' || current.dispatch_revision!==claim.continuation.dispatch_revision) return
      this.state.reconcileContinuation(event.id,{request_id:row.request_id,dispatch_revision:claim.continuation.dispatch_revision,
        status:recorded?'completed':'unknown',result:claim.continuation.result})
      return
    }
    if (claim.status!=='claimed') return
    const release=()=>this.state.releaseContinuation(event.id,{token:claim.token})
    if (!this.#isCurrent(event,row.decision_revision)) {
      this.state.dropContinuation(event.id,{token:claim.token,reason:'原任务已取消或过期'})
      return
    }
    const continuation=claim.continuation
    const result=this.state.getTool(continuation.tool_id)?.result??{status:'开发未完成'}
    const artifactStatus=()=>result.artifact_id && this.state.getArtifact(result.artifact_id,{owner_scope:event.envelope.owner_scope})?.status
    try {
      const status=artifactStatus()
      if (status==='pending') return release()
      if (status==='revoked') return this.state.dropContinuation(event.id,{token:claim.token,reason:'工具授权已撤销'})
      let resumeResult=result
      if (status==='approved') resumeResult={...result,status:'ready'}
      else if (result.artifact_id) resumeResult={status:status==='denied'?'主人未授权':'工具版本已失效',
        ...(result.tool_name?{tool_name:result.tool_name,description:result.description}:{})}
      if(event.envelope.route===originToolRoute){
        const resumed=this.resumeOrigin?.(this.state.getEvent(event.envelope.parent_event_id),event.envelope.original,event.id)
        if(resumed==='waiting')return release()
        if(resumed!=='requeued')return this.state.dropContinuation(event.id,{token:claim.token,reason:'原活动无法安全恢复'})
        this.state.completeOriginToolContinuation(event.id,{token:claim.token,result:resumeResult})
        return
      }
      const origin=this.#continuationOrigin(event,continuation.decision_revision)
      if(!origin)return release()
      const dispatch=await this.host.prepareContinuation(event,continuation,resumeResult,origin)
      if (!dispatch) return release()
      if (!this.#isCurrent(event,row.decision_revision) || !ownerQueue && !this.idle()) return release()
      if (artifactStatus()==='revoked') return this.state.dropContinuation(event.id,{token:claim.token,reason:'工具授权已撤销'})
      this.state.markContinuationDispatched(event.id,{token:claim.token,message_id:dispatch.message_id})
      dispatch.send()
    } catch (error) {
      if (this.state.getContinuation(event.id)?.status==='claimed') release()
      this.warn(error)
    }
  }

  #manualOwnerSource(source){
    return isWorkflowManualOwnerSource(source)&&this.activeOwner(source.owner_scope)
  }

  #localOwnerEvent(eventId, key) {
    if (!ownerToolKeys.includes(key)) return
    const event=this.state.getEvent(eventId),source=event?.envelope
    if (this.#manualOwnerSource(source)||key===generatedToolKey&&(source?.route===wakeToolRoute&&this.#currentWakeTool(event)||
      source?.route===originToolRoute&&this.activeOwner(source.owner_scope))) return event
  }

  #ownerSessionReady(event) {
    // Expired jobs still settle through the durable claim without starting a model.
    return event.envelope.expires_at<=this.now() || this.ownerIdle(event)
  }

  async pulse() {
    if (!this.enabled() || this.#closed || this.#pending) return
    const controller=new AbortController()
    const canDispatch=()=>!controller.signal.aborted && this.enabled()
    const queue=()=>this.idle()?null:ownerToolKeys
    const run=(async()=>{
      await this.#reconcileOriginReminders(canDispatch)
      if(canDispatch())await this.#reconcileCommitmentReminders(canDispatch)
      if(!canDispatch())return
      const readyContinuations=this.state.listReadyContinuations({limit:4,keys:queue()})
      for (const row of readyContinuations) {
        const ownerEvent=this.#localOwnerEvent(row.event_id,this.state.getTool(row.tool_id)?.key)
        if (ownerEvent ? !await this.#ownerSessionReady(ownerEvent) : !this.idle()) continue
        if (!canDispatch()) return
        await this.#resume(row,!!ownerEvent)
        if (ownerEvent && !this.idle()) return
      }
      if (!canDispatch()) return
      for (const row of this.state.listReadyTools({limit:8,keys:queue()})) {
        const ownerEvent=this.#localOwnerEvent(row.event_id,row.key)
        if (ownerEvent ? !await this.#ownerSessionReady(ownerEvent) : !this.idle()) continue
        if (!canDispatch()) return
        await this.#runTool(row,controller.signal)
        return
      }
    })()
    this.#pending={run,controller}
    try { await run } finally { this.#pending=undefined }
  }

  async close() {
    this.#abortInvocations()
    this.#pending?.controller.abort()
    await this.#pending?.run.catch(this.warn)
    this.#closed=true
    this.#state?.close()
  }
}
