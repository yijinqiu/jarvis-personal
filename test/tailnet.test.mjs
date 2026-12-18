import test from 'node:test'
import assert from 'node:assert/strict'
import {EventEmitter} from 'node:events'
import {Tailnet,tailnetEnabled} from '../server/tailnet.mjs'

// No real CLI, sockets, Tailscale configuration, browser or process signals.
const executable='/mock/tailscale'
const origin='https://studio.tail-test.ts.net:8443'
const running={BackendState:'Running',Self:{DNSName:'Studio.Tail-Test.ts.net.'}}
const tick=()=>new Promise(resolve=>setImmediate(resolve))
function fixture({installed=true,status=running,config={},busy=false,stuck=false,run}={}){
  const server=new EventEmitter(),lifecycle=new EventEmitter()
  const calls=[],children=[],origins=[],binds=[],timers=new Map()
  let probes=0
  server.listening=false;server.closed=0;server.drained=0
  server.listen=(port,ip,ready)=>{
    binds.push([port,ip])
    if(busy){server.emit('error',Error('occupied'));return}
    server.listening=true;ready()
  }
  server.close=callback=>{server.closed++;server.listening=false;callback()}
  server.closeAllConnections=()=>server.drained++
  const io={
    lifecycle,
    executable:()=>{probes++;return installed?executable:undefined},
    run:async(file,args,opts)=>{
      calls.push({file,args,opts})
      if(run)return run(args,opts)
      return {stdout:JSON.stringify(args[0]==='status'?status:config)}
    },
    spawn:(file,args,opts)=>{
      calls.push({file,args,opts})
      const child=new EventEmitter()
      child.stdout=new EventEmitter();child.stderr=new EventEmitter();child.signals=[]
      child.kill=signal=>{
        child.signals.push(signal)
        if(!stuck||signal==='SIGKILL')child.emit('close',null,signal)
        return true
      }
      children.push(child)
      return child
    },
    setTimeout(fn,ms){timers.set(fn,ms);return fn},
    clearTimeout(fn){timers.delete(fn)}
  }
  const service=new Tailnet({server,setOrigin:value=>origins.push(value)},io)
  const fire=ms=>{
    const entry=[...timers].find(([,time])=>time===ms)
    assert.ok(entry,'missing timer '+ms)
    timers.delete(entry[0]);entry[0]()
  }
  return {service,server,probes:()=>probes,calls,children,binds,origins,lifecycle,timers,fire}
}
function ready(child){child.stdout.emit('data',origin+'/\n')}

test('Mac 主窗口默认提供专网开关，开发服务需显式启用，空闲时不访问 CLI 或监听端口',async()=>{
  for(const value of [undefined,null,'','true','yes',1,'01',' 1','0'])
    assert.equal(tailnetEnabled({JARVIS_TAILSCALE:value}),false)
  assert.equal(tailnetEnabled({JARVIS_TAILSCALE:'1'}),true)
  assert.equal(tailnetEnabled({},true),true)
  assert.equal(tailnetEnabled({JARVIS_TAILSCALE:'0'},true),false)
  assert.equal(tailnetEnabled({JARVIS_TAILSCALE:'1'},true),true)
  const f=fixture()
  for(const value of ['true',1,{},undefined])await assert.rejects(f.service.network(value),{status:400})
  assert.deepEqual(await f.service.network(false),{origin:''})
  await f.service.close()
  await assert.rejects(f.service.network(true),{status:409})
  assert.equal(f.probes(),0);assert.equal(f.binds.length,0);assert.equal(f.calls.length,0)
})

test('专网客户端停止时只提示连接，不代为启动 VPN 或 Serve',async()=>{
  const f=fixture({status:{BackendState:'Stopped'}})
  await assert.rejects(f.service.network(true),/连接 Tailscale/)
  assert.deepEqual(f.calls.map(c=>c.args),[['status','--json']])
  assert.equal(f.children.length,0)
  assert.equal(f.binds.length,0)
})

test('前台 Serve 只绑定私网入口，等待完整地址后发布，关闭只终止所属进程',async()=>{
  const f=fixture({config:{TCP:{443:{HTTPS:true}}}})
  const opening=f.service.network(true)
  await assert.rejects(f.service.network(true),{status:409})
  await tick()
  assert.deepEqual(f.calls.map(c=>c.args),[
    ['status','--json'],['serve','status','--json'],['serve','--https=8443','http://127.0.0.1:47833']
  ])
  for(const call of f.calls){
    assert.equal(call.file,executable);assert.equal(call.opts.shell,false)
    assert.equal(call.opts.env.TAILSCALE_BE_CLI,'1')
  }
  assert.equal(f.calls[2].opts.detached,false)
  assert.deepEqual(f.binds,[[47833,'127.0.0.1']])
  const child=f.children[0]
  child.stderr.emit('data','error '+origin+'\n'+origin)
  await tick()
  assert.deepEqual(f.origins,[])
  child.stderr.emit('data','0/\n')
  child.stdout.emit('data','Available within your tailnet:\n\nhttps://studio.')
  child.stdout.emit('data','tail-test.ts.net:8443/\n|-- proxy http://127.0.0.1:47833\n')
  assert.deepEqual(await opening,{origin})
  assert.deepEqual(f.origins,[origin])
  assert.equal(f.timers.size,0)
  assert.deepEqual(await f.service.network(false),{origin:''})
  await f.service.network(false)
  assert.deepEqual(child.signals,['SIGINT'])
  assert.deepEqual(f.origins,[origin,''])
  assert.equal(f.server.closed,1);assert.equal(f.server.drained,1);assert.equal(f.server.listening,false)
  assert.equal(f.calls.length,3);assert.equal(f.lifecycle.listenerCount('exit'),0)
})

test('HTTPS、其他主机、前台会话及 Funnel 已使用 8443 时保留现有服务',async()=>{
  for(const config of [
    {TCP:{8443:{HTTPS:true}}},{Web:{'other.example.ts.net:8443':{}}},
    {Foreground:{run:{TCP:{8443:{}}}}},{AllowFunnel:{'studio.tail-test.ts.net:8443':true}}
  ]){
    const f=fixture({config})
    await assert.rejects(f.service.network(true),{status:409})
    assert.equal(f.children.length,0);assert.equal(f.binds.length,0)
    assert.deepEqual(f.calls.map(c=>c.args),[['status','--json'],['serve','status','--json']])
  }
})

test('未安装、未登录、错误域名和不可读配置均不启动，不泄漏 CLI 诊断',async()=>{
  for(const options of [
    {installed:false},{status:{...running,BackendState:'Stopped'}},
    ...['bad.example.com','example.ts.net','bad.example.ts.net.evil','bad:user@test.example.ts.net','-bad.test.ts.net'].map(DNSName=>({status:{...running,Self:{DNSName}}})),
    {config:[]},{config:'secret'},{run:()=>{throw Error('secret CLI output')}}
  ]){
    const f=fixture(options)
    await assert.rejects(f.service.network(true),error=>error.status===503&&!error.message.includes('secret'))
    assert.equal(f.children.length,0);assert.equal(f.binds.length,0);assert.deepEqual(f.origins,[])
  }
})

test('本机端口占用不终止原监听，不启动 Serve',async()=>{
  const f=fixture({busy:true})
  await assert.rejects(f.service.network(true),/47833/)
  assert.equal(f.children.length,0);assert.equal(f.server.closed,0)
  f.server.listening=true
  await assert.rejects(f.service.network(true),{status:409})
  await f.service.close()
  assert.equal(f.server.closed,0)
})

test('需要授权、启动超时或进程异常均收起回环入口，无自动弹窗或重试',async()=>{
  for(const reason of ['consent','timeout','close','error','early-close']){
    const f=fixture({config:null})
    const opening=f.service.network(true)
    await tick()
    const child=f.children[0]
    if(reason==='consent')child.stderr.emit('data','https://login.tailscale.com/f/serve?secret=123\n')
    if(reason==='timeout')f.fire(45000)
    if(reason==='error')child.emit('error',Error('secret raw error'))
    if(reason==='early-close')ready(child)
    if(reason.endsWith('close'))child.emit('close',1)
    await assert.rejects(opening,error=>error.status===503&&!error.message.includes('secret'))
    assert.equal(f.server.closed,1);assert.deepEqual(f.origins,[])
    assert.equal(f.timers.size,0);assert.equal(f.calls.length,3)
    assert.equal(f.lifecycle.listenerCount('exit'),0)
  }
})

test('查询中停用会取消当前查询，就绪前停用会关闭前台进程',async()=>{
  const first=fixture({run:(_,opts)=>new Promise((_,reject)=>{
    opts.signal.addEventListener('abort',()=>reject(Error('aborted')))
  })})
  const pending=first.service.network(true)
  await first.service.network(false)
  await assert.rejects(pending,{status:409})
  assert.equal(first.children.length,0);assert.equal(first.binds.length,0)
  const next=fixture()
  const start=next.service.network(true)
  await tick()
  await next.service.network(false)
  await assert.rejects(start,{status:409})
  ready(next.children[0])
  assert.deepEqual(next.origins,[]);assert.equal(next.server.listening,false)
})

test('异常退出立即撤销专网来源，可手动重新开启，退出时清理不响应的自有进程',async()=>{
  const f=fixture({stuck:true})
  const first=f.service.network(true)
  await tick();ready(f.children[0]);await first
  f.children[0].emit('close',1)
  await tick()
  assert.deepEqual(f.origins,[origin,''])
  assert.equal(f.server.listening,false);assert.equal(f.children.length,1)
  const second=f.service.network(true)
  await tick();ready(f.children[1]);await second
  const closing=f.service.close()
  f.fire(800);await closing
  assert.deepEqual(f.origins,[origin,'',origin,''])
  assert.deepEqual(f.children[0].signals,[])
  assert.deepEqual(f.children[1].signals,['SIGINT','SIGKILL'])
  assert.equal(f.server.closed,2);assert.equal(f.timers.size,0)
})
