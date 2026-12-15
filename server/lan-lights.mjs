import { createConnection } from 'node:net';
import { randomBytes } from 'node:crypto';
import { closeSync, constants, fstatSync, openSync, readFileSync, renameSync, unlinkSync, writeFileSync } from 'node:fs';
import { isAbsolute, join } from 'node:path';

// Yeelight's official TCP protocol, sections 4.1–4.3:
// https://www.yeelight.com/download/Yeelight_Inter-Operation_Spec.pdf
// No discovery, multicast, DNS, shell, arbitrary method or client-selected port.
const PORT = 55443, MAX_REPLY = 8192, MAX_LIGHTS = 16;
const normalize = text => text.normalize('NFKC').toLowerCase().replace(/\s+/g, '');
const devicePattern = /^[A-Za-z0-9_-]{1,128}$/;
const generic = /^(?:灯|灯光|灯具|电灯|米家灯|yeelight|局域网灯)$/;
function problem(message, status = 400) { return Object.assign(Error(message), { status }); }
function privateIP(value) {
  if (typeof value !== 'string' || !/^(?:0|[1-9]\d{0,2})(?:\.(?:0|[1-9]\d{0,2})){3}$/.test(value)) return false;
  const [a, b, c, d] = value.split('.').map(Number);
  return [a, b, c, d].every(n => n <= 255) && d > 0 && d < 255
    && (a === 10 || (a === 172 && b >= 16 && b <= 31) || (a === 192 && b === 168));
}
function validate(input) {
  if (!input || !Array.isArray(input.lights) || input.lights.length > MAX_LIGHTS) throw problem('请填写最多 16 盏灯；关闭直连时传入空列表');
  const names = new Set(), ips = new Set();
  return input.lights.map(item => {
    if (!item || typeof item.name !== 'string' || !privateIP(item.ip)) throw problem('请填写灯名和私有 IPv4 地址，不含网址、端口或主机名');
    const name = item.name.normalize('NFKC').trim();
    if (!/^[\p{L}\p{N} _()-]{1,40}$/u.test(name) || !/[\p{L}\p{N}]/u.test(name) || /[\p{Cc}\p{Cf}]/u.test(item.name)) throw problem('灯名须为 1 至 40 个中文、字母、数字、空格或普通括号');
    const key = normalize(name);
    if (names.has(key) || ips.has(item.ip)) throw problem('灯名和 IP 地址不能重复');
    names.add(key); ips.add(item.ip);
    return Object.freeze({ name, ip: item.ip });
  });
}
function load(file) {
  let fd;
  try {
    fd = openSync(file, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK);
    const s = fstatSync(fd);
    if (!s.isFile() || s.nlink !== 1 || (process.getuid && s.uid !== process.getuid()) || (s.mode & 0o777) !== 0o600 || s.size > 8192) return [];
    return validate(JSON.parse(readFileSync(fd, 'utf8')));
  } catch { return []; }
  finally { if (fd !== undefined) closeSync(fd); }
}
function persist(file, lights) {
  const temp = `${file}.${randomBytes(12).toString('hex')}`;
  try { writeFileSync(temp, JSON.stringify({ lights }), { flag: 'wx', mode: 0o600 }); renameSync(temp, file); }
  catch { try { unlinkSync(temp); } catch {} throw problem('无法保存局域网灯具配置'); }
}
function intent(text, lights) {
  if (typeof text !== 'string' || text.length > 180 || /[\p{Cc}\p{Cf}]/u.test(text)) return null;
  const question = /[?？]/.test(text);
  let line = normalize(text).replace(/[。!?]+$/, '')
    .replace(/^(?:贾维斯|jarvis)[,，:]?/, '')
    .replace(/^(?:请帮我|请|帮我|麻烦帮我|帮忙|麻烦)/, '');
  const select = raw => {
    const target = raw.replace(/^(?:我家|家里)(?:的)?/, '');
    return generic.test(target) ? lights : lights.filter(light => normalize(light.name) === target);
  };
  if (!question) {
    const forward = line.match(/^(打开|开启|点亮|关闭|关掉|关上|熄灭)(?:一下)?(.+?)(?:吧|一下)?$/);
    const reverse = line.match(/^(?:把|将)?(.+?)(打开|开启|点亮|关闭|关掉|关上|熄灭)(?:一下|吧)?$/);
    if (forward || reverse) {
      const verb = forward ? forward[1] : reverse[2], chosen = select(forward ? forward[2] : reverse[1]);
      return chosen.length ? { chosen, desired: ['打开', '开启', '点亮'].includes(verb) ? 'on' : 'off' } : null;
    }
  }
  if (/^(?:还有)?(?:哪些|哪几盏)灯(?:还亮着|没关|开着)(?:吗)?$/.test(line)) return { chosen: lights };
  let chosen = select(line);
  if (chosen.length) return { chosen };
  line = line.replace(/^(?:查看|查询|看看|检查)/, '');
  chosen = select(line.replace(/(?:的)?(?:开关状态|状态|情况|还亮着吗|亮着吗|开着吗|关了吗|关了没|关没关|是否没关|有没有关|在线吗)$/, ''));
  return chosen.length ? { chosen } : null;
}
const describe = light => `${light.name} · ${light.power === 'on' ? '已开启' : light.power === 'off' ? '已关闭' : '状态未知（无法读取）'}`;

/** Keep one instance per server. configure() is for the authenticated local Mac
 * settings route only; callers must enforce that authorization and show consent
 * before making this call. It contacts ONLY the literal, manually chosen IPs.
 * connect(options) is injectable for tests; production uses node:net TCP.
 */
export class LanLights {
  #file; #lights; #connect; #now; #timeout; #version = 0; #serial = 0;
  #pending = new Map(); #busy = new Set();
  constructor(stateDir, { connect = createConnection, now = Date.now, timeoutMs = 4000 } = {}) {
    if (typeof stateDir !== 'string' || !isAbsolute(stateDir) || typeof connect !== 'function' || typeof now !== 'function'
      || !Number.isInteger(timeoutMs) || timeoutMs < 1 || timeoutMs > 10_000) throw problem('局域网灯具服务参数无效');
    this.#file = join(stateDir, 'lan-lights.json'); this.#lights = load(this.#file);
    this.#connect = connect; this.#now = now; this.#timeout = timeoutMs;
  }
  setup() { return { configured: this.#lights.length > 0, lights: this.#lights.map(light => ({ ...light })) }; }
  #guard(version) { if (version !== this.#version) throw problem('灯具配置已变化，请重新查询', 409); }
  async #lock(ip, action) {
    if (this.#busy.has(ip)) throw problem('该灯正在读取或执行操作，请稍后重试', 409);
    this.#busy.add(ip); try { return await action(); } finally { this.#busy.delete(ip); }
  }
  #request(ip, desired, guard = () => {}) {
    const id = this.#serial = this.#serial % 2147483646 + 1;
    const method = desired === undefined ? 'get_prop' : 'set_power';
    const params = desired === undefined ? ['power'] : [desired, 'sudden', 500];
    if (!privateIP(ip) || (desired !== undefined && !['on', 'off'].includes(desired))) return Promise.reject(problem('灯具请求不受支持'));
    return new Promise((resolve, reject) => {
      let socket, done = false, buffer = '', received = 0;
      const finish = (error, value) => {
        if (done) return; done = true; clearTimeout(timer); socket?.destroy();
        if (error) reject(error); else resolve(value);
      };
      const timer = setTimeout(() => finish(problem('灯具未及时响应，请检查局域网控制和连接', 504)), this.#timeout);
      try {
        guard(); socket = this.#connect({ host: ip, port: PORT, family: 4 });
        socket.setEncoding('utf8');
        socket.once('connect', () => {
          try { guard(); socket.write(JSON.stringify({ id, method, params }) + '\r\n'); }
          catch { finish(problem('灯具配置或确认信息已变化，未继续发送', 409)); }
        });
        socket.on('data', chunk => {
          if (done) return;
          received += Buffer.byteLength(chunk); buffer += chunk;
          if (received > MAX_REPLY) { finish(problem('灯具返回的数据过大', 502)); return; }
          let end;
          while (!done && (end = buffer.indexOf('\r\n')) >= 0) {
            const line = buffer.slice(0, end); buffer = buffer.slice(end + 2);
            let message;
            try { message = JSON.parse(line); } catch { finish(problem('灯具返回了无效协议数据', 502)); return; }
            if (!message || typeof message !== 'object' || Array.isArray(message)) { finish(problem('灯具返回了无效协议数据', 502)); return; }
            if (!('id' in message) && message.method === 'props') continue;
            if (!message || message.id !== id || message.error || !Array.isArray(message.result) || message.result.length !== 1) {
              finish(problem('灯具未接受请求或响应不匹配', 502)); return;
            }
            const value = message.result[0];
            if (desired === undefined ? !['on', 'off'].includes(value) : value !== 'ok') finish(problem('灯具未返回有效的开关状态', 502));
            else finish(null, value);
          }
        });
        socket.once('error', () => finish(problem('无法连接灯具，请检查 IP 和局域网控制是否启用', 502)));
        socket.once('close', () => { if (!done) finish(problem('灯具连接已中断，结果未确认', 502)); });
      } catch { finish(problem('无法建立灯具连接', 502)); }
    });
  }
  async configure(input) {
    const lights = validate(input), version = ++this.#version;
    this.#pending.clear();
    for (const light of lights) {
      await this.#lock(light.ip, () => this.#request(light.ip, undefined, () => this.#guard(version)));
      this.#guard(version);
    }
    this.#guard(version); persist(this.#file, lights);
    this.#lights = lights; this.#version++; this.#pending.clear();
    return this.setup();
  }
  async #states(lights, version) {
    return Promise.all(lights.map(async light => {
      try { return { ...light, power: await this.#lock(light.ip, () => this.#request(light.ip, undefined, () => this.#guard(version))) }; }
      catch { return { ...light, power: 'unknown' }; }
    }));
  }
  async query(text, deviceId) {
    if (!this.#lights.length) return null;
    const request = intent(text, this.#lights);
    if (!request) return null;
    if (request.desired && (typeof deviceId !== 'string' || !devicePattern.test(deviceId))) throw problem('请先完成设备认证', 401);
    if (request.desired && request.chosen.length !== 1) return { text: '请指定一盏已授权的灯：' + request.chosen.map(light => light.name).join('、') + '。' };
    const version = this.#version, rows = await this.#states(request.chosen, version);
    this.#guard(version);
    if (!request.desired) {
      const on = rows.filter(row => row.power === 'on'), unknown = rows.filter(row => row.power === 'unknown');
      const summary = rows.length === 1 ? '' : on.length ? `${on.length} 盏灯还亮着：${on.map(row => row.name).join('、')}。\n` :
        unknown.length ? '部分灯具状态未知，暂不能确认是否全部关闭。\n' : '已授权的灯都已关闭。\n';
      return { text: summary + rows.map(describe).join('\n') };
    }
    const row = rows[0];
    if (row.power === 'unknown') return { text: describe(row) + '。请恢复连接后再操作。' };
    if (row.power === request.desired) return { text: describe(row) };
    const now = this.#now();
    if (!Number.isFinite(now)) throw problem('无法确认操作有效期', 503);
    for (const [id, action] of this.#pending) if (now < action.createdAt || action.expires <= now || action.deviceId === deviceId) this.#pending.delete(id);
    if (this.#pending.size >= 128) throw problem('待确认操作较多，请稍后重试', 429);
    const id = randomBytes(32).toString('base64url'), label = (request.desired === 'on' ? '打开' : '关闭') + row.name;
    this.#pending.set(id, { row, desired: request.desired, deviceId, version, createdAt: now, expires: now + 60_000 });
    return { text: describe(row) + '。请在 60 秒内确认是否' + label + '。', action: { id, label } };
  }
  async confirm(id, deviceId) {
    const a = typeof id === 'string' ? this.#pending.get(id) : null;
    if (!a || typeof deviceId !== 'string' || a.deviceId !== deviceId) throw problem('确认请求无效，请在原设备重新下达指令', 403);
    this.#pending.delete(id);
    const guard = () => {
      this.#guard(a.version);
      const now = this.#now();
      if (!Number.isFinite(now) || now < a.createdAt || now >= a.expires) throw problem('确认已过期，请重新下达指令', 409);
    };
    guard();
    return this.#lock(a.row.ip, async () => {
      const before = await this.#request(a.row.ip, undefined, guard);
      guard();
      if (before !== a.row.power) return { text: '灯具状态发生变化，未发送指令。\n' + describe({ ...a.row, power: before }) };
      try { await this.#request(a.row.ip, a.desired, guard); }
      catch { throw problem('未确认开关操作结果，请先查询灯具状态，再决定是否重新操作', 502); }
      if (a.version !== this.#version) return { text: '开关请求已发送，但配置已变化，未继续读取。' };
      try {
        const power = await this.#request(a.row.ip, undefined, () => this.#guard(a.version));
        this.#guard(a.version);
        return { text: (power === a.desired ? '已复查。' : '请求已发送，但状态尚未达到预期。') + describe({ ...a.row, power }) };
      } catch { return { text: '请求已发送，暂时无法复查灯具状态，请稍后查询。' }; }
    });
  }
}
