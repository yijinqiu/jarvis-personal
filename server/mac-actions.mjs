import { execFile } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import { promisify } from 'node:util';

const run = promisify(execFile);
const DEVICE_ID = /^[A-Za-z0-9_-]{1,128}$/;
const PROPOSAL_ID = /^[A-Za-z0-9_-]{43}$/;

// No app name, path, arguments, URL or shell fragment supplied by a client is
// passed to open. These bundle IDs are the complete capability allowlist.
const applications = [
  ['Codex / ChatGPT', 'com.openai.codex', ['codex', 'chatgpt']],
  ['微信', 'com.tencent.xinWeChat', ['微信', 'wechat']],
  ['Safari 浏览器', 'com.apple.Safari', ['浏览器', 'safari', 'safari浏览器', '苹果浏览器']],
  ['Chrome 浏览器', 'com.google.Chrome', ['chrome', 'googlechrome', 'chrome浏览器', '谷歌浏览器']],
  ['Edge 浏览器', 'com.microsoft.edgemac', ['edge', 'microsoftedge', 'edge浏览器', '微软浏览器']],
  ['Firefox 浏览器', 'org.mozilla.firefox', ['firefox', 'firefox浏览器', '火狐', '火狐浏览器']],
  ['音乐', 'com.apple.Music', ['音乐', 'applemusic', '苹果音乐', '音乐播放器']],
  ['备忘录', 'com.apple.Notes', ['备忘录', '苹果备忘录', 'notes']],
  ['访达', 'com.apple.finder', ['访达', 'finder', '文件管理器']],
  ['计算器', 'com.apple.calculator', ['计算器', 'calculator']],
  ['日历', 'com.apple.iCal', ['日历', 'calendar']],
  ['提醒事项', 'com.apple.reminders', ['提醒事项', 'reminders']],
  ['系统设置', 'com.apple.systempreferences', ['系统设置', '系统偏好设置']],
].map(([name, bundle, aliases]) => Object.freeze({ name, bundle, aliases: Object.freeze(aliases) }));
const aliases = new Map(applications.flatMap(app => app.aliases.map(alias => [alias, app])));
const place = '(?:(?:我(?:的)?|家里(?:的)?|这台)?(?:macmini|macbookpro|macbook|mac|苹果电脑|电脑|本机))';
const location = new RegExp(`^(?:在${place}(?:上|里)?|${place}(?:(?:上|里)的?|的))`);

function parse(text) {
  if (typeof text !== 'string' || !text.trim() || text.length > 256 || /[\p{Cc}\p{Cf}]/u.test(text)) return null;
  let line = text.normalize('NFKC').trim().toLowerCase().replace(/ +/g, '').replace(/[。!]+$/, '');
  line = line.replace(/^(?:贾维斯|jarvis)[,，:]?/, '')
    .replace(/^(?:请帮我|请帮忙|请|帮我|帮忙|麻烦你帮我|麻烦帮我|麻烦你|麻烦|劳驾)/, '')
    .replace(location, '');
  const forward = line.match(/^(?:打开|启动)(?:一下)?(.+?)(?:一下|吧|谢谢|就好|就行)?$/);
  const reverse = line.match(/^(?:把|将)?(.+?)(?:打开|启动)(?:一下|吧|谢谢|就好|就行)?$/);
  let target = forward?.[1] || reverse?.[1];
  if (!target) return null;
  target = target.replace(location, '').replace(/(?:应用程序|应用|app|程序)$/, '');
  return aliases.get(target) || null;
}

function problem(message, status = 400) { return Object.assign(Error(message), { status }); }
function device(value) {
  if (typeof value !== 'string' || !DEVICE_ID.test(value)) throw problem('设备身份无效，请重新连接');
  return value;
}

/**
 * Explicit two-step host actions. Keep one instance for the server lifetime.
 * propose() never executes. Only a separate, authenticated confirmation route
 * may call execute(); use its authenticated device ID, never a body-supplied ID.
 * Each device's newest proposal replaces its older one. Nothing is persisted.
 * `executor` is an async (absoluteExecutable, fixedArgs, options) test seam;
 * the production executor is execFile with shell:false, never exec or osascript.
 */
export class MacActions {
  #pending = new Map();
  #executor;
  #now;
  #platform;
  #ttl;
  constructor({ executor = run, now = Date.now, platform = process.platform, ttlMs = 60_000 } = {}) {
    if (typeof executor !== 'function' || typeof now !== 'function' || !Number.isInteger(ttlMs) || ttlMs < 1 || ttlMs > 120_000) {
      throw problem('Mac 操作服务参数无效');
    }
    this.#executor = executor; this.#now = now; this.#platform = platform; this.#ttl = ttlMs;
  }
  #time() {
    const value = this.#now();
    if (!Number.isFinite(value)) throw problem('无法确认操作有效期，请稍后重试', 503);
    for (const [id, pending] of this.#pending) {
      if (value < pending.createdAt || value >= pending.expiresAt) this.#pending.delete(id);
    }
    return value;
  }
  propose(text, deviceId) {
    device(deviceId);
    const app = parse(text);
    if (!app) return null;
    if (this.#platform !== 'darwin') throw problem('打开应用仅支持 Mac 主机', 503);
    const now = this.#time();
    for (const [id, pending] of this.#pending) if (pending.deviceId === deviceId) this.#pending.delete(id);
    if (this.#pending.size >= 128) throw problem('待确认操作较多，请稍后再试', 429);
    const id = randomBytes(32).toString('base64url');
    this.#pending.set(id, { app, deviceId, createdAt: now, expiresAt: now + this.#ttl });
    return { id, label: `在 Mac 上打开${app.name}` };
  }
  async execute(id, deviceId) {
    device(deviceId);
    this.#time();
    if (typeof id !== 'string' || !PROPOSAL_ID.test(id)) throw problem('操作确认无效或已过期，请重新提出请求', 409);
    const pending = this.#pending.get(id);
    if (!pending) throw problem('操作已确认、取消或过期，请重新提出请求', 409);
    if (pending.deviceId !== deviceId) throw problem('此操作只能由提出请求的设备确认', 403);
    // Consume synchronously before the first await. Double clicks, concurrent
    // requests and ambiguous failures never reuse a previously confirmed token.
    this.#pending.delete(id);
    if (this.#platform !== 'darwin') throw problem('打开应用仅支持 Mac 主机', 503);
    try {
      await this.#executor('/usr/bin/open', ['-b', pending.app.bundle], {
        shell: false, cwd: '/', timeout: 8000, maxBuffer: 4096, encoding: 'utf8', windowsHide: true,
      });
    } catch {
      // Never publish stderr, local paths, environment variables or raw errors.
      throw problem(`未能确认${pending.app.name}已打开。请先检查 Mac 是否已安装该应用及当前画面，再重新发起确认。`, 502);
    }
    return { message: `已向 Mac 发送“打开${pending.app.name}”请求。` };
  }
}
