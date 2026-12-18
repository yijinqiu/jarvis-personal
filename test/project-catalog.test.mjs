import test from 'node:test'
import assert from 'node:assert/strict'
import {DatabaseSync} from 'node:sqlite'
import {tmpdir} from 'node:os'
import {join} from 'node:path'
import {existsSync,mkdirSync,mkdtempSync,readFileSync,realpathSync,rmSync,symlinkSync,writeFileSync} from 'node:fs'
import {discoverProjects} from '../server/project-catalog.mjs'

function fixture(t){
  const base=mkdtempSync(join(realpathSync(tmpdir()),'jarvis-catalog-'))
  t.after(()=>rmSync(base,{recursive:true,force:true}))
  function dir(...parts){
    const p=join(...parts)
    mkdirSync(p,{recursive:true})
    return p
  }
  const home=dir(base,'home'),codexHome=dir(base,'isolated-codex'),root=dir(home,'source','jarvis')
  const scratch=dir(home,'Documents','贾维斯工作区')
  const file=join(codexHome,'.codex-global-state.sqlite')
  const json=join(codexHome,'.codex-global-state.json')
  const discover=(authorized=[])=>discoverProjects({home,root,codexHome,authorized})
  function settings(entries){
    const db=new DatabaseSync(file)
    try{
      db.exec('CREATE TABLE IF NOT EXISTS settings(scope TEXT,key TEXT,value TEXT,PRIMARY KEY(scope,key))')
      const insert=db.prepare('INSERT OR REPLACE INTO settings VALUES(?,?,?)')
      for(const [key,value,scope='global'] of entries)insert.run(scope,key,typeof value==='string'?value:JSON.stringify(value))
    }finally{db.close()}
  }
  return {base,home,root,codexHome,dir,file,json,scratch,settings,discover}
}

test('运行中发现新增的 SQLite 项目，保留旧 JSON 项目，同目录只显示一次',t=>{
  const {home,dir,scratch,file,json,settings,discover}=fixture(t)
  const legacy=dir(home,'旧项目'),duplicate=dir(home,'已登记')
  const print=dir(home,'硬件产品设计及3d打印实现')
  writeFileSync(json,JSON.stringify({
    'local-projects':{old:{rootPaths:[legacy,duplicate],name:'旧名称'}},
    'electron-saved-workspace-roots':[legacy]
  }))
  assert.equal(discover().projects.length,3)
  assert.equal(existsSync(file),false)
  settings([['local-projects',{one:{name:'新名称',rootPaths:[duplicate]},two:{name:'3D 打印',rootPaths:[print]}}]])
  const before=readFileSync(file)
  const {projects,warnings}=discover()
  assert.deepEqual(warnings,[])
  assert.deepEqual(new Set(projects.map(p=>p.cwd)),new Set([scratch,legacy,duplicate,print]))
  assert.equal(projects.length,4)
  assert.equal(projects.find(p=>p.cwd===duplicate).name,'新名称')
  assert.equal(projects.find(p=>p.cwd===print).name,'3D 打印')
  assert.deepEqual(readFileSync(file),before)
})

test('仅使用全局登记信息，识别带所有者前缀的收藏和名称，保留同名不同路径',t=>{
  const {home,dir,scratch,settings,discover}=fixture(t)
  const a=dir(home,'a','工作区'),b=dir(home,'b','工作区')
  const c=dir(home,'已收藏'),unknown=dir(home,'会话目录')
  settings([
    ['electron-owner-value:electron-saved-workspace-roots:user',[a,b,c]],
    ['electron-owner-value:electron-workspace-root-labels:user',{[c]:'我的收藏',[unknown]:'不应出现'}],
    ['local-projects',{one:{rootPaths:[unknown]}},'not-global'],
    ['recent-cwd',[unknown]],['unrelated','not-json']
  ])
  const {projects,warnings}=discover()
  assert.deepEqual(warnings,[])
  assert.equal(projects.filter(p=>p.name==='工作区').length,2)
  assert.deepEqual(new Set(projects.map(p=>p.cwd)),new Set([a,b,c,scratch]))
  assert.equal(projects.find(p=>p.cwd===c).name,'我的收藏')
})

test('发现项目和保留既有授权时都拒绝过宽、越界、链接、应用自身及隐藏目录',t=>{
  const {base,root,home,dir,json,discover,scratch}=fixture(t)
  const allowed=dir(home,'保留'),link=join(home,'链接'),doc=join(home,'普通文件')
  writeFileSync(doc,'')
  symlinkSync(allowed,link,'dir')
  const unsafe=[home,base,dir(base,'elsewhere'),dir(home,'Library','data'),dir(home,'.private'),
    ...['Desktop','Applications','Library','Downloads','Documents'].map(name=>dir(home,name)),
    root,dir(home,'source'),dir(root,'module'),link,doc,join(home,'gone'),null,allowed+'/../保留',42]
  writeFileSync(json,JSON.stringify({'saved-workspace-roots':unsafe}))
  assert.deepEqual(discover().projects.map(p=>p.cwd),[scratch])
  assert.deepEqual(new Set(discover([...unsafe,allowed]).projects.map(p=>p.cwd)),new Set([scratch,allowed]))
})

test('读取错误不会清空其他来源或回显原始数据',t=>{
  const {home,dir,scratch,file,json,settings,discover}=fixture(t)
  const a=dir(home,'可信项目')
  settings([['local-projects','secret-bad-json'],['saved-workspace-roots',[a]]])
  writeFileSync(json,'secret-bad-json')
  const result=discover()
  assert.deepEqual(new Set(result.projects.map(p=>p.cwd)),new Set([a,scratch]))
  assert.ok(result.warnings.length)
  assert.doesNotMatch(result.warnings.join(' '),/secret|可信项目|\.sqlite|\.json/)
  writeFileSync(file,'not-sqlite')
  writeFileSync(json,JSON.stringify({'saved-workspace-roots':[a]}))
  const fallback=discover()
  assert.equal(fallback.projects.length,2)
  assert.ok(fallback.warnings.length)
})
