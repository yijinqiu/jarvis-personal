import test from 'node:test'
import assert from 'node:assert/strict'
import {EventEmitter} from 'node:events'
import {Desktop} from '../server/desktop.mjs'

// The upstream proxy accepts every write immediately. Only the simulated
// browser can tell the sender that the last hop has stopped making progress.
function link(t,{url='/jarvis/stream',quality=1,receipts=true}={}){
  const timers=new Set(),commands=[],frames=[],messages=[]
  const desktop=new Desktop('/unused',{
    schedule(fn){timers.add(fn);return fn},cancel(fn){timers.delete(fn)}
  })
  desktop.child={stdin:{writable:true,writableLength:0,write(line){commands.push(JSON.parse(line))}}}
  desktop.status={screen:true,enabled:true,input:true,inputEnabled:true,displays:[]}
  const ws=Object.assign(new EventEmitter(),{readyState:1,bufferedAmount:0,ping(){},
    send(packet,options){if(options?.binary)frames.push(packet);else messages.push(JSON.parse(packet))},
    terminate(){this.readyState=3;this.emit('close')}
  })
  desktop.ws.handleUpgrade=(_req,_socket,_head,connected)=>connected(ws)
  desktop.upgrade({url,headers:{origin:'https://test.invalid'}},null,null,{id:'mobile'})
  const receive=m=>ws.emit('message',Buffer.from(JSON.stringify(m)),false)
  const send=(key=false,length=20000)=>{
    const frame=Buffer.alloc(length)
    frame[0]=key?1:2
    desktop.packet(frame)
  }
  const tick=()=>{for(const fn of [...timers]){timers.delete(fn);fn()}}
  receive({type:'start',quality,receipts})
  t.after(()=>{
    if(ws.readyState===1)ws.terminate()
    desktop.child=null;desktop.ws.close()
    assert.equal(timers.size,0)
  })
  return {desktop,ws,commands,frames,messages,receive,send,tick}
}

test('browser receipts limit the last hop even when SSH reports zero pending bytes',t=>{
  const f=link(t)
  f.send(true)
  for(let i=1;i<120;i++)f.send()
  assert.equal(f.ws.bufferedAmount,0)
  assert.equal(f.frames.length,6) // 120 kB in flight, rather than all 2.4 MB
  f.receive({type:'ping',time:23})
  assert.deepEqual(f.messages.at(-1),{type:'pong',time:23,dropped:114})
  f.receive({type:'release'})
  assert.equal(f.commands.at(-1).type,'release')
  for(const through of [700,-1,2.5,'6',3,3,2]){
    f.receive({type:'received',through})
    f.receive({type:'keyframe'})
    f.tick()
    assert.equal(f.commands.filter(m=>m.type==='keyframe').length,0)
  }
  f.receive({type:'ping',time:24,through:6})
  f.tick()
  assert.equal(f.commands.at(-1).type,'keyframe')
  f.send();assert.equal(f.frames.length,6,'skip dependent frames until the new keyframe')
  f.send(true);f.send()
  assert.equal(f.frames.length,8)
  f.ws.terminate()
  assert.deepEqual(f.commands.slice(-2),[{type:'release'},{type:'stop'}])
})

test('bound tiny frames and permit one oversized IDR plus deltas on an empty channel',t=>{
  const f=link(t)
  f.send(true,650000)
  for(let i=0;i<80;i++)f.send(false,100)
  assert.equal(f.frames.length,8)
  f.send(true,650000)
  f.tick()
  assert.equal(f.frames.length,8,'do not stack unacknowledged keyframes')
  f.receive({type:'received',through:8})
  f.tick()
  f.send(true,650000)
  assert.equal(f.frames.length,9)
  f.receive({type:'start',quality:0,receipts:true})
  f.receive({type:'received',through:8})
  f.send(true,120000)
  assert.equal(f.frames.length,9,'a delayed acknowledgement must not free newer video')
  f.receive({type:'received',through:9})
  f.tick();f.send(true,120000)
  assert.equal(f.frames.length,10)
})

test('only relay 720p and 1080p use conservative bitrates; older clients need no receipt',t=>{
  const profile=f=>{const {width,fps,bitrate}=f.commands.at(-1);return [width,fps,bitrate]}
  const legacy=link(t,{receipts:false})
  assert.deepEqual(profile(legacy),[1920,24,3600000])
  assert.deepEqual(profile(link(t,{quality:0})),[1280,24,1500000])
  assert.deepEqual(profile(link(t,{quality:2})),[2560,60,16000000])
  assert.deepEqual(profile(link(t,{url:'/stream'})),[1920,30,7000000])
  legacy.send(true)
  for(let i=1;i<120;i++)legacy.send()
  assert.equal(legacy.frames.length,120)
})

test('large fragmented native packets parse once, in order, across partial headers',()=>{
  const input=new EventEmitter(),frames=[]
  const desktop=new Desktop('/unused')
  desktop.packet=value=>frames.push(value)
  let aborted=false
  desktop.consume(input,()=>{aborted=true})
  const frame=Buffer.alloc(730000,4),data=Buffer.alloc(frame.length+9)
  data.writeUInt32BE(frame.length);frame.copy(data,4);data.writeUInt32BE(1,frame.length+4)
  for(let i=0;i<data.length;i+=197)input.emit('data',data.subarray(i,i+197))
  assert.deepEqual(frames,[frame,Buffer.from([0])])
  assert.equal(aborted,false)
  input.emit('data',Buffer.alloc(4))
  assert.equal(aborted,true)
  desktop.ws.close()
})
