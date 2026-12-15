import {join,basename} from 'node:path'
import {readFileSync} from 'node:fs'

export const freshMs=180_000
const millis=value=>Number(value||0)*1000
function fresh(time,now){
  return Number.isFinite(time)&&time>0&&time<=now+5000&&time>=now-freshMs
}

// Use an explicit column list. The status-only view never fetches titles,
// messages or log paths, even when the desktop schema gains new columns.
export function indexedThreads(db,{roots,id,metadataOnly=false}={}){
  if(roots&&!roots.length)return []
  const columns=new Set(db.prepare('PRAGMA table_info(threads)').all().map(c=>c.name))
  const names=['id','cwd','source','updated_at','updated_at_ms']
  if(!metadataOnly)names.push('name','title','preview','rollout_path')
  const fields=names.filter(n=>columns.has(n))
  if(db.prepare("SELECT 1 FROM sqlite_schema WHERE type='table' AND name='thread_spawn_edges'").get()){
    fields.push('EXISTS(SELECT 1 FROM thread_spawn_edges WHERE child_thread_id=threads.id) AS child')
  }
  const where=['archived=0'],args=[]
  if(id){where.push('id=?');args.push(id)}
  if(roots){where.push('cwd IN ('+roots.map(()=>'?').join(',')+')');args.push(...roots)}
  const order=columns.has('updated_at_ms')?'updated_at_ms':'updated_at'
  return db.prepare('SELECT '+fields.join(',')+' FROM threads WHERE '+where.join(' AND ')+' ORDER BY '+order+' DESC').all(...args)
}

// An old state index does not imply an old turn. Use each thread's last
// projection, then check activity on that exact turn without reading item_json.
// Each invocation gets a consistent, short-lived SQLite read transaction.
export async function latestTurns(home,rows,{required=false}={}){
  const result=new Map()
  if(!rows.length)return result
  let db
  try{
    const {DatabaseSync}=await import('node:sqlite')
    db=new DatabaseSync(join(home,'thread_history_1.sqlite'),{readOnly:true,timeout:150})
    db.exec('BEGIN')
    const hasTurnId=db.prepare('PRAGMA table_info(thread_turns)').all().some(c=>c.name==='turn_id')
    const latest=db.prepare('SELECT status,started_at,completed_at'+(hasTurnId?',turn_id':'')+
      ' FROM thread_turns WHERE thread_id=? ORDER BY rollout_ordinal DESC LIMIT 1')
    const columns=new Set(db.prepare('PRAGMA table_info(thread_items)').all().map(c=>c.name))
    const clocks=['created_at_ms','started_at_ms','completed_at_ms'].filter(n=>columns.has(n))
    const activity=hasTurnId&&columns.has('thread_id')&&columns.has('turn_id')&&clocks.length?
      db.prepare('SELECT '+clocks.map(c=>'MAX('+c+') AS '+c).join(',')+' FROM thread_items WHERE thread_id=? AND turn_id=?'):null
    for(const row of rows){
      const t=latest.get(row.id)
      if(!t)continue
      if(activity&&t.turn_id&&t.status==='inProgress'&&t.completed_at==null){
        const times=activity.get(row.id,t.turn_id)
        t.activityMs=Math.max(0,...Object.values(times).map(Number).filter(n=>fresh(n,Date.now())))
      }
      result.set(row.id,t)
    }
  }catch(error){
    if(required)throw error
    // Older versions may have only lifecycle events in the authorized logs.
    result.clear()
  }
  finally{db?.close()}
  return result
}
export function observed(row,turn,events={},now=Date.now()){
  const info={inferred:true,readOnly:true,canSend:false,canSteer:false}
  let at
  if(turn){
    const complete=turn.completed_at!=null
    info.lastEvent=({inProgress:complete?'completed':'started',completed:'completed',interrupted:'aborted',failed:'failed'})[turn.status]
    info.lastEventAt=millis(turn.completed_at??turn.started_at)||null
    if(info.lastEvent!=='started')return info
    const updated=Number(row.updated_at_ms||millis(row.updated_at))
    at=Math.max(...[updated,turn.activityMs,info.lastEventAt].filter(n=>fresh(n,now)))
  }else{
    Object.assign(info,events)
    at=Math.max(...[events.lastEventAt,events.observedAt].filter(n=>fresh(n,now)))
    if(info.lastEvent!=='started')return info
  }
  if(fresh(at,now))Object.assign(info,{status:'active',updatedAt:at,observedAt:at,activitySource:turn?'desktop':'events'})
  else info.stale=true
  return info
}
export function rootThread(row){
  if(row.child)return false
  const source=row.source
  if(typeof source==='string')return !/(?:^subagent|"subagent"\s*:)/i.test(source)
  return !source||typeof source!=='object'||(!('subagent' in source)&&!('subAgent' in source))
}

// Anonymous mode shares only the total and last activity. Named summaries
// additionally require explicit opt-in on the host.
export async function otherProjects(home,authorized,{anonymous=false}={}){
  let db
  try{
    const {DatabaseSync}=await import('node:sqlite')
    db=new DatabaseSync(join(home,'state_5.sqlite'),{readOnly:true,timeout:150})
    const included=new Set(authorized)
    // Check freshness after reading the latest turn. A new task may have an
    // old index timestamp, or sit below thousands of more recent child rows.
    const rows=indexedThreads(db,{metadataOnly:true}).filter(row=>!included.has(row.cwd)&&rootThread(row))
    db.close();db=null
    const turns=await latestTurns(home,rows,{required:true}),groups=new Map(),known=new Set()
    if(!anonymous)try{
      const state=JSON.parse(readFileSync(join(home,'.codex-global-state.json'),'utf8'))
      for(const p of Object.values(state['local-projects']||{}))for(const root of p.rootPaths||[])known.add(root)
      for(const [key,paths] of Object.entries(state))if(key.includes('saved-workspace-roots')&&Array.isArray(paths))for(const root of paths)known.add(root)
    }catch{}
    for(const row of rows){
      const state=observed(row,turns.get(row.id))
      if(state.status!=='active')continue
      const key=known.has(row.cwd)?row.cwd:''
      const item=groups.get(key)||{name:anonymous?'其他工作区':key?basename(key).slice(0,96):'未归入项目',active:0,updatedAt:0}
      item.active++
      item.updatedAt=Math.max(item.updatedAt,state.observedAt)
      groups.set(key,item)
    }
    return [...groups.values()]
  }catch{return null}finally{db?.close()}
}
