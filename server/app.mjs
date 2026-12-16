import http from 'node:http'
import {createHash} from 'node:crypto'
import {readFileSync} from 'node:fs'
import {extname,join} from 'node:path'
import QRCode from 'qrcode-terminal/vendor/QRCode/index.js'
import {Access, fail} from './access.mjs'
import {Files} from './files.mjs'
import {Assistant} from './assistant.mjs'
import {Speech} from './speech.mjs'
import {House} from './house.mjs'

import {MacActions} from './mac-actions.mjs'
import {LanLights} from './lan-lights.mjs'
import {Pad} from './pad.mjs'
import {Delivery} from './delivery.mjs'
import {Jobs} from './jobs.mjs'

export const relayOrigin='https://relay.example.com'
export const relayPath='/jarvis/'
export const relayURL=relayOrigin+relayPath
const mime={'.html':'text/html; charset=utf-8','.css':'text/css','.js':'text/javascript','.png':'image/png','.webmanifest':'application/manifest+json','.woff2':'font/woff2'}
const assets=new Set(['index.html','app.css','app.js','pixel.js','voice.js','voice.css','console.css','console.js','approval.js','pad.js','delivery.js','jobs.js','models.js','fonts/pixel.woff2','desktop.js','manifest.webmanifest','sw.js','icon-192.png','icon-512.png','touch.png'])
async function body(req,binary=false,max=(binary?32:7)*1024*1024) {
  const chunks=[]
  let total=0
  for await(const b of req){
    total+=b.length
    if(total>max)fail('内容过大',413)
    chunks.push(b)
  }
  if(binary)return Buffer.concat(chunks)
  try{const b=JSON.parse(Buffer.concat(chunks).toString());if(b&&typeof b==='object'&&!Array.isArray(b))return b}catch{}
  fail('请求无效')
}

export function createApp({state,root,projects,makeCodex,desktop,origin='',adminOrigin,network,
  macActions=new MacActions(),lan=new LanLights(state),tunnel,relayOnly=false,
  assistant=new Assistant(),jobs=assistant instanceof Assistant?new Jobs():null,speech=new Speech(),house=new House(state)}) {
  const access=new Access(state)
  const delivery=new Delivery(state)
  const pad=new Pad({readDevice:(id,local)=>access.device(id,local)})
  // Real installations use device approvals on both routes. The legacy PIN
  // harness has no network adapter, so it cannot start a Tailscale service.
  const tailnet=!relayOnly&&typeof network==='function'
  const legacyPairing=!relayOnly&&!tailnet
  const seen=new Map()
  const relayInfo=()=>({origin:relayURL,enabled:relay.listening,...tunnel?.status()})
  let files,codex,roots,snapshot
  function select(selected) {
    const next=projects.filter(p=>selected.includes(p.cwd)).map(p=>p.cwd)
    if(roots&&JSON.stringify(next)===JSON.stringify(roots))return
    jobs?.retain(next)
    snapshot=null
    const expanding=roots?.every(r=>next.includes(r))
    roots=next
    files=new Files({roots})
    if(expanding&&codex?.extendRoots){codex.extendRoots(roots);return}
    codex?.close()
    codex=makeCodex(roots)
  }
  select(access.state.roots)
  async function statusList(since){
    const instance=codex,monitor=access.state.monitor===true
    if(!since||!snapshot||snapshot.until<Date.now()){
      const result=Promise.all([
        roots.length?instance.list().catch(async()=>{
          const threads=await instance.historyList?.()
          if(!threads)throw Error('无法同步工作台，请检查 Mac 上的 Codex。')
          return {threads,mode:'readonly-history'}
        }):{threads:[],mode:'none'},
        instance.statusOnly?instance.statusOnly({anonymous:!monitor}):[]
      ]).then(([list,observed])=>{
        const total=observed?.reduce((n,item)=>n+item.active,0)
        const bundle={...list,observed:monitor||!observed?observed:total?[{name:'其他工作区',active:total}]:[]}
        return {...bundle,version:createHash('sha256').update(JSON.stringify(bundle)).digest('base64url')}
      })
      snapshot={until:Date.now()+700,result}
    }
    const data=await snapshot.result
    if(instance!==codex||monitor!==(access.state.monitor===true))fail('项目授权已更新，请刷新。',409)
    return data.version===since?{unchanged:true}:data
  }
  let relayChanging=false
  async function relaySwitch(enable){
    if(typeof enable!=='boolean'||relayChanging)fail('请等待中继状态更新。')
    relayChanging=true
    try{
      if(enable&&!relay.listening){
        await new Promise((resolve,reject)=>{
          const error=()=>reject(Error('无法开启中继入口，请检查本机端口 47834。'))
          relay.once('error',error)
          relay.listen(47834,'127.0.0.1',()=>{relay.off('error',error);resolve()})
        })
      }
      if(enable){
        if(tunnel?.status().configured)await tunnel.start()
      }else closeRelay()
      return {enabled:relay.listening}
    }finally{relayChanging=false}
  }
  function closeRelay(){
    tunnel?.stop()
    if(!relay.listening)return
    relay.close();relay.closeAllConnections()
    access.clearApprovals(relayOrigin)
    pad.clearOrigin(relayOrigin)
    if(desktop.client?.entry===relayOrigin)desktop.disconnect(desktop.client.device)
    for(const [token,session] of access.sessions)if(session.origin===relayOrigin)access.sessions.delete(token)
    for(const [key,ticket] of access.tickets)if(ticket.origin===relayOrigin)access.tickets.delete(key)
  }
  function listener(local,publicRelay=false){
    const entry=()=>local?adminOrigin:publicRelay?relayOrigin:origin
    const server=http.createServer(async (req,res)=>{
      const base=entry()
      res.setHeader('X-Content-Type-Options','nosniff')
      res.setHeader('Cache-Control','no-store')
      res.setHeader('Referrer-Policy','no-referrer')
      res.setHeader('Content-Security-Policy',"default-src 'self'; base-uri 'none'; object-src 'none'; frame-ancestors 'none'; form-action 'none'; img-src 'self' blob: data:; media-src 'self' blob:; connect-src 'self' "+base.replace(/^http/,'ws'))
      try {
        if(!base||(local||publicRelay)&&req.headers.host!==new URL(base).host)fail('地址无效',403)
        const url=new URL(req.url,base)
        if(publicRelay&&(!url.pathname.startsWith(relayPath)||url.origin!==relayOrigin))fail('地址无效',403)
        const route=publicRelay?url.pathname.slice(relayPath.length-1):url.pathname
        if(req.method==='GET'){
          const file=route==='/'?'index.html':route.slice(1)
          if(!assets.has(file))fail('没有该页面',404)
          const data=readFileSync(join(root,'public',file))
          res.writeHead(200,{'Content-Type':mime[extname(file)]})
          if(file==='index.html')return res.end(data.toString('utf8').replace('<body>','<body data-entry="'+(local?'host':publicRelay?'relay':tailnet?'tailnet':'private')+'">'))
          if(!publicRelay&&file==='manifest.webmanifest')return res.end(JSON.stringify({...JSON.parse(data),id:'/'}))
          return res.end(data)
        }
        if(req.method!=='POST'||req.headers.origin!==base||req.headers['x-jarvis']!=='1')fail('请求来源无效',403)
        const json=out=>{res.writeHead(200,{'Content-Type':'application/json'});res.end(JSON.stringify(out))}
        const auth=req.headers.authorization?.match(/^Bearer ([\w-]+)$/)?.[1]
        if(!local&&['/api/request-access','/api/wait-access'].includes(route)){
          const b=await body(req,false,4096)
          return json(route==='/api/request-access'?access.startApproval(b,base):access.pollApproval(b,base))
        }
        if(!local&&(publicRelay||!legacyPairing)&&route==='/api/enroll')fail('网页入口只允许由可信设备批准。',403)
        if(['/api/enroll','/api/challenge','/api/login'].includes(route)){
          const b=await body(req,false,4096)
          if(!local&&!publicRelay&&tailnet&&access.device(b.id,false)?.origin!==base)
            fail('请为此专网地址重新申请设备授权。',401)
          return json(access[route.slice(5)](b,local,base))
        }
        access.check(auth,local,base)
        const upload=route==='/api/upload'
        const input=route==='/api/speech'?await body(req,true,46*32000):await body(req,upload)
        const device=access.check(auth,local,base)
        const manager=!local&&device.manager===true
        const native=local&&device.id===access.windowDevice?.id
        if(!local)seen.set(device.id,Date.now())
        const b=upload?Object.fromEntries(url.searchParams):input
        if(route==='/api/me')return json({admin:local,name:device.name,id:device.id,origin:local?origin:base,
          projects:projects.filter(p=>local||manager||roots.includes(p.cwd)),roots,desktop:desktop.status,
          portal:{version:6,models:typeof codex.models==='function',desktopDelivery:true,pad:true,agent:!!jobs,delivery:true,manager,relayOnly,tailnet,lan: native ? lan.setup():{configured:lan.setup().configured},monitor:access.state.monitor===true,canApprove:access.canApprove(device),publicRelay,
            ...(local?{relay:relayInfo()}:{}),speech:speech.available,house:local?house.setup():{configured:house.setup().configured}},
          pinSet:local&&!!access.state.pin,
          pairUntil:local&&access.pair?.attempts>0?access.pair.expires:0,
          devices:local||manager?access.state.devices.filter(d=>local||!d.admin).map(({id,name,at,admin,approver,manager,origin})=>({id,name,at,admin,approver,manager,origin,online:Date.now()-(seen.get(id)||0)<20000})):[]})
        if(route==='/api/review-access')return json(access.reviewApproval(b.code,device))
        if(route==='/api/decide-access')return json(access.decideApproval(b,device))
        if(route==='/api/logout'){desktop.disconnect(device.id);assistant.cancel(device.id);jobs?.cancel(device.id,undefined,true);pad.remove(device.id);access.revoke(device.id);return json({})}
        if(route==='/api/desktop')return json(access.ticket(device.id,base))
        if(route==='/api/speech')return json(await speech.recognize(input))
        if(route==='/api/answer'){
          if(b.mode==='models'){
            const models=await codex.models()
            access.check(auth,local,base)
            return json({models})
          }
          if(b.mode==='job'){
            if(!jobs)fail('主机尚未开启任务执行。',409)
            if(b.op==='status')return json(jobs.status(device.id,b.requestId))
            if(b.op==='stop'||b.op==='clear'){
              if(!b.requestId)fail('缺少任务编号。')
              return json(jobs.cancel(device.id,b.requestId,b.op==='clear'))
            }
            fail('未知的任务操作。')
          }
          const authorized=roots
          const startJob=async()=>{
            if(b.model!==undefined)await codex.requireModel(b.model)
            if(authorized!==roots)fail('项目授权已变更，请刷新后重试。',409)
            if(!jobs)fail('请更新贾维斯主程序后重试。',409)
            access.check(auth,local,base)
            return json(jobs.start(b,device.id,roots))
          }
          if(b.mode==='pad')return json(pad.handle(b,{id:device.id,local,origin:base}))
          if(b.mode==='chat'||b.mode==='mac'){
            const action=macActions.propose(b.text,device.id)
            if(action){
              if(!local&&(!desktop.status.available||!desktop.status.enabled||!desktop.status.inputEnabled))
                fail('Mac 已停用远程操作，请在本机打开远程查看和键鼠控制。',403)
              return json({text:action.label+'？请在 60 秒内确认。',action,mac:true})
            }
            if(b.mode==='mac'&&b.background===true)return await startJob()
            if(b.mode==='mac')return json({mac:true,text:'请用明确的软件操作，例如「打开微信」「暂停音乐」「音量调到 50%」「用 Safari 搜索 上海天气」或「新建备忘录：明天下午三点开会」。每次操作仍需确认。'})
            const light=await lan.query(b.text,device.id)
            if(light)return json({...light,lan:true})
            const result=await house.query(b.text,device.id)
            if(result)return json({...result,house:true})
          }
          if(b.mode==='chat'&&b.background===true)return await startJob()
          if(!['chat','summary'].includes(b.mode))fail('未知的对话模式')
          return json({...await assistant.reply(b,device.id),chat:true})
        }
        if(route==='/api/cancel-answer'){assistant.cancel(device.id);return json({})}
        if(route==='/api/confirm-light')return json(await house.confirm(b.id,device.id))
        if(route==='/api/confirm-lan')return json(await lan.confirm(b.id,device.id))
        if(route==='/api/confirm-mac'){
          const requireControl=()=>{
            access.check(auth,local,base)
            if(!local&&(!desktop.status.available||!desktop.status.enabled||!desktop.status.inputEnabled))
              fail('Mac 已停用远程操作。',403)
          }
          requireControl()
          return json({text:(await macActions.execute(b.id,device.id,requireControl)).message})
        }
        if(local||manager){
          if(native&&route==='/api/manager')return json(access.setManager(b.id,b.enabled))
          if(native&&route==='/api/lan-lights')return json(await lan.configure(b))
          if(manager&&route==='/api/manage-monitor'||native&&route==='/api/monitor'){
            if(typeof b.enabled!=='boolean')fail('请选择同步范围')
            access.save({...access.state,monitor:b.enabled});snapshot=null
            return json({enabled:b.enabled})
          }
          if(manager&&route==='/api/manage-devices'&&b.id!==device.id){
            const target=access.device(b.id,false)
            if(!target||target.manager)fail('请在 Mac 主窗口操作。',403)
            desktop.disconnect(b.id);assistant.cancel(b.id);jobs?.cancel(b.id,undefined,true);pad.remove(b.id);access.revoke(b.id);return json({})
          }
          if(manager&&route==='/api/manage-projects'||local&&route==='/api/projects'){
            if(!Array.isArray(b.roots)||!b.roots.every(r=>projects.some(p=>p.cwd===r)))fail('未登记的项目')
            access.save({...access.state,roots:[...new Set(b.roots)]})
            select(b.roots)
            return json({roots})
          }
        }
        if(local) {
          if(route==='/api/relay-qr'){
            if(!relay.listening)fail('请先开启中继。',409)
            // This QR is a public bookmark only. No pairing capability or identity.
            const qr=new QRCode(-1,1)
            qr.addData(relayURL)
            qr.make()
            return json({matrix:qr.modules})
          }
          if(route==='/api/relay'||route==='/api/approver'||route==='/api/monitor'){
            if(device.id!==access.windowDevice?.id)fail('请在 Mac mini 的贾维斯主窗口操作。',403)
            if(route==='/api/relay'){
              const result=await relaySwitch(b.enable)
              if(tunnel)access.save({...access.state,relayEnabled:b.enable&&tunnel.status().configured})
              return json(result)
            }

            return json(access.setApprover(b.id,b.enabled))
          }
          if(route==='/api/house')return json(await house.configure(b))
          if(route==='/api/desktop-settings'){
            if(device.id!==access.windowDevice?.id||!desktop.status.available)fail('请在 Mac 主机应用中打开远控设置。',403)
            desktop.command({type:'localSettings'})
            return json({})
          }
          if(legacyPairing&&route==='/api/pin'){access.setPin(b.pin);return json({})}
          if(legacyPairing&&route==='/api/cancel-pair'){access.pair=null;return json({})}
          if(route==='/api/network'&&tailnet){
            if(typeof b.enable!=='boolean')fail('请选择开启或关闭专网。')
            return json(await network(b.enable))
          }
          if(legacyPairing&&route==='/api/pair'){
            if(!origin)fail('请先在 Mac 上启动私有网络入口')
            const qr=new QRCode(-1,1)
            qr.addData(origin+'/');qr.make()
            return json({expires:access.issue(false),matrix:qr.modules})
          }
          if(route==='/api/revoke'&&b.id!==device.id){
            desktop.disconnect(b.id);assistant.cancel(b.id);jobs?.cancel(b.id,undefined,true);pad.remove(b.id);access.revoke(b.id);return json({})
          }

        }
        if(route==='/api/threads'){
          const result=await statusList(b.since)
          access.check(auth,local,base)
          return json(result)
        }
        if(route==='/api/read')return json(await codex.read(b.id))
        if(route==='/api/send'||route==='/api/queue'){
          const instance=codex,enqueue=route==='/api/queue'
          const run=async()=>{
            if(instance!==codex)fail('授权已变更，请刷新工作台。',409)
            access.check(auth,local,base)
            if(enqueue&&b.model!==undefined)fail('排队留言只能沿用原会话模型。')
            const result=await (enqueue?instance.queue({id:b.id,text:b.text,requestId:b.requestId}):
              instance.send({id:b.id,cwd:b.cwd,text:b.text,expectedTurnId:b.expectedTurnId,resume:b.resume===true,requestId:b.requestId,allowDesktop:b.async===true&&b.allowDesktop===true,...(b.model!==undefined?{model:b.model}:{})}))
            snapshot=null
            return result
          }
          if(b.op!==undefined||b.async||b.requestId!==undefined){
            const owner=[device.id,local,base],kind=enqueue?'queue':'send'
            if(b.op==='status'){
              const receipt=await delivery.confirm(owner,kind,b,(id,key)=>instance.receivedTurn(id,key))
              access.check(auth,local,base)
              if(instance!==codex)fail('授权已变更，请刷新工作台。',409)
              return json(receipt)
            }
            return json(delivery.dispatch(owner,kind,b,run))
          }
          return json(await run())
        }
        if(route==='/api/interrupt')return json(await codex.interrupt({id:b.id,expectedTurnId:b.expectedTurnId})||{})
        if(route==='/api/list')return json(await files.list(b.cwd,b.path))
        if(route==='/api/file')return json(await files.read(b.cwd,b.path))
        if(route==='/api/save')return json(await files.write(b.cwd,b.path,b.text,b.revision))
        if(upload)return json(await files.upload(b.cwd,b.path,input))
        if(route==='/api/download') {
          const bytes=await files.download(b.cwd,b.path)
          res.writeHead(200,{'Content-Type':'application/octet-stream','Content-Disposition':'attachment'})
          return res.end(bytes)
        }
        fail('接口不存在',404)
      }catch(e){
        if(res.headersSent)return res.destroy()
        res.writeHead(e.status||400,{'Content-Type':'application/json'})
        res.end(JSON.stringify({error:e.code?'操作未能完成，请检查本机设置':e.message||'请求失败'}))
      }
    })
    server.on('upgrade',(req,socket,head)=>{
      const base=entry()
      if(base&&(!publicRelay||req.headers.host===new URL(base).host)&&req.headers.origin===base&&req.url===(publicRelay?relayPath+'stream':'/stream')){
        const token=req.headers['sec-websocket-protocol']
        if(typeof token==='string'){
          const device=access.redeem(token,local,base)
          if(device)return desktop.upgrade(req,socket,head,device)
        }
      }
      socket.destroy()
    })
    if(publicRelay){
      server.headersTimeout=10000;server.requestTimeout=70000;server.maxConnections=64
    }
    return server
  }
  const relay=listener(false,true)
  return {access,local:listener(true),remote:listener(false),relay,relaySwitch,
    setOrigin(next){
      if(origin&&origin!==next){
        access.clearApprovals(origin)
        pad.clearOrigin(origin)
        for(const map of [access.pending,access.sessions,access.tickets])
          for(const [key,item] of map)if(item.origin===origin)map.delete(key)
        if(desktop.client?.entry===origin)desktop.disconnect(desktop.client.device)
      }
      origin=next;access.pair=null
    },
    close(){closeRelay();pad.close();jobs?.close();assistant.close();speech.close();codex.close();desktop.close()}}
}
