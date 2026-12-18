import test from 'node:test'
import assert from 'node:assert/strict'
import {DatabaseSync} from 'node:sqlite'
import {mkdirSync,mkdtempSync,readFileSync,readdirSync,realpathSync,renameSync,rmSync,symlinkSync} from 'node:fs'
import {tmpdir} from 'node:os'
import {join} from 'node:path'
import {watchTurns} from '../server/watch-turns.mjs'

const now=1_800_000_000_123,since=now-15_000
function fixture(t){
  const home=realpathSync(mkdtempSync(join(tmpdir(),'jarvis-watch-turns-')))
  const project=join(home,'project'),other=join(home,'other')
  mkdirSync(project)
  mkdirSync(other)
  const state=join(home,'state_5.sqlite'),history=join(home,'thread_history_1.sqlite')
  const index=new DatabaseSync(state),projection=new DatabaseSync(history)
  t.after(()=>{
    index.close()
    projection.close()
    rmSync(home,{recursive:true,force:true})
  })
  // Stale index timestamps must not hide a fresh completion.
  index.exec(`
    CREATE TABLE threads (id TEXT PRIMARY KEY, cwd TEXT, archived INTEGER, source TEXT,
      updated_at INTEGER, title TEXT DEFAULT 'private title', rollout_path TEXT DEFAULT 'private log');
    CREATE TABLE thread_spawn_edges (child_thread_id TEXT);
  `)
  projection.exec(`
    CREATE TABLE thread_turns (thread_id TEXT, turn_id TEXT, status TEXT, completed_at REAL);
    CREATE INDEX turn_time ON thread_turns(thread_id,completed_at);
  `)
  const add=index.prepare('INSERT INTO threads(id,cwd,archived,source,updated_at) VALUES (?,?,?,?,1)')
  const insert=projection.prepare('INSERT INTO thread_turns VALUES (?,?,?,?)')
  const thread=(id,cwd=project,source='desktop',archived=0)=>add.run(id,cwd,archived,source)
  const turn=(id,turnId,status='completed',at=now)=>insert.run(id,turnId,status,at===null?null:at/1000)
  const poll=()=>watchTurns(home,[project],since,now)
  return {home,project,other,history,state,index,projection,thread,turn,poll}
}

test('watch poll includes multiple explicit completions in the same thread, newest first, at both boundaries',async t=>{
  const {state,history,thread,turn,poll}=fixture(t)
  thread('main')
  turn('main','started','inProgress')
  turn('main','unknown','idle')
  turn('main','stopped','interrupted')
  turn('main','missing','completed',null)
  turn('main',null)
  turn('main','')
  turn('main','past','completed',since-1)
  turn('main','future','completed',now+1)
  turn('main','first','completed',since)
  turn('main','second','failed',now-789)
  turn('main','third')
  const before=[state,history].map(path=>readFileSync(path))
  assert.deepEqual(await poll(),[
    {id:'main',turnId:'third',status:'completed',at:now},
    {id:'main',turnId:'second',status:'failed',at:now-789},
    {id:'main',turnId:'first',status:'completed',at:since}
  ])
  assert.deepEqual([state,history].map(path=>readFileSync(path)),before)
})

test('watch poll excludes unauthorized, archived, child, subagent and replaced project paths',async t=>{
  const {project,other,index,thread,turn,poll}=fixture(t)
  thread('main')
  thread('outside',other)
  thread('archived',project,'desktop',1)
  thread('child')
  index.exec("INSERT INTO thread_spawn_edges VALUES ('child')")
  thread('sub',project,'{"subagent":{}}')
  thread('nested',project,'subAgent')
  for(const id of ['main','outside','archived','child','sub','nested','orphan'])turn(id,'t')
  assert.deepEqual(await poll(),[{id:'main',turnId:'t',status:'completed',at:now}])
  renameSync(project,project+'-old')
  assert.deepEqual(await poll(),[])
  symlinkSync(other,project)
  assert.deepEqual(await poll(),[])
})

test('watch poll caps only eligible completions, globally across threads',async t=>{
  const {other,projection,thread,turn,poll}=fixture(t)
  thread('a')
  thread('b')
  thread('private',other)
  projection.exec('BEGIN')
  for(let i=0;i<120;i++){
    turn('private','hidden-'+i)
    turn(i%2?'a':'b','t-'+i,'completed',now-120+i)
  }
  projection.exec('COMMIT')
  const result=await poll()
  assert.equal(result.length,100)
  assert.deepEqual(result.map(r=>r.turnId),Array.from({length:100},(_,i)=>'t-'+(119-i)))
})

test('watch poll fails closed for missing or incompatible projections and invalid time or scope',async t=>{
  const {home,project,projection,thread,turn,poll}=fixture(t)
  thread('main')
  turn('main','t')
  assert.deepEqual(await watchTurns(home,[],since,now),[])
  assert.deepEqual(await watchTurns(home,[project],now+1,now),[])
  assert.deepEqual(await watchTurns(home,[project],NaN,now),[])
  projection.exec('ALTER TABLE thread_turns RENAME COLUMN turn_id TO old_id')
  assert.deepEqual(await poll(),[])
  assert.deepEqual(await watchTurns(project,[project],since,now),[])
  assert.deepEqual(readdirSync(project),[])
})
