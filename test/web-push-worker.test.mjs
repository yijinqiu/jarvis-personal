import test from 'node:test'
import assert from 'node:assert/strict'
import {readFileSync} from 'node:fs'
import {runInNewContext} from 'node:vm'

const script=readFileSync(new URL('../public/sw.js',import.meta.url),'utf8')
const origin='https://relay.example',entry=origin+'/jarvis/'

function worker(scope=entry){
  const handlers={},events=[],windows=[]
  const self={
    location:{origin},addEventListener(type,fn){handlers[type]=fn},
    async skipWaiting(){events.push('skipWaiting')},
    registration:{scope,async showNotification(...args){events.push(structuredClone(args))}},
    clients:{
      async claim(){events.push('claim')},
      async matchAll(options){assert.equal(options.type,'window');return windows},
      async openWindow(url){events.push(['open',url])}
    }
  }
  runInNewContext(script,{self,Response,fetch:async request=>{
    events.push(['fetch',request.url])
    if(request.offline)throw Error('offline')
    return new Response('private',{status:request.status||200})
  }})
  function dispatch(type,fields={}){
    let pending
    handlers[type]({...fields,waitUntil(promise){pending=promise}})
    if(type!=='message'&&type!=='fetch')assert.ok(pending?.then,type+' must extend the event lifetime')
    return pending
  }
  return {dispatch,windows,events}
}

test('更新立即接管已打开的页面，只通过指定端口回答推送能力查询',async()=>{
  const {dispatch,events}=worker()
  await dispatch('install')
  await dispatch('activate')
  const ports=[{postMessage:value=>events.push(structuredClone(value))}]
  dispatch('message',{data:{type:'unknown'},ports})
  dispatch('message',{data:{type:'jarvis-push-version'},ports:[]})
  dispatch('message',{data:{type:'jarvis-push-version'},ports})
  assert.deepEqual(events,['skipWaiting','claim',{version:1}])
})

test('每次推送都显示固定文案，空消息和异常数据不伪报完成或泄露内容',async()=>{
  const {dispatch,events}=worker()
  const body='打开贾维斯查看任务状态。'
  for(const [status,title,text] of [
    ['test','测试提醒','这台设备可以接收贾维斯的任务提醒。'],
    ['completed','任务已完成',body],['failed','任务未完成',body]
  ]){
    await dispatch('push',{data:{json:()=>({status})}})
    assert.deepEqual(events.pop(),[title,{body:text}])
  }
  for(const raw of [null,'{','null','{"status":"private"}','{"status":["completed"]}',
    '{"status":"completed","body":"private","url":"https://other.example/"}']){
    await dispatch('push',{data:raw&&{json:()=>JSON.parse(raw)}})
    assert.deepEqual(events.pop(),['任务提醒',{body}])
  }
  assert.deepEqual(events,[])
})

test('点击通知仅聚焦完整入口或打开相同地址，忽略通知中的链接和动作',async()=>{
  const {dispatch,windows,events}=worker()
  const notification={close:()=>events.push('close'),data:{url:'https://other.example/'}}
  for(const url of [origin+'/',entry+'other',entry+'?run=private',entry+'#action','https://other.example/jarvis/'])
    windows.push({url,focus:async()=>events.push(['wrong',url])})
  await dispatch('notificationclick',{notification,action:'run'})
  const current={url:entry,focus:async()=>events.push('focus')}
  windows.push(current)
  await dispatch('notificationclick',{notification})
  current.focus=async()=>{throw Error('closed')}
  await dispatch('notificationclick',{notification})
  assert.deepEqual(events,['close',['open',entry],'close','focus','close',['open',entry]])
  const other=worker(origin+'/')
  await other.dispatch('notificationclick',{notification})
  assert.deepEqual(other.events,[])
})

test('仅接管应用入口的 GET 导航，其他页面、接口和非导航请求不重放',async()=>{
  const {dispatch,events}=worker()
  for(const fields of [{mode:'cors'},{method:'POST'},{url:origin+'/'},{url:entry+'api/answer'},
    {url:entry+'other'},{url:entry+'?action=test'},{url:'https://other.example/jarvis/'}]){
    const request={url:entry,mode:'navigate',method:'GET',...fields}
    dispatch('fetch',{request,respondWith(){assert.fail('unexpected interception')}})
  }
  assert.deepEqual(events,[])
})

test('导航断网和网关错误时返回不可缓存的重连页，恢复后立即从网络加载，保留认证与限流响应',async()=>{
  const {dispatch,events}=worker()
  function navigate(fields){
    let response
    const request={url:entry,mode:'navigate',method:'GET',...fields}
    dispatch('fetch',{request,respondWith:value=>{response=value}})
    return response
  }
  for(const fields of [{offline:true},{status:502},{status:503,url:entry+'index.html'},{status:504,url:entry+'#remote'}]){
    const page=await navigate(fields)
    assert.equal(page.headers.get('cache-control'),'no-store')
    const text=await page.text()
    assert.match(text,/正在重新连接/)
    assert.match(text,/content="6;url=\.\//)
    assert.doesNotMatch(text,/private/)
  }
  for(const status of [200,401,403,404,429]){
    const page=await navigate({status})
    assert.equal(page.status,status)
    assert.equal(await page.text(),'private')
  }
  assert.equal(events.length,9)
})
