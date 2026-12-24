import { ico } from './icons.js';
// 課堂小工具：舉手、快問快答、請看前面、團隊計分板、分組、名字輪盤、噪音計
import { h, modal, toast, confirmDialog, timeAgo, colorFor, copyText, uid, promptDialog, leadIcon } from './util.js';
import { beep } from './tools.js';
import { errMsg } from './board.js';

const TEAM_COLORS = ['#ef4444', '#3b82f6', '#f59e0b', '#8b5cf6', '#ec4899', '#0ea5e9', '#f97316', '#6366f1', '#d946ef', '#64748b', '#e11d48', '#2563eb'];

function ding(freq = 880) {
  try {
    const ctx = ding.ctx || (ding.ctx = new (window.AudioContext || window.webkitAudioContext)());
    const o = ctx.createOscillator(), g = ctx.createGain();
    o.frequency.value = freq; o.type = 'sine';
    g.gain.setValueAtTime(0.0001, ctx.currentTime);
    g.gain.exponentialRampToValueAtTime(0.2, ctx.currentTime + 0.02);
    g.gain.exponentialRampToValueAtTime(0.0001, ctx.currentTime + 0.35);
    o.connect(g).connect(ctx.destination);
    o.start(); o.stop(ctx.currentTime + 0.4);
  } catch { /* 不支援 */ }
}

// 參與者名單（線上、非管理者、依帳號去重）
export function participantNames(view) {
  const seen = new Map();
  for (const u of view.s.presence.values()) if (u.role !== 'admin' && !seen.has(u.cid)) seen.set(u.cid, u.name);
  return [...seen.values()];
}
function authorNames(view) {
  const seen = new Map();
  for (const p of view.s.posts.values()) if (!p.deletedAt && p.authorName && p.authorId !== 'system') seen.set(p.authorId, p.authorName);
  return [...seen.values()];
}
function shuffle(a) { a = a.slice(); for (let i = a.length - 1; i > 0; i--) { const j = Math.floor(Math.random() * (i + 1)); [a[i], a[j]] = [a[j], a[i]]; } return a; }

// 名單來源選擇器（分組、輪盤共用）
function namesPicker(view, storageKey) {
  const ta = h('textarea.input', { rows: 6, placeholder: '一行一個名字' });
  const saved = localStorage.getItem('db:names:' + storageKey);
  const fill = (list) => { ta.value = list.join('\n'); };
  const online = participantNames(view);
  fill(online.length ? online : saved ? JSON.parse(saved) : authorNames(view));
  const row = h('div.inline.names-src',
    h('span.small.muted', '名單來源：'),
    h('button.btn.sm', { type: 'button', onclick: () => { const l = participantNames(view); if (!l.length) toast('目前沒有其他人在線上'); fill(l); } }, `🟢 線上的人（${online.length}）`),
    h('button.btn.sm', { type: 'button', onclick: () => fill(authorNames(view)) }, '✍ 發過文的人'),
    saved ? h('button.btn.sm', { type: 'button', onclick: () => fill(JSON.parse(saved)) }, '💾 上次的名單') : null,
  );
  return {
    el: h('div.names-picker', row, ta),
    get: () => {
      const list = [...new Set(ta.value.split(/\n|,|，|、/).map((s) => s.trim()).filter(Boolean))];
      localStorage.setItem('db:names:' + storageKey, JSON.stringify(list.slice(0, 300)));
      return list;
    },
  };
}

// =====================================================================
// 掛載到看板：監聽同步事件、畫出浮動面板
// =====================================================================
export function mountClassroom(view) {
  const sync = view.sync;
  const layer = h('div.classroom-layer');
  view.el.append(layer);
  const quizEl = h('div.quiz-panel', { hidden: true });
  const scoreEl = h('div.score-panel', { hidden: true });
  const attEl = h('div.attention', { hidden: true });
  const attBanner = h('div.attention-banner', { hidden: true });
  const reviewEl = h('div.review-pill', { hidden: true });
  layer.append(scoreEl, quizEl, reviewEl, attBanner);
  view.el.append(attEl);
  const state = { quizMin: false, lastQuizId: null, scoreMin: window.innerWidth < 600 };

  const offs = [
    sync.on('hands', (m) => {
      view.renderHeader();
      if (sync.isAdmin && m.hands.length && m.hands[m.hands.length - 1].at > Date.now() - 3000 && !m.lowered) ding(988);
      if (m.wasMine && m.by === 'teacher') toast('老師請你發言 🎤');
    }),
    sync.on('quiz', () => renderQuiz()),
    sync.on('attention', () => renderAttention()),
    sync.on('scoreboard', (m) => renderScore(m && m.bump)),
    sync.on('review', () => { renderReview(); view.cards.clear(); view.render(true); if (view.detail) view.detail.render(); }),
    sync.on('snapshot', () => { renderQuiz(); renderAttention(); renderScore(); renderReview(); }),
  ];
  view.cleanups.push(() => { offs.forEach((f) => f()); layer.remove(); attEl.remove(); });

  // ---------- 快問快答面板 ----------
  function renderQuiz() {
    const q = view.s.quiz;
    if (!q) { quizEl.hidden = true; quizEl.innerHTML = ''; state.lastQuizId = null; return; }
    if (q.id !== state.lastQuizId) { state.quizMin = false; state.lastQuizId = q.id; if (!sync.isAdmin) ding(660); }
    quizEl.hidden = false;
    quizEl.innerHTML = '';
    quizEl.className = 'quiz-panel' + (state.quizMin ? ' min' : '') + (sync.isAdmin ? ' admin' : '');
    const head = h('div.quiz-head',
      h('span.quiz-badge', q.closed ? '⏹ 已截止' : '❓ 快問快答'),
      h('span.quiz-count', `${q.total} 人作答`),
      h('div.spacer'),
      sync.isAdmin ? h('button.icon-btn.sm', { title: '放大顯示', onclick: () => bigResults() }, '⛶') : null,
      h('button.icon-btn.sm', { title: state.quizMin ? '展開' : '縮小', onclick: () => { state.quizMin = !state.quizMin; renderQuiz(); } }, state.quizMin ? '▴' : '▾'),
    );
    quizEl.append(head);
    if (state.quizMin) return;
    quizEl.append(h('div.quiz-q', q.question || '（未輸入題目）'));
    quizEl.append(quizBody(q, false));
    if (sync.isAdmin) {
      const online = participantNames(view).length;
      quizEl.append(h('div.quiz-progress', h('span', { style: { width: (online ? Math.min(100, (q.total / online) * 100) : 0) + '%' } })),
        h('div.small.muted', `線上 ${online} 位學生，已作答 ${q.total} 位`));
      quizEl.append(h('div.quiz-actions',
        h('button.btn.sm', { onclick: () => view.op('quiz.update', { closed: !q.closed }) }, q.closed ? '▶ 重新開放' : '⏹ 截止作答'),
        h('button.btn.sm' + (q.revealed ? '' : '.primary'), { onclick: () => view.op('quiz.update', { revealed: !q.revealed }) }, q.revealed ? '🙈 隱藏結果' : '📢 公布結果'),
        h('button.btn.sm.ghost', { onclick: () => saveQuizAsPost(view, q) }, '💾 存成貼文'),
        h('button.btn.sm.ghost', { onclick: async () => { if (await confirmDialog('結束這題快問快答？結果會從畫面上移除（可先存成貼文）。', { okText: '結束' })) view.op('quiz.end', null); } }, '✕ 結束'),
      ));
    }
  }

  function quizBody(q, big) {
    const admin = sync.isAdmin;
    const showResults = admin || q.revealed;
    const wrap = h('div.quiz-body' + (big ? '.big' : ''));
    if (q.type === 'text') {
      if (!admin) {
        const inp = h('input.input', { placeholder: q.closed ? '已截止' : '輸入你的答案…', maxlength: 200, value: q.mine || '', disabled: q.closed });
        const send = async () => { if (!inp.value.trim()) return; try { await view.op('quiz.answer', { value: inp.value }); toast('已送出 ✅'); } catch { /* 已提示 */ } };
        inp.addEventListener('keydown', (e) => { if (e.key === 'Enter' && !e.isComposing) send(); });
        wrap.append(h('div.quiz-text-row', inp, h('button.btn.primary.sm', { onclick: send, disabled: q.closed }, q.mine ? '修改' : '送出')));
        if (q.mine) wrap.append(h('div.small.muted', '你的答案：' + q.mine));
      }
      if (showResults && q.texts) {
        wrap.append(h('div.quiz-texts', q.texts.length ? q.texts.map((t) => h('div.quiz-text', { style: { borderColor: colorFor(t.value) } }, t.value, admin && t.name ? h('small', t.name) : null)) : h('p.muted.small', '還沒有人作答')));
      }
      return wrap;
    }
    const total = (q.counts || []).reduce((a, b) => a + b, 0);
    q.options.forEach((o, i) => {
      const n = q.counts ? q.counts[i] : 0;
      const pct = total ? Math.round((n / total) * 100) : 0;
      const correct = q.correct === i && showResults && (q.revealed || admin);
      wrap.append(h('button.quiz-opt' + (q.mine === i ? '.mine' : '') + (correct ? '.correct' : '') + (q.type === 'scale' ? '.scale' : ''), {
        disabled: admin || q.closed,
        onclick: async () => { try { await view.op('quiz.answer', { value: i }); } catch { /* 已提示 */ } },
      },
      showResults ? h('span.qo-bar', { style: { width: pct + '%' } }) : null,
      h('span.qo-label', q.type === 'scale' ? '⭐'.repeat(i + 1) : o),
      correct ? h('span.qo-correct', '✔ 正解') : null,
      showResults ? h('span.qo-pct', `${pct}%（${n}）`) : q.mine === i ? h('span.qo-pct', '✓ 你的選擇') : null));
    });
    if (!admin && q.mine !== null && !q.revealed) wrap.append(h('div.small.muted.center', q.closed ? '已截止，等老師公布結果' : '已作答！截止前都可以改答案'));
    if (q.type === 'scale' && showResults && total) {
      const avg = q.counts.reduce((s, n, i) => s + n * (i + 1), 0) / total;
      wrap.append(h('div.quiz-avg', `平均 ${avg.toFixed(1)} 顆星`));
    }
    return wrap;
  }

  function bigResults() {
    const body = h('div.quiz-big');
    const draw = () => {
      const q = view.s.quiz;
      body.innerHTML = '';
      if (!q) { m.close(); return; }
      body.append(h('h2', q.question), h('div.quiz-count.center', `${q.total} 人作答`), quizBody({ ...q }, true));
    };
    const m = modal({ title: '❓ 快問快答結果', body, wide: true });
    const off = sync.on('quiz', draw);
    m.el.addEventListener('close', off);
    draw();
  }

  // ---------- 請看前面 ----------
  function renderAttention() {
    const a = view.s.attention;
    if (!a) { attEl.hidden = true; attBanner.hidden = true; return; }
    if (sync.isAdmin) {
      attEl.hidden = true;
      attBanner.hidden = false;
      attBanner.innerHTML = '';
      attBanner.append(h('span', `🔒 學生畫面已鎖定：「${a.message}」`), h('button.btn.sm', { onclick: () => view.op('attention.set', { on: false }) }, '解除'));
    } else {
      attBanner.hidden = true;
      attEl.hidden = false;
      attEl.innerHTML = '';
      attEl.append(h('div.att-card', h('div.att-emoji', '👀'), h('h1', a.message), h('p', '老師暫時鎖定了畫面，請專心聽講')));
      document.querySelectorAll('dialog[open]').forEach((d) => { if (!d.classList.contains('composer-modal')) d.close(); });
    }
  }

  // ---------- 計分板 ----------
  function renderScore(bump) {
    const sb = view.s.scoreboard;
    if (!sb || (!sb.visible && !sync.isAdmin)) { scoreEl.hidden = true; return; }
    scoreEl.hidden = false;
    scoreEl.innerHTML = '';
    scoreEl.className = 'score-panel' + (state.scoreMin ? ' min' : '') + (sb.visible ? '' : ' private');
    const max = Math.max(1, ...sb.teams.map((t) => t.score));
    const leader = sb.teams.reduce((a, t) => (t.score > (a ? a.score : -Infinity) ? t : a), null);
    scoreEl.append(h('div.score-head',
      h('b.with-ico', ...leadIcon('🏆 計分板', 16)),
      !sb.visible ? h('span.small.muted', '（學生看不到）') : null,
      h('div.spacer'),
      sync.isAdmin ? h('button.icon-btn.sm', { title: '編輯隊伍', onclick: () => scoreboardDialog(view) }, '✎') : null,
      h('button.icon-btn.sm', { title: state.scoreMin ? '展開' : '縮小', onclick: () => { state.scoreMin = !state.scoreMin; renderScore(); } }, state.scoreMin ? '▴' : '▾')));
    if (state.scoreMin) return;
    for (const t of sb.teams) {
      const row = h('div.team-row' + (bump && bump.id === t.id ? '.bump' : ''),
        h('span.team-name', { style: { color: t.color } }, (leader && leader.id === t.id && t.score > 0 ? '👑 ' : '') + t.name),
        h('div.team-bar', h('span', { style: { width: Math.max(0, (t.score / max) * 100) + '%', background: t.color } })),
        h('b.team-score', t.score),
        sync.isAdmin ? h('span.team-ctrls',
          h('button', { title: '-1', onclick: () => view.op('score.add', { id: t.id, delta: -1 }) }, '−'),
          h('button', { title: '+1', onclick: () => view.op('score.add', { id: t.id, delta: 1 }) }, '+1'),
          h('button', { title: '+5', onclick: () => view.op('score.add', { id: t.id, delta: 5 }) }, '+5')) : null);
      if (bump && bump.id === t.id && bump.delta) row.append(h('span.score-pop', (bump.delta > 0 ? '+' : '') + bump.delta));
      scoreEl.append(row);
    }
  }

  // ---------- 互評任務 ----------
  function renderReview() {
    const r = view.s.review;
    reviewEl.innerHTML = '';
    if (!r) { reviewEl.hidden = true; return; }
    if (sync.isAdmin) {
      reviewEl.hidden = false;
      const prog = r.progress || [];
      const done = prog.filter((p) => p.done >= p.assigned).length;
      reviewEl.append(h('button', { onclick: () => reviewManage(view) }, `✍ 互評${r.open ? '進行中' : '已停止'} · ${done}/${prog.length} 人完成`));
      return;
    }
    if (!r.tasks.length) {
      reviewEl.hidden = !r.revealed;
      if (r.revealed) reviewEl.append(h('span', '📢 互評結果已公布，點貼文看回饋'));
      return;
    }
    reviewEl.hidden = false;
    const done = r.tasks.filter((id) => r.done[id]).length;
    const next = r.tasks.find((id) => !r.done[id]);
    reviewEl.append(h('button' + (next && r.open ? '.todo' : ''), { onclick: () => reviewForm(view, next || r.tasks[0]) },
      done >= r.tasks.length ? `✔ 互評完成 ${done}/${r.tasks.length}` : `✍ 互評任務 ${done}/${r.tasks.length}，點我開始`));
  }

  return { renderQuiz, renderAttention, renderScore, renderReview };
}

// =====================================================================
// 舉手
// =====================================================================
export function handButton(view) {
  const sync = view.sync;
  const hands = view.s.hands || [];
  if (sync.isAdmin) {
    if (!hands.length) return null;
    return h('button.head-btn.hands-btn', { title: '舉手名單', onclick: (e) => handsPanel(view, e.currentTarget) }, h('span.ico', ico('✋')), h('span.lbl', `${hands.length} 人舉手`));
  }
  if (!view.board.handsEnabled) return null;
  const idx = hands.findIndex((x) => x.cid === sync.cid);
  return h('button.head-btn' + (idx >= 0 ? '.on.raised' : ''), {
    title: idx >= 0 ? '放下手' : '舉手',
    onclick: () => view.op(idx >= 0 ? 'hand.lower' : 'hand.raise', {}).then(() => { if (idx < 0) toast('已舉手 ✋ 老師會看到'); }).catch(() => {}),
  }, h('span.ico', ico('✋')), h('span.lbl', idx >= 0 ? `已舉手（第 ${idx + 1} 位）` : '舉手'));
}
export function handsPanelOpen(view) { handsPanel(view); }
function handsPanel(view) {
  const body = h('div.hands-list');
  const draw = () => {
    const hands = view.s.hands || [];
    body.innerHTML = '';
    if (!hands.length) { body.append(h('p.muted.center', '目前沒有人舉手')); return; }
    hands.forEach((x, i) => body.append(h('div.hand-row',
      h('span.hand-no', i + 1),
      h('span.avatar.sm', { style: { background: colorFor(x.cid) } }, x.name.slice(-2)),
      h('div.hand-main', h('b', x.name), h('small', timeAgo(x.at))),
      h('button.btn.sm.primary', { onclick: () => view.op('hand.lower', { cid: x.cid }) }, '🎤 請發言'))));
  };
  const m = modal({
    title: '✋ 舉手名單',
    body,
    footer: [h('button.btn.ghost', { onclick: () => view.op('hand.clear', {}).then(() => m.close()) }, '全部放下'), h('div.spacer'), h('button.btn', { onclick: () => m.close() }, '關閉')],
  });
  const off = view.sync.on('hands', draw);
  m.el.addEventListener('close', off);
  draw();
}

// =====================================================================
// 快問快答：出題
// =====================================================================
export function quizDialog(view) {
  if (view.s.quiz && !view.s.quiz.closed) {
    toast('目前已有一題進行中，請先在右下角面板結束它');
    return;
  }
  let type = 'choice';
  let correct = null;
  const options = ['', '', '', ''];
  const qIn = h('textarea.input', { rows: 2, placeholder: '題目，例如：植物行光合作用需要什麼？', maxlength: 300 });
  const typeRow = h('div.type-row');
  const optBox = h('div.quiz-opts-edit');
  const presets = [
    ['choice', '🔤 選擇題'], ['yesno', '⭕❌ 是非題'], ['scale', '⭐ 1–5 評分'], ['text', '✍ 簡答'],
  ];
  const drawType = () => {
    typeRow.innerHTML = '';
    for (const [id, label] of presets) typeRow.append(h('button.btn.sm' + (type === id ? '.primary' : ''), { type: 'button', onclick: () => { type = id; drawType(); drawOpts(); } }, label));
  };
  const drawOpts = () => {
    optBox.innerHTML = '';
    if (type !== 'choice') {
      optBox.append(h('p.small.muted', { yesno: '學生選「是」或「否」。', scale: '學生給 1 到 5 顆星（適合「我懂了多少」）。', text: '學生輸入簡短文字，你可以即時看到所有答案。' }[type]));
      return;
    }
    options.forEach((o, i) => {
      optBox.append(h('div.opt-row',
        h('button.correct-btn' + (correct === i ? '.on' : ''), { type: 'button', title: '設為正解', onclick: () => { correct = correct === i ? null : i; drawOpts(); } }, correct === i ? '✔' : String.fromCharCode(65 + i)),
        h('input.input', { value: o, placeholder: `選項 ${String.fromCharCode(65 + i)}`, maxlength: 100, oninput: (e) => { options[i] = e.target.value; } }),
        options.length > 2 ? h('button.icon-btn.sm', { type: 'button', onclick: () => { options.splice(i, 1); if (correct === i) correct = null; else if (correct > i) correct--; drawOpts(); } }, '✕') : null));
    });
    if (options.length < 8) optBox.append(h('button.btn.sm.ghost', { type: 'button', onclick: () => { options.push(''); drawOpts(); } }, '＋ 新增選項'));
    optBox.append(h('p.small.muted', '點選項前的字母可設定正解（公布結果時會標示）。'));
  };
  drawType();
  drawOpts();
  const start = async () => {
    const data = { question: qIn.value.trim(), type };
    if (!data.question) return toast('請輸入題目');
    if (type === 'choice') {
      const opts = options.map((o) => o.trim());
      const kept = opts.map((o, i) => [o, i]).filter(([o]) => o);
      if (kept.length < 2) return toast('至少要兩個選項');
      data.options = kept.map(([o]) => o);
      if (correct !== null) { const ni = kept.findIndex(([, i]) => i === correct); data.correct = ni >= 0 ? ni : null; }
    }
    try { await view.sync.op('quiz.start', data); m.close(); toast('已發送給全班 📣'); }
    catch (e) { toast(errMsg(e), { type: 'error' }); }
  };
  const m = modal({
    title: '❓ 快問快答',
    body: h('div.quiz-dialog', h('div', h('img.dialog-art', { src: '/img/quiz-v1.webp', alt: '' }), h('p.small.muted', '題目會立刻跳到每位學生的畫面，結果即時統計。選擇題可以設定正解，公布時會標示出來。')), qIn, typeRow, optBox),
    footer: [h('div.spacer'), h('button.btn.ghost', { onclick: () => m.close() }, '取消'), h('button.btn.primary', { onclick: start }, '📣 發送題目')],
  });
  setTimeout(() => qIn.focus(), 50);
}

async function saveQuizAsPost(view, q) {
  let body = '';
  if (q.type === 'text') body = (q.texts || []).map((t) => `- ${t.value}${t.name ? `（${t.name}）` : ''}`).join('\n') || '（沒有作答）';
  else {
    const total = (q.counts || []).reduce((a, b) => a + b, 0);
    body = q.options.map((o, i) => {
      const n = q.counts ? q.counts[i] : 0;
      const label = q.type === 'scale' ? '⭐'.repeat(i + 1) : o;
      return `- ${label}：${n} 人（${total ? Math.round((n / total) * 100) : 0}%）${q.correct === i ? ' ✔ 正解' : ''}`;
    }).join('\n');
  }
  try {
    await view.createPost({ title: '❓ ' + q.question, body: `${body}\n\n共 ${q.total} 人作答`, color: 'purple' }, { silent: true });
    toast('已存成貼文');
  } catch { /* 已提示 */ }
}

// =====================================================================
// 請看前面
// =====================================================================
export async function attentionToggle(view) {
  if (view.s.attention) return view.op('attention.set', { on: false }, '已解除鎖定');
  const msg = await promptDialog('學生畫面要顯示的文字', { value: '請看前面 👀', title: '🔒 鎖定學生畫面', okText: '鎖定', maxlength: 80 });
  if (msg === null) return;
  view.op('attention.set', { on: true, message: msg || '請看前面 👀' }, '已鎖定全班畫面');
}

// =====================================================================
// 團隊計分板：編輯
// =====================================================================
export function scoreboardDialog(view, presetTeams) {
  const sb = view.s.scoreboard;
  let teams = presetTeams || (sb ? sb.teams.map((t) => ({ ...t })) : [1, 2, 3, 4].map((n, i) => ({ id: uid(6), name: `第 ${n} 組`, color: TEAM_COLORS[i], score: 0 })));
  let visible = sb ? sb.visible : true;
  const list = h('div.team-edit');
  const draw = () => {
    list.innerHTML = '';
    teams.forEach((t, i) => list.append(h('div.opt-row',
      h('input.color-in', { type: 'color', value: t.color, oninput: (e) => { t.color = e.target.value; } }),
      h('input.input', { value: t.name, maxlength: 30, oninput: (e) => { t.name = e.target.value; } }),
      h('input.input.score-in', { type: 'number', value: t.score, oninput: (e) => { t.score = Number(e.target.value) || 0; } }),
      teams.length > 1 ? h('button.icon-btn.sm', { type: 'button', onclick: () => { teams.splice(i, 1); draw(); } }, '✕') : null)));
    if (teams.length < 12) list.append(h('button.btn.sm.ghost', { type: 'button', onclick: () => { teams.push({ id: uid(6), name: `第 ${teams.length + 1} 組`, color: TEAM_COLORS[teams.length % TEAM_COLORS.length], score: 0 }); draw(); } }, '＋ 新增隊伍'));
  };
  draw();
  const vis = h('label.inline', h('input', { type: 'checkbox', checked: visible, onchange: (e) => { visible = e.target.checked; } }), '讓學生也看得到計分板');
  const save = async () => {
    try { await view.sync.op('score.set', { teams, visible }); m.close(); toast('計分板已更新'); }
    catch (e) { toast(errMsg(e), { type: 'error' }); }
  };
  const m = modal({
    title: '🏆 團隊計分板',
    body: h('div', h('p.small.muted', '設定隊伍後，在計分板上按 +1／+5 即可加分，全班同步顯示。'), list, vis),
    footer: [
      sb ? h('button.btn.ghost.danger-text', { onclick: async () => { if (await confirmDialog('關閉並清除計分板？', { okText: '關閉', danger: true })) { await view.op('score.set', null); m.close(); } } }, '關閉計分板') : null,
      sb ? h('button.btn.ghost', { onclick: () => { teams.forEach((t) => { t.score = 0; }); draw(); } }, '分數歸零') : null,
      h('div.spacer'),
      h('button.btn.primary', { onclick: save }, '儲存'),
    ],
  });
}

// =====================================================================
// 隨機分組
// =====================================================================
export function groupsDialog(view) {
  const picker = namesPicker(view, 'groups');
  let mode = 'count';
  const num = h('input.input.num-in', { type: 'number', min: 1, max: 50, value: 4 });
  const modeSel = h('select.input.mode-sel', { onchange: (e) => { mode = e.target.value; } },
    h('option', { value: 'count' }, '分成幾組'), h('option', { value: 'size' }, '每組幾人'));
  const result = h('div.groups-result');
  let groups = [];
  const make = () => {
    const names = shuffle(picker.get());
    if (names.length < 2) return toast('至少需要兩個名字');
    const n = Math.max(1, Math.round(+num.value || 1));
    const count = mode === 'count' ? Math.min(n, names.length) : Math.max(1, Math.ceil(names.length / n));
    groups = Array.from({ length: count }, () => []);
    names.forEach((nm, i) => groups[i % count].push(nm));
    drawResult();
  };
  const drawResult = () => {
    result.innerHTML = '';
    result.append(h('div.groups-grid', groups.map((g, i) => h('div.group-card', { style: { borderTopColor: TEAM_COLORS[i % TEAM_COLORS.length] } },
      h('b', { style: { color: TEAM_COLORS[i % TEAM_COLORS.length] } }, `第 ${i + 1} 組（${g.length}）`),
      h('ul', g.map((nm) => h('li', nm)))))));
    const text = groups.map((g, i) => `第 ${i + 1} 組：${g.join('、')}`).join('\n');
    result.append(h('div.inline.groups-actions',
      h('button.btn.sm', { onclick: make }, '🔀 重新分組'),
      h('button.btn.sm', { onclick: () => copyText(text) }, '📋 複製'),
      view.sync.isAdmin ? h('button.btn.sm', { onclick: () => { m.close(); scoreboardDialog(view, groups.map((g, i) => ({ id: uid(6), name: `第 ${i + 1} 組`, color: TEAM_COLORS[i % TEAM_COLORS.length], score: 0 }))); } }, '🏆 建立成計分板') : null,
      view.sync.canWrite ? h('button.btn.sm.primary', { onclick: publish }, '📌 發布到看板') : null,
    ));
  };
  const publish = async () => {
    const colors = ['blue', 'pink', 'yellow', 'purple', 'orange', 'lime', 'red', 'gray'];
    try {
      for (let i = groups.length - 1; i >= 0; i--) {
        await view.createPost({ title: `👥 第 ${i + 1} 組`, body: groups[i].map((n) => '- ' + n).join('\n'), color: colors[i % colors.length] }, { silent: true });
      }
      toast('分組結果已發布到看板');
      m.close();
    } catch { /* 已提示 */ }
  };
  const m = modal({
    title: '👥 隨機分組',
    wide: true,
    body: h('div.groups-dialog', picker.el, h('div.inline.groups-ctrl', modeSel, num, h('button.btn.primary', { onclick: make }, '開始分組')), result),
  });
}

// =====================================================================
// 名字輪盤
// =====================================================================
export function wheelDialog(view) {
  const picker = namesPicker(view, 'wheel');
  const W = 420;
  const cv = h('canvas.wheel-canvas', { width: W * 2, height: W * 2 });
  const ctx = cv.getContext('2d');
  const resultEl = h('div.wheel-result');
  const removeBox = h('input', { type: 'checkbox' });
  let names = [];
  let angle = 0;
  let spinning = false;
  const draw = () => {
    const c = W, r = W - 10;
    ctx.clearRect(0, 0, W * 2, W * 2);
    ctx.save();
    ctx.scale(2, 2);
    ctx.translate(c / 2 * 2 / 2, 0);
    ctx.restore();
    const cx = W, cy = W, R = W - 12;
    const n = Math.max(1, names.length);
    const seg = (Math.PI * 2) / n;
    for (let i = 0; i < n; i++) {
      ctx.beginPath();
      ctx.moveTo(cx, cy);
      ctx.arc(cx, cy, R, angle + i * seg, angle + (i + 1) * seg);
      ctx.closePath();
      ctx.fillStyle = names.length ? TEAM_COLORS[i % TEAM_COLORS.length] : '#cbd5e1';
      ctx.fill();
      ctx.strokeStyle = '#fff';
      ctx.lineWidth = 4;
      ctx.stroke();
      if (names[i]) {
        ctx.save();
        ctx.translate(cx, cy);
        ctx.rotate(angle + (i + 0.5) * seg);
        ctx.fillStyle = '#fff';
        ctx.font = `bold ${Math.max(18, Math.min(40, 520 / n))}px system-ui, "Noto Sans TC", sans-serif`;
        ctx.textAlign = 'right';
        ctx.textBaseline = 'middle';
        const label = names[i].length > 8 ? names[i].slice(0, 8) + '…' : names[i];
        ctx.fillText(label, R - 24, 0);
        ctx.restore();
      }
    }
    ctx.beginPath(); ctx.arc(cx, cy, 46, 0, Math.PI * 2); ctx.fillStyle = '#fff'; ctx.fill();
    ctx.font = 'bold 34px system-ui'; ctx.fillStyle = getComputedStyle(document.documentElement).getPropertyValue('--accent').trim() || '#4f46e5'; ctx.textAlign = 'center'; ctx.textBaseline = 'middle'; ctx.fillText('GO', cx, cy);
  };
  const load = () => { names = picker.get(); draw(); };
  const spin = () => {
    if (spinning) return;
    load();
    if (names.length < 2) return toast('至少需要兩個名字');
    spinning = true;
    resultEl.textContent = '';
    const start = angle;
    const total = Math.PI * 2 * (6 + Math.random() * 4) + Math.random() * Math.PI * 2;
    const dur = 4200;
    const t0 = performance.now();
    let lastSeg = -1;
    const step = (t) => {
      const p = Math.min(1, (t - t0) / dur);
      const e = 1 - Math.pow(1 - p, 4);
      angle = start + total * e;
      draw();
      const seg = Math.floor(((Math.PI * 1.5 - angle) % (Math.PI * 2) + Math.PI * 2) % (Math.PI * 2) / ((Math.PI * 2) / names.length));
      if (seg !== lastSeg) { lastSeg = seg; if (p < 0.97) ding(1200 - p * 600); }
      if (p < 1) requestAnimationFrame(step);
      else {
        spinning = false;
        const winner = names[seg];
        resultEl.innerHTML = '';
        resultEl.append(h('span', '🎉 '), h('b', winner));
        beep();
        if (removeBox.checked) {
          setTimeout(() => {
            const ta = picker.el.querySelector('textarea');
            ta.value = ta.value.split('\n').filter((x) => x.trim() !== winner).join('\n');
            load();
          }, 1500);
        }
      }
    };
    requestAnimationFrame(step);
  };
  cv.addEventListener('click', spin);
  picker.el.querySelector('textarea').addEventListener('input', () => { if (!spinning) load(); });
  modal({
    title: '🎡 名字輪盤',
    wide: true,
    body: h('div.wheel-dialog',
      h('div.wheel-side', picker.el, h('label.inline.small', removeBox, '抽中的人自動移出名單')),
      h('div.wheel-main', h('div.wheel-wrap', h('div.wheel-pointer', '▼'), cv), resultEl, h('button.btn.primary', { onclick: spin }, '🎡 轉！'))),
  });
  load();
}

// =====================================================================
// 噪音計
// =====================================================================
export async function noiseMeter() {
  if (!navigator.mediaDevices) return toast('這個瀏覽器不支援麥克風', { type: 'error' });
  let stream;
  try { stream = await navigator.mediaDevices.getUserMedia({ audio: { echoCancellation: false, noiseSuppression: false, autoGainControl: false } }); }
  catch { return toast('無法使用麥克風，請允許權限', { type: 'error' }); }
  const actx = new (window.AudioContext || window.webkitAudioContext)();
  const src = actx.createMediaStreamSource(stream);
  const an = actx.createAnalyser();
  an.fftSize = 1024;
  src.connect(an);
  const data = new Float32Array(an.fftSize);
  let threshold = Number(localStorage.getItem('db:noise') || 60);
  let level = 0, over = 0, alarms = 0, raf;
  const face = h('div.noise-face', '😊');
  const bar = h('div.noise-bar', h('span.noise-fill'), h('span.noise-line'));
  const label = h('div.noise-label', '安靜');
  const count = h('div.small.muted', '');
  const slider = h('input', { type: 'range', min: 20, max: 95, value: threshold, oninput: (e) => { threshold = +e.target.value; localStorage.setItem('db:noise', threshold); } });
  const box = h('div.noise', face, bar, label, h('label.noise-th', h('span', '容許音量'), slider), count);
  const loop = () => {
    an.getFloatTimeDomainData(data);
    let sum = 0;
    for (const v of data) sum += v * v;
    const rms = Math.sqrt(sum / data.length);
    const db = 20 * Math.log10(Math.max(rms, 1e-5));
    const target = Math.max(0, Math.min(100, (db + 60) * (100 / 55)));
    level += (target - level) * 0.15;
    bar.querySelector('.noise-fill').style.width = level + '%';
    bar.querySelector('.noise-line').style.left = threshold + '%';
    const ratio = level / threshold;
    const st = ratio < 0.6 ? ['😊', '安靜', 'ok'] : ratio < 0.9 ? ['🙂', '剛剛好', 'ok'] : ratio < 1 ? ['😐', '有點吵囉', 'warn'] : ['😱', '太吵了！', 'loud'];
    face.textContent = st[0];
    label.textContent = st[1];
    box.dataset.state = st[2];
    if (level > threshold) { over++; if (over === 45) { alarms++; beep(); count.textContent = `已提醒 ${alarms} 次`; } }
    else over = Math.max(0, over - 2);
    if (over > 90) over = 0;
    raf = requestAnimationFrame(loop);
  };
  loop();
  modal({
    title: '🔊 噪音計',
    wide: true,
    body: box,
    onClose: () => { cancelAnimationFrame(raf); stream.getTracks().forEach((t) => t.stop()); actx.close(); },
  });
}

// =====================================================================
// 觀摩互評
// =====================================================================
const REVIEW_PRESETS = [
  ['內容完整', '創意表現', '清楚易懂'],
  ['觀點明確', '證據充分', '表達清楚'],
  ['美感設計', '主題切合', '用心程度'],
];
export function reviewStartDialog(view) {
  const r = view.s.review;
  if (r) { reviewManage(view); return; }
  let criteria = REVIEW_PRESETS[0].slice();
  const list = h('div.review-crit');
  const draw = () => {
    list.innerHTML = '';
    criteria.forEach((c, i) => list.append(h('div.opt-row',
      h('span.crit-no', i + 1),
      h('input.input', { value: c, maxlength: 40, placeholder: '評分向度，例如：內容完整', oninput: (e) => { criteria[i] = e.target.value; } }),
      criteria.length > 1 ? h('button.icon-btn.sm', { type: 'button', onclick: () => { criteria.splice(i, 1); draw(); } }, '✕') : null)));
    if (criteria.length < 5) list.append(h('button.btn.sm.ghost', { type: 'button', onclick: () => { criteria.push(''); draw(); } }, '＋ 新增向度'));
  };
  draw();
  const presets = h('div.inline.small', h('span.muted', '套用：'), REVIEW_PRESETS.map((p) => h('button.btn.sm', { type: 'button', onclick: () => { criteria = p.slice(); draw(); } }, p.join('／'))));
  const per = h('input.input.num-in', { type: 'number', min: 1, max: 10, value: 2 });
  const anon = h('input', { type: 'checkbox', checked: true });
  const instr = h('textarea.input', { rows: 2, maxlength: 300, placeholder: '給學生的說明（選填），例如：請具體寫出一個優點和一個建議' });
  const sections = [...view.s.sections.values()].sort((a, b) => a.sort - b.sort);
  const secSel = h('select.input', h('option', { value: '' }, '全部貼文'), sections.map((s) => h('option', { value: s.id }, s.title || '未命名分區')));
  const start = async () => {
    const crit = criteria.map((c) => c.trim()).filter(Boolean);
    if (!crit.length) return toast('至少要一個評分向度');
    try {
      await view.sync.op('review.start', { criteria: crit, perStudent: +per.value || 2, anonymous: anon.checked, instructions: instr.value, sectionId: secSel.value || null });
      m.close();
      toast('互評開始！每位學生都會收到互評任務 ✍');
    } catch (e) { toast(errMsg(e), { type: 'error' }); }
  };
  const m = modal({
    title: '✍ 觀摩互評',
    body: h('div.review-dialog',
      h('p.small.muted', '系統會平均分配每位學生去看同學的作品，用星等評分並寫下回饋。學生不會評到自己的作品。'),
      h('h4', '評分向度（1–5 顆星）'), list, presets,
      h('div.grid2',
        h('label.field', h('span', '每人互評幾份作品'), per),
        h('label.field', h('span', '互評範圍'), secSel)),
      h('label.inline', anon, '匿名互評（作者看不到評分者名字，老師看得到）'),
      instr),
    footer: [h('div.spacer'), h('button.btn.ghost', { onclick: () => m.close() }, '取消'), h('button.btn.primary', { onclick: start }, '開始互評')],
  });
}

function reviewManage(view) {
  const body = h('div.review-manage');
  const draw = () => {
    const r = view.s.review;
    body.innerHTML = '';
    if (!r) { m.close(); return; }
    const prog = r.progress || [];
    const doneAll = prog.filter((p) => p.done >= p.assigned).length;
    body.append(
      h('div.stat-tiles', tileEl('參與學生', prog.length), tileEl('已完成', doneAll), tileEl('評語總數', r.total || 0)),
      h('div.inline',
        h('button.btn.sm', { onclick: () => view.op('review.update', { open: !r.open }) }, r.open ? '⏹ 停止互評' : '▶ 重新開放'),
        h('button.btn.sm' + (r.revealed ? '' : '.primary'), { onclick: () => view.op('review.update', { revealed: !r.revealed }) }, r.revealed ? '🙈 收回結果' : '📢 公布結果給學生'),
        h('button.btn.sm.ghost', { onclick: () => { m.close(); reviewResults(view); } }, '📊 看各作品結果')),
      h('h4', '學生進度'),
      prog.length ? h('div.review-prog', prog.sort((a, b) => a.done - b.done).map((p) => h('div.rp-row',
        h('span', p.name), h('div.team-bar', h('span', { style: { width: (p.assigned ? (p.done / p.assigned) * 100 : 0) + '%', background: p.done >= p.assigned ? '#9333ea' : '#6366f1' } })),
        h('small', `${p.done}/${p.assigned}`)))) : h('p.muted.small', '學生進入看板後就會收到任務。'),
    );
  };
  const m = modal({
    title: '✍ 觀摩互評進行中',
    body,
    footer: [h('button.btn.ghost.danger-text', { onclick: async () => { if (await confirmDialog('結束這一輪互評？評分紀錄會保留，可在「課後匯出」下載。', { okText: '結束' })) { await view.op('review.end', null); m.close(); } } }, '結束互評'), h('div.spacer'), h('button.btn', { onclick: () => m.close() }, '關閉')],
  });
  const off = view.sync.on('review', draw);
  m.el.addEventListener('close', off);
  draw();
}
function tileEl(label, n) { return h('div.tile', h('b', n), h('span', label)); }

function starsInput(value, onChange) {
  const wrap = h('div.stars-in');
  const draw = () => {
    wrap.innerHTML = '';
    for (let i = 1; i <= 5; i++) wrap.append(h('button' + (i <= value ? '.on' : ''), { type: 'button', title: `${i} 顆星`, onclick: () => { value = i; onChange(i); draw(); } }, '★'));
  };
  draw();
  return wrap;
}
export function starsText(v) { return v === null || v === undefined ? '—' : '★'.repeat(Math.round(v)) + '☆'.repeat(5 - Math.round(v)); }

export function reviewForm(view, postId) {
  const r = view.s.review;
  const p = view.s.posts.get(postId);
  if (!r || !p) return;
  const prev = r.done[postId];
  const scores = prev ? prev.scores.slice() : r.criteria.map(() => 0);
  const comment = h('textarea.input', { rows: 3, maxlength: 1000, placeholder: '寫下具體的優點與建議…', value: prev ? prev.comment : '' });
  const idx = r.tasks.indexOf(postId);
  const submit = async () => {
    if (scores.some((s) => !s)) return toast('每個向度都要給星星喔');
    try {
      await view.sync.op('review.submit', { postId, scores, comment: comment.value });
      const next = r.tasks.find((id) => id !== postId && !view.s.review.done[id]);
      m.close();
      toast(next ? '已送出！繼續下一份 👉' : '互評全部完成，謝謝你 🎉');
      if (next) setTimeout(() => reviewForm(view, next), 250);
    } catch (e) { toast(errMsg(e), { type: 'error' }); }
  };
  const m = modal({
    title: `✍ 互評 ${idx + 1} / ${r.tasks.length}`,
    wide: true,
    body: h('div.review-form',
      h('div.review-post.c-' + (p.color || 'default'),
        view.renderAttachment(p, true),
        p.title ? h('h3', p.title) : null,
        p.body ? h('div.md', { html: view.mdHtml(p.body) }) : null),
      h('div.review-side',
        r.instructions ? h('p.review-instr', r.instructions) : null,
        r.criteria.map((c, i) => h('div.crit-row', h('b', c), starsInput(scores[i], (v) => { scores[i] = v; })),
        ),
        h('label.field', h('span', '回饋'), comment),
        r.anonymous ? h('p.small.muted', '🙈 匿名：作者看不到你的名字') : null)),
    footer: [h('div.spacer'), h('button.btn.ghost', { onclick: () => m.close() }, '稍後'), h('button.btn.primary', { onclick: submit, disabled: !r.open }, r.open ? (prev ? '更新評分' : '送出') : '互評已停止')],
  });
}

export function reviewResults(view) {
  const r = view.s.review;
  if (!r) return;
  const posts = [...view.s.posts.values()].filter((p) => !p.deletedAt && r.summaries[p.id]);
  const sortBy = h('select.input.mode-sel', h('option', { value: 'avg' }, '依平均分數'), h('option', { value: 'count' }, '依評語數'));
  const list = h('div.review-results');
  const draw = () => {
    list.innerHTML = '';
    const avg = (s) => { const v = s.avg.filter((x) => x !== null); return v.length ? v.reduce((a, b) => a + b, 0) / v.length : 0; };
    const sorted = posts.slice().sort((a, b) => sortBy.value === 'avg' ? avg(r.summaries[b.id]) - avg(r.summaries[a.id]) : r.summaries[b.id].count - r.summaries[a.id].count);
    if (!sorted.length) { list.append(h('p.muted', '還沒有評分')); return; }
    for (const p of sorted) {
      const s = r.summaries[p.id];
      list.append(h('div.rr-row',
        h('div.rr-main', h('b', p.title || (p.body || '').slice(0, 40) || '（無標題）'), h('small', `${p.authorName || '匿名'} · ${s.count} 份評分`)),
        h('div.rr-scores', r.criteria.map((c, i) => h('div', h('small', c), h('span.stars', starsText(s.avg[i])), h('b', s.avg[i] ?? '—')))),
        h('button.btn.sm.ghost', { onclick: () => { m.close(); view.openDetail(p.id); } }, '查看'),
      ));
    }
  };
  sortBy.onchange = draw;
  const m = modal({ title: '📊 互評結果', wide: true, body: h('div', h('div.inline', sortBy), list) });
  draw();
}

// 貼文卡片上的互評標記
export function reviewChip(view, p) {
  const r = view.s.review;
  if (!r) return null;
  if (r.tasks.includes(p.id)) {
    const done = !!r.done[p.id];
    return h('button.chip.review-chip' + (done ? '.done' : '.todo'), { title: '互評這份作品', onclick: (e) => { e.stopPropagation(); reviewForm(view, p.id); } }, done ? '✔ 已互評' : '✍ 請互評');
  }
  const s = r.summaries[p.id];
  if (!s) return null;
  const vals = s.avg.filter((x) => x !== null);
  const avg = vals.length ? vals.reduce((a, b) => a + b, 0) / vals.length : 0;
  return h('span.chip.review-chip', { title: `${s.count} 份互評` }, `⭐ ${avg.toFixed(1)}`, h('small', ` ×${s.count}`));
}
export function reviewDetail(view, p) {
  const r = view.s.review;
  const s = r && r.summaries[p.id];
  if (!s) return null;
  return h('section.review-detail',
    h('h3', `✍ 互評結果（${s.count} 份）`),
    h('div.rr-scores', r.criteria.map((c, i) => h('div', h('small', c), h('span.stars', starsText(s.avg[i])), h('b', s.avg[i] ?? '—')))),
    s.comments && s.comments.length ? h('div.review-comments', s.comments.map((c) => h('div.review-comment',
      h('div.small', starsText(c.scores.reduce((a, b) => a + b, 0) / c.scores.length), c.name ? h('b', ' ' + c.name) : null),
      h('p', c.text)))) : null);
}
