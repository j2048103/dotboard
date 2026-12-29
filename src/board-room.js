// 點點板 DotBoard — 每個看板一個 Durable Object（內建 SQLite＋WebSocket Hibernation）
import { DurableObject } from 'cloudflare:workers';
import { uploadToDrive, streamToDrive, fetchFromDrive, createSubfolder, renameOnDrive, folderAlive, trashOnDrive, DRIVE_MAX, LOCAL_MAX } from './drive.js';

// ---------- 防濫用上限（避免有人用程式灌爆空間） ----------
const MB = 1024 * 1024;
const BOARD_SITE_QUOTA = 300 * MB;      // 每個看板存在網站內的檔案總量
const BOARD_DRIVE_QUOTA = 5 * 1024 * MB; // 每個看板存到雲端硬碟的檔案總量
const UPLOAD_WINDOW = 10 * 60 * 1000;   // 上傳頻率計算區間：10 分鐘
const UPLOAD_PER_PERSON = { n: 20, bytes: 200 * MB };   // 每位學生每 10 分鐘
const UPLOAD_PER_IP = { n: 300, bytes: 1500 * MB };     // 同一個網路（整間教室共用）每 10 分鐘
const MAX_POSTS = 2000;                 // 每個看板貼文上限（學生）
const POSTS_PER_MIN = 20;               // 每位學生每分鐘發文
const COMMENTS_PER_MIN = 40;            // 每位學生每分鐘留言
const ORPHAN_GRACE = 24 * 60 * 60 * 1000; // 上傳後 24 小時沒被任何貼文使用 → 清掉
const TRASH_BATCH = 30;                 // 永久清除時，每次最多把幾個雲端硬碟檔案移到垃圾桶（免費方案每次對外連線有上限）
const FILE_REF_RE = /\/api\/boards\/([a-z0-9]{4,16})\/files\/([a-z0-9]{8,32})/g;

const ID_ALPHABET = 'abcdefghijkmnpqrstuvwxyz23456789';
const rid = (len = 12) => {
  const bytes = crypto.getRandomValues(new Uint8Array(len));
  let s = '';
  for (const b of bytes) s += ID_ALPHABET[b % ID_ALPHABET.length];
  return s;
};
const now = () => Date.now();
const json = (data, status = 200) =>
  new Response(JSON.stringify(data), {
    status,
    headers: { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store' },
  });

async function sha256(text) {
  const buf = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(text));
  return [...new Uint8Array(buf)].map((b) => b.toString(16).padStart(2, '0')).join('');
}

const FORMATS = ['wall', 'grid', 'stream', 'columns', 'canvas', 'timeline', 'map', 'table'];
const REACTIONS = ['none', 'like', 'vote', 'star', 'grade'];
const PERMS = ['view', 'comment', 'write'];
const ROLE_RANK = { view: 0, comment: 1, write: 2, admin: 3 };
const COLORS = ['', 'white', 'red', 'orange', 'yellow', 'lime', 'blue', 'purple', 'pink', 'gray', 'dark'];

const DEFAULT_BOARD = {
  cover: '',
  showBanner: true,
  allowUploads: true,
  title: '未命名看板',
  description: '',
  icon: '📌',
  format: 'wall',
  wallpaper: 'aurora',
  theme: 'auto',
  font: 'sans',
  postSize: 'M',
  sort: 'manual',
  reactions: 'like',
  voteBudget: 0,
  showAuthor: true,
  allowAnon: true,
  permission: 'write',
  comments: true,
  moderation: false,
  profanityFilter: true,
  hiddenUntilReveal: false,
  frozen: false,
  newPostPosition: 'end',
  loginRequired: false,
  allowedDomain: '',
  handsEnabled: true,
  expiresAt: '',
};

// 公開可修改的看板設定與型別檢查
const BOARD_FIELDS = {
  title: (v) => typeof v === 'string' && v.length <= 120,
  cover: (v) => v === '' || (typeof v === 'string' && /^\/api\/boards\/[a-z0-9]{4,16}\/files\/[a-z0-9]{8,32}$/.test(v)),
  showBanner: (v) => typeof v === 'boolean',
  allowUploads: (v) => typeof v === 'boolean',
  description: (v) => typeof v === 'string' && v.length <= 1000,
  icon: (v) => typeof v === 'string' && v.length <= 16,
  format: (v) => FORMATS.includes(v),
  wallpaper: (v) => typeof v === 'string' && v.length <= 300,
  theme: (v) => ['auto', 'light', 'dark'].includes(v),
  font: (v) => ['sans', 'serif', 'round', 'mono', 'hand'].includes(v),
  postSize: (v) => ['S', 'M', 'L'].includes(v),
  sort: (v) => ['manual', 'newest', 'oldest', 'likes', 'title'].includes(v),
  reactions: (v) => REACTIONS.includes(v),
  voteBudget: (v) => Number.isInteger(v) && v >= 0 && v <= 99,
  showAuthor: (v) => typeof v === 'boolean',
  allowAnon: (v) => typeof v === 'boolean',
  permission: (v) => PERMS.includes(v),
  comments: (v) => typeof v === 'boolean',
  moderation: (v) => typeof v === 'boolean',
  profanityFilter: (v) => typeof v === 'boolean',
  hiddenUntilReveal: (v) => typeof v === 'boolean',
  frozen: (v) => typeof v === 'boolean',
  newPostPosition: (v) => ['start', 'end'].includes(v),
  loginRequired: (v) => typeof v === 'boolean',
  allowedDomain: (v) => typeof v === 'string' && v.length <= 100 && (v === '' || /^@?[a-z0-9.-]+\.[a-z]{2,}$/i.test(v)),
  handsEnabled: (v) => typeof v === 'boolean',
  // 保存期限（YYYY-MM-DD，空白＝不限）：到期當天結束後看板會移到「已刪除」，再過 30 天永久清除
  expiresAt: (v) => v === '' || (typeof v === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(v) && !isNaN(Date.parse(v))),
};
// 這些設定改變時，每個人看得到的貼文會不同，需要重送快照
const VISIBILITY_FIELDS = ['moderation', 'hiddenUntilReveal', 'showAuthor', 'permission'];

// 附件裡的網址只接受 http(s) 或本站上傳的檔案，擋掉 javascript: 之類會執行程式的網址
const URL_KEYS = ['url', 'image', 'source', 'thumbnail', 'href', 'src', 'poster'];
const safeAttUrl = (u) => u === null || u === '' || (typeof u === 'string' && u.length <= 4000 && (/^https?:\/\/[^\s]+$/i.test(u) || /^\/api\/boards\/[a-z0-9]{4,16}\/files\/[a-z0-9]{8,32}$/.test(u)));
const safeAtt = (v) => Object.entries(v).every(([k, x]) => (URL_KEYS.includes(k) ? safeAttUrl(x) : !x || typeof x !== 'object' || safeAtt(x)));

// 看板密碼：同一個網路 10 分鐘內最多輸錯 60 次
const PW_MAX_FAILS = 60;
const PW_WINDOW = 10 * 60 * 1000;

const POST_FIELDS = {
  sectionId: (v) => v === null || (typeof v === 'string' && v.length <= 20),
  title: (v) => typeof v === 'string' && v.length <= 300,
  body: (v) => typeof v === 'string' && v.length <= 20000,
  color: (v) => COLORS.includes(v),
  att: (v) => v === null || (typeof v === 'object' && JSON.stringify(v).length <= 200000 && safeAtt(v)),
  x: (v) => typeof v === 'number' && isFinite(v),
  y: (v) => typeof v === 'number' && isFinite(v),
  w: (v) => typeof v === 'number' && v >= 120 && v <= 900,
  lat: (v) => v === null || (typeof v === 'number' && v >= -90 && v <= 90),
  lng: (v) => v === null || (typeof v === 'number' && v >= -180 && v <= 180),
  place: (v) => typeof v === 'string' && v.length <= 200,
  date: (v) => v === null || (typeof v === 'string' && v.length <= 30),
  sort: (v) => typeof v === 'number' && isFinite(v),
  pinned: (v) => typeof v === 'boolean',
};

const BAD_WORDS = ['幹你娘', '幹您娘', '操你媽', '操你', '靠北', '靠腰', '王八蛋', '他媽的', '去死', '白癡', '白痴', '智障', '腦殘',
  'fuck', 'shit', 'bitch', 'asshole', 'bastard', 'dick', 'cunt'];
function cleanText(s) {
  if (!s) return s;
  let out = s;
  for (const w of BAD_WORDS) {
    const re = new RegExp(w.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'), 'gi');
    out = out.replace(re, '＊'.repeat(w.length));
  }
  return out;
}

export class BoardRoom extends DurableObject {
  constructor(ctx, env) {
    super(ctx, env);
    this.sql = ctx.storage.sql;
    this.rate = new Map();
    this.upRate = new Map();
    this.actRate = new Map();
    this._gcAt = 0;
    // 心跳由平台自動回覆：不喚醒物件、不佔每日請求額度
    try { ctx.setWebSocketAutoResponse(new WebSocketRequestResponsePair('{"t":"ping"}', '{"t":"pong"}')); } catch {}
    ctx.blockConcurrencyWhile(async () => {
      this.sql.exec(`
        CREATE TABLE IF NOT EXISTS meta (k TEXT PRIMARY KEY, v TEXT);
        CREATE TABLE IF NOT EXISTS sections (id TEXT PRIMARY KEY, data TEXT NOT NULL);
        CREATE TABLE IF NOT EXISTS posts (id TEXT PRIMARY KEY, data TEXT NOT NULL);
        CREATE TABLE IF NOT EXISTS comments (id TEXT PRIMARY KEY, post_id TEXT NOT NULL, data TEXT NOT NULL);
        CREATE TABLE IF NOT EXISTS reactions (post_id TEXT NOT NULL, client_id TEXT NOT NULL, kind TEXT NOT NULL, value REAL NOT NULL,
          PRIMARY KEY (post_id, client_id, kind));
        CREATE TABLE IF NOT EXISTS connectors (id TEXT PRIMARY KEY, data TEXT NOT NULL);
        CREATE TABLE IF NOT EXISTS files (id TEXT PRIMARY KEY, name TEXT, type TEXT, size INTEGER, chunks INTEGER, created_at INTEGER);
        CREATE TABLE IF NOT EXISTS file_chunks (file_id TEXT NOT NULL, idx INTEGER NOT NULL, data BLOB, PRIMARY KEY (file_id, idx));
        CREATE TABLE IF NOT EXISTS reviews (round TEXT NOT NULL, post_id TEXT NOT NULL, reviewer TEXT NOT NULL, data TEXT NOT NULL,
          PRIMARY KEY (round, post_id, reviewer));
      `);
      try { this.sql.exec('ALTER TABLE files ADD COLUMN drive_id TEXT'); } catch {}
      // used：曾經被貼文使用過（既有檔案一律視為用過，永遠不會被自動清理）
      try { this.sql.exec('ALTER TABLE files ADD COLUMN used INTEGER DEFAULT 1'); } catch {}
      this.load();
    });
  }

  // ---------- 狀態載入與儲存 ----------
  load() {
    const meta = {};
    for (const r of this.sql.exec('SELECT k, v FROM meta')) meta[r.k] = JSON.parse(r.v);
    this.meta = meta;
    this.board = meta.board || null;
    this.sections = new Map();
    for (const r of this.sql.exec('SELECT id, data FROM sections')) this.sections.set(r.id, JSON.parse(r.data));
    this.posts = new Map();
    for (const r of this.sql.exec('SELECT id, data FROM posts')) this.posts.set(r.id, JSON.parse(r.data));
    this.comments = new Map();
    for (const r of this.sql.exec('SELECT id, data FROM comments')) this.comments.set(r.id, JSON.parse(r.data));
    this.connectors = new Map();
    for (const r of this.sql.exec('SELECT id, data FROM connectors')) this.connectors.set(r.id, JSON.parse(r.data));
    this.reactions = [];
    for (const r of this.sql.exec('SELECT post_id, client_id, kind, value FROM reactions')) {
      this.reactions.push({ p: r.post_id, c: r.client_id, k: r.kind, v: r.value });
    }
    this.reviews = [];
    for (const r of this.sql.exec('SELECT round, post_id, reviewer, data FROM reviews')) {
      this.reviews.push({ round: r.round, postId: r.post_id, reviewer: r.reviewer, ...JSON.parse(r.data) });
    }
  }
  setMeta(k, v) {
    this.meta[k] = v;
    if (v === undefined || v === null) this.sql.exec('DELETE FROM meta WHERE k = ?', k);
    else this.sql.exec('INSERT OR REPLACE INTO meta (k, v) VALUES (?, ?)', k, JSON.stringify(v));
  }
  saveBoard() { this.setMeta('board', this.board); this.markUsed(this.board.cover); this.markUsed(this.board.wallpaper); }
  // 檔案一被貼文或封面用到就標記，之後永遠不會被自動清理
  markUsed(v) {
    if (!v) return;
    const str = typeof v === 'string' ? v : JSON.stringify(v);
    if (!str.includes('/files/')) return;
    try { for (const m of str.matchAll(/\/files\/([a-z0-9]{8,32})/g)) this.sql.exec('UPDATE files SET used = 1 WHERE id = ? AND used = 0', m[1]); } catch { /* 資料表尚未建立 */ }
  }
  saveSection(s) { this.sections.set(s.id, s); this.sql.exec('INSERT OR REPLACE INTO sections (id, data) VALUES (?, ?)', s.id, JSON.stringify(s)); }
  savePost(p) { this.posts.set(p.id, p); const j = JSON.stringify(p); this.sql.exec('INSERT OR REPLACE INTO posts (id, data) VALUES (?, ?)', p.id, j); this.markUsed(j); }
  saveComment(c) { this.comments.set(c.id, c); this.sql.exec('INSERT OR REPLACE INTO comments (id, post_id, data) VALUES (?, ?, ?)', c.id, c.postId, JSON.stringify(c)); }
  saveConnector(c) { this.connectors.set(c.id, c); this.sql.exec('INSERT OR REPLACE INTO connectors (id, data) VALUES (?, ?)', c.id, JSON.stringify(c)); }

  // ---------- HTTP ----------
  async fetch(request) {
    const url = new URL(request.url);
    const path = url.pathname;

    const user = this.userFromHeader(request);
    if (path === '/_init' && request.method === 'POST') return this.init(await request.json());
    if (!this.board) return json({ error: 'not_found' }, 404);

    // 只有 Worker 內部會呼叫（外部路徑 /_ 開頭會被 Worker 擋下）
    if (path === '/_claim') return this.claim(await request.json().catch(() => ({})), user);
    if (path === '/_set-deleted') {
      const body = await request.json().catch(() => ({}));
      this.setMeta('deleted', body.deleted ? now() : null);
      if (body.deleted) this.kickAll('deleted');
      // 復原「過了保存期限而被刪除」的看板：清掉保存期限，免得隔天又被自動刪除
      if (!body.deleted && body.clearExpire && this.board.expiresAt) { this.board.expiresAt = ''; this.setMeta('board', this.board); }
      return json({ ok: true });
    }
    if (path === '/_usage') return json(this.storageUsed());
    if (path === '/_refs') return json({ refs: this.foreignRefs() });
    if (path === '/_purge') {
      const body = await request.json().catch(() => ({}));
      return json(await this.purge(Array.isArray(body.keep) ? body.keep.map(String) : []));
    }
    if (path === '/_set-owner') {
      const body = await request.json().catch(() => ({}));
      this.setMeta('ownerEmail', String(body.owner || '').toLowerCase());
      this.refreshRoles();
      return json({ ok: true });
    }

    if (path === '/info') {
      if (this.meta.deleted) return json({ error: 'deleted' }, 410);
      return json({
        id: this.board.id, title: this.board.title, icon: this.board.icon, hasPassword: !!this.meta.pwHash,
        loginRequired: !!this.board.loginRequired, allowedDomain: this.board.allowedDomain || '',
        owned: !!this.meta.ownerEmail, isOwner: !!(user && this.isManager(user)),
      });
    }
    if (path === '/join' && request.method === 'POST') {
      const body = await request.json().catch(() => ({}));
      const auth = await this.authenticate({ ...body, user, ip: request.headers.get('cf-connecting-ip') || '' });
      if (auth.error) return json({ error: auth.error }, 401);
      return json({ ok: true, role: auth.role, title: this.board.title, icon: this.board.icon, cid: auth.cid, name: auth.name });
    }
    if (path === '/ws') {
      if (request.headers.get('upgrade') !== 'websocket') return json({ error: 'expected_websocket' }, 426);
      const q = url.searchParams;
      const auth = await this.authenticate({ cid: q.get('cid'), name: q.get('name'), pw: q.get('pw'), k: q.get('k'), user, ip: request.headers.get('cf-connecting-ip') || '' });
      if (auth.error) return json({ error: auth.error }, 401);
      const pair = new WebSocketPair();
      const sid = rid(8);
      const info = {
        sid,
        cid: auth.cid,
        name: auth.name,
        role: auth.role,
        email: auth.email || '',
        manager: !!(user && this.isManager(user)),
        siteAdmin: !!(user && (user.role === 'super' || user.role === 'admin')),
        viaKey: !!auth.viaKey,
        picture: (user && user.picture) || '',
        color: q.get('color') || '',
        joinedAt: now(),
      };
      this.ctx.acceptWebSocket(pair[1]);
      pair[1].serializeAttachment(info);
      if (auth.role !== 'admin') {
        const people = this.meta.people || {};
        const prev = people[auth.cid];
        people[auth.cid] = { name: auth.name, email: auth.email || '', first: prev ? prev.first : now(), last: now() };
        const keys = Object.keys(people);
        if (keys.length > 1000) delete people[keys[0]];
        this.setMeta('people', people);
      }
      this.sendTo(pair[1], this.snapshot(info));
      this.broadcast({ t: 'join', user: this.publicUser(info) }, (a) => a.sid !== sid);
      return new Response(null, { status: 101, webSocket: pair[0] });
    }
    if (path === '/export') {
      const auth = await this.authenticate({ ...this.headerAuth(request), user });
      if (auth.error || auth.role !== 'admin') return json({ error: 'forbidden' }, 403);
      return json(this.exportData());
    }
    if (path === '/files' && request.method === 'POST') return this.uploadFile(request, user);
    const fm = path.match(/^\/files\/([a-z0-9]{8,32})$/);
    if (fm && request.method === 'GET') return this.serveFile(fm[1], request);

    return json({ error: 'not_found' }, 404);
  }

  headerAuth(request) {
    const h = request.headers;
    return { cid: h.get('x-cid'), name: decodeURIComponent(h.get('x-name') || ''), pw: h.get('x-pw') || '', k: h.get('x-key') || '' };
  }

  userFromHeader(request) {
    const raw = request.headers.get('x-user');
    if (!raw) return null;
    try {
      const u = JSON.parse(decodeURIComponent(raw));
      return u && u.email ? { ...u, email: String(u.email).toLowerCase() } : null;
    } catch { return null; }
  }
  // 看板擁有者、共同管理者、站務管理者
  isManager(user) {
    if (!user) return false;
    if (user.role === 'super' || user.role === 'admin') return true;
    return user.email === this.meta.ownerEmail || (this.meta.coAdmins || []).includes(user.email);
  }
  domainOk(email) {
    const d = (this.board.allowedDomain || '').replace(/^@/, '').toLowerCase();
    return !d || (!!email && email.endsWith('@' + d));
  }

  // 防止有人一直猜看板密碼：只計算輸錯的次數，全班共用同一個網路也夠用
  pwTries(ip, failed) {
    if (!this.tries) this.tries = new Map();
    const t = Date.now();
    let r = this.tries.get(ip);
    if (!r || t > r.until) { r = { n: 0, until: t + PW_WINDOW }; if (this.tries.size > 500) this.tries.clear(); }
    if (failed) { r.n++; this.tries.set(ip, r); }
    return r.n >= PW_MAX_FAILS;
  }

  async authenticate({ cid, name, pw, k, user, ip = '' }) {
    if (this.meta.deleted) return { error: 'deleted' };
    if (user) { cid = 'g:' + (user.sub || user.email); name = user.name || user.email.split('@')[0]; }
    if (!cid || typeof cid !== 'string' || cid.length > 80) return { error: 'bad_client' };
    name = String(name || '').trim().slice(0, 30) || '訪客';
    const email = user ? user.email : '';
    if (this.isManager(user)) return { cid, name, email, role: 'admin' };
    if (k && this.meta.keyHash && (await sha256(this.meta.salt + ':key:' + k)) === this.meta.keyHash) {
      return { cid, name, email, role: 'admin', viaKey: true };
    }
    if (this.board.loginRequired && !user) return { error: 'login_required' };
    if (!this.domainOk(email) && (this.board.loginRequired || this.board.allowedDomain)) return { error: user ? 'domain' : 'login_required' };
    if (this.meta.pwHash) {
      if (!pw) return { error: 'password' };
      if (this.pwTries(ip)) return { error: 'too_many' };
      if ((await sha256(this.meta.salt + ':pw:' + pw)) !== this.meta.pwHash) { this.pwTries(ip, true); return { error: 'password' }; }
    }
    return { cid, name, email, role: this.board.permission };
  }

  async claim(body, user) {
    if (!user) return json({ error: 'login_required' }, 401);
    const keyOk = body.key && this.meta.keyHash && (await sha256(this.meta.salt + ':key:' + body.key)) === this.meta.keyHash;
    if (!keyOk && !(user.role === 'super' || user.role === 'admin')) return json({ error: 'forbidden' }, 403);
    if (this.meta.ownerEmail && this.meta.ownerEmail !== user.email && !(user.role === 'super' || user.role === 'admin')) {
      return json({ error: 'owned' }, 409);
    }
    this.setMeta('ownerEmail', user.email);
    this.refreshRoles();
    return json(this.dirMeta());
  }
  dirMeta() {
    const b = this.board;
    return { title: b.title, icon: b.icon, wallpaper: b.wallpaper, cover: b.cover || '', format: b.format, postCount: [...this.posts.values()].filter((p) => !p.deletedAt).length, createdAt: b.createdAt, expiresAt: b.expiresAt || '' };
  }
  notifyDir(patch) {
    if (!this.env.DIRECTORY || !this.meta.ownerEmail) return;
    const stub = this.env.DIRECTORY.get(this.env.DIRECTORY.idFromName('main'));
    stub.fetch('https://dir/boards/meta', { method: 'POST', body: JSON.stringify({ id: this.board.id, ...patch }) }).catch(() => {});
  }
  notifyCount() { this.notifyDir({ postCount: [...this.posts.values()].filter((p) => !p.deletedAt).length }); }
  kickAll(reason) {
    for (const ws of this.ctx.getWebSockets()) {
      this.sendTo(ws, { t: 'kicked', reason });
      try { ws.close(4000, reason); } catch { /* ignore */ }
    }
  }
  // 擁有者變更後，重新判斷每條連線的角色
  refreshRoles() {
    for (const ws of this.ctx.getWebSockets()) {
      const a = ws.deserializeAttachment();
      if (!a || !a.email) continue;
      const isMgr = a.email === this.meta.ownerEmail || (this.meta.coAdmins || []).includes(a.email) || a.siteAdmin;
      const role = isMgr ? 'admin' : (a.viaKey ? 'admin' : this.board.permission);
      if (role !== a.role) { a.role = role; a.manager = isMgr; ws.serializeAttachment(a); this.sendTo(ws, this.snapshot(a)); }
    }
  }

  async init(body) {
    if (this.board) return json({ error: 'exists' }, 409);
    const raw = JSON.stringify(body);
    if (raw.length > 6_000_000) return json({ error: 'too_large' }, 413);
    const salt = rid(16);
    this.setMeta('salt', salt);
    this.setMeta('keyHash', await sha256(salt + ':key:' + body.adminKey));
    const b = { ...DEFAULT_BOARD, id: body.id, createdAt: now() };
    const src = body.board || {};
    for (const [k, check] of Object.entries(BOARD_FIELDS)) if (k in src && k !== 'expiresAt' && check(src[k])) b[k] = src[k]; // 複製看板不沿用保存期限
    this.board = b;
    this.saveBoard();
    if (body.ownerEmail) this.setMeta('ownerEmail', String(body.ownerEmail).toLowerCase());
    if (typeof body.password === 'string' && body.password) {
      this.setMeta('pwHash', await sha256(salt + ':pw:' + body.password));
    }

    // 範本／匯入內容
    const sectionIdMap = new Map();
    const sections = Array.isArray(body.sections) ? body.sections.slice(0, 50) : [];
    sections.forEach((s, i) => {
      const id = rid(8);
      if (s.id) sectionIdMap.set(s.id, id);
      this.saveSection({ id, title: String(s.title || '').slice(0, 120), sort: typeof s.sort === 'number' ? s.sort : i, color: s.color || '' });
    });
    if (this.sections.size === 0) this.saveSection({ id: rid(8), title: '想法', sort: 0, color: '' });
    const firstSection = [...this.sections.values()].sort((a, b) => a.sort - b.sort)[0].id;
    const postIdMap = new Map();
    const posts = Array.isArray(body.posts) ? body.posts.slice(0, 2000) : [];
    posts.forEach((p, i) => {
      const id = rid(12);
      if (p.id) postIdMap.set(p.id, id);
      const post = this.newPost({ cid: p.authorId || 'system', name: p.authorName || '點點板' }, p, i);
      post.id = id;
      post.sort = typeof p.sort === 'number' ? p.sort : i;
      post.sectionId = (p.sectionId && sectionIdMap.get(p.sectionId)) || (typeof p.section === 'number' && [...sectionIdMap.values()][p.section]) || firstSection;
      if (p.createdAt) post.createdAt = p.createdAt;
      this.savePost(post);
    });
    for (const c of Array.isArray(body.connectors) ? body.connectors.slice(0, 2000) : []) {
      const from = postIdMap.get(c.from), to = postIdMap.get(c.to);
      if (from && to) this.saveConnector({ id: rid(10), from, to, label: String(c.label || '').slice(0, 60), authorId: 'system' });
    }
    for (const c of Array.isArray(body.comments) ? body.comments.slice(0, 10000) : []) {
      const postId = postIdMap.get(c.postId);
      if (postId) this.saveComment({ id: rid(10), postId, authorId: c.authorId || 'system', authorName: c.authorName || '', body: String(c.body || '').slice(0, 2000), createdAt: c.createdAt || now() });
    }
    return json({ ok: true, ...this.dirMeta() });
  }

  exportData() {
    const alive = [...this.posts.values()].filter((p) => !p.deletedAt);
    const ids = new Set(alive.map((p) => p.id));
    const board = { ...this.board };
    return {
      app: 'dotboard',
      version: 1,
      exportedAt: new Date().toISOString(),
      board,
      sections: [...this.sections.values()],
      posts: alive,
      comments: [...this.comments.values()].filter((c) => ids.has(c.postId)),
      reactions: this.reactions.filter((r) => ids.has(r.p)),
      connectors: [...this.connectors.values()].filter((c) => ids.has(c.from) && ids.has(c.to)),
      // 課後資料（匯入時會略過）
      people: this.meta.people || {},
      quizHistory: (this.meta.quizHistory || []).concat(this.meta.quiz && Object.keys(this.meta.quiz.answers || {}).length ? [{ ...this.meta.quiz, endedAt: null }] : []),
      reviewRounds: (this.meta.reviewHistory || []).concat(this.meta.review ? [this.meta.review] : []),
      reviews: this.reviews.map((r) => ({ ...r })),
      hands: this.meta.hands || [],
      scoreboard: this.meta.scoreboard || null,
    };
  }

  // ---------- 附件 ----------
  async uploadFile(request, user) {
    const auth = await this.authenticate({ ...this.headerAuth(request), user });
    if (auth.error) return json({ error: auth.error }, 401);
    if (ROLE_RANK[auth.role] < ROLE_RANK.write) return json({ error: 'forbidden' }, 403);
    if (this.board.frozen && auth.role !== 'admin') return json({ error: 'frozen' }, 403);
    const isAdmin = auth.role === 'admin';
    if (this.board.allowUploads === false && !isAdmin) return json({ error: 'uploads_off' }, 403);
    const declared = Number(request.headers.get('content-length') || 0);
    if (declared > DRIVE_MAX) return json({ error: 'too_large' }, 413);
    if (!isAdmin) {
      const lim = this.checkUploadRate(auth.cid || 'anon', request.headers.get('cf-connecting-ip') || 'local', declared);
      if (lim) return json({ error: lim }, 429);
    }
    const used = this.storageUsed();
    const id = rid(16);
    const name = decodeURIComponent(request.headers.get('x-filename') || 'file').slice(0, 200);
    const type = (request.headers.get('content-type') || 'application/octet-stream').slice(0, 100);
    const drive = await this.driveCall('/drive/token');
    const driveOn = drive && drive.accessToken && drive.enabled;
    // 超過 10 MB 的大檔案（只有連接雲端硬碟時允許）：直接串流到雲端硬碟
    if (declared > LOCAL_MAX) {
      if (!driveOn) return json({ error: 'too_large' }, 413);
      if (used.drive + declared > BOARD_DRIVE_QUOTA) return json({ error: 'board_full' }, 507);
      try {
        const folder = await this.boardFolder(drive);
        const driveId = await streamToDrive(drive.accessToken, folder, { name, type, size: declared, stream: request.body, props: { dotboardBoard: this.board.id, dotboardFile: id } });
        this.sql.exec('INSERT INTO files (id, name, type, size, chunks, created_at, drive_id, used) VALUES (?, ?, ?, ?, 0, ?, ?, 0)', id, name, type, declared, now(), driveId);
        this.driveCall('/drive/usage', { count: 1, bytes: declared });
        this.reportUsage();
        return json({ id, url: `/api/boards/${this.board.id}/files/${id}`, name, type, size: declared, store: 'drive' });
      } catch (e) {
        console.log('drive stream upload failed', e && e.message);
        return json({ error: 'upload_failed' }, 502);
      }
    }
    const buf = new Uint8Array(await request.arrayBuffer());
    if (buf.length === 0) return json({ error: 'empty' }, 400);
    if (buf.length > LOCAL_MAX && !driveOn) return json({ error: 'too_large' }, 413);
    this.gcFiles().catch(() => {});
    // 有連接 Google 雲端硬碟就存過去；失敗時退回存在網站內
    if (driveOn && used.drive + buf.length <= BOARD_DRIVE_QUOTA) {
      try {
        const folder = await this.boardFolder(drive);
        const driveId = await uploadToDrive(drive.accessToken, folder, {
          name, type, bytes: buf, props: { dotboardBoard: this.board.id, dotboardFile: id },
        });
        this.sql.exec('INSERT INTO files (id, name, type, size, chunks, created_at, drive_id, used) VALUES (?, ?, ?, ?, 0, ?, ?, 0)', id, name, type, buf.length, now(), driveId);
        this.driveCall('/drive/usage', { count: 1, bytes: buf.length });
        this.reportUsage();
        return json({ id, url: `/api/boards/${this.board.id}/files/${id}`, name, type, size: buf.length, store: 'drive' });
      } catch (e) { console.log('drive upload failed', e && e.message); }
    }
    if (buf.length > LOCAL_MAX) return json({ error: 'too_large' }, 413);
    if (used.site + buf.length > BOARD_SITE_QUOTA) return json({ error: 'board_full' }, 507);
    const CHUNK = 1024 * 1024;
    const chunks = Math.ceil(buf.length / CHUNK);
    this.ctx.storage.transactionSync(() => {
      this.sql.exec('INSERT INTO files (id, name, type, size, chunks, created_at, used) VALUES (?, ?, ?, ?, ?, ?, 0)', id, name, type, buf.length, chunks, now());
      for (let i = 0; i < chunks; i++) {
        this.sql.exec('INSERT INTO file_chunks (file_id, idx, data) VALUES (?, ?, ?)', id, i, buf.slice(i * CHUNK, (i + 1) * CHUNK));
      }
    });
    this.reportUsage();
        return json({ id, url: `/api/boards/${this.board.id}/files/${id}`, name, type, size: buf.length, store: 'site' });
  }

  // 告訴 Directory 這個看板用了多少空間（管理後台「所有看板」顯示用）
  reportUsage() {
    if (!this.env.DIRECTORY || !this.meta.ownerEmail || this.meta.purged || !this.board) return;
    const u = this.storageUsed();
    const stub = this.env.DIRECTORY.get(this.env.DIRECTORY.idFromName('main'));
    stub.fetch('https://dir/boards/usage', { method: 'POST', body: JSON.stringify({ list: [{ id: this.board.id, site: u.site, drive: u.drive }] }) }).catch(() => {});
  }
  storageUsed() {
    const r = [...this.sql.exec('SELECT COALESCE(SUM(CASE WHEN drive_id IS NULL THEN size END), 0) AS site, COALESCE(SUM(CASE WHEN drive_id IS NOT NULL THEN size END), 0) AS drv FROM files')][0] || {};
    return { site: r.site || 0, drive: r.drv || 0 };
  }

  // 上傳頻率：每位學生、每個網路各自計算；超過就請他稍後再試
  checkUploadRate(cid, ip, size) {
    const t = now();
    if (this.upRate.size > 5000) for (const [k, r] of this.upRate) if (t - r.ts > UPLOAD_WINDOW) this.upRate.delete(k);
    const get = (key) => { let r = this.upRate.get(key); if (!r || t - r.ts > UPLOAD_WINDOW) { r = { ts: t, n: 0, b: 0 }; this.upRate.set(key, r); } return r; };
    const a = get('c:' + cid), b = get('i:' + ip);
    if (a.n + 1 > UPLOAD_PER_PERSON.n || a.b + size > UPLOAD_PER_PERSON.bytes) return 'upload_rate';
    if (b.n + 1 > UPLOAD_PER_IP.n || b.b + size > UPLOAD_PER_IP.bytes) return 'upload_rate';
    a.n++; a.b += size; b.n++; b.b += size;
    return null;
  }

  // 發文、留言頻率（老師不受限）
  allowAction(a, kind, perMin) {
    if (a.role === 'admin') return true;
    const key = kind + ':' + a.cid, t = now();
    let r = this.actRate.get(key);
    if (!r || t - r.ts > 60000) { r = { ts: t, n: 0 }; this.actRate.set(key, r); }
    if (this.actRate.size > 5000) for (const [k, v] of this.actRate) if (t - v.ts > 60000) this.actRate.delete(k);
    return ++r.n <= perMin;
  }

  // 清掉「上傳後 24 小時都沒被任何貼文用過」的檔案（防止有人只上傳不發文灌爆空間）。
  // 曾經用過的檔案不清：複製看板時，新看板會沿用原看板的檔案網址。
  async gcFiles(force = false) {
    const t = now();
    if (!force && t - this._gcAt < 60 * 60 * 1000) return 0;
    this._gcAt = t;
    const refs = new Set();
    const scan = (v) => { if (!v) return; for (const m of String(typeof v === 'string' ? v : JSON.stringify(v)).matchAll(/\/files\/([a-z0-9]{8,32})/g)) refs.add(m[1]); };
    for (const p of this.posts.values()) { scan(p.att); scan(p.body); scan(p.title); }
    for (const c of this.comments.values()) scan(c.body);
    scan(this.board.cover); scan(this.board.wallpaper); scan(this.board.description);
    for (const f of [...this.sql.exec('SELECT id FROM files WHERE used = 0')]) if (refs.has(f.id)) this.sql.exec('UPDATE files SET used = 1 WHERE id = ?', f.id);
    const orphans = [...this.sql.exec('SELECT id, size, drive_id FROM files WHERE used = 0 AND created_at < ?', t - ORPHAN_GRACE)].filter((f) => !refs.has(f.id));
    if (!orphans.length) return 0;
    let drive = null, dn = 0, db = 0;
    for (const f of orphans) {
      if (f.drive_id) {
        drive = drive || (await this.driveCall('/drive/token'));
        if (drive && drive.accessToken) await trashOnDrive(drive.accessToken, f.drive_id).catch(() => {});
        dn++; db += f.size || 0;
      }
      this.sql.exec('DELETE FROM file_chunks WHERE file_id = ?', f.id);
      this.sql.exec('DELETE FROM files WHERE id = ?', f.id);
    }
    if (dn) this.driveCall('/drive/usage', { count: -dn, bytes: -db });
    this.reportUsage();
    return orphans.length;
  }

  // ---------- 永久清除 ----------
  // 這個看板引用到「其他看板」的檔案（複製看板、匯入備份時會沿用原看板的檔案網址）
  foreignRefs() {
    const out = new Set();
    const scan = (v) => { if (!v) return; for (const m of String(typeof v === 'string' ? v : JSON.stringify(v)).matchAll(FILE_REF_RE)) if (m[1] !== this.board.id) out.add(m[1] + '/' + m[2]); };
    for (const p of this.posts.values()) { scan(p.att); scan(p.body); scan(p.title); }
    for (const c of this.comments.values()) scan(c.body);
    scan(this.board.cover); scan(this.board.wallpaper); scan(this.board.description);
    return [...out];
  }
  // 刪掉看板的全部內容與檔案。keep＝其他看板還在用的檔案，先留著（之後每天的清理會再檢查一次）。
  async purge(keep) {
    const keepSet = new Set(keep);
    const removed = [];
    this.kickAll('deleted');
    const id = this.board.id;
    this.ctx.storage.transactionSync(() => {
      for (const t of ['sections', 'posts', 'comments', 'reactions', 'connectors', 'reviews']) this.sql.exec(`DELETE FROM ${t}`);
      for (const f of [...this.sql.exec('SELECT id, drive_id FROM files')]) {
        if (keepSet.has(f.id)) continue;
        removed.push(f.id);
        if (f.drive_id) this.sql.exec('UPDATE files SET used = -1 WHERE id = ?', f.id); // 等著移到雲端硬碟垃圾桶
        else { this.sql.exec('DELETE FROM file_chunks WHERE file_id = ?', f.id); this.sql.exec('DELETE FROM files WHERE id = ?', f.id); }
      }
      for (const k of Object.keys(this.meta)) if (!['salt', 'keyHash', 'ownerEmail', 'driveFolder'].includes(k)) this.setMeta(k, null);
      this.setMeta('board', { id, title: '', createdAt: now() });
      this.setMeta('deleted', now());
      this.setMeta('purged', now());
    });
    this.load();
    return { ok: true, removed, ...(await this.trashPending()) };
  }
  async trashPending() {
    const batch = [...this.sql.exec('SELECT id, size, drive_id FROM files WHERE used = -1 LIMIT ?', TRASH_BATCH)];
    if (batch.length) {
      const t = await this.driveCall('/drive/token-any');
      let n = 0, bytes = 0;
      for (const f of batch) {
        if (t && t.accessToken) await trashOnDrive(t.accessToken, f.drive_id).catch(() => {});
        this.sql.exec('DELETE FROM files WHERE id = ?', f.id);
        n++; bytes += f.size || 0;
      }
      this.driveCall('/drive/usage', { count: -n, bytes: -bytes });
    }
    const pending = [...this.sql.exec('SELECT COUNT(*) AS n FROM files WHERE used = -1')][0].n;
    const left = [...this.sql.exec('SELECT COUNT(*) AS n FROM files')][0].n;
    if (pending) { await this.ctx.storage.setAlarm(now() + 3000); return { left, pending }; }
    if (this.meta.purged && !left) {
      // 全部清完：連雲端硬碟上的看板資料夾一起移到垃圾桶，再把這個看板的儲存空間整個清空
      const folder = this.meta.driveFolder;
      if (folder && folder.id) {
        const t = await this.driveCall('/drive/token-any');
        if (t && t.accessToken) await trashOnDrive(t.accessToken, folder.id).catch(() => {});
      }
      await this.ctx.storage.deleteAlarm();
      await this.ctx.storage.deleteAll();
      this.board = null; this.meta = {};
      this.posts = new Map(); this.comments = new Map(); this.sections = new Map(); this.connectors = new Map(); this.reactions = []; this.reviews = [];
    }
    return { left, pending: 0 };
  }
  async alarm() { if (this.meta && this.meta.purged) await this.trashPending(); }

  driveFolderName() {
    const title = String(this.board.title || '未命名看板').replace(/[\\/:*?"<>|]/g, '').trim().slice(0, 60) || '未命名看板';
    return `${title}（${this.board.id}）`;
  }
  // 這個看板在雲端硬碟的子資料夾（第一次上傳時建立；主資料夾換了或子資料夾被刪就重建）
  boardFolder(drive) {
    if (!this._folderP) this._folderP = this._boardFolder(drive).finally(() => { this._folderP = null; });
    return this._folderP;
  }
  async _boardFolder(drive) {
    const f = this.meta.driveFolder;
    if (f && f.parent === drive.folderId && (f.checkedAt > Date.now() - 3600000 || await folderAlive(drive.accessToken, f.id))) {
      if (!(f.checkedAt > Date.now() - 3600000)) this.setMeta('driveFolder', { ...f, checkedAt: Date.now() });
      return f.id;
    }
    const id = await createSubfolder(drive.accessToken, drive.folderId, this.driveFolderName(), { dotboardBoard: this.board.id });
    this.setMeta('driveFolder', { id, parent: drive.folderId, name: this.driveFolderName(), checkedAt: Date.now() });
    return id;
  }
  async renameBoardFolder() {
    const f = this.meta.driveFolder;
    if (!f || f.name === this.driveFolderName()) return;
    const t = await this.driveCall('/drive/token-any');
    if (!t || !t.accessToken) return;
    await renameOnDrive(t.accessToken, f.id, this.driveFolderName());
    this.setMeta('driveFolder', { ...f, name: this.driveFolderName() });
  }

  async driveCall(path, body) {
    if (!this.env.DIRECTORY) return null;
    try {
      const stub = this.env.DIRECTORY.get(this.env.DIRECTORY.idFromName('main'));
      const r = await stub.fetch('https://dir' + path, { method: 'POST', body: JSON.stringify(body || {}) });
      return await r.json();
    } catch { return null; }
  }

  async serveFile(id, request) {
    const f = [...this.sql.exec('SELECT * FROM files WHERE id = ?', id)][0];
    if (!f) return json({ error: 'not_found' }, 404);
    if (f.drive_id) return this.serveDriveFile(f, request);
    const out = new Uint8Array(f.size);
    let off = 0;
    for (const r of this.sql.exec('SELECT data FROM file_chunks WHERE file_id = ? ORDER BY idx', id)) {
      const part = new Uint8Array(r.data);
      out.set(part, off);
      off += part.length;
    }
    const headers = this.fileHeaders(f);
    // 支援分段讀取（iPhone／iPad 播放影片、音檔需要）
    const m = /^bytes=(\d*)-(\d*)$/.exec((request && request.headers.get('range')) || '');
    if (m && (m[1] || m[2])) {
      let start = m[1] ? Number(m[1]) : Math.max(0, f.size - Number(m[2]));
      let end = m[1] && m[2] ? Math.min(Number(m[2]), f.size - 1) : f.size - 1;
      if (start >= f.size || start > end) return new Response(null, { status: 416, headers: { 'content-range': `bytes */${f.size}` } });
      return new Response(out.slice(start, end + 1), { status: 206, headers: { ...headers, 'content-range': `bytes ${start}-${end}/${f.size}`, 'cache-control': 'private, max-age=0' } });
    }
    return new Response(out, { headers });
  }

  fileHeaders(f) {
    const safeType = /^(image|audio|video)\//.test(f.type) || f.type === 'application/pdf' ? f.type : 'application/octet-stream';
    const inline = safeType !== 'application/octet-stream' && !f.type.includes('svg');
    return {
      'content-type': inline ? safeType : 'application/octet-stream',
      'content-disposition': `${inline ? 'inline' : 'attachment'}; filename*=UTF-8''${encodeURIComponent(f.name)}`,
      // 快取 1 天：看板永久清除後，各地的快取最晚隔天也會消失
      'cache-control': 'public, max-age=86400',
      'x-content-type-options': 'nosniff',
      'accept-ranges': 'bytes',
    };
  }
  async serveDriveFile(f, request) {
    const t = await this.driveCall('/drive/token-any');
    if (!t || !t.accessToken) return json({ error: 'drive_unavailable' }, 503);
    const range = request && request.headers.get('range');
    const res = await fetchFromDrive(t.accessToken, f.drive_id, range);
    if (!res.ok && res.status !== 206) return json({ error: res.status === 404 ? 'not_found' : 'drive_unavailable' }, res.status === 404 ? 404 : 503);
    const headers = this.fileHeaders(f);
    for (const k of ['content-length', 'content-range']) { const v = res.headers.get(k); if (v) headers[k] = v; }
    if (res.status === 206) headers['cache-control'] = 'private, max-age=0';
    return new Response(res.body, { status: res.status, headers });
  }

  // ---------- 可見性與序列化 ----------
  canSee(post, a) {
    if (a.role === 'admin') return true;
    if (post.deletedAt) return false;
    const mine = post.authorId === a.cid;
    if (post.status === 'pending' && !mine) return false;
    if (this.board.hiddenUntilReveal && !mine) return false;
    return true;
  }
  serializePost(post, a) {
    if (a.role !== 'admin' && !this.board.showAuthor && post.authorId !== a.cid) {
      return { ...post, authorName: '', authorId: post.authorId === a.cid ? post.authorId : 'hidden' };
    }
    return post;
  }
  publicUser(a) { return { sid: a.sid, cid: a.cid, name: a.name, role: a.role, color: a.color, picture: a.picture || '', manager: !!a.manager }; }
  presenceList() {
    return this.ctx.getWebSockets().map((ws) => ws.deserializeAttachment()).filter(Boolean).map((a) => this.publicUser(a));
  }
  snapshot(a) {
    const posts = [...this.posts.values()].filter((p) => this.canSee(p, a));
    const ids = new Set(posts.map((p) => p.id));
    return {
      t: 'hello',
      you: this.publicUser(a),
      board: { ...this.board, hasPassword: !!this.meta.pwHash },
      sections: [...this.sections.values()],
      posts: posts.map((p) => this.serializePost(p, a)),
      comments: [...this.comments.values()].filter((c) => ids.has(c.postId)).map((c) => this.serializeComment(c, a)),
      reactions: this.reactions.filter((r) => ids.has(r.p)),
      connectors: [...this.connectors.values()].filter((c) => ids.has(c.from) && ids.has(c.to)),
      presence: this.presenceList(),
      timer: this.meta.timer || null,
      spotlight: this.meta.spotlight || null,
      hands: this.meta.hands || [],
      quiz: this.serializeQuiz(a),
      attention: this.meta.attention || null,
      scoreboard: this.meta.scoreboard || null,
      review: this.serializeReview(a),
      owner: { claimed: !!this.meta.ownerEmail, email: a.role === 'admin' ? this.meta.ownerEmail || '' : '', coAdmins: a.role === 'admin' ? this.meta.coAdmins || [] : [], isOwner: !!a.email && a.email === this.meta.ownerEmail, siteAdmin: !!a.siteAdmin },
    };
  }
  serializeQuiz(a) {
    const q = this.meta.quiz;
    if (!q) return null;
    const answers = Object.entries(q.answers || {});
    const out = { id: q.id, question: q.question, type: q.type, options: q.options, startedAt: q.startedAt, revealed: q.revealed, closed: !!q.closed, total: answers.length, mine: q.answers?.[a.cid]?.value ?? null };
    if (a.role === 'admin' || q.revealed) {
      if (q.type === 'text') {
        out.texts = answers.map(([cid, v]) => ({ value: v.value, name: a.role === 'admin' ? v.name : '' }));
      } else {
        const n = q.type === 'scale' ? 5 : q.options.length;
        const counts = new Array(n).fill(0);
        for (const [, v] of answers) if (counts[v.value] !== undefined) counts[v.value]++;
        out.counts = counts;
        if (q.correct !== undefined && q.correct !== null && (q.revealed || a.role === 'admin')) out.correct = q.correct;
      }
      if (a.role === 'admin') out.answered = answers.map(([cid, v]) => ({ cid, name: v.name, value: v.value }));
    }
    return out;
  }
  // ---------- 觀摩互評 ----------
  reviewTasks(a) {
    const r = this.meta.review;
    if (!r || a.role === 'admin') return [];
    const assign = this.meta.reviewAssign || {};
    if (assign[a.cid]) return assign[a.cid];
    if (!r.open) return [];
    // 平均分配：優先指派被分配次數最少的貼文，同分時用雜湊打散
    const counts = {};
    for (const list of Object.values(assign)) for (const id of list) counts[id] = (counts[id] || 0) + 1;
    const hash = (str) => { let x = 2166136261; for (let i = 0; i < str.length; i++) { x ^= str.charCodeAt(i); x = Math.imul(x, 16777619); } return x >>> 0; };
    const candidates = [...this.posts.values()]
      .filter((p) => !p.deletedAt && p.status !== 'pending' && p.authorId !== a.cid && p.authorId !== 'system' && (!r.sectionId || p.sectionId === r.sectionId))
      .sort((x, y) => (counts[x.id] || 0) - (counts[y.id] || 0) || hash(r.id + a.cid + x.id) - hash(r.id + a.cid + y.id));
    const tasks = candidates.slice(0, r.perStudent).map((p) => p.id);
    if (tasks.length) { assign[a.cid] = tasks; this.setMeta('reviewAssign', assign); }
    return tasks;
  }
  reviewSummary(postId, a) {
    const r = this.meta.review;
    const list = this.reviews.filter((x) => x.round === r.id && x.postId === postId);
    if (!list.length) return null;
    const post = this.posts.get(postId);
    const isAuthor = post && post.authorId === a.cid;
    const avg = r.criteria.map((_, i) => {
      const vals = list.map((x) => x.scores[i]).filter((v) => typeof v === 'number');
      return vals.length ? Math.round((vals.reduce((s, v) => s + v, 0) / vals.length) * 10) / 10 : null;
    });
    const out = { count: list.length, avg };
    if (a.role === 'admin' || isAuthor) {
      out.comments = list.filter((x) => x.comment).map((x) => ({ text: x.comment, name: a.role === 'admin' || !r.anonymous ? x.name : '', scores: x.scores }));
    }
    return out;
  }
  serializeReview(a) {
    const r = this.meta.review;
    if (!r) return null;
    const mineDone = this.reviews.filter((x) => x.round === r.id && x.reviewer === a.cid);
    const out = {
      id: r.id, criteria: r.criteria, perStudent: r.perStudent, anonymous: r.anonymous, open: r.open, revealed: r.revealed,
      instructions: r.instructions || '', sectionId: r.sectionId || null,
      tasks: this.reviewTasks(a),
      done: Object.fromEntries(mineDone.map((x) => [x.postId, { scores: x.scores, comment: x.comment }])),
      summaries: {},
    };
    for (const p of this.posts.values()) {
      if (p.deletedAt) continue;
      const own = p.authorId === a.cid;
      if (a.role === 'admin' || r.revealed || (own && r.revealed)) {
        const sum = this.reviewSummary(p.id, a);
        if (sum) out.summaries[p.id] = sum;
      }
    }
    if (a.role === 'admin') {
      const assign = this.meta.reviewAssign || {};
      const people = this.meta.people || {};
      out.progress = Object.entries(assign).map(([cid, tasks]) => ({
        cid, name: (people[cid] && people[cid].name) || '?', assigned: tasks.length,
        done: this.reviews.filter((x) => x.round === r.id && x.reviewer === cid).length,
      }));
      out.total = this.reviews.filter((x) => x.round === r.id).length;
    }
    return out;
  }
  broadcastReview() {
    for (const ws of this.ctx.getWebSockets()) {
      const a = ws.deserializeAttachment();
      if (a) this.sendTo(ws, { t: 'review', review: this.serializeReview(a) });
    }
  }
  archiveQuiz() {
    const q = this.meta.quiz;
    if (!q || !Object.keys(q.answers || {}).length) return;
    const hist = (this.meta.quizHistory || []).concat([{ ...q, endedAt: now() }]).slice(-100);
    this.setMeta('quizHistory', hist);
  }

  broadcastQuiz() {
    for (const ws of this.ctx.getWebSockets()) {
      const a = ws.deserializeAttachment();
      if (a) this.sendTo(ws, { t: 'quiz', quiz: this.serializeQuiz(a) });
    }
  }
  serializeComment(c, a) {
    if (a.role !== 'admin' && !this.board.showAuthor && c.authorId !== a.cid) return { ...c, authorName: '', authorId: 'hidden' };
    return c;
  }

  sendTo(ws, msg) {
    try { ws.send(typeof msg === 'string' ? msg : JSON.stringify(msg)); } catch { /* 連線已斷 */ }
  }
  broadcast(msg, filter) {
    const s = JSON.stringify(msg);
    for (const ws of this.ctx.getWebSockets()) {
      const a = ws.deserializeAttachment();
      if (!a || (filter && !filter(a))) continue;
      this.sendTo(ws, s);
    }
  }
  broadcastPost(post, by) {
    for (const ws of this.ctx.getWebSockets()) {
      const a = ws.deserializeAttachment();
      if (!a) continue;
      if (this.canSee(post, a)) this.sendTo(ws, { t: 'post', post: this.serializePost(post, a), by });
      else this.sendTo(ws, { t: 'post-del', id: post.id, by });
    }
  }
  resnapshotAll() {
    for (const ws of this.ctx.getWebSockets()) {
      const a = ws.deserializeAttachment();
      if (a) this.sendTo(ws, this.snapshot(a));
    }
  }

  // ---------- WebSocket ----------
  async webSocketMessage(ws, message) {
    const a = ws.deserializeAttachment();
    if (!a || typeof message !== 'string' || message.length > 400000) return;
    let msg;
    try { msg = JSON.parse(message); } catch { return; }

    if (msg.t === 'ping') return this.sendTo(ws, { t: 'pong' });
    if (msg.t === 'presence') {
      const out = { t: 'presence', sid: a.sid };
      if (msg.cursor && typeof msg.cursor.x === 'number') out.cursor = { x: msg.cursor.x, y: msg.cursor.y };
      if ('typing' in msg) out.typing = !!msg.typing;
      if (typeof msg.name === 'string' && msg.name.trim() && !a.email) {
        a.name = msg.name.trim().slice(0, 30);
        ws.serializeAttachment(a);
        out.name = a.name;
      }
      return this.broadcast(out, (o) => o.sid !== a.sid);
    }
    if (msg.t !== 'op') return;

    // 速率限制：每秒 25 個操作
    const r = this.rate.get(a.sid) || { ts: now(), n: 0 };
    if (now() - r.ts > 1000) { r.ts = now(); r.n = 0; }
    r.n++;
    this.rate.set(a.sid, r);
    if (r.n > 25) return this.sendTo(ws, { t: 'ack', rid: msg.rid, ok: false, error: 'rate_limited' });

    try {
      const result = await this.applyOp(a, msg.op, msg.data || {});
      this.sendTo(ws, { t: 'ack', rid: msg.rid, ok: true, result });
    } catch (err) {
      this.sendTo(ws, { t: 'ack', rid: msg.rid, ok: false, error: String(err.message || err) });
    }
  }
  async webSocketClose(ws) {
    const a = ws.deserializeAttachment();
    if (a) {
      this.rate.delete(a.sid);
      this.broadcast({ t: 'leave', sid: a.sid }, (o) => o.sid !== a.sid);
    }
    try { ws.close(); } catch { /* ignore */ }
  }
  async webSocketError(ws) { return this.webSocketClose(ws); }

  // ---------- 操作 ----------
  need(a, role) { if (ROLE_RANK[a.role] < ROLE_RANK[role]) throw new Error('forbidden'); }
  notFrozen(a) { if (this.board.frozen && a.role !== 'admin') throw new Error('frozen'); }
  getPost(id) { const p = this.posts.get(id); if (!p) throw new Error('post_not_found'); return p; }
  ownsOrAdmin(a, authorId) { if (a.role !== 'admin' && authorId !== a.cid) throw new Error('forbidden'); }
  clean(s) { return this.board.profanityFilter ? cleanText(s) : s; }

  newPost(a, data, i = 0) {
    const t = now();
    const post = {
      id: rid(12),
      sectionId: null,
      authorId: a.cid,
      authorName: a.name,
      title: '',
      body: '',
      color: '',
      att: null,
      x: 80 + (i % 6) * 260,
      y: 80 + Math.floor(i / 6) * 240,
      w: 240,
      lat: null,
      lng: null,
      place: '',
      date: null,
      sort: t,
      pinned: false,
      status: 'published',
      createdAt: t,
      updatedAt: t,
      deletedAt: null,
    };
    for (const [k, check] of Object.entries(POST_FIELDS)) if (k in data && check(data[k])) post[k] = data[k];
    return post;
  }

  async applyOp(a, op, d) {
    const b = this.board;
    switch (op) {
      case 'board.update': {
        this.need(a, 'admin');
        let vis = false;
        for (const [k, v] of Object.entries(d)) {
          if (k === 'password') continue;
          if (!BOARD_FIELDS[k] || !BOARD_FIELDS[k](v)) throw new Error('bad_field:' + k);
          if (k === 'cover' && v && !v.startsWith(`/api/boards/${b.id}/files/`)) throw new Error('bad_field:cover');
          if (VISIBILITY_FIELDS.includes(k) && b[k] !== v) vis = true;
          b[k] = v;
        }
        if ('password' in d) {
          if (d.password) this.setMeta('pwHash', await sha256(this.meta.salt + ':pw:' + String(d.password).slice(0, 100)));
          else this.setMeta('pwHash', null);
        }
        this.saveBoard();
        const dirPatch = {};
        for (const k of ['title', 'icon', 'wallpaper', 'format', 'cover', 'expiresAt']) if (k in d) dirPatch[k] = b[k];
        if (Object.keys(dirPatch).length) this.notifyDir(dirPatch);
        if ('title' in d && this.meta.driveFolder) this.ctx.waitUntil(this.renameBoardFolder().catch(() => {}));
        if ('loginRequired' in d || 'allowedDomain' in d) {
          for (const ws of this.ctx.getWebSockets()) {
            const att = ws.deserializeAttachment();
            if (!att || att.role === 'admin') continue;
            if ((b.loginRequired && !att.email) || ((b.loginRequired || b.allowedDomain) && !this.domainOk(att.email))) {
              this.sendTo(ws, { t: 'kicked', reason: att.email ? 'domain' : 'login_required' });
              try { ws.close(4001, 'auth'); } catch { /* ignore */ }
            }
          }
        }
        if (vis) {
          // 權限變動：更新每條連線的角色
          for (const ws of this.ctx.getWebSockets()) {
            const att = ws.deserializeAttachment();
            if (att && att.role !== 'admin') { att.role = b.permission; ws.serializeAttachment(att); }
          }
          this.resnapshotAll();
        } else {
          this.broadcast({ t: 'board', board: { ...b, hasPassword: !!this.meta.pwHash } });
        }
        return {};
      }

      case 'section.create': {
        this.need(a, 'admin');
        const sorts = [...this.sections.values()].map((s) => s.sort);
        const s = { id: rid(8), title: String(d.title || '新分區').slice(0, 120), sort: typeof d.sort === 'number' ? d.sort : (sorts.length ? Math.max(...sorts) + 1 : 0), color: '' };
        this.saveSection(s);
        this.broadcast({ t: 'section', section: s, by: a.sid });
        return { id: s.id };
      }
      case 'section.update': {
        this.need(a, 'admin');
        const s = this.sections.get(d.id);
        if (!s) throw new Error('not_found');
        if (typeof d.title === 'string') s.title = d.title.slice(0, 120);
        if (typeof d.sort === 'number' && isFinite(d.sort)) s.sort = d.sort;
        if (typeof d.color === 'string' && COLORS.includes(d.color)) s.color = d.color;
        this.saveSection(s);
        this.broadcast({ t: 'section', section: s, by: a.sid });
        return {};
      }
      case 'section.delete': {
        this.need(a, 'admin');
        if (!this.sections.has(d.id)) throw new Error('not_found');
        if (this.sections.size <= 1) throw new Error('last_section');
        this.sections.delete(d.id);
        this.sql.exec('DELETE FROM sections WHERE id = ?', d.id);
        const t = now();
        for (const p of this.posts.values()) {
          if (p.sectionId === d.id && !p.deletedAt) { p.deletedAt = t; p.updatedAt = t; this.savePost(p); this.broadcastPost(p, a.sid); }
        }
        this.notifyCount();
        this.broadcast({ t: 'section-del', id: d.id, by: a.sid });
        return {};
      }

      case 'post.create': {
        this.need(a, 'write');
        this.notFrozen(a);
        if (a.role !== 'admin' && this.posts.size >= MAX_POSTS) throw new Error('board_full_posts');
        if (!this.allowAction(a, 'post', POSTS_PER_MIN)) throw new Error('slow_down');
        const post = this.newPost(a, d);
        if (typeof d.id === 'string' && /^[a-z0-9]{8,16}$/.test(d.id) && !this.posts.has(d.id)) post.id = d.id;
        if (d.anon && b.allowAnon) post.authorName = '';
        if (!post.sectionId || !this.sections.has(post.sectionId)) {
          post.sectionId = [...this.sections.values()].sort((x, y) => x.sort - y.sort)[0]?.id || null;
        }
        if (!('sort' in d)) {
          const sorts = [...this.posts.values()].filter((p) => p.sectionId === post.sectionId).map((p) => p.sort);
          post.sort = b.newPostPosition === 'start' ? (sorts.length ? Math.min(...sorts) - 1 : 0) : (sorts.length ? Math.max(...sorts) + 1 : 0);
        }
        post.title = this.clean(post.title);
        post.body = this.clean(post.body);
        if (b.moderation && a.role !== 'admin') post.status = 'pending';
        if (a.role !== 'admin') post.pinned = false;
        this.savePost(post);
        this.broadcastPost(post, a.sid);
        this.notifyCount();
        return { id: post.id, status: post.status };
      }
      case 'post.update': {
        const p = this.getPost(d.id);
        this.need(a, 'write');
        this.notFrozen(a);
        this.ownsOrAdmin(a, p.authorId);
        for (const [k, v] of Object.entries(d)) {
          if (k === 'id') continue;
          if (k === 'pinned' && a.role !== 'admin') continue;
          if (!POST_FIELDS[k] || !POST_FIELDS[k](v)) throw new Error('bad_field:' + k);
          p[k] = (k === 'title' || k === 'body') ? this.clean(v) : v;
        }
        if (p.sectionId && !this.sections.has(p.sectionId)) p.sectionId = [...this.sections.keys()][0];
        p.updatedAt = now();
        this.savePost(p);
        this.broadcastPost(p, a.sid);
        return {};
      }
      case 'post.delete': {
        const p = this.getPost(d.id);
        this.notFrozen(a);
        this.ownsOrAdmin(a, p.authorId);
        p.deletedAt = now();
        p.updatedAt = p.deletedAt;
        this.savePost(p);
        this.broadcastPost(p, a.sid);
        this.notifyCount();
        if (this.meta.spotlight && this.meta.spotlight.postId === p.id) { this.setMeta('spotlight', null); this.broadcast({ t: 'spotlight', spotlight: null }); }
        return {};
      }
      case 'post.restore': {
        const p = this.getPost(d.id);
        this.ownsOrAdmin(a, p.authorId);
        p.deletedAt = null;
        p.updatedAt = now();
        this.savePost(p);
        this.broadcastPost(p, a.sid);
        this.notifyCount();
        return {};
      }
      case 'post.purge': {
        this.need(a, 'admin');
        const p = this.getPost(d.id);
        if (!p.deletedAt) throw new Error('not_in_trash');
        this.posts.delete(p.id);
        this.sql.exec('DELETE FROM posts WHERE id = ?', p.id);
        this.sql.exec('DELETE FROM comments WHERE post_id = ?', p.id);
        this.sql.exec('DELETE FROM reactions WHERE post_id = ?', p.id);
        for (const [cid, c] of this.comments) if (c.postId === p.id) this.comments.delete(cid);
        this.reactions = this.reactions.filter((r) => r.p !== p.id);
        for (const [id, c] of this.connectors) {
          if (c.from === p.id || c.to === p.id) { this.connectors.delete(id); this.sql.exec('DELETE FROM connectors WHERE id = ?', id); }
        }
        this.broadcast({ t: 'post-del', id: p.id, purge: true, by: a.sid });
        this.notifyCount();
        return {};
      }
      case 'post.approve': {
        this.need(a, 'admin');
        const p = this.getPost(d.id);
        p.status = 'published';
        p.updatedAt = now();
        this.savePost(p);
        this.broadcastPost(p, a.sid);
        return {};
      }

      case 'comment.create': {
        this.need(a, 'comment');
        this.notFrozen(a);
        if (!b.comments) throw new Error('comments_off');
        if (!this.allowAction(a, 'comment', COMMENTS_PER_MIN)) throw new Error('slow_down');
        const p = this.getPost(d.postId);
        if (!this.canSee(p, a)) throw new Error('forbidden');
        const body = this.clean(String(d.body || '').trim().slice(0, 2000));
        if (!body) throw new Error('empty');
        const c = { id: rid(10), postId: p.id, authorId: a.cid, authorName: d.anon && b.allowAnon ? '' : a.name, body, createdAt: now() };
        this.saveComment(c);
        for (const ws of this.ctx.getWebSockets()) {
          const o = ws.deserializeAttachment();
          if (o && this.canSee(p, o)) this.sendTo(ws, { t: 'comment', comment: this.serializeComment(c, o) });
        }
        return { id: c.id };
      }
      case 'comment.delete': {
        const c = this.comments.get(d.id);
        if (!c) throw new Error('not_found');
        this.ownsOrAdmin(a, c.authorId);
        this.comments.delete(c.id);
        this.sql.exec('DELETE FROM comments WHERE id = ?', c.id);
        this.broadcast({ t: 'comment-del', id: c.id, postId: c.postId });
        return {};
      }

      case 'react': {
        this.need(a, 'comment');
        this.notFrozen(a);
        const p = this.getPost(d.postId);
        if (!this.canSee(p, a)) throw new Error('forbidden');
        const kind = d.kind;
        let v = Number(d.value) || 0;
        if (kind === 'like') v = v ? 1 : 0;
        else if (kind === 'vote') v = Math.max(-1, Math.min(1, Math.round(v)));
        else if (kind === 'star') v = Math.max(0, Math.min(5, Math.round(v)));
        else if (kind === 'grade') { this.need(a, 'admin'); v = Math.max(0, Math.min(1000, v)); }
        else if (kind === 'poll') {
          const opts = p.att && p.att.type === 'poll' ? p.att.options || [] : [];
          v = Math.round(v);
          if (v !== -1 && (v < 0 || v >= opts.length)) throw new Error('bad_option');
          v = v + 1; // 儲存時 0 代表取消
        } else throw new Error('bad_kind');

        const idx = this.reactions.findIndex((r) => r.p === p.id && r.c === a.cid && r.k === kind);
        const prev = idx >= 0 ? this.reactions[idx].v : 0;
        // 投票預算：只計算正向的讚與贊成票
        if (b.voteBudget > 0 && (kind === 'like' || kind === 'vote') && v > 0 && prev <= 0) {
          const used = this.reactions.filter((r) => r.c === a.cid && (r.k === 'like' || r.k === 'vote') && r.v > 0).length;
          if (used >= b.voteBudget) throw new Error('budget_exceeded');
        }
        if (v === 0) {
          if (idx >= 0) this.reactions.splice(idx, 1);
          this.sql.exec('DELETE FROM reactions WHERE post_id = ? AND client_id = ? AND kind = ?', p.id, a.cid, kind);
        } else {
          if (idx >= 0) this.reactions[idx].v = v;
          else this.reactions.push({ p: p.id, c: a.cid, k: kind, v });
          this.sql.exec('INSERT OR REPLACE INTO reactions (post_id, client_id, kind, value) VALUES (?, ?, ?, ?)', p.id, a.cid, kind, v);
        }
        const r = { p: p.id, c: a.cid, k: kind, v };
        for (const ws of this.ctx.getWebSockets()) {
          const o = ws.deserializeAttachment();
          if (o && this.canSee(p, o)) this.sendTo(ws, { t: 'react', r });
        }
        return {};
      }

      case 'check.toggle': {
        this.need(a, 'comment');
        this.notFrozen(a);
        const p = this.getPost(d.postId);
        if (!p.att || p.att.type !== 'checklist') throw new Error('not_checklist');
        const item = p.att.items && p.att.items[d.index];
        if (!item) throw new Error('bad_index');
        item.done = !item.done;
        item.by = item.done ? a.name : '';
        p.updatedAt = now();
        this.savePost(p);
        this.broadcastPost(p, a.sid);
        return {};
      }

      case 'connector.create': {
        this.need(a, 'write');
        this.notFrozen(a);
        if (!this.posts.has(d.from) || !this.posts.has(d.to) || d.from === d.to) throw new Error('bad_connector');
        for (const c of this.connectors.values()) if ((c.from === d.from && c.to === d.to)) throw new Error('exists');
        const c = { id: rid(10), from: d.from, to: d.to, label: String(d.label || '').slice(0, 60), authorId: a.cid };
        this.saveConnector(c);
        this.broadcast({ t: 'connector', connector: c, by: a.sid });
        return { id: c.id };
      }
      case 'connector.update': {
        const c = this.connectors.get(d.id);
        if (!c) throw new Error('not_found');
        this.ownsOrAdmin(a, c.authorId);
        c.label = String(d.label || '').slice(0, 60);
        this.saveConnector(c);
        this.broadcast({ t: 'connector', connector: c, by: a.sid });
        return {};
      }
      case 'connector.delete': {
        const c = this.connectors.get(d.id);
        if (!c) throw new Error('not_found');
        this.ownsOrAdmin(a, c.authorId);
        this.connectors.delete(c.id);
        this.sql.exec('DELETE FROM connectors WHERE id = ?', c.id);
        this.broadcast({ t: 'connector-del', id: c.id, by: a.sid });
        return {};
      }

      case 'timer.set': {
        this.need(a, 'admin');
        const timer = d && d.duration ? {
          duration: Math.max(1, Math.min(7200, Math.round(d.duration))),
          endsAt: d.paused ? null : now() + Math.round((d.remaining ?? d.duration) * 1000),
          remaining: d.paused ? Math.round(d.remaining ?? d.duration) : null,
          paused: !!d.paused,
          label: String(d.label || '').slice(0, 60),
        } : null;
        this.setMeta('timer', timer);
        this.broadcast({ t: 'timer', timer, serverNow: now() });
        return {};
      }
      case 'spotlight.set': {
        this.need(a, 'admin');
        const spotlight = d && d.postId && this.posts.has(d.postId) ? { postId: d.postId, at: now(), pick: !!d.pick } : null;
        this.setMeta('spotlight', spotlight);
        this.broadcast({ t: 'spotlight', spotlight });
        return {};
      }

      case 'board.coadmins': {
        // 只有擁有者或站務管理者可以設定共同管理者
        if (!(a.siteAdmin || (a.email && a.email === this.meta.ownerEmail))) throw new Error('forbidden');
        const emails = [...new Set((Array.isArray(d.emails) ? d.emails : []).map((e) => String(e).trim().toLowerCase()).filter((e) => /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(e)))].slice(0, 30);
        this.setMeta('coAdmins', emails);
        this.refreshRoles();
        for (const ws of this.ctx.getWebSockets()) {
          const o = ws.deserializeAttachment();
          if (o && o.role === 'admin') this.sendTo(ws, { t: 'owner', owner: { claimed: !!this.meta.ownerEmail, email: this.meta.ownerEmail || '', coAdmins: emails, isOwner: !!o.email && o.email === this.meta.ownerEmail, siteAdmin: !!o.siteAdmin } });
        }
        return { emails };
      }

      // ---------- 舉手 ----------
      case 'hand.raise': {
        if (!b.handsEnabled && a.role !== 'admin') throw new Error('hands_off');
        const hands = (this.meta.hands || []).filter((x) => x.cid !== a.cid);
        hands.push({ cid: a.cid, name: a.name, at: now(), note: String(d.note || '').slice(0, 60) });
        this.setMeta('hands', hands.slice(-200));
        this.broadcast({ t: 'hands', hands: this.meta.hands });
        return {};
      }
      case 'hand.lower': {
        const target = d.cid && a.role === 'admin' ? d.cid : a.cid;
        this.setMeta('hands', (this.meta.hands || []).filter((x) => x.cid !== target));
        this.broadcast({ t: 'hands', hands: this.meta.hands, lowered: target, by: a.role === 'admin' && target !== a.cid ? 'teacher' : 'self' });
        return {};
      }
      case 'hand.clear': {
        this.need(a, 'admin');
        this.setMeta('hands', []);
        this.broadcast({ t: 'hands', hands: [] });
        return {};
      }

      // ---------- 快問快答 ----------
      case 'quiz.start': {
        this.need(a, 'admin');
        const type = ['choice', 'yesno', 'scale', 'text'].includes(d.type) ? d.type : 'choice';
        let options = [];
        if (type === 'choice') options = (Array.isArray(d.options) ? d.options : []).map((o) => String(o).trim().slice(0, 100)).filter(Boolean).slice(0, 8);
        if (type === 'yesno') options = ['⭕ 是', '❌ 否'];
        if (type === 'scale') options = ['1', '2', '3', '4', '5'];
        if (type === 'choice' && options.length < 2) throw new Error('need_options');
        this.archiveQuiz();
        const correct = type === 'choice' && Number.isInteger(d.correct) && d.correct >= 0 && d.correct < options.length ? d.correct : null;
        this.setMeta('quiz', { id: rid(8), question: String(d.question || '').slice(0, 300), type, options, correct, startedAt: now(), revealed: false, closed: false, answers: {} });
        this.broadcastQuiz();
        return {};
      }
      case 'quiz.answer': {
        const q = this.meta.quiz;
        if (!q || q.closed) throw new Error('quiz_closed');
        let v = d.value;
        if (q.type === 'text') { v = this.clean(String(v || '').trim().slice(0, 200)); if (!v) throw new Error('empty'); }
        else {
          v = Math.round(Number(v));
          const n = q.type === 'scale' ? 5 : q.options.length;
          if (!(v >= 0 && v < n)) throw new Error('bad_option');
        }
        q.answers[a.cid] = { name: a.name, value: v, at: now() };
        this.setMeta('quiz', q);
        this.broadcastQuiz();
        return {};
      }
      case 'quiz.update': {
        this.need(a, 'admin');
        const q = this.meta.quiz;
        if (!q) throw new Error('no_quiz');
        if ('revealed' in d) q.revealed = !!d.revealed;
        if ('closed' in d) q.closed = !!d.closed;
        this.setMeta('quiz', q);
        this.broadcastQuiz();
        return {};
      }
      case 'quiz.end': {
        this.need(a, 'admin');
        this.archiveQuiz();
        this.setMeta('quiz', null);
        this.broadcast({ t: 'quiz', quiz: null });
        return {};
      }

      // ---------- 觀摩互評 ----------
      case 'review.start': {
        this.need(a, 'admin');
        const criteria = (Array.isArray(d.criteria) ? d.criteria : []).map((c) => String(c).trim().slice(0, 40)).filter(Boolean).slice(0, 5);
        if (!criteria.length) throw new Error('need_criteria');
        const perStudent = Math.max(1, Math.min(10, Math.round(Number(d.perStudent) || 2)));
        const sectionId = d.sectionId && this.sections.has(d.sectionId) ? d.sectionId : null;
        this.setMeta('review', { id: rid(8), criteria, perStudent, anonymous: d.anonymous !== false, open: true, revealed: false, instructions: String(d.instructions || '').slice(0, 300), sectionId, startedAt: now() });
        this.setMeta('reviewAssign', {});
        this.broadcastReview();
        return {};
      }
      case 'review.update': {
        this.need(a, 'admin');
        const r = this.meta.review;
        if (!r) throw new Error('no_review');
        if ('open' in d) r.open = !!d.open;
        if ('revealed' in d) r.revealed = !!d.revealed;
        this.setMeta('review', r);
        this.broadcastReview();
        return {};
      }
      case 'review.end': {
        this.need(a, 'admin');
        const r = this.meta.review;
        if (r) this.setMeta('reviewHistory', (this.meta.reviewHistory || []).concat([{ ...r, endedAt: now() }]).slice(-50));
        this.setMeta('review', null);
        this.setMeta('reviewAssign', {});
        this.broadcast({ t: 'review', review: null });
        return {};
      }
      case 'review.submit': {
        this.need(a, 'comment');
        const r = this.meta.review;
        if (!r || !r.open) throw new Error('review_closed');
        const tasks = this.reviewTasks(a);
        if (!tasks.includes(d.postId)) throw new Error('not_assigned');
        const scores = r.criteria.map((_, i) => {
          const v = Math.round(Number(d.scores && d.scores[i]));
          if (!(v >= 1 && v <= 5)) throw new Error('need_scores');
          return v;
        });
        const comment = this.clean(String(d.comment || '').trim().slice(0, 1000));
        const rec = { name: a.name, scores, comment, at: now() };
        this.sql.exec('INSERT OR REPLACE INTO reviews (round, post_id, reviewer, data) VALUES (?, ?, ?, ?)', r.id, d.postId, a.cid, JSON.stringify(rec));
        this.reviews = this.reviews.filter((x) => !(x.round === r.id && x.postId === d.postId && x.reviewer === a.cid));
        this.reviews.push({ round: r.id, postId: d.postId, reviewer: a.cid, ...rec });
        this.broadcastReview();
        return {};
      }

      // ---------- 請看前面（鎖定畫面） ----------
      case 'attention.set': {
        this.need(a, 'admin');
        const attention = d && d.on ? { on: true, message: String(d.message || '請看前面 👀').slice(0, 80), at: now() } : null;
        this.setMeta('attention', attention);
        this.broadcast({ t: 'attention', attention });
        return {};
      }

      // ---------- 團隊計分板 ----------
      case 'score.set': {
        this.need(a, 'admin');
        let sb = null;
        if (d && Array.isArray(d.teams)) {
          sb = {
            visible: !!d.visible,
            teams: d.teams.slice(0, 12).map((t, i) => ({
              id: String(t.id || rid(6)).slice(0, 12),
              name: String(t.name || `第 ${i + 1} 隊`).slice(0, 30),
              color: /^#[0-9a-f]{6}$/i.test(t.color) ? t.color : '#6366f1',
              score: Math.max(-9999, Math.min(99999, Math.round(Number(t.score) || 0))),
            })),
          };
        }
        this.setMeta('scoreboard', sb);
        this.broadcast({ t: 'scoreboard', scoreboard: sb });
        return {};
      }
      case 'score.add': {
        this.need(a, 'admin');
        const sb = this.meta.scoreboard;
        const team = sb && sb.teams.find((t) => t.id === d.id);
        if (!team) throw new Error('not_found');
        team.score = Math.max(-9999, Math.min(99999, team.score + Math.round(Number(d.delta) || 0)));
        this.setMeta('scoreboard', sb);
        this.broadcast({ t: 'scoreboard', scoreboard: sb, bump: { id: team.id, delta: Math.round(Number(d.delta) || 0) } });
        return {};
      }

      default:
        throw new Error('unknown_op');
    }
  }
}
