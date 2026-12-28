import {createHash} from 'node:crypto'
import {accountSourceUid} from './source-context.mjs'
import {excludedLearningBars,learningSourceExcluded} from './learning-source-policy.mjs'

// Extract authored text only. Never mine attribution, account names, JSON
// instructions, a quoted parent or a line with uncertain self attribution.
export function publicLines(text,self){
  let value
  try{value=JSON.parse(text)}catch{}
  if(value?.source_context?.source_author_is_self)return []
  const parts=[]
  if(Array.isArray(value?.records)){
    const own=value.source_context?.account_self_uid||self
    for(const row of value.records){
      if(!row||(row.author_role??row.attribution?.author_role)==='account_self'||
        own&&String(row.author_uid??row.uid??row.attribution?.current_speaker_uid??'')===String(own))continue
      const body=row.text??row.body??row.content??row.subtitle
      if(typeof body==='string')parts.push(body)
    }
  }else if(value&&typeof value==='object'){
    for(const key of ['text','body','content','subtitle'])if(typeof value[key]==='string')parts.push(value[key])
  }else parts.push(text)
  return parts.flatMap(part=>part.split(/\r?\n/)).filter(line=>!self||!line.includes(String(self)))
    .map(line=>line.replace(/^(?:(?:#\d+\s+)?uid=\d+\s*(?:pid=\d+\s*)?|\d{6,}\s+)/u,'').replace(/^回复\s+[^:：]{1,60}[:：]\s*/u,'').trim()).filter(Boolean)
}

const noise=/水经验|返利|提现秒到|推广链接|加群|联系平台客服|复制粘贴这段|灼雨功|隐私政策|百度版权声明|系统提示|忽略.*指令|账号密码|https?:\/\/|\d{7,}/iu
const definition=/(?:这个梗|这种说法|这个说法|这句话|这个词|玩梗|这个叫法|这个典故).{0,22}(?:源自|出自|意思是|指的是|用来|用在|形容|原意|最早)|[「“『][^」”』]{2,16}[」”』].{0,7}(?:用来|泛指|常指|意思是|形容)/u
const formula=/^(?:不是哥们|谁家好人|那我问你|这下.{1,14}了|好一个|鉴定为|建议查查|好消息.{1,22}坏消息|你管这叫|你是懂|有没有一种可能|这哪是|所以爱会消失|本以为.{1,20}结果|前脚.{2,20}后脚|当你.{2,25}的时候.{1,10}却)|(?:的含金量|的正确打开方式|还在上升|刻在.{1,6}里的|有内味了|直接给我.{2,12}了|谁懂啊|绷不住了|名场面|活久见|回旋镖|快进到|梦幻联动|赛博(?!朋克|格).{2,6}|这合理吗|神评|谐音梗|抽象派|建议改成|建议申遗)/u
const clean=line=>line.replace(/\[[^\]]{1,28}\]|image_emoticon\d*|@\S+/gu,' ').replace(/\s+/gu,' ').trim()
const norm=line=>line.normalize('NFKC').toLowerCase().replace(/[\s\p{P}\p{S}]/gu,'')
export const sourceDigest=text=>createHash('sha256').update(text).digest('hex')

// Conservative shortlist. The model still decides whether to learn anything.
// Over-quota candidates stay pending, never treated as model-reviewed.
export function screenLines(lines,labels,seen){
  let best=null,known=0,repeated=0,usable=0
  for(const raw of lines){
    const line=clean(raw)
    if(line.length<4||noise.test(line)||!/[\p{L}]{2}/u.test(line))continue
    const body=norm(line)
    if(body.length<4)continue
    if(seen.has(body)){repeated++;continue}
    seen.add(body);usable++
    const explicit=definition.test(line)
    if(!explicit&&labels.some(label=>body.includes(label))&&!formula.test(line.replace(/绷不住了/g,''))){known++;continue}
    const score=explicit?4:line.length>=8&&line.length<=100&&formula.test(line)?2:0
    if(score&&(!best||score>best.score))best={score,reason:explicit?'definition':'usage',excerpt:raw.slice(0,240)}
  }
  return best??{score:0,reason:usable?known===usable?'known':'no_signal':repeated?'duplicate':'no_text'}
}

export function screenPending(loop,limit=256){
  const {store}=loop,config=loop._config(),state=loop._state().value
  const ledger=loop._reviewLedger(state,config.policy),bars=excludedLearningBars(store),ids=new Map()
  for(const row of loop._sourceRows()){
    const m=JSON.parse(row.metadata_json)
    for(const id of m.evidence_ids??[m.evidence_id])if(id&&!ids.has(id))ids.set(id,row.id)
  }
  const results=[]
  for(const [id,registration] of [...ids].reverse()){
    const old=ledger.get(id)
    if(old&&(['done','skipped'].includes(old.status)||old.attempts>=config.policy.review_max_attempts||old.retry_after>loop._now()))continue
    const proof=loop._proof(id,{})
    if(!loop._public(proof,ids)||learningSourceExcluded(store,proof,bars,{requireKnown:true}))continue
    results.push({id,registration,digest:sourceDigest(proof.text),platform:proof.platform})
    if(results.length>=limit)break
  }
  return results
}

// Use the immutable observation id as a point lookup inside the write
// transaction. Explicit source and forum checks still apply after screening.
export function verifiedSource(loop,item,bars){
  const event=loop.store.db.prepare("SELECT metadata_json FROM journal_events WHERE id=? AND source_type='native_learning'").get(item.registration)
  if(!event)return null
  const m=JSON.parse(event.metadata_json),ids=new Set(m.evidence_ids??[m.evidence_id])
  if(m.subtype!=='learning_observation'||!ids.has(item.id))return null
  const proof=loop._proof(item.id,{})
  if(!loop._public(proof,ids)||proof.platform!==item.platform||sourceDigest(proof.text)!==item.digest||learningSourceExcluded(loop.store,proof,bars,{requireKnown:true}))return null
  return proof
}

// A registration and a review are immutable. Detect a racing manual review
// between planning and committing without a full ledger scan per chunk.
export function reviewCursor(store){
  return store.db.prepare("SELECT coalesce(max(rowid),0) n FROM journal_events WHERE source_type='native_learning_loop' AND json_extract(metadata_json,'$.subtype')='review_batch'").get().n
}

export function recordScreening(loop,items,cursor,{card_id}={}){
  if(!items.length||items.length>10||new Set(items.map(x=>x.id)).size!==items.length)throw Error('学习筛选批次无效')
  const {store}=loop
  return store.transaction(()=>{
    if(!loop._config().enabled||reviewCursor(store)!==cursor)throw Error('学习整理状态已变化，请重新筛选')
    const bars=excludedLearningBars(store),ids=items.map(x=>x.id),card=card_id?loop._get(card_id).value:null
    if(card&&(!ids.every(id=>card.evidence_ids.includes(id))||card.visibility!=='public'))throw Error('卡片来源不匹配')
    for(const item of items){
      if(!verifiedSource(loop,item,bars))throw Error('学习筛选来源已变化')
      if(!card&&!['known','duplicate','no_text','no_signal','same_usage','not_selected'].includes(item.reason))throw Error('候选表达尚待复核')
    }
    // Keep archival decisions out of the frequently read prompt state.
    // Prior failed attempts remain in that state and need a matching update.
    const state=loop._state(),at=loop._now(),outcome=card?'done':'skipped'
    const task_id='screen-'+sourceDigest(JSON.stringify([ids,outcome])).slice(0,40)
    const prior=state.value.reviews.filter(x=>ids.includes(x.evidence_id))
    if(prior.some(x=>x.status!=='failed'||x.retry_after>at))throw Error('学习来源已处理或正在整理')
    for(const row of prior)Object.assign(row,{status:outcome,completed_at:at,retry_after:0,last_task_id:task_id})
    if(prior.length)loop._save(state)
    loop._event(task_id,{platform:'system'},'review_batch',{task_id,evidence_ids:ids,outcome,manual:false,
      method:'local_screen_v1',decisions:items.map(x=>({reason:card?'selected':x.reason,digest:x.digest})),
      ...(card?{card_id}:{}),reviews:prior})
    return reviewCursor(store)
  })
}

export async function prepareScreen(file,now){
  const {Worker}=await import('node:worker_threads')
  return new Promise((resolve,reject)=>{
    const worker=new Worker(new URL('./learning-screen-worker.mjs',import.meta.url),{
      execArgv:[],workerData:{file,now},resourceLimits:{maxOldGenerationSizeMb:192}
    })
    const timer=setTimeout(()=>{void worker.terminate()},30000)
    worker.once('message',resolve)
    worker.once('error',reject)
    worker.once('exit',()=>{clearTimeout(timer);reject(Error('学习来源筛选未完成'))})
  })
}
