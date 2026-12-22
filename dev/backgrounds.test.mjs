/**
 * Tests for the background photos. They need no server, packages or internet:
 *   node --test dev/backgrounds.test.mjs
 */

import assert from 'node:assert/strict';
import { beforeEach, test } from 'node:test';
import { CATEGORIES, fetchCategory, pick, refresh, toPhoto } from '../worker/backgrounds/index.js';
import seed from '../worker/backgrounds/seed.js';
import site from '../worker/index.js';

const page = (changes = {}, meta = {}) => ({
  title: 'File:Beluga whale.jpg',
  imageinfo: [{
    width: 3000, height: 2000, mime: 'image/jpeg',
    thumburl: 'https://thumb.wikimedia.org/x/1920px-Beluga.jpg?utm_source=x',
    descriptionurl: 'https://commons.wikimedia.org/wiki/File:Beluga_whale.jpg',
    extmetadata: Object.fromEntries(Object.entries({
      Artist: '<a href="//x">Jane &amp; Co</a>', LicenseShortName: 'CC BY-SA 4.0',
      LicenseUrl: 'http://creativecommons.org/licenses/by-sa/4.0', Categories: 'Whales', ...meta,
    }).map(([key, value]) => [key, { value }])),
    ...changes,
  }],
});

const bucket = (start) => {
  const data = new Map(start ? [['site/backgrounds.json', JSON.stringify(start)]] : []);
  return {
    data,
    get: async (key) => (data.has(key) ? { json: async () => JSON.parse(data.get(key)) } : null),
    put: async (key, value) => { data.set(key, value); },
  };
};

let asked;
let answer;
beforeEach(() => {
  asked = [];
  answer = () => Response.json({ query: { pages: [page()] } });
  globalThis.fetch = async (url, init) => {
    asked.push({ url: new URL(url), init });
    return answer();
  };
});

test('a fitting photo keeps its credit, without HTML or tracking', () => {
  assert.deepEqual(toPhoto(page(), 'Cetacea'), {
    category: 'Cetacea', title: 'Beluga whale', author: 'Jane & Co',
    license: 'CC BY-SA 4.0', licenseUrl: 'https://creativecommons.org/licenses/by-sa/4.0',
    page: 'https://commons.wikimedia.org/wiki/File:Beluga_whale.jpg',
    image: 'https://thumb.wikimedia.org/x/1920px-Beluga.jpg',
  });
});

test('only large horizontal photos with a usable license and credit fit', () => {
  const unfit = {
    upright: page({ width: 2000, height: 3000 }),
    square: page({ width: 2000, height: 2000 }),
    panorama: page({ width: 9000, height: 2000 }),
    small: page({ width: 1200, height: 800 }),
    video: page({ mime: 'video/webm' }),
    'other license': page({}, { LicenseShortName: 'GFDL 1.2' }),
    'non-commercial license': page({}, { LicenseShortName: 'CC BY-NC 4.0' }),
    'no license link': page({}, { LicenseUrl: '' }),
    'unsafe license link': page({}, { LicenseUrl: 'javascript:alert(1)' }),
    'no author': page({}, { Artist: '' }),
    'instructions as author': page({}, { Artist: 'Write to me before you use this photo. '.repeat(3) }),
    restricted: page({}, { Restrictions: 'personality' }),
    building: page({}, { Categories: 'Featured pictures of buildings' }),
  };
  for (const [why, photo] of Object.entries(unfit)) assert.equal(toPhoto(photo, 'x'), null, why);
  assert.ok(toPhoto(page({}, { LicenseShortName: 'Public domain', LicenseUrl: '' }), 'x'));
});

test('the contact is sent only when it is set', async () => {
  await fetchCategory('lakes', '');
  await fetchCategory('lakes', 'https://example.test');
  assert.deepEqual(asked.map((a) => a.init.headers['User-Agent']),
    ['background-photo-bot/1.0', 'background-photo-bot/1.0 (https://example.test)']);
  assert.equal(asked[0].url.host, 'commons.wikimedia.org');
});

test('eight runs, three hours apart, update every category once', async () => {
  const env = { CONTENT: bucket() };
  const done = [];
  for (let i = 0; i < 8; i++) done.push((await refresh(env, i * 3 * 60 * 60 * 1000)).category);
  assert.deepEqual(done, CATEGORIES);
  assert.equal(JSON.parse(env.CONTENT.data.get('site/backgrounds.json')).length, 8);
});

test('when Commons fails or has nothing, the stored photos stay', async () => {
  const before = [{ category: 'Cetacea', title: 'old' }];
  const env = { CONTENT: bucket(before) };
  for (const bad of [() => new Response('', { status: 429 }), () => Response.json({ error: { code: 'maxlag' } }), () => Response.json({})]) {
    answer = bad;
    await assert.rejects(refresh(env, 0));
  }
  assert.deepEqual(JSON.parse(env.CONTENT.data.get('site/backgrounds.json')), before);
});

test('each category gets the same chance, whatever its size', () => {
  const photos = [{ category: 'a', n: 1 }, ...Array.from({ length: 99 }, () => ({ category: 'b' }))];
  assert.equal(pick(photos, () => 0.4).n, 1);
});

test('the built-in list covers every category and is complete', () => {
  assert.deepEqual([...new Set(seed.map((photo) => photo.category))], CATEGORIES);
  for (const photo of seed) {
    assert.match(photo.image, /^https:\/\/(thumb|upload)\.wikimedia\.org\//);
    assert.match(photo.page, /^https:\/\/commons\.wikimedia\.org\//);
    assert.ok(photo.author && photo.license && photo.title);
  }
});

test('the site serves a photo without contacting Commons, and Reddit is gone', async () => {
  const get = (path) => site.fetch(new Request(`http://localhost${path}`), { CONTENT: bucket() }, {});
  const res = await get('/api/background');
  assert.equal(res.status, 200);
  assert.equal(res.headers.get('Cache-Control'), 'no-store');
  assert.ok((await res.json()).image);
  assert.equal((await get('/api/reddit')).status, 404);
  assert.equal(asked.length, 0);
});
