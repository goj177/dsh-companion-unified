import {createHash,randomUUID} from 'node:crypto'
import {appSignature,exactTiebaJson,parseAddReceipt,pcSignature,TIEBA_APP,TIEBA_HOST,TiebaError} from './tieba-http.mjs'
import {tiebaBlacklistAccount,tiebaBlacklistSettings} from './tieba-blacklist.mjs'
import {redactText} from './memory-rules.mjs'
import {canonicalBar} from './tieba-atmosphere.mjs'

const ttl=5*60000
const hash=value=>createHash('sha256').update(value).digest('hex')
const ruleKey=(account,bar)=>'tieba-moderation-rules:'+hash(`${account}:${canonicalBar(bar)}`)
const uid=value=>typeof value==='string'&&/^[1-9]\d{0,29}$/.test(value)
const staff=new Set(['bar_owner','moderator_title_unverified','assistant_moderator'])
const routes={
  app:new Set(['commitprison','delthread','delpost','committop','commitgood','moveTabThread'].map(path=>'/c/c/bawu/'+path)),
  web:new Set(['/mo/q/bawublockclear','/mo/q/bawurecoverthread','/bawu2/platform/addBlack','/bawu2/platform/cancelBlack'])
}
export class NativeTiebaModeration {
  constructor({store,tieba,extension,assertActive}){Object.assign(this,{store,tieba,extension,assertActive})}
  mode(){return tiebaBlacklistSettings(this.store)?.tieba?.moderation_mode??'confirm'}
  setMode(mode){
    this.assertActive();this._extension()
    if(!['confirm','auto'].includes(mode)||!tiebaBlacklistAccount(this.store))throw Error('请先登录贴吧并选择有效的处罚模式')
    return this.store.transaction(()=>{
      const id=this.store.getDocument('settings')?.value.platform_document_ids?.tieba??'tieba',doc=this.store.getDocument(id)
      return this.store.putDocument({id,type:doc.type,expected_revision:doc.revision,value:{...doc.value,tieba:{...doc.value.tieba,moderation_mode:mode}}})
    })
  }
  list(){
    const account=tiebaBlacklistAccount(this.store),operations=this.extension()?.catalog()??[]
    const actions=account?this.store.db.prepare(`SELECT id,revision,value_json FROM documents WHERE type='tieba_moderation_action'
      AND json_extract(value_json,'$.account_uid')=? AND ((json_extract(value_json,'$.status')='prepared' AND json_type(value_json,'$.assessment')='object') OR id IN (
        SELECT id FROM documents WHERE type='tieba_moderation_action' AND json_extract(value_json,'$.account_uid')=?
        AND json_extract(value_json,'$.status')<>'prepared' ORDER BY updated_at DESC,id LIMIT 20))
      ORDER BY (json_extract(value_json,'$.status')='prepared') DESC,updated_at DESC,id`).all(account,account):[]
    return {available:operations.length>0,mode:this.mode(),...this.managedForums(),operations,actions:actions.map(row=>({id:row.id,revision:row.revision,...JSON.parse(row.value_json)}))}
  }
  managedForums(){
    const account=tiebaBlacklistAccount(this.store),ref=tiebaBlacklistSettings(this.store)?.credential_ref,scan=this.discovery
    if(!account)return {forums:[],discovery_status:'login_required'}
    if(scan?.account!==account||scan.ref!==ref)return {forums:[],discovery_status:'idle'}
    const forums=[...scan.forums.values()].sort((a,b)=>a.bar.localeCompare(b.bar,'zh-CN'))
    return {forums,discovery_status:scan.status,discovery_checked:scan.checked,discovery_unverified:scan.unverified}
  }
  discoverForums({refresh=false}={}){
    this._extension();this.assertActive()
    const account=tiebaBlacklistAccount(this.store),settings=tiebaBlacklistSettings(this.store),ref=settings?.credential_ref
    if(!account||!ref)return this.managedForums()
    const previous=this.discovery
    if(previous?.account===account&&previous.ref===ref&&(previous.status==='scanning'||!refresh&&this.store.now()-previous.finished_at<600000))return this.managedForums()
    const scan={account,ref,forums:new Map(),status:'scanning',checked:0,unverified:0}
    this.discovery=scan
    const stillBound=()=>{
      this.assertActive()
      if(this.discovery!==scan||tiebaBlacklistAccount(this.store)!==account||tiebaBlacklistSettings(this.store)?.credential_ref!==ref)throw Error('贴吧账号已切换')
    }
    const verify=async bars=>{
      for(const name of bars){
        stillBound()
        let bar
        try{bar=canonicalBar(name)}catch{continue}
        if(seen.has(bar))continue
        seen.add(bar)
        const role=await this.tieba.currentForumRole(bar,{timeout_ms:15000})
        stillBound()
        scan.checked++
        if(role.account_uid!==account){scan.unverified++;continue}
        if(staff.has(role.role))scan.forums.set(bar,{bar:role.bar,role:role.role})
      }
    }
    const seen=new Set()
    void (async()=>{
      try{
        const cred=await this.tieba._credential(),me=await this.tieba._self(cred)
        if(me.uid!==account)throw Error('贴吧登录账号未通过核验')
        const observed=[...(this.tieba.forumRoles?.values()??[])].filter(row=>row.account_uid===account&&staff.has(row.role)).map(row=>row.bar)
        const saved=this.store.db.prepare(`SELECT DISTINCT json_extract(value_json,'$.bar') bar FROM documents
          WHERE type='tieba_moderation_rules' AND json_extract(value_json,'$.account_uid')=?`).all(account).map(row=>row.bar)
        await verify([...observed,...(settings.tieba?.bars??[]),...saved])
        const pages=new Set()
        for(let page=1;;page++){
          stillBound()
          const {items,has_more}=await this.tieba.followedPage({page,limit:50,cred})
          const key=JSON.stringify(items)
          if(pages.has(key)||has_more&&!items.length)throw Error('贴吧关注列表分页未推进')
          pages.add(key)
          await verify(items)
          if(!has_more)break
        }
        scan.status=scan.unverified?'partial':'ready'
      }catch{scan.status=scan.checked?'partial':'unavailable'}
      finally{scan.finished_at=this.store.now()}
    })()
    return this.managedForums()
  }
  rules(bar){
    const account=tiebaBlacklistAccount(this.store)
    return account&&this.extension()?this.store.getDocument(ruleKey(account,bar)):null
  }
  rulesForBatch(batch){
    if(batch.kind!=='activity.incoming'||batch.platform!=='tieba'||!this.extension())return []
    return [...new Set(batch.tasks.filter(row=>row.target.channel==='comment').map(row=>row.target.bar).filter(Boolean))].flatMap(bar=>{
      const doc=this.rules(bar)
      return doc?.value.rules.length?[{bar,rules:doc.value.rules,revision:doc.revision}]:[]
    })
  }
  async _forum(bar,{includeOwnerUids=false}={}){
    this._extension();this.assertActive()
    bar=canonicalBar(bar)
    const account_uid=tiebaBlacklistAccount(this.store),credential_ref=tiebaBlacklistSettings(this.store)?.credential_ref,s=this.tieba
    const cred=await s._credential(),me=await s._self(cred),forum=await s._pcBar(bar,1,cred,{includeOwnerUids})
    if(!uid(account_uid)||me.uid!==account_uid||forum.forum_role?.account_uid!==account_uid||!staff.has(forum.forum_role.role)||!uid(forum.forum_id))throw Error('当前绑定账号在这个吧的吧务身份未通过核验')
    this.assertActive()
    if(tiebaBlacklistSettings(this.store)?.credential_ref!==credential_ref)throw Error('贴吧账号已切换，请重试')
    return {bar,account_uid,credential_ref,cred,forum}
  }
  async fetchRules({bar,thread_id}){
    const {forum,cred}=await this._forum(bar)
    const candidates=forum.threads.filter(row=>/(吧规|版规|吧务公告)/u.test(row.title))
    if(!thread_id&&candidates.length!==1)return {candidates,rules:'',message:candidates.length?'找到多篇可能的吧规，请选择原帖':'首页没有唯一可识别的吧规，请填写吧规帖号'}
    thread_id??=candidates[0].thread_id
    if(!uid(thread_id))throw Error('请输入吧规帖号')
    const root=await this.tieba._postPage(thread_id,1,cred),post=root.posts.find(row=>row.floor===1)
    if(root.thread_id!==thread_id||root.forum_id!==forum.forum_id||!post?.text?.trim())throw Error('没有核验到本吧吧规主楼正文')
    return {thread_id,title:redactText(root.thread_title??''),rules:redactText(post.text),candidates}
  }
  async saveRules({bar,text,thread_id='',expected_revision}){
    if(typeof text!=='string'||text.length>12000||!text.isWellFormed()||thread_id&&!uid(thread_id))throw Error('吧规或来源无效')
    const rules=text.split(/\r?\n/).map(row=>row.trim()).filter(Boolean)
    if(rules.length>100||rules.some(row=>row.length>1500)||redactText(text)!==text)throw Error('请录入有效的吧规，每行一条')
    const checked=await this._forum(bar)
    return this.store.putDocument({id:ruleKey(checked.account_uid,checked.bar),type:'tieba_moderation_rules',expected_revision,
      value:{account_uid:checked.account_uid,bar:checked.bar,rules,thread_id}})
  }
  async assess(input,{scope,task,evidence,source_message_id,at,rules_revision}){
    this.assertActive();this._extension()
    const incoming=JSON.parse(task.target_json)
    if(incoming.channel!=='comment'||incoming.actor_uid!==scope.actor_uid||!uid(incoming.thread_id)||!uid(incoming.post_id))throw Error('只能审查当前真实的贴吧公开回复')
    const rules=this.rules(incoming.bar)
    if(!rules?.value.rules.length||rules.revision!==rules_revision)throw Error('当前吧没有配置吧规，或吧规已更新')
    if(typeof input.reason!=='string'||!input.reason.trim()||input.reason.length>240||redactText(input.reason)!==input.reason)throw Error('请填写有效的判断理由')
    if(input.action==='none')return {ok:true,status:'no_penalty'}
    const rule=rules.value.rules[input.rule_number-1],quote=input.quote,original=Buffer.from(evidence.text_bytes).toString('utf-8')
    if(!['delete_reply','ban'].includes(input.action)||!Number.isSafeInteger(input.rule_number)||!rule||typeof quote!=='string'||!quote.trim()||quote.length>180||!original.includes(quote))throw Error('处罚需标明吧规条目，并逐字引用当前来信中违反该规则的内容')
    if(input.action==='ban'&&![1,3,10].includes(input.days))throw Error('请填写吧规适用的封禁天数：1、3 或 10 天')
    const id='tieba-moderation:'+hash(`${scope.account_uid}:${source_message_id}`),prior=this.store.getDocument(id)
    if(prior)return {ok:true,status:prior.value.status,id,duplicate:true}
    const reply={operation:'delete_reply',bar:incoming.bar,thread_id:incoming.thread_id,post_id:incoming.post_id,sub_reply_id:incoming.sub_reply_id}
    const checked=await this._checkedTarget(reply)
    if(checked.target.user_uid!==scope.actor_uid||checked.target.account_uid!==scope.account_uid)throw Error('实际作者和当前来信不一致')
    let target=checked.target
    if(input.action==='ban'){
      const s=this.tieba,{cred}=checked
      const row=incoming.sub_reply_id?await s._resolveSubTarget(incoming.thread_id,incoming.post_id,incoming.sub_reply_id,target.forum_id,cred):await s._resolvePostTarget(incoming.thread_id,incoming.post_id,target.forum_id,cred)
      if((row.author_uid??row.author?.uid)!==scope.actor_uid)throw Error('封禁对象作者无法核验')
      const ban=await this._checkedTarget({operation:'ban',bar:incoming.bar,portrait:row.author?.portrait,days:input.days,reason:input.reason.slice(0,120).toWellFormed()})
      if(ban.target.user_uid!==scope.actor_uid||ban.target.account_uid!==scope.account_uid)throw Error('封禁主页和来信作者不一致')
      target=ban.target
    }
    const {account_uid,...fields}=target
    const doc=this.store.transaction(()=>{
      const existing=this.store.getDocument(id);if(existing)return existing
      if(this.store.getDocument(rules.id)?.revision!==rules.revision)throw Error('吧规已更新，请重新审查')
      return this.store.putDocument({id,type:'tieba_moderation_action',expected_revision:0,value:{account_uid,target:fields,status:'prepared',expires_at:0,
        assessment:{rules_id:rules.id,rules_revision:rules.revision,rule_number:input.rule_number,rule,quote,reason:input.reason,source_message_id,thread_id:incoming.thread_id,decided_at:at}}})
    })
    const result=this.mode()==='auto'?await this.execute({id,expected_revision:doc.revision,automatic:true}):doc
    return {ok:true,status:result.value.status,id}
  }
  reject({id,expected_revision}){
    this.assertActive()
    const doc=this.store.getDocument(id)
    if(doc?.type!=='tieba_moderation_action'||doc.value.account_uid!==tiebaBlacklistAccount(this.store)||doc.value.status!=='prepared'||!doc.value.assessment)throw Error('这条处罚建议已变化')
    return this.store.putDocument({id,type:doc.type,expected_revision,value:{...doc.value,status:'rejected',detail:'主人驳回建议'}})
  }
  _extension(){const ext=this.extension();if(!ext)throw Error('尚未启用贴吧吧务附属插件');return ext}
  async _checkedUser({portrait,user_uid},cred,account_uid){
    const user=await this.tieba._profile(portrait,cred)
    if(!uid(user.uid)||user.uid===account_uid||user_uid&&user_uid!==user.uid)throw Error('目标用户主页和数字 UID 不一致，或目标是本账号')
    return user
  }
  _assertBanTarget(forum,user_uid){
    if(forum.forum_role.role!=='assistant_moderator')return
    if(!Array.isArray(forum.owner_uids))throw Error('未能核验本吧吧主名单，请稍后重试')
    if(forum.owner_uids.includes(user_uid))throw new TiebaError('小吧不能封禁吧主！！！！！！！！！！！！！！','tieba_bar_owner_protected')
  }
  async checkBan({bar,portrait}){
    const {account_uid,credential_ref,cred,forum}=await this._forum(bar,{includeOwnerUids:true})
    const user=await this._checkedUser({portrait},cred,account_uid)
    this.assertActive()
    if(tiebaBlacklistSettings(this.store)?.credential_ref!==credential_ref)throw Error('贴吧账号已切换，请重新核对')
    try{this._assertBanTarget(forum,user.uid)}catch(error){
      if(error?.code!=='tieba_bar_owner_protected')throw error
      return {ok:false,message:error.message}
    }
    return {ok:true,message:'已核对封禁对象。如需封禁，请在「欧鲸鲸-吧务管理」里核对并确认操作。'}
  }
  async _checkedTarget(source){
    const checked=this._extension().normalize(source),s=this.tieba
    const {account_uid,credential_ref,cred,forum}=await this._forum(checked.bar,{includeOwnerUids:checked.operation==='ban'})
    const result={...checked,forum_id:forum.forum_id,account_uid}
    if(['portrait','user'].includes(checked.target_kind)){
      const user=await this._checkedUser(checked,cred,account_uid)
      if(checked.operation==='ban')this._assertBanTarget(forum,user.uid)
      result.user_uid=user.uid
      result.target_label=redactText(String(user.name_show||user.name||user.uid).slice(0,200).toWellFormed())
    }else if(['deleted_thread','deleted_reply','hidden_thread'].includes(checked.target_kind)){
      const query=new URLSearchParams({forum_id:forum.forum_id,pn:String(checked.page),rn:'50',type:'1',sub_type:'1'})
      const response=await s._http(TIEBA_HOST+'/mo/q/manage/getRecoverList?'+query,{cred})
      const data=exactTiebaJson(response.text),entries=data?.data?.thread_list
      const row=response.response.ok&&String(data.no)==='0'&&Array.isArray(entries)&&entries.find(item=>{
        const post=item.sub_post_info?.pid??item.post_info?.pid
        return String(item.thread_info?.tid)===checked.thread_id&&(post==null?!checked.post_id:String(post)===checked.post_id)&&
          ['0','1'].includes(String(item.is_frs_mask))&&(String(item.is_frs_mask)==='1')===(checked.target_kind==='hidden_thread')
      })
      if(!row)throw Error('未在该吧的官方恢复列表中核对到目标，请检查 ID 和列表页码')
      result.target_label=redactText(String(row.thread_info.title??checked.thread_id).slice(0,200).toWellFormed())
    }else{
      const root=await s._postPage(checked.thread_id,1,cred)
      if(root.thread_id!==checked.thread_id||root.forum_id!==forum.forum_id||root.forum_name&&canonicalBar(root.forum_name)!==canonicalBar(checked.bar))throw Error('帖子归属未通过核验')
      result.target_label=redactText(String(root.thread_title||checked.thread_id).slice(0,200).toWellFormed())
      if(checked.post_id){
        const parent=await s._resolvePostTarget(checked.thread_id,checked.post_id,forum.forum_id,cred)
        if(!checked.sub_reply_id&&parent.floor===1)throw Error('目标是主楼，请选删除主题帖')
        const row=checked.sub_reply_id?await s._resolveSubTarget(checked.thread_id,checked.post_id,checked.sub_reply_id,forum.forum_id,cred):parent
        result.user_uid=row.author_uid??row.author?.uid
        if(!uid(result.user_uid))throw Error('目标回复作者无法核验')
        result.target_label=redactText(String(row.text||result.target_label).slice(0,200).toWellFormed())
      }
    }
    if(checked.reason&&redactText(checked.reason)!==checked.reason)throw Error('原因中包含疑似凭据，请改用普通文字')
    return {target:result,cred,credential_ref}
  }
  async preview(input){
    this.assertActive()
    const {target,credential_ref}=await this._checkedTarget(input)
    this.assertActive()
    if(tiebaBlacklistSettings(this.store)?.credential_ref!==credential_ref)throw Error('贴吧账号已切换，请重新核对')
    const {account_uid,...fields}=target,now=this.store.now()
    return this.store.putDocument({id:'tieba-moderation:'+randomUUID(),type:'tieba_moderation_action',expected_revision:0,
      value:{account_uid,target:fields,status:'prepared',expires_at:now+ttl}})
  }
  async execute({id,expected_revision,automatic=false}){
    this.assertActive()
    const doc=this.store.getDocument(id)
    if(doc?.type!=='tieba_moderation_action'||doc.value.account_uid!==tiebaBlacklistAccount(this.store))throw Error('吧务确认与当前账号不一致')
    if(doc.value.status!=='prepared')return doc
    if(doc.revision!==expected_revision||(doc.value.expires_at>0&&doc.value.expires_at<=this.store.now()))throw Error('吧务预览已过期，请重新核对')
    const checkRules=()=>{
      const proof=doc.value.assessment
      if(!proof)return
      const rules=this.store.getDocument(proof.rules_id)
      if(rules?.revision!==proof.rules_revision||!rules.value.rules.length||automatic&&this.mode()!=='auto')throw Error('吧规或处罚模式已变化，请重新判断')
    }
    checkRules()
    const {target,cred,credential_ref}=await this._checkedTarget(doc.value.target)
    if(target.account_uid!==doc.value.account_uid||target.forum_id!==doc.value.target.forum_id||target.user_uid!==doc.value.target.user_uid)throw Error('操作对象已变化，请重新核对')
    const request=this._extension().request(target)
    if(!Object.hasOwn(routes,request.host)||!routes[request.host].has(request.path))throw Error('吧务接口未登记')
    const s=this.tieba,body={...request.body}
    const transportCred=request.host==='app'?await s._credential(true,'tiebac.baidu.com'):cred
    if(request.auth==='tbs'||request.auth==='app')body.tbs=(await s._tbs(cred)).tbs
    if(request.auth==='app'){
      body.BDUSS=transportCred.bduss;body._client_version='22.12.1.0';body.sign=appSignature(body)
    }else if(request.auth==='pc'){
      body._client_type='20';body.sign=pcSignature(body)
    }
    const update=(entry,patch)=>this.store.putDocument({id,type:entry.type,expected_revision:entry.revision,value:{...entry.value,...patch}})
    let sent
    try{
      const res=await s._http((request.host==='app'?TIEBA_APP:TIEBA_HOST)+request.path,{method:'POST',body:new URLSearchParams(body),cred:transportCred,write:true,
        bawu:true,referer:TIEBA_HOST+'/',onWrite:()=>{
          this.assertActive()
          if(tiebaBlacklistAccount(this.store)!==target.account_uid||tiebaBlacklistSettings(this.store)?.credential_ref!==credential_ref||(doc.value.expires_at>0&&doc.value.expires_at<=this.store.now()))throw Error('账号或确认已变化，请重新核对')
          checkRules()
          sent=update(doc,{status:'submitting'})
        }})
      const receipt=parseAddReceipt(res.bytes)
      if(receipt.code===5||receipt.captcha_present){s._pause('贴吧吧务接口要求核对官方登录或验证码',{captcha:receipt.captcha_present,code:receipt.code});return update(sent,{status:'rejected',detail:'贴吧要求核对登录或验证码'})}
      const parsed=exactTiebaJson(res.text),code=String(parsed?.[request.code]??'')
      if(!res.response.ok||!/^\d+$/.test(code))return update(sent,{status:'unknown',detail:'没有收到可核验的吧务回执'})
      return update(sent,{status:code==='0'?'accepted':'rejected',detail:code==='0'?'贴吧已返回受理回执':'贴吧拒绝此操作（错误码 '+code+'）',response_sha256:createHash('sha256').update(res.bytes).digest('hex')})
    }catch(error){if(!sent)throw error;return update(sent,{status:'unknown',detail:'已提交请求，但结果未核实。请在官方吧务后台核对。'})}
  }
}
