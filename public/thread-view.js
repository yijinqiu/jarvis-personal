// Plain DOM nodes only. Neither chat text nor image captions are HTML, URLs,
// or instructions for the browser to open another origin.
function node(tag,cls='',label=''){
  const n=document.createElement(tag)
  n.className=cls;n.textContent=label
  if(tag==='button')n.type='button'
  return n
}

function messageBody(text,short){
  const body=node('div','threadBody')
  for(const part of text.split(/(\*\*[^*\n]{1,240}\*\*|`[^`\n]{1,120}`)/g)){
    if(part.startsWith('**')&&part.endsWith('**')&&part.length>4)body.append(node('strong','',part.slice(2,-2)))
    else if(part.startsWith('`')&&part.endsWith('`')&&part.length>2)body.append(node('code','',part.slice(1,-1)))
    else body.append(part)
  }
  const wrap=node('div','threadCopy')
  wrap.append(body)
  if(text.length>(short?200:420)||text.split('\n').length>(short?6:11)){
    const more=node('button','threadMore','展开全文')
    body.classList.add('folded')
    more.setAttribute('aria-expanded','false')
    more.onclick=()=>{
      const fold=body.classList.toggle('folded')
      more.textContent=fold?'展开全文':'收起全文'
      more.setAttribute('aria-expanded',String(!fold))
      if(fold)wrap.scrollIntoView({block:'nearest'})
    }
    wrap.append(more)
  }
  return wrap
}

function progressRow(item){
  const box=node('details','threadProgress')
  const summary=node('summary')
  summary.append(node('span','progressLabel','进展'),node('span','progressText',item.text),node('span','progressAction'))
  const list=node('ol')
  for(const step of item.steps||[item.text])list.append(node('li','',step))
  box.append(summary,list)
  return box
}

export function conversation(history,fetchImage){
  let preview,thread,rows=new Map(),first,items=[]
  function release(){
    const p=preview
    if(!p)return
    preview=null
    p.controller.abort()
    if(p.modal){p.modal.close();p.modal.remove()}
    if(p.img)p.img.removeAttribute('src')
    p.view.replaceChildren()
    p.button.setAttribute('aria-expanded','false')
    p.action.textContent='查看图片'
    if(p.url)URL.revokeObjectURL(p.url)
  }
  document.addEventListener('visibilitychange',()=>{if(document.hidden)release()})
  window.addEventListener('pagehide',release)

  function zoom(p,alt){
    if(p!==preview||p.modal)return
    const modal=p.modal=node('dialog','threadZoom')
    modal.setAttribute('aria-label',alt)
    const close=node('button','','关闭大图')
    const tools=node('div','zoomTools')
    const status=node('span')
    status.setAttribute('role','status')
    const large=node('img')
    large.alt=alt;large.src=p.url
    close.onclick=()=>modal.close()
    let full
    modal.onclose=()=>{
      full?.abort()
      large.removeAttribute('src');modal.remove();p.modal=null
    }
    if(p.originalSize){
      const size=p.originalSize<1048576?Math.ceil(p.originalSize/1024)+' KB':(p.originalSize/1048576).toFixed(1)+' MB'
      const original=node('button','','查看原图 · '+size)
      tools.append(original)
      original.onclick=async()=>{
        if(full)return
        full=new AbortController()
        const timeout=setTimeout(()=>full?.abort(),60000)
        let url
        original.disabled=true;original.textContent='读取原图…'
        status.textContent=''
        try{
          const {blob}=await fetchImage(p.id,p.ref,full.signal,false)
          if(!modal.open||preview!==p)return
          const img=node('img')
          img.alt=alt
          img.src=url=URL.createObjectURL(blob)
          await img.decode()
          if(!modal.open||preview!==p)return
          const previous=p.url
          p.url=url;url=null;p.originalSize=0
          large.src=p.img.src=p.url
          URL.revokeObjectURL(previous)
          original.remove()
          status.textContent='已加载原图'
        }catch{
          original.disabled=false
          original.textContent='重新加载原图'
        }finally{
          clearTimeout(timeout)
          full=null
          if(url)URL.revokeObjectURL(url)
        }
      }
    }
    tools.append(status,close)
    modal.append(large,tools);document.body.append(modal);modal.showModal()
  }

  function picture(id,{ref,alt}){
    const figure=node('figure','threadFigure')
    const button=node('button','threadImage')
    const action=node('span','imageAction','查看图片')
    const view=node('div','imageView')
    view.setAttribute('aria-live','polite')
    button.setAttribute('aria-expanded','false')
    button.append(node('span','imageCaption',alt),action)
    figure.append(button,view)
    button.onclick=async()=>{
      const same=button===preview?.button
      release()
      if(same)return
      const p=preview={button,action,view,id,ref,controller:new AbortController()}
      button.setAttribute('aria-expanded','true')
      action.textContent='取消加载'
      view.textContent='正在读取图片…'
      const timeout=setTimeout(()=>p.controller.abort(),30000)
      try{
        const {blob,originalSize}=await fetchImage(id,ref,p.controller.signal,true)
        if(preview!==p)return
        p.originalSize=originalSize
        const img=p.img=node('img')
        img.alt=alt
        img.src=p.url=URL.createObjectURL(blob)
        await img.decode()
        if(preview!==p)return
        const enlarge=node('button','imageEnlarge')
        enlarge.setAttribute('aria-label','放大查看'+alt)
        enlarge.append(img)
        enlarge.onclick=()=>zoom(p,alt)
        action.textContent='收起图片'
        view.replaceChildren(enlarge)
        figure.scrollIntoView({block:'nearest'})
      }catch(e){
        if(preview!==p)return
        release()
        action.textContent='重新加载'
        view.textContent=e.status&&e.status<500?e.message:'图片读取失败，请重试。'
      }finally{clearTimeout(timeout)}
    }
    return figure
  }
  function build(item){
    if(item.type==='progress')return progressRow(item)
    const art=node('article',item.type)
    if(item.type==='error')art.append(node('b','','执行异常'))
    if(item.text)art.append(messageBody(item.text,item.type==='user'))
    for(const im of item.images||[])art.append(picture(thread,im))
    return art
  }

  function draw(older=false){
    const atEnd=!rows.size||history.scrollHeight-history.scrollTop-history.clientHeight<70
    const previousHeight=history.scrollHeight,top=history.scrollTop
    const old=rows
    rows=new Map()
    const nodes=[]
    if(first>0){
      const earlier=node('button','earlierMessages','查看更早的对话')
      earlier.onclick=()=>{first=Math.max(0,first-24);draw(true)}
      nodes.push(earlier)
    }
    for(const item of items.slice(first)){
      const key=item.type+':'+item.id
      const signature=JSON.stringify(item)
      const prev=old.get(key)
      const entry=prev?.signature===signature?prev:{signature,element:build(item)}
      if(item.type==='progress'&&prev?.element.open)entry.element.open=true
      rows.set(key,entry);nodes.push(entry.element)
    }
    if(!nodes.length)nodes.push(node('p','placeholder','暂无对话'))
    history.replaceChildren(...nodes)
    if(preview&&!history.contains(preview.button))release()
    if(older)history.scrollTop=top+history.scrollHeight-previousHeight
    else if(atEnd&&!preview)history.scrollTop=history.scrollHeight
    else history.scrollTop=top
  }
  function reset(){
    release();rows.clear();items=[];thread=null
  }
  function render(id,data){
    // An older Mac may still send logs during a rolling upgrade.
    const next=data.filter(i=>['user','assistant','error','progress','plan'].includes(i.type))
      .map(i=>i.type==='plan'?{...i,type:'progress'}:i)
    if(thread!==id){
      reset();thread=id;first=Math.max(0,next.length-24)
    }else if(first>0){
      const anchor=items[first]
      const i=next.findIndex(v=>v.id===anchor.id&&v.type===anchor.type)
      first=i>=0?i:Math.max(0,next.length-24)
    }
    items=next
    draw()
  }
  return {render,release,reset}
}
