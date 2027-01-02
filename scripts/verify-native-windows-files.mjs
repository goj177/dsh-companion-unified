// Offline smoke test for both the source tree and an extracted npm package.
import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import {insideDirectory,windowsLocalPath,windows} from '../native/private-files.mjs'
import {openNativeInstallation} from '../native/bootstrap.mjs'
import {NativeStore} from '../native/store.mjs'
import {NativeAssets,readLocalTiebaReplyImage} from '../native/assets.mjs'
import {NativePortable,applyPendingRestore} from '../native/portable.mjs'
import {NativeSecrets} from '../native/secrets.mjs'

assert(windowsLocalPath('D:\\测试 资料\\图片.png'))
for(const name of ['C:relative','\\\\server\\share','\\\\?\\C:\\root','C:\\x\\..\\a','D:\\cache\\a:stream','C:\\NUL.txt','C:\\prn','C:\\dir.\\file','C:\\a\\b '])assert(!windowsLocalPath(name))
assert(insideDirectory('D:\\Data','d:\\DATA\\file.zip',path.win32))
assert(!insideDirectory('D:\\Data','D:\\DATABASE',path.win32))
assert(!insideDirectory('D:\\Data','C:\\Data',path.win32))
const home=fs.mkdtempSync(path.join(fs.realpathSync(os.tmpdir()),'助手 QA-'))
const png=Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+aXxkAAAAASUVORK5CYII=','base64')
let store,reader
try{
  const local=path.join(home,'本地 图片.png')
  fs.writeFileSync(local,png)
  assert.deepEqual((await readLocalTiebaReplyImage(local)).bytes,png)
  const installation=await openNativeInstallation({dsh_home:home,data_home:path.join(home,'个人资料')})
  store=installation.store
  const asset=new NativeAssets({store}).put({bytes:png,media_type:'image/png',kind:'sticker'})
  new NativeSecrets({store}).put({secret_ref:'synthetic-qq',provider:'qq',purpose:'account_authentication',schema_id:'companion.secret',schema_version:1,data:{access_token:'offline-test-only'}})
  const portable=new NativePortable({store}),bundle=await portable.exportBundle({include_credentials:true})
  await portable.importBundle({bundle_path:bundle.bundle_path,confirmed:true})
  store.close()
  const result=await applyPendingRestore({store_file:installation.store_file,assert_quiescent:()=>true})
  assert(result.applied)
  if(windows)assert.equal(result.cleanup_durable,false)
  reader=new NativeStore({file:installation.store_file,readOnly:true})
  assert.deepEqual(new NativeAssets({store:reader}).read(asset.id).bytes,png)
  assert.equal(new NativeSecrets({store:reader}).get('synthetic-qq').data.access_token,'offline-test-only')
  console.log('Private files, read-only store, asset, secret, backup and restore passed on '+process.platform)
}finally{
  reader?.close();if(store&&!store.closed)store.close()
  fs.rmSync(home,{recursive:true,force:true})
}
