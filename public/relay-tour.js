// Deliberately independent from the authenticated shell. Only these hand-written
// examples may enter the public preview. No account, API, storage or live DOM.
export const tourPages=[
  {
    label:'首页',title:'贾维斯个人控制中心',
    intro:'用手机或电脑连接 Mac mini，跟进 Codex 任务、远程操作桌面，也能用语音控制家里的灯。',
    notes:[
      ['临时对话','文字或语音草稿 → 识别意图 → 分派给 Mac、安卓或 iPad','先校对语音草稿，再决定是否发送。日常任务可以自动匹配设备，也可以手动指定。'],
      ['正在执行','Mac 汇总项目状态 → 首页刷新 → 按会话标识追加指令','把各项目的进度放在一起。临时想到补充要求时，可以回到原任务继续。'],
      ['常用网站','合并预设站点与本机收藏 → 分页展示 → 直达网站','常看的站点放在首页，省去逐个查找项目的步骤。想检查服务器负载时也能直接打开监控。']
    ]
  },{
    label:'工作台',title:'接着原来的任务做',
    intro:'查看 Codex 各项目的执行进度，继续会话，取回项目文件。',
    notes:[
      ['全局执行中','读取 Codex 任务状态 → 按项目分组 → 按权限展示','先看哪些任务还在运行。只获准查看数量的工作区不会显示会话正文。'],
      ['继续会话','定位原会话 → 判断执行状态 → 追加指令或排队留言','沿用原来的上下文，减少重复交代。手机优先显示关键进展，图片按需加载。'],
      ['项目文件','工作台选择文件 → Mac 校验目录范围 → 预览或下载','把文件放在项目旁边，在手机上也能直接查看成果。只有获准的目录可以访问。']
    ]
  },{
    label:'远程桌面',title:'把 Mac 桌面带在身边',
    intro:'需要亲自操作时，切换到实时画面，也可以查看已接入的安卓设备。',
    notes:[
      ['选择设备','选择目标 → 核对授权 → 连接 Mac 桌面或安卓画面','不同设备共用一个入口。Mac 桌面和安卓控制分别授权，避免把操作发给错误的设备。'],
      ['显示与画质','屏幕采集 → H.264 编码 → WebSocket 传输 → 浏览器解码','看细节时选高清，网络波动时切换到流畅模式。实际帧率取决于主机和网络。'],
      ['键鼠控制','启用控制 → 映射触控和键鼠输入 → Mac 远控程序执行','查看和操作分开。独立的远控程序处理录屏和辅助功能权限，方便单独更新主界面。']
    ]
  },{
    label:'设备',title:'决定谁能访问什么',
    intro:'审批新设备、限定项目范围，随时撤销不再使用的设备。',
    notes:[
      ['设备授权','生成设备密钥 → 核对授权码和指纹 → 批准后签名登录','私钥保留在设备上。再次打开时自动验证，免去反复输码，需要时可以单独撤销。'],
      ['项目范围','在 Mac 上选择目录 → 保存授权清单 → 逐次检查文件路径','只开放需要协作的目录。远程桌面与项目文件分别授权。'],
      ['连接方式','浏览器 → HTTPS 中继 → SSH 隧道 → Mac mini','外出时可以直接从浏览器访问。也可单独启用 Tailscale 专网，两个入口分别核验授权。']
    ]
  }
]

const arrow='<svg width="18" height="18" viewBox="0 0 20 20" fill="none" aria-hidden="true"><path d="M3 10h14M11 4l6 6-6 6" stroke="currentColor" stroke-linecap="round" stroke-linejoin="round" stroke-width="1.65"/></svg>'
const git='<svg width="19" height="19" viewBox="0 0 24 24" aria-hidden="true" fill="currentColor"><path d="M12 .8A11.45 11.45 0 0 0 8.38 23.1c.58.1.78-.24.78-.55v-2.13c-3.2.7-3.88-1.36-3.88-1.36-.52-1.33-1.27-1.68-1.27-1.68-1.04-.72.08-.7.08-.7 1.15.08 1.76 1.19 1.76 1.19 1.02 1.76 2.68 1.25 3.34.96.1-.75.4-1.25.73-1.54-2.55-.29-5.23-1.28-5.23-5.7 0-1.26.45-2.29 1.18-3.1-.12-.28-.51-1.45.12-3.03 0 0 .97-.31 3.16 1.18a10.9 10.9 0 0 1 5.76 0c2.2-1.49 3.17-1.18 3.17-1.18.62 1.58.23 2.75.11 3.04.74.8 1.18 1.83 1.18 3.09 0 4.43-2.69 5.4-5.25 5.69.42.35.78 1.05.78 2.13v3.14c0 .31.21.66.79.55A11.45 11.45 0 0 0 12 .8Z"/></svg>'

function sample(index){
  const pin=i=>`<button type="button" class="jt-pin" data-feature="${i}" aria-controls="jtInfo" aria-label="了解${tourPages[index].notes[i][0]}">${i+1}</button>`
  if(index===0)return `
    <div class="jt-home">
      <div class="jt-chat jt-surface">
        <div class="jt-row"><strong>临时对话</strong>${pin(0)}<span class="jt-badge jt-end">执行设备　自动</span></div>
        <div class="jt-meta">就绪　中继已连接</div>
        <div class="jt-dialogue">
          <div class="jt-ask">看看哪些任务还在运行。</div>
          <div class="jt-answer">有 2 项任务正在执行。图库正在导出封面，阅读器正在做移动端测试。</div>
        </div>
        <div class="jt-compose"><div>输入问题，或直接下指令…</div>
          <div class="jt-row"><span>默认模型 ⌄</span><span class="jt-send">按住说话</span><span>发送</span></div>
        </div>
      </div>
      <div class="jt-stack">
        <div class="jt-row"><strong>正在执行</strong>${pin(1)}<span class="jt-end jt-link">全部项目</span></div>
        <div class="jt-tasks jt-surface">
          <div class="jt-row"><div><b>图库</b><div>导出项目封面</div></div><span class="jt-badge jt-end">追加指令</span></div>
          <div class="jt-row"><div><b>阅读器</b><div>测试移动端布局</div></div><span class="jt-badge jt-end">追加指令</span></div>
        </div>
        <div class="jt-row"><strong>常用网站</strong>${pin(2)}<span class="jt-end jt-link">查看全部</span></div>
        <div class="jt-tiles"><span>首页</span><span>图库</span><span>组件库</span><span>阅读清单</span><span>设计笔记</span><span>数据看板</span></div>
      </div>
    </div>
    <div class="jt-shortcuts"><span>开单元门</span><span>检查关灯</span><span>开关屏幕</span></div>`
  if(index===1)return `
    <div class="jt-row jt-tools"><strong>工作台</strong><span>全局执行中</span>${pin(0)}<b class="jt-badge">会话</b><span>文件</span>${pin(2)}</div>
    <div class="jt-work jt-surface">
      <div class="jt-list">
        <div class="jt-row"><strong>阅读器</strong><span class="jt-badge jt-end">新建</span></div>
        <div class="jt-current"><b>测试移动端布局</b><div>执行中</div></div>
        <div>整理主题配色<div>已完成</div></div>
        <div>修复书签同步<div>已完成</div></div>
      </div>
      <div class="jt-chat"><div class="jt-row"><strong>测试移动端布局</strong>${pin(1)}</div>
        <div class="jt-dialogue"><div class="jt-ask">也检查一下小屏幕上的导航。</div>
        <div class="jt-answer">已修复窄屏下按钮换行的问题，正在复测三种屏幕宽度。</div></div>
        <div class="jt-compose"><div>向 Codex 下达指令…</div><div class="jt-row"><span>沿用原模型</span><span class="jt-send jt-end">追加指令</span></div></div>
      </div>
    </div>`
  if(index===2)return `
    <div class="jt-row jt-tools"><strong>远程桌面</strong><b class="jt-badge">Mac mini</b><span>安卓手机</span>${pin(0)}</div>
    <div class="jt-remote jt-surface">
      <div class="jt-row"><span>主显示器 ⌄</span><span>清晰 · 1080p</span>${pin(1)}<span class="jt-end">控制中</span>${pin(2)}<span class="jt-badge jt-extra">全屏</span></div>
      <div class="jt-desktop" aria-hidden="true">
        <div class="jt-menubar">Finder　 文件　 编辑　 显示</div>
        <div class="jt-finder">
          <div><i></i><i></i><i></i>　 项目文件</div>
          <div class="jt-folders"><span>设计稿</span><span>预览图</span><span>已导出</span></div>
        </div>
        <svg viewBox="0 0 20 26" width="20" height="26"><path d="M2 2 18 16H10L6 23Z" stroke="white" stroke-width="1.5" fill="#111"/></svg>
      </div>
      <div class="jt-row jt-meta"><span>1920 × 1080</span><span class="jt-end">输入文字　　 右键</span></div>
    </div>`
  return `
    <div class="jt-row jt-tools"><strong>设备与授权</strong><span class="jt-end">外观</span><span class="jt-badge">跟随系统</span></div>
    <div class="jt-device">
      <div class="jt-surface jt-people">
        <div class="jt-row"><strong>已配对设备</strong>${pin(0)}</div>
        <div class="jt-row"><div><b>iPhone</b><div>管理设备</div></div><span class="jt-end jt-ok">在线</span></div>
        <div class="jt-row"><div><b>Windows PC</b><div>已授权</div></div><span class="jt-end jt-link">撤销</span></div>
        <div class="jt-row"><div><b>iPad</b><div>已授权</div></div><span class="jt-end jt-link">撤销</span></div>
        <span class="jt-send">授权新设备</span>
      </div>
      <div class="jt-access">
        <div class="jt-surface"><div class="jt-row"><strong>项目授权</strong>${pin(1)}</div>
          <div class="jt-row"><span>图库</span><span class="jt-end jt-ok">已授权</span></div>
          <div class="jt-row"><span>阅读器</span><span class="jt-end jt-ok">已授权</span></div></div>
        <div class="jt-surface"><div class="jt-row"><strong>连接方式</strong>${pin(2)}</div>
          <div class="jt-row">自建中继<span class="jt-end jt-ok">已连接</span></div>
          <div class="jt-row">Tailscale<span class="jt-end">未开启</span></div></div>
      </div>
    </div>`
}

// Fine contour lines are decorative, never a canvas or a desktop stream.
function contours(){
  const lines=Array.from({length:32},(_,i)=>
    `<path d="M-8 ${390+i*4} C195 ${120+i*12} 325 ${670-i*4} 560 ${345+i*5} S882 ${5+i*10} 1010 ${171+i*6}"/>`).join('')
  return `<svg class="jt-wave" viewBox="0 0 1000 700" preserveAspectRatio="none" fill="none" stroke="currentColor" stroke-width=".85" aria-hidden="true">${lines}</svg>`
}

function mount(tour){
  // All markup in this module is a build-time literal, never user or server data.
  tour.innerHTML=`${contours()}<div class="jt-inner">
    <div class="jt-head">
      <div class="jt-label"><span></span>功能导览<small>点击数字查看实现路径和设计思路</small></div>
      <a class="jt-github" href="https://github.com/yijinqiu/jarvis-personal" target="_blank" rel="noopener noreferrer" referrerpolicy="no-referrer">${git}GitHub 项目源码${arrow}</a>
    </div>
    <div class="jt-main">
      <div class="jt-heading">
        <div aria-live="polite" aria-atomic="true"><h2 tabindex="-1"></h2><p></p></div>
        <div class="jt-step"><span></span><button type="button" aria-label="上一页预览">${arrow}</button><button type="button" aria-label="下一页预览">${arrow}</button></div>
      </div>
      <div class="jt-frame">
        <div class="jt-nav">
          <strong>Jarvis</strong>
          <div role="tablist" aria-label="选择预览页面">${tourPages.map((p,i)=>`<button type="button" role="tab" id="jt-tab-${i}" aria-controls="jtSample">${p.label}</button>`).join('')}</div>
          <span>示例数据</span>
        </div>
        <div id="jtSample" tabindex="0" role="tabpanel"></div>
      </div>
      <div class="jt-notes">
        <div class="jt-links" role="group" aria-label="选择功能标注"></div>
        <div id="jtInfo" aria-live="polite" aria-atomic="true">
          <div><b>实现路径</b><span></span></div>
          <div><b>设计思路</b><span></span></div>
        </div>
        <button type="button" class="jt-jump" aria-controls="pair">返回设备授权</button>
      </div>
    </div>
  </div>`
  const find=s=>tour.querySelector(s),tabs=Array.from(tour.querySelectorAll('[role=tab]'))
  const screen=find('#jtSample'),links=find('.jt-links')
  // Keep the current tab, draft device name and pending approval intact.
  // Scroll within the gate without changing the entry URL or triggering login.
  const gate=tour.closest('#gate'),word=gate.querySelector('.word')
  const browse=document.createElement('button')
  browse.type='button'
  browse.textContent='了解贾维斯'
  browse.className='jt-jump'
  browse.setAttribute('aria-controls','publicTour')
  word.append(browse)
  browse.onclick=()=>{
    find('.jt-heading h2').focus({preventScroll:true})
    tour.scrollIntoView?.({block:'start'})
  }
  find('.jt-jump').onclick=()=>{
    browse.focus({preventScroll:true})
    word.scrollIntoView?.({block:'start'})
  }
  let page=0
  function explain(index){
    const [,route,idea]=tourPages[page].notes[index]
    for(const b of tour.querySelectorAll('[data-feature]'))b.setAttribute('aria-pressed',String(Number(b.dataset.feature)===index))
    find('#jtInfo div:first-child span').textContent=route
    find('#jtInfo div:last-child span').textContent=idea
  }
  function select(index,focus=false){
    page=(index+tabs.length)%tabs.length
    tabs.forEach((b,i)=>{
      b.setAttribute('aria-selected',String(i===page))
      b.tabIndex=i===page?0:-1
    })
    const {title,intro,notes}=tourPages[page]
    find('.jt-heading h2').textContent=title
    find('.jt-heading p').textContent=intro
    find('.jt-step span').textContent='0'+(page+1)+' / 04'
    screen.setAttribute('aria-labelledby',tabs[page].id)
    screen.innerHTML=sample(page)
    links.innerHTML=notes.map(([label],i)=>`<button type="button" data-feature="${i}" aria-controls="jtInfo"><span>${i+1}</span>${label}</button>`).join('')
    explain(0)
    if(focus)tabs[page].focus()
  }
  tour.addEventListener('click',event=>{
    const feature=event.target.closest('[data-feature]')
    if(feature){
      explain(Number(feature.dataset.feature))
      find('.jt-notes').scrollIntoView?.({block:'nearest'})
    }
  })
  tabs.forEach((tab,i)=>{
    tab.onclick=()=>select(i)
    tab.onkeydown=e=>{
      const target={ArrowRight:i+1,ArrowLeft:i-1,Home:0,End:tabs.length-1}[e.key]
      if(typeof target==='number'){e.preventDefault();select(target,true)}
    }
  })
  find('.jt-step button:first-of-type').onclick=()=>select(page-1)
  find('.jt-step button:last-of-type').onclick=()=>select(page+1)
  select(0)
}

export function showRelayTour(gate,show){
  const tour=gate.querySelector('#publicTour')
  if(!tour)return
  if(show&&!tour.firstElementChild)mount(tour)
  gate.classList.toggle('tourOpen',show)
  for(const element of [tour,...gate.querySelectorAll('.gateMark,.gatePrivacy')])element.toggleAttribute('hidden',!show)
}
