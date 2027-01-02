import {isPlainObject} from './contracts.mjs'
import {page,rawText,redactText} from './memory-rules.mjs'
import {validateModerationStateProof} from './qq-moderation.mjs'
import {validateTiebaSignStateProof} from './tieba-sign-state.mjs'
import {isCompletedShareIntent} from './sharing.mjs'
import {NativeStore} from './store.mjs'
import {createHash} from 'node:crypto'
import {accountSourceUid} from './source-context.mjs'
import {historyStart} from './history-window.mjs'
import {canonicalBar} from './tieba-atmosphere.mjs'

export const NATIVE_ACTION_RECALL_FIELDS=Object.freeze(['platform','kind','result','action_id','conversation','thread_id','post_id','parent_post_id','sub_reply_id','bar','title','object_id','object_type','bvid','root_reply_id','parent_reply_id','server_id','body_contains','after_ms','before_ms','include_draft','limit'])
export const NATIVE_TIEBA_SELF_RECALL_FIELDS=Object.freeze(['thread_id','post_id','peer_uid','bar','title','kind','body_contains','include_body','include_unseen','limit','after_ms','before_ms','offset','max_chars'])
const kinds=['qq.send','qq.recall','qq.profile','qq.mute','qq.unmute','tieba.post','tieba.reply','tieba.message','tieba.sign','tieba.follow','tieba.unfollow','bilibili.comment','bilibili.reply','bilibili.dynamic','bilibili.share','bilibili.like','bilibili.coin']
const results=['confirmed','pending','failed','draft','cancelled']
const labels={confirmed:'回执已确认',pending:'尚未确认',failed:'未完成',draft:'原稿未提交',cancelled:'已取消'}
const idPattern=/^[1-9]\d{0,159}$/
const serverIdPattern=/^-?[1-9]\d{0,159}$/
const bvidPattern=/^BV[A-Za-z0-9]{10}$/
const platformOfConversation={group:'qq',private:'qq',thread:'tieba',comment:'bilibili',live:'bilibili'}
const conversationPattern=/^(?:(?:group|private|dm|live):[1-9]\d{0,29}|thread:[1-9]\d{0,29}(?::[1-9]\d{0,29})?|comment:[1-9]\d{0,29}:[1-9]\d{0,29}:(?:0|[1-9]\d{0,29}))$/
const occurrence='COALESCE(a.confirmed_at,a.updated_at)'
const target=key=>`json_extract(a.target_json,'$.${key}')`
const receipt=key=>`json_extract(a.receipt_json,'$.${key}')`
const recalledBody=`CASE WHEN a.kind='tieba.post' AND a.status='confirmed' AND ${target('video_asset_id')} IS NOT NULL THEN ${target('title')} ELSE a.body END`
const thread=`COALESCE(${target('thread_id')},${receipt('thread_id')},${receipt('readback.thread_id')})`
const validTime=value=>Number.isSafeInteger(value)&&value>=0
const asId=value=>typeof value==='string'&&idPattern.test(value)?value:undefined
const asServerId=value=>typeof value==='string'&&serverIdPattern.test(value)&&value!=='-1'?value:undefined
const safeText=(value,limit)=>redactText(typeof value==='string'?value.slice(0,64000).toWellFormed():'').slice(0,limit).toWellFormed()

function validateArgs(args){
  if(!isPlainObject(args)||Object.keys(args).some(key=>!NATIVE_ACTION_RECALL_FIELDS.includes(key)))throw new Error('操作回忆含无效查询字段')
  const {kind,result,action_id,conversation,server_id,bvid,after_ms,before_ms,include_draft,limit=5}=args
  if(kind!==undefined&&!kinds.includes(kind)||result!==undefined&&!results.includes(result))throw new Error('操作类型或结果无效')
  if(action_id!==undefined&&(typeof action_id!=='string'||!/^action:[a-f0-9]{64}$/.test(action_id)))throw new Error('需要完整原生操作标识')
  if(conversation!==undefined&&(typeof conversation!=='string'||!conversationPattern.test(conversation)))throw new Error('需要准确会话坐标')
  if(server_id!==undefined&&!asServerId(server_id))throw new Error('需要完整服务器回执标识')
  if(bvid!==undefined&&(typeof bvid!=='string'||!bvidPattern.test(bvid)))throw new Error('需要完整BV号')
  if(after_ms!==undefined&&!validTime(after_ms)||before_ms!==undefined&&!validTime(before_ms)||after_ms!==undefined&&before_ms!==undefined&&after_ms>before_ms)throw new Error('操作时间范围无效')
  if(!Number.isSafeInteger(limit)||limit<1||limit>12)throw new Error('操作回忆 limit 必须是 1 至 12 的整数')
  if(include_draft!==undefined&&typeof include_draft!=='boolean')throw new Error('include_draft 必须为布尔值')
  const tiebaFields=['thread_id','post_id','parent_post_id','sub_reply_id','bar','title'],biliFields=['object_id','object_type','bvid','root_reply_id','parent_reply_id']
  for(const key of ['thread_id','post_id','parent_post_id','sub_reply_id','object_id','object_type','parent_reply_id'])if(args[key]!==undefined&&!asId(args[key]))throw new Error(key+'必须是完整数字字符串')
  if(args.root_reply_id!==undefined&&args.root_reply_id!=='0'&&!asId(args.root_reply_id))throw new Error('root_reply_id必须是完整数字字符串')
  for(const [key,max] of [['bar',120],['title',180],['body_contains',200]])if(args[key]!==undefined)rawText(args[key],key,max,true)
  const prefix=conversation?.split(':')[0]
  const platforms=new Set([args.platform,kind?.split('.')[0],platformOfConversation[prefix],tiebaFields.some(key=>args[key]!==undefined)?'tieba':undefined,biliFields.some(key=>args[key]!==undefined)?'bilibili':undefined].filter(key=>key!==undefined))
  if(platforms.size>1||args.platform!==undefined&&!['qq','tieba','bilibili'].includes(args.platform)||prefix==='dm'&&!platforms.size)throw new Error('请为查询坐标指定一致的平台')
  const [platform]=platforms
  if(prefix==='dm'&&!['tieba','bilibili'].includes(platform))throw new Error('私信会话需要准确的平台')
  if((include_draft===true||result==='draft')&&!action_id&&!conversation&&!args.thread_id&&!bvid&&!(args.object_id&&args.object_type)&&!(args.bar&&args.title))throw new Error('查看原稿需要明确的操作、会话、帖子、吧名和标题或视频坐标')
  return {platform,prefix,limit}
}

export function nativeActionConfirmation(store,action){
  const {status,kind,receipt:proof,confirmed_at,target}=action
  if(kind==='bilibili.share'&&isCompletedShareIntent(store,action))return 'verified_qq_deliveries'
  if(status!=='confirmed'||!validTime(confirmed_at))return null
  if(kind==='tieba.sign'||['qq.mute','qq.unmute'].includes(kind)){
    try{
      if(kind==='tieba.sign')validateTiebaSignStateProof(action,proof,{now:confirmed_at})
      else validateModerationStateProof(action,proof,{historical:true})
      return 'server_state_read'
    }catch{return null}
  }
  if(proof.source!=='server_receipt'||proof.accepted!==true||proof.rejected===true||proof.code!==undefined&&proof.code!==0||!asServerId(proof.server_id))return null
  if(action.platform==='tieba'&&proof.thread_id&&target.thread_id&&proof.thread_id!==target.thread_id)return null
  return proof.id_source==='exact_server_readback'&&proof.readback?.post_id===proof.server_id?'exact_server_readback':'server_receipt'
}

export function tiebaPublicationVisibilityFacts(kind,receipt){
  if(kind!=='tieba.post'&&kind!=='tieba.reply')return null
  // Neither the publishing receipt flag nor an authenticated readback proves
  // what another account can see. Keep the first as a platform hint only.
  return typeof receipt.visible==='boolean'?{platform_visibility_hint:receipt.visible}:{}
}

function actionText(action,limit){
  let value=action.body
  if(action.kind==='tieba.post'&&action.status==='confirmed'&&action.target.video_asset_id)value=action.target.title??''
  else if(action.kind==='qq.send'){
    const segments=action.target.segments
    if(!Array.isArray(segments))return {text:'',text_truncated:false}
    const media={image:'[图片]',record:'[语音]',voice:'[语音]',video:'[视频]',node:'[合并转发]',face:'[表情]',at:'[@提及]'}
    value=segments.map(segment=>segment?.type==='text'?segment.text:media[segment?.type]??'').join('')
  }
  return {text:safeText(value,limit),text_truncated:value.length>limit}
}

function projectAction(store,row,textLimit){
  const action={...row,target:JSON.parse(row.target_json),receipt:JSON.parse(row.receipt_json),metadata:JSON.parse(row.metadata_json),body:Buffer.from(row.raw_body).toString('utf8')}
  const {target,receipt,status,kind,metadata}=action
  const verified=nativeActionConfirmation(store,action)
  const rejected=receipt.source==='server_receipt'&&receipt.rejected===true||metadata.migrated===true&&receipt.explicit_server_rejection===true&&receipt.submitted===false
  let result='pending'
  if(verified)result='confirmed'
  else if(status==='draft'||status==='cancelled')result=status
  else if(['failed','blocked'].includes(status)&&(rejected||metadata.network_started!==true))result='failed'
  const thread_id=asId(target.thread_id??receipt.thread_id??receipt.readback?.thread_id),parent_post_id=asId(target.post_id),sub_reply_id=asId(target.sub_reply_id)
  const object_id=asId(target.object_id),object_type=asId(target.object_type),server_id=verified&&asServerId(receipt.server_id)
  const bvid=typeof target.bvid==='string'&&bvidPattern.test(target.bvid)?target.bvid:undefined
  const conversation=typeof target.conversation_id==='string'&&conversationPattern.test(target.conversation_id)?target.conversation_id:undefined
  const relationObserved=result==='pending'&&['bilibili.like','bilibili.coin'].includes(kind)&&receipt.source==='server_state_read'&&receipt.state_verified===true&&receipt.target_bvid===bvid&&receipt.kind===kind
  let status_label=labels[result]
  if(verified==='server_state_read'){
    status_label='官方已核对操作后的状态'
    if(kind==='tieba.sign')status_label=receipt.write_attempted?'官方核对为已签到':'官方核对为已签到，此次无需提交'
  }else if(relationObserved)status_label='官方已核对关系状态，此次操作暂无独立回执'
  else if(result==='failed')status_label=rejected?'平台明确拒绝':'未完成提交'
  const video=kind==='tieba.post'&&!!target.video_asset_id,followup_required=video&&!!verified&&receipt.followup_required===true
  if(followup_required)status_label='视频主题已确认，原稿正文或艾特仍待发表'
  const readback=verified==='exact_server_readback'&&receipt.readback?.thread_id===thread_id&&Number.isSafeInteger(receipt.readback.floor)&&receipt.readback.floor>0?{floor:receipt.readback.floor}:{}
  let url
  if(action.platform==='tieba'&&thread_id){
    const anchor=parent_post_id||(kind==='tieba.reply'?server_id:null)
    url='https://tieba.baidu.com/p/'+thread_id+(anchor?'?pid='+anchor:'')
  }else if(kind==='bilibili.dynamic'&&server_id)url='https://t.bilibili.com/'+server_id
  else if(object_type==='1'&&object_id)url='https://www.bilibili.com/video/av'+object_id
  else if(bvid)url='https://www.bilibili.com/video/'+bvid
  const visibility=verified?(tiebaPublicationVisibilityFacts(kind,receipt)??
    (typeof receipt.visible==='boolean'?{public_visible:receipt.visible}:verified==='exact_server_readback'?{public_visible:true}:{})):{}
  const stamp=metadata.created_at_is_import_time===true&&!validTime(metadata.source_created_at)?undefined:row.created_at
  const safeStatus=!verified&&['confirmed','completed'].includes(status)?'proof_missing':status
  // Only expose the known, locally generated diagnosis. Arbitrary transport errors
  // can contain remote text or private details and are deliberately excluded.
  const rootTargetError='帖子主题楼没有可用楼中楼，明确指定的目标不会改发新楼；评论帖子主题应不带post_id'
  const rootTargetFailure=kind==='tieba.reply'&&status==='blocked'&&metadata.network_started===false&&metadata.last_detail===rootTargetError
  return {
    action_id:row.id,platform:row.platform,kind,result,status_label,record_status:safeStatus,
    ...(rootTargetFailure?{failure_reason:rootTargetError,network_started:false,
      recovery_hint:'如主人要求评论主题，应先核对帖子和主楼，再以 target={bar,thread_id} 新建一楼；明确要求楼中楼时不得改发。原动作未提交，不会因等待自动修复。'}:{}),
    ...(stamp===undefined?{}:{created_at:stamp}),...(validTime(row.confirmed_at)&&verified?{confirmed_at:row.confirmed_at}:{}),
    ...(conversation?{conversation}:{}),...(target.bar?{bar:safeText(target.bar,120)}:{}),...(target.title?{title:safeText(target.title,180)}:{}),
    ...(thread_id?{thread_id}:{}),...(parent_post_id?{parent_post_id}:{}),...(sub_reply_id?{sub_reply_id}:{}),...readback,
    ...(object_id?{object_id,object_type}:{}),...(bvid?{bvid}:{}),...(asId(target.root_reply_id)?{root_reply_id:target.root_reply_id}:{}),...(asId(target.parent_reply_id)?{parent_reply_id:target.parent_reply_id}:{}),
    ...(server_id?{server_id}:{}),...(verified?{confirmation:verified}:{}),...visibility,
    ...(video?{media_type:'video',...(followup_required?{followup_required}:{})}:{}),
    ...(relationObserved?{state_verified:true}:{}),...(rejected&&Number.isSafeInteger(receipt.code)?{server_code:receipt.code}:{}),...(url?{url}:{}),...actionText(action,textLimit),
  }
}

function cachedAid(store,bvid){
  const rows=store.db.prepare("SELECT CASE WHEN json_type(value_json,'$.data.aid')='text' THEN json_extract(value_json,'$.data.aid') ELSE value_json -> '$.data.aid' END AS aid FROM cache_entries WHERE kind='bilibili.http' AND schema_id='companion.bilibili.http' AND schema_version=1 AND instr(key,':/x/web-interface/wbi/view:')>0 AND json_extract(value_json,'$.data.bvid')=?").all(bvid)
  const ids=new Set(rows.map(row=>asId(row.aid)).filter(Boolean))
  return ids.size===1?[...ids][0]:undefined
}

/** Owner-only, read-only projection of native action receipts and immutable drafts. */
export function readNativeActionRecall({store,args={},context={},home_workspace_id}={}){
  if(!(store instanceof NativeStore))throw new Error('操作回忆需要本机原生资料')
  if(!home_workspace_id||context.workspace_id!==home_workspace_id||context.platform!=='harness'||context.conversation_id!=='local-owner'||context.actor_uid!=='local-owner'||context.owner_authorized!==true||context.can_manage!==true||context.autonomous===true||context.memory_only===true||!context.session_id||typeof context.source_scope!=='string'||!context.source_scope.startsWith('user:'))throw new Error('操作回忆只在欧鲸鲸的家由本机主人直接查询')
  const {platform,prefix,limit}=validateArgs(args),conditions=[],params=[]
  const constrain=(condition,...values)=>{conditions.push(condition);params.push(...values)}
  const equal=(expression,value)=>{if(value!==undefined)constrain(expression+'=?',value)}
  constrain('a.kind IN ('+kinds.map(()=>'?').join(',')+')',...kinds)
  constrain("COALESCE(e.visibility,'owner')<>'secret' AND COALESCE(json_extract(a.metadata_json,'$.sharing.origin.visibility'),'owner')<>'secret'")
  if(!args.action_id&&!['private','dm'].includes(prefix))constrain(`a.kind<>'tieba.message' AND COALESCE(${target('channel')},'')<>'dm' AND COALESCE(${target('via')},'')<>'dm' AND COALESCE(${target('conversation_id')},'') NOT LIKE 'private:%' AND COALESCE(${target('conversation_id')},'') NOT LIKE 'dm:%'`)
  if(!args.include_draft&&args.result!=='draft'&&!args.action_id)constrain("a.status<>'draft'")
  equal('a.platform',platform)
  equal('a.kind',args.kind)
  equal('a.id',args.action_id)
  if(args.conversation!==undefined){
    const [,first,second,third]=args.conversation.split(':')
    if(prefix==='thread'){equal(thread,first);equal(target('post_id'),second)}
    else if(prefix==='comment'){equal(target('object_type'),first);equal(target('object_id'),second);equal(`COALESCE(${target('root_reply_id')},'0')`,third)}
    else if(prefix==='live')equal(target('room_id'),first)
    else equal(target('conversation_id'),args.conversation)
  }
  equal(thread,args.thread_id)
  equal(target('post_id'),args.parent_post_id)
  equal(target('sub_reply_id'),args.sub_reply_id)
  if(args.post_id!==undefined)constrain(`(${target('post_id')}=? OR ${receipt('server_id')}=?)`,args.post_id,args.post_id)
  for(const key of ['bar','title','object_id','object_type','parent_reply_id'])equal(target(key),args[key])
  equal(`COALESCE(${target('root_reply_id')},'0')`,args.root_reply_id)
  equal(receipt('server_id'),args.server_id)
  if(args.bvid!==undefined){
    const aid=cachedAid(store,args.bvid)
    if(aid)constrain(`(${target('bvid')}=? OR (${target('object_type')}='1' AND ${target('object_id')}=?))`,args.bvid,aid)
    else equal(target('bvid'),args.bvid)
  }
  if(args.body_contains!==undefined)constrain('instr(('+recalledBody+'),?)>0',args.body_contains)
  if(args.after_ms!==undefined)constrain(occurrence+'>=?',args.after_ms)
  if(args.before_ms!==undefined)constrain(occurrence+'<=?',args.before_ms)
  if(args.result==='draft'||args.result==='cancelled')equal('a.status',args.result)
  if(args.result==='confirmed')constrain("a.status IN ('confirmed','completed')")
  if(args.result==='failed')constrain("a.status IN ('failed','blocked')")
  if(args.result==='pending')constrain("a.status NOT IN ('draft','cancelled')")
  const query='SELECT a.id,a.platform,a.kind,a.status,a.target_json,CAST(a.body AS BLOB) raw_body,a.body_digest,a.request_digest,a.receipt_json,a.metadata_json,a.created_at,a.confirmed_at FROM actions a LEFT JOIN evidence e ON e.id=a.source_evidence_id WHERE '+conditions.join(' AND ')+' ORDER BY '+occurrence+' DESC,a.created_at DESC,a.id DESC'
  const items=[]
  let has_more=false
  for(const row of store.db.prepare(query).iterate(...params)){
    const item=projectAction(store,row,args.action_id?4000:600)
    if(args.result&&args.result!==item.result)continue
    if(items.length===limit){has_more=true;break}
    items.push(item)
  }
  return {source:'native_action_receipts',scope:'owner_local',items,has_more,model_calls:0}
}

const publicTiebaActionKinds=['tieba.post','tieba.reply']
const tiebaReceiptAt=`COALESCE(${receipt('readback.source_at')},a.confirmed_at)`
const meaningful=values=>values.filter(value=>value!==undefined&&value!==null&&value!=='')

function tiebaSelfReceiptItem(store,row,{account_uid,bar,peer_uid,include_body,offset,max_chars,peerHistory=false,unseen=false}){
  const coordinates=JSON.parse(row.target_json),proof=JSON.parse(row.receipt_json),readback=proof.readback??{}
  const prepared=JSON.parse(row.metadata_json)?.prepared_in
  if(prepared?.visibility==='secret'||prepared?.visibility==='conversation'&&/^(?:private|dm):/.test(prepared.conversation_id??''))return null
  const confirmation=nativeActionConfirmation(store,{...row,target:coordinates,receipt:proof})
  const threadIds=meaningful([coordinates.thread_id,proof.thread_id,readback.thread_id]),thread_id=asId(threadIds[0]),post_id=asId(proof.server_id)
  if(!confirmation||!thread_id||!post_id||threadIds.some(value=>value!==thread_id)||readback.post_id!=null&&readback.post_id!==post_id)return null
  const authors=meaningful([proof.account_uid,readback.author_uid])
  if(authors.some(value=>value!==account_uid))return null
  const parentIds=meaningful([coordinates.post_id,proof.parent_post_id,readback.parent_post_id]),parent_post_id=asId(parentIds[0])
  const subReplyIds=meaningful([coordinates.sub_reply_id,proof.parent_sub_reply_id,readback.parent_sub_reply_id]),parent_sub_reply_id=asId(subReplyIds[0])
  const hasRestrictionHint=[proof.visible,readback.visible].some(value=>value===false||value===0)
  if(parentIds.some(value=>value!==parent_post_id)||subReplyIds.some(value=>value!==parent_sub_reply_id)||
    parent_sub_reply_id&&!parent_post_id||post_id===parent_post_id||post_id===parent_sub_reply_id||hasRestrictionHint!==unseen)return null
  if(peerHistory&&(!meaningful([proof.thread_id,readback.thread_id]).length||
    parent_post_id&&!meaningful([proof.parent_post_id,readback.parent_post_id]).length||
    parent_sub_reply_id&&!meaningful([proof.parent_sub_reply_id,readback.parent_sub_reply_id]).length))return null
  if(!authors.length&&!store.db.prepare(`SELECT 1 FROM evidence WHERE platform='tieba' AND direction='out'
    AND visibility='public' AND confirmation='server_receipt' AND source_type='server_action' AND status='confirmed'
    AND actor_uid=? AND conversation_id=? AND source_message_id=? LIMIT 1`).get(account_uid,'thread:'+thread_id,post_id))return null
  let forum
  if(peerHistory&&!bar&&coordinates.bar===undefined)forum=''
  else try{forum=canonicalBar(coordinates.bar)}catch{return null}
  if(bar&&forum!==bar||!validTime(row.at))return null
  const verifiedRecipients=meaningful([proof.reply_uid,readback.reply_uid])
  if(row.kind==='tieba.reply'&&coordinates.mention?.uid&&coordinates.mention.uid===readback.mention_uid)verifiedRecipients.push(readback.mention_uid)
  const candidatePeer=asId(verifiedRecipients[0]),recipient=candidatePeer&&candidatePeer!==account_uid&&
    meaningful([...verifiedRecipients,coordinates.reply_uid]).every(value=>value===candidatePeer)?candidatePeer:undefined
  if(peer_uid&&recipient!==peer_uid)return null
  const body=Buffer.from(row.raw_body)
  if(createHash('sha256').update(body).digest('hex')!==row.body_digest||readback.body_sha256!==undefined&&readback.body_sha256!==row.body_digest)return null
  if(unseen)return {kind:row.kind,thread_id,at:row.at,result:'publication_visibility_unverified',platform_visibility_hint:false}
  const video=row.kind==='tieba.post'&&!!coordinates.video_asset_id
  const publishedText=include_body?(video?coordinates.title??'':body.toString('utf8')):undefined
  let bodyPage
  if(publishedText!==undefined){
    // Apply redaction before slicing so a credential cannot spill across pages.
    const {text,truncated,...paging}=page(safeText(publishedText,64000),{offset,max_chars:max_chars??600})
    bodyPage={text,text_truncated:truncated,
      ...(!peerHistory&&(truncated||offset!==undefined||max_chars!==undefined)?paging:{})}
  }
  const title=safeText(coordinates.title,180)
  const anchor=parent_post_id??(row.kind==='tieba.reply'?post_id:null)
  return {kind:row.kind,bar:safeText(forum,120),...(title?{title}:{}),thread_id,post_id,
    ...(parent_post_id?{parent_post_id}:{}),...(recipient?{peer_uid:recipient}:{}),at:row.at,confirmation,
    url:'https://tieba.baidu.com/p/'+thread_id+(anchor?'?pid='+anchor:''),...bodyPage,
    ...(video?{media_type:'video',...(proof.followup_required===true?{followup_required:true}:{})}:{}),
    ...(peerHistory?{parent_sub_reply_id:parent_sub_reply_id??null,total_chars:publishedText?.length??0}:{})}
}

function currentTiebaAccount(store,settings){
  const platform=store.getDocument(settings?.platform_document_ids?.tieba??'tieba')?.value
  return accountSourceUid(store,'tieba',platform?.account_entity_id)
}

function* iterateTiebaSelfReceipts({store,args={},account_uid,bar,through_at,recent=false,peers=false,peerHistory,priority_thread_id,priority_parent_id,before_at,unseen=false}){
  const {thread_id,post_id,peer_uid,title,kind,body_contains,include_body=false,after_ms,before_ms,offset,max_chars}=args
  const observedAuthor=`COALESCE(NULLIF(${receipt('account_uid')},''),NULLIF(${receipt('readback.author_uid')},''))`
  const observedRecipients=[receipt('reply_uid'),receipt('readback.reply_uid'),receipt('readback.mention_uid')]
  const since=Math.max(historyStart(store),after_ms??0)
  const conditions=["a.platform='tieba' AND a.kind IN ('tieba.post','tieba.reply') AND a.status='confirmed'",
    `${receipt('source')}='server_receipt' AND ${receipt('accepted')}=1`,
    unseen?`(${receipt('visible')}=0 OR ${receipt('readback.visible')}=0)`:`COALESCE(${receipt('visible')},1)<>0 AND COALESCE(${receipt('readback.visible')},1)<>0`,
    `COALESCE(${target('channel')},'comment')='comment' AND COALESCE(${target('visibility')},'public')='public'`,
    `COALESCE(${target('via')},'')<>'dm' AND COALESCE(${target('conversation_id')},'') NOT LIKE 'dm:%' AND COALESCE(${target('conversation_id')},'') NOT LIKE 'private:%'`,
    "COALESCE(json_extract(a.metadata_json,'$.sharing.origin.visibility'),'public')='public'",
    "NOT EXISTS (SELECT 1 FROM evidence src WHERE src.id=a.source_evidence_id AND src.visibility='secret')",
    `(${observedAuthor}=? OR ${observedAuthor} IS NULL)`,
    `${tiebaReceiptAt} BETWEEN ? AND ? AND a.confirmed_at<=?`]
  const params=[account_uid,since,Math.min(through_at,before_ms??through_at),through_at]
  const constrain=(sql,...values)=>{conditions.push(sql);params.push(...values)}
  if(unseen)constrain("NOT EXISTS (SELECT 1 FROM evidence src WHERE src.id=a.source_evidence_id AND src.visibility<>'public')")
  if(recent)constrain('a.confirmed_at>=?',since)
  if(peers)constrain(`a.kind='tieba.reply' AND (${observedRecipients.map(field=>`NULLIF(${field},'') IS NOT NULL`).join(' OR ')})`)
  if(thread_id)constrain(thread+'=?',thread_id)
  if(post_id)constrain(receipt('server_id')+'=?',post_id)
  // Match the first nonempty recipient in the same order as tiebaSelfReceiptItem.
  // That function still checks conflicting IDs, mention ownership and the receipt.
  if(peer_uid)constrain(`COALESCE(NULLIF(${observedRecipients[0]},''),NULLIF(${observedRecipients[1]},''),${observedRecipients[2]})=?`,peer_uid)
  if(title!==undefined)constrain(target('title')+'=?',title)
  if(kind)constrain('a.kind=?',kind)
  if(body_contains!==undefined)constrain('instr(('+recalledBody+'),?)>0',body_contains)
  if(before_at!==undefined)constrain(`${tiebaReceiptAt}<?`,before_at)
  const priority=priority_thread_id?`CASE WHEN ${thread}=? AND COALESCE(${target('post_id')},${receipt('parent_post_id')},${receipt('readback.parent_post_id')},'')=? THEN 0 ELSE 1 END,`:''
  if(priority)params.push(priority_thread_id,priority_parent_id??'')
  for(const row of store.db.prepare(`SELECT a.platform,a.kind,a.status,a.target_json,a.receipt_json,a.metadata_json,a.body_digest,
    CAST(a.body AS BLOB) raw_body,a.confirmed_at,${tiebaReceiptAt} at FROM actions a
    WHERE ${conditions.join(' AND ')} ORDER BY ${priority}at DESC,a.confirmed_at DESC,a.id DESC`).iterate(...params)){
    const item=tiebaSelfReceiptItem(store,row,{account_uid,bar,peer_uid,include_body,offset,max_chars,peerHistory,unseen})
    if(item&&(!peers||item.peer_uid))yield item
  }
}

/** Account-bound public publications for internal Tieba activity context. */
export function* nativeRecentTiebaSelfReceipts({store,bar,now,peers=false,after_ms=now-7*86400000}={}){
  if(!(store instanceof NativeStore)||!validTime(now))return
  const settings=store.getDocument('settings')?.value,account_uid=currentTiebaAccount(store,settings)
  if(!asId(account_uid)||settings?.memory?.enabled===false)return
  yield* iterateTiebaSelfReceipts({store,account_uid,bar:bar?canonicalBar(bar):undefined,through_at:now,recent:true,peers,args:{after_ms}})
}

export function* nativeTiebaPeerReplyReceipts({store,account_uid,peer_uid,bar,since_at,before_at,thread_id,parent_post_id}={}){
  if(!(store instanceof NativeStore)||!asId(account_uid)||!asId(peer_uid)||account_uid===peer_uid)return
  const settings=store.getDocument('settings')?.value
  if(currentTiebaAccount(store,settings)!==account_uid||settings?.memory?.enabled===false)return
  yield* iterateTiebaSelfReceipts({store,account_uid,bar,through_at:store.now(),before_at,peerHistory:true,
    priority_thread_id:thread_id,priority_parent_id:parent_post_id,args:{peer_uid,kind:'tieba.reply',after_ms:since_at,include_body:true}})
}

/** Read a bounded portion of this Tieba account's own publication history. The caller must bind it to a current authorized task. */
export function readNativeTiebaSelfRecall({store,args={},account_uid,bar,through_at}={}){
  if(!(store instanceof NativeStore)||!asId(account_uid))throw new Error('缺少当前贴吧账号和活动时间')
  through_at??=store.now()
  if(!validTime(through_at))throw new Error('缺少有效的本轮活动时间')
  const settings=store.getDocument('settings')?.value
  if(currentTiebaAccount(store,settings)!==account_uid)throw new Error('当前活动账号与贴吧资料绑定不一致')
  if(!isPlainObject(args)||Object.keys(args).some(key=>!NATIVE_TIEBA_SELF_RECALL_FIELDS.includes(key)))throw new Error('贴吧已确认发表回忆含无效字段')
  const {thread_id,post_id,peer_uid,title,kind,body_contains,include_body=false,include_unseen=false,limit=5,after_ms,before_ms,offset,max_chars}=args
  if(!thread_id&&!post_id&&!peer_uid&&!(args.bar&&title))throw new Error('请指定帖子、已发表楼层、真实交谈对象 UID，或吧名和完整标题')
  if(![thread_id,post_id,peer_uid].every(value=>value===undefined||asId(value)))throw new Error('帖子和 UID 必须使用完整数字字符串')
  if(kind!==undefined&&!publicTiebaActionKinds.includes(kind)||typeof include_body!=='boolean'||typeof include_unseen!=='boolean'||!Number.isSafeInteger(limit)||limit<1||limit>12)throw new Error('贴吧已确认发表回忆的类型或数量无效')
  if(offset!==undefined||max_chars!==undefined){
    if(!include_body||!(post_id||thread_id&&kind==='tieba.post'))throw new Error('翻页请指定已发表楼层，或用帖号和 tieba.post 精确选择主题，并开启 include_body')
    if(offset!==undefined&&!validTime(offset)||max_chars!==undefined&&(!Number.isSafeInteger(max_chars)||max_chars<1||max_chars>1800))throw new Error('正文翻页范围无效')
  }
  if(include_unseen&&body_contains!==undefined)throw new Error('可见性未核验的回执只提供状态，不能搜索正文')
  if(after_ms!==undefined&&!validTime(after_ms)||before_ms!==undefined&&!validTime(before_ms)||after_ms!==undefined&&before_ms!==undefined&&after_ms>before_ms)throw new Error('操作时间范围无效')
  if(title!==undefined)rawText(title,'标题',180,true)
  if(body_contains!==undefined)rawText(body_contains,'正文片段',200,true)
  const requested=bar===undefined?undefined:canonicalBar(bar),selected=args.bar===undefined?undefined:canonicalBar(args.bar)
  if(requested&&selected&&selected!==requested)throw new Error('目标贴吧超出本轮范围')
  const response={source:'native_tieba_public_receipts',items:[],has_more:false,model_calls:0}
  if(include_unseen)response.unseen=[]
  if(settings?.memory?.enabled===false)return response
  const options={store,args,account_uid,bar:requested??selected,through_at}
  for(const item of iterateTiebaSelfReceipts(options)){
    if(response.items.length===limit){response.has_more=true;break}
    response.items.push(item)
  }
  if(include_unseen)for(const item of iterateTiebaSelfReceipts({...options,unseen:true})){
    response.unseen.push(item)
    if(response.unseen.length===limit)break
  }
  return response
}
