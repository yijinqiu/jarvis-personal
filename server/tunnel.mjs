import {spawn} from 'node:child_process'
import {lstatSync,readFileSync} from 'node:fs'
import {isAbsolute,join} from 'node:path'

// This is a single-purpose forward, never a user-supplied SSH command or proxy.
// The packaged file is reused, but reject changed/extra directives before SSH
// can evaluate Include, Match exec, additional forwards or identity providers.
const fixedConfig=new Map(`
Host jarvis-relay
User jarvis-tunnel
HostKeyAlias jarvis-relay
HostKeyAlgorithms ssh-ed25519
StrictHostKeyChecking yes
GlobalKnownHostsFile /dev/null
UpdateHostKeys no
VerifyHostKeyDNS no
IdentityAgent none
IdentitiesOnly yes
PreferredAuthentications publickey
PasswordAuthentication no
KbdInteractiveAuthentication no
NumberOfPasswordPrompts 1
ForwardAgent no
ForwardX11 no
RequestTTY no
PermitLocalCommand no
ControlMaster no
ControlPath none
ProxyCommand none
ProxyJump none
Tunnel no
EscapeChar none
ExitOnForwardFailure yes
ConnectTimeout 10
ConnectionAttempts 1
ServerAliveInterval 15
ServerAliveCountMax 3
TCPKeepAlive no
LogLevel ERROR
RemoteForward 127.0.0.1:14784 127.0.0.1:47834
`.trim().split('\n').map(line=>{
  const [key,...value]=line.toLowerCase().split(/\s+/)
  return [key,value.join(' ')]
}))

function validConfig(text){
  if(typeof text!=='string'||text.length>16384)return false
  const seen=new Set()
  for(const line of text.split(/\r?\n/)){
    const clean=line.split('#',1)[0].trim().toLowerCase()
    if(!clean)continue
    const [key,...value]=clean.split(/\s+/)
    if(seen.has(key)||fixedConfig.get(key)!==value.join(' '))return false
    // All settings must apply only to this host, never to an earlier block.
    if(!seen.size&&key!=='host')return false
    seen.add(key)
  }
  return seen.size===fixedConfig.size
}

const defaults={
  spawn,lstat:lstatSync,readFile:readFileSync,
  uid:()=>process.getuid?.(),now:()=>Date.now(),
  setTimeout,clearTimeout,lifecycle:process
}
const configError=()=>Object.assign(new Error('中继配置尚未就绪，请在 Mac 完成专用密钥和主机校验配置。'),{status:503})

/**
 * Explicit user start only; construction does not read keys or launch anything.
 * start()/stop() return promises; stop waits for the owned SSH child to close.
 * The caller must open the non-admin 127.0.0.1:47834 listener before start(), and
 * stop() when that listener closes or the App exits. No daemon/autostart is added.
 *
 * phase: unconfigured, idle, connecting, forwarding, retrying, stopping, failed,
 *        verification-failed, authentication-failed.
 * forwarding means OpenSSH acknowledged the exact remote bind. It does NOT
 * verify public HTTPS, nginx, the final destination or an end-to-end session.
 * Configuration presence is not proof that a key will authenticate.
 *
 * The second argument is dependency injection for offline tests only.
 */
export class Tunnel {
  #io; #config; #directory; #key; #known; #child=null
  #probe; #health=null; #lastVerifiedAt=null; #nextRetryAt=null; #issue=null
  #lostAt=null; #recoveredAt=null
  #wanted=false; #epoch=0; #phase='idle'; #retry=null; #failures=0; #watching=false
  constructor({state,root,probe},dependencies={}){
    if(typeof state!=='string'||typeof root!=='string'||!isAbsolute(state)||!isAbsolute(root)||
       /[\0\r\n"\\%$]/.test(state+root))throw new TypeError('中继需要不含 SSH 展开字符的绝对路径。')
    this.#io={...defaults,...dependencies}
    this.#probe=probe
    this.#directory=join(state,'relay')
    this.#key=join(this.#directory,'id_ed25519')
    this.#known=join(this.#directory,'known_hosts')
    this.#config=join(root,'relay','ssh-client.conf')
  }
  #configured(){
    try{
      const uid=this.#io.uid(),dir=this.#io.lstat(this.#directory)
      if(!Number.isInteger(uid)||!dir.isDirectory()||dir.isSymbolicLink()||dir.uid!==uid||(dir.mode&0o777)!==0o700)return false
      for(const path of [this.#key,this.#known]){
        const file=this.#io.lstat(path),mode=file.mode&0o777
        if(!file.isFile()||file.isSymbolicLink()||file.uid!==uid||![0o400,0o600].includes(mode)||file.size<1)return false
      }
      const config=this.#io.lstat(this.#config)
      if(!config.isFile()||config.isSymbolicLink()||![uid,0].includes(config.uid)||(config.mode&0o022)||config.size>16384)return false
      // Read only the non-secret packaged config, never key or known_hosts bytes.
      return validConfig(this.#io.readFile(this.#config,'utf8'))
    }catch{return false}
  }
  status(){
    const configured=this.#configured()
    const phase=!configured&&!this.#child&&!this.#wanted?'unconfigured':this.#phase
    if(!this.#probe)return {configured,phase}
    return {configured,phase,health:this.#health,lastVerifiedAt:this.#lastVerifiedAt,
      nextRetryAt:this.#nextRetryAt,issue:this.#issue,lostAt:this.#lostAt,recoveredAt:this.#recoveredAt}
  }
  async start(){
    if(!this.#configured())throw configError()
    if(this.#wanted)return this.status()
    this.#wanted=true
    const epoch=++this.#epoch
    this.#health=this.#lastVerifiedAt=this.#issue=this.#lostAt=this.#recoveredAt=null
    this.#failures=0
    this.#cancelRetry()
    this.#watchExit()
    // A rapid off/on never overlaps SSH children or reuses a dying connection.
    if(this.#child)await this.#child.done
    if(this.#wanted&&this.#epoch===epoch)this.#launch(epoch)
    return this.status()
  }
  async stop(){
    this.#wanted=false;this.#epoch++
    this.#cancelRetry()
    const child=this.#child
    if(child){
      this.#phase='stopping'
      this.#terminate(child)
      await child.done
    }
    if(!this.#wanted){this.#phase='idle';this.#unwatchExit()}
    return this.status()
  }
  #watchExit(){
    if(!this.#watching){this.#io.lifecycle.once('exit',this.#onExit);this.#watching=true}
  }
  #unwatchExit(){
    this.#io.lifecycle.removeListener('exit',this.#onExit);this.#watching=false
  }
  #onExit=()=>{
    this.#wanted=false;this.#epoch++;this.#cancelRetry()
    const child=this.#child
    if(child){
      this.#clear(child.connectTimer);this.#clear(child.killTimer)
      // process 'exit' cannot wait for timers. Kill only our own non-daemon child.
      try{child.process?.kill('SIGKILL')}catch{}
    }
  }
  #timer(fn,ms){const timer=this.#io.setTimeout(fn,ms);timer.unref?.();return timer}
  #clear(timer){if(timer!==null&&timer!==undefined)this.#io.clearTimeout(timer)}
  #cancelRetry(){this.#clear(this.#retry);this.#retry=null;this.#nextRetryAt=null}
  #lost(issue){
    if(this.#lostAt===null||this.#recoveredAt!==null)this.#lostAt=this.#io.now()
    this.#recoveredAt=null
    this.#issue=issue
  }
  async #check(record){
    if(!this.#probe||!this.#active(record))return
    record.check=new AbortController()
    let result
    try{result=await this.#probe(record.check.signal)}catch{result='unreachable'}
    if(!this.#active(record))return
    record.check=null
    this.#health=result
    if(result==='ok'){
      this.#lastVerifiedAt=this.#io.now()
      if(this.#lostAt!==null)this.#recoveredAt??=this.#lastVerifiedAt
      this.#issue=null
    }else if(result!=='limited')this.#lost(result)
    // A TLS failure on this Mac is not proof that other clients lost access.
    // Never tear down an active tunnel just because a probe failed.
    record.checkTimer=this.#timer(()=>this.#check(record),result==='ok'||result==='limited'?30000:10000)
  }
  #active(record){
    return this.#wanted&&this.#child===record&&record.epoch===this.#epoch&&!record.closed&&!record.stopping
  }
  #cancelCheck(record){
    this.#clear(record.checkTimer)
    record.check?.abort()
    this.#health=null
  }
  #spawnFailure(record,error){
    if(!this.#active(record))return
    if(['EAGAIN','EMFILE','ENFILE','ENOMEM'].includes(error?.code)){
      record.issue='resources'
    }else{
      this.#wanted=false;this.#phase='failed'
    }
    if(!record.process?.pid)this.#finished(record)
    else this.#terminate(record)
  }
  #launch(epoch){
    if(!this.#wanted||epoch!==this.#epoch||this.#child)return
    if(!this.#configured()){
      this.#wanted=false;this.#phase='unconfigured';this.#unwatchExit();return
    }
    this.#phase='connecting'
    const record={epoch,process:null,closed:false,stopping:false,buffer:'',confirmedAt:null,connectTimer:null,killTimer:null}
    record.done=new Promise(resolve=>{record.resolve=resolve})
    this.#child=record
    try{
      record.process=this.#io.spawn('/usr/bin/ssh',[
        '-F',this.#config,'-n','-N','-T','-p','22',
        '-o','HostName=relay.example.com','-o','User=jarvis-tunnel',
        '-o',`UserKnownHostsFile="${this.#known}"`,'-i',this.#key,
        '-o','BatchMode=yes','-o','ForkAfterAuthentication=no','-o','ControlPersist=no',
        // Capture diagnostic acknowledgements privately; never store/display raw
        // stderr (it may contain file paths, key fingerprints or server banners).
        '-o','LogLevel=DEBUG1','jarvis-relay'
      ],{stdio:['ignore','ignore','pipe'],shell:false,detached:false,
        env:{PATH:'/usr/bin:/bin:/usr/sbin:/sbin',LANG:'C',LC_ALL:'C',SSH_ASKPASS_REQUIRE:'never'}})
      record.process.stderr?.on('data',data=>this.#diagnostic(record,data))
      record.process.once('error',error=>this.#spawnFailure(record,error))
      record.process.once('close',()=>this.#finished(record))
      record.connectTimer=this.#timer(()=>{
        if(this.#child!==record||record.closed||record.stopping)return
        record.issue='timeout';this.#phase='retrying';this.#terminate(record)
      },30000)
    }catch(error){this.#spawnFailure(record,error)}
  }
  #diagnostic(record,data){
    if(this.#child!==record||record.closed||record.stopping||record.epoch!==this.#epoch)return
    record.buffer=(record.buffer+data.toString()).slice(-8192)
    let end
    while((end=record.buffer.indexOf('\n'))!==-1){
      const line=record.buffer.slice(0,end).trim();record.buffer=record.buffer.slice(end+1)
      if(/REMOTE HOST IDENTIFICATION HAS CHANGED|Host key verification failed|No ED25519 host key is known/.test(line)){
        this.#wanted=false;this.#phase='verification-failed';this.#terminate(record);return
      }
      if(/^Permission denied \(|^.*: Permission denied \(publickey|^Load key .*: (invalid format|error in libcrypto)/.test(line)){
        this.#wanted=false;this.#phase='authentication-failed';this.#terminate(record);return
      }
      if(/remote port forwarding failed|remote forward failure for:/i.test(line))record.issue='bind'
      else if(/could not resolve hostname/i.test(line))record.issue='dns'
      else if(/timed out|timeout, server|server .*not responding/i.test(line))record.issue='timeout'
      else if(/connection reset|connection refused|no route to host|network is unreachable|broken pipe/i.test(line))record.issue='network'
      // A stable process, TCP connection or authentication message alone does
      // not prove the remote bind succeeded. Unknown SSH output stays connecting.
      if(/^debug1: remote forward success for: listen \[?127\.0\.0\.1\]?:14784, connect \[?127\.0\.0\.1\]?:47834$/.test(line)){
        if(record.confirmedAt!==null)continue
        record.confirmedAt=this.#io.now();this.#clear(record.connectTimer);record.connectTimer=null
        this.#phase='forwarding'
        if(this.#probe){this.#health='checking';void this.#check(record)}
      }
    }
  }
  #terminate(record){
    if(record.closed||record.stopping)return
    record.stopping=true;record.buffer=''
    this.#cancelCheck(record)
    this.#clear(record.connectTimer);record.connectTimer=null
    record.killTimer=this.#timer(()=>{
      if(!record.closed)try{record.process?.kill('SIGKILL')}catch{}
    },1500)
    try{record.process?.kill('SIGTERM')}catch{}
  }
  #finished(record){
    if(record.closed)return
    record.closed=true;record.buffer=''
    this.#cancelCheck(record)
    this.#clear(record.connectTimer);this.#clear(record.killTimer)
    if(this.#child===record)this.#child=null
    record.resolve()
    if(!this.#wanted){this.#unwatchExit();return}
    if(record.epoch!==this.#epoch)return
    this.#lost(record.issue||'disconnected')
    if(record.confirmedAt!==null&&this.#io.now()-record.confirmedAt>=60000)this.#failures=0
    const delay=Math.min(15000,1000*2**Math.min(this.#failures++,4))
    this.#phase='retrying'
    this.#nextRetryAt=this.#io.now()+delay
    this.#retry=this.#timer(()=>{this.#retry=null;this.#nextRetryAt=null;this.#launch(record.epoch)},delay)
  }
}
