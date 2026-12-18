import {execFile} from 'node:child_process'
import {existsSync} from 'node:fs'
import {homedir,tmpdir} from 'node:os'
import {isAbsolute,join} from 'node:path'
import {setTimeout as sleep} from 'node:timers/promises'
import {promisify} from 'node:util'
import {inputText} from './android-input.mjs'

const run=promisify(execFile)
const serial='emulator-5580'
const apps=[
  {id:'taobao',name:'淘宝',pkg:'com.taobao.taobao'},
  {id:'xhs',name:'小红书',pkg:'com.xingin.xhs'},
  {id:'mihome',name:'米家',pkg:'com.xiaomi.smarthome'},
  {id:'qinlin',name:'亲邻开门',pkg:'com.qinlin.edoor'},
  {id:'eleme',name:'淘宝闪购',pkg:'me.ele',alias:'饿了么'}
]
const keys={back:'4',home:'3',recent:'187'}
// The bundled HOME activity and the stock launchers on older AVD images.
const launchers=new Set(['local.jarvis.phone','com.android.launcher3','com.google.android.apps.nexuslauncher'])
const fields={start:[],startWindow:[],stop:[],launch:['app'],key:['key'],text:['text'],tap:['x','y'],longpress:['x','y'],swipe:['x','y','toX','toY']}
const fail=(message,status=400)=>{throw Object.assign(Error(message),{status})}
const unavailable='请先在 Mac 上安装贾维斯安卓虚拟手机。'
const starting='安卓虚拟手机正在启动，请稍候。'

// Only explicit Android launch requests reach the confirmation flow. Bare app
// names and "打开米家" belong to the existing iPhone/iPad shortcuts.
export function parseAndroidCommand(text){
  if(typeof text!=='string'||text.length>128||/[\p{Cc}\p{Cf}\p{Zl}\p{Zp}]/u.test(text))return null
  const line=text.normalize('NFKC').trim().toLowerCase().replace(/ +/g,'')
    .replace(/^(?:贾维斯|jarvis)[,:]?/,'').replace(/^(?:请帮我|请|帮我)/,'')
  const match=line.match(/^(?:让|在|用)?(?:安卓|android)(?:虚拟手机|手机|虚拟机|模拟器)?(?:上|里)?,?(?:打开|启动)(?:一下)?(.+?)(?:app|应用)?(?:吧|一下)?[。!]?$/)
  const target=match&&apps.find(a=>a.name===match[1]||a.alias===match[1])
  return target?{op:'launch',app:target.id,label:'打开'+target.name}:null
}

function validate(body){
  if(!body||typeof body!=='object'||Array.isArray(body)||typeof body.op!=='string'||!Object.hasOwn(fields,body.op))
    fail('未知的安卓操作。')
  const allowed=fields[body.op]
  if(!Object.hasOwn(body,'op')||allowed.some(k=>!Object.hasOwn(body,k))||
    Object.keys(body).some(k=>k!=='op'&&!allowed.includes(k)))fail('安卓操作参数无效。')
  if(body.op==='launch'&&!apps.some(a=>a.id===body.app))fail('请选择支持的安卓应用。')
  if(body.op==='key'&&(typeof body.key!=='string'||!Object.hasOwn(keys,body.key)))fail('不支持该按键。')
  if(body.op==='text'&&(typeof body.text!=='string'||!body.text.trim()||!/^[-.\p{Script=Han}a-zA-Z0-9 ]{1,100}$/u.test(body.text)))
    fail('请输入 1 到 100 个中文、字母、数字、空格、点或短横线。')
  if((body.op==='tap'||body.op==='longpress'||body.op==='swipe')&&allowed.some(k=>!Number.isFinite(body[k])||body[k]<0||body[k]>1))
    fail('触控位置超出手机画面。')
  return {...body}
}

const header=Buffer.from('89504e470d0a1a0a0000000d49484452','hex')
const end=Buffer.from('0000000049454e44ae426082','hex')
function dimensions(png){
  if(!Buffer.isBuffer(png)||png.length<57||!png.subarray(0,16).equals(header)||!png.subarray(-12).equals(end))
    fail('手机画面不完整，请刷新。',502)
  const w=png.readUInt32BE(16),h=png.readUInt32BE(20)
  if(!w||!h||w>8192||h>8192||w*h>16_777_216)fail('手机画面尺寸无效。',502)
  return [w,h]
}

// The only XML producer is Android's uiautomator. Select attributes from its
// fixed node format, never expand a DTD or retain the hierarchy on disk.
function decode(value=''){
  const named={amp:'&',quot:'"',apos:"'",lt:'<',gt:'>'}
  return value.replace(/&(amp|quot|apos|lt|gt|#\d{1,7}|#x[0-9a-fA-F]{1,6});/g,(_,entity)=>{
    if(named[entity])return named[entity]
    const code=Number(entity.slice(1).replace(/^x/,'0x'))
    return code<=0x10ffff?String.fromCodePoint(code):''
  }).normalize('NFKC').replace(/[\p{Cc}\p{Cf}]/gu,'').trim()
}
const privatePage=/输入密码|支付密码|登录密码|验证码|短信验证|人脸识别|身份验证|确认支付|确认付款|提交订单|收银台|银行卡|身份证|支付订单|密码登录|扫码登录|pass(?:word|code)|checkout/i
const privateLabel=/账号|帐号|密码|验证码|手机号码?|电话|姓名|收货|收件|联系人|住址|地址|配送至|送至|定位|街道|小区|号楼|单元|门牌|订单号|凭证|密钥|支付|付款|登录|token|secret|phone|address|account|email|https?:|[@*•]|(?:\d[\s.()-]*){4}/i
function controls(xml,pkg,w,h){
  if(!xml.includes('<hierarchy ')||!xml.includes('</hierarchy>')||xml.includes('<!DOCTYPE'))
    fail('无法读取当前页面的控件，请在手机画面中查看。',409)
  const nodes=[]
  for(const m of xml.matchAll(/<node\s+([^<>]*)>/g)){
    const a=Object.fromEntries([...m[1].matchAll(/(?:^|\s)([a-z-]+)="([^"]*)"/g)].map(x=>[x[1],x[2]]))
    if(a.package!==pkg||a['visible-to-user']==='false')continue
    const label=decode(a.text),desc=decode(a['content-desc']),id=decode(a['resource-id']).split('/').at(-1)
    const value=label+' '+desc+' '+id
    if(a.password==='true'||privatePage.test(value))
      fail('登录、验证或交易页面请在手机画面中亲自处理。',403)
    if(nodes.length>=60||a.password!=='false'||privateLabel.test(value))continue
    const editable=/EditText$/.test(a.class)||a.editable==='true'
    const text=editable?'':label||desc
    if(!editable&&(!text||text.length>48))continue
    const bounds=a.bounds?.match(/^\[(\d+),(\d+)\]\[(\d+),(\d+)\]$/)
    if(!bounds)continue
    const [x,y,r,b]=bounds.slice(1).map(Number)
    if(x>=r||y>=b||r>w||b>h)continue
    const enabled=a.enabled!=='false'
    nodes.push({text,clickable:enabled&&a.clickable==='true',editable:enabled&&editable,bounds:[x/w,y/h,r/w,b/h]})
  }
  return nodes
}

/** One fixed AVD. No server polling, image storage or device
 * discovery. Routes must authorize the caller; pass a synchronous recheck
 * to guard queued interactions and screen delivery after revocation. */
export class AndroidPhone {
  #executor; #exists; #env; #script; #adb; #files; #marker; #name; #version; #companion
  #tail=Promise.resolve(); #pending=0; #startingUntil=0
  constructor({root,home=homedir(),executor=run,exists=existsSync}){
    if(!isAbsolute(root)||!isAbsolute(home))throw TypeError('安卓服务需要绝对路径。')
    this.#executor=executor;this.#exists=exists
    const sdk=join(home,'Library/Android/sdk'),avds=join(home,'.android/avd')
    // Pin one identity for this service lifetime. An incomplete 16 install
    // must never redirect commands to the retained Android 14 user data.
    this.#marker=join(avds,'JarvisPhone16.avd/.jarvis-created')
    this.#version=exists(this.#marker)?'16':'14'
    this.#name=this.#version==='16'?'JarvisPhone16':'JarvisPhone'
    this.#script=join(root,'android/phone.sh')
    this.#adb=join(sdk,'platform-tools/adb')
    this.#files=[this.#script,this.#adb,join(sdk,'emulator/emulator'),join(avds,this.#name+'.avd/config.ini')]
    this.#companion=[join(home,'Applications/贾维斯安卓.app/Contents/MacOS/JarvisPhone'),join(home,'Library/LaunchAgents/com.jarvis.personal.phone.plist')]
    this.#env={HOME:home,PATH:'/usr/bin:/bin:/usr/sbin:/sbin',TMPDIR:tmpdir(),LANG:'en_US.UTF-8',
      ANDROID_HOME:sdk,ANDROID_SDK_ROOT:sdk}
  }
  #localApp(){return this.#version==='16'&&this.#companion.every(file=>this.#exists(file))}
  #serial(task){
    if(this.#pending>=6)fail('手机正在处理其他操作，请稍候。',429)
    this.#pending++
    const next=this.#tail.then(task).finally(()=>{this.#pending--})
    this.#tail=next.catch(()=>{})
    return next
  }
  async #exec(file,args,{timeout=5000,maxBuffer=256*1024,encoding='utf8',probe=false}={}){
    try{
      const result=await this.#executor(file,args,{cwd:'/',env:this.#env,shell:false,timeout,killSignal:'SIGKILL',maxBuffer,encoding})
      return result.stdout
    }catch(err){
      if(err?.killed||err?.code==='ETIMEDOUT')fail('手机响应超时，请先刷新画面核对结果。',504)
      if(probe&&/device 'emulator-5580' not found|no devices\/emulators found/.test(err?.stderr||''))return 'missing'
      if(probe&&/device offline|device unauthorized/.test(err?.stderr||''))return 'offline'
      // Never reflect stderr, which can contain typed text, paths or app data.
      fail('未能完成安卓操作，请检查虚拟手机状态和当前画面。',502)
    }
  }
  #send(args,options){return this.#exec(this.#adb,['-s',serial,...args],options)}
  async #probe(){
    if(!this.#files.every(file=>this.#exists(file)))return {installed:false,running:false,ready:false,message:unavailable}
    const state=(await this.#send(['get-state'],{probe:true})).trim()
    if(state==='missing'){
      const running=Date.now()<this.#startingUntil
      return {installed:true,running,ready:false,message:running?starting:'安卓虚拟手机已关闭。'}
    }
    if(state!=='device')return {installed:true,running:true,ready:false,message:'安卓虚拟手机暂时离线，请稍后刷新。'}
    const name=(await this.#send(['emu','avd','name'])).trim().replace(/\r?\nOK$/,'')
    if(name!==this.#name)fail('无法核对 '+this.#name+' 身份，请检查 5580 端口。',409)
    const ready=(await this.#send(['shell','getprop','sys.boot_completed'])).trim()==='1'
    this.#startingUntil=0
    return {installed:true,running:true,ready,verified:true,message:ready?'安卓虚拟手机已就绪。':starting}
  }
  async #ready(){
    const state=await this.#probe()
    if(!state.ready)fail(state.message,409)
  }
  async #packages(){
    const output=await this.#send(['shell','pm','list','packages','-e','--user','0'])
    const present=new Set(output.split(/\r?\n/))
    return apps.map(a=>present.has('package:'+a.pkg))
  }
  async #target(id){
    const index=apps.findIndex(a=>a.id===id)
    if(!(await this.#packages())[index])fail('请先在安卓虚拟手机中安装'+apps[index].name+'。',409)
    return apps[index]
  }
  async status(){
    return this.#serial(async()=>{
      const version=this.#version,localApp=this.#localApp()
      let state
      try{
        state=await this.#probe()
      }catch(error){
        return {version,localApp,installed:true,running:false,ready:false,message:error.status?error.message:'无法读取虚拟手机状态。',apps:[]}
      }
      const {installed,running,ready,message}=state
      const packages=ready?await this.#packages().catch(()=>null):[]
      if(!packages)return {version,localApp,installed,running,ready,message:'安卓已就绪，暂时无法读取应用列表，请刷新。',apps:[]}
      return {version,localApp,installed,running,ready,message,apps:apps.map(({id,name},i)=>({id,name,installed:!!packages[i]}))}
    })
  }
  #png(){return this.#send(['exec-out','screencap','-p'],{encoding:'buffer',maxBuffer:8*1024*1024})}
  // A paused viewer asks only whether Android now has an unprotected
  // foreground window. Parse locally and discard everything except that bit.
  async #canResume(){
    const dump=await this.#send(['shell','dumpsys','window'],{maxBuffer:3*1024*1024})
    const focus=dump.match(/^\s*mCurrentFocus=(Window\{\S+ u0 [^}\n]+\})\s*$/m)?.[1]
    if(!focus)return false
    const block=dump.split(/^\s*Window #\d+ /m).find(s=>s.startsWith(focus+':'))
    const flags=block?.match(/^\s*fl=([^\r\n]*)/m)?.[1]?.trim()
    return !!flags&&!/\bSECURE\b/.test(flags)&&/^[A-Z0-9_ ]+$/.test(flags)
  }
  async #allowTask(authorize,requireKnownWindow=false){
    authorize()
    if((requireKnownWindow||this.#version==='16')&&!(await this.#canResume()))
      fail('当前页面受保护或状态不明。请先在 Mac 的安卓窗口完成操作。',409)
    authorize()
  }
  async screen(authorize=()=>{},resume=false){
    return this.#serial(async()=>{
      authorize();await this.#ready();authorize()
      if(resume){
        const safe=await this.#canResume()
        authorize()
        if(!safe)return null
      }
      const png=await this.#png()
      authorize()
      // Never attempt a different capture method on protected windows.
      if(Buffer.isBuffer(png)&&png.length===0)
        fail('暂时无法显示画面，应用可能正在保护当前页面。可返回安卓桌面，或在 Mac 上的安卓虚拟机窗口中登录。',422)
      dimensions(png)
      return png
    })
  }
  async #display(){
    const info=await this.#send(['shell','dumpsys','window','displays'],{maxBuffer:1024*1024})
    const size=info.match(/\bcur=([1-9]\d{0,3})x([1-9]\d{0,3})\b/)
    const pkg=info.match(/^\s*mCurrentFocus=Window\{\S+ u0 ([\w.]+)\//m)?.[1]
    if(!size)fail('无法核对安卓显示尺寸，请刷新手机画面。',409)
    return {pkg,w:Number(size[1]),h:Number(size[2])}
  }
  // Local read-only inspection. Never expose raw UI trees, arbitrary app data,
  // field contents or commands derived from page text to the remote client.
  async inspect(authorize=()=>{}){
    return this.#serial(async()=>{
      authorize();await this.#ready()
      const {pkg,w,h}=await this.#display()
      const app=apps.find(a=>a.pkg===pkg)
      if(app?.id!=='mihome')fail('请先在虚拟手机上打开米家。',403)
      await this.#allowTask(authorize)
      const xml=await this.#send(['shell','-tt','uiautomator','dump','/dev/tty'],{timeout:12_000,maxBuffer:2*1024*1024})
      const after=await this.#display()
      if(pkg!==after.pkg||w!==after.w||h!==after.h)fail('手机页面发生变化，请重新查看。',409)
      authorize()
      return {app:app.id,nodes:controls(xml,pkg,w,h)}
    })
  }
  // Only the server's reviewed search, cart and appliance flows may invoke this method.
  // There is intentionally no equivalent op on the general touch endpoint.
  async interact(body,authorize=()=>{}){
    const {app,op,text,desired}=body||{}
    validate({op:'launch',app})
    validate({op:'text',text})
    const lamp=op==='lamp'&&app==='mihome'&&['on','off'].includes(desired)&&/^[\p{Script=Han}a-zA-Z0-9]{1,14}(?:灯|风扇|空调|空气净化器)$/u.test(text)&&!/所有|全部|和|再|下单|支付|门锁|门禁|开门|亲邻|小红书/.test(text)
    const camera=op==='camera'&&app==='mihome'&&desired===undefined&&/^[\p{Script=Han}a-zA-Z0-9]{1,14}(?:摄像头|摄像机|监控)$/u.test(text)&&!/所有|全部|和|再|开门|门禁|门锁|解锁|上传|录制|截图|分享|对讲|麦克风|开关|密码/.test(text)
    const shop=app==='taobao'||app==='eleme'
    const search=op==='search'&&shop&&desired===undefined
    const cart=op==='cart'&&shop&&text==='加入购物车'&&desired===undefined
    if(!lamp&&!search&&!cart&&!camera)fail('不支持该安卓应用操作。')
    return this.#serial(async()=>{
      authorize()
      await this.#ready()
      const {pkg}=await this.#target(app)
      await this.#allowTask(authorize)
      const result=await this.#send(['shell','am','instrument','-w','-e','content',Buffer.from(text).toString('base64url'),
        '-e','pkg',pkg,'-e','task',op==='lamp'?desired:op,'local.jarvis.phone/.Type'],{timeout:17_000})
      authorize()
      const match=camera?
        result.match(/\bJARVIS_INPUT=(cameraOpened|cameraPreview|cameraLoading|cameraSleep|cameraOffline|unknown|unavailable)\s*$/m):
        result.match(/\bJARVIS_INPUT=(ok|already|unknown|unavailable|typed|opened)\s*$/m)
      if(!match)fail('无法确认安卓操作结果，请先在手机画面中核对。',502)
      return match[1]
    })
  }
  // Fixed shortcuts only. Neither chat nor the touch controller can supply
  // their package names, labels, coordinates or instrumentation arguments.
  async shortcut(key,authorize){
    const door=key==='door'
    if((!door&&key!=='lights')||typeof authorize!=='function')fail('无效快捷操作。')
    return this.#serial(async()=>{
      authorize()
      await this.#ready()
      const {pkg}=await this.#target(door?'qinlin':'mihome')
      await this.#allowTask(authorize)
      if((await this.#display()).pkg!==pkg)fail('应用未处于前台，请先在安卓手机上查看。',409)
      authorize()
      const result=await this.#send(['shell','am','instrument','-w','-e','content',
        Buffer.from(door?'点击开门':'示例家庭').toString('base64url'),'-e','pkg',pkg,
        '-e','task',door?'unitDoor':'lightsOff','local.jarvis.phone/.Type'],{timeout:door?7000:25000})
      authorize()
      return result.match(/\bJARVIS_INPUT=(doorTapped|doorUnavailable|lightsOff|lightsAlready|lightsPartial|lightsHome|lightsUnavailable|lightsScroll|unknown)\s*$/m)?.[1]||'unknown'
    })
  }
  async #returnFromDoor(authorize){
    // Do not minimize a different app if a local user took over, or if the
    // launch failed. Only inspect package names, never the contents of a page.
    authorize()
    const {pkg}=await this.#display()
    if(pkg!==apps.find(app=>app.id==='qinlin').pkg)return {home:launchers.has(pkg)}
    authorize()
    await this.#send(['shell','input','keyevent',keys.home])
    // Activity transitions are asynchronous. Poll only the foreground, never
    // repeat a key press or an instrumentation request.
    for(const delay of [150,250,450]){
      await sleep(delay)
      authorize()
      if(launchers.has((await this.#display()).pkg))return {home:true}
    }
    return {home:false}
  }
  async action(body,authorize=()=>{},allowWindow=false,{protectedCheck=false,afterDoor=false}={}){
    const b=validate(body),queued=Date.now()
    const windowed=b.op==='startWindow'
    if(windowed&&allowWindow!==true)fail('仅 Mac 主窗口可以启动安卓虚拟机窗口。',403)
    return this.#serial(async()=>{
      authorize()
      if(Date.now()-queued>3000)fail('手机操作等待过久，请刷新后再试。',409)
      const state=await this.#probe()
      if(!state.installed)fail(state.message,409)
      const start=b.op==='start'||windowed
      if(start||b.op==='stop'){
        const reveal=windowed&&state.running
        if(reveal&&!this.#localApp())fail('安卓手机已启动，请先保存内容并手动关机，再从 Mac 启动安卓窗口。',409)
        if(reveal&&!state.verified)fail(state.message,409)
        if(!reveal&&start===state.running)return {message:state.message}
        if(!start&&!state.verified)fail('尚未核对虚拟手机身份，请稍后再关闭。',409)
        if(this.#exists(this.#marker)!==(this.#version==='16'))fail('安卓手机配置已更改，请退出并重新打开贾维斯。',409)
        authorize()
        await this.#exec('/bin/bash',[this.#script,windowed?'window':b.op],{timeout:15_000})
        if(reveal)return {message:'已请求显示 Mac 上的贾维斯安卓窗口。'}
        this.#startingUntil=start?Date.now()+60_000:0
        return {message:start?starting:'已请求关闭安卓虚拟手机。'}
      }
      if(!state.ready)fail(state.message,409)
      if(afterDoor&&b.op==='key'&&b.key==='home')return this.#returnFromDoor(authorize)
      // Chat navigation has no live preview. Check the foreground while
      // holding the phone queue, before dispatching a fixed gesture or key.
      if(protectedCheck)await this.#allowTask(authorize,true)
      const send=args=>{authorize();return this.#send(args)}
      if(b.op==='launch'){
        const {pkg,name}=await this.#target(b.app)
        // A launcher activity need not declare CATEGORY_DEFAULT. Resolve it
        // first and only use an explicit component of the selected package.
        const intent=['-a','android.intent.action.MAIN','-c','android.intent.category.LAUNCHER']
        const info=await send(['shell','cmd','package','resolve-activity','--brief','--user','0',...intent,'-p',pkg])
        const component=info.trim().split(/\r?\n/).at(-1)
        if(!component.startsWith(pkg+'/')||!/^\.?[A-Za-z_][A-Za-z0-9_]*(?:\.[A-Za-z_][A-Za-z0-9_]*)*$/.test(component.slice(pkg.length+1)))
          fail('未能识别'+name+'的启动页面，请在手机中检查应用。',409)
        authorize()
        const result=await this.#send(['shell','am','start','-W','--user','0',...intent,'-n',component],{timeout:15000})
        if(/Error|Exception|unable to resolve/i.test(result)||!/^Status: ok\s*$/m.test(result))
          fail('未能打开'+name+'，请在手机中检查应用。',502)
        authorize()
        const front=await this.#display()
        if(front.pkg!==pkg)return {message:'请在安卓手机画面中核对'+name+'的启动状态和系统提示。',halt:true}
        return {message:'安卓手机已打开'+name+'。'}
      }
      if(b.op==='key')await send(['shell','input','keyevent',keys[b.key]])
      else if(b.op==='text')await inputText(b.text,send)
      else{
        const {w,h}=await this.#display()
        const point=(x,y)=>[String(Math.round(x*(w-1))),String(Math.round(y*(h-1)))]
        const args=['shell','input',b.op==='longpress'?'swipe':b.op,...point(b.x,b.y)]
        if(b.op==='longpress')args.push(...point(b.x,b.y),'700')
        if(b.op==='swipe')args.push(...point(b.toX,b.toY),'320')
        await send(args)
      }
      return {message:'操作已发送，请查看手机画面。'}
    })
  }
}
