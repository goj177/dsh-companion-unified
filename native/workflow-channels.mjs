import {createHash} from 'node:crypto'
import {lstatSync} from 'node:fs'
import {dirname,join} from 'node:path'
import {DatabaseSync} from 'node:sqlite'
import {workflowInboundEvent} from './workflow-events.mjs'
import {NATIVE_WORKFLOW_APPLICATION_ID,NATIVE_WORKFLOW_SCHEMA_VERSION,NATIVE_WORKFLOW_ORIGIN_REMINDER_ROUTE,workflowEventId} from './workflow-store.mjs'

const incomingDecisions=new Set(['read','reply','refuse','silence'])
const activityDecisions=new Set(['read','act','silence','stop'])
const replyDecisions=new Set(['reply','refuse'])
const preparedStatuses=new Set(['queued','leased','submitting','submitted','confirmed','blocked','unknown'])
const commentCoordinates=['object_type','object_id','root_reply_id','parent_reply_id']
const stableRef=/^[a-zA-Z0-9][a-zA-Z0-9._:-]{0,239}$/
const wakeRef=/^workflow-wake:[a-f0-9]{64}$/

function readRegisteredOriginReminder(db,{id,revision},decision,{row,metadata}){
  const wakeId=decision.origin_wake_id
  if(typeof wakeId!=='string'||!wakeRef.test(wakeId))return 'none'
  const found=db.prepare(`SELECT w.event_id,w.status,e.envelope FROM wakes w JOIN events e ON e.id=w.event_id
    WHERE w.id=? AND e.source='task_result' AND json_type(w.data,'$.origin_registered')='true'`).get(wakeId)
  if(!found||wakeId!=='workflow-wake:'+createHash('sha256').update(found.event_id).digest('hex'))return 'none'
  const child=JSON.parse(found.envelope),original=child?.original
  if(child?.route!==NATIVE_WORKFLOW_ORIGIN_REMINDER_ROUTE||child.visibility!=='owner'||child.parent_event_id!==id||
    child.origin_decision_revision!==revision||child.original_task_id!==row.id||original?.batch_id!==decision.turn_id||
    original.request_digest!==row.request_digest||original.platform!==row.platform||original.kind!==row.kind||
    original.admission?.channel!=='bilibili'||metadata.workflow_admission?.channel!=='bilibili'||
    original.admission.since!==metadata.workflow_admission.since)return 'none'
  if(found.status==='canceled')return 'stop'
  return ['pending','fired'].includes(found.status)?'deferred':'none'
}

/** The rebuild can run with the workflow paused or absent. Only a prior
 * original and its immutable platform evidence can identify a protected source. */
export function readBilibiliBackfillDecision({store,accountId,actorUid,coordinates,previous}){
  if(!previous.length)return 'none'
  const conversationId=`comment:${coordinates.object_type}:${coordinates.object_id}:${coordinates.root_reply_id}`
  const matches=[], readEvidence=store.db.prepare(`SELECT id,platform,actor_uid,conversation_id,direction,source_type,source_message_id,
    source_at,source_time_raw,visibility,status FROM evidence WHERE id=?`)
  for(const row of previous){
    const target=JSON.parse(row.target_json),metadata=JSON.parse(row.metadata_json)
    if(target.actor_uid!==actorUid||target.conversation_id!==conversationId||
      commentCoordinates.some(key=>target[key]!==coordinates[key]))continue
    const evidence=row.source_evidence_id?readEvidence.get(row.source_evidence_id):null
    const envelope=workflowInboundEvent({...row,target,metadata},{sessionId:'bilibili-backfill-proof',accountId,evidence})
    if(envelope?.target.channel==='comment')matches.push({envelope,row,metadata})
  }
  if(!matches.length)return 'none'

  const unavailable=matches.some(match=>match.metadata.workflow_admission?.channel==='bilibili')?'unavailable':'none'
  const file=join(dirname(store.file),'workflow.sqlite')
  let db
  try{
    if(!lstatSync(file).isFile())return unavailable
    db=new DatabaseSync(file,{readOnly:true})
    db.exec('PRAGMA busy_timeout=1000; PRAGMA query_only=ON')
    if(db.prepare('PRAGMA application_id').get().application_id!==NATIVE_WORKFLOW_APPLICATION_ID||
      db.prepare('PRAGMA user_version').get().user_version!==NATIVE_WORKFLOW_SCHEMA_VERSION)return unavailable
    const get=db.prepare(`SELECT e.id,e.source,e.source_key,e.envelope,d.kind,d.revision,d.data FROM events e
      JOIN decisions d ON d.event_id=e.id WHERE e.id=? ORDER BY d.revision DESC LIMIT 1`)
    for(const match of matches){
      const {envelope}=match
      const saved=get.get(workflowEventId(envelope.source,envelope.source_key))
      if(!['silence','wake','stop'].includes(saved?.kind)||saved.source!==envelope.source||saved.source_key!==envelope.source_key)continue
      const original=JSON.parse(saved.envelope),decision=JSON.parse(saved.data??'null')
      if(original?.visibility!=='public'||original.target?.channel!=='comment'||original.addressed_to_self!==true||
        ![decision?.session_id,decision?.turn_id].every(value=>typeof value==='string'&&stableRef.test(value))||
        ['source','platform','source_key','original_task_id','source_evidence_id','account_uid','actor_uid',
          'conversation_id','source_message_id','source_at'].some(key=>original[key]!==envelope[key])||
        commentCoordinates.some(key=>original.target[key]!==coordinates[key]))continue
      if(saved.kind!=='wake')return saved.kind
      const reminder=readRegisteredOriginReminder(db,saved,decision,match)
      if(reminder!=='none')return reminder
    }
    return 'none'
  }catch{return unavailable}
  finally{db?.close()}
}

function eventCoordinates(envelope){
  return [envelope.platform,envelope.account_uid,envelope.original_task_id,envelope.conversation_id??null,envelope.source_message_id??null]
}

function sameAttempt(decision,scope){
  return decision?.data?.session_id===scope.session_id&&decision.data.turn_id===scope.turn_id
}

function receiptStatus(action){
  if(action.status!=='confirmed')return action.status
  const receipt=action.receipt
  return receipt?.source==='server_receipt'&&receipt.accepted===true&&typeof receipt.server_id==='string'&&
    receipt.server_id.trim()&&!/^(?:0|-1|null|undefined)$/i.test(receipt.server_id)&&receipt.rejected!==true&&
    (receipt.code===undefined||receipt.code===0)?'confirmed':'unknown'
}

/** Coordinates an already verified platform turn. Native providers still own
 * claiming, policy checks, sending and actual receipt reconciliation. */
export class NativeChannelWorkflow{
  constructor({workflow,readAction}){
    this.workflow=workflow
    this.readAction=readAction
  }

  get state(){
    if(!this.workflow.enabled())throw new Error('当前渠道工作流不可用')
    return this.workflow.state
  }

  #events(scope){
    if(!scope?.session_id||!scope.turn_id||!Array.isArray(scope.envelopes))throw new Error('当前回合没有可信的渠道任务')
    const events=new Map()
    for(const envelope of scope.envelopes){
      if(envelope.session_id!==scope.session_id)throw new Error('渠道原事件不属于当前会话')
      const {event}=this.state.recordEvent(envelope)
      const coordinates=eventCoordinates(envelope)
      if(eventCoordinates(event.envelope).some((value,index)=>value!==coordinates[index]))throw new Error('同一渠道事件的来源或对象发生变化')
      events.set(event.id,event)
    }
    return [...events.values()]
  }

  list(scope){
    return this.#events(scope).map(({id,envelope})=>{
      const decision=this.state.getDecision(id)
      return {event_id:id,source_message_id:envelope.source_message_id??null,activity_kind:envelope.activity_kind??null,
        addressed_to_self:envelope.addressed_to_self??null,decision:decision?.kind??null,
        current_turn:sameAttempt(decision,scope),receipts:this.outcomes(id)}
    })
  }

  select(scope,{event_id,source_message_id}){
    const matches=this.#events(scope).filter(event=>(event_id===undefined||event.id===event_id)&&
      (source_message_id===undefined||event.envelope.source_message_id===source_message_id))
    if(matches.length!==1)throw new Error('请从当前回合列出的原事件中选择一条')
    return matches[0]
  }

  decide(scope,{event_id,source_message_id,decision,reason='',due_at},defer){
    const event=this.select(scope,{event_id,source_message_id})
    if(decision==='defer'){
      if(!defer)throw new Error('该原事件未获准延期')
      return defer(event,{due_at,reason})
    }
    if(due_at!==undefined)throw new Error('只有延期决定可填写恢复时间')
    const permitted=event.envelope.source==='activity'?activityDecisions:incomingDecisions
    if(!permitted.has(decision))throw new Error('该原事件不支持这项决定')
    if(typeof reason!=='string'||reason.length>240)throw new Error('决定理由须为 240 字以内的文本')
    return this.#saveDecision(event,scope,decision,reason)
  }

  // The QQ host can turn a committed final answer or explicit no-response
  // marker into a decision. It never changes a decision already made by the model.
  completeTurn(scope,kind){
    if(!['reply','silence'].includes(kind))throw new Error('渠道完成决定无效')
    return this.#events(scope).map(event=>{
      if(event.envelope.source==='activity')throw new Error('自主活动须由本轮明确决定')
      const saved=this.state.getDecision(event.id)
      if(saved?.kind==='silence'||saved?.kind==='stop'||sameAttempt(saved,scope))return saved
      return this.#saveDecision(event,scope,kind,'')
    })
  }

  unresolvedIncoming(scope){
    return this.#events(scope).filter(event=>{
      const decision=this.state.getDecision(event.id)
      if(decision?.kind==='silence')return false
      if(!sameAttempt(decision,scope))return true
      if(decision.kind==='read')return false
      if(this.deferred(event.id,scope)||this.developing(event.id,scope))return false
      if(!replyDecisions.has(decision.kind))return true
      return !this.state.channelActions(event.id).some(binding=>{
        if(binding.decision_revision!==decision.revision||binding.platform!==event.envelope.platform)return false
        const action=this.readAction(binding.action_id)
        return action?.platform===binding.platform&&action.kind===binding.platform+'.reply'&&
          action.request_digest===binding.request_digest&&preparedStatuses.has(action.status)
      })
    }).map(event=>event.envelope.original_task_id)
  }

  #saveDecision(event,scope,kind,reason){
    const current=this.state.getDecision(event.id)
    if(this.deferred(event.id,scope,{bindingRequired:false}))throw new Error('本轮原任务已经延期')
    if(this.developing(event.id,scope))throw new Error('本轮原活动已经等待工具开发和主人决定')
    if(current?.kind===kind&&(kind==='silence'||kind==='stop'||sameAttempt(current,scope)))return current
    return this.state.putDecision({event_id:event.id,expected_revision:current?.revision??0,kind,
      data:{session_id:scope.session_id,turn_id:scope.turn_id,...(reason?{reason}:{})}})
  }

  developing(eventId,scope){
    const decision=this.state.getDecision(eventId)
    return decision?.kind==='build_tool'&&sameAttempt(decision,scope)&&typeof decision.data.origin_tool_event_id==='string'
  }

  authorizeRead(scope,eventId){
    const state=this.state
    const eligible=scope.envelopes.flatMap(envelope=>{
      if(envelope.source!=='activity'||envelope.trigger!=='autonomous'||envelope.session_id!==scope.session_id)return []
      const id=workflowEventId(envelope.source,envelope.source_key)
      if(eventId!==undefined&&eventId!==id)return []
      const event=state.getEvent(id),decision=event&&state.getDecision(id)
      if(!sameAttempt(decision,scope)||decision.kind!=='read')return []
      const stored=event.envelope,coordinates=eventCoordinates(envelope)
      if(stored.trigger!==envelope.trigger||eventCoordinates(stored).some((value,index)=>value!==coordinates[index]))return []
      return [{event_id:id,decision_revision:decision.revision}]
    })
    if(eligible.length!==1)throw new Error('先为本轮的一条明确原事件保存读取决定，再使用跨平台公开读取')
    return eligible[0]
  }

  deferred(eventId,scope,{bindingRequired=true}={}){
    const decision=this.state.getDecision(eventId)
    if(decision?.kind!=='wake'||!sameAttempt(decision,scope)||!decision.data.origin_wake_id)return false
    const wake=this.state.getWake(decision.data.origin_wake_id)
    return !!wake&&(wake.data?.origin_registered===true||wake.status!=='canceled'&&!bindingRequired)
  }

  authorize(scope,{multiple=false}={}){
    const eligible=this.#events(scope).flatMap(event=>{
      const decision=this.state.getDecision(event.id)
      const allowed=event.envelope.source==='activity'?decision?.kind==='act':replyDecisions.has(decision?.kind)
      return allowed&&sameAttempt(decision,scope)?
        [{event_id:event.id,decision_revision:decision.revision}]:[]
    })
    if(!eligible.length||!multiple&&eligible.length!==1)throw new Error('先为本轮明确的原事件保存回复、拒绝或行动决定')
    return {decisions:eligible}
  }

  bindAction(input){return this.state.bindChannelAction(input)}

  assertAction(input){
    const bindings=this.state.assertChannelAction(input)
    if(!bindings.length)throw new Error('受控动作缺少原事件和决定授权')
    return bindings
  }

  outcomes(eventId){
    return this.state.channelActions(eventId).map(binding=>{
      const action=this.readAction(binding.action_id)
      const exact=action?.platform===binding.platform&&action.request_digest===binding.request_digest
      return {action_id:binding.action_id,status:exact?receiptStatus(action):'unknown'}
    })
  }
}
