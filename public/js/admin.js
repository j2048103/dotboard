import { ico } from './icons.js';
// 管理後台：白名單、使用者、所有看板
import { h, toast, confirmDialog, promptDialog, timeAgo, copyText, friendlyError, backToTop, fileSize, motionLogo, purgeIn, exportButton } from './util.js';
import { auth, isSiteAdmin, loginButton, accountChip, ROLE_NAMES, avatarEl } from './auth.js';
import { wallpaperCss } from './templates.js';

const api = async (path, body) => {
  const r = await fetch('/api/admin/' + path, body ? { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) } : {});
  const data = await r.json().catch(() => ({}));
  if (!r.ok) throw new Error(data.error || r.status);
  return data;
};
const ERR = { forbidden: '沒有權限', not_found: '找不到' };

let tab = 'whitelist';
export function adminPage(app, { go }) {
  document.title = '管理後台 · 點點板';
  app.innerHTML = '';
  if (!isSiteAdmin()) {
    app.append(h('div.center-page', h('div.big-emoji', '🛡'), h('h2', '管理後台'),
      auth.user ? h('p.muted', `${auth.user.email} 沒有管理權限。`) : h('p.muted', '請用管理者的 Google 帳號登入。'),
      auth.user ? null : loginButton({ onDone: () => adminPage(app, { go }) }),
      h('button.btn', { onclick: () => go('/') }, '回首頁')));
    return;
  }
  const body = h('div.admin-body');
  const statsEl = h('div.stat-tiles.admin-stats');
  const tabsEl = h('div.tabs');
  const drawTabs = () => {
    tabsEl.innerHTML = '';
    const tabs = [['whitelist', '👩‍🏫', '老師白名單'], ['users', '🙂', '使用者'], ['boards', '🗂', '所有看板']];
    if (auth.user.role === 'super') tabs.push(['storage', '☁', '儲存空間']);
    for (const [id, icon, label] of tabs) {
      tabsEl.append(h('button.tab.with-ico' + (tab === id ? '.active' : ''), { onclick: () => { tab = id; drawTabs(); draw(); } }, ico(icon, 16), label));
    }
  };
  const draw = () => {
    body.innerHTML = '';
    body.append(h('div.loading', h('div.spinner')));
    ({ whitelist: drawWhitelist, users: drawUsers, boards: drawBoards, storage: drawStorage }[tab])(body, go).catch((e) => {
      body.innerHTML = '';
      body.append(h('p.danger-text', '載入失敗：' + friendlyError(e.message)));
    });
  };
  api('stats').then((s) => {
    statsEl.append(tile('使用者', s.users), tile('老師', s.teachers), tile('看板', s.boards), tile('白名單', s.whitelist));
  }).catch(() => {});
  // 從 Google 授權頁回來
  const dq = new URLSearchParams(location.search).get('drive');
  if (dq) {
    const MSG = { ok: ['已連接 Google 雲端硬碟 🎉 之後的上傳都會存到你的雲端硬碟', 'ok'], cancel: ['已取消連接', ''], noscope: ['授權時沒有勾選「雲端硬碟」權限，請再連接一次並勾選', 'error'],
      forbidden: ['只有最高管理者能連接雲端硬碟', 'error'], setup: ['網站還沒設定好雲端硬碟功能，請聯絡網站管理者', 'error'], fail: ['連接沒有成功，請再試一次', 'error'] };
    const [m, type] = MSG[dq] || MSG.fail;
    setTimeout(() => toast(m, { type, ms: 6000 }), 300);
    tab = 'storage';
    history.replaceState(null, '', '/admin');
  }
  app.append(h('div.admin',
    h('header.home-head',
      h('a.brand', { href: '/', onclick: (e) => { e.preventDefault(); go('/'); } }, h('img', { src: '/icons/icon-192-v1.png', alt: '', width: 36, height: 36 }), h('b', '點點板'), h('span', '管理後台')),
      accountChip({ go })),
    statsEl, tabsEl, body, backToTop(window)));
  drawTabs();
  draw();
}
function tile(label, n) { return h('div.tile', h('b', n), h('span', label)); }

// ---------- 白名單 ----------
async function drawWhitelist(body) {
  const { list, supers } = await api('whitelist');
  body.innerHTML = '';
  const me = auth.user;
  const isSuper = me.role === 'super';
  const ta = h('textarea.input', { rows: 4, placeholder: '一行一個：\nteacher1@gmail.com\nteacher2@school.edu.tw\n@school.edu.tw（整個網域的帳號都能當老師）' });
  const role = h('select.input.role-select', h('option', { value: 'teacher' }, '老師（可建立看板）'), isSuper ? h('option', { value: 'admin' }, '管理者（可管理白名單）') : null);
  const note = h('input.input', { placeholder: '備註（例如：三年二班導師）', maxlength: 100 });
  const add = async () => {
    const entries = ta.value.split(/[\s,;，、]+/).map((x) => x.trim()).filter(Boolean).map((entry) => ({ entry, role: role.value, note: note.value }));
    if (!entries.length) return toast('請輸入 Email');
    try {
      const r = await api('whitelist/add', { entries });
      if (r.added.length) toast(`已加入 ${r.added.length} 筆`);
      if (r.skipped.length) toast('略過：' + r.skipped.map((s) => `${s.entry}（${s.reason}）`).join('、'), { type: 'error', ms: 6000 });
      ta.value = '';
      drawWhitelist(body);
    } catch (e) { toast('新增失敗：' + friendlyError(e.message), { type: 'error' }); }
  };
  const search = h('input.input.small-search', { type: 'search', placeholder: '搜尋…' });
  const table = h('div.admin-list');
  const render = () => {
    const q = search.value.trim().toLowerCase();
    table.innerHTML = '';
    const rows = [
      ...supers.map((e) => ({ entry: e, role: 'super', fixed: true })),
      ...list,
    ].filter((r) => !q || r.entry.includes(q) || (r.note || '').toLowerCase().includes(q));
    if (!rows.length) { table.append(h('p.muted', '白名單是空的')); return; }
    for (const r of rows) {
      const canEdit = !r.fixed && (isSuper || r.role !== 'admin');
      table.append(h('div.admin-row',
        h('div.admin-main',
          h('b', r.entry.startsWith('@') ? `整個網域 ${r.entry}` : r.entry),
          h('small', r.fixed ? '由伺服器設定（ADMIN_EMAILS），無法在此移除' : [r.note, r.addedBy ? `由 ${r.addedBy} 加入` : '', r.addedAt ? timeAgo(r.addedAt) : ''].filter(Boolean).join(' · '))),
        h('span.role-tag.r-' + r.role, ROLE_NAMES[r.role]),
        canEdit && isSuper ? h('button.btn.sm.ghost', { onclick: async () => {
          const next = r.role === 'admin' ? 'teacher' : 'admin';
          try { await api('whitelist/add', { entries: [{ entry: r.entry, role: next, note: r.note }] }); toast(`已改為${ROLE_NAMES[next]}`); drawWhitelist(body); }
          catch (e) { toast(friendlyError(e.message), { type: 'error' }); }
        } }, r.role === 'admin' ? '改為老師' : '升為管理者') : null,
        canEdit ? h('button.btn.sm.ghost.danger-text', { onclick: async () => {
          if (!(await confirmDialog(`把 ${r.entry} 移出白名單？\n移出後該帳號將無法再建立看板（已建立的看板與內容會保留）。`, { okText: '移出', danger: true }))) return;
          try { await api('whitelist/remove', { entry: r.entry }); toast('已移出'); drawWhitelist(body); }
          catch (e) { toast(friendlyError(e.message), { type: 'error' }); }
        } }, '移出') : null,
      ));
    }
  };
  search.addEventListener('input', render);
  body.append(
    h('section.admin-card',
      h('h3', '➕ 新增老師'),
      h('p.small.muted', '可一次貼上多個 Email（換行、逗號分隔都可以）。輸入「@網域」可讓整個學校網域的帳號都成為老師。'),
      ta,
      h('div.admin-add-row', role, note, h('button.btn.primary', { onclick: add }, '加入白名單'))),
    h('section.admin-card',
      h('div.sec-head', h('h3', `白名單（${list.length + supers.length}）`), search),
      table),
  );
  render();
}

// ---------- 使用者 ----------
async function drawUsers(body) {
  const { list } = await api('users');
  body.innerHTML = '';
  const search = h('input.input.small-search', { type: 'search', placeholder: '搜尋名字或 Email…' });
  const wrap = h('div.admin-list');
  const render = () => {
    const q = search.value.trim().toLowerCase();
    wrap.innerHTML = '';
    const rows = list.filter((u) => !q || u.email.includes(q) || (u.name || '').toLowerCase().includes(q));
    if (!rows.length) { wrap.append(h('p.muted', '沒有使用者')); return; }
    for (const u of rows) {
      wrap.append(h('div.admin-row',
        avatarEl(u),
        h('div.admin-main', h('b', u.name || u.email), h('small', `${u.email} · 最後登入 ${timeAgo(u.lastLogin)} · ${u.boards} 個看板`)),
        h('span.role-tag.r-' + u.role, ROLE_NAMES[u.role]),
        u.role === 'member' ? h('button.btn.sm', { onclick: async () => {
          try { await api('whitelist/add', { entries: [{ entry: u.email, role: 'teacher', note: '' }] }); toast(`${u.name} 已成為老師`); drawUsers(body); }
          catch (e) { toast(friendlyError(e.message), { type: 'error' }); }
        } }, '設為老師') : null,
      ));
    }
  };
  search.addEventListener('input', render);
  body.append(h('section.admin-card',
    h('div.sec-head', h('h3', `使用者（${list.length}）`), search),
    h('p.small.muted', '曾經用 Google 登入過的帳號。「一般帳號」可以進入需要登入的看板，但不能建立看板。'),
    wrap));
  render();
}

// ---------- 所有看板 ----------
async function drawBoards(body, go) {
  let { list } = await api('boards');
  // 還沒算過空間的看板（這個功能上線前建立的）：先補算再顯示，一次最多 100 個
  for (let i = 0; i < 5 && list.some((b) => b.bytesSite === null); i++) {
    const r = await fetch('/api/admin/boards/usage', { method: 'POST' }).then((x) => x.json()).catch(() => ({}));
    if (!r.done) break;
    ({ list } = await api('boards'));
    if (!r.more) break;
  }
  body.innerHTML = '';
  let filter = 'active';
  let sortBy = 'recent';
  const bytesOf = (b) => (b.bytesSite || 0) + (b.bytesDrive || 0);
  const sizeText = (b) => {
    if (b.bytesSite === null) return '空間計算中';
    if (!bytesOf(b)) return '沒有檔案';
    return [b.bytesSite ? `網站 ${fileSize(b.bytesSite)}` : null, b.bytesDrive ? `雲端硬碟 ${fileSize(b.bytesDrive)}` : null].filter(Boolean).join('＋');
  };
  const sorter = h('div.tabs.small-tabs');
  const search = h('input.input.small-search', { type: 'search', placeholder: '搜尋標題或擁有者…' });
  const filters = h('div.tabs.small-tabs');
  const wrap = h('div.admin-list');
  const render = () => {
    const q = search.value.trim().toLowerCase();
    filters.innerHTML = '';
    for (const [id, label] of [['active', '使用中'], ['archived', '已封存'], ['deleted', '已刪除']]) {
      const n = list.filter((b) => (id === 'deleted' ? b.deletedAt : !b.deletedAt && (id === 'archived' ? b.archived : !b.archived))).length;
      filters.append(h('button.tab' + (filter === id ? '.active' : ''), { onclick: () => { filter = id; render(); } }, `${label} ${n}`));
    }
    sorter.innerHTML = '';
    for (const [id, label] of [['recent', '最近更新'], ['size', '佔用空間']]) {
      sorter.append(h('button.tab' + (sortBy === id ? '.active' : ''), { onclick: () => { sortBy = id; render(); } }, label));
    }
    wrap.innerHTML = '';
    const rows = list.filter((b) => (filter === 'deleted' ? b.deletedAt : !b.deletedAt && (filter === 'archived' ? b.archived : !b.archived)))
      .filter((b) => !q || (b.title || '').toLowerCase().includes(q) || (b.owner || '').includes(q));
    if (sortBy === 'size') rows.sort((a, b) => bytesOf(b) - bytesOf(a));
    const total = rows.reduce((n, b) => n + bytesOf(b), 0);
    wrap.append(h('p.muted.usage-sum', `共 ${rows.length} 個看板，檔案合計 ${fileSize(total)}（網站內 ${fileSize(rows.reduce((n, b) => n + (b.bytesSite || 0), 0))}，免費方案全站上限約 5 GB）`));
    if (!rows.length) { wrap.append(h('p.muted', '沒有看板')); return; }
    for (const b of rows) {
      wrap.append(h('div.admin-row',
        h('span.mini-cover', { style: { background: wallpaperCss(b.wallpaper) } }, b.icon || '📌'),
        h('div.admin-main', h('b', b.title || '未命名看板'), h('small', `${b.owner} · ${b.postCount || 0} 則貼文 · 更新於 ${timeAgo(b.updatedAt)} · 代碼 ${b.id}`),
          h('small' + (bytesOf(b) >= 100 * 1024 * 1024 ? '.warn-text' : '.muted'), '檔案：' + sizeText(b)),
          b.deletedAt ? h('small.warn-text', `${purgeIn(b.deletedAt)} 天後永久清除（含檔案）`) : b.expiresAt ? h('small.muted', `保存到 ${b.expiresAt.replace(/-/g, '/')}`) : null),
        b.deletedAt
          ? h('button.btn.sm', { onclick: async () => { await meAction(b.id, 'delete', { restore: true }); toast('已復原'); drawBoards(body, go); } }, '復原')
          : h('button.btn.sm', { onclick: () => go('/b/' + b.id) }, '開啟'),
        !b.deletedAt ? h('button.btn.sm.ghost', { title: '轉移擁有者', onclick: async () => {
          const owner = await promptDialog('轉移給哪個 Email？（對方需是老師）', { value: '', placeholder: 'teacher@gmail.com', title: '轉移看板' });
          if (!owner) return;
          await meAction(b.id, 'transfer', { owner });
          toast('已轉移');
          drawBoards(body, go);
        } }, '轉移') : null,
        !b.deletedAt ? h('button.btn.sm.ghost', { title: '複製代碼', onclick: () => copyText(location.origin + '/b/' + b.id) }, '🔗') : null,
        h('button.btn.sm.ghost.danger-text', { title: '清除這個看板的所有資料', onclick: () => purgeBoard(b, () => drawBoards(body, go)) }, '🗑 清除資料'),
      ));
    }
  };
  search.addEventListener('input', render);
  body.append(h('section.admin-card', h('div.sec-head', filters, search), h('div.sort-row', h('span.muted', '排序：'), sorter), wrap));
  render();
}
async function purgeBoard(b, done) {
  const title = b.title || '未命名看板';
  const typed = await promptDialog(`這會永久清除「${title}」的所有貼文、留言和學生上傳的照片、檔案（雲端硬碟上的檔案會移到 Google 雲端硬碟的垃圾桶），清除後無法復原。\n\n確定的話，請在下面輸入「清除」兩個字。`, { title: '清除看板的所有資料', okText: '永久清除', placeholder: '清除', extra: b.deletedAt ? null : h('div.confirm-extra', exportButton(b.id)) });
  if (typed === null) return;
  if (typed.trim() !== '清除') return toast('沒有輸入「清除」，已取消');
  toast('清除中，請稍候…');
  const r = await fetch('/api/admin/boards/purge', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ id: b.id }) });
  if (!r.ok) { const e = await r.json().catch(() => ({})); return toast(friendlyError(e.error), { type: 'error' }); }
  toast(`已清除「${title}」`);
  done();
}
async function meAction(id, action, body) {
  const r = await fetch(`/api/me/boards/${id}/${action}`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) });
  if (!r.ok) { const e = await r.json().catch(() => ({})); toast(friendlyError(e.error), { type: 'error' }); throw new Error(e.error); }
}

// ---------- 儲存空間（Google 雲端硬碟） ----------
async function drawStorage(body) {
  const st = await api('drive');
  body.innerHTML = '';
  const connectBtn = (label) => h('a.btn.primary', { href: '/api/drive/connect' }, '☁ ' + label);
  const card = (...c) => h('div.storage-card', ...c);
  const intro = h('p.muted', '學生上傳的照片、錄音、影片和檔案，可以改存到你的 Google 雲端硬碟（放在一個專用資料夾），網站本身的空間就不會被用完。點點板只能存取它自己建立的檔案，看不到你雲端硬碟裡的其他東西。');
  if (!st.connected) {
    body.append(card(
      h('h3.with-ico', ico('💽', 20), '目前存在：網站內建空間'),
      intro,
      h('ul.storage-points',
        h('li', '連接後，新的上傳都會存到雲端硬碟；單一檔案上限從 10 MB 提高到 50 MB，錄影可到 5 分鐘。'),
        h('li', '已經上傳的舊檔案會留在網站內，照常顯示。'),
        h('li', '如果雲端硬碟暫時連不上，上傳會自動改存在網站內，上課不會中斷。')),
      st.previous ? h('p.warn-text', `之前連接過 ${st.previous.email || ''}（${st.previous.count || 0} 個檔案）。請用同一個帳號重新連接，舊檔案才能繼續顯示。`) : null,
      connectBtn(st.previous ? '重新連接 Google 雲端硬碟' : '連接 Google 雲端硬碟')));
    return;
  }
  const q = st.quota;
  const used = q && q.limit ? Math.min(100, (q.usage / q.limit) * 100) : null;
  const enable = h('label.switch', h('input', { type: 'checkbox', checked: st.enabled, onchange: async (e) => {
    try { await api('drive/enable', { enabled: e.target.checked }); toast(e.target.checked ? '新的上傳會存到雲端硬碟' : '已暫停，新的上傳會先存在網站內'); }
    catch (er) { toast(friendlyError(er.message), { type: 'error' }); }
  } }), h('span.slider'));
  body.append(card(
    h('h3.with-ico', ico(st.ok ? '✅' : '⚠', 20), st.ok ? '已連接 Google 雲端硬碟' : '雲端硬碟連不上'),
    h('div.storage-rows',
      h('div', h('span', '帳號'), h('b', st.email || '—')),
      h('div', h('span', '已存檔案'), h('b', `${st.count} 個，共 ${fileSize(st.bytes || 0)}`)),
      q ? h('div', h('span', '雲端硬碟空間'), h('b', `已用 ${fileSize(q.usage)} ／ ${q.limit ? fileSize(q.limit) : '無上限'}`)) : null,
      used != null ? h('div.meter', h('i', { style: { width: used.toFixed(1) + '%' } })) : null,
      h('div', h('span', '連接時間'), h('b', timeAgo(st.connectedAt)))),
    !st.ok ? h('p.warn-text', '授權可能被取消或過期了。這段期間新的上傳會先存在網站內；請按下方「重新連接」。') : null,
    st.folderOk === false ? h('p.warn-text', '專用資料夾不見了（可能被移到垃圾桶）。請到雲端硬碟的垃圾桶把「點點板 DotBoard 上傳檔案」資料夾還原。') : null,
    h('div.set-row', h('div.set-label', h('span', '新的上傳存到雲端硬碟'), h('small', '關閉後新檔案先存在網站內，已存在雲端硬碟的檔案照常顯示')), h('div.set-ctrl', enable)),
    h('div.storage-btns',
      h('a.btn', { href: st.folderLink, target: '_blank', rel: 'noopener' }, '📂 打開雲端硬碟資料夾'),
      connectBtn('重新連接'),
      h('button.btn.ghost.danger', { onclick: async () => {
        const yes = await confirmDialog('中斷連接後，存在雲端硬碟的檔案在看板上會暫時看不到，直到用同一個帳號重新連接。檔案本身仍留在你的雲端硬碟，不會被刪除。確定要中斷嗎？', { okText: '中斷連接', danger: true });
        if (!yes) return;
        try { await api('drive/disconnect', {}); toast('已中斷連接'); drawStorage(body); } catch (e) { toast(friendlyError(e.message), { type: 'error' }); }
      } }, '中斷連接')),
    h('p.small.muted', '請不要在雲端硬碟裡改名、搬移或刪除這個資料夾裡的檔案，否則看板上對應的圖片或錄音會看不到。')));
}
