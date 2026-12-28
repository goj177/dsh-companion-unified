/** Tieba Android 22.15.1.1.64 native video protocol. The distributed client
 * confirms vbf's 512 KiB chunks, ybf/wbf status and receipts, and
 * acf's numbered multipart data. Credentials and network gates stay in the
 * host-provided request function. This module never opens a browser. */
import {createHash} from 'node:crypto'
import {exactTiebaJson,parseAddReceipt,TiebaError} from './tieba-http.mjs'

export const TIEBA_APP_VIDEO_STATUS_PATH='/c/c/video/uploadVideoStatus'
export const TIEBA_APP_VIDEO_DATA_PATH='/c/c/video/uploadVideoData'
export const TIEBA_APP_VIDEO_CHUNK_BYTES=512*1024
const MAX_BYTES=100*1024*1024
const MD5=/^[a-f\d]{32}$/i

function protocolError(message,code='tieba_video_upload_invalid',details){
  return new TiebaError(message,code,details)
}

function natural(value){
  if(typeof value==='number'&&Number.isSafeInteger(value)&&value>=0)return value
  if(typeof value==='string'&&/^(?:0|[1-9]\d{0,14})$/.test(value))return Number(value)
  return null
}

function permittedVideoUrl(value){
  if(typeof value!=='string'||!value||value.length>2048||/[\s,()\\\p{Cc}]/u.test(value))return false
  try{
    const url=new URL(value)
    // The Android client's production video CDN is tb-video.bdstatic.com.
    // Both schemes can appear in server data; the driver never fetches this URL.
    return ['https:','http:'].includes(url.protocol)&&!url.username&&!url.password&&!url.port&&!url.hash&&
      url.hostname==='tb-video.bdstatic.com'
  }catch{return false}
}

function acceptedData(reply,phase){
  const raw=typeof reply?.text==='string'?reply.text:reply
  let body,wire
  if(typeof raw==='string'){
    if(raw.length>262144)throw protocolError('贴吧视频上传回执超出长度上限')
    wire=raw
    try{body=exactTiebaJson(raw)}catch{}
  }else if(raw&&typeof raw==='object'){
    body=raw
    try{wire=JSON.stringify(raw)}catch{}
  }
  const parsed=wire?parseAddReceipt(Buffer.from(wire)):null
  const code=natural(body?.error_code??body?.no??body?.errno??body?.error?.errno)
  if(parsed?.captcha_present||code===5||parsed?.code===5)
    throw protocolError('贴吧要求验证，视频上传已停止','verification_required')
  if(reply?.response?.ok===false||code!==0||parsed?.valid&&parsed.code!==0)
    throw protocolError('贴吧未确认视频上传请求','tieba_video_upload_rejected',{
      ...(code===null?{}:{server_code:code}),phase
    })
  if(phase==='chunk'&&body.data==null)return {}
  if(!body.data||typeof body.data!=='object'||Array.isArray(body.data))
    throw protocolError('贴吧视频上传回执缺少数据',undefined,{phase})
  return body.data
}

function suppliedVideoUrl(data){
  if(data.video_url===undefined||data.video_url===null||data.video_url==='')return ''
  if(!permittedVideoUrl(data.video_url))throw protocolError('贴吧返回的视频资源地址无法核验')
  return data.video_url
}

function missingChunks(list,count){
  if(list===null||list===undefined||Array.isArray(list)&&list.length===0)
    return Array.from({length:count},(_,i)=>i+1)
  if(!Array.isArray(list)||list.length>count)throw protocolError('贴吧返回的待上传分片列表无效')
  const ordered=list.map(natural),unique=new Set(ordered)
  if(ordered.some(i=>i===null||i<1||i>count)||unique.size!==ordered.length)
    throw protocolError('贴吧返回的待上传分片编号无效')
  return ordered
}

function validBytesLength(length){return Number.isSafeInteger(length)&&length>=12&&length<=MAX_BYTES}
function validDuration(value){return Number.isSafeInteger(value)&&value>=1&&value<=86400}

/* Callback receives only a fixed Tieba APP path, its business fields and at
 * most one bounded video chunk. The host supplies tbs and account fields from
 * the already verified account, and uses POST for each request. */
export async function uploadTiebaAppVideo({bytes,durationSeconds,request,signal}={}){
  if(!(bytes instanceof Uint8Array)||!validBytesLength(bytes.length)||
    Buffer.from(bytes.subarray(4,8)).toString('ascii')!=='ftyp'||!validDuration(durationSeconds)||typeof request!=='function')
    throw protocolError('贴吧视频直传只接受已核验的 MP4 和视频时长','invalid_input')
  const videoMd5=createHash('md5').update(bytes).digest('hex')
  const chunkCount=Math.ceil(bytes.length/TIEBA_APP_VIDEO_CHUNK_BYTES)
  const common={chunk_sum:String(chunkCount),chunk_size:String(TIEBA_APP_VIDEO_CHUNK_BYTES),video_size:String(bytes.length),
    video_md5:videoMd5,video_len:String(durationSeconds)}
  const call=async(path,phase,fields,chunk)=>{
    if(signal?.aborted)throw protocolError('贴吧视频上传已取消','tieba_video_upload_cancelled')
    const response=await request(path,{phase,fields,...(chunk?{chunk}:{}),signal})
    if(signal?.aborted)throw protocolError('贴吧视频上传已取消','tieba_video_upload_cancelled')
    return acceptedData(response,phase)
  }
  const ready=videoUrl=>({videoMd5,videoUrl})
  const status=await call(TIEBA_APP_VIDEO_STATUS_PATH,'initialize',{...common,is_merge:'0'})
  const existing=suppliedVideoUrl(status)
  if(existing)return ready(existing)
  const uploadId=status.upload_id
  if(typeof uploadId!=='string'||uploadId.length<1||uploadId.length>1024||/[^\x21-\x7e]/.test(uploadId))
    throw protocolError('贴吧未签发可核验的视频上传编号')
  for(const number of missingChunks(status.chunk_nolist,chunkCount)){
    const start=(number-1)*TIEBA_APP_VIDEO_CHUNK_BYTES
    const chunk=bytes.subarray(start,start+TIEBA_APP_VIDEO_CHUNK_BYTES)
    const ack=await call(TIEBA_APP_VIDEO_DATA_PATH,'chunk',{
      ...common,chunk_no:String(number),chunk_size:String(chunk.length),upload_id:uploadId
    },chunk)
    const complete=suppliedVideoUrl(ack)
    if(complete)return ready(complete)
  }
  const merge=await call(TIEBA_APP_VIDEO_STATUS_PATH,'merge',{...common,is_merge:'1',upload_id:uploadId})
  const complete=suppliedVideoUrl(merge)
  if(!complete)throw protocolError('贴吧未确认视频分片合并完成')
  return ready(complete)
}

/* VideoInfo.buildContent, paired with the native AddThread content field.
 * Source 2 is the distributed client's local-file default. */
export function renderTiebaAppVideoContent({coverId,width,height,videoMd5,videoUrl,durationSeconds,bytesLength}={}){
  const validDimension=value=>Number.isSafeInteger(value)&&value>=1&&value<=16384
  if(typeof coverId!=='string'||!/^[a-z\d_.-]{1,240}$/i.test(coverId)||!validDimension(width)||!validDimension(height)||
    typeof videoMd5!=='string'||!MD5.test(videoMd5)||!permittedVideoUrl(videoUrl)||!validDuration(durationSeconds)||!validBytesLength(bytesLength))
    throw protocolError('贴吧视频主题素材字段无法核验','invalid_input')
  return `#(movideo,${coverId},${width},${height},${videoMd5},${videoUrl},${durationSeconds},${width},${height},${bytesLength},2)`
}
