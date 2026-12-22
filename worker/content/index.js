/**
 * Routes for shared files, which live in an R2 bucket.
 *
 *   /content/…            public/ in the bucket, for everyone
 *   /private/…            private/ in the bucket, behind Cloudflare Access
 *   /private/@public/…    public/ again, but always current, for the signed-in browser
 *   /private/@api/…       uploads and other changes, see api.js
 *   /docs/…               moved to /content/docs/
 */

import { checkAccess } from './access.js';
import { handleApi } from './api.js';
import { RENDER_VERSION, renderMarkdown } from './markdown.js';
import { children, encodePath, folderPage, markdownPage, messagePage } from './pages.js';
import { StoreError, cacheKey, isMarker, listSection, readFile } from './store.js';
import { fileHeaders, isMarkdown } from './types.js';

const MAX_MARKDOWN = 2 * 1024 * 1024;

const pageHeaders = (origin) => ({
  'Content-Type': 'text/html; charset=utf-8',
  'X-Content-Type-Options': 'nosniff',
  'Referrer-Policy': 'strict-origin-when-cross-origin',
  // Only the site's own script files may run, so nothing inside a document can
  'Content-Security-Policy': [
    "default-src 'none'",
    `script-src ${origin}/assets/js/content.js ${origin}/assets/js/zip.js`,
    "style-src 'self' https://fonts.googleapis.com",
    "font-src 'self' https://fonts.gstatic.com",
    "img-src 'self' https: data:",
    "connect-src 'self'",
    "base-uri 'none'",
    "form-action 'none'",
    "frame-ancestors 'none'",
  ].join('; '),
});

/** Returns a Response, or null when the path isn't ours. */
export async function handleContent(request, env, ctx, notFound) {
  const url = new URL(request.url);
  const under = (root) => url.pathname === root || url.pathname.startsWith(`${root}/`);

  if (under('/docs')) return Response.redirect(`${url.origin}/content${url.pathname}${url.search}`, 301);
  if (!under('/content') && !under('/private')) return null;

  const isPrivate = under('/private');
  let response;
  try {
    response = isPrivate ? await privateRoute(request, env, ctx, url, notFound) : await publicRoute(request, env, ctx, url, notFound);
  } catch (err) {
    if (!(err instanceof StoreError)) console.error(`content: ${err.stack || err}`);
    const status = err instanceof StoreError ? err.status : 500;
    const text = err instanceof StoreError ? err.message : 'Something went wrong.';
    response = page(url, messagePage('That didn’t work', text), status);
    response.headers.set('Cache-Control', 'no-store');
  }

  // Responses from the cache or static assets have read-only headers, so copy before changing them
  response = new Response(request.method === 'HEAD' ? null : response.body, response);
  if (isPrivate) {
    response.headers.set('Cache-Control', 'private, no-store');
    response.headers.set('X-Robots-Tag', 'noindex, nofollow');
    response.headers.set('Referrer-Policy', 'no-referrer');
  }
  return response;
}

const page = (url, html, status = 200) => new Response(html, { status, headers: pageHeaders(url.origin) });

const json = (data, status = 200) =>
  new Response(JSON.stringify(data), {
    status,
    headers: { 'Content-Type': 'application/json', 'Cache-Control': 'no-store', 'X-Content-Type-Options': 'nosniff' },
  });

const readOnly = (request) => request.method === 'GET' || request.method === 'HEAD';
const notAllowed = (allow) => new Response('Method not allowed', { status: 405, headers: { Allow: allow } });

/** Decodes the part of the URL after `root`. Returns null when it isn't valid. */
function decodePath(url, root) {
  try {
    return url.pathname.slice(root.length).split('/').map(decodeURIComponent).join('/');
  } catch {
    return null;
  }
}

async function publicRoute(request, env, ctx, url, notFound) {
  if (!readOnly(request)) return notAllowed('GET, HEAD');
  if (url.pathname === '/content') return Response.redirect(`${url.origin}/content/`, 301);
  const view = { section: 'public', base: '/content/', indexUrl: '/content/?index', signedIn: false };
  return serve(request, env, ctx, url, view, decodePath(url, '/content/'), notFound);
}

async function privateRoute(request, env, ctx, url, notFound) {
  const api = '/private/@api/files/';
  const isApi = url.pathname.startsWith('/private/@api/');
  const access = await checkAccess(request, env);
  if (!access.ok) {
    const text = access.status === 503 ? 'The private section isn’t set up yet.' : 'You need to sign in to see this.';
    if (isApi) return json({ error: access.status === 503 ? text : 'Reload the page and sign in again.' }, access.status);
    return page(url, messagePage('Private', text), access.status);
  }

  if (isApi) {
    return handleApi(request, env, url, url.pathname.startsWith(api) ? decodePath(url, api) : null);
  }
  if (!readOnly(request)) return notAllowed('GET, HEAD');

  if (url.pathname === '/private' || url.pathname === '/private/@public') {
    return Response.redirect(`${url.origin}${url.pathname}/`, 302);
  }
  const isPublic = url.pathname.startsWith('/private/@public/');
  const base = isPublic ? '/private/@public/' : '/private/';
  const view = { section: isPublic ? 'public' : 'private', base, indexUrl: '/private/?index', signedIn: true };
  return serve(request, env, ctx, url, view, decodePath(url, base), notFound);
}

async function serve(request, env, ctx, url, view, path, notFound) {
  if (path === null) return notFound();
  const { signedIn, section } = view;

  if (path === '' && url.searchParams.has('index')) {
    const lists = signedIn ? ['private', 'public'] : ['public'];
    const all = await Promise.all(lists.map((s) => listSection(env, ctx, s, { fresh: signedIn })));
    return json(
      all.flatMap((files, i) =>
        files.filter((f) => !isMarker(f.path)).map((f) => ({
          name: f.path,
          url: (!signedIn ? '/content/' : lists[i] === 'private' ? '/private/' : '/private/@public/') + encodePath(f.path),
          size: f.size,
          ...(signedIn && { section: lists[i] }),
        }))
      )
    );
  }

  const shared = section === 'public';

  if (path === '' || path.endsWith('/')) {
    const files = await listSection(env, ctx, section, { fresh: signedIn });
    if (!children(files, path)) return notFound();
    const readmeFile = files.find((f) => f.path.startsWith(path) && f.path.slice(path.length).toLowerCase() === 'readme.md');
    const source = readmeFile && readmeFile.size <= MAX_MARKDOWN && (await readFile(env, section, readmeFile.path));
    const readme = source ? (await rendered(ctx, source, shared)).html : '';
    return page(url, folderPage({ view, dir: path, files, readme }));
  }

  if (isMarkdown(path) && !url.searchParams.has('raw')) {
    const source = await readFile(env, section, path);
    if (source && source.size <= MAX_MARKDOWN) {
      const { html, title } = await rendered(ctx, source, shared);
      return page(url, markdownPage({ view, path, html, title }));
    }
  }

  const file = await readFile(env, section, path, request.headers);
  if (file) return sendFile(path, file);

  const files = await listSection(env, ctx, section, { fresh: signedIn });
  if (files.some((f) => f.path.startsWith(`${path}/`))) {
    return Response.redirect(`${url.origin}${view.base}${encodePath(path)}/${url.search}`, 302);
  }
  // /content/my-note works as a short address for my-note.md
  if (files.some((f) => f.path === `${path}.md`)) {
    return Response.redirect(`${url.origin}${view.base}${encodePath(`${path}.md`)}${url.search}`, 302);
  }
  return notFound();
}

/** Sends a file as it is. Handles partial requests, which video players need for seeking. */
function sendFile(path, file) {
  const headers = new Headers(fileHeaders(path));
  headers.set('ETag', file.httpEtag);
  headers.set('Accept-Ranges', 'bytes');
  headers.set('Cache-Control', 'public, max-age=60');
  if (!file.body) return new Response(null, { status: 304, headers });

  const { offset = 0, length = file.size - offset } = file.range || {};
  if (offset === 0 && length === file.size) return new Response(file.body, { headers });
  headers.set('Content-Range', `bytes ${offset}-${offset + length - 1}/${file.size}`);
  return new Response(file.body, { status: 206, headers });
}

/** Markdown as HTML. Public results are cached by content, so each version is converted once. */
async function rendered(ctx, file, shared) {
  const key = cacheKey(`html/${RENDER_VERSION}/${file.etag}`);
  if (shared) {
    const hit = await caches.default.match(key);
    if (hit) return hit.json();
  }
  const result = renderMarkdown(await file.text());
  if (shared) {
    ctx.waitUntil(
      caches.default.put(key, new Response(JSON.stringify(result), { headers: { 'Cache-Control': 'max-age=604800' } }))
    );
  }
  return result;
}
