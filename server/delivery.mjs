import {createHash,randomUUID} from 'node:crypto'
import {readFileSync,writeFileSync,renameSync,unlinkSync} from 'node:fs'
import {join} from 'node:path'
import {fail} from './access.mjs'

const ttl=24*3600_000, limit=1500
export const validRequest=id=>typeof id==='string'&&/^[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}$/i.test(id)
const digest=value=>createHash('sha256').update(JSON.stringify(value)).digest('hex')
const unknown='尚未确认是否送达，请先核对原会话和队列。不会自动重发。'

// Keep only metadata in the owner's private state directory. Write a pending
// receipt BEFORE a mutation. Restart, HTTP timeout or a missing ack is never
// permission to submit a second copy to a running Codex thread.
export class Delivery {
  constructor(dir,clock=Date.now){
    this.clock=clock
    this.file=join(dir,'delivery-v1.json')
    this.records=new Map()
    this.probes=new Map()
    try{
      const saved=JSON.parse(readFileSync(this.file,'utf8'))
      for(const [key,r] of saved){
        if(r.at<clock()-ttl)continue
        if(r.status==='pending')Object.assign(r,{status:'uncertain',error:unknown})
        this.records.set(key,r)
      }
    }catch(e){
      if(e.code!=='ENOENT')this.unavailable=true
    }
  }
  save(){
    const tmp=this.file+'.'+randomUUID()
    try{
      writeFileSync(tmp,JSON.stringify([...this.records],(k,v)=>k==='error'?undefined:v),{flag:'wx',mode:0o600,flush:true})
      renameSync(tmp,this.file)
    }catch{
      try{unlinkSync(tmp)}catch{}
      fail('主机未能写入提交回执，请检查存储空间。',503)
    }
  }
  async confirm(owner,route,b,lookup){
    const status=this.dispatch(owner,route,b)
    if(status.status!=='queued'||!status.desktop||!status.id)return status
    const key=digest([digest(owner),b.requestId])
    const record=this.records.get(key),now=this.clock()
    if(!record||now-(this.probes.get(key)??-Infinity)<(now-record.at>120000?15000:1700))return status
    this.probes.set(key,now)
    try{
      const turnId=await lookup(status.id,b.requestId)
      if(!turnId||this.records.get(key)!==record||record.status!=='queued')return status
      record.status='accepted'
      record.result.turnId=turnId
      record.at=this.clock()
      this.probes.delete(key)
      try{this.save()}catch{}
      return this.dispatch(owner,route,b)
    }catch{return status}
  }
  dispatch(owner,route,b,run){
    const {requestId}=b
    if(!validRequest(requestId))fail('请刷新后提交有效的请求编号。')
    if(this.unavailable)fail('提交记录暂时无法读取，请在 Mac 检查后重试。',503)
    const now=this.clock()
    for(const [k,r] of this.records)if(r.status!=='pending'&&r.at<now-ttl){this.records.delete(k);this.probes.delete(k)}
    const principal=digest(owner),key=digest([principal,requestId])
    const prior=this.records.get(key)
    const receipt=r=>({requestId,status:r.status,...(r.result||{}),...(r.error?{error:r.error}:{})})
    if(prior&&prior.route!==route)fail('请求编号与操作不一致。',409)
    if(b.op==='status')return prior?receipt(prior):{requestId,status:'missing'}
    if(b.async!==true||b.op!==undefined)fail('提交方式无效。')
    if(typeof b.text!=='string'||!b.text.trim()||b.text.length>32000)fail('请输入 1 至 32000 字的指令。')
    const fingerprint=digest([route,b.id,b.cwd,b.expectedTurnId,b.resume===true,b.text,...(b.model!==undefined||b.allowDesktop?[b.model,b.allowDesktop===true]:[])])
    if(prior){
      if(prior.fingerprint!==fingerprint)fail('同一请求编号不能更换指令或目标。',409)
      return receipt(prior)
    }
    if(this.records.size>=limit)fail('回执已达上限，请稍后重试。',429)
    for(const r of this.records.values()){
      if(r.status==='pending'&&r.principal===principal)fail('还有一条指令在提交，请等待回执。',409)
    }
    const record={principal,route,at:now,status:'pending',fingerprint}
    this.records.set(key,record)
    try{this.save()}catch(e){this.records.delete(key);throw e}
    // A disconnected browser has no effect on this invocation.
    Promise.resolve().then(run).then(result=>{
      if(!result?.id||b.id&&result.id!==b.id||route==='queue'&&!result.queued)throw Error(unknown)
      if(route==='send'&&result.queued&&(!result.desktop||!result.submissionId||!b.resume||!b.allowDesktop||b.model))throw Error(unknown)
      record.result={id:result.id,...(result.desktop?{desktop:true}:{}),...(result.turnId?{turnId:result.turnId}:{}),...(result.submissionId?{submissionId:result.submissionId}:{})}
      record.status=result.queued?'queued':'accepted'
    }).catch(error=>{
      const message=String(error.message||'未收到回执').slice(0,360)
      const uncertain=error.uncertain||/不确定|未知|超时|中断|未确认|未返回|是否|勿重复|无法确认送达|未收到回执|可能已|timeout|connection closed/i.test(message)
      record.status=uncertain?'uncertain':'failed'
      record.error=uncertain?unknown:message
    }).finally(()=>{
      record.at=this.clock()
      // A pending record on disk becomes 'uncertain' after a restart.
      try{this.save()}catch{}
    })
    return receipt(record)
  }
}
