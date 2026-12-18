import {execFile} from 'node:child_process'
import {join} from 'node:path'
import {imageType} from './image-format.mjs'

// Only run the helper bundled with the Mac host. Keep the original for small
// files, older builds, or when re-encoding makes the image larger.
export function threadPreview(root){
  const binary=process.platform==='darwin'&&root?.endsWith('.app/Contents/Resources/service')
    ?join(root,'../../Helpers/ThreadPreview'):null
  let active=0
  return async (bytes,type,signal)=>{
    signal?.throwIfAborted()
    const original={bytes,type}
    if(!binary||bytes.length<128*1024)return original
    if(active>=2)throw Object.assign(Error('图片处理中，请稍后重试。'),{status:429})
    active++
    try{
      const result=await new Promise(resolve=>{
        const child=execFile(binary,[],{shell:false,env:{PATH:'/usr/bin:/bin'},encoding:'buffer',
          timeout:3000,killSignal:'SIGKILL',signal,maxBuffer:Math.min(bytes.length,7*1024*1024)},
          (err,output)=>resolve(err?null:output))
        child.stdin?.on('error',()=>{}).end(bytes)
      })
      signal?.throwIfAborted()
      if(!result?.length||result.length>=bytes.length)return original
      try{return {bytes:result,type:imageType(result)}}catch{return original}
    }finally{active--}
  }
}
