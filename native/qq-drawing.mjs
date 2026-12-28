export function isQQDrawingRequest(value){
  const text=String(value??'').normalize('NFKC').trim()
  return /(?:帮我|给我|给咱|给大家|能不能|可以不|请你|帮忙|麻烦|想让你).{0,12}(?:画|生成.{0,3}(?:图|头像)|出.{0,2}图)|(?:画|生成).{0,4}(?:一个|一张|一幅|个|张|幅|头像|图片|插画|海报|壁纸|图)|(?:画我|画一下|画下我|画画我)/iu.test(text)
}

export function qqDrawingTextIsPrivate(config,value){
  if(config?.enabled!==true)return false
  const normalize=text=>String(text??'').normalize('NFKC').toLowerCase().replace(/[\s\p{Cf}]/gu,'')
  const normalized=normalize(value)
  return (config.private_style_terms??[]).some(term=>normalized.includes(normalize(term)))
}
