// Google 登入：驗證 ID Token（RS256），與 Session Cookie 工具
const CERTS_URL = 'https://www.googleapis.com/oauth2/v3/certs';
let certCache = { keys: null, exp: 0 };

const b64urlToBytes = (s) => {
  s = s.replace(/-/g, '+').replace(/_/g, '/');
  while (s.length % 4) s += '=';
  const bin = atob(s);
  return Uint8Array.from(bin, (c) => c.charCodeAt(0));
};
const b64urlToJson = (s) => JSON.parse(new TextDecoder().decode(b64urlToBytes(s)));

async function googleKeys() {
  if (certCache.keys && Date.now() < certCache.exp) return certCache.keys;
  const res = await fetch(CERTS_URL);
  if (!res.ok) throw new Error('google_certs_unavailable');
  const json = await res.json();
  const m = (res.headers.get('cache-control') || '').match(/max-age=(\d+)/);
  certCache = { keys: json.keys, exp: Date.now() + (m ? +m[1] : 3600) * 1000 };
  return json.keys;
}

export async function verifyGoogleIdToken(token, clientId) {
  if (!clientId) throw new Error('google_not_configured');
  const parts = String(token || '').split('.');
  if (parts.length !== 3) throw new Error('bad_token');
  const header = b64urlToJson(parts[0]);
  const payload = b64urlToJson(parts[1]);
  if (header.alg !== 'RS256') throw new Error('bad_token');
  let keys = await googleKeys();
  let jwk = keys.find((k) => k.kid === header.kid);
  if (!jwk) { certCache.exp = 0; keys = await googleKeys(); jwk = keys.find((k) => k.kid === header.kid); }
  if (!jwk) throw new Error('bad_token');
  const key = await crypto.subtle.importKey('jwk', jwk, { name: 'RSASSA-PKCS1-v1_5', hash: 'SHA-256' }, false, ['verify']);
  const ok = await crypto.subtle.verify('RSASSA-PKCS1-v1_5', key, b64urlToBytes(parts[2]), new TextEncoder().encode(parts[0] + '.' + parts[1]));
  if (!ok) throw new Error('bad_token');
  const now = Math.floor(Date.now() / 1000);
  if (!['accounts.google.com', 'https://accounts.google.com'].includes(payload.iss)) throw new Error('bad_token');
  if (payload.aud !== clientId) throw new Error('bad_token');
  if (!payload.exp || payload.exp < now - 60) throw new Error('token_expired');
  if (!payload.email || payload.email_verified === false) throw new Error('email_not_verified');
  return {
    sub: String(payload.sub),
    email: String(payload.email).toLowerCase(),
    name: String(payload.name || payload.email.split('@')[0]).slice(0, 60),
    picture: String(payload.picture || ''),
  };
}

export const SESSION_COOKIE = 'db_sess';
export function readCookie(request, name) {
  const c = request.headers.get('cookie') || '';
  for (const part of c.split(/;\s*/)) {
    const i = part.indexOf('=');
    if (i > 0 && part.slice(0, i) === name) return decodeURIComponent(part.slice(i + 1));
  }
  return '';
}
export function sessionCookie(token, secure, maxAge = 60 * 60 * 24 * 30) {
  return `${SESSION_COOKIE}=${encodeURIComponent(token)}; Path=/; HttpOnly; SameSite=Lax; Max-Age=${maxAge}${secure ? '; Secure' : ''}`;
}

export async function sha256(text) {
  const buf = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(text));
  return [...new Uint8Array(buf)].map((b) => b.toString(16).padStart(2, '0')).join('');
}
export function randomToken(bytes = 32) {
  const b = crypto.getRandomValues(new Uint8Array(bytes));
  return [...b].map((x) => x.toString(16).padStart(2, '0')).join('');
}

export const ROLE_RANK = { member: 0, teacher: 1, admin: 2, super: 3 };
export const isTeacher = (u) => !!u && ROLE_RANK[u.role] >= ROLE_RANK.teacher;
export const isSiteAdmin = (u) => !!u && ROLE_RANK[u.role] >= ROLE_RANK.admin;
export const normEmail = (e) => String(e || '').trim().toLowerCase();
export const validEntry = (e) => /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(e) || /^@[^\s@]+\.[^\s@]+$/.test(e);
