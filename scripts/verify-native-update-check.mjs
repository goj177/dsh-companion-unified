import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import {Readable} from 'node:stream'
import {NativeStore} from '../native/store.mjs'
import {createNativeAdminApi,NATIVE_ADMIN_BASE} from '../native/admin-api.mjs'
import {NativeUpdateChecker,COMPANION_REPOSITORY,compareUpdateVersions} from '../native/update-check.mjs'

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
  await assert.rejects(new NativeUpdateChecker({timeout_ms:5,fetcher:(_url,{signal})=>new Promise((resolve,reject)=>{const timer=setTimeout(()=>resolve(response(release('3.4.13'))),100);signal.addEventListener('abort',()=>{clearTimeout(timer);reject(signal.reason)},{once:true})})}).check(),/暂时无法连接/)
  store=new NativeStore({file:path.join(root,'native.sqlite'),create:true});store.putDocument({id:'settings',type:'settings',value:{enabled:true}})
  const before=store.db.prepare('SELECT total_changes() n').get().n,api=createNativeAdminApi({store,updates:checker})
  const snapshots=()=>api.handle({method:'GET',url:NATIVE_ADMIN_BASE+'/snapshot',headers:{host:'localhost:9876'},socket:{remoteAddress:'127.0.0.1'}},{writeHead(){},end(text){assert.equal(JSON.parse(text).updates.current_version,'3.4.12')}})
  const count=calls;await snapshots();await snapshots();assert.equal(calls,count,'snapshot and regular settings polling must not query GitHub')
  const denied=await request(api,'POST',{}, {origin:'https://example.invalid','sec-fetch-site':'cross-site'});assert.equal(denied.status,403);assert.equal(calls,count)
  assert.equal((await request(api,'POST',{}, {},'10.0.0.2')).status,403);assert.equal(calls,count)
  assert.equal((await request(api,'POST',{url:'https://example.invalid'})).status,400);assert.equal(calls,count,'client cannot replace the fixed repository or API destination')
  assert.equal((await request(api,'GET')).status,405)
  assert.equal((await request(api,'POST')).status,200)
  assert.equal(store.db.prepare('SELECT total_changes() n').get().n,before,'manual update check must not change settings, platform state, quotas or records')
  assert.equal(external,0)
  console.log(JSON.stringify({ok:true,semver_and_no_downgrade:true,fixed_public_repository:true,no_credentials_sent:true,manual_only_no_background_queries:true,cache_and_single_flight:true,bounded_response_and_timeout:true,local_owner_route_only:true,no_database_mutations:true,real_network_calls:0,real_model_calls:0,real_platform_sends:0}))
}finally{store?.close();globalThis.fetch=oldFetch;fs.rmSync(root,{recursive:true,force:true})}
