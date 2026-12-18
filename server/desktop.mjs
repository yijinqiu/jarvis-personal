import {spawn} from 'node:child_process'
import {existsSync} from 'node:fs'
import {WebSocketServer} from 'ws'

const directQuality=[[1280,30,3200000],[1920,30,7000000],[2560,60,16000000]]
const relayQuality=[[1280,24,1500000],[1920,24,3600000],directQuality[2]]

// The Mac's socket can drain into the local SSH client while video queues up
// downstream. Count complete video packets received by the browser, without
// storing a second copy of any frame. Numbering lasts for the whole WebSocket,
// including quality/display changes, just like the ordered binary messages.
class VideoWindow {
  sent=0
  pending=[]
  bytes=0
  keyPending=false
  configure(fps,bitrate){
    this.maxFrames=Math.ceil(fps*.3)
    this.maxBytes=Math.max(96000,Math.min(480000,bitrate*.3/8))
  }
  admit(packet){
    const key=packet[0]===1
    if(this.pending.length>=this.maxFrames||key&&this.keyPending)return false
    // A single IDR can exceed an entire window. Always allow one after drain,
    // reserving room for its following deltas instead of an IDR-only loop.
    const size=key?Math.min(this.maxBytes/2,packet.length):packet.length
    if(this.pending.length&&this.bytes+size>this.maxBytes)return false
    if(key)this.keyPending=true
    this.pending.push({number:++this.sent,size,key})
    this.bytes+=size
    return true
  }
  acknowledge(through){
    if(!Number.isSafeInteger(through)||through<1||through>this.sent)return
    while(this.pending.length&&this.pending[0].number<=through){
      const {key,size}=this.pending.shift()
      this.bytes-=size
      if(key)this.keyPending=false
    }
  }
  get drained(){
    return !this.keyPending&&this.pending.length<=this.maxFrames/3&&this.bytes<=this.maxBytes/3
  }
}

export class Desktop {
  constructor(binary,{schedule=setTimeout,cancel=clearTimeout}={}) {
    this.binary=binary
    this.schedule=schedule;this.cancel=cancel
    this.ws=new WebSocketServer({noServer:true,perMessageDeflate:false,maxPayload:32768})
    this.status={type:'ready',available:false,displays:[]}
  }
  start(args=[]) {
    if(!existsSync(this.binary)||this.child)return
    const p=this.child=spawn(this.binary,args,{stdio:['pipe','pipe','inherit']})
    p.stdin.on('error',()=>{})
    p.on('error',()=>{})
    p.on('close',()=>{
      this.child=null
      this.status={type:'ready',available:false,displays:[]}
      this.client?.close(1011,'host offline')
    })
    this.consume(p.stdout,()=>p.kill())
  }
  // A private pipe to MacWindow, which authenticates the installed capture app.
  attach(source,destination,permissionOwner){
    if(this.child)throw Error('桌面服务已连接')
    this.inline=true
    if(permissionOwner)this.status={...this.status,permissionOwner}
    this.child={stdin:destination}
    this.consume(source,()=>source.destroy())
    source.once('end',()=>{
      this.child=null
      this.status={type:'ready',available:false,displays:[]}
      this.client?.terminate()
    })
    this.command({type:'attach'})
  }
  consume(source,abort) {
    // Large keyframes can arrive split across hundreds of pipe reads. Copy
    // fragments once instead of repeatedly concatenating the growing packet.
    const header=Buffer.alloc(4)
    let packet,offset=0
    source.on('data',chunk=>{
      for(let pos=0;pos<chunk.length;){
        const target=packet||header
        const count=chunk.copy(target,offset,pos,pos+target.length-offset)
        offset+=count;pos+=count
        if(offset<target.length)return
        offset=0
        if(packet){
          packet=null
          this.packet(target)
        }else{
          const len=header.readUInt32BE(0)
          if(!len||len>16*1024*1024){abort();return}
          packet=Buffer.allocUnsafe(len)
        }
      }
    })
  }
  packet(packet) {
    const ws=this.client
    if(packet[0]===0){
      const data=packet.subarray(1).toString()
      let m
      try{m=JSON.parse(data)}catch{return}
      if(m.type==='ready'){
        this.status={...m,available:m.available!==false}
        if(!this.status.available){ws?.close(1011,'host offline');return}
      }
      if(m.type==='video')this.skipping=true
      if(ws?.readyState===1)ws.send(data)
      return
    }
    if(!ws||ws.readyState!==1||!ws.streaming||!this.status.enabled||!this.status.screen)return
    if(this.skipping&&packet[0]!==1){ws.dropped++;return}
    if(ws.bufferedAmount>(ws.videoWindow?.maxBytes??650000)||ws.videoWindow&&!ws.videoWindow.admit(packet)){
      ws.dropped++
      this.skipping=true
      this.recover(ws)
      return
    }
    if(packet[0]===1){
      this.skipping=false
      this.cancel(ws.recoveryTimer);ws.recoveryTimer=null
    }
    if(!this.skipping)ws.send(packet,{binary:true})
  }
  canRecover(ws){
    return ws.videoWindow?ws.bufferedAmount<=ws.videoWindow.maxBytes/3&&ws.videoWindow.drained:ws.bufferedAmount<=650000
  }
  recover(ws){
    if(ws.recoveryTimer)return
    ws.recoveryTimer=this.schedule(()=>{
      ws.recoveryTimer=null
      if(this.client!==ws||ws.readyState!==1||!ws.streaming||!this.skipping)return
      if(this.canRecover(ws))this.command({type:'keyframe'})
      // The requested IDR may also be dropped. Retry until one is forwarded,
      // including when the native desktop is static and emits no new frames.
      this.recover(ws)
    },250)
    ws.recoveryTimer.unref?.()
  }
  command(m) {
    if(this.child?.stdin.writable)this.child.stdin.write((this.inline?'desktop\t':'')+JSON.stringify(m)+'\n')
  }
  upgrade(req,socket,head,d) {
    this.ws.handleUpgrade(req,socket,head,ws=>{
      if(this.client)return ws.close(this.client.device===d.id&&this.client.entry===req.headers.origin?4008:4009,'busy')
      if(!this.child||this.inline&&!this.status.available)return ws.close(4010,'host not ready')
      this.client=ws
      ws.device=d.id
      ws.entry=req.headers.origin
      ws.dropped=0
      let alive=true
      const ping=setInterval(()=>{
        if(!alive){ws.terminate();return}
        alive=false;ws.ping()
      },5000)
      ws.on('pong',()=>alive=true)
      ws.on('error',()=>ws.terminate())
      ws.on('close',()=>{
        clearInterval(ping)
        this.cancel(ws.recoveryTimer);ws.recoveryTimer=null
        if(this.client===ws) {
          this.client=null
          this.command({type:'release'})
          this.command({type:'stop'})
        }
      })
      ws.send(JSON.stringify(this.status))
      this.command({type:'status'})
      ws.on('message',(bytes,binary)=>{
        if(this.client!==ws||ws.readyState!==1)return
        if(binary||this.child?.stdin.writableLength>65536)return ws.terminate()
        try {
          const m=JSON.parse(bytes.toString())
          if(m.type==='received'||m.type==='ping'){
            ws.videoWindow?.acknowledge(m.through)
            if(m.type==='ping'){
              ws.send(JSON.stringify({type:'pong',time:m.time,dropped:ws.dropped}))
              ws.dropped=0
            }
            return
          }
          if(m.type==='release')return this.command({type:'release'})
          if(!this.status.screen||!this.status.enabled)return
          if(m.type==='start'){
            if(!Number.isInteger(m.quality))return
            const options=(req.url==='/jarvis/stream'?relayQuality:directQuality)[m.quality]
            if(!Array.isArray(options))return
            const [width,fps,bitrate]=options
            const id=this.status.displays.find(x=>x.id===m.id)?.id
            if(!ws.streaming&&m.receipts===true)ws.videoWindow=new VideoWindow()
            ws.videoWindow?.configure(fps,bitrate)
            this.skipping=true
            ws.streaming=true
            this.command({type:'release'})
            return this.command({type:'start',id,width,fps,bitrate})
          }
          if(!ws.streaming)return
          if(m.type==='keyframe'){
            ws.videoWindow?.acknowledge(m.through)
            if(!ws.recoveryTimer&&this.canRecover(ws))this.command({type:'keyframe'})
            return
          }
          if(!this.status.input||!this.status.inputEnabled)return
          if(['pointer','key','scroll','text'].includes(m.type))this.command(m)
        } catch {ws.close(1003)}
      })
    })
  }
  disconnect(id) {
    if(this.client?.device===id)this.client.terminate()
  }
  close() {
    this.client?.terminate()
    if(!this.inline)this.child?.stdin.end()
    this.ws.close()
  }
}
