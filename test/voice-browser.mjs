// Optional real-DOM interaction test. All speech and media APIs are mocked;
// this test never opens a microphone or contacts an ASR/model service.
import { createServer } from 'node:http';
import { readFile } from 'node:fs/promises';
import { createRequire } from 'node:module';
import { strict as assert } from 'node:assert';
import { once } from 'node:events';
const { chromium } = createRequire(import.meta.url)(process.env.PLAYWRIGHT_MODULE || 'playwright-core');
const fixture = `<!doctype html><html lang="zh-CN"><meta charset="utf-8"><link rel="stylesheet" href="/voice.css">
<body style="padding:100px;max-width:700px;background:#111625;color:white"><textarea id="draft"></textarea><button id="hold">按住说话</button><div id="feedback"></div>
<script type="module">
class Speech { constructor(){window.rec=this}start(){this.onstart?.()}stop(){this.onend?.()}abort(){this.onend?.()} }
window.SpeechRecognition=Speech;
Object.defineProperty(navigator,'mediaDevices',{value:{getUserMedia(){throw Error('Must not open a microphone')}}});
const {bindVoice}=await import('/voice.js');
window.binding=bindVoice({button:document.querySelector('#hold'),field:document.querySelector('#draft'),feedback:document.querySelector('#feedback'),summarize:async raw=>'整理：'+raw});
window.ready=true;
</script></body></html>`;
const server = createServer(async (req, res) => {
  if (req.url === '/') { res.setHeader('Content-Type', 'text/html'); res.end(fixture); return; }
  if (['/voice.js', '/voice.css'].includes(req.url)) {
    res.setHeader('Content-Type', req.url.endsWith('.js') ? 'text/javascript' : 'text/css');
    res.end(await readFile(new URL('../public' + req.url, import.meta.url))); return;
  }
  res.writeHead(404); res.end();
});
let browser;
try {
  server.listen(0, '127.0.0.1'); await once(server, 'listening');
  browser = await chromium.launch({ channel: 'chrome', headless: true });
  const page = await browser.newPage({ viewport: { width: 900, height: 700 } });
  const errors = []; page.on('pageerror', e => errors.push(e.message));
  await page.goto(`http://127.0.0.1:${server.address().port}`); await page.waitForFunction(() => window.ready);
  const box = await page.locator('#hold').boundingBox(), x = box.x + box.width / 2, y = box.y + box.height / 2;
  await page.mouse.move(x, y); await page.mouse.down();
  await page.waitForFunction(() => binding.state === 'listening');
  await page.evaluate(() => rec.onresult({ results: [[{ transcript: '检查今天的项目' }]] }));
  assert.equal(await page.locator('#draft').inputValue(), '');
  await page.mouse.up(); await page.waitForFunction(() => binding.state === 'review');
  assert.equal(await page.locator('#draft').inputValue(), '整理：检查今天的项目');
  await page.getByRole('button', { name: '使用原文', exact: true }).click();
  assert.equal(await page.locator('#draft').inputValue(), '检查今天的项目');
  await page.getByRole('button', { name: '使用整理稿', exact: true }).click();
  assert.equal(await page.locator('#draft').inputValue(), '整理：检查今天的项目');
  await page.getByRole('button', { name: '使用原文', exact: true }).click();
  await page.mouse.move(x, y); await page.mouse.down(); await page.waitForFunction(() => binding.state === 'listening');
  await page.mouse.move(x, y - 90); await page.mouse.up();
  assert.equal(await page.evaluate(() => binding.state), 'idle');
  assert.equal(await page.locator('#draft').inputValue(), '检查今天的项目');
  await page.locator('#hold').focus(); await page.keyboard.down('Space');
  await page.waitForFunction(() => binding.state === 'listening');
  await page.keyboard.press('Escape'); await page.keyboard.up('Space');
  assert.equal(await page.evaluate(() => binding.state), 'idle');
  assert.deepEqual(errors, []);
  console.log('Voice real-DOM checks passed: hold/release, interim, draft-only, restore, swipe cancel, keyboard cancel; microphone never opened.');
} finally { await browser?.close(); server.close(); }
