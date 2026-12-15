import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import {
  chmodSync, linkSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, renameSync,
  rmSync, statSync, symlinkSync, truncateSync, writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { Files } from '../server/files.mjs';

function fixture(t) {
  const base = mkdtempSync(join(tmpdir(), 'jarvis-files-'));
  t.after(() => rmSync(base, { recursive: true, force: true }));
  const cwd = join(base, '设计 项目');
  mkdirSync(cwd);
  const files = new Files({ roots: [cwd] });
  return { base, cwd, files };
}

test('list nested directories, preserve BOM and permissions, download binary data', async t => {
  const { cwd, files } = fixture(t);
  mkdirSync(join(cwd, '成果'));
  const name = '成果/第一稿.md';
  const initial = '\uFEFF作品\r\n';
  const fullPath = join(cwd, name);
  writeFileSync(fullPath, initial);
  chmodSync(fullPath, 0o640);
  const read = await files.read(cwd, name);
  assert.equal(read.text, initial);
  assert.equal(read.revision, createHash('sha256').update(initial).digest('hex'));
  const saved = await files.write(cwd, name, read.text + '完成', read.revision);
  assert.equal(saved.revision, (await files.read(cwd, name)).revision);
  assert.equal(readFileSync(fullPath, 'utf8'), initial + '完成');
  assert.equal(statSync(fullPath).mode & 0o777, 0o640);
  const blob = Buffer.from([0, 1, 128, 213, 255]);
  await files.upload(cwd, '图片.png', blob);
  assert.deepEqual(await files.download(cwd, '图片.png'), blob);
  await assert.rejects(files.read(cwd, '图片.png'), { status: 415 });
  const { entries } = await files.list(cwd);
  assert.deepEqual(entries.map(e => [e.name, e.type]), [['成果', 'dir'], ['图片.png', 'file']]);
  assert.equal(entries[1].size, blob.length);
  assert.ok(entries[1].mtime > 1e12);
  assert.deepEqual((await files.list(cwd, '成果')).entries.map(e => e.name), ['第一稿.md']);
});

test('deny unregistered roots, traversal, hidden and credential files, links and FIFOs', async t => {
  const { cwd, files, base } = fixture(t);
  const privateDir = join(base, 'outside');
  mkdirSync(privateDir);
  const target = join(privateDir, 'info.txt');
  writeFileSync(target, 'outside');
  symlinkSync(privateDir, join(cwd, 'linked-directory'));
  symlinkSync(target, join(cwd, 'linked-file'));
  linkSync(target, join(cwd, 'hard-file'));
  execFileSync('mkfifo', [join(cwd, 'pipe')]);
  mkdirSync(join(cwd, '.git'));
  for (const name of ['.env', 'id_ed25519', 'credentials.json', 'private.pem', 'secret-token.txt'])
    writeFileSync(join(cwd, name), 'private');
  await assert.rejects(files.list(privateDir), { status: 403 });
  await assert.rejects(files.list(cwd, 'linked-directory'), { status: 403 });
  await assert.rejects(files.upload(cwd, 'linked-directory/new.txt', Buffer.from('x')), { status: 403 });
  for (const path of ['../outside/info.txt', 'sub/../info.txt', target, '', 'missing//file',
    'C:\\file', '.git/config', '.env', 'id_ed25519', 'credentials.json', 'private.pem',
    'secret-token.txt', 'linked-directory/info.txt', 'linked-file', 'hard-file', 'pipe']) {
    await assert.rejects(files.download(cwd, path), { status: 403 }, path);
  }
  assert.deepEqual((await files.list(cwd)).entries, []);
  assert.equal(readFileSync(target, 'utf8'), 'outside');
  renameSync(cwd, join(base, 'old'));
  mkdirSync(cwd);
  await assert.rejects(files.list(cwd), { status: 403 });
});

test('concurrent edits and uploads cannot silently overwrite each other', async t => {
  const { cwd, files } = fixture(t);
  const path = 'note.txt';
  const fullPath = join(cwd, path);
  const contenders = ['one', 'two', 'three'];
  async function assertOneWinner(operation) {
    const results = await Promise.allSettled(contenders.map(operation));
    assert.equal(results.filter(result => result.status === 'fulfilled').length, 1);
    for (const result of results.filter(result => result.status === 'rejected'))
      assert.equal(result.reason.status, 409);
    assert.deepEqual(readdirSync(cwd), [path]);
  }
  await assertOneWinner(text => files.upload(cwd, path, Buffer.from('upload-' + text)));
  const { revision } = await files.read(cwd, path);
  await assertOneWinner(text => files.write(cwd, path, text, revision));
  assert.ok(contenders.includes(readFileSync(fullPath, 'utf8')));
  await assert.rejects(files.write(cwd, path, 'stale', revision), { status: 409 });
  await assert.rejects(files.write(cwd, path, 'missing'), { status: 409 });
  await assert.rejects(files.upload(cwd, path, Buffer.alloc(0)), { status: 409 });
  chmodSync(fullPath, 0o400);
  const latest = await files.read(cwd, path);
  await assert.rejects(files.write(cwd, path, 'edit', latest.revision), { status: 403 });
});

test('reject malformed text and enforce byte limits before allocating transfers', async t => {
  const { cwd, files } = fixture(t);
  const path = 'oversize.txt';
  writeFileSync(join(cwd, path), Buffer.from([0xff]));
  await assert.rejects(files.read(cwd, path), { status: 415 });
  await assert.rejects(files.write(cwd, path, '坏'.repeat(400000), null), { status: 413 });
  truncateSync(join(cwd, path), 32 * 1024 ** 2 + 1);
  await assert.rejects(files.read(cwd, path), { status: 413 });
  await assert.rejects(files.download(cwd, path), { status: 413 });
  await assert.rejects(files.upload(cwd, 'new', Buffer.alloc(32 * 1024 ** 2 + 1)), { status: 413 });
  assert.deepEqual(readdirSync(cwd), [path]);
});
