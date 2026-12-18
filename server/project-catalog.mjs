import {readFileSync,realpathSync,statSync} from 'node:fs'
import {basename,join} from 'node:path'
import {homedir} from 'node:os'
import {DatabaseSync} from 'node:sqlite'

const registered=/(?:^|:)(?:electron-)?saved-workspace-roots(?:$|:)/
const labelled=/(?:^|:)(?:electron-)?workspace-root-labels(?:$|:)/
const displayName=value=>typeof value==='string'&&value.length<=128&&!/[\p{Cc}\p{Cf}]/u.test(value)?value.trim():''
const object=value=>!!value&&typeof value==='object'&&!Array.isArray(value)

// Only desktop project settings are discovery sources. An arbitrary thread's
// cwd or a path in a chat message must never become an authorizable project.
export function discoverProjects({home=homedir(),root,codexHome=join(home,'.codex'),authorized=[]}={}){
  const candidates=new Map(),warnings=new Set()
  const broad=new Set(['Documents','Downloads','Desktop','Library','Applications'].map(d=>join(home,d)))
  let sources=0
  function add(cwd,name){
    if(typeof cwd!=='string'||!cwd.startsWith(home+'/')||cwd.includes('/.')||cwd.includes('\0')||
       cwd.startsWith(home+'/Library/')||broad.has(cwd)||
       root&&(cwd===root||root.startsWith(cwd+'/')||cwd.startsWith(root+'/')))return
    if(!candidates.has(cwd)){
      try{
        if(realpathSync.native(cwd)!==cwd||!statSync(cwd).isDirectory())return
      }catch(e){
        if(!['ENOENT','ENOTDIR'].includes(e.code))warnings.add('部分已登记的目录暂时无法访问，请检查 Mac 上的目录权限。')
        return
      }
    }
    candidates.set(cwd,{cwd,name:displayName(name)||candidates.get(cwd)?.name||basename(cwd)})
  }
  function collect(settings,message){
    if(!object(settings)){warnings.add(message);return}
    const labels=new Map()
    for(const [key,value] of Object.entries(settings)){
      if(labelled.test(key)&&object(value)){
        for(const [cwd,label] of Object.entries(value))if(displayName(label))labels.set(cwd,label)
      }
    }
    const local=settings['local-projects']
    if(local!=null&&!object(local)&&!Array.isArray(local))warnings.add(message)
    else for(const item of Object.values(local||{})){
      if(!Array.isArray(item?.rootPaths)){warnings.add(message);continue}
      for(const cwd of item.rootPaths)add(cwd,labels.get(cwd)||item.name)
    }
    for(const [key,value] of Object.entries(settings)){
      if(!registered.test(key))continue
      if(!Array.isArray(value)){warnings.add(message);continue}
      for(const cwd of value)add(cwd,labels.get(cwd))
    }
    sources++
  }

  const legacyError='无法完整读取 Codex 旧版项目列表。'
  try{
    collect(JSON.parse(readFileSync(join(codexHome,'.codex-global-state.json'),'utf8')),legacyError)
  }catch(e){if(e.code!=='ENOENT')warnings.add(legacyError)}

  const databaseError='无法完整读取 Codex 项目数据库，请稍后重新同步。'
  let db
  try{
    const file=join(codexHome,'.codex-global-state.sqlite')
    if(statSync(file).isFile()){
      db=new DatabaseSync(file,{readOnly:true,timeout:150})
      const rows=db.prepare("SELECT key,value FROM settings WHERE scope='global' AND (key='local-projects' OR key LIKE '%saved-workspace-roots%' OR key LIKE '%workspace-root-labels%')").all()
      const settings=Object.create(null)
      for(const {key,value} of rows){
        try{settings[key]=JSON.parse(value)}
        catch{warnings.add(databaseError)}
      }
      collect(settings,databaseError)
    }
  }catch(e){if(e.code!=='ENOENT')warnings.add(databaseError)}
  finally{db?.close()}
  if(!sources&&!warnings.size)warnings.add('没有找到 Codex 项目列表，请在 Mac 上打开 Codex 后重试。')

  // A project may disappear from desktop recents while still explicitly
  // authorized. Check it against the exact same filesystem boundary.
  if(Array.isArray(authorized))for(const cwd of authorized)add(cwd)
  add(join(home,'Documents','贾维斯工作区'))
  return {projects:[...candidates.values()].reverse(),warnings:[...warnings]}
}
