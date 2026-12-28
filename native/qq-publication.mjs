import {canonicalBar} from './tieba-atmosphere.mjs'

const address=/^(?:(?:助手|欧鲸鲸)[\s，,：:]*)?(?:(?:请|帮我|帮忙|麻烦你|替我|让助手|现在)\s*)*/u
const previewOnly=/先(?:给我|让我)看|先(?:写|出)(?:个|一份)?草稿|(?:先别|别|不用|不要)(?:直接|真的|真|现在|马上|实际|急着)?发|(?:等我|让我)(?:先)?确认后?再发/u
const topic=/^(?:贴吧[的里]?\s*)?(贴吧|[^\s，,。！？：:「」“”]{1,40}吧)\s*(?:里|下面)?\s*(?:发表|发布|发)\s*(?:一[个篇条]|[个篇条])?\s*(?:主题[帖贴]|帖子|贴子|帖|贴)/u
const reply=/^(贴吧|[^\s，,。！？：:「」“”]{1,40}吧)(?:里)?\s*(?:回复|回帖|回贴|评论)/u
const dynamic=/^(?:去|在|到)?\s*(?:[Bb]站|[Bb]ilibili|哔哩哔哩)\s*(?:上|里)?\s*(?:发表|发布|发)\s*(?:一[个条篇]|[个条篇])?\s*动态/u
const question=/^\s*[,，]?\s*(?:[？?]|吗|怎么|如何|会不会|会生效|能不能|可以吗|的时候|时请|时要)/u
const postLink=/https:\/\/tieba\.baidu\.com\/p\/([1-9]\d{0,29})(?=[/?#\s，。！？]|$)/gu
const publicReads={
  tieba:new Set(['browse','bar','search','thread','sub_replies','conversation','image','images','emotes','style_refs','bar_style']),
  bilibili:new Set(['browse','feed','search','video','subtitles','comments','thread','emotes','image']),
}

export function parseQQPublicationCommand(source,botUid){
  if(typeof source?.text!=='string'||!source.text.isWellFormed()||source.text.includes('\0'))return null
  let value=source.text.trim()
  if(botUid&&source.mention_uids?.includes(botUid)&&value.startsWith('@'+botUid+' '))value=value.slice(botUid.length+1).trimStart()
  value=value.replace(address,'').trim()
  if(!value||previewOnly.test(value))return null
  const first=value.replace(/^https:\/\/tieba\.baidu\.com\/p\/[1-9]\d{0,29}(?:[/?#][^\s]*)?\s+/u,'').replace(address,'').trim()
  const heading=first.split(/\r?\n/u,1)[0],direction=/^(?:去|在|到)\s*/u.exec(heading),destination=heading.slice(direction?.[0].length??0)
  const post=topic.exec(destination)
  if(post&&(direction||post[1]==='贴吧')&&!question.test(destination.slice(post[0].length))){
    if(post[1]==='贴吧')return {kind:'tieba.post'}
    try{return {kind:'tieba.post',bar:canonicalBar(post[1].slice(0,-1))}}catch{return null}
  }
  const response=reply.exec(destination)
  if(response&&(direction||response[1]==='贴吧')&&!question.test(destination.slice(response[0].length))){
    const threads=new Set([...value.matchAll(postLink)].map(match=>match[1]))
    if(threads.size===1)return {kind:'tieba.reply',thread_id:[...threads][0]}
  }
  const announcement=dynamic.exec(heading)
  return announcement&&!question.test(heading.slice(announcement[0].length))?{kind:'bilibili.dynamic'}:null
}

function sameBar(value,expected){try{return canonicalBar(value)===expected}catch{return false}}

export function qqPublicationMatches(command,kind,target){
  if(command?.kind!==kind||!target)return false
  if(kind==='tieba.post')return !target.encrypt_replies&&(!command.bar||sameBar(target.bar,command.bar))
  if(kind==='tieba.reply')return target.thread_id===command.thread_id
  return kind==='bilibili.dynamic'&&!target.channel&&!target.via
}

export function qqPublicationCanRead(command,platform,operation,args={}){
  if(!command?.kind.startsWith(platform+'.')||!publicReads[platform]?.has(operation))return false
  return (!command.thread_id||!args?.thread_id||command.thread_id===args.thread_id)&&
    (!command.bar||!args?.bar||sameBar(args.bar,command.bar))
}
