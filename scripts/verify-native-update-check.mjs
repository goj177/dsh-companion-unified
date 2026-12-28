import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import {Readable} from 'node:stream'
import {NativeStore} from '../native/store.mjs'
import {createNativeAdminApi,NATIVE_ADMIN_BASE} from '../native/admin-api.mjs'
import {NativeUpdateChecker,COMPANION_REPOSITORY,companionDisplayVersion,compareUpdateVersions} from '../native/update-check.mjs'
import manifest from '../package.json' with {type:'json'}
import lock from '../package-lock.json' with {type:'json'}

const root=fs.mkdtempSync(path.join(fs.realpathSync(os.tmpdir()),'native-update-check-')),oldFetch=globalThis.fetch
let store,clock=1000,calls=0,external=0,remoteVersion='3.4.12'
globalThis.fetch=async()=>{external++;throw Error('update check fixture forbids external network')}
const release=(version,patch={})=>({tag_name:'v'+version,draft:false,prerelease:false,html_url:'https://example.invalid/not-trusted',assets:[{name:'dsh-companion-unified-'+version+'.tgz',state:'uploaded',browser_download_url:COMPANION_REPOSITORY+'/releases/download/v'+version+'/dsh-companion-unified-'+version+'.tgz'}],...patch})
const response=value=>new Response(JSON.stringify(value),{headers:{'content-type':'application/json'}})
const request=async(api,method,body={},headers={},remote='127.0.0.1')=>{
  const req=Readable.from([JSON.stringify(body)]);Object.assign(req,{method,url:NATIVE_ADMIN_BASE+'/updates/check',headers:{host:'localhost:9876',origin:'http://localhost:9876','content-type':'application/json',...headers},socket:{remoteAddress:remote}})
  const res={writeHead(status){this.status=status},end(text){this.body=JSON.parse(text)}};await api.handle(req,res);return res
}
try{
  for(const [a,b,expected]of [['3.4.9','v3.4.10',-1],['3.4.12','3.4.7',1],['3.4.12','v3.4.12',0],['3.4.12+local','3.4.12+public',0],['3.4.12-rc.1','3.4.12',-1],['3.4.12-alpha.2','3.4.12-alpha.10',-1],['3.4.12-alpha','3.4.12-beta',-1],['3.4.12-alpha','3.4.12-alpha.1',-1],['99999999999999999999.0.0','4.0.0',1]])assert.equal(compareUpdateVersions(a,b),expected)
  for(const v of ['nightly','3.04.1','3.4','3.4.12-01','3.4.12<script>'])assert.throws(()=>compareUpdateVersions('3.4.12',v),/无法识别/)
  for(const [a,b,expected] of [['3.5.65','2026.12.04.001',-1],['2026.12.04.009','v2026.12.04.010',-1],
    ['2026.12.4001','2026.12.04.001',0],['2026.12.4010','2026.12.05.001',-1],['2026.12.31.999','2027.01.01.001',-1],
    ['2028.02.29.001','2028.2.29001',0]])assert.equal(compareUpdateVersions(a,b),expected)
  for(const invalid of ['2026.2.04.001','2026.12.4.001','2026.12.04.1','2026.12.04.000','2026.02.29.001',
    '2026.04.31.001','2026.00.04.001','2026.13.04.001','2026.12.4000','2026.2.29001'])
    assert.throws(()=>compareUpdateVersions('3.5.65',invalid),/无法识别/)
  assert.equal(companionDisplayVersion(manifest),manifest.releaseVersion)
  assert.equal(lock.version,manifest.version)
  assert.equal(lock.packages[''].version,manifest.version)
  assert.equal(companionDisplayVersion({version:'2026.12.4001',releaseVersion:'2026.12.04.002'}),null)
  assert.equal(companionDisplayVersion({version:'2026.12.04.001',releaseVersion:'2026.12.04.001'}),null)
  assert.equal(companionDisplayVersion({version:'4.0.0',releaseVersion:'4.0.0'}),null)
  assert.equal(companionDisplayVersion({version:'3.5.65'}),'3.5.65')
  assert.equal(new NativeUpdateChecker().status().current_version,manifest.releaseVersion)
  const checker=new NativeUpdateChecker({current_version:'3.4.12',now:()=>clock,fetcher:async(url,options)=>{
    calls++;assert.equal(url,'https://api.github.com/repos/goj177/dsh-companion-unified/releases/latest');assert.equal(options.method,'GET');assert.equal(options.redirect,'error');assert.equal(options.credentials,'omit');assert.equal(options.headers.Authorization,undefined);assert.equal(options.headers.Cookie,undefined);assert.ok(options.signal instanceof AbortSignal);return response(release(remoteVersion))
  }})
  assert.equal(checker.status().current_version,'3.4.12');assert.equal(calls,0)
  const [a,b]=await Promise.all([checker.check(),checker.check()]);assert.equal(calls,1);assert.equal(a.status,'current');assert.deepEqual(a,b);assert.equal(a.download_url,null)
  assert.equal((await checker.check()).cached,true);assert.equal(calls,1)
  clock+=60001;remoteVersion='3.4.13';const newer=await checker.check();assert.equal(newer.status,'available');assert.ok(newer.download_url.endsWith('dsh-companion-unified-3.4.13.tgz'));assert.equal(newer.release_url,COMPANION_REPOSITORY+'/releases/tag/v3.4.13')
  newer.latest_version='tampered';assert.equal(checker.status().last_result.latest_version,'3.4.13','callers cannot alter the cached result')
  clock+=60001;remoteVersion='3.4.7';const older=await checker.check();assert.equal(older.status,'local_ahead');assert.equal(older.download_url,null,'older public release must not become a downgrade action')
  const run=fetcher=>new NativeUpdateChecker({current_version:'3.4.12',fetcher}).check()
  assert.equal((await run(async()=>new Response('',{status:404}))).status,'unreleased')
  for(const status of [403,429])await assert.rejects(run(async()=>new Response('',{status})),/次数受限/)
  await assert.rejects(run(async()=>new Response('',{status:500})),/暂时无法提供/)
  await assert.rejects(run(async()=>{throw Error('private-network-error-details')}),/暂时无法连接/)
  await assert.rejects(run(async()=>new Response('invalid JSON')),/无法识别/)
  await assert.rejects(run(async()=>new Response('x'.repeat(262145))),/过大/)
  await assert.rejects(run(async()=>response(release('3.4.13',{prerelease:true}))),/正式版本/)
  await assert.rejects(run(async()=>response(release('3.4.13',{draft:true}))),/正式版本/)
  const unsafe=await run(async()=>response(release('3.4.13',{assets:[{name:'dsh-companion-unified-3.4.13.tgz',state:'uploaded',browser_download_url:'https://github.com.evil.invalid/payload.tgz'}]})))
  assert.equal(unsafe.download_url,null);assert.ok(unsafe.release_url.startsWith(COMPANION_REPOSITORY+'/releases/'))
  const calendarTag='2026.12.04.010'
  const calendarAsset=version=>{
    const name=`dsh-companion-unified-${version}.tgz`
    return {name,state:'uploaded',browser_download_url:`${COMPANION_REPOSITORY}/releases/download/${calendarTag}/${name}`,
      digest:'sha256:'+'a'.repeat(64),size:128}
  }
  const preferred=calendarAsset(calendarTag),npmArchive=calendarAsset('2026.12.4010')
  const calendarCheck=assets=>new NativeUpdateChecker({current_version:'2026.12.4009',
    fetcher:async()=>response({tag_name:calendarTag,prerelease:false,draft:false,assets})}).check()
  const calendarResult=await calendarCheck([npmArchive,preferred])
  assert.equal(calendarResult.current_version,'2026.12.04.009')
  assert.equal(calendarResult.latest_version,calendarTag)
  assert.equal(calendarResult.installable,true)
  assert.equal(calendarResult.download_url,preferred.browser_download_url)
  assert.equal((await calendarCheck([npmArchive])).download_url,npmArchive.browser_download_url)
  assert.equal((await calendarCheck([{...preferred,browser_download_url:preferred.browser_download_url.replace(calendarTag,'v'+calendarTag)}])).installable,false)
  await assert.rejects(new NativeUpdateChecker({timeout_ms:5,fetcher:(_url,{signal})=>new Promise((resolve,reject)=>{const timer=setTimeout(()=>resolve(response(release('3.4.13'))),100);signal.addEventListener('abort',()=>{clearTimeout(timer);reject(signal.reason)},{once:true})})}).check(),/暂时无法连接/)
  store=new NativeStore({file:path.join(root,'native.sqlite'),create:true});store.putDocument({id:'settings',type:'settings',value:{enabled:true}})
  const before=store.db.prepare('SELECT total_changes() n').get().n,api=createNativeAdminApi({store,updates:checker})
  const snapshots=()=>api.handle({method:'GET',url:NATIVE_ADMIN_BASE+'/snapshot',headers:{host:'localhost:9876'},socket:{remoteAddress:'127.0.0.1'}},{writeHead(){},end(text){assert.equal(JSON.parse(text).updates.current_version,'3.4.12')}})
  const count=calls;await snapshots();await snapshots();assert.equal(calls,count,'snapshot and regular settings polling must not query GitHub')
  const denied=await request(api,'POST',{}, {origin:'https://example.invalid','sec-fetch-site':'cross-site'});assert.equal(denied.status,403);assert.equal(calls,count)
  assert.equal((await request(api,'POST',{}, {},'192.0.2.2')).status,403);assert.equal(calls,count)
  assert.equal((await request(api,'POST',{url:'https://example.invalid'})).status,400);assert.equal(calls,count,'client cannot replace the fixed repository or API destination')
  assert.equal((await request(api,'GET')).status,405)
  assert.equal((await request(api,'POST')).status,200)
  assert.equal(store.db.prepare('SELECT total_changes() n').get().n,before,'manual update check must not change settings, platform state, quotas or records')
  assert.equal(external,0)
  console.log(JSON.stringify({ok:true,calendar_and_semver_comparison:true,calendar_archive_preferred:true,fixed_public_repository:true,no_credentials_sent:true,manual_only_no_background_queries:true,cache_and_single_flight:true,bounded_response_and_timeout:true,local_owner_route_only:true,no_database_mutations:true,real_network_calls:0,real_model_calls:0,real_platform_sends:0}))
}finally{store?.close();globalThis.fetch=oldFetch;fs.rmSync(root,{recursive:true,force:true})}
