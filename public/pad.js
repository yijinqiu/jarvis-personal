// Delivery is separate from the model. A request carries plain language only.
// The receiving iPad resolves it against its own links and local shortcut list.
const receipts={
  pending:'等待 iPad 确认，请在 iPad 前台打开贾维斯。',
  ready:'iPad 已接受，等待在平板上点按打开。',
  opened:'iPad 已点按打开。实际执行结果请在目标 App 核对。',
  rejected:'iPad 已拒绝此请求。',
  unsupported:'iPad 不支持这条指令，请在平板绑定对应的快捷指令。',
  cancelled:'已取消发送。',
  expired:'请求已过期，请重新发送。',
  missing:'请求已失效，请重新检查 iPad 连接。'
}
const lifetime=seconds=>Date.now()+Math.min(90,Math.max(0,Number(seconds)||0))*1000

export function padControls({$,el,button,api,account,platform,resolve,linkFor,toast,scroll}){
  const tablet=platform==='iPad'
  const call=(op,data={})=>api('answer',{mode:'pad',op,...data})
  const enabled=()=>!!account()?.portal?.pad
  const allowed=()=>!!(account()?.admin||account()?.portal?.manager)
  const sends=new Map()
  let timer,receiving=true,session=0,incoming,reading=false,collecting=false
  const box=$('padInbox')
  const prefKey=()=> 'pad-inbox:'+account().id
  const canReceive=()=>tablet&&enabled()&&receiving&&!document.hidden
  const online=()=>enabled()&&allowed()

  function noTarget(){
    if(!enabled())return '请先将 Mac mini 主程序更新到 0.5.0。'
    if(!allowed())return '只有 Mac 主机或管理设备可以向 iPad 发送指令。'
    return ''
  }
  async function list(){
    const problem=noTarget()
    if(problem)throw Error(problem)
    const {targets}=await call('list')
    return targets
  }
  function progress(item,status){
    if(!sends.has(item.id))return
    item.status=status
    item.message.textContent=receipts[status]||receipts.missing
    item.cancel.hidden=status!=='pending'
    if(!['pending','ready'].includes(status))sends.delete(item.id)
  }
  async function watch(){
    if(collecting||document.hidden||!sends.size)return
    collecting=true
    try{
      for(const item of [...sends.values()]){
        if(!item.row.isConnected){sends.delete(item.id);continue}
        if(Date.now()>=item.deadline){progress(item,'expired');continue}
        try{
          const {status}=await call('status',{id:item.id})
          if(item.status!=='ready'||status!=='pending')progress(item,status)
        }catch(e){
          if([401,403,404,409,410].includes(e.status))progress(item,'missing')
          else item.message.textContent='暂时收不到回执，正在重试。'
        }
      }
    }finally{collecting=false}
  }

  async function propose(text,row){
    const n=session
    const content=row.children[1]
    if(!text||text.length>180||/[\p{Cc}\p{Cf}]/u.test(text)||/\w+:\/\//i.test(text)){
      content.textContent='请发送不超过 180 字的单条 iPad 口令，不包含网址或换行。'
      return
    }
    async function choose(){
      row.querySelectorAll('button').forEach(b=>b.remove())
      content.textContent='正在查找已授权的 iPad…'
      let targets
      try{targets=await list()}catch(error){content.textContent=error.message;return}
      if(!row.isConnected||session!==n)return
      if(!targets.length){
        content.textContent='iPad 暂未在线。请在已授权的 iPad 上打开新版贾维斯，保持在前台并开启接收。'
        row.append(button('重新查找','padRetry',choose))
        scroll()
        return
      }
      content.textContent='发送「'+text+'」给哪台 iPad？对方需在 90 秒内确认。'
      const options=el('div','','padChoices')
      let sending=false
      for(const target of targets){
        const same=targets.filter(t=>t.name===target.name).length>1
        const label=target.name+(same?' · '+target.id.slice(-5):'')
        const send=button('发给 '+label,'main padSend',async()=>{
          if(sending||session!==n||!row.isConnected)return
          sending=true
          for(const b of options.children)b.disabled=true
          let result
          try{result=await call('send',{target:target.id,text})}
          catch(error){
            options.remove()
            content.textContent=error.status?error.message:'连接中断，发送结果未知。请先在 iPad 核对，避免重复发送。'
            if(error.status)row.append(button('重新查找','padRetry',choose))
            return
          }
          if(!row.isConnected||n!==session){
            call('cancel',{id:result.id}).catch(()=>{})
            return
          }
          options.remove()
          content.textContent='已发给 '+label+' · '+text
          const message=el('span','','padProgress')
          const item={row,id:result.id,deadline:lifetime(result.ttl),message,status:'pending'}
          item.cancel=button('取消发送','padCancel',async()=>{
            item.cancel.disabled=true
            try{progress(item,(await call('cancel',{id:item.id})).status)}
            catch(error){toast(error.message);await watch()}
            finally{item.cancel.disabled=false}
          })
          row.append(message,item.cancel)
          sends.set(item.id,item)
          progress(item,result.status)
          scroll()
        })
        options.append(send)
      }
      row.querySelector('.padChoices')?.remove()
      row.append(options);scroll()
    }
    return choose()
  }

  function dismiss(){
    if(incoming)clearTimeout(incoming.timeout)
    incoming=null;box.hidden=true;box.replaceChildren()
  }
  function display(request){
    const deadline=lifetime(request.ttl)
    if(deadline<=Date.now())return
    const action=resolve(request.text)
    const label=action.mobile?'打开'+action.mobile:action.map?.label||
      (action.shortcut?'运行「'+action.shortcut.name+'」':'')
    const item={id:request.id,deadline,busy:false,claim:null,verifiedUntil:0}
    const respond=status=>call('respond',{id:item.id,status,...(item.claim?{claim:item.claim}:{})})
    if(!label){
      respond('unsupported').catch(()=>{})
      toast('收到不支持的 iPad 口令，未执行。可在首页「快捷指令」中绑定。')
      return
    }
    incoming=item
    const title=el('h3','来自 '+request.from+' 的 iPad 请求')
    const command=el('p','「'+request.text+'」')
    const detail=el('span','接受后还需点按'+label+'。')
    const line=el('div','','padDecisions')
    const reject=button('拒绝','danger',()=>decide('rejected'))
    const accept=button('接受并核对','main',()=>decide('ready'))
    accept.id='padAccept';reject.id='padReject'
    function valid(){return incoming===item&&canReceive()&&Date.now()<item.deadline}
    async function decide(status){
      if(item.busy||!valid())return
      item.busy=true;reject.disabled=true;accept.disabled=true
      try{
        const result=await respond(status)
        if(incoming!==item)return
        if(status!=='ready'){dismiss();return}
        if(!valid()||result.status!=='ready'||!result.claim){
          dismiss();toast('请求已失效，没有打开应用。');return
        }
        item.claim=result.claim
        item.verifiedUntil=Date.now()+10000
        item.deadline=Math.min(item.deadline,lifetime(result.ttl))
        const link=linkFor(action)
        link.id='padLaunch'
        link.addEventListener('click',event=>{
          if(!event.isTrusted||!valid()||item.busy){event.preventDefault();return}
          if(Date.now()>=item.verifiedUntil){
            event.preventDefault();toast('正在重新核对授权，请稍后再点按。');void poll();return
          }
          item.busy=true
          // Report the tap only. WebKit does not report whether the app succeeded.
          respond('opened').catch(()=>toast('打开请求已发起，但未能回传状态。'))
          setTimeout(()=>{if(incoming===item)dismiss()},0)
        })
        reject.textContent='取消'
        detail.textContent='请核对下面的操作。只有点按后才会交给本机 App。'
        line.replaceChildren(link,reject)
      }catch(error){
        if(incoming===item){dismiss();toast(error.message)}
      }finally{item.busy=false;accept.disabled=false;reject.disabled=false}
    }
    line.append(accept,reject)
    box.replaceChildren(title,command,detail,line);box.hidden=false
    item.timeout=setTimeout(()=>{if(incoming===item)dismiss()},Math.max(1,deadline-Date.now()))
  }
  async function poll(){
    if(!canReceive()||reading)return
    const n=session,previous=incoming,claim=incoming?.claim
    reading=true
    try{
      const result=await call('poll',{platform:'iPad',...(claim?{claim}:{})})
      if(!canReceive()||n!==session||previous!==incoming||incoming?.busy||incoming?.claim!==claim)return
      if(claim){
        if(!result.ready){dismiss();toast('请求已失效，未打开应用。');return}
        incoming.verifiedUntil=Date.now()+10000
        box.hidden=false
        return
      }
      if(incoming&&incoming.id!==result.request?.id)dismiss()
      if(!incoming&&result.request)display(result.request)
    }catch(error){
      if([401,403,409,410].includes(error.status)&&n===session)dismiss()
    }finally{reading=false}
  }
  function pulse(){
    if(document.hidden){
      if(incoming?.claim){incoming.verifiedUntil=0;box.hidden=true}
      return
    }
    void poll();void watch()
  }
  function toggle(){
    receiving=!receiving
    try{localStorage.setItem(prefKey(),receiving?'on':'off')}catch{}
    if(receiving)void poll()
    else{
      dismiss()
      call('leave').catch(()=>{})
    }
    return receiving
  }
  function reset(){
    for(const item of sends.values())if(item.status==='pending')call('cancel',{id:item.id}).catch(()=>{})
    sends.clear()
  }
  function stop(){
    ++session
    clearInterval(timer)
    document.removeEventListener('visibilitychange',pulse)
    window.removeEventListener('pageshow',pulse)
    dismiss();sends.clear()
  }
  function start(){
    stop()
    if(!enabled())return
    receiving=true
    if(tablet)try{receiving=localStorage.getItem(prefKey())!=='off'}catch{}
    document.addEventListener('visibilitychange',pulse)
    window.addEventListener('pageshow',pulse)
    pulse()
    timer=setInterval(pulse,2500)
  }
  return {start,stop,reset,propose,list,online,toggle,receiving:()=>receiving}
}
