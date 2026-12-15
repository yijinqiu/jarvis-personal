import test from 'node:test';
import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';
import { mkdtempSync, rmSync, readFileSync, writeFileSync, statSync, chmodSync, symlinkSync, unlinkSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { LanLights } from '../server/lan-lights.mjs';

const LIGHTS = [{ name: '客厅灯', ip: '192.168.50.21' }, { name: '书房灯', ip: '10.3.0.22' }];
const PHONE = 'synthetic-phone', OTHER = 'synthetic-other';

function fixture(t, extra = {}) {
  const dir = mkdtempSync(join(tmpdir(), 'jarvis-lan-lights-'));
  t.after(() => rmSync(dir, { force: true, recursive: true }));
  let now = 100_000;
  const connections = [], calls = [], sockets = [];
  const state = new Map([[LIGHTS[0].ip, 'off'], [LIGHTS[1].ip, 'on']]);
  const behavior = {};
  const options = { now: () => now, timeoutMs: 40, connect(address) {
    // This fake is the sole connection implementation in all tests. No socket,
    // listener, discovery packet, real LAN request or hardware action is created.
    connections.push(address);
    assert.deepEqual(Object.keys(address).sort(), ['family', 'host', 'port']);
    assert.equal(address.port, 55443); assert.equal(address.family, 4);
    const socket = new EventEmitter(); sockets.push(socket);
    socket.destroyed = false;
    socket.setEncoding = value => { assert.equal(value, 'utf8'); return socket; };
    socket.destroy = () => { socket.destroyed = true; };
    socket.write = line => {
      assert.ok(line.endsWith('\r\n'));
      assert.equal(line.slice(0, -2).includes('\n'), false);
      const request = JSON.parse(line);
      assert.equal(Number.isInteger(request.id), true);
      assert.deepEqual(Object.keys(request).sort(), ['id', 'method', 'params']);
      calls.push({ ...request, ip: address.host });
      const context = { request, socket, address, state };
      queueMicrotask(async () => {
        if (behavior.onWrite && await behavior.onWrite(context)) return;
        if (!state.has(address.host)) { socket.emit('error', Error('SYNTHETIC_PRIVATE_NETWORK_ERROR')); return; }
        if (request.method === 'set_power') {
          assert.deepEqual(request.params.slice(1), ['sudden', 500]);
          assert.ok(['on', 'off'].includes(request.params[0]));
          if (!behavior.ignoreSet) state.set(address.host, request.params[0]);
        } else { assert.equal(request.method, 'get_prop'); assert.deepEqual(request.params, ['power']); }
        const result = request.method === 'get_prop' ? [state.get(address.host)] : ['ok'];
        const response = JSON.stringify({ id: request.id, result }) + '\r\n';
        if (behavior.fragment) {
          socket.emit('data', '{"method":"props","params":{"power":"off"}}\r\n' + response.slice(0, 5));
          socket.emit('data', response.slice(5));
        } else socket.emit('data', response);
      });
      return true;
    };
    queueMicrotask(() => {
      if (behavior.onConnect) behavior.onConnect(socket, address);
      else socket.emit('connect');
    });
    return socket;
  }, ...extra };
  return { dir, options, lights: new LanLights(dir, options), calls, connections, state, behavior, sockets,
    advance(ms) { now += ms; }, writes: () => calls.filter(call => call.method === 'set_power') };
}

test('配置仅先读手动指定地址，成功后原子保存0600；空列表关闭', async t => {
  const f = fixture(t);
  assert.deepEqual(f.lights.setup(), { configured: false, lights: [] });
  assert.equal(await f.lights.query('打开客厅灯', PHONE), null);
  assert.equal(f.connections.length, 0);
  const setup = await f.lights.configure({ lights: LIGHTS });
  assert.deepEqual(setup, { configured: true, lights: LIGHTS });
  assert.deepEqual(f.calls.map(call => [call.ip, call.method, call.params]), LIGHTS.map(light => [light.ip, 'get_prop', ['power']]));
  const file = join(f.dir, 'lan-lights.json');
  assert.equal(statSync(file).mode & 0o777, 0o600);
  assert.deepEqual(JSON.parse(readFileSync(file, 'utf8')), { lights: LIGHTS });
  setup.lights[0].ip = '8.8.8.8';
  assert.deepEqual(f.lights.setup().lights, LIGHTS);
  assert.deepEqual(new LanLights(f.dir, f.options).setup(), f.lights.setup());
  const before = readFileSync(file, 'utf8');
  await assert.rejects(f.lights.configure({ lights: [{ name: '未接通灯', ip: '172.16.0.23' }] }));
  assert.equal(readFileSync(file, 'utf8'), before);
  assert.deepEqual(f.lights.setup().lights, LIGHTS);
  assert.equal(f.writes().length, 0);
  const count = f.connections.length;
  assert.deepEqual(await f.lights.configure({ lights: [] }), { configured: false, lights: [] });
  assert.equal(await f.lights.query('灯光状态', PHONE), null);
  assert.equal(f.connections.length, count);
  assert.equal(statSync(file).mode & 0o777, 0o600);
});

test('拒绝公网、环回、链路本地、主机名、端口、IPv6、含糊IP和重复名字；不尝试连接', async t => {
  const f = fixture(t);
  for (const ip of ['8.8.8.8', '127.0.0.1', '169.254.1.2', '100.64.0.1', '172.15.0.2', '172.32.0.2',
    '192.169.1.2', '0.0.0.0', '224.0.0.1', '255.255.255.255', '192.168.1.0', '192.168.1.255',
    '192.168.001.2', '0xc0a80102', '3232235778', '192.168.1', '192.168.1.256', '192.168.1.2:55443',
    'http://192.168.1.2', 'yeelight://192.168.1.2', 'light.local', '192.168.1.2.example.com', '::1',
    '::ffff:192.168.1.2', ' 192.168.1.2', '192.168.1.2\n', null]) {
    await assert.rejects(f.lights.configure({ lights: [{ name: '测试灯', ip }] }), undefined, String(ip));
  }
  for (const lights of [null, {}, Array.from({ length: 17 }, () => LIGHTS[0]),
    [LIGHTS[0], { name: '另一灯', ip: LIGHTS[0].ip }],
    [LIGHTS[0], { name: '客 厅 灯', ip: LIGHTS[1].ip }],
    [{ name: '<script>灯', ip: LIGHTS[0].ip }], [{ name: '灯\u200b', ip: LIGHTS[0].ip }],
    [{ name: '', ip: LIGHTS[0].ip }], [{ name: '灯'.repeat(41), ip: LIGHTS[0].ip }]]) {
    await assert.rejects(f.lights.configure({ lights }));
  }
  assert.equal(f.connections.length, 0);
});

test('仅读指定灯的power并准确区分关闭和未知；疑问句不会生成开关动作', async t => {
  const f = fixture(t); await f.lights.configure({ lights: LIGHTS }); f.calls.length = 0;
  assert.equal(await f.lights.query('写一个关灯脚本', PHONE), null);
  assert.equal(await f.lights.query('打开灯然后删除文件', PHONE), null);
  assert.equal(await f.lights.query('打开客厅灯吗？', PHONE), null);
  assert.equal(await f.lights.query('不要打开客厅灯', PHONE), null);
  assert.equal(await f.lights.query('打开192.168.50.200', PHONE), null);
  assert.equal(f.calls.length, 0);
  assert.equal((await f.lights.query('看看客厅灯状态', PHONE)).text, '客厅灯 · 已关闭');
  assert.deepEqual(f.calls.map(call => call.ip), [LIGHTS[0].ip]);
  const report = await f.lights.query('哪些灯没关？', PHONE);
  assert.match(report.text, /1 盏灯还亮着：书房灯/); assert.equal(report.action, undefined);
  f.state.delete(LIGHTS[1].ip);
  const unknown = await f.lights.query('灯关没关', PHONE);
  assert.match(unknown.text, /部分灯具状态未知/); assert.doesNotMatch(unknown.text, /都已关闭/);
  assert.equal(f.writes().length, 0);
  assert.equal((await f.lights.query('关闭客厅灯', PHONE)).action, undefined);
  const count = f.connections.length;
  await assert.rejects(f.lights.query('打开客厅灯', ''), { status: 401 });
  assert.equal(f.connections.length, count);
});

test('开关须设备二次确认，执行前检查并执行后复查，固定协议无额外命令', async t => {
  const f = fixture(t); f.behavior.fragment = true;
  await f.lights.configure({ lights: LIGHTS }); f.calls.length = 0;
  const proposal = await f.lights.query('贾维斯，请帮我打开客厅灯', PHONE);
  assert.equal(proposal.action.label, '打开客厅灯'); assert.equal(f.writes().length, 0);
  await assert.rejects(f.lights.confirm(proposal.action.id, OTHER));
  assert.equal(f.writes().length, 0);
  const result = await f.lights.confirm(proposal.action.id, PHONE);
  assert.match(result.text, /已复查。客厅灯 · 已开启/);
  assert.deepEqual(f.calls.map(call => call.method), ['get_prop', 'get_prop', 'set_power', 'get_prop']);
  assert.deepEqual(f.writes()[0].params, ['on', 'sudden', 500]);
  assert.ok(f.calls.every(call => call.ip === LIGHTS[0].ip));
  await assert.rejects(f.lights.confirm(proposal.action.id, PHONE));
  assert.equal(f.writes().length, 1);
  assert.ok(f.sockets.every(socket => socket.destroyed));
});

test('多灯泛指需明确目标；过期、状态已变、配置变化不会写入', async t => {
  const f = fixture(t); await f.lights.configure({ lights: LIGHTS });
  const all = await f.lights.query('打开灯', PHONE);
  assert.equal(all.action, undefined); assert.match(all.text, /指定一盏/);
  const changed = await f.lights.query('打开客厅灯', PHONE);
  f.state.set(LIGHTS[0].ip, 'on');
  assert.match((await f.lights.confirm(changed.action.id, PHONE)).text, /状态发生变化，未发送/);
  f.state.set(LIGHTS[0].ip, 'off');
  const expired = await f.lights.query('打开客厅灯', PHONE);
  const count = f.calls.length; f.advance(60_000);
  await assert.rejects(f.lights.confirm(expired.action.id, PHONE), /过期/);
  assert.equal(f.calls.length, count);
  const revoked = await f.lights.query('打开客厅灯', PHONE);
  await f.lights.configure({ lights: [] });
  await assert.rejects(f.lights.confirm(revoked.action.id, PHONE));
  assert.equal(f.writes().length, 0);
});

test('同设备最新确认替换旧项，并发点击最多一次且不自动重试', async t => {
  const f = fixture(t); await f.lights.configure({ lights: [LIGHTS[0]] });
  const old = await f.lights.query('打开灯', PHONE);
  const current = await f.lights.query('把客厅灯打开', PHONE);
  await assert.rejects(f.lights.confirm(old.action.id, PHONE));
  const results = await Promise.allSettled([
    f.lights.confirm(current.action.id, PHONE), f.lights.confirm(current.action.id, PHONE),
  ]);
  assert.equal(results.filter(result => result.status === 'fulfilled').length, 1);
  assert.equal(f.writes().length, 1);
});

test('确认等待期间过期或配置被关闭，连接成功后也不得发送set_power', async t => {
  for (const cancel of ['expiry', 'configure']) {
    const f = fixture(t); await f.lights.configure({ lights: [LIGHTS[0]] });
    const action = (await f.lights.query('打开客厅灯', PHONE)).action;
    let release, connected;
    const waiting = new Promise(resolve => { connected = resolve; });
    let n = 0;
    f.behavior.onConnect = socket => { if (++n === 2) { release = () => socket.emit('connect'); connected(); } else socket.emit('connect'); };
    const result = f.lights.confirm(action.id, PHONE);
    await waiting;
    if (cancel === 'expiry') f.advance(60_000); else await f.lights.configure({ lights: [] });
    release();
    await assert.rejects(result, /未确认/);
    assert.equal(f.writes().length, 0);
  }
});

test('不信任坏响应、错id、假状态或超大包，并有绝对超时', async t => {
  for (const response of ['not-json\r\n', '"string"\r\n', 'null\r\n', '[]\r\n', 'x'.repeat(8193),
    ({ id }) => JSON.stringify({ id: id + 1, result: ['on'] }) + '\r\n',
    ({ id }) => JSON.stringify({ id, error: { message: 'SYNTHETIC_PRIVATE_ERROR' } }) + '\r\n',
    ({ id }) => JSON.stringify({ id, result: [''] }) + '\r\n',
    ({ id }) => JSON.stringify({ id, result: [true] }) + '\r\n',
    ({ id }) => JSON.stringify({ id, result: ['on', 'extra'] }) + '\r\n',
    ({ id }) => JSON.stringify({ id, result: ['on'] }) + '\n']) {
    const f = fixture(t);
    f.behavior.onWrite = ({ request, socket }) => { socket.emit('data', typeof response === 'function' ? response(request) : response); return true; };
    await assert.rejects(f.lights.configure({ lights: [LIGHTS[0]] }), error => {
      assert.doesNotMatch(error.message, /SYNTHETIC_PRIVATE_ERROR/); return true;
    });
    assert.equal(f.lights.setup().configured, false);
    assert.ok(f.sockets.every(socket => socket.destroyed));
    assert.equal(f.writes().length, 0);
  }
});

test('写入错误不重试；未复查成功不能声称灯已开启', async t => {
  const f = fixture(t); await f.lights.configure({ lights: [LIGHTS[0]] });
  let pending = await f.lights.query('打开客厅灯', PHONE);
  f.behavior.ignoreSet = true;
  assert.match((await f.lights.confirm(pending.action.id, PHONE)).text, /尚未达到预期。客厅灯 · 已关闭/);
  pending = await f.lights.query('打开客厅灯', PHONE);
  f.behavior.onWrite = ({ request, socket }) => {
    if (request.method !== 'set_power') return false;
    socket.emit('error', Error('SYNTHETIC_PRIVATE_ERROR')); return true;
  };
  await assert.rejects(f.lights.confirm(pending.action.id, PHONE), /未确认开关操作结果/);
  await assert.rejects(f.lights.confirm(pending.action.id, PHONE));
  assert.equal(f.writes().length, 2);
});

test('持久化配置权限不为0600或为符号链接时不加载也不连接', async t => {
  const f = fixture(t); await f.lights.configure({ lights: [LIGHTS[0]] });
  const file = join(f.dir, 'lan-lights.json'), count = f.connections.length;
  chmodSync(file, 0o644);
  assert.equal(new LanLights(f.dir, f.options).setup().configured, false);
  unlinkSync(file);
  const target = join(f.dir, 'synthetic-target.json');
  writeFileSync(target, JSON.stringify({ lights: [LIGHTS[0]] }), { mode: 0o600 });
  symlinkSync(target, file);
  assert.equal(new LanLights(f.dir, f.options).setup().configured, false);
  assert.equal(f.connections.length, count);
});
