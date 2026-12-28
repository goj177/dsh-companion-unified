import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import {NativeStore} from '../native/store.mjs'
import {NativeActivity} from '../native/activity.mjs'
import {NativeTieba} from '../native/tieba.mjs'
import {lowInformationTiebaReply} from '../native/tieba-incoming.mjs'

for(const text of ['3','333','666','６６６','回复 助手 :666！','666 [贴吧表情]','帮顶','经验+3'])assert.equal(lowInformationTiebaReply({text}),true,text)
for(const text of ['傻B','sb','你妈','滚','狗ai','你个傻B，什么都没看懂还瞎说。'.repeat(30),'666？','你这话真666','我选3','收到','[图片]','666 https://example.test/image'])assert.equal(lowInformationTiebaReply({text}),false,text)
assert.equal(lowInformationTiebaReply({text:'3'},{previous_text:'你选哪个编号？'}),false)
assert.equal(lowInformationTiebaReply({text:'666',content_parts:[{type:3,src:'https://example.test/image'}]}),false)
const dir=fs.mkdtempSync(path.join(fs.realpathSync(os.tmpdir()),'tieba-low-info-')),at=Date.now(),store=new NativeStore({file:path.join(dir,'data.sqlite'),create:true,now:()=>at}),activity=new NativeActivity({store,now:()=>at});let resolves=0
const account=store.upsertPlatformIdentity({namespace:'tieba',platform_uid:'100',role:'account',display_name:'合成账号'})
store.putDocument({id:'settings',type:'settings',value:{enabled:true,memory:{enabled:true}}})
store.putDocument({id:'tieba',type:'platform_settings',value:{platform:'tieba',enabled:true,account_entity_id:account.entity_id,credential_ref:'synthetic',tieba:{comment_inbox:{enabled:true,seed_on_start:false}}}})
const service=new NativeTieba({store,activity,credentials:()=>{throw Error('no real credentials')},fetcher:()=>{throw Error('no real network')},now:()=>at})
try{
 service._credential=async()=>({secret_ref:'synthetic'});service._self=async()=>({uid:'100'})
 const rows=['3','666','傻B','你妈'].map((text,index)=>({reply_id:String(1000+index),thread_id:'500',bar:'合成吧',actor:{uid:'200',name:'合成来者'},quote_author:{uid:'100'},quote_post_id:'600',source_at:at,text,content_parts:[]}))
 service.replies.readPage=async()=>({items:rows,page:1,has_more:false})
 service.replies.resolve=async row=>{resolves++;return{target:{bar:row.bar,thread_id:row.thread_id,post_id:'600',sub_reply_id:row.reply_id,reply_uid:'200'},source_context:{addressed_to_self:true,account_self_uid:'100'},public_image_sources:[]}}
 const result=await service.pollReplies();assert.equal(result.filtered_low_information,2);assert.equal(result.queued,2);assert.equal(resolves,2,'water notifications must not fetch parent/subreply context or wake a model')
 assert.equal(store.db.prepare("SELECT count(*) n FROM journal_events WHERE source_type='native_tieba_replies' AND json_extract(metadata_json,'$.subtype')='low_information_skipped'").get().n,2)
 assert.equal((await service.pollReplies({force:true})).queued,0);assert.equal(resolves,2,'filtered notifications retain their dedupe checkpoint')
 console.log('PASS low-information Tieba replies: pure water skipped before context/model, short insults/questions/images and numeric answers retained, decisions audited and deduplicated; zero network/model/publication')
}finally{service.close();store.close();fs.rmSync(dir,{recursive:true,force:true})}
