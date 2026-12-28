import { isDeepStrictEqual } from 'node:util'
import { NativeStore } from './store.mjs'
import { isPlainObject, stringifyJson } from './contracts.mjs'

const PLATFORMS = new Set(['main', 'qq', 'tieba', 'bilibili'])
const CONTENT = ['follow_main', 'main_profile_id', 'name', 'self_ref', 'owner_address', 'body_md', 'traits', 'voice']
const editable = new Set([...CONTENT, 'expected_revision', 'reason'])
const copy = value => JSON.parse(stringifyJson(value))
const pick = row => Object.fromEntries(CONTENT.map(key => [key, key === 'main_profile_id' ? row[key] ?? null : row[key]]))

function platformName(value) {
  if (!PLATFORMS.has(value)) throw new Error('请选择主稿、QQ、贴吧或B站人设')
  return value
}

function owner(context) {
  if (context?.owner_authorized !== true) throw new Error('人设修改需要主人授权的设置会话')
}

function fields(value, allowed) {
  if (!isPlainObject(value) || Object.keys(value).some(key => !allowed.has(key))) throw new Error('人设修改包含不支持的字段')
}

function revision(value) {
  if (!Number.isSafeInteger(value) || value < 0) throw new Error('请提供人设的expected_revision')
}

function reasonText(value) {
  if (typeof value !== 'string' || !value.trim() || value.length > 4000 || value.includes('\0') || !value.isWellFormed()) throw new Error('请填写有效的人设修改原因')
  return value
}

/** Each platform has an explicit owner-selected source. No implicit master seed. */
export class NativeProfileService {
  constructor({ store }) {
    if (!(store instanceof NativeStore)) throw new Error('人设服务需要NativeStore')
    this.store = store
  }

  _own(platform) {
    platformName(platform)
    const profile = this.store.listPersonaProfiles().find(row => row.platform === platform)
    if (!profile) throw new Error((platform === 'bilibili' ? 'B站' : platform) + '独立人设尚未配置，请先在设置中补全')
    return profile
  }

  resolve(platform = 'main') {
    // Both reads use one snapshot if another process edits the main profile.
    return this.store.readSnapshot(() => {
      const own = this._own(platform)
      const effective = own.follow_main ? this.store.getPersonaProfile(own.main_profile_id) : own
      if (!effective || own.follow_main && effective.platform !== 'main') throw new Error('跟随的主人设不存在，请检查人设设置')
      const traits = copy(effective.traits)
      delete traits.image_bias
      return { requested_platform: platform, profile_id: own.id, effective_profile_id: effective.id,
        follow_main: own.follow_main, revision: own.revision, effective_revision: effective.revision,
        name: effective.name, self_ref: effective.self_ref, owner_address: effective.owner_address,
        traits, voice: copy(effective.voice), body_md: effective.body_md }
    })
  }

  ownProfile(platform = 'main') { return copy(this._own(platform)) }

  // Temporary directions never become persona revisions, training examples or
  // exportable profile fields. Each render checks the clock even after sleep.
  setTemporaryTone({instruction,until},trustedContext) {
    owner(trustedContext)
    const now=this.store.now()
    if(typeof instruction!=='string'||!instruction.trim()||instruction.length>480||/[\0\r\n]/u.test(instruction)||
      !Number.isSafeInteger(until)||until<=now||until>8640000000000000)throw Error('请提供有效的临时口吻和截止时间')
    this.store.transaction(()=>this.store.db.prepare(`INSERT INTO cache_entries(key,kind,schema_id,schema_version,value_json,created_at,expires_at)
      VALUES('voice:owner-temporary','voice.temporary','voice.temporary',1,?,?,?)
      ON CONFLICT(key) DO UPDATE SET value_json=excluded.value_json,created_at=excluded.created_at,expires_at=excluded.expires_at`)
      .run(JSON.stringify({instruction:instruction.trim()}),now,until))
  }

  temporaryTone() {
    const now=this.store.now()
    const row=this.store.db.prepare("SELECT value_json FROM cache_entries WHERE key='voice:owner-temporary' AND kind='voice.temporary' AND created_at<=? AND expires_at>?").get(now,now)
    if(!row)return ''
    const {instruction}=JSON.parse(row.value_json)
    return typeof instruction==='string'&&instruction.length<=480?instruction:''
  }

  expireTemporaryTone() {
    const now=this.store.now()
    if(this.store.readOnly||this.nextToneCheck>now)return
    this.nextToneCheck=now+30000
    if(this.store.db.prepare("SELECT 1 FROM cache_entries WHERE key='voice:owner-temporary' AND expires_at<=?").get(now))
      this.store.db.prepare("DELETE FROM cache_entries WHERE key='voice:owner-temporary' AND kind='voice.temporary' AND expires_at<=?").run(now)
  }

  render(platform = 'main') {
    const profile = this.resolve(platform)
    const label = { main: '主对话', qq: 'QQ', tieba: '贴吧', bilibili: 'B站' }[platform]
    const identity=[profile.name,profile.self_ref,profile.owner_address].some(value=>value.trim())
    const body=profile.body_md.trim().length>0
    const reference=Object.keys(profile.traits).length>0||Object.values(profile.voice).some(value=>Array.isArray(value)?value.length>0:!!value)
    let accountHint=''
    if(platform==='tieba'){
      const id=this.store.getDocument('settings')?.value.platform_document_ids?.tieba??'tieba',entity=this.store.getDocument(id)?.value.account_entity_id
      const accounts=entity?this.store.listPlatformIdentities({namespace:'tieba',entity_id:entity,role:'account',limit:20}):[]
      if(accounts.length===1&&accounts[0].display_name)accountHint='当前贴吧账号昵称：'+JSON.stringify(accounts[0].display_name)+'；UID '+accounts[0].platform_uid+'。这是你正在使用的同一个账号，角色名与平台昵称不一致不代表另一位用户；不要因为两个名字就虚构另一个账号。昵称不授予权限，也不据此关联其他人的私聊身份。'
    }
    const temporary=this.temporaryTone()
    if(!identity&&!body&&!reference&&!accountHint&&!temporary)return ''
    const lines=[`【当前有效人设：${label}】`]
    if(identity)lines.push(`名字：${profile.name}；自称：${profile.self_ref}；主人称呼：${profile.owner_address}。`)
    if(accountHint)lines.push(accountHint)
    if(body||reference)lines.push('正文具体要求优先于一般风格和参考示例。')
    if(body)lines.push('【主要行为正文】',profile.body_md)
    if(reference)lines.push('【可选表达参考】',stringifyJson({traits:profile.traits,voice:profile.voice}))
    if(temporary)lines.push('【当前临时口吻】仅调整说话方式，优先于原有语气。保留身份、事实、权限和引用原文，不沉淀为长期习惯。',temporary)
    return lines.join('\n')
  }

  save(platform, patch, trustedContext) {
    platformName(platform); owner(trustedContext); fields(patch, editable); revision(patch.expected_revision)
    const reason = reasonText(patch.reason)
    return this.store.transaction(() => {
      const old = this.store.listPersonaProfiles().find(row => row.platform === platform)
      if (patch.expected_revision !== (old?.revision || 0)) throw new Error('人设版本冲突，请刷新后再保存')
      if (!old && CONTENT.filter(key => key !== 'main_profile_id').some(key => !Object.hasOwn(patch, key))) throw new Error('首次保存需要完整的当前平台独立稿')
      const next = { ...(old ? pick(old) : { main_profile_id: null }),
        ...Object.fromEntries(Object.entries(patch).filter(([key]) => CONTENT.includes(key))) }
      // Disabling following retains the unused draft and explicit target for a
      // later user toggle. It never copies the effective main profile over it.
      if (old && isDeepStrictEqual(pick(old), next)) return { changed: false, profile: copy(old), version: null }
      const profile = this.store.putPersonaProfile({ id: old?.id || 'persona-' + platform,
        platform, ...next, expected_revision: patch.expected_revision })
      const previous = this.store.listPersonaVersions(profile.id, { limit: 1 })[0]
      const version = this.store.putPersonaVersion({ profile_id: profile.id, version: (previous?.version || 0) + 1,
        ...pick(profile), reason, status: 'archived' })
      return { changed: true, profile: copy(profile), version: copy(version) }
    })
  }

  setQQMainFollow(input, trustedContext) {
    owner(trustedContext)
    fields(input, new Set(['follow_main', 'expected_revision', 'expected_qq_revision']))
    revision(input.expected_revision)
    revision(input.expected_qq_revision)
    if (typeof input.follow_main !== 'boolean') throw new Error('请选择是否使用主人设')
    return this.store.transaction(() => {
      const document = this.store.getDocument('qq')
      if (!document) throw new Error('QQ 设置尚未初始化')
      if (document.revision !== input.expected_qq_revision) throw new Error('QQ 设置版本冲突，请刷新后再保存')
      const follow = this.save('qq', {
        expected_revision: input.expected_revision,
        reason: input.follow_main ? 'QQ 使用主人设' : 'QQ 使用独立人设',
        follow_main: input.follow_main,
        ...(input.follow_main ? { main_profile_id: this._own('main').id } : {}),
      }, trustedContext)
      return { profile: follow.profile, document, effective: this.resolve('qq'), changed: follow.changed }
    })
  }

  restoreBehavior(platform, input, trustedContext) {
    platformName(platform); owner(trustedContext)
    fields(input, new Set(['version_id', 'expected_revision', 'reason']))
    revision(input.expected_revision); reasonText(input.reason)
    return this.store.transaction(() => {
      const profile = this._own(platform), snapshot = this.store.getPersonaVersion(input.version_id)
      if (!snapshot || snapshot.profile_id !== profile.id) throw new Error('请选择当前平台的人设版本')
      // A behavior rollback cannot silently roll back today's name or follow
      // choice. These remain explicit fields in the ordinary settings save.
      return this.save(platform, { expected_revision: input.expected_revision, reason: input.reason,
        body_md: snapshot.body_md, traits: snapshot.traits, voice: snapshot.voice }, trustedContext)
    })
  }
}
