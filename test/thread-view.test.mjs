import test from 'node:test'
import assert from 'node:assert/strict'
import {mkdtemp,rm,realpath,writeFile,symlink} from 'node:fs/promises'
import {join} from 'node:path'
import {tmpdir} from 'node:os'
import {threadView,readThreadImage,projectImageIndex} from '../server/thread-view.mjs'
import {Files} from '../server/files.mjs'

test('会话只保留公开消息、摘要和异常，不投递命令、工具、差异、推理或内嵌图片',()=>{
  const thread={id:'x',cwd:'/project'}
  const entries=[
    {type:'user',text:'帮我看一下'},
    ...['command','file','tool','reasoning','developer'].map(type=>({type,text:'不应出现'})),
    {type:'assistant',phase:'analysis',text:'不应出现'},
    {type:'plan',text:'确认项目'},
    ...['读取资料','找到原因','已修复','已修复'].map(text=>({type:'assistant',phase:'commentary',text})),
    {type:'assistant',phase:'commentary',text:'::browser-complete{title="Checked a page"}'},
    {type:'assistant',phase:'final_answer',text:'完成',extra:'不应出现'},
    {type:'error',text:'已暂停'},
    {type:'user',text:'![附件](data:image/png;base64,iVBORw0KGgo=)'},
  ]
  const {items}=threadView({thread,items:entries})
  assert.deepEqual(items.map(i=>i.type),['user','progress','assistant','error','user'])
  assert.deepEqual(items[1].steps,['确认项目','找到原因','已修复'])
  assert.equal(items[1].text,'已修复')
  assert.equal(items[2].text,'完成')
  assert.doesNotMatch(JSON.stringify(items),/不应出现|base64|iVBOR|browser-complete/)
})

test('图片引用绑定会话与当前可见正文，不接受客户端路径或站外资源',async t=>{
  const cwd=await realpath(await mkdtemp(join(tmpdir(),'jarvis-preview-')))
  t.after(()=>rm(cwd,{recursive:true,force:true}))
  const file=join(cwd,'样稿 2(1).png')
  await writeFile(file,'test')
  await symlink(file,join(cwd,'alias.png'))
  const files=new Files({roots:[cwd]})
  let text='![样稿](./样稿%202(1).png) ![重复](<'+file+'>) ![链接](alias.png)'
  const codex={async read(id,{compact}){
    assert.ok(compact)
    return {thread:{id,cwd},items:[{type:'assistant',text}]}
  }}
  const list=async()=>threadView(await codex.read('one',{compact:true})).items
  const [{images}]=await list()
  assert.equal(images.length,2)
  assert.equal(images[0].alt,'样稿')
  assert.doesNotMatch(JSON.stringify(images),/\.png|%20|\/var|\/tmp/)
  const resource=(ref,id='one')=>readThreadImage(codex,files,id,ref)
  assert.equal((await resource(images[0].ref)).toString(),'test')
  await assert.rejects(resource(images[0].ref,'two'),{status:404})
  await assert.rejects(resource(images[1].ref),{status:403})
  await assert.rejects(resource(file),{status:404})
  text=['https://example.invalid/a.png','javascript:abc.png','//network/test.png','file:///a.png','../secret.png','%2e%2e/secret.jpg','.hidden/auth.png','/private/tmp/example.svg','/elsewhere/image.png'].map(path=>'![图片]('+path+')').join('\n')
  assert.equal((await list())[0].images,undefined)
  await assert.rejects(resource(images[0].ref),{status:404})
})

test('项目图片快速索引只用于定位，仍核验当前消息，失效后不尝试读取文件',async()=>{
  const index=projectImageIndex(),paths=new Map()
  const thread={id:'one',cwd:'/project'}
  const item={type:'assistant',id:'reply',text:'![图](./a.png)'}
  const view=threadView({thread,items:[item]},paths)
  const {ref}=view.items[0].images[0]
  index.remember(thread.id,paths)
  assert.equal(index.find('other',ref),undefined)
  const codex={async readVisibleItem(id,itemId){
    assert.equal(id,'one')
    assert.equal(itemId,'reply')
    return {thread,items:[item]}
  },async read(){throw Error('不应重读完整会话')}}
  let calls=0
  const files={previewImage(cwd,path){calls++;assert.equal(cwd,'/project');return path}}
  const result=()=>readThreadImage(codex,files,'one',ref,index)
  assert.equal(await result(),'a.png')
  item.text='已删除'
  await assert.rejects(result(),{status:404})
  assert.equal(calls,1)
  index.clear()
  assert.equal(index.find('one',ref),undefined)
})
