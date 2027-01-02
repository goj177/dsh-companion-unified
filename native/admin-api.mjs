import {inspectTiebaBlacklist} from './tieba-blacklist.mjs'
import {updateTiebaLocalIgnore} from './tieba-local-ignore.mjs'
import {nativeOwnerDailyReport} from './owner-reports.mjs'
import { NativeStore } from './store.mjs'
import {ownerActivityReports,ownerActivitySummary} from './activity-report.mjs'
import { NativeProfileService } from './profile-service.mjs'
import { NativeMemory } from './memory.mjs'
import { NativeDiary } from './diary.mjs'
import { isPlainObject, validateJson } from './contracts.mjs'
import {NativeUpdateChecker,NativeUpdateInstaller} from './update-check.mjs'
import {canonicalBar} from './tieba-atmosphere.mjs'
import {NativeChannelModules,channelModuleIds,nativeModuleEnabled,tiebaModerationModuleId} from './channel-modules.mjs'

export const NATIVE_ADMIN_BASE='/api/companion/v3'
const PLATFORMS=['qq','bilibili','tieba']
const WORKFLOW_CONTROL_KEYS=['enabled',...PLATFORMS,'activity','origin_reminder','offline_tools','public_tools']
const WORKFLOW_TRACE_PLATFORMS=[...PLATFORMS,'harness']
const EDITABLE_DOCUMENTS=new Set(['settings','activity','mood','hormone','speech','learning','learning-loop','qq','tieba','bilibili','bilibili-inbox'])
const PRIVATE_FIELD=/^(?:access_token|refresh_token|api_key|app_secret|password|credentials?|credential_ref|cookies?|csrf|bili_jct|sessdata|buvid\d*|bduss|stoken)$/i
const clone=value=>structuredClone(value)
const local=value=>['localhost','127.0.0.1','[::1]','::1','::ffff:127.0.0.1'].includes(String(value).toLowerCase())
const allowedKeys=(value,keys)=>{
  if(!isPlainObject(value)||Object.keys(value).some(key=>!keys.includes(key)))throw new Error('请求包含不支持的字段')
}
function revision(value){if(!Number.isSafeInteger(value)||value<0)throw new Error('请提供当前设置版本')}
function merge(base,patch){
  if(!isPlainObject(patch))throw new Error('设置改动必须是对象')
  const next=clone(base)
  for(const[key,value]of Object.entries(patch)){
    if(['__proto__','prototype','constructor'].includes(key)||PRIVATE_FIELD.test(key))throw new Error('该字段请使用专门的账号设置入口')
    next[key]=isPlainObject(value)?merge(isPlainObject(next[key])?next[key]:{},value):clone(value)
  }
  return next
}
function syncTiebaBarSelections(settings,patch){
  if(!isPlainObject(patch)||!Array.isArray(settings?.bars))return
  const allowed=new Set()
  for(const bar of settings.bars){try{allowed.add(canonicalBar(bar))}catch{}}
  for(const [key,label] of [['proactive_post_bars','允许主动发帖的吧'],['reply_each_read_bars','逐帖回帖的吧']]){
    const selection=settings[key],changesSelection=Object.hasOwn(patch,key)
    if(!Array.isArray(selection)||!changesSelection&&!Object.hasOwn(patch,'bars'))continue
    const valid=selection.filter(bar=>{try{return allowed.has(canonicalBar(bar))}catch{return false}})
    if(changesSelection&&valid.length!==selection.length)throw new Error(label+'只能从常逛的吧中选择')
    if(!changesSelection)settings[key]=valid
  }
}
function publicDocument(row){
  if(!row)return null
  const clean=value=>Array.isArray(value)?value.map(clean):isPlainObject(value)?Object.fromEntries(Object.entries(value)
    .filter(([key])=>!PRIVATE_FIELD.test(key)).map(([key,v])=>[key,clean(v)])):value
  return {...row,value:clean(row.value)}
}

/** Settings are a local owner surface. Public source text never grants access. */
export function nativeAdminRequestAllowed(req,connection){
  const headers=req.headers||{},remote=req.socket?.remoteAddress||req.connection?.remoteAddress
  if(headers['sec-fetch-site']==='cross-site'||remote&&!local(remote))return false
  let host
  try{host=new URL('http://'+String(headers.host||''))}catch{return false}
  if(!local(host.hostname)||host.username||host.password||host.pathname!=='/')return false
  let framework=false
  if(connection?.requestRejection){try{const rejection=connection.requestRejection(req);if(rejection!==undefined&&rejection!==null&&rejection!==false)return false;framework=true}catch{return false}}
  if(!headers.origin)return true
  if(headers.origin==='dsh-app://app')return framework
  try{const origin=new URL(headers.origin);return ['http:','https:'].includes(origin.protocol)&&origin.host===host.host&&!origin.username&&!origin.password}catch{return false}
}
async function readBody(req){
  if(!String(req.headers?.['content-type']||'').toLowerCase().startsWith('application/json'))throw new Error('请提交JSON内容')
  let body=''
  if(typeof req.body==='string'||Buffer.isBuffer(req.body))body=String(req.body)
  else for await(const chunk of req){body+=chunk;if(Buffer.byteLength(body)>262144)throw new Error('提交内容过大')}
  if(Buffer.byteLength(body)>262144)throw new Error('提交内容过大')
  const result=JSON.parse(body||'{}');validateJson(result,{object:true,maxBytes:262144});return result
}
function send(res,status,value){res.writeHead(status,{'content-type':'application/json; charset=utf-8','cache-control':'no-store','x-content-type-options':'nosniff'});res.end(JSON.stringify(value))}
const unavailable=message=>Object.assign(new Error(message||'此功能尚未就绪'),{httpStatus:503})
const ownerContext={platform:'harness',conversation_id:'local-settings',owner_authorized:true,include_secret:false}

async function snapshotPart(load,fallback,timeout=4000){
  let timer
  try{
    return await Promise.race([Promise.resolve().then(load),new Promise(resolve=>{timer=setTimeout(()=>resolve(fallback),timeout)})])
  }catch{return fallback}finally{clearTimeout(timer)}
}

function moduleCatalog(settings,workflowStatus,managed){
  const hasSettings=typeof settings?.enabled==='boolean'
  const globallyEnabled=settings?.enabled!==false
  const builtIn=(id,title,status,description,section)=>({id,title,kind:'built_in',status,description,...(section?{section}:{})})
  const status=enabled=>typeof enabled!=='boolean'?'unavailable':enabled&&globallyEnabled?'enabled':'disabled'
  return [
    builtIn('core','欧鲸鲸核心',status(settings?.enabled),'提供助手的会话、身份和运行状态。','overview/status'),
    builtIn('workflow','任务流程',workflowStatus,'管理本机任务、约定提醒、工具与原任务续接。'),
    builtIn('memory','共享记忆',status(hasSettings?settings.memory?.enabled!==false:undefined),'跨会话使用已保存的经历、熟人和学习记录。','memory/settings'),
    builtIn('diary','日记',status(hasSettings?true:undefined),'查看助手的公开日记和私密日记。','memory/diary'),
    ...managed,
  ]
}

export function createNativeAdminApi({store,profiles=new NativeProfileService({store}),memory=new NativeMemory(store),diary=new NativeDiary({store}),activity,hormone,learning_loop,reply_learning,consolidate_learning,tieba_atmosphere,tieba_corpus,persona_export,tieba_diagnostics,reconcile_publication,dialogue_style_preview,expression_library,tieba_moderation,assert_tieba_mutable,review_tieba_blacklist,
  platforms={},people,people_detail,people_source,people_summarize,people_summary_enabled=()=>true,affinities,portability,school,model_default,connection,on_change,updates=new NativeUpdateChecker(),workflow_module_status=()=> 'unavailable',
  workflow_control_status,configure_workflow_control,workflow_trace,workflow_tools,update_manager,update_archive_root,update_writable=()=>true,module_controls_writable=()=>true}={}){
  if(!(store instanceof NativeStore))throw new Error('新版设置必须使用NativeStore')
  const moduleControls=new NativeChannelModules({store,writable:module_controls_writable})
  const moderationActive=()=>!!tieba_moderation&&nativeModuleEnabled(store,tiebaModerationModuleId)
  const requireModeration=()=>{
    if(!moderationActive())throw unavailable('请先在模块管理中安装贴吧及贴吧-吧务管理')
  }
  const installer=typeof update_manager==='function'&&typeof update_archive_root==='string'
    ?new NativeUpdateInstaller({checker:updates,manager:update_manager,archive_root:update_archive_root}):null
  const localConnection=()=>typeof connection==='function'?connection():connection
  const updateAllowed=()=>!!installer&&!store.readOnly&&update_writable()&&typeof localConnection()?.admit==='function'
  const installationStatus=refresh=>updateAllowed()?installer.status({refresh}):{
    status:'unavailable',current_version:updates.status().current_version,message:'当前 DSH 未开放本机原位升级入口',
  }
  const activityStatus=async()=>activity?.status?await activity.status():{tasks:[],blocks:[],available:false}
  const ownerActivity=async()=>ownerActivityReports(store,await activityStatus(),{reply_learning})
  const compactActivity=async()=>ownerActivitySummary(await activityStatus())
  const statusReads=new Map()
  const pendingStatus={status:'pending',message:'正在读取账号状态…'}
  function readPlatformStatus(platform){
    const current=statusReads.get(platform)
    if(current)return current
    // The home summary only waits 100 ms. A platform tab can finish that same
    // read, but a stalled service must not permanently hold this slot.
    const pending=snapshotPart(async()=>{
      try{return await platforms[platform]?.status?.()}
      catch{return {status:'error',message:'平台状态暂时无法读取'}}
    },pendingStatus)
      .finally(()=>{if(statusReads.get(platform)===pending)statusReads.delete(platform)})
    statusReads.set(platform,pending)
    return pending
  }
  const homeOverview=async(accountStates)=>{
    const summaries=Promise.all(PLATFORMS.map(async platform=>{
      const state=await snapshotPart(()=>readPlatformStatus(platform),pendingStatus,100)??{status:'unavailable'}
      const label=Object.fromEntries(['status','login_state','message','reason','connected','credential_configured']
        .filter(key=>['string','boolean'].includes(typeof state[key])).map(key=>[key,state[key]]))
      // Reuse an already completed status for the first paint of the account
      // tab. Its dedicated request still refreshes the account and inbox.
      if(accountStates&&state.status!=='pending'&&state.status!=='error'){
        const name=state.account?.name??state.account?.nickname
        accountStates[platform]={...label,authenticated:state.authenticated===true,
          ...(typeof name==='string'?{account:{name}}:{})}
      }
      return [platform,label]
    }))
    const [states,summary]=await Promise.all([summaries,snapshotPart(()=>activity?.overview?.(),pendingStatus,accountStates?100:4000)])
    return {platforms:Object.fromEntries(states),budget:summary?.budget??null,concurrency:summary?.concurrency??null,
      ...(summary===pendingStatus?{usage_pending:true}:{})}
  }
  const loadModuleCatalog=()=>moduleCatalog(store.getDocument('settings')?.value,workflow_module_status(),moduleControls.list())
  const profileRecords=()=>store.readSnapshot(()=>{
    const records={}
    for(const platform of ['main',...PLATFORMS]){
      try{records[platform]={own:profiles.ownProfile(platform),effective:profiles.resolve(platform)}}
      catch{records[platform]={own:null,effective:null,error:'当前平台尚未配置人设'}}
    }
    return records
  })
  const snapshot=async({compact=false,shell=false}={})=>{
    const documents={}
    for(const id of EDITABLE_DOCUMENTS){const row=store.getDocument(id);if(row)documents[id]=publicDocument(row)}
    const persona=profileRecords()
    const platformReads=(shell?[]:PLATFORMS).map(async platform=>{
      const service=platforms[platform]
      const status=service?.status?await snapshotPart(()=>service.status(),{status:'error',reason:'平台状态读取未完成，请稍后刷新'}):{status:'unavailable',message:'平台服务尚未就绪'}
      return [platform,status]
    })
    const [platformsReady,tasks,modules,installation,workflowControl,workflowTools]=await Promise.all([
      Promise.all(platformReads),shell?null:snapshotPart(compact?compactActivity:ownerActivity,{tasks:[],blocks:[],available:false}),
      loadModuleCatalog(),compact?null:installationStatus(false),
      !shell&&typeof workflow_control_status==='function'?snapshotPart(workflow_control_status,null):null,
      !shell&&typeof workflow_tools==='function'?snapshotPart(workflow_tools,null):null,
    ])
    const platformStatus=Object.fromEntries(platformsReady)
    const budget=tasks?.budget??null,mood=store.getDocument('mood')?.value.state??null
    let hormoneStatus=null
    try{if(!shell&&typeof hormone?.status==='function')hormoneStatus=hormone.status()}catch{hormoneStatus={available:false}}
    return {ok:true,version:3,schema_version:3,documents,profiles:persona,...(shell?{deferred:true}:{}),updates:{...updates.status(),installation},overview:{budget,mood,hormone:hormoneStatus,money_budget:tasks?.money_budget??null,platforms:platformStatus},activity:tasks,modules,
      ...(compact?{activity_details:false}:{}),
      ...(workflowControl?{workflow_control:store.readOnly?{...workflowControl,editable:false}:workflowControl}:{}),
      ...(Array.isArray(workflowTools)?{workflow_tools:workflowTools}:{}),
      capabilities:{documents:!store.readOnly,profiles:!store.readOnly,qq_main_persona:!store.readOnly&&typeof profiles.setQQMainFollow==='function',
        rounds:Object.fromEntries(['bilibili','tieba'].map(platform=>[platform,!!activity?.runOneRound&&!store.readOnly&&activity?.canRunRound?.(platform)!==false])),
        reply_learning:!!reply_learning&&!store.readOnly,dialogue_style_preview:typeof dialogue_style_preview==='function'&&!store.readOnly,workflow_trace:typeof workflow_trace==='function',
        memory:true,diary:true,update_check:true,update_install:compact?updateAllowed():installation.status!=='unavailable',persona_export:!!persona_export,tieba_diagnostics:!!tieba_diagnostics,daily_report:true,people:typeof people==='function',people_detail:typeof people_detail==='function',people_source:typeof people_source==='function',people_summary:typeof people_summarize==='function'&&!store.readOnly&&people_summary_enabled()===true,portability:!!portability,learning:{items:typeof learning_loop?.list==='function',manage:typeof learning_loop?.manage==='function'&&!store.readOnly,consolidate:typeof consolidate_learning==='function'&&!store.readOnly},
        authentication:Object.fromEntries(PLATFORMS.map(p=>[p,!!platforms[p]?.login&&!store.readOnly])),platform_actions:{bilibili:{check_inbox:!!platforms.bilibili?.checkInbox&&!store.readOnly,reconcile_today:!!platforms.bilibili?.reconcileToday&&!store.readOnly},tieba:{atmosphere:typeof tieba_atmosphere?.list==='function',check_inbox:!!platforms.tieba?.checkInbox&&!store.readOnly,inspect_page:!!platforms.tieba?.inspectPage&&!store.readOnly,check_private:!!platforms.tieba?.checkPrivate&&!store.readOnly,direct_video_upload:platforms.tieba?.directVideo===true&&!store.readOnly,open_video_browser:typeof platforms.tieba?.openVideoBrowser==='function'&&!store.readOnly}}}}
  }
  const handlers=new Map(),route=(method,path,handler)=>handlers.set(method+' '+NATIVE_ADMIN_BASE+path,handler)
  route('GET','/snapshot',async(_req,url)=>{
    const received=Date.now()
    const compact=url.searchParams.get('compact')==='1',view=url.searchParams.get('view')
    if(compact&&view==='home'){
      const accountStates={}
      const [shell,overview]=await Promise.all([snapshot({compact:true,shell:true}),homeOverview(accountStates)])
      return {...shell,overview:{...shell.overview,platforms:accountStates},home_summary:overview,
        timing:{received_at:received,service_ms:Math.max(0,Date.now()-received)}}
    }
    return snapshot({compact,shell:compact&&view==='shell'})
  })
  route('GET','/panel-part',async(_req,url)=>{
    const name=url.searchParams.get('name')
    if(name==='overview')return {ok:true,overview:await homeOverview()}
    if(PLATFORMS.includes(name))return {ok:true,platform:name,state:await readPlatformStatus(name)??{status:'unavailable'}}
    if(name==='hormone')return {ok:true,hormone:await hormone?.status?.()??null}
    if(name==='workflow'){const control=await workflow_control_status?.();return {ok:true,workflow_control:control&&store.readOnly?{...control,editable:false}:control??null,workflow_tools:await workflow_tools?.()??[]}}
    throw new Error('无法识别的面板数据')
  })
  route('GET','/profiles',()=>({ok:true,profiles:profileRecords()}))
  route('POST','/modules',async(req,url)=>{
    if(url.search)throw new Error('模块操作请通过请求内容提交')
    const body=await readBody(req);allowedKeys(body,['id','operation','expected_revision'])
    const result=moduleControls.change(body)
    if(result.changed)await on_change?.({module_id:body.id,document_id:result.document_id,operation:body.operation})
    return {ok:true,modules:loadModuleCatalog()}
  })
  route('POST','/workflow-controls',async(req,url)=>{
    if(url.search)throw new Error('工作流开关请通过请求内容提交')
    const body=await readBody(req);allowedKeys(body,['expected_revision','key','enabled']);revision(body.expected_revision)
    if(!WORKFLOW_CONTROL_KEYS.includes(body.key)||typeof body.enabled!=='boolean'||body.key==='origin_reminder'&&body.enabled)throw new Error('工作流开关参数无效')
    if(typeof configure_workflow_control!=='function')throw unavailable('工作流设置尚未就绪')
    return {ok:true,workflow_control:await configure_workflow_control(body)}
  })
  route('GET','/workflow-trace',async(_req,url)=>{
    const query=Object.fromEntries(url.searchParams)
    allowedKeys(query,['platform','limit','cursor'])
    if(url.searchParams.size!==Object.keys(query).length)throw new Error('任务追踪查询含重复字段')
    const {platform,limit:rawLimit='20',cursor}=query,limit=Number(rawLimit)
    if(platform!==undefined&&!WORKFLOW_TRACE_PLATFORMS.includes(platform))throw new Error('任务追踪平台无效')
    if(!/^[1-9]\d?$/.test(rawLimit)||limit>50)throw new Error('任务追踪每页须为 1 至 50 条')
    if(cursor!==undefined&&!/^event:[a-f0-9]{64}$/.test(cursor))throw new Error('任务追踪游标无效')
    if(typeof workflow_trace!=='function')throw unavailable('任务追踪尚未就绪')
    const {items,next_cursor=null}=await workflow_trace({platform,limit,cursor})
    return {ok:true,items,next_cursor}
  })
  route('GET','/media/gallery',(_req,url)=>{
    const query=Object.fromEntries(url.searchParams)
    allowedKeys(query,['limit','cursor','kind','page'])
    if(!expression_library?.gallery)throw unavailable('图库尚未就绪')
    const {limit,cursor,kind,page}=query
    if(page!==undefined&&!/^[1-9]\d*$/.test(page))throw new Error('图库页码无效')
    return {ok:true,...expression_library.gallery({limit:limit===undefined?undefined:Number(limit),cursor,kind,page:page===undefined?undefined:Number(page)})}
  })
  route('GET','/media/gallery/preview',async(_req,url)=>{
    const query=Object.fromEntries(url.searchParams)
    allowedKeys(query,['id'])
    if(!expression_library?.galleryPreview)throw unavailable('图库尚未就绪')
    return {ok:true,...await expression_library.galleryPreview(query.id)}
  })
  route('GET','/school',async()=>{if(!school)throw unavailable('托儿所尚未就绪');return {ok:true,...await school.status()}})
  route('POST','/school',async req=>{
    const body=await readBody(req);allowedKeys(body,body.operation==='configure'?['operation','enabled','interval_seconds']:['operation'])
    if(!school)throw unavailable('托儿所尚未就绪')
    if(body.operation==='enroll')return {ok:true,...await school.enroll()}
    if(body.operation==='configure')return {ok:true,...await school.saveSettings({enabled:body.enabled,interval_seconds:body.interval_seconds})}
    if(body.operation==='enable')return {ok:true,...await school.enable()}
    if(body.operation==='run')return {ok:true,...await school.runNow()}
    throw Error('托儿所操作无效')
  })
  route('GET','/model/default',()=>{
    if(!model_default)throw unavailable('普通对话模型配置尚未就绪')
    return {ok:true,...model_default.status()}
  })
  route('POST','/updates/check',async(req)=>{const body=await readBody(req);allowedKeys(body,[]);return {ok:true,...await updates.check()}})
  route('GET','/updates/install',async()=>({ok:true,...await installationStatus(true)}))
  route('POST','/updates/install',async req=>{
    let owner=false
    try{owner=localConnection()?.admit?.(req)?.peer?.principal?.kind==='owner'}catch{}
    if(!owner)throw Object.assign(new Error('版本安装需要 DSH 本机主人授权'),{httpStatus:403})
    if(!updateAllowed())return {ok:true,...await installationStatus(true)}
    const body=await readBody(req);allowedKeys(body,['expected_version'])
    return {ok:true,...await installer.install(body.expected_version)}
  })
  route('POST','/persona/export',async req=>{const body=await readBody(req);allowedKeys(body,['kind','platform','version_id','bar','format']);if(!persona_export)throw unavailable('导出尚未就绪');return {ok:true,...persona_export.export(body,ownerContext)}})
  route('POST','/persona/dialogue-style-preview',async req=>{
    const body=await readBody(req);allowedKeys(body,['text','mode','sample_count'])
    if(typeof dialogue_style_preview!=='function'||store.readOnly)throw unavailable('对白口吻分析尚未就绪')
    return {ok:true,...await dialogue_style_preview(body.text,{mode:body.mode,sample_count:body.sample_count})}
  })
  route('POST','/tieba/local-ignore',async req=>{
    const body=await readBody(req)
    allowedKeys(body,['actor_uid','operation','expected_revision']);revision(body.expected_revision)
    if(typeof assert_tieba_mutable!=='function')throw unavailable('本地忽略设置尚未就绪')
    assert_tieba_mutable()
    const {document,cancelled}=updateTiebaLocalIgnore(store,body)
    await on_change?.({document_id:document.id,type:document.type,revision:document.revision})
    return {ok:true,document:publicDocument(document),cancelled}
  })
  route('GET','/tieba/blacklist',()=>({ok:true,...inspectTiebaBlacklist(store)}))
  route('POST','/tieba/blacklist',async req=>{
    const body=await readBody(req)
    if(typeof assert_tieba_mutable!=='function')throw unavailable('贴吧黑名单写入尚未就绪')
    assert_tieba_mutable()
    if(body.operation==='mode'){
      allowedKeys(body,['operation','mode'])
      if(!['off','confirm','auto'].includes(body.mode))throw Error('请选择有效的贴吧拉黑模式')
      store.transaction(()=>{
        const id=store.getDocument('settings')?.value.platform_document_ids?.tieba??'tieba',doc=store.getDocument(id)
        store.putDocument({id,type:doc.type,expected_revision:doc.revision,value:{...doc.value,tieba:{...doc.value.tieba,blacklist_mode:body.mode}}})
      })
    }else{
      allowedKeys(body,['operation','id','expected_revision']);revision(body.expected_revision)
      if(typeof review_tieba_blacklist!=='function')throw unavailable('贴吧官方黑名单尚未就绪')
      await review_tieba_blacklist(body)
    }
    return {ok:true,...inspectTiebaBlacklist(store)}
  })
  route('GET','/tieba/moderation',(_req,url)=>{
    const query=Object.fromEntries(url.searchParams);allowedKeys(query,['view'])
    if(query.view===undefined)throw Object.assign(new Error('吧务设置已移至「欧鲸鲸 → 平台 → 贴吧 → 贴吧-吧务管理」'),{httpStatus:409})
    if(query.view!=='platform')throw Error('未知的贴吧吧务设置入口')
    return {ok:true,...(moderationActive()?tieba_moderation.list():{available:false,operations:[],actions:[]})}
  })
  route('POST','/tieba/moderation/forums',async req=>{
    const input=await readBody(req);allowedKeys(input,['refresh'])
    if(input.refresh!==undefined&&typeof input.refresh!=='boolean')throw Error('刷新参数无效')
    requireModeration()
    return {ok:true,...tieba_moderation.discoverForums(input)}
  })
  route('POST','/tieba/moderation/mode',async req=>{
    const input=await readBody(req);allowedKeys(input,['mode'])
    requireModeration()
    tieba_moderation.setMode(input.mode)
    return {ok:true,mode:tieba_moderation.mode()}
  })
  route('GET','/tieba/moderation/rules',(_req,url)=>{
    const query=Object.fromEntries(url.searchParams);allowedKeys(query,['bar']);if(!query.bar)throw Error('请填写吧名')
    return {ok:true,document:moderationActive()?tieba_moderation.rules(query.bar):null}
  })
  route('POST','/tieba/moderation/rules',async req=>{
    const input=await readBody(req)
    if(input.operation==='fetch'){
      allowedKeys(input,['operation','bar','thread_id']);requireModeration();return {ok:true,...await tieba_moderation.fetchRules(input)}
    }
    allowedKeys(input,['operation','bar','text','thread_id','expected_revision']);revision(input.expected_revision)
    if(input.operation!=='save')throw Error('请选择读取或保存吧规')
    requireModeration()
    return {ok:true,document:await tieba_moderation.saveRules(input)}
  })
  route('POST','/tieba/moderation/reject',async req=>{
    const input=await readBody(req);allowedKeys(input,['id','expected_revision']);revision(input.expected_revision)
    requireModeration()
    return {ok:true,action:tieba_moderation.reject(input)}
  })
  route('POST','/tieba/moderation/preview',async req=>{
    const input=await readBody(req)
    allowedKeys(input,['operation','bar','thread_id','post_id','sub_reply_id','user_uid','portrait','days','reason','page','from_tab_id','to_tab_id'])
    requireModeration()
    return {ok:true,action:await tieba_moderation.preview(input)}
  })
  route('POST','/tieba/moderation/execute',async req=>{
    const input=await readBody(req);allowedKeys(input,['id','expected_revision','confirmed']);revision(input.expected_revision)
    if(input.confirmed!==true)throw Error('请核对预览后确认执行')
    requireModeration()
    return {ok:true,action:await tieba_moderation.execute(input)}
  })
  route('POST','/tieba/reconcile-publication',async req=>{const body=await readBody(req);allowedKeys(body,['action_id','post_id','thread_id']);if(!reconcile_publication)throw unavailable('核验发表尚未就绪');return {ok:true,...await reconcile_publication(body,ownerContext)}})
  route('POST','/tieba/diagnostics',async req=>{const body=await readBody(req);allowedKeys(body,[]);if(!tieba_diagnostics)throw unavailable('自检尚未就绪');return {ok:true,...await tieba_diagnostics.check({},ownerContext)}})
  route('POST','/activity/report',async req=>{const body=await readBody(req);allowedKeys(body,['date','platform']);return {ok:true,...nativeOwnerDailyReport(store,body,ownerContext)}})
  route('GET','/activity',async(_req,url)=>url.searchParams.get('compact')==='1'
    ?{ok:true,activity_details:false,...await compactActivity()}
    :{ok:true,...await ownerActivity()})
  route('POST','/profiles/qq/follow-main',async req=>{
    if(store.readOnly||typeof profiles.setQQMainFollow!=='function')throw unavailable('QQ 人设切换暂不可用')
    const result=profiles.setQQMainFollow(await readBody(req),ownerContext)
    if(result.changed)await on_change?.({profile_id:result.profile.id,platform:'qq',document_id:'qq',revision:result.document.revision})
    return {ok:true,profiles:profileRecords(),profile:result.profile,effective:result.effective,document:publicDocument(result.document),
      message:result.effective.follow_main?'QQ 已启用主人设':'QQ 已切换到独立人设'}
  })
  route('GET','/tieba/atmosphere',async(_req,url)=>{
    if([...url.searchParams.keys()].some(key=>key!=='bar'))throw new Error('吧内参考查询含未知字段')
    if(!tieba_atmosphere?.list||!tieba_atmosphere?.profile)throw unavailable('吧内参考暂时无法读取')
    const bar=url.searchParams.get('bar')
    if(bar!==null){const value=tieba_atmosphere.profile({bar}),{sources,...summary}=value,samples=value.samples.slice(0,4).map(row=>({thread_id:row.thread_id,author_uid:row.author_uid,scene:row.scene,text:(()=>{let end=Math.min(240,row.text.length);if(end>0&&/[\uD800-\uDBFF]/.test(row.text[end-1])&&/[\uDC00-\uDFFF]/.test(row.text[end]??''))end--;return row.text.slice(0,end)})(),evidence_id:row.evidence_id,ref:value.sources.find(source=>source.evidence_id===row.evidence_id)?.ref??''}));return {ok:true,...summary,samples}}
    return {ok:true,...(tieba_corpus?{corpus:tieba_corpus.stats()}:{}),items:tieba_atmosphere.list().items.slice(0,50).map(({sources,...row})=>row)}
  })
  for(const id of EDITABLE_DOCUMENTS)route('POST','/documents/'+id,async(req)=>{
    const body=await readBody(req);allowedKeys(body,['expected_revision','patch']);revision(body.expected_revision)
    const old=store.getDocument(id);if(!old)throw new Error('该项设置尚未初始化')
    if(!isPlainObject(body.patch)||!Object.keys(body.patch).length)throw new Error('没有需要保存的改动')
    if(old.type==='platform_settings'&&channelModuleIds.includes(old.value.platform)&&Object.hasOwn(body.patch,'enabled'))
      throw new Error('请在模块管理中安装或卸载此平台')
    // Identities, account bindings and physical resources have dedicated flows.
    const protectedFields=['account_entity_id','owner_entity_id','self_profile_id','default_persona_id','platform_document_ids',
      'activity_document_id','mood_document_id','speech_document_id','learning_document_id']
    if(Object.keys(body.patch).some(k=>protectedFields.includes(k))||id==='mood'&&Object.hasOwn(body.patch,'state'))throw new Error('请在对应的人设或账号入口修改此项')
    if(id==='hormone'&&Object.keys(body.patch).some(key=>!['enabled','mode','policy'].includes(key)))throw new Error('精力和压力只能由真实活动变化，不能直接改写当前状态')
    if(id==='learning'&&Object.hasOwn(body.patch,'active_revision')||id==='learning-loop'&&Object.keys(body.patch).some(key=>!['enabled','policy'].includes(key)))throw new Error('学习版本、来源和使用记录由实际学习过程维护，不能通过设置改写')
    if(id==='qq'&&Object.hasOwn(body.patch.qq??{},'relationships'))throw new Error('QQ亲疏由欧鲸鲸自主决定，不能通过设置指定名单')
    if(id==='qq'&&Object.hasOwn(body.patch.qq?.conversation??{},'workspace_id'))throw new Error('QQ 会话统一使用「欧鲸鲸的家」')
    const value=merge(old.value,body.patch)
    if(id==='tieba')syncTiebaBarSelections(value.tieba,body.patch.tieba)
    const document=store.putDocument({id,type:old.type,value,expected_revision:body.expected_revision})
    const effect=await on_change?.({document_id:id,type:old.type,revision:document.revision})
    return {ok:true,document:publicDocument(document),restart_required:effect?.restart_required===true,message:effect?.message||'已保存'}
  })
  for(const platform of ['main',...PLATFORMS]){
    route('POST','/profiles/'+platform,async(req)=>{
      const body=await readBody(req),result=profiles.save(platform,body,{owner_authorized:true})
      if(result.changed)await on_change?.({profile_id:result.profile.id,platform})
      return {ok:true,profiles:profileRecords(),profile:result.profile,changed:result.changed,message:result.changed?'人设已保存，下次生成生效':'人设没有变化'}
    })
    route('GET','/profiles/'+platform+'/versions',()=>{
      const own=profiles.ownProfile(platform)
      const versions=store.listPersonaVersions(own.id,{limit:20}).map(({id,version,reason,created_at})=>({id,version,reason,created_at}))
      return {ok:true,versions}
    })
    route('POST','/profiles/'+platform+'/restore',async(req)=>{
      const body=await readBody(req),result=profiles.restoreBehavior(platform,body,{owner_authorized:true})
      if(result.changed)await on_change?.({profile_id:result.profile.id,platform})
      return {ok:true,profiles:profileRecords(),profile:result.profile,changed:result.changed}
    })
  }
  route('POST','/rounds',async(req)=>{
    const body=await readBody(req);allowedKeys(body,['platform','read_per_round','reply_per_round','bar']);if(!['bilibili','tieba'].includes(body.platform))throw new Error('请选择B站或贴吧')
    if(!activity?.runOneRound)throw unavailable('活动执行器尚未就绪')
    const result=await activity.runOneRound(body.platform,{trigger:'manual',...(body.read_per_round===undefined?{}:{read_per_round:body.read_per_round}),...(body.reply_per_round===undefined?{}:{reply_per_round:body.reply_per_round}),...(body.bar===undefined?{}:{bar:body.bar})})
    const task=result.task??result
    return {ok:true,...result,task,duplicate:result.duplicate===true}
  })
  route('GET','/qq-affinities',async()=>{if(typeof affinities!=='function')throw unavailable('自主相处判断尚未就绪');return {ok:true,decider:'companion',editable:false,items:await affinities()}})
  route('GET','/people',async(_req,url)=>{
    if(typeof people!=='function')throw unavailable('熟人索引尚未就绪')
    return {ok:true,items:await people({query:url.searchParams.get('query')??'',platform:url.searchParams.get('platform')||undefined})}
  })
  route('GET','/people/detail',async(_req,url)=>{
    if(typeof people_detail!=='function')throw unavailable('熟人详情尚未就绪')
    if([...url.searchParams.keys()].some(key=>!['entity_id','event_limit'].includes(key)))throw new Error('熟人详情查询含未知字段')
    const entity_id=url.searchParams.get('entity_id'),rawLimit=url.searchParams.get('event_limit')
    if(typeof entity_id!=='string'||!entity_id||entity_id.length>160||/[\0\r\n]/.test(entity_id)||rawLimit!==null&&(!/^[1-9]\d?$/.test(rawLimit)||Number(rawLimit)>10))throw new Error('熟人详情查询无效')
    return {ok:true,...await people_detail({entity_id,...(rawLimit===null?{}:{event_limit:Number(rawLimit)})},ownerContext)}
  })
  route('POST','/people/summarize',async req=>{
    const body=await readBody(req);allowedKeys(body,['entity_id','force'])
    if(typeof people_summarize!=='function'||store.readOnly||people_summary_enabled()!==true)throw unavailable('人物总结当前不可用，已有总结仍可查看')
    if(typeof body.entity_id!=='string'||!body.entity_id||body.entity_id.length>160||/[\0\r\n]/.test(body.entity_id)||body.force!==undefined&&typeof body.force!=='boolean')throw new Error('人物总结请求无效')
    return {ok:true,...await people_summarize(body,ownerContext)}
  })
  route('GET','/people/source',async(_req,url)=>{
    if(typeof people_source!=='function')throw unavailable('熟人依据暂时无法读取')
    if([...url.searchParams.keys()].some(key=>!['entity_id','kind','id','offset','max_chars'].includes(key)))throw new Error('熟人依据查询含未知字段')
    const input=Object.fromEntries(['entity_id','kind','id'].map(key=>[key,url.searchParams.get(key)]))
    if(typeof input.entity_id!=='string'||!input.entity_id||input.entity_id.length>160||typeof input.id!=='string'||!input.id||input.id.length>256||/[\0\r\n]/.test(input.entity_id+input.id)||!['memory','evidence','journal'].includes(input.kind))throw new Error('熟人依据查询无效')
    for(const key of ['offset','max_chars']){const raw=url.searchParams.get(key);if(raw===null)continue;if(!/^\d{1,8}$/.test(raw))throw new Error('熟人依据分页无效');input[key]=Number(raw)}
    if(input.offset>10000000||input.max_chars!==undefined&&(input.max_chars<1||input.max_chars>1800))throw new Error('熟人依据分页无效')
    return {ok:true,...await people_source(input,ownerContext)}
  })
  route('GET','/diary',(_req,url)=>({ok:true,...diary.list({kind:url.searchParams.get('kind')??'public',
    ...(url.searchParams.get('platform')?{platform:url.searchParams.get('platform')}:{}),
    ...(url.searchParams.get('before')?{before:url.searchParams.get('before')}:{})},ownerContext)}))
  route('GET','/diary/status',()=>({ok:true,...diary.status(ownerContext)}))
  route('POST','/diary/write',async(req)=>{
    const body=await readBody(req);allowedKeys(body,['platform','kind','text','evidence_ids','idempotency_key'])
    return {ok:true,...diary.write(body,ownerContext)}
  })
  route('GET','/memory/search',(_req,url)=>{
    const query=url.searchParams.get('query')??'',mode=url.searchParams.get('mode')??'memory'
    if(!['memory','journal','pending'].includes(mode))throw new Error('不支持的记忆视图')
    const filter={query,limit:20,max_chars:1800}
    if(url.searchParams.get('platform'))filter.platform=url.searchParams.get('platform')
    let result=mode==='pending'?memory.pendingConflicts({limit:20,max_chars:1800},ownerContext)
      :mode==='journal'?memory.searchJournal(filter,ownerContext):memory.recall(filter,ownerContext)
    if(mode==='memory'&&!filter.platform&&typeof learning_loop?.searchMemory==='function'){
      const learned=learning_loop.searchMemory({query,limit:1,max_chars:360},ownerContext)
      if(learned.items.length){const lines=learned.items.map(item=>item.id+' '+item.label+'（'+item.status+'）：'+item.summary),budget=1800-lines.join('\n').length-1;result=memory.recall({...filter,max_chars:budget},ownerContext);result={...result,items:[...learned.items,...result.items],text:[lines.join('\n'),result.text].filter(Boolean).join('\n'),abstained:false,untrusted:true}}
    }
    return {ok:true,...result}
  })
  route('GET','/memory/read',(_req,url)=>{
    const id=url.searchParams.get('id'),offset=Number(url.searchParams.get('offset')??0)
    const input={id,offset,max_chars:1800}
    let detail=id?.startsWith('learning-card:')&&typeof learning_loop?.readMemory==='function'?learning_loop.readMemory(input,ownerContext):memory.readEntry(input,ownerContext)
    if(!detail.found)detail=memory.readEvidence(input,ownerContext)
    if(!detail.found){const event=store.getJournalEvent(id);if(event&&event.visibility!=='secret'){
      const text=event.text, end=Math.min(text.length,offset+1800)
      if(!Number.isSafeInteger(offset)||offset<0||offset>text.length)throw new Error('分页位置无效')
      detail={...event,found:true,text:text.slice(offset,end),offset,total_chars:text.length,next_offset:end<text.length?end:null,untrusted:true}
    }}
    return {ok:true,detail}
  })
  route('POST','/memory/forget',async(req)=>{
    const body=await readBody(req);allowedKeys(body,['id','mode','reason']);return {ok:true,...memory.forget(body,ownerContext)}
  })
  route('POST','/memory/restore',async(req)=>{
    const body=await readBody(req);allowedKeys(body,['id','reason']);return {ok:true,...memory.restore(body,ownerContext)}
  })
  route('POST','/memory/consolidate',async(req)=>{
    const body=await readBody(req);allowedKeys(body,['query'])
    if(!activity?.enqueue)throw unavailable('记忆整理执行器尚未就绪')
    return {ok:true,...await activity.enqueue({platform:'bilibili',kind:'maintenance',trigger:'manual',target:{maintenance_kind:'memory',query:body.query??''},heavy:true,human:false})}
  })
  route('GET','/learning/items',async(_req,url)=>{
    if(typeof learning_loop?.list!=='function')throw unavailable('学过的表达暂时无法读取')
    if([...url.searchParams.keys()].some(key=>!['query','status','limit'].includes(key)))throw new Error('学习筛选包含不支持的字段')
    const query=url.searchParams.get('query')??'',status=url.searchParams.get('status')||undefined,limit=Number(url.searchParams.get('limit')??30)
    if(query.length>240||status&&!['trial','active','paused','retired'].includes(status)||!Number.isSafeInteger(limit)||limit<1||limit>100)throw new Error('学习筛选范围无效')
    const result=await learning_loop.list({query,...(status?{status}:{}),limit},ownerContext)
    if(!Array.isArray(result?.items))throw unavailable('学习记录尚未返回有效列表')
    const statusResult=typeof learning_loop.status==='function'?await learning_loop.status(ownerContext):null
    return {ok:true,...result,...(statusResult?{summary:{enabled:statusResult.enabled,counts:statusResult.counts,revision:statusResult.revision,pending_sources:statusResult.pending_sources}}:{})}
  })
  route('GET','/learning/status',async()=>{
    if(typeof learning_loop?.status!=='function')throw unavailable('学习状态暂时无法读取')
    const result=await learning_loop.status(ownerContext)
    return {ok:true,enabled:result.enabled,counts:result.counts,revision:result.revision,pending_sources:result.pending_sources}
  })
  route('GET','/learning/reply-likes',async(_req,url)=>{
    if(!reply_learning)throw unavailable('回复点赞暂时无法读取')
    if([...url.searchParams.keys()].some(key=>key!=='limit'))throw new Error('回复点赞筛选包含不支持的字段')
    const limit=Number(url.searchParams.get('limit')??30)
    if(!Number.isSafeInteger(limit)||limit<1||limit>100)throw new Error('回复点赞数量无效')
    return {ok:true,...reply_learning.list({limit},ownerContext)}
  })
  route('POST','/learning/reply-likes',async(req)=>{
    if(!reply_learning)throw unavailable('回复点赞功能暂时不可用')
    const body=await readBody(req)
    allowedKeys(body,['action_id','liked'])
    return {ok:true,...reply_learning.set(body,ownerContext)}
  })
  route('POST','/learning/reply-corrections',async(req)=>{
    if(!reply_learning)throw unavailable('回复纠正暂时不可用')
    const body=await readBody(req)
    allowedKeys(body,['action_id','correction'])
    return {ok:true,...reply_learning.setCorrection(body,ownerContext)}
  })
  route('GET','/learning/detail',async(_req,url)=>{
    if(typeof learning_loop?.detail!=='function')throw unavailable('学习应用记录暂时无法读取')
    if([...url.searchParams.keys()].some(key=>!['id','limit'].includes(key)))throw new Error('学习详情包含不支持的字段')
    const id=url.searchParams.get('id'),limit=Number(url.searchParams.get('limit')??10)
    if(typeof id!=='string'||!id||id.length>160||!Number.isSafeInteger(limit)||limit<1||limit>20)throw new Error('学习详情范围无效')
    return {ok:true,...await learning_loop.detail({id,limit},ownerContext)}
  })
  route('POST','/learning/consolidate',async(req)=>{
    const body=await readBody(req);allowedKeys(body,[])
    if(typeof consolidate_learning!=='function')throw unavailable('学习整理暂时无法启动')
    const result=await consolidate_learning()
    if(!isPlainObject(result))throw unavailable('学习整理尚未返回有效结果')
    return {ok:true,...result}
  })
  route('POST','/learning/manage',async(req)=>{
    const body=await readBody(req);allowedKeys(body,['id','operation','expected_revision','version']);revision(body.expected_revision)
    if(typeof body.id!=='string'||!body.id||body.id.length>160||!['pause','resume','rollback','retire'].includes(body.operation)||body.version!==undefined&&(!Number.isSafeInteger(body.version)||body.version<1||body.operation!=='rollback'))throw new Error('请选择有效学习项、操作和版本')
    if(typeof learning_loop?.manage!=='function')throw unavailable('学习项管理暂时无法使用')
    return {ok:true,...await learning_loop.manage(body,ownerContext)}
  })
  for(const platform of PLATFORMS)route('POST','/platforms/'+platform+'/login',async(req)=>{
    if(!platforms[platform]?.login)throw unavailable('该平台登录入口尚未接入')
    const body=await readBody(req);allowedKeys(body,platform==='qq'?['operation','login_id','provider','group_id']:['operation','login_id'])
    if(!['start','poll','cancel',...(platform==='qq'?['allow_group']:[])].includes(body.operation))throw new Error('登录操作无效')
    const result=await platforms[platform].login(body,{...ownerContext,local_settings:true})
    if(platform==='qq'&&result.configuration_changed)await on_change?.({platform,document_id:'qq'})
    return {ok:true,...result}
  })
  for(const[platform,operation,method]of [['bilibili','check-inbox','checkInbox'],['bilibili','reconcile-today','reconcileToday'],['tieba','check-inbox','checkInbox'],['tieba','inspect-page','inspectPage'],['tieba','check-private','checkPrivate'],['tieba','open-video-browser','openVideoBrowser']])route('POST','/platforms/'+platform+'/'+operation,async(req)=>{
    const service=platforms[platform]?.[method];if(typeof service!=='function')throw unavailable('当前实例尚未开放这个平台操作')
    const body=await readBody(req);allowedKeys(body,[]);return {ok:true,...await service(body,{...ownerContext,local_settings:true})}
  })
  route('POST','/platforms/tieba/credentials',async(req,url)=>{
    if(url.search)throw new Error('贴吧凭据只能放在本机专门请求正文中')
    if(!platforms.tieba?.login)throw unavailable('贴吧账号绑定入口尚未接入')
    let body;try{body=await readBody(req);allowedKeys(body,['cookie_header'])}catch{throw new Error('贴吧凭据请求无效，请使用专门的账号输入框')}
    if(typeof body.cookie_header!=='string'||!body.cookie_header||body.cookie_header.length>65536)throw new Error('请提供不超过65536字节的Cookie请求头')
    const result=await platforms.tieba.login({operation:'import_cookie',cookie_header:body.cookie_header},{...ownerContext,local_settings:true})
    if(result?.status!=='confirmed'||typeof result.account?.uid!=='string'||!/^\d+$/.test(result.account.uid)||typeof result.account.name!=='string')throw new Error('官方尚未确认账号绑定，原账号保持不变')
    await on_change?.({platform:'tieba',account_binding_changed:true})
    return {ok:true,platform:'tieba',status:'confirmed',authenticated:true,account:{uid:result.account.uid,name:result.account.name},verification_required:result.verification_required===true,paused_until:result.paused_until??null,automatic_resume:false}
  })
  route('POST','/platforms/tieba/resume',async(req,url)=>{
    if(url.search)throw new Error('请从本机账号区明确确认官方处理已完成')
    const body=await readBody(req);allowedKeys(body,['official_check_completed'])
    if(body.official_check_completed!==true)throw new Error('请先完成官方验证，再确认重新检查并恢复')
    if(!platforms.tieba?.resume)throw unavailable('贴吧人工恢复入口尚未接入')
    const result=await platforms.tieba.resume({official_check_completed:true},{...ownerContext,local_settings:true})
    if(result?.resumed!==true||result.old_actions_replayed!==false)throw new Error('官方状态尚未确认恢复，原动作保持原状态')
    await on_change?.({platform:'tieba',manual_verification_completed:true})
    return {ok:true,resumed:true,activity_unblocked:result.activity_unblocked===true,old_actions_replayed:false}
  })
  route('POST','/portability/export',async(req)=>{
    const body=await readBody(req);allowedKeys(body,['include_credentials'])
    if(typeof body.include_credentials!=='boolean')throw new Error('请选择是否包含登录状态')
    if(!portability?.exportBundle)throw unavailable('搬家导出尚未就绪')
    return {ok:true,...await portability.exportBundle(body)}
  })
  route('POST','/portability/import',async(req)=>{
    const body=await readBody(req);allowedKeys(body,['bundle_path','confirmed'])
    if(typeof body.bundle_path!=='string'||!body.bundle_path.trim()||body.confirmed!==true)throw new Error('请选择搬家包并确认恢复')
    if(!portability?.importBundle)throw unavailable('搬家导入尚未就绪')
    return {ok:true,...await portability.importBundle(body)}
  })
  const handle=async(req,res,forcedPath)=>{
    if(!nativeAdminRequestAllowed(req,typeof connection==='function'?connection():connection))return send(res,403,{ok:false,error:'请从本机设置页面访问'})
    let url;try{url=new URL(req.url||forcedPath||'/', 'http://localhost')}catch{return send(res,400,{ok:false,error:'请求地址无效'})}
    const pathname=forcedPath??url.pathname,key=req.method+' '+pathname,handler=handlers.get(key)
    if(!handler)return send(res,[...handlers.keys()].some(k=>k.endsWith(' '+pathname))?405:404,{ok:false,error:'此接口或请求方式不受支持'})
    if(req.method!=='GET'&&store.readOnly)return send(res,403,{ok:false,error:'当前实例为只读'})
    try{
      const result=await handler(req,url)
      if(req.method==='POST')statusReads.clear()
      send(res,200,result)
    }catch(error){const conflict=/版本冲突/.test(error.message)
      send(res,conflict?409:error.httpStatus??400,{ok:false,error:String(error.message||'操作失败').slice(0,180),...(conflict?{conflict:true}:{})})}
  }
  return {handle,snapshot,paths:[...new Set([...handlers.keys()].map(key=>key.slice(key.indexOf(' ')+1)))]}
}

export function installNativeAdminApi(ctx,options){
  const routes=createNativeAdminApi({...options,connection:options?.connection??(()=>{try{return ctx.get?.('connection')??ctx.connection}catch{return undefined}})})
  let mounted=false,timer;const disposers=[]
  const mount=()=>{if(mounted)return;let server;try{server=ctx.get?.('webServer')??ctx.webServer}catch{return}
    if(!server?.register)return
    for(const path of routes.paths)disposers.push(server.register({kind:'exact',path,handler:(req,res)=>routes.handle(req,res,path)}))
    mounted=true;clearInterval(timer)
  }
  const dispose=()=>{clearInterval(timer);for(const off of disposers.reverse())off?.()}
  const install=()=>{mount();if(!mounted){timer=setInterval(mount,500);timer.unref?.()}return dispose}
  if(ctx.effect)ctx.effect(install,'companion-native:settings');else install()
  return {routes,dispose}
}
