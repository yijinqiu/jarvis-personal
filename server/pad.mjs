import {randomBytes, timingSafeEqual} from 'node:crypto'

const random=()=>randomBytes(32).toString('base64url')
const token=/^[A-Za-z0-9_-]{43}$/
const active=new Set(['pending','ready'])
const leaseMs=15_000, requestMs=90_000, retentionMs=60_000
const fail=(message,status=400)=>{throw Object.assign(Error(message),{status})}
const fields={list:[],send:['target','text'],status:['id'],cancel:['id'],poll:['platform','claim'],
  respond:['id','status','claim'],leave:[]}
const name=d=>String(d.name||'已授权设备').replace(/[\p{Cc}\p{Cf}]/gu,'').slice(0,40)
const principal=(context)=>({id:context.id,local:context.local,origin:context.origin})
const key=p=>p.origin+'\0'+p.id
const same=(a,b)=>a.id===b.id&&a.local===b.local&&a.origin===b.origin
const seconds=(until,now)=>Math.max(0,Math.ceil((until-now)/1000))
const ownsClaim=(request,value)=>typeof value==='string'&&token.test(value)&&
  timingSafeEqual(Buffer.from(request.claim),Buffer.from(value))
function command(value){
  if(typeof value!=='string'||!value.isWellFormed()||/[\p{Cc}\p{Cf}<>]/u.test(value))
    fail('请输入单条纯文本指令，不含网址、标记或控制字符')
  const text=value.trim(), normalized=text.normalize('NFKC')
  if(!text||[...text].length>180)fail('iPad 指令须为 1 至 180 字')
  if(/[a-z][a-z0-9+.-]*\s*:/i.test(normalized)||/www\./i.test(normalized)||
    /(?:[a-z0-9-]+\.)+[a-z]{2,63}\b/i.test(normalized)||/(?:\d{1,3}\.){3}\d{1,3}/.test(normalized)||
    /[\\/]{2}/.test(normalized))fail('iPad 指令不接受网址，请用应用或已绑定场景名称')
  return text
}

/** A single installation's short-lived, in-memory inbox. This module never
 * opens URLs, executes commands or trusts body-supplied device identities.
 * readDevice must return current Access.device(id, local), including revocations.
 * Callers authenticate each request and supply id/local/origin independently.
 * platform is a UI declaration, not hardware attestation; it never grants rights.
 */
export class Pad {
  #readDevice; #now; #last=0
  #receivers=new Map(); #requests=new Map(); #rates=new Map()
  constructor({readDevice,now=Date.now}={}){
    if(typeof readDevice!=='function'||typeof now!=='function')fail('iPad 服务配置无效')
    this.#readDevice=readDevice;this.#now=now
  }
  #current(p,sender=false){
    if(!p||typeof p.id!=='string'||typeof p.origin!=='string'||typeof p.local!=='boolean')return
    const d=this.#readDevice(p.id,p.local)
    if(!d||d.admin!==p.local||(d.origin&&d.origin!==p.origin)||sender&&!(p.local||d.manager===true))return
    return d
  }
  #time(){
    const now=this.#now()
    if(!Number.isFinite(now)||now<this.#last){this.close();fail('设备时钟发生变化，请重新连接 iPad',503)}
    this.#last=now
    for(const [id,r] of this.#receivers)
      if(r.until<=now||!this.#current(r.owner))this.#receivers.delete(id)
    for(const [id,r] of this.#requests){
      if(active.has(r.status)){
        if(r.until<=now)r.status='expired'
        else if(!this.#current(r.sender,true)||!this.#current(r.receiver))r.status='cancelled'
        else if(!this.#receivers.has(r.target))r.status='expired'
      }
      if(r.until+retentionMs<=now)this.#requests.delete(id)
    }
    for(const [id,r] of this.#rates)if(r.until<=now)this.#rates.delete(id)
    return now
  }
  #sender(context){
    const d=this.#current(context,true)
    if(!d)fail('仅 Mac 本机或当前管理设备可向 iPad 发送指令',403)
    return d
  }
  #receiver(context){
    const entry=[...this.#receivers.values()].find(r=>same(r.owner,context))
    if(context.local||!entry)fail('请在已授权 iPad 的前台页面重新连接接收',409)
    return entry
  }
  #rate(id,now){
    const r=this.#rates.get(id)||{count:0,last:-Infinity,until:now+60_000}
    if(now-r.last<5000||r.count>=6)fail('发送过于频繁，请稍后重试',429)
    return r
  }
  handle(input,context){
    const now=this.#time()
    if(!this.#current(context))fail('设备授权已失效，请重新连接',401)
    if(!input||input.mode!=='pad'||!Object.hasOwn(fields,input.op))fail('未知的 iPad 操作')
    const allowed=new Set(['mode','op',...fields[input.op]])
    if(Object.keys(input).some(k=>!allowed.has(k)))fail('iPad 操作参数无效')
    switch(input.op){
      case 'list': {
        this.#sender(context)
        return {targets:[...this.#receivers.values()]
          .filter(r=>r.owner.id!==context.id&&(context.local||r.owner.origin===context.origin))
          .map(r=>({id:r.id,name:name(this.#current(r.owner))}))}
      }
      case 'poll': {
        if(context.local||input.platform!=='iPad')fail('请在已授权 iPad 的前台页面启用接收',403)
        let receiver=[...this.#receivers.values()].find(r=>same(r.owner,context))
        if(!receiver){
          if(this.#receivers.size>=16)fail('当前接收设备较多，请稍后重试',429)
          receiver={id:random(),owner:principal(context),until:0};this.#receivers.set(receiver.id,receiver)
        }
        receiver.until=now+leaseMs
        if(Object.hasOwn(input,'claim')){
          const held=[...this.#requests.values()].find(r=>r.target===receiver.id&&r.status==='ready')
          return {ready:!!held&&ownsClaim(held,input.claim)}
        }
        const request=[...this.#requests.values()].find(r=>r.target===receiver.id&&r.status==='pending')
        return {request:request?{id:request.id,from:name(this.#current(request.sender,true)),text:request.text,ttl:seconds(request.until,now)}:null}
      }
      case 'leave': {
        if(context.local)fail('本机不是 iPad 接收端',403)
        this.#drop(r=>same(r.owner,context))
        return {status:'cancelled'}
      }
      case 'send': {
        this.#sender(context)
        const text=command(input.text)
        const receiver=typeof input.target==='string'?this.#receivers.get(input.target):undefined
        if(!receiver||receiver.owner.id===context.id||!context.local&&receiver.owner.origin!==context.origin)
          fail('该 iPad 已离线或不属于当前入口，请刷新接收端列表',409)
        if([...this.#requests.values()].some(r=>active.has(r.status)&&(r.target===receiver.id||same(r.sender,context))))
          fail('已有指令等待 iPad 处理，请先完成或取消',429)
        if(this.#requests.size>=128)fail('待处理记录较多，请稍后重试',429)
        const sendKey='s:'+key(context),targetKey='r:'+key(receiver.owner)
        const senderRate=this.#rate(sendKey,now),receiverRate=this.#rate(targetKey,now)
        const request={id:random(),sender:principal(context),receiver:receiver.owner,target:receiver.id,text,status:'pending',until:now+requestMs}
        for(const [id,r] of [[sendKey,senderRate],[targetKey,receiverRate]]){
          r.last=now;r.count++;this.#rates.set(id,r)
        }
        this.#requests.set(request.id,request)
        return {id:request.id,status:'pending',ttl:requestMs/1000}
      }
      case 'status':
      case 'cancel': {
        this.#sender(context)
        const request=typeof input.id==='string'?this.#requests.get(input.id):undefined
        if(!request||!same(request.sender,context))return {status:'missing'}
        if(input.op==='cancel'){
          if(request.status==='ready')fail('iPad 已领取，请在接收端取消本次操作',409)
          if(request.status==='pending')request.status='cancelled'
        }
        return {status:request.status}
      }
      case 'respond': {
        if(!['ready','opened','rejected','unsupported'].includes(input.status))fail('接收状态无效')
        const receiver=this.#receiver(context)
        const request=typeof input.id==='string'?this.#requests.get(input.id):undefined
        if(!request||!same(request.receiver,context)||request.target!==receiver.id)fail('没有可处理的指令',404)
        if(!active.has(request.status))fail('指令已处理、取消或过期，不能再次领取',409)
        if(input.status==='ready'){
          if(request.status!=='pending')fail('此指令已由接收页领取，请勿重复打开',409)
          request.status='ready';request.claim=random()
          return {status:'ready',claim:request.claim,ttl:seconds(request.until,now)}
        }
        if(request.status==='ready'){
          if(!ownsClaim(request,input.claim))
            fail('只有领取本次指令的接收页可以继续操作',403)
        }else if(input.status==='opened')fail('请先在 iPad 上点按接受，再打开本机应用',409)
        request.status=input.status
        return {status:request.status}
      }
    }
  }
  #drop(predicate){
    for(const [id,r] of this.#receivers)if(predicate(r)){
      this.#receivers.delete(id)
      for(const request of this.#requests.values())if(request.target===id&&active.has(request.status))request.status='cancelled'
    }
  }
  remove(id){
    this.#drop(r=>r.owner.id===id)
    for(const r of this.#requests.values())if((r.sender.id===id||r.receiver.id===id)&&active.has(r.status))r.status='cancelled'
  }
  clearOrigin(origin){
    this.#drop(r=>r.owner.origin===origin)
    for(const r of this.#requests.values())if(r.sender.origin===origin&&active.has(r.status))r.status='cancelled'
  }
  close(){this.#receivers.clear();this.#requests.clear();this.#rates.clear()}
}
