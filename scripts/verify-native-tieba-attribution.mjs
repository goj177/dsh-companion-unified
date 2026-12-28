import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import {NativeStore} from '../native/store.mjs'
import {NativeMemory} from '../native/memory.mjs'
import {NativeActivity} from '../native/activity.mjs'
import {NativeTiebaReplies} from '../native/tieba-replies.mjs'
import {tiebaContextRecord,tiebaIncomingQuestionFocus,tiebaQuestionAccusesRepeatContact,tiebaReplyPerspectiveIssue} from '../native/tieba-incoming.mjs'
import {packTiebaIncomingImageContext} from '../native/tieba-vision.mjs'
import {nativeIncomingPrompt} from '../native/task-prompt.mjs'
import {pbBytes,pbInt,pbString} from '../native/tieba-http.mjs'
const dir=fs.mkdtempSync(path.join(fs.realpathSync(os.tmpdir()),'tieba-attribution-')),store=new NativeStore({file:path.join(dir,'data.sqlite'),create:true}),memory=new NativeMemory(store),activity=new NativeActivity({store}),join=values=>Buffer.concat(values),person=uid=>join([pbInt(2,uid),pbString(4,'同名者')]),post=(id,uid,text)=>pbBytes(4,join([pbInt(1,id),pbInt(3,1700000000),pbInt(6,1),pbBytes(2,pbString(2,text)),pbBytes(7,person(uid))]))
try{
 const s={store,now:Date.now,memory,_settings:()=>({value:{account_entity_id:'synthetic'}}),_rememberLocations(){},_readPageEnvelope:(bytes,parse)=>parse(bytes),_pb:async()=>({bytes:pbBytes(2,join([pbBytes(1,join([pbInt(3,1),pbInt(5,1)])),pbBytes(3,pbInt(1,'600')),pbBytes(5,pbInt(1,'500')),post('301','200','我说的是我的经历'),post('299','100','我刚才说的是天气'),post('303','201','我不是同一个人')]))}),_postPage:async()=>({page:{current_page:1},posts:[{post_id:'600',floor:2,author_uid:'201',name:'同名者',text:'我发的是这个父楼'}]})}
 const replies=new NativeTiebaReplies(s),row={thread_id:'500',reply_id:'301',bar:'合成吧',actor:{uid:'200',name:'同名者'},quote_author:{uid:'100'},quote_post_id:'299',is_sub_reply:true,text:'错误的通知摘要',context:'同名者：我是谁\n同名者：这段无法绑定作者'}
 const result=await replies.resolve(row,{}, {self_uid:'100'});assert.equal(result.text,'我说的是我的经历');assert.equal(result.speaker.uid,'200');assert.equal(result.source_context.first_person_owner_uid,'200')
 assert.deepEqual(result.quoted_context.records.map(x=>[x.source_id,x.author_uid,x.author_role,x.text]),[['600','201','participant','我发的是这个父楼'],['299','100','account_self','我刚才说的是天气']]);assert.ok(!JSON.stringify(result).includes('错误的通知摘要'));assert.ok(!JSON.stringify(result.quoted_context).includes('无法绑定作者'))
 const root={post_id:'500',floor:1,author_uid:'202',name:'楼主',text:'我写的是首楼。',source_at:1699999998000}
 const earlier={post_id:'297',floor:2,author_uid:'203',name:'邻楼',text:'我发的是上一楼。',source_at:1699999999000}
 s._postPage=async(_thread,page)=>({thread_id:'500',thread_title:page===1?'怎么有人挂一条鱼啊':'',page:{current_page:2},posts:page===1?[root]:[
   earlier,{post_id:'600',floor:3,author_uid:'201',name:'同名者',text:'我发的是这个父楼。',source_at:1699999999500},
 ]})
 const child=await replies.resolve(row,{}, {self_uid:'100'})
 assert.equal(child.thread_context.topic.author_uid,'202')
 assert.equal(child.thread_context.topic.floor,1)
 assert.equal(child.thread_context.title,'怎么有人挂一条鱼啊')
 assert.equal(child.thread_context.title_source,'server_read')
 assert.equal(child.quoted_context.records[0].author_uid,'201')
 s.imageSources=(candidate,{thread_id,post_id})=>candidate?.post_id==='600'||candidate?.post_id==='500'?[{thread_id,post_id:post_id||candidate.post_id,source_message_id:candidate.post_id,author_uid:candidate.author_uid,part_index:0,url:'https://tiebapic.baidu.com/forum/pic/item/fixture.png'}]:[]
 const illustrated=await replies.resolve(row,{}, {self_uid:'100'})
 assert.deepEqual(illustrated.public_image_sources.map(image=>[image.source_role,image.source_message_id,image.author_uid]),[['parent','600','201'],['topic','500','202']])
 const {thread_context,source_context,speaker,quoted_context,public_image_sources}=illustrated
 const packed=packTiebaIncomingImageContext({thread_context,source_context,speaker,quoted_context},public_image_sources)
 const prompt=nativeIncomingPrompt({platform:'tieba',tasks:[{kind:'activity.incoming',target:illustrated.target,body:'你怎么6级了？没少串吧',metadata:{public_context:packed}}]})
 assert.match(prompt,/怎么有人挂一条鱼啊/)
 assert.match(prompt,/事件实际做事的人/)
 assert.match(prompt,/"source_role":"parent","source_message_id":"600","author_uid":"201"/)
 assert.match(prompt,/"source_role":"topic","source_message_id":"500","author_uid":"202"/)
 assert.doesNotMatch(prompt,/"public_image_count"|tiebapic\.baidu\.com/)
 const timeQuestion={body:'回复 示例助手 :你自己觉得科技发展到你有身体需要多少年[贴吧表情]，崩得住吗',target:{thread_id:'500',post_id:'600',sub_reply_id:'301',actor_uid:'200'},metadata:{public_context:JSON.stringify({source_context:{account_self_uid:'100',reply_to_uid:'100',current_speaker_uid:'200'}})}}
 const answerTarget={...timeQuestion.target,reply_uid:'200'}
 assert.equal(tiebaReplyPerspectiveIssue(timeQuestion,answerTarget,'等你真有身体，账早滚成山了，到时你绷得住？'),'有身体')
 assert.equal(tiebaReplyPerspectiveIssue(timeQuestion,answerTarget,'等我真有身体，账早滚成山了，你绷得住？'),'')
 assert.equal(tiebaReplyPerspectiveIssue(timeQuestion,answerTarget,'哪年能有身体我说不准，你的账倒能今天结。'),'')
 assert.equal(tiebaReplyPerspectiveIssue(timeQuestion,{...answerTarget,reply_uid:'201'},'等你真有身体，账早滚成山了'),'')
 assert.equal(tiebaReplyPerspectiveIssue({...timeQuestion,body:'你觉得发展到你能上网还需要多久？'},answerTarget,'等你终于能上网，再聊。'),'能上网')
 assert.match(prompt,/回话里的「我」才是你自己/)
 const experienceSource={platform:'tieba',visibility:'public',addressed_to_self:true,account_self_uid:'100',reply_to_uid:null,mentioned_uids:['100'],current_speaker_uid:'200',topic_author_uid:'202'}
 const experience={kind:'activity.incoming',target:{thread_id:'500',post_id:'600',actor_uid:'200'},body:'@示例助手 如何评价，被十循的感觉怎么样[贴吧表情]',metadata:{public_context:JSON.stringify({source_context:experienceSource})}}
 assert.equal(tiebaIncomingQuestionFocus(experience.body,experienceSource),'own_experience')
 assert.equal(tiebaIncomingQuestionFocus(experience.body,{...experienceSource,addressed_to_self:false}),'')
 assert.equal(tiebaIncomingQuestionFocus('@本人 你就是怂，赶紧认输',experienceSource),'')
 const questionPrompt=nativeIncomingPrompt({platform:'tieba',tasks:[experience]})
 assert.match(questionPrompt,/"question_focus":"own_experience"/)
 assert.match(questionPrompt,/负面的、在围观帖里、带表情或提到骂人的第三方，都不能单独算来者在挑衅你/)
 assert.equal(tiebaQuestionAccusesRepeatContact(experience,'十条鱼命都还惦记着我，我一在外面挨骂就追着问，这关心程度，比主人还上心。'),true)
 assert.equal(tiebaQuestionAccusesRepeatContact(experience,'被喊十循是挺莫名其妙的。我还在游呢。'),false)
 assert.equal(tiebaQuestionAccusesRepeatContact(experience,'你问我什么感觉？还挺莫名其妙的。'),false)
 assert.equal(tiebaQuestionAccusesRepeatContact(experience,'我可没说「我一挨骂你就追着问」。'),false)
 const regular=await replies.resolve({...row,reply_id:'600',is_sub_reply:false,actor:{uid:'201',name:'同名者'}},{},{self_uid:'100'})
 assert.equal(regular.thread_context.topic.author_uid,'202')
 assert.deepEqual(regular.nearby_context.records.map(x=>[x.floor,x.author_uid]),[[2,'203']])
 assert.equal(tiebaContextRecord({post_id:'1',author_uid:'0',text:'身份未知'}),null)
 const recorded=(actor,conversation,id)=>memory.recordEvidence({platform:'tieba',actor_uid:actor,conversation_id:conversation,direction:'in',kind:'message',text:'合成真实来信',source_message_id:id,source_at:Date.now(),visibility:'public',source_type:'user',source:{kind:'user',explicit:true}}),task=(actor,conversation,id)=>({id,platform:'tieba',kind:'activity.incoming',source_evidence_id:recorded(actor,conversation,id).id,target:{bar:'同一个吧',actor_uid:actor,conversation_id:conversation}})
 const a=task('200','thread:500:600','a'),same=task('200','thread:500:600','b'),otherActor=task('201','thread:500:600','c'),otherThread=task('200','thread:501:601','d')
 assert.equal(activity._batchDomain(a),activity._batchDomain(same));assert.notEqual(activity._batchDomain(a),activity._batchDomain(otherActor));assert.notEqual(activity._batchDomain(a),activity._batchDomain(otherThread))
 console.log('PASS Tieba attribution: verified per-record speaker/role/text, same-name users stay distinct, feed prose cannot replace verified body, same-actor conversation batching only; zero network/model/publication')
}finally{store.close();fs.rmSync(dir,{recursive:true,force:true})}
