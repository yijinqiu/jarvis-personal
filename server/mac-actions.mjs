import { execFile } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import { promisify } from 'node:util';
import { lookup } from 'node:dns/promises';
import { BlockList, isIP } from 'node:net';

const run = promisify(execFile);
const DEVICE_ID = /^[A-Za-z0-9_-]{1,128}$/;
const PROPOSAL_ID = /^[A-Za-z0-9_-]{43}$/;

// Application identities are fixed. Website URLs use the separate validated
// Safari action; client text is never used as a bundle ID, executable or script.
const applications = [
  ['Codex / ChatGPT', 'com.openai.codex', ['codex', 'chatgpt']],
  ['微信', 'com.tencent.xinWeChat', ['微信', 'wechat']],
  ['Safari 浏览器', 'com.apple.Safari', ['浏览器', 'safari', 'safari浏览器', '苹果浏览器']],
  ['Chrome 浏览器', 'com.google.Chrome', ['chrome', 'googlechrome', 'chrome浏览器', '谷歌浏览器']],
  ['Edge 浏览器', 'com.microsoft.edgemac', ['edge', 'microsoftedge', 'edge浏览器', '微软浏览器']],
  ['Firefox 浏览器', 'org.mozilla.firefox', ['firefox', 'firefox浏览器', '火狐', '火狐浏览器']],
  ['音乐', 'com.apple.Music', ['音乐', 'applemusic', '苹果音乐', '音乐播放器']],
  ['播客', 'com.apple.podcasts', ['播客', 'podcasts', '苹果播客']],
  ['QuickTime Player', 'com.apple.QuickTimePlayerX', ['quicktime', 'quicktimeplayer', 'quicktime播放器']],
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

function parseApp(text) {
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

// Only these literal scripts run. Payloads travel as argv after --; never add
// user text to script source. No System Events, UI scripting or shell commands.
const script = (body) => `on run argv\n${body}\nreturn "ok"\nend run`;
const musicScript = command => script(`if not (application id "com.apple.Music" is running) then error "JARVIS_NO_MEDIA" number 1001
tell application id "com.apple.Music"
if not (exists current track) then error "JARVIS_NO_MEDIA" number 1001
${command}
${command === 'play' ? 'if player state is not playing then error "JARVIS_NOT_APPLIED" number 1002' : command === 'pause' ? 'if player state is playing then error "JARVIS_NOT_APPLIED" number 1002' : 'if not (exists current track) then error "JARVIS_NO_MEDIA" number 1001'}
end tell`);
const quickTimeScript = rate => script(`if not (application id "com.apple.QuickTimePlayerX" is running) then error "JARVIS_NO_MEDIA" number 1001
tell application id "com.apple.QuickTimePlayerX"
if (count documents) is 0 then error "JARVIS_NO_MEDIA" number 1001
if duration of document 1 is less than or equal to 0 then error "JARVIS_NO_MEDIA" number 1001
set rate of document 1 to ${rate}
if rate of document 1 is not ${rate} then error "JARVIS_NOT_APPLIED" number 1002
end tell`);
const scripts = Object.freeze({
  'music-play': musicScript('play'), 'music-pause': musicScript('pause'),
  'music-next': musicScript('next track'), 'music-previous': musicScript('previous track'),
  'quicktime-play': quickTimeScript(1), 'quicktime-pause': quickTimeScript(0),
  volume: script(`set desired to (item 1 of argv) as integer
if item 2 of argv is "relative" then set desired to (output volume of (get volume settings)) + desired
if desired < 0 then set desired to 0
if desired > 100 then set desired to 100
set volume output volume desired
set actual to output volume of (get volume settings)
if actual < desired - 1 or actual > desired + 1 then error "JARVIS_NOT_APPLIED" number 1002`),
  mute: script(`set desired to ((item 1 of argv) is "true")
set volume output muted desired
if (output muted of (get volume settings)) is not desired then error "JARVIS_NOT_APPLIED" number 1002`),
  note: script(`set noteTitle to item 1 of argv
set noteBody to item 2 of argv
tell application id "com.apple.Notes"
set targetFolder to default folder of default account
set createdNote to make new note at targetFolder with properties {name:noteTitle, body:noteBody}
if not (exists createdNote) then error "JARVIS_NOT_APPLIED" number 1002
end tell`),
});
const action = (kind, label, values = [], extra = {}) => ({kind, label, values, ...extra});
const html = text => text.replace(/[&<>"']/g, c => ({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]));
function percent(raw) {
  if (/^\d{1,3}$/.test(raw)) return Number(raw);
  const digits = '零一二三四五六七八九';
  if (raw === '一百' || raw === '百') return 100;
  if (raw === '两') return 2;
  if (raw.length === 1 && digits.includes(raw)) return digits.indexOf(raw);
  const tens = raw.match(/^([一二三四五六七八九]?)十([一二三四五六七八九]?)$/);
  return tens ? (tens[1] ? digits.indexOf(tens[1]) : 1) * 10 + (tens[2] ? digits.indexOf(tens[2]) : 0) : NaN;
}
function website(raw) {
  if (raw.length > 2000 || /[\s\\\p{Cc}\p{Cf}]/u.test(raw)) throw problem('请提供单个公开 HTTPS 网址，不含空格、账号密码或特殊控制字符');
  let url;
  try { url = new URL(raw); } catch { throw problem('请输入完整的 https:// 网址'); }
  const host = url.hostname.toLowerCase();
  if (url.protocol !== 'https:' || url.username || url.password || url.port || isIP(host) || host.startsWith('[') ||
      !/^(?:[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z]{2,63}$/.test(host) ||
      /(?:^|\.)(?:localhost|local|internal|home|lan|test|invalid|example|onion)$/.test(host))
    throw problem('Safari 仅接受公开 HTTPS 域名和标准端口，不支持本机、内网、IP 地址或含账号密码的网址');
  return url.href;
}
const blocked = new BlockList();
for (const [ip, bits] of [['0.0.0.0',8],['10.0.0.0',8],['100.64.0.0',10],['127.0.0.0',8],['169.254.0.0',16],['172.16.0.0',12],['192.0.0.0',24],['192.0.2.0',24],['192.88.99.0',24],['192.168.0.0',16],['198.18.0.0',15],['198.51.100.0',24],['203.0.113.0',24],['224.0.0.0',3]]) blocked.addSubnet(ip,bits,'ipv4');
for (const [ip,bits] of [['2001::',23],['2001:db8::',32],['2002::',16],['3fff::',20]]) blocked.addSubnet(ip,bits,'ipv6');
function publicAddress(address) {
  const family = isIP(address);
  return family === 4 ? !blocked.check(address,'ipv4') : family === 6 && /^[23][0-9a-f]{3}:/i.test(address) && !blocked.check(address,'ipv6');
}
function parse(text) {
  const app = parseApp(text);
  if (app) return action('open', `在 Mac 上打开${app.name}`, [], {app});
  if (typeof text !== 'string' || text.length > 4000 || /[\p{Cf}\x00-\x08\x0b-\x1f\x7f]/u.test(text)) return null;
  let raw = text.trim().replace(/^(?:贾维斯|jarvis)[,，:：]?\s*/i,'')
    .replace(/^(?:请帮我|请帮忙|请|帮我|帮忙|麻烦你帮我|麻烦帮我|麻烦你|麻烦|劳驾)\s*/,'')
    .replace(/^(?:在\s*)?(?:我(?:的)?|家里(?:的)?)?\s*(?:Mac\s*(?:mini|book\s*pro|book)?|苹果电脑|电脑|本机)\s*(?:上|里)(?:的)?\s*/i,'');
  const note = raw.match(/^(?:(?:新建|添加|记)(?:一条|一个)?备忘录|(?:在)?备忘录(?:里|中)?(?:新建|添加|记下|记录)(?:一条)?)(?:\s*[：:]\s*|\s*内容(?:是|为)\s*)([\s\S]+)$/);
  if (note) {
    const content = note[1].trim();
    if (!content || content.length > 1000) throw problem('备忘录内容须为 1 至 1000 字，以便完整核对确认');
    const title = content.split('\n')[0].slice(0,80);
    return action('note', `在 Mac 备忘录默认账户新建（可能同步）：${content}`, [title, '<div>'+html(content).replace(/\n/g,'<br>')+'</div>']);
  }
  if (/[\r\n\t]/.test(raw)) return null;
  const browsing = raw.match(/^(?:用|使用|在)?\s*(?:Safari(?:\s*浏览器)?|苹果浏览器)(?:里|中)?\s*(打开|访问|搜索|搜一下|搜)\s*[：:]?\s*(.+)$/i);
  if (browsing) {
    const payload = browsing[2].trim();
    if (['打开','访问'].includes(browsing[1])) {
      const url = website(payload);
      return action('website', `在 Mac Safari 打开：${url}`, [url]);
    }
    if (!payload || payload.length > 300) throw problem('搜索词须为 1 至 300 字');
    const url = 'https://www.bing.com/search?q='+encodeURIComponent(payload);
    return action('website', `在 Mac Safari 搜索（Bing）：${payload}`, [url]);
  }
  const line = raw.normalize('NFKC').toLowerCase().replace(/ +/g,'').replace(/[。!]+$/,'').replace(/(?:一下|吧|谢谢|就好|就行)$/,'');
  const media = '(?:音乐|applemusic|苹果音乐|音乐播放器)';
  const quick = '(?:quicktime(?:player|播放器)?)';
  const verbs = [['play','(?:播放|继续播放|恢复播放)'],['pause','(?:暂停|暂停播放)'],['next','(?:下一首|切到下一首|切换到下一首)'],['previous','(?:上一首|切到上一首|切换到上一首)']];
  for (const [verb, pattern] of verbs) {
    const label = {play:'播放',pause:'暂停',next:'切换到下一首',previous:'切换到上一首'}[verb];
    if (new RegExp(`^(?:(?:把|将)?${media}${pattern}|${pattern}${media})$`).test(line) || (['next','previous'].includes(verb) && new RegExp(`^${pattern}$`).test(line)))
      return action('music-'+verb,`让 Mac 音乐${label}`);
    if (['play','pause'].includes(verb) && new RegExp(`^(?:(?:把|将)?${quick}${pattern}|${pattern}${quick})$`).test(line))
      return action('quicktime-'+verb,`让 Mac QuickTime ${label}最前面的已打开视频`);
  }
  if (/^(?:(?:把|将)?(?:系统)?(?:声音|音量)(?:设为|设置为|调成|调到)?|开启)?静音$/.test(line)) return action('mute','将 Mac 静音',['true']);
  if (/^(?:取消|关闭|解除)静音$/.test(line)) return action('mute','取消 Mac 静音',['false']);
  const number = '([0-9零一二三四五六七八九十百两]+)';
  const volume = line.match(new RegExp(`^(?:把|将)?(?:系统)?(?:声音|音量)(?:设置为|设为|调到|调成|调至)(?:百分之)?${number}%?$`));
  if (volume) {
    const n = percent(volume[1]);
    if (!Number.isInteger(n) || n < 0 || n > 100) throw problem('音量须为 0 至 100%');
    return action('volume',`将 Mac 输出音量设为 ${n}%`,[String(n),'absolute']);
  }
  const relative = line.match(new RegExp(`^(?:把|将)?(?:系统)?(?:声音|音量)(调高|调低|增大|减小|提高|降低)(?:一点|一些|(?:百分之)?${number}%?)?$`));
  if (relative) {
    const n = relative[2] ? percent(relative[2]) : 10;
    if (!Number.isInteger(n) || n < 1 || n > 20) throw problem('每次相对调节须为 1 至 20 个百分点；也可直接指定目标音量');
    const up = ['调高','增大','提高'].includes(relative[1]);
    return action('volume',`将 Mac 输出音量${up?'提高':'降低'} ${n} 个百分点`,[String(up?n:-n),'relative']);
  }
  return null;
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
 * the production executor is execFile with shell:false. AppleScript source is
 * an immutable local allowlist; client payloads are arguments, never code.
 * execute() may receive a synchronous authorization recheck; its errors pass
 * through unchanged, including after DNS resolution and before execution.
 */
export class MacActions {
  #pending = new Map();
  #executor;
  #now;
  #platform;
  #ttl;
  #resolve;
  constructor({ executor = run, now = Date.now, platform = process.platform, ttlMs = 60_000, resolve = lookup } = {}) {
    if (typeof executor !== 'function' || typeof resolve !== 'function' || typeof now !== 'function' || !Number.isInteger(ttlMs) || ttlMs < 1 || ttlMs > 120_000) {
      throw problem('Mac 操作服务参数无效');
    }
    this.#executor = executor; this.#now = now; this.#platform = platform; this.#ttl = ttlMs; this.#resolve = resolve;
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
    const proposal = parse(text);
    if (!proposal) return null;
    if (this.#platform !== 'darwin') throw problem('这些软件操作仅支持 Mac 主机', 503);
    const now = this.#time();
    for (const [id, pending] of this.#pending) if (pending.deviceId === deviceId) this.#pending.delete(id);
    if (this.#pending.size >= 128) throw problem('待确认操作较多，请稍后再试', 429);
    const id = randomBytes(32).toString('base64url');
    this.#pending.set(id, { proposal, deviceId, createdAt: now, expiresAt: now + this.#ttl });
    return { id, label: proposal.label };
  }
  async execute(id, deviceId, authorize = () => {}) {
    device(deviceId);
    this.#time();
    if (typeof id !== 'string' || !PROPOSAL_ID.test(id)) throw problem('操作确认无效或已过期，请重新提出请求', 409);
    const pending = this.#pending.get(id);
    if (!pending) throw problem('操作已确认、取消或过期，请重新提出请求', 409);
    if (pending.deviceId !== deviceId) throw problem('此操作只能由提出请求的设备确认', 403);
    // Consume synchronously before the first await. Double clicks, concurrent
    // requests and ambiguous failures never reuse a previously confirmed token.
    this.#pending.delete(id);
    if (this.#platform !== 'darwin') throw problem('这些软件操作仅支持 Mac 主机', 503);
    if (typeof authorize !== 'function') throw problem('操作权限校验无效',403);
    authorize();
    const p = pending.proposal;
    if (p.kind === 'website') {
      let timer;
      try {
        const addresses = await Promise.race([
          this.#resolve(new URL(p.values[0]).hostname, {all:true,verbatim:true}),
          new Promise((_,reject)=>{ timer=setTimeout(()=>reject(Error()),4000); timer.unref?.(); }),
        ]);
        if (!Array.isArray(addresses) || !addresses.length || addresses.length > 64 || addresses.some(a=>!publicAddress(a.address)))
          throw Error();
      } catch { throw problem('无法确认网址指向公网地址，未打开页面。请检查域名和网络后重新确认。', 400); }
      finally { clearTimeout(timer); }
    }
    authorize();
    const options = {shell:false,cwd:'/',timeout:8000,maxBuffer:4096,encoding:'utf8',windowsHide:true};
    try {
      if (p.kind === 'open') await this.#executor('/usr/bin/open',['-b',p.app.bundle],options);
      else if (p.kind === 'website') await this.#executor('/usr/bin/open',['-b','com.apple.Safari',p.values[0]],options);
      else {
        const result = await this.#executor('/usr/bin/osascript',['-l','AppleScript','-e',scripts[p.kind],'--',...p.values],options);
        if (result?.stdout?.trim() !== 'ok') throw Error('JARVIS_NOT_APPLIED');
      }
    } catch (error) {
      // Only match known status markers; never expose raw stderr or user data.
      const diagnostic = String(error?.stderr || '')+' '+String(error?.message || '');
      if (/(?:-1743|-10004|not authorized|not permitted to send Apple events)/i.test(diagnostic))
        throw problem('Mac 尚未允许自动化操作。请在 Mac 本机确认系统授权提示；若曾拒绝，请在「系统设置 → 隐私与安全性 → 自动化」中允许实际显示的贾维斯发起程序控制目标应用，再重新提出请求。',403);
      if (diagnostic.includes('JARVIS_NO_MEDIA'))
        throw problem('未找到可播放的内容。请先在 Mac 音乐中选中曲目，或在 QuickTime 打开视频，再重新确认。',409);
      if (p.kind === 'open')
        throw problem(`未能确认${p.app.name}已打开。请先检查 Mac 是否已安装该应用及当前画面，再重新发起确认。`,502);
      throw problem('未能确认操作完成。请检查 Mac 上的目标应用、默认备忘录账户或音频输出设备；操作可能已部分完成，请先核对后再提出请求。',502);
    }
    return {message:p.kind === 'open' ? `已向 Mac 发送“打开${p.app.name}”请求。` :
      p.kind === 'website' ? '已向 Mac Safari 发送打开请求；页面是否成功加载请在 Mac 查看。' :
      p.kind === 'note' ? '已在 Mac 备忘录默认账户创建备忘录。' :
      ['music-next','music-previous'].includes(p.kind) ? '已向 Mac 音乐发送切换曲目请求，已确认存在当前曲目。' : p.label+'，应用状态已核对。'};
  }
}
