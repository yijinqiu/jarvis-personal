import test from 'node:test'
import assert from 'node:assert/strict'
import {AndroidControl} from '../server/android-control.mjs'

const launch={op:'launch',app:'qinlin'},home={op:'key',key:'home'}
function fixture({ready=true,result='doorTapped',wait=async()=>{},onHome=async()=>({home:true})}={}){
  const calls=[]
  let time=1
  const control=new AndroidControl({
    async status(){return {ready,running:ready,installed:true}},
    async action(body,guard,_local,options){
      guard();calls.push(body)
      if(body.key==='home'){assert.equal(options?.afterDoor,true);return onHome(guard)}
    },
    async shortcut(key,guard){guard();calls.push(key);if(result instanceof Error)throw result;return result}
  },{now:()=>time,sleep:wait})
  return {calls,control,advance:ms=>{time+=ms}}
}

test('安卓尚未开机时快捷键只启动手机，不排队开门',async()=>{
  const {control,calls}=fixture({ready:false})
  assert.match((await control.shortcut('door',()=>{})).text,/再点/)
  assert.deepEqual(calls,[{op:'start'}])
})

test('单击只点一次，阻止并发与连点，结果只表示已点按',async()=>{
  const {control,calls,advance}=fixture()
  const first=control.shortcut('door',()=>{})
  await assert.rejects(control.shortcut('lights',()=>{}),{status:429})
  assert.match((await first).text,/已点按.*安卓已返回桌面/)
  advance(7999)
  await assert.rejects(control.shortcut('door',()=>{}),{status:429})
  assert.deepEqual(calls,[launch,'door',home])
  advance(1)
  await control.shortcut('door',()=>{})
  assert.deepEqual(calls,[launch,'door',home,launch,'door',home])
})

test('打开应用后失去授权或等待过久时，不继续点击',async()=>{
  for(const revoke of [true,false]){
    let allowed=true
    const {control,calls,advance}=fixture({wait:async()=>{if(revoke)allowed=false;else advance(15000)}})
    await assert.rejects(control.shortcut('door',()=>{if(!allowed)throw Error('撤权')}),revoke?/撤权/:/等待过久/)
    assert.deepEqual(calls,revoke?[launch]:[launch,home])
  }
})

test('门卡不可用、回执不明确或安卓超时仍收尾，绝不补点开门',async()=>{
  for(const result of ['doorUnavailable','unknown',Object.assign(Error('响应超时'),{status:504})]){
    const {control,calls}=fixture({result})
    const action=control.shortcut('door',()=>{})
    if(result instanceof Error)await assert.rejects(action,{status:504})
    else{
      const receipt=await action
      assert.match(receipt.text,/安卓已返回桌面/)
      assert.doesNotMatch(receipt.text,/已点按/)
      assert.equal(receipt.inspect,true)
    }
    assert.deepEqual(calls,[launch,'door',home])
    await assert.rejects(control.shortcut('door',()=>{}),{status:429})
  }
})

test('页面断连或票据过期仅允许桌面收尾，登录失效或撤权后不再发送按键',async()=>{
  for(const reason of ['断连','票据过期','撤权','登录失效']){
    for(const phase of [1200,900]){
      let expired=false
      const {control,calls}=fixture({wait:async ms=>{if(ms===phase)expired=true}})
      const check=()=>{if(expired)throw Error(reason)}
      const revoked=reason==='撤权'||reason==='登录失效'
      const checkHome=()=>{if(revoked)check()}
      await assert.rejects(control.shortcut('door',check,checkHome),{message:reason})
      assert.deepEqual(calls,[launch,...phase===900?['door']:[],...revoked?[]:[home]])
    }
  }
})

test('返回桌面耗时期间不接受新操作，失败时保留点按回执并提示核对',async()=>{
  for(const fails of [true,false]){
    const started=Promise.withResolvers(),release=Promise.withResolvers()
    const {control,calls}=fixture({onHome:async()=>{
      started.resolve()
      await release.promise
      if(fails)throw Error('按键超时')
      return {home:false}
    }})
    const receipt=control.shortcut('door',()=>{})
    await started.promise
    await assert.rejects(control.shortcut('lights',()=>{}),{status:429})
    await assert.rejects(control.handle({op:'key',key:'back'},'owner',()=>{}),/正在处理/)
    release.resolve()
    const message=await receipt
    assert.match(message.text,/已点按.*未能确认安卓已返回桌面/)
    assert.equal(message.inspect,true)
    assert.deepEqual(calls,[launch,'door',home])
  }
})

test('米家家庭、照明或结果不明时提示核对，不误报已全关',async()=>{
  for(const result of ['lightsHome','lightsPartial','lightsUnavailable','lightsScroll','unknown','doorTapped']){
    const {control,calls}=fixture({result})
    const response=await control.shortcut('lights',()=>{})
    assert.equal(response.inspect,true)
    assert.doesNotMatch(response.text,/米家已复查|无需操作/)
    assert.deepEqual(calls,[{op:'launch',app:'mihome'},'lights'])
  }
})
