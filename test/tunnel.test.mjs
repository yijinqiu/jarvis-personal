import test from 'node:test'
import assert from 'node:assert/strict'
import {EventEmitter} from 'node:events'
import {PassThrough} from 'node:stream'
import {readFileSync} from 'node:fs'
import {Tunnel} from '../server/tunnel.mjs'

// The only real file read is this project's non-secret SSH template.
// No real spawn, socket, DNS, key, known_hosts, timer or lifecycle is used.
const template=readFileSync(new URL('../relay/ssh-client.conf',import.meta.url),'utf8')
function fixture(t){
  const timers=new Map(),files=new Map(),calls=[],children=[],lifecycle=new EventEmitter()
  let now=0,id=0,config=template
  const state='/mock/app state',root='/mock/application'
  function stat(kind,mode,extra={}){
    return {uid:501,mode,size:100,isFile:()=>kind==='file',isDirectory:()=>kind==='directory',
      isSymbolicLink:()=>false,...extra}
  }
  files.set(state+'/relay',stat('directory',0o700))
  for(const name of ['id_ed25519','known_hosts'])files.set(state+'/relay/'+name,stat('file',0o600))
  files.set(root+'/relay/ssh-client.conf',stat('file',0o644))
  const deps={uid:()=>501,now:()=>now,lifecycle,
    lstat(path){assert.ok(path.startsWith('/mock/'));if(!files.has(path))throw Error('missing');return files.get(path)},
    readFile(path){assert.equal(path,root+'/relay/ssh-client.conf','must never read secret files');return config},
    setTimeout(fn,ms){const timer={id:++id,at:now+ms,fn,unref(){}};timers.set(timer.id,timer);return timer},
    clearTimeout(timer){timers.delete(timer?.id)},
    spawn(binary,args,options){
      const child=new EventEmitter()
      child.stderr=new PassThrough();child.pid=100+children.length;child.signals=[];child.autoClose=true
      child.kill=signal=>{child.signals.push(signal);if(child.autoClose)child.emit('close',null,signal);return true}
      calls.push({binary,args,options});children.push(child);return child
    }
  }
  const tunnel=new Tunnel({state,root},deps)
  async function advance(ms){
    const until=now+ms
    while(true){
      const timer=[...timers.values()].filter(timer=>timer.at<=until).sort((a,b)=>a.at-b.at)[0]
      if(!timer)break
      now=timer.at;timers.delete(timer.id);timer.fn();await Promise.resolve()
    }
    now=until;await Promise.resolve()
  }
  function ack(child=children.at(-1)){
    child.stderr.write('debug1: remote forward success for: listen 127.0.0.1:14784, connect 127.0.0.1:47834\r\n')
  }
  t.after(async()=>{for(const child of children)child.autoClose=true;await tunnel.stop();assert.equal(timers.size,0)})
  return {tunnel,files,calls,children,timers,lifecycle,advance,ack,state,root,
    config(value){config=value},stat}
}

test('construction and status do not start anything; strict metadata and packaged config are required',async t=>{
  const f=fixture(t)
  assert.deepEqual(f.tunnel.status(),{configured:true,phase:'idle'})
  assert.equal(f.calls.length,0)
  assert.equal(f.lifecycle.listenerCount('exit'),0)
  f.files.get(f.state+'/relay/id_ed25519').mode=0o644
  assert.deepEqual(f.tunnel.status(),{configured:false,phase:'unconfigured'})
  await assert.rejects(f.tunnel.start(),error=>error.status===503&&!error.message.includes('/mock'))
  f.files.get(f.state+'/relay/id_ed25519').mode=0o600
  f.files.get(f.state+'/relay/known_hosts').isSymbolicLink=()=>true
  assert.equal(f.tunnel.status().configured,false)
  assert.equal(f.calls.length,0)
})

test('changed forwarding, extra identities, includes, exec and relaxed verification are rejected',async t=>{
  const f=fixture(t)
  for(const text of [template.replace('127.0.0.1:47834','127.0.0.1:47832'),
    template.replace('StrictHostKeyChecking yes','StrictHostKeyChecking no'),
    template+'\nInclude /mock/other\n',template+'\nDynamicForward 1080\n',
    template+'\nIdentityFile /mock/another-key\n',template+'\nMatch exec true\n']){
    f.config(text)
    assert.equal(f.tunnel.status().configured,false)
    await assert.rejects(f.tunnel.start())
  }
  assert.equal(f.calls.length,0)
})

test('start is explicit and idempotent, with fixed SSH target, no shell/agent/daemon/askpass environment',async t=>{
  const f=fixture(t)
  assert.deepEqual(await f.tunnel.start(),{configured:true,phase:'connecting'})
  await f.tunnel.start()
  assert.equal(f.calls.length,1)
  const {binary,args,options}=f.calls[0]
  assert.equal(binary,'/usr/bin/ssh')
  for(const value of ['HostName=relay.example.com','User=jarvis-tunnel','BatchMode=yes','ForkAfterAuthentication=no',
    'ControlPersist=no',`UserKnownHostsFile="${f.state}/relay/known_hosts"`,f.state+'/relay/id_ed25519',f.root+'/relay/ssh-client.conf'])assert.ok(args.includes(value),value)
  assert.equal(args.at(-1),'jarvis-relay')
  assert.ok(!args.includes('-f')&&!args.includes('-D')&&!args.includes('-L'))
  assert.equal(options.shell,false);assert.equal(options.detached,false)
  assert.deepEqual(options.stdio,['ignore','ignore','pipe'])
  assert.equal(options.env.SSH_ASKPASS_REQUIRE,'never')
  assert.equal(options.env.SSH_AUTH_SOCK,undefined)
  assert.equal(f.lifecycle.listenerCount('exit'),1)
})

test('only the exact forwarding acknowledgement changes status; stderr remains private and bounded',async t=>{
  const f=fixture(t);await f.tunnel.start()
  const child=f.children[0]
  child.stderr.write('Connection established.\nAuthenticated to relay.example.com.\n')
  child.stderr.write('debug1: remote forward success for: listen 0.0.0.0:14784, connect 127.0.0.1:47834\n')
  child.stderr.write('sensitive fixture not for UI '.repeat(1000)+'\n')
  assert.equal(f.tunnel.status().phase,'connecting')
  child.stderr.write('debug1: remote forward success for: listen 127.0.0.1:14784, ')
  child.stderr.write('connect 127.0.0.1:47834\n')
  assert.deepEqual(f.tunnel.status(),{configured:true,phase:'forwarding'})
  assert.equal(JSON.stringify(f.tunnel.status()).includes('sensitive'),false)
  await f.advance(40000)
  assert.equal(f.children.length,1)
  assert.deepEqual(child.signals,[])
})

test('startup timeout terminates then retries with backoff; stop cancels retries',async t=>{
  const f=fixture(t);await f.tunnel.start()
  await f.advance(30000)
  assert.deepEqual(f.children[0].signals,['SIGTERM'])
  assert.equal(f.tunnel.status().phase,'retrying')
  await f.advance(999);assert.equal(f.children.length,1)
  await f.advance(1);assert.equal(f.children.length,2)
  f.children[1].emit('close',255,null)
  await f.advance(1999);assert.equal(f.children.length,2)
  await f.advance(1);assert.equal(f.children.length,3)
  f.children[2].emit('close',255,null)
  await f.tunnel.stop();await f.advance(120000)
  assert.equal(f.children.length,3)
  assert.equal(f.tunnel.status().phase,'idle')
})

test('forwarded connection loss retries; stale output cannot revive a stopped generation',async t=>{
  const f=fixture(t);await f.tunnel.start();f.ack()
  const previous=f.children[0]
  previous.emit('close',255,null)
  assert.equal(f.tunnel.status().phase,'retrying')
  await f.advance(1000)
  assert.equal(f.children.length,2)
  previous.stderr.write('debug1: remote forward success for: listen 127.0.0.1:14784, connect 127.0.0.1:47834\n')
  assert.equal(f.tunnel.status().phase,'connecting')
  await f.tunnel.stop();f.ack(f.children[1]);await f.advance(60000)
  assert.equal(f.tunnel.status().phase,'idle')
  assert.equal(f.lifecycle.listenerCount('exit'),0)
})

test('host-key and authentication failures stop instead of silently changing trust or repeatedly prompting',async t=>{
  const f=fixture(t)
  for(const [message,phase] of [['Host key verification failed.','verification-failed'],
    ['@ WARNING: REMOTE HOST IDENTIFICATION HAS CHANGED! @','verification-failed'],
    ['jarvis-tunnel@relay.example.com: Permission denied (publickey).','authentication-failed']]){
    await f.tunnel.start()
    f.children.at(-1).stderr.write(message+'\n')
    assert.equal(f.tunnel.status().phase,phase)
    const count=f.children.length
    await f.advance(120000)
    assert.equal(f.children.length,count)
    await f.tunnel.stop()
  }
})

test('stop escalates only its child, and rapid stop/start waits for the previous child to close',async t=>{
  const f=fixture(t);await f.tunnel.start()
  const old=f.children[0];old.autoClose=false
  const stopping=f.tunnel.stop()
  assert.equal(f.tunnel.status().phase,'stopping')
  const restarting=f.tunnel.start()
  assert.equal(f.children.length,1)
  await f.advance(1500)
  assert.deepEqual(old.signals,['SIGTERM','SIGKILL'])
  old.emit('close',null,'SIGKILL')
  await stopping;await restarting
  assert.equal(f.children.length,2)
  assert.equal(f.tunnel.status().phase,'connecting')
})

test('a later stop cancels a pending restart and process exit kills only the owned child',async t=>{
  const f=fixture(t);await f.tunnel.start()
  const old=f.children[0];old.autoClose=false
  const first=f.tunnel.stop(),restart=f.tunnel.start(),last=f.tunnel.stop()
  old.emit('close',0,null)
  await Promise.all([first,restart,last]);await f.advance(120000)
  assert.equal(f.children.length,1)
  assert.equal(f.tunnel.status().phase,'idle')
  await f.tunnel.start()
  const owned=f.children.at(-1)
  f.lifecycle.emit('exit',0)
  assert.deepEqual(owned.signals,['SIGKILL'])
  await f.advance(120000)
  assert.equal(f.children.length,2)
})

test('spawn errors are surfaced without retaining private error text or leaving timers',async t=>{
  const f=fixture(t);await f.tunnel.start()
  const child=f.children[0];child.pid=undefined
  child.emit('error',new Error('sensitive fixture path'))
  assert.deepEqual(f.tunnel.status(),{configured:true,phase:'failed'})
  assert.equal(f.timers.size,0)
  await f.advance(120000);assert.equal(f.children.length,1)
})
