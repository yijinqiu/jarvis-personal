import test from 'node:test'
import assert from 'node:assert/strict'
import {createHash,generateKeyPairSync,sign} from 'node:crypto'
import {mkdtempSync,rmSync,readFileSync} from 'node:fs'
import {join} from 'node:path'
import {tmpdir} from 'node:os'
import {Access} from '../server/access.mjs'

const relay='https://relay.example.com'
const privateURL='https://mac.sample.ts.net:8443'
const renamed='https://mini.sample.ts.net:8443'
function keys(name='Windows PC'){
  const {publicKey,privateKey}=generateKeyPairSync('ec',{namedCurve:'prime256v1'})
  const key=publicKey.export({format:'jwk'})
  const fingerprint=createHash('sha256').update(publicKey.export({type:'spki',format:'der'})).digest('hex')
  return {name,key,fingerprint,proof(id,{nonce}){
    const signature=sign('sha256',Buffer.from('jarvis-v1:'+id+':'+nonce),
      {key:privateKey,dsaEncoding:'ieee-p1363'}).toString('base64url')
    return {id,signature}
  }}
}
function fixture(t){
  const dir=mkdtempSync(join(tmpdir(),'jarvis-approval-'))
  t.after(()=>rmSync(dir,{force:true,recursive:true}))
  const a=new Access(dir)
  const owner=a.enroll({...keys('Mac'),code:a.issue(true),transient:true},true)
  const mac=a.device(owner.id,true)
  const phoneKeys=keys('iPhone')
  a.setPin('0042')
  a.issue(false)
  const phone=a.device(a.enroll({...phoneKeys,code:'0042'},false).id,false)
  return {dir,a,mac,phone,phoneKeys}
}

test('trusted phone reviews one key, approves it and a new PC still needs the matching signature',t=>{
  const {a,dir,mac,phone}=fixture(t)
  const pc=keys('Windows PC')
  const request=a.startApproval({...pc,admin:true,approver:true},relay)
  assert.match(request.code,/^\d{8}$/)
  assert.match(request.secret,/^[\w-]{43}$/)
  assert.throws(()=>a.pollApproval({secret:request.code},relay))
  assert.throws(()=>a.pollApproval(request,privateURL))
  assert.deepEqual(a.pollApproval(request,relay),{status:'pending'})
  assert.ok(a.canApprove(mac))
  assert.ok(!a.canApprove({...phone,approver:true}))
  assert.throws(()=>a.setApprover(mac.id,true))
  assert.throws(()=>a.setApprover(phone.id,'true'))
  assert.throws(()=>a.reviewApproval(request.code,phone),{status:403})
  a.setApprover(phone.id,true)
  const reviewer=a.device(phone.id,false)
  assert.ok(a.canApprove(reviewer))
  const details=a.reviewApproval(request.code,reviewer)
  assert.deepEqual(details,{code:request.code,origin:relay,expires:request.expires,
    name:pc.name,fingerprint:pc.fingerprint})
  const decision={...details,approve:true}
  assert.throws(()=>a.decideApproval(decision,mac),{status:403})
  assert.throws(()=>a.decideApproval({...decision,fingerprint:'wrong'},reviewer),{status:403})
  assert.throws(()=>a.decideApproval({...decision,approve:'true'},reviewer),{status:403})
  assert.deepEqual(a.decideApproval(decision,reviewer),{status:'approved'})
  assert.throws(()=>a.decideApproval(decision,reviewer))
  const result=a.pollApproval(request,relay)
  assert.equal(result.status,'approved')
  assert.deepEqual(a.pollApproval(request,relay),result)
  assert.equal(a.state.devices.length,2)
  const {id}=result
  assert.equal(a.device(id,false).origin,relay)
  assert.equal(a.device(id,true),undefined)
  assert.equal(a.canApprove(a.device(id,false)),false)
  assert.throws(()=>a.challenge({id},false,privateURL))
  assert.throws(()=>a.login(keys().proof(id,a.challenge({id},false,relay)),false,relay))
  const {token}=a.login(pc.proof(id,a.challenge({id},false,relay)),false,relay)
  assert.equal(a.check(token,false,relay).id,id)
  assert.throws(()=>a.check(token,false,privateURL))
  assert.throws(()=>a.ticket(id,privateURL))
  const file=readFileSync(a.file,'utf8')
  assert.ok(!file.includes(request.secret)&&!file.includes(token))
  const restarted=new Access(dir)
  assert.ok(restarted.canApprove(restarted.device(phone.id,false)))
  assert.equal(restarted.device(id,false).origin,relay)
  assert.throws(()=>restarted.check(token,false,relay))
  assert.throws(()=>restarted.pollApproval(request,relay))
  a.revoke(id)
  assert.throws(()=>a.check(token,false,relay))
  assert.deepEqual(a.pollApproval(request,relay),{status:'denied'})
  assert.equal(a.device(id,false),undefined)
})

test('PIN identities can sign in again after renaming a private host but cannot enter the public portal',t=>{
  const {a,phone:{id},phoneKeys}=fixture(t)
  assert.throws(()=>a.challenge({id},false,relay))
  const signed=phoneKeys.proof(id,a.challenge({id},false,privateURL))
  assert.throws(()=>a.login(signed,false,renamed))
  const {token}=a.login(signed,false,privateURL)
  assert.equal(a.check(token,false,privateURL).id,id)
  assert.throws(()=>a.check(token,false,renamed))
  assert.throws(()=>a.check(token,false,relay))
  assert.throws(()=>a.ticket(id,relay))
  const {ticket}=a.ticket(id,privateURL)
  assert.equal(a.redeem(ticket,false,relay),undefined)
  assert.equal(a.redeem(ticket,false,renamed),undefined)
  assert.equal(a.redeem(ticket,false,privateURL).id,id)
  assert.equal(a.redeem(ticket,false,privateURL),undefined)
  const newLogin=a.login(phoneKeys.proof(id,a.challenge({id},false,renamed)),false,renamed)
  assert.equal(a.check(newLogin.token,false,renamed).id,id)
  assert.ok(!('origin' in a.device(id,false)))
})

test('denial, withdrawing approval privileges and revoking a reviewer prevent enrollment',t=>{
  const {a,mac,phone}=fixture(t)
  a.setApprover(phone.id,true)
  const rejected=a.startApproval(keys(),relay)
  const review=a.reviewApproval(rejected.code,phone)
  a.decideApproval({...review,approve:false},phone)
  assert.deepEqual(a.pollApproval(rejected,relay),{status:'denied'})
  const pending=a.startApproval(keys(),relay)
  const decision={...a.reviewApproval(pending.code,phone),approve:true}
  a.setApprover(phone.id,false)
  assert.throws(()=>a.decideApproval(decision,phone),{status:403})
  a.setApprover(phone.id,true)
  assert.throws(()=>a.decideApproval(decision,phone),{status:403})
  a.reviewApproval(pending.code,phone)
  a.decideApproval(decision,phone)
  a.revoke(phone.id)
  assert.ok(!a.canApprove(phone))
  assert.deepEqual(a.pollApproval(pending,relay),{status:'denied'})
  assert.equal(a.state.devices.length,0)
  const other=a.startApproval(keys('MacBook'),privateURL)
  a.clearApprovals(relay)
  assert.throws(()=>a.pollApproval(rejected,relay))
  assert.equal(a.reviewApproval(other.code,mac).origin,privateURL)
  a.clearApprovals()
  assert.throws(()=>a.pollApproval(other,privateURL))
})

test('invalid and previously registered keys cannot be enrolled through an approval',t=>{
  const {a,phoneKeys,mac}=fixture(t)
  const draft=keys()
  const zero=Buffer.alloc(32).toString('base64url')
  for(const key of [phoneKeys.key,mac.key,{...draft.key,d:'private'},
    {...draft.key,x:zero,y:zero},{...draft.key,crv:'P-384'},{...draft.key,x:'bad'}]){
    assert.throws(()=>a.startApproval({name:'PC',key},relay))
  }
  for(const name of ['','   ','www@host','PC\n批准','设备\u202e测试','<script>','x'.repeat(41)])
    assert.throws(()=>a.startApproval({...draft,name},relay))
  for(const origin of ['http://example.test','https://user:secret@host','https://host/?token=123'])
    assert.throws(()=>a.startApproval(draft,origin))
  const request=a.startApproval(draft,relay)
  assert.throws(()=>a.startApproval(draft,privateURL),{status:409})
  const details=a.reviewApproval(request.code,mac)
  a.issue(false)
  a.enroll({...draft,code:'0042'},false)
  assert.throws(()=>a.decideApproval({...details,approve:true},mac),{status:409})
})

test('pending requests are bounded, expire after three minutes and rate-limit wrong reviewer codes',t=>{
  const {a,mac}=fixture(t)
  const now=Date.now()
  t.mock.method(Date,'now',()=>now)
  const request=a.startApproval(keys(),relay)
  assert.equal(request.expires,now+180000)
  const wrong=request.code==='00000000'?'00000001':'00000000'
  for(let n=0;n<5;n++)assert.throws(()=>a.reviewApproval(wrong,mac),{status:404})
  assert.throws(()=>a.reviewApproval(request.code,mac),{status:429})
  for(let i=1;i<24;i++)a.startApproval(keys(),relay)
  assert.throws(()=>a.startApproval(keys(),relay),{status:429})
  Date.now.mock.mockImplementation(()=>now+180000)
  assert.throws(()=>a.pollApproval(request,relay))
  assert.throws(()=>a.reviewApproval(request.code,mac),{status:404})
  const next=a.startApproval(keys(),relay)
  const info=a.reviewApproval(next.code,mac)
  a.decideApproval({...info,approve:true},mac)
  Date.now.mock.mockImplementation(()=>now+360001)
  assert.throws(()=>a.pollApproval(next,relay))
  assert.equal(a.state.devices.length,1)
})

test('only the local native reviewer can delegate manager rights during enrollment',t=>{
  const {a,mac,phone}=fixture(t)
  a.setApprover(phone.id,true)
  const request=a.startApproval(keys('iPhone'),relay)
  const review=a.reviewApproval(request.code,phone)
  assert.throws(()=>a.decideApproval({...review,approve:true,manager:true},phone),{status:403})
  assert.throws(()=>a.decideApproval({...review,approve:true,manager:true},{...mac,id:'other'}),{status:403})
  a.reviewApproval(request.code,mac)
  a.decideApproval({...review,approve:true,manager:true},mac)
  assert.equal(a.state.devices.length,1)
  const {id}=a.pollApproval(request,relay)
  assert.equal(a.device(id,false).manager,true)
  assert.ok(a.canApprove(a.device(id,false)))
  assert.throws(()=>a.challenge({id:phone.id},false,relay))
})
