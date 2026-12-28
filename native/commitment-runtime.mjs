import {stringifyJson} from './contracts.mjs'
import {assertRunActive} from './run-scope.mjs'
import {validateNativeCommitmentInput} from './commitments.mjs'
import {findNativeCommitmentProof} from './commitment-proof.mjs'
import {isWorkflowContextSnapshot} from './workflow-host.mjs'

const sessionId = session => session?.header?.id ?? session?.id
const messageText = message => (Array.isArray(message?.content) ? message.content : [])
  .filter(block => block.type === 'text' && typeof block.text === 'string').map(block => block.text).join('\n')

/** Commit a staged promise only after the local assistant's completed turn
 * contains the actual chosen words. An interrupted turn leaves no promise. */
export class NativeCommitmentRuntime {
  constructor({service, now, warn}) {
    this.service = service
    this.now = now
    this.warn = warn
    this.turns = new Map()
  }

  available(context, agent, {preview = false} = {}) {
    if (!context?.in_home_workspace || context.platform !== 'harness' || context.autonomous || context.memory_only ||
        !context.session_id || agent?.session?.header?.origin === 'subagent') return false
    return preview || context.owner_authorized === true && context.can_manage === true && context.source_scope?.startsWith('user:') === true
  }

  prepare(input, context, session, ownerSource, reschedule = false) {
    assertRunActive()
    const state = this.turns.get(context.session_id)
    if (!state || state.session !== session || !ownerSource || ownerSource.source_message_id !== context.source_message_id ||
        context.source_message_id !== state.userMessageId) throw new Error('需要当前欧鲸鲸的家里已经提交的主人消息')
    const args = {...input}
    if (typeof args.due_at === 'string') {
      if (!/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}(?::\d{2}(?:\.\d{1,3})?)?(?:Z|[+-]\d{2}:\d{2})$/u.test(args.due_at)) throw new Error('承诺时间需要包含时区')
      args.due_at = Date.parse(args.due_at)
    }
    const prepared=reschedule?this.service.prepareReschedule(args,context):validateNativeCommitmentInput(args,this.now())
    const key=reschedule?prepared.id:stringifyJson(prepared.target)
    if (!state.drafts.has(key) && state.drafts.size >= 3) throw new Error('一轮最多记录三件明确说定的事')
    state.drafts.set(key,{args:prepared,context:{...context},reschedule})
    return {status: 'staged', recorded: false, note: '只有本轮顺利结束，且最终回复中的承诺原话与 quote 一致，才会保存。这里只登记待办，不触发外部动作。'}
  }

  list({check_receipts = false, ...query}, context) {
    if (typeof check_receipts !== 'boolean') throw new Error('check_receipts 必须为布尔值')
    const result = this.service.list(query, context)
    if (!check_receipts) return result
    let checked = 0
    const items = result.items.map(item => {
      if (!['pending', 'blocked'].includes(item.status) || checked >= 5) return item
      checked++
      const verified_candidate = findNativeCommitmentProof({store: this.service.store, commitment: item, now: this.now()})
      return verified_candidate ? {...item, verified_candidate} : item
    })
    return {...result, items, checked}
  }

  onEvent(session, event) {
    if (!['turn/start', 'turn/end', 'user/message', 'assistant/message', 'tool/call'].includes(event.type)) return
    const id = sessionId(session), data = event.data ?? {}
    if (!id || session.header?.origin === 'subagent') return
    if (event.type === 'turn/start') {
      this.turns.set(id, {session, turn: data.turn, userMessageId: '', reply: null, drafts: new Map()})
      if (this.turns.size > 128) this.turns.delete(this.turns.keys().next().value)
      return
    }
    const state = this.turns.get(id)
    if (!state || state.session !== session) return
    if (event.type === 'user/message') {
      const message = data.message ?? data
      if(isWorkflowContextSnapshot(message))return
      const latest = message.source?.kind === 'user' && typeof message.id === 'string' ? message.id : ''
      if (latest !== state.userMessageId) state.drafts.clear()
      state.userMessageId = latest
      state.reply = null
      return
    }
    if (data.turn !== state.turn) return
    if (event.type === 'assistant/message') {
      const message = data.message ?? data
      const text = messageText(message)
      state.reply = text ? {text, id: message.id ?? `turn:${state.turn}:event:${event.seq ?? 0}`} : null
    }
    if (event.type === 'tool/call') state.reply = null
    if (event.type !== 'turn/end') return
    this.turns.delete(id)
    if (data.reason?.kind !== 'completed' || !state.reply || !state.userMessageId) return
    for (const {args, context, reschedule} of state.drafts.values()) {
      if (!state.reply.text.includes(args.quote.trim())) continue
      try {
        const source={kind:'owner_reply',source_message_id:state.userMessageId,
          reply_message_id:state.reply.id,text:state.reply.text,source_at:event.time??this.now()}
        if(reschedule)this.service.reschedule(args,source,context)
        else this.service.record(args,source,context)
      } catch (error) { this.warn(error) }
    }
  }

  hint(context, agent) {
    if (!this.available(context, agent)) return ''
    const due = this.service.list({due_before: this.now(), limit: 3}, context).items
    if (!due.length) return ''
    return '【到期的约定】有 ' + due.length + ' 件待核对。只有聊天涉及约定时，先用 companion_commitments list 查结果。有原生回执再标已完成。'
  }
}
