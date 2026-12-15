// Manual loopback integration test for the opt-in listener and public entry UI.
// No SSH connection or real credentials. Use only with the fixed port unused.
import {createApp,relayOrigin} from '../server/app.mjs'
import {createRequire} from 'node:module'
import {once} from 'node:events'
import {strict as assert} from 'node:assert'
import {catalog} from '../public/console.js'
import {mkdtempSync,rmSync,writeFileSync} from 'node:fs'
import {join} from 'node:path'
import {tmpdir} from 'node:os'
import {execFile} from 'node:child_process'
import {promisify} from 'node:util'
import {request} from 'node:http'

const {chromium}=createRequire(import.meta.url)(process.env.PLAYWRIGHT_MODULE||'playwright-core')
const state=mkdtempSync(join(tmpdir(),'jarvis-relay-check-'))
const adminOrigin='http://127.0.0.1:48968'
const app=createApp({relayOnly:true,adminOrigin,state,root:process.env.JARVIS_TEST_ROOT||process.cwd(),
  projects:[],makeCodex:()=>({close(){}}),desktop:{status:{available:false},close(){}}})
let browser
try{
  app.local.listen(48968,'127.0.0.1')
  await once(app.local,'listening')
  browser=await chromium.launch({channel:'chrome',headless:true})
  const host=await browser.newPage()
  host.setDefaultTimeout(7000)
  await host.addInitScript(()=>{window.webkit={messageHandlers:{jarvisSave:{}}}})
  await host.goto(adminOrigin+'/#host='+app.access.issue(true))
  host.on('dialog',d=>d.accept())
  await host.getByText('开启本机中继入口',{exact:true}).click()
  await host.getByText('关闭本机中继入口',{exact:true}).waitFor()
  assert.equal(app.relay.address().address,'127.0.0.1')
  await host.getByText('手机扫码打开',{exact:true}).click()
  await host.waitForSelector('#custom #qr')
  assert.equal(await host.getAttribute('#custom #qr','aria-label'),relayOrigin+'/jarvis/')
  assert.equal(app.access.pair??null,null)
  await host.locator('#custom #qr').screenshot({path:'build/check-relay-qr.png'})
  await host.click('#closeCustom')
  const placeholders=['empty1','empty2'].map(name=>join(state,name))
  for(const path of placeholders)writeFileSync(path,'',{mode:0o600})
  await promisify(execFile)('/bin/sh',['relay/start-tunnel.sh','--check','unit.invalid',...placeholders],{timeout:10000})
  const ctx=await browser.newContext({serviceWorkers:'block',viewport:{width:1140,height:774}})
  // All requests for the synthetic public origin go only to this fixture.
  await ctx.route('**/*',async route=>{
    const r=route.request(),url=new URL(r.url())
    if(url.origin!==relayOrigin||!url.pathname.startsWith('/jarvis/'))return route.abort()
    const headers={...r.headers(),host:url.host}
    const response=await new Promise((resolve,reject)=>{
      const req=request({host:'127.0.0.1',port:47834,method:r.method(),path:url.pathname+url.search,headers},resolve)
      req.on('error',reject);req.end(r.postDataBuffer())
    })
    const data=[]
    for await(const bytes of response)data.push(bytes)
    await route.fulfill({status:response.statusCode,headers:response.headers,body:Buffer.concat(data)})
  })
  const book=await ctx.newPage()
  book.setDefaultTimeout(8500)
  await book.goto(relayOrigin+'/jarvis/#remote')
  await book.waitForSelector('#requestAccess')
  assert.ok(await book.isHidden('#code'))
  await book.fill('#deviceName','MacBook Pro')
  await book.click('#requestAccess')
  await book.waitForSelector('.pairCode')
  const code=(await book.textContent('.pairCode')).replace(' ','')
  await host.click('#approveDevice')
  await host.fill('#approvalCode',code)
  await host.getByText('核对设备',{exact:true}).click()
  await host.check('#managerGrant')
  await host.getByText('确认授权',{exact:true}).click()
  await book.waitForSelector('#remote')
  assert.equal(app.access.state.devices[0].origin,relayOrigin)
  assert.equal(app.access.state.devices[0].manager,true)
  assert.equal(new URL(book.url()).pathname,'/jarvis/')
  await book.click('#homeNav')
  await book.waitForSelector('.siteTile')
  assert.deepEqual(await book.locator('a.siteTile').evaluateAll(links=>links.map(a=>a.href)),catalog.map(site=>site.url))
  assert.equal(await book.locator('.newSite').count(),1)
  await book.click('[data-page=settings]')
  await book.locator('#rootsPanel').waitFor()
  assert.equal(await book.isVisible('#approveDevice'),true)
  await book.reload();await book.waitForSelector('#remote')
  await book.close()
  await host.getByText('关闭本机中继入口',{exact:true}).click()
  await host.getByText('开启本机中继入口',{exact:true}).waitFor()
  assert.ok(!app.relay.listening)
  assert.ok(![...app.access.sessions.values()].some(s=>s.origin===relayOrigin))
  console.log('PASS: opt-in loopback, SSH script check-only, simulated HTTPS page, public PIN hidden, Mac approval, re-login, shutdown')
}finally{
  await browser?.close()
  app.local.close()
  app.close()
  rmSync(state,{force:true,recursive:true})
}
