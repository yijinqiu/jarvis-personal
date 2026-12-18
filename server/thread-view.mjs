import {createHash} from 'node:crypto'
import {isAbsolute,relative} from 'node:path'
import {fail} from './access.mjs'

// Keep paths on the Mac. A project image is resolvable only while a visible
// message in this very thread references it. Files rechecks every component.
const attachment=/^[A-Za-z0-9_-]{43}$/
const projectRef=/^p\.[A-Za-z0-9_-]{43}$/
const markdown=/!\[([^\]\n]{0,240})\]\((<[^>\r\n]{1,2048}>|(?:[^()\r\n]|\([^()\r\n]{0,200}\)){1,2048})\)/g
function projectPath(value,cwd){
  let path=value.trim()
  if(path.startsWith('<')&&path.endsWith('>'))path=path.slice(1,-1)
  else path=path.replace(/\s+["'][^"']*["']$/,'')
  if(!cwd||/^[a-z][a-z0-9+.-]*:|^\/\//i.test(path))return
  try{path=decodeURIComponent(path)}catch{return}
  if(!/\.(?:png|jpe?g|gif|webp)$/i.test(path)||/[\\:\p{Cc}\p{Cf}]/u.test(path)||path.startsWith('//'))return
  if(path.startsWith('./'))path=path.slice(2)
  if(path.split('/').some(s=>s.startsWith('.')))return
  if(isAbsolute(path))path=relative(cwd,path)
  if(!path||path.split('/').some(p=>!p||p.startsWith('.')))return
  return path
}
const caption=value=>typeof value==='string'?value.replace(/[\p{Cc}\p{Cf}]/gu,' ').trim().slice(0,72):''
const shorten=s=>s.length>320?s.slice(0,319).trimEnd()+'…':s

export function threadView({thread,items},files){
  const result=[]
  let progress
  for(const item of items){
    const {type,phase}=item
    if(!['user','assistant','plan','error'].includes(type))continue
    if(type==='assistant'&&phase&&!['commentary','partial_answer','final_answer','final'].includes(phase))continue
    const id=typeof item.id==='string'?item.id:String(result.length)
    const images=[],seen=new Set()
    const add=(ref,alt)=>{
      if(seen.has(ref))return
      seen.add(ref)
      images.push({ref,alt:caption(alt)||'图片'})
    }
    if(Array.isArray(item.images))for(const im of item.images){
      if(typeof im?.ref==='string'&&attachment.test(im.ref))add(im.ref,im.alt)
    }
    let text=typeof item.text==='string'?item.text:''
    // Host UI directives are rendered by Codex itself, not milestones.
    // Strip them before choosing progress so they cannot displace real notes.
    if(type==='assistant'||type==='plan')
      text=text.replace(/^[ \t]*::[a-z][a-z\d_-]*\{[^\r\n]*\}[ \t]*$/gim,'')
    // Do not put an embedded image payload, even one pasted as text, on the wire.
    text=text.replace(/data:image\/[a-z0-9+.-]+;base64,[a-z0-9+/=_-]+/gi,'[内嵌图片]')
    if(type==='assistant'||type==='user'){
      text=text.replace(markdown,(match,alt,value)=>{
        const path=projectPath(value,thread.cwd)
        if(!path)return (caption(alt)||'图片')+'（不支持预览）'
        const ref='p.'+createHash('sha256').update(JSON.stringify([thread.id,thread.cwd,path])).digest('base64url')
        files?.set(ref,{path,itemId:id})
        add(ref,alt||path.split('/').at(-1))
        return ''
      }).replace(/\n{3,}/g,'\n\n')
    }
    text=text.trim()
    if(!text&&!images.length)continue
    if((type==='assistant'&&phase==='commentary'||type==='plan')&&!images.length){
      // Keep the first public milestone and the two most recent updates.
      // Private model reasoning, command output and diffs never enter this list.
      const note=shorten(text.replace(/\s+/g,' '))
      if(!progress){
        progress={id,type:'progress',text:note,steps:[note]}
        result.push(progress)
      }else if(progress.text!==note){
        progress.text=note
        progress.steps.push(note)
        if(progress.steps.length>3)progress.steps.splice(1,1)
      }
      continue
    }
    progress=null
    result.push({id,type:type==='plan'?'assistant':type,text,...(images.length?{images}:{})})
  }
  return {thread,items:result}
}

// Locator hints only. Never cache content or paths. Resolve the original
// message again under current grants, even on a hit.
export function projectImageIndex(){
  const index=new Map()
  return {
    remember(id,paths){
      const now=Date.now()
      for(const [key,entry] of index)if(now>=entry.until||entry.id===id)index.delete(key)
      for(const [key,{itemId}] of paths){
        if(index.size>=512)index.delete(index.keys().next().value)
        index.set(key,{id,itemId,until:now+120000})
      }
    },
    find(id,key){
      const entry=index.get(key)
      if(entry?.id===id&&entry.until>Date.now())return entry.itemId
    },
    clear(){index.clear()}
  }
}

export async function readThreadImage(codex,files,id,ref,index){
  if(typeof ref==='string'&&attachment.test(ref)&&codex.readImage){
    return (await codex.readImage(id,ref)).bytes
  }
  if(typeof ref==='string'&&projectRef.test(ref)){
    const paths=new Map()
    const item=index?.find(id,ref)
    const one=item&&await codex.readVisibleItem?.(id,item)
    const {thread}=threadView(one||await codex.read(id,{compact:true}),paths)
    if(thread.id===id&&paths.has(ref))return files.previewImage(thread.cwd,paths.get(ref).path)
  }
  fail('这张图片已不在当前会话中，请刷新后重试。',404)
}
