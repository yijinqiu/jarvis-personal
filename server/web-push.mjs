import {createCipheriv,createECDH,createPrivateKey,createPublicKey,ECDH,generateKeyPairSync,hkdfSync,randomBytes,sign} from 'node:crypto'
import {closeSync,constants,fstatSync,openSync,readFileSync,writeFileSync} from 'node:fs'
import {connect,sensitiveHeaders} from 'node:http2'
import {join} from 'node:path'

const host='web.push.apple.com'
const origin='https://'+host
const curve='prime256v1'
const decode=s=>Buffer.from(s,'base64url')
const encode=data=>Buffer.from(JSON.stringify(data)).toString('base64url')
const validKey=(s,n)=>typeof s==='string'&&s.length===Math.ceil(n*4/3)&&decode(s).toString('base64url')===s

// Never turn a subscription into an arbitrary HTTP client. Only the opaque
// Apple token becomes the path. The authority, scheme and port are constants.
export function cleanSubscription(value){
  try{
    const {endpoint,keys:{auth,p256dh}}=value
    if(typeof endpoint!=='string'||!/^https:\/\/web\.push\.apple\.com\/[A-Za-z0-9_-]{1,2048}$/.test(endpoint)||
      !validKey(auth,16)||!validKey(p256dh,65))return null
    const point=decode(p256dh)
    if(point[0]!==4||!ECDH.convertKey(point,curve).equals(point))return null
    return {endpoint,keys:{auth,p256dh}}
  }catch{return null}
}

// Keep one signing identity across restarts. Never replace a malformed key
// or follow a symlink. A new key would invalidate all previous subscriptions.
function identity(path,create){
  let fd
  const read=()=>openSync(path,constants.O_RDONLY|constants.O_NOFOLLOW|constants.O_NONBLOCK)
  try{
    try{fd=read()}catch(error){
      if(!create||error.code!=='ENOENT')throw error
      const {privateKey}=generateKeyPairSync('ec',{namedCurve:curve})
      const pem=privateKey.export({type:'pkcs8',format:'pem'})
      try{writeFileSync(path,pem,{flag:'wx',mode:0o600,flush:true})}
      catch(e){if(e.code!=='EEXIST')throw e}
      fd=read()
    }
    const s=fstatSync(fd)
    if(!s.isFile()||s.uid!==process.getuid()||s.nlink!==1||(s.mode&0o077)||s.size>4096)throw Error()
    const key=createPrivateKey(readFileSync(fd))
    if(key.asymmetricKeyType!=='ec'||key.asymmetricKeyDetails.namedCurve!==curve)throw Error()
    const {x,y}=createPublicKey(key).export({format:'jwk'})
    const publicKey=Buffer.concat([Buffer.from([4]),decode(x),decode(y)]).toString('base64url')
    return {key,publicKey}
  }catch{throw Error('网页推送密钥不可用，请在 Mac 上检查配置。')}
  finally{if(fd!==undefined)closeSync(fd)}
}

// RFC 8291 and RFC 8188. Use a fresh ECDH key and salt for each delivery.
// Pad the single final record so results cannot be distinguished by length.
function encrypt({auth,p256dh},status){
  const peer=decode(p256dh),ecdh=createECDH(curve),ephemeral=ecdh.generateKeys()
  const info=Buffer.concat([Buffer.from('WebPush: info\0'),peer,ephemeral])
  const ikm=hkdfSync('sha256',ecdh.computeSecret(peer),decode(auth),info,32)
  const salt=randomBytes(16)
  const key=hkdfSync('sha256',ikm,salt,'Content-Encoding: aes128gcm\0',16)
  const nonce=hkdfSync('sha256',ikm,salt,'Content-Encoding: nonce\0',12)
  const cipher=createCipheriv('aes-128-gcm',key,nonce)
  const record=Buffer.alloc(32)
  const end=record.write(JSON.stringify({status}))
  record[end]=2
  const params=Buffer.alloc(5)
  params.writeUInt32BE(4096)
  params[4]=ephemeral.length
  return Buffer.concat([salt,params,ephemeral,cipher.update(record),cipher.final(),cipher.getAuthTag()])
}

export class WebPush{
  #path
  #identity
  #jwt
  #connect
  #session
  constructor(state,{connectPush=connect}={}){
    this.#path=join(state,'web-push-vapid.pem')
    this.#connect=connectPush
  }
  get publicKey(){
    this.#identity??=identity(this.#path,true)
    return this.#identity.publicKey
  }
  close(){this.#session?.destroy()}

  #authorization(){
    // RFC 8292. Reuse the signed JWT rather than refreshing it per message.
    const now=Math.floor(Date.now()/1000)
    if(!this.#jwt||this.#jwt.exp-now<3600){
      this.#identity??=identity(this.#path,false)
      const {key,publicKey}=this.#identity,exp=now+12*3600
      const input=encode({typ:'JWT',alg:'ES256'})+'.'+encode({aud:origin,exp,sub:'https://relay.example.com/jarvis/'})
      const signature=sign('sha256',Buffer.from(input),{key,dsaEncoding:'ieee-p1363'})
      this.#jwt={exp,value:'vapid t='+input+'.'+signature.toString('base64url')+', k='+publicKey}
    }
    return this.#jwt.value
  }

  #connection(){
    if(!this.#session||this.#session.closed||this.#session.destroyed){
      const session=this.#connect(origin,{servername:host,minVersion:'TLSv1.2',rejectUnauthorized:true})
      session.on('error',()=>session.destroy())
      session.setTimeout(60_000,()=>session.close())
      this.#session=session
    }
    return this.#session
  }

  async send(value,status){
    if(!['completed','failed','test','paper-buy','paper-sell'].includes(status))return 'failed'
    const subscription=cleanSubscription(value)
    if(!subscription)return 'invalid'
    try{
      const authorization=this.#authorization()
      const body=encrypt(subscription.keys,status)
      const stream=this.#connection().request({
        ':method':'POST',':authority':host,':path':subscription.endpoint.slice(origin.length),authorization,
        'content-type':'application/octet-stream','content-encoding':'aes128gcm','content-length':body.length,
        ttl:'900',urgency:'high',[sensitiveHeaders]:[':path','authorization']
      })
      return await new Promise(resolve=>{
        const finish=result=>{clearTimeout(timer);resolve(result)}
        const timer=setTimeout(()=>{finish('failed');stream.destroy()},10_000)
        stream.on('error',()=>finish('failed'))
        stream.on('close',()=>finish('failed'))
        let code
        stream.on('response',headers=>{code=headers[':status']})
        stream.on('end',()=>finish(code===201?'sent':code===404||code===410?'invalid':'failed'))
        stream.resume()
        stream.end(body)
      })
    }catch{return 'failed'}
  }
}
