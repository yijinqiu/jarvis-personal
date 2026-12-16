import test from 'node:test'
import assert from 'node:assert/strict'
import {mkdtempSync,rmSync} from 'node:fs'
import {tmpdir} from 'node:os'
import {join} from 'node:path'
import {Readable} from 'node:stream'
import {Pad} from '../server/pad.mjs'
import {createApp} from '../server/app.mjs'

const origin='https://example.test',otherOrigin='https://other.test',adminOrigin='http://127.0.0.1:12345'
const contexts={mac:{id:'mac',local:true,origin:adminOrigin},manager:{id:'manager',local:false,origin},
  phone:{id:'phone',local:false,origin},ipad:{id:'ipad',local:false,origin},second:{id:'second',local:false,origin},
  away:{id:'away',local:false,origin:otherOrigin},otherManager:{id:'other-manager',local:false,origin}}
function fixture(){
  let time=1_000_000
  const devices=new Map(Object.values(contexts).map(c=>[c.id,{id:c.id,name:'设备 '+c.id,admin:c.local,origin:c.origin,
    manager:['manager','other-manager'].includes(c.id)}]))
  const pad=new Pad({now:()=>time,readDevice:(id,local)=>{const d=devices.get(id);return d?.admin===local?d:undefined}})
  const call=(who,op,input={})=>pad.handle({mode:'pad',op,...input},contexts[who])
  const poll=(who='ipad')=>call(who,'poll',{platform:'iPad'})
  const target=(who='ipad')=>{poll(who);return call('mac','list').targets.find(t=>t.name==='设备 '+contexts[who].id).id}
  return {pad,devices,call,poll,target,advance(ms){time+=ms}}
}

test('接收登记使用已认证身份，15 秒在线租约不接受代填 id',()=>{
  const f=fixture()
  assert.throws(()=>f.call('phone','poll',{platform:'iPhone'}),{status:403})
  assert.throws(()=>f.call('mac','poll',{platform:'iPad'}),{status:403})
  assert.throws(()=>f.call('phone','poll',{platform:'iPad',id:'ipad'}),{status:400})
  assert.deepEqual(f.call('manager','list'),{targets:[]})
  assert.deepEqual(f.poll(),{request:null})
  const list=f.call('manager','list');assert.equal(list.targets.length,1)
  assert.match(list.targets[0].id,/^[\w-]{43}$/);assert.notEqual(list.targets[0].id,'ipad')
  f.advance(15_000);assert.deepEqual(f.call('manager','list'),{targets:[]})
  f.poll();assert.notEqual(f.call('manager','list').targets[0].id,list.targets[0].id)
})

test('只有当前 manager 或 Mac 能发送，manager 不能跨 origin 或发送到自己',()=>{
  const f=fixture(),target=f.target(),away=f.target('away'),self=f.target('manager')
  for(const op of ['list','send','status','cancel'])assert.throws(()=>f.call('phone',op,{...(op==='send'?{target,text:'打开米家'}:op==='list'?{}:{id:'x'})}),{status:403})
  assert.equal(f.call('manager','list').targets.some(t=>t.id===away||t.id===self),false)
  assert.equal(f.call('mac','list').targets.length,3)
  assert.throws(()=>f.call('manager','send',{target:away,text:'打开米家'}),{status:409})
  assert.throws(()=>f.call('manager','send',{target:self,text:'打开米家'}),{status:409})
  const sent=f.call('manager','send',{target,text:'打开米家'})
  assert.deepEqual({status:sent.status,ttl:sent.ttl},{status:'pending',ttl:90})
  assert.deepEqual(f.call('otherManager','status',{id:sent.id}),{status:'missing'})
  assert.deepEqual(f.call('otherManager','cancel',{id:sent.id}),{status:'missing'})
})

test('poll 返回秒数与发起端名称；领取只成功一次，后续操作绑定 claim',()=>{
  const f=fixture(),target=f.target(),sent=f.call('manager','send',{target,text:'打开音乐'})
  f.advance(5000)
  assert.deepEqual(f.poll().request,{id:sent.id,from:'设备 manager',text:'打开音乐',ttl:85})
  assert.throws(()=>f.call('ipad','respond',{id:sent.id,status:'opened'}),{status:409})
  f.target('second')
  assert.throws(()=>f.call('second','respond',{id:sent.id,status:'ready'}),{status:404})
  const ready=f.call('ipad','respond',{id:sent.id,status:'ready'})
  assert.equal(ready.status,'ready');assert.equal(ready.ttl,85);assert.match(ready.claim,/^[\w-]{43}$/)
  const check=(claim,who='ipad')=>f.call(who,'poll',{platform:'iPad',claim})
  assert.deepEqual(check(ready.claim),{ready:true})
  assert.deepEqual(check('x'.repeat(43)),{ready:false})
  assert.deepEqual(check(ready.claim,'second'),{ready:false})
  assert.deepEqual(f.poll(),{request:null})
  assert.throws(()=>f.call('ipad','respond',{id:sent.id,status:'ready'}),{status:409})
  assert.throws(()=>f.call('ipad','respond',{id:sent.id,status:'opened'}),{status:403})
  assert.throws(()=>f.call('ipad','respond',{id:sent.id,status:'opened',claim:'x'.repeat(43)}),{status:403})
  assert.throws(()=>f.call('manager','cancel',{id:sent.id}),{status:409})
  assert.deepEqual(f.call('ipad','respond',{id:sent.id,status:'opened',claim:ready.claim}),{status:'opened'})
  assert.deepEqual(f.call('manager','status',{id:sent.id}),{status:'opened'})
  assert.deepEqual(check(ready.claim),{ready:false})
  assert.throws(()=>f.call('ipad','respond',{id:sent.id,status:'opened',claim:ready.claim}),{status:409})
})

test('接收端可拒绝、不支持或领取后带 claim 取消，均不能重放',()=>{
  for(const status of ['rejected','unsupported']){
    for(const claimed of [false,true]){
      const f=fixture(),target=f.target(),sent=f.call('mac','send',{target,text:'打开米家'})
      const ready=claimed?f.call('ipad','respond',{id:sent.id,status:'ready'}):{}
      if(claimed)assert.throws(()=>f.call('ipad','respond',{id:sent.id,status}),{status:403})
      assert.deepEqual(f.call('ipad','respond',{id:sent.id,status,...(claimed?{claim:ready.claim}:{})}),{status})
      assert.deepEqual(f.poll(),{request:null})
      assert.deepEqual(f.call('mac','status',{id:sent.id}),{status})
      assert.throws(()=>f.call('ipad','respond',{id:sent.id,status:'ready'}),{status:409})
    }
  }
})

test('发送方取消、接收端离线/主动离开和 90 秒截止均阻止领取',()=>{
  for(const reason of ['cancel','leave','offline','expiry']){
    const f=fixture(),target=f.target(),sent=f.call('mac','send',{target,text:'打开米家'})
    if(reason==='cancel')f.call('mac','cancel',{id:sent.id})
    if(reason==='leave')f.call('ipad','leave')
    if(reason==='offline')f.advance(15_000)
    if(reason==='expiry')for(let i=0;i<9;i++){f.advance(10_000);f.poll()}
    assert.equal(f.call('mac','status',{id:sent.id}).status,['cancel','leave'].includes(reason)?'cancelled':'expired')
    assert.deepEqual(f.poll(),{request:null})
    assert.throws(()=>f.call('ipad','respond',{id:sent.id,status:'ready'}),e=>[404,409].includes(e.status))
    f.advance(150_000);assert.deepEqual(f.call('mac','status',{id:sent.id}),{status:'missing'})
  }
})

test('撤销接收设备、发起设备或管理权后，不能再领取；入口关闭同时清队列',()=>{
  for(const reason of ['receiver','sender','manager','origin']){
    const f=fixture(),target=f.target(),sent=f.call('manager','send',{target,text:'打开米家'})
    if(reason==='receiver')f.devices.delete('ipad')
    if(reason==='sender')f.devices.delete('manager')
    if(reason==='manager')f.devices.get('manager').manager=false
    if(reason==='origin')f.pad.clearOrigin(origin)
    if(reason==='receiver'){
      assert.throws(()=>f.poll(),{status:401})
      assert.equal(f.call('manager','status',{id:sent.id}).status,'cancelled')
    }else{
      assert.deepEqual(f.poll(),{request:null})
      assert.throws(()=>f.call('ipad','respond',{id:sent.id,status:'ready'}),e=>[404,409].includes(e.status))
    }
  }
})

test('队列每发送端及每目标最多一项，5 秒节流、每分钟上限防刷屏',()=>{
  const f=fixture(),target=f.target(),other=f.target('second')
  let sent=f.call('manager','send',{target,text:'打开米家'})
  assert.throws(()=>f.call('manager','send',{target:other,text:'打开音乐'}),{status:429})
  assert.throws(()=>f.call('otherManager','send',{target,text:'打开音乐'}),{status:429})
  f.call('ipad','respond',{id:sent.id,status:'rejected'})
  assert.throws(()=>f.call('manager','send',{target,text:'打开音乐'}),{status:429})
  for(let i=1;i<6;i++){
    f.advance(5000);f.poll();sent=f.call('manager','send',{target,text:'打开米家'})
    f.call('ipad','respond',{id:sent.id,status:'unsupported'})
  }
  f.advance(5000);f.poll()
  assert.throws(()=>f.call('manager','send',{target,text:'打开米家'}),{status:429})
  f.advance(31_000);const fresh=f.target();assert.equal(f.call('manager','send',{target:fresh,text:'打开音乐'}).status,'pending')
})

test('纯文本 1–180 字验证，拒绝 URL、自定义 scheme、控制字符与身份注入',()=>{
  const f=fixture(),target=f.target()
  for(const text of ['',null,{},'文'.repeat(181),'打开 https://example.com','打开example.com',
    'shortcuts://run-shortcut?name=unsafe','javascript:alert(1)','打开www.example.com','打开192.168.1.1',
    '打开\n音乐','打开\u200b音乐','<script>bad</script>','\ud800','打开ｈｔｔｐｓ：／／example.com'])
    assert.throws(()=>f.call('manager','send',{target,text}),{status:400})
  assert.throws(()=>f.call('manager','send',{target,text:'打开米家',deviceId:'mac'}),{status:400})
  const sent=f.call('manager','send',{target,text:'😀'.repeat(180)})
  assert.equal(f.poll().request.text,'😀'.repeat(180));assert.ok(sent.id)
})

test('时钟回退清除临时权限，close/remove 不保留请求',()=>{
  const f=fixture(),target=f.target(),sent=f.call('mac','send',{target,text:'打开米家'})
  f.pad.remove('ipad');assert.equal(f.call('mac','status',{id:sent.id}).status,'cancelled')
  f.advance(-1);assert.throws(()=>f.poll(),{status:503})
  f.advance(2);assert.deepEqual(f.call('mac','status',{id:sent.id}),{status:'missing'})
  f.poll();f.pad.close();assert.deepEqual(f.call('mac','list'),{targets:[]})
})

function appFixture(t){
  const state=mkdtempSync(join(tmpdir(),'jarvis-pad-fixture-'))
  const calls={model:0,house:0,lan:0,mac:[],confirmed:[]}
  const desktop={status:{available:true,enabled:true,inputEnabled:true},disconnect(){},close(){}}
  const app=createApp({state,root:process.cwd(),projects:[],adminOrigin,origin,
    makeCodex:()=>({close(){}}),desktop,
    assistant:{reply(){calls.model++;return {text:'model'}},cancel(){},close(){}},
    speech:{available:false,close(){}},house:{setup:()=>({configured:false}),query(){calls.house++;return null}},
    lan:{setup:()=>({configured:false}),query(){calls.lan++;return null}},
    macActions:{propose(text,id){calls.mac.push({text,id});return text==='打开微信'?{id:'proposal',label:'在 Mac 上打开微信'}:null},
      async execute(id,device,authorize){authorize();calls.confirmed.push({id,device});return {message:'已提交'}}}})
  const access=app.access
  access.state.devices=Object.values(contexts).filter(c=>!c.local).map(c=>({id:c.id,name:'设备 '+c.id,admin:false,origin:c.origin,manager:['manager','other-manager'].includes(c.id)}))
  access.windowDevice={id:'mac',name:'Mac',admin:true}
  for(const c of Object.values(contexts))access.sessions.set(c.id+'-session',{id:c.id,origin:c.origin,expires:Date.now()+60_000})
  t.after(()=>{app.close();rmSync(state,{recursive:true,force:true})})
  async function post(who,route,input,extra={}){
    const c=contexts[who],req=Readable.from([Buffer.from(JSON.stringify(input||{}))])
    req.url='/api/'+route;req.method='POST';req.headers={host:new URL(c.origin).host,origin:c.origin,'x-jarvis':'1',authorization:'Bearer '+c.id+'-session',...extra}
    const res={setHeader(){},writeHead(status){this.status=status},end(data){this.data=JSON.parse(data)}}
    await (c.local?app.local:app.remote).listeners('request')[0](req,res)
    return {status:res.status,data:res.data}
  }
  return {app,post,calls,desktop,access}
}

test('真实 HTTP 处理器显式分流 pad/mac，不绑定端口、不启动模型或执行真实动作',async t=>{
  const f=appFixture(t),send=(who,op,rest={})=>f.post(who,'answer',{mode:'pad',op,...rest})
  const me=await f.post('manager','me');assert.equal(me.data.portal.pad,true);assert.equal(me.data.portal.version,6)
  assert.equal((await send('ipad','poll',{platform:'iPad'})).status,200)
  const target=(await send('manager','list')).data.targets[0].id
  assert.equal((await send('phone','send',{target,text:'打开米家'})).status,403)
  const sent=await send('manager','send',{target,text:'打开米家'})
  const request=(await send('ipad','poll',{platform:'iPad'})).data.request
  assert.equal(request.id,sent.data.id);assert.equal(request.text,'打开米家')
  f.access.revoke('manager')
  assert.equal((await send('ipad','poll',{platform:'iPad'})).data.request,null)
  const unsupported=await f.post('mac','answer',{mode:'mac',text:'打开台灯'})
  assert.equal(unsupported.status,200);assert.match(unsupported.data.text,/请用明确的软件操作/)
  assert.equal((await f.post('phone','answer',{mode:'mac',text:'打开微信'})).data.action.id,'proposal')
  const result=await f.post('phone','confirm-mac',{id:'proposal'});assert.equal(result.status,200)
  f.desktop.status.enabled=false
  assert.equal((await f.post('phone','answer',{mode:'mac',text:'打开微信'})).status,403)
  assert.equal((await f.post('phone','confirm-mac',{id:'proposal'})).status,403)
  assert.equal(f.calls.model+f.calls.lan+f.calls.house,0)
  assert.deepEqual(f.calls.confirmed,[{id:'proposal',device:'phone'}])
})

test('pad 仍经过真实认证/来源校验，注销后收不到队列，参数不能冒用身份',async t=>{
  const f=appFixture(t),pad=(who,op,rest={})=>f.post(who,'answer',{mode:'pad',op,...rest})
  assert.equal((await f.post('ipad','answer',{mode:'pad',op:'poll',platform:'iPad'},{authorization:'Bearer invalid'})).status,401)
  assert.equal((await f.post('ipad','answer',{mode:'pad',op:'poll',platform:'iPad'},{origin:'https://evil.test'})).status,403)
  assert.equal((await pad('phone','poll',{platform:'iPad',id:'ipad'})).status,400)
  await pad('ipad','poll',{platform:'iPad'})
  const target=(await pad('mac','list')).data.targets[0].id
  const sent=(await pad('mac','send',{target,text:'打开音乐'})).data
  await f.post('ipad','logout')
  assert.equal((await pad('ipad','poll',{platform:'iPad'})).status,401)
  assert.equal((await pad('mac','status',{id:sent.id})).data.status,'cancelled')
  assert.equal(f.calls.model+f.calls.lan+f.calls.house+f.calls.mac.length,0)
})
