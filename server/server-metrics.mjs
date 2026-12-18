import {createPublicKey,verify} from 'node:crypto'
import {closeSync,constants,fstatSync,lstatSync,openSync,readFileSync} from 'node:fs'
import {join} from 'node:path'

const utf8=new TextDecoder('utf-8',{fatal:true})
const bytes=n=>Number.isSafeInteger(n)&&n>=0

// Check the opened file on every report so a removed or rotated key takes
// effect immediately. Only the collector holds the signing key.
function authentic(directory,raw,signature){
  if(!lstatSync(directory).isDirectory())return false
  const fd=openSync(join(directory,'metrics.pub'),constants.O_RDONLY|constants.O_NOFOLLOW|constants.O_NONBLOCK)
  try{
    const file=fstatSync(fd)
    if(!file.isFile()||file.nlink!==1||file.uid!==process.getuid()||
       ![0o400,0o600].includes(file.mode&0o7777)||file.size>4096)return false
    const pem=readFileSync(fd,'utf8').trim()
    // createPublicKey alone would also accept a private key or certificate.
    if(!/^-----BEGIN PUBLIC KEY-----\r?\n[A-Za-z0-9+/\r\n]+={0,2}\r?\n-----END PUBLIC KEY-----$/.test(pem))return false
    const key=createPublicKey({key:pem,format:'pem',type:'spki'})
    return key.asymmetricKeyType==='ed25519'&&verify(null,raw,key,Buffer.from(signature,'hex'))
  }finally{closeSync(fd)}
}

function usage(value){
  if(!value||!bytes(value.used)||!bytes(value.total)||!value.total||value.used>value.total)return null
  return {used:value.used,total:value.total}
}

function siteName(name){
  // Accept display labels, domains and public paths, not credentials, control
  // characters, path traversal or local filesystem locations.
  return typeof name==='string'&&name.trim()!==''&&Array.from(name).length<=80&&
    !/[\p{C}\p{Zl}\p{Zp}<>@\\]/u.test(name)&&
    !/(?:^|\/)\.\.(?:\/|$)|(?:^|\s)(?:[a-z]:|~|\/(?:etc|usr|users|home|var|srv|opt|root|tmp|private|www|mnt))\/\S/i.test(name)
}

function sanitize({at,diskAt,cpu,memory,disk,sites},latest){
  if(!Number.isSafeInteger(at)||Math.abs(Date.now()-at)>90_000||latest&&at<=latest.at||
     diskAt!==null&&(!bytes(diskAt)||diskAt>at)||
     cpu!==null&&(!Number.isFinite(cpu)||cpu<0||cpu>100)||
     !Array.isArray(sites)||sites.length>80)return null
  const ram=usage(memory),drive=usage(disk)
  if(!ram||!drive)return null
  const rows=[]
  for(const {name,storage,memory,shared,partial} of sites){
    if(!siteName(name)||storage!==null&&!bytes(storage)||memory!==null&&!bytes(memory)||
       typeof shared!=='boolean'||partial!==undefined&&typeof partial!=='boolean')return null
    const row={name:name.trim(),storage,memory,shared}
    if(partial!==undefined)row.partial=partial
    rows.push(row)
  }
  return {at,diskAt,cpu,memory:ram,disk:drive,sites:rows}
}

export class ServerMetrics{
  #directory
  #latest=null
  constructor(state){this.#directory=join(state,'relay')}

  accept(rawBuffer,signature){
    try{
      if(!Buffer.isBuffer(rawBuffer)||!rawBuffer.length||rawBuffer.length>64*1024||
         typeof signature!=='string'||!/^[0-9a-f]{128}$/.test(signature)||
         !authentic(this.#directory,rawBuffer,signature))return false
      const report=sanitize(JSON.parse(utf8.decode(rawBuffer)),this.#latest)
      if(!report)return false
      this.#latest=report
      return true
    }catch{return false}
  }

  snapshot(){return this.#latest&&structuredClone(this.#latest)}
}
