// No microphone is opened until a press/key-down. No message is ever submitted.
let activeBinding;
let transcriptionInFlight;
const MAX_SECONDS = 45;
export function compactDraft(text) {
  // Keep negation, numbers and names intact when removing obvious filler.
  return text.replace(/(^|[，。！？,!?])\s*(?:嗯+|呃+|啊+|那个那个)[，,\s]+/g, '$1')
        .replace(/(帮我|请问|我想|然后|就是)[，,\s]*\1/g, '$1').trim() || text.trim();
}

/** Area-average resampling, mono Float32 -> little-endian signed PCM samples. */
export function pcm16(samples, sampleRate, targetRate = 16000) {
  if (!(samples instanceof Float32Array) || !Number.isFinite(sampleRate) || sampleRate < targetRate) throw Error('音频采样格式不受支持');
  const ratio = sampleRate / targetRate, out = new Int16Array(Math.floor(samples.length / ratio));
  for (let i = 0; i < out.length; i++) {
    const start = i * ratio, end = (i + 1) * ratio;
    let sum = 0;
    for (let j = Math.floor(start); j < Math.ceil(end); j++) sum += (samples[j] || 0) * (Math.min(end, j + 1) - Math.max(start, j));
    const value = Math.max(-1, Math.min(1, sum / ratio));
    out[i] = Math.round(value * (value < 0 ? 32768 : 32767));
  }
  return out;
}

/**
 * bindVoice({button, field, feedback, summarize(raw): Promise<string>,
 *   transcribe?(pcm: Int16Array, final: boolean): Promise<string>, notify(message)})
 * Native Apple Speech takes priority; otherwise local-Mac PCM transcription when
 * provided, then browser SpeechRecognition. Audio is never stored by this module.
 * Returns cancel(), destroy(), restoreOriginal(), state, transcript.
 */
export function bindVoice({ button, field, feedback, summarize = async text => text, transcribe, notify = () => {} }) {
  if (!button || !field || !feedback) throw Error('语音输入需要按钮、输入框和反馈区域');
  const doc = button.ownerDocument, win = doc.defaultView;
  const create = (tag, text = '', cls = '') => { const e = doc.createElement(tag); e.textContent = text; e.className = cls; return e; };
  const title = create('strong', '', 'voice-status'), caption = create('span', '', 'voice-caption');
  const meter = create('div', '', 'voice-wave'), transcript = create('p', '', 'voice-transcript'), actions = create('div', '', 'voice-actions');
  const preview = create('p', '', 'voice-preview');
  meter.setAttribute('aria-hidden', 'true');
  for (let i = 0; i < 13; i++) meter.append(create('i'));
  feedback.replaceChildren(title, caption, meter, transcript, actions, preview);
  feedback.classList.add('voice-feedback'); feedback.hidden = true;
  title.setAttribute('role', 'status'); title.setAttribute('aria-live', 'polite');
  button.classList.add('voice-hold'); button.type = 'button';
  const oldLabel = button.getAttribute('aria-label');
  button.setAttribute('aria-label', '按住说话，松开整理为草稿；按 Escape 取消');
  let state = 'idle', current, generation = 0, destroyed = false, held = false, pointer;
  let lastDraft, cleanupListeners = [];
  const alive = session => !destroyed && current === session && session.generation === generation;
  const emit = message => { try { notify(message); } catch {} };
  function setState(next, message, detail = '') {
    if (next !== 'listening') preview.textContent = '';
    state = next; button.dataset.voiceState = feedback.dataset.voiceState = next;
    button.setAttribute('aria-pressed', String(['permission', 'listening'].includes(next)));
    feedback.hidden = false; title.textContent = message; caption.textContent = detail;
  }
  function action(label, fn) { const b = create('button', label); b.type = 'button'; b.addEventListener('click', fn); actions.append(b); return b; }
  function updateText(session, text) {
    if (!alive(session) || typeof text !== 'string') return;
    session.text = text.trim().slice(0, 32000); transcript.textContent = session.text || '正在等待声音…';
    transcript.scrollTop = transcript.scrollHeight;
    // Only remove recognizable filler words during capture. No provisional
    // transcript is sent to the language model before the user releases.
    if (state === 'listening') {
      const live = compactDraft(session.text);
      preview.textContent = live && live !== session.text ? '精简预览 · ' + live : '';
    }
  }
  function level(value) {
    const amount = Math.max(0, Math.min(1, Number(value) || 0));
    [...meter.children].forEach((bar, i) => { bar.style.height = `${3 + amount * (12 + (6 - Math.abs(6 - i)) * 4)}px`; });
  }
  function releaseMedia(session) {
    clearInterval(session.timer); clearTimeout(session.deadline); clearTimeout(session.finalTimer);
    session.timer = session.deadline = session.finalTimer = null;
    if (session.processor) session.processor.onaudioprocess = null;
    for (const node of [session.processor, session.source, session.mute]) { try { node?.disconnect(); } catch {} }
    session.stream?.getTracks().forEach(track => track.stop()); session.stream = null;
    session.audio?.close().catch(() => {}); session.audio = null;
    level(0);
  }
  function cancel(message = '已取消语音输入') {
    const session = current; held = false; pointer = undefined; generation++;
    if (session) {
      releaseMedia(session);
      try { session.recognition?.abort(); } catch {}
      if (session.native) Promise.resolve(session.native.postMessage({ action: 'cancel', id: session.id })).catch(() => {});
      session.finishRecognition?.(); session.chunks = [];
    }
    current = null; if (activeBinding === api) activeBinding = null;
    if (!destroyed) {
      if (session && message.startsWith('没有')) emit(message);
      setState('idle', message); transcript.textContent = ''; actions.replaceChildren();
    }
  }
  function unavailable(message) {
    setState('error', message, '也可以点输入框，使用系统键盘上的麦克风听写。');
    actions.replaceChildren(); action('使用系统听写', () => { field.focus(); emit('请点系统键盘上的麦克风开始听写'); });
    emit(message);
  }
  function failure(session, error) {
    if (!alive(session)) return;
    cancel('语音输入未完成');
    const denied = ['NotAllowedError', 'PermissionDeniedError'].includes(error?.name) || /denied|not-allowed|权限|拒绝/i.test(error?.message || '');
    unavailable(denied ? '麦克风或语音识别权限未开启，请在系统或站点设置中允许。' : (error?.message || '暂时无法识别声音，请重试。'));
  }
  function writeDraft(value, session, explicit = false) {
    if (!alive(session)) return false;
    let base = session.base, start = session.start, end = session.end;
    if (session.applied && field.value === session.applied.value) {
      ({ base, start, end } = session.applied);
    } else if (field.value !== base) {
      if (!explicit) return false;
      base = field.value; start = field.selectionStart ?? base.length; end = field.selectionEnd ?? start;
    }
    const insert = value;
    field.value = base.slice(0, start) + insert + base.slice(end);
    field.setSelectionRange?.(start + insert.length, start + insert.length);
    field.dispatchEvent(new win.Event('input', { bubbles: true }));
    session.applied = { base, start, end, value: field.value };
    lastDraft = session; return true;
  }
  function restoreOriginal() {
    if (lastDraft && alive(lastDraft)) {
      writeDraft(lastDraft.raw, lastDraft, true);
      setState('review', '已恢复识别原文', '仍是输入草稿，请检查后自行发送。');
    }
  }
  async function finish(session) {
    if (!alive(session) || session.finishing) return;
    session.finishing = true; held = false; releaseMedia(session);
    try {
      if (session.kind === 'pcm') {
        setState('stopping', '正在完成识别', '麦克风已关闭');
        if (session.hasVoice) await recognizePcm(session, true);
        session.chunks = [];
      } else if (!session.ended) {
        setState('stopping', '正在完成识别', '麦克风已关闭');
        const ended = new Promise(resolve => {
          session.finishRecognition = () => { clearTimeout(session.finalTimer); session.finalTimer = null; resolve(); };
          session.finalTimer = setTimeout(session.finishRecognition, 5000);
        });
        if (session.native) await session.native.postMessage({ action: 'stop', id: session.id });
        else { try { session.recognition?.stop(); } catch { session.finishRecognition(); } }
        await ended;
        if (session.native) Promise.resolve(session.native.postMessage({ action: 'cancel', id: session.id })).catch(() => {});
        else { try { session.recognition?.abort(); } catch {} }
      }
      if (!alive(session)) return;
      const raw = session.text.trim();
      if (!raw) { cancel('没有识别到说话内容，请再试一次'); return; }
      session.raw = raw; lastDraft = session;
      setState('summarizing', '正在纠错和精简', '整理后只回填草稿，可恢复原文。');
      actions.replaceChildren();
      action('先用原文', () => {
        if (!alive(session)) return;
        session.acceptedRaw = true;
        restoreOriginal();
        actions.replaceChildren();
        action('收起', () => { feedback.hidden = true; });
      });
      let cleaned;
      try { cleaned = await summarize(raw); if (typeof cleaned !== 'string' || !cleaned.trim()) throw Error('整理结果为空'); }
      catch { cleaned = raw; if (alive(session) && !session.acceptedRaw) emit('整理暂不可用，已保留识别原文'); }
      if (!alive(session) || session.acceptedRaw) return;
      session.cleaned = cleaned.trim().slice(0, 32000);
      const applied = writeDraft(session.cleaned, session);
      setState('review', applied ? '已整理到输入框' : '语音整理完成', applied ? '请核对名称、数字和动作再发送，可恢复原文。' : '输入框已有新改动，未覆盖。选择要插入的版本。');
      transcript.textContent = session.cleaned;
      actions.replaceChildren();
      if (!applied) action('插入整理稿', () => { writeDraft(session.cleaned, session, true); setState('review', '已插入整理稿', '检查后再发送。'); });
      const swap = action('使用原文', () => {
        if (swap.textContent === '使用原文') {
          restoreOriginal();
          if (session.cleaned !== session.raw) swap.textContent = '使用整理稿';
        } else {
          writeDraft(session.cleaned, session, true);
          swap.textContent = '使用原文';
          setState('review', '已使用整理稿', '请核对后发送。');
        }
      });
      const compare = action('查看原文', () => {
        const raw = compare.textContent === '查看原文';
        transcript.textContent = raw ? session.raw : session.cleaned;
        compare.textContent = raw ? '查看整理稿' : '查看原文';
      });
      action('收起', () => { feedback.hidden = true; });
    } catch (error) {
      if (alive(session) && session.text.trim()) {
        session.raw = session.text.trim(); lastDraft = session;
        setState('error', '最终识别未完成，已保留中间文本');
        actions.replaceChildren(); action('使用原文', restoreOriginal);
        emit(error?.message || '识别连接暂不可用');
      } else failure(session, error);
    } finally { session.chunks = []; if (current === session && activeBinding === api) activeBinding = null; }
  }
  function allPcm(session) {
    const merged = new Float32Array(session.sampleCount); let offset = 0;
    for (const part of session.chunks) { merged.set(part, offset); offset += part.length; }
    return pcm16(merged, session.sampleRate);
  }
  async function recognizePcm(session, final) {
    while (final && transcriptionInFlight) { try { await transcriptionInFlight; } catch {} if (!alive(session)) return; }
    if (!alive(session) || !session.sampleCount || (!final && transcriptionInFlight)) return;
    const pcm = allPcm(session);
    const request = Promise.resolve().then(() => transcribe(pcm, final));
    transcriptionInFlight = request;
    try { const text = await request; if (alive(session)) updateText(session, text); }
    finally { if (transcriptionInFlight === request) transcriptionInFlight = null; }
  }
  async function startPcm(session) {
    const Audio = win.AudioContext || win.webkitAudioContext;
    session.audio = new Audio();
    session.audio.resume().catch(() => {});
    const stream = await win.navigator.mediaDevices.getUserMedia({ audio: { channelCount: 1, echoCancellation: true, noiseSuppression: true, autoGainControl: true }, video: false });
    if (!alive(session) || !held) { stream.getTracks().forEach(t => t.stop()); return; }
    session.stream = stream;
    await session.audio.resume();
    if (!alive(session) || !held) { releaseMedia(session); return; }
    session.sampleRate = session.audio.sampleRate;
    session.chunks = []; session.sampleCount = 0; session.hasVoice = false; session.lastVoiceSample = 0; session.lastSentVoice = 0;
    session.source = session.audio.createMediaStreamSource(stream);
    session.processor = session.audio.createScriptProcessor(4096, 1, 1);
    session.mute = session.audio.createGain(); session.mute.gain.value = 0;
    session.source.connect(session.processor); session.processor.connect(session.mute); session.mute.connect(session.audio.destination);
    session.processor.onaudioprocess = event => {
      if (!alive(session) || !held || session.finishing) return;
      const data = event.inputBuffer.getChannelData(0);
      const remaining = Math.max(0, Math.floor(MAX_SECONDS * session.sampleRate - session.sampleCount));
      const part = new Float32Array(data.subarray(0, remaining));
      session.chunks.push(part); session.sampleCount += part.length;
      let sum = 0; for (const sample of part) sum += sample * sample;
      const rms = Math.sqrt(sum / (part.length || 1)); level(Math.min(1, rms * 16));
      if (rms > .006) { session.hasVoice = true; session.lastVoiceSample = session.sampleCount; }
      const silence = (session.sampleCount - session.lastVoiceSample) / session.sampleRate;
      if (session.sampleCount >= MAX_SECONDS * session.sampleRate || silence >= (session.hasVoice ? 10 : 8)) {
        emit(session.hasVoice ? '录音已停止，正在整理' : '没有检测到声音，麦克风已关闭'); void finish(session);
      }
    };
    session.timer = setInterval(() => {
      if (!alive(session) || !held || transcriptionInFlight || !session.hasVoice || session.lastVoiceSample === session.lastSentVoice) return;
      session.lastSentVoice = session.lastVoiceSample;
      recognizePcm(session, false).catch(() => { if (alive(session)) caption.textContent = '中间识别暂不可用，松开后会重试完整录音。'; });
    }, 2000);
    setState('listening', '正在听 · 松开整理', 'Mac 转写，长句用 Codex 整理。限 45 秒，上滑取消。');
  }
  function startBrowser(session, Speech) {
    const recognition = session.recognition = new Speech();
    recognition.lang = field.lang || 'zh-CN'; recognition.continuous = true; recognition.interimResults = true; recognition.maxAlternatives = 1;
    recognition.onstart = () => { if (alive(session) && held) setState('listening', '正在听 · 松开整理', '由浏览器语音服务识别；上滑或按 Escape 取消。'); else recognition.abort(); };
    recognition.onresult = e => {
      let value = ''; for (let i = 0; i < e.results.length; i++) value += e.results[i][0]?.transcript || '';
      updateText(session, value);
    };
    recognition.onspeechstart = () => { if (alive(session)) level(.55); };
    recognition.onspeechend = () => level(0);
    recognition.onerror = e => {
      if (!alive(session) || e.error === 'aborted') return;
      if (e.error === 'no-speech') { session.ended = true; session.finishRecognition?.(); if (!session.finishing) cancel('没有听到声音，请再试一次'); return; }
      failure(session, Error(['not-allowed', 'service-not-allowed'].includes(e.error) ? '麦克风或语音识别权限被拒绝' : '浏览器语音识别暂不可用，可使用系统键盘听写。'));
    };
    recognition.onend = () => { session.ended = true; session.finishRecognition?.(); if (alive(session) && held) setState('listening', '识别已暂停，松开整理', '麦克风已停止，可松开保存当前识别内容。'); };
    recognition.start();
  }
  async function begin(event) {
    if (destroyed || button.disabled || held) return;
    if (activeBinding && activeBinding !== api) activeBinding.cancel();
    if (current) cancel();
    held = true; activeBinding = api;
    pointer = event?.pointerId;
    const base = field.value;
    const session = current = { generation: ++generation, id: win.crypto?.randomUUID?.() || `voice-${Date.now()}-${Math.random().toString(36).slice(2)}`,
      base, start: field.selectionStart ?? base.length, end: field.selectionEnd ?? base.length, text: '', originY: event?.clientY };
    transcript.textContent = '正在准备麦克风…'; actions.replaceChildren(); action('取消', () => cancel());
    setState('permission', '正在准备语音输入', '首次使用请允许麦克风；授权后可重新按住说话。');
    try {
      if (!win.isSecureContext) throw Error('语音输入需要安全 HTTPS 连接');
      const native = win.webkit?.messageHandlers?.jarvisSpeech;
      const Audio = win.AudioContext || win.webkitAudioContext;
      const Speech = win.SpeechRecognition || win.webkitSpeechRecognition;
      if (native?.postMessage) {
        session.native = native; session.kind = 'native';
        const result = await native.postMessage({ action: 'start', id: session.id, language: 'zh-CN' });
        if (!alive(session) || !held) { await native.postMessage({ action: 'cancel', id: session.id }); return; }
        setState('listening', '正在听 · 松开整理', result?.onDevice ? '设备本地识别 · 上滑或按 Escape 取消' : 'Apple 系统语音服务（可能联网）· 上滑取消');
      } else if (transcribe && Audio?.prototype?.createScriptProcessor && win.navigator.mediaDevices?.getUserMedia) {
        session.kind = 'pcm'; await startPcm(session);
      } else if (Speech) { session.kind = 'browser'; startBrowser(session, Speech); }
      else throw Error('当前环境不支持按住识别，请使用系统键盘听写');
      if (alive(session) && held) session.deadline = setTimeout(() => { emit('已达到 45 秒，正在纠错和精简'); void finish(session); }, MAX_SECONDS * 1000);
    } catch (error) { failure(session, error); }
  }
  function on(target, name, handler, options) { target.addEventListener(name, handler, options); cleanupListeners.push(() => target.removeEventListener(name, handler, options)); }
  on(button, 'pointerdown', e => {
    if (e.button !== undefined && e.button !== 0) return;
    e.preventDefault(); pointer = e.pointerId;
    try { button.setPointerCapture?.(pointer); } catch {}
    void begin(e);
  });
  on(win, 'pointermove', e => {
    if (held && e.pointerId === pointer && current?.originY !== undefined && e.clientY < current.originY - 70) cancel();
  });
  on(win, 'pointerup', e => { if (held && e.pointerId === pointer) { held = false; void finish(current); } });
  on(win, 'pointercancel', e => { if (held && e.pointerId === pointer) cancel(); });
  on(button, 'lostpointercapture', () => { if (held) cancel(); });
  on(button, 'keydown', e => { if ([' ', 'Enter'].includes(e.key)) { e.preventDefault(); if (!e.repeat) void begin(e); } });
  on(button, 'keyup', e => { if ([' ', 'Enter'].includes(e.key)) { e.preventDefault(); if (held) { held = false; void finish(current); } } });
  on(button, 'click', e => e.preventDefault());
  on(button, 'contextmenu', e => e.preventDefault());
  on(win, 'keydown', e => { if (e.key === 'Escape' && current) { e.preventDefault(); cancel(); } });
  on(win, 'pagehide', () => cancel());
  on(win, 'blur', () => { if (held && state !== 'permission') cancel(); });
  on(doc, 'visibilitychange', () => { if (doc.hidden) cancel(); });
  on(win, 'jarvis-voice', e => {
    const data = e.detail, session = current;
    if (!session?.native || !alive(session) || data?.id !== session.id) return;
    if (data.type === 'result') updateText(session, data.text);
    if (data.type === 'level') level(data.value);
    if (data.type === 'ended') { session.ended = true; session.finishRecognition?.(); if (held) { held = false; void finish(session); } }
    if (data.type === 'error') failure(session, Error(data.message || '系统语音识别失败'));
    if (data.type === 'cancelled') cancel('语音已暂停，麦克风已关闭');
  });
  const api = { cancel, restoreOriginal, get state() { return state; }, get transcript() { return current?.raw || current?.text || ''; },
    destroy() { cancel(); destroyed = true; cleanupListeners.forEach(fn => fn()); cleanupListeners = []; feedback.replaceChildren(); feedback.hidden = true; button.classList.remove('voice-hold'); delete button.dataset.voiceState; button.removeAttribute('aria-pressed'); if (oldLabel === null) button.removeAttribute('aria-label'); else button.setAttribute('aria-label', oldLabel); }
  };
  return api;
}
