import test from 'node:test'
import assert from 'node:assert/strict'
import {execFileSync} from 'node:child_process'
import {mkdir,mkdtemp,rm} from 'node:fs/promises'
import {join} from 'node:path'
import {tmpdir} from 'node:os'
import {synthetic} from './preview-png.mjs'
import {imageType} from '../server/image-format.mjs'
import {threadPreview} from '../server/thread-preview.mjs'

test('图片预览无需服务端缓存，未打包的主机保留原图并遵守取消请求',async()=>{
  const image=Buffer.alloc(150*1024),preview=threadPreview(process.cwd())
  const result=await preview(image,'image/png')
  assert.equal(result.bytes,image)
  assert.equal(result.type,'image/png')
  await assert.rejects(preview(image,'image/png',AbortSignal.abort()),{name:'AbortError'})
})

test('Mac 图片预览限制分辨率、并发和传输量，并保留实际透明像素',
  {skip:process.platform!=='darwin'},async t=>{
    const dir=await mkdtemp(join(tmpdir(),'jarvis-preview-'))
    t.after(()=>rm(dir,{recursive:true,force:true}))
    const bundle=join(dir,'Test.app/Contents')
    const helpers=join(bundle,'Helpers')
    const root=join(bundle,'Resources/service')
    await mkdir(helpers,{recursive:true});await mkdir(root,{recursive:true})
    const packagedRoot=process.env.JARVIS_TEST_ROOT
    if(!packagedRoot?.endsWith('.app/Contents/Resources/service')){
      execFileSync('xcrun',['swiftc','-swift-version','5','-O','-module-cache-path','build/swift-cache',
        '-framework','ImageIO','-framework','CoreGraphics','native/ThreadPreview.swift','-o',join(helpers,'ThreadPreview')])
    }
    const preview=threadPreview(packagedRoot?.endsWith('.app/Contents/Resources/service')?packagedRoot:root)
    const small=synthetic(48,48)
    assert.equal((await preview(small,'image/png')).bytes,small)
    const big=synthetic(3840,2160)
    assert.equal(imageType(big),'image/png')
    const times=[]
    let encoded
    for(let i=0;i<3;i++){
      const start=performance.now()
      encoded=await preview(big,'image/png')
      times.push(Math.round(performance.now()-start))
      assert.equal(encoded.type,'image/jpeg')
      assert.equal(imageType(encoded.bytes),'image/jpeg')
      const sof=encoded.bytes.indexOf(Buffer.from([0xff,0xc0]))
      assert.ok(sof>0)
      assert.equal(encoded.bytes.readUInt16BE(sof+7),1280)
      assert.equal(encoded.bytes.readUInt16BE(sof+5),720)
      assert.ok(encoded.bytes.length<big.length/4)
    }
    t.diagnostic('3840×2160 PNG '+big.length+' bytes → 1280×720 JPEG '+encoded.bytes.length+' bytes. Helper timings (ms) '+times.join(', '))
    const rgba=synthetic(2048,1024,255)
    const translucent=synthetic(2048,1024,96)
    const a=preview(rgba,'image/png'),b=preview(translucent,'image/png')
    await assert.rejects(preview(rgba,'image/png'),{status:429})
    const [opaque,transparent]=await Promise.all([a,b])
    assert.equal(opaque.type,'image/jpeg')
    assert.equal(transparent.type,'image/png')
    assert.equal(transparent.bytes.readUInt32BE(16),1280)
    assert.ok([4,6].includes(transparent.bytes[25]))
    const stop=new AbortController()
    const inFlight=preview(big,'image/png',stop.signal)
    stop.abort()
    await assert.rejects(inFlight,{name:'AbortError'})
    const failed=Buffer.alloc(160*1024)
    assert.equal((await preview(failed,'image/png')).bytes,failed)
  })
