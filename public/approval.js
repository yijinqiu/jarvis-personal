// The code identifies a pending public key. Only an authenticated approver can grant access.
export function approvals({$,el,button,api,request,toast,store,boot,popup,refresh,hostWindow,modern,drawQR}){
  const mode=document.body.dataset.entry,cloud=mode==='relay',approvalOnly=cloud||mode==='tailnet'
  const ask=$('requestAccess'),status=$('requestStatus')
  const pretty=s=>s.slice(0,4)+' '+s.slice(4)
  const fingerprint=s=>s.slice(0,12).toUpperCase().match(/.{4}/g).join(' ')
  let epoch=0
  function waiting(active){
    ask.disabled=$('connect').disabled=$('deviceName').disabled=$('code').disabled=active
    $('credentials').hidden=active
    ask.hidden=active
    $('connect').hidden=approvalOnly||active
    status.hidden=!active
    if(!active)status.replaceChildren()
  }
  if(mode==='private'||approvalOnly){
    ask.hidden=false
    if(approvalOnly){
      $('pinInput').hidden=$('connect').hidden=true
      $('code').required=false;ask.classList.add('main')
      $('gateTip').textContent='首次访问由受信任的 iPhone 或家里的 Mac 批准。以后从本浏览器打开会自动验证。'
    }
    ask.onclick=async()=>{
      const name=$('deviceName').value.trim()
      if(!name){$('deviceName').focus();toast('请填写设备名称');return}
      const mine=++epoch
      waiting(true)
      status.textContent='正在为本机生成密钥…'
      try{
        const keys=await crypto.subtle.generateKey({name:'ECDSA',namedCurve:'P-256'},false,['sign','verify'])
        const key=await crypto.subtle.exportKey('jwk',keys.publicKey)
        const der=await crypto.subtle.exportKey('spki',keys.publicKey)
        const hash=Array.from(new Uint8Array(await crypto.subtle.digest('SHA-256',der)),x=>x.toString(16).padStart(2,'0')).join('')
        const {code,secret}=await request('request-access',{name,key})
        if(epoch!==mine)return
        const message=el('p','等待授权…')
        const cancel=button('取消申请','',()=>{epoch++;waiting(false)})
        cancel.type='button'
        const start=Date.now()
        status.replaceChildren(el('strong',pretty(code),'pairCode'),el('p',name+' · 指纹 '+fingerprint(hash)),
          el('p','在 iPhone 或 Mac 上打开贾维斯，点「设备与授权 → 授权新设备」，输入上方数字并核对指纹。'),message,cancel)
        while(epoch===mine){
          const left=180-Math.floor((Date.now()-start)/1000)
          if(left<=0)throw Error('申请已过期，请重新申请。')
          message.textContent='等待授权 · '+left+' 秒'
          await new Promise(resolve=>setTimeout(resolve,2200))
          if(epoch!==mine)return
          let result
          try{result=await request('wait-access',{secret})}
          catch(error){
            if(error.status&&error.status!==429&&error.status<500)throw error
            message.textContent='正在重连…'
            if(error.status===429)await new Promise(resolve=>setTimeout(resolve,5400))
            continue
          }
          if(mine!==epoch)return
          if(result.status==='denied')throw Error('授权已被拒绝。')
          if(result.status==='approved'&&result.id){
            await store('set',{id:result.id,privateKey:keys.privateKey})
            waiting(false)
            await boot()
            return
          }
        }
      }catch(error){if(mine===epoch){waiting(false);toast(error.message)}}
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
    box.append(el('p','只为手边的设备授权。通过后，该设备可控制 Mac、操作已授权项目及文件、使用家庭设备。'),form,info)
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
        if(hostWindow&&modern())info.append(label)
        info.append(deny,approveButton)
      }catch(error){info.append(el('p',error.message,'error'))}
      finally{check.disabled=false}
    }
    input.focus()
  }
  $('approveDevice').onclick=review
  function role(row,d){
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
    const phases={'verification-failed':'服务器身份验证失败，已停止重试','authentication-failed':'专用密钥未被接受，已停止重试',connecting:'SSH 正在连接…',forwarding:'SSH 转发已建立，请从外网核对网址',retrying:'中继断开，正在重连',failed:'连接失败，请检查服务器配置',stopping:'正在停止',idle:'等待连接'}
    msg.textContent=!config.enabled?'本机入口已关闭':!config.configured?'本机入口已开启，尚未配置云端隧道':phases[config.phase]||'等待连接'
  }
  function relay(panel,config){
    if(!modern()){
      panel('升级提示','请在 Mac 上退出贾维斯并打开 0.3.0 版，使用新中继、管理设备和跨项目状态同步。')
      return
    }
    const box=panel('自建中继','使用你配置的服务器中转。主站与贾维斯共享浏览器安全域，服务器可读取转发内容。公网不接受四位配对码。')
    const state=el('p')
    state.id='tunnelState'
    const root=config.origin.replace(/\/?$/,'/')
    box.append(el('p',root,'mint'),state)
    relayStatus(config)
    if(hostWindow){
      const noun=config.configured?'中继连接':'本机中继入口'
      box.append(button((config.enabled?'关闭':'开启')+noun,config.enabled?'danger':'main',async()=>{
        if(!confirm(config.enabled?'关闭后会断开所有中继连接。':config.configured?'建立到自建中继的专用转发，贾维斯运行时会自动重连。':'只在 127.0.0.1:47834 开启本机入口，云端隧道需单独配置。'))return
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
  return {role,relay,relayStatus,cloud,approvalOnly}
}
