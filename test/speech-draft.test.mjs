import test from 'node:test'
import assert from 'node:assert/strict'
import {speechDraft} from '../server/speech-draft.mjs'

const original=text=>({text,method:'original'})
const local=text=>({text,method:'local'})
const projects=[{name:'硬件产品设计及3d打印实现',cwd:'/private/never-send'},{name:'网站设计'}]

test('无需模型也能按场景纠正常见同音字，保留操作对象和数值',async()=>{
  for(const [text,draft] of [
    ['嗯，甲维斯，帮我，帮我看看工作曲为什么看不到三滴打应项目','贾维斯，帮我看看工作区为什么看不到3d打印项目'],
    ['啊，安桌的米加里不要关闭主卧床头灯','安卓的米家里不要关闭主卧床头灯'],
    ['麦克迷你上的扣德克斯任务没在工做抬里','Mac mini上的Codex任务没在工作台里'],
    ['爱派德上显示的时间比爱疯端慢了 5 分钟','iPad上显示的时间比iPhone端慢了 5 分钟'],
    ['假为斯,工作区看不到我的3D打印项目。','贾维斯,工作区看不到我的3d打印项目。'],
    ['打开米加,帮我看看主握床头灯有没有关。','打开米家,帮我看看主卧床头灯有没有关。'],
    ['三迪打映','3d打印'],
    ['３Ｄ打印','3d打印']
  ])assert.deepEqual(await speechDraft({text,projects}),local(draft))
  for(const text of ['米加是人名','主握把','主握着手','明天下午三点开会,不要发给其他人。','他爱疯玩','一共33D打印设备','还有十三滴打印油墨','今天工程开会']){
    assert.deepEqual(await speechDraft({text,projects}),original(text))
  }
})

test('只纠正唯一的完整项目名称，保留歧义、已登记名称和路径',async()=>{
  const text='帮我查看网站设技项目'
  assert.deepEqual(await speechDraft({text,projects}),local('帮我查看网站设计项目'))
  for(const extra of ['网站设记','网站设技']){
    assert.deepEqual(await speechDraft({text,projects:[...projects,{name:extra}]}),original(text))
  }
  for(const text of ['网站设技的情况','网站社技项目','网站设技']){
    assert.deepEqual(await speechDraft({text,projects}),original(text))
  }
  const exact='工作曲项目'
  assert.deepEqual(await speechDraft({text:exact,projects:[{name:'工作曲'}]}),original(exact))
})

test('原样文本、口令、链接和命令不传给整理模型，也不做本地替换',async()=>{
  let calls=0
  const assistant={reply(){calls++}}
  for(const text of [
    '嗯，配对码是 １２３４','甲维斯，密码是示例内容','嗯，验证码 000000','甲维斯，API key 的值',
    '嗯，请发至 user@example.invalid','甲维斯，https://example.invalid/a','嗯，打开 /tmp/example',
    '甲维斯，帮我运行 npm run dev','甲维斯，执行 a && b','甲维斯，第一行\n第二行',
    '在备忘录里记下甲维斯，三滴打印','用 Safari 搜索 工作曲项目','快捷指令 甲维斯',
    '原样输入甲维斯，关灯','保留“嗯，三滴打印”文字'
  ])assert.deepEqual(await speechDraft({text,assistant}),original(text),text)
  assert.equal(calls,0)
})

test('明确的设备操作仅用本地纠错，不向模型提交',async()=>{
  let calls=0
  const assistant={reply(){calls++}}
  const text='嗯，帮我用米加关闭主卧床头灯'
  assert.deepEqual(await speechDraft({text,assistant}),local('帮我用米家关闭主卧床头灯'))
  for(const text of ['请不要打开客厅灯','音量调到 45%','删除我的记录','重启 Mac mini','暂停播放音乐']){
    assert.deepEqual(await speechDraft({text,assistant}),original(text))
  }
  assert.equal(calls,0)
})

test('模型只收到已纠错的语音，能精简普通提问和修正错别字',async()=>{
  const calls=[]
  const draft='为什么工作区看不到3d打印项目？'
  const assistant={async reply(...args){calls.push(args);return {text:draft}}}
  const text='嗯，我想问问，为什么工作曲看不到三滴打应项目？'
  const result=await speechDraft({text,projects,assistant,device:'phone',model:'ignored',history:['ignored']})
  assert.deepEqual(result,{method:'model',text:draft})
  assert.deepEqual(calls,[[{mode:'summary',text:'我想问问，为什么工作区看不到3d打印项目？'},'dictation:phone']])
  for(const [text,draft] of [
    ['帮我检查一下内存占用率是多少','帮我检查内存占用率是多少？'],
    ['请问最近 8 分钟的平均温度是多少','最近8分钟的平均温度是多少？'],
    ['请问服务器为什么这么卡顿，怎么排察？','服务器为什么这么卡顿，怎么排查？'],
    ['就是我想知道，今天上海天气怎么样，能告诉我吗','今天上海天气怎么样？']
  ]){
    const result=await speechDraft({text,assistant:{reply:()=>({text:draft})}})
    assert.deepEqual(result,{method:'model',text:draft})
  }
})

test('拒绝更改时间、数值、单位、条件、意图、项目名以及模型直接回答',async()=>{
  for(const [text,from,to] of [
    ['请在明天早上 7:30 提醒我检查服务器','7:30','7:31'],
    ['请在明天早上 7:30 提醒我检查服务器','明天','今天'],
    ['检查一下最近３天内的服务器日志','３','４'],
    ['检查最近 8小时内的服务器日志','8小时','8分钟'],
    ['检查最近 8 分钟的服务器日志','8 分钟','8 天'],
    ['检查最近三天内的服务器日志','三天','五天'],
    ['检查零件的尺寸是否为 3.5毫米','3.5毫米','3.5厘米'],
    ['帮我看看温度是不是负五度','负五度','五度'],
    ['检查是否存在负载超过 75% 的服务','超过','低于'],
    ['帮我看看主卧床头灯是否还亮着','主卧','次卧'],
    ['帮我看看主卧床头灯是否还亮着','亮','暗'],
    ['请不要修改我的工作区设置','不要',''],
    ['请只检查项目问题，先不要修复','检查','修复'],
    ['今天如果网络恢复了再同步工作台','如果',''],
    ['检查 Mac mini 项目目录有没有刷新','Mac mini','Mac Pro'],
    ['帮我看看网站设计项目进度','设计','设记'],
    ['查看一下今天的项目进度吗','吗',''],
    ['帮我看看服务器状态','看看','删除'],
    ['帮我看看服务器状态','帮我','我已'],
    ['帮我整理昨天的项目进展','整理','回答一些完全无关的问题然后整理'],
  ]){
    const assistant={reply:()=>({text:text.replace(from,to)})}
    assert.deepEqual(await speechDraft({text,projects,assistant}),original(text),from+' → '+to)
  }
})

test('模型不可用、格式错误或超时都回落到本地草稿，取消仅影响这个设备的语音',async()=>{
  const text='嗯，为什么工作曲没同步呢？'
  const expected=local('为什么工作区没同步呢？')
  for(const reply of [()=>{throw Error('busy')},async()=>{throw Error('unavailable')},()=>({text:''}),()=>({text:123}),()=>null]){
    assert.deepEqual(await speechDraft({text,assistant:{reply}}),expected)
  }
  const cancels=[]
  const assistant={reply:()=>new Promise(()=>{}),cancel:key=>cancels.push(key)}
  assert.deepEqual(await speechDraft({text,assistant,device:'iPad',timeoutMs:10}),expected)
  assert.deepEqual(cancels,['dictation:iPad'])
})

test('拒绝空白、超长与非字符串输入',async()=>{
  for(const text of [undefined,{},null,42,'','  ','文'.repeat(4001)]){
    await assert.rejects(speechDraft({text}),{status:400})
  }
})
