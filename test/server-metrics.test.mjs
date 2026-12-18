import test from 'node:test'
import assert from 'node:assert/strict'
import {generateKeyPairSync,sign as signBytes} from 'node:crypto'
import {chmodSync,linkSync,mkdirSync,mkdtempSync,renameSync,rmSync,symlinkSync,writeFileSync} from 'node:fs'
import {tmpdir} from 'node:os'
import {join} from 'node:path'
import {ServerMetrics} from '../server/server-metrics.mjs'

const now=1_800_000_000_000
const primary=generateKeyPairSync('ed25519'),rotated=generateKeyPairSync('ed25519')
const publicPem=pair=>pair.publicKey.export({type:'spki',format:'pem'})
const sample={at:now,diskAt:now-300_000,cpu:12.35,memory:{used:7,total:9},disk:{used:0,total:90},
  sites:[{name:'示例站点 /jarvis/',storage:20,memory:null,shared:true,partial:true},
    {name:'example.invalid/项目',storage:null,memory:0,shared:false}]}
const encode=object=>Buffer.from(JSON.stringify(object))
const sign=(raw,pair=primary)=>signBytes(null,raw,pair.privateKey).toString('hex')

function fixture(t){
  t.mock.method(Date,'now',()=>now)
  const state=mkdtempSync(join(tmpdir(),'jarvis-metrics-test-'))
  t.after(()=>rmSync(state,{recursive:true,force:true}))
  const directory=join(state,'relay'),file=join(directory,'metrics.pub')
  mkdirSync(directory,{mode:0o700})
  writeFileSync(file,publicPem(primary),{mode:0o600})
  const metrics=new ServerMetrics(state)
  const submit=(object,pair)=>{
    const raw=encode(object)
    return metrics.accept(raw,sign(raw,pair))
  }
  return {state,directory,file,metrics,submit}
}

test('Ed25519 验签使用原始字节和小写签名，仅传出允许的指标，快照相互隔离',t=>{
  const {state,metrics}=fixture(t)
  assert.equal(metrics.snapshot(),null)
  const data={...sample,user:'private',memory:{...sample.memory,detail:'private'},
    sites:sample.sites.map(site=>({...site,path:'/srv/private'}))}
  const raw=Buffer.from(JSON.stringify(data,null,2)+'\n')
  for(const signature of [null,[],sign(encode(data)),sign(raw).toUpperCase(),sign(raw)+'\n',
    sign(raw,rotated),sign(raw).slice(1),'a'.repeat(64),'z'.repeat(128)]){
    assert.equal(metrics.accept(raw,signature),false)
  }
  assert.equal(metrics.accept(raw.toString(),sign(raw)),false)
  assert.equal(metrics.accept(raw,sign(raw)),true)
  const copy=metrics.snapshot()
  assert.deepEqual(copy,sample)
  copy.sites[0].name='edited';copy.memory.used=0;copy.at=0
  assert.deepEqual(metrics.snapshot(),sample)
  assert.equal(new ServerMetrics(state).snapshot(),null)
})

test('只接受单个 Ed25519 SPKI PEM 公钥，拒绝私钥、其他算法及格式',t=>{
  const {submit,file}=fixture(t)
  for(const invalid of [
    'not a key','-----BEGIN PUBLIC KEY-----\nQUJD\n-----END PUBLIC KEY-----',
    primary.privateKey.export({format:'pem',type:'pkcs8'}),
    primary.publicKey.export({format:'der',type:'spki'}),
    publicPem(primary)+publicPem(rotated),publicPem(generateKeyPairSync('ec',{namedCurve:'prime256v1'}))
  ]){
    writeFileSync(file,invalid)
    assert.equal(submit(sample),false)
  }
  writeFileSync(file,publicPem(primary).replaceAll('\n','\r\n'))
  assert.equal(submit(sample),true)
})

test('站点可标记统计不完整，明确 false 与省略字段保持区别',t=>{
  const {metrics,submit}=fixture(t)
  const data={...sample,sites:[...sample.sites,{...sample.sites[0],name:'完整',partial:false}]}
  assert.equal(submit(data),true)
  assert.deepEqual(metrics.snapshot(),data)
})

test('只接受时间窗内严格递增的报告，可独立保留较早的磁盘统计时间',t=>{
  const {metrics,submit}=fixture(t)
  const send=at=>submit({...sample,at})
  assert.equal(send(now-90_001),false)
  assert.equal(send(now-90_000),true)
  assert.equal(send(now),true)
  assert.equal(send(now),false)
  assert.equal(send(now-1),false)
  assert.equal(send(now+90_001),false)
  assert.deepEqual(metrics.snapshot(),sample)
  const next={...sample,at:now+90_000,diskAt:null,cpu:null,sites:[]}
  assert.equal(submit(next),true)
  assert.deepEqual(metrics.snapshot(),next)
})

test('密钥缺失、权限异常、所有者错误、链接和密钥变更均不会继续信任旧密钥',t=>{
  const {state,file,directory,submit}=fixture(t)
  for(const mode of [0o640,0o644,0o700]){
    chmodSync(file,mode)
    assert.equal(submit(sample),false)
  }
  chmodSync(file,0o400)
  const uid=process.getuid()
  const owner=t.mock.method(process,'getuid',()=>uid+1)
  assert.equal(submit(sample),false)
  owner.mock.restore()
  const other=join(state,'other')
  renameSync(file,other)
  assert.equal(submit(sample),false)
  symlinkSync(other,file)
  assert.equal(submit(sample),false)
  rmSync(file)
  linkSync(other,file)
  assert.equal(submit(sample),false)
  rmSync(other)
  renameSync(directory,other)
  symlinkSync(other,directory)
  assert.equal(submit(sample),false)
  rmSync(directory)
  renameSync(other,directory)
  assert.equal(submit(sample),true)
  const next={...sample,at:now+1}
  chmodSync(file,0o600)
  writeFileSync(file,publicPem(rotated))
  assert.equal(submit(next),false)
  assert.equal(submit(next,rotated),true)
})

test('即使签名正确也拒绝畸形消息、无效数值、危险名称和越界列表，不污染上一份数据',t=>{
  const {metrics,submit}=fixture(t)
  assert.equal(submit(sample),true)
  const next={...sample,at:now+1}
  const invalidUtf8=encode(next)
  invalidUtf8[invalidUtf8.indexOf('示')]=0xff
  for(const raw of [invalidUtf8,Buffer.from('null'),Buffer.from('{'),Buffer.alloc(0),Buffer.concat([encode(next),Buffer.alloc(65536,32)])])
    assert.equal(metrics.accept(raw,sign(raw)),false)
  const site=sample.sites[0]
  for(const fields of [
    {at:'not a time'},{at:now+0.5},{diskAt:-1},{diskAt:now+2},{diskAt:undefined},
    {cpu:-1},{cpu:101},{cpu:'0'},{cpu:undefined},{memory:{used:2,total:1}},
    {disk:{used:0,total:0}},{disk:null},{memory:{used:'7',total:9}},
    {sites:null},{sites:[null]},{sites:[{}]},{sites:Array(81).fill(site)},
    ...[{storage:1.5},{storage:-1},{memory:Number.MAX_SAFE_INTEGER+1},
      {shared:1},{memory:undefined},{partial:1},{partial:null},{partial:'true'}].map(fields=>({sites:[{...site,...fields}]})),
    ...['','   ','站'.repeat(81),'a\n','a\u0000b','\u202espoof','<img>','../private',
      '/srv/private','user@example.invalid',42].map(name=>({sites:[{...site,name}]}))
  ])assert.equal(submit({...next,...fields}),false)
  assert.deepEqual(metrics.snapshot(),sample)
  const sites=Array.from({length:80},(_,i)=>({...site,name:String(i).padStart(80,'站')}))
  assert.equal(submit({...next,cpu:100,sites}),true)
  assert.deepEqual(metrics.snapshot().sites,sites)
})
