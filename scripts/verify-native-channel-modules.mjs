import assert from 'node:assert/strict'
import {createHash} from 'node:crypto'
import {mkdirSync,mkdtempSync,realpathSync,rmSync} from 'node:fs'
import {tmpdir} from 'node:os'
import {join} from 'node:path'
import {Readable} from 'node:stream'
import {createNativeAdminApi,NATIVE_ADMIN_BASE} from '../native/admin-api.mjs'
import {openNativeInstallation} from '../native/bootstrap.mjs'
import {NativeChannelModules,nativeModuleEnabled,nativeModuleInstalled,optionalModuleIds,previousTiebaModerationStatus} from '../native/channel-modules.mjs'
import {createNativeCore} from '../native/core.mjs'
import {initNativeDefaults} from '../native/defaults.mjs'
import {NativeStore} from '../native/store.mjs'
import {createTiebaModerationProvider} from '../packages/dsh-tieba-moderation/index.js'
import {createNativeCoreSdkFixture} from './fixtures/native-core-sdk.mjs'

const root=mkdtempSync(join(realpathSync(tmpdir()),'native-optional-modules-'))
const clock=()=>Date.parse('2026-11-20T05:00:00Z')
const stores=[]
let core,fixture,leaseOwner,network=0,starts=0,stops=0
const localOwner={platform:'harness',owner_authorized:true,can_manage:true,source_scope:'user:fixture'}
const get={method:'GET'}
const moderation='tieba_moderation'
const moderationPath='/tieba/moderation?view=platform'

async function request(api,path,{method='GET',body,remote='127.0.0.1'}={}){
  const req=Readable.from(body===undefined?[]:[Buffer.from(JSON.stringify(body))])
  Object.assign(req,{method,url:NATIVE_ADMIN_BASE+path,headers:{host:'localhost:9876',origin:'http://localhost:9876',
    ...(body===undefined?{}:{'content-type':'application/json'})},socket:{remoteAddress:remote}})
  const res={writeHead(status){this.status=status},end(text){this.body=JSON.parse(text)}}
  await api.handle(req,res)
  return res
}

function patch(store,id,update){
  const row=store.getDocument(id)
  return store.putDocument({id,type:row.type,expected_revision:row.revision,value:update(structuredClone(row.value))})
}

const pause=async()=>await Promise.allSettled([...core.running])
const row=(response,id)=>response.body.modules.find(item=>item.id===id)
const moduleState=async(api,id)=>row(await request(api,'/snapshot',get),id)
function operate(api,id,operation,current,extra={}){
  return request(api,'/modules',{method:'POST',body:{id,operation,expected_revision:current.revision},...extra})
}
async function expect(module,id,operation,current,status,changes){
  const res=await operate(module,id,operation,current)
  assert.equal(res.status,status,JSON.stringify(res.body))
  if(changes)assert.equal(row(res,id).status,changes)
  return res
}

try{
  const dshHome=join(root,'dsh')
  mkdirSync(dshHome,{mode:0o700})
  const installation=await openNativeInstallation({dsh_home:dshHome})
  const {store}=installation
  stores.push(store)
  const def=new NativeChannelModules({store}).list()
  assert.deepEqual(def.map(item=>item.id),optionalModuleIds)
  assert.ok(def.every(item=>item.kind==='managed'&&item.status==='not_installed'&&!item.enabled))
  patch(store,'qq',value=>({...value,qq:{...value.qq,transport:{...value.qq.transport,mode:'forward'}}}))
  const legacy=new NativeStore({file:join(root,'legacy','native.sqlite'),create:true,now:clock})
  stores.push(legacy);initNativeDefaults(legacy)
  patch(legacy,'tieba',value=>({...value,enabled:true,credential_ref:'fixture-only-legacy'}))
  const legacyBefore=legacy.listDocuments({limit:1000})
  const legacyCatalog=new NativeChannelModules({store:legacy}).list()
  assert.equal(legacyCatalog.find(item=>item.id==='appearance').status,'enabled')
  assert.equal(legacyCatalog.find(item=>item.id==='tieba').status,'enabled')
  assert.deepEqual(legacy.listDocuments({limit:1000}),legacyBefore)

  async function start({database=store,runtime=installation.runtime,addons,audit_only=false,legacyService}={}){
    fixture=createNativeCoreSdkFixture()
    if(addons)fixture.ctx.pluginManager={listBundles:addons}
    if(legacyService)fixture.ctx.companionTiebaModeration=legacyService
    core=createNativeCore(fixture.ctx,{store:database,sdk:fixture.sdk,runtime_root:runtime,audit_only,schedule:false,
      fetcher:async()=>{network++;throw new Error('模块验证禁止真实网络')},
      qq_connection_factory:()=>({connected:false,
        async start(){starts++;this.connected=true},
        async stop(){stops++;this.connected=false},
        async call(action){assert.equal(action,'get_login_info');return {status:'ok',data:{user_id:'900000002',nickname:'合成QQ'}}},
      })})
    await core.start();await pause()
    return core.admin.routes
  }
  async function stop(){
    await core.close();core=null;fixture.dispose();fixture=null
  }
  const legacyPaused=new NativeStore({file:join(root,'legacy-paused','native.sqlite'),create:true,now:clock})
  stores.push(legacyPaused);initNativeDefaults(legacyPaused)
  const beforePausedQQ=patch(legacyPaused,'qq',value=>({...value,enabled:true,credential_ref:'fixture-retained-paused-qq'}))
  const writeLegacySelection=(id,enabled)=>{
    legacyPaused.appendJournalEvent({event_key:'optional-module:'+id+':1',event_type:'log',platform:'harness',
      visibility:'owner',direction:'internal',status:'recorded',source_type:'native_optional_module',source_at:clock(),
      text:'',metadata:{installed:true,enabled,revision:1}})
  }
  writeLegacySelection('qq',false)
  writeLegacySelection('appearance',false)
  writeLegacySelection('bilibili',true)
  const selectionLog=()=>legacyPaused.db.prepare("SELECT event_key,metadata_json FROM journal_events WHERE source_type='native_optional_module' ORDER BY rowid").all()
  const priorSelections=selectionLog()
  const pausedApi=await start({database:legacyPaused,runtime:join(root,'legacy-paused-runtime')})
  for(const id of ['qq','appearance','bilibili']){
    const removed=await moduleState(pausedApi,id)
    assert.equal(removed.status,'not_installed')
    assert.equal(removed.installed,false)
    assert.equal(removed.enabled,false)
    assert.equal(nativeModuleInstalled(legacyPaused,id),false)
  }
  assert.equal(starts,0,'upgrade does not connect a formerly paused account')
  assert.deepEqual(selectionLog(),priorSelections,'historical journal rows are interpreted without rewriting them')
  assert.deepEqual(legacyPaused.getDocument('qq'),beforePausedQQ,'a legacy pause does not rewrite existing account state')
  await stop()
  const inventory=(enabled,extra={})=>[{name:'dsh-tieba-moderation',availability:'profile',enabled,...extra}]
  assert.equal(previousTiebaModerationStatus(inventory(true,{availability:'missing'})),null)
  assert.equal(previousTiebaModerationStatus(inventory(true,{error:{code:'not-a-bundle'}})),null)
  const legacyService=createTiebaModerationProvider()
  for(const enabled of [false,true]){
    const database=enabled?new NativeStore({file:join(root,'legacy-enabled','native.sqlite'),create:true,now:clock}):legacy
    if(enabled){
      stores.push(database);initNativeDefaults(database)
      patch(database,'tieba',value=>({...value,enabled:true}))
    }
    const config={database,runtime:join(root,'legacy-runtime-'+String(enabled))}
    let inventoryReads=0
    const addons=async()=>{inventoryReads++;return inventory(enabled)}
    let legacyApi=await start({...config,addons,legacyService,audit_only:true})
    assert.equal((await moduleState(legacyApi,moderation)).status,'not_installed')
    assert.equal(inventoryReads,0,'audit startup does not probe or adopt the old addon')
    await stop()
    legacyApi=await start({...config,addons,legacyService})
    const adopted=await moduleState(legacyApi,moderation)
    assert.equal(adopted.status,enabled?'enabled':'not_installed','selected state wins even while the previous service is still loaded')
    assert.equal(adopted.revision,enabled?2:1)
    assert.equal((await request(legacyApi,moderationPath)).body.available,enabled)
    await stop()
    legacyApi=await start({...config,addons:async()=>{inventoryReads++;return []}})
    assert.deepEqual(await moduleState(legacyApi,moderation),adopted,'migrated state survives removing the old addon')
    assert.equal(inventoryReads,1,'the old inventory is checked only during adoption')
    await stop()
  }
  const lateDatabase=new NativeStore({file:join(root,'late-legacy','native.sqlite'),create:true,now:clock})
  stores.push(lateDatabase);initNativeDefaults(lateDatabase)
  let lateInventoryReads=0,nonLeaderInventoryReads=0
  const lateApi=await start({database:lateDatabase,runtime:join(root,'late-runtime'),addons:async()=>{lateInventoryReads++;return []}})
  leaseOwner={core,fixture}
  assert.equal(core.leader,true)
  assert.equal((await moduleState(lateApi,moderation)).status,'not_installed')
  await start({database:lateDatabase,runtime:join(root,'other-runtime'),addons:async()=>{nonLeaderInventoryReads++;return inventory(false)}})
  assert.equal(core.leader,false)
  assert.equal(nonLeaderInventoryReads,0,'another profile sharing the data cannot adopt while the owner holds the lease')
  await stop()
  core=leaseOwner.core;fixture=leaseOwner.fixture;leaseOwner=null
  fixture.ctx.companionTiebaModeration=legacyService
  await core.pulse();await pause()
  const lateChild=await moduleState(lateApi,moderation)
  assert.equal(lateChild.status,'enabled')
  assert.equal(lateChild.active,false,'migration preserves selection while the installed parent is paused')
  assert.equal(lateInventoryReads,1,'a late standalone provider is recognized without reading inventory again')
  await stop()
  let freshInventoryReads=0
  let api=await start({addons:async()=>{freshInventoryReads++;return inventory(true)},legacyService})
  assert.equal(freshInventoryReads,0,'fresh opt-in suppresses passive discovery')
  const ownerRoom=(await fixture.ctx.agents.create({sessionId:'module-surface-fixture',
    meta:{cwd:core.homeWorkspacePath}})).agent
  const readSchema=async()=>JSON.stringify((await fixture.ctx.systemPrompt.assemble(ownerRoom)).tools.find(tool=>tool.name==='companion_read')?.parameters)
  assert.equal(starts,0)
  assert.doesNotMatch(await readSchema(),/"qq"|"tieba"|"bilibili"/)
  const firstQQ=await moduleState(api,'qq')
  assert.equal((await operate(api,'qq','install',firstQQ,{remote:'192.0.2.3'})).status,403)
  for(const operation of ['enable','disable'])await expect(api,'qq',operation,firstQQ,400)
  const installedQQ=row(await expect(api,'qq','install',firstQQ,200,'enabled'),'qq')
  assert.equal(installedQQ.installed,true)
  assert.equal(installedQQ.enabled,true)
  assert.equal(installedQQ.active,true)
  assert.equal((await request(api,'/snapshot')).body.capabilities.authentication.qq,true)
  await expect(api,'qq','install',firstQQ,409)
  const sameQQ=row(await expect(api,'qq','install',installedQQ,200,'enabled'),'qq')
  assert.deepEqual(sameQQ,installedQQ)
  const setQQEnabled=enabled=>request(api,'/documents/qq',{method:'POST',body:{expected_revision:store.getDocument('qq').revision,patch:{enabled}}})
  assert.equal((await setQQEnabled(false)).status,400)
  await pause()
  assert.equal(starts,1)
  assert.match(await readSchema(),/"qq"/)
  assert.doesNotMatch(await readSchema(),/"tieba"|"bilibili"/)
  const removedQQ=row(await expect(api,'qq','uninstall',installedQQ,200,'not_installed'),'qq')
  assert.equal(removedQQ.enabled,false)
  assert.equal((await request(api,'/snapshot')).body.capabilities.authentication.qq,false)
  assert.equal((await setQQEnabled(true)).status,400)
  await pause()
  assert.equal(stops,1)
  assert.doesNotMatch(await readSchema(),/"qq"/)
  const absentBili=await moduleState(api,'bilibili')
  assert.equal(absentBili.status,'not_installed')
  const installedBili=row(await expect(api,'bilibili','install',absentBili,200,'enabled'),'bilibili')
  assert.match(await readSchema(),/"bilibili"/)
  assert.doesNotMatch(await readSchema(),/"qq"|"tieba"/)
  await expect(api,'bilibili','uninstall',installedBili,200,'not_installed')

  const appearance=await moduleState(api,'appearance')
  const installedAppearance=row(await expect(api,'appearance','install',appearance,200,'enabled'),'appearance')
  const attempts=await Promise.all([operate(api,'appearance','uninstall',installedAppearance),operate(api,'appearance','uninstall',installedAppearance)])
  assert.deepEqual(attempts.map(result=>result.status).sort(),[200,409])
  const removedTheme=await moduleState(api,'appearance')
  assert.equal(removedTheme.status,'not_installed')
  await expect(api,'appearance','install',removedTheme,200,'enabled')

  const absentTieba=await moduleState(api,'tieba')
  const absentModeration=await moduleState(api,moderation)
  assert.equal(absentModeration.title,'贴吧-吧务管理')
  assert.equal(absentModeration.parent_id,'tieba')
  assert.equal(absentModeration.section,'platforms/tieba/moderation')
  assert.equal(absentModeration.status,'not_installed')
  const noParent=await expect(api,moderation,'install',absentModeration,400)
  assert.match(noParent.body.error,/请先安装贴吧模块/)
  const oldEntry=await request(api,'/tieba/moderation')
  assert.equal(oldEntry.status,409)
  assert.equal(oldEntry.body.error,'吧务设置已移至「欧鲸鲸 → 平台 → 贴吧 → 贴吧-吧务管理」')
  assert.equal((await request(api,moderationPath)).body.available,false)
  await assert.rejects(core.read('tieba','browse',{bar:'合成吧'},localOwner),/模块管理/)
  await expect(api,'tieba','install',absentTieba,200,'enabled')
  await pause()
  assert.match(await readSchema(),/"tieba"/)
  assert.doesNotMatch(await readSchema(),/"bilibili"|"qq"/)
  store.upsertPlatformIdentity({namespace:'tieba',platform_uid:'900000003',role:'account',entity_id:'account-tieba'})
  patch(store,'tieba',value=>({...value,credential_ref:'fixture-credential-reference',tieba:{...value.tieba,moderation_mode:'auto'}}))
  const account='900000003',bar='合成吧',rulesId='tieba-moderation-rules:'+createHash('sha256').update(account+':'+bar).digest('hex')
  const retainedRules=store.putDocument({id:rulesId,type:'tieba_moderation_rules',value:{account_uid:account,bar,rules:['请保留原吧规'],thread_id:'123'}})
  const retainedAssessment=store.putDocument({id:'tieba-moderation-action:fixture',type:'tieba_moderation_action',value:{
    account_uid:account,status:'prepared',expires_at:clock()+60000,assessment:{rules_id:rulesId,rules_revision:1,rule_number:1,rule:'请保留原吧规',
      quote:'合成片段',reason:'虚构处置预览',source_message_id:'456',thread_id:'123',decided_at:clock()},
    target:{operation:'delete_reply',bar,label:'删回复',target_kind:'reply',forum_id:'789',target_label:'处置预览',thread_id:'123',post_id:'456'},
  }})
  const modeRequest={method:'POST',body:{mode:'confirm'}}
  assert.equal((await request(api,'/tieba/moderation/mode',modeRequest)).status,503)
  const childInstalled=row(await expect(api,moderation,'install',absentModeration,200,'enabled'),moderation)
  await expect(api,moderation,'install',absentModeration,409)
  const visible=await request(api,moderationPath)
  assert.equal(visible.body.available,true)
  assert.equal(visible.body.operations.length,15)
  assert.equal(visible.body.mode,'auto')
  assert.equal(visible.body.actions[0].id,retainedAssessment.id)
  assert.deepEqual((await request(api,'/tieba/moderation/rules?bar='+encodeURIComponent(bar))).body.document,retainedRules)
  const childUninstalled=row(await expect(api,moderation,'uninstall',childInstalled,200,'not_installed'),moderation)
  assert.equal(nativeModuleEnabled(store,'tieba'),true)
  assert.equal((await request(api,moderationPath)).body.available,false)
  assert.equal((await request(api,'/tieba/moderation/execute',{method:'POST',body:{id:retainedAssessment.id,expected_revision:1,confirmed:true}})).status,503)
  await expect(api,moderation,'install',childUninstalled,200,'enabled')
  patch(store,'settings',value=>({...value,enabled:false}))
  for(const id of ['tieba',moderation]){
    const globallyPaused=await moduleState(api,id)
    assert.equal(globallyPaused.installed,true)
    assert.equal(globallyPaused.status,'enabled')
    assert.equal(globallyPaused.active,false)
  }
  assert.equal(nativeModuleEnabled(store,'tieba'),false)
  patch(store,'settings',value=>({...value,enabled:true}))
  const {activity,social}=core.services
  const action=social.outbox.prepare({platform:'tieba',kind:'tieba.reply',target:{thread_id:'123',post_id:'456'},
    body:'已授权待发合成原稿',idempotency_key:'optional-module-held-publication',approval:'authorized',not_before:0}).action
  const carrier=activity.enqueuePublication({platform:'tieba',action_id:action.id}).task
  activity.activatePublication(carrier.id,{expected_digest:carrier.request_digest})
  const pending={action:social.outbox.get(action.id,{internal:true}),carrier:activity.get(carrier.id)}
  assert.equal(core._workflowIdle(),false)
  const enabledTieba=await moduleState(api,'tieba')
  const removedTieba=row(await expect(api,'tieba','uninstall',enabledTieba,200,'not_installed'),'tieba')
  const childUnderDisabledParent=await moduleState(api,moderation)
  assert.equal(childUnderDisabledParent.status,'enabled')
  assert.equal(childUnderDisabledParent.active,false)
  assert.equal((await request(api,moderationPath)).body.available,false)
  assert.equal((await request(api,'/tieba/moderation/mode',modeRequest)).status,503)
  assert.equal(core._workflowIdle(),true)
  assert.doesNotMatch(await readSchema(),/"tieba"/)
  assert.equal((await request(api,'/snapshot')).body.capabilities.rounds.tieba,false)
  assert.equal((await request(api,'/platforms/tieba/check-inbox',{method:'POST',body:{}})).status,503)
  assert.equal((await request(api,'/rounds',{method:'POST',body:{platform:'tieba'}})).status,400)
  await expect(api,moderation,'install',childUnderDisabledParent,400)
  const restoredTieba=row(await expect(api,'tieba','install',removedTieba,200,'enabled'),'tieba')
  const restoredChild=await moduleState(api,moderation)
  assert.equal(restoredChild.revision,childUnderDisabledParent.revision)
  assert.equal(restoredChild.active,true)
  assert.equal((await request(api,moderationPath)).body.available,true)
  await expect(api,'tieba','uninstall',restoredTieba,200,'not_installed')
  const childRemoved=row(await expect(api,moderation,'uninstall',restoredChild,200,'not_installed'),moderation)
  await expect(api,moderation,'install',childRemoved,400)
  assert.deepEqual(store.getDocument(rulesId),retainedRules)
  assert.deepEqual(store.getDocument(retainedAssessment.id),retainedAssessment)
  assert.equal(store.getDocument('tieba').value.tieba.moderation_mode,'auto')
  assert.equal(store.getDocument('tieba').value.credential_ref,'fixture-credential-reference')
  assert.equal(nativeModuleEnabled(store,'tieba'),false)
  assert.deepEqual(social.outbox.get(action.id,{internal:true}),pending.action)
  assert.deepEqual(activity.get(carrier.id),pending.carrier)
  assert.equal(fixture.stats.model_streams,0)
  await stop()

  api=await start()
  assert.equal((await moduleState(api,'tieba')).status,'not_installed')
  assert.equal((await moduleState(api,'appearance')).status,'enabled')
  assert.equal((await moduleState(api,moderation)).status,'not_installed')
  assert.deepEqual(store.getDocument(rulesId),retainedRules)
  assert.deepEqual(store.getDocument(retainedAssessment.id),retainedAssessment)
  assert.deepEqual(core.services.social.outbox.get(action.id,{internal:true}),pending.action)
  assert.deepEqual(core.services.activity.get(carrier.id),pending.carrier)
  const readOnly=new NativeStore({file:store.file,readOnly:true})
  stores.push(readOnly)
  const readOnlyApi=createNativeAdminApi({store:readOnly})
  const readOnlyAppearance=await moduleState(readOnlyApi,'appearance')
  assert.equal(readOnlyAppearance.editable,false)
  await expect(readOnlyApi,'appearance','uninstall',readOnlyAppearance,403)
  assert.equal(network,0)
  assert.equal(fixture.stats.model_streams,0)
  console.log('PASS optional modules: install starts, uninstall stops, old paused states stay off without rewriting, global pause is independent, settings and pending records survive, no network')
}finally{
  await core?.close()
  fixture?.dispose()
  await leaseOwner?.core.close()
  leaseOwner?.fixture.dispose()
  for(const store of stores.reverse())store.close()
  rmSync(root,{recursive:true,force:true})
}
