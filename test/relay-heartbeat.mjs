// Offline DOM integration test. Supply PLAYWRIGHT_MODULE as in test/browser.mjs.
import assert from 'node:assert/strict'
import {createRequire} from 'node:module'
import {readFile} from 'node:fs/promises'
import {resolve} from 'node:path'

const {chromium}=createRequire(import.meta.url)(process.env.PLAYWRIGHT_MODULE||'playwright-core')
const assets=resolve(process.env.JARVIS_TEST_ROOT||'.','public')
const entry='https://relay.invalid/jarvis/'
const browser=await chromium.launch({channel:'chrome',headless:true})
try{
  const context=await browser.newContext({offline:true,serviceWorkers:'block'})
  const page=await context.newPage(),errors=[]
  page.on('pageerror',error=>errors.push(error))
  page.setDefaultTimeout(5000)
  await context.route('**/*',async route=>{
    const url=route.request().url(),path=url.slice(entry.length)||'index.html'
    if(!url.startsWith(entry))return route.abort()
    if(path==='seed')return route.fulfill({contentType:'text/html',body:'<!doctype html>'})
    if(path==='index.html'){
      const html=await readFile(resolve(assets,path),'utf8')
      return route.fulfill({contentType:'text/html',body:html.replace('<body>','<body data-entry="relay">')})
    }
    if(!/^(?:fonts\/)?[\w-]+\.(?:css|js|woff2|png|webmanifest)$/.test(path))return route.abort()
    return route.fulfill({path:resolve(assets,path)})
  })
  await page.goto(entry+'seed')
  await page.evaluate(async()=>{
    const {privateKey}=await crypto.subtle.generateKey({name:'ECDSA',namedCurve:'P-256'},false,['sign','verify'])
    await new Promise((resolve,reject)=>{
      const req=indexedDB.open('jarvis.relay.control',1)
      req.onupgradeneeded=()=>req.result.createObjectStore('keys')
      req.onerror=()=>reject(req.error)
      req.onsuccess=()=>{
        const tx=req.result.transaction('keys','readwrite')
        tx.objectStore('keys').put({id:'test',privateKey},'host')
        tx.oncomplete=()=>{req.result.close();resolve()}
        tx.onabort=()=>reject(tx.error)
      }
    })
  })
  await page.addInitScript(()=>{
    const results=[200,0,200,429,200,502,0,200]
    window.calls=[]
    window.fetch=async url=>{
      calls.push(url)
      if(url==='/jarvis/api/challenge')return Response.json({nonce:'fixture'})
      if(url==='/jarvis/api/login')return Response.json({token:'fixture'})
      if(url==='/jarvis/api/me'){
        const status=results.shift()
        if(!status)throw TypeError('simulated network failure')
        if(status!==200)return new Response('gateway',{status})
        return Response.json({id:'test',name:'Fixture',admin:false,roots:[],devices:[],projects:[],
          desktop:{available:false},portal:{version:5,publicRelay:true,relayOnly:true}})
      }
      if(url==='/jarvis/api/threads'){
        if(calls.filter(x=>x===url).length>1)throw TypeError('task refresh failed')
        return Response.json({threads:[],mode:'managed'})
      }
      throw TypeError('unavailable')
    }
  })
  const start=new Date('2026-01-01T12:00:00Z')
  await page.clock.install({time:start})
  await page.clock.pauseAt(new Date(+start+1000))
  await page.goto(entry)
  await page.locator('#home').waitFor()
  const advance=async(ms,status,count)=>{
    await page.clock.runFor(ms)
    await page.locator('.linkState',{hasText:status}).waitFor({state:'attached'})
    assert.equal(await page.locator('#offline').isVisible(),status==='已断开')
    assert.equal(await page.evaluate(()=>calls.filter(x=>x==='/jarvis/api/me').length),count)
  }
  // A failed user request must remain a draft, never be resubmitted by the heartbeat.
  await page.evaluate(()=>{
    document.querySelector('#question').value='fixture request'
    document.querySelector('#quickForm').requestSubmit()
  })
  await advance(4000,'已连接',1) // task refresh failure alone
  await advance(3000,'确认中',2)
  await advance(1500,'已连接',3)
  await advance(5500,'请求受限',4)
  await advance(2500,'请求受限',4) // no fast retry on a 429
  await advance(4500,'已连接',5)
  await advance(7000,'确认中',6)
  await advance(1500,'已断开',7)
  await advance(5500,'已连接',8)
  assert.equal(await page.locator('#relayState').textContent(),'中继已连接')
  assert.equal(await page.locator('#question').inputValue(),'fixture request')
  assert.equal(await page.evaluate(()=>calls.filter(x=>x==='/jarvis/api/answer').length),1)
  assert.deepEqual(errors,[])
  console.log('PASS: independent heartbeat, quick recheck, rate limiting, recovery and no command replay')
}finally{await browser.close()}
