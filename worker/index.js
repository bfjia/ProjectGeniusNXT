import { handleBackground, refresh } from './backgrounds/index.js';
import { handleContent } from './content/index.js';

/**
 * Cloudflare Worker: serves the static site (ASSETS).
 * Shared files in R2 (/content and /private) are served by ./content/index.js.
 * Background photos (/api/background) come from ./backgrounds/index.js.
 */

const corsHeaders = {
  'Access-Control-Allow-Origin': '*',
  'Access-Control-Allow-Methods': 'GET, OPTIONS',
  'Access-Control-Allow-Headers': 'Content-Type',
  'Access-Control-Max-Age': '86400',
};

export default {
  async fetch(request, env, ctx) {
    const url = new URL(request.url);

    // Redirect www.bfjia.net → bfjia.net (301 permanent)
    if (url.hostname === 'www.bfjia.net') {
      const target = `https://bfjia.net${url.pathname}${url.search}`;
      return Response.redirect(target, 301);
    }

    // /presentations → profile presentations section
    if (url.pathname === '/presentations' || url.pathname === '/presentations/') {
      return Response.redirect('https://bfjia.net/profile#presentations', 301);
    }

    // /about → profile
    if (url.pathname === '/about' || url.pathname === '/about/') {
      const target = new URL('/profile' + url.search, request.url);
      return Response.redirect(target.href, 301);
    }

    // /content (public) and /private (behind Cloudflare Access)
    const content = await handleContent(request, env, ctx, () => notFoundPage(request, env));
    if (content) return content;

    if (request.method === 'OPTIONS') {
      return new Response(null, { headers: corsHeaders });
    }

    if (request.method === 'GET' && url.pathname === '/api/background') {
      return handleBackground(env);
    }

    // Everything else: serve static site; on 404, serve 404.html if present
    if (env.ASSETS) {
      const res = await env.ASSETS.fetch(request);
      if (res.status !== 404) return res;
    }
    return notFoundPage(request, env);
  },

  // Runs on the schedule in wrangler.toml
  async scheduled(event, env) {
    const { category, count } = await refresh(env, event.scheduledTime);
    console.log(`Background photos: ${count} for ${category}`);
  },
};

async function notFoundPage(request, env) {
  if (env.ASSETS) {
    const notFoundUrl = new URL('/404.html', request.url);
    const notFoundRes = await env.ASSETS.fetch(new Request(notFoundUrl, { method: 'GET' }));
    if (notFoundRes.ok) {
      return new Response(notFoundRes.body, {
        status: 404,
        statusText: 'Not Found',
        headers: notFoundRes.headers,
      });
    }
  }
  return new Response('Not Found', { status: 404 });
}
