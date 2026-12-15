import test from 'node:test';
import assert from 'node:assert/strict';
import { MacActions } from '../server/mac-actions.mjs';

const PHONE = 'phone-fixture', OTHER = 'other-fixture';
function fixture(options = {}) {
  const calls = [];
  let time = 1_000_000;
  const actions = new MacActions({ platform: 'darwin', now: () => time,
    executor: async (file, args, options) => { calls.push({ file, args, options }); }, ...options });
  return { actions, calls, advance(ms) { time += ms; } };
}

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
    '打开浏览器访问https://example.com', '打开浏览器并登录', '把微信关闭', '音量调到50%',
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
