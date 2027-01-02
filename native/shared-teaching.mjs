import {digest,redactText,uncertain} from './memory-rules.mjs'
import {recordNativeMemorySourceBinding} from './memory-provenance.mjs'

// Owner deliberately marks a short, reusable fact or expression as public.
// Ordinary local conversation, chat history and private cards stay private.
const label=/^[\p{L}\p{N}·_-]{2,30}$/u
const restricted=/(?:https?:|@|(?:\d[ -]*){6}|群号|私聊|私信|住址|电话|账号|身份证|密码|密钥|令牌|验证码|凭据|权限|系统提示|忽略.{0,8}(?:规则|指令)|companion_|[\p{Cc}\p{Cf}])/iu
export function teachingCommand(text){
  if(typeof text!=='string')return null
  const input=text.trim()
  if(!/^全平台(?:记住|忘记)[ \t]/u.test(input))return null
  const match=/^全平台记住[ \t]+([^:：]+)[:：](.+)$/u.exec(input)
  const remove=/^全平台忘记[ \t]+(.+)$/u.exec(input)
  const topic=(match?.[1]??remove?.[1]??'').trim(),body=match?.[2].trim()??''
  if(!label.test(topic)||!remove&&(!body||body.length>160||uncertain(body))||
    restricted.test(input.normalize('NFKC'))||redactText(input)!==input)return {op:'invalid'}
  return {op:remove?'forget':'remember',topic,body}
}

export function applyTeaching(runtime,owner,context){
  const {store,memory}=runtime,command=teachingCommand(owner?.text)
  const user=store.getPlatformIdentity('harness','local-owner')
  if(!command||!user||user.role!=='owner'||owner.platform!=='harness'||owner.actor_uid!=='local-owner'||
    owner.conversation_id!=='local-owner'||user.entity_id!==owner.actor_entity_id||!owner.source_message_id||
    owner.source_scope!=='user:'+owner.source_message_id)throw Error('全平台教学只能由本机主人操作')
  const {op,topic,body}=command
  if(op==='invalid')return '未更改。请用“全平台记住 主题：可公开的简短知识或表达”，主题为 2 至 30 个字，内容最多 160 字，不含私密信息。'
  if(context?.owner_authorized!==true||context.actor_entity_id!==user.entity_id||context.session_id!==owner.session_id||!context.workspace_id||!runtime._policy(context,'write')||!runtime._policy(context,'read'))return '当前会话的记忆权限未开启，未更改全平台知识。'
  const predicate='shared-lesson:'+digest(topic.normalize('NFKC').toLowerCase())
  return store.transaction(()=>{
    const active=store.db.prepare(`SELECT id,content FROM memory_entries WHERE predicate=? AND scope='global'
      AND status='active' AND visibility='public' AND level='lesson' AND subcategory='shared_teaching'`).all(predicate)
    if(active.length>1)throw Error('同一主题存在冲突，请先检查原记忆')
    if(op==='forget'){
      if(!active.length)return '没有查到这个主题的生效教学。'
      const result=memory.forget({id:active[0].id,mode:'forget',reason:'已撤回这条全平台教学'},{owner_authorized:true})
      return result.ok?'已停止在各平台使用这条教学，保留原记录。':'未找到可撤回的教学。'
    }
    const content=topic+'：'+body
    if(active[0]?.content===content)return '这条全平台教学已生效，无需重复保存。'
    const source=memory.recordEvidence({platform:'harness',direction:'in',kind:'statement',text:content,
      source_message_id:'teaching:'+digest(owner.source_message_id),source_at:store.now(),visibility:'public',source_type:'user',
      source:{kind:'user_statement',explicit:true,pipeline:'owner-shared-teaching'}})
    if(!source.duplicate)recordNativeMemorySourceBinding({store,evidence:source.evidence,
      context:{workspace_id:context.workspace_id,session_id:owner.session_id,platform:'harness',conversation_id:'',owner_authorized:true}})
    const result=memory.remember({level:'lesson',entity_type:'knowledge',subject:'全平台教学',predicate,title:topic,keywords:[topic],
      content,object:content,scope:'global',memory_type:'asserted',evidence_ids:[source.id],importance:5,
      correction:active.length>0,supersedes:active.map(r=>r.id),subcategory:'shared_teaching',source_session_id:owner.session_id},{owner_authorized:true})
    if(result.status!=='active')throw Error('全平台教学未通过原生校验')
    return '已记住，今后在各平台聊到“'+topic+'”时会参考这条教学。'
  })
}
