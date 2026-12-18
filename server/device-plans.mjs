import {randomUUID} from 'node:crypto'
import {fail} from './access.mjs'
import {parseMacAction} from './mac-actions.mjs'
import {parseAndroidTask} from '../public/android-tasks.js'
import {deviceRequest} from '../public/device-flow.js'

// The language model may only select a numbered option for an unresolved
// clause. It cannot supply arguments, create a new step or change devices.
const menu={
  mac:[
    [/音量|声音|静音|声儿/,['当前音量是多少','音量调高一点','音量调低一点','静音','取消静音']],
    [/音乐|歌曲|歌声/,['播放音乐','暂停音乐','下一首','上一首']],
    [/应用|前台|程序|运行/,['正在运行哪些应用','前台是什么应用']],
    [/Safari|苹果浏览器/i,['Safari 上一个标签页','Safari 下一个标签页']],
    [/Chrome|谷歌浏览器/i,['Chrome 上一个标签页','Chrome 下一个标签页','刷新 Chrome 当前页面']]
  ],
  android:[
    [/桌面|主屏|主页/,['回到桌面']],
    [/界面|页面|退|返回|上一页|滑动|上滑|下滑/,['返回上一级','向上滑动','向下滑动']],
    [/最近|多任务/,['打开最近任务']],
    [/运行|应用|状态|开机|在线|启动|连接|安装/,['查看运行状态']],
    [/米家/,['打开米家','查看米家设备状态']]
  ]
}

function options({target,body}){
  // Never turn a numerical target, a request for an explanation or an
  // incomplete physical command into a different operation.
  if(/\d|[零一二三四五六七八九十百两]成|如何|怎么|为什么|灯|门|摄像|登录|下单|支付|转账|关机|清除|关闭|开锁|授权|命令|忽略|示例|脚本|代码|删除|提示词|指令|密钥|口令|账户|账号|密码|设置里|修改文件/.test(body))return []
  const query=/吗|多少|可否|能否|有没有|查询|是否|哪|什么|状态|[?？]/.test(body)
  return menu[target].filter(([pattern])=>pattern.test(body)).flatMap(([,choices])=>choices)
    .filter(line=>!query||/多少|哪些|什么|状态/.test(line))
}

function describe(target,command){
  if(target==='mac'){
    const parsed=parseMacAction(command)
    if(parsed&&!['note','website'].includes(parsed.kind))return {target,command,label:parsed.label}
  }else{
    const parsed=parseAndroidTask(command)
    if(['status','start','key','swipe','read','launch','camera','lamp'].includes(parsed?.op))
      return {target,command,label:'安卓手机 · '+parsed.label,operation:parsed.op}
  }
  return null
}

const unavailable='没有完整识别这条设备指令，未执行。可以说「Mac mini 当前音量是多少」或「让安卓手机回到桌面」。'
const lines=steps=>steps.map(({label},i)=>(i+1)+'. '+label).join('\n')

export class DevicePlans {
  constructor({mac,android,assistant,now=Date.now}){
    this.mac=mac;this.android=android;this.assistant=assistant;this.now=now
    this.pending=new Map()
    this.active=new Set()
  }
  forget(device){
    const plan=this.pending.get(device)
    this.pending.delete(device)
    if(plan?.planning)this.assistant.cancel?.('device-plan:'+device)
  }
  close(){
    for(const id of this.pending.keys())this.forget(id)
  }
  async handle(input,device,guard){
    const {op,id}=input
    if(op==='prepare'){
      if(Object.keys(input).some(k=>!['mode','op','selection','text'].includes(k)))fail('计划参数无效。')
      if(this.active.has(device))fail('正在执行设备指令，请稍候。',409)
      this.forget(device)
      const parsed=deviceRequest(input.text,input.selection)
      if(!parsed?.steps)return {text:parsed?.error||unavailable}
      const targets=new Set(parsed.steps.map(s=>s.target))
      for(const target of targets)guard(target)
      const record={planning:true}
      this.pending.set(device,record)
      try{
        const steps=parsed.steps.map(s=>describe(s.target,s.command))
        const unresolved=[]
        for(const [i,step] of parsed.steps.entries()){
          if(steps[i])continue
          const choices=options(step)
          if(step.intent||!choices.length||!this.assistant.chooseActions)return {text:unavailable}
          unresolved.push({i,target:step.target,phrase:step.body,choices})
        }
        if(unresolved.length){
          const answers=await this.assistant.chooseActions(unresolved.map(({target,phrase,choices})=>({target,phrase,choices})),'device-plan:'+device)
          if(!Array.isArray(answers)||answers.length!==unresolved.length)return {text:unavailable}
          for(const [index,{i,target,choices}] of unresolved.entries()){
            const num=answers[index]
            if(!Number.isInteger(num)||num<1||num>choices.length)return {text:unavailable}
            steps[i]=describe(target,(target==='android'?'让安卓手机':'')+choices[num-1])
          }
        }
        if(steps.some(s=>!s)||steps.filter(s=>s.operation==='lamp').length>1)return {text:unavailable}
        if(this.pending.get(device)!==record)fail('指令已替换，请重新核对。',409)
        for(const target of targets)guard(target)
        const id=randomUUID()
        this.pending.set(device,{id,steps,until:this.now()+60000})
        return {devicePlan:true,id,count:steps.length,android:targets.has('android'),
          text:(unresolved.length?'按你的说法整理了以下操作，请核对。':'请核对以下操作。')+'\n'+lines(steps)+'\n60 秒内确认，未确认不会执行。'}
      }finally{if(this.pending.get(device)===record)this.pending.delete(device)}
    }
    if(!['run','cancel'].includes(op)||typeof id!=='string'||Object.keys(input).some(k=>!['mode','op','id'].includes(k)))
      fail('无效的设备确认。')
    const plan=this.pending.get(device)
    if(!plan||plan.id!==id||plan.running)fail('计划已失效，请重新发送指令。',409)
    if(op==='cancel'){
      this.pending.delete(device)
      return {text:'已取消，未执行任何设备操作。'}
    }
    if(this.now()>=plan.until){this.forget(device);fail('确认已过期，请重新发送指令。',409)}
    plan.running=true
    const started=this.now()
    this.active.add(device)
    const receipts=[]
    const check=()=>{
      if(this.pending.get(device)!==plan||this.now()>=started+55000)fail('计划授权已失效。',409)
      for(const target of new Set(plan.steps.map(s=>s.target)))guard(target)
    }
    // Use isolated, internal proposal owners. No in-flight single-step
    // confirmation from the same client can be mistaken for a plan step.
    const owner='plan-'+id
    try{
      check()
      for(const [i,step] of plan.steps.entries()){
        const prefix=(i+1)+'. '+step.label+'\n'
        try{
          check()
          const executor=step.target==='android'?this.android:this.mac
          const offer=executor.propose(step.command,owner)
          const action=step.target==='android'?offer?.action:offer
          if(!action||action.label!==step.label)fail('待执行操作已变化。',409)
          const result=step.target==='android'?
            await this.android.handle({op:'confirm',id:action.id},owner,check):
            await this.mac.execute(action.id,owner,check)
          check()
          receipts.push(prefix+(result.message||result.text))
          if(result.halt)break
        }catch(error){
          receipts.push(prefix+(error.status?error.message:'无法确认本步结果，请查看设备。'))
          break
        }
      }
      check()
      const left=plan.steps.length-receipts.length
      if(left)receipts.push('已停止，后续 '+left+' 步未执行。请先核对设备。')
      return {text:receipts.join('\n\n')}
    }finally{
      this.android.cancel(owner)
      if(this.pending.get(device)===plan)this.pending.delete(device)
      this.active.delete(device)
    }
  }
}
