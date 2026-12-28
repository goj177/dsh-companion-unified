/** Public, read-only sampling. This worker has no store, session, cookies or publishing client. */
import {parentPort,workerData} from 'node:worker_threads'
import {setTimeout as delay} from 'node:timers/promises'
import {createHash} from 'node:crypto'
import {TIEBA_HOST,TIEBA_APP,pcSignature,exactTiebaJson,parsePcBar,encodePageRequest,parsePostPage,encodeSubRequest,parseSubPage} from './tieba-http.mjs'
import {cleanDialogueLine,dialogueScene} from './tieba-dialogue.mjs'

const numeric=value=>typeof value==='string'&&/^[1-9]\d{0,24}$/.test(value)
const hash=value=>createHash('sha256').update(value).digest('hex').slice(0,20)
const bot=/(?:机器人|自动回复|智能助手|助手|欧鲸鲸|吧务团队|小管家|官方账号|AI助手|ChatGPT|DeepSeek|(?:^|[-_ ])bot\b)/iu
function author(row,self){
  const id=row?.author_uid
  return numeric(id)&&id!==self&&row.author?.uid===id&&!bot.test([row.author.name_show,row.author.name].join(' '))?id:''
}
function pair(page,from,to,question,{self,hot}){
  const a=author(from,self),b=author(to,self)
  if(!a||!b||a===b||!numeric(from.post_id)||!numeric(to.post_id)||from.post_id===to.post_id)return
  if(hot&&!(to.likes>0)||to.source_at<from.source_at||to.mention_uids?.length)return
  const ask=cleanDialogueLine(question,72),answer=cleanDialogueLine(to.text,45)
  if(!ask||!answer||ask===answer||ask.includes(answer)&&answer.length>4||dialogueScene(ask)==='serious')return
  return {thread:page.thread_id,parent:from.post_id,post:to.post_id,author:hash(b),ask,answer,likes:Math.min(9999,to.likes||0)}
}

async function request(url,body,headers){
  const response=await fetch(url,{method:'POST',headers,body,credentials:'omit',redirect:'error',signal:AbortSignal.timeout(9000)})
  if(!response.ok||Number(response.headers.get('content-length'))>4*1024*1024)throw Error('read_failed')
  const chunks=[]
  let size=0
  for await(const chunk of response.body){
    if((size+=chunk.length)>4*1024*1024)throw Error('size_limit')
    chunks.push(chunk)
  }
  return Buffer.concat(chunks)
}
async function list(bar,page){
  const params={kw:encodeURIComponent(bar),pn:String(page),sort_type:'-1',is_newfrs:'1',is_newfeed:'1',rn:'30',rn_need:'10',tbs:'',subapp_type:'pc',_client_type:'20'}
  const data=exactTiebaJson((await request(TIEBA_HOST+'/c/f/frs/page_pc',new URLSearchParams({...params,sign:pcSignature(params)}))).toString('utf8'))
  if(String(data.error_code)!=='0'||data.forum?.name!==bar)throw Error('invalid_forum')
  const views=new Map(data.page_data.feed_list.map(row=>row.feed?.business_info_map).filter(Boolean).map(row=>[String(row.thread_id),Number(row.view_num)||0]))
  const result=parsePcBar(data,bar)
  result.threads.sort((a,b)=>views.get(b.thread_id)-views.get(a.thread_id))
  return result
}
async function read(thread_id,post_id){
  const form=new FormData()
  const raw=post_id?encodeSubRequest({thread_id,post_id}):encodePageRequest({thread_id,sort:0})
  form.append('data',new Blob([raw],{type:'application/octet-stream'}),'file')
  const bytes=await request(TIEBA_APP+'/c/f/pb/'+(post_id?'floor?cmd=302002':'page?cmd=302001'),form,{x_bd_data_type:'protobuf','user-agent':'aiotieba/4.8.1'})
  return post_id?parseSubPage(bytes):parsePostPage(bytes)
}

// Only use direct replies to the topic or the first direct child of a known floor.
// Never infer a conversation from adjacent speakers in a thread.
export async function sampleForum({bar,self,hot=true,seen=[],gap=1500},{listing=list,load=read,sleep=delay}={}){
  if(!numeric(self)||!bar||bar.length>80)throw Error('invalid_scope')
  const {forum_id,threads}=await listing(bar,1+Math.min(3,Math.floor(seen.length/8)))
  if(!numeric(forum_id)||!threads.length)throw Error('no_forum')
  const pairs=[],visited=[]
  let requests=1
  const fetchPage=async(...args)=>{await sleep(Math.max(1200,gap));requests++;return load(...args)}
  for(const {thread_id} of threads.filter(t=>numeric(t.thread_id)&&!seen.includes(t.thread_id)).slice(0,6)){
    if(requests>=11)break
    const page=await fetchPage(thread_id)
    if(page.forum_id!==forum_id||page.forum_name!==bar||page.thread_id!==thread_id||page.page?.current_page!==1)continue
    visited.push(thread_id)
    const first=page.posts.find(r=>r.floor===1)
    if(!author(first,self))continue
    const rest=page.posts.filter(r=>r.floor>1).sort((a,b)=>b.likes-a.likes)
    const topic=first.text.startsWith(page.thread_title)?first.text:[page.thread_title,first.text].filter(Boolean).join(' ')
    let count=0
    for(const row of rest){
      const item=pair(page,first,row,topic,{self,hot})
      if(item){pairs.push(item);if(++count>=6)break}
    }
    const parents=rest.filter(r=>r.reply_count>0&&author(r,self)&&cleanDialogueLine(r.text,72)).slice(0,count?1:2)
    for(const parent of parents){
      if(requests>=11)break
      const children=await fetchPage(thread_id,parent.post_id)
      if(children.thread_id!==thread_id||children.parent_post_id!==parent.post_id||children.page?.current_page!==1)continue
      const child=children.posts[0]
      if(!child||/^回复\s/u.test(child.text))continue
      const item=pair(page,parent,child,parent.text,{self,hot})
      if(item)pairs.push(item)
    }
  }
  return {bar,pairs,visited,requests}
}
if(parentPort&&workerData?.operation==='tieba-dialogue-sample'){
  sampleForum(workerData).then(result=>parentPort.postMessage(result),()=>parentPort.postMessage({error:'read_failed'}))
}
