import test from 'node:test'
import assert from 'node:assert/strict'
import {deviceRequest,deviceHelp} from '../public/device-flow.js'
import {DevicePlans} from '../server/device-plans.mjs'
import {MacActions} from '../server/mac-actions.mjs'
import {AndroidControl} from '../server/android-control.mjs'

const sample='把 Mac mini 音量调到 35%，然后让安卓手机回到桌面'
const prepare=(text=sample,selection='auto')=>({mode:'devicePlan',op:'prepare',selection,text})
const run=id=>({mode:'devicePlan',op:'run',id})
function harness(t,{chooseActions,ready=true,execute}={}){
  const calls=[]
  let clock=4000
  const android=new AndroidControl({
    status:async()=>({installed:true,ready,running:ready,apps:[{id:'mihome',installed:true}]}),
    async action(cmd,check){check();calls.push(cmd.key||cmd.op);return {message:'安卓已收到操作'}}
  })
  const mac=new MacActions({platform:'darwin',executor:async(file,args)=>{
    calls.push(args.at(-1))
    if(execute)return execute()
    return {stdout:'ok'}
  }})
  const plans=new DevicePlans({mac,android,assistant:{chooseActions},now:()=>clock})
  t.after(()=>{plans.close();android.close()})
  return {calls,plans,advance:ms=>clock+=ms,
    send:(body,device='actor',guard=()=>{})=>plans.handle(body,device,guard)}
}

test('首页识别双设备和显式目标，引用内容、应用开发、否定和未指定目标的导航不当成设备步骤',()=>{
  assert.equal(deviceHelp('你可以控制安卓和 Mac mini 吗？'),true)
  assert.equal(deviceHelp('设备控制权限'),true)
  assert.deepEqual(deviceRequest('查看安卓和 Mac mini 的运行状态').steps.map(s=>s.intent?.op||s.intent?.kind),['status','appsStatus'])
  assert.deepEqual(deviceRequest(sample).steps.map(s=>s.intent?.kind||s.intent?.op),['volume','key'])
  for(const text of ['新建备忘录：'+sample,'用 Safari 搜索'+sample,'不要'+sample,'如果'+sample,'请写个脚本'+sample,
    '帮我排查安卓手机项目的运行状态','iPhone打开微信然后让安卓手机返回','回到桌面','让 MacBook 暂停音乐']){
    assert.equal(deviceRequest(text),null,text)
  }
  assert.ok(deviceRequest(sample,'android').error)
  assert.ok(deviceRequest('让安卓手机返回，然后打开单元门').error)
})

test('只能由请求方确认一份未过期的完整计划，取消、替换、参数篡改、并发重放都不能越权执行',async t=>{
  const {send,calls,advance}=harness(t)
  const {id:a}=await send(prepare())
  assert.deepEqual(calls,[])
  await send({...run(a),op:'cancel'})
  await assert.rejects(send(run(a)),{status:409})
  const {id:b}=await send(prepare())
  advance(60000)
  await assert.rejects(send(run(b)),{status:409})
  const {id:c}=await send(prepare())
  const {id:d,count,text}=await send(prepare())
  assert.equal(count,2)
  assert.match(text,/35%.*\n.*桌面/)
  await assert.rejects(send(run(c)),{status:409})
  await assert.rejects(send(run(d),'other'),{status:409})
  await assert.rejects(send({...run(d),command:'另一条指令'}),{status:400})
  assert.deepEqual(calls,[])
  const first=send(run(d))
  await assert.rejects(send(run(d)),{status:409})
  const result=await first
  assert.match(result.text,/安卓已收到操作/)
  assert.deepEqual(calls,['absolute','home'])
  await assert.rejects(send(run(d)),{status:409})
})

test('每步执行前复核全部目标，首步失败、安卓未就绪、执行中撤权时不能继续',async t=>{
  const a=harness(t,{ready:false})
  const proposal=await a.send(prepare('让安卓手机返回，然后让 Mac mini 暂停音乐'))
  assert.match((await a.send(run(proposal.id))).text,/后续 1 步未执行/)
  assert.deepEqual(a.calls,[])
  const b=harness(t,{execute(){throw Error('failed')}})
  const {id}=await b.send(prepare())
  assert.match((await b.send(run(id))).text,/后续 1 步未执行/)
  assert.deepEqual(b.calls,['absolute'])
  const c=harness(t,{execute(){c.plans.forget('actor');return {stdout:'ok'}}})
  const p=await c.send(prepare())
  await assert.rejects(c.send(run(p.id)),{status:409})
  assert.deepEqual(c.calls,['absolute'])
})

test('口语匹配仅接受给定候选序号，不可由模型填写命令、改变目标或减少步骤',async t=>{
  const request=prepare('把 Mac mini 的声音弄小点，然后让安卓手机退回上一层')
  const good=harness(t,{chooseActions(items){
    assert.deepEqual(items.map(s=>s.target),['mac','android'])
    return items.map(({choices},i)=>choices.indexOf(['音量调低一点','返回上一级'][i])+1)
  }})
  const p=await good.send(request)
  assert.equal(p.count,2)
  assert.deepEqual(good.calls,[])
  await good.send(run(p.id))
  assert.deepEqual(good.calls,['relative','back'])
  for(const reply of [null,[],[1],[1,100],[1,0],[1,'1'],['rm -rf','打开单元门'],{id:'fake'},[1,1,1]]){
    const h=harness(t,{chooseActions:async()=>reply})
    const result=await h.send(request)
    assert.equal(result.id,undefined)
    assert.deepEqual(h.calls,[])
  }
})

test('拒绝无权目标时不调用模型、不部分执行，条数或数值不合法也不会被改写',async t=>{
  let used=0
  const {send,calls}=harness(t,{chooseActions:()=>{used++;return [1]}})
  await assert.rejects(send(prepare('把 Mac mini 的声音弄小点，然后让安卓手机退回上一层'),'actor',target=>{
    if(target==='android')throw Object.assign(Error('不可操作'),{status:403})
  }),{status:403})
  await assert.rejects(send(prepare('把 Mac mini 音量调到 200%，然后让安卓手机回到桌面')),{status:400})
  for(const text of ['让 Mac mini 暂停音乐，然后让安卓手机打开单元门','让安卓手机返回，然后返回，然后返回，然后返回，然后返回',
    '把Mac mini音量弄到75','让安卓打开米家然后开启客厅灯然后开启阳台灯']){
    assert.equal((await send(prepare(text))).id,undefined)
  }
  assert.equal(used,0)
  assert.deepEqual(calls,[])
})
