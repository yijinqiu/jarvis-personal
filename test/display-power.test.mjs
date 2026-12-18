import test from 'node:test'
import assert from 'node:assert/strict'
import {DisplayPower} from '../server/display-power.mjs'

const root='/Applications/贾维斯.app/Contents/Resources/service'
const probe='/Applications/贾维斯.app/Contents/Helpers/DisplayState'
const allow=()=>{}
function fixture(reports,overrides={}){
  let now=0
  const calls=[]
  const power=new DisplayPower({
    root,platform:'darwin',now:()=>now,
    sleep:async ms=>{now+=ms;overrides.duringWait?.()},
    executor:async(file,args,options)=>{
      calls.push({file,args,options})
      if(file.endsWith('/DisplayState')){
        const stdout=await reports.shift()
        if(stdout instanceof Error)throw stdout
        return {stdout}
      }
      return overrides.write?.()??{stdout:''}
    },
    ...overrides.settings
  })
  return {power,calls,advance:ms=>{now+=ms},writes:()=>calls.filter(c=>!c.file.endsWith('/DisplayState')).map(c=>[c.file,c.args])}
}
const sleepCommand=['/usr/bin/pmset',['displaysleepnow']]
const wakeCommand=['/usr/bin/caffeinate',['-u','-t','1']]
test('亮着任一屏幕时只发一次熄屏指令，全熄时只发一次亮屏指令，并在复查后给出结果',async()=>{
  for(const [before,after,command,phrase] of [
    ['1:on','1:off',sleepCommand,/已熄屏/],
    ['1:off,17:on','1:off,17:off',sleepCommand,/已熄屏/],
    ['1:off,17:off','1:on,17:on',wakeCommand,/已点亮/]
  ]){
    const f=fixture([before+'\n',before,before,new Error('temporary failure'),after])
    const {text}=await f.power.toggle(allow)
    assert.match(text,phrase)
    assert.deepEqual(f.writes(),[command])
    assert.equal(f.calls.length,6)
    for(const {file,args,options} of f.calls){
      if(file!==command[0]){assert.equal(file,probe);assert.deepEqual(args,[])}
      assert.equal(options.shell,false)
      assert.ok(options.timeout>0&&options.timeout<=2500)
      assert.equal(options.cwd,'/')
    }
  }
})
test('无显示器、状态无效或两次读数不一致时拒绝切换',async()=>{
  for(const reports of [
    [''],[undefined],[null],['\n'],['1'],['1:off,'],['1:unknown'],['1:off\n2:on'],
    ['0:off'],['1:off,1:off'],['2:on,1:off'],['4294967296:off'],['1:on; whoami'],
    [new Error('private/secret')],['1:off','1:on'],['1:on','2:on'],['1:on',new Error('secret')]
  ]){
    const f=fixture(reports)
    await assert.rejects(f.power.toggle(allow),e=>e.status===409&&!e.message.includes('secret'))
    assert.deepEqual(f.writes(),[])
  }
})
test('切换后读数不明确、硬件断开或状态未变，不重复发指令、不误报成功',async()=>{
  for(const reports of [['2:on'],['1:off','1:off'],['bad'],[new Error('secret')]]){
    const f=fixture(['1:off','1:off',...reports])
    await assert.rejects(f.power.toggle(allow),{status:409,message:/无法核实结果/})
    assert.deepEqual(f.writes(),[wakeCommand])
  }
  const f=fixture(['1:on','1:on'],{write(){throw Error('secret')}})
  await assert.rejects(f.power.toggle(allow),e=>e.status===502&&!e.message.includes('secret'))
  await assert.rejects(f.power.toggle(allow),{status:429})
  assert.deepEqual(f.writes(),[sleepCommand])
})
test('并发点击与短时重复请求不能把屏幕切回原状态，冷却后再读取当前状态',async()=>{
  const gate=Promise.withResolvers()
  const f=fixture([gate.promise,'1:on','1:off','1:off','1:off','1:on'])
  const first=f.power.toggle(allow)
  await assert.rejects(f.power.toggle(allow),{status:429})
  gate.resolve('1:on')
  await first
  await assert.rejects(f.power.toggle(allow),{status:429})
  assert.deepEqual(f.writes(),[sleepCommand])
  f.advance(1801)
  await f.power.toggle(allow)
  assert.deepEqual(f.writes(),[sleepCommand,wakeCommand])
})
test('需要有效同步权限，执行前或获取结果前被撤权立即停止',async()=>{
  const f=fixture([])
  for(const check of [undefined,()=>false,async()=>true,async()=>{throw Error('denied')}])
    await assert.rejects(f.power.toggle(check),{status:403})
  assert.deepEqual(f.calls,[])
  let allowed=true
  const revoke=()=>{allowed=false}
  const check=()=>{if(!allowed)throw Object.assign(Error('revoked'),{status:403})}
  const early=fixture(['1:on','1:on'],{duringWait:revoke})
  await assert.rejects(early.power.toggle(check),{status:403,message:'revoked'})
  assert.deepEqual(early.writes(),[])
  allowed=true
  const late=fixture(['1:off','1:off','1:on'],{write:revoke})
  await assert.rejects(late.power.toggle(check),{status:403,message:'revoked'})
  assert.deepEqual(late.writes(),[wakeCommand])
})
test('开发模式只运行固定探测器，其他平台不调用系统命令',async()=>{
  const dev=fixture(['1:off','1:off','1:on'],{settings:{root:'/dev folder'}})
  await dev.power.toggle(allow)
  assert.equal(dev.calls[0].file,'/dev folder/build/DisplayState')
  const other=fixture([],{settings:{platform:'linux'}})
  await assert.rejects(other.power.toggle(allow),{status:503})
  assert.deepEqual(other.calls,[])
})
