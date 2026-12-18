import {execFile} from 'node:child_process'
import {isAbsolute,join} from 'node:path'
import {setTimeout as wait} from 'node:timers/promises'
import {promisify} from 'node:util'

const run=promisify(execFile)
const fail=(message,status)=>{throw Object.assign(Error(message),{status})}
const options=timeout=>({cwd:'/',shell:false,timeout,killSignal:'SIGKILL',encoding:'utf8',
  maxBuffer:4096,env:{PATH:'/usr/bin:/bin:/usr/sbin:/sbin',LANG:'C'}})

// Only the signed local helper can supply display IDs and their sleep states.
// IDs stay on the Mac. A missing display, an error or a partial report must
// never be interpreted as "all asleep".
function parseReport(value){
  if(typeof value!=='string'||value.length>512)return null
  const report=value.replace(/\r?\n$/,'')
  if(!/^[1-9]\d{0,9}:(?:on|off)(?:,[1-9]\d{0,9}:(?:on|off)){0,31}$/.test(report))return null
  const ids=report.split(',').map(pair=>Number(pair.split(':')[0]))
  if(ids.some((id,i)=>id>0xffffffff||i>0&&id<=ids[i-1]))return null
  return {report,ids:ids.join(','),awake:report.includes(':on')}
}

// One instance shared by all approved callers. Never queue toggles: a
// duplicate delayed click could otherwise undo the first one.
export class DisplayPower {
  #busy=false
  #next=-Infinity
  #probe; #exec; #platform; #sleep; #now
  constructor({root,executor=run,platform=process.platform,sleep=wait,now=()=>performance.now()}={}){
    if(typeof root!=='string'||!isAbsolute(root))throw TypeError('显示器服务需要绝对路径。')
    this.#probe=root.endsWith('.app/Contents/Resources/service')?
      join(root,'../../Helpers/DisplayState'):join(root,'build/DisplayState')
    this.#exec=executor;this.#platform=platform;this.#sleep=sleep;this.#now=now
  }
  async #read(){
    try{return parseReport((await this.#exec(this.#probe,[],options(1200))).stdout)}
    catch{return null}
  }
  async toggle(check){
    if(typeof check!=='function')fail('无法核对屏幕操作权限。',403)
    const authorize=()=>{
      const result=check()
      if(typeof result?.then==='function'){
        // Rechecks must be synchronous. Do not let a misconfigured async
        // check turn a denied action into an unhandled rejection.
        Promise.resolve(result).catch(()=>{})
        fail('未能确认屏幕操作权限。',403)
      }
      if(result===false)fail('未能确认屏幕操作权限。',403)
    }
    authorize()
    if(this.#platform!=='darwin')fail('开关屏幕仅适用于 Mac 主机。',503)
    if(this.#busy||this.#now()<this.#next)fail('屏幕正在切换，请稍后再试。',429)
    this.#busy=true
    let attempted=false
    try{
      const before=await this.#read()
      authorize()
      if(!before)fail('无法读取 Mac mini 的显示器状态，未切换屏幕。请检查显示器连接。',409)
      await this.#sleep(100)
      authorize()
      const stable=await this.#read()
      authorize()
      if(stable?.report!==before.report)fail('显示器状态正在变化，未切换屏幕。请稍后再试。',409)
      // These are display sleep and brief user-activity assertions only.
      // Neither sends input, unlocks macOS nor edits the system sleep policy.
      attempted=true
      try{
        if(before.awake)await this.#exec('/usr/bin/pmset',['displaysleepnow'],options(2500))
        else await this.#exec('/usr/bin/caffeinate',['-u','-t','1'],options(2500))
      }catch{
        authorize()
        fail('无法确认 Mac 是否执行了屏幕操作。请先核对显示器，避免重复切换。',502)
      }
      // A display can take a moment to settle. Only retry the read. A
      // successful process exit alone is not proof of a state change.
      const until=this.#now()+4200
      for(const delay of [280,420,650,900,1200]){
        authorize()
        await this.#sleep(delay)
        authorize()
        if(this.#now()>until)break
        const after=await this.#read()
        authorize()
        if(!after)continue
        if(after.ids!==before.ids)break
        if(after.awake!==before.awake)
          return {text:before.awake?'Mac mini 显示器已熄屏。':'Mac mini 显示器已点亮。'}
      }
      fail('屏幕切换请求已发出，暂时无法核实结果。请先查看 Mac mini 显示器。',409)
    }finally{
      if(attempted)this.#next=this.#now()+1800
      this.#busy=false
    }
  }
}
