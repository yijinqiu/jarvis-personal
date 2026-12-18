import { execFile } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import { promisify } from 'node:util';
import { lookup } from 'node:dns/promises';
import { BlockList, isIP } from 'node:net';
import { macApplications, parseMacIntent } from '../public/mac-intent.js';

const run = promisify(execFile);
const DEVICE_ID = /^[A-Za-z0-9_-]{1,128}$/;
const PROPOSAL_ID = /^[A-Za-z0-9_-]{43}$/;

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

// Ask AppKit only about the fixed bundle IDs. Never enumerate the user's
// other apps, window titles, URLs, clipboard or files.
const appKit = body => `use framework "AppKit"
use scripting additions
on run argv
${body}
end run`;
const appSnapshot = appKit(`set flags to ""
repeat with bundleName in argv
set matchesForApp to current application's NSRunningApplication's runningApplicationsWithBundleIdentifier:(bundleName as text)
set appFlag to "-"
repeat with appIndex from 1 to (matchesForApp's |count|() as integer)
set appInstance to matchesForApp's objectAtIndex:(appIndex - 1)
if (appInstance's isActive() as boolean) then
set appFlag to "F"
exit repeat
else if not (appInstance's isHidden() as boolean) then
set appFlag to "R"
else if appFlag is "-" then
set appFlag to "H"
end if
end repeat
set flags to flags & appFlag
end repeat
return flags`);
const visibility = appKit(`set matchesForApp to current application's NSRunningApplication's runningApplicationsWithBundleIdentifier:(item 1 of argv)
if (matchesForApp's |count|() as integer) is not 1 then error "JARVIS_APP_MISSING" number 1003
set targetApp to matchesForApp's firstObject()
set desired to ((item 2 of argv) is "hide")
if (targetApp's isHidden() as boolean) is desired then return "already"
if desired then
set accepted to targetApp's |hide|()
else
set accepted to targetApp's unhide()
end if
if not (accepted as boolean) then error "JARVIS_NOT_APPLIED" number 1002
return "ok"`);
const browserScript = (bundle,body) => script(`if not (application id "${bundle}" is running) then error "JARVIS_NO_WINDOW" number 1004
tell application id "${bundle}"
if (count of windows) is 0 then error "JARVIS_NO_WINDOW" number 1004
set targetWindow to front window
${body}
end tell`);
const changeTab = safari => {
  const index = safari ? 'index of current tab of targetWindow' : 'active tab index of targetWindow';
  return browserScript(safari?'com.apple.Safari':'com.google.Chrome', `set totalTabs to count of tabs of targetWindow
if totalTabs < 2 then error "JARVIS_ONE_TAB" number 1005
set tabNumber to ${index}
set stepSize to (item 1 of argv) as integer
set destinationIndex to ((tabNumber - 1 + stepSize + totalTabs) mod totalTabs) + 1
${safari?'set current tab of targetWindow to tab destinationIndex of targetWindow':'set active tab index of targetWindow to destinationIndex'}
if (${index}) is not destinationIndex then error "JARVIS_NOT_APPLIED" number 1002`);
};
const scripts = Object.freeze({
  soundStatus: `on run argv
set levels to get volume settings
set marker to "U"
if output muted of levels then set marker to "M"
return marker & ((output volume of levels) as text)
end run`,
  frontStatus:appSnapshot, appsStatus:appSnapshot, appStatus:appSnapshot,
  hide:visibility, show:visibility,
  'tab-safari':changeTab(true), 'tab-chrome':changeTab(false),
  reload:browserScript('com.google.Chrome','reload active tab of targetWindow'),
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
export function parseMacAction(text) {
  const intent = parseMacIntent(text);
  if (!intent) return null;
  const { kind, app, content, payload, verb, amount, up } = intent;
  if (kind === 'open') return action('open', `在 Mac 上打开${app.name}`, [], {app});
  if (kind === 'soundStatus') return action(kind, '查询 Mac 当前音量和静音状态');
  if (kind === 'frontStatus' || kind === 'appsStatus')
    return action(kind,kind==='frontStatus'?'查询 Mac 当前的前台应用（仅支持常用应用）':'查询 Mac 正在运行的常用应用',macApplications.map(a=>a.bundle));
  if (kind === 'appStatus') return action(kind,`查询 Mac 上${app.name}的运行状态`,[app.bundle],{app});
  if (kind === 'hide' || kind === 'show')
    return action(kind,`在 Mac 上${kind==='hide'?'隐藏':'显示'}${app.name}`,[app.bundle,kind],{app});
  if (kind === 'tab')
    return action(app.bundle==='com.apple.Safari'?'tab-safari':'tab-chrome',
      `让 Mac 的 ${app.name}切换到${verb==='next'?'下':'上'}一个标签页`,[verb==='next'?'1':'-1']);
  if (kind === 'reload') return action(kind,'刷新 Mac 上 Chrome 最前方窗口的当前标签页');
  if (kind === 'note') {
    if (!content || content.length > 1000) throw problem('备忘录内容须为 1 至 1000 字，以便完整核对确认');
    const title = content.split('\n')[0].slice(0,80);
    return action('note', `在 Mac 备忘录默认账户新建（可能同步）：${content}`, [title, '<div>'+html(content).replace(/\n/g,'<br>')+'</div>']);
  }
  if (kind === 'website') {
    const url = website(payload);
    return action('website', `在 Mac Safari 打开：${url}`, [url]);
  }
  if (kind === 'search') {
    if (!payload || payload.length > 300) throw problem('搜索词须为 1 至 300 字');
    const url = 'https://www.bing.com/search?q='+encodeURIComponent(payload);
    return action('website', `在 Mac Safari 搜索（Bing）：${payload}`, [url]);
  }
  if (kind === 'music' || kind === 'quicktime') {
    const label = {play:'播放',pause:'暂停',next:'切换到下一首',previous:'切换到上一首'}[verb];
    return kind === 'music' ? action('music-'+verb,`让 Mac 音乐${label}`) :
      action('quicktime-'+verb,`让 Mac QuickTime ${label}最前面的已打开视频`);
  }
  if (kind === 'mute') return action('mute', intent.muted ? '将 Mac 静音' : '取消 Mac 静音', [String(intent.muted)]);
  if (kind === 'volume') {
    const n = percent(amount);
    if (!Number.isInteger(n) || n < 0 || n > 100) throw problem('音量须为 0 至 100%');
    return action('volume',`将 Mac 输出音量设为 ${n}%`,[String(n),'absolute']);
  }
  if (kind === 'relative') {
    const n = amount ? percent(amount) : 10;
    if (!Number.isInteger(n) || n < 1 || n > 20) throw problem('每次相对调节须为 1 至 20 个百分点；也可直接指定目标音量');
    return action('volume',`将 Mac 输出音量${up?'提高':'降低'} ${n} 个百分点`,[String(up?n:-n),'relative']);
  }
  return null;
}

function verifiedMessage(p, output) {
  if (p.kind==='soundStatus') {
    const match=output.match(/^([UM])(100|[1-9]?[0-9])$/);
    if (!match) throw Error('JARVIS_NOT_APPLIED');
    return `Mac 当前输出音量 ${match[2]}%，${match[1]==='M'?'已':'未'}静音。`;
  }
  if (['frontStatus','appsStatus','appStatus'].includes(p.kind)) {
    if (!/^[-FRH]+$/.test(output)||output.length!==p.values.length) throw Error('JARVIS_NOT_APPLIED');
    if (p.kind==='appStatus') {
      const status={'-':'未运行',F:'正在前台运行',R:'正在后台运行',H:'已隐藏，仍在运行'};
      return `Mac 上的${p.app.name}${status[output]}。`;
    }
    if (p.kind==='frontStatus') {
      const app=macApplications[output.indexOf('F')];
      return app?`Mac 当前前台应用是${app.name}。`:'当前未发现位于前台的常用应用。';
    }
    const names=macApplications.flatMap((app,i)=>output[i]==='-'?[]:
      [app.name+(output[i]==='F'?'（前台）':output[i]==='H'?'（已隐藏）':'')]);
    return names.length?'Mac 正在运行的常用应用有 '+names.join('、')+'。':'未发现正在运行的常用应用。';
  }
  if (p.kind==='hide'||p.kind==='show') {
    if (output==='already') return `${p.app.name}${p.kind==='hide'?'已隐藏':'当前未隐藏'}。`;
    if (output==='ok') return `已向 Mac 发送${p.kind==='hide'?'隐藏':'显示'}${p.app.name}的请求。`;
  }
  if (output!=='ok') throw Error('JARVIS_NOT_APPLIED');
  if (p.kind==='reload') return '已请求 Chrome 刷新当前标签页，加载结果请在 Mac 上查看。';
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
    const proposal = parseMacAction(text);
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
    let verified;
    try {
      if (p.kind === 'open') await this.#executor('/usr/bin/open',['-b',p.app.bundle],options);
      else if (p.kind === 'website') await this.#executor('/usr/bin/open',['-b','com.apple.Safari',p.values[0]],options);
      else {
        const result = await this.#executor('/usr/bin/osascript',['-l','AppleScript','-e',scripts[p.kind],'--',...p.values],options);
        verified = verifiedMessage(p,result?.stdout?.trim()||'');
      }
    } catch (error) {
      // Only match known status markers; never expose raw stderr or user data.
      const diagnostic = String(error?.stderr || '')+' '+String(error?.message || '');
      if (/(?:-1743|-10004|not authorized|not permitted to send Apple events)/i.test(diagnostic))
        throw problem('Mac 尚未允许自动化操作。请在 Mac 本机确认系统授权提示；若曾拒绝，请在「系统设置 → 隐私与安全性 → 自动化」中允许实际显示的贾维斯发起程序控制目标应用，再重新提出请求。',403);
      if (diagnostic.includes('JARVIS_NO_MEDIA'))
        throw problem('未找到可播放的内容。请先在 Mac 音乐中选中曲目，或在 QuickTime 打开视频，再重新确认。',409);
      if (diagnostic.includes('JARVIS_NO_WINDOW')) throw problem('未找到可操作的浏览器窗口，请先在 Mac 打开浏览器。',409);
      if (diagnostic.includes('JARVIS_ONE_TAB')) throw problem('当前窗口没有其他标签页可供切换。',409);
      if (diagnostic.includes('JARVIS_APP_MISSING')) throw problem('未找到唯一运行中的目标应用，请先核对 Mac 上的应用。',409);
      if (p.kind === 'open')
        throw problem(`未能确认${p.app.name}已打开。请先检查 Mac 是否已安装该应用及当前画面，再重新发起确认。`,502);
      throw problem('未能确认操作完成。请检查 Mac 上的目标应用、默认备忘录账户或音频输出设备；操作可能已部分完成，请先核对后再提出请求。',502);
    }
    authorize();
    if (verified) return {message:verified};
    return {message:p.kind === 'open' ? `已向 Mac 发送“打开${p.app.name}”请求。` :
      p.kind === 'website' ? '已向 Mac Safari 发送打开请求；页面是否成功加载请在 Mac 查看。' :
      p.kind === 'note' ? '已在 Mac 备忘录默认账户创建备忘录。' :
      ['music-next','music-previous'].includes(p.kind) ? '已向 Mac 音乐发送切换曲目请求，已确认存在当前曲目。' : p.label+'，应用状态已核对。'};
  }
}
