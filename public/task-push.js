// Prepare the worker and key before enabling the button. On iOS subscribe()
// must run in the tap handler, with no intervening fetch or permission prompt.
async function activeWorker(){
  const ready=navigator.serviceWorker.ready
  let timer
  try{
    const reg=await Promise.race([ready,new Promise((_,reject)=>{timer=setTimeout(()=>reject(Error()),6000)})])
    if(reg.scope!==new URL('/jarvis/',location.origin).href||!reg.pushManager||!reg.active)throw Error()
    const {port1,port2}=new MessageChannel()
    clearTimeout(timer)
    try{
      await new Promise((resolve,reject)=>{
        timer=setTimeout(()=>reject(Error()),2500)
        port1.onmessage=({data})=>data?.version===1?resolve():reject(Error())
        reg.active.postMessage({type:'jarvis-push-version'},[port2])
      })
    }finally{port1.close()}
    return reg.pushManager
  }catch{throw Error('通知服务还没就绪，请关闭贾维斯并从主屏幕重新打开。')}
  finally{clearTimeout(timer)}
}

function decodeKey(key){
  const raw=atob(key.replace(/-/g,'+').replace(/_/g,'/'))
  if(raw.length!==65||raw.charCodeAt(0)!==4)throw Error('请检查 Mac 上的推送配置。')
  return Uint8Array.from(raw,c=>c.charCodeAt(0))
}

async function subscriptionTag(endpoint){
  const bytes=await crypto.subtle.digest('SHA-256',new TextEncoder().encode(endpoint))
  return Array.from(new Uint8Array(bytes),x=>x.toString(16).padStart(2,'0')).join('')
}

export function taskPush({panel,el,button,api,account}){
  const owner=account().id
  const box=panel('任务提醒','这台手机发起的首页任务、已授权项目的主任务完成或失败时，通知只显示结果。')
  box.id='webPushPanel'
  const status=el('p'),actions=el('div','','pushActions')
  status.setAttribute('role','status')
  box.append(status,actions)
  const current=()=>box.isConnected&&account()?.id===owner
  const note=(text,cls='')=>{status.textContent=text;status.className=cls}
  if(!navigator.standalone&&!matchMedia('(display-mode: standalone)').matches){
    note('在 Safari 点「分享 → 添加到主屏幕」，然后从贾维斯图标打开。若已添加，直接从图标进入即可。')
    return
  }
  if(!window.Notification||!navigator.serviceWorker||!window.isSecureContext){
    note('请用 iOS 16.4 或更高版本，将贾维斯从 Safari 添加到主屏幕后重试。')
    return
  }

  let manager,key,local,registered=false,matched=false,busy=false
  const call=(op,extra={})=>{
    if(!current())throw Error('页面已更新，请重新进入设备页。')
    return api('answer',{mode:'webPush',op,...extra})
  }
  const add=(name,cls,fn)=>actions.append(button(name,cls,()=>run(fn)))
  const denied='通知权限已关闭。请在 iPhone「设置 → 通知 → 贾维斯」中允许通知，再回到这里检查。'
  function show(){
    actions.replaceChildren()
    if(Notification.permission==='denied'){
      note(denied,'error')
      add('重新检查','',check)
    }else if(!manager){
      add('重新检查','',check)
    }else if(registered&&matched){
      note('已开启 · 戴好并解锁 Apple Watch，点「测试提醒」后马上锁定 iPhone。','mint')
      add('测试提醒','main',test)
    }else{
      note(registered?'这台手机的订阅已变更，请重新开启提醒。':'开启后，iPhone 锁屏时可在已配对的 Apple Watch 上接收提醒。')
      add('开启提醒','main',enable)
    }
    if(registered||local)add('关闭提醒','',disable)
  }
  async function run(fn){
    if(busy||!current())return
    busy=true
    for(const child of actions.children)child.disabled=true
    try{await fn()}
    catch(e){
      if(!current())return
      show()
      if(e.name==='NotAllowedError'||Notification.permission==='denied')note(denied,'error')
      else if(e.name==='InvalidStateError')note('订阅密钥已更换，请先关闭提醒，再重新开启。','error')
      else note(e.message||'操作未完成，请重试。','error')
    }finally{
      busy=false
      for(const child of actions.children)child.disabled=false
    }
  }
  async function check(){
    note('正在检查提醒设置…')
    const result=await call('status')
    registered=result.registered
    key=decodeKey(result.publicKey)
    manager=await activeWorker()
    local=await manager.getSubscription()
    matched=!!local&&await subscriptionTag(local.endpoint)===result.tag
    show()
  }
  async function enable(){
    const subscription=await manager.subscribe({userVisibleOnly:true,applicationServerKey:key})
    local=subscription
    note('正在向 Mac 登记这台手机…')
    const result=await call('subscribe',{subscription:subscription.toJSON()})
    if(!result.registered)throw Error('登记未完成，请重试。')
    registered=matched=true
    show()
  }
  async function test(){
    note('请现在锁定 iPhone，5 秒后发送测试提醒。')
    const result=await call('test')
    if(result.sent)note('推送服务已接收。请查看手表或手机通知中心。','mint')
    else{
      if(!result.registered){
        registered=matched=false
        await local?.unsubscribe()
        local=null
      }
      await check()
      note('订阅已失效，请重新开启提醒。','error')
    }
  }
  async function disable(){
    note('正在关闭提醒…')
    const result=await call('unsubscribe')
    if(result.registered)throw Error('未能关闭，请重试。')
    registered=matched=false
    if(local){
      await local.unsubscribe()
      local=null
    }
    show()
    note('已关闭本机的任务提醒。')
  }
  void run(check)
}
