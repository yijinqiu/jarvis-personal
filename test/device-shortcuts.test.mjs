import test from 'node:test'
import assert from 'node:assert/strict'
import {chatTarget, controls, deviceReply, padReply, shortcutURL} from '../public/console.js'

const phone={platform:'iPhone'}
const tablet={platform:'iPad'}

test('提取开头的目标设备，保留 Safari 搜索、地址和备忘录内的原文',()=>{
  for(const [input,target,text] of [
    ['让 Mac mini 暂停音乐','mac','暂停音乐'],
    ['在 iPad 上打开米家','pad','打开米家'],
    ['打开平板上的微信','pad','打开微信'],
    ['用 iPad 导航到上海虹桥站','pad','导航到上海虹桥站'],
    ['Mac mini 音量调到 30%','mac','音量调到 30%'],
    ['在 Mac mini 上用 Safari 搜索 iPad 价格','mac','用 Safari 搜索 iPad 价格'],
    ['请帮我在家里的电脑上用 Safari 打开 https://example.com/iPad?q=Mac','mac','用 Safari 打开 https://example.com/iPad?q=Mac'],
    ['贾维斯，请帮我控制我的 pad 执行快捷指令晚安模式','pad','执行快捷指令晚安模式'],
    ['让我的 iPad 帮我打开微信','pad','打开微信'],
    ['控制家里的苹果电脑播放音乐','mac','播放音乐'],
    ['Mac 上一首','mac','上一首'],
    ['用 MAC MINI 新建备忘录：去哪里买 iPad？\nApple Store','mac','新建备忘录：去哪里买 iPad？\nApple Store']
  ]){
    assert.deepEqual(chatTarget(input),{target,text},input)
    assert.deepEqual(chatTarget(input,target),{target,text},input)
  }
})

test('设备选择和显式目标相反时拒绝，提问或提及其他设备时保留原文',()=>{
  for(const [input,selection] of [
    ['在 Mac mini 上打开微信','pad'],['打开平板上的微信','mac'],
    ['在 iPhone 上打开米家','pad'],['请用手机导航到机场','mac'],
    ['让 iPad 打开 Mac 上的微信','auto'],['让 iPad 在手机上打开米家','pad']
  ])assert.ok(chatTarget(input,selection).error,input)
  for(const text of ['在 iPhone 上打开微信','打开手机上的米家','我的 iPad 和 Mac 怎么同步？',
    '在 iPad 上怎么打开米家','电脑音量怎么调低','电脑上的微信可以用吗','Mac mini 什么价位',
    'iPad 打开微信需要哪些权限','如何让 Mac mini 暂停音乐','不要在 iPad 打开米家',
    '用 Safari 搜索 iPad 最新价格','新建备忘录：打开平板上的微信'])
    assert.deepEqual(chatTarget(text),{target:'auto',text})
  assert.deepEqual(chatTarget('回家','pad'),{target:'pad',text:'回家'})
  assert.deepEqual(chatTarget('打开微信','mac'),{target:'mac',text:'打开微信'})
})

test('本机仅指发送端，iPhone 操作留在手机，未接入的设备不回落到 Mac mini',()=>{
  for(const [input,command] of [
    ['在本机上暂停音乐','暂停音乐'],['本机上音量调到 30%','音量调到 30%'],
    ['用 iPhone 导航到医院','导航到医院'],['让 iPhone 打开微信','打开微信'],
    ['打开本机上的微信','打开微信'],['在手机上回家','回家']
  ])assert.deepEqual(chatTarget(input,'auto','phone'),{target:'phone',text:command},input)
  for(const here of ['mac','pad'])
    assert.deepEqual(chatTarget('打开本机上的微信','auto',here),{target:here,text:'打开微信'})
  for(const [text,selection,here] of [
    ['在 MacBook Pro 上打开微信','auto','phone'],['在 MacBook 上暂停音乐','mac','mac'],
    ['MacBook Air 音量调到 30%','auto','other'],['本机上暂停音乐','auto','other'],
    ['在 iPhone 上打开微信','auto','pad'],['用手机导航到机场','auto','mac'],
    ['在本机上打开微信','pad','phone'],['在 Mac mini 上把微信打开','pad','phone'],
    ['在 iPad 上回家','mac','phone'],['在手机上回家','pad','phone']
  ])assert.ok(chatTarget(text,selection,here).error,text)
  for(const text of ['我的 MacBook 多少钱？','在本机上怎么打开微信','iPhone 适合运行哪些应用？','在 iPad 上能不能打开地图'])
    assert.deepEqual(chatTarget(text,'auto','phone'),{target:'auto',text})
  assert.deepEqual(chatTarget('用 iPad 回家','auto','phone'),{target:'pad',text:'回家'})
  assert.deepEqual(chatTarget('在 Mac mini 上把微信打开','auto','phone'),{target:'mac',text:'把微信打开'})
  assert.equal(deviceReply('打开微信',{...phone,phone:true}).mobile,'微信')
  assert.equal(deviceReply('导航到医院',{...phone,phone:true}).map.label,'在地图中规划路线')
  assert.deepEqual(Object.keys(deviceReply('暂停音乐',{...phone,phone:true})),['text'])
})

test('本机表达不可转发给另一台 iPad，搜索词和备忘录正文里的设备名除外',()=>{
  for(const text of ['本机打开微信','在本机上打开米家','打开本机上的微信','用本机导航到学校','让 iPad 打开本机上的微信','在 MacBook 上打开微信'])
    assert.deepEqual(Object.keys(padReply(text,[{label:text,name:'已有绑定'}],true)),['text'],text)
  assert.equal(padReply('在本机上打开微信').mobile,'微信')
  for(const text of ['用 Safari 搜索 MacBook Air 和 iPhone 怎么同步','新建备忘录：在本机上打开微信'])
    assert.deepEqual(chatTarget('在 Mac 上'+text,'auto','phone'),{target:'mac',text})
})

test('iPad 本机和远端都支持微信、米家和固定地图操作，拒绝跨设备命令',()=>{
  for(const remote of [false,true]){
    assert.equal(padReply('打开微信',[],remote).mobile,'微信')
    assert.equal(padReply('在 iPad 上打开米家',[],remote).mobile,'米家')
    const map=padReply('用 iPad 导航到 Shanghai Station',[],remote).map
    assert.equal(map.url,'https://maps.apple.com/?daddr=Shanghai%20Station')
    for(const text of ['打开手机上的微信','让 iPhone 打开米家','请在 Mac 上打开微信','用我的电脑导航到车站'])
      assert.deepEqual(Object.keys(padReply(text,[{label:text,name:'已有绑定'}],remote)),['text'])
  }
})

test('远端 iPad 仅接受已绑定的完整口令，不推断灯具、场景、原名或歧义操作',()=>{
  const links=[{label:'回家',name:'灯光模式'},{label:'关闭客厅灯',name:'关灯场景'}]
  for(const text of ['回家','在 iPad 上运行快捷指令回家','让 iPad 回家'])
    assert.equal(padReply(text,links,true).shortcut.name,'灯光模式')
  assert.equal(padReply('关闭客厅灯',links,true).shortcut.name,'关灯场景')
  for(const text of ['运行米家场景离家','运行米家场景灯光模式','执行快捷指令灯光模式','灯光模式',
    '关闭卧室灯','关掉客厅灯','新建提醒','打开日历','运行快捷指令回\n家','导航到https://example.org'])
    assert.deepEqual(Object.keys(padReply(text,links,true)),['text'],text)
  const ambiguous=[...links,{label:'回 家',name:'开门'}]
  assert.deepEqual(Object.keys(padReply('回家',ambiguous,true)),['text'])
  assert.equal(padReply('回家',ambiguous).choices.length,2)
  assert.equal(padReply('帮我关掉客厅灯',links).shortcut.name,'关灯场景')
  assert.equal(padReply('运行米家场景离家').shortcut.name,'离家')
  assert.equal(padReply('打开日历').bind,'打开日历')
})

test('iOS 固定 App 和模板只提供手动入口，与 Mac 指令分开',()=>{
  assert.equal(deviceReply('打开米家',phone).mobile,'米家')
  assert.equal(deviceReply('请在 iPad 上打开微信。',tablet).mobile,'微信')
  for(const text of ['新建提醒','打开日历','打开地图','在手机上打开日历','在 iPad 上打开地图']){
    const reply=deviceReply(text,text.includes('手机')?phone:tablet)
    assert.ok(reply.bind)
    assert.equal(reply.shortcut,undefined)
    assert.equal(reply.mobile,undefined)
  }
  for(const text of ['在 Mac 上打开日历','打开微信','新建备忘录：记录一下','请不要打开地图','怎样打开地图？','暂停音乐'])
    assert.equal(deviceReply(text,phone),null)
  for(const platform of ['Mac','Windows'])
    assert.equal(deviceReply('打开地图',{platform,shortcuts:[{label:'打开地图',name:'地图'}]}),null)
})

test('识别自选口令、同名场景和已保存的灯光口令，不向未绑定的指令传入内容',()=>{
  const settings={...phone,shortcuts:[{label:'晚安模式',name:'睡觉'},{label:'关闭客厅灯',name:'客厅熄灯'},
    {label:'新建提醒',name:'记录一件事'},{label:'打开米家',name:'自定义米家'}]}
  for(const text of ['晚安模式','在手机上执行快捷指令晚安模式','运行米家场景晚安模式','帮我晚安模式。'])
    assert.equal(deviceReply(text,settings).shortcut.name,'睡觉')
  assert.equal(deviceReply('在 iPhone 上新建提醒事项',settings).shortcut.name,'记录一件事')
  assert.equal(deviceReply('帮我关掉客厅灯。',settings).shortcut.name,'客厅熄灯')
  assert.equal(deviceReply('打开米家',settings).shortcut.name,'自定义米家')
  assert.equal(deviceReply('运行米家场景离家',phone).shortcut.name,'离家')
  assert.equal(deviceReply('帮我关掉客厅灯。',phone).shortcut.name,'关闭客厅灯')
  assert.equal(deviceReply('帮我关掉客厅灯。',{...phone,lightsConfigured:true}),null)
  assert.equal(deviceReply('运行快捷指令未知名称',settings).shortcut,undefined)
  assert.equal(deviceReply('不要晚安模式',settings),null)
})

test('快捷指令 URL 严格限定为单个编码名称，不接受 URL 或控制字符',()=>{
  for(const name of ['提醒 🗓','提醒 A&B?x=1#回调','会议+备注%20&input=abc','午餐 / 外卖']){
    const url=new URL(shortcutURL(name))
    assert.equal(url.protocol,'shortcuts:')
    assert.equal(url.host,'run-shortcut')
    assert.equal(url.pathname,'')
    assert.equal(url.hash,'')
    assert.deepEqual([...url.searchParams],[['name',name]])
  }
  for(const name of [null,'','\n','a\nb','a\u202eb','\ud800','a'.repeat(65),'https://example.org','javascript:alert(1)','shortcuts://run-shortcut?name=abc']){
    assert.equal(shortcutURL(name),null)
    assert.equal(deviceReply('我的口令',{...phone,shortcuts:[{label:'我的口令',name}]}).shortcut,undefined)
  }
})

test('地图严格限定 Apple 地图的单个搜索词或目的地，保留地名空格，无当前位置',()=>{
  for(const [text,argument,value,device] of [
    ['在手机上导航到上海虹桥站','daddr','上海虹桥站',phone],
    ['请在 iPad 上用地图搜索附近的咖啡馆。','q','附近的咖啡馆',tablet],
    ['用地图搜索附近的咖啡馆','q','附近的咖啡馆',phone],
    ['导航到 1 Apple Park Way, Cupertino','daddr','1 Apple Park Way, Cupertino',tablet],
    ['地图搜索A&B?x=1#foo&saddr=evil%20','q','A&B?x=1#foo&saddr=evil%20',phone]
  ]){
    const reply=deviceReply(text,device)
    const url=new URL(reply.map.url)
    assert.equal(url.origin,'https://maps.apple.com')
    assert.equal(url.pathname,'/')
    assert.equal(url.hash,'')
    assert.deepEqual([...url.searchParams],[[argument,value]])
    assert.equal(reply.shortcut,undefined)
  }
  for(const text of ['地图搜索','导航到https://example.org','用地图搜索javascript:alert(0)','导航到A\nB','导航到'+'地'.repeat(161)])
    assert.equal(deviceReply(text,phone).map,undefined)
  assert.equal(deviceReply('不要导航到上海虹桥站',phone),null)
})

test('明确指定了其他设备时，固定 App、地图和已有口令都不应触发',()=>{
  for(const [text,device] of [
    ['在手机上导航到上海虹桥站',tablet],['在 iPad 上打开微信',phone],
    ['请在 iPhone 上执行快捷指令回家',tablet],['打开平板上的米家',phone],
    ['在 iPad 上用地图搜索附近的咖啡馆',{platform:'Windows'}]
  ]){
    const reply=deviceReply(text,{...device,shortcuts:[{label:'回家',name:'开灯'}]})
    assert.deepEqual(Object.keys(reply),['text'])
    assert.match(reply.text,/请在对应设备上发送/)
  }
})

test('本地操作不发起 API，服务器回复不可插入设备动作或站点链接，项目状态跳转全局执行中',async t=>{
  // Minimal DOM for the chat submit handler. No browser, network or URL opener.
  const nodes=new Map(),calls=[],pages=[]
  const el=(tag,textContent='')=>({tag,textContent,children:[],style:{},classList:{add(){}},
    append(...items){this.children.push(...items)},remove(){}})
  const $=id=>{
    if(!nodes.has(id))nodes.set(id,el(id))
    return nodes.get(id)
  }
  globalThis.document={querySelectorAll:()=>[]}
  globalThis.requestAnimationFrame=()=>{}
  t.after(()=>{delete globalThis.document;delete globalThis.requestAnimationFrame})
  const shortcut={label:'回家',name:'开灯'}
  controls({$,el,platform:'iPad',button:(text,cls,onclick)=>({tag:'button',text,onclick}),
    account:()=>({portal:{version:5}}),prefs:()=>({shortcuts:[shortcut],sites:[]}),
    projectList:()=>[{name:'测试',active:1},{name:'其他项目',active:2}],show:page=>pages.push(page),
    api:async(route,body)=>{calls.push([route,body]);return {text:'回复',mobile:'米家',shortcut,site:{url:'https://example.org'}}}})
  async function ask(value){
    $('question').value=value
    $('quickForm').onsubmit({preventDefault(){}})
    await Promise.resolve()
    return $('quickMessages').children.at(-1).children
  }
  const local=await ask('回家')
  assert.equal(local.at(-1).href,shortcutURL('开灯'))
  const link=(await ask('导航到上海虹桥站')).at(-1)
  assert.equal(link.href,'#')
  let prevented=false
  link.onclick({isTrusted:false,preventDefault(){prevented=true}})
  assert.ok(prevented)
  assert.equal(link.href,'#')
  link.onclick({isTrusted:true})
  assert.equal(link.href,'https://maps.apple.com/?daddr='+encodeURIComponent('上海虹桥站'))
  const activity=await ask('项目状态')
  assert.match(activity[1].textContent,/共 3 项执行中/)
  assert.equal(activity.at(-1).text,'查看全局执行中')
  assert.equal(pages.length,0)
  activity.at(-1).onclick()
  assert.deepEqual(pages,['activity'])
  assert.equal(calls.length,0)
  const chat=await ask('你好')
  assert.equal(chat.some(item=>item.tag==='a'),false)
  assert.deepEqual(calls,[['answer',{text:'你好',mode:'chat',history:[]}]])
})
