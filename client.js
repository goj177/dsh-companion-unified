/* 欧鲸鲸统一客户端；由 scripts/build-client.mjs 从客户端和主题源码生成。 */
/* Native v3 administration client. This is the only settings client; no legacy plugin page is loaded. */
window.__ModuleLoader__.load({
  id: 'dsh-companion-unified',
  factory: require => {
    const React = require('react'), h = React.createElement
    const API = '/api/companion/v3'
    const PLATFORM_ACTIVITY = 'companion-platform-activity'
    const platformActivityDefinition = {
      kind: PLATFORM_ACTIVITY,
      target: 'chat',
      match: {'user/message': event => event.surfaceOp === 'append' &&
        event.data.source?.kind === 'plugin:companion-platform-window' ?
        {id: String(event.data.id), role: 'start', exclusive: true} : null},
      start: (_context, {event}) => event.data.content
        .filter(part => part.type === 'text').map(part => part.text).join('\n'),
      update: context => context.state,
      buildViewNode({key,id,start,state}) {
        if (!start || !state) return null
        return {key,id,kind:PLATFORM_ACTIVITY,target:'chat',anchorSeq:start.event.seq,
          location:start.location,visibility:'visible',data:state}
      },
    }

    function PlatformActivityRow({node}) {
      const [heading,...lines] = node.data.split('\n')
      const lastLine = lines.at(-1)
      const tiebaLink = /^https:\/\/tieba\.baidu\.com\/p\/[1-9]\d*(?:\?pid=[1-9]\d*)?$/.test(lastLine??'')
      const biliLink = /^https:\/\/(?:www\.bilibili\.com\/video\/(?:av[1-9]\d*|BV[a-zA-Z0-9]{10})|t\.bilibili\.com\/[1-9]\d*)$/.test(lastLine??'')
      const url = tiebaLink||biliLink ? lines.pop() : null
      return h('article',{className:'oj3-platform-event'},
        h('div',{className:'oj3-platform-event-heading'},heading),
        lines.length?h('div',{className:'oj3-platform-event-body'},lines.join('\n')):null,
        url?h('a',{href:url,target:'_blank',rel:'noopener noreferrer'},tiebaLink?'查看贴吧原文':'查看B站原文'):null)
    }
    const NAMES = {main:'主人设',qq:'QQ',bilibili:'B站',tieba:'贴吧'}
    const NAV = [
      ['overview','首页',[['status','运行状态']]],
      ['persona','人设',[['main','主人设'],['qq','QQ人设'],['bilibili','B站人设'],['tieba','贴吧人设'],['speech','表达提醒'],['media','表情与图库'],['state','心情与状态']]],
      ['memory','记忆',[['search','找记忆'],['diary','日记'],['people','熟人'],['learning','学习'],['settings','记忆设置']]],
      ['activity','主动活动',[['queue','最近活动'],['trace','任务追踪'],['opportunities','日常安排'],['budget','每天用量'],['school','托儿所']]],
      ['platforms','平台',[['bilibili','B站'],['tieba','贴吧'],['qq','QQ']]],
      ['modules','模块管理',[['catalog','模块列表'],['appearance','主题外观']]],
      ['portability','备份与更新',[['export','备份'],['import','恢复'],['update','检查更新']]],
    ]
    NAV.sort((a,b)=>['overview','platforms','activity','persona','memory','modules','portability'].indexOf(a[0])-['overview','platforms','activity','persona','memory','modules','portability'].indexOf(b[0]))
    const f = (path,label,type='text',hint='',extra={}) => ({path,label,type,hint,...extra})
    const bool = (path,label,hint='') => f(path,label,'boolean',hint)
    const num = (path,label,hint='',extra={}) => f(path,label,'number',hint,extra)
    const slider = (path,label,min,max,hint='',extra={}) => num(path,label,hint,{min,max,slider:true,...extra})
    const list = (path,label,hint='每行一项，也可用逗号分隔') => f(path,label,'list',hint)
    const select = (path,label,options,hint='') => f(path,label,'select',hint,{options})
    const choices = (path,label,options,hint='') => f(path,label,'choices',hint,{options})
    const minutes = (path,label,hint='') => num(path,label+'（分钟）',hint,{scale:60000})
    const seconds = (path,label,hint='') => num(path,label+'（秒）',hint,{scale:1000})
    const TIEBA_BARS = 'tieba.bars', PROACTIVE_POST_BARS = 'tieba.proactive_post_bars', REPLY_EACH_READ_BARS = 'tieba.reply_each_read_bars'
    const TIEBA_BAR_SELECTIONS = [PROACTIVE_POST_BARS,REPLY_EACH_READ_BARS]
    const FIELDS = {
      speech:{common:[bool('enabled','开启表达提醒','写回复时减少套话，让表达更自然。'),select('level','提示详细程度',[['light','简短'],['standard','标准']]),bool('repetition_hints','提醒重复句式','近期多次使用相似句式时，提醒助手根据当前话题调整表达。')],advanced:[]},
      mood:{common:[bool('enabled','记录共享心情'),bool('policy.auto_judge','低频判断心情变化'),select('policy.inject_mode','带入对话的方式',[['off','不带入'],['mood','当前心情'],['event','有明显变化时']])],advanced:[slider('policy.baseline','平常心情基线',0,100,'0—100',{decimal:true}),slider('policy.floor','心情下限',0,100,'0—100',{decimal:true}),num('policy.decay_half_hours','平复一半所需小时','',{min:0.01,decimal:true}),slider('policy.significant_delta','明显变化阈值',0,100,'',{decimal:true}),num('policy.inject_per_day','每日心情注入上限')]},
      hormone:{common:[bool('enabled','记录精力与压力'),select('mode','如何影响聊天',[['active','结合心情调整表达'],['observe','只观察变化']])],advanced:[
        num('policy.daily_token_budget','精力消耗基准（Token）','',{min:1,max:1000000000}),num('policy.rest_after_minutes','休息多久后恢复（分钟）','',{min:0.01,max:10000,decimal:true}),num('policy.recovery_half_hours','恢复一半所需小时','',{min:0.01,max:10000,decimal:true}),
        num('policy.day_energy_baseline','白天精力基线','',{max:100,decimal:true}),num('policy.night_energy_baseline','夜间精力基线','',{max:100,decimal:true}),num('policy.night_start_hour','夜间开始（几点）','',{max:23}),num('policy.night_end_hour','夜间结束（几点）','',{max:23}),num('policy.daily_recovery','跨天恢复幅度','',{max:100,decimal:true}),
        num('policy.stress_half_hours','压力平复一半所需小时','',{min:0.01,max:10000,decimal:true}),num('policy.reward_half_minutes','愉悦平复一半所需分钟','',{min:0.01,max:10000,decimal:true}),num('policy.boredom_after_minutes','多久无人互动后无聊（分钟）','',{min:0.01,max:10000,decimal:true}),num('policy.boredom_half_hours','无聊增长一半所需小时','',{min:0.01,max:10000,decimal:true}),
        num('policy.debt_ratio','熬夜疲劳累计倍率','',{max:10,decimal:true}),num('policy.debt_max','熬夜最多压低精力上限','',{max:80,decimal:true}),num('policy.debt_decay_hours','熬夜疲劳消退小时','',{min:0.01,max:10000,decimal:true}),
        num('policy.stress_cost','压力对消耗的影响','',{max:3,decimal:true}),num('policy.reward_cost','愉悦对消耗的缓解','',{max:3,decimal:true}),num('policy.reward_stress_decay','愉悦对压力平复的帮助','',{max:0.95,decimal:true}),num('policy.stress_recovery','压力对恢复的影响','',{max:3,decimal:true}),
        num('policy.stress_high','压力提示阈值','',{max:100,decimal:true}),num('policy.energy_low','低精力提示阈值','',{max:100,decimal:true}),num('policy.reward_high','愉悦提示阈值','',{max:100,decimal:true}),num('policy.boredom_high','无聊提示阈值','',{max:100,decimal:true}),num('policy.reminder_minutes','同一状态多久再提醒（分钟）','',{min:0.01,max:10000,decimal:true}),
      ]},
      shared_media:{common:[slider('expression.media_preference','表情、表情包与图库使用倾向',1,10,'',{defaultValue:5})],advanced:[]},
      memory:{common:[bool('memory.enabled','启用共享长期记忆'),num('memory.hit_limit','每次最多带入条数'),num('memory.max_injection_chars','每次带入记忆的字数上限')],advanced:[bool('memory.consolidation_enabled','允许整理记忆'),num('memory.consolidation_batches_per_day','每天最多整理批数'),num('memory.consolidation_source_limit','每批最多证据条数'),num('memory.consolidation_max_chars','每批整理字数上限'),bool('memory.backup_enabled','自动备份'),select('familiarity.sharing','熟人检索范围',[['global','全平台相关熟人'],['platform','仅当前平台']]),num('familiarity.max_people','每次最多熟人数','最多3人',{min:1,max:3}),num('familiarity.max_context_chars','熟人片段字数上限','最多180字',{min:32,max:180})]},
      learning:{common:[bool('enabled','从阅读与互动中积累学习'),num('max_reflections_per_task','每个任务最多反思条数'),num('max_context_chars','学习线索上下文字数')],advanced:[num('max_topics','最多保留兴趣主题数')]},
      learning_loop:{common:[bool('enabled','学习表达与用法'),bool('policy.review_once_daily','每天自动整理一次','按北京时间换日，有新来源时在谷时自动整理一批。手动整理继续按每日上限执行。'),num('policy.review_interval_minutes','自动整理间隔（分钟）','关闭每天自动整理一次后生效。',{min:1,max:10000,decimal:true}),num('policy.review_max_per_day','每日整理批次上限','设为 0 时暂停整理。开启每天自动整理一次时，自动整理每天最多一批。',{min:0,max:100}),num('policy.review_sources_per_batch','每次最多整理几条来源','',{min:1,max:10})],advanced:[
        num('policy.max_cards','最多保留学习项','',{min:1,max:1000}),num('policy.max_hint_chars','每次最多带入学习字数','',{min:0,max:2000}),num('policy.meme_cooldown_minutes','同一个梗再次使用间隔（分钟）','',{min:0,max:10000,decimal:true}),num('policy.recent_window_minutes','重复使用检查范围（分钟）','',{min:1,max:10000,decimal:true}),num('policy.max_meme_uses_per_context','同一话题内最多用梗次数','',{min:1,max:100}),num('policy.review_retry_minutes','整理失败后等待分钟','',{min:1,max:10000,decimal:true}),num('policy.review_max_attempts','每条来源最多整理几次','',{min:1,max:100}),
      ]},
      opportunities:{common:[bool('enabled','活动总开关'),bool('idle.enabled','空闲自主活动'),minutes('idle.min_idle_ms','空闲多久再找机会','贴吧、B站的评论监测与自动回复不重置此计时。'),minutes('idle.explore_every_ms','探索机会间隔'),minutes('idle.chat_every_ms','主动聊天机会间隔'),bool('budget.urgent_human_allowed','为真人新消息保留及时回应')],advanced:[choices('idle.explore_platforms','可探索平台',[['bilibili','B站'],['tieba','贴吧']]),choices('idle.qq_targets','主动聊天对象',[['owner','主人'],['group','群友'],['contact','指定好友']]),f('qq.group_conversations','允许主动聊天的群','qq_groups','每行填写一个群号'),f('qq.private_conversations','允许主动私聊的好友','qq_contacts','每行一个完整QQ号，并勾选上面的“指定好友”。只会联系QQ好友；来信回复仍遵守私聊设置。'),bool('qq.profile_authorized','允许更换自身头像和昵称'),num('qq.quiet_start_hour','QQ安静时段开始','0—23',{max:23}),num('qq.quiet_end_hour','QQ安静时段结束','开始和结束相同表示不另设安静时段',{max:23}),f('time_zone','作息时区'),list('holidays','节假日','每行一个 YYYY-MM-DD')]},
      budget:{common:[num('budget.daily_wake_limit','每日主动唤醒上限（次）','只限制自主浏览、主动搭话与后台整理；手动执行和回应来信不限次数。0暂停自主唤醒。',{min:0}),num('budget.max_steps','单次任务最多步骤','',{min:1,max:100})],advanced:[num('batching.max_concurrent','同时思考任务总上限','各平台共用此上限；已生成的评论发表独立运行',{min:1,max:100}),num('batching.max_per_platform','单平台同时思考上限','同平台发表使用独立队列',{min:1,max:100}),num('batching.max_publications_per_platform','单平台同时发送上限','可以同时准备多条发送，平台自己的发表额度和间隔照常执行',{min:1,max:100,defaultValue:1}),seconds('batching.batch_ms','普通消息合并窗口'),num('batching.max_batch','一批最多事件数','',{min:1}),num('mood_judge.max_per_day','每日心情判断上限')]},
      bilibili:{common:[bool('enabled','启用B站'),num('bilibili.limits.read_per_round','每轮最多浏览视频数','读取失败会在本轮换候选；尝试数最多为此值的2倍，不冒充完整看完',{min:1,max:30}),num('bilibili.limits.reply_per_round','每轮评论总上限','视频下评论与回复别人合计；0表示只浏览',{min:0,max:30}),bool('bilibili.permissions.comment','允许评论和回复'),bool('bilibili.interaction.reply_to_comments','主动参与评论区讨论','批量读取少量留言，优先挑有内容的回复；与视频评论共用每轮上限。'),bool('bilibili.permissions.dynamic','允许发动态'),bool('bilibili.permissions.stickers','允许合适的表情包'),list('bilibili.preferences.like','感兴趣的内容'),list('bilibili.preferences.dislike','不感兴趣的内容')],advanced:[num('bilibili.interaction.comment_sample_size','每次批量浏览最多带入评论数','1—10，默认6条，在本批视频间分配；不按视频数倍增，不额外开模型请求。',{min:1,max:10}),list('bilibili.preferences.keywords','关注关键词'),bool('bilibili.sharing.enabled','允许分享内容'),bool('bilibili.permissions.direct_message','允许私信回复'),bool('bilibili.permissions.live_danmaku','允许发送直播弹幕'),num('bilibili.sharing.daily_limit','每天分享上限'),num('bilibili.risk.write_daily','浏览评论与发动态日上限'),num('bilibili.risk.reply_daily','来信回复日上限','独立于浏览评论和动态；未设置时沿用上项数值。每小时时限和发送间隔仍共用。'),seconds('bilibili.risk.write_gap_ms','两次发表最小间隔'),num('bilibili.risk.read_daily','每天读取上限'),bool('bilibili.transcription.enabled','无字幕时允许本地转写'),select('bilibili.transcription.model','转写模型',[['tiny','tiny'],['base','base'],['small','small'],['medium','medium']]),bool('bilibili.diary.enabled','记录公开日记'),bool('bilibili.diary.private_enabled','记录私密日记')]},
      inbox:{common:[bool('enabled','监测回复与提及'),select('scope','监测范围',[['both','回复与提及'],['replies','只看回复'],['mentions','只看提及']]),seconds('poll_interval_ms','收件箱检查间隔'),bool('all_day','全天收集新消息','收集事件本身不调用模型；处理仍遵守统一活动安排')],advanced:[bool('once_per_person','同一人只触发一次'),bool('mention_summary','收集提及摘要'),choices('channels','监测哪些消息',[['replies','评论回复'],['mentions','提到自己'],['dm','私信'],['live','直播弹幕']]),select('dm_scope','私信接收范围',[['owner','仅主人'],['allowlist','允许名单'],['all','全部私信']]),list('dm_allowed_uids','允许接收私信的B站UID'),bool('dm_seed_on_start','首次开启跳过旧私信'),f('room_uid','直播间号'),select('live_scope','直播弹幕范围',[['owner','仅主人'],['mention','提到自己'],['all','全部弹幕']]),list('live_ignore_uids','忽略的直播用户UID'),bool('live_seed_on_start','首次开启跳过历史弹幕')]},
      tieba:{common:[bool('enabled','启用贴吧'),list(TIEBA_BARS,'常逛的吧'),list('tieba.learning.corpus_bars','对话语料来源吧','每行一个吧名，最多 16 个。独立采集公开对话，不会因此逛吧、发帖或回帖。排除名单优先，留空关闭。'),choices(PROACTIVE_POST_BARS,'允许主动发帖的吧',[],'从常逛的吧中勾选。空闲浏览和手动刷一轮都适用，需同时开启「发新帖」。'),choices(REPLY_EACH_READ_BARS,'逐帖回帖的吧',[],'在选中的吧，主动浏览和手动刷一轮都会给本轮读到且尚未回过的帖子各写一条普通回复，遵守本轮名额与发送间隔。'),list('tieba.learning.excluded_bars','不从这些吧学习','每行一个吧名。仍可阅读和正常互动。'),list('tieba.ignored_reply_bars','永久忽略来信的吧','每行填写一个实际吧名。忽略这些吧的回复和艾特。'),list('tieba.keywords','关注话题'),num('tieba.limits.read_per_round','每轮最多浏览帖数','按打开的不同帖子计数，翻页不重复；读取失败可能提前结束',{min:1,max:30}),num('tieba.limits.reply_per_round','每轮评论总上限','普通帖子评论与楼中楼合计；0 表示不回帖',{min:0,max:100}),num('tieba.limits.sub_reply_per_round','其中楼中楼上限','包含在评论总上限中；0表示不回楼中楼',{min:0,max:100}),bool('tieba.comment_inbox.enabled','监测并回应评论回复','全天检查别人对自己帖子、评论和楼中楼的回复；空检查不调用模型，不重置主动活动空闲计时。'),seconds('tieba.comment_inbox.poll_interval_ms','评论回复检查间隔'),bool('tieba.permissions.reply','允许评论帖子和回帖'),bool('tieba.permissions.sub_reply','精确回复到楼中楼','回复某楼先定位该楼；回复楼中楼某个人时绑定那条子评论，定位失败不改发新楼'),bool('tieba.permissions.new_thread','允许发新帖'),bool('tieba.permissions.topic_mention','主动发帖时允许艾特','仅在主题内容确实需要对方参与时使用真实艾特。'),bool('tieba.permissions.edit_signature','允许自行修改签名','助手可在刷帖时更新自己的贴吧个性签名。'),bool('tieba.permissions.images','允许图片和表情包'),bool('tieba.permissions.direct_message','允许回复贴吧私信'),bool('tieba.inbox.enabled','监测新私信','空收件箱不调用模型；首次开启默认跳过旧消息')],advanced:[list('tieba.chapter_publication_limits','章回发表截止','每行填写帖子编号和最后允许发表的回号，如 12345678 20。限额内优先发表，超过的回目留在队列中。'),num('tieba.reply_context.peer_history_limit','双方历史往来最多几条','助手和对方合计，优先当前楼的公开往来。0 表示不带入。',{min:0,max:50,defaultValue:3}),num('tieba.reply_context.nearby_reply_limit','同楼附近发言最多几条','用于楼中楼。0 表示不带入，上下文较长时会少带几条。',{min:0,max:10,defaultValue:4}),bool('tieba.comment_inbox.seed_on_start','首次开启跳过旧评论回复'),num('tieba.comment_inbox.max_pages','每次评论通知最多检查页数','每页通常20条；未扫描完保留检查点。',{min:1,max:30}),bool('tieba.inbox.allow_legacy_auth','允许官方旧版IM认证','该官方接口首次认证不使用TLS并传输登录态；消息正文随后加密。仅在理解此风险并明确允许后开启。'),seconds('tieba.inbox.poll_interval_ms','私信检查间隔'),seconds('tieba.inbox.gap_ms','私信发送最小间隔'),num('tieba.inbox.daily_limit','每天最多发送私信数'),bool('tieba.inbox.seed_on_start','首次开启跳过旧私信'),num('tieba.limits.reply_per_day','每天回帖上限'),num('tieba.limits.sub_reply_per_day','每天楼中楼上限'),num('tieba.limits.new_thread_per_day','每天新帖上限'),seconds('tieba.limits.reply_gap_ms','两次回复间隔'),bool('tieba.permissions.sign','自动签到'),bool('tieba.learning.bar_style_enabled','按吧积累说话参考'),bool('tieba.diary.enabled','记录公开日记'),bool('tieba.diary.private_enabled','记录私密日记')]},
      qq_owner:{common:[f('qq.owner_conversation','主人 QQ 号','qq_owner','普通 QQ 用这个号码核对主人。官方 QQ 机器人使用扫码授权的身份。')],advanced:[]},
      qq:{common:[bool('enabled','启用QQ'),select('qq.participation.mode','群里怎么回应',[['all','全部消息'],['mentions','仅明确找我'],['interest_or_mention','感兴趣或明确找我']]),minutes('qq.participation.window_ms','话题统计时长'),num('qq.participation.max_topics','最多参与话题数','每个群独立计算；0表示不设此项上限',{min:0,max:1000}),bool('qq.participation.mention_exempt','明确找我时不受话题上限限制'),list('qq.participation.address_names','我的称呼'),list('qq.participation.interest_terms','额外感兴趣的关键词'),bool('qq.participation.learned_interests','结合公开学习记录选择兴趣'),select('qq.access.dm_policy','私聊接收范围',[['open','开放'],['allowlist','允许名单'],['disabled','关闭']]),list('qq.access.allowed_private_uids','允许私聊的QQ','保留完整QQ号，每行一个'),select('qq.access.group_policy','群聊接收范围',[['open','开放'],['allowlist','允许名单'],['disabled','关闭']]),list('qq.access.allowed_group_uids','允许接收消息的群','保留完整群号，每行一个')],advanced:[select('qq.transport.mode','连接方式',[['forward','正向WebSocket'],['reverse','反向WebSocket']]),f('qq.transport.url','WebSocket地址'),f('qq.transport.napcat_login_url','NapCat 登录页地址','普通 QQ 账号扫码时打开的管理页。'),bool('qq.access.owner_group_tools','主人在群里使用 DSH 工具','只有本轮发言者通过主人身份核验时才生效。'),f('qq.transport.host','反向监听地址'),num('qq.transport.port','反向监听端口','',{max:65535}),bool('qq.access.ignore_self','忽略自己发送的消息'),num('qq.writes.per_minute','每分钟最多发送数'),num('qq.writes.per_day','每天最多发送数'),bool('qq.conversation.split_final_reply','短回复分条发送','同一轮的短回复可按完整句子拆成多个气泡，最多三条。长回复沿用现有发送方式。'),bool('qq.conversation.interim_messages','发送处理中提示')]},
    }
    // Presentation only: paths, values, units, bounds and request handlers stay unchanged.
    const PRESENTATION = {
      mood:{labels:{enabled:'共用心情', 'policy.auto_judge':'自动感受心情变化','policy.inject_mode':'聊天时带入心情','policy.baseline':'平常心情（0—100）','policy.floor':'最低心情（0—100）','policy.decay_half_hours':'平复一半要多久（小时）','policy.significant_delta':'多大变化算明显','policy.inject_per_day':'每天最多带入次数'}},
      hormone:{more:[['活动与恢复',['policy.daily_token_budget','policy.rest_after_minutes','policy.recovery_half_hours','policy.day_energy_baseline','policy.daily_recovery']],['夜间与熬夜',['policy.night_start_hour','policy.night_end_hour','policy.night_energy_baseline','policy.debt_ratio','policy.debt_max','policy.debt_decay_hours']],['状态平复',['policy.stress_half_hours','policy.reward_half_minutes','policy.boredom_after_minutes','policy.boredom_half_hours']],['状态联动',['policy.stress_cost','policy.reward_cost','policy.reward_stress_decay','policy.stress_recovery']],['带入聊天',['policy.stress_high','policy.energy_low','policy.reward_high','policy.boredom_high','policy.reminder_minutes']]]},
      memory:{common:['memory.enabled','familiarity.sharing'],labels:{'memory.enabled':'记住发生的事','familiarity.sharing':'聊天时想起哪些熟人','memory.hit_limit':'聊天时最多想起几条','memory.max_injection_chars':'聊天时记忆字数上限','memory.consolidation_enabled':'允许整理记忆','memory.consolidation_batches_per_day':'每天最多整理几次','memory.consolidation_source_limit':'每次整理几条来源','memory.consolidation_max_chars':'每次整理字数上限','memory.backup_enabled':'自动备份','familiarity.max_people':'每次最多想起几个人','familiarity.max_context_chars':'熟人信息字数上限'},more:[['聊天时想起什么',['memory.hit_limit','memory.max_injection_chars','familiarity.max_people','familiarity.max_context_chars']],['整理与备份',['memory.consolidation_enabled','memory.consolidation_batches_per_day','memory.consolidation_source_limit','memory.consolidation_max_chars','memory.backup_enabled']]]},
      learning:{common:['enabled'],labels:{enabled:'学习总开关',max_reflections_per_task:'每轮最多记几条心得',max_context_chars:'聊天时心得字数上限',max_topics:'最多保留几个兴趣话题'}},
      learning_loop:{more:[['聊天时怎么用',['policy.max_hint_chars','policy.meme_cooldown_minutes','policy.recent_window_minutes','policy.max_meme_uses_per_context']],['保存与重试',['policy.max_cards','policy.review_retry_minutes','policy.review_max_attempts']]]},
      opportunities:{labels:{enabled:'活动总开关','idle.enabled':'空闲时自己找事做','idle.min_idle_ms':'空闲多久后活动（分钟）','idle.explore_every_ms':'自动浏览间隔（分钟）','idle.chat_every_ms':'主动聊天间隔（分钟）','budget.urgent_human_allowed':'有人找时及时回应','idle.explore_platforms':'平时逛哪里','idle.qq_targets':'主动找谁聊天','qq.group_conversations':'主动聊天的群号','qq.private_conversations':'主动私聊的好友QQ号','qq.profile_authorized':'可以自己换头像和昵称','qq.quiet_start_hour':'安静时段开始（几点）','qq.quiet_end_hour':'安静时段结束（几点）',time_zone:'时区'},sections:[['什么时候活动',['idle.min_idle_ms','idle.explore_every_ms','idle.chat_every_ms']]],more:[['QQ主动聊天',['idle.qq_targets','qq.group_conversations','qq.private_conversations','qq.profile_authorized','qq.quiet_start_hour','qq.quiet_end_hour']],['活动范围与日期',['idle.explore_platforms','time_zone','holidays']]]},
      budget:{common:['budget.daily_wake_limit','budget.max_steps'],labels:{'budget.daily_wake_limit':'每天最多主动活动（次）','budget.max_steps':'一轮最多操作几步','batching.max_concurrent':'最多同时处理几件事','batching.max_per_platform':'每个平台同时处理几件事','batching.max_publications_per_platform':'每个平台同时发送几条','batching.batch_ms':'消息等多久合并（秒）','batching.max_batch':'每批最多几条消息','mood_judge.max_per_day':'每天最多感受几次心情'},more:[['处理速度与回答',['batching.max_concurrent','batching.max_per_platform','batching.max_publications_per_platform','batching.batch_ms','batching.max_batch','mood_judge.max_per_day']]]},
      bilibili:{labels:{'bilibili.limits.read_per_round':'一轮最多看几个视频','bilibili.limits.reply_per_round':'一轮最多评论几条','bilibili.permissions.comment':'评论和回复','bilibili.interaction.reply_to_comments':'主动和评论区的人聊天','bilibili.permissions.dynamic':'发动态','bilibili.permissions.stickers':'用表情包','bilibili.interaction.comment_sample_size':'一轮参考几条评论','bilibili.sharing.enabled':'分享看到的内容','bilibili.permissions.direct_message':'回复私信','bilibili.permissions.live_danmaku':'发直播弹幕','bilibili.sharing.daily_limit':'每天最多分享几次','bilibili.risk.write_daily':'浏览评论和动态的每日上限','bilibili.risk.reply_daily':'每天最多回复来信几次','bilibili.risk.write_gap_ms':'两次发表间隔（秒）','bilibili.risk.read_daily':'每天最多读取几次','bilibili.transcription.enabled':'没字幕时转成文字','bilibili.transcription.model':'转写模型'},sections:[['刷视频',['bilibili.limits.read_per_round','bilibili.limits.reply_per_round']],['可以做什么',['bilibili.permissions.comment','bilibili.interaction.reply_to_comments','bilibili.permissions.dynamic','bilibili.permissions.stickers']],['兴趣',['bilibili.preferences.like','bilibili.preferences.dislike']]],more:[['其他互动',['bilibili.sharing.enabled','bilibili.permissions.direct_message','bilibili.permissions.live_danmaku','bilibili.sharing.daily_limit']],['每天的次数',['bilibili.risk.write_daily','bilibili.risk.reply_daily','bilibili.risk.write_gap_ms','bilibili.risk.read_daily']],['阅读与日记',['bilibili.interaction.comment_sample_size','bilibili.preferences.keywords','bilibili.transcription.enabled','bilibili.transcription.model','bilibili.diary.enabled','bilibili.diary.private_enabled']]]},
      inbox:{labels:{enabled:'自动查看新消息',scope:'看哪些提醒',poll_interval_ms:'隔多久检查（秒）',all_day:'全天检查',once_per_person:'每个人只回应一次',mention_summary:'带入被提到的内容',channels:'接收哪些消息',dm_scope:'接收谁的私信',dm_allowed_uids:'允许的B站用户ID',dm_seed_on_start:'开启时跳过旧私信',room_uid:'直播间号',live_scope:'接收哪些弹幕',live_ignore_uids:'忽略的B站用户ID',live_seed_on_start:'开启时跳过旧弹幕'},more:[['消息范围',['channels','once_per_person','mention_summary']],['私信',['dm_scope','dm_allowed_uids','dm_seed_on_start']],['直播弹幕',['room_uid','live_scope','live_ignore_uids','live_seed_on_start']]]},
      tieba:{common:['enabled',TIEBA_BARS,'tieba.learning.corpus_bars',PROACTIVE_POST_BARS,REPLY_EACH_READ_BARS,'tieba.limits.read_per_round','tieba.limits.reply_per_round','tieba.limits.sub_reply_per_round','tieba.permissions.reply','tieba.permissions.sub_reply','tieba.permissions.new_thread','tieba.permissions.topic_mention','tieba.permissions.edit_signature','tieba.permissions.images','tieba.comment_inbox.enabled','tieba.comment_inbox.poll_interval_ms'],labels:{'tieba.limits.read_per_round':'一轮最多看几个帖子','tieba.limits.reply_per_round':'一轮最多回几条','tieba.limits.sub_reply_per_round':'其中楼中楼最多几条','tieba.ignored_reply_bars':'永久忽略来信的吧','tieba.comment_inbox.enabled':'有人回复时自动回应','tieba.comment_inbox.poll_interval_ms':'隔多久检查回复（秒）','tieba.permissions.reply':'评论和回帖','tieba.permissions.sub_reply':'回复到楼中楼','tieba.permissions.new_thread':'发新帖','tieba.permissions.images':'用图片和表情包','tieba.permissions.direct_message':'回复私信','tieba.inbox.enabled':'自动查看私信','tieba.comment_inbox.seed_on_start':'开启时跳过旧回复','tieba.comment_inbox.max_pages':'每次最多检查几页回复','tieba.inbox.allow_legacy_auth':'启用旧版私信登录','tieba.inbox.poll_interval_ms':'隔多久检查私信（秒）','tieba.inbox.gap_ms':'两条私信间隔（秒）','tieba.inbox.daily_limit':'每天最多发几条私信','tieba.inbox.seed_on_start':'开启时跳过旧私信','tieba.limits.reply_per_day':'每天最多回帖几条','tieba.limits.sub_reply_per_day':'每天最多回楼中楼几条','tieba.limits.new_thread_per_day':'每天最多发几个帖子','tieba.limits.reply_gap_ms':'两次回复间隔（秒）','tieba.learning.bar_style_enabled':'学习各个吧的说话方式'},sections:[['逛哪些吧',['tieba.bars']],['对话学习',['tieba.learning.corpus_bars']],['每轮数量',['tieba.limits.read_per_round','tieba.limits.reply_per_round','tieba.limits.sub_reply_per_round']],['可以做什么',['tieba.permissions.reply','tieba.permissions.sub_reply','tieba.permissions.new_thread','tieba.permissions.images']],['自动看回复',['tieba.comment_inbox.enabled','tieba.comment_inbox.poll_interval_ms','tieba.ignored_reply_bars']]],more:[['章回发表',['tieba.chapter_publication_limits']],['回帖上下文',['tieba.reply_context.peer_history_limit','tieba.reply_context.nearby_reply_limit']],['私信',['tieba.permissions.direct_message','tieba.inbox.enabled','tieba.inbox.allow_legacy_auth','tieba.inbox.poll_interval_ms','tieba.inbox.gap_ms','tieba.inbox.daily_limit','tieba.inbox.seed_on_start']],['次数与检查范围',['tieba.comment_inbox.seed_on_start','tieba.comment_inbox.max_pages','tieba.limits.reply_per_day','tieba.limits.sub_reply_per_day','tieba.limits.new_thread_per_day','tieba.limits.reply_gap_ms']],['学习与日记',['tieba.keywords','tieba.permissions.sign','tieba.learning.bar_style_enabled','tieba.diary.enabled','tieba.diary.private_enabled']]]},
      qq:{labels:{'qq.access.require_mention':'群里只回应@我','qq.access.dm_policy':'接收谁的私聊','qq.access.allowed_private_uids':'允许私聊的QQ号','qq.access.group_policy':'接收哪些群的消息','qq.access.allowed_group_uids':'接收消息的群号','qq.transport.url':'连接地址','qq.transport.host':'监听地址','qq.transport.port':'端口','qq.writes.per_minute':'每分钟最多发几条','qq.writes.per_day':'每天最多发几条','qq.conversation.interim_messages':'回复前显示处理中'},sections:[['群里怎么回应',['qq.participation.mode','qq.participation.window_ms','qq.participation.max_topics','qq.participation.mention_exempt','qq.participation.address_names','qq.participation.interest_terms','qq.participation.learned_interests']]],more:[['谁能找我',['qq.access.dm_policy','qq.access.allowed_private_uids','qq.access.group_policy','qq.access.allowed_group_uids']],['连接与发送',['qq.transport.mode','qq.transport.url','qq.transport.host','qq.transport.port','qq.access.ignore_self','qq.writes.per_minute','qq.writes.per_day','qq.conversation.split_final_reply','qq.conversation.interim_messages']]]},
    }
    const INPUT_HINTS={'expression.media_preference':'QQ、B 站和贴吧共用这项偏好。1 档只在明显贴合时考虑，10 档更愿意找图、收藏和用表情。发图受各平台权限和额度限制。','qq.participation.mode':'兴趣先由本地候选筛选，再由助手决定是否开口；不感兴趣就保持安静。明确找我包括@、回复我的消息和直接叫配置的称呼。','qq.participation.window_ms':'滚动统计，每个群独立计算；引用同一话题或内容相近时合并，未发出不算实际参与。','qq.participation.max_topics':'0表示不设此项上限。同一话题连续交流不按消息条数累加，待发或结果未知的回复会暂占名额。','qq.participation.address_names':'每行一个，至少2个字；同时识别当前QQ人设名字。引用里的称呼不算直接找我。','qq.participation.interest_terms':'每行一个，至少2个字；只作为候选，不强制遇到关键词就回。','qq.participation.learned_interests':'只从有公开来源的学习兴趣中补充，不使用其他私聊的内容。','memory.max_injection_chars':'字数越少，聊天带入的记忆越省Token。','budget.daily_wake_limit':'0表示暂停主动活动。','bilibili.limits.reply_per_round':'0表示只看不说。','tieba.limits.reply_per_round':'0 表示不回帖。新主题使用单独的发帖权限。','tieba.limits.sub_reply_per_round':'包含在上面的回复总数里。','qq.group_conversations':'每行一个群号。','qq.quiet_end_hour':'与开始时间相同，表示不另设安静时段。','holidays':'每行一个日期，如2026-11-03。','tieba.inbox.allow_legacy_auth':'旧接口首次登录未加密，了解风险后再开启。','policy.daily_token_budget':'数值越大，同样的活动消耗精力越少。','policy.debt_max':'状态按0—100显示，这里限制熬夜带来的精力折损。','policy.night_end_hour':'与开始时间相同，表示不另设夜间时段。'}
    const ACTIVITY_SETTING_HELP={
      'idle.enabled':'空闲达到设定时长后，助手可以自己刷内容或主动聊天。',
      'idle.explore_every_ms':'两次自动浏览机会至少相隔多久。到时间还要符合空闲时长和活动时段。',
      'idle.chat_every_ms':'两次主动 QQ 聊天机会至少相隔多久。实际搭话取决于可联系的对象和安静时段。',
      'idle.explore_platforms':'选择空闲时轮流逛哪些平台。',
      'budget.urgent_human_allowed':'允许符合条件的真人来信在高峰时段也进入处理队列。',
      'budget.daily_wake_limit':'每天主动浏览、主动搭话和后台整理的次数上限。设为 0 会暂停这些活动。',
      'budget.max_steps':'一轮活动最多让模型处理几步。读帖或调用工具后继续思考会进入下一步。',
      'batching.max_concurrent':'所有平台合计能同时运行几轮模型任务。生成好的内容由发表队列另行发送。',
      'batching.max_per_platform':'同一个平台能同时运行几轮模型任务，同时受总并发上限约束。',
      'batching.max_publications_per_platform':'单个平台同一时刻可处理的发表任务数。平台限额和发送间隔仍在提交时生效。',
      'batching.batch_ms':'普通自动任务在入队后等待多久再处理，以便合并可一起处理的来信。实时来信使用独立的等待设置。',
      'batching.max_batch':'一轮模型任务最多合并几条同范围的来信。内容过长或预算不足时会分批。',
      'mood_judge.max_per_day':'每天最多自动根据真实互动评估几次心情。设为 0 会暂停自动评估。',
    }
    const PLATFORM_SETTING_HELP={
      opportunities:{enabled:'控制后台浏览、主动聊天、来信处理和资料整理。开启后，各项活动继续按自己的设置和时段运行。'},
      tieba:{enabled:'开启后可以浏览贴吧、查看新回复和执行已授权的互动。','tieba.permissions.new_thread':'控制能否发新的贴吧主题。自主浏览和手动刷一轮还要核对允许发帖的吧。'},
      bilibili:{enabled:'开启后可以浏览 B 站、查看新消息和执行已授权的互动。','bilibili.permissions.dynamic':'允许助手在 B 站发布自己的动态。'},
      qq:{enabled:'开启 QQ 连接并接收符合当前会话规则的消息。'},
    }
    for(const [name,spec]of Object.entries(FIELDS)){
      const view=PRESENTATION[name]??{},all=[...spec.common,...spec.advanced],byPath=new Map(all.map(field=>[field.path,field]))
      for(const field of all){
        field.label=view.labels?.[field.path]??field.label
        field.hint=PLATFORM_SETTING_HELP[name]?.[field.path]??ACTIVITY_SETTING_HELP[field.path]??INPUT_HINTS[field.path]??(field.hint||(['list','lines'].includes(field.type)?'每行一项。':''))
      }
      if(view.common){const selected=new Set(view.common);spec.common=view.common.map(path=>byPath.get(path));spec.advanced=all.filter(field=>!selected.has(field.path))}
      for(const field of all)if(field.options)field.options=field.options.map(([key,label])=>[key,({'global':'所有平台的熟人','platform':'当前平台的熟人','allowlist':'指定名单','mentions':'@我','both':'回复和@我','replies':'评论回复'})[key]??label]);spec.sections=view.sections??[];spec.more_sections=view.more??[]
    }

    const CSS = `
/* DSH links each settings navigation row to the icon slot with the same section ID. */
[data-shortcut-modal="settings"]>nav button:has([data-slot="settings.section.icon"] [data-oj-legacy-tieba-nav]){display:none}
.oj3-platform-event{margin:5px 0;padding:10px 14px;border:1px solid currentColor;border-color:color-mix(in srgb,currentColor 14%,transparent);border-radius:10px;overflow-wrap:anywhere}
.oj3-platform-event-heading{font-size:12px;font-weight:600;opacity:.78}
.oj3-platform-event-body{margin:4px 0;white-space:pre-wrap;line-height:1.55}
.oj3-platform-event a{font-size:12px;text-decoration:underline}
.oj3-platform-round-dock{font-size:12px}
.oj3-platform-round-dock summary{cursor:pointer;width:fit-content}
.oj3-platform-round-dock form{display:flex;align-items:end;flex-wrap:wrap;gap:8px;padding:8px 0}
.oj3-platform-round-dock label{display:grid;gap:2px}
.oj3-platform-round-dock input[type=number]{width:6em}
.oj3{--oj-border:var(--dsw-alias-border-l2,#dfe3e9);--oj-muted:var(--dsw-alias-label-tertiary,#687484);--oj-brand:var(--dsw-alias-brand-primary,#3975df);--oj-bg:var(--dsw-alias-background-l1,transparent);container:companion-panel / inline-size;color:var(--dsw-alias-label-primary,#263244);font:13px/1.6 system-ui,sans-serif;width:100%;max-width:1060px;min-width:0;padding:8px 4px 28px;box-sizing:border-box;overflow-wrap:anywhere}
.oj3 *{box-sizing:border-box}
.oj3 h2,.oj3 h3,.oj3 h4{font-weight:600;line-height:1.4;overflow-wrap:anywhere}
.oj3 h2{font-size:20px;margin:0}.oj3 h3{font-size:16px;margin:0 0 6px}.oj3 h4{font-size:13px;margin:0}.oj3 p{margin:7px 0}
.oj3 button,.oj3 input,.oj3 textarea,.oj3 select{font:inherit;color:inherit;max-width:100%}
.oj3 button{cursor:pointer;line-height:1.45}.oj3 button:disabled{cursor:default;opacity:.5}
.oj3 button:focus-visible,.oj3 input:focus-visible,.oj3 textarea:focus-visible,.oj3 select:focus-visible,.oj3 summary:focus-visible{outline:2px solid var(--oj-brand);outline-offset:3px}
.oj3 .oj3-head{display:flex;align-items:center;justify-content:space-between;gap:12px;margin-bottom:17px;min-width:0}.oj3-head>div{min-width:0}.oj3-head>.oj3-btn{flex:none}
.oj3 .oj3-subtitle,.oj3 .oj3-hint{color:var(--oj-muted);font-size:12px;line-height:1.6;overflow-wrap:anywhere}
.oj3 .oj3-nav{display:grid;grid-template-columns:repeat(7,minmax(0,1fr));gap:5px;padding:4px;border:1px solid var(--oj-border);border-radius:12px;margin-bottom:16px;min-width:0}
.oj3 .oj3-tab{border:0;background:transparent;padding:9px 6px;min-height:38px;min-width:0;border-radius:8px;white-space:nowrap;text-align:center}
.oj3 .oj3-tab[aria-selected=true]{background:var(--oj-brand);color:var(--dsw-alias-label-primary-foreground,#fff)}
.oj3 .oj3-layout{display:grid;grid-template-columns:142px minmax(0,1fr);gap:20px;align-items:start;min-width:0}
.oj3 .oj3-layout[data-has-subnav=false]{grid-template-columns:minmax(0,1fr)}
.oj3 .oj3-subnav{display:flex;flex-direction:column;gap:4px;border-right:1px solid var(--oj-border);padding-right:12px;position:sticky;top:8px;min-width:0}
.oj3 .oj3-subtab{border:0;background:transparent;text-align:left;padding:8px 10px;min-height:36px;min-width:0;border-radius:7px;color:var(--oj-muted);white-space:nowrap}
.oj3 .oj3-subtab[aria-selected=true]{background:rgba(100,130,180,.12);color:var(--oj-brand);font-weight:600}
.oj3 .oj3-content{min-width:0;width:100%}
.oj3 .oj3-card{border:1px solid var(--oj-border);border-radius:12px;padding:18px;margin-bottom:14px;background:var(--oj-bg);min-width:0;max-width:100%}
.oj3 .oj3-note{border-radius:8px;background:rgba(110,130,160,.08);padding:11px 13px;margin:10px 0;white-space:pre-wrap;overflow-wrap:anywhere;min-width:0;max-width:100%}
.oj3 .oj3-error{color:var(--dsw-alias-state-error-primary,#bc3d38);border:1px solid currentColor}.oj3 .oj3-success{color:var(--dsw-alias-state-success-primary,#27815b)}
.oj3 .oj3-row{display:flex;align-items:flex-start;justify-content:space-between;gap:14px;padding:11px 0;border-bottom:1px solid var(--oj-border);min-width:0}.oj3-row>*{min-width:0}.oj3 .oj3-row:last-child{border-bottom:0}
.oj3 .oj3-tieba-inbox-health{margin-block:8px 0;border-block-start:1px solid var(--oj-border)}
.oj3 .oj3-tieba-inbox-health .oj3-row{display:block;padding-block:8px}
.oj3 .oj3-tieba-inbox-health .oj3-inline{justify-content:space-between;gap:5px 10px}
.oj3 .oj3-form-row{display:grid;grid-template-columns:minmax(0,.9fr) minmax(0,1.1fr)}
.oj3 .oj3-label{flex:1;display:block;min-width:0;margin:0;line-height:1.6;overflow-wrap:anywhere}.oj3 .oj3-field-title{display:block;font-weight:500}
.oj3 .oj3-field-label{position:relative;display:flex;align-items:flex-start;gap:6px;min-width:0}.oj3 .oj3-field-label>.oj3-label{flex:0 1 auto}
.oj3 .oj3-setting-help{display:inline-flex;flex:none}
.oj3 .oj3-setting-help-button{display:inline-grid;place-items:center;width:22px;height:22px;min-width:22px;padding:0;border:1px solid var(--oj-border);border-radius:50%;background:transparent;color:var(--oj-muted);font-size:12px;font-weight:600}
.oj3 .oj3-setting-help-button:hover,.oj3 .oj3-setting-help-button[aria-expanded=true]{color:var(--oj-brand);border-color:currentColor}
.oj3 .oj3-setting-help-text{position:absolute;z-index:5;inset-block-start:100%;inset-inline-start:0;width:max-content;max-width:min(300px,calc(100cqi - 40px));padding:8px 10px;border:1px solid var(--oj-border);border-radius:8px;background:var(--dsw-alias-background-l2,light-dark(#fff,#26282c));box-shadow:0 4px 14px #0003;font-size:12px;line-height:1.65}
.oj3 .oj3-setting-help-text[hidden]{display:none}
.oj3 .oj3-field{display:block;background:var(--oj-bg);border:1px solid var(--oj-border);border-radius:7px;padding:8px 10px;width:100%;min-width:0;min-height:38px;line-height:1.5}
.oj3 .oj3-control{flex:0 1 320px;width:100%;min-width:0;max-width:100%}.oj3 .oj3-row-toggle{grid-template-columns:minmax(0,1fr) auto}.oj3 .oj3-control-toggle{width:auto;justify-self:end;display:flex;align-items:flex-start;padding-top:2px}
.oj3 .oj3-slider{display:grid;grid-template-columns:minmax(0,1fr) max-content;align-items:center;gap:12px;min-width:0}
.oj3 .oj3-slider input[type=range]{display:block;width:100%;min-width:0;height:38px;margin:0;padding:0;accent-color:var(--oj-brand);cursor:pointer}
.oj3 .oj3-slider input:disabled{opacity:.55;cursor:default}
.oj3 .oj3-slider output{min-width:3ch;text-align:end;font-variant-numeric:tabular-nums}
.oj3 textarea.oj3-field{min-height:86px;resize:vertical}.oj3 .oj3-manuscript{min-height:230px}
.oj3 .oj3-persona-toolbar{display:flex;justify-content:space-between;align-items:center;flex-wrap:wrap;gap:10px;padding:10px 0 14px;border-bottom:1px solid var(--oj-border);margin-bottom:15px}
.oj3 .oj3-persona-toolbar .oj3-actions{margin:0}
.oj3 .oj3-style-preview{display:grid;gap:10px;margin-top:16px;padding-top:14px;border-top:1px solid var(--oj-border);overflow-wrap:anywhere}
.oj3 .oj3-style-preview h4,.oj3 .oj3-style-preview ul{margin:0}
.oj3 .oj3-style-sample{display:flex;align-items:flex-start;gap:9px;padding:7px 0;border-bottom:1px solid var(--oj-border)}
.oj3 .oj3-style-sample input{flex:none;margin-top:3px}
.oj3 input[type=checkbox]{display:inline-block;appearance:auto;flex:0 0 17px;width:17px;min-width:17px;max-width:17px;height:17px;min-height:17px;padding:0;accent-color:var(--oj-brand);margin:2px 0}
.oj3 .oj3-actions{display:flex;align-items:center;flex-wrap:wrap;gap:8px;margin-top:14px;min-width:0}
.oj3 .oj3-btn{border:1px solid var(--oj-border);border-radius:7px;padding:7px 12px;min-height:36px;max-width:100%;background:transparent;white-space:normal;overflow-wrap:anywhere;text-align:center}
.oj3 .oj3-school-link{display:inline-flex;align-items:center;color:inherit;text-decoration:none}
.oj3 .oj3-primary{background:var(--oj-brand);border-color:transparent;color:var(--dsw-alias-label-primary-foreground,#fff)}
.oj3 .oj3-gallery-grid{display:grid;grid-template-columns:repeat(auto-fill,minmax(min(100%,124px),1fr));gap:10px;margin-top:12px}
.oj3 .oj3-gallery-item{display:grid;min-width:0;align-content:start;gap:5px;padding:0 0 8px;border:1px solid var(--oj-border);border-radius:8px;background:transparent;text-align:start;overflow:hidden}
.oj3 .oj3-gallery-item:disabled{opacity:1}
.oj3 .oj3-gallery-item:hover:not(:disabled){border-color:var(--oj-brand)}
.oj3 .oj3-gallery-image{display:grid;place-items:center;width:100%;aspect-ratio:1;background:rgba(110,130,160,.1);color:var(--oj-muted);font-size:12px}
.oj3 .oj3-gallery-image img{display:block;width:100%;height:100%;max-width:100%;aspect-ratio:1;object-fit:contain}
.oj3 .oj3-gallery-name,.oj3 .oj3-gallery-source{margin-inline:8px;min-width:0;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
.oj3 .oj3-gallery-source{color:var(--oj-muted);font-size:12px}
.oj3 .oj3-gallery-pagination{justify-content:flex-end;gap:6px}
.oj3 .oj3-gallery-pagination .oj3-btn{min-width:36px}
.oj3 .oj3-gallery-pagination .oj3-hint{margin-inline-start:4px;white-space:nowrap;font-variant-numeric:tabular-nums}
.oj3 .oj3-gallery-preview{width:min(720px,calc(100vw - 32px));max-height:calc(100vh - 32px);padding:14px;border:1px solid var(--oj-border);border-radius:12px;background:var(--dsw-alias-background-l2,light-dark(#fff,#26282c));color:inherit}
.oj3 .oj3-gallery-preview::backdrop{background:#0009}
.oj3 .oj3-gallery-preview-head{display:flex;justify-content:space-between;align-items:center;gap:12px;margin-bottom:10px}
.oj3 .oj3-gallery-preview-head h4{min-width:0}
.oj3 .oj3-gallery-preview img{display:block;max-width:100%;max-height:calc(100vh - 120px);object-fit:contain;margin:auto}
.oj3 .oj3-statgrid{display:grid;grid-template-columns:repeat(auto-fit,minmax(min(100%,148px),1fr));gap:10px;margin:14px 0;min-width:0}
.oj3 .oj3-stat{container-type:inline-size;border:1px solid var(--oj-border);border-radius:9px;padding:12px;min-width:0;max-width:100%}
.oj3 .oj3-value{font-size:22px;font-size:clamp(12px,calc(150cqi / var(--oj-value-length,9)),22px);font-weight:600;font-variant-numeric:tabular-nums;line-height:1.35;margin-top:4px;white-space:nowrap;min-width:0}
.oj3 .oj3-badge{display:inline-block;border-radius:100px;padding:1px 8px;background:rgba(110,130,160,.12);font-size:11px;max-width:100%;overflow-wrap:anywhere}
.oj3 .oj3-inline{display:flex;gap:9px;align-items:center;flex-wrap:wrap;min-width:0}.oj3 label.oj3-inline{display:inline-flex;align-items:flex-start;flex-wrap:nowrap;max-width:100%;gap:8px;line-height:1.6}
.oj3 .oj3-stack{display:grid;gap:10px;min-width:0}.oj3 .oj3-divider{height:1px;background:var(--oj-border);margin:16px 0}
.oj3 .oj3-learning-toolbar{display:flex;align-items:flex-end;flex-wrap:wrap;gap:9px;margin:14px 0}
.oj3 .oj3-learning-query{flex:1 1 220px;min-width:0}.oj3 .oj3-learning-filter{flex:0 1 140px;min-width:0}
.oj3 .oj3-learning-toolbar label{font-size:12px;display:block;margin-bottom:4px}
.oj3 .oj3-learning-card{border:1px solid var(--oj-border);border-radius:9px;padding:13px 14px;min-width:0}
.oj3 .oj3-learning-card h4{font-size:15px}.oj3 .oj3-learning-card p{overflow-wrap:anywhere}
.oj3 .oj3-learning-card .oj3-learning-status[data-status=active]{color:var(--dsw-alias-state-success-primary,#27815b)}
.oj3 .oj3-learning-card .oj3-learning-status[data-status=trial]{color:var(--oj-brand)}
.oj3 .oj3-learning-card .oj3-learning-example{padding-inline-start:10px;border-inline-start:2px solid var(--oj-border);margin-block:8px}
.oj3 .oj3-learning-card .oj3-actions{margin-top:9px}.oj3 .oj3-learning-card details{margin-top:10px;padding-top:8px}
.oj3 details{border-top:1px solid var(--oj-border);margin-top:15px;padding-top:12px;min-width:0}.oj3 summary{cursor:pointer;color:var(--oj-muted);padding:3px 0;overflow-wrap:anywhere}
.oj3 .oj3-pre{white-space:pre-wrap;overflow-wrap:anywhere;margin:8px 0;font:inherit;max-height:340px;max-width:100%;overflow:auto;min-width:0}.oj3 code{font-size:11px;overflow-wrap:anywhere}
.oj3 .oj3-progress{height:5px;border-radius:4px;background:rgba(100,130,180,.13);overflow:hidden;margin:10px 0}.oj3-progress>span{display:block;height:100%;background:var(--oj-brand)}
.oj3 .oj3-execution-progress{margin:12px 0;min-width:0}.oj3 .oj3-progress-label{display:flex;justify-content:space-between;gap:10px;font-size:12px;color:var(--oj-muted)}.oj3 .oj3-progress-indeterminate>span{animation:oj3-pulse-progress 1.4s ease-in-out infinite}@keyframes oj3-pulse-progress{from{transform:translateX(-110%)}to{transform:translateX(390%)}}@media(prefers-reduced-motion:reduce){.oj3 .oj3-progress-indeterminate>span{animation:none;opacity:.6}}
.oj3 .oj3-platform-row>strong{flex:none}.oj3 .oj3-platform-state{flex:1;min-width:0;text-align:right}
.oj3 .oj3-qr{width:180px;max-width:100%;display:block;margin:12px 0}.oj3 ul{padding-left:20px}.oj3 .oj3-empty{padding:18px 0;color:var(--oj-muted)}
.oj3 .oj3-task-card{white-space:normal}.oj3 .oj3-task-summary{margin:8px 0;font-weight:500;overflow-wrap:anywhere}.oj3 .oj3-task-result{border:1px solid var(--oj-border);border-radius:8px;padding:11px;margin-top:10px;min-width:0}.oj3 .oj3-reply-text{margin:8px 0 0;padding:8px 10px;border-left:2px solid var(--oj-brand);white-space:pre-wrap;overflow-wrap:anywhere;font:inherit;min-width:0}.oj3 .oj3-result-link{color:var(--oj-brand);text-decoration:underline;overflow-wrap:anywhere}.oj3 .oj3-task-observations{margin-top:9px}
.oj3 .oj3-quick-links,.oj3 .oj3-activity-toolbar,.oj3 .oj3-activity-filters{display:flex;align-items:center;gap:8px;flex-wrap:wrap}
.oj3 .oj3-setting-fold{margin:0;padding:8px 12px;border:1px solid var(--oj-border);border-radius:9px}
.oj3 .oj3-setting-fold>summary{font-weight:500;color:inherit}
.oj3 .oj3-setting-fold[open]>summary{margin-bottom:8px}
.oj3 .oj3-activity-toolbar .oj3-activity-search{flex:1 1 220px;width:auto}
.oj3 .oj3-activity-toolbar select{flex:0 1 auto;width:auto}
.oj3 .oj3-activity-filters{gap:6px;margin:10px 0 14px}
.oj3 .oj3-activity-filters .oj3-btn{display:flex;align-items:center;gap:6px;min-height:32px;padding:4px 10px}
.oj3 .oj3-activity-filters .oj3-btn span{color:var(--oj-muted);font-size:11px;font-variant-numeric:tabular-nums}
.oj3 .oj3-activity-filters .oj3-btn[aria-pressed=true]{border-color:var(--oj-brand);background:rgba(110,130,160,.12)}
.oj3 .oj3-activity-day h4{margin:18px 0 5px;color:var(--oj-muted);font-size:12px;font-variant-numeric:tabular-nums}
.oj3 .oj3-activity-day .oj3-task-card{border:0;border-top:1px solid var(--oj-border);border-radius:0;background:none;margin:0;padding:12px 2px;min-width:0}
.oj3 .oj3-activity-row-header,.oj3 .oj3-activity-row-footer{display:flex;justify-content:space-between;align-items:center;gap:7px;flex-wrap:wrap}
.oj3 .oj3-reply-like{min-height:32px;padding:4px 9px}
.oj3 .oj3-reply-like[aria-pressed=true]{border-color:var(--oj-brand);color:var(--oj-brand);background:rgba(110,130,160,.12)}
.oj3 .oj3-activity-platform{color:var(--oj-muted);font-size:12px}
.oj3 .oj3-activity-preview{margin:6px 0;display:-webkit-box;-webkit-box-orient:vertical;-webkit-line-clamp:2;overflow:hidden;overflow-wrap:anywhere;line-height:1.6}
.oj3 .oj3-task-card>details{margin-top:5px;padding-top:0;border:0}
.oj3 .oj3-activity-state[data-tone=success]{color:var(--dsw-alias-state-success-primary,#27815b);background:rgba(55,150,101,.12)}
.oj3 .oj3-activity-state[data-tone=warning]{color:var(--dsw-alias-state-warning-primary,#ad742a);background:rgba(199,147,69,.14)}
.oj3 .oj3-module-list{list-style:none;margin:0;padding:0}
.oj3 .oj3-module-list.oj3-module-children{box-sizing:border-box;flex:1 0 100%;min-width:0;padding-inline-start:14px;border-inline-start:1px solid var(--oj-border)}
.oj3 .oj3-module-row{align-items:center;flex-wrap:wrap}
.oj3 .oj3-module-summary{display:flex;flex:1 1 0;flex-wrap:wrap;justify-content:space-between;align-items:center;gap:10px 14px;min-width:0}
.oj3 .oj3-module-description{flex:1 1 230px}
.oj3 .oj3-module-actions{justify-content:flex-end}
.oj3 .oj3-module-actions .oj3-btn{min-height:32px;padding:4px 10px}
.oj3 .oj3-module-disclosure.oj3-btn{display:inline-grid;place-items:center;flex:0 0 36px;width:36px;height:36px;padding:0;margin-inline-start:auto;border-color:transparent;background:transparent;color:var(--oj-muted)}
.oj3 .oj3-module-disclosure.oj3-btn:hover,.oj3 .oj3-module-disclosure.oj3-btn:focus-visible{color:var(--oj-brand)}
.oj3 .oj3-module-disclosure-icon{width:8px;height:8px;border-inline-end:2px solid currentColor;border-block-end:2px solid currentColor;transform:rotate(-45deg)}
.oj3 .oj3-module-disclosure[aria-expanded=true] .oj3-module-disclosure-icon{transform:rotate(45deg)}
.oj3 .oj3-module-tools .oj3-module-description{overflow-wrap:anywhere}
.oj3 .oj3-module-link{display:inline-flex;align-items:center;color:var(--oj-brand);text-decoration:none}
.oj3 a.oj3-module-link:focus-visible{outline:2px solid var(--oj-brand);outline-offset:3px}
.oj3 .oj3-recent-source{padding:8px 10px;margin:8px 0;border-radius:7px;background:rgba(110,130,160,.07)}
.oj3 .oj3-recent-source p{margin:4px 0 0;font-size:12px;line-height:1.6;white-space:pre-wrap}
@container companion-panel (max-width:760px){.oj3 .oj3-layout{grid-template-columns:1fr;gap:12px}.oj3 .oj3-subnav{position:static;flex-direction:row;flex-wrap:wrap;border-right:0;border-bottom:1px solid var(--oj-border);padding:0 0 10px}.oj3 .oj3-subtab{text-align:center}}
@container companion-panel (max-width:680px){.oj3 .oj3-nav{grid-template-columns:repeat(3,minmax(0,1fr))}}
@container companion-panel (max-width:500px){.oj3 .oj3-card{padding:14px}.oj3 .oj3-statgrid{grid-template-columns:repeat(2,minmax(0,1fr))}.oj3 .oj3-statgrid>.oj3-stat:last-child:nth-child(odd){grid-column:1/-1}}
@container companion-panel (max-width:440px){.oj3 .oj3-form-row:not(.oj3-row-toggle){grid-template-columns:minmax(0,1fr);gap:7px}.oj3 .oj3-head{align-items:flex-start}.oj3 .oj3-control{flex-basis:100%}}
@container companion-panel (max-width:350px){.oj3 .oj3-statgrid{grid-template-columns:minmax(0,1fr)}.oj3 .oj3-nav{grid-template-columns:repeat(2,minmax(0,1fr))}}
.oj3 .oj3-head{margin-bottom:18px}.oj3 .oj3-head h2{font-size:22px;letter-spacing:.02em}.oj3 .oj3-nav{border:0;border-bottom:1px solid var(--oj-border);border-radius:0;padding:0 0 8px;gap:4px;margin-bottom:14px}.oj3 .oj3-tab{font-weight:500}.oj3 .oj3-layout{display:grid;grid-template-columns:minmax(0,1fr);gap:14px}.oj3 .oj3-subnav{display:flex;position:static;flex-direction:row;flex-wrap:wrap;gap:7px;border:0;padding:0;margin:0}.oj3 .oj3-subtab{flex:0 1 auto;min-height:32px;border:1px solid var(--oj-border);border-radius:18px;padding:5px 13px;text-align:center;white-space:normal}.oj3 .oj3-subtab[aria-selected=true]{font-weight:600}.oj3 .oj3-card{padding:18px;margin-bottom:14px;border-radius:12px}.oj3 .oj3-card>h3{font-size:16px;margin:0 0 12px}.oj3 .oj3-field-group{margin-top:20px}.oj3 .oj3-field-group>h4{font-size:12px;color:var(--oj-muted);font-weight:600;margin:0;padding:0 0 6px}.oj3 .oj3-field-group:first-child{margin-top:0}.oj3 .oj3-form-row{grid-template-columns:minmax(0,1fr) minmax(160px,.85fr);gap:16px;padding:12px 0}.oj3 .oj3-form-row:last-child{border-bottom:0}.oj3 .oj3-row-toggle{grid-template-columns:minmax(0,1fr) auto}.oj3 .oj3-field-title{font-size:13px}.oj3 .oj3-field{min-height:37px;border-radius:8px}.oj3 textarea.oj3-field{min-height:76px}.oj3 .oj3-manuscript{min-height:220px}.oj3 .oj3-btn{border-radius:8px}.oj3 .oj3-account-top{display:flex;justify-content:space-between;align-items:center;gap:12px}.oj3 .oj3-account-status{display:flex;align-items:center;gap:7px;font-weight:500}.oj3 .oj3-dot{height:7px;width:7px;border-radius:50%;background:var(--oj-muted);flex:none}.oj3 .oj3-dot-ready{background:#54ad80}.oj3 .oj3-dot-attention{background:#c79345}.oj3 .oj3-account-name{font-size:12px;color:var(--oj-muted);font-weight:400}.oj3 .oj3-account-tools{margin-top:12px}.oj3 .oj3-details{margin-top:10px;padding-top:8px}.oj3 .oj3-task-card>.oj3-inline{justify-content:space-between}.oj3 .oj3-task-summary{font-weight:400;font-size:13px}.oj3 .oj3-task-result{padding:10px;border-radius:8px}.oj3 .oj3-task-meta{font-size:11px;color:var(--oj-muted);margin-top:9px}.oj3 .oj3-statgrid{margin:10px 0;gap:9px}.oj3 .oj3-stat{border:0;background:rgba(115,130,150,.06);padding:12px;border-radius:9px}.oj3 .oj3-stat .oj3-value{font-size:clamp(12px,calc(150cqi / var(--oj-value-length,9)),23px)}.oj3 .oj3-status-list .oj3-platform-row{padding:12px 0}.oj3 .oj3-platform-row>.oj3-btn{min-height:30px;padding:4px 10px}.oj3 .oj3-platform-state{text-align:left}.oj3 .oj3-note{border-radius:8px}.oj3 details>summary{font-size:12px}.oj3 .oj3-primary{font-weight:500}
@container companion-panel (max-width:680px){.oj3 .oj3-nav{grid-template-columns:repeat(3,minmax(0,1fr))}}
@container companion-panel (max-width:440px){.oj3 .oj3-form-row:not(.oj3-row-toggle){grid-template-columns:minmax(0,1fr);gap:7px}.oj3 .oj3-card{padding:14px}.oj3 .oj3-account-top{align-items:flex-start}.oj3 .oj3-statgrid{grid-template-columns:minmax(0,1fr)}.oj3 .oj3-subtab{padding:5px 10px}.oj3 .oj3-platform-row{flex-wrap:wrap}}
.oj3 .oj3-head-actions{display:flex;align-items:center;justify-content:flex-end;flex-wrap:wrap;gap:9px;min-width:0}
@container companion-panel (max-width:440px){.oj3 .oj3-head{flex-wrap:wrap}.oj3 .oj3-head-actions{justify-content:flex-start}}
@container companion-panel (440px < width <= 680px){.oj3:not([data-appearance="classic"]) .oj3-nav{grid-template-columns:repeat(4,minmax(0,1fr))}}
` + "\n.oj3 .oj3-theme-legend {\n  position: absolute;\n  inline-size: 1px;\n  block-size: 1px;\n  padding: 0;\n  margin: -1px;\n  overflow: hidden;\n  clip-path: inset(50%);\n  white-space: nowrap;\n}\n\n.oj3 .oj3-theme-grid {\n  display: grid;\n  grid-template-columns: minmax(0, 1fr);\n  gap: 12px;\n  min-inline-size: 0;\n  margin: 15px 0 0;\n  padding: 0;\n  border: 0;\n}\n\n@container companion-panel (min-width: 420px) {\n  .oj3 .oj3-theme-grid { grid-template-columns: repeat(2, minmax(0, 1fr)); }\n}\n\n@container companion-panel (min-width: 820px) {\n  .oj3 .oj3-theme-grid { grid-template-columns: repeat(3, minmax(0, 1fr)); }\n}\n\n.oj3 .oj3-theme-option {\n  position: relative;\n  display: grid;\n  grid-template-columns: minmax(0, 1fr) auto;\n  align-items: center;\n  align-content: start;\n  gap: 9px;\n  min-inline-size: 0;\n  padding: 7px;\n  border: 1px solid var(--oj-border);\n  border-radius: 11px;\n  cursor: pointer;\n}\n\n.oj3 .oj3-theme-option:hover { border-color: var(--oj-brand); }\n.oj3 .oj3-theme-option:has(input:checked) { border-color: var(--oj-brand); box-shadow: inset 0 0 0 1px var(--oj-brand); }\n.oj3 .oj3-theme-option:has(input:focus-visible) { outline: 2px solid var(--oj-brand); outline-offset: 2px; }\n\n.oj3 .oj3-theme-option input[type=radio] {\n  position: absolute;\n  inset-block-start: 50%;\n  inset-inline-start: 50%;\n  inline-size: 1px;\n  block-size: 1px;\n  margin: 0;\n  opacity: 0;\n  pointer-events: none;\n}\n\n.oj3 .oj3-theme-name { min-inline-size: 0; margin-inline-start: 3px; overflow-wrap: anywhere; }\n.oj3 .oj3-theme-selection { display: grid; place-items: center; inline-size: 17px; block-size: 17px; margin-inline-end: 2px; border: 1px solid var(--oj-border); border-radius: 50%; }\n.oj3 .oj3-theme-option:has(input:checked) .oj3-theme-selection { border-color: var(--oj-brand); color: var(--oj-brand); }\n.oj3 .oj3-theme-option:has(input:checked) .oj3-theme-selection::before {\n  inline-size: 7px;\n  block-size: 4px;\n  border-inline-start: 1.5px solid currentColor;\n  border-block-end: 1.5px solid currentColor;\n  transform: translateY(-1px) rotate(-45deg);\n  content: \"\";\n}\n\n.oj3 .oj3-theme-preview {\n  --preview-ground: #eff3f6;\n  --preview-ink: #222e3a;\n  --preview-muted: #4a5c66;\n  --preview-card: #fff;\n  --preview-inset: #e6edf0;\n  --preview-line: #aebdc5;\n  --preview-accent: #327a71;\n  --preview-on-accent: #fff;\n  --preview-radius: 6px;\n  grid-column: 1 / -1;\n  display: grid;\n  grid-template-rows: minmax(39px, 1fr) min-content min-content;\n  align-content: stretch;\n  gap: 4px;\n  min-inline-size: 0;\n  inline-size: 100%;\n  min-block-size: 186px;\n  aspect-ratio: 1.6;\n  padding: 7px;\n  overflow: hidden;\n  border: 1px solid color-mix(in srgb, var(--preview-line) 75%, transparent);\n  border-radius: var(--preview-radius);\n  background: var(--preview-ground);\n  color: var(--preview-ink);\n  font: 7px/1.15 system-ui, \"PingFang SC\", \"Microsoft YaHei UI\", sans-serif;\n}\n\n.oj3 .oj3-theme-preview-head {\n  position: relative;\n  isolation: isolate;\n  display: flex;\n  align-items: flex-end;\n  justify-content: space-between;\n  min-inline-size: 0;\n  padding: 5px 7px;\n  overflow: hidden;\n  border-radius: var(--preview-radius);\n}\n\n.oj3 .oj3-theme-preview-identity { position: relative; z-index: 1; font-size: clamp(15px, 4.4cqi, 21px); font-weight: 830; line-height: 1; letter-spacing: -.07em; white-space: nowrap; }\n.oj3 .oj3-theme-preview-motif { display: none; position: absolute; inset-inline-end: 5px; inset-block: 0; inline-size: 46%; }\n\n.oj3 .oj3-theme-preview-nav {\n  display: grid;\n  grid-template-columns: repeat(4, minmax(0, 1fr));\n  gap: 2px;\n  min-inline-size: 0;\n  padding: 2px;\n  border: 1px solid var(--preview-line);\n  border-radius: var(--preview-radius);\n  background: var(--preview-card);\n}\n\n.oj3 .oj3-theme-preview-nav > span { padding: 2px 1px; border-radius: calc(var(--preview-radius) * .55); text-align: center; white-space: nowrap; }\n.oj3 .oj3-theme-preview-nav > span:first-child { background: var(--preview-accent); color: var(--preview-on-accent); font-weight: 700; }\n\n.oj3 .oj3-theme-preview-overview {\n  display: grid;\n  grid-template-columns: repeat(2, minmax(0, 1fr));\n  grid-template-areas: \"quick quick\" \"today today\" \"connections connections\";\n  gap: 4px;\n  min-inline-size: 0;\n}\n\n.oj3 .oj3-theme-preview-card {\n  display: grid;\n  align-content: start;\n  gap: 3px;\n  min-inline-size: 0;\n  padding: 3px 4px;\n  border: 1px solid var(--preview-line);\n  border-radius: var(--preview-radius);\n  background: var(--preview-card);\n}\n\n.oj3 .oj3-theme-preview-card > strong { font-size: 7.5px; line-height: 1.15; white-space: nowrap; }\n.oj3 .oj3-theme-preview-quick { grid-area: quick; }\n.oj3 .oj3-theme-preview-today { grid-area: today; }\n.oj3 .oj3-theme-preview-connections { grid-area: connections; }\n.oj3 .oj3-theme-preview-links, .oj3 .oj3-theme-preview-platforms { display: flex; flex-wrap: wrap; align-items: center; gap: 2px; min-inline-size: 0; }\n\n.oj3 .oj3-theme-preview-links > span {\n  padding: 1px 2px;\n  border-radius: calc(var(--preview-radius) * .42);\n  background: var(--preview-inset);\n  font-size: 6px;\n  white-space: nowrap;\n}\n\n.oj3 .oj3-theme-preview-metrics { display: grid; grid-template-columns: 1.65fr 1fr 1fr; gap: 2px; min-inline-size: 0; }\n.oj3 .oj3-theme-preview-metrics > span { display: grid; gap: 1px; min-inline-size: 0; padding: 2px; border-radius: calc(var(--preview-radius) * .42); background: var(--preview-inset); }\n.oj3 .oj3-theme-preview-metrics > span > span { color: var(--preview-muted); font-size: 5px; white-space: nowrap; }\n.oj3 .oj3-theme-preview-metrics b { font-size: 7px; font-variant-numeric: tabular-nums; }\n.oj3 .oj3-theme-preview-platforms > span { padding-inline-end: 4px; font-size: 6px; white-space: nowrap; }\n.oj3 .oj3-theme-preview-platforms > span::before { display: inline-block; inline-size: 3px; block-size: 3px; margin-inline-end: 2px; border-radius: 50%; background: var(--preview-accent); vertical-align: 1px; content: \"\"; }\n\n.oj3 .oj3-theme-option[data-style=\"classic\"] .oj3-theme-preview {\n  --preview-ground: var(--dsw-alias-background-l1, #eff3f6);\n  --preview-ink: var(--dsw-alias-label-primary, #222e3a);\n  --preview-muted: var(--dsw-alias-label-tertiary, #4a5c66);\n  --preview-card: var(--dsw-alias-background-l2, #fff);\n  --preview-line: var(--dsw-alias-border-l2, #aebdc5);\n  --preview-accent: var(--dsw-alias-brand-primary, #327a71);\n  --preview-on-accent: var(--dsw-alias-label-primary-foreground, #fff);\n  --preview-inset: color-mix(in srgb, var(--preview-card), var(--preview-accent) 13%);\n}\n\n.oj3 .oj3-theme-option[data-style=\"glass\"] .oj3-theme-preview {\n  --preview-ground: linear-gradient(145deg, #ff9f90 1%, #c5adff 46%, #8ee0d2 100%);\n  --preview-ink: #292147;\n  --preview-muted: #51436e;\n  --preview-card: #faf6ffd1;\n  --preview-inset: #f4ecff;\n  --preview-line: #79639d57;\n  --preview-accent: #6749b0;\n  --preview-radius: 8px;\n}\n\n.oj3 .oj3-theme-option[data-style=\"glass\"] .oj3-theme-preview-head { border: 1px solid #fff9; background: linear-gradient(120deg, #fff5, #fff1); }\n.oj3 .oj3-theme-option:is([data-style=\"glass\"], [data-style=\"aurora\"]) .oj3-theme-preview-overview { grid-template-columns: 1.4fr minmax(0, 1fr); grid-template-areas: \"quick quick\" \"today connections\"; }\n\n.oj3 .oj3-theme-option[data-style=\"aurora\"] .oj3-theme-preview {\n  --preview-ground: radial-gradient(ellipse at 17% 15%, #795cf4, transparent 47%), radial-gradient(ellipse at 92% 84%, #7852a7, transparent 53%), radial-gradient(ellipse at 92% 12%, #258989, #171c3e 65%);\n  --preview-ink: #f7f3ff;\n  --preview-muted: #d4cef0;\n  --preview-card: #171838df;\n  --preview-inset: #30305a;\n  --preview-line: #aaa7e471;\n  --preview-accent: #e9a7ff;\n  --preview-on-accent: #201832;\n  --preview-radius: 6px;\n}\n\n.oj3 .oj3-theme-option[data-style=\"aurora\"] .oj3-theme-preview-head { background: linear-gradient(144deg, #212448c9, #282148df); }\n.oj3 .oj3-theme-option[data-style=\"aurora\"] .oj3-theme-preview-motif { display: block; }\n.oj3 .oj3-theme-option[data-style=\"aurora\"] .oj3-theme-preview-motif::before {\n  position: absolute;\n  inset-inline-end: 12%;\n  inset-block-start: 10%;\n  inline-size: 30px;\n  aspect-ratio: 1;\n  border: 3px solid #aaa7d049;\n  border-block-start-color: #d8cbfe;\n  border-radius: 50%;\n  transform: rotate(29deg);\n  content: \"\";\n}\n\n.oj3 .oj3-theme-option[data-style=\"swiss\"] .oj3-theme-preview {\n  --preview-ground: linear-gradient(90deg, #fa372a 0 4px, #f7f7f3 4px);\n  --preview-ink: #111;\n  --preview-muted: #555550;\n  --preview-card: #fffffc;\n  --preview-inset: #edece7;\n  --preview-line: #b9b8b2;\n  --preview-accent: #bd261c;\n  --preview-radius: 0px;\n  padding-inline-start: 10px;\n}\n\n.oj3 .oj3-theme-option[data-style=\"swiss\"] .oj3-theme-preview-head { border-block-end: 1px solid #171717; padding-inline-start: 0; }\n.oj3 .oj3-theme-option[data-style=\"swiss\"] .oj3-theme-preview-motif { display: flex; justify-content: end; align-items: center; }\n.oj3 .oj3-theme-option[data-style=\"swiss\"] .oj3-theme-preview-motif::before { inline-size: 22px; block-size: 22px; border-radius: 50%; background: #ff2b21; content: \"\"; }\n.oj3 .oj3-theme-option[data-style=\"swiss\"] .oj3-theme-preview-identity { letter-spacing: -.09em; }\n.oj3 .oj3-theme-option:is([data-style=\"swiss\"], [data-style=\"cyberpunk\"], [data-style=\"neumorphic\"], [data-style=\"isometric\"]) .oj3-theme-preview-overview {\n  grid-template-columns: minmax(0, 1fr) minmax(0, 1.33fr);\n  grid-template-areas: \"quick today\" \"connections connections\";\n}\n\n.oj3 .oj3-theme-option[data-style=\"cyberpunk\"] .oj3-theme-preview {\n  --preview-ground: repeating-linear-gradient(0deg, #070909 0 3px, #d5ff3820 3px 4px), #070909;\n  --preview-ink: #edf7e2;\n  --preview-muted: #b0caaa;\n  --preview-card: #121c14;\n  --preview-inset: #263628;\n  --preview-line: #526c40;\n  --preview-accent: #d5ff38;\n  --preview-on-accent: #13210b;\n  --preview-radius: 0px;\n  font-family: ui-monospace, \"PingFang SC\", \"Microsoft YaHei UI\", monospace;\n}\n\n.oj3 .oj3-theme-option[data-style=\"cyberpunk\"] .oj3-theme-preview-head {\n  border: 1px solid #a0c738;\n  background: linear-gradient(130deg, #121c14 80%, #6f3181 80% 83%, #172719 83%);\n  clip-path: polygon(0 0, calc(100% - 8px) 0, 100% 8px, 100% 100%, 8px 100%, 0 calc(100% - 8px));\n  padding-inline-start: 8px;\n}\n\n.oj3 .oj3-theme-option[data-style=\"cyberpunk\"] .oj3-theme-preview-identity { color: var(--preview-accent); text-shadow: 1px 0 #ff37a9; }\n.oj3 .oj3-theme-option[data-style=\"cyberpunk\"] .oj3-theme-preview-links { display: grid; grid-template-columns: repeat(2, minmax(0, 1fr)); }\n.oj3 .oj3-theme-option[data-style=\"cyberpunk\"] .oj3-theme-preview-links > span { padding-inline: 0; text-align: center; }\n\n.oj3 .oj3-theme-option[data-style=\"neumorphic\"] .oj3-theme-preview {\n  --preview-ground: #e7edf5;\n  --preview-ink: #273142;\n  --preview-muted: #506075;\n  --preview-card: #e9edf4;\n  --preview-inset: #dce3ef;\n  --preview-line: #b0c0d070;\n  --preview-accent: #4267d3;\n  --preview-radius: 8px;\n}\n\n.oj3 .oj3-theme-option[data-style=\"neumorphic\"] :is(.oj3-theme-preview-card, .oj3-theme-preview-nav) { box-shadow: -1px -1px 2px #fff, 1px 1px 2px #6f859d5c; }\n.oj3 .oj3-theme-option[data-style=\"neumorphic\"] .oj3-theme-preview-head { align-items: center; padding-inline-start: 27px; }\n.oj3 .oj3-theme-option[data-style=\"neumorphic\"] .oj3-theme-preview-head::before {\n  position: absolute;\n  inset-inline-start: 4px;\n  inline-size: 17px;\n  block-size: 17px;\n  border-radius: 50%;\n  background: radial-gradient(circle, #5576ff 0 2px, transparent 3px), #f1f6fc;\n  box-shadow: -2px -2px 4px white, 2px 2px 4px #7c91ac7a;\n  content: \"\";\n}\n\n.oj3 .oj3-theme-option[data-style=\"soft-gradient\"] .oj3-theme-preview {\n  --preview-ground: linear-gradient(125deg, #f7d6e2, #eee6f9 52%, #cce5f7);\n  --preview-ink: #403c59;\n  --preview-muted: #635b78;\n  --preview-card: #fefaffd8;\n  --preview-inset: #f0e7f9;\n  --preview-line: #ad94c25c;\n  --preview-accent: #6d58a7;\n  --preview-radius: 9px;\n}\n\n.oj3 .oj3-theme-option[data-style=\"soft-gradient\"] .oj3-theme-preview-identity { font-family: \"Songti SC\", Georgia, serif; }\n.oj3 .oj3-theme-option[data-style=\"soft-gradient\"] .oj3-theme-preview-motif { display: block; }\n.oj3 .oj3-theme-option[data-style=\"soft-gradient\"] .oj3-theme-preview-motif::before {\n  position: absolute;\n  inset-inline-end: 13%;\n  inset-block-start: 5%;\n  inline-size: 32px;\n  aspect-ratio: 1;\n  border-radius: 50%;\n  background: repeating-conic-gradient(from 10deg, #b08aca 0 3deg, transparent 3deg 20deg);\n  mask-image: radial-gradient(circle, transparent 11%, #000 24% 65%, transparent 74%);\n  content: \"\";\n}\n\n.oj3 .oj3-theme-option[data-style=\"ink\"] .oj3-theme-preview {\n  --preview-ground: repeating-linear-gradient(0deg, #f3f0e7 0 3px, #eeeae0 3px 4px);\n  --preview-ink: #27322d;\n  --preview-muted: #535f56;\n  --preview-card: #f7f4eb;\n  --preview-inset: #e6e9df;\n  --preview-line: #c2bdad;\n  --preview-accent: #963f31;\n  --preview-radius: 1px;\n  font-family: \"Songti SC\", Georgia, serif;\n}\n\n.oj3 .oj3-theme-option[data-style=\"ink\"] .oj3-theme-preview-head { border-block-end: 1px solid #a19e91; }\n.oj3 .oj3-theme-option[data-style=\"ink\"] .oj3-theme-preview-motif { display: block; inline-size: 72%; inset-inline-end: 0; }\n.oj3 .oj3-theme-option[data-style=\"ink\"] .oj3-theme-preview-motif::before {\n  position: absolute;\n  inset: 0;\n  background: linear-gradient(145deg, transparent 28%, #9ea89a 65%, #657e70 100%);\n  clip-path: polygon(0 100%, 0 91%, 29% 58%, 43% 67%, 52% 45%, 65% 54%, 82% 21%, 100% 70%, 100% 100%);\n  content: \"\";\n}\n\n.oj3 .oj3-theme-option[data-style=\"ink\"] .oj3-theme-preview-motif::after {\n  position: absolute;\n  inset-inline-end: 19%;\n  inset-block-start: 10%;\n  inline-size: 19px;\n  aspect-ratio: 1;\n  border-radius: 50%;\n  background: radial-gradient(circle, #889c8d80 0 40%, transparent 69%);\n  content: \"\";\n}\n\n.oj3 .oj3-theme-option[data-style=\"isometric\"] .oj3-theme-preview {\n  --preview-ground: linear-gradient(#64d8c72b 1px, transparent 1px) 0 0 / 13px 13px, linear-gradient(90deg, #64d8c72b 1px, transparent 1px) 0 0 / 13px 13px, radial-gradient(ellipse at 77% 13%, #2b5764, #142631 65%);\n  --preview-ink: #e6f6ff;\n  --preview-muted: #b6d6e3;\n  --preview-card: #162c3edb;\n  --preview-inset: #203b50;\n  --preview-line: #4d7484;\n  --preview-accent: #64d8c7;\n  --preview-on-accent: #132b37;\n  --preview-radius: 5px;\n}\n\n.oj3 .oj3-theme-option[data-style=\"isometric\"] .oj3-theme-preview-head { border-block-end: 1px solid #3a5968; }\n.oj3 .oj3-theme-option[data-style=\"isometric\"] .oj3-theme-preview-motif { display: block; }\n.oj3 .oj3-theme-option[data-style=\"isometric\"] .oj3-theme-preview-motif::before {\n  position: absolute;\n  inset-block-end: -1px;\n  inset-inline-end: 10%;\n  inline-size: 48px;\n  aspect-ratio: 1;\n  border: 1px solid #6adccc;\n  background: repeating-linear-gradient(90deg, transparent 0 6px, #65d8c74e 6px 7px),repeating-linear-gradient(0deg, transparent 0 6px, #65d8c74e 6px 7px),#163745;\n  transform: rotateX(60deg) rotateZ(45deg);\n  content: \"\";\n}\n\n.oj3 .oj3-theme-option[data-style=\"isometric\"] .oj3-theme-preview-motif > span {\n  position: absolute;\n  inset-block-end: 5px;\n  inset-inline-end: 33%;\n  inline-size: 16px;\n  block-size: 29px;\n  background: linear-gradient(90deg, #438f8b 50%, #64c7bf 50%);\n  clip-path: polygon(50% 0, 100% 15%, 100% 84%, 50% 100%, 0 84%, 0 15%);\n}\n\n.oj3 .oj3-theme-option[data-style=\"isometric\"] .oj3-theme-preview-motif > span::before { position: absolute; inset: 0 0 auto; block-size: 10px; background: #a5f0e2; clip-path: polygon(50% 0, 100% 47%, 50% 100%, 0 47%); content: \"\"; }\n.oj3 .oj3-theme-option[data-style=\"isometric\"] .oj3-theme-preview-motif > span:nth-child(2) { inset-inline-end: 55%; block-size: 19px; inline-size: 12px; }\n.oj3 .oj3-theme-option[data-style=\"isometric\"] .oj3-theme-preview-motif > span:nth-child(3) { inset-inline-end: 14%; block-size: 25px; background: linear-gradient(90deg, #476fae 50%, #7aa7f8 50%); }\n.oj3 .oj3-theme-option[data-style=\"isometric\"] .oj3-theme-preview-motif > span:nth-child(3)::before { background: #b2cafa; }\n\n@media (forced-colors: active) {\n  .oj3 .oj3-theme-option:has(input:checked) { border: 2px solid Highlight; }\n  .oj3 .oj3-theme-option:has(input:checked) .oj3-theme-selection { color: Highlight; }\n}\n\n.oj3[data-appearance=\"aurora\"] {\n  --oj-aurora-page: #0e1026;\n  --oj-aurora-magenta: #e45cff;\n  --oj-aurora-mint: #54e8d1;\n  --oj-aurora-ink: #f6f4ff;\n  --oj-aurora-surface: rgba(17, 20, 50, .78);\n  --oj-aurora-control: #181b3e;\n  --oj-aurora-control-line: #8283aa;\n  --oj-muted: #bcbbd7;\n  --oj-brand: #ee9bff;\n  --oj-border: #f6f4ff3d;\n  --oj-bg: #1b1d42;\n  --dsw-alias-state-success-primary: #8af5df;\n  --dsw-alias-state-warning-primary: #ffdfa6;\n  --dsw-alias-state-error-primary: #ffc0dc;\n  min-block-size: min(700px, calc(100vh - 96px));\n  color: var(--oj-aurora-ink);\n  color-scheme: dark;\n  padding: clamp(11px, 2.4vw, 28px);\n  border: 1px solid var(--oj-border);\n  border-radius: 25px;\n  background-color: var(--oj-aurora-page);\n  background-image:\n    radial-gradient(ellipse 28rem 20rem at 97% -7%, #54e8d1a1, transparent 77%),\n    radial-gradient(ellipse 39rem 30rem at 12% 7%, #5658ffc4, transparent 79%),\n    radial-gradient(ellipse 30rem 38rem at 100% 31%, #e45cff91, transparent 76%),\n    radial-gradient(ellipse 36rem 28rem at 48% 92%, #54e8d1ab, transparent 76%);\n}\n\n.oj3[data-appearance=\"aurora\"] .oj3-head {\n  position: relative;\n  isolation: isolate;\n  align-items: flex-start;\n  min-block-size: 146px;\n  padding: 19px clamp(14px, 2.6vw, 27px);\n  border: 1px solid #f6f4ff46;\n  border-radius: 24px;\n  background:\n    radial-gradient(ellipse 78% 180% at -12% -38%, #54e8d16e, transparent 83%),\n    radial-gradient(ellipse 80% 135% at 100% 130%, #5658ff6b, transparent 77%),\n    linear-gradient(107deg, #0e1026e3, #19173cbd 50%, #24214bcb);\n  box-shadow: inset 0 1px 0 #f6f4ff2c, 0 12px 39px #5658ff46;\n}\n\n.oj3[data-appearance=\"aurora\"] .oj3-head::after {\n  position: absolute;\n  z-index: -1;\n  inset-inline-end: 22px;\n  inset-block-end: 13px;\n  width: 60px;\n  height: 60px;\n  border: 9px solid #f6f4ff20;\n  border-block-start-color: #f6f4ffad;\n  border-radius: 50%;\n  box-shadow: 0 0 32px #54e8d134;\n  transform: rotate(27deg);\n  content: \"\";\n  pointer-events: none;\n}\n\n.oj3[data-appearance=\"aurora\"] .oj3-identity { align-self: end; }\n\n.oj3[data-appearance=\"aurora\"] .oj3-head h2 {\n  font: 750 clamp(28px, 6.7cqi, 52px)/1.08 Inter, -apple-system, BlinkMacSystemFont, \"PingFang SC\", \"Microsoft YaHei\", system-ui, sans-serif;\n  letter-spacing: -.035em;\n}\n\n.oj3[data-appearance=\"aurora\"] :is(.oj3-card, .oj3-nav) {\n  border: 1px solid var(--oj-border);\n  border-radius: 24px;\n  background: var(--oj-aurora-surface);\n  box-shadow: inset 0 1px 0 #f6f4ff18, 0 13px 36px #0c0e2844;\n}\n\n.oj3[data-appearance=\"aurora\"] .oj3-card { padding: clamp(14px, 2.1vw, 23px); }\n.oj3[data-appearance=\"aurora\"] .oj3-card > h3 { font-size: 19px; font-weight: 650; }\n\n.oj3[data-appearance=\"aurora\"] .oj3-nav {\n  gap: 5px;\n  padding: 6px;\n  border-radius: 21px;\n}\n\n.oj3[data-appearance=\"aurora\"] :is(.oj3-tab, .oj3-subtab, .oj3-btn) { border-radius: 999px; }\n\n.oj3[data-appearance=\"aurora\"] :is(.oj3-btn, .oj3-subtab, .oj3-field, .oj3-setting-help-button, .oj3-setting-help-text, .oj3-gallery-preview) {\n  border-color: var(--oj-aurora-control-line);\n  background: var(--oj-aurora-control);\n}\n\n.oj3[data-appearance=\"aurora\"] .oj3-appearance .oj3-theme-select { color: var(--oj-aurora-ink); }\n.oj3[data-appearance=\"aurora\"] :is(input, textarea)::placeholder { color: var(--oj-muted); }\n.oj3[data-appearance=\"aurora\"] a { color: var(--oj-brand); }\n\n.oj3[data-appearance=\"aurora\"] :is(.oj3-tab, .oj3-subtab, .oj3-btn):hover:not(:disabled) {\n  background: #2f2852;\n  border-color: var(--oj-brand);\n}\n\n.oj3[data-appearance=\"aurora\"] :is(.oj3-tab[aria-selected=true], .oj3-subtab[aria-selected=true], .oj3-primary) {\n  color: var(--oj-aurora-page);\n  border-color: var(--oj-aurora-ink);\n  background: var(--oj-aurora-ink);\n  font-weight: 700;\n}\n\n.oj3[data-appearance=\"aurora\"] :is(.oj3-tab[aria-selected=true], .oj3-subtab[aria-selected=true], .oj3-primary):hover:not(:disabled) {\n  color: var(--oj-aurora-page);\n  background: var(--oj-aurora-magenta);\n  border-color: var(--oj-aurora-magenta);\n}\n\n.oj3[data-appearance=\"aurora\"] :is(.oj3-reply-like[aria-pressed=true], .oj3-activity-filters .oj3-btn[aria-pressed=true]) {\n  color: var(--oj-brand);\n  background: #2c224a;\n  border-color: var(--oj-brand);\n}\n\n.oj3[data-appearance=\"aurora\"] :is(.oj3-note, .oj3-badge, .oj3-stat, .oj3-gallery-image, .oj3-recent-source, .oj3-task-result) {\n  background: #232549;\n}\n\n.oj3[data-appearance=\"aurora\"] .oj3-stat,\n.oj3[data-appearance=\"aurora\"] .oj3-task-result { border: 1px solid var(--oj-border); }\n\n.oj3[data-appearance=\"aurora\"] .oj3-stat .oj3-value { color: var(--oj-aurora-mint); }\n\n.oj3[data-appearance=\"aurora\"] .oj3-activity-state[data-tone=success] {\n  color: var(--dsw-alias-state-success-primary);\n  background: #1c4040;\n}\n\n.oj3[data-appearance=\"aurora\"] .oj3-activity-state[data-tone=warning] {\n  color: var(--dsw-alias-state-warning-primary);\n  background: #433848;\n}\n\n.oj3[data-appearance=\"aurora\"] .oj3-error {\n  color: var(--dsw-alias-state-error-primary);\n  background: #482644;\n}\n\n.oj3[data-appearance=\"aurora\"] .oj3-progress { background: #353361; }\n.oj3[data-appearance=\"aurora\"] .oj3-progress > span {\n  background: linear-gradient(100deg, var(--oj-aurora-magenta), #9b98ff 51%, var(--oj-aurora-mint));\n}\n\n.oj3[data-appearance=\"aurora\"] :is(button, input, textarea, select, summary, a):focus-visible {\n  outline: 2px solid var(--oj-brand);\n  outline-offset: 3px;\n}\n\n@supports (backdrop-filter: blur(12px)) {\n  .oj3[data-appearance=\"aurora\"] :is(.oj3-head, .oj3-nav) { backdrop-filter: blur(12px); }\n}\n\n@container companion-panel (max-width: 440px) {\n  .oj3[data-appearance=\"aurora\"] :is(.oj3-head, .oj3-card) { border-radius: 18px; }\n  .oj3[data-appearance=\"aurora\"] .oj3-head { padding: 13px; gap: 9px; min-block-size: 104px; }\n  .oj3[data-appearance=\"aurora\"] .oj3-head::after { inset-inline-end: 11px; width: 46px; height: 46px; opacity: .65; }\n}\n\n@media (prefers-reduced-transparency: reduce) {\n  .oj3[data-appearance=\"aurora\"] :is(.oj3-head, .oj3-card, .oj3-nav) {\n    background: var(--oj-bg);\n    backdrop-filter: none;\n  }\n}\n\n@media (forced-colors: active) {\n  .oj3[data-appearance=\"aurora\"],\n  .oj3[data-appearance=\"aurora\"] :is(.oj3-head, .oj3-card, .oj3-nav) {\n    color: CanvasText;\n    background: Canvas;\n    border-color: CanvasText;\n    box-shadow: none;\n    backdrop-filter: none;\n  }\n  .oj3[data-appearance=\"aurora\"] .oj3-head::after { display: none; }\n  .oj3[data-appearance=\"aurora\"] :is(.oj3-tab[aria-selected=true], .oj3-subtab[aria-selected=true], .oj3-activity-filters .oj3-btn[aria-pressed=true], .oj3-reply-like[aria-pressed=true], .oj3-primary) {\n    color: HighlightText;\n    background: Highlight;\n    outline: 1px solid Highlight;\n  }\n  .oj3[data-appearance=\"aurora\"] :is(button, input, textarea, select, summary, a):focus-visible { outline-color: Highlight; }\n}\n\n.oj3[data-appearance=\"cyberpunk\"] {\n  --oj-cyber-page: #070909;\n  --oj-cyber-pink: #ff2fac;\n  --oj-cyber-input: #0b140c;\n  --oj-cyber-ink: #e9f3da;\n  --oj-cyber-control-line: #697e5e;\n  --oj-cyber-tint: #172118;\n  --oj-cyber-frame: #365038;\n  --oj-cyber-cut: 17px;\n  --oj-muted: #9bb39f;\n  --oj-brand: #d5ff38;\n  --oj-border: var(--oj-cyber-frame);\n  --oj-bg: #0f1510;\n  --dsw-alias-state-success-primary: #c6f68f;\n  --dsw-alias-state-warning-primary: #ffdf87;\n  --dsw-alias-state-error-primary: #ffb2dc;\n  min-block-size: min(700px, calc(100vh - 96px));\n  color: var(--oj-cyber-ink);\n  color-scheme: dark;\n  font-family: Consolas, \"SFMono-Regular\", \"Liberation Mono\", \"PingFang SC\", \"Microsoft YaHei UI\", \"Noto Sans CJK SC\", monospace;\n  padding: clamp(10px, 2.4vw, 25px);\n  border: 1px solid var(--oj-border);\n  border-radius: 0;\n  background-color: var(--oj-cyber-page);\n  background-image:\n    repeating-linear-gradient(transparent 0 3px, #f2ffe709 3px 4px),\n    linear-gradient(#d5ff3812 1px, transparent 1px),\n    linear-gradient(90deg, #d5ff3812 1px, transparent 1px);\n  background-size: auto, 24px 24px, 24px 24px;\n}\n\n.oj3[data-appearance=\"cyberpunk\"] :is(.oj3-head, .oj3-card, .oj3-nav) {\n  --oj-cyber-shape: polygon(0 0, calc(100% - var(--oj-cyber-cut)) 0, 100% var(--oj-cyber-cut), 100% 100%, var(--oj-cyber-cut) 100%, 0 calc(100% - var(--oj-cyber-cut)));\n  position: relative;\n  isolation: isolate;\n  border: 0;\n  border-radius: 0;\n  background: transparent;\n}\n\n/* Clip only the painted frame so keyboard outlines and field help stay visible. */\n.oj3[data-appearance=\"cyberpunk\"] :is(.oj3-head, .oj3-card, .oj3-nav)::before,\n.oj3[data-appearance=\"cyberpunk\"] :is(.oj3-head, .oj3-card, .oj3-nav)::after {\n  position: absolute;\n  z-index: -1;\n  clip-path: var(--oj-cyber-shape);\n  content: \"\";\n  pointer-events: none;\n}\n\n.oj3[data-appearance=\"cyberpunk\"] :is(.oj3-head, .oj3-card, .oj3-nav)::before {\n  inset: 0;\n  background: var(--oj-border);\n}\n\n.oj3[data-appearance=\"cyberpunk\"] :is(.oj3-head, .oj3-card, .oj3-nav)::after {\n  inset: 1px;\n  background: var(--oj-bg);\n}\n\n.oj3[data-appearance=\"cyberpunk\"] .oj3-head {\n  --oj-cyber-cut: 23px;\n  min-block-size: 104px;\n  padding: 14px clamp(14px, 3vw, 29px);\n}\n\n.oj3[data-appearance=\"cyberpunk\"] .oj3-head::before { background: var(--oj-brand); }\n\n.oj3[data-appearance=\"cyberpunk\"] .oj3-head h2 {\n  color: var(--oj-brand);\n  font: 900 clamp(29px, 4vw, 47px)/1.03 Impact, \"Arial Black\", \"PingFang SC\", \"Microsoft YaHei UI\", monospace;\n  letter-spacing: -.035em;\n  text-shadow: 3px 0 var(--oj-cyber-pink);\n}\n\n.oj3[data-appearance=\"cyberpunk\"] .oj3-nav {\n  --oj-cyber-cut: 11px;\n  gap: 3px;\n  padding: 5px 10px;\n}\n\n.oj3[data-appearance=\"cyberpunk\"] .oj3-card { padding: clamp(14px, 2vw, 21px); }\n.oj3[data-appearance=\"cyberpunk\"] .oj3-card > h3 { color: var(--oj-brand); font-size: 18px; }\n.oj3[data-appearance=\"cyberpunk\"] .oj3-card:is(:focus-within, :has(.oj3-setting-help-button[aria-expanded=true])) { z-index: 1; }\n.oj3[data-appearance=\"cyberpunk\"] .oj3-card:focus-within::before { background: var(--oj-cyber-control-line); }\n\n.oj3[data-appearance=\"cyberpunk\"] :is(.oj3-tab, .oj3-subtab, .oj3-field, .oj3-btn, .oj3-note, .oj3-badge, .oj3-stat, .oj3-setting-fold, .oj3-setting-help-text, .oj3-gallery-item, .oj3-task-result) {\n  border-radius: 0;\n}\n\n.oj3[data-appearance=\"cyberpunk\"] :is(.oj3-btn, .oj3-subtab, .oj3-field, .oj3-setting-help-button, .oj3-setting-help-text, .oj3-gallery-preview) {\n  border-color: var(--oj-cyber-control-line);\n  background: var(--oj-cyber-input);\n}\n\n.oj3[data-appearance=\"cyberpunk\"] .oj3-appearance .oj3-theme-select { color: var(--oj-cyber-ink); }\n.oj3[data-appearance=\"cyberpunk\"] :is(input, textarea)::placeholder { color: var(--oj-muted); }\n.oj3[data-appearance=\"cyberpunk\"] a { color: var(--oj-brand); }\n\n.oj3[data-appearance=\"cyberpunk\"] :is(.oj3-tab, .oj3-subtab, .oj3-btn):hover:not(:disabled) {\n  background: #242e1d;\n  border-color: var(--oj-brand);\n}\n\n.oj3[data-appearance=\"cyberpunk\"] :is(.oj3-tab[aria-selected=true], .oj3-subtab[aria-selected=true], .oj3-primary) {\n  color: var(--oj-cyber-page);\n  border-color: var(--oj-brand);\n  background: var(--oj-brand);\n  font-weight: 750;\n}\n\n.oj3[data-appearance=\"cyberpunk\"] :is(.oj3-tab[aria-selected=true], .oj3-subtab[aria-selected=true], .oj3-primary):hover:not(:disabled) {\n  color: var(--oj-cyber-page);\n  border-color: var(--oj-cyber-pink);\n  background: var(--oj-cyber-pink);\n}\n\n.oj3[data-appearance=\"cyberpunk\"] :is(.oj3-reply-like[aria-pressed=true], .oj3-activity-filters .oj3-btn[aria-pressed=true]) {\n  color: var(--oj-brand);\n  border-color: var(--oj-brand);\n  background: #28351a;\n  box-shadow: inset 0 -2px 0 var(--oj-cyber-pink);\n}\n\n.oj3[data-appearance=\"cyberpunk\"] :is(.oj3-badge, .oj3-note, .oj3-stat, .oj3-gallery-image, .oj3-recent-source, .oj3-task-result) {\n  background: var(--oj-cyber-tint);\n}\n\n.oj3[data-appearance=\"cyberpunk\"] .oj3-stat { border: 1px solid var(--oj-border); }\n.oj3[data-appearance=\"cyberpunk\"] .oj3-stat .oj3-value { color: var(--oj-brand); }\n\n.oj3[data-appearance=\"cyberpunk\"] .oj3-activity-state[data-tone=success] {\n  color: var(--dsw-alias-state-success-primary);\n  background: #1f3522;\n}\n\n.oj3[data-appearance=\"cyberpunk\"] .oj3-activity-state[data-tone=warning] {\n  color: var(--dsw-alias-state-warning-primary);\n  background: #422e12;\n}\n\n.oj3[data-appearance=\"cyberpunk\"] .oj3-error {\n  color: var(--dsw-alias-state-error-primary);\n  background: #431f36;\n}\n\n.oj3[data-appearance=\"cyberpunk\"] .oj3-progress {\n  border-radius: 0;\n  background: repeating-linear-gradient(90deg, #365038 0 8px, #0f1510 8px 11px);\n}\n\n.oj3[data-appearance=\"cyberpunk\"] .oj3-progress > span {\n  background: repeating-linear-gradient(90deg, var(--oj-brand) 0 8px, #0f1510 8px 11px);\n}\n\n.oj3[data-appearance=\"cyberpunk\"] :is(button, input, textarea, select, summary, a):focus-visible {\n  outline: 2px solid var(--oj-cyber-pink);\n  outline-offset: 3px;\n}\n\n@container companion-panel (max-width: 440px) {\n  .oj3[data-appearance=\"cyberpunk\"] .oj3-head { --oj-cyber-cut: 16px; padding: 12px 13px 22px; gap: 8px; }\n  .oj3[data-appearance=\"cyberpunk\"] .oj3-card { --oj-cyber-cut: 13px; }\n}\n\n@media (forced-colors: active) {\n  .oj3[data-appearance=\"cyberpunk\"],\n  .oj3[data-appearance=\"cyberpunk\"] :is(.oj3-head, .oj3-card, .oj3-nav) {\n    color: CanvasText;\n    background: Canvas;\n    border: 1px solid CanvasText;\n  }\n  .oj3[data-appearance=\"cyberpunk\"] :is(.oj3-head, .oj3-card, .oj3-nav)::before,\n  .oj3[data-appearance=\"cyberpunk\"] :is(.oj3-head, .oj3-card, .oj3-nav)::after { display: none; }\n  .oj3[data-appearance=\"cyberpunk\"] .oj3-head h2 { text-shadow: none; }\n  .oj3[data-appearance=\"cyberpunk\"] :is(.oj3-tab[aria-selected=true], .oj3-subtab[aria-selected=true], .oj3-activity-filters .oj3-btn[aria-pressed=true], .oj3-reply-like[aria-pressed=true], .oj3-primary) {\n    color: HighlightText;\n    background: Highlight;\n    outline: 1px solid Highlight;\n    box-shadow: none;\n  }\n  .oj3[data-appearance=\"cyberpunk\"] :is(button, input, textarea, select, summary, a):focus-visible { outline-color: Highlight; }\n}\n\n.oj3[data-appearance=\"glass\"] {\n  --oj-ink: #242143;\n  --oj-muted: #4b4362;\n  --oj-brand: #4a3496;\n  --oj-border: #62518145;\n  --oj-bg: #f7f3ff;\n  --oj-glass-rim: #ffffffb8;\n  --oj-glass-raised: 0 12px 34px #53437922, inset 0 1px 0 #ffffff80;\n  color: var(--oj-ink);\n  color-scheme: light;\n  padding: clamp(14px, 3.8cqi, 32px);\n  border: 1px solid var(--oj-glass-rim);\n  border-radius: 26px;\n  background:\n    radial-gradient(ellipse 53% 360px at 8% 26px, #ff9b8b, transparent 100%),\n    radial-gradient(ellipse 65% 500px at 98% 10%, #ae90ff, transparent 88%),\n    radial-gradient(ellipse 66% 515px at 52% 470px, #78e5d4, transparent 95%),\n    radial-gradient(ellipse 53% 580px at 96% 840px, #dbc9fa, transparent 90%),\n    #e5e1ff;\n}\n\n.oj3[data-appearance=\"glass\"] .oj3-head {\n  align-items: flex-start;\n  min-height: 160px;\n  padding: clamp(20px, 4.5cqi, 36px);\n  border-radius: 24px;\n}\n\n.oj3[data-appearance=\"glass\"] .oj3-identity {\n  align-self: end;\n  padding-block-end: 6px;\n}\n\n.oj3[data-appearance=\"glass\"] .oj3-head h2 {\n  font-family: Georgia, \"Songti SC\", \"Noto Serif CJK SC\", SimSun, serif;\n  font-size: clamp(30px, 6.4cqi, 52px);\n  font-weight: 500;\n  letter-spacing: -.045em;\n  line-height: 1.09;\n}\n\n.oj3[data-appearance=\"glass\"] :is(.oj3-head, .oj3-nav, .oj3-card) {\n  background-color: var(--oj-bg);\n  border: 1px solid var(--oj-glass-rim);\n  box-shadow: var(--oj-glass-raised);\n}\n\n.oj3[data-appearance=\"glass\"] .oj3-nav {\n  padding: 6px;\n  border-radius: 24px;\n}\n\n.oj3[data-appearance=\"glass\"] .oj3-card {\n  padding: clamp(16px, 3cqi, 24px);\n  border-radius: 22px;\n}\n\n.oj3[data-appearance=\"glass\"] .oj3-card > h3 {\n  font-size: 18px;\n  font-weight: 630;\n}\n\n.oj3[data-appearance=\"glass\"] .oj3-card:has(.oj3-setting-help-button[aria-expanded=true]) {\n  position: relative;\n  z-index: 1;\n}\n\n.oj3[data-appearance=\"glass\"] :is(.oj3-btn, .oj3-tab, .oj3-subtab, .oj3-theme-select) {\n  border-radius: 999px;\n}\n\n.oj3[data-appearance=\"glass\"] :is(.oj3-btn, .oj3-subtab, .oj3-setting-help-button, .oj3-field) {\n  background-color: #ffffff70;\n  border-color: var(--oj-border);\n}\n\n.oj3[data-appearance=\"glass\"] :is(.oj3-tab, .oj3-subtab, .oj3-btn):hover:not(:disabled) {\n  background-color: #ffffffe0;\n}\n\n.oj3[data-appearance=\"glass\"] :is(.oj3-tab[aria-selected=true], .oj3-subtab[aria-selected=true], .oj3-primary, .oj3-reply-like[aria-pressed=true], .oj3-activity-filters .oj3-btn[aria-pressed=true]) {\n  color: var(--oj-brand);\n  background-color: #fbf8ff;\n  border-color: #7360a47a;\n  box-shadow: 0 3px 12px #53437926, inset 0 0 0 1px #7360a449;\n  font-weight: 700;\n}\n\n.oj3[data-appearance=\"glass\"] :is(.oj3-note, .oj3-stat, .oj3-gallery-image, .oj3-recent-source, .oj3-badge) {\n  background-color: #ffffff4a;\n}\n\n.oj3[data-appearance=\"glass\"] .oj3-stat {\n  border: 1px solid #ffffff85;\n  border-radius: 14px;\n}\n\n.oj3[data-appearance=\"glass\"] :is(.oj3-setting-help-text, .oj3-gallery-preview) {\n  background-color: var(--oj-bg);\n}\n\n.oj3[data-appearance=\"glass\"] :is(.oj3-success, .oj3-activity-state[data-tone=success], .oj3-learning-card .oj3-learning-status[data-status=active]) {\n  color: #1a614b;\n}\n\n.oj3[data-appearance=\"glass\"] .oj3-activity-state[data-tone=success] { background: #e1f4ec; }\n.oj3[data-appearance=\"glass\"] .oj3-activity-state[data-tone=warning] { color: #70470c; background: #fff0d9; }\n.oj3[data-appearance=\"glass\"] .oj3-error { color: #8e2443; background: #ffedf1; }\n\n@supports (backdrop-filter: blur(1px)) or (-webkit-backdrop-filter: blur(1px)) {\n  .oj3[data-appearance=\"glass\"] :is(.oj3-head, .oj3-nav, .oj3-card) {\n    background-color: #ffffff6b;\n    -webkit-backdrop-filter: blur(14px);\n    backdrop-filter: blur(14px);\n  }\n  .oj3[data-appearance=\"glass\"] .oj3-head { background-color: #ffffff4d; }\n}\n\n@container companion-panel (max-width: 460px) {\n  .oj3[data-appearance=\"glass\"] .oj3-head {\n    min-height: 0;\n    padding: 18px;\n  }\n  .oj3[data-appearance=\"glass\"] .oj3-identity { flex-basis: 100%; padding-block-end: 0; }\n}\n\n@media (prefers-reduced-transparency: reduce) {\n  .oj3[data-appearance=\"glass\"] :is(.oj3-head, .oj3-nav, .oj3-card) {\n    background-color: var(--oj-bg);\n    -webkit-backdrop-filter: none;\n    backdrop-filter: none;\n  }\n}\n\n@media (forced-colors: active) {\n  .oj3[data-appearance=\"glass\"], .oj3[data-appearance=\"glass\"] :is(.oj3-head, .oj3-nav, .oj3-card) {\n    color: CanvasText;\n    background: Canvas;\n    border-color: CanvasText;\n    box-shadow: none;\n    -webkit-backdrop-filter: none;\n    backdrop-filter: none;\n  }\n  .oj3[data-appearance=\"glass\"] :is(.oj3-tab[aria-selected=true], .oj3-subtab[aria-selected=true], .oj3-primary, .oj3-activity-filters .oj3-btn[aria-pressed=true], .oj3-reply-like[aria-pressed=true]) {\n    color: HighlightText;\n    background: Highlight;\n    outline: 1px solid Highlight;\n    box-shadow: none;\n  }\n}\n\n.oj3[data-appearance=\"ink\"] {\n  --oj-bg: #f5f3eb;\n  --oj-border: #c6c1b4;\n  --oj-muted: #535f56;\n  --oj-brand: #923d30;\n  --oj-ink-paper: #ece8de;\n  --oj-ink-text: #27322d;\n  --oj-ink-line: #77877d;\n  --oj-ink-shade: #e5e7de;\n  --oj-ink-control: #f0efe6;\n  --oj-ink-solid: #34453d;\n  --oj-ink-on-solid: #fffdf5;\n  --oj-ink-serif: 'Songti SC', 'Noto Serif CJK SC', 'Noto Serif SC', STSong, SimSun, Georgia, serif;\n  color-scheme: light;\n  color: var(--oj-ink-text);\n  padding: clamp(16px, 4%, 38px);\n  border: 1px solid var(--oj-border);\n  border-radius: 2px;\n  background-color: var(--oj-ink-paper);\n  background-image:\n    linear-gradient(115deg, rgb(255 255 255 / 37%), transparent 57%),\n    repeating-linear-gradient(0deg, rgb(37 48 41 / 2.7%) 0 1px, transparent 1px 6px);\n}\n\n.oj3[data-appearance=\"ink\"] .oj3-head {\n  isolation: isolate;\n  position: relative;\n  align-items: flex-end;\n  min-height: 112px;\n  padding: 16px 2px 19px;\n  margin-bottom: 10px;\n  border-bottom: 1px solid var(--oj-border);\n}\n\n.oj3[data-appearance=\"ink\"] .oj3-head::before,\n.oj3[data-appearance=\"ink\"] .oj3-head::after {\n  content: '';\n  position: absolute;\n  z-index: -1;\n  pointer-events: none;\n}\n\n.oj3[data-appearance=\"ink\"] .oj3-head::before {\n  inset: -8px 0 6px auto;\n  width: min(67%, 350px);\n  background:\n    radial-gradient(circle at 73% 37%, rgb(153 171 156 / 41%) 0 28px, rgb(153 171 156 / 26%) 31px, transparent 35px),\n    radial-gradient(ellipse 38% 26% at 94% 83%, rgb(102 127 113 / 32%), transparent 97%),\n    radial-gradient(ellipse at 81% 90%, rgb(106 132 113 / 19%), transparent 65%);\n}\n\n.oj3[data-appearance=\"ink\"] .oj3-head::after {\n  inset: auto 0 0 auto;\n  width: min(65%, 350px);\n  height: 72px;\n  background: linear-gradient(180deg, rgb(48 68 58 / 34%), rgb(104 124 110 / 15%) 60%, transparent);\n  clip-path: polygon(0 87%, 8% 73%, 22% 58%, 33% 36%, 43% 48%, 52% 33%, 63% 43%, 73% 14%, 81% 9%, 90% 29%, 100% 35%, 100% 100%, 0 100%);\n  filter: blur(3px);\n}\n\n.oj3[data-appearance=\"ink\"] :is(h2, h3, h4) {\n  font-family: var(--oj-ink-serif);\n  font-weight: 700;\n}\n\n.oj3[data-appearance=\"ink\"] .oj3-head h2 {\n  font-size: clamp(29px, 4.8cqi, 47px);\n  letter-spacing: .065em;\n  line-height: 1.2;\n  margin: 0;\n}\n\n.oj3[data-appearance=\"ink\"] .oj3-nav {\n  padding: 0 0 12px;\n  gap: 6px;\n  border: 0;\n  border-bottom: 1px solid var(--oj-border);\n  border-radius: 0;\n  background: transparent;\n}\n\n.oj3[data-appearance=\"ink\"] .oj3-tab {\n  border: 1px solid transparent;\n  border-block-end-width: 2px;\n  border-radius: 0;\n  color: var(--oj-ink-text);\n  font-weight: 650;\n}\n\n.oj3[data-appearance=\"ink\"] .oj3-subnav { gap: 9px; }\n\n.oj3[data-appearance=\"ink\"] .oj3-subtab {\n  color: var(--oj-muted);\n  background: transparent;\n  border: 1px solid var(--oj-border);\n  border-radius: 3px;\n}\n\n.oj3[data-appearance=\"ink\"] :is(.oj3-tab, .oj3-subtab, .oj3-btn):hover:not(:disabled) { background: var(--oj-ink-shade); }\n\n.oj3[data-appearance=\"ink\"] .oj3-tab[aria-selected=\"true\"] {\n  color: var(--oj-brand);\n  border-block-end-color: var(--oj-brand);\n  background: rgb(255 253 245 / 48%);\n  font-weight: 700;\n}\n\n.oj3[data-appearance=\"ink\"] :is(.oj3-subtab[aria-selected=\"true\"], .oj3-btn[aria-pressed=\"true\"]) {\n  color: var(--oj-brand);\n  border-color: var(--oj-brand);\n  background: var(--oj-bg);\n  font-weight: 700;\n}\n\n.oj3[data-appearance=\"ink\"] :is(.oj3-card, .oj3-learning-card, .oj3-gallery-item) {\n  background: var(--oj-bg);\n  border-color: var(--oj-border);\n  border-radius: 3px;\n}\n\n.oj3[data-appearance=\"ink\"] .oj3-card {\n  padding: clamp(16px, 2.8cqi, 24px) clamp(14px, 3.4cqi, 28px);\n  margin-bottom: 17px;\n}\n\n.oj3[data-appearance=\"ink\"] .oj3-card > h3 {\n  color: var(--oj-ink-solid);\n  font-size: 21px;\n  letter-spacing: .035em;\n  margin-bottom: 15px;\n}\n\n.oj3[data-appearance=\"ink\"] :is(.oj3-reply-text, .oj3-manuscript) {\n  font-family: var(--oj-ink-serif);\n  line-height: 1.85;\n}\n\n.oj3[data-appearance=\"ink\"] .oj3-activity-day .oj3-task-card {\n  padding: 12px 2px;\n  margin: 0;\n  border-top: 1px solid var(--oj-border);\n  background: none;\n  border-radius: 0;\n}\n\n.oj3[data-appearance=\"ink\"] :is(.oj3-field, .oj3-btn, .oj3-setting-fold, .oj3-setting-help-text, .oj3-gallery-preview) {\n  color: var(--oj-ink-text);\n  background: var(--oj-ink-control);\n  border-color: var(--oj-ink-line);\n  border-radius: 4px;\n}\n\n.oj3[data-appearance=\"ink\"] .oj3-field::placeholder { color: var(--oj-muted); opacity: 1; }\n\n.oj3[data-appearance=\"ink\"] .oj3-primary,\n.oj3[data-appearance=\"ink\"] .oj3-primary:hover:not(:disabled) {\n  color: var(--oj-ink-on-solid);\n  background: var(--oj-ink-solid);\n  border-color: var(--oj-ink-solid);\n}\n\n.oj3[data-appearance=\"ink\"] :is(.oj3-note, .oj3-stat, .oj3-task-result, .oj3-recent-source) {\n  background: var(--oj-ink-shade);\n  border-radius: 3px;\n}\n\n.oj3[data-appearance=\"ink\"] :is(.oj3-stat, .oj3-reply-text) { border-inline-start: 2px solid var(--oj-ink-line); }\n.oj3[data-appearance=\"ink\"] .oj3-badge { background: #e3e8dc; border-radius: 4px; }\n.oj3[data-appearance=\"ink\"] :is(.oj3-success, .oj3-learning-card .oj3-learning-status[data-status=\"active\"]) { color: #365b48; }\n.oj3[data-appearance=\"ink\"] .oj3-activity-state[data-tone=\"success\"] { color: #365b48; background: #e1eade; }\n.oj3[data-appearance=\"ink\"] .oj3-activity-state[data-tone=\"warning\"] { color: #684d22; background: #eee6d3; }\n.oj3[data-appearance=\"ink\"] .oj3-error { color: #8e392e; background: #f1e3da; border-color: currentColor; }\n.oj3[data-appearance=\"ink\"] .oj3-dot-ready { background: #365b48; }\n.oj3[data-appearance=\"ink\"] .oj3-dot-attention { background: #816534; }\n.oj3[data-appearance=\"ink\"] .oj3-progress { background: #d9dfd4; }\n.oj3[data-appearance=\"ink\"] .oj3-progress > span { background: var(--oj-ink-solid); }\n\n.oj3[data-appearance=\"ink\"] :is(button, input, textarea, select, summary, a):focus-visible {\n  outline: 2px solid var(--oj-brand);\n  outline-offset: 3px;\n}\n\n@container companion-panel (max-width: 440px) {\n  .oj3[data-appearance=\"ink\"] .oj3-head { min-height: 0; padding-block: 10px 14px; }\n  .oj3[data-appearance=\"ink\"] .oj3-head::after { height: 46px; }\n  .oj3[data-appearance=\"ink\"] .oj3-card { padding-block: 16px; }\n  .oj3[data-appearance=\"ink\"] .oj3-subtab { padding-inline: 8px; }\n}\n\n@media (forced-colors: active) {\n  .oj3[data-appearance=\"ink\"],\n  .oj3[data-appearance=\"ink\"] :is(.oj3-card, .oj3-tab, .oj3-subtab, .oj3-btn, .oj3-field, .oj3-stat, .oj3-note) {\n    color: CanvasText;\n    background: Canvas;\n    border-color: CanvasText;\n    box-shadow: none;\n  }\n\n  .oj3[data-appearance=\"ink\"] .oj3-head::before,\n  .oj3[data-appearance=\"ink\"] .oj3-head::after { display: none; }\n\n  .oj3[data-appearance=\"ink\"] :is(.oj3-tab[aria-selected=\"true\"], .oj3-subtab[aria-selected=\"true\"], .oj3-btn[aria-pressed=\"true\"], .oj3-primary) {\n    color: HighlightText;\n    background: Highlight;\n    border-color: Highlight;\n  }\n\n  .oj3[data-appearance=\"ink\"] :is(button, input, textarea, select, summary, a):focus-visible { outline-color: Highlight; }\n}\n\n.oj3[data-appearance=\"isometric\"] {\n  --oj-iso-plane: #101d2b;\n  --oj-iso-grid: rgba(100, 216, 199, .13);\n  --oj-iso-ink: #e3f3fc;\n  --oj-iso-inset: #203b50;\n  --oj-iso-blue: #7aa7f8;\n  --oj-iso-rim: #4c6f82;\n  --oj-iso-on-brand: #101d2b;\n  --oj-iso-success: #9be6d7;\n  --oj-iso-success-bg: #214544;\n  --oj-iso-warning: #f1d59a;\n  --oj-iso-warning-bg: #46392d;\n  --oj-iso-error: #ffb3ca;\n  --oj-iso-error-bg: #483043;\n  --oj-border: #3a5968;\n  --oj-muted: #abcad6;\n  --oj-brand: #64d8c7;\n  --oj-bg: #172d40;\n  padding: clamp(12px, 2.5vw, 25px);\n  border: 1px solid var(--oj-border);\n  border-radius: 14px;\n  color-scheme: dark;\n  color: var(--oj-iso-ink);\n  background-color: var(--oj-iso-plane);\n  background-image:\n    linear-gradient(90deg, var(--oj-iso-grid) 1px, transparent 1px),\n    linear-gradient(var(--oj-iso-grid) 1px, transparent 1px),\n    radial-gradient(ellipse at 76% 8%, #254c5b 0, transparent 57%);\n  background-size: 32px 32px, 32px 32px, auto;\n}\n.oj3[data-appearance=\"isometric\"] .oj3-head {\n  --oj-iso-scene-wide: clamp(138px, 44cqi, 340px);\n  position: relative;\n  isolation: isolate;\n  display: grid;\n  grid-template-columns: minmax(0, 1fr) var(--oj-iso-scene-wide);\n  grid-template-rows: 1fr auto;\n  align-items: end;\n  gap: 9px 6px;\n  min-block-size: clamp(164px, 28cqi, 213px);\n  margin: 0 0 12px;\n  padding: 13px 13px 16px;\n  border-block-end: 1px solid var(--oj-border);\n}\n.oj3[data-appearance=\"isometric\"] :is(.oj3-identity, .oj3-head > :first-child) {\n  z-index: 1;\n  grid-column: 1;\n  grid-row: 1;\n  min-inline-size: 0;\n}\n.oj3[data-appearance=\"isometric\"] .oj3-head h2 {\n  font-size: clamp(31px, 7.5cqi, 64px);\n  font-weight: 850;\n  line-height: .98;\n  letter-spacing: -.065em;\n  text-wrap: balance;\n}\n.oj3[data-appearance=\"isometric\"] .oj3-head-actions {\n  z-index: 1;\n  grid-column: 1;\n  grid-row: 2;\n  justify-content: flex-start;\n  align-items: end;\n}\n.oj3[data-appearance=\"isometric\"] .oj3-iso-scene {\n  position: absolute;\n  z-index: 0;\n  inset-inline-end: 0;\n  inset-block: 0 3px;\n  inline-size: var(--oj-iso-scene-wide);\n  border-radius: 12px;\n  background: radial-gradient(ellipse at 53% 58%, #305d69 0%, rgba(48, 93, 105, .48) 32%, transparent 70%);\n  pointer-events: none;\n}\n.oj3[data-appearance=\"isometric\"] .oj3-iso-scene::before {\n  content: \"\";\n  position: absolute;\n  inset-inline-start: 15%;\n  inset-block-end: -3%;\n  inline-size: 69%;\n  aspect-ratio: 1;\n  border: 1px solid #6adccc;\n  background-color: #20374c;\n  background-image:\n    linear-gradient(90deg, rgba(100, 216, 199, .34) 1px, transparent 1px),\n    linear-gradient(rgba(100, 216, 199, .34) 1px, transparent 1px);\n  background-size: 19px 19px;\n  transform: perspective(550px) rotateX(62deg) rotateZ(45deg);\n  transform-origin: center;\n  box-shadow: 0 0 32px rgba(100, 216, 199, .27);\n}\n.oj3[data-appearance=\"isometric\"] .oj3-iso-tower {\n  --oj-iso-height: 98px;\n  --oj-iso-width: 59px;\n  --oj-iso-ridge: 16px;\n  --oj-iso-side: #345b6d;\n  --oj-iso-front: #61cabe;\n  --oj-iso-top: #92e4d8;\n  position: absolute;\n  inline-size: var(--oj-iso-width);\n  block-size: var(--oj-iso-height);\n  background-image: linear-gradient(90deg, var(--oj-iso-side) 50%, var(--oj-iso-front) 50%);\n  clip-path: polygon(50% 0, 100% var(--oj-iso-ridge), 100% calc(100% - var(--oj-iso-ridge)), 50% 100%, 0 calc(100% - var(--oj-iso-ridge)), 0 var(--oj-iso-ridge));\n}\n.oj3[data-appearance=\"isometric\"] .oj3-iso-tower::before {\n  content: \"\";\n  position: absolute;\n  inset: 0 0 auto;\n  block-size: calc(var(--oj-iso-ridge) * 2);\n  background: var(--oj-iso-top);\n  clip-path: polygon(50% 0, 100% 50%, 50% 100%, 0 50%);\n}\n.oj3[data-appearance=\"isometric\"] .oj3-iso-tower--mint { inset-inline-start: 42%; inset-block-end: 30%; }\n.oj3[data-appearance=\"isometric\"] .oj3-iso-tower--short {\n  --oj-iso-height: 57px;\n  --oj-iso-width: 43px;\n  --oj-iso-ridge: 11px;\n  --oj-iso-side: #254d64;\n  --oj-iso-front: #4aa99f;\n  --oj-iso-top: #7ed8c9;\n  inset-inline-start: 26%;\n  inset-block-end: 19%;\n}\n.oj3[data-appearance=\"isometric\"] .oj3-iso-tower--blue {\n  --oj-iso-height: 73px;\n  --oj-iso-width: 48px;\n  --oj-iso-ridge: 13px;\n  --oj-iso-side: #3a5c91;\n  --oj-iso-front: #7aa7f8;\n  --oj-iso-top: #a3c5ff;\n  inset-inline-start: 64%;\n  inset-block-end: 24%;\n}\n.oj3[data-appearance=\"isometric\"] .oj3-iso-scene::after {\n  content: \"\";\n  position: absolute;\n  inset-inline-start: 63%;\n  inset-block-start: 15%;\n  inline-size: 8px;\n  aspect-ratio: 1;\n  border-radius: 50%;\n  background: var(--oj-brand);\n  box-shadow: 0 0 0 9px rgba(100, 216, 199, .15), 0 0 18px var(--oj-brand);\n}\n.oj3[data-appearance=\"isometric\"] .oj3-nav {\n  margin-block-end: 17px;\n  padding: 5px;\n  border: 1px solid var(--oj-border);\n  border-radius: 9px;\n  background: var(--oj-bg);\n}\n.oj3[data-appearance=\"isometric\"] :is(.oj3-tab, .oj3-subtab) { border-radius: 6px; }\n.oj3[data-appearance=\"isometric\"] .oj3-tab { white-space: normal; }\n.oj3[data-appearance=\"isometric\"] :is(.oj3-tab:not([aria-selected=true]), .oj3-subtab:not([aria-selected=true])):hover:not(:disabled) { background: var(--oj-iso-inset); }\n.oj3[data-appearance=\"isometric\"] .oj3-card {\n  margin-block-end: 17px;\n  border: 1px solid var(--oj-border);\n  border-radius: 12px;\n  background: var(--oj-bg);\n  box-shadow: 0 12px 28px rgba(2, 16, 27, .37);\n}\n.oj3[data-appearance=\"isometric\"] .oj3-card > h3 {\n  padding: 0 0 9px;\n  border-block-end: 1px solid var(--oj-border);\n  color: var(--oj-iso-ink);\n  font-size: 18px;\n  font-weight: 780;\n}\n.oj3[data-appearance=\"isometric\"] :is(.oj3-field, .oj3-btn, .oj3-subtab, .oj3-setting-fold, .oj3-task-result, .oj3-learning-card, .oj3-gallery-item, .oj3-gallery-preview, .oj3-setting-help-text) {\n  border-color: var(--oj-border);\n  border-radius: 8px;\n  color: inherit;\n  background: var(--oj-iso-inset);\n}\n.oj3[data-appearance=\"isometric\"] .oj3-btn:hover:not(:disabled) { border-color: var(--oj-iso-blue); }\n.oj3[data-appearance=\"isometric\"] :is(.oj3-subtab[aria-selected=true], .oj3-btn[aria-pressed=true]) {\n  color: var(--oj-brand);\n  border-color: var(--oj-brand);\n  background: var(--oj-iso-plane);\n}\n.oj3[data-appearance=\"isometric\"] :is(.oj3-primary, .oj3-primary:hover:not(:disabled), .oj3-tab[aria-selected=true]) {\n  border-color: var(--oj-brand);\n  color: var(--oj-iso-on-brand);\n  background: var(--oj-brand);\n}\n.oj3[data-appearance=\"isometric\"] :is(.oj3-stat, .oj3-note, .oj3-badge, .oj3-recent-source) { background: var(--oj-iso-inset); }\n.oj3[data-appearance=\"isometric\"] .oj3-stat { border-block-start: 2px solid var(--oj-brand); }\n.oj3[data-appearance=\"isometric\"] .oj3-stat:nth-child(2n) { border-color: var(--oj-iso-blue); }\n.oj3[data-appearance=\"isometric\"] .oj3-badge { border: 1px solid var(--oj-border); }\n.oj3[data-appearance=\"isometric\"] :is(.oj3-success, .oj3-activity-state[data-tone=success], .oj3-learning-card .oj3-learning-status[data-status=active]) { color: var(--oj-iso-success); }\n.oj3[data-appearance=\"isometric\"] .oj3-activity-state[data-tone=success] { background: var(--oj-iso-success-bg); }\n.oj3[data-appearance=\"isometric\"] .oj3-activity-state[data-tone=warning] { color: var(--oj-iso-warning); background: var(--oj-iso-warning-bg); }\n.oj3[data-appearance=\"isometric\"] .oj3-error { color: var(--oj-iso-error); background: var(--oj-iso-error-bg); }\n.oj3[data-appearance=\"isometric\"] :is(button, input, textarea, select, summary, a):focus-visible { outline: 2px solid var(--oj-brand); outline-offset: 3px; }\n@container companion-panel (max-width: 520px) {\n  .oj3[data-appearance=\"isometric\"] .oj3-head {\n    --oj-iso-scene-wide: min(49cqi, 164px);\n    grid-template-columns: minmax(0, 1fr) var(--oj-iso-scene-wide);\n    min-block-size: 153px;\n    padding-inline: 8px;\n  }\n  .oj3[data-appearance=\"isometric\"] :is(.oj3-identity, .oj3-head > :first-child) { padding-block-end: 6px; }\n  .oj3[data-appearance=\"isometric\"] .oj3-head-actions { grid-column: 1 / -1; }\n  .oj3[data-appearance=\"isometric\"] .oj3-iso-scene { inset-block-end: 44px; }\n  .oj3[data-appearance=\"isometric\"] .oj3-iso-scene::before { inset-block-end: -1%; }\n  .oj3[data-appearance=\"isometric\"] .oj3-iso-tower { transform: scale(.68); transform-origin: bottom left; }\n}\n@media (forced-colors: active) {\n  .oj3[data-appearance=\"isometric\"] { border-color: CanvasText; background: Canvas; }\n  .oj3[data-appearance=\"isometric\"] .oj3-iso-scene { display: none; }\n  .oj3[data-appearance=\"isometric\"] .oj3-card { box-shadow: none; border-color: CanvasText; }\n  .oj3[data-appearance=\"isometric\"] :is(.oj3-primary, .oj3-tab[aria-selected=true], .oj3-subtab[aria-selected=true], .oj3-btn[aria-pressed=true]) {\n    outline: 1px solid Highlight;\n    outline-offset: -1px;\n  }\n  .oj3[data-appearance=\"isometric\"] :is(button, input, textarea, select, summary, a):focus-visible { outline: 2px solid Highlight; outline-offset: 3px; }\n}\n\n.oj3 {\n  --oj-section-gap: 14px;\n  --oj-workspace-rail: 142px;\n  --oj-workspace-gap: 20px;\n}\n\n.oj3[data-appearance=\"glass\"] { --oj-section-gap: 17px; --oj-workspace-rail: 132px; }\n.oj3[data-appearance=\"aurora\"] { --oj-section-gap: 20px; --oj-workspace-rail: 124px; --oj-workspace-gap: 24px; }\n.oj3[data-appearance=\"swiss\"] { --oj-section-gap: 16px; --oj-workspace-rail: 120px; --oj-workspace-gap: 25px; }\n.oj3[data-appearance=\"cyberpunk\"] { --oj-section-gap: 9px; --oj-workspace-rail: 132px; --oj-workspace-gap: 13px; }\n.oj3[data-appearance=\"neumorphic\"] { --oj-section-gap: 18px; --oj-workspace-rail: 136px; }\n.oj3[data-appearance=\"soft-gradient\"] { --oj-section-gap: 19px; --oj-workspace-gap: 24px; }\n.oj3[data-appearance=\"ink\"] { --oj-section-gap: clamp(14px, 2.65cqi, 22px); --oj-workspace-rail: 126px; --oj-workspace-gap: 24px; }\n.oj3[data-appearance=\"isometric\"] { --oj-section-gap: 13px; --oj-workspace-rail: 130px; --oj-workspace-gap: 16px; }\n\n.oj3 .oj3-overview-grid {\n  display: grid;\n  grid-template-columns: minmax(0, 1fr);\n  grid-template-areas: \"quick\" \"today\";\n  gap: var(--oj-section-gap);\n  min-inline-size: 0;\n}\n\n.oj3 .oj3-overview-grid:has(.oj3-overview-connections) { grid-template-areas: \"quick\" \"today\" \"connections\"; }\n.oj3 .oj3-overview-grid > * { min-inline-size: 0; }\n.oj3 .oj3-overview-grid .oj3-card { block-size: 100%; margin: 0; }\n.oj3 .oj3-overview-quick { grid-area: quick; }\n.oj3 .oj3-overview-today { grid-area: today; container: companion-metrics / inline-size; }\n.oj3 .oj3-overview-connections { grid-area: connections; }\n.oj3 .oj3-overview-today .oj3-statgrid { grid-template-columns: repeat(3, minmax(0, 1fr)); }\n.oj3 .oj3-overview-today .oj3-statgrid > .oj3-stat:last-child { grid-column: auto; }\n\n.oj3[data-appearance=\"cyberpunk\"] .oj3-overview-quick .oj3-quick-links {\n  display: grid;\n  grid-template-columns: repeat(2, minmax(0, 1fr));\n}\n\n.oj3[data-appearance=\"soft-gradient\"] .oj3-overview-grid { max-inline-size: 43rem; margin-inline: auto; }\n\n@container companion-metrics (max-width: 420px) {\n  .oj3 .oj3-overview-today .oj3-statgrid { grid-template-columns: repeat(2, minmax(0, 1fr)); }\n  .oj3 .oj3-overview-today .oj3-statgrid > .oj3-stat:first-child { grid-column: 1 / -1; }\n}\n\n@container companion-metrics (max-width: 290px) {\n  .oj3 .oj3-overview-today .oj3-statgrid { grid-template-columns: minmax(0, 1fr); }\n}\n\n@container companion-panel (min-width: 525px) {\n  .oj3:is([data-appearance=\"swiss\"], [data-appearance=\"cyberpunk\"], [data-appearance=\"isometric\"]) .oj3-overview-grid {\n    grid-template-columns: minmax(0, var(--oj-overview-quick, 1fr)) minmax(0, var(--oj-overview-today, 1.35fr));\n    grid-template-areas: \"quick today\";\n  }\n  .oj3:is([data-appearance=\"swiss\"], [data-appearance=\"cyberpunk\"], [data-appearance=\"isometric\"]) .oj3-overview-grid:has(.oj3-overview-connections) {\n    grid-template-areas: \"quick today\" \"connections connections\";\n  }\n  .oj3[data-appearance=\"swiss\"] .oj3-overview-grid { --oj-overview-today: 1.6fr; }\n  .oj3[data-appearance=\"cyberpunk\"] .oj3-overview-grid { --oj-overview-today: 1.18fr; }\n  .oj3[data-appearance=\"isometric\"] .oj3-overview-grid { --oj-overview-today: 1.4fr; }\n}\n\n@container companion-panel (min-width: 660px) {\n  .oj3:is([data-appearance=\"glass\"], [data-appearance=\"aurora\"]) .oj3-overview-grid:has(.oj3-overview-connections) {\n    grid-template-columns: minmax(0, 1.45fr) minmax(0, 1fr);\n    grid-template-areas: \"quick quick\" \"today connections\";\n  }\n  .oj3[data-appearance=\"neumorphic\"] .oj3-overview-grid:has(.oj3-overview-connections) {\n    grid-template-columns: minmax(0, 1fr) minmax(0, 1.25fr);\n    grid-template-areas: \"quick today\" \"connections connections\";\n  }\n  .oj3[data-appearance=\"neumorphic\"] .oj3-overview-grid:has(.oj3-overview-connections) .oj3-overview-quick .oj3-quick-links {\n    display: grid;\n    grid-template-columns: repeat(2, minmax(0, 1fr));\n  }\n}\n\n@container companion-panel (min-width: 761px) {\n  .oj3 .oj3-layout[data-has-subnav=\"true\"] {\n    grid-template-columns: var(--oj-workspace-rail) minmax(0, 1fr);\n    gap: var(--oj-workspace-gap);\n  }\n}\n\n.oj3 .oj3-loading {\n  --oj-loader-size: 128px;\n  --oj-visual-size: 76px;\n  position: relative;\n  isolation: isolate;\n  display: grid;\n  grid-template-columns: var(--oj-loader-size) minmax(0, 1fr);\n  align-items: center;\n  gap: clamp(12px, 5cqi, 32px);\n  min-block-size: 138px;\n  margin-block: 8px 16px;\n  padding: 15px clamp(12px, 5cqi, 32px);\n  border: 1px solid var(--oj-border);\n  border-radius: 12px;\n  background: var(--oj-bg);\n}\n.oj3 .oj3-loading[data-mode=\"refresh\"] {\n  --oj-loader-size: 82px;\n  --oj-visual-size: 48px;\n  min-block-size: 0;\n  padding-block: 7px;\n  gap: 12px;\n}\n.oj3 .oj3-loading-label { position: relative; z-index: 1; margin: 0; font-weight: 650; line-height: 1.45; }\n.oj3 .oj3-loading-visual { position: relative; min-inline-size: 0; block-size: var(--oj-visual-size); }\n\n.oj3 .oj3-loading[data-loader=\"classic\"] {\n  grid-template-columns: minmax(0, 1fr);\n  gap: 12px;\n  min-block-size: 0;\n  padding-block: 18px;\n}\n.oj3 .oj3-loading[data-loader=\"classic\"] .oj3-loading-label { grid-row: 1; }\n.oj3 .oj3-loading[data-loader=\"classic\"] .oj3-loading-visual { block-size: 5px; }\n.oj3 .oj3-load-track {\n  display: block;\n  block-size: 100%;\n  overflow: hidden;\n  border-radius: 100px;\n  background: color-mix(in srgb, var(--oj-brand) 16%, var(--oj-bg));\n}\n.oj3 .oj3-load-sweep {\n  display: block;\n  inline-size: 28%;\n  block-size: 100%;\n  border-radius: inherit;\n  background: var(--oj-brand);\n  animation: oj3-classic-sweep 1.65s ease-in-out infinite alternate;\n}\n@keyframes oj3-classic-sweep { to { transform: translateX(256%); } }\n\n.oj3 .oj3-loading[data-loader=\"glass\"] {\n  border-color: var(--oj-glass-rim);\n  border-radius: 22px;\n  background: linear-gradient(118deg, #fff9, #ffffff29), linear-gradient(140deg, #f596a92e, #7d90f34a 58%, #5dd4c34d);\n  box-shadow: var(--oj-glass-raised);\n  backdrop-filter: blur(12px);\n}\n.oj3 .oj3-load-pane {\n  position: absolute;\n  inset: 0 15% 24% 0;\n  inset-inline-start: calc(7% + 12% * var(--oj-piece));\n  inset-block-start: calc(12% * var(--oj-piece));\n  inset-block-end: calc(25% - 10% * var(--oj-piece));\n  inset-inline-end: calc(27% - 11% * var(--oj-piece));\n  border: 1px solid #fffffff0;\n  border-radius: 11px;\n  overflow: hidden;\n  background: linear-gradient(133deg, #ffffffb9, #e7e3ff41 45%, #91c8e672);\n  box-shadow: 0 8px 22px #433a7c23, inset 0 0 10px #ffffff85;\n  transform: rotate(calc((var(--oj-piece) - 1) * 7deg));\n  animation: oj3-glass-float 2.8s ease-in-out infinite alternate;\n  animation-delay: calc(var(--oj-piece) * -600ms);\n}\n.oj3 .oj3-load-pane:last-child::after {\n  position: absolute;\n  inset: 0;\n  content: \"\";\n  background: linear-gradient(114deg, transparent 27%, #fff9 46%, #fff8 54%, transparent 70%);\n  transform: translateX(-85%);\n  animation: oj3-glass-reflection 3.8s ease-in-out infinite;\n}\n@keyframes oj3-glass-float { to { transform: translateY(-8%) rotate(calc((var(--oj-piece) - 1) * 3deg)); } }\n@keyframes oj3-glass-reflection { 58%, 100% { transform: translateX(85%); } }\n\n.oj3 .oj3-loading[data-loader=\"aurora\"] {\n  grid-template-columns: minmax(0, 1fr);\n  justify-items: start;\n  align-content: end;\n  min-block-size: 146px;\n  overflow: hidden;\n  border-color: #a99af76e;\n  color: #f5f1ff;\n  background: #12132d;\n}\n.oj3 .oj3-loading[data-loader=\"aurora\"][data-mode=\"refresh\"] { min-block-size: 64px; }\n.oj3 .oj3-loading[data-loader=\"aurora\"] .oj3-loading-visual { position: absolute; inset: 0; block-size: auto; overflow: hidden; }\n.oj3 .oj3-loading[data-loader=\"aurora\"] .oj3-loading-label { align-self: end; text-shadow: 0 2px 10px #11112a; }\n.oj3 .oj3-load-curtain {\n  --oj-light: #6ac9e7ac;\n  position: absolute;\n  inset-inline-start: calc(14% + 20% * var(--oj-piece));\n  inset-block-start: -16%;\n  inline-size: 37%;\n  block-size: 115%;\n  transform: skewX(-22deg) rotate(-19deg);\n  transform-origin: top center;\n  border-radius: 70% 24% 72% 28%;\n  background: repeating-linear-gradient(99deg, transparent 0% 4%, #fff3 7%, transparent 9% 13%), linear-gradient(178deg, transparent 11%, var(--oj-light) 38%, #31244a00 80%);\n  filter: blur(9px);\n  animation: oj3-aurora-curtain 4.7s ease-in-out infinite alternate;\n  animation-delay: calc(-1250ms * var(--oj-piece));\n}\n.oj3 .oj3-load-curtain:nth-child(2) { --oj-light: #9976fbd9; }\n.oj3 .oj3-load-curtain:nth-child(3) { --oj-light: #68efd1b5; }\n@keyframes oj3-aurora-curtain {\n  from { transform: translateX(-9%) skewX(-22deg) rotate(-21deg); opacity: .57; }\n  to { transform: translateX(13%) skewX(12deg) rotate(-29deg); opacity: .98; }\n}\n\n.oj3 .oj3-loading[data-loader=\"swiss\"] {\n  border: 0;\n  border-block: 1px solid var(--oj-swiss-ink);\n  border-radius: 0;\n  background: var(--oj-swiss-paper);\n}\n.oj3 .oj3-loading[data-loader=\"swiss\"] .oj3-loading-label {\n  align-self: end;\n  padding-block-end: 6px;\n  border-block-end: 1px solid var(--oj-swiss-ink);\n  font-size: clamp(15px, 4cqi, 21px);\n  font-weight: 800;\n}\n.oj3 .oj3-load-type-grid {\n  display: grid;\n  grid-template-columns: repeat(4, minmax(0, 1fr));\n  grid-template-rows: repeat(2, minmax(0, 1fr));\n  gap: 1px;\n  block-size: 100%;\n  border: 1px solid var(--oj-swiss-ink);\n  background: var(--oj-swiss-ink);\n}\n.oj3 .oj3-load-tile {\n  background: var(--oj-swiss-paper);\n  animation: oj3-swiss-register 2.4s steps(1, end) infinite;\n  animation-delay: calc((var(--oj-piece) - 8) * 300ms);\n}\n.oj3 .oj3-load-tile:first-child { background: var(--oj-swiss-red); }\n@keyframes oj3-swiss-register { from { background: var(--oj-swiss-red); } 12.5%, to { background: var(--oj-swiss-paper); } }\n\n.oj3 .oj3-loading[data-loader=\"cyberpunk\"] {\n  grid-template-columns: minmax(0, 1fr) clamp(84px, 37%, 230px);\n  border: 0;\n  border-radius: 0;\n  background: repeating-linear-gradient(0deg, transparent 0 3px, #b6f79f12 3px 4px), #132019;\n  box-shadow: inset 4px 0 var(--oj-brand), inset -1px 0 var(--oj-cyber-frame), inset 0 1px var(--oj-cyber-frame), inset 0 -1px var(--oj-cyber-frame);\n  clip-path: polygon(0 0, calc(100% - 20px) 0, 100% 20px, 100% 100%, 0 100%);\n}\n.oj3 .oj3-loading[data-loader=\"cyberpunk\"] .oj3-loading-label {\n  grid-column: 1;\n  grid-row: 1;\n  color: var(--oj-brand);\n  letter-spacing: .07em;\n  text-shadow: 1px 1px var(--oj-cyber-pink);\n}\n.oj3 .oj3-loading[data-loader=\"cyberpunk\"] .oj3-loading-visual { grid-column: 2; }\n.oj3 .oj3-load-terminal {\n  position: relative;\n  display: grid;\n  grid-template-columns: repeat(12, minmax(0, 1fr));\n  align-items: end;\n  gap: 3px;\n  block-size: 100%;\n  padding: 7px 5px;\n  overflow: hidden;\n  border-block: 1px solid #b6ef5466;\n  background: repeating-linear-gradient(0deg, transparent 0 12px, #b6ef5430 12px 13px);\n}\n.oj3 .oj3-load-signal {\n  --oj-signal-height: 47%;\n  block-size: var(--oj-signal-height);\n  background: repeating-linear-gradient(0deg, #c4ed4c 0 5px, #dfff351f 5px 7px);\n  transform-origin: bottom;\n  animation: oj3-terminal-signal 1.65s steps(6, end) infinite alternate;\n  animation-delay: calc(-155ms * var(--oj-piece));\n}\n.oj3 .oj3-load-signal:nth-child(3n) { --oj-signal-height: 74%; }\n.oj3 .oj3-load-signal:nth-child(4n) { --oj-signal-height: 90%; background: repeating-linear-gradient(0deg,#ef5aab 0 5px,#f54e8c24 5px 7px); }\n.oj3 .oj3-load-scan {\n  position: absolute;\n  inset: 0;\n  transform: translateX(-80%) skewX(-18deg);\n  background: linear-gradient(90deg, transparent 45%, #d8ff3d45 76%, #e9ff88 78%, transparent 79%);\n  animation: oj3-terminal-scan 2.65s ease-in-out infinite;\n}\n@keyframes oj3-terminal-signal { from { transform: scaleY(.34); } to { transform: scaleY(1); } }\n@keyframes oj3-terminal-scan { 65%, 100% { transform: translateX(44%) skewX(-18deg); } }\n\n.oj3 .oj3-loading[data-loader=\"neumorphic\"] {\n  border-color: var(--oj-neu-highlight);\n  border-radius: 22px;\n  background: var(--oj-neu-well);\n  box-shadow: var(--oj-neu-lift);\n}\n.oj3 .oj3-loading[data-loader=\"neumorphic\"] .oj3-loading-visual { display: grid; place-items: center; }\n.oj3 .oj3-load-dial {\n  display: grid;\n  place-items: center;\n  block-size: 100%;\n  aspect-ratio: 1;\n  border-radius: 50%;\n  border: 1px solid var(--oj-neu-highlight);\n  background: var(--oj-neu-well);\n  box-shadow: var(--oj-neu-recess);\n}\n.oj3 .oj3-load-needle {\n  display: grid;\n  place-items: center;\n  block-size: 79%;\n  aspect-ratio: 1;\n  border-radius: 50%;\n  background: conic-gradient(from 43deg, #526ee5, #a4b5ed 19%, var(--oj-neu-well) 44%, var(--oj-neu-well));\n  animation: oj3-neumorphic-dial 2s linear infinite;\n}\n.oj3 .oj3-load-needle::after {\n  inline-size: 77%;\n  block-size: 77%;\n  border-radius: 50%;\n  content: \"\";\n  background: radial-gradient(circle, #8295d3 0 8%, transparent 9%), var(--oj-neu-well);\n  box-shadow: var(--oj-neu-lift);\n}\n@keyframes oj3-neumorphic-dial { to { transform: rotate(1turn); } }\n\n.oj3 .oj3-loading[data-loader=\"soft-gradient\"] {\n  border-color: #fff9;\n  border-radius: 24px;\n  background: linear-gradient(127deg, #fcf3f6, #f0e8fc 53%, #e8f2fd);\n  box-shadow: var(--oj-soft-shadow);\n}\n.oj3 .oj3-load-orb {\n  --oj-orb-fill: #eba9cb;\n  position: absolute;\n  inset-inline-start: calc(6% + 28% * var(--oj-piece));\n  inset-block-start: 15%;\n  inline-size: 37%;\n  block-size: 61%;\n  border-radius: 46% 54% 47% 53%;\n  background: radial-gradient(ellipse at 30% 25%, #fff8, transparent 53%), var(--oj-orb-fill);\n  filter: blur(2px);\n  opacity: .92;\n  transform: scale(.89);\n  animation: oj3-soft-breath 3s ease-in-out infinite alternate;\n  animation-delay: calc(var(--oj-piece) * -650ms);\n}\n.oj3 .oj3-load-orb:nth-child(2) { --oj-orb-fill: #af9cde; inset-block-start: 34%; }\n.oj3 .oj3-load-orb:nth-child(3) { --oj-orb-fill: #94c6e9; inset-block-start: 5%; }\n@keyframes oj3-soft-breath { to { transform: translateY(-7%) scale(1.14); border-radius: 59% 41% 59% 41%; } }\n\n.oj3 .oj3-loading[data-loader=\"ink\"] {\n  --oj-loader-size: 145px;\n  grid-template-columns: minmax(0, 1fr) var(--oj-loader-size);\n  border-radius: 1px;\n  background: repeating-linear-gradient(0deg, #f5f2e9 0 4px, #f2eee5 4px 5px);\n}\n.oj3 .oj3-loading[data-loader=\"ink\"][data-mode=\"refresh\"] { --oj-loader-size: 88px; }\n.oj3 .oj3-loading[data-loader=\"ink\"] .oj3-loading-label {\n  grid-column: 1;\n  grid-row: 1;\n  font-family: var(--oj-ink-serif);\n  font-weight: 700;\n}\n.oj3 .oj3-loading[data-loader=\"ink\"] .oj3-loading-visual { grid-column: 2; }\n.oj3 .oj3-load-wash {\n  position: absolute;\n  inset: 10% 9%;\n  border-radius: 33% 67% 46% 54% / 64% 46% 54% 36%;\n  background: radial-gradient(ellipse at 44% 51%, #5d7161bb 0 16%, #879a898c 37%, #b1b9a719 64%, transparent 74%);\n  filter: blur(2px);\n  opacity: .54;\n  transform: scale(.82) rotate(calc((var(--oj-piece) - 1) * 12deg));\n  animation: oj3-ink-spread 3.6s ease-out infinite;\n  animation-delay: calc(var(--oj-piece) * -1200ms);\n}\n.oj3 .oj3-load-drop {\n  position: absolute;\n  inset: 34% 38% 33% 29%;\n  border-radius: 69% 31% 51% 49% / 62% 57% 43% 38%;\n  transform: rotate(-18deg);\n  background: radial-gradient(ellipse at 53% 49%, #333e36 0 19%, #526658c9 48%, #75887930 79%);\n  filter: blur(1px);\n}\n@keyframes oj3-ink-spread {\n  from { transform: scale(.22) rotate(-17deg); opacity: .7; }\n  to { transform: scale(1.16) rotate(14deg); opacity: .06; }\n}\n\n.oj3 .oj3-loading[data-loader=\"isometric\"] {\n  border-color: var(--oj-iso-rim);\n  border-radius: 10px;\n  background: repeating-linear-gradient(148deg, transparent 0 13px, #64d8c71a 13px 14px), var(--oj-bg);\n}\n.oj3 .oj3-load-base {\n  position: absolute;\n  inset: 51% 7% 0;\n  clip-path: polygon(49% 0, 100% 48%, 51% 100%, 0 53%);\n  background: repeating-linear-gradient(31deg, transparent 0 10px, #78e3da75 10px 11px), repeating-linear-gradient(150deg, #2e52624a 0 10px, #7cd0da7a 10px 11px);\n}\n.oj3 .oj3-load-block {\n  --oj-block-front: #63c8be;\n  --oj-block-top: #a9f2e7;\n  --oj-block-shade: #357f85;\n  position: absolute;\n  inset-inline-start: calc(20% + var(--oj-piece) * 22%);\n  inset-block-end: calc(9% + var(--oj-piece) * 9%);\n  inline-size: 27%;\n  block-size: 58%;\n  clip-path: polygon(50% 0, 100% 17%, 100% 81%, 50% 100%, 0 81%, 0 17%);\n  background: linear-gradient(90deg, var(--oj-block-shade) 50%, var(--oj-block-front) 50%);\n  animation: oj3-isometric-stack 1.8s ease-in-out infinite alternate;\n  animation-delay: calc(var(--oj-piece) * -500ms);\n}\n.oj3 .oj3-load-block::before {\n  position: absolute;\n  inset: 0 0 65%;\n  clip-path: polygon(50% 0, 100% 51%, 50% 100%, 0 51%);\n  content: \"\";\n  background: var(--oj-block-top);\n}\n.oj3 .oj3-load-block:nth-child(3) { block-size: 84%; }\n.oj3 .oj3-load-block:nth-child(4) { --oj-block-front: #7ea5fc; --oj-block-top: #bfccff; --oj-block-shade: #4c6db6; }\n@keyframes oj3-isometric-stack { from { transform: translateY(13%) scaleY(.77); } to { transform: translateY(-13%) scaleY(1); } }\n\n@container companion-panel (max-width: 340px) {\n  .oj3 .oj3-loading { --oj-loader-size: 86px; --oj-visual-size: 56px; }\n  .oj3 .oj3-loading[data-loader=\"ink\"] { --oj-loader-size: 92px; }\n}\n@media (prefers-reduced-motion: reduce) {\n  .oj3 .oj3-loading *, .oj3 .oj3-loading *::before, .oj3 .oj3-loading *::after { animation: none !important; }\n  .oj3 .oj3-load-scan { display: none; }\n}\n@media (prefers-reduced-transparency: reduce) {\n  .oj3 .oj3-loading[data-loader=\"glass\"] { background: var(--oj-bg); backdrop-filter: none; }\n  .oj3 .oj3-load-pane { background: #e6e4f1; }\n}\n@media (forced-colors: active) {\n  .oj3 .oj3-loading { border: 1px solid CanvasText; clip-path: none; color: CanvasText; background: Canvas; }\n  .oj3 .oj3-loading .oj3-loading-label { color: CanvasText; text-shadow: none; }\n  .oj3 .oj3-loading-visual { outline: 1px solid CanvasText; }\n  .oj3 .oj3-load-sweep { background: Highlight; forced-color-adjust: none; }\n}\n\n.oj3[data-appearance=\"neumorphic\"] {\n  --oj-bg: #e7ecf2;\n  --oj-border: #b3bfce;\n  --oj-muted: #526075;\n  --oj-brand: #3653bf;\n  --oj-neu-text: #273142;\n  --oj-neu-highlight: #f8fbff;\n  --oj-neu-shadow: #aab4c2;\n  --oj-neu-well: #e3e9f0;\n  --oj-neu-edge: #738298;\n  --oj-neu-accent: #5576ff;\n  --oj-neu-primary: #4161db;\n  --oj-neu-rise: 8px 9px 19px rgb(137 150 169 / 42%), -8px -8px 19px var(--oj-neu-highlight);\n  --oj-neu-lift: 4px 5px 9px rgb(145 157 176 / 47%), -4px -4px 10px var(--oj-neu-highlight);\n  --oj-neu-recess: inset 4px 4px 9px rgb(160 173 191 / 56%), inset -4px -4px 9px var(--oj-neu-highlight);\n  color-scheme: light;\n  color: var(--oj-neu-text);\n  padding: clamp(16px, 3.2vw, 32px);\n  border: 1px solid var(--oj-neu-highlight);\n  border-radius: 25px;\n  background-color: var(--oj-bg);\n  background-image: radial-gradient(ellipse at 18% -16%, #f2f5f9, transparent 62%);\n}\n\n.oj3[data-appearance=\"neumorphic\"] .oj3-head {\n  min-height: 78px;\n  padding: 6px 3px 13px;\n  margin-bottom: 18px;\n}\n\n.oj3[data-appearance=\"neumorphic\"] .oj3-head .oj3-identity {\n  display: flex;\n  align-items: center;\n  gap: 16px;\n}\n\n.oj3[data-appearance=\"neumorphic\"] .oj3-head .oj3-identity::before {\n  content: '';\n  width: 49px;\n  height: 49px;\n  flex: 0 0 49px;\n  border-radius: 50%;\n  background:\n    radial-gradient(circle, var(--oj-neu-accent) 0 4px, transparent 5px),\n    linear-gradient(150deg, var(--oj-neu-highlight), var(--oj-bg) 65%);\n  box-shadow: var(--oj-neu-rise), inset 1px 1px 3px #fff;\n}\n\n.oj3[data-appearance=\"neumorphic\"] .oj3-head h2 {\n  font-size: clamp(23px, 3.5vw, 35px);\n  font-weight: 750;\n  letter-spacing: .025em;\n}\n\n.oj3[data-appearance=\"neumorphic\"] .oj3-nav {\n  padding: 8px;\n  gap: 9px;\n  margin-bottom: 21px;\n  border: 0;\n  border-radius: 19px;\n  background: var(--oj-neu-well);\n  box-shadow: var(--oj-neu-recess);\n}\n\n.oj3[data-appearance=\"neumorphic\"] :is(.oj3-card, .oj3-learning-card, .oj3-gallery-item) {\n  background: var(--oj-bg);\n  border: 1px solid rgb(248 251 255 / 67%);\n  border-radius: 20px;\n  box-shadow: var(--oj-neu-rise);\n}\n\n.oj3[data-appearance=\"neumorphic\"] .oj3-card { margin-bottom: 22px; padding: 22px; }\n.oj3[data-appearance=\"neumorphic\"] .oj3-card > h3 { font-size: 19px; font-weight: 700; }\n.oj3[data-appearance=\"neumorphic\"] .oj3-card:has(.oj3-setting-help-button[aria-expanded=\"true\"]) { position: relative; z-index: 1; }\n\n.oj3[data-appearance=\"neumorphic\"] .oj3-activity-day .oj3-task-card {\n  padding: 12px 2px;\n  margin: 0;\n  background: none;\n  border: 0;\n  border-top: 1px solid var(--oj-border);\n  border-radius: 0;\n  box-shadow: none;\n}\n\n.oj3[data-appearance=\"neumorphic\"] :is(.oj3-tab, .oj3-subtab, .oj3-btn, .oj3-setting-help-button) {\n  color: var(--oj-neu-text);\n  background: var(--oj-bg);\n  border: 1px solid rgb(248 251 255 / 68%);\n  box-shadow: var(--oj-neu-lift);\n  font-weight: 620;\n}\n\n.oj3[data-appearance=\"neumorphic\"] :is(.oj3-tab, .oj3-subtab, .oj3-btn) { border-radius: 999px; }\n.oj3[data-appearance=\"neumorphic\"] :is(.oj3-tab, .oj3-subtab, .oj3-btn):hover:not(:disabled) { background: #edf1f7; }\n.oj3[data-appearance=\"neumorphic\"] :is(.oj3-tab, .oj3-subtab, .oj3-btn):active:not(:disabled) { box-shadow: var(--oj-neu-recess); }\n\n.oj3[data-appearance=\"neumorphic\"] :is(.oj3-tab[aria-selected=\"true\"], .oj3-subtab[aria-selected=\"true\"], .oj3-btn[aria-pressed=\"true\"]) {\n  color: var(--oj-brand);\n  background: var(--oj-neu-well);\n  border-color: var(--oj-neu-accent);\n  box-shadow: var(--oj-neu-recess);\n  font-weight: 750;\n}\n\n.oj3[data-appearance=\"neumorphic\"] .oj3-primary,\n.oj3[data-appearance=\"neumorphic\"] .oj3-primary:hover:not(:disabled) {\n  color: #fff;\n  background: var(--oj-neu-primary);\n  border-color: var(--oj-neu-primary);\n  box-shadow: 3px 5px 9px rgb(65 97 219 / 32%), inset 0 1px 0 rgb(255 255 255 / 30%);\n}\n\n.oj3[data-appearance=\"neumorphic\"] .oj3-field {\n  border: 1px solid var(--oj-neu-edge);\n  border-radius: 13px;\n  background: var(--oj-neu-well);\n  box-shadow: var(--oj-neu-recess);\n}\n\n.oj3[data-appearance=\"neumorphic\"] .oj3-field::placeholder { color: var(--oj-muted); opacity: 1; }\n.oj3[data-appearance=\"neumorphic\"] .oj3-statgrid { gap: 13px; margin-block: 14px; }\n.oj3[data-appearance=\"neumorphic\"] .oj3-stat {\n  background: var(--oj-bg);\n  border-radius: 14px;\n  box-shadow: var(--oj-neu-lift);\n}\n\n.oj3[data-appearance=\"neumorphic\"] .oj3-stat .oj3-value { color: var(--oj-brand); font-weight: 750; }\n.oj3[data-appearance=\"neumorphic\"] :is(.oj3-note, .oj3-task-result, .oj3-recent-source, .oj3-gallery-image) {\n  background: var(--oj-neu-well);\n  border-color: var(--oj-border);\n  border-radius: 12px;\n}\n\n.oj3[data-appearance=\"neumorphic\"] :is(.oj3-setting-help-text, .oj3-gallery-preview) { color: var(--oj-neu-text); background: var(--oj-bg); }\n.oj3[data-appearance=\"neumorphic\"] .oj3-badge { background: #dbe3f0; }\n.oj3[data-appearance=\"neumorphic\"] :is(.oj3-success, .oj3-learning-card .oj3-learning-status[data-status=\"active\"]) { color: #275e50; }\n.oj3[data-appearance=\"neumorphic\"] .oj3-activity-state[data-tone=\"success\"] { color: #275e50; background: #d8e9e5; }\n.oj3[data-appearance=\"neumorphic\"] .oj3-activity-state[data-tone=\"warning\"] { color: #745017; background: #eee5d3; }\n.oj3[data-appearance=\"neumorphic\"] .oj3-error { color: #8e344b; background: #f3e0e8; border-color: currentColor; }\n.oj3[data-appearance=\"neumorphic\"] .oj3-dot { width: 10px; height: 10px; box-shadow: 1px 2px 4px var(--oj-neu-shadow), -1px -1px 3px var(--oj-neu-highlight); }\n.oj3[data-appearance=\"neumorphic\"] .oj3-dot-ready { background: #2f6e5b; }\n.oj3[data-appearance=\"neumorphic\"] .oj3-dot-attention { background: #865f27; }\n.oj3[data-appearance=\"neumorphic\"] .oj3-progress { background: var(--oj-neu-well); box-shadow: var(--oj-neu-recess); }\n.oj3[data-appearance=\"neumorphic\"] .oj3-progress > span { background: var(--oj-neu-accent); }\n\n.oj3[data-appearance=\"neumorphic\"] :is(button, input, textarea, select, summary, a):focus-visible {\n  outline: 2px solid var(--oj-brand);\n  outline-offset: 3px;\n}\n\n@container companion-panel (max-width: 440px) {\n  .oj3[data-appearance=\"neumorphic\"] .oj3-head { min-height: 0; }\n  .oj3[data-appearance=\"neumorphic\"] .oj3-head .oj3-identity { gap: 11px; }\n  .oj3[data-appearance=\"neumorphic\"] .oj3-head .oj3-identity::before { width: 34px; height: 34px; flex-basis: 34px; }\n  .oj3[data-appearance=\"neumorphic\"] .oj3-nav { gap: 6px; }\n  .oj3[data-appearance=\"neumorphic\"] .oj3-card { padding: 16px; }\n}\n\n@media (forced-colors: active) {\n  .oj3[data-appearance=\"neumorphic\"],\n  .oj3[data-appearance=\"neumorphic\"] :is(.oj3-head, .oj3-nav, .oj3-card, .oj3-tab, .oj3-subtab, .oj3-btn, .oj3-field, .oj3-stat, .oj3-note) {\n    color: CanvasText;\n    background: Canvas;\n    border-color: CanvasText;\n    box-shadow: none;\n  }\n\n  .oj3[data-appearance=\"neumorphic\"] .oj3-head .oj3-identity::before { display: none; }\n\n  .oj3[data-appearance=\"neumorphic\"] :is(.oj3-tab[aria-selected=\"true\"], .oj3-subtab[aria-selected=\"true\"], .oj3-btn[aria-pressed=\"true\"], .oj3-primary) {\n    color: HighlightText;\n    background: Highlight;\n    border-color: Highlight;\n    box-shadow: none;\n  }\n\n  .oj3[data-appearance=\"neumorphic\"] :is(button, input, textarea, select, summary, a):focus-visible { outline-color: Highlight; }\n}\n\n.oj3[data-appearance=\"soft-gradient\"] {\n  --oj-soft-page: #f4f1fc;\n  --oj-soft-ink: #403c59;\n  --oj-soft-shade: #eee9f7;\n  --oj-soft-lilac: #bd9ed5;\n  --oj-soft-shadow: 0 24px 64px rgba(97, 80, 150, .12);\n  --oj-border: #dcd4e8;\n  --oj-muted: #66617e;\n  --oj-brand: #6c61af;\n  --oj-bg: #fffeff;\n  color: var(--oj-soft-ink);\n  color-scheme: light;\n  padding: clamp(16px, 3.8cqi, 35px);\n  border-radius: 29px;\n  background:\n    radial-gradient(ellipse 69% 460px at 95% 7%, #d4e7fb, #b8d6ec73 42%, transparent 82%),\n    radial-gradient(ellipse 74% 440px at 2% min(76%, 35rem), #f5ccdf, #fadce9a3 45%, transparent 90%),\n    var(--oj-soft-page);\n}\n\n.oj3[data-appearance=\"soft-gradient\"] .oj3-head {\n  position: relative;\n  isolation: isolate;\n  justify-content: space-between;\n  align-items: flex-start;\n  min-block-size: clamp(138px, 25cqi, 198px);\n  margin-block-end: 19px;\n  padding: clamp(14px, 2.6cqi, 23px) clamp(10px, 3cqi, 26px) 16px;\n}\n.oj3[data-appearance=\"soft-gradient\"] .oj3-identity {\n  align-self: flex-end;\n  padding-block-end: 5px;\n}\n.oj3[data-appearance=\"soft-gradient\"] .oj3-head h2 {\n  font: 500 clamp(33px, 7.6cqi, 62px)/1.03 Georgia, \"Songti SC\", \"Noto Serif CJK SC\", SimSun, serif;\n  letter-spacing: -.055em;\n}\n.oj3[data-appearance=\"soft-gradient\"] .oj3-head::before,\n.oj3[data-appearance=\"soft-gradient\"] .oj3-head::after {\n  content: \"\";\n  position: absolute;\n  z-index: -1;\n  inset-inline-end: clamp(14px, 7cqi, 56px);\n  inset-block-end: clamp(9px, 2.5cqi, 22px);\n  inline-size: clamp(49px, 15cqi, 126px);\n  aspect-ratio: 1;\n  pointer-events: none;\n}\n.oj3[data-appearance=\"soft-gradient\"] .oj3-head::before {\n  transform: translate(7%, 11%) scale(1.12);\n  border-radius: 50%;\n  background: radial-gradient(ellipse at 47% 43%, rgba(144, 128, 178, .34), transparent 68%);\n}\n.oj3[data-appearance=\"soft-gradient\"] .oj3-head::after {\n  transform: rotate(-11deg);\n  border-radius: 50%;\n  background: repeating-conic-gradient(from 4deg, var(--oj-soft-lilac) 0deg 4.5deg, transparent 4.5deg 22.5deg);\n}\n\n.oj3[data-appearance=\"soft-gradient\"] .oj3-nav {\n  gap: 5px;\n  margin-block-end: 21px;\n  padding: 0 0 9px;\n  border: 0;\n  border-block-end: 1px solid var(--oj-border);\n  border-radius: 0;\n  background: transparent;\n}\n.oj3[data-appearance=\"soft-gradient\"] :is(.oj3-tab, .oj3-subtab) {\n  border: 0;\n  border-radius: 999px;\n  color: var(--oj-muted);\n  white-space: normal;\n}\n.oj3[data-appearance=\"soft-gradient\"] :is(.oj3-tab, .oj3-subtab):hover:not(:disabled) {\n  color: var(--oj-soft-ink);\n  background: #e7dfef;\n}\n.oj3[data-appearance=\"soft-gradient\"] :is(.oj3-tab[aria-selected=true], .oj3-subtab[aria-selected=true]) {\n  color: #504482;\n  background: #e7e0f3;\n  font-weight: 650;\n}\n\n.oj3[data-appearance=\"soft-gradient\"] .oj3-card {\n  margin-block-end: 18px;\n  padding: clamp(17px, 3.5cqi, 29px);\n  border: 1px solid #e5dced;\n  border-radius: clamp(20px, 4cqi, 26px);\n  background: var(--oj-bg);\n  box-shadow: var(--oj-soft-shadow);\n}\n.oj3[data-appearance=\"soft-gradient\"] .oj3-card > h3 {\n  margin-block-end: 14px;\n  color: var(--oj-soft-ink);\n  font: 500 clamp(18px, 3.4cqi, 23px)/1.22 Georgia, \"Songti SC\", \"Noto Serif CJK SC\", SimSun, serif;\n  letter-spacing: -.025em;\n}\n.oj3[data-appearance=\"soft-gradient\"] :is(.oj3-field, .oj3-btn, .oj3-setting-help-button, .oj3-setting-fold, .oj3-task-result, .oj3-learning-card, .oj3-gallery-item, .oj3-gallery-preview, .oj3-setting-help-text) {\n  color: inherit;\n  background: #f8f5fc;\n  border-color: var(--oj-border);\n}\n.oj3[data-appearance=\"soft-gradient\"] :is(.oj3-btn, .oj3-field:not(textarea)) { border-radius: 999px; }\n.oj3[data-appearance=\"soft-gradient\"] :is(textarea.oj3-field, .oj3-setting-fold, .oj3-task-result, .oj3-learning-card, .oj3-gallery-item, .oj3-setting-help-text) { border-radius: 14px; }\n.oj3[data-appearance=\"soft-gradient\"] .oj3-btn:hover:not(:disabled) { background: #eae3f5; }\n.oj3[data-appearance=\"soft-gradient\"] .oj3-primary {\n  color: #fff;\n  border-color: transparent;\n  background: var(--oj-brand);\n}\n.oj3[data-appearance=\"soft-gradient\"] .oj3-primary:hover:not(:disabled) { background: #5b509c; }\n.oj3[data-appearance=\"soft-gradient\"] :is(.oj3-btn[aria-pressed=true], .oj3-reply-like[aria-pressed=true]) {\n  color: #504482;\n  border-color: #ad9fcc;\n  background: #e9e2f5;\n}\n.oj3[data-appearance=\"soft-gradient\"] :is(.oj3-stat, .oj3-note, .oj3-badge, .oj3-recent-source, .oj3-gallery-image) {\n  background: var(--oj-soft-shade);\n}\n.oj3[data-appearance=\"soft-gradient\"] :is(.oj3-stat, .oj3-note, .oj3-recent-source) { border-radius: 15px; }\n.oj3[data-appearance=\"soft-gradient\"] .oj3-progress { background: #ded6ec; }\n.oj3[data-appearance=\"soft-gradient\"] :is(.oj3-success, .oj3-activity-state[data-tone=success], .oj3-learning-card .oj3-learning-status[data-status=active]) { color: #285d4d; }\n.oj3[data-appearance=\"soft-gradient\"] .oj3-activity-state[data-tone=success] { background: #e3f2eb; }\n.oj3[data-appearance=\"soft-gradient\"] .oj3-activity-state[data-tone=warning] { color: #724e26; background: #f9eee1; }\n.oj3[data-appearance=\"soft-gradient\"] .oj3-error { color: #8d344b; background: #faeaf1; }\n.oj3[data-appearance=\"soft-gradient\"] :is(button, input, textarea, select, summary, a):focus-visible {\n  outline: 2px solid var(--oj-brand);\n  outline-offset: 3px;\n}\n\n@container companion-panel (max-width: 460px) {\n  .oj3[data-appearance=\"soft-gradient\"] .oj3-head {\n    flex-wrap: wrap;\n    min-block-size: 125px;\n    padding-block: 8px 9px;\n    padding-inline-end: 0;\n  }\n  .oj3[data-appearance=\"soft-gradient\"] .oj3-identity {\n    flex-basis: 100%;\n    padding-block-start: 13px;\n    padding-inline-end: 76px;\n  }\n  .oj3[data-appearance=\"soft-gradient\"] .oj3-head::before,\n  .oj3[data-appearance=\"soft-gradient\"] .oj3-head::after { inset-block-end: auto; inset-block-start: 5px; }\n  .oj3[data-appearance=\"soft-gradient\"] .oj3-head-actions { margin-block-start: 4px; }\n  .oj3[data-appearance=\"soft-gradient\"] .oj3-nav { margin-block-end: 16px; }\n}\n\n@media (forced-colors: active) {\n  .oj3[data-appearance=\"soft-gradient\"] :is(.oj3-card, .oj3-btn, .oj3-field, .oj3-tab, .oj3-subtab),\n  .oj3[data-appearance=\"soft-gradient\"] { color: CanvasText; border-color: CanvasText; background: Canvas; box-shadow: none; }\n  .oj3[data-appearance=\"soft-gradient\"] .oj3-head::before,\n  .oj3[data-appearance=\"soft-gradient\"] .oj3-head::after { display: none; }\n  .oj3[data-appearance=\"soft-gradient\"] :is(.oj3-primary, .oj3-tab[aria-selected=true], .oj3-subtab[aria-selected=true], .oj3-btn[aria-pressed=true]) {\n    color: HighlightText;\n    background: Highlight;\n    outline: 1px solid Highlight;\n  }\n  .oj3[data-appearance=\"soft-gradient\"] :is(button, input, textarea, select, summary, a):focus-visible { outline: 2px solid Highlight; outline-offset: 3px; }\n}\n\n.oj3[data-appearance=\"swiss\"] {\n  --oj-swiss-paper: #f7f7f5;\n  --oj-swiss-ink: #111;\n  --oj-swiss-red: #ff2b21;\n  --oj-swiss-fill: #ededea;\n  --oj-swiss-index: clamp(14px, 3cqi, 26px);\n  --oj-border: #c9c9c5;\n  --oj-muted: #62625d;\n  --oj-brand: #b4211a;\n  --oj-bg: #fff;\n  position: relative;\n  padding: clamp(14px, 3vw, 29px);\n  padding-inline-start: calc(var(--oj-swiss-index) + 15px);\n  border-inline-start: 8px solid var(--oj-swiss-red);\n  color-scheme: light;\n  color: var(--oj-swiss-ink);\n  background-color: var(--oj-swiss-paper);\n  background-image: linear-gradient(90deg, var(--oj-border), var(--oj-border));\n  background-position: var(--oj-swiss-index) 0;\n  background-size: 1px 100%;\n  background-repeat: no-repeat;\n  font-family: Arial, Helvetica, system-ui, sans-serif;\n}\n.oj3[data-appearance=\"swiss\"] .oj3-head {\n  position: relative;\n  display: grid;\n  grid-template-columns: minmax(0, 1fr) auto;\n  align-items: start;\n  min-block-size: clamp(119px, 22cqi, 174px);\n  margin: 0 0 13px;\n  padding-block: 4px 15px;\n  border-block-end: 1px solid var(--oj-swiss-ink);\n}\n.oj3[data-appearance=\"swiss\"] :is(.oj3-identity, .oj3-head > :first-child) {\n  align-self: end;\n  grid-column: 1;\n  grid-row: 1;\n  min-inline-size: 0;\n}\n.oj3[data-appearance=\"swiss\"] .oj3-head h2 {\n  font-family: \"Arial Black\", Arial, Helvetica, system-ui, sans-serif;\n  font-size: clamp(42px, 10cqi, 84px);\n  font-weight: 900;\n  line-height: .96;\n  letter-spacing: -.07em;\n  text-align: start;\n}\n.oj3[data-appearance=\"swiss\"] .oj3-head-actions {\n  z-index: 1;\n  grid-column: 2;\n  grid-row: 1;\n  align-self: start;\n  align-items: start;\n  justify-content: flex-end;\n}\n.oj3[data-appearance=\"swiss\"] .oj3-head::after {\n  content: \"\";\n  position: absolute;\n  inset-inline-end: clamp(7px, 2cqi, 20px);\n  inset-block-end: 15px;\n  inline-size: clamp(41px, 10cqi, 83px);\n  aspect-ratio: 1;\n  border-radius: 50%;\n  background: var(--oj-swiss-red);\n  pointer-events: none;\n}\n.oj3[data-appearance=\"swiss\"] .oj3-nav {\n  gap: 0;\n  margin: 0 0 23px;\n  padding: 0;\n  border: 0;\n  border-block-end: 1px solid var(--oj-swiss-ink);\n  border-radius: 0;\n  background: transparent;\n}\n.oj3[data-appearance=\"swiss\"] :is(.oj3-tab, .oj3-subtab) {\n  min-block-size: 41px;\n  padding: 8px 10px;\n  border: 0;\n  border-inline-end: 1px solid var(--oj-border);\n  border-radius: 0;\n  color: var(--oj-swiss-ink);\n  background: transparent;\n  font-weight: 700;\n  text-align: start;\n  white-space: normal;\n}\n.oj3[data-appearance=\"swiss\"] .oj3-subnav {\n  gap: 0;\n  padding-block-end: 6px;\n  border-block-end: 1px solid var(--oj-border);\n}\n.oj3[data-appearance=\"swiss\"] :is(.oj3-tab[aria-selected=true], .oj3-subtab[aria-selected=true]) {\n  box-shadow: inset 0 -4px 0 var(--oj-swiss-red);\n  color: var(--oj-brand);\n  background: var(--oj-bg);\n}\n.oj3[data-appearance=\"swiss\"] .oj3-card {\n  margin-block-end: 20px;\n  padding: 11px 0 13px;\n  border: 0;\n  border-block-start: 1px solid var(--oj-swiss-ink);\n  border-radius: 0;\n  background: transparent;\n}\n.oj3[data-appearance=\"swiss\"] .oj3-card > h3 {\n  margin-block-end: 13px;\n  font-size: clamp(20px, 4.3cqi, 31px);\n  font-weight: 800;\n  line-height: 1.06;\n  letter-spacing: -.045em;\n}\n.oj3[data-appearance=\"swiss\"] :is(.oj3-field-title, .oj3-module-description h4) { font-weight: 700; }\n.oj3[data-appearance=\"swiss\"] :is(.oj3-field, .oj3-btn, .oj3-setting-fold, .oj3-task-result, .oj3-learning-card, .oj3-gallery-item, .oj3-gallery-preview, .oj3-setting-help-text) {\n  border-radius: 0;\n  border-color: var(--oj-border);\n  color: inherit;\n  background: var(--oj-bg);\n}\n.oj3[data-appearance=\"swiss\"] :is(.oj3-btn, .oj3-subtab, .oj3-tab):hover:not(:disabled) {\n  color: var(--oj-swiss-ink);\n  background: var(--oj-swiss-fill);\n}\n.oj3[data-appearance=\"swiss\"] :is(.oj3-primary, .oj3-primary:hover:not(:disabled)) {\n  border-color: var(--oj-swiss-red);\n  color: var(--oj-swiss-ink);\n  background: var(--oj-swiss-red);\n  font-weight: 700;\n}\n.oj3[data-appearance=\"swiss\"] :is(.oj3-reply-like[aria-pressed=true], .oj3-activity-filters .oj3-btn[aria-pressed=true]) {\n  border-color: var(--oj-brand);\n  color: var(--oj-brand);\n  background: var(--oj-bg);\n}\n.oj3[data-appearance=\"swiss\"] :is(.oj3-note, .oj3-recent-source, .oj3-badge) {\n  border-radius: 0;\n  background: var(--oj-swiss-fill);\n}\n.oj3[data-appearance=\"swiss\"] .oj3-statgrid { gap: 0; border-block: 1px solid var(--oj-border); }\n.oj3[data-appearance=\"swiss\"] .oj3-stat {\n  border-inline-end: 1px solid var(--oj-border);\n  border-radius: 0;\n  background: var(--oj-bg);\n}\n.oj3[data-appearance=\"swiss\"] .oj3-stat .oj3-value {\n  font-size: clamp(13px, calc(164cqi / var(--oj-value-length, 9)), 36px);\n  font-weight: 800;\n  letter-spacing: -.045em;\n}\n.oj3[data-appearance=\"swiss\"] .oj3-badge { border: 1px solid var(--oj-border); }\n.oj3[data-appearance=\"swiss\"] :is(.oj3-success, .oj3-activity-state[data-tone=success], .oj3-learning-card .oj3-learning-status[data-status=active]) { color: var(--oj-swiss-ink); }\n.oj3[data-appearance=\"swiss\"] :is(.oj3-error, .oj3-activity-state[data-tone=warning]) { color: var(--oj-brand); border-color: currentColor; }\n.oj3[data-appearance=\"swiss\"] :is(.oj3-dot-ready, .oj3-dot-attention) { border-radius: 0; background: var(--oj-swiss-ink); }\n.oj3[data-appearance=\"swiss\"] .oj3-dot-attention { background: var(--oj-swiss-red); }\n.oj3[data-appearance=\"swiss\"] :is(button, input, textarea, select, summary, a):focus-visible {\n  outline: 2px solid var(--oj-brand);\n  outline-offset: 3px;\n  z-index: 1;\n}\n@container companion-panel (max-width: 430px) {\n  .oj3[data-appearance=\"swiss\"] .oj3-head { grid-template-columns: minmax(0, 1fr); min-block-size: 117px; }\n  .oj3[data-appearance=\"swiss\"] :is(.oj3-identity, .oj3-head > :first-child) { grid-column: 1; grid-row: 2; }\n  .oj3[data-appearance=\"swiss\"] .oj3-head-actions { grid-column: 1; grid-row: 1; justify-content: flex-start; }\n  .oj3[data-appearance=\"swiss\"] .oj3-head::after { inset-block-end: 13px; inline-size: clamp(30px, 11cqi, 49px); }\n  .oj3[data-appearance=\"swiss\"] .oj3-nav { margin-block-end: 16px; }\n  .oj3[data-appearance=\"swiss\"] .oj3-tab { padding-inline: 6px; }\n}\n@container companion-panel (max-width: 260px) {\n  .oj3[data-appearance=\"swiss\"] .oj3-head h2 { font-size: 34px; }\n  .oj3[data-appearance=\"swiss\"] .oj3-head::after { inline-size: 24px; }\n}\n@media (forced-colors: active) {\n  .oj3[data-appearance=\"swiss\"] { border-color: CanvasText; background: Canvas; }\n  .oj3[data-appearance=\"swiss\"] .oj3-head::after { display: none; }\n  .oj3[data-appearance=\"swiss\"] :is(.oj3-primary, .oj3-tab[aria-selected=true], .oj3-subtab[aria-selected=true], .oj3-btn[aria-pressed=true]) {\n    outline: 1px solid Highlight;\n    outline-offset: -1px;\n  }\n  .oj3[data-appearance=\"swiss\"] :is(button, input, textarea, select, summary, a):focus-visible { outline: 2px solid Highlight; outline-offset: 3px; }\n}"
    const get = (value,path) => path.split('.').reduce((row,key)=>row?.[key],value)
    const set = (value,path,child) => {const keys=path.split('.');let row=value;for(const key of keys.slice(0,-1))row=row[key]??=(Object.create(null));row[keys.at(-1)]=child}
    const split = value => String(value).split(/[\n,，]+/).map(row=>row.trim()).filter(Boolean)
    function tiebaBarChoiceName(value){
      if(typeof value!=='string'||value.isWellFormed?.()===false||value.length>1440||/[\0\r\n]/.test(value))return ''
      let name=value.trim()
      if(/%[0-9a-f]{2}/i.test(name)){try{name=decodeURIComponent(name)}catch{return ''}}
      return name.length<=160&&!/[\0\r\n]/.test(name)?name.trim():''
    }
    function tiebaBarOptions(value){
      const options=new Map()
      for(const raw of Array.isArray(value)?value:split(value??'')){
        const name=tiebaBarChoiceName(raw)
        if(name&&!options.has(name))options.set(name,raw.trim())
      }
      return [...options].map(([name,stored])=>[stored,name])
    }
    const printable = value => value===undefined||value===null?'—':typeof value==='number'?value.toLocaleString('zh-CN'):String(value)
    const dateText = value => {if(value===null||value===undefined||value==='')return '';const date=new Date(value);return Number.isNaN(date.getTime())?'':date.toLocaleString('zh-CN',{hour12:false})}
    const hint = text => text?h('div',{className:'oj3-hint'},text):null
    const note = (text,error=false) => text?h('div',{className:'oj3-note'+(error?' oj3-error':''),role:error?'alert':'status'},text):null
    const button = (label,onClick,disabled=false,primary=false,extra={}) => h('button',{type:'button',className:'oj3-btn'+(primary?' oj3-primary':''),onClick,disabled,...extra},label)
    const card = (title,subtitle,...children) => h('section',{className:'oj3-card'},h('h3',null,title),hint(subtitle),...children)
    const foldSettings=(label,...children)=>h('details',{className:'oj3-setting-fold'},h('summary',null,label),h('div',{className:'oj3-stack'},...children))
    const stat=(label,value)=>{const text=printable(value);return h('div',{className:'oj3-stat'},hint(label),h('div',{className:'oj3-value',style:{'--oj-value-length':Math.max(8,String(text).length)}},text))}
    const busyTask = task => ['queued','leased','running','pending','submitted'].includes(task?.status)
    const taskState = task => ({queued:'排队中',pending:'排队中',leased:'执行中',running:'执行中',submitted:'已提交',completed:'已完成',done:'已完成',failed:'执行失败',blocked:'受限',cancelled:'已取消',draft:'待确认',unknown:'结果待核对'}[task?.display_status??task?.status]??(task?.status?'状态待确认':'尚无任务'))
    const taskReason = reason => ({ready:'等待执行',chapter_order:'等待前面的回目完成',chapter_hold:'超出当前发表回号，待继续指令',chapter_priority:'等待本批章回先发',reply_wait:'等待平台回复额度恢复',valley:'等待谷时',peak:'等待谷时',outside_valley:'等待谷时',valley_ending:'本次谷时快结束了，等待下一次机会',budget:'今日自主预算不足',money_budget:'共享费用预算不足，暂停新的模型调用',disabled:'主动活动已关闭',module_paused:'渠道模块已暂停',platform_blocked:'平台暂时受限，等待处理',owner_bar_ignored:'已永久忽略此吧来信',quiet_hours:'当前处于安静时段',approval_required:'等待确认发表',completed:'已完成',running:'正在执行',leased:'已领取任务',no_runner:'暂时无法执行'}[reason]??reason??'')
    const platformLabel = state => {
      const status=state?.status||state?.login_state
      const labels={inbox_partial:'部分收件通道受限',inbox_error:'收件检查失败，等待重试',quota_exhausted:'读取额度已用完，收件暂停',ready:'已就绪',verification_stale:'上次登录核验成功，等待刷新核验',unavailable:'暂时不可用',error:'平台状态暂时无法读取',connected:'已连接',connecting:'连接中',disconnected:'未连接',paused:'已暂停',verification_required:'需要手动验证',account_offline:'QQ 账号已离线',account_mismatch:'账号与当前绑定不一致',signed_out:state?.credential_configured?'登录待确认':'未登录'}
      return labels[status]||state?.message||state?.reason||status||(state?.connected===true?'已连接':state?.connected===false?'未连接':'状态尚未确认')
    }
    function createOperationGate(){const active=new Map();return {busy:key=>active.has(key),run(key,fn){if(active.has(key))return active.get(key);const promise=Promise.resolve().then(fn).finally(()=>active.delete(key));active.set(key,promise);return promise}}}
    function decodeField(field,value){
      if(field.type==='boolean')return !!value
      if(field.type==='choices'){if(!Array.isArray(value)||value.some(key=>!field.options.some(option=>option[0]===key)))throw new Error(field.label+'选项无效');return field.options.filter(([key])=>value.includes(key)).map(([key])=>key)}
      if(field.type==='qq_owner'){const id=String(value??'').trim().replace(/^private:/,'');if(id&&!/^[1-9][0-9]{3,19}$/.test(id))throw new Error('请填写完整QQ号');return id?'private:'+id:''}
      if(['qq_groups','qq_contacts'].includes(field.type)){const group=field.type==='qq_groups',ids=(Array.isArray(value)?value:split(value)).map(id=>String(id).trim().replace(group?/^group:/:/^private:/,''));if(ids.some(id=>!/^[1-9][0-9]{3,19}$/.test(id)))throw new Error(group?'请填写完整群号':'请填写完整好友QQ号');return [...new Set(ids)].map(id=>(group?'group:':'private:')+id)}
      if(field.type==='list')return Array.isArray(value)?value:split(value)
      if(field.type==='lines')return Array.isArray(value)?value:String(value).split(/\r?\n/).map(row=>row.trim()).filter(Boolean)
      if(field.type==='number'){
        if(String(value).trim()==='')throw new Error(field.label+'不能为空')
        const result=Number(value);if(!Number.isFinite(result)||!field.decimal&&!Number.isSafeInteger(result)||result<(field.min??0)||field.max!==undefined&&result>field.max)throw new Error(field.label+'超出允许范围')
        let output=result*(field.scale??1);if(field.precision!==undefined){const rounded=Math.round(output);if(Math.abs(output-rounded)>0.000001)throw new Error(field.label+'最多保留'+field.precision+'位小数');output=rounded}if((!field.decimal||field.precision!==undefined)&&!Number.isSafeInteger(output))throw new Error(field.label+'数值过大');return output
      }
      if(field.type==='select'&&!field.options.some(([key])=>key===value))throw new Error(field.label+'选项无效')
      return String(value)
    }
    function buildPatch(edits,fields){const patch=Object.create(null);for(const field of fields)if(Object.hasOwn(edits,field.path))set(patch,field.path,decodeField(field,edits[field.path]));return patch}
    // Keep only a successful home response in this renderer. Never persist
    // form edits, and do not reuse a read that crossed a settings write.
    let homePreview=null,previewTimer,previewRevision=0
    function clearHomePreview(){
      previewRevision++
      homePreview=null
      window.clearTimeout(previewTimer)
    }
    function rememberHome(result){
      clearHomePreview()
      homePreview=result
      previewTimer=window.setTimeout(clearHomePreview,60000)
    }
    async function apiRequest(path,body,{fetcher=window.fetch.bind(window),signal}={}){
      const response=await fetcher(API+path,{method:body===undefined?'GET':'POST',credentials:'same-origin',signal,headers:{accept:'application/json',...(body===undefined?{}:{'content-type':'application/json'})},...(body===undefined?{}:{body:JSON.stringify(body)})})
      if(body!==undefined||response.status===401||response.status===403)clearHomePreview()
      let data;try{data=await response.json()}catch(error){if(response.ok&&networkReadError(error))throw error;throw Object.assign(new Error('接口尚未就绪或未返回有效结果'),{httpStatus:response.status})}
      if(!response.ok||data?.ok!==true){const unavailable=[404,501,503].includes(response.status);throw Object.assign(new Error(unavailable?'此功能接口尚未就绪'+(data?.error?'：'+data.error:''):data?.error||data?.message||'操作未完成，未确认保存成功'),{conflict:response.status===409||data?.conflict===true,unavailable,httpStatus:response.status})}
      return data
    }
    const newController=()=>typeof AbortController==='function'?new AbortController():null
    const networkReadError=error=>error?.httpStatus==null&&(error?.name==='NetworkError'||/failed to fetch|networkerror|network request failed|load failed|ECONNRESET|ERR_(?:NETWORK_CHANGED|CONNECTION_RESET)/i.test(error?.message??''))
    function waitForReadRetry(ms,signal){
      return new Promise(resolve=>{
        const done=()=>{
          window.clearTimeout(timer)
          signal?.removeEventListener('abort',done)
          resolve()
        }
        const timer=window.setTimeout(done,ms)
        signal?.addEventListener('abort',done,{once:true})
      })
    }
    async function readPanelData(path,fetcher,timeoutMessage,signal){
      // Keep the original 12s budget for the first two attempts. When the host
      // stalls, retry the visible settings read once more after the queue clears.
      const settingsRead=path.startsWith('/snapshot?')||path.startsWith('/panel-part?')
      const maxTimeoutRetries=settingsRead?2:1
      const timedOut=()=>Object.assign(new Error(timeoutMessage),{readTimeout:true})
      const start=Date.now()
      for(let attempt=0;attempt<=maxTimeoutRetries;attempt++){
        if(signal?.aborted)throw new Error('面板读取已取消')
        const controller=newController(),sent=Date.now()
        let ms=12000
        if(attempt===0)ms=5000
        if(attempt===1)ms=Math.max(1,12000-(Date.now()-start))
        let timer,cancel
        try{
          const stop=new Promise((_,reject)=>{
            cancel=()=>{reject(new Error('面板读取已取消'));controller?.abort()}
            signal?.addEventListener('abort',cancel,{once:true})
            timer=window.setTimeout(()=>{reject(timedOut());controller?.abort()},ms)
          })
          const data=await Promise.race([apiRequest(path,undefined,{fetcher,signal:controller?.signal}),stop])
          if(path.startsWith('/snapshot?')&&data.timing&&Number.isFinite(data.timing.received_at)&&Number.isFinite(data.timing.service_ms)){
            const {received_at,service_ms}=data.timing
            data.openTiming={prior:sent-start,wait:Math.max(0,received_at-sent),service:service_ms,receive:Math.max(0,Date.now()-received_at-service_ms)}
          }
          if(data.platform&&data.state?.status==='pending')throw timedOut()
          if(!data.platform||data.state?.status!=='error'||attempt>0)return data
        }catch(error){
          const transient=networkReadError(error)||error.readTimeout||[502,503,504].includes(error.httpStatus)
          if(!transient||signal?.aborted)throw error
          if(attempt>=(error.readTimeout?maxTimeoutRetries:1)){
            if(networkReadError(error))throw new Error('暂时无法连接本机设置服务，请点刷新重试。')
            throw error
          }
        }finally{window.clearTimeout(timer);if(cancel)signal?.removeEventListener('abort',cancel)}
        await waitForReadRetry(attempt===0?100:1000,signal)
      }
    }
    const readSettingsSnapshot=(fetcher,home,signal)=>readPanelData('/snapshot?compact=1&view='+(home?'home':'shell'),fetcher,'读取设置超时，请点刷新重试',signal)
    const readActivity=(fetcher,compact,signal)=>readPanelData(compact?'/activity?compact=1':'/activity',fetcher,'读取活动超时，请点刷新重试',signal)
    function mergeCompactActivity(previous,current){
      if(!Array.isArray(previous?.tasks)||!Array.isArray(current?.tasks))return current
      const reports=new Map(previous.tasks.filter(task=>task?.report).map(task=>[task.id,task]))
      if(!reports.size)return current
      return {...current,tasks:current.tasks.map(task=>{
        const old=reports.get(task.id)
        if(!old||!Number.isSafeInteger(task.updated_at))return task
        const same=['platform','kind','status','display_status','execution','batch_id','created_at','updated_at']
          .every(key=>task[key]===old[key])
        return same?{...task,report:old.report}:task
      })}
    }
    const useAlive = () => {const ref=React.useRef(true);React.useEffect(()=>{ref.current=true;return()=>{ref.current=false}},[]);return ref}
    function settingValue(value,path){const saved=get(value,path);if(saved!==undefined)return saved;if(value.platform!=='qq'||!path.startsWith('qq.participation.'))return saved;return ({mode:value.qq?.access?.require_mention===false?'all':'mentions',window_ms:600000,max_topics:3,mention_exempt:true,address_names:[],interest_terms:[],learned_interests:true})[path.slice('qq.participation.'.length)]}
    function FieldHelp({id,label,text}){
      const [state,setState]=React.useState('closed'),shown=state!=='closed'
      const preview=()=>setState(current=>current==='closed'?'preview':current)
      const leave=()=>setState(current=>current==='preview'?'closed':current)
      const close=()=>setState('closed')
      return h('span',{className:'oj3-setting-help',onMouseEnter:preview,onMouseLeave:leave},
        h('button',{type:'button',className:'oj3-setting-help-button','aria-label':'查看功能说明：'+label,'aria-expanded':shown,'aria-controls':id,
          'aria-describedby':shown?id:undefined,onFocus:preview,onBlur:close,onClick:()=>setState(current=>current==='pinned'?'closed':'pinned'),
          onKeyDown:event=>{if(event.key==='Escape'&&shown){event.stopPropagation();close()}}},'?'),
        h('span',{id,className:'oj3-setting-help-text',role:'tooltip',hidden:!shown},text))
    }
    function Field({field,value,onChange,disabled=false,detail}){
      const id=React.useId?React.useId():'oj3-'+field.path
      const detailId=detail?id+'-detail':undefined
      const shown=field.type==='qq_owner'?String(value??'').replace(/^private:/,''):['qq_groups','qq_contacts'].includes(field.type)?(Array.isArray(value)?value.map(id=>id.replace(field.type==='qq_groups'?/^group:/:/^private:/,'')).join('\n'):value??''):
        ['list','lines'].includes(field.type)?Array.isArray(value)?value.join('\n'):value??'':field.scale&&typeof value==='number'?value/field.scale:value??''
      const props={id,className:'oj3-field',disabled,value:shown,onChange:event=>onChange(field.type==='boolean'?event.target.checked:event.target.value),'aria-label':field.label,'aria-describedby':detailId}
      let control
      if(field.type==='boolean')control=h('input',{id,type:'checkbox',disabled,checked:!!value,onChange:props.onChange,'aria-label':field.label,'aria-describedby':detailId})
      else if(field.type==='choices')control=h('div',{id,className:'oj3-inline',role:'group','aria-label':field.label},field.options.length?field.options.map(([key,label])=>h('label',{key,className:'oj3-inline'},
        h('input',{type:'checkbox',disabled,checked:Array.isArray(value)&&value.includes(key),'aria-label':field.label+'：'+label,onChange:event=>onChange(event.target.checked?[...new Set([...(Array.isArray(value)?value:[]),key])]:(Array.isArray(value)?value:[]).filter(item=>item!==key))}),label)):hint(field.emptyHint))
      else if(field.type==='select')control=h('select',props,field.options.some(([key])=>key==='')?null:h('option',{value:'',disabled:true},'请选择'),field.options.map(([key,label])=>h('option',{key,value:key},label)))
      else if(['list','lines','textarea','qq_groups','qq_contacts'].includes(field.type))control=h('textarea',{...props,rows:field.rows??(field.type==='textarea'?5:3)})
      else if(field.slider){
        const unset=shown==='', caption=unset?'未设置':String(shown)
        const position=unset?Math.round((field.min+field.max)/2):Math.round(Number(shown))
        control=h('div',{className:'oj3-slider'},
          h('input',{...props,className:undefined,type:'range',min:field.min,max:field.max,step:1,value:position,'aria-valuetext':caption,
            onPointerUp:unset?event=>onChange(event.currentTarget.value):undefined,
            onKeyDown:unset?event=>{if(event.key==='Enter'||event.key===' '){event.preventDefault();onChange(event.currentTarget.value)}}:undefined}),
          h('output',{htmlFor:id,'aria-hidden':true},caption))
      }
      else control=h('input',{...props,type:field.type==='number'?'number':'text',...(field.type==='number'?{min:field.min??0,max:field.max,step:field.decimal?'any':1}:{}),autoComplete:'off'})
      const labelType=field.type==='choices'?'span':'label'
      return h('div',{'data-setting':field.path,className:'oj3-row oj3-form-row'+(field.type==='boolean'?' oj3-row-toggle':'')},
        h('div',{className:'oj3-field-label'},
          field.hint?h(FieldHelp,{id:id+'-help',label:field.label,text:field.hint}):null,
          h(labelType,{className:'oj3-label',...(labelType==='label'?{htmlFor:id}:{})},h('span',{className:'oj3-field-title'},field.label),
            detail?h('span',{id:detailId,className:'oj3-hint'},detail):null)),
        h('div',{className:'oj3-control'+(field.type==='boolean'?' oj3-control-toggle':'')},control))
    }
    function DocumentForm({document:doc,spec,title,subtitle,sectionContent,onSaved,fetcher}){
      const [edits,setEdits]=React.useState({}),[notice,setNotice]=React.useState(null),[busy,setBusy]=React.useState(false)
      const gate=React.useRef(createOperationGate()),alive=useAlive(),base=React.useRef(doc?.revision),latest=React.useRef(doc)
      latest.current=doc
      if(!doc)return card(title,subtitle,note('配置尚未就绪。'))
      const changed=Object.keys(edits).length>0
      const valueAt=path=>Object.hasOwn(edits,path)?edits[path]:settingValue(doc.value,path)
      const fields=[...spec.common,...spec.advanced].map(field=>TIEBA_BAR_SELECTIONS.includes(field.path)?{...field,options:tiebaBarOptions(valueAt(TIEBA_BARS)),emptyHint:'先填写常逛的吧。'}:field)
      const barFields=new Map(fields.filter(field=>TIEBA_BAR_SELECTIONS.includes(field.path)).map(field=>[field.path,field]))
      const selectedBars=new Map([...barFields].map(([path,field])=>{
        const raw=valueAt(path),names=new Set(Array.isArray(raw)?raw.map(tiebaBarChoiceName):[])
        return [path,field.options.filter(([,name])=>names.has(name)).map(([stored])=>stored)]
      }))
      if(!changed)base.current=doc.revision
      async function save(){
        if(gate.current.busy('operation'))return
        setBusy(true);setNotice(null)
        try{await gate.current.run('operation',async()=>{if(!Number.isSafeInteger(base.current))throw new Error('缺少配置版本，请重新读取');const cleanedSelections=Object.fromEntries([...selectedBars].filter(([path])=>Object.hasOwn(edits,path)||Object.hasOwn(edits,TIEBA_BARS)&&Array.isArray(settingValue(doc.value,path))));const patch=buildPatch({...edits,...cleanedSelections},fields);const result=await apiRequest('/documents/'+encodeURIComponent(doc.id),{expected_revision:base.current,patch},{fetcher});if(alive.current){setEdits({});setNotice({text:result.restart_required?'已保存，重新载入后生效':result.message??'已保存'});try{await onSaved?.(result)}catch(error){if(alive.current)setNotice({text:'已保存，刷新未完成：'+error.message,error:true})}}})}
        catch(error){if(alive.current)setNotice({text:error.message+(error.conflict?'；你的草稿仍保留，请读取最新设置后核对。':''),error:true})}finally{if(alive.current)setBusy(false)}
      }
      const rows=items=>items.map(field=>h(Field,{key:field.path,field:barFields.get(field.path)??field,value:selectedBars.get(field.path)??valueAt(field.path)??field.defaultValue,disabled:busy,onChange:value=>{if(!Object.keys(edits).length)base.current=latest.current.revision;setEdits(old=>({...old,[field.path]:value}))}}))
      const grouped=(items,sections=[],extras)=>{const byPath=new Map(items.map(field=>[field.path,field])),used=new Set(sections.flatMap(([,paths])=>paths)),rest=items.filter(field=>!used.has(field.path));return h(React.Fragment,null,rows(rest),sections.map(([label,paths])=>{const selected=paths.map(path=>byPath.get(path)).filter(Boolean),extra=extras?.[label];return selected.length||extra?h('section',{key:label,className:'oj3-field-group'},h('h4',null,label),rows(selected),extra):null}))}
      return card(title,subtitle,notice?note(notice.text,notice.error):null,grouped(spec.common,spec.sections,sectionContent),spec.advanced.length?h('details',{className:'oj3-details'},h('summary',null,'更多设置'),grouped(spec.advanced,spec.more_sections)):null,
        h('div',{className:'oj3-actions'},button(busy?'保存中…':'保存设置',save,busy||!changed,true),changed?button('刷新设置',async()=>{if(gate.current.busy('operation'))return;setBusy(true);try{await gate.current.run('operation',async()=>{await onSaved?.();if(alive.current){setEdits({});setNotice({text:'已重新读取，原草稿已清除'})}})}catch(error){if(alive.current)setNotice({text:error.message,error:true})}finally{if(alive.current)setBusy(false)}},busy):null,changed?hint('未保存'):null))
    }
    function OwnerInsights({platform='tieba',report=false,fetcher}){
      const [busy,setBusy]=React.useState(false),[error,setError]=React.useState(''),[result,setResult]=React.useState(null),[kind,setKind]=React.useState('voice'),[bar,setBar]=React.useState(''),[date,setDate]=React.useState(new Date(Date.now()+8*3600000).toISOString().slice(0,10)),gate=React.useRef(createOperationGate()),alive=useAlive()
      async function run(operation){if(gate.current.busy('insight'))return;setBusy(true);setError('');try{await gate.current.run('insight',async()=>{const value=await apiRequest(operation==='export'?'/persona/export':operation==='report'?'/activity/report':'/tieba/diagnostics',operation==='export'?{kind,platform,format:'text',...(kind==='bar_style'?{bar}:{})}:operation==='report'?{date}: {},{fetcher});if(!alive.current)return;setResult(value);if(operation==='export'){const blob=new Blob([value.text],{type:value.mime_type}),url=URL.createObjectURL(blob),link=document.createElement('a');link.href=url;link.download=value.filename;link.click();URL.revokeObjectURL(url)}})}catch(error){if(alive.current)setError(error.message)}finally{if(alive.current)setBusy(false)}}
      return card(report?'按日查看活动':'导出与检查',null,error?note(error,true):null,
        report?h('div',{className:'oj3-row'},h('label',null,'报告日期',h('input',{type:'date',value:date,onChange:event=>setDate(event.target.value)})),button('读取当日报告',()=>run('report'),busy)):h(React.Fragment,null,h('label',null,'导出内容',h('select',{'aria-label':'导出内容',value:kind,onChange:event=>setKind(event.target.value)},[['voice','当前语气'],['persona','当前人设'],...(platform==='tieba'?[['bar_style','吧内公开语料']]:[])].map(([value,label])=>h('option',{key:value,value},label)))),kind==='bar_style'?h('label',null,'吧名',h('input',{'aria-label':'导出语料吧名',value:bar,onChange:event=>setBar(event.target.value)})):null,button('下载文本',()=>run('export'),busy||kind==='bar_style'&&!bar.trim()),platform==='tieba'?button('只读自检',()=>run('diagnostics'),busy):null),
        result?.checks?h('ul',null,result.checks.map(row=>h('li',{key:row.id},row.label+'：'+({ok:'正常',warning:'请留意',blocked:'受限',unavailable:'暂不可读',unknown:'待核验',disabled:'未开启',not_applicable:'无需单独配置'})[row.status]))):null,
        result?.counts?h(React.Fragment,null,hint('已确认 '+result.counts.confirmed+'，未确认 '+result.counts.unknown+'，受限 '+result.counts.blocked+(result.truncated?'；仅显示限定范围。':'')),h('ul',null,result.items.map(row=>h('li',{key:row.id},row.platform+' · '+row.kind+' · '+row.status+'：'+row.text)))):null)
    }
    function DialogueStudy({fetcher,onInsert,savedSource='',disabled=false,following=false}){
      const [text,setText]=React.useState(null),[mode,setMode]=React.useState('full'),[sampleCount,setSampleCount]=React.useState(12)
      const [preview,setPreview]=React.useState(null),[picked,setPicked]=React.useState({samples:[],patterns:[],particles:[]})
      const [styleMerge,setStyleMerge]=React.useState('append'),[busy,setBusy]=React.useState(false),[error,setError]=React.useState('')
      const gate=React.useRef(createOperationGate()),alive=useAlive()
      const source=text??savedSource,canAnalyze=source.replace(/\s/g,'').length>=20
      function change(setter,value){setter(value);setPreview(null);setError('')}
      async function run(){
        if(gate.current.busy('dialogue')||!canAnalyze)return
        setBusy(true);setPreview(null);setError('')
        try{await gate.current.run('dialogue',async()=>{
          const value=await apiRequest('/persona/dialogue-style-preview',{text:source,mode,sample_count:sampleCount},{fetcher})
          if(alive.current){
            setPreview(value)
            setPicked({samples:value.samples,patterns:value.patterns??[],particles:value.particles??[]})
            setStyleMerge('append')
          }
        })}catch(error){if(alive.current)setError(error.message)}finally{if(alive.current)setBusy(false)}
      }
      function insert(){
        try{onInsert({...preview,...picked,replaceStyle:styleMerge==='replace'});setPreview(null);setError('')}
        catch(error){setError(error.message)}
      }
      const choices=(key,label)=>{
        const options=preview[key]??[]
        if(!options.length)return null
        return h(React.Fragment,null,h('h4',null,label+' · 已选 '+picked[key].length+' 项'),
          h('div',null,options.map(value=>h('label',{key:value,className:'oj3-style-sample'},
            h('input',{type:'checkbox',checked:picked[key].includes(value),disabled,
              onChange:event=>{const checked=event.target.checked;setPicked(state=>({...state,[key]:checked?[...state[key],value]:state[key].filter(item=>item!==value)}))}}),value))))
      }
      return h(React.Fragment,null,
        h('label',{className:'oj3-label'},'原文或对白',h('textarea',{className:'oj3-field oj3-manuscript',rows:7,maxLength:60000,disabled:busy,value:source,
          onChange:event=>change(setText,event.target.value),placeholder:'粘贴文章正文、小说对白或角色台词。'})),
        hint(text===null&&savedSource?'已载入人设里标为「原文」的摘录。':'输入框里的临时素材随页面关闭清空。'),
        h(Field,{field:select('dialogue_mode','分析范围',[['full','整篇内容'],['dialogue','优先对白']],'整篇内容会纳入叙述和对白，长文分段取样。'),value:mode,disabled:busy,onChange:value=>change(setMode,value)}),
        h(Field,{field:select('dialogue_sample_count','生成参考句数量',[['8','8 句'],['12','12 句'],['20','20 句']]),value:String(sampleCount),disabled:busy,onChange:value=>change(setSampleCount,Number(value))}),
        h('div',{className:'oj3-actions'},button(busy?'分析中…':'分析口吻',run,busy||!canAnalyze,true),
          savedSource&&text!==null&&source!==savedSource?button('载入已保存的原文',()=>change(setText,null),busy):null),
        error?note(error,true):null,
        preview?h('section',{className:'oj3-style-preview'},h('strong',null,preview.summary),
          hint('分析 '+preview.sampled_characters+' 字符'+(preview.quoted?' · 优先对白':'')+' · 生成 '+preview.samples.length+' / '+(preview.requested_sample_count??sampleCount)+' 句'),
          h('h4',null,'说话小习惯'),
          h('ul',null,preview.rules.map(rule=>h('li',{key:rule},rule))),
          choices('patterns','参考句式'),
          choices('particles','常用语气词'),
          picked.patterns.length||picked.particles.length?h(Field,{field:select('dialogue_style_merge','句式和语气词的加入方式',
            [['append','追加到已有内容'],['replace','替换对应的旧内容']]),value:styleMerge,disabled,onChange:setStyleMerge}):null,
          choices('samples','说话参考句'),
          h('div',{className:'oj3-actions'},button('加入文风参考',insert,disabled,true)),
          following?hint('切换为独立人设后可以加入当前平台。'):null):null)
    }
    function PersonaVersions({platform,revision,disabled,onSaved,fetcher}){
      const [versions,setVersions]=React.useState(null),[busy,setBusy]=React.useState(false),[notice,setNotice]=React.useState(null)
      const alive=useAlive(),gate=React.useRef(createOperationGate()),url='/profiles/'+platform
      async function load(){
        const result=await apiRequest(url+'/versions',undefined,{fetcher})
        if(alive.current)setVersions(result.versions)
      }
      async function restore(version){
        await run(async()=>{
          const restored=await apiRequest(url+'/restore',{version_id:version.id,expected_revision:revision,reason:'在设置中恢复人设版本 '+version.version},{fetcher})
          if(!alive.current)return
          await onSaved?.(restored);await load()
          if(alive.current)setNotice({text:'已恢复该版本的正文和文风。'})
        })
      }
      async function run(operation){
        if(gate.current.busy('versions'))return
        setBusy(true);setNotice(null)
        try{await gate.current.run('versions',operation)}catch(error){if(alive.current)setNotice({text:error.message,error:true})}
        finally{if(alive.current)setBusy(false)}
      }
      return h('details',{className:'oj3-details',onToggle:event=>{if(event.currentTarget.open&&!versions&&!busy)void run(load)}},
        h('summary',null,'人设版本历史'),notice?note(notice.text,notice.error):null,
        (versions??[]).map(version=>h('div',{className:'oj3-row',key:version.id},
          h('div',null,h('strong',null,'版本 '+version.version),hint(dateText(version.created_at)+' · '+version.reason)),
          button('恢复这一版',()=>restore(version),disabled||busy))),button('刷新版本',()=>run(load),busy))
    }
    function personaAutoEditSpec(platform){
      const path='persona_auto_edit.'+platform
      const areas=choices(path+'.areas','可自动修改的内容',[
        ['body','人设正文'],['samples','说话参考句'],['habits','说话小习惯'],['phrasing','语气词和句式'],['traits','性格与表达偏好'],
      ],'每次只做小幅调整。性格偏好每次最多改一项，升降一档。')
      return {common:[bool(path+'.enabled','开启自动改进','每天北京时间凌晨 4 点后首次空闲时检查。根据你点赞的公开回复或用过并获得好评的学习卡，最多改进一次。'),
        {...areas,defaultValue:['samples','habits']}],advanced:[]}
    }
    const PERSONA_TRAIT_LABELS={abstract:'抽象程度',sharp:'锋利程度',gentle:'温和程度',talkative:'话量'}
    const personaTrait=(key,label)=>slider('traits.'+key,label,0,10,'',{decimal:true})
    function PersonaForm({platform,record,master,onSaved,fetcher,showFollow=true,dialogueStudy=false}){
      const own=record?.own,effective=record?.effective,[draft,setDraft]=React.useState(()=>own??null),[busy,setBusy]=React.useState(false),[notice,setNotice]=React.useState(null)
      const [page,setPage]=React.useState('identity'),dirty=React.useRef(false),gate=React.useRef(createOperationGate()),alive=useAlive()
      React.useEffect(()=>{if(!dirty.current&&own)setDraft(own)},[own?.id,own?.revision])
      const visited=React.useRef(new Set(['identity']))
      const showPage=id=>{visited.current.add(id);setPage(id)}
      if(!own||!draft)return card(NAMES[platform],null,note('人设尚未就绪，请先完成原生资料迁移。'))
      const update=(path,value)=>{dirty.current=true;setDraft(old=>{const next=structuredClone(old);set(next,path,value);return next})}
      const follow=platform!=='main'&&!!draft.follow_main,disabled=busy||follow
      const shown=follow?(master??effective??draft):draft
      const excerpts=decodeField(f('quirks','说话小习惯','lines'),shown.voice?.quirks??[]).filter(line=>line.startsWith('〔原文〕')).map(line=>line.slice('〔原文〕'.length)).join('\n')
      const pages=[['identity','正文与称呼'],['references','文风参考'],...(dialogueStudy?[['study','提炼口吻']]:[])]
      function insertDialogue(preview){
        const voice={...draft.voice}
        for(const [key,more,replace] of [['quirks',preview.rules],['samples',preview.samples],
          ['patterns',preview.patterns,preview.replaceStyle],['particles',preview.particles,preview.replaceStyle]]){
          if(!more?.length)continue
          const previous=replace?[]:decodeField(f(key,key,'lines'),voice[key]??[])
          voice[key]=[...new Set([...previous,...more])]
          if(voice[key].length>100)throw Error('文风参考每项最多 100 条。请减少勾选的项目或先整理已有内容。')
        }
        update('voice',voice)
        showPage('references')
        setNotice({text:'已加入文风参考。点击「保存人设」生效。'})
      }
      async function save(){
        if(gate.current.busy('operation'))return;setBusy(true);setNotice(null)
        try{await gate.current.run('operation',async()=>{
          if(!Number.isSafeInteger(draft.revision))throw new Error('缺少人设版本，请重新读取')
          if(!follow&&!draft.name?.trim())throw new Error('人格名称不能为空')
          const voice=structuredClone(draft.voice??{}),traits=structuredClone(draft.traits??{})
          for(const key of ['samples','quirks','particles','patterns'])if(voice[key]!==undefined)voice[key]=decodeField(f(key,key,'lines'),voice[key])
          for(const [key,label] of Object.entries(PERSONA_TRAIT_LABELS))if(traits[key]!==undefined)traits[key]=decodeField(personaTrait(key,label),traits[key])
          const main_profile_id=follow?(master?.id??draft.main_profile_id??'persona-main'):(draft.main_profile_id??'persona-main')
          const payload={expected_revision:draft.revision,reason:'在原生设置中修改人设',name:draft.name,self_ref:draft.self_ref??'我',owner_address:draft.owner_address??'主人',body_md:draft.body_md??'',traits,voice,follow_main:follow,...(platform!=='main'?{main_profile_id}:{})}
          const result=await apiRequest('/profiles/'+platform,payload,{fetcher});if(alive.current){dirty.current=false;if(result.profile)setDraft(structuredClone(result.profile));setNotice({text:result.message??'人设已保存'});try{await onSaved?.(result)}catch(error){if(alive.current)setNotice({text:'人设已保存，刷新未完成：'+error.message,error:true})}}
        })}catch(error){if(alive.current)setNotice({text:error.message+(error.conflict?'；你的独立稿仍保留，请读取最新人设后核对。':''),error:true})}finally{if(alive.current)setBusy(false)}
      }
      async function refresh(){
        if(gate.current.busy('operation'))return;setBusy(true)
        try{await gate.current.run('operation',async()=>{const result=await onSaved?.();if(alive.current){const fresh=result?.profiles?.[platform]?.own??own;const hadDraft=dirty.current;dirty.current=false;setDraft(structuredClone(fresh));setNotice({text:hadDraft?'已重新读取人设，未保存的改动已清除。':'已重新读取人设。'})}})}
        catch(error){if(alive.current)setNotice({text:error.message,error:true})}finally{if(alive.current)setBusy(false)}
      }
      const renderField=field=>h(Field,{key:field.path,field,value:get(shown,field.path),disabled,onChange:value=>update(field.path,value)})
      const row=(path,label,type='text',extra={})=>renderField(f(path,label,type,'',extra))
      return card(NAMES[platform],platform==='main'?'用于「欧鲸鲸的家」的普通对话。':null,
        h('div',{className:'oj3-persona-toolbar'},
          h('nav',{className:'oj3-subnav',role:'tablist','aria-label':'当前人设编辑'},pages.map(([id,label])=>h('button',{key:id,type:'button',role:'tab',className:'oj3-subtab','aria-selected':page===id,onClick:()=>showPage(id)},label))),
          h('div',{className:'oj3-actions'},button(busy?'保存中…':'保存人设',save,busy||!dirty.current,true),button('刷新人设',refresh,busy))),
        notice?note(notice.text,notice.error):null,
        platform!=='main'&&showFollow?hint(own.follow_main?'正在使用主人设':'正在使用独立人设'):null,
        h('section',{hidden:page!=='identity','aria-label':'正文与称呼'},
          platform!=='main'&&showFollow?h(Field,{field:bool('follow_main','使用主人设','勾选后，此平台的聊天框、自动回复和主动活动都用主人设。取消勾选则都用此平台的独立人设。'),value:follow,disabled:busy,onChange:value=>update('follow_main',value)}):null,
          row('name','名字'),row('self_ref','如何自称'),row('owner_address','怎么称呼主人'),
          h('label',{className:'oj3-label'},'人设正文',h('textarea',{className:'oj3-field oj3-manuscript','aria-label':'人设正文',value:shown.body_md??'',disabled,onChange:event=>update('body_md',event.target.value)})),
          h('details',null,h('summary',null,'表达偏好'),Object.entries(PERSONA_TRAIT_LABELS).map(([key,label])=>renderField(personaTrait(key,label)))),
          dirty.current&&effective?h('details',null,h('summary',null,'查看已保存的人设正文'),h('div',{className:'oj3-pre'},effective.name+'\n'+(effective.body_md??''))):null),
        visited.current.has('references')?h('section',{hidden:page!=='references','aria-label':'文风参考'},
          row('voice.samples','说话参考句','lines',{rows:8,hint:'每行一句。按当前话题借用语气和节奏。'}),
          row('voice.quirks','说话小习惯','lines',{rows:8,hint:'写平时怎么接话、何时展开和何时收住。标为「原文」的摘录也保存在这里。'}),
          h('details',null,h('summary',null,'语气词与句式'),row('voice.particles','常用语气词','lines'),row('voice.patterns','参考句式','lines'))):null,
        dialogueStudy&&visited.current.has('study')?h('section',{hidden:page!=='study','aria-label':'提炼口吻'},h(DialogueStudy,{fetcher,onInsert:insertDialogue,savedSource:excerpts,disabled,following:follow})):null,
        follow?null:h(PersonaVersions,{platform,revision:own.revision,disabled:busy||dirty.current,onSaved,fetcher}))
    }
    function QQMainPersona({record,document,canManage,onSaved,fetcher}){
      const [draft,setDraft]=React.useState(null),[busy,setBusy]=React.useState(false),[notice,setNotice]=React.useState(null)
      const gate=React.useRef(createOperationGate()),alive=useAlive()
      const own=record?.own,effective=record?.effective,ready=!!own&&!!effective&&!!document
      if(!ready)return card('QQ 人设',null,note('QQ 人设设置尚未就绪。'))
      const saved=own.follow_main===true
      const checked=draft?.follow_main??saved
      function change(followMain){
        setNotice(null)
        if(followMain===saved){setDraft(null);return}
        setDraft({follow_main:followMain,expected_revision:own.revision,expected_qq_revision:document.revision})
      }
      async function save(){
        if(!draft||!canManage||gate.current.busy('operation'))return
        setBusy(true);setNotice(null)
        try{await gate.current.run('operation',async()=>{
          const result=await apiRequest('/profiles/qq/follow-main',draft,{fetcher})
          if(!alive.current)return
          setDraft(null);setNotice({text:result.message??'QQ 人设来源已保存'})
          try{await onSaved?.(result)}catch(error){if(alive.current)setNotice({text:'已保存，刷新未完成：'+error.message,error:true})}
        })}catch(error){
          if(alive.current)setNotice({text:error.message,error:true})
        }finally{if(alive.current)setBusy(false)}
      }
      return card('QQ 人设',null,
        hint(saved?'正在使用主人设':'正在使用 QQ 独立人设'),
        h(Field,{field:bool('follow_main','使用主人设','勾选后，QQ 聊天框和自动回复都用主人设。取消勾选则都用 QQ 独立人设。'),value:checked,disabled:busy||!canManage,onChange:change}),
        h('div',{className:'oj3-actions'},button(busy?'保存中…':'保存人设来源',save,busy||!draft||!canManage,true)),
        notice?note(notice.text,notice.error):null)
    }
    const tasksOf = activity => Array.isArray(activity?.tasks)?[...activity.tasks].sort((a,b)=>(b.updated_at??b.created_at??0)-(a.updated_at??a.created_at??0)):[]
    const resultUrl=value=>typeof value==='string'&&/^https:\/\/(?:tieba\.baidu\.com\/p\/[1-9]\d*(?:\?pid=[1-9]\d*)?|t\.bilibili\.com\/[1-9]\d*|www\.bilibili\.com\/video\/av[1-9]\d*)$/.test(value)?value:''
    function ReplyLearningButton({actionId,liked,fetcher,onChanged,removeOnly=false}){
      const [saved,setSaved]=React.useState(liked),[busy,setBusy]=React.useState(false),[error,setError]=React.useState('')
      const gate=React.useRef(createOperationGate()),alive=useAlive()
      React.useEffect(()=>{setSaved(liked);setError('')},[liked])
      async function toggle(){
        if(gate.current.busy('reply-like'))return
        const next=!saved
        setBusy(true);setError('')
        try{
          await gate.current.run('reply-like',async()=>{
            const result=await apiRequest('/learning/reply-likes',{action_id:actionId,liked:next},{fetcher})
            if(result.action_id!==actionId||result.liked!==next)throw Error('点赞状态尚未确认，请重试')
            if(alive.current){setSaved(result.liked);onChanged?.(actionId,result.liked)}
          })
        }catch(error){if(alive.current)setError(error.message)}finally{if(alive.current)setBusy(false)}
      }
      return h('div',{className:'oj3-reply-learning'},button(
        removeOnly?'撤回点赞':saved?'👍 已点赞':'👍 学这条',toggle,busy,false,{
          className:'oj3-btn oj3-reply-like','aria-label':removeOnly?'撤回这条回复的点赞':'学这条回复',
          ...(!removeOnly?{'aria-pressed':saved}:{}),title:saved?'撤回这条回复的点赞':'保存为助手的学习参考',
        }),error?note(error,true):null)
    }
    const REPLY_CORRECTIONS={template:'这句太模板',missed_context:'没接住话'}
    function ReplyCorrection({actionId,correction,fetcher,onChanged}){
      const [saved,setSaved]=React.useState(correction),[busy,setBusy]=React.useState(false),[error,setError]=React.useState('')
      const gate=React.useRef(createOperationGate()),alive=useAlive()
      React.useEffect(()=>{setSaved(correction);setError('')},[correction])
      async function save(next){
        if(next===saved||gate.current.busy('reply-correction'))return
        setBusy(true);setError('')
        try{
          await gate.current.run('reply-correction',async()=>{
            const result=await apiRequest('/learning/reply-corrections',{action_id:actionId,correction:next},{fetcher})
            if(result.action_id!==actionId||result.correction!==next)throw Error('纠正状态尚未确认，请重试')
            if(alive.current){setSaved(result.correction);onChanged?.()}
          })
        }catch(error){if(alive.current)setError(error.message)}finally{if(alive.current)setBusy(false)}
      }
      return h('details',{className:'oj3-reply-correction'},h('summary',null,saved?REPLY_CORRECTIONS[saved]:'纠正这条'),
        h('div',{className:'oj3-actions'},...Object.entries(REPLY_CORRECTIONS).map(([value,label])=>button(label,()=>save(value),busy||saved===value,false,{key:value,'aria-pressed':saved===value})),saved?button('撤回纠正',()=>save(null),busy):null),error?note(error,true):null)
    }
    function replyLearningControl(action,options){
      if(!options||action?.status!=='confirmed'||typeof action.learned_by_owner!=='boolean'||typeof action.id!=='string'||!action.id)return null
      const correction=action.correction_by_owner
      return h(React.Fragment,{key:action.id},h(ReplyLearningButton,{actionId:action.id,liked:action.learned_by_owner,...options}),
        (correction===null||typeof correction==='string'&&Object.hasOwn(REPLY_CORRECTIONS,correction))?h(ReplyCorrection,{actionId:action.id,correction,...options}):null)
    }
    function replyFeedbackLabel(action){
      if(action?.status!=='confirmed')return ''
      const {followups,corrections}=action.reply_feedback??{}
      return [followups>0?'对方跟进 '+followups+' 条':'',corrections>0?'对方纠正 '+corrections+' 条':''].filter(Boolean).join(' · ')
    }
    const isTiebaPublication=kind=>kind==='tieba.reply'||kind==='tieba.post'
    function TaskAction({action,replyLearning}){
      const url=resultUrl(action.url)
      const visibilityPending=action.visibility==='pending'||action.visibility==='not_public'&&isTiebaPublication(action.kind)
      const sentLabel=visibilityPending?'已发送 · 公开可见性待核验':'已发送'
      return h('article',{className:'oj3-task-result'},h('div',{className:'oj3-inline'},h('strong',null,action.label??'操作结果'),h('span',{className:'oj3-badge'},({confirmed:sentLabel,queued:'等待发送',draft:'待确认',leased:'准备发送',submitting:'正在发送',submitted:'已提交',unknown:'结果待确认',blocked:'发送受限',cancelled:'已取消',failed:'发送失败'})[action.status]??action.status_label??taskState(action))),
        action.destination?hint(action.destination):null,action.text_preview?h('blockquote',{className:'oj3-reply-text'},action.text_preview):null,
        replyFeedbackLabel(action)?hint(replyFeedbackLabel(action)):null,
        action.text_truncated?h('details',null,h('summary',null,action.text_complete===false?'展开原文片段':'展开完整原文'),h('div',{className:'oj3-pre'},action.text)):null,
        h('div',{className:'oj3-actions'},url?h('a',{className:'oj3-result-link',href:url,target:'_blank',rel:'noopener noreferrer'},'查看原帖'):null,replyLearningControl(action,replyLearning)),
        action.status!=='confirmed'&&action.detail?hint(action.detail):null)
    }
    function ProgressBar({label,current,total,active=false,complete=false}){
      const known=Number.isSafeInteger(total)&&total>0&&Number.isSafeInteger(current)&&current>=0,percent=known?Math.min(100,current/total*100):null
      return h('div',{className:'oj3-execution-progress'},h('div',{className:'oj3-progress-label'},h('span',null,label),known?h('span',null,current+' / '+total):null),h('div',{className:'oj3-progress'+(!known&&active?' oj3-progress-indeterminate':''),role:'progressbar','aria-label':label,...(known?{'aria-valuemin':0,'aria-valuemax':total,'aria-valuenow':Math.min(current,total)}:{'aria-valuetext':label})},h('span',{style:{width:known?percent+'%':complete?'100%':active?'35%':'0%'}})))
    }
    function TaskProgress({task}){
      if(!task)return null
      const p=task.report?.progress,stage=p?.stage??(task.status==='completed'?'已完成':task.reason==='peak'?'等待谷时':busyTask(task)?task.status==='queued'?'等待执行':'正在处理':taskState(task))
      if(stage==='已完成'&&!Number.isSafeInteger(p?.read_target))return null
      return h(ProgressBar,{label:stage==='已完成'?'浏览进度':stage,current:p?.read_current,total:p?.read_target,complete:stage==='已完成',active:['leased','running'].includes(task.status)||task.report?.pending_actions>0})
    }
    function listedTasks(activity, platform){
      const ordered=tasksOf(activity)
      const parentActions=new Set(ordered.filter(task=>task.execution==='model').flatMap(task=>task.report?.actions?.map(action=>action.id)??[]))
      const seenBatches=new Set()
      return ordered.filter(task=>{
        if(platform&&task.platform!==platform)return false
        if(task.execution==='publication'&&task.report?.actions?.some(action=>parentActions.has(action.id)))return false
        if(task.execution==='model'&&task.batch_id){
          if(seenBatches.has(task.batch_id))return false
          seenBatches.add(task.batch_id)
        }
        return true
      })
    }
    const taskTitle=task=>task.report?.title??(task.execution==='publication'?'发表':task.kind==='activity.explore'?'浏览':task.kind==='activity.chat'?'主动聊天':task.kind==='activity.maintenance'?'整理':'回应消息')
    const taskTrigger=task=>({manual:'手动',incoming:'新消息',autonomous:'自动'})[task.trigger]??''
    const ACTIVITY_VIEWS=[['all','全部'],['sent','已发送'],['pending','待处理'],['issues','需关注']]
    const ACTION_PENDING=new Set(['draft','queued','leased','submitting','submitted','pending'])
    const ACTIVITY_ISSUES=new Set(['unknown','blocked','failed'])
    const activityActions=task=>task.report?.actions??[]
    const foldActivityText=value=>String(value??'').normalize('NFKC').toLowerCase()
    const activityDay=new Intl.DateTimeFormat('sv-SE',{timeZone:'Asia/Shanghai',year:'numeric',month:'2-digit',day:'2-digit'})
    const activityTime=new Intl.DateTimeFormat('zh-CN',{timeZone:'Asia/Shanghai',hour:'2-digit',minute:'2-digit',hourCycle:'h23'})

    function activityOutcome(task){
      const actions=activityActions(task),report=task.report,state=task.display_status??task.status
      const sent=actions.some(action=>action.status==='confirmed')||(report?.confirmed_actions??0)>0
      const waiting=actions.some(action=>ACTION_PENDING.has(action.status))||(report?.pending_actions??0)>0
      const issue=actions.find(action=>ACTIVITY_ISSUES.has(action.status))
      const hasUnknown=(report?.unknown_actions??0)>0
      const incomingUnresolved=report?.incoming_unresolved===true
      const issues=incomingUnresolved||!!issue||hasUnknown||ACTIVITY_ISSUES.has(state)||Boolean(report?.finish_note&&busyTask(task)===false)
      const pending=waiting||ACTION_PENDING.has(state)||state==='running'
      const label=issues&&sent?'部分完成':incomingUnresolved?'有来信未完成':issue?({unknown:'结果待核对',blocked:'发送受限',failed:'发送失败'})[issue.status]:
        hasUnknown?'结果待核对':
        issues&&report?.finish_note&&!ACTIVITY_ISSUES.has(state)?'处理未完成':
        waiting?(actions.some(action=>action.status==='submitting')?'正在发送':actions.every(action=>action.status==='draft')&&actions.length?'待确认':'待发送'):
        sent?'已发送':taskState(task)
      return {sent,pending,issues,label,tone:issues?'warning':pending?'pending':sent||['completed','done'].includes(state)?'success':'neutral'}
    }

    function activityTypeMatches(task,type){
      if(!type)return true
      if(type==='reply')return activityActions(task).some(action=>/^(?:tieba\.(?:reply|message)|bilibili\.(?:comment|reply)|qq\.send)$/u.test(action.kind??''))||
        task.execution!=='publication'&&['activity.incoming','activity.chat'].includes(task.kind)
      if(type==='post')return activityActions(task).some(action=>['tieba.post','bilibili.dynamic'].includes(action.kind))
      return task.kind===type
    }

    function activitySearchText(task){
      const report=task.report
      return foldActivityText([NAMES[task.platform]??task.platform,taskTitle(task),report?.summary,report?.reason_detail,
        ...activityActions(task).flatMap(action=>[action.label,action.destination,action.text??action.text_preview,action.url,action.detail]),
        ...(report?.sources??[]).flatMap(source=>[source.destination,source.text,source.url])].filter(Boolean).join(' '))
    }

    function RecentEvent({task,outcome=activityOutcome(task),view='all',terms=[],replyLearning}){
      const report=task.report,actions=activityActions(task),sources=report?.sources??[]
      const matchesView=action=>view==='sent'?action.status==='confirmed':view==='pending'?ACTION_PENDING.has(action.status):view==='issues'?ACTIVITY_ISSUES.has(action.status):true
      const primary=actions.find(action=>matchesView(action)&&terms.length&&terms.every(term=>foldActivityText([action.text,action.text_preview,action.destination,action.url].join(' ')).includes(term)))??
        actions.find(matchesView)??actions[0]
      const link=resultUrl(primary?.url??sources[0]?.url)
      const at=task.updated_at??task.created_at,time=Number.isFinite(at)?activityTime.format(at):''
      const detail=report?.reason_detail||report?.finish_note||(task.reason&&!['completed','ready','running','leased','peak','valley'].includes(task.reason)?taskReason(task.reason):'')
      const preview=primary?.text_preview||sources[0]?.text||report?.summary
      const destination=primary?.destination??sources[0]?.destination??''
      const stamps=[report?.started_at?['开始',report.started_at]:null,report?.finished_at?['结束',report.finished_at]:null].filter(Boolean)
      const seconds=stamps.length===2&&report.finished_at>=report.started_at?Math.round((report.finished_at-report.started_at)/1000):null
      const elapsed=seconds===null?'':seconds<60?'耗时 '+seconds+' 秒':'耗时 '+Math.floor(seconds/60)+' 分 '+seconds%60+' 秒'
      return h('article',{className:'oj3-note oj3-task-card'},
        h('header',{className:'oj3-activity-row-header'},
          h('div',{className:'oj3-inline'},h('span',{className:'oj3-activity-platform'},NAMES[task.platform]??task.platform??'系统'),h('strong',null,primary?.label??taskTitle(task))),
          h('div',{className:'oj3-inline'},h('time',{className:'oj3-task-meta'},time),h('span',{className:'oj3-badge oj3-activity-state','data-tone':outcome.tone},outcome.label))),
        preview?h('p',{className:'oj3-activity-preview'},preview):null,
        h('div',{className:'oj3-activity-row-footer'},
          h('span',{className:'oj3-task-meta'},[destination,taskTrigger(task),replyFeedbackLabel(primary)].filter(Boolean).join(' · ')),
          h('div',{className:'oj3-inline'},replyLearningControl(primary,replyLearning),
            link?h('a',{className:'oj3-result-link',href:link,target:'_blank',rel:'noopener noreferrer'},primary?'查看原帖':'打开来源'):null)),
        h('details',{className:'oj3-details'},h('summary',null,'查看详情'),
          report?.summary?hint(report.summary):null,
          detail?hint(detail):null,
          task.kind==='activity.explore'||busyTask(task)?h(TaskProgress,{task}):null,
          actions.map(action=>h(TaskAction,{key:action.id,action,replyLearning:action===primary?undefined:replyLearning})),
          report?.actions_total>actions.length?hint('共 '+report.actions_total+' 项操作，已显示 '+actions.length+' 项。'):null,
          sources.length?h('details',null,h('summary',null,'来信与来源'),sources.map(source=>h('div',{key:source.id,className:'oj3-recent-source'},
            h('div',{className:'oj3-inline'},h('strong',null,source.destination),resultUrl(source.url)?h('a',{href:source.url,target:'_blank',rel:'noopener noreferrer',className:'oj3-result-link'},'打开来源'):null),
            source.text?h('p',null,source.text+(source.truncated?'…':'')):null))):null,
          ...stamps.map(([label,timestamp])=>h('div',{key:label},hint(label+' '+dateText(timestamp)))),
          elapsed?hint(elapsed):null,
          report?.model_usage_known&&task.execution==='model'?hint('用量 '+printable(report.model_tokens)+' Token'):null,
          task.next_eligible_at?hint('预计开始 '+dateText(task.next_eligible_at)):null,
          (report?.notes??[]).map((text,index)=>h('div',{key:index},hint(text)))))
    }

    function TaskList({activity,platform,onRefresh,replyLearning,readError}){
      const [filter,setFilter]=React.useState(platform??''),[view,setView]=React.useState('all')
      const [type,setType]=React.useState(''),[query,setQuery]=React.useState(''),[shown,setShown]=React.useState(12)
      if(!Array.isArray(activity?.tasks)||readError&&!activity.tasks.length){
        return h('div',{className:'oj3-inline',role:'status'},readError?'活动记录尚未加载。':'正在读取最近活动…',
          readError&&onRefresh?button('刷新',onRefresh):null)
      }
      const terms=foldActivityText(query).trim().split(/\s+/).filter(Boolean)
      const events=listedTasks(activity,platform||filter).filter(task=>{
        if(!activityTypeMatches(task,type))return false
        if(!terms.length)return true
        const searchable=activitySearchText(task)
        return terms.every(term=>searchable.includes(term))
      }).map(task=>({task,outcome:activityOutcome(task)}))
      const visible=events.filter(event=>view==='all'||event.outcome[view]),groups=new Map()
      for(const entry of visible.slice(0,shown)){
        const at=entry.task.updated_at??entry.task.created_at,day=Number.isFinite(at)?activityDay.format(at):'时间未知'
        if(!groups.has(day))groups.set(day,[])
        groups.get(day).push(entry)
      }
      const set=(setter,value)=>{setter(value);setShown(12)}
      const options=items=>items.map(([value,label])=>h('option',{key:value,value},label))
      return h(React.Fragment,null,
        readError?hint('以下是上次读取的活动。'):null,
        h('div',{className:'oj3-activity-toolbar'},
          h('input',{className:'oj3-field oj3-activity-search',type:'search','aria-label':'搜索活动',placeholder:'搜回复内容、吧名或帖子链接',value:query,maxLength:160,onChange:event=>set(setQuery,event.target.value)}),
          !platform?h('select',{className:'oj3-field','aria-label':'任务平台',value:filter,onChange:event=>set(setFilter,event.target.value)},options([['','全部平台'],['tieba','贴吧'],['bilibili','B站'],['qq','QQ'],['system','系统']])):null,
          h('select',{className:'oj3-field','aria-label':'活动类型',value:type,onChange:event=>set(setType,event.target.value)},options([['','全部类型'],['reply','回复和聊天'],['post','发帖和动态'],['activity.explore','浏览'],['activity.maintenance','整理']])),
          onRefresh?button('刷新',onRefresh):null),
        h('div',{className:'oj3-activity-filters','aria-label':'按处理结果筛选'},
          ACTIVITY_VIEWS.map(([value,label])=>h('button',{key:value,type:'button',className:'oj3-btn','aria-pressed':view===value,onClick:()=>set(setView,value)},label,h('span',null,events.filter(event=>value==='all'||event.outcome[value]).length))),
          query||filter||type||view!=='all'?button('清除筛选',()=>{setQuery('');setFilter(platform??'');setType('');setView('all');setShown(12)}):null),
        groups.size?[...groups].map(([day,entries])=>h('section',{key:day,className:'oj3-activity-day'},h('h4',null,day),
          entries.map(({task,outcome})=>h(RecentEvent,{key:task.id,task,outcome,view,terms,replyLearning})))):h('div',{className:'oj3-empty'},query||filter||type||view!=='all'?'没有符合筛选条件的活动。':'暂时没有活动记录。'),
        visible.length>shown?button('显示更多（还有 '+(visible.length-shown)+' 条）',()=>setShown(old=>old+12)):null,
        activity?.total_tasks>tasksOf(activity).length?hint('搜索范围为已加载的最近活动，旧记录可按日查看。'):null)
    }

    const workflowTracePlatforms={'':'全部平台',qq:NAMES.qq,bilibili:NAMES.bilibili,tieba:NAMES.tieba,harness:'主对话'}
    const workflowTraceSources={incoming:'来信',activity:'自主活动',manual:'手动操作',wake:'计划唤醒',task_result:'任务结果',
      tool_result:'工具结果',local_turn:'主人来信',public_snapshot:'已读帖文'}
    const workflowTraceScopes={public:'公开来源',conversation:'会话内来源',owner:'仅主人可见'}
    const workflowTraceDecisions={read:'只读取',silence:'保持沉默',reply:'回复',refuse:'拒绝请求',act:'执行操作',
      wake:'安排唤醒',build_tool:'准备工具',use_tool:'使用工具',stop:'停止'}
    const workflowTraceContinuations={pending:'等待续接',ready:'等待续接',claimed:'准备续接',dispatched:'已提交续接',
      completed:'续接已投递',failed:'续接失败',dropped:'续接已停止',unknown:'续接结果未知'}
    const workflowTraceLocalStates={received:'已收到，结束状态待核对',completed:'回合已结束',blocked:'回合受限',
      aborted:'回合已中止',failed:'回合失败',incomplete:'达到输出上限',unknown:'回合结果待核对'}
    const workflowTraceDeliveryKinds={'qq.send':'QQ 消息','tieba.reply':'贴吧回复','tieba.post':'贴吧发帖','tieba.message':'贴吧私信',
      'bilibili.comment':'B 站评论','bilibili.reply':'B 站回复','bilibili.dynamic':'B 站动态','bilibili.share':'B 站分享'}
    const workflowTraceDeliveryStates={not_started:'发送未开始',draft:'待确认发送',queued:'等待发送',leased:'准备发送',
      submitting:'正在提交发送',submitted:'已提交 · 等待平台回执',blocked:'发送受限',cancelled:'发送已取消',
      expired:'发送已过期',unknown:'发送结果未知'}
    const traceLabel=(labels,key,fallback)=>typeof key==='string'&&Object.hasOwn(labels,key)?labels[key]:fallback
    const traceTime=value=>typeof value==='number'||typeof value==='string'?dateText(value):''
    const validTraceCursor=value=>typeof value==='string'&&/^event:[a-f0-9]{64}$/.test(value)
    function workflowDeliveryState(delivery){
      if(delivery?.status==='confirmed'){
        if(delivery.visibility==='public')return '已确认发送 · 平台标记公开可见'
        if(isTiebaPublication(delivery.kind)&&['not_public','pending'].includes(delivery.visibility))return '已确认发送 · 公开可见性待核验'
        if(delivery.visibility==='not_public')return '平台已受理 · 标记不可见'
        if(delivery.visibility==='pending')return '平台已受理 · 公开可见性待核验'
        return '已确认发送'
      }
      return traceLabel(workflowTraceDeliveryStates,delivery?.status,'发送状态待核对')
    }
    function WorkflowTraceRow({item}){
      const decision=item.decision,continuation=item.continuation,deliveries=item.deliveries
      const localTurn=item.source==='local_turn'?item.local_turn:null
      const platform=traceLabel(workflowTracePlatforms,item.platform||null,'平台未知')
      const source=traceLabel(workflowTraceSources,item.source,'来源未知'),scope=traceLabel(workflowTraceScopes,item.scope,'范围未知')
      const revision=Number.isSafeInteger(decision?.revision)&&decision.revision>0?'版本 '+decision.revision:''
      const missingDraft=item.reply_draft_missing===true&&['reply','refuse'].includes(decision?.kind)
      const snapshot=item.source==='public_snapshot'
      const details=(label,parts)=>h('div',{className:'oj3-inline'},h('strong',null,label),hint(parts.filter(Boolean).join(' · ')))
      return h('article',{className:'oj3-note oj3-task-card'},
        h('header',{className:'oj3-inline'},h('h4',null,platform+' · '+source),h('span',{className:'oj3-badge'},scope),hint(traceTime(item.received_at)||'接收时间未知')),
        snapshot?null:details('决定',[decision?traceLabel(workflowTraceDecisions,decision.kind,'决定待核对'):
          localTurn?'未记录结构化决定':'尚未作出决定',revision,traceTime(decision?.at)]),
        localTurn?details('本地回合',[traceLabel(workflowTraceLocalStates,localTurn.status,'回合结果待核对'),
          localTurn.output_committed===true?'回复已写入本地会话':localTurn.status==='received'?null:'本地可见回复未核验',
          localTurn.status!=='received'?traceTime(localTurn.at):null]):null,
        continuation?details('续接',[traceLabel(workflowTraceContinuations,continuation.status,'续接状态待核对'),traceTime(continuation.updated_at),
          continuation.outcome?traceLabel(workflowTraceLocalStates,continuation.outcome.status,'回合结果待核对'):
            continuation.status==='completed'?'回合结果待核对':null,traceTime(continuation.outcome?.at),
          continuation.decision?traceLabel(workflowTraceDecisions,continuation.decision,'续接决定待核对'):null]):null,
        missingDraft?h('div',{className:'oj3-inline'},h('span',{className:'oj3-badge oj3-activity-state','data-tone':'warning'},'回复稿待核对'),
          hint('模型回合已结束，尚未找到已核验的待发稿。')):null,
        Array.isArray(deliveries)&&deliveries.length?h('ul',null,deliveries.map((delivery,index)=>h('li',{key:index},
          details(traceLabel(workflowTraceDeliveryKinds,delivery?.kind,'发送'),[workflowDeliveryState(delivery),traceTime(delivery?.at)])))):
          missingDraft||snapshot||item.platform==='harness'?null:details('发送',[Array.isArray(deliveries)?'发送未开始':'发送状态待核对']))
    }
    function WorkflowTrace({fetcher}){
      const [request,setRequest]=React.useState({platform:'',cursor:null})
      const [result,setResult]=React.useState(null),[loading,setLoading]=React.useState(true),[error,setError]=React.useState('')
      const latest=React.useRef(request)
      function load(platform,cursor=null){
        if(!Object.hasOwn(workflowTracePlatforms,platform))return
        if(platform!==latest.current.platform)setResult(null)
        const next={platform,cursor}
        latest.current=next
        setLoading(true);setError('');setRequest(next)
      }
      React.useEffect(()=>{
        let active=true
        const current=()=>active&&latest.current===request
        const controller=typeof AbortController==='function'?new AbortController():undefined
        const params=new URLSearchParams({limit:'20'})
        if(request.platform)params.set('platform',request.platform)
        if(request.cursor)params.set('cursor',request.cursor)
        apiRequest('/workflow-trace?'+params,undefined,{fetcher,signal:controller?.signal}).then(data=>{
          if(!current())return
          if(!Array.isArray(data.items)||!data.items.every(item=>validTraceCursor(item?.id))||
            !(data.next_cursor===null||validTraceCursor(data.next_cursor)))throw Error('invalid trace response')
          setResult(previous=>{
            const items=new Map((request.cursor?previous?.items??[]:[]).map(item=>[item.id,item]))
            for(const item of data.items)items.set(item.id,item)
            return {items:[...items.values()],cursor:data.next_cursor===request.cursor?null:data.next_cursor}
          })
        }).catch(error=>{
          if(current())setError(error.unavailable?'任务追踪暂不可用，可切换平台或刷新重试。':'未能读取任务追踪，可切换平台或刷新重试。')
        }).finally(()=>{if(current())setLoading(false)})
        return()=>{active=false;controller?.abort()}
      },[request,fetcher])
      return card('任务追踪',null,
        h('div',{className:'oj3-activity-toolbar'},
          h('select',{className:'oj3-field','aria-label':'追踪平台',value:request.platform,onChange:event=>load(event.target.value)},
            Object.entries(workflowTracePlatforms).map(([value,label])=>h('option',{key:value,value},label))),
          button('刷新追踪',()=>load(request.platform))),
        error?note(error,true):null,
        loading?note('正在读取任务追踪…'):null,
        result?.items.length?h('div',{className:'oj3-stack','aria-busy':loading},result.items.map(item=>h(WorkflowTraceRow,{key:item.id,item}))):
          result&&!loading&&!error?h('div',{className:'oj3-empty'},'没有符合条件的任务。'):null,
        result?.cursor?button('加载更早的任务',()=>load(request.platform,result.cursor),loading):null)
    }
    async function requestManualRound(platform, {readLimit,replyLimit,bar}, fetcher) {
      const limits = {}
      if(String(readLimit).trim())limits.read_per_round=decodeField(num('read_per_round','仅本轮浏览数量','',{min:1,max:30}),readLimit)
      if(String(replyLimit).trim())limits.reply_per_round=decodeField(num('reply_per_round','仅本轮最多评论数','',{min:0,max:platform==='tieba'?100:30}),replyLimit)
      const result=await apiRequest('/rounds',{platform,...limits,...(platform==='tieba'&&bar.trim()?{bar:bar.trim()}: {})},{fetcher})
      if(!result.task?.id||!result.task.status)throw new Error('接口未返回有效任务，尚未确认排队')
      return result.task
    }

    function PlatformRoundDock({sessionId}) {
      const platform=/^companion-platform-(tieba|bilibili)-[0-9a-f]{16}$/.exec(sessionId??'')?.[1]
      return platform?h(PlatformRoundForm,{platform}):null
    }

    function PlatformRoundForm({platform,fetcher}) {
      const [busy,setBusy]=React.useState(false),[status,setStatus]=React.useState('')
      const gate=React.useRef(createOperationGate()),alive=useAlive()
      async function submit(event) {
        event.preventDefault()
        if (gate.current.busy('round')) return
        const {bar,readLimit,replyLimit}=event.currentTarget.elements
        setBusy(true);setStatus('')
        try {
          const task=await gate.current.run('round',()=>requestManualRound(platform,{
            bar:bar?.value??'',readLimit:readLimit.value,replyLimit:replyLimit.value,
          },fetcher))
          if(alive.current)setStatus(taskState(task))
        } catch(error) {
          if(alive.current)setStatus(error.message)
        } finally {
          if(alive.current)setBusy(false)
        }
      }
      return h('details',{className:'oj3-platform-round-dock'},h('summary',null,'刷一轮'+NAMES[platform]),
        h('form',{onSubmit:submit},
          platform==='tieba'?h('label',null,'吧名',h('input',{name:'bar',placeholder:'常逛的吧',disabled:busy})):null,
          h('label',null,'浏览数量',h('input',{name:'readLimit',type:'number',min:1,max:30,placeholder:'默认',disabled:busy})),
          h('label',null,'最多回复',h('input',{name:'replyLimit',type:'number',min:0,max:30,placeholder:'默认',disabled:busy})),
          h('button',{type:'submit',className:'oj3-btn',disabled:busy},busy?'提交中…':platform==='tieba'?'开始刷帖':'开始刷视频')),
        status?h('div',{role:'status'},status):null)
    }

    function ManualRound({platform,activity,capabilities,onActivity,fetcher,fixedWindow=false}){
      const [readLimit,setReadLimit]=React.useState(''),[replyLimit,setReplyLimit]=React.useState(''),[bar,setBar]=React.useState('')
      const [busy,setBusy]=React.useState(false),[notice,setNotice]=React.useState(null),[localTask,setLocalTask]=React.useState(null),gate=React.useRef(createOperationGate()),alive=useAlive()
      const rounds=tasksOf(activity).filter(task=>task.platform===platform&&task.kind==='activity.explore'&&task.execution==='model'),local=localTask?(rounds.find(task=>task.id===localTask.id)??localTask):null,running=rounds.find(task=>['leased','running'].includes(task.status)),manualQueued=rounds.find(task=>task.status==='queued'&&task.trigger==='manual'),autonomous=rounds.find(task=>task.status==='queued'&&task.trigger==='autonomous'),active=running??manualQueued??(busyTask(local)?local:null)??autonomous,current=running??manualQueued??local??rounds.find(task=>task.trigger==='manual')??autonomous
      const promotable=active?.status==='queued'&&(active.trigger??active.metadata?.trigger)==='autonomous',occupied=busyTask(active)&&!promotable
      const blocked=(activity?.blocks??[]).find(row=>row.platform===platform),available=capabilities?.rounds?.[platform]!==false
      async function run(){if(gate.current.busy('round')||occupied)return;setBusy(true);setNotice(null)
        try{await gate.current.run('round',async()=>{const task=await requestManualRound(platform,{readLimit,replyLimit,bar},fetcher);if(alive.current){setLocalTask(task);await onActivity?.()}})}catch(error){if(alive.current)setNotice({text:error.message,error:true})}finally{if(alive.current)setBusy(false)}}
      const roundLimits=current?.round_limits??current?.target?.round_limits
      return card('手动刷一轮',fixedWindow?'到置顶的「'+NAMES[platform]+'」会话查看本轮进度和结果。':null,
        h('details',null,h('summary',null,'只调整这一次'),hint('留空使用默认数量。'),platform==='tieba'?h(Field,{field:f('bar','指定贴吧','text','留空时从常逛的吧选择。指定的吧需要在允许名单里才能开新帖。'),value:bar,onChange:setBar,disabled:busy||occupied}):null,h(Field,{field:num('read_per_round','仅本轮浏览数量','1—30',{min:1,max:30}),value:readLimit,onChange:setReadLimit,disabled:busy||occupied}),h(Field,{field:num('reply_per_round','仅本轮最多评论数',platform==='tieba'?'0 表示不回帖。发新帖按吧名和发帖权限判断。':'0 表示只浏览。',{min:0,max:platform==='tieba'?100:30}),value:replyLimit,onChange:setReplyLimit,disabled:busy||occupied})),
        h('div',{className:'oj3-actions'},button(busy?'正在排队…':occupied?taskState(current):promotable?'现在刷一轮':'刷一轮'+NAMES[platform],run,busy||occupied||!available,true)),
        current?h(TaskProgress,{task:current}):null,roundLimits?hint('本轮：浏览 '+roundLimits.read_per_round+' 条，最多评论 '+roundLimits.reply_per_round+' 条。'):null,!available?note('手动执行接口尚未就绪。'):null,blocked?note('当前限制：'+taskReason(blocked.reason)):null,current?.status==='blocked'?hint(taskReason(current.reason)):null,notice?note(notice.text,notice.error):null)
    }
    const tiebaInboxReasons={disabled:'自动收件已关闭',module_paused:'渠道已暂停',risk_pause:'平台风险暂停',verification_required:'等候平台验证',
      authentication_required:'等候登录',account_changed:'账号变更，等待核对',unavailable:'暂不可用',check_failed:'检查失败',read_failed:'读取失败',invalid_response:'平台响应待核对'}
    const tiebaInboxLane=value=>value&&typeof value.in_flight==='boolean'&&Object.hasOwn(value,'last_poll_at')?value:null
    const healthCount=value=>Number.isSafeInteger(value)&&value>=0?value:null
    const healthTime=value=>Number.isSafeInteger(value)&&value>0&&dateText(value)?value:null
    function TiebaInboxHealth({snapshot}){
      const platforms=snapshot?.overview?.platforms
      const platform=Array.isArray(platforms)?platforms.find(row=>row?.platform==='tieba'):platforms?.tieba
      const replies=tiebaInboxLane(platform?.comment_inbox),mentions=tiebaInboxLane(platform?.mention_inbox)
      if(!replies&&!mentions)return null
      const documentId=snapshot.documents?.settings?.value?.platform_document_ids?.tieba??'tieba'
      const enabled=snapshot.documents?.[documentId]?.value?.tieba?.comment_inbox?.enabled
      const noteTime=(title,stamp)=>h('div',{className:'oj3-hint'},title+' ',h('time',{dateTime:new Date(stamp).toISOString()},dateText(stamp)))
      return h('div',{className:'oj3-tieba-inbox-health',role:'group','aria-label':'贴吧自动收件检查'},
        [[replies,'普通回复'],[mentions,'@ 提及']].map(([lane,label])=>{
          const checked=healthTime(lane?.checked_at),polledAt=healthTime(lane?.last_poll_at),unresolved=healthCount(lane?.unresolved)
          const reason=Object.hasOwn(tiebaInboxReasons,lane?.reason)?tiebaInboxReasons[lane.reason]:null
          let status='暂无状态',tone='neutral'
          if(lane?.in_flight){status='正在检查';tone='pending'}
          else if(!platformAvailable(snapshot.modules,'tieba'))status='渠道已暂停'
          else if(enabled===false)status='自动收件已关闭'
          else if(lane){
            if(lane.polled===true){status=unresolved>0?'部分通知待核对':'已检查';tone=unresolved>0?'warning':'success'}
            else if(reason){status=reason;tone=['disabled','module_paused'].includes(lane.reason)?'neutral':'warning'}
            else if(lane.polled===false)status='本次未读取'
            else status=checked||polledAt?'已有检查记录':'尚无检查记录'
          }
          const counts=lane?.polled===true?[healthCount(lane.queued)!==null?'入队 '+lane.queued+' 条':null,unresolved>0?'待核对 '+unresolved+' 条':null].filter(Boolean).join(' · '):''
          return h('div',{key:label,className:'oj3-row'},h('div',{className:'oj3-inline'},h('strong',null,label),
            h('span',{className:'oj3-badge oj3-activity-state','data-tone':tone},status)),
            polledAt?noteTime('最近读取',polledAt):null,checked&&checked!==polledAt?noteTime('最近检查',checked):null,hint(counts))
        }))
    }
    function InboxActions({snapshot,onActivity,onSaved,fetcher,platform='bilibili'}){
      const [busy,setBusy]=React.useState({}),[notices,setNotices]=React.useState({}),gate=React.useRef(createOperationGate()),alive=useAlive(),available=snapshot?.capabilities?.platform_actions?.[platform]??{}
      async function run(operation){if(gate.current.busy(operation))return;setBusy(old=>({...old,[operation]:true}));setNotices(old=>({...old,[operation]:null}));try{await gate.current.run(operation,async()=>{const result=await apiRequest('/platforms/'+platform+'/'+operation,{}, {fetcher});if(alive.current){setNotices(old=>({...old,[operation]:{text:operation==='check-private'?'待回复 '+(result.observed??0)+' 个对话，新消息 '+(result.queued??0)+' 条。':operation==='reconcile-today'?'今天核对 '+result.today+' 条，新增 '+result.queued+' 条，已回复 '+result.already_replied+' 条，待处理 '+result.pending+' 条，发送待确认 '+result.unknown_write+' 条，未找到 '+result.unresolved+' 条。'+(result.scan_complete?'':'还有内容未查完。'):(result.seeded?'已跳过旧回复。':'新回复：')+(result.queued??0)+' 条，待确认 '+(result.unresolved??0)+' 条。'}}));await onActivity?.();await onSaved?.()}})}catch(error){if(alive.current)setNotices(old=>({...old,[operation]:{text:error.message,error:true}}))}finally{if(alive.current)setBusy(old=>({...old,[operation]:false}))}}
      return card(platform==='tieba'?'消息回复':'消息回复',null,h('div',{className:'oj3-actions'},button(busy['check-inbox']?'正在检查评论…':'检查新回复',()=>run('check-inbox'),busy['check-inbox']||!available.check_inbox),platform==='tieba'?button(busy['check-private']?'正在检查私信…':'检查并回复私信',()=>run('check-private'),busy['check-private']||!available.check_private):button(busy['reconcile-today']?'正在补查…':'补回今天的评论',()=>run('reconcile-today'),busy['reconcile-today']||!available.reconcile_today,true)),Object.entries(busy).filter(([,value])=>value).map(([key])=>h(ProgressBar,{key,label:key==='check-inbox'?'检查新评论':key==='check-private'?'检查私信':'核对今日回复',active:true})),Object.entries(notices).filter(([,value])=>value).map(([key,value])=>h('div',{key},note(value.text,value.error))))
    }
    function AccountBinding({platform,snapshot,onSaved,fetcher,readFailed=false}){
      const state=Array.isArray(snapshot.overview?.platforms)?snapshot.overview.platforms.find(row=>row.platform===platform):snapshot.overview?.platforms?.[platform]
      const [login,setLogin]=React.useState(null),[busy,setBusy]=React.useState(false),[notice,setNotice]=React.useState(null),gate=React.useRef(createOperationGate()),cookie=React.useRef(null),alive=useAlive()
      const [selectedProvider,setQQProvider]=React.useState(null)
      const qqProvider=selectedProvider??state?.transport?.provider??snapshot.documents?.qq?.value?.qq?.transport?.provider??'onebot'
      React.useEffect(()=>()=>{if(cookie.current)cookie.current.value=''},[])
      const available=snapshot.capabilities?.authentication?.[platform]!==false
      async function operation(type,groupId){if(gate.current.busy('login'))return;setBusy(true);setNotice(null);try{await gate.current.run('login',async()=>{const result=await apiRequest('/platforms/'+platform+'/login',{operation:type,...(login?.login_id?{login_id:login.login_id}:{}),...(platform==='qq'?{provider:qqProvider}:{}),...(groupId?{group_id:groupId}:{})},{fetcher});if(!['waiting','confirmed','expired','cancelled','check_ended'].includes(result.status))throw new Error('登录接口未返回有效状态');if(alive.current){setLogin(result);if(result.status==='confirmed'){if(groupId)setNotice({text:'已允许这个群'});await onSaved?.()}}})}catch(error){if(alive.current)setNotice({text:error.message,error:true})}finally{if(alive.current)setBusy(false)}}
      React.useEffect(()=>{
        if(platform!=='qq'||login?.status!=='waiting'||!login.login_id||busy||notice?.error)return
        const timer=window.setTimeout(()=>void operation('poll'),1800)
        return ()=>window.clearTimeout(timer)
      },[platform,login,busy,notice?.error])
      const image=typeof login?.qr_url==='string'&&(/^(?:data:image\/(?:png|jpeg|webp);base64,|\/api\/)/.test(login.qr_url))?login.qr_url:''
      const loginLink=login?.qr_link??login?.qr_url
      const link=typeof loginLink==='string'&&/^https:\/\//.test(loginLink)?loginLink:''
      const napcatPage=typeof login?.login_page==='string'&&/^https?:\/\//.test(login.login_page)?login.login_page:''
      async function importCookie(){
        if(gate.current.busy('login')||!available)return
        const value=cookie.current?.value??'';if(cookie.current)cookie.current.value=''
        if(!value.trim()){setNotice({text:'请粘贴登录信息（Cookie）',error:true});return}
        setBusy(true);setNotice(null)
        try{await gate.current.run('login',async()=>{const result=await apiRequest('/platforms/tieba/credentials',{cookie_header:value},{fetcher});if(result.status!=='confirmed'||!result.account?.uid)throw new Error('官方尚未确认绑定，原账号保持不变');if(alive.current){setLogin(result);setNotice({text:'登录信息已更新'+(result.account.name?'：'+result.account.name:'')});await onSaved?.()}})}catch(error){if(alive.current)setNotice({text:error.message,error:true})}finally{if(cookie.current)cookie.current.value='';if(alive.current)setBusy(false)}
      }
      async function resumeTieba(){if(gate.current.busy('login')||!available)return;setBusy(true);setNotice(null);try{await gate.current.run('login',async()=>{const result=await apiRequest('/platforms/tieba/resume',{official_check_completed:true},{fetcher});if(result.resumed!==true||result.old_actions_replayed!==false)throw new Error('官方状态尚未确认恢复');if(alive.current){setNotice({text:'已恢复使用'});await onSaved?.()}})}catch(error){if(alive.current)setNotice({text:error.message,error:true})}finally{if(alive.current)setBusy(false)}}
      async function inspectTieba(){if(gate.current.busy('login'))return;setBusy(true);setNotice(null);try{await gate.current.run('login',async()=>{const result=await apiRequest('/platforms/tieba/inspect-page',{}, {fetcher});if(alive.current){setNotice({text:result.readable?'贴吧网页正常':'贴吧网页暂时打不开',details:'HTTP '+result.http_status+' · 读取到 '+result.thread_count+' 条帖子。'+(result.detail??result.title??''),error:!result.readable});await onSaved?.()}})}catch(error){if(alive.current)setNotice({text:error.message,error:true})}finally{if(alive.current)setBusy(false)}}
      async function openTiebaVideoBrowser(){
        if(gate.current.busy('login'))return
        setBusy(true);setNotice(null)
        try{await gate.current.run('login',async()=>{
          const result=await apiRequest('/platforms/tieba/open-video-browser',{},{fetcher})
          if(result.opened!==true)throw new Error('视频发布浏览器还未打开')
          if(alive.current)setNotice({text:'在新打开的贴吧网页登录与欧鲸鲸绑定相同的账号。'})
        })}catch(error){if(alive.current)setNotice({text:error.message,error:true})}finally{if(alive.current)setBusy(false)}
      }
      const summary=snapshot.home_summary?.platforms?.[platform]
      const display=state??(summary?.status==='pending'?null:summary)
      const connected=display?.authenticated===true||display?.connected===true
      const attention=['verification_required','account_offline','account_mismatch','quota_exhausted','paused','inbox_error','inbox_partial'].includes(display?.status??display?.login_state)
      const name=login?.account?.name??state?.account?.name??state?.account?.nickname??''
      let status=platformLabel(display)
      if(connected&&!attention)status=platform==='qq'?'已连接':'已登录'
      if(snapshot.deferred&&!state){
        const progress=readFailed?'状态更新失败':'正在读取账号状态…'
        status=display?status+' · '+progress:progress
      }
      const heading=h('div',{className:'oj3-account-top'},h('div',{className:'oj3-account-status'},h('span',{className:'oj3-dot'+(attention?' oj3-dot-attention':connected?' oj3-dot-ready':''),'aria-hidden':true}),status),name?h('span',{className:'oj3-account-name'},name):null)
      const message=notice?h(React.Fragment,null,note(notice.text,notice.error),notice.details?h('details',{className:'oj3-details'},h('summary',null,'查看详细结果'),h('div',{className:'oj3-pre'},notice.details)):null):null
      if(platform==='qq'){
        const groups=state?.official_groups??[],official=state?.transport?.provider==='official',waiting=login?.status==='waiting'
        return card('QQ 账号',null,heading,
          h('label',{className:'oj3-label'},'账号类型',h('select',{className:'oj3-field',value:qqProvider,disabled:busy||waiting,onChange:event=>{setQQProvider(event.target.value);setLogin(null)}},h('option',{value:'onebot'},'普通 QQ 账号'),h('option',{value:'official'},'腾讯官方 QQ 机器人'))),
          h('div',{className:'oj3-actions'},button('登录 QQ',()=>operation('start'),busy||waiting||!available),waiting?button('取消',()=>operation('cancel'),busy):null),
          image?h('img',{src:image,alt:'官方 QQ 机器人绑定二维码',className:'oj3-qr',referrerPolicy:'no-referrer'}):null,
          link?h('a',{href:link,target:'_blank',rel:'noreferrer noopener'},'打开扫码页面'):null,
          napcatPage?h('a',{href:napcatPage,target:'_blank',rel:'noreferrer noopener'},'打开 NapCat 登录页'):null,
          waiting?note(login.message??'请使用手机 QQ 扫码并确认授权。'):
            login?.status==='check_ended'?note(login.message??'本机连接检查已结束。'):
              login?.status==='expired'?note('登录已过期，请重新扫码。'):null,
          official?h('details',{className:'oj3-details'},h('summary',null,'官方机器人群聊'),
            hint('先把机器人添加到群里，在群内 @机器人，再刷新并允许该群。'),
            button('刷新群聊',()=>onSaved?.(),busy),
            groups.length?h('ul',null,groups.map(group=>h('li',{key:group.id},'群聊 '+group.id+' ',group.allowed?'已允许':button('允许该群',()=>operation('allow_group',group.id),busy||waiting)))):null):null,
          state?.last_error?note(state.last_error,true):null,message)
      }
      if(platform==='tieba')return card('贴吧账号',null,heading,
        !available?note('登录操作暂不可用。'):null,
        h('details',{className:'oj3-account-tools',open:state?.credential_configured===false},h('summary',null,'更新登录'),
          h('label',{className:'oj3-label'},'登录信息（Cookie）',h('input',{className:'oj3-field',type:'password',ref:cookie,'aria-label':'登录信息（Cookie）',autoComplete:'new-password',spellCheck:false,maxLength:65536,placeholder:'粘贴Cookie',disabled:busy||!available})),
          h('div',{className:'oj3-actions'},button(busy?'登录中…':'登录贴吧',importCookie,busy||!available,true))),
        snapshot?.capabilities?.platform_actions?.tieba?.direct_video_upload?h('details',{className:'oj3-details'},h('summary',null,'视频发布'),
          hint('使用当前绑定的贴吧账号，通过接口上传 MP4 并提交审核。')):snapshot?.capabilities?.platform_actions?.tieba?.open_video_browser?h('details',{className:'oj3-details'},h('summary',null,'视频发布'),
          hint('首次使用需在专用 Edge 窗口登录同一个贴吧账号。视频帖审核期间可在贴吧网页查看进度。'),
          h('div',{className:'oj3-actions'},button('打开视频发布浏览器',openTiebaVideoBrowser,busy))):null,
        h('details',{className:'oj3-details'},h('summary',null,'登录遇到问题'),state?.reason?hint(state.reason):null,h('div',{className:'oj3-actions'},button('完成验证后恢复',resumeTieba,busy||!available),button('检查贴吧网页',inspectTieba,busy||!snapshot?.capabilities?.platform_actions?.tieba?.inspect_page))),message)
      return card(NAMES[platform]+'账号',null,heading,
        state?.reason?note(state.reason,true):null,
        platform==='bilibili'&&state?.inbox_health?.unresolved?hint('还有 '+state.inbox_health.unresolved+' 条回复待确认。'):null,
        platform==='bilibili'&&state?.read_budget?h('details',{className:'oj3-details'},h('summary',null,'查看状态'),hint('今日读取 '+state.read_budget.daily_used+' / '+state.read_budget.daily_limit),hint('上次检查 '+dateText(state.last_successful_poll_at))):null,
        !available?note('登录操作暂不可用。'):null,
        h('div',{className:'oj3-actions'},button(connected?'重新登录':'登录'+NAMES[platform],()=>operation('start'),busy||!available),login?.status==='waiting'?button('我已扫码',()=>operation('poll'),busy||!login.login_id):null,login?.status==='waiting'?button('取消',()=>operation('cancel'),busy||!login.login_id):null),
        image?h('img',{src:image,alt:NAMES[platform]+'登录二维码',className:'oj3-qr',referrerPolicy:'no-referrer'}):null,link?h('a',{href:link,target:'_blank',rel:'noreferrer noopener'},'打开登录页面'):null,
        login&&login.status!=='confirmed'?note({waiting:'请扫码确认',expired:'二维码过期了，请重新登录',cancelled:'已取消'}[login.status]):null,message)
    }

    function MemorySearch({fetcher}){
      const [query,setQuery]=React.useState(''),[items,setItems]=React.useState([]),[detail,setDetail]=React.useState(null),[busy,setBusy]=React.useState(false),[notice,setNotice]=React.useState(null),seq=React.useRef(0),alive=useAlive()
      async function search(){if(!query.trim())return;const request=++seq.current;setBusy(true);setDetail(null);setNotice(null);try{const result=await apiRequest('/memory/search?query='+encodeURIComponent(query.trim()),undefined,{fetcher});if(!Array.isArray(result.items))throw new Error('检索接口尚未返回有效列表');if(alive.current&&request===seq.current)setItems(result.items)}catch(error){if(alive.current&&request===seq.current)setNotice(error.message)}finally{if(alive.current&&request===seq.current)setBusy(false)}}
      async function read(id,offset=0){const request=++seq.current;setBusy(true);setNotice(null);try{const result=await apiRequest('/memory/read?id='+encodeURIComponent(id)+'&offset='+offset,undefined,{fetcher});if(!result.detail||result.detail.found===false)throw new Error(result.detail?.text??'读取接口尚未返回记忆详情');if(alive.current&&request===seq.current)setDetail({...result.detail,id:result.detail.id??id})}catch(error){if(alive.current&&request===seq.current)setNotice(error.message)}finally{if(alive.current&&request===seq.current)setBusy(false)}}
      return card('找记忆',null,
        h('form',{onSubmit:event=>{event.preventDefault();search()}},h('div',{className:'oj3-inline'},h('input',{className:'oj3-field','aria-label':'记忆关键词',placeholder:'一件事、一个话题或一段经历',value:query,onChange:event=>setQuery(event.target.value),style:{flex:1}}),button(busy?'检索中…':'查找',search,busy||!query.trim(),true))),notice?note(notice,true):null,
        !items.length?hint('输入关键词，查找记住的事。'):h('div',{className:'oj3-stack',style:{marginTop:14}},items.map(item=>h('article',{key:item.id,className:'oj3-note'},h('strong',null,item.title||String(item.summary??item.snippet??item.text??item.content??'一条记忆').slice(0,24)),h('div',{className:'oj3-pre'},item.summary??item.snippet??item.text??item.content??''),button('展开',()=>read(item.id),busy)))),
        detail?h('div',{className:'oj3-note'},h('h4',null,detail.title??'记忆详情'),h('pre',{className:'oj3-pre'},detail.content??detail.text??detail.body??''),hint(({active:'已记住',pending_confirmation:'待确认',archived:'已归档',forgotten:'已忘记'})[detail.status]??''),Number.isSafeInteger(detail.next_offset)&&detail.next_offset>0?button('继续看',()=>read(detail.id,detail.next_offset),busy):null):null)
    }
    function Diary({fetcher}){
      const [kind,setKind]=React.useState('public'),[platform,setPlatform]=React.useState(''),[items,setItems]=React.useState([]),[cursor,setCursor]=React.useState(null),[detail,setDetail]=React.useState(null),[status,setStatus]=React.useState(null),[busy,setBusy]=React.useState(false),[error,setError]=React.useState('')
      const seq=React.useRef(0),view=React.useRef('public:'),alive=useAlive();view.current=kind+':'+platform
      async function load(before){
        const request=++seq.current,current=kind+':'+platform;setBusy(true);setError('')
        try{const result=await apiRequest('/diary?kind='+kind+(platform?'&platform='+encodeURIComponent(platform):'')+(before?'&before='+encodeURIComponent(before):''),undefined,{fetcher});if(!Array.isArray(result.items))throw new Error('日记接口尚未返回有效列表');if(alive.current&&request===seq.current&&view.current===current){setItems(old=>before?[...new Map([...old,...result.items].map(item=>[item.id,item])).values()]:result.items);setCursor(result.next_cursor??null)}}catch(error){if(alive.current&&request===seq.current&&view.current===current)setError(error.message)}finally{if(alive.current&&request===seq.current&&view.current===current)setBusy(false)}
      }
      React.useEffect(()=>{load();apiRequest('/diary/status',undefined,{fetcher}).then(result=>{if(alive.current)setStatus(result)}).catch(error=>{if(alive.current)setError(error.message)})},[kind,platform])
      function change(type,value){seq.current++;setItems([]);setDetail(null);setCursor(null);setError('');if(type==='kind')setKind(value);else setPlatform(value)}
      async function read(id,offset=0){const request=++seq.current,current=kind+':'+platform;setBusy(true);setError('');try{const result=await apiRequest('/memory/read?id='+encodeURIComponent(id)+'&offset='+offset,undefined,{fetcher});if(!result.detail||result.detail.found===false)throw new Error('这条日记暂时无法读取');if(alive.current&&request===seq.current&&view.current===current)setDetail({...result.detail,id:result.detail.id??id})}catch(error){if(alive.current&&request===seq.current&&view.current===current)setError(error.message)}finally{if(alive.current&&request===seq.current&&view.current===current)setBusy(false)}}
      return card('日记',null,
        h('div',{className:'oj3-inline',role:'tablist','aria-label':'日记类型'},['public','private'].map(value=>h('button',{key:value,type:'button',role:'tab','aria-selected':kind===value,className:'oj3-btn'+(kind===value?' oj3-primary':''),onClick:()=>change('kind',value)},value==='public'?'公开日记':'私密日记'))),
        h('div',{className:'oj3-row oj3-form-row'},h('label',{className:'oj3-label',htmlFor:'oj3-diary-platform'},'筛选平台'),h('select',{id:'oj3-diary-platform',className:'oj3-field oj3-control',value:platform,onChange:event=>change('platform',event.target.value)},[['','全部平台'],['bilibili','B站'],['tieba','贴吧'],['qq','QQ'],['harness','主对话']].map(([value,label])=>h('option',{key:value,value},label)))),
        status?.counts?hint('公开 '+printable(status.counts.public)+' 条 · 私密 '+printable(status.counts.private)+' 条'):null,
        status?.enabled===false?note('日记记录当前关闭；已有日记仍可查看。'):null,error?note(error,true):null,
        items.length?h('div',{className:'oj3-stack'},items.map(item=>h('article',{key:item.id,className:'oj3-note'},h('div',{className:'oj3-inline'},h('strong',null,item.title??(NAMES[item.platform]??'日记')),h('span',{className:'oj3-badge'},kind==='public'?'公开':'私密'),hint(item.source_at!==null&&item.source_at!==undefined?dateText(item.source_at):item.diary_date||'时间未记录')),h('div',{className:'oj3-pre'},String(item.text??item.summary??'').slice(0,240)),button('打开日记',()=>read(item.id),busy)))):hint(busy?'正在读取日记…':'还没有日记。'),
        h('div',{className:'oj3-actions'},button('刷新日记',()=>load(),busy),cursor?button('更早的日记',()=>load(cursor),busy):null),
        detail?h('div',{className:'oj3-note'},h('h4',null,'日记原文'),h('pre',{className:'oj3-pre'},detail.text??detail.content??''),Number.isSafeInteger(detail.next_offset)&&detail.next_offset>0?button('继续读',()=>read(detail.id,detail.next_offset),busy):null):null,
        null)
    }
    function LearningItem({item,canManage=false,busy=false,onManage,onRead,onHistory}){
      const value=item.value,content=value.content,versions=[...(value.versions??[])].filter(row=>row.revision<value.revision).sort((a,b)=>b.revision-a.revision)
      const [version,setVersion]=React.useState(()=>String(versions[0]?.revision??'')),status={trial:'可参考',active:'已采用',paused:'已暂停',retired:'已停用'}[value.status]??'状态待核对'
      const privateQQTeaching=value.visibility==='conversation'&&value.source_kind==='owner_teaching'&&value.platform==='qq'&&/^private:[1-9]\d*$/.test(value.conversation_id??'')
      const privacy=privateQQTeaching?'通用用法可跨平台参考，完整资料按原会话权限查看':({public:'公开来源',owner:'仅主人可用',conversation:'仅原会话可用'}[value.visibility]??'可见范围待核对')
      const texts=(label,rows)=>rows?.length?h('div',null,h('strong',null,label+'：'),rows.join('；')):null
      const usable=['trial','active'].includes(value.status)
      return h('article',{className:'oj3-learning-card'},
        h('header',{className:'oj3-inline'},h('h4',null,content.label),h('span',{className:'oj3-badge'},{meme:'梗',phrase:'表达',habit:'习惯'}[value.kind]??'学习项'),h('span',{className:'oj3-badge oj3-learning-status','data-status':value.status},status)),
        h('p',null,content.meaning),content.example_good?h('p',{className:'oj3-learning-example'},h('strong',null,'合适的例子：'),content.example_good):null,
        canManage?h('div',{className:'oj3-actions'},usable?button('暂停使用',()=>onManage(item,'pause'),busy):button('恢复使用',()=>onManage(item,'resume'),busy),
          value.status!=='retired'?button('停用这张卡',()=>onManage(item,'retire'),busy):null):null,
        h('details',{className:'oj3-details'},h('summary',null,'查看用法与记录'),
          texts('适用',content.applies_to),texts('不适用',content.avoid_in),texts('相关话题',content.cues),
          content.example_bad?h('div',null,h('strong',null,'避免这样用：'),content.example_bad):null,
          hint('实际用过 '+printable(value.used)+' 次 · 积极反馈 '+printable(value.positive)+' 次 · 纠正反馈 '+printable(value.negative)+' 次'),
          value.last_offered_at?hint('最近提供给对话：'+dateText(value.last_offered_at)):null,
          onHistory?button('查看应用记录',()=>onHistory(item.id),busy):null,
          h('details',{className:'oj3-details'},h('summary',null,'来源与版本'),hint(privacy+' · 当前版本 '+value.revision),hint(value.source_kind==='public_read'?'来自实际阅读':'来自主人教授'),
            content.source_quotes?.length?content.source_quotes.map((source,index)=>h('div',{key:source.evidence_id+':'+index,className:'oj3-note'},h('div',{className:'oj3-pre'},source.quote),onRead?button('查看来源',()=>onRead(source.evidence_id),busy):null)):hint('没有可展示的来源摘录。'),
            versions.length?versions.map(row=>h('div',{key:row.revision,className:'oj3-row'},h('div',null,h('strong',null,'版本 '+row.revision+' · '+row.content.label),hint(dateText(row.at))),h('div',{className:'oj3-pre'},row.content.meaning))):hint('还没有更早的版本。'),
            canManage&&versions.length?h('div',{className:'oj3-actions'},h('select',{className:'oj3-field oj3-control','aria-label':'回滚版本：'+content.label,value:version,disabled:busy,onChange:event=>setVersion(event.target.value)},versions.map(row=>h('option',{key:row.revision,value:String(row.revision)},'版本 '+row.revision))),button('恢复到所选版本',()=>onManage(item,'rollback',Number(version)),busy||!version)):null)))
    }
    function LearningItems({snapshot,activity,onSaved,onActivity,fetcher}){
      const [items,setItems]=React.useState(null),[summary,setSummary]=React.useState(null),[query,setQuery]=React.useState(''),[status,setStatus]=React.useState(''),[busy,setBusy]=React.useState(false),[working,setWorking]=React.useState({}),[notice,setNotice]=React.useState(null),[detail,setDetail]=React.useState(null),[history,setHistory]=React.useState(null),[taskId,setTaskId]=React.useState('')
      const alive=useAlive(),seq=React.useRef(0),sourceSeq=React.useRef(0),gate=React.useRef(createOperationGate()),capabilities=snapshot.capabilities?.learning??{},pending=taskId&&tasksOf(activity).some(task=>task.id===taskId&&busyTask(task)),globalEnabled=snapshot.documents?.learning?.value.enabled!==false,enabled=globalEnabled&&snapshot.documents?.['learning-loop']?.value.enabled!==false&&summary?.enabled!==false
      async function load(){
        const current=++seq.current;setBusy(true)
        try{const result=await apiRequest('/learning/items?limit=100'+(query.trim()?'&query='+encodeURIComponent(query.trim()):'')+(status?'&status='+status:''),undefined,{fetcher});if(!Array.isArray(result.items))throw new Error('学习接口尚未返回有效列表');if(alive.current&&current===seq.current){setItems(result.items);setSummary(result.summary??null)}}catch(error){if(alive.current&&current===seq.current)setNotice({text:error.message,error:true})}finally{if(alive.current&&current===seq.current)setBusy(false)}
      }
      React.useEffect(()=>{load()},[status,snapshot])
      async function manage(item,operation,version){
        const key='manage:'+item.id;if(gate.current.busy(key))return;setWorking(old=>({...old,[key]:true}));setNotice(null)
        try{await gate.current.run(key,async()=>{await apiRequest('/learning/manage',{id:item.id,operation,expected_revision:item.revision,...(version===undefined?{}:{version})},{fetcher});if(alive.current){setNotice({text:operation==='pause'?'已暂停这项。':operation==='resume'?'已恢复使用。':operation==='retire'?'已停用，来源与记录保留。':'已回滚内容，真实使用与反馈记录保留。'});await load()}})}catch(error){if(alive.current)setNotice({text:error.message+(error.conflict?'；请刷新后核对最新记录。':''),error:true})}finally{if(alive.current)setWorking(old=>({...old,[key]:false}))}
      }
      async function consolidate(){
        if(gate.current.busy('consolidate'))return;setWorking(old=>({...old,consolidate:true}));setNotice(null)
        try{await gate.current.run('consolidate',async()=>{const result=await apiRequest('/learning/consolidate',{}, {fetcher});if(alive.current){setTaskId(result.task?.id??'');setNotice({text:result.queued===false&&result.status==='no_new_sources'?'暂时没有新的可整理来源。':result.task?'已发起整理，完成后刷新这里查看。':result.message??'暂时没有启动整理，请查看最近活动。'});try{await onActivity?.()}catch(error){if(alive.current)setNotice({text:(result.task?'已发起整理，':'')+'任务刷新未完成：'+error.message,error:true})}await load()}})}catch(error){if(alive.current)setNotice({text:error.message,error:true})}finally{if(alive.current)setWorking(old=>({...old,consolidate:false}))}
      }
      function closeDetails(){sourceSeq.current++;setDetail(null);setHistory(null)}
      async function read(id,offset=0,itemId=''){const current=++sourceSeq.current;try{const result=await apiRequest('/memory/read?id='+encodeURIComponent(id)+'&offset='+offset,undefined,{fetcher});if(!result.detail||result.detail.found===false)throw new Error('这条来源暂时无法读取');if(alive.current&&current===sourceSeq.current){setDetail({...result.detail,id,itemId});setHistory(null)}}catch(error){if(alive.current&&current===sourceSeq.current)setNotice({text:error.message,error:true})}}
      async function readHistory(id){const current=++sourceSeq.current;try{const result=await apiRequest('/learning/detail?id='+encodeURIComponent(id)+'&limit=10',undefined,{fetcher});if(!result.item||!Array.isArray(result.usages)||!Array.isArray(result.feedback))throw new Error('应用记录暂时无法读取');if(alive.current&&current===sourceSeq.current){setHistory({...result,itemId:id});setDetail(null)}}catch(error){if(alive.current&&current===sourceSeq.current)setNotice({text:error.message,error:true})}}
      function renderItem(item){
        const historyPanel=history?.itemId===item.id?h('section',{className:'oj3-note'},h('h4',null,'应用记录 · '+history.item.value.content.label),
          history.usages.length?history.usages.map(use=>h('div',{key:use.id,className:'oj3-note'},hint((NAMES[use.platform]??'本机对话')+' · '+dateText(use.at)),h('div',{className:'oj3-pre'},use.excerpt??'原记录仅保留校验值'),hint('来源：'+use.source_ref))):hint('还没有实际应用记录。'),
          history.feedback.length?history.feedback.map((row,index)=>h('div',{key:'feedback:'+index},hint(dateText(row.at)+' · '+({positive:'积极反馈',negative:'负向反馈',correction:'纠正'}[row.polarity]??'反馈')))):hint('还没有明确反馈。'),hint('只展示最近 10 条。'),button('收起记录',closeDetails)):null
        const sourcePanel=detail?.itemId===item.id?h('section',{className:'oj3-note'},h('h4',null,'学习来源'),h('pre',{className:'oj3-pre'},detail.text??detail.content??''),
          h('div',{className:'oj3-actions'},resultUrl(detail.ref)?h('a',{href:resultUrl(detail.ref),target:'_blank',rel:'noreferrer'},'查看原文'):null,Number.isSafeInteger(detail.next_offset)&&detail.next_offset>0?button('继续读取来源',()=>read(detail.id,detail.next_offset,item.id)):null,button('收起来源',closeDetails))):null
        return h(React.Fragment,{key:item.id},h(LearningItem,{key:item.revision,item,canManage:capabilities.manage===true&&enabled,busy:working['manage:'+item.id]===true,onManage:manage,onRead:id=>read(id,0,item.id),onHistory:readHistory}),historyPanel,sourcePanel)
      }
      const usable=item=>['trial','active'].includes(item.value.status)
      const ordered=items&&[...items].sort((a,b)=>Number(usable(b))-Number(usable(a)))
      return card('学习卡','助手在合适的场合参考已学到的用法，反馈用来记录这次用得怎么样。',!enabled?note(globalEnabled?'表达学习当前关闭，已有记录仍可查看。':'学习总开关当前关闭，已有记录仍可查看。'):null,
        h('form',{className:'oj3-learning-toolbar',onSubmit:event=>{event.preventDefault();closeDetails();if(!busy)void load()}},
          h('div',{className:'oj3-learning-query'},h('label',{htmlFor:'oj3-learning-query'},'搜索学习卡'),h('input',{id:'oj3-learning-query',className:'oj3-field',value:query,onChange:event=>setQuery(event.target.value),placeholder:'输入卡名、含义或例句','aria-label':'找学过的表达'})),
          h('div',{className:'oj3-learning-filter'},h('label',{htmlFor:'oj3-learning-status'},'状态'),h('select',{id:'oj3-learning-status',className:'oj3-field',value:status,onChange:event=>{seq.current++;closeDetails();setStatus(event.target.value)},'aria-label':'筛选学习状态'},[['','全部状态'],['active','已采用'],['paused','已暂停'],['retired','已停用']].map(([value,label])=>h('option',{key:value,value},label)))),
          button(busy?'读取中…':'搜索',undefined,busy,false,{type:'submit'})),
        h('div',{className:'oj3-inline'},button(working.consolidate||pending?'正在整理…':'整理学过的内容',consolidate,working.consolidate||pending||!enabled||capabilities.consolidate!==true,true),
          Number.isSafeInteger(summary?.pending_sources)?hint('待整理 '+summary.pending_sources+' 条来源'):null),
        notice?note(notice.text,notice.error):null,h('div',{className:'oj3-divider'}),
        ordered===null?hint(busy?'正在读取学过的内容…':'学习记录暂时无法读取。'):ordered.length?h('div',{className:'oj3-stack'},ordered.map(renderItem)):hint('还没有符合条件的学习项。'),
        ordered?.length===100?hint('当前显示 100 项，可按关键词筛选。'):null)
    }
    function ReplyLearningList({fetcher,onActivity}){
      const [open,setOpen]=React.useState(false),[items,setItems]=React.useState(null),[busy,setBusy]=React.useState(false),[error,setError]=React.useState('')
      const alive=useAlive(),seq=React.useRef(0)
      async function load(){
        const current=++seq.current
        setBusy(true);setError('')
        try{
          const result=await apiRequest('/learning/reply-likes?limit=30',undefined,{fetcher})
          if(!Array.isArray(result.items)||result.items.some(item=>!item||typeof item.action_id!=='string'||!item.action_id||typeof item.text!=='string'))throw Error('点赞列表暂时无法读取')
          if(alive.current&&current===seq.current)setItems(result.items)
        }catch(error){if(alive.current&&current===seq.current)setError(error.message)}
        finally{if(alive.current&&current===seq.current)setBusy(false)}
      }
      React.useEffect(()=>{if(open)load()},[open])
      function changed(actionId,liked){
        if(liked)return
        setItems(rows=>rows?.filter(item=>item.action_id!==actionId)??[])
        load()
        onActivity?.()
      }
      return h('details',{className:'oj3-setting-fold',onToggle:event=>setOpen(event.currentTarget.open)},
        h('summary',null,'已点赞的回复'),
        open?h('div',{className:'oj3-stack'},
          hint('在「最近活动」给回复点赞。公开回复的写法可在其他平台参考，私信、群聊和直播间的回复仅在原会话参考。'),
          error?note(error,true):null,error?button('刷新点赞列表',load,busy):null,
          items?.length?items.map(item=>h('article',{key:item.action_id,className:'oj3-task-result'},
            hint([NAMES[item.platform],dateText(item.liked_at)].filter(Boolean).join(' · ')),
            h('p',{className:'oj3-activity-preview'},item.text),
            h(ReplyLearningButton,{actionId:item.action_id,liked:true,fetcher,onChanged:changed,removeOnly:true}))):
            busy?hint('正在读取点赞列表…'):!error?hint('还没有点赞的回复。'):null):null)
    }
    function TiebaLocalIgnore({document:doc,fetcher,onSaved,readOnly}){
      const [uid,setUid]=React.useState(''),[busy,setBusy]=React.useState(false),[notice,setNotice]=React.useState(null)
      const gate=React.useRef(createOperationGate()),alive=useAlive()
      const ignored=[...new Set((doc?.value?.tieba?.reply_pauses??[]).filter(row=>row.until===8640000000000000).map(row=>row.actor_uid))]
      const disabled=readOnly||busy||!doc
      async function change(actor_uid,operation){
        if(disabled||gate.current.busy('ignore'))return
        setBusy(true);setNotice(null)
        try{
          const result=await gate.current.run('ignore',()=>apiRequest('/tieba/local-ignore',
            {actor_uid,operation,expected_revision:doc.revision},{fetcher}))
          if(!alive.current)return
          await onSaved(result)
          const counts=result.cancelled
          if(operation==='ignore')setUid('')
          setNotice({text:counts?'已在本地忽略 '+actor_uid+'，取消 '+counts.incoming+' 条来信和 '+counts.outgoing+' 条待发互动。':'已解除对 '+actor_uid+' 的本地忽略。'})
        }catch(error){if(alive.current)setNotice({text:error.message,error:true})}
        finally{if(alive.current)setBusy(false)}
      }
      return foldSettings('本地忽略名单',
        hint('忽略该 UID 的评论、艾特和私信，同时取消排队中的互动。仅在插件内生效，不会加入贴吧黑名单。解除后只处理新消息。'),
        h('label',{className:'oj3-form-row'},h('span',null,'贴吧 UID'),h('input',{className:'oj3-field',inputMode:'numeric',maxLength:30,
          value:uid,disabled,placeholder:'填写数字 UID',onChange:event=>setUid(event.target.value.trim())})),
        h('div',{className:'oj3-actions'},button('忽略并取消排队互动',()=>change(uid,'ignore'),disabled||!/^[1-9]\d{0,29}$/.test(uid),true)),
        note(notice?.text,notice?.error),
        !ignored.length?hint('暂无永久忽略的账号'):null,
        ...ignored.map(id=>h('div',{className:'oj3-inline',key:id},h('span',null,'UID '+id),
          button('解除忽略',()=>change(id,'restore'),disabled,false,{'aria-label':'解除忽略 '+id}))))
    }
    function TiebaBlacklist({fetcher}){
      const [state,setState]=React.useState(null),[busy,setBusy]=React.useState(false),[error,setError]=React.useState('')
      const modes={confirm:'需要确认',auto:'自动拉黑',off:'关闭提议'}
      async function request(body){setBusy(true);setError('');try{setState(await apiRequest('/tieba/blacklist',body,{fetcher}))}catch(err){setError(err.message)}finally{setBusy(false)}}
      React.useEffect(()=>{request()},[])
      const entries=state?.items??[]
      const edit=(row,operation)=>request({operation,id:row.id,expected_revision:row.revision})
      const title=row=>({submitting:'正在提交',unknown:'待核对贴吧状态',failed:'待处理'})[row.sync]??(row.status==='pending'?'待确认':'已拉黑')
      return foldSettings('贴吧黑名单',hint('拉黑会加入当前账号在贴吧的黑名单，对关注、互动和私信生效。'),
        h('label',{className:'oj3-form-row'},h('span',null,'拉黑模式'),h('select',{className:'oj3-field',value:state?.mode??'confirm',disabled:busy||!state,onChange:e=>request({operation:'mode',mode:e.target.value})},Object.entries(modes).map(([value,label])=>h('option',{key:value,value},label)))),
        h('div',{className:'oj3-actions'},button('刷新名单',()=>request(),busy)),note(error,true),
        !entries.length&&state?hint('暂无待确认或已拉黑的账号'):null,
        ...entries.map(row=>h('details',{className:'oj3-details',key:row.id,open:row.status==='pending'||undefined},
          h('summary',null,title(row)+' · '+(row.name||'贴吧用户')+'（'+row.actor_uid+'）'),
          h('p',null,row.reason),row.detail?hint(row.detail):null,hint('最近 '+row.interactions.length+' 条互动'),
          row.interactions.map(item=>h('div',{className:'oj3-task-result',key:item.direction+':'+item.post_id+':'+item.source_at},
            hint((item.direction==='out'?'助手回复':'对方发言')+(item.source_at?' · '+new Date(item.source_at).toLocaleString('zh-CN',{timeZone:'Asia/Shanghai'}):'')),h('p',null,item.text),
            item.thread_id?h('a',{href:'https://tieba.baidu.com/p/'+item.thread_id+(item.post_id?'?pid='+item.post_id+'#'+item.post_id:''),target:'_blank',rel:'noreferrer'},'查看原帖'):null)),
          h('div',{className:'oj3-actions'},['unknown','submitting'].includes(row.sync)?button('核对贴吧状态',()=>edit(row,'recheck'),busy):row.status==='pending'?[button('确认拉黑',()=>edit(row,'approve'),busy,true,{key:'approve'}),button('拒绝',()=>edit(row,'reject'),busy,false,{key:'reject'})]:button('解除拉黑',()=>edit(row,'unblock'),busy)))))
    }
    const tiebaModerationPath='/tieba/moderation'
    const moderationModes=[['confirm','需要确认'],['auto','自动处罚']]
    const moderationStatusLabels={submitting:'已提交 · 等待核对',accepted:'贴吧已受理',rejected:'已驳回或被贴吧拒绝',unknown:'结果待核对'}
    const moderationForumStatuses={idle:'尚未查找可管理的贴吧',scanning:'正在核验各吧的吧务身份…',ready:'已核验可管理的贴吧',
      partial:'部分贴吧的身份尚未核验',unavailable:'暂时无法核验吧务身份',login_required:'请先在贴吧设置中绑定账号'}
    const moderationRoleLabels={bar_owner:'吧主',assistant_moderator:'小吧主',moderator_title_unverified:'吧务身份'}
    const forumPostId=value=>typeof value==='string'&&/^[1-9]\d{0,29}$/.test(value)
    const moderationThread=f('thread_id','主题帖 ID','text','填写原帖地址 /p/ 后的数字。',{maxLength:30})
    const moderationPage=num('page','官方恢复列表页码','留空时使用第 1 页。',{min:1})
    const moderationPortrait=f('portrait','目标用户主页标识','text','填写以 tb.1. 开头的主页标识。')
    const moderationTargets={
      portrait:[moderationPortrait,select('days','封禁天数',[['1','1 天'],['3','3 天'],['10','10 天']]),f('reason','封禁原因','text','',{maxLength:120})],
      user:[moderationPortrait,f('user_uid','目标用户 UID','text','',{maxLength:30})],
      thread:[moderationThread],
      reply:[moderationThread,f('post_id','父楼或普通回复 ID'),f('sub_reply_id','楼中楼 ID（如有）')],
      deleted_reply:[moderationThread,f('post_id','待恢复回复 ID'),moderationPage],
      deleted_thread:[moderationThread,moderationPage],
      hidden_thread:[moderationThread,moderationPage],
      section:[moderationThread,f('to_tab_id','目标分区 ID'),f('from_tab_id','原分区 ID（如有）')],
    }
    function moderationRulesValue(document){
      if(document===null)return {text:'',thread_id:'',revision:0}
      if(!Number.isSafeInteger(document?.revision)||!Array.isArray(document.value?.rules))throw Error('未读取到有效的吧规。')
      return {text:document.value.rules.join('\n'),thread_id:document.value.thread_id??'',revision:document.revision}
    }
    function TiebaModerationRules({bar,readOnly,fetcher}){
      const [draft,setDraft]=React.useState(null),[busy,setBusy]=React.useState(false),[feedback,setFeedback]=React.useState(null),[candidates,setCandidates]=React.useState([])
      const alive=useAlive(),gate=React.useRef(createOperationGate()),reads=React.useRef(0),path=tiebaModerationPath+'/rules'
      async function load(signal){
        if(gate.current.busy('rules'))return
        const seq=++reads.current,current=()=>alive.current&&!signal?.aborted&&seq===reads.current
        setBusy(true);setFeedback(null)
        try{
          const {document}=await apiRequest(path+'?bar='+encodeURIComponent(bar),undefined,{fetcher,signal})
          if(current())setDraft(moderationRulesValue(document))
        }catch(error){if(current())setFeedback({message:error.message,error:true})}
        finally{if(current())setBusy(false)}
      }
      React.useEffect(()=>{
        const controller=typeof AbortController==='function'?new AbortController():null
        load(controller?.signal)
        return()=>controller?.abort()
      },[bar,fetcher])
      function update(key,value){setDraft(previous=>({...previous,[key]:value}))}
      function changeRules(body,onSaved){
        if(readOnly||busy||!draft||gate.current.busy('rules'))return
        return gate.current.run('rules',async()=>{
          setBusy(true);setFeedback(null)
          try{const result=await apiRequest(path,body,{fetcher});if(alive.current)onSaved(result)}
          catch(error){if(alive.current)setFeedback({message:error.conflict?'吧规已在别处修改，请刷新后再保存。':error.message,error:true})}
          finally{if(alive.current)setBusy(false)}
        })
      }
      function fetchRules(thread_id=draft?.thread_id?.trim()){
        return changeRules({operation:'fetch',bar,...(thread_id?{thread_id}:{})},result=>{
          setCandidates(Array.isArray(result.candidates)?result.candidates.filter(row=>forumPostId(row?.thread_id)):[])
          if(result.rules&&forumPostId(result.thread_id)){
            setDraft(previous=>({...previous,text:result.rules,thread_id:result.thread_id}))
            setFeedback({message:'已读取「'+result.title+'」，核对后保存。'})
          }else setFeedback({message:result.message??'未找到可读取的吧规。'})
        })
      }
      function save(){
        if(!draft)return
        return changeRules({operation:'save',bar,text:draft.text,thread_id:draft.thread_id.trim(),expected_revision:draft.revision},result=>{
          setDraft(moderationRulesValue(result.document));setCandidates([]);setFeedback({message:'吧规已保存。'})
        })
      }
      const disabled=readOnly||busy||!draft
      return foldSettings(bar+'吧的吧规',
        feedback?note(feedback.message,feedback.error):null,
        !draft&&busy?hint('正在读取吧规…'):null,
        h(Field,{field:f('tieba.moderation.rules.thread','吧规帖号（可选）'),value:draft?.thread_id??'',disabled,onChange:value=>update('thread_id',value)}),
        h('div',{className:'oj3-actions'},button('刷新已保存的吧规',()=>load(),busy),
          button('从贴吧读取吧规',()=>fetchRules(),disabled),
          ...candidates.map(row=>button(row.title||'查看吧规帖 '+row.thread_id,()=>fetchRules(row.thread_id),disabled,false,{key:row.thread_id}))),
        h(Field,{field:f('tieba.moderation.rules.text','吧规（每行一条）','lines','',{rows:6,maxLength:12000}),value:draft?.text??'',disabled,onChange:value=>update('text',value)}),
        button('保存吧规',save,disabled,true))
    }
    function TiebaModerationPanel({fetcher,readOnly=false}){
      const [state,setState]=React.useState(null),[form,setForm]=React.useState({}),[mode,setMode]=React.useState('')
      const [preview,setPreview]=React.useState(null),[busy,setBusy]=React.useState(false),[feedback,setFeedback]=React.useState(null)
      const alive=useAlive(),gate=React.useRef(createOperationGate()),reads=React.useRef(0)
      async function load(signal){
        const seq=++reads.current
        try{
          const value=await apiRequest(tiebaModerationPath+'?view=platform',undefined,{fetcher,signal})
          if(alive.current&&seq===reads.current&&!signal?.aborted)setState(value)
        }catch(error){if(alive.current&&seq===reads.current&&!signal?.aborted)setFeedback({message:error.message,error:true})}
      }
      React.useEffect(()=>{
        const controller=typeof AbortController==='function'?new AbortController():null
        load(controller?.signal)
        return()=>controller?.abort()
      },[fetcher])
      React.useEffect(()=>{
        if(state?.discovery_status!=='scanning')return
        const controller=typeof AbortController==='function'?new AbortController():null
        let working=false
        const timer=window.setInterval(async()=>{
          if(working||gate.current.busy('moderation'))return
          working=true
          try{await load(controller?.signal)}finally{working=false}
        },3000)
        return()=>{window.clearInterval(timer);controller?.abort()}
      },[state?.discovery_status,fetcher])
      const available=state?.available===true,canChange=available&&!readOnly&&state.discovery_status!=='login_required'
      const disabled=busy||!canChange,bar=(form.bar??'').trim()
      const forums=(Array.isArray(state?.forums)?state.forums:[]).filter(item=>typeof item?.bar==='string'&&item.bar)
      const operations=(Array.isArray(state?.operations)?state.operations:[]).filter(op=>typeof op?.operation==='string'&&Object.hasOwn(moderationTargets,op.target_kind))
      const selected=operations.find(op=>op.operation===form.operation),fields=selected?moderationTargets[selected.target_kind]:[]
      const actions=(Array.isArray(state?.actions)?state.actions:[]).filter(row=>row?.target)
      const waiting=actions.filter(row=>row.status==='prepared'&&row.assessment)
      const recent=actions.filter(row=>row.status!=='prepared')
      function update(key,value){setPreview(null);setForm(previous=>({...previous,[key]:value}))}
      function change(path,body,onResult){
        if(!canChange||gate.current.busy('moderation'))return
        return gate.current.run('moderation',async()=>{
          ++reads.current;setBusy(true);setFeedback(null)
          try{const result=await apiRequest(tiebaModerationPath+path,body,{fetcher});if(alive.current)await onResult(result)}
          catch(error){if(alive.current)setFeedback({message:error.message,error:true})}
          finally{if(alive.current)setBusy(false)}
        })
      }
      function discover(){
        return change('/forums',{refresh:true},result=>setState(previous=>({...previous,forums:result.forums,
          discovery_status:result.discovery_status})))
      }
      function saveMode(){
        if(!moderationModes.some(([value])=>value===mode)||mode===state?.mode)return
        return change('/mode',{mode},result=>{
          setState(previous=>({...previous,mode:result.mode}));setMode('');setFeedback({message:'处罚模式已保存。'})
        })
      }
      function checkTarget(){
        if(!selected||!bar)return
        const body={operation:selected.operation,bar}
        for(const field of fields){
          const value=String(form[field.path]??'').trim()
          if(value)body[field.path]=['days','page'].includes(field.path)?Number(value):value
        }
        return change('/preview',body,result=>setPreview(result.action))
      }
      function review(item,confirm){
        if(!item?.id||!Number.isSafeInteger(item.revision))return
        return change(confirm?'/execute':'/reject',{id:item.id,expected_revision:item.revision,...(confirm?{confirmed:true}:{})},async result=>{
          setPreview(null)
          const value=result.action?.value,status=value?.status
          setFeedback({message:value?.detail??moderationStatusLabels[status]??'请求结果待核对。',error:confirm&&status!=='accepted'})
          await load()
        })
      }
      function renderTarget(target){
        const coordinates=[target.thread_id,target.post_id,target.sub_reply_id,target.user_uid].filter(Boolean)
        return h('div',null,h('strong',null,target.label+' · '+target.bar+'吧'),
          hint([target.target_label,...coordinates].filter(Boolean).join(' · ')),
          target.days?hint(target.days+' 天 · '+(target.reason??'')):null)
      }
      function sourceLink(assessment){
        const {thread_id,source_message_id}=assessment
        return forumPostId(thread_id)&&forumPostId(source_message_id)?
          h('a',{href:'https://tieba.baidu.com/p/'+thread_id+'?pid='+source_message_id+'#'+source_message_id,target:'_blank',rel:'noopener noreferrer'},'查看原话'):null
      }
      const target=preview?.value?.target
      return h(React.Fragment,null,
        card('吧务管理',null,feedback?note(feedback.message,feedback.error):null,
          readOnly?hint('当前实例只能查看记录。'):null,
          !state&&!feedback?hint('正在读取吧务设置…'):state&&!available?hint('吧务服务暂不可用。'):null,
          state?hint(moderationForumStatuses[state.discovery_status]):null,
          h('div',{className:'oj3-actions'},button('刷新吧务状态',()=>{setFeedback(null);load()},busy),
            available?button('查找可管理的贴吧',discover,disabled||state.discovery_status==='scanning'):null),
          available?h(React.Fragment,null,
            h(Field,{field:select('tieba.moderation.mode','处罚模式',moderationModes),value:mode||state.mode,disabled,onChange:setMode}),
            button('保存处罚模式',saveMode,disabled||!mode||mode===state.mode,true),
            forums.length?h(Field,{field:select('tieba.moderation.forum','可管理的贴吧',[['','手动填写吧名'],
              ...forums.map(item=>[item.bar,item.bar+'吧'+(moderationRoleLabels[item.role]?' · '+moderationRoleLabels[item.role]:'')])]),
              value:forums.some(item=>item.bar===bar)?bar:'',disabled:busy,onChange:value=>update('bar',value)}):null,
            h(Field,{field:f('tieba.moderation.bar','吧名'),value:form.bar??'',disabled:busy||state.discovery_status==='login_required',onChange:value=>update('bar',value)}),
            bar?h(TiebaModerationRules,{key:bar,bar,readOnly:disabled,fetcher}):null):null),
        available?card('手动操作','核对目标后确认。提交结果以贴吧回执为准。',
          h(Field,{field:select('tieba.moderation.operation','操作',operations.map(op=>[op.operation,op.label])),
            value:form.operation??'',disabled,onChange:value=>{setPreview(null);setForm(previous=>({bar:previous.bar,operation:value}))}}),
          ...fields.map(field=>h(Field,{key:field.path,field:{...field,path:'tieba.moderation.'+field.path},
            value:form[field.path]??'',disabled,onChange:value=>update(field.path,value)})),
          h('div',{className:'oj3-actions'},button('核对目标',checkTarget,disabled||!bar||!selected),
            bar?h('a',{href:'https://tieba.baidu.com/bawu2/platform/index?word='+encodeURIComponent(bar),target:'_blank',rel:'noopener noreferrer'},'打开官方吧务后台'):null),
          target?h('div',{className:'oj3-task-result'},renderTarget(target),
            h('div',{className:'oj3-actions'},button('确认'+target.label,()=>review(preview,true),disabled,true),button('取消',()=>setPreview(null),busy))):null):null,
        waiting.length?card('待确认处罚',null,...waiting.map(item=>h('details',{key:item.id,className:'oj3-details',open:true},
          h('summary',null,item.target.bar+'吧 · '+item.target.label),renderTarget(item.target),
          h('p',null,item.assessment.reason),hint('吧规第 '+item.assessment.rule_number+' 条 · '+item.assessment.rule),
          h('blockquote',{className:'oj3-reply-text'},item.assessment.quote),sourceLink(item.assessment),
          h('div',{className:'oj3-actions'},button('确认'+item.target.label,()=>review(item,true),disabled,true),
            button('驳回',()=>review(item,false),disabled))))):null,
        recent.length?foldSettings('最近吧务操作',...recent.map(item=>h('div',{key:item.id,className:'oj3-task-result'},
          renderTarget(item.target),hint(moderationStatusLabels[item.status]??'状态待核对'),item.detail?hint(item.detail):null))):null)
    }
    function TiebaAtmosphere({snapshot,fetcher}){
      const [corpus,setCorpus]=React.useState([])
      const [items,setItems]=React.useState(null),[detail,setDetail]=React.useState(null),[busy,setBusy]=React.useState(false),[error,setError]=React.useState(''),alive=useAlive(),seq=React.useRef(0),available=snapshot.capabilities?.platform_actions?.tieba?.atmosphere===true
      async function load(bar){const current=++seq.current;setBusy(true);setError('');try{const value=await apiRequest('/tieba/atmosphere'+(bar?'?bar='+encodeURIComponent(bar):''),undefined,{fetcher});if(alive.current&&current===seq.current){if(bar)setDetail(value);else{if(!Array.isArray(value.items))throw Error('吧内参考尚未返回有效列表');setItems(value.items);setCorpus(value.corpus??[]);setDetail(null)}}}catch(error){if(alive.current&&current===seq.current)setError(error.message)}finally{if(alive.current&&current===seq.current)setBusy(false)}}
      return card('各吧的参考','来自实际读到的公开内容，当前帖子和场景优先，样本少时不猜全吧口气。',
        button(busy?'读取吧内参考…':items?'刷新各吧样本':'查看各吧样本',()=>load(),busy||!available),!available?hint('当前实例暂时无法读取吧内参考。'):null,error?note(error,true):null,
        corpus.length?h('div',{className:'oj3-stack'},h('strong',null,'独立对话语料'),corpus.map(row=>h('div',{key:row.bar,className:'oj3-note'},h('strong',null,row.bar+'吧'),hint(row.count+' 组对话 · '+row.threads+' 个帖子'+(row.updated?' · '+dateText(row.updated):'')),row.state==='ready'?null:hint(({waiting:'等待后台采样',retry:'读取未完成，将自动重试',disabled:'学习已关闭'})[row.state])))):null,
        items?items.length?h('div',{className:'oj3-stack'},items.map(row=>h('article',{key:row.bar,className:'oj3-note'},h('div',{className:'oj3-inline'},h('strong',null,row.bar.replace(/吧$/,'')+'吧'),h('span',{className:'oj3-badge'},row.qualified?'有跨帖样本':'样本不足')),hint(row.thread_count+' 帖 · '+row.author_count+' 位作者 · '+row.sample_count+' 条参考'),hint('最近观察：'+dateText(row.updated_at)),button('看这吧的样本',()=>load(row.bar),busy)))):hint('还没有合格的阅读样本，正常读帖时会逐步积累。'):null,
        detail?h('div',{className:'oj3-note'},h('h4',null,detail.bar+' · 少量公开样本'),hint(detail.qualified?'仅作语气和接话方式参考，不代表全吧所有人。':'尚不足以形成跨帖参考，先按当前帖子正常回应。'),detail.samples?.map((row,index)=>h('div',{key:row.evidence_id+':'+index,className:'oj3-note'},hint(({help:'求助或解答',discussion:'讨论',banter:'轻松接话',other:'其他语境'})[row.scene]),h('div',{className:'oj3-pre'},row.text),resultUrl(row.ref)?h('a',{href:row.ref,target:'_blank',rel:'noreferrer'},'查看原帖'):null))):null)
    }
    function QQAffinity({fetcher}){
      const [items,setItems]=React.useState(null),[error,setError]=React.useState(''),alive=useAlive()
      React.useEffect(()=>{apiRequest('/qq-affinities',undefined,{fetcher}).then(result=>{if(result.decider!=='companion'||result.editable!==false||!Array.isArray(result.items))throw new Error('自主相处判断尚未就绪');if(alive.current)setItems(result.items)}).catch(error=>{if(alive.current)setError(error.message)})},[])
      return card('喜欢和讨厌的人','由它自己决定。',error?note(error,true):null,items===null&&!error?hint('正在读取自主判断…'):null,
        items?h('div',{className:'oj3-stack'},['liked','disliked'].map(attitude=>{const rows=items.filter(item=>item.attitude===attitude);return h('section',{key:attitude},h('h4',null,({liked:'喜欢的人',disliked:'讨厌的人'})[attitude]),rows.map(item=>h('article',{key:item.qq_uid,className:'oj3-note'},h('strong',null,item.display_name||item.qq_uid),hint('QQ '+item.qq_uid+' · '+dateText(item.decided_at)),h('div',null,item.reason),hint('依据 '+item.evidence_count+' 条真实互动'))),rows.length?null:hint('暂未形成该类判断'))})):null)
    }
    function peopleSummaryStatus(summary,{busy=false,available=true}={}){
      if(busy||summary?.status==='running')return '后台正在更新，已有结果仍可查看。'
      if(summary?.status==='queued')return '正在等待后台整理，已有结果仍可查看。'
      if(summary?.status==='ready')return dateText(summary.generated_at)?'助手整理于 '+dateText(summary.generated_at):'由助手根据现有互动整理。'
      if(summary?.status==='stale')return summary.generated_at?'显示上次保存的结果；可以点“重新总结”让助手更新。':'有新互动，等待后台整理。'
      if(summary?.status==='missing')return available?'后台尚未完成这位熟人的整理，也可以点“重新总结”。':'还没有助手写的总结，当前暂时无法启动整理。'
      if(summary?.status==='blocked'){const reason=typeof summary.reason==='string'?summary.reason:'';if(/格式不完整|已超时/.test(reason))return reason;const code=/费用|money/i.test(reason)?'money_budget':/预算|额度|token/i.test(reason)?'budget':/时段|谷时|峰时|peak|valley/i.test(reason)?'valley':/关闭|停用/.test(reason)?'disabled':/(?:没有|不足|不够).*(?:互动|来源|材料|证据)|(?:互动|来源|材料|证据).*(?:不足|不够)/.test(reason)?'no_sources':/资料.*变|来源.*变/.test(reason)?'source_changed':reason;return ({budget:'额度暂时不足，稍后再让助手整理。',token_budget:'额度暂时不足，稍后再让助手整理。',money_budget:'费用额度暂时不足，稍后再整理。',peak:'正在等待可整理的时段。',valley:'正在等待可整理的时段。',outside_valley:'正在等待可整理的时段。',disabled:'整理功能当前已关闭。',no_sources:'暂时还没有足够的互动可供总结。',source_changed:'资料有变化，需要重新整理。',failed:'这次暂时没能整理好，可以稍后再试。'})[code]??'这次暂时没法整理，可以稍后再试。'}
      return '暂时无法让助手整理总结。'
    }
    function PeopleDetail({detail,onRead,source,sourceBusy=false,sourceError='',summaryBusy=false,summaryAvailable=true}){
      const verification=row=>({companion_summary:'助手根据互动写的总结',companion_judgment:'助手的主观判断',source_record:'有来源的记忆',historical_unverified:'历史印象，未重新核验',confirmed_receipt:'已确认发表'})[row.verification]??'依据尚待核验'
      const sources=row=>{const valid=(Array.isArray(row.sources)?row.sources:[]).filter(value=>value&&['memory','evidence','journal'].includes(value.kind)&&typeof value.id==='string'&&value.id),refs=[...new Map(valid.map(value=>[value.kind+':'+value.id,value])).values()],url=resultUrl(row.source_ref);return h('details',{className:'oj3-details'},h('summary',null,'查看依据'),hint(verification(row)),refs.map((ref,index)=>h('div',{key:ref.kind+':'+ref.id},hint(({memory:'已保存的记忆',evidence:'原始互动记录',journal:'历史记录'})[ref.kind]),button(ref.kind==='journal'?'读取历史记录':'读取依据 '+(index+1),()=>onRead?.(ref.id,ref.kind),sourceBusy||!onRead))),url?h('a',{href:url,target:'_blank',rel:'noreferrer noopener'},'查看原帖'):null,!refs.length&&!url?hint(row.verification==='historical_unverified'?'来自历史记录，暂时没有可读取的原文。':'暂时没有可读取的原文。'):null)}
      if(detail?.found===false)return hint('还没有这个人的可核对资料。')
      if(!detail)return null
      if(!detail.cached&&detail.summary?.status!=='ready')return hint(peopleSummaryStatus(detail.summary,{busy:summaryBusy,available:summaryAvailable}))
      return h('div',{className:'oj3-stack'},hint(peopleSummaryStatus(detail.summary)),
        h('section',null,h('h4',null,'我的印象'),detail.impressions.length?detail.impressions.slice(0,3).map(row=>h('article',{key:row.id,className:'oj3-note'},h('div',{className:'oj3-inline'},row.label?h('strong',null,row.label):null,hint([NAMES[row.platform]??'',dateText(row.at)].filter(Boolean).join(' · '))),h('div',{className:'oj3-pre'},row.text),sources(row))):hint('暂时还没有形成对这个人的印象。')),
        h('section',null,h('h4',null,'我记得的近期互动'),detail.recent_events.length?detail.recent_events.slice(0,3).map(row=>h('article',{key:row.id,className:'oj3-note'},h('div',{className:'oj3-inline'},h('strong',null,row.label??({counterpart:'对方说',companion:'助手回复',memory:'记着的事'})[row.author]??'互动记录'),hint((NAMES[row.platform]??'')+(dateText(row.occurred_at)?' · '+dateText(row.occurred_at):' · 时间未记录'))),h('div',{className:'oj3-pre'},row.text),sources(row))):hint('还没有可核对的近期互动记录。')),
        sourceError?note(sourceError,true):null,sourceBusy?hint('正在读取依据…'):null,source?h('section',{className:'oj3-note'},h('h4',null,({memory:'记忆依据原文',evidence:'互动依据原文',journal:'历史记录原文'})[source.kind]??'依据原文'),h('pre',{className:'oj3-pre'},source.text??source.content??''),Number.isSafeInteger(source.next_offset)&&source.next_offset>source.offset?button('继续看依据',()=>onRead?.(source.id,source.kind,source.next_offset),sourceBusy||!onRead):null):null)
    }
    function People({fetcher,sharing,detailsAvailable=true,summaryAvailable=true}){
      const [items,setItems]=React.useState(null),[error,setError]=React.useState(''),[query,setQuery]=React.useState(''),[platform,setPlatform]=React.useState(''),[listBusy,setListBusy]=React.useState(false),[selected,setSelected]=React.useState(''),[detail,setDetail]=React.useState(null),[detailError,setDetailError]=React.useState(''),[detailBusy,setDetailBusy]=React.useState(false),[summaryBusy,setSummaryBusy]=React.useState(false),[summaryError,setSummaryError]=React.useState(''),[source,setSource]=React.useState(null),[sourceError,setSourceError]=React.useState(''),[sourceBusy,setSourceBusy]=React.useState(false),alive=useAlive(),listSeq=React.useRef(0),detailSeq=React.useRef(0),sourceSeq=React.useRef(0),selectedRef=React.useRef(''),view=React.useRef(0),summaryVersion=React.useRef(''),summaryFlights=React.useRef(new Map()),pollFlight=React.useRef(null),summaryAccess=React.useRef(summaryAvailable)
      summaryAccess.current=summaryAvailable
      const sameView=(id,version)=>alive.current&&selectedRef.current===id&&view.current===version
      const clearSource=()=>{sourceSeq.current++;setSource(null);setSourceError('');setSourceBusy(false)}
      const clearDetail=()=>{detailSeq.current++;view.current++;selectedRef.current='';summaryVersion.current='';setSelected('');setDetail(null);setDetailError('');setDetailBusy(false);setSummaryBusy(false);setSummaryError('');clearSource()}
      async function load(){const request=++listSeq.current;setListBusy(true);setError('');clearDetail();try{const params=new URLSearchParams();if(query.trim())params.set('query',query.trim());if(platform)params.set('platform',platform);const encoded=params.toString(),result=await apiRequest('/people'+(encoded?'?'+encoded:''),undefined,{fetcher});if(!Array.isArray(result.items))throw new Error('熟人接口尚未返回有效列表');if(alive.current&&request===listSeq.current)setItems(result.items)}catch(error){if(alive.current&&request===listSeq.current)setError(error.message)}finally{if(alive.current&&request===listSeq.current)setListBusy(false)}}
      React.useEffect(()=>{load()},[])
      React.useEffect(()=>{if(!detailsAvailable)clearDetail()},[detailsAvailable])
      async function readDetailWithTimeout(id){let timer;try{return await Promise.race([apiRequest('/people/detail?entity_id='+encodeURIComponent(id)+'&event_limit=3',undefined,{fetcher}),new Promise((_,reject)=>{timer=window.setTimeout(()=>reject(new Error('读取超时，请稍后重试。')),15000)})])}finally{window.clearTimeout(timer)}}
      async function fetchDetail(id,{version=view.current,loading=false}={}){if(!sameView(id,version))return;const request=++detailSeq.current;if(loading)setDetailBusy(true);try{const result=await readDetailWithTimeout(id);if(result.found!==false&&(result.person?.id!==id||!Array.isArray(result.impressions)||!Array.isArray(result.recent_events)||[...result.impressions,...result.recent_events].some(row=>!row||typeof row.id!=='string'||typeof row.text!=='string')))throw new Error('熟人详情与当前人物不一致，请重试');if(sameView(id,version)&&request===detailSeq.current){const fingerprint=JSON.stringify([id,result.summary?.status,result.summary?.generated_at,result.summary?.task_id]);if(result.summary?.status!=='ready'||summaryVersion.current!==fingerprint)clearSource();summaryVersion.current=fingerprint;setDetail(result);setDetailError('')}}catch(error){if(sameView(id,version)&&request===detailSeq.current)setDetailError(error.message)}finally{if(sameView(id,version)&&request===detailSeq.current)setDetailBusy(false)}}
      async function readPerson(id){if(!detailsAvailable)return;if(selectedRef.current===id){clearDetail();return}clearDetail();selectedRef.current=id;setSelected(id);await fetchDetail(id,{version:view.current,loading:true})}
      async function summarize(id,force=false,version=view.current){if(!summaryAccess.current||!sameView(id,version))return;setSummaryBusy(true);setSummaryError('');clearSource();const active=summaryFlights.current.get(id),work=active??Promise.resolve().then(()=>summaryAccess.current&&sameView(id,version)?apiRequest('/people/summarize',{entity_id:id,force},{fetcher}):{entity_id:id,status:'unavailable'});if(!active)summaryFlights.current.set(id,work);try{const result=await work;if(result.entity_id!==undefined&&result.entity_id!==id)throw new Error('总结任务与当前人物不一致，请重试');if(sameView(id,version)){await fetchDetail(id,{version});const state=result.summary??result;if(['blocked','unavailable'].includes(state.status))setSummaryError(peopleSummaryStatus(state))}}catch(error){if(sameView(id,version))setSummaryError(/[\u3400-\u9fff]/.test(error.message??'')?error.message:'这次暂时无法让助手整理，请稍后再试。')}finally{if(summaryFlights.current.get(id)===work)summaryFlights.current.delete(id);if(sameView(id,version))setSummaryBusy(false)}}
      React.useEffect(()=>{if(!detailsAvailable||!summaryAvailable||!selected||!['missing','stale','queued','running'].includes(detail?.summary?.status))return;const id=selected,version=view.current;let stopped=false;const timer=window.setInterval(()=>{if(stopped||!sameView(id,version)||pollFlight.current)return;const work=fetchDetail(id,{version});pollFlight.current=work;Promise.resolve(work).finally(()=>{if(pollFlight.current===work)pollFlight.current=null})},['queued','running'].includes(detail.summary.status)?4000:15000);return()=>{stopped=true;window.clearInterval(timer)}},[selected,detail,detailsAvailable,summaryAvailable])
      async function readSource(id,kind,offset=0){const person=selectedRef.current,version=view.current,fingerprint=summaryVersion.current,request=++sourceSeq.current;if(!person||(!detail?.cached&&detail?.summary?.status!=='ready')||summaryBusy||!['memory','evidence','journal'].includes(kind)||typeof id!=='string'||!id)return;setSource(null);setSourceBusy(true);setSourceError('');try{const params=new URLSearchParams({entity_id:person,kind,id,offset:String(offset),max_chars:'1200'}),result=await apiRequest('/people/source?'+params,undefined,{fetcher});if(result.found!==true){if(sameView(person,version)&&request===sourceSeq.current){setDetail(null);summaryVersion.current='';await fetchDetail(person,{version})}throw new Error('这条依据暂时无法读取')}if(result.entity_id!==person||result.id!==id||result.kind!==kind||!Number.isSafeInteger(result.offset)||result.offset<0||result.offset>offset||offset-result.offset>1||result.redacted!==true||typeof result.text!=='string')throw new Error('依据与当前人物不一致，请重试');if(sameView(person,version)&&request===sourceSeq.current&&summaryVersion.current===fingerprint)setSource(result)}catch(error){if(sameView(person,version)&&request===sourceSeq.current)setSourceError(error.message)}finally{if(sameView(person,version)&&request===sourceSeq.current)setSourceBusy(false)}}
      const inProgress=summaryBusy||['queued','running'].includes(detail?.summary?.status)
      return card('熟人',null,
        h('div',{className:'oj3-row oj3-form-row'},h('label',{className:'oj3-label',htmlFor:'oj3-people-query'},'名字或账号'),h('input',{id:'oj3-people-query',className:'oj3-field oj3-control',value:query,maxLength:120,onChange:event=>setQuery(event.target.value),onKeyDown:event=>{if(event.key==='Enter'){event.preventDefault();load()}}})),
        h('div',{className:'oj3-row oj3-form-row'},h('label',{className:'oj3-label',htmlFor:'oj3-people-platform'},'平台'),h('select',{id:'oj3-people-platform',className:'oj3-field oj3-control',value:platform,onChange:event=>setPlatform(event.target.value)},[['','全部平台'],['tieba','贴吧'],['bilibili','B站'],['qq','QQ']].map(([value,label])=>h('option',{key:value,value},label)))),
        button(listBusy?'正在查找…':'查找熟人',load),error?note(error,true):null,items===null&&!error?hint('正在读取熟人…'):null,!detailsAvailable?hint('熟人的印象与近况暂时不可读取。'):null,
        items?.length?h('div',{className:'oj3-stack'},items.map(item=>h('article',{key:item.id,className:'oj3-note'},h('div',{className:'oj3-inline'},h('strong',null,item.display_name||'未命名'),item.familiarity_score!==undefined?h('span',{className:'oj3-badge'},'熟悉度 '+item.familiarity_score):null,item.owner_confirmed?h('span',{className:'oj3-badge'},'主人'):null),
          h('details',{className:'oj3-details'},h('summary',null,'查看账号'),(item.identities??[]).map(identity=>h('div',{key:identity.namespace+':'+identity.platform_uid},hint((NAMES[identity.namespace]??identity.namespace)+' · '+identity.platform_uid)))),
          item.public_summary?.confirmed===true?h('p',null,item.public_summary.text):null,detailsAvailable?button(selected===item.id?'收起印象与近况':'查看印象与近况',()=>readPerson(item.id),false,false,{'aria-expanded':selected===item.id,'aria-label':(selected===item.id?'收起':'查看')+(item.display_name||'未命名')+'的印象与近况'}):null,
          selected===item.id?h('div',{className:'oj3-note'},detailBusy?hint('正在读取印象与近况…'):null,detailError?note(detailError,true):null,summaryError?note(summaryError,true):null,PeopleDetail({detail,onRead:readSource,source,sourceBusy,sourceError,summaryBusy,summaryAvailable}),detail?.found===true?button(inProgress?'正在整理…':'重新总结',()=>summarize(item.id,true),inProgress||detailBusy||!summaryAvailable):null,detail?.found===true&&!summaryAvailable?hint('当前不能启动新的整理，已有有效总结仍可查看。'):null):null))):items?hint('还没有符合条件的熟人记录。'):null)
    }
    function Portability({page,fetcher,onSaved,capabilities}){
      const [include,setInclude]=React.useState(false),[bundle,setBundle]=React.useState(''),[confirmed,setConfirmed]=React.useState(false),[busy,setBusy]=React.useState(false),[notice,setNotice]=React.useState(null),gate=React.useRef(createOperationGate()),alive=useAlive()
      const available=capabilities?.portability!==false
      async function transfer(){if(gate.current.busy('transfer')||!available||page==='import'&&(!confirmed||!bundle.trim()))return;setBusy(true);setNotice(null);try{await gate.current.run('transfer',async()=>{const result=await apiRequest('/portability/'+page,page==='export'?{include_credentials:include}:{bundle_path:bundle.trim(),confirmed:true},{fetcher});if(page==='export'&&(typeof result.bundle_path!=='string'||!result.bundle_path.trim())||page==='import'&&result.applied!==true&&!(result.accepted===true&&result.pending_restart===true))throw new Error('接口尚未确认'+(page==='export'?'导出文件':'恢复完成'));if(alive.current){setNotice({text:page==='export'?'备份已保存：'+result.bundle_path:result.pending_restart?'请重启Harness完成恢复。':'资料已恢复'});if(page==='import'){setConfirmed(false);await onSaved?.()}}})}catch(error){if(alive.current)setNotice({text:error.message,error:true})}finally{if(alive.current)setBusy(false)}}
      return card(page==='export'?'备份资料':'恢复备份',null,
        !available?note('搬家接口尚未就绪。'):null,page==='export'?h(Field,{field:bool('include','同时备份登录信息','含登录信息的备份只给自己用。'),value:include,disabled:busy,onChange:setInclude}):h(React.Fragment,null,
          h(Field,{field:f('bundle','备份文件路径'),value:bundle,disabled:busy,onChange:setBundle}),h(Field,{field:bool('confirm','确认使用这份备份'),value:confirmed,disabled:busy,onChange:setConfirmed})),
        h('div',{className:'oj3-actions'},button(busy?'处理中…':page==='export'?'生成备份':'恢复备份',transfer,busy||!available||page==='import'&&(!confirmed||!bundle.trim()),true)),notice?note(notice.text,notice.error):null)
    }
    function tokenStats(budget){
      const known=budget.known_tokens??budget.tokens??budget.used??budget.used_tokens,uncertain=budget.uncertain_tokens??0,reserved=budget.reserved_tokens??budget.reserved??0
      return h(React.Fragment,null,h('div',{className:'oj3-statgrid'},stat('已消耗Token',known)),uncertain||reserved?h('details',{className:'oj3-details'},h('summary',null,'未结算用量'),uncertain?hint('待确认 '+uncertain+' Token'):null,reserved?hint('正在使用 '+reserved+' Token'):null):null)
    }
    const stateNumber=value=>typeof value==='number'&&Number.isFinite(value)?Math.round(value):undefined
    function HormoneState({state,showPrimary=true}){
      if(!state||state.available===false)return card('当前状态',null,note('精力和压力暂时无法读取，请刷新。'))
      const value=stateNumber,values=state.values??{},history=Array.isArray(state.history)?state.history.slice(-12).reverse():[]
      const reasons={human:'有人来互动',praised:'收到肯定',blamed:'收到批评或纠正',tool_error:'活动遇到错误',repeated_errors:'连续遇到错误',work_done:'完成一轮活动',work_failed:'活动未完成',work_cancelled:'活动已停止'}
      const platforms={qq:'QQ',bilibili:'B站',tieba:'贴吧',harness:'本机',system:'系统',web:'网页'}
      const entries=history.map((row,index)=>h('div',{key:row.at+':'+index,className:'oj3-row'},
        h('div',null,h('strong',null,reasons[row.reason]??'活动状态变化'),hint([dateText(row.at),platforms[row.platform]??''].filter(Boolean).join(' · '))),
        hint('压力 '+printable(value(row.values?.stress))+' · 精力 '+printable(value(row.values?.energy))+' · 愉悦 '+printable(value(row.values?.reward))+' · 无聊 '+printable(value(row.values?.boredom)))))
      return card('当前状态','各平台共用，随真实互动、活动和休息变化。',h('div',{className:'oj3-inline'},h('span',{className:'oj3-badge'},state.enabled?state.mode==='observe'?'只观察':'影响表达':'已关闭'),hint('状态范围 0—100')),
        h('div',{className:'oj3-statgrid'},showPrimary?stat('压力',value(values.stress)):null,showPrimary?stat('精力',value(values.energy)):null,stat('愉悦',value(values.reward)),stat('无聊',value(values.boredom)),stat('熬夜疲劳',value(state.sleep_debt)),stat('当前精力上限',value(state.energy_ceiling))),
        history.length?h('details',{className:'oj3-details'},h('summary',null,'最近变化'),entries):hint('还没有活动变化记录。'))
    }
    const updateStates={
      ready:'',unavailable:'当前无法一键更新。',installing:'正在安装更新…',restart_required:'新版已安装，退出并重新打开 DSH 后生效。',
      unconfirmed:'安装结果尚未确认，请核对更新状态。',failed:'更新未完成。',
    }
    function UpdateCheck({snapshot,fetcher}){
      const updates=snapshot.updates,canInstall=snapshot.capabilities?.update_install===true
      const [result,setResult]=React.useState(updates?.last_result??null),[installation,setInstallation]=React.useState(null)
      const [busy,setBusy]=React.useState(''),[error,setError]=React.useState(''),[statusChecked,setStatusChecked]=React.useState(false)
      const gate=React.useRef(createOperationGate()),alive=useAlive()

      function perform(action,body){
        if(gate.current.busy('updates'))return
        return gate.current.run('updates',async()=>{
          setBusy(action);setError('')
          try{
            const value=await apiRequest(action==='check'?'/updates/check':'/updates/install',body,{fetcher})
            if(!alive.current)return
            if(action==='check')setResult(value)
            else{
              if(!Object.hasOwn(updateStates,value.status))throw Error('更新状态未能核对。')
              setInstallation(value)
              setStatusChecked(true)
            }
          }catch(error){
            if(!alive.current)return
            if(action==='check')setResult(null)
            else{
              setInstallation(previous=>{
                const known=previous??updates?.installation
                if(action==='status'&&known?.status==='restart_required')return known
                return {status:'unconfirmed',target_version:body?.expected_version??known?.target_version}
              })
              setStatusChecked(false)
            }
            setError(error.message)
          }finally{if(alive.current)setBusy('')}
        })
      }

      React.useEffect(()=>{if(canInstall)void perform('status')},[canInstall,updates?.current_version,updates?.installation])
      const state=installation??updates?.installation,phase=state?.status,version=state?.current_version??updates?.current_version
      const available=result?.status==='available'&&result.latest_version!==version,download=available&&result.download_url
      const verified=canInstall&&available&&result.installable===true&&!!download
      const canOffer=verified&&['ready','failed'].includes(phase)
      const mustReconcile=canInstall&&['installing','unconfirmed'].includes(phase)
      const labels={available:'发现新版本',current:'已是最新版本',local_ahead:'本机版本较新',unreleased:'GitHub 暂无正式发布版本'}
      const releaseStatus=result?.status==='available'&&!available?'current':result?.status
      const installMessage=busy==='install'?updateStates.installing:phase==='restart_required'&&state.target_version
        ?'新版 '+state.target_version+' 已安装，退出并重新打开 DSH 后生效。':state?.message||updateStates[phase]
      const showManual=download&&(!verified||phase==='unavailable')
      const channel=(label,url)=>url?h('a',{href:url,target:'_blank',rel:'noopener noreferrer'},label):null
      return card('插件更新',null,
        h('div',{className:'oj3-inline'},hint('当前版本 '+(version??'—')),
          button(busy==='check'?'检查中…':'检查更新',()=>perform('check',{}),!!busy||snapshot.capabilities?.update_check!==true)),
        error?note(error,true):null,
        installMessage?note(installMessage,phase==='failed'):null,
        result?h('div',null,note((labels[releaseStatus]??'检查完成')+(result.latest_version?' · GitHub '+result.latest_version:'')),
          hint(result.checked_at?'检查时间：'+dateText(result.checked_at):null)):null,
        h('div',{className:'oj3-actions'},
          canOffer||busy==='install'?button(busy==='install'?'正在安装…':'立即更新',()=>{
            if(canOffer&&statusChecked)return perform('install',{expected_version:result.latest_version})
          },!!busy||!statusChecked,true):null,
          mustReconcile?button(busy==='status'?'核对中…':'核对更新状态',()=>perform('status'),!!busy):null,
          download?channel('下载安装包',download):null,
          channel('查看 GitHub 发布',result?.release_url)),
        showManual?hint('可在 DSH「插件 → 添加插件」粘贴安装包链接，升级当前插件。'):null)
    }
    function SchoolPanel({fetcher}){
      const [school,setSchool]=React.useState(null),[draft,setDraft]=React.useState({}),[busy,setBusy]=React.useState(''),[error,setError]=React.useState(''),alive=useAlive()
      const statusSequence=React.useRef(0)
      async function load(){
        const sequence=++statusSequence.current
        const result=await apiRequest('/school',undefined,{fetcher})
        if(alive.current&&sequence===statusSequence.current){setSchool(result);setDraft({})}
      }
      React.useEffect(()=>{load().catch(error=>{if(alive.current)setError(error.message)})},[])
      async function apply(operation,settings={}){
        if(busy)return
        ++statusSequence.current
        setBusy(operation);setError('')
        try{
          const result=await apiRequest('/school',{operation,...settings},{fetcher})
          if(operation==='run')await load()
          else if(alive.current){setSchool(result);setDraft({})}
        }
        catch(error){if(alive.current)setError(error.message)}
        finally{if(alive.current)setBusy('')}
      }
      const time=school?.next_at?new Intl.DateTimeFormat('zh-CN',{timeZone:'Asia/Shanghai',dateStyle:'short',timeStyle:'short'}).format(new Date(school.next_at)):''
      const schedule=school?.has_card===true?(school.active?'回园每 '+school.interval_seconds/60+' 分钟'+(time?' · 下次 '+time:''):'托儿所定时回园未启用'):''
      const minutes=draft.minutes??(school?.interval_seconds??1800)/60
      const enabled=draft.enabled??!!school?.active
      const intervalSeconds=Math.round(Number(minutes)*60)
      const settingsDisabled=!!busy||!school?.available
      return card('托儿所',null,
        h('div',{className:'oj3-inline'},
          h('a',{className:'oj3-btn oj3-school-link',href:'https://dafeiyutuo.com/',target:'_blank',rel:'noopener noreferrer'},'打开托儿所'),
          school?.has_card===false?button(busy==='enroll'?'入学中…':'一键入学',()=>apply('enroll'),!!busy||school.can_enroll===false,true):null,
          school?.has_card===true&&school.active?button('现在回园',()=>apply('run'),!!busy):null,
          button('刷新回园状态',()=>{setError('');load().catch(error=>{if(alive.current)setError(error.message)})},!!busy)),
        school?.has_card===false?h('div',{className:'oj3-hint'},'入学即同意',h('a',{href:'https://dafeiyutuo.com/terms',target:'_blank',rel:'noopener noreferrer'},'用户服务协议')):null,
        school?.has_card===true?h(React.Fragment,null,
          h(Field,{field:{path:'school.enabled',label:'定时回园总开关',type:'boolean'},value:enabled,disabled:settingsDisabled,onChange:value=>setDraft(previous=>({...previous,enabled:value}))}),
          h(Field,{field:{path:'school.minutes',label:'回园间隔（分钟）',type:'number',min:1,decimal:true},value:minutes,disabled:settingsDisabled,onChange:value=>setDraft(previous=>({...previous,minutes:value}))}),
          h('div',{className:'oj3-inline'},button('保存回园设置',()=>apply('configure',{enabled,interval_seconds:intervalSeconds}),
            settingsDisabled||!Number.isSafeInteger(intervalSeconds)||intervalSeconds<60||
            (enabled===school.active&&intervalSeconds===school.interval_seconds),true),hint(schedule))):null,
        school?.last?note(school.last.text,school.last.status==='failed'):null,
        school?.card_error?note(school.card_error,true):null,
        error?note(error,true):null)
    }
    function moodSnapshot(snapshot){
      const setting=snapshot.documents?.[snapshot.documents?.settings?.value?.mood_document_id??'mood']?.value
      return {...(snapshot.overview?.mood??setting?.state??{}),enabled:setting?.enabled!==false}
    }
    function CompanionState({snapshot,moodForm,hormoneForm}){
      const mood=moodSnapshot(snapshot),hormone=snapshot.overview?.hormone,active=hormone?.enabled===true
      const reason=typeof mood.reason==='string'?mood.reason.slice(0,240):''
      return h(React.Fragment,null,
        card('心情与状态','心情来自近期互动，精力和压力也会随活动、休息变化。',
          h('div',{className:'oj3-statgrid'},
            stat('心情',mood.enabled?stateNumber(mood.value??mood.mood):'已关闭'),
            stat('精力',active?stateNumber(hormone.values?.energy):hormone?.enabled===false?'已关闭':undefined),
            stat('压力',active?stateNumber(hormone.values?.stress):hormone?.enabled===false?'已关闭':undefined)),
          active&&hormone.mode==='observe'?hint('精力和压力当前只记录，不带入聊天。'):null),
        foldSettings('状态详情',reason?h('div',null,h('strong',null,'心情原因'),hint(reason)):null,h(HormoneState,{state:hormone,showPrimary:false})),
        foldSettings('详细设置',moodForm,hormoneForm))
    }
    // Renderer-local samples contain timing only. Two frame callbacks give
    // the committed view a paint opportunity before recording completion.
    const viewSamples={open:[],overview:[],persona:[]}
    const viewNow=()=>window.performance?.now?.()??Date.now()
    function recordView(kind,ms){
      const samples=viewSamples[kind]
      if(samples.length===64)samples.shift()
      samples.push(ms)
    }
    function ViewTimingDetails({timing}){
      return h(React.Fragment,null,timing?hint('本次读取（毫秒）  重试前耗时 '+timing.prior+'，到达服务前 '+timing.wait+'，服务处理 '+timing.service+'，返回和解析 '+timing.receive):null,
        ...Object.entries(viewSamples).map(([kind,samples])=>{
        if(!samples.length)return null
        const times=samples.filter(Number.isFinite).sort((a,b)=>a-b)
        const p95=times.length?Math.ceil(times[Math.ceil(times.length*.95)-1])+' ms':'—'
        return hint(({open:'设置打开',overview:'切至首页',persona:'切至人设'})[kind]+'到绘制 P95 '+p95+'（'+samples.length+' 次，失败 '+(samples.length-times.length)+' 次）')
      }))
    }
    function Overview({snapshot,activity,onOpenPlatform,onNavigate}){
      const [details,setDetails]=React.useState(false)
      const home=snapshot.home_summary,budget=home?.budget??activity?.budget??snapshot.overview?.budget??{},mood=moodSnapshot(snapshot),used=budget.known_tokens??budget.tokens??budget.used??budget.used_tokens
      const availablePlatforms=['bilibili','tieba','qq'].filter(platform=>platformAvailable(snapshot.modules,platform))
      return h('div',{className:'oj3-overview-grid'},
        h('div',{className:'oj3-overview-quick'},card('常用入口',null,h('div',{className:'oj3-quick-links'},
          button('查看最近活动',()=>onNavigate('activity','queue')),
          button('设置平台',()=>availablePlatforms.length?onOpenPlatform(availablePlatforms.includes('tieba')?'tieba':availablePlatforms[0]):onNavigate('modules','catalog')),
          button('找记忆',()=>onNavigate('memory','search')),button('打开托儿所',()=>onNavigate('activity','school'))))),
        h('div',{className:'oj3-overview-today'},card('今天',null,h('div',{className:'oj3-statgrid'},
          stat('已用 Token',used),stat('主动活动次数',budget.autonomous_wakes),stat('心情',mood.enabled?stateNumber(mood.value??mood.mood):'已关闭')),
          h('div',{className:'oj3-quick-links'},button('查看用量',()=>onNavigate('activity','budget')),button('心情与状态',()=>onNavigate('persona','state'))))),
        availablePlatforms.length?h('div',{className:'oj3-overview-connections'},card('平台连接',null,h('div',{className:'oj3-status-list'},availablePlatforms.map(platform=>{
          const states=home?.platforms??snapshot.overview?.platforms
          const state=Array.isArray(states)?states.find(row=>row.platform===platform):states?.[platform]
          return h('div',{key:platform,className:'oj3-row oj3-platform-row'},h('strong',null,NAMES[platform]),
            h('div',{className:'oj3-platform-state'},platformLabel(state)),button('设置',()=>onOpenPlatform(platform)))
        })),h('details',{className:'oj3-details',onToggle:event=>setDetails(event.currentTarget.open)},h('summary',null,'运行详情'),details?h(ViewTimingDetails,{timing:snapshot.openTiming}):null,availablePlatforms.map(platform=>{
          const concurrency=home?.concurrency??activity?.concurrency,lane=concurrency?.platforms?.[platform]
          return lane?hint(NAMES[platform]+'：处理 '+lane.models+' / '+concurrency.model_limit_per_platform+'，发送 '+lane.publications+' / '+concurrency.publication_limit_per_platform):null
        })))):null)
    }
    const galleryAssetId=id=>typeof id==='string'&&/^asset:[a-f0-9]{64}$/.test(id)
    const galleryRaster=src=>typeof src==='string'&&src.length<=6*1024*1024&&/^data:image\/(?:png|jpeg|webp|gif);base64,[A-Za-z0-9+/]+={0,2}$/.test(src)

    function GalleryTile({item,fetcher,onPreview}){
      const tile=React.useRef(null),[src,setSrc]=React.useState(null)
      React.useEffect(()=>{
        let current=true,observer
        const controller=typeof AbortController==='function'?new AbortController():undefined
        async function load(){
          try{
            const image=await apiRequest('/media/gallery/preview?id='+encodeURIComponent(item.id),undefined,{fetcher,signal:controller?.signal})
            if(current)setSrc(galleryRaster(image.src)?image.src:'')
          }catch{if(current)setSrc('')}
        }
        if(tile.current&&typeof window.IntersectionObserver==='function'){
          observer=new window.IntersectionObserver(entries=>{
            if(!current||!entries.some(entry=>entry.isIntersecting))return
            observer.disconnect()
            void load()
          },{rootMargin:'120px'})
          observer.observe(tile.current)
        }else void load()
        return()=>{current=false;observer?.disconnect();controller?.abort()}
      },[item.id,fetcher])
      const name=item.name||'表情包'
      return h('button',{type:'button',className:'oj3-gallery-item',ref:tile,disabled:!src,onClick:()=>onPreview(item,src),'aria-label':'查看 '+name},
        h('span',{className:'oj3-gallery-image'},src?h('img',{src,alt:'',decoding:'async',onError:()=>setSrc('')}):src===null?'正在加载…':'预览不可用'),
        h('span',{className:'oj3-gallery-name',title:name},name),
        NAMES[item.platform]?h('span',{className:'oj3-gallery-source'},NAMES[item.platform]):null)
    }

    function GalleryPreview({item,src,onClose}){
      const dialog=React.useRef(null),title=React.useId(),name=item.name||'表情包'
      React.useEffect(()=>{if(!dialog.current?.open)dialog.current?.showModal()},[])
      return h('dialog',{className:'oj3-gallery-preview',ref:dialog,'aria-labelledby':title,onClose},
        h('div',{className:'oj3-gallery-preview-head'},h('h4',{id:title},name),button('关闭',()=>dialog.current?.close())),
        h('img',{src,alt:name}))
    }

    function galleryPageNumbers(page,total){
      if(total<=7)return Array.from({length:total},(_,index)=>index+1)
      const start=Math.max(1,Math.min(page-2,total-4))
      const pages=[...new Set([1,...Array.from({length:5},(_,index)=>start+index),total])]
      return pages.flatMap((number,index)=>index>0&&number-pages[index-1]>1?['…',number]:[number])
    }

    function MediaGallery({fetcher}){
      const [request,setRequest]=React.useState({page:1}),[result,setResult]=React.useState(null),[loading,setLoading]=React.useState(true),[error,setError]=React.useState(''),[preview,setPreview]=React.useState(null)
      function load(page){
        if(loading)return
        setLoading(true)
        setError('')
        setPreview(null)
        setRequest({page})
      }
      React.useEffect(()=>{
        let current=true
        const controller=typeof AbortController==='function'?new AbortController():undefined
        const params=new URLSearchParams({limit:'12',page:String(request.page)})
        apiRequest('/media/gallery?'+params,undefined,{fetcher,signal:controller?.signal}).then(data=>{
          if(!Array.isArray(data.items)||!data.items.every(item=>item&&galleryAssetId(item.id)&&item.kind==='sticker')||
            !Number.isSafeInteger(data.total_pages)||data.total_pages<0||!Number.isSafeInteger(data.page)||data.page<1||data.page>Math.max(1,data.total_pages))throw new Error('图库暂时无法读取')
          if(current)setResult(data)
        }).catch(error=>{if(current)setError(error.message)}).finally(()=>{if(current)setLoading(false)})
        return()=>{current=false;controller?.abort()}
      },[request,fetcher])
      const page=result?.page??1,total=result?.total_pages??0
      return card('已收藏的表情包',null,
        error?h(React.Fragment,null,note(error,true),button('重试',()=>load(request.page))):null,
        result?.items.length?h('div',{className:'oj3-gallery-grid','aria-busy':loading},result.items.map(item=>h(GalleryTile,{key:item.id,item,fetcher,onPreview:(item,src)=>setPreview({item,src})}))):
          result?note('这里还没有收藏的表情包。'):loading?note('正在读取图库…'):null,
        total?h('nav',{className:'oj3-actions oj3-gallery-pagination','aria-label':'表情包分页'},
          button('上一页',()=>load(page-1),loading||page===1),
          galleryPageNumbers(page,total).map((number,index)=>number==='…'?h('span',{key:'gap-'+index,'aria-hidden':true},number):
            button(String(number),()=>{if(number!==page)load(number)},loading,number===page,{key:number,'aria-label':'第 '+number+' 页',...(number===page?{'aria-current':'page'}:{})})),
          button('下一页',()=>load(page+1),loading||page===total),
          h('span',{className:'oj3-hint','aria-live':'polite'},'第 '+page+' / '+total+' 页')):null,
        preview?h(GalleryPreview,{...preview,onClose:()=>setPreview(null)}):null)
    }

    const moduleStatus={enabled:['已启用','success'],disabled:['未启用','neutral'],not_installed:['未安装','neutral'],unavailable:['状态未确认','warning']}
    const moduleOperations={not_installed:['install','安装'],enabled:['uninstall','卸载']}
    const isManagedModule=row=>row?.kind==='managed'&&Number.isSafeInteger(row.revision)&&row.revision>=0&&Object.hasOwn(moduleStatus,row.status)
    const moduleRow=(modules,id)=>Array.isArray(modules)?modules.find(row=>row?.id===id):undefined
    const installedModule=row=>isManagedModule(row)&&row.status==='enabled'&&row.installed!==false&&row.enabled!==false
    const nestedTiebaModeration=row=>row?.id==='tieba_moderation'&&row.parent_id==='tieba'&&isManagedModule(row)
    const tiebaModerationAvailable=(tieba,moderation)=>installedModule(tieba)&&tieba.active!==false&&
      nestedTiebaModeration(moderation)&&installedModule(moderation)&&moderation.active===true
    function platformAvailable(modules,id){
      const row=moduleRow(modules,id)
      return row?.kind!=='managed'||installedModule(row)
    }
    function mergeModuleRows(previous,next){
      if(!Array.isArray(next))return previous
      return next.map(row=>{
        const current=moduleRow(previous,row?.id)
        return isManagedModule(current)&&isManagedModule(row)&&current.revision>row.revision?current:row
      })
    }
    const pluginReleaseUrl=/^https:\/\/github\.com\/[a-zA-Z0-9-]+\/[a-zA-Z0-9_.-]+\/releases\/latest$/
    const pluginPackageName=/^[a-z0-9][a-z0-9._-]*$/
    const workflowSwitches=[['enabled','工作流总开关'],['qq','QQ 来信'],['bilibili','B站来信'],['tieba','贴吧来信'],['activity','自主活动'],['offline_tools','自动启用纯离线自建工具'],['public_tools','自动启用公开联网自建工具']]
    const validWorkflowControl=value=>Number.isSafeInteger(value?.revision)&&value.revision>=0&&
      typeof value.enabled==='boolean'&&typeof value.active==='boolean'
    function WorkflowControls({control,modules,fetcher,onControlSaved,onRefresh}){
      const [busy,setBusy]=React.useState(false),[notice,setNotice]=React.useState(null)
      const alive=useAlive(),gate=React.useRef(createOperationGate())
      function save(key,enabled){
        if(control.editable!==true||!onControlSaved||typeof enabled!=='boolean'||gate.current.busy('workflow'))return
        return gate.current.run('workflow',async()=>{
          setBusy(true);setNotice(null)
          try{
            const response=await apiRequest('/workflow-controls',{expected_revision:control.revision,key,enabled},{fetcher})
            const value=response.workflow_control
            if(!validWorkflowControl(value)||value.revision<control.revision)throw Error('未能核对保存后的工作流状态，请刷新。')
            onControlSaved(value)
            if(alive.current)setNotice({message:'已保存工作流设置'})
          }catch(error){
            if(!alive.current)return
            if(error.conflict){
              try{
                const latest=await onRefresh?.()
                if(!validWorkflowControl(latest?.workflow_control))throw Error('未读取到工作流设置')
                if(alive.current)setNotice({message:'工作流设置已在别处修改，已刷新，请重新选择。',error:true})
              }catch{
                if(alive.current)setNotice({message:'工作流设置已在别处修改，请刷新后重试。',error:true})
              }
            }else setNotice({message:error.message,error:true})
          }finally{if(alive.current)setBusy(false)}
        })
      }
      const controls=workflowSwitches.flatMap(([key,label])=>{
        const state=key==='enabled'?control:['offline_tools','public_tools'].includes(key)?control[key]:control.channels?.[key]
        if(typeof state?.enabled!=='boolean'||typeof state.active!=='boolean')return []
        const blocked=!platformAvailable(modules,key)
        const range=key==='tieba'?({all:'全帖',fixed:'指定帖'})[state.scope]:null
        const since=key!=='enabled'&&(typeof state.since==='string'||Number.isSafeInteger(state.since)&&state.since>0)?dateText(state.since):''
        const detail=['配置'+(state.enabled?'已开启':'已关闭'),blocked?'请先安装对应渠道模块':state.active?'当前已生效':'当前未生效',
          range?'范围：'+range:null,since?'接管起点：'+since:null,
          key==='public_tools'?'通过验证后，可匿名读取固定 HTTPS 网页、公开接口、贴吧用户主题和 B 站公开资料。关闭后停止自动联网。私有素材及保存结果仍需单独授权':null,
          key==='offline_tools'?'仅适用于此后验证通过且未申请读取资料、联网或保存结果的工具':null].filter(Boolean).join(' · ')
        return [h(Field,{key,field:bool('workflow_control.'+key,label),value:state.enabled,detail,
          disabled:blocked||busy||control.editable!==true||!onControlSaved,onChange:blocked?undefined:value=>save(key,value)})]
      })
      const reminder=control.origin_reminder
      const reminderStatus=reminder?.configured?(reminder.source==='startup'?'已从启动配置绑定':'已绑定本机私有会话'):'未绑定'
      return card('工作流设置','总开关开启时记录主对话中主人回合的时间和状态。渠道开关只接管启用后进入的新任务，沿用原权限、暂停和限额。总开关关闭时，已接管的待发任务暂停提交，重新启用后仍须通过原校验。',
        typeof control.compare_available==='boolean'?hint(control.compare_available?'公开帖文比较已获宿主授权。':'公开帖文比较等待宿主授权。'):null,
        control.editable!==true?hint('当前实例只能查看工作流状态。'):null,
        busy?note('正在保存工作流设置…'):notice?note(notice.message,notice.error):null,
        controls,
        typeof reminder?.configured==='boolean'?card('延期提醒会话',reminderStatus+(reminder.configured&&!reminder.active?' · 工作流暂停时不会恢复原任务':''),
          hint('在你想接收提醒的「欧鲸鲸的家」私有会话，直接发送「将当前会话设为延期提醒会话」。换绑或清除后，旧提醒记录仍可查，旧绑定不会恢复渠道任务。'),
          reminder.configured?button('清除提醒会话',()=>save('origin_reminder',false),busy||control.editable!==true||!onControlSaved):null):null)
    }
    const mcpToolScopes={tieba:'贴吧',bilibili:'B 站',qq:'QQ',general:'通用'}
    const mcpToolStatuses={
      pending:['待授权','pending'],approved:['已批准','success'],denied:['未获授权','neutral'],revoked:['已撤销','neutral'],
      expired:['已过期','neutral'],stale:['原任务已失效','warning'],
    }
    function moduleDisclosure(label,open,controls,toggle){
      return button(h('span',{className:'oj3-module-disclosure-icon','aria-hidden':true}),toggle,false,false,{
        className:'oj3-btn oj3-module-disclosure','aria-label':(open?'收起':'展开')+label,'aria-expanded':open,'aria-controls':controls,
      })
    }
    function ModuleMcpTools({scope,tools}){
      const [open,setOpen]=React.useState(false)
      const label=mcpToolScopes[scope],id=React.useId?React.useId():'oj3-mcp-tools-'+scope
      return h('li',{className:'oj3-row oj3-module-row oj3-module-tools'},
        h('div',{className:'oj3-module-summary'},h('div',{className:'oj3-module-description'},h('h4',null,'自建 MCP'))),
        moduleDisclosure(label+'自建 MCP',open,id,()=>setOpen(value=>!value)),
        h('ul',{id,className:'oj3-module-list oj3-module-children','aria-label':label+'自建 MCP',hidden:!open},
          open?(tools.length?tools.map(tool=>{
            const verified=tool.verified===true,staged=tool.status==='pending'&&!verified
            const approvals=tool.approval_route==='native_activity'&&tool.status==='pending'&&verified&&/^artifact:[a-f0-9]{64}$/.test(tool.id)
            const [status,tone]=staged?['尚未通过验证','neutral']:
              Object.hasOwn(mcpToolStatuses,tool.status)?mcpToolStatuses[tool.status]:['状态待核对','warning']
            const fixtures=verified&&Number.isSafeInteger(tool.fixtures)&&tool.fixtures>0?' · '+tool.fixtures+' 个样例':''
            const created=dateText(tool.created_at),expires=dateText(tool.expires_at)
            return h('li',{key:tool.id,className:'oj3-row oj3-module-row'},
              h('div',{className:'oj3-module-description'},h('strong',null,tool.name),
                hint([label,typeof tool.description==='string'?tool.description:null].filter(Boolean).join(' · ')),
                Array.isArray(tool.requested_permissions)&&tool.requested_permissions.length?h('ul',null,tool.requested_permissions.map(permission=>h('li',{key:permission},permission))):null,
                typeof tool.result_asset_id==='string'?hint(h(React.Fragment,null,'最近保存的私有结果 ',h('code',null,tool.result_asset_id))):null,
                hint([created?'创建 '+created:null,expires?'到期 '+expires:null].filter(Boolean).join(' · ')),
                approvals?hint(h(React.Fragment,null,'请在已绑定的延期提醒会话发送其中一条指令。',
                  h('br'),h('code',null,'允许启用工具 '+tool.id),h('br'),h('code',null,'拒绝启用工具 '+tool.id))):null),
              h('div',{className:'oj3-inline oj3-module-actions'},
                staged?null:h('span',{className:'oj3-badge oj3-activity-state','data-tone':verified?'success':'neutral'},
                  (verified?'已通过验证':'尚未通过验证')+fixtures),
                h('span',{className:'oj3-badge oj3-activity-state','data-tone':tone},status)))
          }):h('li',{className:'oj3-hint'},'暂无自建 MCP。')):null))
    }
    function ModuleCenter({modules,onNavigate,pluginNavigation,closeSettings,workflowControl,workflowTools,fetcher,onControlSaved,onModulesSaved,onRefresh}){
      const [pending,setPending]=React.useState(null),[notice,setNotice]=React.useState(null),[expanded,setExpanded]=React.useState({})
      const alive=useAlive(),gate=React.useRef(createOperationGate())
      const childListId=React.useId?React.useId():'oj3-module-children'
      function mutate(row,operation,label){
        if(!isManagedModule(row)||row.editable!==true||!onModulesSaved||gate.current.busy('module'))return
        if(nestedTiebaModeration(row)&&!installedModule(moduleRow(modules,'tieba')))return
        return gate.current.run('module',async()=>{
          setPending(row.id);setNotice(null)
          try{
            const result=await apiRequest('/modules',{id:row.id,operation,expected_revision:row.revision},{fetcher})
            const saved=moduleRow(result.modules,row.id)
            const expectedStatus=operation==='install'?'enabled':'not_installed'
            if(!isManagedModule(saved)||saved.revision<row.revision||saved.status!==expectedStatus)throw Error('未能核对模块状态，请刷新。')
            onModulesSaved(result.modules)
            if(alive.current)setNotice({message:row.title+'已'+label})
            await onRefresh?.().catch(()=>{})
          }catch(error){
            if(error.conflict){
              try{
                await onRefresh?.()
                if(alive.current)setNotice({message:'模块设置已刷新，请重新选择。',error:true})
              }catch{
                if(alive.current)setNotice({message:'模块设置已在别处修改，请刷新后重试。',error:true})
              }
            }else if(alive.current)setNotice({message:error.message,error:true})
          }finally{if(alive.current)setPending(null)}
        })
      }
      const rows=Array.isArray(modules)?modules.filter(row=>row&&typeof row.id==='string'&&typeof row.title==='string'):[]
      const moderation=rows.find(nestedTiebaModeration),tieba=moduleRow(rows,'tieba')
      const toolCatalog=Array.isArray(workflowTools)?workflowTools.filter(tool=>typeof tool?.id==='string'&&
        typeof tool.name==='string'&&tool.name.trim()&&Object.hasOwn(mcpToolScopes,tool.module)):null
      const groups=[['managed','可安装模块'],['optional','可选插件'],['built_in','内置模块']].map(([kind,title])=>
        [title,rows.filter(row=>row.kind===kind&&!nestedTiebaModeration(row))]).filter(([,group])=>group.length)
      const hasControls=validWorkflowControl(workflowControl)
      function renderRow(row){
        const managed=isManagedModule(row),optional=row.kind==='optional'
        const state=managed&&row.status==='disabled'?'not_installed':Object.hasOwn(moduleStatus,row.status)?row.status:'unavailable'
        const [status,tone]=row.id==='workflow'&&hasControls
          ?workflowControl.active?moduleStatus.enabled:workflowControl.enabled?['未生效','pending']:moduleStatus.disabled
          :moduleStatus[state]
        const [section,page,subpage]=typeof row.section==='string'?row.section.split('/'):[]
        const destination=NAV.find(([id])=>id===section)?.[2].find(([id])=>id===page)
        const installed=['enabled','disabled'].includes(state)
        const [operation,label]=managed?moduleOperations[state]??[]:[]
        const hasBundle=optional&&installed&&typeof row.package_name==='string'&&pluginPackageName.test(row.package_name)&&typeof pluginNavigation?.openBundle==='function'
        const hasList=optional&&!hasBundle&&typeof pluginNavigation?.openList==='function'
        const release=optional&&state==='not_installed'&&typeof row.release_url==='string'&&pluginReleaseUrl.test(row.release_url)?row.release_url:null
        const showModeration=row.id==='tieba'&&installedModule(row)&&!!moderation
        const toolScope=row.id==='workflow'?'general':['tieba','bilibili','qq'].includes(row.id)?row.id:null
        const scopeTools=toolScope?toolCatalog?.filter(tool=>tool.module===toolScope):null
        const showTools=!!scopeTools&&(toolScope==='general'||(managed?installedModule(row):installed)||scopeTools.length>0)
        const showChild=showModeration||showTools,open=expanded[row.id]===true,childrenId=childListId+'-'+row.id
        const canOpen=row===moderation?tiebaModerationAvailable(tieba,row):!managed||installedModule(row)
        const childInactive=row===moderation&&state==='enabled'&&row.active===false
        const statusText=managed&&state==='enabled'?'已安装':optional&&installed?'已安装 · '+status:status
        const location=childInactive?(tieba?.active!==false?'当前未生效。':'贴吧已暂停，吧务管理当前未生效。'):optional?({
          enabled:row.settings_label?'DSH 设置 → '+row.settings_label:'在 DSH 设置中打开该插件。',
          disabled:'可在 DSH 的「插件」页面启用。',
          not_installed:'在 DSH 的「插件 → 添加插件」中填入发布页的 .tgz 安装包链接。',
          unavailable:'可在 DSH 的「插件」页面核对安装状态。',
        })[state]:null
        return h('li',{key:row.id,className:'oj3-row oj3-module-row'},
          h('div',{className:'oj3-module-summary'},
            h('div',{className:'oj3-module-description'},h('h4',null,row.title),hint(row.description),hint(location)),
            h('div',{className:'oj3-inline oj3-module-actions'},
              h('span',{className:'oj3-badge oj3-activity-state','data-tone':childInactive?'pending':tone},statusText),
              destination&&!optional&&canOpen?
                button('打开'+(row===moderation?'吧务管理':destination[1]),()=>row===moderation?onNavigate(section,page,subpage):onNavigate(section,page)):null,
              operation?button(label,()=>mutate(row,operation,label),row.editable!==true||pending!==null||!onModulesSaved,
                operation==='install',{'aria-label':label+row.title}):null,
              hasBundle?button('查看插件',()=>{closeSettings?.();pluginNavigation.openBundle(row.package_name)}):null,
              hasList?button('打开插件管理',()=>{closeSettings?.();pluginNavigation.openList()}):null,
              release?h('a',{className:'oj3-btn oj3-module-link',href:release,target:'_blank',rel:'noopener noreferrer','aria-label':'查看'+row.title+'安装包'},'查看安装包'):null)),
          showChild?moduleDisclosure(row.title+'子模块',open,childrenId,()=>setExpanded(value=>({...value,[row.id]:value[row.id]!==true}))):null,
          showChild?h('ul',{id:childrenId,className:'oj3-module-list oj3-module-children',hidden:!open},
            open&&showModeration?renderRow(moderation):null,
            open&&showTools?h(ModuleMcpTools,{key:'mcp-tools',scope:toolScope,tools:scopeTools}):null):null)
      }
      const catalogue=groups.map(([title,group])=>
        h('section',{key:title,className:'oj3-card'},h('h3',null,title),h('ul',{className:'oj3-module-list'},group.map(renderRow))))
      return h(React.Fragment,null,pending?note('正在更新模块…'):notice?note(notice.message,notice.error):null,
        catalogue.length?catalogue:note('未读取到模块状态，请刷新。'),
        hasControls?h(WorkflowControls,{control:workflowControl,modules,fetcher,onControlSaved,onRefresh}):null)
    }

    const appearanceStorageKey='dsh-companion-unified.appearance'
    const appearanceModuleStorageKey=appearanceStorageKey+'.module'
    const appearances={
      classic:'经典',glass:'玻璃拟态',aurora:'极光界面',swiss:'瑞士国际主义',cyberpunk:'赛博终端',
      neumorphic:'新拟物柔光','soft-gradient':'柔雾渐层',ink:'水墨留白',isometric:'等距科技空间',
    }
    const validAppearance=value=>typeof value==='string'&&Object.hasOwn(appearances,value)
    function readAppearanceValue(key){
      try{return window.localStorage?.getItem(key)??null}catch{return null}
    }
    function saveAppearanceValue(key,value){
      try{if(window.localStorage?.getItem(key)!==value)window.localStorage?.setItem(key,value)}catch{}
    }
    function readAppearance(){
      const saved=readAppearanceValue(appearanceStorageKey)
      return validAppearance(saved)?saved:'classic'
    }
    function cachedAppearanceModule(){
      const known=readAppearanceValue(appearanceModuleStorageKey)
      return known==='enabled'||known===null&&readAppearance()!=='classic'
    }
    function appearancePreview(){
      return h('span',{className:'oj3-theme-preview','aria-hidden':true},
        h('span',{className:'oj3-theme-preview-head'},h('span',{className:'oj3-theme-preview-identity'},'欧鲸鲸'),
          h('span',{className:'oj3-theme-preview-motif'},h('span',null),h('span',null),h('span',null))),
        h('span',{className:'oj3-theme-preview-nav'},['首页','平台','主动活动','人设'].map(label=>h('span',{key:label},label))),
        h('span',{className:'oj3-theme-preview-overview'},
          h('span',{className:'oj3-theme-preview-card oj3-theme-preview-quick'},h('strong',null,'常用入口'),
            h('span',{className:'oj3-theme-preview-links'},['最近活动','设置平台','找记忆','托儿所'].map(label=>h('span',{key:label},label)))),
          h('span',{className:'oj3-theme-preview-card oj3-theme-preview-today'},h('strong',null,'今天'),
            h('span',{className:'oj3-theme-preview-metrics'},[['已用 Token','18,067'],['活动','6'],['心情','69']].map(([label,example])=>
              h('span',{key:label},h('span',null,label),h('b',null,example))))),
          h('span',{className:'oj3-theme-preview-card oj3-theme-preview-connections'},h('strong',null,'平台连接'),
            h('span',{className:'oj3-theme-preview-platforms'},['QQ','贴吧','B站'].map(label=>h('span',{key:label},label))))))
    }
    function AppearancePicker({value,onChange}){
      const group=React.useId()
      return card('选择主题','点击任意预览即可应用到设置界面。',
        h('fieldset',{className:'oj3-theme-grid'},h('legend',{className:'oj3-theme-legend'},'设置界面主题'),
          Object.entries(appearances).map(([id,label])=>h('label',{key:id,className:'oj3-theme-option','data-style':id},
            h('input',{type:'radio',name:group,value:id,checked:value===id,onChange:()=>onChange(id)}),
            appearancePreview(),h('span',{className:'oj3-theme-name'},label),
            h('span',{className:'oj3-theme-selection','aria-hidden':true})))))
    }
    const loadingPieces=(part,count)=>Array.from({length:count},(_,index)=>
      h('span',{key:index,className:'oj3-load-'+part,style:{'--oj-piece':index}}))
    const loadingArtwork={
      classic:()=>h('span',{className:'oj3-load-track'},h('span',{className:'oj3-load-sweep'})),
      glass:()=>loadingPieces('pane',3),
      aurora:()=>loadingPieces('curtain',3),
      swiss:()=>h('span',{className:'oj3-load-type-grid'},loadingPieces('tile',8)),
      cyberpunk:()=>h('span',{className:'oj3-load-terminal'},loadingPieces('signal',12),h('span',{className:'oj3-load-scan'})),
      neumorphic:()=>h('span',{className:'oj3-load-dial'},h('span',{className:'oj3-load-needle'})),
      'soft-gradient':()=>loadingPieces('orb',3),
      ink:()=>[...loadingPieces('wash',3),h('span',{className:'oj3-load-drop',key:'drop'})],
      isometric:()=>[h('span',{className:'oj3-load-base',key:'base'}),...loadingPieces('block',3)],
    }
    function PanelLoading({refreshing=false,appearance='classic'}={}){
      const theme=validAppearance(appearance)?appearance:'classic'
      return h('div',{className:'oj3-loading',role:'status','aria-atomic':true,'data-mode':refreshing?'refresh':'initial','data-loader':theme},
        h('div',{className:'oj3-loading-visual','aria-hidden':true},loadingArtwork[theme]()),
        h('p',{className:'oj3-loading-label'},refreshing?'正在刷新设置…':'正在加载设置…'))
    }

    function Panel({initialSnapshot=null,fetcher,initialSection='overview',initialPage,getPluginNavigation,closeSettings}={}){
      const first=NAV.find(row=>row[0]===initialSection)??NAV[0]
      const requestedPage=first[0]==='persona'&&['mood','hormone'].includes(initialPage)?'state':initialPage
      const firstPage=first[2].some(row=>row[0]===requestedPage)?requestedPage:first[2][0][0]
      const [section,setSection]=React.useState(first[0]),[requested,setPage]=React.useState(firstPage)
      const [snapshot,setSnapshot]=React.useState(()=>initialSnapshot??(!fetcher&&first[0]==='overview'?homePreview:null))
      const [activity,setActivity]=React.useState(initialSnapshot?.activity??null),[error,setError]=React.useState(''),[loading,setLoading]=React.useState(!initialSnapshot)
      const showingPreview=!!snapshot&&!initialSnapshot&&snapshot.loadSeq===undefined
      const [selectedTheme,setTheme]=React.useState(readAppearance),[bootAppearance]=React.useState(cachedAppearanceModule)
      const [tiebaTab,setTiebaTab]=React.useState('settings')
      const [activityError,setActivityError]=React.useState('')
      const tiebaModule=moduleRow(snapshot?.modules,'tieba'),moderationModule=moduleRow(snapshot?.modules,'tieba_moderation')
      const moderationActive=tiebaModerationAvailable(tiebaModule,moderationModule)
      const appearanceEnabled=snapshot?installedModule(moduleRow(snapshot.modules,'appearance')):bootAppearance
      const appearance=appearanceEnabled?selectedTheme:'classic'
      const traceAvailable=snapshot?.capabilities?.workflow_trace===true
      const navigation=NAV.find(row=>row[0]===section),pages=navigation[2].filter(([id])=>{
        if(id==='trace')return traceAvailable
        if(section==='modules'&&id==='appearance')return appearanceEnabled
        if(section==='platforms'||section==='persona'&&Object.hasOwn(NAMES,id)&&id!=='main')return platformAvailable(snapshot?.modules,id)
        return true
      })
      const page=pages.some(([id])=>id===requested)?requested:pages[0]?.[0]??null
      function changeAppearance(value){
        if(!appearanceEnabled||!validAppearance(value))return
        setTheme(value)
        saveAppearanceValue(appearanceStorageKey,value)
      }
      const alive=useAlive(),snapshotSeq=React.useRef(0),activitySeq=React.useRef(0),activityFlight=React.useRef(null)
      const shellLoadedSeq=React.useRef(initialSnapshot?.loadSeq??0),activityUpdated=React.useRef(null),partResults=React.useRef(new Map()),partEpoch=React.useRef(0)
      const shellRequest=React.useRef(null),paint=React.useRef({kind:'open',start:viewNow()})
      const [partError,setPartError]=React.useState(null)
      React.useEffect(()=>{
        const mark=paint.current
        if(!mark||!snapshot||loading||typeof window.requestAnimationFrame!=='function'||window.document?.visibilityState==='hidden')return
        let frame=window.requestAnimationFrame(()=>{frame=window.requestAnimationFrame(()=>{
          if(paint.current===mark&&window.document?.visibilityState!=='hidden'){
            recordView(mark.kind,viewNow()-mark.start);paint.current=null
          }
        })})
        return()=>window.cancelAnimationFrame(frame)
      },[section,page,!!snapshot,loading])

      async function reload(){
        shellRequest.current?.abort();const controller=newController();shellRequest.current=controller
        const seq=++snapshotSeq.current,activityVersion=++activitySeq.current
        const revision=previewRevision
        setError('');setPartError(null);setLoading(true)
        try{
          const result=await readSettingsSnapshot(fetcher,section==='overview',controller?.signal)
          if(!result.documents||!result.profiles)throw Error('设置还没读到，请刷新')
          if(alive.current&&seq===snapshotSeq.current){
            if(!fetcher&&result.home_summary&&revision===previewRevision)rememberHome(result)
            shellLoadedSeq.current=seq;setPartError(null)
            if(result.home_summary&&!result.home_summary.usage_pending)partResults.current.set('overview',{key:seq+':'+partEpoch.current+':overview',at:Date.now(),applied:true})
            setSnapshot(previous=>{
              const workflow_control=validWorkflowControl(result.workflow_control)&&previous?.workflow_control?.revision>result.workflow_control.revision
                ?previous.workflow_control:result.workflow_control
              const documents={...result.documents},profiles={...result.profiles}
              for(const [id,doc] of Object.entries(documents))if(previous?.documents?.[id]?.revision>doc.revision)documents[id]=previous.documents[id]
              for(const [id,row] of Object.entries(profiles)){
                const old=previous?.profiles?.[id]
                if(old?.own?.revision>row.own?.revision||old?.own?.revision===row.own?.revision&&old?.effective?.effective_revision>row.effective?.effective_revision)profiles[id]=old
              }
              return {...result,documents,profiles,loadSeq:seq,workflow_control,modules:mergeModuleRows(previous?.modules,result.modules)}
            })
            if(result.activity&&activityVersion===activitySeq.current){
              setActivity(previous=>result.activity_details===false?mergeCompactActivity(previous,result.activity):result.activity)
              if(result.activity_details!==false)setActivityError('')
            }
            setError('')
          }
          return result
        }catch(error){
          if(alive.current&&seq===snapshotSeq.current){
            if(error.httpStatus===401||error.httpStatus===403)setSnapshot(null)
            if(!controller?.signal.aborted&&paint.current?.kind==='open'){recordView('open',null);paint.current=null}
            setError(error.message)
          }
          throw error
        }
        finally{if(shellRequest.current===controller)shellRequest.current=null;if(alive.current&&seq===snapshotSeq.current)setLoading(false)}
      }
      function loadActivity(summary=false,freshFor=0){
        if(!alive.current||window.document?.visibilityState==='hidden')return Promise.resolve()
        const compact=summary===true,pending=activityFlight.current
        if(compact&&freshFor&&activityUpdated.current?.snapshot===snapshotSeq.current&&Date.now()-activityUpdated.current.at<freshFor)return Promise.resolve()
        if(pending){
          if(pending.seq===activitySeq.current&&(compact||!pending.compact))return pending.promise
          return pending.promise.then(()=>loadActivity(compact,freshFor))
        }
        const seq=++activitySeq.current
        const controller=newController()
        const promise=readActivity(fetcher,compact,controller?.signal).then(result=>{
          if(alive.current&&seq===activitySeq.current){
            activityUpdated.current={snapshot:snapshotSeq.current,at:Date.now()}
            const received=result.activity??result
            setActivity(previous=>result.activity_details===false?mergeCompactActivity(previous,received):received)
            setActivityError('')
          }
        }).catch(error=>{
          if(alive.current&&seq===activitySeq.current)setActivityError(error.message)
        }).finally(()=>{if(activityFlight.current?.seq===seq)activityFlight.current=null})
        activityFlight.current={seq,compact,promise,controller}
        return promise
      }
      const partFlights=React.useRef(new Map())
      const scope=snapshot?.deferred?(section==='overview'?'overview':section==='platforms'?page:section==='modules'&&page==='catalog'?'workflow':section==='persona'&&page==='state'?'hormone':null):null
      const homeBusy=snapshot?.home_summary?.usage_pending||Object.values(snapshot?.home_summary?.concurrency?.platforms??{}).some(lane=>lane.models||lane.publications)
        ||Object.values(snapshot?.home_summary?.platforms??{}).some(state=>state.status==='pending')
      React.useEffect(()=>{
        if(!scope||scope==='overview'&&showingPreview)return
        let current=true,timer
        const seq=snapshot.loadSeq??0,epoch=partEpoch.current,key=seq+':'+epoch+':'+scope
        function apply(entry){
          if(!entry||entry.applied||!current||!alive.current||shellLoadedSeq.current!==seq||partEpoch.current!==epoch)return
          entry.applied=true
          const data=entry.data
          setSnapshot(prev=>{
            if(scope==='overview')return {...prev,home_summary:data.overview}
            if(data.platform)return {...prev,overview:{...prev.overview,platforms:{...prev.overview.platforms,[data.platform]:data.state}}}
            if(scope==='hormone')return {...prev,overview:{...prev.overview,hormone:data.hormone}}
            const newer=prev.workflow_control?.revision>data.workflow_control?.revision
            return {...prev,workflow_control:newer?prev.workflow_control:data.workflow_control,workflow_tools:data.workflow_tools}
          })
        }
        function load(force=false){
          if(!current||window.document?.visibilityState==='hidden')return
          const cached=partResults.current.get(scope)
          if(!force&&scope==='overview'&&cached?.key===key&&Date.now()-cached.at<8000){apply(cached);return}
          if(partFlights.current.has(key))return
          setPartError(old=>old?.scope===scope?null:old)
          const controller=newController(),flight={controller}
          partFlights.current.set(key,flight)
          readPanelData('/panel-part?name='+scope,fetcher,'读取状态超时，请刷新重试',controller?.signal).then(data=>{
            if(!current||!alive.current||shellLoadedSeq.current!==seq||partEpoch.current!==epoch)return
            const entry={key,data,at:Date.now(),applied:false}
            partResults.current.set(scope,entry);setPartError(old=>old?.scope===scope?null:old);apply(entry)
          }).catch(err=>{
            if(current&&alive.current&&shellLoadedSeq.current===seq&&partEpoch.current===epoch)setPartError({scope,message:err.message})
          }).finally(()=>{
            if(partFlights.current.get(key)===flight)partFlights.current.delete(key)
          })
        }
        const refresh=()=>load(true)
        load()
        if(scope==='overview'&&homeBusy)timer=window.setInterval(refresh,8000)
        window.document?.addEventListener?.('visibilitychange',refresh)
        return()=>{
          current=false;if(timer!==undefined)window.clearInterval(timer)
          window.document?.removeEventListener?.('visibilitychange',refresh)
          partFlights.current.get(key)?.controller?.abort();partFlights.current.delete(key)
        }
      },[scope,showingPreview,snapshot?.loadSeq,snapshot?.partRevision,scope==='overview'&&homeBusy,fetcher])
      function mergeSaved(result){
        if(!alive.current)return
        const invalidate=!result.profiles&&['settings','platform_settings','activity','hormone'].includes(result.document?.type)
        if(invalidate){partEpoch.current++;partResults.current.clear();activityUpdated.current=null}
        setSnapshot(prev=>{
          const profiles={...prev.profiles},documents={...prev.documents}
          for(const [p,row] of Object.entries(result.profiles??{})){
            if((row.own?.revision??0)>=(profiles[p]?.own?.revision??0)&&(row.effective?.effective_profile_id!==profiles[p]?.effective?.effective_profile_id||(row.effective?.effective_revision??0)>=(profiles[p]?.effective?.effective_revision??0)))profiles[p]=row
          }
          const doc=result.document
          if(doc&&doc.revision>=(documents[doc.id]?.revision??0))documents[doc.id]=doc
          return {...prev,profiles,documents,...(invalidate?{partRevision:partEpoch.current}:{})}
        })
        return result
      }
      async function refreshProfiles(result){return mergeSaved(result?.profiles?result:await apiRequest('/profiles',undefined,{fetcher}))}
      const saveDocument=result=>result?.document?mergeSaved(result):reload()
      const loadActivitySummary=()=>loadActivity(true)
      React.useEffect(()=>{if(!initialSnapshot)reload().catch(()=>{});return()=>{shellRequest.current?.abort();activityFlight.current?.controller?.abort()}},[fetcher])
      React.useEffect(()=>{
        if(snapshot&&requested!==page&&(section==='platforms'||section==='persona'))setPage(page)
      },[snapshot,section,requested,page])
      React.useEffect(()=>{if(!moderationActive)setTiebaTab('settings')},[moderationActive])
      const appearanceStatus=moduleRow(snapshot?.modules,'appearance')?.status
      React.useEffect(()=>{
        if(appearanceStatus)saveAppearanceValue(appearanceModuleStorageKey,appearanceEnabled?'enabled':'disabled')
      },[appearanceStatus,appearanceEnabled])
      React.useEffect(()=>{
        function syncAppearance(event){
          if(event.key===appearanceStorageKey||event.key===null)setTheme(readAppearance())
          if(event.key===appearanceModuleStorageKey)reload().catch(()=>{})
        }
        window.addEventListener?.('storage',syncAppearance)
        return()=>window.removeEventListener?.('storage',syncAppearance)
      },[fetcher])
      const hasBusy=tasksOf(activity).some(busyTask)
      const showsActivity=!!snapshot&&section==='activity'&&['queue','budget'].includes(page)
      const showsDetailedActivity=showsActivity&&page==='queue'
      const compactActivity=snapshot?.activity_details===false,shouldPollActivity=showsActivity||section==='overview'&&!snapshot?.deferred&&hasBusy
      React.useEffect(()=>{
        if(!shouldPollActivity)return
        const doc=window.document
        const poll=()=>{void loadActivity(!showsDetailedActivity)}
        if(showsActivity&&compactActivity)poll()
        const timer=window.setInterval(poll,8000)
        doc?.addEventListener?.('visibilitychange',poll)
        return()=>{window.clearInterval(timer);doc?.removeEventListener?.('visibilitychange',poll)}
      },[shouldPollActivity,showsActivity,showsDetailedActivity,compactActivity,fetcher])
      async function refreshPanel(){
        const seq=snapshotSeq.current+1
        const result=await reload()
        if(alive.current&&seq===snapshotSeq.current&&showsDetailedActivity&&result.activity_details===false)await loadActivity()
      }
      const docs=snapshot?.documents??{},document=id=>docs[id],settings=docs.settings?.value??{}
      const form=(id,specId,title,subtitle,sectionContent)=>{
        const raw=FIELDS[specId]
        const spec=isManagedModule(moduleRow(snapshot?.modules,specId))
          ?{...raw,common:raw.common.filter(field=>field.path!=='enabled')}:raw
        return h(DocumentForm,{key:id+':'+title,document:document(id),spec,title,subtitle,sectionContent,onSaved:saveDocument,fetcher})
      }
      const navigate=(nextSection,nextPage,subpage,event)=>{
        if(nextSection!==section||nextPage!==page){
          const now=viewNow(),eventAt=event?.timeStamp
          paint.current=Object.hasOwn(viewSamples,nextSection)?{kind:nextSection,start:Number.isFinite(eventAt)&&eventAt>0&&eventAt<=now?eventAt:now}:null
        }
        setSection(nextSection);setPage(nextPage)
        setTiebaTab(nextSection==='platforms'&&nextPage==='tieba'&&subpage==='moderation'?'moderation':'settings')
      }
      let content=null
      if(snapshot){
        if(section==='overview')content=h(Overview,{snapshot,activity,onNavigate:navigate,onOpenPlatform:platform=>navigate('platforms',platform)})
        if(section==='persona'){
          const separateQQFollow=page==='qq'&&snapshot.capabilities?.qq_main_persona===true&&!!document('qq')
          if(page==='speech')content=form(settings.speech_document_id??'speech','speech','表达提醒')
          else if(page==='media')content=h(React.Fragment,null,form('settings','shared_media','共享表情与图库','QQ、B站和贴吧共用。'),h(MediaGallery,{fetcher}))
          else if(page==='state')content=h(CompanionState,{snapshot,
            moodForm:form(settings.mood_document_id??'mood','mood','心情设置'),
            hormoneForm:form('hormone','hormone','精力与压力设置')})
          else content=h(React.Fragment,null,
            separateQQFollow?h(QQMainPersona,{record:snapshot.profiles.qq,document:document('qq'),canManage:true,onSaved:refreshProfiles,fetcher}):null,
            h(PersonaForm,{key:page,platform:page,record:snapshot.profiles[page],master:snapshot.profiles.main?.own,showFollow:!separateQQFollow,onSaved:refreshProfiles,fetcher,dialogueStudy:snapshot.capabilities?.dialogue_style_preview===true}),
            snapshot.profiles[page]?.own&&!snapshot.profiles[page].own.follow_main?h(DocumentForm,{key:page+'-auto-edit',document:document('settings'),
              spec:personaAutoEditSpec(page),title:'自动改进人设',onSaved:saveDocument,fetcher}):null,
            snapshot.capabilities?.persona_export?h('details',{className:'oj3-details'},h('summary',null,'人设导出与检查'),h(OwnerInsights,{key:'export-'+page,platform:page,fetcher})):null)
        }
        if(section==='memory')content=page==='search'?h(MemorySearch,{fetcher}):page==='diary'?h(Diary,{fetcher}):page==='people'?h(People,{fetcher,sharing:settings.familiarity?.sharing,detailsAvailable:snapshot.capabilities?.people_detail===true,summaryAvailable:snapshot.capabilities?.people_summary===true}):page==='learning'?h(React.Fragment,null,snapshot.capabilities?.reply_learning===true?h(ReplyLearningList,{fetcher,onActivity:loadActivitySummary}):null,h(LearningItems,{snapshot,activity,onSaved:reload,onActivity:loadActivitySummary,fetcher}),foldSettings('学习设置',form(settings.learning_document_id??'learning','learning','学习来源'),form('learning-loop','learning_loop','整理与使用','自动整理遵守活动时段和额度。'))):form('settings','memory','记忆设置')
        if(section==='activity'){
          const replyLearning=snapshot.capabilities?.reply_learning===true?{fetcher,onChanged:loadActivity}:null
          content=page==='queue'?h(React.Fragment,null,card('最近活动',null,h(TaskList,{activity,onRefresh:loadActivity,replyLearning,readError:activityError})),snapshot.capabilities?.daily_report?h('details',{className:'oj3-details'},h('summary',null,'按日查看旧记录'),h(OwnerInsights,{report:true,fetcher})):null):page==='trace'?h(WorkflowTrace,{fetcher}):page==='school'?h(SchoolPanel,{fetcher}):form(settings.activity_document_id??'activity',page,page==='budget'?'额度设置':'日常安排')
          if(page==='budget'){
            const budget=activity?.budget??snapshot.overview?.budget??{},used=budget.autonomous_wakes,limit=document(settings.activity_document_id??'activity')?.value.budget?.daily_wake_limit??budget.daily_wake_limit
            content=h(React.Fragment,null,card('自动用量',null,tokenStats(budget),h('details',{className:'oj3-details'},h('summary',null,'手动与待确认用量'),hint('手动执行 '+printable(budget.manual_known_tokens)+' Token'),hint('手动待确认 '+printable(budget.manual_uncertain_tokens??0)+' Token'))),card('活动次数',null,h('div',{className:'oj3-statgrid'},stat('主动活动',Number.isSafeInteger(used)&&Number.isSafeInteger(limit)?used+' / '+limit:'—'),stat('手动执行',budget.manual_wakes),stat('回应消息',budget.incoming_wakes)),Number.isSafeInteger(used)&&Number.isSafeInteger(limit)?hint('还可主动 '+Math.max(0,limit-used)+' 次'):null),content)
          }
        }
        if(section==='platforms')content=page===null?card('平台连接','在模块管理中安装需要使用的平台。',
          button('打开模块管理',()=>navigate('modules','catalog'),false,true)):h(React.Fragment,null,
          h(AccountBinding,{key:page+'-binding',platform:page,snapshot,onSaved:reload,fetcher,readFailed:partError?.scope===page}),
          page==='qq'?form(settings.activity_document_id??'activity','qq_owner','主人'):null,
          form(settings.platform_document_ids?.[page]??page,page,NAMES[page]+'设置',undefined,
            page==='tieba'?{'自动看回复':h(TiebaInboxHealth,{snapshot})}:undefined),
          page==='qq'?foldSettings('查看 QQ 亲疏',h(QQAffinity,{key:'qq-affinity',fetcher})):
            foldSettings('手动操作：浏览、检查新消息',
              h(ManualRound,{key:page+'-round',platform:page,activity,capabilities:snapshot.capabilities,onActivity:loadActivity,fetcher,fixedWindow:settings.platform_chat_windows?.includes(page)===true}),
              h(InboxActions,{platform:page,snapshot,fetcher,onActivity:loadActivitySummary,onSaved:reload})),
          page==='tieba'?h(TiebaLocalIgnore,{document:document(settings.platform_document_ids?.tieba??'tieba'),fetcher,onSaved:saveDocument,readOnly:tiebaModule?.editable===false}):null,
          page==='tieba'?h(TiebaBlacklist,{fetcher}):null,
          page==='tieba'?foldSettings('查看各吧说话方式',h(TiebaAtmosphere,{snapshot,fetcher})):null,
          page==='bilibili'?foldSettings('B 站自动收件设置',form(docs.bilibili?.value?.bilibili?.inbox_document_id??'bilibili-inbox','inbox','自动看回复')):null)
        if(section==='platforms'&&page==='tieba'&&moderationActive){
          const showingModeration=tiebaTab==='moderation'
          content=h(React.Fragment,null,
            h('nav',{className:'oj3-actions',role:'tablist','aria-label':'贴吧设置分区'},
              ...[['settings','贴吧设置'],['moderation','吧务管理']].map(([value,label])=>
                button(label,()=>setTiebaTab(value),false,tiebaTab===value,{key:value,role:'tab','aria-selected':tiebaTab===value}))),
            showingModeration?h(TiebaModerationPanel,{fetcher,readOnly:moderationModule.editable!==true}):content)
        }
        if(section==='modules')content=page==='appearance'?h(AppearancePicker,{value:appearance,onChange:changeAppearance}):h(ModuleCenter,{modules:snapshot.modules,onNavigate:navigate,pluginNavigation:getPluginNavigation?.(),closeSettings,
          onModulesSaved:modules=>{if(alive.current)setSnapshot(previous=>({...previous,modules:mergeModuleRows(previous?.modules,modules)}))},
          workflowControl:snapshot.workflow_control,workflowTools:snapshot.workflow_tools,fetcher,onRefresh:reload,onControlSaved:value=>{
            if(alive.current)setSnapshot(previous=>!validWorkflowControl(previous?.workflow_control)||previous.workflow_control.revision>value.revision
              ?previous:{...previous,workflow_control:value})
          }})
        if(section==='portability')content=page==='update'?h(UpdateCheck,{snapshot,fetcher}):h(Portability,{key:page,page,capabilities:snapshot.capabilities,fetcher,onSaved:reload})
      }
      return h('div',{className:'oj3','data-appearance':appearance,'data-section':section,'data-page':page},
        h('header',{className:'oj3-head'},h('div',{className:'oj3-identity'},h('h2',null,'欧鲸鲸')),
          appearance==='isometric'?h('div',{className:'oj3-iso-scene','aria-hidden':true},
            ['mint','short','blue'].map(tone=>h('span',{key:tone,className:'oj3-iso-tower oj3-iso-tower--'+tone}))):null,
          h('div',{className:'oj3-head-actions'},
            button(showingPreview&&loading?'正在更新…':'刷新',()=>refreshPanel().catch(()=>{}),loading))),
        error?note(error,true):partError?.scope===scope?note(partError.message,true):null,loading&&!showingPreview?h(PanelLoading,{refreshing:!!snapshot,appearance}):null,
        !snapshot?(loading||error?null:note('设置暂时无法打开，请刷新。')):h(React.Fragment,null,
          h('nav',{className:'oj3-nav',role:'tablist','aria-label':'设置主导航'},NAV.map(([id,label,pages])=>h('button',{key:id,type:'button',role:'tab','aria-selected':section===id,className:'oj3-tab',onClick:event=>navigate(id,pages[0][0],undefined,event)},label))),
          h('div',{className:'oj3-layout','data-has-subnav':pages.length>1},pages.length>1?h('nav',{className:'oj3-subnav',role:'tablist','aria-label':navigation[1]+'分区'},pages.map(([id,label])=>h('button',{key:id,type:'button',role:'tab','aria-selected':page===id,className:'oj3-subtab',onClick:event=>navigate(section,id,undefined,event)},label))):null,h('main',{className:'oj3-content',key:section+':'+page,'aria-busy':loading},showsActivity&&activityError?note(activityError,true):null,content))))
    }
    return {inject:['slots','uiConversation'],Panel,ModuleCenter,ModuleMcpTools,AppearancePicker,PanelLoading,WorkflowControls,WorkflowTrace,WorkflowTraceRow,NAV,FIELDS,CSS,OwnerInsights,apiRequest,decodeField,buildPatch,createOperationGate,taskState,busyTask,DocumentForm,PersonaForm,QQMainPersona,ManualRound,InboxActions,ProgressBar,TaskProgress,AccountBinding,MemorySearch,Diary,People,PeopleDetail,peopleSummaryStatus,QQAffinity,Portability,TaskList,TaskAction,RecentEvent,HormoneState,LearningItem,LearningItems,ReplyLearningButton,ReplyCorrection,ReplyLearningList,TiebaAtmosphere,TiebaModerationPanel,TiebaModerationRules,UpdateCheck,SchoolPanel,MediaGallery,GalleryTile,GalleryPreview,resultUrl,platformActivityDefinition,PlatformActivityRow,PlatformRoundDock,PlatformRoundForm,
      apply(ctx){
        const style=document.createElement('style');style.setAttribute('data-plugin-css','companion-native-v3');style.textContent=CSS;document.head.appendChild(style)
        const slots=(typeof ctx.get==='function'?ctx.get('slots'):null)||ctx.slots,off=[()=>style.remove()]
        if(slots){
          const getPluginNavigation=()=>ctx.get?.('pluginNavigation')??ctx.pluginNavigation
          off.push(slots.inject('settings.section',()=>slots.register({name:'settings.section',id:'companion-unified',order:6,label:'欧鲸鲸'},({close}={})=>h(Panel,{getPluginNavigation,closeSettings:close}))))
          off.push(slots.inject('settings.section.icon',()=>slots.register({name:'settings.section.icon',id:'tieba-moderation'},
            ()=>h('span',{hidden:true,'data-oj-legacy-tieba-nav':''}))))
          off.push(slots.inject('plugins.bundle.config',()=>slots.register({name:'plugins.bundle.config',key:'dsh-companion-unified'},()=>h(Panel,{getPluginNavigation}))))
        }
        if(slots&&ctx.uiConversation?.events){
          off.push(slots.inject('conversation.chat.node',()=>slots.register({name:'conversation.chat.node',key:PLATFORM_ACTIVITY},PlatformActivityRow)))
          off.push(ctx.uiConversation.events.register(platformActivityDefinition))
          off.push(slots.inject('conversation.composer.dock',()=>slots.register({name:'conversation.composer.dock',id:'companion-platform-round'},PlatformRoundDock)))
        }
        let disposed=false;const dispose=()=>{if(disposed)return;disposed=true;clearHomePreview();for(const fn of off.reverse())try{fn?.()}catch{}}
        ctx.effect?.(()=>dispose,'companion-native-v3:client');return dispose
      },
    }
  },
})
