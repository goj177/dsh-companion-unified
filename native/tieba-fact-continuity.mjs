import {maskSpeechText} from './speech-core.mjs'

const moderation=/封禁|封号|解封|申诉|小吧(?:主)?|(?:被|没被)(?:人)?封(?!面)|封(?:我|你|他|自己|吧主|账号|了(?:一天|一日|吧主|谁|又没封)|过)|把[^，。！？；]{0,12}(?:吧主|账号|自己)[^，。！？；]{0,6}封了/u
const inconsistency=/前后(?:不一|矛盾|对不上)|自相矛盾|(?:你|本人)(?:自己)?(?:刚才|之前|前面|上一条|一会儿).{0,70}(?:又说|又称|改口|到底|两种说法)|(?:你自己说|你上一条说).{0,100}到底/u
const doubleClaim=/封了又没封|既封了.{0,10}又没封|(?:两头都认|两边都认|两个版本都对|你挑一句信)/u
const uncertain=/^(?:我|本人|这事|这条|目前|具体|至于|后台|谁动的手|哪次)?\s*(?:现在|还是|确实|也|暂时|目前|先|还){0,3}(?:不清楚|不知道|拿不准|说不准|没法(?:确认|核实)|无法(?:确认|核实)|没查清|没核实|核实不了|查不到|并?不能确认|未能核实|没有证据|无从确认|尚未确认)/u
const actorClaim=/(?:自己封自己|封吧主的(?:也)?是\S|封吧主是(?:我|本人|你|他|她)|(?:封|撤).{0,10}是(?:我|本人|你|他).{0,8}(?:干|做|点|封|撤)|动手的是|(?:被封|没被封)的(?:就是|才是|是)|(?:我|本人|你|他|她|主人).{0,12}(?:封了?(?:我|你|他|自己|吧主|你的号|他的号)|没封(?:我|你|他|自己|吧主)|把.{0,13}封了|(?:被|没被)封(?!面)|撤(?:了|掉|下|我|你|他).{0,7}小吧))/u
const statusClaim=/(?:小吧主|小吧|小吧权限)(?:已|已经|刚|早就|刚刚)?(?:撤了|被撤|被撸|被收|没了)|(?:申诉|解封)(?:早就|都|已经|已|刚|刚刚|也)?(?:交了|提交了|通过了|生效了|恢复了|成功了|了)|(?:已经|刚刚|刚|早就|已)解封/u
const banDuration=/封(?!面|建|神|王|顶|装|口|印)(?:禁|了|过)?[\p{Script=Han} ]{0,14}(?:[一二两三四五六七八九十半]+| +)(?:天|日|小时)(?!气)/u
const hypothetical=/^(?:如果|假如|假设|要是|倘若|就算|举个例子|没有权限|我(?:哪有本事|没权限|没有权限)|本人(?:哪有本事|没权限|没有权限))/u
const bareStatus=/^(?:其实|确实|真|我|本人|他|她|我号|你号|他的号|助手){0,3}(?:没封|未封|没被封|封了|被封了|已经解封|解封了|还封着|还被封着)(?:的|啊|呀|呗|吧|了|呢|$)/u

export const TIEBA_FACT_CONTINUITY_GUIDE='同一件事保持事实口径一致。别人指出你前后说法冲突时，先按吧名、时间、账号和实际操作者区分事件。旧帖、旧回复与聊天只证明谁说过什么。旧话有误就明确收回该句，说明能够核实的部分；还查不清就承认不确定。不要一边肯定一边否定同一件事，也不要为了接梗追加第三种说法。'
export const TIEBA_FACT_CHECK_HINT='当前来信涉及事实核对。如果说到贴吧封禁、解封、撤小吧或申诉，请把实际操作者、受影响账号、所在吧和发生时间分开。把截图和他人的说法归给其来源，缺少可靠依据时可以撤回自己之前的断言，只回应已知部分。'
export const TIEBA_FACT_CONTINUITY_ERROR='这段回复对同一件事给了互相冲突的结论，或把未核验的贴吧版务操作说成了事实。请分清过去说过的话和能证明的事实，旧话有误可以明确收回，查不清就保留不确定。'

export function tiebaFactCheckNeeded(incoming) {
  const text=String(incoming??'')
  return moderation.test(text)||inconsistency.test(text)
}

// Tieba moderation and appeals have no verified action kind in the native
// ledger. Only exact public wording of a matched and verified event is exempt.
export function tiebaFactContinuityIssue(incoming,body,events=[]) {
  if(typeof body!=='string')return false
  const approved=events.flatMap(event=>event.facts.filter(fact=>fact.source!=='participant_statement'&&fact.public_statement).map(fact=>fact.public_statement))
  const remainder=approved.reduce((text,statement)=>text.replace(new RegExp('(^|[。！？\\n])([ \\t]*)'+RegExp.escape(statement),'gu'),'$1$2'),body)
  const text=maskSpeechText(remainder).text.replace(/\0/g,' ').trim()
  const discussed=moderation.test(String(incoming??''))
  if((discussed||moderation.test(text)||inconsistency.test(String(incoming??'')))&&doubleClaim.test(text))return true
  if(!discussed&&!moderation.test(text))return false
  return (text.match(/[^，,。！？!?；;\n]+[！？!?]?/gu)??[]).some(clause=>{
    const value=clause.trim()
    if(uncertain.test(value)||hypothetical.test(value)||/[？?]$/u.test(value))return false
    return actorClaim.test(value)||statusClaim.test(value)||banDuration.test(value)||discussed&&bareStatus.test(value)
  })
}
