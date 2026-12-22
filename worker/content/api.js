/**
 * Changes to files. Callers must already have passed the Access check.
 *
 * All under /private/@api/files/<section>/<path>:
 *   PUT                          upload (If-None-Match: * refuses to replace)
 *   DELETE                       delete one file, returns { folder } to show next
 *   POST ?move=<section>/<path>  move or rename; never replaces
 *   POST ?parts                  start a large upload, returns { id }
 *   PUT ?id=…&part=1             upload one part
 *   POST ?id=…                   finish, with the list of parts as JSON
 *   DELETE ?id=…                 give up on a large upload
 */

import { encodePath } from './pages.js';
import {
  MAX_REQUEST, SECTIONS, StoreError, cancelParts, deleteFile, exists, finishParts, moveFile, nearestFolder, pathProblem, startParts, writeFile, writePart,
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
      // R2 has no real folders or links: only a file with exactly this key can match
      if (!(await exists(env, section, path))) throw new StoreError(404, 'That file no longer exists.');
      await deleteFile(env, section, path);
      const folder = await nearestFolder(env, section, path);
      return json({ ok: true, folder: (section === 'public' ? '/private/@public/' : '/private/') + encodePath(folder) });
    }
    if (request.method === 'POST' && q.has('move')) {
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
