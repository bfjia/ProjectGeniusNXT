/**
 * Local preview only; never deployed. Runs the real worker with three differences:
 *   - requests to other sites are blocked, except Wikimedia for the background photos
 *   - /private shows a pretend sign-in that issues a token signed with a throwaway key,
 *     which the real Access check then verifies as usual
 *   - files live in Wrangler's simulated R2 bucket, under dev/.wrangler
 */

import site from '../worker/index.js';

const TEAM = 'https://local-access.invalid';
const AUD = 'local-preview';
const ALG = { name: 'RSASSA-PKCS1-v1_5', modulusLength: 2048, publicExponent: new Uint8Array([1, 0, 1]), hash: 'SHA-256' };

let keys;
const getKeys = () => (keys ??= crypto.subtle.generateKey(ALG, true, ['sign', 'verify']));

const realFetch = globalThis.fetch;
globalThis.fetch = async (input, init) => {
  const url = typeof input === 'string' ? input : input.url;
  if (url === `${TEAM}/cdn-cgi/access/certs`) {
    const jwk = await crypto.subtle.exportKey('jwk', (await getKeys()).publicKey);
    return Response.json({ keys: [{ ...jwk, kid: 'local' }] });
  }
  if (new URL(url).origin === 'https://commons.wikimedia.org') return realFetch(input, init);
  throw new Error(`Local preview blocked a request to ${new URL(url).host}`);
};

const base64url = (bytes) => btoa(String.fromCharCode(...bytes)).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');

async function token() {
  const text = new TextEncoder();
  const part = (data) => base64url(text.encode(JSON.stringify(data)));
  const body = `${part({ alg: 'RS256', kid: 'local' })}.${part({
    iss: TEAM, aud: [AUD], exp: Math.floor(Date.now() / 1000) + 3600, email: 'local-preview@example.test',
  })}`;
  const signature = await crypto.subtle.sign(ALG.name, (await getKeys()).privateKey, text.encode(body));
  return `${body}.${base64url(new Uint8Array(signature))}`;
}

const signInPage = (back) => `<!DOCTYPE html><html lang="en"><meta charset="utf-8"><title>Pretend sign-in</title>
<meta name="viewport" content="width=device-width, initial-scale=1"><link rel="stylesheet" href="/assets/css/content.css">
<main class="cb-main"><h1 class="cb-title">Pretend sign-in</h1>
<p>On the live site, Cloudflare Access asks for your login here. This local copy only has a button.</p>
<p><a href="/dev/sign-in?to=${encodeURIComponent(back)}">Sign in</a></p></main></html>`;

export default {
  async fetch(request, env, ctx) {
    const url = new URL(request.url);
    const secured = { ...env, ACCESS_TEAM_DOMAIN: TEAM, ACCESS_AUD: AUD };
    const go = (to, cookie) => new Response(null, { status: 302, headers: { Location: to, 'Set-Cookie': `dev_access=${cookie}; Path=/; HttpOnly; SameSite=Lax` } });

    if (url.pathname === '/dev/sign-in') {
      const to = url.searchParams.get('to') || '';
      return go(/^\/private(\/|$)/.test(to) ? to : '/private/', '1');
    }
    if (url.pathname === '/dev/sign-out') return go('/content/', '; Max-Age=0');

    const headers = new Headers(request.headers);
    headers.delete('Cf-Access-Jwt-Assertion');
    if (/^\/private(\/|$)/.test(url.pathname)) {
      if (!/(^|;\s*)dev_access=1/.test(request.headers.get('Cookie') || '')) {
        return new Response(signInPage(url.pathname), { status: 401, headers: { 'Content-Type': 'text/html; charset=utf-8' } });
      }
      headers.set('Cf-Access-Jwt-Assertion', await token());
    }

    const res = await site.fetch(new Request(request, { headers }), secured, ctx);
    const out = new Response(res.body, res);
    // Also stops pages from loading outside fonts and images, other than the background photos
    const own = "'self' 'unsafe-inline' data: blob:";
    out.headers.append('Content-Security-Policy',
      `default-src ${own}; img-src ${own} https://thumb.wikimedia.org https://upload.wikimedia.org`);
    return out;
  },

  // Try it at http://localhost:8788/cdn-cgi/handler/scheduled
  scheduled: (event, env, ctx) => site.scheduled(event, env, ctx),
};
