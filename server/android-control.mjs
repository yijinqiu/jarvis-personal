import {randomUUID} from 'node:crypto'
import {setTimeout as wait} from 'node:timers/promises'
import {androidFrame} from './android-frame.mjs'
import {androidAppName,isSingleLight,parseAndroidTask} from '../public/android-tasks.js'

const prefix=/^(?:贾维斯[, ]*)?(?:请帮我|请|帮我)?(?:让|在|用)?(?:安卓|android)(?:虚拟手机|手机|虚拟机|模拟器)?(?:上|里)?[, ]*/i
const normalize=text=>String(text).normalize('NFKC').trim()
const handsetOps=new Set(['status','start','key','swipe'])
export const isAndroidRequest=text=>typeof text==='string'&&(prefix.test(normalize(text))||
  /安卓|android/i.test(text)&&handsetOps.has(parseAndroidTask(text)?.op))
export const isAndroidTask=text=>!!parseAndroidTask(text)
// The legacy parser remains explicitly addressed. The temporary chat routes
// inferred tasks to propose() only after the same Android access checks.
export function androidIntent(text){
  if(!isAndroidRequest(text)||text.length>150)return null
  const result=parseAndroidTask(text)
  return result?.op==='help'?null:result
}
const help='试试“查看安卓手机状态”“启动安卓虚拟机”“让安卓手机返回桌面”或“用米家关掉客厅灯”。登录、门禁、下单和付款请亲自完成。'
const halt=text=>({text,halt:true})
function phoneInfo(status,wanted){
  if(!status.ready)return halt(status.message||(!status.installed?'安卓虚拟手机尚未安装。':
    status.running?'安卓手机正在启动或暂时离线。':'安卓手机已关机。'))
  const apps=(status.apps||[]).filter(a=>androidAppName(a.id)&&typeof a.installed==='boolean'&&(!wanted||a.id===wanted))
  if(!apps.length)return halt('安卓手机已就绪，暂时无法核对常用应用的安装情况。')
  const lines=['安卓手机正在运行。']
  for(const installed of [true,false]){
    const matches=apps.filter(a=>a.installed===installed).map(a=>androidAppName(a.id))
    if(matches.length)lines.push(matches.join('、')+(installed?'已安装。':'未安装或未启用。'))
  }
  const text=lines.join('\n')
  return wanted&&!apps[0].installed?halt(text):text
}
const cameraMessages={
  cameraOpened:'已点按设备入口，暂时无法核对预览状态。请连接安卓屏幕查看。',
  cameraPreview:'已找到预览控件。请连接安卓屏幕查看实时画面。',
  cameraLoading:'米家显示正在连接或加载。请稍后在安卓屏幕上查看。',
  cameraOffline:'米家显示设备离线。',
  cameraSleep:'米家显示设备正在休眠，未唤醒设备。'
}
const errors={
  unavailable:'当前页面没有明确且唯一的可操作控件，请连接屏幕，核对登录状态并手动操作。',
  unknown:'无法核对实际结果，请先连接屏幕查看，避免重复操作。',
  typed:'已填入关键词，请在手机画面中核对并点搜索。',
  opened:'已请求打开搜索框，请在手机画面中继续。'
}
export class AndroidControl{
  #pending=new Map()
  #busy=false
  #nextShortcut={door:0,lights:0}
  constructor(phone,{now=Date.now,sleep=wait,encode}={}){this.phone=phone;this.now=now;this.sleep=sleep;this.encode=encode}
  cancel(id){clearTimeout(this.#pending.get(id)?.timer);this.#pending.delete(id)}
  close(){for(const id of this.#pending.keys())this.cancel(id)}
  propose(text,id,lightOnly=false){
    this.cancel(id)
    const intent=parseAndroidTask(text)
    if(lightOnly&&!isSingleLight(intent))throw Error('请只指定一盏灯。')
    if(!intent||intent.op==='help')return {android:true,text:intent?.message||help}
    const action={id:randomUUID(),label:'安卓手机 · '+intent.label}
    const expires=this.now()+60000
    const timer=setTimeout(()=>{if(this.#pending.get(id)?.action.id===action.id)this.cancel(id)},60000)
    timer.unref()
    this.#pending.set(id,{intent,action,expires,timer,lightOnly})
    if(lightOnly)return {miLight:true,action,text:action.label+'？请在 60 秒内确认。仅操作同名灯具，随后复查米家状态。'}
    const warning=intent.op==='status'?'？仅检查状态，不会开机或打开应用。请在 60 秒内确认。':
      intent.op==='start'?'？请在 60 秒内确认。不会解锁手机。':
      intent.op==='key'||intent.op==='swipe'?'？只操作当前画面一次，请在 60 秒内确认。':
      intent.op==='cart'?'？请先核对当前屏幕上的商品和规格，再于 60 秒内确认。不会结算或付款。':
      intent.op==='camera'?'？请在 60 秒内确认。仅定位设备并核对米家显示的状态，请在安卓屏幕查看画面。':
      intent.op==='search'?'？请在 60 秒内确认。仅搜索，请亲自选购、下单和付款。':
      intent.app==='qinlin'?'？请在 60 秒内确认。仅启动应用，门禁操作请亲自完成。':'？请在 60 秒内确认。手机未开机时会先启动。'
    return {android:true,action,text:action.label+warning}
  }
  async shortcut(key,check,checkHome=check){
    check()
    if(key!=='door'&&key!=='lights')throw Error('未知的安卓快捷操作。')
    if(this.#busy||this.now()<this.#nextShortcut[key])
      throw Object.assign(Error('快捷操作正在处理或刚完成，请先核对结果。'),{status:429})
    this.#busy=true
    const door=key==='door',app=door?'qinlin':'mihome',start=this.now()
    let attempted=false
    try{
      const status=await this.phone.status()
      check()
      if(!status.ready){
        if(status.installed&&!status.running)await this.phone.action({op:'start'},check)
        return {text:status.installed?'安卓还在启动。就绪后请再点快捷键，未安排延迟执行。':status.message}
      }
      let result,home
      try{
        const launch=await this.phone.action({op:'launch',app},check)
        if(door&&launch?.halt)throw Error(launch.message)
        await this.sleep(door?1200:1550)
        check()
        if(this.now()-start>14000)throw Error('等待过久，已取消快捷操作。')
        attempted=true
        result=await this.phone.shortcut(key,()=>{
          check()
          if(this.now()-start>(door?20000:46000))throw Error('请在安卓手机上核对操作结果。')
        })
        // Let Qinlin process the tap before moving it into the background.
        if(door&&result==='doorTapped')await this.sleep(900)
      }finally{
        // Only the fixed HOME cleanup can outlive the browser request. A
        // revoked grant still blocks it. Keep the busy lock until it ends.
        if(door){
          try{
            checkHome()
            home=(await this.phone.action({op:'key',key:'home'},checkHome,false,{afterDoor:true}))?.home
          }catch{home=false}
        }
      }
      check()
      if(door){
        const text=result==='doorTapped'?'已点按亲邻开门的蓝色按钮，请核对门禁响应。':
          result==='doorUnavailable'?'未找到单元卡片上的蓝色开门按钮，请检查亲邻开门的登录状态和当前页面。':
          '无法核对门禁响应，请先核对结果，避免重复点按。'
        const note=home===true?'安卓已返回桌面。':home===false?'未能确认安卓已返回桌面，请查看安卓手机。':'已发送返回安卓桌面指令。'
        return {text:text+note,inspect:home===false||result!=='doorTapped'}
      }else{
        const messages={
          lightsOff:'米家已复查，示例家庭的灯已全部关闭。',
          lightsAlready:'米家显示示例家庭的灯已全部关闭，无需操作。',
          lightsPartial:'暂时无法确认示例家庭的灯是否已全部关闭，请在米家核对，避免重复操作。',
          lightsHome:'未能核对当前家庭为「示例家庭」。请在米家切换到示例家庭后重试。',
          lightsScroll:'未看到亮灯房间的全关按钮，请在米家滑动照明卡片后再试。',
          lightsUnavailable:'请在米家首页选择「示例家庭 → 场景」，确认可见照明卡片后再试。'
        }
        if(Object.hasOwn(messages,result))return {text:messages[result],inspect:!['lightsAlready','lightsOff'].includes(result)}
      }
      return {text:'无法核对操作结果，请先打开安卓手机查看，避免重复操作。',inspect:true}
    }finally{
      if(attempted)this.#nextShortcut[key]=this.now()+(door?8000:2000)
      this.#busy=false
    }
  }
  // The single-light capability is strictly separate from phone control.
  confirmLight(id,device,check){
    return this.handle({op:'confirm',id},device,check,false,true)
  }
  async handle(body,device,check,allowWindow=false,lightOnly=false){
    const {mode,...input}=body
    check()
    if(input.op==='status')return this.phone.status()
    if(input.op==='screen'){
      const png=await this.phone.screen(check,input.resume===true)
      check()
      if(png===null&&input.resume===true)return {paused:true}
      const frame=await androidFrame(png,input,this.encode)
      check()
      return frame
    }
    if(this.#busy)throw Error('手机正在处理操作，请等画面更新再试。')
    this.#busy=true
    try{
      if(input.op!=='confirm')return await this.phone.action(input,check,allowWindow)
      const p=this.#pending.get(device)
      if(Object.keys(input).length!==2||!p||p.action.id!==input.id||p.lightOnly!==lightOnly||lightOnly&&!isSingleLight(p.intent)||this.now()>=p.expires)
        throw Error('请求已失效，请重新发送。')
      this.cancel(device)
      const result=await this.#execute(p.intent,check)
      check()
      return typeof result==='string'?{text:result}:result
    }finally{this.#busy=false}
  }
  async #execute(intent,check){
    const phone=this.phone
    let status=await phone.status()
    check()
    if(intent.op==='status')return phoneInfo(status,intent.app)
    if(!status.installed)throw Error('安卓手机尚未安装，请先在 Mac 上运行「安装安卓手机.command」。')
    if(intent.op==='key'||intent.op==='swipe'){
      if(!status.ready)return halt('安卓手机尚未就绪，未操作画面。请先启动安卓手机。')
      const up=intent.direction==='up'
      const gesture=intent.op==='key'?{op:'key',key:intent.key}:
        {op:'swipe',x:0.5,y:up?0.72:0.28,toX:0.5,toY:up?0.28:0.72}
      const result=await phone.action(gesture,check,false,{protectedCheck:intent.key!=='home'})
      return result.halt?halt(result.message):result.message
    }
    if(intent.op==='cart'){
      if(!status.ready)return halt('请先在手机画面中打开商品详情，核对规格再加购。')
      const result=await phone.interact(intent,check)
      return result==='ok'?'已点按“加入购物车”。请核对规格和购物车，未提交订单。':halt(errors[result]||errors.unknown)
    }
    const deadline=this.now()+24000
    if(!status.running)await phone.action({op:'start'},check)
    // Never enqueue a deferred action after a browser timeout.
    for(let i=0;!status.ready&&i<24&&this.now()<deadline;i++){
      await this.sleep(1000);check();status=await phone.status()
    }
    check()
    if(!status.ready)return halt('手机还没启动完成。请等它显示运行中，再重新发指令。')
    if(intent.op==='start')return '安卓虚拟手机已就绪。'
    const {message,halt:unverified}=await phone.action({op:'launch',app:intent.app},check)
    if(unverified)return halt(message)
    if(intent.op==='launch')return message
    await this.sleep(1400)
    check()
    if(intent.op==='read'){
      const page=await phone.inspect(check)
      if(page.app!=='mihome')return halt('未能核对米家页面，请打开手机画面查看。')
      const states=page.nodes.map(n=>n.text).filter(s=>/^[\p{Script=Han}A-Za-z0-9 ]{1,15}(?:灯|空调|风扇|插座|净化器|窗帘)[,、 :]*(?:已开启|已关闭|已打开|开|关|离线|在线)$/u.test(s))
      return states.length?'米家当前页面显示\n'+[...new Set(states)].slice(0,20).join('\n'):halt('未读到带有明确状态的设备，请连接屏幕查看米家。')
    }
    const result=await phone.interact(intent,check)
    if(intent.op==='camera'){
      const text=Object.hasOwn(cameraMessages,result)?intent.text+' · '+cameraMessages[result]:
        result==='unavailable'?'请先登录米家，确认当前页面只有一个名称为“'+intent.text+'”的设备，再连接安卓屏幕查看。':errors.unknown
      return result==='cameraPreview'?text:halt(text)
    }
    if(intent.op==='search'&&result==='ok')return '已发出搜索请求，请在手机画面中查看结果。没有下单。'
    if(intent.op==='lamp'&&['ok','already'].includes(result))
      return '米家页面显示'+intent.text+(intent.desired==='on'?'已开启。':'已关闭。')
    if(intent.op==='lamp'&&result==='unavailable')
      return halt('未找到唯一可读的「'+intent.text+'」开关。请确认安卓米家已登录、名称一致，且当前页面能看到这台设备的开关。没有点击其他设备。')
    return halt(errors[result]||errors.unknown)
  }
}
