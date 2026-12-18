import test from 'node:test'
import assert from 'node:assert/strict'
import {createHmac,generateKeyPairSync,randomBytes,subtle} from 'node:crypto'
import {chmodSync,linkSync,mkdtempSync,readFileSync,readdirSync,renameSync,rmSync,statSync,symlinkSync,writeFileSync} from 'node:fs'
import {connect,performServerHandshake} from 'node:http2'
import {duplexPair} from 'node:stream'
import {join} from 'node:path'
import {tmpdir} from 'node:os'
import {WebPush,cleanSubscription} from '../server/web-push.mjs'

const origin='https://web.push.apple.com'
const token='QTest_-'+randomBytes(60).toString('base64url')
const dh={name:'ECDH',namedCurve:'P-256'}
const client=await subtle.generateKey(dh,true,['deriveBits'])
const ua=Buffer.from(await subtle.exportKey('raw',client.publicKey)),secret=randomBytes(16)
const subscription={endpoint:origin+'/'+token,keys:{p256dh:ua.toString('base64url'),auth:secret.toString('base64url')}}
const base64=s=>Buffer.from(s,'base64url')

// Decrypt as a browser. Reconstruct the RFC 8291 HKDF steps from HMAC
// independently of the sender and verify both the GCM tag and final padding.
async function decrypt(body){
  const salt=body.subarray(0,16),server=body.subarray(21,86)
  assert.equal(body.readUInt32BE(16),4096)
  assert.equal(body[20],65)
  const peer=await subtle.importKey('raw',server,dh,false,[])
  const shared=await subtle.deriveBits({name:'ECDH',public:peer},client.privateKey,256)
  const hmac=(key,...parts)=>createHmac('sha256',key).update(Buffer.concat(parts)).digest()
  const authKey=hmac(secret,Buffer.from(shared))
  const ikm=hmac(authKey,Buffer.from('WebPush: info\0'),ua,server,Buffer.from([1]))
  const prk=hmac(salt,ikm)
  const derive=(name,n)=>hmac(prk,Buffer.from('Content-Encoding: '+name),Buffer.from([0,1])).subarray(0,n)
  const key=await subtle.importKey('raw',derive('aes128gcm',16),'AES-GCM',false,['decrypt'])
  const plain=Buffer.from(await subtle.decrypt({name:'AES-GCM',iv:derive('nonce',12)},key,body.subarray(86)))
  const delimiter=plain.lastIndexOf(2)
  assert.ok(delimiter>0&&plain.subarray(delimiter+1).every(byte=>!byte))
  return JSON.parse(plain.subarray(0,delimiter).toString())
}

// Real HTTP/2 frames over in-memory streams only, without DNS or network.
function fixture(t){
  const dir=mkdtempSync(join(tmpdir(),'jarvis-web-push-'))
  const path=join(dir,'web-push-vapid.pem'),connections=[],messages=[]
  const reply={status:201}
  t.after(()=>rmSync(dir,{recursive:true,force:true}))
  function make(){
    const push=new WebPush(dir,{connectPush(url,options){
      connections.push({url,options})
      const [client,server]=duplexPair()
      const remote=performServerHandshake(server)
      t.after(()=>remote.destroy())
      remote.on('stream',async(stream,headers)=>{
        stream.on('error',()=>{})
        const chunks=[]
        for await(const part of stream)chunks.push(part)
        messages.push({headers,body:Buffer.concat(chunks)})
        if(!reply.status)return
        stream.respond({':status':reply.status,...(reply.status===302?{location:'https://invalid.example/'}:{})})
        stream.end()
      })
      return connect(url,{createConnection:()=>client})
    }})
    t.after(()=>push.close())
    return push
  }
  return {dir,path,make,push:make(),connections,messages,reply}
}

test('Web Push accepts only the canonical Apple endpoint and P-256 point, drops extra input before storage',async t=>{
  const {push,connections,dir}=fixture(t)
  const {endpoint,keys}=subscription
  assert.deepEqual(cleanSubscription({...subscription,expirationTime:null,private:'omit',keys:{...keys,more:1}}),subscription)
  const invalid=[null,{},[],{keys},...[
    'https://127.0.0.1/test','https://api.push.apple.com/test','https://web.push.apple.com.evil.org/test',
    'https://web.push.apple.com@evil.org/test','https://user@web.push.apple.com/test','https://WEB.push.apple.com/test',
    'http://web.push.apple.com/test',origin+':443/test',origin+'./test',origin+'/../test',origin+'/%2e/test',origin+'//test',
    origin+'/',endpoint+'/extra',endpoint+'?key=test',endpoint+'#fragment',endpoint+'\r\n',endpoint+'\n',endpoint+' '.repeat(3),
    endpoint+'A'.repeat(2048),[endpoint]
  ].map(endpoint=>({endpoint,keys})),...[
    {auth:keys.auth+'='},{auth:'_'.repeat(22)},{auth:keys.auth.slice(1)},{auth:null},{p256dh:keys.p256dh+'='},
    {p256dh:Buffer.alloc(65,4).toString('base64url')},{p256dh:Buffer.alloc(65).toString('base64url')}
  ].map(values=>({endpoint,keys:{...keys,...values}}))]
  for(const entry of invalid){
    assert.equal(cleanSubscription(entry),null)
    assert.equal(await push.send(entry,'test'),'invalid')
  }
  assert.equal(await push.send(subscription,'private title'),'failed')
  assert.equal(await push.send(subscription,'completed'),'failed') // No signing identity yet.
  assert.deepEqual(connections,[])
  assert.deepEqual(readdirSync(dir),[])
})

test('Web Push persists only an owner-only VAPID key and fails closed on linked, malformed or unsafe keys',async t=>{
  const {dir,path,make,push,connections}=fixture(t)
  assert.deepEqual(readdirSync(dir),[])
  const pk=push.publicKey
  assert.equal(statSync(path).mode&0o777,0o600)
  assert.equal(make().publicKey,pk)
  assert.equal(JSON.stringify(push),'{}')
  const original=readFileSync(path)
  const reject=async()=>{
    const p=make()
    assert.throws(()=>p.publicKey,/网页推送密钥不可用/)
    assert.equal(await p.send(subscription,'test'),'failed')
  }
  chmodSync(path,0o640)
  await reject()
  chmodSync(path,0o600)
  renameSync(path,path+'.old')
  symlinkSync(path+'.old',path)
  await reject()
  rmSync(path)
  linkSync(path+'.old',path)
  await reject()
  rmSync(path)
  const wrong=generateKeyPairSync('ec',{namedCurve:'secp384r1'}).privateKey.export({type:'pkcs8',format:'pem'})
  for(const data of [wrong,'broken']){
    writeFileSync(path,data,{mode:0o600})
    await reject()
    assert.equal(readFileSync(path,'utf8'),data)
  }
  assert.deepEqual(readFileSync(path+'.old'),original)
  assert.deepEqual(connections,[])
})

test('Mock Apple endpoint verifies ES256 VAPID and fresh RFC 8291 ciphertext with only a generic result, even after restart',async t=>{
  const {push,connections,messages,make}=fixture(t)
  const now=1_800_000_000
  t.mock.timers.enable({apis:['Date'],now:now*1000})
  const pub=push.publicKey
  const key=await subtle.importKey('raw',base64(pub),{name:'ECDSA',namedCurve:'P-256'},false,['verify'])
  for(const status of ['completed','failed','test']){
    assert.equal(await push.send(subscription,status),'sent')
    const {headers,body}=messages.at(-1)
    assert.equal(headers[':method'],'POST')
    assert.equal(headers[':authority'],'web.push.apple.com')
    assert.equal(headers[':path'],'/'+token)
    assert.equal(headers['content-encoding'],'aes128gcm')
    assert.equal(headers['content-type'],'application/octet-stream')
    assert.equal(Number(headers['content-length']),body.length)
    assert.equal(headers.urgency,'high')
    assert.equal(headers.ttl,'900')
    const [,head,claims,sig,k]=headers.authorization.match(/^vapid t=([\w-]+)\.([\w-]+)\.([\w-]+), k=([\w-]+)$/)
    assert.equal(k,pub)
    assert.deepEqual(JSON.parse(base64(head)),{alg:'ES256',typ:'JWT'})
    assert.deepEqual(JSON.parse(base64(claims)),{aud:origin,sub:'https://relay.example.com/jarvis/',exp:now+12*3600})
    assert.ok(await subtle.verify({name:'ECDSA',hash:'SHA-256'},key,base64(sig),Buffer.from(head+'.'+claims)))
    assert.notDeepEqual(body.subarray(21,86),base64(pub))
    assert.deepEqual(await decrypt(body),{status})
    t.mock.timers.tick(20*60*1000)
  }
  assert.deepEqual(connections,[{url:origin,options:{minVersion:'TLSv1.2',servername:'web.push.apple.com',rejectUnauthorized:true}}])
  assert.equal(new Set(messages.map(m=>m.headers.authorization)).size,1)
  assert.equal(new Set(messages.map(m=>m.body.length)).size,1)
  for(const [start,end] of [[0,16],[21,86]])assert.equal(new Set(messages.map(m=>m.body.subarray(start,end).toString('hex'))).size,3)
  const tampered=Buffer.from(messages[0].body)
  tampered[87]^=1
  await assert.rejects(decrypt(tampered))
  t.mock.timers.tick(11*60*60*1000)
  assert.equal(await push.send(subscription,'test'),'sent')
  assert.notEqual(messages.at(-1).headers.authorization,messages[0].headers.authorization)
  const restarted=make()
  assert.equal(await restarted.send(subscription,'completed'),'sent')
  assert.equal(restarted.publicKey,pub)
  assert.deepEqual(await decrypt(messages.at(-1).body),{status:'completed'})
})

test('Web Push never follows redirects or retries and distinguishes expired endpoints from transport errors',async t=>{
  const {push,connections,messages,reply,dir}=fixture(t)
  assert.ok(push.publicKey)
  for(const status of [404,410,302,400,403,413,429,500,503,201]){
    reply.status=status
    const before=messages.length
    assert.equal(await push.send(subscription,'test'),status===201?'sent':[404,410].includes(status)?'invalid':'failed')
    assert.equal(messages.length,before+1)
  }
  assert.equal(connections.length,1)
  const offline=new WebPush(dir,{connectPush(){throw Error('transport unavailable')}})
  assert.equal(await offline.send(subscription,'test'),'failed')
  t.mock.timers.enable({apis:['setTimeout']})
  reply.status=0
  const pending=push.send(subscription,'test')
  t.mock.timers.tick(10_000)
  assert.equal(await pending,'failed')
})
