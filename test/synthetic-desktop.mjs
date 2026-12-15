// Generated pixels + an independent localhost fixture; never uses the running service.
import http from 'node:http'
import fs from 'node:fs'
import assert from 'node:assert/strict'
import {WebSocketServer} from 'ws'
import {createRequire} from 'node:module'
import {execFileSync,execFile} from 'node:child_process'
import {promisify} from 'node:util'
import {tmpdir} from 'node:os'
import {join} from 'node:path'
const {chromium}=createRequire(import.meta.url)(process.env.PLAYWRIGHT_MODULE||'playwright-core')
const root=process.cwd()
const raw=process.env.SYNTHETIC_STREAM?fs.readFileSync(process.env.SYNTHETIC_STREAM):execFileSync(root+'/build/JarvisHost.app/Contents/MacOS/JarvisHost',['--self-test-encoder'])
const packets=[]
for(let offset=0;offset<raw.length;){const n=raw.readUInt32BE(offset);assert.ok(n>0&&offset+4+n<=raw.length);packets.push(raw.subarray(offset+4,offset+4+n));offset+=n+4}
const metadata=JSON.parse(packets.find(p=>p[0]===0).subarray(1))
const frames=packets.filter(p=>p[0]!==0),key=frames.find(p=>p[0]===1)
const state={type:'ready',available:true,screen:true,input:true,enabled:true,inputEnabled:true,displays:[{id:3,name:'Synthetic',width:640,height:360}]}
const commands=[];let connections=0,current
const bootstrap=`import {mountDesktop} from '/desktop.js';
document.querySelector('#gate').hidden=true;document.querySelector('#shell').hidden=false;
document.querySelector('#work').hidden=true;document.querySelector('#remote').hidden=false;
window.notices=[];window.desktop=mountDesktop(async()=>({ticket:'test-ticket'}),m=>notices.push(m));desktop.update(${JSON.stringify(state)});window.ready=true;`
const webkitCheck=`
try {
  const wait=async test=>{for(let i=0;i<160;i++){if(test())return;await new Promise(r=>setTimeout(r,80))}throw Error('WebKit video timeout: '+notices.join(' / '))};
  document.querySelector('#stream').click();
  await wait(()=>{const v=document.querySelector('#desktopMedia');return v&&!v.hidden&&v.readyState>=2&&!document.querySelector('#control').disabled});
  const v=document.querySelector('#desktopMedia'),c=document.createElement('canvas');c.width=640;c.height=360;
  const ctx=c.getContext('2d');ctx.drawImage(v,0,0);const pixels=[...ctx.getImageData(100,100,1,1).data];
  if(pixels[0]===0||pixels[3]!==255)throw Error('WebKit did not decode a real frame');
  await wait(()=>document.querySelector('#stats').textContent.includes('RTT'));
  const result={mode:'macOS-WebKit',pass:true,pixels,stats:document.querySelector('#stats').textContent,sourceObject:Boolean(v.srcObject),sourceType:v.srcObject?.constructor?.name};
  desktop.stop();window.webkit.messageHandlers.result.postMessage(result);
} catch(error){window.webkit.messageHandlers.result.postMessage({pass:false,error:error.message,notices})}
`
const html=fs.readFileSync(root+'/public/index.html','utf8').replace('<script type="module" src="./app.js"></script>','<script type="module" src="/bootstrap.js"></script>')
const server=http.createServer((req,res)=>{
  const url=new URL(req.url,'http://localhost')
  res.setHeader('Content-Security-Policy',`default-src 'self'; img-src 'self' data: blob:; ${url.searchParams.has('blockmedia')?'':"media-src 'self' blob:;"}`)
  if(url.pathname==='/'){res.setHeader('Content-Type','text/html');res.end(url.searchParams.has('webkit')?html.replace('/bootstrap.js','/bootstrap.js?webkit'):html);return}
  if(url.pathname==='/bootstrap.js'){res.setHeader('Content-Type','text/javascript');res.end(bootstrap+(url.searchParams.has('webkit')?webkitCheck:''));return}
  const name=url.pathname.slice(1)
  if(['desktop.js','app.css','icon.svg','icon-192.png','manifest.webmanifest'].includes(name)){
    res.setHeader('Content-Type',name.endsWith('.js')?'text/javascript':name.endsWith('.css')?'text/css':name.endsWith('.svg')?'image/svg+xml':name.endsWith('.webmanifest')?'application/manifest+json':'image/png')
    res.end(fs.readFileSync(root+'/public/'+name));return
  }
  res.writeHead(404);res.end()
})
const wss=new WebSocketServer({server})
wss.on('connection',ws=>{
  connections++;current=ws;ws.send(JSON.stringify(state));const timers=[]
  ws.on('message',bytes=>{
    const m=JSON.parse(bytes.toString());commands.push(m)
    if(m.type==='ping')ws.send(JSON.stringify({type:'pong',time:m.time}))
    if(m.type==='keyframe')ws.send(key)
    if(m.type==='start'){
      ws.send(JSON.stringify(metadata))
      frames.forEach((frame,i)=>timers.push(setTimeout(()=>{if(ws.readyState===1)ws.send(frame)},30+i*36)))
    }
  })
  ws.on('close',()=>timers.forEach(clearTimeout))
})
await new Promise(r=>server.listen(0,'127.0.0.1',r))
const url='http://127.0.0.1:'+server.address().port
const results=[];let browser,webkitTemp
try{
  if(!process.env.WEBKIT_ONLY)browser=await chromium.launch({headless:true,executablePath:process.env.CHROME_PATH||'/Applications/Google Chrome.app/Contents/MacOS/Google Chrome'})
  const modes=process.env.DESKTOP_CASES?.split(',')||['webcodecs','mse-no-api','mse-rejected','mse-throws','mse-autoplay-block','no-codec','csp-block']
  for(const mode of process.env.WEBKIT_ONLY?[]:modes){
    const page=await browser.newPage({viewport:{width:mode==='webcodecs'?1280:430,height:900},hasTouch:true})
    const errors=[];page.on('pageerror',e=>errors.push(e.message))
    await page.addInitScript(mode=>{
      if(['mse-no-api','mse-autoplay-block','no-codec','csp-block'].includes(mode))Object.defineProperty(window,'VideoDecoder',{value:undefined,configurable:true})
      if(mode==='mse-rejected')VideoDecoder.isConfigSupported=async config=>({supported:false,config})
      if(mode==='mse-throws')VideoDecoder.isConfigSupported=async()=>{throw new Error('H264 unavailable')}
      if(mode==='mse-autoplay-block'){
        const play=HTMLMediaElement.prototype.play
        Object.defineProperty(HTMLMediaElement.prototype,'autoplay',{configurable:true,get(){return false},set(){}})
        HTMLMediaElement.prototype.play=function(){return window.resumeAutoplay?play.call(this):Promise.reject(new DOMException('Gesture required','NotAllowedError'))}
      }
      if(mode==='no-codec')for(const name of ['MediaSource','ManagedMediaSource'])Object.defineProperty(window,name,{value:undefined,configurable:true})
    },mode)
    const before=connections
    await page.goto(url+(mode==='csp-block'?'/?blockmedia':''));await page.waitForFunction(()=>window.ready)
    assert.equal(connections,before,'connected without user intent')
    if(mode==='no-codec'){
      assert.ok(await page.isDisabled('#stream'));assert.match(await page.textContent('#screenMessage'),/iOS 17.1/)
      results.push({mode,pass:true});await page.close();continue
    }
    await page.evaluate(()=>desktop.update({screen:false}))
    assert.ok(await page.isDisabled('#stream'));assert.match(await page.textContent('#screenMessage'),/录屏权限尚未生效/)
    await page.evaluate(()=>desktop.update({screen:true}));await page.click('#stream')
    if(mode==='csp-block'){
      await page.waitForFunction(()=>notices.length>0)
      assert.match((await page.evaluate(()=>notices)).join(' '),/兼容视频|安全策略/)
      assert.equal(await page.textContent('#stream'),'连接桌面');results.push({mode,pass:true});await page.close();continue
    }
    const selector=mode==='webcodecs'?'#video':'#desktopMedia'
    if(mode==='mse-autoplay-block'){
      await page.waitForFunction(()=>document.querySelector('#remoteHelp').textContent.includes('暂停'))
      await page.evaluate(()=>window.resumeAutoplay=true);await page.click(selector)
      await page.waitForFunction(()=>!document.querySelector('#desktopMedia').paused&&!document.querySelector('#remoteHelp').textContent.includes('暂停'))
    }
    const ready=()=>page.waitForFunction(selector=>{
      const el=document.querySelector(selector)
      return !el.hidden&&(el.tagName==='CANVAS'||el.readyState>=2)&&!document.querySelector('#control').disabled
    },selector,{timeout:12000})
    try{await ready()}catch(error){console.error(mode,await page.evaluate(()=>({notices,message:document.querySelector('#screenMessage').textContent,help:document.querySelector('#remoteHelp').textContent})));throw error}
    const pixels=await page.evaluate(selector=>{
      const source=document.querySelector(selector),c=document.createElement('canvas');c.width=640;c.height=360
      const ctx=c.getContext('2d');ctx.drawImage(source,0,0);return [...ctx.getImageData(100,100,1,1).data]
    },selector)
    assert.equal(pixels[3],255);assert.ok(pixels[0]>0,JSON.stringify({mode,pixels}))
    const start=commands.length
    await page.click(selector);await page.keyboard.press('a')
    assert.equal(commands.slice(start).some(m=>['key','pointer'].includes(m.type)),false,'view-only transmitted input')
    await page.click('#control');await page.keyboard.press('a');await page.click(selector,{button:'right'});await page.waitForTimeout(80)
    assert.ok(commands.slice(start).some(m=>m.type==='key'&&m.code==='KeyA'&&m.down))
    assert.ok(commands.slice(start).some(m=>m.type==='pointer'&&m.button===1&&m.action==='down'))
    await page.click('#enterText');await page.fill('dialog textarea','中文输入 ✓');await page.click('dialog button[value=send]');await page.waitForTimeout(60)
    assert.ok(commands.slice(start).some(m=>m.type==='text'&&m.text==='中文输入 ✓'))
    const cdp=await page.context().newCDPSession(page),rect=await page.locator(selector).boundingBox(),pt={x:rect.x+30,y:rect.y+30}
    await cdp.send('Input.dispatchTouchEvent',{type:'touchStart',touchPoints:[pt]})
    await cdp.send('Input.dispatchTouchEvent',{type:'touchEnd',touchPoints:[]})
    await cdp.send('Input.dispatchTouchEvent',{type:'touchStart',touchPoints:[{...pt,id:1},{x:pt.x+40,y:pt.y,id:2}]})
    await cdp.send('Input.dispatchTouchEvent',{type:'touchMove',touchPoints:[{x:pt.x,y:pt.y-15,id:1},{x:pt.x+40,y:pt.y-15,id:2}]})
    await page.waitForTimeout(60);await cdp.send('Input.dispatchTouchEvent',{type:'touchEnd',touchPoints:[]})
    assert.ok(commands.slice(start).some(m=>m.type==='scroll'),'two-finger touch did not scroll')
    await page.evaluate(()=>desktop.update({inputEnabled:false}))
    assert.ok(await page.isDisabled('#control'));assert.match(await page.textContent('#remoteHelp'),/辅助功能权限/)
    await page.evaluate(()=>desktop.update({inputEnabled:true}));await page.selectOption('#quality',{index:2});await ready()
    assert.equal(await page.textContent('#control'),'开启控制','quality switch retained control')
    if(mode==='webcodecs'||mode==='mse-no-api'){
      const was=connections;current.close(1011);await page.waitForTimeout(1500);await ready()
      assert.ok(connections>was);assert.equal(await page.textContent('#control'),'开启控制')
      await page.evaluate(()=>{window.__hidden=true;Object.defineProperty(document,'hidden',{configurable:true,get:()=>window.__hidden});document.dispatchEvent(new Event('visibilitychange'))})
      assert.equal(await page.isVisible(selector),false,'background kept desktop visible')
      await page.evaluate(()=>{window.__hidden=false;document.dispatchEvent(new Event('visibilitychange'))});await ready()
    }
    await page.waitForFunction(()=>document.querySelector('#stats').textContent.includes('RTT'))
    const stats=await page.textContent('#stats');if(mode!=='webcodecs')assert.match(stats,/兼容视频/)
    await page.click('#stream');await page.waitForTimeout(80)
    assert.equal(await page.isVisible(selector),false);assert.equal(await page.textContent('#stream'),'连接桌面');assert.deepEqual(errors,[])
    results.push({mode,pass:true,pixels,stats});await page.close()
  }
  // Optional local WebKit harness. It must open only this temporary fixture URL.
  if(process.env.WEBKIT_RUNNER||process.env.WEBKIT_CHECK){
    let runner=process.env.WEBKIT_RUNNER
    if(!runner){
      webkitTemp=fs.mkdtempSync(join(tmpdir(),'jarvis-webkit-synthetic-'))
      const source=join(webkitTemp,'check.swift');runner=join(webkitTemp,'check')
      fs.writeFileSync(source,`import AppKit
import WebKit
final class Runner: NSObject, NSApplicationDelegate, WKScriptMessageHandler {
 var window: NSWindow!; var web: WKWebView!
 func applicationDidFinishLaunching(_ notification: Notification) {
  let config=WKWebViewConfiguration();config.websiteDataStore = .nonPersistent()
  config.mediaTypesRequiringUserActionForPlayback=[]
  config.userContentController.add(self,name:"result")
  config.userContentController.addUserScript(WKUserScript(source:"Object.defineProperty(window,'VideoDecoder',{value:undefined,configurable:true})",injectionTime:.atDocumentStart,forMainFrameOnly:true))
  web=WKWebView(frame:NSRect(x:0,y:0,width:430,height:900),configuration:config)
  window=NSWindow(contentRect:web.frame,styleMask:[.titled,.closable],backing:.buffered,defer:false)
  window.title="贾维斯 · 纯合成视频测试";window.contentView=web;window.orderFront(nil)
  guard CommandLine.arguments.count==2,let url=URL(string:CommandLine.arguments[1]),url.host=="127.0.0.1" else {exit(2)}
  web.load(URLRequest(url:url));DispatchQueue.main.asyncAfter(deadline:.now()+18){exit(1)}
 }
 func userContentController(_ userContentController:WKUserContentController,didReceive message:WKScriptMessage){
  if let data=try? JSONSerialization.data(withJSONObject:message.body,options:[.sortedKeys]),let text=String(data:data,encoding:.utf8){print(text)}
  exit(0)
 }
}
let app=NSApplication.shared;app.setActivationPolicy(.accessory)
let runner=Runner();app.delegate=runner;app.run()
`)
      execFileSync('xcrun',['swiftc','-swift-version','5','-module-cache-path',join(webkitTemp,'modules'),'-framework','AppKit','-framework','WebKit',source,'-o',runner],{timeout:120000})
    }
    const {stdout}=await promisify(execFile)(runner,[url+'/?webkit'+(process.env.WEBKIT_OLD_CSP?'&blockmedia':'')],{timeout:20000})
    const result=JSON.parse(stdout.trim().split('\n').at(-1));assert.equal(result.pass,true,JSON.stringify(result));results.push(result)
  }
  console.log(JSON.stringify({pass:true,results,connections,commands:commands.length}))
}finally{
  await browser?.close();for(const client of wss.clients)client.terminate();wss.close();await new Promise(r=>server.close(r))
  if(webkitTemp)fs.rmSync(webkitTemp,{recursive:true,force:true})
}
