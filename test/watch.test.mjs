import test from 'node:test'
import assert from 'node:assert/strict'
import {randomUUID} from 'node:crypto'
import {EventEmitter} from 'node:events'
import {tmpdir} from 'node:os'
import {PassThrough} from 'node:stream'
import {Codex} from '../server/codex.mjs'
import {Jobs} from '../server/jobs.mjs'
import {Watch} from '../server/watch.mjs'

const token='ab'.repeat(32),replacement='cd'.repeat(32)
function setup(t,readTurns){
  t.mock.timers.enable({apis:['Date'],now:1_800_000_000_000})
  const access={
    state:{devices:[{id:'a',scope:'watch'},{id:'b',scope:'watch'},{id:'phone'}]},
    device(id){return this.state.devices.find(d=>d.id===id)},save(state){this.state=state}
  }
  const sent=[]
  const push={configured:true,online:true,async send(...args){sent.push(args);return 'sent'}}
  const watch=new Watch({access,push,online:()=>push.online,readTurns})
  t.after(()=>watch.close())
  const run=(op,extra={},id='a')=>watch.handle({mode:'watch',op,...extra},()=>access.device(id),async()=>0)
  const finish=(status='completed',at=Date.now())=>watch.finish({status,at})
  return {watch,push,run,sent,finish}
}

test('提醒只属于本表，暂停、换令牌和恢复不补发，注销或中继离线后不发',async t=>{
  const {push,run,sent,finish}=setup(t)
  await assert.rejects(run('status',{},'phone'),{status:403})
  await assert.rejects(run('resume'),{status:409})
  push.configured=false
  await assert.rejects(run('register',{token}),{status:409})
  push.configured=true
  await assert.rejects(run('register',{token:'abc'}),{status:400})
  await run('register',{token})
  await assert.rejects(run('register',{token},'b'),{status:409})
  await run('pause')
  finish()
  assert.equal((await run('register',{token:replacement})).paused,true)
  t.mock.timers.tick(1000)
  assert.equal((await run('resume')).paused,false)
  finish('failed',Date.now()-1)
  finish('completed')
  push.online=false
  finish()
  push.online=true
  assert.equal((await run('unregister')).registered,false)
  finish()
  assert.deepEqual(sent,[[replacement,'completed']])
})

test('只有当前 APNs 令牌明确失效才清理注册',async t=>{
  const {push,run,finish}=setup(t)
  const response=Promise.withResolvers()
  push.send=()=>response.promise
  await run('register',{token})
  finish()
  await run('register',{token:replacement})
  response.resolve('invalid')
  await response.promise
  assert.equal((await run('status')).registered,true)
  for(const result of ['failed','invalid']){
    push.send=async()=>result
    finish()
    await Promise.resolve()
    assert.equal((await run('status')).registered,result==='failed')
  }
})

test('受管轮次与历史扫描按会话和轮次去重，失败单独提醒，忽略中断和未授权事件',async t=>{
  const events=[]
  const {watch,run,sent}=setup(t,async()=>events)
  const codex=new Codex({roots:[tmpdir()],rpc:{close(){}}})
  t.after(()=>codex.close())
  watch.reset('/synthetic',codex.roots)
  await run('register',{token})
  codex.onFinish=e=>watch.finish(e)
  codex.owned.set('outside','/other')
  codex.owned.set('own',codex.roots[0])
  const end=(threadId,status)=>codex.onNotification('turn/completed',{threadId,turn:{id:'turn',status}})
  end('unknown','completed')
  end('outside','completed')
  end('own','interrupted')
  assert.equal((await run('status')).latest,null)
  end('own','completed')
  const at=Date.now()
  t.mock.timers.tick(1000)
  events.push({id:'own',turnId:'next',status:'failed',at:Date.now()},
    {id:'own',turnId:'turn',status:'completed',at},{id:'other',turnId:'turn',status:'completed',at})
  await watch.scan()
  assert.deepEqual((await run('status')).latest,{status:'failed',at:Date.now()})
  assert.deepEqual(sent,[[token,'completed'],[token,'failed'],[token,'completed']])
  events.length=0
  t.mock.timers.tick(31*60_000)
  assert.equal((await run('status')).latest,null)
})

test('授权变化丢弃正在加载的结果，读取失败时任务数为未知',async t=>{
  const reading=Promise.withResolvers()
  const {watch,run,sent}=setup(t,()=>reading.promise)
  watch.reset('/synthetic',['/project'])
  await run('register',{token})
  const pending=run('status')
  watch.reset()
  reading.resolve([{id:'old',turnId:'old',status:'completed',at:Date.now()}])
  await assert.rejects(pending,{status:409})
  const status=await watch.handle({mode:'watch',op:'status'},()=>({scope:'watch'}),async()=>{throw Error()})
  assert.equal(status.active,null)
  assert.equal(status.latest,null)
  assert.deepEqual(sent,[])
})

test('首页任务只发布完成和失败，主动停止或清除不会产生提醒',async t=>{
  const {watch,run,sent}=setup(t)
  await run('register',{token})
  const jobs=new Jobs({launch(){
    const child=Object.assign(new EventEmitter(),{stdin:new PassThrough(),stdout:new PassThrough(),stderr:new PassThrough()})
    child.stdin.once('data',()=>{
      child.stdout.end('{"type":"item.completed","item":{"type":"agent_message","text":"private"}}\n{"type":"turn.completed"}\n')
      child.emit('close',0)
    })
    return child
  }})
  t.after(()=>jobs.close())
  jobs.onFinish=(status,at)=>watch.finish({status,at})
  const runs=t.mock.method(jobs,'run')
  for(const outcome of ['completed','failed','cancelled','clear']){
    if(outcome==='failed')jobs.launch=()=>{throw Error('unavailable')}
    const requestId=randomUUID()
    jobs.start({requestId,text:'private'},'owner',[])
    assert.equal(jobs.activeCount,1)
    if(outcome==='cancelled'||outcome==='clear')jobs.cancel('owner',requestId,outcome==='clear')
    await runs.mock.calls.at(-1).result
    assert.equal(jobs.activeCount,0)
    assert.equal(jobs.status('owner').status,outcome==='clear'?'missing':outcome)
  }
  assert.deepEqual(sent,[[token,'completed'],[token,'failed']])
})
