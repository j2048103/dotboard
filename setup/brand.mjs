// 套用網站名稱、配色、圖示、頁尾、網址到所有檔案（可重複執行：會記住上一次的值再替換）
import { readFileSync, writeFileSync, existsSync, readdirSync, statSync } from 'node:fs';
import { join, dirname, extname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { makeIcons } from './icons.mjs';

export const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
const P = (...a) => join(ROOT, ...a);
const APPLIED = P('setup', 'applied.json');

export const SKINS = {
  violet: { name: '紫羅蘭', colors: ['#4f46e5', '#9333ea', '#db2777'], bg: '#eef2ff' },
  ocean: { name: '海洋藍', colors: ['#1d4ed8', '#2563eb', '#0ea5e9'], bg: '#eff6ff' },
  sunset: { name: '夕陽橘', colors: ['#c2410c', '#ea580c', '#f59e0b'], bg: '#fff7ed' },
  sakura: { name: '櫻花粉', colors: ['#be185d', '#db2777', '#f472b6'], bg: '#fdf2f8' },
  berry: { name: '番茄紅', colors: ['#b91c1c', '#dc2626', '#f97316'], bg: '#fef2f2' },
  forest: { name: '森林綠', colors: ['#166534', '#15803d', '#65a30d'], bg: '#f0fdf4' },
  ink: { name: '墨色簡約', colors: ['#1f2937', '#374151', '#6b7280'], bg: '#f3f4f6' },
};

const read = (f) => readFileSync(f, 'utf8');
const write = (f, s) => writeFileSync(f, s, 'utf8');
const esc = (s) => String(s ?? '').replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
const jsStr = (s) => JSON.stringify(String(s ?? ''));

function walk(dir, exts, out = []) {
  for (const n of readdirSync(dir)) {
    const f = join(dir, n);
    if (statSync(f).isDirectory()) { if (!['vendor', 'img', 'icons', 'art'].includes(n)) walk(f, exts, out); }
    else if (exts.includes(extname(n))) out.push(f);
  }
  return out;
}

export function loadApplied() {
  return JSON.parse(read(APPLIED));
}

const fullName = (c) => (c.enName ? `${c.name} ${c.enName}` : c.name);

function footerHtml(f, inline) {
  if (!f || !f.show) return '';
  const line = [f.copyright, f.motto].filter(Boolean).map(esc);
  const badgeInner = `${f.emoji ? `<span class="bear-wave">${esc(f.emoji)}</span>` : ''}<span>${esc(f.badge)}</span>`;
  if (inline) {
    const style = 'display:inline-flex;gap:6px;align-items:center;background:#fff;border:2px solid #c7d2fe;color:#4338ca;font-weight:900;padding:6px 16px;border-radius:999px;box-shadow:0 3px 0 #c7d2fe;margin-bottom:8px;text-decoration:none';
    const tag = f.link ? `a href="${esc(f.link)}" target="_blank" rel="noopener"` : 'div';
    return `<footer style="text-align:center;margin:40px 0 20px;color:#64748b;font-size:13px">${f.badge ? `<${tag} style="${style}">${f.emoji ? esc(f.emoji) + ' ' : ''}${esc(f.badge)}</${tag.split(' ')[0]}>` : ''}${line.length ? `<div>${line.join('｜')}</div>` : ''}</footer>`;
  }
  const tag = f.link ? `a class="site-badge" href="${esc(f.link)}" target="_blank" rel="noopener"` : 'div class="site-badge"';
  return `  <div class="site-footer">\n${f.badge ? `    <div><${tag}>${badgeInner}</${tag.split(' ')[0]}></div>\n` : ''}${line.length ? `    <div class="site-copyright">${line.map((t, i) => (i ? `<span class="site-sep">|</span><span>${t}</span>` : `<span>${t}</span>`)).join('')}</div>\n` : ''}  </div>\n`;
}

/**
 * config: { name, enName, skin, icon:{type,image,text}, footer:{show,emoji,badge,link,copyright,motto} }
 * siteUrl: 網站網址（還不知道時給 null，沿用上一次）
 */
export async function applyBrand(config, siteUrl = null, log = console.log, { keepIcon = false } = {}) {
  const prev = loadApplied();
  const c = { ...prev, ...config, footer: { ...(prev.footer || {}), ...(config.footer || {}) } };
  c.name = (c.name || '').trim() || prev.name;
  c.enName = (c.enName ?? '').trim();
  if (!SKINS[c.skin]) c.skin = 'violet';
  const url = (siteUrl || prev.siteUrl).replace(/\/+$/, '');
  const skin = SKINS[c.skin];

  // 1) 名稱與網址：public 底下所有文字檔＋ drive.js
  const files = [...walk(P('public'), ['.html', '.js', '.css', '.webmanifest']), P('src', 'drive.js')];
  const pairs = [];
  if (fullName(prev) !== fullName(c)) pairs.push([fullName(prev), fullName(c)]);
  if (prev.name !== c.name) pairs.push([prev.name, c.name]);
  if (prev.siteUrl !== url) pairs.push([prev.siteUrl, url], [prev.siteUrl.replace(/^https?:\/\//, ''), url.replace(/^https?:\/\//, '')]);
  let changed = 0;
  for (const f of files) {
    let s = read(f); const o = s;
    for (const [a, b] of pairs) if (a) s = s.split(a).join(b);
    if (prev.enName !== c.enName) s = s.split(`h('span', '${prev.enName}')`).join(`h('span', '${c.enName}')`).split(`<span>${prev.enName}</span>`).join(c.enName ? `<span>${c.enName}</span>` : '');
    s = s.replace(/<meta name="author" content="[^"]*">/, `<meta name="author" content="${esc(c.footer.show && c.footer.badge ? c.footer.badge : c.name)}">`);
    if (s !== o) { write(f, s); changed++; }
  }

  // 2) 頁尾：site.js（主程式）＋說明頁／隱私權／服務條款的靜態頁尾
  write(P('public', 'js', 'site.js'), `// 網站品牌與頁尾設定（安裝精靈會依你的回答自動改寫這個檔）\nexport const SITE = ${JSON.stringify({ footer: c.footer }, null, 2)};\n`);
  for (const [f, inline] of [[P('public', 'guide', 'index.html'), false], [P('public', 'privacy', 'index.html'), true], [P('public', 'terms', 'index.html'), true]]) {
    if (!existsSync(f)) continue;
    const s = read(f);
    write(f, s.replace(/<!--site-footer-->[\s\S]*?<!--\/site-footer-->/, `<!--site-footer-->${inline ? '' : '\n'}${footerHtml(c.footer, inline)}<!--/site-footer-->`));
  }

  // 3) 預設配色
  const sk = P('public', 'js', 'skin.js');
  write(sk, read(sk).replace(/const DEFAULT_SKIN = '[a-z]+';/, `const DEFAULT_SKIN = '${c.skin}';`));
  for (const f of [P('public', 'index.html'), P('public', 'guide', 'index.html')]) {
    write(f, read(f).replace(/\(localStorage\.getItem\('db_skin'\)\|\|'[a-z]+'\)/, `(localStorage.getItem('db_skin')||'${c.skin}')`)
      .replace(/<meta name="theme-color" content="[^"]*">/, `<meta name="theme-color" content="${skin.colors[0]}">`));
  }
  const mf = P('public', 'manifest.webmanifest');
  const m = JSON.parse(read(mf));
  m.name = fullName(c); m.short_name = c.name; m.author = c.footer.show && c.footer.badge ? c.footer.badge : c.name;
  m.theme_color = skin.colors[0]; m.background_color = skin.bg;

  // 4) 圖示（每次換新檔名，手機才會更新）
  const iconKey = JSON.stringify([c.icon, c.skin]);
  let iconVersion = prev.iconVersion;
  if (keepIcon) c.icon = prev.icon || c.icon; // 更新到新版時沿用原本的圖示檔，不重新產生
  else if (iconKey !== prev.iconKey) {
    iconVersion = 's' + (parseInt(String(prev.iconVersion).replace(/\D/g, '') || '0', 10) + 1);
    const used = await makeIcons({ ...c.icon, colors: skin.colors, version: iconVersion, outDir: P('public', 'icons') }, log);
    c.icon = { ...c.icon, type: used };
    for (const f of [...walk(P('public'), ['.html', '.js', '.webmanifest'])]) {
      const s = read(f); const n = s.replace(/(\/icons\/[a-z0-9-]+?-)(v\d+|s\d+)(\.png)/g, `$1${iconVersion}$3`);
      if (n !== s) write(f, n);
    }
    m.icons = m.icons.map((i) => ({ ...i, src: i.src.replace(/-(v\d+|s\d+)\.png/, `-${iconVersion}.png`) }));
  }
  write(mf, JSON.stringify(m, null, 2) + '\n');

  // 5) 版本號 +1（讓已開啟的網頁與手機主畫面拿到新版）
  const sw = P('public', 'sw.js');
  let s = read(sw).replace(/CACHE_NAME = '([a-z0-9-]+)-v(\d+)'/, (_, a, n) => `CACHE_NAME = '${a}-v${+n + 1}'`);
  s = s.replace(/\?v=(\d+)/g, (_, n) => `?v=${+n + 1}`); write(sw, s);
  const ix = P('public', 'index.html'); write(ix, read(ix).replace(/\?v=(\d+)/g, (_, n) => `?v=${+n + 1}`));

  const applied = { name: c.name, enName: c.enName, skin: c.skin, icon: c.icon, iconKey: keepIcon ? prev.iconKey : iconKey, iconVersion, footer: c.footer, siteUrl: url };
  write(APPLIED, JSON.stringify(applied, null, 2) + '\n');
  log(`  已套用：名稱「${fullName(c)}」、配色「${skin.name}」、圖示 ${iconVersion}、網址 ${url}（更新 ${changed} 個檔案）`);
  return applied;
}

export function setWorkerConfig({ workerName, googleClientId, domain } = {}) {
  const f = P('wrangler.jsonc');
  let s = read(f);
  if (workerName) s = s.replace(/"name": "[^"]*"/, `"name": ${jsStr(workerName)}`);
  if (googleClientId !== undefined) s = s.replace(/"GOOGLE_CLIENT_ID": "[^"]*"/, `"GOOGLE_CLIENT_ID": ${jsStr(googleClientId)}`);
  if (domain !== undefined) {
    s = s.replace(/\n\s*"routes": \[[^\]]*\],?/, '');
    if (domain) s = s.replace(/("observability")/, `"routes": [{ "pattern": ${jsStr(domain)}, "custom_domain": true }],\n  $1`);
  }
  write(f, s);
}

// Google 品牌頁「已授權網域」要填的主網域：board.myschool.tw → myschool.tw、my-board.wang.workers.dev → wang.workers.dev
export function authDomain(siteUrl) {
  let host = '';
  try { host = new URL(siteUrl).hostname; } catch { return ''; }
  const parts = host.split('.');
  const three = host.endsWith('.workers.dev') || /\.(com|edu|org|net|gov|idv|co|ac|k12|sch)\.[a-z]{2}$/.test(host);
  return parts.slice(three ? -3 : -2).join('.');
}
export function readWorkerConfig(root = ROOT) {
  const f = join(root, 'wrangler.jsonc');
  const s = existsSync(f) ? read(f) : '';
  return {
    workerName: (s.match(/"name": "([^"]*)"/) || [])[1] || '',
    googleClientId: (s.match(/"GOOGLE_CLIENT_ID": "([^"]*)"/) || [])[1] || '',
    domain: (s.match(/"pattern": "([^"]*)"/) || [])[1] || '',
  };
}

// 更新到新版：把舊網站的圖示檔搬過來，並把網頁裡的圖示檔名換成舊網站用的版本（不重新產生，自己上傳的圖片也保得住）
export function adoptIcons(fromRoot, version) {
  const src = join(fromRoot, 'public', 'icons'), dst = P('public', 'icons');
  if (!existsSync(src)) return false;
  const files = readdirSync(src).filter((n) => n.endsWith(`-${version}.png`));
  if (!files.length) return false;
  for (const n of files) if (join(src, n) !== join(dst, n)) writeFileSync(join(dst, n), readFileSync(join(src, n)));
  for (const f of walk(P('public'), ['.html', '.js', '.webmanifest'])) {
    const s = read(f); const n = s.replace(/(\/icons\/[a-z0-9-]+?-)(v\d+|s\d+)(\.png)/g, `$1${version}$3`);
    if (n !== s) write(f, n);
  }
  return true;
}
