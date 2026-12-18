import {createPrivateKey,sign} from 'node:crypto'
import {closeSync,constants,fstatSync,openSync,readFileSync} from 'node:fs'
import {connect,sensitiveHeaders} from 'node:http2'
import {join} from 'node:path'

function readPrivate(path){
  const fd=openSync(path,constants.O_RDONLY|constants.O_NOFOLLOW|constants.O_NONBLOCK)
  try{
    const s=fstatSync(fd)
    if(!s.isFile()||s.uid!==process.getuid()||s.nlink!==1||(s.mode&0o077)||s.size>8192)throw Error()
    return readFileSync(fd,'utf8')
  }finally{closeSync(fd)}
}

function load(state){
  try{
    const {teamId,keyId,topic,environment}=JSON.parse(readPrivate(join(state,'watch-apns.json')))
    if(![teamId,keyId].every(v=>typeof v==='string'&&/^[A-Z0-9]{10}$/.test(v))||
      typeof topic!=='string'||topic.length>255||!/^[A-Za-z0-9-]+(?:\.[A-Za-z0-9-]+)+$/.test(topic)||
      !['sandbox','production'].includes(environment))return null
    const key=createPrivateKey(readPrivate(join(state,'watch-apns.p8')))
    if(key.asymmetricKeyType!=='ec'||key.asymmetricKeyDetails.namedCurve!=='prime256v1')return null
    const origin=environment==='production'?'https://api.push.apple.com':'https://api.sandbox.push.apple.com'
    return {teamId,keyId,topic,origin,key}
  }catch{return null}
}

const encode=data=>Buffer.from(JSON.stringify(data)).toString('base64url')

export class WatchPush{
  #config
  #connect
  #session
  #jwt
  constructor(state,{connectAPNs=connect}={}){
    this.#config=load(state)
    this.#connect=connectAPNs
  }
  get configured(){return !!this.#config}
  close(){this.#session?.destroy()}

  #authorization(now){
    // APNs allows a provider token to be refreshed every 20–60 minutes.
    if(!this.#jwt||now<this.#jwt.at||now-this.#jwt.at>=50*60){
      const {teamId,keyId,key}=this.#config
      const input=encode({alg:'ES256',kid:keyId})+'.'+encode({iss:teamId,iat:now})
      const signature=sign('sha256',Buffer.from(input),{key,dsaEncoding:'ieee-p1363'})
      this.#jwt={at:now,value:'bearer '+input+'.'+signature.toString('base64url')}
    }
    return this.#jwt.value
  }

  #connection(){
    if(!this.#session||this.#session.closed||this.#session.destroyed){
      const client=this.#connect(this.#config.origin,{minVersion:'TLSv1.2',rejectUnauthorized:true})
      client.on('error',()=>client.destroy())
      client.setTimeout(60_000,()=>client.close())
      this.#session=client
    }
    return this.#session
  }

  async send(token,status){
    if(!this.configured||!['completed','failed'].includes(status))return 'failed'
    if(typeof token!=='string'||!/^(?:[0-9a-f]{2}){16,256}$/.test(token))return 'invalid'
    try{
      const now=Math.floor(Date.now()/1000)
      const title=status==='completed'?'任务已完成':'任务未完成'
      const payload={aps:{alert:{title,body:'请在手机或 Mac 上查看结果。'},sound:'default'}}
      const request=this.#connection().request({
        ':method':'POST',':path':'/3/device/'+token,authorization:this.#authorization(now),
        'apns-topic':this.#config.topic,'apns-push-type':'alert','apns-priority':'10',
        'apns-expiration':String(now+900),[sensitiveHeaders]:[':path','authorization']
      })
      return await new Promise(resolve=>{
        const timer=setTimeout(()=>{finish('failed');request.destroy()},10_000)
        const finish=result=>{clearTimeout(timer);resolve(result)}
        let code,body=''
        request.on('error',()=>finish('failed'))
        request.on('close',()=>finish('failed'))
        request.on('response',headers=>{code=headers[':status']})
        request.on('data',chunk=>{if(body.length<4096)body+=chunk})
        request.on('end',()=>{
          if(code===200)return finish('sent')
          if(code===410)return finish('invalid')
          if(code===400){
            try{
              if(['BadDeviceToken','DeviceTokenNotForTopic'].includes(JSON.parse(body).reason))return finish('invalid')
            }catch{}
          }
          finish('failed')
        })
        request.end(JSON.stringify(payload))
      })
    }catch{return 'failed'}
  }
}
