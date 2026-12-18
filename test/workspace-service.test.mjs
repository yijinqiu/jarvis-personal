import test from 'node:test'
import assert from 'node:assert/strict'
import {mkdtempSync,readFileSync,rmSync,existsSync} from 'node:fs'
import {DatabaseSync} from 'node:sqlite'
import {tmpdir} from 'node:os'
import {join} from 'node:path'
import {sessionCounts,workspaceService} from '../server/workspace-service.mjs'

const present={name:'当前项目',cwd:'/test/current'}
const print={name:'硬件产品设计及3d打印实现',cwd:'/test/print'}
const other={name:'另一个项目',cwd:'/test/other'}
const question='工作区没有及时更新所有项目 我的3d打印项目就看不到'
const proposal=(device,ticket,canManage=true)=>[{mode:'workspace',op:'connect',ticket},device,canManage]

function fixture(codexHome){
  let time=1000
  const state={projects:[present],roots:[present.cwd],saved:[present.cwd],codexHome}
  const catalog={projects:[present,print,other],warnings:[]}
  const scans=[],grants=[]
  const service=workspaceService({
    now:()=>time,
    discover(saved){
      scans.push([...saved])
      if(catalog.broken)throw Error('private failure')
      return catalog
    },
    read:()=>state,
    replace(projects){state.projects=projects},
    grant(cwd){
      grants.push(cwd)
      if(catalog.reject)return
      state.saved=[...new Set([...state.saved,cwd])]
      state.roots=[...state.saved]
    }
  })
  const scan=(device='owner',manage=true,text=question)=>service.answer({mode:'workspace',op:'scan',text},device,manage)
  const connect=(...args)=>service.answer(...proposal(...args))
  const issue=(device='owner')=>scan(device).rows[0].ticket
  return {service,scan,connect,issue,state,catalog,scans,grants,advance:ms=>{time+=ms}}
}

test('前台刷新按时间合并，主动重查可立即发现新项目，发现本身不会授权',()=>{
  const {service,state,catalog,scans,scan,advance,grants}=fixture()
  catalog.projects=[present]
  service.refresh()
  catalog.projects=[present,print]
  advance(4999)
  service.refresh()
  assert.equal(scans.length,1)
  assert.deepEqual(state.projects,[present])
  const reply=scan()
  assert.equal(reply.workspace,true)
  assert.equal(reply.rows.length,1)
  assert.equal(reply.rows[0].cwd,print.cwd)
  assert.equal(reply.rows[0].active,false)
  assert.ok(reply.rows[0].ticket)
  assert.equal('sessions' in reply.rows[0],false)
  assert.equal(scans.length,2)
  catalog.projects=[present,print,other]
  advance(5000)
  service.refresh()
  assert.deepEqual(state.projects,catalog.projects)
  assert.deepEqual(scans,[[present.cwd],[present.cwd],[present.cwd]])
  assert.deepEqual(state.roots,[present.cwd])
  assert.deepEqual(grants,[])
})

test('普通设备只看到已授权项目，不暴露待接入数量、目录、票据和管理告警',()=>{
  const {scan,catalog,issue,connect,grants}=fixture()
  const ticket=issue()
  assert.throws(()=>connect('owner',ticket,false),{status:403})
  catalog.warnings=['仅限管理端查看']
  for(const query of ['',question,'工作台同步项目']){
    const answer=scan('guest',false,query)
    assert.deepEqual(answer.rows.map(p=>p.cwd),[present.cwd])
    assert.doesNotMatch(JSON.stringify(answer),/待接入|仅限管理端|打印|另一个|\/test\/print|ticket/)
    assert.throws(()=>connect('guest',ticket,false),{status:403})
  }
  assert.deepEqual(grants,[])
})

test('同名候选按目录分别确认，只增量授权所选项目，旧票据及跨设备重放均失效',()=>{
  const {issue,scan,connect,state,catalog,grants,scans}=fixture()
  const duplicate={...print,cwd:'/test/duplicate'}
  catalog.projects=[present,print,other,duplicate]
  const old=issue()
  const {rows}=scan()
  assert.equal(rows.length,2)
  const first=rows.find(p=>p.cwd===print.cwd).ticket
  const second=rows.find(p=>p.cwd===duplicate.cwd).ticket
  assert.notEqual(first,second)
  assert.throws(()=>connect('owner',old),{status:409})
  assert.throws(()=>connect('another-manager',second),{status:409})
  assert.deepEqual(grants,[])
  const reply=connect('owner',second)
  assert.equal(reply.rows.length,1)
  assert.equal(reply.rows[0].active,true)
  assert.equal(reply.rows[0].cwd,duplicate.cwd)
  assert.equal('ticket' in reply.rows[0],false)
  assert.deepEqual(state.roots,[present.cwd,duplicate.cwd])
  for(const ticket of [first,second])assert.throws(()=>connect('owner',ticket),{status:409})
  assert.deepEqual(scans.at(-1),[present.cwd,duplicate.cwd])
  assert.deepEqual(grants,[duplicate.cwd])
})

test('撤权或退出后即使恢复管理权限也要重查，过期和伪造参数均不能接入',()=>{
  const {issue,connect,service,advance,grants}=fixture()
  const expired=issue()
  advance(120000)
  assert.throws(()=>connect('owner',expired),{status:409})
  const revoked=issue()
  service.forget('owner')
  assert.throws(()=>connect('owner',revoked),{status:409})
  for(const extra of [{cwd:other.cwd},{roots:[other.cwd]},{name:other.name},{text:'other'}]){
    const ticket=issue()
    assert.throws(()=>service.answer({op:'connect',ticket,...extra},'owner',true),{status:409})
  }
  for(const body of [{op:'exec'},{text:[]},{text:'x'.repeat(4001)}])
    assert.throws(()=>service.answer(body,'owner',true),{status:400})
  assert.deepEqual(grants,[])
})

test('确认前重查项目，目录消失、改名、同名替换或无法核实均拒绝授权',()=>{
  for(const change of [
    c=>{c.projects=[present]},
    c=>{c.projects=[present,{...print,name:'已改名'}]},
    c=>{c.projects=[present,{...print,cwd:other.cwd}]},
    c=>{c.warnings=['无法核实项目']},
    c=>{c.broken=true}
  ]){
    const {catalog,issue,connect,scan,grants}=fixture()
    const ticket=issue()
    change(catalog)
    assert.throws(()=>connect('owner',ticket),{status:409})
    const reply=scan()
    assert.doesNotMatch(JSON.stringify(reply),/private failure/)
    assert.ok(reply.rows.every(row=>row.ticket!==ticket))
    if(catalog.warnings.length||catalog.broken)assert.ok(reply.rows.every(row=>!('ticket' in row)))
    assert.deepEqual(grants,[])
    catalog.projects=[present,print]
    catalog.warnings=[]
    catalog.broken=false
    assert.throws(()=>connect('owner',ticket),{status:409})
  }
})

test('并发接入不重复写入，写入后未读到授权时不宣称成功',()=>{
  const {issue,connect,state,grants}=fixture()
  const first=issue('one'),second=issue('two')
  connect('one',first)
  assert.equal(connect('two',second).rows[0].active,true)
  assert.deepEqual(grants,[print.cwd])
  const ticket=fixture()
  ticket.catalog.reject=true
  assert.throws(()=>ticket.connect('owner',ticket.issue()),{status:409})
  assert.deepEqual(ticket.state.roots,[present.cwd])
  assert.deepEqual(state.roots,[present.cwd,print.cwd])
})

test('会话统计只读已授权根的非归档主会话，空项目与索引不可用不同',t=>{
  const home=mkdtempSync(join(tmpdir(),'jarvis-session-counts-'))
  t.after(()=>rmSync(home,{recursive:true,force:true}))
  const filename=join(home,'state_5.sqlite')
  assert.equal(sessionCounts(home,[present.cwd]).size,0)
  assert.equal(existsSync(filename),false)
  const db=new DatabaseSync(filename)
  try{
    db.exec('CREATE TABLE threads(id TEXT,cwd TEXT,archived INTEGER,source TEXT,updated_at INTEGER);'+
      'CREATE TABLE thread_spawn_edges(child_thread_id TEXT);'+
      "INSERT INTO thread_spawn_edges VALUES ('edge')")
    const insert=db.prepare('INSERT INTO threads VALUES(?,?,?,?,100)')
    for(const [id,cwd,archived,source] of [
      ['one',present.cwd,0,'app'],['two',present.cwd,0,'cli'],['old',present.cwd,1,'app'],
      ['nested',present.cwd+'/nested',0,'app'],['edge',present.cwd,0,'app'],
      ['child',present.cwd,0,'subagent'],['child2',present.cwd,0,'{"subagent":{}}'],
      ['hidden',print.cwd,0,'app']
    ])insert.run(id,cwd,archived,source)
  }finally{db.close()}
  const before=readFileSync(filename)
  assert.equal(sessionCounts(home,[]).size,0)
  assert.deepEqual(sessionCounts(home,[present.cwd,other.cwd]),new Map([[present.cwd,2],[other.cwd,0]]))
  const {scan,connect}=fixture(home)
  const rows=scan('owner',true,'').rows
  assert.equal(rows.find(p=>p.cwd===present.cwd).sessions,2)
  const pending=rows.find(p=>p.cwd===print.cwd)
  assert.equal('sessions' in pending,false)
  assert.equal(connect('owner',pending.ticket).rows[0].sessions,1)
  assert.deepEqual(readFileSync(filename),before)
})
