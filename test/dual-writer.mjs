// Optional real-CLI integration test; never part of the default *.test.mjs suite.
// Run: JARVIS_CODEX_INTEGRATION=1 node --test test/dual-writer.mjs
// Set CODEX_TEST_BIN to an executable if `codex` is not on PATH.
// Both runtimes share only a fresh synthetic CODEX_HOME. All model traffic goes
// to the loopback mock below; no account, token, real task, or existing socket is used.
import test from 'node:test'
import assert from 'node:assert/strict'
import http from 'node:http'
import {spawn} from 'node:child_process'
import {mkdtemp,mkdir,realpath,writeFile,rm} from 'node:fs/promises'
import {tmpdir} from 'node:os'
import {join} from 'node:path'
import {randomUUID} from 'node:crypto'
import {Codex} from '../server/codex.mjs'
import {createApp,relayOrigin,relayPath} from '../server/app.mjs'
import {Access} from '../server/access.mjs'
import {WorkDelivery,workSubmission} from '../public/delivery.js'

const enabled=process.env.JARVIS_CODEX_INTEGRATION==='1'
const delay=ms=>new Promise(resolve=>setTimeout(resolve,ms))
const input=text=>[{type:'text',text,text_elements:[]}]

async function stopChild(child){
  if(child.exitCode!==null||child.signalCode!==null||!child.pid)return
  await new Promise(resolve=>{
    const force=setTimeout(()=>child.kill('SIGKILL'),2000)
    child.once('exit',()=>{clearTimeout(force);resolve()})
    child.stdin?.end()
  })
}

function openRpc(child){
  let sequence=0,buffer='',dead=false
  const waiting=new Map()
  const fail=error=>{
    dead=true
    for(const pending of waiting.values()){clearTimeout(pending.timer);pending.reject(error)}
    waiting.clear()
  }
  child.on('error',fail)
  child.on('exit',()=>fail(Error('Synthetic app-server exited')))
  child.stdin.on('error',fail)
  // Drain diagnostics without publishing machine-specific paths or config.
  child.stderr.on('data',()=>{})
  child.stdout.on('data',chunk=>{
    buffer+=chunk
    if(buffer.length>8*1024*1024){fail(Error('Synthetic RPC output exceeded limit'));child.kill();return}
    let end
    while((end=buffer.indexOf('\n'))>=0){
      const line=buffer.slice(0,end);buffer=buffer.slice(end+1)
      if(!line.trim())continue
      let message
      try{message=JSON.parse(line)}catch{fail(Error('Malformed synthetic RPC output'));child.kill();return}
      if(message.method&&message.id!==undefined){
        child.stdin.write(JSON.stringify({id:message.id,error:{code:-32601,message:'Integration test denies host requests'}})+'\n')
        continue
      }
      if(message.method)continue
      const pending=waiting.get(message.id)
      if(!pending)continue
      waiting.delete(message.id);clearTimeout(pending.timer)
      if(message.error)pending.reject(Object.assign(Error(message.error.message),{code:message.error.code}))
      else pending.resolve(message.result)
    }
  })
  return {
    request(method,params={}){
      if(dead)return Promise.reject(Error('Synthetic RPC is closed'))
      return new Promise((resolve,reject)=>{
        const id=++sequence,timer=setTimeout(()=>{waiting.delete(id);reject(Error('Synthetic RPC timeout: '+method))},10000)
        waiting.set(id,{resolve,reject,timer})
        child.stdin.write(JSON.stringify({id,method,params})+'\n')
      })
    },
    async initialize(){
      await this.request('initialize',{clientInfo:{name:'jarvis_dual_writer_test',version:'0.0.0'},capabilities:{experimentalApi:true}})
      child.stdin.write(JSON.stringify({method:'initialized'})+'\n')
    }
  }
}

test('two runtimes continue the same desktop UUID once and confirm its client ID',{
  skip:enabled?false:'Opt in with JARVIS_CODEX_INTEGRATION=1; requires Codex CLI and loopback listening',
  timeout:120000
},async t=>{
  const root=await realpath(await mkdtemp(join(tmpdir(),'jarvis-dual-writer-')))
  const taskHome=join(root,'codex'),project=join(root,'project'),children=new Set()
  let adapter,server,app,modelCalls=0
  const refused=[]
  const cleanup=async()=>{
    if(app)app.close();else adapter?.close()
    await Promise.all([...children].map(stopChild))
    if(server?.listening){server.closeAllConnections();await new Promise(resolve=>server.close(resolve))}
    await rm(root,{recursive:true,force:true})
  }
  t.after(cleanup)
  await mkdir(taskHome);await mkdir(project)
  await writeFile(join(project,'README.txt'),'Synthetic Codex protocol fixture. No tools or external resources are needed.\n')
  server=http.createServer(async(req,res)=>{
    let size=0
    for await(const chunk of req){size+=chunk.length;if(size>2*1024*1024){refused.push('oversized');res.writeHead(413).end();return}}
    if(req.method!=='POST'||req.url!=='/v1/responses'){
      refused.push(`${req.method} ${req.url?.split('?')[0]}`)
      res.writeHead(403,{'content-type':'application/json'}).end(JSON.stringify({error:{message:'Only the local mock Responses endpoint is allowed'}}));return
    }
    const n=++modelCalls,id='resp_'+n
    const item={id:'msg_'+n,type:'message',role:'assistant',status:'completed',content:[{type:'output_text',text:'SYNTHETIC_OK',annotations:[]}]}
    res.writeHead(200,{'content-type':'text/event-stream','cache-control':'no-cache','connection':'close'})
    const emit=value=>res.write('data: '+JSON.stringify(value)+'\n\n')
    emit({type:'response.created',response:{id,object:'response',status:'in_progress',model:'mock-model',output:[]}})
    emit({type:'response.output_item.added',output_index:0,item:{...item,status:'in_progress',content:[]}})
    emit({type:'response.content_part.added',item_id:item.id,output_index:0,content_index:0,part:{type:'output_text',text:'',annotations:[]}})
    emit({type:'response.output_text.delta',item_id:item.id,output_index:0,content_index:0,delta:'SYNTHETIC_OK'})
    emit({type:'response.output_text.done',item_id:item.id,output_index:0,content_index:0,text:'SYNTHETIC_OK'})
    emit({type:'response.content_part.done',item_id:item.id,output_index:0,content_index:0,part:item.content[0]})
    emit({type:'response.output_item.done',output_index:0,item})
    emit({type:'response.completed',response:{id,object:'response',status:'completed',model:'mock-model',output:[item],usage:{input_tokens:10,output_tokens:3,total_tokens:13}}})
    res.end()
  })
  server.on('connect',(_req,socket)=>{refused.push('CONNECT');socket.end('HTTP/1.1 403 Forbidden\r\n\r\n')})
  await new Promise((resolve,reject)=>{server.once('error',reject);server.listen(0,'127.0.0.1',resolve)})
  const proxy='http://127.0.0.1:'+server.address().port
  await writeFile(join(taskHome,'config.toml'),`model_provider = "jarvis_mock"
model = "mock-model"
approval_policy = "never"
sandbox_mode = "workspace-write"
[model_providers.jarvis_mock]
name = "Local integration fixture"
base_url = "${proxy}/v1"
wire_api = "responses"
requires_openai_auth = false
supports_websockets = false
[features]
shell_tool = false
unified_exec = false
apps = false
plugins = false
multi_agent = false
hooks = false
memories = false
[analytics]
enabled = false
`,{mode:0o600})
  // Deliberately do not inherit credentials, user config overrides, or a model proxy.
  const env={PATH:process.env.PATH||'/usr/bin:/bin',LANG:'en_US.UTF-8',TMPDIR:tmpdir(),CODEX_HOME:taskHome,
    HTTP_PROXY:proxy,HTTPS_PROXY:proxy,ALL_PROXY:proxy,http_proxy:proxy,https_proxy:proxy,all_proxy:proxy,
    NO_PROXY:'127.0.0.1,localhost',no_proxy:'127.0.0.1,localhost'}
  const executable=process.env.CODEX_TEST_BIN||'codex'
  const launch=(file,args,options={})=>{
    const child=spawn(file,args,{...options,cwd:project,env,stdio:['pipe','pipe','pipe'],shell:false})
    children.add(child);child.once('exit',()=>children.delete(child));return child
  }
  const a=openRpc(launch(executable,['app-server','--stdio']))
  await a.initialize()
  const started=await a.request('thread/start',{cwd:project,model:'mock-model',modelProvider:'jarvis_mock',approvalPolicy:'never',approvalsReviewer:'user',sandbox:'workspace-write',
    environments:[{environmentId:'local',cwd:project,runtimeWorkspaceRoots:[project]}]})
  const id=started.thread.id,firstRequestId=randomUUID()
  const first=await a.request('turn/start',{threadId:id,input:input('Return SYNTHETIC_OK. Do not use tools.'),clientUserMessageId:firstRequestId})
  const turns=async rpc=>(await rpc.request('thread/turns/list',{threadId:id,itemsView:'full',sortDirection:'desc',limit:100})).data
  const firstDeadline=Date.now()+20000
  while(true){
    const list=await turns(a)
    if(list.some(turn=>turn.id===first.turn.id&&turn.status==='completed'))break
    assert.ok(Date.now()<firstDeadline,'A must finish its synthetic initial turn')
    await delay(200)
  }
  assert.equal((await a.request('thread/read',{threadId:id,includeTurns:false})).thread.status.type,'idle')
  adapter=new Codex({roots:[project],codexHome:taskHome,executable,socketPath:join(root,'absent-control.sock'),timeoutMs:10000,spawnProcess:launch})
  const before=await adapter.read(id)
  assert.equal(before.thread.id,id)
  assert.equal(adapter.mode,'managed','B must be an independent stdio runtime, not a proxy to A')
  assert.equal(typeof adapter.receivedTurn,'function','Codex.receivedTurn is required')
  const requestId=randomUUID(),marker='JARVIS_DUAL_'+randomUUID()
  assert.equal(await adapter.receivedTurn(id,requestId),null,'An unseen request must not be reported as received')
  const state=join(root,'state'),access=new Access(state)
  access.save({...access.state,roots:[project]})
  app=createApp({state,root,projects:[{cwd:project,name:'Synthetic'}],adminOrigin:'http://127.0.0.1:1',
    desktop:{close(){}},makeCodex:()=>adapter,relayOnly:true})
  const device=randomUUID(),session=randomUUID()
  app.access.state.devices=[{id:device,name:'Synthetic',admin:false,origin:relayOrigin}]
  app.access.sessions.set(session,{id:device,origin:relayOrigin,expires:Date.now()+90000})
  await new Promise((ok,bad)=>{app.relay.once('error',bad);app.relay.listen(0,'127.0.0.1',ok)})
  let mutations=0
  async function api(route,data){
    if(!data.op)mutations++
    // Only loopback is dialled. Host and Origin reproduce the relay contract.
    const res=await new Promise((ok,bad)=>{
      const req=http.request({hostname:'127.0.0.1',port:app.relay.address().port,path:relayPath+'api/'+route,
        method:'POST',headers:{Host:new URL(relayOrigin).host,Origin:relayOrigin,'X-Jarvis':'1',
          Authorization:'Bearer '+session,'Content-Type':'application/json'}},ok)
      req.once('error',bad);req.end(JSON.stringify(data))
    })
    const chunks=[]
    for await(const part of res)chunks.push(part)
    const body=JSON.parse(Buffer.concat(chunks))
    assert.equal(res.statusCode,200,body.error)
    return body
  }
  const client=new WorkDelivery({api,uuid:()=>requestId,storage:null})
  client.bind(device)
  const submit=workSubmission({id,cwd:project,thread:before.thread,text:`Return SYNTHETIC_OK for ${marker}. Do not use tools.`,modern:true})
  assert.equal(submit.route,'send')
  submit.payload.allowDesktop=true
  const queuedAt=Date.now()
  await client.submit({...submit,cwd:project,modern:true})
  while(client.record.status==='pending'&&Date.now()-queuedAt<15000){await delay(150);await client.check(true)}
  const receipt=client.record
  assert.equal(receipt.id,id,receipt.error)
  assert.ok(['queued','accepted'].includes(receipt.status),receipt.error)
  assert.equal(receipt.desktop,true)
  assert.equal(receipt.requestId,requestId)
  t.diagnostic('B safely queued one request while A retained the completed original thread.')
  let actualTurnId=null,observedAt=null,aTurns=[],bTurns=[]
  const deadline=queuedAt+45000
  while(Date.now()<deadline){
    await client.check()
    const seen=client.record.status==='accepted'?client.record.turnId:null
    const [owner,reader]=await Promise.all([turns(a),turns(adapter)])
    if(seen){
      if(actualTurnId)assert.equal(seen,actualTurnId,'The correlated turn ID must remain stable')
      else observedAt=Date.now()-queuedAt
      actualTurnId=seen
    }
    aTurns=owner;bTurns=reader
    // Observe at least 15 seconds, including the desktop queue poll interval.
    if(actualTurnId&&owner.some(turn=>turn.id===actualTurnId&&turn.status==='completed')&&Date.now()-queuedAt>=15000)break
    await delay(500)
  }
  assert.ok(actualTurnId,'A must consume the queued request and expose its exact client ID within 45 seconds')
  assert.notEqual(actualTurnId,first.turn.id,'The request must append a new turn inside the original thread')
  const matching=list=>list.flatMap(turn=>(turn.items||[]).filter(item=>item.type==='userMessage'&&item.clientId===requestId).map(item=>({turn,item})))
  for(const [name,list] of [['A',aTurns],['B',bTurns]]){
    const matches=matching(list)
    assert.equal(matches.length,1,`${name} must see exactly one user item with the submitted client ID`)
    assert.equal(matches[0].turn.id,actualTurnId)
    assert.equal(matches[0].turn.status,'completed')
    assert.ok(matches[0].item.content.some(part=>part.type==='text'&&part.text.includes(marker)))
    assert.equal(list.length,2,`${name} must see exactly the initial and appended turns`)
  }
  for(const rpc of [a,adapter]){
    assert.equal((await rpc.request('thread/read',{threadId:id,includeTurns:false})).thread.id,id)
    assert.equal((await rpc.request('thread/queue/list',{threadId:id,limit:100})).data.length,0)
  }
  for(const view of [{},{itemsView:'full'},{itemsView:'summary'}]){
    const list=(await adapter.request('thread/turns/list',{threadId:id,limit:1,...view})).data
    assert.equal(matching(list).length,1,'The latest paginated turn must retain the client ID')
  }
  assert.equal(await adapter.receivedTurn(id,randomUUID()),null,'Unrelated UUIDs must never confirm delivery')
  assert.deepEqual(refused,[],'No external/proxy endpoint may be requested')
  assert.equal(mutations,1,'One submission, all other calls must be status reads')
  assert.equal(modelCalls,2,'Exactly the initial and the once-consumed queued turn may call the local mock')
  t.diagnostic(`Confirmed original UUID, one appended turn, exact client ID, and two local model calls; receipt observed after ${observedAt} ms.`)
})
