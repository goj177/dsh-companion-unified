/** The host issues one bounded anonymous GET for the literal URL in the
 * verified contract. Generated code receives only text, never a socket. */
import {lookup} from 'node:dns/promises'
import {isIP} from 'node:net'
import {request} from 'node:https'
import {redactText} from './memory-rules.mjs'

const blocked=()=>new Error('仅允许无凭据的公网 HTTPS 文本地址')
const synthetic=ip=>/^198\.(?:18|19)\./.test(ip)
const privateName=/(?:^|\.)(?:localhost|localdomain|local|test|example|invalid|home|arpa|corp|internal|intranet|lan|onion|alt)$/i
const secret=/(?:password|passwd|secret|token|signature|session|authorization|credential|auth|cookie|api[-_]?key|bduss|sessdata|^(?:key|code|sig|jwt|sid|pwd)$)/i
export function publicWebURL(raw){
  if(typeof raw!=='string'||raw.length>512||!/^https:\/\//.test(raw)||/[\s\\#\p{Cc}\p{Cf}]/u.test(raw))throw blocked()
  let url,plain
  try{url=new URL(raw);plain=decodeURIComponent(raw)}catch{throw blocked()}
  const host=url.hostname
  if(url.username||url.password||url.port||raw.split('/')[2].includes('@')||host.length>253||
    !/^(?:[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z]{2,63}$/.test(host)||privateName.test(host)||
    /[\p{Cc}\p{Cf}]/u.test(plain)||redactText(plain)!==plain||/(?:https?:\/\/|[\w.-]+@[\w.-]+\.|[a-z0-9_-]{48,})/i.test(plain.slice(8))||
    /(?:^|\/)(?:logout|unsubscribe|delete|remove|revoke|confirm|activate|webhooks?|callbacks?|reset-password)(?:\/|\?|$)/i.test(plain))throw blocked()
  for(const [key,value] of url.searchParams)if(secret.test(key)||value.length>160||/[&=]/.test(key))throw blocked()
  return url
}

// Use only public unicast A records. Refuse mixed private/public DNS answers.
export function publicWebAddress(ip){
  if(isIP(ip)!==4)return false
  const [a,b,c]=ip.split('.').map(Number)
  return !(a===0||a===10||a===127||a>=224||a===100&&b>=64&&b<128||a===169&&b===254||
    a===172&&b>=16&&b<32||a===192&&(b===168||b===0&&(c===0||c===2)||b===88&&c===99)||
    a===198&&(b===18||b===19||b===51&&c===100)||a===203&&b===0&&c===113)
}

function getText(url,{signal,check,send,address,maxBytes}){
  check();signal.throwIfAborted()
  return new Promise((resolve,reject)=>{
    const options={agent:false,method:'GET',family:4,signal,rejectUnauthorized:true,servername:url.hostname,
      headers:{accept:'text/plain, text/html, application/json, application/xml, text/csv, application/rss+xml, application/atom+xml','accept-encoding':'identity'}}
    if(address)options.lookup=(host,opts,cb)=>{
      try{check();signal.throwIfAborted();if(host!==url.hostname||!publicWebAddress(address))throw blocked()}
      catch(error){cb(error);return}
      if(opts.all)cb(null,[{address,family:4}]);else cb(null,address,4)
    }
    const req=send(url,options,async response=>{
      try{
        check()
        if(response.statusCode!==200)throw new Error('公开来源返回 HTTP '+response.statusCode+'，未跟随跳转')
        const type=response.headers['content-type']??''
        if(!/^(?:text\/(?:plain|html|xml|csv|markdown)|application\/(?:json|xml|[a-z0-9.-]+\+(?:json|xml)))(?:\s*;|$)/i.test(type)||
           !/^identity$/i.test(response.headers['content-encoding']??'identity'))throw new Error('公开来源未返回支持的文本格式')
        const parts=[]
        let size=0
        for await(const chunk of response){
          signal.throwIfAborted()
          size+=chunk.length
          if(size>maxBytes)throw new Error('公开来源超过读取上限')
          parts.push(chunk)
        }
        check();signal.throwIfAborted()
        const encoding=/charset\s*=\s*["']?(gbk|gb2312|gb18030)/i.test(type)?'gb18030':'utf-8'
        resolve(new TextDecoder(encoding,{fatal:true}).decode(Buffer.concat(parts)))
      }catch(error){response.destroy();reject(error)}
    })
    req.once('error',reject)
    req.end()
  })
}

// TUN DNS may synthesize a benchmarking address. Ask the fixed resolver only
// for the public hostname, then pin its actual A record for the TLS connection.
async function resolvePublic(host,options){
  const result=await getText(new URL('https://dns.google/resolve?type=A&name='+host),{...options,maxBytes:16384})
  const data=JSON.parse(result)
  const canonical=name=>String(name).toLowerCase().replace(/\.$/,'')
  if(data.Status!==0||data.Question?.length!==1||data.Question[0].type!==1||
    canonical(data.Question[0].name)!==host||!Array.isArray(data.Answer))throw blocked()
  const names=new Set([host])
  for(const row of data.Answer)if(row.type===5&&names.has(canonical(row.name)))names.add(canonical(row.data))
  return data.Answer.filter(row=>row.type===1&&names.has(canonical(row.name))).map(row=>row.data)
}

export async function readPublicWeb(raw,{check=()=>{},signal,resolve=lookup,send=request}={}){
  const url=publicWebURL(raw),timeout=AbortSignal.timeout(20000)
  const options={signal:signal?AbortSignal.any([signal,timeout]):timeout,check,send}
  check();options.signal.throwIfAborted()
  let abort
  const cancelled=new Promise((_,reject)=>{
    abort=()=>reject(options.signal.reason)
    options.signal.addEventListener('abort',abort,{once:true})
  })
  try{
    const rows=await Promise.race([resolve(url.hostname,{family:4,all:true}),cancelled])
    let addresses=rows.map(row=>row.address)
    if(!addresses.length)throw blocked()
    if(addresses.every(synthetic))addresses=await resolvePublic(url.hostname,options)
    if(!addresses.length||!addresses.every(publicWebAddress))throw blocked()
    const body=await getText(url,{...options,address:addresses[0],maxBytes:1024*1024})
    return redactText(body.slice(0,64000).toWellFormed())
  }finally{options.signal.removeEventListener('abort',abort)}
}
