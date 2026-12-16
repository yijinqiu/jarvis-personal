import test from 'node:test'
import assert from 'node:assert/strict'
import {once,EventEmitter} from 'node:events'
import {PassThrough} from 'node:stream'
import {mkdtempSync,realpathSync,readFileSync,rmSync,symlinkSync,mkdirSync} from 'node:fs'
import {tmpdir} from 'node:os'
import {join} from 'node:path'
import {randomUUID} from 'node:crypto'
import {setImmediate as tick} from 'node:timers/promises'
import {Jobs} from '../server/jobs.mjs'
import {Delivery} from '../server/delivery.mjs'

function setup(t){
  const root=realpathSync(mkdtempSync(join(tmpdir(),'jarvis-isolated-test-')))
  const roots=['project1','project2'].map(d=>join(root,d))
  roots.forEach(d=>mkdirSync(d))
  let now=Date.now()
  const children=[]
  const ready=new EventEmitter()
  const jobs=new Jobs({clock:()=>now,launch(file,args,options){
    const child=Object.assign(new EventEmitter(),{file,args,options,stdin:new PassThrough(),stdout:new PassThrough(),stderr:new PassThrough()})
    child.input=''
    child.stdin.on('data',s=>{child.input+=s;ready.emit('prompt',child)})
    child.event=e=>child.stdout.write(JSON.stringify(e)+'\n')
    child.close=code=>{child.exitCode=code;child.stdout.end();child.emit('close',code)}
    child.finish=text=>{
      child.event({type:'item.completed',item:{type:'agent_message',text,phase:'final_answer'}})
      child.event({type:'turn.completed'})
      child.close(0)
    }
    child.kill=()=>child.close(1)
    children.push(child)
    return child
  }})
  t.after(()=>{jobs.close();rmSync(root,{force:true,recursive:true})})
  return {root,roots,jobs,children,advance:ms=>now+=ms,wait:()=>once(ready,'prompt').then(a=>a[0])}
}

test('a home job is ephemeral and can run, edit, verify and finish without exposing logs',async t=>{
  const f=setup(t),requestId=randomUUID(),b={text:'检查并修复',requestId}
  const waiting=f.wait()
  assert.equal(f.jobs.start(b,'a',f.roots).status,'running')
  const child=await waiting
  assert.equal(child.file,'codex')
  assert.ok(child.args.includes('--ephemeral'))
  assert.ok(child.args.includes('--ignore-user-config'))
  assert.ok(child.args.includes('default_permissions="jarvis"'))
  assert.ok(child.args.some(a=>a.includes('network={enabled=false}')&&a.includes('":minimal"="read"')))
  assert.ok(!child.args.includes('danger-full-access'))
  assert.equal(child.options.shell,false)
  assert.ok(f.roots.every(r=>child.args.includes(r)))
  assert.ok(!child.args.includes(b.text))
  assert.equal(f.jobs.start(b,'a',f.roots).requestId,requestId)
  assert.equal(f.children.length,1)
  assert.throws(()=>f.jobs.start({...b,text:'changed'},'a',f.roots),{status:409})
  assert.throws(()=>f.jobs.start({...b,requestId:randomUUID()},'a',f.roots),{status:409})
  assert.equal(f.jobs.status('b',requestId).status,'missing')
  for(const item of [{type:'agent_message',phase:'commentary',text:'正在复测'},{type:'reasoning',text:'secret'},
    {type:'command_execution',command:'secret command',aggregated_output:'secret output',exit_code:1},
    {type:'file_change',changes:[{path:'private'}]},{type:'command_execution',exit_code:0}])
    child.event({type:'item.completed',item})
  child.finish('验证通过')
  await tick()
  const done=f.jobs.status('a',requestId)
  assert.equal(done.status,'completed')
  assert.equal(done.steps,2);assert.equal(done.changes,1)
  assert.equal(done.text,'验证通过')
  assert.doesNotMatch(JSON.stringify(done),/secret|private/)
  assert.equal(f.jobs.start(b,'a',f.roots).status,'completed')
  assert.equal(f.children.length,1)
  f.advance(31*60_000)
  assert.equal(f.jobs.status('a').status,'missing')
  assert.throws(()=>f.jobs.start(b,'a',f.roots),{status:409})
})

test('scope, follow-up context, cancellation and fresh chat are isolated',async t=>{
  const f=setup(t),[one,two]=f.roots
  const start=async scope=>{
    const next=f.wait()
    f.jobs.start({scope,text:'复查',requestId:randomUUID()},'a',f.roots)
    return next
  }
  assert.throws(()=>f.jobs.start({text:'测试',scope:tmpdir(),requestId:randomUUID()},'a',f.roots),{status:403})
  const link=join(f.root,'alias')
  symlinkSync(one,link)
  assert.throws(()=>f.jobs.start({text:'测试',scope:link,requestId:randomUUID()},'a',[link]),{status:409})
  const first=await start(one)
  assert.ok(first.args.includes(one)&&!first.args.includes(two))
  first.finish('project-one-result');await tick()
  const second=await start(one)
  assert.match(second.input,/project-one-result/)
  second.finish('project-one-result');await tick()
  const third=await start(two)
  assert.doesNotMatch(third.input,/project-one-result/)
  const id=f.jobs.status('a').requestId
  assert.equal(f.jobs.cancel('b',id).status,'missing')
  assert.equal(f.jobs.cancel('a',randomUUID()).status,'missing')
  assert.equal(f.jobs.status('a').status,'running')
  f.jobs.cancel('a',id);await tick()
  assert.equal(f.jobs.status('a').status,'cancelled')
  f.jobs.clear();assert.equal(f.jobs.status('a').status,'missing')
})

test('partial model output or tool output does not turn a failed attempt into success',async t=>{
  const f=setup(t),waiting=f.wait()
  f.jobs.start({requestId:randomUUID(),text:'检查'},'a',[])
  const c=await waiting
  c.event({type:'item.completed',item:{type:'agent_message',text:'fake'}})
  c.stderr.write('private user path')
  c.close(0);await tick()
  const j=f.jobs.status('a')
  assert.equal(j.status,'failed')
  assert.doesNotMatch(JSON.stringify(j),/fake|private user path/)
})

test('one durable receipt per device, route and request, including lost replies and restarts',async t=>{
  const f=setup(t),d=new Delivery(f.root),requestId=randomUUID(),owner=['one',false,'https://example.test']
  const body={async:true,text:'CONFIDENTIAL-MESSAGE',id:'original',requestId}
  const status={op:'status',requestId}
  let resolve,count=0
  const run=()=>{count++;return new Promise(ok=>resolve=ok)}
  const send=()=>d.dispatch(owner,'queue',body,run)
  assert.equal(send().status,'pending')
  assert.equal(send().status,'pending')
  await tick()
  assert.equal(count,1)
  assert.equal(d.dispatch(['other'],'queue',status).status,'missing')
  assert.equal(new Delivery(f.root).dispatch(owner,'queue',body,run).status,'uncertain')
  assert.throws(()=>d.dispatch(owner,'queue',{...body,text:'changed'},run),{status:409})
  assert.throws(()=>d.dispatch(owner,'send',body,run),{status:409})
  resolve({id:'original',submissionId:'proof',queued:true});await tick()
  assert.equal(send().status,'queued')
  assert.equal(new Delivery(f.root).dispatch(owner,'queue',status).submissionId,'proof')
  assert.equal(count,1)
  assert.doesNotMatch(readFileSync(d.file,'utf8'),/CONFIDENTIAL-MESSAGE|example\.test/)
})

test('send distinguishes preflight error, unknown delivery, and an acknowledged turn',async t=>{
  const f=setup(t),d=new Delivery(f.root)
  for(const [expected,run] of [
    ['failed',()=>{throw Error('项目未授权')}],
    ['uncertain',()=>{throw Error('提交超时')}],
    ['uncertain',()=>({id:'wrong-thread'})],
    ['accepted',()=>({id:'original',turnId:'turn'})]
  ]){
    const requestId=randomUUID()
    d.dispatch('owner','send',{requestId,async:true,id:'original',text:'run'},run);await tick()
    assert.equal(d.dispatch('owner','send',{op:'status',requestId}).status,expected)
  }
})

test('changed project access and delayed clears do not cancel unrelated jobs',async t=>{
  const f=setup(t),[one,two]=f.roots
  for(const [owner,scope] of [['a',one],['b',two],['c','']]){
    const waiting=f.wait()
    f.jobs.start({scope,text:'检查',requestId:randomUUID()},owner,f.roots)
    await waiting
  }
  f.jobs.retain([one])
  assert.equal(f.jobs.status('a').status,'running')
  assert.equal(f.jobs.status('b').status,'missing')
  assert.equal(f.jobs.status('c').status,'missing')
  const id=f.jobs.status('a').requestId
  f.children[0].finish('done');await tick()
  const next=f.wait()
  f.jobs.start({scope:one,text:'复查',requestId:randomUUID()},'a',[one])
  await next
  assert.equal(f.jobs.cancel('a',id,true).status,'missing')
  assert.equal(f.jobs.status('a').status,'running')
  f.jobs.clear()
})

test('desktop receipts become accepted only after the correct client ID appears in the original turn',async t=>{
  const f=setup(t)
  let now=Date.now(),checks=0
  const d=new Delivery(f.root,()=>now)
  const requestId=randomUUID(),b={requestId,async:true,id:'original',resume:true,allowDesktop:true,text:'continue'}
  const read={op:'status',requestId}
  d.dispatch('me','send',b,async()=>({id:b.id,desktop:true,queued:true,submissionId:'one'}))
  await tick()
  const check=async(id,key)=>{assert.equal(id,b.id);assert.equal(key,requestId);return ++checks>1?'next':null}
  assert.equal((await d.confirm('other','send',read,check)).status,'missing')
  const queued=await d.confirm('me','send',read,check)
  assert.equal(queued.desktop,true)
  assert.equal(queued.status,'queued')
  assert.equal((await d.confirm('me','send',read,check)).status,'queued')
  assert.equal(checks,1)
  now+=2100
  const final=await d.confirm('me','send',read,check)
  assert.equal(final.status,'accepted')
  assert.equal(final.turnId,'next')
  assert.deepEqual(new Delivery(f.root).dispatch('me','send',read),final)
  assert.throws(()=>d.dispatch('me','send',{...b,model:'m'},()=>{}),{status:409})
})

test('home passes the selected model by argument and protects it from duplicate request drift',async t=>{
  const f=setup(t),waiting=f.wait()
  const b={text:'检查',model:'test-model',requestId:randomUUID()}
  f.jobs.start(b,'a',f.roots)
  const child=await waiting
  assert.equal(child.args[child.args.indexOf('--model')+1],b.model)
  assert.equal(f.jobs.status('a').model,b.model)
  assert.throws(()=>f.jobs.start({...b,model:'different'},'a',f.roots),{status:409})
  assert.throws(()=>f.jobs.start({...b,model:'--invalid'},'a',f.roots))
  child.finish('done')
})
