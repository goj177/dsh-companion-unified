import {lstatSync} from 'node:fs'
import {DatabaseSync} from 'node:sqlite'
import {NativeOutbox} from './outbox.mjs'
import {isCompletedShareIntent} from './sharing.mjs'
import {LOCAL_WORKFLOW_INPUT,LOCAL_WORKFLOW_RESULT,projectLocalWorkflowStatus} from './workflow-local-observation.mjs'
import {isWorkflowTurnStatus,NATIVE_WORKFLOW_APPLICATION_ID,NATIVE_WORKFLOW_SCHEMA_VERSION,WORKFLOW_CONTINUATION_TURN_RESULT} from './workflow-store.mjs'
import {isTiebaWorkflowReplySource} from './workflow-events.mjs'

const channels=new Set(['qq','tieba','bilibili'])
const scopes=new Set(['public','conversation','owner'])
const localSources=new Set(['manual','activity','idle','wake','task_result','tool_result',LOCAL_WORKFLOW_INPUT])
const statuses=new Set(['draft','queued','leased','submitting','submitted','confirmed','unknown','blocked','cancelled','expired'])
const decisions=new Set(['reply','refuse','silence','read','act','wake','build_tool','use_tool','stop'])
const continuations=new Set(['pending','claimed','dispatched','completed','failed','unknown'])
const opaqueId=/^event:[a-f0-9]{64}$/
const originalActivityId=/^activity:[a-f0-9]{64}$/
const platformId=/^[1-9]\d{0,99}$/
const nativeIdentity=action=>typeof action?.kind==='string'&&/^(?:qq|bilibili|tieba)\.[a-z_]{1,48}$/.test(action.kind)
const timestamp=value=>Number.isSafeInteger(value)&&value>=0?value:null

function isPublicAction(action){
  if(['tieba.post','tieba.reply','bilibili.comment','bilibili.dynamic'].includes(action.kind))return true
  if(action.kind==='bilibili.reply')return action.target.channel!=='dm'
  return action.kind==='bilibili.share'&&!['qq','dm'].includes(action.target.via)
}

function summarizeAction(outbox,store,link){
  const action=outbox.get(link.action_id)
  if(!nativeIdentity(action)||action.platform!==link.platform||action.request_digest!==link.request_digest)return null
  const receipt=action.receipt
  const accepted=action.status==='confirmed'&&receipt?.source==='server_receipt'&&receipt.accepted===true&&
    receipt.rejected!==true&&(receipt.code===undefined||receipt.code===0)&&typeof receipt.server_id==='string'&&
    receipt.server_id.trim()&&!/^(?:0|-1|null|undefined)$/i.test(receipt.server_id)
  const share=action.status==='completed'&&isCompletedShareIntent(store,action)
  const status=accepted||share?'confirmed':action.status==='confirmed'||!statuses.has(action.status)?'unknown':action.status
  const visibility=accepted&&isPublicAction(action)
    ?(receipt.visible===true?'public':receipt.visible===false&&action.platform!=='tieba'?'not_public':'pending')
    :'not_applicable'
  return {kind:action.kind,status,at:timestamp(status==='confirmed'?action.confirmed_at??action.updated_at:action.updated_at),
    visibility}
}

// Pre-association releases already bind a Tieba inbox decision to its native
// batch and original floor. Use that exact linkage for historic traces only.
function oldTiebaActions(store,coordinates,data){
  const target=coordinates.target
  if(target?.channel!=='comment'||typeof data?.task_id!=='string'||!data.task_id||data.task_id.length>384||
    ![target.thread_id,target.post_id,coordinates.actor_uid].every(value=>typeof value==='string'&&platformId.test(value))||
    (target.sub_reply_id!=null&&(typeof target.sub_reply_id!=='string'||!platformId.test(target.sub_reply_id))))return []
  return store.db.prepare(`SELECT id action_id,platform,request_digest FROM actions
    WHERE platform='tieba' AND kind='tieba.reply' AND json_extract(metadata_json,'$.prepared_in.round_id')=?
    AND json_extract(metadata_json,'$.prepared_in.task_id')=?
    AND json_extract(target_json,'$.thread_id')=? AND json_extract(target_json,'$.post_id')=?
    AND COALESCE(json_extract(target_json,'$.sub_reply_id'),'')=? AND json_extract(target_json,'$.reply_uid')=?
    AND (source_evidence_id IS NULL OR source_evidence_id=?) ORDER BY created_at DESC,id DESC LIMIT 8`).all(
    data.task_id,data.task_id,target.thread_id,target.post_id,target.sub_reply_id??'',coordinates.actor_uid,coordinates.source_evidence_id??null)
}

function endedTiebaReply(findOriginal,envelope,decision){
  const {target,original_task_id,source_evidence_id}=envelope
  if(!isTiebaWorkflowReplySource(envelope)||
    typeof original_task_id!=='string'||!originalActivityId.test(original_task_id)||typeof source_evidence_id!=='string'||!source_evidence_id||
    decision?.addressee!=='self'||typeof decision.task_id!=='string'||!decision.task_id||
    ![target.thread_id,target.post_id].every(value=>typeof value==='string'&&platformId.test(value))||
    (target.sub_reply_id!=null&&(typeof target.sub_reply_id!=='string'||!platformId.test(target.sub_reply_id))))return false
  return !!findOriginal.get(original_task_id,source_evidence_id,decision.task_id,target.thread_id,target.post_id,target.sub_reply_id??'')
}

/** Owner-only projection. The read never creates or migrates a workflow file
 * and never returns a message, reason string, account, target or credential. */
export function readNativeWorkflowTrace({file,store,platform,limit=20,cursor}){
  if(!Number.isInteger(limit)||limit<1||limit>50||platform!==undefined&&!channels.has(platform)&&platform!=='harness'||
    cursor!==undefined&&!opaqueId.test(cursor))throw new Error('任务追踪筛选参数无效')
  try{if(!lstatSync(file).isFile())throw new Error('任务追踪文件无法核验')}
  catch(error){if(error.code==='ENOENT')return {items:[],next_cursor:null};throw error}
  const db=new DatabaseSync(file,{readOnly:true})
  try{
    db.exec('PRAGMA busy_timeout=1000; PRAGMA query_only=ON')
    if(db.prepare('PRAGMA application_id').get().application_id!==NATIVE_WORKFLOW_APPLICATION_ID||
      db.prepare('PRAGMA user_version').get().user_version!==NATIVE_WORKFLOW_SCHEMA_VERSION)throw new Error('任务追踪格式无法核验')
    const storedPlatform="json_extract(e.envelope,'$.platform')"
    const tracePlatform=`CASE WHEN ${storedPlatform} IN ('qq','tieba','bilibili') THEN ${storedPlatform} ELSE 'harness' END`
    const where=[`e.source NOT IN ('${LOCAL_WORKFLOW_RESULT}','${WORKFLOW_CONTINUATION_TURN_RESULT}')`,
      `(e.source<>'manual' OR NOT EXISTS (SELECT 1 FROM events o WHERE o.source='${LOCAL_WORKFLOW_INPUT}' AND o.source_key=e.id))`],args=[]
    if(platform!==undefined){where.push(`(${tracePlatform})=?`);args.push(platform)}
    if(cursor!==undefined){where.push('e.rowid<(SELECT rowid FROM events WHERE id=?)');args.push(cursor)}
    const decisionEvent='COALESCE(manual.id,e.id)'
    const rows=db.prepare(`SELECT e.id,e.source,e.envelope,e.created_at,${tracePlatform} trace_platform,
      d.kind decision_kind,d.revision decision_revision,d.created_at decided_at,d.data decision_data,
      c.status continuation_status,c.updated_at continued_at,local_result.envelope local_result,
      json_extract(c_result.envelope,'$.status') continuation_outcome,json_extract(c_result.envelope,'$.source_at') continuation_outcome_at,
      (SELECT kind FROM decisions WHERE event_id=c_choice.id ORDER BY revision DESC LIMIT 1) continuation_decision
      FROM events e
      LEFT JOIN events manual ON e.source='${LOCAL_WORKFLOW_INPUT}' AND manual.source='manual' AND manual.id=e.source_key
      LEFT JOIN events local_result ON e.source='${LOCAL_WORKFLOW_INPUT}' AND local_result.source='${LOCAL_WORKFLOW_RESULT}' AND local_result.source_key=e.id
      LEFT JOIN decisions d ON d.event_id=${decisionEvent} AND d.revision=(SELECT MAX(revision) FROM decisions WHERE event_id=${decisionEvent})
      LEFT JOIN continuations c ON c.event_id=${decisionEvent}
      LEFT JOIN events c_result ON c_result.source='${WORKFLOW_CONTINUATION_TURN_RESULT}' AND c_result.source_key=c.request_id
        AND json_extract(c_result.envelope,'$.parent_event_id')=c.event_id
        AND json_extract(c_result.envelope,'$.decision_revision')=c.decision_revision
        AND json_extract(c_result.envelope,'$.message_id')=json_extract(c.result,'$.message_id')
      LEFT JOIN events c_choice ON c_choice.source='task_result' AND c_choice.source_key=c.request_id
        AND json_extract(c_choice.envelope,'$.parent_event_id')=c.event_id
        AND json_extract(c_choice.envelope,'$.decision_revision')=c.decision_revision
      WHERE ${where.join(' AND ')}
      ORDER BY e.rowid DESC LIMIT ?`).all(...args,limit+1)
    const hasBindings=db.prepare("SELECT 1 FROM sqlite_schema WHERE type='table' AND name='channel_actions'").get()
    const links=hasBindings?db.prepare('SELECT action_id,platform,request_digest FROM channel_actions WHERE event_id=? ORDER BY created_at DESC,action_id DESC LIMIT 8'):null
    const findOriginal=store.db.prepare(`SELECT 1 FROM actions WHERE id=? AND source_evidence_id=?
      AND platform='tieba' AND kind='activity.incoming' AND status IN ('completed','unknown')
      AND json_extract(metadata_json,'$.execution')='model' AND json_extract(metadata_json,'$.model_started')=1
      AND json_extract(metadata_json,'$.workflow_admission.channel')='tieba'
      AND json_type(metadata_json,'$.completed_at')='integer' AND json_extract(metadata_json,'$.batch_id')=?
      AND json_extract(target_json,'$.channel')='comment' AND json_extract(target_json,'$.thread_id')=?
      AND json_extract(target_json,'$.post_id')=? AND COALESCE(json_extract(target_json,'$.sub_reply_id'),'')=?`)
    const findUnresolvedBilibili=store.db.prepare(`SELECT 1 FROM actions WHERE id=? AND source_evidence_id=?
      AND platform='bilibili' AND kind='activity.incoming' AND status='unknown'
      AND json_extract(metadata_json,'$.workflow_outcome')='incoming_unresolved'
      AND json_extract(metadata_json,'$.workflow_admission.channel')='bilibili'
      AND json_extract(metadata_json,'$.batch_id')=?`)
    const outbox=new NativeOutbox({store})
    const items=rows.slice(0,limit).map(row=>{
      const envelope=JSON.parse(row.envelope),decisionData=JSON.parse(row.decision_data??'null')
      const channel=envelope.platform,source=row.source
      // Check the original terminal state before reading its outbox links.
      const endedReply=source==='tieba'&&channel==='tieba'&&row.decision_kind==='reply'&&endedTiebaReply(findOriginal,envelope,decisionData)
      const bilibiliDraftMissing=source==='bilibili'&&channel==='bilibili'&&['reply','refuse'].includes(row.decision_kind)&&
        typeof envelope.original_task_id==='string'&&originalActivityId.test(envelope.original_task_id)&&
        typeof envelope.source_evidence_id==='string'&&typeof decisionData?.turn_id==='string'&&decisionData.session_id===envelope.session_id&&
        !!findUnresolvedBilibili.get(envelope.original_task_id,envelope.source_evidence_id,decisionData.turn_id)
      const linksForEvent=links?.all(row.id)??[]
      const historicLinks=channel==='tieba'&&!linksForEvent.length?oldTiebaActions(store,envelope,decisionData):[]
      const original=linksForEvent.length?linksForEvent:historicLinks
      const deliveries=original.map(link=>summarizeAction(outbox,store,link)).filter(Boolean)
      const missingDraft=(endedReply&&!deliveries.some(item=>item.kind==='tieba.reply')&&
        (!linksForEvent.length||!oldTiebaActions(store,envelope,decisionData).length))||
        (bilibiliDraftMissing&&!deliveries.some(item=>item.kind==='bilibili.reply'))
      const at=timestamp(envelope.source_at)??timestamp(row.created_at)
      const sourceKind=source==='tieba'&&envelope.type==='public_snapshot'?'public_snapshot':channels.has(source)?'incoming':localSources.has(source)?source:'unknown'
      const continuation=continuations.has(row.continuation_status)?{status:row.continuation_status,updated_at:timestamp(row.continued_at),
        ...(isWorkflowTurnStatus(row.continuation_outcome)?{outcome:{status:row.continuation_outcome,at:timestamp(row.continuation_outcome_at)}}:{}),
        ...(decisions.has(row.continuation_decision)?{decision:row.continuation_decision}:{})}:null
      return {id:row.id,platform:row.trace_platform,source:sourceKind,scope:scopes.has(envelope.visibility)?envelope.visibility:'owner',
        received_at:at,decision:decisions.has(row.decision_kind)?{kind:row.decision_kind,revision:row.decision_revision,at:timestamp(row.decided_at)}:null,
        continuation,
        deliveries,...(missingDraft?{reply_draft_missing:true}:{}),
        ...(source===LOCAL_WORKFLOW_INPUT?{local_turn:projectLocalWorkflowStatus(at,JSON.parse(row.local_result??'null'))}:{})}
    })
    return {items,next_cursor:rows.length>limit?items.at(-1).id:null}
  }finally{db.close()}
}
