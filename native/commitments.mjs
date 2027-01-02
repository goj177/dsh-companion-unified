import { NativeStore } from './store.mjs'
import { digest, fields, integer, rawText, redactText } from './memory-rules.mjs'
import { isPlainObject } from './contracts.mjs'
import { maskSpeechText } from './speech-core.mjs'
import { shanghaiTime } from '../policy.mjs'
import { validateNativeCommitmentTarget, verifyNativeCommitmentProof, verifyNativeCommitmentBlockedProof } from './commitment-proof.mjs'

const SOURCE = 'native_commitments'
const REMINDER_SOURCE = 'native_commitment_reminders'
const reminderKey = (record, revision, status) => `${record.id}:reminder:${revision}:${status}`
const JOURNAL_CONVERSATION = 'companion-commitments'
const DAY = 86400000
const STATES = ['pending', 'blocked', 'completed', 'cancelled']
const PREFIX = 'commitment:'
const key = (state, id) => `${id}:${state}`
const datePrefix = '(?:今天|今[晚早]|明[天早晚]|后天|本周|下周|周[一二三四五六日天]|星期[一二三四五六日天]|晚点|稍后|待会儿?|等会儿?|一会儿?|(?:\\d{4}年)?\\d{1,2}月\\d{1,2}[日号]|\\d{4}-\\d{1,2}-\\d{1,2})'
const firstPerson = new RegExp(`^(?:我(?:会|答应|保证|一定|来|随后|最迟|[到在]?${datePrefix})|${datePrefix}[^。！？!\n，,]{0,18}我)`, 'u')
const uncertain = /(?:如果|假如|假设|所谓|比如|示例|例句|复述|转述|模拟|假装|举例|玩笑|可能|试着|尽量|也许|或许|看情况|不一定|会不会|能不能|不会|不打算|不能|不准备|不保证)/u
const acts = /提醒|告诉|通知|贴|发|回|分享|看|查|核对|验证|确认|更新|记录|整理|检查|上传|提交|交给|报告|处理|测试|开始|继续|补|读|完成|跟进|交付|问|陪/u
const thirdPerson = /(?:他|她|作者|楼主|对方|别人|这个人|用户)(?:[^。！？\n]{0,10})?(?:说|问|写|承诺|答应|表示)/u
const timed = /今天|今[晚早]|明[天早晚]|后天|本周|下周|周[一二三四五六日天]|星期[一二三四五六日天]|\d{1,4}[-年]\d{1,2}[-月]\d{1,2}|[\d一二三四五六七八九十]{1,3}月[\d一二三四五六七八九十]{1,3}[日号]|[\d一二三四五六七八九十两]{1,4}(?:个?小时|分钟|天|点|时)[后钟半整前:]?/u

export function ownPromise(quote) {
  const plain = maskSpeechText(quote).text
  const opening = firstPerson.exec(quote)?.[0]
  return !!opening && plain[opening.indexOf('我')] === '我' && acts.test(plain) && !uncertain.test(plain) && !thirdPerson.test(plain) && !/[？?]/u.test(plain)
}

function containsOwnPromise(reply, quote) {
  if (!reply.includes(quote)) return false
  const own = maskSpeechText(reply).text
  const opening = firstPerson.exec(quote)?.[0]
  if (!opening) return false
  const author = opening.indexOf('我')
  for (let start = reply.indexOf(quote); start >= 0; start = reply.indexOf(quote, start + quote.length)) {
    if (own[start + author] !== '我') continue
    const before = own.slice(0, start).split(/[。！？!?\n]/u).at(-1)
    const after = /[。！!；;]$/u.test(quote) ? '' : own.slice(start + quote.length).split(/[。！!\n]/u)[0]
    if (!uncertain.test(before) && !thirdPerson.test(before) && !/[？?]|^(?:呢|吗|么)(?:\s|$)/u.test(after) &&
        (!before.trim() || /[\s，,：:；;—*-]$/u.test(before))) return true
  }
  return false
}

function validateDue(quote, due_at, now) {
  const day = shanghaiTime(integer(now, '来源时间', 1)).midnight
  const due = shanghaiTime(due_at)
  // Time attached to a link or to a referenced artifact is not the promise's time.
  const words = quote.replace(/https?:\/\/[^\s，。！？；]+/gu, '')
  if (!timed.test(words)) throw new Error('原句没有明确时间，承诺只能记录为未定时间')
  const hints = [/(?:今天|今[晚早])/u, /明[天早晚]/u, /后天/u].map(pattern => pattern.test(words))
  const date = /(?:(\d{4})[-年])?(\d{1,2})[-月](\d{1,2})(?:[日号]|\b)/u.exec(words)
  const [year, month, dateDay] = due.date.split('-').map(Number)
  if (hints.filter(Boolean).length === 1 && due.midnight !== day + hints.indexOf(true) * DAY ||
      date && (date[1] && Number(date[1]) !== year || Number(date[2]) !== month || Number(date[3]) !== dateDay)) {
    throw new Error('记录的到期日期与承诺原句不一致')
  }
  const clock = /(?:(早上|上午|中午|下午|傍晚|晚上)\s*)?(\d{1,2})(?:[：:](\d{2})|点(半|\d{1,2}分?)?)/u.exec(words)
  if (!clock || words.slice(clock.index + clock[0].length).startsWith('前')) return
  const [, period, hours, minutes, pointMinutes] = clock
  let hour = Number(hours)
  if (/^(?:下午|傍晚|晚上)$/u.test(period ?? '') && hour < 12 || period === '中午' && hour < 11) hour += 12
  const minute = pointMinutes === '半' ? 30 : Number(minutes ?? pointMinutes?.replace('分', '') ?? 0)
  if (due.minute !== hour * 60 + minute) throw new Error('记录的到期时刻与承诺原句不一致')
}

export function validateNativeCommitmentInput(input, now = Date.now()) {
  fields(input, ['quote', 'due_at', 'target'], '承诺参数')
  return { ...validateCommitmentTiming(input, now), target: validateNativeCommitmentTarget(input.target) }
}

function validateCommitmentTiming(input, now) {
  const quote = rawText(input.quote, '承诺原句', 500, true).trim()
  if (/[\0\r\n]/u.test(quote) || !ownPromise(quote) || redactText(quote) !== quote) throw new Error('请使用助手自己明确答应做事的完整原句')
  const due_at = input.due_at == null ? null : integer(input.due_at, '承诺到期时间', 1)
  if (due_at !== null) validateDue(quote, due_at, now)
  return { quote, due_at }
}

function deliveredPromise(source, context, now){
  fields(source,['kind','source_message_id','reply_message_id','text','source_at'],'后端已交付承诺来源')
  const source_message_id=rawText(source.source_message_id,'主人消息标识',512,true)
  const reply_message_id=rawText(source.reply_message_id,'最终回复标识',512,true)
  if(source.kind!=='owner_reply'||context.source_scope!=='user:'+source_message_id||source_message_id===reply_message_id||
    /[\0\r\n]/u.test(source_message_id+reply_message_id))throw new Error('承诺需要当前主人消息及实际交付的最终回复')
  return {kind:source.kind,session_id:context.session_id,source_message_id,reply_message_id,source_at:integer(source.source_at,'实际交付时间',1,now)}
}

const revisionKey=(id,revision)=>`${id}:reschedule:${revision}`
const effectiveRecord=(original,rescheduled,changed)=>({...original,...rescheduled,...changed,
  updated_at:Math.max(original.updated_at,rescheduled?.updated_at??0,changed?.updated_at??0)})

function compatibleProof(candidate, earlier) {
  return candidate?.action_id && candidate.action_id === earlier?.action_id || candidate?.watch_id && candidate.watch_id === earlier?.watch_id
}

/** Owner-only persistence for commitments that were actually delivered in the home workspace. */
export class NativeCommitments {
  constructor({ store, home_workspace_id, now = store?.now, canSchedule = () => false } = {}) {
    if (!(store instanceof NativeStore) || typeof home_workspace_id !== 'string' || !home_workspace_id || typeof now !== 'function') {
      throw new Error('承诺记录需要本机原生资料和欧鲸鲸的家工作区')
    }
    Object.assign(this, { store, home_workspace_id, now, canSchedule })
  }

  _authorize(context) {
    const identity = this.store.getPlatformIdentity('harness', 'local-owner')
    if (context?.in_home_workspace !== true || context.workspace_id !== this.home_workspace_id || context.platform !== 'harness' ||
        context.conversation_id !== 'local-owner' || context.actor_uid !== 'local-owner' || !context.actor_entity_id ||
        identity?.role !== 'owner' || identity.entity_id !== context.actor_entity_id || context.owner_authorized !== true ||
        context.can_manage !== true || context.autonomous === true || context.memory_only === true || !context.session_id ||
        typeof context.source_scope !== 'string' || !context.source_scope.startsWith('user:') || context.source_scope === 'user:') {
      throw new Error('承诺只能在欧鲸鲸的家由本机主人会话使用')
    }
  }

  _event(eventKey) {
    return this.store.db.prepare('SELECT metadata_json FROM journal_events WHERE event_key=? AND source_type=?').get(eventKey, SOURCE)
  }

  _get(id, context) {
    if (typeof id !== 'string' || !/^commitment:[a-f0-9]{64}$/u.test(id)) throw new Error('请选择现有承诺')
    const opening = this._event(key('pending', id))
    if (!opening) throw new Error('找不到这条承诺')
    const record = JSON.parse(opening.metadata_json)
    if (record.workspace_id !== context.workspace_id || record.owner_entity_id !== context.actor_entity_id) throw new Error('找不到这条承诺')
    const state = ['completed', 'cancelled', 'blocked'].map(status => this._event(key(status, id))).find(Boolean)
    const current = this.store.db.prepare('SELECT metadata_json FROM journal_events WHERE source_type=? AND event_key GLOB ? ORDER BY rowid DESC LIMIT 1').get(SOURCE,revisionKey(id,'*'))
    return effectiveRecord(record,JSON.parse(current?.metadata_json??'null'),JSON.parse(state?.metadata_json??'null'))
  }

  _project(record, now = this.now()) {
    const { id, quote, target, created_at, due_at, status, source, updated_at, proof } = record
    return { id, quote, target, created_at, due_at, status, source, updated_at,revision:record.revision??0,
      is_due: ['pending', 'blocked'].includes(status) && due_at !== null && due_at <= now, ...(proof ? { proof } : {}),
      ...(record.timing_source?{timing_source:record.timing_source,timing_quote:record.timing_quote}:{}) }
  }

  _append(eventKey, record, at) {
    this.store.appendJournalEvent({ event_key: eventKey, event_type: 'log', platform: 'harness', conversation_id: JOURNAL_CONVERSATION,
      direction: 'internal', status: 'recorded',
      visibility: 'owner', text: '', source_type: SOURCE, source_at: at, metadata: record })
  }

  _requestReminder(record,at){
    const event_key=reminderKey(record,record.revision??0,record.status)
    this.store.appendJournalEvent({event_key,event_type:'log',platform:'harness',conversation_id:JOURNAL_CONVERSATION,
      direction:'internal',status:'recorded',visibility:'owner',text:'',source_type:REMINDER_SOURCE,source_at:at,
      metadata:{id:record.id,owner_scope:record.owner_entity_id}})
  }

  reminderCandidates({limit=8,after=0}={}){
    const rows=this.store.db.prepare(`SELECT event_key,metadata_json,rowid AS sequence FROM journal_events j
      WHERE j.source_type=? AND j.event_key GLOB 'commitment:*:reminder:*' AND j.rowid>?
      AND NOT EXISTS (SELECT 1 FROM journal_events ack WHERE ack.event_key='synced:'||j.event_key AND ack.source_type=j.source_type)
      ORDER BY j.rowid LIMIT ?`).all(REMINDER_SOURCE,after,limit)
    return rows.map(row=>({key:row.event_key,sequence:row.sequence,...JSON.parse(row.metadata_json)}))
  }

  reminderRecord(id,owner_scope){
    try{
      const record=this._get(id,{workspace_id:this.home_workspace_id,actor_entity_id:owner_scope})
      const owner=this.store.getPlatformIdentity('harness','local-owner')
      if(owner?.role!=='owner'||owner.entity_id!==owner_scope)return null
      return {id,owner_scope,session_id:record.source.session_id,revision:record.revision??0,requested:record.reminder_requested===true,
        quote:record.timing_quote??record.quote,due_at:record.due_at,status:record.status}
    }catch{return null}
  }

  finishReminderSync(intent){
    this.store.appendJournalEvent({event_key:'synced:'+intent.key,event_type:'log',platform:'harness',conversation_id:JOURNAL_CONVERSATION,
      direction:'internal',status:'recorded',visibility:'owner',text:'',source_type:REMINDER_SOURCE,source_at:this.now(),metadata:{}})
  }

  record(input, source, context = {}) {
    this._authorize(context)
    const now = integer(this.now(), '承诺时钟', 1)
    const delivered=deliveredPromise(source,context,now),{source_at,source_message_id}=delivered
    const { quote, due_at, target } = validateNativeCommitmentInput(input, source_at)
    const text = rawText(source.text, '最终回复原文', 256000, true)
    if (!containsOwnPromise(text, quote)) throw new Error('最终回复中没有实际作出这条承诺')
    const id = PREFIX + digest(JSON.stringify([context.workspace_id, context.actor_entity_id, context.session_id, source_message_id, quote]))
    return this.store.transaction(() => {
      const existing = this._event(key('pending', id))
      if (existing) {
        const previous = this._get(id, context)
        const original=JSON.parse(existing.metadata_json)
        if (original.due_at !== due_at || JSON.stringify(original.target) !== JSON.stringify(target)) throw new Error('同一回复的这句承诺已有记录，原约定保留')
        return { ...this._project(previous, now), duplicate: true }
      }
      const record = { id, quote, due_at, target, workspace_id: context.workspace_id, owner_entity_id: context.actor_entity_id,
        status: 'pending', created_at: source_at, updated_at: source_at, source: delivered }
      if(due_at!==null&&due_at>now&&this.canSchedule())record.reminder_requested=true
      this._append(key('pending', id), record, source_at)
      if(record.reminder_requested)this._requestReminder(record,source_at)
      return this._project(record, now)
    })
  }

  prepareReschedule(input,context){
    this._authorize(context)
    fields(input,['id','expected_revision','quote','due_at'],'承诺改期')
    if(!Object.hasOwn(input,'due_at'))throw new Error('请填写新的到期时间，或明确改为未定时间')
    const {id,expected_revision}=input,record=this._get(id,context)
    if(!['pending','blocked'].includes(record.status)||integer(expected_revision,'约定版本',0)!==(record.revision??0))
      throw new Error('约定已变更，请查询当前版本')
    const timing=validateCommitmentTiming(input,this.now())
    if(timing.due_at!==null&&timing.due_at<=this.now())throw new Error('改期时间必须在当前时间之后')
    return {id,expected_revision,...timing}
  }

  reschedule(input,source,context){
    this._authorize(context)
    const now=integer(this.now(),'承诺时钟',1),delivered=deliveredPromise(source,context,now)
    const timing=validateCommitmentTiming(input,delivered.source_at)
    if(!containsOwnPromise(rawText(source.text,'最终回复原文',256000,true),timing.quote))throw new Error('最终回复中没有实际作出改期约定')
    return this.store.transaction(()=>{
      const current=this._get(input.id,context)
      if(current.revision===input.expected_revision+1&&current.timing_source?.session_id===delivered.session_id&&
        current.timing_source.reply_message_id===delivered.reply_message_id&&current.timing_source.source_message_id===delivered.source_message_id&&
        current.timing_quote===timing.quote&&current.due_at===timing.due_at)return {...this._project(current,now),duplicate:true}
      this.prepareReschedule(input,context)
      const revision=input.expected_revision+1,changed={revision,due_at:timing.due_at,timing_quote:timing.quote,timing_source:delivered,updated_at:delivered.source_at}
      const wanted=timing.due_at!==null&&timing.due_at>now&&this.canSchedule()
      if(current.reminder_requested||wanted)changed.reminder_requested=wanted
      this._append(revisionKey(input.id,revision),changed,delivered.source_at)
      if(current.reminder_requested||wanted)this._requestReminder({...current,...changed},delivered.source_at)
      return this._project({...current,...changed},now)
    })
  }

  list(input = {}, context = {}) {
    this._authorize(context)
    fields(input, ['status', 'due_before', 'limit'], '承诺查询')
    const status = input.status ?? 'open'
    if (!['open', 'all', ...STATES].includes(status)) throw new Error('承诺状态无效')
    const limit = integer(input.limit ?? 20, '承诺查询数量', 1, 100)
    const dueBefore = input.due_before == null ? null : integer(input.due_before, '查询到期时间', 1)
    const sql = `SELECT p.metadata_json AS opened,timing.metadata_json AS rescheduled,COALESCE(done.metadata_json,cancelled.metadata_json,blocked.metadata_json) AS changed
      FROM journal_events p INDEXED BY idx_journal_context_time
      LEFT JOIN journal_events done ON done.event_key=json_extract(p.metadata_json,'$.id')||':completed' AND done.source_type=p.source_type
      LEFT JOIN journal_events cancelled ON cancelled.event_key=json_extract(p.metadata_json,'$.id')||':cancelled' AND cancelled.source_type=p.source_type
      LEFT JOIN journal_events blocked ON blocked.event_key=json_extract(p.metadata_json,'$.id')||':blocked' AND blocked.source_type=p.source_type
      LEFT JOIN journal_events timing ON timing.rowid=(SELECT r.rowid FROM journal_events r WHERE r.source_type=p.source_type
        AND r.event_key GLOB json_extract(p.metadata_json,'$.id') || ':reschedule:*' ORDER BY r.rowid DESC LIMIT 1)
      WHERE p.platform='harness' AND p.conversation_id=? AND p.event_type='log' AND p.status='recorded'
      AND p.source_type=? AND json_extract(p.metadata_json,'$.status')='pending'
      AND json_extract(p.metadata_json,'$.workspace_id')=? AND json_extract(p.metadata_json,'$.owner_entity_id')=?`
    const statuses = status === 'open' ? ['pending', 'blocked'] : status === 'all' ? STATES : [status]
    const due = `CASE WHEN timing.rowid IS NULL THEN json_extract(p.metadata_json,'$.due_at') ELSE json_extract(timing.metadata_json,'$.due_at') END`
    const rows = this.store.db.prepare(`${sql}
      AND COALESCE(json_extract(done.metadata_json,'$.status'),json_extract(cancelled.metadata_json,'$.status'),
        json_extract(blocked.metadata_json,'$.status'),'pending') IN (${statuses.map(() => '?').join(',')})
      ${dueBefore === null ? '' : `AND ${due}<=?`}
      ORDER BY ${due} IS NULL,${due},p.source_at DESC,p.event_key LIMIT ?`).all(JOURNAL_CONVERSATION, SOURCE, context.workspace_id,
      context.actor_entity_id, ...statuses, ...(dueBefore === null ? [] : [dueBefore]), limit)
    const now = this.now()
    return { items: rows.map(row => this._project(effectiveRecord(JSON.parse(row.opened),JSON.parse(row.rescheduled??'null'),JSON.parse(row.changed??'null')), now)) }
  }

  _transition(input, context, status, verify) {
    this._authorize(context)
    fields(input, verify ? ['id', 'proof'] : ['id'], '承诺状态变更')
    if (verify && !isPlainObject(input.proof)) throw new Error('请提供本机可核验的实际结果')
    if (verify) fields(input.proof, ['action_id', 'watch_id'], '承诺结果证据')
    return this.store.transaction(() => {
      const commitment = this._get(input.id, context), now = integer(this.now(), '承诺时钟', 1)
      if (commitment.status === status) {
        if (verify && !compatibleProof(input.proof, commitment.proof)) throw new Error('承诺已经用另一条结果更新，保留原证据')
        return { ...this._project(commitment, now), duplicate: true }
      }
      if (!['pending', 'blocked'].includes(commitment.status)) throw new Error('这条承诺已经结束，不能改写原结果')
      const proof = verify?.({ store: this.store, commitment, proof: input.proof, now })
      const transition = { status, updated_at: now, proof: proof ?? null }
      this._append(key(status, commitment.id), transition, now)
      if(commitment.reminder_requested&&status!=='blocked')this._requestReminder({...commitment,...transition},now)
      return this._project({ ...commitment, ...transition }, now)
    })
  }

  settle(input, context = {}) { return this._transition(input, context, 'completed', verifyNativeCommitmentProof) }

  block(input, context = {}) { return this._transition(input, context, 'blocked', verifyNativeCommitmentBlockedProof) }

  cancel(input, context = {}) { return this._transition(input, context, 'cancelled') }
}
