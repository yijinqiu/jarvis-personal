import {execFile,spawn} from 'node:child_process'
import {accessSync,constants} from 'node:fs'
import {promisify} from 'node:util'

const target='http://127.0.0.1:47833'
const locations=['/Applications/Tailscale.app/Contents/MacOS/Tailscale','/opt/homebrew/bin/tailscale','/usr/local/bin/tailscale']
const defaults={
  executable:()=>locations.find(file=>{try{accessSync(file,constants.X_OK);return true}catch{return false}}),
  run:promisify(execFile),spawn,lifecycle:process,setTimeout,clearTimeout
}
class TailnetError extends Error {
  constructor(message,status=503){super(message);this.status=status}
}
export const tailnetEnabled=(env,macWindow=false)=>env?.JARVIS_TAILSCALE==='1'||
  (macWindow===true&&env?.JARVIS_TAILSCALE===undefined)
const cancelled=()=>new TailnetError('本次专网连接已取消。',409)

// Serve configurations may include nested foreground sessions or other
// virtual hosts. Never replace a listener or inherit a public Funnel rule.
function occupied(config){
  const pending=[config]
  while(pending.length){
    const item=pending.pop()
    if(!item||typeof item!=='object')continue
    for(const [key,value] of Object.entries(item)){
      if(/(?:^|:)8443$/.test(key))return true
      if(value&&typeof value==='object')pending.push(value)
    }
  }
  return false
}
function address(status){
  if(status?.BackendState==='Stopped')
    throw new TailnetError('请先在 Mac 菜单栏连接 Tailscale，再点「开启专网访问」。')
  const raw=status?.Self?.DNSName
  const host=typeof raw==='string'?raw.toLowerCase().replace(/\.$/,''):''
  if(status?.BackendState!=='Running'||!/^([a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.){2}ts\.net$/.test(host))
    throw new TailnetError('请在 Mac 上登录并连接 Tailscale，确认已开启 MagicDNS。')
  return 'https://'+host+':8443'
}

// No CLI probes, listener or restore-on-launch. The switch only opens
// the private route after an explicit local request.
export class Tailnet {
  #server; #publish; #io; #active=null; #closed=false
  constructor({server,setOrigin},dependencies={}){
    this.#server=server;this.#publish=setOrigin;this.#io={...defaults,...dependencies}
  }
  async network(enable){
    if(typeof enable!=='boolean')throw new TailnetError('请选择开启或关闭专网。',400)
    if(!enable){await this.#stop(this.#active);return {origin:''}}
    if(this.#closed||this.#active||this.#server.listening)
      throw new TailnetError('专网已开启或正在切换，请刷新后再操作。',409)
    const r={control:new AbortController()}
    this.#active=r
    try{
      const cli=this.#io.executable()
      if(!cli)throw new TailnetError('请先在 Mac 上安装带命令行工具的 Tailscale 并登录。')
      const env={PATH:'/usr/bin:/bin:/usr/sbin:/sbin',LANG:'C',LC_ALL:'C',TAILSCALE_BE_CLI:'1'}
      if(process.env.HOME)env.HOME=process.env.HOME
      const read=async args=>{
        if(r.control.signal.aborted)throw cancelled()
        const {stdout}=await this.#io.run(cli,args,{env,shell:false,timeout:5000,encoding:'utf8',
          maxBuffer:8*1024*1024,signal:r.control.signal})
        if(r.control.signal.aborted)throw cancelled()
        return JSON.parse(stdout)
      }
      const origin=address(await read(['status','--json']))
      const config=await read(['serve','status','--json'])
      if(r.control.signal.aborted)throw cancelled()
      if(config!==null&&(typeof config!=='object'||Array.isArray(config)))throw Error()
      if(occupied(config))throw new TailnetError('Tailscale 的 8443 端口已有配置，已保留原服务。',409)
      r.binding=this.#listen()
      await r.binding
      if(r.control.signal.aborted)throw cancelled()
      await this.#serve(r,cli,env,origin)
      if(r.control.signal.aborted)throw cancelled()
      if(r.done)throw new TailnetError('专网连接已关闭，请检查 Tailscale 后重试。')
      this.#publish(origin)
      r.published=true
      return {origin}
    }catch(error){
      const stopped=r.control.signal.aborted
      await this.#stop(r)
      if(stopped)throw cancelled()
      if(error instanceof TailnetError)throw error
      // CLI diagnostics can contain device names, account data and URLs.
      throw new TailnetError('无法读取 Tailscale 状态，请检查登录、连接和 Serve 配置。')
    }
  }
  #listen(){
    return new Promise((resolve,reject)=>{
      const failed=()=>reject(new TailnetError('无法开启专网入口，请检查本机端口 47833。'))
      this.#server.once('error',failed)
      try{
        this.#server.listen(47833,'127.0.0.1',()=>{this.#server.off('error',failed);resolve()})
      }catch{this.#server.off('error',failed);failed()}
    })
  }
  #serve(r,cli,env,origin){
    return new Promise((resolve,reject)=>{
      const child=r.child=this.#io.spawn(cli,['serve','--https=8443',target],
        {env,stdio:['ignore','pipe','pipe'],shell:false,detached:false})
      const finish=Promise.withResolvers()
      r.exited=finish.promise
      const failure=()=>reject(new TailnetError('专网连接未建立，请在 Mac 上检查 Tailscale 和 HTTPS 授权。'))
      r.onExit=()=>{if(!r.done)child.kill('SIGKILL')}
      this.#io.lifecycle.once('exit',r.onExit)
      child.once('error',failure)
      child.once('close',()=>{
        r.done=true
        this.#io.lifecycle.off('exit',r.onExit)
        finish.resolve()
        failure()
        if(r.published)this.#stop(r)
      })
      r.control.signal.addEventListener('abort',()=>reject(cancelled()),{once:true})
      r.timer=this.#io.setTimeout(()=>reject(new TailnetError('等待专网超时，请手动确认 Tailscale HTTPS 和 Serve 授权后重试。')),45000)
      for(const stream of [child.stdout,child.stderr]){
        let buffer=''
        stream.on('data',chunk=>{
          if(r.done||r.control.signal.aborted||r.published)return
          buffer=(buffer+chunk.toString()).slice(-8192)
          if(buffer.includes('https://login.tailscale.com/')){
            reject(new TailnetError('请在 Tailscale 管理控制台手动确认 HTTPS 和 Serve 授权，再开启专网。'))
            return
          }
          // Require the exact hostname and port reported by this foreground
          // Serve process, not a URL embedded in an error or consent prompt.
          const lines=buffer.split(/[\r\n]/)
          buffer=lines.pop()
          for(const line of lines){
            const match=line.trim().replace(/\s+\(tailnet only\)$/i,'')
            if(match===origin||match===origin+'/'){
              this.#io.clearTimeout(r.timer)
              resolve()
              return
            }
          }
        })
      }
    })
  }
  #stop(r){
    if(!r)return
    if(r.stopping)return r.stopping
    const done=Promise.withResolvers()
    r.stopping=done.promise
    r.control.abort()
    if(r.published){r.published=false;this.#publish('')}
    this.#io.clearTimeout(r.timer)
    const waits=[]
    if(r.binding)waits.push(r.binding.then(()=>new Promise(resolve=>{
      this.#server.close(resolve)
      this.#server.closeAllConnections()
    })))
    if(r.child&&!r.done){
      // SIGINT relinquishes our foreground Serve session. Never reset Serve,
      // stop the Tailscale daemon or send signals to another process.
      const force=this.#io.setTimeout(r.onExit,800)
      waits.push(r.exited.finally(()=>this.#io.clearTimeout(force)))
      r.child.kill('SIGINT')
    }
    Promise.allSettled(waits).then(()=>{
      if(this.#active===r)this.#active=null
      done.resolve()
    })
    return done.promise
  }
  close(){this.#closed=true;return this.#stop(this.#active)}
}
