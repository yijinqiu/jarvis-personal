// Shared with the home composer. Classify the complete command without
// accessing the host or executing anything. The host always parses the
// original text again and validates the arguments before offering an action.

// Application identities are fixed. Website URLs use the separate validated
// Safari action; client text is never used as a bundle ID, executable or script.
export const macApplications = Object.freeze([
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
].map(([name, bundle, aliases]) => Object.freeze({ name, bundle, aliases: Object.freeze(aliases) })));
const aliases = new Map(macApplications.flatMap(app => app.aliases.map(alias => [alias, app])));
const place = '(?:(?:我(?:的)?|家里(?:的)?|这台)?(?:macmini|mac|苹果电脑|电脑))';
const locationPattern = new RegExp(`^(?:在${place}(?:上|里)?|${place}(?:(?:上|里)的?|的))`);
const hostPrefix = new RegExp(`^(?:让|在|控制|用)?${place}(?![a-z0-9])(?:上|里|中)?的?[,:]?`);

function parseApp(text) {
  if (typeof text !== 'string' || !text.trim() || text.length > 256 || /[\p{Cc}\p{Cf}]/u.test(text)) return null;
  let line = text.normalize('NFKC').trim().toLowerCase().replace(/ +/g, '').replace(/[。!]+$/, '');
  line = line.replace(/^(?:贾维斯|jarvis)[,，:]?/, '')
    .replace(/^(?:请帮我|请帮忙|请|帮我|帮忙|麻烦你帮我|麻烦帮我|麻烦你|麻烦|劳驾)/, '')
    .replace(locationPattern, '');
  const forward = line.match(/^(?:打开|启动)(?:一下)?(.+?)(?:一下|吧|谢谢|就好|就行)?$/);
  const reverse = line.match(/^(?:把|将)?(.+?)(?:打开|启动)(?:一下|吧|谢谢|就好|就行)?$/);
  let target = forward?.[1] || reverse?.[1];
  if (!target) return null;
  target = target.replace(locationPattern, '').replace(/(?:应用程序|应用|app|程序)$/, '');
  return aliases.get(target) || null;
}

// Read-only questions are deliberately separate from imperative actions.
// In particular “静音了吗” must never select the mute operation.
function statusIntent(line) {
  const query = line.replace(/\?+$/, '').replace(/^(?:请问|告诉我|查看|查询|看看|看一下|查一下|检查|列出)(?:一下)?/, '')
    .replace(/^(?:现在|目前|当前)(?=mac|电脑|苹果电脑)/,'').replace(hostPrefix, '').replace(/^(?:现在|目前|当前)的?/, '');
  if (/^(?:(?:系统)?(?:输出)?音量(?:现在|目前)?(?:是?多少|多大|大小|状态|是多少了)?|(?:是否|有没有|是不是|有没)静音(?:了)?|静音(?:了吗|了没|了没有|吗|状态))$/.test(query))
    return {kind:'soundStatus'};
  if (/^(?:(?:正在|在)?(?:运行|打开)(?:了|着|的)?(?:哪些|什么)(?:常用)?(?:应用程序|应用|软件|程序|app)|(?:正在|在)?(?:运行|打开)(?:着)?的(?:常用)?(?:应用程序|应用|软件|程序|app)|(?:有)?哪些(?:应用程序|应用|软件|程序|app)(?:正在|在)(?:运行|打开)|(?:常用)?(?:应用|软件|程序|app)运行状态)$/.test(query))
    return {kind:'appsStatus'};
  if (/^(?:前台(?:应用|软件|程序|app)?(?:是(?:什么|哪个)(?:应用|软件|程序|app)?)?|(?:什么|哪个)(?:应用|软件|程序|app)在前台)$/.test(query))
    return {kind:'frontStatus'};
  const running = query.match(/^(.+?)(?:(?:是否|有没有|是不是)?(?:正在|在)运行|(?:是否|有没有|是不是)打开|运行了|打开了|在前台|运行状态)(?:吗|没有|没)?$/);
  const app = running && aliases.get(running[1]);
  return app ? {kind:'appStatus',app} : null;
}

function interaction(line) {
  if (line.length>256) return null;
  const command=line.replace(hostPrefix,'');
  const query=statusIntent(command);
  if (query) return query;
  const forward=command.match(/^(隐藏|显示|取消隐藏)(?:一下)?(.+)$/);
  const reverse=command.match(/^(?:把|将)?(.+?)(隐藏|显示|取消隐藏)(?:起来)?$/);
  if (forward || reverse) {
    const name=(forward?.[2]||reverse[1]).replace(hostPrefix,'').replace(/(?:应用程序|应用|app|程序)$/,'');
    const app=aliases.get(name);
    return app ? {kind:(forward?.[1]||reverse[2])==='隐藏'?'hide':'show',app} : null;
  }
  const nav=command.match(/^(?:在|把|将)?(safari(?:浏览器)?|苹果浏览器|chrome(?:浏览器)?|谷歌浏览器)(?:里|中|的)?(?:切换到?|切到|转到)?([上下])一?个?(?:标签页?|选项卡|tab)$/);
  if (nav) return {kind:'tab', app:aliases.get(nav[1]), verb:nav[2]==='下'?'next':'previous'};
  if (/^(?:刷新(?:一下)?(?:chrome(?:浏览器)?|谷歌浏览器)(?:的)?(?:当前)?(?:网页|页面|标签页)?|(?:在)?(?:chrome(?:浏览器)?|谷歌浏览器)(?:里|中)?刷新(?:一下)?(?:当前)?(?:网页|页面|标签页)?)$/.test(command))
    return {kind:'reload',app:aliases.get('chrome')};
  return null;
}

const media = '(?:音乐|applemusic|苹果音乐|音乐播放器)';
const quick = '(?:quicktime(?:player|播放器)?)';
const number = '([0-9零一二三四五六七八九十百两]+)';
const absoluteVolume = new RegExp(`^(?:把|将)?(?:系统)?(?:声音|音量)(?:设置为|设为|调到|调成|调至)(?:百分之)?${number}%?$`);
const relativeVolume = new RegExp(`^(?:把|将)?(?:系统)?(?:声音|音量)(调高|调低|增大|减小|提高|降低)(?:一点|一些|(?:百分之)?${number}%?)?$`);
const verbs = [['play','(?:播放|继续播放|恢复播放)'],['pause','(?:暂停|暂停播放)'],['next','(?:下一首|切到下一首|切换到下一首)'],['previous','(?:上一首|切到上一首|切换到上一首)']];
const playback = [];
for (const [verb, pattern] of verbs) {
  playback.push([new RegExp(`^(?:(?:把|将)?${media}${pattern}|${pattern}${media})$`), 'music', verb]);
  if (verb === 'next' || verb === 'previous')
    playback.push([new RegExp(`^${pattern}$`), 'music', verb]);
  else
    playback.push([new RegExp(`^(?:(?:把|将)?${quick}${pattern}|${pattern}${quick})$`), 'quicktime', verb]);
}

export function parseMacIntent(text) {
  const app = parseApp(text);
  if (app) return {kind:'open', app};
  if (typeof text !== 'string' || text.length > 4000 || /[\p{Cf}\x00-\x08\x0b-\x1f\x7f]/u.test(text)) return null;
  const raw = text.trim().replace(/^(?:贾维斯|jarvis)[,，:：]?\s*/i,'')
    .replace(/^(?:请帮我|请帮忙|请(?!问)|帮我|帮忙|麻烦你帮我|麻烦帮我|麻烦你|麻烦|劳驾)\s*/,'')
    .replace(/^(?:在\s*)?(?:我(?:的)?|家里(?:的)?)?\s*(?:Mac\s*(?:mini)?|苹果电脑|电脑)\s*(?:上|里)(?:的)?\s*/i,'');
  const note = raw.match(/^(?:(?:新建|添加|记)(?:一条|一个)?备忘录|(?:在)?备忘录(?:里|中)?(?:新建|添加|记下|记录)(?:一条)?)(?:\s*[：:]\s*|\s*内容(?:是|为)\s*)([\s\S]+)$/);
  if (note) return {kind:'note', content:note[1].trim()};
  if (/[\r\n\t]/.test(raw)) return null;
  const browsing = raw.match(/^(?:用|使用|在)?\s*(?:Safari(?:\s*浏览器)?|苹果浏览器)(?:里|中)?\s*(打开|访问|搜索|搜一下|搜)\s*[：:]?\s*(.+)$/i);
  if (browsing) return {
    kind:['打开','访问'].includes(browsing[1]) ? 'website' : 'search',
    payload:browsing[2].trim()
  };
  const line = raw.normalize('NFKC').toLowerCase().replace(/ +/g,'').replace(/[。!]+$/,'').replace(/(?:一下|吧|谢谢|就好|就行)$/,'');
  for (const [pattern, kind, verb] of playback) {
    if (pattern.test(line)) return {kind, verb};
  }
  if (/^(?:(?:把|将)?(?:系统)?(?:声音|音量)(?:设为|设置为|调成|调到)?|开启)?静音$/.test(line)) return {kind:'mute', muted:true};
  if (/^(?:取消|关闭|解除)静音$/.test(line)) return {kind:'mute', muted:false};
  const volume = line.match(absoluteVolume);
  if (volume) return {kind:'volume', amount:volume[1]};
  const relative = line.match(relativeVolume);
  if (relative) return {kind:'relative', amount:relative[2], up:['调高','增大','提高'].includes(relative[1])};
  return interaction(line);
}

export function isMacCommand(text) {
  return parseMacIntent(text) !== null;
}
