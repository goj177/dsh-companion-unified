import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import {NativeStore} from '../native/store.mjs'
import {NativeActivity} from '../native/activity.mjs'
import {NativeSocial} from '../native/social.mjs'
import {NativeScheduledReplies} from '../native/scheduled-replies.mjs'

const dir=fs.mkdtempSync(path.join(fs.realpathSync(os.tmpdir()),'scheduled-replies-'))
const start=1795248000000
let clock=start,session=new Object(),social
const now=()=>clock,store=new NativeStore({file:path.join(dir,'data.sqlite'),now,create:true})
const input={thread_id:'1111001',body:'支持',interval_seconds:360,ends_at:new Date(start+1200000).toISOString()}
const sent=[],records=[]
let live=null,paused=0,waitUntil=0
const host={
  async create(value,sessionId){
    assert.equal(value.timing.kind,'rrule')
    assert.match(value.timing.rrule,/FREQ=MINUTELY;INTERVAL=6;COUNT=3$/)
    assert.deepEqual(value.target,{kind:'session',sessionId})
    return live={id:'fixture-360',target:value.target,kind:'rrule',rrule:value.timing.rrule,status:'active',scheduledAt:new Date(start+360000).toISOString()}
  },
  async catalog(){return live?[live]:[]},
  async history(){return {id:live?.id,records}},
  async edit({id,action,patch}){assert.equal(id,live?.id);assert.equal(action,'update');assert.equal(patch.active,false);live.status='paused';paused++;return live},
}
const tieba={
  async thread({thread_id}){return {thread_id,bar:'虚构贴吧'}},
  nextPublicationAt(action){return action.metadata?.scheduled_reply?waitUntil:0},
  async submit(action,{mark_network_started}){
    mark_network_started();sent.push({body:action.body,...action.target,at:clock})
    return {outcome:'confirmed',proof:{source:'server_receipt',accepted:true,code:0,server_id:String(90000+sent.length)}}
  },
}
const activity=new NativeActivity({store,now,publication_runner:(batch,controls)=>social.publicationRunner(batch,controls)})
social=new NativeSocial({store,providers:{tieba},activity,now})
const agent={session:{id:'fictional-owner-conversation',snapshotEvents:()=>session.events}}
const service=new NativeScheduledReplies({store,tieba,social,activity,schedule:()=>host,current_agent:id=>id===agent.session.id?agent:null,owner_entity_id:()=> 'fixture-owner',now})
const before=social.before_send.bind(social)
social.before_send=action=>{service.assertPublication(action);return before(action)}
social.verifyScheduledPublication=action=>service.verifyQueuedPublication(action)
const authority={platform:'harness',owner_authorized:true,actor_entity_id:'fixture-owner',source_scope:'user:user-1'}
const scheduled=(seconds,id)=>records.push({messageId:id,targetSessionId:agent.session.id,scheduledAt:new Date(start+seconds*1000).toISOString(),deliveredAt:new Date(start+seconds*1000).toISOString()})
const tick=()=>activity.tick({idle:false,platform:'tieba',execution:'publication'})

try{
  store.putDocument({id:'settings',type:'settings',value:{enabled:true}})
  store.putDocument({id:'activity',type:'activity',value:{enabled:true}})
  store.putDocument({id:'tieba',type:'platform_settings',value:{platform:'tieba',enabled:true,tieba:{permissions:{reply:true,new_thread:true}}}})
  const consent=(kind,value)=>{session.events=[{type:'user/message',data:{id:'user-1',role:'user',source:{kind},content:[{type:'text',text:'授权贴吧定时回帖：'+JSON.stringify(value)}]}}]}
  consent('schedule',input)
  await assert.rejects(()=>service.create(input,{agent},authority),/主人输入/)
  consent('user',input)
  await assert.rejects(()=>service.create({...input,body:'不同的正文'},{agent},authority),/主人输入/)
  assert.equal((await service.create(input,{agent},authority)).schedule_id,'fixture-360')
  assert.equal((await service.create(input,{agent},authority)).status,'already_scheduled')
  assert.equal(sent.length,0)

  clock=start+355000
  scheduled(350,'early')
  await service.pulse()
  assert.equal((await tick()).dispatched,false)
  const ordinary=await social.execute({kind:'tieba.reply',target:{bar:'虚构贴吧',thread_id:'1111002'},body:'普通回复',idempotency_key:'ordinary-earlier'},{mode:'go',context:{platform:'harness',owner_authorized:true}})
  const topic=await social.execute({kind:'tieba.post',target:{bar:'虚构贴吧',title:'优先主题'},body:'保留定时回复的时段。'},{mode:'go',context:authority})
  assert.equal(activity.prioritizeTiebaPost(topic.action.id).priority,true)
  clock=start+360005
  scheduled(360,'valid-first')
  await service.pulse();await service.pulse()
  assert.deepEqual(activity.queuedTiebaPosts().map(item=>item.action_id),[topic.action.id,ordinary.action.id])
  assert.equal(sent.length,0)
  waitUntil=start+430000
  await tick()
  assert.equal(sent.length,0)
  assert.equal((await tick()).dispatched,false,'ordinary publications cannot take the pending scheduled slot at the shared cooldown boundary')
  clock=waitUntil
  assert.equal((await tick()).status,'completed')
  assert.deepEqual(sent.map(({at,...value})=>value),[{thread_id:input.thread_id,bar:'虚构贴吧',body:'支持'}])
  assert.equal(social.outbox.get(ordinary.action.id).status,'queued')
  assert.equal(social.outbox.get(topic.action.id).status,'queued')
  social.outbox.cancel(topic.action.id,{expected_digest:topic.action.request_digest,reason:'fixture complete'})
  social.outbox.cancel(ordinary.action.id,{expected_digest:ordinary.action.request_digest,reason:'fixture complete'})
  await service.pulse();assert.equal((await tick()).dispatched,false)

  clock=start+720001
  scheduled(720,'valid-second')
  await service.pulse()
  const second=store.db.prepare("SELECT not_before FROM actions WHERE platform='tieba' AND kind='tieba.reply' AND status='queued' AND json_extract(metadata_json,'$.scheduled_reply.scheduled_at')=?").get(start+720000)
  assert.equal(second.not_before,start+730000,'at least five minutes between actual scheduled sends')
  clock=start+850000
  assert.equal((await tick()).status,'blocked')
  assert.equal(sent.length,1)
  clock=start+1080002
  scheduled(1080,'valid-third')
  live.status='ended'
  await service.pulse()
  assert.equal((await tick()).status,'completed')
  assert.equal(sent.length,2)
  clock=start+1200001
  await service.pulse();await service.pulse()
  assert.equal(paused,0)
  assert.equal(live.status,'ended')
  assert.equal((await tick()).dispatched,false)
  assert.equal(sent.length,2)
  console.log('PASS exact owner authorization, native schedule receipt, scoped publication, duplicate protection and hard expiry; simulated only')
}finally{
  store.close()
  fs.rmSync(dir,{recursive:true,force:true})
}
