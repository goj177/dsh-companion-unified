import {nativeReadParameters,nativeReadDescription,nativeAutonomousPublicReadParameters} from './read-contracts.mjs'
import {compactNativeReadParameters} from './tool-schema-projection.mjs'
import {isPlainObject} from './contracts.mjs'
import {TIEBA_REPLY_INTENTS,TIEBA_REPLY_INTENT_GUIDE} from './tieba-target.mjs'

const platforms=new Set(['qq','tieba','bilibili'])
const tiebaTools=new Set(['companion_participation','companion_rounds'])
const common='统一社交动作。明确执行用mode=go，dry只预览；unknown不重发，以confirmed回执确认。'
const tiebaVideoGuide='本机主人明确要求发布本地 MP4 时，先用 companion_tieba_video_import 导入该文件，再用 tieba.post，target={bar,title,video_asset_id:asset_ref}。宿主用已绑定账号直接调用贴吧视频接口。视频尚在审核或没有确认回执时如实说明。'
const descriptions={
  qq:'QQ发送kind=qq.send、target.conversation_id=group:群号或private:QQ号、body正文。当前会话最终文字自动投递时，不用发送工具重复同一段。禁言qq.mute、解禁qq.unmute用target={conversation_id:"group:群号",member_uid:"完整成员QQ",duration_seconds:秒数}，body空；唯一允许群可省略群号，优先companion_read moderation_target解析本轮真实管理员指令，返回目标和时长；唯一近似昵称可用，重名才确认。未写时长使用默认值，解禁0；不从引用借管理权限。qq.profile仅在原设置授权下修改资料。',
  tieba:'贴吧私信kind=tieba.message，target={recipient_uid:"完整UID",conversation_id:"dm:同一UID"}，先direct_contacts/direct_messages读取；只回当前私信。新主题kind=tieba.post，target={bar,title}。设置允许且主题需要某位吧友参与时，可加target.mention={uid:"完整UID",profile_id:"已核实的主页portrait"}。主人明确授权在主题下新开一楼艾特时，用target.mention={uid:"完整UID",profile_id:"已核实的主页portrait"}，不带post_id。图片和真实艾特同楼时请用官网编辑器。系统核对目标UID和发表回读，不要手写@昵称或协议标记。自带表情用target.emotes=[名称]，收藏图用target.asset_ids=[asset_ref]；表情每条最多3个、收藏图最多1张；本轮已列出的可用候选可直接引用，其他表情先read emotes查名、其他收藏图先read images或expression list，可配正文、回帖或楼中楼单图，不写内部协议标记。kind=tieba.reply：评论主题、新开一楼用target={bar,thread_id}，不带post_id；回复具体楼层才带post_id，回复子评论再带sub_reply_id、reply_uid。从thread/sub_replies取得真实坐标，定位失败不改发新楼。主人明确在仍存在的父楼点名公开账号时，可带reply_profile_id=主页portrait，系统核验UID并生成引用，不伪造已删除子楼。签到tieba.sign、关注tieba.follow、取关tieba.unfollow仍受原平台权限限制。'+TIEBA_REPLY_INTENT_GUIDE,
  bilibili:'B站评论kind=bilibili.comment，target={object_id:"视频aid",object_type:"1"}；回复kind=bilibili.reply，target={object_id:"视频aid",object_type:"1",root_reply_id:"根评论ID",parent_reply_id:"被回复ID"}。ID均用完整字符串，object_type是数字字符串、不是video，坐标从真实读取取得。发动态kind=bilibili.dynamic，target={}，body完整正文；图片用已授权asset_ids。分享kind=bilibili.share，target={via:"qq",bvid,destination:"owner"|"group"|"both",score?,reason?}。私信回复用bilibili.reply、target.channel=dm，并保留真实recipient_uid、conversation_id；直播回复channel=live，保留room_id、reply_uid及存在的reply_dmid。点赞bilibili.like、投币bilibili.coin用真实bvid，仍受原平台权限限制。',
}
const incomingKinds={tieba:['tieba.reply','tieba.message'],bilibili:['bilibili.reply']}
function incomingActionKinds(profile,platform,available){
  if(!isPlainObject(profile)||Object.keys(profile).some(key=>key!=='action_kinds')||!Array.isArray(profile.action_kinds)||!profile.action_kinds.length||!incomingKinds[platform])return null
  const requested=profile.action_kinds
  if(new Set(requested).size!==requested.length||requested.some(kind=>typeof kind!=='string'||!incomingKinds[platform].includes(kind)||!available.includes(kind)))return null
  return available.filter(kind=>requested.includes(kind))
}
function incomingActionDescription(platform,kinds){
  const finish='mode=go执行，dry只预览；unknown不重发，confirmed回执才算确认。'
  if(platform==='bilibili')return '本轮仅bilibili.reply，回复已核验原对象和原位置。评论target照抄object_id/object_type/root_reply_id/parent_reply_id，ID用字符串、object_type是数字字符串而非video；评论可用target.asset_ids附共享表情包。dm保留channel/recipient_uid/conversation_id，live保留channel/room_id/reply_uid及已有reply_dmid。'+finish
  return '本轮只回应原对象和原位置。'+(kinds.includes('tieba.reply')?'tieba.reply：target照抄bar/thread_id/post_id及存在的sub_reply_id/reply_uid，不改发新楼；表情填target.emotes，收藏图片填target.asset_ids；表情每条最多3个、收藏图最多1张；已列出的可用候选直接引用，其他候选再查emotes/images。'+TIEBA_REPLY_INTENT_GUIDE:'')+(kinds.includes('tieba.message')?'tieba.message：target照抄recipient_uid/conversation_id=dm:同一UID，只回原私信，不公开发帖或联系其他人。':'')+finish
}

export function moduleToolPlatform(name){
  if(name.startsWith('qq_'))return 'qq'
  if(name.startsWith('companion_tieba_')||tiebaTools.has(name))return 'tieba'
  if(name==='companion_sharing')return 'bilibili'
}

function scopeUnboundChannelTools(tools,enabled){
  if(!enabled||enabled.size===platforms.size)return tools
  const readable=['system',...enabled]
  return tools.flatMap(tool=>{
    if(tool.name==='companion_read')return [{...tool,description:nativeReadDescription(readable),parameters:compactNativeReadParameters(nativeReadParameters(readable))}]
    if(tool.name!=='companion_action')return [tool]
    if(!enabled.size)return []
    const property=tool.parameters.properties.kind
    const kinds=property.enum.filter(kind=>enabled.has(kind.split('.')[0]))
    const description=common+[...enabled].map(platform=>descriptions[platform]).join(' ')+
      (enabled.has('tieba')&&tools.some(item=>item.name==='companion_tieba_video_import')?tiebaVideoGuide:'')
    return [{...tool,description,parameters:{...tool.parameters,properties:{...tool.parameters.properties,kind:{...property,enum:kinds}}}}]
  })
}

/** Presentation only: executors, guards, limits and receipts remain unchanged. */
export function scopeNativeToolDefinitions(tools,platform,profile,enabledChannels,publicReadPlatforms=[]){
  const enabled=Array.isArray(enabledChannels)?new Set(enabledChannels.filter(channel=>platforms.has(channel))):null
  tools=tools.filter(tool=>tool.name!=='companion_people_summary'||isPlainObject(profile)&&profile.people_maintenance===true)
  if(enabled)tools=tools.filter(tool=>{
    const dependency=moduleToolPlatform(tool.name)
    return !dependency||enabled.has(dependency)
  })
  if(!platforms.has(platform))return scopeUnboundChannelTools(tools,enabled)
  if(enabled&&!enabled.has(platform))return tools.filter(tool=>!['companion_read','companion_action'].includes(tool.name))
  const canImportVideo=platform==='tieba'&&tools.some(tool=>tool.name==='companion_tieba_video_import')
  return tools.filter(tool=>!(platform!=='qq'&&tool.name.startsWith('qq_'))&&!(platform!=='bilibili'&&tool.name==='companion_sharing')&&!(platform!=='tieba'&&['companion_participation','companion_tieba_signature','companion_tieba_reply_image','companion_tieba_post_queue','companion_tieba_video_import','companion_tieba_video_verify'].includes(tool.name))).map(tool=>{
    if(tool.name==='companion_read'){
      const publicRead=publicReadPlatforms.length?' 自主活动如确实需要其他平台的公开资料，先用 companion_channel_decision 为当前原事件保存 read，再用此工具列出的检索；搜索词只写能公开检索的主题。另行决定要行动时先保存 act，仍沿用当前原事件及原渠道。':''
      const origin=compactNativeReadParameters(nativeReadParameters(platform))
      return {...tool,description:nativeReadDescription(platform)+publicRead,parameters:nativeAutonomousPublicReadParameters(origin,publicReadPlatforms)}
    }
    if(tool.name==='companion_persona')return {...tool,parameters:{...tool.parameters,properties:{platform:{type:'string',enum:[platform]}}}}
    if(tool.name!=='companion_action'||!Array.isArray(tool.parameters?.properties?.kind?.enum))return tool
    const available=tool.parameters.properties.kind.enum.filter(kind=>kind.startsWith(platform+'.')),incoming=incomingActionKinds(profile,platform,available)
    const kinds=incoming??available,target=platform==='tieba'&&kinds.includes('tieba.reply')?{...tool.parameters.properties.target,type:'object',properties:{
      ...tool.parameters.properties.target?.properties,
      emotes:{type:'array',maxItems:3,items:{type:'string'},description:'贴吧自带表情，使用 emotes 查询返回的真实名称。'},
      asset_ids:{type:'array',maxItems:1,items:{type:'string',pattern:'^asset:[a-f0-9]{64}$'},description:'表情包或收藏图片，使用当前吧 images 查询返回的完整素材 ID。'},
      ...(canImportVideo&&!incoming?{video_asset_id:{type:'string',pattern:'^asset:[a-f0-9]{64}$',description:'仅限本机主人发布视频主题。填写已导入的单个 MP4 素材编号。'}}:{}),
      intent:{type:'string',enum:[...TIEBA_REPLY_INTENTS],description:'仅tieba.reply可选，填写在target内部；例如target:{bar,thread_id,intent:"chat"}。不可放companion_action顶层。'},
    }}:tool.parameters.properties.target
    return {...tool,description:incoming?incomingActionDescription(platform,incoming):common+descriptions[platform]+(canImportVideo?tiebaVideoGuide:''),parameters:{...tool.parameters,properties:{...tool.parameters.properties,kind:{...tool.parameters.properties.kind,enum:kinds},...(target?{target}:{})}}}
  })
}
