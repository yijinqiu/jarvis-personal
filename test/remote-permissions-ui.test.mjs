import test from 'node:test'
import assert from 'node:assert/strict'
import {controls} from '../public/console.js'

// Exercise the same renderer used in both the desktop tab and device settings.
function permissions(t,hostWindow){
  const calls=[],nodes=new Map()
  const el=(tag,text='',className='')=>({
    tag,text,className,dataset:{},children:[],
    append(...parts){this.children.push(...parts)},
    replaceChildren(...parts){this.children=parts}
  })
  const $=id=>{
    if(!nodes.has(id))nodes.set(id,el(id))
    return nodes.get(id)
  }
  const button=(text,cls,onclick)=>({...el('button',text,cls),onclick})
  const original=globalThis.document
  globalThis.document={querySelectorAll:()=>[]}
  t.after(()=>{if(original===undefined)delete globalThis.document;else globalThis.document=original})
  const ui=controls({$,el,button,hostWindow,api:async route=>calls.push(route),account:()=>({portal:{version:6}})})
  const panel=el('div')
  return state=>{
    ui.devices(panel,{permissionOwner:'贾维斯远控',available:true,enabled:true,inputEnabled:true,screen:true,input:true,...state})
    const [list,...items]=panel.children
    return {calls,flags:list.children.map(row=>row.children[0].text),note:items.map(item=>item.text).join(' '),
      settings:items.find(item=>item.tag==='button')}
  }
}

test('独立核心离线、检测中、授权缺失和已生效分别处理，提示只指向缺失项',async t=>{
  const render=permissions(t,true)
  const offline=render({available:false})
  assert.deepEqual(offline.flags,Array(4).fill('离线'))
  assert.match(offline.note,/未连接到独立远控核心.*重开贾维斯.*修复/)
  assert.doesNotMatch(offline.note,/权限|授权/)
  assert.equal(offline.settings,undefined)
  const pending=render({screen:undefined,input:undefined})
  assert.deepEqual(pending.flags,['检测中','已开','检测中','已开'])
  assert.match(pending.note,/正在检查/)
  const denied=render({screen:false,input:false})
  assert.deepEqual(denied.flags,['未生效','已开','未生效','已开'])
  assert.match(denied.note,/仅为「贾维斯远控」开启「录屏与系统录音」和「辅助功能」/)
  assert.match(denied.note,/~\/Applications\/贾维斯远控\.app/)
  assert.match(denied.note,/主应用和旧版 JarvisHost 无需另行授权/)
  const input=render({input:false})
  assert.match(input.note,/开启「辅助功能」/)
  assert.doesNotMatch(input.note,/录屏与系统录音/)
  const ready=render({})
  assert.deepEqual(ready.flags,['已生效','已开','已生效','已开'])
  assert.match(ready.note,/系统权限已授予「贾维斯远控」/)
  assert.deepEqual(ready.calls,[])
  await ready.settings.onclick()
  assert.deepEqual(ready.calls,['desktop-settings'])
  const disabled=render({enabled:false,inputEnabled:false})
  assert.deepEqual(disabled.flags,['已生效','已关','已生效','已关'])
  assert.match(disabled.note,/本机远控设置/)
})

test('远端设备只显示权限状态，无本机设置按钮或路径，旧主机提示仍使用旧名称',t=>{
  const render=permissions(t,false)
  for(const state of [{available:false},{screen:false},{}]){
    const panel=render(state)
    assert.match(panel.note,/贾维斯远控/)
    assert.doesNotMatch(panel.note,/Applications|Users|\.app/)
    assert.equal(panel.settings,undefined)
    assert.deepEqual(panel.calls,[])
  }
  const old=render({permissionOwner:'贾维斯',screen:false})
  assert.match(old.note,/检查「贾维斯」/)
  assert.doesNotMatch(old.note,/贾维斯远控/)
  assert.doesNotMatch(render({permissionOwner:'JarvisHost',input:false}).note,/贾维斯远控/)
})
