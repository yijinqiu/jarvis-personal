const relayReasons={
  bind:'云端未能绑定转发端口',timeout:'连接云服务器超时',network:'到云服务器的连接中断',
  dns:'无法解析服务器域名',resources:'Mac 暂时无法启动连接进程',disconnected:'隧道已断开',
  gateway:'云端网关未能连通 Mac',unreachable:'本机暂时无法访问公网网址',unverified:'公网响应未通过本机核验',
  limited:'公网检查暂时限流'
}
const clock=at=>new Date(at).toLocaleTimeString('zh-CN',{hour12:false})
export function relayLabel(config){
  if(!config?.enabled)return ''
  if(!config.configured)return '仅本机入口已开'
  if(config.phase==='forwarding')return config.health==='ok'?'公网中继已验证':
    config.health==='checking'||!config.health?'正在验证公网':'公网暂未验证'
  return ({connecting:'中继连接中',retrying:'中继重连中',stopping:'中继关闭中',idle:'中继待连接'})[config.phase]||'中继未连接'
}
export function relayDetails(config){
  if(!config.enabled)return '本机入口已关闭'
  if(!config.configured)return '本机入口已开启，尚未配置云端隧道'
  const lines=[]
  if(config.phase==='forwarding'){
    lines.push('隧道已连接',config.health==='ok'?'公网已验证 '+clock(config.lastVerifiedAt):
      relayReasons[config.health]||'正在验证公网入口')
  }else if(config.phase==='retrying'){
    lines.push(relayReasons[config.issue]||'隧道已断开',config.nextRetryAt?'下次重试 '+clock(config.nextRetryAt):'正在重连')
  }else{
    const phases={'verification-failed':'服务器身份验证失败，已停止重试','authentication-failed':'专用密钥未被接受，已停止重试',connecting:'正在连接云服务器',failed:'连接失败，请检查服务器配置',stopping:'正在停止',idle:'等待连接'}
    lines.push(phases[config.phase]||'等待连接')
  }
  if(config.lostAt!=null&&config.recoveredAt!=null)
    lines.push('上次恢复耗时 '+Math.max(1,Math.round((config.recoveredAt-config.lostAt)/1000))+' 秒')
  else if(config.lostAt!=null)lines.push('异常始于 '+clock(config.lostAt))
  return lines.join(' · ')
}

// The code identifies a pending public key. Only an authenticated approver can grant access.
export function approvals({$,el,button,api,request,toast,store,boot,popup,refresh,hostWindow,modern,drawQR}){
  const mode=document.body.dataset.entry,cloud=mode==='relay',approvalOnly=cloud||mode==='tailnet'
  const ask=$('requestAccess'),status=$('requestStatus')
  const pretty=s=>s.slice(0,4)+' '+s.slice(4)
  const fingerprint=s=>s.slice(0,12).toUpperCase().match(/.{4}/g).join(' ')
  const enabled=mode==='private'||approvalOnly
  let active=null
  const busy=()=>!!active
  function waiting(active){
    ask.disabled=$('connect').disabled=$('deviceName').disabled=$('code').disabled=active
    $('credentials').hidden=active
    ask.hidden=active
    $('connect').hidden=approvalOnly||active
    status.hidden=!active
    if(!active)status.replaceChildren()
  }
  // Only this entry's original, non-exportable signing key may collect its
  // approval. Keep the server deadline across reloads and never cache a session.
  function valid(p){
    return p?.origin===location.origin&&p.mode===mode&&p.privateKey?.type==='private'&&
      !p.privateKey.extractable&&p.privateKey.algorithm?.name==='ECDSA'&&
      p.privateKey.algorithm.namedCurve==='P-256'&&typeof p.name==='string'&&
      typeof p.code==='string'&&/^\d{8}$/.test(p.code)&&typeof p.secret==='string'&&
      !!p.secret&&typeof p.hash==='string'&&/^[0-9a-f]{64}$/.test(p.hash)&&
      Number.isSafeInteger(p.expires)&&p.expires>Date.now()&&p.expires<=Date.now()+180000
  }
  // Use a single IndexedDB transaction so a concurrent tab cannot replace a
  // completed pairing or a request whose code is already on the screen.
  function readOrSave(candidate){
    return store('update',(host,current)=>{
      if(host)return {result:{signed:true}}
      if(valid(current))return {result:{pending:current}}
      const pending=valid(candidate)?candidate:null
      return {pending,result:{pending}}
    })
  }
  async function prepare(name){
    const state=await readOrSave()
    if(state.signed||state.pending||name===undefined)return state
    const keys=await crypto.subtle.generateKey({name:'ECDSA',namedCurve:'P-256'},false,['sign','verify'])
    const key=await crypto.subtle.exportKey('jwk',keys.publicKey)
    const der=await crypto.subtle.exportKey('spki',keys.publicKey)
    const hash=Array.from(new Uint8Array(await crypto.subtle.digest('SHA-256',der)),x=>x.toString(16).padStart(2,'0')).join('')
    const limit=Date.now()+180000
    const {code,secret,expires}=await request('request-access',{name,key})
    const pending={origin:location.origin,mode,privateKey:keys.privateKey,name,hash,code,secret,expires:Math.min(limit,expires)}
    if(!valid(pending))throw Error('申请信息无效或已过期，请检查系统时间再试。')
    return readOrSave(pending)
  }
  function finish(item,{signed,message}={}){
    if(active!==item)return
    active=null
    clearTimeout(item.expiry)
    waiting(false)
    if(message)toast(message)
    // resume() may have been called from boot() itself.
    if(signed)setTimeout(()=>{if(!busy()&&!$('pair').hidden)void boot()},0)
  }
  const expired='申请已过期，请重新申请。'
  async function settle(item,message,id){
    if(active!==item||item.finishing)return
    item.finishing=true
    item.cancel.disabled=true
    try{
      const result=await store('update',(host,current)=>{
        if(host)return {result:{signed:true}}
        if(!current||current.secret!==item.pending.secret)return {result:{message:'申请已取消或已在其他页面更新。'}}
        if(!id||!valid(current))return {pending:null,result:{message:id?expired:message}}
        return {host:{id,privateKey:current.privateKey},pending:null,result:{signed:true}}
      })
      finish(item,result)
    }catch(e){finish(item,{message:e.message})}
  }
  async function poll(item){
    const {secret,expires}=item.pending
    const current=()=>active===item&&!item.finishing
    let delay=2200
    while(current()){
      const left=Math.ceil((expires-Date.now())/1000)
      if(left<=0)return settle(item,expired)
      item.message.textContent=(delay===2200?'等待授权':'正在重连')+' · '+left+' 秒'
      await new Promise(resolve=>setTimeout(resolve,delay))
      if(!current())return
      if(Date.now()>=expires)return settle(item,expired)
      const state=await readOrSave()
      if(!current())return
      if(state.signed)return finish(item,state)
      if(state.pending?.secret!==secret)return finish(item,{message:'申请已取消或已在其他页面更新。'})
      let result
      try{result=await request('wait-access',{secret});delay=2200}
      catch(error){
        if(error.status&&error.status!==429&&error.status<500)return settle(item,error.message)
        delay=error.status===429?7600:3000
        continue
      }
      if(result.status==='denied')return settle(item,'授权已被拒绝。')
      if(result.status==='approved'&&result.id)return settle(item,'',result.id)
    }
  }
  async function begin(name){
    if(!enabled||busy())return
    const item=active={}
    waiting(true)
    status.textContent='正在检查本机授权…'
    try{
      const state=name!==undefined&&navigator.locks?
        await navigator.locks.request('jarvis-approval',()=>prepare(name)):await prepare(name)
      if(!state.pending)return finish(item,state)
      const p=item.pending=state.pending
      item.message=el('p','等待授权…')
      item.cancel=button('取消申请','',()=>settle(item))
      item.cancel.type='button'
      status.replaceChildren(el('strong',pretty(p.code),'pairCode'),el('p',p.name+' · 指纹 '+fingerprint(p.hash)),
        el('p','在 iPhone 或 Mac 上打开贾维斯，点「设备与授权 → 授权新设备」，输入上方数字并核对指纹。'),item.message,item.cancel)
      item.expiry=setTimeout(()=>settle(item,expired),Math.max(0,p.expires-Date.now()))
      void poll(item).catch(e=>finish(item,{message:e.message}))
    }catch(e){finish(item,{message:e.message})}
  }
  const resume=()=>begin()
  if(enabled){
    ask.hidden=false
    if(approvalOnly){
      $('pinInput').hidden=$('connect').hidden=true
      $('code').required=false;ask.classList.add('main')
    }
    ask.onclick=async()=>{
      const name=$('deviceName').value.trim()
      if(!name){$('deviceName').focus();toast('请填写设备名称');return}
      await begin(name)
    }
  }
  function review(){
    const box=popup('授权新设备'),form=el('form','','siteForm')
    const input=el('input'),info=el('div','','reviewData')
    Object.assign(input,{id:'approvalCode',inputMode:'numeric',pattern:'[0-9]{8}',maxLength:8,required:true,autocomplete:'off',placeholder:'输入新设备上的 8 位码'})
    input.setAttribute('aria-label','8 位授权码')
    input.oninput=()=>{input.value=input.value.replace(/\D/g,'');info.replaceChildren()}
    const check=el('button','核对设备','main wide')
    form.append(input,check)
    box.append(el('p','只为手边的设备授权。请核对设备名、指纹和权限。'),form,info)
    form.onsubmit=async e=>{
      e.preventDefault()
      check.disabled=true;info.replaceChildren()
      try{
        const data=await api('review-access',{code:input.value})
        if(data.code!==input.value||!form.isConnected)return
        const give=el('input'),label=el('label')
        give.type='checkbox';give.id='managerGrant'
        label.append(give,document.createTextNode(' 同时设为管理设备，可审批新设备、撤销普通设备和管理项目授权'))
        const decide=async approve=>{
          approveButton.disabled=deny.disabled=true
          try{
            await api('decide-access',{code:data.code,fingerprint:data.fingerprint,approve,...(approve&&hostWindow&&give.checked?{manager:true}:{})})
            if(form.isConnected)$('custom').close()
            toast(approve?'已授权「'+data.name+'」，请保持新设备页面打开。':'已拒绝访问')
          }catch(err){approveButton.disabled=deny.disabled=false;throw err}
        }
        const approveButton=button('确认授权','main',()=>decide(true))
        const deny=button('拒绝','danger',()=>decide(false))
        info.append(el('h3',data.name),el('p',data.origin==='https://relay.example.com'?data.origin+'/jarvis/':data.origin),el('p','请核对指纹 '+fingerprint(data.fingerprint),'mint'))
        const watch=data.scope==='watch'
        info.append(el('p',watch?'手表权限 · 仅查看各设备首页临时任务与已授权项目的运行数量、最近结果和时间，管理本表的提醒。无法读取正文或远控。':'控制权限 · 可控制 Mac、操作已授权项目及文件、使用家庭设备。'))
        if(!watch&&hostWindow&&modern())info.append(label)
        info.append(deny,approveButton)
      }catch(error){info.append(el('p',error.message,'error'))}
      finally{check.disabled=false}
    }
    input.focus()
  }
  $('approveDevice').onclick=review
  function role(row,d){
    if(d.scope==='watch'){row.append(el('small','手表 · 任务状态与提醒'));return}
    if(!hostWindow||d.admin)return
    if(modern())row.append(button(d.manager?'取消管理权':'设为管理设备','',async()=>{
      if(!confirm((d.manager?'取消':'授予')+'「'+d.name+' · '+d.id.slice(-6)+'」管理项目、审批新设备和撤销普通设备的权限？'))return
      await api('manager',{id:d.id,enabled:!d.manager})
      await refresh()
    }))
    if(d.manager)return
    row.append(button(d.approver?'取消审批权':'设为审批设备','',async()=>{
      if(!confirm((d.approver?'取消':'授予')+'「'+d.name+'」批准其他设备访问这台 Mac 的权限？'))return
      await api('approver',{id:d.id,enabled:!d.approver})
      await refresh()
    }))
  }
  function relayStatus(config){
    const msg=$('tunnelState')
    if(!msg)return
    msg.textContent=relayDetails(config)
  }
  function relay(panel,config){
    if(!modern()){
      panel('升级提示','请在 Mac 上退出贾维斯并打开最新版，使用项目排查、原会话续接和提交回执。')
      return
    }
    const box=panel('自建中继','使用云服务器中转。主站与贾维斯共享浏览器安全域，服务器可读取转发内容。公网不接受四位配对码。')
    const state=el('p')
    state.id='tunnelState'
    const root=config.origin.replace(/\/?$/,'/')
    box.append(el('p',root,'mint'),state)
    relayStatus(config)
    if(hostWindow){
      const noun=config.configured?'中继连接':'本机中继入口'
      box.append(button((config.enabled?'关闭':'开启')+noun,config.enabled?'danger':'main',async()=>{
        if(!confirm(config.enabled?'关闭后会断开所有中继连接。':config.configured?'建立到云服务器的专用转发，贾维斯运行时会自动重连。':'只在 127.0.0.1:47834 开启本机入口，云端隧道需单独配置。'))return
        await api('relay',{enable:!config.enabled})
        await refresh()
      }))
      if(config.enabled){
        box.append(button('手机扫码打开','',async()=>{
          const {matrix}=await api('relay-qr')
          const guide=popup('用 iPhone 或 iPad 扫码')
          const qr=drawQR(matrix)
          qr.setAttribute('aria-label',root)
          guide.append(qr,el('p',root,'mint'),el('p','二维码只包含网址。用相机扫码，在 Safari 中点「分享 → 添加到主屏幕」，再从图标打开并申请授权。'),
            el('p','首次使用请在 Mac 上点「授权新设备」，核对 8 位码和指纹。为自己的 iPhone 勾选「同时设为管理设备」，以后就能用它批准新设备。'))
        }))
        box.append(button('复制远控网址','',async()=>{
          await navigator.clipboard.writeText(root+'#remote');toast('已复制远控网址')
        }))
      }
    }
  }
  return {role,relay,relayStatus,cloud,approvalOnly,busy,resume}
}
