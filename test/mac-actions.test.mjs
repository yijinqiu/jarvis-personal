import test from 'node:test';
import assert from 'node:assert/strict';
import { MacActions, parseMacAction } from '../server/mac-actions.mjs';
import { isMacCommand, macApplications } from '../public/mac-intent.js';

const PHONE = 'phone-fixture', OTHER = 'other-fixture';
function fixture(options = {}) {
  const calls = [];
  let time = 1_000_000;
  const actions = new MacActions({ platform: 'darwin', now: () => time,
    executor: async (file, args, options) => { calls.push({ file, args, options }); return {stdout:'ok\n'}; },
    resolve: async () => [{address:'8.8.8.8',family:4}], ...options });
  return { actions, calls, advance(ms) { time += ms; } };
}

test('状态查询仅在确认后读取音量与白名单应用，回复只使用已验证的状态',async()=>{
  const snapshot=macApplications.map(a=>a.name==='微信'?'F':a.name==='音乐'?'H':'-').join('');
  const calls=[];
  let stdout;
  const f=fixture({executor:async(file,args,options)=>{calls.push({file,args,options});return {stdout};}});
  for(const [text,kind,result,message] of [
    ['Mac mini 现在音量是多少？','soundStatus','M18',/18%，已静音/],
    ['请问 Mac mini 现在静音了吗？','soundStatus','U100',/100%，未静音/],
    ['帮我检查一下当前音量','soundStatus','U0',/ 0%，未静音/],
    ['Mac mini 正在运行哪些应用','appsStatus',snapshot,/微信（前台）.*音乐（已隐藏）/],
    ['Mac mini 现在运行了哪些应用','appsStatus',snapshot,/常用应用/],
    ['查看正在运行的应用','appsStatus','-'.repeat(snapshot.length),/未发现/],
    ['Mac mini 前台是什么应用','frontStatus',snapshot,/前台应用是微信/],
    ['查询当前前台应用','frontStatus','-'.repeat(snapshot.length),/未发现/],
    ['微信在运行吗','appStatus','R',/微信正在后台运行/],
    ['音乐打开了吗？','appStatus','-',/音乐未运行/],
  ]){
    stdout=result+'\n';
    assert.equal(isMacCommand(text),true,text);
    assert.equal(parseMacAction(text).kind,kind,text);
    const before=calls.length,p=f.actions.propose(text,PHONE);
    assert.equal(calls.length,before);
    await assert.rejects(f.actions.execute(p.id,OTHER),{status:403});
    const outcome=await f.actions.execute(p.id,PHONE);
    assert.match(outcome.message,message);
    const {args}=calls.at(-1);
    assert.equal(calls.length,before+1);
    assert.doesNotMatch(args[3],/set volume|do shell script|System Events|window title|URL of|keystroke/);
    assert.deepEqual(args.slice(5),parseMacAction(text).values);
    await assert.rejects(f.actions.execute(p.id,PHONE),{status:409});
  }
});

test('隐藏显示与浏览器标签控制均为固定动作，不接受脚本、任意应用或组合语句',async()=>{
  const f=fixture();
  for(const [text,kind,values] of [
    ['隐藏微信','hide',['com.tencent.xinWeChat','hide']],
    ['显示 Chrome 浏览器','show',['com.google.Chrome','show']],
    ['请把音乐隐藏起来','hide',['com.apple.Music','hide']],
    ['让 Mac mini 取消隐藏微信','show',['com.tencent.xinWeChat','show']],
    ['Safari 上一个标签页','tab-safari',['-1']],
    ['Mac mini 上的 Safari 切换到下一个标签页','tab-safari',['1']],
    ['在 Chrome 中切换到下一个标签页','tab-chrome',['1']],
    ['谷歌浏览器上一个选项卡','tab-chrome',['-1']],
    ['刷新 Chrome 当前页面','reload',[]],
    ['Chrome 刷新当前标签页','reload',[]],
  ]){
    assert.equal(isMacCommand(text),true,text);
    assert.equal(parseMacAction(text).kind,kind,text);
    const proposed=f.actions.propose(text,PHONE);
    const result=await f.actions.execute(proposed.id,PHONE);
    const {file,args,options}=f.calls.at(-1);
    assert.equal(file,'/usr/bin/osascript');
    assert.equal(options.shell,false);
    assert.equal(args[4],'--');
    assert.deepEqual(args.slice(5),values);
    assert.doesNotMatch(args[3],/do JavaScript|URL of|System Events|do shell script|key code|keystroke|\/Applications/);
    if(kind==='reload')assert.match(result.message,/已请求.*刷新/);
  }
  for(const text of ['请勿隐藏微信','MacBook 静音了吗','显示终端','查看密码管理器运行状态',
    '别刷新 Chrome 页面','如何刷新 Chrome','刷新 Chrome 吗？','隐藏微信并显示音乐',
    'Chrome 下一个标签页; rm','Safari 下一个标签页并提交','刷新 Chrome https://example.com',
    'iPad 前台是什么应用','隐藏微信\n打开终端','让安卓手机隐藏微信','打开应用']){
    assert.equal(parseMacAction(text),null,text);
    assert.equal(isMacCommand(text),false,text);
  }
  assert.equal(parseMacAction('新建备忘录：Mac mini 静音了吗').kind,'note');
  assert.equal(parseMacAction('Safari 搜索 Chrome 下一个标签页').kind,'website');
});

test('状态异常、撤权、缺少窗口时不泄漏输出或声称成功',async()=>{
  for(const [text,stdout] of [['当前音量','M101'],['微信在运行吗','unknown'],['查看前台应用','F'],['当前音量','M75\nsecret']]){
    const f=fixture({executor:async()=>({stdout})});
    await assert.rejects(f.actions.execute(f.actions.propose(text,PHONE).id,PHONE),e=>e.status===502&&!e.message.includes(stdout));
  }
  let enabled=true;
  const f=fixture({executor:async()=>{enabled=false;return {stdout:'F'};}});
  const denied=Object.assign(Error('权限已撤销'),{status:403});
  await assert.rejects(f.actions.execute(f.actions.propose('微信在运行吗',PHONE).id,PHONE,()=>{if(!enabled)throw denied;}),e=>e===denied);
  for(const [text,error] of [['Safari 上一个标签页','JARVIS_ONE_TAB'],['刷新 Chrome','JARVIS_NO_WINDOW'],['隐藏微信','JARVIS_APP_MISSING']]){
    const failed=fixture({executor:async()=>{throw Error(error+' secret');}});
    await assert.rejects(failed.actions.execute(failed.actions.propose(text,PHONE).id,PHONE),e=>e.status===409&&!e.message.includes('secret'));
  }
});

test('首页自动匹配 Mac 操作，保留备忘录和搜索词中提到的其他设备', () => {
  const f = fixture();
  for (const text of ['打开备忘录','暂停音乐','贾维斯，请帮我打开访达。','静音','音量调低一点',
    '音量调到百分之五十','播放 QuickTime','Safari 打开 https://example.com/',
    '用 Safari 搜索 如何用安卓关闭主卧床头灯？','新建备忘录：打开米家\n关闭主卧床头灯']) {
    assert.equal(isMacCommand(text), true, text);
    assert.ok(f.actions.propose(text, PHONE), text);
  }
  for (const text of ['关闭主卧床头灯','打开米家','让安卓手机打开微信','在 iPad 上打开微信',
    '怎么打开备忘录？','请不要暂停音乐','播放音乐并关闭主卧床头灯','暂停音\u200b乐',null,{}]) {
    assert.equal(isMacCommand(text), false, String(text));
    assert.equal(f.actions.propose(text, PHONE), null, String(text));
  }
  assert.deepEqual(f.calls, []);
});

test('自动匹配只选择执行端，主机仍校验网址和操作参数', () => {
  const f = fixture();
  for (const text of ['用 Safari 打开 https://127.0.0.1','音量设为百分之一百三十','新建备忘录：'+'字'.repeat(1001)]) {
    assert.equal(isMacCommand(text), true);
    assert.throws(() => f.actions.propose(text, PHONE), {status:400});
  }
  assert.deepEqual(f.calls, []);
});

test('明确中文请求只产生可审阅确认项，提议过程不操作电脑', () => {
  const f = fixture();
  for (const text of ['打开微信', '帮我打开微信', '请帮我打开微信吧。', '贾维斯，帮我打开微信',
    '请在 Mac 上打开微信', '在家里的 Mac mini 上打开微信', '打开Mac上的微信', '把微信打开', '微信启动一下', '打开微信应用']) {
    const proposed = f.actions.propose(text, PHONE);
    assert.ok(proposed, text);
    assert.match(proposed.id, /^[A-Za-z0-9_-]{43}$/);
    assert.equal(proposed.label, '在 Mac 上打开微信');
    assert.deepEqual(Object.keys(proposed).sort(), ['id', 'label']);
  }
  assert.deepEqual(f.calls, []);
});

test('不把控制端本机或笔记本当成 Mac mini', () => {
  const f = fixture();
  for (const text of ['在本机上打开微信','打开 MacBook 上的微信','在 MacBook Pro 上暂停音乐','本机上音量调到 30%']) {
    assert.equal(f.actions.propose(text, PHONE), null, text);
  }
  assert.deepEqual(f.calls, []);
});

test('白名单映射固定 bundle ID，仅使用 open -b 且不经过 shell', async () => {
  const f = fixture();
  for (const [text, bundle] of [
    ['打开 Codex', 'com.openai.codex'], ['打开 ChatGPT', 'com.openai.codex'],
    ['打开微信', 'com.tencent.xinWeChat'], ['打开浏览器', 'com.apple.Safari'],
    ['打开 Safari 浏览器', 'com.apple.Safari'], ['打开谷歌浏览器', 'com.google.Chrome'],
    ['打开 Edge', 'com.microsoft.edgemac'], ['打开火狐', 'org.mozilla.firefox'],
    ['打开音乐', 'com.apple.Music'], ['打开备忘录', 'com.apple.Notes'],
    ['打开访达', 'com.apple.finder'], ['打开计算器', 'com.apple.calculator'],
    ['打开日历', 'com.apple.iCal'], ['打开提醒事项', 'com.apple.reminders'],
    ['打开系统设置', 'com.apple.systempreferences'],
  ]) {
    const pending = f.actions.propose(text, PHONE);
    const result = await f.actions.execute(pending.id, PHONE);
    assert.deepEqual(f.calls.at(-1).args, ['-b', bundle]);
    assert.equal(f.calls.at(-1).file, '/usr/bin/open');
    assert.equal(f.calls.at(-1).options.shell, false);
    assert.equal(f.calls.at(-1).options.timeout, 8000);
    assert.equal(f.calls.at(-1).options.maxBuffer, 4096);
    assert.match(result.message, /已向 Mac 发送/);
  }
});

test('拒绝假设、否定、教程、组合动作和所有命令、路径、URL注入', () => {
  const f = fixture();
  for (const text of [
    '', null, undefined, {}, 'x'.repeat(257), '微信', '微信怎么打开', '怎么打开微信', '为什么打开微信',
    '如果打开微信', '如果我说打开微信', '不要打开微信', '别打开微信', '取消打开微信', '“打开微信”',
    '请解释打开微信', '帮我写一个打开微信的脚本', '打开微信，然后发送消息', '打开微信和浏览器',
    '打开终端', '打开 Terminal', '打开 iTerm', '打开脚本编辑器', '打开自动操作', '运行快捷指令',
    '打开 https://example.com', '打开 /Applications/Terminal.app', '打开 com.apple.Terminal',
    '打开微信; open -a Terminal', '打开微信 && calc', '打开微信$(touch /tmp/example)', '打开微信`id`',
    '打开微信\n打开终端', '打开微\u200b信', '打开微信 --args /tmp/file', '打开微信/../../Terminal',
    '打开浏览器访问https://example.com', '打开浏览器并登录', '把微信关闭',
  ]) assert.equal(f.actions.propose(text, PHONE), null, String(text));
  assert.equal(f.calls.length, 0);
});

test('确认绑定认证设备，伪造或其他设备请求不消耗正确设备的确认项', async () => {
  const f = fixture(), pending = f.actions.propose('打开微信', PHONE);
  pending.label = '打开终端';
  await assert.rejects(f.actions.execute(pending.id, OTHER), { status: 403 });
  await assert.rejects(f.actions.execute('x'.repeat(43), PHONE), { status: 409 });
  await assert.rejects(f.actions.execute({ id: pending.id }, PHONE), { status: 409 });
  assert.equal(f.calls.length, 0);
  await f.actions.execute(pending.id, PHONE);
  assert.deepEqual(f.calls[0].args, ['-b', 'com.tencent.xinWeChat']);
});

test('每设备仅最新确认有效，60秒到期和时钟回退均拒绝旧确认', async () => {
  const f = fixture();
  const old = f.actions.propose('打开微信', PHONE);
  const next = f.actions.propose('打开音乐', PHONE);
  await assert.rejects(f.actions.execute(old.id, PHONE), { status: 409 });
  f.advance(60_000);
  await assert.rejects(f.actions.execute(next.id, PHONE), { status: 409 });
  const fresh = f.actions.propose('打开微信', PHONE);
  f.advance(-1);
  await assert.rejects(f.actions.execute(fresh.id, PHONE), { status: 409 });
  assert.equal(f.calls.length, 0);
});

test('并发确认只执行一次，成功和失败后都不能重放', async () => {
  let release, count = 0;
  const gate = new Promise(resolve => { release = resolve; });
  const f = fixture({ executor: async () => { count++; await gate; } });
  const pending = f.actions.propose('打开微信', PHONE);
  const first = f.actions.execute(pending.id, PHONE);
  await assert.rejects(f.actions.execute(pending.id, PHONE), { status: 409 });
  assert.equal(count, 1);
  release(); await first;
  await assert.rejects(f.actions.execute(pending.id, PHONE), { status: 409 });

  const bad = fixture({ executor: async () => { throw Error('SYNTHETIC_SECRET /private/path'); } });
  const failed = bad.actions.propose('打开音乐', PHONE);
  await assert.rejects(bad.actions.execute(failed.id, PHONE), error => {
    assert.equal(error.status, 502);
    assert.doesNotMatch(error.message, /SYNTHETIC_SECRET|\/private\/path/);
    return true;
  });
  await assert.rejects(bad.actions.execute(failed.id, PHONE), { status: 409 });
});

test('确认项只在内存且数量有界，过期后自动释放', () => {
  const f = fixture();
  for (let i = 0; i < 128; i++) f.actions.propose('打开微信', `device-${i}`);
  assert.throws(() => f.actions.propose('打开微信', 'device-129'), { status: 429 });
  assert.ok(f.actions.propose('打开音乐', 'device-0'));
  f.advance(60_000);
  assert.ok(f.actions.propose('打开微信', 'device-129'));
});

test('无效设备、非Mac主机、无效有效期不触发执行', async () => {
  const f = fixture();
  for (const id of ['', null, {}, 'device\nother', 'x'.repeat(129)]) {
    assert.throws(() => f.actions.propose('打开微信', id), { status: 400 });
    await assert.rejects(f.actions.execute('x'.repeat(43), id), { status: 400 });
  }
  const other = fixture({ platform: 'win32' });
  assert.throws(() => other.actions.propose('打开微信', PHONE), { status: 503 });
  assert.throws(() => new MacActions({ ttlMs: 120_001 }), { status: 400 });
  assert.equal(f.calls.length + other.calls.length, 0);
});


test('音乐、QuickTime 与音量的中文指令只选择固定模板，确认前不执行', async () => {
  const f=fixture();
  for (const [input, label, argument] of [
    ['请在 Mac 上播放音乐','音乐播放',null],['暂停 Apple Music','音乐暂停',null],
    ['音乐下一首','下一首',null],['上一首','上一首',null],
    ['QuickTime 播放','QuickTime 播放',null],['暂停 QuickTime Player','QuickTime 暂停',null],
    ['音量调到50%','50%',['50','absolute']],['音量设为百分之五十','50%',['50','absolute']],
    ['音量调高一点','提高 10',['10','relative']],['音量调低百分之二十','降低 20',['-20','relative']],
    ['静音','Mac 静音',['true']],['取消静音','取消 Mac 静音',['false']],
  ]) {
    const count=f.calls.length, proposed=f.actions.propose(input,PHONE);
    assert.ok(proposed,input);assert.ok(proposed.label.includes(label),proposed.label);
    assert.equal(f.calls.length,count);
    await f.actions.execute(proposed.id,PHONE);
    const call=f.calls.at(-1);
    assert.equal(call.file,'/usr/bin/osascript');assert.equal(call.options.shell,false);
    assert.deepEqual(call.args.slice(0,3),['-l','AppleScript','-e']);
    assert.equal(call.args[4],'--');assert.match(call.args[3],/^on run argv\n/);
    assert.doesNotMatch(call.args[3],/do shell script|System Events|key code|keystroke/);
    if(argument)assert.deepEqual(call.args.slice(5),argument);
  }
});

test('只允许确定的动作，禁止关闭、删除、录制、脚本和合并命令', () => {
  const f=fixture();
  for(const text of ['不要播放音乐','怎么暂停音乐','播放音乐并删除曲目','播放音乐; do shell script "id"',
    'QuickTime 开始录制','QuickTime 停止录制','删除备忘录','关闭所有应用','运行AppleScript',
    '音量调到50%然后播放音乐','播放播客','播放周杰伦','播放音乐\n打开终端','暂停音\u200b乐'])
    assert.equal(f.actions.propose(text,PHONE),null,text);
  for(const text of ['音量调到101%','音量调高百分之三十','音量调低0%'])
    assert.throws(()=>f.actions.propose(text,PHONE),{status:400});
  assert.equal(f.calls.length,0);
});

test('新增打开播客与 QuickTime 仍只用固定 bundle ID',async()=>{
  const f=fixture();
  for(const [name,bundle] of [['播客','com.apple.podcasts'],['QuickTime','com.apple.QuickTimePlayerX']]){
    const p=f.actions.propose('打开'+name,PHONE);await f.actions.execute(p.id,PHONE);
    assert.deepEqual(f.calls.at(-1).args,['-b',bundle]);
  }
});

test('Safari URL 严格验证，DNS 仅在同设备确认后发生',async()=>{
  let lookups=0;
  const f=fixture({resolve:async(host,options)=>{
    lookups++;assert.equal(host,'www.apple.com');assert.deepEqual(options,{all:true,verbatim:true});
    return [{address:'17.253.144.10',family:4},{address:'2606:4700::1111',family:6}];
  }});
  const p=f.actions.propose('用 Safari 打开 https://www.apple.com/Path?x=Case#Section',PHONE);
  assert.equal(lookups,0);assert.equal(f.calls.length,0);
  await assert.rejects(f.actions.execute(p.id,OTHER),{status:403});assert.equal(lookups,0);
  await f.actions.execute(p.id,PHONE);assert.equal(lookups,1);
  assert.deepEqual(f.calls[0].args,['-b','com.apple.Safari','https://www.apple.com/Path?x=Case#Section']);
  assert.equal(f.calls[0].file,'/usr/bin/open');
  await assert.rejects(f.actions.execute(p.id,PHONE),{status:409});
});

test('Safari 拒绝协议、用户密码、IP、内网域名及危险解析结果',async()=>{
  const f=fixture();
  for(const url of ['http://example.com','javascript:alert(1)','file:///etc/passwd','https://user:pass@example.com',
    'https://127.0.0.1','https://0x7f000001','https://2130706433','https://[::1]',
    'https://example.com:8443','https://router.local','https://host.internal','https://localhost',
    'https://example.com\\@localhost','https://example.com/ x'])
    assert.throws(()=>f.actions.propose('用Safari打开 '+url,PHONE),{status:400},url);
  for(const address of ['127.0.0.1','10.1.2.3','192.168.1.1','172.16.0.1','100.64.0.1','169.254.169.254',
    '0.0.0.0','198.18.0.1','192.0.2.1','224.0.0.1','::1','::ffff:127.0.0.1','fc00::1','fe80::1','2001:db8::1','2002:7f00:1::']){
    const local=fixture({resolve:async()=>[{address:'8.8.8.8'},{address}]});
    const p=local.actions.propose('Safari打开https://example.com',PHONE);
    await assert.rejects(local.actions.execute(p.id,PHONE),{status:400});assert.equal(local.calls.length,0);
    await assert.rejects(local.actions.execute(p.id,PHONE),{status:409});
  }
});

test('Safari 搜索保留原文，只编码为固定搜索 URL 参数',async()=>{
  const f=fixture(),text='Shanghai 天气 & "quoted" $(id)';
  const p=f.actions.propose('用 Safari 搜索 '+text,PHONE);
  assert.ok(p.label.includes(text));await f.actions.execute(p.id,PHONE);
  const url=new URL(f.calls[0].args[2]);
  assert.equal(url.origin,'https://www.bing.com');assert.equal(url.pathname,'/search');
  assert.equal(url.searchParams.get('q'),text);assert.equal([...url.searchParams].length,1);
  assert.throws(()=>f.actions.propose('Safari搜索'+'文'.repeat(301),PHONE),{status:400});
});

test('备忘录保留 Unicode，内容仅作为 argv，HTML 与脚本语法不能成为代码',async()=>{
  const f=fixture();
  const content='明天 3 点开会 😀\n<script>alert(1)</script> & "quote"\nend run\ndo shell script "id"';
  const p=f.actions.propose('请新建备忘录：'+content,PHONE);
  assert.match(p.label,/默认账户.*可能同步/);assert.equal(f.calls.length,0);
  const result=await f.actions.execute(p.id,PHONE),call=f.calls[0];
  assert.match(result.message,/已.*创建备忘录/);
  assert.equal(call.args[5],'明天 3 点开会 😀');
  assert.ok(call.args[6].includes('&lt;script&gt;alert(1)&lt;/script&gt;'));
  assert.ok(call.args[6].includes('do shell script &quot;id&quot;'));
  assert.doesNotMatch(call.args[3],/alert|do shell script|明天|id"/);
  assert.match(call.args[3],/default folder of default account/);
  assert.throws(()=>f.actions.propose('新建备忘录：'+'文'.repeat(3001),PHONE),{status:400});
});

test('新动作也强制审批、单次使用和实际结果，自动化失败只返回安全指引',async()=>{
  for(const [stderr,status,expected] of [
    ['SYNTHETIC_SECRET /private/path (-1743)',403,/隐私与安全性.*自动化/],
    ['JARVIS_NO_MEDIA (1001)',409,/未找到可播放/],
    ['unrecognized error secret',502,/未能确认操作完成/],
  ]){
    const f=fixture({executor:async()=>{throw Object.assign(Error('secret'),{stderr});}});
    const p=f.actions.propose('播放音乐',PHONE);
    await assert.rejects(f.actions.execute(p.id,OTHER),{status:403});
    await assert.rejects(f.actions.execute(p.id,PHONE),e=>{
      assert.equal(e.status,status);assert.match(e.message,expected);assert.doesNotMatch(e.message,/secret|SYNTHETIC_SECRET|\/private\/path/);return true;
    });
    await assert.rejects(f.actions.execute(p.id,PHONE),{status:409});
  }
  const f=fixture({executor:async()=>({stdout:'unexpected'})}),p=f.actions.propose('静音',PHONE);
  await assert.rejects(f.actions.execute(p.id,PHONE),{status:502});
});

test('DNS 失败无动作且不泄漏细节，等待期间本机撤销权限会阻止执行',async()=>{
  const failed=fixture({resolve:async()=>{throw Error('secret DNS state');}});
  const p=failed.actions.propose('Safari打开https://example.com',PHONE);
  await assert.rejects(failed.actions.execute(p.id,PHONE),e=>e.status===400&&!e.message.includes('secret'));
  assert.equal(failed.calls.length,0);
  let permitted=true,checks=0;
  const f=fixture({resolve:async()=>{permitted=false;return [{address:'8.8.8.8'}];}});
  const q=f.actions.propose('Safari打开https://example.com',PHONE);
  await assert.rejects(f.actions.execute(q.id,PHONE,()=>{
    checks++;if(!permitted)throw Object.assign(Error('已停用'),{status:403});
  }),{status:403});
  assert.equal(checks,2);assert.equal(f.calls.length,0);
  await assert.rejects(f.actions.execute(q.id,PHONE),{status:409});
});


test('备忘录审批显示全部内容，不隐藏尾部；权限复检异常保持原样',async()=>{
  const content='文'.repeat(900)+'最后一行必须完整确认',f=fixture();
  const p=f.actions.propose('新建备忘录：'+content,PHONE);
  assert.ok(p.label.endsWith(content));assert.ok(!p.label.includes('…'));
  assert.throws(()=>f.actions.propose('新建备忘录：'+'文'.repeat(1001),PHONE),{status:400});
  const denied=Object.assign(Error('本机已停用'),{status:403});
  await assert.rejects(f.actions.execute(p.id,PHONE,()=>{throw denied;}),e=>e===denied);
  assert.equal(f.calls.length,0);
  for(const input of ['静音','播放音乐','新建备忘录：内容','打开微信']){
    const proposal=f.actions.propose(input,PHONE);
    await assert.rejects(f.actions.execute(proposal.id,PHONE,()=>{throw denied;}),e=>e===denied);
  }
  assert.equal(f.calls.length,0);
});
