// Isolated workbench smoke test. Only synthetic conversations and the bundled
// icon are served. No browser profile, device key, live host or Codex is used.
import assert from 'node:assert/strict'
import {once} from 'node:events'
import {mkdir,mkdtemp,readFile,realpath,rm,writeFile} from 'node:fs/promises'
import {createRequire} from 'node:module'
import {tmpdir} from 'node:os'
import {dirname,join} from 'node:path'
import {createApp} from '../server/app.mjs'
import {synthetic} from './preview-png.mjs'

const {chromium}=createRequire(import.meta.url)(process.env.PLAYWRIGHT_MODULE||'playwright-core')
const root=process.env.JARVIS_TEST_ROOT||dirname(import.meta.dirname)
const port=Number(process.env.JARVIS_TEST_PORT||48994)
assert.ok(Number.isInteger(port)&&port>=1024&&port<=65534)
const origin='http://localhost:'+port
const bytes=await readFile(join(root,'public/icon-192.png'))
const packed=process.platform==='darwin'&&root.endsWith('.app/Contents/Resources/service')
const projectSample=packed?synthetic(3840,2160):bytes
const temp=await realpath(await mkdtemp(join(tmpdir(),'jarvis-history-')))
const state=join(temp,'state'),cwd=join(temp,'project')
const threads=[
  {id:'one',cwd,title:'优化移动端阅读体验',status:'active',turnId:'turn1',canSteer:true,updatedAt:Date.now()},
  {id:'two',cwd,title:'整理配色',status:'idle',canSend:true,updatedAt:Date.now()-3000}
]
const ref='A'.repeat(43)
const items=[
  {id:'question',type:'user',text:'请检查小屏布局，给我看一下效果。',images:[{ref,alt:'参考图'}]},
  {id:'first',type:'assistant',phase:'commentary',text:'我会先检查窄屏下的图片和文字间距。'},
  {id:'cmd',type:'command',text:'private-command-output'},
  {id:'diff',type:'file',text:'private-file-diff'},
  {id:'last',type:'assistant',phase:'commentary',text:'已修正图片宽度，正在检查深色模式。'},
  {id:'result',type:'assistant',phase:'final_answer',text:'已适配手机和桌面。\n\n![效果图](./sample.png)\n![外链](https://example.invalid/remote.png)'}
]
const errors=[],reads=[],attachments=[],external=[]
const makeCodex=()=>({
  async list(){return {mode:'managed',threads}},
  async read(id,options){
    reads.push(options)
    return {thread:threads.find(t=>t.id===id),items:id==='one'?items:[{id:'second',type:'assistant',text:'配色已更新。'}]}
  },
  async readVisibleItem(id,itemId){
    assert.equal(itemId,'result')
    return {thread:threads.find(t=>t.id===id),items:items.filter(row=>row.id===itemId)}
  },
  async readImage(id,image){
    attachments.push([id,image])
    assert.equal(id,'one')
    assert.equal(image,ref)
    return {bytes}
  },
  close(){}
})
let app,browser
try{
  await mkdir(cwd)
  await mkdir(state)
  await mkdir('build',{recursive:true})
  await writeFile(join(cwd,'sample.png'),projectSample)
  await writeFile(join(state,'devices.json'),JSON.stringify({devices:[],roots:[cwd]}))
  app=createApp({root,state,origin,adminOrigin:'http://127.0.0.1:'+(port+1),
    projects:[{cwd,name:'设计工作室'}],makeCodex,serverMetrics:{snapshot:()=>null},
    assistant:{close(){},cancel(){}},speech:{available:false,close(){}},
    desktop:{status:{available:false,displays:[]},close(){},disconnect(){}}})
  app.remote.listen(port,'127.0.0.1')
  await once(app.remote,'listening')
  const code='0432'
  app.access.setPin(code)
  browser=await chromium.launch({channel:'chrome',headless:true,args:['--disable-background-networking','--disable-component-update']})
  for(const mobile of [true,false]){
    const context=await browser.newContext({
      viewport:mobile?{width:390,height:844}:{width:1280,height:860},colorScheme:mobile?'light':'dark',
      isMobile:mobile,hasTouch:mobile,serviceWorkers:'block',
      ...(mobile?{userAgent:'Mozilla/5.0 (iPhone) AppleWebKit Mobile Safari'}:{})
    })
    context.setDefaultTimeout(8000)
    await context.routeWebSocket('**/*',ws=>ws.close())
    await context.route('**/*',route=>{
      const url=new URL(route.request().url())
      if(url.origin===origin)return route.continue()
      external.push(url.href)
      return route.abort()
    })
    const page=await context.newPage(),fetches=[]
    page.on('pageerror',e=>errors.push(e.message))
    page.on('request',req=>{
      if(req.url()===origin+'/api/read'&&req.postDataJSON()?.image)fetches.push(req)
    })
    await page.addInitScript(()=>{
      const revoke=URL.revokeObjectURL.bind(URL)
      window.released=[]
      URL.revokeObjectURL=url=>{window.released.push(url);revoke(url)}
    })
    app.access.issue(false)
    await page.goto(origin)
    await page.fill('#code',code)
    await page.click('#connect')
    const read=page.waitForResponse(r=>r.url()===origin+'/api/read'&&r.ok())
    await page.click('#agentTasks .taskrow .taskname')
    const payload=await (await read).text()
    assert.doesNotMatch(payload,/private-command-output|private-file-diff|data:image|iVBORw0KGgo/)
    const history=page.locator('#history')
    await history.getByText(/已适配手机和桌面/).first().waitFor()
    await page.waitForSelector('html[data-theme='+(mobile?'light':'dark')+']')
    await page.evaluate(()=>document.fonts.ready)
    assert.match(await history.innerText(),/请检查小屏布局/)
    assert.doesNotMatch(await history.textContent(),/执行记录|修改文件|private-command-output|private-file-diff/)
    const progress=history.locator('.threadProgress')
    assert.equal(await progress.count(),1)
    assert.equal(await progress.evaluate(el=>el.open),false)
    const summary=progress.locator('summary')
    assert.doesNotMatch(await progress.innerText(),/我会先检查窄屏/)
    await summary.click()
    assert.equal(await progress.evaluate(el=>el.open),true)
    assert.match(await progress.innerText(),/我会先检查窄屏/)
    assert.match(await progress.innerText(),/已修正图片宽度/)
    await summary.click()
    const images=history.locator('.threadImage')
    assert.equal(await images.count(),2,'only the attachment and the local project image should be loadable')
    assert.equal(await history.locator('img').count(),0)
    assert.equal(fetches.length,0,'opening and reading a thread must not fetch images')
    async function fits(){
      assert.equal(await history.evaluate(h=>h.scrollWidth<=h.clientWidth+1&&
        document.documentElement.scrollWidth<=innerWidth+1),true,'thread should fit the viewport')
    }
    async function open(index){
      const before=fetches.length
      const response=page.waitForResponse(r=>r.url()===origin+'/api/read'&&r.request().postDataJSON()?.image)
      await images.nth(index).click()
      const r=await response
      assert.equal(r.status(),200)
      const reduced=packed&&index===1
      assert.equal(r.request().postDataJSON().preview,true)
      assert.equal(r.headers()['content-type'],reduced?'image/jpeg':'image/png')
      if(reduced){
        assert.equal(Number(r.headers()['x-jarvis-original-bytes']),projectSample.length)
        assert.ok(Number(r.headers()['content-length'])<projectSample.length/4)
        console.log('4K preview bytes',r.headers()['content-length'],r.headers()['server-timing'])
      }
      assert.match(r.headers()['cache-control'],/no-store/)
      assert.equal(fetches.length,before+1)
      await page.waitForFunction(w=>document.querySelector('#history img[src^="blob:"]')?.naturalWidth===w,reduced?1280:192)
      await fits()
      return history.locator('img[src^="blob:"]').getAttribute('src')
    }
    async function released(url){
      await page.waitForFunction(url=>window.released.includes(url),url)
      assert.equal(await history.locator('img[src^="blob:"]').count(),0)
    }
    await fits()
    if(mobile){
      await page.screenshot({path:'build/thread-phone.png'})
      await page.setViewportSize({width:320,height:690})
      await fits()
      const first=await open(0)
      assert.deepEqual(attachments,[['one',ref]])
      await history.locator('.imageEnlarge').click()
      const large=page.locator('dialog.threadZoom')
      await large.waitFor({state:'visible'})
      assert.equal(await large.locator('img').getAttribute('src'),first)
      await large.getByRole('button',{name:'关闭大图'}).click()
      await large.waitFor({state:'hidden'})
      const refresh=page.waitForResponse(r=>r.url()===origin+'/api/read'&&r.request().postDataJSON()?.since)
      await page.click('#refresh')
      const unchanged=await (await refresh).json()
      assert.equal(unchanged.unchanged,true)
      assert.equal(unchanged.items,undefined)
      assert.equal(fetches.length,1,'zoom and polling reuse the active preview')
      assert.equal(await history.locator('img').getAttribute('src'),first)
      await images.first().click()
      await released(first)
      let second=await open(1)
      assert.equal(attachments.length,1,'project image should come from the project file service')
      if(packed){
        await history.locator('.imageEnlarge').click()
        await large.getByRole('button',{name:/查看原图/}).waitFor()
        assert.equal(fetches.length,2)
        await large.getByRole('button',{name:/查看原图/}).click()
        await page.waitForFunction(()=>document.querySelector('dialog.threadZoom img')?.naturalWidth===3840)
        assert.equal(fetches.length,3)
        assert.equal(fetches[2].postDataJSON().preview,false)
        await page.waitForFunction(url=>window.released.includes(url),second)
        second=await history.locator('img').getAttribute('src')
        await large.getByRole('button',{name:'关闭大图'}).click()
        await large.waitFor({state:'hidden'})
      }
      await page.click('#homeNav')
      await released(second)
      await page.click('nav [data-page=settings]')
      await page.locator('#connectionTimings').filter({hasText:/上次原图/}).waitFor()
      await page.click('#homeNav')
      await page.click('#agentTasks .taskrow .taskname')
      const third=await open(0)
      await page.evaluate(()=>window.dispatchEvent(new Event('pagehide')))
      await released(third)
    }else{
      const preview=await open(1)
      await page.screenshot({path:'build/thread-dark.png'})
      await page.locator('#threads .item').filter({hasText:'整理配色'}).click()
      await history.getByText(/配色已更新/).first().waitFor()
      await released(preview)
    }
    assert.equal(context.pages().length,1)
    await context.close()
  }
  assert.ok(reads.length>0&&reads.every(options=>options?.compact===true))
  assert.deepEqual(errors,[])
  assert.deepEqual(external,[])
  console.log('PASS: compact thread, progress disclosure, authenticated on-demand attachment/project previews, no-store, collapse/navigation cleanup, narrow phone and dark desktop')
}finally{
  await browser?.close()
  app?.remote.close()
  app?.close()
  await rm(temp,{recursive:true,force:true})
}
