import {createHash} from 'node:crypto'
import {setTimeout as delay} from 'node:timers/promises'
import {fail} from './access.mjs'
import {cleanSubscription} from './web-push.mjs'

// Registration belongs to the authenticated device. Revoking it also removes
// its subscription. We never echo an endpoint or encryption secret to a client.
export class WebAlerts {
  constructor({access,sender,origin,online,wait=delay}){
    this.access=access
    this.sender=sender
    this.origin=origin
    this.online=online
    this.wait=wait
    this.tests=new Map()
  }
  eligible(d){
    return d?.admin===false&&!d.scope&&d.origin===this.origin
  }
  get active(){return this.access.state.devices.some(d=>this.eligible(d)&&d.webAlerts)}
  update(device,webAlerts){
    const state=this.access.state
    const devices=state.devices.map(d=>d===device?{...d,webAlerts}:d)
    this.access.save({...state,devices})
  }
  async deliver(device,status){
    const saved=device.webAlerts
    let result
    try{result=await this.sender.send(saved.subscription,status)}catch{return 'failed'}
    if(result==='invalid'){
      const current=this.access.device(device.id,false)
      if(current?.webAlerts===saved)this.update(current,undefined)
    }
    return result
  }
  // Temporary conversations are per-device. Project tasks follow the shared
  // authorized root list already checked by the turn scanner or owned runtime.
  finish({id,turnId,owner,at,status}){
    if(!this.online()||!['completed','failed'].includes(status))return
    for(const d of this.access.state.devices){
      if(!this.eligible(d)||!d.webAlerts||!(at>=d.webAlerts.since))continue
      if(owner?d.id!==owner:!id||!turnId)continue
      void this.deliver(d,status).catch(()=>{})
    }
  }
  async handle(input,check){
    const device=check()
    if(!this.eligible(device))fail('请使用已授权的手机访问中继入口。',403)
    const {op}=input
    if(input.mode!=='webPush'||Object.keys(input).some(k=>!['mode','op'].includes(k)&&!(op==='subscribe'&&k==='subscription')))
      fail('提醒参数无效。')
    const saved=device.webAlerts
    switch(op){
      case 'status':
        return {publicKey:this.sender.publicKey,registered:!!saved,
          ...(saved?{tag:createHash('sha256').update(saved.subscription.endpoint).digest('hex')}:{})}
      case 'subscribe':{
        const subscription=cleanSubscription(input.subscription)
        if(!subscription)fail('无法使用这个订阅，请从 iPhone 主屏幕打开贾维斯。')
        if(!this.sender.publicKey)fail('请检查主机网页推送配置。',503)
        if(this.access.state.devices.some(d=>d!==device&&d.webAlerts?.subscription.endpoint===subscription.endpoint))
          fail('这个订阅已绑定旧设备，请先撤销旧授权。',409)
        if(JSON.stringify(saved?.subscription)!==JSON.stringify(subscription))
          this.update(device,{subscription,since:Date.now()})
        return {registered:true}
      }
      case 'unsubscribe':
        if(saved)this.update(device,undefined)
        return {registered:false}
      case 'test':{
        if(!saved)fail('请先开启提醒。',409)
        const now=Date.now()
        for(const [id,until] of this.tests)if(now>=until)this.tests.delete(id)
        if(this.tests.has(device.id))fail('请在 20 秒后重新测试。',429)
        this.tests.set(device.id,now+20_000)
        // Give the wearer time to lock the phone. Don't send if access,
        // registration or the relay has changed while waiting.
        await this.wait(5000)
        const current=check()
        if(!this.online()||current.webAlerts!==saved)fail('提醒设置已变化，测试已取消。',409)
        const result=await this.deliver(current,'test')
        if(result==='failed')fail('推送服务未确认，请检查 Mac 网络后稍后重试。',502)
        return {registered:result!=='invalid',sent:result==='sent'}
      }
      default:fail('未知的提醒操作。')
    }
  }
  close(){this.tests.clear();this.sender.close?.()}
}
