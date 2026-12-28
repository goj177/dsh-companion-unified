import {createHash} from 'node:crypto'
import {NativeStore} from './store.mjs'
import {NATIVE_OUTBOX_STATUS_SQL} from './outbox.mjs'
import {canonicalBar} from './tieba-atmosphere.mjs'

const hash=value=>createHash('sha256').update(value).digest('hex')
const comment=action=>action.kind==='tieba.reply'||action.platform==='bilibili'&&(['bilibili.comment','bilibili.reply'].includes(action.kind)&&!['dm','live'].includes(action.target.channel)&&action.target.via!=='dm'||action.kind==='bilibili.share'&&action.target.via==='comment')

function selectedTiebaBars(config,key){
  const names=values=>(Array.isArray(values)?values:[]).flatMap(value=>{try{return [canonicalBar(value)]}catch{return []}})
  const selected=new Set(names(config[key]))
  return [...new Set(names(config.bars))].filter(bar=>selected.has(bar))
}
export const proactiveTiebaPostBars=config=>config?.permissions?.new_thread===true?selectedTiebaBars(config,'proactive_post_bars'):[]
export const tiebaReplyEachReadBars=config=>config?.permissions?.reply===true?selectedTiebaBars(config,'reply_each_read_bars'):[]

/** Per-browse-round limits. Incoming notifications and individual replies do not
 * become browse rounds; settings, manual rounds and autonomous rounds share it. */
export class NativeRoundPolicy{
  constructor({store,platform,now=Date.now,settings}={}){if(!(store instanceof NativeStore)||!['tieba','bilibili'].includes(platform)||typeof now!=='function')throw new Error('浏览轮次需要原生存储与平台');this.store=store;this.platform=platform;this.now=now;this.settings=settings??(()=>{const id=store.getDocument('settings')?.value.platform_document_ids?.[platform]??platform;return store.getDocument(id)?.value[platform]??{}})}
  _scope(scope){if(typeof scope!=='string'||scope.length>512||/[\0\r\n]/.test(scope))throw new Error('浏览轮次标识无效');return scope}
  _key(scope){return 'browse-round:'+this.platform+':'+hash(this._scope(scope))}
  active(scope=''){return !!scope&&!!this.store.db.prepare('SELECT id FROM journal_events WHERE event_key=?').get(this._key(scope))}
  bar(scope=''){const row=scope?this.store.db.prepare('SELECT metadata_json FROM journal_events WHERE event_key=?').get(this._key(scope)):null;return row?JSON.parse(row.metadata_json).bar??'':''}
  assertBar(scope,bar){const required=this.bar(scope);if(required&&(!bar||canonicalBar(bar)!==required))throw new Error('本轮仅允许访问指定贴吧，目标吧身份不符或尚未核验')}
  isTiebaExplore(scope=''){
    if(!scope||this.platform!=='tieba')return false
    const row=this.store.db.prepare('SELECT metadata_json FROM journal_events WHERE event_key=?').get(this._key(scope))
    const metadata=row?JSON.parse(row.metadata_json):{}
    if(metadata.explore===true||metadata.bar)return true
    return !!this.store.db.prepare("SELECT 1 FROM actions WHERE platform='tieba' AND kind='activity.explore' AND json_extract(metadata_json,'$.batch_id')=? LIMIT 1").get(scope)
  }
  assertTiebaTopic(scope,bar){
    if(!this.isTiebaExplore(scope))return
    this.assertBar(scope,bar)
    if(!proactiveTiebaPostBars(this.settings()).includes(canonicalBar(bar)))throw new Error('目标吧未加入「允许主动发帖的吧」，本轮不能在这里开新帖')
  }
  assertFocusedReply(scope,{kind,target,body},verifiedBar){
    if(!this.bar(scope))return
    if(kind!=='tieba.reply'||!this.hasRead(scope,target.thread_id))throw new Error('指定贴吧轮次只允许在指定吧开帖或回复本轮已读帖子')
    this.assertBar(scope,target.bar)
    this.assertBar(scope,verifiedBar)
    this.assertNotCancelled(scope,target,body)
  }
  replyEachRead(scope,bar){
    return !!bar&&tiebaReplyEachReadBars(this.settings()).includes(canonicalBar(bar))&&this.isTiebaExplore(scope)&&this.limits(scope).reply>0&&!this.store.db.prepare("SELECT 1 FROM actions WHERE platform='tieba' AND kind='activity.explore' AND json_extract(metadata_json,'$.batch_id')=? AND json_extract(target_json,'$.no_publication')=1 LIMIT 1").get(scope)
  }
  hasTopicReply(thread_id,except=''){
    return !!this.store.db.prepare(`SELECT 1 FROM actions WHERE platform='tieba' AND kind='tieba.reply' AND id<>?
      AND json_extract(target_json,'$.thread_id')=? AND coalesce(json_extract(target_json,'$.post_id'),'')=''
      AND ((${NATIVE_OUTBOX_STATUS_SQL}) IN ('queued','leased','submitting','confirmed','unknown') OR json_extract(metadata_json,'$.network_started')=1) LIMIT 1`).get(except,thread_id)
  }
  markRead(scope,resource_id,bar,{verifiedTopic=false}={}){
    const focused=this.bar(scope),replyEach=verifiedTopic&&this.replyEachRead(scope,bar)
    if(!focused&&!replyEach)return
    this.assertBar(scope,bar)
    if(!this.state(scope).ids.includes(resource_id))throw new Error('帖子不属于本轮浏览')
    this.store.transaction(()=>{
      const key=this._key(scope)+':read:'+hash(resource_id),record=(event_key,subtype)=>{
        if(!this.store.db.prepare('SELECT 1 FROM journal_events WHERE event_key=?').get(event_key))this.store.appendJournalEvent({event_key,event_type:'log',platform:this.platform,direction:'internal',status:'recorded',visibility:'owner',text:'',source_at:this.now(),source_type:'native_round_policy',metadata:{subtype,round_id:scope,resource_id,bar}})
      }
      record(key,'browse_item_read')
      if(replyEach&&!this.hasTopicReply(resource_id))record(key+':reply','browse_item_requires_reply')
    })
  }
  hasRead(scope,resource_id){return !!this.store.db.prepare('SELECT 1 FROM journal_events WHERE event_key=?').get(this._key(scope)+':read:'+hash(resource_id))}
  requiresTopicReply(scope,thread_id){return !!this.store.db.prepare('SELECT 1 FROM journal_events WHERE event_key=?').get(this._key(scope)+':read:'+hash(thread_id)+':reply')}
  pendingTopicReplies(scope){
    if(!this.isTiebaExplore(scope))return []
    return this.store.db.prepare("SELECT metadata_json FROM journal_events WHERE source_type='native_round_policy' AND json_extract(metadata_json,'$.subtype')='browse_item_requires_reply' AND json_extract(metadata_json,'$.round_id')=?").all(scope)
      .map(row=>JSON.parse(row.metadata_json)).filter(({resource_id})=>!this.hasTopicReply(resource_id))
  }
  assertNotCancelled(scope,target,body){if(!this.bar(scope))return;const normal=value=>String(value??'').normalize('NFKC').replace(/\s+/gu,' ').trim();const candidate=normal(body);if(!candidate)return;const rows=this.store.db.prepare("SELECT CAST(body AS BLOB) bytes FROM actions WHERE platform='tieba' AND kind='tieba.reply' AND status='cancelled' AND json_extract(target_json,'$.thread_id')=?").all(target.thread_id??'');if(rows.some(row=>normal(Buffer.from(row.bytes).toString('utf8'))===candidate))throw new Error('该帖相同回复已被取消，不能重新发送')}
  limits(scope=''){const value=this.settings().limits??{},base={read:value.read_per_round??(this.platform==='tieba'?5:1),reply:value.reply_per_round??1,sub_reply:value.sub_reply_per_round??1},row=scope?this.store.db.prepare('SELECT metadata_json FROM journal_events WHERE event_key=?').get(this._key(scope)):null;return {...base,...(row?JSON.parse(row.metadata_json).limits??{}:{})}}
  begin(scope='',options={}){
    if(!scope)return;this._scope(scope)
    let limits=this.limits();const bar=options.bar===undefined?'':canonicalBar(options.bar);if(bar&&this.platform!=='tieba')throw new Error('指定吧名仅支持贴吧')
    if(options.limits!==undefined){const input=options.limits;if(!input||typeof input!=='object'||Array.isArray(input)||Object.keys(input).some(key=>!['read_per_round','reply_per_round','sub_reply_per_round'].includes(key)))throw new Error('本轮覆盖字段无效');for(const [key,value]of Object.entries(input))if(!Number.isSafeInteger(value)||value<(key==='read_per_round'?1:0)||value>(this.platform==='tieba'&&key!=='read_per_round'?100:30))throw new Error('本轮浏览为1至30，贴吧评论为0至100，B站评论为0至30');const base=this.limits();limits={read:input.read_per_round??base.read,reply:input.reply_per_round??base.reply,sub_reply:input.sub_reply_per_round??base.sub_reply}}
    this.store.transaction(()=>{if(this.active(scope)){if(options.limits!==undefined&&JSON.stringify(this.limits(scope))!==JSON.stringify(limits))throw new Error('已经开始的同一轮不能改变覆盖数量');if(bar&&this.bar(scope)!==bar)throw new Error('已经开始的同一轮不能改变目标贴吧');return}this.store.appendJournalEvent({event_key:this._key(scope),event_type:'log',platform:this.platform,direction:'internal',status:'recorded',visibility:'owner',text:'',source_at:this.now(),source_type:'native_round_policy',metadata:{subtype:'browse_round_started',round_id:scope,limits,...(bar?{bar}:{}),...(options.explore===true?{explore:true}:{})}})})
  }
  state(scope=''){this._scope(scope);const rows=scope?this.store.db.prepare("SELECT metadata_json FROM journal_events WHERE platform=? AND json_extract(metadata_json,'$.subtype') IN ('browse_item_reserved','browse_item_failed') AND json_extract(metadata_json,'$.round_id')=?").all(this.platform,scope).map(row=>JSON.parse(row.metadata_json)):[],ids=rows.filter(row=>row.subtype==='browse_item_reserved').map(row=>row.resource_id),failed_ids=rows.filter(row=>row.subtype==='browse_item_failed').map(row=>row.resource_id),limit=this.limits(scope).read;return {limit,ids,failed_ids,used:ids.filter(id=>!failed_ids.includes(id)).length,attempt_limit:this.platform==='bilibili'?limit*2:limit}}
  reserve(resource_id,scope=''){
    if(!this.active(scope))return
    this.store.transaction(()=>{const state=this.state(scope);if(state.failed_ids.includes(resource_id))throw Object.assign(new Error('本轮已失败的候选不重复读取，请使用其他候选'),{code:'round_failed_item'});if(state.ids.includes(resource_id))return;if(state.used>=state.limit)throw Object.assign(new Error('本轮浏览数量上限已达到，重复打开或翻页不重复计数'),{code:'round_read_limit'});if(state.ids.length>=state.attempt_limit)throw Object.assign(new Error('本轮候选尝试上限已达到，停止补位'),{code:'round_read_attempt_limit'});this.store.appendJournalEvent({event_key:this._key(scope)+':item:'+hash(resource_id),event_type:'log',platform:this.platform,direction:'internal',status:'recorded',visibility:'owner',text:'',source_at:this.now(),source_type:'native_round_policy',metadata:{subtype:'browse_item_reserved',round_id:scope,resource_id,confirmation:'open_attempt_not_full_view'}})})
  }
  recordFailed(resource_id,scope='',code='read_failed'){
    if(this.platform!=='bilibili'||!this.active(scope))return
    if(typeof code!=='string'||!/^\w{1,80}$/.test(code))throw Error('读取失败类型无效')
    this.store.transaction(()=>{const state=this.state(scope);if(!state.ids.includes(resource_id)||state.failed_ids.includes(resource_id))return;this.store.appendJournalEvent({event_key:this._key(scope)+':failed:'+hash(resource_id),event_type:'log',platform:this.platform,direction:'internal',status:'failed',visibility:'owner',text:'',source_at:this.now(),source_type:'native_round_policy',metadata:{subtype:'browse_item_failed',round_id:scope,resource_id,code,confirmation:'read_failed_not_viewed'}})})
  }
  checkApproval(action){
    const scope=action.metadata?.prepared_in?.round_id
    if(!comment(action)||!this.active(scope))return
    if(action.kind==='tieba.reply'&&!action.target.post_id&&this.replyEachRead(scope,action.target.bar)){
      if(this.hasTopicReply(action.target.thread_id,action.id))throw new Error('该帖已有一条普通回帖或正在发送')
      if(!this.requiresTopicReply(scope,action.target.thread_id))throw new Error('逐帖回帖须先核对本轮帖子正文')
    }
    const occupied=this.store.db.prepare(`SELECT id,platform,kind,(${NATIVE_OUTBOX_STATUS_SQL}) AS status,target_json,metadata_json
      FROM actions WHERE platform=? AND id<>? AND json_extract(metadata_json,'$.prepared_in.round_id')=?`).all(this.platform,action.id,scope)
      .filter(row=>comment({...row,target:JSON.parse(row.target_json)})&&(['queued','leased','submitting','confirmed','unknown'].includes(row.status)||JSON.parse(row.metadata_json).network_started===true))
    const limits=this.limits(scope)
    if(occupied.length>=limits.reply)throw new Error('本轮评论总上限已达到，普通评论和回复合计')
    if(this.platform==='tieba'&&(action.target.post_id||action.target.sub_reply_id)&&occupied.filter(row=>{const target=JSON.parse(row.target_json);return target.post_id||target.sub_reply_id}).length>=limits.sub_reply)throw new Error('本轮楼中楼评论上限已达到')
  }
}
