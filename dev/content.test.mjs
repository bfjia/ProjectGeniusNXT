/**
 * Tests for deleting and uploading shared files. Run in WSL: node --test dev/content.test.mjs
 * The server tests go through dev/worker.js, so the real Access check runs, with an in-memory bucket.
 */

import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import vm from 'node:vm';
import worker from './worker.js';
import '../assets/js/zip.js';

globalThis.caches = { default: { match: async () => undefined, put: async () => {}, delete: async () => true } };

const SITE = 'http://localhost:8788';
const API = '/private/@api/files/';
const MISSING_PAGE = 'missing page';

function setup(...keys) {
  // Contents are the key itself, so no two files look the same
  const files = new Map(keys.map((k) => [k, k]));
  const times = new Map();
  const meta = new Map();
  const calls = { delete: [], failDelete: 0, failPut: () => false };
  const info = (k) => ({ key: k, size: files.get(k).length, etag: `e:${files.get(k)}`, httpEtag: '"1"', uploaded: new Date(times.get(k) ?? 1000), ...meta.get(k) });
  const CONTENT = {
    head: async (k) => (files.has(k) ? info(k) : null),
    put: async (k, body, { onlyIf, httpMetadata, customMetadata } = {}) => {
      if (calls.failPut(k)) throw new Error('storage failed');
      const text = await new Response(body).text();
      if (onlyIf?.etagDoesNotMatch === '*' && files.has(k)) return null;
      files.set(k, text);
      meta.set(k, { httpMetadata, customMetadata });
      return info(k);
    },
    delete: async (k) => {
      const list = [].concat(k);
      assert.ok(list.length <= 1000, 'R2 deletes at most 1000 files at a time');
      calls.delete.push(list.length);
      if (calls.delete.length === calls.failDelete) throw new Error('storage failed');
      list.forEach((one) => files.delete(one));
    },
    get: async (k) => (files.has(k) ? { ...info(k), body: files.get(k), text: async () => files.get(k) } : null),
    list: async ({ prefix, limit = 1000, cursor = '', startAfter = '' }) => {
      const found = [...files.keys()].sort().filter((k) => k.startsWith(prefix) && k > cursor && k > startAfter);
      const objects = found.slice(0, limit).map(info);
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
  const move = async (body, options) => {
    const res = await send('POST', '/private/@api/move', { body: JSON.stringify(body), ...options });
    return { status: res.status, ...(await res.json()) };
  };
  /** Checks, then moves batch by batch, as the page does */
  const moveAll = async (items, to, more) => {
    const check = await move({ items, to, check: true });
    const batches = [];
    do batches.push(await move({ items, to, before: check.before, ...more }));
    while (batches.at(-1).done === false);
    return { check, batches, moved: batches.reduce((n, b) => n + (b.moved || 0), 0) };
  };
  return { files, times, meta, calls, env, send, deleteFolder, move, moveAll };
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

test('moves files and folders together, counting overlaps once', async () => {
  const { files, meta, moveAll } = setup('private/a/x.txt', 'private/a/f/1.txt', 'private/a/f/g/2.txt', 'private/a/foo.txt', 'private/a/f/empty/', 'private/to/old.txt');
  meta.set('private/a/x.txt', { httpMetadata: { contentType: 'text/special' }, customMetadata: { note: 'hi' } });
  const { check, moved } = await moveAll(['private/a/x.txt', 'private/a/f/', 'private/a/f/1.txt', 'private/a/f/g/', 'private/a/x.txt'], 'private/to/');
  assert.equal(check.files, 3);
  assert.equal(moved, 3);
  assert.deepEqual([...files.keys()].sort(), ['private/a/foo.txt', 'private/to/f/1.txt', 'private/to/f/empty/', 'private/to/f/g/2.txt', 'private/to/old.txt', 'private/to/x.txt']);
  assert.equal(files.get('private/to/f/1.txt'), 'private/a/f/1.txt');
  assert.deepEqual(meta.get('private/to/x.txt'), { httpMetadata: { contentType: 'text/special' }, customMetadata: { note: 'hi' } });
});

test('names that are taken or chosen twice stay where they are', async () => {
  const { files, moveAll } = setup('private/a/x.txt', 'private/a/same.txt', 'private/b/same.txt', 'private/a/ok.txt', 'private/to/x.txt');
  const { check, moved, batches } = await moveAll(['private/a/x.txt', 'private/a/same.txt', 'private/b/same.txt', 'private/a/ok.txt'], 'private/to/');
  assert.equal(check.conflicts, 3);
  assert.deepEqual(check.examples, ['private/a/x.txt', 'private/a/same.txt', 'private/b/same.txt']);
  assert.equal(moved, 1);
  assert.equal(batches.at(-1).conflicts, 3);
  assert.equal(files.get('private/to/x.txt'), 'private/to/x.txt');
  assert.ok(files.has('private/a/x.txt') && files.has('private/a/same.txt') && files.has('private/b/same.txt'));
});

test('a folder can’t move into itself, and bad paths are refused', async () => {
  const { files, move } = setup('private/a/b/x.txt', 'other/y.txt');
  const before = 9999999999999;
  for (const [items, to] of [
    [['private/a/'], 'private/a/'], [['private/a/'], 'private/a/b/'], [['private/'], 'public/'], [['private/a/b/x.txt'], 'private/a'],
    [['private/../other/y.txt'], 'private/'], [['other/y.txt'], 'private/'], [['private/a/b/x.txt'], 'other/'], [['private/a/b/x.txt'], 'private/../other/'],
    [['private/a/b/x.txt'], 'private//'], [['private/a/../'], 'private/c/'], [[], 'private/'], ['private/a/', 'private/'], [[1], 'private/'], [['private/a/b/x.txt'], undefined],
    [Array(1001).fill('private/a/b/x.txt'), 'private/'],
  ]) {
    for (const check of [true, false]) assert.equal((await move({ items, to, check, before })).status, 400, JSON.stringify([items, to]).slice(0, 80));
  }
  assert.equal((await move({ items: ['private/a/b/x.txt'], to: 'private/' })).status, 400, 'needs a check first');
  assert.deepEqual([...files.keys()], ['private/a/b/x.txt', 'other/y.txt']);
});

test('moving needs a sign-in and this site’s origin', async () => {
  const { files, send, move } = setup('private/a/x.txt');
  const body = { items: ['private/a/x.txt'], to: 'private/', before: 9999999999999 };
  assert.equal((await send('POST', '/private/@api/move', { body: JSON.stringify(body), signedIn: false })).status, 401);
  assert.equal((await send('GET', '/private/@api/folders', { signedIn: false })).status, 401);
  assert.equal((await move(body, { headers: { Origin: 'https://evil.example' } })).status, 403);
  assert.deepEqual([...files.keys()], ['private/a/x.txt']);
});

test('making private files public has to be confirmed', async () => {
  const { files, move, moveAll } = setup('private/a/x.txt', 'private/a/b/y.txt', 'public/p.txt');
  const items = ['private/a/', 'public/p.txt'];
  const check = await move({ items, to: 'public/new/', check: true });
  assert.equal(check.files, 3);
  assert.equal(check.publishes, 2);
  assert.equal((await move({ items, to: 'public/new/', before: check.before })).status, 400);
  assert.equal(files.size, 3);
  assert.ok(files.has('private/a/x.txt'));
  assert.equal((await moveAll(items, 'public/new/', { public: true })).moved, 3);
  assert.deepEqual([...files.keys()].sort(), ['public/new/a/b/y.txt', 'public/new/a/x.txt', 'public/new/p.txt']);
  // Back to private needs no confirmation
  assert.equal((await moveAll(['public/new/a/'], 'private/')).moved, 2);
});

test('a big move takes several requests', async () => {
  const { files, moveAll } = setup(...many(60));
  const { batches, moved } = await moveAll(['private/big/'], 'private/to/');
  assert.deepEqual(batches.map((b) => b.moved), [25, 25, 10, 0]);
  assert.equal(moved, 60);
  assert.ok([...files].every(([key, text]) => key === text.replace('private/', 'private/to/')));
});

test('a failed copy keeps its original, and trying again finishes', async () => {
  const { files, calls, move, moveAll } = setup(...many(40));
  calls.failPut = (key) => key.endsWith('/12.txt');
  const { check, batches } = await moveAll(['private/big/'], 'private/to/');
  assert.equal(batches.at(-1).status, 502);
  assert.ok(files.has('private/big/5/12.txt'));
  assert.equal(new Set(files.values()).size, 40, 'every file is still somewhere');
  const left = await move({ items: ['private/big/'], to: 'private/to/', check: true, before: check.before });
  assert.equal(left.conflicts, 0);
  assert.equal(left.files, [...files.keys()].filter((k) => k.startsWith('private/big/')).length);
  calls.failPut = () => false;
  await moveAll(['private/big/'], 'private/to/');
  assert.equal([...files.keys()].filter((k) => k.startsWith('private/to/big/')).length, 40);
  assert.equal(files.size, 40);
});

test('a move that stopped before deleting the originals can be finished', async () => {
  const { files, calls, moveAll } = setup('private/a/x.txt', 'private/a/y.txt');
  calls.failDelete = 1;
  assert.equal((await moveAll(['private/a/'], 'private/to/')).batches[0].status, 502);
  assert.equal(files.size, 4);
  assert.equal((await moveAll(['private/a/'], 'private/to/')).moved, 2);
  assert.deepEqual([...files.keys()].sort(), ['private/to/a/x.txt', 'private/to/a/y.txt']);
});

test('files added after the check are not moved', async () => {
  const { files, times, move } = setup('private/a/x.txt');
  const { before } = await move({ items: ['private/a/'], to: 'public/', check: true });
  files.set('private/a/new.txt', 'new');
  times.set('private/a/new.txt', before + 1);
  assert.equal((await move({ items: ['private/a/'], to: 'public/', before, public: true })).moved, 1);
  const last = await move({ items: ['private/a/'], to: 'public/', before, public: true });
  assert.equal(last.done, true);
  assert.equal(last.newer, 1);
  assert.ok(files.has('private/a/new.txt'));
});

test('moving within the same folder does nothing, and missing items are reported', async () => {
  const { files, move } = setup('private/a/x.txt');
  const check = await move({ items: ['private/a/x.txt', 'private/gone.txt', 'private/gone/'], to: 'private/a/', check: true });
  assert.equal(check.files, 0);
  assert.equal(check.missing, 2);
  assert.equal(files.size, 1);
});

test('an empty folder moves, and one with that name is joined', async () => {
  const { files, send, moveAll } = setup('private/to/f/old.txt', 'private/f/new.txt');
  await mkdir(send, 'private/', 'empty');
  const { check } = await moveAll(['private/empty/', 'private/f/'], 'private/to/');
  assert.deepEqual(check.merges, ['private/to/f/']);
  assert.deepEqual([...files.keys()].sort(), ['private/to/empty/', 'private/to/f/new.txt', 'private/to/f/old.txt']);
});

test('the list of folders has nested and empty ones', async () => {
  const { send } = setup('private/a/b/x.txt', 'public/c/y.txt');
  await mkdir(send, 'private/', 'empty');
  assert.deepEqual(await (await send('GET', '/private/@api/folders')).json(), ['private/', 'private/a/', 'private/a/b/', 'private/empty/', 'public/', 'public/c/']);
});

test('visitors can select and download, but have no buttons for changes', async () => {
  const { send } = setup('private/a/x.txt', 'public/a/x.txt');
  assert.match(await (await send('GET', '/private/')).text(), /data-pick="private\/a\/"/);
  const page = await (await send('GET', '/content/')).text();
  assert.match(page, /data-pick="public\/a\/"/);
  assert.match(page, /id="cb-download"/);
  assert.doesNotMatch(page, /cb-move|cb-to|cb-upload|data-move|data-delete|data-new-folder|private/);
});

test('visitors can’t change anything or reach private files', async () => {
  const { files, send } = setup('public/a/x.txt', 'private/secret.txt', 'private/f/');
  const before = [...files.keys()];
  const headers = { Origin: SITE };
  for (const method of ['PUT', 'POST', 'DELETE', 'PATCH']) {
    for (const path of ['/content/a/x.txt', '/content/a/?folder&before=9999999999999', '/content/?newfolder=x', '/content/@api/move', '/content/@api/files/public/a/x.txt']) {
      assert.equal((await send(method, path, { headers, signedIn: false })).status, 405, `${method} ${path}`);
    }
    assert.equal((await send(method, '/private/@api/move', { headers, signedIn: false })).status, 401);
  }
  for (const path of ['secret.txt', '..%2Fprivate/secret.txt', '%2e%2e%2Fprivate%2Fsecret.txt', '@private/secret.txt', '../private/secret.txt', 'private/secret.txt', '@api/folders']) {
    const res = await send('GET', `/content/${path}?raw`, { signedIn: false });
    assert.ok(res.status === 404 || res.status === 401, `${path} returned ${res.status}`);
    assert.notEqual(await res.text(), 'private/secret.txt');
  }
  assert.deepEqual(await index(send, '/content/?index'), ['a/x.txt']);
  assert.deepEqual([...files.keys()], before);
});

test('visitors see paths that start at "/", and the private side keeps its name', async () => {
  const { send } = setup('public/PBI-Agent-Kit/a & b/x.md', 'public/y.txt', 'private/z/w.txt');
  const part = (html, pattern) => (pattern.exec(html)?.[0] ?? '').replace(/<[^>]*>/g, '');
  const crumbs = /<nav class="cb-crumbs[\s\S]*?<\/nav>/;
  const top = await (await send('GET', '/content/')).text();
  assert.equal(part(top, /<h1[\s\S]*?<\/h1>/), '/Top folder');
  assert.equal(part(top, crumbs), '');
  assert.match(top, /<title>Content · Justin Jia<\/title>/);
  assert.equal(part(await (await send('GET', '/content/PBI-Agent-Kit/')).text(), crumbs), '/PBI-Agent-Kit/');
  const nested = await (await send('GET', '/content/PBI-Agent-Kit/a%20&%20b/')).text();
  assert.equal(part(nested, crumbs), '/PBI-Agent-Kit/a &amp; b/');
  assert.match(nested, /<a href="\/content\/" aria-label="Top folder">\/<\/a><a href="\/content\/PBI-Agent-Kit\/">PBI-Agent-Kit<\/a>/);
  assert.equal(part(await (await send('GET', '/content/PBI-Agent-Kit/a%20&%20b/x.md')).text(), crumbs), '/PBI-Agent-Kit/a &amp; b/x.md');
  assert.equal(part(await (await send('GET', '/private/z/')).text(), crumbs), 'private/z');
  assert.match(await (await send('GET', '/private/')).text(), /<h1 class="cb-title">Private files<\/h1>/);
});

test('only the signed-in pages have a header, with just the tabs', async () => {
  const { send } = setup('public/x.md', 'private/y.md');
  for (const path of ['/content/', '/content/x.md']) assert.doesNotMatch(await (await send('GET', path)).text(), /<header|cb-logo|href="\/profile"/);
  for (const path of ['/private/', '/private/y.md']) {
    assert.match(await (await send('GET', path)).text(), /<header class="cb-header"><nav class="cb-tabs" aria-label="Section"><a href="\/private\/" aria-current="page">Private<\/a><a href="\/private\/@public\/">Public<\/a><\/nav><\/header>/);
  }
});

// Zip downloads

const { plan, fetchAll, build, safePath } = globalThis.cbZip;
const listOf = (...keys) => keys.map((key) => ({ key, url: `/${key}`, size: key.length }));
const zipNames = (picked, list) => plan(picked, list).files.map((f) => f.name);

test('a zip plan keeps folders and counts overlaps once', () => {
  const list = listOf('public/a/f/1.txt', 'public/a/f/g/2.txt', 'public/a/foo.txt', 'public/a/foobar/3.txt', 'public/b.txt');
  assert.deepEqual(zipNames(['public/a/f/', 'public/a/f/1.txt', 'public/a/f/g/', 'public/b.txt', 'public/b.txt'], list), ['f/1.txt', 'f/g/2.txt', 'b.txt']);
  assert.deepEqual(plan(['public/gone.txt', 'public/empty/'], list), { files: [], missing: ['public/gone.txt', 'public/empty/'] });
});

test('files with the same name all end up in the zip', () => {
  const list = listOf('private/a/x.txt', 'private/b/x.txt', 'public/X.TXT', 'private/c/x (2).txt', 'private/d/f', 'private/f/1.txt', 'private/a/.x');
  const names = zipNames(['private/a/x.txt', 'private/b/x.txt', 'public/X.TXT', 'private/c/x (2).txt', 'private/d/f', 'private/f/', 'private/a/.x'], list);
  assert.equal(names.length, 7);
  assert.equal(new Set(names.map((n) => n.toLowerCase())).size, 7);
  assert.ok(names.includes('f/1.txt') && names.includes('f (2)'));
});

test('names in a zip are safe to unpack', () => {
  assert.equal(safePath('../../etc/passwd'), '__/__/etc/passwd');
  assert.equal(safePath('/a//b'), '_/a/_/b');
  assert.equal(safePath('C:\\x/./con?.txt'), 'C__x/_/con_.txt');
  assert.equal(safePath('日本/é ü.txt'), '日本/é ü.txt');
});

/** Runs fetchAll against made-up responses, without really waiting */
async function download(files, respond, options = {}) {
  const real = globalThis.fetch;
  const log = { urls: [], waits: [] };
  globalThis.fetch = async (url) => { log.urls.push(url); return respond(url, log.urls.filter((u) => u === url).length); };
  try {
    await fetchAll(files, {
      signal: new AbortController().signal, explain: (res) => `error ${res.status}`, wait: async (seconds) => void log.waits.push(seconds), ...options,
    });
  } finally {
    globalThis.fetch = real;
  }
  return log;
}

test('a zip opens with standard tools and has the right contents', async () => {
  const keys = ['public/f/日本語/é ü.txt', 'public/f/a.txt', 'public/f/empty.txt', 'public/f/g/b.bin'];
  const body = { [keys[0]]: 'こんにちは', [keys[1]]: 'hello', [keys[2]]: '', [keys[3]]: Buffer.alloc(200000, 7) };
  const { files } = plan(['public/f/'], keys.map((key) => ({ key, url: key, size: Buffer.byteLength(body[key]) })));
  await download(files, (url) => new Response(body[url]));
  const dir = mkdtempSync(join(tmpdir(), 'cb-zip-'));
  try {
    const zip = join(dir, 'test.zip');
    writeFileSync(zip, Buffer.from(await build(files).arrayBuffer()));
    assert.match(execFileSync('unzip', ['-t', zip], { encoding: 'utf8' }), /No errors detected/);
    execFileSync('python3', ['-I', '-c', 'import sys, zipfile; z = zipfile.ZipFile(sys.argv[1]); assert z.testzip() is None; z.extractall(sys.argv[2])', zip, join(dir, 'out')]);
    for (const key of keys) assert.deepEqual(readFileSync(join(dir, 'out', key.slice(7))), Buffer.from(body[key]));
    assert.deepEqual(readdirSync(join(dir, 'out')), ['f']);
  } finally {
    rmSync(dir, { recursive: true });
  }
});

test('too many requests waits as asked, then carries on', async () => {
  const { files } = plan(['public/a', 'public/b'], listOf('public/a', 'public/b'));
  const { waits } = await download(files, (url, nth) => {
    if (url === '/public/a' && nth === 1) return new Response('', { status: 429, headers: { 'Retry-After': '7' } });
    if (url === '/public/a' && nth === 2) return new Response('', { status: 429 });
    return new Response(url.slice(1));
  });
  assert.deepEqual(waits, [7, 10]);
  assert.ok(files.every((f) => f.blob && !f.problem));
});

test('a limit that doesn’t lift stops the rest', async () => {
  const keys = Array.from({ length: 50 }, (_, i) => `public/${i}`);
  for (const headers of [{}, { 'Retry-After': '3600' }]) {
    const { files } = plan(keys, listOf(...keys));
    const { urls } = await download(files, () => new Response('', { status: 429, headers }));
    assert.ok(urls.length <= 15, `${urls.length} requests`);
    assert.ok(files.every((f) => f.problem === 'error 429'));
  }
});

test('failed files are named, and only they are fetched again', async () => {
  const keys = ['public/a', 'public/b', 'public/c', 'public/d'];
  const { files } = plan(keys, listOf(...keys));
  await download(files, (url) => {
    if (url === '/public/b') return new Response('', { status: 500 });
    if (url === '/public/c') return new Response('cut');
    if (url === '/public/d') throw new TypeError('network');
    return new Response(url.slice(1));
  });
  assert.deepEqual(files.map((f) => f.problem), ['', 'error 500', 'It changed since the list was made.', 'The connection failed.']);
  const { urls } = await download(files, (url) => new Response(url.slice(1)));
  assert.deepEqual(urls, ['/public/b', '/public/c', '/public/d']);
  assert.ok(files.every((f) => f.blob && !f.problem));
});

test('cancelling stops the download, also while it waits', async () => {
  const abort = new AbortController();
  const { files } = plan(['public/a'], listOf('public/a'));
  const job = download(files, () => new Response('', { status: 429, headers: { 'Retry-After': '60' } }), { signal: abort.signal, wait: undefined });
  setTimeout(() => abort.abort(), 20);
  await assert.rejects(job, { name: 'AbortError' });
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
    location: { pathname: '/private/' },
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
