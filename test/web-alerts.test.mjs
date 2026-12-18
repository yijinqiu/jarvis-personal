import test from 'node:test'
import assert from 'node:assert/strict'
import {createECDH,createHash,randomBytes} from 'node:crypto'
import {WebAlerts} from '../server/web-alerts.mjs'
import {Watch} from '../server/watch.mjs'

const origin='https://relay.example'
function subscription(id){
  return {endpoint:'https://web.push.apple.com/'+id,keys:{
    p256dh:createECDH('prime256v1').generateKeys('base64url'),
    auth:randomBytes(16).toString('base64url')
  }}
}
const first=subscription('first'),second=subscription('second')

function setup(t){
  t.mock.timers.enable({apis:['Date','setTimeout','setInterval'],now:1_800_000_000_000})
  const access={
    state:{devices:[{id:'a',admin:false,origin},{id:'b',admin:false,origin},
      {id:'mac',admin:true,origin},{id:'watch',admin:false,scope:'watch',origin},
      {id:'other',admin:false,origin:'https://elsewhere.example'},{id:'local',admin:false}]},
    device(id){return this.state.devices.find(d=>d.id===id)},
    save(state){this.state=state}
  }
  const sent=[]
  const sender={publicKey:'public',online:true,async send(...args){sent.push(args);return 'sent'}}
  const online=()=>sender.online
  const webAlerts=new WebAlerts({access,sender,origin,online,wait:ms=>new Promise(resolve=>setTimeout(resolve,ms))})
  const run=(op,id='a',extra={})=>webAlerts.handle({mode:'webPush',op,...extra},()=>{
    const d=access.device(id)
    if(!d)throw Object.assign(Error('revoked'),{status:401})
    return d
  })
  const subscribe=(subscription=first,id='a')=>run('subscribe',id,{subscription})
  return {access,webAlerts,sender,online,sent,run,subscribe,tick:ms=>t.mock.timers.tick(ms)}
}

test('手机订阅绑定授权来源和设备，重复注册保留起始时间，状态不泄露订阅凭据',async t=>{
  const {access,webAlerts,run,subscribe,tick}=setup(t)
  for(const id of ['mac','watch','other','local'])await assert.rejects(subscribe(first,id),{status:403})
  await assert.rejects(run('status','a',{id:'b'}),{status:400})
  await assert.rejects(subscribe({...first,endpoint:'https://relay.example/other'}),{status:400})
  assert.deepEqual(await run('status'),{publicKey:'public',registered:false})
  assert.equal(webAlerts.active,false)
  const since=Date.now()
  assert.deepEqual(await subscribe({...first,expirationTime:null}),{registered:true})
  assert.equal(webAlerts.active,true)
  tick(1000)
  await subscribe()
  assert.deepEqual(access.device('a').webAlerts,{subscription:first,since})
  await assert.rejects(subscribe(first,'b'),{status:409})
  const tag=createHash('sha256').update(first.endpoint).digest('hex')
  assert.deepEqual(await run('status'),{publicKey:'public',registered:true,tag})
  assert.deepEqual(await run('unsubscribe'),{registered:false})
  assert.equal(webAlerts.active,false)
  await subscribe(first,'b')
  assert.equal(access.device('b').webAlerts.since,Date.now())
})

test('测试提醒延迟 5 秒发送，每部手机独立限制 20 秒一次',async t=>{
  const {sent,run,subscribe,tick}=setup(t)
  await assert.rejects(run('test'),{status:409})
  await subscribe()
  await subscribe(second,'b')
  const a=run('test')
  await assert.rejects(run('test'),{status:429})
  const b=run('test','b')
  tick(4999)
  await Promise.resolve()
  assert.deepEqual(sent,[])
  tick(1)
  for(const result of await Promise.all([a,b]))assert.deepEqual(result,{registered:true,sent:true})
  assert.deepEqual(sent,[[first,'test'],[second,'test']])
  tick(14_999)
  await assert.rejects(run('test'),{status:429})
  tick(1)
  const retry=run('test')
  tick(5000)
  await retry
  assert.deepEqual(sent,[[first,'test'],[second,'test'],[first,'test']])
})

test('等待锁屏期间关闭提醒、更换订阅、中继离线或撤销授权都会取消测试',async t=>{
  const {access,run,subscribe,tick,sent,sender}=setup(t)
  for(const action of ['disable','replace','offline','revoke']){
    sender.online=true
    await subscribe()
    const testing=run('test')
    tick(4000)
    if(action==='disable')await run('unsubscribe')
    if(action==='replace')await subscribe(second)
    if(action==='offline')sender.online=false
    if(action==='revoke')access.state.devices=access.state.devices.filter(d=>d.id!=='a')
    tick(1000)
    await assert.rejects(testing,{status:action==='revoke'?401:409})
    tick(15_000)
  }
  assert.deepEqual(sent,[])
})

test('迟到的失效回执不清除新订阅，网络错误保留订阅，当前订阅失效才清理',async t=>{
  const {sender,webAlerts,run,subscribe,tick}=setup(t)
  const response=Promise.withResolvers()
  sender.send=t.mock.fn(()=>response.promise)
  await subscribe()
  webAlerts.finish({owner:'a',status:'completed',at:Date.now()})
  assert.deepEqual(sender.send.mock.calls[0].arguments,[first,'completed'])
  await subscribe(second)
  response.resolve('invalid')
  await response.promise
  assert.equal((await run('status')).tag,createHash('sha256').update(second.endpoint).digest('hex'))
  for(const failure of [async()=>'failed',async()=>{throw Error('offline')}]){
    sender.send=failure
    const testing=run('test')
    tick(5000)
    await assert.rejects(testing,{status:502})
    assert.equal((await run('status')).registered,true)
    tick(15_000)
  }
  sender.send=async()=>'invalid'
  const testing=run('test')
  tick(5000)
  assert.deepEqual(await testing,{registered:false,sent:false})
  assert.equal(webAlerts.active,false)
})

test('临时会话只通知归属手机，项目轮次通知订阅时已授权的手机，只发送状态',async t=>{
  const {webAlerts,sender,sent,subscribe,tick}=setup(t)
  await subscribe()
  const earlier=Date.now()
  tick(1000)
  await subscribe(second,'b')
  const at=Date.now()
  const project={id:'private-thread',turnId:'private-turn',at,status:'completed'}
  webAlerts.finish({...project,at:earlier})
  webAlerts.finish({owner:'b',status:'failed',at})
  webAlerts.finish({...project,owner:'revoked'})
  webAlerts.finish({at,status:'completed'})
  webAlerts.finish({...project,turnId:undefined})
  webAlerts.finish({...project,status:'interrupted'})
  sender.online=false
  webAlerts.finish(project)
  sender.online=true
  webAlerts.finish(project)
  assert.deepEqual(sent,[[first,'completed'],[second,'failed'],[first,'completed'],[second,'completed']])
})

test('无需配置 APNs 即可每 15 秒扫描，通知按会话和轮次去重，离线或无订阅暂停扫描',async t=>{
  const {access,webAlerts,sender,online,sent,run,subscribe,tick}=setup(t)
  const events=[]
  const readTurns=t.mock.fn(async()=>events)
  const push={configured:false,send:t.mock.fn()}
  const watch=new Watch({access,push,online,webAlerts,readTurns})
  t.after(()=>watch.close())
  watch.reset('/synthetic',['/project'])
  tick(15_000)
  assert.equal(readTurns.mock.callCount(),0)
  await subscribe()
  await subscribe(second,'b')
  const event={id:'thread',turnId:'one',status:'completed',at:Date.now()}
  watch.finish({...event,owner:'b'})
  watch.finish({...event,owner:'b'})
  events.push(event,{...event,turnId:'two',status:'failed'},{...event,id:'other'})
  tick(14_999)
  assert.equal(readTurns.mock.callCount(),0)
  tick(1)
  assert.equal(readTurns.mock.callCount(),1)
  await watch.scan()
  tick(15_000)
  assert.equal(readTurns.mock.callCount(),2)
  await watch.scan()
  assert.deepEqual(sent,[[second,'completed'],[first,'failed'],[second,'failed'],[first,'completed'],[second,'completed']])
  assert.equal(push.send.mock.callCount(),0)
  sender.online=false
  tick(15_000)
  sender.online=true
  await run('unsubscribe')
  await run('unsubscribe','b')
  tick(15_000)
  assert.equal(readTurns.mock.callCount(),2)
})
