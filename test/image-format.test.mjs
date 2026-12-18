import assert from 'node:assert/strict';
import test from 'node:test';
import { imageType } from '../server/image-format.mjs';

const sample = value => Buffer.from(value, 'base64');
const png = sample('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+jRZkAAAAASUVORK5CYII=');
const jpeg = sample('/9j/4AAQSkZJRgABAQEAYABgAAD/2wBDAAMCAgMCAgMDAwMEAwMEBQgFBQQEBQoHBwYIDAoMDAsKCwsNDhIQDQ4RDgsLEBYQERMUFRUVDA8XGBYUGBIUFRT/wAALCAABAAEBAREA/8QAFAABAAAAAAAAAAAAAAAAAAAACf/EABQQAQAAAAAAAAAAAAAAAAAAAAD/2gAIAQEAAD8AVN//2Q==');
const gif = sample('R0lGODlhAQABAIAAAAAAAP///ywAAAAAAQABAAACAUwAOw==');
const lossy = sample('UklGRiIAAABXRUJQVlA4IBYAAAAwAQCdASoBAAEADsD+JaQAA3AAAAAA');
const lossless = sample('UklGRhoAAABXRUJQVlA4TA0AAAAvAAAAEAcQERGIiP4HAA==');
const extended = Buffer.concat([lossless.subarray(0, 12), Buffer.from('VP8X'), Buffer.from([10, 0, 0, 0]), Buffer.alloc(10), lossless.subarray(12)]);
extended.writeUInt32LE(extended.length - 8, 4);

test('按内容识别静态 PNG、JPEG、GIF 及三种 WebP 容器', () => {
  assert.equal(imageType(png), 'image/png');
  assert.equal(imageType(jpeg), 'image/jpeg');
  assert.equal(imageType(gif), 'image/gif');
  for (const webp of [lossy, lossless, extended]) assert.equal(imageType(webp), 'image/webp');
});

test('拒绝不支持的格式、截断的文件和伪造的容器长度', () => {
  for (const x of [null, 'png', {}, Buffer.from('<svg></svg>'), Buffer.from('<html>')])
    assert.throws(() => imageType(x), { status: 415 });
  for (const x of [png, jpeg, gif, lossy, lossless, extended]) {
    for (let i = 0; i < x.length; i++) assert.throws(() => imageType(x.subarray(0, i)), { status: 415 });
  }
  const badPNG = Buffer.from(png), badJPEG = Buffer.from(jpeg), badWebP = Buffer.from(lossy);
  badPNG.writeUInt32BE(0xffffffff, 33);
  badJPEG.writeUInt16BE(0, 4);
  badWebP.writeUInt32LE(0xffffffff, 16);
  for (const x of [badPNG, badJPEG, badWebP]) assert.throws(() => imageType(x), { status: 415 });
});

test('限制字节数、画布和内部帧尺寸', () => {
  const large = Buffer.from(png), tall = Buffer.from(jpeg), wide = Buffer.from(gif);
  large.writeUInt32BE(6000, 16);
  large.writeUInt32BE(4000, 20);
  assert.equal(imageType(large), 'image/png');
  large.writeUInt32BE(4001, 20);
  tall.writeUInt16BE(16385, tall.indexOf(Buffer.from([0xff, 0xc0])) + 5);
  wide.writeUInt16LE(16385, 6);
  const vp8 = Buffer.from(lossy), vp8l = Buffer.from(lossless), vp8x = Buffer.from(extended);
  vp8.writeUInt32LE(8192 * 65536 + 8192, 26);
  vp8l.writeUInt32LE(8191 * 16384 + 8191, 21);
  vp8x.writeUIntLE(16384, 24, 3);
  for (const x of [Buffer.alloc(12 * 1024 * 1024 + 1), large, tall, wide, vp8, vp8l, vp8x])
    assert.throws(() => imageType(x), { status: 413 });
  const mismatch = Buffer.from(extended);
  mismatch[24] = 1;
  assert.throws(() => imageType(mismatch), { status: 415 });
});

test('拒绝动画 GIF、APNG 及 WebP，单帧 GIF 的扩展块不计为额外帧', () => {
  const frame = gif.subarray(19, -1);
  const animatedGIF = Buffer.concat([gif.subarray(0, 19), frame, frame, gif.subarray(-1)]);
  const animatedPNG = Buffer.concat([png.subarray(0, 33), Buffer.alloc(4), Buffer.from('acTL'), Buffer.alloc(4), png.subarray(33)]);
  const animatedWebP = Buffer.from(extended);
  animatedWebP[20] = 2;
  for (const x of [animatedGIF, animatedPNG, animatedWebP])
    assert.throws(() => imageType(x), { status: 415, message: /静态图片/ });
  const comment = Buffer.from([0x21, 0xfe, 1, 0x2c, 0]);
  assert.equal(imageType(Buffer.concat([gif.subarray(0, 19), comment, gif.subarray(19)])), 'image/gif');
});
