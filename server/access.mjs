import {createHash, createPublicKey, randomBytes, randomInt, scryptSync, timingSafeEqual, verify} from 'node:crypto'
import {readFileSync, writeFileSync, renameSync, mkdirSync} from 'node:fs'
import {join} from 'node:path'

export function fail(message, status=400) { throw Object.assign(new Error(message),{status}) }
const random = () => randomBytes(32).toString('base64url')
const approvalLifetime=180000
const sameKey=(a,b)=>!!a&&!!b&&['x','y'].every(k=>typeof a[k]==='string'&&typeof b[k]==='string'
  &&Buffer.from(a[k],'base64url').equals(Buffer.from(b[k],'base64url')))

function approvalKey(key) {
  const coordinate=value=>typeof value==='string'&&/^[\w-]{43}$/.test(value)
    &&Buffer.from(value,'base64url').toString('base64url')===value
  if(key?.kty!=='EC'||key.crv!=='P-256'||!coordinate(key.x)||!coordinate(key.y)||'d' in key)
    fail('请提供新设备的 P-256 公钥')
  const pub={kty:'EC',crv:'P-256',x:key.x,y:key.y}
  try {
    const der=createPublicKey({key:pub,format:'jwk'}).export({type:'spki',format:'der'})
    return {key:pub,fingerprint:createHash('sha256').update(der).digest('hex')}
  } catch {fail('新设备的公钥无效')}
}

function validOrigin(origin) {
  try {
    const u=new URL(origin)
    return u.origin===origin&&(u.protocol==='https:'||
      (u.protocol==='http:'&&['127.0.0.1','[::1]','localhost'].includes(u.hostname)))
  } catch {return false}
}

// A private PIN installation may move to a different tailnet address. A device
// enrolled by approval is bound to its precise HTTPS origin, even after restart.
function allowedAt(device,origin) {
  if(!device)return false
  if(origin===undefined)return true
  if(!validOrigin(origin))return false
  return device.origin?device.origin===origin:!['relay.example.com','jarvis.relay.example.com'].includes(new URL(origin).hostname)
}
function matchesOrigin(record,origin) {
  return origin===undefined||record.origin===origin
}

export class Access {
  #approvals=new Map()
  #failures=new Map()
  constructor(dir) {
    mkdirSync(dir,{recursive:true, mode:0o700})
    this.file=join(dir,'devices.json')
    try {this.state=JSON.parse(readFileSync(this.file,'utf8'))}
    catch(e) {if(e.code!=='ENOENT') throw e; this.state={devices:[],roots:[]}}
    this.pending=new Map()
    this.sessions=new Map()
    this.tickets=new Map()
  }
  save(state) {
    const next=this.file+'.'+random()
    writeFileSync(next,JSON.stringify(state),{mode:0o600,flag:'wx'})
    renameSync(next,this.file)
    this.state=state
  }
  setPin(pin) {
    if(typeof pin!=='string'||!/^\d{4}$/.test(pin))fail('请在 Mac 上设置四位数字')
    const salt=random()
    const hash=scryptSync(pin,salt,32).toString('base64')
    this.save({...this.state,pin:{salt,hash}})
    this.pair=null
  }
  issue(local) {
    if(local){
      const code=random()
      this.bootstrap={code,expires:Date.now()+120000,attempts:6}
      return code
    }
    if(!this.state.pin)fail('请先在 Mac 上设置四位配对码')
    this.pair={expires:Date.now()+300000,attempts:5}
    return this.pair.expires
  }
  enroll({code,name,key,transient},local) {
    const slot=local?'bootstrap':'pair', invite=this[slot]
    const valid=invite && invite.expires>Date.now() && invite.attempts-- > 0 && typeof code==='string' &&
      (local ? invite.code===code : /^\d{4}$/.test(code) && timingSafeEqual(
        scryptSync(code,this.state.pin.salt,32), Buffer.from(this.state.pin.hash,'base64')))
    if(!valid)fail('配对码不正确或配对已关闭，请在 Mac mini 上检查',403)
    if(key?.kty!=='EC'||key.crv!=='P-256'||typeof name!=='string'||!name.trim())fail('设备信息不完整')
    const pub={kty:'EC',crv:'P-256',x:key.x,y:key.y}
    createPublicKey({key:pub,format:'jwk'})
    const device={id:random(),key:pub,name:name.trim().slice(0,40),admin:local,at:Date.now()}
    this[slot]=null
    // Only a local bootstrap can create a temporary Mac window identity.
    // Remote clients always use the existing persistent paired-device store.
    if(local&&transient===true)this.windowDevice=device
    else this.save({...this.state,devices:[...this.state.devices,device]})
    return {id:device.id}
  }
  device(id,local) {
    if(local&&this.windowDevice?.id===id&&id)return this.windowDevice
    return this.state.devices.find(d=>d.id===id&&(d.scope==='watch'?local===false:d.admin===local))
  }
  // Only the authenticated Mac administration route can change this grant.
  setApprover(id,enabled) {
    const target=this.device(id,false)
    if(!target||target.scope==='watch'||typeof enabled!=='boolean')fail('请选择已配对的控制设备')
    const devices=this.state.devices.map(d=>d===target?{...d,approver:enabled}:d)
    this.save({...this.state,devices})
    if(!enabled)this.#dropReviews(id)
    return {id,approver:enabled}
  }
  setManager(id,enabled){
    const target=this.device(id,false)
    if(!target||target.scope==='watch'||typeof enabled!=='boolean')fail('请选择已配对的管理设备')
    const changed={...target,manager:enabled}
    if(!enabled||target.manager!==true)delete changed.relayAndroid
    const devices=this.state.devices.map(d=>d===target?changed:d)
    this.save({...this.state,devices})
    if(!enabled)this.#dropReviews(id)
    return {id,manager:enabled}
  }
  setRelayAndroid(id,enabled,origin){
    if(typeof id!=='string'||!id||typeof enabled!=='boolean')fail('请选择中继管理设备及安卓权限。')
    const target=this.device(id,false)
    if(!origin||target?.origin!==origin||target.scope||target.manager!==true)
      fail('只能为已配对的中继管理设备设置安卓权限。',403)
    const changed={...target}
    if(enabled)changed.relayAndroid=true
    else delete changed.relayAndroid
    this.save({...this.state,devices:this.state.devices.map(d=>d===target?changed:d)})
    return {id,relayAndroid:enabled}
  }
  canApprove(device) {
    if(!device?.id)return false
    const current=this.device(device.id,device.admin===true)
    return !!current&&current.scope!=='watch'&&sameKey(current.key,device.key)&&(current.admin===true||current.approver===true||current.manager===true)
  }
  #dropReviews(id) {
    for(const request of this.#approvals.values()){
      request.reviewed.delete(id)
      if(request.approvedBy===id&&!request.id)request.status='denied'
    }
    this.#failures.delete(id)
  }
  clearApprovals(origin) {
    for(const [secret,request] of this.#approvals)
      if(origin===undefined||request.origin===origin)this.#approvals.delete(secret)
  }
  #alreadyRegistered(key) {
    return sameKey(key,this.windowDevice?.key)||this.state.devices.some(d=>sameKey(key,d.key))
  }
  startApproval({name,key,scope},origin) {
    this.prune()
    if(scope!==undefined&&scope!=='watch')fail('设备授权范围无效')
    const limits=scope==='watch'?{scope}:{}
    if(!validOrigin(origin))fail('请使用有效的网页入口',403)
    if(typeof name!=='string'||name.length>80||!/\p{L}/u.test(name)
       ||!/^[\p{L}\p{M}\p{N} ._()（）\-—·’']{1,40}$/u.test(name.trim()))
      fail('请填写简短的设备名称，不要包含网址或账号')
    if(this.#approvals.size>=24)fail('当前申请较多，请稍后重试',429)
    const pub=approvalKey(key)
    const active=[...this.#approvals.values()]
    if(this.#alreadyRegistered(pub.key)||active.some(r=>r.status!=='denied'&&sameKey(r.key,pub.key)))
      fail('此设备密钥已登记或正在申请',409)
    let code
    do {code=String(randomInt(100000000)).padStart(8,'0')} while(active.some(r=>r.code===code))
    const secret=random(),expires=Date.now()+approvalLifetime
    this.#approvals.set(secret,{...pub,...limits,code,name:name.trim(),origin,expires,status:'pending',reviewed:new Set()})
    return {code,secret,expires,...limits}
  }
  #lookup(code,device) {
    this.prune()
    if(!this.canApprove(device))fail('此设备没有审批权限',403)
    const failures=this.#failures.get(device.id)||{count:0,expires:Date.now()+approvalLifetime}
    if(failures.count>=5)fail('错误次数过多，请稍后再试',429)
    const found=typeof code==='string'&&/^\d{8}$/.test(code)&&
      [...this.#approvals.values()].find(r=>r.status==='pending'&&r.code===code)
    if(!found){
      failures.count++
      this.#failures.set(device.id,failures)
      fail('申请码无效或已过期',404)
    }
    return found
  }
  reviewApproval(code,device) {
    const request=this.#lookup(code,device)
    request.reviewed.add(device.id)
    const {name,origin,expires,fingerprint}=request
    return {code,name,origin,expires,fingerprint,...(request.scope?{scope:request.scope}:{})}
  }
  decideApproval({code,fingerprint,approve,manager=false},device) {
    if(typeof manager!=='boolean'||manager&&(!device?.admin||device.id!==this.windowDevice?.id))
      fail('仅 Mac 主窗口可指定管理设备',403)
    const request=this.#lookup(code,device)
    if(request.scope==='watch'&&manager)fail('手表不能设为管理设备',403)
    if(!request.reviewed.has(device.id)||request.fingerprint!==fingerprint||typeof approve!=='boolean')
      fail('请先核对设备和指纹，再确认本次申请',403)
    if(approve&&this.#alreadyRegistered(request.key))fail('此设备密钥已登记',409)
    request.status=approve?'approved':'denied'
    if(approve){request.approvedBy=device.id;request.manager=manager}
    return {status:request.status}
  }
  pollApproval({secret},origin) {
    this.prune()
    const request=this.#approvals.get(secret)
    if(!request||request.origin!==origin)fail('申请无效或已过期，请重新申请',404)
    if(request.status!=='approved')return {status:request.status}
    // Persist only on collection. An abandoned approval grants no access.
    // Repeated polls return the same public ID, never a session or login token.
    if(!request.id){
      const reviewer=this.device(request.approvedBy,true)||this.device(request.approvedBy,false)
      if(!this.canApprove(reviewer)||this.#alreadyRegistered(request.key)){
        request.status='denied'
        return {status:'denied'}
      }
      // Older hosts match admin === false for a full remote controller.
      // Leave that flag absent for a watch so a downgrade cannot elevate it.
      const device={id:random(),name:request.name,key:request.key,origin:request.origin,at:Date.now(),
        ...(request.scope?{scope:request.scope}:{admin:false}),...(request.manager?{manager:true}:{})}
      this.save({...this.state,devices:[...this.state.devices,device]})
      request.id=device.id
    }
    if(!this.device(request.id,false))return {status:'denied'}
    return {status:'approved',id:request.id,...(request.scope?{scope:request.scope}:{})}
  }
  challenge({id,parallel},local,origin) {
    this.prune()
    const device=this.device(id,local)
    if(!allowedAt(device,origin))fail('请重新配对设备',401)
    // Every current window signs its own nonce. A suspended window must not
    // block the other windows. Old clients still use one unnamed challenge.
    const nonce=random(),now=Date.now(),expires=now+60000,entry=origin??device.origin
    const previous=this.pending.get(id)
    const requests=previous&&previous.origin===entry?previous.requests.filter(r=>
      r.expires>now&&(parallel===true||r.parallel)):[]
    requests.push({nonce,expires,parallel:parallel===true})
    this.pending.set(id,{origin:entry,expires,requests:requests.slice(-8)})
    return {nonce}
  }
  login({id,nonce,signature},local,origin) {
    const pending=this.pending.get(id),d=this.device(id,local)
    if(!pending||!matchesOrigin(pending,origin)||!allowedAt(d,origin))fail('设备签名校验失败',401)
    const index=pending.requests.findIndex(r=>r.parallel?r.nonce===nonce:nonce===undefined)
    if(index<0)fail('设备签名校验失败',401)
    const [request]=pending.requests.splice(index,1)
    if(!pending.requests.length)this.pending.delete(id)
    if(request.expires<=Date.now()||!verify('sha256',Buffer.from('jarvis-v1:'+id+':'+request.nonce),
      {key:createPublicKey({key:d.key,format:'jwk'}),dsaEncoding:'ieee-p1363'},Buffer.from(signature,'base64url')))
      fail('设备签名校验失败',401)
    const token=random()
    this.sessions.set(token,{id,origin:origin??pending.origin,expires:Date.now()+3600000})
    return {token}
  }
  check(token,local,origin) {
    const session=this.sessions.get(token)
    const d=this.device(session?.id,local)
    if(!session||!matchesOrigin(session,origin)||!allowedAt(d,origin)||session.expires<=Date.now())
      fail('登录已过期',401)
    return d
  }
  revoke(id) {
    if(this.windowDevice?.id===id)this.windowDevice=undefined
    else this.save({...this.state,devices:this.state.devices.filter(d=>d.id!==id)})
    for(const m of [this.sessions,this.tickets])for(const [k,v] of m)if(v.id===id)m.delete(k)
    this.pending.delete(id)
    this.#dropReviews(id)
  }
  ticket(id,origin) {
    this.prune()
    const device=this.device(id,false)||this.device(id,true)
    if(device?.scope==='watch')fail('手表没有远控权限',403)
    if(!allowedAt(device,origin))fail('请重新配对设备',401)
    const ticket=random()
    this.tickets.set(ticket,{id,origin:origin??device.origin,expires:Date.now()+15000})
    return {ticket}
  }
  redeem(ticket,local,origin) {
    const t=this.tickets.get(ticket)
    if(!t||!matchesOrigin(t,origin))return
    this.tickets.delete(ticket)
    const d=this.device(t.id,local)
    if(t.expires>Date.now()&&allowedAt(d,origin))return d
  }
  prune() {
    const now=Date.now()
    for(const m of [this.pending,this.sessions,this.tickets,this.#approvals,this.#failures])
      for(const [k,v] of m)if(v.expires<=now)m.delete(k)
  }
}
