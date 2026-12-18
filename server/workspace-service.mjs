// Project catalog and grants are intentionally separate. Only the Mac resolves
// a registered path, never a model, a tool result or a client-supplied filename.
import {randomUUID} from 'node:crypto'
import {DatabaseSync} from 'node:sqlite'
import {join} from 'node:path'
import {fail} from './access.mjs'
import {indexedThreads,rootThread} from './activity.mjs'
import {matchProjects} from '../public/workspace-intent.js'

export function sessionCounts(home,roots){
  if(!home||!roots.length)return new Map()
  let db
  try{
    db=new DatabaseSync(join(home,'state_5.sqlite'),{readOnly:true,timeout:150})
    const counts=new Map(roots.map(root=>[root,0]))
    for(const row of indexedThreads(db,{roots,metadataOnly:true}))
      if(rootThread(row))counts.set(row.cwd,counts.get(row.cwd)+1)
    return counts
  }catch{return new Map()}
  finally{db?.close()}
}

export function workspaceService({discover,read,replace,grant,now=Date.now}){
  const proposals=new Map()
  let checked=-Infinity,warnings=[]
  function refresh(force=false){
    const time=now()
    if(!discover||!force&&time>=checked&&time-checked<5000)return
    const {saved}=read()
    let result
    try{result=discover(saved)}
    catch{warnings=['暂时无法读取 Codex 项目，请稍后刷新。'];return}
    warnings=result.warnings||[]
    // A partial read cannot silently erase grants or add an unverified path.
    // Only the new scan may supply candidates for a new approval.
    replace(result.projects)
    checked=time
  }
  function answer(body,device,canManage){
    const {op='scan',text=''}=body
    if(typeof text!=='string'||text.length>4000)fail('项目查询无效。')
    const time=now()
    for(const [id,record] of proposals)if(time>=record.until)proposals.delete(id)
    if(op!=='scan'&&op!=='connect')fail('不支持的项目操作。')
    if(op==='connect'&&!canManage)fail('请用 Mac 主窗口或管理设备接入项目。',403)
    refresh(true)
    let {projects,roots,codexHome}=read()
    let connected
    if(op==='connect'){
      const record=proposals.get(device)
      const target=record?.items.get(body.ticket)
      if(!target||Object.keys(body).some(k=>!['op','ticket','mode'].includes(k)))
        fail('接入请求已过期，请重新同步项目。',409)
      proposals.delete(device)
      if(warnings.length||!projects.some(p=>p.cwd===target.cwd&&p.name===target.name))
        fail('项目已变更或当前无法核实，请重新同步。',409)
      if(!roots.includes(target.cwd))grant(target.cwd)
      roots=read().roots
      if(!roots.includes(target.cwd))fail('未能核实项目授权，请重新同步。',409)
      connected=target
    }
    const visible=canManage?projects:projects.filter(p=>roots.includes(p.cwd))
    const found=connected?[connected]:matchProjects(text,visible)
    const list=found.length?found:[...visible].sort((a,b)=>Number(roots.includes(a.cwd))-Number(roots.includes(b.cwd)))
    const counts=sessionCounts(codexHome,list.filter(p=>roots.includes(p.cwd)).map(p=>p.cwd))
    const items=new Map()
    const rows=list.map(p=>{
      const active=roots.includes(p.cwd)
      const row={name:p.name,cwd:p.cwd,active}
      if(active)row.sessions=counts.get(p.cwd)
      else if(canManage&&!warnings.length){
        row.ticket=randomUUID()
        items.set(row.ticket,{cwd:p.cwd,name:p.name})
      }
      return row
    })
    if(items.size)proposals.set(device,{until:time+120000,items})
    else proposals.delete(device)
    const pending=visible.filter(p=>!roots.includes(p.cwd)).length
    const summary='已重新读取工作台。已接入 '+roots.length+' 个项目'+(canManage?'，待接入 '+pending+' 个。':'。')
    const details=connected?'已接入「'+connected.name+'」。原有授权保留。':
      found.length===1?(rows[0].active?'「'+rows[0].name+'」已经接入。':'找到了「'+rows[0].name+'」，此前没有共享给工作台。'):
      found.length>1?'找到多个相近项目，请核对目录后选择。':
      canManage?'以下是当前项目，待接入的排在前面。':'这里只显示已授权项目，缺少的项目请用管理设备或 Mac 主窗口接入。'
    return {workspace:true,text:[summary,details,...(canManage?warnings:[])].join('\n'),rows}
  }
  return {refresh,answer,forget:id=>proposals.delete(id)}
}
