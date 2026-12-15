import test from 'node:test'
import assert from 'node:assert/strict'
import {controls, deviceReply, shortcutURL} from '../public/console.js'

const phone={platform:'iPhone'}
const tablet={platform:'iPad'}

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
