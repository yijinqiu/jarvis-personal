import test from 'node:test'
import assert from 'node:assert/strict'
import {generateKeyPairSync,sign} from 'node:crypto'
import {mkdtempSync,rmSync} from 'node:fs'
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
    const res={setHeader(){},writeHead(status){this.status=status},end(data){this.data=JSON.parse(data)}}
    await server.listeners('request')[0](req,res)
    return {status:res.status,data:res.data}
  }
  return {app,calls,access,mac,remote,post}
}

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
