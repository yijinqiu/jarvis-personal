// Offline relay UI regression. The only device, signing key, approval and
// project are synthetic. All requests go through the in-memory HTTP handler.
import assert from 'node:assert/strict'
import {generateKeyPairSync} from 'node:crypto'
import {createRequire} from 'node:module'
import {mkdtemp,rm} from 'node:fs/promises'
import {tmpdir} from 'node:os'
import {join} from 'node:path'
import {Readable} from 'node:stream'
import {createApp,relayURL} from '../server/app.mjs'

const {chromium}=createRequire(import.meta.url)(process.env.PLAYWRIGHT_MODULE||'playwright-core')
const state=await mkdtemp(join(tmpdir(),'jarvis-relay-tour-'))
const root=process.env.JARVIS_TEST_ROOT||process.cwd()
const app=createApp({state,root,relayOnly:true,
  projects:[{name:'PRIVATE_FIXTURE_PROJECT',cwd:state}],
  makeCodex:()=>({list:async()=>({mode:'managed',threads:[]}),close(){}}),
  desktop:{status:{available:false},close(){}},phone:{},macActions:{},
  assistant:{close(){}},speech:{available:false,close(){}}
})
const calls=[],external=[],errors=[]
let browser
try{
  browser=await chromium.launch({channel:'chrome',headless:true})
  const context=await browser.newContext({offline:true,serviceWorkers:'block',reducedMotion:'reduce',
    viewport:{width:1440,height:920}})
  context.setDefaultTimeout(10000)
  await context.routeWebSocket('**/*',ws=>{external.push('socket');ws.close()})
  await context.route('**/*',async route=>{
    const client=route.request(),url=new URL(client.url())
    if(!url.href.startsWith(relayURL)){
      external.push(url.origin)
      return route.abort()
    }
    if(url.pathname.startsWith('/jarvis/api/'))calls.push(url.pathname.split('/').at(-1))
    const payload=client.postDataBuffer(),req=Readable.from(payload?[payload]:[])
    req.url=url.pathname+url.search
    req.method=client.method()
    req.headers={...client.headers(),host:url.host,'accept-encoding':'identity'}
    const headers={}
    const res={setHeader(k,v){headers[k]=v},writeHead(status,h){this.status=status;Object.assign(headers,h)},end(body){this.body=body}}
    await app.relay.listeners('request')[0](req,res)
    return route.fulfill({status:res.status,headers,body:res.body})
  })
  const page=await context.newPage()
  page.on('pageerror',error=>errors.push(error.message))
  await page.goto(relayURL)
  const tour=page.locator('#gate #publicTour'),pair=page.locator('#pair')
  const tabs=tour.getByRole('tab'),selected=tour.locator('[role=tab][aria-selected=true]')
  const name='Fixture Laptop',field=page.locator('#deviceName')
  await tour.waitFor()
  await page.locator('#requestAccess:enabled').waitFor()
  assert.ok(await pair.isVisible())
  assert.equal(await page.isVisible('#shell'),false)
  assert.equal(await page.isVisible('#pinInput'),false)
  const left=await pair.boundingBox(),right=await tour.boundingBox()
  assert.ok(left.x+left.width<=right.x+1,'Authorization should be on the left')
  const share=right.width/(right.x+right.width-left.x)
  assert.ok(share>=0.57&&share<=0.78,'Expected roughly one third authorization and two thirds tour')
  const github=page.locator('#gate a[href^="https://github.com/"]:visible').first()
  assert.match(await github.getAttribute('href'),/^https:\/\/github\.com\/[\w-]+\/[\w.-]+\/?$/)
  assert.doesNotMatch(await github.getAttribute('href'),/tyqnn9-dotcom\/jarvis_codex_connection/i)
  assert.equal(await tabs.count(),4)
  assert.match(await tour.locator('.jt-heading h2').innerText(),/贾维斯个人控制中心/)
  assert.equal(await page.getByRole('button',{name:'了解贾维斯'}).isVisible(),false)
  assert.equal(await selected.count(),1)
  await field.fill(name)
  const views=new Set(),notes=new Set()
  for(const label of ['首页','工作台','远程桌面','设备']){
    const tab=tabs.filter({hasText:label})
    await tab.click()
    await selected.filter({hasText:label}).waitFor()
    assert.equal(await selected.count(),1)
    const text=await tour.innerText()
    assert.doesNotMatch(text,/PRIVATE_FIXTURE_PROJECT|Fixture Laptop/)
    for(const pin of await tour.locator('.jt-pin').all()){
      await pin.click()
      assert.equal(await pin.getAttribute('aria-pressed'),'true')
      const note=await tour.locator('#jtInfo').innerText()
      assert.match(note,/实现路径/)
      assert.match(note,/设计思路/)
      notes.add(note)
    }
    views.add(text)
    assert.equal(await field.inputValue(),name)
    assert.equal(await page.isVisible('#shell'),false)
  }
  assert.equal(views.size,4,'Each tab must change the visible preview')
  assert.equal(notes.size,12,'Each annotation must explain a distinct feature')
  await tabs.last().focus()
  await page.keyboard.press('ArrowRight')
  assert.equal(await tabs.first().getAttribute('aria-selected'),'true')
  assert.deepEqual(calls,[],'Browsing the tour must not query any private API or submit an approval')
  console.log('PASS: desktop split, GitHub link and four static public views with no API requests')

  for(const width of [820,390,320]){
    await page.setViewportSize({width,height:844})
    await page.getByRole('button',{name:'了解贾维斯'}).click()
    assert.equal(await page.evaluate(()=>document.activeElement.matches('.jt-heading h2')),true)
    for(const tab of await tabs.all()){
      await tab.click()
      const overflow=await page.evaluate(()=>['html','#gate','#pair','#publicTour'].filter(selector=>{
        const box=document.querySelector(selector)
        return box.scrollWidth>box.clientWidth+1||box.getBoundingClientRect().right>innerWidth+1
      }))
      assert.deepEqual(overflow,[],'Horizontal overflow at '+width+'px')
    }
    await tour.getByRole('button',{name:'返回设备授权'}).click()
    assert.equal(await page.evaluate(()=>document.activeElement.matches('.word .jt-jump')),true)
    assert.equal(await field.inputValue(),name)
    assert.ok(await page.isVisible('#requestAccess'))
  }
  assert.deepEqual(calls,[])
  console.log('PASS: tablet and narrow phone previews stay within the viewport and preserve the form')

  // Complete a real challenge/approval exchange against this isolated fixture.
  await page.click('#requestAccess')
  const code=page.locator('#requestStatus .pairCode')
  await code.waitFor()
  const digits=(await code.innerText()).replace(/\s/g,'')
  assert.match(digits,/^\d{8}$/)
  await tabs.first().click()
  assert.equal((await code.innerText()).replace(/\s/g,''),digits)
  assert.equal(app.access.state.devices.length,0)
  const {publicKey}=generateKeyPairSync('ec',{namedCurve:'prime256v1'})
  const {id}=app.access.enroll({name:'Fixture Host',code:app.access.issue(true),transient:true,
    key:publicKey.export({format:'jwk'})},true)
  const host=app.access.device(id,true)
  const review=app.access.reviewApproval(digits,host)
  assert.equal(review.name,name)
  app.access.decideApproval({...review,approve:true},host)
  await page.locator('#home').waitFor()
  assert.ok(!await tour.isVisible()&&!await pair.isVisible())
  assert.equal(app.access.state.devices.length,1)

  // Catch a flash of the public view, even if it disappears by the time the
  // authorized home is ready. The browser keeps its own non-exportable key.
  await page.addInitScript(()=>{
    window.sawPublicGate=false
    new MutationObserver((_,observer)=>{
      if(document.querySelector('#home')?.getClientRects().length)observer.disconnect()
      if(['pair','publicTour'].some(id=>document.getElementById(id)?.getClientRects().length))
        window.sawPublicGate=true
    }).observe(document,{subtree:true,attributes:true,childList:true})
  })
  const before=calls.length
  await page.reload()
  await page.locator('#home').waitFor()
  assert.equal(await page.evaluate(()=>window.sawPublicGate),false)
  assert.ok(!await tour.isVisible()&&!await pair.isVisible())
  assert.deepEqual(calls.slice(before).filter(x=>['challenge','login','me'].includes(x)).slice(0,3),['challenge','login','me'])
  assert.equal(calls.filter(x=>x==='request-access').length,1)
  app.access.revoke(app.access.state.devices[0].id)
  await page.reload()
  await tour.waitFor()
  await page.locator('#requestAccess:enabled').waitFor()
  assert.ok(await pair.isVisible()&&!await page.isVisible('#shell'))
  assert.deepEqual(external,[])
  assert.deepEqual(errors,[])
  console.log('PASS: one request survives navigation, approval enters home, reload skips the tour and revocation restores it')
}finally{
  await browser?.close()
  app.close()
  await rm(state,{recursive:true,force:true})
}
