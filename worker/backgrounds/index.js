/**
 * Background photos for the home and 404 pages, from Wikimedia Commons "featured pictures".
 *
 *   GET /api/background   one random photo with its credit, as JSON
 *   refresh(env, time)    runs on a schedule (wrangler.toml) and updates one category at a time
 *
 * The list is kept in R2 at site/backgrounds.json, which the /content and /private pages
 * never show. Visitors get their photo from that list, so they never wait for the Commons API.
 * Until the schedule has run, the list built into seed.js is used.
 */

import seed from './seed.js';

/** Picked to suit the profile page. Each is "Category:Featured pictures of <name>" on Commons. */
export const CATEGORIES = [
  'Cetacea', // whales and dolphins: the St. Lawrence beluga thesis
  'Pinnipedia', // seals and sea lions
  'Cnidaria', // jellyfish: "water and the life it carries" (ChuNet)
  'coral',
  'lakes', // water monitoring (iMicroSeq, ChuNet)
  'watercourses',
  'coasts',
  'British Columbia', // home
];

const LIST_KEY = 'site/backgrounds.json';
const API = 'https://commons.wikimedia.org/w/api.php';
const HOUR = 60 * 60 * 1000;
const REFRESH_HOURS = 3; // keep in step with the cron in wrangler.toml
const KEEP_MS = 10 * 60 * 1000;

// Wikimedia only serves a few widths freely: https://www.mediawiki.org/wiki/Common_thumbnail_sizes
const WIDTH = 1920;
const MIN_RATIO = 1.3;
const MAX_RATIO = 2.4;

// Licenses whose terms are met by naming the author and linking the photo and the license
const LICENSES = /^(CC0|Public domain|CC BY(-SA)? \d\.\d( [a-z]{2})?)$/;
// Pictures in these categories don't suit a nature background
const UNSUITABLE = /architect|building|castle|church|interior|librar|museum|skeleton|sculpture|automobile|vehicle|people|\b(wo)?men\b|satellite|from space|locomotive|train|hunting|fossil|\bhouses?\b/i;

/** "<a href=…>Jane &amp; Co</a>" → "Jane & Co" */
function plainText(html) {
  const entities = { amp: '&', lt: '<', gt: '>', quot: '"', nbsp: ' ' };
  return String(html ?? '')
    .replace(/<\/?(br|div|p|li|ul|td|tr|table)\b[^>]*>/gi, ' ')
    .replace(/<[^>]*>/g, '')
    .replace(/&#(\d+);/g, (_, code) => String.fromCodePoint(Number(code)))
    .replace(/&(amp|lt|gt|quot|nbsp);/g, (_, name) => entities[name])
    .replace(/\s+/g, ' ')
    .trim();
}

/** A page from the Commons API → what the site needs, or null when the photo doesn't fit. */
export function toPhoto(page, category) {
  const info = page.imageinfo?.[0];
  if (!info?.thumburl || info.mime !== 'image/jpeg' || info.width < WIDTH) return null;
  const ratio = info.width / info.height;
  if (ratio < MIN_RATIO || ratio > MAX_RATIO) return null;

  const meta = (name) => plainText(info.extmetadata?.[name]?.value);
  const license = meta('LicenseShortName');
  const licenseUrl = meta('LicenseUrl');
  const author = meta('Artist').replace(/\s*\(talk\b[^)]*\)/i, '');
  if (!LICENSES.test(license) || (license.startsWith('CC BY') && !/^https?:\/\//.test(licenseUrl))) return null;
  // A very long author field holds special instructions, which a short credit can't follow
  if (!author || author.length > 60) return null;
  if (meta('Restrictions') || UNSUITABLE.test(meta('Categories'))) return null;

  return {
    category,
    title: page.title.replace(/^File:/, '').replace(/\.\w+$/, ''),
    author,
    license,
    licenseUrl: licenseUrl.replace(/^http:/, 'https:'),
    page: info.descriptionurl,
    image: info.thumburl.split('?')[0],
  };
}

/** The newest 50 featured pictures in a category, minus the ones that don't fit. */
export async function fetchCategory(category, contact) {
  const query = new URLSearchParams({
    action: 'query', format: 'json', formatversion: '2', maxlag: '5',
    generator: 'categorymembers', gcmtitle: `Category:Featured pictures of ${category}`,
    gcmtype: 'file', gcmlimit: '50', gcmsort: 'timestamp', gcmdir: 'desc',
    prop: 'imageinfo', iiprop: 'url|size|mime|extmetadata', iiurlwidth: String(WIDTH),
    iiextmetadatalanguage: 'en',
    iiextmetadatafilter: 'Artist|LicenseShortName|LicenseUrl|Restrictions|Categories',
  });
  // Wikimedia asks automated visitors to say who they are and how to reach them
  const res = await fetch(`${API}?${query}`, {
    headers: { 'User-Agent': `background-photo-bot/1.0${contact ? ` (${contact})` : ''}`, Accept: 'application/json' },
  });
  if (!res.ok) throw new Error(`Commons answered ${res.status} for ${category}`);
  const data = await res.json();
  if (data.error) throw new Error(`Commons answered "${data.error.code}" for ${category}`);
  return (data.query?.pages ?? []).map((page) => toPhoto(page, category)).filter(Boolean);
}

async function storedPhotos(env) {
  const object = await env.CONTENT?.get(LIST_KEY);
  const photos = object ? await object.json() : [];
  return Array.isArray(photos) ? photos : [];
}

/** Stored photos, with the built-in ones for any category that has none stored yet. */
async function allPhotos(env) {
  const stored = (await storedPhotos(env)).filter((photo) => CATEGORIES.includes(photo.category));
  const have = new Set(stored.map((photo) => photo.category));
  return [...stored, ...seed.filter((photo) => CATEGORIES.includes(photo.category) && !have.has(photo.category))];
}

/** Updates the category whose turn it is. If Commons fails, the old photos stay. */
export async function refresh(env, time = Date.now()) {
  const category = CATEGORIES[Math.floor(time / (REFRESH_HOURS * HOUR)) % CATEGORIES.length];
  const fresh = await fetchCategory(category, env.WIKIMEDIA_CONTACT);
  if (!fresh.length) throw new Error(`Commons has no fitting photos for ${category}`);
  const others = (await storedPhotos(env)).filter((photo) => photo.category !== category);
  await env.CONTENT.put(LIST_KEY, JSON.stringify([...others, ...fresh]), {
    httpMetadata: { contentType: 'application/json' },
  });
  return { category, count: fresh.length };
}

/** Picks the category first, so a big one like lakes doesn't crowd out the whales. */
export function pick(photos, random = Math.random) {
  const one = (list) => list[Math.floor(random() * list.length)];
  const category = one([...new Set(photos.map((photo) => photo.category))]);
  return one(photos.filter((photo) => photo.category === category));
}

let kept = { photos: null, until: 0 };

export async function handleBackground(env) {
  if (!kept.photos || kept.until < Date.now()) {
    let photos = seed;
    try {
      photos = await allPhotos(env);
    } catch (err) {
      console.error('Background list unreadable, using the built-in one:', err);
    }
    kept = { photos, until: Date.now() + KEEP_MS };
  }
  return Response.json(pick(kept.photos), { headers: { 'Cache-Control': 'no-store' } });
}
