// 八種看板格式
import { h, popMenu, promptDialog, confirmDialog, toast, throttle, store, fmtDate, colorFor } from './util.js';
import { plain } from './md.js';

const CARD_W = { S: 210, M: 270, L: 350 };

// ---------- 共用：拖曳排序 ----------
function enableSortDrag(view, root, { axis = 'y' } = {}) {
  if (root._sortBound) return;
  root._sortBound = true;
  let st = null;
  const isInteractive = (t) => t.closest('button, a, input, textarea, audio, video, select, label, .poll, .checklist, .grade');

  root.addEventListener('pointerdown', (e) => {
    if (e.button !== 0) return;
    const card = e.target.closest('.card');
    if (!card || !root.contains(card) || isInteractive(e.target)) return;
    if (view.board.sort !== 'manual') return;
    const post = view.s.posts.get(card.dataset.id);
    if (!post || !view.sync.canEdit(post)) return;
    st = { card, post, x0: e.clientX, y0: e.clientY, started: false, pid: e.pointerId, touch: e.pointerType !== 'mouse', t0: Date.now() };
    if (st.touch) {
      st.timer = setTimeout(() => { if (st && !st.moved) start(e); }, 350);
    }
  });
  const start = (e) => {
    st.started = true;
    view.dragging = true;
    const r = st.card.getBoundingClientRect();
    st.dx = st.x0 - r.left;
    st.dy = st.y0 - r.top;
    st.ghost = st.card.cloneNode(true);
    st.ghost.classList.add('drag-ghost');
    Object.assign(st.ghost.style, { width: r.width + 'px', left: r.left + 'px', top: r.top + 'px' });
    document.body.append(st.ghost);
    st.card.classList.add('drag-src');
    document.body.classList.add('is-dragging');
    if (navigator.vibrate && st.touch) navigator.vibrate(15);
  };
  const clearMarks = () => root.querySelectorAll('.drop-before, .drop-after, .drop-into').forEach((x) => x.classList.remove('drop-before', 'drop-after', 'drop-into'));
  window.addEventListener('pointermove', (e) => {
    if (!st || e.pointerId !== st.pid) return;
    const dist = Math.hypot(e.clientX - st.x0, e.clientY - st.y0);
    if (!st.started) {
      if (st.touch) { if (dist > 8) { st.moved = true; clearTimeout(st.timer); st = null; } return; }
      if (dist < 6) return;
      start(e);
    }
    e.preventDefault();
    st.ghost.style.left = e.clientX - st.dx + 'px';
    st.ghost.style.top = e.clientY - st.dy + 'px';
    // 找目標
    const el = document.elementFromPoint(e.clientX, e.clientY);
    clearMarks();
    st.target = null;
    if (!el) return;
    const tc = el.closest('.card');
    if (tc && tc !== st.card && root.contains(tc)) {
      const r = tc.getBoundingClientRect();
      const after = axis === 'x' ? e.clientX > r.left + r.width / 2 : e.clientY > r.top + r.height / 2;
      tc.classList.add(after ? 'drop-after' : 'drop-before');
      st.target = { id: tc.dataset.id, after };
      return;
    }
    const zone = el.closest('[data-section]');
    if (zone && root.contains(zone)) {
      zone.classList.add('drop-into');
      st.target = { section: zone.dataset.section };
    }
    // 邊緣自動捲動
    const sc = root.closest('.stage') || root;
    if (e.clientY > innerHeight - 60) sc.scrollBy(0, 14);
    else if (e.clientY < 120) sc.scrollBy(0, -14);
    const hs = root.querySelector('.columns') || root;
    if (e.clientX > innerWidth - 60) hs.scrollBy(14, 0);
    else if (e.clientX < 60) hs.scrollBy(-14, 0);
  }, { passive: false });
  const end = () => {
    if (!st) return;
    clearTimeout(st.timer);
    const s = st;
    st = null;
    if (!s.started) return;
    s.ghost.remove();
    s.card.classList.remove('drag-src');
    document.body.classList.remove('is-dragging');
    clearMarks();
    view.dragging = false;
    view.suppressClick = true;
    setTimeout(() => { view.suppressClick = false; }, 50);
    if (!s.target) { view.render(); return; }
    const all = view.visiblePosts();
    let sectionId, index;
    if (s.target.id) {
      const tp = view.s.posts.get(s.target.id);
      sectionId = tp.sectionId;
      const list = all.filter((p) => p.sectionId === sectionId && p.id !== s.post.id);
      index = list.findIndex((p) => p.id === tp.id) + (s.target.after ? 1 : 0);
      place(list, index, sectionId);
    } else {
      sectionId = s.target.section;
      const list = all.filter((p) => p.sectionId === sectionId && p.id !== s.post.id);
      place(list, list.length, sectionId);
    }
    function place(list, i, sec) {
      const prev = list[i - 1], next = list[i];
      let sort;
      if (prev && next) sort = (prev.sort + next.sort) / 2;
      else if (prev) sort = prev.sort + 1;
      else if (next) sort = next.sort - 1;
      else sort = 0;
      const patch = { sort };
      if (sec && sec !== s.post.sectionId) patch.sectionId = sec;
      view.updatePost(s.post, patch, '移動貼文').catch(() => {});
    }
  };
  window.addEventListener('pointerup', end);
  window.addEventListener('pointercancel', end);
  root.addEventListener('contextmenu', (e) => { if (view.dragging) e.preventDefault(); });
}

function groups(view, posts) {
  const secs = view.sections();
  if (secs.length <= 1) return [{ section: secs[0], posts }];
  return secs.map((s) => ({ section: s, posts: posts.filter((p) => p.sectionId === s.id) }))
    .filter((g) => g.posts.length || view.sync.canWrite);
}

function sectionHeader(view, s, count) {
  return h('div.group-head',
    h('h2', s.title || '（未命名分區）'), h('span.count', count),
    view.sync.canWrite ? h('button.icon-btn.sm', { title: '在此分區新增', onclick: () => view.newPost({ sectionId: s.id }) }, '＋') : null,
    view.sync.isAdmin ? h('button.icon-btn.sm', { title: '分區選單', onclick: (e) => sectionMenu(view, s, e.currentTarget) }, '⋯') : null,
  );
}

function sectionMenu(view, s, anchor) {
  const secs = view.sections();
  const i = secs.findIndex((x) => x.id === s.id);
  const move = (d) => {
    const other = secs[i + d];
    if (!other) return;
    const a = other.sort, b = s.sort;
    view.op('section.update', { id: s.id, sort: a === b ? a + d : a });
    view.op('section.update', { id: other.id, sort: b });
  };
  popMenu(anchor, [
    { label: '重新命名', icon: '✎', run: async () => { const t = await promptDialog('分區名稱', { value: s.title, maxlength: 120 }); if (t !== null) view.op('section.update', { id: s.id, title: t }); } },
    { label: '往前移', icon: '←', disabled: i === 0, run: () => move(-1) },
    { label: '往後移', icon: '→', disabled: i === secs.length - 1, run: () => move(1) },
    { label: '在右邊新增分區', icon: '＋', run: () => addSection(view, s.sort + 0.5) },
    '-',
    { label: '刪除分區', icon: '🗑', danger: true, disabled: secs.length <= 1, run: async () => {
      if (await confirmDialog(`刪除「${s.title}」？分區內的貼文會移到回收筒，可以再還原。`, { okText: '刪除', danger: true })) view.op('section.delete', { id: s.id }, '分區已刪除');
    } },
  ]);
}
async function addSection(view, sort) {
  const t = await promptDialog('新分區名稱', { value: '', placeholder: '例如：第二組', maxlength: 120, title: '新增分區' });
  if (t === null) return;
  view.op('section.create', { title: t || '新分區', sort });
}

function ensureRoot(stage, cls) {
  let root = stage.querySelector(':scope > .layout-' + cls);
  if (!root) {
    stage.innerHTML = '';
    stage.scrollTop = 0;
    root = h('div.layout.layout-' + cls);
    stage.append(root);
  }
  return root;
}

// ---------- 牆面（JS 瀑布流） ----------
const wall = {
  render(view, stage, posts) {
    const root = ensureRoot(stage, 'wall');
    root.innerHTML = '';
    const cw = CARD_W[view.board.postSize] || 270;
    const avail = Math.max(240, stage.clientWidth - 40);
    const n = Math.max(1, Math.floor((avail + 16) / (cw + 16)));
    for (const g of groups(view, posts)) {
      const block = h('section.group', { dataset: { section: g.section?.id || '' } });
      if (view.sections().length > 1) block.append(sectionHeader(view, g.section, g.posts.length));
      const cols = h('div.masonry', { style: { gridTemplateColumns: `repeat(${n}, ${cw}px)` } });
      const colEls = Array.from({ length: n }, () => h('div.m-col'));
      cols.append(...colEls);
      block.append(cols);
      root.append(block);
      const heights = new Array(n).fill(0);
      for (const p of g.posts) {
        const c = view.card(p);
        let k = 0;
        for (let i = 1; i < n; i++) if (heights[i] < heights[k] - 4) k = i;
        colEls[k].append(c);
        heights[k] += c.offsetHeight + 16;
      }
      if (!g.posts.length && view.sections().length > 1) block.append(h('div.group-empty', '這個分區還沒有貼文'));
    }
    if (!root._ro) {
      let lastW = stage.clientWidth;
      root._ro = new ResizeObserver(() => { if (Math.abs(stage.clientWidth - lastW) > 30) { lastW = stage.clientWidth; view.render(); } });
      root._ro.observe(stage);
    }
    enableSortDrag(view, root);
  },
  destroy(view) { const r = view.stage.querySelector('.layout-wall'); if (r && r._ro) r._ro.disconnect(); },
};

// ---------- 網格 ----------
const grid = {
  render(view, stage, posts) {
    const root = ensureRoot(stage, 'grid');
    root.innerHTML = '';
    for (const g of groups(view, posts)) {
      const block = h('section.group', { dataset: { section: g.section?.id || '' } });
      if (view.sections().length > 1) block.append(sectionHeader(view, g.section, g.posts.length));
      block.append(h('div.grid-wrap', g.posts.map((p) => view.card(p))));
      root.append(block);
    }
    enableSortDrag(view, root, { axis: 'x' });
  },
};

// ---------- 串流 ----------
const stream = {
  render(view, stage, posts) {
    const root = ensureRoot(stage, 'stream');
    root.innerHTML = '';
    for (const g of groups(view, posts)) {
      const block = h('section.group', { dataset: { section: g.section?.id || '' } });
      if (view.sections().length > 1) block.append(sectionHeader(view, g.section, g.posts.length));
      block.append(h('div.stream-wrap', g.posts.map((p) => view.card(p))));
      root.append(block);
    }
    enableSortDrag(view, root);
  },
};

// ---------- 欄位 ----------
const columns = {
  render(view, stage, posts) {
    const root = ensureRoot(stage, 'columns');
    const prevScroll = root.querySelector('.columns')?.scrollLeft || 0;
    root.innerHTML = '';
    const wrap = h('div.columns');
    for (const s of view.sections()) {
      const list = posts.filter((p) => p.sectionId === s.id);
      const head = h('header.col-head',
        h('h2', { title: view.sync.isAdmin ? '雙擊改名' : '', ondblclick: async () => {
          if (!view.sync.isAdmin) return;
          const t = await promptDialog('分區名稱', { value: s.title, maxlength: 120 });
          if (t !== null) view.op('section.update', { id: s.id, title: t });
        } }, s.title || '（未命名）'),
        h('span.count', list.length),
        view.sync.isAdmin ? h('button.icon-btn.sm', { title: '分區選單', onclick: (e) => sectionMenu(view, s, e.currentTarget) }, '⋯') : null,
      );
      const body = h('div.col-body', { dataset: { section: s.id } }, list.map((p) => view.card(p)));
      const add = view.sync.canWrite ? h('button.col-add', { onclick: () => view.newPost({ sectionId: s.id }) }, '＋ 新增貼文') : null;
      wrap.append(h('section.column', head, add, body));
    }
    if (view.sync.isAdmin) {
      wrap.append(h('button.column.add-col', { onclick: () => {
        const secs = view.sections();
        addSection(view, secs.length ? secs[secs.length - 1].sort + 1 : 0);
      } }, '＋ 新增分區'));
    }
    root.append(wrap);
    wrap.scrollLeft = prevScroll;
    enableSortDrag(view, root);
  },
};

// ---------- 畫布 ----------
const canvas = {
  render(view, stage, posts) {
    let st = view.layoutState.canvas;
    let root = stage.querySelector(':scope > .layout-canvas');
    if (!root || !st) {
      stage.innerHTML = '';
      st = view.layoutState.canvas = setupCanvas(view, stage);
      root = st.root;
    }
    // 卡片
    const keep = new Set();
    for (const p of posts) {
      const c = view.card(p);
      keep.add(c);
      c.style.left = p.x + 'px';
      c.style.top = p.y + 'px';
      c.style.width = (p.w || 240) + 'px';
      if (c.parentNode !== st.world) st.world.append(c);
      if (!c.querySelector('.connect-handle') && view.sync.canWrite) {
        c.append(h('span.connect-handle', { title: '拖曳到另一則貼文來連線', dataset: { handle: '1' } }));
      }
      if (!c.querySelector('.resize-handle') && view.sync.canEdit(p)) {
        c.append(h('span.resize-handle', { title: '拖曳調整寬度', dataset: { resize: '1' } }));
      }
    }
    for (const el of [...st.world.querySelectorAll(':scope > .card')]) if (!keep.has(el)) el.remove();
    st.posts = posts;
    requestAnimationFrame(() => drawConnectors(view, st));
    if (!posts.length && !st.world.querySelector('.canvas-hint')) {
      st.world.append(h('div.canvas-hint', { style: { left: '120px', top: '120px' } }, view.sync.canWrite ? '雙擊空白處新增貼文 ✨' : '還沒有貼文'));
    } else if (posts.length) st.world.querySelector('.canvas-hint')?.remove();
  },
  destroy(view) {
    const st = view.layoutState.canvas;
    if (st) { st.cleanup(); view.layoutState.canvas = null; }
  },
  placeCursor(view, el, cursor) {
    const st = view.layoutState.canvas;
    if (!st) return;
    if (el.parentNode !== st.world) st.world.append(el);
    el.style.transform = `translate(${cursor.x}px, ${cursor.y}px) scale(${1 / st.z})`;
  },
};

function setupCanvas(view, stage) {
  const hadSaved = !!store.get('cv:' + view.ctx.boardId);
  const saved = store.get('cv:' + view.ctx.boardId) || { x: 0, y: 0, z: 1 };
  const svgNS = 'http://www.w3.org/2000/svg';
  const svg = document.createElementNS(svgNS, 'svg');
  svg.classList.add('connectors');
  svg.innerHTML = '<defs><marker id="arrow" viewBox="0 0 10 10" refX="9" refY="5" markerWidth="7" markerHeight="7" orient="auto-start-reverse"><path d="M0,0 L10,5 L0,10 z" fill="currentColor"/></marker></defs><g class="lines"></g><path class="temp-line" d="" marker-end="url(#arrow)"/>';
  const world = h('div.canvas-world');
  world.append(svg);
  const zoomLbl = h('span.zoom-lbl');
  const controls = h('div.canvas-controls',
    h('button', { title: '縮小', onclick: () => zoomAt(st.z / 1.2) }, '－'),
    zoomLbl,
    h('button', { title: '放大', onclick: () => zoomAt(st.z * 1.2) }, '＋'),
    h('button', { title: '全部顯示', onclick: () => fit() }, '⤢'),
  );
  const root = h('div.layout.layout-canvas', world, controls);
  stage.append(root);
  const st = { root, world, svg, x: saved.x, y: saved.y, z: saved.z, posts: [] };
  const apply = () => {
    world.style.transform = `translate(${st.x}px, ${st.y}px) scale(${st.z})`;
    zoomLbl.textContent = Math.round(st.z * 100) + '%';
    root.style.backgroundPosition = `${st.x}px ${st.y}px`;
    root.style.backgroundSize = `${24 * st.z}px ${24 * st.z}px`;
    saveView();
  };
  const saveView = throttle(() => store.set('cv:' + view.ctx.boardId, { x: st.x, y: st.y, z: st.z }), 500);
  const toWorld = (cx, cy) => {
    const r = root.getBoundingClientRect();
    return { x: (cx - r.left - st.x) / st.z, y: (cy - r.top - st.y) / st.z };
  };
  st.toWorld = toWorld;
  function zoomAt(z, cx, cy) {
    const r = root.getBoundingClientRect();
    cx = cx ?? r.left + r.width / 2;
    cy = cy ?? r.top + r.height / 2;
    z = Math.max(0.2, Math.min(2.5, z));
    const w = toWorld(cx, cy);
    st.z = z;
    st.x = cx - r.left - w.x * z;
    st.y = cy - r.top - w.y * z;
    apply();
  }
  function fit() {
    const cards = [...world.querySelectorAll(':scope > .card')];
    if (!cards.length) { st.x = 0; st.y = 0; st.z = 1; apply(); return; }
    let x1 = Infinity, y1 = Infinity, x2 = -Infinity, y2 = -Infinity;
    for (const c of cards) {
      const x = parseFloat(c.style.left), y = parseFloat(c.style.top);
      x1 = Math.min(x1, x); y1 = Math.min(y1, y);
      x2 = Math.max(x2, x + c.offsetWidth); y2 = Math.max(y2, y + c.offsetHeight);
    }
    const r = root.getBoundingClientRect();
    const z = Math.max(0.2, Math.min(1.2, Math.min((r.width - 80) / (x2 - x1), (r.height - 80) / (y2 - y1))));
    st.z = z;
    st.x = (r.width - (x2 - x1) * z) / 2 - x1 * z;
    st.y = (r.height - (y2 - y1) * z) / 2 - y1 * z;
    apply();
  }
  apply();

  // 互動
  let mode = null; // pan | card | connect | resize | pinch
  let d = null;
  const pointers = new Map();
  // 游標同步：每 0.5 秒最多一次、移動超過 24px 才送（節省每日請求額度）
  let lastCursor = null;
  const sendCursor = throttle((p) => {
    if (lastCursor && Math.hypot(p.x - lastCursor.x, p.y - lastCursor.y) < 24) return;
    lastCursor = { x: p.x, y: p.y };
    view.sync.presence({ cursor: { x: Math.round(p.x), y: Math.round(p.y) } });
  }, 500);
  const sendMove = throttle((id, x, y) => view.sync.op('post.update', { id, x, y }).catch(() => {}), 150);

  const onDown = (e) => {
    pointers.set(e.pointerId, { x: e.clientX, y: e.clientY });
    if (pointers.size === 2) {
      const [a, b] = [...pointers.values()];
      mode = 'pinch';
      d = { dist: Math.hypot(a.x - b.x, a.y - b.y), z: st.z, cx: (a.x + b.x) / 2, cy: (a.y + b.y) / 2 };
      return;
    }
    if (e.button !== 0 && e.pointerType === 'mouse') return;
    const t = e.target;
    if (t.closest('.canvas-controls')) return;
    const card = t.closest('.card');
    if (t.dataset.handle && card) {
      mode = 'connect';
      d = { from: card.dataset.id };
      e.preventDefault();
      root.setPointerCapture(e.pointerId);
      return;
    }
    if (t.dataset.resize && card) {
      mode = 'resize';
      const p = view.s.posts.get(card.dataset.id);
      d = { card, post: p, x0: e.clientX, w0: card.offsetWidth };
      e.preventDefault();
      root.setPointerCapture(e.pointerId);
      return;
    }
    if (card) {
      if (t.closest('button, a, input, textarea, audio, video, label, .poll, .checklist, .grade')) return;
      const p = view.s.posts.get(card.dataset.id);
      if (!p || !view.sync.canEdit(p)) return;
      mode = 'card-pending';
      d = { card, post: p, x0: e.clientX, y0: e.clientY, px: p.x, py: p.y };
      return;
    }
    if (t.closest('.connector-hit')) return;
    mode = 'pan';
    d = { x0: e.clientX, y0: e.clientY, sx: st.x, sy: st.y };
    root.classList.add('panning');
    root.setPointerCapture(e.pointerId);
  };
  const onMove = (e) => {
    if (pointers.has(e.pointerId)) pointers.set(e.pointerId, { x: e.clientX, y: e.clientY });
    sendCursor(toWorld(e.clientX, e.clientY));
    if (!mode) return;
    if (mode === 'pinch' && pointers.size === 2) {
      const [a, b] = [...pointers.values()];
      const dist = Math.hypot(a.x - b.x, a.y - b.y);
      zoomAt(d.z * (dist / d.dist), d.cx, d.cy);
      return;
    }
    if (mode === 'pan') {
      st.x = d.sx + (e.clientX - d.x0);
      st.y = d.sy + (e.clientY - d.y0);
      apply();
      return;
    }
    if (mode === 'card-pending') {
      if (Math.hypot(e.clientX - d.x0, e.clientY - d.y0) < 4) return;
      mode = 'card';
      view.dragging = true;
      d.card.classList.add('moving');
      d.card.style.zIndex = 50;
      try { root.setPointerCapture(e.pointerId); } catch {}
    }
    if (mode === 'card') {
      const nx = Math.round(d.px + (e.clientX - d.x0) / st.z);
      const ny = Math.round(d.py + (e.clientY - d.y0) / st.z);
      d.card.style.left = nx + 'px';
      d.card.style.top = ny + 'px';
      d.nx = nx; d.ny = ny;
      sendMove(d.post.id, nx, ny);
      drawConnectors(view, st);
      return;
    }
    if (mode === 'resize') {
      const w = Math.max(140, Math.min(900, Math.round(d.w0 + (e.clientX - d.x0) / st.z)));
      d.card.style.width = w + 'px';
      d.w = w;
      drawConnectors(view, st);
      return;
    }
    if (mode === 'connect') {
      const fromEl = world.querySelector(`.card[data-id="${d.from}"]`);
      if (!fromEl) return;
      const a = center(fromEl);
      const b = toWorld(e.clientX, e.clientY);
      svg.querySelector('.temp-line').setAttribute('d', `M${a.x},${a.y} L${b.x},${b.y}`);
      world.querySelectorAll('.connect-target').forEach((x) => x.classList.remove('connect-target'));
      const over = document.elementFromPoint(e.clientX, e.clientY)?.closest('.card');
      if (over && over.dataset.id !== d.from) over.classList.add('connect-target');
    }
  };
  const onUp = (e) => {
    pointers.delete(e.pointerId);
    if (mode === 'pinch') { if (pointers.size < 2) mode = null; return; }
    if (mode === 'pan') root.classList.remove('panning');
    if (mode === 'card') {
      d.card.classList.remove('moving');
      d.card.style.zIndex = '';
      view.dragging = false;
      view.suppressClick = true;
      setTimeout(() => { view.suppressClick = false; }, 50);
      if (d.nx !== undefined) {
        const p = d.post;
        const before = { x: d.px, y: d.py };
        const after = { x: d.nx, y: d.ny };
        setTimeout(() => {
          view.sync.op('post.update', { id: p.id, ...after }).catch(() => {});
          view.pushUndo({ label: '移動貼文', undo: () => view.sync.op('post.update', { id: p.id, ...before }), redo: () => view.sync.op('post.update', { id: p.id, ...after }) });
        }, 160);
      }
    }
    if (mode === 'resize' && d.w) {
      view.suppressClick = true;
      setTimeout(() => { view.suppressClick = false; }, 50);
      view.updatePost(d.post, { w: d.w }, '調整寬度').catch(() => {});
    }
    if (mode === 'connect') {
      svg.querySelector('.temp-line').setAttribute('d', '');
      world.querySelectorAll('.connect-target').forEach((x) => x.classList.remove('connect-target'));
      const over = document.elementFromPoint(e.clientX, e.clientY)?.closest('.card');
      if (over && over.dataset.id !== d.from) {
        view.op('connector.create', { from: d.from, to: over.dataset.id }).then((r) => {
          const id = r.id;
          view.pushUndo({ label: '新增連線', undo: () => view.sync.op('connector.delete', { id }), redo: () => Promise.resolve() });
        }).catch(() => {});
      }
    }
    mode = null;
    d = null;
  };
  const onWheel = (e) => {
    e.preventDefault();
    if (e.ctrlKey || e.metaKey) zoomAt(st.z * Math.exp(-e.deltaY * 0.01), e.clientX, e.clientY);
    else { st.x -= e.deltaX; st.y -= e.deltaY; apply(); }
  };
  const onDbl = (e) => {
    if (e.target.closest('.card, .canvas-controls, .connector-hit')) return;
    const w = toWorld(e.clientX, e.clientY);
    view.newPost({ x: Math.round(w.x - 120), y: Math.round(w.y - 40) });
  };
  root.addEventListener('pointerdown', onDown);
  root.addEventListener('pointermove', onMove);
  root.addEventListener('pointerup', onUp);
  root.addEventListener('pointercancel', onUp);
  root.addEventListener('wheel', onWheel, { passive: false });
  root.addEventListener('dblclick', onDbl);
  st.cleanup = () => {};
  st.fit = fit;
  if (!hadSaved) setTimeout(fit, 80);
  return st;
}

function center(el) {
  return { x: parseFloat(el.style.left) + el.offsetWidth / 2, y: parseFloat(el.style.top) + el.offsetHeight / 2 };
}
// 線段與矩形邊框的交點（讓箭頭停在卡片邊緣）
function edgePoint(el, toward) {
  const c = center(el);
  const hw = el.offsetWidth / 2 + 4, hh = el.offsetHeight / 2 + 4;
  const dx = toward.x - c.x, dy = toward.y - c.y;
  if (!dx && !dy) return c;
  const s = Math.min(hw / Math.abs(dx || 1e-9), hh / Math.abs(dy || 1e-9));
  return { x: c.x + dx * s, y: c.y + dy * s };
}
function drawConnectors(view, st) {
  const g = st.svg.querySelector('.lines');
  g.innerHTML = '';
  const svgNS = 'http://www.w3.org/2000/svg';
  for (const c of view.s.connectors.values()) {
    const a = st.world.querySelector(`.card[data-id="${c.from}"]`);
    const b = st.world.querySelector(`.card[data-id="${c.to}"]`);
    if (!a || !b) continue;
    const ca = center(a), cb = center(b);
    const p1 = edgePoint(a, cb), p2 = edgePoint(b, ca);
    const mx = (p1.x + p2.x) / 2, my = (p1.y + p2.y) / 2;
    const dx = p2.x - p1.x, dy = p2.y - p1.y;
    const bend = 0.12;
    const qx = mx - dy * bend, qy = my + dx * bend;
    const d = `M${p1.x},${p1.y} Q${qx},${qy} ${p2.x},${p2.y}`;
    const path = document.createElementNS(svgNS, 'path');
    path.setAttribute('d', d);
    path.setAttribute('class', 'connector');
    path.setAttribute('marker-end', 'url(#arrow)');
    const hit = document.createElementNS(svgNS, 'path');
    hit.setAttribute('d', d);
    hit.setAttribute('class', 'connector-hit');
    hit.addEventListener('click', (e) => {
      e.stopPropagation();
      const anchor = { getBoundingClientRect: () => ({ left: e.clientX, right: e.clientX, top: e.clientY, bottom: e.clientY }) };
      popMenu(anchor, [
        { label: '編輯文字', icon: '✎', run: async () => { const t = await promptDialog('連線文字', { value: c.label, maxlength: 60 }); if (t !== null) view.op('connector.update', { id: c.id, label: t }); } },
        { label: '刪除連線', icon: '🗑', danger: true, run: () => view.op('connector.delete', { id: c.id }) },
      ], { align: 'left' });
    });
    g.append(path, hit);
    if (c.label) {
      const tx = (p1.x + 2 * qx + p2.x) / 4, ty = (p1.y + 2 * qy + p2.y) / 4;
      const text = document.createElementNS(svgNS, 'text');
      text.setAttribute('x', tx);
      text.setAttribute('y', ty);
      text.setAttribute('class', 'connector-label');
      text.textContent = c.label;
      g.append(text);
    }
  }
}

// ---------- 時間軸 ----------
const timeline = {
  render(view, stage, posts) {
    const root = ensureRoot(stage, 'timeline');
    const prev = root.querySelector('.tl-scroll')?.scrollLeft || 0;
    root.innerHTML = '';
    const dated = posts.filter((p) => p.date).sort((a, b) => a.date.localeCompare(b.date) || a.sort - b.sort);
    const undated = posts.filter((p) => !p.date);
    const track = h('div.tl-track');
    dated.forEach((p, i) => {
      track.append(h('div.tl-item' + (i % 2 ? '.below' : '.above'),
        h('div.tl-date', fmtDate(p.date)),
        h('div.tl-dot', { style: { background: `var(--pc-${p.color || 'default'}, var(--accent))` } }),
        h('div.tl-card', view.card(p)),
      ));
    });
    if (view.sync.canWrite) {
      track.append(h('div.tl-item.add', h('button.tl-add', { onclick: () => view.newPost({ date: new Date().toISOString().slice(0, 10) }) }, '＋ 新增事件')));
    }
    track.prepend(h('div.tl-line'));
    const sc = h('div.tl-scroll', track);
    root.append(sc);
    sc.scrollLeft = prev;
    if (!root._wheel) {
      root._wheel = true;
      root.addEventListener('wheel', (e) => {
        const s = root.querySelector('.tl-scroll');
        if (s && Math.abs(e.deltaY) > Math.abs(e.deltaX) && !e.target.closest('.card-body')) { s.scrollLeft += e.deltaY; e.preventDefault(); }
      }, { passive: false });
    }
    if (undated.length) {
      root.append(h('section.tl-undated', h('h3', `未設定日期（${undated.length}）`), h('div.grid-wrap', undated.map((p) => view.card(p)))));
    }
  },
};

// ---------- 地圖 ----------
let leafletLoading = null;
function loadLeaflet() {
  if (window.L) return Promise.resolve(window.L);
  if (!leafletLoading) {
    leafletLoading = new Promise((resolve, reject) => {
      const css = h('link', { rel: 'stylesheet', href: '/vendor/leaflet/leaflet.css' });
      document.head.append(css);
      const s = h('script', { src: '/vendor/leaflet/leaflet.js' });
      s.onload = () => resolve(window.L);
      s.onerror = reject;
      document.head.append(s);
    });
  }
  return leafletLoading;
}
export { loadLeaflet };

const map = {
  render(view, stage, posts) {
    let st = view.layoutState.map;
    let root = stage.querySelector(':scope > .layout-map');
    if (!root) {
      stage.innerHTML = '';
      root = h('div.layout.layout-map', h('div.map-el'), h('aside.map-side'));
      stage.append(root);
      st = view.layoutState.map = { root, markers: new Map(), ready: false };
      root.querySelector('.map-el').append(h('div.loading', h('div.spinner'), '載入地圖中…'));
      loadLeaflet().then((L) => {
        const el = root.querySelector('.map-el');
        el.innerHTML = '';
        const saved = store.get('mv:' + view.ctx.boardId);
        st.map = L.map(el, { zoomControl: true, worldCopyJump: true }).setView(saved ? [saved.lat, saved.lng] : [23.7, 121], saved ? saved.z : 7);
        L.tileLayer('https://{s}.tile.openstreetmap.org/{z}/{x}/{y}.png', {
          maxZoom: 19, attribution: '&copy; OpenStreetMap',
        }).addTo(st.map);
        st.map.on('moveend', () => { const c = st.map.getCenter(); store.set('mv:' + view.ctx.boardId, { lat: c.lat, lng: c.lng, z: st.map.getZoom() }); });
        st.map.on('click', (e) => {
          if (!view.sync.canWrite) return;
          view.newPost({ lat: +e.latlng.lat.toFixed(6), lng: +e.latlng.lng.toFixed(6) });
        });
        st.ready = true;
        st.L = L;
        map.render(view, stage, view.visiblePosts());
        if (!saved) {
          const pts = view.visiblePosts().filter((p) => p.lat !== null && p.lng !== null);
          if (pts.length) st.map.fitBounds(pts.map((p) => [p.lat, p.lng]), { padding: [60, 60], maxZoom: 14 });
        }
      }).catch(() => { root.querySelector('.map-el').innerHTML = '<p class="muted" style="padding:20px">地圖載入失敗，請檢查網路。</p>'; });
    }
    // 側欄
    const side = root.querySelector('.map-side');
    side.innerHTML = '';
    const located = posts.filter((p) => p.lat !== null && p.lng !== null);
    const unloc = posts.filter((p) => p.lat === null || p.lng === null);
    side.append(h('div.map-tip', view.sync.canWrite ? '👆 點地圖任一處即可在該地點新增貼文' : '點圖釘看貼文'));
    side.append(h('h3', `📍 地點（${located.length}）`));
    for (const p of located) {
      side.append(h('button.map-list-item', { onclick: () => { st.map && st.map.flyTo([p.lat, p.lng], Math.max(st.map.getZoom(), 13)); view.openDetail(p.id); } },
        h('span.dot', { style: { background: colorFor(p.color || p.id) } }), h('span', p.title || p.place || plain(p.body).slice(0, 30) || '（無標題）')));
    }
    if (unloc.length) {
      side.append(h('h3', `未定位（${unloc.length}）`));
      for (const p of unloc) side.append(view.card(p));
    }
    if (!st.ready) return;
    // 圖釘
    const L = st.L;
    const seen = new Set();
    for (const p of located) {
      seen.add(p.id);
      const ver = `${p.updatedAt}|${p.color}|${p.title}`;
      let m = st.markers.get(p.id);
      if (m && m._ver === ver) continue;
      if (m) m.remove();
      const icon = L.divIcon({
        className: 'pin-icon',
        html: `<div class="pin c-${p.color || 'default'}"><span>${escapeHtml((p.title || p.place || '📍').slice(0, 14))}</span></div>`,
        iconSize: null,
        iconAnchor: [0, 0],
      });
      m = L.marker([p.lat, p.lng], { icon, draggable: view.sync.canEdit(p) }).addTo(st.map);
      m._ver = ver;
      m.on('click', () => view.openDetail(p.id));
      m.on('dragend', () => { const ll = m.getLatLng(); view.updatePost(p, { lat: +ll.lat.toFixed(6), lng: +ll.lng.toFixed(6) }, '移動圖釘').catch(() => {}); });
      st.markers.set(p.id, m);
    }
    for (const [id, m] of st.markers) if (!seen.has(id)) { m.remove(); st.markers.delete(id); }
    setTimeout(() => st.map.invalidateSize(), 50);
  },
  destroy(view) {
    const st = view.layoutState.map;
    if (st && st.map) st.map.remove();
    view.layoutState.map = null;
  },
};
function escapeHtml(s) { return String(s).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c])); }

// ---------- 表格 ----------
const table = {
  render(view, stage, posts) {
    const root = ensureRoot(stage, 'table');
    root.innerHTML = '';
    const st = view.layoutState.table || (view.layoutState.table = { key: null, dir: 1 });
    const secName = new Map(view.sections().map((s) => [s.id, s.title]));
    const showAuthor = view.board.showAuthor || view.sync.isAdmin;
    const cols = [
      { k: 'color', t: '', v: (p) => p.color || '' },
      { k: 'title', t: '標題', v: (p) => p.title || '' },
      { k: 'body', t: '內容', v: (p) => plain(p.body) },
      { k: 'att', t: '附件', v: (p) => (p.att ? attLabel(p.att) : '') },
      view.sections().length > 1 ? { k: 'section', t: '分區', v: (p) => secName.get(p.sectionId) || '' } : null,
      showAuthor ? { k: 'author', t: '作者', v: (p) => p.authorName || '匿名' } : null,
      view.board.reactions !== 'none' ? { k: 'score', t: '反應', v: (p) => view.sync.reactionsFor(p.id).score, num: true } : null,
      { k: 'comments', t: '留言', v: (p) => view.sync.commentsFor(p.id).length, num: true },
      { k: 'date', t: '日期', v: (p) => p.date || '' },
      { k: 'createdAt', t: '建立時間', v: (p) => p.createdAt, fmt: (v) => new Date(v).toLocaleString(), num: true },
    ].filter(Boolean);
    let rows = posts.slice();
    if (st.key) {
      const c = cols.find((x) => x.k === st.key);
      if (c) rows.sort((a, b) => { const x = c.v(a), y = c.v(b); return (c.num ? x - y : String(x).localeCompare(String(y), 'zh-Hant')) * st.dir; });
    }
    const thead = h('thead', h('tr', cols.map((c) => h('th', {
      class: st.key === c.k ? 'sorted' : '',
      onclick: () => { if (st.key === c.k) st.dir *= -1; else { st.key = c.k; st.dir = 1; } table.render(view, stage, posts); },
    }, c.t, st.key === c.k ? (st.dir > 0 ? ' ▲' : ' ▼') : ''))));
    const tbody = h('tbody', rows.map((p) => h('tr' + (p.status === 'pending' ? '.pending' : ''), { onclick: () => view.openDetail(p.id) },
      cols.map((c) => {
        const v = c.v(p);
        if (c.k === 'color') return h('td', h('span.color-dot.c-' + (v || 'default')));
        if (c.k === 'body') return h('td.body-cell', String(v).slice(0, 140));
        return h('td', c.fmt ? c.fmt(v) : (typeof v === 'number' && !Number.isInteger(v) ? v.toFixed(1) : String(v)));
      }))));
    root.append(h('div.table-wrap', h('table.data-table', thead, tbody)));
    if (view.sync.canWrite) root.append(h('button.btn.ghost.table-add', { onclick: () => view.newPost() }, '＋ 新增一列'));
  },
};
function attLabel(a) {
  return { image: '🖼 圖片', drawing: '🎨 手繪', video: '🎬 影片', audio: '🎙 錄音', file: '📄 ' + (a.name || '檔案'), link: '🔗 ' + (a.title || a.url), poll: '📊 投票', checklist: '☑ 清單' }[a.type] || '';
}

export const LAYOUTS = { wall, grid, stream, columns, canvas, timeline, map, table };
