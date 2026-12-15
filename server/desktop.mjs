import {spawn} from 'node:child_process'
import {existsSync} from 'node:fs'
import {WebSocketServer} from 'ws'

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
  // The packaged Mac app owns both TCC checks and the capture session. Its
  // service exchanges packets over inherited pipes, never a listener.
  attach(source,destination){
    if(this.child)throw Error('桌面服务已连接')
    this.inline=true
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
    let bytes=Buffer.alloc(0)
    source.on('data',chunk=>{
      bytes=bytes.length?Buffer.concat([bytes,chunk]):chunk
      while(bytes.length>=4) {
        const len=bytes.readUInt32BE(0)
        if(!len||len>16*1024*1024){abort();return}
        if(bytes.length<len+4)return
        const packet=bytes.subarray(4,4+len)
        bytes=bytes.subarray(4+len)
        this.packet(packet)
      }
    })
  }
  packet(packet) {
    const ws=this.client
    if(packet[0]===0){
      const data=packet.subarray(1).toString()
      let m
      try{m=JSON.parse(data)}catch{return}
      if(m.type==='ready')this.status={...m,available:true}
      if(m.type==='video')this.skipping=true
      if(ws?.readyState===1)ws.send(data)
      return
    }
    if(!ws||ws.readyState!==1||!ws.streaming||!this.status.enabled||!this.status.screen)return
    if(ws.bufferedAmount>650000){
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
  recover(ws){
    if(ws.recoveryTimer)return
    ws.recoveryTimer=this.schedule(()=>{
      ws.recoveryTimer=null
      if(this.client!==ws||ws.readyState!==1||!ws.streaming||!this.skipping)return
      if(ws.bufferedAmount<=650000)this.command({type:'keyframe'})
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
      if(!this.child)return ws.close(4010,'host not ready')
      this.client=ws
      ws.device=d.id
      ws.entry=req.headers.origin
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
          if(m.type==='ping')return ws.send(JSON.stringify({type:'pong',time:m.time}))
          if(m.type==='release')return this.command({type:'release'})
          if(!this.status.screen||!this.status.enabled)return
          if(m.type==='start'){
            const options=[[1280,30,3200000],[1920,30,7000000],[2560,60,16000000]][m.quality]
            if(!Array.isArray(options))return
            const [width,fps,bitrate]=options
            const id=this.status.displays.find(x=>x.id===m.id)?.id
            this.skipping=true
            ws.streaming=true
            this.command({type:'release'})
            return this.command({type:'start',id,width,fps,bitrate})
          }
          if(!ws.streaming)return
          if(m.type==='keyframe')return this.command({type:'keyframe'})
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
