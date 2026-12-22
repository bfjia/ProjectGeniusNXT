/**
 * Tests for deleting and uploading shared files. Run in WSL: node --test dev/content.test.mjs
 * The server tests go through dev/worker.js, so the real Access check runs, with an in-memory bucket.
 */

import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';
import vm from 'node:vm';
import worker from './worker.js';

globalThis.caches = { default: { match: async () => undefined, put: async () => {}, delete: async () => true } };

const SITE = 'http://localhost:8788';
const API = '/private/@api/files/';
const MISSING_PAGE = 'missing page';

function setup(...keys) {
  const files = new Map(keys.map((k) => [k, 'x']));
  const CONTENT = {
    head: async (k) => (files.has(k) ? { key: k } : null),
    put: async (k, body) => void files.set(k, await new Response(body).text()),
    delete: async (k) => void files.delete(k),
    get: async (k) => (files.has(k) ? { body: files.get(k), size: files.get(k).length, httpEtag: '"1"', etag: '1', text: async () => files.get(k) } : null),
    list: async ({ prefix, limit = 1000 }) => ({
      objects: [...files.keys()].filter((k) => k.startsWith(prefix)).slice(0, limit).map((key) => ({ key, size: 1 })),
      truncated: false,
    }),
  };
  const env = { CONTENT, ASSETS: { fetch: async () => new Response(MISSING_PAGE) } };
  const send = (method, path, { headers = {}, body, signedIn = true } = {}) =>
    worker.fetch(
      new Request(SITE + path, { method, body, headers: { ...(signedIn && { Cookie: 'dev_access=1' }), ...headers } }),
      env,
      { waitUntil() {} }
    );
  return { files, env, send };
}

test('deletes a nested file and says which folder is left', async () => {
  const { files, send } = setup('private/a/keep.txt', 'private/a/b/1.4.0/schema.json');
  const res = await send('DELETE', `${API}private/a/b/1.4.0/schema.json`, { headers: { Origin: SITE } });
  assert.equal(res.status, 200);
  assert.deepEqual(await res.json(), { ok: true, folder: '/private/a/' });
  assert.deepEqual([...files.keys()], ['private/a/keep.txt']);
});

test('deleting the last file leads back to the top level', async () => {
  const { send } = setup('private/a/b.txt');
  assert.equal((await (await send('DELETE', `${API}private/a/b.txt`)).json()).folder, '/private/');
});

test('deleting a missing file is an error', async () => {
  const { send } = setup('private/a.txt');
  const res = await send('DELETE', `${API}private/b.txt`);
  assert.equal(res.status, 404);
  assert.match((await res.json()).error, /no longer exists/);
});

test('delete only accepts the exact name of a file in a section', async () => {
  const { files, send } = setup('private/a/b.txt', 'other/secret.txt', 'public/c.txt');
  for (const path of [
    'private/', 'private/a', 'private/a/', 'private//a/b.txt', 'other/secret.txt', '/etc/passwd',
    'private/../other/secret.txt', 'private/..%2Fother/secret.txt', 'private/%2e%2e%2fpublic/c.txt', 'private/a/..%2F..%2F..%2Fother%2Fsecret.txt',
  ]) {
    const res = await send('DELETE', API + path);
    assert.ok(res.status >= 400, `${path} returned ${res.status}`);
  }
  assert.equal(files.size, 3);
});

test('another site can’t delete or upload', async () => {
  const { files, send } = setup('private/a.txt');
  for (const Origin of ['https://evil.example', 'null']) {
    assert.equal((await send('DELETE', `${API}private/a.txt`, { headers: { Origin } })).status, 403);
    assert.equal((await send('PUT', `${API}private/b.txt`, { headers: { Origin, 'Content-Length': '1' }, body: 'x' })).status, 403);
  }
  assert.deepEqual([...files.keys()], ['private/a.txt']);
});

test('without a valid Access token the API refuses in JSON', async () => {
  const { files, env, send } = setup('private/a.txt');
  assert.equal((await send('DELETE', `${API}private/a.txt`, { signedIn: false })).status, 401);
  // Straight to the site's own worker, past the pretend sign-in
  const { default: site } = await import('../worker/index.js');
  const res = await site.fetch(
    new Request(`${SITE}${API}private/a.txt`, { method: 'DELETE', headers: { 'Cf-Access-Jwt-Assertion': 'made.up.token' } }),
    { ...env, ACCESS_TEAM_DOMAIN: 'https://local-access.invalid', ACCESS_AUD: 'local-preview' },
    { waitUntil() {} }
  );
  assert.equal(res.status, 403);
  assert.match((await res.json()).error, /sign in again/);
  assert.equal(files.size, 1);
});

test('the page has the cap and no folder upload, and nested files still open', async () => {
  const { send } = setup('private/a/b/c.json');
  const html = await (await send('GET', '/private/')).text();
  assert.match(html, /data-max-files="10"/);
  assert.doesNotMatch(html, /webkitdirectory|name="tree"/);
  assert.match(await (await send('GET', '/private/a/b/')).text(), /data-delete="private\/a\/b\/c\.json"/);
  assert.equal((await send('GET', '/private/a/b/c.json')).status, 200);
});

// The page script, with just enough of a page for the upload form

function openPage(respond) {
  const make = () => {
    const on = {};
    const node = {
      on, kids: [], textContent: '', dataset: {}, classList: { add() {}, remove() {} },
      append(...kids) { this.kids.push(...kids); kids.forEach((k, i) => { if (typeof k === 'object') k.previousSibling = kids[i - 1]; }); },
      addEventListener: (type, fn) => { on[type] = fn; },
      replaceWith() {},
    };
    return node;
  };
  const drop = make();
  const input = Object.assign(make(), { closest: () => drop, value: '' });
  const form = Object.assign(make(), { dataset: { max: '1000', maxFiles: '10' }, elements: { section: { value: 'private' }, folder: { value: '' }, files: input } });
  const progress = make();
  const problem = make();
  const ids = { 'cb-upload': form, 'cb-progress': progress, 'cb-problem': problem };
  const sent = [];
  vm.runInNewContext(readFileSync(new URL('../assets/js/content.js', import.meta.url), 'utf8'), {
    document: { getElementById: (id) => ids[id] || null, createElement: make, addEventListener() {} },
    window: { addEventListener() {} },
    confirm: () => true,
    fetch: async (url) => { sent.push(url); return respond(url); },
  });
  const settle = () => new Promise((ok) => setTimeout(ok, 20));
  const files = (n) => Array.from({ length: n }, (_, i) => ({ name: `f${i}.txt`, size: 1 }));
  return {
    sent, problem, files,
    results: () => progress.kids.map((li) => li.kids[1].textContent),
    pick: async (n) => { input.files = files(n); input.on.change(); await settle(); },
    drop: async (list, folder = false) => {
      const items = list.map(() => ({ kind: 'file', webkitGetAsEntry: () => ({ isDirectory: folder }) }));
      drop.on.drop({ preventDefault() {}, dataTransfer: { items, files: list } });
      await settle();
    },
  };
}

const created = () => Response.json({ url: '/private/x' }, { status: 201 });

test('10 files upload, with one request each', async () => {
  const page = openPage(created);
  await page.pick(10);
  assert.equal(page.sent.length, 10);
  assert.deepEqual([...new Set(page.results())], [' was added.']);
  assert.equal(page.problem.textContent, '');
});

test('11 files upload nothing, picked or dropped', async () => {
  const page = openPage(created);
  await page.pick(11);
  assert.match(page.problem.textContent, /Nothing was uploaded: you chose 11 files, and the limit is 10/);
  page.problem.textContent = '';
  await page.drop(page.files(11));
  assert.match(page.problem.textContent, /limit is 10/);
  assert.equal(page.sent.length, 0);
});

test('a second batch counts files still uploading', async () => {
  const page = openPage(() => new Promise(() => {}));
  await page.pick(6);
  await page.pick(5);
  assert.match(page.problem.textContent, /while 6 are still uploading/);
  assert.equal(page.results().length, 6);
});

test('a dropped folder is refused', async () => {
  const page = openPage(created);
  await page.drop(page.files(1), true);
  assert.match(page.problem.textContent, /folders can’t be uploaded/);
  assert.equal(page.sent.length, 0);
});

test('each kind of failure gets its own message', async () => {
  const html = (status, headers) => () => new Response('<html>', { status, headers });
  const cases = [
    [html(429), /Too many requests.*Wait a minute/],
    [html(429, { 'Retry-After': '10' }), /Wait 10 seconds/],
    [html(401), /sign in again/],
    [() => ({ type: 'opaqueredirect', ok: false, status: 0, json: async () => { throw new Error(); } }), /sign in again/],
    [html(403), /Cloudflare blocked/],
    [html(503), /error 503/],
    [() => { throw new TypeError('Failed to fetch'); }, /connection failed/],
    [() => Response.json({ error: 'Too long.' }, { status: 400 }), /Too long\./],
  ];
  for (const [respond, expected] of cases) {
    const page = openPage(respond);
    await page.pick(1);
    assert.match(page.results()[0], expected);
    if (!String(expected).includes('sign in')) assert.doesNotMatch(page.results()[0], /sign in/);
  }
});
