import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import { mkdtempSync, realpathSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { canPublishAsset } from '../native/asset-policy.mjs'
import { createNativeCore } from '../native/core.mjs'
import { initNativeDefaults, NATIVE_WORKSPACE_IDS } from '../native/defaults.mjs'
import { NativeStore } from '../native/store.mjs'
import { createNativeCoreSdkFixture } from './fixtures/native-core-sdk.mjs'

// Two synthetic 1×1 grayscale JPEGs, one admitted to the host and one chosen verbatim.
const jpegHeader = '/9j/4AAQSkZJRgABAQAAAQABAAD/2wBDAAgGBgcGBQgHBwcJCQgKDBQNDAsLDBkSEw8UHRofHh0aHBwgJC4nICIsIxwcKDcpLDAxNDQ0Hyc5PTgyPC4zNDL/wAALCAABAAEBAREA/'
const attachmentBytes = Buffer.from(jpegHeader + '8QAFAABAAAAAAAAAAAAAAAAAAAABP/EABQQAQAAAAAAAAAAAAAAAAAAAAD/2gAIAQEAAD8AO//Z', 'base64')
const originalBytes = Buffer.from(jpegHeader + '8QAFAABAAAAAAAAAAAAAAAAAAAAB//EABQQAQAAAAAAAAAAAAAAAAAAAAD/2gAIAQEAAD8AcH//2Q==', 'base64')
const hash = bytes => createHash('sha256').update(bytes).digest('hex')
const attachedAsset = `asset:${hash(attachmentBytes)}`
const originalAsset = `asset:${hash(originalBytes)}`
const attachment = {attachmentId:`sha256:${hash(attachmentBytes)}`, mediaType:'image/jpeg',
  bytes:attachmentBytes.length, width:1, height:1, name:'宿主附件.jpg'}
const image = {type:'image', attachment}
const text = value => ({type:'text', text:value})

const bar = '合成贴吧', threadId = '123', account = '900', applicant = '789', childAuthor = '790'
const parentId = '456', childId = '457'
const command = `贴吧回图 https://tieba.baidu.com/p/${threadId}?pid=${parentId}`
const tool = 'companion_tieba_reply_image'
const root = mkdtempSync(path.join(realpathSync(tmpdir()), 'native-tieba-owner-reply-image-'))
const originalFile = path.join(root, '主人选中的 原稿.jpg')
const previousFetch = globalThis.fetch
let clock = Date.parse('2026-12-08T06:00:00Z'), networkCalls = 0, attachmentReads = 0, platformReads = 0
let core, fixture, store, checkTurn
const publications = []
const now = () => clock
const denyNetwork = async () => {
  networkCalls++
  throw new Error('The owner-image fixture must never use real HTTP')
}

function configureTieba(update) {
  const document = store.getDocument('tieba')
  store.putDocument({id:document.id, type:document.type, expected_revision:document.revision, value:update(document.value)})
}

function replyCount() {
  return store.db.prepare("SELECT count(*) AS count FROM actions WHERE platform='tieba' AND kind='tieba.reply'").get().count
}

function assetExists(id) {
  return !!store.db.prepare('SELECT 1 FROM assets WHERE id=?').get(id)
}

async function deliverTurn(agent, content, check, source = {kind:'user'}) {
  clock += 120_000
  checkTurn = check
  try {
    agent.followup(fixture.sdk.createUserMessage({content, source}))
    await fixture.idle()
    if (agent.error) throw agent.error
  } finally {
    checkTurn = undefined
  }
}

try {
  globalThis.fetch = denyNetwork
  store = new NativeStore({file:path.join(root, 'native', 'companion.sqlite'), create:true, now})
  initNativeDefaults(store, {now:clock, owner:{id:'fixture-owner', display_name:'合成主人', identities:[]}})
  const activity = store.getDocument('activity')
  store.putDocument({id:activity.id,type:activity.type,expected_revision:activity.revision,
    value:{...activity.value,enabled:true,idle:{...activity.value.idle,enabled:false}}})
  configureTieba(value => ({...value, enabled:true, tieba:{...value.tieba, bars:[bar],
    permissions:{...value.tieba.permissions, reply:true, sub_reply:true, images:true}}}))
  store.upsertPlatformIdentity({namespace:'tieba', platform_uid:account,
    entity_id:store.getDocument('tieba').value.account_entity_id, role:'account', display_name:'合成贴吧账号'})
  writeFileSync(originalFile, originalBytes)

  fixture = createNativeCoreSdkFixture({now, script:async context => {
    assert.ok(checkTurn, 'the synthetic model should only respond to a controlled local turn')
    await checkTurn(context)
    return {text:'合成验证完成。'}
  }})
  fixture.ctx.attachments.readImage = async (ref, signal) => {
    attachmentReads++
    assert.ok(signal instanceof AbortSignal)
    return {ref, data:Buffer.from(attachmentBytes)}
  }
  core = createNativeCore(fixture.ctx, {store, sdk:fixture.sdk, now, schedule:false, audit_only:false,
    runtime_root:path.join(root, 'runtime'), fetcher:denyNetwork})
  await core.start()

  const {tieba, assets, social, session_controller:controller} = core.services
  const fixtureCredential = Object.freeze({kind:'synthetic'})
  tieba._credential = async includeSecrets => {
    assert.equal(includeSecrets, false)
    return fixtureCredential
  }
  tieba._postPage = async (tid, page, credential, pid) => {
    platformReads++
    assert.equal(tid, threadId)
    assert.equal(page, 0)
    assert.equal(credential, fixtureCredential)
    assert.ok([parentId, '999'].includes(pid))
    return {thread_id:threadId, forum_name:bar, forum_id:'321',
      posts:[{post_id:parentId, floor:16, author_uid:applicant}]}
  }
  tieba._resolveSubTarget = async (tid, pid, sid, fid, credential) => {
    assert.deepEqual([tid,pid,sid,fid,credential], [threadId,parentId,childId,'321',fixtureCredential])
    return {author:{uid:childAuthor}}
  }
  tieba.submit = async (action, {mark_network_started}) => {
    const scopedImage = assets.read(action.target.asset_ids[0])
    assert.equal(canPublishAsset(scopedImage,{platform:'tieba',...action.target}), true)
    assert.deepEqual(scopedImage.bytes, action.target.sub_reply_id ? originalBytes : attachmentBytes)
    await mark_network_started()
    publications.push(action)
    return {outcome:'confirmed', proof:{source:'server_receipt', accepted:true,
      server_id:String(1000+publications.length)}}
  }
  const sessionId = 'tieba-owner-fixture'
  await controller.create({session_id:sessionId, workspace_id:NATIVE_WORKSPACE_IDS.tieba, platform:'tieba', purpose:'user'})
  const agent = controller.get(sessionId)
  let attachedReply, originalReply
  const assertRejectedTurn = (content, reason, source) => deliverTurn(agent, content, async ({execute}) => {
    const before = replyCount()
    await assert.rejects(execute(tool, {body:'本条不得进入发件箱。'}), reason)
    assert.equal(replyCount(), before)
  }, source)

  assert.equal(assetExists(attachedAsset), false, 'the admitted host attachment is not a native asset yet')
  await assertRejectedTurn([text(command), {...image, attachment:{...attachment, attachmentId:'sha256:'+'a'.repeat(64)}}], /字节校验/)
  assert.equal(assetExists('asset:'+'a'.repeat(64)), false)
  await assertRejectedTurn([text(command.replace('pid=456','pid=999')), image], /未核实贴吧原楼/)
  await assertRejectedTurn([text(`${command}#999`), image], /当前消息/)
  await assertRejectedTurn([text(`${command}\n这次先别发图`), image], /当前消息/)
  assert.equal(assetExists(attachedAsset), false, 'an unresolved floor cannot grant an asset')
  await assertRejectedTurn([text(command), image], /主人|权限|不允许/, {kind:'plugin:companion-tieba'})

  await deliverTurn(agent, [text(`${command}#${parentId}`), image], async ({agent:active, execute}) => {
    assert.equal(core.ownerTiebaToolsAvailable(active), true)
    const before = replyCount()
    await assert.rejects(execute('companion_action', {kind:'tieba.reply', mode:'dry', body:'不能把宿主附件编号当作素材。',
      target:{bar,thread_id:threadId,post_id:parentId,reply_uid:applicant,asset_ids:[attachedAsset]}}), /先登记为欧鲸鲸素材/)
    await assert.rejects(execute(tool, {body:'不用模型自填收件人。', asset_ref:attachedAsset}), /字段|参数/)
    await assert.rejects(execute(tool, {body:'不用模型自填楼层。', post_id:'999'}), /字段|参数/)
    assert.equal(replyCount(), before)
    attachedReply = await execute(tool, {body:'这是你要的头像。'})
    assert.equal(attachedReply.status, 'queued')
    assert.equal(attachedReply.published, false)
    assert.deepEqual(attachedReply.action.target, {bar,thread_id:threadId,post_id:parentId,reply_uid:applicant,asset_ids:[attachedAsset]})
    const saved = assets.read(attachedAsset)
    assert.equal(saved.manifest.visibility, 'owner')
    assert.equal(saved.media_type, 'image/jpeg')
    assert.deepEqual(saved.bytes, attachmentBytes)
    const scope = {platform:'tieba',...attachedReply.action.target}
    assert.equal(canPublishAsset(saved, scope), true)
    for (const wrong of [{post_id:'999'}, {reply_uid:childAuthor}, {sub_reply_id:childId}, {platform:'qq'}]) {
      assert.equal(canPublishAsset(saved, {...scope,...wrong}), false)
    }
    const repeated = await execute(tool, {body:'重新组织一句也只能取回同一条。'})
    assert.equal(repeated.duplicate, true)
    assert.equal(repeated.action.id, attachedReply.action.id)
    assert.equal(repeated.action.body, attachedReply.action.body)
    assert.equal(replyCount(), before+1)
  })
  const repliesBeforeEndedTurn = replyCount()
  await assert.rejects(fixture.execute(agent,tool,{body:'主人回合已结束，不能沿用旧授权。'}), /当前消息|主人/)
  assert.equal(replyCount(), repliesBeforeEndedTurn)
  const firstResult = await core.services.activity.tick({platform:'tieba', execution:'publication', idle:false})
  assert.equal(firstResult.status, 'completed', JSON.stringify(firstResult))
  assert.equal(social.outbox.get(attachedReply.action.id).receipt.server_id,'1001')
  assert.equal(publications.length,1)

  await assertRejectedTurn([text(command)], /当前消息只附一张图/)
  await assertRejectedTurn([text('请沿用之前的回图和附件。')], /当前消息/)
  await assertRejectedTurn([text(`${command}\n本地原图：${originalFile}`), image], /当前消息只附一张图/)
  await deliverTurn(agent, [text(command), image], async ({execute}) => {
    const before = replyCount()
    const alreadySent = await execute(tool, {body:'新一轮重新措辞也不重复投递。'})
    assert.equal(alreadySent.status, 'confirmed')
    assert.equal(alreadySent.duplicate, true)
    assert.equal(alreadySent.action.id, attachedReply.action.id)
    assert.equal(alreadySent.action.receipt.server_id, '1001')
    assert.equal(replyCount(), before)
  })

  const readsBeforeFile = attachmentReads
  await deliverTurn(agent, [text(`${command}&cid=${childId}\n本地原图：${originalFile}`)], async ({execute}) => {
    const before = replyCount()
    assert.equal(assetExists(originalAsset), false)
    originalReply = await execute(tool, {body:'原稿发到你这条楼中楼。'})
    assert.equal(originalReply.status, 'queued')
    assert.deepEqual(originalReply.action.target, {bar,thread_id:threadId,post_id:parentId,
      sub_reply_id:childId,reply_uid:childAuthor,asset_ids:[originalAsset]})
    const exactAsset = assets.read(originalAsset)
    assert.deepEqual(exactAsset.bytes, originalBytes)
    assert.equal(exactAsset.media_type,'image/jpeg')
    assert.ok(!JSON.stringify(exactAsset.manifest).includes(originalFile))
    assert.equal(canPublishAsset(exactAsset,{platform:'tieba',...attachedReply.action.target}), false)
    assert.equal(replyCount(), before+1)
  })
  assert.equal(attachmentReads,readsBeforeFile,'explicit disk import reads the exact file, not a stale host attachment')
  const fileResult = await core.services.activity.tick({platform:'tieba', execution:'publication', idle:false})
  assert.equal(fileResult.status, 'completed', JSON.stringify(fileResult))
  assert.equal(social.outbox.get(originalReply.action.id).receipt.server_id,'1002')
  assert.equal(publications.length,2)

  const readsBeforePause = platformReads
  configureTieba(value => ({...value,tieba:{...value.tieba,permissions:{...value.tieba.permissions,images:false}}}))
  await assertRejectedTurn([text(command), image], /未允许贴吧楼中楼配图/)
  assert.equal(platformReads, readsBeforePause, 'an image-disabled configuration stops before the destination lookup')
  assert.equal(networkCalls,0)
  console.log('PASS Tieba owner image reply: SDK attachment SHA, exact JPG import, scoped floor and author, stale/foreign/forged refusal, repeat-safe queue and synthetic receipts; zero real network writes')
} finally {
  await core?.close()
  fixture?.dispose()
  store?.close()
  globalThis.fetch = previousFetch
  rmSync(root, {recursive:true, force:true})
}
