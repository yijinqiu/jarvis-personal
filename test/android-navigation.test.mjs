import test from 'node:test'
import assert from 'node:assert/strict'
import {parseAndroidTask} from '../public/android-tasks.js'
import {AndroidControl,androidIntent,isAndroidRequest} from '../server/android-control.mjs'
import {AndroidPhone} from '../server/android.mjs'

const ready={installed:true,running:true,ready:true,apps:[
  {id:'mihome',installed:true},{id:'taobao',installed:false},
  {id:'unknown',name:'勿转发包名',installed:true}
]}
function mock(phone={},options={}){
  const actions=[]
  const control=new AndroidControl({
    async status(){return ready},
    async action(body,check,local,{protectedCheck}={}){
      check()
      actions.push({body,protectedCheck})
      return {message:'已发送'}
    },
    ...phone
  },{sleep:async()=>{},...options})
  const ask=text=>control.propose(text,'owner').action.id
  const confirm=(id,who='owner',guard=()=>{})=>control.handle({op:'confirm',id},who,guard)
  return {control,actions,ask,confirm,send:text=>confirm(ask(text))}
}

test('明确寻址后才接受安卓系统指令，问句只能读状态',()=>{
  for(const [text,op] of [
    ['让安卓手机查看运行状态','status'],['安卓手机有哪些应用？','status'],
    ['安卓手机开机了吗？','status'],['查看安卓手机安装的常用应用','status'],
    ['查看安卓虚拟手机是否安装米家','status'],['启动安卓虚拟机','start'],
    ['贾维斯，帮我唤醒 Android 模拟器。','start'],['让安卓手机回到桌面','key'],
    ['请在安卓手机上打开最近任务','key'],['安卓手机上滑','swipe'],['安卓手机往下滑动一下','swipe']
  ]){
    assert.equal(parseAndroidTask(text)?.op,op,text)
    assert.ok(isAndroidRequest(text),text)
    assert.equal(androidIntent(text)?.op,op,text)
  }
  for(const text of ['返回上一级','回到桌面','向上滑动','启动','状态','查看常用应用','让iPad回到桌面',
    '让安卓手机关机','让安卓手机重启','让安卓手机安装米家','安卓手机开门','让安卓手机返回再打开米家',
    '让安卓手机输入密码','让安卓手机向下滑动两次','让安卓手机点击 50 80','让安卓手机上滑吗？',
    '不要让安卓手机上滑','让安卓手机不要返回','在备忘录中记下启动安卓虚拟机','用 Safari 搜索 安卓手机上滑']){
    assert.equal(parseAndroidTask(text),null,text)
  }
})

test('运行和安装情况只读白名单，不唤醒关机手机、不将未知软件当成未安装',async()=>{
  let state=ready
  const f=mock({status:async()=>state})
  const all=await f.send('查看安卓手机状态')
  assert.match(all.text,/正在运行/)
  assert.match(all.text,/米家已安装/)
  assert.match(all.text,/淘宝未安装或未启用/)
  assert.doesNotMatch(all.text,/勿转发包名|unknown/)
  const one=await f.send('安卓手机是否安装了米家？')
  assert.match(one.text,/米家已安装/)
  assert.doesNotMatch(one.text,/淘宝/)
  assert.equal((await f.send('安卓手机淘宝安装了吗？')).halt,true)
  assert.match((await f.send('查看安卓手机小红书的安装情况')).text,/无法核对/)
  state={installed:true,running:false,ready:false,apps:[{id:'mihome',installed:false}]}
  const off=await f.send('安卓手机状态')
  assert.match(off.text,/关机/)
  assert.doesNotMatch(off.text,/米家/)
  assert.deepEqual(f.actions,[])
})

test('开机等待就绪，不启动应用、解锁或重复启动，等待超时停止后续计划',async()=>{
  let calls=0
  const f=mock({status:async()=>calls++<2?{installed:true,running:calls>1,ready:false}:ready})
  assert.match((await f.send('启动安卓手机')).text,/就绪/)
  assert.match((await f.send('让安卓手机开机')).text,/就绪/)
  assert.deepEqual(f.actions.map(x=>x.body),[{op:'start'}])
  const waiting=mock({status:async()=>({installed:true,running:true,ready:false})})
  assert.equal((await waiting.send('唤醒安卓模拟器')).halt,true)
  assert.deepEqual(waiting.actions,[])
})

test('单独确认一次只发固定按键或中心区域滑动，关机不延迟执行，单灯权限不能用于导航',async()=>{
  const f=mock()
  for(const [cmd,body] of [
    ['返回上一级',{op:'key',key:'back'}],['回到桌面',{op:'key',key:'home'}],
    ['打开最近任务',{op:'key',key:'recent'}],
    ['向上滑动',{op:'swipe',x:0.5,y:0.72,toX:0.5,toY:0.28}],
    ['下滑一次',{op:'swipe',x:0.5,y:0.28,toX:0.5,toY:0.72}]
  ]){
    const id=f.ask('让安卓手机'+cmd)
    await assert.rejects(f.control.confirmLight(id,'owner',()=>{}),/失效/)
    await assert.rejects(f.control.handle({op:'confirm',id,x:0.6},'owner',()=>{}),/失效/)
    await assert.rejects(f.confirm(id,'other'),/失效/)
    assert.deepEqual(f.actions,[])
    assert.deepEqual(await f.confirm(id),{text:'已发送'})
    await assert.rejects(f.confirm(id),/失效/)
    assert.deepEqual(f.actions.splice(0),[{body,protectedCheck:body.key!=='home'}])
  }
  const off=mock({status:async()=>({installed:true,running:false,ready:false})})
  assert.equal((await off.send('让安卓手机上滑')).halt,true)
  assert.deepEqual(off.actions,[])
})

test('过期或状态检查中途撤权不会再操作，未知启动结果不继续米家交互',async()=>{
  let now=0,live=true
  const f=mock({async status(){live=false;return ready}},{now:()=>now})
  const expired=f.ask('让安卓手机返回')
  now=60000
  await assert.rejects(f.confirm(expired),/失效/)
  await assert.rejects(f.confirm(f.ask('安卓手机打开最近任务'),'owner',()=>assert.ok(live,'已撤权')),/已撤权/)
  assert.deepEqual(f.actions,[])
  const uncertain=mock({action:async()=>({message:'无法核实启动结果',halt:true})})
  assert.deepEqual(await uncertain.send('让安卓手机查看米家'),{text:'无法核实启动结果',halt:true})
  const missing=mock({interact:async()=>'unavailable'})
  assert.equal((await missing.send('关闭主卧床头灯')).halt,true)
})

test('受保护或无法核实的安卓窗口拒绝聊天滑动和返回，允许退到桌面，不获取截图',async()=>{
  const id='Window{9cec7 u0 example.app/.Example}',sent=[]
  let flags='SECURE HARDWARE_ACCELERATED'
  const phone=new AndroidPhone({root:'/mock',home:'/fake',exists:()=>true,executor:async(_file,args)=>{
    const cmd=args.slice(2).join(' ')
    if(cmd.startsWith('shell input ')){sent.push(cmd);return {stdout:''}}
    const fixture={
      'get-state':'device','emu avd name':'JarvisPhone16\nOK','shell getprop sys.boot_completed':'1',
      'shell pm list packages -e --user 0':'','shell dumpsys window displays':' cur=720x1280 ',
      'shell dumpsys window':'  mCurrentFocus='+id+'\n  Window #1 '+id+':\n   fl='+flags+'\n'
    }
    assert.ok(Object.hasOwn(fixture,cmd),cmd)
    return {stdout:fixture[cmd]}
  }})
  const control=new AndroidControl(phone)
  const send=text=>control.handle({op:'confirm',id:control.propose(text,'owner').action.id},'owner',()=>{})
  await assert.rejects(send('安卓手机向上滑动'),/保护/)
  flags=''
  await assert.rejects(send('安卓手机返回上一级'),/保护/)
  assert.deepEqual(sent,[])
  await send('安卓手机回到桌面')
  flags='SPLIT_TOUCH HARDWARE_ACCELERATED'
  await send('安卓手机返回上一级')
  assert.deepEqual(sent,['shell input keyevent 3','shell input keyevent 4'])
})
