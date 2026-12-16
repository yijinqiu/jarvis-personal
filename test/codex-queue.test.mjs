import test from 'node:test'
import assert from 'node:assert/strict'
import {mkdtemp,mkdir,realpath,rm} from 'node:fs/promises'
import {tmpdir} from 'node:os'
import path from 'node:path'
import {EventEmitter} from 'node:events'
import {PassThrough,Writable} from 'node:stream'
import {Codex} from '../server/codex.mjs'

const ID='00000000-0000-4000-8000-000000000001',TURN='00000000-0000-4000-8000-000000000002'
const REQUEST='00000000-0000-4000-8000-000000000003',NEXT='00000000-0000-4000-8000-000000000004'
const SUBMISSION='00000000-0000-4000-8000-000000000005',OTHER='00000000-0000-4000-8000-000000000006'
const userInput=text=>[{type:'text',text,text_elements:[]}]
const row=(text='稍后处理',requestId=REQUEST)=>({id:SUBMISSION,input:userInput(text),clientUserMessageId:requestId})
async function fixture(t,override){
  const dir=await realpath(await mkdtemp(path.join(tmpdir(),'jarvis-queue-offline-')))
  const project=path.join(dir,'project');await mkdir(project)
  const thread={id:ID,cwd:project,status:{type:'notLoaded'},canAcceptDirectInput:null,environments:null,updatedAt:Date.now()/1000}
  const turns=[{id:TURN,status:'completed',completedAt:Date.now()/1000-5,items:[]}]
  const queue=[],calls=[]
  const policy=()=>({thread:structuredClone(thread),cwd:project,approvalPolicy:'never',approvalsReviewer:'user',runtimeWorkspaceRoots:[project],
    sandbox:{type:'workspaceWrite',writableRoots:[project],networkAccess:false,excludeSlashTmp:true,excludeTmpdirEnvVar:true}})
  const f={dir,project,thread,turns,queue,calls,policy}
  const rpc={close(){},async request(method,params){
    calls.push({method,params:structuredClone(params)})
    const result=await override?.(method,params,f);if(result!==undefined)return result
    if(method==='thread/read')return {thread:structuredClone(thread)}
    if(method==='thread/turns/list')return {data:structuredClone(turns),nextCursor:null}
    if(method==='thread/queue/list')return {data:structuredClone(queue),nextCursor:null}
    if(method==='thread/queue/add'){
      const q={id:SUBMISSION,input:params.input,clientUserMessageId:params.clientUserMessageId};queue.push(q);return {queuedSubmission:q}
    }
    if(method==='thread/loaded/list')return {data:thread.status.type==='notLoaded'?[]:[ID],nextCursor:null}
    if(method==='thread/resume'){
      thread.status={type:'idle'};thread.canAcceptDirectInput=true
      thread.environments=[{environmentId:'local',cwd:project,runtimeWorkspaceRoots:[project]}]
      return policy()
    }
    if(method==='turn/start'){
      thread.status={type:'active'};turns.unshift({id:NEXT,status:'inProgress',items:[]});return {turn:{id:NEXT}}
    }
    if(method==='turn/steer')return {turnId:params.expectedTurnId}
    throw Error('Unexpected mock RPC '+method)
  }}
  const codex=new Codex({roots:[project],codexHome:path.join(dir,'synthetic-home'),rpc,mode:'managed',spawnProcess(){throw Error('No process may start')}})
  t.after(async()=>{codex.close();await rm(dir,{recursive:true,force:true})})
  return Object.assign(f,{codex,rpc})
}

test('queue/add uses exact UUID and client ID; verified duplicate returns original receipt without writing again',async t=>{
  const f=await fixture(t)
  const request={id:ID,text:'稍后处理',requestId:REQUEST}
  const expected={id:ID,queued:true,submissionId:SUBMISSION,requestId:REQUEST}
  assert.deepEqual(await f.codex.queue(request),expected)
  assert.deepEqual(await f.codex.queue(request),expected)
  assert.deepEqual(f.calls.find(c=>c.method==='thread/queue/add').params,{threadId:ID,input:userInput('稍后处理'),clientUserMessageId:REQUEST})
  assert.equal(f.calls.filter(c=>c.method==='thread/queue/add').length,1)
  assert.ok(!f.calls.some(c=>['thread/resume','thread/start','turn/start','thread/queue/start'].includes(c.method)))
  await assert.rejects(f.codex.queue({...request,text:'别的内容'}),/requestId/)
  await assert.rejects(f.codex.queue({...request,requestId:'not-a-uuid'}),/UUID/)
})

test('lost queue/add reply is reconciled from queue/list, never blindly replayed',async t=>{
  const f=await fixture(t,(method,params,f)=>{
    if(method==='thread/queue/add'){f.queue.push(row());throw Error('timeout after persistence')}
  })
  assert.deepEqual(await f.codex.queue({id:ID,text:'稍后处理',requestId:REQUEST}),{id:ID,queued:true,submissionId:SUBMISSION,requestId:REQUEST})
  assert.equal(f.calls.filter(c=>c.method==='thread/queue/add').length,1)
  assert.equal(f.calls.filter(c=>c.method==='thread/queue/list').length,2)
  assert.equal(f.codex.queueUncertain.has(ID),false)
})

test('an absent consumed item is UNKNOWN; same or new request cannot cause duplicate writes',async t=>{
  const f=await fixture(t,(method)=>{if(method==='thread/queue/add')throw Error('timeout; possibly consumed')})
  const request={id:ID,text:'稍后处理',requestId:REQUEST}
  await assert.rejects(f.codex.queue(request),e=>e.requestId===REQUEST&&/可能已写入并被消费/.test(e.message))
  await assert.rejects(f.codex.queue(request),/结果不确定/)
  await assert.rejects(f.codex.queue({...request,requestId:NEXT}),/阻止新提交/)
  assert.equal(f.calls.filter(c=>c.method==='thread/queue/add').length,1)
  f.queue.push(row())
  assert.equal((await f.codex.queue(request)).submissionId,SUBMISSION)
  assert.equal(f.codex.queueUncertain.has(ID),false)
  assert.equal(f.calls.filter(c=>c.method==='thread/queue/add').length,1)
})

test('malformed or mismatched ACK must be independently verified; foreign input never counts as ours',async t=>{
  for(const bad of [{...row(),id:''},{...row(),clientUserMessageId:NEXT},{...row(),input:userInput('different')}]){
    const f=await fixture(t,method=>method==='thread/queue/add'?{queuedSubmission:bad}:undefined)
    await assert.rejects(f.codex.queue({id:ID,text:'稍后处理',requestId:REQUEST}),/结果不确定/)
    assert.equal(f.calls.filter(c=>c.method==='thread/queue/add').length,1)
  }
  const f=await fixture(t);f.queue.push(row())
  assert.equal((await f.codex.queue({id:ID,text:'稍后处理',requestId:REQUEST})).submissionId,SUBMISSION)
  assert.equal(f.calls.filter(c=>c.method==='thread/queue/add').length,0)
})

test('queue pagination is complete before mutation; cycles/duplicate correlation IDs fail closed',async t=>{
  const f=await fixture(t,(method,params)=>method==='thread/queue/list'?{data:params.cursor?[row()]:[],nextCursor:params.cursor?null:'next'}:undefined)
  assert.equal((await f.codex.queue({id:ID,text:'稍后处理',requestId:REQUEST})).queued,true)
  assert.equal(f.calls.some(c=>c.method==='thread/queue/add'),false)
  const loop=await fixture(t,method=>method==='thread/queue/list'?{data:[],nextCursor:'same'}:undefined)
  await assert.rejects(loop.codex.queue({id:ID,text:'test',requestId:REQUEST}),/分页/)
  assert.equal(loop.calls.some(c=>c.method==='thread/queue/add'),false)
  const duplicate=await fixture(t);duplicate.queue.push(row(),{...row(),id:OTHER})
  await assert.rejects(duplicate.codex.queue({id:ID,text:'稍后处理',requestId:REQUEST}),/多个队列项/)
})

test('history-only and changed workspace cannot spawn a CLI or mutate the queue',async t=>{
  const history=await fixture(t);history.codex.rpc=null;history.codex.mode='readonly-history'
  await assert.rejects(history.codex.queue({id:ID,text:'test'}),/只读历史/)
  assert.equal(history.calls.length,0)
  const moved=await fixture(t,(method,params,f)=>{
    if(method==='thread/queue/list'){f.thread.cwd=f.dir;return {data:[],nextCursor:null}}
  })
  await assert.rejects(moved.codex.queue({id:ID,text:'test'}),/未授权/)
  assert.equal(moved.calls.some(c=>c.method==='thread/queue/add'),false)
})

test('managed stdio can explicitly resume a completed unloaded UUID; never starts a replacement thread',async t=>{
  const f=await fixture(t)
  const state=(await f.codex.read(ID)).thread
  assert.equal(state.canResume,true);assert.equal(state.canSend,false);assert.equal(state.queueCount,0)
  await assert.rejects(f.codex.send({id:ID,text:'continue'}),/继续原会话/)
  assert.equal(f.calls.some(c=>c.method==='thread/resume'),false)
  assert.deepEqual(await f.codex.send({id:ID,text:'continue',resume:true}),{id:ID,turnId:NEXT})
  const resume=f.calls.find(c=>c.method==='thread/resume').params
  assert.equal(resume.threadId,ID);assert.equal(resume.path,undefined);assert.equal(resume.history,undefined)
  assert.equal(f.calls.some(c=>c.method==='thread/start'),false)
  assert.equal((await f.codex.read(ID)).thread.canSteer,true)
  await f.codex.send({id:ID,text:'same turn',expectedTurnId:NEXT})
  assert.equal(f.calls.filter(c=>c.method==='turn/start').length,1)
  assert.equal(f.calls.filter(c=>c.method==='turn/steer').length,1)
  f.thread.status={type:'idle'};f.turns[0].status='completed';f.turns[0].completedAt=Date.now()/1000
  assert.equal((await f.codex.read(ID)).thread.canSend,true)
})

test('active, unknown, stale, forbidden, unfinished or queued histories cannot be explicitly resumed',async t=>{
  for(const reason of ['active','unknown','idle','unfinished','missing-time','false-input','child','queue','loaded','stale','external-active','unknown-queue']){
    const f=await fixture(t,(method)=>{
      if(reason==='loaded'&&method==='thread/loaded/list')return {data:[ID],nextCursor:null}
      if(reason==='unknown-queue'&&method==='thread/queue/list')throw Error('queue unavailable')
    })
    if(['active','unknown','idle'].includes(reason))f.thread.status={type:reason}
    if(reason==='unfinished')f.turns.unshift({id:NEXT,status:'inProgress',completedAt:null,items:[]})
    if(reason==='missing-time')f.turns[0].completedAt=null
    if(reason==='false-input')f.thread.canAcceptDirectInput=false
    if(reason==='child')f.thread.parentThreadId=OTHER
    if(reason==='queue')f.queue.push(row())
    if(['stale','external-active'].includes(reason)){
      f.codex.historyRows=async()=>[{id:ID,cwd:f.project}]
      f.codex.observation=async()=>({inferred:true,readOnly:true,canSend:false,canSteer:false,...(reason==='stale'?{stale:true,lastEvent:'started'}:{status:'active',lastEvent:'started'})})
    }
    assert.equal((await f.codex.read(ID)).thread.canResume,false,reason)
    await assert.rejects(f.codex.send({id:ID,text:'must not run',resume:true}))
    assert.equal(f.calls.some(c=>['thread/resume','thread/start','turn/start'].includes(c.method)),false,reason)
  }
})

test('resume rejects different UUID, policy changes, missing direct-input capability and writer conflicts',async t=>{
  for(const reason of ['id','policy','cwd','direct','writer']){
    const f=await fixture(t,(method,params,f)=>{
      if(method!=='thread/resume')return
      if(reason==='writer')throw Error('thread already owned by another writer')
      const result=f.policy();result.thread.status={type:'idle'};result.thread.canAcceptDirectInput=true
      result.thread.environments=[{environmentId:'local',cwd:f.project,runtimeWorkspaceRoots:[f.project]}]
      if(reason==='id')result.thread.id=OTHER
      if(reason==='policy')result.sandbox.networkAccess=true
      if(reason==='cwd')result.thread.cwd=f.dir
      if(reason==='direct')result.thread.canAcceptDirectInput=false
      return result
    })
    await assert.rejects(f.codex.send({id:ID,text:'test',resume:true}))
    assert.equal(f.calls.some(c=>c.method==='thread/start'||c.method==='turn/start'),false,reason)
  }
})

test('a queue arriving during resume blocks turn/start; uncertain turn start cannot be resumed or resent',async t=>{
  const f=await fixture(t,(method,params,f)=>{
    if(method==='thread/resume')f.queue.push(row())
  })
  await assert.rejects(f.codex.send({id:ID,text:'test',resume:true}),/排队输入/)
  assert.equal(f.calls.some(c=>c.method==='turn/start'),false)
  const unknown=await fixture(t,method=>{if(method==='turn/start')throw Error('synthetic timeout')})
  await assert.rejects(unknown.codex.send({id:ID,text:'test',resume:true}),/timeout/)
  assert.equal((await unknown.codex.read(ID)).thread.canSend,false)
  await assert.rejects(unknown.codex.send({id:ID,text:'test'}))
  assert.equal(unknown.calls.filter(c=>c.method==='turn/start').length,1)
})

test('RPC read deadline preserves shared stdio; late replies do not poison subsequent requests; reconnect drops old ownership',async t=>{
  const f=await fixture(t),children=[]
  const spawnProcess=(exe,args,options)=>{
    assert.equal(options.env.CODEX_HOME,path.join(f.dir,'isolated-rpc'))
    const child=new EventEmitter();child.stdout=new PassThrough();child.stderr=new PassThrough();child.kills=0
    child.stdin=new Writable({write(chunk,encoding,done){
      const message=JSON.parse(chunk.toString());done()
      if(message.method==='initialize'&&args.includes('proxy'))return queueMicrotask(()=>child.emit('exit',1))
      if(message.method==='thread/read'&&message.params.slow){child.late=message.id;return}
      if(message.id!==undefined)queueMicrotask(()=>child.stdout.write(JSON.stringify({id:message.id,result:{ok:true}})+'\n'))
    }})
    child.kill=()=>{child.kills++;child.emit('exit',0);return true}
    children.push(child);return child
  }
  const codex=new Codex({roots:[f.project],spawnProcess,codexHome:path.join(f.dir,'isolated-rpc'),timeoutMs:20})
  t.after(()=>codex.close())
  await codex.ensure();assert.equal(codex.mode,'managed')
  const running=children.at(-1);codex.owned.set(ID,f.project)
  await assert.rejects(codex.request('thread/read',{threadId:ID,slow:true}),/超时/)
  assert.equal(running.kills,0);assert.equal(running.stdin.destroyed,false);assert.equal(codex.owned.has(ID),true)
  running.stdout.write(JSON.stringify({id:running.late,result:{late:true}})+'\n')
  assert.deepEqual(await codex.request('thread/read',{threadId:ID}),{ok:true})
  running.emit('exit',1);assert.equal(codex.owned.size,0)
  await codex.ensure();assert.equal(codex.mode,'managed');assert.equal(codex.owned.has(ID),false)
})

test('adding a project preserves ownership and cannot silently drop an existing root',async t=>{
  const f=await fixture(t)
  const extra=path.join(f.dir,'second')
  await mkdir(extra)
  const started=await f.codex.send({id:ID,resume:true,text:'start'})
  f.codex.extendRoots([extra,f.project])
  assert.equal(f.codex.rpc,f.rpc)
  assert.equal(await f.codex.allowed(extra),true)
  assert.throws(()=>f.codex.extendRoots([extra]))
  assert.equal(await f.codex.allowed(f.project),true)
  const steered=await f.codex.send({id:ID,expectedTurnId:started.turnId,text:'check'})
  assert.equal(steered.id,ID)
  assert.equal(f.calls.filter(c=>c.method==='turn/start').length,1)
})

test('only an explicit exact same-writer refusal can transfer an idle turn to its original desktop',async t=>{
  const opt={id:ID,text:'continue',resume:true,requestId:REQUEST,allowDesktop:true}
  for(const kind of ['exact','timeout','other','changed','disabled','selected-model']){
    const f=await fixture(t,(method,p,f)=>{
      if(method==='model/list')return {data:[{model:'test-model',displayName:'Test model'}]}
      if(method!=='thread/resume')return
      if(kind==='timeout')throw Error('request timeout')
      if(kind==='changed')f.turns.unshift({...f.turns[0],id:NEXT})
      throw Error('Codex 请求失败：thread '+(kind==='other'?OTHER:ID)+' already has an active writer')
    })
    const request={...opt,allowDesktop:kind!=='disabled',...(kind==='selected-model'?{model:'test-model'}:{})}
    if(kind==='exact'){
      const result=await f.codex.send(request)
      assert.equal(result.desktop,true)
      assert.equal(result.queued,true)
      assert.equal(f.queue.length,1)
      assert.equal(f.queue[0].clientUserMessageId,REQUEST)
      assert.equal(await f.codex.receivedTurn(ID,REQUEST),null)
      f.queue.length=0
      assert.equal(await f.codex.receivedTurn(ID,REQUEST),null)
      f.turns.unshift({id:NEXT,items:[{type:'userMessage',clientId:OTHER}]})
      assert.equal(await f.codex.receivedTurn(ID,REQUEST),null)
      f.turns[0].items[0].clientId=REQUEST
      assert.equal(await f.codex.receivedTurn(ID,REQUEST),NEXT)
    }else{
      await assert.rejects(f.codex.send(request),kind==='selected-model'?/无法远程更换模型/:/./)
      assert.equal(f.queue.length,0)
    }
    assert.equal(f.calls.some(x=>x.method==='turn/start'||x.method==='thread/start'),false)
  }
})

test('visible Codex models are validated, paginated, then forwarded to the selected original turn',async t=>{
  const f=await fixture(t,(method,p)=>{
    if(method==='model/list')return p.cursor?{data:[{id:'alt',model:'chosen',displayName:'Chosen'}]}:{
      data:[{model:'default',hidden:false,isDefault:true},{model:'hidden',hidden:true},{model:'--invalid'}],nextCursor:'one'}
  })
  assert.deepEqual((await f.codex.models()).map(x=>x.id),['default','chosen'])
  await assert.rejects(f.codex.send({id:ID,text:'check',resume:true,model:'hidden'}),/模型不可用/)
  assert.equal(f.calls.some(c=>c.method==='thread/resume'),false)
  await f.codex.send({id:ID,text:'check',resume:true,model:'chosen'})
  for(const method of ['thread/resume','turn/start'])assert.equal(f.calls.find(c=>c.method===method).params.model,'chosen')
  await assert.rejects(f.codex.send({id:ID,text:'test',expectedTurnId:NEXT,model:'chosen'}),/当前轮次/)
})
