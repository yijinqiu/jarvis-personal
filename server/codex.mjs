import {freshMs,indexedThreads,latestTurns,observed,otherProjects,rootThread} from './activity.mjs';
import {completeSummaries, ImageHints, TranscriptImages} from './codex-media.mjs';
import { spawn } from 'node:child_process';
import { createInterface } from 'node:readline';
import { createReadStream, realpathSync, statSync } from 'node:fs';
import { realpath, stat } from 'node:fs/promises';
import { homedir } from 'node:os';
import path from 'node:path';
import { createHash, randomUUID } from 'node:crypto';

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const submissionId = value => typeof value === 'string' && /^[a-zA-Z0-9_-]{1,128}$/.test(value);
const queueDigest = (id, text) => createHash('sha256').update(id+'\0'+text).digest('hex');
const STATUS = new Set(['active', 'idle', 'notLoaded', 'error']);
const textOf = value => typeof value === 'string' ? value : '';
const statusOf = t => t?.status?.type === 'systemError' ? 'error' : STATUS.has(t?.status?.type) ? t.status.type : 'unknown';
const within = (root, candidate) => candidate === root || candidate.startsWith(root + path.sep);
const input = text => [{ type: 'text', text, text_elements: [] }];

/** Only a deliberately small public subset is exposed. Never return reasoning,
 * raw response items, developer instructions, auth/config, or arbitrary tool arguments. */
function publicItem(item, fallbackId, media, turnId) {
  const kind = textOf(item?.type).replace(/_/g, '').toLowerCase();
  const display = item?.moderation?.display;
  if (display && display.mode !== 'show') return null;
  const id = textOf(item?.id) || fallbackId;
  let type, text, images, phase;
  if (kind === 'usermessage') {
    if (!Array.isArray(item.content)) return null;
    type = 'user'; text = item.content.filter(c => c?.type === 'text' || c?.type === 'input_text').map(c => textOf(c.text)).join('\n');
    images = media?.attachments(item, turnId, id, false);
  } else if (media && kind === 'imagegeneration' && item.status === 'completed' && !item.failure) {
    type = 'assistant'; text = '';
    images = media.attachments(item, turnId, id, true);
  } else if (kind === 'agentmessage') {
    if (item.phase && !['commentary', 'final_answer', 'partial_answer', 'final'].includes(item.phase)) return null;
    phase = item.phase;
    type = 'assistant'; text = textOf(item.text) || (Array.isArray(item.content) ? item.content.filter(c => c && (!c.type || ['text','Text','output_text'].includes(c.type))).map(c => textOf(c.text)).join('\n') : textOf(item.content));
  } else if (!media && kind === 'commandexecution') {
    type = 'command'; text = [textOf(item.command), textOf(item.aggregatedOutput ?? item.aggregated_output)].filter(Boolean).join('\n');
  } else if (!media && kind === 'filechange') {
    type = 'file'; text = (Array.isArray(item.changes) ? item.changes : []).map(c => [textOf(c.path), textOf(c.diff)].filter(Boolean).join('\n')).join('\n\n');
  } else if (kind === 'plan') { type = 'plan'; text = textOf(item.text); }
  else return null;
  if (!text && !images?.length) return null;
  return { id, type, text: text.slice(0, 100_000).replace(/data:image\/[^;,\s]+;base64,[a-z0-9+/=_-]*/gi, '[内嵌图片]'),
    ...(phase ? {phase} : {}), ...(images?.length ? {images} : {}) };
}

function transcript(turns, media, hints) {
  const items = [];
  hints?.begin(media.threadId);
  for (const turn of [...turns].reverse()) {
    for (const item of turn.items || []) {
      const p = publicItem(item, `${turn.id}:${items.length}`, media, turn.id);
      if (p) {
        items.push(p);
        hints?.remember(media, turn.id, item, p);
      }
    }
    if (turn.error) items.push({ id: `${turn.id}:error`, type: 'error', text: textOf(turn.error.message) || '该轮任务失败' });
  }
  return items;
}

/** Deny unsolicited permission grants instead of auto-approving remote commands. */
export function deniedRequest(method) {
  if (['item/commandExecution/requestApproval', 'item/fileChange/requestApproval'].includes(method)) return { decision: 'decline' };
  if (['execCommandApproval', 'applyPatchApproval'].includes(method)) return { decision: 'denied' };
  if (method === 'item/permissions/requestApproval') return { permissions: {}, scope: 'turn' };
  if (method === 'item/tool/requestUserInput') return { answers: {} };
  return null;
}

class Rpc {
  constructor(child, timeoutMs, notify, onDisconnect) {
    this.child = child; this.timeoutMs = timeoutMs; this.notify = notify;
    this.onDisconnect = onDisconnect; this.pending = new Map(); this.counter = 0; this.dead = false;
    let buffer = '';
    child.stdout.setEncoding('utf8');
    child.stdout.on('data', data => {
      buffer += data;
      if (buffer.length > 32 * 1024 * 1024) { this.close(); return; }
      let end;
      while ((end = buffer.indexOf('\n')) >= 0) {
        const line = buffer.slice(0, end); buffer = buffer.slice(end + 1);
        if (!line.trim()) continue;
        let message;
        try { message = JSON.parse(line); } catch { this.close(); return; }
        if (message.method && message.id !== undefined) {
          const answer = deniedRequest(message.method);
          this.write(answer ? { id: message.id, result: answer } : { id: message.id, error: { code: -32601, message: '贾维斯未授权此请求' } });
        } else if (message.method) this.notify(message.method, message.params || {});
        else {
          const waiter = this.pending.get(message.id);
          if (!waiter) continue;
          this.pending.delete(message.id); clearTimeout(waiter.timer);
          if (message.error) waiter.reject(Object.assign(new Error(`Codex 请求失败：${textOf(message.error.message).slice(0, 500) || '协议错误'}`),{rpcCode:message.error.code}));
          else waiter.resolve(message.result);
        }
      }
    });
    // Drain stderr without publishing local paths, configuration, or credentials.
    child.stderr?.on('data', () => {});
    child.stdin.on('error', () => this.fail());
    child.on('error', () => this.fail()); child.on('exit', () => this.fail());
  }
  write(value) { if (!this.dead) this.child.stdin.write(JSON.stringify(value) + '\n'); }
  request(method, params) {
    if (this.dead) return Promise.reject(new Error('Codex 连接已断开，请刷新后重试'));
    const id = ++this.counter;
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        this.pending.delete(id);
        reject(new Error('Codex 请求超时；执行结果不确定，请先刷新，勿重复发送'));
        // A request deadline is not a transport failure. Closing stdio here
        // would kill the managed runtime and unrelated in-flight work. Late
        // responses are ignored; callers reconcile uncertain mutations.
      }, this.timeoutMs);
      this.pending.set(id, { resolve, reject, timer }); this.write({ id, method, params });
    });
  }
  fail() {
    if (this.dead) return;
    this.dead = true;
    for (const waiter of this.pending.values()) { clearTimeout(waiter.timer); waiter.reject(new Error('Codex 连接中断；请检查任务状态后再操作')); }
    this.pending.clear(); this.onDisconnect();
  }
  close() { this.fail(); this.child.stdin.destroy(); this.child.kill(); }
}

/** Node 24 adapter. `rpc` is an injectable { request, close? } for offline tests.
 * Keep ONE instance for the lifetime of the HTTP server, not per browser request.
 * Proxy mode describes the connected runtime, not every Codex process on the Mac.
 * Browser reconnection does not close this instance or restart a task.
 */
export class Codex {
  #imageHints = new ImageHints();
  #reading = new Map();
  constructor({ roots = [], rpc, mode = 'managed', executable = 'codex', socketPath,
    codexHome = process.env.CODEX_HOME || path.join(homedir(), '.codex'), timeoutMs = 15_000,
    retryMs = 10_000, spawnProcess = spawn, readOnlyFallback = true } = {}) {
    this.roots = Codex.validRoots(roots);
    this.rpc = rpc || null; this.injected = !!rpc; this.mode = rpc ? mode : 'disconnected';
    this.executable = executable; this.socketPath = socketPath; this.codexHome = codexHome;
    this.timeoutMs = timeoutMs; this.retryMs = retryMs; this.spawnProcess = spawnProcess;
    this.readOnlyFallback = readOnlyFallback; this.connecting = null; this.closed = false;
    this.retryAfter = 0; this.owned = new Map(); this.locks = new Set(); this.uncertain = new Set(); this.queueUncertain = new Set(); this.queueRequests = new Map();
    this.live = new Map(); this.revision = new Map(); this.rolloutCache = new Map();
  }
  static validRoots(roots) {
    if (!Array.isArray(roots)) throw new Error('项目目录必须为绝对路径数组');
    return [...new Set(roots.map(root => {
      if (typeof root !== 'string' || !path.isAbsolute(root)) throw new Error('项目目录必须为绝对路径');
      try { const result = realpathSync(root); if (!statSync(result).isDirectory()) throw new Error(); return result; }
      catch { throw new Error('授权项目目录不存在或不可读取'); }
    }))];
  }
  extendRoots(roots) {
    const next = Codex.validRoots(roots);
    if (!this.roots.every(r => next.includes(r))) throw new Error('项目授权已变更');
    this.roots = next;
  }
  async allowed(cwd) {
    if (typeof cwd !== 'string' || !path.isAbsolute(cwd)) return false;
    try { const canonical = await realpath(cwd); return this.roots.includes(canonical) && (await stat(canonical)).isDirectory(); }
    catch { return false; }
  }
  async canonical(cwd) {
    if (!await this.allowed(cwd)) throw new Error('该会话的项目目录未授权，或目录已经变化');
    return realpath(cwd);
  }
  onNotification(method, data) {
    const id = data.threadId || data.thread?.id;
    if (!id) return;
    this.revision.set(id, (this.revision.get(id) || 0) + 1);
    const at = Date.now();
    if (method === 'thread/status/changed') this.live.set(id, { status: data.status, at });
    if (method === 'turn/started') this.live.set(id, { status: { type: 'active' }, turnId: data.turn?.id, at });
    if (method === 'turn/completed') {
      this.live.set(id, { status: { type: 'idle' }, at });
      // Unowned desktop turns require a verified project and root-thread match in the index.
      if (this.owned.has(id) && this.roots.includes(this.owned.get(id)) && data.turn?.id)
        this.onFinish?.({id,turnId:data.turn.id,status:data.turn.status,at});
    }
  }
  async ensure() {
    if (this.closed) throw new Error('Codex 服务已关闭');
    if (this.injected) return;
    if (this.rpc && !this.rpc.dead) return;
    if (this.connecting) return this.connecting;
    if (Date.now() < this.retryAfter) return;
    this.connecting = this.connect();
    try { await this.connecting; } finally { this.connecting = null; }
  }
  async connect() {
    for (const mode of ['proxy', 'managed']) {
      let rpc;
      try {
        const args = mode === 'proxy' ? ['app-server', 'proxy', ...(this.socketPath ? ['--sock', this.socketPath] : [])] :
          ['app-server', '--stdio', '-c', 'approval_policy="never"', '-c', 'approvals_reviewer="user"', '-c', 'sandbox_mode="workspace-write"'];
        const child = this.spawnProcess(this.executable, args, { cwd: this.roots[0] || homedir(), env: { ...process.env, CODEX_HOME: this.codexHome }, stdio: ['pipe', 'pipe', 'pipe'], shell: false });
        rpc = new Rpc(child, Math.min(this.timeoutMs, 10_000), (m, d) => this.onNotification(m, d), () => {
          if (this.rpc !== rpc) return;
          // Never infer completion or automatically resend a mutation after disconnect.
          // A new managed process does not inherit ownership. In-flight
          // mutations mark their own uncertainty when their promises reject.
          this.owned.clear(); this.#imageHints.clear(); this.#reading.clear();
          this.live.clear(); this.rpc = null; this.mode = 'disconnected'; this.retryAfter = 0;
        });
        await rpc.request('initialize', { clientInfo: { name: 'jarvis_control_center', title: '贾维斯', version: '0.1.0' }, capabilities: { experimentalApi: true } });
        rpc.timeoutMs = this.timeoutMs; rpc.write({ method: 'initialized' });
        if (this.closed) { rpc.close(); throw new Error('Codex 服务已关闭'); }
        this.rpc = rpc; this.mode = mode; return;
      } catch { rpc?.close(); if (this.closed) throw new Error('Codex 服务已关闭'); }
    }
    this.mode = 'readonly-history'; this.retryAfter = Date.now() + this.retryMs;
    if (!this.readOnlyFallback) throw new Error('无法连接 Codex：请确认已安装 CLI、完成登录，并允许本机用户访问 Codex 数据目录');
  }
  async request(method, params) {
    await this.ensure();
    if (!this.rpc) throw new Error('当前只有只读历史，尚未连接实际 Codex 进程，不能控制或继续任务');
    return this.rpc.request(method, params);
  }
  normalize(thread, turns = []) {
    const status = statusOf(thread), own = this.owned.has(thread.id), live = this.mode === 'proxy' || own;
    const active = turns.filter(t => t.status === 'inProgress' && !t.completedAt);
    const turnId = status === 'active' && active.length === 1 ? active[0].id : undefined;
    return { id: thread.id, cwd: thread.cwd, title: textOf(thread.name) || textOf(thread.title) || textOf(thread.preview).slice(0, 160) || '未命名任务',
      status, updatedAt: Number(thread.updatedAt || 0) * 1000, ...(turnId ? { turnId } : {}),
      canSteer: !!(live && turnId && !this.uncertain.has(thread.id) && thread.canAcceptDirectInput === true),
      canSend: !!(live && status === 'idle' && !this.uncertain.has(thread.id) && thread.canAcceptDirectInput === true), canResume: false };
  }
  async statusOnly(options) { return otherProjects(this.codexHome,this.roots,options); }
  async observation(row, turns, events) {
    const turn=turns.get(row.id);
    if(!turn&&!events)events=(await this.rollout(row,false)).events;
    return observed(row,turn,events);
  }
  observable(thread) {
    return ['notLoaded','unknown'].includes(thread.status) ||
      (thread.status==='idle' && !this.owned.has(thread.id));
  }
  applyObservation(thread,info) {
    // A different desktop runtime may own this turn, even when the local
    // proxy reports idle. Inference can disable controls, never enable them.
    if(thread.canSend && info.status!=='active')return;
    Object.assign(thread,info);
  }
  async list() {
    if (!this.roots.length) return { mode: 'no-projects', threads: [] };
    await this.ensure();
    if (!this.rpc) return { mode: this.mode, threads: await this.historyList() };
    const threads = [], seen = new Set(), cursors = new Set(), allowed = new Map(); let cursor;
    do {
      const page = await this.request('thread/list', { cwd: this.roots, limit: 100, cursor, sortKey: 'updated_at', sortDirection: 'desc', archived: false, useStateDbOnly: true });
      for (const t of page.data || []) {
        if (seen.has(t.id) || !rootThread(t)) continue;
        if(!allowed.has(t.cwd))allowed.set(t.cwd,await this.allowed(t.cwd));
        if(!allowed.get(t.cwd))continue;
        seen.add(t.id);
        const item=this.normalize(t);
        // Notifications bridge projection lag, but must not pin a thread
        // active indefinitely if the completion notification was missed.
        const current=this.live.get(t.id);
        if(current?.status?.type==='active' && current.at>=Date.now()-10_000 && (this.owned.has(t.id)||this.mode==='proxy')){
          item.status='active';item.canSend=false;
        }
        threads.push(item);
      }
      cursor = page.nextCursor;
      if (cursor && cursors.has(cursor)) throw new Error('Codex 会话分页没有前进');
      if(cursor)cursors.add(cursor);
    } while (cursor);
    // The desktop runtime can own a live turn which this RPC instance has
    // never loaded. Read its projection without attaching or resuming it.
    try {
      const indexed=await this.historyRows(),rows=indexed.filter(rootThread);
      const children=new Set(indexed.filter(r=>!rootThread(r)).map(r=>r.id));
      for(let i=threads.length-1;i>=0;i--)if(children.has(threads[i].id))threads.splice(i,1);
      const turns=await latestTurns(this.codexHome,rows);
      const byId=new Map(threads.map(t=>[t.id,t]));
      for(const row of rows){
        const t=byId.get(row.id);
        if(t&&(!this.observable(t)||t.cwd!==row.cwd))continue;
        if(!this.roots.includes(row.cwd))continue;
        if(!t&&!turns.has(row.id)&&Date.now()-Number(row.updated_at_ms||row.updated_at*1000)>freshMs)continue;
        const info=await this.observation(row,turns);
        if(t)this.applyObservation(t,info);
        else if(info.status==='active'&&await this.allowed(row.cwd))threads.push(await this.historyThread(row,info));
      }
    }catch{/* Keep the live RPC data when no local index is available. */}
    // A list omits turns; only a fresh read can enable same-turn controls.
    return { mode: this.mode, threads };
  }
  async rawRead(id, {compact = false, stateOnly = false} = {}) {
    this.validateId(id);
    const { thread } = await this.request('thread/read', { threadId: id, includeTurns: false });
    if (!thread || thread.id !== id) throw new Error('Codex 返回了不匹配的会话');
    const cwd = await this.canonical(thread.cwd);
    const turns = []; let cursor; let pages = 0;
    do {
      const page = await this.request('thread/turns/list', { threadId: id, itemsView: compact || stateOnly ? 'summary' : 'full',
        deferImages: true, sortDirection: 'desc', limit: 100, cursor });
      turns.push(...(page.data || []));
      if (cursor && cursor === page.nextCursor) throw new Error('Codex 历史分页没有前进');
      cursor = page.nextCursor; pages++;
    } while (cursor && pages < 10);
    if (compact && !stateOnly) await completeSummaries(this.request.bind(this), id, turns);
    // Recheck metadata AFTER loading history: a persisted interrupted turn is not proof of idleness.
    const latest = await this.request('thread/read', { threadId: id, includeTurns: false });
    if (latest.thread?.id !== id || await this.canonical(latest.thread?.cwd) !== cwd) throw new Error('读取期间会话目录发生变化');
    return { thread: latest.thread, turns, truncated: !!cursor };
  }
  async read(id, {compact = false, stateOnly = false} = {}) {
    this.validateId(id); await this.ensure();
    // Share only overlapping, read-only UI requests. Never reuse completed
    // reads, mutation preflights, or data across a notification or reconnect.
    if (!compact || stateOnly) return this.#readCurrent(id, compact, stateOnly);
    const revision = this.revision.get(id), previous = this.#reading.get(id);
    if (previous && previous.rpc === this.rpc && previous.revision === revision) return previous.promise;
    const pending = {rpc:this.rpc, revision, promise:this.#readCurrent(id, true, false)};
    this.#reading.set(id, pending);
    try { return await pending.promise; }
    finally { if (this.#reading.get(id) === pending) this.#reading.delete(id); }
  }
  async #readCurrent(id, compact, stateOnly) {
    if (!this.rpc) return this.historyRead(id, compact);
    const { thread, turns, truncated } = await this.rawRead(id, {compact, stateOnly});
    const items = stateOnly ? [] : transcript(turns, compact ? new TranscriptImages(id, thread.cwd) : null, compact ? this.#imageHints : null);
    if (truncated) items.unshift({ id: 'history-limit', type: 'plan', text: '只展示最近 1,000 轮历史。' });
    const normalized = this.normalize(thread, turns);
    if (this.observable(normalized)) {
      try {
        const row = (await this.historyRows(id))[0];
        if (row && row.cwd===normalized.cwd && await this.allowed(row.cwd)) {
          const turns=await latestTurns(this.codexHome,[row]);
          this.applyObservation(normalized,await this.observation(row,turns));
        }
      } catch { /* No inference is preferable to inventing an execution status. */ }
    }
    normalized.lastTurnId = turns[0]?.id;
    normalized.canResume = false;
    if (UUID.test(id) || normalized.canSend || normalized.canSteer) try {
      const queue = await this.queueList(id);
      normalized.queueCount = queue.length;
      if (queue.length || this.queueUncertain.has(id)) normalized.canSend = false;
      if (this.resumeCandidate(thread, normalized, turns) && queue.length === 0)
        normalized.canResume = !await this.isLoaded(id);
    } catch {
      // An unavailable queue protocol cannot establish a conflict-free start.
      normalized.canSend = false;
    }
    return { thread: normalized, items };
  }
  async readVisibleItem(id, itemId) {
    this.validateId(id);
    if (typeof itemId !== 'string' || itemId.length > 256) return null;
    return this.#indexedRead(id, this.#imageHints.get(id, 'item', itemId));
  }
  async #indexedRead(id, hint, ref) {
    const rpc = this.rpc;
    if (!rpc || !hint) return null;
    const current = async () => {
      const {thread} = await this.request('thread/read', {threadId:id, includeTurns:false});
      if (thread?.id !== id || this.rpc !== rpc) throw new Error('会话已切换，请刷新后重试');
      await this.canonical(thread.cwd);
      return thread;
    };
    const thread = await current();
    const request = this.request.bind(this);
    let item;
    try { item = await this.#imageHints.lookup(request, thread, hint); }
    catch (error) {
      if (error.rpcCode === -32601) return null;
      throw error;
    }
    if (!item) return null;
    const media = new TranscriptImages(id, thread.cwd, ref, hint.historical);
    const visible = publicItem(item, hint.itemId, media, hint.turnId);
    if (!visible || (ref && !visible.images?.some(image => image.ref === ref)))
      throw Object.assign(new Error('图片不属于当前会话'), {status:404});
    const value = ref ? {bytes:await media.resolve(request)} : {thread:this.normalize(thread),items:[visible]};
    if ((await current()).cwd !== thread.cwd) throw new Error('读取图片期间会话发生变化');
    return value;
  }
  async readImage(id, ref) {
    this.validateId(id);
    if (typeof ref !== 'string' || !/^[A-Za-z0-9_-]{43}$/.test(ref)) throw new Error('图片标识无效');
    await this.ensure();
    const live = !!this.rpc;
    const indexed = live && await this.#indexedRead(id, this.#imageHints.get(id,'image',ref), ref);
    if (indexed) return indexed;
    const current = async () => live
      ? (await this.request('thread/read', { threadId: id, includeTurns: false })).thread
      : (await this.historyRows(id))[0];
    const liveResult = live ? await this.rawRead(id, {compact:true}) : null;
    const thread = live ? liveResult.thread : await current();
    if (thread?.id !== id) throw new Error('会话不存在');
    const cwd = await this.canonical(thread.cwd);
    const media = new TranscriptImages(id, thread.cwd, ref);
    let items;
    if (live) items = transcript(liveResult.turns, media);
    else {
      const result = await this.rollout(thread, true, media);
      if (result.unavailable) throw new Error('会话图片暂不可用');
      items = result.items;
    }
    if (!items.some(item => item.images?.some(image => image.ref === ref))) throw Object.assign(new Error('图片不属于当前会话'), {status:404});
    const bytes = await media.resolve(this.request.bind(this));
    const latest = await current();
    if (latest?.id !== id || await this.canonical(latest.cwd) !== cwd || !live && latest.rollout_path !== thread.rollout_path)
      throw new Error('读取图片期间会话发生变化');
    return {bytes};
  }
  resumeCandidate(raw, state, turns) {
    const latest = turns[0];
    return UUID.test(raw.id) && rootThread(raw) && !raw.parentThreadId && !raw.attachedToThreadId &&
      statusOf(raw) === 'notLoaded' && raw.canAcceptDirectInput !== false &&
      state.status === 'notLoaded' && !state.stale && state.lastEvent !== 'started' &&
      (!state.lastEvent || state.lastEvent === 'completed') &&
      !this.uncertain.has(raw.id) && !this.queueUncertain.has(raw.id) &&
      latest?.status === 'completed' && Number.isFinite(latest.completedAt) && latest.completedAt > 0 &&
      latest.completedAt * 1000 <= Date.now() + 5000 &&
      !turns.some(t => t.status === 'inProgress');
  }
  async queueList(id) {
    const rows = [], cursors = new Set(); let cursor;
    for (let page = 0; page < 20; page++) {
      const result = await this.request('thread/queue/list', { threadId: id, limit: 100, ...(cursor ? { cursor } : {}) });
      if (!Array.isArray(result?.data) || result.data.some(r => !submissionId(r?.id) || typeof r.clientUserMessageId !== 'string'))
        throw new Error('Codex 队列回应无效，不能确认待处理输入');
      rows.push(...result.data);
      if (!result.nextCursor) return rows;
      if (typeof result.nextCursor !== 'string' || cursors.has(result.nextCursor)) throw new Error('Codex 队列分页没有前进');
      cursor = result.nextCursor; cursors.add(cursor);
    }
    throw new Error('Codex 队列过长，无法完整确认，请在原 Codex 检查');
  }
  async isLoaded(id) {
    const cursors = new Set(); let cursor;
    for (let page = 0; page < 100; page++) {
      const result = await this.request('thread/loaded/list', { limit: 100, ...(cursor ? { cursor } : {}) });
      if (!Array.isArray(result?.data) || result.data.some(value => typeof value !== 'string')) throw new Error('无法确认已加载会话');
      if (result.data.includes(id)) return true;
      if (!result.nextCursor) return false;
      if (typeof result.nextCursor !== 'string' || cursors.has(result.nextCursor)) throw new Error('已加载会话分页没有前进');
      cursor = result.nextCursor; cursors.add(cursor);
    }
    throw new Error('无法完整确认已加载会话');
  }
  validateId(id) { if (typeof id !== 'string' || !/^[a-zA-Z0-9_-]{1,128}$/.test(id)) throw new Error('会话 ID 无效'); }
  policy(cwd) { return { type: 'workspaceWrite', writableRoots: [cwd], networkAccess: false, excludeTmpdirEnvVar: true, excludeSlashTmp: true }; }
  localEnvironments(cwd) { return [{ environmentId: 'local', cwd, runtimeWorkspaceRoots: [cwd] }]; }
  startParams(cwd) {
    return { cwd, sandbox: 'workspace-write', approvalPolicy: 'never', approvalsReviewer: 'user', runtimeWorkspaceRoots: [cwd],
      config: { sandbox_workspace_write: { writable_roots: [cwd], network_access: false, exclude_tmpdir_env_var: true, exclude_slash_tmp: true } } };
  }
  async verifyPolicy(result, cwd) {
    if (await this.canonical(result.thread?.cwd) !== cwd || await this.canonical(result.cwd) !== cwd) throw new Error('Codex 恢复后的项目目录不匹配，已拒绝发送');
    const p = result.sandbox;
    if (result.approvalPolicy !== 'never' || result.approvalsReviewer !== 'user' || p?.type !== 'workspaceWrite' || p.networkAccess !== false ||
      p.excludeSlashTmp !== true || p.excludeTmpdirEnvVar !== true || !Array.isArray(p.writableRoots) || p.writableRoots.some(r => r !== cwd)) {
      throw new Error('Codex 未接受受限工作区权限，已拒绝发送');
    }
    if (result.runtimeWorkspaceRoots?.some(r => r !== cwd)) throw new Error('Codex 返回了额外的工作区权限，已拒绝发送');
    const environments = result.thread?.environments;
    if (!Array.isArray(environments) || environments.length !== 1 || environments[0].environmentId !== 'local' ||
      await this.canonical(environments[0].cwd) !== cwd || !Array.isArray(environments[0].runtimeWorkspaceRoots) ||
      environments[0].runtimeWorkspaceRoots.length !== 1 || environments[0].runtimeWorkspaceRoots[0] !== cwd) {
      throw new Error('Codex 未确认受限的本地工作环境，已拒绝发送');
    }
  }
  async withLock(id, action) {
    if (this.locks.has(id)) throw new Error('该会话正在提交操作，请勿重复发送');
    this.locks.add(id); try { return await action(); } finally { this.locks.delete(id); }
  }
  async models() {
    if(this.modelCache?.until>Date.now())return this.modelCache.list;
    const models=new Map(),seen=new Set();
    let cursor;
    do {
      const page=await this.request('model/list',{limit:100,includeHidden:false,...(cursor?{cursor}:{})});
      if(!Array.isArray(page?.data))throw Error('无法获取本机的 Codex 模型。');
      for(const m of page.data){
        const id=m?.model||m?.id;
        if(m?.hidden||typeof id!=='string'||!/^[a-zA-Z0-9][a-zA-Z0-9._:/-]{0,127}$/.test(id))continue;
        models.set(id,{id,name:textOf(m.displayName).trim().slice(0,90)||id,isDefault:m.isDefault===true});
      }
      cursor=page.nextCursor;
      if(cursor&&(typeof cursor!=='string'||seen.has(cursor)||seen.size>=10))throw Error('模型列表分页无效。');
      seen.add(cursor);
    }while(cursor);
    const list=[...models.values()];
    this.modelCache={list,until:Date.now()+60_000};
    return list;
  }
  async requireModel(model) {
    if (typeof model!=='string'||!model||!(await this.models()).some(m=>m.id===model))
      throw Error('所选模型不可用，请刷新模型列表。');
  }
  async receivedTurn(id,requestId) {
    if(!UUID.test(id)||!UUID.test(requestId))return null;
    const {thread}=await this.request('thread/read',{threadId:id,includeTurns:false});
    if(thread?.id!==id||!await this.allowed(thread.cwd))return null;
    const page=await this.request('thread/turns/list',{threadId:id,itemsView:'summary',deferImages:true,sortDirection:'desc',limit:8});
    // Only a user message bearing our original client ID proves consumption.
    const turn=page?.data?.find(t=>t.items?.some(i=>i.type==='userMessage'&&i.clientId===requestId));
    return turn?.id&&submissionId(turn.id)?turn.id:null;
  }
  async send({ id, cwd, text, expectedTurnId, resume = false, allowDesktop=false, requestId, model } = {}) {
    if (typeof resume !== 'boolean' || resume && (!id || expectedTurnId || !UUID.test(id))) throw new Error('继续原会话必须显式指定原 UUID，不能同时指定活跃轮次');
    if (typeof text !== 'string' || !text.trim() || text.length > 32_000) throw new Error('请输入不超过 32,000 字符的任务');
    if (id) this.validateId(id);
    return this.withLock(id || 'new-task', async () => {
      await this.ensure();
      if (!this.rpc) throw new Error('当前只有只读历史，未连接实际 Codex 进程，不能下达任务');
      if(model!==undefined){
        if(expectedTurnId)throw Error('当前轮次只能沿用原模型。');
        await this.requireModel(model);
      }
      const choice=model?{model}:{};
      if (!id) {
        if (expectedTurnId) throw new Error('新任务不能指定旧轮次');
        cwd = await this.canonical(cwd);
        const result = await this.request('thread/start', { ...this.startParams(cwd), ...choice, environments: this.localEnvironments(cwd) });
        await this.verifyPolicy(result, cwd);
        id = result.thread.id; this.validateId(id); this.owned.set(id, cwd);
      } else {
        const state = await this.read(id, {stateOnly:true});
        const actualCwd = await this.canonical(state.thread.cwd);
        if (cwd && await this.canonical(cwd) !== actualCwd) throw new Error('不能把已有任务切换到其他项目');
        cwd = actualCwd;
        if (state.thread.status === 'active') {
          if (resume) throw new Error('该会话仍有活跃轮次，不能恢复；请刷新后使用同轮补充');
          if (!state.thread.canSteer || !expectedTurnId || expectedTurnId !== state.thread.turnId) throw new Error('无法确认当前活跃轮次；请刷新后再补充，外部未知运行不可控制');
          let result;
          try { result = await this.request('turn/steer', { threadId: id, expectedTurnId, input: input(text), clientUserMessageId: randomUUID() }); }
          catch (error) { this.uncertain.add(id); throw error; }
          if (result.turnId !== expectedTurnId) throw new Error('Codex 未确认原轮次接收补充，请刷新检查');
          return { id, turnId: result.turnId };
        }
        if (expectedTurnId) throw new Error('指定轮次已经结束，未自动创建新轮次');
        if (resume ? !state.thread.canResume : !state.thread.canSend) throw new Error('无法确认该会话空闲且无队列冲突；明确完成的未加载会话须选择“继续原会话”，未知状态不能恢复');
        let resumed;
        try {
          resumed = await this.request('thread/resume', { threadId: id, ...this.startParams(cwd), ...choice, excludeTurns: true });
        } catch (error) {
          // Only the exact, pre-input rejection for this UUID can switch delivery paths.
          // A timeout, a failed turn/start or a different writer ID never causes enqueue.
          const reason=String(error.message).replace(/^Codex 请求失败：/,'').replace(/^thread-store conflict: /,'');
          if(!resume||reason!=='thread '+id+' already has an active writer')throw error;
          if(model)throw Error('桌面 Codex 持有原会话，无法远程更换模型。请选择沿用原模型再发送，或在桌面更改模型。指令未提交。');
          if(allowDesktop!==true||!UUID.test(requestId))throw Error('桌面 Codex 正在使用该会话。请保留原稿，刷新后通过原会话发送。');
          const latest=(await this.read(id, {stateOnly:true})).thread;
          if(latest.cwd!==cwd||!latest.canResume||latest.queueCount!==0||latest.lastTurnId!==state.thread.lastTurnId)
            throw Error('原会话状态已变更，请刷新后确认当前轮次。指令未提交。');
          const queued=await this.queueLocked({id,text,requestId,expectedCwd:cwd,emptyOnly:true});
          return {...queued,desktop:true};
        }
        if (resumed?.thread?.id !== id) throw new Error('Codex 恢复了不同会话，已拒绝发送');
        await this.verifyPolicy(resumed, cwd);
        if (resumed.thread.canAcceptDirectInput !== true) throw new Error('原会话不接受直接输入，已拒绝发送');
        if (statusOf(resumed.thread) !== 'idle') throw new Error('会话已开始其他任务，已取消追加');
        this.owned.set(id, cwd);
      }
      // turn/start has no expected-idle CAS in the current protocol. Recheck directly
      // before start, serialize our callers, and never fallback from steer to start.
      if ((await this.queueList(id)).length || this.queueUncertain.has(id)) throw new Error('原会话存在排队输入或未知提交，未启动新轮次');
      const { thread: latest } = await this.request('thread/read', { threadId: id, includeTurns: false });
      if (latest?.id !== id || await this.canonical(latest.cwd) !== cwd || statusOf(latest) !== 'idle' || latest.canAcceptDirectInput !== true) throw new Error('提交前会话状态发生变化，请刷新后重试');
      let result;
      try {
        result = await this.request('turn/start', { threadId: id, cwd, ...choice, input: input(text), clientUserMessageId: requestId&&UUID.test(requestId)?requestId:randomUUID(),
          approvalPolicy: 'never', approvalsReviewer: 'user', runtimeWorkspaceRoots: [cwd], sandboxPolicy: this.policy(cwd), environments: this.localEnvironments(cwd) });
      } catch (error) { this.uncertain.add(id); throw error; }
      if (!result?.turn?.id) { this.uncertain.add(id); throw new Error('Codex 未返回执行轮次，请刷新检查，勿重复发送'); }
      this.owned.set(id, cwd);
      return { id, turnId: result.turn.id };
    });
  }
  async interrupt({ id, expectedTurnId } = {}) {
    this.validateId(id);
    return this.withLock(id, async () => {
      const { thread } = await this.read(id, {stateOnly:true});
      if (!expectedTurnId || !thread.canSteer || thread.turnId !== expectedTurnId) throw new Error('当前轮次不匹配或无法连接原运行实例，已拒绝停止');
      await this.request('turn/interrupt', { threadId: id, turnId: expectedTurnId });
      return { id, turnId: expectedTurnId };
    });
  }
  /** Queue through the connected runtime only. clientUserMessageId is a
   * correlation key, NOT a protocol guarantee of idempotent queue/add. Keep
   * every attempted key for this adapter lifetime; never resend unknown writes.
   * Loaded idle threads may consume immediately. Unloaded threads stay queued.
   */
  async queue({ id, text, requestId = randomUUID() } = {}) {
    if (typeof id !== 'string' || !UUID.test(id)) throw new Error('排队必须使用原会话完整 UUID，不能使用名称');
    if (typeof requestId !== 'string' || !UUID.test(requestId)) throw new Error('排队 requestId 必须为 UUID');
    if (typeof text !== 'string' || !text.trim() || text.length > 32_000) throw new Error('请输入不超过 32,000 字符的留言');
    return this.withLock(id,()=>this.queueLocked({id,text,requestId}));
  }
  async queueLocked({id,text,requestId,expectedCwd,emptyOnly=false}) {
    requestId = requestId.toLowerCase();
    await this.ensure();
    if (!this.rpc) throw new Error('当前只有只读历史，未连接队列协议；不能确认入队，未运行 CLI 兼容命令');
    const inspect = async () => {
      const { thread } = await this.request('thread/read', { threadId: id, includeTurns: false });
      if (thread?.id !== id) throw new Error('Codex 返回了不匹配的会话');
      return this.canonical(thread.cwd);
    };
    const cwd = await inspect(), digest = queueDigest(id, text);
    if(expectedCwd&&expectedCwd!==cwd)throw Error('原会话目录已变化，拒绝提交。');
    let record = this.queueRequests.get(requestId);
    if (record && (record.id !== id || record.digest !== digest)) throw new Error('该 requestId 已用于其他输入，不能重复使用');
    if (record?.result) return { ...record.result };
    const accept = row => {
      if (!submissionId(row?.id) || row.clientUserMessageId !== requestId ||
        !Array.isArray(row.input) || row.input.length !== 1 || row.input[0]?.type !== 'text' || row.input[0]?.text !== text)
        throw new Error('Codex 未确认同一条排队输入');
      const result = { id, queued: true, submissionId: row.id, requestId };
      record ||= { id, digest };
      record.result = result; this.queueRequests.set(requestId, record);
      if (![...this.queueRequests.values()].some(r => r.id === id && !r.result)) this.queueUncertain.delete(id);
      return { ...result };
    };
    const find = rows => {
      const matches = rows.filter(row => row.clientUserMessageId === requestId);
      if (matches.length > 1) throw new Error('同一 requestId 出现多个队列项，请在原 Codex 核查');
      return matches[0];
    };
    const unresolved = () => Object.assign(new Error('排队结果不确定：可能已写入并被消费。未重发，请在原 Codex 核查队列与会话；保留 requestId 以便再次核实。'), { requestId });
    if (record) {
      try {
        const found = find(await this.queueList(id));
        if (found) return accept(found);
      } catch { /* Never turn a failed read into another mutation. */ }
      throw unresolved();
    }
    if (this.queueUncertain.has(id)) throw new Error('此会话有未核实的排队输入，已阻止新提交；请先检查原 Codex');
    if (this.queueRequests.size >= 1024) throw new Error('本次运行的提交记录已满，请先核实所有任务后重新连接');
    const queue=await this.queueList(id);
    const existing=find(queue);
    if (existing) return accept(existing);
    if (emptyOnly&&queue.length)throw Error('原会话有其他排队留言，本次指令未提交。');
    if (await inspect() !== cwd) throw new Error('会话目录发生变化，已取消排队');
    record = { id, digest }; this.queueRequests.set(requestId, record);
    try {
      const result = await this.request('thread/queue/add', { threadId: id, input: input(text), clientUserMessageId: requestId });
      return accept(result?.queuedSubmission);
    } catch {
      this.queueUncertain.add(id);
      try {
        const found = find(await this.queueList(id));
        if (found && await inspect() === cwd) return accept(found);
      } catch { /* A disappeared item may already have been consumed. */ }
      throw unresolved();
    }
  }
  async database() {
    try {
      const { DatabaseSync } = await import('node:sqlite');
      return new DatabaseSync(path.join(this.codexHome, 'state_5.sqlite'), { readOnly: true, timeout: 150 });
    } catch { throw new Error('Codex 未连接，且无法读取本机历史索引；请检查 CLI 登录和目录权限'); }
  }
  async historyRows(id) {
    const db = await this.database();
    try {
      return indexedThreads(db,{roots:this.roots,id});
    } finally { db.close(); }
  }
  async historyThread(row, events = {}) {
    return { id: row.id, cwd: row.cwd, title: row.name || row.title || row.preview || '未命名任务', status: 'unknown',
      updatedAt: row.updated_at_ms || row.updated_at * 1000, canSteer: false, canSend: false, readOnly: true, inferred: true, ...events };
  }
  async historyList() {
    const result = [],allowed = new Map();
    const rows=(await this.historyRows()).filter(rootThread), turns=await latestTurns(this.codexHome,rows);
    for (const row of rows) {
      if(!allowed.has(row.cwd))allowed.set(row.cwd,await this.allowed(row.cwd));
      if(!allowed.get(row.cwd))continue;
      result.push(await this.historyThread(row, await this.observation(row,turns)));
    }
    return result;
  }
  async historyRead(id, compact = false) {
    const row = (await this.historyRows(id))[0];
    if (!row || !await this.allowed(row.cwd)) throw new Error('该会话不存在或不属于授权项目');
    const media = compact ? new TranscriptImages(id, row.cwd) : null;
    const { items, events, unavailable } = await this.rollout(row, true, media);
    if (unavailable) items.push({ id: 'history-unavailable', type: 'error', text: '历史日志暂不可读；未尝试恢复或启动该任务。' });
    const turns=await latestTurns(this.codexHome,[row]);
    return { thread: await this.historyThread(row, await this.observation(row,turns,events)), items };
  }
  async rollout(row, includeItems, media) {
    const items = [], events = {}, seen = new Set(); let stream, eventTurn;
    try {
      const root = await realpath(path.join(this.codexHome, 'sessions'));
      const file = await realpath(row.rollout_path);
      if (!within(root, file) || !file.endsWith('.jsonl')) return { items, events, unavailable: true };
      const metadata = await stat(file);
      if (includeItems && metadata.size > 64 * 1024 * 1024) return { items, events, unavailable: true };
      const fingerprint = JSON.stringify([row.id, row.cwd, metadata.ino, metadata.size, metadata.mtimeMs]);
      const cached = this.rolloutCache.get(file);
      if (cached?.fingerprint === fingerprint) {
        if (!includeItems) return {items,events:{...cached.value.events}};
        if (!media?.requested && cached.full && cached.compact === !!media) return structuredClone(cached.value);
      }
      stream = createReadStream(file, { encoding: 'utf8', start: includeItems?0:Math.max(0,metadata.size-384*1024) });
      const lines = createInterface({ input: stream, crlfDelay: Infinity }); let lineNo = 0;
      for await (const line of lines) {
        lineNo++; let entry;
        try { entry = JSON.parse(line); } catch { continue; }
        // Even role=user response items may contain environment or injected
        // instructions. Only public events belong in the fallback transcript.
        if (entry.type === 'session_meta' && entry.payload?.id && entry.payload.id !== row.id)
          return {items:[], events:{}, unavailable:true};
        if (entry.type !== 'event_msg') continue;
        const e = entry.payload || {};
        if (e.thread_id && e.thread_id !== row.id) continue;
        const lastEvent = { task_started: 'started', task_complete: 'completed', turn_aborted: 'aborted' }[e.type];
        if (lastEvent) {
          events.lastEvent = lastEvent; events.lastEventAt = Date.parse(entry.timestamp) || null;
          eventTurn = lastEvent === 'started' && events.lastEventAt ? e.turn_id : null;
          delete events.observedAt;
        } else if (eventTurn && e.turn_id === eventTurn && ['item_started','item_completed','exec_command_end','agent_message','token_count'].includes(e.type)) {
          const at = Date.parse(entry.timestamp);
          if (Number.isFinite(at) && at >= events.lastEventAt && at < Date.now()+5000) events.observedAt = Math.max(events.observedAt||0,at);
        }
        if (!includeItems) continue;
        let item;
        if (e.type === 'item_completed') item = publicItem(e.item, `log:${lineNo}`, media, e.turn_id);
        else if (e.type === 'user_message') {
          const content = [{type:'text', text:e.message}];
          if (Array.isArray(e.images)) for (const url of e.images) content.push({type:'image', url});
          if (Array.isArray(e.local_images)) for (const path of e.local_images) content.push({type:'localImage', path});
          item = publicItem({type:'userMessage', content}, `log:${lineNo}`, media, e.turn_id);
        }
        if (item && !seen.has(item.id)) { seen.add(item.id); items.push(item); if (items.length > 2000) items.shift(); }
      }
      const value = { items, events };
      if (this.rolloutCache.size >= 1000) this.rolloutCache.delete(this.rolloutCache.keys().next().value);
      this.rolloutCache.set(file, { fingerprint, full: includeItems, compact:!!media, value: structuredClone(value) });
      return value;
    } catch { return { items, events, unavailable: true }; }
    finally { stream?.destroy(); }
  }
  close() { this.closed = true; this.rpc?.close?.(); this.rpc = null; this.live.clear(); this.rolloutCache.clear(); this.#reading.clear(); this.#imageHints.clear(); this.mode = 'closed'; }
}
