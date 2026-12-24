// 課後匯出：產生 Excel (.xlsx) 活頁簿，不需外部程式庫
import { toast, download, h, modal } from './util.js';
import { fetchExport } from './tools.js';
import { plain } from './md.js';

// ---------- 最小 ZIP（不壓縮） ----------
const CRC_TABLE = (() => {
  const t = new Uint32Array(256);
  for (let n = 0; n < 256; n++) { let c = n; for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1; t[n] = c >>> 0; }
  return t;
})();
function crc32(buf) { let c = 0xffffffff; for (let i = 0; i < buf.length; i++) c = CRC_TABLE[(c ^ buf[i]) & 0xff] ^ (c >>> 8); return (c ^ 0xffffffff) >>> 0; }
function zip(files, type = 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet') {
  const enc = new TextEncoder();
  const parts = [], central = [];
  let offset = 0;
  for (const f of files) {
    const name = enc.encode(f.name);
    const data = typeof f.data === 'string' ? enc.encode(f.data) : f.data;
    const crc = crc32(data);
    const head = new DataView(new ArrayBuffer(30));
    head.setUint32(0, 0x04034b50, true); head.setUint16(4, 20, true); head.setUint16(6, 0x0800, true);
    head.setUint16(8, 0, true); head.setUint32(14, crc, true); head.setUint32(18, data.length, true); head.setUint32(22, data.length, true);
    head.setUint16(26, name.length, true);
    parts.push(new Uint8Array(head.buffer), name, data);
    const cd = new DataView(new ArrayBuffer(46));
    cd.setUint32(0, 0x02014b50, true); cd.setUint16(4, 20, true); cd.setUint16(6, 20, true); cd.setUint16(8, 0x0800, true);
    cd.setUint32(16, crc, true); cd.setUint32(20, data.length, true); cd.setUint32(24, data.length, true);
    cd.setUint16(28, name.length, true); cd.setUint32(42, offset, true);
    central.push(new Uint8Array(cd.buffer), name);
    offset += 30 + name.length + data.length;
  }
  const cdSize = central.reduce((s, p) => s + p.length, 0);
  const end = new DataView(new ArrayBuffer(22));
  end.setUint32(0, 0x06054b50, true); end.setUint16(8, files.length, true); end.setUint16(10, files.length, true);
  end.setUint32(12, cdSize, true); end.setUint32(16, offset, true);
  return new Blob([...parts, ...central, new Uint8Array(end.buffer)], { type });
}

// ---------- XLSX ----------
const xmlEsc = (s) => String(s).replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c])).replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f]/g, '');
function colName(i) { let s = ''; i++; while (i) { const m = (i - 1) % 26; s = String.fromCharCode(65 + m) + s; i = Math.floor((i - 1) / 26); } return s; }
function sheetXml(rows, widths) {
  const cols = widths ? `<cols>${widths.map((w, i) => `<col min="${i + 1}" max="${i + 1}" width="${w}" customWidth="1"/>`).join('')}</cols>` : '';
  const body = rows.map((row, r) => `<row r="${r + 1}">${row.map((v, c) => {
    const ref = colName(c) + (r + 1);
    const style = r === 0 ? ' s="1"' : '';
    if (v === null || v === undefined || v === '') return `<c r="${ref}"${style}/>`;
    if (typeof v === 'number' && isFinite(v)) return `<c r="${ref}"${style}><v>${v}</v></c>`;
    return `<c r="${ref}" t="inlineStr"${style}><is><t xml:space="preserve">${xmlEsc(String(v).slice(0, 32000))}</t></is></c>`;
  }).join('')}</row>`).join('');
  return `<?xml version="1.0" encoding="UTF-8" standalone="yes"?><worksheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main"><sheetViews><sheetView workbookViewId="0"><pane ySplit="1" topLeftCell="A2" activePane="bottomLeft" state="frozen"/></sheetView></sheetViews>${cols}<sheetData>${body}</sheetData>${rows.length > 1 ? `<autoFilter ref="A1:${colName(rows[0].length - 1)}${rows.length}"/>` : ''}</worksheet>`;
}
export function buildXlsx(sheets) {
  const files = [
    { name: '[Content_Types].xml', data: `<?xml version="1.0" encoding="UTF-8" standalone="yes"?><Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"><Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/><Default Extension="xml" ContentType="application/xml"/><Override PartName="/xl/workbook.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.sheet.main+xml"/><Override PartName="/xl/styles.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.styles+xml"/>${sheets.map((_, i) => `<Override PartName="/xl/worksheets/sheet${i + 1}.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.worksheet+xml"/>`).join('')}</Types>` },
    { name: '_rels/.rels', data: `<?xml version="1.0" encoding="UTF-8" standalone="yes"?><Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="xl/workbook.xml"/></Relationships>` },
    { name: 'xl/workbook.xml', data: `<?xml version="1.0" encoding="UTF-8" standalone="yes"?><workbook xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships"><sheets>${sheets.map((s, i) => `<sheet name="${xmlEsc(s.name.slice(0, 31))}" sheetId="${i + 1}" r:id="rId${i + 1}"/>`).join('')}</sheets></workbook>` },
    { name: 'xl/_rels/workbook.xml.rels', data: `<?xml version="1.0" encoding="UTF-8" standalone="yes"?><Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">${sheets.map((_, i) => `<Relationship Id="rId${i + 1}" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/worksheet" Target="worksheets/sheet${i + 1}.xml"/>`).join('')}<Relationship Id="rId${sheets.length + 1}" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/styles" Target="styles.xml"/></Relationships>` },
    { name: 'xl/styles.xml', data: `<?xml version="1.0" encoding="UTF-8" standalone="yes"?><styleSheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main"><fonts count="2"><font><sz val="11"/><name val="Microsoft JhengHei"/></font><font><b/><sz val="11"/><color rgb="FFFFFFFF"/><name val="Microsoft JhengHei"/></font></fonts><fills count="3"><fill><patternFill patternType="none"/></fill><fill><patternFill patternType="gray125"/></fill><fill><patternFill patternType="solid"><fgColor rgb="FF6D28D9"/></patternFill></fill></fills><borders count="1"><border/></borders><cellStyleXfs count="1"><xf/></cellStyleXfs><cellXfs count="2"><xf fontId="0" fillId="0" borderId="0"><alignment vertical="top" wrapText="1"/></xf><xf fontId="1" fillId="2" borderId="0" applyFont="1" applyFill="1"><alignment vertical="center"/></xf></cellXfs><cellStyles count="1"><cellStyle name="Normal" xfId="0" builtinId="0"/></cellStyles></styleSheet>` },
    ...sheets.map((s, i) => ({ name: `xl/worksheets/sheet${i + 1}.xml`, data: sheetXml(s.rows, s.widths) })),
  ];
  return zip(files);
}

// ---------- 看板資料 → 工作表 ----------
const pad = (n) => String(n).padStart(2, '0');
const dt = (t) => { if (!t) return ''; const d = new Date(t); return `${d.getFullYear()}/${pad(d.getMonth() + 1)}/${pad(d.getDate())} ${pad(d.getHours())}:${pad(d.getMinutes())}`; };
const ATT_NAMES = { image: '圖片', video: '影片', audio: '錄音', file: '檔案', link: '連結', youtube: 'YouTube', drawing: '繪圖', poll: '投票', checklist: '清單', screen: '螢幕錄影' };

export function boardSheets(data, origin) {
  const b = data.board;
  const secs = new Map((data.sections || []).map((s) => [s.id, s.title]));
  const posts = data.posts || [];
  const comments = data.comments || [];
  const reacts = data.reactions || [];
  const people = data.people || {};
  const nameOf = (cid) => (people[cid] && people[cid].name) || posts.find((p) => p.authorId === cid)?.authorName || comments.find((c) => c.authorId === cid)?.authorName || '';
  const rx = (pid, k) => reacts.filter((r) => r.p === pid && r.k === k);
  const postTitle = (pid) => { const p = posts.find((x) => x.id === pid); return p ? (p.title || plain(p.body || '').slice(0, 40)) : ''; };

  const sheets = [];
  // 貼文
  sheets.push({
    name: '貼文',
    widths: [24, 50, 14, 14, 10, 34, 8, 8, 8, 10, 8, 8, 20],
    rows: [['標題', '內容', '分區', '作者', '附件', '附件網址', '喜歡', '贊成', '反對', '平均星等', '分數', '留言數', '建立時間'],
      ...posts.map((p) => {
        const stars = rx(p.id, 'star');
        const grades = rx(p.id, 'grade');
        const url = p.att && p.att.url ? (p.att.url.startsWith('/') ? origin + p.att.url : p.att.url) : '';
        return [p.title || '', plain(p.body || ''), secs.get(p.sectionId) || '', p.authorName || '匿名', p.att ? ATT_NAMES[p.att.type] || p.att.type : '', url,
          rx(p.id, 'like').length, rx(p.id, 'vote').filter((r) => r.v > 0).length, rx(p.id, 'vote').filter((r) => r.v < 0).length,
          stars.length ? Math.round((stars.reduce((s, r) => s + r.v, 0) / stars.length) * 10) / 10 : '',
          grades.length ? Math.round((grades.reduce((s, r) => s + r.v, 0) / grades.length) * 10) / 10 : '',
          comments.filter((c) => c.postId === p.id).length, dt(p.createdAt)];
      })],
  });
  // 留言
  sheets.push({
    name: '留言', widths: [28, 14, 60, 20],
    rows: [['貼文', '留言者', '留言', '時間'], ...comments.map((c) => [postTitle(c.postId), c.authorName || '匿名', c.body, dt(c.createdAt)])],
  });
  // 快問快答
  const quizzes = data.quizHistory || [];
  const qRows = [['題號', '題目', '題型', '作答者', '答案', '是否正確', '作答時間']];
  const TYPE = { choice: '選擇題', yesno: '是非題', scale: '評分', text: '簡答' };
  quizzes.forEach((q, qi) => {
    for (const [, a] of Object.entries(q.answers || {})) {
      const ans = q.type === 'text' ? a.value : q.type === 'scale' ? a.value + 1 : q.options[a.value];
      const ok = q.correct === null || q.correct === undefined || q.type !== 'choice' ? '' : a.value === q.correct ? '✔' : '✘';
      qRows.push([qi + 1, q.question, TYPE[q.type] || q.type, a.name, ans, ok, dt(a.at)]);
    }
  });
  sheets.push({ name: '快問快答', widths: [6, 36, 8, 14, 30, 8, 20], rows: qRows });
  // 互評
  const rounds = new Map((data.reviewRounds || []).map((r) => [r.id, r]));
  const maxCrit = Math.max(0, ...[...rounds.values()].map((r) => r.criteria.length));
  const rvRows = [['輪次', '被評作品', '作者', '評分者', ...Array.from({ length: maxCrit }, (_, i) => `向度${i + 1}`), '平均', '回饋', '時間']];
  let roundNo = 0;
  const roundIdx = new Map([...rounds.keys()].map((id) => [id, ++roundNo]));
  for (const rv of data.reviews || []) {
    const round = rounds.get(rv.round);
    const p = posts.find((x) => x.id === rv.postId);
    const crit = round ? round.criteria : [];
    rvRows.push([roundIdx.get(rv.round) || '', postTitle(rv.postId), p ? p.authorName || '匿名' : '', rv.name,
      ...Array.from({ length: maxCrit }, (_, i) => (rv.scores[i] !== undefined ? rv.scores[i] : '')),
      Math.round((rv.scores.reduce((s, v) => s + v, 0) / rv.scores.length) * 10) / 10, rv.comment || '', dt(rv.at)]);
  }
  if (rounds.size) rvRows.push([], ['向度說明'], ...[...rounds.values()].map((r) => [`第 ${roundIdx.get(r.id)} 輪`, r.criteria.map((c, i) => `向度${i + 1}=${c}`).join('、')]));
  sheets.push({ name: '觀摩互評', widths: [6, 28, 14, 14, ...Array(maxCrit).fill(8), 8, 50, 20], rows: rvRows });
  // 學生參與
  const cids = new Set([...Object.keys(people), ...posts.map((p) => p.authorId), ...comments.map((c) => c.authorId)]);
  cids.delete('system'); cids.delete('hidden');
  const partRows = [['姓名', 'Email', '貼文數', '留言數', '按讚/投票/評分次數', '快問快答作答', '答對題數', '完成互評', '作品被評平均', '第一次進入', '最後進入']];
  for (const cid of cids) {
    const name = nameOf(cid);
    if (!name) continue;
    const quizAns = quizzes.filter((q) => q.answers && q.answers[cid]);
    const correct = quizAns.filter((q) => q.type === 'choice' && q.correct !== null && q.correct !== undefined && q.answers[cid].value === q.correct).length;
    const myPosts = new Set(posts.filter((p) => p.authorId === cid).map((p) => p.id));
    const received = (data.reviews || []).filter((r) => myPosts.has(r.postId));
    const recAvg = received.length ? Math.round((received.reduce((s, r) => s + r.scores.reduce((a, v) => a + v, 0) / r.scores.length, 0) / received.length) * 10) / 10 : '';
    partRows.push([name, (people[cid] && people[cid].email) || '', myPosts.size, comments.filter((c) => c.authorId === cid).length,
      reacts.filter((r) => r.c === cid).length, quizAns.length, correct, (data.reviews || []).filter((r) => r.reviewer === cid).length, recAvg,
      dt(people[cid] && people[cid].first), dt(people[cid] && people[cid].last)]);
  }
  sheets.unshift({ name: '學生參與', widths: [14, 26, 8, 8, 12, 10, 8, 8, 10, 20, 20], rows: partRows });
  // 總覽
  sheets.unshift({
    name: '總覽', widths: [18, 60],
    rows: [['項目', '內容'],
      ['看板', `${b.icon || ''} ${b.title}`], ['說明', plain(b.description || '')], ['看板連結', `${origin}/b/${b.id}`],
      ['匯出時間', dt(Date.now())], ['參與人數', partRows.length - 1], ['貼文數', posts.length], ['留言數', comments.length],
      ['快問快答題數', quizzes.length], ['互評筆數', (data.reviews || []).length],
      ...(data.scoreboard ? [['計分板', data.scoreboard.teams.map((t) => `${t.name}：${t.score}`).join('、')]] : [])],
  });
  return sheets;
}

export async function exportXlsx(view) {
  try {
    toast('正在整理資料…');
    const data = await fetchExport(view);
    const blob = buildXlsx(boardSheets(data, location.origin));
    const name = `${(view.board.title || '看板').replace(/[\\/:*?"<>|]/g, '_')}-課後資料-${new Date().toISOString().slice(0, 10)}.xlsx`;
    download(name, blob, blob.type);
    toast('已下載 Excel 檔 📗');
  } catch (e) { toast('匯出失敗，請再試一次', { type: 'error' }); }
}

// ---------- 學生作品（圖片與附件）一鍵匯出 ----------
const MEDIA = { image: '圖片', drawing: '繪圖', video: '影片', screen: '螢幕錄影', audio: '錄音', file: '檔案' };
const safe = (s, n = 30) => String(s || '').replace(/[\\/:*?"<>|\r\n\t]/g, '_').trim().slice(0, n);
const EXT = { 'image/jpeg': 'jpg', 'image/png': 'png', 'image/webp': 'webp', 'image/gif': 'gif', 'image/svg+xml': 'svg', 'video/webm': 'webm', 'video/mp4': 'mp4', 'audio/webm': 'webm', 'audio/mpeg': 'mp3', 'audio/mp4': 'm4a', 'application/pdf': 'pdf' };
const extOf = (att, mime) => {
  const m = String(att.name || '').match(/\.([a-z0-9]{1,5})$/i);
  return (m && m[1].toLowerCase()) || EXT[(mime || '').split(';')[0]] || (att.type === 'drawing' ? 'png' : 'bin');
};

function mediaItems(view, withFiles) {
  const secs = view.sections();
  const secName = new Map(secs.map((x, i) => [x.id, x.title || `分區${i + 1}`]));
  const showNames = view.board.showAuthor || view.sync.isAdmin;
  return view.visiblePosts()
    .filter((p) => p.att && p.att.url && (p.att.type === 'image' || p.att.type === 'drawing' || (withFiles && MEDIA[p.att.type])))
    .map((p) => ({ post: p, att: p.att, section: secName.get(p.sectionId) || '', author: showNames ? (p.authorName || '匿名') : '匿名' }));
}

export function exportMediaDialog(view) {
  const count = (f) => mediaItems(view, f).length;
  const imgN = count(false), allN = count(true);
  const withFiles = h('input', { type: 'checkbox' });
  const n = h('b', String(imgN));
  withFiles.onchange = () => { n.textContent = String(withFiles.checked ? allN : imgN); };
  const m = modal({
    title: '🖼 匯出學生作品',
    body: [
      h('p', '目前畫面上共有 ', n, ' 個作品可匯出（會依搜尋、篩選、分組連結的範圍）。'),
      h('label.check-row', withFiles, ' 連同影片、錄音、檔案一起打包（只適用 ZIP）'),
      h('div.media-export-btns',
        h('button.btn.primary', { onclick: () => { m.close(); exportMediaZip(view, withFiles.checked); } }, '📦 下載 ZIP（每張一個檔）'),
        h('button.btn', { onclick: () => { m.close(); printGallery(view, 'grid'); } }, '🖨 作品牆 PDF（一頁多張）'),
        h('button.btn', { onclick: () => { m.close(); printGallery(view, 'one'); } }, '📄 作品集 PDF（一頁一張）')),
      h('p.muted.small', 'ZIP 內的檔名為「分區_作者_標題_序號」；PDF 會開啟列印視窗，選「另存為 PDF」即可。'),
    ],
  });
}

export async function exportMediaZip(view, withFiles = false) {
  const items = mediaItems(view, withFiles);
  if (!items.length) return toast('沒有可匯出的圖片', { type: 'error' });
  toast(`正在下載 ${items.length} 個檔案…`);
  const files = [], failed = [], used = new Set();
  let i = 0;
  for (const it of items) {
    i++;
    try {
      const res = await fetch(it.att.url, { credentials: 'same-origin' });
      if (!res.ok) throw new Error(res.status);
      const buf = new Uint8Array(await res.arrayBuffer());
      const folder = it.section ? safe(it.section, 24) + '/' : '';
      let base = `${folder}${String(i).padStart(3, '0')}_${safe(it.author, 16)}_${safe(it.post.title || plain(it.post.body || ''), 24) || MEDIA[it.att.type]}`;
      while (used.has(base)) base += '_';
      used.add(base);
      files.push({ name: `${base}.${extOf(it.att, res.headers.get('content-type'))}`, data: buf });
    } catch {
      failed.push(it);
    }
  }
  const list = ['序號,分區,作者,標題,類型,原始網址'].concat(items.map((it, k) => [k + 1, it.section, it.author, it.post.title || '', MEDIA[it.att.type], new URL(it.att.url, location.origin).href]
    .map((v) => `"${String(v).replace(/"/g, '""')}"`).join(','))).join('\r\n');
  files.push({ name: '作品清單.csv', data: '\ufeff' + list });
  if (failed.length) files.push({ name: '無法下載的連結.txt', data: failed.map((it) => `${it.author}：${new URL(it.att.url, location.origin).href}`).join('\r\n') });
  const blob = zip(files, 'application/zip');
  download(`${safe(view.board.title || '看板', 40)}-學生作品-${new Date().toISOString().slice(0, 10)}.zip`, blob, 'application/zip');
  toast(failed.length ? `已下載，另有 ${failed.length} 個外部圖片無法打包（清單在 ZIP 裡）` : `已下載 ${items.length} 個作品 📦`);
}

export function printGallery(view, mode = 'grid') {
  const items = mediaItems(view, false);
  if (!items.length) return toast('沒有可匯出的圖片', { type: 'error' });
  const w = window.open('', '_blank');
  if (!w) return toast('請允許彈出視窗', { type: 'error' });
  const esc = (x) => String(x ?? '').replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));
  const cards = items.map((it, k) => `<figure><div class="ph"><img src="${esc(it.att.url)}" alt=""></div><figcaption><b>${k + 1}. ${esc(it.post.title || '')}</b>
    <span>${esc(it.author)}${it.section ? ' · ' + esc(it.section) : ''}</span>${it.att.credit ? `<small>${esc(it.att.credit)}</small>` : ''}</figcaption></figure>`).join('');
  w.document.write(`<!DOCTYPE html><html lang="zh-Hant"><head><meta charset="utf-8"><title>${esc(view.board.title)} 作品${mode === 'one' ? '集' : '牆'}</title><style>
    body{font-family:system-ui,"Noto Sans TC","Microsoft JhengHei",sans-serif;margin:24px;color:#1e293b}
    h1{margin:0 0 4px;font-size:22px}.d{color:#64748b;margin-bottom:18px;font-size:13px}
    main.grid{display:grid;grid-template-columns:repeat(3,1fr);gap:14px}
    main.one figure{page-break-after:always;break-after:page;height:calc(100vh - 60px);display:flex;flex-direction:column}
    main.one .ph{flex:1;min-height:0}
    figure{margin:0;border:1px solid #cbd5e1;border-radius:12px;padding:10px;break-inside:avoid;display:flex;flex-direction:column;gap:8px}
    .ph{display:grid;place-items:center;background:#f8fafc;border-radius:8px;overflow:hidden;aspect-ratio:4/3}
    main.one .ph{aspect-ratio:auto}
    img{max-width:100%;max-height:100%;object-fit:contain;display:block}
    figcaption{display:grid;gap:2px;font-size:13px}figcaption span{color:#64748b;font-size:12px}figcaption small{color:#64748b;font-size:10px}
    @media print{body{margin:10mm}main.one figure{height:auto;min-height:250mm;border:0}}</style></head><body>
    <h1>${esc(view.board.icon)} ${esc(view.board.title)}｜學生作品${mode === 'one' ? '集' : '牆'}</h1>
    <div class="d">共 ${items.length} 件 · ${new Date().toLocaleDateString()}</div>
    <main class="${mode}">${cards}</main>
    <script>Promise.all([...document.images].map(i=>i.complete?1:new Promise(r=>{i.onload=i.onerror=r}))).then(()=>setTimeout(()=>print(),300))<\/script></body></html>`);
  w.document.close();
}
