import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, mkdir, rm, writeFile, symlink, realpath } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { EventEmitter } from 'node:events';
import { PassThrough, Writable } from 'node:stream';
import { Codex, deniedRequest } from '../server/codex.mjs';

const ID = '00000000-0000-4000-8000-000000000001';
const TURN = '00000000-0000-4000-8000-000000000002';
const OTHER = '00000000-0000-4000-8000-000000000003';

async function fixture(t, { mode = 'proxy', state = 'idle', turns = [], override } = {}) {
  const dir = await realpath(await mkdtemp(path.join(tmpdir(), 'jarvis-codex-test-')));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const project = path.join(dir, 'project'); await mkdir(project);
  const thread = { id: ID, cwd: project, name: '测试项目', status: { type: state }, updatedAt: 1700000000, canAcceptDirectInput: true,
    environments: [{ environmentId: 'local', cwd: project, runtimeWorkspaceRoots: [project] }] };
  const calls = [], queued = [];
  const policyResult = () => ({ thread: { ...thread }, cwd: project, approvalPolicy: 'never', approvalsReviewer: 'user',
    runtimeWorkspaceRoots: [project], sandbox: { type: 'workspaceWrite', writableRoots: [project], networkAccess: false, excludeSlashTmp: true, excludeTmpdirEnvVar: true } });
  const rpc = { close() {}, async request(method, params) {
    calls.push({ method, params });
    if (override) { const value = await override(method, params, { thread, calls, policyResult }); if (value !== undefined) return value; }
    if (method === 'thread/list') return { data: [{ ...thread }], nextCursor: null };
    if (method === 'thread/read') return { thread: structuredClone(thread) };
    if (method === 'thread/turns/list') return { data: structuredClone(turns), nextCursor: null };
    if (method === 'thread/queue/list') return { data: structuredClone(queued), nextCursor: null };
    if (method === 'thread/loaded/list') return {data:thread.status.type === 'notLoaded'?[]:[thread.id],nextCursor:null};
    if (method === 'thread/queue/add') { const q={id:OTHER,input:params.input,clientUserMessageId:params.clientUserMessageId}; queued.push(q);return {queuedSubmission:q}; }
    if (method === 'thread/start' || method === 'thread/resume') return policyResult();
    if (method === 'turn/start') { thread.status = { type: 'active' }; turns.splice(0, turns.length, { id: TURN, status: 'inProgress', items: [] }); return { turn: { id: TURN } }; }
    if (method === 'turn/steer') return { turnId: params.expectedTurnId };
    if (method === 'turn/interrupt') return {};
    throw new Error('未预期的方法 ' + method);
  } };
  const codex = new Codex({ roots: [project], rpc, mode, codexHome: path.join(dir,'synthetic-codex') });
  t.after(() => codex.close());
  return { codex, thread, calls, project, dir, turns, rpc, policyResult };
}

test('授权项目筛选，时间单位为毫秒；无授权项目不连接任何进程', async t => {
  const f = await fixture(t);
  assert.equal((await f.codex.list()).threads[0].updatedAt, 1700000000000);
  f.thread.cwd = f.dir;
  assert.deepEqual((await f.codex.list()).threads, []);
  assert.deepEqual(await new Codex({ roots: [], spawnProcess() { throw new Error('不得启动'); } }).list(), { mode: 'no-projects', threads: [] });
});

test('桌面会话超千条时继续翻页，跳过子任务并拒绝循环游标', async t=>{
  const f=await fixture(t,{override(method,params,{thread}){
    if(method!=='thread/list')return;
    const page=Number(params.cursor||0);
    if(page===10)return {data:[{...thread,status:{type:'active'}},
      {...thread,id:'child',source:{subAgent:{}}}],nextCursor:null};
    return {data:Array.from({length:100},(_,i)=>({...thread,id:'row-'+(page*100+i)})),nextCursor:String(page+1)};
  }});
  const {threads}=await f.codex.list();
  assert.equal(threads.length,1001);
  assert.deepEqual(threads.filter(t=>t.status==='active').map(t=>t.id),[ID]);
  const cycle=await fixture(t,{override(method,params){
    if(method==='thread/list')return {data:[],nextCursor:params.cursor==='a'?'b':'a'};
  }});
  await assert.rejects(cycle.codex.list(),/分页/);
});

test('列表不会因一次开始通知永久显示执行中',async t=>{
  const f=await fixture(t);
  f.codex.onNotification('turn/started',{threadId:ID,turn:{id:TURN}});
  const started=(await f.codex.list()).threads[0];
  assert.equal(started.status,'active');
  assert.equal(started.canSend,false);
  assert.equal(started.canSteer,false);
  f.codex.live.get(ID).at=Date.now()-30_000;
  assert.equal((await f.codex.list()).threads[0].status,'idle');
});

test('只读历史不调用 resume；公开项目变更与命令，不公开 reasoning', async t => {
  const f = await fixture(t, { turns: [{ id: TURN, status: 'completed', items: [
    { id: 'a', type: 'userMessage', content: [{ type: 'text', text: '修复登录' }] },
    { id: 'b', type: 'reasoning', summary: ['私有推理'], content: ['绝不能显示'] },
    { id: 'c', type: 'agentMessage', text: '已完成', phase: 'final_answer' },
    { id: 'd', type: 'commandExecution', command: 'npm test', aggregatedOutput: 'passed' },
    { id: 'e', type: 'fileChange', changes: [{ path: 'app.js', diff: '+ fixed' }] },
    { id: 'f', type: 'agentMessage', text: '隐藏分析', phase: 'analysis' },
  ] }] });
  const result = await f.codex.read(ID);
  assert.deepEqual(result.items.map(i => i.type), ['user', 'assistant', 'command', 'file']);
  assert.ok(!JSON.stringify(result).includes('私有推理'));
  assert.ok(f.calls.every(c => ['thread/read', 'thread/turns/list', 'thread/queue/list'].includes(c.method)));
});

test('新任务和空闲追加使用受限工作区、禁网、不提权', async t => {
  const f = await fixture(t);
  const result = await f.codex.send({ id: ID, text: '检查代码' });
  assert.deepEqual(result, { id: ID, turnId: TURN });
  const resume = f.calls.find(c => c.method === 'thread/resume').params;
  const start = f.calls.find(c => c.method === 'turn/start').params;
  assert.equal(resume.sandbox, 'workspace-write'); assert.equal(resume.approvalPolicy, 'never');
  assert.equal(start.sandboxPolicy.networkAccess, false);
  assert.deepEqual(start.sandboxPolicy.writableRoots, [f.project]);
  assert.deepEqual(start.runtimeWorkspaceRoots, [f.project]);
  assert.deepEqual(start.environments, [{ environmentId: 'local', cwd: f.project, runtimeWorkspaceRoots: [f.project] }]);
});

test('托管实例新建任务在客户端重新读取后仍可同轮补充和停止', async t => {
  const f = await fixture(t, { mode: 'managed' });
  const result = await f.codex.send({ cwd: f.project, text: '创建测试任务' });
  assert.equal(result.id, ID);
  assert.equal((await f.codex.read(ID)).thread.canSteer, true);
  await f.codex.send({ id: ID, text: '加上说明', expectedTurnId: TURN });
  await f.codex.interrupt({ id: ID, expectedTurnId: TURN });
  assert.equal(f.calls.filter(c => c.method === 'turn/start').length, 1);
  assert.equal(f.calls.filter(c => c.method === 'turn/steer').length, 1);
});

test('代理已确认活跃轮使用 expectedTurnId，绝不另开 resume', async t => {
  const f = await fixture(t, { state: 'active', turns: [{ id: TURN, status: 'inProgress', items: [] }] });
  await assert.rejects(f.codex.send({ id: ID, text: '追加' }), /活跃轮次/);
  await assert.rejects(f.codex.send({ id: ID, text: '追加', expectedTurnId: OTHER }), /活跃轮次/);
  await f.codex.send({ id: ID, text: '追加', expectedTurnId: TURN });
  assert.equal(f.calls.find(c => c.method === 'turn/steer').params.expectedTurnId, TURN);
  assert.ok(!f.calls.some(c => c.method === 'thread/resume' || c.method === 'turn/start'));
});

test('本地第二个实例不能把未知或外部 active/idle 当作自己的任务', async t => {
  for (const state of ['notLoaded', 'idle', 'active']) {
    const f = await fixture(t, { mode: 'managed', state, turns: [{ id: TURN, status: 'inProgress', items: [] }] });
    assert.equal((await f.codex.read(ID)).thread.canSend, false);
    await assert.rejects(f.codex.send({ id: ID, text: '继续', expectedTurnId: state === 'active' ? TURN : undefined }));
    assert.ok(!f.calls.some(c => c.method === 'thread/resume' || c.method.startsWith('turn/')));
  }
});

test('旧轮次已结束时不将 steer 降级为新任务', async t => {
  const f = await fixture(t);
  await assert.rejects(f.codex.send({ id: ID, expectedTurnId: TURN, text: '补充' }), /已经结束/);
  await assert.rejects(f.codex.interrupt({ id: ID, expectedTurnId: TURN }), /轮次不匹配/);
  assert.ok(!f.calls.some(c => c.method.startsWith('turn/')));
});

test('恢复期间线程目录或实际权限变化时拒绝执行', async t => {
  const f = await fixture(t, { override(method, params, f) {
    if (method === 'thread/resume') { const r = f.policyResult(); r.sandbox.writableRoots.push('/'); return r; }
  } });
  await assert.rejects(f.codex.send({ id: ID, text: '继续' }), /权限/);
  assert.ok(!f.calls.some(c => c.method === 'turn/start'));
  f.thread.cwd = '/';
  await assert.rejects(f.codex.read(ID), /未授权/);
});

test('新建必须启用受限本地环境，拒绝空环境或远程环境', async t => {
  for (const environmentId of [null, 'remote-untrusted']) {
    const f = await fixture(t, { override(method, params, f) {
      if (method === 'thread/start') {
        assert.equal(params.environments[0].environmentId, 'local');
        const r = f.policyResult();
        r.thread.environments = environmentId ? [{ environmentId, cwd: r.cwd, runtimeWorkspaceRoots: [r.cwd] }] : [];
        return r;
      }
    } });
    await assert.rejects(f.codex.send({ cwd: f.project, text: '新建' }), /本地工作环境/);
    assert.ok(!f.calls.some(c => c.method === 'turn/start'));
  }
});

test('恢复之后他方开始任务时，不启动并行轮次', async t => {
  const f = await fixture(t, { override(method, params, f) {
    if (method === 'thread/resume') { const r = f.policyResult(); f.thread.status = { type: 'active' }; return r; }
  } });
  await assert.rejects(f.codex.send({ id: ID, text: '继续' }), /状态发生变化/);
  assert.ok(!f.calls.some(c => c.method === 'turn/start'));
});

test('同一线程重复点击不会并行恢复；异常启动不自动重试', async t => {
  let release;
  const gate = new Promise(resolve => { release = resolve; });
  const f = await fixture(t, { override: async method => { if (method === 'thread/resume') await gate; } });
  const first = f.codex.send({ id: ID, text: '继续' });
  await assert.rejects(f.codex.send({ id: ID, text: '重复' }), /重复发送/);
  release(); await first;
  assert.equal(f.calls.filter(c => c.method === 'thread/resume').length, 1);
  const bad = await fixture(t, { override(method) { if (method === 'turn/start') throw new Error('超时'); } });
  await assert.rejects(bad.codex.send({ id: ID, text: '继续' }), /超时/);
  await assert.rejects(bad.codex.send({ id: ID, text: '重复' }), /空闲/);
  assert.equal(bad.calls.filter(c => c.method === 'turn/start').length, 1);
});

test('路径符号链接不能把授权扩展到其他项目', async t => {
  const f = await fixture(t);
  const external = path.join(f.dir, 'other'); await mkdir(external);
  const link = path.join(f.project, 'escape'); await symlink(external, link);
  await assert.rejects(f.codex.send({ cwd: link, text: '写入' }), /未授权/);
  await assert.rejects(f.codex.send({ id: ID, cwd: external, text: '写入' }), /未授权/);
});

test('明确拒绝命令、文件和额外权限申请', () => {
  assert.deepEqual(deniedRequest('item/commandExecution/requestApproval'), { decision: 'decline' });
  assert.deepEqual(deniedRequest('item/fileChange/requestApproval'), { decision: 'decline' });
  assert.deepEqual(deniedRequest('item/permissions/requestApproval'), { permissions: {}, scope: 'turn' });
  assert.equal(deniedRequest('unknownPrivilegedOperation'), null);
});

test('外部会话仅用原 UUID 的 RPC 队列，不 spawn CLI、不 resume、不假称已执行', async t => {
  const f = await fixture(t);
  f.codex.spawnProcess = () => { throw Error('排队禁止启动 CLI'); };
  const result = await f.codex.queue({ id: ID, text: '稍后处理', requestId: TURN });
  assert.deepEqual(result, { id: ID, queued: true, submissionId: OTHER, requestId: TURN });
  const add=f.calls.find(c=>c.method==='thread/queue/add');
  assert.deepEqual(add.params,{threadId:ID,input:[{type:'text',text:'稍后处理',text_elements:[]}],clientUserMessageId:TURN});
  assert.equal(f.calls.filter(c => c.method === 'thread/read').length, 2);
  assert.ok(!f.calls.some(c=>c.method==='thread/resume'||c.method==='turn/start'));
  await assert.rejects(f.codex.queue({ id: '会话名称', text: '不能排队' }), /完整 UUID/);
});

test('只读 SQLite 与日志降级明确未知状态和最近事件，不暴露私有响应', async t => {
  const f = await fixture(t);
  const { DatabaseSync } = await import('node:sqlite');
  const home = path.join(f.dir, 'codex'); await mkdir(path.join(home, 'sessions'), { recursive: true });
  const file = path.join(home, 'sessions', 'rollout.jsonl');
  await writeFile(file, [
    { type: 'event_msg', timestamp: '2026-12-15T09:00:00Z', payload: { type: 'task_started', turn_id: TURN } },
    { type: 'response_item', payload: { type: 'message', role: 'assistant', content: [{ type: 'text', text: '隐藏内容' }] } },
    { type: 'event_msg', payload: { type: 'item_completed', item: { type: 'AgentMessage', id: 'public', phase: 'final_answer', content: [{ text: '公开结果' }] } } },
    { type: 'event_msg', payload: { type: 'item_completed', item: { type: 'Reasoning', id: 'secret', raw_content: ['私有内容'] } } },
    { type: 'event_msg', timestamp: '2026-12-15T09:01:00Z', payload: { type: 'task_complete', turn_id: TURN } },
  ].map(x => JSON.stringify(x)).join('\n'));
  const db = new DatabaseSync(path.join(home, 'state_5.sqlite'));
  db.exec('CREATE TABLE threads (id TEXT, cwd TEXT, title TEXT, rollout_path TEXT, archived INTEGER, updated_at INTEGER)');
  db.prepare('INSERT INTO threads VALUES(?, ?, ?, ?, 0, 1700000000)').run(ID, f.project, '历史', file); db.close();
  f.codex.rpc = null; f.codex.mode = 'readonly-history'; f.codex.codexHome = home;
  const listed = await f.codex.list(); assert.equal(listed.threads[0].status, 'unknown');
  assert.equal(listed.threads[0].lastEvent, 'completed'); assert.equal(listed.threads[0].inferred, true);
  const read = await f.codex.read(ID); assert.deepEqual(read.items.map(i => i.text), ['公开结果']);
  await assert.rejects(f.codex.send({ id: ID, text: '继续' }), /只读历史/);
});

test('优先 proxy 握手；代理失败后 stdio；close 拒绝全部挂起请求', async t => {
  const f = await fixture(t); const attempts = []; let lastChild;
  const spawnProcess = (exe, args) => {
    attempts.push(args); const child = new EventEmitter(); child.stdout = new PassThrough(); child.stderr = new PassThrough();
    child.stdin = new Writable({ write(chunk, encoding, callback) {
      const m = JSON.parse(chunk.toString()); callback();
      if (m.method === 'initialize' && args.includes('proxy')) process.nextTick(() => child.emit('exit', 1));
      else if (m.method === 'initialize') process.nextTick(() => child.stdout.write(JSON.stringify({ id: m.id, result: {} }) + '\n'));
      else if (m.method === 'thread/list') process.nextTick(() => child.stdout.write(JSON.stringify({ id: m.id, result: { data: [], nextCursor: null } }) + '\n'));
    } });
    child.kill = () => { child.emit('exit', 0); return true; }; lastChild = child; return child;
  };
  const codex = new Codex({ roots: [f.project], spawnProcess, timeoutMs: 1000, codexHome: path.join(f.dir,'synthetic-codex') });
  assert.deepEqual(await codex.list(), { mode: 'managed', threads: [] });
  assert.equal(attempts[0][1], 'proxy'); assert.ok(attempts[1].includes('--stdio'));
  const pending = codex.request('thread/read', { threadId: ID });
  await new Promise(resolve => setImmediate(resolve)); codex.close();
  await assert.rejects(pending, /连接中断/); assert.equal(lastChild.stdin.destroyed, true);
  await assert.rejects(codex.list(), /已关闭/);
});
