import {fail} from './access.mjs'
import {watchTurns} from './watch-turns.mjs'

const lifetime=30*60_000
const validToken=t=>typeof t==='string'&&/^(?:[0-9a-f]{2}){16,256}$/.test(t)
const subscribed=d=>d.scope==='watch'&&d.watchAlerts&&!d.watchAlerts.paused

// The watch has its own principal. Only a count and the last terminal state
// leave the host. Never infer success from inactivity, a missing task or a receipt.
export class Watch {
  constructor({access,push,online,webAlerts,readTurns=watchTurns}){
    this.access=access
    this.push=push
    this.webAlerts=webAlerts
    this.online=online
    this.readTurns=readTurns
    this.seen=new Map()
    this.reset()
    this.timer=setInterval(()=>{
      if(this.online()&&(this.webAlerts?.active||this.push.configured&&access.state.devices.some(subscribed)))void this.scan()
    },15_000)
    this.timer.unref()
  }
  reset(home,roots=[]){
    // Replace the object so an old, in-flight snapshot cannot cross a grant change.
    this.source={home,roots,since:Date.now()}
    this.latest=null
    this.seen.clear()
  }
  close(){
    clearInterval(this.timer)
    this.reset()
    this.push.close?.()
    this.webAlerts?.close()
  }
  scan(){
    const src=this.source
    if(!src.home||!src.roots.length)return
    if(!src.pending){
      const now=Date.now()
      // Overlap scans to pick up delayed commits to the read-only projection.
      src.pending=this.readTurns(src.home,src.roots,Math.max(src.since,now-90_000),now)
        .then(events=>{
          if(src!==this.source)return
          for(const event of events)this.finish(event)
        }).catch(()=>{}).finally(()=>{src.pending=null})
    }
    return src.pending
  }
  finish({id,turnId,status,at,owner}){
    const now=Date.now()
    if(!['completed','failed'].includes(status)||!Number.isSafeInteger(at)||at<this.source.since||at>now)return
    if(id&&turnId){
      for(const [key,until] of this.seen)if(until<=now)this.seen.delete(key)
      const key=JSON.stringify([id,turnId])
      if(this.seen.has(key))return
      this.seen.set(key,now+lifetime)
    }
    if(!this.latest||this.latest.at<=at)this.latest={status,at}
    this.webAlerts?.finish({id,turnId,status,at,owner})
    if(!this.push.configured||!this.online())return
    for(const d of this.access.state.devices){
      if(!subscribed(d)||at<d.watchAlerts.since)continue
      const alerts=d.watchAlerts
      void this.push.send(alerts.token,status).then(result=>{
        // An old APNs error must never remove a newer registration.
        const current=this.access.device(d.id,false)
        if(result==='invalid'&&current?.watchAlerts===alerts)this.update(current,undefined)
      }).catch(()=>{})
    }
  }
  update(device,watchAlerts){
    const state=this.access.state
    const devices=state.devices.map(d=>d===device?{...d,watchAlerts}:d)
    this.access.save({...state,devices})
  }
  settings(device){
    const registered=!!device.watchAlerts
    return {configured:this.push.configured,registered,paused:registered&&device.watchAlerts.paused}
  }
  async handle(input,check,count){
    const device=check()
    if(device.scope!=='watch'||input.mode!=='watch')fail('仅限手表的任务状态与提醒',403)
    const {op,token}=input
    if(Object.keys(input).some(k=>!['mode','op'].includes(k)&&!(op==='register'&&k==='token')))fail('未知的手表参数')
    const current=device.watchAlerts
    switch(op){
      case 'status':{
        const src=this.source
        const [active]=await Promise.all([count().catch(()=>null),this.scan()])
        const d=check()
        if(src!==this.source)fail('授权已更新，请重试',409)
        const latest=this.latest?.at>=Date.now()-lifetime?this.latest:null
        return {active,latest,...this.settings(d)}
      }
      case 'register':
        if(!this.push.configured)fail('Mac 未配置推送',409)
        if(!validToken(token))fail('设备令牌无效')
        if(this.access.state.devices.some(d=>d.id!==device.id&&d.watchAlerts?.token===token))
          fail('请先撤销旧手表的授权',409)
        if(current?.token!==token)this.update(device,{token,paused:current?.paused??false,since:Date.now()})
        break
      case 'pause':
      case 'resume':
        if(!current||op==='resume'&&!this.push.configured)fail('请先在手表开启任务提醒',409)
        if(current.paused!==(op==='pause'))this.update(device,{...current,paused:op==='pause',since:Date.now()})
        break
      case 'unregister':
        if(current)this.update(device,undefined)
        break
      default:fail('未知的手表操作')
    }
    return this.settings(check())
  }
}
