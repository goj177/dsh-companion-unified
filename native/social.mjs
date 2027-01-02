import { NativeStore } from './store.mjs'
import {createHash} from 'node:crypto'
import {assertTiebaActionTarget,tiebaBarRepliesIgnored,tiebaReplyPaused,tiebaThreadReplyPaused} from './tieba-target.mjs'
import {checkedTiebaEmotes,assertTiebaPublishableBody} from './tieba-media.mjs'
import {formatTiebaParagraphs,normalizeTiebaReplyEmotes} from './tieba-content.mjs'
import {decodeTiebaPublicText,encodeTiebaPublicText,tiebaThreadUsesEncryptedReplies} from './tieba-encoded-text.mjs'
import {outboundAllowed} from './tieba-http.mjs'
import {redactText} from './memory-rules.mjs'
import {NativeRoundPolicy} from './round-policy.mjs'
import {hasContextualTiebaReplyDecision} from './social-participation.mjs'
import {canPublishAsset} from './asset-policy.mjs'
import { NativeOutbox,NATIVE_OUTBOX_STATUS_SQL,actionVisibility } from './outbox.mjs'
import { isPlainObject } from './contracts.mjs'
import {NativeSharing,isCompletedShareIntent,SharingPolicyError} from './sharing.mjs'
import {moderationTarget} from './qq-moderation.mjs'
import {qqPublicationMatches} from './qq-publication.mjs'
import {currentRunScope,withRunScope,assertRunActive,abortableRun} from './run-scope.mjs'
import {nativeSpeechSettings} from './speech.mjs'
import {hasRhetoricalOpener,repeatsTiebaReply} from './speech-core.mjs'
import {TIEBA_FACT_CONTINUITY_ERROR,tiebaFactContinuityIssue} from './tieba-fact-continuity.mjs'
import {tiebaEventsForIncoming,tiebaPrivateOperatorDisclosure,TIEBA_PRIVATE_OPERATOR_ERROR} from './tieba-public-events.mjs'
import {nativeModuleEnabled,nativePlatformDocument} from './channel-modules.mjs'

const KINDS=new Set(['qq.send','qq.profile','tieba.reply','tieba.post','tieba.message','tieba.sign','tieba.follow','tieba.unfollow',
  'bilibili.comment','bilibili.reply','bilibili.dynamic','bilibili.share','bilibili.like','bilibili.coin','qq.mute','qq.unmute'])
const fields=(v,keys)=>{if(!isPlainObject(v)||Object.keys(v).some(k=>!keys.includes(k)))throw new Error('社交操作包含不支持的字段')}
const PLATFORM_LABEL={qq:'QQ',tieba:'贴吧',bilibili:'B站'}
const finiteTime=value=>Number.isSafeInteger(value)&&value>=0
const sameIncomingTarget=(target,original,keys)=>keys.every(key=>typeof target[key]==='string'&&target[key]===original[key])
function bilibiliIncomingTargetMatches(target,original){
  if(original.channel==='dm')return target.channel==='dm'&&sameIncomingTarget(target,original,['recipient_uid','conversation_id'])
  if(original.channel==='live')return target.channel==='live'&&sameIncomingTarget(target,original,['room_id','reply_uid'])&&(!original.reply_dmid||sameIncomingTarget(target,original,['reply_dmid']))
  return (!target.channel||target.channel==='comment')&&sameIncomingTarget(target,original,['object_id','object_type','root_reply_id','parent_reply_id'])
}
export const isQQModeration=kind=>kind==='qq.mute'||kind==='qq.unmute'
const isStateAction=kind=>isQQModeration(kind)||kind==='tieba.sign'
const isTiebaVideoTopic=(kind,target)=>kind==='tieba.post'&&Object.hasOwn(target,'video_asset_id')
function tiebaVideoAuthority(context){
  const {session_id,actor_entity_id:owner_entity_id,source_scope}=context
  if(context.platform!=='harness'||context.actor_uid!=='local-owner'||context.owner_authorized!==true||context.can_manage!==true||
    context.autonomous===true||context.in_home_workspace!==true||!session_id||!owner_entity_id||!source_scope?.startsWith('user:'))
    throw new Error('只有欧鲸鲸的家中本机主人的真实指令可以发表贴吧视频')
  return {session_id,owner_entity_id,source_scope}
}
function sameTiebaVideoOwner(left,right){return !!left&&left.session_id===right.session_id&&left.owner_entity_id===right.owner_entity_id}
function assertPublicTiebaRecipient(body,context){
  if(context.platform!=='tieba'||context.autonomous!==true||context.owner_authorized===true||!context.actor_uid||/^dm:/.test(context.conversation_id??''))return
  const plain=(decodeTiebaPublicText(body,{redact:false})??body).replace(/“[^”]*”|「[^」]*」|"[^"]*"/gu,'')
  const ownerAddress=/(?:^|[，,。！？!?；;\n])\s*(?:(?:可是|不过|但是|可|但|哎|嗯|喂)\s*)?主人\s*(?:[你您]|[，,：:！!])/u
  if(ownerAddress.test(plain))throw new Error('当前收件人是普通贴吧来者。提到主人时用第三人称，并用「你」或对方昵称称呼当前收件人。')
}
export function normalizeQQModerationTarget(kind,target,context={}){
  if(!isQQModeration(kind))throw new Error('未知群管理操作')
  fields(target,['conversation_id','member_uid','duration_seconds'])
  const conversation_id=target.conversation_id??context.moderation_intent?.conversation_id??(context.platform==='qq'&&/^group:[1-9]\d*$/.test(context.conversation_id??'')?context.conversation_id:undefined),member_uid=target.member_uid,duration_seconds=target.duration_seconds??(kind==='qq.unmute'?0:context.moderation_intent?.duration_seconds)
  if(conversation_id===undefined)throw new Error('请明确要管理的QQ群号；群内命令可使用本群')
  if(member_uid===undefined)throw new Error('请明确成员QQ号或真实@成员，不能按昵称猜人')
  if(duration_seconds===undefined)throw new Error('禁言需要明确时长，缺少时请先问清')
  const checked=moderationTarget(kind,{conversation_id,member_uid,duration_seconds})
  return {conversation_id:checked.conversation_id,member_uid:checked.member_uid,duration_seconds:checked.duration_seconds}
}
export function qqModerationAuthorized(kind,target,context={}){
  if(!isQQModeration(kind)||context.autonomous===true||!['qq','harness'].includes(context.platform)||context.can_moderate_group!==true||!context.source_scope)return false
  const intent=context.moderation_intent
  return intent?.kind===kind&&intent.conversation_id===target.conversation_id&&intent.member_uid===target.member_uid&&intent.duration_seconds===target.duration_seconds
}

/** All foreground, autonomous and prepared publications reach these providers. */
export class NativeSocial {
  constructor({store,providers={},memory_runtime,activity,now=Date.now}={}){
    if(!(store instanceof NativeStore)||typeof now!=='function')throw new Error('社交操作需要原生存储')
    this.store=store;this.providers=providers;this.memory=memory_runtime;this.activity=activity;this.now=now
    this.outbox=new NativeOutbox({store,now});this.running=new Map()
    this.sharing=new NativeSharing({store,qq:providers.qq,bilibili:providers.bilibili,now})
    // NativeQQ's own flush must use the same network-boundary policy. Host Core
    // may inject a guarded callback instead; never replace an existing guard.
    if(providers.qq&&providers.qq.before_send===undefined)providers.qq.before_send=action=>this.before_send(action)
  }
  _now(){const at=this.now();if(!finiteTime(at))throw new Error('社交时钟无效');return at}
  _permission(kind,target={}){
    const platform=kind.split('.')[0],cfg=nativePlatformDocument(this.store,platform)?.value
    if(!cfg||!nativeModuleEnabled(this.store,platform)||this.store.getDocument('settings')?.value.enabled===false)throw new Error(PLATFORM_LABEL[platform]+'功能已关闭')
    const permissions=cfg[platform]?.permissions??{}
    if(platform==='bilibili'){
      const dm=target.channel==='dm'||target.via==='dm',live=target.channel==='live',via=target.via??cfg.bilibili?.sharing?.via
      const flag=dm?'direct_message':live?'live_danmaku':kind==='bilibili.share'?via==='qq'?null:via==='comment'?'comment':via==='dm'?'direct_message':'dynamic':['bilibili.comment','bilibili.reply'].includes(kind)?'comment':kind==='bilibili.dynamic'?'dynamic':null
      if(flag&&permissions[flag]!==true)throw new Error('B站对应发表权限已关闭')
      if(kind==='bilibili.share'&&cfg.bilibili?.sharing?.enabled!==true)throw new Error('B站分享已关闭')
      if(kind==='bilibili.share'&&via==='qq'&&!nativeModuleEnabled(this.store,'qq'))throw new Error('分享给 QQ 前请先启用 QQ 模块')
    }
    if(platform==='tieba'){
      if(kind==='tieba.reply'&&tiebaBarRepliesIgnored(cfg.tieba,target.bar))throw new Error('主人已永久忽略此吧来信，已跳过回复')
      if(kind==='tieba.reply'&&tiebaThreadReplyPaused(cfg.tieba,target.thread_id,this._now()))throw new Error('主人已暂停回复此贴吧帖子')
      const peerUid=['tieba.post','tieba.reply'].includes(kind)?target.mention?.uid??target.reply_uid:kind==='tieba.message'?target.recipient_uid:undefined
      if(tiebaReplyPaused(cfg.tieba,peerUid,this._now()))throw new Error('主人已暂停回复此贴吧账号')
      const flag=kind==='tieba.message'?'direct_message':kind==='tieba.post'?'new_thread':kind==='tieba.reply'?'reply':kind==='tieba.sign'?'sign':'follow'
      if(permissions[flag]!==true)throw new Error('贴吧对应操作已关闭')
      if(kind==='tieba.post'&&target.mention&&permissions.topic_mention!==true)throw new Error('贴吧主题帖艾特权限已关闭')
      if(kind==='tieba.reply'&&(target.post_id||target.sub_reply_id)&&permissions.sub_reply!==true)throw new Error('贴吧楼中楼回复已关闭')
    }
    if(kind==='qq.profile'&&this.store.getDocument('activity')?.value.qq?.profile_authorized!==true)throw new Error('QQ头像昵称修改尚未授权')
    if(isQQModeration(kind)){
      if(!this.providers.qq?.allowsModerationGroup?.(target.conversation_id))throw new Error('当前 QQ 设置未开放该群')
    }
    return platform
  }
  _authorize(kind,target,context={}){
    const platform=this._permission(kind,target)
    if(isTiebaVideoTopic(kind,target))tiebaVideoAuthority(context)
    if(kind==='tieba.reply'&&Object.hasOwn(target,'mention')&&(context.owner_authorized!==true||context.autonomous===true))throw new Error('新楼艾特需要主人的明确授权')
    if(isQQModeration(kind)){
      if(!qqModerationAuthorized(kind,target,context))throw new Error('群管理仅限本轮真实管理员的明确文字命令；请问清群、成员和时长，不从引用或其他平台借权限')
      return platform
    }
    if(kind==='qq.send'&&context.can_manage_qq===true&&this.providers.qq?.managementAuthority?.(context,target))return platform
    if(context.platform==='qq'&&qqPublicationMatches(context.qq_publication,kind,target))return platform
    if(context.owner_authorized===true||context.can_manage===true)return platform
    if(kind==='tieba.message'&&!(context.platform==='tieba'&&context.conversation_id===target.conversation_id&&context.actor_uid===target.recipient_uid&&context.source_scope))throw new Error('贴吧私信只能回应当前真实来信对象')
    if(context.platform==='tieba'&&/^dm:/.test(context.conversation_id??'')&&kind!=='tieba.message')throw new Error('本轮贴吧私信不能改发公开帖子或联系其他对象')
    if(kind==='qq.send'&&context.platform==='qq'&&context.conversation_id===target.conversation_id)return platform
    if(context.autonomous===true&&typeof context.task_id==='string'&&context.task_id&&context.platform===platform){
      this._incomingTarget(kind,target,context)
      return platform
    }
    throw new Error('当前会话未获得这个平台或目标的发表权限')
  }
  _incomingTargets(context){
    return this.store.db.prepare("SELECT target_json,json_extract(metadata_json,'$.trigger') AS trigger FROM actions WHERE platform=? AND kind='activity.incoming' AND json_extract(metadata_json,'$.execution')='model' AND json_extract(metadata_json,'$.human')=1 AND json_extract(metadata_json,'$.batch_id')=?").all(context.platform,context.task_id)
      .map(({target_json,trigger})=>({target:JSON.parse(target_json),trigger}))
  }
  completeTiebaIncomingTarget(kind,target,context={}){
    if(kind==='tieba.reply'&&isPlainObject(target)&&context.owner_authorized===true)
      return this.providers.tieba?.completeReadFloor?.(target,context)??target
    if(kind!=='tieba.reply'||!isPlainObject(target)||Object.hasOwn(target,'reply_uid')||!target.sub_reply_id||
      context.platform!=='tieba'||context.autonomous!==true||context.owner_authorized===true||context.can_manage===true||
      context.manual===true||typeof context.task_id!=='string'||!context.task_id)return target
    const matches=this._incomingTargets(context).filter(({target:source})=>source.channel==='comment'&&
      sameIncomingTarget(target,source,['bar','thread_id','post_id','sub_reply_id']))
    if(matches.length!==1||matches[0].trigger!=='incoming')return target
    const {actor_uid,reply_uid}=matches[0].target
    if(typeof reply_uid!=='string'||!/^[1-9]\d{0,29}$/.test(reply_uid)||actor_uid!==undefined&&actor_uid!==reply_uid)return target
    return {...target,reply_uid}
  }
  incomingActionKinds(context={}){
    if(context.owner_authorized===true||context.can_manage===true||context.autonomous!==true||!['tieba','bilibili'].includes(context.platform)||typeof context.task_id!=='string'||!context.task_id)return null
    const originals=this._incomingTargets(context);if(!originals.length)return null
    return [...new Set(originals.map(({target:original})=>context.platform==='bilibili'?'bilibili.reply':original.channel==='dm'?'tieba.message':'tieba.reply'))]
  }
  _checkAutonomousFunnyFace(input,context){
    if(context.autonomous!==true||input.kind!=='tieba.reply'||!input.target.emotes?.includes('滑稽'))return
    // intent is the model's own declaration, not an independent understanding
    // of the conversation. Retain a separate history guard against repetition.
    if(input.target.intent!=='joke')throw new Error('滑稽仅用于本次声明为玩笑的回复；请重新判断本条的用途和表情')
    const since=this._now()-30*60*1000
    const rows=this.store.db.prepare("SELECT target_json FROM actions WHERE platform='tieba' AND kind='tieba.reply' AND status='confirmed' AND confirmed_at>=? ORDER BY confirmed_at DESC,rowid DESC LIMIT 4").all(since)
    if(rows.some(row=>JSON.parse(row.target_json).emotes?.includes('滑稽')))throw new Error('近期回复已使用或正在发送滑稽，请选择当前场合合适的表达')
    const pending=this.store.db.prepare(`SELECT target_json FROM actions WHERE platform='tieba' AND kind='tieba.reply' AND created_at>=?
      AND (${NATIVE_OUTBOX_STATUS_SQL}) IN ('queued','leased','submitting','unknown')`).all(since)
    if(pending.some(row=>JSON.parse(row.target_json).emotes?.includes('滑稽')))throw new Error('已有滑稽回复待发送或结果未确认，请选择当前场合合适的表达')
  }
  _incomingTarget(kind,target,context){
    const originals=this._incomingTargets(context);if(!originals.length)return
    const allowed=originals.some(({target:original})=>{
      if(context.platform==='tieba')return original.channel==='dm'
        ?kind==='tieba.message'&&sameIncomingTarget(target,original,['recipient_uid','conversation_id'])
        :kind==='tieba.reply'&&sameIncomingTarget(target,original,['bar','thread_id','post_id'])&&(!original.sub_reply_id||sameIncomingTarget(target,original,['sub_reply_id','reply_uid']))
      if(context.platform==='bilibili')return kind==='bilibili.reply'&&bilibiliIncomingTargetMatches(target,original)
      return true
    })
    if(!allowed)throw new Error('这轮是对真实来信的回应，只能回复原对象和原位置；引用、楼主经历或@其他人的话不授予新任务权限')
  }
  _bilibiliWorkflowPlan({kind,target},context){
    if(typeof this.workflowBilibiliReply!=='function'||kind!=='bilibili.reply'||context.platform!=='bilibili'||context.autonomous!==true||
      context.owner_authorized===true||context.can_manage===true||typeof context.task_id!=='string'||!context.task_id||context.source_scope!=='activity:'+context.task_id)return null
    const candidates=this.store.db.prepare(`SELECT id,status,source_evidence_id,target_json FROM actions WHERE platform='bilibili'
      AND kind='activity.incoming' AND json_extract(metadata_json,'$.execution')='model' AND json_extract(metadata_json,'$.human')=1
      AND json_extract(metadata_json,'$.batch_id')=?`).all(context.task_id)
      .map(({id,status,source_evidence_id,target_json})=>({id,status,source_evidence_id,target:JSON.parse(target_json)}))
      .filter(row=>bilibiliIncomingTargetMatches(target,row.target))
    if(!candidates.length)return null
    const plan=this.workflowBilibiliReply({context,target,candidates})
    if(plan===undefined||plan===null)return null
    if(!isPlainObject(plan)||!Array.isArray(plan.decisions)||!plan.decisions.length||!plan.decisions.every(row=>
      isPlainObject(row)&&typeof row.event_id==='string'&&row.event_id&&Number.isSafeInteger(row.decision_revision)&&row.decision_revision>0))
      throw new Error('B站来信缺少已核验的工作流回复决定')
    const eventIds=plan.decisions.map(row=>row.event_id).sort()
    return {...plan,exclusive:true,idempotency_key:plan.idempotency_key??('workflow:bilibili-reply:'+createHash('sha256').update(JSON.stringify(eventIds)).digest('hex'))}
  }
  _prepareWorkflowAction(prepare,plan){
    if(!plan)return prepare()
    if(typeof this.workflowBindChannelAction!=='function')throw new Error('渠道工作流的原发件箱接续尚未就绪')
    return this.store.transaction(()=>{
      const result=prepare(),action=this.outbox.get(result.action.id,{internal:true})
      if(result.duplicate&&action.metadata.workflow_channel_action!==true)throw new Error('渠道工作流不能接管已有的普通发件草稿')
      const bindings=this.workflowBindChannelAction({action_id:action.id,platform:action.platform,request_digest:action.request_digest,
        decisions:plan.decisions,exclusive:plan.exclusive===true})
      if(!Array.isArray(bindings)||bindings.length!==plan.decisions.length)throw new Error('渠道工作流未确认发件箱绑定')
      if(!result.duplicate)this.outbox.protectWorkflowDraft(action.id,{expected_digest:action.request_digest})
      return {...result,action:this.outbox.get(action.id)}
    })
  }
  _assertWorkflowAction(action){
    if(action.metadata?.workflow_channel_action!==true)return
    const parent=action.target?.share_intent_id?this.outbox.get(action.target.share_intent_id,{internal:true}):null
    const bound=action.target?.share_intent_id?parent:action
    try{
      if(!bound||bound.metadata?.workflow_channel_action!==true||parent&&!this.sharing.isDelivery(action)||
        typeof this.workflowAssertChannelAction!=='function')throw new Error('渠道工作流发件核验未启用')
      const bindings=this.workflowAssertChannelAction({action_id:bound.id,platform:bound.platform,request_digest:bound.request_digest})
      if(!Array.isArray(bindings)||!bindings.length)throw new Error('渠道工作流缺少已保存的发件绑定')
    }catch(error){throw Object.assign(new Error('工作流决定已失效或无法核验，未发送'),{native_action_outcome:'blocked',cause:error})}
  }
  _requireIncomingDecision(kind,target,context){
    if(kind!=='tieba.reply'||context.platform!=='tieba'||context.autonomous!==true||context.owner_authorized===true||context.can_manage===true||!context.task_id)return
    const candidates=this.store.db.prepare("SELECT id,target_json,metadata_json,source_evidence_id,body FROM actions WHERE platform='tieba' AND kind='activity.incoming' AND json_extract(metadata_json,'$.execution')='model' AND json_extract(metadata_json,'$.human')=1 AND json_extract(metadata_json,'$.batch_id')=?").all(context.task_id)
    if(!candidates.length)return // Autonomous exploration is not an incoming batch.
    const matches=candidates.filter(row=>{const source=JSON.parse(row.target_json);return source.channel==='comment'&&['bar','thread_id','post_id','sub_reply_id'].every(key=>(source[key]??'')===(target[key]??''))&&(source.sub_reply_id?source.reply_uid===target.reply_uid:!target.reply_uid||target.reply_uid===(source.actor_uid??source.reply_uid))})
    if(matches.length!==1)throw new Error('当前回复无法唯一对应本轮真实来信')
    const row=matches[0],metadata=JSON.parse(row.metadata_json)
    if(metadata.trigger!=='manual'&&!hasContextualTiebaReplyDecision(this.store,{incoming_task_id:row.id,task_id:context.task_id,session_id:context.session_id??'',source_evidence_id:row.source_evidence_id}))throw new Error('请先根据上下文确认实际谈话对象是自己，并为这条来信选择reply，才可准备发表')
    const source=JSON.parse(row.target_json)
    if(metadata.avatar_followup_of){
      let image
      try{if(target.asset_ids?.length===1)image=this.providers.tieba?.assets?.read?.(target.asset_ids[0])}catch{}
      const expected='avatar-campaign:'+createHash('sha256').update(source.thread_id+':'+source.source_message_id).digest('hex')
      const registered=image?.source_ref===expected||image?.manifest?.registrations?.some(entry=>entry.source_ref===expected)
      if(!registered||target.reply_uid!==source.actor_uid||!canPublishAsset(image,{platform:'tieba',...target}))
        throw new Error('头像补画须带当前报名原楼生成的那张图，正文不能单独提交')
    }
    const workflow=this.workflowReplyRecipient?.(row.id,context,target)
    const workflow_recipient_uid=typeof workflow==='string'?workflow:workflow?.uid
    let publicContext;try{publicContext=JSON.parse(metadata.public_context??'null')}catch{}
    const at=row.source_evidence_id?this.store.db.prepare('SELECT source_at FROM evidence WHERE id=?').get(row.source_evidence_id)?.source_at:undefined
    const events=tiebaEventsForIncoming(this.store,source,row.body,publicContext,at??undefined)
    return {body:row.body,uid:source.actor_uid??source.reply_uid,events,workflow_recipient_uid,
      ...(workflow?.event_id?{workflow_plan:{exclusive:true,decisions:[{event_id:workflow.event_id,decision_revision:workflow.decision_revision}]}}:{})}
  }
  _tiebaRound(){
    return new NativeRoundPolicy({store:this.store,platform:'tieba',now:this.now})
  }
  _checkRound(round,scope,action){
    if(action.kind==='tieba.post')return round.assertTiebaTopic(scope,action.target.bar)
    if(round.bar(scope))round.assertFocusedReply(scope,action,action.kind==='tieba.reply'?this.providers.tieba?._knownForum?.(action.target.thread_id):undefined)
  }
  async prepare(input,trusted_context={}){
    const result=await this._prepare(input,trusted_context)
    const scope=trusted_context.round_id??trusted_context.task_id
    if(result.duplicate&&scope&&result.action.metadata?.prepared_in?.round_id!==scope){
      const round=this._tiebaRound()
      if(round.bar(scope)||input.kind==='tieba.post'&&round.isTiebaExplore(scope))throw new Error('本轮发帖或指定吧操作不能复用其他轮次的动作')
    }
    if(!result.duplicate&&input.kind==='qq.send'&&trusted_context.can_manage_qq&&input.target.conversation_id!==trusted_context.conversation_id){
      if(!this.providers.qq.managementAuthority(trusted_context,result.action.target))throw new Error('当前管理员群发授权已失效')
      this.store.transaction(()=>{const action=this.outbox.get(result.action.id,{internal:true}),source=Object.fromEntries(['platform','conversation_id','session_id','actor_uid','source_scope'].map(key=>[key,trusted_context[key]]));this.store.db.prepare('UPDATE actions SET metadata_json=? WHERE id=?').run(JSON.stringify({...action.metadata,qq_management:source}),action.id)})
    }
    if(!result.duplicate&&result.action&&(trusted_context.task_id||trusted_context.qq_publication)){
      const command=trusted_context.qq_publication,task_id=trusted_context.task_id??command.source_scope.slice(3),round_id=trusted_context.round_id??task_id
      if(typeof task_id!=='string'||typeof round_id!=='string'||task_id.length>512||round_id.length>512||/[\0\r\n]/.test(task_id+round_id))throw new Error('可信活动标识无效')
      this.store.transaction(()=>{const action=this.outbox.get(result.action.id,{internal:true}),metadata={...action.metadata,prepared_in:{task_id,round_id},
        ...(qqPublicationMatches(command,action.kind,action.target)?{qq_publication:command}:{}),
        ...(trusted_context.qq_group_operator?{qq_group_operator:trusted_context.qq_group_operator}:{})}
        this.store.db.prepare('UPDATE actions SET metadata_json=? WHERE id=?').run(JSON.stringify(metadata),action.id)})
      result.action=this.outbox.get(result.action.id)
    }
    return result
  }
  async _prepare(input,trusted_context={}){
    fields(input,['kind','target','body','idempotency_key','source_evidence_id','not_before'])
    if(!KINDS.has(input.kind)||!isPlainObject(input.target))throw new Error('社交操作或目标无效')
    if(input.kind==='tieba.reply')input={...input,target:this.completeTiebaIncomingTarget(input.kind,input.target,trusted_context),
      body:typeof input.body==='string'?normalizeTiebaReplyEmotes(input.body):input.body}
    if(isQQModeration(input.kind)){
      if(input.body!==undefined&&input.body!=='')throw new Error('禁言与解禁不发表正文，请将body置空')
      input={...input,target:normalizeQQModerationTarget(input.kind,input.target,trusted_context),body:''}
    }
    if(input.kind==='bilibili.share')input={...input,target:{...input.target,via:input.target.via??nativePlatformDocument(this.store,'bilibili')?.value.bilibili?.sharing?.via??'comment'}}
    if(input.kind==='bilibili.share'&&!['qq','comment','dynamic','dm','live'].includes(input.target.via))throw new Error('B站分享渠道无效：via只能为qq、comment、dynamic、dm或live；分享给主人请用via=qq、destination=owner')
    if(input.kind==='bilibili.reply'&&!['comment','dm','live'].includes(input.target.channel??'comment'))throw new Error('B站回复渠道无效：channel只能为comment、dm或live；回复评论可省略channel')
    const platform=this._authorize(input.kind,input.target,trusted_context),provider=this.providers[platform]
    const scope=trusted_context.round_id??trusted_context.task_id,round=this._tiebaRound()
    if(input.kind==='tieba.post'&&trusted_context.autonomous===true&&!round.isTiebaExplore(scope))throw new Error('只有贴吧浏览轮次可以自主发新帖')
    this._checkRound(round,scope,input)
    const incoming=this._requireIncomingDecision(input.kind,input.target,trusted_context)
    const privateTiebaPlan=input.kind==='tieba.message'?this.workflowTiebaMessage?.({context:trusted_context,target:input.target}):null
    const workflowPlan=incoming?.workflow_plan??privateTiebaPlan??this._bilibiliWorkflowPlan(input,trusted_context)??
      this.workflowActivityAction?.({platform,kind:input.kind,context:trusted_context})
    const prepareWorkflow=prepare=>this._prepareWorkflowAction(prepare,workflowPlan)
    if(incoming?.workflow_recipient_uid)input={...input,target:{...input.target,reply_uid:incoming.workflow_recipient_uid}}
    if(!provider)throw new Error(PLATFORM_LABEL[platform]+'执行器尚未就绪')
    if(platform==='tieba'&&input.kind!=='tieba.message'){assertTiebaActionTarget(input.kind,input.target);checkedTiebaEmotes(input.target.emotes??[])}
    if(input.kind==='qq.send'){
      if(!provider.prepare)throw new Error('QQ统一准备接口尚未就绪')
      const target=input.target,origin=trusted_context.platform==='qq'&&trusted_context.conversation_id===target.conversation_id?'reply':'proactive'
      const segments=target.segments??[{type:'text',text:input.body??''}]
      return provider.prepare({conversation_id:target.conversation_id,segments,origin,idempotency_key:input.idempotency_key,
        source_evidence_id:input.source_evidence_id,...(trusted_context.session_id?{session_id:trusted_context.session_id}:{})})
    }
    if(input.kind==='qq.profile'){
      if(!provider.prepareProfile)throw new Error('QQ资料准备接口尚未就绪')
      const prepared=await provider.prepareProfile({...input.target,idempotency_key:input.idempotency_key})
      return prepareWorkflow(()=>prepared)
    }
    if(isQQModeration(input.kind)){
      if(typeof provider.prepareModeration!=='function')throw new Error('原生QQ群管理执行器尚未就绪')
      return provider.prepareModeration({operation:input.kind==='qq.mute'?'mute':'unmute',...input.target,idempotency_key:input.idempotency_key,...(input.source_evidence_id?{source_evidence_id:input.source_evidence_id}:{})},trusted_context)
    }
    if(typeof input.body!=='string')throw new Error('请提供完整正文；不自动改写已准备内容')
    if(['tieba.post','tieba.reply'].includes(input.kind)){
      const encrypted=input.target.encrypt_replies===true||input.kind==='tieba.reply'&&tiebaThreadUsesEncryptedReplies(this.store,input.target.thread_id)
      const plain=encrypted?(decodeTiebaPublicText(input.body,{redact:false})??input.body):input.body
      const text=input.kind==='tieba.post'?String(input.target.title??'')+'\n'+plain:plain
      if(tiebaPrivateOperatorDisclosure(this.store,{text,thread_id:input.target.thread_id}))throw new Error(TIEBA_PRIVATE_OPERATOR_ERROR+'原稿没有入队。')
    }
    if(input.kind==='tieba.reply')assertPublicTiebaRecipient(input.body,trusted_context)
    const checkReplyFacts=body=>{
      if(incoming&&tiebaFactContinuityIssue(incoming.body,body,incoming.events))throw new Error(TIEBA_FACT_CONTINUITY_ERROR+'原稿没有入队。')
    }
    const checkReplyExpression=body=>{
      if(input.kind!=='tieba.reply'||trusted_context.autonomous!==true)return
      const speech=nativeSpeechSettings(this.store).value
      if(!speech.enabled)return
      if(hasRhetoricalOpener(body)){
        throw new Error('表达提醒发现首句是反问开场。把首句重写成具体回答、看法或反驳，再提交到同一个回复位置。')
      }
      if(!speech.repetition_hints||!incoming?.uid)return
      const prior=this.store.db.prepare(`SELECT body FROM actions
        WHERE platform='tieba' AND kind='tieba.reply' AND (${NATIVE_OUTBOX_STATUS_SQL}) IN ('confirmed','queued','leased','submitting')
        AND json_extract(target_json,'$.thread_id')=?
        AND COALESCE(json_extract(target_json,'$.reply_uid'),json_extract(receipt_json,'$.reply_uid'))=?
        ORDER BY COALESCE(confirmed_at,created_at) DESC LIMIT 6`).all(input.target.thread_id,incoming.uid)
      const previous=prior.map(row=>decodeTiebaPublicText(row.body,{redact:false})??row.body)
      if(repeatsTiebaReply(body,incoming.body,previous))throw new Error('表达提醒发现你又对同一个人重复旧话或旧梗。请直接回应对方这次说的内容，写一版有新意思的回复后提交。原稿没有入队。')
    }
    if(trusted_context.autonomous===true&&input.kind==='tieba.reply'&&input.target.intent!=='joke'&&input.body.trim()&&input.target.emotes?.includes('滑稽')){
      // A declined decoration must not block an otherwise valid text reply.
      const {emotes,...target}=input.target,allowed=emotes.filter(name=>name!=='滑稽')
      input={...input,target:allowed.length?{...target,emotes:allowed}:target}
    }
    if(platform==='tieba'&&['tieba.reply','tieba.post'].includes(input.kind))assertTiebaPublishableBody(input.body,input.target.emotes??[],{reply:input.kind==='tieba.reply'})
    if(input.kind==='tieba.post'&&input.target.encrypt_replies===true){
      if(!trusted_context.owner_authorized&&!trusted_context.can_manage)throw new Error('仅主人授权可为主题启用加密回帖')
      const plaintext=decodeTiebaPublicText(input.body,{redact:false})
      if(plaintext===null||!outboundAllowed(plaintext)||redactText(plaintext)!==plaintext)throw new Error('加密帖缺少可公开发表的加密正文')
    }
    if(input.kind==='tieba.reply'&&tiebaThreadUsesEncryptedReplies(this.store,input.target.thread_id)){
      if(input.target.mention)throw new Error('这篇只发表加密文字回帖，不能艾特公开账号')
      return this.store.transaction(()=>{
        const decoded=decodeTiebaPublicText(input.body,{redact:false}),plain=decoded??input.body
        if(input.target.asset_ids?.length||input.target.emotes?.length)throw new Error('这篇只发表加密文字回帖，请移除图片及独立表情')
        if(!plain.trim()||!outboundAllowed(plain)||redactText(plain)!==plain)throw new Error('加密回帖正文为空或含私密内容')
        assertTiebaPublishableBody(plain,[],{reply:true})
        const previous=input.idempotency_key&&this.outbox.getByIdempotencyKey(platform,input.idempotency_key)
        const body=decoded!==null?input.body:previous&&decodeTiebaPublicText(previous.body)===plain?previous.body:encodeTiebaPublicText(plain)
        if(body.length>(input.target.post_id?300:400))throw new Error('加密后超过贴吧长度限制，楼中楼请把正文缩至约 17 个汉字再试')
        return prepareWorkflow(()=>this.outbox.prepare({platform,kind:input.kind,target:input.target,body,idempotency_key:input.idempotency_key,
          source_evidence_id:input.source_evidence_id,not_before:input.not_before,approval:'required'}, {validateNew:()=>{checkReplyFacts(plain);checkReplyExpression(plain)}}))
      })
    }
    if(input.kind==='bilibili.share'&&input.target.via==='qq')return this.sharing.prepare(input,trusted_context,prepareWorkflow)
    if(['tieba.post','tieba.reply'].includes(input.kind)&&!input.target.encrypt_replies&&!trusted_context.source_scope?.startsWith('scheduled-tieba:')){
      const previous=input.idempotency_key&&this.outbox.getByIdempotencyKey(platform,input.idempotency_key)
      // Existing frozen drafts keep their original digest across upgrades.
      if(previous?.body!==input.body){
        const topic=input.kind==='tieba.post',limit=topic?2000:input.target.post_id?300:64000
        input={...input,body:formatTiebaParagraphs(input.body,{topic,limit})}
      }
    }
    const prepare=()=>this.outbox.prepare({platform,kind:input.kind,target:input.target,body:input.body,idempotency_key:workflowPlan?.idempotency_key??input.idempotency_key,
      source_evidence_id:input.source_evidence_id,not_before:input.not_before,approval:'required'}, {validateNew:()=>{
        checkReplyFacts(input.body)
        checkReplyExpression(input.body)
        this._checkAutonomousFunnyFace(input,trusted_context)
      }})
    const result=isTiebaVideoTopic(input.kind,input.target)?this.store.transaction(()=>{
      const authority=tiebaVideoAuthority(trusted_context)
      if(provider.videoPostAvailable?.()!==true||typeof provider.assets?.validateTiebaOwnerVideo!=='function')
        throw new Error('贴吧视频发布通道尚未配置')
      provider.assets.validateTiebaOwnerVideo(input.target.video_asset_id,authority)
      const prepared=prepareWorkflow(prepare),action=this.outbox.get(prepared.action.id,{internal:true})
      if(prepared.duplicate){
        if(!sameTiebaVideoOwner(action.metadata.tieba_video_authority,authority))throw new Error('视频草稿不属于当前主人会话')
        return prepared
      }
      const metadata={...action.metadata,tieba_video_authority:authority}
      this.store.db.prepare('UPDATE actions SET metadata_json=? WHERE id=?').run(JSON.stringify(metadata),action.id)
      return {...prepared,action:this.outbox.get(action.id)}
    }):prepareWorkflow(prepare)
    if(input.kind==='bilibili.share')result.action=this.sharing.decorate(result.action,trusted_context)
    return result
  }
  approve(action_id,{expected_digest},trusted_context={}){
    return this.store.transaction(()=>{
      const action=this.outbox.get(action_id,{internal:true});if(!action)throw new Error('草稿不存在')
      this._authorize(action.kind,action.target,trusted_context)
      if(isTiebaVideoTopic(action.kind,action.target)&&!sameTiebaVideoOwner(action.metadata.tieba_video_authority,tiebaVideoAuthority(trusted_context)))
        throw new Error('仅原主人会话可批准此视频草稿')
      this._assertWorkflowAction(action)
      const scope=action.metadata?.prepared_in?.round_id,round=this._tiebaRound()
      this._checkRound(round,scope,action)
      if(action.status==='draft'&&['tieba','bilibili'].includes(action.platform))new NativeRoundPolicy({store:this.store,platform:action.platform,now:this.now}).checkApproval(action)
      return this.outbox.approve(action_id,{expected_digest})
    })
  }
  async execute(input,{mode='dry',context={}}={}){
    if(!['dry','go'].includes(mode))throw new Error('请选择预览或执行')
    const prepared=await this.prepare(input,context)
    if(mode==='dry')return {ok:true,status:prepared.action.status,action:prepared.action,duplicate:prepared.duplicate}
    if(!['draft','queued'].includes(prepared.action.status)){const done=prepared.action.status==='confirmed'||isCompletedShareIntent(this.store,prepared.action);return {ok:done,status:prepared.action.status,action:prepared.action,duplicate:true,published:!isStateAction(prepared.action.kind)&&done,...(isStateAction(prepared.action.kind)?{executed:done}:{})}}
    const approval=this.approve(prepared.action.id,{expected_digest:prepared.action.request_digest},context)
    // Explicit operator commands do not enter autonomous quiet-hour scheduling
    // or reserve a model wake. The exact same Outbox/QQ dispatcher still owns
    // the network boundary, receipt and unknown/no-replay behavior.
    const currentQQReply=prepared.action.kind==='qq.send'&&context.platform==='qq'&&prepared.action.target?.origin==='reply'
      &&prepared.action.target.conversation_id===context.conversation_id&&!!input.source_evidence_id&&context.bound_evidence_ids?.includes(input.source_evidence_id)
    const privateQQManagement=prepared.action.kind==='qq.send'&&context.platform==='qq'
      &&(context.can_manage===true||context.can_manage_qq===true)&&context.conversation_id?.startsWith('private:')
    if(isQQModeration(prepared.action.kind)||currentQQReply||privateQQManagement)
      return this.dispatch(prepared.action.id,{authorization:approval.authorization,expected_digest:prepared.action.request_digest})
    if(this.activity){
      const carrier=this.activity.enqueuePublication({platform:prepared.action.platform,action_id:prepared.action.id})
      if(carrier.task.status==='draft')this.activity.activatePublication(carrier.task.id,{expected_digest:carrier.task.request_digest})
      return {ok:true,status:this.outbox.get(prepared.action.id).status,action:this.outbox.get(prepared.action.id),task:this.activity.get(carrier.task.id),published:false}
    }
    return this.dispatch(prepared.action.id,{authorization:approval.authorization,expected_digest:prepared.action.request_digest})
  }
  async dispatch(action_id,grant,controls){
    return withRunScope(controls?{...controls,now:this.now}:undefined,()=>this._dispatchShared(action_id,grant))
  }
  async _dispatchShared(action_id,grant){
    assertRunActive()
    const action=this.outbox.get(action_id,{internal:true})
    if(!action||!grant?.authorization||action.approval_token!==grant.authorization||action.request_digest!==grant.expected_digest)throw new Error('发表授权或正文目标已变化')
    if(this.running.has(action_id))return this.running.get(action_id)
    const work=this._dispatch(action_id,grant);this.running.set(action_id,work)
    try{return await work}finally{if(this.running.get(action_id)===work)this.running.delete(action_id)}
  }
  async _dispatch(action_id,{authorization,expected_digest}={}){
    const scope=currentRunScope()
    assertRunActive(scope)
    const original=this.outbox.get(action_id,{internal:true})
    if(!original||!authorization||original.approval_token!==authorization||original.request_digest!==expected_digest)throw new Error('发表授权或正文目标已变化')
    if(original.status==='confirmed'||isCompletedShareIntent(this.store,original))return {ok:true,status:original.status,action:this.outbox.get(action_id),duplicate:true,published:!isStateAction(original.kind),...(isStateAction(original.kind)?{executed:true}:{})}
    if(original.status!=='queued')return {ok:false,status:original.status,action:this.outbox.get(action_id),published:false}
    try{this._permission(original.kind,original.target)}catch(error){return {ok:false,status:'disabled',message:error.message,action:this.outbox.get(action_id),published:false}}
    const provider=this.providers[original.platform]
    if(!provider)throw new Error('平台执行器尚未就绪')
    const not_before=provider.nextPublicationAt?.(original)
    if(finiteTime(not_before)&&not_before>this._now()){
      const detail=provider.publicationWaitDetail?.(original)??'等待平台发表间隔，尚未领取发送租约'
      this.outbox.defer(action_id,{expected_digest,not_before,detail})
      const action=this.outbox.get(action_id)
      return {ok:false,status:action.status,action,published:false,not_before:action.not_before,message:detail}
    }
    if(original.kind==='bilibili.share'&&original.target.via==='qq')return this.sharing.dispatch(action_id,{authorization,expected_digest})
    if(original.platform==='qq'){
      await provider.dispatch(action_id);const action=this.outbox.get(action_id)
      return {ok:action.status==='confirmed',status:action.status,action,published:!isQQModeration(action.kind)&&action.status==='confirmed',...(isQQModeration(action.kind)?{executed:action.status==='confirmed'}:{}),not_before:action.not_before}
    }
    const images=original.target.asset_ids?.length??0,gap=this.store.getDocument(original.platform)?.value[original.platform]?.risk?.write_gap_ms??0
    // A scheduled publication owns bounded preflight time, not merely the old
    // two-minute write lease. It can never outlive its carrier or task timeout.
    const minimumLease=isTiebaVideoTopic(original.kind,original.target)?600000:120000
    const lease_ms=Number.isSafeInteger(scope?.deadline_at)?Math.min(3600000,Math.max(1,scope.deadline_at-this._now())):
      Math.min(3600000,Math.max(minimumLease,(images+1)*Math.max(0,gap)+120000))
    const lease=this.outbox.lease(action_id,{authorization,expected_digest,lease_ms})
    if(!lease.allowed)return {ok:false,status:lease.action.status,action:lease.action,published:false,not_before:lease.action.not_before}
    let network_started=false,result,policy_failure
    try{
      if(original.kind==='bilibili.share')this.sharing.check(original)
      result=await abortableRun(provider.submit(this.outbox.get(action_id,{internal:true}),{mark_network_started:()=>{
        try{this.store.transaction(()=>{
          assertRunActive(scope)
          const action=this.outbox.get(action_id,{internal:true})
          if(!action||!['leased','submitting'].includes(action.status)||action.request_digest!==expected_digest||action.metadata.lease_token!==lease.lease_token||action.metadata.lease_until<=this._now())throw new Error('发表动作租约已结束，未继续网络写入')
          this.before_send(action)
          if(network_started)return
          scope?.mark_started?.()
          this.outbox.markNetworkStarted(action_id,lease.lease_token)
          network_started=true
        })}catch(error){policy_failure=error;throw error}
      },signal:scope?.signal,deadline_at:scope?.deadline_at,assert_active:()=>assertRunActive(scope),round_id:original.metadata.prepared_in?.round_id}),scope)
      if(policy_failure&&!network_started)throw policy_failure
      if(!result||!['confirmed','unknown','blocked','not_started'].includes(result.outcome))throw new Error('平台未返回可核对结果')
      this.outbox.finish(action_id,{lease_token:lease.lease_token,outcome:result.outcome,proof:result.proof,detail:result.detail??''})
    }catch(error){
      const outcome=network_started?'unknown':error.native_action_outcome==='blocked'?'blocked':'not_started'
      if(['leased','submitting'].includes(this.outbox.get(action_id)?.status))this.outbox.finish(action_id,{lease_token:lease.lease_token,outcome,detail:error.native_action_outcome?error.message:'本次提交未获得完整回执；原动作保留，未确认的发送不会自动重发。'})
      result={outcome,detail:error.native_action_outcome?error.message:'未获得完整平台回执',...(finiteTime(error.not_before)?{not_before:error.not_before}:{})}
    }
    const action=this.outbox.get(action_id)
    if(action.status==='queued'&&finiteTime(result.not_before))this.outbox.defer(action_id,{expected_digest,not_before:result.not_before})
    const platformState=this.store.getDocument('platform-state-'+action.platform)?.value
    if(action.status==='blocked'&&(result.platform_block_requested===true||platformState?.verification_required===true
      ||finiteTime(platformState?.paused_until)&&platformState.paused_until>this._now()))this.activity?.blockPlatform?.(action.platform,{reason:result.detail||'平台要求完成验证',until:platformState?.verification_required?null:platformState?.paused_until??null})
    // Local receipt registration cannot cause a confirmed network action to
    // be sent again, even if the memory writer is temporarily unavailable.
    const publishedText=isTiebaVideoTopic(action.kind,action.target)?action.target.title:action.body
    const registered=typeof result.memory_evidence_id==='string'?this.store.db.prepare('SELECT platform,status,source_type,source_message_id,CAST(text AS BLOB) text_bytes FROM evidence WHERE id=?').get(result.memory_evidence_id):null
    const alreadyRecorded=action.status==='confirmed'&&registered?.platform===action.platform&&registered.status==='confirmed'&&registered.source_type==='server_action'
      &&registered.source_message_id===action.receipt.server_id&&Buffer.from(registered.text_bytes).toString('utf8')===publishedText
    if(this.memory&&!alreadyRecorded&&action.kind!=='tieba.sign'){try{
      const visibility=actionVisibility(action),receipt=action.status==='confirmed'?{ok:true,status:'confirmed',id:action.receipt.server_id,code:0}:{ok:false,status:action.status}
      this.memory.ingestActionReceipt({platform:action.platform,conversation_id:visibility.conversation_id||String(action.target.thread_id??action.target.object_id??'public'),
        actor_uid:'self',kind:['reply','comment','post','dynamic'].includes(action.kind.split('.')[1])?action.kind.split('.')[1]:'action',text:publishedText,
        source_message_id:action.receipt.server_id??'',source_at:action.confirmed_at??action.updated_at,visibility:visibility.visibility,receipt})
    }catch{}}
    return {ok:action.status==='confirmed',status:action.status,action,published:action.kind!=='tieba.sign'&&action.status==='confirmed',...(action.kind==='tieba.sign'?{executed:action.status==='confirmed'}:{}),message:result.detail??'',not_before:this.outbox.get(action_id).not_before}
  }
  async publicationRunner(batch,controls={}){
    const publication=batch.publication
    if(!publication)throw new Error('缺少已冻结的发表动作')
    const schedule=publication.metadata?.scheduled_reply
    if(schedule&&(!finiteTime(schedule.expires_at)||schedule.expires_at<=this._now())){
      if(publication.status==='queued')this.outbox.cancel(publication.id,{expected_digest:publication.request_digest,reason:'定时回帖的本轮发送时间已过'})
      return {status:'blocked',reason:'定时回帖的本轮发送时间已过'}
    }
    if(schedule)try{
      if(typeof this.verifyScheduledPublication!=='function')throw Error('定时回帖授权无法核验')
      await this.verifyScheduledPublication(publication)
    }catch(error){
      if(this.outbox.get(publication.id)?.status==='queued')this.outbox.cancel(publication.id,{expected_digest:publication.request_digest,reason:String(error?.message??'定时回帖授权无法核验').slice(0,180)})
      return {status:'blocked',reason:'定时回帖授权当前不可用'}
    }
    const timeout=this.store.getDocument(this.activity?.policy_id??'activity')?.value.batching?.task_timeout_ms??600000
    const deadline_at=Math.min(...[controls.deadline_at,batch.lease_until,this._now()+timeout,schedule?.expires_at].filter(finiteTime))
    const assert_active=()=>{
      controls.assert_active?.()
      // Retain a carrier check even when an older caller omits controls.
      for(const task of batch.tasks??[]){
        const row=this.store.db.prepare('SELECT status,metadata_json FROM actions WHERE id=?').get(task.id),metadata=row?JSON.parse(row.metadata_json):{}
        if(!row||!['leased','running'].includes(row.status)||metadata.batch_id!==batch.id||metadata.lease_until<=this._now())throw new Error('活动发表租约已结束，未继续网络写入')
      }
    }
    const scope={signal:controls.signal,deadline_at,now:this.now,assert_active,mark_started:controls.mark_started}
    const result=await this.dispatch(publication.id,{authorization:publication.approval_token,expected_digest:publication.request_digest},scope)
    if(controls.signal?.aborted||this._now()>=deadline_at)return {status:'unknown',reason:'活动已取消或超时，原动作结果不自动重放'}
    return result.status==='confirmed'||isCompletedShareIntent(this.store,result.action)?{status:'completed'}:result.status==='queued'||result.status==='disabled'?{status:'not_started',retry:true,not_before:finiteTime(result.not_before)&&result.not_before>this._now()?result.not_before:this._now()+60000,reason:result.message??result.status}:
      {status:result.status==='blocked'?'blocked':'unknown',reason:result.message??result.status}
  }
  before_send(action){
    if(!action||typeof action.kind!=='string')throw new Error('发送闸缺少原生动作')
    if(action.target?.share_intent_id)this._permission('bilibili.share',{via:'qq'})
    this._permission(action.kind,action.target)
    this._assertWorkflowAction(action)
    if(action.metadata?.qq_group_operator&&!this.providers.qq?.verifyGroupOperator?.(action.metadata.qq_group_operator))
      throw Object.assign(new Error('QQ 群主人的工具授权已失效'),{native_action_outcome:'blocked'})
    if(action.metadata?.qq_publication&&!this.providers.qq?.verifyPublicationCommand?.(action))throw Object.assign(new Error('QQ 主人指令或会话授权已失效'),{native_action_outcome:'blocked'})
    if(action.metadata?.qq_management&&!this.providers.qq?.managementAuthority?.(action.metadata.qq_management,action.target))throw new Error('原私聊管理员指令已失效，未开始发送，不补发')
    const proactive=action.kind==='bilibili.share'||action.kind==='qq.profile'||action.kind==='qq.send'&&action.target.origin!=='reply'&&!action.metadata?.qq_management
    if(proactive){
      const activity=this.store.getDocument(this.activity?.policy_id??'activity')?.value,state=this.store.getDocument(this.activity?.state_id??'activity:state')?.value,platforms=action.target.share_intent_id?['bilibili','qq']:[action.platform],now=this._now()
      if(activity?.enabled===false)throw new SharingPolicyError('自主活动已暂停，发送保持未开始',{code:'activity_disabled',retryable:true,retry_at:now+60000})
      const block=state?.blocks?.find(row=>platforms.includes(row.platform)&&(row.until===null||row.until===undefined||row.until>now))
      if(block)throw new SharingPolicyError('平台活动已暂停：'+block.reason,{code:'activity_platform_blocked',retryable:true,retry_at:block.until??now+300000})
      for(const platform of platforms){const platformState=this.store.getDocument('platform-state-'+platform)?.value;if(platformState?.verification_required||platformState?.paused_until>now)throw new SharingPolicyError('平台要求验证或退避，未开始发送',{code:'platform_verification',retryable:true,retry_at:platformState.paused_until??now+300000})}
    }
    return this.sharing.before_send(action)
  }
}
