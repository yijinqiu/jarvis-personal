// Starter bookmarks for new users. Saved decks are local to each profile.
export const catalog=[
  {name:'GitHub',url:'https://github.com/'},
  {name:'MDN Web Docs',short:'MDN',url:'https://developer.mozilla.org/'},
  {name:'维基百科',url:'https://www.wikipedia.org/'},
  {name:'W3C',url:'https://www.w3.org/'},
  {name:'HTML 标准',short:'HTML',url:'https://html.spec.whatwg.org/'},
  {name:'Node.js',url:'https://nodejs.org/'},
  {name:'npm',url:'https://www.npmjs.com/'},
  {name:'Python 文档',short:'Python',url:'https://docs.python.org/3/'},
  {name:'Rust 文档',short:'Rust',url:'https://doc.rust-lang.org/'},
  {name:'Swift',url:'https://www.swift.org/'},
  {name:'Git',url:'https://git-scm.com/'},
  {name:'Docker 文档',short:'Docker',url:'https://docs.docker.com/'},
  {name:'Visual Studio Code',short:'VS Code',url:'https://code.visualstudio.com/'},
  {name:'React',url:'https://react.dev/'},
  {name:'Vue.js',url:'https://vuejs.org/'},
  {name:'WebKit',url:'https://webkit.org/'}
]

import {bindVoice,compactDraft} from './voice.js'
import {padControls} from './pad.js'
import {homeJobs} from './jobs.js'
import {isSingleLight,parseAndroidTask} from './android-tasks.js'
import {deviceRequest,deviceHelp} from './device-flow.js'
import {isWorkspaceRequest} from './workspace-intent.js'
import {isMacCommand} from './mac-intent.js'

// Keep these links within the iOS shell's PrivateOrigin.applicationURL allowlist.
// The other apps use Shortcuts set up by the owner, never a supplied URL or input.
const deviceTemplates=new Map([
  ['新建提醒','添加「添加新提醒事项」操作，将提醒内容设为「每次询问」。运行时在系统中填写内容。'],
  ['打开日历','添加「打开 App」操作，选取「日历」。'],
  ['打开地图','添加「打开 App」操作，选取「地图」。'],
  ['米家场景','在米家创建手动场景，添加到「快捷指令」并试运行。口令可填「关闭客厅灯」，名称填写场景对应的快捷指令名。']
])
const plain=text=>text.normalize('NFKC').trim().toLowerCase().replace(/\s+/g,'').replace(/[。!]+$/,'')
  .replace(/^(?:贾维斯,?)?(?:麻烦你|请帮我|请|帮我|帮忙)?/,'')
const sceneKey=t=>plain(t).replace(/^(?:运行|执行|启动)(?:米家)?(?:场景)?/,'')
  .replace(/^(?:用|通过)?米家(?:帮我)?/,'')
  .replace(/^(?:把|将)?(.+?)(关掉|关闭|打开|开启)$/,'$2$1')
  .replace(/^(?:关掉|关上|熄灭|关闭|关)(?:一下)?/,'关闭')
  .replace(/^(?:打开|开启|点亮|开)(?:一下)?/,'打开')
const validText=(s,max=64)=>typeof s==='string'&&s.length<=max&&s.trim()!==''&&
  !/[\p{Cc}\p{Cf}\p{Cs}\p{Zl}\p{Zp}]/u.test(s)&&!/(?:\w+:\/\/|^\s*(?:javascript|data|file|shortcuts):)/i.test(s)
export function shortcutURL(name){
  if(!validText(name))return null
  return 'shortcuts://run-shortcut?name='+encodeURIComponent(name)
}

function mapReply(text){
  // Preserve case and spaces in the place name. Only the fixed destination or
  // search argument is sent to Maps, with no origin, callback or current position.
  const match=text.trim().match(/^(?:贾维斯[，,]?\s*)?(?:麻烦你|请帮我|请|帮我|帮忙)?\s*(?:(?:在)?\s*(?:手机|iphone|平板|ipad|本机)\s*(?:上|里)?\s*)?((?:用?(?:苹果|Apple\s*)?地图\s*)?(?:导航到|规划路线到)|用?(?:苹果|Apple\s*)?地图\s*(?:搜索|查找))\s*[：:]?([\s\S]*)$/iu)
  if(!match)return null
  const value=match[2].trim().replace(/[。！]$/,'').trim()
  if(!validText(value,160))return {text:'请提供 1 至 160 个字符的地名或搜索词，不要输入链接。'}
  const route=match[1].endsWith('到')
  const url='https://maps.apple.com/?'+(route?'daddr':'q')+'='+encodeURIComponent(value)
  return {text:'点按后将「'+value+'」交给 Apple 地图。贾维斯不会读取或发送当前位置。',
    map:{url,label:route?'在地图中规划路线':'在地图中搜索'}}
}

// Match an address only at the start. Preserve the rest verbatim: a Safari
// search, a note, or a place name may itself mention another device.
const requestPrefix=/^(?:(?:贾维斯|jarvis)[,，:：]? *)?(?:(?:麻烦你?帮我|请帮我|请帮忙|帮我|帮忙|麻烦你|请) *)?/i
function address(text){
  const raw=text.trim().replace(requestPrefix,'')
  const head=raw.match(/^(?:(让|在|控制|用|打开|启动|执行|运行) *)?(?:(?:我的|家里的?|我家的?|这台) *)?(mac *book(?: *(?:pro|air))?|mac(?: *mini)?|苹果电脑|电脑|i?pad|平板(?:电脑)?|iphone|手机|(?:安卓|android) *(?:虚拟手机|手机|虚拟机|模拟器)?|本机|本设备|当前设备)(?![a-z0-9]) *(?:(?:上(?!一首|调|滑)|里|中) *的?|的)? *[,，:：]? */i)
  if(!head)return null
  const name=plain(head[2])
  const target=/^(?:安卓|android)/.test(name)?'android':/^(?:ipad|pad|平板)/.test(name)?'pad':/^(?:iphone|手机)/.test(name)?'phone':
    name.startsWith('macbook')?'book':/^(?:本机|本设备|当前设备)$/.test(name)?'here':'mac'
  const before=/^(?:打开|启动|执行|运行)$/.test(head[1])?head[1]:''
  const body=raw.slice(head[0].length).replace(requestPrefix,'')
  return body?{target,command:before+body,lead:head[1]}:null
}
function isCommand({command,lead,target}){
  const line=plain(command)
  if(target==='mac'&&isMacCommand(command))return true
  if(target==='android'&&(parseAndroidTask(command)||parseAndroidTask('让安卓手机'+command)))return true
  // Payloads may contain questions, URLs with '?', and multiline note text.
  if(/^(?:(?:在|用|使用)?(?:safari(?:浏览器)?|苹果浏览器)(?:里|中)?(?:打开|访问|搜)|(?:新建|添加|记)(?:一条|一个)?备忘录(?:[:：]|内容)|(?:在)?备忘录(?:里|中)?(?:新建|添加|记下|记录)(?:一条)?[:：])/.test(line))return true
  if(/[?？]|怎么|如何|为什么|能否|是否|可不可以|可以吗|吗$|呢$|什么|需要|多少钱|哪个|不要|别打开|不能|无法|是不是|会不会|能不能|好不好|有什么|有没有|哪里|哪种/.test(line))return false
  if(target==='android'&&/^(?:查看|查询|在|搜|找|买|点外卖|淘宝|京东|美团|饿了么)/.test(line))return true
  if(/^(?:把|将)?.+(?:打开|启动)(?:一下|吧|谢谢|就好|就行)?$/.test(line))return true
  return /^(?:打开|启动|运行|执行|新建|添加|播放|继续播放|恢复播放|暂停|上一首|下一首|切换?到[上下]一首|(?:把|将)?(?:音乐|苹果音乐|applemusic|quicktime(?:player|播放器)?)(?:播放|暂停|恢复|继续|上|下|切)|(?:取消|关闭|解除|开启)?静音|(?:把|将)?(?:系统)?(?:音量|声音)(?:设置|调|设为|提高|降低|增大|减小|静音)|关闭|关掉|开启|开灯|关灯|导航到|规划路线到|用?(?:apple|苹果)?地图(?:导航到|规划路线到|搜索|查找))/.test(line)||
    (/^(?:让|控制|在|用)$/.test(lead)&&validText(command))
}
export function chatTarget(text,selection='auto',here,preferHome=false){
  const fallback={target:selection,text}
  const first=address(text)
  if(!first){
    // Resolve only a complete, supported command. Explicitly selected
    // devices, configured light controls and owners' iOS aliases keep priority.
    if(selection!=='auto')return fallback
    const task=parseAndroidTask(text)
    if(!task||task.implicitHome&&preferHome)return fallback
    return {target:'android',text}
  }
  const second=address(first.command)
  const target=first.target==='here'?here:first.target
  if(second&&second.target!==first.target&&isCommand(second))
    return {...fallback,error:'一句指令中指定了不同设备，请只选择一台。'}
  if(!isCommand(first))return fallback
  if(first.target==='book')return {...fallback,error:'当前仅接入了 Mac mini，无法控制 MacBook。'}
  if(!['mac','pad','phone','android'].includes(target))
    return {...fallback,error:'这台设备不支持本机指令，请明确指定 Mac mini 或 iPad。'}
  if(selection!=='auto'&&selection!==target)
    return {...fallback,error:'所选设备与指令中指定的设备不同，请切换设备或修改指令。'}
  if(target==='phone'){
    // Legacy callers leave resolution of iPhone commands to deviceReply.
    if(here===undefined)return fallback
    if(here!=='phone')return {...fallback,error:'这条指令只能在对应的 iPhone 上发送。'}
  }
  return {target,text:first.command}
}

export function padReply(text,shortcuts=[],remote=false){
  const routed=chatTarget(text,'pad',remote?'other':'pad')
  if(routed.error)return {text:routed.error}
  const unsupported={text:'iPad 暂不支持这条指令。可打开微信、米家，使用地图，或运行已在这台 iPad 绑定的口令。'}
  const device=address(text)
  if(device&&device.target!=='pad'&&(remote||device.target!=='here'))return unsupported
  if(remote&&/[\p{Cc}\p{Cf}\p{Cs}\p{Zl}\p{Zp}]/u.test(text))return unsupported
  return deviceReply(routed.text,{platform:'iPad',shortcuts,pad:true,remote})||unsupported
}

export function deviceReply(text,{platform,shortcuts=[],lightsConfigured=false,pad=false,phone=false,remote=false}){
  const line=plain(text)
  const device=line.match(/^(?:在|打开)?(手机|iphone|平板|ipad)(?=上|里|的|打开|运行|执行|启动|新建|导航|用|地图|规划)/)?.[1]
  const target=device&&(['手机','iphone'].includes(device)?'iPhone':'iPad')
  if(target&&target!==platform)return {text:'这条指令指定了 '+target+'，请在对应设备上发送。当前设备没有执行。'}
  if(!['iPhone','iPad'].includes(platform))return null
  const local=line.replace(/^(?:在)?(?:手机|iphone|平板|ipad|本机)(?:上|里)?/,'')
    .replace(/^打开(?:手机|iphone|平板|ipad|本机)(?:上|里)?的?/,'打开')
  const explicit=pad||phone||line!==local
  const command=local.replace(/^(?:运行|执行|启动)快捷指令/,'')
  const template=command==='新建提醒事项'?'新建提醒':command
  const key=sceneKey(command)
  // A forwarded request may select only an explicitly bound alias. No
  // inferred scene name, light synonym, raw shortcut name or setup action.
  const aliases=remote?[line,local,command]:[line,local,command,template]
  const exact=shortcuts.filter(x=>validText(x?.label)&&aliases.includes(plain(x.label)))
  const matches=exact.length||remote?exact:shortcuts.filter(x=>key&&sceneKey(x.label)===key)
  if(matches.length){
    if(remote&&matches.length>1)return {text:'这条口令匹配了多个快捷指令，请在 iPad 上设置不同的口令。'}
    const choices=matches.filter(x=>shortcutURL(x.name))
    if(!choices.length)return {text:'这个快捷指令名称无效，请移除后重新绑定。'}
    if(choices.length>1)return {text:'匹配到多个快捷指令，请核对名称后选择一项。',choices}
    return {text:'点按下方按钮在这台 '+platform+' 上运行，结果请在对应 App 中核对。',shortcut:choices[0]}
  }
  if(/^打开米家(?:app)?$/.test(local))return {text:'点按打开本机米家。如未响应，请检查是否已安装米家。',mobile:'米家'}
  if(explicit&&/^打开微信(?:app)?$/.test(local))return {text:'点按在这台 '+platform+' 上打开微信。',mobile:'微信'}
  const map=mapReply(text)
  if(map)return map
  if(remote)return null
  if(/^(?:运行|执行)(?:米家)?场景.{1,36}$/.test(local)){
    const name=text.trim().replace(/^.*?(?:运行|执行)(?:米家)?场景/,'').replace(/[。！]$/,'').trim()
    if(!shortcutURL(name))return {text:'请使用已保存在「快捷指令」中的场景名称。'}
    return {text:'如果「'+name+'」已保存在苹果快捷指令中，点下方运行。结果请在米家核对。',shortcut:{name}}
  }
  const light=sceneKey(local)
  if((!lightsConfigured||explicit)&&/^(?:打开|关闭)[\p{Script=Han}0-9]{0,16}灯(?:光|带)?$/u.test(light))
    return {text:'如已在快捷指令里保存同名米家场景，可点按运行。名称不同可先绑定。',shortcut:{name:light},bind:light}
  if(deviceTemplates.has(template)||local!==command||(explicit&&/^(?:打开|启动|新建|运行|执行)/.test(local))){
    return {text:'本机还没有绑定这条口令。请先在「快捷指令」App 里创建并试运行，再回来绑定。',bind:validText(template)?template:''}
  }
  if(phone)return {text:'iPhone 暂不支持这条指令。请先绑定本机快捷指令，或指定 Mac mini 操作。'}
  return null
}

export function controls({$,el,button,api,toast,popup,android,account,prefs,savePrefs,projectList,workspace,show,hostWindow,platform}){
  const log=$('quickMessages'),draft=$('question')
  let epoch=0,busy=false,history=[],voices=[],selectedTarget='auto',selectionId=0
  const update=message=>{$('quickStatus').textContent=message}
  function normal(){
    const value=draft.value?.trim()
    const route=!busy&&value&&selectedTarget==='auto'?homeRoute(value,'auto'):null
    const hint=route&&!route.error&&route.preview
    $('quick').classList.toggle?.('routePreview',!!hint)
    update(busy?'处理中':hint?'自动 · '+hint:history.length?'对话中':account()?.portal?'就绪':'本机')
  }
  function resize(){
    draft.style.height='auto';draft.style.height=Math.min(130,draft.scrollHeight)+'px'
    $('quickForm').classList.toggle?.('nonempty',!!draft.value.trim())
    if(!busy)normal()
  }
  // The recorder never enters document flow: the pressed button must stay under
  // the user's finger. Choose the side with room before voice.js shows feedback.
  function positionVoice(){
    const form=$('quickForm'),feedback=$('quickVoice')
    if(!form.getBoundingClientRect)return
    const rect=form.getBoundingClientRect(),viewport=globalThis.visualViewport
    const top=viewport?.offsetTop||0,bottom=top+(viewport?.height||globalThis.innerHeight)
    const above=Math.max(0,rect.top-top-18),below=Math.max(0,bottom-rect.bottom-18)
    feedback.classList.toggle('voiceBelow',below>above)
    feedback.style.setProperty('--voice-room',Math.max(80,Math.max(above,below))+'px')
  }
  $('speak').addEventListener?.('pointerdown',positionVoice,{capture:true})
  $('speak').addEventListener?.('keydown',event=>{if(event.key===' '||event.key==='Enter')positionVoice()},{capture:true})
  function txt(role,text){
    const p=el('article','',role)
    p.append(el('b',role==='mine'?'我':'JARVIS'),el('div',text))
    log.append(p)
    while(log.children.length>30)log.firstChild.remove()
    $('quick').classList.add('talking')
    if(role==='mine'&&globalThis.matchMedia?.('(max-width: 760px)').matches)expand(true)
    scroll()
    return p
  }
  function scroll(){requestAnimationFrame(()=>{$('chatStage').scrollTop=$('chatStage').scrollHeight})}
  function wait(value){
    busy=value;normal()
    $('ask').disabled=value
    $('speak').disabled=value
    $('jobScope').disabled=value
    if(account()?.portal?.models)$('homeModel').disabled=value||$('homeModel').dataset.ready!=='true'
    for(const b of document.querySelectorAll('#chatTargets button'))b.disabled=value
    for(const b of document.querySelectorAll('[data-ask]'))b.disabled=value
    for(const b of document.querySelectorAll('#targetOptions [data-command]'))b.disabled=value
  }
  let pendingPlan
  function releasePlan(){
    pendingPlan?.()
    pendingPlan=null
  }
  function reset(cancel=false){
    releasePlan()
    if($('shortcutResult')){$('shortcutResult').hidden=true;$('shortcutResult').replaceChildren()}
    if($('chatSettings'))$('chatSettings').open=false
    if(cancel&&busy&&!account()?.portal?.agent)api('cancel-answer').catch(()=>{})
    jobs.reset()
    if(cancel){pad.reset();selectTarget('auto')}
    epoch++;history=[];wait(false);log.replaceChildren();draft.value='';resize()
    $('quick').classList.remove('talking')
    expand(false)
    voices[0]?.cancel();$('quickVoice').hidden=true
  }
  const apple=['iPhone','iPad'].includes(platform)
  const here=()=>platform==='iPhone'?'phone':platform==='iPad'?'pad':account()?.admin?'mac':'other'
  const localReply=text=>deviceReply(text,{platform,shortcuts:prefs().shortcuts,
    lightsConfigured:account()?.portal?.lan?.configured||account()?.portal?.house?.configured})
  function homeRoute(text,selection){
    const portal=account()?.portal
    const task=selection==='auto'&&!address(text)&&parseAndroidTask(text)
    const local=task?.implicitHome&&apple?localReply(text):null
    const configured=portal?.lan?.configured||portal?.house?.configured
    const bound=!!(local?.choices||local?.shortcut&&!local.bind)
    if(bound)return {target:'auto',text,preview:platform+' 快捷指令'}
    const plan=portal?.devicePlans&&deviceRequest(text,selection)
    if(portal?.devicePlans&&['auto','mac','android'].includes(selection)&&deviceHelp(text))
      return {target:'capabilities',text,preview:'设备权限'}
    if(plan?.error)return {error:plan.error}
    if(plan?.steps?.length>1){
      const both=new Set(plan.steps.map(s=>s.target)).size>1
      return {target:'plan',text,selection,preview:both?'Mac mini + 安卓':plan.steps[0].target==='mac'?'Mac mini':'安卓'}
    }
    if(isSingleLight(task)&&(android?.allowed()||portal?.miLight||task.implicitHome&&configured)){
      // Only the Mac knows the configured devices. Send the original
      // command without project scope, conversation history or model choice.
      return {target:'light',text,preview:task.implicitHome&&configured?'核对灯具 · 未匹配转安卓米家':'安卓 · 米家'}
    }
    const prefer=task?.op!=='launch'&&configured||!!(local&&!android?.allowed())
    const route=chatTarget(text,selection,here(),prefer)
    if(route.error)return route
    if(route.target==='android'&&selection==='auto'&&portal?.miLight&&isSingleLight(parseAndroidTask(text)))
      return {target:'light',text,preview:'安卓 · 米家'}
    if(portal?.workspaceSync&&['auto','mac'].includes(route.target)&&isWorkspaceRequest(route.text))
      return {target:'workspace',text:route.text,preview:'工作台 · 检查同步'}
    if(route.target==='auto'&&isMacCommand(text)&&!quickReply(text))
      return {target:'mac',text,preview:'Mac mini'}
    if(plan?.steps?.length===1){
      const step=plan.steps[0]
      const direct=route.target==='mac'&&isMacCommand(route.text)||
        route.target==='android'&&parseAndroidTask('让安卓手机'+route.text)
      if(!direct&&!(route.target==='auto'&&quickReply(text))){
        if(step.intent&&step.intent.op!=='help')
          return {target:step.target,text:step.target==='mac'?step.command:step.body,preview:step.target==='mac'?'Mac mini':'安卓'}
        return {target:'plan',selection,text,preview:step.target==='mac'?'Mac mini':'安卓'}
      }
    }
    if(route.target==='android'){
      const app=parseAndroidTask(route.text)?.app
      const name={mihome:'米家',xhs:'小红书',taobao:'淘宝',eleme:'淘宝闪购',qinlin:'亲邻开门'}[app]
      route.preview=name?'安卓 · '+name:'安卓'
    }else route.preview={pad:'iPad',phone:'iPhone',mac:'Mac mini'}[route.target]
    return route
  }
  function mobileLink(name='米家'){
    const link=el('a','打开'+name+' ↗','runShortcut')
    link.href=name==='米家'?'mihome://':'weixin://'
    link.target='_blank';link.rel='noopener noreferrer'
    return link
  }
  function quickReply(text){
    if(/^(?:打开|查看|连接|启动)(?:安卓|android)(?:虚拟手机|手机|虚拟机|模拟器)$/.test(plain(text)))
      return android?.allowed()?{android:true,text:'在手机面板中启动或连接安卓手机。'}:{text:android?.accessReason?.()||'请使用已授权的管理设备。'}
    const local=localReply(text)
    if(local)return local
    if(/^(?:项目状态|正在运行的项目|哪些项目在执行|任务状态)[?？。]?$/.test(text)){
      const items=projectList()
      if(!items)return {text:'正在获取项目列表，请稍后再试。'}
      const list=items.filter(p=>p.active)
      return {text:list.length?'共 '+list.reduce((count,p)=>count+p.active,0)+' 项执行中\n'+list.map(p=>p.name+' · '+p.active+' 项执行中').join('\n'):'当前列表没有执行中的任务。',page:'activity'}
    }
    if(/^(打开|查看|进入)?(远控|远程桌面|远程控制)[。！]?$/.test(text))return {text:'打开远程桌面后，可检查 Mac 权限并手动连接。',page:'remote'}
    if(/^打开/.test(text)){
      const name=text.slice(2).trim().replace(/[。！]$/,'')
      const site=prefs().sites.find(s=>s.name===name||s.short===name)
      if(site)return {text:'找到 '+site.name+'。',site}
    }
    return null
  }
  function shortcutLink(shortcut){
    const url=shortcutURL(shortcut.name)
    if(!url)return el('small','名称无效，请重新绑定')
    const link=el('a','运行「'+shortcut.name+'」','runShortcut')
    link.href=url
    link.target='_blank';link.rel='noopener noreferrer'
    return link
  }
  function mapLink({url,label}){
    const link=el('a',label+' ↗','runShortcut')
    // Keep Maps out of speculative prefetch and DNS resolution. A genuine link
    // activation (required by the WKWebView bridge) supplies the URL at tap time.
    link.href='#';link.target='_blank';link.rel='noopener noreferrer'
    link.onclick=event=>{
      if(!event.isTrusted){event.preventDefault();return}
      link.href=url
      setTimeout(()=>{link.href='#'},0)
    }
    return link
  }
  const jobs=homeJobs({$,api,account,txt,el,button,scroll,wait,toast})
  const pad=padControls({$,el,button,api,account,platform,toast,scroll,
    resolve:text=>padReply(text,prefs().shortcuts,true),
    linkFor:a=>a.mobile?mobileLink(a.mobile):a.map?mapLink(a.map):shortcutLink(a.shortcut)})
  function selectTarget(target){
    selectedTarget=target
    normal()
    $('quick').dataset.target=target
    if($('chatTargetLabel'))$('chatTargetLabel').textContent={auto:'自动',mac:'Mac mini',pad:'iPad',android:'安卓'}[target]||'自动'
    jobs.target(target)
    syncContext()
    const seq=++selectionId
    const hint=$('targetHint'),options=$('targetOptions')
    for(const b of document.querySelectorAll('#chatTargets [data-target]'))
      b.setAttribute('aria-pressed',String(b.dataset.target===target))
    $('chatPresets').hidden=false
    hint.hidden=options.hidden=target==='auto'
    hint.replaceChildren();options.replaceChildren()
    draft.placeholder=account()?.portal?'输入问题，或直接下指令…':'请在 Mac 上重启贾维斯'
    if(target==='auto')return
    function preset(command){
      const b=button(command,'',()=>submit(command,true))
      b.dataset.command=command;b.disabled=busy
      options.append(b)
    }
    if(target==='android'){
      draft.placeholder='例如，在淘宝搜索牛奶'
      hint.textContent='在 Mac 上的安卓手机执行。请亲自登录、提交订单和付款。'
      if(account()?.portal?.devicePlans){preset('查看运行状态');preset('回到桌面')}
      preset('打开米家');preset('查看客厅摄像头');preset('在淘宝搜索牛奶');preset('打开淘宝闪购')
      options.append(button('手机面板','',android.open))
    }else if(target==='mac'){
      hint.textContent=account()?.portal?.agent?'应用控制需确认，项目排查直接执行':'在 Mac mini 上执行 · 发送后请核对并确认'
      draft.placeholder='例如，音量调到 30%'
      if(account()?.portal?.devicePlans){preset('当前音量是多少');preset('正在运行哪些应用')}
      preset('暂停音乐');preset('打开备忘录')
      options.append(button('更多操作','',()=>$('macApps').click()))
    }else{
      draft.placeholder='输入 iPad 口令或已绑定的快捷指令'
      preset('打开米家');preset('打开微信')
      if(platform==='iPad'){
        hint.append(el('span','在这台 iPad 上操作'))
        options.append(button('快捷指令','',()=>shortcuts()))
        if(account()?.portal?.pad){
          const receive=button('','',()=>{pad.toggle();render()})
          receive.id='padReceive'
          const render=()=>{
            receive.setAttribute('aria-pressed',String(pad.receiving()))
            receive.textContent=pad.receiving()?'接收已开':'接收已关'
          }
          render();hint.append(receive)
        }
      }else{
        hint.textContent='正在查找 iPad…'
        options.append(button('刷新设备','',()=>selectTarget('pad')))
        pad.list().then(targets=>{
          if(seq===selectionId)hint.textContent=targets.length?targets.length+' 台 iPad 在线 · 需在平板确认':'请在 iPad 前台打开贾维斯并开启接收'
        }).catch(e=>{if(seq===selectionId)hint.textContent=e.message})
      }
    }
    scroll()
  }
  function syncContext(){
    const summary=$('chatScopeSummary'),scope=$('jobScope')
    if(summary)summary.textContent=$('jobBar').hidden?'':scope.selectedOptions[0]?.textContent||''
  }
  if($('deviceHelp'))$('deviceHelp').onclick=()=>{
    if(busy)return
    $('chatSettings').open=false
    txt('reply',capabilities().text)
  }
  $('jobScope').onchange=syncContext
  for(const b of document.querySelectorAll('#chatTargets [data-target]'))b.onclick=()=>selectTarget(b.dataset.target)
  function capabilities(){
    const mac=account()?.portal?.macControl,phone=android?.allowed()
    return {text:[
      mac?'Mac mini · 已允许。可以查音量和应用状态、隐藏或显示应用、切换标签页、调节音量和控制播放。':
        'Mac mini · 请先在主机开启远程查看和键鼠控制。',
      phone?'安卓手机 · 已允许。可以查运行状态、打开米家、查看灯光、返回桌面和滑动页面。':
        '安卓手机 · '+(android?.accessReason?.()||'请使用已授权设备。'),
      mac&&phone?'也可以说「查询 Mac mini 当前音量，然后查看安卓手机运行状态」。确认后按顺序执行。':''
    ].filter(Boolean).join('\n')}
  }
  function planControls(row,answer,n){
    const owner=account()?.id
    const send=op=>api('answer',{mode:'devicePlan',op,id:answer.id})
    let timer,used=false
    const disable=()=>{
      clearTimeout(timer)
      used=true;yes.disabled=no.disabled=true
      if(pendingPlan===invalidate)pendingPlan=null
    }
    const invalidate=()=>{
      disable()
      yes.textContent='已失效'
      if(account()?.id===owner)send('cancel').catch(()=>{})
    }
    async function decide(op){
      if(used||busy||n!==epoch||owner!==account()?.id||document.hidden||!row.isConnected)return
      disable()
      wait(true)
      const receipt=txt('waiting',op==='run'?'正在按顺序操作设备…':'正在取消…')
      try{
        const result=await send(op)
        if(n!==epoch||owner!==account()?.id)return
        receipt.className='reply'
        receipt.children[1].textContent=result.text
        if(op==='run'&&answer.android&&android?.allowed())receipt.append(button('查看安卓手机','',android.view))
      }catch(e){
        if(n!==epoch||owner!==account()?.id)return
        receipt.className='warning'
        receipt.children[1].textContent=e.status?e.message:'连接中断，未自动重发。请核对设备当前状态。'
      }finally{if(n===epoch){wait(false);scroll()}}
    }
    const yes=button('确认执行 '+answer.count+' 步','main',()=>decide('run'))
    const no=button('取消执行','',()=>decide('cancel'))
    const actions=el('div','','padChoices')
    actions.append(yes,no);row.append(actions)
    pendingPlan=invalidate
    timer=setTimeout(()=>{if(!used){disable();yes.textContent='已过期'}},60000)
  }
  async function submit(text,fromPreset=false,macOnly=false){
    text=text.trim()
    if(!text||busy)return
    releasePlan()
    const notice=$('toast')
    if(notice?.textContent==='已放入草稿，确认后发送')notice.hidden=true
    if($('chatSettings'))$('chatSettings').open=false
    voices[0]?.cancel()
    if(!fromPreset){draft.value='';resize();$('quickVoice').hidden=true}
    const n=epoch
    txt('mine',text)
    const loading=txt('waiting','处理中…')
    wait(true)
    try{
      const route=homeRoute(text,macOnly?'mac':selectedTarget)
      if(route.error){
        loading.remove();txt('warning',route.error)
        if(!fromPreset&&!draft.value){draft.value=text;resize()}
        return
      }
      if(route.target==='pad'&&platform!=='iPad'){
        loading.remove()
        await pad.propose(route.text,txt('reply','正在查找 iPad…'))
        return
      }
      const local=route.target==='pad'?padReply(route.text,prefs().shortcuts):
        route.target==='phone'?(deviceReply(route.text,{platform,shortcuts:prefs().shortcuts,phone:true})||
          {text:'这台 iPhone 暂不支持该操作，请先绑定快捷指令。'}):
        route.target==='auto'?quickReply(text):null
      let answer=local
      if(route.target==='capabilities'){
        answer=capabilities()
      }else if(route.target==='plan'){
        loading.children[1].textContent='正在核对设备和操作…'
        answer=await api('answer',{mode:'devicePlan',op:'prepare',selection:route.selection,text})
      }else if(route.target==='workspace'){
        answer=await api('answer',{mode:'workspace',op:'scan',text:route.text})
      }else if(route.target==='light'){
        answer=await api('answer',{mode:'chat',text})
      }else if(route.target==='mac'&&isMacCommand(route.text)){
        answer=await api('answer',{mode:'mac',text:route.text})
      }else if(route.target==='android'){
        // An unsupported phone command must never become a background Codex task.
        if(!android?.allowed()){
          loading.remove()
          txt('reply','已识别为安卓任务，当前没有执行。'+(android?.accessReason?.()||'请使用已授权的管理设备。'))
          scroll()
          return
        }
        answer=await api('answer',{mode:'mac',text:'让安卓手机'+route.text})
      }else if(!answer){
        if(!account()?.portal)throw Error('请先在 Mac 上退出并重新打开新版贾维斯。')
        if(route.target==='mac'&&!account().portal.pad)throw Error('请先将 Mac mini 主程序更新到最新版。')
        const payload=route.target==='mac'?{text:route.text,mode:'mac'}:{text,mode:'chat',history}
        answer=account().portal.agent?await jobs.ask(payload,loading):await api('answer',payload)
        if(!answer)return
        if(answer.house&&account()?.portal?.version<5&&!account().portal.house.configured){
          answer.text='可以在 iPhone 或 iPad 上绑定米家场景。要直接查询兼容灯具的状态，请在 Mac 开启新版贾维斯并添加灯具。'
        }
      }
      if(epoch!==n)return
      loading.remove()
      const row=txt('reply',answer.text)
      if(route.target==='plan'&&answer.devicePlan===true){
        planControls(row,answer,n);scroll();return
      }
      if(route.target==='workspace'&&answer.workspace&&workspace){
        workspace.render(row.lastChild,answer)
        await workspace.sync().catch(e=>toast(e.message))
        scroll()
        return
      }
      if(answer.chat){
        history.push({role:'user',text:text.slice(0,2200)},{role:'assistant',text:answer.text.slice(0,2200)})
        history=history.slice(-8)
      }
      if(answer.action){
        const label=answer.action.label
        const concise=answer.mac&&answer.text.includes(label)&&(label.length>60||label.includes('\n'))
        const yes=button(concise?'确认在 Mac 上执行':'确认'+label,'main',async()=>{
          yes.disabled=true
          try{
            const data=answer.android||answer.miLight?await api('answer',{mode:answer.miLight?'miLight':'android',op:'confirm',id:answer.action.id}):
              await api(answer.mac?'confirm-mac':answer.lan?'confirm-lan':'confirm-light',{id:answer.action.id})
            if(epoch===n){
              const reply=txt('reply',data.text)
              if(answer.android&&android?.allowed())reply.append(button('查看安卓手机','',android.view))
            }
          }catch(error){
            if(epoch!==n)return
            const warning=txt('warning',error.message)
            if(answer.android&&android?.allowed())warning.append(button('查看安卓手机','',android.open))
          }
        })
        row.append(yes)
        setTimeout(()=>{if(yes.isConnected&&!yes.disabled){yes.disabled=true;yes.textContent='已过期，请重新询问'}},60000)
      }
      if(answer.android&&!answer.action&&android?.allowed())row.append(button('查看安卓手机','',android.open))
      // A chat response cannot supply a local app, shortcut, or navigation URL.
      if(local?.mobile)row.append(mobileLink(local.mobile))
      if(local?.map)row.append(mapLink(local.map))
      if(local?.shortcut)row.append(shortcutLink(local.shortcut))
      if(local?.bind!==undefined)row.append(button(local.shortcut?'绑定其他场景':'设置设备快捷指令','',()=>shortcuts(local.bind)))
      if(local?.choices)for(const choice of local.choices)row.append(shortcutLink(choice))
      if(local?.page)row.append(button(local.page==='remote'?'打开远程桌面':'查看全局执行中','',()=>show(local.page)))
      if(local?.site){
        const a=el('a',new URL(answer.site.url).hostname+' ↗','runShortcut')
        a.href=answer.site.url;a.target='_blank';a.rel='noopener noreferrer';row.append(a)
      }
      if(answer.house&&!account().portal.house.configured&&apple){
        row.append(mobileLink(),button('选择米家场景','',()=>shortcuts('米家场景')))
      }
      scroll()
    }catch(e){
      if(n!==epoch)return
      loading.remove()
      if(!fromPreset&&!draft.value){draft.value=text;resize()}
      txt('warning',e.message)
    }finally{if(n===epoch)wait(false)}
  }
  $('quickForm').onsubmit=e=>{e.preventDefault();submit(draft.value)}
  draft.oninput=resize
  draft.onkeydown=e=>{if(e.key==='Enter'&&(e.ctrlKey||e.metaKey)&&!e.isComposing){e.preventDefault();submit(draft.value)}}
  $('resetChat').onclick=async()=>{
    const n=epoch
    if(busy&&!jobs.active()&&account()?.portal?.agent&&selectedTarget!=='pad')return toast('正在核对请求，请稍后再清空。')
    if((log.childElementCount||draft.value||busy)&&!confirm(jobs.active()||busy?'停止当前请求并清空对话？已写入的改动会保留。':'清空临时对话和草稿？'))return
    $('resetChat').disabled=true;wait(true)
    try{
      await jobs.clear()
      if(epoch===n){reset(true);toast('已新建空白对话')}
    }catch{
      if(epoch===n){wait(jobs.active());toast('清空未确认，请核对连接后再试。')}
    }finally{$('resetChat').disabled=false}
  }
  function expand(wide){
    $('home').classList.toggle('focusChat',wide)
    $('wideChat').setAttribute('aria-pressed',String(wide))
    $('wideChat').title=wide?'收起对话':'展开对话'
    $('wideChat').setAttribute('aria-label',$('wideChat').title)
    if($('quick').classList.contains('agent'))$('wideChat').textContent=wide?'收起':'记录'
    $('home').scrollTop=0
    scroll()
  }
  $('wideChat').onclick=()=>expand(!$('home').classList.contains('focusChat'))
  function fillDraft(text,target){
    if(busy)return
    if(target)selectTarget(target)
    const current=draft.value.trim()
    const value=current&&current!==text?current+'\n'+text:text
    if(value.length>draft.maxLength){toast('草稿已满，请先编辑现有文字。');return}
    draft.value=value;resize();draft.focus();draft.setSelectionRange(value.length,value.length)
    toast('已放入草稿，确认后发送')
  }
  for(const b of document.querySelectorAll('[data-ask]'))b.onclick=()=>fillDraft(b.dataset.ask,b.dataset.draftTarget)
  // Physical controls are separate from the composer, model, transcript and
  // caller-selected chat target. Only a trusted tap here can redeem a door ticket.
  const shortcutsRow=[...document.querySelectorAll('#chatPresets [data-shortcut]')]
  let shortcutBusy=false,nextDoorTap=0
  async function doorTicket(request){
    // Only the first request is a no-op. Never abort or retry an actual tap
    // just because the user left the page after it was sent.
    const controller=new AbortController(),cancel=()=>controller.abort()
    const watch=new MutationObserver(cancel),started=Date.now()
    watch.observe($('home'),{attributes:true,attributeFilter:['hidden']})
    document.addEventListener('visibilitychange',cancel)
    window.addEventListener('pagehide',cancel)
    const timeout=setTimeout(cancel,5000)
    try{
      const result=await api('answer',request,controller.signal)
      const elapsed=Date.now()-started
      if(!controller.signal.aborted&&elapsed>=0&&elapsed<5000)return result
    }catch(e){
      if(!controller.signal.aborted)throw e
    }finally{
      clearTimeout(timeout)
      watch.disconnect()
      document.removeEventListener('visibilitychange',cancel)
      window.removeEventListener('pagehide',cancel)
    }
  }
  for(const b of shortcutsRow)b.onclick=async event=>{
    if(shortcutBusy||!event.isTrusted||document.hidden||$('home').hidden)return
    const key=b.dataset.shortcut,phone=key!=='display'
    if(key==='door'&&(event.detail>1||performance.now()<nextDoorTap))return
    const panel=$('shortcutResult'),owner=account()?.id
    if(!owner)return toast('请先重新连接贾维斯。')
    panel.hidden=false
    if(phone&&!android?.allowed()){
      panel.textContent=android?.accessReason?.()||'请使用已授权的管理设备。'
      return
    }
    if(key==='display'&&!account().admin&&!account().portal?.manager){
      panel.textContent='请在 Mac 主窗口或管理设备上开关屏幕。'
      return
    }
    if(key==='door')nextDoorTap=performance.now()+1000
    shortcutBusy=true
    b.setAttribute('aria-busy','true')
    for(const item of shortcutsRow)item.disabled=true
    const report=(text,inspect=false)=>{
      if(account()?.id!==owner||panel.hidden)return
      panel.textContent=text
      if(inspect&&phone&&android?.allowed())panel.append(button('查看安卓手机','',android.view))
    }
    report({door:'正在核对亲邻开门的单元卡片…',lights:'正在检查示例家庭的照明…',display:'正在检查 Mac mini 的屏幕状态…'}[key])
    try{
      const request={mode:'homeShortcut',key,requestId:crypto.randomUUID()}
      const relayDoor=key==='door'&&account()?.portal?.publicRelay
      let result=relayDoor?await doorTicket(request):await api('answer',request)
      if(!result)return report('页面已切换或连接超时，未发送开门指令。')
      if(result.confirmDoor===true){
        if(!relayDoor||!result.ticket||account()?.id!==owner||!android.allowed()||
          !account()?.portal?.publicRelay||panel.hidden||document.hidden||$('home').hidden)
          return report('页面或授权已变化，未发送开门指令。')
        report('正在核对并点按单元卡片…')
        result=await api('answer',{...request,ticket:result.ticket})
      }
      report(result.text,result.inspect)
    }catch(e){
      report(e.status?e.message:'连接中断，请先核对操作结果，避免重复点按。',phone)
    }finally{
      b.removeAttribute('aria-busy')
      for(const item of shortcutsRow)item.disabled=false
      shortcutBusy=false
    }
  }
  document.addEventListener?.('keydown',event=>{if(event.key==='Escape'&&$('chatSettings'))$('chatSettings').open=false})
  document.addEventListener?.('click',event=>{
    const settings=$('chatSettings')
    if(settings?.open&&!settings.contains(event.target))settings.open=false
  })
  function shortcuts(prefill=''){
    if($('chatSettings'))$('chatSettings').open=false
    const panel=popup('设备快捷指令'),links=prefs().shortcuts
    const apps=el('div','','deviceApps')
    apps.append(mobileLink(),mobileLink('微信'))
    panel.append(apps,el('p','可说「在 '+platform+' 上打开微信」「打开米家」「导航到上海虹桥站」或「用地图搜索附近的咖啡馆」。点按后才会跳转，无需预先绑定。'))
    for(const [i,item] of links.entries()){
      const row=el('div','','siteRow')
      row.append(el('div',item.label,'deviceLabel'),shortcutLink(item),button('移除','danger',()=>{links.splice(i,1);savePrefs();shortcuts()}))
      panel.append(row)
    }
    const samples=el('div','','deviceSamples'),hint=el('p','','deviceHint')
    hint.setAttribute('aria-live','polite')
    panel.append(el('h3','绑定口令'),el('p','先在「快捷指令」App 中创建并试运行。选一个示例查看设置方法，或直接填写下方两项。'),samples,hint)
    const form=el('form','','siteForm')
    for(const [id,label,ph] of [['trigger','对话口令','例如：出门啦'],['shortcutName','快捷指令名称','与「快捷指令」App 中完全相同']]){
      const t=el('label',label),f=el('input')
      t.htmlFor=id;f.id=id;f.placeholder=ph;f.required=true;f.maxLength=64
      form.append(t,f)
    }
    const error=el('p','','error')
    function example(label){
      const scene=label==='米家场景'
      form.querySelector('#trigger').value=scene?'':label
      form.querySelector('#shortcutName').value=scene?'':label
      error.textContent=''
      hint.textContent=deviceTemplates.get(label)||''
      for(const b of samples.children)b.setAttribute('aria-pressed',String(b.textContent===label))
    }
    for(const name of deviceTemplates.keys())samples.append(button(name,'',()=>example(name)))
    example(prefill)
    form.onsubmit=e=>{
      e.preventDefault()
      const label=$('trigger').value.trim(),name=$('shortcutName').value.trim()
      if(!validText(label)||!plain(label)||!shortcutURL(name)){error.textContent='请输入 1 至 64 个字符的口令和名称，请勿填写网址或控制字符。';return}
      if(links.some(s=>plain(s.label)===plain(label))){error.textContent='这条口令已绑定，请换一句或移除原绑定。';return}
      links.push({label,name});savePrefs();shortcuts()
    }
    form.append(error,el('button','添加本机快捷指令','main wide'))
    panel.append(form,el('p','绑定只保存在本机。发送口令后需点按运行，请核对名称，只运行可信的快捷指令。结果请在相应 App 中查看。','saveHint'))
    $('custom').scrollTop=0
  }
  $('appLinks').onclick=()=>shortcuts()
  $('macApps').onclick=()=>{
    if($('chatSettings'))$('chatSettings').open=false
    const box=popup('Mac mini · 电脑应用'),buttons=el('div','','appGrid')
    const actions=el('div','','deviceSamples')
    box.append(el('p','选择操作后，请回到对话核对并确认。请先在音乐中选中曲目，或在 QuickTime 中打开视频。'),actions)
    for(const command of ['播放音乐','暂停音乐','音乐上一首','音乐下一首','QuickTime 播放','QuickTime 暂停','音量调高一点','音量调低一点','静音','取消静音']){
      actions.append(button(command,'',()=>{$('custom').close();submit(command,true,true)}))
    }
    box.append(el('p','也可以直接说「音量调到 50%」「用 Safari 搜索 上海天气」「用 Safari 打开 https://www.apple.com」或「新建备忘录：明天下午三点开会」。备忘录可能随 Mac 默认账户同步。','deviceHint'))
    box.append(el('h3','在 Mac 上打开'),buttons)
    for(const name of ['Codex','微信','Safari','Chrome','备忘录','访达','日历','音乐','计算器','提醒事项','系统设置','Edge','Firefox','播客','QuickTime']){
      buttons.append(button(name,'',()=>{$('custom').close();submit('在 Mac 上打开'+name,true,true)}))
    }
    $('custom').scrollTop=0
  }
  function mount(){
    for(const v of voices)v.destroy()
    const transcribe=account().portal?.speech?async (pcm,final)=>{
      const audio=new File([pcm],'speech.pcm',{type:'application/octet-stream'})
      const result=await api('speech',audio)
      return result.text
    }:undefined
    const summarize=async (text,home)=>{
      const compact=compactDraft(text)
      if(account()?.portal?.speechDraft){
        const route=home&&homeRoute(compact,selectedTarget)
        // Device commands and short, unambiguous requests need no model round trip.
        const localOnly=!!(compact.length<=9||route&&(route.error||route.target!=='auto'&&
          (route.target!=='workspace'||compact.length<=24))||localReply(compact))
        const result=await api('answer',{mode:'speechDraft',text,localOnly})
        return result.text||text
      }
      if(home){
        const route=homeRoute(compact,selectedTarget)
        if(route.error||route.target!=='auto')return compact
      }
      if(localReply(compact))return compact.replace(/[。！]$/,'')
      if(compact.length<=36||!account()?.portal)return compact
      return (await api('answer',{mode:'summary',text})).text
    }
    voices=[['speak','question','quickVoice'],['mic','command','voiceNote'],['remoteMic','remoteDraft','remoteVoice']].map(([id,f,b])=>{
      return bindVoice({button:$(id),field:$(f),feedback:$(b),transcribe,summarize:text=>summarize(text,id==='speak'),notify:toast})
    })
    $('remoteMic').hidden=false
    $('remoteMic').closest('dialog').onclose=()=>{voices[2]?.cancel();$('remoteVoice').hidden=true;$('remoteDraft').value=''}
    $('appLinks').hidden=!apple
    $('macApps').hidden=!(account()?.portal?.version>=5)
    pad.start();selectTarget('auto')
    reset()
    void jobs.restore()
    $('quickVoice').hidden=true
    $('voiceNote').hidden=true
  }
  function stopVoice(){
    for(const v of voices)if(!['idle','review','error'].includes(v.state))v.cancel()
  }
  function close(){
    ++selectionId;pad.stop();stopVoice();reset();expand(false)
    for(const v of voices)v.destroy()
    voices=[]
  }
  function devices(where,desktop){
    const states=[['录屏权限',desktop.screen,true],['远程查看',desktop.enabled],['辅助功能',desktop.input,true],['键鼠控制',desktop.inputEnabled]]
    const key=[desktop.available,desktop.permissionOwner,...states.map(s=>s[1]),!!account()?.portal].join()
    if(where.dataset.flags===key)return
    where.dataset.flags=key
    const list=el('div','','remoteFlags')
    for(const [name,on,system] of states){
      const row=el('span',name,'flag')
      const active=desktop.available&&on===true
      const value=!desktop.available?'离线':typeof on!=='boolean'?'检测中':system?(on?'已生效':'未生效'):(on?'已开':'已关')
      row.append(el('b',value,active?'mint':'pendingFlag'));list.append(row)
    }
    where.replaceChildren(list)
    const owner=desktop.permissionOwner,independent=owner==='贾维斯远控'
    if(!desktop.available){
      where.append(el('p',independent?'未连接到独立远控核心「贾维斯远控」。请在 Mac 上退出并重开贾维斯。若仍离线，请检查或修复远控核心的安装。':'Mac 远控服务未就绪，暂时无法检测权限。'))
      return
    }
    if(independent){
      if(typeof desktop.screen!=='boolean'||typeof desktop.input!=='boolean'){
        where.append(el('p','正在检查「贾维斯远控」的系统权限…'))
      }else if(!desktop.screen||!desktop.input){
        const missing=[!desktop.screen&&'「录屏与系统录音」',!desktop.input&&'「辅助功能」'].filter(Boolean)
        where.append(el('p','在 Mac 的「系统设置 → 隐私与安全性」中，仅为「贾维斯远控」开启'+missing.join('和')+'。主应用和旧版 JarvisHost 无需另行授权。'))
        if(hostWindow)where.append(el('small','选择 ~/Applications/贾维斯远控.app','remoteOwner'))
      }else{
        where.append(el('small','系统权限已授予「贾维斯远控」','remoteOwner'))
      }
    }else if(!desktop.screen||!desktop.input){
      where.append(el('p',owner==='贾维斯'?'在 Mac 的「隐私与安全性」中检查「贾维斯」的“录屏与系统录音”和“辅助功能”。若已勾选仍未生效，请按 ⌘Q 重开贾维斯，必要时重新添加当前应用。':'在 Mac 上退出并重开新版贾维斯，确认当前应用的系统权限。'))
    }
    if(desktop.enabled===false||desktop.inputEnabled===false)where.append(el('p','请在 Mac 的「本机远控设置」开启需要的开关。'))
    if(hostWindow&&desktop.available&&account().portal){
      where.append(button('打开本机远控设置','main',async()=>{await api('desktop-settings')}))
    }
  }
  function lanSetup(box,refresh){
    const config=account().portal.lan,details=el('details'),form=el('form','','siteForm')
    const field=el('textarea'),message=el('p','','error'),save=el('button','验证并保存灯具','main')
    field.rows=4;field.id='lanLights';field.placeholder='客厅灯 192.0.2.42'
    field.setAttribute('aria-label','灯名与局域网 IP')
    field.value=config.lights.map(l=>l.name+' '+l.ip).join('\n')
    details.append(el('summary',config.configured?'直连灯具 · '+config.lights.length+' 盏':'添加局域网灯具'),el('p','需在 Yeelight 中启用局域网控制。每行填灯名、空格和私网 IPv4。保存时仅查询列出的灯具，清空后保存可断开。'))
    form.append(field,save,message)
    form.onsubmit=async e=>{
      e.preventDefault()
      const lights=field.value.split('\n').map(s=>s.trim()).filter(Boolean).map(line=>{
        const terms=line.split(/\s+/),ip=terms.pop()
        return {name:terms.join(' '),ip}
      })
      if(!confirm(lights.length?'允许 Mac 读取这些灯具并在配对设备确认后开关灯具？':'移除所有直连灯具？'))return
      save.disabled=true;message.textContent='正在验证…'
      try{await api('lan-lights',{lights});await refresh();toast('直连灯具已更新')}
      catch(error){message.textContent=error.message}finally{save.disabled=false}
    }
    details.append(form);box.append(details)
  }
  function homeSetup(box,refresh){
    const config=account().portal?.house
    if(!config)return
    const form=el('form','','siteForm')
    for(const [id,label,ph,value] of [
      ['haURL','Home Assistant 地址','https://ha.example.com',config.url],
      ['haToken','长期访问令牌','只保存在 Mac 主机',''],
      ['haIDs','允许访问的实体 ID，每行一项','light.living_room\ncamera.hall',config.entities.join('\n')]
    ]){
      const t=el('label',label),f=el(id==='haIDs'?'textarea':'input')
      t.htmlFor=id;f.id=id;f.placeholder=ph;f.required=true;f.value=value
      if(id==='haToken'){f.type='password';f.autocomplete='new-password'}
      if(id==='haIDs')f.rows=3
      form.append(t,f)
    }
    const save=el('button','验证并保存','main'),message=el('p','','error')
    form.append(save,message)
    form.onsubmit=async e=>{
      e.preventDefault();save.disabled=true;message.textContent='正在逐一验证实体…'
      try{
        await api('house',{url:$('haURL').value.trim(),token:$('haToken').value.trim(),entities:$('haIDs').value})
        await refresh();toast('家庭设备配置已保存')
      }catch(err){message.textContent=err.message}finally{save.disabled=false}
    }
    box.append(form)
    if(config.configured)box.append(button('断开家庭设备','danger',async()=>{
      if(!confirm('移除本机保存的家庭设备配置？'))return
      await api('house',{clear:true});await refresh()
    }))
  }
  return {mount,stopVoice,close,devices,homeSetup,lanSetup,syncScope:()=>{
    if(selectedTarget==='android'&&!android?.allowed())selectTarget('auto')
    jobs.scope();syncContext()
  }}
}
