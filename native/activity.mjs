import {proactiveTiebaPostBars} from './round-policy.mjs'
import { randomUUID,createHash } from 'node:crypto'
import {canonicalBar} from './tieba-atmosphere.mjs'
import { NativeStore } from './store.mjs'
import { NativeBudget } from './budget.mjs'
import {NativeOutbox,nativeProcessLeaseOwner,NATIVE_OUTBOX_STATUS_SQL} from './outbox.mjs'
import { isPlainObject,validateJson,stringifyJson } from './contracts.mjs'
import { shanghaiTime,valleyDecision } from '../policy.mjs'
import {isCompletedShareIntent} from './sharing.mjs'
import {effectiveActivityPolicy,restoreExpiredBudgetOverrides} from './budget-override.mjs'
import {nativeTaskClues,INCOMING_BATCH_CLUE_CHARS} from './task-prompt.mjs'
import {tiebaBarRepliesIgnored,tiebaThreadReplyPaused,tiebaLocalIgnoreUntil,tiebaReplyPaused} from './tieba-target.mjs'
import {groupAllowed,qqProactiveTargets} from './protocol/chat.js'
import {isMoneyBudgetProvider} from './money-budget.mjs'
import {nativePlatformDocument} from './channel-modules.mjs'
import {isNativeTiebaAvatarBatchCandidate,TIEBA_AVATAR_BATCH_SIZE} from './tieba-avatar-backlog.mjs'
import {tiebaPublicEventAccount} from './tieba-public-events.mjs'
import {TIEBA_INCOMING_CONTEXT_CHARS} from './tieba-incoming.mjs'

const PLATFORMS=['qq','tieba','bilibili']
const KINDS=['explore','incoming','chat','maintenance']
const OPEN=['draft','queued','leased','running','blocked']
const ACTIVE=['leased','running']
const LIVE_STATUS=['queued',...ACTIVE]
const SELECT='SELECT actions.*,CAST(body AS BLOB) AS body_bytes FROM actions'
const PREFIX="kind IN ('activity.explore','activity.incoming','activity.chat','activity.maintenance')"
const hash=value=>createHash('sha256').update(value).digest('hex')
const fields=(value,allowed)=>{if(!isPlainObject(value)||Object.keys(value).some(key=>!allowed.includes(key)))throw new Error('原生活动参数包含未知字段或类型错误')}
const integer=(value,name,min=0,max=Number.MAX_SAFE_INTEGER)=>{if(!Number.isSafeInteger(value)||value<min||value>max)throw new Error(name+'必须为范围内安全整数');return value}
const text=(value,name,max=16000,required=false)=>{if(typeof value!=='string'||!value.isWellFormed()||value.length>max||required&&!value.trim())throw new Error(name+'文本无效');return value}
const time=(value,name)=>integer(value,name,0,8640000000000000)
const choice=(value,allowed,name)=>{if(!allowed.includes(value))throw new Error(name+'取值无效');return value}
const canonical=value=>Array.isArray(value)?value.map(canonical):isPlainObject(value)?Object.fromEntries(Object.keys(value).sort().map(key=>[key,canonical(value[key])])):value
const encode=value=>stringifyJson(canonical(validateJson(value)))
// Public inbox work has its own queue. It must not keep pushing back idle opportunities.
const monitoredIncoming=task=>task.kind==='activity.incoming'&&task.metadata?.trigger==='incoming'&&['tieba','bilibili'].includes(task.platform)
const PEOPLE_START_LIMIT=3
const qqGroupAccess=Symbol('qqGroupAccess')
const qqGroupDenied='该群不在当前 QQ 主动群聊或群消息授权范围内，暂停主动聊天'
const rateKey=route=>'native:tieba:model-limit:'+hash(encode([route.provider,route.model]))
const ignoredPeerReason='主人已在插件内忽略此贴吧账号，取消排队互动'
const tiebaPeer=target=>target.actor_uid??target.recipient_uid??target.reply_uid??target.mention?.uid
const isCoreMaintenance=task=>task.kind==='activity.maintenance'&&task.metadata.execution==='model'&&['memory','mood','learning','people'].includes(task.target.maintenance_kind)
function directedTiebaIncoming(task){
  if(task.platform!=='tieba'||task.kind!=='activity.incoming'||task.metadata.execution!=='model'||task.target.channel!=='comment'||!task.metadata.public_context)return false
  try{
    const source=JSON.parse(task.metadata.public_context).source_context
    return source?.addressed_to_self===true&&['explicit_reply_uid','verified_sub_reply_quote','verified_post_quote','structured_mention_uid'].includes(source.recipient_verification)
  }catch{return false}
}
// Tieba also uses a mention part for the automatic “回复 某人” prefix.
// Only a verified @ in the post itself or the official at-me feed gets priority.
function verifiedTiebaMention(context,account,actor,message,proof){
  if(!account||!actor||actor===account||!message||proof!=='reply:'+message)return false
  let value
  try{value=JSON.parse(context)}catch{return false}
  const source=value?.source_context
  return source?.platform==='tieba'&&source.visibility==='public'&&source.current_speaker_uid===actor&&
    source.account_self_uid===account&&source.mentioned_self===true&&
    Array.isArray(source.mentioned_uids)&&source.mentioned_uids.includes(account)&&
    (value.notification_kind==='mention'||source.recipient_verification==='structured_mention_uid'||source.explicit_self_mention===true)
}
function targetOf(value){
  const result=validateJson(value,{object:true,maxBytes:512*1024})
  const visit=input=>{if(!isPlainObject(input)&&!Array.isArray(input))return;for(const [key,child]of Object.entries(input)){
    if(!Array.isArray(input)&&!/^[a-z][a-z0-9_]*$/.test(key))throw new Error('target字段必须为canonical snake_case')
    if(/(?:^|_)(?:id|uid|mid|pid|rpid)$/.test(key)&&child!==null&&typeof child!=='string')throw new Error('平台标识与回复坐标必须为字符串')
    visit(child)
  }}
  visit(result);return result
}
function project(row,{internal=false}={}){
  if(!row)return null
  const metadata=JSON.parse(row.metadata_json)
  if(!internal){delete metadata.lease_token;delete metadata.lease_until;delete metadata.lease_owner_pid;delete metadata.lease_owner_holder_id}
  return {id:row.id,platform:row.platform,kind:row.kind,status:row.status,target:JSON.parse(row.target_json),body:Buffer.from(row.body_bytes).toString('utf8'),
    request_digest:row.request_digest,body_digest:row.body_digest,source_evidence_id:row.source_evidence_id,created_at:row.created_at,updated_at:row.updated_at,not_before:row.not_before,
    metadata,...(internal?{approval_token:row.approval_token}:{})}
}
const awaitingOriginReminder=task=>!!task.metadata.origin_reminder_receipt&&!task.metadata.origin_reminder_started
const CHAPTER_DIGITS='零一二三四五六七八九'
function numberedTiebaReply(heading){
  const match=/^《([^》\r\n]{1,60})》[ \t　]*第([1-9][0-9]{0,2}|[一二三四五六七八九]?十[一二三四五六七八九]?|[一二三四五六七八九]|一百)回/u.exec(heading)
  if(!match)return null
  const label=match[2]
  if(label==='一百')return {book:match[1],number:100}
  if(/^\d/u.test(label))return {book:match[1],number:Number(label)}
  if(!label.includes('十'))return {book:match[1],number:CHAPTER_DIGITS.indexOf(label)}
  const [tens,ones]=label.split('十')
  return {book:match[1],number:10*(tens?CHAPTER_DIGITS.indexOf(tens):1)+(ones?CHAPTER_DIGITS.indexOf(ones):0)}
}
function quietDecision(now,config){
  const t=shanghaiTime(now),start=config.qq?.quiet_start_hour??1,end=config.qq?.quiet_end_hour??8
  const quiet=start===end?false:start<end?t.hour>=start&&t.hour<end:t.hour>=start||t.hour<end
  const next=quiet?t.midnight+end*3600000+(start>end&&t.hour>=start?86400000:0):now
  return {quiet,next_at:next}
}

/** Persisted native scheduling only. All model work is injected through one
 * runner; prepared publications use a separate zero-model runner. No network or
 * public-send implementation exists in this module. */
export class NativeActivity {
  constructor(options={}){
    fields(options,['store','budget','money_budget','runner','publication_runner','model_gate','background_model','token_budget_exempt','channel_available','now','activity_document_id','state_document_id','dsh_model'])
    if(!(options.store instanceof NativeStore))throw new Error('NativeActivity必须显式使用NativeStore')
    if(options.now!==undefined&&typeof options.now!=='function'||options.runner!==undefined&&typeof options.runner!=='function'||options.publication_runner!==undefined&&typeof options.publication_runner!=='function'||options.model_gate!==undefined&&typeof options.model_gate!=='function'||options.background_model!==undefined&&typeof options.background_model!=='function')throw new Error('活动时钟、准入检查或runner必须为函数')
    this.store=options.store;this.now=options.now??this.store.now;this.policy_id=text(options.activity_document_id??'activity','activity_document_id',160,true)
    this.state_id=text(options.state_document_id??'activity:state','state_document_id',160,true)
    this.budget=options.budget??new NativeBudget({store:this.store,now:this.now,policy_document_id:this.policy_id})
    if(!(this.budget instanceof NativeBudget)||this.budget.store!==this.store||this.budget.policyId!==this.policy_id)throw new Error('NativeActivity预算必须使用同一个NativeStore和活动策略')
    if(options.dsh_model!==undefined&&typeof options.dsh_model!=='function')throw new Error('DSH 模型选择必须由宿主提供')
    if(options.token_budget_exempt!==undefined&&typeof options.token_budget_exempt!=='function')throw new Error('Token 预算例外必须由可信宿主提供')
    if(options.channel_available!==undefined&&typeof options.channel_available!=='function')throw new Error('平台模块状态必须由可信宿主提供')
    this.token_budget_exempt=options.token_budget_exempt
    this.channel_available=options.channel_available??(()=>true)
    this.runner=options.runner;this.publication_runner=options.publication_runner;this.model_gate=options.model_gate;this.background_model=options.background_model;this.money=options.money_budget;this.dsh_model=options.dsh_model;if(this.money&&this.money.store!==this.store)throw new Error('费用预算必须同库')
  }
  moneyBudgetEnabled(){return this.money?.enabled()===true&&(!this.dsh_model||isMoneyBudgetProvider(this.dsh_model()?.provider))}
  _now(){this.store._open();return time(this.now(),'活动时钟')}
  _policy(){const doc=this.store.getDocument(this.policy_id);if(doc&&doc.type!=='activity')throw new Error('活动策略文档类型无效');return effectiveActivityPolicy({store:this.store,document_id:this.policy_id,now:this.now})}
  dispatchLimits(batching=this._policy().batching){
    return {model:batching?.max_per_platform??1,publication:batching?.max_publications_per_platform??1}
  }
  _state(){
    const doc=this.store.getDocument(this.state_id);if(doc&&doc.type!=='activity_state')throw new Error('活动状态文档类型无效')
    const p=this._policy(),now=this._now()
    return {revision:doc?.revision??0,value:{idle:{last_activity_at:now,next_explore_at:now+(p.idle?.explore_every_ms??5400000),next_chat_at:now+(p.idle?.chat_every_ms??7200000),explore_cursor:0,chat_cursor:0,...doc?.value.idle},blocks:doc?.value.blocks??[]}}
  }
  _save(state){const doc=this.store.putDocument({id:this.state_id,type:'activity_state',expected_revision:state.revision,value:state.value});state.revision=doc.revision}
  _get(id,internal=false){text(id,'activity id',160,true);return project(this.store.db.prepare(SELECT+' WHERE id=? AND '+PREFIX).get(id),{internal})}
  get(id){return this._get(id)}
  resumeOriginReminder({id,batch_id,request_digest,platform,kind,receipt_id}){
    return this.store.transaction(()=>{
      const row=this._get(id,true)
      if(row?.request_digest!==request_digest||row.platform!==platform||row.kind!==kind)return 'inactive'
      if(row.metadata.origin_reminder_receipt===receipt_id)return 'requeued'
      if(row.metadata.batch_id!==batch_id||row.metadata.execution!=='model')return 'inactive'
      if(['leased','running'].includes(row.status))return 'waiting'
      if(row.status!=='completed'||row.metadata.dispatch_started!==true||row.metadata.model_started!==true)return 'inactive'
      const now=this._now(),metadata={...row.metadata,completed_at:null,last_error:'',origin_reminder_receipt:receipt_id,origin_reminder_started:false}
      this.store.db.prepare("UPDATE actions SET status='queued',updated_at=?,not_before=?,metadata_json=? WHERE id=? AND status='completed'")
        .run(now,now,encode(metadata),row.id)
      this._event({...row,status:'queued',metadata},'origin_reminder_requeued')
      return 'requeued'
    })
  }
  _list(statuses,platform){const conditions=[PREFIX],args=[];if(statuses){conditions.push('status IN ('+statuses.map(()=>'?').join(',')+')');args.push(...statuses)}if(platform!==undefined){conditions.push('platform=?');args.push(platform)}return this.store.db.prepare(SELECT+' WHERE '+conditions.join(' AND ')+' ORDER BY created_at,id').all(...args).map(row=>project(row,{internal:true}))}
  _block(state,platform){const now=this._now();return state.value.blocks.find(row=>row.platform===platform&&(row.until===null||row.until===undefined||row.until>now))}
  _event(task,name,extra={}){
    this.store.appendJournalEvent({event_key:'activity:'+task.id+':'+name+':'+randomUUID(),event_type:'log',platform:task.platform,direction:'internal',status:['leased','running'].includes(task.status)?'pending':task.status==='completed'?'recorded':task.status,
      visibility:'owner',text:'',source_at:this._now(),source_type:'native_activity',metadata:{event_name:'activity.'+name,task_id:task.id,kind:task.kind,batch_id:task.metadata.batch_id??'',...extra}})
  }
  _manualRequest(task,trigger){
    if(trigger==='manual'&&task.status==='queued'&&task.metadata.execution==='model'&&!task.metadata.dispatch_started&&!task.metadata.model_started&&task.metadata.trigger!=='manual'){
      const metadata={...task.metadata,trigger:'manual',last_error:''},now=this._now()
      this.store.db.prepare('UPDATE actions SET metadata_json=?,not_before=?,updated_at=? WHERE id=?').run(encode(metadata),Math.max(now,task.not_before??0),now,task.id)
      const updated=this._get(task.id);this._event(updated,'requested_manually');return updated
    }
    return this._get(task.id)
  }
  _enqueue(input){
    fields(input,['platform','kind','trigger','idempotency_key','target','body','source_evidence_id','not_before','estimated_tokens','human','heavy','execution','initial_status'])
    if(!this.store.readOnly)restoreExpiredBudgetOverrides({store:this.store,now:this.now})
    const p=this._policy(),platform=choice(input.platform,PLATFORMS,'platform'),kind='activity.'+choice(input.kind,KINDS,'kind'),trigger=choice(input.trigger??(input.human?'incoming':'autonomous'),['manual','autonomous','incoming'],'trigger')
    const execution=choice(input.execution??'model',['model','publication'],'execution'),body=text(input.body??'','body',200000),target=targetOf(input.target??{})
    if(input.human!==undefined&&typeof input.human!=='boolean'||input.heavy!==undefined&&typeof input.heavy!=='boolean')throw new Error('human/heavy必须为布尔值')
    const human=input.human===true,heavy=input.heavy??!human,now=this._now(),not_before=time(input.not_before??now,'not_before')
    if(execution==='publication'&&kind!=='activity.incoming')throw new Error('准备发表只能进入独立publication incoming载体')
    const initial_status=choice(input.initial_status??'queued',['queued','draft'],'initial_status')
    if(kind==='activity.explore'){
      // A started, blocked model round has ended. Keep its outcome frozen;
      // a later fresh round still passes current gates and has its own key.
      const old=this._list(OPEN).find(row=>row.platform===platform&&row.kind===kind&&!(row.status==='blocked'&&(row.metadata.dispatch_started||row.metadata.model_started))&&(row.target.bar??'')===(target.bar??'')&&(!target.round_limits||encode(row.target.round_limits??{})===encode(target.round_limits)))
      if(old){
        if(trigger==='manual'&&old.status==='queued'&&!old.metadata.dispatch_started&&!old.metadata.model_started&&old.metadata.trigger!=='manual'){
          const metadata={...old.metadata,trigger:'manual',last_error:''}
          this.store.db.prepare('UPDATE actions SET metadata_json=?,not_before=?,updated_at=? WHERE id=?').run(encode(metadata),now,now,old.id)
        }
        return {task:project(this.store.db.prepare(SELECT+' WHERE id=?').get(old.id)),duplicate:true}
      }
    }
    if(execution==='publication'){
      const old=this.store.db.prepare(`SELECT id FROM actions WHERE ${PREFIX}
        AND json_extract(target_json,'$.action_id')=? AND json_type(target_json,'$.action_id')='text'
        AND json_extract(metadata_json,'$.execution')='publication'
        ORDER BY created_at,id LIMIT 1`).get(target.action_id)
      if(old)return {task:this._get(old.id),duplicate:true}
    }
    const key=text(input.idempotency_key??randomUUID(),'idempotency_key',512,true)
    if(/[\0\r\n]/.test(key))throw new Error('idempotency_key不能包含控制分隔符')
    const dedupe_key=hash(encode([platform,kind,key])),id='activity:'+dedupe_key
    const source_evidence_id=input.source_evidence_id??null
    if(source_evidence_id!==null)text(source_evidence_id,'source_evidence_id',160,true)
    const request_digest=hash(encode({platform,kind,target,body,source_evidence_id,execution})),previous=this._get(id,true)
    if(previous){if(previous.request_digest!==request_digest)throw new Error('同一活动标识出现不同目标或正文，未覆盖');return {task:this._manualRequest(previous,trigger),duplicate:true}}
    const estimated_tokens=execution==='publication'?0:integer(input.estimated_tokens??(human?p.budget?.human_reserve_tokens??3000:p.budget?.reserve_tokens??10000),'estimated_tokens',1)
    const metadata={schema_version:1,record_type:'activity_task',trigger,execution,dedupe_key,estimated_tokens,human,heavy,attempts:0,lease_token:'',lease_until:0,
      model_started:false,dispatch_started:false,reservation_id:'',batch_id:'',actual_tokens:0,usage_known:false,last_error:'',completed_at:null,not_started:false}
    this.store.db.prepare('INSERT INTO actions(id,platform,kind,target_json,body,body_digest,request_digest,status,source_evidence_id,created_at,updated_at,not_before,metadata_json) VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?)')
      .run(id,platform,kind,encode(target),body,hash(Buffer.from(body,'utf8')),request_digest,initial_status,source_evidence_id,now,now,not_before,encode(metadata))
    const task=this._get(id);this._event(task,'enqueued')
    if(execution==='model'&&(human||trigger==='manual')&&!monitoredIncoming(task)){
      const state=this._state()
      state.value.idle.last_activity_at=now
      if(platform==='tieba')state.value.idle.tieba_last_activity_at=now
      this._save(state)
    }
    return {task,duplicate:false}
  }
  enqueueIncoming(input,{public_context='',private_account_uid,avatar_followup_of}={}){
    this.store._write();fields(input,['platform','kind','trigger','idempotency_key','target','body','source_evidence_id','not_before','estimated_tokens','human','heavy']);text(public_context,'公开引用上下文',input.platform==='tieba'?TIEBA_INCOMING_CONTEXT_CHARS:4000)
    if(input?.kind!=='incoming'||input.execution!==undefined||input.initial_status!==undefined)throw Error('来信必须使用原生消息执行器')
    if(private_account_uid!==undefined&&(!['tieba','bilibili'].includes(input.platform)||input.target?.channel!=='dm'||
      typeof private_account_uid!=='string'||!/^[1-9]\d{0,99}$/.test(private_account_uid)||input.target.recipient_uid!==input.target.actor_uid||
      input.target.conversation_id!=='dm:'+input.target.actor_uid||input.target.actor_uid===private_account_uid||public_context))
      throw Error('私信只接受原生收件端核验的接收账号')
    return this.store.transaction(()=>{
      const platform=choice(input.platform,PLATFORMS,'platform'),key=text(input.idempotency_key,'idempotency_key',512,true),id='activity:'+hash(encode([platform,'activity.incoming',key])),old=this._get(id,true),source=input.source_evidence_id?this.store.db.prepare('SELECT platform,source_type,direction,actor_uid,conversation_id,CAST(text AS BLOB) bytes FROM evidence WHERE id=?').get(input.source_evidence_id):null
      if(avatar_followup_of!==undefined){
        const original=this._get(avatar_followup_of,true)
        if(platform!=='tieba'||input.trigger!=='incoming'||input.human!==true||input.target?.channel!=='comment'||private_account_uid!==undefined||
          original?.platform!=='tieba'||original.kind!=='activity.incoming'||original.status!=='completed'||original.metadata.avatar_followup_of||
          original.metadata.execution!=='model'||original.metadata.trigger!=='incoming'||original.metadata.human!==true||
          original.source_evidence_id!==input.source_evidence_id||original.body!==input.body||source?.platform!=='tieba'||
          source.direction!=='in'||source.source_type!=='user'||source.actor_uid!==input.target.actor_uid||source.conversation_id!==input.target.conversation_id||
          original.metadata.public_context!==public_context||encode(original.target)!==encode(targetOf(input.target)))
          throw new Error('头像补画只能绑定同一条已结案的真实贴吧报名')
      }
      if(old&&old.metadata.execution==='model'&&old.metadata.human===true&&input.human===true&&old.source_evidence_id===input.source_evidence_id&&source?.platform===platform&&source.source_type==='user'&&source.direction==='in'&&source.actor_uid===input.target?.actor_uid&&source.conversation_id===input.target?.conversation_id&&Buffer.from(source.bytes).toString('utf8')===input.body&&encode(old.target)===encode(targetOf(input.target)))return {task:this._manualRequest(old,input.trigger),duplicate:true}
      const result=this._enqueue(input)
      if(!result.duplicate&&(public_context||private_account_uid||avatar_followup_of)){
        const metadata={...result.task.metadata,...(public_context?{public_context}:{private_account_uid}),...(avatar_followup_of?{avatar_followup_of}:{})}
        this.store.db.prepare('UPDATE actions SET metadata_json=? WHERE id=?').run(encode(metadata),result.task.id)
        result.task=this._get(result.task.id)
      }
      return result
    })
  }
  enqueue(input){this.store._write();if(input?.execution!==undefined||input?.initial_status!==undefined)throw new Error('通用enqueue不接受执行器或审批状态覆盖');return this.store.transaction(()=>this._enqueue(input))}
  freezeWorkflowAdmission(batch,select){
    if(typeof select!=='function')throw new Error('工作流接管须由可信宿主选择')
    return this.store.transaction(()=>({...batch,tasks:batch.tasks.map(item=>{
      const task=this._get(item.id,true)
      if(!task||task.status!=='leased'||task.metadata.execution!=='model'||task.metadata.batch_id!==batch.id)
        throw new Error('工作流接管只能绑定本轮已领取的原生活动')
      if(Object.hasOwn(task.metadata,'workflow_admission'))return this._get(task.id)
      const scope=select(task),metadata={...task.metadata,workflow_admission:scope??null}
      this.store.db.prepare("UPDATE actions SET metadata_json=? WHERE id=? AND status='leased'").run(encode(metadata),task.id)
      return this._get(task.id)
    })}))
  }
  runOneRound(platform,options={}){
    fields(options,['trigger','read_per_round','reply_per_round','idempotency_key','bar']);const trigger=options.trigger??'manual'
    choice(platform,['tieba','bilibili'],'探索平台');choice(trigger,['manual','autonomous'],'trigger')
    if(!this.channel_available(platform))throw new Error('请先在模块管理启用该平台')
    const limits={};for(const key of ['read_per_round','reply_per_round'])if(options[key]!==undefined)limits[key]=integer(options[key],key,key==='read_per_round'?1:0,platform==='tieba'&&key==='reply_per_round'?100:30)
    if(Object.keys(limits).length&&trigger!=='manual')throw new Error('单轮覆盖仅限主人手动发起')
    if(options.bar!==undefined&&(platform!=='tieba'||trigger!=='manual'))throw new Error('指定贴吧仅限主人手动发起')
    const bar=options.bar===undefined?'':canonicalBar(options.bar)
    return this.enqueue({platform,kind:'explore',trigger,target:{autonomous:true,...(bar?{bar}:{}),...(Object.keys(limits).length?{round_limits:limits}:{})},human:false,heavy:true,...(options.idempotency_key?{idempotency_key:options.idempotency_key}:{})})
  }
  enqueuePublication(input){
    this.store._write();fields(input,['platform','action_id','idempotency_key'])
    return this.store.transaction(()=>{
      const linked=project(this.store.db.prepare(SELECT+' WHERE id=?').get(text(input.action_id,'action_id',160,true)),{internal:true})
      if(!linked||linked.platform!==input.platform||!linked.kind.startsWith(linked.platform+'.'))throw new Error('准备发表必须引用同平台真实NativeOutbox动作')
      const result=this._enqueue({platform:input.platform,kind:'incoming',trigger:'manual',execution:'publication',initial_status:'draft',idempotency_key:input.idempotency_key??'publication:'+linked.id,
        target:{action_id:linked.id,request_digest:linked.request_digest},body:linked.body,human:false,heavy:false})
      return result
    })
  }
  _publication(task){
    const linked=new NativeOutbox({store:this.store,now:this.now}).get(task.target.action_id,{internal:true})
    if(!linked||linked.platform!==task.platform||!linked.kind.startsWith(linked.platform+'.')||linked.request_digest!==task.target.request_digest||linked.body_digest!==task.body_digest)throw new Error('发表载体与原稿目标或正文不一致')
    return linked
  }
  _queuedTiebaPosts(){
    const rows=this.store.db.prepare(`SELECT carrier.id FROM actions carrier
      JOIN actions post ON post.id=json_extract(carrier.target_json,'$.action_id')
      WHERE carrier.platform='tieba' AND carrier.kind='activity.incoming' AND carrier.status='queued'
        AND json_extract(carrier.metadata_json,'$.execution')='publication'
        AND post.platform='tieba' AND post.kind IN ('tieba.post','tieba.reply') AND post.status IN ('queued','blocked')
        AND json_extract(post.metadata_json,'$.scheduled_reply') IS NULL
      ORDER BY carrier.created_at,carrier.id`).all()
    const posts=[]
    for(const row of rows){
      const task=this._get(row.id,true)
      if(task.metadata.trigger!=='manual'||task.metadata.lease_token||task.metadata.dispatch_started!==false)continue
      const post=this._publication(task)
      if(post.status!=='queued'||!post.approval_token||post.metadata.network_started!==false||post.metadata.lease_token)continue
      const {bar,title,thread_id,post_id,sub_reply_id,reply_uid}=post.target
      if(post.kind==='tieba.reply'&&!post_id&&numberedTiebaReply(post.body))continue
      const item={action_id:post.id,kind:post.kind,bar,created_at:post.created_at,
        ...(post.kind==='tieba.post'?{title}:{thread_id,...(post_id?{post_id}:{}),...(sub_reply_id?{sub_reply_id}:{}),
          ...(reply_uid?{reply_uid}:{}),preview:post.body.slice(0,80).toWellFormed()}),
        not_before:Math.max(task.not_before,post.not_before),priority:!!task.metadata.tieba_post_priority}
      posts.push({item,task})
    }
    return posts.sort((a,b)=>(b.task.metadata.tieba_post_priority??0)-(a.task.metadata.tieba_post_priority??0))
  }
  queuedTiebaPosts(){
    return this.store.readSnapshot(()=>this._queuedTiebaPosts().map(row=>row.item))
  }
  prioritizeTiebaPost(action_id){
    this.store._write()
    return this.store.transaction(()=>{
      const posts=this._queuedTiebaPosts(),matches=posts.filter(row=>row.item.action_id===action_id)
      if(matches.length!==1)throw new Error('找不到唯一可优先的已授权待发主题帖或回帖。定时和连载按原顺序发送，请核对队列和回执，不要重发。')
      const {task,item}=matches[0]
      const changed=!item.priority||posts[0].task.id!==task.id
      if(changed){
        // Only change the carrier's rank. Keep the approved draft and both dispatch deadlines intact.
        const rank=(posts[0].task.metadata.tieba_post_priority??0)+1
        const metadata={...task.metadata,tieba_post_priority:rank}
        this.store.db.prepare("UPDATE actions SET metadata_json=?,updated_at=? WHERE id=? AND status='queued'")
          .run(encode(metadata),this._now(),task.id)
        this._event({...task,metadata},'tieba_post_prioritized',{action_id})
      }
      return {...item,priority:true,changed,status:'queued',published:false}
    })
  }
  cancelIgnoredTiebaQueue(actor_uid){
    return this.store.transaction(()=>{
      const cfg=nativePlatformDocument(this.store,'tieba')?.value.tieba
      if(typeof actor_uid!=='string'||!/^[1-9]\d{0,29}$/.test(actor_uid)||
        !cfg?.reply_pauses?.some(row=>row.actor_uid===actor_uid&&row.until===tiebaLocalIgnoreUntil))
        throw Error('请先在插件内忽略此贴吧账号')
      const outbox=new NativeOutbox({store:this.store,now:this.now})
      const cancelled={incoming:0,outgoing:0,carriers:0}
      // Workflow-owned queued messages are stored as blocked until dispatch.
      const pending=this.store.db.prepare(`SELECT id,target_json FROM actions WHERE platform='tieba'
        AND kind IN ('tieba.reply','tieba.message','tieba.post') AND status IN ('queued','blocked')
        AND (${NATIVE_OUTBOX_STATUS_SQL})='queued'`).all()
      const ids=new Set()
      for(const row of pending){
        if(tiebaPeer(JSON.parse(row.target_json))!==actor_uid)continue
        const action=outbox.get(row.id)
        outbox.cancel(row.id,{expected_digest:action.request_digest,reason:ignoredPeerReason})
        ids.add(row.id);cancelled.outgoing++
      }
      const tasks=this.store.db.prepare(`SELECT id,target_json,json_extract(metadata_json,'$.execution') execution FROM actions WHERE platform='tieba'
        AND status='queued' AND kind='activity.incoming'`).all()
      for(const row of tasks){
        const target=JSON.parse(row.target_json),publication=row.execution==='publication'
        if(publication?!ids.has(target.action_id):tiebaPeer(target)!==actor_uid)continue
        this._finishInvalid(this._get(row.id,true),ignoredPeerReason,'cancelled')
        cancelled[publication?'carriers':'incoming']++
      }
      return cancelled
    })
  }
  _tiebaChapterOrder(tasks){
    const available=new Map(),threads=new Map()
    let priority=false
    const locate=this.store.db.prepare(`SELECT json_extract(target_json,'$.thread_id') thread_id FROM actions
      WHERE id=? AND platform='tieba' AND kind='tieba.reply' AND json_extract(target_json,'$.post_id') IS NULL`)
    for(const task of tasks){
      if(task.platform!=='tieba'||task.status!=='queued'||task.metadata.execution!=='publication')continue
      const chapter=numberedTiebaReply(task.body)
      if(!chapter)continue
      const thread_id=locate.get(task.target.action_id)?.thread_id
      if(!thread_id)continue
      if(!threads.has(thread_id))threads.set(thread_id,new Map())
      const books=threads.get(thread_id)
      if(!books.has(chapter.book))books.set(chapter.book,[])
      books.get(chapter.book).push(task)
    }
    if(!threads.size)return {available,priority}
    const chapterLimits=new Map()
    for(const setting of nativePlatformDocument(this.store,'tieba')?.value.tieba?.chapter_publication_limits??[]){
      const [thread,limit]=setting.split(/[ \t]+/u)
      chapterLimits.set(thread,Math.min(chapterLimits.get(thread)??Infinity,Number(limit)))
    }
    const fetch=this.store.db.prepare(`SELECT id,status,substr(CAST(body AS TEXT),1,100) heading FROM actions
      WHERE platform='tieba' AND kind='tieba.reply' AND json_extract(target_json,'$.thread_id')=?
        AND json_extract(target_json,'$.post_id') IS NULL AND substr(CAST(body AS TEXT),1,1)='《'
        AND status IN ('queued','leased','submitting','unknown','blocked','confirmed') ORDER BY created_at,id`)
    for(const [thread,books] of threads){
      const limit=chapterLimits.get(thread)??Infinity
      const records=fetch.all(thread),chapters=new Map()
      for(const row of records){
        const chapter=numberedTiebaReply(row.heading)
        if(!chapter||!books.has(chapter.book))continue
        if(!chapters.has(chapter.book))chapters.set(chapter.book,new Map())
        const byNumber=chapters.get(chapter.book)
        if(!byNumber.has(chapter.number))byNumber.set(chapter.number,[])
        byNumber.get(chapter.number).push(row)
      }
      for(const [book,entries] of books){
        const byNumber=chapters.get(book)??new Map(),numbers=[...byNumber.keys()].sort((a,b)=>a-b)
        let nextId
        for(let number=numbers[0];number<=Math.min(numbers.at(-1),limit);number++){
          const rows=byNumber.get(number)
          if(!rows)break
          if(rows.some(row=>row.status==='confirmed'))continue
          if(Number.isFinite(limit)&&!rows.some(row=>row.status==='unknown')&&rows.some(row=>['queued','leased','submitting'].includes(row.status)))priority=true
          if(!rows.some(row=>['leased','submitting','unknown'].includes(row.status)))nextId=rows.find(row=>row.status==='queued')?.id
          break
        }
        for(const task of entries){
          const chapter=numberedTiebaReply(task.body)
          const reason=chapter.number>limit?'chapter_hold':task.target.action_id===nextId?'ready':'chapter_order'
          available.set(task.id,{reason,limited:Number.isFinite(limit)})
        }
      }
    }
    return {available,priority}
  }
  activatePublication(id,{expected_digest}={}){
    this.store._write()
    return this.store.transaction(()=>{
      const task=this._get(id,true)
      if(!task||task.metadata.execution!=='publication'||task.request_digest!==expected_digest)throw new Error('准备发表内容与批准时不一致')
      if(task.status==='queued')return {task:this._get(id),duplicate:true}
      if(task.status!=='draft')throw new Error('未知、已执行或被阻断的发表载体不能重新激活')
      const linked=this._publication(task)
      if(linked.status!=='queued'||!linked.approval_token)throw new Error('原稿仍需明确授权；活动队列不会自动批准')
      this.store.db.prepare("UPDATE actions SET status='queued',updated_at=? WHERE id=?").run(this._now(),id)
      const result=this._get(id);this._event(result,'publication_activated');return {task:result,duplicate:false}
    })
  }
  resumeUnsentPublication(id,{expected_digest}={}){
    this.store._write()
    return this.store.transaction(()=>{
      const task=this._get(id,true)
      if(!task||task.request_digest!==expected_digest||task.metadata.execution!=='publication'||task.status!=='unknown'||task.metadata.dispatch_started||task.metadata.model_started)throw new Error('只能恢复已核实未开始发送的发表任务')
      const linked=this._publication(task)
      if(linked.status!=='queued'||linked.metadata.network_started===true||!linked.approval_token)throw new Error('原稿未被确认尚未发送，保持原状且不重放')
      const metadata={...task.metadata,lease_token:'',lease_until:0,completed_at:null,not_started:true,last_error:'已核实未开始网络发送，保留原授权和原稿恢复排队'}
      this.store.db.prepare("UPDATE actions SET status='queued',not_before=?,updated_at=?,metadata_json=? WHERE id=?").run(Math.max(this._now(),linked.not_before??0),this._now(),encode(metadata),id)
      this._event({...task,status:'queued',metadata},'unsent_resumed')
      return {task:this._get(id),network_replayed:false}
    })
  }
  // A read-only preflight can only skip an empty cycle. The writer still
  // checks current leases, proofs and workflow authority in its transaction.
  publicationRecoveryPending(now){
    return {parked:this._parkedCandidates().length>0,orphan:this._orphanCandidates(now).length>0}
  }
  _parkedCandidates(){
    return this.store.db.prepare(`SELECT carrier.id FROM actions carrier
        JOIN actions source ON source.id=json_extract(carrier.target_json,'$.action_id')
        WHERE carrier.kind='activity.incoming' AND carrier.status='draft'
        AND carrier.${PREFIX}
        AND json_extract(carrier.metadata_json,'$.execution')='publication'
        AND json_extract(carrier.metadata_json,'$.last_error')='原稿需要明确授权'
        AND source.status='blocked' AND json_extract(source.metadata_json,'$.workflow_channel_action')=1
        AND json_extract(source.metadata_json,'$.workflow_pending')='queued'
        AND EXISTS (SELECT 1 FROM journal_events j WHERE +j.source_type='native_activity'
          AND j.event_key>='activity:'||carrier.id||':publication_activated:'
          AND j.event_key<'activity:'||carrier.id||':publication_activated;')
        ORDER BY carrier.created_at,carrier.id LIMIT 100`).all()
  }
  recoverParkedWorkflowPublications(verify){
    this.store._write()
    if(typeof verify!=='function')throw new Error('受控发件恢复须由渠道工作流核验')
    return this.store.transaction(()=>{
      const candidates=this._parkedCandidates()
      let restored=0
      for(const {id} of candidates){
        const task=this._get(id,true)
        if(task.metadata.dispatch_started||task.metadata.model_started||task.metadata.lease_token)continue
        let linked
        try{
          linked=this._publication(task)
          if(linked.status!=='queued'||!linked.approval_token||linked.metadata.network_started!==false)continue
          const verified=verify(linked)
          if(!Array.isArray(verified)||!verified.length)continue
        }catch{continue}
        const now=this._now(),metadata={...task.metadata,completed_at:null,last_error:'',not_started:true}
        const changed=this.store.db.prepare("UPDATE actions SET status='queued',updated_at=?,not_before=?,metadata_json=? WHERE id=? AND status='draft' AND request_digest=?")
          .run(now,Math.max(task.not_before,linked.not_before),encode(metadata),id,task.request_digest)
        if(changed.changes){this._event(this._get(id),'workflow_publication_restored');restored++}
      }
      return restored
    })
  }
  _orphanCandidates(now){
    return this.store.db.prepare(`SELECT carrier.id FROM actions carrier
        JOIN actions source ON source.id=json_extract(carrier.target_json,'$.action_id')
        WHERE carrier.kind='activity.incoming' AND carrier.status IN ('leased','unknown')
        AND carrier.${PREFIX}
        AND json_extract(carrier.metadata_json,'$.execution')='publication'
        AND source.status='leased' AND json_extract(source.metadata_json,'$.workflow_channel_action')=1
        AND json_extract(source.metadata_json,'$.network_started')=0
        AND json_extract(source.metadata_json,'$.lease_until') BETWEEN 1 AND ?
        AND (carrier.status='unknown' OR json_extract(carrier.metadata_json,'$.lease_until') BETWEEN 1 AND ?)`).all(now,now)
  }
  recoverOrphanedWorkflowPublications({holder_id,verify}={}){
    this.store._write()
    if(typeof verify!=='function'||typeof holder_id!=='string'||!holder_id)throw new Error('恢复受控发表需要当前渠道租约和原决定核验')
    return this.store.transaction(()=>{
      const now=this._now(),lease=this.store.getDocument('runtime-lease:channels'),recovered=[]
      if(lease?.type!=='runtime_lease'||lease.value.pid!==process.pid||lease.value.holder_id!==holder_id||lease.value.lease_until<=now)return {recovered}
      // Older executors may move the carrier to unknown when the untouched outbox lease expires.
      // The write-start journal and exact outbox lease still prove the original request boundary.
      const candidates=this._orphanCandidates(now)
      const lastEvent=this.store.db.prepare(`SELECT event_key,status,metadata_json,source_type,platform FROM journal_events
        WHERE event_key>=? AND event_key<? ORDER BY rowid DESC LIMIT 1`)
      const networkAttempt=this.store.db.prepare('SELECT 1 FROM journal_events WHERE event_key>=? AND event_key<? LIMIT 1')
      const deaths=new Map(),outbox=new NativeOutbox({store:this.store,now:this.now})
      for(const {id} of candidates){
        const task=this._get(id,true),metadata=task.metadata
        const pid=metadata.lease_owner_pid,previousHolder=metadata.lease_owner_holder_id
        if(!Number.isSafeInteger(pid)||pid<1||pid===process.pid||typeof previousHolder!=='string'||!previousHolder||previousHolder===holder_id)continue
        if(metadata.dispatch_started!==false||metadata.model_started!==false||metadata.reservation_id||metadata.estimated_tokens!==0||!metadata.batch_id)continue
        if(task.status==='leased'?!metadata.lease_token:metadata.lease_token!==''||metadata.lease_until!==0)continue
        let linked
        try{linked=this._publication(task)}catch{continue}
        const draft=linked.metadata,token=draft.lease_token
        if(linked.status!=='leased'||draft.workflow_channel_action!==true||draft.network_started!==false||!linked.approval_token||!token||
          draft.lease_owner_pid!==pid||draft.lease_owner_holder_id!==previousHolder||linked.submitted_at!==null||linked.confirmed_at!==null||
          !isPlainObject(linked.receipt)||Object.keys(linked.receipt).length)continue
        const draftRequest=hash(encode({platform:linked.platform,kind:linked.kind,target:linked.target,body:linked.body}))
        const carrierRequest=hash(encode({platform:task.platform,kind:task.kind,target:task.target,body:task.body,source_evidence_id:task.source_evidence_id,execution:metadata.execution}))
        if(linked.request_digest!==draftRequest||linked.body_digest!==hash(Buffer.from(linked.body,'utf8'))||
          task.request_digest!==carrierRequest||task.body!==linked.body)continue
        const carrierKey='activity:'+task.id
        const carrierEvent=lastEvent.get(carrierKey+':',carrierKey+';')
        const carrierEvidence=carrierEvent?JSON.parse(carrierEvent.metadata_json):null
        const expectedEvent=task.status==='leased'?'leased':'lease_expired'
        if(carrierEvent?.source_type!=='native_activity'||carrierEvent.platform!==task.platform||
          carrierEvent.status!==(task.status==='leased'?'pending':'unknown')||carrierEvidence?.event_name!=='activity.'+expectedEvent||
          carrierEvidence.task_id!==task.id||carrierEvidence.batch_id!==metadata.batch_id)continue
        const draftEvent=lastEvent.get(linked.id+':',linked.id+';')
        if(draftEvent?.source_type!=='native_action_service'||draftEvent.platform!==linked.platform||
          draftEvent.event_key!==linked.id+':leased:'+token||draftEvent.status!=='pending'||
          networkAttempt.get(linked.id+':network_started:',linked.id+':network_started;'))continue
        if(!deaths.has(pid)){
          let dead=false
          try{process.kill(pid,0)}catch(error){dead=error.code==='ESRCH'}
          deaths.set(pid,dead)
        }
        if(!deaths.get(pid))continue
        try{const bindings=verify(linked);if(!Array.isArray(bindings)||!bindings.length)continue}catch{continue}
        const reason='原执行进程已退出且网络未开始，按原授权恢复待发稿'
        outbox.finish(linked.id,{lease_token:token,outcome:'not_started',detail:reason})
        const next={...metadata,lease_token:'',lease_until:0,completed_at:null,not_started:true,last_error:reason}
        const notBefore=Math.max(now,task.not_before,linked.not_before)
        const changed=this.store.db.prepare('UPDATE actions SET status=?,not_before=?,updated_at=?,metadata_json=? WHERE id=? AND status=? AND request_digest=?')
          .run('queued',notBefore,now,encode(next),task.id,task.status,task.request_digest)
        if(changed.changes!==1)throw new Error('恢复期间发表载体发生变化')
        this._event({...task,status:'queued',metadata:next},'orphaned_workflow_publication_restored',{action_id:linked.id,network_replayed:false})
        recovered.push({carrier_id:task.id,action_id:linked.id})
      }
      return {recovered}
    })
  }
  noteActivity({source_at=this._now()}={}){this.store._write();time(source_at,'source_at');return this.store.transaction(()=>{const state=this._state();state.value.idle.last_activity_at=Math.max(state.value.idle.last_activity_at,source_at);this._save(state);return {last_activity_at:state.value.idle.last_activity_at}})}
  blockPlatform(platform,{reason='需要平台验证',until=null}={}){
    this.store._write();choice(platform,PLATFORMS,'platform');text(reason,'reason',2000);if(until!==null)time(until,'until')
    return this.store.transaction(()=>{const state=this._state();state.value.blocks=state.value.blocks.filter(row=>row.platform!==platform);state.value.blocks.push({platform,reason,blocked_at:this._now(),until});this._save(state);return {platform,blocked:true,until,reason}})
  }
  clearPlatformBlock(platform){
    this.store._write();choice(platform,PLATFORMS,'platform')
    return this.store.transaction(()=>{
      const state=this._state();state.value.blocks=state.value.blocks.filter(row=>row.platform!==platform);this._save(state)
      for(const task of this._list(['blocked']).filter(row=>row.platform===platform)){
        // Once a model or publication actually began, clearing a login/captcha
        // latch is not evidence that its old action did not happen.
        if(task.metadata.dispatch_started||task.metadata.model_started){this._finishInvalid(task,'验证门禁已清除；原执行仍不重放','unknown');continue}
        const metadata={...task.metadata,last_error:'',not_started:true}
        this.store.db.prepare("UPDATE actions SET status='queued',not_before=?,updated_at=?,metadata_json=? WHERE id=?").run(this._now(),this._now(),encode(metadata),task.id)
      }
      return {platform,blocked:false}
    })
  }
  _canRetryTieba(task){
    if(!monitoredIncoming(task)||task.platform!=='tieba'||task.metadata.execution!=='model'||task.target.channel!=='comment'||
      task.metadata.origin_reminder_receipt||task.metadata.avatar_followup_of||!task.source_evidence_id||
      (task.metadata.rate_limit_retries??0)>=3)return false
    const t=task.target
    const source=this.store.db.prepare("SELECT source_at FROM evidence WHERE id=? AND platform='tieba' AND direction='in' AND source_type='user' AND visibility='public' AND actor_uid=? AND conversation_id=? AND source_message_id=?")
      .get(task.source_evidence_id,t.actor_uid,t.conversation_id,'reply:'+t.source_message_id)
    if(!source||this._barReplyIgnored(task)||this._threadReplySkipped(task)||
      tiebaReplyPaused(nativePlatformDocument(this.store,'tieba')?.value.tieba,t.actor_uid,this._now(),source.source_at))return false
    if(this.store.db.prepare("SELECT 1 FROM actions WHERE source_evidence_id=? AND platform='tieba' AND id<>? LIMIT 1").get(task.source_evidence_id,task.id))return false
    return !this.store.db.prepare(`SELECT 1 FROM actions WHERE platform='tieba' AND kind='tieba.reply'
      AND json_extract(target_json,'$.thread_id')=? AND json_extract(target_json,'$.post_id')=?
      AND coalesce(json_extract(target_json,'$.sub_reply_id'),'')=? LIMIT 1`).get(t.thread_id,t.post_id,t.sub_reply_id??'')
  }
  _queueLimited(task,reason){
    const now=this._now(),metadata={...task.metadata,rate_limit_retries:(task.metadata.rate_limit_retries??0)+1,
      last_error:reason,completed_at:null,lease_token:'',lease_until:0,dispatch_started:false,model_started:false,not_started:true}
    this.store.db.prepare("UPDATE actions SET status='queued',updated_at=?,not_before=?,metadata_json=? WHERE id=?").run(now,now,encode(metadata),task.id)
    this._event({...task,status:'queued',metadata},'rate_limit_deferred')
  }
  _qqGroupAllowed(target,p,cache){
    const groups=p.qq?.group_conversations??[]
    const id=target.conversation_id??(target.target==='group'?groups[0]:undefined)
    if(!id?.startsWith('group:'))return target.target!=='group'
    if(!(p.idle?.qq_targets??['owner','group']).includes('group'))return false
    // Share this snapshot only within one synchronous scheduling pass.
    let policy=cache?.get(qqGroupAccess)
    if(!policy){
      const access=nativePlatformDocument(this.store,'qq')?.value.qq?.access
      policy={groups:new Set(groups),groupPolicy:access?.group_policy??'disabled',groupAllowFrom:access?.allowed_group_uids??[]}
      cache?.set(qqGroupAccess,policy)
    }
    return policy.groups.has(id)&&groupAllowed(id.slice(6),policy)
  }
  _pausedQQGroup(task,p,cache){
    return task.platform==='qq'&&task.kind==='activity.chat'&&task.metadata.execution==='model'&&
      task.metadata.trigger==='autonomous'&&!this._qqGroupAllowed(task.target,p,cache)
  }
  _gate(task,state,p,{include_batch=true,model_gate_cache}={}){
    const now=this._now(),phase=valleyDecision(now,p)
    if(p.enabled!==true)return {reason:'disabled',next_eligible_at:null}
    const maintenance=isCoreMaintenance(task)
    if(!maintenance&&!this.channel_available(task.platform))return {reason:'module_paused',next_eligible_at:null}
    // Access can change after enqueue. Retain the original target without
    // repeatedly leasing a model slot for a conversation QQ cannot open.
    if(this._pausedQQGroup(task,p,model_gate_cache))return {reason:'qq_group_denied',next_eligible_at:null,detail:qqGroupDenied}
    const block=maintenance?null:this._block(state,task.platform)
    if(block)return {reason:'platform_blocked',next_eligible_at:block.until??null,detail:block.reason}
    const platformState=maintenance?null:this.store.getDocument('platform-state-'+task.platform)?.value
    if(platformState?.verification_required||platformState?.paused_until>now)return{reason:'platform_blocked',next_eligible_at:platformState.verification_required?null:platformState.paused_until,detail:platformState.verification_reason??'平台要求核验或退避'}
    if(this._barReplyIgnored(task))return {reason:'owner_bar_ignored',next_eligible_at:null}
    if(this._threadReplySkipped(task))return {reason:'owner_thread_skipped',next_eligible_at:null}
    if(task.metadata.execution==='model'){const gate=this.model_gate?.(task,model_gate_cache);if(gate)return gate}
    if(task.platform==='qq'&&!task.metadata.human&&!maintenance){const quiet=quietDecision(now,p);if(quiet.quiet)return {reason:'qq_quiet',next_eligible_at:quiet.next_at}}
    if(task.platform==='tieba'&&task.metadata.execution==='model'&&monitoredIncoming(task)){
      const route=this.dsh_model?.()
      if(['workbuddy-cn','doubao-work'].includes(route?.provider)&&route.model){
        const until=this.store.db.prepare('SELECT expires_at FROM cache_entries WHERE key=?').get(rateKey(route))?.expires_at
        if(until>now)return {reason:'not_before',next_eligible_at:until,detail:'等待当前模型调用额度恢复'}
      }
    }
    if(task.not_before>now)return {reason:'not_before',next_eligible_at:task.not_before}
    if(task.metadata.execution!=='publication'){
      if(this.moneyBudgetEnabled()){const cash=this.money.status();if(cash.remaining_nano<(task.metadata.required_cost_nano??1))return{reason:'money_budget',next_eligible_at:shanghaiTime(now).midnight+86400000}}
      const urgent=task.metadata.human&&!task.metadata.heavy&&p.budget?.urgent_human_allowed===true
      const manual=task.metadata.trigger==='manual'
      if(!phase.valley&&!urgent&&!manual)return {reason:'peak',next_eligible_at:phase.nextValleyAt}
      if(!manual&&task.metadata.heavy&&Number.isFinite(phase.nextPeakAt)&&now+(p.batching?.min_valley_remaining_ms??120000)>=phase.nextPeakAt)return {reason:'valley_ending',next_eligible_at:valleyDecision(phase.nextPeakAt+1,p).nextValleyAt}
    }
    const delay=task.metadata.trigger==='manual'||task.metadata.execution==='publication'?0:task.metadata.human?p.batching?.human_batch_ms??0:p.batching?.batch_ms??30000
    if(include_batch&&task.created_at+delay>now)return {reason:'batching',next_eligible_at:task.created_at+delay}
    return {reason:'ready',next_eligible_at:now}
  }
  _barReplyIgnored(task){
    if(task.platform!=='tieba'||task.kind!=='activity.incoming'||task.metadata.execution!=='model'||task.target.channel!=='comment')return false
    return tiebaBarRepliesIgnored(this.store.getDocument('tieba')?.value.tieba,task.target.bar)
  }
  _threadReplySkipped(task){
    if(task.platform!=='tieba'||task.kind!=='activity.incoming'||task.metadata.execution!=='model'||task.metadata.human!==true||task.target.channel!=='comment'||!task.target.thread_id)return false
    const source=task.source_evidence_id?this.store.db.prepare("SELECT source_at FROM evidence WHERE id=? AND platform='tieba' AND direction='in' AND source_type='user'").get(task.source_evidence_id):null
    return tiebaThreadReplyPaused(this.store.getDocument('tieba')?.value.tieba,task.target.thread_id,this._now(),source?.source_at,{unknown_source_blocks:true})
  }
  _tiebaReplyOrder(tasks,account=tiebaPublicEventAccount(this.store)){
    const priority=new Map(),mentions=new Set()
    if(!tasks.some(task=>task.platform==='tieba'&&task.kind==='activity.incoming'))return {priority,mentions}
    const uids=new Map(this.store.db.prepare("SELECT platform_uid FROM platform_identities WHERE namespace='tieba' AND role='person' AND json_type(metadata_json,'$.owner_priority_reply')='true'").all().map(row=>[row.platform_uid,4]))
    const docId=this.store.getDocument('settings')?.value.platform_document_ids?.tieba??'tieba'
    const config=this.store.getDocument(docId)?.value.tieba??{},threads=new Set(config.priority_reply_threads??[])
    const now=this._now(),temporary=config.reply_tone_overrides??[]
    for(const rule of temporary)if(rule.priority===true&&now<rule.until)uids.set(rule.actor_uid,Math.max(2,uids.get(rule.actor_uid)??0))
    if(!account&&!uids.size&&!threads.size&&!tasks.some(task=>task.metadata.avatar_followup_of))return {priority,mentions}
    const source=this.store.db.prepare("SELECT source_message_id FROM evidence WHERE id=? AND platform='tieba' AND direction='in' AND source_type='user' AND visibility='public' AND actor_uid=? AND conversation_id=? AND text=?")
    const original=this.store.db.prepare(`SELECT e.actor_uid uid,e.source_message_id proof,
      json_extract(a.target_json,'$.source_message_id') message,
      CASE WHEN json_extract(a.metadata_json,'$.human')=1 THEN json_extract(a.metadata_json,'$.public_context') END context
      FROM actions a JOIN evidence e ON e.id=a.source_evidence_id AND e.actor_uid=json_extract(a.target_json,'$.actor_uid')
      WHERE a.platform='tieba' AND a.kind='activity.incoming' AND json_extract(a.metadata_json,'$.execution')='model'
      AND json_extract(a.metadata_json,'$.batch_id')=? AND json_extract(a.target_json,'$.channel')='comment'
      AND json_extract(a.target_json,'$.thread_id')=? AND json_extract(a.target_json,'$.post_id')=?
      AND coalesce(json_extract(a.target_json,'$.sub_reply_id'),'')=?
      AND e.platform='tieba' AND e.direction='in' AND e.source_type='user' AND e.visibility='public'
      AND e.conversation_id=json_extract(a.target_json,'$.conversation_id') AND e.text=a.body LIMIT 2`)
    for(const task of tasks){
      if(task.platform!=='tieba'||task.kind!=='activity.incoming')continue
      if(task.metadata.execution==='publication'){
        let linked
        try{linked=this._publication(task)}catch{continue}
        if(linked.kind!=='tieba.reply')continue
        const target=linked.target
        const batch=linked.metadata.prepared_in?.round_id
        const matches=batch&&target.post_id?original.all(batch,target.thread_id,target.post_id,target.sub_reply_id??''):[]
        const origin=matches.length===1?matches[0]:null
        if(origin&&(!target.reply_uid||target.reply_uid===origin.uid)&&origin.message===(target.sub_reply_id||target.post_id)&&
          verifiedTiebaMention(origin.context,account,origin.uid,origin.message,origin.proof))mentions.add(task.id)
        const rank=Math.max(threads.has(target.thread_id)?3:0,uids.get(target.reply_uid??origin?.uid)??0)
        if(rank)priority.set(task.id,rank)
      }else if(task.metadata.human===true&&task.target.channel==='comment'){
        const target=task.target,conversation=target.conversation_id
        const proof=source.get(task.source_evidence_id,target.actor_uid,conversation,task.body)
        if(!proof)continue
        const inThread=conversation==='thread:'+target.thread_id||conversation?.startsWith('thread:'+target.thread_id+':')
        if(inThread&&target.source_message_id===(target.sub_reply_id||target.post_id)&&
          verifiedTiebaMention(task.metadata.public_context,account,target.actor_uid,target.source_message_id,proof.source_message_id))mentions.add(task.id)
        const rank=Math.max(inThread&&task.metadata.avatar_followup_of?5:0,inThread&&threads.has(target.thread_id)?3:0,uids.get(target.actor_uid)??0)
        if(rank)priority.set(task.id,rank)
      }
    }
    return {priority,mentions}
  }
  _idle(state,p){
    const now=this._now(),cfg=p.idle??{},phase=valleyDecision(now,p)
    if(p.enabled!==true||cfg.enabled!==true||this.moneyBudgetEnabled()&&this.money.status().remaining_nano<=0||!phase.valley)return
    const wait=cfg.min_idle_ms??2700000,idle=state.value.idle,globalIdle=now-idle.last_activity_at>=wait
    const platformChoices=(cfg.explore_platforms??['bilibili','tieba']).filter(platform=>this.channel_available(platform)),tiebaExploration=platformChoices.includes('tieba')
    if(!globalIdle&&(!tiebaExploration||now<idle.next_explore_at))return
    if(tiebaExploration&&idle.tieba_last_activity_at===undefined){
      const row=this.store.db.prepare(`SELECT MAX(created_at) at FROM actions WHERE platform='tieba' AND kind IN ('activity.incoming','activity.explore')
        AND json_extract(metadata_json,'$.execution')='model' AND (json_extract(metadata_json,'$.trigger')='manual'
        OR kind='activity.explore' AND json_extract(metadata_json,'$.dispatch_started')=1)`).get()
      idle.tieba_last_activity_at=row.at??idle.last_activity_at
      this._save(state)
    }
    const tiebaIdle=now-(idle.tieba_last_activity_at??idle.last_activity_at)>=wait
    if(!globalIdle&&!tiebaIdle)return
    const pending=[...this._list(['queued','leased','running']),...this._list(['blocked']).filter(task=>task.kind==='activity.explore'&&!task.metadata.dispatch_started&&!task.metadata.model_started)],active=pending.filter(task=>ACTIVE.includes(task.status)),models=active.filter(task=>task.metadata.execution==='model')
    const foreground=models.filter(task=>!monitoredIncoming(task))
    const gateOptions={include_batch:false,model_gate_cache:new Map()}
    if(new Set(foreground.map(task=>task.metadata.batch_id||task.id)).size>=(p.batching?.max_concurrent??1))return
    const foregroundReady=pending.some(task=>task.status==='queued'&&task.metadata.execution==='model'&&!monitoredIncoming(task)&&new Set(models.filter(row=>row.platform===task.platform).map(row=>row.metadata.batch_id||row.id)).size<(p.batching?.max_per_platform??1)&&this._gate(task,state,p,gateOptions).reason==='ready')
    const choices=[]
    const platforms=platformChoices.filter(platform=>{
      const idleHere=platform==='tieba'?tiebaIdle:platform==='bilibili'&&globalIdle&&!foregroundReady
      const provider=this.store.getDocument('platform-state-'+platform)?.value
      if(!idleHere||this._block(state,platform)||provider?.verification_required||provider?.paused_until>now)return false
      return !pending.some(task=>task.platform===platform&&task.metadata.execution==='model'&&!monitoredIncoming(task)&&
        !(platform==='tieba'&&task.kind==='activity.maintenance')&&
        (task.kind!=='activity.incoming'||ACTIVE.includes(task.status)||['ready','batching'].includes(this._gate(task,state,p,gateOptions).reason)))
    })
    if(platforms.length&&now>=state.value.idle.next_explore_at)choices.push({kind:'explore',at:state.value.idle.next_explore_at})
    const chats=this.channel_available('qq')?qqProactiveTargets(p).filter(target=>this._qqGroupAllowed(target,p,gateOptions.model_gate_cache)):[]
    const pendingChat=pending.some(task=>task.platform==='qq'&&(task.status!=='queued'||!this._pausedQQGroup(task,p,gateOptions.model_gate_cache)))
    if(globalIdle&&!foregroundReady&&chats.length&&!pendingChat&&!this._block(state,'qq')&&!quietDecision(now,p).quiet&&now>=state.value.idle.next_chat_at)choices.push({kind:'chat',at:state.value.idle.next_chat_at})
    const next=choices.sort((a,b)=>a.at-b.at)[0]
    if(next?.kind==='explore'){
      const platform=platforms[state.value.idle.explore_cursor%platforms.length]
      const cursor=state.value.idle.tieba_explore_cursor??0
      const settings_id=this.store.getDocument('settings')?.value.platform_document_ids?.tieba??'tieba'
      const postBars=platform==='tieba'?proactiveTiebaPostBars(this.store.getDocument(settings_id)?.value.tieba):[]
      const bar=postBars.length&&cursor%3!==2?postBars[(cursor-Math.floor(cursor/3))%postBars.length]:''
      const target=bar?{autonomous:true,suggested_bar:bar,proactive_topic_check:true}:{autonomous:true}
      const result=this._enqueue({platform,kind:'explore',trigger:'autonomous',target,human:false,heavy:true})
      if(!result.duplicate){
        state.value.idle.explore_cursor++
        if(platform==='tieba')state.value.idle.tieba_explore_cursor=cursor+1
      }
      state.value.idle.next_explore_at=now+(cfg.explore_every_ms??5400000);this._save(state)
    }else if(next?.kind==='chat'){
      const target=chats[state.value.idle.chat_cursor%chats.length]
      this._enqueue({platform:'qq',kind:'chat',trigger:'autonomous',target,human:false,heavy:true})
      state.value.idle.chat_cursor++;state.value.idle.next_chat_at=now+(cfg.chat_every_ms??7200000);this._save(state)
    }
  }
  scheduleIdle(){
    this.store._write()
    return this.store.transaction(()=>{this._recoverExpired();const state=this._state();if(!state.revision)this._save(state);this._idle(state,this._policy());return {checked:true}})
  }
  /** Startup recovery is limited to the last persisted channel process. An
   * absent PID, live/reused PID or denied liveness probe is never death proof.
   * Old untagged leases keep the conservative normal expiry path. */
  recoverDeadChannelLeases(){
    this.store._write()
    return this.store.transaction(()=>{
      const saved=this.store.getDocument('runtime-lease:channels'),owner=saved?.value,recovered=[]
      if(saved?.type!=='runtime_lease'||!Number.isSafeInteger(owner?.pid)||owner.pid<1||owner.pid===process.pid||typeof owner.holder_id!=='string'||!owner.holder_id)return {checked:true,recovered,reason:'no_previous_process'}
      try{process.kill(owner.pid,0);return {checked:true,recovered,reason:'previous_process_alive'}}catch(error){if(error.code!=='ESRCH')return {checked:true,recovered,reason:'process_death_unverified'}}
      const outbox=new NativeOutbox({store:this.store,now:this.now}),matches=metadata=>metadata?.lease_owner_pid===owner.pid&&metadata.lease_owner_holder_id===owner.holder_id
      for(const task of this._list(['leased'])){
        if(task.metadata.execution!=='publication'||!matches(task.metadata)||task.metadata.dispatch_started!==false||task.metadata.model_started!==false||task.metadata.reservation_id||task.metadata.estimated_tokens!==0)continue
        let linked;try{linked=this._publication(task)}catch{continue}
        if(!['queued','leased'].includes(linked.status)||linked.metadata.network_started!==false||!linked.approval_token||linked.body_digest!==hash(Buffer.from(linked.body,'utf8'))||linked.request_digest!==hash(encode({platform:linked.platform,kind:linked.kind,target:linked.target,body:linked.body})))continue
        if(linked.status==='leased'&&(!matches(linked.metadata)||!linked.metadata.lease_token))continue
        const reason='原渠道进程已退出且未开始网络发送，保留原稿与原授权恢复排队',at=this._now(),not_before=Math.max(at,task.not_before??0,linked.not_before??0)
        if(linked.status==='leased')outbox.finish(linked.id,{lease_token:linked.metadata.lease_token,outcome:'not_started',detail:reason})
        const metadata={...task.metadata,lease_token:'',lease_until:0,completed_at:null,not_started:true,last_error:reason}
        const changed=this.store.db.prepare("UPDATE actions SET status='queued',not_before=?,updated_at=?,metadata_json=? WHERE id=? AND status='leased' AND request_digest=? AND json_extract(metadata_json,'$.lease_owner_pid')=? AND json_extract(metadata_json,'$.lease_owner_holder_id')=? AND json_extract(metadata_json,'$.dispatch_started')=0 AND json_extract(metadata_json,'$.model_started')=0").run(not_before,at,encode(metadata),task.id,task.request_digest,owner.pid,owner.holder_id)
        if(changed.changes!==1)throw new Error('恢复期间发表租约发生变化，未改写原记录')
        this._event({...task,status:'queued',metadata},'dead_publication_owner_released',{owner_pid:owner.pid,owner_holder_id:owner.holder_id,action_id:linked.id,network_replayed:false})
        recovered.push({carrier_id:task.id,action_id:linked.id})
      }
      const recovered_models=this._recoverExpired(owner)
      return {checked:true,recovered,recovered_models,owner_pid:owner.pid,network_replayed:false,model_calls:0}
    })
  }
  _recoverExpired(deadOwner){
    const now=this._now(),active=this._list(ACTIVE)
    const batches=new Set(),reservations=new Map()
    const reserved=id=>{
      if(!reservations.has(id)){
        const row=this.store.db.prepare("SELECT status,target_json,metadata_json FROM actions WHERE id=? AND kind='model.reservation'").get(id)
        reservations.set(id,row?{status:row.status,target:JSON.parse(row.target_json),metadata:JSON.parse(row.metadata_json)}:null)
      }
      return reservations.get(id)
    }
    const ownedUnstarted=task=>task.status==='leased'&&task.metadata.execution==='model'&&
      task.metadata.lease_owner_pid===deadOwner.pid&&task.metadata.lease_owner_holder_id===deadOwner.holder_id&&
      task.metadata.model_started===false&&task.metadata.dispatch_started===false&&!!task.metadata.lease_token
    let recovered=0
    for(const task of active){
      const timedOut=(task.metadata.lease_until??0)<=now
      let deadModel=false
      if(deadOwner&&ownedUnstarted(task)&&task.metadata.reservation_id&&task.metadata.batch_id){
        const ledger=reserved(task.metadata.reservation_id)
        deadModel=ledger?.status==='reserved'&&ledger.target.caller_id===task.metadata.batch_id&&
          ledger.metadata.platform===task.platform&&ledger.metadata.kind===task.kind&&
          ledger.metadata.reservation_open===true&&ledger.metadata.started===false&&ledger.metadata.actual_known===false&&
          active.every(other=>other.metadata.reservation_id!==task.metadata.reservation_id||
            ownedUnstarted(other)&&other.metadata.batch_id===task.metadata.batch_id)
      }
      if(deadOwner?!deadModel:!timedOut)continue
      recovered++
      const metadata={...task.metadata};let started=metadata.dispatch_started===true||metadata.model_started===true
      if(metadata.execution==='publication'){
        try{const linked=this._publication(task);if(linked.status==='confirmed'||isCompletedShareIntent(this.store,linked)){this._finishInvalid(task,'原稿已确认，无需重复发表','completed');continue}if(['leased','submitting','unknown'].includes(linked.status))started=true}catch{started=true}
      }
      if(metadata.reservation_id){
        const reservation=reserved(metadata.reservation_id)?.metadata
        started=started||reservation?.started===true||reservation?.actual_known===true
        if(reservation?.reservation_open&&!batches.has(metadata.reservation_id))this.budget.finish(metadata.reservation_id,{outcome:started?'unknown':'not_started'})
        batches.add(metadata.reservation_id)
      }
      metadata.lease_token='';metadata.lease_until=0;metadata.last_error=deadModel?'原渠道进程已退出，模型尚未调用，任务恢复排队':started?'租约过期，已开始的结果未知，不重放':'租约过期但未开始，释放预留后等待统一执行';metadata.not_started=!started
      const status=started?'unknown':'queued'
      const notBefore=deadModel?Math.max(now,task.not_before):now
      this.store.db.prepare('UPDATE actions SET status=?,metadata_json=?,updated_at=?,not_before=? WHERE id=?').run(status,encode(metadata),now,notBefore,task.id)
      this._event({...task,status,metadata},deadModel?'dead_model_owner_released':'lease_expired')
    }
    return recovered
  }
  _claim({idle=true,platform,execution}={}){
    return this.store.transaction(()=>{
      this._recoverExpired();const p=this._policy(),state=this._state()
      if(!state.revision)this._save(state)
      if(p.enabled!==true)return {reason:'disabled'}
      if(idle)this._idle(state,p)
      const active=this._list(ACTIVE),models=active.filter(task=>task.metadata.execution==='model')
      const limits=this.dispatchLimits(p.batching)
      const candidates=this._list(['queued'],platform).filter(task=>execution===undefined||task.metadata.execution===execution),queued=[]
      const tiebaConfig=nativePlatformDocument(this.store,'tieba')?.value.tieba
      const ignoredPeers=new Set((tiebaConfig?.reply_pauses??[]).filter(row=>row.until===tiebaLocalIgnoreUntil).map(row=>row.actor_uid))
      const gateOptions={model_gate_cache:new Map()},waiting=[]
      for(const task of candidates){
        // A previously leased task can return to the queue after the owner change.
        if(task.platform==='tieba'&&task.kind==='activity.incoming'&&task.metadata.execution==='model'&&ignoredPeers.has(tiebaPeer(task.target)))
          this._finishInvalid(task,ignoredPeerReason,'cancelled')
        else if(!isCoreMaintenance(task)&&!this.channel_available(task.platform))queued.push(task)
        // Include old queued tasks. A failed startup must not keep minting blank
        // SDK sessions or permanently prevent newer people summaries from running.
        else if(isCoreMaintenance(task)&&task.target.maintenance_kind==='people'&&task.metadata.not_started===true&&
          !task.metadata.model_started&&!task.metadata.dispatch_started&&task.metadata.attempts>=PEOPLE_START_LIMIT)
          this._finishInvalid(task,'熟人整理多次未能启动，已结束本次任务，可从熟人详情重新总结','cancelled')
        else if(this._barReplyIgnored(task))this._finishInvalid(task,'主人已永久忽略此吧来信，已跳过回复','cancelled')
        else if(this._threadReplySkipped(task))this._finishInvalid(task,'主人暂停此帖，截止前来信跳过且不补回','cancelled')
        else if(awaitingOriginReminder(task)&&this.model_gate?.(task,gateOptions.model_gate_cache)?.reason==='origin_reminder_inactive')
          this._finishInvalid(task,'原任务延期的账号、权限、版本或有效时间已变化','cancelled')
        else queued.push(task)
      }
      const {available:chapterOrder,priority:chapterPriority}=this._tiebaChapterOrder(queued)
      const ready=queued.filter(task=>{
        const chapter=chapterOrder.get(task.id),chapterGate=chapter?.reason
        if(chapterGate&&chapterGate!=='ready'){waiting.push({reason:chapterGate,next_eligible_at:null});return false}
        if(chapterPriority&&task.platform==='tieba'&&task.metadata.execution==='publication'&&!chapter?.limited){waiting.push({reason:'chapter_priority',next_eligible_at:null});return false}
        const gate=this._gate(task,state,p,gateOptions)
        if(gate.cancel===true){this._finishInvalid(task,gate.detail,'cancelled');return false}
        if(gate.reason==='ready')return true
        waiting.push(gate)
        return false
      })
      const dueExploration=new Set()
      for(const task of ready.filter(task=>task.kind==='activity.explore'&&task.metadata.trigger==='autonomous')){
        const previous=this.store.db.prepare("SELECT kind,metadata_json,platform FROM actions WHERE platform=? AND json_extract(metadata_json,'$.record_type')='activity_task' AND json_extract(metadata_json,'$.execution')='model' AND json_extract(metadata_json,'$.model_started')=1 AND json_extract(metadata_json,'$.completed_at')>=? ORDER BY json_extract(metadata_json,'$.completed_at') DESC,rowid DESC LIMIT 1").get(task.platform,task.created_at)
        if(previous&&monitoredIncoming({...previous,metadata:JSON.parse(previous.metadata_json)}))dueExploration.add(task.id)
      }
      // Once an inbox batch finishes, let an already-due exploration take its
      // turn. Continuous new replies cannot starve that platform indefinitely.
      const account_uid=tiebaPublicEventAccount(this.store)
      const publishing=ready.some(task=>task.platform==='tieba'&&task.metadata.execution==='publication')
        ?active.filter(task=>task.platform==='tieba'&&task.metadata.execution==='publication'):[]
      const {priority:priorityReplies,mentions}=this._tiebaReplyOrder([...ready,...publishing],account_uid)
      // Preserve the exploration turn when only ordinary comments are waiting.
      const mentionDue=ready.some(task=>task.metadata.execution==='model'&&mentions.has(task.id))
      // Several publication slots can preflight at once. An ordinary reply
      // must not win the shared cooldown while an @ reply is being checked.
      const sendingMentionRank=publishing.reduce((rank,task)=>mentions.has(task.id)?Math.max(rank,priorityReplies.get(task.id)??0):rank,-1)
      const sendingPriority=publishing.some(task=>task.metadata.tieba_post_priority)
      const directedReplies=new Set(ready.filter(directedTiebaIncoming).map(task=>task.id))
      const scheduledReplies=new Set()
      if(queued.some(task=>task.platform==='tieba'&&task.metadata.execution==='publication')){
        const rows=this.store.db.prepare("SELECT carrier.id FROM actions carrier JOIN actions linked ON linked.id=json_extract(carrier.target_json,'$.action_id') WHERE carrier.platform='tieba' AND carrier.kind='activity.incoming' AND carrier.status='queued' AND json_extract(carrier.metadata_json,'$.execution')='publication' AND linked.platform='tieba' AND linked.kind='tieba.reply' AND linked.status='queued' AND json_extract(linked.metadata_json,'$.scheduled_reply.expires_at')>?").all(this._now())
        for(const row of rows)scheduledReplies.add(row.id)
      }
      ready.sort((a,b)=>Number(b.metadata.execution==='publication')-Number(a.metadata.execution==='publication')||
        Number(scheduledReplies.has(b.id))-Number(scheduledReplies.has(a.id))||
        (b.metadata.tieba_post_priority??0)-(a.metadata.tieba_post_priority??0)||
        Number(b.metadata.trigger==='manual')-Number(a.metadata.trigger==='manual')||
        (!mentionDue&&Number(dueExploration.has(b.id))-Number(dueExploration.has(a.id)))||
        (priorityReplies.get(b.id)??0)-(priorityReplies.get(a.id)??0)||Number(mentions.has(b.id))-Number(mentions.has(a.id))||
        Number(directedReplies.has(b.id))-Number(directedReplies.has(a.id))||Number(b.metadata.human)-Number(a.metadata.human)||a.created_at-b.created_at||a.id.localeCompare(b.id))
      const avatarScope={thread_id:tiebaConfig?.avatar_campaign_thread_id,account_uid,now:this._now()}
      const publicEvidence=this.store.db.prepare(`SELECT actor_uid,conversation_id,source_message_id,text,source_at FROM evidence
        WHERE id=? AND platform='tieba' AND direction='in' AND kind='message' AND source_type='user' AND visibility='public'
        AND status IN ('confirmed','pending','uncertain')`)
      const avatarCandidates=tiebaConfig?.permissions?.images===true&&tiebaConfig.permissions.reply===true&&tiebaConfig.permissions.sub_reply===true
        ?ready.filter(task=>!awaitingOriginReminder(task)&&isNativeTiebaAvatarBatchCandidate(task,avatarScope,id=>publicEvidence.get(id))):[]
      const avatarIds=new Set(avatarCandidates.map(task=>task.id))
      let denied=null
      for(const first of ready){
        const publication=first.metadata.execution==='publication'
        const full=publication?active.filter(task=>task.platform===first.platform&&task.metadata.execution==='publication').length>=limits.publication:
          new Set(models.map(task=>task.metadata.batch_id||task.id)).size>=(p.batching?.max_concurrent??1)||new Set(models.filter(task=>task.platform===first.platform).map(task=>task.metadata.batch_id||task.id)).size>=limits.model
        if(full){denied={reason:'busy'};continue}
        if(publication&&!this.publication_runner||!publication&&!this.runner){denied={reason:'runner_unavailable'};continue}
        if(publication){
          let linked
          try{linked=this._publication(first)}catch(error){this._finishInvalid(first,error.message);continue}
          if(linked.status==='confirmed'||isCompletedShareIntent(this.store,linked)){this._finishInvalid(first,'原稿已确认，无需重复发表','completed');continue}
          if(linked.status==='unknown'||['leased','submitting'].includes(linked.status)){this._finishInvalid(first,'原稿结果未知或由其他执行者处理，不重放','unknown');continue}
          const ignoredPeer=linked.platform==='tieba'&&ignoredPeers.has(tiebaPeer(linked.target))
          if(ignoredPeer||linked.kind==='tieba.reply'&&tiebaBarRepliesIgnored(tiebaConfig,linked.target.bar)){
            const reason=ignoredPeer?ignoredPeerReason:'主人已永久忽略此吧来信，已跳过回复'
            if(['draft','queued'].includes(linked.status))new NativeOutbox({store:this.store,now:this.now}).cancel(linked.id,{expected_digest:linked.request_digest,reason})
            this._finishInvalid(first,reason,'cancelled');continue
          }
          if(linked.status!=='queued'||!linked.approval_token){this._finishInvalid(first,'原稿需要明确授权','draft');continue}
          // Both ordinary topics and replies use the same Tieba cooldown.
          // Let a live scheduled slot use it first, including while it waits.
          if(scheduledReplies.size&&first.platform==='tieba'&&['tieba.reply','tieba.post'].includes(linked.kind)&&!scheduledReplies.has(first.id))continue
          // While the owner's choice is in preflight, a faster parallel worker
          // must not take its publication slot. Already leased work is untouched.
          if(sendingPriority&&['tieba.reply','tieba.post'].includes(linked.kind)&&!scheduledReplies.has(first.id))continue
          if(sendingMentionRank>=0&&first.platform==='tieba'&&['tieba.reply','tieba.post'].includes(linked.kind)&&
            !scheduledReplies.has(first.id)&&!first.metadata.tieba_post_priority&&!mentions.has(first.id)&&
            (priorityReplies.get(first.id)??0)<=sendingMentionRank)continue
        }
        const domain=this._batchDomain(first)
        const modelSelection=encode(first.metadata.model_selection??null)
        const avatarBatch=avatarIds.has(first.id)
        let group
        if(avatarBatch){
          const floors=new Set([first.target.post_id])
          group=[first]
          const limit=Math.min(TIEBA_AVATAR_BATCH_SIZE,p.batching?.max_batch??5)
          for(const task of avatarCandidates){
            if(group.length>=limit)break
            if(floors.has(task.target.post_id)||encode(task.metadata.model_selection??null)!==modelSelection)continue
            floors.add(task.target.post_id)
            group.push(task)
          }
        }else group=publication||awaitingOriginReminder(first)||first.metadata.avatar_followup_of?[first]:ready.filter(task=>!avatarIds.has(task.id)&&!awaitingOriginReminder(task)&&!task.metadata.avatar_followup_of&&task.metadata.execution==='model'&&task.platform===first.platform&&task.kind===first.kind&&task.metadata.trigger===first.metadata.trigger&&task.metadata.human===first.metadata.human&&task.metadata.heavy===first.metadata.heavy
          &&first.kind==='activity.incoming'&&encode(task.metadata.model_selection??null)===modelSelection&&this._batchDomain(task)===domain).slice(0,p.batching?.max_batch??5)
        if(!group.length)group.push(first)
        const tasks=[];let estimated_tokens=0
        for(const task of group){if(tasks.length&&first.platform==='tieba'&&first.kind==='activity.incoming'&&stringifyJson(nativeTaskClues([...tasks,task])).length>INCOMING_BATCH_CLUE_CHARS)break;tasks.push(task);estimated_tokens+=publication?0:task.metadata.estimated_tokens}
        const batch_id='activity-batch:'+randomUUID(),lease_token=randomUUID(),now=this._now(),lease_until=now+(p.batching?.lease_ms??900000)
        let reservation=null
        if(!publication){
          reservation=this.budget.reserve({id:batch_id,platform:first.platform,kind:first.kind,estimated_tokens,human:first.metadata.human,heavy:first.metadata.heavy,manual:first.metadata.trigger==='manual',trigger:first.metadata.trigger,token_exempt:this.token_budget_exempt?.(first)===true})
          if(!reservation.allowed){denied=reservation;continue}
        }
        for(const task of tasks){
          const metadata={...task.metadata,attempts:(task.metadata.attempts??0)+1,lease_token,lease_until,batch_id,reservation_id:reservation?.reservation_id??'',model_started:false,dispatch_started:false,not_started:false,completed_at:null,actual_tokens:0,usage_known:false,last_error:'',...nativeProcessLeaseOwner(this.store)}
          delete metadata.reply_tone_until
          this.store.db.prepare("UPDATE actions SET status='leased',metadata_json=?,updated_at=? WHERE id=? AND status='queued'").run(encode(metadata),now,task.id)
          task.metadata=metadata;task.status='leased';this._event(task,'leased')
        }
        if(!publication&&!monitoredIncoming(first)&&this.background_model?.({kind:first.kind,platform:first.platform,tasks})!==true){
          state.value.idle.last_activity_at=now
          if(first.platform==='tieba'&&first.kind!=='activity.maintenance')state.value.idle.tieba_last_activity_at=now
          this._save(state)
        }
        return {batch:{id:batch_id,batch_id,platform:first.platform,kind:first.kind,execution:first.metadata.execution,trigger:first.metadata.trigger,
          estimated_tokens,reservation_id:reservation?.reservation_id??'',lease_until,tasks:tasks.map(task=>this._get(task.id)),
          ...(avatarBatch&&tasks.length>1?{avatar_batch:true}:{}),
          model:{max_steps:p.budget?.max_steps??8}},lease_token}
      }
      if(denied)return {reason:denied.reason,next_eligible_at:denied.not_before??(denied.reason==='budget'?shanghaiTime(this._now()).midnight+86400000:null)}
      return {reason:waiting[0]?.reason??'empty',next_eligible_at:waiting.map(row=>row.next_eligible_at).filter(Number.isSafeInteger).sort((a,b)=>a-b)[0]??null}
    })
  }
  _batchDomain(task){
    const target=typeof task.target.conversation_id==='string'?task.target.conversation_id:''
    if(task.platform==='qq')return target?'qq-conversation:'+target:'isolated:'+task.id
    const evidence=task.source_evidence_id?this.store.db.prepare('SELECT platform,conversation_id,visibility,actor_uid FROM evidence WHERE id=?').get(task.source_evidence_id):null
    if(evidence&&evidence.platform===task.platform){
      if(evidence.visibility==='public'){
        if(task.platform==='tieba'&&task.kind==='activity.incoming'){let bar=String(task.target.bar??'').trim();if(/%[0-9a-f]{2}/i.test(bar))try{bar=decodeURIComponent(bar)}catch{return 'isolated:'+task.id}const actor=String(task.target.actor_uid??'');return bar&&target&&target===evidence.conversation_id&&actor===evidence.actor_uid&&/^[1-9]\d*$/.test(actor)?'public:tieba:'+JSON.stringify([bar,target,actor]):'isolated:'+task.id}
        return 'public:'+task.platform
      }
      if(evidence.conversation_id&&(!target||target===evidence.conversation_id))return 'private:'+task.platform+':'+evidence.visibility+':'+evidence.conversation_id
      return 'isolated:'+task.id
    }
    return target?'unproven:'+task.platform+':'+target:'isolated:'+task.id
  }
  _finishInvalid(task,reason,status='unknown'){
    const metadata={...task.metadata,last_error:reason,completed_at:this._now(),lease_token:'',lease_until:0}
    this.store.db.prepare('UPDATE actions SET status=?,updated_at=?,metadata_json=? WHERE id=?').run(status,this._now(),encode(metadata),task.id)
    this._event({...task,status,metadata},'not_dispatched')
  }
  _batchRows(batch,lease_token,{active=true}={}){
    const rows=batch.tasks.map(task=>this._get(task.id,true))
    if(rows.some(task=>!task||task.metadata.batch_id!==batch.id||task.metadata.reservation_id!==batch.reservation_id||active&&(!ACTIVE.includes(task.status)||task.metadata.lease_token!==lease_token||task.metadata.lease_until<=this._now())))throw new Error('活动租约已结束或不属于当前执行者')
    return rows
  }
  _markStarted(batch,lease_token){
    return this.store.transaction(()=>{
      const tasks=this._batchRows(batch,lease_token),p=this._policy(),state=this._state()
      if(tasks.every(task=>task.metadata.dispatch_started))return {started:true,duplicate:true}
      const gate=this._gate(tasks[0],state,p,{include_batch:false})
      if(gate.reason!=='ready')throw new Error('模型或发表尚未实际开始，当前活动门禁为'+gate.reason)
      if(batch.execution==='model')this.budget.markStarted(batch.reservation_id)
      for(const task of tasks){const metadata={...task.metadata,dispatch_started:true,model_started:batch.execution==='model',
        ...(awaitingOriginReminder(task)?{origin_reminder_started:true}:{})};this.store.db.prepare("UPDATE actions SET status='running',updated_at=?,metadata_json=? WHERE id=?").run(this._now(),encode(metadata),task.id);this._event({...task,status:'running',metadata},'started')}
      return {started:true,duplicate:false}
    })
  }
  _recordUsage(batch,total_tokens){
    integer(total_tokens,'total_tokens')
    return this.store.transaction(()=>{
      const rows=this._batchRows(batch,null,{active:false})
      if(batch.execution!=='model'){if(total_tokens!==0)throw new Error('准备发表不允许记录模型token');return {actual_tokens:0,updated:false}}
      if(rows.some(task=>!task.metadata.model_started))throw new Error('模型未实际开始，不能记录用量')
      const result=this.budget.recordUsage(batch.reservation_id,{total_tokens})
      for(const task of rows){const metadata={...task.metadata,actual_tokens:Math.max(task.metadata.actual_tokens??0,total_tokens),usage_known:true};this.store.db.prepare('UPDATE actions SET metadata_json=?,updated_at=? WHERE id=?').run(encode(metadata),this._now(),task.id)}
      return result
    })
  }
  _finish(batch,lease_token,result={}){
    return this.store.transaction(()=>{
      const tasks=this._batchRows(batch,lease_token),started=tasks.some(task=>task.metadata.dispatch_started),model_started=tasks.some(task=>task.metadata.model_started)
      const unresolvedIds=result.unresolved_task_ids??[]
      if(!Array.isArray(unresolvedIds)||unresolvedIds.length&&(result.status!=='completed'||!model_started||batch.execution!=='model'||!['tieba','bilibili'].includes(batch.platform)||batch.kind!=='activity.incoming'||
        unresolvedIds.some(id=>!tasks.some(task=>task.id===id&&task.metadata.workflow_admission?.channel===batch.platform))))throw new Error('原来信结案信息与本轮接管任务不一致')
      const unresolved=new Set(unresolvedIds),unresolvedReason='原来信没有已核验的待发稿或结案决定，保留原任务，不自动重放'
      let status,reason=text(result.reason??'','runner reason',2000),retry_at=result.not_before===undefined?this._now()+(result.status==='not_started'?Math.max(1000,this._policy().batching?.batch_ms??30000):0):time(result.not_before,'not_before')
      if(result.total_tokens!==undefined&&(model_started||batch.execution==='publication'))this._recordUsage(batch,result.total_tokens)
      else if(result.total_tokens!==undefined&&result.total_tokens!==0)throw new Error('runner未标记模型开始却返回正用量，需按原预留核对')
      if(batch.execution==='publication'){
        const linked=this._publication(tasks[0])
        status=linked.status==='confirmed'||isCompletedShareIntent(this.store,linked)?'completed':linked.status==='unknown'?'unknown':result.status==='blocked'?'blocked':!started&&result.status==='not_started'?(result.retry===false?'cancelled':'queued'):'unknown'
        if(status==='completed')reason='原稿已由实际服务器回执确认'
      }else{
        status=!model_started&&result.status==='not_started'?(result.retry===false?'cancelled':'queued'):!model_started?'unknown':result.status==='completed'?'completed':result.status==='blocked'?'blocked':'unknown'
        this.budget.finish(batch.reservation_id,{outcome:!model_started?'not_started':status==='completed'?'completed':'unknown'})
      }
      // Settle the consumed reservation above. A later run always leases a new
      // batch and checks the current account, workflow, ignore and quota gates.
      const limit=result.rate_limit
      if(status==='unknown'&&model_started&&batch.platform==='tieba'&&['workbuddy-cn','doubao-work'].includes(limit?.provider)&&
        typeof limit.model==='string'&&this.dsh_model&&Number.isSafeInteger(limit.until)&&limit.until>this._now()&&
        tasks.every(task=>this._canRetryTieba(task))){
        this.store.db.prepare(`INSERT INTO cache_entries(key,kind,schema_id,schema_version,value_json,created_at,expires_at)
          VALUES(?,'model_limit','companion.model_limit',1,'{}',?,?)
          ON CONFLICT(key) DO UPDATE SET expires_at=max(expires_at,excluded.expires_at)`).run(rateKey(limit),this._now(),limit.until)
        for(const task of tasks)this._queueLimited(task,reason)
        return {status:'queued',reason,task_ids:tasks.map(task=>task.id)}
      }
      if(!started&&status==='unknown'&&!reason)reason='runner未确认实际开始或完成，保留未知状态，不自动重放'
      // A bad coordinate or rejected single action must not freeze the whole
      // platform. The common gate reads the provider's actual risk state.
      for(const original of tasks){
        const task=this._get(original.id,true),incomplete=unresolved.has(task.id),taskStatus=incomplete?'unknown':status
        const metadata={...task.metadata,last_error:incomplete?unresolvedReason:reason,lease_token:'',lease_until:0,not_started:!started,
          ...(incomplete?{workflow_outcome:'incoming_unresolved'}:{}),...(result.required_cost_nano?{required_cost_nano:result.required_cost_nano}:{}),completed_at:taskStatus==='queued'?null:this._now()}
        this.store.db.prepare('UPDATE actions SET status=?,updated_at=?,not_before=?,metadata_json=? WHERE id=?').run(taskStatus,this._now(),retry_at,encode(metadata),task.id)
        this._event({...task,status:taskStatus,metadata},'finished')
      }
      if(unresolved.size)return {status:'unknown',reason:unresolvedReason,task_ids:tasks.map(task=>task.id)}
      return {status,reason,task_ids:tasks.map(task=>task.id)}
    })
  }
  _failClosed(batch,lease_token,result){
    return this.store.transaction(()=>{
      const tasks=this._batchRows(batch,lease_token),model_started=tasks.some(task=>task.metadata.model_started)
      const known_usage=batch.execution==='model'&&Number.isSafeInteger(result.total_tokens)&&result.total_tokens>0
      if(batch.execution==='model'){
        // Exact provider usage is still accounted for when a host runner broke
        // the start/result protocol. It never authorizes a retry or a send.
        if(known_usage)this.budget.recordUsage(batch.reservation_id,{total_tokens:result.total_tokens})
        this.budget.finish(batch.reservation_id,{outcome:model_started||known_usage?'unknown':'not_started'})
      }
      for(const task of tasks){const metadata={...task.metadata,lease_token:'',lease_until:0,completed_at:this._now(),last_error:'runner回执未通过校验；保留未知结果，不自动重放',not_started:!model_started&&!known_usage,
        ...(known_usage?{actual_tokens:Math.max(task.metadata.actual_tokens??0,result.total_tokens),usage_known:true}:{})};this.store.db.prepare("UPDATE actions SET status='unknown',updated_at=?,metadata_json=? WHERE id=?").run(this._now(),encode(metadata),task.id);this._event({...task,status:'unknown',metadata},'invalid_result')}
      return {status:'unknown',reason:'runner回执未通过校验；原预算已按已知用量或是否开始结算，不重放',task_ids:tasks.map(task=>task.id)}
    })
  }
  async tick(options={}){
    fields(options,['idle','platform','execution']);if(options.idle!==undefined&&typeof options.idle!=='boolean')throw new Error('idle必须为布尔值');if(options.platform!==undefined)choice(options.platform,PLATFORMS,'平台');if(options.execution!==undefined)choice(options.execution,['model','publication'],'执行阶段');this.store._write()
    if(!this.store.readOnly)restoreExpiredBudgetOverrides({store:this.store,now:this.now})
    const claim=this._claim(options)
    if(!claim.batch)return {dispatched:false,...claim}
    const {batch,lease_token}=claim,controller=new AbortController(),timeout_ms=this._policy().batching?.task_timeout_ms??600000
    const deadline_at=Math.min(batch.lease_until,this._now()+timeout_ms),remaining_ms=Math.max(0,deadline_at-this._now())
    let timer,result
    const controls={signal:controller.signal,deadline_at,assert_active:()=>{if(controller.signal.aborted)throw controller.signal.reason;return this._batchRows(batch,lease_token)},mark_started:()=>this._markStarted(batch,lease_token),record_usage:usage=>{fields(usage,['total_tokens']);return this._recordUsage(batch,usage.total_tokens)}}
    const runner=batch.execution==='publication'?this.publication_runner:this.runner
    const packet=batch.execution==='publication'?{...batch,publication:this._publication(this._get(batch.tasks[0].id,true))}:batch
    try{
      const running=Promise.resolve().then(()=>{controls.assert_active();return runner(packet,controls)});running.catch(()=>{})
      result=await Promise.race([running,new Promise(resolve=>{timer=setTimeout(()=>{controller.abort(new Error('活动执行超时，未继续执行'));resolve({status:'unknown',reason:'活动执行超时，结果未知，不自动重放'})},remaining_ms)})])
      if(!isPlainObject(result))result={status:'unknown',reason:'runner未返回明确执行状态'}
    }catch(error){
      const started=this._get(batch.tasks[0].id,true)?.metadata.dispatch_started===true
      result={status:started?'unknown':'not_started',reason:text(String(error?.message??'执行异常').slice(0,2000),'runner error',2000)}
    }finally{clearTimeout(timer)}
    try{return {dispatched:true,batch_id:batch.id,platform:batch.platform,execution:batch.execution,...this._finish(batch,lease_token,result)}}catch(error){
      // Another process may have expired this lease. Late real usage can still
      // settle its original reservation, but it cannot restart or resend it.
      if(result.total_tokens!==undefined){try{this._recordUsage(batch,result.total_tokens)}catch{}}
      try{return {dispatched:true,batch_id:batch.id,platform:batch.platform,execution:batch.execution,...this._failClosed(batch,lease_token,result)}}catch{}
      return {dispatched:true,batch_id:batch.id,platform:batch.platform,status:'unknown',reason:'活动租约已结束，保留原状态，不自动重放'}
    }
  }
  status({recent_limit}={}){
    if(recent_limit===undefined)return this._status()
    integer(recent_limit,'近期活动数量',1,1000)
    return this.store.readSnapshot(()=>this._status(recent_limit))
  }
  overview(){
    return this.store.readSnapshot(()=>{
      const active=this.store.db.prepare(`SELECT id,platform,json_extract(metadata_json,'$.execution') execution,
        json_extract(metadata_json,'$.batch_id') batch_id FROM actions WHERE ${PREFIX} AND status IN ('leased','running')`).all()
      const {known_tokens,autonomous_wakes}=this.budget.status()
      return {budget:{known_tokens,autonomous_wakes},concurrency:this._concurrency(this._policy(),active)}
    })
  }
  _concurrency(policy,active){
    const limits=this.dispatchLimits(policy.batching)
    return {model_limit:policy.batching?.max_concurrent??1,model_limit_per_platform:limits.model,publication_limit_per_platform:limits.publication,
      platforms:Object.fromEntries(PLATFORMS.map(platform=>[platform,{models:new Set(active.filter(task=>task.platform===platform&&task.execution==='model').map(task=>task.batch_id||task.id)).size,publications:active.filter(task=>task.platform===platform&&task.execution==='publication').length}]))}
  }
  _status(recent_limit){
    const now=this._now(),p=this._policy(),state=this._state(),budget=this.budget.status()
    const recent=recent_limit===undefined?null:this.store.db.prepare(SELECT+' WHERE '+PREFIX+' ORDER BY updated_at DESC,created_at,id LIMIT ?').all(recent_limit).map(row=>project(row,{internal:true}))
    const tasks=this._list(recent?LIVE_STATUS:undefined)
    const gateOptions={model_gate_cache:new Map()}
    const {available:chapterOrder,priority:chapterPriority}=this._tiebaChapterOrder(tasks)
    const describe=task=>{
      let gate
      if(task.status==='queued'){
        const chapter=chapterOrder.get(task.id),chapterGate=chapter?.reason
        if(chapterGate&&chapterGate!=='ready')gate={reason:chapterGate,next_eligible_at:null}
        else if(chapterPriority&&task.platform==='tieba'&&task.metadata.execution==='publication'&&!chapter?.limited)gate={reason:'chapter_priority',next_eligible_at:null}
        else gate=this._gate(task,state,p,gateOptions)
      }
      else if(task.status==='blocked')gate={reason:'platform_blocked',next_eligible_at:this._block(state,task.platform)?.until??null}
      else if(task.status==='draft')gate={reason:'approval_required',next_eligible_at:null}
      else gate={reason:task.status,next_eligible_at:null}
      if(gate.reason==='ready'&&task.metadata.execution==='model'){
        const wakeLimit=task.metadata.trigger==='autonomous'&&budget.autonomous_wakes>=budget.daily_wake_limit
        if(wakeLimit)gate={reason:'budget',next_eligible_at:shanghaiTime(now).midnight+86400000}
      }
      const display_status=['platform_blocked','qq_group_denied'].includes(gate.reason)?'blocked':ACTIVE.includes(task.status)?'running':task.status
      const reason=gate.reason==='qq_group_denied'?gate.detail:task.metadata.last_error||gate.reason
      return {id:task.id,platform:task.platform,kind:task.kind,status:task.status,display_status,execution:task.metadata.execution,trigger:task.metadata.trigger,created_at:task.created_at,updated_at:task.updated_at,not_before:task.not_before,batch_id:task.metadata.batch_id??'',...(task.target.round_limits?{round_limits:{...task.target.round_limits}}:{}),reason,next_eligible_at:gate.next_eligible_at}
    }
    const events=tasks.map(describe)
    const counters={queued:0,running:0,blocked:0,draft:0,unknown:0,completed:0}
    for(const task of events)if(Object.hasOwn(counters,task.display_status))counters[task.display_status]++
    let displayed=events,total_tasks
    const eligible=events.map(row=>row.next_eligible_at)
    if(recent){
      // Off-page blocked tasks share their platform's retry time. Count them
      // from the status index instead of loading every old message and context.
      const totals=this.store.db.prepare('SELECT status,platform,COUNT(*) n FROM actions WHERE '+PREFIX+' GROUP BY status,platform').all()
      total_tasks=totals.reduce((total,row)=>total+row.n,0)
      for(const {status,platform,n} of totals){
        if(!LIVE_STATUS.includes(status)&&Object.hasOwn(counters,status))counters[status]+=n
        if(status==='blocked')eligible.push(this._block(state,platform)?.until)
      }
      const live=new Map(events.map(event=>[event.id,event]))
      displayed=recent.map(task=>live.get(task.id)??describe(task))
    }
    const concurrency=this._concurrency(p,events.filter(task=>ACTIVE.includes(task.status)))
    return {enabled:p.enabled===true,now,phase:valleyDecision(now,p),budget,...(this.money?{money_budget:this.money.status()}:{}),concurrency,counters,blocks:state.value.blocks.filter(row=>row.until===null||row.until===undefined||row.until>now),idle:state.value.idle,
      next_eligible_at:eligible.filter(Number.isSafeInteger).sort((a,b)=>a-b)[0]??null,tasks:displayed,...(recent?{total_tasks}:{})}
  }
}
