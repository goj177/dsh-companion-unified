import { isPlainObject } from './contracts.mjs'

const collections=new Set(['shared_stickers','tieba_images'])
const imageTypes=new Set(['image/png','image/jpeg','image/gif','image/webp'])
const tiebaId=value=>typeof value==='string'&&/^[1-9]\d{0,99}$/.test(value)
const validBar=value=>typeof value==='string'&&value.length>0&&value.isWellFormed()&&!/[\0\r\n]/.test(value)

/** Publication ACL only. The caller must obtain this asset from NativeAssets
 * so its bytes/hash/type have already been verified; this never reads files. */
export function canPublishAsset(asset,{platform,bar,thread_id,post_id,sub_reply_id='',reply_uid}={}){
  if(!['bilibili','qq','tieba'].includes(platform)||!isPlainObject(asset)||!imageTypes.has(asset.media_type)||!isPlainObject(asset.manifest))return false
  if(bar!==undefined&&(typeof bar!=='string'||!bar.isWellFormed()||/[\0\r\n]/.test(bar)))return false
  const manifest=asset.manifest,registrations=Array.isArray(manifest.registrations)?manifest.registrations.filter(isPlainObject):[]
  const manifests=[manifest,...registrations.map(row=>row.manifest).filter(isPlainObject)],entries=[]
  for(const source of manifests){
    if(Array.isArray(source.catalog_entries))entries.push(...source.catalog_entries.filter(isPlainObject))
    // Bare legacy collection labels or sticker kinds do not establish consent.
    if(collections.has(source.collection)&&source.historical===false)entries.push(source)
  }
  const active=entries.filter(row=>collections.has(row.collection)&&row.historical!==true)
  for(const row of active){
    if(row.historical!==undefined&&typeof row.historical!=='boolean'||row.enabled!==undefined&&typeof row.enabled!=='boolean')return false
    if(row.disabled_bars!==undefined&&(!Array.isArray(row.disabled_bars)||row.disabled_bars.some(value=>typeof value!=='string')))return false
    if(row.enabled===false||platform==='tieba'&&bar!==undefined&&(row.disabled_bars??[]).includes(bar.trim()))return false
  }
  // A second public registration can authorize the identical SHA bytes, while
  // an explicit current catalog prohibition still wins over every public grant.
  const publicGrant=active.length>0||manifest.visibility==='public'||registrations.some(row=>row.visibility==='public')
  const avatarGrants=manifests.filter(row=>Object.hasOwn(row,'avatar_reply')).map(row=>row.avatar_reply)
  if(!avatarGrants.length)return publicGrant

  // Generated avatars are retained privately. The drawing grant covers only
  // the verified Tieba reply addressed to the applicant, including its floor.
  if(publicGrant||platform!=='tieba'||!avatarGrants.every(grant=>isPlainObject(grant)&&validBar(grant.bar)&&
    [grant.thread_id,grant.post_id,grant.reply_uid].every(tiebaId)&&
    (grant.sub_reply_id===undefined||grant.sub_reply_id===''||tiebaId(grant.sub_reply_id))))return false
  return avatarGrants.some(grant=>grant.bar===bar&&grant.thread_id===thread_id&&grant.post_id===post_id&&
    (grant.sub_reply_id??'')===sub_reply_id&&grant.reply_uid===reply_uid)
}
