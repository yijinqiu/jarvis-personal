import {randomUUID} from 'node:crypto'
import {closeSync, constants, fstatSync, openSync, readFileSync, renameSync, unlinkSync, writeFileSync} from 'node:fs'
import {join} from 'node:path'

const idPattern=/^(?:light|camera|sensor|binary_sensor|switch|fan|climate|cover|vacuum|humidifier|lock|air_purifier|media_player|water_heater)\.[a-z0-9_]{1,128}$/
function validate({url,token,entities}) {
  let base
  try {base=new URL(url)} catch {throw Error('请输入 Home Assistant 的完整地址')}
  const local=['127.0.0.1','[::1]','localhost'].includes(base.hostname)
  if((base.protocol!=='https:'&&!(base.protocol==='http:'&&local))
    ||base.username||base.password||base.href!==base.origin+'/')
    throw Error('请使用 HTTPS 根地址，只有本机回环地址可用 HTTP')
  if(typeof token!=='string'||token.length>8192||!/^[A-Za-z0-9._~+/=-]+$/.test(token))
    throw Error('请输入有效的 Home Assistant 长期访问令牌')
  if(typeof entities==='string')entities=entities.split(/[\s,，]+/).filter(Boolean)
  if(!Array.isArray(entities)||!entities.length||entities.length>32
    ||entities.some(id=>typeof id!=='string'||!idPattern.test(id)))
    throw Error('请填写 1 至 32 个设备实体 ID，例如 light.living_room、camera.door')
  return {url:base.origin,token,entities:[...new Set(entities)]}
}

function load(file) {
  let fd
  try {
    fd=openSync(file,constants.O_RDONLY|constants.O_NOFOLLOW|constants.O_NONBLOCK)
    const s=fstatSync(fd)
    if(!s.isFile()||s.nlink!==1||s.uid!==process.getuid()||(s.mode&0o077)||s.size>32768)return null
    return validate(JSON.parse(readFileSync(fd,'utf8')))
  }catch{return null}
  finally{if(fd!==undefined)closeSync(fd)}
}

function persist(file,config) {
  const temp=file+'.'+randomUUID()
  try {
    if(!config){unlinkSync(file);return}
    writeFileSync(temp,JSON.stringify(config),{mode:0o600,flag:'wx'})
    renameSync(temp,file)
  }catch(e){
    if(!config&&e.code==='ENOENT')return
    if(config)try{unlinkSync(temp)}catch{}
    throw Error('无法更新本机家庭设备配置')
  }
}

const normalize=s=>s.normalize('NFKC').toLowerCase().replace(/\s+/g,'')
const lights=/^(?:灯|灯光|电灯|灯泡)$/
function intent(text) {
  if(typeof text!=='string'||text.length>134)return null
  const line=normalize(text).replace(/[。!]+$/,'').replace(/^(?:贾维斯,?)?(?:请帮我|请|帮我|麻烦帮我|帮忙)?/,'')
  const forward=line.match(/^(打开|开启|点亮|关闭|关掉|关上|熄灭|开|关)(?:一下)?(.+?)(?:吧)?$/)
  const reverse=line.match(/^(?:把|将)?(.+?)(打开|开启|点亮|关闭|关掉|关上|熄灭)(?:一下|吧)?$/)
  if(forward||reverse){
    const verb=forward?forward[1]:reverse[2]
    const target=forward?forward[2]:reverse[1]
    if(/^(?:[\p{Script=Han}a-z0-9_-]*灯(?:光|带|泡|具|条|组|[0-9]+)?|light\.[a-z0-9_]+)$/u.test(target)
      &&!/开关|不要|取消|别|如果|之后|然后|怎么|是否|吗|和|以及/.test(line)){
      return {type:'light',target:target.replace(/^(?:我家|家里)(?:的)?/,''),
        desired:['打开','开','开启','点亮'].includes(verb)?'on':'off'}
    }
  }
  if(/(?:编写|翻译|代码|帮我写|教程|原理|怎么安装|生成|脚本)/.test(line))return null
  const camera=/摄像头|摄像机|监控|camera\./.test(line)
  const light=/灯|light\./.test(line)
  const home=/米家|家庭设备|家里的?设备|智能家居|家居设备/.test(line)
  if(!camera&&!light&&!home)return null
  if(camera&&/画面|视频|截图|回放|直播/.test(line))return {unsupported:true}
  if(!/状态|查询|查看|看看|有几|哪些|在线|离线|开着|关着|亮着|亮了|开了|关了|开没开|关没关|亮不亮|没关|没开|未关|关了吗|开关|情况|在录|有没有|怎么样|有哪些|是否|忘了关/.test(line)
    &&!/^(?:米家|家庭设备|灯光|摄像头|摄像机|我家设备)$/.test(line))return null
  return {type:camera&&!light?'camera':light&&!camera?'light':'all',line}
}

const states=new Map(Object.entries({
  on:'已开启',off:'已关闭',unavailable:'不可用',unknown:'状态未知',
  streaming:'正在推流',recording:'正在录像',idle:'待机',locked:'已锁定',unlocked:'已解锁',
  open:'已打开',closed:'已关闭',playing:'正在播放',paused:'已暂停'
}))
function describe(item) {
  const status=states.get(item.state)||(/^-?\d+(\.\d+)?$/.test(item.state)
    ?item.state+item.unit:item.state||'状态未知')
  return item.name+' · '+status
}

export class House {
  #file
  #config
  #pending=new Map()
  #version=0
  #fetch
  #now
  constructor(stateDir,{fetch=globalThis.fetch,now=Date.now}={}) {
    this.#file=join(stateDir,'house.json')
    this.#config=load(this.#file)
    this.#fetch=fetch
    this.#now=now
  }
  setup(){
    const c=this.#config
    return {configured:!!c,url:c?.url||'',entities:c?[...c.entities]:[]}
  }
  async configure(input){
    const c=input?.clear===true?null:validate(input||{})
    const version=++this.#version
    if(c)await this.#states(c,c.entities,true)
    if(this.#version!==version)throw Error('配置已变化，请刷新')
    persist(this.#file,c)
    this.#config=c
    this.#pending.clear()
    return this.setup()
  }
  async #request(c,path,body){
    let response
    try{
      response=await this.#fetch(c.url+'/api/'+path,{
        method:body?'POST':'GET',redirect:'error',signal:AbortSignal.timeout(6500),
        headers:{Authorization:'Bearer '+c.token,'Content-Type':'application/json'},
        body:body?JSON.stringify(body):undefined
      })
    }catch{throw Error('无法连接 Home Assistant，请检查地址和网络')}
    if(!response.ok||response.redirected||body){
      await response.body?.cancel().catch(()=>{})
      if(response.status===401||response.status===403)throw Error('Home Assistant 拒绝访问，请检查令牌和权限')
      if(response.status===404)throw Error('找不到该设备，请检查实体 ID')
      if(!response.ok||response.redirected)throw Error('Home Assistant 请求失败，请检查地址')
      return
    }
    try{
      const chunks=[]
      let length=0
      for await(const part of response.body){
        length+=part.length
        if(length>256*1024)throw Error()
        chunks.push(part)
      }
      return JSON.parse(Buffer.concat(chunks).toString())
    }catch{throw Error('无法读取 Home Assistant 返回的状态')}
  }
  async #state(c,id){
    const raw=await this.#request(c,'states/'+id)
    if(raw?.entity_id!==id||typeof raw.state!=='string')throw Error('设备返回的状态无效')
    const clean=value=>typeof value==='string'&&!value.includes(c.token)
      ?value.replace(/[\p{Cc}\p{Cf}]/gu,'').trim().slice(0,100):''
    return {id,name:clean(raw.attributes?.friendly_name)||id,
      state:clean(raw.state)||'unknown',unit:clean(raw.attributes?.unit_of_measurement)}
  }
  async #states(c,ids,strict=false){
    const out=[]
    for(let i=0;i<ids.length;i+=6){
      const rows=await Promise.all(ids.slice(i,i+6).map(async id=>{
        try{return await this.#state(c,id)}
        catch(err){
          if(strict)throw Error(id+' · '+err.message)
          return {id,name:id,state:'状态未知（无法读取）',missing:true}
        }
      }))
      out.push(...rows)
    }
    return out
  }
  async query(text,deviceId,{allowUnmatched=false}={}){
    const request=intent(text)
    if(!request)return null
    const c=this.#config
    if(!c)return allowUnmatched?null:{text:'尚未接入可读取状态的设备。可在 iPhone 或 iPad 上打开米家查看，或运行已保存的米家场景。',needsScene:true}
    if(request.unsupported)return {text:'摄像头仅支持查询状态，不读取画面。'}
    const ids=c.entities.filter(id=>request.type==='all'||id.startsWith(request.type+'.'))
    if(!ids.length)return allowUnmatched?null:{text:'没有已授权的此类设备。'}
    const rows=await this.#states(c,ids)
    if(c!==this.#config)throw Error('设备配置已变更，请重新查询')
    if(!request.desired){
      const matches=rows.filter(row=>request.line.includes(normalize(row.name))||request.line.includes(row.id))
      const selected=matches.length?matches:rows
      if(request.type==='light'&&selected.length>1){
        const on=selected.filter(row=>row.state==='on')
        const off=selected.filter(row=>row.state==='off')
        const unknown=selected.length-on.length-off.length
        const summary=on.length?on.length+' 盏灯还亮着，分别是 '+on.map(row=>row.name).join('、')+'。':
          unknown?'已读到的灯中没有亮灯。':'已授权的 '+off.length+' 盏灯都已关闭。'
        return {text:(unknown===selected.length?'暂时无法确认灯光状态。':summary)+
          (unknown?'还有 '+unknown+' 盏状态未知。':'')+'\n'+selected.map(describe).join('\n')}
      }
      return {text:selected.map(describe).join('\n')}
    }
    if(!deviceId||typeof deviceId!=='string')throw Error('请先完成设备认证')
    if(rows.some(r=>r.missing))return {text:'部分灯具状态未知，请检查连接后再操作。'}
    const target=request.target
    const candidates=lights.test(target)?rows:rows.filter(row=>normalize(row.name)===target||row.id===target)
    if(allowUnmatched&&!candidates.length)return null
    if(candidates.length!==1)return {text:'请指定一盏已授权的灯，可用名称或实体 ID。\n'+rows.map(r=>r.name+' · '+r.id).join('\n')}
    const item=candidates[0]
    if(!['on','off'].includes(item.state)||item.state===request.desired)return {text:describe(item)}
    const label=(request.desired==='on'?'打开':'关闭')+item.name
    const id=randomUUID(),now=this.#now()
    for(const [key,a] of this.#pending)if(a.expires<=now||a.deviceId===deviceId)this.#pending.delete(key)
    this.#pending.set(id,{deviceId,item,desired:request.desired,expires:now+60000})
    return {text:describe(item)+'。请在 60 秒内确认是否'+label+'。',action:{id,label}}
  }
  async confirm(actionId,deviceId){
    const a=this.#pending.get(actionId),c=this.#config
    if(!a||a.deviceId!==deviceId)throw Error('确认请求无效，请重新下达指令')
    this.#pending.delete(actionId)
    if(!c||a.expires<=this.#now()||!c.entities.includes(a.item.id)||!a.item.id.startsWith('light.'))
      throw Error('确认已过期，请重新下达指令')
    const before=await this.#state(c,a.item.id)
    if(this.#config!==c||a.expires<=this.#now()||before.name!==a.item.name)
      throw Error('设备或确认信息已变化，请重新下达指令')
    if(before.state!==a.item.state)return {text:'设备状态发生变化，未发送指令。\n'+describe(before)}
    try{
      await this.#request(c,'services/light/'+(a.desired==='on'?'turn_on':'turn_off'),{entity_id:before.id})
    }catch{throw Error('未确认操作结果，请先查询灯具状态')}
    if(c!==this.#config)return {text:'指令已发送，设备配置已变更。'}
    const [after]=await this.#states(c,[before.id])
    if(c!==this.#config)return {text:'指令已发送，设备配置已变更。'}
    return {text:(after.state===a.desired?'已复查。':'已发送指令，暂未确认变更。')+describe(after)}
  }
}
