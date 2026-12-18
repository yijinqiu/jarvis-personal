import {test} from 'node:test'
import assert from 'node:assert/strict'
import {generateKeyPairSync,sign} from 'node:crypto'
import {mkdtempSync,rmSync} from 'node:fs'
import {tmpdir} from 'node:os'
import {join} from 'node:path'
import {Access} from '../server/access.mjs'
const state=t=>{
  const path=mkdtempSync(join(tmpdir(),'jarvis-auth-'))
  t.after(()=>rmSync(path,{recursive:true,force:true}))
  return path
}
const {publicKey,privateKey}=generateKeyPairSync('ec',{namedCurve:'prime256v1'})
const invite={name:'测试',key:publicKey.export({format:'jwk'})}
function proof(a,id,local=false){
  const {nonce}=a.challenge({id},local)
  const signature=sign('sha256',Buffer.from('jarvis-v1:'+id+':'+nonce),{key:privateKey,dsaEncoding:'ieee-p1363'}).toString('base64')
  return {id,signature}
}
test('parallel logins have independent, one-use, expiring challenges alongside legacy clients',t=>{
  const a=new Access(state(t))
  const {id}=a.enroll({...invite,code:a.issue(true),transient:true},true)
  const parallel=()=>{
    const {nonce}=a.challenge({id,parallel:true},true)
    const signature=sign('sha256',Buffer.from('jarvis-v1:'+id+':'+nonce),{key:privateKey,dsaEncoding:'ieee-p1363'}).toString('base64')
    return {id,nonce,signature}
  }
  const assertLogin=p=>assert.equal(a.check(a.login(p,true).token,true).id,id)
  const first=parallel(),second=parallel(),legacy=proof(a,id,true)
  assertLogin(second)
  assert.throws(()=>a.login(second,true),{status:401})
  assertLogin(legacy)
  assertLogin(first)
  const intact=parallel(),bad=parallel()
  assert.throws(()=>a.login({...bad,signature:intact.signature},true),{status:401})
  assert.throws(()=>a.login(bad,true),{status:401})
  assertLogin(intact)
  let now=Date.now()
  t.mock.method(Date,'now',()=>now)
  const expired=parallel()
  now+=50000
  const recent=parallel()
  now+=11000
  assert.throws(()=>a.login(expired,true),{status:401})
  assertLogin(recent)
  const burst=Array.from({length:9},parallel)
  assert.throws(()=>a.login(burst[0],true),{status:401})
  assertLogin(burst[1])
  a.revoke(id)
  assert.throws(()=>a.login(burst[2],true),{status:401})
})
test('fixed four-digit PIN needs an open window, five attempts, only one device, cannot grant local admin',t=>{
  const a=new Access(state(t))
  const code='0407'
  assert.throws(()=>a.issue(false))
  assert.throws(()=>a.setPin('x123'))
  assert.throws(()=>a.setPin('12345'))
  a.setPin(code)
  assert.throws(()=>a.enroll({...invite,code},false))
  a.issue(false)
  for(let i=0;i<5;i++)assert.throws(()=>a.enroll({...invite,code:'0101'},false))
  assert.throws(()=>a.enroll({...invite,code},false))
  a.issue(false)
  assert.throws(()=>a.enroll({...invite,code},true))
  const {id}=a.enroll({...invite,code},false)
  assert.throws(()=>a.enroll({...invite,code},false))
  assert.throws(()=>a.challenge({id},true))
  a.issue(false)
  a.pair.expires=0
  assert.throws(()=>a.enroll({...invite,code},false))
  a.issue(false)
  a.setPin('1234')
  assert.throws(()=>a.enroll({...invite,code:'1234'},false))
  a.issue(false)
  assert.throws(()=>a.enroll({...invite,code},false))
  a.enroll({...invite,code:'1234'},false)
})
test('Mac window uses a signed in-memory identity and never changes persisted device keys',t=>{
  const dir=state(t),a=new Access(dir)
  const first=a.issue(true)
  assert.throws(()=>a.enroll({...invite,code:first,transient:true},false))
  const {id}=a.enroll({...invite,code:first,transient:true},true)
  assert.throws(()=>a.enroll({...invite,code:first,transient:true},true))
  assert.throws(()=>a.challenge({id},false))
  assert.throws(()=>a.login({...proof(a,id,true),signature:'bad'},true))
  const {token}=a.login(proof(a,id,true),true)
  assert.equal(a.check(token,true).admin,true)
  assert.throws(()=>a.check(token,false))
  assert.equal(a.redeem(a.ticket(id).ticket,false),undefined)
  assert.equal(a.redeem(a.ticket(id).ticket,true).id,id)
  a.setPin('0407')
  a.issue(false)
  const paired=a.enroll({...invite,code:'0407',transient:true},false)
  assert.equal(a.state.devices.length,1)
  const b=new Access(dir)
  assert.throws(()=>b.challenge({id},true))
  assert.equal(b.device(paired.id,false).admin,false)
  a.revoke(id)
  assert.throws(()=>a.check(token,true))
})
test('restart preserves device keys, not tokens; proof and socket ticket cannot replay; revocation is per device',t=>{
  const dir=state(t),a=new Access(dir)
  a.setPin('0301')
  a.issue(false)
  const {id}=a.enroll({...invite,code:'0301'},false)
  const admin=a.enroll({...invite,code:a.issue(true)},true)
  const p=proof(a,id)
  const previous=a.login(p,false)
  assert.throws(()=>a.login(p,false))
  const b=new Access(dir)
  assert.throws(()=>b.check(previous.token,false))
  const {token}=b.login(proof(b,id),false)
  const owner=b.login(proof(b,admin.id,true),true)
  assert.equal(b.check(token,false).admin,false)
  assert.throws(()=>b.check(token,true))
  assert.throws(()=>b.check(owner.token,false))
  const {ticket}=b.ticket(id)
  assert.equal(b.redeem(ticket,false).id,id)
  assert.equal(b.redeem(ticket,false),undefined)
  const other=b.ticket(id)
  b.revoke(id)
  assert.equal(b.redeem(other.ticket,false),undefined)
  assert.throws(()=>b.check(token,false))
  assert.equal(b.check(owner.token,true).admin,true)
})
