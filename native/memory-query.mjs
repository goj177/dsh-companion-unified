/** One query contract. Automatic recall derives a small index; manual search
 * still validates the original caller's query against the hard service limit. */
export const MEMORY_QUERY_MAX_CHARS=500
export const AUTOMATIC_MEMORY_QUERY_MAX_CHARS=Math.min(180,MEMORY_QUERY_MAX_CHARS)
const graphemes=new Intl.Segmenter('zh',{granularity:'grapheme'})
// Questions about shared history need recipient proof, not a keyword hit.
export const isPeerRecallQuestion=text=>/答应|承诺|约好|约定|说好|还算数|欠我|记得我|认识我/u.test(text)

// “贴吧有人问你，B 站的 UID …” only names the first site as a venue.
// Strip a tightly bounded reporting clause, never one containing an ID,
// a quote, a link or a comparison between multiple accounts.
export function reportedQuestion(text){
  const tail=text.replace(/^\s*(?:刚刚|刚才|之前)?(?:在)?(?:贴\s*吧|tieba|b\s*[站战]|哔哩哔哩|bilibili|QQ)(?:上|里)?(?:有人|有个(?:人|吧友|网友)|的?吧友|的?网友)(?:在)?(?:问|说|想问|问了)(?:你|我|大肥鱼|助手)?[，,:：。\s]+/iu,'')
  return tail!==text&&/(?:贴\s*吧|tieba|b\s*[站战]|哔哩哔哩|bilibili)/iu.test(tail)?tail:text
}

/** Derived retrieval text only. Public Tieba's reply-routing prefix and media
 * placeholders are protocol framing, not the message's semantic caption.
 * DMs/other platforms keep their original text; no source or authority changes. */
export function semanticMessageText(value,{platform,conversation_id}={}){
  if(typeof value!=='string')return ''
  const thread=conversation_id===undefined||conversation_id===''||typeof conversation_id==='string'&&conversation_id.startsWith('thread:')
  if(platform!=='tieba'||!thread)return value
  return value.replace(/^\s*回复[ \t]+[^:：\r\n]{1,160}[:：][ \t]*/u,'').replace(/\[(?:图片|贴吧图片|贴吧表情)\]/gu,' ').trim()
}

/** This changes only the optional search index, never source text or authority.
 * Invalid host hints are skipped; clipped UTF-16 from a producer is repaired in
 * the derived index and grapheme boundaries are preserved. */
export function automaticMemoryQuery(value){
  if(typeof value!=='string')return ''
  const clean=value.toWellFormed().replace(/\0/g,' ').replace(/\s+/gu,' ').trim()
  if(clean.length<=48)return clean
  // A small tail fragment usually contains the current question. Put it first
  // so the search engine's finite term budget cannot spend itself on a long
  // introduction before reaching that question.
  const segments=graphemes.segment(clean),tailOffset=clean.length-48
  const firstTail=segments.containing(tailOffset),lastHead=segments.containing(48)
  const tail=clean.slice(firstTail.index===tailOffset?tailOffset:firstTail.index+firstTail.segment.length).trim()
  const head=clean.slice(0,lastHead.index).trim()
  return [...new Set([tail,head].filter(Boolean))].join(' ')
}
