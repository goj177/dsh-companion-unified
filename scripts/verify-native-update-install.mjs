import assert from 'node:assert/strict'
import {createHash} from 'node:crypto'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import {Readable} from 'node:stream'
import {NativeStore} from '../native/store.mjs'
import {createNativeAdminApi,NATIVE_ADMIN_BASE} from '../native/admin-api.mjs'
import {NativeUpdateChecker,COMPANION_REPOSITORY} from '../native/update-check.mjs'

const root=fs.mkdtempSync(path.join(fs.realpathSync(os.tmpdir()),'native-update-install-'))
const pkg='dsh-companion-unified',oldVersion='3.5.62',version='3.5.63'
const name=pkg+'-'+version+'.tgz',content=Buffer.from('synthetic archive bytes')
const digest='sha256:'+createHash('sha256').update(content).digest('hex')
const download=COMPANION_REPOSITORY+'/releases/download/v'+version+'/'+name
const cdn='https://release-assets.githubusercontent.com/github-production-release-asset-fixture/object'
const endpoint='https://api.github.com/repos/goj177/dsh-companion-unified/releases/latest'
const scope={requestRejection:()=>undefined,admit:req=>({peer:{principal:{kind:req.headers['x-fixture-owner']==='yes'?'owner':'session'}}})}
const store=new NativeStore({file:path.join(root,'native.sqlite'),create:true})
const originalFetch=globalThis.fetch
let external=0
globalThis.fetch=async()=>{external++;throw Error('update install fixture forbids external network')}

const request=async(api,route,{body,owner=true,remote='127.0.0.1',headers={}}={})=>{
  const req=Readable.from(body===undefined?[]:[JSON.stringify(body)])
  Object.assign(req,{method:body===undefined?'GET':'POST',url:NATIVE_ADMIN_BASE+route,
    headers:{host:'localhost:9876',origin:'http://localhost:9876','content-type':'application/json',
      'x-fixture-owner':owner?'yes':'no',...headers},socket:{remoteAddress:remote}})
  const res={writeHead(status){this.status=status},end(text){this.body=JSON.parse(text)}}
  await api.handle(req,res)
  return res
}

function fixture({result='applied',digestValue=digest,size=content.length,location=cdn,bytes=content,
  targetVersion=version,targetPackageVersion=targetVersion,assetVersion=targetVersion,persistedVersion=targetPackageVersion,
  initialVersion=oldVersion,executingVersion=oldVersion,hostVersion='0.2.2-rc.5',badInventory=false,unknownOnce=false,hold=false,holdDownload=false,declaredLength}={}){
  const archiveRoot=fs.mkdtempSync(path.join(root,'updates-'))
  const calls=[],installs=[]
  const targetDownload=COMPANION_REPOSITORY+'/releases/download/v'+targetVersion+'/'+pkg+'-'+assetVersion+'.tgz'
  let releaseVersion=targetVersion
  const downloading=Promise.withResolvers(),unholdDownload=Promise.withResolvers()
  const checker=new NativeUpdateChecker({current_version:executingVersion,fetcher:async(url,options)=>{
    calls.push(url)
    assert.equal(options.credentials,'omit')
    assert.ok(options.signal instanceof AbortSignal)
    if(url===endpoint){
      const releaseAsset=pkg+'-'+(releaseVersion===targetVersion?assetVersion:releaseVersion)+'.tgz'
      return new Response(JSON.stringify({tag_name:'v'+releaseVersion,draft:false,prerelease:false,
        assets:[{name:releaseAsset,state:'uploaded',browser_download_url:COMPANION_REPOSITORY+'/releases/download/v'+releaseVersion+'/'+releaseAsset,digest:digestValue,size}]}))
    }
    assert.equal(options.redirect,'manual')
    if(url===targetDownload)return new Response(null,{status:302,headers:{location}})
    assert.equal(url,cdn)
    downloading.resolve()
    if(holdDownload)await unholdDownload.promise
    return new Response(bytes,{headers:declaredLength===undefined?{}:{'Content-Length':String(declaredLength)}})
  }})
  let installed=initialVersion,unreadable=false,enabled=true,inventoryReads=0
  const entered=Promise.withResolvers(),unhold=Promise.withResolvers()
  const manager={listBundles:async()=>{
    inventoryReads++
    if(unreadable){unreadable=false;throw Error('private inventory failure')}
    return [{name:'@deepseek-ai/dsh-base',version:hostVersion},
      {name:pkg,version:installed,installed:!badInventory,official:false,availability:'profile',enabled},
      {name:'dsh-tieba-moderation',version:'1.1.0',installed:true,official:false,availability:'profile',enabled:true}]
  },installBundle:async(file,options)=>{
    installs.push(file)
    assert.deepEqual(options,{enabled:true,saveExact:true,expected:{name:pkg,version:targetPackageVersion}})
    assert.ok(file.startsWith(archiveRoot+path.sep))
    assert.equal(path.basename(file),pkg+'-'+targetVersion+'.tgz')
    assert.deepEqual(fs.readFileSync(file),content)
    entered.resolve()
    if(hold)await unhold.promise
    installed=persistedVersion
    unreadable=unknownOnce
    if(result==='throw')throw Error('private manager failure')
    return {application:result,error:{diagnostic:'private local details'}}
  }}
  const api=createNativeAdminApi({store,updates:checker,connection:scope,update_manager:()=>manager,update_archive_root:archiveRoot})
  return {api,archiveRoot,calls,installs,entered:entered.promise,continue:unhold.resolve,
    downloading:downloading.promise,deliver:unholdDownload.resolve,
    inventoryReads:()=>inventoryReads,
    setReleaseVersion(next){releaseVersion=next},changeProfile(next,active){installed=next;enabled=active}}
}

try{
  store.putDocument({id:'settings',type:'settings',value:{enabled:true}})
  const changes=store.db.prepare('SELECT total_changes() n').get().n
  const f=fixture({hold:true})
  const compact=await request(f.api,'/snapshot?compact=1')
  assert.equal(compact.body.capabilities.update_install,true)
  assert.equal(compact.body.updates.installation,null)
  assert.equal(f.inventoryReads(),0,'the initial view must not wait for desktop package inventory')
  assert.equal((await request(f.api,'/updates/install')).body.status,'ready')
  assert.equal(f.inventoryReads(),1,'the update page can look up desktop package inventory when opened')
  const snapshot=await request(f.api,'/snapshot')
  assert.equal(snapshot.body.capabilities.update_install,true)
  assert.equal(snapshot.body.updates.installation.status,'ready')
  assert.equal(f.calls.length,0,'opening settings must not contact GitHub')
  assert.equal((await request(f.api,'/updates/install',{body:{expected_version:version},owner:false})).status,403)
  assert.equal((await request(f.api,'/updates/install',{body:{expected_version:version},remote:'192.0.2.2'})).status,403)
  assert.equal((await request(f.api,'/updates/install',{body:{expected_version:version},headers:{'sec-fetch-site':'cross-site'}})).status,403)
  assert.equal((await request(f.api,'/updates/install',{body:{expected_version:version,url:'https://evil.invalid'}})).status,400)
  assert.equal((await request(f.api,'/updates/install',{body:{expected_version:'v'+version}})).status,409)
  assert.equal(f.calls.length,0)
  assert.equal((await request(f.api,'/updates/check',{body:{}})).body.installable,true)
  assert.equal((await request(f.api,'/updates/install',{body:{expected_version:'3.5.64'}})).status,409)
  const pending=request(f.api,'/updates/install',{body:{expected_version:version}})
  await f.entered
  try{
    const same=request(f.api,'/updates/install',{body:{expected_version:version}})
    assert.equal((await request(f.api,'/updates/install')).body.status,'installing')
    assert.equal((await request(f.api,'/updates/install',{body:{expected_version:'3.5.64'}})).status,409)
    f.continue()
    const [first,second]=await Promise.all([pending,same])
    assert.equal(first.body.status,'restart_required','the live code keeps its original version after installation')
    assert.deepEqual(first.body,second.body)
    assert.equal(f.installs.length,1)
    assert.deepEqual(f.calls,[endpoint,endpoint,endpoint,download,cdn])
    assert.equal(fs.existsSync(f.installs[0]),true,'the verified file remains available to the host package spec')
    assert.equal(fs.statSync(f.installs[0]).mode&0o077,0)
    const reconciled=await request(f.api,'/updates/install',{body:{expected_version:version}})
    assert.equal(reconciled.body.status,'restart_required')
    assert.equal(f.installs.length,1,'an installed candidate is not installed again')
    assert.equal((await request(f.api,'/updates/install')).body.target_version,version)
  }finally{f.continue();await pending}

  const changedRelease=fixture()
  assert.equal((await request(changedRelease.api,'/updates/check',{body:{}})).body.latest_version,version)
  changedRelease.setReleaseVersion('3.5.64')
  const staleRelease=await request(changedRelease.api,'/updates/install',{body:{expected_version:version}})
  assert.equal(staleRelease.status,409)
  assert.deepEqual(changedRelease.calls,[endpoint,endpoint],'install fetched fresh release metadata and did not download a changed version')
  assert.equal(changedRelease.installs.length,0)
  assert.deepEqual(fs.readdirSync(changedRelease.archiveRoot),[])

  const releaseFirst=Promise.withResolvers()
  let checks=0
  const concurrentChecker=new NativeUpdateChecker({current_version:oldVersion,fetcher:async()=>{
    const first=++checks===1
    if(first)await releaseFirst.promise
    return new Response(JSON.stringify({tag_name:'v'+(first?version:'3.5.64'),draft:false,prerelease:false,assets:[]}))
  }})
  const ordinaryCheck=concurrentChecker.check()
  const applyCheck=concurrentChecker.check({fresh:true})
  releaseFirst.resolve()
  assert.equal((await ordinaryCheck).latest_version,version)
  assert.equal((await applyCheck).latest_version,'3.5.64','install cannot reuse a release request started before the apply action')
  assert.equal(checks,2)

  for(const [updatedVersion,enabled] of [['3.5.64',true],[oldVersion,false]]){
    const changedProfile=fixture({holdDownload:true})
    const retained=path.join(changedProfile.archiveRoot,'previous-release.tgz')
    fs.writeFileSync(retained,'previous verified archive')
    const installing=request(changedProfile.api,'/updates/install',{body:{expected_version:version}})
    try{
      await changedProfile.downloading
      changedProfile.changeProfile(updatedVersion,enabled)
      changedProfile.deliver()
      const refused=await installing
      assert.equal(refused.status,409);assert.match(refused.body.error,/版本或启用状态已变化/)
      assert.equal(changedProfile.installs.length,0)
      assert.deepEqual(fs.readdirSync(changedProfile.archiveRoot),['previous-release.tgz'])
      assert.equal(fs.readFileSync(retained,'utf8'),'previous verified archive')
    }finally{changedProfile.deliver();await installing}
  }

  for(const [options,match] of [
    [{digestValue:''},/未提供|校验/],
    [{digestValue:null},/未提供|校验/],
    [{digestValue:'sha256:'+'0'.repeat(64)},/SHA-256/],
    [{size:17*1024*1024},/未提供|校验/],
    [{location:'https://release-assets.githubusercontent.com.evil.invalid/file'},/重定向来源/],
    [{location:'https://account@release-assets.githubusercontent.com/file'},/重定向来源/],
    [{location:'http://release-assets.githubusercontent.com/file'},/重定向来源/],
    [{bytes:Buffer.concat([content,Buffer.from('extra')])},/大小/],
    [{declaredLength:content.length+1},/大小/],
  ]){
    const bad=fixture(options)
    const installed=await request(bad.api,'/updates/install',{body:{expected_version:version}})
    assert.equal(installed.status,502);assert.match(installed.body.error,match)
    assert.equal(bad.installs.length,0)
    assert.deepEqual(fs.readdirSync(bad.archiveRoot),[])
    assert.ok(!bad.calls.some(url=>url.includes('evil.invalid')))
  }
  const failed=fixture({result:'failed',persistedVersion:oldVersion})
  assert.equal((await request(failed.api,'/updates/install',{body:{expected_version:version}})).body.status,'failed')
  const broken=fixture({result:'failed'})
  const uncertain=await request(broken.api,'/updates/install',{body:{expected_version:version}})
  assert.equal(uncertain.body.status,'unconfirmed')
  assert.equal(JSON.stringify(uncertain.body).includes('private local details'),false)
  assert.equal((await request(broken.api,'/updates/install')).body.status,'unconfirmed')
  const recovered=fixture({unknownOnce:true})
  assert.equal((await request(recovered.api,'/updates/install',{body:{expected_version:version}})).body.status,'unconfirmed')
  assert.equal((await request(recovered.api,'/updates/install')).body.status,'restart_required')
  const lost=fixture({result:'throw'})
  assert.equal((await request(lost.api,'/updates/install',{body:{expected_version:version}})).body.status,'restart_required')
  const untracked=fixture({badInventory:true})
  assert.equal((await request(untracked.api,'/updates/install',{body:{expected_version:version}})).body.status,'unavailable')
  assert.equal(untracked.calls.length,0)
  const oldHost=fixture({hostVersion:'0.2.1'})
  assert.equal((await request(oldHost.api,'/updates/install',{body:{expected_version:version}})).body.status,'unavailable')
  assert.equal((await request(oldHost.api,'/updates/check',{body:{}})).body.status,'available','old host keeps manual update checks')
  assert.deepEqual(oldHost.calls,[endpoint])
  const restarted=fixture({initialVersion:version,executingVersion:version})
  assert.equal((await request(restarted.api,'/updates/install')).body.status,'ready')
  assert.equal((await request(restarted.api,'/updates/check',{body:{}})).body.status,'current')
  const currentCalendar='2026.12.04.001',nextCalendar='2026.12.04.002',currentPackage='2026.12.4001',nextPackage='2026.12.4002'
  for(const assetVersion of [nextCalendar,nextPackage]){
    const calendar=fixture({targetVersion:nextCalendar,targetPackageVersion:nextPackage,assetVersion,
      initialVersion:currentPackage,executingVersion:currentCalendar})
    assert.equal((await request(calendar.api,'/updates/install')).body.status,'ready')
    assert.equal((await request(calendar.api,'/updates/install',{body:{expected_version:nextPackage}})).status,409)
    const check=(await request(calendar.api,'/updates/check',{body:{}})).body
    assert.equal(check.current_version,currentCalendar)
    assert.equal(check.latest_version,nextCalendar)
    assert.equal(check.installable,true)
    const installed=(await request(calendar.api,'/updates/install',{body:{expected_version:nextCalendar}})).body
    assert.equal(installed.status,'restart_required')
    assert.equal(installed.current_version,currentCalendar)
    assert.equal(installed.target_version,nextCalendar)
    assert.deepEqual((await request(calendar.api,'/updates/install')).body,installed)
    assert.equal(calendar.installs.length,1)
  }
  const wrongPackage=fixture({targetVersion:nextCalendar,targetPackageVersion:nextPackage,initialVersion:currentPackage,
    executingVersion:currentCalendar,persistedVersion:'2026.12.4003'})
  assert.equal((await request(wrongPackage.api,'/updates/install',{body:{expected_version:nextCalendar}})).body.status,'unconfirmed')
  const calendarRestarted=fixture({targetVersion:nextCalendar,targetPackageVersion:nextPackage,initialVersion:nextPackage,
    executingVersion:nextPackage})
  assert.deepEqual((await request(calendarRestarted.api,'/updates/install')).body,{ok:true,status:'ready',current_version:nextCalendar})
  assert.equal((await request(calendarRestarted.api,'/updates/check',{body:{}})).body.status,'current')
  assert.equal(store.db.prepare('SELECT total_changes() n').get().n,changes)
  assert.equal(external,0)
  console.log('PASS native one-click update: owner only, fresh release and profile checks, size/SHA-256 and redirects, single-flight, retained archive, truthful pending/reconcile, no live writes or network')
}finally{store.close();globalThis.fetch=originalFetch;fs.rmSync(root,{recursive:true,force:true})}
