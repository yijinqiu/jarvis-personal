import {randomUUID} from 'node:crypto'

// A public static GET with a one-use marker. Success requires both a valid
// HTTPS response and the same request reaching this Mac's non-admin listener.
// No session, device credentials, cookies or user data are attached.
export function relayProbe(server,request=fetch){
  return async signal=>{
    const path='/jarvis/manifest.webmanifest',marker=randomUUID()
    let seen=false
    function observe(req){
      if(req.method==='GET'&&req.url===path&&req.headers['x-jarvis-check']===marker)seen=true
    }
    server.on('request',observe)
    try{
      const response=await request('https://relay.example.com'+path,{
        method:'GET',headers:{'X-Jarvis-Check':marker},credentials:'omit',
        cache:'no-store',redirect:'error',signal:AbortSignal.any([signal,AbortSignal.timeout(8000)])
      })
      await response.body?.cancel()
      if([502,503,504].includes(response.status))return 'gateway'
      if(response.status===429)return 'limited'
      return response.status===200&&seen?'ok':'unverified'
    }catch{return 'unreachable'}
    finally{server.off('request',observe)}
  }
}
