import {spawn} from 'node:child_process'
import {existsSync} from 'node:fs'
import {homedir} from 'node:os'
import {join} from 'node:path'
import {createInterface} from 'node:readline'
import {fail} from './access.mjs'

// A single model stays warm between utterances. Do not retain audio, results or logs.
export class Speech {
  get available(){return existsSync(join(homedir(),'.cache/whisper/small.pt'))&&existsSync('/usr/bin/python3')}
  async recognize(pcm){
    if(!Buffer.isBuffer(pcm)||!pcm.length||pcm.length%2||pcm.length>46*32000)fail('请录制 45 秒以内的语音')
    if(!this.available)fail('Mac 缺少本地 Whisper 模型，请暂用键盘听写。',503)
    if(this.pending)fail('另一段语音正在转写，请稍候。',429)
    clearTimeout(this.idle)
    if(!this.worker){
      const child=this.worker=spawn('/usr/bin/python3',['-B','-u',join(import.meta.dirname,'recognize.py')],{
        cwd:import.meta.dirname,stdio:['pipe','pipe','ignore'],
        env:{HOME:homedir(),PATH:'/usr/bin:/bin:/usr/sbin',PYTHONUTF8:'1',OMP_NUM_THREADS:'4'}
      })
      const stop=()=>{if(this.worker===child)this.close()}
      child.once('error',stop);child.once('exit',stop);child.stdin.on('error',stop)
      createInterface({input:child.stdout}).on('line',line=>{
        if(this.worker!==child||!this.pending)return
        let obj
        try{obj=JSON.parse(line)}catch{return stop()}
        if(typeof obj.text!=='string')return stop()
        const request=this.pending
        clearTimeout(request.timer);this.pending=null
        request.resolve({text:obj.text.slice(0,3000)})
        this.idle=setTimeout(()=>this.close(),180000);this.idle.unref()
      })
    }
    return new Promise((resolve,reject)=>{
      this.pending={resolve,reject,timer:setTimeout(()=>this.close(),40000)}
      const header=Buffer.alloc(4);header.writeUInt32BE(pcm.length)
      this.worker.stdin.write(header);this.worker.stdin.write(pcm)
    })
  }
  close(){
    clearTimeout(this.idle)
    if(this.pending){
      clearTimeout(this.pending.timer)
      this.pending.reject(new Error('Mac 语音识别失败，请检查 Python 和 Whisper，或用键盘听写。'))
      this.pending=null
    }
    this.worker?.kill();this.worker=null
  }
}
