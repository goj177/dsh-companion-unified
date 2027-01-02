import {isPlainObject} from './contracts.mjs'
import {canonicalBar} from './tieba-atmosphere.mjs'

export const TIEBA_REPLY_INTENTS=Object.freeze(['answer','chat','share','joke'])
export const TIEBA_REPLY_INTENT_GUIDE='回复可选target.intent=answer/chat/share/joke声明答疑/接话/分享/玩梗；intent只放target内部，不放工具顶层。关闭答疑时明确answer会被拦截，未声明沿用兼容行为。这是用途声明，不是语义识别。'
export const tiebaDeclaredAnswerAllowed=(config,target)=>target?.intent!=='answer'||config?.permissions?.answer_questions!==false

export function tiebaConversationCoordinates(value){
  const found=/^thread:([1-9]\d*)(?::([1-9]\d*))?$/.exec(String(value??''))
  return found?{thread_id:found[1],parent_post_id:found[2]??null}:null
}

const ownerReplyImageLine=/^(?:贴吧回图\s*[:：]?|(?:请\s*)?(?:把|将)(?:这张(?:图(?:片)?|原图)|附件(?:图片)?)(?:发(?:回|到|给)|贴(?:回|到)|回复到)(?:原楼|原评论)?\s*[:：]?)\s*(https:\/\/tieba\.baidu\.com\/p\/[^\s]+)$/u
const ownerReplyImageId=/^[1-9]\d{0,29}$/u

/** Publication destination and optional file come from the owner message, never tool arguments. */
export function ownerTiebaReplyImageRequest(text){
  if(typeof text!=='string')return null
  const lines=text.split(/\r?\n/u).map(line=>line.trim()).filter(Boolean)
  const match=ownerReplyImageLine.exec(lines[0]??'')
  const pathLine=lines[1]&&/^本地原图\s*[:：]\s*(.+)$/u.exec(lines[1])
  if(!match||lines.length>2||lines[1]&&!pathLine)return null
  const url=new URL(match[1]),thread_id=url.pathname.slice(3),parents=url.searchParams.getAll('pid'),children=[...url.searchParams.getAll('cid'),...url.searchParams.getAll('spid')]
  if(!ownerReplyImageId.test(thread_id)||parents.length!==1||!ownerReplyImageId.test(parents[0])||children.length>1||
    children.length&&(!ownerReplyImageId.test(children[0])||children[0]===parents[0]))return null
  if(url.hash&&!parents.concat(children).includes(url.hash.slice(1)))return null
  const file=pathLine?.[1]
  return {thread_id,post_id:parents[0],...(children.length?{sub_reply_id:children[0]}:{}),...(file?{file}:{})}
}

export function tiebaThreadScope(thread_id,current_thread_id){
  if(typeof thread_id!=='string'||!/^[1-9]\d*$/.test(thread_id))return 'unknown_thread'
  if(typeof current_thread_id!=='string'||!/^[1-9]\d*$/.test(current_thread_id))return 'known_thread'
  return thread_id===current_thread_id?'same_thread':'other_thread'
}

export function tiebaThreadLabel(location,current_thread_id){
  const scope=tiebaThreadScope(location?.thread_id,current_thread_id)
  if(scope==='unknown_thread')return '原帖未定位'
  const prefix={same_thread:'本帖',other_thread:'他帖',known_thread:'原帖'}[scope]
  return prefix+' '+location.thread_id+(location.parent_post_id?'，楼层 '+location.parent_post_id:'')
}

export function tiebaBarRepliesIgnored(config,bar){
  if(!config?.ignored_reply_bars?.length||typeof bar!=='string'||!bar)return false
  let name
  try{name=canonicalBar(bar)}catch{return false}
  return config.ignored_reply_bars.some(entry=>{
    try{return canonicalBar(entry)===name}catch{return false}
  })
}

// The maximum supported timestamp is the existing local permanent-pause convention.
export const tiebaLocalIgnoreUntil=8640000000000000
/** Owner settings use exact platform UIDs and expire without a scheduled write. */
export function tiebaReplyPaused(config,actor_uid,now,source_at){
  return typeof actor_uid==='string'&&!!actor_uid&&(config?.reply_pauses??[]).some(row=>row.actor_uid===actor_uid&&(row.until>now||Number.isSafeInteger(source_at)&&source_at<row.skip_before))
}

/** An owner pause covers this entire thread and retains a source-time cutoff
 * after expiry, so messages received while paused are not replayed later. */
export function tiebaThreadReplyPaused(config,thread_id,now,source_at,{unknown_source_blocks=false}={}){
  if(typeof thread_id!=='string'||!thread_id)return false
  return (config?.thread_reply_pauses??[]).some(row=>row.thread_id===thread_id&&(row.until>now||Number.isSafeInteger(row.skip_before)&&row.skip_before>0&&(Number.isSafeInteger(source_at)?source_at<row.skip_before:unknown_source_blocks)))
}

/** Use the same target contract before freezing a draft and before sending.
 * Incoming message envelopes also carry context; those fields are not valid
 * publication coordinates and must be corrected by the caller, not dropped. */
export function assertTiebaActionTarget(kind,target){
  const allowed=kind==='tieba.reply'?['bar','thread_id','post_id','sub_reply_id','reply_uid','reply_profile_id','target_name','asset_ids','emotes','intent','mention','only_if_unanswered']:kind==='tieba.post'?['bar','title','asset_ids','video_asset_id','emotes','encrypt_replies','mention']:['tieba.sign','tieba.follow','tieba.unfollow'].includes(kind)?['bar']:null
  if(!allowed)throw new Error('未知贴吧发表操作')
  if(!isPlainObject(target)||Object.keys(target).some(key=>!allowed.includes(key)))throw new Error('动作包含未定义目标字段；'+kind+' 的target只允许 '+allowed.join('、')+'，不要复制来信的消息上下文字段')
  if(kind==='tieba.reply'){
    if(!target.post_id&&(target.sub_reply_id||target.reply_uid||target.reply_profile_id||target.target_name))
      throw new Error('回复他人必须有真实父楼坐标 post_id，未改发新楼。thread 返回的楼层 source_id 填 post_id，只有回复楼中楼才再填子评论 sub_reply_id。请核对后重试。')
    if(target.sub_reply_id&&String(target.post_id)===String(target.sub_reply_id))
      throw new Error('父楼ID不能当作子楼ID。回复该楼请只填 post_id 和 reply_uid。')
    if(Object.hasOwn(target,'only_if_unanswered')&&(target.only_if_unanswered!==true||!target.post_id||
      !target.reply_uid||target.sub_reply_id||target.reply_profile_id||target.mention))
      throw new Error('仅未回复时补发需要指定原帖、父楼和作者 UID，不支持子评论或主页引用')
  }
  if(kind==='tieba.reply'&&Object.hasOwn(target,'intent')&&!TIEBA_REPLY_INTENTS.includes(target.intent))throw new Error('贴吧回复intent只能为answer/chat/share/joke；未声明时请省略此字段')
  if(Object.hasOwn(target,'mention')){
    const mention=target.mention
    if(!isPlainObject(mention)||Object.keys(mention).length!==2||
      typeof mention.uid!=='string'||!(/^[1-9]\d{0,19}$/).test(mention.uid)||
      typeof mention.profile_id!=='string'||mention.profile_id.length>240||!(/^tb\.1\.[a-z0-9_.%-]+$/i).test(mention.profile_id))throw new Error('艾特需要真实账号的UID和主页标识')
    if(target.post_id||target.sub_reply_id||target.reply_uid||target.reply_profile_id||target.target_name)throw new Error('新楼艾特不能与楼中楼回复坐标混用')
  }
  if(kind==='tieba.post'&&Object.hasOwn(target,'encrypt_replies')&&target.encrypt_replies!==true)throw new Error('encrypt_replies 只接受 true')
  if(Object.hasOwn(target,'asset_ids')&&(!Array.isArray(target.asset_ids)||target.asset_ids.length>1||target.asset_ids.some(id=>typeof id!=='string'||!/^asset:[a-f0-9]{64}$/.test(id))))throw new Error('贴吧配图必须使用完整的原生asset_ref（asset:加64位哈希），最多一张；请从素材列表复制，不传裸哈希、路径或网址')
  if(Object.hasOwn(target,'video_asset_id')){
    if(typeof target.video_asset_id!=='string'||!/^asset:[a-f0-9]{64}$/.test(target.video_asset_id))throw new Error('贴吧视频仅接受主人登记的原生 MP4 素材编号')
    const titleLength=typeof target.title==='string'&&target.title.length<=160?[...target.title].length:0
    if(titleLength<5||titleLength>80||!target.title.isWellFormed()||target.title.trim()!==target.title||/[\0\r\n]/.test(target.title))throw new Error('贴吧视频标题须为5至80字，且不能包含换行或首尾空白')
    if(target.asset_ids?.length||target.emotes?.length||target.encrypt_replies)throw new Error('贴吧视频新帖不能附带图片、原生表情或加密回帖设置')
  }
}
