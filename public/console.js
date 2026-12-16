// Starter links are ordinary, editable bookmarks. Icons are rendered locally.
export const catalog=[
  {name:'GitHub',url:'https://github.com/'},
  {name:'MDN Web Docs',short:'MDN',url:'https://developer.mozilla.org/'},
  {name:'维基百科',url:'https://www.wikipedia.org/'}
]

import {bindVoice,compactDraft} from './voice.js'
import {padControls} from './pad.js'
import {homeJobs} from './jobs.js'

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
const requestPrefix=/^(?:(?:贾维斯|jarvis)[,，:：]? *)?(?:(?:麻烦你帮我|请帮我|请帮忙|帮我|帮忙|麻烦你|请) *)?/i
function address(text){
  const raw=text.trim().replace(requestPrefix,'')
  const head=raw.match(/^(?:(让|在|控制|用|打开|启动|执行|运行) *)?(?:(?:我的|家里的?|我家的?|这台) *)?(mac *book(?: *(?:pro|air))?|mac(?: *mini)?|苹果电脑|电脑|i?pad|平板(?:电脑)?|iphone|手机|本机|本设备|当前设备)(?![a-z0-9]) *(?:(?:上(?!一首|调)|里|中) *的?|的)? *[,，:：]? */i)
  if(!head)return null
  const name=plain(head[2])
  const target=/^(?:ipad|pad|平板)/.test(name)?'pad':/^(?:iphone|手机)/.test(name)?'phone':
    name.startsWith('macbook')?'book':/^(?:本机|本设备|当前设备)$/.test(name)?'here':'mac'
  const before=/^(?:打开|启动|执行|运行)$/.test(head[1])?head[1]:''
  const body=raw.slice(head[0].length).replace(requestPrefix,'')
  return body?{target,command:before+body,lead:head[1]}:null
}
function isCommand({command,lead}){
  const line=plain(command)
  // Payloads may contain questions, URLs with '?', and multiline note text.
  if(/^(?:(?:在|用|使用)?(?:safari(?:浏览器)?|苹果浏览器)(?:里|中)?(?:打开|访问|搜)|(?:新建|添加|记)(?:一条|一个)?备忘录(?:[:：]|内容)|(?:在)?备忘录(?:里|中)?(?:新建|添加|记下|记录)(?:一条)?[:：])/.test(line))return true
  if(/[?？]|怎么|如何|为什么|能否|是否|可不可以|可以吗|吗$|呢$|什么|需要|多少钱|哪个|不要|别打开|不能|无法|是不是|会不会|能不能|好不好|有什么|有没有|哪里|哪种/.test(line))return false
  if(/^(?:把|将)?.+(?:打开|启动)(?:一下|吧|谢谢|就好|就行)?$/.test(line))return true
  return /^(?:打开|启动|运行|执行|新建|添加|播放|继续播放|恢复播放|暂停|上一首|下一首|切换?到[上下]一首|(?:把|将)?(?:音乐|苹果音乐|applemusic|quicktime(?:player|播放器)?)(?:播放|暂停|恢复|继续|上|下|切)|(?:取消|关闭|解除|开启)?静音|(?:把|将)?(?:系统)?(?:音量|声音)(?:设置|调|设为|提高|降低|增大|减小|静音)|关闭|关掉|开启|开灯|关灯|导航到|规划路线到|用?(?:apple|苹果)?地图(?:导航到|规划路线到|搜索|查找))/.test(line)||
    (/^(?:让|控制|在|用)$/.test(lead)&&validText(command))
}
export function chatTarget(text,selection='auto',here){
  const fallback={target:selection,text}
  const first=address(text)
  if(!first)return fallback
  const second=address(first.command)
  const target=first.target==='here'?here:first.target
  if(second&&second.target!==first.target&&isCommand(second))
    return {...fallback,error:'一句指令中指定了不同设备，请只选择一台。'}
  if(!isCommand(first))return fallback
  if(first.target==='book')return {...fallback,error:'当前仅接入了 Mac mini，无法控制 MacBook。'}
  if(!['mac','pad','phone'].includes(target))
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

export function controls({$,el,button,api,toast,popup,account,prefs,savePrefs,projectList,show,hostWindow,platform}){
  const log=$('quickMessages'),draft=$('question')
  let epoch=0,busy=false,history=[],voices=[],selectedTarget='auto',selectionId=0
  const update=message=>{$('quickStatus').textContent=message}
  const normal=()=>update(busy?'THINKING':history.length?'CHAT':account()?.portal?'READY':'LOCAL')
  function resize(){
    draft.style.height='auto';draft.style.height=Math.min(130,draft.scrollHeight)+'px'
  }
  function txt(role,text){
    const p=el('article','',role)
    p.append(el('b',role==='mine'?'我':'JARVIS'),el('div',text))
    log.append(p)
    while(log.children.length>30)log.firstChild.remove()
    $('quick').classList.add('talking')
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
  function reset(cancel=false){
    if(cancel&&busy&&!account()?.portal?.agent)api('cancel-answer').catch(()=>{})
    jobs.reset()
    if(cancel){pad.reset();selectTarget('auto')}
    epoch++;history=[];wait(false);log.replaceChildren();draft.value='';resize()
    $('quick').classList.remove('talking')
    voices[0]?.cancel();$('quickVoice').hidden=true
  }
  const apple=['iPhone','iPad'].includes(platform)
  const here=()=>platform==='iPhone'?'phone':platform==='iPad'?'pad':account()?.admin?'mac':'other'
  const localReply=text=>deviceReply(text,{platform,shortcuts:prefs().shortcuts,
    lightsConfigured:account()?.portal?.lan?.configured||account()?.portal?.house?.configured})
  function mobileLink(name='米家'){
    const link=el('a','打开'+name+' ↗','runShortcut')
    link.href=name==='米家'?'mihome://':'weixin://'
    link.target='_blank';link.rel='noopener noreferrer'
    return link
  }
  function quickReply(text){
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
    jobs.target(target)
    const seq=++selectionId
    const hint=$('targetHint'),options=$('targetOptions')
    for(const b of document.querySelectorAll('#chatTargets [data-target]'))
      b.setAttribute('aria-pressed',String(b.dataset.target===target))
    $('chatPresets').hidden=target!=='auto'
    hint.hidden=options.hidden=target==='auto'
    hint.replaceChildren();options.replaceChildren()
    draft.placeholder=account()?.portal?.agent?'问问题，或让我检查、修复并复测…':account()?.portal?'问贾维斯，或输入指令…':'请在 Mac 上重启贾维斯'
    if(target==='auto')return
    function preset(command){
      const b=button(command,'',()=>submit(command,true))
      b.dataset.command=command;b.disabled=busy
      options.append(b)
    }
    if(target==='mac'){
      hint.textContent=account()?.portal?.agent?'应用控制需确认，项目排查直接执行':'在 Mac mini 上执行 · 发送后请核对并确认'
      draft.placeholder='例如，音量调到 30%'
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
  for(const b of document.querySelectorAll('#chatTargets [data-target]'))b.onclick=()=>selectTarget(b.dataset.target)
  async function submit(text,fromPreset=false,macOnly=false){
    text=text.trim()
    if(!text||busy)return
    voices[0]?.cancel()
    if(!fromPreset){draft.value='';resize();$('quickVoice').hidden=true}
    const n=epoch
    txt('mine',text)
    const loading=txt('waiting','处理中…')
    wait(true)
    try{
      const route=chatTarget(text,macOnly?'mac':selectedTarget,here())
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
        route.target==='mac'?null:quickReply(text)
      let answer=local
      if(!answer){
        if(!account()?.portal)throw Error('请先在 Mac 上退出并重新打开新版贾维斯。')
        if(route.target==='mac'&&!account().portal.pad)throw Error('请先将 Mac mini 主程序更新到 0.6.1。')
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
            const data=await api(answer.mac?'confirm-mac':answer.lan?'confirm-lan':'confirm-light',{id:answer.action.id})
            if(epoch===n)txt('reply',data.text)
          }catch(error){if(epoch===n)txt('warning',error.message)}
        })
        row.append(yes)
        setTimeout(()=>{if(yes.isConnected&&!yes.disabled){yes.disabled=true;yes.textContent='已过期，请重新询问'}},60000)
      }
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
    $('home').scrollTop=0
    scroll()
  }
  $('wideChat').onclick=()=>expand(!$('home').classList.contains('focusChat'))
  for(const b of document.querySelectorAll('[data-ask]'))b.onclick=()=>submit(b.dataset.ask,true)
  function shortcuts(prefill=''){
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
      if(home){
        const route=chatTarget(compact,selectedTarget,here())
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
    if(!desktop.available)where.append(el('p','Mac 远控服务未就绪，暂时无法检测权限。'))
    else if(!desktop.screen||!desktop.input){
      const owner=desktop.permissionOwner
      where.append(el('p',owner==='贾维斯'?'在 Mac 的「隐私与安全性」中检查「贾维斯」的“录屏与系统录音”和“辅助功能”。若已勾选仍未生效，请按 ⌘Q 重开贾维斯，必要时重新添加当前应用。':'在 Mac 上退出并重开新版贾维斯，确认当前应用的系统权限。'))
    }else if(!desktop.enabled||!desktop.inputEnabled)where.append(el('p','请在 Mac 的「本机远控设置」开启需要的开关。'))
    if(hostWindow&&desktop.available&&account().portal){
      where.append(button('打开本机远控设置','main',async()=>{await api('desktop-settings')}))
    }
  }
  function lanSetup(box,refresh){
    const config=account().portal.lan,details=el('details'),form=el('form','','siteForm')
    const field=el('textarea'),message=el('p','','error'),save=el('button','验证并保存灯具','main')
    field.rows=4;field.id='lanLights';field.placeholder='客厅灯 192.168.1.25'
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
  return {mount,stopVoice,close,devices,homeSetup,lanSetup,syncScope:jobs.scope}
}
