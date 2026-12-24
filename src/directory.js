// 點點板 — 全站目錄（單一 Durable Object）：使用者、白名單、登入工作階段、看板歸屬
import { DurableObject } from 'cloudflare:workers';
import { sha256, randomToken, normEmail, validEntry, ROLE_RANK } from './auth.js';
import { refreshAccess, revoke, quota, folderAlive, createFolder } from './drive.js';
import { dailyCleanup } from './cleanup.js';

const json = (data, status = 200) =>
  new Response(JSON.stringify(data), { status, headers: { 'content-type': 'application/json; charset=utf-8' } });
const SESSION_DAYS = 30;
export const PURGE_AFTER = 30 * 86400000; // 刪除的看板 30 天後永久清除
// 下一個台灣時間凌晨 3 點（UTC 19:00）
function nextCleanupAt() { const d = new Date(); d.setUTCHours(19, 0, 0, 0); if (d.getTime() <= Date.now() + 60000) d.setUTCDate(d.getUTCDate() + 1); return d.getTime(); }

export class Directory extends DurableObject {
  constructor(ctx, env) {
    super(ctx, env);
    this.sql = ctx.storage.sql;
    ctx.blockConcurrencyWhile(async () => {
      this.sql.exec(`
        CREATE TABLE IF NOT EXISTS users (email TEXT PRIMARY KEY, sub TEXT, name TEXT, picture TEXT, created_at INTEGER, last_login INTEGER);
        CREATE TABLE IF NOT EXISTS whitelist (entry TEXT PRIMARY KEY, role TEXT NOT NULL, note TEXT, added_by TEXT, added_at INTEGER);
        CREATE TABLE IF NOT EXISTS sessions (token_hash TEXT PRIMARY KEY, email TEXT NOT NULL, created_at INTEGER, expires_at INTEGER);
        CREATE TABLE IF NOT EXISTS boards (id TEXT PRIMARY KEY, owner_email TEXT, title TEXT, icon TEXT, wallpaper TEXT, format TEXT,
          post_count INTEGER DEFAULT 0, created_at INTEGER, updated_at INTEGER, archived INTEGER DEFAULT 0, deleted_at INTEGER);
        CREATE INDEX IF NOT EXISTS boards_owner ON boards(owner_email);
        CREATE INDEX IF NOT EXISTS sessions_email ON sessions(email);
      `);
      // v3：看板封面
      try { this.sql.exec('ALTER TABLE boards ADD COLUMN cover TEXT'); } catch {}
      // v4：保存期限與永久清除（purged_at＝已永久清除；leftover＝還被其他看板引用、暫時留著的檔案數）
      try { this.sql.exec('ALTER TABLE boards ADD COLUMN expires_at TEXT'); } catch {}
      try { this.sql.exec('ALTER TABLE boards ADD COLUMN purged_at INTEGER'); } catch {}
      try { this.sql.exec('ALTER TABLE boards ADD COLUMN leftover INTEGER DEFAULT 0'); } catch {}
      // v5：每個看板用了多少空間（位元組；NULL＝還沒算過）
      try { this.sql.exec('ALTER TABLE boards ADD COLUMN bytes_site INTEGER'); } catch {}
      try { this.sql.exec('ALTER TABLE boards ADD COLUMN bytes_drive INTEGER'); } catch {}
      this.sql.exec('CREATE TABLE IF NOT EXISTS kv (k TEXT PRIMARY KEY, v TEXT)');
      if (!(await ctx.storage.getAlarm())) await ctx.storage.setAlarm(nextCleanupAt());
    });
  }

  // 每天台灣時間凌晨 3 點：清理過期與刪除滿 30 天的看板（見 cleanup.js）
  async alarm() {
    try { await dailyCleanup(this.cleanupIO()); }
    catch (e) { console.log('cleanup failed', e && e.message); }
    await this.ctx.storage.setAlarm(nextCleanupAt());
  }
  cleanupIO() {
    return {
      dir: async (p, b) => {
        const r = await this.fetch(new Request('https://dir' + p, { method: 'POST', body: JSON.stringify(b || {}) }));
        const data = await r.json();
        if (!r.ok) throw Object.assign(new Error(data.error || 'directory_error'), { status: r.status });
        return data;
      },
      board: async (id, p, b) => {
        const res = await this.env.BOARD.get(this.env.BOARD.idFromName(id)).fetch('https://do' + p, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(b || {}) });
        return { ok: res.ok, status: res.status, data: await res.json().catch(() => ({})) };
      },
    };
  }


  kvGet(k) { const r = [...this.sql.exec('SELECT v FROM kv WHERE k = ?', k)][0]; return r ? JSON.parse(r.v) : null; }
  kvSet(k, v) { if (v == null) this.sql.exec('DELETE FROM kv WHERE k = ?', k); else this.sql.exec('INSERT OR REPLACE INTO kv (k, v) VALUES (?, ?)', k, JSON.stringify(v)); }
  // 取得雲端硬碟存取權杖（快取到快過期才換新）
  async driveToken() {
    const d = this.kvGet('drive');
    if (!d || !d.refreshToken) return null;
    if (this._acc && this._acc.exp > Date.now() + 60000) return { accessToken: this._acc.token, folderId: d.folderId, enabled: d.enabled !== false };
    try {
      const t = await refreshAccess(this.env, d.refreshToken);
      this._acc = { token: t.access_token, exp: Date.now() + (t.expires_in || 3600) * 1000 };
      if (d.error) { delete d.error; this.kvSet('drive', d); }
      return { accessToken: this._acc.token, folderId: d.folderId, enabled: d.enabled !== false };
    } catch (e) {
      d.error = e.message; this.kvSet('drive', d);
      return null;
    }
  }

  superAdmins() {
    return String(this.env.ADMIN_EMAILS || '').split(/[,;\s]+/).map(normEmail).filter(Boolean);
  }
  // 依白名單即時計算角色（移出白名單立刻生效）
  roleOf(email) {
    email = normEmail(email);
    if (this.superAdmins().includes(email)) return 'super';
    const exact = [...this.sql.exec('SELECT role FROM whitelist WHERE entry = ?', email)][0];
    if (exact) return exact.role;
    const domain = '@' + email.split('@')[1];
    const dom = [...this.sql.exec('SELECT role FROM whitelist WHERE entry = ?', domain)][0];
    if (dom) return dom.role;
    return 'member';
  }
  userOut(row) {
    if (!row) return null;
    return { email: row.email, sub: row.sub, name: row.name, picture: row.picture, role: this.roleOf(row.email) };
  }

  async fetch(request) {
    const url = new URL(request.url);
    const p = url.pathname;
    const body = request.method === 'POST' ? await request.json().catch(() => ({})) : {};
    const now = Date.now();
    try {
      switch (p) {
        // ---------- 登入 ----------
        case '/login': {
          const email = normEmail(body.email);
          const existing = [...this.sql.exec('SELECT * FROM users WHERE email = ?', email)][0];
          if (existing) {
            this.sql.exec('UPDATE users SET sub = ?, name = ?, picture = ?, last_login = ? WHERE email = ?', body.sub || existing.sub, body.name || existing.name, body.picture ?? existing.picture, now, email);
          } else {
            this.sql.exec('INSERT INTO users (email, sub, name, picture, created_at, last_login) VALUES (?, ?, ?, ?, ?, ?)', email, body.sub || '', body.name || email, body.picture || '', now, now);
          }
          const token = randomToken();
          this.sql.exec('INSERT INTO sessions (token_hash, email, created_at, expires_at) VALUES (?, ?, ?, ?)', await sha256(token), email, now, now + SESSION_DAYS * 86400000);
          this.sql.exec('DELETE FROM sessions WHERE expires_at < ?', now);
          const user = this.userOut([...this.sql.exec('SELECT * FROM users WHERE email = ?', email)][0]);
          return json({ token, user });
        }
        case '/session': {
          const h = await sha256(String(body.token || ''));
          const s = [...this.sql.exec('SELECT * FROM sessions WHERE token_hash = ?', h)][0];
          if (!s || s.expires_at < now) return json({ user: null });
          const row = [...this.sql.exec('SELECT * FROM users WHERE email = ?', s.email)][0];
          return json({ user: this.userOut(row) });
        }
        case '/logout': {
          this.sql.exec('DELETE FROM sessions WHERE token_hash = ?', await sha256(String(body.token || '')));
          return json({ ok: true });
        }

        // ---------- Google 雲端硬碟儲存 ----------
        case '/drive/save': {
          const old = this.kvGet('drive');
          this.kvSet('drive', { refreshToken: body.refreshToken, email: body.email, folderId: body.folderId, folderLink: body.folderLink || '', connectedBy: normEmail(body.by), connectedAt: now, enabled: true,
            count: old && old.folderId === body.folderId ? old.count || 0 : 0, bytes: old && old.folderId === body.folderId ? old.bytes || 0 : 0 });
          this._acc = null;
          return json({ ok: true });
        }
        case '/drive/folder': {
          // 重新連接時沿用原本的資料夾（還在的話）
          const old = this.kvGet('drive');
          return json({ folderId: old && old.folderId || '', folderLink: old && old.folderLink || '' });
        }
        case '/drive/enabled': {
          const d = this.kvGet('drive');
          return json({ enabled: !!(d && d.refreshToken && d.enabled !== false && !d.error) });
        }
        case '/drive/token': {
          const t = await this.driveToken();
          return json(t || { accessToken: null });
        }
        case '/drive/token-any': {
          // 讀取舊檔用：暫停新上傳時仍可讀
          const t = await this.driveToken();
          return json(t ? { accessToken: t.accessToken } : { accessToken: null });
        }
        case '/drive/usage': {
          const d = this.kvGet('drive');
          if (d) { d.count = (d.count || 0) + (body.count || 0); d.bytes = (d.bytes || 0) + (body.bytes || 0); this.kvSet('drive', d); }
          return json({ ok: true });
        }
        case '/drive/status': {
          const d = this.kvGet('drive');
          if (!d || !d.refreshToken) return json({ connected: false, previous: d ? { email: d.email, count: d.count || 0 } : null });
          const t = await this.driveToken();
          let q = null, folderOk = null;
          if (t) { q = await quota(t.accessToken).catch(() => null); folderOk = await folderAlive(t.accessToken, d.folderId).catch(() => null); }
          return json({ connected: true, ok: !!t, error: d.error || '', email: d.email, folderLink: d.folderLink || `https://drive.google.com/drive/folders/${d.folderId}`,
            folderOk, enabled: d.enabled !== false, connectedAt: d.connectedAt, count: d.count || 0, bytes: d.bytes || 0, quota: q });
        }
        case '/drive/enable': {
          const d = this.kvGet('drive');
          if (!d) return json({ error: 'not_found' }, 404);
          d.enabled = !!body.enabled; this.kvSet('drive', d);
          return json({ ok: true });
        }
        case '/drive/new-folder': {
          const t = await this.driveToken();
          if (!t) return json({ error: 'drive_unavailable' }, 400);
          const f = await createFolder(t.accessToken);
          const d = this.kvGet('drive'); d.folderId = f.id; d.folderLink = f.webViewLink || ''; this.kvSet('drive', d);
          return json({ ok: true });
        }
        case '/drive/disconnect': {
          const d = this.kvGet('drive');
          if (d && d.refreshToken) await revoke(d.refreshToken);
          // 保留資料夾資訊，重新連接同一個帳號時舊檔案仍可讀
          if (d) this.kvSet('drive', { folderId: d.folderId, folderLink: d.folderLink, email: d.email, count: d.count, bytes: d.bytes, disconnected: true });
          this._acc = null;
          return json({ ok: true });
        }
        // ---------- 白名單（站務管理者） ----------
        case '/whitelist/list': {
          const list = [...this.sql.exec('SELECT * FROM whitelist ORDER BY added_at DESC')].map((r) => ({
            entry: r.entry, role: r.role, note: r.note || '', addedBy: r.added_by, addedAt: r.added_at,
          }));
          return json({ list, supers: this.superAdmins() });
        }
        case '/whitelist/add': {
          const by = normEmail(body.by);
          const byRole = this.roleOf(by);
          const added = [], skipped = [];
          for (const raw of (body.entries || []).slice(0, 500)) {
            const entry = normEmail(raw.entry);
            let role = raw.role === 'admin' ? 'admin' : 'teacher';
            if (!validEntry(entry)) { skipped.push({ entry: raw.entry, reason: '格式不正確' }); continue; }
            if (role === 'admin' && byRole !== 'super') { skipped.push({ entry, reason: '只有最高管理者能新增管理者' }); continue; }
            if (this.superAdmins().includes(entry)) { skipped.push({ entry, reason: '已是最高管理者' }); continue; }
            const existing = [...this.sql.exec('SELECT role FROM whitelist WHERE entry = ?', entry)][0];
            if (existing && existing.role === 'admin' && byRole !== 'super') { skipped.push({ entry, reason: '不能修改管理者' }); continue; }
            this.sql.exec('INSERT OR REPLACE INTO whitelist (entry, role, note, added_by, added_at) VALUES (?, ?, ?, ?, ?)', entry, role, String(raw.note || '').slice(0, 100), by, now);
            added.push(entry);
          }
          return json({ added, skipped });
        }
        case '/whitelist/remove': {
          const by = normEmail(body.by);
          const entry = normEmail(body.entry);
          const existing = [...this.sql.exec('SELECT role FROM whitelist WHERE entry = ?', entry)][0];
          if (!existing) return json({ error: 'not_found' }, 404);
          if (existing.role === 'admin' && this.roleOf(by) !== 'super') return json({ error: 'forbidden' }, 403);
          this.sql.exec('DELETE FROM whitelist WHERE entry = ?', entry);
          return json({ ok: true });
        }
        case '/users/list': {
          const counts = new Map();
          for (const r of this.sql.exec('SELECT owner_email, COUNT(*) AS n FROM boards WHERE deleted_at IS NULL AND purged_at IS NULL GROUP BY owner_email')) counts.set(r.owner_email, r.n);
          const list = [...this.sql.exec('SELECT * FROM users ORDER BY last_login DESC LIMIT 2000')].map((r) => ({
            ...this.userOut(r), createdAt: r.created_at, lastLogin: r.last_login, boards: counts.get(r.email) || 0,
          }));
          return json({ list });
        }

        // ---------- 看板歸屬 ----------
        case '/boards/add': {
          this.sql.exec(`INSERT OR REPLACE INTO boards (id, owner_email, title, icon, wallpaper, format, post_count, created_at, updated_at, archived, deleted_at, expires_at)
            VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, 0, NULL, ?)`, body.id, normEmail(body.owner), body.title || '', body.icon || '', body.wallpaper || '', body.format || '', body.postCount || 0, body.createdAt || now, now, body.expiresAt || '');
          return json({ ok: true });
        }
        case '/boards/meta': {
          const fields = [];
          const vals = [];
          for (const [k, col] of [['title', 'title'], ['icon', 'icon'], ['wallpaper', 'wallpaper'], ['cover', 'cover'], ['format', 'format'], ['postCount', 'post_count'], ['expiresAt', 'expires_at']]) {
            if (k in body) { fields.push(col + ' = ?'); vals.push(body[k]); }
          }
          if (!fields.length) return json({ ok: true });
          this.sql.exec(`UPDATE boards SET ${fields.join(', ')}, updated_at = ? WHERE id = ?`, ...vals, now, body.id);
          return json({ ok: true });
        }
        case '/boards/get': {
          const r = [...this.sql.exec('SELECT * FROM boards WHERE id = ?', body.id)][0];
          return json({ board: r ? this.boardOut(r) : null });
        }
        case '/boards/mine': {
          const email = normEmail(body.email);
          const list = [...this.sql.exec('SELECT * FROM boards WHERE owner_email = ? AND deleted_at IS NULL AND purged_at IS NULL ORDER BY updated_at DESC', email)].map((r) => this.boardOut(r));
          const deleted = [...this.sql.exec('SELECT * FROM boards WHERE owner_email = ? AND deleted_at IS NOT NULL AND purged_at IS NULL ORDER BY deleted_at DESC', email)].map((r) => this.boardOut(r));
          return json({ list, deleted });
        }
        case '/boards/usage': { // 看板回報用了多少空間（不更動「最近更新」時間）
          for (const u of Array.isArray(body.list) ? body.list : []) {
            this.sql.exec('UPDATE boards SET bytes_site = ?, bytes_drive = ? WHERE id = ?', Math.max(0, +u.site || 0), Math.max(0, +u.drive || 0), String(u.id || ''));
          }
          return json({ ok: true });
        }
        case '/boards/usage-missing': {
          const ids = [...this.sql.exec('SELECT id FROM boards WHERE purged_at IS NULL AND bytes_site IS NULL LIMIT ?', Math.min(200, body.limit || 100))].map((r) => r.id);
          return json({ ids });
        }
        case '/boards/all': {
          const list = [...this.sql.exec('SELECT * FROM boards WHERE purged_at IS NULL ORDER BY updated_at DESC LIMIT 5000')].map((r) => this.boardOut(r));
          return json({ list });
        }
        case '/boards/set': {
          const r = [...this.sql.exec('SELECT * FROM boards WHERE id = ?', body.id)][0];
          if (!r) return json({ error: 'not_found' }, 404);
          if ('archived' in body) this.sql.exec('UPDATE boards SET archived = ? WHERE id = ?', body.archived ? 1 : 0, body.id);
          if ('deleted' in body) this.sql.exec('UPDATE boards SET deleted_at = ? WHERE id = ?', body.deleted ? now : null, body.id);
          if ('owner' in body) this.sql.exec('UPDATE boards SET owner_email = ? WHERE id = ?', normEmail(body.owner), body.id);
          return json({ ok: true });
        }
        // ---------- 每日清理 ----------
        case '/boards/cleanup-list': {
          const t = body.now || now;
          const ids = (q, ...a) => [...this.sql.exec(q, ...a)].map((r) => r.id);
          const today = new Date(t + 8 * 3600000).toISOString().slice(0, 10); // 台灣日期
          return json({
            expire: ids('SELECT id FROM boards WHERE expires_at IS NOT NULL AND expires_at != \'\' AND expires_at < ? AND deleted_at IS NULL AND purged_at IS NULL', today),
            purge: ids('SELECT id FROM boards WHERE deleted_at IS NOT NULL AND deleted_at <= ? AND purged_at IS NULL', t - PURGE_AFTER),
            recheck: ids('SELECT id FROM boards WHERE purged_at IS NOT NULL AND leftover > 0'),
            live: ids('SELECT id FROM boards WHERE purged_at IS NULL'),
          });
        }
        case '/run-cleanup': return json(await dailyCleanup(this.cleanupIO(), body.now)); // 本機測試用（走跟每日 alarm 一樣的路徑）
        case '/origin': { // 網站網址（每日清理時用來清除快取）
          if (body.origin && this.kvGet('origin') !== body.origin) this.kvSet('origin', body.origin);
          return json({ origin: this.kvGet('origin') || '' });
        }
        case '/boards/purged': {
          this.sql.exec('UPDATE boards SET purged_at = COALESCE(purged_at, ?), leftover = ? WHERE id = ?', now, Math.max(0, body.left | 0), body.id);
          return json({ ok: true });
        }
        case '/stats': {
          const one = (q, ...a) => [...this.sql.exec(q, ...a)][0].n;
          return json({
            users: one('SELECT COUNT(*) AS n FROM users'),
            teachers: [...this.sql.exec('SELECT email FROM users')].filter((r) => ROLE_RANK[this.roleOf(r.email)] >= 1).length,
            boards: one('SELECT COUNT(*) AS n FROM boards WHERE deleted_at IS NULL AND purged_at IS NULL'),
            whitelist: one('SELECT COUNT(*) AS n FROM whitelist'),
          });
        }
      }
      return json({ error: 'not_found' }, 404);
    } catch (err) {
      return json({ error: String(err.message || err) }, 500);
    }
  }

  boardOut(r) {
    return {
      id: r.id, owner: r.owner_email, title: r.title, icon: r.icon, wallpaper: r.wallpaper, cover: r.cover || '', format: r.format,
      postCount: r.post_count, createdAt: r.created_at, updatedAt: r.updated_at, archived: !!r.archived, deletedAt: r.deleted_at || null,
      expiresAt: r.expires_at || '', purgedAt: r.purged_at || null,
      bytesSite: r.bytes_site ?? null, bytesDrive: r.bytes_drive ?? null,
    };
  }
}
