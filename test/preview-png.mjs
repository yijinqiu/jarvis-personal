import {crc32,deflateSync} from 'node:zlib'
// Reproducible opaque and translucent PNGs generated in memory. No fixtures
// from the user's desktop or files, and no intermediate image writes.
export function synthetic(width,height,alpha){
  function chunk(name,data){
    const chunk=Buffer.alloc(data.length+12)
    chunk.writeUInt32BE(data.length);chunk.write(name,4)
    data.copy(chunk,8)
    chunk.writeUInt32BE(crc32(chunk.subarray(4,-4)),chunk.length-4)
    return chunk
  }
  const header=Buffer.alloc(13)
  header.writeUInt32BE(width);header.writeUInt32BE(height,4)
  header[8]=8;header[9]=alpha===undefined?0:6
  const raster=Buffer.alloc(height*(1+width*(alpha===undefined?1:4)))
  let n=0,random=349
  for(let y=0;y<height;y++){
    n++ // No PNG filter on this scanline.
    for(let x=0;x<width;x++){
      random=(Math.imul(random,1664525)+1013904223)>>>0
      raster[n++]=(x>>4)+(y>>3)+(random>>>26)
      if(alpha!==undefined){raster[n++]=x>>3;raster[n++]=y>>3;raster[n++]=alpha}
    }
  }
  return Buffer.concat([Buffer.from('89504e470d0a1a0a','hex'),chunk('IHDR',header),
    chunk('IDAT',deflateSync(raster,{level:1})),chunk('IEND',Buffer.alloc(0))])
}
