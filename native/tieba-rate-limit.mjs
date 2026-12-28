// A failed first model request can be retried only before any action or model answer.
// Provider text alone (including a quoted 429 in a tool error) is not proof.
export function tiebaFirstRequestLimit(events,batchId,now){
  const end=events.at(-1),turn=end?.data?.turn,error=end?.data?.reason?.error
  if(end?.type!=='turn/end'||!batchId)return null
  const start=events.findLastIndex(e=>e.type==='turn/start'&&e.data.turn===turn)
  if(start<0)return null
  const rows=events.slice(start+1,-1)
  if(!rows.some(e=>e.type==='user/message'&&e.data.source?.kind==='plugin:companion-autonomy'&&e.data.source.activity_task_id===batchId)||
    rows.some(e=>e.type.startsWith('tool/')||e.type==='turn/start'||e.type==='step/start'&&e.data.step!==1))return null
  const attempts=rows.filter(e=>e.type==='assistant/attempt')
  // Reused workers omit request/context when their model has not changed.
  const request=rows.findLast(e=>e.type==='request/header')?.data.header?.config??rows.findLast(e=>e.type==='request/context')?.data
  const answers=rows.filter(e=>e.type==='assistant/message')
  // Doubao can return a subscription notice as a successful text-only turn.
  if(request?.provider==='doubao-work'&&request.model&&end.data.reason?.kind==='completed'&&
    !attempts.length&&answers.length===1&&answers[0].data.step===1){
    const blocks=answers[0].data.message?.content
    if(blocks?.length!==1||blocks[0].type!=='text')return null
    const match=/^近 7 天免费额度已用完，预计(\d{1,2})月(\d{1,2})日 (\d\d):(\d\d) 恢复。开通订阅畅享更多额度。\[开通豆包订阅\]\(https:\/\/www\.doubao\.com\/member\/subscription\?/u.exec(blocks[0].text)
    if(!match)return null
    const year=new Date(now+28800000).getUTCFullYear()
    const until=[year,year+1].map(y=>Date.UTC(y,+match[1]-1,+match[2],+match[3]-8,+match[4]+1))
      .find(at=>at>now&&at<=now+8*86400000)
    return {provider:request.provider,model:request.model,until:until??now+300000}
  }
  if(answers.length||end.data.reason?.kind!=='error'||error?.code!=='WORKBUDDY_MODEL_RATE_LIMIT'||!/^429: /u.test(error.message))return null
  if(attempts.length!==1||attempts[0].data.step!==1||request?.provider!=='workbuddy-cn'||!request.model)return null
  const chunks=attempts[0].data.stream?.map(row=>row.chunk)
  if(!chunks?.length||chunks.some(chunk=>chunk?.type!=='usage'&&chunk?.type!=='finish')||
    !chunks.some(chunk=>chunk.type==='usage'&&chunk.usage?.totalTokens===0)||
    chunks.at(-1).reason?.failure?.code!==error.code)return null
  const reset=error.message.match(/(\d{4}-\d\d-\d\d) (\d\d:\d\d:\d\d) UTC\+8/u)
  const at=reset&&Date.parse(reset[1]+'T'+reset[2]+'+08:00')
  return {provider:request.provider,model:request.model,until:at>now&&at<=now+86400000?at+1000:now+300000}
}
