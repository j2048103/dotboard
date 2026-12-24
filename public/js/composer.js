// 貼文編輯器
import { auth } from './auth.js';
import { ico } from './icons.js';
import { h, modal, toast, store, compressImage, youtubeId, fileSize, debounce, promptDialog, closeMenus, leadIcon, friendlyError } from './util.js';
import { POST_COLORS } from './templates.js';
import { errMsg } from './board.js';
import { md } from './md.js';
import { loadLeaflet } from './layouts.js';

const maxMB = () => (auth.config && auth.config.maxUploadMB) || 10;

export async function uploadFile(view, file) {
  const res = await fetch(`/api/boards/${view.ctx.boardId}/files`, {
    method: 'POST',
    headers: {
      'content-type': file.type || 'application/octet-stream',
      'x-filename': encodeURIComponent(file.name || 'file'),
      'x-cid': view.sync.cid,
      'x-name': encodeURIComponent(view.sync.name || ''),
      'x-pw': view.ctx.pw || '',
      'x-key': view.ctx.key || '',
    },
    body: file,
  });
  if (!res.ok) {
    const e = await res.json().catch(() => ({}));
    throw new Error(e.error === 'too_large' ? `檔案太大（上限 ${maxMB()} MB）` : e.error && e.error !== 'upload_failed' ? friendlyError(e.error) : '上傳失敗，請再試一次');
  }
  return res.json();
}

export function openComposer(view, { post = null, defaults = {}, file = null, link = null } = {}) {
  const sync = view.sync;
  const b = view.board;
  const editing = !!post;
  const draftKey = 'draft:' + view.ctx.boardId;
  const draft = !editing && !Object.keys(defaults).length && !file && !link ? store.get(draftKey) : null;
  const data = {
    title: '', body: '', color: '', att: null, sectionId: null, date: null, place: '', lat: null, lng: null,
    ...(draft || {}), ...(post || {}), ...defaults,
  };
  if (data.att) data.att = JSON.parse(JSON.stringify(data.att));
  let anon = false;
  let busy = false;
  let preview = false;

  const titleIn = h('input.composer-title', { placeholder: '標題', value: data.title, maxlength: 300 });
  const bodyIn = h('textarea.composer-body', { placeholder: '寫點什麼…（支援 **粗體**、*斜體*、- 清單、`程式碼`）', maxlength: 20000, rows: 4, value: data.body });
  const previewEl = h('div.md.composer-preview', { hidden: true });
  const attBox = h('div.att-box');
  const extraBox = h('div.extra-box');
  const colorRow = h('div.color-row');
  const autoGrow = () => { bodyIn.style.height = 'auto'; bodyIn.style.height = Math.min(window.innerHeight * 0.4, Math.max(90, bodyIn.scrollHeight)) + 'px'; };
  bodyIn.addEventListener('input', autoGrow);

  const saveDraft = debounce(() => {
    if (editing) return;
    data.title = titleIn.value; data.body = bodyIn.value;
    if (data.title || data.body || data.att) store.set(draftKey, { title: data.title, body: data.body, color: data.color, att: data.att && data.att.type !== 'drawing' ? data.att : null });
    else store.del(draftKey);
  }, 400);
  titleIn.addEventListener('input', saveDraft);
  bodyIn.addEventListener('input', saveDraft);

  // 打字中提示
  let typingSent = false;
  const typing = (v) => { if (typingSent !== v) { typingSent = v; sync.presence({ typing: v }); } };
  const stopTyping = debounce(() => typing(false), 4000);
  const onType = () => { typing(true); stopTyping(); };
  titleIn.addEventListener('input', onType);
  bodyIn.addEventListener('input', onType);

  function drawColors() {
    colorRow.innerHTML = '';
    for (const c of POST_COLORS) {
      colorRow.append(h('button.swatch.c-' + (c.id || 'default') + ((data.color || '') === c.id ? '.active' : ''), {
        type: 'button', title: c.name, 'aria-label': c.name + '色',
        onclick: () => { data.color = c.id; drawColors(); saveDraft(); inner.className = 'composer c-' + (data.color || 'default'); },
      }));
    }
  }

  function drawAtt() {
    attBox.innerHTML = '';
    const a = data.att;
    if (!a) return;
    const remove = h('button.att-remove', { type: 'button', title: '移除附件', onclick: () => { data.att = null; drawAtt(); saveDraft(); } }, '✕');
    let content;
    switch (a.type) {
      case 'uploading': content = h('div.att-uploading', h('div.spinner.sm'), `上傳中… ${a.name}`); break;
      case 'image': case 'drawing': content = h('div.att-image', h('img', { src: a.url, alt: '' }), a.type === 'drawing' ? h('button.btn.sm.ghost.redraw', { type: 'button', onclick: () => openDraw(a.url) }, '✎ 繼續畫') : null); break;
      case 'video': {
        const id = youtubeId(a.url);
        content = id ? h('div.att-video.thumb', h('img', { src: `https://i.ytimg.com/vi/${id}/hqdefault.jpg`, alt: '' }), h('span.play', '▶'))
          : h('div.att-video', h('video', { src: a.url, controls: true }));
        break;
      }
      case 'audio': content = h('div.att-audio', h('span', '🎙'), h('audio', { src: a.url, controls: true })); break;
      case 'file': content = h('div.att-file', h('span.file-ico', '📄'), h('span.file-info', h('b', a.name), h('small', fileSize(a.size || 0)))); break;
      case 'link': content = h('div.att-link', a.image ? h('img', { src: a.image, alt: '', referrerpolicy: 'no-referrer', onerror: (e) => e.target.remove() }) : null,
        h('div.link-info', h('b', a.title || a.url), a.description ? h('small', a.description) : null, h('span.site', a.url))); break;
      case 'poll': content = pollEditor(a); break;
      case 'checklist': content = checklistEditor(a); break;
    }
    attBox.append(h('div.att-edit', content, remove));
  }

  function pollEditor(a) {
    const wrap = h('div.poll-editor', h('div.small.muted', '📊 投票選項'));
    const draw = () => {
      wrap.querySelectorAll('.opt-row, .add-opt').forEach((x) => x.remove());
      a.options.forEach((o, i) => {
        const inp = h('input.input', { value: o, placeholder: `選項 ${i + 1}`, maxlength: 120, oninput: (e) => { a.options[i] = e.target.value; } });
        wrap.append(h('div.opt-row', inp, a.options.length > 2 ? h('button.icon-btn.sm', { type: 'button', onclick: () => { a.options.splice(i, 1); draw(); } }, '✕') : null));
      });
      if (a.options.length < 10) wrap.append(h('button.btn.sm.ghost.add-opt', { type: 'button', onclick: () => { a.options.push(''); draw(); wrap.querySelector('.opt-row:last-of-type input')?.focus(); } }, '＋ 新增選項'));
    };
    draw();
    return wrap;
  }
  function checklistEditor(a) {
    const wrap = h('div.poll-editor', h('div.small.muted', '☑ 勾選清單（大家都可以勾）'));
    const draw = () => {
      wrap.querySelectorAll('.opt-row, .add-opt').forEach((x) => x.remove());
      a.items.forEach((it, i) => {
        const inp = h('input.input', { value: it.text, placeholder: `項目 ${i + 1}`, maxlength: 200, oninput: (e) => { it.text = e.target.value; },
          onkeydown: (e) => { if (e.key === 'Enter' && !e.isComposing) { e.preventDefault(); a.items.splice(i + 1, 0, { text: '', done: false }); draw(); wrap.querySelectorAll('.opt-row input')[i + 1]?.focus(); } } });
        wrap.append(h('div.opt-row', h('span', it.done ? '☑' : '☐'), inp, h('button.icon-btn.sm', { type: 'button', onclick: () => { a.items.splice(i, 1); draw(); } }, '✕')));
      });
      if (a.items.length < 50) wrap.append(h('button.btn.sm.ghost.add-opt', { type: 'button', onclick: () => { a.items.push({ text: '', done: false }); draw(); } }, '＋ 新增項目'));
    };
    draw();
    return wrap;
  }

  function drawExtra() {
    extraBox.innerHTML = '';
    const secs = view.sections();
    const rows = [];
    if (secs.length > 1) {
      rows.push(h('label.extra-row', h('span.with-ico', ...leadIcon('🗂 分區', 16)), h('select.input', { onchange: (e) => { data.sectionId = e.target.value; } },
        secs.map((s) => h('option', { value: s.id, selected: (data.sectionId || secs[0].id) === s.id }, s.title || '（未命名）')))));
    }
    if (b.format === 'timeline' || data.date) {
      rows.push(h('label.extra-row', h('span', '📅 日期'), h('input.input', { type: 'date', value: data.date || '', onchange: (e) => { data.date = e.target.value || null; } }),
        data.date ? h('button.icon-btn.sm', { type: 'button', onclick: () => { data.date = null; drawExtra(); } }, '✕') : null));
    }
    if (b.format === 'map' || data.lat !== null) {
      rows.push(h('div.extra-row', h('span', '📍 地點'),
        h('input.input', { placeholder: '地點名稱', value: data.place || '', maxlength: 200, oninput: (e) => { data.place = e.target.value; } }),
        h('button.btn.sm.ghost', { type: 'button', onclick: pickLocation }, data.lat !== null ? '已定位 ✓ 更改' : '在地圖上選'),
      ));
    }
    extraBox.append(...rows);
  }

  async function pickLocation() {
    const L = await loadLeaflet();
    const el = h('div.pick-map');
    const search = h('input.input', { placeholder: '搜尋地點（例如：台北車站）', type: 'search' });
    let chosen = data.lat !== null ? { lat: data.lat, lng: data.lng } : null;
    const info = h('p.small.muted', chosen ? '已選擇位置，可點地圖更改' : '點地圖選擇位置');
    const m = modal({
      title: '選擇地點',
      body: [h('div.pick-search', search, h('button.btn.sm', { type: 'button', onclick: doSearch }, '搜尋')), el, info],
      footer: [h('button.btn.ghost', { onclick: () => m.close() }, '取消'), h('button.btn.primary', { onclick: () => {
        if (chosen) { data.lat = +chosen.lat.toFixed(6); data.lng = +chosen.lng.toFixed(6); }
        m.close(); drawExtra();
      } }, '確定')],
      wide: true,
    });
    const mp = L.map(el).setView(chosen ? [chosen.lat, chosen.lng] : [23.7, 121], chosen ? 14 : 7);
    L.tileLayer('https://{s}.tile.openstreetmap.org/{z}/{x}/{y}.png', { maxZoom: 19, attribution: '&copy; OpenStreetMap' }).addTo(mp);
    let marker = chosen ? L.marker([chosen.lat, chosen.lng]).addTo(mp) : null;
    const setPt = (ll, name) => {
      chosen = ll;
      if (marker) marker.setLatLng(ll); else marker = L.marker(ll).addTo(mp);
      info.textContent = `已選擇：${ll.lat.toFixed(5)}, ${ll.lng.toFixed(5)}`;
      if (name && !data.place) data.place = name;
    };
    mp.on('click', (e) => setPt(e.latlng));
    setTimeout(() => mp.invalidateSize(), 100);
    async function doSearch() {
      const q = search.value.trim();
      if (!q) return;
      try {
        const r = await fetch(`https://nominatim.openstreetmap.org/search?format=json&limit=1&accept-language=zh-TW&q=${encodeURIComponent(q)}`);
        const j = await r.json();
        if (!j[0]) return toast('找不到這個地點');
        const ll = { lat: +j[0].lat, lng: +j[0].lon };
        mp.setView([ll.lat, ll.lng], 15);
        setPt(ll, j[0].display_name.split(',')[0]);
      } catch { toast('搜尋失敗', { type: 'error' }); }
    }
    search.addEventListener('keydown', (e) => { if (e.key === 'Enter' && !e.isComposing) { e.preventDefault(); doSearch(); } });
  }

  // ---------- 附件動作 ----------
  async function addFile(f) {
    if (!f) return;
    if (f.size > maxMB() * 1024 * 1024) return toast(`檔案太大（上限 ${maxMB()} MB），影片請縮短長度或改貼 YouTube 連結`, { type: 'error' });
    data.att = { type: 'uploading', name: f.name };
    drawAtt();
    try {
      const file = f.type.startsWith('image/') ? await compressImage(f) : f;
      if (file.size > maxMB() * 1024 * 1024) throw new Error(`檔案太大（上限 ${maxMB()} MB）`);
      const up = await uploadFile(view, file);
      if (file.type.startsWith('image/')) data.att = { type: 'image', url: up.url, name: f.name };
      else if (file.type.startsWith('audio/')) data.att = { type: 'audio', url: up.url, name: f.name };
      else if (file.type.startsWith('video/')) data.att = { type: 'video', url: up.url, file: true, name: f.name };
      else data.att = { type: 'file', url: up.url, name: f.name, size: up.size, mime: file.type };
      drawAtt();
      saveDraft();
    } catch (e) {
      data.att = null;
      drawAtt();
      toast(e.message || '上傳失敗', { type: 'error' });
    }
  }
  function pickFile(accept, capture) {
    const inp = h('input', { type: 'file', accept: accept || '', style: { display: 'none' } });
    if (capture) inp.setAttribute('capture', capture);
    inp.onchange = () => { addFile(inp.files[0]); inp.remove(); };
    document.body.append(inp);
    inp.click();
  }
  async function addLink(url) {
    if (!url) {
      url = await promptDialog('貼上網址（YouTube 會自動嵌入影片）', { placeholder: 'https://', title: '加入連結' });
      if (!url) return;
    }
    url = url.trim();
    if (!/^https?:\/\//i.test(url)) url = 'https://' + url;
    if (youtubeId(url)) { data.att = { type: 'video', url }; drawAtt(); saveDraft(); return; }
    data.att = { type: 'link', url, title: url };
    drawAtt();
    try {
      const r = await fetch('/api/unfurl?url=' + encodeURIComponent(url));
      const j = await r.json();
      if (data.att && data.att.url === url) {
        data.att = { type: 'link', url, title: j.title || url, description: j.description || '', image: j.image || '', site: j.site || '' };
        if (/\.(png|jpe?g|gif|webp)(\?|$)/i.test(url)) data.att.image = url;
        drawAtt();
        saveDraft();
      }
    } catch { /* 留著基本連結 */ }
  }
  async function recordAudio() {
    if (!navigator.mediaDevices || !window.MediaRecorder) return toast('這個瀏覽器不支援錄音', { type: 'error' });
    let stream;
    try { stream = await navigator.mediaDevices.getUserMedia({ audio: true }); } catch { return toast('無法使用麥克風，請允許權限', { type: 'error' }); }
    const mime = ['audio/webm;codecs=opus', 'audio/mp4', 'audio/webm'].find((t) => MediaRecorder.isTypeSupported(t)) || '';
    const rec = new MediaRecorder(stream, mime ? { mimeType: mime } : {});
    const chunks = [];
    rec.ondataavailable = (e) => e.data.size && chunks.push(e.data);
    let t0 = Date.now();
    const clock = h('b.rec-clock', '00:00');
    const iv = setInterval(() => { const s = Math.floor((Date.now() - t0) / 1000); clock.textContent = `${String(Math.floor(s / 60)).padStart(2, '0')}:${String(s % 60).padStart(2, '0')}`; if (s >= 300) stop(true); }, 250);
    let save = false;
    const stop = (keep) => { save = keep; if (rec.state !== 'inactive') rec.stop(); m.close(); };
    rec.onstop = () => {
      clearInterval(iv);
      stream.getTracks().forEach((t) => t.stop());
      if (!save || !chunks.length) return;
      const type = rec.mimeType || 'audio/webm';
      const ext = type.includes('mp4') ? 'm4a' : 'webm';
      addFile(new File(chunks, `錄音-${new Date().toLocaleTimeString().replace(/:/g, '')}.${ext}`, { type }));
    };
    rec.start();
    const m = modal({
      title: '🎙 錄音中',
      body: h('div.rec-box', h('span.rec-dot'), clock, h('p.small.muted', '最長 5 分鐘')),
      footer: [h('button.btn.ghost', { onclick: () => stop(false) }, '取消'), h('button.btn.primary', { onclick: () => stop(true) }, '■ 完成')],
      onClose: () => { if (rec.state !== 'inactive') { save = save || false; rec.stop(); } },
      dismissible: false,
    });
  }
  function openDraw(bgUrl) {
    const W = 800, H = 560;
    const cv = h('canvas.draw-canvas', { width: W, height: H });
    const ctx = cv.getContext('2d');
    ctx.fillStyle = '#fff';
    ctx.fillRect(0, 0, W, H);
    if (bgUrl) { const img = new Image(); img.onload = () => ctx.drawImage(img, 0, 0, W, H); img.src = bgUrl; }
    let color = '#1e293b', size = 4, eraser = false;
    const history = [];
    const snap = () => { history.push(ctx.getImageData(0, 0, W, H)); if (history.length > 30) history.shift(); };
    const palette = ['#1e293b', '#ef4444', '#f97316', '#eab308', '#3b82f6', '#8b5cf6', '#ec4899', '#ffffff'];
    const tools = h('div.draw-tools',
      palette.map((c) => h('button.swatch-raw', { type: 'button', style: { background: c }, title: c, onclick: (e) => { color = c; eraser = false; tools.querySelectorAll('.swatch-raw, .eraser').forEach((x) => x.classList.remove('active')); e.currentTarget.classList.add('active'); } })),
      h('input', { type: 'range', min: 1, max: 30, value: size, title: '筆刷大小', oninput: (e) => { size = +e.target.value; } }),
      h('button.btn.sm.ghost.eraser', { type: 'button', onclick: (e) => { eraser = !eraser; e.currentTarget.classList.toggle('active', eraser); } }, '橡皮擦'),
      h('button.btn.sm.ghost', { type: 'button', onclick: () => { const d = history.pop(); if (d) ctx.putImageData(d, 0, 0); } }, '↶ 復原'),
      h('button.btn.sm.ghost', { type: 'button', onclick: () => { snap(); ctx.fillStyle = '#fff'; ctx.fillRect(0, 0, W, H); } }, '清空'),
    );
    tools.querySelector('.swatch-raw').classList.add('active');
    let drawing = false, last = null;
    const pos = (e) => { const r = cv.getBoundingClientRect(); return { x: (e.clientX - r.left) * (W / r.width), y: (e.clientY - r.top) * (H / r.height) }; };
    cv.addEventListener('pointerdown', (e) => { snap(); drawing = true; last = pos(e); cv.setPointerCapture(e.pointerId); dot(last, e); });
    cv.addEventListener('pointermove', (e) => {
      if (!drawing) return;
      const p = pos(e);
      ctx.strokeStyle = eraser ? '#fff' : color;
      ctx.lineWidth = (eraser ? size * 3 : size) * (e.pressure && e.pointerType === 'pen' ? 0.5 + e.pressure : 1);
      ctx.lineCap = 'round'; ctx.lineJoin = 'round';
      ctx.beginPath(); ctx.moveTo(last.x, last.y); ctx.lineTo(p.x, p.y); ctx.stroke();
      last = p;
    });
    const up = () => { drawing = false; };
    cv.addEventListener('pointerup', up);
    cv.addEventListener('pointercancel', up);
    function dot(p) { ctx.fillStyle = eraser ? '#fff' : color; ctx.beginPath(); ctx.arc(p.x, p.y, (eraser ? size * 3 : size) / 2, 0, Math.PI * 2); ctx.fill(); }
    const m = modal({
      title: '🎨 手繪',
      body: [tools, h('div.draw-wrap', cv)],
      footer: [h('button.btn.ghost', { onclick: () => m.close() }, '取消'), h('button.btn.primary', { onclick: () => {
        cv.toBlob((blob) => { addFile(new File([blob], '手繪.png', { type: 'image/png' })).then(() => { if (data.att && data.att.type === 'image') { data.att.type = 'drawing'; drawAtt(); } }); m.close(); }, 'image/png');
      } }, '完成')],
      wide: true,
      dismissible: false,
    });
  }

  // 錄影（鏡頭）與螢幕錄影：低位元率，最長 2 分鐘，才能控制在 10 MB 內
  const recMax = () => (maxMB() >= 50 ? 300 : 120);
  async function recordVideo(kind) {
    if (!navigator.mediaDevices || !window.MediaRecorder) return toast('這個瀏覽器不支援錄影', { type: 'error' });
    if (kind === 'screen' && !navigator.mediaDevices.getDisplayMedia) return toast('這個裝置不支援螢幕錄影（請用電腦版 Chrome／Edge）', { type: 'error' });
    let stream;
    try {
      if (kind === 'screen') {
        stream = await navigator.mediaDevices.getDisplayMedia({ video: { frameRate: 15, width: { max: 1280 } }, audio: false });
        try { const mic = await navigator.mediaDevices.getUserMedia({ audio: true }); mic.getAudioTracks().forEach((t) => stream.addTrack(t)); } catch { /* 沒有麥克風也可以 */ }
      } else {
        stream = await navigator.mediaDevices.getUserMedia({ video: { width: { ideal: 640 }, height: { ideal: 480 }, facingMode: 'user' }, audio: true });
      }
    } catch { return toast(kind === 'screen' ? '已取消螢幕分享' : '無法使用鏡頭，請允許權限', { type: 'error' }); }
    const mime = ['video/webm;codecs=vp9,opus', 'video/webm;codecs=vp8,opus', 'video/webm', 'video/mp4'].find((t) => MediaRecorder.isTypeSupported(t)) || '';
    const rec = new MediaRecorder(stream, { ...(mime ? { mimeType: mime } : {}), videoBitsPerSecond: kind === 'screen' ? 500000 : 450000, audioBitsPerSecond: 48000 });
    const chunks = [];
    rec.ondataavailable = (e) => e.data.size && chunks.push(e.data);
    const t0 = Date.now();
    const clock = h('b.rec-clock', '00:00');
    const preview = h('video.rec-preview', { muted: true, autoplay: true, playsInline: true });
    preview.srcObject = stream;
    preview.muted = true;
    let save = false;
    const stop = (keep) => { save = keep; if (rec.state !== 'inactive') rec.stop(); m.close(); };
    const iv = setInterval(() => { const s = Math.floor((Date.now() - t0) / 1000); clock.textContent = `${String(Math.floor(s / 60)).padStart(2, '0')}:${String(s % 60).padStart(2, '0')}`; if (s >= recMax()) stop(true); }, 250);
    stream.getVideoTracks()[0].addEventListener('ended', () => stop(true));
    rec.onstop = () => {
      clearInterval(iv);
      stream.getTracks().forEach((t) => t.stop());
      if (!save || !chunks.length) return;
      const type = (rec.mimeType || 'video/webm').split(';')[0];
      const ext = type.includes('mp4') ? 'mp4' : 'webm';
      addFile(new File(chunks, `${kind === 'screen' ? '螢幕錄影' : '錄影'}-${new Date().toLocaleTimeString().replace(/:/g, '')}.${ext}`, { type }));
    };
    rec.start(1000);
    const m = modal({
      title: kind === 'screen' ? '🖥 螢幕錄影中' : '🎥 錄影中',
      body: h('div.rec-box', preview, h('div.inline', h('span.rec-dot'), clock), h('p.small.muted', `最長 ${recMax() / 60} 分鐘`)),
      footer: [h('button.btn.ghost', { onclick: () => stop(false) }, '取消'), h('button.btn.primary', { onclick: () => stop(true) }, '■ 完成')],
      onClose: () => { if (rec.state !== 'inactive') rec.stop(); },
      dismissible: false,
    });
  }

  // 搜尋免費圖庫（Openverse，CC 授權圖片）
  function searchImages() {
    const q = h('input.input', { type: 'search', placeholder: '搜尋圖片（英文關鍵字結果較多，例如 volcano）' });
    const grid = h('div.img-grid', h('p.small.muted', '圖片來自 Openverse 的創用 CC 授權圖庫'));
    const run = async () => {
      if (!q.value.trim()) return;
      grid.innerHTML = '';
      grid.append(h('div.loading', h('div.spinner')));
      try {
        const r = await fetch(`https://api.openverse.org/v1/images/?q=${encodeURIComponent(q.value.trim())}&page_size=24&mature=false`).then((x) => x.json());
        grid.innerHTML = '';
        if (!r.results || !r.results.length) { grid.append(h('p.muted', '找不到圖片，換個關鍵字試試')); return; }
        for (const it of r.results) {
          grid.append(h('button.img-pick', { type: 'button', title: `${it.title || ''} — ${it.creator || ''}（CC ${String(it.license || '').toUpperCase()}）`, onclick: () => {
            data.att = { type: 'image', url: it.url, name: it.title || '圖片', credit: `${it.creator || '未知作者'} · CC ${String(it.license || '').toUpperCase()} ${it.license_version || ''}`.trim(), source: it.foreign_landing_url || '' };
            drawAtt(); saveDraft(); m.close();
          } }, h('img', { src: it.thumbnail || it.url, alt: it.title || '', loading: 'lazy', referrerpolicy: 'no-referrer' })));
        }
      } catch { grid.innerHTML = ''; grid.append(h('p.danger-text', '搜尋失敗，請稍後再試')); }
    };
    q.addEventListener('keydown', (e) => { if (e.key === 'Enter' && !e.isComposing) { e.preventDefault(); run(); } });
    const m = modal({ title: '🔎 搜尋圖片', wide: true, body: h('div.img-search', h('div.pick-search', q, h('button.btn.sm', { type: 'button', onclick: run }, '搜尋')), grid) });
    setTimeout(() => q.focus(), 50);
  }

  // 老師關閉「學生上傳檔案」時，學生看不到需要上傳的按鈕
  const canUpload = view.sync.isAdmin || (view.s.board || {}).allowUploads !== false;
  const attButtons = h('div.att-buttons',
    canUpload ? abtn('🖼', '圖片／檔案', () => pickFile('')) : null,
    canUpload ? abtn('📷', '拍照', () => pickFile('image/*', 'environment')) : null,
    abtn('🔗', '連結／影片', () => addLink()),
    abtn('🔎', '找圖片', searchImages),
    canUpload ? abtn('🎙', '錄音', recordAudio) : null,
    canUpload ? abtn('🎥', '錄影', () => recordVideo('camera')) : null,
    canUpload ? abtn('🖥', '螢幕錄影', () => recordVideo('screen')) : null,
    canUpload ? abtn('🎨', '手繪', () => openDraw()) : null,
    abtn('📊', '投票', () => { data.att = { type: 'poll', options: ['', ''] }; drawAtt(); }),
    abtn('☑', '清單', () => { data.att = { type: 'checklist', items: [{ text: '', done: false }, { text: '', done: false }] }; drawAtt(); }),
    abtn('📍', '地點', () => { if (data.lat === null) pickLocation(); drawExtra(); }),
    abtn('📅', '日期', () => { data.date = data.date || new Date().toISOString().slice(0, 10); drawExtra(); }),
  );
  function abtn(icon, label, fn) {
    return h('button.att-btn', { type: 'button', title: label, onclick: fn }, h('span', ico(icon, 22)), h('small', label));
  }

  const anonBox = b.allowAnon && !editing ? h('label.anon', h('input', { type: 'checkbox', onchange: (e) => { anon = e.target.checked; } }), '匿名發文') : null;
  const previewBtn = h('button.btn.ghost.sm', { type: 'button', onclick: () => {
    preview = !preview;
    previewEl.hidden = !preview;
    bodyIn.hidden = preview;
    previewEl.innerHTML = md(bodyIn.value) || '<p class="muted">（沒有內容）</p>';
    previewBtn.replaceChildren(...leadIcon(preview ? '✎ 編輯' : '👁 預覽', 16));
  } }, '👁 預覽');
  const submitBtn = h('button.btn.primary', { type: 'button', onclick: submit }, editing ? '儲存' : '發布');

  const inner = h('div.composer.c-' + (data.color || 'default'),
    titleIn, bodyIn, previewEl, attBox, extraBox, attButtons, colorRow);
  const m = modal({
    title: editing ? '編輯貼文' : '新增貼文',
    body: inner,
    footer: [anonBox, h('div.spacer'), previewBtn, h('button.btn.ghost', { type: 'button', onclick: () => m.close() }, '取消'), submitBtn],
    className: 'composer-modal',
    onClose: () => { typing(false); closeMenus(); },
  });
  // 在編輯器內貼上圖片
  inner.addEventListener('paste', (e) => {
    const f = [...(e.clipboardData.files || [])][0];
    if (f) { e.preventDefault(); addFile(f); return; }
    const t = e.clipboardData.getData('text/plain').trim();
    if (!data.att && /^https?:\/\/\S+$/.test(t) && e.target !== titleIn) {
      setTimeout(() => addLink(t), 0);
    }
  });
  inner.addEventListener('dragover', (e) => e.preventDefault());
  inner.addEventListener('drop', (e) => { const f = e.dataTransfer.files[0]; if (f) { e.preventDefault(); e.stopPropagation(); addFile(f); } });
  m.el.addEventListener('keydown', (e) => { if (e.key === 'Enter' && (e.ctrlKey || e.metaKey)) { e.preventDefault(); submit(); } });

  drawColors();
  drawAtt();
  drawExtra();
  setTimeout(() => { (data.title || !data.body ? titleIn : bodyIn).focus(); autoGrow(); }, 40);
  if (file) addFile(file);
  if (link) addLink(link);
  if (draft && (draft.title || draft.body)) toast('已還原上次的草稿');

  async function submit() {
    if (busy) return;
    if (data.att && data.att.type === 'uploading') return toast('附件還在上傳中，請稍候');
    data.title = titleIn.value.trim();
    data.body = bodyIn.value.trim();
    let att = data.att;
    if (att && att.type === 'poll') {
      att = { ...att, options: att.options.map((o) => o.trim()).filter(Boolean) };
      if (att.options.length < 2) return toast('投票至少要有兩個選項');
    }
    if (att && att.type === 'checklist') {
      att = { ...att, items: att.items.filter((i) => i.text.trim()).map((i) => ({ ...i, text: i.text.trim() })) };
      if (!att.items.length) att = null;
    }
    if (!data.title && !data.body && !att) return toast('請輸入內容或加入附件');
    busy = true;
    submitBtn.disabled = true;
    const payload = { title: data.title, body: data.body, color: data.color || '', att: att || null };
    if (data.sectionId) payload.sectionId = data.sectionId;
    if (data.date !== undefined) payload.date = data.date || null;
    payload.place = data.place || '';
    payload.lat = data.lat ?? null;
    payload.lng = data.lng ?? null;
    if (!editing) {
      if (typeof data.x === 'number') { payload.x = data.x; payload.y = data.y; }
      else if (b.format === 'canvas') {
        const st = view.layoutState.canvas;
        if (st) { const r = view.stage.getBoundingClientRect(); const w = st.toWorld(r.left + r.width / 2, r.top + r.height / 2); payload.x = Math.round(w.x - 120 + (Math.random() - 0.5) * 80); payload.y = Math.round(w.y - 60 + (Math.random() - 0.5) * 80); }
      }
    }
    try {
      if (editing) {
        const patch = {};
        for (const [k, v] of Object.entries(payload)) if (JSON.stringify(post[k]) !== JSON.stringify(v)) patch[k] = v;
        if (Object.keys(patch).length) await view.updatePost(post, patch, '編輯貼文');
      } else {
        await view.createPost({ ...payload, anon });
        store.del(draftKey);
      }
      m.close();
    } catch (e) {
      busy = false;
      submitBtn.disabled = false;
    }
  }
}
