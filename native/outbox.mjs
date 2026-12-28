import { createHash, randomUUID } from 'node:crypto'
import {isDeepStrictEqual} from 'node:util'
import {validateModerationStateProof} from './qq-moderation.mjs'
import {validateTiebaSignStateProof} from './tieba-sign-state.mjs'
import { NativeStore } from './store.mjs'
import { validateJson, stringifyJson, isPlainObject } from './contracts.mjs'

const digest = value => createHash('sha256').update(value).digest('hex')
const idOf = value => 'action:' + digest(value)
const fields = (value, allowed) => {
  if (!isPlainObject(value) || Object.keys(value).some(key => !allowed.includes(key))) throw new Error('动作参数含未定义字段')
}
const canonical = value => Array.isArray(value) ? value.map(canonical) : isPlainObject(value)
  ? Object.fromEntries(Object.keys(value).sort().map(key => [key, canonical(value[key])])) : value
const encode = value => stringifyJson(canonical(validateJson(value)))
function targetOf(input) {
  const target = validateJson(input, { object: true, maxBytes: 65536 })
  const visit = value => {
    for (const [key, child] of Object.entries(value)) {
      if (/(?:^|_)(?:id|uid|pid|mid)$/.test(key) && child !== null && typeof child !== 'string') throw new Error('平台身份和回复坐标必须使用字符串')
      if (isPlainObject(child) || Array.isArray(child)) visit(child)
    }
  }
  visit(target)
  return target
}
const SELECT = 'SELECT actions.*,CAST(body AS BLOB) AS body_bytes FROM actions'
// Use for application reads; physical rows must remain blocked to old senders.
export const NATIVE_OUTBOX_STATUS_SQL = "CASE WHEN status='blocked' AND json_extract(metadata_json,'$.workflow_channel_action')=1 AND json_extract(metadata_json,'$.workflow_pending') IN ('draft','queued') THEN json_extract(metadata_json,'$.workflow_pending') ELSE status END"
const PUBLIC_KINDS = new Set(['tieba.reply','tieba.post','bilibili.comment','bilibili.reply','bilibili.dynamic'])
const workflowApprovals=new WeakMap()

export function configureNativeWorkflowApprovals(store,load){
  if(!(store instanceof NativeStore)||typeof load!=='function')throw new TypeError('受控审批存储无效')
  workflowApprovals.set(store,load)
}

export function storedNativeOutboxStatus(status,metadata){
  // The old executor understands blocked actions. Park a workflow draft or
  // queue entry there so a downgrade cannot claim it without the new gate.
  delete metadata.workflow_pending
  if(metadata.workflow_channel_action===true&&['draft','queued'].includes(status)){
    metadata.workflow_pending=status
    return 'blocked'
  }
  return status
}
/** Host-owned lease identity only. No caller/model-supplied PID is accepted. */
export function nativeProcessLeaseOwner(store){
  const lease=store.getDocument('runtime-lease:channels')
  return {lease_owner_pid:process.pid,lease_owner_holder_id:lease?.type==='runtime_lease'&&lease.value.pid===process.pid&&typeof lease.value.holder_id==='string'?lease.value.holder_id:''}
}
export function actionVisibility(action) {
  const target=action.target??{},conversation=typeof target.conversation_id==='string'?target.conversation_id:''
  const privateBili=action.platform==='bilibili'&&(target.channel==='dm'||target.via==='dm')||action.platform==='tieba'&&action.kind==='tieba.message'
  if(privateBili&&!/^dm:[0-9]+$/.test(conversation))throw new Error('私信必须明确dm:完整UID会话')
  return {conversation_id:conversation,visibility:privateBili?'conversation':action.status==='confirmed'&&PUBLIC_KINDS.has(action.kind)?'public':conversation?'conversation':'owner'}
}
function project(row, internal = false, approvals) {
  if (!row) return null
  const metadata = JSON.parse(row.metadata_json)
  const controlled=metadata.workflow_channel_action===true
  const status=controlled&&row.status==='blocked'&&['draft','queued'].includes(metadata.workflow_pending)?metadata.workflow_pending:row.status
  const approval_token=internal&&controlled?(approvals?.()?.channelApproval({action_id:row.id,platform:row.platform,request_digest:row.request_digest})??''):row.approval_token
  if (!internal) { delete metadata.lease_token; delete metadata.lease_until; delete metadata.lease_owner_pid; delete metadata.lease_owner_holder_id }
  return { id: row.id, platform: row.platform, kind: row.kind, target: JSON.parse(row.target_json),
    body: Buffer.from(row.body_bytes).toString('utf8'), body_digest: row.body_digest, request_digest: row.request_digest,
    status, receipt: JSON.parse(row.receipt_json), source_evidence_id: row.source_evidence_id,
    created_at: row.created_at, updated_at: row.updated_at, not_before: row.not_before,
    submitted_at: row.submitted_at, confirmed_at: row.confirmed_at, metadata,
    ...(internal ? { approval_token } : {}) }
}

/** Native persisted action lifecycle; this service never sends a network request. */
export class NativeOutbox {
  constructor({ store, now = Date.now } = {}) {
    if (!(store instanceof NativeStore) || typeof now !== 'function') throw new Error('动作服务需显式使用原生存储')
    this.store = store; this.now = now
  }
  _now() { const value = this.now(); if (!Number.isSafeInteger(value) || value < 0) throw new Error('动作时钟无效'); return value }
  get(id, { internal = false } = {}) { return project(this.store.db.prepare(SELECT + ' WHERE id=?').get(id),internal,workflowApprovals.get(this.store)) }
  _workflowApprovals(){return workflowApprovals.get(this.store)?.()}
  workflowApprovalsAvailable(){
    try{return !!this._workflowApprovals()}catch{return false}
  }
  _storeWorkflowApproval(action_id,platform,request_digest,authorization){
    const approvals=this._workflowApprovals()
    if(!approvals)throw new Error('受控动作的审批存储未启用')
    return approvals.storeChannelApproval({action_id,platform,request_digest},authorization)
  }
  getByIdempotencyKey(platform,key){return this.get(idOf(platform+'\0'+key))}
  list({ platform, status, limit = 100 } = {}) {
    if (!Number.isSafeInteger(limit) || limit < 1 || limit > 1000) throw new Error('动作数量无效')
    const conditions = [], args = []
    if (platform !== undefined) { conditions.push('platform=?'); args.push(platform) }
    if (status !== undefined) { conditions.push('('+NATIVE_OUTBOX_STATUS_SQL+')=?'); args.push(status) }
    return this.store.db.prepare(SELECT + (conditions.length ? ' WHERE ' + conditions.join(' AND ') : '') + ' ORDER BY created_at,id LIMIT ?').all(...args, limit).map(row => project(row))
  }
  _event(action, transition, { text = '', metadata = {}, at = this._now() } = {}) {
    const key = action.id + ':' + transition
    const eventName = 'action.' + transition.split(':')[0]
    const status = ['leased','submitting'].includes(action.status) ? 'pending' : action.status
    const {conversation_id:conversation,visibility}=actionVisibility(action)
    const publishedText=action.kind==='tieba.post'&&action.target.video_asset_id?action.target.title:action.body
    this.store.appendJournalEvent({ id: 'journal:' + digest(key), event_key: key,
      event_type: action.status === 'confirmed' ? 'experience' : 'log',
      platform: action.platform, conversation_id: conversation, visibility, direction: 'out', status,
      text: action.status === 'confirmed' && !text ? publishedText : text, source_at: at,
      source_type: 'native_action_service', recorded_at: at, metadata: { action_id: action.id, kind: action.kind,
        event_name: eventName, action_status: action.status, request_digest: action.request_digest, ...metadata } })
  }
  prepare(input, { validateNew } = {}) {
    fields(input, ['platform','kind','target','body','idempotency_key','approval','source_evidence_id','not_before'])
    if (!['qq','tieba','bilibili'].includes(input.platform) || typeof input.kind !== 'string' || !/^[a-z][a-z0-9_.:-]{0,99}$/.test(input.kind)) throw new Error('动作平台或类型无效')
    if (typeof input.body !== 'string' || input.body.length > 200000 || Buffer.from(input.body, 'utf8').toString('utf8') !== input.body
      || !['required','authorized'].includes(input.approval || 'required')) throw new Error('动作正文或授权类型无效')
    const target = targetOf(input.target), body = input.body, requestDigest = digest(encode({ platform: input.platform, kind: input.kind, target, body }))
    actionVisibility({platform:input.platform,kind:input.kind,target,status:'draft'})
    const key = input.idempotency_key ?? randomUUID()
    if (typeof key !== 'string' || !key || key.length > 512 || /[\0\r\n]/.test(key)) throw new Error('动作去重标识无效')
    if (input.not_before !== undefined && (!Number.isSafeInteger(input.not_before) || input.not_before < 0)) throw new Error('动作执行时间无效')
    return this.store.transaction(() => {
      const id = idOf(input.platform + '\0' + key), previous = this.get(id, { internal: true })
      if (previous) {
        if (previous.request_digest !== requestDigest) throw new Error('相同动作标识对应不同正文或目标，原记录保留')
        return { action: this.get(id), duplicate: true }
      }
      if (validateNew) validateNew()
      const at = this._now(), authorized = input.approval === 'authorized'
      const metadata={schema_version:1,attempts:0,network_started:false}
      const shareParent=input.platform==='qq'&&target.share_intent_id?this.get(target.share_intent_id):null
      const controlled=input.platform==='qq'&&(Object.hasOwn(target,'channel_workflow')||
        shareParent?.kind==='bilibili.share'&&shareParent.metadata.workflow_channel_action===true)
      if(controlled)metadata.workflow_channel_action=true
      const authorization=authorized?(controlled?this._storeWorkflowApproval(id,input.platform,requestDigest,randomUUID()):randomUUID()):''
      const status=storedNativeOutboxStatus(authorized?'queued':'draft',metadata)
      this.store.db.prepare(`INSERT INTO actions(id,platform,kind,target_json,body,body_digest,request_digest,approval_token,status,
        source_evidence_id,created_at,updated_at,not_before,metadata_json) VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?,?)`)
        .run(id,input.platform,input.kind,encode(target),body,digest(Buffer.from(body,'utf8')),requestDigest,controlled?'':authorization,
          status,input.source_evidence_id??null,at,at,input.not_before??at,encode(metadata))
      const action = this.get(id)
      this._event(action, 'prepared', { text: body, metadata: { target, approval_required: !authorized } })
      return { action, duplicate: false, ...(authorized ? { authorization } : {}) }
    })
  }
  protectWorkflowDraft(id,{expected_digest}={}){
    return this.store.transaction(()=>{
      const old=this.get(id,{internal:true})
      if(!old||old.request_digest!==expected_digest||old.status!=='draft'||old.approval_token||old.metadata.network_started!==false)
        throw new Error('只能对尚未批准发送的原工作流草稿设置保护')
      const metadata={...old.metadata,workflow_channel_action:true}
      const status=storedNativeOutboxStatus('draft',metadata)
      this.store.db.prepare("UPDATE actions SET status=?,approval_token='',metadata_json=? WHERE id=?").run(status,encode(metadata),id)
      return this.get(id)
    })
  }
  approve(id, { expected_digest } = {}) {
    return this.store.transaction(() => {
      const old = this.get(id, { internal: true })
      if (!old || old.request_digest !== expected_digest) throw new Error('草稿不存在或内容与批准时不一致')
      if (old.status === 'queued') return { action: this.get(id), authorization: old.approval_token, duplicate: true }
      if (old.status !== 'draft') throw new Error('当前动作不能重新批准或重复发送')
      const at = this._now()
      const metadata={...old.metadata},controlled=metadata.workflow_channel_action===true
      const token=controlled?this._storeWorkflowApproval(id,old.platform,old.request_digest,randomUUID()):randomUUID()
      const status=storedNativeOutboxStatus('queued',metadata)
      this.store.db.prepare('UPDATE actions SET status=?,approval_token=?,updated_at=?,metadata_json=? WHERE id=?')
        .run(status,controlled?'':token,at,encode(metadata),id)
      const action = this.get(id); this._event(action, 'approved', { at })
      return { action, authorization: token, duplicate: false }
    })
  }
  lease(id, { authorization, expected_digest, lease_ms = 120000 } = {}) {
    if (!Number.isSafeInteger(lease_ms) || lease_ms < 1) throw new Error('动作租约无效')
    return this.store.transaction(() => {
      const old = this.get(id, { internal: true }), at = this._now()
      if (!old || old.approval_token !== authorization || !authorization || old.request_digest !== expected_digest) throw new Error('动作授权、目标或正文不一致')
      if (old.status === 'confirmed') return { allowed: false, status: 'confirmed', action: this.get(id), duplicate: true }
      if (old.status !== 'queued' || old.not_before > at) return { allowed: false, status: old.status, action: this.get(id) }
      const token = randomUUID(), metadata = { ...old.metadata, attempts: old.metadata.attempts + 1, lease_token: token, lease_until: at + lease_ms, network_started: false,...nativeProcessLeaseOwner(this.store) }
      const status=storedNativeOutboxStatus('leased',metadata)
      this.store.db.prepare('UPDATE actions SET status=?,updated_at=?,metadata_json=? WHERE id=?').run(status,at,encode(metadata),id)
      const action = this.get(id); this._event(action, 'leased:' + token, { at })
      return { allowed: true, lease_token: token, action }
    })
  }
  markNetworkStarted(id, leaseToken) {
    return this.store.transaction(() => {
      const old = this._lease(id, leaseToken)
      if (old.status !== 'leased') throw new Error('该租约不能再次开始网络提交')
      const at = this._now(), metadata = { ...old.metadata, network_started: true, attempted_at: at }
      this.store.db.prepare("UPDATE actions SET status='submitting',updated_at=?,metadata_json=? WHERE id=?").run(at,encode(metadata),id)
      this._event(this.get(id), 'network_started:' + leaseToken, { at })
      return this.get(id)
    })
  }
  _lease(id, token) {
    const old = this.get(id, { internal: true })
    if (!old || !token || old.metadata.lease_token !== token || !['leased','submitting'].includes(old.status)) throw new Error('动作租约已结束或不属于当前执行者')
    return old
  }
  finish(id, { lease_token, outcome, proof, detail = '' } = {}) {
    if (!['confirmed','unknown','blocked','not_started'].includes(outcome) || typeof detail !== 'string' || detail.length > 4000) throw new Error('动作结果无效')
    return this.store.transaction(() => {
      const old = this._lease(id, lease_token), at = this._now()
      if (outcome === 'not_started' && old.metadata.network_started) throw new Error('网络提交已开始，不能声明未开始并自动重发')
      if (outcome === 'confirmed') {
        if(old.platform==='qq'&&['qq.mute','qq.unmute'].includes(old.kind))validateModerationStateProof(old,proof,{now:at})
        else if(old.platform==='tieba'&&old.kind==='tieba.sign')validateTiebaSignStateProof(old,proof,{now:at})
        else if (!isPlainObject(proof) || proof.accepted !== true || typeof proof.server_id !== 'string'
          || !proof.server_id.trim() || /^(?:0|-1|null|undefined)$/i.test(proof.server_id) || proof.source !== 'server_receipt'
          || proof.rejected === true || proof.code !== undefined && proof.code !== 0) throw new Error('确认动作必须有实际服务器回执及非零字符串标识')
      }
      const receipt = proof === undefined ? {} : validateJson(proof, { object: true, maxBytes: 65536 })
      const rejected = outcome === 'blocked' && proof?.rejected === true && proof?.source === 'server_receipt'
      const status = outcome === 'not_started' ? 'queued'
        : outcome === 'blocked' && old.metadata.network_started && !rejected ? 'unknown' : outcome
      const metadata = { ...old.metadata, last_detail: detail, lease_token: '', lease_until: 0,
        confirmed_rejection: rejected }
      this.store.db.prepare('UPDATE actions SET status=?,receipt_json=?,metadata_json=?,updated_at=?,submitted_at=?,confirmed_at=? WHERE id=?')
        .run(storedNativeOutboxStatus(status,metadata),encode(receipt),encode(metadata),at,outcome === 'confirmed' ? at : old.submitted_at,outcome === 'confirmed' ? at : old.confirmed_at,id)
      const action = this.get(id)
      this._event(action, outcome + ':' + lease_token, { text: detail, metadata: { server_id: receipt.server_id || '', network_started: old.metadata.network_started }, at })
      return action
    })
  }
  defer(id,{expected_digest,not_before,detail}={}){
    if(!Number.isSafeInteger(not_before)||not_before<0)throw new Error('动作执行时间无效')
    return this.store.transaction(()=>{
      const old=this.get(id,{internal:true})
      if(!old||old.status!=='queued'||old.request_digest!==expected_digest)return false
      const metadata={...old.metadata,...(detail===undefined?{}:{last_detail:detail})}
      this.store.db.prepare('UPDATE actions SET not_before=?,metadata_json=? WHERE id=?').run(not_before,encode(metadata),id)
      return true
    })
  }
  /** Owner-only confirmation of one unknown public draft after the provider's
   * exact server readback. This never acquires a send lease or replays a write. */
  reconcilePublication(id,{expected_digest,proof,detail='已由官方严格回读核验原发表；未重发'}={},trusted_context={}){
    if(trusted_context.owner_authorized!==true)throw new Error('只有主人可核验未确认发表')
    if(typeof detail!=='string'||detail.length>4000)throw new Error('核验结果说明无效')
    this.store._write()
    return this.store.transaction(()=>{
      const old=this.get(id,{internal:true}),at=this._now()
      if(!old||old.platform!=='tieba'||old.status!=='unknown'||old.request_digest!==expected_digest||old.metadata.network_started!==true||old.metadata.confirmed_rejection===true)throw new Error('核验仅能确认摘要一致、网络已开始且结果未明的原发表')
      if(old.kind==='tieba.post'&&old.target.video_asset_id)return this._reconcileVideoPublication(old,proof,detail,at)
      if(old.kind!=='tieba.reply')throw new Error('核验仅适用于原贴吧回复或视频主题')
      const readback=proof?.readback
      if(!isPlainObject(proof)||proof.source!=='server_receipt'||proof.accepted!==true||proof.rejected===true||proof.code!==undefined&&proof.code!==0||typeof proof.server_id!=='string'||!/^\d+$/.test(proof.server_id)||BigInt(proof.server_id)===0n||proof.confirmation_source!=='exact_server_readback'||proof.reconciled!==true||proof.no_publication!==true||!isPlainObject(readback)||readback.post_id!==proof.server_id||readback.thread_id!==old.target.thread_id||readback.body_sha256!==old.body_digest||readback.request_digest!==old.request_digest||readback.attempted_at!==old.metadata.attempted_at||readback.parent_post_id!==(old.target.post_id||undefined)||readback.parent_sub_reply_id!==(old.target.sub_reply_id||undefined)||!isDeepStrictEqual(readback.emotes,old.target.emotes??[])||!Array.isArray(readback.asset_hashes)||readback.asset_hashes.length!==(old.target.asset_ids??[]).length||readback.asset_hashes.some((row,i)=>row.asset_id!==old.target.asset_ids[i]||!/^([a-f0-9]{64})$/.test(row.sha256)))throw new Error('核验必须携带与原稿、媒体及目标一致的完整官方回读证明')
      if(old.target.mention&&readback.mention_uid!==old.target.mention.uid)throw new Error('核验缺少与原稿一致的真实艾特')
      if(this.store.db.prepare("SELECT id FROM actions WHERE id<>? AND platform='tieba' AND status='confirmed' AND json_extract(receipt_json,'$.server_id')=? LIMIT 1").get(id,proof.server_id))throw new Error('该楼层已有其他已确认动作，不能重复认领')
      const platformId=this.store.getDocument('settings')?.value.platform_document_ids?.tieba??'tieba',entity_id=this.store.getDocument(platformId)?.value.account_entity_id,binding=entity_id?this.store.listPlatformIdentities({namespace:'tieba',entity_id,role:'account'}):[]
      if(binding.length!==1||readback.author_uid!==binding[0].platform_uid||!Number.isSafeInteger(readback.source_at)||readback.source_at<old.metadata.attempted_at-5000||readback.source_at>old.metadata.attempted_at+180000||readback.source_at>old.updated_at+60000||proof.server_id===old.target.post_id||proof.server_id===old.target.sub_reply_id||old.target.reply_uid&&proof.reply_uid!==old.target.reply_uid||readback.asset_hashes.some(row=>this.store.db.prepare('SELECT sha256 FROM assets WHERE id=?').get(row.asset_id)?.sha256!==row.sha256))throw new Error('核验回读的账号、时间或原素材摘要不符')
      return this._savePublicationReconciliation(old,proof,detail,at)
    })
  }
  _reconcileVideoPublication(old,proof,detail,at){
    const id=value=>typeof value==='string'&&/^[1-9]\d{0,39}$/.test(value)
    const readback=proof?.readback,asset=old.target.video_asset_id,submit=old.metadata.video_submission_started_at
    const expectedFollowup=!!(old.body.trim()||old.target.mention)
    if(!isPlainObject(proof)||proof.source!=='server_receipt'||proof.accepted!==true||proof.rejected===true||proof.code!==undefined&&proof.code!==0||
      proof.confirmation_source!=='exact_server_readback'||proof.reconciled!==true||proof.no_publication!==true||
      proof.transport!==(old.metadata.video_transport??'official_video_editor')||!['official_video_editor','official_video_app_api'].includes(proof.transport)||
      !id(proof.server_id)||!id(proof.thread_id)||proof.followup_required!==expectedFollowup||!isPlainObject(readback)||
      readback.post_id!==proof.server_id||readback.thread_id!==proof.thread_id||readback.floor!==1||readback.video_present!==true||
      readback.title!==old.target.title||readback.bar!==old.target.bar?.trim()||!id(readback.forum_id)||
      readback.forum_id!==old.metadata.video_forum_id||readback.request_digest!==old.request_digest||readback.attempted_at!==old.metadata.attempted_at||
      readback.video_submitted_at!==submit||!/^[a-f0-9]{64}$/.test(readback.response_sha256??'')||
      !/^asset:[a-f0-9]{64}$/.test(asset)||readback.video_asset_sha256!==asset.slice(6))
      throw new Error('需核对与原稿、视频摘要及目标一致的官网视频主题')
    const platformId=this.store.getDocument('settings')?.value.platform_document_ids?.tieba??'tieba'
    const account=this.store.getDocument(platformId)?.value.account_entity_id
    const binding=account?this.store.listPlatformIdentities({namespace:'tieba',entity_id:account,role:'account'}):[]
    const saved=this.store.db.prepare('SELECT sha256,media_type FROM assets WHERE id=?').get(asset)
    const before=old.metadata.video_before_thread_ids
    if(binding.length!==1||proof.account_uid!==binding[0].platform_uid||proof.account_uid!==old.metadata.video_account_uid||readback.author_uid!==proof.account_uid||
      !Number.isSafeInteger(submit)||submit<old.metadata.attempted_at||submit>old.updated_at||
      !Number.isSafeInteger(readback.source_at)||readback.source_at<Math.floor(submit/1000)*1000||
      readback.source_at>Math.min(at+5000,submit+3600000)||!Array.isArray(before)||before.some(value=>!id(value))||before.includes(proof.thread_id)||
      old.receipt.thread_id!==undefined&&old.receipt.thread_id!==proof.thread_id||
      saved?.media_type!=='video/mp4'||saved.sha256!==readback.video_asset_sha256)
      throw new Error('视频核验回读的账号、提交时间或原素材不符')
    if(this.store.db.prepare(`SELECT 1 FROM actions WHERE id<>? AND platform='tieba' AND status='confirmed' AND
      (json_extract(receipt_json,'$.server_id')=? OR kind='tieba.post' AND json_extract(receipt_json,'$.thread_id')=?) LIMIT 1`).get(old.id,proof.server_id,proof.thread_id))
      throw new Error('该视频主题已有其他已确认动作，不能重复认领')
    return this._savePublicationReconciliation(old,proof,detail,at)
  }
  _savePublicationReconciliation(old,proof,detail,at){
    const receipt=validateJson(proof,{object:true,maxBytes:65536})
    const metadata={...old.metadata,last_detail:detail,lease_token:'',lease_until:0,reconciled_at:at,confirmed_rejection:false}
    const updated=this.store.db.prepare("UPDATE actions SET status='confirmed',receipt_json=?,metadata_json=?,updated_at=?,confirmed_at=? WHERE id=? AND status='unknown' AND request_digest=?")
      .run(encode(receipt),encode(metadata),at,at,old.id,old.request_digest)
    if(updated.changes!==1)throw new Error('核验期间原动作已变化，未覆盖')
    const action=this.get(old.id)
    this._event(action,'reconciled:'+proof.server_id,{text:detail,metadata:{server_id:proof.server_id,network_replayed:false},at})
    return action
  }
  expire({platform}={}) {
    if(platform!==undefined&&!['qq','tieba','bilibili'].includes(platform))throw new Error('动作平台无效')
    return this.store.transaction(() => {
      const at = this._now(), rows = this.store.db.prepare(SELECT + " WHERE status IN ('leased','submitting') AND (? IS NULL OR platform=?)").all(platform??null,platform??null)
      const expired = []
      for (const raw of rows) {
        const row = project(raw, true)
        if (row.metadata.lease_until > at) continue
        expired.push(this.finish(row.id, { lease_token: row.metadata.lease_token, outcome: 'unknown', detail: '执行完成未确认，保留原稿与回执，不自动重发' }))
      }
      return expired
    })
  }
  cancel(id, { expected_digest, reason = '' } = {}) {
    if (typeof reason !== 'string' || reason.length > 1000) throw new Error('取消说明无效')
    return this.store.transaction(() => {
      const old = this.get(id)
      if (!old || old.request_digest !== expected_digest) throw new Error('动作不存在或内容已变化')
      if (!['draft','queued','blocked'].includes(old.status)) throw new Error('执行中、结果未知或已确认的动作不能按未发送草稿删除')
      this.store.db.prepare("UPDATE actions SET status='cancelled',updated_at=? WHERE id=?").run(this._now(),id)
      const action = this.get(id); this._event(action, 'cancelled', { text: reason })
      return action
    })
  }
  retireAbsentTiebaReply(id, {expected_digest, proof, owner_authorized=false}={}) {
    if(owner_authorized!==true)throw new Error('只有主人明确要求补回时，才能结清确认未出现在原帖的未确认记录')
    return this.store.transaction(()=>{
      const old=this.get(id,{internal:true}),at=this._now()
      if(!old||old.request_digest!==expected_digest||old.platform!=='tieba'||old.kind!=='tieba.reply'||old.status!=='unknown'||
        old.metadata.network_started!==true||old.receipt.accepted===true||old.target.post_id||old.target.sub_reply_id||old.target.mention||
        old.target.asset_ids?.length||old.target.emotes?.length||!Number.isSafeInteger(old.metadata.attempted_at))
        throw new Error('只能结清已尝试且仍未确认的纯文字帖子回复')
      const platformId=this.store.getDocument('settings')?.value.platform_document_ids?.tieba??'tieba'
      const account=this.store.getDocument(platformId)?.value.account_entity_id
      const binding=account?this.store.listPlatformIdentities({namespace:'tieba',entity_id:account,role:'account'}):[]
      if(!isPlainObject(proof)||proof.source!=='authenticated_complete_thread_absence'||proof.thread_id!==old.target.thread_id||
        proof.request_digest!==old.request_digest||proof.body_sha256!==old.body_digest||proof.attempted_at!==old.metadata.attempted_at||
        binding.length!==1||proof.account_uid!==binding[0].platform_uid||proof.match_count!==0||!Number.isSafeInteger(proof.checked_at)||
        proof.checked_at<old.updated_at+600000||proof.checked_at>at||proof.checked_at<at-180000||
        !Array.isArray(proof.pages)||!proof.pages.length||proof.pages.length>30||
        proof.pages.some((row,index)=>row?.number!==index+1||!/^[a-f0-9]{64}$/.test(row.response_sha256??'')))
        throw new Error('缺少近期完整原帖回读、原稿摘要或已绑定账号的核验')
      const metadata={...old.metadata,absence_check:proof,lease_token:'',lease_until:0,
        last_detail:'用绑定账号逐页复查未找到原回复。保留原回执，结清原动作，供主人明确授权后另行补回。'}
      this.store.db.prepare("UPDATE actions SET status='cancelled',updated_at=?,metadata_json=? WHERE id=?")
        .run(at,encode(metadata),id)
      const action=this.get(id)
      this._event(action,'retired_after_authenticated_absence',{text:metadata.last_detail})
      return action
    })
  }
}
