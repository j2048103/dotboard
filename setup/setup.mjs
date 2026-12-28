#!/usr/bin/env node
// 安裝精靈：一步一步把白板網站架到你自己的 Cloudflare 帳號上
//
//   node setup/setup.mjs              互動式安裝（中途關掉，下次會從斷掉的地方繼續）
//   node setup/setup.mjs look         用問答方式修改名稱／配色／圖示／頁尾
//   node setup/setup.mjs brand        依 site.config.json 套用名稱／配色／圖示／頁尾
//   node setup/setup.mjs login        登入 Cloudflare
//   node setup/setup.mjs deploy       上線（或更新）；加 --subdomain 名字 可先指定免費網址名字（帳號第一次上線才需要）
//   node setup/setup.mjs google --client-id <ID>   設定 Google 登入並重新上線
//   node setup/setup.mjs admin --email a@gmail.com  設定最高管理者
//   node setup/setup.mjs drive        設定 Google 雲端硬碟（會請你輸入用戶端密碼）
//   node setup/setup.mjs status       看目前進度
//   node setup/setup.mjs update       更新到新版（先把新版安裝包 ZIP 放進這個資料夾）
//   node setup/setup.mjs upgrade --from <舊資料夾>   由新版安裝包執行：把舊網站更新到這一版
//   node setup/setup.mjs repair       新版檔案蓋掉舊資料夾後，找回設定並重新上線
//   （平常雙擊「開始安裝」打開的是網頁版：setup/web.mjs；這支是文字版，網頁打不開時用）
import { readFileSync, writeFileSync, existsSync, mkdirSync, unlinkSync, readdirSync, renameSync, statSync, cpSync, mkdtempSync } from 'node:fs';
import { join, dirname, resolve, relative, isAbsolute } from 'node:path';
import { tmpdir } from 'node:os';
import { spawn } from 'node:child_process';
import readline from 'node:readline';
import { ROOT, SKINS, applyBrand, loadApplied, setWorkerConfig, readWorkerConfig, adoptIcons, authDomain } from './brand.mjs';

const P = (...a) => join(ROOT, ...a);
const STATE = P('setup', 'state.json');
const CONFIG = P('site.config.json');
const isWin = process.platform === 'win32';

// ---------- 小工具 ----------
const C = { b: (s) => `\x1b[1m${s}\x1b[0m`, g: (s) => `\x1b[32m${s}\x1b[0m`, y: (s) => `\x1b[33m${s}\x1b[0m`, c: (s) => `\x1b[36m${s}\x1b[0m`, r: (s) => `\x1b[31m${s}\x1b[0m`, d: (s) => `\x1b[2m${s}\x1b[0m` };
const log = (...a) => console.log(...a);
const title = (n, total, t) => log(`\n${C.b(C.c(`━━ 第 ${n}/${total} 步：${t} ━━`))}`);
const ok = (t) => log(C.g('  ✔ ' + t));
const warn = (t) => log(C.y('  ! ' + t));

const loadJson = (f, d) => { try { return JSON.parse(readFileSync(f, 'utf8')); } catch { return d; } };
const state = loadJson(STATE, { done: {}, siteUrl: '' });
const saveState = () => writeFileSync(STATE, JSON.stringify(state, null, 2) + '\n');

let rl = null;
const rlx = () => (rl ||= readline.createInterface({ input: process.stdin, output: process.stdout }));
// 網頁版安裝精靈在背景呼叫這支程式時（KIT_NONINTERACTIVE=1），不能停下來問問題：直接說明卡在哪裡
const NONINTERACTIVE = !!process.env.KIT_NONINTERACTIVE;
const ask = (q, def = '') => NONINTERACTIVE ? (def ? Promise.resolve(def) : Promise.reject(new Error(`這一步需要你手動回答：「${q}」。請把這段訊息給 AI 助理，請它協助用文字版安裝精靈處理。`))) : new Promise((res) => rlx().question(`  ${q}${def ? C.d(`（直接按 Enter = ${def}）`) : ''}：`, (a) => res(a.trim() || def)));
const yes = async (q, def = true) => { const a = (await ask(`${q} ${def ? '[Y/n]' : '[y/N]'}`)).toLowerCase(); return a ? a.startsWith('y') || a === '是' || a === '好' : def; };
async function choose(q, opts, def = 0) {
  log(`  ${q}`);
  opts.forEach((o, i) => log(`    ${C.b(i + 1)}. ${o}`));
  for (;;) { const a = await ask('請輸入編號', String(def + 1)); const n = +a - 1; if (opts[n]) return n; warn('請輸入清單裡的編號'); }
}
function askHidden(q) {
  return new Promise((res) => {
    const r = rlx(); const orig = r._writeToOutput;
    r._writeToOutput = (s) => { if (s.includes(q)) orig.call(r, s); else orig.call(r, '*'); };
    r.question(`  ${q}：`, (a) => { r._writeToOutput = orig; log(''); res(a.trim()); });
  });
}
const pause = (t = '完成後按 Enter 繼續') => ask(C.y(t));

function run(cmd, args, { input, capture = false, env, onData } = {}) {
  // 子程式要直接跟使用者對話時，先把我們自己的輸入讀取關掉，不然鍵盤輸入會被這邊搶走，畫面看起來就像卡住。
  const interactive = input === undefined && !capture;
  if (interactive && rl) { rl.close(); rl = null; }
  return new Promise((res) => {
    const p = spawn([cmd, ...args].join(' '), { cwd: ROOT, shell: true, env: { ...process.env, ...env }, stdio: [input !== undefined ? 'pipe' : interactive ? 'inherit' : 'ignore', capture ? 'pipe' : 'inherit', capture ? 'pipe' : 'inherit'] });
    let out = '';
    if (capture) { const add = (d) => { out += d; if (onData) onData(out); }; p.stdout.on('data', add); p.stderr.on('data', add); }
    if (input !== undefined) { p.stdin.write(input); p.stdin.end(); }
    p.on('close', (code) => res({ code, out }));
    p.on('error', () => res({ code: 1, out }));
  });
}
// 關掉 Cloudflare 工具的英文廣告與使用統計提示；選定的帳戶直接告訴它，免得它用英文問
const wrangler = (args, o = {}) => run('npx', ['wrangler', ...args], { ...o, env: { WRANGLER_HIDE_BANNER: 'true', WRANGLER_SEND_METRICS: 'false', ...(state.accountId ? { CLOUDFLARE_ACCOUNT_ID: state.accountId } : {}), ...o.env } });
const jsonOf = (s) => { try { return JSON.parse(s.slice(s.indexOf('{'), s.lastIndexOf('}') + 1)); } catch { return null; } };
const tail = (s, n = 25) => s.trim().split(/\r?\n/).slice(-n).map((l) => '    ' + l).join('\n');
function openUrl(url) {
  const cmd = isWin ? `start "" "${url}"` : process.platform === 'darwin' ? `open "${url}"` : `xdg-open "${url}"`;
  spawn(cmd, { shell: true, stdio: 'ignore', detached: true }).unref();
}
const slug = (s) => String(s || '').toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 40);
const emailOk = (e) => /^[^\s@,]+@[^\s@,]+\.[^\s@,]+$/.test(e);
const clientIdOk = (s) => /^\d+-[a-z0-9]+\.apps\.googleusercontent\.com$/.test(s);

// ---------- 各步驟 ----------
async function stepTools(forceInstall = false) {
  const [major, minor] = process.versions.node.split('.').map(Number);
  if (major < 22 || (major === 22 && minor < 19)) {
    log(C.r(`  你電腦上的 Node.js 是 ${process.versions.node} 版，太舊了，Cloudflare 的工具需要 22.19 以上。`));
    if (isWin && (await yes('要現在自動更新 Node.js 嗎？（會跳出視窗請按「是」）'))) {
      await run('winget', ['install', '-e', '--id', 'OpenJS.NodeJS.LTS', '--accept-package-agreements', '--accept-source-agreements']);
      log(C.y('  更新完成後，請關掉這個黑色視窗，再雙擊一次「開始安裝」。'));
    } else log('  請到 https://nodejs.org 下載「LTS」版安裝，裝好後再執行一次安裝。');
    process.exit(1);
  }
  if (forceInstall || !existsSync(P('node_modules', 'wrangler'))) {
    log(forceInstall ? '  正在更新需要的工具（約 1 分鐘）…' : '  正在下載需要的工具（第一次約 1～3 分鐘）…');
    const r = await run('npm', ['install', '--no-audit', '--no-fund', '--loglevel=error']);
    if (r.code) { log(C.r('  下載失敗，請確認網路連線後再執行一次。')); process.exit(1); }
  }
  ok('工具準備好了');
}

async function stepBrand() {
  const prev = loadApplied();
  const cfg = loadJson(CONFIG, {});
  log('  先幫你的網站取名字、選樣子。之後隨時可以重新執行改掉。\n');
  const name = await ask('網站的中文名稱', cfg.name || prev.name);
  const enName = await ask('英文名稱（可留空，輸入 - 代表不要）', cfg.enName ?? prev.enName);
  const ids = Object.keys(SKINS);
  const si = await choose('網站主色調：', ids.map((k) => SKINS[k].name), Math.max(0, ids.indexOf(cfg.skin || prev.skin)));
  const ii = await choose('網站圖示（瀏覽器分頁、手機主畫面上看到的小圖）：', ['用內建的便利貼圖案（顏色跟著主色調）', '用我自己的圖片（PNG／JPG，最好是正方形）', '用一兩個字當圖示（例如名稱的第一個字）'], 0);
  const icon = { type: ['auto', 'image', 'text'][ii] };
  if (icon.type === 'image') icon.image = (await ask('圖片的位置（可以把圖片檔直接拖進這個視窗）')).replace(/^["']|["']$/g, '').replace(/\\ /g, ' ');
  if (icon.type === 'text') icon.text = await ask('要放哪一兩個字', [...name][0]);

  log('\n  網頁最下面可以放一個「個人標籤」頁尾，例如「王老師的教學實驗室」。');
  const f = cfg.footer || {};
  const show = await yes('要放個人標籤嗎？', f.show ?? true);
  const footer = { show };
  if (show) {
    footer.badge = await ask('標籤文字（例如：王老師的教學實驗室）', f.badge || `${name} 團隊`);
    footer.emoji = await ask('標籤前面的小圖案（一個表情符號，輸入 - 代表不要）', f.emoji || '✨');
    footer.copyright = await ask('版權文字', f.copyright || `© ${new Date().getFullYear()} ${footer.badge}`);
    footer.motto = await ask('一句話標語（可留空，輸入 - 代表不要）', f.motto || '-');
    footer.link = await ask('點標籤要連到哪個網址（可留空，輸入 - 代表不要）', f.link || '-');
    for (const k of ['emoji', 'motto', 'link']) if (footer[k] === '-') footer[k] = '';
  }
  const config = { ...cfg, name, enName: enName === '-' ? '' : enName, skin: ids[si], icon, footer };
  writeFileSync(CONFIG, JSON.stringify(config, null, 2) + '\n');
  await applyBrand(config, state.siteUrl || null, log);
  state.done.brand = true; saveState();
  ok('外觀設定好了');
}

async function whoami() { return jsonOf((await wrangler(['whoami', '--json'], { capture: true })).out) || {}; }
async function isLoggedIn() { return !!(await whoami()).loggedIn; }
async function stepLogin() {
  if (!(await isLoggedIn())) {
    log('  網站會免費放在 Cloudflare 上。還沒有帳號的話，等一下開啟的網頁可以先按「Sign up」免費註冊（用 Email 即可，不用信用卡）。');
    log('  登入後按「Allow（允許）」，看到「You have granted authorization」就可以回到這個視窗。');
    await pause('準備好了請按 Enter，會自動開啟瀏覽器');
    log(C.d('  等你在瀏覽器登入並按 Allow…'));
    let shown = false;
    await wrangler(['login'], { capture: true, onData: (out) => {
      const m = !shown && out.match(/https:\/\/dash\.cloudflare\.com\/oauth2\/auth\S+/);
      if (m && /\s/.test(out.slice(out.indexOf(m[0]) + m[0].length, out.indexOf(m[0]) + m[0].length + 1))) {
        shown = true; log(C.d('  如果瀏覽器沒有自動開啟，請把下面這串網址複製到瀏覽器打開：')); log('  ' + m[0]);
      }
    } });
    if (!(await isLoggedIn())) { log(C.r('  登入沒有完成，請再執行一次安裝。')); process.exit(1); }
    ok('Cloudflare 登入成功');
  } else ok('已經登入 Cloudflare');
  await pickAccount();
  state.done.login = true; saveState();
}
async function pickAccount() {
  const accs = (await whoami()).accounts || [];
  if (accs.some((a) => a.id === state.accountId)) return;
  if (accs.length === 1) state.accountId = accs[0].id;
  else if (accs.length > 1) state.accountId = accs[await choose('你的 Cloudflare 有好幾個帳戶，網站要放在哪一個？', accs.map((a) => a.name))].id;
  saveState();
}

// 第一次上線前，帳號要先有一個免費網址名字（xxx.workers.dev）。我們用中文先問好，Cloudflare 就不會用英文問。
async function cfApi(path, init = {}) {
  cfApi.token ||= (jsonOf((await wrangler(['auth', 'token', '--json'], { capture: true })).out) || {}).token;
  if (!cfApi.token || !state.accountId) throw new Error('no token');
  const r = await fetch(`https://api.cloudflare.com/client/v4/accounts/${state.accountId}${path}`, { ...init, headers: { authorization: 'Bearer ' + cfApi.token, 'content-type': 'application/json' } });
  return r.json();
}
const hasErr = (j, code) => (j.errors || []).some((e) => e.code === code);
async function ensureSubdomain() {
  if (state.subdomain) return true;
  try {
    if (!state.accountId) await pickAccount();
    const cur = await cfApi('/workers/subdomain');
    if (cur.success && cur.result && cur.result.subdomain) { state.subdomain = cur.result.subdomain; saveState(); return true; }
    if (!hasErr(cur, 10007)) return false;
    log('\n  你的 Cloudflare 帳號還沒有「免費網址」，要先幫它取一個英文名字。');
    log(`  網站網址會長這樣：${C.c(`https://${readWorkerConfig().workerName}.${C.b('名字')}.workers.dev`)}`);
    log(C.d('  這個名字整個 Cloudflare 帳號共用，取了之後不能改，建議用你的英文名字或學校簡稱，例如 wang-teacher。'));
    let pre = flag('--subdomain');
    for (;;) {
      const n = (pre || (await ask('免費網址的名字（小寫英文、數字、減號）'))).toLowerCase();
      if (pre) { pre = ''; log(`  使用指定的名字：${n}`); }
      if (!/^[a-z0-9]([a-z0-9-]{0,61}[a-z0-9])?$/.test(n)) { warn('只能用小寫英文、數字、減號，開頭和結尾不能是減號'); continue; }
      if (hasErr(await cfApi('/workers/subdomains/' + n), 10031)) { warn('這個名字已經有人用了，請換一個'); continue; }
      const put = await cfApi('/workers/subdomain', { method: 'PUT', body: JSON.stringify({ subdomain: n }) });
      if (put.success) { state.subdomain = (put.result && put.result.subdomain) || n; saveState(); ok(`免費網址名字取好了：${n}`); return true; }
      warn('這個名字沒辦法使用，請換一個再試');
    }
  } catch { return false; }
}

async function deploy() {
  const out = P('setup', '.deploy-output.json');
  try { unlinkSync(out); } catch {}
  let r;
  if (await ensureSubdomain()) {
    log(C.d('  上傳中，大約需要半分鐘…'));
    r = await wrangler(['deploy'], { capture: true, env: { WRANGLER_OUTPUT_FILE_PATH: out } });
    if (r.code) { log(C.r('  上傳沒有成功，Cloudflare 回覆的訊息如下（英文）：')); log(C.d(tail(r.out))); }
  } else {
    // 查不到帳號資訊時，改由 Cloudflare 工具自己問（英文），先給中文對照
    log(C.y('  等一下 Cloudflare 可能會用英文問你問題，請這樣回答：'));
    log('    Would you like to register a workers.dev subdomain now?  →  按 y 再按 Enter');
    log('    What would you like your workers.dev subdomain to be?    →  打一個小寫英文名字（例如 wang-teacher）再按 Enter');
    log('    Ok to proceed?                                           →  按 y 再按 Enter');
    r = await wrangler(['deploy'], { env: { WRANGLER_OUTPUT_FILE_PATH: out } });
  }
  if (r.code) return null;
  let url = '';
  try {
    for (const line of readFileSync(out, 'utf8').split('\n')) {
      if (!line.trim()) continue; const j = JSON.parse(line);
      if (j.type === 'deploy' && j.targets && j.targets.length) url = j.targets.find((t) => !t.includes('workers.dev')) || j.targets[0];
    }
  } catch {}
  return url ? (url.startsWith('http') ? url : 'https://' + url).replace(/\/+$/, '') : '';
}

async function stepDeploy(interactive = true) {
  const wc = readWorkerConfig();
  if (interactive && (!state.done.deploy || wc.workerName === 'my-board')) {
    const cfg = loadJson(CONFIG, {});
    let wn = await ask('網站的英文代號（只能用小寫英文、數字、減號，會變成網址的一部分）', wc.workerName !== 'my-board' ? wc.workerName : slug(cfg.enName) || 'my-board');
    while (!/^[a-z0-9][a-z0-9-]{0,40}$/.test(wn)) wn = await ask(C.y('格式不對，請只用小寫英文、數字、減號'), 'my-board');
    setWorkerConfig({ workerName: wn });
    if (await yes('你有沒有自己的網域，而且已經加到 Cloudflare？（大部分人沒有，直接按 Enter 就好，會用免費網址）', !!wc.domain && wc.domain !== '')) {
      const d = (await ask('要使用的網址（例如 board.myschool.tw）', wc.domain)).replace(/^https?:\/\//, '').replace(/\/.*$/, '');
      setWorkerConfig({ domain: d });
    } else setWorkerConfig({ domain: '' });
  }
  const url = await deploy();
  if (url === null) { log(C.r('  上線失敗。請把上面的訊息拍照或複製，問 AI 助理（Claude／ChatGPT）怎麼處理。')); process.exit(1); }
  let siteUrl = url;
  if (!siteUrl) siteUrl = await ask('請把上面顯示的網址（https://…workers.dev）貼上來');
  const dom = readWorkerConfig().domain;
  if (dom) siteUrl = 'https://' + dom;
  if (siteUrl && siteUrl !== state.siteUrl) {
    state.siteUrl = siteUrl; saveState();
    await applyBrand(loadJson(CONFIG, {}), siteUrl, log);
    await deploy(); // 網址寫進網頁後再上傳一次
  }
  state.done.deploy = true; saveState();
  ok(`網站上線了：${C.b(state.siteUrl)}`);
}

const GOOGLE_STEPS = (url) => `
  ${C.b('A. 建立專案')}　（會開啟 Google Cloud 主控台，用你的 Google 帳號登入）
     專案名稱隨意（例如「我的白板」）→ 按「建立」→ 右上角通知出現後，確認畫面左上角已切換到這個專案。

  ${C.b('B. 設定登入畫面（Google Auth Platform → 總覽 → 開始）')}
     1. 應用程式名稱：你的網站名稱；使用者支援電子郵件：選你自己的 Gmail → 下一步
     2. 目標對象：選「外部」→ 下一步
     3. 聯絡資訊：填你的 Gmail → 下一步 → 勾選同意 → 建立

  ${C.b('C. 建立用戶端（Google Auth Platform → 用戶端 → 建立用戶端）')}
     1. 應用程式類型：「網頁應用程式」
     2. 已授權的 JavaScript 來源 → 新增 URI：${C.c(url)}
     3. 已授權的重新導向 URI → 新增 URI：${C.c(url + '/api/drive/callback')}
     4. 按「建立」，畫面會顯示「用戶端 ID」（一長串，結尾是 .apps.googleusercontent.com）
        ${C.y('用戶端密碼也先複製起來，等一下設定雲端硬碟時會用到（請不要給別人看）')}

  ${C.b('D. 填網站網址（Google Auth Platform → 品牌）')}　沒填的話，下一步的發布按鈕可能是灰的
     1. 應用程式首頁：${C.c(url + '/')}
     2. 應用程式隱私權政策連結：${C.c(url + '/privacy/')}
     3. 應用程式服務條款連結：${C.c(url + '/terms/')}
     4. 已授權網域：沒有 ${C.c(authDomain(url))} 的話，按「新增網域」加上
     5. 不要上傳標誌（不然要送 Google 驗證）→ 按「儲存」

  ${C.b('E. 發布（Google Auth Platform → 目標對象 → 發布應用程式 → 確認）')}
     沒有發布的話，其他老師可能登入不了。
     按鈕還是灰的：先確認 D 的網址都儲存了。還是不行，可以在同一頁的「測試使用者」加入你和其他老師的 Gmail，
     先這樣使用（有連接雲端硬碟的話，大約每 7 天要重新連接一次，發布後就不用）。
`;

async function stepGoogle(clientIdArg) {
  let id = clientIdArg;
  if (!id) {
    log('  老師要用 Google 帳號登入才能建立看板（學生不用）。這一步要到 Google 網站按幾個按鈕，照著做就好，約 5 分鐘。');
    log(GOOGLE_STEPS(state.siteUrl));
    await pause('按 Enter 開啟 Google Cloud 主控台');
    openUrl('https://console.cloud.google.com/projectcreate');
    await pause('專案建立好後按 Enter，開啟登入畫面設定頁');
    openUrl('https://console.cloud.google.com/auth/overview');
    await pause('B 做完後按 Enter，開啟建立用戶端頁面');
    openUrl('https://console.cloud.google.com/auth/clients/create');
    for (;;) { id = await ask('請貼上「用戶端 ID」'); if (clientIdOk(id)) break; warn('看起來不像用戶端 ID（應該是「數字-一串英數字.apps.googleusercontent.com」），請再貼一次'); }
    await pause('接著做 D「填網站網址」，按 Enter 開啟品牌頁面');
    openUrl('https://console.cloud.google.com/auth/branding');
    await pause('D 儲存後，最後做 E「發布應用程式」，按 Enter 開啟目標對象頁面');
    openUrl('https://console.cloud.google.com/auth/audience');
    await pause('發布完成後按 Enter');
  } else if (!clientIdOk(id)) { log(C.r('  用戶端 ID 格式不對')); process.exit(1); }
  setWorkerConfig({ googleClientId: id });
  if (!(await deploy())) { /* deploy 回傳 '' 也算成功 */ }
  state.done.google = true; saveState();
  ok('Google 登入設定好了');
}

async function stepAdmin(emailArg) {
  let emails = emailArg || '';
  if (!emails) {
    log('  「最高管理者」可以進管理後台、把其他老師加進白名單。通常就是你自己。');
    for (;;) { emails = (await ask('你的 Gmail（多個用逗號分隔）')).replace(/\s/g, ''); if (emails.split(',').every(emailOk)) break; warn('Email 格式不對，請再輸入一次'); }
  }
  const r = await wrangler(['secret', 'put', 'ADMIN_EMAILS'], { input: emails + '\n', capture: true });
  if (r.code) { log(C.r('  設定失敗，Cloudflare 回覆的訊息如下（英文）：')); log(C.d(tail(r.out))); log('  請再執行一次安裝。'); process.exit(1); }
  state.done.admin = true; saveState();
  ok('最高管理者設定好了（這個 Email 只存在 Cloudflare 的加密設定裡，不會寫進檔案）');
}

async function stepDrive(interactive = true) {
  if (interactive) {
    log('  學生上傳的照片、錄音、影片預設存在 Cloudflare（免費 5 GB，單檔 10 MB）。');
    log('  也可以改存到你的 Google 雲端硬碟（單檔可到 50 MB，空間用你自己的）。');
    if (!(await yes('要設定 Google 雲端硬碟嗎？（之後也可以再設定）', false))) { state.done.drive = 'skip'; saveState(); return; }
    log(`\n  1. 先啟用 Google Drive API：等一下開啟的頁面按「啟用」（確認左上角是剛剛的專案）`);
    await pause('按 Enter 開啟');
    openUrl('https://console.cloud.google.com/apis/library/drive.googleapis.com');
    await pause('啟用好後按 Enter');
    log('  2. 到 Google Auth Platform → 用戶端 → 點你的用戶端，複製「用戶端密碼」');
    openUrl('https://console.cloud.google.com/auth/clients');
  }
  const secret = await askHidden('請貼上用戶端密碼（輸入時會顯示成 *）');
  if (!secret) { warn('沒有輸入，先跳過'); return; }
  const r = await wrangler(['secret', 'put', 'GOOGLE_CLIENT_SECRET'], { input: secret + '\n', capture: true });
  if (r.code) { log(C.r('  設定失敗，Cloudflare 回覆的訊息如下（英文）：')); log(C.d(tail(r.out))); log('  請再執行一次安裝，選「重新設定 Google 雲端硬碟」。'); return; }
  state.done.drive = true; saveState();
  ok('密碼已存進 Cloudflare 加密設定');
  log(`  最後一步：用你的 Gmail 登入 ${C.c(state.siteUrl + '/admin')} → 「儲存空間」→「連接 Google 雲端硬碟」。`);
  if (interactive && (await yes('現在開啟管理後台嗎？'))) openUrl(state.siteUrl + '/admin');
}

// ---------- 更新到新版 ----------
// 原則：只換程式和說明；網站名字、Google 登入、網域、外觀、安裝進度都沿用。舊檔案先搬進「舊版備份-日期」資料夾，不刪除。
const PLACEHOLDER = 'https://your-site.example';
const KEEP = new Set(['node_modules', '.wrangler', '.dev.vars', 'site.config.json', '我的網站資訊.txt']);
const KEEP_IN_SETUP = ['state.json', '.deploy-output.json', 'my-icons'];
const isBlank = (a) => !a || !a.siteUrl || a.siteUrl === PLACEHOLDER;
const kitVersion = (dir) => loadJson(join(dir, 'package.json'), {}).kitBuilt || '';
const verText = (v) => (v ? v.replace(/^(\d{4})-(\d\d)-(\d\d).*$/, '$1/$2/$3') + ' 版' : '舊版');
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
const readText = (f) => { try { return readFileSync(f, 'utf8'); } catch { return ''; } };
const maxNum = (s, re) => Math.max(0, ...[...s.matchAll(re)].map((m) => +m[1]));
const swNum = (dir) => maxNum(readText(join(dir, 'public', 'sw.js')), /CACHE_NAME = '[a-z0-9-]+-v(\d+)'/g);
const qvNum = (dir) => Math.max(maxNum(readText(join(dir, 'public', 'sw.js')), /\?v=(\d+)/g), maxNum(readText(join(dir, 'public', 'index.html')), /\?v=(\d+)/g));

// 讀出舊網站的設定（設定檔被蓋掉時，從進度檔、site.config.json、我的網站資訊.txt 和網站本身找回來）
async function readInstall(dir) {
  const st = loadJson(join(dir, 'setup', 'state.json'), { done: {} });
  const ap = loadJson(join(dir, 'setup', 'applied.json'), {});
  const cfg = loadJson(join(dir, 'site.config.json'), {});
  const info = readText(join(dir, '我的網站資訊.txt'));
  const siteUrl = (st.siteUrl || (isBlank(ap) ? '' : ap.siteUrl)).replace(/\/+$/, '');
  let brand, iconVersion, iconKey;
  if (!isBlank(ap)) {
    brand = { name: ap.name, enName: ap.enName, skin: ap.skin, icon: ap.icon, footer: ap.footer };
    iconVersion = ap.iconVersion; iconKey = ap.iconKey;
  } else {
    brand = { name: cfg.name, enName: cfg.enName ?? '', skin: cfg.skin, icon: cfg.icon || { type: 'auto' }, footer: cfg.footer || { show: false } };
    const icons = existsSync(join(dir, 'public', 'icons')) ? readdirSync(join(dir, 'public', 'icons')) : [];
    const n = maxNum(icons.join(' '), /icon-192-s(\d+)\.png/g);
    iconVersion = n ? 's' + n : ''; iconKey = JSON.stringify([brand.icon, brand.skin]);
    if (!brand.name) { const m = info.match(/網站名稱：(.+)/); if (m) brand.name = m[1].trim(); }
  }
  const wc = readWorkerConfig(dir);
  const host = siteUrl.replace(/^https?:\/\//, '').replace(/\/.*$/, '');
  const worker = { workerName: wc.workerName, googleClientId: wc.googleClientId, domain: wc.domain };
  if (isBlank(ap) || !worker.workerName) {
    const m = info.match(/Cloudflare 上的名稱：\s*([a-z0-9-]+)/);
    worker.workerName = m ? m[1] : host.endsWith('.workers.dev') ? host.split('.')[0] : worker.workerName;
    worker.domain = host && !host.endsWith('.workers.dev') ? host : '';
  }
  if (!worker.googleClientId && st.done.google && siteUrl) {
    try { worker.googleClientId = (await (await fetch(siteUrl + '/api/config')).json()).googleClientId || ''; } catch {}
  }
  return { st, brand, iconVersion, iconKey, siteUrl, worker, sw: swNum(dir), qv: qvNum(dir) };
}

// 把舊網站的設定套到這一份新程式上（ROOT）
async function applyInstall(from, o, bump = 1) {
  if (!o.siteUrl) throw new Error('找不到你網站的網址，請把這段訊息給 AI 助理協助處理');
  if (!o.worker.workerName) {
    log(C.y('  找不到網站在 Cloudflare 上的名稱。'));
    log(C.d('  可以到 Cloudflare 網站 → Workers 和 Pages 看到它（例如 my-class-board）。'));
    o.worker.workerName = await ask('網站在 Cloudflare 上的名稱');
  }
  if (o.st.done.google && !clientIdOk(o.worker.googleClientId || '')) {
    log(C.y('  找不到你設定過的 Google 用戶端 ID。'));
    for (;;) { const id = await ask('請到 Google Cloud 主控台 → Google Auth Platform → 用戶端，複製「用戶端 ID」貼上'); if (clientIdOk(id)) { o.worker.googleClientId = id; break; } warn('看起來不像用戶端 ID，請再貼一次'); }
  }
  // 版本號接在舊網站後面，手機和已開啟的網頁才會拿到新版
  const sw = P('public', 'sw.js'), ix = P('public', 'index.html');
  const cache = Math.max(o.sw, swNum(ROOT)) + bump - 1, qv = Math.max(o.qv, qvNum(ROOT)) + bump - 1;
  writeFileSync(sw, readText(sw).replace(/(CACHE_NAME = '[a-z0-9-]+-v)\d+'/, `$1${cache}'`).replace(/\?v=\d+/g, `?v=${qv}`));
  writeFileSync(ix, readText(ix).replace(/\?v=\d+/g, `?v=${qv}`));
  // 圖示沿用舊網站的檔案（找不到才重新產生）
  const keepIcon = !!o.iconVersion && adoptIcons(from, o.iconVersion);
  if (keepIcon) writeFileSync(P('setup', 'applied.json'), JSON.stringify({ ...loadApplied(), icon: o.brand.icon, iconKey: o.iconKey, iconVersion: o.iconVersion }, null, 2) + '\n');
  await applyBrand(o.brand, o.siteUrl, log, { keepIcon });
  setWorkerConfig(o.worker);
}

async function upgradeFrom(oldDir) {
  const OLD = resolve(String(oldDir || ''));
  if (!isInstalled(OLD)) { log(C.r(`  找不到之前安裝的網站：${OLD}`)); process.exit(1); }
  if (resolve(OLD) === resolve(ROOT)) return repairInPlace();
  log(`\n${C.b(C.c('━━ 更新到新版 ━━'))}`);
  log(`  舊網站資料夾：${OLD}`);
  log(`  版本：${verText(kitVersion(OLD))} → ${C.b(verText(kitVersion(ROOT)))}`);
  const o = await readInstall(OLD);
  log(`  網站：${o.brand.name}（${o.siteUrl}）`);
  log(C.d('  看板資料存在 Cloudflare，更新不會動到；網站名字、Google 登入、網域、外觀、安裝進度都會沿用。'));
  await applyInstall(OLD, o);
  ok('已把你的名稱、配色、圖示、頁尾、Google 登入設定套到新版');

  // 換掉程式和說明：舊檔案先搬到備份資料夾
  const d = new Date(), z = (n) => String(n).padStart(2, '0');
  const bkName = `舊版備份-${d.getFullYear()}${z(d.getMonth() + 1)}${z(d.getDate())}-${z(d.getHours())}${z(d.getMinutes())}`;
  const bk = join(OLD, bkName); mkdirSync(bk, { recursive: true });
  const rel = relative(OLD, ROOT);
  const insideOld = rel && !rel.startsWith('..') && !isAbsolute(rel) ? rel.split(/[\\/]/)[0] : '';
  const npmChanged = JSON.stringify(loadJson(join(OLD, 'package.json'), {}).devDependencies) !== JSON.stringify(loadJson(P('package.json'), {}).devDependencies);
  for (const n of readdirSync(ROOT)) {
    if (KEEP.has(n) || n.startsWith('舊版備份-') || /\.zip$/i.test(n)) continue;
    const src = P(n), dst = join(OLD, n);
    if (n === insideOld) continue;
    if (existsSync(dst)) {
      if (statSync(dst).isFile() && readText(dst) === readText(src)) continue; // 一樣就不用換（安裝檔正在執行時也不會被搬動）
      try { renameSync(dst, join(bk, n)); }
      catch { cpSync(dst, join(bk, n), { recursive: true }); } // 檔案被其他程式開著搬不動時，先複製一份備份再覆蓋
    }
    cpSync(src, dst, { recursive: true, force: true });
  }
  // 進度檔、自己的圖示一定要用舊資料夾原本的（新版資料夾裡的那份是新安裝包自己的，不能蓋過去）
  for (const f of KEEP_IN_SETUP) {
    const b = join(bk, 'setup', f), t = join(OLD, 'setup', f);
    if (existsSync(b)) cpSync(b, t, { recursive: true, force: true });
  }
  ok(`程式和說明已換成新版（舊檔案收在「${bkName}」資料夾）`);

  // 交給舊資料夾裡的新程式完成上線
  if (rl) { rl.close(); rl = null; }
  const args = [join(OLD, 'setup', 'setup.mjs'), 'finish-update', '--backup', bkName, ...(npmChanged ? ['--npm'] : [])];
  const code = await new Promise((res) => { const p = spawn(process.execPath, args, { cwd: OLD, stdio: 'inherit' }); p.on('close', res); p.on('error', () => res(1)); });
  if (code) process.exit(code);
  if (insideOld) log(C.d(`\n  這次解壓縮出來的新版資料夾（${ROOT}）已經用不到，可以丟到資源回收筒。之後請用舊的資料夾：${OLD}`));
}

async function repairInPlace() {
  const o = await readInstall(ROOT);
  log(`  網站：${o.brand.name || '（找不到名稱）'}（${o.siteUrl}）`);
  if (!o.brand.name) o.brand.name = await ask('網站的中文名稱');
  await applyInstall(ROOT, o, 10);
  ok('設定找回來了');
  return finishUpdate(true, '');
}

async function finishUpdate(npm, backup) {
  await stepTools(npm);
  if (!(await isLoggedIn())) await stepLogin(); else await pickAccount();
  const url = await deploy();
  if (url === null) { log(C.r('  上線失敗。請把上面的訊息拍照或複製，問 AI 助理（Claude／ChatGPT）怎麼處理。舊版檔案都還在備份資料夾裡。')); process.exit(1); }
  ok(`已更新到 ${verText(kitVersion(ROOT))}，網站重新上線了：${C.b(state.siteUrl)}`);
  if (backup) log(C.d(`  舊版檔案收在「${backup}」資料夾。確認新版網站正常後，可以把它丟到資源回收筒。`));
  log(C.d('  打開網站時如果還是舊畫面，重新整理一次就好（手機加到主畫面的圖示不受影響）。'));
  summary();
}

// 安裝過的資料夾裡選「更新到新版」：找這個資料夾裡最新的 ZIP，解壓縮到暫存資料夾，交給新版的安裝精靈處理
async function updateFromZip() {
  const zips = readdirSync(ROOT).filter((n) => /\.zip$/i.test(n)).map((n) => ({ n, t: statSync(P(n)).mtimeMs })).sort((a, b) => b.t - a.t);
  if (!zips.length) {
    warn('這個資料夾裡找不到新版安裝包（.zip 檔）。');
    log(`  請先把新版 ZIP 檔複製到這個資料夾：${C.b(ROOT)}，再執行一次安裝。`);
    return;
  }
  log(`  使用安裝包：${zips[0].n}`);
  const tmp = mkdtempSync(join(tmpdir(), 'board-update-'));
  const zip = P(zips[0].n);
  const r = isWin
    ? await run('powershell', ['-NoProfile', '-Command', `"Expand-Archive -LiteralPath '${zip.replace(/'/g, "''")}' -DestinationPath '${tmp.replace(/'/g, "''")}' -Force"`], { capture: true })
    : await run('ditto', ['-x', '-k', `"${zip}"`, `"${tmp}"`], { capture: true });
  const cand = [tmp, ...readdirSync(tmp).map((n) => join(tmp, n))].find((d) => existsSync(join(d, 'setup', 'setup.mjs')) && existsSync(join(d, 'wrangler.jsonc')));
  if (r.code || !cand) { log(C.r('  這個 ZIP 打不開，或不是白板網站的安裝包。請重新下載一次再試。')); return; }
  const cur = kitVersion(ROOT), nv = kitVersion(cand);
  log(`  版本：${verText(cur)} → ${C.b(verText(nv))}`);
  if (cur && nv && nv <= cur && !argv.includes('--yes') && !(await yes('這個安裝包沒有比目前的新，還是要更新嗎？', false))) return;
  if (rl) { rl.close(); rl = null; }
  const code = await new Promise((res) => { const p = spawn(process.execPath, [join(cand, 'setup', 'setup.mjs'), 'upgrade', '--from', ROOT], { cwd: cand, stdio: 'inherit' }); p.on('close', res); p.on('error', () => res(1)); });
  if (code) process.exit(code);
}

function summary() {
  const wc = readWorkerConfig(); const a = loadApplied();
  const text = [
    `網站名稱：${a.enName ? a.name + ' ' + a.enName : a.name}`,
    `網址：${state.siteUrl}`,
    `管理後台：${state.siteUrl}/admin`,
    `使用說明：${state.siteUrl}/guide/`,
    `Cloudflare 上的名稱：${wc.workerName}`,
    `Google 登入：${wc.googleClientId ? '已設定' : '尚未設定'}`,
    `Google 雲端硬碟：${state.done.drive === true ? '已設定密碼（記得在管理後台按「連接」）' : '未設定'}`,
    '',
    '以後要改名稱／圖示／頁尾：再執行一次安裝，選「修改外觀」。',
    '有新版安裝包時：把新版 ZIP 放進這個資料夾，執行安裝，選「更新到新版」。',
  ].join('\n');
  writeFileSync(P('我的網站資訊.txt'), text + '\n');
  log('\n' + C.g(C.b('🎉 全部完成！')) + '\n' + text.split('\n').map((l) => '  ' + l).join('\n'));
  log(C.d('\n  （這些資訊也存在「我的網站資訊.txt」）'));
}

// ---------- 主流程 ----------
const argv = process.argv.slice(2);
const flag = (n) => { const i = argv.indexOf(n); return i >= 0 ? argv[i + 1] : undefined; };
const cmd = argv[0] && !argv[0].startsWith('-') ? argv[0] : '';

async function main() {
  log(C.b(C.c('\n  ╭──────────────────────────────╮\n  │   互動白板網站　安裝精靈      │\n  ╰──────────────────────────────╯')));
  if (cmd === 'status') { log(JSON.stringify({ ...state, worker: readWorkerConfig(), brand: loadApplied() }, null, 2)); return; }
  if (cmd === 'brand') { const f = flag('--config') || CONFIG; await applyBrand(loadJson(f, {}), state.siteUrl || null, log); state.done.brand = true; saveState(); return; }
  if (cmd === 'look') { await stepTools(); await stepBrand(); if (state.done.deploy && (await yes('要現在重新上線，讓網站套用新外觀嗎？'))) { await deploy(); ok('已重新上線'); } return; }
  if (cmd === 'login') return stepLogin();
  if (cmd === 'deploy') { await stepTools(); return stepDeploy(!argv.includes('--yes')); }
  if (cmd === 'google') return stepGoogle(flag('--client-id'));
  if (cmd === 'admin') return stepAdmin(flag('--email'));
  if (cmd === 'drive') return stepDrive(false);
  if (cmd === 'update') return updateFromZip();
  if (cmd === 'upgrade') return upgradeFrom(flag('--from'));
  if (cmd === 'finish-update') return finishUpdate(argv.includes('--npm'), flag('--backup'));
  if (cmd === 'repair') return repairInPlace();

  // 新版檔案直接蓋掉舊資料夾時，設定檔會變回預設值：先幫忙找回來
  if (state.done.deploy && isBlank(loadApplied())) {
    log(C.y('\n  看起來新版安裝包的檔案直接蓋掉了這個資料夾，網站名稱與設定變回了預設值。'));
    log('  沒關係，網站上的資料都還在 Cloudflare。我會從舊的進度檔和你的網站把設定找回來，再重新上線。');
    if (await yes('現在幫你找回設定並更新到新版嗎？')) return repairInPlace();
  }
  // 從新版安裝包第一次執行：看看上層資料夾是不是已經裝過舊版
  if (!Object.keys(state.done).length) {
    let old = findOldInstall();
    if (old) {
      log(`\n  在這裡找到你之前安裝的網站：${C.b(old)}`);
      const n = await choose('要做什麼？', ['把舊網站更新到新版（建議，看板資料與設定都會保留）', '另外安裝一個全新的網站'], 0);
      if (n === 0) return upgradeFrom(old);
    } else {
      const n = await choose('這是第一次安裝嗎？', ['是，第一次安裝', '不是，我以前裝過，要更新到新版'], 0);
      if (n === 1) {
        for (;;) {
          old = (await ask('請把「舊的網站資料夾」拖進這個視窗（或貼上資料夾位置）')).replace(/^["']|["']$/g, '').replace(/\\ /g, ' ').trim();
          if (isInstalled(old)) return upgradeFrom(old);
          warn('這個資料夾裡找不到之前的安裝進度（setup 資料夾裡的 state.json）。請確認是你當初雙擊安裝的那個資料夾。');
        }
      }
    }
  }

  const total = 6;
  if (state.done.brand && state.done.deploy) {
    const n = await choose('你已經安裝過了，要做什麼？', ['繼續還沒完成的步驟', '修改外觀（名稱、配色、圖示、頁尾）後重新上線', '更新到新版（先把新版安裝包 ZIP 放進這個資料夾）', '重新上線（不換程式，只再上傳一次）', '重新設定 Google 雲端硬碟'], 0);
    if (n === 1) { await stepBrand(); await deploy(); return summary(); }
    if (n === 2) return updateFromZip();
    if (n === 3) { await stepTools(); await deploy(); ok('已重新上線'); return summary(); }
    if (n === 4) { await stepDrive(true); return summary(); }
  }
  title(1, total, '準備工具'); await stepTools();
  title(2, total, '網站名稱與外觀'); if (state.done.brand) ok('已完成（要修改請選「修改外觀」）'); else await stepBrand();
  title(3, total, '登入 Cloudflare'); await stepLogin();
  title(4, total, '讓網站上線'); if (state.done.deploy) ok(`已上線：${state.siteUrl}`); else await stepDeploy(true);
  title(5, total, '設定老師的 Google 登入'); if (state.done.google) ok('已完成'); else await stepGoogle();
  title(6, total, '設定管理者與儲存空間');
  if (!state.done.admin) await stepAdmin(); else ok('最高管理者已設定');
  if (!state.done.drive) await stepDrive(true);
  summary();
  if (await yes('現在開啟你的網站嗎？')) openUrl(state.siteUrl);
}

main().then(() => { rl && rl.close(); }).catch((e) => { log(C.r('\n  發生錯誤：' + e.message)); log('  請把這段訊息複製給 AI 助理（Claude／ChatGPT）協助處理。'); rl && rl.close(); process.exit(1); });
