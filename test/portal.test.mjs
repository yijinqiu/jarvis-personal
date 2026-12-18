import test from 'node:test'
import assert from 'node:assert/strict'
import {generateKeyPairSync,sign} from 'node:crypto'
import {mkdtempSync,rmSync,readFileSync} from 'node:fs'
import {tmpdir} from 'node:os'
import {join} from 'node:path'
import {Readable} from 'node:stream'
import {createApp,relayOrigin} from '../server/app.mjs'

// Test the actual request handlers without binding a port or starting any host process.
function fixture(t,options={}){
  const state=mkdtempSync(join(tmpdir(),'jarvis-portal-'))
  t.after(()=>rmSync(state,{recursive:true,force:true}))
  const adminOrigin='http://127.0.0.1:12345',origin='https://mac.example.ts.net:8443'
  const calls={configure:[],query:[],confirm:[],reply:[],cancel:[],speech:[],settings:[]}
  const house={
    setup:()=>({configured:true,url:'https://ha.example.test',entities:['light.desk']}),
    configure(data){calls.configure.push(data);return this.setup()},
    query(text,id){
      calls.query.push({text,id})
      return text==='打开台灯'?{text:'请确认',action:{id:'one-time',label:'打开台灯'}}:null
    },
    confirm(action,id){calls.confirm.push({action,id});return {text:'台灯已开启'}}
  }
  const assistant={
    reply(input,id){calls.reply.push({input,id});return {text:'打开台灯'}},
    cancel(id){calls.cancel.push(id)},close(){}
  }
  const speech={available:true,recognize(bytes){calls.speech.push(bytes);return {text:'打开台灯'}},close(){}}
  const desktop={status:{available:true},command(value){calls.settings.push(value)},disconnect(){},close(){}}
  const app=createApp({state,adminOrigin,origin,root:process.cwd(),projects:[],makeCodex:()=>({close(){}}),
    assistant,speech,house,desktop,...options})
  t.after(()=>app.close())
  const access=app.access
  function identity(local){
    const {publicKey,privateKey}=generateKeyPairSync('ec',{namedCurve:'prime256v1'})
    if(!local)access.issue(false)
    const {id}=access.enroll({name:local?'Mac':'iPad',code:local?access.issue(true):'0012',
      transient:local,key:publicKey.export({format:'jwk'})},local)
    const {nonce}=access.challenge({id},local,local?adminOrigin:origin)
    const signature=sign('sha256',Buffer.from('jarvis-v1:'+id+':'+nonce),
      {key:privateKey,dsaEncoding:'ieee-p1363'}).toString('base64url')
    return {local,id,...access.login({id,signature},local,local?adminOrigin:origin)}
  }
  access.setPin('0012')
  const mac=identity(true),remote=identity(false)
  async function post(client,route,body={},overrides={}){
    const base=client.relay?relayOrigin:client.local?adminOrigin:origin
    const server=client.relay?app.relay:client.local?app.local:app.remote
    const req=body instanceof Readable?body:Readable.from([
      Buffer.isBuffer(body)?body:Buffer.from(JSON.stringify(body))
    ])
    req.url=(client.relay?'/jarvis':'')+'/api/'+route
    req.method='POST'
    req.headers={host:new URL(base).host,origin:base,'x-jarvis':'1',
      authorization:'Bearer '+client.token,...overrides}
    const res={setHeader(){},writeHead(status,headers){this.status=status;this.headers=headers},end(data){this.data=Buffer.isBuffer(data)?data:JSON.parse(data)}}
    await server.listeners('request')[0](req,res)
    return {status:res.status,data:res.data,...(Buffer.isBuffer(res.data)?{headers:res.headers}:{})}
  }
  function relayClient(id,manager=false){
    access.state.devices.push({...access.device(remote.id,false),id,origin:relayOrigin,manager})
    access.sessions.set(id,{id,origin:relayOrigin,expires:Date.now()+120000})
    return {relay:true,token:id,id}
  }
  return {app,calls,access,mac,remote,post,relayClient}
}

test('云端采集器只能更新监控数据，只有已认证用户可以读取',async t=>{
  let sample=null
  const serverMetrics={snapshot:()=>sample,accept(bytes,signature){
    if(signature!=='test-only'||bytes.toString()!=='{"cpu":30}')return false
    sample={cpu:30};return true
  }}
  const {post,mac,remote}=fixture(t,{serverMetrics})
  const cloud={relay:true},signed={'x-jarvis-metrics':'test-only'}
  assert.equal((await post(mac,'me')).data.portal.serverMetrics,null)
  for(const d of [mac,remote])assert.equal((await post(d,'host-metrics',{cpu:30},signed)).status,404)
  assert.equal((await post(cloud,'host-metrics',{cpu:30})).status,403)
  assert.equal((await post(cloud,'host-metrics',Buffer.alloc(65537),signed)).status,413)
  assert.deepEqual(await post(cloud,'host-metrics',{cpu:30},signed),{status:200,data:{accepted:true}})
  assert.equal((await post(cloud,'me',{},signed)).status,401)
  for(const d of [mac,remote])assert.deepEqual((await post(d,'me')).data.portal.serverMetrics,{cpu:30})
})

test('中继模式下本机不再开放四位码配对，关闭连接后不提供二维码',async t=>{
  const {post,mac,remote,access}=fixture(t,{relayOnly:true})
  for(const route of ['pin','pair','cancel-pair'])assert.equal((await post(mac,route,{pin:'1234'})).status,404)
  assert.equal((await post(mac,'relay-qr')).status,409)
  assert.equal((await post(remote,'relay-qr')).status,404)
  assert.equal(access.pair,null)
})

test('可选专网只允许新审批，切断专网清理其登录和桌面票据，保留中继及本机',async t=>{
  const calls=[]
  const {app,post,mac,remote,access}=fixture(t,{network:async enable=>{calls.push(enable);return {}}})
  const base='https://mac.example.ts.net:8443'
  const get=async url=>{
    const res={setHeader(){},writeHead(status){this.status=status},end(data){this.data=String(data)}}
    await app.remote.listeners('request')[0]({method:'GET',url,headers:{host:'127.0.0.1:47833'}},res)
    return res
  }
  assert.match((await get('/')).data,/data-entry="tailnet"/)
  assert.equal(JSON.parse((await get('/manifest.webmanifest')).data).id,'/')
  assert.equal((await post(mac,'me')).data.portal.tailnet,true)
  assert.equal((await post(mac,'network',{enable:'false'})).status,400)
  assert.equal((await post(mac,'network',{enable:true})).status,200)
  assert.equal((await post(mac,'pin',{pin:'1234'})).status,404)
  assert.equal((await post(remote,'enroll',{code:'0012'})).status,403)
  assert.equal((await post(remote,'challenge',{id:remote.id})).status,401)
  async function authorize(client){
    const {publicKey,privateKey}=generateKeyPairSync('ec',{namedCurve:'prime256v1'})
    const req=(await post(client,'request-access',{name:'Test',key:publicKey.export({format:'jwk'})})).data
    const review=(await post(mac,'review-access',{code:req.code})).data
    assert.equal((await post(mac,'decide-access',{...review,approve:true})).status,200)
    const {id}=(await post(client,'wait-access',{secret:req.secret})).data
    const {nonce}=(await post(client,'challenge',{id})).data
    const signature=sign('sha256',Buffer.from('jarvis-v1:'+id+':'+nonce),
      {key:privateKey,dsaEncoding:'ieee-p1363'}).toString('base64url')
    return {...client,id,token:(await post(client,'login',{id,signature})).data.token}
  }
  const pc=await authorize({}), phone=await authorize({relay:true})
  assert.equal((await post(pc,'network',{enable:false})).status,404)
  assert.equal((await post(phone,'network',{enable:false})).status,404)
  assert.deepEqual(calls,[true])
  assert.equal((await post(phone,'challenge',{id:pc.id})).status,401)
  const one=(await post(pc,'desktop')).data.ticket,two=(await post(phone,'desktop')).data.ticket
  assert.ok(one&&two)
  await post(pc,'challenge',{id:pc.id})
  app.setOrigin('')
  assert.equal((await get('/')).status,403)
  assert.equal(access.pending.has(pc.id),false)
  app.setOrigin(base)
  assert.equal(access.redeem(one,false,base),undefined)
  assert.equal(access.redeem(two,false,relayOrigin).id,phone.id)
  assert.equal((await post(pc,'me')).status,401)
  assert.equal((await post(mac,'me')).status,200)
  assert.equal((await post(phone,'me')).status,200)
})

test('portal exposes capabilities but keeps Home Assistant configuration and host settings on the Mac',async t=>{
  const {post,calls,mac,remote}=fixture(t)
  const host=(await post(mac,'me')).data.portal
  assert.equal(host.house.url,'https://ha.example.test')
  assert.deepEqual(host.house.entities,['light.desk'])
  const paired=(await post(remote,'me')).data.portal
  assert.equal(paired.speech,true)
  assert.deepEqual(paired.house,{configured:true})
  const config={url:'https://ha.example.test',token:'test-only',entities:['light.desk']}
  assert.equal((await post(remote,'house',config)).status,404)
  assert.equal((await post(remote,'house',{clear:true})).status,404)
  assert.equal((await post(remote,'desktop-settings')).status,404)
  assert.equal((await post({...remote,local:true},'house',config)).status,401)
  assert.equal((await post({...mac,local:false},'me')).status,401)
  assert.deepEqual(calls.configure,[])
  assert.deepEqual(calls.settings,[])
  const configured=await post(mac,'house',config)
  assert.equal(configured.status,200)
  assert.ok(!JSON.stringify(configured.data).includes(config.token))
  assert.equal((await post(mac,'house',{clear:true})).status,200)
  assert.deepEqual(calls.configure,[config,{clear:true}])
  assert.equal((await post(mac,'desktop-settings')).status,200)
  assert.deepEqual(calls.settings,[{type:'localSettings'}])
})

test('only a device chat command can propose an action, and confirmation uses the authenticated device',async t=>{
  const {post,calls,mac,remote}=fixture(t)
  const input={text:'打开台灯',mode:'chat',deviceId:mac.id}
  const proposal=await post(remote,'answer',input)
  assert.equal(proposal.status,200)
  assert.equal(proposal.data.house,true)
  assert.ok(!proposal.data.chat)
  assert.equal(proposal.data.action.id,'one-time')
  assert.deepEqual(calls.query,[{text:input.text,id:remote.id}])
  assert.deepEqual(calls.reply,[])
  assert.deepEqual(calls.confirm,[])
  const body={id:proposal.data.action.id,deviceId:mac.id}
  assert.equal((await post(remote,'confirm-light',body,{authorization:''})).status,401)
  assert.equal((await post(remote,'confirm-light',body,{origin:'https://other.test'})).status,403)
  assert.deepEqual(calls.confirm,[])
  const done=await post(remote,'confirm-light',body)
  assert.equal(done.status,200)
  assert.equal(done.data.text,'台灯已开启')
  assert.deepEqual(calls.confirm,[{action:'one-time',id:remote.id}])
})

test('model replies and transcript summaries are never reinterpreted as home controls',async t=>{
  const {post,calls,mac,remote}=fixture(t)
  const input={mode:'chat',text:'你好',history:[{role:'user',text:'打开台灯'}]}
  const answer=await post(remote,'answer',input)
  assert.equal(answer.data.chat,true)
  assert.ok(!answer.data.house)
  assert.equal(answer.data.text,'打开台灯')
  const summary={mode:'summary',text:'打开台灯'}
  assert.equal((await post(mac,'answer',summary)).data.text,'打开台灯')
  assert.equal((await post(remote,'answer',{...summary,mode:'control'})).status,400)
  assert.deepEqual(calls.query,[{text:'你好',id:remote.id}])
  assert.deepEqual(calls.confirm,[])
  assert.deepEqual(calls.reply,[{input,id:remote.id},{input:summary,id:mac.id}])
  assert.equal((await post(remote,'cancel-answer',{deviceId:mac.id})).status,200)
  assert.deepEqual(calls.cancel,[remote.id])
})

test('首页发现刚新增的 3D 打印项目，确认后增量同步文件、会话和已有授权',async t=>{
  function project(name){
    const cwd=mkdtempSync(join(tmpdir(),'jarvis-project-'))
    t.after(()=>rmSync(cwd,{recursive:true,force:true}))
    return {cwd,name}
  }
  const site=project('网站'),print=project('硬件产品设计及3d打印实现'),other=project('其他项目')
  let projects=[site],closed=0
  const {post,mac,remote,calls,access}=fixture(t,{
    discover:()=>({projects,warnings:[]}),
    makeCodex:roots=>({
      close(){closed++},extendRoots(next){roots=next},
      list:async()=>({threads:roots.map(cwd=>({cwd,status:'active'}))})
    })
  })
  const me=(await post(mac,'me')).data
  assert.equal(me.portal.workspaceSync,true)
  assert.deepEqual(me.projects,[site])
  assert.equal((await post(mac,'projects',{roots:[site.cwd]})).status,200)
  const {version}=(await post(remote,'threads')).data
  const initial=closed
  projects=[other,print,site]
  const chat={mode:'chat',background:true,text:'工作区没有及时更新所有项目 我的3d打印项目就看不到'}
  const scan=await post(mac,'answer',chat)
  assert.equal(scan.status,200)
  assert.equal(scan.data.workspace,true)
  const [row]=scan.data.rows
  assert.ok(row.ticket)
  assert.deepEqual(scan.data.rows,[{...print,active:false,ticket:row.ticket}])
  const connect={mode:'workspace',op:'connect',ticket:row.ticket}
  const guest=(await post(remote,'answer',chat)).data
  assert.deepEqual(guest.rows,[{...site,active:true}])
  assert.doesNotMatch(JSON.stringify(guest),/打印|其他项目|ticket/)
  assert.deepEqual((await post(remote,'me')).data.projects,[site])
  assert.equal((await post(remote,'answer',connect)).status,403)
  assert.equal((await post(remote,'list',{cwd:print.cwd})).status,403)
  assert.deepEqual(access.state.roots,[site.cwd])
  assert.equal((await post(mac,'answer',connect)).data.rows[0].active,true)
  assert.equal((await post(mac,'answer',connect)).status,409)
  assert.deepEqual(access.state.roots,[site.cwd,print.cwd])
  assert.deepEqual((await post(remote,'me')).data.roots,access.state.roots)
  assert.equal((await post(remote,'list',{cwd:print.cwd})).status,200)
  assert.equal((await post(remote,'list',{cwd:other.cwd})).status,403)
  const changed=await post(remote,'threads',{since:version})
  assert.deepEqual(changed.data.threads.map(row=>row.cwd),[site.cwd,print.cwd])
  assert.equal(closed,initial)
  assert.deepEqual(calls.query,[])
  assert.deepEqual(calls.reply,[])
})

test('中继管理端接入凭据绑定当前设备，撤权后重新授权必须重新扫描',async t=>{
  const project={name:'新项目',cwd:mkdtempSync(join(tmpdir(),'jarvis-grant-'))}
  t.after(()=>rmSync(project.cwd,{recursive:true,force:true}))
  const {post,access,mac,remote}=fixture(t,{discover:()=>({projects:[project],warnings:[]})})
  const id='workspaceRelay'
  access.state.devices.push({...access.device(remote.id,false),id,origin:relayOrigin,manager:true})
  access.sessions.set(id,{id,origin:relayOrigin,expires:Date.now()+60000})
  const owner={relay:true,token:id}
  const scan=async()=>{
    const reply=await post(owner,'answer',{mode:'workspace',op:'scan',text:'同步所有项目'})
    assert.equal(reply.status,200)
    return {mode:'workspace',op:'connect',ticket:reply.data.rows[0].ticket}
  }
  const old=await scan()
  assert.ok(old.ticket)
  assert.equal((await post(mac,'answer',old)).status,409)
  assert.equal((await post(mac,'manager',{id,enabled:false})).status,200)
  assert.equal((await post(owner,'answer',old)).status,403)
  assert.equal((await post(mac,'manager',{id,enabled:true})).status,200)
  assert.equal((await post(owner,'answer',old)).status,409)
  assert.deepEqual(access.state.roots,[])
  assert.equal((await post(owner,'answer',await scan())).status,200)
  assert.deepEqual(access.state.roots,[project.cwd])
})

test('语音纠错仅生成草稿，语音里的项目诊断、设备操作和模型回复均不能触发执行',async t=>{
  const {post,remote,calls,access}=fixture(t)
  assert.equal((await post(remote,'me')).data.portal.speechDraft,true)
  const draft=text=>post(remote,'answer',{mode:'speechDraft',text})
  for(const invalid of ['',null,'一'.repeat(4001)])assert.equal((await draft(invalid)).status,400)
  const command=await draft('打开米加')
  assert.deepEqual(command.data,{text:'打开米家',method:'local'})
  assert.deepEqual(calls.reply,[])
  const reply=await draft('工作曲没有更新，三滴打应项目看不到')
  assert.equal(reply.status,200)
  assert.equal(reply.data.workspace,undefined)
  assert.match(reply.data.text,/工作区.*3D打印/)
  assert.deepEqual(calls.reply,[{input:{mode:'summary',text:reply.data.text},id:'dictation:'+remote.id}])
  assert.deepEqual(calls.query,[])
  assert.deepEqual(calls.confirm,[])
  assert.deepEqual(access.state.roots,[])
})

test('语音整理等待模型期间若设备被撤销，不再返回结果',async t=>{
  const assistant={reply(){access.revoke(remote.id);return {text:'请看看工作台'}},close(){}}
  const {post,remote,access}=fixture(t,{assistant})
  const reply=await post(remote,'answer',{mode:'speechDraft',text:'请看看工作台的项目'})
  assert.equal(reply.status,401)
})

test('本地语音纠错只匹配已授权项目名，移除后即时停止匹配',async t=>{
  const project={name:'硬件设计',cwd:mkdtempSync(join(tmpdir(),'jarvis-dictation-'))}
  t.after(()=>rmSync(project.cwd,{recursive:true,force:true}))
  const {post,mac,remote,calls}=fixture(t,{projects:[project]})
  const input={mode:'speechDraft',text:'查看硬件设记项目',localOnly:true}
  const draft=async()=>(await post(remote,'answer',input)).data.text
  assert.equal(await draft(),input.text)
  assert.equal((await post(mac,'projects',{roots:[project.cwd]})).status,200)
  assert.equal(await draft(),'查看硬件设计项目')
  assert.equal((await post(mac,'projects',{roots:[]})).status,200)
  assert.equal(await draft(),input.text)
  assert.deepEqual(calls.reply,[])
})

test('speech accepts only authenticated bounded PCM and rechecks access after upload',async t=>{
  const {post,calls,access,remote}=fixture(t)
  const pcm=Buffer.from([0,255,0,200,42,0])
  assert.equal((await post(remote,'speech',pcm,{'x-jarvis':'0'})).status,403)
  assert.equal((await post(remote,'speech',pcm,{authorization:''})).status,401)
  assert.equal((await post(remote,'speech',Buffer.alloc(46*32000+2))).status,413)
  assert.deepEqual(calls.speech,[])
  const transcript=await post(remote,'speech',pcm)
  assert.equal(transcript.data.text,'打开台灯')
  assert.deepEqual(calls.speech,[pcm])
  assert.deepEqual(calls.query,[])
  assert.deepEqual(calls.reply,[])
  const interrupted=Readable.from((async function*(){
    yield pcm
    access.revoke(remote.id)
    yield pcm
  })())
  assert.equal((await post(remote,'speech',interrupted)).status,401)
  assert.equal(calls.speech.length,1)
})

test('the optional relay never accepts PIN or private tokens, binds the approved PC to its web origin and denies host management',async t=>{
  const {app,post,mac,remote}=fixture(t)
  const pc={relay:true}
  assert.equal(app.relay.listening,false)
  const get=async host=>{
    const res={setHeader(){},writeHead(status){this.status=status},end(data){this.data=String(data)}}
    await app.relay.listeners('request')[0]({method:'GET',url:'/jarvis/',headers:{host}},res)
    return res
  }
  assert.equal((await get('invalid.example')).status,403)
  assert.match((await get('relay.example.com')).data,/data-entry="relay"/)
  assert.equal((await post(pc,'me')).status,401)
  assert.equal((await post(pc,'enroll',{code:'0012'})).status,403)
  assert.equal((await post({...remote,relay:true},'me')).status,401)
  assert.equal((await post(remote,'approver',{id:remote.id,enabled:true})).status,404)
  assert.equal((await post(mac,'approver',{id:remote.id,enabled:true})).status,200)
  const {publicKey,privateKey}=generateKeyPairSync('ec',{namedCurve:'prime256v1'})
  const params={name:'MacBook Pro',key:publicKey.export({format:'jwk'})}
  const req=(await post(pc,'request-access',params)).data
  assert.match(req.code,/^[0-9]{8}$/)
  assert.equal((await post(remote,'wait-access',{secret:req.secret})).status,404)
  const details=(await post(remote,'review-access',{code:req.code})).data
  assert.equal(details.origin,relayOrigin)
  assert.equal((await post(remote,'decide-access',{...details,approve:true})).status,200)
  const {id}=(await post(pc,'wait-access',{secret:req.secret})).data
  assert.equal((await post(remote,'challenge',{id})).status,401)
  const {nonce}=(await post(pc,'challenge',{id})).data
  const signature=sign('sha256',Buffer.from('jarvis-v1:'+id+':'+nonce),
    {key:privateKey,dsaEncoding:'ieee-p1363'}).toString('base64url')
  pc.token=(await post(pc,'login',{id,signature})).data.token
  const me=(await post(pc,'me')).data
  assert.equal(me.admin,false);assert.equal(me.portal.publicRelay,true)
  assert.equal(me.portal.canApprove,false);assert.equal(me.portal.relay,undefined)
  assert.equal((await post(pc,'approver',{id,enabled:true})).status,404)
  assert.equal((await post(pc,'relay',{enable:true})).status,404)
  assert.equal((await post(pc,'review-access',{code:req.code})).status,403)
  const {ticket}=(await post(pc,'desktop')).data
  assert.ok(ticket)
  assert.equal(app.access.redeem(ticket,false,'https://mac.example.ts.net:8443'),undefined)
  assert.equal(app.access.redeem(ticket,false,relayOrigin).id,id)
  assert.equal((await post(mac,'revoke',{id})).status,200)
  assert.equal((await post(pc,'me')).status,401)
})

test('extra status is opt-in at the Mac only, and disabling it invalidates snapshots',async t=>{
  const {app,post,mac,remote}=fixture(t)
  assert.equal((await post(remote,'me')).data.portal.monitor,false)
  assert.equal((await post(remote,'monitor',{enabled:true})).status,404)
  assert.equal((await post(mac,'monitor',{enabled:'true'})).status,400)
  assert.equal((await post(mac,'monitor',{enabled:true})).status,200)
  assert.equal((await post(remote,'me')).data.portal.monitor,true)
  const {version}=(await post(remote,'threads')).data
  assert.equal((await post(remote,'threads',{since:version})).data.unchanged,true)
  assert.equal((await post(mac,'monitor',{enabled:false})).status,200)
  assert.equal((await post(remote,'me')).data.portal.monitor,false)
  assert.equal(app.access.state.roots.length,0)
})

test('Manager is explicitly granted by the local window, can administer projects and loses authority immediately',async t=>{
  const {app,mac,remote,post}=fixture(t,{makeCodex:()=>({
    statusOnly:async()=>[{name:'不可见名称',active:2,updatedAt:1}],close(){}
  })})
  const id=remote.id
  assert.deepEqual((await post(remote,'threads')).data.observed,[{name:'其他工作区',active:2}])
  for(const name of ['manage-devices','manager','manage-monitor','manage-projects','lan-lights']){
    assert.equal((await post(remote,name,{id,enabled:true})).status,404)
  }
  assert.equal((await post(mac,'manager',{id,enabled:true})).data.manager,true)
  const me=(await post(remote,'me')).data
  assert.equal(me.admin,false)
  assert.ok(me.portal.canApprove&&me.portal.manager&&me.devices.some(d=>d.online))
  assert.equal((await post(remote,'manage-projects',{roots:['/etc']})).status,400)
  assert.equal((await post(remote,'manage-projects',{roots:[]})).status,200)
  assert.equal((await post(remote,'manage-monitor',{enabled:true})).status,200)
  assert.equal((await post(remote,'threads')).data.observed[0].name,'不可见名称')
  assert.equal((await post(remote,'manage-devices',{id:mac.id})).status,403)
  assert.equal((await post(remote,'lan-lights',{lights:[]})).status,404)
  assert.equal((await post(remote,'desktop-settings')).status,404)
  assert.equal((await post(remote,'relay',{enable:true})).status,404)
  assert.equal((await post(mac,'manager',{id,enabled:false})).status,200)
  assert.equal((await post(remote,'manage-monitor',{enabled:false})).status,404)
  assert.equal((await post(remote,'me')).data.portal.canApprove,false)
  assert.deepEqual(app.access.state.roots,[])
})

test('Mac requests require independent confirmation and respect a local stop before execution',async t=>{
  const calls=[]
  const desktop={status:{available:true,enabled:true,inputEnabled:true},close(){}}
  const {mac,remote,post}=fixture(t,{desktop,macActions:{
    propose(text,id){calls.push({text,id});return {id:'test',label:'打开备忘录'}},
    async execute(token,id){calls.push({token,id});return {message:'已提交'}}
  }})
  const body={text:'打开备忘录',mode:'chat',deviceId:mac.id}
  const proposal=(await post(remote,'answer',body)).data
  assert.equal(proposal.mac,true)
  assert.deepEqual(calls,[{text:body.text,id:remote.id}])
  desktop.status.inputEnabled=false
  assert.equal((await post(remote,'confirm-mac',{id:'test'})).status,403)
  assert.equal(calls.length,1)
  desktop.status.inputEnabled=true
  assert.equal((await post(remote,'confirm-mac',{id:'test',deviceId:mac.id})).data.text,'已提交')
  assert.deepEqual(calls[1],{id:remote.id,token:'test'})
})

test('A local stop during Mac action preparation cancels the effect',async t=>{
  const desktop={status:{available:true,enabled:true,inputEnabled:true},close(){}}
  let executed=false
  const {remote,post}=fixture(t,{desktop,macActions:{
    async execute(token,id,authorize){
      desktop.status.inputEnabled=false
      authorize()
      executed=true
      return {message:'unexpected'}
    }
  }})
  assert.equal((await post(remote,'confirm-mac',{id:'test'})).status,403)
  assert.equal(executed,false)
})

test('LAN lamp configuration stays local and commands never pass through the model or optional gateway',async t=>{
  const calls=[]
  const lan={setup:()=>({lights:[{name:'台灯',ip:'192.168.0.20'}],configured:true}),
    configure:b=>({configured:true}),query:(text,id)=>({text:'请选择',action:{id:'lamp',label:'打开台灯'}}),
    confirm:(token,id)=>{calls.push({token,id});return {text:'已开启'}}}
  const {mac,remote,post,calls:others}=fixture(t,{lan})
  assert.equal((await post(mac,'me')).data.portal.lan.lights.length,1)
  assert.deepEqual((await post(remote,'me')).data.portal.lan,{configured:true})
  assert.equal((await post(remote,'lan-lights',{lights:[]})).status,404)
  const data=(await post(remote,'answer',{text:'打开台灯',mode:'chat'})).data
  assert.equal(data.lan,true)
  assert.equal((await post(remote,'confirm-lan',{id:data.action.id,deviceId:mac.id})).data.text,'已开启')
  assert.deepEqual(calls,[{token:'lamp',id:remote.id}])
  assert.equal(others.query.length+others.reply.length,0)
})

test('手表审批绑定中继，只返回已授权任务数量和最近结果，不能升级为控制设备',async t=>{
  const jobs={activeCount:2,retain(){},cancel(){},close(){}}
  const cwd=mkdtempSync(join(tmpdir(),'jarvis-watch-project-'))
  t.after(()=>rmSync(cwd,{recursive:true,force:true}))
  let codex
  const {post,mac,remote,access,calls}=fixture(t,{jobs,watchPush:{configured:true},projects:[{cwd}],
    makeCodex:()=>codex={close(){},statusOnly:async()=>[{name:'其他项目',active:7}],
      list:async()=>({threads:[{status:'active',id:'private',cwd},{status:'idle'}]})}})
  assert.equal((await post(mac,'projects',{roots:[cwd]})).status,200)
  const watch={relay:true}
  const {publicKey,privateKey}=generateKeyPairSync('ec',{namedCurve:'prime256v1'})
  const params={scope:'watch',name:'Apple Watch',key:publicKey.export({format:'jwk'})}
  assert.equal((await post(remote,'request-access',params)).status,403)
  assert.equal((await post(watch,'request-access',{...params,scope:'unknown'})).status,400)
  const {code,secret,scope}=(await post(watch,'request-access',params)).data
  assert.equal(scope,'watch')
  const review=(await post(mac,'review-access',{code})).data
  assert.equal(review.scope,'watch')
  assert.equal((await post(mac,'decide-access',{...review,approve:true,manager:true})).status,403)
  assert.equal((await post(mac,'decide-access',{...review,approve:true})).status,200)
  const approved=(await post(watch,'wait-access',{secret})).data
  assert.equal(approved.scope,'watch')
  const {id}=approved
  assert.equal(access.device(id,false).admin,undefined,'旧版主机不能把手表识别为普通控制端')
  const {nonce}=(await post(watch,'challenge',{id})).data
  const signature=sign('sha256',Buffer.from('jarvis-v1:'+id+':'+nonce),
    {key:privateKey,dsaEncoding:'ieee-p1363'}).toString('base64url')
  watch.token=(await post(watch,'login',{id,signature})).data.token
  const run=(op,extra={})=>post(watch,'answer',{mode:'watch',op,...extra})
  for(const role of ['manager','approver'])assert.equal((await post(mac,role,{id,enabled:true})).status,400)
  assert.throws(()=>access.ticket(id,relayOrigin),{status:403})
  for(const route of ['me','threads','read','send','interrupt','desktop','speech','list','review-access','confirm-mac','confirm-light'])
    assert.equal((await post(watch,route)).status,403,route)
  for(const mode of ['chat','mac','job','pad','models'])
    assert.equal((await post(watch,'answer',{mode,text:'打开台灯'})).status,403,mode)
  assert.deepEqual(calls.query,[])
  assert.equal((await run('status',{deviceId:remote.id})).status,400)
  assert.equal((await run('register',{token:'ab'.repeat(32)})).status,200)
  const device=(await post(mac,'me')).data.devices.find(d=>d.id===id)
  assert.equal(device.scope,'watch')
  assert.ok(!('watchAlerts' in device))
  const at=Date.now()
  codex.onFinish({id:'private',turnId:'one',status:'completed',at})
  const expected={active:3,latest:{status:'completed',at},configured:true,registered:true,paused:false}
  assert.deepEqual((await run('status')).data,expected)
  jobs.onFinish('failed',Date.now())
  assert.equal((await run('status')).data.latest.status,'failed')
  assert.equal((await post(mac,'revoke',{id})).status,200)
  assert.equal(access.device(id,false),undefined)
  assert.equal((await run('status')).status,401)
  assert.equal((await post(watch,'challenge',{id})).status,401)
})

test('网页推送限已授权中继客户端，隐藏订阅，按设备投递临时任务并随授权撤销',async t=>{
  const {createECDH,createHash}=await import('node:crypto')
  const sent=[],publicKey=createECDH('prime256v1').generateKeys('base64url')
  const webPush={publicKey,async send(...args){sent.push(args);return 'sent'},close(){}}
  const jobs={retain(){},cancel(){},close(){}},codex={close(){}}
  const {app,access,mac,remote,post}=fixture(t,{webPush,jobs,makeCodex:()=>codex})
  async function pair(name,scope){
    const client={relay:true}
    const {publicKey,privateKey}=generateKeyPairSync('ec',{namedCurve:'prime256v1'})
    const {code,secret}=(await post(client,'request-access',{name,scope,key:publicKey.export({format:'jwk'})})).data
    const details=(await post(mac,'review-access',{code})).data
    assert.equal((await post(mac,'decide-access',{...details,approve:true})).status,200)
    const {id}=(await post(client,'wait-access',{secret})).data
    const {nonce}=(await post(client,'challenge',{id})).data
    const signature=sign('sha256',Buffer.from('jarvis-v1:'+id+':'+nonce),
      {key:privateKey,dsaEncoding:'ieee-p1363'}).toString('base64url')
    return {...client,id,token:(await post(client,'login',{id,signature})).data.token}
  }
  const phone=await pair('iPhone'),other=await pair('iPad'),watch=await pair('Apple Watch','watch')
  const run=(client,op,extra={})=>post(client,'answer',{mode:'webPush',op,...extra})
  const subscription={endpoint:'https://web.push.apple.com/opaque-test-token',keys:{
    auth:Buffer.alloc(16,1).toString('base64url'),p256dh:createECDH('prime256v1').generateKeys('base64url')}}
  const tag=createHash('sha256').update(subscription.endpoint).digest('hex')
  assert.equal((await post(phone,'me')).data.portal.webPush,true)
  for(const client of [mac,remote])assert.equal((await post(client,'me')).data.portal.webPush,false)
  for(const client of [mac,remote,watch,{relay:true}]){
    for(const op of ['status','subscribe','test','unsubscribe'])
      assert.equal((await run(client,op,op==='subscribe'?{subscription}:{})).status,client.token?403:401)
  }
  assert.equal((await run(phone,'test')).status,409)
  assert.deepEqual((await run(phone,'subscribe',{subscription})).data,{registered:true})
  assert.equal((await run(other,'subscribe',{subscription})).status,409)
  for(const op of ['test','unsubscribe','status'])
    assert.equal((await run(other,op,{deviceId:phone.id})).status,400)
  assert.deepEqual((await run(other,'status')).data,{publicKey,registered:false})
  assert.deepEqual((await run(phone,'status')).data,{publicKey,registered:true,tag})
  const devices=(await post(mac,'me')).data.devices
  assert.ok(!devices.some(d=>'webAlerts' in d))
  assert.equal(devices.find(d=>d.id===phone.id).webAlertsEnabled,true)
  assert.equal(devices.find(d=>d.id===other.id).webAlertsEnabled,false)
  await post(mac,'manager',{id:other.id,enabled:true})
  assert.ok((await post(other,'me')).data.devices.every(d=>!('webAlertsEnabled' in d)))
  for(const value of [subscription.endpoint,...Object.values(subscription.keys)])
    assert.ok(!JSON.stringify(devices).includes(value))

  // Exercise the same delivery callbacks as a live relay, without opening a socket.
  const listening=t.mock.getter(app.relay,'listening',()=>true)
  jobs.onFinish('completed',Date.now(),other.id)
  jobs.onFinish('failed',Date.now(),phone.id)
  const turn={id:'private',turnId:'one',at:Date.now(),status:'completed'}
  codex.onFinish(turn)
  codex.onFinish(turn)
  assert.deepEqual(sent,[[subscription,'failed'],[subscription,'completed']])
  assert.deepEqual((await run(phone,'unsubscribe')).data,{registered:false})
  assert.deepEqual((await run(phone,'status')).data,{publicKey,registered:false})
  jobs.onFinish('completed',Date.now(),phone.id)
  assert.equal((await run(phone,'subscribe',{subscription})).status,200)
  assert.equal((await post(mac,'revoke',{id:phone.id})).status,200)
  assert.equal(access.device(phone.id,false),undefined)
  assert.equal((await run(phone,'status')).status,401)
  codex.onFinish({...turn,turnId:'two',at:Date.now()})
  assert.equal(sent.length,2)
  assert.equal((await run(other,'subscribe',{subscription})).status,200)
  listening.mock.restore()
})

test('主窗口和专网管理设备可操作安卓，未单独授权的中继及被撤权设备不能读取画面',async t=>{
  const calls=[]
  const phone={
    async screen(check){check();calls.push('frame');return Buffer.from('frame')},
    async status(){calls.push('status');return {installed:true,running:true,ready:true,apps:[]}},
    async action(input,check){check();calls.push(input);return {message:'已打开'}},
    async interact(intent,check){check();calls.push(intent);return 'typed'}
  }
  const {post,mac,remote,access}=fixture(t,{phone,network:async()=>({})})
  const screen={mode:'android',op:'screen'}
  assert.equal((await post(mac,'me')).data.portal.android,true)
  assert.equal((await post(remote,'me')).data.portal.android,false)
  assert.equal((await post(remote,'answer',screen)).status,403)
  assert.deepEqual(calls,[])
  await post(mac,'manager',{id:remote.id,enabled:true})
  assert.equal((await post(remote,'me')).data.portal.android,true)
  assert.equal((await post(remote,'answer',screen)).data.png,Buffer.from('frame').toString('base64'))
  const relayDevice={...access.device(remote.id,false),id:'testRelay',origin:relayOrigin}
  access.state.devices.push(relayDevice)
  access.sessions.set('relaytest',{id:relayDevice.id,origin:relayOrigin,expires:Date.now()+60000})
  const relay={relay:true,token:'relaytest'}
  const account=(await post(relay,'me')).data
  assert.equal(account.portal.manager,true)
  assert.equal(account.portal.android,false)
  assert.equal((await post(relay,'answer',screen)).status,403)
  const confirm={mode:'android',op:'confirm'}
  const ask=await post(remote,'answer',{mode:'mac',text:'让安卓手机在淘宝搜索牛奶'})
  assert.equal(ask.data.android,true)
  assert.deepEqual(calls,['frame'])
  const id=ask.data.action.id
  assert.equal((await post(mac,'answer',{...confirm,id})).status,400)
  const done=await post(remote,'answer',{...confirm,id})
  assert.match(done.data.text,/已填入/)
  assert.deepEqual(calls[2],{op:'launch',app:'taobao'})
  assert.equal(calls[3].text,'牛奶')
  assert.equal((await post(remote,'answer',{...confirm,id})).status,400)
  await post(mac,'manager',{id:remote.id,enabled:false})
  assert.equal((await post(remote,'answer',screen)).status,403)
  assert.equal(calls.length,4)
})

test('自动识别的安卓任务须先核权，要求确认，不转给项目或聊天模型',async t=>{
  const {post,mac,remote,calls}=fixture(t,{phone:{}})
  for(const text of ['打开亲邻开门','用米家打开客厅灯','帮我看看门口摄像头','在淘宝搜索牛奶','帮我点一份牛肉面']){
    const body={mode:'chat',text,background:true}
    assert.equal((await post(remote,'answer',body)).status,403)
    const answer=await post(mac,'answer',body)
    assert.equal(answer.status,200)
    assert.equal(answer.data.android,true)
    assert.match(answer.data.action.label,/^安卓手机/)
  }
  assert.deepEqual(calls.query,[])
  assert.deepEqual(calls.reply,[])
  assert.equal((await post(mac,'answer',{mode:'chat',text:'打开台灯'})).data.house,true)
})

test('首页快捷键只接受可信来源和固定动作，拦截重放、撤权与越权控制',async t=>{
  const actions=[]
  const phone={status:()=>({installed:true,running:true,ready:true}),
    action:async(body,guard)=>{guard();actions.push(body)},
    shortcut:async(key,guard)=>{guard();actions.push(key);return 'doorTapped'}}
  const desktop={status:{available:true,enabled:true,inputEnabled:true},close(){}}
  const displayPower={toggle:async guard=>{guard();actions.push('display');return {text:'screen changed'}}}
  const {post,mac,remote,access}=fixture(t,{phone,displayPower,desktop,network:async()=>({})})
  const send=(dev,key,requestId=crypto.randomUUID(),extra={})=>post(dev,'answer',{mode:'homeShortcut',key,requestId,...extra})
  for(const key of ['display','door','lights'])assert.equal((await send(remote,key)).status,403)
  for(const key of ['screen','unitDoor','constructor','__proto__'])assert.equal((await send(mac,key)).status,400)
  assert.equal((await send(mac,'door',undefined,{x:0.5})).status,400)
  await post(mac,'manager',{id:remote.id,enabled:true})
  const publicDevice={...access.device(remote.id,false),id:'buttonRelay',origin:relayOrigin}
  access.state.devices.push(publicDevice)
  access.sessions.set('buttonrelay',{id:publicDevice.id,origin:relayOrigin,expires:Date.now()+60000})
  const relay={relay:true,token:'buttonrelay'}
  for(const key of ['door','lights'])assert.equal((await send(relay,key)).status,403)
  assert.deepEqual(actions,[])
  const id=crypto.randomUUID()
  assert.equal((await send(mac,'display',id)).status,200)
  assert.equal((await send(mac,'display',id)).status,429)
  assert.equal((await send(relay,'display')).status,200)
  desktop.status.inputEnabled=false
  assert.equal((await send(relay,'display')).status,403)
  const trigger=await send(remote,'door')
  assert.equal(trigger.status,200)
  assert.match(trigger.data.text,/点按/)
  assert.equal((await send(mac,'door')).status,429)
  assert.deepEqual(actions,['display','display',{op:'launch',app:'qinlin'},'door',{op:'key',key:'home'}])
  await post(mac,'manager',{id:remote.id,enabled:false})
  assert.equal((await send(remote,'lights')).status,403)
})

test('首页按完整灯名匹配，已有其他家庭配置不拦截米家，也不交给模型',async t=>{
  const {post,mac,calls}=fixture(t,{phone:{},macActions:{propose:()=>assert.fail('不能变成 Mac 操作')}})
  const ask=text=>post(mac,'answer',{mode:'chat',text,background:true})
  const named=await ask('把主卧的床头灯关掉')
  assert.equal(named.status,200)
  assert.equal(named.data.android,true)
  assert.match(named.data.action.label,/米家关闭主卧床头灯/)
  assert.equal((await ask('打开台灯')).data.house,true)
  assert.equal((await ask('用米家打开台灯')).data.android,true)
  assert.deepEqual(calls.query.map(q=>q.text),['关闭主卧床头灯','打开台灯'])
  assert.deepEqual(calls.reply,[])
})

test('中继管理设备只能确认本设备的单灯请求，拒绝篡改、撤权、重放和安卓直控',async t=>{
  const operations=[]
  const phone={
    status:async()=>({installed:true,running:true,ready:true}),
    action:async command=>{operations.push(command);return {}},
    interact:async ({op,app,text,desired})=>{operations.push({op,app,text,desired});return 'unknown'}
  }
  const {post,mac,remote,access,calls}=fixture(t,{phone})
  function relay(id,manager){
    access.state.devices.push({...access.device(remote.id,false),id,origin:relayOrigin,manager})
    access.sessions.set(id,{id,origin:relayOrigin,expires:Date.now()+60000})
    return {relay:true,token:id,id}
  }
  const owner=relay('relayOwner',true),other=relay('relayOther',true),guest=relay('relayGuest',false)
  const ask=(client,text='关闭主卧床头灯')=>post(client,'answer',{mode:'chat',text,background:true})
  const confirm=(client,id,extra={})=>post(client,'answer',{mode:'miLight',op:'confirm',id,...extra})
  assert.equal((await post(owner,'me')).data.portal.miLight,true)
  assert.equal((await post(owner,'me')).data.portal.android,false)
  assert.equal((await post(guest,'me')).data.portal.miLight,false)
  assert.equal((await ask(guest)).status,403)
  for(const text of ['打开米家','查看客厅摄像头','在淘宝搜索窗帘','关闭主卧空调','让安卓手机打开米家'])
    assert.equal((await ask(owner,text)).status,403,text)
  const {data}=await ask(owner)
  assert.equal(data.miLight,true)
  const {id}=data.action
  assert.equal((await confirm(guest,id)).status,403)
  assert.equal((await confirm(other,id)).status,400)
  for(const props of [{op:'screen'},{op:'tap'},{text:'客厅灯'},{desired:'on'},{key:'lights'}])
    assert.equal((await confirm(owner,id,props)).status,400)
  assert.equal((await confirm(owner,id,{mode:'android'})).status,403)
  assert.equal((await post(mac,'manager',{id:owner.id,enabled:false})).status,200)
  assert.equal((await confirm(owner,id)).status,403)
  await post(mac,'manager',{id:owner.id,enabled:true})
  assert.equal((await confirm(owner,id)).status,400)
  assert.equal((await ask(owner,'用米家关掉主卧床头灯')).data.miLight,true)
  const again=(await ask(owner,'让安卓手机关闭主卧床头灯')).data.action.id
  assert.deepEqual(operations,[])
  assert.match((await confirm(owner,again)).data.text,/无法核对/)
  assert.equal((await confirm(owner,again)).status,400)
  assert.deepEqual(operations,[{op:'launch',app:'mihome'},{op:'lamp',app:'mihome',text:'主卧床头灯',desired:'off'}])
  assert.deepEqual(calls.reply,[])
})

test('未知安卓指令不启动项目任务，也不走 Mac 或家庭设备操作',async t=>{
  const {post,mac,calls}=fixture(t,{phone:{}})
  const answer=await post(mac,'answer',{mode:'mac',text:'让安卓手机支付订单',background:true})
  assert.equal(answer.data.android,true)
  assert.equal(answer.data.action,undefined)
  assert.equal(calls.query.length,0)
  assert.equal(calls.reply.length,0)
})

test('中继管理设备须获主窗口单独授权，不能启动本机窗口，降级后不恢复旧授权',async t=>{
  const operations=[]
  const phone={
    action:async(input,check,native)=>{check();operations.push([input,native]);return {}},
    screen:async check=>{check();return Buffer.from('frame')}
  }
  const {post,access,mac,remote,relayClient}=fixture(t,{phone,network:async()=>({})})
  const command={mode:'android',op:'startWindow'}
  const relay=relayClient('relayPhone',true),guest=relayClient('guest'),other=relayClient('other',true)
  const screen={mode:'android',op:'screen'},tap={mode:'android',op:'tap',x:0.5,y:0.4}
  const grant=(client,target=relay,enabled=true,extra={})=>post(client,'answer',{mode:'relayAndroidAccess',id:target.id,enabled,...extra})
  const allowed=async client=>(await post(client,'me')).data.portal.android
  const browser={id:'localBrowser',local:true,token:'localBrowser'}
  access.state.devices.push({...access.windowDevice,id:browser.id})
  access.sessions.set(browser.token,{id:browser.id,origin:'http://127.0.0.1:12345',expires:Date.now()+60000})
  await post(mac,'manager',{id:remote.id,enabled:true})
  for(const client of [browser,relay,guest,other,remote])assert.equal((await grant(client)).status,403)
  for(const target of [guest,remote,browser,mac])assert.equal((await grant(mac,target)).status,403)
  assert.equal((await grant(mac,relay,'true')).status,400)
  assert.equal((await grant(mac,relay,true,{manager:true})).status,400)
  assert.equal(await allowed(relay),false)
  assert.equal((await post(relay,'answer',screen)).status,403)
  assert.deepEqual((await grant(mac)).data,{id:relay.id,relayAndroid:true})
  assert.equal((await post(mac,'me')).data.devices.find(d=>d.id===relay.id).relayAndroid,true)
  assert.equal((await post(browser,'me')).data.devices.some(d=>'webAlertsEnabled' in d),false)
  assert.equal(await allowed(relay),true)
  assert.equal(await allowed(other),false)
  assert.equal((await post(other,'answer',screen)).status,403)
  assert.equal((await post(relay,'answer',screen)).data.png,Buffer.from('frame').toString('base64'))
  assert.equal((await post(relay,'answer',tap)).status,200)
  assert.equal((await post(relay,'answer',command)).status,403)
  assert.equal((await post(remote,'answer',{...command,allowWindow:true})).status,403)
  assert.equal((await post(remote,'answer',command)).status,403)
  assert.equal((await post(mac,'answer',command)).status,200)
  assert.deepEqual(operations,[[{op:'tap',x:0.5,y:0.4},false],[{op:'startWindow'},true]])
  await post(mac,'manager',{id:relay.id,enabled:false})
  assert.equal(await allowed(relay),false)
  assert.equal(access.device(relay.id,false).relayAndroid,undefined)
  await post(mac,'manager',{id:relay.id,enabled:true})
  assert.equal(await allowed(relay),false)
  assert.equal((await post(relay,'answer',tap)).status,403)
})

test('中继安卓撤权后，正在读取的画面、聊天提案和开门凭据即使重新授权也无效',async t=>{
  const {post,mac,relayClient}=fixture(t,{phone:{async screen(check){
    check()
    await grant(false);await grant(true)
    return Buffer.from('private frame')
  }}})
  const owner=relayClient('relayOwner',true)
  const grant=enabled=>post(mac,'answer',{mode:'relayAndroidAccess',id:owner.id,enabled})
  const send=data=>post(owner,'answer',data)
  await grant(true)
  const door={mode:'homeShortcut',key:'door',requestId:crypto.randomUUID()}
  const {ticket}=(await send(door)).data
  assert.ok(ticket)
  const {action}=(await send({mode:'chat',text:'打开米家'})).data
  assert.ok(action)
  const frame=await send({mode:'android',op:'screen'})
  assert.equal(frame.status,403)
  assert.equal(frame.data.png,undefined)
  assert.equal((await send({mode:'android',op:'confirm',id:action.id})).status,400)
  assert.equal((await send({...door,ticket})).status,409)
  const again={...door,requestId:crypto.randomUUID()}
  const proposal=(await send(again)).data
  await post(mac,'manager',{id:owner.id,enabled:false})
  assert.equal((await send({...again,ticket:proposal.ticket})).status,403)
  await post(mac,'manager',{id:owner.id,enabled:true})
  await grant(true)
  assert.equal((await send({...again,ticket:proposal.ticket})).status,409)
  await post(mac,'revoke',{id:owner.id})
  assert.equal((await send(door)).status,401)
})

test('中继开门凭据绑定设备和会话，禁止重放、伪造和过期使用，关灯沿用快捷键',async t=>{
  const actions=[]
  const phone={
    status(){actions.push('status');return {ready:true}},
    action(body,check){check();actions.push(body)},
    shortcut(key,check){check();actions.push(key);return key==='door'?'doorTapped':'lightsOff'}
  }
  const {post,mac,relayClient,access}=fixture(t,{phone})
  const owner=relayClient('publicOwner',true),other=relayClient('other',true)
  for(const {id} of [owner,other])assert.equal((await post(mac,'answer',{mode:'relayAndroidAccess',id,enabled:true})).status,200)
  const start=()=>({mode:'homeShortcut',key:'door',requestId:crypto.randomUUID()})
  const send=(body,client=owner)=>post(client,'answer',body)
  let now=Date.now()
  t.mock.method(Date,'now',()=>now)
  const old=start()
  const {ticket}=(await send(old)).data
  assert.ok(ticket)
  now+=30000
  assert.equal((await send({...old,ticket})).status,409)
  const current=start()
  const proposal=(await send(current)).data
  assert.equal(proposal.confirmDoor,true)
  assert.ok(proposal.ticket&&proposal.text)
  const confirm={...current,ticket:proposal.ticket}
  assert.equal((await send(current)).status,429)
  assert.equal((await send(confirm,other)).status,409)
  access.sessions.set('otherWindow',{...access.sessions.get(owner.token)})
  assert.equal((await send(confirm,{...owner,token:'otherWindow'})).status,409)
  assert.equal((await send({...confirm,ticket})).status,409)
  assert.equal((await send({...confirm,requestId:crypto.randomUUID()})).status,409)
  for(const props of [{x:1},{id:other.id},{key:'lights'},{key:'display'},{ticket:null}]){
    assert.equal((await send({...confirm,...props})).status,400)
  }
  assert.deepEqual(actions,[])
  const [first,second]=await Promise.all([send(confirm),send(confirm)])
  assert.deepEqual([first.status,second.status].sort(),[200,409])
  assert.match((first.status===200?first:second).data.text,/已点按/)
  assert.equal((await send(confirm)).status,409)
  assert.deepEqual(actions,['status',{op:'launch',app:'qinlin'},'door',{op:'key',key:'home'}])
  assert.match((await send({...start(),key:'lights'})).data.text,/全部关闭/)
  assert.deepEqual(actions.slice(4),['status',{op:'launch',app:'mihome'},'lights'])
})

test('安卓快捷二维码只在专网开启后提供给 Mac 主窗口，内容仅含网址',async t=>{
  const {post,app,mac,remote}=fixture(t,{network:async()=>({})})
  const {data,status}=await post(mac,'android-qr')
  assert.equal(status,200)
  assert.equal(data.url,'https://mac.example.ts.net:8443/#android')
  assert.deepEqual(Object.keys(data).sort(),['matrix','url'])
  assert.ok(data.matrix.length>20&&data.matrix.every(row=>row.length===data.matrix.length))
  await post(mac,'manager',{id:remote.id,enabled:true})
  assert.equal((await post(remote,'android-qr')).status,404)
  app.setOrigin('')
  assert.equal((await post(mac,'android-qr')).status,409)
})

test('专网管理设备可单独查看和操作安卓，Mac 桌面断开且禁用时无需桌面票据',async t=>{
  const operations=[]
  const phone={
    async screen(check){check();return Buffer.from('demo frame')},
    async action(input,check){check();operations.push(input);return {message:'已发送'}}
  }
  const desktop={status:{available:false,inputEnabled:false,enabled:false},command:()=>assert.fail('意外操作 Mac'),close(){}}
  const {post,mac,remote}=fixture(t,{desktop,phone,network:async()=>({})})
  const send=(op,data={})=>post(remote,'answer',{mode:'android',op,...data})
  assert.equal((await send('tap',{x:0.25,y:0.8})).status,403)
  await post(mac,'manager',{id:remote.id,enabled:true})
  const frame=(await send('screen',{compact:true})).data
  assert.equal(frame.png,Buffer.from('demo frame').toString('base64'))
  assert.deepEqual((await send('screen',{compact:true,since:frame.tag})).data,{unchanged:true,tag:frame.tag})
  assert.equal((await send('tap',{x:0.25,y:0.8})).status,200)
  assert.deepEqual(operations,[{op:'tap',x:0.25,y:0.8}])
  await post(mac,'manager',{id:remote.id,enabled:false})
  assert.equal((await send('screen',{compact:true,since:frame.tag})).status,403)
  assert.equal((await send('tap',{x:0.25,y:0.8})).status,403)
  assert.equal(operations.length,1)
})

test('临时对话混合操作继承 Mac 远控开关和每台手机的安卓授权，撤销再启用不能恢复旧凭据',async t=>{
  const effects=[]
  const phone={status:async()=>({installed:true,running:true,ready:true,apps:[]}),
    action:async cmd=>{effects.push(cmd.key);return {message:'模拟返回桌面'}}}
  const desktop={status:{available:true,enabled:true,inputEnabled:true},close(){},disconnect(){}}
  const {MacActions}=await import('../server/mac-actions.mjs')
  const macActions=new MacActions({platform:'darwin',executor:async()=>{effects.push('mac');return {stdout:'U32'}}})
  const {mac,post,relayClient}=fixture(t,{phone,desktop,macActions})
  const owner=relayClient('ownerPlans',true),other=relayClient('otherPlans',true)
  const action=(who,details)=>post(who,'answer',{mode:'devicePlan',...details})
  const grant=enabled=>post(mac,'answer',{mode:'relayAndroidAccess',id:owner.id,enabled})
  const preview={op:'prepare',selection:'auto',text:'查看 Mac mini 当前音量，然后让安卓手机返回桌面'}
  const run=id=>({op:'run',id})
  assert.equal((await action(owner,preview)).status,403)
  assert.equal((await grant(true)).status,200)
  const first=(await action(owner,preview)).data
  assert.equal(first.count,2)
  assert.equal((await action(other,run(first.id))).status,409)
  await grant(false);await grant(true)
  assert.equal((await action(owner,run(first.id))).status,409)
  const second=(await action(owner,preview)).data
  desktop.status.inputEnabled=false
  assert.equal((await action(owner,run(second.id))).status,403)
  assert.equal((await action(owner,preview)).status,403)
  assert.deepEqual(effects,[])
  desktop.status.inputEnabled=true
  const third=(await action(owner,preview)).data
  assert.match((await action(owner,run(third.id))).data.text,/32%[\s\S]*模拟返回桌面/)
  assert.deepEqual(effects,['mac','home'])
})

test('中继读取会话只传公开消息，更新状态不会重复发送正文，取图时重新鉴权',async t=>{
  let status='active',nt=0,release
  const wait=new Promise(r=>{release=r})
  const codex={
    async read(id,options){
      assert.equal(options.compact,true)
      return {thread:{id,status},items:[{type:'command',text:'private'},{type:'assistant',text:'完成'}]}
    },
    async readImage(){nt++;await wait;return {bytes:Buffer.from('fake image')}},
    close(){}
  }
  const {access,post,relayClient}=fixture(t,{makeCodex:()=>codex})
  const d=relayClient('readThreadView')
  const {data}=await post(d,'read',{id:'one'})
  assert.equal(data.items.length,1)
  assert.equal(data.items[0].text,'完成')
  status='idle'
  const again=await post(d,'read',{id:'one',since:data.version})
  assert.equal(again.data.thread.status,'idle')
  assert.equal(again.data.unchanged,true)
  assert.ok(!('items' in again.data))
  const request={id:'one',image:'A'.repeat(43)}
  const blocked=await post(d,'read',request,{authorization:'Bearer invalid'})
  assert.equal(blocked.status,401)
  assert.equal(nt,0)
  const pending=post(d,'read',request)
  await new Promise(r=>setImmediate(r))
  assert.equal(nt,1)
  access.sessions.delete(d.token)
  release()
  assert.equal((await pending).status,401)
  const next=relayClient('newReader')
  assert.equal((await post(next,'read',request)).status,415)
  const bytes=readFileSync('public/icon-192.png')
  codex.readImage=async()=>({bytes})
  const response=await post(next,'read',request)
  assert.equal(response.status,200)
  assert.deepEqual(response.data,bytes)
  assert.equal(response.headers['Content-Type'],'image/png')
  assert.equal(response.headers['Cache-Control'],'private, no-store')
  assert.equal(response.headers['X-Accel-Buffering'],'no')
})
