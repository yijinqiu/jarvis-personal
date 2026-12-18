// Optional browser test: node test/android-remote.mjs (or set PLAYWRIGHT_MODULE).
// Two ephemeral loopback listeners, real device approval/signatures, fake phone.
// No relay listener, Tailscale, emulator, OS input or screen recording required.
import assert from 'node:assert/strict'
import {once} from 'node:events'
import {mkdtemp,rm} from 'node:fs/promises'
import {request} from 'node:http'
import {createRequire} from 'node:module'
import {tmpdir} from 'node:os'
import {dirname,join} from 'node:path'
import {createApp} from '../server/app.mjs'

const {chromium}=createRequire(import.meta.url)(process.env.PLAYWRIGHT_MODULE||'playwright-core')
const state=await mkdtemp(join(tmpdir(),'jarvis-android-remote-'))
const adminOrigin='http://127.0.0.1:49199',origin='https://phone.test.invalid'
const errors=[],actions=[],requests=[]
let browser,png,running=false,frames=0,protectedPage=false
const phone={
  async shortcut(key,check){
    check();actions.push({key})
    return key==='door'?'doorTapped':'lightsOff'
  },
  async status(){
    return {installed:true,localApp:true,running,ready:running,message:running?'已就绪':'已关机',
      apps:[{id:'mihome',name:'米家',installed:true},{id:'taobao',name:'淘宝',installed:false}]}
  },
  async screen(check,resume){
    check();assert.ok(running);frames++
    if(protectedPage&&resume)return null
    if(protectedPage)throw Object.assign(Error('页面保护中'),{status:422})
    return png
  },
  async action(body,check){
    check()
    if(body.op==='start')running=true
    else assert.ok(running)
    if(body.op==='key'&&body.key==='home')protectedPage=false
    actions.push(body)
    return {message:'模拟操作已发送'}
  }
}
const blocked=()=>{errors.push('Unexpected external action');throw Error('Disabled in this fixture')}
const app=createApp({state,origin,adminOrigin,root:process.env.JARVIS_TEST_ROOT||dirname(import.meta.dirname),
  network:blocked,phone,projects:[],makeCodex:()=>({close(){}}),
  displayPower:{toggle:async check=>{check();actions.push({key:'display'});return {text:'Mac mini 显示器已熄屏。'}}},
  desktop:{status:{available:false,enabled:false,screen:false,inputEnabled:false,input:false,displays:[]},
    command:blocked,upgrade:blocked,disconnect(){},close(){}},
  assistant:{reply:blocked,cancel(){},close(){}},speech:{available:false,recognize:blocked,close(){}},
  macActions:{propose:blocked,execute:blocked}})

async function newPage(host=false){
  const options=host?{viewport:{width:1280,height:900}}:{
    viewport:{width:390,height:844},isMobile:true,hasTouch:true,deviceScaleFactor:3,
    userAgent:'Mozilla/5.0 (iPhone; CPU iPhone OS 17_6 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/17.6 Mobile/15E148 Safari/604.1'}
  const context=await browser.newContext({...options,serviceWorkers:'block'})
  context.setDefaultTimeout(12_000)
  const server=host?app.local:app.remote
  await context.routeWebSocket('**/*',ws=>{errors.push('Unexpected WebSocket');return ws.close()})
  await context.route('**/*',async route=>{
    const req=route.request(),url=new URL(req.url())
    if(url.origin!==(host?adminOrigin:origin)){
      errors.push('Unexpected origin '+url.origin)
      return route.abort()
    }
    requests.push(url.pathname)
    try{
      const response=await new Promise((resolve,reject)=>{
        const local=request({host:'127.0.0.1',port:server.address().port,method:req.method(),
          path:url.pathname+url.search,headers:{...req.headers(),host:url.host}},resolve)
        local.on('error',reject)
        local.end(req.postDataBuffer())
      })
      const chunks=[]
      for await(const part of response)chunks.push(part)
      await route.fulfill({status:response.statusCode,headers:response.headers,body:Buffer.concat(chunks)})
    }catch(error){
      if(context.pages().length)errors.push('Loopback request failed: '+error.message)
      await route.abort().catch(()=>{})
    }
  })
  const page=await context.newPage()
  page.on('pageerror',err=>errors.push(err.message))
  if(host)await page.addInitScript(()=>{window.webkit={messageHandlers:{jarvisSave:{}}}})
  return page
}

async function approve(host,name,manager,hash){
  const page=await newPage()
  await page.goto(origin+'/'+hash)
  await page.locator('#requestAccess').waitFor()
  assert.equal(await page.isVisible('#pinInput'),false)
  await page.fill('#deviceName',name)
  await page.tap('#requestAccess')
  const code=(await page.innerText('.pairCode')).replaceAll(' ','')
  assert.match(code,/^\d{8}$/)
  await host.click('#approveDevice')
  await host.fill('#approvalCode',code)
  await host.getByText('核对设备',{exact:true}).click()
  assert.equal(await host.innerText('.reviewData h3'),name)
  assert.ok((await host.innerText('.reviewData')).includes(origin))
  if(manager)await host.check('#managerGrant')
  const signed=page.waitForResponse(resp=>resp.url()===origin+'/api/me'&&resp.ok())
  await host.getByText('确认授权',{exact:true}).click()
  const session=await signed
  const {portal}=await session.json()
  assert.equal(portal.tailnet,true)
  assert.equal(portal.publicRelay,false)
  assert.equal(portal.android,manager)
  await page.locator('#remote').waitFor()
  return {page,session}
}

async function connect(page){
  await page.tap('#androidConnect')
  await page.locator('#androidControl:enabled').waitFor()
  const canvas=page.locator('#androidCanvas')
  assert.deepEqual(await canvas.evaluate(c=>[c.width,c.height,...c.getContext('2d').getImageData(1,1,1,1).data]),
    [360,640,30,80,160,255])
  assert.equal(await page.getAttribute('#androidControl','aria-pressed'),'false')
  assert.equal(await page.isDisabled('#androidKeys [data-key=home]'),true)
  return canvas
}
async function switchToMac(page){
  await page.tap('#remoteMac')
  await page.locator('#remoteMac[aria-pressed=true]').waitFor()
  await page.locator('#stream').waitFor()
  assert.equal(await page.isDisabled('#stream'),true)
  assert.equal(await page.isVisible('#androidRemote'),false)
  assert.equal(await page.locator('#androidCanvas').evaluate(c=>c.width),0)
}

try{
  for(const server of [app.local,app.remote]){
    server.listen(0,'127.0.0.1')
    await once(server,'listening')
  }
  browser=await chromium.launch({channel:'chrome',headless:true,
    args:['--disable-background-networking','--disable-component-update','--no-default-browser-check']})
  const host=await newPage(true)
  png=Buffer.from(await host.evaluate(()=>{
    const c=document.createElement('canvas')
    c.width=360;c.height=640
    const ctx=c.getContext('2d')
    ctx.fillStyle='rgb(30,80,160)';ctx.fillRect(0,0,c.width,c.height)
    return c.toDataURL().split(',')[1]
  }),'base64')
  await host.goto(adminOrigin+'/#host='+app.access.issue(true))
  await host.locator('#approveDevice').waitFor()

  const {page:guest,session}=await approve(host,'iPhone 普通设备',false,'#android')
  await guest.locator('#androidAccess').waitFor()
  assert.match(await guest.innerText('#androidAccess'),/管理设备/)
  assert.equal(await guest.isVisible('#androidConnect'),false)
  await switchToMac(guest)
  await guest.tap('#remoteAndroid')
  await guest.locator('#androidAccess').waitFor()
  assert.equal(requests.includes('/api/answer'),false,'No phone requests from the access instructions')
  // Reuse this synthetic browser's own signed session. The server, independently
  // of button visibility, must reject reads, writes and natural-language control.
  const denied=await guest.evaluate(async authorization=>{
    const results=[]
    for(const body of [{mode:'android',op:'status'},{mode:'android',op:'screen'},
      {mode:'android',op:'start'},{mode:'android',op:'tap',x:0.5,y:0.5},
      {mode:'chat',text:'让安卓手机打开米家'}]){
      const response=await fetch('/api/answer',{method:'POST',headers:{authorization,'X-Jarvis':'1',
        'Content-Type':'application/json'},body:JSON.stringify(body)})
      results.push(response.status)
    }
    return results
  },await session.request().headerValue('authorization'))
  assert.deepEqual(denied,[403,403,403,403,403])
  assert.deepEqual(actions,[]);assert.equal(frames,0)
  console.log('PASS: signed ordinary device sees access instructions, server rejects phone operations')

  const {page}=await approve(host,'iPhone 管理设备',true,'#remote')
  await page.locator('#remoteMac[aria-pressed=true]').waitFor()
  assert.equal(await page.isDisabled('#stream'),true)
  await page.tap('#remoteAndroid')
  await page.locator('#androidRemote #androidStart').waitFor()
  assert.equal(await page.isVisible('#androidWindow'),false)
  assert.equal(await page.isVisible('#stream'),false)
  await page.tap('#androidStart')
  await page.locator('#androidConnect').waitFor()
  await page.getByRole('button',{name:'米家',exact:true}).tap()
  await page.locator('#androidConnect:enabled').waitFor()
  assert.deepEqual(actions,[{op:'start'},{op:'launch',app:'mihome'}])
  assert.equal(frames,0,'App launch must not capture a frame')

  const canvas=await connect(page)
  await canvas.tap()
  assert.equal(actions.length,2,'Touch is ignored in view-only mode')
  await page.tap('#androidControl')
  await canvas.tap()
  const home=page.locator('#androidKeys [data-key=home]:enabled')
  await home.waitFor()
  const touch=actions.at(-1)
  assert.equal(touch.op,'tap')
  assert.ok(Math.abs(touch.x-0.5)<0.02&&Math.abs(touch.y-0.5)<0.02)
  await home.tap()
  await home.waitFor()
  assert.deepEqual(actions.at(-1),{op:'key',key:'home'})
  await page.tap('#androidType')
  await page.fill('#androidText','模拟商品')
  await page.tap('#androidTextForm button[type=submit]')
  await home.waitFor()
  assert.deepEqual(actions.at(-1),{op:'text',text:'模拟商品'})
  await switchToMac(page)
  const afterSwitch=frames
  // Wait longer than one view-only poll so a leaked loop fails this assertion.
  await page.waitForTimeout(2300)
  assert.equal(frames,afterSwitch)
  console.log('PASS: iPhone-sized touch client switches Mac/Android, views, taps, sends Home and Chinese text')

  // Fresh navigation must sign in with the saved key and enter Android directly.
  await page.goto('about:blank')
  await page.goto(origin+'/#android')
  await page.locator('#remoteAndroid[aria-pressed=true]').waitFor()
  await page.locator('#androidRemote #androidConnect').waitFor()
  assert.equal(frames,afterSwitch)
  await connect(page)
  const count=actions.length
  protectedPage=true
  await page.locator('#androidHome').waitFor()
  assert.equal(await page.isVisible('#androidCanvas'),false)
  assert.equal(await page.isVisible('#androidClose'),true)
  assert.equal(await page.isVisible('#androidResumeWindow'),false)
  assert.equal(await page.isVisible('#androidKeys'),false)
  assert.equal(await page.locator('#androidCanvas').evaluate(c=>c.width),0)
  assert.equal(actions.length,count)
  protectedPage=false
  await page.locator('#androidControl:enabled').waitFor()
  assert.equal(await page.getAttribute('#androidControl','aria-pressed'),'false')
  assert.equal(actions.length,count)
  protectedPage=true
  await page.locator('#androidHome').waitFor()
  await page.tap('#androidRetry')
  await page.locator('#androidHome').waitFor()
  assert.equal(actions.length,count)
  await page.tap('#androidHome')
  await page.locator('#androidControl:enabled').waitFor()
  assert.equal(await page.getAttribute('#androidControl','aria-pressed'),'false')
  assert.deepEqual(actions.slice(count),[{op:'key',key:'home'}])
  console.log('PASS: protected page clears the frame, explicit Home restores view-only without replaying taps')
  await page.tap('#androidClose')
  await page.locator('#androidConnect').waitFor()
  await switchToMac(page)
  assert.equal(requests.includes('/api/desktop'),false)
  assert.equal(app.access.tickets.size,0)
  assert.equal(app.relay.listening,false)
  await page.tap('[data-page=home]')
  const mobileRow=page.locator('#chatPresets')
  await mobileRow.waitFor()
  const rects=await mobileRow.locator('button').evaluateAll(buttons=>buttons.map(b=>{
    const {x,y,width,height}=b.getBoundingClientRect()
    return {x,y,width,height,fits:b.scrollWidth<=b.clientWidth}
  }))
  assert.equal(rects.length,3)
  assert.ok(rects.every(r=>r.fits&&r.y===rects[0].y&&r.height>=44&&r.x>=0&&r.x+r.width<=390))
  if(process.env.JARVIS_SHORTCUT_PREVIEW)await mobileRow.screenshot({path:process.env.JARVIS_SHORTCUT_PREVIEW,scale:'css'})
  await host.click('[data-page=home]')
  const beforeButtons=actions.length
  assert.deepEqual((await host.locator('#chatPresets button').allTextContents()).map(t=>t.trim()),['开单元门','检查关灯','开关屏幕'])
  await host.fill('#question','未发送的草稿')
  await host.evaluate(()=>document.querySelector('[data-shortcut=door]').click())
  assert.equal(actions.length,beforeButtons)
  await host.click('[data-shortcut=door]')
  await host.locator('#shortcutResult').getByText(/已点按亲邻.*桌面/).waitFor()
  await host.click('[data-shortcut=lights]')
  await host.locator('#shortcutResult').getByText(/米家已复查/).waitFor()
  await host.click('[data-shortcut=display]')
  await host.locator('#shortcutResult').getByText(/已熄屏/).waitFor()
  assert.equal(await host.inputValue('#question'),'未发送的草稿')
  assert.deepEqual(actions.slice(beforeButtons),[
    {op:'launch',app:'qinlin'},{key:'door'},{op:'key',key:'home'},
    {op:'launch',app:'mihome'},{key:'lights'},{key:'display'}
  ])
  console.log('PASS: three single-tap controls use fixed actions, no dialogs or draft replacement')
  await host.click('#chatSettings summary')
  await host.click('#androidOpen')
  await host.click('#androidWindow')
  await host.locator('#androidConnect:enabled').waitFor()
  assert.deepEqual(actions.at(-1),{op:'startWindow'})
  await host.click('#androidClose')
  await host.fill('#question','帮我点一份牛肉面')
  await host.click('#ask')
  await host.getByRole('button',{name:/确认安卓手机.*淘宝闪购.*牛肉面/}).waitFor()
  await host.fill('#question','帮我看看门口摄像头')
  await host.click('#ask')
  await host.getByRole('button',{name:/确认安卓手机.*米家.*门口摄像头/}).waitFor()
  assert.deepEqual(actions.at(-1),{op:'startWindow'})
  await host.fill('#question','打开小红书')
  await host.click('#ask')
  await host.getByRole('button',{name:/确认安卓手机.*小红书/}).click()
  await host.getByRole('button',{name:'查看安卓手机',exact:true}).click()
  await host.locator('#androidControl:enabled').waitFor()
  assert.deepEqual(actions.at(-1),{op:'launch',app:'xhs'})
  await host.click('#androidClose')
  console.log('PASS: running local window, protected frame auto-resume, natural task routing and one-tap view')
  assert.deepEqual(errors,[])
  console.log('PASS: signed #android re-entry and disconnect, no desktop connection or public relay')
}catch(error){
  if(errors.length)console.error(errors)
  throw error
}finally{
  await browser?.close()
  app.local.close();app.remote.close();app.close()
  await rm(state,{force:true,recursive:true})
}
