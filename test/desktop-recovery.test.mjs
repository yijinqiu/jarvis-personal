import test from 'node:test'
import assert from 'node:assert/strict'
import {EventEmitter} from 'node:events'
import {Desktop} from '../server/desktop.mjs'
import {desktopClosePolicy,sendDesktopCommand} from '../public/desktop.js'

// In-memory WebSockets, timers and native command sink. No port, process or GUI.
function fixture(t){
  const pending=new Set(),commands=[]
  const desktop=new Desktop('/unused',{
    schedule(fn){const timer={fn,unref(){}};pending.add(timer);return timer},
    cancel(timer){pending.delete(timer)}
  })
  desktop.child={stdin:{writable:true,writableLength:0,write(line){commands.push(JSON.parse(line))}}}
  desktop.status={screen:true,enabled:true,input:true,inputEnabled:true,displays:[]}
  function connect(id='phone',origin='https://example.test'){
    const ws=new EventEmitter()
    Object.assign(ws,{readyState:1,bufferedAmount:0,packets:[],ping(){},
      send(data){this.packets.push(data)},close(code){this.code=code;this.readyState=3;this.emit('close')},
      terminate(){this.close(1006)}})
    desktop.ws.handleUpgrade=(_req,_socket,_head,callback)=>callback(ws)
    desktop.upgrade({headers:{origin}},null,null,{id})
    return ws
  }
  function tick(){for(const timer of [...pending]){pending.delete(timer);timer.fn()}}
  t.after(()=>{desktop.client?.terminate();desktop.child=null;desktop.ws.close();assert.equal(pending.size,0)})
  return {desktop,commands,pending,connect,tick}
}

test('same device and origin may retry, but no live connection is taken over',t=>{
  const f=fixture(t),existing=f.connect()
  assert.equal(f.connect().code,4008)
  assert.equal(f.connect('other').code,4009)
  assert.equal(f.connect('phone','https://other.test').code,4009)
  assert.equal(f.desktop.client,existing)
  assert.equal(existing.readyState,1)
  existing.terminate()
  const next=f.connect()
  assert.equal(next.code,undefined)
  assert.equal(f.desktop.client,next)
})

test('same-device busy has a bounded retry window; other-device busy and invalid authorization stop',()=>{
  const initial=desktopClosePolicy(4008,null,100)
  assert.equal(initial.retry,true)
  assert.equal(desktopClosePolicy(4008,initial.since,10100).retry,true)
  assert.equal(desktopClosePolicy(4008,initial.since,15100).retry,false)
  for(const code of [4009,1008,4001,4003])assert.equal(desktopClosePolicy(code,null,100).retry,false)
  assert.equal(desktopClosePolicy(1006,null,100).retry,true)
})

test('congestion waits for drain and keeps requesting IDR until a keyframe is actually forwarded',t=>{
  const f=fixture(t),ws=f.connect();ws.streaming=true;f.commands.length=0
  ws.bufferedAmount=700000
  f.desktop.packet(Buffer.from([2,9]))
  f.tick()
  assert.equal(f.commands.length,0)
  ws.bufferedAmount=0;f.tick()
  assert.deepEqual(f.commands,[{type:'keyframe'}])
  // A requested IDR is lost to a second congestion burst.
  ws.bufferedAmount=700000;f.desktop.packet(Buffer.from([1,8]))
  ws.bufferedAmount=0;f.tick()
  assert.equal(f.commands.length,2)
  const key=Buffer.from([1,7]);f.desktop.packet(key)
  assert.equal(ws.packets.at(-1),key)
  assert.equal(f.pending.size,0)
  f.tick();assert.equal(f.commands.length,2)
  const delta=Buffer.from([2,6]);f.desktop.packet(delta)
  assert.equal(ws.packets.at(-1),delta)
})

test('closing a congested connection cancels all recovery work',t=>{
  const f=fixture(t),ws=f.connect();ws.streaming=true;ws.bufferedAmount=700000
  f.desktop.packet(Buffer.from([2,1]));assert.equal(f.pending.size,1)
  ws.terminate();f.commands.length=0;f.tick()
  assert.equal(f.pending.size,0);assert.equal(f.commands.length,0)
})

test('keyup, pointerup and release survive backpressure while moves and downs are dropped',()=>{
  const sent=[],socket={readyState:1,bufferedAmount:40000,send(data){sent.push(JSON.parse(data))}}
  for(const command of [{type:'key',code:'ShiftLeft',down:true},{type:'pointer',action:'down',button:0},
    {type:'pointer',action:'move',x:0,y:0}])assert.equal(sendDesktopCommand(socket,command),false)
  const releases=[{type:'key',code:'ShiftLeft',down:false},{type:'pointer',action:'up',button:0},{type:'release'}]
  for(const command of releases)assert.equal(sendDesktopCommand(socket,command),true)
  assert.deepEqual(sent,releases)
  socket.readyState=3
  assert.equal(sendDesktopCommand(socket,{type:'release'}),false)
  socket.readyState=1;socket.send=()=>{throw Error('closed during send')}
  assert.equal(sendDesktopCommand(socket,{type:'release'}),false)
})
