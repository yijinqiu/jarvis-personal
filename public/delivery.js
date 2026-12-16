const states=new Set(['pending','accepted','queued','failed','uncertain','missing'])
const unresolved=new Set(['pending','uncertain','missing'])
const routes=new Set(['send','queue'])
const cleanError=error=>String(error?.message||error||'暂时无法确认送达结果').slice(0,500)
const receiptFields=['owner','requestId','route','modern','sourceId','status','startedAt','updatedAt','handled','id','turnId','desktop']
const metadata=value=>Object.fromEntries(receiptFields.filter(key=>value[key]!==undefined).map(key=>[key,value[key]]))
const desktopQueued=record=>record?.route==='send'&&record.status==='queued'&&record.desktop===true
const settledQuery=record=>record?.status==='failed'||desktopQueued(record)

// Keep routing explicit. A resumed thread is still the original conversation.
export function workSubmission({id,cwd,text,thread,modern=false}){
  const steer=!!(id&&thread?.canSteer)
  if(steer&&(typeof thread.turnId!=='string'||!thread.turnId))throw Error('当前执行轮次尚未确认，请刷新会话后再追加。')
  const resume=!!(modern&&id&&!steer&&thread?.canResume===true)
  const queue=!!(id&&!steer&&!resume&&!thread?.canSend)
  return {route:queue?'queue':'send',payload:{...(id?{id}:{cwd}),text,
    ...(steer?{expectedTurnId:thread.turnId}:{}),...(resume?{resume:true}:{})}}
}

// One unresolved submission per browser tab/device. A transport failure never
// retries a mutation, even on an older host without receipt support.
export class WorkDelivery {
  constructor({api,storage,namespace='jarvis-work-delivery:',uuid=()=>crypto.randomUUID(),now=Date.now,onChange=()=>{}}){
    this.api=api;this.storage=storage;this.namespace=namespace;this.uuid=uuid;this.now=now;this.onChange=onChange
    this.owner=null;this.record=null;this.busy=false;this.generation=0;this.nextCheck=0;this.persisted=true;this.memory=new Map()
  }
  get blocked(){return this.busy&&!settledQuery(this.record)||!!(this.record&&unresolved.has(this.record.status))}
  key(){return this.namespace+this.owner}
  bind(owner){
    if(owner===this.owner)return
    if(this.owner&&this.record)this.memory.set(this.owner,this.record)
    this.generation++;this.owner=owner||null;this.record=null;this.busy=false;this.nextCheck=0;this.persisted=true
    if(owner&&this.memory.has(owner))this.record=this.memory.get(owner)
    else if(owner)try{
      const value=JSON.parse(this.storage?.getItem(this.key())||'null')
      if(value&&value.owner===owner&&routes.has(value.route)&&states.has(value.status)&&
        typeof value.requestId==='string'&&value.requestId.length<=128&&
        typeof value.sourceId==='string'&&typeof value.modern==='boolean')
        this.record={...metadata(value),text:null,cwd:null,title:'',restored:true,error:''}
    }catch{this.persisted=false}
    this.onChange(this.record)
  }
  save(){
    if(!this.owner)return
    if(this.record)this.memory.set(this.owner,this.record)
    else this.memory.delete(this.owner)
    try{
      if(!this.storage)throw Error('Storage unavailable')
      // Task text, project paths, titles and server error details stay in memory.
      if(this.record)this.storage.setItem(this.key(),JSON.stringify(metadata(this.record)))
      else this.storage.removeItem(this.key())
      this.persisted=true
    }catch{this.persisted=false}
    this.onChange(this.record)
  }
  forget(){this.generation++;this.record=null;this.busy=false;this.nextCheck=0;this.save()}
  logout(){this.forget();this.memory.clear();this.bind(null)}
  handled(){if(this.record){this.record.handled=true;this.save()}}
  valid(generation,record){return this.generation===generation&&this.record===record&&this.owner===record.owner}
  receipt(record,value,keepKnown=false){
    const reject=message=>{
      if(!keepKnown)record.status='uncertain'
      if(!(keepKnown&&record.status==='failed'&&record.error))record.error=message
    }
    if(!value||value.requestId!==record.requestId||!states.has(value.status)){
      reject('回执无法核对，请先检查原会话，勿重复发送。')
      return
    }
    if(value.id&&record.sourceId&&value.id!==record.sourceId){
      reject('回执会话不匹配，请在 Mac 核对，勿重复发送。')
      return
    }
    if(keepKnown&&unresolved.has(value.status)){
      reject(value.error?cleanError(value.error):'暂时未能重新核对回执，保留上次确认的结果。')
      return
    }
    if(record.status!==value.status||value.status==='accepted'&&value.desktop===true&&value.turnId!==record.turnId)
      record.handled=false
    Object.assign(record,{status:value.status,error:value.error?cleanError(value.error):'',updatedAt:this.now()})
    if(typeof value.id==='string')record.id=value.id
    if(typeof value.turnId==='string')record.turnId=value.turnId
    if(typeof value.desktop==='boolean')record.desktop=value.desktop
  }
  async submit({route,payload,cwd,title='',modern=false}){
    if(!this.owner)throw Error('请先登录设备')
    if(this.blocked)throw Error('上一条指令仍待确认，请先查询回执或核对原会话。')
    if(!routes.has(route)||!payload?.text?.trim())throw Error('请输入任务指令')
    const generation=++this.generation
    const record=this.record={owner:this.owner,requestId:this.uuid(),route,modern,cwd,
      sourceId:payload.id||'',text:payload.text,title:String(title).slice(0,180),
      status:'pending',startedAt:this.now(),handled:false}
    this.busy=true;this.nextCheck=0;this.save()
    let query=false
    try{
      const value=await this.api(route,modern?{...payload,requestId:record.requestId,async:true}:payload)
      if(!this.valid(generation,record))return null
      if(modern)this.receipt(record,value)
      else if(value&&typeof value.id==='string'&&value.id&&(!record.sourceId||value.id===record.sourceId))
        Object.assign(record,{status:route==='queue'?'queued':'accepted',id:value.id,updatedAt:this.now()})
      else Object.assign(record,{status:'uncertain',error:'主机没有返回可核对的结果，请检查原会话。'})
    }catch(error){
      if(!this.valid(generation,record))return null
      Object.assign(record,{status:'uncertain',error:cleanError(error)})
      query=modern
    }finally{
      if(this.valid(generation,record)){this.busy=false;this.save()}
    }
    if(query)return this.check(true)
    return record
  }
  async check(force=false){
    const record=this.record,generation=this.generation
    const eligible=record&&(unresolved.has(record.status)||desktopQueued(record)||force&&record.status==='failed')
    if(!record?.modern||!eligible||this.busy||(!force&&this.now()<this.nextCheck))return record
    const keepKnown=settledQuery(record)
    this.busy=true;this.onChange(record)
    try{
      const value=await this.api(record.route,{op:'status',requestId:record.requestId})
      if(!this.valid(generation,record))return null
      this.receipt(record,value,keepKnown)
    }catch(error){
      if(!this.valid(generation,record))return null
      if(!keepKnown)record.status='uncertain'
      if(!(keepKnown&&record.status==='failed'&&record.error))record.error=cleanError(error)
    }finally{
      if(this.valid(generation,record)){
        this.busy=false
        this.nextCheck=this.now()+(desktopQueued(record)?2000:record.status==='pending'?1500:10000)
        this.save()
      }
    }
    return record
  }
}
