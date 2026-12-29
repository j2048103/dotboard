import { ico, hasIco } from './icons.js';
// 共用小工具
export const $ = (sel, root = document) => root.querySelector(sel);
export const $$ = (sel, root = document) => [...root.querySelectorAll(sel)];

// h('div.card#x', {onclick, style, ...}, ...children)
// 網址開頭是 javascript: 之類的一律不用（瀏覽器會忽略網址裡的空白和控制字元，所以先去掉再比對）
export const badUrl = (u) => /^(javascript|vbscript|data:text)/i.test(String(u).replace(/[\u0000-\u0020]+/g, ''));
export function h(tag, attrs, ...children) {
  const m = tag.match(/^([a-z0-9-]+)?((?:[.#][\w-]+)*)$/i);
  const el = document.createElement((m && m[1]) || 'div');
  if (m && m[2]) {
    for (const part of m[2].match(/[.#][\w-]+/g)) {
      if (part[0] === '.') el.classList.add(part.slice(1));
      else el.id = part.slice(1);
    }
  }
  if (attrs && (typeof attrs !== 'object' || attrs instanceof Node || Array.isArray(attrs))) {
    children.unshift(attrs);
    attrs = null;
  }
  if (attrs) {
    for (const [k, v] of Object.entries(attrs)) {
      if (v === undefined || v === null || v === false) continue;
      if ((k === 'href' || k === 'src') && badUrl(v)) continue;
      if (k.startsWith('on') && typeof v === 'function') el.addEventListener(k.slice(2).toLowerCase(), v);
      else if (k === 'style' && typeof v === 'object') {
        for (const [sk, sv] of Object.entries(v)) {
          if (sk.startsWith('--')) el.style.setProperty(sk, sv);
          else el.style[sk] = sv;
        }
      }
      else if (k === 'html') el.innerHTML = v;
      else if (k === 'class') el.className = [el.className, v].filter(Boolean).join(' ');
      else if (k === 'dataset') Object.assign(el.dataset, v);
      else if (k === 'value' && (el.tagName === 'TEXTAREA' || el.tagName === 'INPUT' || el.tagName === 'SELECT')) el.value = v;
      else if (k in el && typeof v !== 'string' && k !== 'list') el[k] = v;
      else el.setAttribute(k, v === true ? '' : v);
    }
  }
  // 按鈕、連結開頭的 emoji 一律換成一致的線條圖示
  if ((el.tagName === 'BUTTON' || el.tagName === 'A' || el.tagName === 'SUMMARY') && typeof children[0] === 'string' && !el.matches('.emoji, .board-icon, .star, .keep-emoji, .tile-icon')) {
    const mm = children[0].match(/^(\S+?)\uFE0F?(?:\s+|$)([\s\S]*)$/);
    if (mm && hasIco(mm[1])) {
      const svg = ico(mm[1], 17);
      if (mm[2]) svg.classList.add('lead');
      children = [svg, mm[2], ...children.slice(1)];
    }
  }
  append(el, children);
  return el;
}
function append(el, children) {
  for (const c of children) {
    if (c === null || c === undefined || c === false) continue;
    if (Array.isArray(c)) append(el, c);
    else el.append(c instanceof Node ? c : document.createTextNode(colorEmoji(String(c))));
  }
}

export const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));

const ALPHA = 'abcdefghijkmnpqrstuvwxyz23456789';
export function uid(len = 12) {
  const b = crypto.getRandomValues(new Uint8Array(len));
  return [...b].map((x) => ALPHA[x % ALPHA.length]).join('');
}

export const store = {
  get(k, d = null) { try { const v = localStorage.getItem('db:' + k); return v === null ? d : JSON.parse(v); } catch { return d; } },
  set(k, v) { try { localStorage.setItem('db:' + k, JSON.stringify(v)); } catch { /* 空間滿 */ } },
  del(k) { localStorage.removeItem('db:' + k); },
};

export function clientId() {
  let id = store.get('cid');
  if (!id) { id = uid(16); store.set('cid', id); }
  return id;
}

export function timeAgo(t) {
  const s = Math.round((Date.now() - t) / 1000);
  if (s < 45) return '剛剛';
  if (s < 3600) return Math.round(s / 60) + ' 分鐘前';
  if (s < 86400) return Math.round(s / 3600) + ' 小時前';
  if (s < 86400 * 7) return Math.round(s / 86400) + ' 天前';
  const d = new Date(t);
  return `${d.getFullYear()}/${d.getMonth() + 1}/${d.getDate()}`;
}

export function fmtDate(str) {
  if (!str) return '';
  const d = new Date(str);
  if (isNaN(d)) return str;
  return `${d.getFullYear()}/${d.getMonth() + 1}/${d.getDate()}`;
}

export function debounce(fn, ms) {
  let t;
  return (...args) => { clearTimeout(t); t = setTimeout(() => fn(...args), ms); };
}
export function throttle(fn, ms) {
  let last = 0, timer = null, lastArgs;
  return (...args) => {
    lastArgs = args;
    const wait = ms - (Date.now() - last);
    if (wait <= 0) { last = Date.now(); fn(...args); }
    else if (!timer) timer = setTimeout(() => { timer = null; last = Date.now(); fn(...lastArgs); }, wait);
  };
}

// ---------- Toast ----------
export function toast(msg, opts = {}) {
  let wrap = $('#toasts');
  if (!wrap) { wrap = h('div#toasts'); document.body.append(wrap); }
  const el = h('div.toast' + (opts.type ? '.' + opts.type : ''), h('span', msg));
  if (opts.action) {
    el.append(h('button.toast-btn', { onclick: () => { opts.action.run(); el.remove(); } }, opts.action.label));
  }
  wrap.append(el);
  setTimeout(() => el.classList.add('out'), opts.ms || 2800);
  setTimeout(() => el.remove(), (opts.ms || 2800) + 400);
}

// ---------- 彈出視窗（點外側空白處即可關閉） ----------
export function modal({ title, body, footer, className = '', onClose, dismissible = true, wide = false }) {
  const dlg = h('dialog.modal' + (wide ? '.wide' : '') + (className ? '.' + className : ''));
  const close = () => { if (dlg.open) dlg.close(); };
  const inner = h('div.modal-inner',
    title !== undefined ? h('header.modal-head', h('h2.modal-title', ...leadIcon(title, 20)), h('button.icon-btn.close', { 'aria-label': '關閉', title: '關閉 (Esc)', onclick: close }, '✕')) : null,
    h('div.modal-body', body),
    footer ? h('footer.modal-foot', footer) : null,
  );
  dlg.append(inner);
  dlg.addEventListener('click', (e) => {
    if (!dismissible || e.target !== dlg) return;
    const r = inner.getBoundingClientRect();
    const inside = e.clientX >= r.left && e.clientX <= r.right && e.clientY >= r.top && e.clientY <= r.bottom;
    if (!inside) close();
  });
  dlg.addEventListener('cancel', (e) => { if (!dismissible) e.preventDefault(); });
  dlg.addEventListener('close', () => { onClose && onClose(); dlg.remove(); });
  document.body.append(dlg);
  dlg.showModal();
  return { el: dlg, close, body: inner.querySelector('.modal-body') };
}

export function confirmDialog(message, { okText = '確定', danger = false, title = '請確認', extra = null } = {}) {
  return new Promise((resolve) => {
    let ok = false;
    const m = modal({
      title,
      body: [h('p.confirm-msg', message), extra],
      footer: [
        h('button.btn.ghost', { onclick: () => m.close() }, '取消'),
        h('button.btn' + (danger ? '.danger' : '.primary'), { onclick: () => { ok = true; m.close(); } }, okText),
      ],
      onClose: () => resolve(ok),
    });
  });
}

export function promptDialog(message, { value = '', placeholder = '', okText = '確定', title = '', type = 'text', maxlength = 200, extra = null } = {}) {
  return new Promise((resolve) => {
    let result = null;
    const input = h('input.input', { value, placeholder, type, maxlength });
    const submit = () => { result = input.value; m.close(); };
    input.addEventListener('keydown', (e) => { if (e.key === 'Enter' && !e.isComposing) submit(); });
    const m = modal({
      title: title || message,
      body: [title ? h('p.confirm-msg', message) : null, extra, input],
      footer: [h('button.btn.ghost', { onclick: () => m.close() }, '取消'), h('button.btn.primary', { onclick: submit }, okText)],
      onClose: () => resolve(result),
    });
    setTimeout(() => { input.focus(); input.select(); }, 30);
  });
}

// 浮動選單（點外面關閉）
export function popMenu(anchor, items, { align = 'right' } = {}) {
  closeMenus();
  const menu = h('div.pop-menu', { role: 'menu' });
  for (const it of items) {
    if (it === '-') { menu.append(h('div.menu-sep')); continue; }
    if (!it || it.hidden) continue;
    if (it.custom) { menu.append(it.custom); continue; }
    menu.append(h('button.menu-item' + (it.danger ? '.danger' : '') + (it.active ? '.active' : ''), {
      role: 'menuitem',
      disabled: it.disabled,
      onclick: (e) => { e.stopPropagation(); closeMenus(); it.run(); },
    }, h('span.menu-ico', ico(it.icon)), h('span', it.label), it.hint ? h('kbd', it.hint) : null));
  }
  // 去掉開頭、結尾與連續的分隔線
  [...menu.children].forEach((c, i, arr) => {
    if (!c.classList.contains('menu-sep')) return;
    const prev = c.previousElementSibling, next = c.nextElementSibling;
    if (!prev || !next || next.classList.contains('menu-sep') || prev.classList.contains('menu-sep')) c.remove();
  });
  if (menu.lastElementChild && menu.lastElementChild.classList.contains('menu-sep')) menu.lastElementChild.remove();
  document.body.append(menu);
  const r = anchor.getBoundingClientRect();
  const mw = menu.offsetWidth, mh = menu.offsetHeight;
  let left = align === 'right' ? r.right - mw : r.left;
  let top = r.bottom + 6;
  if (top + mh > innerHeight - 8) top = Math.max(8, r.top - mh - 6);
  left = Math.max(8, Math.min(innerWidth - mw - 8, left));
  menu.style.left = left + 'px';
  menu.style.top = top + 'px';
  setTimeout(() => {
    const off = (e) => { if (!menu.contains(e.target)) closeMenus(); };
    menu._off = off;
    document.addEventListener('pointerdown', off, true);
  });
  return menu;
}
export function closeMenus() {
  for (const m of $$('.pop-menu')) { if (m._off) document.removeEventListener('pointerdown', m._off, true); m.remove(); }
}

export function download(filename, content, type = 'application/octet-stream') {
  const blob = content instanceof Blob ? content : new Blob([content], { type });
  const a = h('a', { href: URL.createObjectURL(blob), download: filename });
  document.body.append(a);
  a.click();
  setTimeout(() => { URL.revokeObjectURL(a.href); a.remove(); }, 1000);
}

export async function copyText(text) {
  try { await navigator.clipboard.writeText(text); toast('已複製'); }
  catch { promptDialog('請手動複製：', { value: text, title: '複製' }); }
}

// 圖片壓縮：最長邊 1600、WebP（不支援時 JPEG）
export async function compressImage(file, max = 1600, quality = 0.85) {
  if (!file.type.startsWith('image/') || file.type === 'image/gif' || file.type === 'image/svg+xml') return file;
  const bmp = await createImageBitmap(file).catch(() => null);
  if (!bmp) return file;
  const scale = Math.min(1, max / Math.max(bmp.width, bmp.height));
  if (scale === 1 && file.size < 400 * 1024) return file;
  const c = document.createElement('canvas');
  c.width = Math.round(bmp.width * scale);
  c.height = Math.round(bmp.height * scale);
  c.getContext('2d').drawImage(bmp, 0, 0, c.width, c.height);
  const blob = await new Promise((r) => c.toBlob(r, 'image/webp', quality));
  const out = blob && blob.type === 'image/webp' ? blob : await new Promise((r) => c.toBlob(r, 'image/jpeg', quality));
  if (!out || out.size >= file.size) return file;
  return new File([out], file.name.replace(/\.\w+$/, '') + (out.type === 'image/webp' ? '.webp' : '.jpg'), { type: out.type });
}

export function youtubeId(url) {
  const m = String(url).match(/(?:youtube\.com\/(?:watch\?v=|embed\/|shorts\/|live\/)|youtu\.be\/)([\w-]{11})/);
  return m ? m[1] : null;
}

export function fileSize(n) {
  if (n < 1024) return n + ' B';
  if (n < 1024 * 1024) return (n / 1024).toFixed(0) + ' KB';
  return (n / 1024 / 1024).toFixed(1) + ' MB';
}

export const AVATAR_COLORS = ['#6366f1', '#ec4899', '#f97316', '#eab308', '#3b82f6', '#a855f7', '#ef4444', '#0ea5e9', '#d946ef', '#f43f5e'];
export function colorFor(str) {
  let n = 0;
  for (const ch of String(str)) n = (n * 31 + ch.charCodeAt(0)) >>> 0;
  return AVATAR_COLORS[n % AVATAR_COLORS.length];
}
export function initials(name) {
  const s = String(name || '?').trim();
  if (!s) return '?';
  return /^[\x00-\x7f]/.test(s) ? s.slice(0, 2).toUpperCase() : s.slice(-2);
}

// ---------- 錯誤訊息（不顯示程式代碼給使用者） ----------
const FRIENDLY = {
  busy: '系統正忙，請過一下再試一次',
  forbidden: '你沒有權限做這件事', frozen: '看板已凍結，暫時不能修改', budget_exceeded: '你的票已經投完了',
  comments_off: '留言功能已關閉', offline: '目前離線，請稍候再試', rate_limited: '操作太快了，請稍等一下',
  last_section: '至少要保留一個分區', timeout: '網路有點慢，請再試一次', disconnected: '連線中斷，正在重新連線',
  hands_off: '老師目前沒有開放舉手', quiz_closed: '這題已經截止了', need_options: '至少要兩個選項', bad_option: '選項不正確',
  review_closed: '互評已停止', not_assigned: '這份作品不是分配給你的', need_scores: '每個向度都要評分', need_criteria: '至少要一個評分向度',
  no_quiz: '目前沒有進行中的題目', no_review: '目前沒有進行中的互評', empty: '內容不能空白',
  not_found: '找不到這個項目，可能已被刪除', post_not_found: '這則貼文已被刪除', not_in_trash: '回收筒裡找不到這則貼文',
  exists: '已經存在了', too_large: '檔案太大了', login_required: '請先登入', not_teacher: '你的帳號還沒有老師權限',
  password: '密碼不正確', too_many: '密碼輸錯太多次，請 10 分鐘後再試', deleted: '這個看板已被刪除', owned: '這個看板已經有擁有者了', bad_email: 'Email 格式不正確',
  uploads_off: '老師目前沒有開放上傳檔案', upload_rate: '上傳太頻繁了，請過幾分鐘再試',
  board_full: '這個看板的檔案空間滿了，請老師另外開一個新看板繼續使用',
  board_full_posts: '這個看板的貼文數量已經到上限了', slow_down: '發得太快了，請稍等一下再試',
  bad_url: '網址格式不正確', blocked: '無法讀取這個網址', domain: '這個看板只限特定學校帳號',
};
// 保存期限：到期日（YYYY-MM-DD，以台灣時間當天結束為準）還剩幾天
export function daysLeft(d) {
  if (!d) return null;
  const today = new Date(Date.now() + 8 * 3600000).toISOString().slice(0, 10); // 台灣的今天
  return Math.round((Date.parse(d) - Date.parse(today)) / 86400000);
}
// 刪除後幾天永久清除（與後端 PURGE_AFTER 相同）
export const PURGE_DAYS = 30;
export const purgeIn = (deletedAt) => Math.max(0, Math.ceil((deletedAt + PURGE_DAYS * 86400000 - Date.now()) / 86400000));
// 在新分頁打開看板並直接跳出「匯出學生作品」
export function exportButton(id, label = '先下載學生作品') {
  return h('button.btn.sm.ghost', { type: 'button', onclick: () => window.open('/b/' + id + '?export=1', '_blank', 'noopener') }, '🖼 ' + label);
}
export const EXPIRE_WARN_DAYS = 14;
// 下一個學期結束日：1/31 或 7/31（離今天不到兩週就跳下一個）
export function nextTermEnd() {
  const t = new Date(Date.now() + 14 * 86400000);
  const y = t.getFullYear();
  const cands = [`${y}-01-31`, `${y}-07-31`, `${y + 1}-01-31`].filter((d) => Date.parse(d) > t.getTime());
  return cands[0];
}
export const fmtDay = (d) => { const [y, m, dd] = d.split("-").map(Number); return `${y} 年 ${m} 月 ${dd} 日`; };
export const friendlyError = (code) => FRIENDLY[code] || '操作沒有成功，請再試一次';

// 有些 emoji 在 Windows 預設是黑白文字樣式（例如 🗂🛡🖼），補上 VS16 讓它顯示成彩色
const TEXT_EMOJI = /([\u2600\u2601\u2602\u2614\u2618\u261D\u2639\u263A\u2696\u2699\u26A0\u2702\u2709\u270D\u270F\u2714\u2716\u2733\u2744\u2764\u23F1\u23F2\u23F8\u23F9\u23FA\u2328]|\uD83D[\uDDA5\uDDA8\uDDB1\uDDBC\uDDC2\uDDD2\uDDD3\uDDD1\uDDE8\uDDEF\uDDF3\uDDFA\uDD70\uDD79\uDD75\uDEE0\uDEE1\uDECB]|\uD83C[\uDF99\uDF9E\uDF21\uDFF7])(?!\uFE0F)/g;
export const colorEmoji = (s) => (s.length < 2000 ? s.replace(TEXT_EMOJI, '$1\uFE0F') : s);

// ---------- 回到頂端（長頁面固定元件） ----------
// 左上角的動態頭像（循環小影片；一律播放，分頁隱藏時暫停）
export const MOTION_LOGO = { video: '/img/motion-logo-v2.mp4', poster: '/img/motion-poster-v2.jpg' };
const playMotion = (v) => { if (document.hidden) v.pause(); else v.play().catch(() => {}); };
document.addEventListener('visibilitychange', () => document.querySelectorAll('video.motion-logo').forEach(playMotion));
export function motionLogo(size = 40) {
  const v = document.createElement('video');
  v.className = 'motion-logo';
  v.width = size; v.height = size;
  v.muted = true; v.defaultMuted = true; v.loop = true; v.playsInline = true;
  v.setAttribute('muted', ''); v.setAttribute('playsinline', ''); v.setAttribute('aria-hidden', 'true');
  v.preload = 'auto'; v.poster = MOTION_LOGO.poster; v.src = MOTION_LOGO.video;
  v.autoplay = true; v.addEventListener('canplay', () => playMotion(v), { once: true });
  return v;
}

export function backToTop(scroller = window, { offset = 600, className = '' } = {}) {
  const btn = h('button.to-top' + (className ? '.' + className : ''), { type: 'button', title: '回到頂端', 'aria-label': '回到頂端', hidden: true }, ico('⬆', 22));
  const target = scroller === window ? document.scrollingElement : scroller;
  const update = () => { btn.hidden = (scroller === window ? window.scrollY : scroller.scrollTop) < offset; };
  btn.onclick = () => (scroller === window ? window : scroller).scrollTo({ top: 0, behavior: 'smooth' });
  (scroller === window ? window : scroller).addEventListener('scroll', update, { passive: true });
  requestAnimationFrame(update);
  btn._cleanup = () => (scroller === window ? window : scroller).removeEventListener('scroll', update);
  void target;
  return btn;
}

// 字串開頭的 emoji 換成一致的線條圖示（彈窗標題等）
export function leadIcon(text, size = 18) {
  if (typeof text !== 'string') return [text];
  const mm = text.match(/^(\S+?)\uFE0F?\s+([\s\S]*)$/);
  if (mm && hasIco(mm[1])) return [ico(mm[1], size), mm[2]];
  return [text];
}
