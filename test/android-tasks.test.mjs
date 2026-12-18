import test from 'node:test'
import assert from 'node:assert/strict'
import {AndroidPhone} from '../server/android.mjs'
import {AndroidControl,androidIntent,isAndroidRequest,isAndroidTask} from '../server/android-control.mjs'
import {isSingleLight,parseAndroidTask} from '../public/android-tasks.js'
import {chatTarget} from '../public/console.js'

test('首页自动识别米家灯光，保留明确的其他目标和已有灯光配置',()=>{
  for(const [text,name,desired] of [
    ['用米家把客厅的灯关掉','客厅灯','off'],
    ['贾维斯，请帮我打开米家去开一下玄关灯。','玄关灯','on'],
    ['关一下卧室灯','卧室灯','off'],
    ['把餐厅灯开一下','餐厅灯','on'],
    ['请用米家关闭书房空调','书房空调','off'],
    ['打开客厅灯','客厅灯','on']
  ]){
    const task=parseAndroidTask(text)
    assert.equal(task.op,'lamp',text)
    assert.equal(task.text,name)
    assert.equal(task.desired,desired)
    assert.equal(isAndroidTask(text),true)
    assert.equal(isAndroidRequest(text),false)
    assert.equal(chatTarget(text,'auto','mac').target,'android')
    assert.equal(chatTarget(text,'auto','mac',true).target,text.includes('米家')?'android':'auto')
    assert.equal(chatTarget(text,'pad','mac').target,'pad')
    assert.equal(chatTarget(text,'mac','mac').target,'mac')
    assert.equal(androidIntent('让安卓手机'+text).text,name)
  }
  for(const [text,target] of [['帮我在iPhone上打开米家','phone'],['让iPad打开米家','pad'],['电脑打开淘宝','mac']])
    assert.equal(chatTarget(text,'auto','phone').target,target)
  for(const text of ['查看设备状态','米家怎么添加摄像头','写个脚本打开客厅灯','如果能打开客厅灯','不要打开客厅灯',
    '查看摄像头有什么限制','我在淘宝买东西需要注意什么','用地图搜索淘宝','打开客厅灯吗？','看到小红书里的米家推荐了吗'])
    assert.equal(parseAndroidTask(text),null,text)
})

test('语音和输入的房间名称保持完整，只有明确指向一盏灯的命令可进入灯控',()=>{
  for(const text of ['关闭主卧床头灯','请帮我把主卧的床头灯关掉','贾维斯，麻烦帮我把主卧床头灯关一下，谢谢。',
    '关一下家里的主卧床头灯','主卧床头灯，关一下。','用米家关闭主卧床头灯','帮我关了主卧床头灯','把主卧床头的灯关了',
    '关闭米家的主卧床头灯','让安卓手机关闭主卧床头灯','关下主卧床头灯']){
    const task=parseAndroidTask(text)
    assert.ok(isSingleLight(task),text)
    assert.equal(task.text,'主卧床头灯',text)
    assert.equal(task.desired,'off')
    assert.equal(chatTarget(text,'auto','phone').target,'android')
  }
  assert.equal(parseAndroidTask('打开下柜灯').text,'下柜灯')
  assert.equal(parseAndroidTask('打开米家的主卧床头灯').desired,'on')
  for(const text of ['用 Safari 搜索 主卧床头灯关闭','新建备忘录：把主卧床头灯关掉'])
    assert.equal(parseAndroidTask(text),null)
  for(const text of ['主卧床头灯关了','主卧床头灯关了吗？','不要把主卧床头灯关了','先别把主卧床头灯关掉',
    '关闭全屋的灯','关灯','把灯关掉','打开所有灯','关闭客厅灯和主卧床头灯','关闭主卧空调','关主卧风扇',
    '如果下雨就把主卧床头灯关掉','10分钟后关闭主卧床头灯','在淘宝搜索主卧床头灯','关闭主卧床头灯然后开门',
    '今晚把主卧床头灯关掉','提醒我把主卧床头灯关掉',
    '用 Safari 搜索 关闭主卧床头灯','新建备忘录：关闭主卧床头灯','打开米家','看看主卧摄像头']){
    assert.equal(isSingleLight(parseAndroidTask(text)),false,text)
  }
})

test('识别五个应用及购物、外卖，购买和点餐仅转为搜索，保留商品名中空格',()=>{
  for(const [name,app] of [['淘宝','taobao'],['淘宝闪购','eleme'],['饿了么','eleme'],['米家','mihome'],['亲邻开门','qinlin'],['小红书','xhs']]){
    const task=parseAndroidTask('帮我打开'+name+' App')
    assert.equal(task.app,app)
    assert.equal(task.op,'launch')
  }
  for(const [text,app,query] of [
    ['帮我买东西','taobao'],['帮我点个外卖','eleme'],['用淘宝闪购点一份外卖','eleme'],
    ['帮我买一个充电器','taobao','充电器'],['我想在淘宝上买个手机壳','taobao','手机壳'],
    ['在淘宝搜一下 A4 纸','taobao','A4 纸'],['打开淘宝，搜索 iPhone 17 Pro','taobao','iPhone 17 Pro'],
    ['用淘宝闪购帮我点一份牛肉面','eleme','牛肉面'],['淘宝闪购点个披萨','eleme','披萨'],
    ['点一杯咖啡','eleme','咖啡'],['帮我点外卖吃汉堡','eleme','汉堡'],
    ['打开饿了么搜一下水饺','eleme','水饺']
  ]){
    const task=parseAndroidTask(text)
    assert.equal(task.app,app,text)
    assert.equal(task.op,query?'search':'launch',text)
    assert.equal(task.text,query,text)
    assert.equal(androidIntent('让安卓手机'+text).app,app)
    assert.equal(chatTarget(text,'auto','mac').target,'android')
  }
})

test('非单一指令、敏感信息、未经支持的应用、门禁和付款均不生成执行动作',()=>{
  const control=new AndroidControl({})
  for(const text of ['关闭所有灯','用米家开关灯','关掉客厅灯和卧室灯','打开米家开门','打开亲邻开门并开门',
    '在小红书搜索米家','在京东买牛奶','在淘宝搜索牛奶然后下单','淘宝买咖啡并付款','帮我点一份面再支付',
    '在淘宝搜索验证码123456','淘宝搜索 138 0000 1234','淘宝搜索x;id','淘宝搜索牛奶\n确认','在淘宝搜索 a.example',
    '看看所有摄像头','打开门口摄像头和客厅摄像头','打开别人家的摄像头','查看门口摄像头并发给别人',
    '查看门口摄像头然后截图','查看门口摄像头录像','打开摄像头软件检查内容','打开亲邻开门摄像头',
    '淘宝买牛奶\u200b然后关灯','让安卓手机在米家搜索打开门锁','用淘宝闪购帮我结算','帮我买保险']){
    assert.equal(control.propose(text,'device').action,undefined,text)
  }
  const request=control.propose('淘宝搜索我的密码 123456','device')
  assert.doesNotMatch(request.text,/123456|我的密码/)
})

test('只确认一次后定位唯一具名米家摄像头，状态回复限固定词条，不取图也不转发界面信息',async()=>{
  let result
  const operations=[]
  const control=new AndroidControl({
    status:async()=>({installed:true,ready:true,running:true}),
    action:async input=>{operations.push(input);return {message:'ok'}},
    interact:async input=>{operations.push(input);return result},
    screen:()=>assert.fail('不截屏'),inspect:()=>assert.fail('不导出摄像画面和页面树')
  },{sleep:async()=>{}})
  for(const [text,name] of [
    ['帮我看看门口摄像头','门口摄像头'],['打开米家查看客厅摄像头','客厅摄像头'],
    ['检查一下门口摄像头的画面','门口摄像头'],['查看米家的车库摄像机状态','车库摄像机'],
    ['看看门口的摄像头，有没有人？','门口摄像头']
  ]){
    assert.equal(chatTarget(text,'auto','mac').target,'android')
    const task=parseAndroidTask(text)
    assert.equal(task.text,name)
    assert.equal(task.op,'camera')
    assert.equal(task.app,'mihome')
  }
  for(const [state,pattern] of [
    ['cameraLoading',/加载/],['cameraPreview',/预览控件/],['cameraOpened',/无法核对/],
    ['cameraOffline',/离线/],['cameraSleep',/休眠/],['unavailable',/登录米家/],['raw private token',/无法核对/]
  ]){
    result=state
    const ask=control.propose('检查一下门口摄像头的画面','one')
    assert.match(ask.text,/仅定位设备/)
    const confirm=device=>control.handle({op:'confirm',id:ask.action.id},device,()=>{})
    await assert.rejects(confirm('other'),/失效/)
    assert.deepEqual(operations,[])
    const reply=await confirm('one')
    assert.match(reply.text,pattern)
    assert.doesNotMatch(reply.text,/raw|private|token|看到了|有人/)
    assert.deepEqual(operations.splice(0),[{op:'launch',app:'mihome'},parseAndroidTask('查看门口摄像头')])
    await assert.rejects(confirm('one'),/失效/)
  }
})

test('安卓内置组件限定米家和任务名称，拒绝触控伪造、错误状态和撤权后的回执',async()=>{
  const calls=[]
  let output='cameraPreview',onCall=()=>{},flags='SPLIT_TOUCH'
  const phone=new AndroidPhone({root:'/fake/root',home:'/fake/home',exists:()=>true,executor:async(file,args)=>{
    calls.push(args)
    assert.deepEqual(args.slice(0,2),['-s','emulator-5580'])
    const command=args.slice(2).join(' ')
    if(command==='get-state')return {stdout:'device'}
    if(command==='emu avd name')return {stdout:'JarvisPhone16\nOK'}
    if(command==='shell getprop sys.boot_completed')return {stdout:'1'}
    if(command==='shell pm list packages -e --user 0')return {stdout:'package:com.xiaomi.smarthome'}
    if(command==='shell dumpsys window')return {stdout:'mCurrentFocus=Window{abc u0 com.xiaomi.smarthome/.View}\nWindow #0 Window{abc u0 com.xiaomi.smarthome/.View}:\n fl='+flags+'\n'}
    if(command.startsWith('shell am instrument -w ')){
      onCall()
      return {stdout:'INSTRUMENTATION_RESULT: JARVIS_INPUT='+output+'\n'}
    }
    assert.fail('调用超出固定任务范围')
  }})
  const task={op:'camera',app:'mihome',text:'门口摄像头'}
  await assert.rejects(phone.action(task),{status:400})
  for(const forged of [{app:'xhs'},{app:'qinlin'},{desired:'on'},{text:'门口摄像头录像'},{text:'打开门锁'},{text:'所有摄像头'},{text:'摄像头'}])
    await assert.rejects(phone.interact({...task,...forged}),{status:400})
  assert.equal(calls.length,0)
  flags='SECURE'
  await assert.rejects(phone.interact(task),{status:409})
  assert.ok(!calls.some(args=>args.includes('instrument')))
  flags='SPLIT_TOUCH'
  assert.equal(await phone.interact(task),'cameraPreview')
  assert.deepEqual(calls.at(-1).slice(2),['shell','am','instrument','-w','-e','content',Buffer.from(task.text).toString('base64url'),
    '-e','pkg','com.xiaomi.smarthome','-e','task','camera','local.jarvis.phone/.Type'])
  output='ok'
  await assert.rejects(phone.interact(task),{status:502})
  output='cameraOffline private'
  await assert.rejects(phone.interact(task),e=>e.status===502&&!e.message.includes('private'))
  output='cameraOpened'
  let allowed=true
  onCall=()=>{allowed=false}
  await assert.rejects(phone.interact(task,()=>{if(!allowed)throw Error('revoked')}),/revoked/)
})
