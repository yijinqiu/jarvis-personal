import test from 'node:test';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { bindVoice, compactDraft, pcm16 } from '../public/voice.js';

test('短句在发起设备精简，保留否定词、时间和设备名称', () => {
  assert.equal(compactDraft('嗯，帮我，帮我检查 iPad。'),'帮我检查 iPad。');
  assert.equal(compactDraft('呃，不要关客厅灯，明天 7:30 再提醒我。'),'不要关客厅灯，明天 7:30 再提醒我。');
  assert.equal(compactDraft('打开 MacBook Pro 上的 Codex。'),'打开 MacBook Pro 上的 Codex。');
});

class Element extends EventTarget {
  constructor(doc) { super(); this.ownerDocument = doc; this.children = []; this.attributes = new Map(); this.dataset = {}; this.style = {}; this.value = ''; this.textContent = ''; this.hidden = false; this.classList = { add() {}, remove() {} }; }
  append(...nodes) { this.children.push(...nodes); }
  replaceChildren(...nodes) { this.children = [...nodes]; }
  setAttribute(key, value) { this.attributes.set(key, value); }
  getAttribute(key) { return this.attributes.get(key) ?? null; }
  removeAttribute(key) { this.attributes.delete(key); }
  setSelectionRange(a, b) { this.selectionStart = a; this.selectionEnd = b; }
  focus() { this.focused = true; }
}
const emit = (target, type, values = {}) => { const e = new Event(type, { cancelable: true }); Object.assign(e, values); target.dispatchEvent(e); };
const tick = () => new Promise(resolve => setImmediate(resolve));
const defer = () => { let resolve, reject; const promise = new Promise((a, b) => { resolve = a; reject = b; }); return { promise, resolve, reject }; };
function fixture(t, { summarize = async s => `整理：${s}`, transcribe, native, microphone } = {}) {
  const win = new EventTarget(), doc = new EventTarget();
  win.Event = Event; win.crypto = { randomUUID }; win.isSecureContext = true; win.navigator = {};
  doc.defaultView = win; doc.createElement = () => new Element(doc);
  const button = new Element(doc), field = new Element(doc), feedback = new Element(doc), messages = [], speech = [], audio = [], tracks = [];
  field.setSelectionRange(0, 0);
  class Speech {
    constructor() { speech.push(this); }
    start() { queueMicrotask(() => this.onstart?.()); }
    stop() { this.onend?.(); }
    abort() { this.aborted = true; this.onend?.(); }
    result(text) { this.onresult({ results: [[{ transcript: text }]] }); }
  }
  win.SpeechRecognition = Speech;
  class Audio {
    constructor() { this.sampleRate = 48000; this.destination = {}; audio.push(this); }
    resume() { return Promise.resolve(); }
    close() { this.closed = true; return Promise.resolve(); }
    createMediaStreamSource() { return { connect() {}, disconnect() {} }; }
    createGain() { return { gain: {}, connect() {}, disconnect() {} }; }
    createScriptProcessor() { this.processor = { connect() {}, disconnect() {} }; return this.processor; }
    samples(data) { this.processor?.onaudioprocess?.({ inputBuffer: { getChannelData: () => data } }); }
  }
  if (transcribe || microphone) {
    win.AudioContext = Audio;
    win.navigator.mediaDevices = { getUserMedia: microphone || (async () => {
      const track = { stop() { this.stopped = true; } }; tracks.push(track); return { getTracks: () => [track] };
    }) };
  }
  if (native) win.webkit = { messageHandlers: { jarvisSpeech: native } };
  const voice = bindVoice({ button, field, feedback, summarize, transcribe, notify: s => messages.push(s) });
  t.after(() => voice.destroy());
  return { voice, win, doc, button, field, feedback, messages, speech, audio, tracks,
    press() { emit(button, 'pointerdown', { pointerId: 1, button: 0, clientY: 100 }); },
    release() { emit(win, 'pointerup', { pointerId: 1 }); } };
}

test('降采样为16k PCM，保持直流振幅、符号、音量并正确裁剪', () => {
  const data = new Float32Array(48000).fill(.5), pcm = pcm16(data, 48000);
  assert.equal(pcm.length, 16000); assert.equal(pcm[12], 16384);
  assert.deepEqual([...pcm16(new Float32Array([-2, 0, 2]), 16000)], [-32768, 0, 32767]);
  assert.throws(() => pcm16(data, 8000), /采样/);
});

test('绑定不申请麦克风；按住中间识别，松开整理草稿，可恢复原文，绝不提交', async t => {
  const f = fixture(t); let inputs = 0, submits = 0;
  f.field.addEventListener('input', () => inputs++); f.button.addEventListener('submit', () => submits++);
  assert.equal(f.speech.length, 0);
  f.press(); await tick(); f.speech[0].result('帮我查看今天项目');
  assert.equal(f.voice.state, 'listening'); assert.equal(f.field.value, '');
  f.release(); await tick(); await tick();
  assert.equal(f.field.value, '整理：帮我查看今天项目'); assert.equal(inputs, 1); assert.equal(submits, 0);
  f.voice.restoreOriginal(); assert.equal(f.field.value, '帮我查看今天项目');
  f.press(); await tick(); f.speech[1].result('第二次'); f.release(); await tick(); await tick();
  assert.ok(f.field.value.endsWith('整理：第二次'));
});

test('取消使迟到总结失效，不清空原草稿', async t => {
  const summary = defer(), f = fixture(t, { summarize: () => summary.promise });
  f.field.value = '原有草稿'; f.field.setSelectionRange(4, 4);
  f.press(); await tick(); f.speech[0].result('不要提交'); f.release(); await tick();
  assert.equal(f.voice.state, 'summarizing'); f.voice.cancel(); summary.resolve('迟到内容'); await tick();
  assert.equal(f.field.value, '原有草稿'); assert.equal(f.voice.state, 'idle');
});

test('识别期间编辑过输入框时不覆盖；总结失败保留原文', async t => {
  const summary = defer(), f = fixture(t, { summarize: () => summary.promise });
  f.press(); await tick(); f.speech[0].result('语音原文'); f.release(); await tick();
  f.field.value = '手动编辑'; summary.resolve('整理稿'); await tick();
  assert.equal(f.field.value, '手动编辑'); assert.equal(f.voice.transcript, '语音原文');
  f.field.setSelectionRange(4, 4); f.voice.restoreOriginal(); assert.equal(f.field.value, '手动编辑语音原文');
  const bad = fixture(t, { summarize: async () => { throw Error('离线'); } });
  bad.press(); await tick(); bad.speech[0].result('保留这段'); bad.release(); await tick(); await tick();
  assert.equal(bad.field.value, '保留这段');
});

test('上滑、页面隐藏、Escape、销毁均取消；权限拒绝提示系统听写', async t => {
  const f = fixture(t);
  f.press(); await tick(); emit(f.win, 'pointermove', { pointerId: 1, clientY: 20 }); assert.equal(f.voice.state, 'idle');
  f.press(); await tick(); f.doc.hidden = true; emit(f.doc, 'visibilitychange'); assert.equal(f.voice.state, 'idle');
  f.doc.hidden = false; f.press(); await tick(); emit(f.win, 'keydown', { key: 'Escape' }); assert.equal(f.voice.state, 'idle');
  f.press(); await tick(); f.speech.at(-1).onerror({ error: 'not-allowed' }); assert.equal(f.voice.state, 'error');
  assert.ok(f.messages.some(s => s.includes('权限'))); f.voice.destroy();
  const before = f.speech.length; f.press(); assert.equal(f.speech.length, before);
});

test('原生Apple桥优先于浏览器；只接受当前session事件', async t => {
  const calls = [];
  const f = fixture(t, { native: { async postMessage(value) {
    calls.push(value);
    if (value.action === 'stop') queueMicrotask(() => emit(f.win, 'jarvis-voice', { detail: { id: value.id, type: 'ended' } }));
    return { onDevice: true };
  } } });
  f.press(); await tick(); assert.equal(f.speech.length, 0);
  emit(f.win, 'jarvis-voice', { detail: { id: 'wrong', type: 'result', text: '忽略' } });
  assert.equal(f.voice.transcript, '');
  emit(f.win, 'jarvis-voice', { detail: { id: calls[0].id, type: 'result', text: '系统识别' } });
  f.release(); await tick(); await tick(); assert.equal(f.field.value, '整理：系统识别');
});

test('PCM最终识别只在松开调用，采样16k单声道且立即关麦', async t => {
  const requests = [], f = fixture(t, { transcribe: async (pcm, final) => { requests.push({ pcm, final }); return '本地识别'; } });
  f.press(); await tick(); assert.equal(f.speech.length, 0);
  f.audio[0].samples(new Float32Array(48000).fill(.1)); f.release();
  assert.equal(f.tracks[0].stopped, true); await tick(); await tick();
  assert.equal(requests.length, 1); assert.equal(requests[0].final, true); assert.equal(requests[0].pcm.length, 16000);
  assert.equal(f.field.value, '整理：本地识别');
});

test('PCM静音不发ASR；取消授权等待会停掉随后获得的track', async t => {
  let calls = 0;
  const f = fixture(t, { transcribe: async () => { calls++; return ''; } });
  f.press(); await tick(); f.audio[0].samples(new Float32Array(48000 * 8)); await tick();
  assert.equal(calls, 0); assert.equal(f.tracks[0].stopped, true);
  const permission = defer(), track = { stop() { this.stopped = true; } };
  const g = fixture(t, { transcribe: async () => '', microphone: () => permission.promise });
  g.press(); await tick(); g.voice.cancel(); permission.resolve({ getTracks: () => [track] }); await tick();
  assert.equal(track.stopped, true);
});

test('PCM中间与最终请求严格串行，取消后的识别结果不会写入', async t => {
  const first = defer(), calls = []; let count = 0;
  const f = fixture(t, { transcribe: async (pcm, final) => { calls.push({ size: pcm.length, final }); return ++count === 1 ? first.promise : '最终原文'; } });
  f.press(); await tick(); f.audio[0].samples(new Float32Array(48000).fill(.1));
  await new Promise(resolve => setTimeout(resolve, 2050)); assert.equal(calls.length, 1); assert.equal(calls[0].final, false);
  f.audio[0].samples(new Float32Array(48000).fill(.2)); f.release(); await tick(); assert.equal(calls.length, 1);
  first.resolve('中间原文'); await tick(); await tick();
  assert.deepEqual(calls.map(c => c.final), [false, true]); assert.equal(calls[1].size, 32000);
  assert.equal(f.field.value, '整理：最终原文');
});

test('多个按钮共享单个ASR请求，切换按钮取消旧草稿且45秒截断', async t => {
  const old = defer(); let firstCalls = 0, secondCalls = 0, length = 0;
  const a = fixture(t, { transcribe: async () => { firstCalls++; return old.promise; } });
  a.press(); await tick(); a.audio[0].samples(new Float32Array(48000).fill(.1)); a.release(); await tick();
  assert.equal(firstCalls, 1);
  const b = fixture(t, { transcribe: async pcm => { secondCalls++; length = pcm.length; return '新的声音'; } });
  b.press(); await tick(); b.audio[0].samples(new Float32Array(48000 * 46).fill(.1));
  assert.equal(b.tracks[0].stopped, true); await tick(); assert.equal(secondCalls, 0);
  old.resolve('旧的声音'); await tick(); await tick();
  assert.equal(a.field.value, ''); assert.equal(secondCalls, 1); assert.equal(length, 45 * 16000);
  assert.equal(b.field.value, '整理：新的声音');
});

test('先用原文后，迟到的精简结果不能覆盖原文或后续修改', async t => {
  const summary = defer(), f = fixture(t, { summarize: () => summary.promise });
  f.press(); await tick(); f.speech[0].result('保留这段原文'); f.release(); await tick();
  const skip = f.feedback.children.flatMap(n => n.children).find(n => n.textContent === '先用原文');
  emit(skip, 'click');
  assert.equal(f.field.value, '保留这段原文');
  assert.equal(f.voice.state, 'review');
  f.field.value += '补充';
  summary.resolve('精简版'); await tick();
  assert.equal(f.field.value, '保留这段原文补充');
});
