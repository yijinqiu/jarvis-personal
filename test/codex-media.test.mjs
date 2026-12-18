import test from 'node:test';
import assert from 'node:assert/strict';
import {mkdir, mkdtemp, realpath, rm, symlink, writeFile} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {Codex} from '../server/codex.mjs';

const image = 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/w8AAwMCAO+nmJ8AAAAASUVORK5CYII=';
const url = 'data:image/png;base64,' + image;
const id = 'thread';
const turnId = 'turn';
const user = (...content) => ({id:'message', type:'userMessage', content});
const note = id => ({id, type:'agentMessage', phase:'commentary', text:id});
const ref = (itemId='message', index=0) => ({turnId, itemId, index, sourceKey:'attachment:0'});
const ask = () => user({type:'text', text:'比对两张图。'}, {type:'image', imageRef:ref('message',1)});
const reply = {id:'answer', type:'agentMessage', text:'完成', phase:'final_answer'};
const generated = {id:'art', type:'imageGeneration', status:'completed', imageRef:{...ref('art'),sourceKey:null}};

async function fixture(t, items, options={}) {
  const root = await realpath(await mkdtemp(join(tmpdir(), 'jarvis-thread-media-')));
  t.after(() => rm(root,{recursive:true,force:true}));
  const cwd = join(root,'project');
  await mkdir(cwd);
  const turns = [{id:turnId, status:'completed', items}];
  const thread = {id, cwd, status:{type:'active'}};
  const calls = [];
  const rpc = {async request(method, params) {
    calls.push({method, params});
    if (method === 'thread/read') return {thread:{...thread, id:params.threadId}};
    if (method === 'thread/turns/list') return {data:structuredClone(turns)};
    if (method === 'thread/images/read') {
      if (options.onImage) return options.onImage(thread);
      return params.itemId === 'art' ? {result:image} : {url};
    }
    if (method === 'thread/items/list' || method === 'thread/items/read') return {data:options.data};
    throw new Error(method);
  }};
  const codex = new Codex({roots:[cwd], rpc, codexHome:join(root,'codex')});
  t.after(() => codex.close());
  const read = async () => (await codex.read(id,{compact:true})).items;
  const clicked = () => calls.filter(c => c.method === 'thread/images/read').map(c => c.params);
  return {read, clicked, codex, cwd, root, calls, turns, thread};
}

test('精简会话仅传公开消息和稳定图片标识，单击才读取一张，未授权或错会话不读取', async t => {
  const f = await fixture(t,[
    ask(), note('检查中'), {id:'stage',type:'plan',text:'计划'},
    {id:'cmd',type:'commandExecution',command:'secret'}, {type:'fileChange',changes:[{path:'secret'}]},
    {type:'imageView',path:'secret'}, {type:'reasoning',summary:['secret']},
    {...note('secret'),phase:'analysis'}, {...note('secret'),moderation:{display:{mode:'hide'}}},
    {...generated, revisedPrompt:'secret', savedPath:'secret'}, reply
  ]);
  const items = await f.read();
  assert.deepEqual(items.map(i=>i.text),['比对两张图。','检查中','计划','','完成']);
  assert.deepEqual(items.map(i=>i.phase).filter(Boolean),['commentary','final_answer']);
  assert.doesNotMatch(JSON.stringify(items), /secret|base64|attachment:0|imageRef/);
  assert.deepEqual(items,await f.read());
  assert.ok(f.calls.filter(c => c.method === 'thread/turns/list').every(c => c.params.deferImages && c.params.itemsView === 'summary'));
  const uploaded = items[0].images[0].ref;
  assert.match(uploaded, /^[\w-]{43}$/);
  await assert.rejects(f.codex.readImage(id,'/tmp/file.png'));
  await assert.rejects(f.codex.readImage('other',uploaded),{status:404});
  assert.equal(f.clicked().length,0);
  assert.deepEqual((await f.codex.readImage(id,uploaded)).bytes,Buffer.from(image,'base64'));
  assert.deepEqual(f.clicked(),[{threadId:id,...ref('message',1)}]);
  await f.codex.readImage(id,items[3].images[0].ref);
  assert.deepEqual(f.clicked()[1],{threadId:id,turnId,itemId:'art',index:0});
  f.turns[0].items[0].content[1].imageRef.sourceKey = 'changed-source';
  await assert.rejects(f.codex.readImage(id,uploaded),{status:404});
  f.thread.cwd = f.root;
  await assert.rejects(f.codex.readImage(id,uploaded),/未授权/);
  assert.equal(f.clicked().length,2);
});

test('任务运行时补取最新公开进展，不显示命令输出，不重复返回摘要已有消息', async t => {
  const data = [note('最新进展'),{type:'commandExecution',command:'secret'},note('开始'),ask()].map(item=>({turnId,item}));
  data.push({turnId:'other',item:note('secret')});
  const f = await fixture(t,[ask()],{data});
  f.turns[0].status = 'inProgress';
  assert.deepEqual((await f.read()).map(i=>i.text),['比对两张图。','开始','最新进展']);
  const page = f.calls.find(c=>c.method==='thread/items/list').params;
  assert.equal(page.turnId,turnId);
  assert.equal(page.deferImages,true);
  assert.equal(page.deferOutput.commandExecution,true);
  assert.equal(page.deferOutput.mcpToolCall,true);
  assert.equal(f.clicked().length,0);
});

test('桌面任务在另一进程标成中断，或完成后缺少元数据，仍显示原轮公开进展',async t=>{
  const data=[{turnId,item:note('最新进展')},{turnId,item:{type:'commandExecution',id:'secret',command:'private'}}]
  const f=await fixture(t,[ask()],{data})
  f.turns[0].status='interrupted'
  assert.deepEqual((await f.read()).map(i=>i.text),['比对两张图。','最新进展'])
  f.turns[0].status='completed'
  f.turns[0].items.push(reply)
  f.turns[0].metadata={data:[]}
  assert.deepEqual((await f.read()).map(i=>i.text),['比对两张图。','最新进展','完成'])
  assert.equal(f.clicked().length,0)
})

test('完结摘要只按公开记录 ID 取关键进度与生成图，不读取私有记录', async t => {
  const notes = ['一','二','三','四','五'];
  const data = [...notes.map(note),generated].map(item=>({turnId,item}));
  data.push({turnId:'other',item:note('secret')}, {turnId,item:{...note('secret'),phase:'analysis'}});
  const f = await fixture(t,[ask(),reply],{data});
  f.turns[0].metadata = {data:[
    ...notes.map(sourceItemId=>({sourceItemId,turnId,record:{type:'commentary'}})),
    {sourceItemId:'art',turnId,record:{type:'generatedImage'}},
    {sourceItemId:'hidden',turnId,record:{type:'reasoning'}},
    {sourceItemId:'command',turnId,record:{type:'command'}},
    {sourceItemId:'secret',turnId:'other',record:{type:'commentary'}}
  ]};
  const items = await f.read();
  assert.deepEqual(items.map(i=>i.text),['比对两张图。','一','四','五','','完成']);
  assert.equal(items[4].images.length,1);
  assert.deepEqual(f.calls.find(c=>c.method==='thread/items/read').params.itemIds,['一','四','五','art']);
  assert.equal(f.clicked().length,0);
});

test('早于最近八次进度补取的生成图保留入口，点击只核对目标公开项，缺失或跨轮次均拒绝', async t => {
  const options = {data:[]};
  const f = await fixture(t,[reply],options);
  f.turns[0].metadata = {data:[{turnId,sourceItemId:'art',record:{type:'generatedImage',status:'completed'}}]};
  for (let n = 0; n < 8; n++) f.turns.unshift({id:'new'+n,items:[],metadata:{
    data:[{turnId:'new'+n,sourceItemId:'note',record:{type:'commentary'}}]}});
  const [item] = await f.read();
  const imageId = item.images[0].ref;
  assert.equal(f.clicked().length,0);
  assert.equal(f.calls.filter(c=>c.method==='thread/items/read').length,8);
  for (const data of [[], [{turnId:'other',item:generated}], [{turnId,item:{...generated,status:'failed'}}],
    [{turnId,item:{...generated,type:'imageView'}}], [{turnId,item:{...generated,imageRef:ref('other')}}]]) {
    options.data = data;
    await assert.rejects(f.codex.readImage(id,imageId),{status:404});
  }
  assert.equal(f.clicked().length,0);
  options.data = [{turnId,item:generated}];
  assert.deepEqual((await f.codex.readImage(id,imageId)).bytes,Buffer.from(image,'base64'));
  assert.deepEqual(f.clicked(),[{threadId:id,turnId,itemId:'art',index:0}]);
});

test('只读降级仅解析明确公开的事件，图片数据不进入缓存、文本或工具输出', async t => {
  const f = await fixture(t,[]);
  f.codex.rpc = null;
  await mkdir(join(f.codex.codexHome,'sessions'),{recursive:true});
  const file = join(f.codex.codexHome,'sessions','history.jsonl');
  f.codex.historyRows = async () => [{id,cwd:f.cwd,rollout_path:file}];
  const event = item => ({type:'event_msg',payload:{type:'item_completed',thread_id:id,turn_id:turnId,item}});
  const rows = [
    {type:'response_item',payload:{role:'user',type:'message',content:[{type:'input_text',text:'secret environment'}]}},
    {type:'event_msg',payload:{type:'user_message',message:'旧版',images:[url]}},
    event(user({type:'image',image_url:url})),event({...note('进展'),text:'公开 '+url}),
    event({type:'imageGeneration',status:'completed',id:'art',result:image}),
    event({type:'commandExecution',command:'secret'}), event(reply)
  ];
  await writeFile(file,rows.map(r=>JSON.stringify(r)).join('\n'));
  const items = await f.read();
  assert.deepEqual(items.map(i=>i.text),['旧版','','公开 [内嵌图片]','','完成']);
  for (const item of items.filter(i=>i.images)) {
    assert.deepEqual((await f.codex.readImage(id,item.images[0].ref)).bytes,Buffer.from(image,'base64'));
  }
  assert.doesNotMatch(JSON.stringify([items,...f.codex.rolloutCache.values()]),/secret|iVBOR|base64/);
  await writeFile(file,JSON.stringify(event(reply)));
  await assert.rejects(f.codex.readImage(id,items[1].images[0].ref),{status:404});
});

test('本地图片受项目目录和文件组件检查，网络图片、错误索引和链接目标不读取', async t => {
  const f = await fixture(t,[]);
  const file = join(f.cwd,'preview.png');
  const outside = join(f.root,'unshared.png');
  await writeFile(file,Buffer.from(image,'base64'));
  await writeFile(outside,Buffer.from(image,'base64'));
  await symlink(outside,join(f.cwd,'symlink.png'));
  f.turns[0].items = [user({type:'localImage',path:file},{type:'localImage',path:outside},
    {type:'image',url:'https://example.invalid/photo.png'}, {type:'image',imageRef:ref('message',0)},
    {type:'localImage',path:'symlink.png'})];
  const [item] = await f.read();
  assert.equal(item.images.length,2);
  assert.doesNotMatch(JSON.stringify(item),/\.png/);
  assert.deepEqual((await f.codex.readImage(id,item.images[0].ref)).bytes,Buffer.from(image,'base64'));
  await assert.rejects(f.codex.readImage(id,item.images[1].ref));
  assert.equal(f.clicked().length,0);
});

test('拒绝过大图片和外部 URL，读取中目录变化也不返回图片', async t => {
  const options = {onImage:()=>({url:'https://example.invalid/preview.png'})};
  const f = await fixture(t,[ask()],options);
  const imageId = (await f.read())[0].images[0].ref;
  await assert.rejects(f.codex.readImage(id,imageId),{status:404});
  options.onImage = () => ({url:'data:image/png;base64,'+'A'.repeat(16*1024*1024+4)});
  await assert.rejects(f.codex.readImage(id,imageId),{status:413});
  options.onImage = thread => { thread.cwd=f.root; return {url}; };
  await assert.rejects(f.codex.readImage(id,imageId),/未授权/);
});
