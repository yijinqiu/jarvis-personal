import {strict as assert} from 'node:assert'
import test from 'node:test'
import {mkdtemp,realpath,rm,mkdir} from 'node:fs/promises'
import {join} from 'node:path'
import {tmpdir} from 'node:os'
import {Codex} from '../server/codex.mjs'
import {ImageHints} from '../server/codex-media.mjs'

const image = {type:'image',imageRef:{turnId:'latest',itemId:'photo',index:0,sourceKey:'original'}}
const upload = {id:'photo',type:'userMessage',content:[image]}
const reply = {id:'reply',type:'agentMessage',phase:'final_answer',text:'![效果](image.png)'}
const png = 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/w8AAwMCAO+nmJ8AAAAASUVORK5CYII='

async function setup(t) {
  const root=await realpath(await mkdtemp(join(tmpdir(),'jarvis-index-test-')))
  const cwd=join(root,'authorized')
  await mkdir(cwd)
  const calls=[]
  const source={
    cwd, items:[upload,reply], total:1,
    data:params=>[{turnId:params.turnId,item:source.items.find(i=>i.id===params.itemIds[0])}]
  }
  const rpc={async request(method,params){
    calls.push(method)
    assert.equal(params.threadId,'thread')
    if(method==='thread/read')return {thread:{id:params.threadId,cwd:source.cwd,status:{type:'active'}}}
    if(method==='thread/turns/list'){
      const offset=Number(params.cursor||0), count=Math.min(source.total-offset,params.limit)
      return {data:Array.from({length:count},(_,n)=>({
        id:n+offset===0?'latest':'turn-'+(n+offset),status:'completed',
        items:n+offset===0?structuredClone(source.items):[]
      })),nextCursor:offset+count<source.total?String(offset+count):null}
    }
    if(method==='thread/items/list')return {data:[]}
    if(method==='thread/items/read'){
      assert.equal(params.turnId,'latest')
      assert.equal(params.deferImages,true)
      assert.equal(params.itemIds.length,1)
      return {data:await source.data(params)}
    }
    if(method==='thread/images/read'){
      assert.deepEqual(params,{threadId:'thread',...image.imageRef})
      await source.beforeSend?.()
      return {url:'data:image/png;base64,'+png}
    }
    throw Error(method)
  }}
  const adapter=new Codex({rpc,roots:[cwd],codexHome:join(root,'empty')})
  t.after(async()=>{adapter.close();await rm(root,{recursive:true,force:true})})
  return {adapter,root,source,calls,read:()=>adapter.read('thread',{compact:true})}
}

test('一千轮会话查看附件或项目图只核对命中项，不重扫历史或其他进展',async t=>{
  const {adapter,source,calls,read}=await setup(t)
  source.total=1000
  const [{images}]=(await read()).items
  assert.equal(calls.filter(c=>c==='thread/turns/list').length,10)
  assert.equal(calls.filter(c=>c==='thread/items/list').length,8)
  calls.length=0
  assert.deepEqual((await adapter.readImage('thread',images[0].ref)).bytes,Buffer.from(png,'base64'))
  assert.deepEqual(calls,['thread/read','thread/items/read','thread/images/read','thread/read'])
  calls.length=0
  const result=await adapter.readVisibleItem('thread','reply')
  assert.equal(result.items.length,1)
  assert.equal(result.items[0].text,reply.text)
  assert.deepEqual(calls,['thread/read','thread/items/read','thread/read'])
  assert.equal(await adapter.readVisibleItem('thread','unknown'),null)
  assert.equal(await adapter.readVisibleItem('other','reply'),null)
  source.items=[upload]
  await read()
  assert.equal(await adapter.readVisibleItem('thread','reply'),null)
})

test('索引不代表授权，来源改变、不可见项、缺项等全部拒绝，重新核对目录',async t=>{
  const {adapter,root,source,calls,read}=await setup(t)
  const ref=(await read()).items[0].images[0].ref
  const show=()=>adapter.readImage('thread',ref)
  calls.length=0
  for(const data of [
    [],[{turnId:'other',item:upload}],[{turnId:'latest',item:{...upload,id:'other'}}],
    [{turnId:'latest',item:{...upload,content:[{...image,imageRef:{...image.imageRef,sourceKey:'changed'}}]}}],
    [{turnId:'latest',item:{...upload,moderation:{display:{mode:'hide'}}}}],
    [{turnId:'latest',item:{...upload,type:'imageView'}}]
  ]){
    source.data=()=>data
    await assert.rejects(show(),{status:404})
  }
  assert.ok(!calls.includes('thread/images/read')&&!calls.includes('thread/turns/list'))
  source.data=()=>[{turnId:'latest',item:{...reply,phase:'analysis'}}]
  await assert.rejects(adapter.readVisibleItem('thread','reply'),{status:404})
  source.data=()=>[{turnId:'latest',item:upload}]
  source.beforeSend=()=>{source.cwd=root}
  await assert.rejects(show(),/未授权/)
  await assert.rejects(show(),/未授权/)
  assert.equal(calls.filter(c=>c==='thread/images/read').length,1)
})

test('客户端仅合并重叠的同会话读取，通知后另取最新快照，完成后不复用原文',async t=>{
  const {adapter,calls,read}=await setup(t)
  const [a,b]=await Promise.all([read(),read()])
  assert.deepEqual(a,b)
  assert.equal(calls.filter(c=>c==='thread/turns/list').length,1)
  const first=read()
  await new Promise(resolve=>setImmediate(resolve))
  adapter.onNotification('turn/started',{threadId:'thread',turn:{id:'new'}})
  await Promise.all([first,read()])
  assert.equal(calls.filter(c=>c==='thread/turns/list').length,3)
})

test('索引最多 1024 项，两分钟后失效，不保留正文、图片、路径和源密钥',t=>{
  t.mock.timers.enable({apis:['Date'],now:1000})
  const hints=new ImageHints()
  for(let n=0;n<1050;n++){
    const key='item'+n
    hints.remember({threadId:'thread',cwd:'/secret'},'turn',{id:key,sourceKey:'secret',url:png},{text:'![secret](private)'})
  }
  const find=i=>hints.get('thread','item','item'+i)
  assert.equal(find(25),undefined)
  assert.ok(find(26))
  assert.doesNotMatch(JSON.stringify(find(1049)),/secret|private|iVBOR|sourceKey/)
  t.mock.timers.tick(120000)
  assert.equal(find(1049),undefined)
})
