import assert from 'node:assert/strict'
import { mkdtempSync, realpathSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { NativeActivity } from '../native/activity.mjs'
import { NativeAssets } from '../native/assets.mjs'
import { initNativeDefaults } from '../native/defaults.mjs'
import { NativeMemory } from '../native/memory.mjs'
import { NativeOutbox } from '../native/outbox.mjs'
import { NativeStore } from '../native/store.mjs'
import { findNativeTiebaAvatarFollowup, findNativeTiebaAvatarFollowups } from '../native/tieba-avatar-backlog.mjs'
import { saveTiebaPublicEvent } from '../native/tieba-public-events.mjs'

const now = Date.parse('2026-12-09T09:00:00+08:00')
const thread_id = '80000000001', account_uid = '89001', topic_id = '810000000000', bar = '示例活动'
const root = mkdtempSync(join(realpathSync(tmpdir()),'tieba-avatar-backlog-'))
let store
try {
  store = new NativeStore({file:join(root,'companion.sqlite'),create:true,now:()=>now})
  initNativeDefaults(store,{now})
  const tieba = store.getDocument('tieba')
  const tiebaConfig = {...tieba.value.tieba,avatar_campaign_thread_id:thread_id,
    permissions:{...tieba.value.tieba.permissions,reply:true,sub_reply:true,images:true}}
  store.putDocument({id:tieba.id,type:tieba.type,expected_revision:tieba.revision,value:{...tieba.value,enabled:true,tieba:tiebaConfig}})
  store.upsertPlatformIdentity({namespace:'tieba',platform_uid:account_uid,entity_id:tieba.value.account_entity_id,role:'account',display_name:'合成账号'})
  const native = new NativeActivity({store}), memory = new NativeMemory(store), assets = new NativeAssets({store}), outbox = new NativeOutbox({store})
  const find = () => findNativeTiebaAvatarFollowup(store,{thread_id,account_uid,now})

  function intake(number,body,{proofOwner=account_uid,status='completed',ack}={}) {
    const post_id = (810000000010n+BigInt(number)).toString(), actor_uid = String(90000+number), source_at=now-60000+number
    const conversation_id = `thread:${thread_id}:${post_id}`
    const evidence = memory.recordEvidence({platform:'tieba',actor_uid,conversation_id,source_at,source_message_id:`reply:${post_id}`,text:body,
      kind:'message',direction:'in',source_type:'user',visibility:'public',source:{kind:'user'}})
    const target={bar,thread_id,post_id,actor_uid,conversation_id,source_message_id:post_id,channel:'comment'}
    const public_context=JSON.stringify({source_context:{platform:'tieba',visibility:'public',source_kind:'topic_comment',current_speaker_uid:actor_uid,
      account_self_uid:account_uid,topic_author_uid:proofOwner},thread_context:{thread_id,topic:{source_id:topic_id,thread_id,author_uid:proofOwner,floor:1,verification:'server_read'}}})
    const {task}=native.enqueueIncoming({platform:'tieba',kind:'incoming',trigger:'incoming',human:true,heavy:false,source_evidence_id:evidence.id,
      target,body,idempotency_key:`backlog-signup:${number}`},{public_context})
    const batchId = `batch:fixture-${number}`
    store.db.prepare('UPDATE actions SET status=?,metadata_json=? WHERE id=?').run(status,JSON.stringify({...task.metadata,model_started:true,batch_id:batchId}),task.id)
    const replyTarget={bar,thread_id,post_id,reply_uid:actor_uid}
    if (ack) {
      const {action}=outbox.prepare({platform:'tieba',kind:'tieba.reply',target:replyTarget,body:ack})
      const server_id=(810000020000n+BigInt(number)).toString()
      const receipt={source:'server_receipt',accepted:true,server_id,account_uid,readback:{thread_id,parent_post_id:post_id,author_uid:account_uid,post_id:server_id,source_at:source_at+1000}}
      store.db.prepare("UPDATE actions SET status='confirmed',metadata_json=?,receipt_json=? WHERE id=?").run(
        JSON.stringify({...action.metadata,prepared_in:{round_id:batchId}}),JSON.stringify(receipt),action.id)
    }
    return {id:task.id,target,replyTarget,post_id,evidence,body,public_context,source_at}
  }

  intake(1,'你怎么还在排队呀',{ack:'排队等下一轮。'})
  intake(2,'给我画一张',{ack:'谢谢来看帖。'})
  const fallback=intake(3,'给我画个头像',{ack:'排上了，等下一轮。'})
  const blockedRank=intake(4,'请帮我画一下',{ack:'排上了。'})
  const wrongOwner=intake(5,'画我',{proofOwner:'111',ack:'排上了。'})
  const first=intake(6,'来一个',{ack:'排上了。'})
  const second=intake(7,'报名！',{ack:'排上了。'})
  const unknown=intake(8,'画画我',{ack:'排上了。'})
  const skipped=intake(9,'给我画',{ack:'排上了。'})
  store.appendJournalEvent({event_key:'tieba:owner-exact-source-skip:'+skipped.target.actor_uid+':'+skipped.post_id,event_type:'log',platform:'tieba',direction:'internal',visibility:'owner',status:'recorded',text:'',source_type:'native_tieba',source_at:now,metadata:{}})
  const picture=Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+aXxkAAAAASUVORK5CYII=','base64')
  const {id:pictureId}=assets.putTiebaOwnerReplyImage({bytes:picture,media_type:'image/png'},blockedRank.replyTarget)
  const unknownReply=outbox.prepare({platform:'tieba',kind:'tieba.reply',target:{...unknown.replyTarget,asset_ids:[pictureId]},body:'合成发表尝试'}).action
  store.db.prepare("UPDATE actions SET status='unknown' WHERE id=?").run(unknownReply.id)
  saveTiebaPublicEvent(store,{expected_revision:0,event:{id:'avatar-campaign-pending-order-'+thread_id,account_uid,title:'排序',thread_ids:[thread_id],cue_groups:[],
    facts:[{at:now-86400000,bar,actor:'活动发起人',action:'已核对报名',target:'当地报名者',source:'owner_confirmed',source_thread_id:thread_id,
      result:`第1名 已生成 ${blockedRank.post_id}；第2 错误帖主 ${wrongOwner.post_id}；第3 结果不明 ${unknown.post_id}；第4 主人跳过 ${skipped.post_id}；第5 首选 ${first.post_id}；第6 次选 ${second.post_id}。`}]}})
  assert.deepEqual(find(),{id:first.id,target:first.target,body:first.body,source_evidence_id:first.evidence.id,public_context:first.public_context,source_at:first.source_at})
  assert.deepEqual(findNativeTiebaAvatarFollowups(store,{thread_id,account_uid,now}).map(item=>item.id),[first.id,second.id])
  const {task:active}=native.enqueueIncoming({platform:'tieba',kind:'incoming',trigger:'incoming',human:true,heavy:false,source_evidence_id:first.evidence.id,
    target:first.target,body:first.body,idempotency_key:'avatar-followup:fixture'},{public_context:first.public_context})
  store.db.prepare('UPDATE actions SET metadata_json=? WHERE id=?').run(JSON.stringify({...active.metadata,avatar_followup_of:first.id,batch_id:'batch:followup-fixture'}),active.id)
  assert.equal(find(),null,'pending explicit follow-up blocks selection of a second person')
  store.db.prepare("UPDATE actions SET status='completed' WHERE id=?").run(active.id)
  const drafted=outbox.prepare({platform:'tieba',kind:'tieba.reply',target:{...first.replyTarget,asset_ids:[pictureId]},body:'待发表合成头像'}).action
  store.db.prepare('UPDATE actions SET metadata_json=? WHERE id=?').run(JSON.stringify({...drafted.metadata,prepared_in:{round_id:'batch:followup-fixture'}}),drafted.id)
  assert.equal(find(),null,'a follow-up publication must settle before selecting another person')
  store.db.prepare("UPDATE actions SET status='blocked' WHERE id=?").run(drafted.id)
  assert.equal(find()?.id,second.id)
  assets.putTiebaOwnerReplyImage({bytes:picture,media_type:'image/png'},second.replyTarget)
  assert.equal(find()?.id,fallback.id,'an explicit, confirmed waiting acknowledgement can recover an unranked signup')
  assert.equal(findNativeTiebaAvatarFollowup(store,{thread_id,account_uid:'89002',now}),null)
  const current=store.getDocument('tieba')
  store.putDocument({id:current.id,type:current.type,expected_revision:current.revision,
    value:{...current.value,tieba:{...current.value.tieba,thread_reply_pauses:[{thread_id,until:now+360000,skip_before:0}]}}})
  assert.equal(find(),null)
  console.log('PASS verified avatar backlog selection, rank, no duplicate assets or sends, fallback acknowledgement, one active recipient; zero real network')
} finally {
  store?.close()
  rmSync(root,{recursive:true,force:true})
}
