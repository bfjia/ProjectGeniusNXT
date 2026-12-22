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
  const times = new Map();
  const calls = { delete: [], failDelete: 0 };
  const CONTENT = {
    head: async (k) => (files.has(k) ? { key: k } : null),
    put: async (k, body) => void files.set(k, await new Response(body).text()),
    delete: async (k) => {
      const list = [].concat(k);
      assert.ok(list.length <= 1000, 'R2 deletes at most 1000 files at a time');
      calls.delete.push(list.length);
      if (calls.delete.length === calls.failDelete) throw new Error('storage failed');
      list.forEach((one) => files.delete(one));
    },
    get: async (k) => (files.has(k) ? { body: files.get(k), size: files.get(k).length, httpEtag: '"1"', etag: '1', text: async () => files.get(k) } : null),
    list: async ({ prefix, limit = 1000, cursor = '', startAfter = '' }) => {
      const found = [...files.keys()].sort().filter((k) => k.startsWith(prefix) && k > cursor && k > startAfter);
      const objects = found.slice(0, limit).map((key) => ({ key, size: 1, uploaded: new Date(times.get(key) ?? 1000) }));
      const truncated = found.length > limit;
      return { objects, truncated, ...(truncated && { cursor: objects.at(-1).key }) };
    },
  };
  const env = { CONTENT, ASSETS: { fetch: async () => new Response(MISSING_PAGE) } };
  const send = (method, path, { headers = {}, body, signedIn = true } = {}) =>
    worker.fetch(
      new Request(SITE + path, { method, body, headers: { ...(signedIn && { Cookie: 'dev_access=1' }), ...headers } }),
      env,
      { waitUntil() {} }
    );
  /** Counts, then deletes batch by batch, as the page does */
  const deleteFolder = async (key) => {
    const { files: total, before } = await (await send('GET', `${API}${key}?folder`)).json();
    const batches = [];
    let after = null;
    do {
      const at = after === null ? '' : `&after=${encodeURIComponent(after)}`;
      const res = await send('DELETE', `${API}${key}?folder&before=${before}${at}`, { headers: { Origin: SITE } });
      batches.push({ status: res.status, ...(await res.json()) });
      after = batches.at(-1).after ?? null;
    } while (after !== null);
    return { total, before, batches };
  };
  return { files, times, calls, env, send, deleteFolder };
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

test('deletes a folder with its subfolders, and nothing with a similar name', async () => {
  const others = ['private/a/foo', 'private/a/foo.txt', 'private/a/foobar/x.txt', 'private/foo/x.txt', 'public/a/foo/x.txt'];
  const { files, deleteFolder } = setup('private/a/foo/1.txt', 'private/a/foo/b/c/2.txt', ...others);
  const { total, batches } = await deleteFolder('private/a/foo/');
  assert.equal(total, 2);
  assert.deepEqual(batches, [{ status: 200, deleted: 2, kept: 0, after: null, folder: '/private/a/' }]);
  assert.deepEqual([...files.keys()].sort(), [...others].sort());
});

test('a section, a file or a path with ".." can’t be deleted as a folder', async () => {
  const { files, send } = setup('private/a/b.txt', 'public/c.txt', 'other/d.txt');
  for (const path of [
    '', '/', 'private', 'private/', 'private//', 'public/', 'other/', 'private/a', 'private/a/b.txt', 'private/a//', 'private/a/../',
    'private/../', 'private/..%2F', 'private/a/..%2F..%2Fpublic/', 'private/%2e%2e%2Fother/', 'private/.%2F', 'private/%20/', 'private/a%5C..%5C/',
  ]) {
    for (const method of ['GET', 'DELETE']) {
      const res = await send(method, `${API}${path}?folder&before=9999999999999`);
      assert.equal(res.status, 400, `${method} ${path}`);
    }
  }
  assert.equal(files.size, 3);
});

test('a folder is only deleted with a cutoff from counting it', async () => {
  const { files, send } = setup('private/a/b.txt');
  for (const query of ['?folder', '?folder&before=', '?folder&before=x', '?folder&before=-1', '?folder&before=Infinity']) {
    assert.equal((await send('DELETE', `${API}private/a/${query}`)).status, 400);
  }
  assert.equal(files.size, 1);
});

test('folder deletes need a sign-in and this site’s origin', async () => {
  const { files, send } = setup('private/a/b.txt');
  const path = `${API}private/a/?folder&before=9999999999999`;
  assert.equal((await send('DELETE', path, { signedIn: false })).status, 401);
  assert.equal((await send('GET', path, { signedIn: false })).status, 401);
  assert.equal((await send('DELETE', path, { headers: { Origin: 'https://evil.example' } })).status, 403);
  assert.equal(files.size, 1);
});

const many = (n) => Array.from({ length: n }, (_, i) => `private/big/${i % 7}/${i}.txt`);

test('a big folder takes one request per 1000 files', async () => {
  const { files, calls, deleteFolder } = setup(...many(2500), 'private/keep.txt');
  const { total, batches } = await deleteFolder('private/big/');
  assert.equal(total, 2500);
  assert.deepEqual(calls.delete, [1000, 1000, 500]);
  assert.equal(batches.at(-1).folder, '/private/');
  assert.deepEqual([...files.keys()], ['private/keep.txt']);
});

test('files uploaded or replaced after counting are kept', async () => {
  const { files, times, send, deleteFolder } = setup(...many(1500));
  const { before } = await (await send('GET', `${API}private/big/?folder`)).json();
  for (const key of ['private/big/0/new.txt', 'private/big/0/0.txt']) {
    files.set(key, 'new');
    times.set(key, before + 1);
  }
  const first = await (await send('DELETE', `${API}private/big/?folder&before=${before}`)).json();
  const second = await (await send('DELETE', `${API}private/big/?folder&before=${before}&after=${encodeURIComponent(first.after)}`)).json();
  assert.equal(first.deleted + second.deleted, 1499);
  assert.equal(first.kept + second.kept, 2);
  assert.equal(second.folder, '/private/big/');
  assert.deepEqual([...files.keys()].sort(), ['private/big/0/0.txt', 'private/big/0/new.txt']);
  assert.equal((await deleteFolder('private/big/')).total, 2);
  assert.equal(files.size, 0);
});

test('after a failed batch the rest is counted right, and trying again finishes', async () => {
  const { files, calls, send, deleteFolder } = setup(...many(2500));
  calls.failDelete = 2;
  const { before, batches } = await deleteFolder('private/big/');
  assert.deepEqual(batches.map((b) => b.status), [200, 502]);
  assert.equal((await (await send('GET', `${API}private/big/?folder&before=${before}`)).json()).files, 1500);
  assert.equal(files.size, 1500);
  assert.equal((await deleteFolder('private/big/')).total, 1500);
  assert.equal(files.size, 0);
});

test('folders have a delete button, but the top level and visitors don’t', async () => {
  const { send } = setup('private/a/b/c.json', 'public/d/e.txt');
  const buttons = async (path) => [...(await (await send('GET', path)).text()).matchAll(/data-delete-folder="([^"]*)"/g)].map((m) => m[1]);
  assert.deepEqual(await buttons('/private/'), ['private/a/']);
  assert.deepEqual(await buttons('/private/a/'), ['private/a/', 'private/a/b/']);
  assert.deepEqual(await buttons('/private/@public/'), ['public/d/']);
  assert.deepEqual(await buttons('/content/'), []);
});

const mkdir = (send, parent, name, options) => send('POST', `${API}${parent}?newfolder=${encodeURIComponent(name)}`, options);
const index = async (send, path = '/private/?index') => (await (await send('GET', path)).json()).map((f) => f.name);

test('a new folder shows up empty, opens, and never counts as a file', async () => {
  const { send } = setup('private/a/x.txt');
  assert.equal((await mkdir(send, 'private/a/', 'new one', { headers: { Origin: SITE } })).status, 201);
  assert.equal((await mkdir(send, 'private/', 'top')).status, 201);
  const parent = await (await send('GET', '/private/a/')).text();
  assert.match(parent, /href="new%20one\/">new one<\/a><\/td><td>Empty</);
  assert.match(await (await send('GET', '/private/')).text(), /href="a\/">a<\/a><\/td><td>1 file</);
  const inside = await send('GET', '/private/a/new%20one/');
  assert.equal(inside.status, 200);
  assert.match(await inside.text(), /There’s nothing here yet/);
  assert.equal((await send('GET', '/private/a/new%20one')).status, 302);
  assert.deepEqual(await index(send), ['a/x.txt']);
});

test('a new folder stays when its last file is deleted or moved out', async () => {
  const { files, send } = setup();
  await mkdir(send, 'private/', 'f');
  for (const name of ['1.txt', '2.txt']) await send('PUT', `${API}private/f/${name}`, { headers: { 'Content-Length': '1' }, body: 'x' });
  assert.equal((await (await send('DELETE', `${API}private/f/1.txt`)).json()).folder, '/private/f/');
  assert.equal((await send('POST', `${API}private/f/2.txt?move=private/2.txt`)).status, 200);
  assert.deepEqual([...files.keys()].sort(), ['private/2.txt', 'private/f/']);
  assert.equal((await send('GET', '/private/f/')).status, 200);
});

test('a taken or invalid folder name changes nothing', async () => {
  const { files, send } = setup('private/a/x.txt', 'private/file');
  await mkdir(send, 'private/', 'empty');
  const before = [...files.keys()];
  for (const name of ['a', 'file', 'empty']) assert.equal((await mkdir(send, 'private/', name)).status, 409, name);
  for (const name of ['', ' ', '.', '..', '.git', '@api', 'a/b', '/', 'x/', 'a\\b', 'a\nb', 'x'.repeat(901)]) {
    assert.equal((await mkdir(send, 'private/', name)).status, 400, JSON.stringify(name));
  }
  assert.equal((await mkdir(send, 'other/', 'x')).status, 400);
  assert.equal((await mkdir(send, 'private/a', 'x')).status, 400);
  assert.equal((await mkdir(send, 'private/', 'x', { signedIn: false })).status, 401);
  assert.equal((await mkdir(send, 'private/', 'x', { headers: { Origin: 'https://evil.example' } })).status, 403);
  assert.deepEqual([...files.keys()], before);
});

test('a folder’s marker can’t be used as a file', async () => {
  const { files, send } = setup();
  await mkdir(send, 'private/', 'f');
  assert.equal((await send('PUT', `${API}private/f/`, { headers: { 'Content-Length': '1' }, body: 'x' })).status, 400);
  assert.equal((await send('DELETE', `${API}private/f/`)).status, 400);
  assert.equal((await send('POST', `${API}private/f/?move=private/g`)).status, 400);
  assert.match((await send('GET', '/private/f/?raw')).headers.get('Content-Type'), /text\/html/);
  assert.equal(files.get('private/f/'), '');
});

test('visitors don’t see empty folders', async () => {
  const { send } = setup('public/d/e.txt');
  await mkdir(send, 'public/', 'nobody-here');
  assert.doesNotMatch(await (await send('GET', '/content/')).text(), /nobody-here/);
  assert.equal((await send('GET', '/content/nobody-here/')).status, 404);
  assert.deepEqual(await index(send, '/content/?index'), ['d/e.txt']);
  assert.match(await (await send('GET', '/private/@public/')).text(), /nobody-here/);
});

test('deleting a folder takes its markers, and an empty one can be deleted', async () => {
  const { files, send, deleteFolder } = setup('private/keep.txt');
  await mkdir(send, 'private/', 'f');
  await mkdir(send, 'private/f/', 'inner');
  const { total, batches } = await deleteFolder('private/f/');
  assert.equal(total, 0);
  assert.equal(batches[0].folder, '/private/');
  assert.deepEqual([...files.keys()], ['private/keep.txt']);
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
