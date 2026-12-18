import {execFile} from 'node:child_process'
import {existsSync,mkdirSync,unlinkSync} from 'node:fs'
import {homedir} from 'node:os'
import {join,dirname} from 'node:path'
import {createServer,createConnection} from 'node:net'
import {discoverProjects} from './project-catalog.mjs'
import {createApp} from './app.mjs'
import {Tunnel} from './tunnel.mjs'
import {relayProbe} from './relay-probe.mjs'
import {Tailnet,tailnetEnabled} from './tailnet.mjs'
import {Desktop} from './desktop.mjs'
import {Codex} from './codex.mjs'

process.umask(0o077)
const root=dirname(import.meta.dirname)
const home=homedir()
const state=join(home,'Library/Application Support/JarvisControl')
const adminOrigin='http://127.0.0.1:47832'
const socket=join(state,'control.sock')
const binary=join(root,'build/Jarvis.noindex/JarvisHost.app/Contents/MacOS/JarvisHost')
const desktop=new Desktop(binary)
const quiet=process.argv.includes('--no-open')
const macWindow=process.argv.includes('--mac-ui')&&!process.stdout.isTTY
const headless=process.argv.includes('--no-host')
mkdirSync(state,{recursive:true,mode:0o700})
const scratch=join(home,'Documents','贾维斯工作区')
if(!existsSync(scratch))mkdirSync(scratch,{recursive:true})
const discover=authorized=>discoverProjects({home,root,codexHome:process.env.CODEX_HOME||join(home,'.codex'),authorized})

let app
function launch(){
  const link=adminOrigin+'/#host='+app.access.issue(true)
  if(macWindow){process.stdout.write(link+'\n');return}
  execFile('/usr/bin/open',[link],e=>{if(e)console.error('请在 Mac 上使用默认浏览器打开贾维斯')})
}
async function start(){
  const tunnelService=new Tunnel({state,root,probe:signal=>relayProbe(app.relay)(signal)})
  // The signed Mac app offers a local, opt-in switch. Never start the VPN
  // or Serve at launch. Development and headless modes retain the env flag.
  const allowTailnet=tailnetEnabled(process.env,macWindow)
  let tailnet
  app=createApp({state,root,discover,desktop,makeCodex:roots=>new Codex({roots}),adminOrigin,
    tunnel:tunnelService,relayOnly:!allowTailnet,
    network:allowTailnet?enable=>tailnet.network(enable):undefined})
  if(allowTailnet)tailnet=new Tailnet({server:app.remote,setOrigin:origin=>app.setOrigin(origin)})
  for(const [s,port] of [[app.local,47832]])await new Promise((resolve,reject)=>{
    s.once('error',reject)
    s.listen(port,'127.0.0.1',resolve)
  })
  if(existsSync(socket))unlinkSync(socket)
  const control=createServer(sock=>{sock.on('error',()=>{});sock.once('data',b=>{
    if(b.toString()==='open')launch()
    sock.end()
  })})
  control.listen(socket)
  if(!headless){
    if(macWindow&&process.argv.includes('--remote-core'))desktop.attach(process.stdin,process.stdout,'贾维斯远控')
    else desktop.start()
  }
  if(!macWindow){
    console.log('贾维斯已在本机启动。关闭此窗口或按 Control + C 可停止服务。')
    console.log(adminOrigin)
  }
  if(macWindow&&app.access.state.relayEnabled===true&&tunnelService.status().configured){
    try{await app.relaySwitch(true)}catch{console.error('中继启动失败，请在主窗口检查设置。')}
  }
  if(!quiet)launch()
  function stop(){
    tailnet?.close()
    control.close()
    app.local.close()
    app.close()
    setTimeout(()=>process.exit(),1200).unref()
  }
  process.once('SIGTERM',stop); process.once('SIGINT',stop);process.once('SIGHUP',stop)
  if(macWindow){process.stdin.once('end',stop);process.stdin.resume()}
}
const probe=createConnection(socket)
probe.once('connect',()=>{console.log('已连接本机正在运行的贾维斯');probe.end(quiet?'check':'open')})
probe.once('error',e=>{
  if(!['ECONNREFUSED','ENOENT'].includes(e.code))throw e
  start().catch(err=>{console.error('启动失败',err.message);process.exit(1)})
})
