import {conversation} from './thread-view.js'
import {showRelayTour} from './relay-tour.js'
import {workspaceUI,addProjectsOnly,reconcileProjects} from './workspace-ui.js'
import {modelPicker} from './models.js'
import {approvals,relayLabel} from './approval.js'
import {taskPush} from './task-push.js'
import {catalog,controls} from './console.js'
import {mountDesktop} from './desktop.js'
import {androidPhone} from './android.js'
import {WorkDelivery,workSubmission} from './delivery.js'
const $=id=>document.getElementById(id)
const button=(txt,cls,cb)=>{const b=el('button',txt,cls);b.onclick=()=>handle(cb);return b}
function el(tag,txt='',cls=''){const e=document.createElement(tag);e.textContent=txt;e.className=cls;return e}
let toastTimer
function toast(s){$('toast').textContent=s;$('toast').hidden=false;clearTimeout(toastTimer);toastTimer=setTimeout(()=>$('toast').hidden=true,s.length>30?5200:2600)}
async function handle(fn){try{await fn()}catch(e){toast(e.message)}}
const systemTheme=matchMedia('(prefers-color-scheme: dark)')
const appearanceKey='jarvis:appearance'
function paintTheme(){
  const choice=$('appearance').value
  const dark=choice==='system'?systemTheme.matches:choice==='dark'
  document.documentElement.dataset.theme=dark?'dark':'light'
  document.querySelector('meta[name="theme-color"]').content=dark?'#0c1020':'#f3f6ff'
}
try{
  const saved=localStorage.getItem(appearanceKey)
  if(['light','dark'].includes(saved))$('appearance').value=saved
}catch{}
$('appearance').onchange=()=>{
  paintTheme()
  try{localStorage.setItem(appearanceKey,$('appearance').value)}catch{toast('未能保存偏好，外观仅本次生效')}
}
systemTheme.addEventListener('change',paintTheme)
paintTheme()
let token,me,desktop,loginPending,activePage='work'
const local=location.hostname==='127.0.0.1'
const hostWindow=local&&!!window.webkit?.messageHandlers?.jarvisSave
let windowIdentity,rejectedIdentity
let deepAndroid=location.hash==='#android'
let deepRemote=deepAndroid||location.hash==='#remote'
const bootstrap=new URLSearchParams(location.hash.slice(1)).get('host')
const basePath=location.pathname.startsWith('/jarvis/')?'/jarvis/':'/'
history.replaceState(null,'',basePath)
// A tab may be revived after another tab finishes pairing. Compare both
// records inside the same transaction before finishing or cancelling a request.
function store(action,value){
  if(hostWindow){
    if(action==='set')windowIdentity=value
    if(action==='clear')windowIdentity=undefined
    return Promise.resolve(windowIdentity)
  }
  return new Promise((resolve,reject)=>{
    const unavailable=()=>Object.assign(Error('暂时无法访问设备密钥。请关闭其他贾维斯窗口，并允许此站点保存数据。无需清除数据。'),{storage:true})
    let req,tx,db,done=false
    function finish(error,result){
      if(done)return
      done=true
      clearTimeout(timer)
      db?.close()
      if(error)reject(error)
      else resolve(result)
    }
    // A blocked IndexedDB open cannot be cancelled. Discard a late open,
    // and abort any active transaction before reporting a timeout.
    const timer=setTimeout(()=>{
      try{tx?.abort()}catch{}
      finish(unavailable())
    },6000)
    try{req=indexedDB.open(basePath==='/'?'jarvis':'jarvis.relay.control',1)}
    catch{return finish(unavailable())}
    req.onupgradeneeded=()=>{
      if(done){req.transaction.abort();return}
      req.result.createObjectStore('keys')
    }
    req.onerror=req.onblocked=()=>finish(unavailable())
    req.onsuccess=()=>{
      db=req.result
      if(done){db.close();return}
      db.onversionchange=()=>db.close()
      let result,failure,s
      try{
        tx=db.transaction('keys',action==='get'?'readonly':'readwrite')
        s=tx.objectStore('keys')
      }catch{return finish(unavailable())}
      tx.oncomplete=()=>finish(null,result)
      tx.onabort=()=>finish(failure||unavailable())
      const write=(k,item)=>item==null?s.delete(k):s.put(item,k)
      try{
        if(action==='set'||action==='clear'){
          write('host',action==='set'?value:null)
          s.delete('pendingApproval')
          return
        }
        const key=s.get('host')
        if(action==='get'){key.onsuccess=()=>{result=key.result};return}
        const pending=s.get('pendingApproval')
        pending.onsuccess=()=>{
          try{
            const change=value(key.result?.id===rejectedIdentity?undefined:key.result,pending.result)
            if('host' in change)write('host',change.host)
            if('pending' in change)write('pendingApproval',change.pending)
            result=change.result
          }catch(err){failure=err;tx.abort()}
        }
      }catch(err){failure=err;tx.abort()}
    }
  })
}
// Keep only numeric timings for this page. Never send a separate analytics
// request or retain image content/identifiers to diagnose the connection.
const checks=[]
let pictureTiming=''
function showTimings(){
  const target=$('connectionTimings')
  if(!target)return
  const ok=checks.filter(n=>n!==null)
  const label=ok.length?'最近一次成功 '+ok.at(-1)+' ms，最高 '+Math.max(...ok)+' ms':'正在检测连接'
  target.textContent=['连接检查 · '+label+'。最近 '+checks.length+' 次中 '+(checks.length-ok.length)+' 次失败。',pictureTiming].filter(Boolean).join(' ')
}
async function request(path,data={},auth=false,signal){
  const started=performance.now()
  const picture=path==='read'&&typeof data.image==='string'
  const upload=data instanceof File
  const pad=path==='answer'&&data?.mode==='pad'
  const workReceipt=['send','queue'].includes(path)&&(data?.async===true||data?.op==='status')
  const resp=await fetch(basePath+'api/'+path,{method:'POST',cache:'no-store',credentials:'omit',redirect:'error',keepalive:pad&&data.op==='respond'&&data.status==='opened'||path==='answer'&&data.mode==='webPush'&&data.op==='test',headers:{'X-Jarvis':'1','Content-Type':upload?'application/octet-stream':'application/json',...(auth?{Authorization:'Bearer '+token}:{})},body:upload?data:JSON.stringify(data),signal:signal||AbortSignal.timeout(pad||workReceipt||path==='answer'&&(data.mode==='job'||data.background)||['me','challenge','login'].includes(path)?10000:60000)})
  if(resp.ok&&picture){
    if(!/^image\/(png|jpeg|gif|webp)$/.test(resp.headers.get('Content-Type')))throw Error('无法读取这张图片')
    const blob=await resp.blob(),originalSize=Number(resp.headers.get('X-Jarvis-Original-Bytes'))||0
    const elapsed=Math.round(performance.now()-started)
    const parts=[...(resp.headers.get('Server-Timing')||'').matchAll(/(?:source|resize);dur=(\d+)/g)]
    const hostTime=parts.reduce((sum,m)=>sum+Number(m[1]),0)
    pictureTiming='上次'+(originalSize?'预览':'原图')+' '+Math.ceil(blob.size/1024)+' KB，用时 '+elapsed+' ms'+(parts.length?'，其中 Mac 处理 '+hostTime+' ms':'')+'。'
    showTimings()
    return {blob,originalSize}
  }
  if(resp.ok&&path==='download')return resp.blob()
  const out=await resp.json().catch(()=>{throw Object.assign(Error(resp.status===429?'请求过于频繁，请稍候重试。':'暂时无法连接 Mac mini，请检查连接。'),{status:resp.status})})
  if(!resp.ok)throw Object.assign(Error(out.error),{status:resp.status})
  return out
}
async function login(saved){
  const device=saved||await store('get')
  if(!device)throw Object.assign(Error('请配对当前设备'),{needsPair:true})
  const {id,privateKey}=device
  for(let attempt=0;attempt<2;attempt++){
    let nonce
    try{({nonce}=await request('challenge',{id,parallel:true}))}
    catch(e){
      if(e.status===401){
        e.needsPair=true
        // Don't erase a key on a transient proxy error. A revoked key
        // is replaced only when a fresh request is positively approved.
        if(!local)rejectedIdentity=id
      }
      throw e
    }
    // A sleeping Edge window can hold a Web Lock indefinitely. Bind the
    // signature to this request instead of waiting on another tab.
    let sig,timer
    try{
      sig=await Promise.race([
        crypto.subtle.sign({name:'ECDSA',hash:'SHA-256'},privateKey,new TextEncoder().encode('jarvis-v1:'+id+':'+nonce)),
        new Promise((_,reject)=>{timer=setTimeout(()=>reject(Error()),6000)})
      ])
    }catch{throw Object.assign(Error('设备签名未完成，请从原来的浏览器或图标重试。'),{storage:true})}
    finally{clearTimeout(timer)}
    try{
      token=(await request('login',{id,nonce,signature:btoa(String.fromCharCode(...new Uint8Array(sig)))})).token
      rejectedIdentity=undefined
      return
    }catch(e){if(e.status!==401||attempt)throw e}
  }
}
async function api(path,data,signal){
  const prior=token
  try{return await request(path,data,true,signal)}catch(e){
    if(e.status!==401||signal?.aborted)throw e
    try{
      if(prior===token)await (loginPending??=login().finally(()=>loginPending=null))
    }catch(err){if(err.needsPair)gate(err.message);throw err}
    if(data?.mode==='devicePlan'&&data.op!=='prepare'||path==='confirm-mac'||data?.mode==='homeShortcut'||data?.mode==='relayAndroidAccess'||data?.mode==='miLight'||
      data?.mode==='android'&&!['status','screen'].includes(data.op))
      throw Error('已恢复连接。操作未自动重发，请先核对设备状态。')
    return request(path,data,true,signal)
  }
}
function gate(note){
  checks.length=0;pictureTiming=''
  clearWorkSession()
  if(activePage==='remote')remoteTarget(false)
  consoleUI.close();android.close();desktop?.stop();token=null;me=null
  clearTimeout(heartbeatTimer)
  clearTimeout(bootTimer);retrying=false
  if($('custom').open)$('custom').close()
  $('agentTasks').replaceChildren();$('siteTiles').replaceChildren()
  updateServerMonitor(null)
  dashboardKey=''
  $('shell').hidden=true;$('gate').hidden=false;$('loading').hidden=true;$('pair').hidden=false
  if(accessUI.cloud)showRelayTour($('gate'),true)
  if(local){
    $('credentials').hidden=true;$('pair').querySelectorAll('input').forEach(i=>i.disabled=true)
    $('installTip').hidden=true
    $('gateTip').textContent='请在 Mac mini 上打开「贾维斯」App，自动验证本机身份。'
    $('connect').textContent='重新连接'
  }
  if(note)toast(note)
}
async function enroll(code,name){
  const keys=await crypto.subtle.generateKey({name:'ECDSA',namedCurve:'P-256'},false,['sign','verify'])
  const key=await crypto.subtle.exportKey('jwk',keys.publicKey)
  const {id}=await request('enroll',{code,name,key,transient:hostWindow})
  await store('set',{id,privateKey:keys.privateKey})
}
$('deviceName').value=/iPhone/.test(navigator.userAgent)?'iPhone':/iPad/.test(navigator.userAgent)||navigator.maxTouchPoints>1&&/Macintosh/.test(navigator.userAgent)?'iPad':/Windows/.test(navigator.userAgent)?'Windows PC':'Mac'
const platform=$('deviceName').value==='Windows PC'?'Windows':$('deviceName').value
const appleMobile=['iPhone','iPad'].includes(platform)
const standalone=navigator.standalone||matchMedia('(display-mode: standalone)').matches
const clientName=window.webkit?.messageHandlers?.jarvisSave?'原生 App':standalone?'主屏幕版':'浏览器'
const entryName=document.body.dataset.entry==='relay'?'公网中继':'专网'
if(!local&&appleMobile&&['tailnet','relay'].includes(document.body.dataset.entry)){
  $('deviceName').value=platform+' · '+clientName
  $('installTip').textContent='想保留浏览器授权，可收藏本页。添加到主屏幕时，如有「作为网页 App 打开」，关闭它即可保存为浏览器书签。'
}
if(platform==='Mac')$('installTip').textContent='可用 Safari 或 Chrome 直接控制 Mac mini。请保留本站的设备密钥。'
if(platform==='Windows')$('installTip').textContent='可以先用 Edge 将此站点安装为应用，再从贾维斯图标打开并配对。'
function guide(device){
  const win=device==='Windows',mac=device==='Mac', body=$('guideSteps')
  document.querySelectorAll('[data-platform]').forEach(b=>{
    b.setAttribute('aria-pressed',String(b.dataset.platform===device))
  })
  const list=el('ol')
  const steps=[
    ['连接同一专网','在 Mac mini 和 '+device+' 上安装 Tailscale，登录同一账户。在 Mac 的「设备与授权」里设置四位配对码，点「开启专网访问」。'],
    ['打开贾维斯地址','在 '+device+' 的 '+(win?'Edge':'Safari')+' 中打开 Mac 显示的专网 HTTPS 地址，保留端口号。'],
    win?['安装到 Windows','在 Edge 右上角点「…」→「更多工具」→「应用程序」→「将此站点安装为应用」，确认安装。']:
        ['添加到主屏幕','点「分享 → 添加到主屏幕」。若已经在默认浏览器授权，可关闭「作为网页 App 打开」来保存浏览器书签。独立网页 App 支持消息提醒，需从图标单独授权。'],
    ['从应用图标打开并配对','在 Mac 上点「开启配对」，5 分钟内从 '+device+' 的贾维斯图标进入，输入四位配对码。每添加一台设备都要重新开启配对。']
  ]
  if(mac){
    steps[1]=['打开贾维斯网址','在 MacBook 的 Safari 或 Chrome 中打开 Mac mini 提供的完整 HTTPS 地址。']
    steps[2]=['保存书签','把地址加入书签。也可以把网址末尾加上 /#remote，直接进入远控。']
  }
  if(document.body.dataset.entry){
    const approval=['申请授权','在新设备点击「让 iPhone 或 Mac 授权」。在受信任的 iPhone 或 Mac 上打开「设备与授权 → 授权新设备」，输入 8 位码并核对指纹。']
    if(accessUI.cloud||me?.portal?.relayOnly||(local&&me?.portal?.tailnet&&!me.origin)){
      steps[0]=['使用自建中继','确认家里的 Mac 和自建中继已连接。此地址无需 Tailscale。']
      steps[1]=['打开 HTTPS 地址','使用下方完整网址。公网入口只支持设备审批。']
      steps[3]=approval
    }else if(accessUI.approvalOnly||me?.portal?.tailnet){
      steps[0]=['连接 Tailscale','两端登录同一专网，在 Mac 主机「设备与授权」里开启专网访问。']
      steps[3]=approval
    }else{
      steps.splice(3,0,approval)
      steps[4][0]='也可在专网使用配对码'
    }
  }
  for(const [title,detail] of steps){
    const entry=el('li')
    entry.append(el('h3',title),el('p',detail))
    list.append(entry)
  }
  const url=local?me?.origin||me?.portal?.relay?.origin:location.protocol==='https:'?location.origin+basePath:''
  if(url){
    const step=list.children[1]
    step.append(el('code',url),button('复制地址','',async()=>{
      await navigator.clipboard.writeText(url)
      step.lastChild.textContent='已复制'
    }))
  }
  body.replaceChildren(list)
  if(!$('install').open)$('install').showModal()
  $('install').scrollTop=0
}
$('setupGuide').onclick=$('pairHelp').onclick=()=>guide(platform)
document.querySelectorAll('[data-platform]').forEach(b=>b.onclick=()=>guide(b.dataset.platform))
$('closeGuide').onclick=()=>$('install').close()
$('install').onclose=()=>$('guideSteps').replaceChildren()
$('pair').onsubmit=async e=>{
  e.preventDefault()
  if(local){location.reload();return}
  if(accessUI.approvalOnly){$('requestAccess').click();return}
  $('connect').disabled=true
  try{await enroll($('code').value,$('deviceName').value);await boot()}catch(err){gate(err.message)}
  finally{$('code').value='';$('connect').disabled=false}
}
let bootTimer,booting=false,retrying=false,retryDelay=1500
async function boot(){
  if(booting)return
  clearTimeout(bootTimer)
  booting=true;retrying=false
  if(accessUI.cloud)showRelayTour($('gate'),false)
  $('pair').hidden=true;$('loading').hidden=false;$('retryLogin').hidden=true
  $('reloadApp').hidden=true
  $('bootStatus').textContent='正在读取本机设备密钥…'
  try{await enter();retryDelay=1500}
  catch(e){
    if(e.needsPair||local||!window.isSecureContext){
      gate(e.message)
      if(!local&&e.needsPair)await accessUI.resume()
      return
    }
    retrying=true
    $('retryLogin').hidden=false
    if(e.status===429)retryDelay=Math.max(retryDelay,7000)
    $('bootStatus').textContent=e.storage?e.message+' 将自动重试。':e.status===429?'请求过于频繁，稍后自动重试。':
      '暂时连不上 Mac mini，正在自动重试。请检查'+(accessUI.cloud?'中继':'专网')+'和主机。'
    bootTimer=setTimeout(boot,retryDelay)
    retryDelay=Math.min(15000,retryDelay*2)
  }finally{booting=false}
}
$('retryLogin').onclick=boot
async function enter(){
  if(!window.isSecureContext)throw Error('请使用 Mac 提供的 HTTPS 地址')
  const device=await store('get')
  $('bootStatus').textContent='正在验证设备签名…'
  if(device){
    try{await login(device)}catch(e){if(!bootstrap||!e.needsPair)throw e}
  }
  if(!token&&local&&bootstrap){await enroll(bootstrap,'Mac mini · 本机');await login()}
  if(!token){
    gate()
    if(!local)await accessUI.resume()
    return
  }
  $('bootStatus').textContent='正在连接 Mac mini…'
  await syncMe()
  $('gate').hidden=true;$('shell').hidden=false
  desktop??=mountDesktop(api,toast)
  void pickModel.load()
  consoleUI.mount()
  $('homeNav').hidden=me.admin&&!me.portal
  $('shell').classList.toggle('client',!$('homeNav').hidden)
  show(deepRemote?'remote':me.admin&&!me.roots.length?'settings':$('homeNav').hidden?'activity':'home')
  if(deepAndroid)remoteTarget(true)
}
const conversationView=conversation($('history'),(id,image,signal,preview)=>api('read',{id,image,preview},signal))
let threads=[],selected=null,filter='all',mode='none',cwd='',cur=null,lastHistory='',pending=false
const pickModel=modelPicker({$,api,account:()=>me,toast})
const workDelivery=new WorkDelivery({api,namespace:'jarvis-work-delivery:'+basePath+':',
  storage:{getItem:key=>sessionStorage.getItem(key),setItem:(key,value)=>sessionStorage.setItem(key,value),removeItem:key=>sessionStorage.removeItem(key)},
  onChange:()=>{renderDelivery();queueMicrotask(settleDelivery)}})
const nameOf=path=>me.projects.find(p=>p.cwd===path)?.name||path?.split('/').pop()||''
let heartbeat='ok',heartbeatTimer
function connectionState(next){
  clearTimeout(heartbeatTimer)
  heartbeat=next
  const connection=me?.admin?'本机连接':me?.portal?.publicRelay?'中继已连接':'专网已连接'
  const [short,detail]={
    ok:['已连接',connection],
    checking:['确认中','正在确认连接'],
    limited:['请求受限','请求过于频繁，稍后自动重试'],
    lost:['已断开','正在重连']
  }[next]
  document.body.classList.toggle('lost',next==='lost')
  $('offline').hidden=next!=='lost'
  $('relayState').textContent=detail
  document.querySelector('.linkState').textContent=short
  $('hostStatus').title=detail+' · 查看设备设置'
  if(next==='checking')heartbeatTimer=setTimeout(poll,1500)
}
async function syncMe(){
  const start=performance.now()
  let host
  try{host=await api('me')}
  finally{
    if(!document.hidden&&(me||host)){
      checks.push(host?Math.round(performance.now()-start):null)
      if(checks.length>10)checks.shift()
      showTimings()
    }
  }
  const previous=me
  const catalogChanged=JSON.stringify(host.projects)!==JSON.stringify(previous?.projects)
  const changed=host.id!==me?.id||JSON.stringify(host.roots)!==JSON.stringify(me?.roots)
  if(me&&host.portal?.monitor!==me.portal?.monitor){
    observedProjects=[];snapshotVersion='';listEpoch++;homeRequest=null;homeHasData=false
    $('workActivity').replaceChildren();$('emptyActivity').replaceChildren()
    $('activityList').replaceChildren();activityKey=''
  }
  me=host;connectionState('ok')
  updateServerMonitor(me.portal?.serverMetrics)
  android.sync()
  consoleUI.syncScope()
  $('approveDevice').hidden=!me.portal?.canApprove
  $('device').textContent=me.name
  workspace.update()
  if((changed||catalogChanged)&&addProjectsOnly(previous,host)){
    reconcileProjects({$,host})
    listEpoch++;homeRequest=null;homeHasData=false;snapshotVersion='';activityKey='';dashboardKey=''
  }else if(changed){
    fromActivity=false;activityKey='';lastSync=0
    $('activityList').replaceChildren();$('activityQuery').value='';$('activityBadge').textContent='…'
    listEpoch++;reading++;readingId=null;dashboardKey='';homeHasData=false;homeRequest=null;snapshotVersion='';observedProjects=[];monitorError=false
    selected=null;cur=null;threads=[];cwd=me.roots[0]||''
    reconcileProjects({$,host})
    $('project').value=$('fileProject').value=cwd
    directory='';clearFile();$('entries').replaceChildren()
    $('command').value=''
    conversationView.reset();lastHistory=''
    $('threads').replaceChildren();$('history').replaceChildren()
    $('compose').hidden=true
    $('empty').hidden=!!cwd;$('workspace').hidden=!cwd
    $('pick').hidden=!me.admin
    $('empty').querySelector('h2').textContent=me.admin?'选择要接入的项目':'暂无授权项目'
    $('empty').querySelector('p').textContent=me.admin?'授权后，可以查看项目会话、发送任务和编辑文件。':'请在 Mac mini 的「设备与授权」中选择项目。'
    if(activePage==='home'){
      if($('custom').open)$('custom').close()
      renderHome()
    }
  }
  if(previous&&activePage==='settings'&&(changed||catalogChanged)){
    const edits=new Map()
    for(const box of document.querySelectorAll('#rootsPanel input')){
      if(previous.roots.includes(box.value)!==box.checked)edits.set(box.value,box.checked)
    }
    renderSettings()
    for(const box of document.querySelectorAll('#rootsPanel input')){
      if(edits.has(box.value))box.checked=edits.get(box.value)
    }
  }
  workDelivery.bind(me.id)
  renderDelivery()
  desktop?.update(me.desktop)
  $('openControl').disabled=!me.desktop.available
  consoleUI.devices($('remoteCheck'),me.desktop)
  if($('settingsCheck'))consoleUI.devices($('settingsCheck'),me.desktop)
}
function remoteTarget(phone){
  if(phone===!$('androidRemote').hidden)return
  if(phone)desktop.stop()
  else android.close()
  for(const item of $('remote').children)item.hidden=phone!==(item.id==='androidRemote')
  $('remoteMac').setAttribute('aria-pressed',String(!phone))
  $('remoteAndroid').setAttribute('aria-pressed',String(phone))
  if(phone)android.sync()
}
$('remoteMac').onclick=()=>remoteTarget(false)
$('remoteAndroid').onclick=()=>remoteTarget(true)
window.addEventListener('hashchange',()=>{
  if(!['#remote','#android'].includes(location.hash))return
  deepAndroid=location.hash==='#android';deepRemote=true
  history.replaceState(null,'',basePath)
  if(!me||$('shell').hidden)return
  if($('androidPhone').open)android.close()
  show('remote');remoteTarget(deepAndroid)
})
function show(page,load=true){
  if(page!=='work')conversationView.release()
  if(activePage==='remote'&&page!=='remote'){desktop.stop();remoteTarget(false)}
  consoleUI.stopVoice()
  activePage=page
  $('shell').dataset.view=page
  document.querySelectorAll('.page').forEach(n=>n.hidden=n.id!==page)
  const inWork=page==='work'||page==='files'||page==='activity'
  $('remoteTargets').hidden=page!=='remote'
  $('workTabs').hidden=!inWork
  $('activityTab').setAttribute('aria-pressed',String(page==='activity'))
  $('sessionsTab').setAttribute('aria-pressed',String(page==='work'))
  $('projectFiles').setAttribute('aria-pressed',String(page==='files'))
  $('projectFiles').disabled=!cwd
  document.querySelectorAll('nav button').forEach(n=>n.classList.toggle('on',n.dataset.page===(inWork?'work':page)))
  $('title').textContent={home:'控制中心',work:'工作台',activity:'工作台',remote:'远程桌面',files:'工作台',settings:'设备与授权'}[page]
  document.querySelector('header').hidden=page==='home'
  for(const tab of document.querySelectorAll('nav button')){
    if(tab.classList.contains('on'))tab.setAttribute('aria-current','page')
    else tab.removeAttribute('aria-current')
  }
  if(page==='activity'){renderActivity();if(load)handle(loadThreads)}
  if(page==='home'){$('home').scrollTop=0;renderHome();handle(loadHome)}
  if(page==='settings')renderSettings()
  if(page==='remote')desktop.update(me.desktop)
  if(page==='files'&&load&&!dirty()&&!file)handle(()=>openDir(directory))
  if(page==='work'&&load)handle(loadThreads)
}
document.querySelectorAll('[data-page]').forEach(b=>b.onclick=()=>show(b.dataset.page==='work'?'activity':b.dataset.page))
$('hostStatus').onclick=()=>show('settings')
$('activityTab').onclick=()=>show('activity')
$('sessionsTab').onclick=()=>{fromActivity=false;show('work')}
$('activityQuery').oninput=renderActivity
$('activitySettings').onclick=()=>{
  show('settings')
  const panel=$('rootsPanel')
  panel?.scrollIntoView({block:'start'})
  panel?.querySelector('.monitorSwitch')?.focus({preventScroll:true})
}
$('projectFiles').onclick=()=>handle(()=>openProjectFiles(cwd))
$('pick').onclick=()=>show('settings')
$('refresh').onclick=()=>handle(async()=>{
  await syncMe()
  if(activePage==='settings')renderSettings()
  if(activePage==='home')await loadHome()
  if(['work','activity'].includes(activePage))await loadThreads()
  if(activePage==='files'&&discard())await openDir(directory)
  toast('已刷新')
})
function when(time){
  if(!time)return ''
  const d=new Date(time)
  return d.toDateString()===new Date().toDateString()?d.toLocaleTimeString('zh-CN',{hour:'2-digit',minute:'2-digit'}):d.toLocaleDateString('zh-CN',{month:'numeric',day:'numeric'})
}
function status(t){
  if(t.status==='active')return t.inferred?'执行中 · 桌面':'执行中'
  if(t.stale)return '待确认'
  if(t.lastEvent==='failed')return '上次失败'
  if(t.status==='error')return '执行异常'
  if(t.status==='idle')return '空闲'
  return {started:'最近已开始',completed:'上次已完成',aborted:'上次已中断'}[t.lastEvent]||'历史记录'
}
let observedProjects=[],snapshotVersion='',lastReadAt=0,watching=false,monitorError=false
let activityKey='',fromActivity=false,lastSync=0,activityFailed=false
const extraCount=()=>observedProjects.reduce((number,item)=>number+item.active,0)
const isRunning=t=>t.status==='active'
const runningCount=()=>threads.filter(isRunning).length+extraCount()
const runningLabel=count=>!homeHasData?'执行中 …':monitorError&&!count?'执行中 —':'执行中 '+count+(monitorError?'+':'')
function showObserved(id,query=''){
  const box=$(id),rows=observedProjects.filter(item=>item.name.toLowerCase().includes(query))
  if(!rows.length&&!me.roots.length&&!query&&homeHasData&&!monitorError&&me.portal?.version>=5)
    rows.push({name:'其他工作区',active:0})
  box.replaceChildren()
  box.hidden=!rows.length&&!monitorError
  if(monitorError)box.append(el('p','Mac 桌面状态暂不可用，请刷新。','error'))
  for(const item of rows){
    const line=el('div','','observedRow')
    line.append(el('b',item.name),el('span',item.active+' 项执行中 · 仅显示数量'))
    if(item.updatedAt&&item.name!=='其他工作区')line.append(el('time',when(item.updatedAt)))
    box.append(line)
  }
}
function updateThreads(data){
  lastSync=Date.now()
  if(data.unchanged)return false
  mode=data.mode;threads=data.threads;snapshotVersion=data.version||''
  observedProjects=Array.isArray(data.observed)?data.observed.filter(p=>typeof p?.name==='string'&&Number.isSafeInteger(p.active)&&p.active>0):[]
  monitorError=data.observed===null
  // During an in-place upgrade an older host only supplies task lifecycle hints.
  if(!data.version)for(const t of threads){
    const age=Date.now()-Number(t.lastEventAt)
    if(!isRunning(t)&&!t.canSend&&!t.canSteer&&t.lastEvent==='started'&&age>=0&&age<180000)
      Object.assign(t,{status:'active',activitySource:'events',inferred:true})
  }
  threads.sort((a,b)=>Number(isRunning(b))-Number(isRunning(a))||b.updatedAt-a.updatedAt)
  homeHasData=true
  updateBadge()
  return true
}
function updateBadge(){
  const total=runningCount()
  $('activityBadge').textContent=!homeHasData?'…':monitorError?(total?total+'+':'—'):String(total)
}
function renderActivity(){
  if(activePage!=='activity'||!me)return
  const partial=monitorError||!homeHasData||activityFailed
  const q=$('activityQuery').value.trim().toLowerCase()
  const total=runningCount(),all=threads.filter(isRunning)
  $('activitySettings').hidden=!hostWindow&&!me.portal?.manager&&!me.admin
  $('activitySync').textContent=activityFailed?'同步暂停':!homeHasData?'同步中':new Date(lastSync).toTimeString().slice(0,8)+' 同步'
  const key=JSON.stringify([q,homeHasData,monitorError,activityFailed,me.portal?.monitor,observedProjects,
    all.map(t=>[t.id,t.cwd,t.title,t.inferred,t.updatedAt])])
  if(activityKey===key)return
  activityKey=key
  const grouped=new Map()
  for(const t of all){
    if(!grouped.has(t.cwd))grouped.set(t.cwd,{root:t.cwd,name:nameOf(t.cwd),tasks:[],updatedAt:0})
    const item=grouped.get(t.cwd)
    item.tasks.push(t)
    item.updatedAt=Math.max(item.updatedAt,Number(t.updatedAt)||0)
  }
  const named=me.portal?.monitor===true
  const rows=[...grouped.values(),...observedProjects].sort((a,b)=>(b.updatedAt||0)-(a.updatedAt||0))
  const projectCount=grouped.size+(named?observedProjects.filter(p=>p.name!=='未归入项目').length:0)
  $('activityTitle').textContent=activityFailed?'等待重新同步':!homeHasData?'正在读取执行状态…':!total&&partial?'暂时无法确认全部任务':
    !total?'暂无执行中的任务':(partial?'至少 ':'')+total+' 项任务执行中'
  const scope=[
    projectCount?projectCount+' 个项目':'',all.length?all.length+' 条会话':'',
    extraCount()?extraCount()+' 项仅状态':''
  ].filter(Boolean)
  $('activityScope').replaceChildren(...(!homeHasData?['正在连接 Mac mini']:scope.length?scope:['窗口在前台时自动同步']).map(label=>el('span',label)))
  const warning=activityFailed?(homeHasData?'当前显示上次同步的结果，正在重试。':'无法读取任务状态，正在重试。'):
    monitorError?'其他工作区状态暂不可用，稍后会自动重试。':
    extraCount()&&!named?'其他工作区只显示合计。可在 Mac 或管理设备中开启「同步其他项目状态」查看项目名称。':''
  $('activityWarning').hidden=!warning;$('activityWarning').textContent=warning
  const list=$('activityList'),focus=document.activeElement?.dataset?.task
  list.replaceChildren()
  for(const [i,p] of rows.entries()){
    const match=p.name.toLowerCase().includes(q)
    const tasks=p.tasks?.filter(t=>match||String(t.title).toLowerCase().includes(q))
    if(!match&&!tasks?.length)continue
    const card=el('section','','liveProject'+(tasks?'':' limited'))
    const top=el('div','','liveTop'),info=el('div')
    info.append(el('h3',p.name),el('small',(tasks?'已授权':'仅状态')+(p.updatedAt?' · '+when(p.updatedAt):'')))
    top.append(info,el('span',(p.tasks?.length||p.active)+' 项','liveNumber'))
    card.append(top)
    for(const task of tasks||[]){
      const b=button('','liveTask',()=>openLiveTask(task.id))
      b.dataset.task=task.id
      const desc=el('span')
      desc.append(el('span',task.title||'未命名会话','liveName'),el('small',status(task)+' · '+when(task.updatedAt)))
      b.append(desc,el('span','打开','openLive'));card.append(b)
    }
    if(!tasks)card.append(el('p','仅同步执行数量，未开放会话和文件。'))
    list.append(card)
  }
  if(focus)Array.from(list.querySelectorAll('button')).find(b=>b.dataset.task===focus)?.focus({preventScroll:true})
  $('activityEmpty').hidden=!!list.childElementCount||!homeHasData
  $('activityEmpty').textContent=q?'没有匹配的项目或会话':monitorError?'已授权项目中暂无执行中的任务。':'任务开始后会自动出现在这里。可切到「会话」查看历史或新建任务。'
}
async function openLiveTask(id){
  if(pending)return toast('正在提交指令，请稍候。')
  const t=threads.find(t=>t.id===id&&isRunning(t)&&me.roots.includes(t.cwd))
  if(!t)return toast('这项任务的状态已变化，请刷新。')
  if(selected!==id&&$('command').value.trim()&&!confirm('放弃当前未发送的草稿？'))return
  if(selected!==id)$('command').value=''
  cwd=t.cwd;$('project').value=cwd;$('search').value='';filter='all'
  document.querySelectorAll('[data-filter]').forEach(n=>n.classList.toggle('on',n.dataset.filter==='all'))
  show('work',false)
  await choose(id,true,true)
}
function displayThreads(){
  const q=cwd?$('search').value.trim().toLowerCase():''
  const busy=filter==='active'
  const list=threads.filter(t=>(busy?isRunning(t):t.cwd===cwd)&&(!q||(t.title+' '+nameOf(t.cwd)).toLowerCase().includes(q)))
  const running=runningCount()
  $('runningFilter').textContent=runningLabel(running)
  $('runningFilter').classList.toggle('liveCount',running>0)
  $('search').placeholder=busy?'跨项目搜索执行中的会话':'搜索本项目会话'
  $('count').textContent=busy?'跨项目':list.length+' 条'
  const unused=$(cwd?'emptyActivity':'workActivity')
  unused.hidden=true;unused.replaceChildren()
  showObserved(cwd?'workActivity':'emptyActivity',q)
  const rows=list.map(t=>{
    const row=button('','item'+(t.id===selected?' on':''),async()=>{
      if(pending)return
      if(t.cwd!==cwd){
        if($('command').value.trim()&&!confirm('放弃当前未发送的草稿？'))return
        $('command').value='';cwd=t.cwd;$('project').value=cwd;selected=null
      }
      await choose(t.id)
    })
    const info=el('div'),line=el('small')
    if(busy)info.append(el('span',nameOf(t.cwd),'threadProject'))
    line.append(el('time',when(t.updatedAt)),el('span',status(t),t.status))
    info.append(el('b',t.title),line);row.append(info);return row
  })
  const empty=q?'没有匹配的会话':busy?(extraCount()?'在 Mac 授权对应项目后，可查看上方任务的会话。':monitorError?'已授权项目暂无执行中的任务':'暂无执行中的任务'):'暂无会话，点「新建」开始任务'
  $('threads').replaceChildren(...(rows.length?rows:[el('p',empty,'placeholder')]))
}
let listEpoch=0,reading=0,readingId=null
async function loadThreads(quiet=false){
  if(!me)return
  const epoch=++listEpoch
  const prev=threads.find(t=>t.id===selected)
  let data
  try{data=await api('threads',quiet?{since:snapshotVersion}:{})}
  catch(error){
    if(epoch===listEpoch&&activePage==='activity'&&me){activityFailed=true;renderActivity()}
    throw error
  }
  if(epoch!==listEpoch||!me||!['activity','work'].includes(activePage))return
  const changed=updateThreads(data)
  activityFailed=false
  if(changed||!quiet){
    $('new').disabled=mode==='readonly-history'
    for(const option of $('project').options){
      const count=threads.filter(t=>t.cwd===option.value&&isRunning(t)).length
      option.textContent=nameOf(option.value)+(count?' · '+count:'')
    }
    if(activePage==='work')displayThreads()
  }
  if(activePage==='activity'){renderActivity();return}
  if(!cwd)return
  // On a phone the list and the message pane are mutually exclusive.
  // Don't read the first or last-open thread behind the list.
  if(matchMedia('(max-width:700px)').matches&&!$('workspace').classList.contains('opened'))return
  if(selected===null){
    const first=threads.find(t=>t.cwd===cwd)
    return choose(first?.id||'',false)
  }
  const now=threads.find(t=>t.id===selected)
  // A foreground delivery may have cleared the detail view while this poll
  // superseded its thread list request. Don't wait for the periodic reread.
  if(quiet&&readingId===selected)return
  const refresh=!quiet||!cur||now?.status!==prev?.status||now?.updatedAt!==prev?.updatedAt||Date.now()-lastReadAt>=(cur.status==='active'?8000:30000)
  if(selected&&!pending&&refresh)await readThread(selected)
}
async function choose(id,open=true,globalView=false){
  if(pending||!cwd)return
  if(id!==selected&&$('command').value.trim()&&!confirm('放弃当前未发送的草稿？'))return
  consoleUI.stopVoice()
  if(selected!==id){$('command').value='';$('voiceNote').hidden=true}
  fromActivity=globalView
  conversationView.reset()
  selected=id;cur=null;lastHistory=''
  $('workspace').classList.toggle('opened',open)
  $('compose').hidden=true
  displayThreads()
  if(id){
    $('threadName').textContent=threads.find(t=>t.id===id)?.title||'正在读取'
    $('taskState').textContent=''
    $('history').replaceChildren(el('p','正在读取对话…','placeholder'))
    return readThread(id)
  }
  $('threadName').textContent=nameOf(cwd)+' / 新建任务'
  $('taskState').textContent=''
  const place=el('div','','placeholder')
  place.append(el('h2',mode==='readonly-history'?'仅能查看历史记录':'新建 Codex 任务'),
    el('p',mode==='readonly-history'?'请在 Mac 上检查 Codex 是否已登录。':'任务在 Mac mini 上的「'+nameOf(cwd)+'」项目内执行。'))
  $('history').replaceChildren(place)
  $('compose').hidden=mode==='readonly-history'
  $('notice').textContent='工作区内可写 · 自动拒绝提权请求'
  pickModel.work(null,pending)
  $('send').textContent='开始任务';$('stop').hidden=true
  renderDelivery()
  if(open)$('command').focus()
}
async function readThread(id){
  const call=++reading
  readingId=id
  let result
  try{
    result=await api('read',{id,
      ...(me.portal?.threadImages&&lastHistory&&cur?.id===id?{since:lastHistory}:{})})
  }finally{if(call===reading)readingId=null}
  if(id!==selected||call!==reading||!me)return
  const {thread:t,items,version,unchanged}=result
  cur=t;lastReadAt=Date.now()
  pickModel.work(t,pending)
  const index=threads.findIndex(item=>item.id===id&&item.cwd===t.cwd)
  if(index>=0&&threads[index].status!==t.status&&Number(t.updatedAt)>=Number(threads[index].updatedAt)){
    threads[index]=t;snapshotVersion=''
    updateBadge();displayThreads();renderActivity();renderHome()
  }
  $('threadName').textContent=t.title
  $('taskState').textContent=status(t)
  $('taskState').className='tag '+t.status
  const resume=me.portal?.delivery&&t.canResume===true&&!t.canSteer
  $('notice').textContent=(t.canSteer?'追加到当前执行，沿用原任务权限。':resume?(me.portal.desktopDelivery?'继续原会话。桌面已打开时由原 Codex 按原权限和模型接收。':'继续原会话，在已授权工作区恢复后追加这条指令。'):t.canSend?'继续此会话，在已授权的工作区内执行。':t.inferred&&isRunning(t)?'根据 Mac 近期活动判断。留言进入原会话队列，等待桌面 Codex 读取。':'仅给原会话排队。原 Codex 读取后才会执行，沿用原会话权限。')+
    (Number.isSafeInteger(t.queueCount)&&t.queueCount>=0?' 当前队列 '+t.queueCount+' 条。':'')
  $('send').textContent=t.canSteer?'追加指令':resume?'继续原会话':t.canSend?'发送':'排队留言'
  $('stop').hidden=!t.canSteer
  $('compose').hidden=false
  renderDelivery()
  if(unchanged&&version===lastHistory)return
  const key=version||JSON.stringify(items)
  if(key!==lastHistory){
    lastHistory=key
    conversationView.render(id,items)
  }
}
$('search').oninput=displayThreads
$('new').onclick=()=>handle(()=>choose(''))
$('back').onclick=()=>{
  conversationView.release()
  consoleUI.stopVoice();$('workspace').classList.remove('opened')
  if(fromActivity){fromActivity=false;show('activity')}
}
$('project').onchange=()=>{
  if($('command').value.trim()&&!confirm('放弃当前未发送的草稿？')){$('project').value=cwd;return}
  consoleUI.stopVoice();$('voiceNote').hidden=true
  conversationView.reset();$('history').replaceChildren()
  $('command').value='';cwd=$('project').value;selected=null;$('search').value='';filter='all'
  document.querySelectorAll('[data-filter]').forEach(n=>n.classList.toggle('on',n.dataset.filter==='all'))
  handle(loadThreads)
}
document.querySelectorAll('[data-filter]').forEach(b=>b.onclick=()=>{
  filter=b.dataset.filter
  document.querySelectorAll('[data-filter]').forEach(n=>n.classList.toggle('on',n===b));displayThreads()
})
let workOperation=0
function deliveryContext(record){
  const thread=threads.find(t=>t.id===(record.id||record.sourceId))
  const root=record.cwd||thread?.cwd
  return {root:root&&me?.roots.includes(root)?root:null,id:record.id||record.sourceId}
}
function renderDelivery(){
  const record=workDelivery.record,visible=me&&record?.owner===me.id
  $('deliveryStatus').hidden=!visible
  $('send').disabled=pending||workDelivery.blocked
  if(!visible){
    for(const id of ['deliveryTitle','deliveryText','deliveryRef'])$(id).textContent=''
    return
  }
  const context=deliveryContext(record),known=['accepted','queued','failed'].includes(record.status)
  const desktop=record.desktop===true
  const canQuery=record.modern&&me.portal?.delivery&&(!known||record.status==='failed'||desktop&&record.status==='queued')
  const messages={
    pending:['正在确认送达','Mac 正在确认这条指令，请勿重复发送。'],
    accepted:desktop?['原会话已接收','已在原 Codex 会话中找到这条指令的新轮次。请查看会话执行结果。']:['指令已接收','Codex 已接收指令，执行结果请查看会话。'],
    queued:desktop?['等待桌面 Codex 接收','已交给原会话。正在核对执行轮次，通常需约 10 秒。若长时间未接收，请在桌面打开原会话，勿重复发送。']:['已加入原会话队列','等待原 Codex 读取后执行，可查看会话中的队列数量。'],
    failed:['本次提交失败',record.error?'':record.restored?'可点「查询回执」核对原因。主机重启后可能无法恢复详情。':'请核对原会话后再处理。'],
    uncertain:['送达结果待核对',canQuery?'连接中断或回执无法确认，正在查询，请勿重复发送。':'当前主机无法查询回执，请先在原会话和队列核对。'],
    missing:['暂未找到回执','没有回执不代表没有执行。请先在原会话和队列核对，勿重复发送。']
  }
  const [title,message]=messages[record.status]
  $('deliveryTitle').textContent=title
  $('deliveryText').textContent=message+((context.root||record.status==='failed'&&!record.sourceId)&&record.error?' '+record.error:'')+
    (record.text===null?' 本页已刷新，原稿未保存在浏览器。':!known||record.status==='failed'?' 原稿仍在本页，刷新前可复制保留。':'')+
    (!workDelivery.persisted?' 浏览器未能保存回执索引，请在刷新前完成核对。':'')
  $('deliveryRef').textContent=(context.root?nameOf(context.root)+' · ':'')+when(record.startedAt)+' · 提交尾号 '+record.requestId.slice(-8)
  $('deliveryCheck').hidden=!canQuery;$('deliveryCheck').disabled=workDelivery.busy
  $('deliveryCheck').textContent=workDelivery.busy?'查询中…':'查询回执'
  $('deliveryRestore').hidden=!context.root
  $('deliveryRestore').disabled=pending
  $('deliveryRestore').textContent=known&&record.status!=='failed'||record.text===null?'查看会话':'查看原稿'
  $('deliveryCopy').hidden=!context.root||typeof record.text!=='string'
  $('deliveryUnlock').hidden=!['uncertain','missing'].includes(record.status)
  $('deliveryUnlock').disabled=workDelivery.busy||pending
  $('deliveryDismiss').hidden=!known
}
function settleDelivery(){
  const record=workDelivery.record
  if(pending||!me||record?.owner!==me.id||record.handled||!['accepted','queued'].includes(record.status))return
  workDelivery.handled()
  const context=deliveryContext(record)
  if(context.root===cwd&&selected===record.sourceId){
    if(typeof record.text==='string'&&$('command').value.trim()===record.text.trim())$('command').value=''
    if(record.id){selected=record.id;cur=null;lastHistory='';$('compose').hidden=true}
  }
  snapshotVersion=''
  toast(record.desktop?(record.status==='queued'?'已交给原会话，等待桌面 Codex 接收':'原会话已接收指令'):record.status==='queued'?'已加入原会话队列，等待 Codex 读取':'Codex 已接收指令')
  if(['work','activity'].includes(activePage))void loadThreads().catch(()=>toast('指令已接收，记录暂未刷新，请稍后刷新。'))
}
function clearWorkSession(forget=false){
  conversationView.reset()
  pickModel.clear()
  workOperation++;listEpoch++;reading++;readingId=null
  if(forget)workDelivery.logout();else workDelivery.bind(null)
  selected=null;cur=null;threads=[];cwd='';lastHistory='';snapshotVersion=''
  $('command').value='';$('history').replaceChildren();$('threads').replaceChildren();$('compose').hidden=true
  $('project').replaceChildren();$('threadName').textContent='项目动态';$('taskState').textContent='';$('notice').textContent=''
  $('voiceNote').hidden=true;$('voiceNote').replaceChildren()
  setBusy(false)
}
async function checkWorkDelivery(force=false){
  if(!me||document.hidden||!me.portal?.delivery)return
  await workDelivery.check(force)
  settleDelivery()
}
$('deliveryCheck').onclick=()=>handle(()=>checkWorkDelivery(true))
$('deliveryCopy').onclick=()=>handle(async()=>{
  const record=workDelivery.record
  if(record?.owner!==me?.id||typeof record.text!=='string'||!deliveryContext(record).root)return
  await navigator.clipboard.writeText(record.text);toast('已复制原稿')
})
$('deliveryRestore').onclick=()=>handle(async()=>{
  const record=workDelivery.record,context=record&&deliveryContext(record),owner=me?.id
  if(pending||record?.owner!==owner||!context?.root)return
  if($('command').value.trim()&&$('command').value.trim()!==record.text?.trim()&&!confirm('替换当前未发送的草稿？'))return
  $('command').value='';cwd=context.root;$('project').value=cwd;selected=null
  await choose(context.id||'',true)
  if(me?.id!==owner||workDelivery.record!==record)return
  if(!['accepted','queued'].includes(record.status)&&typeof record.text==='string')$('command').value=record.text
  renderDelivery()
})
$('deliveryUnlock').onclick=()=>{
  const record=workDelivery.record
  if(pending||workDelivery.busy||record?.owner!==me?.id||!['uncertain','missing'].includes(record.status))return
  if(!confirm('请先在 Codex 原会话和队列核对是否已收到。解除锁定后再次发送可能重复执行。确认已核对？'))return
  workDelivery.forget();renderDelivery()
}
$('deliveryDismiss').onclick=()=>{
  if(!workDelivery.blocked)workDelivery.forget()
}
setInterval(()=>{void checkWorkDelivery()},2000)
document.addEventListener('visibilitychange',()=>{if(!document.hidden)void checkWorkDelivery()})
window.addEventListener('online',()=>{void checkWorkDelivery(true)})
function setBusy(b){
  pending=b
  pickModel.work(cur,pending)
  for(const id of ['command','send','project','stop','mic'])$(id).disabled=b
  renderDelivery()
}
$('compose').onsubmit=e=>{
  e.preventDefault()
  const text=$('command').value.trim()
  if(!text||pending||workDelivery.blocked||selected===null||(selected&&!cur))return
  consoleUI.stopVoice();$('voiceNote').hidden=true
  const modern=me.portal?.delivery===true,operation=++workOperation
  let submission
  try{submission=workSubmission({id:selected,cwd,text,thread:cur,modern})}
  catch(error){toast(error.message);return}
  if(submission.payload.resume&&me.portal?.desktopDelivery)submission.payload.allowDesktop=true
  const choice=$('workModel')
  if(me.portal?.models&&choice.value&&!choice.disabled&&submission.route==='send'&&!submission.payload.expectedTurnId)
    submission.payload.model=choice.value
  setBusy(true)
  handle(async()=>{
    try{
      await workDelivery.submit({...submission,cwd,title:cur?.title||nameOf(cwd),modern})
    }finally{if(operation===workOperation){setBusy(false);settleDelivery()}}
  })
}
$('command').onkeydown=e=>{if((e.ctrlKey||e.metaKey)&&e.key==='Enter'&&!e.isComposing){e.preventDefault();$('compose').requestSubmit()}}
$('stop').onclick=()=>handle(async()=>{
  if(!cur?.canSteer||pending||!confirm('请求停止当前执行？'))return
  const operation=++workOperation,owner=me.id
  setBusy(true)
  try{await api('interrupt',{id:cur.id,expectedTurnId:cur.turnId});if(owner===me?.id&&operation===workOperation)toast('已请求停止')}
  finally{if(operation===workOperation)setBusy(false)}
  if(owner===me?.id&&operation===workOperation)await loadThreads()
})
let directory='',file='',original='',revision='',url='',fileCall=0,openedProject=''
function dirty(){return revision&&original!==$('editor').value}
function discard(){return !dirty()||confirm('放弃尚未保存的文件修改？')}
window.onbeforeunload=e=>{if(dirty()||$('command').value||$('question').value||(workDelivery.record?.text&&!['accepted','queued'].includes(workDelivery.record.status))){e.preventDefault();e.returnValue=true}}
function clearFile(){
  fileCall++;file='';original='';revision=''
  if(url)URL.revokeObjectURL(url);url=''
  $('editor').hidden=true;$('editor').value=''
  $('image').hidden=true;$('image').removeAttribute('src')
  $('preview').hidden=false;$('preview').querySelector('p').textContent='选择项目内的文件'
  $('filename').textContent='文件预览'
  $('download').disabled=true;$('save').disabled=true
  $('fileStatus').textContent='文本编辑上限 1 MB，单次传输上限 32 MB。'
}
function size(n){return n<1024?n+' B':n<1048576?(n/1024).toFixed(1)+' KB':(n/1048576).toFixed(1)+' MB'}
const fullPath=name=>directory?directory+'/'+name:name
async function openDir(path){
  if(!discard()){$('fileProject').value=openedProject;return}
  clearFile()
  const project=$('fileProject').value
  openedProject=project
  const n=fileCall
  $('entries').replaceChildren()
  $('upload').disabled=!project
  $('files').classList.remove('opened')
  $('parent').disabled=!path;directory=path
  $('path').textContent='/'+path
  if(!project){$('entries').append(el('p','请先在 Mac 上授权项目','placeholder'));return}
  const {entries}=await api('list',{cwd:project,path})
  if(n!==fileCall)return
  for(const entry of entries){
    const dir=entry.type==='dir'
    const row=button('','item',()=>dir?openDir(fullPath(entry.name)):openFile(entry))
    const info=el('div')
    info.append(el('b',entry.name),el('small',(dir?'文件夹':size(entry.size))+' · '+when(entry.mtime)))
    row.append(el('span',dir?'目录':'文件','entryKind'),info)
    $('entries').append(row)
  }
  if(!entries.length)$('entries').append(el('p','该目录没有可见文件','placeholder'))
}
async function openFile(entry){
  if(!discard())return
  clearFile()
  const n=fileCall
  file=fullPath(entry.name)
  $('files').classList.add('opened')
  $('filename').textContent=entry.name
  $('download').disabled=entry.size>33554432
  $('preview').querySelector('p').textContent='读取中…'
  const target={cwd:$('fileProject').value,path:file}
  try{
    const image=file.match(/\.(jpe?g|png|gif|webp)$/i)
    if(image){
      const bytes=await api('download',target)
      if(n!==fileCall)return
      url=URL.createObjectURL(new Blob([bytes],{type:'image/'+image[1].toLowerCase().replace(/^jpg$/,'jpeg')}))
      $('image').src=url;$('image').hidden=false
    }else{
      const result=await api('file',target)
      if(n!==fileCall)return
      $('editor').value=result.text
      original=$('editor').value
      revision=result.revision
      $('editor').hidden=false
      $('editor').dataset.eol=result.text.includes('\r\n')?'crlf':'lf'
    }
    $('preview').hidden=true
  }catch(e){if(n===fileCall)$('preview').querySelector('p').textContent=e.message}
}
async function openProjectFiles(root){
  if(!root||pending||!me.roots.includes(root))return
  if(cwd!==root&&$('command').value.trim()&&!confirm('放弃当前未发送的草稿？')){$('fileProject').value=openedProject;return}
  const revisit=openedProject===root&&$('entries').childElementCount>0
  if(!revisit&&dirty()&&!discard()){$('fileProject').value=openedProject;return}
  if(cwd!==root){
    $('command').value='';selected=null;cwd=root;$('project').value=root;$('search').value=''
    filter='all';$('workspace').classList.remove('opened')
    document.querySelectorAll('[data-filter]').forEach(n=>n.classList.toggle('on',n.dataset.filter==='all'))
  }
  $('fileProject').value=root
  show('files',false)
  if(!revisit){clearFile();await openDir('')}
}
$('fileProject').onchange=()=>handle(()=>openProjectFiles($('fileProject').value))
$('parent').onclick=()=>handle(()=>openDir(directory.split('/').slice(0,-1).join('/')))
$('fileBack').onclick=()=>$('files').classList.remove('opened')
$('editor').oninput=()=>{$('save').disabled=!dirty();$('fileStatus').textContent=dirty()?'有未保存的修改':'与 Mac 上读取的版本一致'}
$('save').onclick=()=>handle(async()=>{
  if(!dirty())return
  const text=$('editor').value,n=fileCall
  $('save').disabled=true
  try{
    const data=await api('save',{cwd:$('fileProject').value,path:file,text:$('editor').dataset.eol==='crlf'?text.replaceAll('\n','\r\n'):text,revision})
    if(n!==fileCall)return
    original=text;revision=data.revision;$('fileStatus').textContent=dirty()?'仍有未保存的修改':'已保存到 Mac mini'
  }finally{$('save').disabled=!dirty()}
})
$('upload').onclick=()=>$('choose').click()
$('choose').onchange=()=>handle(async()=>{
  const f=$('choose').files[0];$('choose').value=''
  if(!f)return
  if(f.size>33554432)throw Error('文件超过 32 MB')
  const query=new URLSearchParams({cwd:$('fileProject').value,path:fullPath(f.name)})
  await api('upload?'+query,f)
  toast('已上传 '+f.name)
  if(!dirty())await openDir(directory)
})
$('download').onclick=()=>handle(async()=>{
  const name=file.split('/').pop()
  const blob=await api('download',{cwd:$('fileProject').value,path:file})
  const native=window.webkit?.messageHandlers?.jarvisSave
  if(native){
    const base64=await new Promise((resolve,reject)=>{
      const reader=new FileReader()
      reader.onload=()=>resolve(reader.result.split(',')[1])
      reader.onerror=()=>reject(Error('未能读取文件'))
      reader.readAsDataURL(blob)
    })
    return native.postMessage({name,base64})
  }
  const link=el('a');link.href=URL.createObjectURL(blob);link.download=name
  document.body.append(link);link.click();link.remove();setTimeout(()=>URL.revokeObjectURL(link.href),30000)
})
// Launchpad. Only the authenticated /me response can provide project roots.
// The bookmarks and their order stay on this device and never enter the Codex API.
let dashboardKey='',homeHasData=false,preferences,profileId,homeRequest
function siteAddress(value){
  if(typeof value!=='string'||!value.trim()||value.length>2048)return ''
  try{
    const plain=value.trim()
    const u=new URL(/^[\w+.-]+:/.test(plain)?plain:'https://'+plain)
    if(u.protocol!=='https:'||u.username||u.password||(u.origin===location.origin&&(basePath==='/'||/^\/jarvis(?:\/|$)/i.test(u.pathname)))||!u.hostname.includes('.')||/[\\\s]/.test(plain))return ''
    return u.href
  }catch{return ''}
}
function homePrefs(){
  if(preferences&&profileId===me.id)return preferences
  profileId=me.id
  let saved
  try{saved=JSON.parse(localStorage.getItem('deck:'+profileId))}catch{}
  // Seed only a new deck. An empty saved list is a deliberate user choice.
  const sites=Array.isArray(saved?.sites)
    ?saved.sites.filter(s=>typeof s?.name==='string'&&siteAddress(s.url))
    :catalog.map(site=>({...site}))
  preferences={
    sites,
    shortcuts:Array.isArray(saved?.shortcuts)?saved.shortcuts.filter(x=>typeof x?.name==='string'&&typeof x?.label==='string'):[],
    pinned:Array.isArray(saved?.pinned)?saved.pinned.filter(x=>typeof x==='string'):[],
    links:Object.fromEntries(Object.entries(saved?.links||{}).filter(([,url])=>siteAddress(url)))
  }
  return preferences
}
function savePrefs(){
  if(profileId!==me?.id)return
  try{localStorage.setItem('deck:'+profileId,JSON.stringify(preferences))}
  catch{toast('本机存储不可用，修改只在本次打开时有效。')}
  dashboardKey='';renderHome()
}
function external(url,cls,label){
  const a=el('a','',cls)
  a.href=siteAddress(url);a.target='_blank';a.rel='noopener noreferrer';a.setAttribute('aria-label',label)
  return a
}
const siteRail=$('siteTiles'),wideSites=matchMedia('(min-width:460px)')
function siteIndex(){
  const stride=siteRail.children[1]?.offsetLeft
  return stride?Math.max(0,Math.min(siteRail.childElementCount-1,Math.round(siteRail.scrollLeft/stride))):0
}
function updateSitePager(){
  const total=siteRail.childElementCount,index=siteIndex()
  $('sitePager').hidden=total<2
  const label=total?(index+1)+' / '+total:''
  if($('sitePage').textContent===label)return
  $('sitePage').textContent=label
  $('sitePrev').disabled=index===0
  $('siteNext').disabled=index>=total-1
}
function stepSites(step){
  const page=siteRail.children[siteIndex()+step]
  if(page)siteRail.scrollTo({left:page.offsetLeft,behavior:matchMedia('(prefers-reduced-motion: reduce)').matches?'instant':'smooth'})
}
$('sitePrev').onclick=()=>stepSites(-1)
$('siteNext').onclick=()=>stepSites(1)
siteRail.addEventListener('scroll',updateSitePager,{passive:true})
wideSites.addEventListener('change',()=>{if(me&&siteRail.childElementCount)drawSites()})
function drawSites(){
  const size=wideSites.matches?12:9
  const links=homePrefs().sites.map(({name,url,short})=>{
    const link=external(url,'siteTile site glass','打开 '+name)
    link.append(el('span',short||name));link.title=name+' · '+new URL(link.href).hostname
    return link
  })
  if(!links.length)links.push(button('添加常用网站','siteTile site glass',()=>editSite()))
  siteRail.classList.toggle('compactSites',!wideSites.matches)
  siteRail.replaceChildren()
  for(let i=0;i<links.length;i+=size){
    const page=el('div','','siteGroup')
    page.setAttribute('role','group')
    page.setAttribute('aria-label','第 '+(i/size+1)+' 页')
    page.append(...links.slice(i,i+size))
    siteRail.append(page)
  }
  siteRail.scrollLeft=0
  updateSitePager()
}

// The signed host report arrives with /me. Keep its updates independent of
// task polling and site pagination, including when the host stops reporting.
const updateServerMonitor=mountServerMonitor()
function mountServerMonitor(){
  const usage=$('serverUsage'),status=$('serverStatus'),sites=$('serverSites'),more=$('serverMore')
  const units=['B','KiB','MiB','GiB','TiB','PiB']
  const known=n=>Number.isFinite(n)&&n>=0
  const short=n=>String(Number(n.toFixed(1)))
  const percentage=n=>!known(n)?'—':n>0&&n<0.1?'<0.1%':short(n)+'%'
  function bytes(n,lowerBound=false){
    if(!known(n))return '—'
    let unit=0
    while(n>=1024&&unit<units.length-1){n/=1024;unit++}
    // A partial directory scan never establishes a higher rounded-up bound.
    return (lowerBound?'≥'+short(Math.floor(n*10)/10):short(n))+' '+units[unit]
  }
  function time(at){
    const date=new Date(at)
    const day=date.toDateString()===new Date().toDateString()?'':date.toLocaleDateString('zh-CN')+' '
    return day+date.toLocaleTimeString('zh-CN',{hour12:false})
  }
  function bar(portion){
    const track=el('div','','serverBar'),fill=el('div')
    track.setAttribute('aria-hidden','true')
    fill.style.width=Math.min(100,portion)+'%'
    track.append(fill)
    return track
  }
  function metric(label,percent,detail){
    const item=el('div')
    item.append(el('span',label),el('strong',percentage(percent)),bar(percent??0),el('small',detail))
    return item
  }
  function capacity(label,reading){
    const {used,total}=reading||{}
    if(!known(used)||!known(total)||!total||used>total)return metric(label,null,'暂无数据')
    const a=bytes(used),b=bytes(total)
    const sameUnit=a.split(' ')[1]===b.split(' ')[1]
    return metric(label,100*used/total,(sameUnit?a.split(' ')[0]:a)+' / '+b)
  }
  let data,reportKey,usageKey,rankKey,expiry,field='storage',expanded=false
  function rank(){
    if(!me||!data)return
    const memory=field==='memory',limit=5
    const rows=(data.sites||[]).map(s=>({name:s.name,value:s[field],shared:s.shared,
      partial:!memory&&s.partial===true&&known(s.storage)}))
    const key=JSON.stringify([field,expanded,memory?null:data.diskAt,rows])
    if(key===rankKey)return
    rankKey=key
    $('rankMemory').setAttribute('aria-pressed',String(memory))
    $('rankStorage').setAttribute('aria-pressed',String(!memory))
    $('serverRankNote').textContent=!rows.length?'暂无网站数据。':
      memory?'按服务统计，含缓存。共享服务不重复分摊。':
      (data.diskAt?'网站目录统计于 '+time(data.diskAt):'暂未统计网站目录')+
      (rows.some(r=>r.partial)?' · ≥ 仅统计可读取的部分':'')
    rows.sort((a,b)=>(b.value??-1)-(a.value??-1))
    const max=rows[0]?.value
    sites.replaceChildren(...rows.slice(0,expanded?rows.length:limit).map(({name,value,shared,partial},i)=>{
      const row=el('li'),label=el('span',name,'serverSiteName')
      if(shared)label.append(el('small','共享'))
      row.append(el('span',known(value)?String(i+1):'—','serverPosition'),label,
        bar(max&&known(value)?100*value/max:0),el('strong',bytes(value,partial)))
      return row
    }))
    more.hidden=rows.length<=limit
    more.textContent=expanded?'收起排行':'展开全部 '+rows.length+' 项'
    more.setAttribute('aria-expanded',String(expanded))
  }
  $('rankMemory').onclick=()=>{field='memory';rank()}
  $('rankStorage').onclick=()=>{field='storage';rank()}
  more.onclick=()=>{expanded=!expanded;rank()}
  const behavior=()=>matchMedia('(prefers-reduced-motion: reduce)').matches?'auto':'smooth'
  $('serverJump').onclick=()=>{
    $('serverHeading').focus({preventScroll:true})
    $('serverMonitor').scrollIntoView({behavior:behavior(),block:'start'})
  }
  $('serverBack').onclick=()=>{
    $('homeNav').focus({preventScroll:true})
    $('home').scrollTo({top:0,behavior:behavior()})
  }
  function refreshAge(){
    if(!data)return
    const left=data.at+90000-Date.now()
    status.classList.toggle('expired',left<0)
    status.textContent=(left<0?'数据已过期 · ':'')+'更新于 '+time(data.at)
    if(left>=0)expiry=setTimeout(refreshAge,left+1)
  }
  return report=>{
    const key=JSON.stringify(report??null)
    if(key===reportKey)return
    clearTimeout(expiry)
    reportKey=key
    data=report
    usage.hidden=$('serverRanking').hidden=!data
    if(!data){
      status.classList.remove('expired')
      status.textContent='未接入 · 暂未收到服务器数据'
      usage.replaceChildren();sites.replaceChildren()
      $('serverRankNote').textContent=''
      more.hidden=true;more.textContent=''
      more.setAttribute('aria-expanded','false')
      field='storage';expanded=false;rankKey=usageKey=''
      return
    }
    refreshAge()
    const nextUsage=JSON.stringify([data.cpu,data.memory,data.disk])
    if(usageKey!==nextUsage){
      usageKey=nextUsage
      usage.replaceChildren(metric('CPU',data.cpu,known(data.cpu)?'使用率':'暂无数据'),
        capacity('内存',data.memory),capacity('系统盘',data.disk))
    }
    rank()
  }
}
function summaries(){
  const prefs=homePrefs(),items=me.roots.map((root,i)=>{
    const matches=threads.filter(t=>t.cwd===root).sort((a,b)=>b.updatedAt-a.updatedAt)
    const active=matches.filter(t=>t.status==='active')
    const first=active[0]||matches[0],name=nameOf(root),pin=prefs.pinned.indexOf(root)
    return {root,name,i,pin,first,active:active.length,count:matches.length}
  })
  return items.sort((a,b)=>(a.pin<0?1e6:a.pin)-(b.pin<0?1e6:b.pin)||Number(!a.active)-Number(!b.active)||a.i-b.i)
}
function renderAgentTasks(projects){
  const box=$('agentTasks')
  if(!box)return
  const live=threads.filter(t=>me.roots.includes(t.cwd)&&isRunning(t))
    .sort((a,b)=>Number(!!a.inferred)-Number(!!b.inferred)||(Number(b.updatedAt)||0)-(Number(a.updatedAt)||0))
  const extra=extraCount(),total=live.length+extra
  $('homeCount').textContent=!homeHasData?'…':monitorError?(total?total+'+':'—'):String(total)
  $('homeCount').title='已授权会话与仅显示数量的任务合计'
  box.replaceChildren()
  function row(root,thread,action){
    const line=el('div','','taskrow'),open=()=>openProject(root,thread?.id,action!=='查看任务')
    const name=button('','taskname',open),heading=el('div')
    heading.append(el('b',nameOf(root)))
    if(thread?.updatedAt){const time=el('time',when(thread.updatedAt));time.title='会话最后更新';heading.append(time)}
    name.append(heading,el('small',thread?.title||'打开项目，新建任务'))
    if(thread&&(thread.queueCount>0||thread.inferred||thread.status!=='active'))name.append(el('small',status(thread)+(Number.isSafeInteger(thread.queueCount)&&thread.queueCount>0?' · 待处理 '+thread.queueCount+' 条':''),'taskMeta'))
    name.setAttribute('aria-label','打开 '+nameOf(root)+(thread?' · '+thread.title:''))
    line.append(name,button(action,'taskAction',open))
    return line
  }
  for(const thread of live.slice(0,2)){
    const action=thread.canSteer&&thread.turnId?'追加指令':
      !thread.canSend&&!thread.canResume&&mode!=='readonly-history'&&me.portal?.delivery?'排队留言':'查看任务'
    box.append(row(thread.cwd,thread,action))
  }
  if(!live.length){
    box.append(el('p',!homeHasData?'正在读取任务状态…':monitorError?'部分任务状态暂不可用，以下是最近项目。':
      extra?'当前授权项目暂无执行中任务。':'暂无执行中的任务，可从最近项目继续。','taskEmpty'))
    for(const project of [...projects].sort((a,b)=>(Number(b.first?.updatedAt)||0)-(Number(a.first?.updatedAt)||0)).slice(0,2))
      box.append(row(project.root,project.first,'查看任务'))
    if(!projects.length)box.append(el('p','在「设备与授权」选择项目后，即可查看和继续会话。','taskEmpty'))
  }
  if(extra)box.append(button('另有 '+extra+' 项仅显示数量，查看全局执行中','taskMore',()=>show('activity')))
  if(monitorError&&live.length)box.append(el('p','部分状态暂不可用，当前数量可能不完整。','taskEmpty'))
  if(!extra&&total>2)box.append(button('查看全部 '+total+' 项执行中','taskMore',()=>show('activity')))
}
function renderHome(){
  if(!me||activePage!=='home')return
  const all=summaries()
  const key=JSON.stringify([me.id,mode,me.portal?.delivery,homeHasData,observedProjects,monitorError,all.map(p=>[p.root,p.name,p.count,p.active,p.first?.id,p.first?.status,p.first?.updatedAt]),
    threads.filter(t=>me.roots.includes(t.cwd)&&isRunning(t)).map(t=>[t.id,t.title,t.inferred,t.updatedAt,t.canSteer,t.turnId,t.canSend,t.canResume,t.queueCount])])
  if(dashboardKey===key)return
  if(!dashboardKey)drawSites()
  dashboardKey=key
  renderAgentTasks(all)
  const running=runningCount()
  $('welcomeLine').textContent=running?(monitorError?'至少 ':'')+running+' 项任务执行中':monitorError?'任务状态暂不可用':'我在，想聊什么？'
}
function loadHome(quiet=false){
  if(!me)return
  if(homeRequest)return homeRequest
  const epoch=++listEpoch
  const loading=api('threads',quiet?{since:snapshotVersion}:{}).then(data=>{
    if(!me||epoch!==listEpoch||activePage!=='home')return
    if(!updateThreads(data))return
    renderHome()
  }).finally(()=>{if(homeRequest===loading)homeRequest=null})
  homeRequest=loading
  return loading
}
async function openProject(root,threadId,focus=false){
  if(pending){toast('请稍候，指令正在提交。');return}
  if(!homeHasData)await loadHome()
  if(!me||activePage!=='home'||pending||!homeHasData)return
  const p=summaries().find(item=>item.root===root)
  if(!p)return
  const exact=threadId?threads.find(t=>t.id===threadId&&t.cwd===root):null
  if(threadId&&!exact){toast('这条会话暂不可用，请刷新后重试。');return}
  const next=exact?.id||p.first?.id||''
  if((cwd!==root||selected!==next)&&$('command').value.trim()&&!confirm('放弃当前未发送的草稿？'))return
  if(cwd!==root||selected!==next)$('command').value=''
  cwd=root;$('project').value=root;$('search').value='';filter='all'
  document.querySelectorAll('[data-filter]').forEach(b=>b.classList.toggle('on',b.dataset.filter==='all'))
  $('new').disabled=mode==='readonly-history'
  if(!dirty()&&$('fileProject').value!==root){
    clearFile();directory='';$('fileProject').value=root;$('entries').replaceChildren()
  }
  show('work',false)
  await choose(next,true)
  if(focus&&selected===next&&cwd===root&&!$('compose').hidden)$('command').focus()
}
function popup(title){
  $('customTitle').textContent=title
  const body=$('customBody')
  body.replaceChildren()
  if(!$('custom').open)$('custom').showModal()
  return body
}
$('closeCustom').onclick=()=>$('custom').close()
$('custom').onclose=()=>$('customBody').replaceChildren()
function manageSites(query=''){
  const body=popup('常用网站'),sites=homePrefs().sites
  const search=el('input','','feedSearch'),list=el('div','','feedSites'),tools=el('div','','feedTools')
  search.type='search';search.placeholder='搜索网站名称或地址';search.setAttribute('aria-label','搜索常用网站');search.value=typeof query==='string'?query:''
  tools.append(button('添加网站','main',()=>editSite()))
  body.append(tools,search,list)
  function draw(){
    const q=search.value.trim().toLowerCase()
    list.replaceChildren()
    sites.forEach(({name,url},i)=>{
      if(!(name+' '+url).toLowerCase().includes(q))return
      const row=el('div','','siteRow feedSite'),info=external(url,'feedSiteOpen','打开 '+name)
      info.append(el('strong',name),el('small',url.replace('https://','')))
      row.append(info)
      if(i>0)row.append(button('置顶','',()=>{sites.unshift(...sites.splice(i,1));savePrefs();manageSites(search.value)}))
      row.append(button('编辑','',()=>editSite(i)))
      list.append(row)
    })
    if(!list.childElementCount)list.append(el('p','没有匹配的网站。','saveHint'))
  }
  search.oninput=draw;draw()
  body.append(el('p','快捷方式仅保存在当前设备。','saveHint'))
}
function allProjects(){
  const body=popup('全部项目'),search=el('input','','feedSearch'),list=el('div','','feedProjects'),tools=el('div','','feedTools')
  let activeOnly=false
  search.type='search';search.placeholder='搜索项目或最近会话';search.setAttribute('aria-label','搜索授权项目')
  const active=button('只看执行中','',()=>{activeOnly=!activeOnly;active.setAttribute('aria-pressed',String(activeOnly));draw()})
  active.id='feedActiveOnly';active.setAttribute('aria-pressed','false');tools.append(active)
  tools.append(button('全局执行中','',()=>{$('custom').close();show('activity')}))
  if(me.admin||me.portal?.manager)tools.append(button('管理项目授权','',()=>{$('custom').close();show('settings');$('rootsPanel')?.scrollIntoView({block:'start'})}))
  body.append(tools,search,list)
  function draw(){
    const q=search.value.trim().toLowerCase()
    list.replaceChildren()
    for(const p of summaries().filter(p=>(!activeOnly||p.active)&&(p.name+' '+p.root+' '+(p.first?.title||'')).toLowerCase().includes(q))){
      const row=el('div','','feedProject'),open=button('','feedProjectOpen',()=>{$('custom').close();return openProject(p.root)})
      open.append(el('strong',p.name),el('small',(p.active?p.active+' 项执行中':p.count?p.count+' 条会话':'新建任务')+(p.pin>=0?' · 置顶':'')),
        el('small',p.first?.title||p.root))
      row.append(open,button('管理','',()=>projectOptions(p.root)));list.append(row)
    }
    if(!list.childElementCount)list.append(el('p',q?'没有匹配的项目。':'暂无授权项目，请先在「设备与授权」中选择。','saveHint'))
  }
  search.oninput=draw;draw()
}
$('allProjects')?.addEventListener('click',()=>handle(allProjects))
$('allSites')?.addEventListener('click',()=>handle(()=>manageSites()))
function editSite(index,root){
  const sites=homePrefs().sites,current=sites[index]
  const body=popup(root?'绑定项目网站':current?'编辑网站':'添加网站')
  const form=el('form','','siteForm'),name=el('input'),url=el('input'),error=el('p','','error')
  error.setAttribute('role','alert')
  function field(label,input,id){
    const title=el('label',label)
    title.htmlFor=id;input.id=id;input.autocomplete='off';input.spellcheck=false;input.required=true
    form.append(title,input)
  }
  if(root)form.append(el('p',nameOf(root)))
  else{
    field('网站名称',name,'siteName');name.maxLength=28;name.value=current?.name||'';name.placeholder='例如：个人主页'
  }
  field('网站地址',url,'siteURL')
  url.inputMode='url';url.autocapitalize='none';url.maxLength=2048;url.placeholder='https://example.com'
  url.value=root?preferences.links[root]||'':current?.url||''
  form.append(error,el('button','保存','main wide'))
  form.onsubmit=e=>{
    e.preventDefault()
    const href=siteAddress(url.value)
    if(!root&&!name.value.trim()){error.textContent='请填写网站名称。';return}
    if(!href){error.textContent='请填写有效的 HTTPS 网站地址，请勿包含账号和密码。';return}
    if(root){
      if(!me.roots.includes(root)){error.textContent='此项目已取消授权。';return}
      preferences.links[root]=href
    }else sites[index??sites.length]={name:name.value.trim(),url:href}
    savePrefs();$('custom').close()
  }
  body.append(form)
  if(current||root&&preferences.links[root])body.append(button(root?'取消绑定':'移除快捷方式','danger wide',()=>{
    if(root)delete preferences.links[root]
    else sites.splice(index,1)
    savePrefs();$('custom').close()
  }))
}
function projectOptions(root){
  const body=popup(nameOf(root)),prefs=homePrefs(),pinned=prefs.pinned.includes(root)
  if(prefs.links[root]){
    const link=external(prefs.links[root],'feedProjectOpen','访问 '+nameOf(root)+' 网站')
    link.textContent='打开项目网站';body.append(link)
  }
  body.append(button(pinned?'取消置顶':'置顶项目','wide',()=>{
    prefs.pinned=pinned?prefs.pinned.filter(x=>x!==root):[root,...prefs.pinned]
    savePrefs();$('custom').close()
  }),button(prefs.links[root]?'编辑项目网站':'绑定项目网站','wide',()=>editSite(null,root)),
  button('查看项目文件','wide',async()=>{
    if(!me.roots.includes(root))return
    $('custom').close()
    await openProjectFiles(root)
  }),el('p','打开项目会进入执行中的会话，空闲时打开最近一条。绑定网站后，可在这里直接访问。','saveHint'))
}
function drawQR(matrix){
  const qr=el('canvas');qr.id='qr';qr.width=qr.height=(matrix.length+8)*6
  const g=qr.getContext('2d')
  g.fillStyle='white';g.fillRect(0,0,qr.width,qr.height);g.fillStyle='#101020'
  matrix.forEach((row,y)=>row.forEach((black,x)=>{if(black)g.fillRect(24+x*6,24+y*6,6,6)}))
  return qr
}
let expireCode
function updateStation(){
  const relay=me.portal?.relay
  const entryStatus=[relayLabel(relay),me.origin?'专网已开启':''].filter(Boolean).join(' · ')
  $('hostSummary').textContent=(me.admin?entryStatus||'仅限本机':me.portal?.publicRelay?'中继已连接':'专网已连接')+'  /  '+me.roots.length+' 个授权项目'
  $('station').classList.toggle('linked',!!me.origin||!me.admin||relay?.health==='ok')
}
function renderSettings(){
  const body=$('settingsBody')
  $('openControl').hidden=!hostWindow||!me.portal
  $('openControl').onclick=()=>handle(async()=>{
    await api('desktop-settings')
    $('permissionsPanel').scrollIntoView({block:'center'})
  })
  updateStation()
  body.replaceChildren()
  clearTimeout(expireCode)
  function panel(title,copy){
    const box=el('section','','panel')
    const heading=el('h2',title)
    box.append(heading,el('p',copy));body.append(box)
    return box
  }
  const manager=me.portal?.manager
  if(!me.admin){
    const self=panel('当前入口',entryName+' · '+clientName+' · 0.9.14')
    self.id='currentEntry'
    const timings=el('p')
    timings.id='connectionTimings'
    self.append(el('p',me.name+' · '+me.id.slice(-6)+(manager?' · 管理设备':' · 已配对')),timings,
      button('重新载入页面','',()=>{
        if(confirm('重新载入会保留配对。未发送的草稿可能丢失，确定继续？'))location.reload()
      }))
    showTimings()
  }
  if(!me.admin&&me.portal?.publicRelay&&me.portal.webPush&&['iPhone','iPad'].includes(platform))
    taskPush({panel,el,button,api,account:()=>me})
  if(me.admin||manager){
    if(me.admin&&me.portal?.relay)accessUI.relay(panel,me.portal.relay)
    if(manager)panel('管理设备','本机可审批新设备、撤销普通设备和管理工作台项目。Mac 系统授权和中继开关需在主机操作。')
    const roots=panel('项目授权','选择允许贾维斯读取会话、下达指令和读写文件的目录。所有配对设备共享这份列表。')
    roots.id='rootsPanel'
    const rootList=el('div','','rootList')
    roots.append(rootList)
    if(!me.projects.length)rootList.append(el('p','还没有可授权的项目，请先在 Mac 的 Codex 中打开项目。'))
    for(const project of me.projects){
      const label=el('label'),input=el('input'),desc=el('div')
      input.type='checkbox';input.value=project.cwd;input.checked=me.roots.includes(project.cwd)
      const parts=project.cwd.split('/')
      const path=project.cwd.length>40&&parts.length>3?'…/'+parts.slice(-2).join('/'):project.cwd
      desc.append(el('b',project.name),el('small',path))
      label.title=project.cwd
      label.append(input,desc);rootList.append(label)
    }
    roots.append(button('保存项目授权','main',async()=>{
      const selectedRoots=Array.from(roots.querySelectorAll('input:checked')).map(input=>input.value)
      if(selectedRoots.length===me.roots.length&&selectedRoots.every(r=>me.roots.includes(r))){show('work');return}
      if(!discard()||pending)return
      if(me.roots.some(r=>!selectedRoots.includes(r))&&!confirm('撤销授权将重连 Codex，可能中断贾维斯正在执行的任务。继续吗？'))return
      await api(manager?'manage-projects':'projects',{roots:selectedRoots});await syncMe();directory=''
      toast('已更新授权项目');show('work')
    }))
    if(me.portal?.version>=4&&(hostWindow||manager)){
      const share=button(me.portal.monitor?'关闭其他项目状态同步':'同步其他项目状态','monitorSwitch',async()=>{
        if(!me.portal.monitor&&!confirm('向所有已配对设备显示其他项目的名称、执行数量和更新时间？未归入项目的会话只显示数量和时间，不开放文件和会话内容。'))return
        await api(manager?'manage-monitor':'monitor',{enabled:!me.portal.monitor})
        await syncMe();renderSettings();toast(me.portal.monitor?'其他项目已开启仅状态同步':'已关闭其他项目状态同步')
      })
      roots.append(share,el('p','默认仅显示其他工作区的执行总数。开启后还会按项目名汇总，不会开放其他项目文件和会话。'))
    }
    if(me.admin&&!me.portal?.relayOnly){
    const net=panel('Tailscale 专网',me.origin?'在同一专网中打开下方完整地址。首次访问需由 Mac 或管理设备批准。':'仅供同一 Tailscale 网络的设备使用。关闭此选项不会断开自建中继。')
    net.id='networkPanel'
    if(me.origin){
      net.append(el('p',me.origin,'mint'),button('复制地址','',async()=>{await navigator.clipboard.writeText(me.origin);toast('已复制地址')}))
    }else{
      const link=el('a','获取 Tailscale ↗')
      link.href='https://tailscale.com/download';link.target='_blank';link.rel='noopener'
      net.append(link)
    }
    const netButton=button(me.origin?'关闭专网访问':'开启专网访问',me.origin?'danger':'main',async()=>{
      netButton.disabled=true;netButton.textContent='正在连接，请留意授权提示…'
      try{await api('network',{enable:!me.origin})}
      finally{await syncMe();renderSettings()}
    })
    net.append(netButton)
    if(me.origin&&me.portal?.version>=3)net.append(button('复制远控网址','',async()=>{
      await navigator.clipboard.writeText(me.origin+'/#remote');toast('已复制远控网址')
    }))
    if(me.origin&&me.portal?.tailnet&&android.allowed()){
      net.append(button('复制安卓网址','',async()=>{
        await navigator.clipboard.writeText(me.origin+'/#android');toast('已复制安卓网址')
      }),button('手机扫码','',async()=>{
        const {matrix,url}=await api('android-qr')
        if(!me?.origin||url!==me.origin+'/#android'||!android.allowed()||activePage!=='settings')return
        const guide=popup('扫码连接安卓手机'),qr=drawQR(matrix)
        qr.setAttribute('aria-label',url)
        guide.append(qr,el('p',url,'mint androidURL'),el('p','iPhone 请先连接同一专网，首次配对需在 Mac 设为管理设备。'))
      }))
    }
    }
    if(me.admin&&!me.portal?.relayOnly&&!me.portal?.tailnet){
    const add=panel('配对新设备',me.pinSet?'已设置四位配对码。每次开放一台设备，配对成功或输错五次后关闭。':'在 Mac 上设置固定的四位配对码，以后添加设备时使用。')
    add.id='pairPanel'
    const form=el('form','','pinForm')
    form.hidden=me.pinSet
    function field(id,placeholder){
      const input=el('input')
      Object.assign(input,{id,placeholder,type:'password',inputMode:'numeric',pattern:'[0-9]{4}',required:true,maxLength:4,autocomplete:'off'})
      input.setAttribute('aria-label',placeholder)
      form.append(input);return input
    }
    const pin=field('pin','输入四位数字'),repeat=field('repeat','再次输入')
    form.append(el('button','保存配对码','main'))
    form.onsubmit=e=>{
      e.preventDefault()
      if(pin.value!==repeat.value){toast('两次输入不一致');return}
      handle(async()=>{
        await api('pin',{pin:pin.value})
        form.reset();await syncMe();renderSettings();toast('四位配对码已保存')
      })
    }
    add.append(form)
    const invite=el('div')
    const cancel=()=>button('关闭配对','',async()=>{await api('cancel-pair');await syncMe();renderSettings()})
    const make=button('开启配对','main',async()=>{
      const {expires,matrix}=await api('pair')
      const qr=drawQR(matrix)
      invite.replaceChildren(qr,el('p','扫码打开地址，输入已设置的四位配对码。配对将在 '+new Date(expires).toLocaleTimeString('zh-CN')+' 关闭。'),cancel())
      make.disabled=true
      clearTimeout(expireCode)
      expireCode=setTimeout(()=>{make.disabled=false;invite.replaceChildren(el('small','配对已关闭'))},300000)
    })
    make.disabled=!me.origin||!me.pinSet;add.append(make)
    if(me.pinSet)add.append(button('更改配对码','',()=>{form.hidden=!form.hidden;if(!form.hidden)pin.focus()}))
    if(!me.origin)add.append(el('p','开启专网访问后即可配对。'))
    if(me.pairUntil>Date.now())invite.append(cancel())
    add.append(invite)
    }
    const devices=panel('已配对设备',me.devices.length?'撤销后会立即断开该设备的远控连接，并拒绝后续请求。':'暂无已配对设备。打开安装说明，按设备类型添加。')
    for(const d of me.devices){
      const r=el('div','','deviceRow'),desc=el('div')
      desc.append(el('b',d.admin?'Mac mini · 本机浏览器':d.name+(d.manager?' · 管理设备':'')),el('small',new Date(d.at).toLocaleString()+' · '+d.id.slice(-6)+(d.origin==='https://relay.example.com'?' · 中继':d.admin?'':d.origin?.endsWith('.ts.net:8443')?' · 专网':' · 旧入口')+(d.online?' · 在线':'')))
      r.append(desc)
      if(hostWindow&&d.webAlertsEnabled)desc.append(el('small','主屏幕版 · 已登记通知','mint'))
      if(me.portal?.version>=3)accessUI.role(r,d)
      if(hostWindow&&d.manager&&!d.admin&&d.origin==='https://relay.example.com'&&d.scope!=='watch'){
        const enabled=d.relayAndroid===true
        r.append(button(enabled?'停用中继安卓':'允许中继安卓',enabled?'danger':'',async()=>{
          const target=d.name+'（编号末尾 '+d.id.slice(-6)+'）'
          if(!confirm(enabled?'停止「'+target+'」通过中继操作安卓手机？':
            '允许「'+target+'」通过中继查看并操作整台安卓手机、使用单元门和灯光快捷键？中继服务器可接触画面和操作。'))return
          await api('answer',{mode:'relayAndroidAccess',id:d.id,enabled:!enabled})
          await syncMe()
          renderSettings()
          toast(enabled?'已停用此设备的中继安卓权限':'已允许此设备通过中继操作安卓')
        }))
      }
      if(d.id!==me.id&&(!manager||!d.manager))r.append(button('撤销','danger',async()=>{
        if(!confirm('撤销「'+d.name+'」的访问权限？'))return
        await api(manager?'manage-devices':'revoke',{id:d.id});await syncMe();renderSettings()
      }))
      else if(d.id===me.id)r.append(el('small','当前设备','mint'))
      devices.append(r)
    }
  }
  if(!me.admin){
    if(me.portal?.publicRelay)panel('自建中继','当前通过自建中继访问，无需 Tailscale。中继主机可接触转发内容。')
    else if(['iPhone','iPad'].includes(platform))panel('自动连接','在 Tailscale 中点头像 → VPN On Demand，将 Wi-Fi 和蜂窝网络设为 Do Nothing，启用 MagicDNS 域名匹配。访问专网地址时会尝试自动连接。')
    if(me.portal?.version>=3&&!me.portal.canApprove)panel('本机审批权','在 Mac mini 的「已配对设备」中，找到本设备并点「设为审批设备」。授权后即可批准新电脑。')
    panel('已授权项目',me.roots.map(nameOf).join('、')||'请在 Mac 上选择项目')
    panel('解除配对','再次使用时需重新授权。').append(button('解除此设备配对','danger',async()=>{
      if(!confirm('解除本机配对？'))return
      await api('logout');clearWorkSession(true);await store('clear');location.reload()
    }))
  }
  const permissions=panel('远程桌面权限',me.admin?'本机开关和系统权限分别检查。录屏生效后可查看，辅助功能生效后可控制。':'连接后先查看，点击「开启控制」再操作 Mac。')
  const check=el('div');check.id='settingsCheck';permissions.id='permissionsPanel'
  permissions.append(check);consoleUI.devices(check,me.desktop)
  if(me.admin&&me.portal){
    const ha=panel('家庭设备','手机和平板可以在首页使用米家场景。支持局域网控制的 Yeelight 灯可直接连接 Mac，查看状态或确认开关。')
    if(hostWindow&&me.portal.lan)consoleUI.lanSetup(ha,async()=>{await syncMe();renderSettings()})
    const details=el('details')
    details.append(el('summary',me.portal.house.configured?'已连接 · 修改授权':'更多设备 · 可选 Home Assistant'))
    ha.append(details)
    consoleUI.homeSetup(details,async()=>{await syncMe();renderSettings()})
  }
  panel('语音输入',!me.portal?'请在 Mac 退出并重新打开新版贾维斯，启用语音识别。':
    (me.portal.speech?'网页版按住录音，音频经当前连接传给 Mac 本地识别。':'当前 Mac 未就绪，尝试系统语音识别。')+'松开后由 Mac 纠正常见错词，普通长句可交给 Codex 精简。可切换原文，核对后再发送。若系统反复询问，请检查网站的麦克风权限。')
}
let checking=false
async function poll(){
  if(!me||checking||document.hidden)return
  checking=true
  clearTimeout(heartbeatTimer)
  try{
    const previous=me
    try{await syncMe()}catch(e){
      // A later successful refresh or a sign-out supersedes this check.
      if(previous!==me)return
      if(e.status===429)connectionState('limited')
      else connectionState(heartbeat==='checking'||heartbeat==='lost'?'lost':'checking')
      return
    }
    if(activePage==='settings'&&
      (previous.portal?.manager!==me.portal?.manager||previous.portal?.canApprove!==me.portal?.canApprove||
       previous.origin!==me.origin||previous.devices.length!==me.devices.length||
       (previous.pairUntil&&!me.pairUntil)))renderSettings()
    if(me.portal?.relay&&activePage==='settings'){updateStation();accessUI.relayStatus(me.portal.relay)}
    // A slow task refresh must not block the next independent heartbeat.
    if(me.portal?.version>=4){
      if(Date.now()-lastSync>=1500)void watchTasks()
    }
    else if((activePage==='work'||activePage==='activity')&&!pending)await loadThreads()
    else if(activePage==='home')await loadHome()
  }catch(e){if(e.status)toast(e.message)}
  finally{checking=false}
}
async function watchTasks(){
  if(!me||heartbeat!=='ok'||watching||document.hidden||pending||!['home','work','activity'].includes(activePage)||!(me.portal?.version>=4))return
  watching=true
  try{
    if(activePage==='home')await loadHome(true)
    else await loadThreads(true)
  }catch(error){
    if(error.status===409)await syncMe().catch(()=>{})
  }finally{watching=false}
}
setInterval(watchTasks,2000)
setInterval(poll,7000)
function reconnect(){
  if(document.hidden)return
  if(retrying||!local&&!me&&!accessUI.busy()&&!$('pair').hidden)boot()
  else poll()
}
document.addEventListener('visibilitychange',reconnect)
window.addEventListener('online',reconnect)
window.addEventListener('pageshow',e=>{if(e.persisted)reconnect()})
try{
  if(!hostWindow&&'serviceWorker' in navigator)navigator.serviceWorker.register(basePath+'sw.js',{scope:basePath,updateViaCache:'none'}).catch(()=>{})
}catch{} // A browser policy can block service workers without blocking login.
if(window.webkit?.messageHandlers?.jarvisSave||navigator.standalone||matchMedia('(display-mode: standalone)').matches||$('deviceName').value==='Mac')$('installTip').hidden=true
const accessUI=approvals({$,el,button,api,request,toast,store,boot,popup,hostWindow,drawQR,modern:()=>me?.portal?.version>=5,refresh:async()=>{await syncMe();renderSettings()}})
if(accessUI.approvalOnly){
  $('gateTip').textContent=entryName+' · '+clientName+'。'+(appleMobile?'浏览器和桌面 App 分别保存授权。':'')+'请在常用入口完成一次授权，以后会自动验证。'
  if(accessUI.cloud){
    $('gateTip').textContent='首次使用，请在已授权的 iPhone 或 Mac 上批准这台设备。以后从同一入口打开即可自动连接。'
    $('installTip').hidden=!appleMobile||standalone
    $('installTip').textContent='浏览器和主屏幕 App 分别保存授权，请从常用入口申请。'
  }
  $('checkPairing').hidden=false
  $('checkPairing').onclick=async()=>{
    if(booting||accessUI.busy())return
    await boot()
    if(!me&&!retrying&&!accessUI.busy())toast('本入口没有可用的授权。请回到原来授权的浏览器或图标。')
  }
}
const android=androidPhone({$,el,button,api,toast,account:()=>me})
const workspace=workspaceUI({$,el,button,api,popup,toast,account:()=>me,
  sync:async()=>{
    await syncMe()
    if(activePage==='home')await loadHome()
    else if(['activity','work'].includes(activePage))await loadThreads()
  },
  open:async root=>{
    if(activePage!=='home')show('home',false)
    await openProject(root)
  }
})
const consoleUI=controls({$,el,button,api,toast,popup,android,workspace,account:()=>me,prefs:homePrefs,savePrefs,
  projectList:()=>!homeHasData||monitorError&&!runningCount()?null:[
    ...summaries(),
    ...observedProjects.map(p=>({name:p.name+'（仅数量）',active:p.active,observed:true}))
  ],show,hostWindow,platform})
window.dispatchEvent(new Event('jarvis-started'))
boot()
