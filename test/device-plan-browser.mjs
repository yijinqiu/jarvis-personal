// Native-window UI on an ephemeral loopback listener. All device access is
// stubbed, including AppleScript, DNS, desktop, home services and Android.
import assert from 'node:assert/strict'
import {once} from 'node:events'
import {mkdtemp,rm} from 'node:fs/promises'
import {request} from 'node:http'
import {createRequire} from 'node:module'
import {tmpdir} from 'node:os'
import {dirname,join} from 'node:path'
import {createApp} from '../server/app.mjs'
import {MacActions} from '../server/mac-actions.mjs'

const {chromium}=createRequire(import.meta.url)(process.env.PLAYWRIGHT_MODULE||'playwright-core')
const root=process.env.JARVIS_TEST_ROOT||dirname(import.meta.dirname)
const state=await mkdtemp(join(tmpdir(),'jarvis-device-plan-'))
const adminOrigin='http://127.0.0.1:49197'
const effects=[],errors=[]
function forbidden(){
  errors.push('Unexpected external action')
  throw Error('Unexpected external action')
}
const macActions=new MacActions({platform:'darwin',resolve:forbidden,
  async executor(file,args,options){
    assert.equal(file,'/usr/bin/osascript')
    assert.equal(options.shell,false)
    const source=args[args.indexOf('-e')+1]
    if(source.includes('set volume output volume')){
      assert.deepEqual(args.slice(-2),['35','absolute'])
      effects.push('volume:35')
    }else{
      assert.match(source,/com\.apple\.Music/)
      assert.match(source,/^pause$/m)
      effects.push('pause')
    }
    return {stdout:'ok'}
  }})
const phone={
  async status(){return {installed:true,running:true,ready:true,apps:[]}},
  async action(input,check){
    check()
    assert.equal(input.op,'key')
    assert.ok(['home','back'].includes(input.key))
    effects.push(input.key)
    return {message:input.key==='home'?'已发送安卓桌面键。':'已发送安卓返回键。'}
  },
  screen:forbidden,inspect:forbidden,interact:forbidden,shortcut:forbidden
}
const noHome={setup:()=>({configured:false,lights:[],entities:[],url:''}),query:async()=>null,confirm:forbidden}
const app=createApp({state,root,adminOrigin,macActions,phone,projects:[],relayOnly:true,
  makeCodex:()=>({close(){}}),lan:noHome,house:noHome,displayPower:{toggle:forbidden},
  desktop:{status:{available:true,enabled:true,inputEnabled:true,screen:true,input:true,displays:[]},
    disconnect(){},close(){},command:forbidden,upgrade:forbidden},
  assistant:{reply:forbidden,cancel(){},close(){}},
  speech:{available:false,recognize:forbidden,close(){}}})

let browser
try{
  app.local.listen(0,'127.0.0.1')
  await once(app.local,'listening')
  browser=await chromium.launch({channel:'chrome',headless:true,
    args:['--disable-background-networking','--disable-component-update','--no-default-browser-check']})
  const context=await browser.newContext({serviceWorkers:'block'})
  context.setDefaultTimeout(12000)
  await context.routeWebSocket('**/*',ws=>ws.close())
  await context.route('**/*',async route=>{
    const client=route.request(),url=new URL(client.url())
    if(url.origin!==adminOrigin)return route.abort()
    const response=await new Promise((resolve,reject)=>{
      const req=request({host:'127.0.0.1',port:app.local.address().port,path:url.pathname+url.search,
        method:client.method(),headers:{...client.headers(),host:url.host}},resolve)
      req.once('error',reject)
      req.end(client.postDataBuffer())
    })
    const chunks=[]
    for await(const chunk of response)chunks.push(chunk)
    if(response.statusCode>=400)errors.push([url.pathname,response.statusCode])
    await route.fulfill({status:response.statusCode,headers:response.headers,body:Buffer.concat(chunks)})
  })
  const page=await context.newPage()
  page.on('pageerror',error=>errors.push(error.message))
  await page.addInitScript(()=>{window.webkit={messageHandlers:{jarvisSave:{}}}})
  await page.goto(adminOrigin+'/#host='+app.access.issue(true))
  await page.click('#homeNav',{timeout:4000}).catch(async e=>{
    console.error(errors,(await page.locator('body').innerText()).slice(0,400))
    throw e
  })
  await page.waitForSelector('#home').catch(async e=>{
    console.error(errors, (await page.locator('body').innerText()).slice(0,400))
    throw e
  })
  assert.ok(app.access.windowDevice)
  const messages=page.locator('#quickMessages')
  const confirm=messages.getByRole('button',{name:'确认执行 2 步',exact:true}).and(page.locator(':enabled'))
  const cancel=messages.getByRole('button',{name:'取消执行',exact:true}).and(page.locator(':enabled'))
  const volume='把 Mac mini 音量调到 35%，然后让安卓手机回到桌面'
  const pause='让安卓手机返回上一级，然后让 Mac mini 暂停音乐'
  async function preview(text,labels){
    const before=effects.slice()
    await page.fill('#question',text)
    await page.click('#ask')
    await confirm.waitFor()
    await cancel.waitFor()
    const reply=await messages.locator('article.reply').last().innerText()
    for(const label of labels)assert.match(reply,label)
    assert.deepEqual(effects,before,'Rendering a plan must not operate any device')
  }
  const receipts=messages.locator('article.reply').filter({hasText:/应用状态已核对/})
  await preview(volume,[/35/,/桌面/])
  await cancel.click()
  await confirm.waitFor({state:'hidden'})
  assert.deepEqual(effects,[])
  assert.equal(await receipts.count(),0)
  await preview(volume,[/35/,/桌面/])
  await confirm.click()
  await receipts.first().waitFor()
  await messages.getByText(/已发送安卓桌面键/).first().waitFor()
  assert.match(await receipts.first().innerText(),/35/)
  assert.deepEqual(effects,['volume:35','home'])
  await confirm.waitFor({state:'hidden'})
  await preview(pause,[/返回/,/暂停/])
  await confirm.click()
  await receipts.nth(1).waitFor()
  await messages.getByText(/已发送安卓返回键/).first().waitFor()
  assert.match(await receipts.nth(1).innerText(),/暂停/)
  await confirm.waitFor({state:'hidden'})
  assert.deepEqual(effects,['volume:35','home','back','pause'])
  assert.equal(context.pages().length,1)
  assert.deepEqual(errors,[])
  console.log('PASS: native home previews and cancels without side effects, then confirms two ordered Mac/Android plans')
}finally{
  await browser?.close()
  app.local.close()
  app.close()
  await rm(state,{recursive:true,force:true})
}
