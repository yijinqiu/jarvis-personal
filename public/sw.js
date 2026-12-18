// Keep every private response network-only. Never serve an old authenticated view.
self.addEventListener('install',e=>e.waitUntil(self.skipWaiting()))
self.addEventListener('activate',e=>e.waitUntil(self.clients.claim()))
self.addEventListener('message',e=>{
  if(e.data?.type==='jarvis-push-version')e.ports?.[0]?.postMessage({version:1})
})

// Always show a visible alert. Neither lock-screen text nor links come from the payload.
self.addEventListener('push',e=>{
  let title='任务提醒',body='打开贾维斯查看任务状态。'
  try{
    const data=e.data?.json()
    if(data&&Object.keys(data).length===1){
      switch(data.status){
        case 'paper-buy':title='量化 · 模拟买入信号';body='请在量化预测区查看触发条件，未实际下单。';break
        case 'paper-sell':title='量化 · 模拟卖出信号';body='请在量化预测区查看触发条件，未实际下单。';break
        case 'test':title='测试提醒';body='这台设备可以接收贾维斯的任务提醒。';break
        case 'completed':title='任务已完成';break
        case 'failed':title='任务未完成';break
      }
    }
  }catch{} // Empty or unreadable messages get the same generic alert.
  e.waitUntil(self.registration.showNotification(title,{body}))
})

async function openJarvis(){
  const entry=self.registration.scope
  if(entry!==self.location.origin+'/jarvis/')return
  try{
    const windows=await self.clients.matchAll({type:'window',includeUncontrolled:true})
    const current=windows.find(client=>client.url===entry)
    if(current)return await current.focus()
  }catch{} // The tab may have closed.
  return self.clients.openWindow(entry)
}
self.addEventListener('notificationclick',e=>{
  e.notification.close()
  e.waitUntil(openJarvis())
})

function reconnectPage(){
  return new Response(
    '<!doctype html><html lang="zh"><meta charset="utf-8"><meta http-equiv="refresh" content="6;url=./"><meta name="viewport" content="width=device-width"><title>贾维斯</title><body bgcolor="#0b0d1c" text="#dbdbfa" link="#60e9cb"><main style="margin:20vh auto;max-width:420px;padding:24px;font:16px/1.6 system-ui"><strong style="color:#74f9dc;letter-spacing:5px">JARVIS</strong><h2>正在重新连接 Mac mini</h2><p>暂时无法打开贾维斯，6 秒后自动重试。</p><a href="./">立即重连</a></main></body></html>',
    {headers:{'Content-Type':'text/html;charset=utf-8','Cache-Control':'no-store'}})
}

self.addEventListener('fetch',e=>{
  const request=e.request, entry=self.registration.scope
  if(request.mode!=='navigate'||request.method!=='GET')return
  const url=request.url.split('#')[0]
  if(url!==entry&&url!==entry+'index.html')return
  // A reachable proxy can return a gateway error while the Mac reconnects.
  // Only retry the app entry, never replay a command or mask an auth failure.
  e.respondWith(fetch(request).then(
    response=>[502,503,504].includes(response.status)?reconnectPage():response,
    reconnectPage))
})
