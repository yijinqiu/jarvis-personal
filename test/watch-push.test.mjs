import test from 'node:test'
import assert from 'node:assert/strict'
import {generateKeyPairSync,verify} from 'node:crypto'
import {chmodSync,linkSync,mkdtempSync,renameSync,rmSync,symlinkSync,writeFileSync} from 'node:fs'
import {connect,performServerHandshake} from 'node:http2'
import {duplexPair} from 'node:stream'
import {tmpdir} from 'node:os'
import {join} from 'node:path'
import {WatchPush} from '../server/watch-push.mjs'

const settings={teamId:'TEAM123456',keyId:'KEY1234567',topic:'org.example.watch',environment:'sandbox'}
const token='ab'.repeat(32)
const {publicKey,privateKey}=generateKeyPairSync('ec',{namedCurve:'prime256v1'})
const pem=key=>key.export({format:'pem',type:'pkcs8'})
function files(t,config=settings){
  const dir=mkdtempSync(join(tmpdir(),'jarvis-watch-'))
  t.after(()=>rmSync(dir,{recursive:true,force:true}))
  const json=join(dir,'watch-apns.json'),key=join(dir,'watch-apns.p8')
  writeFileSync(json,JSON.stringify(config),{mode:0o600})
  writeFileSync(key,pem(privateKey),{mode:0o600})
  return {dir,json,key}
}

// Actual HTTP/2 framing over a pair of in-memory streams. No socket or DNS.
function fixture(t,config=settings){
  const {dir}=files(t,config)
  const requests=[],connections=[]
  const reply={code:200,body:''}
  const push=new WatchPush(dir,{connectAPNs(origin,options){
    connections.push({origin,options})
    const [client,server]=duplexPair()
    const session=performServerHandshake(server)
    t.after(()=>session.destroy())
    session.on('stream',async (stream,headers)=>{
      const chunks=[]
      for await(const part of stream)chunks.push(part)
      requests.push({headers,data:JSON.parse(Buffer.concat(chunks).toString())})
      if(reply.hang)return
      stream.respond({':status':reply.code})
      stream.end(reply.body)
    })
    return connect(origin,{createConnection:()=>client})
  }})
  t.after(()=>push.close())
  return {push,requests,connections,reply}
}

test('watch APNs stays disabled when config or credentials are missing, invalid, shared or linked',async t=>{
  const {dir,json,key}=files(t)
  const configured=()=>new WatchPush(dir).configured
  assert.equal(configured(),true)
  for(const file of [key,json]){
    chmodSync(file,0o640)
    assert.equal(configured(),false)
    chmodSync(file,0o600)
  }
  for(const override of [{environment:'https://example.com'},{teamId:'bad'},{keyId:'bad'},{topic:'watch\r\nfoo'}]){
    writeFileSync(json,JSON.stringify({...settings,...override}))
    assert.equal(configured(),false)
  }
  writeFileSync(json,'[')
  assert.equal(configured(),false)
  writeFileSync(json,JSON.stringify(settings))
  writeFileSync(key,pem(generateKeyPairSync('ec',{namedCurve:'secp384r1'}).privateKey))
  assert.equal(configured(),false)
  writeFileSync(key,pem(privateKey))
  renameSync(key,key+'.other')
  const disabled=new WatchPush(dir)
  assert.equal(disabled.configured,false)
  assert.equal(await disabled.send(token,'completed'),'failed')
  symlinkSync(key+'.other',key)
  assert.equal(configured(),false)
  rmSync(key)
  linkSync(key+'.other',key)
  assert.equal(configured(),false)
})

test('watch APNs signs and reuses ES256 credentials, posts only generic alerts and rotates the JWT',async t=>{
  const {push,requests,connections}=fixture(t)
  const now=1_800_000_000
  t.mock.timers.enable({apis:['Date'],now:now*1000})
  assert.equal(JSON.stringify(push),'{}')
  assert.equal(await push.send(token,'completed'),'sent')
  const {headers,data}=requests[0]
  assert.equal(headers[':method'],'POST')
  assert.equal(headers[':path'],'/3/device/'+token)
  assert.equal(headers['apns-topic'],settings.topic)
  assert.equal(headers['apns-push-type'],'alert')
  assert.equal(headers['apns-priority'],'10')
  assert.equal(headers['apns-expiration'],String(now+900))
  assert.deepEqual(data,{aps:{alert:{title:'任务已完成',body:'请在手机或 Mac 上查看结果。'},sound:'default'}})
  assert.match(headers.authorization,/^bearer [\w-]+\.[\w-]+\.[\w-]+$/)
  const [head,payload,sig]=headers.authorization.slice(7).split('.')
  const decode=part=>JSON.parse(Buffer.from(part,'base64url').toString())
  assert.deepEqual(decode(head),{alg:'ES256',kid:settings.keyId})
  assert.deepEqual(decode(payload),{iss:settings.teamId,iat:now})
  assert.ok(verify('sha256',Buffer.from(head+'.'+payload),{key:publicKey,dsaEncoding:'ieee-p1363'},Buffer.from(sig,'base64url')))
  t.mock.timers.tick(15*60*1000)
  assert.equal(await push.send('f0'.repeat(16),'failed'),'sent')
  assert.equal(requests[1].data.aps.alert.title,'任务未完成')
  assert.equal(requests[1].headers.authorization,headers.authorization)
  t.mock.timers.tick(35*60*1000)
  assert.equal(await push.send('0f'.repeat(256),'completed'),'sent')
  assert.notEqual(requests[2].headers.authorization,headers.authorization)
  assert.deepEqual(connections,[{origin:'https://api.sandbox.push.apple.com',options:{minVersion:'TLSv1.2',rejectUnauthorized:true}}])
})

test('watch APNs rejects malformed input locally, distinguishes inactive tokens from provider errors and never retries',async t=>{
  const {push,requests,connections,reply}=fixture(t,{...settings,environment:'production'})
  for(const bad of [null,42,'a'.repeat(33),token.toUpperCase(),token+'/x','00'.repeat(15),'00'.repeat(257)]){
    assert.equal(await push.send(bad,'completed'),'invalid')
  }
  assert.equal(await push.send(token,'secret text'),'failed')
  assert.equal(connections.length,0)
  for(const [code,body,expected] of [
    [410,'{"reason":"Unregistered"}','invalid'],[400,'{"reason":"BadDeviceToken"}','invalid'],
    [400,'{"reason":"DeviceTokenNotForTopic"}','invalid'],[400,'{"reason":"BadTopic"}','failed'],
    [400,'not json','failed'],[403,'{"reason":"InvalidProviderToken"}','failed'],[429,'','failed'],[503,'','failed']
  ]){
    Object.assign(reply,{code,body})
    const count=requests.length
    assert.equal(await push.send(token,'completed'),expected)
    assert.equal(requests.length,count+1)
  }
  assert.equal(connections[0].origin,'https://api.push.apple.com')
})

test('watch APNs connection failure or timeout cannot block the task',async t=>{
  const {dir}=files(t)
  const offline=new WatchPush(dir,{connectAPNs(){throw Error('offline')}})
  assert.equal(await offline.send(token,'completed'),'failed')
  const {push,reply}=fixture(t)
  reply.hang=true
  t.mock.timers.enable({apis:['setTimeout']})
  const result=push.send(token,'completed')
  t.mock.timers.tick(10_000)
  assert.equal(await result,'failed')
})
