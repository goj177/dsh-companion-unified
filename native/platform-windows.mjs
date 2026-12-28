import { createHash, randomUUID } from 'node:crypto'
import { redactText } from './memory-rules.mjs'
import { NATIVE_HOME_WORKSPACE_ID, NATIVE_HOME_WORKSPACE_TITLE } from './defaults.mjs'
import { manualPlatformRoundWindow, platformRoundFacts } from './platform-rounds.mjs'
import { nativeActionConfirmation } from './action-recall.mjs'

const titles = { tieba: '贴吧', qq: 'QQ', bilibili: 'B站' }
const terminal = new Set(['action.confirmed', 'action.blocked', 'action.unknown', 'action.cancelled'])
const workerSessions = new WeakSet()
const sourceKind = 'plugin:companion-platform-window'
const cursorKey = 'native:platform-windows:cursor'
const tiebaWorkerRoundLimit = 8
const tiebaWorkerEventLimit = 768
const windowScanRows = 8192
const windowRelayLimit = 80
const localTime = at => new Intl.DateTimeFormat('zh-CN', {
  timeZone: 'Asia/Shanghai', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit',
  hourCycle: 'h23',
}).format(at)
const excerpt = value => redactText(String(value ?? '').slice(0, 2400).toWellFormed())

export function markPlatformWorker(session) { workerSessions.add(session) }
export function isForeignSubagent(session) {
  return session?.header?.origin === 'subagent' && !workerSessions.has(session)
}

export class NativePlatformWindows {
  constructor({ store, ctx, controller, resources }) {
    this.store = store
    this.ctx = ctx
    this.controller = controller
    this.resources = resources
    this.opening = new Map()
    this.attached = new Set()
    this.flight = null
    this.tiebaWorker = null
    this.checkedRelaySeq = new WeakMap()
  }

  enabled(platform) {
    return Object.hasOwn(titles, platform) &&
      this.store.getDocument('settings')?.value.platform_chat_windows?.includes(platform) === true
  }

  id(platform) {
    const root = createHash('sha256').update(this.store.file).digest('hex').slice(0, 16)
    return `companion-platform-${platform}-${root}`
  }

  platformOf(sessionId) {
    return Object.keys(titles).find(platform => this.id(platform) === sessionId)
  }

  async openWorker(batch) {
    const {platform} = batch
    if (platform === 'tieba') return this.openTiebaWorker(batch)
    const original = this.id(platform) + '-worker'
    const recovered = original + '-recovered'
    let session_id = original
    const repaired = await this.workerLog(recovered)
    if (repaired) {
      session_id = recovered
      await this.openWorkerSession(session_id,platform,repaired)
    } else {
      try { await this.openWorkerSession(original,platform,await this.workerLog(original)) }
      catch (error) {
        // The earlier release could put its recap ahead of the SDK's first
        // system node. The host refuses to replay that raw log. Retain it and
        // the owner's visible transcript, then use one permanent replacement.
        if (!String(error?.message).includes('SessionFormatError: system/message requires a protected first surface head')) throw error
        session_id = recovered
        await this.openWorkerSession(session_id,platform,null)
      }
    }
    try {
      return {session_id, summary:this.recentActivitySummary(platform,batch.id)}
    } catch (error) {
      await this.controller.dispose({session_id})
      throw error
    }
  }

  async openTiebaWorker(batch) {
    const selected = this.ctx.get?.('agentDefaultModel')?.currentSelection?.()
    const route = JSON.stringify([selected?.provider,selected?.model,selected?.reasoningEffort])
    let worker = this.tiebaWorker
    if (worker?.inUse) throw new Error('贴吧后台会话仍在处理上一轮')
    if (worker) {
      const status = this.controller.status({session_id:worker.id})
      if (status.busy) throw new Error('贴吧后台会话仍在收尾，稍后重试')
      if (worker.route !== route || status.status === 'unavailable' || !this.controller.get(worker.id)) {
        await this.closeTiebaWorker()
        worker = null
      }
    }
    if (!worker) {
      // Durable sources and receipts are in SQLite. A fresh process never
      // reads the previous worker's append-only SDK log to start a new turn.
      const id = this.id('tieba') + '-independent-worker-' + randomUUID()
      await this.openWorkerSession(id,'tieba',null)
      worker = this.tiebaWorker = {id, route, rounds:0, inUse:false}
    }
    worker.inUse = true
    worker.rounds++
    const release = async status => {
      if (this.tiebaWorker !== worker || !worker.inUse) return
      const agent = this.controller.get(worker.id)
      const seq = agent?.session?.seq
      if (status !== 'completed' || worker.rounds >= tiebaWorkerRoundLimit ||
          !Number.isSafeInteger(seq) || seq >= tiebaWorkerEventLimit) {
        await this.closeTiebaWorker()
        return
      }
      try {
        await this.controller.flush({session_id:worker.id})
        worker.inUse = false
      } catch (error) {
        await this.closeTiebaWorker()
        throw error
      }
    }
    try {
      return {session_id:worker.id, summary:this.recentActivitySummary('tieba',batch.id), release}
    } catch (error) {
      await release('not_started')
      throw error
    }
  }

  async closeTiebaWorker() {
    const worker = this.tiebaWorker
    if (!worker) return
    this.tiebaWorker = null
    await this.controller.dispose({session_id:worker.id})
  }

  async workerLog(sessionId) {
    try { return await this.ctx.get('sessionPersistence').open(sessionId, 'read') }
    catch (error) {
      if (error?.name !== 'SessionPersistenceNotFoundError' && error?.code !== 'ENOENT') throw error
      return null
    }
  }

  async openWorkerSession(session_id,platform,stored) {
    const input = { session_id, workspace_id: NATIVE_HOME_WORKSPACE_ID, platform,
      conversation_id: '', purpose: 'platform-worker', session_title: titles[platform] }
    if (stored) {
      await stored.close()
      await this.controller.resume(input)
    } else await this.controller.create(input)
  }

  async startWorkerTurn(session,{turn,step}) {
    const nodes = session.surface?.nodes
    if (!Array.isArray(nodes)) throw new Error('无法核对固定会话的模型上下文')
    if (!nodes.length) return
    // Keep the durable session and its original transcript. Replace only the
    // active model surface so another comment or private conversation cannot
    // become current input. The SDK updates the retained system node normally.
    const head=session.snapshotEvents(nodes[0],nodes[0]+1)[0]
    if(head?.type!=='system/message')throw new Error('固定会话缺少有效的系统消息起点')
    const prior = nodes.slice(1)
    if (!prior.length) return
    const intent = {surfaceOp:{op:'replace',startSeq:prior[0],endSeq:prior.at(-1)},sourceEventSeqs:prior}
    // The SDK omits an empty system tail from the model request. Keep a
    // protected system head so the normal prompt projection can reuse it.
    const sdk = await this.controller.sdk()
    session.append('system/message',{turn,step,message:sdk.createSystemMessage('')},intent)
  }

  recentActivitySummary(platform,currentBatch) {
    const db = this.store.db
    const rounds = db.prepare(`SELECT json_extract(metadata_json,'$.batch_id') AS id, updated_at FROM actions
      WHERE platform=? AND kind='activity.explore' AND status IN ('completed','unknown','blocked','cancelled') AND updated_at>=?
      AND json_extract(metadata_json,'$.batch_id')<>? ORDER BY updated_at DESC LIMIT 12`)
      .all(platform,this.store.now()-7*86400000,currentBatch)
    for (const round of rounds) {
      const {posts} = platformRoundFacts(db,platform,round.id)
      const ids = [...posts.keys()].filter(id=>platform==='tieba'?/^[1-9]\d*$/.test(id):/^BV[a-zA-Z0-9]{10}$/.test(id))
      const actions = db.prepare(`SELECT kind,platform,status,confirmed_at,target_json,receipt_json FROM actions WHERE platform=?
        AND kind IN ('tieba.reply','tieba.post','bilibili.comment','bilibili.reply','bilibili.dynamic')
        AND status IN ('confirmed','queued','leased','submitting','submitted','unknown')
        AND json_extract(metadata_json,'$.prepared_in.round_id')=?`).all(platform,round.id)
      let published=0, pending=0, uncertain=0
      for(const row of actions){
        const target=JSON.parse(row.target_json),receipt=JSON.parse(row.receipt_json)
        if(['dm','live'].includes(target.channel)||target.via==='dm'||String(target.conversation_id??'').startsWith('dm:'))continue
        if(nativeActionConfirmation(this.store,{...row,target,receipt}))published++
        else if(row.status==='confirmed'||row.status==='unknown')uncertain++
        else pending++
      }
      const lines=[]
      if(ids.length)lines.push((platform==='tieba'?'已读取帖子':'已打开视频预览')+' '+ids.length+' 个，编号 '+ids.slice(0,6).join('、')+'。')
      if(published)lines.push('已确认发表 '+published+' 条。')
      if(pending)lines.push('已有 '+pending+' 条在发表队列中。')
      if(uncertain)lines.push('有 '+uncertain+' 条发表待核对。')
      if(lines.length)return '【'+titles[platform]+'近期活动】'+localTime(round.updated_at)+'\n'+lines.join('\n')+
        '\n以上是历史进度。当前要处理的消息和收件人以本轮资料为准。队列中的原稿由原任务处理。'
    }
    return ''
  }

  async parent(input) {
    if (!this.enabled(input.platform) || input.purpose === 'platform-window' || input.legacy_visible) return null
    return (await this.ensure(input.platform)).id
  }

  async ensure(platform) {
    if (!this.enabled(platform)) throw new Error('当前平台的固定会话未开启')
    const id = this.id(platform)
    const agents = this.ctx.get?.('agents')??this.ctx.agents
    const live = this.controller.get(id)?.session
    if (live&&(!agents||agents.get(id)?.session===live)) return live
    const desktop = agents?.get(id)?.session
    if (desktop && !desktop.header.origin && desktop.header.cwd === await this.resources.workspace(NATIVE_HOME_WORKSPACE_ID)) return desktop
    if (this.opening.has(platform)) return this.opening.get(platform)
    const pending = this.open(platform, id)
    this.opening.set(platform, pending)
    try { return await pending }
    finally { this.opening.delete(platform) }
  }

  async open(platform, id) {
    const input = {
      session_id: id, workspace_id: NATIVE_HOME_WORKSPACE_ID, platform,
      conversation_id: '', purpose: 'platform-window', session_title: titles[platform],
    }
    const stored = await this.workerLog(id)
    if (stored) {
      try {
        if (stored.header.origin) throw new Error('固定窗口不能占用内部会话')
      } finally { await stored.close() }
      await this.controller.resume(input)
    } else await this.controller.create(input)
    let session = this.controller.get(id)?.session
    if (!session || typeof session.append !== 'function') throw new Error('固定会话未建立')
    // DSH hides blank sessions until the log contains a turn boundary. Open
    // a completed turn with the SDK's protected system head before any relay.
    // Reload state so a later owner message starts at the correct turn number.
    if (!session.snapshotEvents().some(event => event.type === 'turn/start')) {
      const sdk = await this.controller.sdk()
      session.append([
        ['turn/start', { turn: 1 }],
        ['step/start', { turn: 1, step: 1 }],
        ['system/message', { turn: 1, step: 1, message: sdk.createSystemMessage('') }, { surfaceOp: 'append' }],
        ['step/end', { turn: 1, step: 1 }],
        ['turn/end', { turn: 1, reason: { kind: 'completed' } }],
      ])
      await this.controller.flush({ session_id: id })
      await this.controller.dispose({ session_id: id })
      await this.controller.resume(input)
      session = this.controller.get(id)?.session
      if (!session?.snapshotEvents().some(event => event.type === 'turn/start')) throw new Error('固定会话的显示记录尚未持久化')
    }
    if (!session.snapshotEvents().some(event => event.data?.source?.kind === sourceKind)) {
      await this.append(session, [{ id: 'welcome', text: titles[platform] + '的消息和发表结果会在这里更新。' }])
    }
    return session
  }

  async append(session, entries, {require_idle=false}={}) {
    const sdk = await this.controller.sdk()
    if(require_idle&&this.controller.status({session_id:session.id}).busy)return false
    const previous = session.snapshotEvents(Math.max(0, (session.seq ?? 0) - 512))
    const seen = new Set(previous.filter(event => event.data?.source?.kind === sourceKind)
      .map(event => event.data.source.activity_event_id))
    const events = entries.filter(entry => !seen.has(entry.id)).map(entry => [
      'user/message',
      sdk.createUserMessage({
        content: [{ type: 'text', text: entry.text }],
        source: { kind: sourceKind, activity_event_id: entry.id,
          ...(Number.isSafeInteger(entry.activity_source_at)?{activity_source_at:entry.activity_source_at}:{}),
          ...(entry.public_activity===true?{public_activity:true}:{}) },
      }),
      { surfaceOp: 'append' },
    ])
    if (events.length) session.append(events)
    await this.controller.flush({ session_id: session.id })
    return true
  }

  // The SDK's reviewer reads surface nodes directly, before request filtering.
  // Fold only our own older public mirrors. Append-origin transcript, approvals,
  // user instructions, actual tool calls and receipts remain intact.
  async compactTiebaRelays(session) {
    if (this.checkedRelaySeq.get(session) === session.seq || !session.surface?.nodes) return
    const sdk = await this.controller.sdk()
    if (this.controller.status({session_id:session.id}).busy) return
    const nodes = session.surface.nodes
    const groups = []
    let count = 0, size = 0, group
    for (let i = nodes.length - 1; i > 0; i--) {
      const seq = nodes[i], event = session.snapshotEvents(seq,seq+1)[0]
      const source = event?.data?.source, content = event?.data?.content
      if (event?.type !== 'user/message' || source?.kind !== sourceKind || !source.public_activity ||
          content?.length !== 1 || content[0].type !== 'text') {
        group = null
        continue
      }
      count++
      size += content[0].text.length
      if (count <= 24 && size <= 16000) continue
      if (!group) { group = []; groups.push(group) }
      group.push(seq)
    }
    if (count > 48 || size > 32000) {
      const events = groups.map(group => {
        const ids = group.reverse()
        return ['user/message', sdk.createUserMessage({
          content:[{type:'text',text:'此前 '+ids.length+' 条贴吧动态已折叠。发表状态和重复发送请核对原始回执。'}],
          source:{kind:sourceKind,activity_event_id:'fold:'+ids[0]}
        }), {surfaceOp:{op:'replace',startSeq:ids[0],endSeq:ids.at(-1)},sourceEventSeqs:ids}]
      })
      session.append(events)
      await this.controller.flush({session_id:session.id})
    }
    this.checkedRelaySeq.set(session,session.seq)
  }

  eventText(row) {
    const metadata = JSON.parse(row.metadata_json)
    const getAction = id => this.store.db.prepare('SELECT kind,platform,target_json,receipt_json,body,source_evidence_id FROM actions WHERE id=?').get(id ?? '')
    const evidenceText = id => this.store.db.prepare('SELECT text,actor_uid FROM evidence WHERE id=? AND platform=?').get(id ?? '', row.platform)
    const actionEvent = row.source_type === 'native_action_service'
    const inputEvent = row.source_type === 'native_activity' && metadata.event_name === 'activity.enqueued'
    const qqEvent = row.platform === 'qq' && row.event_key.startsWith('qq:inbound_admitted:')
    if (!actionEvent && !inputEvent && !qqEvent) return ''
    const action = getAction(actionEvent ? metadata.action_id : inputEvent ? metadata.task_id : metadata.inbound_id)
    if (!action || action.platform !== row.platform) return ''
    const target = JSON.parse(action.target_json)
    if(inputEvent&&row.platform==='tieba'&&target.channel!=='dm'&&!String(target.conversation_id??'').startsWith('dm:'))return ''
    const location = row.platform === 'tieba' ? target.bar ? target.bar + '吧' : '贴吧' :
      row.platform === 'bilibili' ? target.channel === 'dm' || target.via === 'dm' ? 'B站私信' : 'B站' :
      target.conversation_id?.startsWith('group:') ? 'QQ群 ' + target.conversation_id.slice(6) : 'QQ 私聊'
    const prefix = localTime(row.recorded_at) + ' · ' + location + ' · '
    if (!actionEvent) {
      if (action.kind !== (inputEvent ? 'activity.incoming' : 'qq.inbound') || !action.source_evidence_id) return ''
      const source = evidenceText(action.source_evidence_id)
      if (!source?.text) return ''
      const name = source.actor_uid ? this.store.getPlatformIdentity(row.platform, source.actor_uid)?.display_name : ''
      return prefix + '收到消息' + (name ? ' · ' + excerpt(name) : '') + '\n' + excerpt(source.text)
    }
    if (!terminal.has(metadata.event_name) || !['tieba.reply', 'tieba.post', 'tieba.message', 'qq.send',
      'bilibili.comment', 'bilibili.reply', 'bilibili.dynamic'].includes(action.kind)) return ''
    const proof = JSON.parse(action.receipt_json)
    const confirmed = metadata.event_name === 'action.confirmed' && proof.accepted === true &&
      typeof proof.server_id === 'string' && /^[1-9]\d*$/.test(proof.server_id)
    const state = confirmed ? '已发送' : ({ 'action.blocked': row.platform==='tieba'&&proof.rejected===true&&proof.code===210009?'贴吧退回本次发表（210009）':'发送受限', 'action.cancelled': '已取消' })[metadata.event_name] ?? '发表结果待核对'
    let body = action.body
    if (row.platform === 'qq') try {
      body = JSON.parse(body).map(part => part.type === 'text' ? part.text : '[媒体]').join('')
    } catch { body = '[消息正文未读取]' }
    const tid = proof.thread_id ?? target.thread_id
    let url = ''
    if (row.platform === 'tieba' && action.kind !== 'tieba.message' && /^[1-9]\d*$/.test(tid ?? '')) {
      const pid=confirmed?proof.server_id:target.post_id
      url = '\nhttps://tieba.baidu.com/p/' + tid + (/^[1-9]\d*$/.test(pid??'') ? '?pid=' + pid : '')
    }
    if (row.platform === 'bilibili' && location === 'B站' && target.channel !== 'live') {
      if (action.kind === 'bilibili.dynamic' && confirmed) url = '\nhttps://t.bilibili.com/' + proof.server_id
      else if (String(target.object_type) === '1' && /^[1-9]\d*$/.test(target.object_id ?? '')) {
        url = '\nhttps://www.bilibili.com/video/av' + target.object_id
      }
    }
    return prefix + state + '\n' + [target.title, excerpt(body)].filter(Boolean).join('\n') + url
  }

  scan() {
    if (this.flight) return this.flight
    this.flight = this.scanOnce().finally(() => { this.flight = null })
    return this.flight
  }

  async scanOnce() {
    const selected = Object.keys(titles).filter(platform => this.enabled(platform))
    if (!selected.length) return
    const sql = this.store.db
    const snapshot = sql.prepare('SELECT value_json FROM cache_entries WHERE key=?').get(cursorKey)
    const prior = snapshot ? JSON.parse(snapshot.value_json) : {}
    const tail = sql.prepare('SELECT COALESCE(max(rowid),0) AS n FROM journal_events').get().n
    const last = prior.rowid ?? tail
    const manualRounds = {...prior.platform_rounds}
    const cursors = {...prior.platform_rowids}
    // Range-scan the journal tail in rowid order rather than scan all of a
    // platform's history through its platform/time index and then sort it.
    const scanRows = `SELECT rowid,id,platform,source_type,event_key,metadata_json,recorded_at,source_at,visibility FROM journal_events NOT INDEXED
      WHERE rowid>? AND rowid<=? AND platform=? AND
      (source_type='native_action_service' AND status IN ('confirmed','blocked','unknown','cancelled')
        OR source_type='native_activity' AND json_extract(metadata_json,'$.event_name')='activity.enqueued'
        OR platform='qq' AND event_key LIKE 'qq:inbound_admitted:%')`
    const readRows = sql.prepare(scanRows+' ORDER BY rowid LIMIT '+windowRelayLimit)
    const backfillBili = selected.includes('bilibili') && !prior.bilibili_backfilled
    const biliHistory = backfillBili ? sql.prepare(`SELECT rowid,id,platform,source_type,event_key,metadata_json,recorded_at FROM journal_events
      WHERE rowid<=? AND platform='bilibili' AND (source_type='native_action_service' AND status IN ('confirmed','blocked','unknown','cancelled')
        OR source_type='native_activity' AND json_extract(metadata_json,'$.event_name')='activity.enqueued')
      ORDER BY rowid DESC LIMIT 32`).all(last).reverse() : []
    for (const platform of selected) {
      const session = await this.ensure(platform)
      await this.attachWindow(session)
      const cursor=cursors[platform]??last,through=Math.max(cursor,Math.min(tail,cursor+windowScanRows))
      const rows=readRows.all(cursor,through,platform)
      const entries = (platform === 'bilibili' ? [...biliHistory, ...rows] : rows)
        .map(row => ({id: row.id, text: this.eventText(row),public_activity:row.platform==='tieba'&&row.source_type==='native_action_service'&&row.visibility==='public',activity_source_at:row.source_type==='native_action_service'?row.source_at:undefined})).filter(entry => entry.text)
      let projected
      if(platform==='tieba'||platform==='bilibili'){
        const previous=manualRounds[platform]??(platform==='tieba'?prior.manual_rounds:undefined)
        projected=manualPlatformRoundWindow(this.store,platform,previous)
        entries.push(...projected.entries)
      }
      if (entries.length&&!await this.append(session,entries,{require_idle:platform==='tieba'}))continue
      if (platform === 'tieba') await this.compactTiebaRelays(session)
      if(projected)manualRounds[platform]=projected.state
      cursors[platform]=rows.length===windowRelayLimit?rows.at(-1).rowid:through
    }
    sql.prepare(`INSERT INTO cache_entries(key,kind,schema_id,schema_version,value_json,created_at,expires_at)
      VALUES(?,'platform_windows','companion.platform_windows',1,?,?,NULL)
      ON CONFLICT(key) DO UPDATE SET value_json=excluded.value_json,created_at=excluded.created_at`)
      .run(cursorKey, JSON.stringify({...prior,rowid:last,...(backfillBili?{bilibili_backfilled:true}:{}),platform_rowids:cursors,platform_rounds:manualRounds}), Date.now())
    for (const platform of ['tieba','bilibili']) if (selected.includes(platform)) await this.archiveOldWindows(platform)
  }

  async attachWindow(session) {
    if (this.attached.has(session.id)) return
    // The desktop workspace registry can become available after native
    // sessions start. Attach when the service is live, even on a later pulse.
    const registry = this.ctx.get?.('workspaceRegistry') ?? this.ctx.workspaceRegistry
    if (!registry?.resolveByPath) return
    const cwd = await this.resources.workspace(NATIVE_HOME_WORKSPACE_ID)
    const workspace = await registry.resolveByPath(cwd) ?? await registry.create(cwd,NATIVE_HOME_WORKSPACE_TITLE)
    await workspace.attachSession(session.id)
    if (!registry.archivedSessionIds?.includes(session.id)) await registry.pinSession?.(session.id)
    this.attached.add(session.id)
  }

  async archiveOldWindows(platform) {
    const registry = this.ctx.get?.('workspaceRegistry')
    const cwd = await this.resources.workspace(NATIVE_HOME_WORKSPACE_ID)
    const workspace = await registry?.resolveByPath?.(cwd)
    const archived = new Set(registry?.archivedSessionIds), pinned = new Set(registry?.pinnedSessionIds)
    const old = (workspace?.sessionIds??[]).filter(id => typeof id==='string'&&id.startsWith('companion-native-'+platform+'-')&&
      !archived.has(id)&&!pinned.has(id)&&this.controller.status({session_id:id}).busy!==true).slice(0,8)
    for (const id of old) try { await this.controller.archive(id) } catch {}
  }
}
