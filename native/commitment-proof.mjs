import {nativeActionConfirmation,tiebaPublicationVisibilityFacts} from './action-recall.mjs'
import {isPlainObject} from './contracts.mjs'
import {fields, rawText, redactText, timestamp} from './memory-rules.mjs'
import {NativeOutbox} from './outbox.mjs'
import {canonicalBar} from './tieba-atmosphere.mjs'

const ACTION_ID = /^action:[a-f0-9]{64}$/
const WATCH_ID = /^bilibili:watch:[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/
const BV_ID = /^BV[A-Za-z0-9]{10}$/
const PLATFORM_ID = /^[1-9]\d{0,29}$/
const ASSET_ID = /^asset:[a-f0-9]{64}$/
const QQ_CHAT = /^(?:private|group):[1-9]\d{0,29}$/
const BILI_VIDEO = 'https://www.bilibili.com/video/'
const REQUIRED_COORDINATES = {
  'bilibili.watch': ['bvid'],
  'tieba.post': ['bar', 'title'],
  'tieba.reply': ['bar', 'thread_id'],
  'bilibili.comment': ['object_id', 'object_type'],
  'bilibili.reply': ['object_id', 'object_type', 'root_reply_id', 'parent_reply_id'],
  'bilibili.dynamic': ['body_contains'],
  'bilibili.share': ['bvid', 'via'],
  'qq.send': ['conversation_id'],
}

function pattern(value, expression, name) {
  if (typeof value !== 'string' || !expression.test(value)) throw new Error('承诺需要准确的' + name)
  return value
}

function plainText(value, name, max) {
  const text = rawText(value, name, max, true).trim()
  if (text.includes('\0') || redactText(text) !== text) throw new Error(name + '不能引用私密凭据')
  return text
}

export function validateNativeCommitmentTarget(target) {
  if (!isPlainObject(target) || !Object.hasOwn(REQUIRED_COORDINATES, target.kind)) throw new Error('未知承诺目标类型')
  const {kind} = target, required = REQUIRED_COORDINATES[kind]
  const optional = kind === 'tieba.reply' ? ['post_id', 'sub_reply_id', 'body_contains']
    : kind === 'bilibili.share' ? ['destination', 'body_contains'] : kind === 'bilibili.watch' ? [] : ['body_contains']
  fields(target, ['kind', ...required, ...optional], '承诺目标')
  if (required.some(key => !Object.hasOwn(target, key))) throw new Error('承诺目标缺少准确坐标')
  if (target.sub_reply_id !== undefined && target.post_id === undefined) throw new Error('楼中楼承诺需要父楼ID')
  const normalized = {kind}
  for (const key of [...new Set([...required, ...optional])]) {
    const value = target[key]
    if (value === undefined && !required.includes(key)) continue
    if (key === 'bvid') normalized.bvid = pattern(value, BV_ID, 'BV号')
    else if (key === 'bar') normalized.bar = canonicalBar(value)
    else if (key === 'title') normalized.title = plainText(value, '帖子标题', 180)
    else if (key === 'body_contains') normalized.body_contains = plainText(value, '正文匹配片段', 320)
    else if (key === 'conversation_id') normalized.conversation_id = pattern(value, QQ_CHAT, 'QQ会话坐标')
    else if (key === 'via' || key === 'destination') normalized[key] = value
    else normalized[key] = pattern(value, PLATFORM_ID, key)
  }
  if (kind === 'bilibili.share') {
    if (!['qq', 'comment', 'dynamic'].includes(normalized.via)) throw new Error('分享承诺需明确分享渠道')
    if (normalized.via === 'qq' ? !['owner', 'group', 'both'].includes(normalized.destination) : normalized.destination !== undefined) throw new Error('QQ分享承诺需明确分享对象')
  }
  return normalized
}

function clockOf(store, commitment, now) {
  const after = timestamp(commitment?.created_at, '承诺建立时间')
  const at = timestamp(typeof now === 'function' ? now() : now ?? store.now(), '凭据核验时钟')
  if (at < after) throw new Error('凭据核验早于承诺建立时间')
  return {after, at}
}

function afterCommitment(value, {after, at}) {
  return Number.isSafeInteger(value) && value > after && value <= at
}

function matchesPublication(action, target) {
  if (!action || action.kind !== target.kind || action.platform !== target.kind.split('.')[0]) return false
  const saved = action.target
  if (target.kind === 'bilibili.reply' && (saved.channel ?? 'comment') !== 'comment') return false
  if (target.kind === 'tieba.reply' && (saved.post_id ?? undefined) !== target.post_id) return false
  if (target.kind === 'tieba.reply' && (saved.sub_reply_id ?? undefined) !== target.sub_reply_id) return false
  for (const [key, expected] of Object.entries(target)) {
    if (key === 'kind' || key === 'body_contains') continue
    let value = saved[key]
    if (key === 'bar') {
      try { value = canonicalBar(value) } catch { return false }
    } else if (key === 'title') value = typeof value === 'string' ? value.trim() : value
    if (value !== expected) return false
  }
  if (target.body_contains === undefined) return true
  const body = action.kind === 'qq.send'
    ? (Array.isArray(saved.segments) ? saved.segments : []).filter(item => item?.type === 'text').map(item => item.text ?? item.data?.text ?? '').join('')
    : action.body
  return body.includes(target.body_contains)
}

function loadAction(store, proof, target) {
  fields(proof, ['action_id'], '发表承诺凭据')
  const actionId = pattern(proof.action_id, ACTION_ID, '原生操作ID')
  const action = new NativeOutbox({store, now: store.now}).get(actionId)
  if (!matchesPublication(action, target)) throw new Error('此操作的种类、平台或具体发表目标与承诺不符')
  const evidence = action.source_evidence_id && store.db.prepare('SELECT visibility FROM evidence WHERE id=?').get(action.source_evidence_id)
  if (evidence?.visibility === 'secret' || action.metadata.sharing?.origin?.visibility === 'secret') throw new Error('此操作凭据不在承诺可核验范围')
  return action
}

function actionJournal(store, action, status, names, occurredAt, serverId) {
  return store.db.prepare(`SELECT id FROM journal_events WHERE platform=? AND source_type='native_action_service' AND status=? AND source_at=?
    AND json_extract(metadata_json,'$.action_id')=? AND json_extract(metadata_json,'$.request_digest')=?
    AND json_extract(metadata_json,'$.event_name') IN (${names.map(() => '?').join(',')})
    AND (? IS NULL OR json_extract(metadata_json,'$.server_id')=?) LIMIT 1`)
    .get(action.platform, status, occurredAt, action.id, action.request_digest, ...names, serverId ?? null, serverId ?? null)
}

function published(store, target, proof, clock) {
  const action = loadAction(store, proof, target), {confirmed_at, receipt, kind} = action
  const confirmation = nativeActionConfirmation(store, action)
  if (confirmation === 'verified_qq_deliveries') {
    const outbox = new NativeOutbox({store, now: store.now})
    const complete = action.metadata.sharing.children.every(({action_id}) => {
      const child = outbox.get(action_id)
      return child && afterCommitment(child.confirmed_at, clock) && actionJournal(store, child, 'confirmed', ['action.confirmed'], child.confirmed_at, child.receipt.server_id)
    })
    const event = complete && store.db.prepare(`SELECT source_at FROM journal_events WHERE platform='bilibili' AND source_type='native_sharing'
      AND ref=? AND event_type='log' AND status='recorded' AND source_at>=? AND source_at<=?
      AND json_extract(metadata_json,'$.subtype')='share_intent_result' AND json_extract(metadata_json,'$.intent_id')=?
      AND json_extract(metadata_json,'$.outcome')='completed' AND json_extract(metadata_json,'$.published_count')=?
      ORDER BY source_at DESC LIMIT 1`).get(target.bvid, action.updated_at, clock.at, action.id, action.metadata.sharing.children.length)
    if (!event || !afterCommitment(event.source_at, clock)) throw new Error('分享缺少承诺建立后的真实QQ投递凭据')
    return {kind, action_id: action.id, confirmed_at: event.source_at, confirmation}
  }
  if (!confirmation || !afterCommitment(confirmed_at, clock)) throw new Error('未找到承诺建立后该目标的已确认回执')
  if (action.platform !== 'qq' && !PLATFORM_ID.test(receipt.server_id)) throw new Error('发表回执没有有效服务器ID')
  if (kind === 'tieba.post' && !PLATFORM_ID.test(receipt.thread_id ?? '')) throw new Error('贴吧新帖回执没有有效主题ID')
  if (kind === 'tieba.reply' && (receipt.thread_id !== undefined && receipt.thread_id !== target.thread_id
    || receipt.parent_post_id !== undefined && receipt.parent_post_id !== target.post_id
    || receipt.parent_sub_reply_id !== undefined && receipt.parent_sub_reply_id !== target.sub_reply_id
    || receipt.server_id === target.post_id || receipt.server_id === target.sub_reply_id)) throw new Error('贴吧回执具体位置与承诺不符')
  if (confirmation === 'exact_server_readback' && !afterCommitment(receipt.readback?.source_at, clock)
    && !afterCommitment(action.metadata.attempted_at, clock)) throw new Error('这次回读不能证明内容在承诺之后发表')
  const event = actionJournal(store, action, 'confirmed', ['action.confirmed', 'action.reconciled'], confirmed_at, receipt.server_id)
  if (!event) throw new Error('找不到该发表动作对应的原生回执事件')
  return {kind, action_id: action.id, confirmed_at, confirmation, server_id: receipt.server_id,
    ...(kind === 'tieba.post' ? {thread_id: receipt.thread_id} : {}),
    ...(tiebaPublicationVisibilityFacts(kind, receipt) ?? (typeof receipt.visible === 'boolean' ? {public_visible: receipt.visible} : {}))}
}

function subtitleEvidence(store, event, evidenceIds) {
  const getEvidence = store.db.prepare(`SELECT id, ref, source_message_id, source_json, CAST(text AS BLOB) AS bytes
    FROM evidence WHERE id=? AND platform='bilibili' AND visibility='public' AND direction='observation'
    AND source_type='platform' AND status='confirmed' AND confirmation='source_observation' AND recorded_at<=?`)
  const ref = BILI_VIDEO + event.ref, prefix = 'subtitle:' + event.ref + ':'
  return [...new Set(evidenceIds)].filter(id => {
    if (typeof id !== 'string') return false
    const row = getEvidence.get(id, event.source_at)
    if (row?.ref !== ref || !row.source_message_id.startsWith(prefix) || !Buffer.from(row.bytes).toString('utf8').trim()) return false
    const source = JSON.parse(row.source_json)
    return source.kind === 'platform_read' && source.explicit === true && ['trusted-source-read', 'native-bilibili'].includes(source.pipeline)
  })
}

function frameEvidence(store, event, watchId, assets, clock) {
  const ref = BILI_VIDEO + event.ref
  const getAsset = store.db.prepare("SELECT source_ref,manifest_json FROM assets WHERE id=? AND media_type LIKE 'image/%' AND byte_size>0")
  const valid = assets.filter(id => {
    if (typeof id !== 'string' || !ASSET_ID.test(id)) return false
    const row = getAsset.get(id)
    if (!row) return false
    const manifest = JSON.parse(row.manifest_json)
    const record = [{source_ref: row.source_ref, manifest}, ...(manifest.registrations ?? [])]
    return record.some(item => item.source_ref === ref && item.manifest?.platform === 'bilibili'
      && item.manifest?.source_kind === 'sampled_video_frames' && item.manifest?.full_video_view_claim === false)
  })
  if (!valid.length) return []
  const reads = store.db.prepare(`SELECT rowid, json_extract(metadata_json,'$.batch_id') AS batch FROM journal_events
    WHERE source_type='native_task_result' AND event_type='log' AND status='recorded' AND platform='bilibili'
    AND source_at>=? AND source_at<=? AND json_extract(metadata_json,'$.tool')='companion_read'
    AND json_extract(metadata_json,'$.outcome.watch_id')=? AND json_extract(metadata_json,'$.outcome.content_kind')='sampled_frames'
    AND EXISTS(SELECT 1 FROM json_each(metadata_json,'$.outcome.resource_ids') WHERE value=?)`)
    .all(event.source_at, clock.at, watchId, event.ref)
  if (!reads.length) return []
  const getImage = store.db.prepare(`SELECT source_at FROM journal_events WHERE source_type='native_task_result' AND event_type='log' AND status='recorded'
    AND rowid>? AND source_at>=? AND source_at<=? AND json_extract(metadata_json,'$.batch_id')=?
    AND json_extract(metadata_json,'$.tool')='companion_image' AND json_extract(metadata_json,'$.outcome.kind')='image_view'
    AND json_extract(metadata_json,'$.outcome.asset_ref')=? ORDER BY source_at LIMIT 1`)
  const results = []
  for (const id of new Set(valid)) {
    for (const read of reads) {
      if (typeof read.batch !== 'string' || !read.batch) continue
      const image = getImage.get(read.rowid, event.source_at, clock.at, read.batch, id)
      if (!image) continue
      results.push({id, at: image.source_at})
      break
    }
  }
  return results
}

function watched(store, target, proof, clock) {
  fields(proof, ['watch_id'], 'B站观看承诺凭据')
  const watchId = pattern(proof.watch_id, WATCH_ID, '原生观看记录ID')
  const event = store.db.prepare(`SELECT ref,source_at,metadata_json FROM journal_events WHERE event_key=?
    AND platform='bilibili' AND event_type='platform_read' AND status='recorded' AND direction='observation' AND source_type='native_bilibili'`).get(watchId)
  if (!event || event.ref !== target.bvid || !afterCommitment(event.source_at, clock)) throw new Error('未找到承诺建立后这个BV号的原生观看记录')
  const meta = JSON.parse(event.metadata_json)
  if (meta.subtype !== 'video_watch' || meta.full_video_view_claim !== false) throw new Error('该记录不能证明读取了视频内容')
  const common = {kind: target.kind, watch_id: watchId, bvid: target.bvid, confirmed_at: event.source_at, full_video_view_claim: false}
  if (meta.mode === 'subtitles' && Array.isArray(meta.evidence_ids)) {
    const evidence_ids = subtitleEvidence(store, event, meta.evidence_ids)
    if (evidence_ids.length) return {...common, confirmation: 'official_subtitle_content', evidence_ids}
  }
  if (meta.mode === 'frames' && meta.sampled_frames === true && Array.isArray(meta.asset_ids)) {
    const frames = frameEvidence(store, event, watchId, meta.asset_ids, clock)
    if (frames.length) return {...common, confirmed_at: Math.max(...frames.map(frame => frame.at)), confirmation: 'sampled_frames_read', asset_refs: frames.map(frame => frame.id)}
  }
  throw new Error('没有可核验的官方字幕正文或实际查看记录，承诺仍未完成')
}

/** Validate only immutable native observations and real platform receipts. */
export function verifyNativeCommitmentProof({store, commitment, proof, now} = {}) {
  const clock = clockOf(store, commitment, now), target = validateNativeCommitmentTarget(commitment?.target)
  return target.kind === 'bilibili.watch' ? watched(store, target, proof, clock) : published(store, target, proof, clock)
}

/** Resolve a proof from local native records without browsing or publishing.
 * The matching publication must be unique. A repeated read of the same BV
 * can use the latest verifiable observation of that exact video. */
export function findNativeCommitmentProof({store, commitment, now} = {}) {
  const clock = clockOf(store, commitment, now), target = validateNativeCommitmentTarget(commitment?.target)
  if (target.kind === 'bilibili.watch') {
    const rows = store.db.prepare(`SELECT event_key FROM journal_events WHERE event_type='platform_read' AND status='recorded'
      AND source_at>? AND source_at<=? AND platform='bilibili' AND ref=? AND source_type='native_bilibili'
      AND json_extract(metadata_json,'$.subtype')='video_watch' AND json_extract(metadata_json,'$.mode') IN ('subtitles','frames')
      ORDER BY source_at DESC,rowid DESC LIMIT 32`).all(clock.after, clock.at, target.bvid)
    for (const row of rows) {
      try { return watched(store, target, {watch_id: row.event_key}, clock) } catch { /* No readable content for this observation. */ }
    }
    return null
  }

  const kind = target.kind, platform = kind.split('.')[0], share = kind === 'bilibili.share' && target.via === 'qq'
  const conditions = ['a.kind=?', 'a.platform=?', 'a.status=?'], values = [kind, platform, share ? 'completed' : 'confirmed']
  for (const key of ['thread_id', 'post_id', 'sub_reply_id', 'object_id', 'object_type', 'root_reply_id', 'parent_reply_id', 'bvid', 'conversation_id', 'via', 'destination']) {
    if (target[key] === undefined && !(kind === 'tieba.reply' && ['post_id', 'sub_reply_id'].includes(key))) continue
    conditions.push(`json_extract(a.target_json,'$.${key}') IS ?`)
    values.push(target[key] ?? null)
  }
  if (target.body_contains && platform !== 'qq') {
    conditions.push('instr(a.body,?)>0')
    values.push(target.body_contains)
  }
  const journal = share ? "j.event_type='log' AND j.status='recorded' AND j.source_type='native_sharing' AND json_extract(j.metadata_json,'$.outcome')='completed'"
    : "j.event_type='experience' AND j.status='confirmed' AND j.source_type='native_action_service'"
  const eventId = share ? 'intent_id' : 'action_id'
  const rows = store.db.prepare(`SELECT DISTINCT a.id FROM journal_events j JOIN actions a
    ON a.id=json_extract(j.metadata_json,'$.${eventId}') WHERE ${journal} AND j.source_at>? AND j.source_at<=?
    AND ${conditions.join(' AND ')} LIMIT 65`).all(clock.after, clock.at, ...values)
  if (rows.length > 64) return null
  let result = null
  for (const {id} of rows) {
    let proof
    try { proof = published(store, target, {action_id: id}, clock) } catch { continue }
    if (result) return null
    result = proof
  }
  return result
}

/** A draft, local validation failure or unknown send cannot stand in for a
 * platform's explicit rejection. Preserve the original target and reason. */
export function verifyNativeCommitmentBlockedProof({store, commitment, proof, now} = {}) {
  const clock = clockOf(store, commitment, now), target = validateNativeCommitmentTarget(commitment?.target)
  if (target.kind === 'bilibili.watch') throw new Error('观看未取得内容，承诺仍未完成')
  const action = loadAction(store, proof, target), {receipt, metadata, updated_at} = action
  if (!afterCommitment(updated_at, clock) || action.status !== 'blocked' || metadata.confirmed_rejection !== true
    || receipt.source !== 'server_receipt' || receipt.rejected !== true || receipt.code === 0 || !Number.isSafeInteger(receipt.code)
    || !actionJournal(store, action, 'blocked', ['action.blocked'], updated_at)) throw new Error('没有该目标的明确平台拒绝凭据，保留未完成状态')
  return {kind: action.kind, action_id: action.id, blocked_at: updated_at, confirmation: 'server_rejected', server_code: receipt.code}
}
