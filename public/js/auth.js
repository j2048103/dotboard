// 帳號：Google 登入、目前使用者、帳號選單
import { h, toast, popMenu, colorFor, initials } from './util.js';

export const ROLE_NAMES = { super: '最高管理者', admin: '管理者', teacher: '老師', member: '一般帳號' };
const RANK = { member: 0, teacher: 1, admin: 2, super: 3 };
export const auth = { user: null, config: { googleClientId: '', devLogin: false }, ready: null };
const listeners = new Set();
export const onAuth = (fn) => { listeners.add(fn); return () => listeners.delete(fn); };
const emit = () => listeners.forEach((fn) => fn(auth.user));

export const isTeacher = () => !!auth.user && RANK[auth.user.role] >= 1;
export const isSiteAdmin = () => !!auth.user && RANK[auth.user.role] >= 2;

export function loadAuth() {
  if (!auth.ready) {
    auth.ready = Promise.all([
      fetch('/api/config').then((r) => r.json()).catch(() => ({})),
      fetch('/api/auth/me', { credentials: 'same-origin' }).then((r) => r.json()).catch(() => ({ user: null })),
    ]).then(([config, me]) => {
      auth.config = { googleClientId: '', devLogin: false, ...config };
      auth.user = me.user || null;
      return auth.user;
    });
  }
  return auth.ready;
}
export async function refreshMe() {
  const me = await fetch('/api/auth/me').then((r) => r.json()).catch(() => ({ user: null }));
  auth.user = me.user || null;
  emit();
  return auth.user;
}

const ERR = {
  bad_token: 'Google 登入驗證失敗，請再試一次', token_expired: '登入逾時，請再試一次',
  email_not_verified: '這個 Google 帳號的 Email 尚未驗證', google_not_configured: '網站尚未設定 Google 登入',
};
async function afterLogin(res) {
  const data = await res.json().catch(() => ({}));
  if (!res.ok) { toast(ERR[data.error] || '登入失敗，請再試一次', { type: 'error' }); return null; }
  auth.user = data.user;
  emit();
  toast(`歡迎，${data.user.name}！`);
  return data.user;
}

let gisLoading = null;
function loadGis() {
  if (window.google && window.google.accounts) return Promise.resolve();
  if (!gisLoading) {
    gisLoading = new Promise((resolve, reject) => {
      const s = h('script', { src: 'https://accounts.google.com/gsi/client', async: true });
      s.onload = resolve;
      s.onerror = () => { gisLoading = null; reject(new Error('gis')); };
      document.head.append(s);
    });
  }
  return gisLoading;
}
let gisInitFor = null;

// 在 container 裡放一顆「使用 Google 登入」按鈕
export function loginButton({ text = 'signin_with', width = 240, onDone } = {}) {
  const box = h('div.login-box');
  const { googleClientId, devLogin } = auth.config;
  if (googleClientId) {
    const slot = h('div.gis-slot', h('span.muted.small', '載入 Google 登入中…'));
    box.append(slot);
    loadGis().then(() => {
      if (gisInitFor !== googleClientId) {
        window.google.accounts.id.initialize({
          client_id: googleClientId,
          callback: async (resp) => {
            const user = await afterLogin(await fetch('/api/auth/google', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ credential: resp.credential }) }));
            if (user) loginButton._done && loginButton._done(user);
          },
          auto_select: false,
          ux_mode: 'popup',
          context: 'signin',
        });
        gisInitFor = googleClientId;
      }
      slot.innerHTML = '';
      window.google.accounts.id.renderButton(slot, { type: 'standard', theme: 'outline', size: 'large', shape: 'pill', text, width, locale: 'zh-TW' });
    }).catch(() => { slot.innerHTML = '<span class="small danger-text">無法載入 Google 登入，請檢查網路</span>'; });
  } else if (!devLogin) {
    box.append(h('p.small.muted', '網站尚未設定 Google 登入。'));
  }
  if (devLogin) {
    const email = h('input.input', { placeholder: '測試帳號 Email（本機開發用）', type: 'email' });
    const go = async () => {
      if (!email.value.trim()) return;
      const user = await afterLogin(await fetch('/api/auth/dev', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ email: email.value.trim() }) }));
      if (user) loginButton._done && loginButton._done(user);
    };
    email.addEventListener('keydown', (e) => { if (e.key === 'Enter') go(); });
    box.append(h('div.dev-login', h('small', '🧪 本機測試登入'), h('div.dev-row', email, h('button.btn.sm', { onclick: go }, '登入'))));
  }
  loginButton._done = onDone || null;
  return box;
}

export async function logout() {
  await fetch('/api/auth/logout', { method: 'POST' }).catch(() => {});
  try { window.google && window.google.accounts && window.google.accounts.id.disableAutoSelect(); } catch { /* ignore */ }
  auth.user = null;
  emit();
  toast('已登出');
}

export function avatarEl(user, cls = '') {
  if (user.picture) return h('img.avatar' + cls, { src: user.picture, alt: '', referrerpolicy: 'no-referrer', onerror: (e) => e.target.replaceWith(h('span.avatar' + cls, { style: { background: colorFor(user.email || user.name) } }, initials(user.name))) });
  return h('span.avatar' + cls, { style: { background: colorFor(user.email || user.name) } }, initials(user.name));
}

// 首頁／看板右上角的帳號按鈕
export function accountChip({ go, compact = false } = {}) {
  const u = auth.user;
  if (!u) return null;
  return h('button.account-chip' + (compact ? '.compact' : ''), {
    title: u.email,
    onclick: (e) => popMenu(e.currentTarget, [
      { custom: h('div.account-head', avatarEl(u), h('div', h('b', u.name), h('small', u.email), u.role !== 'member' ? h('span.role-tag.r-' + u.role, ROLE_NAMES[u.role]) : null)) },
      '-',
      { label: isTeacher() ? '我的看板' : '回首頁', icon: '🗂', run: () => go('/') },
      { label: '使用說明', icon: '📖', hidden: !isTeacher(), run: () => window.open('/guide/', '_blank') },
      { label: '管理後台', icon: '🛡', hidden: !isSiteAdmin(), run: () => go('/admin') },
      '-',
      { label: '登出', icon: '↩', run: async () => { await logout(); go(location.pathname); } },
    ]),
  }, avatarEl(u, '.sm'), compact ? null : h('span.chip-name', u.name));
}
