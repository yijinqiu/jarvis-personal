import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, mkdir, realpath, writeFile, appendFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { Codex } from '../server/codex.mjs';

const ID = '00000000-0000-4000-8000-000000000101';
const TURN = '00000000-0000-4000-8000-000000000102';
const NEXT = '00000000-0000-4000-8000-000000000103';
const OUTSIDE = '00000000-0000-4000-8000-000000000104';
const TIME = Date.now();
const event = (type, offset = 0, turn = TURN, extra = {}) => ({
  type: 'event_msg', timestamp: new Date(TIME + offset).toISOString(),
  payload: { type, turn_id: turn, ...extra },
});
const jsonl = values => values.map(v => typeof v === 'string' ? v : JSON.stringify(v)).join('\n') + '\n';

/** All state belongs to a freshly created temporary directory. This fixture
 * never reads the real CODEX_HOME or starts Codex, a shell, or any model turn. */
async function fixture(t, { entries = [], mode = 'managed', status = 'notLoaded', turns = [], projected, updatedAt = TIME } = {}) {
  const dir = await realpath(await mkdtemp(path.join(tmpdir(), 'jarvis-status-sync-')));
  const project = path.join(dir, 'project'), other = path.join(dir, 'not-authorized');
  const home = path.join(dir, 'synthetic-codex'), sessions = path.join(home, 'sessions');
  await Promise.all([mkdir(project), mkdir(other), mkdir(sessions, { recursive: true })]);
  const log = path.join(sessions, 'synthetic-rollout.jsonl');
  await writeFile(log, jsonl(entries));
  const indexFile = path.join(home, 'state_5.sqlite'), projectionFile = path.join(home, 'thread_history_1.sqlite');
  const db = new DatabaseSync(indexFile);
  db.exec('CREATE TABLE threads (id TEXT, cwd TEXT, title TEXT, rollout_path TEXT, archived INTEGER, updated_at INTEGER, updated_at_ms INTEGER)');
  const insert = db.prepare('INSERT INTO threads VALUES (?, ?, ?, ?, 0, ?, ?)');
  insert.run(ID, project, '合成外部任务', log, Math.floor(updatedAt / 1000), updatedAt);
  insert.run(OUTSIDE, other, '不得显示的项目', log, Math.floor(TIME / 1000), TIME);
  db.close();
  function projectTurns(values) {
    const projection = new DatabaseSync(projectionFile);
    try {
      projection.exec('CREATE TABLE IF NOT EXISTS thread_turns (thread_id TEXT, turn_id TEXT, status TEXT, started_at REAL, completed_at REAL, rollout_ordinal INTEGER)');
      projection.exec('DELETE FROM thread_turns');
      const write = projection.prepare('INSERT INTO thread_turns VALUES (?, ?, ?, ?, ?, ?)');
      for (const [i, turn] of values.entries()) write.run(turn.threadId || ID, turn.id || TURN,
        turn.status || 'inProgress', (turn.startedAt ?? TIME) / 1000,
        turn.completedAt === undefined || turn.completedAt === null ? null : turn.completedAt / 1000, turn.ordinal ?? i + 1);
    } finally { projection.close(); }
  }
  if (projected) projectTurns(projected);
  const thread = { id: ID, cwd: project, name: '合成外部任务', status: { type: status }, updatedAt: TIME / 1000, canAcceptDirectInput: true };
  const calls = [];
  const rpc = { close() {}, async request(method, params) {
    calls.push({ method, params: structuredClone(params) });
    if (method === 'thread/list') {
      assert.deepEqual(params.cwd, [project]);
      return { data: [structuredClone(thread), { ...structuredClone(thread), id: OUTSIDE, cwd: other }], nextCursor: null };
    }
    if (method === 'thread/read') return { thread: structuredClone(thread) };
    if (method === 'thread/queue/list') return { data: [], nextCursor: null };
    if (method === 'thread/turns/list') return { data: structuredClone(turns), nextCursor: null };
    throw Error(`测试禁止操作真实任务：${method}`);
  } };
  const codex = new Codex({ roots: [project], codexHome: home, rpc, mode,
    spawnProcess() { throw Error('状态测试禁止启动进程'); } });
  if (mode === 'readonly-history') codex.rpc = null;
  t.after(async () => { codex.close(); await rm(dir, { recursive: true, force: true }); });
  return { codex, thread, calls, project, other, log, home, turns, projectTurns,
    updateTime(value) {
      const index = new DatabaseSync(indexFile);
      try { index.prepare('UPDATE threads SET updated_at = ?, updated_at_ms = ? WHERE id = ?').run(Math.floor(value / 1000), value, ID); }
      finally { index.close(); }
    },
    append: values => appendFile(log, jsonl(values)), replace: values => writeFile(log, jsonl(values)) };
}

async function inspect(f) {
  const list = await f.codex.list();
  assert.deepEqual(list.threads.map(thread => thread.id), [ID], '未授权项目不可出现在列表');
  const read = await f.codex.read(ID);
  return [list.threads[0], read.thread];
}

function assertExternal(thread, active) {
  if (active) assert.equal(thread.status, 'active');
  else assert.notEqual(thread.status, 'active');
  assert.equal(thread.inferred, true);
  assert.equal(thread.canSend, false);
  assert.equal(thread.canSteer, false);
}

test('未加载和非持有空闲会话显示新近外部执行，投影 started_at 按秒处理', async t => {
  for (const status of ['notLoaded', 'idle']) {
    // A stale index must not hide a recently started turn in the projection.
    const f = await fixture(t, { status, updatedAt: TIME - 600_000,
      projected: [{ status: 'inProgress', startedAt: TIME - 30_000 }] });
    for (const thread of await inspect(f)) assertExternal(thread, true);
    await assert.rejects(f.codex.send({ id: ID, text: '仅合成测试，不可执行', expectedTurnId: TURN }));
    await assert.rejects(f.codex.interrupt({ id: ID, expectedTurnId: TURN }));
    assert.ok(f.calls.every(call => ['thread/list', 'thread/read', 'thread/turns/list', 'thread/queue/list'].includes(call.method)));
  }
});

test('新近 updated_at_ms 可续接长期运行状态，双重陈旧记录不可冒充正在执行', async t => {
  const f = await fixture(t, { mode: 'readonly-history',
    projected: [{ status: 'inProgress', startedAt: TIME - 600_000 }] });
  for (const thread of await inspect(f)) assertExternal(thread, true);
  f.updateTime(TIME - 240_000);
  for (const thread of await inspect(f)) assertExternal(thread, false);
});

test('较新的 completed、interrupted、failed 投影覆盖旧 active 和未收尾日志', async t => {
  for (const status of ['completed', 'interrupted', 'failed']) {
    const active = { id: TURN, status: 'inProgress', startedAt: TIME - 20_000, ordinal: 1 };
    const f = await fixture(t, { entries: [event('task_started', -20_000)], projected: [active] });
    for (const thread of await inspect(f)) assertExternal(thread, true);
    f.projectTurns([active, { id: NEXT, status, startedAt: TIME - 10_000, completedAt: TIME - 5000, ordinal: 2 }]);
    for (const thread of await inspect(f)) assertExternal(thread, false);
  }
});

test('已有 completed_at 的 inProgress 投影不被认作运行', async t => {
  const f = await fixture(t, { projected: [{ status: 'inProgress', startedAt: TIME - 10_000, completedAt: TIME - 5000 }] });
  for (const thread of await inspect(f)) assertExternal(thread, false);
});

test('无投影时新鲜 task_started 提供推测，task_complete 和陈旧 started 取消活动状态', async t => {
  for (const mode of ['managed', 'readonly-history']) {
    const f = await fixture(t, { mode, entries: [event('task_started', -10_000)] });
    for (const thread of await inspect(f)) assertExternal(thread, true);
    await f.append([event('task_complete', -1000)]);
    for (const thread of await inspect(f)) assertExternal(thread, false);
    // A fresh index update alone is not evidence that a stale fallback event is running.
    await f.replace([event('task_started', -240_000)]);
    for (const thread of await inspect(f)) assertExternal(thread, false);
  }
});

test('无投影时 turn_aborted 停止推测，损坏日志不凭空产生运行状态', async t => {
  const f = await fixture(t, { entries: [event('task_started', -10_000), event('turn_aborted', -1000)] });
  for (const thread of await inspect(f)) assertExternal(thread, false);
  await f.replace(['{"type":"event_msg","payload":', event('token_count', -500)]);
  for (const thread of await inspect(f)) assertExternal(thread, false);
});

test('外部投影不能扩大授权范围或将别的会话轮次归给当前会话', async t => {
  for (const mode of ['managed', 'readonly-history']) {
    const f = await fixture(t, { mode, projected: [{ threadId: OUTSIDE, status: 'inProgress' }] });
    for (const thread of await inspect(f)) assertExternal(thread, false);
    await assert.rejects(f.codex.read(OUTSIDE));
  }
});

test('合成外部任务状态不解锁控制，不启动恢复或新轮次', async t => {
  for (const mode of ['managed', 'readonly-history']) {
    const f = await fixture(t, { mode, entries: [event('task_started')] });
    const listed = await f.codex.list();
    assert.deepEqual(listed.threads.map(thread => thread.id), [ID]);
    const { thread } = await f.codex.read(ID);
    assert.equal(thread.canSend, false);
    assert.equal(thread.canSteer, false);
    await assert.rejects(f.codex.send({ id: ID, text: '不可执行的合成输入', expectedTurnId: TURN }));
    await assert.rejects(f.codex.interrupt({ id: ID, expectedTurnId: TURN }));
    assert.ok(f.calls.every(call => ['thread/list', 'thread/read', 'thread/turns/list', 'thread/queue/list'].includes(call.method)));
  }
});

test('外部执行状态不把原始响应、私有推理或工具参数带到客户端', async t => {
  const f = await fixture(t, { mode: 'readonly-history', entries: [
    event('task_started'),
    { type: 'response_item', payload: { type: 'message', role: 'assistant', content: [{ text: 'SYNTHETIC_PRIVATE_RESPONSE' }] } },
    event('item_completed', 100, TURN, { item: { type: 'Reasoning', id: 'private', content: ['SYNTHETIC_PRIVATE_REASONING'] } }),
    event('tool_started', 200, TURN, { arguments: 'SYNTHETIC_TOOL_ARGUMENTS' }),
    event('item_completed', 300, TURN, { item: { type: 'AgentMessage', id: 'public', phase: 'final_answer', text: '合成公开结果' } }),
    event('task_complete', 400),
  ] });
  const result = await f.codex.read(ID);
  assert.deepEqual(result.items.map(item => item.text), ['合成公开结果']);
  assert.doesNotMatch(JSON.stringify(result), /SYNTHETIC_PRIVATE|SYNTHETIC_TOOL_ARGUMENTS/);
});

test('仅状态同步按项目汇总，不返回路径、会话名、主键或子任务',async t=>{
  const f=await fixture(t,{projected:[{},{threadId:OUTSIDE}]});
  const db=new DatabaseSync(path.join(f.home,'state_5.sqlite'));
  db.exec('ALTER TABLE threads ADD COLUMN source TEXT');
  await writeFile(path.join(f.home,'.codex-global-state.json'),JSON.stringify({'local-projects':{fixture:{rootPaths:[f.other]}}}));
  const report=await f.codex.statusOnly();
  assert.deepEqual(report,[{name:path.basename(f.other),active:1,updatedAt:TIME}]);
  assert.ok(!JSON.stringify(report).includes(f.other));
  await writeFile(path.join(f.home,'.codex-global-state.json'),'{}');
  assert.deepEqual(await f.codex.statusOnly(),[{name:'未归入项目',active:1,updatedAt:TIME}]);
  db.prepare('UPDATE threads SET source=? WHERE id=?').run('{"subagent":{}}',OUTSIDE);
  db.close();
  assert.deepEqual(await f.codex.statusOnly(),[]);
});

test('匿名同步合并已登记和无项目会话，过滤已授权、已归档、子会话和过期任务', async t => {
  const f=await fixture(t,{projected:[{}, {threadId:OUTSIDE}, {threadId:'scratch'}, {threadId:'nested'},
    {threadId:'archived'}, {threadId:'old',startedAt:TIME-1_000_000}]});
  await writeFile(path.join(f.home,'.codex-global-state.json'),JSON.stringify({'local-projects':{fixture:{rootPaths:[f.other]}}}));
  const db=new DatabaseSync(path.join(f.home,'state_5.sqlite'));
  try {
    db.exec("CREATE TABLE thread_spawn_edges (child_thread_id TEXT); INSERT INTO thread_spawn_edges VALUES ('nested')");
    const insert=db.prepare('INSERT INTO threads VALUES (?, ?, ?, ?, ?, ?, ?)');
    for(const name of ['scratch','nested','archived','old']){
      const ts=name==='old'?TIME-1_000_000:TIME;
      insert.run(name,path.join(f.home,name),'不可见标题',f.log,Number(name==='archived'),Math.floor(ts/1000),ts);
    }
  }finally{db.close()}
  const report=await f.codex.statusOnly({anonymous:true});
  assert.deepEqual(report,[{name:'其他工作区',active:2,updatedAt:TIME}]);
  assert.deepEqual((await f.codex.statusOnly()).map(v=>v.active),[1,1]);
  assert.equal(f.calls.length,0);
});

test('匿名汇总不会把缺少桌面投影当作确认没有运行的任务', async t=>{
  const f=await fixture(t);
  assert.equal(await f.codex.statusOnly({anonymous:true}),null);
});

test('超过千条较新的子任务和陈旧索引不遮挡主任务，未列举的主任务也能只读显示', async t=>{
  const f=await fixture(t,{updatedAt:TIME-600_000, projected:[{},{threadId:OUTSIDE}]});
  const db=new DatabaseSync(path.join(f.home,'state_5.sqlite'));
  try {
    db.exec('ALTER TABLE threads ADD COLUMN source TEXT');
    db.prepare('UPDATE threads SET updated_at=?,updated_at_ms=?').run(Math.floor(TIME/1000)-600,TIME-600_000);
    db.exec('BEGIN');
    const insert=db.prepare('INSERT INTO threads VALUES (?,?,?,?,0,?,?,?)');
    for(let i=0;i<1100;i++) insert.run('child-'+i,f.project,'子任务',f.log,Math.floor(TIME/1000),TIME,'{"subagent":{}}');
    db.exec('COMMIT');
  }finally{db.close()}
  f.codex.rpc.request=async method=>{
    assert.equal(method,'thread/list');
    return {data:[],nextCursor:null};
  };
  const {threads}=await f.codex.list();
  assert.deepEqual(threads.map(t=>t.id),[ID]);
  assertExternal(threads[0],true);
  assert.deepEqual(await f.codex.statusOnly({anonymous:true}),[{name:'其他工作区',active:1,updatedAt:TIME}]);
  f.codex.rpc=null;
  assert.deepEqual((await f.codex.list()).threads.map(t=>t.id),[ID]);
});

test('长任务仅按当前轮次的最新工作项更新时间续期，完成后立即停止统计',async t=>{
  const old=TIME-600_000,projected=[{startedAt:old},{threadId:OUTSIDE,startedAt:old}];
  const f=await fixture(t,{updatedAt:old,projected});
  const db=new DatabaseSync(path.join(f.home,'state_5.sqlite'));
  db.prepare('UPDATE threads SET updated_at=?,updated_at_ms=?').run(old/1000,old);
  db.close();
  const projection=new DatabaseSync(path.join(f.home,'thread_history_1.sqlite'));
  projection.exec('CREATE TABLE thread_items(thread_id TEXT,turn_id TEXT,created_at_ms INTEGER,completed_at_ms INTEGER,item_json TEXT)');
  const add=projection.prepare('INSERT INTO thread_items VALUES (?,?,?,?,?)');
  try {
    add.run(ID,NEXT,old,TIME,'不可见数据');
    add.run(OUTSIDE,NEXT,TIME,null,'不可见数据');
    for(const thread of await inspect(f))assertExternal(thread,false);
    assert.deepEqual(await f.codex.statusOnly({anonymous:true}),[]);
    add.run(ID,TURN,old,TIME,'不可见数据');
    add.run(OUTSIDE,TURN,TIME,null,'不可见数据');
    for(const thread of await inspect(f)){
      assertExternal(thread,true);
      assert.equal(thread.observedAt,TIME);
      assert.ok(!JSON.stringify(thread).includes('不可见数据'));
    }
    assert.deepEqual(await f.codex.statusOnly({anonymous:true}),[{name:'其他工作区',active:1,updatedAt:TIME}]);
    f.projectTurns(projected.map(p=>({...p,status:'completed',completedAt:TIME})));
    for(const thread of await inspect(f))assertExternal(thread,false);
    assert.deepEqual(await f.codex.statusOnly({anonymous:true}),[]);
  }finally{projection.close()}
});

test('仅有旧式事件日志时，续期证据必须来自同一轮次，不能单靠日志文件变化', async t=>{
  const f=await fixture(t,{entries:[event('task_started',-600_000),event('token_count',-1000,NEXT)]});
  for(const thread of await inspect(f))assertExternal(thread,false);
  await f.append([event('item_completed',-500)]);
  for(const thread of await inspect(f))assertExternal(thread,true);
  await f.append([event('turn_aborted')]);
  for(const thread of await inspect(f))assertExternal(thread,false);
});

test('代理报告空闲时仍能发现其他运行实例持有的活跃任务，不能据此另起一轮',async t=>{
  const f=await fixture(t,{mode:'proxy',status:'idle',projected:[{}]});
  for(const thread of await inspect(f))assertExternal(thread,true);
  await assert.rejects(f.codex.send({id:ID,text:'拒绝执行'}),/活跃轮次/);
  assert.ok(f.calls.every(c=>c.method.startsWith('thread/')&&c.method!=='thread/resume'));
});
