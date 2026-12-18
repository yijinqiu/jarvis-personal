import {execFile} from 'node:child_process'
import {join} from 'node:path'
import {createHash} from 'node:crypto'

// No desktop capture, filesystem frame cache or network dependency. Older
// clients, development servers and encoder failures always retain PNG support.
export function frameEncoder(root){
  if(process.platform!=='darwin'||!root?.endsWith('.app/Contents/Resources/service'))return null
  const binary=join(root,'../../Helpers/AndroidFrame')
  return png=>new Promise(resolve=>{
    const child=execFile(binary,[],{shell:false,encoding:'buffer',timeout:1600,
      env:{PATH:'/usr/bin:/bin'},maxBuffer:Math.min(png.length,2*1024*1024)},
      (err,jpeg)=>resolve(err?null:jpeg))
    child.stdin?.on('error',()=>{}).end(png)
  })
}

export async function androidFrame(png,input,encode){
  // Only clients that opt in receive an image tag or an abbreviated response.
  if(!input.compact&&input.since===undefined)return {png:png.toString('base64')}
  const tag=createHash('sha256').update(png).digest('base64url')
  if(input.since===tag)return {unchanged:true,tag}
  if(input.compact===true&&encode&&png.length>16384){
    let data
    try{data=await encode(png)}catch{}
    if(Buffer.isBuffer(data)&&data.length>4&&data.length<png.length&&
       data.readUInt16BE(0)===0xffd8&&data.readUInt16BE(data.length-2)===0xffd9)
      return {jpeg:data.toString('base64'),tag}
  }
  return {png:png.toString('base64'),tag}
}
