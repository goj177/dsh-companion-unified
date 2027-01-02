import assert from 'node:assert/strict'

const account='910010001',peer='910010002',ref='fixture-public-inbox'
const thread='910010010',parent='910010011',quote='910010012',bar='合成观测吧'
const historical='910010020',oldIncoming='910010021',oldOutboxTarget='910010022'
const atWatermark='910010023',afterWatermark='910010024',ownMessage='910010025'

function publicReplyTransport({pbFields,pbInt,pbBytes,pbString},feed,identity,onResolve){
  const bytes=parts=>Buffer.concat(parts)
  const page=()=>bytes([pbInt(3,1),pbInt(5,1),pbInt(6,0)])
  const person=uid=>bytes([pbInt(2,uid),pbString(4,'合成用户')])
  const child=(id,uid,at,text)=>pbBytes(4,bytes([pbInt(1,id),pbInt(3,at),pbBytes(2,pbString(2,text)),pbBytes(7,person(uid))]))
  const notification=({id,uid,at,text})=>pbBytes(2,bytes([pbInt(1,thread),pbInt(2,id),pbInt(3,at),pbString(5,bar),
    pbString(6,text),pbInt(7,1),pbBytes(9,person(uid)),pbInt(14,quote),pbBytes(15,person(account))]))
  return async(input,options={})=>{
    const {hostname,pathname,searchParams}=new URL(input)
    const endpoint=pathname.slice(1)
    if(hostname==='tieba.baidu.com'&&endpoint==='mo/q/newmoindex')return Response.json({data:{id:identity(),name:'合成登录账号'}})
    if(hostname==='tieba.baidu.com'&&endpoint==='home/msg')return Response.json({no:0,data:{content:'',page:{pn:Number(searchParams.get('pn')),has_more:0}}})
    assert.equal(hostname,'tiebac.baidu.com')
    assert.equal(options.method,'POST')
    const [request]=options.body.values(),body=pbFields(pbFields(Buffer.from(await request.arrayBuffer()))[0].bytes)
    const field=n=>body.find(row=>row.field===n)?.value?.toString()
    if(endpoint==='c/u/feed/replyme'){
      assert.equal(field(1),'1')
      return new Response(pbBytes(2,bytes([pbBytes(1,page()),...feed().map(notification)])))
    }
    if(endpoint==='c/f/pb/floor'){
      assert.equal(field(1),thread)
      const item=feed().find(row=>row.id===field(2))
      assert.ok(item)
      onResolve(item.id)
      return new Response(pbBytes(2,bytes([pbBytes(1,page()),pbBytes(3,pbInt(1,parent)),pbBytes(5,pbInt(1,thread)),
        pbBytes(6,pbInt(1,'77')),child(item.id,item.uid,item.at,item.text),child(quote,account,item.at-1,'更早的合成对话')])))
    }
    assert.equal(endpoint,'c/f/pb/page','fixture permits only public inbox reads')
    assert.equal(field(7),parent)
    assert.equal(field(18),'0')
    const floor=bytes([pbInt(1,parent),pbInt(3,2),pbInt(4,feed().at(-1).at-10),pbInt(19,account),pbBytes(5,pbString(2,'合成原父楼'))])
    return new Response(pbBytes(2,bytes([pbBytes(2,pbInt(1,'77')),pbBytes(3,page()),pbBytes(6,floor)])))
  }
}

export async function verifyTiebaPublicResume({legacy,candidate,load,withCore,timestamp}){
  let clock=timestamp,identity=account,notifications=[]
  const now=()=>clock,resolved=[]
  const notice=(id,at,uid=peer)=>({id,at:at/1000,uid,text:'这是只用于离线验收的公开来信 '+id})
  const oldBoundary=timestamp+60_000,newBoundary=oldBoundary+30_000
  const seedRow=notice(historical,timestamp),oldRow=notice(oldIncoming,oldBoundary)
  let original,firstResume

  async function withProvider(installation,check){
    const [{NativeTieba},{NativeActivity},{NativeOutbox},wire]=await Promise.all(['tieba','activity','outbox','tieba-http'].map(name=>load(installation,name)))
    return withCore(installation,'tieba-public-resume',async({store})=>{
      const activity=new NativeActivity({store,now}),outbox=new NativeOutbox({store,now})
      const fetcher=publicReplyTransport(wire,()=>notifications,()=>identity,id=>resolved.push(id))
      const tieba=new NativeTieba({store,activity,fetcher,now,credentials:request=>{
        assert.equal(request,ref)
        return {cookie_header:'BDUSS=offline-fixture'}
      }})
      try{await check({tieba,activity,outbox,store})}finally{tieba.close()}
    })
  }

  const incomingIds=store=>store.db.prepare(`SELECT id,json_extract(target_json,'$.source_message_id') AS source FROM actions
    WHERE platform='tieba' AND kind='activity.incoming' AND json_extract(metadata_json,'$.execution')='model' ORDER BY source`).all()
  const inboundEvidence=store=>store.db.prepare(`SELECT source_message_id FROM evidence WHERE platform='tieba' AND direction='in'
    AND visibility='public' AND source_type='user' ORDER BY source_message_id`).all().map(row=>row.source_message_id)
  const checkPending=(activity,outbox)=>{
    assert.deepEqual(activity.get(original.incoming.id),original.incoming)
    assert.deepEqual(activity.get(original.carrier.id),original.carrier)
    assert.deepEqual(outbox.get(original.action.id,{internal:true}),original.action)
  }

  await withProvider(legacy,async({tieba,activity,outbox,store})=>{
    // Fresh modular releases leave all channels uninstalled. Model a user
    // who already installed Tieba before switching to the candidate.
    if(legacy.manifest.files?.includes('native/channel-modules.mjs')){
      const {NativeChannelModules}=await load(legacy,'channel-modules')
      const modules=new NativeChannelModules({store}),row=modules.list().find(module=>module.id==='tieba')
      if(!row.installed)modules.change({id:'tieba',operation:'install',expected_revision:row.revision})
    }
    const binding=store.upsertPlatformIdentity({namespace:'tieba',platform_uid:account,role:'account',display_name:'合成登录账号'})
    const settings=store.getDocument('tieba')
    store.putDocument({id:settings.id,type:settings.type,expected_revision:settings.revision,
      value:{...settings.value,enabled:true,account_entity_id:binding.entity_id,credential_ref:ref,
        tieba:{...settings.value.tieba,comment_inbox:{enabled:true,poll_interval_ms:60000,seed_on_start:true,max_pages:10},requests:{gap_ms:0}}}})
    const activitySettings=store.getDocument('activity')
    store.putDocument({id:activitySettings.id,type:activitySettings.type,expected_revision:activitySettings.revision,
      value:{...activitySettings.value,enabled:true}})
    notifications=[seedRow]
    const seeded=await tieba.pollReplies({force:true})
    assert.equal(seeded.seeded,true)
    assert.equal(seeded.queued,0)
    clock=oldBoundary
    notifications=[oldRow,seedRow]
    assert.equal((await tieba.pollReplies({force:true})).queued,1)
    const checkpoint=tieba.replies.state()
    assert.equal(checkpoint.value.watermark_at,oldBoundary)
    assert.deepEqual(checkpoint.value.seen_ids,[historical,oldIncoming])
    const rows=incomingIds(store)
    assert.deepEqual(rows.map(row=>row.source),[oldIncoming])
    const incoming=activity.get(rows[0].id)
    assert.equal(incoming.status,'queued')
    assert.equal(incoming.target.post_id,parent)
    assert.equal(incoming.target.sub_reply_id,oldIncoming)
    assert.equal(incoming.target.actor_uid,peer)
    const prepared=outbox.prepare({platform:'tieba',kind:'tieba.reply',approval:'required',not_before:clock+300_000,
      target:{bar,thread_id:thread,post_id:parent,sub_reply_id:oldOutboxTarget,reply_uid:peer},
      body:'保留合成的原待发稿',idempotency_key:'fixture-tieba-pending-publication'}).action
    const {authorization}=outbox.approve(prepared.id,{expected_digest:prepared.request_digest})
    assert.ok(authorization)
    const {task}=activity.enqueuePublication({platform:'tieba',action_id:prepared.id})
    const {task:carrier}=activity.activatePublication(task.id,{expected_digest:task.request_digest})
    const action=outbox.get(prepared.id,{internal:true})
    assert.equal(carrier.status,'queued')
    assert.equal(action.status,'queued')
    assert.notEqual(action.metadata.network_started,true)
    original={checkpoint,incoming,carrier,action}
  })

  clock=newBoundary+60_000
  notifications=[notice(afterWatermark,newBoundary),notice(ownMessage,newBoundary,account),notice(atWatermark,oldBoundary),
    notice(oldOutboxTarget,oldBoundary),oldRow,seedRow]
  await withProvider(candidate,async({tieba,activity,outbox,store})=>{
    assert.deepEqual(tieba.replies.state(),original.checkpoint,'upgrade lost the account-scoped notification checkpoint')
    checkPending(activity,outbox)
    identity='910010003'
    await assert.rejects(tieba.pollReplies({force:true}),error=>error.code==='account_mismatch')
    assert.deepEqual(tieba.replies.state(),original.checkpoint)
    assert.deepEqual(incomingIds(store).map(row=>row.source),[oldIncoming])
    identity=account
    const resumed=await tieba.pollReplies({force:true})
    assert.equal(resumed.seeded,false)
    assert.equal(resumed.unresolved,0)
    assert.equal(resumed.already_handled,2,'the owned notification and already prepared target must stay out of intake')
    assert.equal(resumed.queued,2,'a new notification at the watermark and one after it must each queue once')
    assert.deepEqual(resolved,[oldIncoming,atWatermark,afterWatermark])
    const checkpoint=tieba.replies.state()
    assert.equal(checkpoint.id,original.checkpoint.id)
    assert.equal(checkpoint.value.watermark_at,newBoundary)
    assert.equal(checkpoint.value.last_poll_at,clock)
    assert.deepEqual([...checkpoint.value.seen_ids].sort(),[historical,oldIncoming,oldOutboxTarget,atWatermark,afterWatermark,ownMessage])
    const expected=[oldIncoming,atWatermark,afterWatermark]
    const rows=incomingIds(store)
    assert.deepEqual(rows.map(row=>row.source),expected)
    assert.deepEqual(inboundEvidence(store),expected.map(id=>'reply:'+id))
    checkPending(activity,outbox)
    firstResume={checkpoint,rows}
  })

  clock+=60_000
  await withProvider(candidate,async({tieba,activity,outbox,store})=>{
    assert.deepEqual(tieba.replies.state(),firstResume.checkpoint,'restart lost the advanced notification checkpoint')
    const replayed=await tieba.pollReplies({force:true})
    assert.equal(replayed.seeded,false)
    assert.equal(replayed.queued,0)
    assert.equal(replayed.unresolved,0)
    assert.deepEqual(resolved,[oldIncoming,atWatermark,afterWatermark])
    assert.deepEqual(incomingIds(store),firstResume.rows)
    assert.deepEqual(tieba.replies.state().value,{...firstResume.checkpoint.value,last_poll_at:clock})
    checkPending(activity,outbox)

    const {NativeActivity}=await load(candidate,'activity')
    let dispatched=0
    const worker=new NativeActivity({store,now,publication_runner:({publication,tasks},controls)=>{
      assert.equal(tasks[0].id,original.carrier.id)
      assert.deepEqual(publication,original.action)
      controls.mark_started()
      const lease=outbox.lease(publication.id,{authorization:publication.approval_token,expected_digest:publication.request_digest})
      assert.equal(lease.allowed,true)
      outbox.markNetworkStarted(publication.id,lease.lease_token)
      outbox.finish(publication.id,{lease_token:lease.lease_token,outcome:'confirmed',
        proof:{source:'server_receipt',accepted:true,server_id:'910010026',thread_id:thread}})
      dispatched++
      return {status:'completed'}
    }})
    clock=original.action.not_before
    const tick=()=>worker.tick({idle:false,platform:'tieba',execution:'publication'})
    assert.equal((await tick()).status,'completed')
    assert.equal((await tick()).dispatched,false)
    assert.equal(dispatched,1,'the original queued publication should be dispatched only once')
    assert.equal(activity.get(original.carrier.id).status,'completed')
    assert.equal(outbox.get(original.action.id).status,'confirmed')
    assert.deepEqual(incomingIds(store),firstResume.rows)
  })
}
