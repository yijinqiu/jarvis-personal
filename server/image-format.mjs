// Inspect the container and bound decoded dimensions before handing the bytes
// to the browser. No image decoder, filesystem, or client-supplied MIME type.
function fail(status, message) { throw Object.assign(new Error(message), { status }); }
function invalid() { fail(415, '仅支持完整的 PNG、JPEG、WebP 或 GIF 图片'); }
function animated() { fail(415, '为节省设备内存，会话仅预览静态图片'); }
function dimensions(w, h) {
  if (!w || !h) invalid();
  if (w > 16384 || h > 16384 || w * h > 24_000_000)
    fail(413, '图片超过 2400 万像素或单边超过 16384 像素');
}

const pngHeader = Buffer.from('89504e470d0a1a0a0000000d49484452', 'hex');
const pngDepths = [[1, 2, 4, 8, 16], null, [8, 16], [1, 2, 4, 8], [8, 16], null, [8, 16]];
function png(b) {
  if (b.length < 33) invalid();
  dimensions(b.readUInt32BE(16), b.readUInt32BE(20));
  if (!pngDepths[b[25]]?.includes(b[24]) || b[26] || b[27] || b[28] > 1) invalid();
  let data = false;
  for (let p = 33; p + 12 <= b.length;) {
    const n = b.readUInt32BE(p), type = b.toString('latin1', p + 4, p + 8);
    p += n + 12; // Length, chunk type, data and CRC
    if (p > b.length || type === 'IHDR') invalid();
    if (type === 'acTL' || type === 'fcTL' || type === 'fdAT') animated();
    if (type === 'IDAT' && n) data = true;
    if (type === 'IEND') {
      if (n || !data || p !== b.length) invalid();
      return 'image/png';
    }
  }
  invalid();
}

function jpeg(b) {
  let frame = false, scan = false;
  for (let p = 2; p < b.length;) {
    if (b[p] !== 0xff) invalid();
    while (b[p] === 0xff) p++;
    const marker = b[p++];
    if (marker === 0xd9 && scan && p === b.length) return 'image/jpeg';
    if (marker === 0 || (marker >= 0xd0 && marker <= 0xd9) || p + 2 > b.length) invalid();
    const n = b.readUInt16BE(p);
    if (n < 2 || p + n > b.length) invalid();
    if (marker >= 0xc0 && marker <= 0xcf && ![0xc4, 0xc8, 0xcc].includes(marker)) {
      if (frame || n < 11 || n !== 8 + 3 * b[p + 7]) invalid();
      dimensions(b.readUInt16BE(p + 5), b.readUInt16BE(p + 3));
      frame = true;
    }
    if (marker === 0xda && (!frame || n < 8 || n !== 6 + 2 * b[p + 2])) invalid();
    p += n;
    if (marker === 0xda) {
      // Skip entropy data up to the next marker, including escaped bytes
      // and restart markers. Progressive images can have several scans.
      scan = true;
      const start = p;
      while (p < b.length) {
        if (b[p] !== 0xff) { p++; continue; }
        if (b[p + 1] !== 0 && !(b[p + 1] >= 0xd0 && b[p + 1] <= 0xd7)) break;
        p += 2;
      }
      if (p === start) invalid();
    }
  }
  invalid();
}

function webp(b) {
  if (b.readUInt32LE(4) !== b.length - 8) invalid();
  let canvasW, canvasH, frame = false, p = 12;
  while (p + 8 <= b.length) {
    const type = b.toString('latin1', p, p + 4), n = b.readUInt32LE(p + 4);
    p += 8;
    if (p + n > b.length) invalid();
    if (type === 'ANIM' || type === 'ANMF') animated();
    if (type === 'VP8X') {
      if (p !== 20 || n !== 10) invalid();
      if (b[p] & 2) animated();
      canvasW = b.readUIntLE(p + 4, 3) + 1;
      canvasH = b.readUIntLE(p + 7, 3) + 1;
      dimensions(canvasW, canvasH);
    } else if (type === 'VP8L' || type === 'VP8 ') {
      if (frame) invalid();
      let w, h;
      if (type === 'VP8L') {
        if (n < 6 || b[p] !== 0x2f || (b[p + 4] >> 5)) invalid();
        const size = b.readUInt32LE(p + 1);
        w = (size & 0x3fff) + 1;
        h = ((size >> 14) & 0x3fff) + 1;
      } else {
        if (n < 11 || (b[p] & 1) || b.readUIntBE(p + 3, 3) !== 0x9d012a) invalid();
        w = b.readUInt16LE(p + 6) & 0x3fff;
        h = b.readUInt16LE(p + 8) & 0x3fff;
      }
      dimensions(w, h);
      if (canvasW && (w !== canvasW || h !== canvasH)) invalid();
      frame = true;
    }
    p += n + (n & 1);
  }
  if (!frame || p !== b.length) invalid();
  return 'image/webp';
}

function gif(b) {
  if (b.length < 13) invalid();
  const w = b.readUInt16LE(6), h = b.readUInt16LE(8);
  dimensions(w, h);
  const palette = flags => flags & 0x80 ? 3 * (2 << (flags & 7)) : 0;
  let frame = false, p = 13 + palette(b[10]);
  while (p < b.length) {
    const tag = b[p++];
    if (tag === 0x3b && frame && p === b.length) return 'image/gif';
    if (tag === 0x2c) {
      if (frame) animated();
      if (p + 9 > b.length) invalid();
      const fw = b.readUInt16LE(p + 4), fh = b.readUInt16LE(p + 6);
      dimensions(fw, fh);
      if (fw + b.readUInt16LE(p) > w || fh + b.readUInt16LE(p + 2) > h) invalid();
      p += 9 + palette(b[p + 8]);
      if (b[p] < 2 || b[p] > 8 || !b[p + 1]) invalid();
      frame = true;
    } else if (tag !== 0x21) invalid();
    p++; // LZW code size or extension label
    while (b[p]) p += b[p] + 1; // Skip data sub-blocks, not compressed pixels.
    p++;
  }
  invalid();
}

export function imageType(bytes) {
  if (!Buffer.isBuffer(bytes)) invalid();
  if (bytes.length > 12 * 1024 * 1024) fail(413, '会话图片预览限 12 MB');
  if (bytes.subarray(0, 16).equals(pngHeader)) return png(bytes);
  if (bytes[0] === 0xff && bytes[1] === 0xd8) return jpeg(bytes);
  const magic = bytes.toString('latin1', 0, 6);
  if (magic === 'GIF87a' || magic === 'GIF89a') return gif(bytes);
  if (magic.startsWith('RIFF') && bytes.toString('latin1', 8, 12) === 'WEBP') return webp(bytes);
  invalid();
}
