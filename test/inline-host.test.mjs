import test from 'node:test'
import {strict as assert} from 'node:assert'
import {PassThrough} from 'node:stream'
import {once} from 'node:events'
import {Desktop} from '../server/desktop.mjs'

test('integrated host keeps the parent pipe open and correctly frames split desktop notifications',async()=>{
  const input=new PassThrough(),output=new PassThrough(),desktop=new Desktop('/not-used')
  const data=[]
  output.on('data',b=>data.push(b.toString()))
  desktop.attach(input,output)
  assert.deepEqual(data,['desktop\t{"type":"attach"}\n'])
  assert.equal(desktop.status.available,false)
  const packet=Buffer.from(JSON.stringify({type:'ready',permissionOwner:'贾维斯',screen:false,input:true,enabled:true,inputEnabled:true,displays:[]}))
  const header=Buffer.alloc(5)
  header.writeUInt32BE(packet.length+1)
  input.write(header.subarray(0,2))
  input.write(Buffer.concat([header.subarray(2),packet.subarray(0,20)]))
  assert.equal(desktop.status.available,false)
  input.write(packet.subarray(20))
  assert.equal(desktop.status.available,true)
  assert.equal(desktop.status.screen,false)
  assert.equal(desktop.status.permissionOwner,'贾维斯')
  desktop.command({type:'status'})
  assert.equal(data.at(-1),'desktop\t{"type":"status"}\n')
  const ended=once(input,'end')
  input.end()
  await ended
  assert.equal(desktop.status.available,false)
  desktop.close()
  assert.equal(output.writable,true)
  output.end()
})

test('the standalone permission owner remains identifiable when its bridge goes offline',()=>{
  const input=new PassThrough(),output=new PassThrough(),desktop=new Desktop('/not-used')
  desktop.attach(input,output,'贾维斯远控')
  assert.equal(desktop.status.permissionOwner,'贾维斯远控')
  assert.equal(desktop.status.available,false)
  const signal=data=>desktop.packet(Buffer.concat([Buffer.of(0),Buffer.from(JSON.stringify({type:'ready',permissionOwner:'贾维斯远控',displays:[],...data}))]))
  signal({screen:true,input:true,enabled:true,inputEnabled:true})
  assert.equal(desktop.status.available,true)
  let closed=0
  desktop.client={readyState:1,close:()=>{closed++},terminate:()=>{}}
  signal({available:false})
  assert.equal(closed,1)
  assert.equal(desktop.status.available,false)
  assert.equal(desktop.status.screen,undefined)
  assert.equal(desktop.status.permissionOwner,'贾维斯远控')
  assert.equal(output.writable,true)
  desktop.close();input.end();output.end()
})
