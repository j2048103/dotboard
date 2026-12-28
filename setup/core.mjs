// 網頁版安裝精靈的「後台」：每一件事都做成可以重做的小動作，不會停下來問問題。
// 要問使用者的事，由網頁（setup/web/page.js）先問好，再把答案交給這裡。
// 更新到新版、找回設定這兩件事交給文字版 setup.mjs 在背景執行（已經測試過的同一套流程）。
import { readFileSync, writeFileSync, existsSync, mkdirSync, unlinkSync, readdirSync, statSync, mkdtempSync } from 'node:fs';
import { join, dirname, resolve } from 'node:path';
import { tmpdir } from 'node:os';
import { spawn } from 'node:child_process';
import { createHash } from 'node:crypto';
import { ROOT, SKINS, applyBrand, loadApplied, setWorkerConfig, readWorkerConfig, authDomain } from './brand.mjs';

export { ROOT, SKINS };
const P = (...a) => join(ROOT, ...a);
const STATE = P('setup', 'state.json');
const CONFIG = P('site.config.json');
const isWin = process.platform === 'win32';
export const PLACEHOLDER = 'https://your-site.example';

/** 要讓使用者看到的錯誤（白話中文）；detail 是給 AI 助理看的原始訊息 */
export class Stop extends Error {
  constructor(message, detail, need) { super(message); this.detail = detail; this.need = need; }
}

const loadJson = (f, d) => { try { return JSON.parse(readFileSync(f, 'utf8')); } catch { return d; } };
const readText = (f) => { try { return readFileSync(f, 'utf8'); } catch { return ''; } };
export const state = loadJson(STATE, { done: {}, siteUrl: '' });
state.done ||= {};
export const save = (patch = {}) => { Object.assign(state, patch); writeFileSync(STATE, JSON.stringify(state, null, 2) + '\n'); };
const done = (k, v = true) => { state.done[k] = v; save(); };

// 目前在做什麼（網頁每 1.5 秒來問一次，顯示在等待框裡）
let lineFn = () => {};
export const watchLines = (fn) => (lineFn = fn);
const say = (s) => lineFn(String(s));

// ---------- 執行外部程式 ----------
export function run(cmd, args, { input, env, cwd = ROOT, onData } = {}) {
  return new Promise((res) => {
    const p = spawn([cmd, ...args].join(' '), { cwd, shell: true, env: { ...process.env, ...env }, stdio: [input !== undefined ? 'pipe' : 'ignore', 'pipe', 'pipe'] });
    let out = '';
    const add = (d) => { out += d; if (onData) onData(out); };
    p.stdout.on('data', add); p.stderr.on('data', add);
    if (input !== undefined) { p.stdin.write(input); p.stdin.end(); }
    p.on('close', (code) => res({ code, out }));
    p.on('error', (e) => res({ code: 1, out: out + String(e) }));
  });
}
const wrangler = (args, o = {}) => run('npx', ['wrangler', ...args], { ...o, env: { WRANGLER_HIDE_BANNER: 'true', WRANGLER_SEND_METRICS: 'false', ...(state.accountId ? { CLOUDFLARE_ACCOUNT_ID: state.accountId } : {}), ...o.env } });
const jsonOf = (s) => { try { return JSON.parse(s.slice(s.indexOf('{'), s.lastIndexOf('}') + 1)); } catch { return null; } };
const tail = (s, n = 30) => s.trim().split(/\r?\n/).slice(-n).join('\n');
const clean = (s) => s.replace(/\x1b\[[0-9;]*m/g, '');

export function openUrl(url) {
  if (process.env.KIT_NO_OPEN) return;
  const [cmd, args] = isWin ? ['rundll32', ['url.dll,FileProtocolHandler', url]] : process.platform === 'darwin' ? ['open', [url]] : ['xdg-open', [url]];
  spawn(cmd, args, { stdio: 'ignore', detached: true }).on('error', () => {}).unref();
}

// ---------- 準備工具 ----------
let toolsReady = false;
export async function tools(force = false) {
  if (toolsReady && !force) return;
  if (force || !existsSync(P('node_modules', 'wrangler'))) {
    say('正在下載需要的工具');
    const r = await run('npm', ['install', '--no-audit', '--no-fund', '--loglevel=error']);
    if (r.code) throw new Stop('工具下載失敗。請確認網路連線（學校網路有時會擋），再按「再試一次」。', tail(r.out));
  }
  toolsReady = true;
}

// ---------- Cloudflare 登入 ----------
let loginUrl = '';
export const getLoginUrl = () => loginUrl;
export async function whoami() { return jsonOf((await wrangler(['whoami', '--json'])).out) || {}; }
export function useAccounts(me) {
  const accs = (me.accounts || []).map((a) => ({ id: a.id, name: a.name }));
  if (accs.length === 1 && state.accountId !== accs[0].id) save({ accountId: accs[0].id });
  if (accs.length && !accs.some((a) => a.id === state.accountId)) save({ accountId: accs[0].id, picked: false });
  return accs;
}
export async function login() {
  loginUrl = '';
  const r = await wrangler(['login'], { onData: (out) => { const m = out.match(/https:\/\/dash\.cloudflare\.com\/oauth2\/auth\S+/); if (m) loginUrl = m[0]; } });
  loginUrl = '';
  const me = await whoami();
  if (!me.loggedIn) throw new Stop('Cloudflare 的授權沒有完成。請再按一次按鈕，在打開的網頁按「Allow」。', tail(r.out));
  done('login');
  return useAccounts(me);
}
export async function logout() { await wrangler(['logout']); save({ accountId: '', picked: false }); }

// ---------- 免費網址（xxx.workers.dev） ----------
let token = '';
async function cfApi(path, init = {}) {
  token ||= (jsonOf((await wrangler(['auth', 'token', '--json'])).out) || {}).token;
  if (!token || !state.accountId) throw new Stop('讀不到你的 Cloudflare 帳號。請重新登入 Cloudflare 再試一次。');
  const base = process.env.KIT_CF_API || 'https://api.cloudflare.com/client/v4'; // KIT_CF_API 只給測試用
  const r = await fetch(`${base}/accounts/${state.accountId}${path}`, { ...init, headers: { authorization: 'Bearer ' + token, 'content-type': 'application/json' } });
  return r.json();
}
const hasErr = (j, code) => (j.errors || []).some((e) => e.code === code);
export async function subdomain() {
  if (state.subdomain) return state.subdomain;
  const cur = await cfApi('/workers/subdomain');
  if (cur.success && cur.result && cur.result.subdomain) { save({ subdomain: cur.result.subdomain }); return cur.result.subdomain; }
  return '';
}

const WORKER_RE = /^[a-z0-9][a-z0-9-]{0,40}$/;
const SUB_RE = /^[a-z0-9]([a-z0-9-]{0,61}[a-z0-9])?$/;
/** 網址：網站代號（必填）、免費網址名字（帳號第一次才需要）、自己的網域（選填） */
export async function setAddress({ worker, sub, domain }) {
  worker = String(worker || '').trim().toLowerCase();
  if (!WORKER_RE.test(worker)) throw new Stop('網站代號只能用小寫英文、數字和減號，而且要用英文或數字開頭。');
  domain = String(domain || '').trim().toLowerCase().replace(/^https?:\/\//, '').replace(/\/.*$/, '');
  if (domain && !/^[a-z0-9.-]+\.[a-z]{2,}$/.test(domain)) throw new Stop('網域的格式看起來不對，例如 board.myschool.tw。沒有自己的網域就留空。');
  if (!(await subdomain())) {
    sub = String(sub || '').trim().toLowerCase();
    if (!SUB_RE.test(sub)) throw new Stop('網址第二段只能用小寫英文、數字和減號，開頭和結尾不能是減號。');
    if (hasErr(await cfApi('/workers/subdomains/' + sub), 10031)) throw new Stop(`「${sub}」已經有人用了，請換一個。`);
    const put = await cfApi('/workers/subdomain', { method: 'PUT', body: JSON.stringify({ subdomain: sub }) });
    if (!put.success) throw new Stop(`「${sub}」沒辦法使用，請換一個。`, JSON.stringify(put.errors || put));
    save({ subdomain: (put.result && put.result.subdomain) || sub });
  }
  setWorkerConfig({ workerName: worker, domain });
  save({ worker, domain });
}

// ---------- 名字和樣子 ----------
const ICON_NAMES = ['favicon', 'apple-touch-icon', 'icon-192', 'icon-512', 'maskable-512'];
export function iconFile() {
  const v = loadApplied().iconVersion;
  const f = P('public', 'icons', `icon-192-${v}.png`);
  return existsSync(f) ? f : P('public', 'icons', 'icon-192-v1.png');
}
/** b: { name, enName, skin, icon: 'keep'|'auto'|'png', pngs: { 名稱: dataURL }, footer } */
export async function setLook(b) {
  const prev = loadApplied();
  const cfg = loadJson(CONFIG, {});
  const name = String(b.name || '').trim().slice(0, 30) || prev.name;
  let icon = prev.icon || { type: 'auto' };
  if (b.icon === 'auto') icon = { type: 'auto' };
  if (b.icon === 'png') {
    const dir = P('setup', 'my-icons'); mkdirSync(dir, { recursive: true });
    const hash = createHash('sha1');
    for (const n of ICON_NAMES) {
      const m = String((b.pngs || {})[n] || '').match(/^data:image\/png;base64,(.+)$/);
      if (!m) throw new Stop('圖示沒有做好，請重新選一次圖片。');
      const buf = Buffer.from(m[1], 'base64'); hash.update(buf);
      writeFileSync(join(dir, n + '.png'), buf);
    }
    icon = { type: 'png', id: hash.digest('hex').slice(0, 10) };
  }
  const f = b.footer || {};
  const footer = { show: !!f.show, badge: String(f.badge || '').slice(0, 40), emoji: String(f.emoji || '').slice(0, 8), copyright: String(f.copyright || '').slice(0, 60), motto: String(f.motto || '').slice(0, 60), link: /^https?:\/\//.test(f.link || '') ? String(f.link).slice(0, 300) : '' };
  const config = { ...cfg, name, enName: String(b.enName || '').trim().slice(0, 30), skin: SKINS[b.skin] ? b.skin : prev.skin, icon, footer };
  writeFileSync(CONFIG, JSON.stringify(config, null, 2) + '\n');
  await applyBrand(config, state.siteUrl || null, () => {});
  done('brand');
}

// ---------- 上線 ----------
async function deployOnce() {
  const out = P('setup', '.deploy-output.json');
  try { unlinkSync(out); } catch {}
  say('上傳中');
  const r = await wrangler(['deploy'], { env: { WRANGLER_OUTPUT_FILE_PATH: out } });
  if (r.code) {
    const t = clean(r.out);
    if (/not logged in|authenticat|Authentication error|code: 10000/i.test(t)) throw new Stop('Cloudflare 的登入過期了。請先重新登入，再試一次。', tail(t));
    if (/workers\.dev subdomain/i.test(t)) throw new Stop('你的 Cloudflare 帳號還沒有免費網址。請回到「網址」那一步再設定一次。', tail(t));
    if (/already|in use|custom domain|zone/i.test(t) && state.domain) throw new Stop(`自己的網域「${state.domain}」沒辦法使用。請確認它已經加到這個 Cloudflare 帳號，或回到「網址」把網域留空。`, tail(t));
    throw new Stop('上傳沒有成功。請按「再試一次」；還是不行的話，按「複製訊息去問 AI 助理」。', tail(t));
  }
  let url = '';
  for (const line of readText(out).split('\n')) {
    if (!line.trim()) continue;
    const j = jsonOf(line);
    if (j && j.type === 'deploy' && j.targets && j.targets.length) url = j.targets.find((t) => !t.includes('workers.dev')) || j.targets[0];
  }
  return url ? (url.startsWith('http') ? url : 'https://' + url).replace(/\/+$/, '') : '';
}
export async function deploy() {
  await tools();
  let url = await deployOnce();
  const dom = readWorkerConfig().domain;
  if (dom) url = 'https://' + dom;
  if (!url && state.subdomain) url = `https://${readWorkerConfig().workerName}.${state.subdomain}.workers.dev`;
  if (url && url !== state.siteUrl) {
    save({ siteUrl: url });
    await applyBrand(loadJson(CONFIG, {}), url, () => {});
    url = await deployOnce(); // 網址寫進網頁後再上傳一次
  }
  done('deploy');
  writeInfo();
}
/** 新網址第一次可能要等一下才打得開 */
export async function ready() {
  for (let i = 0; i < 20; i++) {
    try { const r = await fetch(state.siteUrl + '/api/config', { cache: 'no-store' }); if (r.ok) return true; } catch {}
    say('等網站準備好');
    await new Promise((r) => setTimeout(r, 3000));
  }
  return false;
}

async function putSecret(name, value) {
  const r = await wrangler(['secret', 'put', name], { input: value + '\n' });
  if (r.code) throw new Stop('設定沒有存進 Cloudflare。請按「再試一次」。', tail(clean(r.out)));
}

// ---------- Google 登入（必要：老師用 Google 帳號登入才能建立看板） ----------
const clientIdOk = (s) => /^\d+-[a-z0-9]+\.apps\.googleusercontent\.com$/.test(s);
const emailOk = (e) => /^[^\s@,]+@[^\s@,]+\.[^\s@,]+$/.test(e);
/** b: { file: Google 下載的 JSON 文字（或 clientId 手動貼）, email: 最高管理者 } */
export async function setGoogle(b) {
  let id = String(b.clientId || '').trim(), secret = '';
  if (b.file) {
    const j = jsonOf(String(b.file)) || {};
    const w = j.web || j.installed || {};
    id = w.client_id || ''; secret = w.client_secret || '';
    if (!clientIdOk(id)) throw new Stop('這個檔案不是 Google 用戶端的檔案。請選檔名開頭是 client_secret 的那個 JSON 檔。');
  } else if (!clientIdOk(id)) throw new Stop('用戶端 ID 的格式不對。它應該是「一串數字-一串英數字.apps.googleusercontent.com」。');
  const emails = String(b.email || '').replace(/\s/g, '').toLowerCase();
  if (!emails.split(',').every(emailOk)) throw new Stop('Gmail 的格式不對，請再檢查一次。');
  await tools();
  say('正在存進 Cloudflare');
  await putSecret('ADMIN_EMAILS', emails);
  done('admin');
  if (secret) { await putSecret('GOOGLE_CLIENT_SECRET', secret); save({ hasSecret: true }); }
  setWorkerConfig({ googleClientId: id });
  await deploy();
  done('google');
}
export async function setAdmin(b) {
  const emails = String(b.email || '').replace(/\s/g, '').toLowerCase();
  if (!emails.split(',').every(emailOk)) throw new Stop('Gmail 的格式不對，請再檢查一次。');
  await tools();
  await putSecret('ADMIN_EMAILS', emails);
  done('admin');
}
/** 雲端硬碟：只是記錄使用者的選擇（真正連接要在網站的管理後台按） */
export function setDrive(b) { done('drive', b.skip ? 'skip' : true); writeInfo(); }

// ---------- 更新到新版／找回設定（交給文字版在背景跑） ----------
const kitVersion = (dir) => loadJson(join(dir, 'package.json'), {}).kitBuilt || '';
export const verText = (v) => (v ? v.replace(/^(\d{4})-(\d\d)-(\d\d).*$/, '$1/$2/$3') + ' 版' : '舊版');
const isBlank = (a) => !a || !a.siteUrl || a.siteUrl === PLACEHOLDER;
function isInstalled(dir) {
  if (!dir || !existsSync(join(dir, 'setup', 'setup.mjs'))) return false;
  const s = loadJson(join(dir, 'setup', 'state.json'), null);
  return !!(s && s.done && s.done.deploy);
}
function findOldInstall() {
  let d = dirname(ROOT);
  for (let i = 0; i < 4; i++) { if (resolve(d) !== resolve(ROOT) && isInstalled(d)) return d; const p = dirname(d); if (p === d) break; d = p; }
  return '';
}
function describe(dir) {
  const s = loadJson(join(dir, 'setup', 'state.json'), {});
  const a = loadJson(join(dir, 'setup', 'applied.json'), {});
  const c = loadJson(join(dir, 'site.config.json'), {});
  return { dir, name: (!isBlank(a) && a.name) || c.name || '你的白板網站', siteUrl: s.siteUrl || '', version: verText(kitVersion(dir)) };
}
let other = null; // 使用者手動指定的舊資料夾
export function pickOld(b) {
  const dir = String(b.dir || '').trim().replace(/^["']|["']$/g, '');
  if (!isInstalled(dir)) throw new Stop('這個資料夾裡找不到之前的安裝紀錄。請確認是你當初雙擊「開始安裝」的那個資料夾。');
  other = dir;
  return { old: describe(dir) };
}
function newestZip() {
  const zips = readdirSync(ROOT).filter((n) => /\.zip$/i.test(n)).map((n) => ({ n, t: statSync(P(n)).mtimeMs })).sort((a, b) => b.t - a.t);
  return zips[0] ? zips[0].n : '';
}
const zipKey = (n) => (n ? `${n}|${statSync(P(n)).mtimeMs}` : '');
let lastZip = null;
/** 看看資料夾裡的新版安裝包是哪一版 */
export async function zipInfo() {
  const n = newestZip();
  if (!n) throw new Stop('這個資料夾裡找不到新版安裝包（.zip 檔）。請先把下載的 ZIP 檔放進這個資料夾，再按一次。');
  const tmp = mkdtempSync(join(tmpdir(), 'board-update-'));
  const zip = P(n);
  say('正在打開安裝包');
  const r = isWin
    ? await run('powershell', ['-NoProfile', '-Command', `"Expand-Archive -LiteralPath '${zip.replace(/'/g, "''")}' -DestinationPath '${tmp.replace(/'/g, "''")}' -Force"`])
    : await run('ditto', ['-x', '-k', `"${zip}"`, `"${tmp}"`]);
  const cand = [tmp, ...readdirSync(tmp).map((x) => join(tmp, x))].find((d) => existsSync(join(d, 'setup', 'setup.mjs')) && existsSync(join(d, 'wrangler.jsonc')));
  if (r.code || !cand) throw new Stop('這個 ZIP 打不開，或不是白板網站的安裝包。請重新下載一次再試。', tail(r.out));
  lastZip = { name: n, dir: cand };
  const cur = kitVersion(ROOT), nv = kitVersion(cand);
  return { zip: n, from: verText(cur), to: verText(nv), newer: !cur || !nv || nv > cur };
}
/** 背景執行文字版的更新流程，把它印出的訊息當成進度 */
async function runText(args, cwd) {
  await tools();
  const me = await whoami();
  if (!me.loggedIn) throw new Stop('Cloudflare 的登入過期了。請先重新登入，再試一次。');
  useAccounts(me);
  const r = await run(`"${process.execPath}"`, args.map((a) => (/[\s"]/.test(a) ? `"${a}"` : a)), {
    cwd, env: { KIT_NONINTERACTIVE: '1', ...(state.accountId ? { CLOUDFLARE_ACCOUNT_ID: state.accountId } : {}) },
    onData: (out) => { const l = clean(out).trim().split(/\r?\n/).filter((x) => x.trim()).pop(); if (l) say(l.replace(/^\s*[✔!]\s*/, '').trim()); },
  });
  const t = clean(r.out);
  if (r.code) throw new Stop((t.match(/發生錯誤：(.+)/) || [])[1] || '更新沒有完成。舊版檔案都還在「舊版備份」資料夾裡，網站也還是舊版，可以放心。', tail(t));
  if (resolve(cwd) === resolve(ROOT) || args.includes(ROOT)) Object.assign(state, loadJson(STATE, state)); // 文字版改過進度檔，重新讀進來
  return { backup: (t.match(/「(舊版備份-[\d-]+)」/) || [])[1] || '', log: tail(t, 12) };
}
/** 新版安裝包第一次打開：把舊網站更新到這一版 */
export async function upgradeOld() {
  const old = other || findOldInstall();
  if (!old) throw new Stop('找不到之前安裝的網站資料夾。');
  const r = await runText([P('setup', 'setup.mjs'), 'upgrade', '--from', old], ROOT);
  return { ...r, oldDir: old, siteUrl: loadJson(join(old, 'setup', 'state.json'), {}).siteUrl || '' };
}
/** 已安裝的資料夾：用放進來的新版 ZIP 更新 */
export async function updateFromZip() {
  if (!lastZip || !existsSync(lastZip.dir)) await zipInfo();
  const r = await runText([join(lastZip.dir, 'setup', 'setup.mjs'), 'upgrade', '--from', ROOT], lastZip.dir);
  save({ usedZip: zipKey(lastZip.name) }); // 用過的 ZIP 就不再提示「有新版」
  return r;
}
/** 新版檔案直接蓋掉了舊資料夾：找回設定、重新上線 */
export async function repair(b = {}) {
  // 用戶端 ID 被蓋掉時：先從網站本身讀回來；讀不到就請使用者在網頁上貼
  if (clientIdOk(String(b.clientId || '').trim())) setWorkerConfig({ googleClientId: String(b.clientId).trim() });
  if (state.done.google && !clientIdOk(readWorkerConfig().googleClientId)) {
    try { const id = (await (await fetch(state.siteUrl + '/api/config')).json()).googleClientId || ''; if (clientIdOk(id)) setWorkerConfig({ googleClientId: id }); } catch {}
    if (!clientIdOk(readWorkerConfig().googleClientId)) throw new Stop('找不到你設定過的 Google 用戶端 ID，請貼在下面。', '', 'clientId');
  }
  return runText([P('setup', 'setup.mjs'), 'repair'], ROOT);
}

// ---------- 目前狀態 ----------
export function status() {
  const a = loadApplied();
  const wc = readWorkerConfig();
  const nothing = !Object.keys(state.done).length;
  const old = nothing ? (other || findOldInstall()) : '';
  return {
    done: state.done,
    siteUrl: state.siteUrl || '',
    authDomain: authDomain(state.siteUrl),
    subdomain: state.subdomain || '',
    accountId: state.accountId || '',
    picked: !!state.picked,
    look: { name: a.name, enName: a.enName, skin: a.skin, icon: (a.icon || {}).type || 'auto', footer: a.footer || { show: false } },
    worker: { name: wc.workerName === 'my-board' && !state.worker ? '' : wc.workerName, domain: wc.domain, google: !!wc.googleClientId },
    hasSecret: !!state.hasSecret,
    version: verText(kitVersion(ROOT)),
    zip: state.done.deploy && newestZip() && zipKey(newestZip()) !== state.usedZip ? newestZip() : '',
    old: old ? describe(old) : null,
    repair: !!(state.done.deploy && isBlank(a)),
  };
}

export function writeInfo() {
  const wc = readWorkerConfig(); const a = loadApplied();
  if (!state.siteUrl) return;
  const text = [
    `網站名稱：${a.enName ? a.name + ' ' + a.enName : a.name}`,
    `網址：${state.siteUrl}`,
    `管理後台：${state.siteUrl}/admin`,
    `使用說明：${state.siteUrl}/guide/`,
    `Cloudflare 上的名稱：${wc.workerName}`,
    `Google 登入：${wc.googleClientId ? '已設定' : '尚未設定'}`,
    `Google 雲端硬碟：${state.done.drive === true ? '已選擇使用（記得在管理後台按「連接」）' : '未設定'}`,
    '',
    '以後要改名稱／圖示／頁尾：再雙擊「開始安裝」，選「改名字、顏色、圖示、頁尾」。',
    '有新版安裝包時：把新版 ZIP 放進這個資料夾，再雙擊「開始安裝」，選「更新到新版」。',
  ].join('\n');
  writeFileSync(P('我的網站資訊.txt'), text + '\n');
}
