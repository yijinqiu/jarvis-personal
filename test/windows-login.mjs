// Offline regression for the Edge --app entry. Use a real ephemeral key, the
// actual HTTP handlers and CSP. No request leaves the intercepted context.
import assert from 'node:assert/strict'
import {createRequire} from 'node:module'
import {mkdtemp,rm} from 'node:fs/promises'
import {join} from 'node:path'
import {tmpdir} from 'node:os'
import {Readable} from 'node:stream'
import {createApp,relayOrigin,relayURL} from '../server/app.mjs'

const {chromium}=createRequire(import.meta.url)(process.env.PLAYWRIGHT_MODULE||'playwright-core')
const root=process.env.JARVIS_TEST_ROOT||process.cwd()
const state=await mkdtemp(join(tmpdir(),'jarvis-windows-login-'))
const app=createApp({state,root,relayOnly:true,
  makeCodex:()=>({list:async()=>[],close(){}}),
  desktop:{status:{available:false},close(){}},phone:{},macActions:{},
  assistant:{close(){}},speech:{available:false,close(){}}
})
let browser
try{
  browser=await chromium.launch({channel:'chrome',headless:true})
  const context=await browser.newContext({serviceWorkers:'block',offline:true,
    userAgent:'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/140.0.0.0 Safari/537.36 Edg/140.0.0.0'})
  context.setDefaultTimeout(9000)
  let failures=1
  const scripts=[],calls=[],errors=[]
  context.on('page',page=>page.on('pageerror',e=>errors.push(e.message)))
  await context.route('**/*',async route=>{
    const client=route.request(),url=new URL(client.url())
    if(!url.href.startsWith(relayURL))return route.abort()
    if(url.href===relayURL+'seed')return route.fulfill({contentType:'text/html',body:'<!doctype html>'})
    if(url.pathname==='/jarvis/app.js'){
      scripts.push(url.search)
      if(failures>0){
        failures--
        return route.fulfill({status:502,contentType:'text/plain',body:'gateway'})
      }
    }
    if(client.method()==='POST')calls.push(url.pathname.split('/').at(-1))
    const req=Readable.from(client.postDataBuffer()?[client.postDataBuffer()]:[])
    req.url=url.pathname+url.search
    req.method=client.method()
    req.headers={...client.headers(),host:url.host,'accept-encoding':'identity'}
    const headers={}
    const res={setHeader(k,v){headers[k]=v},writeHead(status,h){this.status=status;Object.assign(headers,h)},end(body){this.body=body}}
    await app.relay.listeners('request')[0](req,res)
    await route.fulfill({status:res.status,headers,body:res.body})
  })

  const old=await context.newPage()
  await old.goto(relayURL+'seed')
  const key=await old.evaluate(async()=>{
    const pair=await crypto.subtle.generateKey({name:'ECDSA',namedCurve:'P-256'},false,['sign','verify'])
    await new Promise((resolve,reject)=>{
      const req=indexedDB.open('jarvis.relay.control',1)
      req.onupgradeneeded=()=>req.result.createObjectStore('keys')
      req.onerror=()=>reject(req.error)
      req.onsuccess=()=>{
        const tx=req.result.transaction('keys','readwrite')
        tx.objectStore('keys').put({id:'fixture',privateKey:pair.privateKey},'host')
        tx.oncomplete=()=>{req.result.close();resolve()}
        tx.onabort=()=>reject(tx.error)
      }
    })
    await new Promise(resolve=>navigator.locks.request('jarvis-login',()=>{
      resolve()
      return new Promise(()=>{})
    }))
    return crypto.subtle.exportKey('jwk',pair.publicKey)
  })
  app.access.state.devices.push({id:'fixture',admin:false,origin:relayOrigin,key,name:'Windows PC'})
  const open=async page=>{
    await page.goto(relayURL,{waitUntil:'domcontentloaded'})
    await page.locator('#home').waitFor()
    assert.equal(page.url(),relayURL)
    assert.equal(await page.locator('#pair').isVisible(),false)
    assert.equal(await page.locator('#deviceName').inputValue(),'Windows PC')
  }
  const page=await context.newPage()
  await open(page)
  assert.deepEqual(scripts,['','?retry=1'])
  assert.deepEqual(calls.slice(0,3),['challenge','login','me'])
  console.log('PASS: one failed module fetch recovers under production CSP with the old login lock still held')

  const stuck=await context.newPage()
  await stuck.addInitScript(()=>{
    const original=indexedDB.open.bind(indexedDB)
    indexedDB.open=(...args)=>{
      indexedDB.open=original
      return {} // Simulate a storage request that never resolves.
    }
  })
  await stuck.goto(relayURL)
  await stuck.locator('#retryLogin').waitFor()
  assert.match(await stuck.textContent('#bootStatus'),/设备密钥/)
  assert.equal(await stuck.locator('#pair').isVisible(),false)
  await stuck.click('#retryLogin')
  await stuck.locator('#home').waitFor()
  console.log('PASS: stalled key read is bounded and retries without clearing or replacing the stored key')

  const other=await context.newPage()
  await Promise.all([open(other),open(page)])
  assert.equal(calls.filter(x=>x==='login').length,4)
  assert.equal(app.access.sessions.size,4)
  assert.equal(app.access.state.devices.length,1)
  assert.ok(!calls.some(x=>['request-access','enroll','wait-access'].includes(x)))
  assert.deepEqual(errors,[])
  console.log('PASS: two concurrent windows signed in with independent challenges and zero new pairings')

  failures=2
  const blocked=await context.newPage()
  await blocked.goto(relayURL)
  await blocked.locator('#bootStatus',{hasText:'程序未能启动'}).waitFor()
  assert.equal(await blocked.isVisible('#reloadApp'),true)
  assert.deepEqual(scripts.slice(-2),['','?retry=1'])
  await blocked.click('#reloadApp')
  await blocked.locator('#home').waitFor()
  console.log('PASS: persistent failure offers a working manual reload instead of an endless refresh loop')
}finally{
  await browser?.close()
  app.close()
  await rm(state,{recursive:true,force:true})
}
