// The browser follows an existing job. A failed response never resends a task.
export function homeJobs({$,api,account,txt,el,button,scroll,wait,toast}){
  let generation=0,active,latest,scopeStamp='',recovering=false
  const enabled=()=>!!account()?.portal?.agent
  const query=(op,requestId)=>api('answer',{mode:'job',op,requestId})
  const pause=ms=>new Promise(r=>setTimeout(r,ms))
  function scope(){
    if(!enabled())return ''
    const select=$('jobScope'),{roots=[],projects=[]}=account()
    const key=JSON.stringify(roots)
    if(scopeStamp!==key){
      const prev=select.value
      const option=(label,value)=>{const o=el('option',label);o.value=value;return o}
      select.replaceChildren(option(roots.length?'全部授权项目 · '+roots.length:'未授权项目',''))
      for(const cwd of roots){
        const name=projects.find(p=>p.cwd===cwd)?.name||cwd.split('/').at(-1)
        const item=option(projects.filter(p=>p.name===name).length>1?cwd:name,cwd)
        item.title=cwd;select.append(item)
      }
      if(prev&&!roots.includes(prev)){
        const removed=option('授权已变更，请重选',prev)
        removed.disabled=true;select.append(removed)
      }
      select.value=prev
      scopeStamp=key
      $('jobLabel').textContent=roots.length?'可检查和修改':'需先授权项目'
    }
    return select.value
  }
  function target(name){
    $('jobBar').hidden=!enabled()||name==='pad'||name==='android'
    scope()
  }
  function reset(){
    generation++
    active=null;latest=null;recovering=false
  }
  async function clear(){
    const id=latest
    if(enabled()&&id)await query('clear',id)
  }
  async function follow(j,row){
    const n=++generation
    const requestId=j.requestId
    active=requestId;latest=requestId
    wait(true)
    const body=row.children[1]
    const details=el('details','','jobDetails')
    const count=el('summary','查看执行过程')
    const events=el('ol')
    details.append(count,events)
    const halt=button('停止任务','danger jobStop',async()=>{
      if(n!==generation||!confirm('停止当前任务？已经写入的改动会保留。'))return
      halt.disabled=true
      try{await query('stop',requestId);if(n===generation)halt.textContent='正在停止'}
      catch{halt.disabled=false;toast('停止请求未确认，请检查连接。')}
    })
    row.append(details,halt)
    let last='',failures=0
    try{
      while(n===generation&&active===requestId){
        if(!j||j.status==='missing'||j.requestId!==requestId){
          body.textContent='没有查到任务回执。请先核对项目，系统不会自动重发。'
          row.className='warning'
          return
        }
        const running=j.status==='running'
        $('quickStatus').textContent=running?'RUN':'READY'
        const age=Math.max(0,Math.round((Date.now()-j.started)/1000))
        count.textContent=(running?'执行中 · '+age+' 秒':j.status==='completed'?'执行结束':'已停止')+
          ' · '+j.steps+' 条命令'+(j.changes?' · 变更 '+j.changes+' 项':'')
        const revision=JSON.stringify([j.updated,j.progress,j.steps,j.changes])
        if(last!==revision||!running||failures){
          last=revision;failures=0
          events.replaceChildren(...(j.progress||[]).map(t=>el('li',t)))
          body.textContent=running?j.progress.at(-1):j.text
          if(!running)row.className=j.status==='completed'?'reply':'warning'
          scroll()
        }
        if(!running)return
        await pause(document.hidden?3500:1150)
        if(n!==generation)return
        try{j=await query('status',requestId)}
        catch{
          if(n!==generation)return
          failures++
          body.textContent='连接暂时中断，正在查询原任务进度。'
          await pause(Math.min(10000,failures*1500))
        }
      }
    }finally{
      halt.remove()
      if(n===generation){active=null;wait(false);scroll()}
    }
  }
  async function ask(input,loading){
    if(!enabled())return api('answer',input)
    const n=generation
    const requestId=crypto.randomUUID()
    const selected=scope()
    if(selected&&!account().roots.includes(selected))throw Error('授权已变化，请重新选择项目。')
    const model=account()?.portal?.models===true?$('homeModel')?.value:''
    const payload={mode:input.mode,text:input.text,scope:selected,background:true,requestId,...(model?{model}:{})}
    let answer
    try{answer=await api('answer',payload)}
    catch(e){
      if(e.status&&e.status<500)throw e
      if(n!==generation)return
      loading.children[1].textContent='正在核对 Mac 上的任务，请勿重复发送。'
      try{answer=await query('status',requestId)}
      catch{throw Error('发送结果未知，请重新连接查看原任务，避免重复操作。')}
    }
    if(n!==generation)return
    if(!answer.job)return answer
    await follow(answer,loading)
    return null
  }
  async function restore(){
    if(!enabled()||recovering||active)return
    const n=generation
    recovering=true
    wait(true)
    try{
      const j=await query('status')
      if(n!==generation||j.status==='missing')return
      scope()
      $('jobScope').value=j.scope||''
      if(account()?.portal?.models===true){
        const select=$('homeModel'),model=typeof j.model==='string'?j.model:''
        if(select.dataset.ready!=='true')select.dataset.restoreModel=model
        else select.value=Array.from(select.options).some(option=>option.value===model)?model:''
      }
      txt('mine',j.question)
      await follow(j,txt('waiting','正在恢复任务进度…'))
    }catch{if(n===generation)toast('暂时无法核对上次任务，恢复连接后请刷新。')}
    finally{recovering=false;if(n===generation)wait(false)}
  }
  return {ask,target,reset,restore,scope,clear,active:()=>!!active}
}
