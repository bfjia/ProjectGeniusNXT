/**
 * Rebuilds worker/backgrounds/seed.js, the photos used until the live schedule has run.
 * Only needed after changing CATEGORIES. Contacts Wikimedia Commons, once per category.
 *
 *   node dev/update-seed.mjs
 */

import { writeFileSync } from 'node:fs';

const target = new URL('../worker/backgrounds/seed.js', import.meta.url);
const PER_CATEGORY = 8;

const { CATEGORIES, fetchCategory } = await import('../worker/backgrounds/index.js');
const photos = [];
for (const category of CATEGORIES) {
  const found = await fetchCategory(category, process.env.WIKIMEDIA_CONTACT);
  console.log(`${category}: ${found.length} fit`);
  photos.push(...found.slice(0, PER_CATEGORY));
  await new Promise((done) => setTimeout(done, 1000));
}
writeFileSync(target, `// Made by dev/update-seed.mjs. Don't edit by hand.\nexport default ${JSON.stringify(photos, null, 2)};\n`);
console.log(`Wrote ${photos.length} photos`);
