import {lstatSync,realpathSync,statSync} from 'node:fs'
import {isAbsolute,join} from 'node:path'
import {indexedThreads,rootThread} from './activity.mjs'

function currentRoot(dir){
  try{return isAbsolute(dir)&&realpathSync.native(dir)===dir&&statSync(dir).isDirectory()}
  catch{return false}
}

// Keep both queries metadata-only. A later turn can start and finish within
// one poll, so the last turn or a change in the active count is insufficient.
export async function watchTurns(home,roots,since,now=Date.now()){
  try{
    if(!Array.isArray(roots)||!roots.length||!isAbsolute(home)||
      !Number.isSafeInteger(since)||!Number.isSafeInteger(now)||since<0||since>now)return []
    const {DatabaseSync}=await import('node:sqlite')
    const allowed=new Set(roots.filter(currentRoot))
    if(!allowed.size)return []
    const read=(name,query)=>{
      const file=join(home,name)
      if(!lstatSync(file).isFile())throw Error()
      const db=new DatabaseSync(file,{readOnly:true,timeout:150})
      try{return query(db)}finally{db.close()}
    }
    const ids=read('state_5.sqlite',db=>indexedThreads(db,{roots:[...allowed],metadataOnly:true}))
      .filter(row=>allowed.has(row.cwd)&&rootThread(row)&&typeof row.id==='string'&&row.id.trim())
      .map(row=>row.id)
    if(!ids.length)return []
    // Bind the allowed IDs once, even for workspaces with many threads.
    const completed=read('thread_history_1.sqlite',db=>db.prepare(`
      SELECT thread_id AS id, turn_id AS turnId, status, completed_at
      FROM thread_turns
      WHERE thread_id COLLATE BINARY IN (SELECT value FROM json_each(?))
        AND typeof(thread_id)='text'
        AND typeof(turn_id)='text' AND length(trim(turn_id))>0
        AND status COLLATE BINARY IN ('completed','failed')
        AND typeof(completed_at) IN ('integer','real') AND completed_at BETWEEN ? AND ?
      ORDER BY completed_at DESC, thread_id, turn_id LIMIT 100`
    ).all(JSON.stringify(ids),since/1000,now/1000))
    return completed.map(({id,turnId,status,completed_at})=>({id,turnId,status,at:Math.round(completed_at*1000)}))
  }catch{return []}
}
