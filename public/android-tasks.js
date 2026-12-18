// Shared by the temporary chat router and the local service. A client can
// suggest a route, never a package, action, control identifier or tap location.
import {isMacCommand} from './mac-intent.js'
const names=new Map([
  ['淘宝','taobao'],['小红书','xhs'],['米家','mihome'],['亲邻开门','qinlin'],
  ['淘宝闪购','eleme'],['饿了么','eleme']
])
export const androidAppName=id=>[...names].find(([,code])=>code===id)?.[0]
const polite=/^(?:(?:贾维斯|jarvis)[,:]? *)?(?:(?:麻烦你?帮我|请帮我|请帮忙|帮我|帮忙|麻烦你|麻烦|给我|我想要|我想|我要|请) *)?/i
const android=/^(?:让|在|用|控制)? *(?:安卓|android) *(?:虚拟手机|手机|虚拟机|模拟器)? *(?:上(?!滑)|里|中)?的? *[,:]? */i
const unsafe=/下单|付款|支付|结算|转账|开门|门禁|门锁|解锁|验证码|密码|口令|身份证|收货|手机号码?|地址|联系人|登录|授权|同意|确认订单|免密|发给|发送|上传|截图|录像|录制|对讲|麦克风|分享|转发|删除|卸载|取消订单|(?:\d[ .-]*){7}|(?:https?|www)\b|password|token/i
const compound=/然后|接着|(?:再|并)(?:去|帮|开|关|把|将|给|登|买|点|搜|查看|打开|启动)|并且|同时|如果|不要|别帮|所有|全部|每个|每台|一键/
const appName=app=>app==='eleme'?'淘宝闪购':'淘宝'
const launch=(app,name)=>({op:'launch',app,label:'打开'+name})
const help=message=>({op:'help',message})
const single=()=>help('请一次只指定一个设备或一件商品。登录、门禁、下单和付款请在手机上亲自操作。')
const deviceHelp=()=>help('请写明米家里的一台设备及动作，例如“关掉客厅灯”或“查看门口摄像头”。')
const shoppingHelp=()=>help('请说明要找的商品或餐品，例如“在淘宝搜索牛奶”或“点一份牛肉面”。下单和付款请亲自完成。')

// System navigation requires a named Android device. Bare "返回" or "上滑"
// must never move a different screen while the user is talking to the agent.
function handset(line,explicit){
  let body=line.replace(/ +/g,'')
  const target=body.match(/^(查看|检查|查询|看看|看一下|看下|启动|唤醒|开启)(?:一下)?(?:安卓|android)(?:虚拟手机|手机|虚拟机|模拟器)?(?:上|里|中)?的?(.*)$/i)
  if(target)body=target[1]+target[2]
  else if(!explicit)return null
  if(/^(?:开机|启动|唤醒|开启)(?:一下)?$/.test(body))return {op:'start',label:'启动安卓虚拟手机'}
  if(/^(?:回到|返回|回|切回|切换到)(?:安卓|手机|系统)?(?:桌面|主屏幕|主屏)$/.test(body)||/^(?:按|按下)主页键$/.test(body))
    return {op:'key',key:'home',label:'回到安卓桌面'}
  if(/^(?:返回(?:一下|上一级|上一页|上一步)?|回到上一页|后退(?:一步)?|(?:按|按下)返回键)$/.test(body))
    return {op:'key',key:'back',label:'返回上一级'}
  if(/^(?:打开|查看|显示|进入|调出|切换到)?(?:最近任务|最近应用|多任务)(?:界面|列表)?$/.test(body))
    return {op:'key',key:'recent',label:'显示最近任务'}
  const swipe=body.match(/^(?:屏幕|页面)?(?:向|往)?([上下])滑(?:动)?(?:一下|一次)?$/)
  if(swipe)return {op:'swipe',direction:swipe[1]==='上'?'up':'down',label:'在当前页面向'+swipe[1]+'滑动一次'}

  // Only read-only requests accept a question suffix. Querying an application
  // reports package availability, without launching it or asking for its data.
  const query=body.replace(/\?$/,'').replace(/^(?:查看|检查|查询|看看|看一下|看下)(?:一下)?/,'')
  const state=/^(?:现在|当前)?(?:是什么|运行|开机|启动|在线|连接)?状态$/.test(query)||
    /^(?:是否|有没有|正在|还在|现在)?(?:在运行|运行中|运行|开机|启动|在线|就绪)(?:了|着)?(?:吗|没|没有)?$/.test(query)
  const apps=/^(?:(?:已?安装的?|可用的?)?(?:常用)?(?:应用|软件|app)(?:列表|安装情况|有哪些)?|(?:安装了?|装了?|有)(?:哪些|什么)(?:常用)?(?:应用|软件|app))$/i.test(query)
  if(state||apps||target&&!query)
    return {op:'status',label:'查询安卓运行状态和常用应用'}
  const before=query.match(/^(?:是否|有没有|有无|已经|已)?(?:安装|装)了?(.+?)(?:吗|没|没有)?$/)
  const after=query.match(/^(.+?)(?:有没有|是否|已经|已)?(?:安装|装)了?(?:吗|没|没有)?$/)
  const report=query.match(/^(.+?)的?安装(?:情况|状态)$/)
  const name=(before||after||report)?.[1].replace(/(?:app|应用)$/i,'')
  if(name&&names.has(name)&&(report||/是否|有没有|有无|已|了|吗|没/.test(query)||query!==body))
    return {op:'status',app:names.get(name),label:'检查'+name+'是否已安装'}
  return null
}

function shop(line){
  const explicit=line.match(/^(?:打开|进入|去|上|在|到|用|通过)? *(淘宝闪购|饿了么|淘宝) *(?:app|应用)? *(?:上|里|中)? *[,去]? *(?:帮我|给我)? *(.*)$/i)
  let app=explicit?names.get(explicit[1]):null
  const rest=explicit?explicit[2]:line
  if(explicit&&/^(?:把|将)?当前商品加入购物车$/.test(rest))
    return {op:'cart',app,text:'加入购物车',label:'在'+appName(app)+'尝试将前台当前商品加入购物车'}
  const order=rest.match(/^(?:点|订|叫|买)(?:个|份|一份|一个)?外卖(?:吃|点|要|买)? *(.*)$/)
  const food=rest.match(/^(?:点|订|叫) *(?:一份|份|一杯|杯|一碗|碗|一单|一顿) *(.*)$/)
  const buy=rest.match(/^(?:购买|买下|买) *(?:一个|个)? *(.*)$/)
  const find=explicit&&rest.match(/^(?:搜索一下|搜一下|搜一搜|搜索|搜|找一下|找找|查找|找|点一下|点个|点|叫|订) *(.*)$/)
  if(!order&&!food&&!buy&&!find){
    return explicit&&/^(?:把|将|下单|付款|支付|结算|登录|加购|给我|帮我)/.test(rest)?single():null
  }
  if(!app)app=order||food?'eleme':'taobao'
  if(order&&app==='taobao')app='eleme'
  const text=(order||food||buy||find)[1].trim()
  if((order&&!text)||(buy&&/^(?:点)?东西$/.test(text)))return launch(app,appName(app))
  if(!text||!/^[\p{Script=Han}a-zA-Z0-9 .-]{1,60}$/u.test(text)||!/[a-zA-Z0-9\p{Script=Han}]/u.test(text)
    ||unsafe.test(text)||compound.test(text)||/加入购物车|加购|股票|基金|保险|理财|车险|(?:美团|京东|拼多多|小红书|米家|淘宝|饿了么)(?:上|里|点|买|搜)|^(?:哪|什么|怎么|啥|还是|不|一?套?房|一?辆?车$)|(?:\w+\.)+[a-z]{2,}/i.test(text))
    return shoppingHelp()
  return {op:'search',app,text,label:'在'+appName(app)+'搜索“'+text+'”'}
}

function home(line,explicit){
  const prefix=line.match(/^(?:打开|进入|启动|去|在|用|通过|让)?米家(?:app|应用)?(?:上|里|中)?的?[,去]?(?:帮我|给我)?/i)
  let body=prefix?line.slice(prefix[0].length):line
  if(/^打开米家/.test(line)&&/^(?!开|关|把|将|查看|检查|看|去).+灯$/.test(body))
    body='打开'+body
  const preferred=result=>!line.includes('米家')&&!explicit?{...result,implicitHome:true}:result
  if(/^(?:查看|检查|查询|看看|看下|看一下)(?:米家(?:的)?)?(?:设备|灯光)?(?:状态)?$/.test(body)&&/米家|灯光状态/.test(line))
    return preferred({op:'read',app:'mihome',label:'查看米家当前页面的设备状态'})
  const camera=body.match(/^(?:打开|查看|检查|查询|看看|看下|看一下|看一看|看)(?:一下|下)?(?:米家的?)?(.{0,24}?)(摄像头|摄像机|监控)(?:的?(?:画面|内容|实时画面|预览|状态))?$/)
  if(camera){
    const name=camera[1].replace(/的$/,'')
    if(!/^[\p{Script=Han}a-zA-Z0-9]{1,14}$/u.test(name)||unsafe.test(name)||compound.test(name)
      ||/和|或|与|也|并|开关|摄像|监控|各种|哪个|这个|那个|^家里$|别人|电脑|手机|平板|邻居|iPhone|Mac|iPad/i.test(name))return deviceHelp()
    const text=name+camera[2]
    return {op:'camera',app:'mihome',text,label:'在米家查看'+text}
  }
  const direct=body.match(/^(打开|开启|点亮|开|关闭|关掉|关上|熄灭|关)(?:一下|了|下(?=主卧|次卧|卧室|客厅|厨房|书房|餐厅|阳台|玄关))?(.{0,28}?(?:灯|风扇|空调|空气净化器))$/)
  const reverse=body.match(/^(?:把|将)?(.{0,28}?(?:灯|风扇|空调|空气净化器))[,]?(打开|开启|点亮|开一下|关闭|关掉|关上|熄灭|关一下|关了|关|开)$/)
  if(reverse&&reverse[2]==='关了'&&!/^(?:把|将)/.test(body))return null
  if(direct||reverse){
    const verb=direct?direct[1]:reverse[2]
    // Remove only spoken room separators. Never shorten the requested
    // device to a substring (卧室吸顶灯 and 吸顶灯 can be different lights).
    const text=(direct?direct[2]:reverse[1]).replace(/^米家(?:里|中)?的?/,'').replace(/^(?:我家|家里)的?/,'')
      .replace(/(主卧|次卧|卧室|客厅|书房|餐厅|厨房|阳台|玄关|卫生间|走廊|房间)的/g,'$1')
      .replace(/的(灯|风扇|空调|空气净化器)$/,'$1')
    if(!/^[\p{Script=Han}a-zA-Z0-9]{1,14}(?:灯|风扇|空调|空气净化器)$/u.test(text)
      ||/把|将|提醒|一会|今晚|今早|早上|晚上|搜|记录|备忘录|如果|后天|定时|执行|示例|翻译|写一|告诉|取消/.test(text)
      ||unsafe.test(text)||compound.test(text)||/^(?:开|关|别|不|这|那|每|全|所|有|给我|帮我|把|将|请|先|没|已)|和|与|或|并|再|及|一起|小红书|亲邻|淘宝|摄像|监控|灯.*灯|打开|关闭|关掉|所有|全屋|整屋|整套|全部|全家|一切|一组|灯组|都|别|不要|不必|不想|不许|不用|禁止|千万|假如|定时|分钟|稍后|等会|明天|小时|之后|以前|时候|帮我|麻烦|取消|手机|电脑|安卓|iPhone|Mac|iPad/i.test(text))
      return preferred(deviceHelp())
    const desired=/开|点亮/.test(verb)?'on':'off'
    return preferred({op:'lamp',app:'mihome',text,desired,label:'在米家'+(desired==='on'?'打开':'关闭')+text})
  }
  if(/^(?:打开|检查|查看|看看|看一下).*(?:摄像头|摄像机|监控)/.test(body))
    return help('可以定位米家里一个名称明确的摄像头。请在安卓屏幕中亲自核对画面。')
  if(prefix&&/^(?:打开|关闭|开启|关掉|查看|检查|开|关|点亮|熄灭|把|将|看看|登录)/.test(body))return deviceHelp()
  if(/^(?:查看|检查|打开|看看|看一下|关闭|关掉|开|关)(?:.*灯|亲邻开门)/.test(body)&&
    (unsafe.test(body)||compound.test(body)))return single()
  return null
}

export function parseAndroidTask(text){
  if(typeof text!=='string'||!text||text.length>180||/[\p{Cc}\p{Cf}\p{Cs}\p{Zl}\p{Zp}]/u.test(text))return null
  // A search term or note body may itself look like an appliance command.
  if(isMacCommand(text))return null
  let line=text.normalize('NFKC').trim().replace(/[。!]+$/,'').replace(polite,'')
  const explicit=android.test(line)
  if(explicit)line=line.replace(android,'').replace(polite,'')
  line=line.replace(/,? *谢谢$/,'').replace(/吧$/,'').trim()
  if(!line||/^(?:如果|不要|不是|别|禁止|假如|能否|不能)/.test(line))return null
  const navigation=handset(line,explicit)
  if(navigation)return navigation
  // A request to inspect a feed can only open the named camera. No video
  // analysis takes place in chat, even when asked whether someone is there.
  line=line.replace(/(摄像头|摄像机|监控)(?:的?画面)?[,]?(?:里|中)?(?:是否有人|有没有人|有人吗)\??$/,'$1')
  if(/\?|怎么|如何|为什么|能否|是否|有什么|吗$|呢$|能不能|可以吗|可不可以|多少钱|哪个好|哪家好/.test(line))return null
  const compact=line.replace(/ +/g,'')
  const open=compact.match(/^(?:打开|启动|进入)(?:一下)?(淘宝闪购|淘宝|小红书|米家|亲邻开门|饿了么)(?:app|应用)?(?:一下)?$/i)
  if(open){
    const intent=launch(names.get(open[1]),open[1]==='饿了么'?'淘宝闪购':open[1])
    return !explicit&&intent.app==='mihome'?{...intent,implicitHome:true}:intent
  }
  return shop(line)||home(compact,explicit)
}

// A named light is a home automation request. Cameras, whole-home scenes,
// Android controls and other appliances never share this capability.
export const isSingleLight=task=>task?.op==='lamp'&&task.app==='mihome'&&
  /灯$/.test(task.text)&&!/^电灯$/.test(task.text)&&['on','off'].includes(task.desired)
