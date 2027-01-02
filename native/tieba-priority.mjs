import {nativePlatformDocument} from './channel-modules.mjs'
import {tiebaReplyPaused} from './tieba-target.mjs'

// Only the host maps a selector's numeric result back to a real publication.
// Keep the account, action IDs and authorization outside the generated code.
export function tiebaQueueInput(items,ids){
  if(!Array.isArray(ids)||!ids.length||ids.length>8||new Set(ids).size!==ids.length)
    throw Error('请从贴吧待发队列选择 1 至 8 条不重复的原稿')
  const candidates=ids.map((id,i)=>{
    const matches=items.filter(item=>item.action_id===id)
    if(matches.length!==1)throw Error('贴吧候选已变化或不可用，未调整队列，请核对原稿，不要重发。')
    const {action_id,not_before,priority,...item}=matches[0]
    return {choice:i+1,...item}
  })
  return JSON.stringify(candidates)
}

export function tiebaQueueRequest(text){
  if(typeof text!=='string'||text.length>480||/[\r\n？?]|不要|不用|取消|禁止|别给|别再|别插队|不许|不能|不必|暂不|不插队|不优先|只看|只写|只开发|如何|为什么|能否|怎么|如果|假如|优先回复名单/u.test(text))return false
  return /插队|优先(?:发|回)|最先发|排到最前|提到最前/u.test(text.replace(/“[^”]*”|「[^」]*」|"[^"]*"|‘[^’]*’/gu,''))
}

// Only a standalone request about the persistent list can change it.
// A one-time “优先回这条”, a quoted post or an explanation is not a command.
const add=/^(?:请(?:你)?|麻烦你|帮我)?\s*(?:把|将|让)?\s*(?:这个|这位)?\s*(.{1,100}?)\s*[，,]?\s*(?:你)?(?:也)?(?:给我|帮我)?(?:加入|加到|添加到|列入|放进|放入|加进)\s*(?:贴吧)?优先回复名单(?:里|中)?$/
const remove=/^(?:请(?:你)?|麻烦你|帮我)?\s*(?:把|将)?\s*(.{1,100}?)\s*(?:从)?(?:贴吧)?优先回复名单(?:里|中)?(?:移除|移出|删除)$/
const direct=/^(加入|移出|移除|查看|查询)(?:贴吧)?优先回复名单[ \t:：]+(.{1,100})$/
export function tiebaPriorityCommand(text){
  if(typeof text!=='string'||text.length>200||/[\r\n]/.test(text.trim()))return null
  const line=text.trim().replace(/[。！!]$/u,'').trim()
  if(!line.includes('优先回复名单'))return null
  if(/^(?:查看|查询|显示|列出)(?:贴吧)?优先回复名单$/.test(line))return {op:'list'}
  const match=direct.exec(line)
  let target=match?.[2],op=match&&({加入:'add',移出:'remove',移除:'remove',查看:'check',查询:'check'})[match[1]]
  if(!match){
    const include=add.exec(line),exclude=remove.exec(line)
    if(!include&&!exclude)return null
    target=(include??exclude)[1];op=include?'add':'remove'
  }
  target=target.trim()
  const uid=/^(?:贴吧\s*)?UID\s*[:：]?\s*([1-9]\d{0,29})$/iu.exec(target)
  if(uid)return {op,uid:uid[1]}
  const name=target.replace(/^(?:“([^”]+)”|「([^」]+)」|"([^"]+)")$/u,'$1$2$3')
  if(!name||/[，,。！？?；;：:、\p{Cc}]/u.test(name)||/^(?:别|不|禁止|为什么|如果|能否|不要|不用|暂时|取消|如何|怎么|没有|谁)/u.test(name))return null
  return {op,name}
}

const display=row=>'「'+row.display_name.replace(/[\p{Cc}\p{Cf}「」]/gu,'').slice(0,80).toWellFormed()+'」 UID '+row.platform_uid
export function applyTiebaPriority(store,owner){
  const command=tiebaPriorityCommand(owner?.text)
  const local=store.getPlatformIdentity('harness','local-owner')
  if(!command||owner.platform!=='harness'||owner.conversation_id!=='local-owner'||owner.actor_uid!=='local-owner'||
    local?.role!=='owner'||local.entity_id!==owner.actor_entity_id||!owner.source_message_id||
    owner.source_scope!=='user:'+owner.source_message_id)throw Error('仅允许本机主人直接调整贴吧优先回复名单')
  return store.transaction(()=>{
    if(command.op==='list'){
      const entries=store.db.prepare(`SELECT display_name,platform_uid FROM platform_identities WHERE namespace='tieba'
        AND role='person' AND json_type(metadata_json,'$.owner_priority_reply')='true' ORDER BY display_name,platform_uid`).all()
      return entries.length?'贴吧优先回复名单共 '+entries.length+' 人。\n'+entries.map(display).join('\n'):'贴吧优先回复名单为空。'
    }
    let uid=command.uid
    if(!uid){
      const rows=store.db.prepare("SELECT platform_uid FROM platform_identities WHERE namespace='tieba' AND display_name=? LIMIT 2").all(command.name)
      if(rows.length!==1)return (rows.length?'有多位同名贴吧用户。':'未找到这个完整的贴吧昵称。')+'请用 UID 指定已登记的账号，名单未更改。'
      uid=rows[0].platform_uid
    }
    const row=store.getPlatformIdentity('tieba',uid),config=nativePlatformDocument(store,'tieba')?.value
    if(!/^[1-9]\d{0,29}$/.test(uid)||row?.role!=='person'||row.entity_id===config?.account_entity_id||
      store.listPlatformIdentities({entity_id:row.entity_id,role:'owner',limit:1}).length)
      return '只能指定已登记的普通贴吧用户，名单未更改。'
    const present=row.metadata.owner_priority_reply===true
    const who=display(row)
    const note=tiebaReplyPaused(config?.tieba,uid,store.now())?'该用户仍处于暂停或忽略状态。':''
    if(command.op==='check'||present===(command.op==='add'))return who+(present?' 已在':' 不在')+'贴吧优先回复名单中。'+note
    const metadata={...row.metadata}
    if(command.op==='add')metadata.owner_priority_reply=true
    else delete metadata.owner_priority_reply
    store.upsertPlatformIdentity({namespace:'tieba',platform_uid:uid,entity_id:row.entity_id,metadata})
    if((store.getPlatformIdentity('tieba',uid)?.metadata.owner_priority_reply===true)!==(command.op==='add'))
      throw Error('名单回读不一致')
    return command.op==='add'?'已将'+who+'加入贴吧优先回复名单。符合条件的公开来信将优先生成、优先发送。'+note:'已将'+who+'移出贴吧优先回复名单。'+note
  })
}
