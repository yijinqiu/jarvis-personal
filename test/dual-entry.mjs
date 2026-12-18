// Two synthetic HTTPS origins, both routed to ephemeral loopback ports.
// No SSH, Tailscale daemon, device state, microphone or live host is used.
import {createApp,relayOrigin} from '../server/app.mjs'
import {createRequire} from 'node:module'
import {once} from 'node:events'
import assert from 'node:assert/strict'
import {mkdtempSync,rmSync} from 'node:fs'
import {dirname,join} from 'node:path'
import {tmpdir} from 'node:os'
import {request} from 'node:http'

const {chromium}=createRequire(import.meta.url)(process.env.PLAYWRIGHT_MODULE||'playwright-core')
const state=mkdtempSync(join(tmpdir(),'jarvis-two-origins-'))
const origin='https://mac.example.ts.net:8443'
const adminOrigin='http://127.0.0.1:48972'
const root=process.env.JARVIS_TEST_ROOT||dirname(import.meta.dirname)
const blocked=()=>{throw Error('Unexpected device operation in pairing fixture')}
let phoneReady=false,frame
const phoneActions=[],shortcuts=[]
const catalog=[]
const printing={name:'硬件产品设计及3d打印实现',cwd:mkdtempSync(join(state,'print-'))}
const printThread={id:'print-one',cwd:printing.cwd,title:'检查打印模型尺寸',status:'active',updatedAt:Date.now()}
const app=createApp({adminOrigin,state,root,
  network:async enable=>{app.setOrigin(enable?origin:'');return {origin:enable?origin:''}},
  projects:[],discover:()=>({projects:catalog.slice(),warnings:[]}),
  makeCodex:roots=>({
    list:async()=>({mode:'managed',threads:roots.includes(printing.cwd)?[printThread]:[]}),
    async read(id){
      assert.ok(roots.includes(printing.cwd))
      assert.equal(id,printThread.id)
      return {thread:printThread,items:[{type:'assistant',text:'模型尺寸已核对。'}]}
    },
    close(){}
  }),
  desktop:{status:{available:false},disconnect(){},close(){}},
  assistant:{reply:blocked,cancel(){},close(){}},speech:{available:false,recognize:blocked,close(){}},
  phone:{
    status:async()=>({installed:true,running:phoneReady,ready:phoneReady,apps:[]}),
    screen:async()=>frame,inspect:blocked,
    shortcut:async key=>{shortcuts.push(key);return 'doorTapped'},
    action:async input=>{phoneActions.push(input);return {message:'已打开米家'}},
    interact:async({op,app,text,desired})=>{phoneActions.push({op,app,text,desired});return 'ok'}
  },macActions:{propose:blocked,execute:blocked}})
let browser
try{
  for(const server of [app.local,app.remote,app.relay]){
    server.listen(0,'127.0.0.1')
    await once(server,'listening')
  }
  browser=await chromium.launch({channel:'chrome',headless:true,
    args:['--disable-background-networking','--disable-component-update','--no-default-browser-check']})
  const context=await browser.newContext({serviceWorkers:'block'})
  context.setDefaultTimeout(12000)
  const applications=[],errors=[],phoneCalls=[],relayCommands=[],doorCalls=[]
  const workspaceCalls=[],dictations=[]
  context.on('page',page=>page.on('pageerror',error=>errors.push(error.message)))
  await context.routeWebSocket('**/*',ws=>ws.close())
  await context.route('**/*',async route=>{
    const client=route.request(),url=new URL(client.url())
    const server=url.origin===relayOrigin&&url.pathname.startsWith('/jarvis/')?app.relay:
      url.origin===origin?app.remote:url.origin===adminOrigin?app.local:null
    if(!server)return route.abort()
    if(url.pathname.endsWith('/api/request-access'))applications.push(url.origin)
    if(url.pathname.endsWith('/api/answer')){
      const body=client.postDataJSON()
      if(body.mode==='android')phoneCalls.push([url.origin,body.op])
      if(server===app.relay&&body.mode==='homeShortcut')doorCalls.push(body)
      if(server===app.relay&&body.mode==='workspace')workspaceCalls.push(body)
      if(server===app.relay&&body.mode==='speechDraft')dictations.push(body.text)
      if(server===app.relay&&['chat','miLight'].includes(body.mode))relayCommands.push(body)
    }
    const result=await new Promise((resolve,reject)=>{
      const r=request({host:'127.0.0.1',port:server.address().port,method:client.method(),
        path:url.pathname+url.search,headers:{...client.headers(),host:url.host}},resolve)
      r.on('error',reject);r.end(client.postDataBuffer())
    })
    const parts=[]
    for await(const part of result)parts.push(part)
    await route.fulfill({status:result.statusCode,headers:result.headers,body:Buffer.concat(parts)})
  })
  const host=await context.newPage()
  await host.addInitScript(()=>{window.webkit={messageHandlers:{jarvisSave:{}}}})
  const hostDialogs=[]
  host.on('dialog',d=>{hostDialogs.push(d.type());return d.accept()})
  await host.goto(adminOrigin+'/#host='+app.access.issue(true))
  await host.getByText('开启专网访问',{exact:true}).click()
  await host.getByText('关闭专网访问',{exact:true}).waitFor()
  assert.equal(await host.locator('#pairPanel').count(),0)
  const registered=()=>app.access.state.devices.map(({id,origin,relayAndroid})=>({id,origin,relayAndroid:relayAndroid===true}))
  async function reloadSigned(page,id){
    const before=registered()
    const [,me]=await Promise.all([
      page.waitForResponse(r=>r.url().endsWith('/api/login')&&r.ok()),
      page.waitForResponse(r=>r.url().endsWith('/api/me')&&r.ok()),
      page.reload()
    ])
    const profile=await me.json()
    assert.equal(profile.id,id)
    // The initial fragment is consumed via history.replaceState before reload.
    await page.waitForSelector('#home')
    assert.equal(await page.isVisible('#pair'),false)
    assert.deepEqual(registered(),before)
    return profile
  }
  async function approve(url,name,reviewer,manager=false){
    const before=registered(),entry=new URL(url).origin
    // This tab reached the same origin before any key had been registered.
    const stale=await context.newPage()
    await stale.goto(url.split('#')[0])
    await stale.waitForSelector('#requestAccess')
    const page=await context.newPage()
    if(name==='iPhone')await page.addInitScript(()=>{
      Object.defineProperty(navigator,'userAgent',{value:'Mozilla/5.0 (iPhone; CPU iPhone OS 17_6 like Mac OS X) AppleWebKit/605.1.15 Mobile/15E148'})
      Object.defineProperty(navigator,'standalone',{value:true})
    })
    await page.goto(url)
    await page.waitForSelector('#requestAccess')
    assert.equal(await page.isVisible('#pinInput'),false)
    await page.fill('#deviceName',name)
    await page.click('#requestAccess')
    await page.waitForSelector('.pairCode')
    const code=(await page.textContent('.pairCode')).replaceAll(' ','')
    assert.match(code,/^\d{8}$/)
    await page.reload()
    await page.waitForSelector('.pairCode')
    assert.equal((await page.textContent('.pairCode')).replaceAll(' ',''),code)
    assert.deepEqual(registered(),before,'Pending requests must not authorize devices')
    assert.deepEqual(applications,[...before.map(d=>d.origin),entry])
    await reviewer.click('#approveDevice')
    await reviewer.fill('#approvalCode',code)
    await reviewer.getByText('核对设备',{exact:true}).click()
    assert.equal(await reviewer.innerText('.reviewData h3'),name)
    assert.ok((await reviewer.innerText('.reviewData')).includes(entry))
    if(manager)await reviewer.check('#managerGrant')
    await reviewer.getByText('确认授权',{exact:true}).click()
    await page.waitForSelector('#home')
    const {id}=app.access.state.devices.at(-1)
    assert.deepEqual(registered(),[...before,{id,origin:entry,relayAndroid:false}])
    await stale.bringToFront()
    if(manager)await stale.evaluate(()=>window.dispatchEvent(new PageTransitionEvent('pageshow',{persisted:true})))
    else await stale.evaluate(()=>document.dispatchEvent(new Event('visibilitychange')))
    await stale.waitForSelector('#home')
    assert.equal(await stale.isVisible('#pair'),false)
    await stale.close()
    await reloadSigned(page,id)
    assert.deepEqual(applications,[...before.map(d=>d.origin),entry],'No second approval request')
    await page.click('[data-page=settings]')
    return page
  }
  const phone=await approve(relayOrigin+'/jarvis/#remote','iPhone',host,true)
  await phone.waitForSelector('#approveDevice')
  const [relayDevice]=registered()
  const pc=await approve(origin+'/#remote','PC',phone)
  assert.equal(await pc.isVisible('#approveDevice'),false)
  assert.deepEqual(app.access.state.devices.map(d=>d.origin),[relayOrigin,origin])
  assert.deepEqual(registered()[0],relayDevice)
  console.log('PASS: pending approvals survive reload on each origin, old tabs resume and sign in without duplicate requests')
  // A separately paired private manager still has private Android access.
  const privateId=registered()[1].id
  app.access.setManager(privateId,true)
  assert.equal((await reloadSigned(pc,privateId)).portal.android,true)
  await pc.goto(origin+'/#android')
  await pc.waitForSelector('#androidRemote #androidStart')
  await pc.click('[data-page=home]')
  assert.deepEqual(phoneCalls,[[origin,'status']])

  // Merely being a relay manager does not share the entire phone. Do not
  // navigate to a private browser or offer any cross-origin alternative.
  const extraPages=[]
  context.on('page',page=>extraPages.push(page))
  await phone.setViewportSize({width:390,height:844})
  await phone.goto(relayOrigin+'/jarvis/#android')
  await phone.waitForSelector('#androidAccess')
  assert.match(await phone.innerText('#androidAccess'),/管理设备/)
  assert.match(await phone.innerText('#androidAccess'),/允许中继安卓/)
  assert.equal(await phone.locator('#androidAccess a,#privateForm').count(),0)
  assert.equal(await phone.isVisible('#androidConnect'),false)
  assert.equal(await phone.evaluate(()=>document.documentElement.scrollWidth<=innerWidth),true)
  await phone.click('[data-page=home]')
  const door=phone.locator('[data-shortcut=door]')
  await door.click()
  assert.match(await phone.innerText('#shortcutResult'),/允许中继安卓/)
  assert.deepEqual(doorCalls,[])
  await phone.fill('#question','让安卓手机打开米家')
  await phone.click('#ask')
  await phone.locator('#quickMessages').getByText(/允许中继安卓|管理设备/).waitFor()
  assert.equal(await phone.locator('#quickMessages a,#shortcutResult a').count(),0)
  assert.deepEqual(phoneCalls,[[origin,'status']])
  assert.deepEqual(phoneActions,[])
  assert.equal(extraPages.length,0)
  console.log('PASS: private access works independently and relay managers need a separate Android grant')
  await host.getByText('关闭专网访问',{exact:true}).click()
  await host.getByText('开启专网访问',{exact:true}).waitFor()
  assert.equal([...app.access.sessions.values()].some(s=>s.origin===origin),false)
  assert.equal([...app.access.sessions.values()].some(s=>s.origin===relayOrigin),true)
  assert.equal((await reloadSigned(phone,relayDevice.id)).portal.android,false)
  // With private access off, an authorized manager can still request one
  // named light. Previewing the route and requesting confirmation do no work.
  phoneReady=true
  await phone.fill('#question','暂停音乐')
  assert.match(await phone.textContent('#quickStatus'),/Mac mini/)
  await phone.fill('#question','关闭主卧床头灯')
  assert.match(await phone.textContent('#quickStatus'),/安卓.*米家/)
  assert.deepEqual(relayCommands,[])
  await phone.click('#ask')
  const confirmLight=phone.getByRole('button',{name:/确认.*米家.*主卧床头灯/})
  await confirmLight.waitFor()
  assert.deepEqual(relayCommands.map(b=>[b.mode,b.text]),[['chat','关闭主卧床头灯']])
  assert.deepEqual(phoneActions,[])
  await confirmLight.click()
  await phone.getByText('米家页面显示主卧床头灯已关闭。',{exact:true}).waitFor()
  assert.deepEqual(relayCommands.map(b=>b.mode),['chat','miLight'])
  assert.deepEqual(phoneActions,[
    {op:'launch',app:'mihome'},
    {op:'lamp',app:'mihome',text:'主卧床头灯',desired:'off'}
  ])
  assert.deepEqual(phoneCalls,[[origin,'status']],'No general Android control before the separate grant')
  console.log('PASS: iPhone previews Mac or Android and confirms one named light over the relay without private access')

  // Only the native host can grant relay controls to this paired iPhone.
  // Leave private access disabled throughout the relay tests.
  const permission='允许中继安卓'
  assert.equal(await phone.getByRole('button',{name:permission,exact:true}).count(),0)
  const beforeGrant=hostDialogs.length
  const [updated]=await Promise.all([
    host.waitForResponse(async response=>response.url().endsWith('/api/me')&&response.ok()&&
      (await response.json()).devices.some(d=>d.id===relayDevice.id&&d.relayAndroid===true)),
    host.getByRole('button',{name:permission,exact:true}).click()
  ])
  assert.deepEqual(hostDialogs.slice(beforeGrant),['confirm'])
  assert.equal((await updated.json()).devices.filter(d=>d.relayAndroid).length,1)
  const grantedDevice={...relayDevice,relayAndroid:true}
  assert.deepEqual(registered(),[grantedDevice,{id:privateId,origin,relayAndroid:false}])
  assert.equal((await reloadSigned(phone,relayDevice.id)).portal.android,true)
  const appURL=phone.url()
  const decisions=[],dismiss=d=>{decisions.push(d.type());return d.dismiss()}
  phone.on('dialog',dismiss)
  // Switching away while waiting for a ticket must cancel the tap, even if
  // the page is visible again by the time the reply arrives.
  await phone.evaluate(()=>{
    const original=window.fetch
    window.fetch=async (url,options)=>{
      const response=await original(url,options)
      if(url.endsWith('/api/answer')&&JSON.parse(options.body).mode==='homeShortcut'){
        window.fetch=original
        document.dispatchEvent(new Event('visibilitychange'))
      }
      return response
    }
  })
  await door.click()
  await phone.locator('#shortcutResult').getByText(/未发送开门指令/).waitFor()
  assert.equal(doorCalls.length,1)
  assert.deepEqual(shortcuts,[])
  assert.equal(phoneActions.length,2,'An interrupted ticket request must not launch the door app')
  await reloadSigned(phone,relayDevice.id)
  await phone.fill('#question','保留我的草稿')
  await door.evaluate(button=>button.click())
  assert.equal(doorCalls.length,1,'A scripted click must not start a door action')
  const [response]=await Promise.all([
    phone.waitForResponse(r=>r.url().endsWith('/api/answer')&&r.request().postDataJSON().mode==='homeShortcut'),
    door.dblclick()
  ])
  const challenge=await response.json()
  assert.equal(challenge.confirmDoor,true)
  assert.ok(challenge.ticket)
  await phone.waitForSelector('[data-shortcut=door]:enabled')
  phone.off('dialog',dismiss)
  assert.deepEqual(decisions,[])
  assert.equal(doorCalls.length,3)
  for(const body of doorCalls.slice(0,2)){
    assert.deepEqual(body,{mode:'homeShortcut',key:'door',requestId:body.requestId})
    assert.ok(body.requestId)
  }
  assert.notEqual(doorCalls[0].requestId,doorCalls[1].requestId)
  assert.deepEqual(doorCalls[2],{...doorCalls[1],ticket:challenge.ticket})
  assert.deepEqual(phoneActions.slice(2),[{op:'launch',app:'qinlin'},{op:'key',key:'home'}])
  assert.deepEqual(shortcuts,['door'])
  assert.match(await phone.textContent('#shortcutResult'),/已点按.*桌面/)
  assert.equal(await phone.inputValue('#question'),'保留我的草稿')
  assert.equal(await phone.locator('#quickMessages article,#shortcutResult a').count(),0)
  assert.equal(phone.url(),appURL)
  console.log('PASS: interrupted ticket does nothing, a double tap opens once without a prompt and returns Android home')
  const afterDoor=phoneActions.length

  // Generate a synthetic PNG in the test page, without any device capture.
  frame=Buffer.from(await phone.evaluate(()=>{
    const canvas=document.createElement('canvas')
    canvas.width=120;canvas.height=240
    return canvas.toDataURL('image/png').split(',')[1]
  }),'base64')
  await phone.click('[data-page=remote]')
  await phone.click('#remoteAndroid')
  await phone.waitForSelector('#androidRemote #androidConnect')
  assert.equal(await phone.isVisible('#androidAccess'),false)
  assert.deepEqual(phoneCalls.slice(1),[[relayOrigin,'status']],'Opening the phone must not grab its screen')
  await phone.click('#androidConnect')
  await phone.waitForSelector('#androidRemote #androidControl:enabled')
  await phone.click('#androidCanvas')
  assert.equal(phoneActions.length,afterDoor,'Preview is read-only')
  await phone.click('#androidControl')
  await Promise.all([
    phone.waitForResponse(r=>r.url().endsWith('/api/answer')&&r.request().postDataJSON().op==='tap'&&r.ok()),
    phone.click('#androidCanvas')
  ])
  assert.deepEqual(phoneActions.slice(afterDoor).map(a=>a.op),['tap'])
  assert.ok(phoneCalls.slice(1).every(([entry])=>entry===relayOrigin))
  assert.ok(phoneCalls.some(([entry,op])=>entry===relayOrigin&&op==='screen'))
  await phone.click('[data-page=home]')
  await phone.fill('#question','让安卓手机打开米家')
  await phone.click('#ask')
  await phone.getByRole('button',{name:/确认.*安卓手机.*米家/}).click()
  await phone.locator('#quickMessages').getByText('已打开米家',{exact:true}).waitFor()
  assert.deepEqual(phoneActions.slice(afterDoor+1),[{op:'launch',app:'mihome'}])
  assert.deepEqual(shortcuts,['door'])
  assert.equal(phone.url(),appURL)
  assert.equal(extraPages.length,0)
  assert.deepEqual(applications,[relayOrigin,origin])
  console.log('PASS: granted iPhone streams, enables touch and confirms an Android app launch over the relay in place')
  // Turning off private access clears only its sessions. Revocation also
  // invalidates the saved private key on the next challenge.
  await host.getByText('开启专网访问',{exact:true}).click()
  await host.getByText('关闭专网访问',{exact:true}).waitFor()
  await reloadSigned(pc,privateId)
  app.access.revoke(privateId)
  await pc.reload()
  await pc.waitForSelector('#requestAccess')
  assert.equal(await pc.isVisible('#shell'),false)
  await reloadSigned(phone,relayDevice.id)
  assert.deepEqual(registered(),[grantedDevice])
  assert.deepEqual(applications,[relayOrigin,origin])
  assert.deepEqual(errors,[])
  console.log('PASS: separate HTTPS origins, Mac approves relay, relay manager approves private PC, PIN hidden, independent stop and revocation')

  // Browser speech mock, with no microphone permission or external service.
  // Releasing the button should only correct the draft, never send a task.
  await phone.evaluate(()=>{
    window.SpeechRecognition=class {
      start(){this.onstart();this.onresult({results:[[{transcript:'三滴打应'}]]})}
      stop(){this.onend()}
      abort(){}
    }
  })
  await phone.locator('#speak').press('Space')
  await phone.waitForSelector('#quickVoice[data-voice-state=review]')
  assert.deepEqual(dictations,['三滴打应'])
  assert.match(await phone.inputValue('#question'),/^3D打印$/i)
  assert.equal(await phone.locator('#quickMessages .mine').count(),0)
  await phone.locator('#quickVoice').getByText('使用原文',{exact:true}).click()
  assert.equal(await phone.inputValue('#question'),'三滴打应')
  await phone.locator('#quickVoice').getByText('收起',{exact:true}).click()
  console.log('PASS: simulated dictation repairs a short project term, preserves the original and never sends it')

  // New desktop projects appear after login. Only the requested project
  // should be proposed. Refusing the first confirmation must change nothing.
  catalog.push({name:'其他项目',cwd:mkdtempSync(join(state,'other-'))},printing)
  const question='工作区没有及时更新所有项目 我的3d打印项目就看不到'
  await phone.fill('#question',question)
  assert.match(await phone.textContent('#quickStatus'),/工作台/)
  assert.deepEqual(workspaceCalls,[])
  await phone.click('#ask')
  const row=phone.locator('#quickMessages .workspaceItem')
  const connect=row.getByRole('button',{name:'接入项目',exact:true})
  await connect.waitFor()
  assert.equal(await row.count(),1)
  assert.equal(await row.locator('b').textContent(),printing.name)
  assert.match(await row.innerText(),/待接入/)
  assert.equal(workspaceCalls[0].text,question)
  const prompts=[]
  phone.once('dialog',d=>{prompts.push(d.message());return d.dismiss()})
  await connect.click()
  assert.ok(prompts[0]?.includes(printing.cwd))
  assert.deepEqual(workspaceCalls.map(b=>b.op),['scan'])
  assert.deepEqual(app.access.state.roots,[])
  phone.once('dialog',d=>d.accept())
  await connect.click()
  await phone.locator('#work #history').getByText('模型尺寸已核对。').waitFor()
  assert.deepEqual(workspaceCalls.map(b=>b.op),['scan','connect'])
  assert.deepEqual(Object.keys(workspaceCalls[1]).sort(),['mode','op','ticket'])
  assert.deepEqual(app.access.state.roots,[printing.cwd])
  assert.equal(await phone.inputValue('#project'),printing.cwd)
  assert.equal(await phone.textContent('#threadName'),printThread.title)
  assert.deepEqual(registered(),[grantedDevice])
  assert.deepEqual(errors,[])
  console.log('PASS: relay iPhone diagnoses a missing project, confirms its directory and opens its existing Codex thread')
}finally{
  await browser?.close()
  app.local.close();app.remote.close();app.close()
  rmSync(state,{force:true,recursive:true})
}
