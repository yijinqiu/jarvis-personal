// Two synthetic HTTPS origins, both routed to ephemeral loopback ports.
// No SSH, Tailscale daemon, device state, microphone or live host is used.
import {createApp,relayOrigin} from '../server/app.mjs'
import {createRequire} from 'node:module'
import {once} from 'node:events'
import assert from 'node:assert/strict'
import {mkdtempSync,rmSync} from 'node:fs'
import {join} from 'node:path'
import {tmpdir} from 'node:os'
import {request} from 'node:http'

const {chromium}=createRequire(import.meta.url)(process.env.PLAYWRIGHT_MODULE||'playwright-core')
const state=mkdtempSync(join(tmpdir(),'jarvis-two-origins-'))
const origin='https://mac.example.ts.net:8443'
const adminOrigin='http://127.0.0.1:48972'
const app=createApp({adminOrigin,state,root:process.env.JARVIS_TEST_ROOT||process.cwd(),
  network:async enable=>{app.setOrigin(enable?origin:'');return {origin:enable?origin:''}},
  projects:[],makeCodex:()=>({close(){}}),desktop:{status:{available:false},close(){}}})
let browser
try{
  for(const server of [app.local,app.remote,app.relay]){
    server.listen(server===app.local?48972:0,'127.0.0.1')
    await once(server,'listening')
  }
  browser=await chromium.launch({channel:'chrome',headless:true})
  const context=await browser.newContext({serviceWorkers:'block'})
  context.setDefaultTimeout(8000)
  await context.route('**/*',async route=>{
    const client=route.request(),url=new URL(client.url())
    const server=url.origin===relayOrigin&&url.pathname.startsWith('/jarvis/')?app.relay:
      url.origin===origin?app.remote:url.origin===adminOrigin?app.local:null
    if(!server)return route.abort()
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
  host.on('dialog',d=>d.accept())
  await host.goto(adminOrigin+'/#host='+app.access.issue(true))
  await host.getByText('开启专网访问',{exact:true}).click()
  await host.getByText('关闭专网访问',{exact:true}).waitFor()
  assert.equal(await host.locator('#pairPanel').count(),0)
  async function approve(url,name,reviewer,manager=false){
    const page=await context.newPage()
    await page.goto(url)
    await page.waitForSelector('#requestAccess')
    assert.equal(await page.isVisible('#pinInput'),false)
    await page.fill('#deviceName',name)
    await page.click('#requestAccess')
    await page.waitForSelector('.pairCode')
    const code=(await page.textContent('.pairCode')).replaceAll(' ','')
    await reviewer.click('#approveDevice')
    await reviewer.fill('#approvalCode',code)
    await reviewer.getByText('核对设备',{exact:true}).click()
    await reviewer.waitForSelector('.reviewData h3')
    if(manager)await reviewer.check('#managerGrant')
    await reviewer.getByText('确认授权',{exact:true}).click()
    await page.waitForSelector('#remote')
    await page.reload()
    await page.waitForSelector('#remote')
    await page.click('[data-page=settings]')
    return page
  }
  const phone=await approve(relayOrigin+'/jarvis/#remote','iPhone',host,true)
  await phone.waitForSelector('#approveDevice')
  const pc=await approve(origin+'/#remote','PC',phone)
  assert.equal(await pc.isVisible('#approveDevice'),false)
  assert.deepEqual(app.access.state.devices.map(d=>d.origin),[relayOrigin,origin])
  await host.getByText('关闭专网访问',{exact:true}).click()
  await host.getByText('开启专网访问',{exact:true}).waitFor()
  assert.equal([...app.access.sessions.values()].some(s=>s.origin===origin),false)
  assert.equal([...app.access.sessions.values()].some(s=>s.origin===relayOrigin),true)
  await phone.reload()
  await phone.waitForSelector('#remote')
  console.log('PASS: separate HTTPS origins, Mac approves relay, relay manager approves private PC, PIN hidden, re-login and independent stop')
}finally{
  await browser?.close()
  app.local.close();app.remote.close();app.close()
  rmSync(state,{force:true,recursive:true})
}
