import {nativePlatformDocument} from './channel-modules.mjs'
import {tiebaLocalIgnoreUntil} from './tieba-target.mjs'
import {NativeActivity} from './activity.mjs'

/** Local owner setting. No Tieba provider or remote blacklist operation. */
export function updateTiebaLocalIgnore(store,{actor_uid,operation,expected_revision}){
  if(typeof actor_uid!=='string'||!/^[1-9]\d{0,29}$/.test(actor_uid)||!['ignore','restore'].includes(operation))
    throw Error('请填写正确的贴吧 UID 并选择操作')
  return store.transaction(()=>{
    const doc=nativePlatformDocument(store,'tieba')
    if(!doc?.value.tieba)throw Error('贴吧设置尚未就绪')
    if(doc.revision!==expected_revision)throw Error('设置版本冲突，请刷新后重试')
    const identity=store.getPlatformIdentity('tieba',actor_uid)
    if(operation==='ignore'&&identity&&(identity.role!=='person'||identity.entity_id===doc.value.account_entity_id||
      store.listPlatformIdentities({entity_id:identity.entity_id,role:'owner',limit:1}).length))
      throw Error('不能忽略主人或绑定的贴吧账号')
    const settings=doc.value.tieba,rows=settings.reply_pauses??[]
    const matches=row=>row.actor_uid===actor_uid&&row.until===tiebaLocalIgnoreUntil
    let document=doc
    const ignore=operation==='ignore'
    if(rows.some(matches)!==ignore){
      const now=store.now()
      // Preserve independent timed pauses. Restoring only releases future messages.
      const pauses=rows.filter(row=>!matches(row)&&!(row.actor_uid===actor_uid&&row.until===0))
      if(ignore)pauses.push({actor_uid,until:tiebaLocalIgnoreUntil,skip_before:tiebaLocalIgnoreUntil,reason:'主人设置插件内永久忽略'})
      else pauses.push({actor_uid,until:0,skip_before:now,reason:'主人已解除插件内忽略，旧消息不补回'})
      document=store.putDocument({id:doc.id,type:doc.type,expected_revision,
        value:{...doc.value,tieba:{...settings,reply_pauses:pauses}}})
    }
    const cancelled=ignore?new NativeActivity({store}).cancelIgnoredTiebaQueue(actor_uid):null
    return {document,cancelled}
  })
}
