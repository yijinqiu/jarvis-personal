// Optional, offline DOM integration check: PLAYWRIGHT_MODULE=… node test/push-browser.mjs
// A fresh profile and a synthetic HTTPS origin keep real credentials and push services out of the test.
import {strict as assert} from 'node:assert'
import {createECDH,createHash,randomBytes} from 'node:crypto'
import {readFile} from 'node:fs/promises'
import {createRequire} from 'node:module'
import {fileURLToPath} from 'node:url'
import {resolve} from 'node:path'

const {chromium}=createRequire(import.meta.url)(process.env.PLAYWRIGHT_MODULE||'playwright-core')
const executablePath=process.env.PLAYWRIGHT_EXECUTABLE_PATH
const assets=process.env.JARVIS_TEST_PUBLIC||fileURLToPath(new URL('../public/',import.meta.url))
const base='https://relay.example.com/jarvis/'
const key=()=>createECDH('prime256v1').generateKeys().toString('base64url')
const publicKey=key()
const subscription={endpoint:'https://web.push.apple.com/test-only',expirationTime:null,
  keys:{p256dh:key(),auth:randomBytes(16).toString('base64url')}}
const tag=createHash('sha256').update(subscription.endpoint).digest('hex')
const me={id:'test-iphone',name:'iPhone',admin:false,roots:[],devices:[],projects:[],desktop:{available:false},
  portal:{version:5,webPush:true,publicRelay:true,relayOnly:true}}

// Seed the ordinary login path before loading the application. No actual enrollment is performed.
async function pair(id){
  const {privateKey}=await crypto.subtle.generateKey({name:'ECDSA',namedCurve:'P-256'},false,['sign','verify'])
  await new Promise((resolve,reject)=>{
    const req=indexedDB.open('jarvis.relay.control',1)
    req.onupgradeneeded=()=>req.result.createObjectStore('keys')
    req.onerror=()=>reject(req.error)
    req.onsuccess=()=>{
      const tx=req.result.transaction('keys','readwrite')
      tx.objectStore('keys').put({id,privateKey},'host')
      tx.oncomplete=()=>{req.result.close();resolve()}
      tx.onabort=()=>reject(tx.error)
    }
  })
}

function mockWebPush({standalone,answer,subscription,version}){
  const data=window.pushLog={permissions:[],handshakes:0,subscribed:[],unsubscribed:0}
  Object.defineProperty(navigator,'standalone',{value:standalone})
  const media=window.matchMedia.bind(window)
  window.matchMedia=q=>q.includes('display-mode: standalone')?{matches:standalone}:media(q)
  window.Notification=class {
    static permission='default'
    static async requestPermission(){throw Error('Subscribe should request permission from the tap')}
    constructor(){throw Error('This page should never post notifications directly')}
  }
  let current=null
  window.PushManager=class {
    async getSubscription(){return current}
    async subscribe({applicationServerKey,userVisibleOnly}){
      data.permissions.push(navigator.userActivation.isActive)
      Notification.permission=answer
      if(answer==='denied')throw new DOMException('Permission denied','NotAllowedError')
      const key=btoa(String.fromCharCode(...new Uint8Array(applicationServerKey))).replaceAll('+','-').replaceAll('/','_').replace(/=+$/,'')
      data.subscribed.push({key,userVisibleOnly,permission:Notification.permission})
      return current={...subscription,options:{applicationServerKey},toJSON:()=>subscription,
        async unsubscribe(){data.unsubscribed++;current=null;return true}}
    }
  }
  const active={state:'activated',scriptURL:new URL('sw.js',location.href).href,
    postMessage(message,[port]){
      if(message.type!=='jarvis-push-version')throw Error('Unexpected service worker request')
      data.handshakes++
      port.postMessage({version})
    }}
  const registration={scope:new URL('./',location.href).href,active,pushManager:new PushManager(),async update(){return this}}
  Object.defineProperty(navigator,'serviceWorker',{value:{
    controller:active,ready:Promise.resolve(registration),async getRegistration(){return registration},
    async register(){return registration}
  }})
}

async function check({standalone=true,answer='granted',width=390,version=1,expire=false}={}){
  const context=await browser.newContext({offline:true,serviceWorkers:'block',isMobile:true,hasTouch:true,
    viewport:{width,height:844},userAgent:'Mozilla/5.0 (iPhone; CPU iPhone OS 18_0 like Mac OS X) AppleWebKit/605.1.15 Mobile/15E148 Safari/604.1'})
  const errors=[],ops=[]
  let registered=false
  await context.route('**/*',async route=>{
    const request=route.request(),url=request.url()
    try{
      assert.ok(url.startsWith(base),'Unexpected destination '+url)
      const path=url.slice(base.length).split('?')[0]||'index.html'
      if(path==='seed')return route.fulfill({contentType:'text/html',body:'<!doctype html>'})
      if(!path.startsWith('api/')){
        assert.match(path,/^(?:fonts\/)?[\w.-]+\.(?:html|css|js|woff2|png|svg|webmanifest)$/)
        if(path!=='index.html')return route.fulfill({path:resolve(assets,path)})
        const html=await readFile(resolve(assets,'index.html'),'utf8')
        return route.fulfill({contentType:'text/html',body:html.replace('<body>','<body data-entry="relay">')})
      }
      const body=request.postDataJSON()
      if(path==='api/challenge')return route.fulfill({json:{nonce:'test'}})
      if(path==='api/login')return route.fulfill({json:{token:'offline'}})
      assert.equal(request.headers().authorization,'Bearer offline')
      if(path==='api/me')return route.fulfill({json:me})
      if(path==='api/threads')return route.fulfill({json:{threads:[],mode:'managed'}})
      assert.equal(path,'api/answer')
      assert.equal(body.mode,'webPush')
      if(body.op==='status')return route.fulfill({json:{publicKey,registered,tag:registered?tag:null}})
      ops.push(body.op)
      if(body.op==='subscribe'){
        assert.deepEqual(body.subscription,subscription)
        registered=true
      }else if(body.op==='unsubscribe')registered=false
      else{
        assert.equal(body.op,'test')
        if(expire){
          registered=false
          return route.fulfill({json:{registered,sent:false}})
        }
      }
      return route.fulfill({json:{registered,sent:body.op==='test'}})
    }catch(e){errors.push(e);await route.abort()}
  })
  const page=await context.newPage()
  page.setDefaultTimeout(5000)
  page.on('pageerror',e=>errors.push(e))
  const panel=page.locator('#settingsBody #webPushPanel')
  const status=panel.getByRole('status')
  const action=name=>panel.getByRole('button',{name,exact:true})
  const log=()=>page.evaluate(()=>window.pushLog)
  async function snapshot(name){
    await page.evaluate(()=>document.fonts.ready)
    await panel.evaluate(node=>node.scrollIntoView({block:'center'}))
    const overflow=await page.locator('html,#settings,#settingsBody,#webPushPanel').evaluateAll(
      nodes=>nodes.filter(n=>n.scrollWidth>n.clientWidth+1).map(n=>n.id||n.tagName))
    assert.deepEqual(overflow,[],'Unexpected mobile overflow: '+overflow)
    await page.screenshot({path:'build/check-push-'+name+'.png'})
  }
  try{
    await page.goto(base+'seed')
    await page.evaluate(pair,me.id)
    await page.addInitScript(mockWebPush,{standalone,answer,subscription,version})
    await page.goto(base)
    await page.tap('[data-page=settings]')
    await panel.waitFor()
    if(!standalone){
      await status.filter({hasText:'添加到主屏幕'}).waitFor()
      assert.equal(await action('开启提醒').count(),0)
      await snapshot('install')
    }else if(version!==1){
      await status.filter({hasText:'还没就绪'}).waitFor()
      assert.equal(await action('开启提醒').count(),0)
      assert.ok((await log()).handshakes>0)
    }else{
      await action('开启提醒').waitFor()
      assert.deepEqual((await log()).permissions,[])
      await action('开启提醒').tap()
      if(answer==='denied'){
        await status.filter({hasText:'通知权限已关闭'}).waitFor()
        await action('重新检查').tap()
        await status.filter({hasText:'通知权限已关闭'}).waitFor()
        await snapshot('denied')
      }else{
        await action('测试提醒').waitFor()
        assert.deepEqual(ops,['subscribe'])
        assert.ok((await log()).handshakes>0)
        // Returning to settings must reuse the existing subscription without prompting again.
        await page.tap('#homeNav')
        await page.tap('[data-page=settings]')
        await status.filter({hasText:'已开启'}).waitFor()
        await snapshot('enabled')
        await action('测试提醒').tap()
        if(expire){
          await status.filter({hasText:'订阅已失效'}).waitFor()
          await action('开启提醒').waitFor()
          assert.equal(await action('测试提醒').count(),0)
        }else{
          await status.filter({hasText:'推送服务已接收'}).waitFor()
          await action('关闭提醒').tap()
          await status.filter({hasText:'已关闭本机'}).waitFor()
          await snapshot('disabled')
        }
      }
    }
    const state=await log(),ready=standalone&&version===1,success=ready&&answer==='granted'
    assert.deepEqual(state.permissions,ready?[true]:[])
    assert.deepEqual(state.subscribed,success?[{key:publicKey,userVisibleOnly:true,permission:'granted'}]:[])
    assert.equal(state.unsubscribed,success?1:0)
    assert.deepEqual(ops,success?expire?['subscribe','test']:['subscribe','test','unsubscribe']:[])
    assert.equal(registered,false)
    assert.deepEqual(errors,[])
  }catch(e){
    console.error(errors,await panel.allTextContents(),await page.locator('#toast').allTextContents())
    throw e
  }finally{await context.close()}
}

const browser=await chromium.launch({headless:true,...(executablePath?{executablePath}:{channel:'chrome'})})
try{
  await check({standalone:false})
  await check({version:0})
  await check({answer:'denied'})
  await check({expire:true})
  await check({width:320})
  console.log('Offline mobile push checks passed: installation, worker version, denial, subscribe, restore, test and unsubscribe.')
}finally{await browser.close()}
