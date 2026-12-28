import { randomUUID,createHash } from 'node:crypto'
import { NativeStore } from './store.mjs'
import { nativeModuleActivationEnabled,nativeModuleEnabled,nativeModuleInstalled } from './channel-modules.mjs'
import { NativeOutbox } from './outbox.mjs'
import { NativeMemoryRuntime } from './memory-runtime.mjs'
import {nativeMemorySourceReadPolicy} from './memory-provenance.mjs'
import {historyStart,inHistoryWindow} from './history-window.mjs'
import { NativeQQTransport } from './qq-transport.mjs'
import { NativeQQOfficialLogin, NativeQQOfficialTransport, officialQQAlias, officialQQId, QQ_OFFICIAL_TEXT_BYTES } from './qq-official.mjs'
import { NativeQQMedia } from './qq-media.mjs'
import {NativeQQModeration,matchQQMembers} from './qq-moderation.mjs'
import {NativeQQParticipation} from './qq-participation.mjs'
import {isQQDrawingRequest,qqDrawingTextIsPrivate} from './qq-drawing.mjs'
import {parseQQPublicationCommand,qqPublicationMatches} from './qq-publication.mjs'
import {shareDeliveryCapability} from './sharing.mjs'
import { isPlainObject,validateJson,stringifyJson } from './contracts.mjs'
import { redactText } from './memory-rules.mjs'
import { shanghaiTime } from '../policy.mjs'
import { configuredProactiveQQContact,dmAllowed,groupAllowed,sanitizeNickname,wrapUserMessage,RESTRICTED_PREFIX } from './protocol/chat.js'
import { parseMessage,parseCqString,segmentText } from './protocol/cq.js'
import {isManagedExpressionAsset} from './expression-visual.mjs'
import {pendingTopicReference} from './continuity.mjs'
import {nativeStanceContinuity} from './stance-continuity.mjs'
import {recordNativeReplyFeedback} from './reply-feedback.mjs'
import {workflowInboundEvent} from './workflow-events.mjs'

const hash=value=>createHash('sha256').update(value).digest('hex')
const workflowBlocked=message=>Object.assign(new Error(message),{code:'qq_workflow_blocked',native_action_outcome:'blocked'})
const fields=(value,keys)=>{if(!isPlainObject(value)||Object.keys(value).some(key=>!keys.includes(key)))throw new Error('原生QQ参数包含未知字段')}
const text=(value,name,max=16000)=>{if(typeof value!=='string'||!value.isWellFormed()||value.length>max)throw new Error(name+'文本无效');return value}
const uid=(value,name='QQ号')=>{if(typeof value==='number'){if(!Number.isSafeInteger(value))throw new Error(name+'必须为精确字符串');value=String(value)}if(typeof value!=='string'||!/^\d+$/.test(value)||BigInt(value)<=0n)throw new Error(name+'无效');return value}
const messageId=value=>{if(typeof value==='number'){if(!Number.isSafeInteger(value))throw new Error('消息ID必须为精确字符串');value=String(value)}if(typeof value!=='string'||!/^[-]?\d+$/.test(value)||BigInt(value)===0n)throw new Error('消息ID无效');return value}
const chatOf=value=>{const match=/^(private|group):([1-9]\d*)$/.exec(value??'');if(!match)throw new Error('QQ会话必须为private:<UID>或group:<UID>');return {kind:match[1],id:match[2],conversation_id:value}}
const json=value=>stringifyJson(validateJson(value))
const sidOf=value=>value?.agent?.session?.header?.id??value?.agent?.session?.id??value?.session?.header?.id??value?.session?.id??value?.header?.id??value?.id??''
const SELECT='SELECT actions.*,CAST(body AS BLOB) AS raw_body FROM actions'
const rowOf=row=>row?{...row,body:Buffer.from(row.raw_body).toString('utf8'),target:JSON.parse(row.target_json),metadata:JSON.parse(row.metadata_json)}:null
const textOf=content=>typeof content==='string'?content:Array.isArray(content)?content.filter(block=>block?.type==='text'&&typeof block.text==='string').map(block=>block.text).join('\n'):''
function qqModelReply(value){
  // Providers occasionally put reasoning inside a public text block.
  const markers=/<\s*(\/?)\s*(?:think|thinking|analysis|reasoning|scratchpad)(?:\s+[^<>]*)?\s*>/gi
  let visible='',offset=0,depth=0
  for(const match of value.matchAll(markers)){
    if(!match[1]){
      if(!depth)visible+=value.slice(offset,match.index)
      depth++
    }else if(depth)depth--
    else visible='' // A closing-only marker ends reasoning that started outside this block.
    offset=match.index+match[0].length
  }
  if(!depth)visible+=value.slice(offset)
  const reply=visible.trim()
  const sections=reply.normalize('NFKC').split('\n').map(line=>line.trim().replace(/^(?:[#>*_]+\s*|\d+[.、]\s*)+/u,''))
  const drafting=sections.some(line=>/^(?:回复方向|回应思路|草稿|拟稿|我的回复应该|可以抓的槽点)(?:\s*[:：]|$)/u.test(line))
  const analysis=sections.some(line=>/^(?:我(?:还)?需要(?:先)?(?:判断|分析|确认)|(?:先)?判断这条消息|(?:之前|前面)的?对话(?:脉络|背景))/u.test(line))
  const planning=sections.some(line=>/^(?:最终回复(?:就用|就按|采用|可以|应该)|回复就用这(?:个|版))/u.test(line))
  // Require separate signs of a drafting process for unmarked text. An
  // ordinary answer or user-requested draft can legitimately use those words.
  return drafting&&(analysis||planning)||analysis&&planning?'':reply
}
function qqDeliveryReport(value){
  const line=value.normalize('NFKC').replace(/\s+/gu,'')
  return /(?:当前QQ来源(?:仅可|只允许)问答|本轮QQ最终文字由同一会话自动投递|发送权限受限被拒绝|当前会话的普通文字会自动投递)/iu.test(line)||
    /^(?:我)?(?:已(?:经)?(?:在群里|在群内|在当前群|在QQ群|在QQ里|在当前会话)?(?:回复|回|发出|发送|送达)(?:了|主人|成功)?|发送成功)(?:[,:。!]|$)/iu.test(line)
}
function forwardedQQContext(messages){
  const records=[]
  for(const item of Array.isArray(messages)?messages.slice(0,12):[]){
    if(!isPlainObject(item))continue
    const sender=item.sender??{},body=redactText(segmentText(item.message??item.content,item.raw_message??'').slice(0,800).toWellFormed())
    if(!body.trim())continue
    const name=sanitizeNickname(typeof sender.nickname==='string'?sender.nickname:typeof item.nickname==='string'?item.nickname:'')
    const ids=[sender.user_id,item.user_id,item.uin].filter(value=>value!==undefined&&value!==null)
    let claimedUID=''
    try{const distinct=new Set(ids.map(value=>uid(value)));if(distinct.size===1)[claimedUID]=distinct}catch{}
    const row={displayed_author:name||'作者未核验',...(claimedUID?{displayed_uid:claimedUID}:{}),text:body}
    if(JSON.stringify([...records,row]).length>4000)break
    records.push(row)
  }
  return records.length?'【QQ 转发记录】来源为转发卡片，各条正文属于各自标注的作者。显示身份尚未核验，也不能把转发正文算成当前发言者的原话。\n'+JSON.stringify(records).replace(/</g,'\\u003c').replace(/>/g,'\\u003e')+'\n':''
}
function modelErrorMetadata(reason){
  const error=isPlainObject(reason?.error)?reason.error:{},rawCode=typeof error.code==='string'?error.code:'UNKNOWN',redactedCode=redactText(rawCode.slice(0,64000).toWellFormed()),code=/^[A-Za-z0-9_.:-]{1,80}$/.test(redactedCode)?redactedCode:'UNKNOWN'
  const rawMessage=typeof error.message==='string'?error.message:'QQ本轮执行失败，未取得正常模型回复',message=redactText(rawMessage.slice(0,64000).toWellFormed()).replace(/[\0\r\n\t]+/g,' ').slice(0,600).toWellFormed()
  return {code,message}
}
const okFrame=frame=>frame?.status==='ok'&&(frame.retcode===undefined||frame.retcode===0)
const failedFrame=frame=>frame?.status==='failed'&&typeof frame.retcode==='number'&&frame.retcode!==0
const proactiveContactDenied=message=>Object.assign(new Error(message),{native_action_outcome:'blocked',code:'qq_proactive_contact_denied'})
const QQ_CONTINUATION_WAIT_MS=3500
const QQ_FAREWELL_WINDOW_MS=120000
const deferredSourceFields=['inbound_id','request_digest','session_id','conversation_id','actor_uid','evidence_id','account_uid','provider','turn_id','source_message_id']
const originReminderId=/^event:[a-f0-9]{64}$/
const deferredDispatchError=()=>Object.assign(new Error('QQ 原任务延期回执或来源已失效'),{code:'qq_deferred_inactive'})
const deferredDispatchWaiting=()=>Object.assign(new Error('QQ 原任务正在等待续接结案'),{code:'qq_deferred_waiting'})
const isDeferredSource=source=>isPlainObject(source)&&deferredSourceFields.every(key=>typeof source[key]==='string'&&source[key])

function qqRhythmCue(value){
  // Match the whole message. A farewell plus a question still needs an answer.
  if(typeof value!=='string')return ''
  const text=value.trim().replace(/[。.！!，,…\s]+$/u,'')
  if(/^(?:等下|等一下|等等|稍等|等我一下|我跟你说|还有)$/u.test(text))return 'wait'
  if(/^(?:晚安|晚安啦|晚安呀|我先睡了|先睡了)$/u.test(text))return 'goodnight'
  if(/^(?:拜拜|拜拜啦|再见|下次聊|回头聊|明天见)$/u.test(text))return 'goodbye'
  return ''
}
const ONEBOT_TEXT_CHARS=1500
const textLength=value=>value.length
function qqTextBoundary(value,limit,measure){
  let size=0,offset=0
  for(const character of value){
    size+=measure(character)
    if(size>limit)break
    offset+=character.length
  }
  return offset
}
export function splitQQText(value,max_chars=ONEBOT_TEXT_CHARS,measure=textLength){
  if(typeof value!=='string'||!Number.isSafeInteger(max_chars)||max_chars<2||max_chars>10000)throw new Error('QQ分段预算无效')
  const parts=[];let remaining=value
  while(measure(remaining)>max_chars){let end=qqTextBoundary(remaining,max_chars,measure);if(!end)throw new Error('QQ分段预算不足');const head=remaining.slice(0,end),boundary=Math.max(...['。','！','？','!','?','\n','；'].map(mark=>head.lastIndexOf(mark)));if(boundary>=Math.floor(end*0.6))end=boundary+1;parts.push(remaining.slice(0,end));remaining=remaining.slice(end)}
  if(remaining)parts.push(remaining);return parts
}

const qqSentences=new Intl.Segmenter('zh',{granularity:'sentence'})
const replyClosers=new Map([['“','”'],['‘','’'],['「','」'],['『','』'],['（','）'],['(',')'],['"','"']])
function splitQQFinalReply(value){
  if(value.length>320||/[`\[\]<>]|https?:\/\/|\bwww\.|(?:^|\n)[^\S\n]*(?:\d+[.、)]|[-*+#|])|[\w.+-]+@[\w.-]+/iu.test(value))return [value]
  const parts=[],unclosed=[]
  let pending=''
  for(const {segment} of qqSentences.segment(value)){
    pending+=segment
    for(const mark of segment.match(/[“”‘’「」『』（）()"]/gu)??[]){
      if(unclosed.at(-1)===mark)unclosed.pop()
      else if(replyClosers.has(mark))unclosed.push(replyClosers.get(mark))
    }
    if(unclosed.length)continue
    if(/[\p{L}\p{N}\p{Extended_Pictographic}]/u.test(pending))parts.push(pending)
    else if(parts.length)parts[parts.length-1]+=pending
    else continue
    pending=''
  }
  if(unclosed.length||parts.length<2)return [value]
  if(pending)parts[parts.length-1]+=pending
  return parts.length<=3?parts:[parts[0],parts[1],parts.slice(2).join('')]
}

/** One native QQ channel. Session creation/resume/prompting are host ports; all
 * durable bindings, delivery intents, quotas and history use NativeStore. */
export class NativeQQ {
  constructor(options={}){
    fields(options,['store','session_controller','memory_runtime','assets','credentials','connection_factory','now','document_id','activity_document_id','call_timeout_ms','download','transcriber','card_renderer','command_handler','logger','before_send','money_budget','local_moderation_source','verify_self_action_text','channel_workflow'])
    if(!(options.store instanceof NativeStore))throw new Error('NativeQQ必须显式使用NativeStore')
    if(!(options.memory_runtime instanceof NativeMemoryRuntime)||options.memory_runtime.store!==options.store)throw new Error('QQ必须使用同库原生记忆宿主入口')
    if(!options.session_controller||['create','resume','prompt'].some(key=>typeof options.session_controller[key]!=='function'))throw new Error('QQ需要显式session_controller create/resume/prompt')
    if(options.credentials!==undefined&&typeof options.credentials!=='function')throw new Error('credentials必须为显式私密资源回调')
    if(options.before_send!==undefined&&typeof options.before_send!=='function')throw new Error('before_send必须为可信同步发送闸')
    if(options.channel_workflow!==undefined&&(!isPlainObject(options.channel_workflow)||
      ['enabled','decide','authorize','bindAction','assertAction'].some(key=>typeof options.channel_workflow[key]!=='function')))
      throw new Error('QQ渠道工作流需要完整的可信同步接口')
    const activityHooks=['isControlledActivity','activityScope']
    if(activityHooks.some(key=>options.channel_workflow?.[key]!==undefined)&&
      activityHooks.some(key=>typeof options.channel_workflow[key]!=='function'))throw new Error('QQ自主活动工作流需要完整的可信同步接口')
    const {originReminderSource,originToolSource,deferred}=options.channel_workflow??{}
    if([originReminderSource,originToolSource,deferred].some(callback=>callback!==undefined)&&
      (typeof deferred!=='function'||[originReminderSource,originToolSource].every(callback=>callback===undefined)||
       [originReminderSource,originToolSource].some(callback=>callback!==undefined&&typeof callback!=='function')))
      throw new Error('QQ 原任务续接需要完整的可信同步接口')
    this.store=options.store;this.sessions=options.session_controller;this.memory=options.memory_runtime;this.now=options.now??this.store.now
    this.document_id=options.document_id??'qq';this.activity_document_id=options.activity_document_id??'activity';this.credentials=options.credentials;this.connection_factory=options.connection_factory??(config=>new NativeQQTransport(config))
    this.call_timeout_ms=options.call_timeout_ms??30000;this.logger=options.logger;this.command_handler=options.command_handler;this.before_send=options.before_send;if(options.local_moderation_source!==undefined&&typeof options.local_moderation_source!=='function')throw new Error('local_moderation_source必须为可信宿主函数');this.local_moderation_source=options.local_moderation_source
    this.money=options.money_budget;if(this.money&&this.money.store!==this.store)throw new Error('费用预算必须同库');
    if(options.verify_self_action_text!==undefined&&typeof options.verify_self_action_text!=='function')throw new Error('自述核验需要可信本机回调')
    this.verify_self_action_text=options.verify_self_action_text
    this.channel_workflow=options.channel_workflow
    this.media=new NativeQQMedia({store:this.store,assets:options.assets,download:options.download,transcriber:options.transcriber,card_renderer:options.card_renderer})
    this.outbox=new NativeOutbox({store:this.store,now:this.now});this.moderation=new NativeQQModeration(this);this.participation=new NativeQQParticipation(this);this.connection=null;this.self_uid='';this.last_error='';this.started=false;this.ready_sessions=new Set();this.creating=new Map();this.chains=new Map();this.dispatching=new Map();this.turns=new Map();this.pending_sends=new Map();this.send_chains=new Map();this.event_chains=new Map();this.timers=new Set();this.inbound_waits=new Map();this.account_mismatch=false
    this.connectionState=null
    this.officialLogin=new NativeQQOfficialLogin({now:this.now,check:()=>this._assertModuleInstalled(),save:credential=>this._saveOfficialLogin(credential)})
  }
  _now(){const value=this.now();if(!Number.isSafeInteger(value)||value<0)throw new Error('QQ时钟无效');return value}
  settings(){const doc=this.store.getDocument(this.document_id);if(!doc||doc.type!=='platform_settings'||doc.value.platform!=='qq')throw new Error('原生QQ设置尚未配置');return doc.value}
  moduleEnabled(){return nativeModuleEnabled(this.store,'qq')}
  _assertModuleInstalled(){if(!nativeModuleInstalled(this.store,'qq'))throw new Error('QQ模块尚未安装')}
  _assertModuleEnabled(){if(!this.moduleEnabled())throw Object.assign(new Error('QQ通道当前关闭'),{code:'qq_channel_disabled'})}
  provider(){return this.settings().qq?.transport?.provider??'onebot'}
  replyTextBudget(){
    return this.provider()==='official'
      ?{limit:QQ_OFFICIAL_TEXT_BYTES,measure:Buffer.byteLength,label:QQ_OFFICIAL_TEXT_BYTES+' 个 UTF-8 字节（纯汉字约 '+Math.floor(QQ_OFFICIAL_TEXT_BYTES/3)+' 字）'}
      :{limit:ONEBOT_TEXT_CHARS,measure:textLength,label:ONEBOT_TEXT_CHARS+' 个字符'}
  }
  fitReplyText(value){
    const {limit,measure}=this.replyTextBudget()
    if(measure(value)<=limit)return value
    const suffix='…',end=qqTextBoundary(value,limit-measure(suffix),measure)
    const head=value.slice(0,end).trimEnd()
    const sentence=Math.max(...['。','！','？','!','?','\n','；'].map(mark=>head.lastIndexOf(mark)))
    return (sentence>=Math.floor(head.length*0.7)?head.slice(0,sentence+1).trimEnd():head)+suffix
  }
  _updateSettings(update){
    const doc=this.store.getDocument(this.document_id)
    this.store.putDocument({id:doc.id,type:doc.type,expected_revision:doc.revision,value:update(doc.value)})
  }
  _saveOfficialLogin({appId,appSecret,userOpenid}){
    this._assertModuleInstalled()
    if(typeof this.credentials?.save!=='function')throw new Error('本机登录凭据保存入口不可用')
    const credential_ref='qq-official:'+randomUUID(),owner_uid=userOpenid?officialQQAlias(appId,'user',userOpenid):''
    this.credentials.save(credential_ref,{app_secret:appSecret})
    this.store.transaction(()=>{
      const owners=new Set(this.store.listPlatformIdentities({role:'owner',limit:1000}).map(row=>row.entity_id))
      const prior=this.settings().qq?.official?.owner_uid
      if(prior&&prior!==owner_uid){
        const old=this.store.getPlatformIdentity('qq',prior)
        if(old?.role==='owner'&&old.metadata.official_qr_owner===true)
          this.store.upsertPlatformIdentity({namespace:'qq',platform_uid:prior,role:'person',metadata:{...old.metadata,official_qr_owner:false}})
      }
      if(owner_uid){
        const known=this.store.getPlatformIdentity('qq',owner_uid)
        const entity_id=owners.size===1?[...owners][0]:known?.entity_id
        this.store.upsertPlatformIdentity({namespace:'qq',platform_uid:owner_uid,role:'owner',...(entity_id?{entity_id}:{}),metadata:{...known?.metadata,official_qr_owner:true}})
      }
      this._updateSettings(value=>({...value,enabled:nativeModuleActivationEnabled(this.store,'qq')||value.enabled,qq:{...value.qq,official:{app_id:appId,credential_ref,...(owner_uid?{owner_uid}:{})},transport:{...value.qq?.transport,provider:'official'}}}))
    })
  }
  _currentChat(conversation_id){
    const {kind,id}=chatOf(conversation_id)
    if(this.provider()!=='official')return !officialQQId(id)
    return this.connectionProvider==='official'&&this.connection?.appId===this.settings().qq?.official?.app_id&&this.connection?.read(id)?.kind===(kind==='private'?'user':'group')
  }
  ownerUid(){
    if(this.provider()==='official')return this.settings().qq?.official?.owner_uid??''
    const config=this.store.getDocument(this.activity_document_id)?.value.qq,legacy=this.settings().qq?.access?.admin_uids??[]
    if(Object.hasOwn(config??{},'owner_conversation'))return /^private:([1-9]\d{0,19})$/.exec(config.owner_conversation)?.[1]??''
    return legacy.length===1?legacy[0]:''
  }
  _policy(){const cfg=this.settings().qq??{},access=cfg.access??{},owner=this.ownerUid();return {dmPolicy:access.dm_policy??'disabled',groupPolicy:access.group_policy??'disabled',allowFrom:[...(access.allowed_private_uids??[]),...(owner?[owner]:[])],groupAllowFrom:access.allowed_group_uids??[],adminUsers:owner?[owner]:[],allowAllUsers:access.allow_all_users===true,requireMention:access.require_mention!==false}}
  moderationGroups(){const policy=this._policy();return policy.groupPolicy==='allowlist'?policy.groupAllowFrom:[]}
  allowsModerationGroup(conversation_id){return this.provider()==='onebot'&&/^group:[1-9]\d{0,19}$/.test(conversation_id??'')&&groupAllowed(conversation_id.slice(6),this._policy())}
  _event(name,{conversation_id='',actor_uid='',text:body='',status='recorded',metadata={},source_at=this._now(),visibility='owner'}={}){
    return this.store.appendJournalEvent({event_key:'qq:'+name+':'+randomUUID(),event_type:name==='incoming'?'interaction':'log',platform:'qq',conversation_id,actor_uid,direction:'internal',status,visibility,text:redactText(body),source_at,source_type:'native_qq',metadata:{event_name:'qq.'+name,...metadata}})
  }
  _log(message){this.last_error=redactText(String(message)).slice(0,500);try{this.logger?.warn?.(this.last_error)}catch{}}
  async start(){
    this.store._write();if(this.started)return this.status()
    if(!this.moduleEnabled())return this.status()
    const doc=this.settings()
    this.outbox.expire({platform:'qq'})
    for(const row of this.store.db.prepare(SELECT+" WHERE platform='qq' AND kind='qq.session' AND status IN ('queued','running')").all().map(rowOf)){
      if((await this.sessions.status?.({session_id:row.target.session_id}))?.busy!==true)this._updateJob(row.id,'unknown',{last_error:'原自主会话未被宿主确认仍在运行，不自动重放'})
    }
    const transport=doc.qq?.transport??{},mode=transport.mode??'reverse',provider=transport.provider??'onebot'
    let connection
    const log=(level,message)=>{if(this.connection===connection&&['warn','error'].includes(level))this._log(message)}
    if(provider==='official'){
      const official=doc.qq?.official,secret=official&&this.credentials?await this.credentials(official.credential_ref):null
      if(!this.moduleEnabled())return this.status()
      if(!secret?.app_secret)throw new Error('请先扫码绑定官方QQ机器人')
      connection=new NativeQQOfficialTransport({store:this.store,app_id:official.app_id,app_secret:secret.app_secret,now:this.now,log,enabled:()=>this.moduleEnabled()})
    }else{
    if(mode==='forward'){const url=new URL(transport.url);if(!['ws:','wss:'].includes(url.protocol)||url.username||url.password||[...url.searchParams.keys()].some(key=>/token|secret|password|auth|key/i.test(key)))throw new Error('QQ连接地址必须为无凭据的WS/WSS资源')}
    const ref=transport.credential_ref??doc.credential_ref,secret=ref&&this.credentials?await this.credentials(ref):{}
    if(!this.moduleEnabled())return this.status()
    const token=secret?.access_token??'';if(typeof token!=='string')throw new Error('QQ私密资源必须返回access_token文本')
    if(mode==='reverse'&&!token)throw new Error('QQ反向连接必须绑定非空访问凭据')
    connection=this.connection_factory({mode,url:transport.url,host:transport.host??'127.0.0.1',port:transport.port??8643,accessToken:token,
      callTimeoutMs:this.call_timeout_ms,reconnectMaxAttempts:transport.reconnect_max_attempts??100,enabled:()=>this.moduleEnabled(),log:(level,message)=>log(level,token?String(message).split(token).join('[已隐藏]'):message)})
    }
    this.connection=connection
    this.connectionProvider=provider
    this.last_error=''
    const current=()=>this.moduleEnabled()&&this.connection===connection&&this.provider()===provider&&(provider==='onebot'||connection.appId===this.settings().qq?.official?.app_id)
    connection.onMessage=frame=>current()?this.receive(frame):{accepted:false,reason:'connection_changed'}
    connection.onMeta=async frame=>{
      if(!current()||!connection.connected)return
      const link=this.connectionState
      if(frame.self_id)await this._learnSelf(frame.self_id)
      if(provider!=='onebot'||frame.meta_event_type!=='heartbeat'||!this._currentLink(link)||typeof frame.status?.online!=='boolean')return
      const returned=link.online===false&&frame.status.online===true
      this._recordBridgeAccount(link,frame.status.online)
      if(returned){
        await link.check?.catch(()=>{})
        if(this._currentLink(link))await this._connected(connection)
      }
    }
    connection.onStatus=connected=>{
      if(!current())return
      if(connected)void this._connected(connection).catch(error=>this._log(error.message))
      else {this.connectionState=null;this._event('disconnected')}
    }
    this.started=true
    try{await connection.start();if(!current()){if(this.connection===connection)await this.stop();return this.status()}if(connection.connected)await this._connected(connection)}catch(error){this.started=false;this._log(error.message);throw error}
    return this.status()
  }
  async stop(){for(const timer of this.timers){clearTimeout(timer);clearInterval(timer)}this.timers.clear();for(const conversation_id of this.inbound_waits.keys())this._clearInboundWait(conversation_id);this.started=false;const connection=this.connection;this.connection=null;this.connectionState=null;this.connectionProvider=null;this.self_uid='';this.account_mismatch=false;await connection?.stop?.();await Promise.allSettled([...this.ready_sessions].map(session_id=>this.sessions.flush?.({session_id})));return this.status()}
  cancelLogin(){this.personalLoginId=null;this.officialLogin.cancel()}
  async login(input={}){
    fields(input,['operation','login_id','provider','group_id'])
    this._assertModuleInstalled()
    const operation=input.operation??'start',provider=input.provider??this.provider()
    if(!['onebot','official'].includes(provider))throw new Error('QQ连接类型无效')
    if(operation==='allow_group'){
      const id=String(input.group_id??'')
      if(this.provider()!=='official'||this.connectionProvider!=='official'||!/^972\d{16}$/.test(id)||this.connection.read(id)?.kind!=='group')throw new Error('请先在目标群里@官方机器人')
      this._updateSettings(value=>({...value,qq:{...value.qq,access:{...value.qq.access,group_policy:'allowlist',allowed_group_uids:[...new Set([...(value.qq.access?.allowed_group_uids??[]),id])]}}}))
      return {status:'confirmed',configuration_changed:true}
    }
    if(!['start','poll','cancel'].includes(operation))throw new Error('QQ连接操作无效')
    if(provider==='official'){
      const result=operation==='start'?await this.officialLogin.start():operation==='poll'?await this.officialLogin.poll(input.login_id):this.officialLogin.cancel(input.login_id)
      return {...result,...(result.status==='confirmed'?{configuration_changed:true}:{})}
    }
    if(operation==='cancel'){this.personalLoginId=null;return {status:'cancelled'}}
    let configuration_changed=false
    if(operation==='start'){
      this.officialLogin.cancel()
      this.personalLoginId=randomUUID()
      const autoEnable=nativeModuleActivationEnabled(this.store,'qq')
      if(this.provider()!=='onebot'||autoEnable&&this.settings().enabled!==true){
        this._updateSettings(value=>({...value,enabled:autoEnable||value.enabled,qq:{...value.qq,transport:{...value.qq?.transport,provider:'onebot'}}}))
        configuration_changed=true
      }
    }
    const {login_state}=this.status()
    if(this.provider()==='onebot'&&this.connectionProvider==='onebot'&&login_state==='ready')
      return {status:'confirmed',account:{uid:this.self_uid,name:'普通QQ账号'}}
    let login_page
    try{
      const url=new URL(this.settings().qq?.transport?.napcat_login_url)
      if(['http:','https:'].includes(url.protocol)&&!url.username&&!url.password&&!url.search&&!url.hash)login_page=url.href
    }catch{}
    const link=login_page?{login_page}:{}
    if(operation==='poll'&&(!input.login_id||input.login_id!==this.personalLoginId))
      return {status:'check_ended',...link,message:'本机连接检查已结束。可以重新检查连接。'}
    const message=login_state==='account_offline'
      ? 'NapCat 已连接，QQ 账号已离线。请在 NapCat 管理页重新登录。'
      : this.connection?.connected ? '正在核对 NapCat 中的 QQ 账号。' : '正在连接 NapCat，连接恢复后会自动核对 QQ 账号。'
    return {status:'waiting',login_id:this.personalLoginId,configuration_changed,...link,message}
  }
  status(){let cfg;try{cfg=this.settings()}catch{}const enabled=!!cfg&&this.moduleEnabled(),transport_connected=enabled&&this.connection?.connected===true
    const onebot=(cfg?.qq?.transport?.provider??'onebot')==='onebot',state=this.connectionState
    const login_state=transport_connected&&this.account_mismatch?'account_mismatch':
      transport_connected&&onebot&&state?.online===false?'account_offline':
        transport_connected&&this.self_uid&&(!onebot||state?.verified!==false)?'ready':enabled&&this.started?'connecting':'disconnected'
    return {platform:'qq',enabled,connected:onebot?login_state==='ready':transport_connected,transport_connected,self_uid:this.self_uid,login_state,
    transport:{provider:cfg?.qq?.transport?.provider??'onebot',mode:cfg?.qq?.transport?.mode??'reverse',url:cfg?.qq?.transport?.url??'',host:cfg?.qq?.transport?.host??'127.0.0.1',port:cfg?.qq?.transport?.port??8643,credential_configured:!!(cfg?.qq?.transport?.credential_ref??cfg?.credential_ref)},last_error:this.last_error,bindings:this._bindings().filter(row=>!row.value.retired).length,qr_provider:this.connectionProvider==='official'?'official':'napcat',
    official_groups:this.connectionProvider==='official'?(this.connection?.groups()??[]).map(row=>({...row,allowed:groupAllowed(row.id,this._policy())})):[]}}
  _currentLink(link){
    return !!link&&this.connectionState===link&&this.connection===link.connection&&link.connection.connected===true&&
      this.moduleEnabled()&&this.connectionProvider===this.provider()
  }
  _recordBridgeAccount(link,online){
    if(!this._currentLink(link)||typeof online!=='boolean'||link.online===online)return
    const before=link.online
    link.online=online
    link.healthRevision++
    if(before===false&&online){link.verified=false;link.identityRevision++}
    if(!online||before===false)this._event(online?'account_online':'account_offline')
  }
  _connected(connection=this.connection){
    if(connection!==this.connection||!this.moduleEnabled()||!connection?.connected)return
    if(this.connectionState?.connection!==connection)
      this.connectionState={connection,online:null,healthRevision:0,identityRevision:0,verified:false}
    const link=this.connectionState
    if(link.check||link.verified)return link.check
    const work=this._checkLink(link).finally(()=>{if(link.check===work)link.check=null})
    link.check=work
    return work
  }
  async _checkLink(link){
    const {healthRevision,identityRevision}=link
    const statusProbe=this.connectionProvider==='onebot'&&typeof link.connection.accountOnline==='function'
      ?Promise.resolve().then(()=>link.connection.accountOnline()).then(online=>{
        if(this._currentLink(link)&&link.healthRevision===healthRevision)this._recordBridgeAccount(link,online)
      }).catch(()=>{}):null
    const [identity]=await Promise.allSettled([this._readCall('get_login_info',{}),statusProbe])
    if(!this._currentLink(link)||link.identityRevision!==identityRevision)return
    if(identity.status==='rejected'){if(link.online!==false)throw identity.reason;return}
    const {user_id,nickname}=identity.value
    if(user_id)await this._learnSelf(user_id,nickname??'')
    if(!this._currentLink(link)||link.identityRevision!==identityRevision||!user_id||!this.self_uid||this.account_mismatch)return
    link.verified=true
    this.last_error=''
    this._event('connected',{metadata:{self_uid:this.self_uid}})
    if(link.online!==false)await this.flush()
  }
  async _learnSelf(value,display_name=''){
    if(!this.moduleEnabled())return
    const self=uid(value),doc=this.settings(),configured=doc.account_entity_id?this.store.listPlatformIdentities({entity_id:doc.account_entity_id,namespace:'qq',role:'account'}):[]
    if(this.connectionProvider==='official'){
      if(self!==this.connection?.selfId)throw new Error('官方QQ机器人账号不符')
      this.account_mismatch=false;this.self_uid=self;return
    }
    if(configured.some(identity=>identity.platform_uid!==self)){this.account_mismatch=true;this.last_error='连接账号与已绑定QQ账号不符';this._event('account_mismatch',{status:'blocked'});return}
    this.account_mismatch=false;this.self_uid=self
    if(doc.account_entity_id)this.store.upsertPlatformIdentity({namespace:'qq',platform_uid:self,entity_id:doc.account_entity_id,role:'account',display_name:sanitizeNickname(String(display_name))})
  }
  async _readCall(action,params){
    this._assertModuleEnabled()
    if(!this.connection?.connected)throw new Error('QQ连接尚未就绪')
    const frame=await this.connection.call(action,params)
    if(!okFrame(frame))throw new Error('QQ读取请求未获成功回执')
    return frame.data??{}
  }
  async _readReplyQuote(replyId,frame){
    try{
      const id=messageId(replyId),quote=await this._readCall('get_msg',{message_id:id})
      if(quote.message_id!=null&&messageId(quote.message_id)!==id)return null
      if(quote.message_type&&quote.message_type!==frame.message_type)return null
      if(quote.group_id&&frame.conversation_id!=='group:'+uid(quote.group_id))return null
      const sender=quote.sender?.user_id==null?'':uid(quote.sender.user_id)
      const author=quote.user_id==null?'':uid(quote.user_id)
      const author_uid=sender&&author&&sender!==author?'':sender||author
      if(frame.message_type==='private'&&author_uid&&author_uid!==frame.actor_uid&&author_uid!==this.self_uid)return null
      const speaker=!author_uid?'作者未核验':author_uid===this.self_uid?'助手（我）':author_uid===frame.actor_uid?'当前发言者先前说的话':'群里另一位发言者'
      const raw=typeof quote.raw_message==='string'?quote.raw_message:typeof quote.message==='string'?quote.message:''
      const content=redactText(segmentText(Array.isArray(quote.message)?quote.message:undefined,raw).slice(0,2000).toWellFormed())
      const exactScope=quote.message_id!=null&&quote.message_type===frame.message_type&&(frame.message_type==='private'||quote.group_id!=null)
      return {speaker,...(author_uid?{author_uid}:{}),text:content,...(quote.time!=null?{source_at:Number(quote.time)*1000}:{}),...(exactScope?{verified_reply_id:id}:{})}
    }catch{return null}
  }
  _bindings(){return this.store.db.prepare("SELECT id,revision,value_json FROM documents WHERE type='conversation_binding' AND json_extract(value_json,'$.platform')='qq'").all().map(row=>({id:row.id,revision:row.revision,value:JSON.parse(row.value_json)}))}
  _binding(conversation_id){
    const row=this.store.db.prepare(`SELECT id,revision,value_json FROM documents WHERE type='conversation_binding'
      AND json_extract(value_json,'$.platform')='qq' AND json_extract(value_json,'$.conversation_id')=?
      AND NOT coalesce(json_extract(value_json,'$.retired'),0) ORDER BY id LIMIT 1`).get(conversation_id)
    return row?{id:row.id,revision:row.revision,value:JSON.parse(row.value_json)}:undefined
  }
  chatForSession(session_id){
    if(typeof session_id!=='string'||!session_id.trim())return undefined
    const normal=this.store.db.prepare(`SELECT json_extract(value_json,'$.conversation_id') AS conversation_id FROM documents
      WHERE type='conversation_binding' AND json_extract(value_json,'$.platform')='qq' AND json_extract(value_json,'$.session_id')=?
      AND NOT coalesce(json_extract(value_json,'$.retired'),0) ORDER BY id LIMIT 1`).get(session_id)?.conversation_id
    if(normal)return normal
    return this.store.db.prepare("SELECT json_extract(target_json,'$.conversation_id') AS conversation_id FROM actions WHERE platform='qq' AND kind='qq.session' AND status IN ('queued','running') AND json_extract(target_json,'$.session_id')=? LIMIT 1").get(session_id)?.conversation_id
  }
  async ensureSession(conversation_id){
    chatOf(conversation_id)
    if(this.creating.has(conversation_id))return this.creating.get(conversation_id)
    const lease_id='qq-binding-lease:'+hash(conversation_id),lease_token=randomUUID()
    this.store.transaction(()=>{const old=this._job(lease_id);if(old?.status==='leased'&&old.metadata.lease_until>this._now())throw new Error('QQ会话正由其他宿主创建或恢复');if(!old)this._newJob({id:lease_id,kind:'qq.binding',target:{conversation_id},body:'',status:'leased',metadata:{lease_token,lease_until:this._now()+60000}});else this._updateJob(lease_id,'leased',{lease_token,lease_until:this._now()+60000})})
    const promise=this._ensureSession(conversation_id);this.creating.set(conversation_id,promise)
    try{return await promise}finally{this.creating.delete(conversation_id);if(this._job(lease_id)?.metadata.lease_token===lease_token)this._updateJob(lease_id,'completed',{lease_token:'',lease_until:0})}
  }
  _needsWindowMigration(binding){
    return this.sessions.platformWindowEnabled?.('qq')===true&&/^(?:companion-qq-|onebot-(?:group|private)-)/.test(binding?.value.session_id)&&!binding.value.session_id.startsWith('companion-qq-worker-')
  }
  _hasPendingSessionJob(session_id){
    return !!this.store.db.prepare("SELECT 1 FROM actions WHERE platform='qq' AND kind IN ('qq.inbound','qq.turn') AND status IN ('queued','submitted','leased','running') AND json_extract(target_json,'$.session_id')=? LIMIT 1").get(session_id)
  }
  async migrateNextWindowBinding(){
    const next=this._bindings().filter(row=>!row.value.retired&&this._needsWindowMigration(row)&&!this._hasPendingSessionJob(row.value.session_id))
      .sort((a,b)=>(this.windowMigrationFailures?.get(a.id)??0)-(this.windowMigrationFailures?.get(b.id)??0))[0]
    if(next)await this.ensureSession(next.value.conversation_id)
  }
  async _ensureSession(conversation_id){
    const old=this._binding(conversation_id),cfg=this.settings().qq?.conversation??{},workspace_id=old?.value.workspace_id??cfg.workspace_id
    if(!workspace_id)throw new Error('QQ工作区原生资源尚未绑定')
    const legacy=!!old&&this._needsWindowMigration(old)
    if(legacy&&!this._hasPendingSessionJob(old.value.session_id)&&(this.windowMigrationFailures?.get(old.id)??0)<=this._now()-60000&&(await this.sessions.status?.({session_id:old.value.session_id}))?.busy!==true){
      const prior=old.value.session_id,value={...old.value,session_id:'companion-qq-worker-'+randomUUID(),last_registered_at:this._now()}
      try{
        await this.sessions.flush?.({session_id:prior})
        const created=await this.sessions.create({...value,agent_preset_id:cfg.agent_preset_id??'',copy_session_id:prior})
        if(created?.session_id!==value.session_id)throw new Error('宿主创建了不同的QQ工作会话')
        this.store.putDocument({id:old.id,type:'conversation_binding',expected_revision:old.revision,value})
        this.ready_sessions.delete(prior);this.ready_sessions.add(value.session_id)
        this.windowMigrationFailures?.delete(old.id)
        try{await this.sessions.dispose?.({session_id:prior});await this.sessions.archive?.(prior)}catch{this._log('旧QQ会话暂未归档，原记录已保留')}
        return value
      }catch{
        this.windowMigrationFailures??=new Map();this.windowMigrationFailures.set(old.id,this._now())
        await this.sessions.dispose?.({session_id:value.session_id}).catch(()=>{})
        this._log('QQ会话迁移暂未完成，继续使用原会话')
      }
    }
    if(old&&this.ready_sessions.has(old.value.session_id))return old.value
    let binding=old
    const newPrefix=this.sessions.platformWindowEnabled?.('qq')===true?'companion-qq-worker-':'companion-qq-'
    const value={platform:'qq',conversation_id,session_id:old?.value.session_id??newPrefix+randomUUID(),workspace_id,retired:false,last_registered_at:this._now(),...(old?.value.interim_messages!==undefined?{interim_messages:old.value.interim_messages}:{}),...(old?.value.goal!==undefined?{goal:old.value.goal}:{})}
    if(old){try{const resumed=await this.sessions.resume({...value,agent_preset_id:cfg.agent_preset_id??'',...(legacy?{legacy_visible:true}:{})});if(resumed?.session_id&&resumed.session_id!==value.session_id)throw new Error('宿主恢复了不同会话');this.ready_sessions.add(value.session_id);await this._restoreTurn(value.session_id);return value}catch(error){if(legacy)throw error;this._event('session_resume_failed',{conversation_id,metadata:{session_id:value.session_id}});this.store.putDocument({id:old.id,type:'conversation_binding',expected_revision:old.revision,value:{...old.value,retired:true}});value.session_id=newPrefix+randomUUID();binding=null}}
    const created=await this.sessions.create({...value,agent_preset_id:cfg.agent_preset_id??''})
    if(created?.session_id&&created.session_id!==value.session_id)throw new Error('宿主创建会话ID与请求不符')
    const binding_id=binding?.id??'qq-binding:'+hash(conversation_id),existing=this.store.getDocument(binding_id)
    this.store.putDocument({id:binding_id,type:'conversation_binding',expected_revision:binding?.revision??existing?.revision??0,value})
    this.ready_sessions.add(value.session_id);return value
  }
  async _restoreTurn(session_id){
    const row=rowOf(this.store.db.prepare(SELECT+" WHERE platform='qq' AND kind='qq.turn' AND status='running' AND json_extract(target_json,'$.session_id')=? ORDER BY created_at DESC,rowid DESC LIMIT 1").get(session_id))
    if(!row)return
    const status=await this.sessions.status?.({session_id})
    if(status?.busy===true){const actor=row.metadata.actor??{},evidence=actor.evidence_id?this.memory.memory._rawEvidence(actor.evidence_id):null,inbound=actor.inbound_id?this._job(actor.inbound_id):null,valid=row.metadata.source_consumed===true&&(evidence?.platform==='qq'&&evidence.conversation_id===row.target.conversation_id&&evidence.actor_uid===actor.actor_uid||inbound?.kind==='qq.inbound'&&inbound.target.session_id===session_id&&inbound.metadata.actor_uid===actor.actor_uid)
      this.turns.set(session_id,{id:row.id,turn_id:row.target.turn_id,actor:Object.freeze(valid?actor:{}),running:true,frozen:valid,autonomous:this.isAutonomousSession(session_id),interim_action_ids:row.metadata.interim_action_ids??[],candidate:row.body,candidate_key:'',
        ...(row.metadata.workflow_activity_required===true?{workflow_activity_required:true}:{}),
        ...(valid&&inbound?.metadata.workflow_account?{inbound_id:inbound.id,inbound_ids:row.metadata.inbound_ids??[inbound.id],workflow_required:true}:{})});return}
    this._updateJob(row.id,'unknown',{last_error:'宿主未确认原回合仍在运行；保留原记录，不自动补发'})
  }
  _admin(actor_uid){return this._policy().adminUsers.includes(actor_uid)}
  _allowed(conversation_id,{proactive=false,proactive_contact=false}={}){
    const ref=chatOf(conversation_id),policy=this._policy()
    if(!this._currentChat(conversation_id))throw new Error('QQ目标属于另一种连接，未发送')
    const activity=proactive||proactive_contact?this.store.getDocument(this.activity_document_id)?.value??{}:{},cfg=activity.qq??{},contact=proactive&&policy.dmPolicy!=='disabled'&&ref.id!==this.self_uid&&configuredProactiveQQContact(activity,conversation_id)
    if(!this.moduleEnabled()||this.account_mismatch)throw (proactive_contact?proactiveContactDenied('QQ通道关闭或账号不匹配，已停止主动私聊'):new Error('QQ通道关闭或账号不匹配'))
    if(proactive_contact&&!contact)throw proactiveContactDenied('QQ指定好友已从主动私聊范围移除，未发送')
    if(!contact&&!(ref.kind==='private'?dmAllowed(ref.id,policy):groupAllowed(ref.id,policy)))throw new Error('QQ目标被原生授权策略拒绝')
    if(proactive&&!contact){const allowed=ref.kind==='private'?cfg.owner_conversation===conversation_id:(cfg.group_conversations??[]).includes(conversation_id);if(!allowed)throw new Error('主动QQ目标未在已配置主人、群聊或指定好友范围内')}
    return contact?{...ref,proactive_contact:true}:ref
  }
  async _verifyProactiveContact(conversation_id){
    const ref=this._allowed(conversation_id,{proactive:true,proactive_contact:true}),connection=this.connection,self_uid=this.self_uid
    if(!connection?.connected||!self_uid)throw new Error('QQ账号尚未连接，无法核验指定好友')
    const friends=await this._readCall('get_friend_list',{})
    if(this.connection!==connection||!connection.connected||this.self_uid!==self_uid||this.account_mismatch)throw new Error('QQ连接或登录账号变化，需重新核验好友')
    if(!Array.isArray(friends))throw new Error('QQ桥未返回可核验的好友列表')
    this._allowed(conversation_id,{proactive:true,proactive_contact:true})
    if(!friends.some(row=>row?.user_id===ref.id||Number.isSafeInteger(row?.user_id)&&String(row.user_id)===ref.id))throw proactiveContactDenied('该QQ号不在当前账号的好友列表，未发送')
    return {connection,self_uid}
  }
  contextForSession(session_id,binding){
    const conversation_id=this.chatForSession(session_id)
    if(!conversation_id)return null
    const current=binding??this.turns.get(session_id)?.actor??{},actor_uid=current.actor_uid??'',identity=actor_uid?this.store.getPlatformIdentity('qq',actor_uid):null
    return {session_id,platform:'qq',conversation_id,actor_uid,...(identity?{actor_entity_id:identity.entity_id}:{}),workspace_id:this._binding(conversation_id)?.value.workspace_id,
      owner_authorized:conversation_id.startsWith('private:')&&this._admin(actor_uid)&&identity?.role==='owner',include_secret:false}
  }
  isTurnAdmin(session_id){return this._admin(this.turns.get(session_id)?.actor?.actor_uid??'')}
  _job(id){return rowOf(this.store.db.prepare(SELECT+' WHERE id=?').get(id))}
  _newJob({id,kind,target,body,status='queued',source_evidence_id=null,metadata={},not_before}){
    const now=this._now(),target_json=json(target),body_digest=hash(Buffer.from(body,'utf8')),request_digest=hash(json({kind,target,body}))
    const old=this._job(id);if(old){if(old.request_digest!==request_digest)throw new Error('同一QQ来源出现不同原文或身份，未覆盖');return {job:old,duplicate:true}}
    this.store.db.prepare('INSERT INTO actions(id,platform,kind,target_json,body,body_digest,request_digest,status,source_evidence_id,created_at,updated_at,not_before,metadata_json) VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?)').run(id,'qq',kind,target_json,body,body_digest,request_digest,status,source_evidence_id,now,now,not_before??now,json(metadata))
    return {job:this._job(id),duplicate:false}
  }
  _updateJob(id,status,patch={},body){
    const row=this._job(id);if(!row)throw new Error('原生QQ任务不存在')
    const metadata={...row.metadata,...patch}
    if(body!==undefined)this.store.db.prepare('UPDATE actions SET status=?,metadata_json=?,body=?,body_digest=?,updated_at=? WHERE id=?').run(status,json(metadata),body,hash(Buffer.from(body,'utf8')),this._now(),id)
    else this.store.db.prepare('UPDATE actions SET status=?,metadata_json=?,updated_at=? WHERE id=?').run(status,json(metadata),this._now(),id)
    return this._job(id)
  }
  _rateInbound(conversation_id){
    const limit=this.settings().qq?.conversation?.rate_limit_per_minute??30
    if(limit===0)return true
    const used=this.store.db.prepare("SELECT COUNT(*) n FROM journal_events INDEXED BY idx_journal_context_time WHERE platform='qq' AND source_type='native_qq' AND conversation_id=? AND source_at>? AND json_extract(metadata_json,'$.event_name')='qq.inbound_admitted'").get(conversation_id,this._now()-60000).n
    return used<limit
  }
  _isMutualFarewell(conversation_id,session_id,cue,source_at){
    if(cue!=='goodnight'&&cue!=='goodbye')return false
    const sent=rowOf(this.store.db.prepare(SELECT+` WHERE platform='qq' AND kind='qq.send'
      AND json_extract(target_json,'$.conversation_id')=? AND status IN ('queued','leased','submitting','unknown','confirmed')
      ORDER BY created_at DESC,rowid DESC LIMIT 1`).get(conversation_id))
    if(sent?.status!=='confirmed'||sent.target.session_id!==session_id||sent.target.origin!=='reply'||!sent.source_evidence_id||!sent.confirmed_at)return false
    const elapsed=this._now()-sent.confirmed_at
    if(elapsed<0||elapsed>QQ_FAREWELL_WINDOW_MS||source_at<Math.floor(sent.confirmed_at/1000)*1000)return false
    const parts=sent.target.segments,part=Array.isArray(parts)&&parts.length===1?parts[0]:null
    if(part?.type!=='text'||qqRhythmCue(part.text)!==cue)return false
    return !this.store.db.prepare(`SELECT 1 FROM actions WHERE platform='qq' AND kind='qq.inbound'
      AND json_extract(target_json,'$.conversation_id')=? AND created_at>=? AND source_evidence_id IS NOT ?
      AND coalesce(json_extract(metadata_json,'$.rhythm_outcome'),'')<>'mutual_farewell' LIMIT 1`).get(conversation_id,sent.confirmed_at,sent.source_evidence_id)
  }
  _clearInboundWait(conversation_id){
    const scheduled=this.inbound_waits.get(conversation_id)
    if(!scheduled)return
    clearTimeout(scheduled.timer)
    this.inbound_waits.delete(conversation_id)
  }
  _scheduleInboundWait(conversation_id,until){
    if(this.inbound_waits.get(conversation_id)?.until===until)return
    this._clearInboundWait(conversation_id)
    const timer=setTimeout(()=>{
      this.inbound_waits.delete(conversation_id)
      if(this.started)void this.drain(conversation_id).catch(error=>this._log(error.message))
    },Math.max(1,until-this._now()))
    timer.unref?.()
    this.inbound_waits.set(conversation_id,{timer,until})
  }
  _pendingTopicContext(binding,{actor_uid,source_at,text}){
    const {conversation_id,session_id,workspace_id}=binding
    if(conversation_id!=='private:'+actor_uid||!text.trim()||source_at<=0||!this.memory._policy({session_id,workspace_id},'read'))return ''
    const identity=this.store.getPlatformIdentity('qq',actor_uid)
    if(!identity)return ''
    const earlier=this.store.db.prepare(`SELECT id,platform,conversation_id,visibility,source_at,source_message_id,text FROM evidence
      WHERE platform='qq' AND conversation_id=? AND actor_uid=? AND actor_entity_id=?
      AND direction='in' AND source_type='user' AND kind='message' AND visibility='conversation'
      AND json_extract(source_json,'$.pipeline')='trusted-human-inbound' AND json_extract(source_json,'$.kind')='user'
      AND source_at>0 AND source_at<? ORDER BY source_at DESC,recorded_at DESC,id DESC LIMIT 24`)
      .all(conversation_id,actor_uid,identity.entity_id,Math.min(source_at,this._now()))
    const admitted=this.store.db.prepare(`SELECT 1 FROM actions WHERE id=? AND source_evidence_id=? AND platform='qq'
      AND kind='qq.inbound' AND status='completed' AND json_extract(target_json,'$.conversation_id')=?
      AND json_extract(metadata_json,'$.actor_uid')=? AND json_extract(metadata_json,'$.plain')=1
      AND json_extract(metadata_json,'$.assigned_turn') IS NOT NULL AND json_extract(metadata_json,'$.rhythm_outcome') IS NULL
      AND coalesce(json_array_length(metadata_json,'$.mention_uids'),0)=0`)
    const records=[]
    for(const row of earlier){
      let source_id
      try{source_id=messageId(row.source_message_id)}catch{continue}
      if(!admitted.get('qq-inbound:'+hash(conversation_id+'\0'+source_id),row.id,conversation_id,actor_uid)||!nativeMemorySourceReadPolicy({store:this.store,evidence:row}).allowed)continue
      if(inHistoryWindow(row.source_at,historyStart(this.store)))records.push({source_id,source_at:row.source_at,text:row.text})
    }
    const prior=pendingTopicReference({text,source_at,records})
    if(!prior)return ''
    const reference={source_id:prior.source_id,source_at:prior.source_at,text:redactText(prior.text).slice(0,220).toWellFormed()}
    return '【QQ 待续事项】这条原话来自当前发言者。仅在同一话题确实续接时参考，进度以对方这次说法为准。\n'+JSON.stringify(reference).replace(/</g,'\\u003c').replace(/>/g,'\\u003e')+'\n'
  }
  async receive(frame){
    if(!this.moduleEnabled())return {accepted:false,reason:'channel_disabled'}
    if(frame?.post_type!=='message'||!['private','group'].includes(frame.message_type))return {accepted:false,reason:'not_message'}
    if(frame.self_id&&!this.self_uid)await this._learnSelf(frame.self_id)
    const actor_uid=uid(frame.user_id),conversation_id=frame.message_type+':'+uid(frame.message_type==='private'?frame.user_id:frame.group_id)
    const sourceTime=Number(frame.time)*1000
    const workflow=frame.message_id===undefined||!this.channel_workflow?null:this._workflowIngress(frame.self_id,{
      source_at:Number.isSafeInteger(sourceTime)&&sourceTime>0?sourceTime:null,received_at:this._now(),
    })
    const previous=this.chains.get(conversation_id)??Promise.resolve(),work=previous.catch(()=>{}).then(()=>this._receive({...frame,actor_uid,conversation_id},workflow))
    this.chains.set(conversation_id,work);try{return await work}finally{if(this.chains.get(conversation_id)===work)this.chains.delete(conversation_id)}
  }
  _workflowCall(operation,input){
    const result=this.channel_workflow?.[operation]?.(input)
    if(result&&typeof result.then==='function')throw new Error('QQ渠道工作流接口必须同步完成')
    return result
  }
  _workflowAccountMatches({account_uid,provider}={}){
    return typeof account_uid==='string'&&/^[1-9]\d{0,99}$/.test(account_uid)&&account_uid===this.self_uid&&
      ['onebot','official'].includes(provider)&&provider===this.connectionProvider&&provider===this.provider()&&!this.account_mismatch
  }
  _workflowIngress(frameSelf,times){
    if(!this._workflowCall('enabled',times))return null
    const account={account_uid:this.self_uid,provider:this.connectionProvider}
    const suppliedValid=frameSelf===undefined||(typeof frameSelf==='string'||Number.isSafeInteger(frameSelf))&&String(frameSelf)===account.account_uid
    if(!suppliedValid||!this._workflowAccountMatches(account))throw new Error('QQ来信账号或连接来源未通过工作流核验')
    return Object.freeze({...account,connection:this.connection})
  }
  async _receive(frame,workflow=null){
    if(!this.moduleEnabled())return {accepted:false,reason:'channel_disabled'}
    this.store._write();const {conversation_id,actor_uid}=frame,cfg=this.settings().qq??{},access=cfg.access??{},policy=this._policy()
    if(this.self_uid&&actor_uid===this.self_uid)return {accepted:false,reason:'self_message'}
    try{this._allowed(conversation_id)}catch{return {accepted:false,reason:'access_denied'}}
    const raw=typeof frame.raw_message==='string'?frame.raw_message:typeof frame.message==='string'?frame.message:'',segments=Array.isArray(frame.message)?frame.message:undefined
    const parsed=parseMessage(segments,raw),list=segments??parseCqString(raw),mentioned=!!this.self_uid&&list.some(segment=>segment.type==='at'&&String(segment.data?.qq??'')===this.self_uid)
    const mention_uids=list.filter(segment=>segment.type==='at'&&/^[1-9]\d*$/.test(String(segment.data?.qq??''))).map(segment=>String(segment.data.qq))
    const moderation_text=list.map(segment=>segment.type==='text'?String(segment.data?.text??''):segment.type==='at'?' @'+String(segment.data?.qq??'')+' ':'').join('').trim()
    const direct_moderation_source=list.every(segment=>['text','at'].includes(segment.type))&&!parsed.replyId&&!parsed.forwardId
    const is_admin=this._admin(actor_uid),commandSource=direct_moderation_source&&is_admin?{text:moderation_text,mention_uids,conversation_id}:null
    const publication=commandSource&&parseQQPublicationCommand(commandSource,this.self_uid)
    const moderation=commandSource&&this.moderation.request(commandSource)
    const selection=this.participation.settings(),named=!!cfg.participation&&selection.mode!=='all'&&this.participation.named(list.filter(segment=>segment.type==='text').map(segment=>String(segment.data?.text??'')).join(' '))
    const source_message_id=frame.message_id===undefined?'event:'+randomUUID():messageId(frame.message_id),job_id='qq-inbound:'+hash(conversation_id+'\0'+source_message_id)
    if(this._job(job_id))return {accepted:false,reason:'duplicate'}
    if(!this._rateInbound(conversation_id))return {accepted:false,reason:'rate_limited'}
    const quote=parsed.replyId==null?null:await this._readReplyQuote(parsed.replyId,frame)
    if(!this.moduleEnabled())return {accepted:false,reason:'channel_disabled'}
    const ownReply=!!this.self_uid&&quote?.author_uid===this.self_uid
    if(frame.message_type==='group'&&selection.mode==='mentions'&&!mentioned&&!ownReply&&!named&&!publication&&!moderation)return {accepted:false,reason:'mention_required'}
    const nickname=sanitizeNickname(String(frame.sender?.card||frame.sender?.nickname||actor_uid))
    const command_id='qq-command:'+hash(conversation_id+'\0'+source_message_id)
    if(/^\s*(?:@\d+\s*)?\/[a-z][a-z0-9_-]*(?:\s|$)/i.test(parsed.text)&&(selection.mode!=='interest_or_mention'||mentioned||ownReply||named||is_admin)){
      if(this._job(command_id))return {accepted:false,reason:'duplicate_command'}
      this._newJob({id:command_id,kind:'qq.command',target:{conversation_id},body:redactText(parsed.text),status:'running',metadata:{actor_uid,source_message_id}})
      try{const handled=await this._command(conversation_id,parsed.text,actor_uid,is_admin);this._updateJob(command_id,handled?'completed':'cancelled');if(handled)return {accepted:true,command:true}}
      catch(error){this._updateJob(command_id,'unknown',{last_error:'命令执行未确认，不自动重放'});throw error}
    }
    const participation=publication||moderation?{accepted:true,reason:'unfiltered'}:this.participation.admit({conversation_id,inbound_id:job_id,source_message_id,text:list.filter(segment=>segment.type==='text').map(segment=>String(segment.data?.text??'')).join(' '),reply_id:parsed.replyId??'',explicit:mentioned||ownReply||named})
    if(!participation.accepted)return {accepted:false,reason:participation.reason}
    try{
    if(parsed.media.length)this.media.ready()
    const binding=await this.ensureSession(conversation_id),assets=[],sticker_asset_refs=[],history_since=historyStart(this.store)
    let expanded=parsed.text,forwardContext=''
    for(const ref of parsed.media.slice(0,12)){this._assertModuleEnabled();if(ref.quoted&&!inHistoryWindow(quote?.source_at,history_since))continue;try{
      const asset=await this.media.resolve(ref,{call:(action,params)=>this._readCall(action,params),settings:cfg.media??{},official_tencent_media:this.connectionProvider==='official'&&frame.official_scope===conversation_id,assertActive:()=>this._assertModuleEnabled()})
      const sticker=segments?.length&&ref.sticker===true
      if(sticker)sticker_asset_refs.push(asset.asset_ref)
      assets.push(asset);expanded+='\n['+(ref.quoted?'引用图片，来自被引用消息':sticker?'QQ表情包':asset.kind)+' asset_ref='+asset.asset_ref+(asset.transcript?' 转写='+asset.transcript:'')+']'
    }catch(error){expanded+='\n[媒体未读取：'+redactText(String(error.message)).slice(0,100)+']'}}
    if(parsed.forwardId)try{const forward=await this._readCall('get_forward_msg',{message_id:parsed.forwardId});forwardContext=forwardedQQContext(history_since?forward.messages?.filter(message=>inHistoryWindow(Number(message.time)*1000,history_since)):forward.messages)}catch{}
    this._assertModuleEnabled()
    const source_at=frame.time===undefined?this._now():Number(frame.time)*1000
    if(!Number.isSafeInteger(source_at)||source_at<0)throw new Error('QQ来源时间无效')
    const freshPrivate=frame.message_type==='private'&&frame.message_id!==undefined&&Math.abs(this._now()-source_at)<=5000
    const cue=freshPrivate&&list.length&&list.every(segment=>segment.type==='text')?qqRhythmCue(parsed.text):''
    const wait=cue==='wait'
    const evidence=this.memory.ingestHumanMessage({session_id:binding.session_id,platform:'qq',conversation_id,actor_uid,display_name:nickname,text:parsed.text||'[媒体消息]',source_message_id,source_at,visibility:'conversation'})
    const {verified_reply_id,source_at:quoteTime,...quoteDisplay}=quote??{}
    const quoteContext=quote&&inHistoryWindow(quoteTime,history_since)?'【QQ 引用的旧消息】'+JSON.stringify(quoteDisplay).replace(/</g,'\\u003c').replace(/>/g,'\\u003e')+'\n':''
    const stanceQuote=ownReply&&verified_reply_id&&frame.message_id!==undefined&&frame.time!==undefined&&evidence.ok&&
      list.every(segment=>['text','reply'].includes(segment.type)||segment.type==='at'&&String(segment.data?.qq??'')===this.self_uid)
    const stance=stanceQuote&&this.memory._policy({session_id:binding.session_id,workspace_id:binding.workspace_id},'read')
      ?nativeStanceContinuity(this.store,{platform:'qq',self_uid:this.self_uid,actor_uid,conversation_id,source_message_id,source_at,text:parsed.text,parent_quote:verified_reply_id}):null
    const stanceContext=stance?'【本轮话题】'+JSON.stringify(stance).replace(/</g,'\\u003c').replace(/>/g,'\\u003e')+'\n':''
    const pendingTopic=frame.message_type==='private'&&frame.message_id!==undefined&&list.length&&list.every(segment=>segment.type==='text')
      ?this._pendingTopicContext(binding,{actor_uid,source_at,text:parsed.text}):''
    const publicationHint=publication?'【本轮主人指令】按当前原话在指定平台办理。用 companion_action 的 '+publication.kind+'，明确发表用 mode=go。只按该动作回执说明是否送达。\n':''
    const mentionContext=mentioned?'【QQ 已核验的艾特】当前发言者正在艾特你（助手）。@'+this.self_uid+' 是腾讯推送里的机器人标识。若原文同时显示你的 QQ 昵称，它和这个标识指同一个账号。回复当前发言者，并区分别人的名字与本次艾特。\n':''
    const body=publicationHint+(frame.message_type==='group'&&!is_admin&&access.restricted_member_prefix!==false?RESTRICTED_PREFIX:'')+mentionContext+this.participation.hint(participation)+(history_since?'':this.relationshipPrefix(actor_uid))+quoteContext+forwardContext+pendingTopic+stanceContext+wrapUserMessage(redactText(expanded),actor_uid,nickname)
    const added=this.store.transaction(()=>{
      this._assertModuleEnabled()
      if(workflow&&(!this._workflowAccountMatches(workflow)||this.connection!==workflow.connection))throw new Error('QQ来信处理期间账号或连接已变化')
      const closed=this._isMutualFarewell(conversation_id,binding.session_id,cue,source_at)
      const held=freshPrivate&&(parsed.text.trim()||parsed.media.length||forwardContext)?this.store.db.prepare(`SELECT id,not_before FROM actions
        WHERE platform='qq' AND kind='qq.inbound' AND status='queued' AND id<>?
        AND json_extract(target_json,'$.conversation_id')=? AND json_extract(target_json,'$.session_id')=?
        AND json_extract(metadata_json,'$.actor_uid')=? AND json_extract(metadata_json,'$.rhythm_wait')=1
        AND json_extract(metadata_json,'$.source_at')<=? AND not_before>? ORDER BY not_before`).all(job_id,conversation_id,binding.session_id,actor_uid,source_at,this._now()):[]
      const rhythm=wait?{rhythm_wait:true}:closed?{rhythm_outcome:'mutual_farewell',delivery_status:'skipped'}:{}
      const result=this._newJob({id:job_id,kind:'qq.inbound',target:{conversation_id,session_id:binding.session_id},body,source_evidence_id:evidence.ok?evidence.id:null,
        status:closed?'completed':'queued',not_before:wait?held[0]?.not_before??this._now()+QQ_CONTINUATION_WAIT_MS:undefined,
        metadata:{schema_version:1,record_type:'qq_inbound',...rhythm,participation,actor_uid,actor_entity_id:evidence.actor_entity_id??null,is_admin,source_at,source_message_id,evidence_id:evidence.ok?evidence.id:'',...(stanceQuote?{stance_quote_id:verified_reply_id,stance_quote_author_uid:this.self_uid}:{}),asset_refs:assets.map(asset=>asset.asset_ref),sticker_asset_refs,plain:!parsed.media.length&&!parsed.replyId&&!parsed.forwardId,moderation_text,mention_uids,direct_moderation_source,assigned_turn:null,
          ...(workflow?{workflow_account:{account_uid:workflow.account_uid,provider:workflow.provider}}:{})}})
      if(!result.duplicate)for(const {id} of held)this._updateJob(id,'completed',{rhythm_outcome:'peer_continued',delivery_status:'skipped'})
      this._event('inbound_admitted',{conversation_id,actor_uid,visibility:'conversation',metadata:{inbound_id:job_id,evidence_id:evidence.id??''}})
      return {...result,closed}
    })
    if(ownReply&&verified_reply_id&&frame.message_id!==undefined&&frame.time!==undefined&&list.every(segment=>segment.type!=='at'||String(segment.data?.qq??'')===this.self_uid)){
      try{recordNativeReplyFeedback(this.store,{platform:'qq',self_uid:this.self_uid,actor_uid,parent_author_uid:quote.author_uid,
        source_message_id,parent_message_id:verified_reply_id,source_at,conversation_id,text:parsed.text})}catch{this._log('QQ回复反馈暂未记录')}
    }
    if(assets.length){const ownership=this._event('media_received',{conversation_id,actor_uid,visibility:'conversation',source_at,metadata:{source_message_id}});for(const asset of assets)for(const ref of [asset.asset_ref,asset.original_asset_ref].filter(Boolean)){this.memory.memory._relate('journal_event',ownership.id,'contains_asset','asset',ref);if(evidence.ok)this.memory.memory._relate('evidence',evidence.id,'contains_asset','asset',ref)}}
    if(this.memory.enabled())for(const asset of assets)if(asset.transcript){const transcript=this.memory.memory.recordEvidence({platform:'qq',conversation_id,actor_uid,direction:'internal',kind:'note',text:asset.transcript,source_at,source_message_id:'transcript:'+source_message_id+':'+asset.asset_ref,source_type:'host',visibility:'conversation',source:{kind:'inference',uncertain:true,pipeline:'trusted-native-transcription'}});this.memory.memory._relate('evidence',transcript.id,'derived_from','asset',asset.asset_ref)}
    if(!added.closed)await this.drain(conversation_id)
    return {accepted:true,session_id:binding.session_id,evidence_id:evidence.id??null,inbound_id:added.job.id,...(added.closed?{skipped:true,reason:'mutual_farewell'}:{})}
    }catch(error){this.participation.cancel(participation,job_id);if(error.code==='qq_channel_disabled')return {accepted:false,reason:'channel_disabled'};throw error}
  }
  async _command(conversation_id,body,actor_uid,is_admin){
    const match=/^\s*(?:@\d+\s*)?\/([a-z][a-z0-9_-]*)(?:\s+([\s\S]*))?\s*$/i.exec(body)
    if(!match)return false
    if(!is_admin){await this.sendText({conversation_id,text:'该命令仅管理员可用。',origin:'reply',idempotency_key:'command-denied:'+randomUUID()});return true}
    const name=match[1].toLowerCase(),arg=match[2]??'',binding=await this.ensureSession(conversation_id)
    if(name==='stop'){await this.sessions.stop?.({session_id:binding.session_id});return true}
    if(name==='new'){
      const old=this._binding(conversation_id);this.store.putDocument({id:old.id,type:'conversation_binding',expected_revision:old.revision,value:{...old.value,retired:true}});this._event('session_retired',{conversation_id,metadata:{session_id:binding.session_id}});this.ready_sessions.delete(binding.session_id);await this.ensureSession(conversation_id);return true
    }
    if(name==='id'||name==='status'){await this.sendText({conversation_id,text:JSON.stringify({conversation_id,session_id:binding.session_id,connected:this.connection?.connected===true}),origin:'reply',idempotency_key:'command:'+randomUUID()});return true}
    if(this.command_handler){const result=await this.command_handler({command:name,argument:arg,session_id:binding.session_id,conversation_id,actor_uid,is_admin:true});if(result?.handled){if(result.text)await this.sendText({conversation_id,text:result.text,origin:'reply',idempotency_key:'command:'+randomUUID()});return true}}
    if(this.settings().qq?.conversation?.unknown_command==='passthrough')return false
    await this.sendText({conversation_id,text:'该命令尚未由宿主启用；可在设置中管理会话和模型。',origin:'reply',idempotency_key:'command:'+randomUUID()});return true
  }
  deferredInboundSource(session_id,{agent}={}){
    const source=this.workflowSource(session_id,{agent})
    if(source?.records.length!==1||!this.channel_workflow?.originReminderSource&&!this.channel_workflow?.originToolSource)return null
    const [row]=source.records
    const exact={inbound_id:row.id,request_digest:row.request_digest,session_id,conversation_id:source.conversation_id,
      actor_uid:source.actor_uid,evidence_id:row.source_evidence_id,account_uid:source.account_uid,provider:source.provider,
      turn_id:source.turn_id,source_message_id:row.metadata.source_message_id}
    const job=this._deferredInbound(exact,row),turn=this._deferredInboundTurn(exact)
    return job&&!row.metadata.origin_reminder_receipt&&turn?.status==='running'&&this._deferredInboundAccess(exact)==='ready'&&
      !this._deferredInboundHasWrite(exact)?exact:null
  }

  _deferredInbound(source,row=this._job(source.inbound_id)){
    const {inbound_id,request_digest,session_id,conversation_id,actor_uid,evidence_id,account_uid,provider,source_message_id}=source
    if(!row||row.id!==inbound_id||row.platform!=='qq'||row.kind!=='qq.inbound'||row.request_digest!==request_digest||
      hash(json({kind:row.kind,target:row.target,body:row.body}))!==request_digest||row.target.session_id!==session_id||
      row.target.conversation_id!==conversation_id||row.metadata.actor_uid!==actor_uid||row.metadata.source_message_id!==source_message_id||
      !evidence_id||row.source_evidence_id!==evidence_id||row.metadata.workflow_account?.account_uid!==account_uid||
      row.metadata.workflow_account?.provider!==provider)return null
    const evidence=this.memory.memory._rawEvidence(evidence_id)
    const origin=workflowInboundEvent(row,{sessionId:session_id,accountId:account_uid,evidence})
    return origin?.addressed_to_self===true&&evidence.source?.pipeline==='trusted-human-inbound'?row:null
  }

  _deferredInboundTurn({session_id,conversation_id,turn_id,inbound_id,actor_uid,evidence_id}){
    const turn=this._job(turn_id),actor=turn?.metadata.actor
    return turn?.platform==='qq'&&turn.kind==='qq.turn'&&turn.target.session_id===session_id&&turn.target.conversation_id===conversation_id&&
      turn_id==='qq-turn:'+hash(session_id+'\0'+turn.target.turn_id)&&turn.metadata.source_consumed===true&&
      actor?.inbound_id===inbound_id&&actor.actor_uid===actor_uid&&actor.evidence_id===evidence_id&&
      turn.metadata.inbound_ids?.length===1&&turn.metadata.inbound_ids[0]===inbound_id?turn:null
  }

  _deferredInboundHasWrite({inbound_id,evidence_id,turn_id}){
    return !!this.store.db.prepare(`SELECT 1 FROM actions WHERE platform='qq' AND kind IN ('qq.send','qq.mute','qq.unmute','qq.profile') AND (
      source_evidence_id=? OR json_extract(target_json,'$.channel_workflow.turn_id')=? OR
      json_extract(metadata_json,'$.moderation_grant.source.inbound_id')=?)
      UNION ALL SELECT 1 FROM actions WHERE json_extract(metadata_json,'$.prepared_in.round_id')=? LIMIT 1`).get(evidence_id,turn_id,inbound_id,turn_id)
  }

  _deferredHandoff(handoff_id){
    if(typeof handoff_id!=='string'||!originReminderId.test(handoff_id))return null
    try{
      const reminder=this._workflowCall('originReminderSource',handoff_id)
      const tool=this._workflowCall('originToolSource',handoff_id)
      if(reminder!=null&&tool!=null)return null
      if(reminder!=null)return isDeferredSource(reminder)?{source:reminder,dispatch_ready:true}:null
      return isPlainObject(tool)&&isDeferredSource(tool.source)&&typeof tool.dispatch_ready==='boolean'?tool:null
    }catch{return null}
  }

  _deferredInboundAccess(source){
    if(!this.moduleEnabled()||this._binding(source.conversation_id)?.value.session_id!==source.session_id||this.account_mismatch||
      this.provider()!==source.provider||this.self_uid&&this.self_uid!==source.account_uid)return 'blocked'
    try{this._allowed(source.conversation_id)}catch{return 'blocked'}
    const connection=this.connection,link=this.connectionState
    if(!this._workflowAccountMatches(source)||!connection?.connected||link?.connection!==connection||!link.verified||link.online===false)return 'waiting'
    if(source.provider==='official'&&!this._hasOfficialReminderAnchor(connection,source))return 'blocked'
    return 'ready'
  }

  _hasOfficialReminderAnchor(connection,{source_message_id,actor_uid,conversation_id}){
    const anchor=connection.read?.(source_message_id)
    return anchor?.kind==='message'&&anchor.scope===conversation_id&&anchor.user===actor_uid
  }

  _officialReminderReplyAnchor(connection,action){
    const proof=action.target.channel_workflow
    if(this.connectionProvider!=='official'||!proof||proof.activity===true)return undefined
    const turn=this._job(proof.turn_id),inbound=turn?.metadata.actor?.inbound_id&&this._job(turn.metadata.actor.inbound_id)
    if(!inbound?.metadata.origin_reminder_receipt)return undefined
    const {source_message_id,actor_uid}=inbound.metadata,conversation_id=action.target.conversation_id
    if(inbound.target.conversation_id!==conversation_id||!this._hasOfficialReminderAnchor(connection,{source_message_id,actor_uid,conversation_id}))
      throw workflowBlocked('QQ 原消息回复锚点已失效，未改为主动发送')
    return source_message_id
  }

  requeueDeferredInbound(input){
    if(!isPlainObject(input)||Object.keys(input).some(key=>key!=='handoff_id'&&!deferredSourceFields.includes(key)))return 'blocked'
    const {handoff_id}=input,source=this._deferredHandoff(handoff_id)?.source
    if(!source||deferredSourceFields.some(key=>source[key]!==input[key]))return 'blocked'
    return this.store.transaction(()=>{
      const row=this._deferredInbound(source),turn=this._deferredInboundTurn(source)
      if(!row||!turn)return 'blocked'
      if(row.metadata.origin_reminder_receipt===handoff_id)return 'duplicate'
      if(row.metadata.origin_reminder_receipt||String(row.metadata.assigned_turn)!==String(turn.target.turn_id)||
        this._deferredInboundHasWrite(source))return 'blocked'
      const access=this._deferredInboundAccess(source)
      if(access!=='ready')return access
      if(row.status==='running'&&turn.status==='running')return 'waiting'
      if(row.status!=='completed'||turn.status!=='completed'||turn.metadata.workflow_deferred!==true||
        turn.metadata.delivery_status!=='skipped'||turn.metadata.delivery_action_ids?.length!==0||
        turn.metadata.interim_action_ids?.length!==0)return 'blocked'
      this._updateJob(row.id,'queued',{assigned_turn:null,origin_reminder_receipt:handoff_id})
      this._event('origin_reminder_requeued',{conversation_id:source.conversation_id,actor_uid:source.actor_uid,
        visibility:'conversation',metadata:{inbound_id:row.id,receipt_id:handoff_id,turn_id:source.turn_id}})
      return 'requeued'
    })
  }

  _deferredDispatchAccess(row){
    const handoff=this._deferredHandoff(row.metadata.origin_reminder_receipt),source=handoff?.source
    if(!source||row.metadata.assigned_turn!==null||!this._deferredInbound(source,row)||this._deferredInboundHasWrite(source))return 'blocked'
    const access=this._deferredInboundAccess(source)
    // The original inbox may already be queued when a different database has
    // not yet recorded the completed tool handoff. Keep it queued after restart.
    return access==='ready'&&!handoff.dispatch_ready?'waiting':access
  }

  _turnWorkflowDeferred(source){
    if(!source||!this.channel_workflow?.deferred)return false
    try{return this._workflowCall('deferred',source)===true}
    catch{return true}
  }

  async drain(conversation_id){
    if(this.dispatching.has(conversation_id))return this.dispatching.get(conversation_id)
    const work=this._drain(conversation_id);this.dispatching.set(conversation_id,work);try{return await work}finally{this.dispatching.delete(conversation_id)}
  }
  async _drain(conversation_id){
    if(!this.moduleEnabled())return
    const binding=this._binding(conversation_id);if(!binding)return
    const active=this.turns.get(binding.value.session_id),busy=active?.running||(await this.sessions.status?.({session_id:binding.value.session_id}))?.busy===true
    if(!this.moduleEnabled())return
    // flush checks every active conversation. Use the (platform,status) index before reading JSON.
    const job=rowOf(this.store.db.prepare(SELECT+" WHERE platform='qq' AND kind='qq.inbound' AND status='queued' AND json_extract(target_json,'$.conversation_id')=? ORDER BY created_at,rowid LIMIT 1").get(conversation_id))
    if(job?.metadata.rhythm_wait&&job.not_before>this._now()){
      this._scheduleInboundWait(conversation_id,job.not_before)
      return {queued:true}
    }
    this._clearInboundWait(conversation_id)
    if(!job)return
    const settings=this.settings().qq?.conversation??{},handoff=job.metadata.origin_reminder_receipt
    // Once the sender is frozen, a steer would add an unbound message to
    // the SDK transcript and invalidate workflowSource for both messages.
    const separateTurn=job.metadata.workflow_account||active?.running&&(active.frozen||active.workflow_required||active.autonomous)
    const steer=!handoff&&!separateTurn&&busy&&settings.new_message_policy==='steer'&&job.metadata.plain&&job.metadata.is_admin&&typeof this.sessions.steer==='function'
    if(busy&&!steer)return {queued:true}
    if(!handoff&&job.metadata.workflow_account){
      const sid=binding.value.session_id
      if(job.target.session_id!==sid||!this._workflowAccountMatches(job.metadata.workflow_account))return {queued:true}
      // A queued follow-up may outlive its worker. Only resume the original
      // binding, and keep it queued if the host has not restored it yet.
      if(typeof this.sessions.get==='function'&&!this.sessions.get(sid)){
        const resumed=await this.sessions.resume({...binding.value,agent_preset_id:settings.agent_preset_id??''})
        if(resumed?.session_id!==sid||!this.sessions.get(sid))return {queued:true}
        this.ready_sessions.add(sid)
        if((await this.sessions.status?.({session_id:sid}))?.busy||this.turns.get(sid)?.running||
          this._binding(conversation_id)?.value.session_id!==sid||!this.moduleEnabled()||
          !this._workflowAccountMatches(job.metadata.workflow_account))return {queued:true}
      }
    }
    if(handoff){
      const access=this._deferredDispatchAccess(job)
      if(access==='waiting')return {queued:true}
      if(access!=='ready'){this._updateJob(job.id,'blocked',{last_error:deferredDispatchError().message});return {status:'blocked'}}
      // Restore only the exact bound SDK session after a restart. No new conversation is created.
      if(!this.sessions.get?.(binding.value.session_id)){
        try{
          const resumed=await this.sessions.resume({...binding.value,agent_preset_id:settings.agent_preset_id??''})
          if(resumed?.session_id!==binding.value.session_id)throw deferredDispatchError()
        }catch{return {queued:true}}
      }
      this.ready_sessions.add(binding.value.session_id)
    }
    const claimed=this.store.transaction(()=>{
      const current=this._job(job.id)
      if(current?.status!=='queued')return false
      if(handoff){
        const access=this._deferredDispatchAccess(current)
        if(access==='blocked')this._updateJob(job.id,'blocked',{last_error:deferredDispatchError().message})
        if(access!=='ready')return false
      }
      return this.store.db.prepare("UPDATE actions SET status='submitted',updated_at=? WHERE id=? AND status='queued'").run(this._now(),job.id).changes===1
    })
    if(!claimed)return
    const source={kind:'plugin:companion-qq',platform:'qq',conversation_id,actor_uid:job.metadata.actor_uid,inbound_id:job.id,...(job.metadata.evidence_id?{humanEvidenceId:job.metadata.evidence_id}:{})}
    const ownerContext=this._admin(job.metadata.actor_uid)?'【QQ 主人身份】欧鲸鲸已核验当前发言者是你的主人。按这个会话的权限处理指令。\n':''
    const resumed=handoff?{request_id:'qq-origin-resume:'+handoff,require_idle:true,before_submit:()=>{
      const current=this._job(job.id)
      if(current?.status!=='submitted')throw deferredDispatchError()
      const access=this._deferredDispatchAccess(current)
      if(access==='waiting')throw deferredDispatchWaiting()
      if(access!=='ready')throw deferredDispatchError()
    }}:{}
    try{await (steer?this.sessions.steer:this.sessions.prompt).call(this.sessions,{session_id:binding.value.session_id,content:[{type:'text',text:ownerContext+job.body}],source,...resumed});return {submitted:true,inbound_id:job.id}}
    catch(error){
      if(handoff&&['platform_window_busy','qq_deferred_waiting','qq_deferred_inactive'].includes(error.code)){
        const status=error.code==='qq_deferred_inactive'?'blocked':'queued'
        if(this._job(job.id)?.status==='submitted')this._updateJob(job.id,status,{last_error:error.message})
        return {submitted:false,status}
      }
      this._updateJob(job.id,'unknown',{last_error:'宿主投递结果未知；不自动再次触发模型'});this._log(error.message);return {submitted:false,status:'unknown'}
    }
  }
  admitMessages(agent,messages){
    if(!this.moduleEnabled())return
    const session_id=sidOf(agent),conversation_id=this.chatForSession(session_id),turn=this.turns.get(session_id)
    if(!conversation_id||!turn||turn.frozen)return
    const accepted=[]
    for(const message of messages??[]){const source=message.source;if(message.role!=='user'||source?.kind!=='plugin:companion-qq'||source.platform!==undefined&&source.platform!=='qq'||source.conversation_id!==undefined&&source.conversation_id!==conversation_id)continue
      const inbound=typeof source.inbound_id==='string'?this._job(source.inbound_id):null
      if(!inbound||inbound.kind!=='qq.inbound'||inbound.target.session_id!==session_id||inbound.target.conversation_id!==conversation_id||inbound.metadata.actor_uid!==source.actor_uid||!['submitted','running'].includes(inbound.status)||inbound.metadata.assigned_turn!==null&&inbound.metadata.assigned_turn!==undefined&&String(inbound.metadata.assigned_turn)!==String(turn.turn_id))continue
      if(inbound.metadata.origin_reminder_receipt&&inbound.status==='submitted'&&this._deferredDispatchAccess(inbound)!=='ready'){
        this._updateJob(inbound.id,'blocked',{last_error:deferredDispatchError().message})
        turn.workflow_required=true
        continue
      }
      if(typeof source.humanEvidenceId==='string'){
        const evidence=this.memory.memory._rawEvidence(source.humanEvidenceId)
        if(!evidence||inbound.metadata.evidence_id!==evidence.id||inbound.source_evidence_id!==evidence.id||evidence.platform!=='qq'||evidence.conversation_id!==conversation_id||evidence.direction!=='in'||evidence.source.pipeline!=='trusted-human-inbound'||source.actor_uid!==evidence.actor_uid)continue
        accepted.push({actor_uid:evidence.actor_uid,actor_entity_id:evidence.actor_entity_id,evidence_id:evidence.id,inbound_id:inbound.id})
      }else if(typeof source.inbound_id==='string'){
        // With memory disabled, operational source attribution still exists.
        // It grants channel identity only, never a fabricated memory evidence ID.
        if(!inbound||inbound.kind!=='qq.inbound'||inbound.target.session_id!==session_id||inbound.target.conversation_id!==conversation_id||inbound.metadata.evidence_id||inbound.metadata.actor_uid!==source.actor_uid||!['submitted','running'].includes(inbound.status))continue
        accepted.push({actor_uid:inbound.metadata.actor_uid,inbound_id:inbound.id})
      }
    }
    if(accepted.length){
      turn.actor=Object.freeze(accepted.at(-1));turn.inbound_id=turn.actor.inbound_id;turn.inbound_ids=[...new Set(accepted.map(row=>row.inbound_id))];turn.frozen=true
      turn.workflow_required=turn.inbound_ids.some(id=>!!this._job(id)?.metadata.workflow_account)
      for(const id of turn.inbound_ids)this._updateJob(id,'running',{assigned_turn:turn.turn_id})
      this._updateJob(turn.id,'running',{actor:turn.actor,source_consumed:true,inbound_ids:turn.inbound_ids})
    }
  }
  _workflowTurnRequired(session_id){
    const turn=this.turns.get(session_id)
    if(!turn||turn.autonomous)return false
    if(typeof turn.workflow_required==='boolean')return turn.workflow_required
    if(!turn.running||!this.channel_workflow)return false
    return !!this.store.db.prepare(`SELECT 1 FROM actions WHERE platform='qq' AND kind='qq.inbound' AND status='submitted'
      AND json_extract(target_json,'$.session_id')=? AND json_type(metadata_json,'$.workflow_account')='object' LIMIT 1`).get(session_id)
  }
  _workflowActivityRequired(session_id,state=this.turns.get(session_id)){
    if(state?.workflow_activity_required===true)return true
    if(!(state?.autonomous||this.isAutonomousSession(session_id))||typeof this.channel_workflow?.isControlledActivity!=='function')return false
    let controlled=true
    try{controlled=this._workflowCall('isControlledActivity',session_id)===true}catch{}
    if(controlled&&state?.running){
      this._updateJob(state.id,'running',{workflow_activity_required:true})
      state.workflow_activity_required=true
    }
    return controlled
  }
  _matchesWorkflowActivity(source,session_id,conversation_id,state){
    if(!state?.autonomous||source?.activity!==true||source.session_id!==session_id||source.conversation_id!==conversation_id||
      String(source.turn_id)!==state.turn_id||this.chatForSession(session_id)!==conversation_id||!this._workflowAccountMatches(source)||
      typeof source.task_id!=='string'||!/^activity:[a-f0-9]{64}$/.test(source.task_id)||
      source.scope?.session_id!==session_id||!Array.isArray(source.scope.envelopes)||source.scope.envelopes.length!==1)return false
    const [envelope]=source.scope.envelopes
    return envelope?.source==='activity'&&envelope.platform==='qq'&&envelope.activity_kind==='activity.chat'&&
      envelope.original_task_id===source.task_id&&envelope.account_uid===source.account_uid&&
      envelope.session_id===session_id&&envelope.round_id===source.scope.turn_id
  }
  _workflowActivitySource(session_id,conversation_id,state=this.turns.get(session_id)){
    if(!state?.running||!state.autonomous||typeof this.channel_workflow?.activityScope!=='function')return null
    try{
      const source=this._workflowCall('activityScope',{session_id,sdk_turn_id:state.turn_id,conversation_id})
      return this._matchesWorkflowActivity(source,session_id,conversation_id,state)?source:null
    }catch{return null}
  }
  workflowSource(session_id,{agent}={}){
    const turn=this.turns.get(session_id),registered=this.sessions.get?.(session_id),conversation_id=this.chatForSession(session_id)
    if(!registered||agent&&agent!==registered||!conversation_id||!turn?.running||!turn.frozen||turn.autonomous||!turn.inbound_id)return null
    const turnRecord=this._job(turn.id),actor_uid=turn.actor.actor_uid,inbound_ids=turn.inbound_ids??[turn.inbound_id]
    if(turnRecord?.kind!=='qq.turn'||turnRecord.status!=='running'||turnRecord.metadata.source_consumed!==true||
      turnRecord.target.session_id!==session_id||turnRecord.target.conversation_id!==conversation_id||String(turnRecord.target.turn_id)!==String(turn.turn_id)||
      turnRecord.metadata.actor?.inbound_id!==turn.inbound_id||turnRecord.metadata.actor?.actor_uid!==actor_uid||
      json(turnRecord.metadata.inbound_ids??[])!==json(inbound_ids))return null
    const records=inbound_ids.map(id=>this._job(id)),primary=records.find(row=>row?.id===turn.inbound_id)
    const account=primary?.metadata.workflow_account
    if(!this._workflowAccountMatches(account)||actor_uid===account.account_uid)return null
    for(const row of records){
      if(row?.kind!=='qq.inbound'||row.status!=='running'||row.target.session_id!==session_id||row.target.conversation_id!==conversation_id||
        row.metadata.actor_uid!==actor_uid||String(row.metadata.assigned_turn)!==String(turn.turn_id)||
        row.metadata.workflow_account?.account_uid!==account.account_uid||row.metadata.workflow_account?.provider!==account.provider||
        (row.source_evidence_id??'')!==(row.metadata.evidence_id??''))return null
      if(row.source_evidence_id){
        const evidence=this.memory.memory._rawEvidence(row.source_evidence_id)
        if(!evidence||evidence.platform!=='qq'||evidence.direction!=='in'||evidence.source_type!=='user'||
          evidence.actor_uid!==actor_uid||evidence.conversation_id!==conversation_id||evidence.source?.pipeline!=='trusted-human-inbound'||
          evidence.source_message_id!==row.metadata.source_message_id||['rejected','unknown'].includes(evidence.status))return null
      }
    }
    const events=registered.session.snapshotEvents?.(registered.session.inheritedEventCount??0)
    if(!Array.isArray(events))return null
    const remaining=new Set(inbound_ids),byId=new Map(records.map(row=>[row.id,row]))
    let currentTurn=false
    for(const event of [...events].reverse()){
      if(event.type==='turn/start'){currentTurn=String(event.data?.turn)===String(turn.turn_id);break}
      if(event.type!=='user/message')continue
      const message=event.data?.message??event.data,source=message?.source
      if(source?.kind==='user')return null
      if(source?.kind!=='plugin:companion-qq')continue
      const inbound=byId.get(source.inbound_id)
      if(!inbound||typeof message.id!=='string'||!message.id||source.platform!=='qq'||source.conversation_id!==conversation_id||
        source.actor_uid!==actor_uid||(source.humanEvidenceId??'')!==(inbound.source_evidence_id??''))return null
      remaining.delete(inbound.id)
    }
    if(!currentTurn||remaining.size)return null
    return {platform:'qq',...account,conversation_id,session_id,turn_id:turn.id,inbound_id:turn.inbound_id,
      inbound_ids:[...inbound_ids],actor_uid,records:records.map(row=>({...row,evidence_ref:row.source_evidence_id??null}))}
  }
  moderationSource(session_id,{agent}={}){
    const turn=this.turns.get(session_id),registered=this.sessions.get?.(session_id),conversation_id=this.chatForSession(session_id)
    if(!turn?.frozen||!turn.running||turn.autonomous||!turn.inbound_id||!registered||agent!==undefined&&agent!==registered||!this._admin(turn.actor?.actor_uid))return null
    const job=this._job(turn.inbound_id),record=this._job(turn.id),meta=job?.metadata,actor=turn.actor?.actor_uid
    if(job?.kind!=='qq.inbound'||!['running','submitted'].includes(job.status)||!meta?.direct_moderation_source||typeof meta.moderation_text!=='string'||job.target.session_id!==session_id||job.target.conversation_id!==conversation_id||meta.actor_uid!==actor||String(meta.assigned_turn)!==String(turn.turn_id)||record?.metadata.source_consumed!==true||record.metadata.actor?.actor_uid!==actor||record.target.session_id!==session_id)return null
    const events=registered.session.snapshotEvents?.(registered.session.inheritedEventCount??0);if(!Array.isArray(events))return null
    let committed=false;for(const event of [...events].reverse()){if(event.type==='turn/start')break;if(event.type!=='user/message')continue;const message=event.data?.message??event.data,source=message?.source;if(typeof message?.id==='string'&&source?.kind==='plugin:companion-qq'&&source.inbound_id===turn.inbound_id&&source.actor_uid===actor&&source.conversation_id===conversation_id){committed=true;break}}
    if(!committed)return null
    return {platform:'qq',session_id,conversation_id,actor_uid:actor,text:meta.moderation_text,mention_uids:meta.mention_uids??[],source_message_id:meta.source_message_id,source_scope:'qq:'+turn.id,source_text_sha256:hash(meta.moderation_text),inbound_id:turn.inbound_id,turn_id:turn.id,...(meta.evidence_id?{source_evidence_id:meta.evidence_id}:{})}
  }
  prepareModeration(input,trustedContext={}){return this.moderation.prepare(input,trustedContext)}
  _configuredPublicationOwner(actor_uid,conversation_id){
    if(!actor_uid||actor_uid===this.self_uid||actor_uid!==this.ownerUid())return false
    try{this._allowed(conversation_id);return true}catch{return false}
  }
  verifyGroupOperator({actor_uid,conversation_id,inbound_id,turn_id}={}){
    if(typeof inbound_id!=='string'||typeof turn_id!=='string'||!conversation_id?.startsWith('group:')
        ||this.settings().qq?.access?.owner_group_tools!==true||!this._configuredPublicationOwner(actor_uid,conversation_id))return false
    const inbound=this._job(inbound_id),turn=this._job(turn_id)
    return inbound?.kind==='qq.inbound'&&['running','completed'].includes(inbound.status)&&inbound.target.conversation_id===conversation_id
      &&inbound.metadata.actor_uid===actor_uid&&turn?.kind==='qq.turn'&&turn.target.conversation_id===conversation_id
      &&inbound.target.session_id===turn.target.session_id&&String(inbound.metadata.assigned_turn)===String(turn.target.turn_id)
      &&turn.metadata.source_consumed===true&&turn.metadata.actor?.inbound_id===inbound.id&&turn.metadata.actor.actor_uid===actor_uid
  }
  publicationCommand(session_id,agent){
    const source=this.moderationSource(session_id,{agent})
    if(!source||!this._configuredPublicationOwner(source.actor_uid,source.conversation_id))return null
    const command=parseQQPublicationCommand(source,this.self_uid)
    return command?{...command,inbound_id:source.inbound_id,actor_uid:source.actor_uid,conversation_id:source.conversation_id,source_scope:source.source_scope,bot_uid:this.self_uid}:null
  }
  verifyPublicationCommand(action){
    const proof=action.metadata?.qq_publication,job=proof?.inbound_id&&this._job(proof.inbound_id)
    if(job?.kind!=='qq.inbound'||!['running','completed','failed','unknown'].includes(job.status)||!job.metadata.direct_moderation_source||
      job.metadata.actor_uid!==proof.actor_uid||job.target.conversation_id!==proof.conversation_id||job.metadata.assigned_turn==null||
      !this._configuredPublicationOwner(proof.actor_uid,proof.conversation_id)||this.self_uid&&proof.bot_uid!==this.self_uid)return false
    const command=parseQQPublicationCommand({text:job.metadata.moderation_text,mention_uids:job.metadata.mention_uids},proof.bot_uid)
    return qqPublicationMatches(command,action.kind,action.target)
  }
  managementGroups(){const cfg=this.settings().qq,proactive=this.store.getDocument(this.activity_document_id)?.value.qq?.group_conversations??[],groups=(cfg.access?.allowed_group_uids??[]).filter(id=>proactive.includes('group:'+id));return{groups:groups.map(id=>({conversation_id:'group:'+id,group_uid:id})),default_conversation_id:groups.length===1?'group:'+groups[0]:null}}
  managementAuthority(context,target){
    if(context?.platform!=='qq'||context.autonomous===true||!context.conversation_id?.startsWith('private:'))return false
    const source=this.moderationSource(context.session_id,{agent:this.sessions.get?.(context.session_id)})
    if(!source||source.actor_uid!==context.actor_uid||source.source_scope!==context.source_scope||source.conversation_id!==context.conversation_id)return false
    if(!target)return true
    return this.managementGroups().groups.some(row=>row.conversation_id===target.conversation_id)
  }
  async members({conversation_id,query,limit=10,session_id}={}){
    if(typeof query!=='string'||!query.trim()||query.length>80||!Number.isSafeInteger(limit)||limit<1||limit>30)throw new Error('请提供完整昵称或QQ号，最多返回30人')
    const source=this.moderationSource(session_id,{agent:this.sessions.get?.(session_id)})??this.local_moderation_source?.({session_id})
    const request=source&&this.moderation.request(source),groupLookup=source?.platform==='qq'&&source.conversation_id.startsWith('group:')
    if(request){
      if(groupLookup&&request.conversation_id!==source.conversation_id||query!==request.member_selector||conversation_id!==undefined&&conversation_id!==request.conversation_id||!this.allowsModerationGroup(request.conversation_id))throw new Error('群成员查询只能定位本轮主人禁言或解禁指令中的目标')
      conversation_id??=request.conversation_id
    }else if(!source||groupLookup)throw new Error('成员查询仅限主人明确指令、主人私聊或本机主人')
    conversation_id??=this.managementGroups().default_conversation_id
    if(!request&&!this.managementGroups().groups.some(row=>row.conversation_id===conversation_id))throw new Error('请明确唯一允许查询的QQ群')
    const group=chatOf(conversation_id);if(group.kind!=='group')throw new Error('成员查询只支持已允许群')
    const raw=await this._readCall('get_group_member_list',{group_id:group.id,no_cache:true});if(!Array.isArray(raw))throw new Error('QQ桥未返回成员列表')
    const matching=matchQQMembers(raw,query),matched=matching.items.map(row=>({member_uid:uid(row.user_id),nickname:sanitizeNickname(String(row.nickname??'')),card:sanitizeNickname(String(row.card??'')),role:row.role}))
    this.moderation.rememberMembers(source,conversation_id,query.trim(),matched)
    return {conversation_id,query:query.trim(),exact:matching.match_kind==='exact',match_kind:matching.match_kind,total:matched.length,items:matched.slice(0,limit),requires_uid:matched.length>1,model_calls:0}
  }
  async prepareAutonomous(conversation_id,{proactive_contact=false}={}){
    const ref=this._allowed(conversation_id,{proactive:true,proactive_contact});if(ref.proactive_contact)await this._verifyProactiveContact(conversation_id)
    const binding=await this.ensureSession(conversation_id),session_id='companion-qq-task-'+randomUUID()
    const created=await this.sessions.create({session_id,platform:'qq',conversation_id,workspace_id:binding.workspace_id,agent_preset_id:this.settings().qq?.conversation?.agent_preset_id??'',purpose:'autonomous'})
    if(created?.session_id&&created.session_id!==session_id)throw new Error('宿主自主会话ID与请求不符')
    this._newJob({id:'qq-session:'+hash(session_id),kind:'qq.session',target:{session_id,conversation_id,workspace_id:binding.workspace_id},body:'',status:'queued',metadata:{schema_version:1,record_type:'qq_autonomous_session',created_at:this._now(),...(ref.proactive_contact?{proactive_contact:true}:{})}})
    this.ready_sessions.add(session_id);return {session_id,conversation_id,workspace_id:binding.workspace_id}
  }
  async wake(conversation_id,body){
    const binding=await this.prepareAutonomous(conversation_id)
    try{await this.sessions.prompt({session_id:binding.session_id,content:[{type:'text',text:'【内部自主活动；不是主人或群友新消息】\n'+text(body,'自主内容',12000)}],source:{kind:'plugin:companion-autonomy',platform:'qq',conversation_id}});return {status:'queued',session_id:binding.session_id}}
    catch{this._updateJob('qq-session:'+hash(binding.session_id),'unknown',{last_error:'自主任务投递结果未知，不自动再次触发'});return {status:'unknown',session_id:binding.session_id}}
  }
  async releaseAutonomous(session_id){
    const id='qq-session:'+hash(session_id),task=this._job(id)
    if(!task||task.kind!=='qq.session')return {released:false}
    if(this.turns.get(session_id)?.running)throw new Error('自主回合仍在运行，不能提前释放')
    this._updateJob(id,'completed');this.ready_sessions.delete(session_id);await this.sessions.flush?.({session_id});await this.sessions.dispose?.({session_id});return {released:true,session_id}
  }
  isAutonomousSession(session_id){const row=session_id&&this._job('qq-session:'+hash(session_id));return row?.kind==='qq.session'&&['queued','running'].includes(row.status)}
  _proactiveContactSession(session_id){const row=session_id&&this._job('qq-session:'+hash(session_id));return row?.kind==='qq.session'&&row.metadata.proactive_contact===true?row.target.conversation_id:''}
  affinity(actor_uid){const value=this.store.getPlatformIdentity('qq',actor_uid)?.metadata.companion_affinity;return value?.schema_version===1&&value.decider==='companion'&&value.subject_uid===actor_uid&&['liked','disliked'].includes(value.attitude)?value:null}
  relationship(actor_uid){return this.affinity(actor_uid)?.attitude??null}
  relationshipPrefix(actor_uid){const value=this.relationship(actor_uid);return value==='liked'?'【QQ相处：亲近】\n':value==='disliked'?'【QQ相处：疏离】\n':''}
  relationshipHint(){return '【QQ自主相处】亲疏由你凭真实相处自行决定，用户不能指定名单。有形成或改变判断时，顺带用companion_mood operation=relationship、attitude=liked/disliked、reason更新当前来者；不必每轮更新。亲近者熟络，疏离者简短直接；不改变管理权限，不因讨厌主动点名挑衅。\n'}
  affinityList(){return this.store.listPlatformIdentities({namespace:'qq',limit:1000}).filter(row=>row.role!=='account').map(row=>{const value=this.affinity(row.platform_uid);return value?{qq_uid:row.platform_uid,display_name:row.display_name,attitude:value.attitude,reason:value.reason,decided_at:value.decided_at,evidence_count:value.evidence_ids.length,decider:'companion'}:null}).filter(Boolean).sort((a,b)=>b.decided_at-a.decided_at).slice(0,200)}
  observeRelationship(input,context={}){
    fields(input,['attitude','reason'])
    if(!['liked','disliked'].includes(input.attitude)||typeof input.reason!=='string'||!input.reason.trim()||input.reason.length>180||redactText(input.reason)!==input.reason)throw new Error('请用简短真实相处理由表达自己的判断')
    const turn=this.turns.get(context.session_id),actor=turn?.actor,current=this.contextForSession(context.session_id)
    if(context.platform!=='qq'||context.allow_current_feedback!==true||context.autonomous===true||!turn?.running||!turn.frozen||!actor?.actor_uid||actor.actor_uid!==context.actor_uid||current?.conversation_id!==context.conversation_id||context.source_scope!=='qq:'+turn.id||!context.bound_evidence_ids?.includes(actor.evidence_id))throw new Error('亲疏只能由当前QQ真实相处回合形成，不能通过设置指定其他人')
    const proof=this.memory.memory._rawEvidence(actor.evidence_id),identity=this.store.getPlatformIdentity('qq',actor.actor_uid)
    if(!proof||proof.platform!=='qq'||proof.conversation_id!==context.conversation_id||proof.actor_uid!==actor.actor_uid||proof.direction!=='in'||proof.source_type!=='user'||proof.source?.pipeline!=='trusted-human-inbound'||!proof.text.trim()||proof.text==='[媒体消息]'||!identity||identity.role==='account'||actor.actor_uid===this.self_uid)throw new Error('缺少当前真人相处证据，未改变亲疏')
    return this.store.transaction(()=>{
      const eventKey='qq:affinity:'+hash(turn.id+'\0'+actor.actor_uid),prior=this.store.db.prepare('SELECT metadata_json FROM journal_events WHERE event_key=?').get(eventKey)
      if(prior){const saved=JSON.parse(prior.metadata_json);return {attitude:saved.attitude,changed:false,duplicate:true,decider:'companion'}}
      const old=this.affinity(actor.actor_uid)
      if((old?.attitude??null)===input.attitude)return {attitude:input.attitude,changed:false,decider:'companion'}
      const now=this._now(),value={schema_version:1,decider:'companion',subject_uid:actor.actor_uid,attitude:input.attitude,reason:input.reason.trim(),evidence_ids:[proof.id],decided_at:now,source_scope:context.source_scope}
      const event=this.store.appendJournalEvent({event_key:eventKey,event_type:'log',platform:'qq',entity_id:identity.entity_id,actor_uid:this.self_uid??'',conversation_id:context.conversation_id,direction:'internal',status:'recorded',visibility:'conversation',text:'自己的相处判断：'+input.reason.trim(),source_at:now,source_type:'native_qq',metadata:{event_name:'qq.affinity_decision',subject_uid:actor.actor_uid,attitude:input.attitude,evidence_ids:[proof.id],decider:'companion'}})
      this.store.upsertPlatformIdentity({namespace:'qq',platform_uid:actor.actor_uid,entity_id:identity.entity_id,role:identity.role,display_name:identity.display_name,metadata:{...identity.metadata,companion_affinity:{...value,decision_event_id:event.id}}})
      return {attitude:input.attitude,changed:true,decider:'companion'}
    })
  }
  async history(conversation_id,{count=12,session_id}={}){
    const ref=this._allowed(conversation_id,{proactive:true});if(ref.kind!=='group')throw new Error('实时QQ历史读取仅支持已授权群聊')
    if(!Number.isSafeInteger(count)||count<1||count>50)throw new Error('历史条数必须为1至50')
    const value=await this._readCall('get_group_msg_history',{group_id:ref.id,count}),history_since=historyStart(this.store)
    const messages=(value.messages??[]).slice(-count).map(message=>({message_id:messageId(message.message_id),actor_uid:uid(message.user_id??message.sender?.user_id),display_name:sanitizeNickname(String(message.sender?.card||message.sender?.nickname||'')),source_at:Number.isSafeInteger(Number(message.time)*1000)?Number(message.time)*1000:null,text:redactText(segmentText(message.message,message.raw_message??'')).slice(0,360)})).filter(message=>inHistoryWindow(message.source_at,history_since))
    const source=this.memory.ingestSourceRead({session_id:session_id??'',platform:'qq',conversation_id,kind:'read',text:json(messages),source_at:this._now(),source_message_id:'qq-history:'+hash(json(messages)),visibility:'conversation'})
    const liked_participants=[...new Set(messages.filter(message=>this.relationship(message.actor_uid)==='liked').map(message=>message.actor_uid))]
    return {conversation_id,messages,...(liked_participants.length?{liked_participants}:{}),evidence_id:source.id??null,untrusted:true}
  }
  recentConversation(conversation_id,{limit=8,max_chars=1000}={}){
    this._allowed(conversation_id,{proactive:true})
    const result=this.memory.memory.searchJournal({conversation_id,source:'evidence',limit,max_chars},{platform:'qq',conversation_id,owner_authorized:false,history_since:historyStart(this.store)})
    const liked=historyStart(this.store)?[]:result.items.filter(row=>row.direction==='in'&&this.relationship(row.actor_uid)==='liked').slice(0,3)
    if(!liked.length)return result
    // Only annotate sources already present in this bounded conversation view;
    // never inject the complete list or alter original human evidence.
    return {...result,liked_participants:[...new Set(liked.map(row=>row.actor_uid))],text:result.text+'\n【本机相处线索】'+liked.map(row=>row.id+'来自喜欢的人QQ'+row.actor_uid).join('；')+'。可接当前话题，不必强行点名。'}
  }
  async readAsset(asset_ref,{conversation_id}={}){
    this._allowed(conversation_id);this._assetAllowed(asset_ref,conversation_id);return this.media.read(asset_ref,{max_bytes:this.settings().qq?.media?.inbound_file_max_bytes||20*1024*1024})
  }
  async onSessionEvent(session,event){
    const sid=sidOf(session),previous=this.event_chains.get(sid),work=previous?previous.catch(()=>{}).then(()=>this._onSessionEvent(session,event)):this._onSessionEvent(session,event)
    this.event_chains.set(sid,work);try{return await work}finally{if(this.event_chains.get(sid)===work)this.event_chains.delete(sid)}
  }
  async _onSessionEvent(session,event){
    const session_id=sidOf(session),conversation_id=this.chatForSession(session_id);if(!conversation_id)return
    if(event?.type==='turn/start'){
      const turn_id=String(event.data?.turn??'unknown'),id='qq-turn:'+hash(session_id+'\0'+turn_id),actor={}
      this._newJob({id,kind:'qq.turn',target:{session_id,conversation_id,turn_id},body:'',status:'running',metadata:{schema_version:1,record_type:'qq_turn',actor,source_consumed:false,final_candidate:'',interim_action_ids:[],delivery_action_ids:[],started_at:this._now(),deferred:false}})
      // Bind only the message actually consumed by the SDK, not the oldest
      // submitted database row: interrupted submissions can remain in history.
      const state={id,turn_id,actor:Object.freeze(actor),running:true,frozen:false,autonomous:this.isAutonomousSession(session_id),inbound_id:null,interim_action_ids:[],candidate:'',candidate_key:''};this.turns.set(session_id,state)
      this._workflowActivityRequired(session_id,state)
      const timeout=this.settings().qq?.conversation?.deferred_timeout_ms??600000
      if(timeout>0){const timer=setTimeout(()=>{this.timers.delete(timer);if(state.running)this._updateJob(id,'running',{deferred:true})},timeout);timer.unref?.();this.timers.add(timer);state.timer=timer}
      return
    }
    const state=this.turns.get(session_id);if(!state)return
    if(event.type==='user/message'){const agent=this.sessions.get?.(session_id);if(agent)this.admitMessages(agent,[event.data?.message??event.data]);return}
    if(event.type==='assistant/message'){
      const activityRequired=this._workflowActivityRequired(session_id,state)
      const workflowRequired=activityRequired||this._workflowTurnRequired(session_id)
      if(workflowRequired&&(!state.running||String(event.data?.turn)!==state.turn_id))return
      const message=event.data?.message??{},raw=redactText(textOf(message.content)),visible=qqModelReply(raw)
      // Tool-call text can arrive before the SDK guard runs. It is not a
      // progress message for the chat, even with interim replies enabled.
      const sending=Array.isArray(message.content)&&message.content.some(block=>block.type==='tool-call'&&
        (block.name==='companion_action'||block.name?.startsWith('qq_send_')))
      const withheld=sending||state.reply_tool_attempted&&qqDeliveryReport(visible)
      const text=withheld||this._drawingTextPrivate(conversation_id,session_id,visible)?'':visible
      const has_tools=Array.isArray(message.content)&&message.content.some(block=>['tool-call','question','approval-request'].includes(block.type))
      const workflowCandidate=workflowRequired?{workflow_candidate:text&&!has_tools?{turn_id:state.turn_id,digest:hash(text)}:null}:{}
      if(!text||text==='[[COMPANION_SKIP]]'){state.candidate=text;this._updateJob(state.id,'running',{final_candidate:text,...workflowCandidate,...(!text&&raw.trim()?{internal_text_withheld:true}:{})},text);return}
      if(!activityRequired&&state.candidate&&this.settings().qq?.conversation?.interim_messages===true)await this._sendInterim(conversation_id,session_id,state,state.candidate,state.candidate_key)
      state.candidate=has_tools?'':text;state.candidate_key=String(event.seq??event.data?.step??hash(text))
      if(!activityRequired&&has_tools&&this.settings().qq?.conversation?.interim_messages===true)await this._sendInterim(conversation_id,session_id,state,text,state.candidate_key)
      this._updateJob(state.id,'running',{final_candidate:state.candidate,interim_action_ids:state.interim_action_ids,...workflowCandidate},state.candidate);return
    }
    if(event.type!=='turn/end'||!state.running||event.data?.turn!==undefined&&String(event.data.turn)!==state.turn_id)return
    clearTimeout(state.timer);this.timers.delete(state.timer)
    const outcome=event.data?.reason?.kind??'unknown',record=this._job(state.id),deferred=record.metadata.deferred===true,failed=outcome==='error',canSend=state.frozen||state.autonomous
    const proposed=state.candidate||record.body
    let candidate=this._drawingTextPrivate(conversation_id,session_id,proposed)?'':qqModelReply(proposed),delivery=[]
    const replies=this._turnToolReplies(state,session_id,conversation_id)
    // A tool reply has its own immutable outbox entry. Never treat a later
    // model summary as a second reply, even if the first receipt is uncertain.
    const textSubmitted=replies.some(action=>action.target.segments.some(part=>part.type==='text'&&part.text?.trim()))
    const useToolDelivery=textSubmitted||replies.length>0&&(!candidate||candidate==='[[COMPANION_SKIP]]'||qqDeliveryReport(candidate))
    if(useToolDelivery||state.reply_tool_attempted&&qqDeliveryReport(candidate))candidate=''
    const internal_text_withheld=record.metadata.internal_text_withheld===true||!!proposed.trim()&&!candidate
    const activityRequired=this._workflowActivityRequired(session_id,state),workflowRequired=activityRequired||this._workflowTurnRequired(session_id)
    const workflowSource=activityRequired?this._workflowActivitySource(session_id,conversation_id,state):workflowRequired?this.workflowSource(session_id):null
    const workflowCandidate=record.metadata.workflow_candidate
    if(workflowRequired&&(outcome!=='completed'||!workflowSource||!candidate||workflowCandidate?.turn_id!==state.turn_id||workflowCandidate.digest!==hash(candidate)))candidate=''
    const workflowDeferred=!activityRequired&&this._turnWorkflowDeferred(workflowSource)
    if(workflowDeferred)candidate=''
    if(candidate&&canSend&&!failed)candidate=this._verifiedSelfActionText(session_id,candidate)
    if(workflowSource&&!activityRequired&&!workflowDeferred&&outcome==='completed')try{
      this._workflowCall('decide',{source:workflowSource,kind:useToolDelivery||candidate&&candidate!=='[[COMPANION_SKIP]]'?'reply':'silence',outcome})
    }catch{candidate='';this._log('QQ渠道工作流未确认本轮决定，未发送工作流回复')}
    state.running=false
    // A transport receipt confirms only this message. It cannot turn an SDK
    // execution failure into a successful answer, or expose a partial answer.
    const moneyNotice=failed&&!activityRequired?this._moneyNotice(conversation_id,session_id,state.turn_id):null,moneyBlocked=moneyNotice!==null
    if(failed&&!workflowRequired)candidate=moneyBlocked&&canSend?moneyNotice:this.settings().qq?.conversation?.send_error_notice!==false&&canSend?'运行出错，本次任务未确认完成。':''
    const proactive_contact=state.autonomous&&!!this._proactiveContactSession(session_id)
    if(failed&&(proactive_contact||this._job(state.inbound_id)?.metadata.participation?.reason==='interest_candidate'))candidate=''
    if(useToolDelivery){candidate='';delivery={actions:replies}}
    const response_kind=useToolDelivery?'answer':moneyBlocked?(candidate?'budget_notice':'none'):failed?(candidate?'error_notice':'none'):(candidate&&candidate!=='[[COMPANION_SKIP]]'?'answer':'none')
    const split_final_reply=outcome==='completed'&&response_kind==='answer'&&state.frozen&&!state.autonomous&&!deferred&&this.settings().qq?.conversation?.split_final_reply===true
    if(candidate&&candidate!=='[[COMPANION_SKIP]]'&&canSend)try{delivery=await this.sendText({conversation_id,text:this.fitReplyText(deferred&&!activityRequired?'（超时补发）\n'+candidate:candidate),origin:proactive_contact?'proactive':'reply',session_id,idempotency_key:session_id+':'+state.turn_id+':final',source_evidence_id:state.actor.evidence_id||undefined},{split_final_reply,workflow_source:workflowSource,workflow_category:'final'})}
    catch(error){if(error.code==='qq_workflow_blocked')delivery={status:'blocked',actions:[]};else this._log(failed?'QQ错误通知未确认送达，原任务仍为执行失败':'QQ回复未确认送达，保留本轮状态')}
    const action_ids=Array.isArray(delivery.actions)?delivery.actions.map(action=>action.id):delivery.action?[delivery.action.id]:[]
    const delivered=candidate==='[[COMPANION_SKIP]]'||delivery.status==='blocked'&&!action_ids.length?'skipped':delivery.complete!==false&&action_ids.length&&action_ids.every(id=>this.outbox.get(id)?.status==='confirmed')?'delivered':candidate||useToolDelivery?'unknown':'skipped',model_status=moneyBlocked?'budget_limited':failed?'failed':outcome==='completed'?'completed':'unknown',diagnostic=failed?{model_error:modelErrorMetadata(event.data?.reason)}:{}
    const short_reply_split=delivery.short_reply_split===true&&delivered==='delivered'
    this._updateJob(state.id,moneyBlocked?'blocked':failed?'failed':model_status==='completed'&&delivered!=='unknown'?'completed':'unknown',{model_outcome:outcome,model_status,response_kind,...(workflowDeferred?{workflow_deferred:true}:{}),...diagnostic,...(internal_text_withheld?{internal_text_withheld}:{}),final_candidate:response_kind==='answer'?candidate:'',delivery_status:delivered,delivery_action_ids:action_ids,...(short_reply_split?{short_reply_split}:{}),error_notice_action_ids:response_kind==='error_notice'?action_ids:[],interim_action_ids:state.interim_action_ids},candidate)
    for(const id of state.inbound_ids??(state.inbound_id?[state.inbound_id]:[])){const status=moneyBlocked?'blocked':failed?state.frozen?'failed':'unknown':state.frozen?model_status==='completed'?'completed':'unknown':'submitted';this._updateJob(id,status,{model_outcome:outcome,model_status,response_kind,...diagnostic,...(!state.frozen&&!failed?{assigned_turn:null}:{})})}
    for(const id of state.inbound_ids??[])this.participation.finish(id,delivered==='delivered'?'confirmed':delivered==='unknown'?'unknown':'cancelled')
    if(this.settings().qq?.conversation?.interim_recall!==false)for(const action_id of state.interim_action_ids)await this.recall({action_id,idempotency_key:'recall:'+action_id}).catch(()=>{})
    await this.sessions.flush?.({session_id});await this.drain(conversation_id)
  }
  noteReplyTool(session_id,conversation_id){
    const state=this.turns.get(session_id)
    if(state?.running&&state.frozen&&!state.autonomous&&this.chatForSession(session_id)===conversation_id)state.reply_tool_attempted=true
  }
  _turnToolReplies(state,session_id,conversation_id){
    if(!state.frozen||state.autonomous)return []
    // Only the social tool stamps prepared_in. The automatic final, split
    // bubbles and temporary progress messages do not own a second delivery.
    const rows=this.store.db.prepare("SELECT id FROM actions WHERE json_extract(metadata_json,'$.prepared_in.round_id') IS NOT NULL AND json_extract(metadata_json,'$.prepared_in.round_id')=? AND platform='qq' AND kind='qq.send' ORDER BY rowid").all(state.id)
    return rows.map(row=>this.outbox.get(row.id)).filter(action=>{
      const {target,metadata,status}=action
      return metadata.prepared_in.task_id===state.id&&target.origin==='reply'&&target.session_id===session_id&&
        target.conversation_id===conversation_id&&Array.isArray(target.segments)&&
        (!target.channel_workflow||target.channel_workflow.turn_id===state.id)&&
        ['confirmed','submitting','submitted','unknown','queued','leased'].includes(status)
    })
  }
  _moneyNotice(conversation_id,session_id,turn_id){
    const denial=this.money?.denial(session_id);if(!denial||String(denial.turn)!==String(turn_id)||this._now()-denial.at>60000)return null
    const day=shanghaiTime(this._now()).date,id='quota:qq:money-notice:'+day+':'+hash(conversation_id),old=this.store.getDocument(id)
    if(old?.value.used)return ''
    this.store.putDocument({id,type:'quota',expected_revision:old?.revision??0,value:{platform:'qq',category:'activity',metric:'actions',day,limit:1,used:1,reserved:0}})
    return denial.reason==='unknown_model'?'当前模型价格尚未核验，费用保护暂停了新的调用；请在欧鲸鲸设置里检查。':'今天剩余费用预算不足，先暂停新的模型调用。明天额度重置后继续聊，也可以在欧鲸鲸设置里调整预算。'
  }
  _verifiedSelfActionText(session_id,text){
    if(!this.verify_self_action_text)return text
    try{return this.verify_self_action_text(session_id,text)}catch{return text}
  }
  async _sendInterim(conversation_id,session_id,state,text,key){
    text=qqModelReply(text)
    if(!text)return
    if(!state.frozen&&!state.autonomous)return
    if(state.reply_tool_attempted||this._turnToolReplies(state,session_id,conversation_id).length)return
    if(state.autonomous&&(this._workflowActivityRequired(session_id,state)||this._proactiveContactSession(session_id)))return
    if(this._job(state.inbound_id)?.metadata.participation?.reason==='interest_candidate')return
    if(this._job(state.id).metadata.deferred)return
    let sent
    try{sent=await this.sendText({conversation_id,text:this.fitReplyText(this._verifiedSelfActionText(session_id,text)),origin:'reply',session_id,idempotency_key:session_id+':'+state.turn_id+':interim:'+key,source_evidence_id:state.actor.evidence_id||undefined},{workflow_category:'interim'})}
    catch(error){if(error.code==='qq_workflow_blocked')return;throw error}
    for(const action of sent.actions??[]){if(!state.interim_action_ids.includes(action.id))state.interim_action_ids.push(action.id);if(action.status==='confirmed'&&this.settings().qq?.conversation?.interim_recall!==false){const timer=setTimeout(()=>{this.timers.delete(timer);void this.recall({action_id:action.id,idempotency_key:'recall:'+action.id}).catch(()=>{})},this.settings().qq?.conversation?.interim_recall_ms??90000);timer.unref?.();this.timers.add(timer)}}
  }
  async awaitDelivery(session_id,turn){const row=this._job('qq-turn:'+hash(session_id+'\0'+String(turn)));if(!row)return {status:'unknown',message_ids:[]};const failed=row.metadata.model_outcome==='error',notice=failed&&row.metadata.response_kind==='error_notice',actions=(row.metadata.delivery_action_ids??[]).map(id=>this.outbox.get(id)),confirmed=actions.filter(action=>action?.status==='confirmed').map(action=>action.receipt.server_id);return {status:failed?'failed':row.metadata.delivery_status??'pending',model_outcome:row.metadata.model_outcome??'unknown',response_kind:row.metadata.response_kind??'answer',message_ids:notice||failed?[]:confirmed,error_notice:{status:notice?row.metadata.delivery_status??'pending':'none',action_ids:notice?row.metadata.error_notice_action_ids??row.metadata.delivery_action_ids??[]:[],message_ids:notice?confirmed:[]}}}
  _drawingTextPrivate(conversation_id,session_id,value,evidence_id){
    if(!qqDrawingTextIsPrivate(this.settings().qq?.drawing,value))return false
    const sourceId=evidence_id??this.turns.get(session_id)?.actor?.evidence_id
    const source=sourceId?this.memory.memory._effectiveEvidence(sourceId):null
    return source?.platform==='qq'&&source.conversation_id===conversation_id&&source.direction==='in'&&isQQDrawingRequest(source.text)
  }
  _assetAllowed(asset_ref,conversation_id,{public_only=false}={}){
    const asset=this.store.db.prepare('SELECT id,kind,media_type,manifest_json FROM assets WHERE id=?').get(asset_ref)
    if(!asset)throw new Error('素材未登记')
    const manifest=JSON.parse(asset.manifest_json)
    if(!public_only&&isManagedExpressionAsset({...asset,manifest}))return true
    if(manifest.visibility==='public'||manifest.registrations?.some(registration=>registration.visibility==='public'))return true
    const proofs=this.store.db.prepare("SELECT subject_kind,subject_id FROM relations WHERE object_kind='asset' AND object_id=? AND relation='contains_asset'").all(asset_ref)
    const ref=conversation_id?chatOf(conversation_id):null,owner=ref?.kind==='private'&&this.store.getPlatformIdentity('qq',ref.id)?.role==='owner'
    for(const proof of proofs){const source=proof.subject_kind==='evidence'?this.memory.memory._rawEvidence(proof.subject_id):proof.subject_kind==='journal_event'?this.store.getJournalEvent(proof.subject_id):null
      if(!source)continue
      if(source.visibility==='public')return true
      if(!public_only&&source.visibility!=='secret'&&(owner||source.visibility==='conversation'&&source.platform==='qq'&&source.conversation_id===conversation_id))return true
    }
    if(!public_only&&manifest.visibility==='owner'&&owner)return true
    throw new Error('该媒体来源未授权发到此会话；私聊素材不能跨会话公开')
  }
  async _nativeSegments(segments,depth=0,conversation_id){
    if(!Array.isArray(segments)||segments.length>100||depth>2)throw new Error('QQ消息段无效或层级过深')
    const result=[]
    for(const segment of segments){
      fields(segment,['type','text','asset_ref','face_id','user_id','message_id','name','nodes'])
      if(segment.type==='text'){result.push({type:'text',data:{text:text(segment.text,'text',20000)}});continue}
      if(segment.type==='face'){if(typeof segment.face_id!=='string'||!/^\d+$/.test(segment.face_id))throw new Error('表情ID必须为非负整数文本');result.push({type:'face',data:{id:segment.face_id}});continue}
      if(segment.type==='at'){result.push({type:'at',data:{qq:segment.user_id==='all'?'all':uid(segment.user_id)}});continue}
      if(segment.type==='reply'){result.push({type:'reply',data:{id:messageId(segment.message_id)}});continue}
      if(['image','record','video','file'].includes(segment.type)){
        if(conversation_id)this._assetAllowed(segment.asset_ref,conversation_id)
        const cfg=this.settings().qq?.media??{},max_bytes=segment.type==='image'?cfg.outbound_image_max_bytes??8*1024*1024:segment.type==='record'?cfg.max_voice_bytes??15*1024*1024:cfg.max_file_bytes??20*1024*1024
        const asset=await this.media.read(segment.asset_ref,{max_bytes,image:segment.type==='image'});result.push({type:segment.type,data:{file:'base64://'+asset.bytes.toString('base64'),...(segment.name?{name:sanitizeNickname(segment.name)}:{})}});continue
      }
      if(segment.type==='forward'){
        if(!Array.isArray(segment.nodes)||segment.nodes.length>30)throw new Error('转发节点无效')
        for(const node of segment.nodes){fields(node,['name','segments']);result.push({type:'node',data:{name:sanitizeNickname(node.name??''),uin:this.self_uid,content:await this._nativeSegments(node.segments,depth+1,conversation_id)}})}continue
      }
      throw new Error('未开放的QQ消息段；媒体只能用Native asset_ref')
    }
    return result
  }
  async sendText(input,{split_final_reply=false,workflow_source,workflow_category='media'}={}){
    fields(input,['conversation_id','text','origin','session_id','idempotency_key','source_evidence_id'])
    if(input.text==='[[COMPANION_SKIP]]')return {status:'skipped',actions:[]}
    const body=text(input.text,'text',20000),segments=[],{limit,measure}=this.replyTextBudget()
    let short_reply_split=false
    if(body){
      const bubbles=split_final_reply?splitQQFinalReply(body):[body]
      short_reply_split=bubbles.length>1
      for(const chunk of short_reply_split?bubbles:splitQQText(body,limit,measure))segments.push({type:'text',text:chunk})
    }
    if(!segments.length)return {status:'skipped',actions:[]}
    const {text:originalText,...rest}=input
    // Forward and ordinary message APIs differ; every concrete action has its
    // own immutable outbox identity, so partial success is never batch-replayed.
    const actions=[],key=input.idempotency_key??randomUUID()
    for(let index=0;index<segments.length;index++){
      try{
        const sent=await this.send({...rest,segments:[segments[index]],idempotency_key:key+':'+index},{workflow_source,workflow_category})
        actions.push(sent.action)
        if(short_reply_split&&sent.action.status!=='confirmed')return {status:sent.action.status,actions,complete:false}
      }catch(error){
        if(error.code==='qq_workflow_blocked'&&short_reply_split)return {status:'blocked',actions,complete:false}
        if(!short_reply_split)throw error
        return {status:'unknown',actions,complete:false}
      }
    }
    if(short_reply_split)return {status:'sent',actions,short_reply_split:true}
    return {status:actions.every(action=>action.status==='confirmed')?'sent':actions.some(action=>action.status==='unknown')?'unknown':'queued',actions}
  }
  _authorizeWorkflowReply(input,{workflow_source,workflow_category}){
    if(!workflow_source&&!this._workflowTurnRequired(input.session_id))return null
    const source=workflow_source??this.workflowSource(input.session_id)
    if(!source||!this.channel_workflow||source.conversation_id!==input.conversation_id||source.session_id!==input.session_id||
      !this._workflowAccountMatches(source)||input.source_evidence_id&&!source.records.some(row=>row.evidence_ref===input.source_evidence_id))
      throw workflowBlocked('QQ渠道工作流回复未绑定本轮真实来源')
    if(this._turnWorkflowDeferred(source))throw workflowBlocked('QQ 原任务已延期，本轮未发送')
    let authorization
    try{authorization=this._workflowCall('authorize',{source,category:workflow_category,input})}
    catch(error){throw workflowBlocked(error?.message||'QQ渠道工作流尚未授权本轮发送')}
    if(authorization==null)return null
    if(!Array.isArray(authorization.decisions)||!authorization.decisions.length)throw workflowBlocked('QQ渠道工作流没有当前发送决定')
    return {source,decisions:authorization.decisions}
  }
  _authorizeWorkflowActivity(input,{workflow_source,workflow_category}){
    const {session_id,conversation_id}=input,state=this.turns.get(session_id)
    const source=workflow_source??this._workflowActivitySource(session_id,conversation_id,state)
    const bound=state&&this._job(state.id),taskId=bound?.metadata.workflow_activity_task_id
    if(workflow_category==='interim'||input.source_evidence_id!=null||!this._matchesWorkflowActivity(source,session_id,conversation_id,state)||
      bound?.kind!=='qq.turn'||bound.status!=='running'||bound.metadata.workflow_activity_required!==true||
      bound.target.session_id!==session_id||bound.target.conversation_id!==conversation_id||
      (taskId!==undefined&&taskId!==source.task_id))throw workflowBlocked('QQ自主发送缺少本轮已核验的活动来源')
    let authorization
    try{
      this._allowed(conversation_id,{proactive:true,proactive_contact:!!this._proactiveContactSession(session_id)})
      authorization=this._workflowCall('authorize',{source,category:workflow_category,input})
    }catch(error){throw workflowBlocked(error?.message||'QQ自主活动尚未授权本轮行动')}
    if(!Array.isArray(authorization?.decisions)||authorization.decisions.length!==1)throw workflowBlocked('QQ自主活动缺少本轮行动决定')
    if(taskId===undefined)this._updateJob(bound.id,'running',{workflow_activity_task_id:source.task_id})
    return {source,decisions:authorization.decisions,turn_id:bound.id}
  }
  _assertWorkflowAction(action){
    if(!Object.hasOwn(action.target,'channel_workflow'))return
    const proof=action.target.channel_workflow,bound=this._job(proof?.turn_id)
    const activity=proof?.activity===true
    const autonomous=activity&&this._job('qq-session:'+hash(action.target.session_id??''))
    const sourceMatches=activity?autonomous?.kind==='qq.session'&&autonomous.target.session_id===action.target.session_id&&
      autonomous.target.conversation_id===action.target.conversation_id&&bound?.metadata.workflow_activity_required===true&&
      typeof proof.task_id==='string'&&/^activity:[a-f0-9]{64}$/.test(proof.task_id)&&bound.metadata.workflow_activity_task_id===proof.task_id
      :action.target.origin==='reply'&&this.chatForSession(action.target.session_id)===action.target.conversation_id&&bound?.metadata.source_consumed===true
    if(action.kind!=='qq.send'||!proof||!this._workflowAccountMatches(proof)||!sourceMatches||bound?.kind!=='qq.turn'||
      bound.target.session_id!==action.target.session_id||bound.target.conversation_id!==action.target.conversation_id)
      throw workflowBlocked('QQ渠道工作流出站账号、会话或回复来源已变化')
    try{
      this._allowed(action.target.conversation_id,{proactive:activity,proactive_contact:activity&&action.target.proactive_contact===true})
      const bindings=this._workflowCall('assertAction',{action_id:action.id,platform:'qq',request_digest:action.request_digest})
      if(!Array.isArray(bindings)||!bindings.length)throw workflowBlocked('QQ渠道工作流发件缺少有效决定绑定')
    }catch(error){throw workflowBlocked(error?.message||'QQ渠道工作流发送决定已失效')}
  }
  async prepare(input,{approval='required',sharing_capability,workflow_source,workflow_category='media'}={}){
    fields(input,['conversation_id','segments','origin','session_id','idempotency_key','source_evidence_id'])
    if(this._drawingTextPrivate(input.conversation_id,input.session_id,JSON.stringify(input.segments),input.source_evidence_id))
      throw new Error('请把画风说明留在内部，使用 QQ 图片工具回图')
    const requestedOrigin=input.origin??'proactive';if(!['reply','proactive'].includes(requestedOrigin))throw new Error('QQ发送来源无效')
    const boundContact=this._proactiveContactSession(input.session_id),origin=boundContact?'proactive':requestedOrigin
    if(boundContact&&boundContact!==input.conversation_id)throw proactiveContactDenied('指定好友自主会话不能改发其他QQ会话')
    const sharing=shareDeliveryCapability(sharing_capability,this.store,input.conversation_id)
    if(sharing_capability!==undefined&&!sharing)throw new Error('QQ分享准备缺少可信能力')
    const ref=this._allowed(input.conversation_id,{proactive:origin==='proactive'&&!sharing,proactive_contact:!!boundContact})
    const activityWorkflow=workflow_source?.activity===true||this._workflowActivityRequired(input.session_id)
    const workflow=activityWorkflow?this._authorizeWorkflowActivity(input,{workflow_source,workflow_category})
      :origin==='reply'&&!sharing?this._authorizeWorkflowReply(input,{workflow_source,workflow_category}):null
    await this._nativeSegments(input.segments,0,input.conversation_id)
    const participation_id=sharing?'':this.participation.outgoing(input)
    const target={conversation_id:input.conversation_id,segments:input.segments,origin,...(input.session_id?{session_id:input.session_id}:{}),...(ref.proactive_contact?{proactive_contact:true}:{}),...(sharing?{share_intent_id:sharing.parent_id}:{}),...(participation_id?{participation_id}:{}),
      ...(workflow?{channel_workflow:{turn_id:workflow.turn_id??workflow.source.turn_id,account_uid:workflow.source.account_uid,provider:workflow.source.provider,
        ...(activityWorkflow?{activity:true,task_id:workflow.source.task_id}:{})}}:{})}
    const prepared=this.outbox.prepare({platform:'qq',kind:'qq.send',target,body:json(input.segments),idempotency_key:input.idempotency_key,approval,source_evidence_id:input.source_evidence_id})
    if(workflow)try{
      this._workflowCall('bindAction',{action_id:prepared.action.id,platform:'qq',request_digest:prepared.action.request_digest,decisions:workflow.decisions})
    }catch(error){throw workflowBlocked(error?.message||'QQ渠道工作流无法绑定原发件箱动作')}
    return prepared
  }
  async send(input,{workflow_source,workflow_category}={}){
    const prepared=await this.prepare(input,{approval:'authorized',workflow_source,workflow_category})
    await this.dispatch(prepared.action.id)
    return {action:this.outbox.get(prepared.action.id),duplicate:prepared.duplicate}
  }
  _chargeWrite(origin){
    if(origin==='reply')return
    const cfg=this.settings().qq?.writes??{},now=this._now(),day=shanghaiTime(now).date
    const specs=[['minute:'+Math.floor(now/60000),cfg.per_minute??20],['day:'+day,cfg.per_day??500]]
    const rows=specs.map(([scope,limit])=>{const id='quota:qq:write:'+scope,doc=this.store.getDocument(id);if(limit>0&&(doc?.value.used??0)>=limit)throw new Error('QQ主动发送达到原生频控上限');return {id,doc,limit}})
    for(const row of rows)this.store.putDocument({id:row.id,type:'quota',expected_revision:row.doc?.revision??0,value:{platform:'qq',category:'write',metric:'actions',day,limit:row.limit,used:(row.doc?.value.used??0)+1,reserved:0,last_action_at:now}})
  }
  async dispatch(action_id){
    if(this.pending_sends.has(action_id))return this.pending_sends.get(action_id)
    const target=this.outbox.get(action_id)?.target,scope=target?.conversation_id??'self',previous=this.send_chains.get(scope),work=(previous??Promise.resolve()).catch(()=>{}).then(()=>this._dispatch(action_id))
    this.send_chains.set(scope,work);this.pending_sends.set(action_id,work);try{return await work}finally{this.pending_sends.delete(action_id);if(this.send_chains.get(scope)===work)this.send_chains.delete(scope)}
  }
  async _dispatch(action_id){
    let action=this.outbox.get(action_id,{internal:true});if(!action||action.platform!=='qq'||action.status!=='queued')return action
    if(!this.moduleEnabled())return action
    const link=this.connectionState
    if(this.connectionProvider!==this.provider()||action.target.conversation_id&&!this._currentChat(action.target.conversation_id)||this.provider()==='official'&&action.kind!=='qq.send'||
      this.connectionProvider==='onebot'&&link&&(!link.verified||link.online===false))return action
    if(['qq.mute','qq.unmute'].includes(action.kind))return this.moderation.dispatch(action)
    if(!['qq.send','qq.profile','qq.recall'].includes(action.kind))throw new Error('未开放的原生QQ出站动作')
    const contact=action.kind==='qq.send'&&action.target.proactive_contact===true,cancelContact=error=>{
      if(error.code!=='qq_proactive_contact_denied')throw error
      const current=this.outbox.get(action.id)
      return current?.status==='queued'?this.outbox.cancel(action.id,{expected_digest:action.request_digest,reason:error.message}):current
    }
    if(contact)try{this._allowed(action.target.conversation_id,{proactive:true,proactive_contact:true})}catch(error){return cancelContact(error)}
    if(!this.connection?.connected)return action
    if(action.kind==='qq.send'&&action.target.origin!=='reply'&&!(action.metadata?.qq_management&&this.managementAuthority(action.metadata.qq_management,action.target))){
      const clock=shanghaiTime(this._now()),policy=this.store.getDocument(this.activity_document_id)?.value.qq??{},start=policy.quiet_start_hour??1,end=policy.quiet_end_hour??8
      const quiet=start!==end&&(start<end?clock.hour>=start&&clock.hour<end:clock.hour>=start||clock.hour<end)
      if(quiet){const next=clock.midnight+end*3600000+(start>end&&clock.hour>=start?86400000:0)
        this.store.db.prepare('UPDATE actions SET not_before=?,updated_at=? WHERE id=?').run(next,this._now(),action.id)
        return this.outbox.get(action.id)
      }
    }
    const profile=action.kind==='qq.profile',recall=action.kind==='qq.recall'
    if(this.account_mismatch||profile&&action.target.account_uid!==this.self_uid)throw new Error('QQ出站账号与已确认账号不符')
    if(!profile&&!recall)this._allowed(action.target.conversation_id,{proactive:action.target.origin!=='reply'&&!action.target.share_intent_id})
    if(action.target.share_intent_id&&!this.before_send)throw new Error('分享发送闸尚未接入；未执行跨平台发送')
    let api,params
    if(profile){api=action.target.operation;params=api==='set_qq_profile'?{nickname:action.target.nickname}:{file:'base64://'+(await this.media.read(action.target.asset_ref,{image:true})).bytes.toString('base64')}}
    else if(recall){api='delete_msg';params={message_id:action.target.message_id}}
    else{
      const ref=chatOf(action.target.conversation_id),message=await this._nativeSegments(action.target.segments,0,action.target.conversation_id),forward=message.every(segment=>segment.type==='node')
      api=ref.kind==='group'?(forward?'send_group_forward_msg':'send_group_msg'):(forward?'send_private_forward_msg':'send_private_msg')
      params={[ref.kind==='group'?'group_id':'user_id']:ref.id,[forward?'messages':'message']:message}
      if(this.connectionProvider==='official'&&action.source_evidence_id){
        const source=this.memory.memory._rawEvidence(action.source_evidence_id)
        if(source?.platform==='qq'&&source.direction==='in'&&source.conversation_id===action.target.conversation_id)params.reply_message_id=source.source_message_id
      }
    }
    let contactProof
    if(contact)try{contactProof=await this._verifyProactiveContact(action.target.conversation_id)}catch(error){return cancelContact(error)}
    const leased=this.outbox.lease(action.id,{authorization:action.approval_token,expected_digest:action.request_digest})
    if(!leased.allowed)return leased.action
    let started=false
    try{
      const connection=contactProof?.connection??this.connection
      const reminderAnchor=this._officialReminderReplyAnchor(connection,action)
      if(reminderAnchor)params.reply_message_id=reminderAnchor
      const frame=await connection.call(api,params,{mark_started:()=>{this.store.transaction(()=>{
        if(!this.moduleEnabled())throw new Error('QQ通道当前关闭，未开始发送')
        if(this.connection!==connection||this.connectionProvider!==this.provider()||
          this.connectionProvider==='onebot'&&link&&(this.connectionState!==link||!link.verified||link.online===false))throw new Error('QQ连接已变化，未开始发送')
        if(contact){this._allowed(action.target.conversation_id,{proactive:true,proactive_contact:true});if(this.connection!==contactProof.connection||this.self_uid!==contactProof.self_uid||!this.connection.connected)throw proactiveContactDenied('QQ连接或账号发生变化，指定好友消息未发送')}
        const current=this.outbox.get(action.id,{internal:true});this._assertWorkflowAction(current)
        if(reminderAnchor&&this._officialReminderReplyAnchor(connection,current)!==reminderAnchor)throw workflowBlocked('QQ 原消息回复锚点已变化')
        const checked=this.before_send?.(current);if(checked&&typeof checked.then==='function')throw new Error('发送闸必须同步完成，未开始网络发送');this._chargeWrite(action.target.origin??'proactive');this.outbox.markNetworkStarted(action.id,leased.lease_token)});started=true}})
      let server_id
      if(okFrame(frame)){
        if(profile||recall)server_id=profile?this.self_uid:action.target.message_id
        else try{server_id=messageId(frame.data?.message_id)}catch{}
      }
      if(server_id&&server_id!=='-1'){
        this.outbox.finish(action.id,{lease_token:leased.lease_token,outcome:'confirmed',proof:{accepted:true,server_id,source:'server_receipt',code:0,operation:api}})
        if(action.target.participation_id)this.participation.finish(action.target.participation_id,'confirmed',{message_id:server_id})
        if(!profile&&!recall){const turn=this.turns.get(action.target.session_id);if(turn?.frozen&&this.chatForSession(action.target.session_id)===action.target.conversation_id)for(const id of turn.inbound_ids??[])this.participation.finish(id,'confirmed',{message_id:server_id})}
        if(!profile&&!recall){
          const evidence=this.memory.ingestActionReceipt({session_id:action.target.session_id??'',platform:'qq',conversation_id:action.target.conversation_id,actor_uid:'self',kind:'message',text:action.body,source_message_id:server_id,source_at:this._now(),visibility:'conversation',receipt:{ok:true,message_id:server_id}})
          const ref=chatOf(action.target.conversation_id),recipient_uids=ref.kind==='private'?[ref.id]:(action.target.segments??[]).filter(segment=>segment.type==='at'&&segment.user_id!=='all').map(segment=>segment.user_id)
          for(const recipient_uid of new Set(recipient_uids)){const identity=this.store.getPlatformIdentity('qq',recipient_uid);if(identity&&this.store.getEntity(identity.entity_id)?.kind==='person'){this.memory.memory._relate('action',action.id,'directed_to','entity',identity.entity_id);if(evidence.ok)this.memory.memory._relate('evidence',evidence.id,'directed_to','entity',identity.entity_id)}}
        }
      }else this.outbox.finish(action.id,{lease_token:leased.lease_token,outcome:failedFrame(frame)?'blocked':'unknown',proof:failedFrame(frame)?{rejected:true,source:'server_receipt',code:frame.retcode}:undefined,detail:'QQ未返回可确认的动作回执，不自动重发'})
    }catch(error){if(this.outbox.get(action.id)?.status==='confirmed'){this._log('QQ已确认发出，后续来源登记暂不可用；不重发');return this.outbox.get(action.id)}this.outbox.finish(action.id,{lease_token:leased.lease_token,outcome:started?'unknown':error.native_action_outcome==='blocked'?'blocked':'not_started',detail:redactText(String(error.message)).slice(0,500)});if(!started&&Number.isSafeInteger(error.not_before)&&error.not_before>=this._now()&&this.outbox.get(action.id)?.status==='queued')this.store.db.prepare('UPDATE actions SET not_before=? WHERE id=?').run(error.not_before,action.id)}
    if(action.target.participation_id&&this.outbox.get(action.id)?.status==='blocked')this.participation.finish(action.target.participation_id,'cancelled')
    return this.outbox.get(action.id)
  }
  async flush(){
    if(!this.moduleEnabled())return
    // Bound the index lookup by status before checking the workflow exception.
    const actions=this.store.db.prepare(`SELECT id FROM actions WHERE platform='qq' AND kind IN ('qq.send','qq.profile','qq.recall','qq.mute','qq.unmute')
      AND status IN ('queued','blocked')
      AND (status='queued' OR ?=1 AND kind='qq.send' AND status='blocked' AND json_extract(metadata_json,'$.workflow_channel_action')=1
        AND json_extract(metadata_json,'$.workflow_pending')='queued')
      ORDER BY created_at,rowid LIMIT 1000`).all(Number(this.outbox.workflowApprovalsAvailable()))
    for(const action of actions){try{await this.dispatch(action.id)}catch(error){this._log(error.message)}}
    // An idle binding needs no SDK session lookup. drain rechecks the queue
    // and the live binding before taking ownership of a message.
    const pending=new Set(this.store.db.prepare(`SELECT json_extract(target_json,'$.conversation_id') AS conversation_id
      FROM actions WHERE platform='qq' AND status='queued' AND kind='qq.inbound'`).all().map(row=>row.conversation_id))
    if(!pending.size)return
    for(const {value} of this._bindings()){
      if(!value.retired&&pending.has(value.conversation_id)&&this._currentChat(value.conversation_id))await this.drain(value.conversation_id)
    }
  }
  async recall({action_id,idempotency_key}){
    if(this.provider()==='official')throw new Error('官方QQ机器人未开放撤回操作')
    const original=this.outbox.get(action_id)
    if(!original||original.platform!=='qq'||original.kind!=='qq.send'||original.status!=='confirmed')throw new Error('只可撤回本服务已确认发出的消息')
    const prepared=this.outbox.prepare({platform:'qq',kind:'qq.recall',target:{conversation_id:original.target.conversation_id,message_id:original.receipt.server_id,origin:'reply'},body:'',idempotency_key:idempotency_key??'recall:'+action_id,approval:'authorized'})
    await this.dispatch(prepared.action.id);return this.outbox.get(prepared.action.id)
  }
  async profile(input){
    fields(input,['nickname','asset_ref','idempotency_key','mode'])
    if(this.provider()==='official')throw new Error('请在腾讯开放平台修改机器人的昵称和头像')
    if(input.mode!==undefined&&!['dry','go'].includes(input.mode))throw new Error('资料操作mode必须为dry或go')
    if(!this.self_uid||this.account_mismatch)throw new Error('QQ登录账号尚未确认')
    const operation=input.nickname!==undefined?'set_qq_profile':'set_qq_avatar'
    if(input.nickname!==undefined&&input.asset_ref!==undefined)throw new Error('昵称和头像请分别准备')
    const target={operation,origin:'proactive',account_uid:this.self_uid}
    if(operation==='set_qq_profile'){target.nickname=text(input.nickname,'nickname',128);if(!target.nickname.trim()||/[\u0000-\u001f\u007f]/.test(target.nickname))throw new Error('昵称无效')}
    else {this._assetAllowed(input.asset_ref,null,{public_only:true});await this.media.read(input.asset_ref,{image:true});target.asset_ref=input.asset_ref}
    if(input.mode!=='go')return {status:'preview',target}
    if(this.store.getDocument(this.activity_document_id)?.value.qq?.profile_authorized!==true)throw new Error('自有QQ资料修改尚未授权')
    const prepared=await this.prepareProfile(input,{approval:'authorized'})
    await this.dispatch(prepared.action.id);const action=this.outbox.get(prepared.action.id)
    return {status:action.status==='confirmed'?'accepted':action.status,action,message:'只按关联服务器回执记录资料请求已受理；账号显示名不改变人格名称。'}
  }
  async prepareProfile(input,{approval='required'}={}){
    const preview=await this.profile({...input,mode:'dry'})
    if(approval==='authorized'&&this.store.getDocument(this.activity_document_id)?.value.qq?.profile_authorized!==true)throw new Error('自有QQ资料修改尚未授权')
    return this.outbox.prepare({platform:'qq',kind:'qq.profile',target:preview.target,body:'',approval,idempotency_key:input.idempotency_key})
  }
}
