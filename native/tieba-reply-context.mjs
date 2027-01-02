import {isPlainObject} from './contracts.mjs'
import {automaticMemoryQuery,semanticMessageText} from './memory-query.mjs'
import {searchScore,searchTerms} from './memory-rules.mjs'

// Model view only. Use exact string IDs and original text. A column shared
// by only some records stays in the row's extra object (absent ≠ null).
const fields=['thread_id','parent_post_id','floor','source_id','author_uid','author_name','author_role','reply_to_uid','source_at','verification','thread_scope','text']
function table(records){
  const columns=[],shared={}
  for(const key of fields){
    if(!records.every(row=>Object.hasOwn(row,key)))continue
    const first=records[0][key]
    if(key!=='text'&&records.every(row=>row[key]===first))shared[key]=first
    else columns.push(key)
  }
  const known=new Set([...columns,...Object.keys(shared)])
  const rows=records.map(record=>{
    const cells=columns.map(key=>record[key])
    const extra=Object.entries(record).filter(([key])=>!known.has(key))
    if(extra.length)cells.push(Object.fromEntries(extra))
    return cells
  })
  if(rows.some(row=>row.length>columns.length)){
    for(const row of rows)if(row.length===columns.length)row.push(null)
    columns.push('extra')
  }
  return {shared,columns,rows}
}

export const TIEBA_TABLE_GUIDE='背景表中 shared 适用于每行，rows 按 columns 逐列读，extra 是该行补充字段。按帖号、父楼、作者和时间关联原话，不能把他帖或他人发言当成本轮来信。'

// The current floor, all its sub-replies, the OP and any explicitly
// referenced floor keep named fields. Retain other branches in full too.
export function compactTiebaThread(thread,tasks){
  const posts=thread?.posts
  if(!Array.isArray(posts)||!posts.length||thread.other_floors)return thread
  const current=tasks.filter(item=>item.target?.channel==='comment'&&item.target.thread_id===thread.thread_id)
  if(!current.length)return thread
  const ids=new Set(current.flatMap(({target})=>[target.post_id,target.sub_reply_id,target.source_message_id]).filter(Boolean))
  const floors=new Set(current.flatMap(item=>Array.from(String(item.body??'').normalize('NFKC').matchAll(/(\d{1,8})\s*(?:楼|层|[fF]\b)/gu),match=>Number(match[1]))))
  const focus=[],other=[]
  for(const post of posts){
    if(!isPlainObject(post)||!post.source_id||post.parent_post_id||!Array.isArray(post.sub_replies)||post.thread_id!==thread.thread_id)return thread
    if(post.sub_replies.some(row=>!isPlainObject(row)||row.parent_post_id!==post.source_id||row.thread_id!==thread.thread_id))return thread
    if(post.floor===1||ids.has(post.source_id)||floors.has(post.floor)||post.sub_replies.some(row=>ids.has(row.source_id))){
      focus.push(post)
    }else{
      const {sub_replies,...parent}=post
      other.push(parent)
      for(const child of sub_replies)other.push(child)
    }
  }
  if(other.length<5)return thread
  const projected={...thread,posts:focus,other_floors:table(other)}
  return JSON.stringify(projected).length<JSON.stringify(thread).length?projected:thread
}

// Never use lexical overlap to decide whether an old exchange is available.
// Promote matches and their conversational partners; less obvious callbacks
// remain readable in the complete chronological table.
export function compactTiebaPeer(peer,message){
  const rows=peer?.recent_public_dialogue
  if(!Array.isArray(rows)||rows.length<=10||Object.hasOwn(peer,'other_thread_history')||
     rows.some(row=>!isPlainObject(row)||typeof row.text!=='string'))return peer
  const query=semanticMessageText(message.text,{platform:'tieba',conversation_id:message.target?.conversation_id})
  const terms=searchTerms(automaticMemoryQuery(query)).filter(term=>term.length>=2)
  const focus=new Set(rows.slice(-2))
  const matches=[]
  for(const [index,row] of rows.entries()){
    if(row.thread_scope!=='other_thread'){focus.add(row);continue}
    const score=searchScore(row.text,terms)
    if(score)matches.push({index,score})
  }
  matches.sort((a,b)=>b.score-a.score||b.index-a.index)
  for(const {index} of matches.slice(0,3)){
    const match=rows[index]
    focus.add(match)
    for(const adjacent of [rows[index-1],rows[index+1]]){
      if(adjacent?.thread_id===match.thread_id&&adjacent.parent_post_id===match.parent_post_id&&adjacent.author_uid!==match.author_uid)focus.add(adjacent)
    }
  }
  const other=rows.filter(row=>!focus.has(row))
  if(other.length<5)return peer
  const projected={...peer,recent_public_dialogue:rows.filter(row=>focus.has(row)),other_thread_history:table(other)}
  return JSON.stringify(projected).length<JSON.stringify(peer).length?projected:peer
}
