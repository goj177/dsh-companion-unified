import fs from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import {setTimeout as sleep} from 'node:timers/promises'

const TIEBA_ORIGIN='https://tieba.baidu.com'
const VIDEO_TITLE='请输入视频标题（5-80字）'
const REVIEW_NOTICE='发布成功，视频需要一段时间审核，请稍候'
const PROFILE_ID=/^tb\.1\.[a-z0-9_.%-]+$/i
const TOPIC_ID=/^[1-9]\d{0,39}$/
const MAX_VIDEO_BYTES=100*1024*1024
const JPEG_START=Buffer.from([0xff,0xd8,0xff])
const PNG_START=Buffer.from([0x89,0x50,0x4e,0x47,0x0d,0x0a,0x1a,0x0a])

function browserError(code,message){
  return Object.assign(new Error(message),{code})
}

function assertActive(signal){
  if(signal?.aborted)throw browserError('tieba_video_cancelled','贴吧视频操作已取消。')
}

function parseUrl(value){
  try{return new URL(value,TIEBA_ORIGIN)}catch{return null}
}

function forumLink(value,bar){
  const url=parseUrl(value)
  return url?.origin===TIEBA_ORIGIN&&url.pathname==='/f'&&url.searchParams.get('kw')===bar
}

function forumUrl(bar){
  const url=new URL('/f',TIEBA_ORIGIN)
  url.searchParams.set('kw',bar)
  return url.href
}

function videoTitlePattern(title){
  const escaped=title.trim().split(/\s+/u).map(part=>part.replace(/[.*+?^${}()|[\]\\]/g,'\\$&')).join('\\s+')
  return new RegExp('^(?:视频\\s*)?'+escaped+'$','u')
}

/** Evaluated against the rendered official post page, never a replayed API. */
export function renderedTopicVideo(titleNodes){
  const outsideTopic='aside, nav, footer, [role="complementary"], [role="navigation"], [aria-label="相关推荐"], [aria-label="帖子推荐"], [aria-label="评论区"]'
  const visible=node=>{
    const rect=node.getBoundingClientRect()
    const style=node.ownerDocument?.defaultView?.getComputedStyle(node)
    return rect.width>0&&rect.height>0&&!node.closest('[hidden], [aria-hidden="true"]')&&
      style?.visibility!=='hidden'&&style?.visibility!=='collapse'&&style?.opacity!=='0'
  }
  const player=node=>visible(node)&&!node.closest(outsideTopic)&&
    !!(node.currentSrc||node.getAttribute('src')||node.querySelector('source[src]'))
  const following=(left,right)=>Boolean(left.compareDocumentPosition(right)&4)
  const breaksTopic=/^(?:全部回复|评论区|全部评论|相关推荐|帖子推荐|本吧热门|猜你喜欢|更多推荐)$/u
  for(const title of titleNodes){
    if(!visible(title)||title.closest(outsideTopic))continue
    const main=title.closest('main, [role="main"]')
    for(let scope=title.parentElement;scope&&scope!==title.ownerDocument.body;scope=scope.parentElement){
      if(main&&!main.contains(scope))break
      const players=[...scope.querySelectorAll('video')].filter(player)
      if(players.length>1)break
      if(players.length===1){
        const video=players[0]
        const outside=[...scope.querySelectorAll('h1, h2, h3, h4, [role="heading"], [aria-label]')].some(marker=>
          breaksTopic.test((marker.getAttribute('aria-label')??marker.textContent??'').trim())&&visible(marker)&&
          following(title,marker)&&following(marker,video))
        if(following(title,video)&&!outside)return true
        break
      }
      if(scope===main)break
    }
  }
  return false
}

function assertAccountId(account_profile_id){
  if(typeof account_profile_id!=='string'||!PROFILE_ID.test(account_profile_id)||account_profile_id.length>240)
    throw browserError('tieba_video_account_unbound','请先在贴吧模块核验绑定账号。')
}

async function assertAccount(page,expected,authorize){
  const hrefs=await page.locator('a[href]').filter({hasText:/^\s*我的\s*$/u}).evaluateAll(links=>links.map(link=>link.href))
  const profiles=new Set()
  for(const href of hrefs){
    const url=parseUrl(href)
    const id=url?.searchParams.get('id')
    if(url?.origin===TIEBA_ORIGIN&&/^\/home\/main\/?$/.test(url.pathname)&&id&&PROFILE_ID.test(id))profiles.add(id)
  }
  if(!profiles.size)throw browserError('tieba_video_login_required','请在贴吧独立发布浏览器中登录绑定的账号。')
  const [actual]=profiles
  if(profiles.size!==1||expected!==undefined&&actual!==expected||
    typeof authorize==='function'&&await authorize(actual)!==true)
    throw browserError('tieba_video_account_mismatch','发布浏览器登录的账号与贴吧模块绑定账号不一致。')
  return actual
}

function assertForum(page,bar){
  if(!forumLink(page.url(),bar))throw browserError('tieba_video_wrong_forum','浏览器未停留在指定贴吧，已停止视频操作。')
}

async function waitFor(check,{signal,timeout=10_000,code,message}={}){
  const end=Date.now()+timeout
  while(true){
    assertActive(signal)
    const found=await check()
    assertActive(signal)
    if(found)return found
    if(Date.now()>=end)throw browserError(code??'tieba_video_ui_changed',message??'贴吧视频页面未显示预期控件。')
    try{await sleep(Math.min(240,Math.max(1,end-Date.now())),undefined,{signal})}catch{assertActive(signal)}
  }
}

async function uniqueVisible(locator,{enabled=false}={}){
  const matched=[]
  for(const control of await locator.all()){
    if(await control.isVisible()&&(!enabled||await control.isEnabled()))matched.push(control)
  }
  return matched.length===1?matched[0]:null
}

async function assertEditorForum(page,bar){
  const label=await uniqueVisible(page.getByText('发布到吧',{exact:true}))
  if(!label||!await uniqueVisible(label.locator('xpath=..').getByText(bar,{exact:true})))
    throw browserError('tieba_video_wrong_forum','视频编辑器未显示指定贴吧，已停止视频操作。')
}

async function openComposer(page,signal){
  const label=/^发[贴帖]$/u
  const add=await waitFor(async()=>{
    const buttons=await page.getByRole('button',{name:label}).all()
    for(const button of buttons)if(await button.isVisible()&&await button.isEnabled())return button
    // The web composer also has a navigation shortcut and an in-forum entry.
    // Both open the editor, whose destination is checked independently.
    const links=await page.locator('text=/^发[贴帖]$/').all()
    for(const link of links)if(await link.isVisible()&&await link.isEnabled())return link
    return null
  },{signal})
  await add.click()
  const video=await waitFor(async()=>await uniqueVisible(page.getByRole('button',{name:'发视频',exact:true}),{enabled:true})||
    await uniqueVisible(page.getByText('发视频',{exact:true}),{enabled:true}),{signal})
  await video.click()
}

async function chooseFileInput(scope,kind,{singleUnlabelled=false}={}){
  const inputs=await scope.locator('input[type="file"]').all()
  const candidates=[]
  for(const input of inputs){
    const accept=(await input.getAttribute('accept')??'').toLowerCase().split(',').map(value=>value.trim())
    if(accept.some(value=>kind==='video'?/^video\/|^\.(?:mp4|mov|webm)$/.test(value):/^image\/|^\.(?:jpg|jpeg|png|webp)$/.test(value)))candidates.push(input)
  }
  if(candidates.length===1)return candidates[0]
  if(singleUnlabelled&&inputs.length===1&&!((await inputs[0].getAttribute('accept'))??'').trim())return inputs[0]
  return null
}

function fileInput(page,kind,signal,composer){
  return waitFor(async()=>{
    if(kind==='image'){
      const label=await uniqueVisible(composer.getByText('封面设置',{exact:true}))
      if(label){
        const cover=label.locator('xpath=ancestor::*[.//input[@type="file"]][1]')
        const input=await chooseFileInput(cover,kind,{singleUnlabelled:true})
        if(input)return input
      }
      return chooseFileInput(composer,kind)
    }
    const dialog=await uniqueVisible(page.getByRole('dialog').filter({has:page.locator('input[type="file"]')}))
    if(dialog){
      const input=await chooseFileInput(dialog,kind,{singleUnlabelled:true})
      if(input)return input
    }
    const tab=await uniqueVisible(page.getByText('发视频',{exact:true}))
    if(tab){
      const editor=tab.locator('xpath=ancestor::*[.//input[@type="file"]][1]')
      const input=await chooseFileInput(editor,kind,{singleUnlabelled:true})
      if(input)return input
    }
    return chooseFileInput(page,kind)
  },{signal,message:kind==='video'?'贴吧视频选择控件不可用。':'贴吧视频封面选择控件不可用。'})
}

function coverFile(cover){
  const input=cover?.bytes??cover
  if(!(input instanceof Uint8Array)||input.length>10*1024*1024)throw browserError('tieba_video_invalid_cover','视频封面不是有效的 JPG 或 PNG。')
  const bytes=Buffer.from(input)
  if(bytes.subarray(0,JPEG_START.length).equals(JPEG_START))return {name:'cover.jpg',bytes}
  if(bytes.subarray(0,PNG_START.length).equals(PNG_START))return {name:'cover.png',bytes}
  throw browserError('tieba_video_invalid_cover','视频封面不是有效的 JPG 或 PNG。')
}

async function launchEdge(profile,settings){
  const {chromium}=await import('playwright-core')
  return chromium.launchPersistentContext(profile,settings)
}

export class NativeTiebaVideoBrowser{
  constructor({profile_root,make_cover,launch=launchEdge}={}){
    if(typeof profile_root!=='string'||!path.isAbsolute(profile_root)||path.resolve(profile_root)!==profile_root)
      throw new TypeError('贴吧视频独立浏览器的资料目录必须是绝对路径。')
    if(typeof make_cover!=='function'||typeof launch!=='function')
      throw new TypeError('贴吧视频发布需要封面生成器和浏览器提供方。')
    this.profile=profile_root
    this.makeCover=make_cover
    this.launch=launch
    this.context=null
    this.loginPage=null
    this.busy=false
    this.closed=false
  }

  async _open(){
    if(this.context)return this.context
    await fs.mkdir(this.profile,{recursive:true,mode:0o700})
    const stats=await fs.lstat(this.profile)
    const wrongOwner=typeof process.getuid==='function'&&stats.uid!==process.getuid()
    const unsafeMode=process.platform!=='win32'&&(stats.mode&0o077)!==0
    if(!stats.isDirectory()||stats.isSymbolicLink()||wrongOwner||unsafeMode)
      throw browserError('tieba_video_profile_invalid','贴吧视频独立浏览器资料目录不属于当前用户或权限过宽。')
    let context
    try{context=await this.launch(this.profile,{channel:'msedge',headless:false,acceptDownloads:false})}
    catch{throw browserError('tieba_video_browser_unavailable','无法打开贴吧发布用的 Microsoft Edge。请确认浏览器已安装且独立资料目录未被占用。')}
    if(this.closed){
      await context.close()
      throw browserError('tieba_video_browser_closed','贴吧视频发布服务已结束。')
    }
    this.context=context
    context.once('close',()=>{if(this.context===context){this.context=null;this.loginPage=null}})
    return context
  }

  async _exclusive(run){
    if(this.closed)throw browserError('tieba_video_browser_closed','贴吧视频发布服务已结束。')
    if(this.busy)throw browserError('tieba_video_browser_busy','贴吧视频发布浏览器正在处理另一项操作。')
    this.busy=true
    try{return await run()}finally{this.busy=false}
  }

  async _withPage(signal,run){
    assertActive(signal)
    const context=await this._open()
    assertActive(signal)
    const page=await context.newPage()
    const close=()=>page.close().catch(()=>{})
    signal?.addEventListener('abort',close,{once:true})
    try{
      assertActive(signal)
      page.setDefaultTimeout(12_000)
      await page.route('**/*',route=>{
        const requested=parseUrl(route.request().url())
        if(requested?.origin!==TIEBA_ORIGIN&&route.request().isNavigationRequest()&&route.request().frame()===page.mainFrame())
          return route.abort()
        return route.continue()
      })
      return await run(page)
    }catch(error){
      assertActive(signal)
      throw error
    }finally{
      signal?.removeEventListener('abort',close)
      await close()
    }
  }

  openLogin({signal}={}){
    return this._exclusive(async()=>{
      assertActive(signal)
      const context=await this._open()
      assertActive(signal)
      if(!this.loginPage||this.loginPage.isClosed())this.loginPage=context.pages()[0]??await context.newPage()
      await this.loginPage.goto(TIEBA_ORIGIN+'/',{waitUntil:'domcontentloaded',timeout:20_000})
      assertActive(signal)
      await this.loginPage.bringToFront()
      return {opened:true}
    })
  }

  publish({account_profile_id,assert_browser_account,bar,title,asset,before_upload,before_submit,signal}={}){
    if(account_profile_id!==undefined)assertAccountId(account_profile_id)
    if(account_profile_id===undefined&&typeof assert_browser_account!=='function'||
      assert_browser_account!==undefined&&typeof assert_browser_account!=='function')
      throw browserError('tieba_video_account_unbound','请先在贴吧模块核验绑定的账号。')
    if(typeof bar!=='string'||!bar||typeof title!=='string'||[...title].length<5||[...title].length>80||
      !(asset?.bytes instanceof Uint8Array)||asset.bytes.length<12||asset.bytes.length>MAX_VIDEO_BYTES||
      Buffer.from(asset.bytes.subarray(4,8)).toString('ascii')!=='ftyp'||
      typeof before_upload!=='function'||typeof before_submit!=='function')
      throw browserError('tieba_video_invalid_request','视频发帖需要目标贴吧、5–80 字标题、已核验 MP4 和原生发件租约。')
    return this._exclusive(()=>this._withPage(signal,async page=>{
      await page.goto(forumUrl(bar),{waitUntil:'domcontentloaded',timeout:20_000})
      assertForum(page,bar)
      const browserProfile=await assertAccount(page,account_profile_id,assert_browser_account)
      await openComposer(page,signal)
      await assertEditorForum(page,bar)
      const video=await fileInput(page,'video',signal)
      const temporary=await fs.mkdtemp(path.join(os.tmpdir(),'dsh-tieba-video-'))
      try{
        const input_path=path.join(temporary,'video.mp4')
        await fs.writeFile(input_path,asset.bytes,{flag:'wx',mode:0o600,signal})
        const cover=coverFile(await this.makeCover({input_path,signal}))
        const coverPath=path.join(temporary,cover.name)
        await fs.writeFile(coverPath,cover.bytes,{flag:'wx',mode:0o600,signal})
        assertActive(signal)
        assertForum(page,bar)
        await assertAccount(page,browserProfile,assert_browser_account)
        await before_upload()
        assertActive(signal)
        await video.setInputFiles(input_path)
        await waitFor(async()=>{
          if(await uniqueVisible(page.getByText(/^(?:视频)?上传失败[，。！]?$/u)))
            throw browserError('tieba_video_upload_failed','贴吧页面报告视频上传失败。')
          return uniqueVisible(page.getByText('上传成功',{exact:true}))
        },{signal,timeout:180_000,code:'tieba_video_upload_unconfirmed',message:'贴吧页面未确认视频上传完成。'})
        const target=await waitFor(()=>uniqueVisible(page.getByPlaceholder(VIDEO_TITLE,{exact:true})),{signal})
        // This works even when the current modal does not expose an ARIA role.
        const composer=target.locator('xpath=ancestor::*[.//*[normalize-space(.)="发布"]][1]')
        const coverInput=await fileInput(page,'image',signal,composer)
        assertForum(page,bar)
        await assertAccount(page,browserProfile)
        assertActive(signal)
        await coverInput.setInputFiles(coverPath)
        await target.fill(title)
        const publish=await waitFor(async()=>await uniqueVisible(composer.getByRole('button',{name:'发布',exact:true}),{enabled:true})||
          await uniqueVisible(composer.getByText('发布',{exact:true}),{enabled:true}),{signal,timeout:45_000})
        assertForum(page,bar)
        await assertEditorForum(page,bar)
        await assertAccount(page,browserProfile,assert_browser_account)
        await before_submit()
        assertActive(signal)
        await publish.click()
        await waitFor(()=>uniqueVisible(page.getByText(REVIEW_NOTICE,{exact:true})),
          {signal,timeout:22_000,code:'tieba_video_submit_unconfirmed',message:'已点击贴吧发布，页面暂未返回能核对的提交回执。'})
        return {status:'reviewing',account_profile_id:browserProfile}
      }finally{
        await fs.rm(temporary,{force:true,recursive:true})
      }
    }))
  }

  async verify({account_profile_id,bar,title,thread_id,signal}={}){
    if(account_profile_id!==undefined)assertAccountId(account_profile_id)
    if(!TOPIC_ID.test(String(thread_id))||typeof bar!=='string'||!bar||typeof title!=='string'||!title)
      throw browserError('tieba_video_invalid_thread','核对视频需要真实帖子 ID、标题和贴吧名。')
    return this._exclusive(()=>this._withPage(signal,async page=>{
      const url=TIEBA_ORIGIN+'/p/'+thread_id
      await page.goto(url,{waitUntil:'domcontentloaded',timeout:20_000})
      const actual=parseUrl(page.url())
      if(actual?.origin!==TIEBA_ORIGIN||actual.pathname!=='/p/'+thread_id)return {video_present:false}
      const forumHrefs=await page.locator('a[href]').filter({hasText:bar}).evaluateAll(links=>links.map(link=>link.href))
      if(!forumHrefs.some(href=>forumLink(href,bar)))return {video_present:false}
      const post=page.locator('#j_p_postlist .l_post, #j_p_postlist .j_l_post').first()
      const candidateTitle=page.getByText(videoTitlePattern(title))
      if(await post.count()){
        const heading=await uniqueVisible(page.getByRole('heading',{name:title,exact:true}))
        if(heading){
          const legacyVideo=await post.locator('video').evaluateAll(videos=>videos.some(video=>{
            const rect=video.getBoundingClientRect()
            const style=video.ownerDocument?.defaultView?.getComputedStyle(video)
            return rect.width>0&&rect.height>0&&style?.visibility!=='hidden'&&style?.visibility!=='collapse'&&
              style?.opacity!=='0'&&!!(video.currentSrc||video.getAttribute('src')||video.querySelector('source[src]'))
          }))
          if(legacyVideo)return {video_present:true}
        }
      }
      return {video_present:await candidateTitle.evaluateAll(renderedTopicVideo)}
    }))
  }

  async close(){
    this.closed=true
    const context=this.context
    this.context=null
    this.loginPage=null
    await context?.close()
  }
}
