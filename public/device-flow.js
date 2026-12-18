// Shared routing only. The host re-parses the original request, renders the
// exact actions, and checks each device again before applying anything.
import {parseMacIntent} from './mac-intent.js'
import {parseAndroidTask} from './android-tasks.js'

const mac=/(?:mac(?: *mini)?(?![a-z0-9])|苹果电脑|电脑)/i
const android=/(?:安卓|android)(?: *虚拟手机| *手机| *虚拟机| *模拟器)?/i
const elsewhere=/mac *book|i?pad\b|iphone|平板|本机|本设备|当前设备|(?:^|用|让|在|我的)手机/i
const prose=/教程|怎么做|怎么用|如何|为什么|解释|举例|怎么才能|帮我写|开发|调试|代码|脚本|项目|服务器|工作区|工作台|排查|修复|日志|翻译|总结|备忘录[：:]|(?:添加|新建|记下|记录).*备忘录|备忘录.*(?:记下|新建|记录)|搜索|搜一下|网址|https?:|域名|快捷指令|设置提醒|定时|分钟后|小时后|如果|不要|先别|禁止|不能|不用|无需|不想|别再|别把|不要再|假设|示例|命令行|终端|['"「」“”`<>$\\]|[\p{Cc}\p{Cf}]/iu
const separate=/\s*(?:[，,。；;]?\s*(?:然后再?|接(?:着|下来)|随后|之后再?|并且|同时|顺便|再帮我)|[，,；;]\s*再?|再(?=让|在|用|把|将|查询|检查|打开|启动|切换|隐藏|显示|回到|返回|暂停|播放|查看|调|向|上滑|下滑))\s*/
const activity=/开启|启动|打开|隐藏|显示|运行|应用|前台|音量|声音|静音|标签页|选项卡|刷新|调大|调小|放大|调高|调低|暂停|播放|上一首|下一首|上滑|下滑|滑动|桌面|返回|退回|后退|回到|最近任务|开机|唤醒|状态|米家|灯光|在线|安装|连接|音乐|微信|浏览器|Safari|Chrome/i
const restricted=/锁屏|门禁|开门|单元门|门锁|解锁|密码|验证码|登录|密钥|支付|付款|提交|订单|加购|转账|发送|删除|卸载|清空|授权|关闭电脑|关机|重启|还原|抹掉|格式化|点按|坐标|输入文字|输入框|切换账号|截屏|截图|录音|录屏|token|sudo|shell|exec/i
const tidy=s=>s.trim().replace(/^(?:(?:贾维斯|jarvis)[，,:： ]*)?(?:麻烦你?帮我|请帮我|麻烦你?|请|帮我|给我|我想要?)?\s*(?:先|再)?\s*/i,'').replace(/[！!。]+$/,'').trim()
const capability=/^(?:贾维斯[,，]?)?(?:请问|现在|目前)?(?:你|临时(?:会话|对话))?(?:现在|目前)?(?:(?:能|可以|能够|是否可以|能否|能不能|可不可以|有没有权限|有权限|支持|怎么)(?:直接|同时|远程|操作|对)?(?:控制|操作|操控|管理|使用)(?:哪些|什么|我的|家里|这台|的|设备|和|及|、|跟|安卓|android|虚拟手机|手机|macmini|mac|电脑|苹果电脑|吗|呢|了|app|应用|软件|功能)*|(?:设备|控制|设备控制|安卓|macmini|mac|电脑)(?:能力|权限|操作权限|控制权限|控制指令|指令|控制帮助)|(?:控制|操作|操控)(?:安卓(?:手机)?|mac(?:mini)?|电脑)(?:(?:和|及|、|跟)(?:安卓(?:手机)?|mac(?:mini)?|电脑))?)$/

export function deviceHelp(text){
  return typeof text==='string'&&text.length<=100&&capability.test(text.toLowerCase().replace(/\s+/g,'').replace(/[?？!！。]+$/,''))
}

function identify(part,previous){
  const macMatch=mac.test(part),phoneMatch=android.test(part)
  if(macMatch&&phoneMatch)return null
  const target=macMatch?'mac':phoneMatch?'android':previous
  if(!target)return null
  let body=tidy(part)
  if(macMatch||phoneMatch){
    const pattern=target==='mac'?mac:android
    body=body.replace(new RegExp('(?:让|在|控制|用|把|将)? *(?:我家的?|家里的?|我的|这台)? *'+pattern.source+' *(?:上(?!滑|一首|调)|里|中)?的? *[,，:：]? *','i'),'')
  }
  body=tidy(body)
  if(!body)return null
  const command=target==='android'?'让安卓手机'+body:body
  const intent=target==='android'?parseAndroidTask(command):parseMacIntent(command)
  return {target,body,command,intent}
}

// A word inside a note, a browser search or a project question must not turn
// the payload into a second device operation.
export function deviceRequest(text,selection='auto'){
  if(typeof text!=='string'||!['auto','mac','android'].includes(selection)||text.length>320||
     !text.trim()||elsewhere.test(text)||prose.test(text))return null
  const input=tidy(text)
  if(!activity.test(input))return null
  const selected=selection!=='auto'?selection:null
  // A joint status check is two read-only operations with no inferred taps.
  const together=input.replace(/\s+/g,'').match(/^(?:查看|查询|检查|看看|看一下|查一下)?(?:一下)?(Mac(?:mini)?|电脑|安卓(?:虚拟手机|手机)?)(?:和|跟|与|及|、)(Mac(?:mini)?|电脑|安卓(?:虚拟手机|手机)?)(?:现在|目前|当前|的)?(?:运行状态|状态|有哪些应用)[?？]?$/i)
  if(together&&mac.test(together[1])!==mac.test(together[2])){
    if(selected)return {error:'请切换到「自动」后再同时查看两台设备。'}
    return {steps:together.slice(1).map(name=>identify(mac.test(name)?'让 Mac mini 查看正在运行的应用':'让安卓手机查看运行状态'))}
  }
  const parts=input.split(separate)
  if(!selected&&!mac.test(input)&&!android.test(input))return null
  if(parts.length===1){
    // Existing single-device commands have their own confirmation and
    // application routing, especially for lights and local iOS shortcuts.
    if(restricted.test(input)||/灯|空调|摄像|风扇|窗帘|插座|净化器|商品|购买/.test(input))return null
    if(!selected&&!/^(?:让|在|控制|用|把|将|打开|启动|查看|查询|检查|看看|查一下|显示|隐藏|刷新|调低|调高|调大|调小|帮忙|我家|我的|这台|家里|安卓|电脑|苹果电脑|mac|android)/i.test(input))return null
    if(/怎么|为什么|支持|能用吗|区别|哪个好|要多少钱|贵吗|有什么用|报错|写个|优化|测试|编写/.test(input))return null
  }
  const steps=[]
  let target=selected
  for(const part of parts){
    const step=identify(part,target)
    if(!step||selected&&step.target!==selected||restricted.test(part)||parts.length>4){
      return parts.length>1||selected&&step?{error:'请核对设备与操作。一次最多执行 4 步，跨设备时请选择「自动」。'}:null
    }
    steps.push(step)
    target=step.target
  }
  return {steps}
}
