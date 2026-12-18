// Build controls only from the authenticated catalog. No model-provided link,
// arbitrary root or shell command can be run here.
export function workspaceUI({$,el,button,api,popup,toast,account,sync,open}){
  let entry,stamp=''
  function render(container,result){
    const id=account()?.id
    const refresh=async()=>{
      const next=await api('answer',{mode:'workspace',op:'scan'})
      if(id!==account()?.id)return
      await sync()
      if(container.isConnected&&id===account()?.id){
        container.replaceChildren(el('p',next.text))
        render(container,next)
      }
    }
    for(const item of result.rows||[]){
      const line=el('div','','workspaceItem')
      const name=el('b',item.name)
      const status=item.active?Number.isInteger(item.sessions)?item.sessions+' 条主会话':'已接入':'待接入'
      const copy=el('div')
      copy.append(name,el('small',status+' · '+item.cwd))
      line.append(copy)
      if(item.active||item.ticket){
        const btn=button(item.active?'打开项目':'接入项目',item.active?'':'main',async()=>{
          if(id!==account()?.id||btn.disabled)return
          if(!item.active&&!confirm('接入「'+item.name+'」？\n'+item.cwd+'\n\n接入后，已配对的工作台设备可以查看会话、发送任务和读写该目录。其他项目的授权保持不变。'))return
          btn.disabled=true
          try{
            if(!item.active){
              const reply=await api('answer',{mode:'workspace',op:'connect',ticket:item.ticket})
              if(account()?.id!==id)return
              container.replaceChildren(el('p',reply.text))
              render(container,reply)
              toast(reply.text.split('\n').at(-1))
            }
            await sync()
            if(account()?.id!==id||!account().roots.includes(item.cwd))throw Error('授权已变化，请重新同步项目。')
            if($('custom')?.open&&$('custom').contains(container))$('custom').close()
            await open(item.cwd)
          }catch(e){toast(e.message)}
          finally{btn.disabled=false}
        })
        line.append(btn)
      }
      container.append(line)
    }
    container.append(button('重新同步项目','',()=>refresh().catch(e=>toast(e.message))))
  }
  function update(){
    const me=account(),anchor=$('activityWarning')
    if(!anchor||!me)return
    const items=me.portal?.workspaceSync&&(me.admin||me.portal.manager)?
      me.projects.filter(p=>!me.roots.includes(p.cwd)):[]
    const next=JSON.stringify([me.id,items])
    if(stamp===next)return
    stamp=next
    entry?.remove()
    if(!items.length)return
    entry=button(items.length===1?'待接入 · '+items[0].name:items.length+' 个项目待接入 · 核对目录','workspacePending',async()=>{
      const box=popup('同步工作台项目')
      box.append(el('p','正在核对 Mac 上的 Codex 项目…'))
      try{
        const result=await api('answer',{mode:'workspace',op:'scan'})
        if(me.id!==account()?.id||!$('custom')?.open)return
        box.replaceChildren(el('p',result.text))
        render(box,{rows:result.rows.filter(p=>!p.active)})
      }catch(e){box.replaceChildren(el('p',e.message))}
    })
    anchor.before(entry)
  }
  return {render,update,sync}
}

export function addProjectsOnly(previous,host){
  return !!previous&&host.id===previous.id&&previous.roots.length>0&&
    previous.roots.every(path=>host.roots.includes(path))
}

export function reconcileProjects({$,host}){
  for(const id of ['project','fileProject']){
    const select=$(id),before=select.value
    const names=host.projects.filter(p=>host.roots.includes(p.cwd))
    select.replaceChildren(...host.roots.map(cwd=>{
      const label=names.find(p=>p.cwd===cwd)?.name||cwd.split('/').at(-1)
      const option=new Option(names.filter(p=>p.name===label).length>1?cwd:label,cwd)
      option.title=cwd
      return option
    }))
    if(host.roots.includes(before))select.value=before
  }
}
