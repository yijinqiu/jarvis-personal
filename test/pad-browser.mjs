// Optional, fully synthetic integration check. The caller explicitly runs it.
// PLAYWRIGHT_MODULE=/path/to/playwright-core node test/pad-browser.mjs
// Every browser request is intercepted and forwarded only to an ephemeral
// loopback server. Never connects to the production relay, opens another app,
// records audio, starts the native host, or reads real device configuration.
import {createApp,relayOrigin} from '../server/app.mjs'
import {MacActions} from '../server/mac-actions.mjs'
import {createRequire} from 'node:module'
import {once} from 'node:events'
import assert from 'node:assert/strict'
import {mkdtemp,mkdir,rm} from 'node:fs/promises'
import {join} from 'node:path'
import {tmpdir} from 'node:os'
import {request} from 'node:http'
import {randomUUID} from 'node:crypto'
import {Jobs} from '../server/jobs.mjs'
import {Access} from '../server/access.mjs'
import {PassThrough} from 'node:stream'
import {EventEmitter} from 'node:events'
import {realpathSync} from 'node:fs'

const {chromium}=createRequire(import.meta.url)(process.env.PLAYWRIGHT_MODULE||'playwright-core')
const root=process.env.JARVIS_TEST_ROOT||process.cwd()
const temporary=await mkdtemp(join(tmpdir(),'jarvis-pad-browser-'))
const project=join(realpathSync(temporary),'synthetic-project')
await mkdir(project)
const executed=[],pageErrors=[],unexpected=[],requests=[]
const macActions=new MacActions({platform:'darwin',
  executor:async(file,args,options)=>{
    executed.push({file,args,options})
    return {stdout:'ok'}
  },
  resolve:async()=>{throw Error('This fixture must not resolve a network hostname')}
})
const noService={setup:()=>({configured:false}),query:async()=>null,close(){}}
const desktop={status:{available:true,enabled:true,inputEnabled:true,screen:true,input:true,displays:[]},
  disconnect(){},close(){},command(){throw Error('Native desktop commands are forbidden in this fixture')},
  upgrade(){throw Error('Desktop streaming is forbidden in this fixture')}
}
const prompts=[]
const jobs=new Jobs({launch(file,args,options){
  assert.equal(file,'codex')
  assert.ok(args.includes('--ephemeral')&&args.includes(project))
  const proc=Object.assign(new EventEmitter(),{stdin:new PassThrough(),stdout:new PassThrough(),stderr:new PassThrough()})
  const emit=e=>proc.stdout.write(JSON.stringify(e)+'\n')
  const finish=()=>{proc.stdout.end();proc.emit('close',0)}
  proc.kill=()=>{finish();return true}
  proc.stdin.once('data',d=>{
    prompts.push({args,input:String(d),complete:()=>{
      emit({type:'item.completed',item:{type:'file_change',status:'completed',changes:[{}]}})
      emit({type:'item.completed',item:{type:'command_execution',exit_code:0}})
      emit({type:'item.completed',item:{type:'agent_message',phase:'final_answer',text:'模拟修复已复测通过'}})
      emit({type:'turn.completed'});finish()
    }})
    emit({type:'turn.started'})
    emit({type:'item.completed',item:{type:'command_execution',exit_code:1,aggregated_output:'NEVER_EXPOSE_RAW_OUTPUT'}})
  })
  return proc
}})
const access=new Access(join(temporary,'state'))
access.save({...access.state,roots:[project]})
const app=createApp({state:join(temporary,'state'),root,jobs,
  adminOrigin:'http://127.0.0.1:1',relayOnly:true,
  projects:[{cwd:project,name:'模拟项目'}],desktop,macActions,
  makeCodex:()=>({models:async()=>[{id:'test-model',name:'测试模型'}],requireModel:async model=>assert.equal(model,'test-model'),list:async()=>({mode:'managed',threads:[]}),statusOnly:async()=>[],close(){}}),
  assistant:{reply:async()=>{throw Error('Pad and Mac commands must not fall through to a model')},cancel(){},close(){}},
  speech:{available:false,recognize:async()=>{throw Error('Microphone use is forbidden')},close(){}},
  house:noService,lan:{...noService,setup:()=>({configured:false,lights:[]})}
})
const entry=relayOrigin+'/jarvis/'
const fixtureURL=entry+'__pad_test_fixture__'
let browser

async function routedContext(options){
  const context=await browser.newContext({...options,serviceWorkers:'block'})
  context.setDefaultTimeout(12000)
  await context.route('**/*',async route=>{
    const client=route.request(),url=new URL(client.url())
    if(url.href===fixtureURL){
      return route.fulfill({contentType:'text/html',body:'<!doctype html><title>Synthetic identity setup</title>'})
    }
    if(url.origin!==relayOrigin||!url.pathname.startsWith('/jarvis/')){
      unexpected.push(client.url())
      return route.abort('blockedbyclient')
    }
    let payload
    try{payload=client.postDataJSON()}catch{}
    requests.push({url:url.pathname,method:client.method(),mode:payload?.mode,op:payload?.op,context})
    try{
      const response=await new Promise((resolve,reject)=>{
        const local=request({host:'127.0.0.1',port:app.relay.address().port,
          method:client.method(),path:url.pathname+url.search,
          headers:{...client.headers(),host:url.host}},resolve)
        local.on('error',reject)
        local.end(client.postDataBuffer())
      })
      const chunks=[]
      for await(const chunk of response)chunks.push(chunk)
      await route.fulfill({status:response.statusCode,headers:response.headers,body:Buffer.concat(chunks)})
    }catch(error){
      if(!context.pages().length)return
      pageErrors.push('Loopback fixture: '+error.message)
      await route.abort().catch(()=>{})
    }
  })
  // These are fail-closed guards, including for an accidental future test click.
  await context.addInitScript(()=>{
    window.__padBlockedLaunches=[]
    window.open=()=>{window.__padBlockedLaunches.push('window.open');return null}
    window.WebSocket=class {constructor(){throw Error('WebSocket forbidden in pad fixture')}}
    if(navigator.mediaDevices)navigator.mediaDevices.getUserMedia=async()=>{throw Error('Microphone forbidden in pad fixture')}
    document.addEventListener('click',event=>{
      const link=event.target.closest?.('a')
      if(link&&/^(?:mihome|weixin|shortcuts):/i.test(link.getAttribute('href')||'')){
        event.preventDefault();event.stopImmediatePropagation()
        window.__padBlockedLaunches.push(link.getAttribute('href'))
      }
    },true)
  })
  return context
}

const expectedReset=new WeakSet()
async function pairedDevice({name,manager=false,viewport,userAgent,isMobile=false,hasTouch=false}){
  const context=await routedContext({viewport,userAgent,isMobile,hasTouch})
  const page=await context.newPage()
  page.on('pageerror',error=>pageErrors.push(name+': '+error.message))
  page.on('dialog',async dialog=>{
    if(dialog.message().startsWith('停止当前请求并清空对话')&&expectedReset.delete(page))return dialog.accept()
    pageErrors.push(name+': unexpected dialog '+dialog.message())
    await dialog.dismiss()
  })
  // The setup document has the same origin but no application scripts, so the
  // iPad is registered without becoming online or polling its inbox yet.
  await page.goto(fixtureURL)
  const id='fixture-'+randomUUID()
  const key=await page.evaluate(async id=>{
    const keys=await crypto.subtle.generateKey({name:'ECDSA',namedCurve:'P-256'},false,['sign','verify'])
    await new Promise((resolve,reject)=>{
      const request=indexedDB.open('jarvis.relay.control',1)
      request.onupgradeneeded=()=>request.result.createObjectStore('keys')
      request.onerror=()=>reject(request.error)
      request.onsuccess=()=>{
        const db=request.result,tx=db.transaction('keys','readwrite')
        tx.objectStore('keys').put({id,privateKey:keys.privateKey},'host')
        tx.oncomplete=()=>{db.close();resolve()}
        tx.onabort=()=>{db.close();reject(tx.error)}
      }
    })
    return crypto.subtle.exportKey('jwk',keys.publicKey)
  },id)
  app.access.save({...app.access.state,devices:[...app.access.state.devices,
    {id,name,key,origin:relayOrigin,admin:false,manager,at:Date.now()}]})
  return {context,page,id}
}

async function home(page){
  await page.click('#homeNav')
  await page.waitForSelector('#question')
}
async function options(page){
  if(!await page.isVisible('#chatTargets'))await page.click('#chatSettings > summary')
  await page.waitForSelector('#chatTargets')
}
async function target(page,name){
  await options(page)
  const choice=page.locator('#chatTargets [data-target='+name+']')
  await choice.click()
  assert.equal(await choice.getAttribute('aria-pressed'),'true')
}
async function say(page,text){
  if(await page.isVisible('#chatTargets'))await page.keyboard.press('Escape')
  await page.fill('#question',text)
  await page.click('#ask')
}
async function textAt(page,selector,pattern){
  await page.waitForFunction(({selector,source})=>{
    const nodes=document.querySelectorAll(selector)
    return nodes.length&&new RegExp(source).test(nodes[nodes.length-1].textContent)
  },{selector,source:pattern.source}).catch(async e=>{
    console.error('Expected',selector,pattern,'Rendered',(await page.locator('#quickMessages').innerText()).slice(-260),'Calls',prompts.length,pageErrors)
    throw e
  })
}
let lastSend=0
async function sendToPad(sender,receiver,text){
  await say(sender,text)
  const send=sender.locator('#quickMessages .padSend').last()
  await send.waitFor()
  assert.equal(await receiver.locator('#padAccept').isVisible(),false,'Preparing a draft must not deliver it')
  // Respect the production five-second cooldown, including on fast CI.
  if(lastSend)await new Promise(done=>setTimeout(done,Math.max(0,lastSend+5100-Date.now())))
  await send.click()
  await textAt(sender,'#quickMessages .padProgress',/等待/)
  lastSend=Date.now()
  await receiver.waitForSelector('#padInbox #padAccept')
  assert.equal(await receiver.locator('#padLaunch').isVisible(),false,'App links require recipient acceptance')
}
async function canceledInbox(page){
  await page.locator('#padAccept').waitFor({state:'hidden'})
  await page.locator('#padLaunch').waitFor({state:'hidden'})
}

try{
  app.relay.listen(0,'127.0.0.1')
  await once(app.relay,'listening')
  browser=await chromium.launch({channel:'chrome',headless:true,
    args:['--disable-background-networking','--disable-component-update','--no-default-browser-check']})
  const phone=await pairedDevice({name:'iPhone 模拟管理设备',manager:true,viewport:{width:390,height:844},
    userAgent:'Mozilla/5.0 (iPhone; CPU iPhone OS 17_0 like Mac OS X) AppleWebKit/605.1.15 Mobile/15E148',isMobile:true,hasTouch:true})
  const pad=await pairedDevice({name:'iPad 模拟普通设备',viewport:{width:820,height:1180},
    userAgent:'Mozilla/5.0 (iPad; CPU OS 17_0 like Mac OS X) AppleWebKit/605.1.15 Mobile/15E148',isMobile:true,hasTouch:true})
  const mac=await pairedDevice({name:'MacBook 模拟管理设备',manager:true,viewport:{width:1280,height:900},
    userAgent:'Mozilla/5.0 (Macintosh; Intel Mac OS X 14_0) AppleWebKit/537.36 Chrome/131.0.0.0 Safari/537.36'})
  await phone.page.goto(entry)
  await home(phone.page)
  assert.equal(await phone.page.locator('#chatTargets [data-target=auto]').getAttribute('aria-pressed'),'true')
  assert.equal(await phone.page.locator('#approveDevice').evaluate(b=>!b.hidden),true)

  // Registered is different from online. No iPad application page is open yet.
  await target(phone.page,'pad')
  await say(phone.page,'打开米家')
  await textAt(phone.page,'#quickMessages',/iPad 暂未在线/)
  assert.equal(executed.length,0)

  await target(phone.page,'mac')
  await say(phone.page,'让 iPad 打开米家')
  await textAt(phone.page,'#quickMessages .warning',/所选设备/)
  assert.equal(requests.some(x=>x.mode==='chat'||x.mode==='mac'||x.op==='send'),false)
  await say(phone.page,'暂停音乐')
  const pause=phone.page.getByRole('button',{name:'确认让 Mac 音乐暂停',exact:true})
  await pause.waitFor()
  assert.equal(executed.length,0,'Mac must wait for the sender confirmation')
  await pause.click()
  await textAt(phone.page,'#quickMessages',/应用状态已核对/)
  assert.equal(executed.length,1)
  assert.equal(executed[0].file,'/usr/bin/osascript')
  assert.match(executed[0].args[3],/\npause\n/)
  assert.equal(executed[0].options.shell,false)

  // A successful synthetic inbox poll registers this foreground iPad.
  const online=pad.page.waitForResponse(response=>{
    if(!response.ok()||new URL(response.url()).pathname!=='/jarvis/api/answer')return false
    const body=response.request().postDataJSON()
    return body?.mode==='pad'&&body.op==='poll'&&body.platform==='iPad'
  })
  await pad.page.goto(entry)
  await home(pad.page)
  await online
  assert.equal(await pad.page.locator('#approveDevice').evaluate(b=>!b.hidden),false)
  await target(phone.page,'pad')
  await sendToPad(phone.page,pad.page,'打开米家')
  await pad.page.click('#padAccept')
  await pad.page.waitForSelector('#padLaunch')
  assert.equal(await pad.page.locator('#padLaunch').getAttribute('href'),'mihome://')
  await textAt(phone.page,'#quickMessages .padProgress',/已接受/)
  // Capture the accepted state without clicking the custom-scheme launch link.
  await mkdir(join(process.cwd(),'build'),{recursive:true})
  await phone.page.screenshot({path:join(process.cwd(),'build/pad-sender.png'),fullPage:true})
  await pad.page.screenshot({path:join(process.cwd(),'build/pad-receiver.png'),fullPage:true})
  assert.equal(await pad.page.locator('#padReject').isVisible(),true,'Recipient may still cancel after accepting')
  await pad.page.click('#padReject')
  await textAt(phone.page,'#quickMessages .padProgress',/已取消|已拒绝/)
  await canceledInbox(pad.page)

  await sendToPad(phone.page,pad.page,'打开微信')
  await pad.page.click('#padReject')
  await textAt(phone.page,'#quickMessages .padProgress',/已拒绝/)
  await canceledInbox(pad.page)

  await sendToPad(phone.page,pad.page,'打开米家')
  await phone.page.locator('#quickMessages .padCancel').last().click()
  await textAt(phone.page,'#quickMessages .padProgress',/已取消/)
  await canceledInbox(pad.page)

  await mac.page.goto(entry)
  await home(mac.page)
  assert.equal(await mac.page.locator('#chatTargets [data-target=auto]').getAttribute('aria-pressed'),'true')
  await sendToPad(mac.page,pad.page,'让 iPad 打开微信')
  await pad.page.click('#padAccept')
  await pad.page.waitForSelector('#padLaunch')
  assert.equal(await pad.page.locator('#padLaunch').getAttribute('href'),'weixin://')
  await textAt(mac.page,'#quickMessages .padProgress',/已接受/)
  // Suspend the fixture, withdraw the synthetic manager grant, then resume.
  await pad.page.evaluate(()=>{
    Object.defineProperty(document,'hidden',{configurable:true,value:true})
    document.dispatchEvent(new Event('visibilitychange'))
  })
  await canceledInbox(pad.page)
  app.access.setManager(mac.id,false)
  const rechecked=pad.page.waitForResponse(r=>{
    if(new URL(r.url()).pathname!=='/jarvis/api/answer')return false
    const b=r.request().postDataJSON()
    return b?.op==='poll'&&!!b.claim
  })
  await pad.page.evaluate(()=>{
    delete document.hidden
    document.dispatchEvent(new Event('visibilitychange'))
  })
  assert.deepEqual(await (await rechecked).json(),{ready:false})
  await canceledInbox(pad.page)
  await textAt(mac.page,'#quickMessages .padProgress',/失效/)

  // Selecting this iPad does not send a remote command back to itself.
  await target(pad.page,'pad')
  const sentByPad=()=>requests.filter(item=>item.context===pad.context&&item.mode==='pad'&&['send','create'].includes(item.op)).length
  const before=sentByPad()
  await say(pad.page,'打开米家')
  await pad.page.locator('#quickMessages a[href="mihome://"]').last().waitFor()
  assert.equal(await pad.page.locator('#quickMessages .padSend').count(),0)
  assert.equal(sentByPad(),before)
  await options(pad.page)
  await pad.page.locator('#targetOptions').getByText('快捷指令',{exact:true}).click()
  await pad.page.fill('#trigger','回家')
  await pad.page.fill('#shortcutName','测试灯光')
  await pad.page.getByRole('button',{name:'添加本机快捷指令'}).click()
  await pad.page.waitForSelector('#custom .deviceLabel')
  await pad.page.keyboard.press('Escape')
  await sendToPad(phone.page,pad.page,'回家')
  await pad.page.click('#padAccept')
  await pad.page.waitForSelector('#padLaunch')
  assert.equal(await pad.page.locator('#padLaunch').getAttribute('href'),'shortcuts://run-shortcut?name='+encodeURIComponent('测试灯光'))
  await pad.page.click('#padReject')
  await canceledInbox(pad.page)
  await options(pad.page)
  const left=pad.page.waitForResponse(r=>new URL(r.url()).pathname==='/jarvis/api/answer'&&r.request().postDataJSON()?.op==='leave')
  await pad.page.click('#padReceive')
  assert.equal((await left).ok(),true)
  assert.equal(await pad.page.locator('#padReceive').getAttribute('aria-pressed'),'false')
  await say(phone.page,'打开微信')
  await textAt(phone.page,'#quickMessages .reply',/暂未在线/)
  assert.equal(executed.length,1,'iPad delivery never falls through to a Mac command')
  assert.equal(prompts.length,0)
  const windows=await pairedDevice({name:'Windows 模拟设备',viewport:{width:1280,height:900},
    userAgent:'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 Chrome/131.0.0.0 Safari/537.36'})
  await windows.page.goto(entry)
  await home(windows.page)
  await options(windows.page)
  await windows.page.selectOption('#jobScope',project)
  await windows.page.keyboard.press('Escape')
  await windows.page.selectOption('#homeModel','test-model')
  await say(windows.page,'检查模拟项目的失败测试，修好并复测')
  await textAt(windows.page,'#quickMessages .waiting',/命令未通过/)
  assert.equal(prompts.length,1)
  assert.equal(prompts[0].args[prompts[0].args.indexOf('--model')+1],'test-model')
  await windows.page.reload()
  await home(windows.page)
  await windows.page.locator('.jobStop').waitFor()
  assert.equal(await windows.page.inputValue('#jobScope'),project)
  assert.equal(await windows.page.inputValue('#homeModel'),'test-model')
  assert.equal(await windows.page.isDisabled('#ask'),true)
  assert.equal(await windows.page.getByText('NEVER_EXPOSE_RAW_OUTPUT').count(),0)
  await windows.page.locator('.jobDetails summary').click()
  await windows.page.screenshot({path:join(process.cwd(),'build/check-jobs-windows.png')})
  prompts[0].complete()
  await textAt(windows.page,'#quickMessages .reply',/模拟修复已复测通过/)
  assert.equal(prompts.length,1,'Reload must reattach, never submit again')
  await target(phone.page,'auto')
  await say(phone.page,'检查所有项目，复测失败后继续修复')
  await textAt(phone.page,'#quickMessages .waiting',/命令未通过/)
  assert.equal(prompts.length,2)
  assert.doesNotMatch(prompts[1].input,/模拟修复已复测通过/)
  prompts[1].complete()
  await textAt(phone.page,'#quickMessages .reply',/模拟修复已复测通过/)
  await phone.page.screenshot({path:join(process.cwd(),'build/check-jobs-phone.png')})
  await target(pad.page,'mac')
  await say(pad.page,'检查这个项目的报错')
  await textAt(pad.page,'#quickMessages .waiting',/命令未通过/)
  assert.equal(prompts.length,3)
  prompts[2].complete()
  await textAt(pad.page,'#quickMessages .reply',/模拟修复已复测通过/)
  await say(pad.page,'继续上一步')
  await textAt(pad.page,'#quickMessages .waiting',/命令未通过/)
  assert.match(prompts[3].input,/模拟修复已复测通过/)
  expectedReset.add(pad.page)
  await options(pad.page)
  await pad.page.click('#resetChat')
  await pad.page.waitForFunction(()=>!document.querySelector('#ask').disabled)
  assert.equal(jobs.status(pad.id).status,'missing')
  for(const {page} of [phone,pad,mac,windows])assert.deepEqual(await page.evaluate(()=>window.__padBlockedLaunches),[])
  assert.deepEqual(unexpected,[],'No request may escape the synthetic HTTPS relay')
  assert.deepEqual(pageErrors,[])
  console.log('PASS: Windows scoped repair, reload without duplicate work, iPhone global jobs, iPad Mac diagnostics, isolated histories')
  console.log('PASS: paired devices, confirmed Mac action, pad accept/reject/cancel, auto routing, bound shortcut, opt-out and revoked sender on resume')
}finally{
  // Close synthetic tabs first, including pages with unsent drafts.
  await Promise.all((browser?.contexts()||[]).map(ctx=>ctx.close().catch(()=>{})))
  await browser?.close()
  app.local.close();app.remote.close();app.close()
  await rm(temporary,{force:true,recursive:true})
}
