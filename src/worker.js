// 點點板 DotBoard — Worker 入口
import { verifyGoogleIdToken, readCookie, sessionCookie, SESSION_COOKIE, isTeacher, isSiteAdmin, normEmail } from './auth.js';
import { purgeBoards } from './cleanup.js';
import { authUrl, exchangeCode, emailFromIdToken, createFolder, folderAlive, DRIVE_SCOPE } from './drive.js';
export { BoardRoom } from './board-room.js';
export { Directory } from './directory.js';

const json = (data, status = 200, headers = {}) =>
  new Response(JSON.stringify(data), {
    status,
    headers: { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store', ...headers },
  });

const ID_ALPHABET = 'abcdefghijkmnpqrstuvwxyz23456789';
export function randomId(len = 10) {
  const bytes = crypto.getRandomValues(new Uint8Array(len));
  let s = '';
  for (const b of bytes) s += ID_ALPHABET[b % ID_ALPHABET.length];
  return s;
}

const dirStub = (env) => env.DIRECTORY.get(env.DIRECTORY.idFromName('main'));
async function dir(env, path, body) {
  const res = await dirStub(env).fetch('https://dir' + path, { method: 'POST', body: JSON.stringify(body || {}) });
  const data = await res.json();
  if (!res.ok) throw Object.assign(new Error(data.error || 'directory_error'), { status: res.status });
  return data;
}
const boardStub = (env, id) => env.BOARD.get(env.BOARD.idFromName(id));
async function boardCall(env, id, path, body, user) {
  const headers = { 'content-type': 'application/json' };
  if (user) headers['x-user'] = encodeURIComponent(JSON.stringify(user));
  const res = await boardStub(env, id).fetch('https://do' + path, { method: 'POST', headers, body: JSON.stringify(body || {}) });
  const data = await res.json().catch(() => ({}));
  return { ok: res.ok, status: res.status, data };
}

// 清理程式用的呼叫方式（Worker 版：透過 Durable Object stub）
const stubsFor = (env) => ({ dir: (p, b) => dir(env, p, b), board: (id, p, b) => boardCall(env, id, p, b) });

async function currentUser(request, env) {
  const token = readCookie(request, SESSION_COOKIE);
  if (!token) return null;
  try { return (await dir(env, '/session', { token })).user; } catch { return null; }
}

export default {
  async fetch(request, env, ctx) {
    const url = new URL(request.url);
    const path = url.pathname;
    if (!path.startsWith('/api/')) return env.ASSETS.fetch(request);
    const secure = url.protocol === 'https:';
    // 其他網站不能借用使用者的登入身分送出操作或連進看板
    const origin = request.headers.get('origin');
    if (origin && origin !== url.origin && (request.method !== 'GET' || request.headers.get('upgrade') === 'websocket')) return json({ error: 'bad_origin' }, 403);

    try {
      // ---------- 設定與登入 ----------
      if (path === '/api/config') {
        const drive = await dir(env, '/drive/enabled').catch(() => ({ enabled: false }));
        return json({ googleClientId: env.GOOGLE_CLIENT_ID || '', devLogin: env.DEV_LOGIN === '1', maxUploadMB: drive.enabled ? 50 : 10 });
      }
      if (path === '/api/auth/me') {
        return json({ user: await currentUser(request, env) });
      }
      if (path === '/api/auth/google' && request.method === 'POST') {
        const { credential } = await request.json().catch(() => ({}));
        let profile;
        try { profile = await verifyGoogleIdToken(credential, env.GOOGLE_CLIENT_ID); }
        catch (e) { return json({ error: e.message }, 401); }
        const { token, user } = await dir(env, '/login', profile);
        return json({ user }, 200, { 'set-cookie': sessionCookie(token, secure) });
      }
      if (path === '/api/auth/dev' && request.method === 'POST') {
        // 只在本機開發（.dev.vars 設 DEV_LOGIN=1）時可用
        if (env.DEV_LOGIN !== '1') return json({ error: 'not_found' }, 404);
        const b = await request.json().catch(() => ({}));
        const email = normEmail(b.email);
        if (!/^[^\s@]+@[^\s@]+$/.test(email)) return json({ error: 'bad_email' }, 400);
        const { token, user } = await dir(env, '/login', { email, sub: 'dev-' + email, name: b.name || email.split('@')[0], picture: '' });
        return json({ user }, 200, { 'set-cookie': sessionCookie(token, secure) });
      }
      if (path === '/api/auth/logout' && request.method === 'POST') {
        const token = readCookie(request, SESSION_COOKIE);
        if (token) await dir(env, '/logout', { token });
        return json({ ok: true }, 200, { 'set-cookie': sessionCookie('', secure, 0) });
      }

      if (path === '/api/unfurl') return unfurl(url.searchParams.get('url'));
      // 本機測試用：手動跑一次每日清理（可指定「現在」的時間來模擬 30 天後）
      if (path === '/api/dev/cleanup' && request.method === 'POST') {
        if (env.DEV_LOGIN !== '1') return json({ error: 'not_found' }, 404);
        const b = await request.json().catch(() => ({}));
        return json(await dir(env, '/run-cleanup', { now: b.now }));
      }

      const user = await currentUser(request, env);

      // ---------- 建立看板（需老師帳號） ----------
      if (path === '/api/boards' && request.method === 'POST') {
        if (!user) return json({ error: 'login_required' }, 401);
        if (!isTeacher(user)) return json({ error: 'not_teacher' }, 403);
        const body = await request.json().catch(() => ({}));
        const id = randomId(8);
        const adminKey = randomId(24);
        const res = await boardCall(env, id, '/_init', { id, adminKey, ...body, ownerEmail: user.email });
        if (!res.ok) return json({ error: res.data.error || 'init_failed' }, res.status);
        await dir(env, '/boards/add', { id, owner: user.email, title: res.data.title, icon: res.data.icon, wallpaper: res.data.wallpaper, format: res.data.format, postCount: res.data.postCount });
        ctx.waitUntil(dir(env, '/origin', { origin: url.origin }).catch(() => {}));
        return json({ id, adminKey });
      }

      // ---------- 我的看板 ----------
      if (path === '/api/me/boards') {
        if (!user) return json({ error: 'login_required' }, 401);
        return json(await dir(env, '/boards/mine', { email: user.email }));
      }
      let m = path.match(/^\/api\/me\/boards\/([a-z0-9]{4,16})\/(claim|archive|delete|transfer)$/);
      if (m && request.method === 'POST') {
        if (!user) return json({ error: 'login_required' }, 401);
        const [, id, action] = m;
        const body = await request.json().catch(() => ({}));
        if (action === 'claim') {
          if (!isTeacher(user)) return json({ error: 'not_teacher' }, 403);
          const res = await boardCall(env, id, '/_claim', { key: body.key || '' }, user);
          if (!res.ok) return json({ error: res.data.error || 'claim_failed' }, res.status);
          await dir(env, '/boards/add', { id, owner: user.email, ...res.data });
          return json({ ok: true });
        }
        const { board } = await dir(env, '/boards/get', { id });
        if (!board || board.purgedAt) return json({ error: 'not_found' }, 404);
        if (board.owner !== user.email && !isSiteAdmin(user)) return json({ error: 'forbidden' }, 403);
        if (action === 'archive') {
          await dir(env, '/boards/set', { id, archived: !!body.archived });
          return json({ ok: true });
        }
        if (action === 'delete') {
          const del = body.restore ? false : true;
          // 因為過了保存期限才被刪除的看板，復原時一併取消保存期限（不然隔天又會被自動刪除）
          const today = new Date(Date.now() + 8 * 3600000).toISOString().slice(0, 10);
          const clearExpire = !del && !!board.expiresAt && board.expiresAt < today;
          await boardCall(env, id, '/_set-deleted', { deleted: del, clearExpire }, user);
          await dir(env, '/boards/set', { id, deleted: del });
          if (clearExpire) await dir(env, '/boards/meta', { id, expiresAt: '' });
          return json({ ok: true, clearedExpire: clearExpire });
        }
        if (action === 'transfer') {
          if (!isSiteAdmin(user)) return json({ error: 'forbidden' }, 403);
          const owner = normEmail(body.owner);
          await boardCall(env, id, '/_set-owner', { owner }, user);
          await dir(env, '/boards/set', { id, owner });
          return json({ ok: true });
        }
      }

      // ---------- Google 雲端硬碟（只有最高管理者能連接） ----------
      if (path === '/api/drive/connect' || path === '/api/drive/callback') {
        const redirectUri = url.origin + '/api/drive/callback';
        const back = (q) => Response.redirect(url.origin + '/admin?drive=' + q, 302);
        if (!user || user.role !== 'super') return back('forbidden');
        if (!env.GOOGLE_CLIENT_SECRET) return back('setup');
        if (path === '/api/drive/connect') {
          const state = randomId(24);
          return new Response(null, { status: 302, headers: {
            location: authUrl(env, redirectUri, state),
            'set-cookie': `db_drive_state=${state}; Path=/api/drive; HttpOnly; SameSite=Lax; Max-Age=600${secure ? '; Secure' : ''}`,
          } });
        }
        const state = readCookie(request, 'db_drive_state');
        if (!state || state !== url.searchParams.get('state')) return back('fail');
        if (url.searchParams.get('error')) return back('cancel');
        try {
          const t = await exchangeCode(env, url.searchParams.get('code') || '', redirectUri);
          if (!String(t.scope || '').includes(DRIVE_SCOPE)) return back('noscope');
          if (!t.refresh_token) return back('fail');
          const email = emailFromIdToken(t.id_token || '');
          let { folderId, folderLink } = await dir(env, '/drive/folder');
          if (!folderId || !(await folderAlive(t.access_token, folderId))) {
            const f = await createFolder(t.access_token);
            folderId = f.id; folderLink = f.webViewLink || '';
          }
          await dir(env, '/drive/save', { refreshToken: t.refresh_token, email, folderId, folderLink, by: user.email });
          return back('ok');
        } catch { return back('fail'); }
      }

      // ---------- 管理後台 ----------
      if (path.startsWith('/api/admin/')) {
        if (!isSiteAdmin(user)) return json({ error: 'forbidden' }, 403);
        const body = request.method === 'POST' ? await request.json().catch(() => ({})) : {};
        switch (path) {
          case '/api/admin/whitelist': return json(await dir(env, '/whitelist/list'));
          case '/api/admin/whitelist/add': return json(await dir(env, '/whitelist/add', { by: user.email, entries: body.entries }));
          case '/api/admin/whitelist/remove': {
            const r = await dirStub(env).fetch('https://dir/whitelist/remove', { method: 'POST', body: JSON.stringify({ by: user.email, entry: body.entry }) });
            return new Response(r.body, { status: r.status, headers: { 'content-type': 'application/json' } });
          }
          case '/api/admin/users': return json(await dir(env, '/users/list'));
          case '/api/admin/boards': return json(await dir(env, '/boards/all'));
          case '/api/admin/stats': return json(await dir(env, '/stats'));
          case '/api/admin/boards/usage': { // 補算還沒回報過空間的看板（一次最多 100 個）
            const { ids } = await dir(env, '/boards/usage-missing', { limit: 100 });
            const out = [];
            for (let i = 0; i < ids.length; i += 20) {
              const part = await Promise.all(ids.slice(i, i + 20).map(async (id) => {
                const r = await boardCall(env, id, '/_usage', {}).catch(() => null);
                return { id, site: r && r.ok ? r.data.site || 0 : 0, drive: r && r.ok ? r.data.drive || 0 : 0 };
              }));
              out.push(...part);
            }
            if (out.length) await dir(env, '/boards/usage', { list: out });
            return json({ done: out.length, more: ids.length >= 100 });
          }
          case '/api/admin/boards/purge': {
            const id = String(body.id || '');
            const { board } = await dir(env, '/boards/get', { id });
            if (!board || board.purgedAt) return json({ error: 'not_found' }, 404);
            await purgeBoards(stubsFor(env), [id], null, url.origin);
            return json({ ok: true });
          }
          case '/api/admin/drive':
            if (user.role !== 'super') return json({ error: 'forbidden' }, 403);
            return json(await dir(env, '/drive/status'));
          case '/api/admin/drive/enable':
          case '/api/admin/drive/disconnect':
          case '/api/admin/drive/new-folder':
            if (user.role !== 'super') return json({ error: 'forbidden' }, 403);
            return json(await dir(env, path.replace('/api/admin', ''), body));
        }
        return json({ error: 'not_found' }, 404);
      }

      // ---------- 單一看板 → Durable Object ----------
      m = path.match(/^\/api\/boards\/([a-z0-9]{4,16})(\/.*)?$/);
      if (m) {
        const [, id, rest = '/'] = m;
        if (rest.startsWith('/_')) return json({ error: 'not_found' }, 404);
        // 附件：先查 Cloudflare 邊緣快取（同一份檔案不用每次都到看板或雲端硬碟拿）
        if (request.method === 'GET' && /^\/files\/[a-z0-9]{8,32}$/.test(rest)) {
          const cache = caches.default;
          const key = new Request(url.origin + path);
          const hit = await cache.match(new Request(key.url, { headers: request.headers.get('range') ? { range: request.headers.get('range') } : {} }));
          if (hit) return hit;
          const inner = new URL(request.url); inner.pathname = rest;
          const h = new Headers(); const r = request.headers.get('range'); if (r) h.set('range', r);
          const res = await boardStub(env, id).fetch(new Request(inner.toString(), { headers: h }));
          if (res.status === 200 && ctx) ctx.waitUntil(cache.put(key, res.clone()));
          return res;
        }
        const inner = new URL(request.url);
        inner.pathname = rest;
        // 重建 headers：移除外部偽造的 x-user，改由伺服器依 session 填入
        const headers = new Headers(request.headers);
        headers.delete('x-user');
        if (user) headers.set('x-user', encodeURIComponent(JSON.stringify(user)));
        const init = { method: request.method, headers };
        if (!['GET', 'HEAD'].includes(request.method)) init.body = request.body;
        return boardStub(env, id).fetch(new Request(inner.toString(), init));
      }

      return json({ error: 'not_found' }, 404);
    } catch (err) {
      return json({ error: String(err && err.message || err) }, err.status || 500);
    }
  },
};

// 連結預覽：抓取網頁的 og 資訊
async function unfurl(target) {
  let u;
  try { u = new URL(target); } catch { return json({ error: 'bad_url' }, 400); }
  if (!/^https?:$/.test(u.protocol)) return json({ error: 'bad_url' }, 400);
  const host = u.hostname;
  if (/^(localhost|127\.|10\.|192\.168\.|169\.254\.|0\.)/.test(host) || host.endsWith('.local')) {
    return json({ error: 'blocked' }, 400);
  }
  const out = { url: u.toString(), title: host, description: '', image: '', site: host };
  try {
    const ctrl = new AbortController();
    const t = setTimeout(() => ctrl.abort(), 6000);
    const res = await fetch(u.toString(), {
      signal: ctrl.signal,
      redirect: 'follow',
      headers: { 'user-agent': 'Mozilla/5.0 (compatible; DotBoardBot/1.0)', accept: 'text/html,*/*' },
    });
    clearTimeout(t);
    const ct = res.headers.get('content-type') || '';
    if (ct.startsWith('image/')) {
      out.image = u.toString();
      return json(out, 200, { 'cache-control': 'public, max-age=86400' });
    }
    if (!ct.includes('html')) return json(out);
    const reader = res.body.getReader();
    let html = '', total = 0;
    const dec = new TextDecoder();
    while (total < 262144) {
      const { done, value } = await reader.read();
      if (done) break;
      total += value.length;
      html += dec.decode(value, { stream: true });
      if (html.includes('</head>')) break;
    }
    reader.cancel().catch(() => {});
    const meta = (name) => {
      const re = new RegExp(`<meta[^>]+(?:property|name)=["']${name}["'][^>]*>`, 'i');
      const tag = html.match(re);
      if (!tag) return '';
      const c = tag[0].match(/content=["']([^"']*)["']/i);
      return c ? decodeEntities(c[1]).trim() : '';
    };
    const titleTag = html.match(/<title[^>]*>([^<]*)<\/title>/i);
    out.title = meta('og:title') || meta('twitter:title') || (titleTag ? decodeEntities(titleTag[1]).trim() : host);
    out.description = (meta('og:description') || meta('description') || meta('twitter:description')).slice(0, 300);
    let img = meta('og:image') || meta('twitter:image');
    if (img) { try { img = new URL(img, u).toString(); } catch { img = ''; } }
    out.image = img;
    out.site = meta('og:site_name') || host;
  } catch { /* 抓不到就回傳基本資訊 */ }
  return json(out, 200, { 'cache-control': 'public, max-age=3600' });
}

function decodeEntities(s) {
  return s.replace(/&amp;/g, '&').replace(/&lt;/g, '<').replace(/&gt;/g, '>')
    .replace(/&quot;/g, '"').replace(/&#39;/g, "'").replace(/&#x27;/g, "'")
    .replace(/&#(\d+);/g, (_, n) => String.fromCharCode(+n));
}
