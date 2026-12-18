// Final dictation only. This path never starts a job, calls a control service
// or supplies project paths, history, tools or a model chosen by a client.
const literal = /[\\/\x00-\x1f\x7f$@|`{}<>]|&&|[\p{Cf}\p{Cs}]|https?[:：]|www\.|[\w-]+\.[a-z]{2,}\b|密码|密钥|口令|验证码|配对码|安全码|动态码|私钥|令牌|凭证|身份证|银行卡|账号|(?:api[ _-]?key|password|passwd|bearer|token|secret|auth(?:orization)?[:=])|[a-z0-9_+=-]{20,}|(?:\d[\s-]*){7}/iu
// A quoted phrase, note, command, or search string is itself the payload.
// Don't apply even the local spelling rules to one of these.
const verbatim = /[「“『"]|逐字|原样|照抄|不要(?:总结|精简|润色|纠错)|备忘录|搜索|快捷指令|(?:Safari|浏览器)\s*(?:访问|搜)|\b(?:sudo|bash|zsh|git|npm|pnpm|yarn|curl|ssh|python3?|node|rm)\s+[-\w]/iu
const explicit = /(?:开|关)(?:启|闭|灯|掉|上|机|门|锁|一下)|打开|[关开].*灯|灯.*[关开]|点亮|熄灭|启动|退出|暂停|播放|音量|静音|下一首|上一首|导航|搜索|备忘录|快捷指令|摄像头|下单|付款|转账|支付|删除|清空|授权|撤销|卸载|发送|发布|上传|执行命令|连上|转发|重启|拨打|发给|复制|粘贴|提交|安装|同步到/
const english = /[a-zA-Z][a-zA-Z0-9_-]*/g
const numbers = /(?:[+−负-]\s*)?(?:\d+(?:[.:~-]\d+)*|[零〇一二三四五六七八九十百千万亿两]+(?:点[零〇一二三四五六七八九]+)?)(?:\s*(?:%|毫秒|秒|分钟|分|小时|时|点|天|周|月|年|次|个|元|块|度|台|毫米|厘米|公里|米|公斤|千克|克|毫升|升))?/gu
const sensitive = /不是|不要|不用|不可|没有|禁止|取消|不能|不|没|无|别|勿|未|否|只|如果|除非|才|先|再|必须|只有|否则|直到|之前|之后|前|后|上|下|左|右|内|外|东|南|西|北|增|减|大|小|高|低|开|关|启|停|清除|移除|重置|覆盖|创建|新建|保存|修改|更改|部署|导入|导出|安装|发给|连接|断开|下载|运行|执行|支付|买|卖|写入|同意|允许|拒绝|批准|确认|安卓|米家|电脑|手机|平板|主卧|次卧|阳台|客厅|灯|台灯|空调|风扇|摄像|门|锁|贾维斯|工作台|工作区/g
const conditions = /今天|明天|昨天|后天|周日|周天|早上|晚上|中午|凌晨|现在|立即|超过|低于|至少|最多|等于|小于|大于|仅|除了|而非|或|同时|本地|远程|修复|诊断|检查|同步|刷新|恢复|还原|控制|迁移|跳过|移到|移动|替换|重命名|保留|清理|加密|解密|发出|重装|借出|归还|亮|暗/g
const asks = /[?？]|什么|谁|哪|为何|为什么|如何|怎么|多少|多久|几个|吗|呢|能否|是否|可不可以|能不能/
const answer = /^(?:好的|可以的|当然|抱歉|建议你|请先|我(?:已|会|来|将|不能|无法)|以下|答[:：]|整理|精简|草稿|原文)|已(?:经)?(?:完成|执行|提交|修复|启动|关闭|打开)|\x60|[{}<>]/

// Only a single, plausible homophone and only a unique, complete registered
// name. A matching path or an approximate substring is not sufficient.
const sounds = ['贾假甲家','维为威唯','斯思丝','印映应','实石时','现线限','计记技','设社',
  '品频','件建健','型形','图途','项像象','目木','量亮','化画','站战','智制志','网往','工公','作做','金今斤','视市式','辑集级']
function near(a,b){
  if(a.length!==b.length||a.length<4||a.length>48)return false
  let changed=false
  for(let i=0;i<a.length;i++){
    if(a[i]===b[i])continue
    if(changed||!sounds.some(group=>group.includes(a[i])&&group.includes(b[i])))return false
    changed=true
  }
  return changed
}
function correctNames(text,names){
  return text.replace(/[\p{Script=Han}a-zA-Z0-9_-]{4,64}(?=项目|目录|工作区)/gu,part=>{
    if(names.some(name=>part.endsWith(name)))return part
    const hits=names.filter(name=>near(part.slice(-name.length),name))
    return hits.length===1?part.slice(0,-hits[0].length)+hits[0]:part
  })
}
function cleanup(text,names){
  // No global numeral conversion or guessing of a device's actual name.
  const printing=names.map(name=>name.match(/3d打印/i)?.[0]).find(Boolean)||'3D打印'
  const line=text.replace(/(^|[，。！？,!?])\s*(?:嗯+|呃+|啊+|那个那个)[，,\s]+/g,'$1')
    .replace(/(帮我|请问|我想|然后|就是)[，,\s]*\1/g,'$1')
    .replace(/(?:贾维思|贾威斯|假为斯|甲维斯|假维斯|加维斯|贾维丝|贾维是)(?=[、，,:：。!！\s]|项目|帮我|请|的|首页|工作|$)/g,'贾维斯')
    .replace(/(?<![\d零〇一二三四五六七八九十百千万亿两])(?:3|３|三)\s*(?:[dDＤｄ]|迪|滴|地)\s*打[印应映]/gu,printing)
    .replace(/工[作做][曲区去](?=里|的|为什么|怎么|没|不|看|找|显示|刷新|同步|更新|项目|[，,。!！?？\s]|$)/g,'工作区')
    .replace(/工[作做][抬台臺](?=里|的|为什么|怎么|没|不|看|找|显示|刷新|同步|更新|项目|[，,。!！?？\s]|$)/g,'工作台')
    .replace(/安[桌卓](?=手机|平板|模拟器|虚拟机|的米[加家]|米[加家]|系统)/g,'安卓')
    .replace(/(打开|进入|启动|用|在|安卓的?)米加(?=里|上|中|的|去|[，,。!！?？]|[开关]|$)/g,'$1米家')
    .replace(/主握(?=(?:的|里|阳台|床头|顶|吸顶|壁|筒){0,3}(?:灯|空调|窗帘|摄像头))/g,'主卧')
    .replace(/(?:扣戴克斯|扣德克斯|科德克斯|code\s+x)(?=项目|工作|里|的|会话|任务|中|上)/ig,'Codex')
    .replace(/(?:麦克迷你|mac\s*迷你)(?=上|里|的|电脑|[，,。!！?？]|$)/ig,'Mac mini')
    .replace(/(?:爱派德|艾派德)(?=上|里|端|的|平板|[，,。!！?？]|$)/g,'iPad')
    .replace(/(?:爱疯|爱风)(?=上|里|端|手机)/g,'iPhone')
    .trim()
  return correctNames(line||text,names)
}
// 一下 in a polite request is optional. Keep counts in phrases like 闪一下.
const protectedText=text=>text.normalize('NFKC').replace(/(看|检查|查|确认|问|了解|帮我)一下/gu,'$1')
const same=(a,b,re)=>JSON.stringify(a.match(re))===JSON.stringify(b.match(re))
const values=text=>(text.match(numbers)||[]).map(value=>value.replace(/\s+/gu,'')).join('|')
const normalized=s=>s.normalize('NFKC').replace(/(?:嗯+|呃+|那个那个|请问|一下|就是说|就是|我想问问?|我想知道|能告诉我吗|麻烦你)|[\s，,。!！?？、…:：；;]/gu,'')
function safeDraft(before,after,names){
  if(!after||after.length>4000||literal.test(after.normalize('NFKC'))||verbatim.test(after)||answer.test(after)||explicit.test(after))return false
  const source=protectedText(before),target=protectedText(after)
  if(asks.test(before)!==asks.test(after)||!same(source,target,english)||!same(source,target,sensitive)||
    values(source)!==values(target)||!same(source,target,conditions))return false
  if(names.some(n=>before.includes(n)!==after.includes(n)))return false
  // Shorten or correct spelling, never accept a novel sentence. Measure
  // ordered overlap, not just the presence of the same bag of characters.
  const from=normalized(before),to=normalized(after)
  if(!to||to.length<from.length*0.5||to.length>from.length+2)return false
  let position=0,edits=0
  for(let i=0;i<to.length;i++){
    if(to[i]===from[position]){position++;continue}
    // A substitution followed by a matching character is a likely typo.
    if(position<from.length&&to[i+1]===from[position+1]){position++;edits++;continue}
    const found=from.indexOf(to[i],position)
    if(found===-1)edits++
    else position=found+1
  }
  return edits<=Math.min(5,Math.floor(to.length/6))
}

export async function speechDraft({text,projects=[],assistant,device,timeoutMs=8000}){
  if(typeof text!=='string'||!text.trim()||text.length>4000)
    throw Object.assign(Error('请提供 1 到 4000 字的语音原文。'),{status:400})
  text=text.trim()
  if(literal.test(text.normalize('NFKC'))||verbatim.test(text))return {text,method:'original'}
  const names=[...new Set(projects.map(p=>p?.name).filter(name=>typeof name==='string'&&name.length>=2&&name.length<=48&&!literal.test(name)))]
  const cleaned=cleanup(text,names)
  const local=names.some(n=>text.includes(n)&&!cleaned.includes(n))?text:cleaned
  const fallback={text:local,method:local===text?'original':'local'}
  if(!assistant?.reply||local.length<6||explicit.test(local)||explicit.test(text)||literal.test(local))return fallback
  // Use the existing ephemeral, read-only, tool-free assistant, never Jobs.
  // Keep a single request per device, independent of normal chat. A timeout
  // may cancel this stream but must never cancel an unrelated question.
  const key='dictation:'+device
  let timer
  try{
    const response=await Promise.race([
      assistant.reply({mode:'summary',text:local},key),
      new Promise(resolve=>{timer=setTimeout(()=>{resolve(null);try{assistant.cancel?.(key)}catch{}},timeoutMs)})
    ])
    const draft=typeof response?.text==='string'?response.text.trim():''
    return draft!==local&&safeDraft(local,draft,names)?{text:draft,method:'model'}:fallback
  }catch{return fallback}
  finally{clearTimeout(timer)}
}
