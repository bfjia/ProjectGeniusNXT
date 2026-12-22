/**
 * Checks the signed token that Cloudflare Access adds to each request it lets through.
 * https://developers.cloudflare.com/cloudflare-one/access-controls/applications/http-apps/authorization-cookie/validating-json/
 *
 * Access should stop anyone who isn't signed in before they get here. This check keeps the private
 * section closed even if Access is switched off, misconfigured, or bypassed through another address.
 */

const KEYS_MS = 60 * 60 * 1000;
const RETRY_MS = 30 * 1000;
const LEEWAY = 60;

let cached = { url: '', at: 0, keys: new Map() };

function decode(part) {
  const s = atob(part.replace(/-/g, '+').replace(/_/g, '/'));
  return Uint8Array.from(s, (c) => c.charCodeAt(0));
}

const decodeJson = (part) => JSON.parse(new TextDecoder().decode(decode(part)));

async function signingKey(team, kid) {
  const url = `${team}/cdn-cgi/access/certs`;
  const age = Date.now() - cached.at;
  const stale = cached.url !== url || age > KEYS_MS || (!cached.keys.has(kid) && age > RETRY_MS);
  if (stale) {
    const res = await fetch(url);
    if (!res.ok) throw new Error(`Access keys returned ${res.status}`);
    const { keys } = await res.json();
    const next = new Map();
    for (const jwk of keys) {
      if (jwk.kty !== 'RSA') continue;
      next.set(
        jwk.kid,
        await crypto.subtle.importKey('jwk', { kty: jwk.kty, n: jwk.n, e: jwk.e }, { name: 'RSASSA-PKCS1-v1_5', hash: 'SHA-256' }, false, ['verify'])
      );
    }
    cached = { url, at: Date.now(), keys: next };
  }
  return cached.keys.get(kid);
}

/** @returns {Promise<{ ok: true, who: string } | { ok: false, status: number }>} */
export async function checkAccess(request, env) {
  const team = (env.ACCESS_TEAM_DOMAIN || '').replace(/\/+$/, '');
  if (!team || !env.ACCESS_AUD) return { ok: false, status: 503 };

  const token = request.headers.get('Cf-Access-Jwt-Assertion');
  if (!token) return { ok: false, status: 403 };

  try {
    const [head, body, signature, extra] = token.split('.');
    if (!signature || extra !== undefined) return { ok: false, status: 403 };
    const { alg, kid } = decodeJson(head);
    if (alg !== 'RS256' || !kid) return { ok: false, status: 403 };

    const key = await signingKey(team, kid);
    const valid =
      key && (await crypto.subtle.verify('RSASSA-PKCS1-v1_5', key, decode(signature), new TextEncoder().encode(`${head}.${body}`)));
    if (!valid) return { ok: false, status: 403 };

    const claims = decodeJson(body);
    const now = Date.now() / 1000;
    const audiences = [].concat(claims.aud || []);
    if (claims.iss !== team || !audiences.includes(env.ACCESS_AUD)) return { ok: false, status: 403 };
    if (typeof claims.exp !== 'number' || claims.exp < now - LEEWAY) return { ok: false, status: 403 };
    if (typeof claims.nbf === 'number' && claims.nbf > now + LEEWAY) return { ok: false, status: 403 };
    return { ok: true, who: claims.email || claims.common_name || '' };
  } catch (err) {
    console.error(`access: ${err.message}`);
    return { ok: false, status: 403 };
  }
}
