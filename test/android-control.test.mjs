import test from 'node:test'
import assert from 'node:assert/strict'
import {AndroidControl,androidIntent} from '../server/android-control.mjs'
import {inputText} from '../server/android-input.mjs'
import {chatTarget} from '../public/console.js'

test('安卓目标只匹配单一动作，保留 iPad 和 iPhone 指令的原有语义',()=>{
  for(const text of ['让安卓手机在淘宝闪购搜索番茄炒蛋','让安卓手机打开米家','让安卓手机关闭客厅灯','让安卓手机打开小红书','让安卓手机打开亲邻开门']){
    assert.equal(chatTarget(text,'auto','mac').target,'android')
    assert.ok(androidIntent(text))
  }
  assert.equal(androidIntent('让安卓手机在淘宝闪购搜索番茄炒蛋').app,'eleme')
  assert.equal(androidIntent('让安卓手机在饿了么搜索番茄炒蛋').app,'eleme')
  assert.equal(androidIntent('让安卓手机在淘宝搜索A4 纸').text,'A4 纸')
  assert.equal(androidIntent('让安卓手机查看米家').op,'read')
  assert.equal(androidIntent('让安卓手机打开米家').op,'launch')
  assert.equal(androidIntent('让安卓手机关闭客厅灯').desired,'off')
  for(const text of ['打开米家','打开客厅灯','让安卓手机关闭所有灯','让安卓手机打开密码锁','让iPad打开米家','让安卓手机提交订单','让安卓手机在淘宝搜索牛奶再付款','在安卓手机上支付','让安卓手机在淘宝搜索牛奶\n确认','让安卓手机在淘宝搜索x;foo'])
    assert.equal(androidIntent(text),null,text)
})

test('仅淘宝和淘宝闪购支持购物，亲邻开门与小红书确认后仅启动应用',async()=>{
  for(const name of ['米家','小红书','亲邻开门','美团','美团外卖','京东']){
    assert.equal(androidIntent('让安卓手机在'+name+'搜索商品'),null)
    assert.equal(androidIntent('让安卓手机在'+name+'把当前商品加入购物车'),null)
  }
  for(const command of ['打开美团','打开京东','打开美团外卖','开门','亲邻开门','在亲邻开门打开门禁','打开亲邻开门灯','打开小红书客厅灯','用小红书发笔记'])
    assert.equal(androidIntent('让安卓手机'+command),null,command)
  for(const [name,app] of [['淘宝','taobao'],['淘宝闪购','eleme'],['饿了么','eleme']]){
    const cart=androidIntent('让安卓手机在'+name+'将当前商品加入购物车')
    assert.equal(cart.op,'cart')
    assert.equal(cart.app,app)
  }
  const calls=[]
  const control=new AndroidControl({
    status:async()=>({installed:true,running:true,ready:true}),
    action:async body=>{calls.push(body);return {message:'已启动'}},
    inspect:()=>assert.fail('不应读取页面'),interact:()=>assert.fail('不应执行应用内操作')
  })
  for(const [name,app] of [['亲邻开门','qinlin'],['小红书','xhs']]){
    const ask=control.propose('让安卓手机打开'+name,'dev')
    if(app==='qinlin')assert.match(ask.text,/仅启动应用/)
    assert.deepEqual(calls,[])
    await control.handle({op:'confirm',id:ask.action.id},'dev',()=>{})
    assert.deepEqual(calls.splice(0),[{op:'launch',app}])
  }
})

test('过期、已替换与跨设备确认不能操作，核对米家回执后才报告灯状态',async()=>{
  let now=0,attempts=0,reply='unknown'
  const phone={status:async()=>({installed:true,running:true,ready:true}),action:async()=>({message:'ok'}),interact:async()=>{attempts++;return reply}}
  const c=new AndroidControl(phone,{now:()=>now,sleep:async()=>{}})
  const ask=()=>c.propose('让安卓手机关闭客厅灯','dev').action.id
  const confirm=(id,dev='dev')=>c.handle({op:'confirm',id},dev,()=>{})
  const first=ask(),next=ask()
  await assert.rejects(confirm(first),/失效/)
  await assert.rejects(confirm(next,'other'),/失效/)
  now+=60000
  await assert.rejects(confirm(next),/失效/)
  assert.equal(attempts,0)
  assert.match((await confirm(ask())).text,/无法核对/)
  reply='ok'
  assert.match((await confirm(ask())).text,/客厅灯已关闭/)
  assert.equal(attempts,2)
})

test('冷启动超时后不延迟执行，不把非米家页面当作设备状态',async()=>{
  let ready=false,op=[]
  const phone={status:async()=>({installed:true,running:ready,ready}),action:async b=>{op.push(b.op);return {message:'ok'}},
    inspect:async()=>({app:'taobao',nodes:[{text:'客厅灯已关闭'}]})}
  const c=new AndroidControl(phone,{sleep:async()=>{}})
  const run=()=>c.handle({op:'confirm',id:c.propose('让安卓手机查看米家','dev').action.id},'dev',()=>{})
  assert.match((await run()).text,/再重新/)
  assert.deepEqual(op,['start'])
  ready=true
  assert.match((await run()).text,/未能核对/)
  phone.inspect=async()=>({app:'mihome',nodes:[{text:'书房灯,已打开'},{text:'订单详情'},{text:'联系客服'}]})
  assert.equal((await run()).text,'米家当前页面显示\n书房灯,已打开')
})
test('中文只通过一次性组件传递，拒绝 shell 字符与未确认的输入',async()=>{
  let args
  await inputText('上海青 2',async a=>{args=a;return 'INSTRUMENTATION_RESULT: JARVIS_INPUT=ok\n'})
  assert.equal(Buffer.from(args.at(-2),'base64url').toString(),'上海青 2')
  assert.equal(args.at(-1),'local.jarvis.phone/.Type')
  await assert.rejects(inputText('$(echo x)',async()=>{}))
  await assert.rejects(inputText('橙子',async()=>''),/中文输入/)
})

test('加购只作用于当前页面，不唤醒或重开应用，不匹配付款和自动结算',async()=>{
  for(const text of ['让安卓手机在淘宝把当前商品加入购物车并付款','让安卓手机帮我结算','让安卓手机在米家将当前商品加入购物车'])
    assert.equal(androidIntent(text),null)
  const calls=[]
  const c=new AndroidControl({status:async()=>({installed:true,ready:true,running:true}),
    interact:async intent=>{calls.push(intent);return 'ok'}})
  const ask=c.propose('让安卓手机在淘宝把当前商品加入购物车','dev')
  assert.match(ask.text,/核对/)
  const result=await c.handle({op:'confirm',id:ask.action.id},'dev',()=>{})
  assert.equal(calls.length,1);assert.equal(calls[0].op,'cart')
  assert.match(result.text,/未提交订单/)
  for(const name of ['卧室空调','书房风扇','客厅空气净化器'])
    assert.equal(androidIntent('让安卓手机关闭'+name).text,name)
})

test('相同帧只回传标记，画面变化后重新压缩；不支持时返回原图',async()=>{
  let frame=Buffer.alloc(22000,5),encoded=0
  const jpeg=Buffer.from('ffd8ffeeffd9','hex')
  const phone={screen:async check=>{check();return frame}}
  const handler=new AndroidControl(phone,{encode:async()=>{encoded++;return jpeg}})
  const read=(opts={})=>handler.handle({op:'screen',...opts},'dev',()=>{})
  const legacy=await read()
  assert.deepEqual(legacy,{png:frame.toString('base64')})
  const one=await read({compact:true})
  assert.equal(one.jpeg,jpeg.toString('base64'))
  assert.equal(one.tag.length,43)
  assert.deepEqual(await read({since:one.tag,compact:true}),{unchanged:true,tag:one.tag})
  assert.equal(encoded,1)
  frame=Buffer.alloc(19000,9)
  const next=await read({since:one.tag,compact:true})
  assert.notEqual(next.tag,one.tag);assert.equal(encoded,2)
  for(const broken of [async()=>{throw Error('timeout')},async()=>Buffer.alloc(25000),async()=>Buffer.from('invalid')]){
    const instance=new AndroidControl(phone,{encode:broken})
    const result=await instance.handle({op:'screen',compact:true},'dev',()=>{})
    assert.equal(result.png,frame.toString('base64'))
  }
})

test('屏幕压缩完成前撤销会话，不能返回图片或帧标记',async()=>{
  let live=true
  const instance=new AndroidControl({screen:async()=>Buffer.alloc(20000)},{encode:async()=>{live=false}})
  await assert.rejects(instance.handle({op:'screen',compact:true},'phone',()=>{if(!live)throw Error('revoked')}),/revoked/)
})
