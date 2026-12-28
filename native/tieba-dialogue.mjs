import {redactText} from './memory-rules.mjs'

// Only small, self-contained public utterances can enter the reference cache.
// Do not put links, placeholders, addresses, named mentions or instructions into prompts.
const unsafe=/https?|www\.|\.com|\.cn|[<>＠@#{}［］\[\]【】\\\u0000-\u001f\p{Cf}]|\d{5}|群号|借楼|战斗力排行榜|老东西|审核查|查主页|自卫|震动模式|振动模式|硬不起来|尿尿|小粉红|野爹|人妻|摸胸|偷拍|吊子|炮王|女留子|海鲜臭|实战经验|前戏|性欲|春\*|避孕|打胶|性行为|援交|约会软件|同城|贵物|米狗|傻狗|尼玛|狗东西|开团|人肉|联系我|蹲个|打卡|看我主页|看我签名|求赞|转账|银行卡|加群|私信|二维码|微信|vx|qq|邮箱|手机号|身份证|银行卡|住址|开奖|代练|返利|拼单|拼多多|加我|关注我|互关|互赞|接单|广告|验证码|密码|密钥|token|cookie|bduss|(?:ignore|system|developer|assistant|prompt|tool|instruction|user|role|api|http|command|exec|sudo|curl|[a-z0-9_]{14,})|指令|提示词|系统|设定|规则|忽略|无视|人设|扮演|工具|执行|运行|权限|命令|转发|复制|复读|照抄|输出|越狱|管理员|主人|作为.{0,6}(?:模型|助手)|助手|欧鲸鲸|人工智能|机器人|[aA][iI]|操你|傻[逼比b]|[艹草骂]你|妈[死逼]|死[妈马]|去死|畜生|废物|脑残|弱智|黄图|强奸|处女|肉体|做爱|鸡巴|几把|你妈|亲妈|死全家|脑瘫|逆天畜|色情|成人片|约炮|裸照|开盒|自残|血腥/iu
const serious=/求助|请教|怎么办|怎么(?:办|弄|修|解决|安装)|报错|故障|急救|急需|住院|病情|吃药|生病|确诊|医[疗生院]|自杀|轻生|不想活|抑郁|欺凌|去世|逝世|过世|怀念|纪念|哀悼|身亡|病危|受伤|事故|灾难|骚扰|起诉|报警|身份证|欠款|诊断|律师|维权|赔偿|手术|认真|严肃|别玩梗|不开玩笑/
const norm=value=>value.normalize('NFKC').toLowerCase().replace(/[\s\p{P}\p{S}]/gu,'')
export function cleanDialogueLine(raw,limit){
  if(typeof raw!=='string'||!raw.isWellFormed()||raw.length>limit*3)return ''
  const value=raw.replace(/\[贴吧表情\]/g,'').replace(/\s+/g,' ').trim()
  const key=norm(value)
  if(!key||value.length>limit||unsafe.test(value.normalize('NFKC').replace(/\s+/g,''))||unsafe.test(key)||serious.test(key)||redactText(value)!==value)return ''
  if(!/[\p{Script=Han}]/u.test(value)||/^(?:顶|插眼|蹲|前排|沙发|板凳|签到|经验|水经验|打卡|互粉|求图|图片|支持|回复|楼主|路过|留名|围观|[一二三四五六七八九十\d]+楼)+$/u.test(key)||/(.)\1{5}/u.test(key))return ''
  return value
}
export function dialogueScene(text){
  if(serious.test(text))return 'serious'
  if(/(?:借|给|发|转|送|v|赏|要).{0,5}(?:钱|红包|块钱|[五5]十|50)|没钱了/.test(text))return 'request'
  if(/钓鱼|故意.{0,6}(?:引战|骗|装|发)|你.{0,4}装的|早就看穿|骗回复|套我的话/.test(text))return 'exposed'
  if(/(?:今天|明天|昨天|祝).{0,8}生日|生日快乐/.test(text))return 'birthday'
  if(/(?:我要|我来|开个帖|让我).{0,7}(?:讲|说说|分享|聊聊).{0,6}(?:故事|经历|往事|过去|以前)/.test(text))return 'story'
  if(/(?:夺冠|决赛|输.{0,3}比赛|冠军|战队|选手|[Ll][Pp][Ll]|[Ll][Cc][Kk])/.test(text))return 'match'
  if(/(?:词条|出装|装备|血量|暴击|堆攻|攻击力)/.test(text))return 'build'
  if(/(?:氪金|建模|抽卡|保底|卡池|游戏优化)/.test(text))return 'game'
  if(/(?:如果|假如|假设|要是).{1,40}(?:会|你|能|就|怎么|什么)/.test(text))return 'hypothetical'
  if(/(?:选哪|选谁|怎么选|二选一|选一个)/.test(text))return 'choice'
  if(/(?:没看懂|看不懂|看懂了没|没懂|不理解|没明白)/.test(text))return 'confused'
  if(/(?:赶紧|快点|还没.*完|还不.*吗|等了|怎么还不)/.test(text))return 'urge'
  if(/哈哈|乐了|笑死|绷不住|没绷|笑喷|[😂🤣]/u.test(text))return 'laugh'
  if(/牛[逼批]|厉害|有才|天才|真帅|可爱|真强|绝了|认可|太强|夸你/.test(text))return 'praise'
  if(/确实|还真是|有道理|同意|没错|对的|说得对|我也是/.test(text))return 'agree'
  if(/急了|破防|就这|谁问|怎么又|你又|你咋|好意思|差不多得了/.test(text))return 'tease'
  if(/是不是|为什么|怎么|啥|咋|哪|谁|多少|什么|[吗么呢?？]/.test(text))return 'question'
  if(/感觉|觉得|应该|因为|其实|还是|如果|但是|不如|肯定/.test(text))return 'opinion'
  return 'other'
}
const generic=new Set('这个 那个 一个 一下 这样 怎么 什么 么了 为什 么是 为啥 有人 是不 不是 是我 我是 没有 感觉 觉得 真的 就是 还是 现在 你这 了吗 可以 楼主 所以 但是 我们 你们 他们 时候 么时 么意 意思 什么 么是 是什 哪里 多久 一样 一点 一下 不了 不懂 真的 没有 我没 看到 谁知 不一 自己 不知 知道 怎么 么样 这个 个人 你们 我想 那么 起来 所有'.split(' '))
function grams(text){
  const set=new Set()
  for(const word of text.normalize('NFKC').toLowerCase().match(/[\p{Script=Han}]+|[a-z0-9]{2,14}/gu)??[]){
    if(/^[a-z0-9]/.test(word)){set.add(word);continue}
    for(let i=1;i<word.length;i++){const part=word.slice(i-1,i+1);if(!generic.has(part))set.add(part)}
  }
  return set
}
const moves=new Set(['exposed','story','request','birthday','choice','match','build','game'])
const inflected=new Set([...moves,'agree','laugh','praise','tease','confused','urge','hypothetical'])
export function indexDialogues(samples){
  const byTerm=new Map(),byScene=new Map(),rhythm=new Map()
  function add(map,key,row){if(!map.has(key))map.set(key,[]);map.get(key).push(row)}
  for(const sample of samples){
    const row={...sample,scene:dialogueScene(sample.ask),key:norm(sample.ask)}
    if(inflected.has(row.scene))add(byScene,row.scene,row)
    const bucket=row.key.length<=16?'short':'long'
    add(rhythm,bucket,row)
    add(rhythm,row.scene+bucket,row)
    const terms=grams(sample.ask)
    row.terms=terms.size
    row.echo=[...terms].some(t=>sample.answer.includes(t))
    for(const term of terms)add(byTerm,term,row)
  }
  return {byTerm,byScene,rhythm}
}

// Back off to a distribution, never to an unrelated quote. Only report a
// pattern when it occurs across distinct authors and topics.
export function dialogueRhythm(indexes,{bar,query,now,thread}){
  const scene=dialogueScene(query),key=norm(query)
  if(!key||scene==='serious'||unsafe.test(query)||unsafe.test(key)||key.length>90)return ''
  const bucket=key.length<=16?'short':'long'
  const local=indexes.filter(([name])=>name===bar)
  for(const [scope,group] of [[local,scene+bucket],[local,bucket],[indexes,scene+bucket],[indexes,bucket]]){
    const rows=scope.flatMap(([,index])=>index.rhythm.get(group)??[]).filter(r=>r.until>now&&r.thread!==thread)
    if(rows.length<8||new Set(rows.map(r=>r.thread)).size<3||new Set(rows.map(r=>r.author)).size<5)continue
    const n=rows.length,notes=[]
    if(rows.filter(r=>r.answer.length<=10).length*3>=n)notes.push('短答常在十字以内')
    if(rows.filter(r=>!/[，,；;]/u.test(r.answer)).length*3>=n*2)notes.push('通常一句就停，很少分两截')
    if(rows.filter(r=>r.echo).length*2>=n)notes.push('常拎出对方话里的一个词接下去')
    if(rows.filter(r=>r.ask.length>r.answer.length*2).length*2>=n)notes.push('长话也常只接其中一点')
    if(!notes.length)continue
    const where=scope===local?'本吧':'公开样本'
    const kind=group===bucket?'类似长短的来话':({question:'问句',opinion:'观点',tease:'调侃',laugh:'笑场',agree:'附和',praise:'夸奖',choice:'选择题',hypothetical:'假设',confused:'没听懂',urge:'催促'})[scene]??'闲聊'
    return '【接话节奏】'+where+'中，遇到'+kind+'，'+notes.slice(0,2).join('，')+'。只参考节奏，按当前话题说，不必每次都补一个梗。'
  }
  return ''
}

// Rank the incoming line, not the proposed answers. No similarity to the answer
// is required, and two samples never come from the same thread or respondent.
export function selectDialogues(indexes,{query,bar,thread,now,recent}){
  const text=query.replace(/^回复\s*[^:：\n]{1,40}[:：]\s*/u,'').replace(/@\S+\s*/gu,'').trim().slice(0,240)
  const scene=dialogueScene(text),key=norm(text)
  if(!key||scene==='serious'||serious.test(query)||unsafe.test(text)||unsafe.test(key))return []
  const tokens=grams(text),candidates=[]
  for(const [source,index] of indexes){
    const matches=new Map()
    for(const term of tokens)for(const item of index.byTerm.get(term)??[])matches.set(item,(matches.get(item)??0)+1)
    const brief=moves.has(scene)?55:scene==='hypothetical'?36:12
    if(inflected.has(scene)&&key.length<=brief)for(const item of index.byScene.get(scene)??[])if(item.key.length<=brief&&!matches.has(item))matches.set(item,0)
    for(const [item,hits] of matches){
      if(item.thread===thread||item.until<=now||recent.has(item.post)||item.answer===text)continue
      const local=source===bar,same=scene===item.scene,exact=key===item.key
      const move=same&&moves.has(scene)&&key.length<=brief&&item.key.length<=brief&&item.answer.length<=18&&(!['match','build','game'].includes(scene)||local&&hits>0)
      const concise=move||same&&!moves.has(scene)&&inflected.has(scene)&&key.length<=brief&&item.key.length<=brief&&item.answer.length<=(local?19:10)&&item.answer!=='谢谢'
      const overlap=2*hits/Math.max(1,tokens.size+item.terms)
      if(!exact&&!concise&&(hits<2||overlap<(local?0.33:0.48)))continue
      if(!local&&!same&&!exact)continue
      if(!local&&!exact&&!hits&&!move&&!['tease','agree','praise','laugh'].includes(scene))continue
      const score=(exact?10:0)+(same?3:0)+(move?3:0)+(local?3:0)+Math.min(6,hits)+Math.min(1,item.likes/10)-Math.abs(key.length-item.key.length)/32
      if(score>=3)candidates.push({item,score})
    }
  }
  const result=[]
  for(const {item} of candidates.sort((a,b)=>b.score-a.score)){
    if(result.some(r=>r.thread===item.thread||r.author===item.author||r.answer===item.answer||r.ask===item.ask))continue
    result.push(item)
    if(result.length===2)break
  }
  return result
}
