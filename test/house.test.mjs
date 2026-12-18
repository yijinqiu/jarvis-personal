import test from 'node:test'
import assert from 'node:assert/strict'
import {mkdtempSync,rmSync,statSync,existsSync,chmodSync} from 'node:fs'
import {join} from 'node:path'
import {tmpdir} from 'node:os'
import {House} from '../server/house.mjs'

const token='mock-test-token'
const connection={url:'https://ha.example.test:8123/',token,
  entities:['light.living','light.bed','camera.door','sensor.temp']}

function fixture(t){
  const dir=mkdtempSync(join(tmpdir(),'jarvis-house-'))
  t.after(()=>rmSync(dir,{recursive:true,force:true}))
  let now=0
  const calls=[]
  const state={
    'light.living':['客厅灯','off'],
    'light.bed':['卧室灯','on'],
    'camera.door':['门口摄像头','idle'],
    'sensor.temp':['室温','22.5','℃']
  }
  const options={
    now:()=>now,
    async fetch(url,init){
      const path=new URL(url).pathname
      calls.push({path,init})
      if(init.headers.Authorization!=='Bearer '+token)return new Response(null,{status:401})
      if(init.method==='POST'){
        const body=JSON.parse(init.body)
        if(!options.ignore)state[body.entity_id][1]=path.endsWith('turn_on')?'on':'off'
        return Response.json([])
      }
      const id=path.split('/').at(-1)
      if(!state[id])return new Response(null,{status:404})
      const [friendly_name,value,unit_of_measurement]=state[id]
      return Response.json({entity_id:id,state:value,
        attributes:{friendly_name,unit_of_measurement,access_token:token,entity_picture:'/private'}})
    }
  }
  return {dir,options,house:new House(dir,options),calls,state,advance:ms=>{now+=ms},
    writes:()=>calls.filter(c=>c.init.method==='POST')}
}

test('自动选灯只在无匹配时转交米家，精确匹配、重名或状态未知都不重复发起操作',async t=>{
  const {house,state,writes}=fixture(t)
  const query=()=>house.query('关闭主卧床头灯','device',{allowUnmatched:true})
  assert.equal(await query(),null)
  await house.configure(connection)
  assert.equal(await query(),null)
  state['light.bed'][0]='主卧床头灯'
  assert.equal((await query()).action.label,'关闭主卧床头灯')
  state['light.living'][0]='主卧床头灯'
  assert.match((await query()).text,/请指定/)
  delete state['light.bed']
  assert.match((await query()).text,/状态未知/)
  assert.equal(writes().length,0)
})

test('configure validates each chosen state before replacing private local credentials',async t=>{
  const {dir,house,options,calls}=fixture(t)
  assert.equal(await house.query('请介绍一下自己','d'),null)
  assert.match((await house.query('打开客厅灯','d')).text,/接入/)
  assert.deepEqual(house.setup(),{configured:false,url:'',entities:[]})
  for(const url of ['http://local.test:8123','https://user:pass@ha.test','https://ha.test/?token=bad','https://ha.test/api/','ftp://test']){
    await assert.rejects(house.configure({...connection,url}))
  }
  for(const entities of [[],['light.*'],['light.a/../private'],['scene.all'],['camera.door?x=1']]){
    await assert.rejects(house.configure({...connection,entities}))
  }
  assert.equal(calls.length,0)
  const setup=await house.configure({...connection,entities:connection.entities.join('，')})
  assert.deepEqual(setup,{configured:true,url:'https://ha.example.test:8123',entities:connection.entities})
  assert.deepEqual(calls.map(c=>c.path),connection.entities.map(id=>'/api/states/'+id))
  assert.ok(calls.every(c=>c.init.redirect==='error'&&c.init.method==='GET'))
  const file=join(dir,'house.json')
  assert.equal(statSync(file).mode&0o777,0o600)
  const readOnly=house.setup()
  readOnly.entities.push('light.other')
  assert.deepEqual(house.setup(),setup)
  await assert.rejects(house.configure({...connection,token:'invalid'}),/拒绝访问/)
  await assert.rejects(house.configure({...connection,entities:['light.other']}),/找不到/)
  assert.deepEqual(new House(dir,options).setup(),setup)
  chmodSync(file,0o644)
  assert.equal(new House(dir,options).setup().configured,false)
  assert.equal((await house.configure({clear:true})).configured,false)
  assert.equal(existsSync(file),false)
  await house.configure({...connection,url:'http://127.0.0.1:8123',entities:'light.living'})
  assert.equal(house.setup().url,'http://127.0.0.1:8123')
})

test('status reads use only whitelisted IDs, redact secrets and never request camera images',async t=>{
  const {house,state,calls,writes}=fixture(t)
  await house.configure(connection)
  calls.length=0
  assert.equal((await house.query('摄像头在线吗？','d')).text,'门口摄像头 · 待机')
  assert.match((await house.query('看看摄像头画面','d')).text,/不读取画面/)
  assert.deepEqual(calls.map(c=>c.path),['/api/states/camera.door'])
  state['camera.door'][1]='unavailable'
  state['light.bed'][0]=token
  delete state['light.living']
  const report=await house.query('家庭设备状态','d')
  assert.match(report.text,/室温 · 22.5℃/)
  assert.match(report.text,/门口摄像头 · 不可用/)
  assert.match(report.text,/light.living · 状态未知/)
  assert.ok(!JSON.stringify(report).includes(token)&&!report.text.includes('/private'))
  assert.deepEqual(writes(),[])
})

test('灯光巡检区分未关、已关、未知，疑问句不会触发操作',async t=>{
  const {house,writes,state}=fixture(t)
  await house.configure(connection)
  assert.match((await house.query('灯光是否没关？','d')).text,/1 盏灯还亮着，分别是 卧室灯/)
  state['light.bed'][1]='off'
  assert.match((await house.query('家里的灯关没关','d')).text,/都已关闭/)
  state['light.living'][1]='unavailable'
  const result=await house.query('哪些灯还开着？','d')
  assert.match(result.text,/1 盏状态未知/)
  assert.doesNotMatch(result.text,/都已关闭/)
  assert.equal(result.action,undefined)
  assert.equal(writes().length,0)
})

test('only the requesting device can confirm one exact light action once; then re-read it',async t=>{
  const {house,calls,writes,state}=fixture(t)
  await house.configure(connection)
  for(const text of ['请不要打开客厅灯','如果可以打开客厅灯','写一段打开客厅灯的代码','打开摄像头','开启风扇','请问如何调暗显示器']){
    assert.equal(await house.query(text,'d'),null)
  }
  for(const text of ['打开灯','关闭所有灯','打开走廊灯','打开 light.unknown']){
    assert.equal((await house.query(text,'d')).action,undefined)
  }
  const {action}=await house.query('请帮我打开客厅灯。','d')
  assert.equal(action.label,'打开客厅灯')
  await assert.rejects(house.confirm(action.id,'other'))
  assert.equal(writes().length,0)
  const outcomes=await Promise.allSettled([house.confirm(action.id,'d'),house.confirm(action.id,'d')])
  assert.equal(outcomes.filter(x=>x.status==='fulfilled').length,1)
  assert.match(outcomes.find(x=>x.status==='fulfilled').value.text,/客厅灯 · 已开启/)
  assert.equal(writes().length,1)
  assert.equal(writes()[0].path,'/api/services/light/turn_on')
  assert.deepEqual(JSON.parse(writes()[0].init.body),{entity_id:'light.living'})
  assert.equal(calls.at(-1).path,'/api/states/light.living')
  assert.equal(state['light.bed'][1],'on')
  const second=await house.query('把卧室灯关掉','d')
  await house.confirm(second.action.id,'d')
  assert.equal(writes().at(-1).path,'/api/services/light/turn_off')
  assert.equal(state['light.bed'][1],'off')
})

test('actions expire, clear on disconnect and fail on ambiguous or changed devices',async t=>{
  const {house,writes,state,advance}=fixture(t)
  await house.configure(connection)
  const propose=async()=> (await house.query('打开客厅灯','phone')).action.id
  let id=await propose()
  advance(60000)
  await assert.rejects(house.confirm(id,'phone'),/过期/)
  id=await propose()
  state['light.living'][0]='卧室灯'
  await assert.rejects(house.confirm(id,'phone'),/变化/)
  assert.equal((await house.query('关闭卧室灯','phone')).action,undefined)
  state['light.living'][0]='客厅灯'
  id=await propose()
  await house.configure({clear:true})
  await assert.rejects(house.confirm(id,'phone'))
  assert.equal(writes().length,0)
})

test('redirects and raw transport errors are contained; a service call cannot fake a verified state',async t=>{
  const {dir,house,options}=fixture(t)
  for(const fetch of [
    async()=>new Response(null,{status:302,headers:{Location:'https://other.test'}}),
    async()=>{throw Error(token)}
  ]){
    await assert.rejects(new House(dir,{fetch}).configure(connection),err=>!err.message.includes(token))
  }
  await house.configure({...connection,entities:['light.living']})
  options.ignore=true
  const {action}=await house.query('开灯','d')
  const result=await house.confirm(action.id,'d')
  assert.match(result.text,/暂未确认变更/)
  assert.match(result.text,/已关闭/)
})
