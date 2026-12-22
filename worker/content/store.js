/**
 * Files in the R2 bucket (binding: CONTENT). Keys start with public/ or private/.
 * A key ending in "/" is an empty marker that keeps a folder made on the page; it's never shown as a file.
 * Every key is built from a section chosen by the route, so a request can't cross into the other one.
 */

export const SECTIONS = ['public', 'private'];

/** Largest single request Cloudflare accepts on the Free and Pro plans; bigger files go up in parts */
export const MAX_REQUEST = 100 * 1000 * 1000;
export const MAX_FILE = 2 * 1000 * 1000 * 1000;
/** Most files the page uploads at once. Each file is its own request, so only the page can count them. */
export const MAX_FILES = 10;

/** How long visitors may see an old version of the public file list */
const LIST_SECONDS = 60;

export const isMarker = (path) => path.endsWith('/');

export class StoreError extends Error {
  constructor(status, message) {
    super(message);
    this.status = status;
  }
}

/** Keys on a made-up host: visitors can't request them, only this code can. */
export const cacheKey = (path) => new Request(`https://content-cache.invalid/${path}`);

function bucket(env) {
  if (!env.CONTENT) throw new StoreError(503, 'Content isn’t set up yet.');
  return env.CONTENT;
}

async function listAll(env, section) {
  const prefix = `${section}/`;
  const files = [];
  let cursor;
  do {
    const page = await bucket(env).list({ prefix, cursor });
    for (const o of page.objects) files.push({ path: o.key.slice(prefix.length), size: o.size });
    cursor = page.truncated ? page.cursor : undefined;
  } while (cursor);
  return files.filter((f) => f.path);
}

/**
 * Files in one section, with paths relative to it. The public list is cached for visitors;
 * `fresh` skips that. The private list is always fresh and never cached. Folder markers are only
 * in fresh lists, so visitors don't see empty folders.
 */
export async function listSection(env, ctx, section, { fresh = false } = {}) {
  if (section !== 'public' || fresh) return listAll(env, section);

  const key = cacheKey('list/public');
  const hit = await caches.default.match(key);
  if (hit) return hit.json();
  const files = (await listAll(env, 'public')).filter((f) => !isMarker(f.path));
  ctx.waitUntil(
    caches.default.put(key, new Response(JSON.stringify(files), { headers: { 'Cache-Control': `max-age=${LIST_SECONDS}` } }))
  );
  return files;
}

async function changed(section) {
  if (section === 'public') await caches.default.delete(cacheKey('list/public'));
}

/** `headers` may carry Range and If-None-Match from the browser. */
export function readFile(env, section, path, headers) {
  return bucket(env).get(`${section}/${path}`, headers ? { range: headers, onlyIf: headers } : undefined);
}

/** Checks a path for a new file. Returns an error message, or '' when it's fine. */
export function pathProblem(path) {
  const parts = path.split('/');
  if (new TextEncoder().encode(path).length > 900) return 'That path is too long.';
  for (const p of parts) {
    if (!p.trim()) return 'Folder and file names can’t be empty.';
    // "@" is used for the site's own addresses, and "." and ".." have special meaning in URLs
    if (/^[.@]/.test(p)) return 'Names can’t start with “.” or “@”.';
    if (/[\u0000-\u001f\u007f\\]/.test(p)) return 'Names can’t contain “\\” or control characters.';
  }
  return '';
}

export async function exists(env, section, path) {
  return (await bucket(env).head(`${section}/${path}`)) !== null;
}

export async function writeFile(env, section, path, body) {
  await bucket(env).put(`${section}/${path}`, body);
  await changed(section);
}

/** The deepest folder above `path` that still has files in it, as "a/b/", or "" for the top level. */
export async function nearestFolder(env, section, path) {
  const parts = path.split('/').slice(0, -1);
  for (; parts.length; parts.pop()) {
    const folder = `${parts.join('/')}/`;
    if ((await bucket(env).list({ prefix: `${section}/${folder}`, limit: 1 })).objects.length) return folder;
  }
  return '';
}

export async function folderExists(env, section, path) {
  return (await bucket(env).list({ prefix: `${section}/${path}/`, limit: 1 })).objects.length > 0;
}

export async function makeFolder(env, section, path) {
  await bucket(env).put(`${section}/${path}/`, new Uint8Array(0));
  await changed(section);
}

export async function deleteFile(env, section, path) {
  await bucket(env).delete(`${section}/${path}`);
  await changed(section);
}

/**
 * Counts the files under a folder (no trailing slash), nested ones included, and its folder markers.
 * `before` is the newest upload time among them. Passed back in, it leaves out anything added or replaced since.
 */
export async function countFolder(env, section, path, before = Infinity) {
  const prefix = `${section}/${path}/`;
  let files = 0;
  let markers = 0;
  let newest = 0;
  let cursor;
  do {
    const page = await bucket(env).list({ prefix, cursor });
    for (const { key, uploaded } of page.objects) {
      if (uploaded.getTime() > before) continue;
      if (isMarker(key)) markers++;
      else files++;
      newest = Math.max(newest, uploaded.getTime());
    }
    cursor = page.truncated ? page.cursor : undefined;
  } while (cursor);
  return { files, markers, before: newest };
}

/**
 * Deletes one batch of files and markers under a folder, skipping any uploaded later than `before`.
 * `after` is where the last batch stopped, relative to the folder. The result has the next one,
 * or null when finished. The counts are of files only. It goes by name because a list cursor may not survive deletes.
 */
export async function deleteFolderBatch(env, section, path, before, after) {
  const prefix = `${section}/${path}/`;
  // R2 lists and deletes at most 1000 at a time
  const page = await bucket(env).list({ prefix, limit: 1000, ...(after && { startAfter: prefix + after }) });
  const keys = page.objects.filter((o) => o.uploaded.getTime() <= before).map((o) => o.key);
  if (keys.length) {
    await bucket(env).delete(keys);
    await changed(section);
  }
  const last = page.objects.at(-1);
  const count = (list) => list.filter((key) => !isMarker(key)).length;
  const deleted = count(keys);
  return { deleted, kept: count(page.objects.map((o) => o.key)) - deleted, after: page.truncated && last ? last.key.slice(prefix.length) : null };
}

/**
 * Copies one object with its metadata, never replacing anything. Only 'copied' means the original can go:
 * 'taken' is a name already in use, 'gone' a missing original, and 'changed' one that was replaced meanwhile.
 */
async function copy(env, from, to) {
  const source = await bucket(env).get(from);
  if (!source) return 'gone';
  const { size, etag, httpMetadata, customMetadata, checksums } = source;
  const made = await bucket(env).put(to, size ? source.body : new Uint8Array(0), {
    onlyIf: { etagDoesNotMatch: '*' },
    httpMetadata,
    customMetadata,
    // R2 refuses the copy if its contents don't match. Files uploaded in parts have no MD5.
    ...(checksums?.md5 && { md5: checksums.md5 }),
  });
  if (!made) return 'taken';
  if (made.size !== size) throw new StoreError(502, 'A copy came out incomplete, so the original was kept.');
  const now = await bucket(env).head(from);
  return now && now.etag !== etag ? 'changed' : 'copied';
}

export async function moveFile(env, from, to) {
  const result = await copy(env, `${from.section}/${from.path}`, `${to.section}/${to.path}`);
  if (result === 'gone') throw new StoreError(404, 'That file no longer exists.');
  if (result === 'taken') throw new StoreError(412, `“${to.path}” already exists in ${to.section}.`);
  await changed(to.section);
  if (result === 'changed') throw new StoreError(409, 'That file was replaced while it was moving, so both versions were kept.');
  await deleteFile(env, from.section, from.path);
}

/** Every key in both sections, with what's needed to compare files */
async function listEverything(env) {
  const all = new Map();
  for (const section of SECTIONS) {
    let cursor;
    do {
      const page = await bucket(env).list({ prefix: `${section}/`, cursor });
      for (const { key, size, etag, uploaded } of page.objects) all.set(key, { size, etag, uploaded: uploaded.getTime() });
      cursor = page.truncated ? page.cursor : undefined;
    } while (cursor);
  }
  return all;
}

/** All folders in both sections, as "private/a/", including the sections themselves */
export async function listFolders(env) {
  const folders = new Set(SECTIONS.map((s) => `${s}/`));
  for (const key of (await listEverything(env)).keys()) {
    for (let end = key.lastIndexOf('/'); end > 0; end = key.lastIndexOf('/', end - 1)) {
      const folder = key.slice(0, end + 1);
      if (folders.has(folder)) break;
      folders.add(folder);
    }
  }
  return [...folders].sort((x, y) => x.localeCompare(y, 'en', { numeric: true }));
}

/**
 * Works out a move from what's in the bucket right now. `items` are keys, with a "/" at the end for
 * folders; `to` is a folder. Moved files drop out by themselves, so repeating a move carries on with it.
 */
export async function planMove(env, items, to, before = Infinity) {
  const all = await listEverything(env);
  const folders = [...new Set(items.filter(isMarker))];
  // A selected folder already covers anything selected inside it
  const top = [...new Set(items)].filter((item) => !folders.some((f) => f !== item && item.startsWith(f)));

  const pairs = [];
  const merges = [];
  let missing = 0;
  let newer = 0;
  for (const item of top) {
    const parent = item.slice(0, item.lastIndexOf('/', item.length - 2) + 1);
    const sources = isMarker(item) ? [...all.keys()].filter((k) => k.startsWith(item)) : all.has(item) ? [item] : [];
    if (!sources.length) missing++;
    if (parent === to) continue;
    if (sources.length && isMarker(item)) {
      const target = to + item.slice(parent.length);
      if ([...all.keys()].some((k) => k.startsWith(target))) merges.push(target);
    }
    for (const from of sources) {
      if (all.get(from).uploaded > before) newer += isMarker(from) ? 0 : 1;
      else pairs.push({ from, to: to + from.slice(parent.length), ...all.get(from) });
    }
  }

  const uses = new Map();
  for (const p of pairs) uses.set(p.to, (uses.get(p.to) || 0) + 1);
  const moves = [];
  const conflicts = [];
  for (const p of pairs) {
    const there = all.get(p.to);
    // An identical file is there already, for example from a move that stopped before deleting the original
    p.done = Boolean(there) && there.etag === p.etag && there.size === p.size;
    if (isMarker(p.from) || (uses.get(p.to) === 1 && (!there || p.done))) moves.push(p);
    else conflicts.push(p.from);
  }
  return { moves, conflicts, merges, missing, newer };
}

/** Per request: R2 allows a limited number of calls, and each file takes three plus one delete for all */
const MOVE_FILES = 25;
const MOVE_BYTES = 200 * 1000 * 1000;

/** Moves the first files of a plan. Originals are deleted last, and only those whose copy is safely stored. */
export async function moveBatch(env, moves) {
  const batch = [];
  let bytes = 0;
  for (const m of moves) {
    if (batch.length === MOVE_FILES || (batch.length && bytes + m.size > MOVE_BYTES)) break;
    batch.push(m);
    if (!m.done) bytes += m.size;
  }

  const finished = [];
  let failure = null;
  for (let i = 0; i < batch.length && !failure; i += 5) {
    const group = batch.slice(i, i + 5);
    const results = await Promise.allSettled(group.map((m) => (m.done ? 'copied' : copy(env, m.from, m.to))));
    results.forEach((r, n) => {
      if (r.status === 'rejected') failure = r.reason;
      else if (r.value === 'copied') finished.push(group[n].from);
    });
  }
  if (finished.length) await bucket(env).delete(finished);
  await changed('public');
  if (failure) throw failure;
  return finished.filter((key) => !isMarker(key)).length;
}

export async function startParts(env, section, path) {
  return (await bucket(env).createMultipartUpload(`${section}/${path}`)).uploadId;
}

const resume = (env, section, path, id) => bucket(env).resumeMultipartUpload(`${section}/${path}`, id);

export async function writePart(env, section, path, id, number, body) {
  const { partNumber, etag } = await resume(env, section, path, id).uploadPart(number, body);
  return { partNumber, etag };
}

export async function finishParts(env, section, path, id, parts) {
  await resume(env, section, path, id).complete(parts);
  await changed(section);
}

export const cancelParts = (env, section, path, id) => resume(env, section, path, id).abort();
