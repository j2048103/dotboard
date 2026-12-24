// 課堂工具、分享、匯出、播放
import { h, modal, toast, copyText, download, colorFor, timeAgo, fmtDate, store } from './util.js';
import { md, plain } from './md.js';
import { errMsg } from './board.js';

// ---------- 分享 ----------
export function openShare(view) {
  const url = `${location.origin}/b/${view.ctx.boardId}`;
  const qrBox = h('div.qr');
  const draw = (text, size) => {
    qrBox.innerHTML = '';
    if (!window.qrcode) return;
    const qr = window.qrcode(0, 'M');
    qr.addData(text);
    qr.make();
    qrBox.innerHTML = qr.createSvgTag({ cellSize: size, margin: 2, scalable: true });
  };
  const ensureQr = () => new Promise((res) => {
    if (window.qrcode) return res();
    const s = h('script', { src: '/vendor/qrcode.js' });
    s.onload = res;
    document.head.append(s);
  });
  ensureQr().then(() => draw(url, 6));
  const b = view.board;
  const rows = [
    h('div.share-row', h('input.input', { value: url, readOnly: true, onclick: (e) => e.target.select() }), h('button.btn.primary', { onclick: () => copyText(url) }, '複製連結')),
    h('div.share-code', '看板代碼：', h('b', view.ctx.boardId)),
    b.hasPassword && view.sync.isAdmin ? h('p.small', '🔒 這個看板有密碼，請一併告訴參與者。') : null,
    h('div.share-qr', qrBox, h('div.qr-actions',
      h('button.btn.sm', { onclick: () => fullscreenQr(url, b.title) }, '⛶ 全螢幕顯示 QR'),
      h('button.btn.sm.ghost', { onclick: () => { const svg = qrBox.innerHTML; download(`${b.title}-QR.svg`, svg, 'image/svg+xml'); } }, '⬇ 下載 QR'),
    )),
    view.sync.isAdmin ? h('details.share-more',
      h('summary', '👥 分組連結（每組只看到自己的分區）'),
      h('p.small.muted', '把連結給各組，學生進入後只會看到並貼到該分區。適合分組討論。'),
      h('div.breakout-list', view.sections().length ? [...view.s.sections.values()].sort((a, b) => a.sort - b.sort).map((s) => {
        const u = `${url}?section=${s.id}`;
        return h('div.share-row', h('span.bo-name', s.title || '未命名分區'), h('input.input', { value: u, readOnly: true, onclick: (e) => e.target.select() }),
          h('button.btn.sm', { onclick: () => copyText(u) }, '複製'), h('button.btn.sm.ghost', { title: 'QR Code', onclick: () => fullscreenQr(u, `${b.title}－${s.title}`) }, 'QR'));
      }) : null)) : null,
    view.sync.isAdmin ? h('details.share-more',
      h('summary', '📥 繳交連結（只看得到自己的作品）'),
      h('p.small.muted', '學生透過這個連結只會看到自己的貼文，適合交作業、出場券。老師的畫面仍看得到全部。'),
      (() => { const u = `${url}?mode=submit`; return h('div.share-row', h('input.input', { value: u, readOnly: true, onclick: (e) => e.target.select() }), h('button.btn.sm', { onclick: () => copyText(u) }, '複製'), h('button.btn.sm.ghost', { onclick: () => fullscreenQr(u, b.title + '（繳交）') }, 'QR')); })()) : null,
    !view.sync.isAdmin ? null : h('details.share-more',
      h('summary', '嵌入到其他網站'),
      h('textarea.input.mono', { readOnly: true, rows: 3, value: `<iframe src="${url}" width="100%" height="600" style="border:0;border-radius:12px" allow="camera;microphone;clipboard-write"></iframe>`, onclick: (e) => e.target.select() }),
    ),
  ];
  if (view.sync.isAdmin && view.ctx.key) {
    const adminUrl = `${url}#k=${view.ctx.key}`;
    rows.push(h('details.share-more.admin',
      h('summary', '🔑 管理連結（只給共同管理者）'),
      h('p.small.warn-text', '擁有這個連結的人可以修改所有設定與刪除貼文，請小心保管。也可用它在其他裝置管理這個看板。'),
      h('div.share-row', h('input.input', { value: adminUrl, readOnly: true, onclick: (e) => e.target.select() }), h('button.btn', { onclick: () => copyText(adminUrl) }, '複製')),
    ));
  }
  modal({ title: '🔗 分享看板', body: h('div.share', rows) });
}
function fullscreenQr(url, title) {
  const box = h('div.qr-big');
  const qr = window.qrcode(0, 'M');
  qr.addData(url);
  qr.make();
  box.innerHTML = qr.createSvgTag({ cellSize: 10, margin: 2, scalable: true });
  modal({ title: '', body: h('div.qr-full', h('h2', title), box, h('p.qr-url', url.replace(/^https?:\/\//, ''))), wide: true, className: 'qr-modal' });
}

// ---------- 計時器 ----------
export function timerDialog(view) {
  let label = '';
  const presets = [[1, '1 分'], [3, '3 分'], [5, '5 分'], [10, '10 分'], [15, '15 分'], [30, '30 分']];
  const min = h('input.input', { type: 'number', min: 0, max: 120, value: 5 });
  const sec = h('input.input', { type: 'number', min: 0, max: 59, value: 0 });
  const lbl = h('input.input', { placeholder: '標籤（例如：小組討論）', maxlength: 60, oninput: (e) => { label = e.target.value; } });
  const start = (s) => {
    if (s <= 0) return toast('請設定時間');
    view.op('timer.set', { duration: s, label }).then(() => m.close()).catch(() => {});
  };
  const m = modal({
    title: '⏱ 倒數計時器',
    body: h('div.timer-dialog',
      h('p.small.muted', '所有人的畫面都會同步顯示倒數，時間到會提示。'),
      h('div.preset-row', presets.map(([n, t]) => h('button.btn', { onclick: () => start(n * 60) }, t))),
      h('div.custom-time', min, h('span', '分'), sec, h('span', '秒')),
      lbl,
    ),
    footer: [
      view.s.timer ? h('button.btn.ghost', { onclick: () => { view.op('timer.set', null); m.close(); } }, '停止目前計時') : null,
      h('div.spacer'),
      h('button.btn.primary', { onclick: () => start((+min.value || 0) * 60 + (+sec.value || 0)) }, '開始'),
    ],
  });
}

let audioCtx;
export function beep() {
  try {
    audioCtx = audioCtx || new (window.AudioContext || window.webkitAudioContext)();
    const t = audioCtx.currentTime;
    [0, 0.25, 0.5].forEach((d, i) => {
      const o = audioCtx.createOscillator();
      const g = audioCtx.createGain();
      o.frequency.value = i === 2 ? 1046 : 784;
      o.type = 'sine';
      g.gain.setValueAtTime(0.0001, t + d);
      g.gain.exponentialRampToValueAtTime(0.25, t + d + 0.02);
      g.gain.exponentialRampToValueAtTime(0.0001, t + d + 0.22);
      o.connect(g).connect(audioCtx.destination);
      o.start(t + d);
      o.stop(t + d + 0.25);
    });
  } catch { /* 不支援就算了 */ }
}

// ---------- 隨機抽籤 ----------
export function randomPick(view) {
  const posts = view.visiblePosts().filter((p) => p.status !== 'pending');
  if (!posts.length) return toast('還沒有貼文可以抽');
  const box = h('div.pick-roll');
  const m = modal({ title: '🎲 隨機抽一則', body: box, wide: true });
  let i = 0, n = 0;
  const total = 18 + Math.floor(Math.random() * 10);
  const final = posts[Math.floor(Math.random() * posts.length)];
  const step = () => {
    const p = n >= total ? final : posts[i++ % posts.length];
    box.innerHTML = '';
    box.append(h('div.pick-card.c-' + (p.color || 'default') + (n >= total ? '.final' : ''),
      p.title ? h('h2', p.title) : null,
      p.body ? h('div.md', { html: md(p.body) }) : null,
      !p.title && !p.body && p.att ? h('div', '（附件貼文）') : null,
      (view.board.showAuthor || view.sync.isAdmin) && p.authorName ? h('div.pick-author', '— ' + p.authorName) : null));
    if (n < total) { n++; setTimeout(step, 40 + n * n * 0.6); }
    else {
      box.append(h('div.pick-actions',
        h('button.btn', { onclick: () => { m.close(); randomPick(view); } }, '🎲 再抽一次'),
        h('button.btn.ghost', { onclick: () => { m.close(); view.openDetail(final.id); } }, '開啟貼文'),
        view.sync.isAdmin ? h('button.btn.primary', { onclick: () => { view.op('spotlight.set', { postId: final.id, pick: true }); m.close(); } }, '🔦 讓全班一起看') : null));
      beep();
    }
  };
  step();
}

// ---------- 文字雲 ----------
const STOP = new Set('的 了 是 我 你 他 她 它 們 在 有 和 與 及 也 都 就 而 但 很 會 要 這 那 一個 我們 你們 他們 可以 沒有 什麼 因為 所以 如果 還是 然後 自己 一些 這個 那個 就是 不是 覺得 一下 the a an and or of to in is are was it for on with that this be as at by i you we they'.split(' '));
export function wordFreq(posts) {
  const freq = new Map();
  const add = (w) => { if (!w || STOP.has(w) || /^\d+$/.test(w)) return; freq.set(w, (freq.get(w) || 0) + 1); };
  for (const p of posts) {
    const text = `${p.title} ${plain(p.body)} ${p.att && p.att.type === 'link' ? p.att.title : ''}`.toLowerCase();
    for (const w of text.match(/[a-z][a-z'-]{2,}/g) || []) add(w);
    // 中文：以 Intl.Segmenter 斷詞，不支援時用 2 字詞
    const zh = text.match(/[一-鿿]+/g) || [];
    if (window.Intl && Intl.Segmenter) {
      const seg = new Intl.Segmenter('zh-Hant', { granularity: 'word' });
      for (const chunk of zh) for (const s of seg.segment(chunk)) if (s.isWordLike && s.segment.length >= 2) add(s.segment);
    } else {
      for (const chunk of zh) for (let i = 0; i < chunk.length - 1; i++) add(chunk.slice(i, i + 2));
    }
  }
  return [...freq.entries()].sort((a, b) => b[1] - a[1]).slice(0, 80);
}
export function wordCloud(view) {
  const words = wordFreq(view.visiblePosts());
  if (!words.length) return toast('貼文太少，還產生不了文字雲');
  const max = words[0][1], min = words[words.length - 1][1];
  const cloud = h('div.cloud');
  const shuffled = words.slice().sort(() => Math.random() - 0.5);
  for (const [w, n] of shuffled) {
    const t = max === min ? 0.5 : (n - min) / (max - min);
    cloud.append(h('span.cloud-word', {
      style: { fontSize: 14 + t * 46 + 'px', color: colorFor(w), opacity: 0.6 + t * 0.4, transform: Math.random() < 0.15 ? 'rotate(-8deg)' : '' },
      title: `${w}：${n} 次`,
      onclick: () => { view.query = w; if (view.searchInput) view.searchInput.value = w; view.render(true); m.close(); },
    }, w));
  }
  const m = modal({ title: '☁ 文字雲', body: [h('p.small.muted', '點一個詞即可搜尋相關貼文'), cloud], wide: true });
}

// ---------- 統計 ----------
export function stats(view) {
  const posts = view.visiblePosts();
  const all = [...view.s.posts.values()].filter((p) => !p.deletedAt);
  const authors = new Map();
  for (const p of all) authors.set(p.authorId, (authors.get(p.authorId) || 0) + 1);
  const comments = view.s.comments.size;
  const ranked = posts.map((p) => ({ p, r: view.sync.reactionsFor(p.id) })).sort((a, b) => b.r.score - a.r.score).slice(0, 10);
  const scoreLabel = (r) => {
    const k = view.board.reactions;
    if (k === 'like') return `❤ ${r.like}`;
    if (k === 'vote') return `▲${r.up} ▼${r.down}`;
    if (k === 'star') return r.starN ? `★ ${(r.starSum / r.starN).toFixed(1)}（${r.starN}）` : '—';
    if (k === 'grade') return r.grade !== null ? `${r.grade} 分` : '—';
    return '';
  };
  const showNames = view.board.showAuthor || view.sync.isAdmin;
  const byAuthor = [...authors.entries()].sort((a, b) => b[1] - a[1]);
  const nameOf = (id) => (all.find((p) => p.authorId === id) || {}).authorName || '匿名';
  modal({
    title: '📊 統計與排行',
    wide: true,
    body: h('div.stats',
      h('div.stat-tiles',
        tile('貼文', all.length), tile('參與人數', authors.size), tile('留言', comments), tile('線上', new Set([...view.s.presence.values()].map((u) => u.cid)).size)),
      view.board.reactions !== 'none' ? h('section', h('h3', '🏆 排行榜'), ranked.length ? h('ol.rank', ranked.map(({ p, r }) => h('li', { onclick: () => view.openDetail(p.id) },
        h('span.rank-title', p.title || plain(p.body).slice(0, 40) || '（無標題）'), h('span.rank-score', scoreLabel(r))))) : h('p.muted', '還沒有資料')) : null,
      showNames ? h('section', h('h3', '✍ 發文數'), h('div.bars', byAuthor.slice(0, 20).map(([id, n]) => h('div.bar-row',
        h('span.bar-name', nameOf(id)), h('span.bar', { style: { width: (n / byAuthor[0][1]) * 100 + '%', background: colorFor(id) } }), h('b', n))))) : null,
      h('div.stats-actions', h('button.btn', { onclick: () => exportCSV(view) }, '⬇ 下載 CSV')),
    ),
  });
}
function tile(label, n) { return h('div.tile', h('b', n), h('span', label)); }

// ---------- 播放模式 ----------
export function slideshow(view) {
  const posts = view.visiblePosts();
  if (!posts.length) return toast('還沒有貼文');
  let i = 0;
  const stage = h('div.slide-stage');
  const counter = h('span.slide-count');
  const root = h('div.slideshow', { tabIndex: 0 },
    h('div.slide-top', h('b', view.board.icon + ' ' + view.board.title), h('div.spacer'), counter,
      h('button.icon-btn', { title: '全螢幕', onclick: () => (document.fullscreenElement ? document.exitFullscreen() : root.requestFullscreen?.()) }, '⛶'),
      h('button.icon-btn', { title: '關閉 (Esc)', onclick: () => close() }, '✕')),
    h('button.slide-nav.prev', { title: '上一張', onclick: () => go(-1) }, '‹'),
    stage,
    h('button.slide-nav.next', { title: '下一張', onclick: () => go(1) }, '›'),
  );
  root.style.setProperty('--wallpaper', getComputedStyle(view.el).getPropertyValue('--wallpaper'));
  const draw = () => {
    const p = posts[i];
    counter.textContent = `${i + 1} / ${posts.length}`;
    stage.innerHTML = '';
    const r = view.sync.reactionsFor(p.id);
    stage.append(h('div.slide.c-' + (p.color || 'default'),
      view.renderAttachment(p, true),
      p.title ? h('h1', p.title) : null,
      p.body ? h('div.md', { html: md(p.body) }) : null,
      h('div.slide-meta', (view.board.showAuthor || view.sync.isAdmin) && p.authorName ? p.authorName + ' · ' : '', timeAgo(p.createdAt),
        r.like ? ` · ❤ ${r.like}` : '', r.up || r.down ? ` · ▲${r.up} ▼${r.down}` : '', view.sync.commentsFor(p.id).length ? ` · 💬 ${view.sync.commentsFor(p.id).length}` : ''),
    ));
  };
  const go = (d) => { i = (i + d + posts.length) % posts.length; draw(); };
  const key = (e) => {
    if (e.key === 'ArrowRight' || e.key === ' ' || e.key === 'PageDown') { e.preventDefault(); go(1); }
    else if (e.key === 'ArrowLeft' || e.key === 'PageUp') { e.preventDefault(); go(-1); }
    else if (e.key === 'Escape' && !document.fullscreenElement) close();
  };
  let tx = null;
  root.addEventListener('touchstart', (e) => { tx = e.touches[0].clientX; }, { passive: true });
  root.addEventListener('touchend', (e) => { if (tx === null) return; const dx = e.changedTouches[0].clientX - tx; if (Math.abs(dx) > 50) go(dx < 0 ? 1 : -1); tx = null; });
  root.addEventListener('click', (e) => { if (e.target === root || e.target === stage) close(); });
  function close() { document.removeEventListener('keydown', key); if (document.fullscreenElement) document.exitFullscreen(); root.remove(); }
  document.addEventListener('keydown', key);
  document.body.append(root);
  root.focus();
  draw();
}

// ---------- 匯出 ----------
export function exportCSV(view) {
  const posts = view.visiblePosts();
  const sec = new Map(view.sections().map((s) => [s.id, s.title]));
  const rows = [['標題', '內容', '分區', '作者', '附件類型', '附件網址', '喜歡', '贊成', '反對', '平均星等', '分數', '留言數', '留言內容', '日期', '地點', '緯度', '經度', '建立時間']];
  for (const p of posts) {
    const r = view.sync.reactionsFor(p.id);
    const cs = view.sync.commentsFor(p.id);
    const attUrl = p.att && p.att.url ? (p.att.url.startsWith('/') ? location.origin + p.att.url : p.att.url) : '';
    rows.push([p.title, p.body, sec.get(p.sectionId) || '', p.authorName || '匿名', p.att ? p.att.type : '', attUrl, r.like, r.up, r.down,
      r.starN ? (r.starSum / r.starN).toFixed(2) : '', r.grade ?? '', cs.length, cs.map((c) => `${c.authorName || '匿名'}：${c.body}`).join('\n'),
      p.date || '', p.place || '', p.lat ?? '', p.lng ?? '', new Date(p.createdAt).toLocaleString()]);
  }
  const csv = '﻿' + rows.map((r) => r.map((v) => `"${String(v ?? '').replace(/"/g, '""')}"`).join(',')).join('\r\n');
  download(`${view.board.title}.csv`, csv, 'text/csv;charset=utf-8');
}

export async function fetchExport(view) {
  const res = await fetch(`/api/boards/${view.ctx.boardId}/export`, { headers: { 'x-cid': view.sync.cid, 'x-key': view.ctx.key || '' } });
  if (!res.ok) throw new Error('匯出失敗');
  const data = await res.json();
  // 把相對路徑的附件改成完整網址，匯入到其他看板也能顯示
  for (const p of data.posts) if (p.att && typeof p.att.url === 'string' && p.att.url.startsWith('/')) p.att.url = location.origin + p.att.url;
  return data;
}
export async function exportJSON(view) {
  try {
    const data = await fetchExport(view);
    download(`${view.board.title}-備份-${new Date().toISOString().slice(0, 10)}.json`, JSON.stringify(data, null, 2), 'application/json');
  } catch (e) { toast(e.message, { type: 'error' }); }
}
export async function duplicateBoard(view) {
  try {
    const data = await fetchExport(view);
    data.board.title = data.board.title + '（副本）';
    const { id, adminKey } = await createBoardFrom(data);
    toast('已建立副本');
    view.ctx.openBoard(id, adminKey);
  } catch (e) { toast(e.message || '複製失敗', { type: 'error' }); }
}
export async function createBoardFrom(data) {
  const payload = {
    board: data.board,
    sections: data.sections,
    posts: data.posts,
    connectors: data.connectors,
    comments: data.comments,
    password: data.password,
  };
  const res = await fetch('/api/boards', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(payload) });
  if (!res.ok) {
    const e = await res.json().catch(() => ({}));
    throw new Error({ login_required: '請先登入老師帳號', not_teacher: '你的帳號還沒有老師權限，請聯絡管理者', too_large: '資料太大，無法建立' }[e.error] || '建立看板失敗');
  }
  const out = await res.json();
  const keys = store.get('keys', {});
  keys[out.id] = out.adminKey;
  store.set('keys', keys);
  return out;
}

export function printBoard(view) {
  const posts = view.visiblePosts();
  const w = window.open('', '_blank');
  if (!w) return toast('請允許彈出視窗', { type: 'error' });
  const esc = (s) => String(s ?? '').replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));
  const showNames = view.board.showAuthor || view.sync.isAdmin;
  const items = posts.map((p) => {
    const img = p.att && (p.att.type === 'image' || p.att.type === 'drawing') ? `<img src="${esc(p.att.url)}">` : '';
    const link = p.att && p.att.type === 'link' ? `<div class="lk">🔗 ${esc(p.att.title)}<br><small>${esc(p.att.url)}</small></div>` : '';
    const cs = view.sync.commentsFor(p.id).map((c) => `<li><b>${esc(showNames ? c.authorName || '匿名' : '匿名')}</b>：${esc(c.body)}</li>`).join('');
    return `<article>${img}${p.title ? `<h3>${esc(p.title)}</h3>` : ''}<div>${md(p.body)}</div>${link}
      <footer>${showNames && p.authorName ? esc(p.authorName) + ' · ' : ''}${new Date(p.createdAt).toLocaleString()}</footer>${cs ? `<ul class="cm">${cs}</ul>` : ''}</article>`;
  }).join('');
  w.document.write(`<!DOCTYPE html><html lang="zh-Hant"><head><meta charset="utf-8"><title>${esc(view.board.title)}</title><style>
    body{font-family:system-ui,"Noto Sans TC","Microsoft JhengHei",sans-serif;margin:24px;color:#1e293b}
    h1{margin:0 0 4px}.d{color:#64748b;margin-bottom:20px}
    main{columns:3 240px;column-gap:16px}
    article{break-inside:avoid;border:1px solid #cbd5e1;border-radius:10px;padding:12px;margin:0 0 16px;font-size:13px}
    article img{max-width:100%;border-radius:6px}h3{margin:6px 0;font-size:15px}footer{color:#64748b;font-size:11px;margin-top:6px}
    .cm{margin:6px 0 0;padding-left:16px;color:#475569;font-size:12px}.lk{background:#f1f5f9;padding:6px;border-radius:6px;word-break:break-all}
    p{margin:4px 0}@media print{body{margin:0}}</style></head><body>
    <h1>${esc(view.board.icon)} ${esc(view.board.title)}</h1><div class="d">${esc(view.board.description)} · ${posts.length} 則貼文 · ${new Date().toLocaleDateString()}</div>
    <main>${items}</main><script>window.onload=()=>setTimeout(()=>print(),400)<\/script></body></html>`);
  w.document.close();
}

// ---------- 快捷鍵說明 ----------
export function shortcuts() {
  const list = [
    ['N', '新增貼文'], ['/', '搜尋'], ['P', '播放模式'], ['Ctrl + Z', '復原'], ['Ctrl + Y', '重做'], ['Ctrl + V', '貼上圖片或網址直接發文'],
    ['Ctrl + Enter', '編輯器中送出'], ['Esc', '關閉視窗／清除搜尋'], ['← →', '播放模式切換'], ['雙擊', '畫布新增貼文／編輯自己的貼文'], ['Ctrl + 滾輪', '畫布縮放'],
  ];
  modal({ title: '⌨ 鍵盤快捷鍵', body: h('table.keys', list.map(([k, t]) => h('tr', h('td', h('kbd', k)), h('td', t)))) });
}
