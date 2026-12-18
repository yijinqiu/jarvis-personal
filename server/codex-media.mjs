import {createHash} from 'node:crypto';
import path from 'node:path';
import {fail} from './access.mjs';
import {Files} from './files.mjs';

const historical = Symbol('generated image metadata');

// "full" in Codex currently inlines even deferred images. Summary pages can
// instead omit commentary, steers and generated images. Fetch only those
// public items by ID, never the text/inputs on a metadata record itself.
export async function completeSummaries(request, threadId, turns) {
  const pending = [];
  for (const [index, turn] of turns.entries()) {
    const current = turn.items ??= [];
    const ids = new Set(current.map(item => item.id));
    const scope = {threadId, turnId:turn.id, deferImages:true,
      deferOutput:{commandExecution:true, mcpToolCall:true}};
    // A separate desktop writer can appear as "interrupted" in this process,
    // and its completed turns can also lack metadata. Recover only recent,
    // bounded public items. Never infer task status or ownership from them.
    if (index < 8 && turn.id && (turn.status === 'inProgress' || turn.metadata?.nextCursor || !turn.metadata?.data?.length)) {
      pending.push((async () => {
        const page = await request('thread/items/list', {...scope, sortDirection:'desc', limit:64});
        const extra = [];
        for (const {turnId, item} of page.data) {
          if (turnId !== turn.id || !item?.id || ids.has(item.id)) continue;
          if (!['agentMessage','userMessage','imageGeneration','plan'].includes(item.type)) continue;
          ids.add(item.id);
          extra.push(item);
        }
        insertBeforeReply(current, extra.reverse());
      })());
      continue;
    }
    const wanted = new Map();
    for (const entry of turn.metadata?.data || []) {
      const {turnId, sourceItemId: id, record} = entry;
      if (turnId !== turn.id || typeof id !== 'string' || !id || ids.has(id)) continue;
      const type = record?.type;
      // Older turns do not need a separate RPC on each refresh. The record
      // is only a placeholder: verify the actual visible item when clicked.
      if (pending.length === 8 || index >= 8 && type === 'generatedImage') {
        if (type === 'generatedImage' && record.status === 'completed' && !record.failure) {
          insertBeforeReply(current, [{type:'imageGeneration', id, status:'completed',
            imageRef:{turnId, itemId:id, index:0}, [historical]:true}]);
          ids.add(id);
        }
        continue;
      }
      if (type === 'generatedImage') wanted.set(id, 'imageGeneration');
      if (type === 'steer' || type === 'steerInlineImage') wanted.set(id, 'userMessage');
      if (index < 8 && type === 'commentary') wanted.set(id, 'agentMessage');
    }
    if (!wanted.size) continue;
    // Same selection as the compact UI: opening milestone, two latest.
    const notes = [...wanted.keys()].filter(k => wanted.get(k) === 'agentMessage');
    for (const id of notes.slice(1,-2)) wanted.delete(id);
    const itemIds = [...wanted.keys()].slice(-100);
    pending.push((async () => {
      const page = await request('thread/items/read', {...scope, itemIds});
      const extra = [];
      for (const {turnId, item} of page.data) {
        if (turnId !== turn.id || !item || !itemIds.includes(item.id) || item.type !== wanted.get(item.id)) continue;
        if (item.type === 'agentMessage' && item.phase !== 'commentary') continue;
        wanted.delete(item.id);
        extra.push(item);
      }
      insertBeforeReply(current, extra);
    })());
  }
  // Unsupported metadata methods must not hide the user's original messages.
  await Promise.allSettled(pending);
}

function insertBeforeReply(items, extra) {
  const final = items.findIndex(i => i.type === 'agentMessage' && i.phase !== 'commentary');
  items.splice(final < 0 ? items.length : final, 0, ...extra);
}

const base64Image = /^data:image\/(?:png|jpe?g|webp|gif);base64,/i;
const fingerprint = s => createHash('sha256').update(s).digest('base64url');
const limit = 12 * 1024 * 1024;
const missing = () => fail('图片不可用，请刷新会话后再试。', 404);

// Hints, not tickets. These opaque IDs only narrow a subsequent authorized
// lookup. Never retain source keys, URLs, local paths, bytes or message text.
export class ImageHints {
  #entries = new Map();
  clear() { this.#entries.clear(); }
  begin(threadId) {
    const now = Date.now();
    for (const [key, entry] of this.#entries)
      if (entry.until <= now || entry.threadId === threadId) this.#entries.delete(key);
  }
  remember(media, turnId, item, visible) {
    const markdown = visible.text.includes('![');
    if (!markdown && !visible.images?.length) return;
    if (![turnId,item.id].every(value => typeof value === 'string' && /^[\w.:-]{1,256}$/.test(value))) return;
    const now = Date.now();
    const entry = {threadId:media.threadId, turnId, itemId:item.id, project:fingerprint(media.cwd), historical:!!item[historical], until:now+120_000};
    const put = (kind, value) => {
      const key = JSON.stringify([media.threadId,kind,value]);
      this.#entries.delete(key);
      if (this.#entries.size >= 1024) this.#entries.delete(this.#entries.keys().next().value);
      this.#entries.set(key,entry);
    };
    if (markdown) put('item',item.id);
    for (const image of visible.images || []) put('image',image.ref);
  }
  get(threadId, kind, value) {
    const key = JSON.stringify([threadId,kind,value]), entry = this.#entries.get(key);
    if (entry?.until > Date.now()) return entry;
    this.#entries.delete(key);
  }
  async lookup(request, {id:threadId, cwd}, hint) {
    if (hint.project !== fingerprint(cwd)) missing();
    const {turnId,itemId} = hint;
    const page = await request('thread/items/read', {threadId, turnId, itemIds:[itemId], deferImages:true,
      deferOutput:{commandExecution:true, mcpToolCall:true}});
    if (page?.data === undefined) return null; // Older RPC, re-read the authorized transcript.
    const result = page.data?.[0], item = result?.item;
    if (page.data?.length !== 1 || result?.turnId !== turnId || item?.id !== itemId) missing();
    if (hint.historical && (item.type !== 'imageGeneration' || !item.imageRef)) missing();
    return item;
  }
}

function decode(data, generated) {
  if (typeof data !== 'string' || !data || !(generated || base64Image.test(data))) missing();
  const value = data.replace(base64Image, '');
  if (value.length > limit / 3 * 4) fail('会话图片预览限 12 MB。', 413);
  if (!value || value.length % 4 === 1 || !/^[a-z0-9+/]+={0,2}$/i.test(value)) missing();
  return Buffer.from(value, 'base64');
}

// Rebuild from a current authorized item on every click, even on a hint hit.
export class TranscriptImages {
  constructor(threadId, cwd, requested, placeholder = false) {
    this.threadId = threadId;
    this.cwd = cwd;
    this.requested = requested;
    this.placeholder = placeholder;
  }

  attachments(item, turnId, itemId, generated) {
    const result = [];
    for (const [index, part] of (generated ? [item] : item.content).entries()) {
      if (!generated && !['image', 'localImage', 'local_image', 'input_image'].includes(part?.type)) continue;
      let source, key;
      const ref = part.imageRef;
      if (ref) {
        if (!turnId || ref.turnId !== turnId || ref.itemId !== itemId || ref.index !== index) continue;
        if (ref.sourceKey != null && (typeof ref.sourceKey !== 'string' || ref.sourceKey.length > 512)) continue;
        source = {historical:part[historical], rpc:{threadId:this.threadId, turnId, itemId, index,
          ...(ref.sourceKey != null ? {sourceKey:ref.sourceKey} : {})}};
        // Old generated-image metadata has no source key. Compare its stable
        // placeholder ID, but always pass the fresh source key to Codex.
        key = ['deferred', this.placeholder && generated ? null : ref.sourceKey];
      } else if (generated && part.result || !generated && (part.url || part.image_url)) {
        const data = generated ? part.result : part.url || part.image_url;
        if (typeof data !== 'string' || !(generated || base64Image.test(data))) continue;
        source = {data};
        key = ['inline', fingerprint(data)];
      } else {
        const file = generated ? part.savedPath || part.saved_path : part.path;
        if (typeof file !== 'string' || !/\.(png|jpe?g|webp|gif)$/i.test(file)) continue;
        const relative = path.relative(this.cwd, path.resolve(this.cwd, file));
        if (!relative || relative.split(path.sep).some(name => name.startsWith('.'))) continue;
        source = {relative};
        key = ['local', relative];
      }
      const hash = fingerprint(JSON.stringify([this.threadId, this.cwd, turnId, itemId, index, generated, key]));
      if (hash === this.requested) this.match = {source, generated};
      result.push({ref:hash, alt:generated ? '生成图片' : '上传图片'});
    }
    return result;
  }

  async resolve(request) {
    if (!this.match) missing();
    const {source, generated} = this.match;
    if (source.relative) return new Files({roots:[this.cwd]}).previewImage(this.cwd, source.relative);
    if (source.data) return decode(source.data, generated);
    if (source.historical) {
      const {threadId, turnId, itemId} = source.rpc;
      const page = await request('thread/items/read', {threadId, turnId, itemIds:[itemId], deferImages:true}).catch(missing);
      const entry = page?.data?.[0], item = entry?.item;
      if (page?.data?.length !== 1 || entry?.turnId !== turnId || item?.id !== itemId ||
          item.type !== 'imageGeneration' || item.status !== 'completed' || item.failure) missing();
      const ref = item.imageRef;
      if (!ref || ref.turnId !== turnId || ref.itemId !== itemId || ref.index !== 0) missing();
      if (ref.sourceKey != null) {
        if (typeof ref.sourceKey !== 'string' || ref.sourceKey.length > 512) missing();
        source.rpc.sourceKey = ref.sourceKey;
      }
    }
    const response = await request('thread/images/read', source.rpc).catch(missing);
    return decode(generated ? response.result : response.url, generated);
  }
}
