import { ico } from './icons.js';
// 看板頁面
import { badUrl, friendlyError, backToTop, motionLogo, daysLeft, EXPIRE_WARN_DAYS, fmtDay } from './util.js';
import { $, $$, h, esc, toast, modal, confirmDialog, promptDialog, popMenu, closeMenus, timeAgo, fmtDate, throttle, debounce,
  copyText, colorFor, initials, store, youtubeId, fileSize, uid } from './util.js';
import { md, plain } from './md.js';
import * as cls from './classroom.js';
import { exportXlsx, exportMediaDialog } from './export.js';
import { skinDialog } from './skin.js';
import { FORMATS, POST_COLORS, wallpaperCss, wallpaperDark } from './templates.js';
import { LAYOUTS } from './layouts.js';
import { openComposer } from './composer.js';
import { openSettings } from './settings.js';
import * as tools from './tools.js';

export const errMsg = (e) => friendlyError(e && e.message);

export class BoardView {
  constructor(root, sync, ctx) {
    this.root = root;
    this.sync = sync;
    this.ctx = ctx; // { boardId, key, name, pw }
    this.cards = new Map();
    this.dirty = new Set();
    this.query = '';
    this.filter = { color: null, mine: false, pending: false, author: null };
    this.undoStack = [];
    this.redoStack = [];
    this.layoutState = {}; // 各格式自己保存的狀態（畫布視角、地圖實例…）
    this.hiddenSpotlight = null;
    this.cursors = new Map();
    this.cleanups = [];
    // 分組連結 ?section=… 只顯示單一分區；繳交連結 ?mode=submit 只顯示自己的貼文
    const qs = new URLSearchParams(location.search);
    this.focusSection = qs.get('section') || null;
    this.submitMode = qs.get('mode') === 'submit';
    this.buildShell();
    this.bind();
    this.classroom = cls.mountClassroom(this);
  }

  get s() { return this.sync.state; }
  mdHtml(t) { return md(t); }
  get board() { return this.s.board; }

  destroy() {
    this.cleanups.forEach((f) => f());
    for (const L of Object.values(LAYOUTS)) L.destroy && L.destroy(this);
    this.sync.close();
    clearInterval(this.timerTick);
  }

  // ---------- 外框 ----------
  buildShell() {
    this.root.innerHTML = '';
    this.el = h('div.board-page');
    this.header = h('header.board-head');
    this.stage = h('main.stage', { tabIndex: -1 });
    this.toTop = backToTop(this.stage, { offset: 900, className: 'board-top' });
    this.statusEl = h('div.conn-status');
    this.fab = h('button.fab', { title: '新增貼文 (N)', 'aria-label': '新增貼文', onclick: () => this.newPost() }, h('span', '＋'));
    this.typingEl = h('div.typing-bar');
    this.timerEl = h('div.timer-pill', { hidden: true });
    this.bannerEl = h('div.board-banner', { hidden: true });
    this.el.append(this.header, this.bannerEl, this.stage, this.fab, this.toTop, this.typingEl, this.timerEl, this.statusEl);
    this.root.append(this.el);
    this.stage.append(h('div.loading', h('div.spinner'), '連線中…'));
  }

  renderHeader() {
    const b = this.board;
    const sync = this.sync;
    const pending = [...this.s.posts.values()].filter((p) => p.status === 'pending' && !p.deletedAt).length;
    const trash = [...this.s.posts.values()].filter((p) => p.deletedAt).length;
    const presence = [...this.s.presence.values()];
    const uniq = new Map();
    for (const u of presence) if (!uniq.has(u.cid)) uniq.set(u.cid, u);
    const people = [...uniq.values()];

    // 橫幅
    const showBanner = !!b.cover && b.showBanner !== false;
    this.bannerEl.hidden = !showBanner;
    this.bannerEl.innerHTML = '';
    if (showBanner) {
      this.bannerEl.style.backgroundImage = `url("${b.cover}")`;
      if (sync.isAdmin) this.bannerEl.append(h('button.banner-edit', { onclick: () => openSettings(this, 'basic') }, '🏞 更換橫幅'));
    }
    this.header.innerHTML = '';
    const titleBox = h('div.head-title',
      h('a.home-link', { href: '/', title: '回首頁', 'aria-label': '回首頁', onclick: (e) => { e.preventDefault(); this.ctx.goHome(); } }, '‹'),
      h('button.board-icon', { title: sync.isAdmin ? '更換圖示' : '', disabled: !sync.isAdmin, onclick: () => sync.isAdmin && openSettings(this, 'basic') }, b.icon || '📌'),
      h('div.title-text',
        h('h1', { title: b.title }, b.title),
        b.description ? h('p.desc', { html: md(b.description) }) : null,
      ),
    );
    const flags = h('div.head-flags',
      b.frozen ? h('span.flag.warn', { title: '看板已凍結' }, '❄ 已凍結') : null,
      b.hiddenUntilReveal ? h('span.flag', { title: '只有自己看得到自己的貼文，等老師揭曉' }, '🙈 隱藏作答') : null,
      b.moderation ? h('span.flag', { title: '貼文需經核准' }, '🛡 審核中') : null,
      b.voteBudget > 0 && b.reactions !== 'none' ? h('span.flag.accent', { title: '投票預算' }, `🗳 剩 ${Math.max(0, b.voteBudget - sync.votesUsed())} 票`) : null,
    );
    const avatars = h('button.avatars', { title: '線上名單', onclick: (e) => this.showPeople(e.currentTarget) },
      people.slice(0, 5).map((u) => h('span.avatar', { style: { background: colorFor(u.cid) }, title: u.name }, initials(u.name))),
      people.length > 5 ? h('span.avatar.more', '+' + (people.length - 5)) : null,
      h('span.online-count', `${people.length} 人在線`),
    );
    const btn = (icon, label, onclick, extra = {}) => h('button.head-btn', { title: label, 'aria-label': label, onclick, ...extra }, h('span.ico', ico(icon)), h('span.lbl', label));
    const searchInput = h('input.search-input', {
      type: 'search', placeholder: '搜尋貼文…（/）', value: this.query,
      oninput: debounce((e) => { this.query = e.target.value.trim(); this.render(true); }, 120),
    });
    this.searchInput = searchInput;
    const actions = h('div.head-actions',
      h('div.search-box', h('span.ico', ico('🔍', 16)), searchInput),
      btn('⚲', '篩選', (e) => this.filterMenu(e.currentTarget), { class: this.filterActive() ? 'on' : '' }),
      btn('🔗', '分享', () => tools.openShare(this)),
      sync.isAdmin ? btn('▶', '播放', () => tools.slideshow(this)) : null,
      cls.handButton(this),
      sync.isAdmin ? btn('🧰', '課堂工具', (e) => this.toolsMenu(e.currentTarget)) : null,
      sync.isAdmin && pending ? btn('🛡', `待審 ${pending}`, () => { this.filter.pending = !this.filter.pending; this.render(true); this.renderHeader(); }, { class: 'badge-btn' + (this.filter.pending ? ' on' : '') }) : null,
      sync.isAdmin ? btn('⚙', '設定', () => openSettings(this)) : null,
      btn('⋯', '更多', (e) => this.moreMenu(e.currentTarget, trash)),
    );
    const focusSec = this.focusSection && this.s.sections.get(this.focusSection);
    if (focusSec || this.submitMode) {
      flags.append(h('span.flag.accent', { title: '你是透過專屬連結進入的' }, this.submitMode ? '📥 繳交模式：只顯示你自己的貼文' : `👥 只顯示「${focusSec.title || '分區'}」`),
        h('button.flag.link', { onclick: () => { this.focusSection = null; this.submitMode = false; history.replaceState(null, '', location.pathname); this.cards.clear(); this.renderHeader(); this.render(true); } }, sync.isAdmin ? '顯示全部' : ''));
      if (!sync.isAdmin) flags.lastChild.remove();
    }
    this.el.classList.toggle('submit-mode', this.submitMode && !sync.isAdmin);
    this.header.append(titleBox, flags, avatars, actions);
    this.fab.hidden = !sync.canWrite;
  }

  filterActive() { const f = this.filter; return !!(f.color !== null || f.mine || f.pending || f.author); }

  filterMenu(anchor) {
    const f = this.filter;
    const colors = h('div.menu-colors', POST_COLORS.map((c) => h('button.swatch.c-' + (c.id || 'default') + (f.color === c.id ? '.active' : ''), {
      title: c.name, onclick: () => { f.color = f.color === c.id ? null : c.id; closeMenus(); this.render(true); this.renderHeader(); },
    })));
    const authors = new Map();
    for (const p of this.s.posts.values()) if (p.authorName && !p.deletedAt) authors.set(p.authorId, p.authorName);
    popMenu(anchor, [
      { label: '只看我的貼文', icon: f.mine ? '☑' : '☐', run: () => { f.mine = !f.mine; this.render(true); this.renderHeader(); } },
      this.sync.isAdmin ? { label: '只看待審核', icon: f.pending ? '☑' : '☐', run: () => { f.pending = !f.pending; this.render(true); this.renderHeader(); } } : null,
      '-',
      { custom: h('div.menu-label', '依顏色') },
      { custom: colors },
      authors.size ? '-' : null,
      ...(authors.size ? [{ custom: h('div.menu-label', '依作者') }, ...[...authors].slice(0, 30).map(([id, name]) => ({
        label: name, icon: f.author === id ? '●' : '○', run: () => { f.author = f.author === id ? null : id; this.render(true); this.renderHeader(); },
      }))] : []),
      '-',
      { label: '清除篩選', icon: '✕', disabled: !this.filterActive(), run: () => { this.filter = { color: null, mine: false, pending: false, author: null }; this.render(true); this.renderHeader(); } },
    ].filter(Boolean));
  }

  toolsMenu(anchor) {
    const admin = this.sync.isAdmin;
    const s = this.s;
    popMenu(anchor, [
      { custom: h('div.menu-head', '互動') , hidden: !admin },
      { label: s.quiz ? '快問快答（進行中）' : '快問快答', icon: '❓', hidden: !admin, run: () => cls.quizDialog(this) },
      { label: s.review ? '觀摩互評（進行中）' : '觀摩互評', icon: '✍', hidden: !admin, run: () => cls.reviewStartDialog(this) },
      { label: s.review && s.review.tasks.length ? '我的互評任務' : null, icon: '✍', hidden: admin || !(s.review && s.review.tasks.length), run: () => cls.reviewForm(this, s.review.tasks.find((id) => !s.review.done[id]) || s.review.tasks[0]) },
      { label: s.attention ? '解除畫面鎖定' : '請看前面（鎖定畫面）', icon: '👀', hidden: !admin, run: () => cls.attentionToggle(this) },
      { label: `舉手名單${s.hands && s.hands.length ? `（${s.hands.length}）` : ''}`, icon: '✋', hidden: !admin, run: () => cls.handsPanelOpen(this) },
      { label: this.board.handsEnabled ? '關閉學生舉手' : '開放學生舉手', icon: '🙋', hidden: !admin, run: () => this.updateBoard({ handsEnabled: !this.board.handsEnabled }, this.board.handsEnabled ? '已關閉舉手' : '已開放舉手') },
      { label: '團隊計分板', icon: '🏆', hidden: !admin, run: () => cls.scoreboardDialog(this) },
      '-',
      { custom: h('div.menu-head', '小工具') },
      { label: '倒數計時器', icon: '⏱', hidden: !admin, run: () => tools.timerDialog(this) },
      { label: '隨機分組', icon: '👥', run: () => cls.groupsDialog(this) },
      { label: '名字輪盤', icon: '🎡', run: () => cls.wheelDialog(this) },
      { label: '隨機抽一則貼文', icon: '🎲', run: () => tools.randomPick(this) },
      { label: '噪音計', icon: '🔊', run: () => cls.noiseMeter() },
      { label: '文字雲', icon: '☁', run: () => tools.wordCloud(this) },
      { label: '統計與排行', icon: '📊', run: () => tools.stats(this) },
      { label: '播放模式', icon: '▶', hint: 'P', run: () => tools.slideshow(this) },
      '-',
      { label: this.board.hiddenUntilReveal ? '揭曉所有貼文' : '開啟隱藏作答', icon: this.board.hiddenUntilReveal ? '🎉' : '🙈', hidden: !admin,
        run: () => this.updateBoard({ hiddenUntilReveal: !this.board.hiddenUntilReveal }, this.board.hiddenUntilReveal ? '已揭曉！' : '已開啟隱藏作答') },
      { label: this.board.frozen ? '解除凍結' : '凍結看板', icon: '❄', hidden: !admin,
        run: () => this.updateBoard({ frozen: !this.board.frozen }, this.board.frozen ? '已解除凍結' : '看板已凍結') },
    ]);
  }

  moreMenu(anchor, trashCount) {
    const admin = this.sync.isAdmin;
    popMenu(anchor, [
      { label: '更改我的名字', icon: '🙂', hidden: !!this.ctx.user, run: () => this.changeName() },
      { label: '把看板加入我的帳號', icon: '👑', hidden: !(admin && this.ctx.key && this.ctx.user && !this.s.owner.claimed), run: () => this.ctx.claim() },
      { label: '複製看板連結', icon: '🔗', run: () => copyText(location.origin + '/b/' + this.ctx.boardId) },
      { label: '網站風格', icon: '🎨', run: () => skinDialog() },
      { label: '使用說明', icon: '📖', hidden: !admin, run: () => window.open('/guide/', '_blank') },
      '-',
      { label: '課後匯出（Excel 全部資料）', icon: '📗', hidden: !admin, run: () => exportXlsx(this) },
      { label: '匯出學生作品（圖片 ZIP／PDF）', icon: '🖼', hidden: !admin, run: () => exportMediaDialog(this) },
      { label: '匯出 CSV', icon: '⬇', hidden: !admin, run: () => tools.exportCSV(this) },
      { label: '列印／存成 PDF', icon: '🖨', hidden: !admin, run: () => tools.printBoard(this) },
      { label: '匯出完整備份（JSON）', icon: '💾', hidden: !admin, run: () => tools.exportJSON(this) },
      { label: '複製成新看板', icon: '⎘', hidden: !admin, run: () => tools.duplicateBoard(this) },
      '-',
      { label: `資源回收筒${trashCount ? `（${trashCount}）` : ''}`, icon: '🗑', hidden: !admin, run: () => this.openTrash() },
      { label: '復原', icon: '↶', hint: 'Ctrl+Z', disabled: !this.undoStack.length, run: () => this.undo() },
      { label: '重做', icon: '↷', hint: 'Ctrl+Y', disabled: !this.redoStack.length, run: () => this.redo() },
      { label: '鍵盤快捷鍵', icon: '⌨', hint: '?', hidden: !admin || matchMedia('(pointer: coarse)').matches, run: () => tools.shortcuts() },
    ]);
  }

  showPeople(anchor) {
    const list = [...this.s.presence.values()];
    const uniq = new Map();
    for (const u of list) if (!uniq.has(u.cid)) uniq.set(u.cid, u);
    popMenu(anchor, [...uniq.values()].map((u) => ({
      custom: h('div.person', h('span.avatar', { style: { background: colorFor(u.cid) } }, initials(u.name)),
        h('span', u.name + (u.cid === this.sync.cid ? '（你）' : '')), u.role === 'admin' ? h('span.role', '管理者') : null),
    })), { align: 'right' });
  }

  async changeName() {
    const name = await promptDialog('你想在這個看板顯示什麼名字？', { value: this.sync.name, title: '更改名字', maxlength: 30 });
    if (name === null || !name.trim()) return;
    this.sync.name = name.trim();
    store.set('name', this.sync.name);
    this.sync.presence({ name: this.sync.name });
    const me = [...this.s.presence.values()].find((u) => u.sid === this.s.you.sid);
    if (me) me.name = this.sync.name;
    this.s.you.name = this.sync.name;
    this.renderHeader();
    toast('名字已更新');
  }

  // 快到保存期限：提醒老師（每個看板開一次提醒一次）
  expireNotice() {
    const n = daysLeft(this.board && this.board.expiresAt);
    if (!this.sync.isAdmin || n === null || n > EXPIRE_WARN_DAYS || this._expireNoted) return;
    this._expireNoted = true;
    toast(`這個看板只保存到 ${fmtDay(this.board.expiresAt)}（${n <= 0 ? '今天到期' : `還有 ${n} 天`}）。想保留請到「設定 → 保存期限」延後日期，或先下載學生作品。`,
      { ms: 12000, action: { label: '下載作品', run: () => this.openExport() } });
  }
  openExport() { exportMediaDialog(this); }

  // ---------- 事件綁定 ----------
  bind() {
    const sync = this.sync;
    const on = (t, f) => this.cleanups.push(sync.on(t, f));
    on('kicked', (reason) => this.ctx.kicked && this.ctx.kicked(reason));
    on('owner', () => this.renderHeader());
    on('status', (st) => {
      this.statusEl.className = 'conn-status ' + st;
      this.statusEl.textContent = st === 'online' ? '' : st === 'connecting' ? '連線中…' : '離線，正在重新連線…';
    });
    on('snapshot', () => {
      this.cards.clear();
      this.applyTheme();
      this.renderHeader();
      this.render(true);
      this.renderTimer();
      this.renderSpotlight();
      this.expireNotice();
    });
    on('board', () => {
      this.cards.clear();
      this.applyTheme();
      this.renderHeader();
      this.render(true);
    });
    on('change', (c) => {
      if (c.kind === 'post') this.dirty.add(c.id);
      if (c.kind === 'react' || c.kind === 'comment') this.dirty.add(c.postId);
      if (c.kind === 'post' && c.post && c.prev && c.post.deletedAt !== c.prev.deletedAt) this.renderHeader();
      else if (c.kind === 'post' && (!c.prev || c.removed || c.post?.status !== c.prev?.status)) this.renderHeader();
      if (c.kind === 'react' && this.board.voteBudget) this.renderHeader();
      if (c.kind === 'post' && c.post && !c.prev && c.by !== this.s.you.sid) this.flashNew = c.id;
      this.render();
      this.emitDetail(c);
    });
    on('presence', (p) => {
      this.renderHeader();
      if (p.type === 'leave') { this.removeCursor(p.sid); this.renderTyping(); }
    });
    on('cursor', (m) => {
      if (m.cursor) this.drawCursor(m.sid, m.cursor);
      if ('typing' in m) this.renderTyping();
    });
    on('timer', () => this.renderTimer());
    on('spotlight', () => this.renderSpotlight());

    // 鍵盤快捷鍵
    const key = (e) => {
      if (document.querySelector('dialog[open]')) return;
      const t = e.target;
      const typing = t.matches && t.matches('input, textarea, [contenteditable], select');
      if ((e.ctrlKey || e.metaKey) && !typing) {
        if (e.key === 'z' && !e.shiftKey) { e.preventDefault(); this.undo(); }
        else if (e.key === 'y' || (e.key === 'z' && e.shiftKey) || e.key === 'Z') { e.preventDefault(); this.redo(); }
        return;
      }
      if (typing || e.altKey || e.ctrlKey || e.metaKey) return;
      if (e.key === 'n' || e.key === 'N') { e.preventDefault(); this.newPost(); }
      else if (e.key === '/') { e.preventDefault(); this.searchInput && this.searchInput.focus(); }
      else if (e.key === 'p' || e.key === 'P') { e.preventDefault(); tools.slideshow(this); }
      else if (e.key === '?') { e.preventDefault(); tools.shortcuts(); }
      else if (e.key === 'Escape') { this.query = ''; if (this.searchInput) this.searchInput.value = ''; this.render(true); }
    };
    document.addEventListener('keydown', key);
    this.cleanups.push(() => document.removeEventListener('keydown', key));

    // 貼上就發文
    const paste = (e) => {
      if (document.querySelector('dialog[open]')) return;
      const t = e.target;
      if (t.matches && t.matches('input, textarea, [contenteditable]')) return;
      if (!this.sync.canWrite) return;
      const file = [...(e.clipboardData.files || [])][0];
      const text = e.clipboardData.getData('text/plain');
      if (file) { e.preventDefault(); this.newPost({}, { file }); }
      else if (text) {
        e.preventDefault();
        if (/^https?:\/\/\S+$/.test(text.trim())) this.newPost({}, { link: text.trim() });
        else this.newPost({ body: text.slice(0, 20000) });
      }
    };
    document.addEventListener('paste', paste);
    this.cleanups.push(() => document.removeEventListener('paste', paste));

    // 拖放檔案
    let dragDepth = 0;
    this.stage.addEventListener('dragenter', (e) => { if (e.dataTransfer.types.includes('Files') && this.sync.canWrite) { dragDepth++; this.stage.classList.add('drop-hover'); } });
    this.stage.addEventListener('dragleave', () => { if (--dragDepth <= 0) { dragDepth = 0; this.stage.classList.remove('drop-hover'); } });
    this.stage.addEventListener('dragover', (e) => { if (e.dataTransfer.types.includes('Files')) e.preventDefault(); });
    this.stage.addEventListener('drop', (e) => {
      dragDepth = 0;
      this.stage.classList.remove('drop-hover');
      const file = e.dataTransfer.files[0];
      if (!file || !this.sync.canWrite) return;
      e.preventDefault();
      this.newPost({}, { file });
    });

    // 計時器每秒更新
    this.timerTick = setInterval(() => this.tickTimer(), 250);
  }

  applyTheme() {
    const b = this.board;
    const dark = b.theme === 'dark' || (b.theme === 'auto' && wallpaperDark(b.wallpaper));
    this.el.style.setProperty('--wallpaper', wallpaperCss(b.wallpaper));
    this.el.dataset.font = b.font;
    this.el.dataset.size = b.postSize;
    this.el.dataset.format = b.format;
    this.el.classList.toggle('wp-dark', dark);
    this.el.classList.toggle('cards-dark', b.theme === 'dark');
    document.title = `${b.title} · 點點板`;
  }

  // ---------- 貼文清單（篩選、排序） ----------
  visiblePosts() {
    const q = this.query.toLowerCase();
    const f = this.filter;
    const list = [...this.s.posts.values()].filter((p) => {
      if (p.deletedAt) return false;
      if (this.submitMode && !this.sync.isAdmin && p.authorId !== this.sync.cid) return false;
      if (this.focusSection && this.s.sections.has(this.focusSection) && p.sectionId !== this.focusSection) return false;
      if (f.mine && p.authorId !== this.sync.cid) return false;
      if (f.pending && p.status !== 'pending') return false;
      if (f.color !== null && (p.color || '') !== f.color) return false;
      if (f.author && p.authorId !== f.author) return false;
      if (q) {
        const att = p.att ? JSON.stringify(p.att).toLowerCase() : '';
        const text = `${p.title} ${p.body} ${p.authorName} ${p.place}`.toLowerCase();
        if (!text.includes(q) && !att.includes(q)) return false;
      }
      return true;
    });
    return this.sortPosts(list);
  }
  sortPosts(list) {
    const mode = this.board.sort;
    const score = (p) => this.sync.reactionsFor(p.id).score;
    const cmp = {
      manual: (a, b) => a.sort - b.sort || a.createdAt - b.createdAt,
      newest: (a, b) => b.createdAt - a.createdAt,
      oldest: (a, b) => a.createdAt - b.createdAt,
      likes: (a, b) => score(b) - score(a) || b.createdAt - a.createdAt,
      title: (a, b) => (a.title || plain(a.body)).localeCompare(b.title || plain(b.body), 'zh-Hant'),
    }[mode] || ((a, b) => a.sort - b.sort);
    return list.sort((a, b) => (b.pinned - a.pinned) || cmp(a, b));
  }
  sections() {
    const all = [...this.s.sections.values()].sort((a, b) => a.sort - b.sort);
    return this.focusSection && this.s.sections.has(this.focusSection) ? all.filter((x) => x.id === this.focusSection) : all;
  }

  // ---------- 繪製 ----------
  render(full = false) {
    if (!this.s) return;
    if (full) this.cards.clear();
    if (this.renderQueued) return;
    this.renderQueued = true;
    requestAnimationFrame(() => {
      this.renderQueued = false;
      if (this.dragging) { setTimeout(() => this.render(), 200); return; }
      for (const id of this.dirty) this.cards.delete(id);
      this.dirty.clear();
      const fmt = this.board.format;
      if (this.currentLayout && this.currentLayout !== fmt) {
        const old = LAYOUTS[this.currentLayout];
        old && old.destroy && old.destroy(this);
        this.stage.innerHTML = '';
      }
      this.currentLayout = fmt;
      const posts = this.visiblePosts();
      const L = LAYOUTS[fmt] || LAYOUTS.wall;
      this.stage.querySelector(':scope > .empty-hint')?.remove();
      L.render(this, this.stage, posts);
      if (!posts.length && fmt !== 'map' && fmt !== 'canvas' && fmt !== 'columns') {
        this.stage.append(this.emptyHint());
      }
      if (this.flashNew) {
        const c = this.cards.get(this.flashNew);
        if (c) { c.classList.add('flash'); setTimeout(() => c.classList.remove('flash'), 1600); }
        this.flashNew = null;
      }
    });
  }

  emptyHint() {
    const filtered = this.query || this.filterActive();
    return h('div.empty-hint',
      filtered ? h('div.empty-ico', '🔍') : h('img.empty-art', { src: '/img/empty-v1.webp', alt: '', width: 170, height: 170, onerror: (e) => e.target.replaceWith(h('div.empty-ico', '🫧')) }),
      h('p', filtered ? '找不到符合的貼文' : (this.board.hiddenUntilReveal && !this.sync.isAdmin ? '這是隱藏作答看板，你只會看到自己的貼文' : '還沒有貼文')),
      !filtered && this.sync.canWrite ? h('button.btn.primary', { onclick: () => this.newPost() }, '＋ 新增第一則貼文') : null,
      !filtered && this.sync.canWrite ? h('p.small', '小技巧：直接把圖片拖進來，或按 Ctrl+V 貼上，也能發文') : null,
    );
  }

  // 取得（或建立）貼文卡片
  card(post) {
    let el = this.cards.get(post.id);
    if (el) return el;
    el = this.buildCard(post);
    this.cards.set(post.id, el);
    return el;
  }

  buildCard(p) {
    const b = this.board;
    const sync = this.sync;
    const mine = p.authorId === sync.cid;
    const el = h('article.card.c-' + (p.color || 'default'), { dataset: { id: p.id }, tabIndex: 0 });
    if (p.status === 'pending') el.classList.add('pending');
    if (p.pinned) el.classList.add('pinned');
    if (mine) el.classList.add('mine');

    // 頂部
    const showName = (b.showAuthor || sync.isAdmin || mine);
    const name = p.authorName || (p.authorId === 'system' ? '' : '匿名');
    const top = h('div.card-top',
      showName && name ? h('span.avatar.sm', { style: { background: colorFor(p.authorId) } }, initials(name)) : null,
      h('div.card-meta',
        showName && name ? h('span.author', name + (mine ? '（我）' : '')) : null,
        h('span.time', { title: new Date(p.createdAt).toLocaleString() }, timeAgo(p.createdAt)),
      ),
      p.pinned ? h('span.tag.pin', { title: '已置頂' }, '📌') : null,
      p.status === 'pending' ? h('span.tag.pending', '待審核') : null,
      h('button.card-menu', { title: '更多', 'aria-label': '貼文選單', onclick: (e) => { e.stopPropagation(); this.postMenu(p, e.currentTarget); } }, '⋯'),
    );
    el.append(top);

    // 附件
    const att = this.renderAttachment(p, false);
    if (att) el.append(att);
    if (p.title) el.append(h('h3.card-title', p.title));
    if (p.body) el.append(h('div.card-body.md', { html: md(p.body) }));
    if (p.place || p.date) {
      el.append(h('div.card-extra',
        p.place ? h('span', '📍 ' + p.place) : null,
        p.date ? h('span', '📅 ' + fmtDate(p.date)) : null,
      ));
    }

    // 審核按鈕
    if (p.status === 'pending' && sync.isAdmin) {
      el.append(h('div.approve-row',
        h('button.btn.sm.primary', { onclick: (e) => { e.stopPropagation(); this.op('post.approve', { id: p.id }, '已核准'); } }, '✓ 核准'),
        h('button.btn.sm.ghost', { onclick: (e) => { e.stopPropagation(); this.deletePost(p); } }, '✕ 拒絕'),
      ));
    }

    // 反應＋留言
    const foot = h('div.card-foot');
    const r = this.renderReactions(p);
    if (r) foot.append(r);
    const rc = cls.reviewChip(this, p);
    if (rc) foot.append(rc);
    const comments = sync.commentsFor(p.id);
    if (b.comments || comments.length) {
      foot.append(h('button.chip.comment-btn', { title: '留言', onclick: (e) => { e.stopPropagation(); this.openDetail(p.id, true); } },
        '💬', comments.length ? h('span', comments.length) : null));
    }
    if (foot.children.length) el.append(foot);
    if (comments.length && b.comments) {
      const last = comments.slice(-2);
      el.append(h('div.card-comments', last.map((c) => h('div.mini-comment',
        h('b', (c.authorName || '匿名') + '：'), h('span', c.body.length > 80 ? c.body.slice(0, 80) + '…' : c.body)))));
    }

    el.addEventListener('click', (e) => {
      if (e.target.closest('button, a, input, audio, video, label, .poll, .checklist')) return;
      if (this.suppressClick) return;
      this.openDetail(p.id);
    });
    el.addEventListener('keydown', (e) => { if (e.key === 'Enter' && e.target === el) this.openDetail(p.id); });
    el.addEventListener('dblclick', (e) => {
      if (e.target.closest('button, a, input')) return;
      if (sync.canEdit(p)) { e.stopPropagation(); this.editPost(p); }
    });
    return el;
  }

  renderAttachment(p, big) {
    const a = p.att;
    if (!a) return null;
    switch (a.type) {
      case 'image':
      case 'drawing':
        return h('div.att.att-image' + (a.type === 'drawing' ? '.drawing' : ''),
          h('img', { src: a.url, alt: a.name || p.title || '圖片', loading: 'lazy', draggable: false, referrerpolicy: 'no-referrer',
            onclick: big && !badUrl(a.url) ? () => window.open(a.url, '_blank', 'noopener') : null }),
          a.credit ? h(a.source ? 'a.img-credit' : 'span.img-credit', a.source ? { href: a.source, target: '_blank', rel: 'noopener', onclick: (e) => e.stopPropagation() } : {}, '📷 ' + a.credit) : null);
      case 'video': {
        const id = youtubeId(a.url);
        if (big && id) {
          return h('div.att.att-video', h('iframe', {
            src: `https://www.youtube-nocookie.com/embed/${id}?autoplay=0&rel=0`, allow: 'accelerometer; encrypted-media; picture-in-picture; fullscreen',
            allowfullscreen: true, loading: 'lazy', title: 'YouTube 影片', frameborder: '0',
          }));
        }
        if (id) {
          return h('div.att.att-video.thumb', h('img', { src: `https://i.ytimg.com/vi/${id}/hqdefault.jpg`, alt: '影片縮圖', loading: 'lazy', draggable: false }),
            h('span.play', '▶'));
        }
        if (a.file) return h('div.att.att-video', h('video', { src: a.url, controls: true, preload: 'metadata' }));
        return null;
      }
      case 'audio':
        return h('div.att.att-audio', h('span.ico', '🎙'), h('audio', { src: a.url, controls: true, preload: 'metadata' }));
      case 'file':
        return h('a.att.att-file', { href: a.url, target: '_blank', rel: 'noopener', download: a.name },
          h('span.file-ico', fileIcon(a.name, a.mime)), h('span.file-info', h('b', a.name), h('small', fileSize(a.size || 0))), h('span.dl', '⬇'));
      case 'link':
        return h('a.att.att-link', { href: a.url, target: '_blank', rel: 'noopener noreferrer' },
          a.image ? h('img', { src: a.image, alt: '', loading: 'lazy', referrerpolicy: 'no-referrer', draggable: false, onerror: (e) => e.target.remove() }) : null,
          h('div.link-info', h('b', a.title || a.url), a.description ? h('small', a.description) : null, h('span.site', '🔗 ' + (a.site || safeHost(a.url)))));
      case 'poll':
        return this.renderPoll(p);
      case 'checklist':
        return this.renderChecklist(p);
    }
    return null;
  }

  renderPoll(p) {
    const r = this.sync.reactionsFor(p.id);
    const opts = p.att.options || [];
    const total = r.poll.reduce((s, n) => s + (n || 0), 0);
    const voted = r.mine.poll !== undefined;
    return h('div.poll', opts.map((o, i) => {
      const n = r.poll[i] || 0;
      const pct = total ? Math.round((n / total) * 100) : 0;
      return h('button.poll-opt' + (r.mine.poll === i ? '.mine' : ''), {
        disabled: !this.sync.canComment,
        onclick: (e) => { e.stopPropagation(); this.op('react', { postId: p.id, kind: 'poll', value: r.mine.poll === i ? -1 : i }); },
      }, h('span.poll-bar', { style: { width: (voted || this.sync.isAdmin ? pct : 0) + '%' } }), h('span.poll-label', o),
      voted || this.sync.isAdmin ? h('span.poll-pct', `${pct}% · ${n}`) : null);
    }), h('div.poll-total', `${total} 人投票${voted ? '' : '，點選項投票'}`));
  }

  renderChecklist(p) {
    const items = p.att.items || [];
    const done = items.filter((i) => i.done).length;
    return h('div.checklist',
      h('div.check-progress', h('span', { style: { width: (items.length ? (done / items.length) * 100 : 0) + '%' } })),
      items.map((it, i) => h('label.check-item' + (it.done ? '.done' : ''),
        h('input', { type: 'checkbox', checked: !!it.done, disabled: !this.sync.canComment,
          onchange: (e) => { e.stopPropagation(); this.op('check.toggle', { postId: p.id, index: i }); } }),
        h('span', it.text), it.done && it.by ? h('small', it.by) : null)));
  }

  renderReactions(p) {
    const kind = this.board.reactions;
    if (kind === 'none') return null;
    const r = this.sync.reactionsFor(p.id);
    const can = this.sync.canComment;
    const react = (k, v) => (e) => { e.stopPropagation(); this.op('react', { postId: p.id, kind: k, value: v }); };
    if (kind === 'like') {
      return h('button.chip.like' + (r.mine.like ? '.on' : ''), { disabled: !can, title: '喜歡', onclick: react('like', r.mine.like ? 0 : 1) },
        h('span.heart', r.mine.like ? '❤' : '♡'), r.like ? h('span', r.like) : null);
    }
    if (kind === 'vote') {
      return h('div.vote',
        h('button.chip' + (r.mine.vote === 1 ? '.on' : ''), { disabled: !can, title: '贊成', onclick: react('vote', r.mine.vote === 1 ? 0 : 1) }, '▲', h('span', r.up)),
        h('button.chip' + (r.mine.vote === -1 ? '.on.down' : ''), { disabled: !can, title: '反對', onclick: react('vote', r.mine.vote === -1 ? 0 : -1) }, '▼', h('span', r.down)));
    }
    if (kind === 'star') {
      const avg = r.starN ? r.starSum / r.starN : 0;
      return h('div.stars', { title: r.starN ? `平均 ${avg.toFixed(1)}（${r.starN} 人）` : '評分' },
        [1, 2, 3, 4, 5].map((n) => h('button.star' + ((r.mine.star || 0) >= n ? '.mine' : '') + (Math.round(avg) >= n ? '.on' : ''), {
          disabled: !can, 'aria-label': n + ' 顆星', onclick: react('star', r.mine.star === n ? 0 : n),
        }, '★')),
        r.starN ? h('small', avg.toFixed(1)) : null);
    }
    if (kind === 'grade') {
      if (this.sync.isAdmin) {
        return h('div.grade', h('span', '分數'), h('input.grade-input', {
          type: 'number', min: 0, max: 1000, value: r.grade ?? '', placeholder: '—',
          onclick: (e) => e.stopPropagation(),
          onchange: (e) => this.op('react', { postId: p.id, kind: 'grade', value: Number(e.target.value) || 0 }),
        }));
      }
      return r.grade !== null && (p.authorId === this.sync.cid) ? h('span.chip.grade-chip', `🏅 ${r.grade} 分`) : null;
    }
    return null;
  }

  postMenu(p, anchor) {
    const sync = this.sync;
    const canEdit = sync.canEdit(p);
    const colorRow = h('div.menu-colors', POST_COLORS.map((c) => h('button.swatch.c-' + (c.id || 'default') + ((p.color || '') === c.id ? '.active' : ''), {
      title: c.name, onclick: () => { closeMenus(); this.updatePost(p, { color: c.id }); },
    })));
    const sections = this.sections();
    popMenu(anchor, [
      { label: '開啟', icon: '⤢', run: () => this.openDetail(p.id) },
      { label: '編輯', icon: '✎', hidden: !canEdit, run: () => this.editPost(p) },
      canEdit ? { custom: colorRow } : null,
      { label: p.pinned ? '取消置頂' : '置頂', icon: '📌', hidden: !sync.isAdmin, run: () => this.updatePost(p, { pinned: !p.pinned }) },
      { label: '聚光燈（全員放大）', icon: '🔦', hidden: !sync.isAdmin, run: () => this.op('spotlight.set', { postId: p.id }) },
      sections.length > 1 && canEdit ? { label: '移到分區…', icon: '↪', run: () => this.moveToSection(p, anchor) } : null,
      { label: '複製貼文連結', icon: '🔗', run: () => copyText(`${location.origin}/b/${this.ctx.boardId}?post=${p.id}`) },
      { label: '複製一份', icon: '⎘', hidden: !sync.canWrite, run: () => this.duplicatePost(p) },
      '-',
      { label: '刪除', icon: '🗑', danger: true, hidden: !canEdit, run: () => this.deletePost(p) },
    ].filter(Boolean));
  }

  moveToSection(p, anchor) {
    popMenu(anchor, this.sections().map((s) => ({
      label: s.title || '（未命名）', active: s.id === p.sectionId, icon: s.id === p.sectionId ? '●' : '○',
      run: () => this.updatePost(p, { sectionId: s.id }),
    })));
  }

  // ---------- 操作（含復原） ----------
  async op(name, data, okMsg) {
    try {
      const res = await this.sync.op(name, data);
      if (okMsg) toast(okMsg);
      return res;
    } catch (e) {
      toast(errMsg(e), { type: 'error' });
      throw e;
    }
  }
  pushUndo(entry) { this.undoStack.push(entry); if (this.undoStack.length > 100) this.undoStack.shift(); this.redoStack = []; }
  async undo() {
    const e = this.undoStack.pop();
    if (!e) return toast('沒有可以復原的動作');
    try { await e.undo(); this.redoStack.push(e); toast('已復原：' + e.label); } catch (err) { toast(errMsg(err), { type: 'error' }); }
  }
  async redo() {
    const e = this.redoStack.pop();
    if (!e) return toast('沒有可以重做的動作');
    try { await e.redo(); this.undoStack.push(e); toast('已重做：' + e.label); } catch (err) { toast(errMsg(err), { type: 'error' }); }
  }

  async createPost(data, { silent = false } = {}) {
    const id = data.id || uid(12);
    const res = await this.op('post.create', { ...data, id });
    const realId = res.id;
    this.pushUndo({
      label: '新增貼文',
      undo: () => this.sync.op('post.delete', { id: realId }),
      redo: () => this.sync.op('post.restore', { id: realId }),
    });
    if (!silent) {
      if (res.status === 'pending') toast('已送出，等待管理者核准後就會顯示');
      else if (this.board.hiddenUntilReveal && !this.sync.isAdmin) toast('已送出！老師揭曉前其他人看不到');
    }
    return realId;
  }
  async updatePost(p, patch, label = '修改貼文') {
    const before = {};
    for (const k of Object.keys(patch)) before[k] = p[k];
    await this.op('post.update', { id: p.id, ...patch });
    this.pushUndo({
      label,
      undo: () => this.sync.op('post.update', { id: p.id, ...before }),
      redo: () => this.sync.op('post.update', { id: p.id, ...patch }),
    });
  }
  async deletePost(p) {
    await this.op('post.delete', { id: p.id });
    const entry = {
      label: '刪除貼文',
      undo: () => this.sync.op('post.restore', { id: p.id }),
      redo: () => this.sync.op('post.delete', { id: p.id }),
    };
    this.pushUndo(entry);
    toast('貼文已移到回收筒', { action: { label: '復原', run: () => { this.undoStack = this.undoStack.filter((x) => x !== entry); entry.undo().catch((e) => toast(errMsg(e), { type: 'error' })); } } });
  }
  async duplicatePost(p) {
    const { id, authorId, authorName, createdAt, updatedAt, deletedAt, status, pinned, ...rest } = p;
    await this.createPost({ ...rest, x: p.x + 30, y: p.y + 30, sort: p.sort + 0.001, title: p.title ? p.title + '（副本）' : '' });
    toast('已複製');
  }
  async updateBoard(patch, msg) {
    try { await this.sync.op('board.update', patch); if (msg) toast(msg); }
    catch (e) { toast(errMsg(e), { type: 'error' }); }
  }

  newPost(defaults = {}, extra = {}) {
    if (!this.sync.canWrite) {
      toast(this.board.frozen ? ERR.frozen : '這個看板目前不開放發文', { type: 'error' });
      return;
    }
    if (this.focusSection && this.s.sections.has(this.focusSection) && !defaults.sectionId) defaults = { ...defaults, sectionId: this.focusSection };
    openComposer(this, { defaults, ...extra });
  }
  editPost(p) { openComposer(this, { post: p }); }

  // ---------- 貼文詳情＋留言 ----------
  openDetail(id, focusComment = false) {
    const p = this.s.posts.get(id);
    if (!p) return;
    const body = h('div.detail');
    const m = modal({ title: '', body, wide: true, className: 'detail-modal', onClose: () => { this.detail = null; } });
    this.detail = { id, m, body, render: () => this.renderDetail(id, body, m) };
    this.detail.render();
    if (focusComment) setTimeout(() => { const i = body.querySelector('.comment-input'); i && i.focus(); }, 50);
  }
  emitDetail(c) {
    if (!this.detail) return;
    if (c.kind === 'post' && c.id === this.detail.id) {
      if (c.removed) { this.detail.m.close(); toast('這則貼文已被刪除'); return; }
      this.detail.render();
    }
    if ((c.kind === 'comment' || c.kind === 'react') && c.postId === this.detail.id) this.detail.render();
  }
  renderDetail(id, body, m) {
    const p = this.s.posts.get(id);
    if (!p) return;
    const keepDraft = body.querySelector('.comment-input')?.value || '';
    const hadFocus = document.activeElement && document.activeElement.classList.contains('comment-input');
    const sync = this.sync;
    const posts = this.visiblePosts();
    const idx = posts.findIndex((x) => x.id === id);
    const nav = (d) => { const n = posts[idx + d]; if (n) { this.detail.id = n.id; this.detail.render = () => this.renderDetail(n.id, body, m); this.detail.render(); } };
    body.innerHTML = '';
    const name = p.authorName || '匿名';
    const showName = this.board.showAuthor || sync.isAdmin || p.authorId === sync.cid;
    body.append(
      h('div.detail-main.c-' + (p.color || 'default'),
        h('div.detail-top',
          showName ? h('span.avatar', { style: { background: colorFor(p.authorId) } }, initials(name)) : null,
          h('div', showName ? h('b', name) : null, h('small', new Date(p.createdAt).toLocaleString())),
          h('div.spacer'),
          sync.canEdit(p) ? h('button.btn.sm.ghost', { onclick: () => { m.close(); this.editPost(p); } }, '✎ 編輯') : null,
          h('button.icon-btn', { title: '更多', onclick: (e) => this.postMenu(p, e.currentTarget) }, '⋯'),
        ),
        this.renderAttachment(p, true),
        p.title ? h('h2.detail-title', p.title) : null,
        p.body ? h('div.md.detail-body', { html: md(p.body) }) : null,
        p.place || p.date ? h('div.card-extra', p.place ? h('span', '📍 ' + p.place) : null, p.date ? h('span', '📅 ' + fmtDate(p.date)) : null) : null,
        h('div.card-foot', this.renderReactions(p), cls.reviewChip(this, p)),
      ),
      cls.reviewDetail(this, p),
      this.renderCommentsPanel(p, keepDraft),
      h('div.detail-nav',
        h('button.btn.ghost.sm', { disabled: idx <= 0, onclick: () => nav(-1) }, '‹ 上一則'),
        h('span.small', idx >= 0 ? `${idx + 1} / ${posts.length}` : ''),
        h('button.btn.ghost.sm', { disabled: idx < 0 || idx >= posts.length - 1, onclick: () => nav(1) }, '下一則 ›'),
      ),
    );
    if (hadFocus) { const i = body.querySelector('.comment-input'); i && i.focus(); }
  }
  renderCommentsPanel(p, draft = '') {
    const sync = this.sync;
    const list = sync.commentsFor(p.id);
    const showNames = this.board.showAuthor || sync.isAdmin;
    const panel = h('section.comments',
      h('h3', `留言 ${list.length ? `（${list.length}）` : ''}`),
      list.length ? null : h('p.small.muted', this.board.comments ? '還沒有留言，來當第一個吧！' : '留言功能已關閉'),
      list.map((c) => h('div.comment',
        h('span.avatar.sm', { style: { background: colorFor(c.authorId) } }, initials(showNames || c.authorId === sync.cid ? c.authorName || '匿' : '匿')),
        h('div.comment-body',
          h('div', h('b', (showNames || c.authorId === sync.cid ? c.authorName : '') || '匿名'), h('small', ' · ' + timeAgo(c.createdAt))),
          h('div.md', { html: md(c.body) }),
        ),
        sync.isAdmin || c.authorId === sync.cid ? h('button.icon-btn.sm', { title: '刪除留言', onclick: () => this.op('comment.delete', { id: c.id }) }, '✕') : null,
      )),
    );
    if (this.board.comments && sync.canComment) {
      const input = h('textarea.comment-input', { rows: 1, placeholder: '寫下留言…（Enter 送出，Shift+Enter 換行）', maxlength: 2000, value: draft });
      const anon = this.board.allowAnon ? h('label.anon', h('input', { type: 'checkbox' }), '匿名') : null;
      const send = async () => {
        const v = input.value.trim();
        if (!v) return;
        input.value = '';
        try { await this.op('comment.create', { postId: p.id, body: v, anon: anon ? anon.querySelector('input').checked : false }); }
        catch { input.value = v; }
      };
      input.addEventListener('keydown', (e) => { if (e.key === 'Enter' && !e.shiftKey && !e.isComposing) { e.preventDefault(); send(); } });
      input.addEventListener('input', () => { input.style.height = 'auto'; input.style.height = Math.min(160, input.scrollHeight) + 'px'; });
      panel.append(h('div.comment-form', input, anon, h('button.btn.primary.sm', { onclick: send }, '送出')));
    }
    return panel;
  }

  // ---------- 回收筒 ----------
  openTrash() {
    const body = h('div.trash');
    const draw = () => {
      body.innerHTML = '';
      const items = [...this.s.posts.values()].filter((p) => p.deletedAt).sort((a, b) => b.deletedAt - a.deletedAt);
      if (!items.length) { body.append(h('p.muted', '回收筒是空的 🎉')); return; }
      body.append(h('p.small.muted', '刪除的貼文會留在這裡，可以隨時還原。'));
      for (const p of items) {
        body.append(h('div.trash-item',
          h('div.trash-text', h('b', p.title || plain(p.body).slice(0, 40) || '（無標題）'), h('small', `${p.authorName || '匿名'} · 刪除於 ${timeAgo(p.deletedAt)}`)),
          h('button.btn.sm', { onclick: async () => { await this.op('post.restore', { id: p.id }, '已還原'); draw(); } }, '還原'),
          h('button.btn.sm.ghost.danger-text', {
            onclick: async () => {
              if (!(await confirmDialog('永久刪除後就無法復原，確定嗎？', { okText: '永久刪除', danger: true }))) return;
              await this.op('post.purge', { id: p.id }, '已永久刪除');
              draw();
            },
          }, '永久刪除'),
        ));
      }
    };
    draw();
    modal({ title: '🗑 資源回收筒', body });
  }

  // ---------- 線上游標 / 打字中 ----------
  drawCursor(sid, cursor) {
    const L = LAYOUTS[this.currentLayout];
    if (!L || !L.placeCursor) return;
    const u = this.s.presence.get(sid);
    if (!u) return;
    let c = this.cursors.get(sid);
    if (!c) {
      c = h('div.remote-cursor', { style: { '--c': colorFor(u.cid) } }, h('svg', { html: '<path d="M2 2 L2 18 L7 13 L10 20 L13 19 L10 12 L17 12 Z"/>', viewBox: '0 0 20 22' }), h('span', u.name));
      this.cursors.set(sid, c);
    }
    c.querySelector('span').textContent = u.name;
    L.placeCursor(this, c, cursor);
    clearTimeout(c._t);
    c.style.opacity = 1;
    c._t = setTimeout(() => { c.style.opacity = 0; }, 5000);
  }
  removeCursor(sid) { const c = this.cursors.get(sid); if (c) { c.remove(); this.cursors.delete(sid); } }
  renderTyping() {
    const names = [...this.s.presence.values()].filter((u) => u.typing && u.sid !== this.s.you.sid).map((u) => u.name);
    const uniq = [...new Set(names)];
    this.typingEl.textContent = uniq.length ? `✍ ${uniq.slice(0, 3).join('、')}${uniq.length > 3 ? ` 等 ${uniq.length} 人` : ''} 正在輸入…` : '';
    this.typingEl.classList.toggle('show', uniq.length > 0);
  }

  // ---------- 計時器 ----------
  renderTimer() { this.tickTimer(true); }
  tickTimer(force) {
    const t = this.s && this.s.timer;
    const el = this.timerEl;
    if (!t) { if (!el.hidden) { el.hidden = true; el.innerHTML = ''; } this.timerDone = false; return; }
    const remainMs = t.paused ? t.remaining * 1000 : Math.max(0, t.endsAt - (Date.now() + this.sync.serverSkew));
    const sec = Math.ceil(remainMs / 1000);
    const txt = `${String(Math.floor(sec / 60)).padStart(2, '0')}:${String(sec % 60).padStart(2, '0')}`;
    if (force || el.hidden || el.dataset.txt !== txt) {
      el.hidden = false;
      el.dataset.txt = txt;
      el.className = 'timer-pill' + (sec <= 10 && !t.paused ? ' urgent' : '') + (sec === 0 ? ' done' : '') + (t.paused ? ' paused' : '');
      el.innerHTML = '';
      const pct = Math.max(0, Math.min(1, remainMs / (t.duration * 1000)));
      el.append(
        h('span.timer-ring', { style: { '--p': pct } }),
        h('span.timer-label', t.label || '倒數'),
        h('b.timer-time', sec === 0 ? '時間到！' : txt),
        this.sync.isAdmin ? h('span.timer-ctrls',
          sec > 0 ? h('button', { title: t.paused ? '繼續' : '暫停', onclick: () => this.op('timer.set', { duration: t.duration, label: t.label, paused: !t.paused, remaining: Math.ceil(remainMs / 1000) }) }, t.paused ? '▶' : '⏸') : null,
          h('button', { title: '+1 分鐘', onclick: () => this.op('timer.set', { duration: t.duration + 60, label: t.label, paused: t.paused, remaining: Math.ceil(remainMs / 1000) + 60 }) }, '+1'),
          h('button', { title: '結束', onclick: () => this.op('timer.set', null) }, '✕')) : null,
      );
    }
    if (sec === 0 && !t.paused && !this.timerDone) { this.timerDone = true; tools.beep(); }
    if (sec > 0) this.timerDone = false;
  }

  // ---------- 聚光燈 ----------
  renderSpotlight() {
    const sp = this.s.spotlight;
    const old = $('.spotlight', this.el);
    if (old) old.remove();
    if (!sp || this.hiddenSpotlight === sp.at) return;
    const p = this.s.posts.get(sp.postId);
    if (!p) return;
    const close = () => {
      if (this.sync.isAdmin) this.op('spotlight.set', null);
      else { this.hiddenSpotlight = sp.at; ov.remove(); }
    };
    const ov = h('div.spotlight' + (sp.pick ? '.pick' : ''), { onclick: (e) => { if (e.target === ov) close(); } },
      h('div.spot-card.c-' + (p.color || 'default'),
        sp.pick ? h('div.spot-badge', '🎲 抽中了！') : h('div.spot-badge', '🔦 聚光燈'),
        (this.board.showAuthor || this.sync.isAdmin) && p.authorName ? h('div.spot-author', p.authorName) : null,
        this.renderAttachment(p, true),
        p.title ? h('h2', p.title) : null,
        p.body ? h('div.md', { html: md(p.body) }) : null,
        h('button.btn.primary.spot-close', { onclick: close }, this.sync.isAdmin ? '結束聚光燈' : '關閉'),
      ));
    this.el.append(ov);
  }
}

function safeHost(u) { try { return new URL(u).hostname; } catch { return ''; } }
function fileIcon(name = '', mime = '') {
  const ext = name.split('.').pop().toLowerCase();
  if (mime.includes('pdf') || ext === 'pdf') return '📕';
  if (['doc', 'docx', 'odt', 'pages'].includes(ext)) return '📘';
  if (['xls', 'xlsx', 'csv', 'ods', 'numbers'].includes(ext)) return '📗';
  if (['ppt', 'pptx', 'key', 'odp'].includes(ext)) return '📙';
  if (['zip', 'rar', '7z'].includes(ext)) return '🗜';
  if (mime.startsWith('video/')) return '🎬';
  if (mime.startsWith('audio/')) return '🎵';
  return '📄';
}
