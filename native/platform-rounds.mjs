import { redactText } from './memory-rules.mjs'

const statuses = { completed: '本轮结束', cancelled: '本轮取消', blocked: '本轮受限', unknown: '本轮结果待核对' }
const threadPattern = /^https:\/\/tieba\.baidu\.com\/p\/([1-9]\d*)(?:\?|$)/
const safe = value => redactText(String(value??'').slice(0,320).toWellFormed())
const stamp = at => new Intl.DateTimeFormat('zh-CN',{timeZone:'Asia/Shanghai',month:'2-digit',day:'2-digit',
  hour:'2-digit',minute:'2-digit',hourCycle:'h23'}).format(at)

export function platformRoundFacts(db,platform,batch) {
  const rows = db.prepare(`SELECT metadata_json,source_at,rowid FROM journal_events
    WHERE platform=? AND source_type='native_round_policy' AND json_extract(metadata_json,'$.round_id')=?
    UNION ALL
    SELECT metadata_json,source_at,rowid FROM journal_events
    WHERE platform=? AND source_type='native_task_result' AND json_extract(metadata_json,'$.batch_id')=?
    ORDER BY rowid`).all(platform,batch,platform,batch)
  const posts = new Map()
  let start
  for(const row of rows) {
    const data = JSON.parse(row.metadata_json)
    if(data.subtype==='browse_round_started')start={...data,at:row.source_at}
    if(data.subtype==='browse_item_read'&&/^[1-9]\d*$/.test(data.resource_id??'')&&!posts.has(data.resource_id))posts.set(data.resource_id,row.source_at)
    if(data.subtype!=='task_tool_result'||data.outcome?.kind!=='read'||!data.outcome.successful)continue
    if(platform==='bilibili'){
      for(const id of data.outcome.resource_ids??[]){
        if(/^BV[a-zA-Z0-9]{10}$/.test(id)&&!posts.has(id))posts.set(id,row.source_at)
      }
      continue
    }
    for(const id of data.outcome.evidence_ids??[]){
      const proof=db.prepare(`SELECT ref FROM evidence WHERE id=? AND platform='tieba' AND visibility='public'
        AND source_type='platform' AND direction='observation' AND status='confirmed' AND confirmation='source_observation'`).get(id)
      const thread=threadPattern.exec(proof?.ref??'')?.[1]
      if(thread&&!posts.has(thread))posts.set(thread,row.source_at)
    }
  }
  return {start,posts}
}

function plannedActions(db,platform,batch) {
  if (!batch) return ''
  const rows = db.prepare(`SELECT status,receipt_json FROM actions WHERE platform=?
    AND kind IN ('tieba.reply','tieba.post','bilibili.comment','bilibili.reply','bilibili.dynamic')
    AND json_extract(metadata_json,'$.prepared_in.round_id')=?`).all(platform,batch)
  if (!rows.length) return '本轮没有提交发帖或回帖。'
  const confirmed = rows.filter(row => {
    if(row.status!=='confirmed')return false
    const receipt=JSON.parse(row.receipt_json)
    return receipt.accepted===true&&/^[1-9]\d*$/.test(receipt.server_id??'')
  }).length
  const queued = rows.filter(row => ['queued','leased','submitting','submitted'].includes(row.status)).length
  const drafts = rows.filter(row => row.status==='draft').length
  const other = rows.length-confirmed-queued-drafts
  return ['已确认发表 '+confirmed+' 条',queued?'等待发表 '+queued+' 条':'',drafts?'待确认原稿 '+drafts+' 条':'',
    other?'其他结果 '+other+' 条':''].filter(Boolean).join('，')+'。'
}

function taskEntries(db,platform,task) {
  const meta=JSON.parse(task.metadata_json),target=JSON.parse(task.target_json)
  const {start,posts}=meta.batch_id?platformRoundFacts(db,platform,meta.batch_id):{start:undefined,posts:new Map()}
  const bar=start?.bar??target.bar
  const tieba=platform==='tieba',title='手动刷一轮'+(tieba?(bar?' · '+safe(bar).replace(/吧$/u,'')+'吧':''):' · B站')
  const planned=start?.limits?.read??target.round_limits?.read_per_round
  const entry=(key,at,label,body='')=>({id:task.id+':manual:'+key,
    text:stamp(at)+' · '+title+' · '+label+(body?'\n'+body:'')})
  const requested = db.prepare(`SELECT source_at FROM journal_events WHERE source_type='native_activity'
    AND json_extract(metadata_json,'$.task_id')=? AND json_extract(metadata_json,'$.event_name')='activity.requested_manually'
    ORDER BY rowid DESC LIMIT 1`).get(task.id)?.source_at
  const rows=[entry('queued',requested??task.created_at,'已安排')]
  if (start) rows.push(entry('started',start.at,tieba?'开始刷帖':'开始刷视频',planned?'本轮最多打开 '+planned+(tieba?' 个帖子。':' 个视频。'):''))
  let count=0
  for(const [post,at] of posts) {
    const suffix=planned?' / '+planned:''
    ++count
    rows.push(entry('read:'+post,at,tieba?'已读 '+count+suffix+' 帖':'已打开 '+count+suffix+' 个视频预览',
      (tieba?'https://tieba.baidu.com/p/':'https://www.bilibili.com/video/')+post))
  }
  if(statuses[task.status]){
    const reason = task.status==='completed'?'':safe(meta.last_error)
    rows.push(entry('finished',meta.completed_at??task.updated_at,statuses[task.status],
      [tieba?'本轮实际读了 '+posts.size+' 个帖子。':'本轮实际打开 '+posts.size+' 个视频预览。',
        plannedActions(db,platform,meta.batch_id),reason].filter(Boolean).join('\n')))
  }
  return rows
}

export function manualPlatformRoundWindow(store,platform,previous={}) {
  const select=`SELECT id,status,target_json,metadata_json,created_at,updated_at FROM actions
    WHERE platform=? AND kind='activity.explore' AND json_extract(metadata_json,'$.trigger')='manual'`
  const since=previous.since??store.now()
  const initial=previous.initial??store.db.prepare(select+' AND created_at>=? ORDER BY created_at DESC LIMIT 1')
    .get(platform,since-86400000)?.id??''
  const current=store.db.prepare(select+' AND updated_at>=? UNION ALL '+select+
    ' AND id=? AND updated_at<? ORDER BY updated_at DESC LIMIT 12').all(platform,since,platform,initial,since).reverse()
  const active=new Set(current.map(task=>task.id))
  const recorded=new Set((previous.recorded??[]).filter(id=>active.has(id.split(':manual:')[0])))
  const entries=[]
  for(const task of current)for(const entry of taskEntries(store.db,platform,task)){
    if(recorded.has(entry.id))continue
    recorded.add(entry.id)
    entries.push(entry)
  }
  return {entries,state:{since,initial,recorded:[...recorded]}}
}
