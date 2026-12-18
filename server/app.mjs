import http from 'node:http'
import {gzip} from 'node:zlib'
import {createHash,randomUUID} from 'node:crypto'
import {readFileSync} from 'node:fs'
import {extname,join} from 'node:path'
import QRCode from 'qrcode-terminal/vendor/QRCode/index.js'
import {Access, fail} from './access.mjs'
import {Files} from './files.mjs'
import {imageType} from './image-format.mjs'
import {threadView,readThreadImage,projectImageIndex} from './thread-view.mjs'
import {threadPreview} from './thread-preview.mjs'
import {Assistant} from './assistant.mjs'
import {workspaceService} from './workspace-service.mjs'
import {isWorkspaceRequest} from '../public/workspace-intent.js'
import {speechDraft} from './speech-draft.mjs'
import {Speech} from './speech.mjs'
import {House} from './house.mjs'

import {frameEncoder} from './android-frame.mjs'
import {AndroidPhone} from './android.mjs'
import {DisplayPower} from './display-power.mjs'
import {AndroidControl,isAndroidRequest} from './android-control.mjs'
import {isSingleLight,parseAndroidTask} from '../public/android-tasks.js'
import {DevicePlans} from './device-plans.mjs'
import {MacActions} from './mac-actions.mjs'
import {LanLights} from './lan-lights.mjs'
import {Pad} from './pad.mjs'
import {Delivery} from './delivery.mjs'
import {Jobs} from './jobs.mjs'
import {Watch} from './watch.mjs'
import {WatchPush} from './watch-push.mjs'
import {WebPush} from './web-push.mjs'
import {quantAlerts} from './quant-alerts.mjs'
import {WebAlerts} from './web-alerts.mjs'
import {ServerMetrics} from './server-metrics.mjs'

export const relayOrigin='https://relay.example.com'
export const relayPath='/jarvis/'
export const relayURL=relayOrigin+relayPath
const mime={'.html':'text/html; charset=utf-8','.css':'text/css','.js':'text/javascript','.png':'image/png','.webmanifest':'application/manifest+json','.woff2':'font/woff2'}
const assets=new Set(['index.html','app.css','app.js','android.js','android.css','pixel.js','voice.js','voice.css','console.css','agent.css','agent-feed.css','agent-chat.css','console.js','approval.js','task-push.js','pad.js','delivery.js','jobs.js','models.js','fonts/pixel.woff2','desktop.js','manifest.webmanifest','sw.js','icon-192.png','icon-512.png','touch.png'])
assets.add('android-tasks.js')
assets.add('mac-intent.js')
assets.add('device-flow.js')
assets.add('workspace-intent.js')
assets.add('workspace-ui.js')
assets.add('thread-view.js')
assets.add('relay-tour.js')
assets.add('agent-tour.css')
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

export function createApp({state,root,projects=[],discover,makeCodex,desktop,origin='',adminOrigin,network,
  phone=new AndroidPhone({root}),macActions=new MacActions(),lan=new LanLights(state),tunnel,relayOnly=false,watchPush=new WatchPush(state),webPush=new WebPush(state),
  assistant=new Assistant(),jobs=assistant instanceof Assistant?new Jobs():null,speech=new Speech(),house=new House(state),
  serverMetrics=new ServerMetrics(state),displayPower=new DisplayPower({root}),previewImage=threadPreview(root)}) {
  const access=new Access(state)
  const imageIndex=projectImageIndex()
  const android=new AndroidControl(phone,{encode:frameEncoder(root)})
  const plans=new DevicePlans({mac:macActions,android,assistant})
  const shortcutIds=new Map()
  // A fresh grant cannot resurrect an earlier request, even if access is
  // restored while an Android operation awaits the next screen.
  const relayGrants=new Map()
  function relayGrant(id){
    if(!relayGrants.has(id))relayGrants.set(id,{})
    return relayGrants.get(id)
  }
  function cancelAndroid(id){
    plans.forget(id)
    relayGrants.delete(id)
    android.cancel(id)
  }
  function revoke(id){
    workspace.forget(id);cancelAndroid(id);desktop.disconnect(id)
    assistant.cancel('dictation:'+id);assistant.cancel(id);jobs?.cancel(id,undefined,true)
    pad.remove(id);access.revoke(id)
  }
  const online=()=>relay.listening
  const webAlerts=new WebAlerts({access,sender:webPush,origin:relayOrigin,online})
  const quant=quantAlerts(state,access,webAlerts)
  const watch=new Watch({access,push:watchPush,online,webAlerts})
  if(jobs)jobs.onFinish=(status,at,owner)=>watch.finish({status,at,owner})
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
    const available=new Set(projects.map(p=>p.cwd))
    const next=[...new Set(selected)].filter(cwd=>available.has(cwd))
    if(roots&&JSON.stringify(next)===JSON.stringify(roots))return
    jobs?.retain(next)
    snapshot=null
    const expanding=roots?.every(r=>next.includes(r))
    roots=next
    imageIndex.clear()
    files=new Files({roots})
    if(expanding&&codex?.extendRoots)codex.extendRoots(roots)
    else{
      codex?.close()
      codex=makeCodex(roots)
      const instance=codex
      instance.onFinish=event=>{if(instance===codex)watch.finish(event)}
    }
    watch.reset(codex.codexHome,roots)
  }
  const workspace=workspaceService({
    discover,read:()=>({projects,roots,saved:access.state.roots,codexHome:codex?.codexHome}),
    replace(next){
      projects=next
      select(access.state.roots)
    },
    grant(cwd){
      const next=[...new Set([...access.state.roots,cwd])]
      access.save({...access.state,roots:next})
      select(next)
    }
  })
  workspace.refresh(true)
  if(!roots)select(access.state.roots)
  async function statusList(since){
    const instance=codex,monitor=access.state.monitor===true
    if(!snapshot||(!snapshot.pending&&(!since||snapshot.until<Date.now()))){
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
      const record=snapshot={until:Date.now()+700,result,pending:true}
      result.then(()=>{record.pending=false},()=>{if(snapshot===record)snapshot=null})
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
    for(const d of access.state.devices)if(d.origin===relayOrigin)plans.forget(d.id)
    for(const id of relayGrants.keys())cancelAndroid(id)
    if(!relay.listening)return
    relay.close();relay.closeAllConnections()
    access.clearApprovals(relayOrigin)
    pad.clearOrigin(relayOrigin)
    if(desktop.client?.entry===relayOrigin)desktop.disconnect(desktop.client.device)
    for(const [id,pending] of access.pending)if(pending.origin===relayOrigin)access.pending.delete(id)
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
      const policy="default-src 'self'; base-uri 'none'; object-src 'none'; frame-ancestors 'none'; form-action 'none'; img-src 'self' blob: data:; media-src 'self' blob:; connect-src 'self' "+base.replace(/^http/,'ws')
      res.setHeader('Content-Security-Policy',policy)
      try {
        if(!base||(local||publicRelay)&&req.headers.host!==new URL(base).host)fail('地址无效',403)
        const url=new URL(req.url,base)
        if(publicRelay&&(!url.pathname.startsWith(relayPath)||url.origin!==relayOrigin))fail('地址无效',403)
        const route=publicRelay?url.pathname.slice(relayPath.length-1):url.pathname
        // Compress only static assets and workspace text. Do not combine
        // credentials, challenges, pairing data or image bytes with this path.
        const sendText=(type,payload,validate)=>{
          const finish=(data,compressed=false)=>{
            if(res.destroyed)return
            validate?.()
            res.writeHead(200,{'Content-Type':type,'Vary':'Accept-Encoding',...(compressed?{'Content-Encoding':'gzip'}:{})})
            res.end(data)
          }
          if(payload.length<2048||!/(?:^|,)\s*gzip\s*(?:,|$)/i.test(req.headers['accept-encoding']||''))return finish(payload)
          return new Promise((resolve,reject)=>gzip(payload,{level:3},(error,data)=>{
            try{finish(error?payload:data,!error);resolve()}catch(e){reject(e)}
          }))
        }
        if(req.method==='GET'){
          const file=route==='/'?'index.html':route.slice(1)
          if(!assets.has(file))fail('没有该页面',404)
          const data=readFileSync(join(root,'public',file))
          const retry=publicRelay&&url.search==='?retry=1'
          if(file==='index.html'){
            let html=data.toString('utf8').replace(/\r\n?/g,'\n')
            // Allow only the bundled startup guard, never arbitrary inline JS.
            const guard=html.match(/<script id="startup">([\s\S]*?)<\/script>/)?.[1]
            if(guard){
              const hash=createHash('sha256').update(guard).digest('base64')
              res.setHeader('Content-Security-Policy',policy+"; script-src 'self' 'sha256-"+hash+"'")
            }
            if(retry)html=html.replaceAll('"./app.js"','"./app.js?retry=1"').replaceAll('"./app.css"','"./app.css?retry=1"')
            res.writeHead(200,{'Content-Type':mime['.html']})
            return res.end(html.replace('<body>','<body data-entry="'+(local?'host':publicRelay?'relay':tailnet?'tailnet':'private')+'">'))
          }
          // Give a failed module fetch a fresh URL and an uncompressed fallback.
          if(!retry&&/\.(js|css)$/.test(file))return await sendText(mime[extname(file)],data)
          res.writeHead(200,{'Content-Type':mime[extname(file)]})
          if(!publicRelay&&file==='manifest.webmanifest')return res.end(JSON.stringify({...JSON.parse(data),id:'/'}))
          return res.end(data)
        }
        if(req.method!=='POST'||req.headers.origin!==base||req.headers['x-jarvis']!=='1')fail('请求来源无效',403)
        const json=out=>{res.writeHead(200,{'Content-Type':'application/json'});res.end(JSON.stringify(out))}
        const auth=req.headers.authorization?.match(/^Bearer ([\w-]+)$/)?.[1]
        if(route==='/api/quant-signal'){
          if(!publicRelay||req.url!=='/jarvis/api/quant-signal')fail('没有该页面',404)
          if(!await quant(await body(req,true,512),req.headers['x-quant-signature']))fail('未能确认信号',403)
          return json({sent:true})
        }
        // The cloud sampler uses the loopback-only reverse forward. This path
        // is intentionally absent from the public Nginx allowlist. A sampler
        // signature can only replace metrics; it never creates a user session.
        if(route==='/api/host-metrics'){
          if(!publicRelay||req.url!=='/jarvis/api/host-metrics')fail('没有该页面',404)
          if(!serverMetrics.accept(await body(req,true,65536),req.headers['x-jarvis-metrics']))fail('签名无效',403)
          return json({accepted:true})
        }
        if(!local&&['/api/request-access','/api/wait-access'].includes(route)){
          const b=await body(req,false,4096)
          if(!publicRelay&&b.scope==='watch')fail('请使用手表中继入口',403)
          return json(route==='/api/request-access'?access.startApproval(b,base):access.pollApproval(b,base))
        }
        if(!local&&(publicRelay||!legacyPairing)&&route==='/api/enroll')fail('网页入口只允许由可信设备批准。',403)
        if(['/api/enroll','/api/challenge','/api/login'].includes(route)){
          const b=await body(req,false,4096)
          if(!local&&!publicRelay&&tailnet&&access.device(b.id,false)?.origin!==base)
            fail('请为此专网地址重新申请设备授权。',401)
          return json(access[route.slice(5)](b,local,base))
        }
        const check=()=>access.check(auth,local,base)
        if(check().scope==='watch'){
          if(!publicRelay||route!=='/api/answer')fail('手表仅可查询任务状态、管理本表提醒',403)
          const input=await body(req,false,4096)
          const d=check()
          seen.set(d.id,Date.now())
          return json(await watch.handle(input,check,async()=>{
            const {threads}=await statusList('watch')
            return threads.filter(t=>t.status==='active').length+(jobs?.activeCount||0)
          }))
        }
        const upload=route==='/api/upload'
        const input=route==='/api/speech'?await body(req,true,46*32000):await body(req,upload)
        const device=access.check(auth,local,base)
        const manager=!local&&device.manager===true
        const native=local&&device.id===access.windowDevice?.id
        if(route==='/api/me'||route==='/api/threads')workspace.refresh()
        if(!local)seen.set(device.id,Date.now())
        const b=upload?Object.fromEntries(url.searchParams):input
        const androidAllowed=d=>publicRelay?
          d.origin===relayOrigin&&d.manager===true&&d.relayAndroid===true:
          local?d.id===access.windowDevice?.id:tailnet&&d.manager===true
        const grant=publicRelay&&androidAllowed(device)?relayGrant(device.id):null
        const checkAndroidGrant=()=>{
          if(!androidAllowed(check())||publicRelay&&(!grant||grant!==relayGrants.get(device.id)))
            fail(publicRelay?'请在 Mac 主窗口为此中继管理设备开启安卓控制。':'仅贾维斯主窗口和专网管理设备可以操作安卓手机。',403)
        }
        const requireAndroid=()=>{
          checkAndroidGrant()
          if(req.aborted||res.destroyed)fail('连接已结束。',409)
        }
        const macAllowed=()=>local||!!(desktop.status.available&&desktop.status.enabled&&desktop.status.inputEnabled)
        const requireMac=()=>{
          check()
          if(!macAllowed())fail('Mac 已停用远程操作，请在本机打开远程查看和键鼠控制。',403)
          if(req.aborted||res.destroyed)fail('连接已结束。',409)
        }
        const requireLight=()=>{
          const current=check()
          if(!publicRelay||current.manager!==true)fail('请在已授权的中继管理设备上操作单盏灯。',403)
          if(req.aborted||res.destroyed)fail('连接已结束。',409)
        }
        if(route==='/api/me')return json({admin:local,name:device.name,id:device.id,origin:local?origin:base,
          projects:projects.filter(p=>local||manager||roots.includes(p.cwd)),roots,desktop:desktop.status,
          portal:{version:6,threadImages:true,devicePlans:true,macControl:macAllowed(),workspaceSync:true,speechDraft:true,android:androidAllowed(device),miLight:publicRelay&&manager,webPush:publicRelay,models:typeof codex.models==='function',desktopDelivery:true,pad:true,agent:!!jobs,delivery:true,manager,relayOnly,tailnet,lan: native ? lan.setup():{configured:lan.setup().configured},monitor:access.state.monitor===true,canApprove:access.canApprove(device),publicRelay,
            ...(local?{relay:relayInfo()}:{}),serverMetrics:serverMetrics.snapshot(),speech:speech.available,house:local?house.setup():{configured:house.setup().configured}},
          pinSet:local&&!!access.state.pin,
          pairUntil:local&&access.pair?.attempts>0?access.pair.expires:0,
          devices:local||manager?access.state.devices.filter(d=>local||!d.admin).map(({id,name,at,admin,approver,manager,origin,scope,relayAndroid,webAlerts})=>({
            id,name,at,admin,approver,manager,origin,scope,online:Date.now()-(seen.get(id)||0)<20000,
            relayAndroid:origin===relayOrigin&&manager===true&&relayAndroid===true,
            ...(native?{webAlertsEnabled:!!webAlerts}:{})
          })):[]})
        if(route==='/api/review-access')return json(access.reviewApproval(b.code,device))
        if(route==='/api/decide-access')return json(access.decideApproval(b,device))
        if(route==='/api/logout'){revoke(device.id);return json({})}
        if(route==='/api/desktop')return json(access.ticket(device.id,base))
        if(route==='/api/speech')return json(await speech.recognize(input))
        if(route==='/api/answer'){
          if(b.mode==='devicePlan')
            return json(await plans.handle(b,device.id,target=>target==='android'?requireAndroid():requireMac()))
          if(b.mode==='relayAndroidAccess'){
            if(!native)fail('请在 Mac mini 的贾维斯主窗口操作。',403)
            if(Object.keys(b).length!==3)fail('安卓权限参数无效。')
            const result=access.setRelayAndroid(b.id,b.enabled,relayOrigin)
            if(!b.enabled)cancelAndroid(b.id)
            return json(result)
          }
          if(b.mode==='speechDraft'){
            const before=roots
            const result=await speechDraft({text:b.text,projects:projects.filter(p=>before.includes(p.cwd)),
              assistant:b.localOnly===true?undefined:assistant,device:device.id})
            check()
            if(before!==roots)fail('工作区已变化，请重新整理。',409)
            return json(result)
          }
          if(b.mode==='workspace'||(['chat','mac'].includes(b.mode)&&isWorkspaceRequest(b.text))){
            const request=b.mode==='workspace'?b:{op:'scan',text:b.text}
            const result=workspace.answer(request,device.id,native||manager)
            snapshot=null
            return json(result)
          }
          if(b.mode==='homeShortcut'){
            const {key,requestId}=b
            const relayDoor=publicRelay&&key==='door'
            const confirm=relayDoor&&Object.hasOwn(b,'ticket')
            if(!['display','door','lights'].includes(key)||typeof requestId!=='string'||
               !/^[a-f0-9]{8}-(?:[a-f0-9]{4}-){3}[a-f0-9]{12}$/.test(requestId)||
               Object.keys(b).length!==(confirm?4:3)||confirm&&typeof b.ticket!=='string')
              fail('无效的快捷操作。')
            let deadline
            const guard=()=>{
              const d=check()
              if(req.aborted||res.destroyed)fail('连接已结束。',409)
              if(deadline&&Date.now()>=deadline)fail('开门操作已超时，请先核对门禁响应。',409)
              if(key!=='display')return requireAndroid()
              if(native&&d.id===access.windowDevice?.id)return
              if(local||!d.manager||(!publicRelay&&!tailnet))fail('仅主窗口和管理设备可以开关屏幕。',403)
              if(!desktop.status.available||!desktop.status.enabled||!desktop.status.inputEnabled)
                fail('请先在 Mac 允许远程查看和键鼠控制。',403)
            }
            guard()
            const now=Date.now()
            for(const [id,expires] of shortcutIds)if(expires<=now)shortcutIds.delete(id)
            if(confirm){
              const pending=grant.door
              if(!pending||pending.ticket!==b.ticket||pending.requestId!==requestId||pending.session!==access.sessions.get(auth)||now>=pending.until)
                fail('开门请求已失效，请重新核对后再操作。',409)
              delete grant.door
              deadline=pending.until
            }else{
              if(shortcutIds.has(requestId)||shortcutIds.size>=150)fail('请勿重复发送快捷操作。',429)
              shortcutIds.set(requestId,now+120000)
              if(relayDoor){
                const ticket=randomUUID()
                grant.door={requestId,ticket,session:access.sessions.get(auth),until:now+30000}
                return json({confirmDoor:true,ticket,text:'已核对设备授权，本次开门凭据仅可使用一次。'})
              }
            }
            // Only a fixed HOME cleanup may outlive the HTTP request. The
            // original session and device grant must still be valid for it.
            const result=key==='display'?await displayPower.toggle(guard):await android.shortcut(key,guard,checkAndroidGrant)
            guard()
            return json(result)
          }
          if(b.mode==='miLight'){
            requireLight()
            if(b.op!=='confirm'||typeof b.id!=='string'||Object.keys(b).length!==3)fail('无效的灯光确认。')
            return json(await android.confirmLight(b.id,device.id,requireLight))
          }
          // Old clients may send unspecialized chat to the project agent.
          // Recognize the same actionable intents here, before any model call.
          const task=b.mode==='chat'&&parseAndroidTask(b.text)
          if(isSingleLight(task)){
            // A configured gateway is not evidence that it owns this lamp.
            // Only a unique match takes precedence. Do not retry via another
            // backend on IO failure, ambiguity, or an unverified result.
            if(task.implicitHome){
              const command=(task.desired==='on'?'打开':'关闭')+task.text
              const light=await lan.query(command,device.id)
              if(light)return json({...light,lan:true})
              const result=await house.query(command,device.id,{allowUnmatched:true})
              if(result)return json({...result,house:true})
            }
            if(publicRelay)requireLight()
            else requireAndroid()
            return json(android.propose(b.text,device.id,publicRelay))
          }
          const configuredHome=task?.implicitHome&&task.op!=='launch'&&(lan.setup().configured||house.setup().configured)
          if(b.mode==='android'||((b.mode==='chat'||b.mode==='mac')&&isAndroidRequest(b.text))||task&&!configuredHome){
            requireAndroid()
            if(b.mode==='android'&&b.op==='startWindow'&&!native)fail('仅 Mac 主窗口可启动本机安卓窗口。',403)
            const result=b.mode==='android'?await android.handle(b,device.id,requireAndroid,native):android.propose(b.text,device.id)
            requireAndroid()
            return json(result)
          }
          if(b.mode==='webPush'){
            if(!publicRelay)fail('请使用已授权的手机访问中继入口。',403)
            return json(await webAlerts.handle(b,check))
          }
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
              requireMac()
              return json({text:action.label+'？请在 60 秒内确认。',action,mac:true})
            }
            if(b.mode==='mac'&&b.background===true)return await startJob()
            if(b.mode==='mac')return json({mac:true,text:'请用明确的软件操作，例如「打开微信」「暂停音乐」「音量调到 50%」「用 Safari 搜索 上海天气」或「新建备忘录：明天下午三点开会」。每次操作仍需确认。'})
            const light=await lan.query(b.text,device.id)
            if(light)return json({...light,lan:true})
            const result=await house.query(b.text,device.id)
            if(result)return json({...result,house:true})
            if(configuredHome){
              requireAndroid()
              return json(android.propose(b.text,device.id))
            }
          }
          if(b.mode==='chat'&&b.background===true)return await startJob()
          if(!['chat','summary'].includes(b.mode))fail('未知的对话模式')
          return json({...await assistant.reply(b,device.id),chat:true})
        }
        if(route==='/api/cancel-answer'){assistant.cancel(device.id);return json({})}
        if(route==='/api/confirm-light')return json(await house.confirm(b.id,device.id))
        if(route==='/api/confirm-lan')return json(await lan.confirm(b.id,device.id))
        if(route==='/api/confirm-mac'){
          requireMac()
          const result=await macActions.execute(b.id,device.id,requireMac)
          requireMac()
          return json({text:result.message})
        }
        if(local||manager){
          if(native&&route==='/api/manager'){
            const result=access.setManager(b.id,b.enabled)
            if(!b.enabled){workspace.forget(b.id);cancelAndroid(b.id)}
            return json(result)
          }
          if(native&&route==='/api/lan-lights')return json(await lan.configure(b))
          if(manager&&route==='/api/manage-monitor'||native&&route==='/api/monitor'){
            if(typeof b.enabled!=='boolean')fail('请选择同步范围')
            access.save({...access.state,monitor:b.enabled});snapshot=null
            return json({enabled:b.enabled})
          }
          if(manager&&route==='/api/manage-devices'&&b.id!==device.id){
            const target=access.device(b.id,false)
            if(!target||target.manager)fail('请在 Mac 主窗口操作。',403)
            revoke(b.id);return json({})
          }
          if(manager&&route==='/api/manage-projects'||local&&route==='/api/projects'){
            workspace.refresh(true)
            if(!Array.isArray(b.roots)||!b.roots.every(r=>projects.some(p=>p.cwd===r)))fail('未登记的项目')
            access.save({...access.state,roots:[...new Set(b.roots)]})
            select(b.roots)
            return json({roots})
          }
        }
        if(local) {
          if(native&&route==='/api/android-qr'&&tailnet){
            if(!origin)fail('请先开启 Tailscale 专网访问。',409)
            const url=origin+'/#android'
            const code=new QRCode(-1,1)
            code.addData(url);code.make()
            return json({matrix:code.modules,url})
          }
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
            revoke(b.id);return json({})
          }

        }
        if(route==='/api/threads'){
          const scope=roots,monitor=access.state.monitor
          const result=await statusList(b.since)
          return await sendText('application/json',JSON.stringify(result),()=>{
            check()
            if(scope!==roots||monitor!==access.state.monitor)fail('项目授权已更新，请刷新。',409)
          })
        }
        if(route==='/api/read'){
          const instance=codex,scope=roots
          const validate=()=>{
            check()
            if(scope!==roots||instance!==codex)fail('授权已变更，请刷新工作台。',409)
          }
          if('image' in b){
            const start=performance.now()
            const bytes=await readThreadImage(instance,files,b.id,b.image,imageIndex)
            validate()
            if(res.destroyed)return
            const type=imageType(bytes),loaded=performance.now()
            const abort=new AbortController()
            const cancel=()=>abort.abort()
            res.once?.('close',cancel)
            let image
            try{
              image=b.preview===true?await previewImage(bytes,type,abort.signal):{bytes,type}
            }finally{res.off?.('close',cancel)}
            if(res.destroyed)return
            validate()
            const reduced=image.bytes!==bytes
            res.writeHead(200,{'Content-Type':reduced?imageType(image.bytes):type,'Content-Length':image.bytes.length,
              ...(reduced?{'X-Jarvis-Original-Bytes':String(bytes.length)}:{}),
              'Server-Timing':'source;dur='+Math.round(loaded-start)+', resize;dur='+Math.round(performance.now()-loaded),
              'Cache-Control':'private, no-store','X-Accel-Buffering':'no','Cross-Origin-Resource-Policy':'same-origin'})
            return res.end(image.bytes)
          }
          const data=await instance.read(b.id,{compact:true})
          validate()
          const paths=new Map()
          const {thread,items}=threadView(data,paths)
          imageIndex.remember(thread.id,paths)
          // The phone holds the version. No per-client transcript cache is
          // necessary, even when the task status changes on every poll.
          const version=createHash('sha256').update(JSON.stringify([thread.id,items])).digest('base64url')
          return await sendText('application/json',JSON.stringify(b.since===version?{thread,version,unchanged:true}:{thread,version,items}),validate)
        }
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
        for(const d of access.state.devices)if(d.origin===origin)plans.forget(d.id)
        access.clearApprovals(origin)
        pad.clearOrigin(origin)
        for(const map of [access.pending,access.sessions,access.tickets])
          for(const [key,item] of map)if(item.origin===origin)map.delete(key)
        if(desktop.client?.entry===origin)desktop.disconnect(desktop.client.device)
      }
      origin=next;access.pair=null
    },
    close(){closeRelay();plans.close();android.close();watch.close();pad.close();jobs?.close();assistant.close();speech.close();codex.close();desktop.close()}}
}
