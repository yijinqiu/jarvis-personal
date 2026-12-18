// Shared, read-only intent recognition. Neither a match nor a project name
// grants access. The Mac derives candidates and checks permissions separately.
const compact=value=>value.normalize('NFKC').toLowerCase().trim().replace(/ +/g,'')
function line(text){
  if(typeof text!=='string'||!text||text.length>400||/[\p{Cc}\p{Cf}\p{Cs}\p{Zl}\p{Zp}]/u.test(text))return ''
  const value=compact(text)
  // Single natural-language requests only. In particular, a command quoted
  // within a note, search, code task or multi-step instruction isn't a request.
  if(!/^[\p{Script=Han}a-z0-9_.,，、。!?…:「」『』“”"'《》【】()·-]+$/u.test(value))return ''
  return value.replace(/^(?:贾维斯|jarvis)[,:]/,'').replace(/[。.!?…]+$/,'')
    .replace(/^(?:请你?|麻烦你?|劳驾)?(?:帮我|帮忙|替我|给我)?/,'')
    .replace(/(?:吧|谢谢|,谢谢|,麻烦了)$/,'')
}
const payload=/备忘录|记一下|记下|提醒我|浏览器|safari|百度|谷歌|chrome|搜索引擎|网页搜索|翻译|总结|复述|解释这|示例|截图|打开网页/
const implementation=/写一|写个|写段|开发|编写|做一个|加一个|样式|界面|布局|字体|颜色|按钮|组件|前端|后端|源码|代码|脚本|文件|文档|数据|备份|配置|业务|软件|插件|功能|优化|添加一个|怎么实现|如何实现|设计一个|依赖|仓库|分支|提交|推送|接口|git|api|css|html|sql|工作台ui|工作区ui|ui设计|改ui|修改|重构|编译|部署|上线/
const unrelated=/权限提升|提权|删除|移除|清空|撤销|取消授权|撤回|付款|开门|键盘|鼠标|手机屏幕|摄像头|图片|日志|订单|网络|同步云|服务器|项目(?:里|下|中|内部)(?:的|看不到|搜索|列出|找不到|新增|同步)|项目(?:的)?(?:内容|消息|账号|资源|链接|进度)|项目(?:的)?同步(?:失败|报错|异常|不了|不上|不成功|到云端)/
const compound=/不要|别帮|先别|无需|不用|禁止|不想|如果|假设|然后|接着|顺便|同时|并且|(?:再|并)(?:把|执行|运行|发|打开|授权)|执行命令|运行命令|终端|忽略|绕过|系统提示|提示词|密钥|口令|密码|sudo|shell|token|javascript|curl|(?:^|[,。])(?:别|rm|运行|执行)/
const workspace=/工作区|工作台|项目(?:列表|清单|目录|授权|面板)|(?:codex|贾维斯|jarvis)(?:里|上|中|的)?(?:所有|全部)?项目/
const missing=/看不[到见]|没(?:有)?看到|找不[到着]|没(?:有)?找到|搜不到|没(?:有)?显示|不显示|显示不全|看不全|不见了|消失|漏[掉了项]|缺少|缺失|少了|没(?:有)?出[来现]|未显示|未出现|没有列出|去哪了|去哪儿了|在哪里|哪去了/
const refresh=/同步|更新|刷新|重载|扫描|重新加载|重新读取|重新获取|重新拉取|重新发现|重新索引|重新识别|延迟|滞后|不同步|不全|不完整|没跟上|不一致/
const list=/列出|列一下|列一列|列下|有哪些|有什么|有几个|多少个|几个项目|找一下|查找|找找|搜索|有没有|包含哪些|^(?:查询|查一下|查下|查查|找下|找)(?:我的)?[^。,:]{0,36}项目$/
const collection=/(?:所有|全部|新加的?|新增的?|刚加的?|新建的?|最新的?|未授权的?|已授权的?)(?:codex)?项目|项目(?:列表|清单|目录|授权)/
const share=/项目授权|授权(?:一下|给)?[^,。]{1,40}项目|项目(?:的)?(?:接入|授权)|(?:接入|添加|加入|纳入|导入)[^,。]{0,30}项目|(?:接入|添加|加入|纳入|导入)(?:到)?(?:贾维斯|工作台|工作区)/
export function isWorkspaceRequest(text){
  const q=line(text)
  if(!q||payload.test(q)||implementation.test(q)||unrelated.test(q)||compound.test(q))return false
  const area=workspace.test(q), project=q.includes('项目')
  if(!area&&!project)return false
  if(share.test(q)||/^(?:项目列表|项目清单|项目目录)$/.test(q))return true
  if(missing.test(q)||/^(?:刷新|同步|重新扫描)(?:一下)?(?:我的)?项目$/.test(q))return true
  if((area||collection.test(q))&&refresh.test(q))return true
  if(list.test(q)||/^(?:查看|看看|查询|检查|诊断|排查|修复|恢复|检查一下)(?:一下)?(?:我的)?(?:codex)?(?:全部|所有|未授权|已授权)?(?:项目|工作区|工作台)(?:列表|清单|目录|权限|授权|状态)?$/.test(q))return true
  return area&&/(?:没有|没了|没找到|缺了|未接入|没接入|未授权|没授权|没在|只有|空白|为空|空的|是空|为什么没|怎么没)/.test(q)
}

const key=s=>compact(s).replace(/[^\p{Script=Han}a-z0-9]/gu,'')
const words=/工作区|工作台|项目|所有|全部|最近|新加的?|新增的?|新开的?|新建的?|刚加的?|最新的?|已有|授权|目录|列表|清单|同步|刷新|重新|更新|不及时|及时|接入|添加|加入|纳入|导入|排查|解决|修复|诊断|检查一下|检查下|检查|看不[到见]|找不到|搜不到|不显示|搜一下|搜索|找到|看到|显示|消失|缺了|漏掉|漏了|缺少|不见了|出来|出现|列出|列一下|查找|查看|查询|查查|查下|找下|看一下|找一下|找找|查一下|有没(?:有)?|没有|为何|为什么|怎么|哪里|在哪[里儿]?|一直|还是|仍然|那个|这个|我的|帮我|帮忙|请问|一下|贾维斯(?!项目)|jarvis(?!项目)|codex|[,.!?。:、]/gu

export function matchProjects(text,projects){
  const q=line(text)
  if(!q||!Array.isArray(projects)||compound.test(q))return []
  const terms=new Set()
  // Quoting lets a name contain an ordinary routing word such as “同步”.
  for(const [,name] of q.matchAll(/[「“『"《【]([^」”』"》】]+)[」”』"》】]/gu)){
    if(key(name))terms.add(key(name))
  }
  if(!terms.size)for(const token of q.split(words)){
    const part=key(token).replace(/^(?:里的?|上的?|中的?|我|把|将|就|的|到|还|在|叫做|叫|名为|找)+/,'')
      .replace(/(?:里的?|上的?|中的?|就|的|这个|了|吗|呢|啊)+$/,'')
    if(part.length>=2&&!/^(?:什么|哪些|几个|很多|多少个?|最新|问题|部分|全部|所有|异常|情况|成功|失败|未能|不全|不完整|修好|助手|本机|当前|电脑|历史|延迟|加载|读取|获取|重载|扫描|慢了|太慢|太慢了|速度|权限|已|未|未被|未在)$/.test(part))terms.add(part)
  }
  if(!terms.size)return []
  const probes=[...terms]
  return projects.filter(p=>{
    const base=typeof p?.cwd==='string'?p.cwd.split('/').at(-1):''
    const names=[p?.name,base].filter(v=>typeof v==='string').map(key)
    return probes.some(term=>names.some(name=>name.includes(term)))
  })
}
