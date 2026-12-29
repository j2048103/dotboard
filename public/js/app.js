import { ico } from './icons.js';
// 點點板 DotBoard — 入口：路由、首頁、加入流程、PWA
import { $, h, store, clientId, modal, toast, confirmDialog, timeAgo, popMenu, friendlyError, backToTop, motionLogo, daysLeft, EXPIRE_WARN_DAYS, purgeIn, PURGE_DAYS, exportButton } from './util.js';
import { TEMPLATES, wallpaperCss, FORMATS } from './templates.js';
import { BoardSync } from './sync.js';
import { BoardView } from './board.js';
import { createBoardFrom } from './tools.js';
import { auth, loadAuth, onAuth, isTeacher, isSiteAdmin, loginButton, accountChip, ROLE_NAMES } from './auth.js';
import { adminPage } from './admin.js';
import { skinButton } from './skin.js';
import { SITE } from './site.js';

const app = $('#app');
// AI 插畫（Codex 產生），檔名帶版本號，換圖時要改版號
export const ART_V = 'v1';
export const art = (name) => `/img/${name}-${ART_V}.webp`;
let current = null;

// ---------- 本機紀錄 ----------
function recent() { return store.get('recent', []); }
function remember(info) {
  const list = recent().filter((x) => x.id !== info.id);
  list.unshift({ ...info, at: Date.now() });
  store.set('recent', list.slice(0, 60));
}
function forget(id) { store.set('recent', recent().filter((x) => x.id !== id)); }
function keyFor(id) { return (store.get('keys', {}) || {})[id] || ''; }
function saveKey(id, key) { const k = store.get('keys', {}); k[id] = key; store.set('keys', k); }

// ---------- 路由 ----------
async function route() {
  if (current) { current.destroy(); current = null; }
  document.querySelectorAll('dialog[open]').forEach((d) => d.close());
  document.querySelectorAll('.slideshow, .pop-menu').forEach((d) => d.remove());
  await loadAuth();
  const m = location.pathname.match(/^\/b\/([a-z0-9]{4,16})\/?$/);
  const hk = location.hash.match(/k=([a-z0-9]+)/);
  if (m && hk) { saveKey(m[1], hk[1]); history.replaceState(null, '', location.pathname + location.search); }
  if (m) openBoardPage(m[1]);
  else if (location.pathname === '/admin') adminPage(app, { go });
  else home();
}
export function go(path) { if (path !== location.pathname + location.search) history.pushState(null, '', path); route(); }
window.addEventListener('popstate', route);

// ---------- 首頁 ----------
let homeTab = 'mine';
function home() {
  document.title = '點點板 DotBoard — 比便利貼更好用的互動白板';
  app.innerHTML = '';
  const u = auth.user;
  const teacher = isTeacher();

  const joinInput = h('input.input', { placeholder: '輸入看板代碼或貼上連結', 'aria-label': '看板代碼' });
  const join = () => {
    const v = joinInput.value.trim();
    const m = v.match(/\/b\/([a-z0-9]{4,16})/) || v.match(/^([a-z0-9]{4,16})$/i);
    if (!m) return toast('看不懂這個代碼，請再確認一次', { type: 'error' });
    go('/b/' + m[1].toLowerCase());
  };
  joinInput.addEventListener('keydown', (e) => { if (e.key === 'Enter' && !e.isComposing) join(); });

  const headRight = h('div.home-head-right',
    teacher ? h('a.btn.ghost.sm.with-ico', { href: '/guide/' }, ico('📖', 16), '使用說明') : null,
    skinButton(),
    u ? accountChip({ go }) : h('button.btn.primary.sm', { onclick: () => openLogin() }, '老師登入'),
  );

  // 建立區
  let createSec;
  if (teacher) {
    createSec = h('section.home-sec',
      h('div.sec-head', h('h2', '建立新看板'), h('button.btn.ghost.with-ico', { onclick: importBoard }, ico('📥', 16), '匯入備份')),
      h('div.template-grid', TEMPLATES.map((t) => h('button.template', { onclick: () => createFromTemplate(t) },
        h('div.t-cover.art', { style: { background: `url(${art('t-' + t.id)}) center/cover, ${wallpaperCss(t.board.wallpaper)}` } }, h('span', t.icon)),
        h('b', t.name), h('small', t.desc)))));
  } else if (!u) {
    // 沒登入：大多是學生。老師登入入口放在頁面下方，低調呈現
    createSec = h('section.home-sec.teacher-gate',
      h('div.gate-card',
        h('div.gate-ico', h('img', { src: art('teacher'), alt: '', width: 120, height: 120, loading: 'lazy' })),
        h('div',
          h('h2', '我是老師'),
          h('p', '用 Google 帳號登入後就能建立看板。想先了解怎麼用，可以看', h('a', { href: '/guide/' }, '使用說明'), '。'),
          loginButton({ onDone: () => { notTeacherHint(); home(); } }))));
  } else {
    // 已登入但不是老師（例如用學校帳號登入的學生）：不顯示帳號權限細節
    createSec = null;
  }

  // 我的看板
  const listSec = h('section.home-sec');
  const drawList = async () => {
    listSec.innerHTML = '';
    const tabs = teacher ? [['mine', '我的看板'], ['archived', '已封存'], ['deleted', '已刪除'], ['recent', '最近參加']] : [['recent', '最近參加']];
    if (!tabs.find((t) => t[0] === homeTab)) homeTab = tabs[0][0];
    const search = h('input.input.small-search', { type: 'search', placeholder: '搜尋看板…' });
    const grid = h('div.board-list');
    listSec.append(
      h('div.sec-head',
        h('div.tabs', tabs.map(([id, label]) => h('button.tab' + (homeTab === id ? '.active' : ''), { onclick: () => { homeTab = id; drawList(); } }, label))),
        search),
      grid);
    let items = [];
    if (homeTab === 'recent') {
      items = recent().map((b) => ({ ...b, local: true, updatedAt: b.at }));
    } else {
      grid.append(h('div.loading', h('div.spinner')));
      try {
        const r = await fetch('/api/me/boards').then((x) => x.json());
        items = homeTab === 'deleted' ? (r.deleted || []) : (r.list || []).filter((b) => (homeTab === 'archived' ? b.archived : !b.archived));
        if (homeTab === 'deleted' && items.length) {
          listSec.insertBefore(h('p.muted.deleted-note', `刪除的看板會保留 ${PURGE_DAYS} 天，這段期間可以按「復原」救回來；時間到了會連同照片、檔案永久清除。`), grid);
        }
        // 快到保存期限的看板：在清單上方提醒
        const soon = (r.list || []).filter((b) => { const n = daysLeft(b.expiresAt); return n !== null && n <= EXPIRE_WARN_DAYS; })
          .sort((a, b) => a.expiresAt.localeCompare(b.expiresAt));
        if (soon.length) {
          listSec.insertBefore(h('div.expire-banner',
            h('b', `${soon.length} 個看板快到保存期限了`),
            h('span', '到期後會自動刪除，30 天後連同檔案永久清除。想保留的話，請打開看板 → 設定 → 保存期限 延後日期；也可以先把學生作品下載下來。'),
            h('div.expire-list', soon.map((b) => h('div.expire-item',
              h('a', { href: '/b/' + b.id, onclick: (e) => { e.preventDefault(); go('/b/' + b.id); } },
                `${b.title || '未命名看板'}（${daysLeft(b.expiresAt) <= 0 ? '今天到期' : `還有 ${daysLeft(b.expiresAt)} 天`}）`),
              exportButton(b.id, '下載作品'))))), grid);
        }
      } catch { items = []; }
    }
    const render = () => {
      const q = search.value.trim().toLowerCase();
      grid.innerHTML = '';
      const list = items.filter((b) => !q || (b.title || '').toLowerCase().includes(q));
      if (!list.length) {
        grid.append(h('div.empty-list',
          q ? null : h('img', { src: art('empty'), alt: '' }),
          h('p.muted', q ? '找不到符合的看板' : homeTab === 'mine' ? '還沒有看板，從上面的範本建立一個吧！' : homeTab === 'archived' ? '沒有封存的看板' : homeTab === 'deleted' ? '沒有刪除的看板' : '還沒有參加過看板')));
        return;
      }
      for (const b of list) grid.append(homeTab === 'deleted' ? deletedTile(b, drawList) : boardTile(b, drawList));
    };
    search.addEventListener('input', render);
    render();
  };

  app.append(h('div.home',
    h('header.home-head',
      h('a.brand', { href: '/', title: '回首頁', onclick: (e) => { e.preventDefault(); go('/'); window.scrollTo({ top: 0, behavior: 'smooth' }); } }, h('img', { src: '/icons/icon-192-v1.png', alt: '', width: 40, height: 40 }), h('b', '點點板'), h('span', 'DotBoard')),
      headRight),
    h('section.hero.has-art',
      h('div.hero-text',
        h('h1', '大家的想法，', h('br'), h('span.grad', '一起貼上來。')),
        h('p', teacher ? '從下方範本開一個新看板，或打開你的看板繼續上課。' : '輸入老師給的看板代碼，或用手機掃 QR Code，就能加入。'),
        h('div.join-row', joinInput, h('button.btn.primary', { onclick: join }, '加入看板')),
        // 給老師和還沒登入的人看；登入後不是老師（學生）就不顯示
        SITE.compare && (!u || teacher) ? h('a.btn.compare-btn', { href: SITE.compare, target: '_blank', rel: 'noopener' }, '❓ 不知道選哪個？', h('small', '老師看這裡')) : null),
      h('div.hero-art', h('img', { src: art('hero'), alt: '老師和學生一起使用點點板', width: 1536, height: 1024 })),
    ),
    teacher ? createSec : null,
    listSec,
    teacher ? null : createSec,
    h('footer.home-foot',
      h('div.foot-links', h('a', { href: '/guide/' }, '📖 使用說明'), ' · ', h('a', { href: '/privacy/' }, '隱私權政策'), ' · ', h('a', { href: '/terms/' }, '服務條款')),
      siteFooter()),
    backToTop(window),
  ));
  drawList();
}
// 頁尾個人標籤（內容在 site.js，滑過時圖案會揮手）
function siteFooter() {
  const f = SITE.footer || {};
  if (!f.show) return null;
  const badge = h(f.link ? 'a.site-badge' : 'div.site-badge', f.link ? { href: f.link, target: '_blank', rel: 'noopener' } : {}, f.emoji ? h('span.bear-wave.keep-emoji', f.emoji) : null, h('span', f.badge || ''));
  const line = [f.copyright, f.motto].filter(Boolean);
  return h('div.site-footer',
    f.badge ? h('div', badge) : null,
    line.length ? h('div.site-copyright', ...line.flatMap((t, i) => (i ? [h('span.site-sep', '|'), h('span', t)] : [h('span', t)]))) : null);
}

// 從「老師登入」進來、但還沒有老師權限時才提示（學生在看板登入不會看到）
function notTeacherHint() {
  if (auth.user && !isTeacher()) setTimeout(() => toast('已登入。這個帳號還不能建立看板，請請學校的網站管理者幫你開通。', { ms: 6000 }), 600);
}

function boardTile(b, refresh) {
  const key = keyFor(b.id);
  const ownedServer = !b.local;
  const fmt = FORMATS.find((f) => f.id === b.format);
  const menuItems = () => {
    const items = [{ label: '開啟', icon: '↗', run: () => go('/b/' + b.id) }];
    if (ownedServer) {
      items.push({ label: b.archived ? '取消封存' : '封存', icon: '📦', run: async () => {
        await boardAction(b.id, 'archive', { archived: !b.archived });
        toast(b.archived ? '已取消封存' : '已封存，可在「已封存」找到');
        refresh();
      } });
      items.push('-', { label: '刪除看板', icon: '🗑', danger: true, run: async () => {
        if (!(await confirmDialog(`確定要刪除「${b.title || '未命名看板'}」？\n刪除後學生將無法進入，${PURGE_DAYS} 天後會連同照片、檔案永久清除。\n${PURGE_DAYS} 天內可以到「已刪除」復原。想留下學生作品，請先下載。`,
          { okText: '刪除', danger: true, extra: h('div.confirm-extra', exportButton(b.id)) }))) return;
        await boardAction(b.id, 'delete', {});
        forget(b.id);
        toast('看板已刪除，30 天內可到「已刪除」復原');
        refresh();
      } });
    } else {
      if (key && isTeacher()) items.push({ label: '加入我的帳號', icon: '👑', run: () => claimBoard(b.id, key, refresh) });
      items.push('-', { label: '從清單移除', icon: '✕', run: async () => {
        const msg = key && !isTeacher()
          ? '只會從這台裝置的清單移除，看板本身不會被刪除。\n注意：如果沒有另外保存「管理連結」，移除後將無法再管理這個看板。'
          : '只會從這台裝置的清單移除，看板本身不會被刪除。';
        if (await confirmDialog(msg, { okText: '移除' })) { forget(b.id); refresh(); }
      } });
    }
    return items;
  };
  return h('a.board-tile', { href: '/b/' + b.id, onclick: (e) => { e.preventDefault(); go('/b/' + b.id); } },
    h('div.tile-cover' + (b.cover ? '.has-cover' : ''), { style: { background: b.cover ? `url("${b.cover}") center/cover, ${wallpaperCss(b.wallpaper)}` : wallpaperCss(b.wallpaper) } }, b.cover ? null : h('span.tile-icon', b.icon || '📌')),
    h('div.tile-info',
      h('b', b.title || '未命名看板'),
      h('small', [
        ownedServer ? `${b.postCount || 0} 則貼文` : key ? '👑 我管理的' : '參加過',
        fmt ? fmt.name : null,
        timeAgo(b.updatedAt || b.at || Date.now()),
      ].filter(Boolean).join(' · ')),
      (() => { const n = ownedServer ? daysLeft(b.expiresAt) : null; return n === null ? null : h('small.expire-tag' + (n <= EXPIRE_WARN_DAYS ? '.soon' : ''), n <= 0 ? '今天到期' : `保存到 ${b.expiresAt.slice(5).replace('-', '/')}（${n} 天）`); })()),
    h('button.icon-btn.sm.tile-menu', { title: '選單', onclick: (e) => { e.preventDefault(); e.stopPropagation(); popMenu(e.currentTarget, menuItems()); } }, '⋯'),
  );
}

// 已刪除的看板：不能打開，只能復原
function deletedTile(b, refresh) {
  const n = purgeIn(b.deletedAt);
  const restore = async () => {
    try {
      const r = await boardAction(b.id, 'delete', { restore: true });
      toast(r && r.clearedExpire ? '已復原。這個看板的保存期限已經過了，所以順便取消了保存期限。' : '已復原，回到「我的看板」了', { ms: 5000 });
      refresh();
    } catch { /* 已提示 */ }
  };
  return h('div.board-tile.is-deleted',
    h('div.tile-cover', { style: { background: wallpaperCss(b.wallpaper) } }, h('span.tile-icon', b.icon || '📌')),
    h('div.tile-info',
      h('b', b.title || '未命名看板'),
      h('small', `${b.postCount || 0} 則貼文 · 刪除於 ${timeAgo(b.deletedAt)}`),
      h('small.expire-tag.soon', n <= 0 ? '即將永久清除' : `${n} 天後永久清除`),
      h('div.tile-actions', h('button.btn.sm.primary', { onclick: restore }, '↺ 復原'))),
  );
}

async function boardAction(id, action, body) {
  const r = await fetch(`/api/me/boards/${id}/${action}`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) });
  if (!r.ok) { const e = await r.json().catch(() => ({})); toast(friendlyError(e.error), { type: 'error' }); throw new Error(e.error); }
  return r.json().catch(() => ({}));
}
export async function claimBoard(id, key, refresh) {
  try {
    await boardAction(id, 'claim', { key });
    toast('已加入你的帳號，之後在任何裝置登入都能管理 👑');
    refresh && refresh();
  } catch { /* 已提示 */ }
}

function openLogin(after) {
  const m = modal({
    title: '老師登入',
    body: h('div.login-modal',
      h('p.muted', '使用 Google 帳號登入。'),
      loginButton({ onDone: () => { m.close(); notTeacherHint(); after ? after() : route(); } })),
  });
}

async function createFromTemplate(t) {
  const btns = document.querySelectorAll('.template');
  btns.forEach((b) => { b.disabled = true; });
  try {
    const { id } = await createBoardFrom({ board: t.board, sections: t.sections, posts: t.posts || [], connectors: t.connectors || [] });
    remember({ id, title: t.board.title, icon: t.board.icon, wallpaper: t.board.wallpaper });
    go('/b/' + id);
    setTimeout(() => toast('看板建立好了！按「分享」把連結或 QR Code 給學生 🎉', { ms: 4000 }), 800);
  } catch (e) {
    toast(e.message, { type: 'error' });
  } finally {
    btns.forEach((b) => { b.disabled = false; });
  }
}

function importBoard() {
  const inp = h('input', { type: 'file', accept: '.json,application/json', style: { display: 'none' } });
  inp.onchange = async () => {
    const f = inp.files[0];
    inp.remove();
    if (!f) return;
    try {
      const data = JSON.parse(await f.text());
      if (data.app !== 'dotboard' || !data.board) throw new Error('這不是點點板的備份檔');
      const { id } = await createBoardFrom(data);
      remember({ id, title: data.board.title, icon: data.board.icon, wallpaper: data.board.wallpaper });
      toast('匯入完成！');
      go('/b/' + id);
    } catch (e) { toast(e.message === '這不是點點板的備份檔' ? e.message : '匯入失敗，請確認是點點板匯出的備份檔', { type: 'error' }); }
  };
  document.body.append(inp);
  inp.click();
}

// ---------- 進入看板 ----------
async function openBoardPage(id) {
  app.innerHTML = '';
  app.append(h('div.loading.full', h('div.spinner'), '載入看板中…'));
  let info;
  try {
    const r = await fetch(`/api/boards/${id}/info`);
    if (r.status === 404) return notFound(id);
    if (r.status === 410) return centerMsg('🗑', '這個看板已被刪除', '如果這是誤刪，請聯絡看板老師或網站管理者。');
    info = await r.json();
  } catch {
    return centerMsg('😵', '連不上伺服器', '請檢查網路後重新整理。', true);
  }
  const key = keyFor(id);
  const cid = clientId();
  const u = auth.user;
  let name = u ? u.name : store.get('name', '');
  let pw = store.get('pw:' + id, '');
  const manager = info.isOwner || !!key;

  if (info.loginRequired && !u && !manager) {
    const ok = await loginGate(info);
    if (!ok) return go('/');
    return openBoardPage(id);
  }
  const needName = !name && !manager;
  const needPw = info.hasPassword && !manager;
  if (needName || needPw) {
    const res = await joinDialog(info, { needName, needPw, name, pw });
    if (!res) return go('/');
    name = res.name || name;
    pw = res.pw || pw;
  }
  if (!name) name = manager ? '老師' : '訪客';

  const jr = await fetch(`/api/boards/${id}/join`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ cid, name, pw, k: key }) });
  if (jr.status === 401) {
    const e = await jr.json().catch(() => ({}));
    if (e.error === 'password') {
      store.del('pw:' + id);
      toast('密碼不正確', { type: 'error' });
      const res = await joinDialog(info, { needName: false, needPw: true, name, pw: '' });
      if (!res) return go('/');
      store.set('pw:' + id, res.pw);
      return openBoardPage(id);
    }
    if (e.error === 'login_required') { const ok = await loginGate(info); return ok ? openBoardPage(id) : go('/'); }
    if (e.error === 'domain') return centerMsg('🏫', '這個看板只限特定學校帳號', `請改用 @${(info.allowedDomain || '').replace(/^@/, '')} 的 Google 帳號登入。`, false, true);
    if (e.error === 'deleted') return centerMsg('🗑', '這個看板已被刪除', '');
    return centerMsg('😵', '無法進入看板', friendlyError(e.error));
  }
  if (pw) store.set('pw:' + id, pw);
  const sync = new BoardSync({ boardId: id, cid, name, pw, key });
  const ctx = {
    boardId: id, key, pw, user: u,
    goHome: () => go('/'),
    go,
    openBoard: (bid, k) => { if (k) saveKey(bid, k); go('/b/' + bid); },
    claim: () => claimBoard(id, key, () => route()),
    kicked: (reason) => {
      const msgs = {
        deleted: ['🗑', '這個看板已被刪除', ''],
        login_required: ['🔐', '這個看板需要登入', '老師已開啟「需要 Google 登入」，請登入後再進入。'],
        domain: ['🏫', '這個看板只限特定學校帳號', '請改用學校的 Google 帳號登入。'],
      };
      const [ico, t, d] = msgs[reason] || ['🚪', '你已離開看板', ''];
      if (current) { current.destroy(); current = null; }
      centerMsg(ico, t, d, false, reason !== 'deleted');
    },
  };
  current = new BoardView(app, sync, ctx);
  sync.on('snapshot', (s) => {
    remember({ id, title: s.board.title, icon: s.board.icon, wallpaper: s.board.wallpaper, cover: s.board.cover || '', format: s.board.format });
    const qs = new URLSearchParams(location.search);
    if (qs.get('export') === '1') {
      history.replaceState(null, '', location.pathname + location.hash);
      if (current && current.sync.isAdmin) setTimeout(() => current && current.openExport(), 400);
      else toast('只有看板老師可以下載學生作品，請先登入老師帳號', { type: 'error', ms: 5000 });
    }
    const pid = qs.get('post');
    if (pid && s.posts.has(pid) && current && !current.detail) setTimeout(() => current && current.openDetail(pid), 300);
  });
  sync.on('board', ({ board }) => remember({ id, title: board.title, icon: board.icon, wallpaper: board.wallpaper, cover: board.cover || '', format: board.format }));
}

function loginGate(info) {
  return new Promise((resolve) => {
    let ok = false;
    const domain = (info.allowedDomain || '').replace(/^@/, '');
    const m = modal({
      title: '',
      className: 'join-modal',
      body: h('div.join',
        h('div.join-icon', info.icon || '📌'),
        h('h2', info.title || '看板'),
        h('p.muted', domain ? `這個看板需要用 @${domain} 的 Google 帳號登入` : '這個看板需要用 Google 帳號登入'),
        loginButton({ onDone: () => { ok = true; m.close(); } })),
      footer: [h('button.btn.ghost', { onclick: () => m.close() }, '返回首頁')],
      onClose: () => resolve(ok),
    });
  });
}

function joinDialog(info, { needName, needPw, name, pw }) {
  return new Promise((resolve) => {
    let result = null;
    const nameIn = h('input.input', { placeholder: '你的名字（例如：王小明）', value: name, maxlength: 30, autocomplete: 'nickname' });
    const pwIn = h('input.input', { type: 'password', placeholder: '看板密碼', value: pw, maxlength: 100, autocomplete: 'off' });
    const submit = () => {
      const n = nameIn.value.trim();
      if (needName && !n) { nameIn.focus(); return toast('請輸入名字'); }
      if (needPw && !pwIn.value) { pwIn.focus(); return toast('請輸入密碼'); }
      if (needName) store.set('name', n);
      result = { name: n, pw: pwIn.value };
      m.close();
    };
    for (const i of [nameIn, pwIn]) i.addEventListener('keydown', (e) => { if (e.key === 'Enter' && !e.isComposing) submit(); });
    const m = modal({
      title: '',
      className: 'join-modal',
      body: h('div.join',
        h('div.join-icon', info.icon || '📌'),
        h('h2', info.title || '看板'),
        h('p.muted', '歡迎加入！'),
        needName ? h('label.field', h('span', '你的名字'), nameIn) : null,
        needPw ? h('label.field', h('span', '🔒 這個看板需要密碼'), pwIn) : null,
      ),
      footer: [h('button.btn.ghost', { onclick: () => m.close() }, '返回'), h('div.spacer'), h('button.btn.primary', { onclick: submit }, '進入看板')],
      onClose: () => resolve(result),
    });
    setTimeout(() => (needName ? nameIn : pwIn).focus(), 50);
  });
}

function centerMsg(ico, title, desc, reload = false, login = false) {
  app.innerHTML = '';
  app.append(h('div.center-page', h('div.big-emoji', ico), h('h2', title), desc ? h('p.muted', desc) : null,
    login ? loginButton({ onDone: () => route() }) : null,
    h('div.inline',
      reload ? h('button.btn', { onclick: () => location.reload() }, '重新整理') : null,
      h('button.btn.primary', { onclick: () => go('/') }, '回首頁'))));
}
function notFound(id) {
  forget(id);
  centerMsg('🔍', '找不到這個看板', `代碼「${id}」不存在，請確認連結是否正確。`);
}

// 登入狀態改變時，首頁即時更新
onAuth((u) => { homeTab = u && isTeacher() ? 'mine' : 'recent'; if (location.pathname === '/') home(); });

// ---------- PWA：Service Worker 與新版本提示 ----------
function showUpdateBar() {
  if ($('.update-bar')) return;
  document.body.append(h('div.update-bar', h('span', '✨ 有新版本了！'), h('button.btn.sm.primary', { onclick: () => location.reload() }, '重新整理')));
}
if ('serviceWorker' in navigator && location.hostname !== 'localhost' && location.hostname !== '127.0.0.1') {
  const hadController = Boolean(navigator.serviceWorker.controller);
  navigator.serviceWorker.register('/sw.js').then((reg) => {
    setInterval(() => reg.update(), 30 * 60 * 1000);
    document.addEventListener('visibilitychange', () => { if (!document.hidden) reg.update(); });
  });
  navigator.serviceWorker.addEventListener('controllerchange', () => { if (hadController) showUpdateBar(); });
}

route();
