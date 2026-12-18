// The remote view and the home dialog share a single controller and canvas.
// Opening the launcher, running chat commands and refreshing status never grab a frame.
export function androidPhone({$,el,button,api,toast,account}){
  const dialog=$('androidPhone'),panel=$('androidPanel'),remote=$('androidRemote')
  const overview=$('androidOverview'),live=$('androidLive')
  const canvas=$('androidCanvas'),keys=$('androidKeys'),form=$('androidTextForm'),input=$('androidText')
  const state=$('androidState'),message=$('androidMessage'),feedback=$('androidFeedback')
  const control=$('androidControl'),closeButton=$('androidClose')
  const rescue=$('androidRescue'),windowLink=$('androidWindow'),showWindow=$('androidResumeWindow')
  const send=(op,data)=>api('answer',{mode:'android',op,...data})
  // Always stay on the origin where this device authenticated. A separate
  // Mac grant is required before a relay manager receives portal.android.
  function accessReason(){
    const me=account()
    if(!me?.portal?.publicRelay)return '请使用 Mac 主窗口或已获授权的管理设备操作安卓手机。'
    const label=me?.id?'（编号末尾 '+me.id.slice(-6)+'）':''
    return '请在 Mac 主窗口的「设备与授权 → 已配对设备」中找到当前设备'+label+'，'+
      (me.portal.manager?'在这台管理设备旁点「允许中继安卓」。':'先设为管理设备，再点「允许中继安卓」。')+
      '授权后本页自动更新，无需重新配对。'
  }
  $('copyAndroidEntry').onclick=async()=>{
    if(!allowed()||account()?.portal?.publicRelay||!location.hostname.endsWith('.ts.net'))return
    try{await navigator.clipboard.writeText(location.origin+'/#android');toast('已复制专网安卓网址')}
    catch{toast('无法复制网址')}
  }
  const allowed=()=>{
    const me=account()
    return !!(me?.portal?.android&&(me.admin||me.portal.manager))
  }
  let generation=0,timer,gesture,frameAt=0,lastFrameTag='',controlling=false,waiting=false
  const inline=()=>panel.parentElement===remote
  const visible=()=>dialog.open||inline()&&!remote.hidden&&!$('remote').hidden
  const current=n=>n===generation&&visible()&&!document.hidden&&allowed()
  const fresh=()=>frameAt>0&&Date.now()-frameAt<4500
  const canAct=()=>current(generation)&&!live.hidden&&controlling&&!waiting&&fresh()
  const next=()=>{clearTimeout(timer);return ++generation}

  function paintControls(){
    control.disabled=!frameAt
    control.textContent=controlling?'停止控制':'开启控制'
    control.setAttribute('aria-pressed',String(controlling))
    canvas.classList.toggle('interactive',controlling&&!waiting)
    for(const key of keys.children)key.disabled=!controlling||waiting
  }
  function hideText(){
    form.hidden=true;keys.hidden=false;input.value=''
  }
  function clear(){
    next()
    gesture=null;frameAt=0;lastFrameTag='';controlling=false;waiting=false
    hideText()
    canvas.width=canvas.height=0
    live.hidden=control.hidden=true
    overview.hidden=state.hidden=false
    closeButton.hidden=inline()
    closeButton.textContent='关闭';closeButton.setAttribute('aria-label','关闭安卓手机面板')
    $('androidStart').hidden=$('androidConnect').hidden=$('androidStop').hidden=true
    windowLink.hidden=rescue.hidden=showWindow.hidden=true
    canvas.hidden=false
    $('androidRefresh').disabled=false
    $('androidCatalog').hidden=true
    $('androidApps').replaceChildren()
    state.textContent=message.textContent=feedback.textContent=''
    paintControls()
  }
  function close(){
    if(inline())dialog.append(panel)
    if(dialog.open)dialog.close()
    clear()
  }
  function sync(){
    const enabled=allowed()
    $('copyAndroidEntry').hidden=!enabled||account()?.admin||account()?.portal?.publicRelay||!location.hostname.endsWith('.ts.net')
    $('androidOpen').hidden=$('androidTarget').hidden=!enabled
    $('androidAccess').hidden=enabled
    if(!enabled){
      if(dialog.open||inline())close()
      $('androidAccessReason').textContent=accessReason()
    }else if(!remote.hidden&&!inline()){
      if(dialog.open)dialog.close()
      remote.append(panel)
      clear();void refresh()
    }
  }
  dialog.addEventListener('close',()=>{if(!dialog.open&&!inline())clear()})
  document.addEventListener('visibilitychange',()=>{
    if(document.hidden){
      if(dialog.open)close()
      if(inline())clear()
    }else if(inline())void refresh()
  })
  window.addEventListener('pagehide',close)

  function render(status){
    const {installed,running,ready,apps=[]}=status
    $('androidTitle').textContent=installed&&['16','14'].includes(status.version)?'安卓 '+status.version:'安卓手机'
    state.textContent=ready?'运行中':running?'启动中':installed?'已关机':'未配置'
    state.classList.toggle('ready',!!ready)
    $('androidStart').hidden=!installed||running
    const localApp=status.localApp===true&&account()?.admin
    windowLink.hidden=!installed||!account()?.admin||running&&!localApp
    windowLink.textContent=localApp?'打开贾维斯安卓窗口':'在 Mac 上用窗口启动，方便登录'
    showWindow.hidden=!localApp
    $('androidPowerNote').textContent=account()?.portal?.publicRelay?
      '通过当前中继连接。中继服务器可接触画面和操作，请勿输入敏感信息。断开画面不会关机。':status.localApp?
      '安卓在 Mac 上独立运行。断开画面不关机，手动关机后需重新启动。':'离开面板只会断开画面。关机可释放 Mac 内存。'
    $('androidConnect').hidden=!ready
    $('androidStop').hidden=!running
    $('androidCatalog').hidden=!ready||!apps.length
    $('androidApps').replaceChildren(...apps.map(app=>{
      const item=button(app.name,'',()=>refresh('launch',{app:app.id}))
      if(!app.installed){
        item.disabled=true
        item.append(el('small','未安装'))
      }
      return item
    }))
  }
  // Poll only during a boot or shutdown. An uncertain write is never repeated.
  async function refresh(op='status',data,until=Date.now()+90000,view=false){
    if(!current(generation)||!live.hidden)return
    const n=next()
    if(op!=='status'||!state.textContent)message.textContent={
      status:'正在检查 Mac 上的安卓手机…',start:'正在启动手机…',startWindow:'正在 Mac 上启动安卓窗口…',stop:'正在关机…',launch:'正在打开应用…'
    }[op]
    for(const b of overview.querySelectorAll('button'))b.disabled=true
    try{
      const result=op==='status'?null:await send(op,data)
      if(!current(n))return
      const status=await send('status')
      if(!current(n))return
      $('androidRescue').hidden=true
      render(status)
      if(view&&status.ready)return connect()
      message.textContent=!status.installed?'请在 Mac 上运行「安装安卓手机.command」，完成后刷新状态。':result?.message||status.message
      const booting=(op==='start'||op==='startWindow'||status.running)&&!status.ready
      if((booting||op==='stop'&&status.running)&&Date.now()<until)
        timer=setTimeout(()=>refresh('status',null,until,view),2600)
    }catch(e){
      if(!current(n))return
      clear()
      message.textContent=e.status?e.message:'连接中断，请先刷新状态核对结果。'
    }finally{
      if(current(n)&&!overview.hidden){
        for(const b of overview.querySelectorAll('.phoneBar button,.manualLink'))b.disabled=false
      }
    }
  }
  function open(view=false){
    if(!allowed()||visible()||document.hidden||!$('remote').hidden)return
    $('chatSettings').open=false
    clear();dialog.showModal()
    void refresh('status',null,undefined,view===true)
  }
  $('androidOpen').onclick=open
  $('androidStart').onclick=()=>refresh('start')
  $('androidWindow').onclick=()=>{if(account()?.admin)void refresh('startWindow')}
  $('androidStop').onclick=()=>{
    if(confirm('关闭安卓手机并释放 Mac 内存？应用中尚未保存的内容可能丢失。'))void refresh('stop')
  }
  $('androidRefresh').onclick=()=>refresh()
  closeButton.onclick=()=>{
    if(live.hidden)return close()
    clear();void refresh()
  }
  function failed(n,reason,recover=false,protectedPage=false){
    if(!current(n))return
    if(recover&&!live.hidden){
      // Hold the view, not the pixels. Protected windows cannot be controlled
      // blindly. Wait for a non-secure window; never repeat any input.
      gesture=null;frameAt=0;lastFrameTag='';controlling=false;waiting=false
      canvas.width=canvas.height=0;canvas.hidden=true
      hideText();paintControls()
      keys.hidden=control.hidden=true;rescue.hidden=false
      $('androidPaused').textContent=protectedPage?
        '应用可能正在保护此页面。请在 Mac 本机的安卓窗口继续，离开受保护页面后将自动恢复。':reason
      feedback.textContent=protectedPage?'已暂停触控，等待可显示的画面。':'仅查看，操作不会自动重发。'
      $('androidHome').disabled=$('androidRetry').disabled=showWindow.disabled=false
      if(protectedPage)timer=setTimeout(()=>frame(n,true),4000)
      return
    }
    clear()
    message.textContent=reason+' 请刷新状态后重新连接。'
  }
  function hint(){
    const text=!fresh()?'画面延迟，请等画面更新后再操作。':
      controlling?'支持点按、长按和滑动。请等画面更新后再操作。':'仅查看。请先核对画面，再开启控制。'
    if(feedback.textContent!==text)feedback.textContent=text
  }
  async function frame(n,resume=false){
    if(!current(n)||live.hidden)return
    const requested=Date.now()
    try{
      const {png,jpeg,unchanged,tag,paused}=await send('screen',{compact:true,...(resume?{resume:true}:{}),...(lastFrameTag?{since:lastFrameTag}:{})})
      if(!current(n))return
      if(paused&&resume){timer=setTimeout(()=>frame(n,true),4000);return}
      let image
      if(unchanged){
        if(!lastFrameTag||tag!==lastFrameTag||!canvas.width||!canvas.height)throw Error('画面已过期')
      }else{
        image=new Image()
        image.src=jpeg?'data:image/jpeg;base64,'+jpeg:'data:image/png;base64,'+png
        await image.decode()
        if(!current(n))return
      }
      // Don't change the coordinate space while the user is dragging.
      if(!gesture){
        if(image){
          if(canvas.width!==image.width)canvas.width=image.width
          if(canvas.height!==image.height)canvas.height=image.height
          canvas.getContext('2d').drawImage(image,0,0)
          lastFrameTag=typeof tag==='string'?tag:''
        }
        frameAt=requested;waiting=false
        if(!rescue.hidden){
          rescue.hidden=true;canvas.hidden=keys.hidden=control.hidden=false
        }
        paintControls()
        if(form.hidden)hint()
      }
      timer=setTimeout(()=>frame(n),controlling?450:1500)
    }catch(e){failed(n,e.status?e.message:'画面连接中断。',e.status===422||e.status===502,e.status===422)}
  }
  function connect(){
    if(!current(generation))return
    overview.hidden=state.hidden=true
    live.hidden=closeButton.hidden=false
    control.hidden=!rescue.hidden
    closeButton.textContent='断开';closeButton.setAttribute('aria-label','断开安卓屏幕')
    feedback.textContent='正在连接屏幕…'
    void frame(next())
  }
  $('androidConnect').onclick=$('androidRetry').onclick=connect
  showWindow.onclick=async()=>{
    if(!current(generation)||!account()?.admin||showWindow.hidden||rescue.hidden)return
    const n=generation
    showWindow.disabled=true
    try{await send('startWindow')}
    catch(e){if(current(n)&&!rescue.hidden)feedback.textContent=e.message}
    finally{if(current(n))showWindow.disabled=false}
  }
  // A protected Android window can return no frame at all. Only the user
  // can choose Home. Never replay a failed tap or resume interactive mode.
  $('androidHome').onclick=async()=>{
    if(!current(generation)||$('androidRescue').hidden)return
    const n=next()
    $('androidHome').disabled=$('androidRetry').disabled=$('androidRefresh').disabled=true
    feedback.textContent='正在返回安卓桌面…'
    try{
      await send('key',{key:'home'})
      if(current(n))timer=setTimeout(()=>{if(current(n))connect()},550)
    }catch(e){failed(n,e.status?e.message:'无法确认是否已返回桌面。',true)}
  }
  control.onclick=()=>{
    if(!current(generation)||live.hidden||!frameAt)return
    gesture=null;controlling=!controlling
    hideText();paintControls();hint()
  }
  async function act(op,data){
    if(!canAct()){
      if(controlling&&!waiting)feedback.textContent='画面更新中，请稍后再操作。'
      return
    }
    const n=next()
    waiting=true;gesture=null;hideText();paintControls()
    feedback.textContent='正在更新画面…'
    try{
      await send(op,data)
      if(current(n))timer=setTimeout(()=>frame(n),230)
    }catch(e){failed(n,e.status?e.message:'操作结果未知，请先核对，避免重复操作。')}
  }
  for(const key of keys.querySelectorAll('[data-key]'))key.onclick=()=>act('key',{key:key.dataset.key})
  $('androidType').onclick=()=>{
    if(!canAct())return
    keys.hidden=true;form.hidden=false
    feedback.textContent='先在安卓手机选中输入框。请勿输入密码或验证码。'
    input.focus()
  }
  $('androidCancel').onclick=()=>{hideText();hint()}
  form.onsubmit=e=>{
    e.preventDefault()
    if(form.hidden)return
    if(!input.value.trim()||!/^[-.\p{Script=Han}a-zA-Z0-9 ]{1,100}$/u.test(input.value)){
      feedback.textContent='可输入中文、英文字母、数字、空格、点或短横线。'
      return
    }
    void act('text',{text:input.value})
  }
  function point(e){
    const box=canvas.getBoundingClientRect()
    const x=(e.clientX-box.left)/box.width,y=(e.clientY-box.top)/box.height
    if(x>=0&&x<=1&&y>=0&&y<=1)return {x,y}
  }
  canvas.onpointerdown=e=>{
    if(!e.isPrimary){gesture=null;return}
    if(controlling&&!waiting&&!fresh())hint()
    if(e.button!==0||!form.hidden||!canAct())return
    const start=point(e)
    if(!start)return
    canvas.setPointerCapture(e.pointerId)
    gesture={start,id:e.pointerId,left:e.clientX,top:e.clientY,at:e.timeStamp}
  }
  canvas.onpointermove=e=>{
    if(gesture&&Math.hypot(e.clientX-gesture.left,e.clientY-gesture.top)>=8)gesture.moved=true
  }
  canvas.onpointercancel=canvas.onlostpointercapture=()=>{gesture=null}
  canvas.onpointerup=e=>{
    const down=gesture
    gesture=null
    if(down?.id!==e.pointerId||!canAct())return
    const end=point(e)
    if(!end)return
    if(Math.hypot(e.clientX-down.left,e.clientY-down.top)<8){
      if(!down.moved)void act(e.timeStamp-down.at>=550?'longpress':'tap',down.start)
    }
    else void act('swipe',{...down.start,toX:end.x,toY:end.y})
  }
  return {sync,open,view:()=>open(true),close,allowed,accessReason}
}
