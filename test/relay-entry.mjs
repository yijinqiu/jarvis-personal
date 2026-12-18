// Manual loopback integration test for the opt-in listener and public entry UI.
// No SSH connection or real credentials. Use an ephemeral relay port so the installed host can keep running.
import {catalog} from '../public/console.js'
import {createApp,relayOrigin} from '../server/app.mjs'
import {createRequire} from 'node:module'
import {once} from 'node:events'
import {strict as assert} from 'node:assert'
import {mkdtempSync,rmSync} from 'node:fs'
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
const listen=app.relay.listen.bind(app.relay)
app.relay.listen=(port,host,cb)=>{
  assert.equal(port,47834)
  assert.equal(host,'127.0.0.1')
  return listen(0,host,cb)
}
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
  assert.equal(await host.getAttribute('#custom #qr','aria-label'),'https://relay.example.com/jarvis/')
  assert.equal(app.access.pair??null,null)
  await host.locator('#custom #qr').screenshot({path:'build/check-relay-qr.png'})
  await host.click('#closeCustom')
  // --check targets the installed host's fixed port. Exercise its four probes
  // against this test listener instead, even if a production host is online.
  await promisify(execFile)('/bin/sh',['-n','relay/start-tunnel.sh'])
  const relayHost=new URL(relayOrigin).host
  for(const [path,hostHeader,origin,expected] of [
    ['api/me',relayHost,relayOrigin,401],
    ['api/enroll',relayHost,relayOrigin,403],
    ['api/me',relayHost,'https://invalid.example',403],
    ['','invalid.example',null,403]
  ]){
    const status=await new Promise((resolve,reject)=>{
      const headers=path?{host:hostHeader,origin,'x-jarvis':'1','content-type':'application/json'}:{host:hostHeader}
      const probe=request({host:'127.0.0.1',port:app.relay.address().port,method:path?'POST':'GET',
        path:'/jarvis/'+path,headers,signal:AbortSignal.timeout(4000)},res=>{
        res.resume()
        resolve(res.statusCode)
      })
      probe.on('error',reject)
      probe.end(path?'{}':undefined)
    })
    assert.equal(status,expected)
  }
  const ctx=await browser.newContext({serviceWorkers:'block',viewport:{width:1140,height:774}})
  // All requests for the synthetic public origin go only to this fixture.
  await ctx.route('**/*',async route=>{
    const r=route.request(),url=new URL(r.url())
    if(url.origin!==relayOrigin||!url.pathname.startsWith('/jarvis/'))return route.abort()
    const headers={...r.headers(),host:url.host}
    const response=await new Promise((resolve,reject)=>{
      const req=request({host:'127.0.0.1',port:app.relay.address().port,method:r.method(),path:url.pathname+url.search,headers},resolve)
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
  assert.deepEqual(await book.locator('.siteTile').evaluateAll(links=>links.map(a=>a.href)),catalog.map(s=>s.url))
  assert.equal(await book.locator('.siteGroup:first-child .siteTile').count(),12)
  await book.click('#siteNext')
  await book.waitForFunction(()=>document.querySelector('#siteNext').disabled)
  await book.click('#sitePrev')
  await book.waitForFunction(()=>document.querySelector('#sitePrev').disabled)
  await book.click('#allSites')
  assert.deepEqual(await book.locator('#custom .feedSiteOpen').evaluateAll(links=>links.map(a=>a.href)),catalog.map(s=>s.url))
  await book.click('#closeCustom')
  assert.equal(await book.locator('.siteTile').first().getAttribute('href'),catalog[0].url)
  await book.click('[data-page=settings]')
  await book.locator('#rootsPanel').waitFor()
  assert.equal(await book.isVisible('#approveDevice'),true)
  await book.reload();await book.waitForSelector('#home')
  await book.close()
  await host.getByText('关闭本机中继入口',{exact:true}).click()
  await host.getByText('开启本机中继入口',{exact:true}).waitFor()
  assert.ok(!app.relay.listening)
  assert.ok(![...app.access.sessions.values()].some(s=>s.origin===relayOrigin))
  console.log('PASS: opt-in loopback, isolated relay probes, simulated HTTPS page, public PIN hidden, Mac approval, re-login, shutdown')
}finally{
  await browser?.close()
  app.local.close()
  app.close()
  rmSync(state,{force:true,recursive:true})
}
