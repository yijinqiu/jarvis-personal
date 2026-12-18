import {createPublicKey,verify} from 'node:crypto'
import {join} from 'node:path'
import {readFileSync,renameSync,writeFileSync} from 'node:fs'

// Separate signing domain. Only the two fixed public labels can reach the lock screen.
function configuredKey(state){
  try{
    const pem=readFileSync(join(state,'quant-signer.pub'),'utf8').trim()
    if(!/^-----BEGIN PUBLIC KEY-----\r?\n[A-Za-z0-9+/\r\n]+={0,2}\r?\n-----END PUBLIC KEY-----$/.test(pem))return null
    const key=createPublicKey(pem)
    return key.asymmetricKeyType==='ec'&&key.asymmetricKeyDetails?.namedCurve==='prime256v1'?key:null
  }catch{return null}
}

export function quantAlerts(state,access,webAlerts,publicKey=configuredKey(state)){
  if(!publicKey)return async()=>false
  const file=join(state,'quant-delivered.json')
  const pending=new Set()
  const sent=new Map()
  try{
    for(const [id,ts] of JSON.parse(readFileSync(file,'utf8')))sent.set(id,ts)
  }catch(e){if(e.code!=='ENOENT')return async()=>false}
  return async(raw,sig)=>{
    if(typeof sig!=='string'||sig.length>128||!verify('sha256',raw,publicKey,Buffer.from(sig,'base64')))return false
    let value
    try{value=JSON.parse(raw)}catch{return false}
    if(!value||Object.keys(value).sort().join(',')!=='at,id,side')return false
    const {id,side,at}=value
    if(!Number.isSafeInteger(at)||Math.abs(Date.now()/1000-at)>90||typeof id!=='string'||
      !/^[a-f0-9]{64}$/.test(id)||!['buy','sell'].includes(side))return false
    if(sent.has(id))return true
    if(pending.has(id)||!webAlerts.online())return false
    const devices=access.state.devices.filter(d=>webAlerts.eligible(d)&&d.webAlerts)
    if(devices.length!==1)return false
    pending.add(id)
    try{
      if(await webAlerts.deliver(devices[0],'paper-'+side)!=='sent')return false
      sent.set(id,at)
      for(const [old,ts] of sent)if(at-ts>604800)sent.delete(old)
      writeFileSync(file+'.tmp',JSON.stringify([...sent]),{mode:0o600})
      renameSync(file+'.tmp',file)
      return true
    }finally{pending.delete(id)}
  }
}
