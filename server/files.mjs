import { createHash, randomUUID } from 'node:crypto';
import {
  constants as fs, linkSync, lstatSync, realpathSync, renameSync, unlinkSync,
} from 'node:fs';
import { open, opendir } from 'node:fs/promises';
import { homedir } from 'node:os';
import { dirname, isAbsolute, join, parse, sep } from 'node:path';

const MiB = 1024 * 1024;
const TRANSFER_LIMIT = 32 * MiB;
// Darwin sys/fcntl.h: O_NOFOLLOW_ANY rejects symlinks in every path component.
// It cannot be combined with O_NOFOLLOW.
const noFollow = process.platform === 'darwin' ? 0x20000000 : fs.O_NOFOLLOW;
const stat = path => lstatSync(path, { bigint: true });
const digest = bytes => createHash('sha256').update(bytes).digest('hex');
const identity = (a, b) => a.dev === b.dev && a.ino === b.ino;
const unchanged = (a, b) => identity(a, b) && a.ctimeNs === b.ctimeNs && a.size === b.size;

function fail(status, message) { throw Object.assign(new Error(message), { status }); }
const denied = () => fail(403, '该路径未授权或文件受保护');
const changed = () => fail(409, '文件已变更，请重新读取后再保存');

async function safely(operation) {
  try {
    return await operation();
  } catch (err) {
    if (err.status) throw err;
    if (['EACCES', 'EPERM', 'ELOOP', 'ENOTDIR', 'EROFS'].includes(err.code)) denied();
    if (err.code === 'ENOENT') fail(404, '找不到文件或目录');
    if (err.code === 'EEXIST') fail(409, '同名文件已存在');
    if (err.code === 'ENOSPC') fail(507, '磁盘空间不足');
    fail(500, '文件操作失败');
  }
}

const restricted = /^(?:node_modules|keychains?|mobiledevice|private keys?|appdata|ssh|gnupg)$|(?:^|[-_. ])(?:auth|oauth|secrets?|credentials?|passwords?|passwd|tokens?|access[-_]?token|api[-_]?keys?|private[-_]?keys?|id_(?:rsa|dsa|ecdsa|ed25519)|env)(?:$|[-_. ])|\.(?:key|pem|p8|p12|pfx|ppk|kdbx|keychain(-db)?|mobileprovision|provisionprofile)(?:\.|$)/iu;
function allowed(name) {
  if (!name || !name.isWellFormed() || Buffer.byteLength(name) > 255) return false;
  const normalized = name.normalize('NFKC');
  return !/^[.\s]|[.\s]$|[\\/:]|\p{Cc}|\p{Cf}/u.test(normalized) && !restricted.test(normalized);
}

function directory(info) {
  if (!info.isDirectory()) denied();
  return info;
}
const regular = info => info.isFile() && info.nlink === 1n;

// Resolve only relative names inside an exact, pre-registered project.
// Pin the root and parent inode so replacement is detected across awaits.
function resolvePath(roots, cwd, path, listing = false) {
  const root = roots.get(cwd);
  if (!root || typeof path !== 'string') denied();
  const parts = listing && path === '' ? [] : path.split('/');
  if (!parts.every(allowed)) denied();
  const file = listing ? null : parts.pop();
  const check = () => {
    let dir = root.path;
    let info = directory(stat(dir));
    if (!identity(root, info) || realpathSync.native(dir) !== dir) denied();
    for (const part of parts) {
      dir = join(dir, part);
      info = directory(stat(dir));
      if (info.dev !== root.dev) denied();
    }
    return { dir, info };
  };
  const { dir, info } = check();
  return {
    dir,
    target: file ? join(dir, file) : dir,
    verify() { if (!identity(info, check().info)) denied(); },
    inspect() {
      const current = stat(this.target);
      if (!regular(current) || current.dev !== root.dev) denied();
      return current;
    },
  };
}

async function snapshot(path, limit) {
  const before = path.inspect();
  if (before.size > limit) fail(413, limit === MiB ? '文本编辑限 1 MB' : limit === TRANSFER_LIMIT ? '文件传输限 32 MB' : '会话图片预览限 12 MB');
  const handle = await open(path.target, fs.O_RDONLY | noFollow | fs.O_NONBLOCK);
  try {
    if (!unchanged(before, await handle.stat({ bigint: true }))) changed();
    // Never allow a concurrent writer to expand a bounded read.
    const bytes = Buffer.allocUnsafe(Number(before.size));
    for (let offset = 0; offset < bytes.length;) {
      const { bytesRead } = await handle.read(bytes, offset, bytes.length - offset, offset);
      if (!bytesRead) changed();
      offset += bytesRead;
    }
    if (!unchanged(before, await handle.stat({ bigint: true }))) changed();
    path.verify();
    if (!unchanged(before, path.inspect())) changed();
    return { bytes, info: before };
  } finally {
    await handle.close();
  }
}

function decode(bytes) {
  if (!bytes.includes(0)) {
    try {
      return new TextDecoder('utf-8', { fatal: true, ignoreBOM: true }).decode(bytes);
    } catch { /* Invalid UTF-8. */ }
  }
  fail(415, '仅支持编辑 UTF-8 文本，请下载查看');
}

// Publish a fully written sibling. link() creates a new name exclusively.
// For edits, check the previously hashed inode synchronously just before
// rename(), so requests handled by this process cannot race that check.
async function publish(path, bytes, original) {
  const temp = join(path.dir, '.jarvis-' + randomUUID());
  path.verify();
  const handle = await open(temp, fs.O_WRONLY | fs.O_CREAT | fs.O_EXCL | noFollow, 0o600);
  let created;
  try {
    created = await handle.stat({ bigint: true });
    await handle.writeFile(bytes);
    if (original) await handle.chmod(Number(original.mode & 0o777n));
    await handle.sync();
    const final = await handle.stat({ bigint: true });
    path.verify();
    if (!regular(final) || !unchanged(final, stat(temp))) changed();
    if (original) {
      if (!unchanged(original, path.inspect())) changed();
      renameSync(temp, path.target);
      created = null;
    } else {
      linkSync(temp, path.target);
    }
  } finally {
    try {
      if (created) {
        path.verify();
        if (identity(created, stat(temp))) unlinkSync(temp);
      }
    } finally {
      await handle.close();
    }
  }
}

export class Files {
  #roots = new Map();
  constructor({ roots }) {
    for (const cwd of roots) {
      if (typeof cwd !== 'string' || !isAbsolute(cwd)) continue;
      try {
        const info = directory(stat(cwd));
        const path = realpathSync.native(cwd);
        if (path === parse(path).root || path === homedir() || path === dirname(homedir())) continue;
        if (!path.split(sep).slice(1).every(allowed)) continue;
        if (path.startsWith(join(homedir(), 'Library') + sep) || path === join(homedir(), 'Library')) continue;
        if (identity(info, stat(path))) this.#roots.set(cwd, { path, dev: info.dev, ino: info.ino });
      } catch { /* Missing or inaccessible roots stay unavailable. */ }
    }
  }

  list(cwd, path = '') {
    return safely(async () => {
      const location = resolvePath(this.#roots, cwd, path, true);
      const entries = [];
      for await (const { name } of await opendir(location.dir)) {
        if (!allowed(name)) continue;
        let info;
        try { info = stat(join(location.dir, name)); } catch { continue; }
        if (info.dev !== this.#roots.get(cwd).dev || !(info.isDirectory() || regular(info))) continue;
        entries.push({ name, type: info.isDirectory() ? 'dir' : 'file',
          size: Number(info.size), mtime: Number(info.mtimeMs) });
      }
      location.verify();
      entries.sort((a, b) => a.type.localeCompare(b.type) || a.name.localeCompare(b.name, 'zh-CN', { numeric: true }));
      return { entries };
    });
  }

  read(cwd, path) {
    return safely(async () => {
      const { bytes } = await snapshot(resolvePath(this.#roots, cwd, path), MiB);
      return { text: decode(bytes), revision: digest(bytes) };
    });
  }

  write(cwd, path, text, revision) {
    return safely(async () => {
      if (typeof text !== 'string' || !text.isWellFormed() || text.includes('\0')) fail(400, '无效文本');
      if (Buffer.byteLength(text) > MiB) fail(413, '文本编辑限 1 MB');
      const location = resolvePath(this.#roots, cwd, path);
      const { bytes, info } = await snapshot(location, MiB);
      if (revision !== digest(bytes)) changed();
      decode(bytes);
      if (info.uid !== BigInt(process.getuid()) || !(info.mode & 0o200n)) denied();
      const next = Buffer.from(text);
      await publish(location, next, info);
      return { revision: digest(next) };
    });
  }

  upload(cwd, path, buffer) {
    return safely(async () => {
      if (!Buffer.isBuffer(buffer)) fail(400, '上传内容无效');
      if (buffer.length > TRANSFER_LIMIT) fail(413, '文件传输限 32 MB');
      await publish(resolvePath(this.#roots, cwd, path), buffer);
      return { size: buffer.length };
    });
  }

  previewImage(cwd, path) {
    return safely(async () => (await snapshot(resolvePath(this.#roots, cwd, path), 12 * MiB)).bytes);
  }

  download(cwd, path) {
    return safely(async () => (await snapshot(resolvePath(this.#roots, cwd, path), TRANSFER_LIMIT)).bytes);
  }
}
