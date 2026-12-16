import test from 'node:test'
import assert from 'node:assert/strict'
import {WorkDelivery,workSubmission} from '../public/delivery.js'

const uuid='9d28e970-d451-4fbc-8f32-7468ecc76e36'
const draft='SYNTHETIC_PRIVATE_TASK'
const project='/synthetic/private-project'
function fixture(api,storage){
  const values=new Map()
  const local=storage||{getItem:key=>values.get(key),setItem:(key,value)=>values.set(key,value),removeItem:key=>values.delete(key)}
  let now=1700000000000
  const options={api,storage:local,uuid:()=>uuid,now:()=>now}
  const delivery=new WorkDelivery(options)
  delivery.bind('paired-one')
  return {delivery,values,options,advance:ms=>{now+=ms}}
}
const submission=(extra={})=>({route:'send',payload:{id:'thread-one',text:draft},cwd:project,title:'PRIVATE_TITLE',modern:true,...extra})

test('a pending submission is sent once and only a matching receipt confirms acceptance',async()=>{
  const calls=[]
  const {delivery}=fixture(async(route,body)=>{
    calls.push({route,body})
    return {requestId:uuid,status:body.op?'accepted':'pending',id:'thread-one',turnId:'turn-one'}
  })
  await delivery.submit(submission())
  assert.equal(delivery.record.status,'pending')
  assert.equal(delivery.blocked,true)
  await assert.rejects(delivery.submit(submission()),/上一条/)
  await delivery.check(true)
  assert.equal(delivery.record.status,'accepted')
  assert.equal(delivery.blocked,false)
  assert.deepEqual(calls,[
    {route:'send',body:{id:'thread-one',text:draft,requestId:uuid,async:true}},
    {route:'send',body:{op:'status',requestId:uuid}}
  ])
})

test('a lost mutation response queries the receipt without repeating a queue operation',async()=>{
  let mutations=0
  const calls=[]
  const {delivery}=fixture(async(route,body)=>{
    calls.push({route,body})
    if(!body.op){mutations++;throw Error('simulated connection loss after enqueue')}
    return {requestId:uuid,status:'queued',id:'thread-one'}
  })
  await delivery.submit(submission({route:'queue'}))
  assert.equal(mutations,1)
  assert.equal(delivery.record.status,'queued')
  assert.equal(delivery.record.text,draft)
  assert.deepEqual(calls[1],{route:'queue',body:{op:'status',requestId:uuid}})
})

test('missing and uncertain results stay locked and never become success or an automatic resend',async()=>{
  let mutationCount=0,polls=0
  const {delivery}=fixture(async(route,body)=>{
    if(!body.op){mutationCount++;return {requestId:uuid,status:'pending'}}
    polls++
    if(polls===1)return {requestId:uuid,status:'missing'}
    throw Error('synthetic offline')
  })
  await delivery.submit(submission())
  await delivery.check(true)
  assert.equal(delivery.record.status,'missing')
  await assert.rejects(delivery.submit(submission()),/上一条/)
  await delivery.check(true)
  assert.equal(delivery.record.status,'uncertain')
  assert.equal(delivery.record.text,draft)
  assert.equal(delivery.blocked,true)
  assert.equal(mutationCount,1)
  delivery.forget()
  assert.equal(delivery.blocked,false)
})

test('refresh stores only receipt metadata, recovers no task body, and checks the existing request',async()=>{
  let mutations=0
  const {delivery,values,options}=fixture(async(route,body)=>{
    if(!body.op){mutations++;return {requestId:uuid,status:'pending'}}
    return {requestId:uuid,status:'accepted',id:'thread-one'}
  })
  await delivery.submit(submission())
  const serialized=[...values.values()].join('')
  assert.doesNotMatch(serialized,/SYNTHETIC_PRIVATE_TASK|PRIVATE_TITLE|private-project|"text"|"cwd"/)
  const restored=new WorkDelivery(options)
  restored.bind('paired-one')
  assert.equal(restored.record.requestId,uuid)
  assert.equal(restored.record.text,null)
  assert.equal(restored.record.cwd,null)
  assert.equal(restored.record.restored,true)
  assert.equal(restored.blocked,true)
  await restored.check(true)
  assert.equal(restored.record.status,'accepted')
  assert.equal(mutations,1)
})

test('locking or switching device hides the original draft and ignores a late submission reply',async()=>{
  let finish
  const {delivery}=fixture(async(route,body)=>body.op?{requestId:uuid,status:'accepted',id:'thread-one'}:
    new Promise(resolve=>{finish=resolve}))
  const request=delivery.submit(submission())
  delivery.bind(null)
  assert.equal(delivery.record,null)
  delivery.bind('paired-two')
  finish({requestId:uuid,status:'accepted',id:'thread-one'})
  await request
  assert.equal(delivery.record,null)
  delivery.bind('paired-one')
  assert.equal(delivery.record.status,'pending','a detached completion cannot mutate the new identity view')
  assert.equal(delivery.record.text,draft,'same-page reauthentication retains the original draft only in memory')
  await delivery.check(true)
  assert.equal(delivery.record.status,'accepted')
})

test('foreign request and thread identifiers cannot unlock or confirm delivery',async()=>{
  let count=0
  const {delivery}=fixture(async()=>++count===1?
    {requestId:'another-request',status:'accepted',id:'thread-one'}:
    {requestId:uuid,status:'accepted',id:'another-thread'})
  await delivery.submit(submission())
  assert.equal(delivery.record.status,'uncertain')
  await delivery.check(true)
  assert.equal(delivery.record.status,'uncertain')
  assert.equal(delivery.blocked,true)
  assert.equal(delivery.record.id,undefined)
})

test('a definite failure preserves the draft without persisting private error details',async()=>{
  const {delivery,values}=fixture(async()=>({requestId:uuid,status:'failed',error:'PRIVATE_ERROR_DETAIL'}))
  await delivery.submit(submission())
  assert.equal(delivery.record.status,'failed')
  assert.equal(delivery.record.text,draft)
  assert.equal(delivery.blocked,false)
  assert.doesNotMatch([...values.values()].join(''),/PRIVATE_ERROR_DETAIL|SYNTHETIC_PRIVATE_TASK/)
})

test('a restored failure can explicitly recover its reason without persisting it or polling automatically',async()=>{
  const calls=[]
  const {delivery,values,options}=fixture(async(route,body)=>{
    calls.push({route,body})
    return {requestId:uuid,status:'failed',error:'PRIVATE_WRITER_CONFLICT'}
  })
  await delivery.submit(submission())
  const restored=new WorkDelivery(options)
  restored.bind('paired-one')
  assert.equal(restored.record.error,'')
  await restored.check()
  assert.equal(calls.length,1)
  await restored.check(true)
  assert.equal(restored.record.status,'failed')
  assert.equal(restored.record.error,'PRIVATE_WRITER_CONFLICT')
  assert.equal(restored.blocked,false)
  assert.deepEqual(calls[1],{route:'send',body:{op:'status',requestId:uuid}})
  assert.doesNotMatch([...values.values()].join(''),/PRIVATE_WRITER_CONFLICT|SYNTHETIC_PRIVATE_TASK|private-project/)
})

test('failure rechecks retain the known failure and its reason when transport or receipts cannot be verified',async()=>{
  let polls=0
  const {delivery}=fixture(async(route,body)=>{
    if(!body.op)return {requestId:uuid,status:'failed',error:'original failure'}
    if(++polls===1)throw Error('offline')
    if(polls===2)return {requestId:'other',status:'accepted'}
    return {requestId:uuid,status:'missing'}
  })
  await delivery.submit(submission())
  for(let i=0;i<3;i++){
    await delivery.check(true)
    assert.equal(delivery.record.status,'failed')
    assert.equal(delivery.record.error,'original failure')
    assert.equal(delivery.blocked,false)
  }
})

test('desktop handoff metadata survives refresh and polls every two seconds until a turn is accepted',async()=>{
  let polls=0,mutations=0
  const {delivery,values,options,advance}=fixture(async(route,body)=>{
    if(!body.op)mutations++
    else polls++
    return {requestId:uuid,status:polls>=2?'accepted':'queued',desktop:true,id:'thread-one',
      ...(polls>=2?{turnId:'desktop-turn'}:{})}
  })
  await delivery.submit(submission())
  delivery.handled()
  assert.equal(delivery.blocked,false)
  const stored=JSON.parse([...values.values()][0])
  assert.equal(stored.desktop,true)
  assert.doesNotMatch(JSON.stringify(stored),/SYNTHETIC_PRIVATE_TASK|private-project|PRIVATE_TITLE/)
  const restored=new WorkDelivery(options)
  restored.bind('paired-one')
  assert.equal(restored.record.handled,true)
  assert.equal(restored.record.desktop,true)
  await restored.check()
  assert.equal(polls,1)
  assert.equal(restored.record.handled,true)
  await restored.check()
  advance(1999)
  await restored.check()
  assert.equal(polls,1)
  advance(1)
  await restored.check()
  assert.equal(restored.record.status,'accepted')
  assert.equal(restored.record.desktop,true)
  assert.equal(restored.record.turnId,'desktop-turn')
  assert.equal(restored.record.handled,false)
  assert.equal(restored.blocked,false)
  assert.equal(mutations,1)
  await restored.check(true)
  assert.equal(polls,2)
})

test('desktop handoff queries preserve queued on network loss, missing or mismatched replies',async()=>{
  let polls=0
  const {delivery,advance}=fixture(async(route,body)=>{
    if(!body.op)return {requestId:uuid,status:'queued',desktop:true,id:'thread-one'}
    if(++polls===1)throw Error('offline')
    if(polls===2)return {requestId:uuid,status:'missing'}
    return {requestId:uuid,status:'accepted',id:'another-thread',desktop:true,turnId:'wrong-turn'}
  })
  await delivery.submit(submission())
  delivery.handled()
  for(let i=0;i<3;i++){
    await delivery.check()
    assert.equal(delivery.record.status,'queued')
    assert.equal(delivery.record.desktop,true)
    assert.equal(delivery.record.handled,true)
    assert.equal(delivery.record.turnId,undefined)
    assert.equal(delivery.blocked,false)
    advance(2000)
  }
  assert.equal(polls,3)
})

test('a desktop receipt query does not block a new submission and its late reply cannot replace it',async()=>{
  let finish
  const newer='306b8aba-4769-4cda-b5b3-cd4c2ae5a1e2'
  const {delivery}=fixture(async(route,body)=>{
    if(body.op)return new Promise(resolve=>{finish=resolve})
    return {requestId:body.requestId,status:body.requestId===uuid?'queued':'accepted',desktop:body.requestId===uuid,id:'thread-one'}
  })
  await delivery.submit(submission())
  const checking=delivery.check()
  assert.equal(delivery.busy,true)
  assert.equal(delivery.blocked,false)
  delivery.uuid=()=>newer
  await delivery.submit(submission())
  finish({requestId:uuid,status:'accepted',desktop:true,id:'thread-one',turnId:'old-turn'})
  await checking
  assert.equal(delivery.record.requestId,newer)
  assert.equal(delivery.record.status,'accepted')
  assert.equal(delivery.record.desktop,false)
  assert.equal(delivery.record.turnId,undefined)
  assert.equal(delivery.busy,false)
})

test('ordinary queue receipts and nonboolean desktop flags do not start desktop handoff polling',async()=>{
  for(const [route,desktop] of [['queue',true],['send',false],['send','true']]){
    let calls=0
    const {delivery}=fixture(async()=>{calls++;return {requestId:uuid,status:'queued',desktop,id:'thread-one'}})
    await delivery.submit(submission({route}))
    await delivery.check()
    await delivery.check(true)
    assert.equal(calls,1)
    assert.equal(delivery.blocked,false)
    if(typeof desktop!=='boolean')assert.equal(delivery.record.desktop,undefined)
  }
})

test('legacy hosts keep synchronous payloads and an ambiguous failure cannot be retried automatically',async()=>{
  const calls=[]
  const {delivery}=fixture(async(route,body)=>{
    calls.push({route,body})
    if(calls.length===1)return {id:'thread-one'}
    throw Error('legacy connection loss')
  })
  await delivery.submit(submission({modern:false,route:'queue'}))
  assert.equal(delivery.record.status,'queued')
  assert.deepEqual(calls[0],{route:'queue',body:{id:'thread-one',text:draft}})
  await delivery.submit(submission({modern:false}))
  assert.equal(delivery.record.status,'uncertain')
  await delivery.check(true)
  assert.equal(calls.length,2)
  await assert.rejects(delivery.submit(submission({modern:false})),/上一条/)
})

test('resume and steer target the existing conversation while uncontrollable threads use its queue',()=>{
  const base={id:'thread-one',cwd:project,text:draft,modern:true}
  assert.deepEqual(workSubmission({...base,thread:{canResume:true}}),
    {route:'send',payload:{id:'thread-one',text:draft,resume:true}})
  assert.deepEqual(workSubmission({...base,thread:{canSteer:true,canResume:true,turnId:'turn-one'}}),
    {route:'send',payload:{id:'thread-one',text:draft,expectedTurnId:'turn-one'}})
  assert.throws(()=>workSubmission({...base,thread:{canSteer:true}}),/执行轮次尚未确认/)
  assert.deepEqual(workSubmission({...base,thread:{canSend:false,canSteer:false}}),
    {route:'queue',payload:{id:'thread-one',text:draft}})
  assert.equal(workSubmission({...base,modern:false,thread:{canResume:true}}).route,'queue')
  assert.deepEqual(workSubmission({cwd:project,text:draft,modern:true}),
    {route:'send',payload:{cwd:project,text:draft}})
})

test('storage failure retains the in-memory receipt and explicit logout clears local state',async()=>{
  const storage={getItem(){return null},setItem(){throw Error('denied')},removeItem(){}}
  const {delivery}=fixture(async()=>({requestId:uuid,status:'pending'}),storage)
  await delivery.submit(submission())
  assert.equal(delivery.persisted,false)
  assert.equal(delivery.record.text,draft)
  assert.equal(delivery.blocked,true)
  delivery.logout()
  assert.equal(delivery.record,null)
  assert.equal(delivery.owner,null)
  assert.equal(delivery.memory.size,0)
})
