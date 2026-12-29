// 後端多人情境冒煙測試：node scripts/smoke.mjs [http://localhost:8795]
const BASE = process.argv[2] || 'http://localhost:8795';
let fails = 0;
const ok = (cond, msg) => { console.log((cond ? '✅' : '❌') + ' ' + msg); if (!cond) fails++; };

// 需要本機 .dev.vars：DEV_LOGIN=1、ADMIN_EMAILS=admin@test.local
let COOKIE = '';
async function api(path, body, cookie = COOKIE) {
  const headers = { 'content-type': 'application/json' };
  if (cookie) headers.cookie = cookie;
  const r = await fetch(BASE + path, body ? { method: 'POST', headers, body: JSON.stringify(body) } : { headers });
  const text = await r.text();
  let data = null;
  try { data = JSON.parse(text); } catch { console.log(`⚠ 非 JSON 回應 ${r.status} ${path}: ${text.slice(0, 200).replace(/\s+/g, ' ')}`); }
  return { status: r.status, data };
}

async function login(email) {
  const r = await fetch(BASE + '/api/auth/dev', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ email }) });
  const set = r.headers.get('set-cookie') || '';
  const data = await r.json();
  return { cookie: set.split(';')[0], user: data.user, status: r.status };
}
function client(id, { cid, name, pw = '', k = '', cookie = '' }) {
  return new Promise((resolve, reject) => {
    const q = new URLSearchParams({ cid, name, pw, k });
    const ws = new WebSocket(`${BASE.replace('http', 'ws')}/api/boards/${id}/ws?${q}`, cookie ? { headers: { cookie } } : undefined);
    const c = { ws, msgs: [], state: null, pending: new Map(), n: 0 };
    c.op = (op, data) => new Promise((res, rej) => {
      const rid = 'r' + c.n++;
      c.pending.set(rid, { res, rej });
      ws.send(JSON.stringify({ t: 'op', op, data, rid }));
    });
    c.wait = (pred, ms = 2000) => new Promise((res, rej) => {
      const found = c.msgs.find(pred);
      if (found) return res(found);
      const t = setTimeout(() => rej(new Error('timeout waiting')), ms);
      c.waiter = (m) => { if (pred(m)) { clearTimeout(t); c.waiter = null; res(m); } };
    });
    ws.onmessage = (e) => {
      const m = JSON.parse(e.data);
      if (m.t === 'ack') { const p = c.pending.get(m.rid); c.pending.delete(m.rid); return m.ok ? p.res(m.result) : p.rej(new Error(m.error)); }
      if (m.t === 'hello') { c.state = m; if (!c.ready) { c.ready = true; resolve(c); } }
      c.msgs.push(m);
      c.waiter && c.waiter(m);
    };
    ws.onerror = () => reject(new Error('ws error'));
    ws.onclose = (e) => { c.closedCode = e.code; if (!c.ready) reject(new Error('closed ' + e.code)); };
  });
}
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

// ---------- 帳號與白名單 ----------
ok((await api('/api/boards', { board: { title: 'x' } }, '')).status === 401, '未登入不能建立看板');
const sup = await login('admin@test.local');
ok(sup.status === 200 && sup.user.role === 'super', '最高管理者登入（ADMIN_EMAILS）');
COOKIE = sup.cookie;
const me = await api('/api/auth/me');
ok(me.data.user && me.data.user.email === 'admin@test.local', '用 cookie 取得目前使用者');
const stranger = await login('nobody@gmail.com');
ok(stranger.user.role === 'member', '一般帳號預設不是老師');
ok((await api('/api/boards', { board: { title: 'x' } }, stranger.cookie)).status === 403, '非老師不能建立看板');
ok((await api('/api/admin/whitelist', null, stranger.cookie)).status === 403, '非管理者不能看白名單');
const wl = await api('/api/admin/whitelist/add', { entries: [{ entry: 'teacher@gmail.com', role: 'teacher', note: '測試' }, { entry: '@school.edu.tw', role: 'teacher' }, { entry: 'bad entry', role: 'teacher' }] });
ok(wl.status === 200 && wl.data.added.length === 2 && wl.data.skipped.length === 1, '白名單新增（含網域、略過錯誤格式）');
const t1 = await login('teacher@gmail.com');
ok(t1.user.role === 'teacher', '白名單帳號成為老師');
const t2 = await login('mary@school.edu.tw');
ok(t2.user.role === 'teacher', '網域白名單生效');
const tb = await api('/api/boards', { board: { title: '老師的看板' } }, t1.cookie);
ok(tb.status === 200 && tb.data.id, '老師可以建立看板');
const mine = await api('/api/me/boards', null, t1.cookie);
ok(mine.data.list.some((b) => b.id === tb.data.id && b.title === '老師的看板'), '我的看板清單（伺服器端）');
const otherMine = await api('/api/me/boards', null, t2.cookie);
ok(!otherMine.data.list.some((b) => b.id === tb.data.id), '別的老師看不到我的看板');
const ownerWs = await client(tb.data.id, { cid: 'whatever', name: 'x', cookie: t1.cookie });
ok(ownerWs.state.you.role === 'admin' && ownerWs.state.you.cid.startsWith('g:'), '擁有者用帳號登入即為管理者（不需金鑰）');
const t2Ws = await client(tb.data.id, { cid: 'x2', name: 'x', cookie: t2.cookie });
ok(t2Ws.state.you.role === 'write', '其他老師進入只是一般參與者');
await ownerWs.op('board.coadmins', { emails: ['mary@school.edu.tw'] });
const t2b = await t2Ws.wait((m) => m.t === 'hello' && m.you.role === 'admin');
ok(!!t2b, '加入共同管理者後角色即時升級');
let e2 = null;
try { await t2Ws.op('board.coadmins', { emails: [] }); } catch (e) { e2 = e.message; }
ok(e2 === 'forbidden', '共同管理者不能改共同管理者名單');
// 登入限定
await ownerWs.op('board.update', { loginRequired: true });
ok((await api(`/api/boards/${tb.data.id}/join`, { cid: 'anon', name: 'a' }, '')).data.error === 'login_required', '需要登入的看板擋下匿名訪客');
ok((await api(`/api/boards/${tb.data.id}/join`, { cid: 'anon', name: 'a' }, stranger.cookie)).status === 200, '登入的一般帳號可進入');
await ownerWs.op('board.update', { allowedDomain: 'school.edu.tw' });
ok((await api(`/api/boards/${tb.data.id}/join`, { cid: 'anon', name: 'a' }, stranger.cookie)).data.error === 'domain', '網域限制擋下其他網域');
await ownerWs.op('board.update', { loginRequired: false, allowedDomain: '' });
// 偽造 x-user 無效
const fake = await fetch(`${BASE}/api/boards/${tb.data.id}/join`, { method: 'POST', headers: { 'content-type': 'application/json', 'x-user': encodeURIComponent(JSON.stringify({ email: 'teacher@gmail.com', role: 'super' })) }, body: JSON.stringify({ cid: 'evil', name: 'e' }) });
ok((await fake.json()).role !== 'admin', '偽造 x-user 標頭無效');
ok((await fetch(`${BASE}/api/boards/${tb.data.id}/_set-deleted`, { method: 'POST', body: '{"deleted":true}' })).status === 404, '內部路徑不能從外部呼叫');
// 封存、刪除、復原
ok((await api(`/api/me/boards/${tb.data.id}/archive`, { archived: true }, t2.cookie)).status === 403, '非擁有者不能封存');
ok((await api(`/api/me/boards/${tb.data.id}/archive`, { archived: true }, t1.cookie)).status === 200, '擁有者封存看板');
ok((await api('/api/me/boards', null, t1.cookie)).data.list.find((b) => b.id === tb.data.id).archived, '封存狀態寫入清單');
ok((await api(`/api/me/boards/${tb.data.id}/delete`, {}, t1.cookie)).status === 200, '擁有者刪除看板');
await ownerWs.wait((m) => m.t === 'kicked');
ok(true, '刪除後線上的人被踢出');
ok((await api(`/api/boards/${tb.data.id}/info`, null, '')).status === 410, '已刪除看板回 410');
ok((await api(`/api/me/boards/${tb.data.id}/delete`, { restore: true })).status === 200, '管理者復原看板');
ok((await api(`/api/boards/${tb.data.id}/info`, null, '')).status === 200, '復原後可再進入');
// 管理後台
const users = await api('/api/admin/users');
ok(users.data.list.length >= 4 && users.data.list.find((u) => u.email === 'teacher@gmail.com').boards >= 1, '後台使用者清單含看板數');
ok((await api('/api/admin/boards')).data.list.some((b) => b.id === tb.data.id), '後台所有看板');
await api('/api/admin/whitelist/remove', { entry: 'teacher@gmail.com' });
ok((await api('/api/auth/me', null, t1.cookie)).data.user.role === 'member', '移出白名單立即失去老師權限');
ok((await api('/api/boards', { board: { title: 'y' } }, t1.cookie)).status === 403, '移出後不能再建立看板');
// 認領匿名看板
await api('/api/admin/whitelist/add', { entries: [{ entry: 'teacher@gmail.com', role: 'teacher' }] });
ok((await api('/api/auth/logout', {}, stranger.cookie)).status === 200, '登出');
ok((await api('/api/auth/me', null, stranger.cookie)).data.user === null, '登出後 session 失效');
for (const c of [ownerWs, t2Ws]) c.ws.close();

const created = await api('/api/boards', { board: { title: '測試看板', format: 'wall' }, sections: [{ title: 'A' }, { title: 'B' }] });
ok(created.status === 200 && created.data.id, '建立看板');
const { id, adminKey } = created.data;
ok((await api(`/api/boards/${id}/info`)).data.title === '測試看板', '讀取看板資訊');
ok((await api('/api/boards/zzzzzzzz/info')).status === 404, '不存在的看板回 404');

const admin = await client(id, { cid: 'admin-1', name: '老師', k: adminKey });
const stu = await client(id, { cid: 'stu-1', name: '小明' });
const stu2 = await client(id, { cid: 'stu-2', name: '小華' });
ok(admin.state.you.role === 'admin', '管理者角色');
ok(stu.state.you.role === 'write', '學生角色為可發文');
ok(admin.state.sections.length === 2, '分區已建立');

// 發文與即時同步
const r1 = await stu.op('post.create', { title: '小明的點子', body: '幹你娘測試' });
const ev = await stu2.wait((m) => m.t === 'post' && m.post.id === r1.id);
ok(!!ev, '其他人即時收到新貼文');
ok(ev.post.body.includes('＊'), '不雅字詞被過濾');

// 權限：不能改別人的貼文
let err = null;
try { await stu2.op('post.update', { id: r1.id, title: 'hack' }); } catch (e) { err = e.message; }
ok(err === 'forbidden', '不能修改別人的貼文');

// 反應與投票預算
await admin.op('board.update', { voteBudget: 1 });
const r2 = await stu2.op('post.create', { title: '小華的點子' });
await stu.op('react', { postId: r1.id, kind: 'like', value: 1 });
err = null;
try { await stu.op('react', { postId: r2, kind: 'like', value: 1 }); } catch (e) { err = e.message; }
try { await stu.op('react', { postId: r2.id, kind: 'like', value: 1 }); } catch (e) { err = e.message; }
ok(err === 'budget_exceeded', '投票預算用完會被擋');
await stu.op('react', { postId: r1.id, kind: 'like', value: 0 });
await stu.op('react', { postId: r2.id, kind: 'like', value: 1 });
ok(true, '收回票後可以改投');

// 留言
await stu2.op('comment.create', { postId: r1.id, body: '好點子！' });
ok(!!(await stu.wait((m) => m.t === 'comment' && m.comment.postId === r1.id)), '留言即時同步');

// 隱藏作答
await admin.op('board.update', { hiddenUntilReveal: true });
await stu.wait((m) => m.t === 'hello' && m.board.hiddenUntilReveal);
const latest = (c) => [...c.msgs].reverse().find((m) => m.t === 'hello');
ok(latest(stu).posts.every((p) => p.authorId === 'stu-1'), '隱藏作答：學生只看到自己的貼文');
ok(latest(admin).posts.length >= 2, '隱藏作答：老師看得到全部');
stu.msgs = [];
await admin.op('board.update', { hiddenUntilReveal: false });
const rev = await stu.wait((m) => m.t === 'hello' && !m.board.hiddenUntilReveal);
ok(rev.posts.length >= 2, '揭曉後學生看到全部');

// 審核
await admin.op('board.update', { moderation: true });
await sleep(100);
const r3 = await stu.op('post.create', { title: '待審貼文' });
ok(r3.status === 'pending', '審核模式下貼文為待審');
await sleep(150);
ok(!stu2.msgs.some((m) => m.t === 'post' && m.post.id === r3.id), '待審貼文其他學生看不到');
await admin.op('post.approve', { id: r3.id });
ok(!!(await stu2.wait((m) => m.t === 'post' && m.post.id === r3.id && m.post.status === 'published')), '核准後其他學生看得到');
await admin.op('board.update', { moderation: false });
await sleep(100);

// 刪除→回收筒→還原
await stu.op('post.delete', { id: r1.id });
ok(!!(await stu2.wait((m) => m.t === 'post-del' && m.id === r1.id)), '刪除後其他人移除');
ok(!!(await admin.wait((m) => m.t === 'post' && m.post.id === r1.id && m.post.deletedAt)), '管理者在回收筒看得到');
await admin.op('post.restore', { id: r1.id });
ok(!!(await stu2.wait((m) => m.t === 'post' && m.post.id === r1.id && !m.post.deletedAt)), '還原後重新出現');

// 凍結
await admin.op('board.update', { frozen: true });
err = null;
try { await stu.op('post.create', { title: 'x' }); } catch (e) { err = e.message; }
ok(err === 'frozen', '凍結時不能發文');
await admin.op('board.update', { frozen: false });

// 計時器、聚光燈
await admin.op('timer.set', { duration: 60, label: '討論' });
ok(!!(await stu.wait((m) => m.t === 'timer' && m.timer && m.timer.duration === 60)), '計時器同步');
await admin.op('spotlight.set', { postId: r2.id });
ok(!!(await stu.wait((m) => m.t === 'spotlight' && m.spotlight && m.spotlight.postId === r2.id)), '聚光燈同步');
err = null;
try { await stu.op('timer.set', { duration: 5 }); } catch (e) { err = e.message; }
ok(err === 'forbidden', '學生不能操作計時器');

// 看板密碼防猜
{
  const r = await api('/api/boards', { board: { title: '密碼防猜' }, password: 'right-pw' });
  const b2 = r.data.id, tries = [];
  for (let i = 0; i < 62; i++) tries.push((await api(`/api/boards/${b2}/join`, { cid: 'guess', name: 'x', pw: 'no' + i }, '-')).data.error);
  ok(tries[0] === 'password' && tries[59] === 'password' && tries[61] === 'too_many', '看板密碼輸錯太多次會暫停');
  ok((await api(`/api/boards/${b2}/join`, { cid: 'own', name: 'x', k: r.data.adminKey }, '-')).data.role === 'admin', '老師用管理連結不受影響');
}
// 投票貼文、清單
const poll = await stu.op('post.create', { title: '投票', att: { type: 'poll', options: ['甲', '乙'] } });
await stu2.op('react', { postId: poll.id, kind: 'poll', value: 1 });
ok(!!(await stu.wait((m) => m.t === 'react' && m.r.k === 'poll' && m.r.v === 2)), '投票貼文同步');
// 附件網址不能是會執行程式的網址
for (const url of ['javascript:alert(1)', ' java\nscript:alert(1)', 'data:text/html,x', '//evil.example/x']) {
  let blocked = false;
  try { await stu.op('post.update', { id: poll.id, att: { type: 'image', url } }); } catch (e) { blocked = /bad_field/.test(e.message); }
  ok(blocked, '擋下危險的附件網址：' + JSON.stringify(url.slice(0, 16)));
}
{
  const bad = await stu.op('post.create', { title: '危險連結', att: { type: 'link', url: 'https://a.example', image: 'javascript:alert(1)' } });
  await sleep(100);
  ok(!JSON.stringify(stu.msgs).includes('javascript:alert'), '新增貼文時丟掉危險的附件');
  await stu.op('post.delete', { id: bad.id });
  const r = await fetch(BASE + '/api/auth/logout', { method: 'POST', headers: { origin: 'https://evil.example' } });
  ok(r.status === 403, '其他網站不能代替使用者送出操作');
}
const cl = await stu.op('post.create', { title: '清單', att: { type: 'checklist', items: [{ text: 'a', done: false }] } });
await stu2.op('check.toggle', { postId: cl.id, index: 0 });
ok(!!(await stu.wait((m) => m.t === 'post' && m.post.id === cl.id && m.post.att.items[0].done)), '勾選清單同步');

// 畫布連線
const con = await stu.op('connector.create', { from: r2.id, to: poll.id });
ok(!!(await stu2.wait((m) => m.t === 'connector' && m.connector.id === con.id)), '畫布連線同步');

// 附件上傳
const up = await fetch(`${BASE}/api/boards/${id}/files`, { method: 'POST', headers: { 'content-type': 'text/plain', 'x-cid': 'stu-1', 'x-filename': encodeURIComponent('測試.txt') }, body: 'hello 點點板' });
const upText = await up.text();
let upj = {};
try { upj = JSON.parse(upText); } catch { console.log(`⚠ 上傳回應非 JSON ${up.status}: ${upText.slice(0, 300).replace(/\s+/g, ' ')}`); }
ok(up.ok && upj.url, '上傳附件');
const dl = await fetch(BASE + upj.url);
ok((await dl.text()) === 'hello 點點板', '下載附件內容正確');

// 匯出
const ex = await fetch(`${BASE}/api/boards/${id}/export`, { headers: { 'x-cid': 'admin-1', 'x-key': adminKey } });
const exText = await ex.text();
let exj = { posts: [] };
try { exj = JSON.parse(exText); } catch { console.log(`⚠ 匯出回應非 JSON ${ex.status}: ${exText.slice(0, 300).replace(/\s+/g, ' ')}`); }
ok(ex.ok && exj.posts.length >= 4, '管理者匯出 JSON');
ok((await fetch(`${BASE}/api/boards/${id}/export`, { headers: { 'x-cid': 'stu-1' } })).status === 403, '學生不能匯出');

// 密碼
await admin.op('board.update', { password: 'abc123' });
ok((await api(`/api/boards/${id}/join`, { cid: 'x', name: 'x', pw: 'wrong' }, '')).status === 401, '錯誤密碼被拒');
ok((await api(`/api/boards/${id}/join`, { cid: 'x', name: 'x', pw: 'abc123' }, '')).status === 200, '正確密碼可進入');
ok((await api(`/api/boards/${id}/join`, { cid: 'x', name: 'x', k: adminKey }, '')).data.role === 'admin', '管理金鑰免密碼');

// 匯入成新看板
const imp = await api('/api/boards', exj);
const impInfo = await api(`/api/boards/${imp.data.id}/info`);
ok(imp.status === 200 && impInfo.data.title === '測試看板', '匯入成新看板');

// ---------- 課堂工具 ----------
await admin.op('board.update', { password: '' });
await stu.op('hand.raise', {});
ok((await admin.wait((m) => m.t === 'hands' && m.hands.some((x) => x.cid === 'stu-1'))), '學生舉手，老師即時看到');
await admin.op('hand.lower', { cid: 'stu-1' });
ok((await stu.wait((m) => m.t === 'hands' && m.lowered === 'stu-1')).by === 'teacher', '老師請學生發言（放下手）');
await admin.op('board.update', { handsEnabled: false });
err = null; try { await stu.op('hand.raise', {}); } catch (e) { err = e.message; } ok(err === 'hands_off', '關閉舉手後學生不能舉手');
await admin.op('quiz.start', { question: '1+1=?', type: 'choice', options: ['1', '2', '3'], correct: 1 });
const qs = await stu.wait((m) => m.t === 'quiz' && m.quiz);
ok(qs.quiz.counts === undefined && qs.quiz.correct === undefined, '快問快答：學生看不到結果與正解');
await stu.op('quiz.answer', { value: 1 });
await stu2.op('quiz.answer', { value: 0 });
const qa = await admin.wait((m) => m.t === 'quiz' && m.quiz && m.quiz.total === 2);
ok(qa.quiz.counts[1] === 1 && qa.quiz.counts[0] === 1 && qa.quiz.answered.length === 2, '老師即時看到作答統計');
await admin.op('quiz.update', { revealed: true, closed: true });
const qr = await stu.wait((m) => m.t === 'quiz' && m.quiz && m.quiz.revealed);
ok(qr.quiz.correct === 1 && qr.quiz.mine === 1, '公布後學生看到正解與自己的答案');
err = null; try { await stu.op('quiz.answer', { value: 2 }); } catch (e) { err = e.message; } ok(err === 'quiz_closed', '截止後不能作答');
await admin.op('quiz.start', { question: '心情？', type: 'text' });
await stu.op('quiz.answer', { value: '很好' });
await admin.op('quiz.end', null);
err = null; try { await stu.op('quiz.start', { question: 'x', type: 'yesno' }); } catch (e) { err = e.message; } ok(err === 'forbidden', '學生不能出題');
await admin.op('attention.set', { on: true, message: '看黑板' });
ok((await stu.wait((m) => m.t === 'attention' && m.attention)).attention.message === '看黑板', '請看前面：學生畫面鎖定');
await admin.op('attention.set', { on: false });
await admin.op('score.set', { visible: true, teams: [{ id: 't1', name: '紅隊', color: '#ef4444', score: 0 }, { id: 't2', name: '藍隊', color: '#3b82f6', score: 0 }] });
await admin.op('score.add', { id: 't1', delta: 5 });
ok((await stu.wait((m) => m.t === 'scoreboard' && m.scoreboard && m.scoreboard.teams[0].score === 5)), '計分板即時同步');
// 觀摩互評
await admin.op('review.start', { criteria: ['內容', '創意'], perStudent: 1, anonymous: true });
const rv = await stu.wait((m) => m.t === 'review' && m.review && m.review.tasks.length);
const task = rv.review.tasks[0];
ok(task && admin.state && true, '互評：學生拿到任務');
const taskPost = [...stu.msgs].reverse().find((m) => m.t === 'hello').posts.find((p) => p.id === task);
ok(!taskPost || taskPost.authorId !== 'stu-1', '不會分配到自己的作品');
err = null; try { await stu.op('review.submit', { postId: task, scores: [5] }); } catch (e) { err = e.message; } ok(err === 'need_scores', '每個向度都要評分');
await stu.op('review.submit', { postId: task, scores: [5, 4], comment: '很棒' });
const rva = await admin.wait((m) => m.t === 'review' && m.review && m.review.total === 1);
ok(rva.review.summaries[task].avg[0] === 5 && rva.review.summaries[task].comments[0].name === '小明', '老師看到互評結果與評分者');
const notMine = (await stu2.wait((m) => m.t === 'review' && m.review)).review;
ok(Object.keys(notMine.summaries).length === 0, '公布前學生看不到別人的互評結果');
err = null; try { await stu.op('review.submit', { postId: 'nope', scores: [1, 1] }); } catch (e) { err = e.message; } ok(err === 'not_assigned', '不能評未分配的作品');
await admin.op('review.update', { revealed: true });
const rvp = await stu.wait((m) => m.t === 'review' && m.review && m.review.revealed);
ok(Object.keys(rvp.review.summaries).length >= 1, '公布後大家看得到平均分數');
// 課後匯出資料
const ex2 = await (await fetch(`${BASE}/api/boards/${id}/export`, { headers: { 'x-cid': 'admin-1', 'x-key': adminKey } })).json();
ok(ex2.quizHistory.length === 2 && ex2.reviews.length === 1 && Object.keys(ex2.people).length >= 2, '匯出含作答紀錄、互評、參與名單');

for (const c of [admin, stu, stu2]) c.ws.close();

// ---------- 永久清除與保存期限 ----------
{
  const DAY = 86400000;
  const mk = async (body) => (await api('/api/boards', body)).data;
  const upload = async (bid, text) => (await (await fetch(`${BASE}/api/boards/${bid}/files`, { method: 'POST', headers: { 'content-type': 'text/plain', 'x-cid': 'admin-p', 'x-filename': 'a.txt', cookie: COOKIE }, body: text })).json()).url;
  const get = async (u) => (await fetch(u.startsWith('http') ? u : BASE + u)).status;
  const cleanup = async (at) => (await api('/api/dev/cleanup', { now: at })).data;
  const A = await mk({ board: { title: '清除測試 A' } });
  const ca = await client(A.id, { cid: 'admin-p', name: '老師', k: A.adminKey });
  const f1 = await upload(A.id, 'keep me'), f2 = await upload(A.id, 'drop me');
  await ca.op('post.create', { title: '有附件', att: { type: 'file', url: f1, name: 'a.txt' } });
  await ca.op('post.create', { title: '有附件 2', att: { type: 'file', url: f2, name: 'b.txt' } });
  ca.ws.close();
  // B 是 A 的副本：沿用 A 的檔案網址
  const B = await mk({ board: { title: '清除測試 B（副本）', expiresAt: '2000-01-01' }, posts: [{ title: '副本', att: { type: 'file', url: BASE + f1, name: 'a.txt' } }] });
  const bInfo = (await api('/api/admin/boards')).data.list.find((b) => b.id === B.id);
  ok(bInfo && !bInfo.expiresAt, '複製看板不會沿用保存期限');
  ok((await api('/api/admin/boards/purge', { id: A.id }, stranger.cookie)).status === 403, '一般使用者不能清除看板');
  await api(`/api/me/boards/${A.id}/delete`, {});
  await cleanup(Date.now() + 10 * DAY);
  ok((await api(`/api/boards/${A.id}/info`)).status === 410, '刪除未滿 30 天：還沒清除（仍可復原）');
  const r = await cleanup(Date.now() + 31 * DAY);
  ok(r.purged >= 1, '刪除滿 30 天：每日清理會永久清除');
  ok(!(await api('/api/admin/boards')).data.list.some((b) => b.id === A.id), '清除後不再出現在管理後台');
  ok((await get(f2)) === 404, '清除後檔案跟著刪除');
  ok((await get(f1)) === 200, '副本還在用的檔案先保留');
  ok((await api(`/api/me/boards/${A.id}/delete`, { restore: true })).status === 404, '清除後不能復原');
  ok((await api('/api/admin/boards/purge', { id: B.id })).status === 200, '管理後台：立即清除看板');
  ok((await api(`/api/boards/${B.id}/info`)).status !== 200, '立即清除後看板打不開');
  await cleanup(Date.now());
  ok((await get(f1)) === 404, '副本也清除後，暫留的檔案在下一次清理時刪除');
  // 保存期限
  const C = await mk({ board: { title: '保存期限測試' } });
  const cc = await client(C.id, { cid: 'admin-p', name: '老師', k: C.adminKey });
  const tomorrow = new Date(Date.now() + DAY + 8 * 3600000).toISOString().slice(0, 10);
  await cc.op('board.update', { expiresAt: tomorrow });
  let e2 = null; try { await cc.op('board.update', { expiresAt: '明天' }); } catch (e) { e2 = e.message; } ok(e2 === 'bad_field:expiresAt', '保存期限格式檢查');
  cc.ws.close();
  await sleep(300);
  ok((await api('/api/me/boards')).data.list.find((b) => b.id === C.id)?.expiresAt === tomorrow, '保存期限同步到我的看板清單');
  await cleanup(Date.now());
  ok((await api(`/api/boards/${C.id}/info`)).status === 200, '還沒到期：看板正常');
  const r2 = await cleanup(Date.now() + 3 * DAY);
  ok(r2.expired >= 1 && (await api(`/api/boards/${C.id}/info`)).status === 410, '過了保存期限：看板自動移到已刪除');
  ok(!!(await api('/api/admin/boards')).data.list.find((b) => b.id === C.id)?.deletedAt, '管理後台看得到到期刪除的看板（30 天內可復原）');
  // 老師自己的「已刪除」分頁與復原
  const D = await mk({ board: { title: '已刪除分頁測試' } });
  const dc = await client(D.id, { cid: 'admin-d', name: '老師', k: D.adminKey });
  const yesterday = new Date(Date.now() - DAY + 8 * 3600000).toISOString().slice(0, 10);
  await dc.op('board.update', { expiresAt: yesterday });
  dc.ws.close();
  await sleep(300);
  await cleanup(Date.now());
  const myb = (await api('/api/me/boards')).data;
  ok(myb.deleted.some((b) => b.id === D.id) && !myb.list.some((b) => b.id === D.id), '我的看板：過期刪除的看板出現在「已刪除」');
  const rs = await api(`/api/me/boards/${D.id}/delete`, { restore: true });
  ok(rs.status === 200 && rs.data.clearedExpire === true, '老師自己復原：過期的保存期限一併取消');
  ok((await api(`/api/boards/${D.id}/info`)).status === 200, '復原後看板可以打開');
  const myb2 = (await api('/api/me/boards')).data;
  ok(myb2.list.find((b) => b.id === D.id)?.expiresAt === '' && !myb2.deleted.some((b) => b.id === D.id), '復原後回到我的看板、不再有保存期限');
  await cleanup(Date.now());
  ok((await api(`/api/boards/${D.id}/info`)).status === 200, '復原後隔天清理不會再刪掉');
  ok((await api(`/api/me/boards/${D.id}/delete`, { restore: true }, t2.cookie)).status === 403, '其他老師不能復原我的看板');
  // 每個看板用了多少空間
  const E = await mk({ board: { title: '空間測試' } });
  const upE = await fetch(`${BASE}/api/boards/${E.id}/files`, { method: 'POST', headers: { 'content-type': 'text/plain', 'x-cid': 'admin-e', 'x-key': E.adminKey, 'x-filename': 'a.txt' }, body: 'x'.repeat(5000) });
  ok(upE.ok, '上傳測試檔');
  await sleep(400);
  const eRow = (await api('/api/admin/boards')).data.list.find((b) => b.id === E.id);
  ok(eRow && eRow.bytesSite === 5000, '上傳後管理後台看得到看板用量');
  const bf = await api('/api/admin/boards/usage', {});
  ok(bf.status === 200 && typeof bf.data.done === 'number', '補算舊看板用量');
  ok(!(await api('/api/admin/boards')).data.list.some((b) => b.bytesSite === null), '補算後每個看板都有用量');
  ok((await api('/api/admin/boards/usage', {}, stranger.cookie)).status === 403, '一般使用者不能補算用量');
}
console.log(fails ? `\n${fails} 項失敗` : '\n全部通過 🎉');
process.exit(fails ? 1 : 0);
