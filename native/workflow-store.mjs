import {createHash,randomUUID} from 'node:crypto'
import {lstatSync,openSync,closeSync} from 'node:fs'
import {basename,isAbsolute} from 'node:path'
import {DatabaseSync} from 'node:sqlite'

export const NATIVE_WORKFLOW_APPLICATION_ID=0x44535746
export const NATIVE_WORKFLOW_SCHEMA_VERSION=1
export const NATIVE_WORKFLOW_WAKE_TOOL_ROUTE='wake_tool'
export const WORKFLOW_CONTINUATION_TURN_RESULT='continuation_turn_result'
export const NATIVE_WORKFLOW_ORIGIN_REMINDER_ROUTE='native_origin_reminder'
export const NATIVE_WORKFLOW_ORIGIN_TOOL_ROUTE='native_origin_tool'
const decisionKinds=new Set(['reply','refuse','silence','read','act','wake','build_tool','use_tool','stop'])
const terminalDecisions=new Set(['silence','stop'])
const continuationDecisions=new Set(['read','reply','refuse','silence','stop'])
const sdkTurnStatus=new Map([['completed','completed'],['blocked','blocked'],['aborted','aborted'],['error','failed'],['max-tokens','incomplete']])
const turnStatuses=new Set([...sdkTurnStatus.values(),'unknown'])
const channelReplyDecisions=new Set(['reply','refuse'])
const channelPlatforms=new Set(['qq','tieba','bilibili'])
const jobResults=new Set(['completed','failed','unknown'])
const defaultLease=60_000

const schema=`
CREATE TABLE events (
  id TEXT PRIMARY KEY, source TEXT NOT NULL, source_key TEXT NOT NULL,
  envelope TEXT NOT NULL, created_at INTEGER NOT NULL, UNIQUE(source,source_key)
) STRICT;
CREATE TABLE decisions (
  event_id TEXT NOT NULL REFERENCES events(id), revision INTEGER NOT NULL,
  kind TEXT NOT NULL, data TEXT NOT NULL, created_at INTEGER NOT NULL,
  PRIMARY KEY(event_id,revision)
) STRICT;
CREATE TABLE tools (
  id TEXT PRIMARY KEY, event_id TEXT NOT NULL, decision_revision INTEGER NOT NULL,
  key TEXT NOT NULL, operation TEXT NOT NULL, input TEXT NOT NULL,
  status TEXT NOT NULL, attempts INTEGER NOT NULL DEFAULT 0,
  holder TEXT, token TEXT, lease_until INTEGER, result TEXT,
  created_at INTEGER NOT NULL, updated_at INTEGER NOT NULL,
  FOREIGN KEY(event_id,decision_revision) REFERENCES decisions(event_id,revision),
  UNIQUE(event_id,decision_revision,key)
) STRICT;
CREATE INDEX tools_status ON tools(status,lease_until,created_at);
CREATE TABLE continuations (
  event_id TEXT PRIMARY KEY, decision_revision INTEGER NOT NULL,
  request_id TEXT NOT NULL UNIQUE, tool_id TEXT NOT NULL REFERENCES tools(id),
  status TEXT NOT NULL, holder TEXT, token TEXT, lease_until INTEGER, result TEXT,
  created_at INTEGER NOT NULL, updated_at INTEGER NOT NULL, dispatched_at INTEGER,
  dispatch_revision INTEGER NOT NULL DEFAULT 0,
  FOREIGN KEY(event_id,decision_revision) REFERENCES decisions(event_id,revision)
) STRICT;
CREATE INDEX continuations_status ON continuations(status,lease_until,created_at);
CREATE TABLE artifacts (
  id TEXT PRIMARY KEY, event_id TEXT NOT NULL, decision_revision INTEGER NOT NULL,
  key TEXT NOT NULL, owner_scope TEXT NOT NULL, digest TEXT NOT NULL, body TEXT NOT NULL,
  status TEXT NOT NULL, created_at INTEGER NOT NULL, expires_at INTEGER,
  approved_at INTEGER, revoked_at INTEGER,
  FOREIGN KEY(event_id,decision_revision) REFERENCES decisions(event_id,revision),
  UNIQUE(event_id,decision_revision,key,owner_scope)
) STRICT;
CREATE INDEX artifacts_owner ON artifacts(owner_scope,created_at);
CREATE TABLE wakes (
  id TEXT PRIMARY KEY, event_id TEXT NOT NULL REFERENCES events(id), revision INTEGER NOT NULL,
  due_at INTEGER NOT NULL, data TEXT NOT NULL, status TEXT NOT NULL,
  fired_event_id TEXT REFERENCES events(id), updated_at INTEGER NOT NULL,
  host_schedule_id TEXT UNIQUE
) STRICT;
CREATE INDEX wakes_due ON wakes(status,due_at);
CREATE UNIQUE INDEX wakes_fired_event ON wakes(fired_event_id);
CREATE VIEW active_events AS SELECT id FROM events
  WHERE source<>'wake' OR json_extract(envelope,'$.wake_id') IS NULL
  OR EXISTS (SELECT 1 FROM wakes WHERE wakes.fired_event_id=events.id AND wakes.status='fired');
`

// An additive extension of the v1 ledger. Earlier versions ignore these
// references and can still open the same database during rollback.
const channelActionsSchema=`
CREATE TABLE IF NOT EXISTS channel_actions (
  action_id TEXT NOT NULL, platform TEXT NOT NULL, request_digest TEXT NOT NULL,
  event_id TEXT NOT NULL, decision_revision INTEGER NOT NULL, created_at INTEGER NOT NULL,
  PRIMARY KEY(action_id,event_id),
  FOREIGN KEY(event_id,decision_revision) REFERENCES decisions(event_id,revision)
) STRICT;
CREATE INDEX IF NOT EXISTS channel_actions_event ON channel_actions(event_id,created_at);
CREATE TABLE IF NOT EXISTS channel_approvals (
  action_id TEXT PRIMARY KEY, platform TEXT NOT NULL, request_digest TEXT NOT NULL,
  authorization TEXT NOT NULL
) STRICT;
`

function requiredText(value,label,max=512){
  if(typeof value!=='string' || !value.trim() || value.length>max)throw new TypeError(`${label} 无效`)
  return value
}

function channelActionIdentity({action_id,platform,request_digest}){
  if(typeof action_id!=='string'||!/^action:[a-f0-9]{64}$/.test(action_id)||!channelPlatforms.has(platform)||
    typeof request_digest!=='string'||!/^[a-f0-9]{64}$/.test(request_digest))throw new TypeError('渠道动作标识无效')
}

function timestamp(value,label){
  if(!Number.isSafeInteger(value) || value<0)throw new TypeError(`${label} 无效`)
  return value
}

function limitRows(value=100){
  if(!Number.isInteger(value) || value<1 || value>1000)throw new TypeError('记录数量须为 1 至 1000')
  return value
}

function record(value,label){
  if(!value || typeof value!=='object' || Object.getPrototypeOf(value)!==Object.prototype)throw new TypeError(`${label} 须为对象`)
  return value
}

function canonicalJson(value){
  const encoded=JSON.stringify(value,(_key,item)=>{
    if(item===null || typeof item==='boolean' || typeof item==='string' || Number.isFinite(item))return item
    if(Array.isArray(item))return item
    if(item && typeof item==='object' && Object.getPrototypeOf(item)===Object.prototype){
      return Object.fromEntries(Object.keys(item).sort().map(key=>[key,item[key]]))
    }
    throw new TypeError('流程数据须为 JSON 值')
  })
  if(Buffer.byteLength(encoded)>1_048_576)throw new RangeError('流程数据超过 1 MiB')
  return encoded
}

function digest(text){return createHash('sha256').update(text).digest('hex')}
function stableId(kind,...parts){return `${kind}:${digest(canonicalJson(parts))}`}

export function workflowEventId(source,sourceKey){return stableId('event',source,sourceKey)}

export function workflowTurnStatus(reasonKind){return sdkTurnStatus.get(reasonKind)??'unknown'}
export function isWorkflowTurnStatus(status){return turnStatuses.has(status)}

function decode(row,...keys){
  if(!row)return null
  const decoded={...row}
  for(const key of keys)decoded[key]=row[key]===null?null:JSON.parse(row[key])
  delete decoded.token
  return decoded
}

function firedWakeBinding(db,{id,expected_revision,event_id,fired_event_id,schedule_id,message_id}={}){
  if(!Number.isSafeInteger(expected_revision)||[id,event_id,fired_event_id,schedule_id,message_id].some(value=>typeof value!=='string'||!value))return null
  const binding=db.prepare(`SELECT parent.envelope parent_envelope,
    (SELECT kind FROM decisions WHERE event_id=parent.id ORDER BY revision DESC LIMIT 1) parent_decision,
    (SELECT kind FROM decisions WHERE event_id=fired.id ORDER BY revision DESC LIMIT 1) fired_decision
    FROM wakes w JOIN events parent ON parent.id=w.event_id JOIN events fired ON fired.id=w.fired_event_id
    JOIN active_events active ON active.id=parent.id
    WHERE w.id=? AND w.status='fired' AND w.revision=? AND w.event_id=? AND w.fired_event_id=? AND w.host_schedule_id=?
    AND json_extract(fired.envelope,'$.message_id')=?`).get(id,expected_revision,event_id,fired_event_id,schedule_id,message_id)
  return binding&&!terminalDecisions.has(binding.parent_decision)?binding:null
}

export function isWorkflowManualOwnerSource(source){
  return source?.source==='manual'&&source.platform==='harness'&&source.route==='local'&&source.visibility==='owner'&&
    source.actor_uid==='local-owner'&&source.conversation_id==='local-owner'&&source.original_task_id===source.source_message_id
}

/** The same reminder binding governs availability in the task and in the catalog. */
export function readWorkflowWakeToolCurrent(db,envelope){
  const scope=envelope?.wake_scope
  if(envelope?.source!=='idle'||!scope||scope.fired_event_id!==envelope.source_message_id)return false
  const binding=firedWakeBinding(db,scope)
  if(!binding||terminalDecisions.has(binding.fired_decision))return false
  const parent=JSON.parse(binding.parent_envelope)
  return isWorkflowManualOwnerSource(parent)&&parent.session_id===envelope.session_id&&
    parent.owner_scope===envelope.owner_scope&&parent.original_task_id===envelope.original_task_id
}

export function readWorkflowContinuationEnded(db,eventId){
  const result=db.prepare(`SELECT d.kind FROM continuations c
    JOIN events e ON e.source='task_result' AND e.source_key=c.request_id
      AND json_extract(e.envelope,'$.parent_event_id')=c.event_id
      AND json_extract(e.envelope,'$.decision_revision')=c.decision_revision
    JOIN decisions d ON d.event_id=e.id WHERE c.event_id=?
    ORDER BY d.revision DESC LIMIT 1`).get(eventId)
  return terminalDecisions.has(result?.kind)
}

export function readWorkflowOriginToolCurrent(db,envelope){
  if(envelope?.route!==NATIVE_WORKFLOW_ORIGIN_TOOL_ROUTE)return false
  const parent=db.prepare('SELECT revision,kind,data FROM decisions WHERE event_id=? ORDER BY revision DESC LIMIT 1').get(envelope.parent_event_id)
  return parent?.kind==='build_tool'&&parent.revision===envelope.origin_decision_revision&&
    JSON.parse(parent.data).origin_tool_event_id===workflowEventId(envelope.source,envelope.source_key)
}

export function projectWorkflowArtifactStatus(row,at,isCurrent){
  if(row.status==='denied'||row.status==='revoked')return row.status
  if(row.expires_at!==null&&row.expires_at<=at)return 'expired'
  return isCurrent()?row.status:'stale'
}

function secureFile(file){
  if(typeof file!=='string' || !isAbsolute(file) || basename(file)==='companion.sqlite')throw new TypeError('须指定独立流程数据库绝对路径')
  try{closeSync(openSync(file,'wx',0o600))}
  catch(error){if(error.code!=='EEXIST')throw error}
  if(!lstatSync(file).isFile())throw new TypeError('流程数据库须为普通文件')
}

export class NativeWorkflowStore{
  #db
  #now

  constructor({file,now=Date.now}){
    secureFile(file)
    this.#now=now
    this.#db=new DatabaseSync(file)
    try{
      this.#db.exec('PRAGMA busy_timeout=5000; PRAGMA foreign_keys=ON;')
      this.#transaction(()=>{
        const app=this.#one('PRAGMA application_id').application_id
        const version=this.#one('PRAGMA user_version').user_version
        if(app!==NATIVE_WORKFLOW_APPLICATION_ID || version!==NATIVE_WORKFLOW_SCHEMA_VERSION){
          if(app!==0 || version!==0 || this.#one('SELECT 1 FROM sqlite_schema LIMIT 1'))throw new Error('无法打开现有流程数据库，格式不受支持')
          this.#db.exec(`${schema} PRAGMA application_id=${NATIVE_WORKFLOW_APPLICATION_ID}; PRAGMA user_version=${NATIVE_WORKFLOW_SCHEMA_VERSION};`)
        }
        this.#db.exec(channelActionsSchema)
      })
      this.#db.exec('PRAGMA journal_mode=WAL; PRAGMA synchronous=FULL;')
    }catch(error){this.close();throw error}
  }

  close(){this.#db?.close();this.#db=null}
  #time(){return timestamp(this.#now(),'当前时间')}
  #one(sql,...params){return this.#db.prepare(sql).get(...params)}
  #all(sql,...params){return this.#db.prepare(sql).all(...params)}
  #run(sql,...params){return this.#db.prepare(sql).run(...params)}

  #transaction(write){
    this.#db.exec('BEGIN IMMEDIATE')
    try{const result=write();this.#db.exec('COMMIT');return result}
    catch(error){this.#db.exec('ROLLBACK');throw error}
  }

  #recordEvent(envelope,at){
    const source=requiredText(envelope.source,'事件来源')
    const sourceKey=requiredText(envelope.source_key??envelope.idempotency_key??envelope.event_key??envelope.id,'来源事件标识')
    const id=workflowEventId(source,sourceKey)
    const result=this.#run('INSERT INTO events VALUES (?,?,?,?,?) ON CONFLICT(source,source_key) DO NOTHING',
      id,source,sourceKey,canonicalJson(envelope),at)
    return {event:this.getEvent(id),duplicate:result.changes===0}
  }

  recordEvent(envelope){
    record(envelope,'事件')
    return this.#transaction(()=>this.#recordEvent(envelope,this.#time()))
  }

  getEvent(id){return decode(this.#one('SELECT * FROM events WHERE id=?',id),'envelope')}

  #activeEvent(id){return Boolean(this.#one('SELECT 1 FROM active_events WHERE id=?',id))}

  getDecision(eventId){
    return decode(this.#one('SELECT * FROM decisions WHERE event_id=? ORDER BY revision DESC LIMIT 1',eventId),'data')
  }

  putDecision(decision){
    return this.#transaction(()=>this.#writeDecision(decision))
  }

  putDecisionWithTool(decision,{key,operation,input}={}){
    return this.#transaction(()=>{
      const {event_id,revision}=this.#writeDecision(decision)
      return this.#writeToolRequest({event_id,decision_revision:revision,key,operation,input})
    })
  }

  putOriginTool({origin,scope,original,owner_scope,session_id,target_revision,expires_at,data,request}){
    return this.#transaction(()=>{
      const previous=this.getDecision(origin.id),revision=(previous?.revision??0)+1
      if(this.channelActions(origin.id).length)throw new Error('原活动已有发表记录，不能挂起开发')
      if(previous?.kind==='wake'&&previous.data.turn_id===scope.turn_id&&previous.data.origin_wake_id){
        const wake=this.getWake(previous.data.origin_wake_id)
        if(wake&&(wake.status!=='canceled'||wake.data?.origin_registered===true))throw new Error('本轮原活动已经延期')
      }
      const {event,duplicate}=this.#recordEvent({source:'task_result',source_key:stableId('origin_tool',origin.id),
        route:NATIVE_WORKFLOW_ORIGIN_TOOL_ROUTE,visibility:'owner',session_id,owner_scope,expires_at,
        origin_target_revision:target_revision,parent_event_id:origin.id,origin_decision_revision:revision,
        original_task_id:origin.envelope.original_task_id,original},this.#time())
      if(duplicate)throw new Error('此原活动已经提交过工具开发')
      this.#writeDecision({event_id:origin.id,expected_revision:revision-1,kind:'build_tool',
        data:{session_id:scope.session_id,turn_id:scope.turn_id,origin_tool_event_id:event.id}})
      const decision=this.#writeDecision({event_id:event.id,expected_revision:0,kind:'build_tool',data})
      const {tool}=this.#writeToolRequest({event_id:event.id,decision_revision:decision.revision,...request})
      return {event,tool}
    })
  }

  originToolCurrent(envelope){return readWorkflowOriginToolCurrent(this.#db,envelope)}

  originToolRequested(originId){return !!this.getEvent(workflowEventId('task_result',stableId('origin_tool',originId)))}

  #writeDecision({event_id,expected_revision,kind,data=null}){
    timestamp(expected_revision,'预期决定版本')
    if(!decisionKinds.has(kind))throw new TypeError('不支持的流程决定')
    const encoded=canonicalJson(data)
    if(!this.getEvent(event_id))throw new Error('流程事件不存在')
    if(!this.#activeEvent(event_id))throw new Error('提醒已取消或改期')
    const current=this.getDecision(event_id)
    if((current?.revision??0)!==expected_revision)throw new Error('流程决定版本已更新')
    if(current && terminalDecisions.has(current.kind)){
      if(current.kind===kind && canonicalJson(current.data)===encoded)return current
      throw new Error('流程决定已结束')
    }
    this.#run('INSERT INTO decisions VALUES (?,?,?,?,?)',event_id,expected_revision+1,kind,encoded,this.#time())
    return this.getDecision(event_id)
  }

  #current(row){return this.#activeEvent(row.event_id) && this.getDecision(row.event_id)?.revision===row.decision_revision}

  #requireCurrent(eventId,revision){
    const decision=this.getDecision(eventId)
    if(!decision || decision.revision!==revision || terminalDecisions.has(decision.kind) || !this.#activeEvent(eventId))
      throw new Error('流程决定已失效')
    return decision
  }

  #channelDecision(eventId,revision,platform){
    const decision=this.#requireCurrent(eventId,revision)
    const {envelope}=this.getEvent(eventId)
    if(!(envelope.source==='activity'?decision.kind==='act':channelReplyDecisions.has(decision.kind)))throw new Error('当前流程决定没有授权渠道发送')
    if(envelope.platform!==platform)throw new Error('渠道动作与原事件的平台不符')
    const conversation=envelope.source==='activity'?envelope.original_task_id:envelope.conversation_id
    return [requiredText(envelope.account_uid,'原事件账号'),requiredText(decision.data?.session_id??envelope.session_id,'执行会话'),
      requiredText(conversation,'原事件范围')]
  }

  #bindings(actionId){
    return this.#all('SELECT * FROM channel_actions WHERE action_id=? ORDER BY event_id',actionId).map(row=>({...row}))
  }

  bindChannelAction(input){
    const {action_id,platform,request_digest,decisions,exclusive=false}=record(input,'渠道动作')
    channelActionIdentity(input)
    if(typeof exclusive!=='boolean')throw new TypeError('原事件发送范围无效')
    if(!Array.isArray(decisions)||decisions.length<1||decisions.length>100)throw new TypeError('渠道动作须关联一次或多次原事件决定')
    const bindings=new Map()
    for(const item of decisions){
      const {event_id,decision_revision}=record(item,'渠道动作决定')
      requiredText(event_id,'原事件编号')
      timestamp(decision_revision,'原决定版本')
      if(bindings.has(event_id))throw new Error('渠道动作重复关联同一原事件')
      bindings.set(event_id,decision_revision)
    }
    return this.#transaction(()=>{
      const previous=this.#bindings(action_id)
      if(previous.length && (previous.length!==bindings.size||previous.some(row=>row.platform!==platform||
        row.request_digest!==request_digest||bindings.get(row.event_id)!==row.decision_revision)))throw new Error('该渠道动作的决定范围或正文目标已冻结')
      let scope
      for(const [eventId,revision] of bindings){
        const current=this.#channelDecision(eventId,revision,platform)
        if(scope&&current.some((value,index)=>value!==scope[index]))throw new Error('渠道动作不能跨账号或对话关联原事件')
        if(exclusive&&this.#one('SELECT 1 FROM channel_actions WHERE event_id=? AND action_id<>?',eventId,action_id))
          throw new Error('这条原事件已关联一笔渠道回复')
        scope=current
      }
      if(previous.length)return previous
      const at=this.#time()
      for(const [eventId,revision] of bindings)this.#run('INSERT INTO channel_actions VALUES (?,?,?,?,?,?)',
        action_id,platform,request_digest,eventId,revision,at)
      return this.#bindings(action_id)
    })
  }

  assertChannelAction(input){
    channelActionIdentity(input)
    const {action_id,platform,request_digest}=input
    return this.#transaction(()=>{
      const rows=this.#bindings(action_id)
      for(const row of rows){
        if(row.platform!==platform||row.request_digest!==request_digest)throw new Error('渠道动作的账号范围或正文目标已变化')
        this.#channelDecision(row.event_id,row.decision_revision,platform)
      }
      return rows
    })
  }

  channelActions(eventId,{limit=100}={}){
    return this.#all('SELECT * FROM channel_actions WHERE event_id=? ORDER BY created_at,action_id LIMIT ?',
      eventId,limitRows(limit)).map(row=>({...row}))
  }

  channelApproval(input){
    channelActionIdentity(input)
    const row=this.#one('SELECT * FROM channel_approvals WHERE action_id=?',input.action_id)
    if(!row)return ''
    if(row.platform!==input.platform||row.request_digest!==input.request_digest)throw new Error('受控动作原始审批与当前原稿不一致')
    return row.authorization
  }

  storeChannelApproval(input,authorization){
    channelActionIdentity(input)
    requiredText(authorization,'受控动作审批',128)
    return this.#transaction(()=>{
      const previous=this.channelApproval(input)
      if(previous)return previous
      this.#run('INSERT INTO channel_approvals VALUES (?,?,?,?)',input.action_id,input.platform,input.request_digest,authorization)
      return authorization
    })
  }

  requestTool(request){
    return this.#transaction(()=>this.#writeToolRequest(request))
  }

  #writeToolRequest({event_id,decision_revision,key,operation,input=null}){
    requiredText(key,'工具步骤标识')
    requiredText(operation,'工具操作')
    const id=stableId('tool',event_id,decision_revision,key)
    const encoded=canonicalJson(input)
    const previous=this.#one('SELECT * FROM tools WHERE id=?',id)
    if(previous){
      if(previous.operation!==operation || previous.input!==encoded)throw new Error('该工具步骤已登记不同参数')
      return {tool:decode(previous,'input','result'),duplicate:true}
    }
    this.#requireCurrent(event_id,decision_revision)
    const at=this.#time()
    this.#run(`INSERT INTO tools(id,event_id,decision_revision,key,operation,input,status,created_at,updated_at)
      VALUES (?,?,?,?,?,?,'pending',?,?)`,id,event_id,decision_revision,key,operation,encoded,at,at)
    return {tool:this.getTool(id),duplicate:false}
  }

  getTool(id){return decode(this.#one('SELECT * FROM tools WHERE id=?',id),'input','result')}

  listReadyTools({limit,keys=null}={}){
    const toolFilter=keys===null?'':' AND t.key IN (SELECT value FROM json_each(?))'
    return this.#all(`SELECT t.* FROM tools t JOIN decisions d ON d.event_id=t.event_id
      AND d.revision=t.decision_revision
      WHERE ((t.status='pending' AND d.revision=(SELECT MAX(revision) FROM decisions WHERE event_id=t.event_id)
        AND EXISTS (SELECT 1 FROM active_events WHERE id=t.event_id))
        OR (t.status='claimed' AND t.lease_until<=?))${toolFilter} ORDER BY t.created_at,t.id LIMIT ?`,
    this.#time(),...(keys===null?[]:[JSON.stringify(keys)]),limitRows(limit)).map(row=>decode(row,'input','result'))
  }

  #lease(holder,leaseMs,at){
    requiredText(holder,'任务领取者')
    if(!Number.isInteger(leaseMs) || leaseMs<1 || leaseMs>300_000)throw new TypeError('领取时限须为 1 至 300000 毫秒')
    return {token:randomUUID(),until:at+leaseMs}
  }

  claimTool(id,{holder,lease_ms=defaultLease}={}){
    return this.#transaction(()=>{
      const tool=this.getTool(id)
      if(!tool)return {status:'missing',tool}
      const at=this.#time()
      if(tool.status==='claimed')return {status:tool.lease_until>at?'busy':'reconcile',tool}
      if(tool.status!=='pending')return {status:tool.status,tool}
      if(!this.#current(tool))return {status:'stale',tool}
      const {token,until}=this.#lease(holder,lease_ms,at)
      this.#run("UPDATE tools SET status='claimed',attempts=attempts+1,holder=?,token=?,lease_until=?,updated_at=? WHERE id=?",
        holder,token,until,at,id)
      return {status:'claimed',tool:this.getTool(id),token}
    })
  }

  #updateTool(tool,status,result,at){
    this.#run('UPDATE tools SET status=?,holder=NULL,token=NULL,lease_until=NULL,result=?,updated_at=? WHERE id=?',
      status,canonicalJson(result),at,tool.id)
    if(jobResults.has(status) && this.#current(tool)){
      const pending=this.#one("SELECT 1 FROM tools WHERE event_id=? AND decision_revision=? AND status IN ('pending','claimed') LIMIT 1",
        tool.event_id,tool.decision_revision)
      if(!pending)this.#run(`INSERT INTO continuations(event_id,decision_revision,request_id,tool_id,status,created_at,updated_at)
        VALUES (?,?,?,?,'pending',?,?) ON CONFLICT(event_id) DO UPDATE SET decision_revision=excluded.decision_revision,
          tool_id=excluded.tool_id,status='pending',holder=NULL,token=NULL,lease_until=NULL,result=NULL,
          updated_at=excluded.updated_at,dispatched_at=NULL
        WHERE continuations.decision_revision<>excluded.decision_revision AND continuations.status IN ('pending','claimed')`,
      tool.event_id,tool.decision_revision,stableId('continuation',tool.event_id),tool.id,at,at)
    }
    return this.getTool(tool.id)
  }

  finishTool(id,{token,status,result=null}){
    requiredText(token,'工具领取凭据')
    if(status!=='retryable' && !jobResults.has(status))throw new TypeError('无效的工具执行结果')
    return this.#transaction(()=>{
      const tool=this.#one('SELECT * FROM tools WHERE id=?',id)
      if(tool?.status!=='claimed' || tool.token!==token)throw new Error('工具领取凭据已失效')
      const next=status==='retryable'?(tool.attempts<2?'pending':'failed'):status
      return this.#updateTool(tool,next,result,this.#time())
    })
  }

  reconcileTool(id,{attempt,status,result=null}){
    timestamp(attempt,'工具执行次数')
    if(status!=='not_started' && !jobResults.has(status))throw new TypeError('无效的工具核对结果')
    return this.#transaction(()=>{
      const at=this.#time()
      const tool=this.getTool(id)
      if(tool?.status!=='claimed' || tool.attempts!==attempt || tool.lease_until>at)throw new Error('工具任务仍在处理或核对版本不匹配')
      const next=status==='not_started'?(tool.attempts<2 && this.#current(tool)?'pending':'failed'):status
      return this.#updateTool(tool,next,result,at)
    })
  }

  getContinuation(eventId){return decode(this.#one('SELECT * FROM continuations WHERE event_id=?',eventId),'result')}

  listReadyContinuations({limit,keys=null}={}){
    const now=this.#time()
    const toolFilter=keys===null?'':' AND t.key IN (SELECT value FROM json_each(?))'
    return this.#all(`SELECT c.* FROM continuations c JOIN decisions d ON d.event_id=c.event_id
      AND d.revision=c.decision_revision
      JOIN tools t ON t.id=c.tool_id
      LEFT JOIN artifacts a ON a.id=json_extract(t.result,'$.artifact_id')
        AND a.event_id=c.event_id AND a.decision_revision=c.decision_revision
      WHERE ((d.revision=(SELECT MAX(revision) FROM decisions WHERE event_id=c.event_id)
        AND EXISTS (SELECT 1 FROM active_events WHERE id=c.event_id)
        AND (a.status IS NOT 'pending' OR a.expires_at<=?)
        AND (c.status='pending' OR (c.status='claimed' AND c.lease_until<=?)))
        OR (c.status='dispatched' AND c.lease_until<=?))${toolFilter}
      ORDER BY c.created_at,c.event_id LIMIT ?`,now,now,now,...(keys===null?[]:[JSON.stringify(keys)]),limitRows(limit)).map(row=>decode(row,'result'))
  }

  claimContinuation(eventId,{holder,lease_ms=defaultLease}={}){
    return this.#transaction(()=>{
      const continuation=this.getContinuation(eventId)
      if(!continuation)return {status:'waiting',continuation}
      const at=this.#time()
      if(continuation.status==='dispatched')return {status:continuation.lease_until>at?'busy':'reconcile',continuation}
      if(continuation.status==='claimed' && continuation.lease_until>at)return {status:'busy',continuation}
      if(continuation.status!=='pending' && continuation.status!=='claimed')return {status:continuation.status,continuation}
      if(!this.#current(continuation))return {status:'stale',continuation}
      const {token,until}=this.#lease(holder,lease_ms,at)
      this.#run("UPDATE continuations SET status='claimed',holder=?,token=?,lease_until=?,updated_at=? WHERE event_id=?",
        holder,token,until,at,eventId)
      return {status:'claimed',continuation:this.getContinuation(eventId),token}
    })
  }

  markContinuationDispatched(eventId,{token,message_id=null}){
    requiredText(token,'续接领取凭据')
    if(message_id!==null)requiredText(message_id,'续接投递消息标识')
    return this.#transaction(()=>{
      const at=this.#time()
      const continuation=this.#one('SELECT * FROM continuations WHERE event_id=?',eventId)
      if(continuation?.status!=='claimed' || continuation.token!==token || continuation.lease_until<=at || !this.#current(continuation))
        throw new Error('续接领取凭据已失效')
      this.#run("UPDATE continuations SET status='dispatched',dispatched_at=?,updated_at=?,dispatch_revision=dispatch_revision+1,result=? WHERE event_id=?",
        at,at,canonicalJson(message_id===null?null:{message_id}),eventId)
      return this.getContinuation(eventId)
    })
  }

  completeOriginToolContinuation(eventId,{token,result}){
    requiredText(token,'续接领取凭据')
    return this.#transaction(()=>{
      const continuation=this.#one('SELECT * FROM continuations WHERE event_id=?',eventId),at=this.#time()
      if(continuation?.status!=='claimed'||continuation.token!==token||continuation.lease_until<=at||!this.#current(continuation)||
        this.getEvent(eventId)?.envelope.route!==NATIVE_WORKFLOW_ORIGIN_TOOL_ROUTE)throw new Error('原活动续接领取凭据已失效')
      this.#run('UPDATE continuations SET dispatched_at=?,dispatch_revision=dispatch_revision+1 WHERE event_id=?',at,eventId)
      return this.#updateContinuation(eventId,'completed',result,at)
    })
  }

  acknowledgeContinuation(eventId,{request_id,message_id}){
    requiredText(message_id,'续接投递消息标识')
    return this.#transaction(()=>{
      const continuation=this.getContinuation(eventId)
      if(!continuation || !['dispatched','completed','unknown'].includes(continuation.status) ||
        continuation.request_id!==request_id || continuation.result?.message_id!==message_id)return null
      if(continuation.status==='completed')return continuation
      return this.#updateContinuation(eventId,'completed',{message_id},this.#time())
    })
  }

  releaseContinuation(eventId,{token}){
    requiredText(token,'续接领取凭据')
    return this.#transaction(()=>{
      const continuation=this.#one('SELECT * FROM continuations WHERE event_id=?',eventId)
      if(continuation?.status!=='claimed' || continuation.token!==token)throw new Error('续接领取凭据已失效')
      return this.#updateContinuation(eventId,'pending',null,this.#time())
    })
  }

  dropContinuation(eventId,{token,reason}){
    requiredText(token,'续接领取凭据')
    requiredText(reason,'续接结束原因',2000)
    return this.#transaction(()=>{
      const continuation=this.#one('SELECT * FROM continuations WHERE event_id=?',eventId)
      if(continuation?.status!=='claimed' || continuation.token!==token)throw new Error('续接领取凭据已失效')
      return this.#updateContinuation(eventId,'failed',{reason},this.#time())
    })
  }

  #updateContinuation(eventId,status,result,at){
    this.#run('UPDATE continuations SET status=?,holder=NULL,token=NULL,lease_until=NULL,result=?,updated_at=? WHERE event_id=?',
      status,canonicalJson(result),at,eventId)
    return this.getContinuation(eventId)
  }

  finishContinuation(eventId,{token,status,result=null}){
    requiredText(token,'续接领取凭据')
    if(!jobResults.has(status))throw new TypeError('无效的续接执行结果')
    return this.#transaction(()=>{
      const continuation=this.#one('SELECT * FROM continuations WHERE event_id=?',eventId)
      if(continuation?.status!=='dispatched' || continuation.token!==token)throw new Error('续接领取凭据已失效')
      return this.#updateContinuation(eventId,status,result,this.#time())
    })
  }

  // A dispatched request may be requeued only after its host verifies it never started.
  reconcileContinuation(eventId,{request_id,dispatch_revision,status,result=null}){
    timestamp(dispatch_revision,'续接发送版本')
    if(status!=='not_started' && !jobResults.has(status))throw new TypeError('无效的续接核对结果')
    return this.#transaction(()=>{
      const at=this.#time()
      const continuation=this.getContinuation(eventId)
      if(continuation?.status!=='dispatched' || continuation.request_id!==request_id ||
          continuation.dispatch_revision!==dispatch_revision || continuation.lease_until>at)
        throw new Error('续接任务仍在处理或核对请求不匹配')
      const next=status==='not_started'?(this.#current(continuation)?'pending':'failed'):status
      return this.#updateContinuation(eventId,next,result,at)
    })
  }

  recordContinuationDecision(eventId,requestId,kind,reason){
    requiredText(requestId,'续接请求标识')
    requiredText(reason,'续接决定原因',2000)
    if(!continuationDecisions.has(kind))throw new TypeError('不支持的续接决定')
    return this.#transaction(()=>{
      const continuation=this.getContinuation(eventId)
      if(!continuation || continuation.request_id!==requestId || !['dispatched','completed'].includes(continuation.status) || !this.#current(continuation))
        throw new Error('续接请求已失效或尚未发送')
      const at=this.#time(),data=canonicalJson({reason})
      const {event,duplicate}=this.#recordEvent({source:'task_result',source_key:requestId,parent_event_id:eventId,
        request_id:requestId,decision_revision:continuation.decision_revision},at)
      if(duplicate){
        const decision=this.getDecision(event.id)
        if(!decision || decision.kind!==kind || canonicalJson(decision.data)!==data)throw new Error('此续接请求已有不同决定')
        return {event,decision,duplicate}
      }
      this.#run('INSERT INTO decisions VALUES (?,?,?,?,?)',event.id,1,kind,data,at)
      return {event,decision:this.getDecision(event.id),duplicate}
    })
  }

  getContinuationDecision(requestId){
    return this.getDecision(workflowEventId('task_result',requestId))
  }

  recordContinuationTurnResult(eventId,{request_id,session_id,message_id,reason_kind,at}){
    timestamp(at,'续接回合结束时间')
    if([request_id,session_id,message_id].some(value=>typeof value!=='string'||!value))return false
    return this.#transaction(()=>{
      const continuation=this.getContinuation(eventId),event=this.getEvent(eventId)
      if(continuation?.status!=='completed'||continuation.request_id!==request_id||
        continuation.result?.message_id!==message_id||event?.envelope.session_id!==session_id||at<continuation.dispatched_at)return false
      const result=this.#recordEvent({source:WORKFLOW_CONTINUATION_TURN_RESULT,source_key:request_id,
        parent_event_id:eventId,decision_revision:continuation.decision_revision,message_id,source_at:at,status:workflowTurnStatus(reason_kind)},this.#time())
      return !result.duplicate
    })
  }

  continuationEnded(eventId){return readWorkflowContinuationEnded(this.#db,eventId)}

  #artifact(row,at){
    const artifact=decode(row,'body')
    if(!artifact)return null
    artifact.status=projectWorkflowArtifactStatus(artifact,at,()=>{
      if(!this.#current(artifact)||this.continuationEnded(artifact.event_id))return false
      const envelope=this.getEvent(artifact.event_id)?.envelope
      if(envelope?.route===NATIVE_WORKFLOW_ORIGIN_TOOL_ROUTE&&!this.originToolCurrent(envelope))return false
      return envelope?.route!==NATIVE_WORKFLOW_WAKE_TOOL_ROUTE||this.wakeToolCurrent(envelope)
    })
    return artifact
  }

  putArtifact({event_id,decision_revision,key,owner_scope,body,expires_at=null}){
    requiredText(key,'产物标识')
    requiredText(owner_scope,'产物主人范围')
    if(expires_at!==null)timestamp(expires_at,'产物到期时间')
    const encoded=canonicalJson(body)
    const checksum=digest(encoded)
    const id=stableId('artifact',event_id,decision_revision,owner_scope,key)
    return this.#transaction(()=>{
      const previous=this.getArtifact(id,{owner_scope})
      if(previous){
        if(previous.digest!==checksum || previous.expires_at!==expires_at)throw new Error('该产物标识已用于不同内容')
        return previous
      }
      this.#requireCurrent(event_id,decision_revision)
      const at=this.#time()
      if(expires_at!==null && expires_at<=at)throw new Error('产物已过期')
      this.#run("INSERT INTO artifacts VALUES (?,?,?,?,?,?,?,'pending',?,?,NULL,NULL)",
        id,event_id,decision_revision,key,owner_scope,checksum,encoded,at,expires_at)
      return this.getArtifact(id,{owner_scope})
    })
  }

  getArtifact(id,{owner_scope}={}){
    requiredText(owner_scope,'产物主人范围')
    return this.#artifact(this.#one('SELECT * FROM artifacts WHERE id=? AND owner_scope=?',id,owner_scope),this.#time())
  }

  listArtifacts({owner_scope,session_id,limit}={}){
    requiredText(owner_scope,'产物主人范围')
    const at=this.#time()
    return this.#all(`SELECT a.* FROM artifacts a JOIN events e ON e.id=a.event_id
      WHERE a.owner_scope=? AND (? IS NULL OR json_extract(e.envelope,'$.session_id')=?)
      ORDER BY a.created_at DESC,a.id LIMIT ?`,owner_scope,session_id??null,session_id??null,limitRows(limit))
      .map(row=>this.#artifact(row,at))
  }

  approveArtifact(id,{owner_scope,digest:checksum}){
    return this.#transaction(()=>{
      const artifact=this.getArtifact(id,{owner_scope})
      if(!artifact || artifact.digest!==checksum || !['pending','approved'].includes(artifact.status))throw new Error('产物不存在、摘要不匹配或已失效')
      if(artifact.status==='pending')this.#run("UPDATE artifacts SET status='approved',approved_at=? WHERE id=?",this.#time(),id)
      return this.getArtifact(id,{owner_scope})
    })
  }

  denyArtifact(id,{owner_scope}){
    return this.#transaction(()=>{
      const artifact=this.getArtifact(id,{owner_scope})
      if(!artifact || artifact.body.verified!==true || !['pending','denied'].includes(artifact.status))
        throw new Error('产物已失效或未在等待授权')
      if(artifact.status==='pending')this.#run("UPDATE artifacts SET status='denied' WHERE id=?",id)
      return this.getArtifact(id,{owner_scope})
    })
  }

  revokeArtifact(id,{owner_scope}){
    return this.#transaction(()=>{
      const artifact=this.getArtifact(id,{owner_scope})
      if(!artifact || artifact.status==='denied')return artifact
      if(artifact.status!=='revoked')this.#run("UPDATE artifacts SET status='revoked',revoked_at=? WHERE id=?",this.#time(),id)
      return this.getArtifact(id,{owner_scope})
    })
  }

  recordInvocation(eventId,artifactId,resultDigest,resultAsset){
    if(typeof resultDigest!=='string' || !/^[a-f0-9]{64}$/.test(resultDigest))throw new TypeError('调用结果摘要无效')
    if(resultAsset!==undefined&&resultAsset!=='asset:'+resultDigest)throw new TypeError('调用产物与结果摘要不一致')
    return this.#transaction(()=>{
      const parent=this.getEvent(eventId),ownerScope=parent?.envelope.owner_scope
      const artifact=ownerScope?this.getArtifact(artifactId,{owner_scope:ownerScope}):null
      if(!artifact || artifact.event_id!==eventId || artifact.status!=='approved')throw new Error('工具产物不属于当前任务或审批已失效')
      return this.#recordEvent({source:'tool_result',source_key:stableId('invocation',eventId,artifactId,resultDigest),
        parent_event_id:eventId,artifact_id:artifactId,artifact_digest:artifact.digest,result_digest:resultDigest,
        ...(resultAsset?{result_asset_id:resultAsset}:{})},this.#time())
    })
  }

  latestToolResult(id,{owner_scope}){
    const artifact=this.getArtifact(id,{owner_scope})
    if(!artifact)return null
    const row=this.#one(`SELECT json_extract(envelope,'$.result_asset_id') asset_id FROM events
      WHERE source='tool_result' AND json_extract(envelope,'$.artifact_id')=?
      AND json_extract(envelope,'$.parent_event_id')=? AND json_type(envelope,'$.result_asset_id')='text'
      ORDER BY created_at DESC,id DESC LIMIT 1`,id,artifact.event_id)
    return /^asset:[a-f0-9]{64}$/.test(row?.asset_id??'')?row.asset_id:null
  }

  getWake(id){return decode(this.#one('SELECT * FROM wakes WHERE id=?',id),'data')}

  putOriginReminder({origin,scope,original,owner_scope,session_id,target_revision=0,due_at,expires_at,reason}){
    if(!Number.isSafeInteger(target_revision)||target_revision<0)throw new Error('延期提醒会话版本无效')
    return this.#transaction(()=>{
      const decision=this.getDecision(origin.id)
      if(this.channelActions(origin.id).length)throw new Error('原任务已有发表记录，无法延期')
      if(decision?.kind==='build_tool'&&decision.data.turn_id===scope.turn_id&&decision.data.origin_tool_event_id)
        throw new Error('本轮原活动已登记开发，无法另外延期')
      if(decision?.kind==='wake'&&decision.data?.turn_id===scope.turn_id)throw new Error('本轮已登记延期')
      const at=this.#time(),revision=(decision?.revision??0)+1
      const {event}=this.#recordEvent({source:'task_result',source_key:stableId('origin_reminder',origin.id,revision),
        route:NATIVE_WORKFLOW_ORIGIN_REMINDER_ROUTE,visibility:'owner',session_id,owner_scope,expires_at,
        parent_event_id:origin.id,origin_decision_revision:revision,original_task_id:origin.envelope.original_task_id,
        ...(target_revision>0?{origin_target_revision:target_revision}:{}),original},at)
      const id='workflow-wake:'+createHash('sha256').update(event.id).digest('hex')
      this.#writeDecision({event_id:origin.id,expected_revision:revision-1,kind:'wake',
        data:{session_id:scope.session_id,turn_id:scope.turn_id,origin_wake_id:id}})
      const wake=this.#writeWake({id,event_id:event.id,expected_revision:0,due_at,data:{reason}})
      return {event,wake}
    })
  }

  originReminderCurrent(event){
    if(event?.envelope.route!==NATIVE_WORKFLOW_ORIGIN_REMINDER_ROUTE)return false
    const decision=this.getDecision(event.envelope.parent_event_id)
    return decision?.kind==='wake'&&decision.revision===event.envelope.origin_decision_revision&&
      decision.data?.origin_wake_id&&this.getWake(decision.data.origin_wake_id)?.event_id===event.id&&
      !this.channelActions(event.envelope.parent_event_id).length
  }

  listDueOriginReminders({limit}={}){
    return this.#all(`SELECT w.* FROM wakes w JOIN events e ON e.id=w.event_id
      WHERE w.status IN ('pending','fired') AND w.host_schedule_id IS NOT NULL AND w.due_at<=?
      AND json_extract(e.envelope,'$.route')=? AND json_extract(e.envelope,'$.expires_at')>?
      AND NOT EXISTS (SELECT 1 FROM decisions WHERE event_id=w.fired_event_id)
      ORDER BY COALESCE(json_extract(w.data,'$.origin_checked_at'),w.updated_at),w.id LIMIT ?`,
      this.#time(),NATIVE_WORKFLOW_ORIGIN_REMINDER_ROUTE,this.#time(),limitRows(limit)).map(row=>decode(row,'data'))
  }

  markOriginReminderChecked(wake){
    this.#run(`UPDATE wakes SET data=json_set(data,'$.origin_checked_at',?) WHERE id=? AND revision=?`,this.#time(),wake.id,wake.revision)
  }

  wakeParentActive(eventId){
    return this.#activeEvent(eventId)&&!terminalDecisions.has(this.getDecision(eventId)?.kind)
  }

  putWake(input){return this.#transaction(()=>this.#writeWake(input))}

  #writeWake({id,expected_revision,event_id,due_at,data=null}){
    requiredText(id,'提醒标识')
    timestamp(expected_revision,'预期提醒版本')
    timestamp(due_at,'提醒时间')
    if(data && Object.hasOwn(data,'host_schedule_id'))throw new Error('须单独绑定宿主定时任务')
    const wake=this.getWake(id)
    if((wake?.revision??0)!==expected_revision || (wake && wake.event_id!==event_id))throw new Error('提醒版本已更新或来源不匹配')
    if(!this.wakeParentActive(event_id))throw new Error('提醒来源任务不存在或已结束')
    this.#run(`INSERT INTO wakes VALUES (?,?,?,?,?,'pending',NULL,?,NULL)
      ON CONFLICT(id) DO UPDATE SET revision=excluded.revision,due_at=excluded.due_at,data=excluded.data,
        status='pending',fired_event_id=NULL,updated_at=excluded.updated_at,host_schedule_id=NULL`,
      id,event_id,expected_revision+1,due_at,canonicalJson(data),this.#time())
    return this.getWake(id)
  }

  bindWakeSchedule(id,{expected_revision,schedule_id}){
    timestamp(expected_revision,'预期提醒版本')
    requiredText(schedule_id,'宿主定时任务标识')
    return this.#transaction(()=>{
      const wake=this.getWake(id)
      if(wake?.status!=='pending' || wake.revision!==expected_revision || !this.wakeParentActive(wake.event_id))
        throw new Error('提醒版本已更新或已结束')
      if(wake.host_schedule_id || this.#one('SELECT 1 FROM wakes WHERE host_schedule_id=?',schedule_id))
        throw new Error('提醒或宿主定时任务已绑定')
      const data=record(wake.data??{},'提醒数据')
      const origin=this.getEvent(wake.event_id)?.envelope.route===NATIVE_WORKFLOW_ORIGIN_REMINDER_ROUTE
      this.#run('UPDATE wakes SET data=?,host_schedule_id=?,updated_at=? WHERE id=?',
        canonicalJson({...data,...(origin?{origin_registered:true}:{}),host_schedule_id:schedule_id}),schedule_id,this.#time(),id)
      return this.getWake(id)
    })
  }

  cancelWake(id,{expected_revision}){return this.#transaction(()=>this.#cancelWake(id,expected_revision))}

  #cancelWake(id,expected_revision){
    timestamp(expected_revision,'预期提醒版本')
    const wake=this.getWake(id)
    if(!wake || wake.revision!==expected_revision)throw new Error('提醒版本已更新或来源不匹配')
    if(wake.status==='canceled')return wake
    this.#run("UPDATE wakes SET revision=revision+1,status='canceled',updated_at=? WHERE id=?",this.#time(),id)
    return this.getWake(id)
  }

  cancelEventWithWake({event_id,expected_revision,wake_id,reason}){
    return this.#transaction(()=>{
      const decision=this.#writeDecision({event_id,expected_revision,kind:'stop',data:{reason}})
      const continuation=this.getContinuation(event_id)
      if(['pending','claimed'].includes(continuation?.status))
        this.#updateContinuation(event_id,'failed',{reason},this.#time())
      const previous=this.getWake(wake_id)
      if(!previous || previous.status==='canceled')return {decision,previous:null}
      if(previous.event_id!==event_id)throw new Error('提醒来源不匹配')
      this.#cancelWake(wake_id,previous.revision)
      return {decision,previous}
    })
  }

  #firedWake(scope){
    if(!firedWakeBinding(this.#db,scope))return null
    return {wake:this.getWake(scope.id),event:this.getEvent(scope.fired_event_id)}
  }

  firedWakeToolCurrent(scope){
    const binding=firedWakeBinding(this.#db,scope)
    return !!binding&&!terminalDecisions.has(binding.fired_decision)
  }

  wakeToolCurrent(envelope){return readWorkflowWakeToolCurrent(this.#db,envelope)}

  updateFiredWake(scope,{due_at,data,reason}){
    return this.#transaction(()=>{
      const current=this.#firedWake(scope)
      if(!current)throw new Error('提醒已失效或来源不匹配')
      const {wake:previous,event}=current,nextRevision=previous.revision+1
      this.#writeDecision({event_id:event.id,expected_revision:this.getDecision(event.id)?.revision??0,
        kind:due_at===undefined?'stop':'wake',data:{reason,wake_revision:nextRevision,...(due_at===undefined?{}:{due_at})}})
      const wake=due_at===undefined?this.#cancelWake(previous.id,previous.revision):
        this.#writeWake({id:previous.id,event_id:previous.event_id,expected_revision:previous.revision,due_at,data})
      return {wake,previous}
    })
  }

  #wakeReadReceipt(eventId,type){
    return decode(this.#one("SELECT * FROM events WHERE source='task_result' AND source_key=?",stableId(type,eventId)),'envelope')
  }

  beginWakeRead(scope){
    return this.#transaction(()=>{
      const current=this.#firedWake(scope)
      if(!current)throw new Error('提醒已失效或来源不匹配')
      const eventId=current.event.id,previous=this.getDecision(eventId)
      if(terminalDecisions.has(previous?.kind))throw new Error('提醒决定已结束')
      const result=this.#wakeReadReceipt(eventId,'wake_read_result')
      if(result)return {claimed:false,status:result.envelope.status,asset_ref:result.envelope.asset_ref}
      const claim=this.#wakeReadReceipt(eventId,'wake_read_claim')
      if(claim)return {claimed:false,status:'unknown'}
      const decision=previous?.kind==='read'?previous:this.#writeDecision({event_id:eventId,
        expected_revision:previous?.revision??0,kind:'read',data:{reason:'核对原帖最新内容'}})
      this.#recordEvent({source:'task_result',source_key:stableId('wake_read_claim',eventId),parent_event_id:eventId,
        type:'wake_read_claim',decision_revision:decision.revision},this.#time())
      return {claimed:true,decision_revision:decision.revision}
    })
  }

  wakeReadCurrent(scope,expected_revision){
    const current=this.#firedWake(scope)
    const decision=current&&this.getDecision(current.event.id)
    return decision?.kind==='read'&&decision.revision===expected_revision
  }

  finishWakeRead(eventId,{status,asset_ref}){
    if(!['read','unavailable','unknown'].includes(status) || (status==='read'?!/^asset:[a-f0-9]{64}$/.test(asset_ref??''):asset_ref!==undefined))
      throw new Error('提醒读取回执无效')
    return this.#transaction(()=>{
      if(!this.#wakeReadReceipt(eventId,'wake_read_claim'))throw new Error('未领取原提醒的读取决定')
      return this.#recordEvent({source:'task_result',source_key:stableId('wake_read_result',eventId),parent_event_id:eventId,
        type:'wake_read_result',status,...(asset_ref===undefined?{}:{asset_ref})},this.#time()).event.envelope
    })
  }

  #fireWake(wake,at,receipt){
    const {event,duplicate}=this.#recordEvent({source:'wake',source_key:stableId('wake',wake.id,wake.revision),
      parent_event_id:wake.event_id,wake_id:wake.id,wake_revision:wake.revision,due_at:wake.due_at,data:wake.data,...receipt},at)
    if(duplicate)throw new Error('提醒来源事件已存在')
    this.#run("UPDATE wakes SET status='fired',fired_event_id=?,updated_at=? WHERE id=?",event.id,at,wake.id)
    return {wake:this.getWake(wake.id),event}
  }

  fireWake(id,{expected_revision,schedule_id,message_id}){
    timestamp(expected_revision,'预期提醒版本')
    requiredText(schedule_id,'宿主定时任务标识')
    requiredText(message_id,'宿主定时消息标识')
    return this.#transaction(()=>{
      const wake=this.getWake(id)
      if(wake?.revision!==expected_revision || wake.host_schedule_id!==schedule_id || !this.wakeParentActive(wake.event_id))return null
      if(wake.status==='fired'){
        const event=this.getEvent(wake.fired_event_id)
        return event?.envelope.message_id===message_id ? {wake,event} : null
      }
      const at=this.#time()
      if(wake.status!=='pending' || wake.due_at>at)return null
      return this.#fireWake(wake,at,{schedule_id,message_id})
    })
  }

  claimDueWakes({limit}={}){
    return this.#transaction(()=>{
      const at=this.#time()
      return this.#all(`SELECT * FROM wakes WHERE status='pending' AND host_schedule_id IS NULL AND due_at<=?
        AND EXISTS (SELECT 1 FROM active_events WHERE id=wakes.event_id)
        AND COALESCE((SELECT kind FROM decisions WHERE event_id=wakes.event_id ORDER BY revision DESC LIMIT 1),'') NOT IN ('silence','stop')
        ORDER BY due_at,id LIMIT ?`,at,limitRows(limit)).map(row=>this.#fireWake(decode(row,'data'),at))
    })
  }

  listUndecidedWakes({limit}={}){
    return this.#all(`SELECT w.* FROM wakes w WHERE w.status='fired'
      AND NOT EXISTS (SELECT 1 FROM decisions WHERE event_id=w.fired_event_id) ORDER BY w.due_at,w.id LIMIT ?`,
    limitRows(limit)).map(row=>({wake:decode(row,'data'),event:this.getEvent(row.fired_event_id)}))
  }
}
