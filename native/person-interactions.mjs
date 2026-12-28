import {ownerPeopleDetail} from './people-detail.mjs'
import {redactText} from './memory-rules.mjs'
import {historyStart} from './history-window.mjs'

const labels={tieba:'贴吧',bilibili:'B站',qq:'QQ'}
const patterns={tieba:/贴吧|tieba/i,bilibili:/[bB]\s*站|哔哩哔哩|bilibili/i,qq:/QQ/i}
const quoted=/(?:昵称|网名|用户名|账号|UID)\s*(?:(?:完全|严格|精确)?(?:等于|叫作?|名为|为|是)|为)?\s*[“「‘"]([^”」’"\r\n]{1,96})[”」’"]/giu
export function localInteractionIntent(text){
  if(typeof text!=='string'||text.length>1600||!/(?:本地|本机)/u.test(text)||!/(?:互动|往来|聊过|回复过|回过|来信)/u.test(text))return null
  if(/发给|发到|转发|代发|转述给|只(?:看|要|限)公开|排除|不含|不包括|除了|除去|不要查|不查/u.test(text))return null
  const matches=[...text.matchAll(quoted)]
  const numeric=matches.length?null:text.match(/\bUID\s*(?:为|是|等于|[:：])?\s*([1-9]\d{0,29})(?!\d)/i)
  if(matches.length!==1&&!numeric)return null
  const query=(numeric?.[1]??matches[0][1]).trim()
  if(!query||redactText(query)!==query)return null
  const by=numeric||/^uid/i.test(matches[0][0])?'uid':'nickname'
  if(by==='uid'&&!/^[1-9]\d{0,29}$/.test(query))return null
  const scopeText=text.replace(numeric?.[0]??matches[0][0],'')
  if(/[“「‘"][^”」’"\r\n]+[”」’"]/u.test(scopeText))return null
  const platforms=Object.keys(patterns).filter(key=>patterns[key].test(scopeText))
  if(!platforms.length)return null
  const sentences=text.split(/[。！？!?\n]+/u).map(s=>s.trim()).filter(Boolean)
  const simple=sentences.filter(s=>s.includes(query)).length===1&&sentences.every(s=>s.includes(query)||
    /^(?:请)?(?:简短|简要)回答(?:[，,]\s*区分同名或近似昵称)?$|^(?:如果|若)?查不到就说查不到$|^(?:只使用|只查)[^，,。]{0,24}本地资料(?:[，,]\s*(?:无需|不用)访问外部平台)?$/u.test(s))
  const localOnly=simple&&!/顺便|另外|接着|然后|同时还|生成|导出|写一|删除|修改|收藏|设置提醒/u.test(scopeText)&&
    /(?:只读(?:查询|检索)?本地|只(?:使用|查|查询|检索)[^。！？\n]{0,12}本地)/u.test(text)
  return {query,by,platforms,near:by==='nickname'&&/近似|相近|相似/u.test(scopeText),localOnly}
}

function pairs(value){
  const chars=[...value.toLowerCase()]
  return new Set(chars.slice(1).map((char,i)=>chars[i]+char))
}
function nearNames(store,platform,query){
  const wanted=pairs(query),best=new Map()
  if(wanted.size<2)return []
  const names=store.db.prepare(`SELECT DISTINCT p.display_name FROM platform_identities p JOIN entities e ON e.id=p.entity_id
    WHERE p.namespace=? AND p.role<>'account' AND e.kind='person' AND length(p.display_name) BETWEEN 2 AND 96`).iterate(platform)
  for(const {display_name:name} of names){
    const parts=pairs(name),overlap=[...wanted].filter(term=>parts.has(term)).length
    const score=2*overlap/(wanted.size+parts.size)
    if(overlap>=2&&score>=0.36&&name.toLowerCase()!==query.toLowerCase()&&redactText(name)===name)best.set(name,score)
  }
  return [...best].sort((a,b)=>b[1]-a[1]||a[0].localeCompare(b[0])).slice(0,3).map(([name])=>name)
}

/** Called only from a verified, private owner turn. Every result is scoped to
 * one platform UID. Matching words in a message do not identify its author. */
export function localInteractionFacts(store,intent,trusted){
  if(!intent||trusted?.platform!=='harness'||trusted.owner_authorized!==true||trusted.conversation_id!=='local-owner'||trusted.read_memory===false||historyStart(store))return null
  return store.readSnapshot(()=>{
    const groups=[]
    for(const platform of intent.platforms){
      const alias=intent.by==='nickname'?` OR EXISTS (SELECT 1 FROM past WHERE past.actor_uid=p.platform_uid AND (past.actor_entity_id IS NULL OR past.actor_entity_id=e.id))`:''
      const prior=intent.by==='nickname'?`WITH past AS MATERIALIZED (SELECT actor_uid,actor_entity_id FROM evidence
        WHERE platform=? AND direction='in' AND source_type='user' AND kind IN ('message','statement','user_statement','comment','reply')
        AND visibility<>'secret' AND status NOT IN ('rejected','failed','forgotten','unknown')
        AND json_extract(source_json,'$.kind') IN ('user','human','user_statement') AND json_extract(source_json,'$.nickname')=? COLLATE NOCASE)`:''
      const column=intent.by==='uid'?'p.platform_uid':'p.display_name'
      const args=intent.by==='nickname'?[platform,intent.query,platform,intent.query]:[platform,intent.query]
      const identities=store.db.prepare(`${prior} SELECT p.platform_uid,p.display_name,e.id,e.short_ref FROM platform_identities p
        JOIN entities e ON e.id=p.entity_id WHERE p.namespace=? AND p.role<>'account' AND e.kind='person'
        AND (${column}=? COLLATE NOCASE${alias}) ORDER BY e.id,p.platform_uid LIMIT 5`).all(...args)
      const matches=identities.slice(0,4).map(row=>({uid:row.platform_uid,name:redactText(row.display_name),ref:row.short_ref??row.id,
        matched_by:intent.by==='uid'?'uid':row.display_name.toLowerCase()===intent.query.toLowerCase()?'current_nickname':'historical_nickname'}))
      if(identities.length===1){
        const identity=identities[0],sameEntity=store.db.prepare("SELECT count(*) n FROM platform_identities WHERE namespace=? AND entity_id=? AND role<>'account'").get(platform,identity.id)
        if(sameEntity.n===1){
          const detail=ownerPeopleDetail({store,entity_id:identity.id,event_platform:platform,event_limit:3},trusted)
          matches[0].recent=detail.recent_events.map(item=>({type:item.label,verification:item.verification,at:item.occurred_at,
            excerpt:[...item.text].slice(0,160).join(''),source:item.source_ref||item.source_record_id}))
        }
      }
      groups.push({platform:labels[platform],matches,more:identities.length>4,...(!matches.length&&intent.near?{similar_names:nearNames(store,platform,intent.query)}:{})})
    }
    return {query:intent.query,by:intent.by,groups}
  })
}
