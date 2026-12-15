// Keep every private response network-only. Never serve an old authenticated view.
self.addEventListener('install',()=>self.skipWaiting())
self.addEventListener('activate',e=>e.waitUntil(self.clients.claim()))
self.addEventListener('fetch',e=>{
  if(e.request.mode==='navigate')e.respondWith(fetch(e.request).catch(()=>new Response(
    '<!doctype html><html lang="zh"><meta charset="utf-8"><meta http-equiv="refresh" content="6;url=./"><meta name="viewport" content="width=device-width"><title>贾维斯</title><body bgcolor="#0b0d1c" text="#dbdbfa" link="#60e9cb"><main style="margin:20vh auto;max-width:420px;padding:24px;font:16px/1.6 system-ui"><strong style="color:#74f9dc;letter-spacing:5px">JARVIS</strong><h2>正在重新连接 Mac mini</h2><p>请检查 中继连接和 Mac 上的贾维斯服务。6 秒后自动重试。</p><a href="./">立即重连</a></main></body></html>',
    {headers:{'Content-Type':'text/html;charset=utf-8','Cache-Control':'no-store'}})))
})
