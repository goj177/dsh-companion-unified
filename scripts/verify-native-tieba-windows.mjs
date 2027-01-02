import assert from 'node:assert/strict'
import {EventEmitter} from 'node:events'
import {PassThrough} from 'node:stream'
import {gzipSync} from 'node:zlib'
import {createTiebaCurlFetcher} from '../native/tieba-curl.mjs'

const url='https://tieba.baidu.com/f/commit/post/add',calls=[]
const headers={cookie:'BDUSS=synthetic-private'}
function fixture({status=200,bytes='ok',encoding,max_bytes,hold=false,error=false}={}){
  return createTiebaCurlFetcher({platform:'win32',max_bytes,spawn_impl:()=>assert.fail(),request_impl:(url,options,respond)=>{
    const req=new EventEmitter()
    req.destroy=()=>{req.destroyed=true}
    req.end=body=>{
      calls.push({url,options,body,req})
      if(hold)return
      if(error){req.emit('error',Error(headers.cookie));return}
      const res=new PassThrough()
      Object.assign(res,{statusCode:status,headers:{'content-encoding':encoding},rawHeaders:['Location','https://example.org/','Set-Cookie','a=1','Set-Cookie','b=2']})
      respond(res);res.end(bytes)
    }
    return req
  }})
}
const send=fixture({bytes:gzipSync('合成响应'),encoding:'gzip'})
assert.equal(send.controlled_network_start,true)
let release,marks=0
const gate=new Promise(resolve=>{release=resolve})
const post=send(url,{method:'POST',headers,body:new URLSearchParams({text:'你好'}),mark_network_started:()=>{marks++;return gate}})
await new Promise(resolve=>setImmediate(resolve))
assert.equal(calls.length,0);assert.equal(marks,1);release()
const result=await post
assert.equal(await result.text(),'合成响应');assert.deepEqual(result.headers.getSetCookie(),['a=1','b=2'])
const first=calls[0]
assert.equal(first.options.rejectUnauthorized,true);assert.equal(first.options.headers.cookie,headers.cookie)
assert.equal(first.body.toString(),'text='+encodeURIComponent('你好'))
assert.equal(first.options.headers['content-length'],String(first.body.length))
const form=new FormData(),png=Buffer.from([0,255,25,19,0])
form.append('image',new Blob([png]),'图.png')
await send(url,{method:'POST',body:form})
assert(calls.at(-1).body.includes(png));assert.match(calls.at(-1).options.headers['content-type'],/^multipart\/form-data; boundary=/)
assert.equal((await fixture({status:302})(url)).status,302);assert.equal(calls.length,3)
await assert.rejects(send('https://example.org/',{headers}),{code:'tieba_transport_invalid_input'})
await assert.rejects(send('https://tiebac.baidu.com/',{headers}),{code:'tieba_transport_invalid_input'})
await assert.rejects(send(url,{method:'POST',mark_network_started:()=>{throw Error('deny')}}),{code:'tieba_transport_not_started'})
const ctrl=new AbortController()
let resume
const wait=send(url,{signal:ctrl.signal,mark_network_started:()=>new Promise(resolve=>{resume=resolve})})
await new Promise(resolve=>setImmediate(resolve));ctrl.abort();resume()
await assert.rejects(wait,{code:'tieba_transport_aborted'});assert.equal(calls.length,3)
await assert.rejects(fixture({bytes:gzipSync('123456789'),encoding:'gzip',max_bytes:8})(url),{code:'tieba_transport_size_limit'})
await assert.rejects(fixture({error:true})(url),e=>e.code==='tieba_transport_failed'&&!String(e).includes('synthetic-private'))
const pending=new AbortController(),active=fixture({hold:true})(url,{signal:pending.signal})
await new Promise(resolve=>setImmediate(resolve));pending.abort()
await assert.rejects(active,{code:'tieba_transport_aborted'});assert(calls.at(-1).req.destroyed)
assert.equal(calls.length,6)
console.log('Windows Tieba HTTPS fixtures passed')
