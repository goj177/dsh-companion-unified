import {lstatSync} from 'node:fs'
import {DatabaseSync} from 'node:sqlite'
import {redactText} from './memory-rules.mjs'
import {NATIVE_WORKFLOW_APPLICATION_ID,NATIVE_WORKFLOW_SCHEMA_VERSION,NATIVE_WORKFLOW_WAKE_TOOL_ROUTE,NATIVE_WORKFLOW_ORIGIN_TOOL_ROUTE,
  projectWorkflowArtifactStatus,readWorkflowContinuationEnded,readWorkflowWakeToolCurrent,readWorkflowOriginToolCurrent} from './workflow-store.mjs'
import {workflowCatalogModules,workflowToolAccessLabels} from './workflow-tool-spec.mjs'

/** Project owner-visible registration metadata from the existing task ledger. */
export function readNativeWorkflowToolCatalog({file,ownerScope,originTarget,now=Date.now}){
  if(!ownerScope)return []
  try{
    if(!lstatSync(file).isFile())throw new Error('MCP 登记库无法核验')
  }catch(error){
    if(error.code==='ENOENT')return []
    throw error
  }
  const db=new DatabaseSync(file,{readOnly:true})
  try{
    db.exec('PRAGMA busy_timeout=200; PRAGMA query_only=ON')
    if(db.prepare('PRAGMA application_id').get().application_id!==NATIVE_WORKFLOW_APPLICATION_ID||
      db.prepare('PRAGMA user_version').get().user_version!==NATIVE_WORKFLOW_SCHEMA_VERSION)throw new Error('MCP 登记库格式无法核验')
    db.exec('BEGIN')
    const rows=db.prepare(`SELECT a.id,a.event_id,t.key,t.operation name,a.status,a.created_at,a.expires_at,
      json_extract(d.data,'$.catalog_module') module,
      COALESCE(json_extract(a.body,'$.description'),json_extract(t.input,'$.spec.description')) description,
      json_extract(a.body,'$.verified') verified,json_extract(a.body,'$.fixtures') fixtures,
      json_extract(a.body,'$.access') access,
      (SELECT json_extract(r.envelope,'$.result_asset_id') FROM events r WHERE r.source='tool_result'
        AND json_extract(r.envelope,'$.artifact_id')=a.id AND json_type(r.envelope,'$.result_asset_id')='text'
        ORDER BY r.created_at DESC,r.id DESC LIMIT 1) result_asset_id,
      CASE WHEN json_extract(source.envelope,'$.route')=? THEN source.envelope END wake_tool,
      CASE WHEN json_extract(source.envelope,'$.route')=? THEN source.envelope END origin_tool,
      EXISTS(SELECT 1 FROM active_events e WHERE e.id=a.event_id) AND
      a.decision_revision=(SELECT MAX(revision) FROM decisions WHERE event_id=a.event_id) current
      FROM artifacts a
      JOIN events source ON source.id=a.event_id
      JOIN decisions d ON d.event_id=a.event_id AND d.revision=a.decision_revision AND d.kind='build_tool'
      JOIN tools t ON t.id=json_extract(a.body,'$.job_id') AND t.event_id=a.event_id AND t.decision_revision=a.decision_revision
      WHERE a.owner_scope=? AND t.key IN ('generated_mcp','compare_thread_text')
      ORDER BY a.created_at DESC,a.id`).all(NATIVE_WORKFLOW_WAKE_TOOL_ROUTE,NATIVE_WORKFLOW_ORIGIN_TOOL_ROUTE,ownerScope)
    const at=now()
    return rows.map(row=>{
      const compare=row.key==='compare_thread_text'
      const description=compare?'比较本机会话已读取的两份公开贴吧主楼，列出原文差异。':
        typeof row.description==='string'?redactText(row.description.slice(0,480).toWellFormed()):''
      const origin=row.origin_tool===null?null:JSON.parse(row.origin_tool)
      const status=projectWorkflowArtifactStatus(row,at,()=>row.current&&!readWorkflowContinuationEnded(db,row.event_id)&&
        (row.wake_tool===null||readWorkflowWakeToolCurrent(db,JSON.parse(row.wake_tool)))&&
        (!origin||originTarget?.session_id===origin.session_id&&originTarget.revision===origin.origin_target_revision&&readWorkflowOriginToolCurrent(db,origin)))
      return {id:row.id,name:row.name,description,module:compare?'tieba':workflowCatalogModules.includes(row.module)?row.module:'general',
        verified:row.verified===1,fixtures:Number.isSafeInteger(row.fixtures)&&row.fixtures>0?row.fixtures:null,
        ...(row.access?{requested_permissions:workflowToolAccessLabels(JSON.parse(row.access))}:{}),
        ...(/^asset:[a-f0-9]{64}$/.test(row.result_asset_id??'')?{result_asset_id:row.result_asset_id}:{}),
        status,created_at:row.created_at,expires_at:row.expires_at,...(origin?{approval_route:'native_activity'}:{})}
    })
  }finally{db.close()}
}
