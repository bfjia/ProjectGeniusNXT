/**
 * Changes to files. Callers must already have passed the Access check.
 *
 * All under /private/@api/files/<section>/<path>:
 *   PUT                          upload (If-None-Match: * refuses to replace)
 *   DELETE                       delete one file, returns { folder } to show next
 *   GET ?folder                  count the files in <path>/, returns { files, markers, before }
 *   DELETE ?folder&before=…      delete a batch of them, returns { deleted, kept, after, folder };
 *                                repeat with &after=… until after is null
 *   POST ?newfolder=<name>        make a folder inside <path>/
 *   POST ?move=<section>/<path>  move or rename; never replaces
 *   POST ?parts                  start a large upload, returns { id }
 *   PUT ?id=…&part=1             upload one part
 *   POST ?id=…                   finish, with the list of parts as JSON
 *   DELETE ?id=…                 give up on a large upload
 */

import { encodePath } from './pages.js';
import {
  MAX_REQUEST, SECTIONS, StoreError, cancelParts, countFolder, deleteFile, deleteFolderBatch, folderExists, exists, finishParts, isMarker, makeFolder, moveFile, nearestFolder, pathProblem, startParts, writeFile, writePart,
} from './store.js';

const json = (data, status = 200) =>
  new Response(JSON.stringify(data), {
    status,
    headers: { 'Content-Type': 'application/json', 'X-Content-Type-Options': 'nosniff' },
  });

function parseTarget(target) {
  const slash = (target || '').indexOf('/');
  const section = slash > 0 ? target.slice(0, slash) : '';
  if (!SECTIONS.includes(section)) throw new StoreError(400, 'Choose the public or private section.');
  return { section, path: target.slice(slash + 1) };
}

function checkName({ path }) {
  const problem = pathProblem(path);
  if (problem) throw new StoreError(400, problem);
}

const address = ({ section, path }) =>
  (section === 'public' ? '/content/' : '/private/') + path.split('/').map(encodeURIComponent).join('/');

/** "a/b/" as "a/b". The section itself isn't a folder, so it can't be deleted. */
function folderPath({ path }) {
  if (!path.endsWith('/')) throw new StoreError(400, 'That isn’t a folder.');
  const folder = path.slice(0, -1);
  checkName({ path: folder });
  return folder;
}

/** Folders have their own requests, so a folder's marker can't be deleted or moved like a file. */
function checkFile({ path }) {
  if (isMarker(path)) throw new StoreError(400, 'That’s a folder, not a file.');
}

const cutoff = (value) => {
  if (!/^\d{1,15}$/.test(value || '')) throw new StoreError(400, 'Count the files in the folder first.');
  return Number(value);
};

/** Where the signed-in browser shows the nearest folder above `path` that still has files */
const folderAddress = async (env, section, path) =>
  (section === 'public' ? '/private/@public/' : '/private/') + encodePath(await nearestFolder(env, section, path));

/** R2 needs to know the size up front. This also keeps the body streaming, so memory use stays low. */
function checkBody(request) {
  const header = request.headers.get('Content-Length');
  const size = Number(header);
  if (header === null || !Number.isInteger(size)) throw new StoreError(411, 'The upload didn’t say how big it is.');
  if (size > MAX_REQUEST) throw new StoreError(413, `Send files over ${MAX_REQUEST / 1e6} MB in parts.`);
  return size === 0 ? new Uint8Array(0) : request.body;
}

export async function handleApi(request, env, url, target) {
  // Browsers send Origin with every change. Another site's page, or a sandboxed document, won't match.
  const origin = request.headers.get('Origin');
  if (origin !== null && origin !== url.origin) return json({ error: 'Changes only work from this site.' }, 403);

  try {
    const file = parseTarget(target);
    const q = url.searchParams;
    const id = q.get('id');
    const { section, path } = file;
    const keep = request.headers.get('If-None-Match') === '*';

    if (q.has('folder')) {
      const dir = folderPath(file);
      if (request.method === 'GET') {
        return json(await countFolder(env, section, dir, q.has('before') ? cutoff(q.get('before')) : undefined));
      }
      if (request.method === 'DELETE') {
        const batch = await deleteFolderBatch(env, section, dir, cutoff(q.get('before')), q.get('after'));
        // The folder itself is still there if it has newer files
        return json({ ...batch, folder: batch.after === null ? await folderAddress(env, section, `${dir}/file`) : null });
      }
      return new Response('Method not allowed', { status: 405, headers: { Allow: 'GET, DELETE' } });
    }
    if (request.method === 'PUT' && id) {
      const part = Number(q.get('part'));
      if (!Number.isInteger(part) || part < 1 || part > 10000) throw new StoreError(400, 'Unknown part number.');
      return json(await writePart(env, section, path, id, part, checkBody(request)));
    }
    if (request.method === 'PUT') {
      checkName(file);
      const body = checkBody(request);
      const old = await exists(env, section, path);
      if (old && keep) throw new StoreError(412, `“${path}” already exists.`);
      await writeFile(env, section, path, body);
      return json({ url: address(file), created: !old }, old ? 200 : 201);
    }
    if (request.method === 'DELETE') {
      if (id) {
        await cancelParts(env, section, path, id);
        return json({ ok: true });
      }
      checkFile(file);
      // R2 has no real folders or links: only a file with exactly this key can match
      if (!(await exists(env, section, path))) throw new StoreError(404, 'That file no longer exists.');
      await deleteFile(env, section, path);
      return json({ ok: true, folder: await folderAddress(env, section, path) });
    }
    if (request.method === 'POST' && q.has('newfolder')) {
      const name = q.get('newfolder');
      if (name.includes('/')) throw new StoreError(400, 'A folder name can’t contain “/”.');
      const made = (path === '' ? '' : `${folderPath(file)}/`) + name;
      checkName({ path: made });
      if ((await exists(env, section, made)) || (await folderExists(env, section, made))) throw new StoreError(409, `“${name}” already exists here.`);
      await makeFolder(env, section, made);
      return json({ ok: true }, 201);
    }
    if (request.method === 'POST' && q.has('move')) {
      checkFile(file);
      const to = parseTarget(q.get('move'));
      checkName(to);
      if (await exists(env, to.section, to.path)) throw new StoreError(412, `“${to.path}” already exists in ${to.section}.`);
      await moveFile(env, file, to);
      return json({ url: address(to) });
    }
    if (request.method === 'POST' && q.has('parts')) {
      checkName(file);
      if (keep && (await exists(env, section, path))) throw new StoreError(412, `“${path}” already exists.`);
      return json({ id: await startParts(env, section, path) });
    }
    if (request.method === 'POST' && id) {
      await finishParts(env, section, path, id, await request.json());
      return json({ url: address(file), created: true });
    }
    return new Response('Method not allowed', { status: 405, headers: { Allow: 'PUT, POST, DELETE' } });
  } catch (err) {
    if (err instanceof StoreError) return json({ error: err.message }, err.status);
    console.error(`content: ${err.stack || err}`);
    return json({ error: 'The storage didn’t accept that. Please try again.' }, 502);
  }
}
