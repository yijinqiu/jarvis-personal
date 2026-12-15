// Starter links are ordinary, editable bookmarks. Icons are rendered locally.
export const catalog=[
  {name:'GitHub',url:'https://github.com/'},
  {name:'MDN Web Docs',short:'MDN',url:'https://developer.mozilla.org/'},
  {name:'维基百科',url:'https://www.wikipedia.org/'}
]

import {bindVoice,compactDraft} from './voice.js'

export function controls({$,el,button,api,toast,popup,account,prefs,savePrefs,projectList,show,hostWindow,platform}){
  const log=$('quickMessages'),draft=$('question')
  let epoch=0,busy=false,history=[],voices=[]
  const update=message=>{$('quickStatus').textContent=message}
  const normal=()=>update(busy?'THINKING':history.length?'CHAT':account()?.portal?'READY':'LOCAL')
  function resize(){
    draft.style.height='auto';draft.style.height=Math.min(130,draft.scrollHeight)+'px'
  }
  function txt(role,text){
    const p=el('article','',role)
    p.append(el('b',role==='mine'?'我':'JARVIS'),el('div',text))
    log.append(p)
    while(log.children.length>30)log.firstChild.remove()
    $('quick').classList.add('talking')
    scroll()
    return p
  }
  function scroll(){requestAnimationFrame(()=>{$('chatStage').scrollTop=$('chatStage').scrollHeight})}
  function wait(value){
    busy=value;normal()
    $('ask').disabled=value
    $('speak').disabled=value
    for(const b of document.querySelectorAll('[data-ask]'))b.disabled=value
  }
  function reset(cancel=false){
    if(cancel&&busy)api('cancel-answer').catch(()=>{})
    epoch++;history=[];wait(false);log.replaceChildren();draft.value='';resize()
    $('quick').classList.remove('talking')
    voices[0]?.cancel();$('quickVoice').hidden=true
  }
  const apple=['iPhone','iPad'].includes(platform)
  const plain=text=>text.normalize('NFKC').trim().toLowerCase().replace(/\s+/g,'').replace(/[。!]+$/,'')
    .replace(/^(?:贾维斯,?)?(?:麻烦你|请帮我|请|帮我|帮忙)?/,'')
  const sceneKey=t=>plain(t).replace(/^(?:运行|执行|启动)(?:米家)?(?:场景)?/,'')
    .replace(/^(?:用|通过)?米家(?:帮我)?/,'')
    .replace(/^(?:把|将)?(.+?)(关掉|关闭|打开|开启)$/,'$2$1')
    .replace(/^(?:关掉|关上|熄灭|关闭|关)(?:一下)?/,'关闭')
    .replace(/^(?:打开|开启|点亮|开)(?:一下)?/,'打开')
  function mobileLink(name='米家'){
    const link=el('a','打开'+name+' ↗','runShortcut')
    link.href=name==='米家'?'mihome://':'weixin://'
    link.target='_blank';link.rel='noopener noreferrer'
    return link
  }
  function quickReply(text){
    const line=plain(text)
    if(!prefs().shortcuts.some(x=>plain(x.label)===line)&&apple&&/^(?:(?:在)?(?:手机|iphone|平板|ipad)(?:上|里)?)?打开(?:手机上的|平板上的)?米家(?:app)?$/.test(line))
      return {text:'点下方按钮打开本机米家。如未响应，请确认已安装米家，或为「打开米家」绑定快捷指令。',mobile:'米家'}
    if(apple&&/^(?:在(?:手机|iphone|平板|ipad)上打开|打开(?:手机|iphone|平板|ipad)(?:上|里)?的?)微信$/.test(line))
      return {text:'在这台 '+platform+' 上打开微信。',mobile:'微信'}
    const matches=prefs().shortcuts.filter(x=>sceneKey(x.label)===sceneKey(text))
    const shortcut=matches.find(x=>plain(x.label)===line)||(matches.length===1&&matches[0])
    if(matches.length>1&&!shortcut)return {text:'匹配到多个场景，请选择要运行的一项。',choices:matches}
    if(!shortcut&&apple&&/^(?:运行|执行)(?:米家)?场景.{1,36}$/.test(line)){
      const name=text.trim().replace(/^(?:运行|执行)(?:米家)?场景/,'').replace(/[。！]$/,'').trim()
      return {text:'如果「'+name+'」已保存在苹果快捷指令中，点下方运行。结果请在米家核对。',shortcut:{name}}
    }
    if(!shortcut&&apple&&!account()?.portal?.lan?.configured&&!account()?.portal?.house?.configured&&/^(?:打开|关闭)[\p{Script=Han}0-9]{0,16}灯(?:光|带)?$/u.test(sceneKey(text))){
      const name=sceneKey(text)
      return {text:'如已在快捷指令里保存同名米家场景，可直接点运行。名称不同可绑定一次。',shortcut:{name},bind:name}
    }
    if(shortcut)return {text:'即将打开本机快捷指令「'+shortcut.name+'」。执行结果请在对应 App 中核对。',shortcut}
    if(/^(?:项目状态|正在运行的项目|哪些项目在执行|任务状态)[?？。]?$/.test(text)){
      const items=projectList()
      if(!items)return {text:'正在获取项目列表，请稍后再试。'}
      const list=items.filter(p=>p.active)
      return {text:list.length?'共 '+list.reduce((count,p)=>count+p.active,0)+' 项执行中\n'+list.map(p=>p.name+' · '+p.active+' 项执行中').join('\n'):'当前列表没有执行中的任务。',page:'work'}
    }
    if(/^(打开|查看|进入)?(远控|远程桌面|远程控制)[。！]?$/.test(text))return {text:'打开远程桌面后，可检查 Mac 权限并手动连接。',page:'remote'}
    if(/^打开/.test(text)){
      const name=text.slice(2).trim().replace(/[。！]$/,'')
      const site=prefs().sites.find(s=>s.name===name||s.short===name)
      if(site)return {text:'找到 '+site.name+'。',site}
    }
    return null
  }
  function shortcutLink(shortcut){
    const link=el('a','运行「'+shortcut.name+'」','runShortcut')
    link.href='shortcuts://run-shortcut?name='+encodeURIComponent(shortcut.name)
    link.target='_blank';link.rel='noopener noreferrer'
    return link
  }
  async function submit(text,fromPreset=false){
    text=text.trim()
    if(!text||busy)return
    voices[0]?.cancel()
    if(!fromPreset){draft.value='';resize();$('quickVoice').hidden=true}
    const n=epoch
    txt('mine',text)
    const loading=txt('waiting','处理中…')
    wait(true)
    try{
      let answer=quickReply(text)
      if(!answer){
        if(!account()?.portal)throw Error('请先在 Mac 上退出并重新打开新版贾维斯。')
        answer=await api('answer',{text,mode:'chat',history})
        if(answer.house&&account()?.portal?.version<5&&!account().portal.house.configured){
          answer.text='可以在 iPhone 或 iPad 上绑定米家场景。要直接查询兼容灯具的状态，请在 Mac 开启新版贾维斯并添加灯具。'
        }
      }
      if(epoch!==n)return
      loading.remove()
      const row=txt('reply',answer.text)
      if(answer.chat){
        history.push({role:'user',text:text.slice(0,2200)},{role:'assistant',text:answer.text.slice(0,2200)})
        history=history.slice(-8)
      }
      if(answer.action){
        const yes=button('确认'+answer.action.label,'main',async()=>{
          yes.disabled=true
          try{
            const data=await api(answer.mac?'confirm-mac':answer.lan?'confirm-lan':'confirm-light',{id:answer.action.id})
            if(epoch===n)txt('reply',data.text)
          }catch(error){if(epoch===n)txt('warning',error.message)}
        })
        row.append(yes)
        setTimeout(()=>{if(yes.isConnected&&!yes.disabled){yes.disabled=true;yes.textContent='已过期，请重新询问'}},60000)
      }
      if(answer.mobile)row.append(mobileLink(answer.mobile))
      if(answer.shortcut)row.append(shortcutLink(answer.shortcut))
      if(answer.bind)row.append(button('绑定其他场景','',()=>shortcuts(answer.bind)))
      if(answer.choices)for(const scene of answer.choices)row.append(shortcutLink(scene))
      if(answer.page)row.append(button(answer.page==='remote'?'打开远程桌面':'打开工作台','',()=>show(answer.page)))
      if(answer.site){
        const a=el('a',new URL(answer.site.url).hostname+' ↗','runShortcut')
        a.href=answer.site.url;a.target='_blank';a.rel='noopener noreferrer';row.append(a)
      }
      if(answer.house&&!account().portal.house.configured&&apple){
        row.append(mobileLink(),button('选择米家场景','',()=>shortcuts()))
      }
      scroll()
    }catch(e){
      if(n!==epoch)return
      loading.remove()
      if(!fromPreset&&!draft.value){draft.value=text;resize()}
      txt('warning',e.message)
    }finally{if(n===epoch)wait(false)}
  }
  $('quickForm').onsubmit=e=>{e.preventDefault();submit(draft.value)}
  draft.oninput=resize
  draft.onkeydown=e=>{if(e.key==='Enter'&&(e.ctrlKey||e.metaKey)&&!e.isComposing){e.preventDefault();submit(draft.value)}}
  $('resetChat').onclick=()=>{
    if((log.childElementCount||draft.value)&&!confirm('清空临时对话和草稿？'))return
    reset(true);toast('已新建空白对话')
  }
  function expand(wide){
    $('home').classList.toggle('focusChat',wide)
    $('wideChat').setAttribute('aria-pressed',String(wide))
    $('wideChat').title=wide?'收起对话':'展开对话'
    $('wideChat').setAttribute('aria-label',$('wideChat').title)
    $('home').scrollTop=0
    scroll()
  }
  $('wideChat').onclick=()=>expand(!$('home').classList.contains('focusChat'))
  for(const b of document.querySelectorAll('[data-ask]'))b.onclick=()=>submit(b.dataset.ask,true)
  function shortcuts(prefill=''){
    const panel=popup('米家场景与本机 App'),links=prefs().shortcuts
    panel.append(mobileLink(),el('p','先在米家创建手动场景，添加到苹果「快捷指令」并试运行。也可在快捷指令中选择其他 App 提供的操作。'))
    panel.append(el('p','例如保存「关闭客厅灯」后，在对话中说“帮我关掉客厅灯”，点一下即可运行。场景没有回传灯光状态时，请在米家核对。'))
    for(const [i,item] of links.entries()){
      const row=el('div','','siteRow')
      row.append(el('div',item.label),shortcutLink(item),button('移除','danger',()=>{links.splice(i,1);savePrefs();shortcuts()}))
      panel.append(row)
    }
    const form=el('form','','siteForm')
    for(const [id,label,ph] of [['trigger','对话口令','例如：回家模式'],['shortcutName','苹果快捷指令名称','与快捷指令 App 中完全相同']]){
      const t=el('label',label),f=el('input')
      t.htmlFor=id;f.id=id;f.placeholder=ph;f.required=true;f.maxLength=64
      form.append(t,f)
    }
    if(prefill){form.querySelector('#trigger').value=prefill;form.querySelector('#shortcutName').value=prefill}
    const error=el('p','','error')
    form.onsubmit=e=>{
      e.preventDefault()
      const label=$('trigger').value.trim(),name=$('shortcutName').value.trim()
      if(!label||!name||links.some(s=>s.label===label)){error.textContent='请使用不同的口令，名称不能为空。';return}
      links.push({label,name});savePrefs();shortcuts()
    }
    form.append(error,el('button','添加本机快捷指令','main wide'))
    panel.append(form,el('p','发送口令后会出现运行按钮。只运行你认识的快捷指令。此入口不会自动读取其他 App 的数据。','saveHint'))
  }
  $('appLinks').onclick=()=>shortcuts()
  $('macApps').onclick=()=>{
    const box=popup('Mac mini · 常用应用'),buttons=el('div','','appGrid')
    box.append(el('p','选好后回到对话里确认。也可以直接说“在 Mac 上打开备忘录”。'),buttons)
    for(const name of ['Codex','微信','Safari','Chrome','备忘录','访达','日历','音乐','计算器','提醒事项','系统设置','Edge','Firefox']){
      buttons.append(button(name,'',()=>{$('custom').close();submit('在 Mac 上打开'+name,true)}))
    }
  }
  function mount(){
    for(const v of voices)v.destroy()
    const transcribe=account().portal?.speech?async (pcm,final)=>{
      const audio=new File([pcm],'speech.pcm',{type:'application/octet-stream'})
      const result=await api('speech',audio)
      return result.text
    }:undefined
    const summarize=async text=>{
      const compact=compactDraft(text)
      if(prefs().shortcuts.some(s=>s.label===compact.replace(/[。！]$/,'')))return compact.replace(/[。！]$/,'')
      if(compact.length<=36||!account()?.portal)return compact
      return (await api('answer',{mode:'summary',text})).text
    }
    voices=[['speak','question','quickVoice'],['mic','command','voiceNote'],['remoteMic','remoteDraft','remoteVoice']].map(([id,f,b])=>{
      return bindVoice({button:$(id),field:$(f),feedback:$(b),transcribe,summarize,notify:toast})
    })
    $('remoteMic').hidden=false
    $('remoteMic').closest('dialog').onclose=()=>{voices[2]?.cancel();$('remoteVoice').hidden=true;$('remoteDraft').value=''}
    $('appLinks').hidden=!['iPhone','iPad'].includes(platform)
    $('macApps').hidden=!(account()?.portal?.version>=5)
    const placeholder=account()?.portal?'问贾维斯，或输入指令…':'重启 Mac 上的贾维斯后可问答'
    draft.placeholder=placeholder
    reset()
    $('quickVoice').hidden=true
    $('voiceNote').hidden=true
  }
  function stopVoice(){
    for(const v of voices)if(!['idle','review','error'].includes(v.state))v.cancel()
  }
  function close(){
    stopVoice();reset();expand(false)
    for(const v of voices)v.destroy()
    voices=[]
  }
  function devices(where,desktop){
    const states=[['录屏权限',desktop.screen,true],['远程查看',desktop.enabled],['辅助功能',desktop.input,true],['键鼠控制',desktop.inputEnabled]]
    const key=[desktop.available,desktop.permissionOwner,...states.map(s=>s[1]),!!account()?.portal].join()
    if(where.dataset.flags===key)return
    where.dataset.flags=key
    const list=el('div','','remoteFlags')
    for(const [name,on,system] of states){
      const row=el('span',name,'flag')
      const active=desktop.available&&on===true
      const value=!desktop.available?'离线':typeof on!=='boolean'?'检测中':system?(on?'已生效':'未生效'):(on?'已开':'已关')
      row.append(el('b',value,active?'mint':'pendingFlag'));list.append(row)
    }
    where.replaceChildren(list)
    if(!desktop.available)where.append(el('p','Mac 远控服务未就绪，暂时无法检测权限。'))
    else if(!desktop.screen||!desktop.input){
      const owner=desktop.permissionOwner
      where.append(el('p',owner==='贾维斯'?'在 Mac 的「隐私与安全性」中检查「贾维斯」的“录屏与系统录音”和“辅助功能”。若已勾选仍未生效，请按 ⌘Q 重开贾维斯，必要时重新添加当前应用。':'在 Mac 上退出并重开新版贾维斯，确认当前应用的系统权限。'))
    }else if(!desktop.enabled||!desktop.inputEnabled)where.append(el('p','请在 Mac 的「本机远控设置」开启需要的开关。'))
    if(hostWindow&&desktop.available&&account().portal){
      where.append(button('打开本机远控设置','main',async()=>{await api('desktop-settings')}))
    }
  }
  function lanSetup(box,refresh){
    const config=account().portal.lan,details=el('details'),form=el('form','','siteForm')
    const field=el('textarea'),message=el('p','','error'),save=el('button','验证并保存灯具','main')
    field.rows=4;field.id='lanLights';field.placeholder='客厅灯 192.168.1.25'
    field.setAttribute('aria-label','灯名与局域网 IP')
    field.value=config.lights.map(l=>l.name+' '+l.ip).join('\n')
    details.append(el('summary',config.configured?'直连灯具 · '+config.lights.length+' 盏':'添加局域网灯具'),el('p','需在 Yeelight 中启用局域网控制。每行填灯名、空格和私网 IPv4。保存时仅查询列出的灯具，清空后保存可断开。'))
    form.append(field,save,message)
    form.onsubmit=async e=>{
      e.preventDefault()
      const lights=field.value.split('\n').map(s=>s.trim()).filter(Boolean).map(line=>{
        const terms=line.split(/\s+/),ip=terms.pop()
        return {name:terms.join(' '),ip}
      })
      if(!confirm(lights.length?'允许 Mac 读取这些灯具并在配对设备确认后开关灯具？':'移除所有直连灯具？'))return
      save.disabled=true;message.textContent='正在验证…'
      try{await api('lan-lights',{lights});await refresh();toast('直连灯具已更新')}
      catch(error){message.textContent=error.message}finally{save.disabled=false}
    }
    details.append(form);box.append(details)
  }
  function homeSetup(box,refresh){
    const config=account().portal?.house
    if(!config)return
    const form=el('form','','siteForm')
    for(const [id,label,ph,value] of [
      ['haURL','Home Assistant 地址','https://ha.example.com',config.url],
      ['haToken','长期访问令牌','只保存在 Mac 主机',''],
      ['haIDs','允许访问的实体 ID，每行一项','light.living_room\ncamera.hall',config.entities.join('\n')]
    ]){
      const t=el('label',label),f=el(id==='haIDs'?'textarea':'input')
      t.htmlFor=id;f.id=id;f.placeholder=ph;f.required=true;f.value=value
      if(id==='haToken'){f.type='password';f.autocomplete='new-password'}
      if(id==='haIDs')f.rows=3
      form.append(t,f)
    }
    const save=el('button','验证并保存','main'),message=el('p','','error')
    form.append(save,message)
    form.onsubmit=async e=>{
      e.preventDefault();save.disabled=true;message.textContent='正在逐一验证实体…'
      try{
        await api('house',{url:$('haURL').value.trim(),token:$('haToken').value.trim(),entities:$('haIDs').value})
        await refresh();toast('家庭设备配置已保存')
      }catch(err){message.textContent=err.message}finally{save.disabled=false}
    }
    box.append(form)
    if(config.configured)box.append(button('断开家庭设备','danger',async()=>{
      if(!confirm('移除本机保存的家庭设备配置？'))return
      await api('house',{clear:true});await refresh()
    }))
  }
  return {mount,stopVoice,close,devices,homeSetup,lanSetup}
}
