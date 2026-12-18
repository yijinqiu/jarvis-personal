import test from 'node:test'
import assert from 'node:assert/strict'
import {AndroidPhone,parseAndroidCommand} from '../server/android.mjs'

const root='/fake/app dir',home='/fake/home'
const marker=home+'/.android/avd/JarvisPhone16.avd/.jarvis-created'
const serial=['-s','emulator-5580']
const pkg={taobao:'com.taobao.taobao',xhs:'com.xingin.xhs',mihome:'com.xiaomi.smarthome',qinlin:'com.qinlin.edoor',eleme:'me.ele'}
const packages=Object.values(pkg)
const png=Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+XlZkAAAAASUVORK5CYII=','base64')
const node=(attrs='',packageName=pkg.mihome,pwd=false)=>'<node package="'+packageName+'" password="'+pwd+'" bounds="[0,0][360,320]" '+attrs+'/>'
const display=pkg=>' Display: init=720x1280 320dpi cur=720x1280 app=720x1190\n  mCurrentFocus=Window{b45ce u0 '+pkg+'/.App}\n'
const fixture=(overrides={})=>{
  const f={calls:[],state:'device',use16:false,name:'JarvisPhone\r\nOK\r\n',boot:'1\n',packages,
    display:display(pkg.mihome),image:png,xml:'',result:'INSTRUMENTATION_RESULT: JARVIS_INPUT=ok\nINSTRUMENTATION_CODE: -1\n',
    ...overrides}
  const exists=path=>path===marker?f.use16:path!==f.missing
  f.phone=new AndroidPhone({root,home,exists,executor:async(file,args,options)=>{
    const command=args.slice(2).join(' ')
    f.calls.push({file,args,options,command})
    if(f.wait)await f.wait(command)
    if(file==='/bin/bash')return {stdout:'ok'}
    if(command==='get-state'){
      if(f.state==='missing')throw Object.assign(Error('test'),{stderr:"error: device 'emulator-5580' not found"})
      return {stdout:f.state}
    }
    if(command==='emu avd name')return {stdout:f.name}
    if(command==='shell getprop sys.boot_completed')return {stdout:f.boot}
    if(command==='shell pm list packages -e --user 0')return {stdout:f.packages.map(p=>'package:'+p).join('\r\n')}
    if(command==='shell dumpsys window displays')return {stdout:f.display}
    if(command==='shell dumpsys window')return {stdout:f.windowDump}
    if(command==='exec-out screencap -p')return {stdout:f.image}
    if(command==='shell -tt uiautomator dump /dev/tty')return {stdout:'<hierarchy rotation="0">'+f.xml+'</hierarchy>'}
    if(command.startsWith('shell am instrument '))return {stdout:f.result}
    if(command.startsWith('shell cmd package resolve-activity'))return {stdout:f.component??('priority=0\n'+args.at(-1)+'/.MainActivity\r\n')}
    if(command.startsWith('shell am start '))return {stdout:f.output||'Status: ok\nComplete\n'}
    if(command.startsWith('shell input '))return {stdout:''}
    throw Error('unexpected command')
  }})
  return f
}

test('安卓启动指令必须指明目标，只接受白名单中的单个应用',()=>{
  for(const [s,id] of [['让安卓手机打开米家','mihome'],['帮我在安卓虚拟手机上打开米家。','mihome'],
    ['贾维斯，请在 Android 模拟器上启动小红书！','xhs'],['安卓打开淘宝闪购','eleme'],
    ['安卓手机打开饿了么','eleme'],['在安卓虚拟机里打开淘宝 App','taobao'],['用安卓打开亲邻开门','qinlin']]){
    const command=parseAndroidCommand(s)
    assert.equal(command?.app,id,s)
    assert.equal(command.op,'launch')
    assert.match(command.label,/^打开/)
  }
  for(const s of [null,{},'打开米家','在手机上打开米家','让 iPad 打开米家','不要让安卓手机打开淘宝',
    '安卓打开京东','安卓打开美团','安卓打开美团外卖','安卓打开淘宝; id','安卓打开淘宝\n','安卓打开第三方','如果安卓打开小红书',
    '安卓开门','安卓亲邻开门','安卓打开亲邻开门并开门','安卓启动小红书并发布',
    '安卓打开米\u200b家','安卓打开米家和淘宝','安卓手机购买商品','安卓打开淘宝'.repeat(128)])
    assert.equal(parseAndroidCommand(s),null)
})

test('未安装时不执行任何进程；启动与停止只调用固定脚本，连续请求不重复启动',async()=>{
  const f=fixture({missing:home+'/Library/Android/sdk/platform-tools/adb',state:'missing'})
  assert.equal((await f.phone.status()).installed,false)
  await assert.rejects(f.phone.action({op:'start'}),{status:409})
  assert.equal(f.calls.length,0)
  f.missing=null
  assert.equal((await f.phone.status()).running,false)
  await f.phone.action({op:'start'})
  await f.phone.action({op:'start'})
  assert.equal((await f.phone.status()).running,true)
  await assert.rejects(f.phone.action({op:'stop'}),{status:409})
  f.state='offline'
  await assert.rejects(f.phone.action({op:'stop'}),{status:409})
  f.state='device';f.boot='0'
  const status=await f.phone.status()
  assert.equal(status.ready,false)
  assert.equal(status.running,true)
  await assert.rejects(f.phone.screen(),{status:409})
  await f.phone.action({op:'stop'})
  assert.deepEqual(f.calls.filter(c=>c.file==='/bin/bash').map(c=>c.args),
    [[root+'/android/phone.sh','start'],[root+'/android/phone.sh','stop']])
})

test('拒绝操作同端口的其他模拟器、格式异常或未验证的设备',async()=>{
  const f=fixture({name:'OtherPhone\nOK'})
  assert.equal((await f.phone.status()).ready,false)
  for(const op of [{op:'start'},{op:'stop'},{op:'launch',app:'taobao'},{op:'key',key:'home'}])
    await assert.rejects(f.phone.action(op),{status:409})
  f.name='JarvisPhone\nOK\nother'
  await assert.rejects(f.phone.screen(),{status:409})
  await assert.rejects(f.phone.inspect(),{status:409})
  await assert.rejects(f.phone.interact({op:'search',app:'eleme',text:'铅笔'}),{status:409})
  assert.ok(f.calls.every(c=>['get-state','emu avd name'].includes(c.command)))
})

test('按创建标记选择 Android 16，未升级时继续使用 14，版本号不依赖额外的设备查询',async()=>{
  for(const [use16,version,name,other] of [[false,'14','JarvisPhone','JarvisPhone16'],[true,'16','JarvisPhone16','JarvisPhone']]){
    const f=fixture({use16,name:name+'\r\nOK\r\n',missing:home+'/.android/avd/'+other+'.avd/config.ini'})
    const status=await f.phone.status()
    assert.equal(status.version,version)
    assert.equal(status.ready,true)
    assert.deepEqual(f.calls.map(c=>c.command),['get-state','emu avd name','shell getprop sys.boot_completed','shell pm list packages -e --user 0'])
    f.name=name
    assert.deepEqual(await f.phone.screen(),png)
    assert.ok(f.calls.every(c=>c.args[0]==='-s'&&c.args[1]==='emulator-5580'))
    f.state='missing'
    const off=await f.phone.status()
    assert.equal(off.version,version)
    assert.equal(off.running,false)
    f.use16=!use16
    await assert.rejects(f.phone.action({op:'start'}),{status:409,message:/重新打开/})
    assert.ok(!f.calls.some(c=>c.file==='/bin/bash'))
  }
})

test('新旧虚拟机共用端口时拒绝另一台设备，16 的配置缺失也不会降级或访问 14',async()=>{
  for(const [use16,name] of [[true,'JarvisPhone'],[false,'JarvisPhone16'],[true,'JarvisPhone16\nOK\nextra']]){
    const f=fixture({use16,name:name+'\nOK\n'})
    const status=await f.phone.status()
    assert.equal(status.version,use16?'16':'14')
    assert.equal(status.ready,false)
    assert.deepEqual(status.apps,[])
    await assert.rejects(f.phone.screen(),{status:409})
    for(const op of [{op:'start'},{op:'startWindow'},{op:'stop'},{op:'key',key:'home'}])
      await assert.rejects(f.phone.action(op,()=>{},true),{status:409})
    assert.ok(f.calls.every(c=>['get-state','emu avd name'].includes(c.command)))
  }
  const f=fixture({use16:true,missing:home+'/.android/avd/JarvisPhone16.avd/config.ini'})
  const status=await f.phone.status()
  assert.equal(status.version,'16')
  assert.equal(status.installed,false)
  await assert.rejects(f.phone.action({op:'start'}),{status:409})
  assert.equal(f.calls.length,0)
})

test('仅显式允许本机窗口时才能从关机状态启动窗口，不能借请求字段授权或重复启动',async()=>{
  const f=fixture({state:'missing'}),op={op:'startWindow'}
  for(const allow of [undefined,false,1,'true',{}])
    await assert.rejects(f.phone.action(op,()=>{},allow),{status:403})
  await assert.rejects(f.phone.action({...op,allowWindow:true}),{status:400})
  await assert.rejects(f.phone.action({...op,args:['window']},()=>{},true),{status:400})
  assert.equal(f.calls.length,0)

  const open=()=>f.phone.action(op,()=>{},true)
  await Promise.all([open(),assert.rejects(open(),{status:409})])
  assert.equal((await f.phone.status()).running,true)
  await f.phone.action({op:'start'})
  for(const state of ['device','offline']){
    f.state=state
    await assert.rejects(open(),{status:409,message:/手动关机/})
  }
  assert.deepEqual(f.calls.filter(c=>c.file==='/bin/bash').map(c=>c.args),[[root+'/android/phone.sh','window']])
})

test('独立安卓只允许本机显示已运行的 16 窗口，不重启、不代替用户停机',async()=>{
  const f=fixture({use16:true,name:'JarvisPhone16\r\nOK\r\n'})
  const open=()=>f.phone.action({op:'startWindow'},()=>{},true)
  assert.equal((await f.phone.status()).localApp,true)
  await assert.rejects(f.phone.action({op:'startWindow'}),{status:403})
  await assert.rejects(f.phone.action({op:'ensure'}),{status:400})
  await assert.rejects(f.phone.action({op:'reveal'}),{status:400})
  assert.match((await open()).message,/显示.*窗口/)
  f.state='offline'
  await assert.rejects(open(),{status:409})
  f.state='device'
  for(const path of ['Applications/贾维斯安卓.app/Contents/MacOS/JarvisPhone','Library/LaunchAgents/com.jarvis.personal.phone.plist']){
    f.missing=home+'/'+path
    assert.equal((await f.phone.status()).localApp,false)
    await assert.rejects(open(),{status:409,message:/手动关机/})
  }
  assert.deepEqual(f.calls.filter(c=>c.file==='/bin/bash').map(c=>c.args),[[root+'/android/phone.sh','window']])
})

test('启动窗口前再次检查授权，遇到其他设备或授权撤销不会启动',async()=>{
  const f=fixture({name:'OtherPhone\nOK'}),op={op:'startWindow'}
  await assert.rejects(f.phone.action(op,()=>{},true),{status:409})
  f.state='missing'
  let allowed=true
  f.wait=cmd=>{if(cmd==='get-state')allowed=false}
  await assert.rejects(f.phone.action(op,()=>{if(!allowed)throw Error('revoked')},true),/revoked/)
  assert.ok(!f.calls.some(c=>c.file==='/bin/bash'))
})

test('查询只返回支持的应用，启动时重查完整包名，所有命令绑定固定设备',async()=>{
  const f=fixture()
  const status=await f.phone.status()
  assert.deepEqual(status.apps.map(a=>a.id),Object.keys(pkg))
  assert.deepEqual(status.apps.map(a=>a.name),['淘宝','小红书','米家','亲邻开门','淘宝闪购'])
  for(const [i,app] of status.apps.entries()){
    assert.equal(app.installed,true)
    await f.phone.action({op:'launch',app:app.id})
    const start=f.calls.findLast(c=>c.command.startsWith('shell am start '))
    assert.deepEqual(start.args,[...serial,'shell','am','start','-W','--user','0','-a',
      'android.intent.action.MAIN','-c','android.intent.category.LAUNCHER','-n',packages[i]+'/.MainActivity'])
  }
  f.packages=['com.taobao.taobao.fake','com.sankuai.meituan.takeoutnew','com.jingdong.app.mall','other.private.app']
  const empty=await f.phone.status()
  assert.doesNotMatch(JSON.stringify(empty),/other.private.app|美团|京东/)
  assert.ok(empty.apps.every(app=>!app.installed))
  await assert.rejects(f.phone.action({op:'launch',app:'taobao'}),/安装淘宝/)
  for(const app of ['meituan','jd'])await assert.rejects(f.phone.action({op:'launch',app}),{status:400})
  for(const {file,args,options} of f.calls){
    assert.equal(file,home+'/Library/Android/sdk/platform-tools/adb')
    assert.deepEqual(args.slice(0,2),serial)
    assert.equal(options.shell,false)
    assert.ok(options.maxBuffer>0&&options.timeout<=17_000)
    assert.equal(options.env.ADB_SERVER_SOCKET,undefined)
  }
})

test('限制动作与字段，拒绝注入、无效坐标和手工伪造的自动任务',async()=>{
  const f=fixture()
  for(const operation of [null,[],{},'tap',{op:'shell'},{op:'__proto__'},{op:'constructor'},{op:'tap',x:0,y:-1},
    {op:'tap',x:0,y:Infinity},{op:'swipe',x:1,y:0,toX:0,toY:'1'},{op:'tap',x:2,y:1},{op:'tap',x:null,y:0},
    {op:'longpress',x:1.5,y:0},{op:'longpress',x:0,y:1,duration:99999},{op:'longpress',x:0},
    {op:'launch',app:'com.taobao.taobao'},{op:'launch',app:'mihome',serial:'other'},{op:'start',args:[]},
    {op:'key',key:'toString'},{op:'key',key:['home']},{op:'key',key:'power'},{op:'inspect'},
    {op:'search',app:'taobao',text:'牙刷'},{op:'lamp',app:'mihome',text:'客厅灯',desired:'on'},
    ...['',null,{},'   ','!','x'.repeat(101),'hello\n','abc; id','x%s','$(id)','a&b','a/b'].map(text=>({op:'text',text}))])
    await assert.rejects(f.phone.action(operation),{status:400})
  assert.equal(f.calls.length,0)
})

test('触控按当前画面尺寸映射坐标，按键和中英文输入走限定接口',async()=>{
  const f=fixture()
  for(const [action,cmd] of [[{op:'tap',x:0.5,y:0.5},'tap 360 640'],[{op:'swipe',x:1,y:1,toX:0,toY:0},'swipe 719 1279 0 0 320'],
    [{op:'longpress',x:0.5,y:0.5},'swipe 360 640 360 640 700'],
    [{op:'key',key:'home'},'keyevent 3'],[{op:'key',key:'recent'},'keyevent 187'],[{op:'key',key:'back'},'keyevent 4'],
    [{op:'text',text:'abc'},'text abc'],[{op:'text',text:'a b-1.2'},'text a%sb-1.2']]){
    await f.phone.action(action)
    assert.equal(f.calls.at(-1).command,'shell input '+cmd)
  }
  const text='苹果 1'
  await f.phone.action({op:'text',text})
  assert.equal(f.calls.at(-1).command,'shell am instrument -w -e content '+Buffer.from(text).toString('base64url')+' local.jarvis.phone/.Type')
})

test('开门收尾只从亲邻返回桌面，固定 HOME 只发一次，核对前台不读取画面',async()=>{
  const key={op:'key',key:'home'}
  for(const front of [pkg.qinlin,pkg.mihome,'local.jarvis.phone']){
    const f=fixture({use16:true,name:'JarvisPhone16\nOK',display:display(front)})
    let reads=0
    f.wait=cmd=>{
      if(cmd==='shell dumpsys window displays'&&++reads===3)f.display=display('local.jarvis.phone')
    }
    await assert.rejects(f.phone.action({...key,afterDoor:true}),{status:400})
    assert.equal(f.calls.length,0)
    const result=await f.phone.action(key,()=>{},false,{afterDoor:true})
    assert.equal(result.home,front!==pkg.mihome)
    assert.deepEqual(f.calls.filter(c=>c.command.startsWith('shell input ')).map(c=>c.command),
      front===pkg.qinlin?['shell input keyevent 3']:[])
    assert.ok(!f.calls.some(c=>/screencap|uiautomator|instrument/.test(c.command)))
  }
})

test('开门收尾重新核对手机身份，撤权时不发送 HOME',async()=>{
  const f=fixture({display:display(pkg.qinlin),name:'OtherPhone\nOK'})
  let live=true
  const send=()=>f.phone.action({op:'key',key:'home'},()=>{if(!live)throw Error('撤权')},false,{afterDoor:true})
  await assert.rejects(send(),{status:409})
  f.name='JarvisPhone\nOK'
  f.wait=cmd=>{if(cmd==='shell dumpsys window displays')live=false}
  await assert.rejects(send(),/撤权/)
  assert.ok(!f.calls.some(c=>c.command.startsWith('shell input ')))
})

test('返回二进制 PNG，拒绝截断、尺寸异常和非图片输出',async()=>{
  const f=fixture()
  assert.deepEqual(await f.phone.screen(),png)
  assert.equal(f.calls.at(-1).options.encoding,'buffer')
  const invalid=Buffer.from(png)
  invalid.writeUInt32BE(12345,16)
  for(const image of [png.subarray(0,55),png.subarray(0,-1),Buffer.from('error'),invalid,'','not an image']){
    f.image=image
    await assert.rejects(f.phone.screen(),error=>error.status===502&&!error.message.includes('保护'))
  }
})

test('空画面提示可能受保护，不重试或探测页面，手动返回桌面后可再连接',async()=>{
  const f=fixture({image:Buffer.alloc(0)})
  await assert.rejects(f.phone.screen(),{status:422,message:/可能.*保护.*安卓桌面.*Mac.*虚拟机窗口.*登录/})
  assert.deepEqual(f.calls.map(c=>c.command),['get-state','emu avd name','shell getprop sys.boot_completed','exec-out screencap -p'])
  await f.phone.action({op:'key',key:'home'})
  assert.equal(f.calls.at(-1).command,'shell input keyevent 3')
  f.image=png
  f.wait=cmd=>cmd==='exec-out screencap -p'?new Promise(resolve=>setImmediate(resolve)):null
  assert.deepEqual(await f.phone.screen(),png)
  assert.equal(f.calls.filter(c=>c.command==='exec-out screencap -p').length,2)
})

test('受保护时仅等窗口恢复，无法识别或仍受保护时不再取帧、不产生输入',async()=>{
  const f=fixture()
  const id='Window{9cec7 u0 com.taobao.taobao/.Example}'
  const report='  mCurrentFocus='+id+'\n  Window #1 '+id+':\n    mAttrs={(0,0) ty=BASE_APPLICATION\n      fl='
  for(const status of ['',report+'SECURE HARDWARE_ACCELERATED\n',report+'0x00002000\n',report.replace('Window #1','Window #1 other')+'SPLIT_TOUCH\n']){
    f.windowDump=status
    assert.equal(await f.phone.screen(()=>{},true),null)
  }
  assert.ok(!f.calls.some(c=>c.command.includes('screencap')||c.command.includes('input')))
  f.windowDump=report+'SPLIT_TOUCH HARDWARE_ACCELERATED\n'
  assert.deepEqual(await f.phone.screen(()=>{},true),png)
  assert.equal(f.calls.filter(c=>c.command.includes('screencap')).length,1)
})

test('取画面期间撤权时，延迟返回的空帧和正常画面都被拦截',async()=>{
  for(const image of [Buffer.alloc(0),png]){
    const started=Promise.withResolvers(),release=Promise.withResolvers()
    const f=fixture({image,wait:cmd=>{
      if(cmd==='exec-out screencap -p'){started.resolve();return release.promise}
    }})
    let allowed=true
    const frame=f.phone.screen(()=>{if(!allowed)throw Error('revoked')})
    await started.promise
    allowed=false
    release.resolve()
    await assert.rejects(frame,/revoked/)
    assert.equal(f.calls.filter(c=>c.command==='exec-out screencap -p').length,1)
  }
})

test('超时或失败不重试，不返回命令行、路径、输入文字或原始错误',async()=>{
  const f=fixture()
  for(const [killed,status] of [[true,504],[false,502]]){
    f.wait=cmd=>{if(cmd.startsWith('shell input'))throw Object.assign(Error('secret'),{killed,stderr:'secret'})}
    await assert.rejects(f.phone.action({op:'text',text:'secret'}),error=>error.status===status&&!error.message.includes('secret'))
  }
  assert.equal(f.calls.filter(c=>c.command.startsWith('shell input')).length,2)
  f.wait=null;f.output='Error: unable to resolve secret intent'
  await assert.rejects(f.phone.action({op:'launch',app:'xhs'}),error=>error.status===502&&!error.message.includes('secret'))
})

test('手机操作串行执行，队列有上限，执行前重新核对授权，出错后允许恢复',async()=>{
  const gate=Promise.withResolvers(),f=fixture({wait:cmd=>cmd==='get-state'?gate.promise:null})
  let authorized=true
  const check=()=>{if(!authorized)throw Error('revoked')}
  const tap=f.phone.action({op:'tap',x:0.1,y:0.1},check)
  const skipped=f.phone.screen(check)
  const rest=Array.from({length:4},()=>f.phone.action({op:'key',key:'back'}))
  await assert.rejects(f.phone.status(),{status:429})
  assert.equal(f.calls.length,1)
  authorized=false;gate.resolve()
  await assert.rejects(tap,/revoked/)
  await assert.rejects(skipped,/revoked/)
  await Promise.all(rest)
  assert.equal(f.calls.filter(c=>c.command==='shell input keyevent 4').length,4)
  assert.ok(!f.calls.some(c=>/input tap|screencap/.test(c.command)))
})

test('本地控件读取限定前台包、可见元素和输出范围，不回传输入内容和敏感数据',async()=>{
  const f=fixture({xml:node('text="客厅&amp;卧室" clickable="true"')+node('text="private input" class="android.widget.EditText"')+
    node('content-desc="灯"')+node('text="private app"','other.app')+node('text="138 1234 1111"')+
    node('text="private" resource-id="pkg:id/contact_address"')+node('text="private" visible-to-user="false"')+
    node('text="private@example.test"')+node('text="private" content-desc="配送至"')})
  const result=await f.phone.inspect()
  assert.equal(result.app,'mihome')
  assert.deepEqual(result.nodes.map(n=>n.text),['客厅&卧室','','灯'])
  assert.equal(result.nodes[1].editable,true)
  assert.equal(result.nodes[0].clickable,true)
  assert.deepEqual(result.nodes[0].bounds,[0,0,0.5,0.25])
  assert.doesNotMatch(JSON.stringify(result),/private/)
  f.xml=node('text="灯"').repeat(65)
  assert.equal((await f.phone.inspect()).nodes.length,60)
  f.xml+=node('text="secret"',pkg.mihome,true)
  await assert.rejects(f.phone.inspect(),{status:403})
  f.xml=node('text="提交订单"')
  await assert.rejects(f.phone.inspect(),{status:403})
})

test('前台应用不在名单时不读屏幕，检查过程中切换应用也不给出结果',async()=>{
  const f=fixture({display:display('other.app')})
  await assert.rejects(f.phone.inspect(),{status:403})
  f.display='mCurrentFocus=Window{b45ce u0 com.xiaomi.smarthome/.App}'
  await assert.rejects(f.phone.inspect(),{status:409})
  await assert.rejects(f.phone.action({op:'tap',x:0,y:0}),{status:409})
  assert.ok(!f.calls.some(c=>/uiautomator|screencap|input tap/.test(c.command)))
  f.display=display(pkg.mihome)
  f.wait=cmd=>{if(cmd.includes('uiautomator'))f.display=display(pkg.eleme)}
  await assert.rejects(f.phone.inspect(),{status:409})
})

test('小红书和亲邻开门仅接受显式启动，拒绝控件读取、加购、搜索和门禁操作',async()=>{
  for(const app of ['xhs','qinlin']){
    const f=fixture({display:display(pkg[app])})
    for(const op of [{op:'search',text:'示例'},{op:'cart',text:'加入购物车'},{op:'lamp',text:'客厅灯',desired:'on'},{op:'open',text:'开门'}])
      await assert.rejects(f.phone.interact({app,...op}),{status:400})
    await assert.rejects(f.phone.action({op:'launch',app,action:'openDoor'}),{status:400})
    assert.equal(f.calls.length,0)
    await f.phone.action({op:'launch',app})
    await assert.rejects(f.phone.inspect(),{status:403})
    assert.equal(f.calls.filter(c=>c.command.startsWith('shell am start ')).length,1)
    assert.ok(!f.calls.some(c=>/uiautomator|instrument|shell input|screencap/.test(c.command)))
  }
})

test('自动化内部接口只支持白名单购物搜索与指定灯状态，屏蔽其他动作和未知回执',async()=>{
  const f=fixture(),search={op:'search',app:'taobao',text:'面包'},lamp={op:'lamp',app:'mihome',text:'客厅灯',desired:'on'}
  for(const b of [null,{}, {...search,op:'pay'}, {...search,app:'mihome'}, {...search,app:'other'}, {...search,text:'x; id'},
    {...lamp,desired:'toggle'},{...lamp,app:'jd'},{...lamp,text:'门锁'},{...lamp,desired:undefined}])
    await assert.rejects(f.phone.interact(b),{status:400})
  assert.equal(f.calls.length,0)
  for(const action of [search,{...search,app:'eleme'},lamp,{...lamp,desired:'off'}]){
    for(const reply of ['ok','unknown','unavailable','already','typed','opened']){
      f.result='INSTRUMENTATION_RESULT: JARVIS_INPUT='+reply+'\nINSTRUMENTATION_CODE: -1\n'
      assert.equal(await f.phone.interact(action),reply)
      assert.deepEqual(f.calls.at(-1).args,[...serial,'shell','am','instrument','-w','-e','content',
        Buffer.from(action.text).toString('base64url'),'-e','pkg',pkg[action.app],
        '-e','task',action.desired||'search','local.jarvis.phone/.Type'])
      assert.equal(f.calls.at(-1).options.timeout,17000)
    }
  }
  f.result='INSTRUMENTATION_RESULT: JARVIS_INPUT=ok-maybe secret'
  await assert.rejects(f.phone.interact(search),error=>error.status===502&&!error.message.includes('secret'))
  f.packages=[]
  await assert.rejects(f.phone.interact(search),{status:409})
})

test('解析启动项必须属于目标应用，禁止额外参数，启动后核对前台窗口',async()=>{
  const f=fixture()
  const open=()=>f.phone.action({op:'launch',app:'mihome'})
  for(const value of ['other/.Main','com.xiaomi.smarthome/.Main; foo','com.xiaomi.smarthome/.Main -p extra','No activity found']){
    f.component=value
    await assert.rejects(open(),{status:409})
  }
  assert.ok(!f.calls.some(c=>c.command.startsWith('shell am start ')))
  f.component='com.xiaomi.smarthome/.SmartHomeMainActivity'
  assert.match((await open()).message,/已打开米家/)
  f.display=display('android')
  assert.doesNotMatch((await open()).message,/已打开/)
})

test('已确认的单台家电与前台加购匹配输入组件的固定接口',async()=>{
  const f=fixture()
  for(const text of ['卧室空调','书房风扇','主卧空气净化器']){
    assert.equal(await f.phone.interact({op:'lamp',app:'mihome',desired:'off',text}),'ok')
    assert.match(f.calls.at(-1).command,/ -e task off /)
  }
  for(const app of ['taobao','eleme']){
    assert.equal(await f.phone.interact({op:'cart',app,text:'加入购物车'}),'ok')
    assert.ok(f.calls.at(-1).command.includes(' -e pkg '+pkg[app]+' -e task cart '))
  }
  for(const text of ['下单','支付','提交订单']){
    await assert.rejects(f.phone.interact({op:'cart',app:'taobao',text}),{status:400})
  }
  await assert.rejects(f.phone.interact({op:'lamp',app:'mihome',desired:'on',text:'所有灯'}),{status:400})
})
