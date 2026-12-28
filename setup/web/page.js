// 安裝精靈的畫面。一個畫面只做一件事，做完自動到下一步
const pass = location.hash.slice(1);
const main = document.getElementById('main');
let S = null;
/** Cloudflare 的登入狀態：null 是還沒查 */
let cf = null;

/** 建立元素；文字一律當純文字放進去 */
function h(tag, props = {}, ...kids) {
  const e = document.createElement(tag);
  for (const [k, v] of Object.entries(props)) {
    if (k.startsWith('on')) e.addEventListener(k.slice(2), v);
    else if (k === 'style') e.style.cssText = v;
    else if (k in e && k !== 'list') e[k] = v;
    else e.setAttribute(k, v);
  }
  e.append(...kids.flat(Infinity).filter((x) => x !== null && x !== undefined && x !== false));
  return e;
}
const p = (...t) => h('p', {}, ...t);
const link = (href, text, cls = 'btn') => h('a', { href, target: '_blank', rel: 'noopener', className: cls }, text);
const row = (...k) => h('div', { className: 'row' }, ...k);
const btn = (text, onclick, className = '') => h('button', { type: 'button', onclick, className }, text);
const siteName = () => S.look.name || '白板網站';

async function call(name, body) {
  const r = await fetch('/do/' + name, { method: 'POST', headers: { 'x-pass': pass }, body: JSON.stringify(body ?? {}) }).catch(() => {
    throw { error: '安裝精靈的黑色視窗被關掉了。請重新雙擊「開始安裝」，會接著上次的地方繼續。' };
  });
  const data = await r.json();
  if (data.state) S = { ...S, ...data.state };
  if (!r.ok) throw data;
  return data;
}
const getState = () => fetch('/state', { headers: { 'x-pass': pass } }).then((r) => r.json());

const STEPS = ['名字和樣子', 'Cloudflare', '網址', '上線', 'Google 登入', '雲端硬碟'];
function header() {
  if (!S) return;
  document.getElementById('brand').textContent = `${S.look.name || '白板網站'} 安裝精靈`;
  const v = `${S.look.name}|${S.look.icon}|${S.look.skin}|${S.done.brand}`;
  if (header.v !== v) { header.v = v; document.querySelectorAll('header img, link[rel=icon]').forEach((e) => { const a = e.tagName === 'LINK' ? 'href' : 'src'; e[a] = '/icon-192.png?' + Date.now(); }); }
}
function show(step, ...kids) {
  header();
  document.getElementById('steps').replaceChildren(...(step ? STEPS : []).map((t, i) => h('li', { className: i + 1 === step ? 'now' : i + 1 < step ? 'ok' : '' }, t)));
  main.replaceChildren(...kids.flat().filter(Boolean));
  scrollTo(0, 0);
  const t = main.querySelector('h1');
  if (t) { t.setAttribute('tabindex', '-1'); t.focus({ preventScroll: true }); }
}

/** 出錯時：白話說明＋再試一次＋複製給 AI 助理的訊息 */
function problem(e, again, after) {
  main.querySelector('.err')?.remove();
  const text = `我正在安裝「${siteName()}」（放在自己 Cloudflare 帳號的課堂互動白板網站），安裝精靈出現這個訊息：\n${e.error}\n${e.detail ?? ''}\n我不會寫程式，請用繁體中文，一次一個步驟告訴我要怎麼做。`;
  const box = h('div', { className: 'err', role: 'alert' },
    h('b', {}, e.error ?? '發生沒有預期的錯誤。'),
    h('div', { className: 'row', style: 'margin-top:12px' },
      again && btn('再試一次', again),
      after && /登入過期/.test(e.error ?? '') && btn('重新登入 Cloudflare', () => { cf = null; signin(after); }),
      e.detail && copyButton(text, '複製訊息去問 AI 助理'),
    ),
    e.detail && h('details', {}, h('summary', {}, '看原始訊息'), h('pre', {}, e.detail)),
  );
  main.append(box);
  box.scrollIntoView({ block: 'nearest' });
}
function copyButton(text, label = '複製') {
  const b = btn(label, async () => {
    try { await navigator.clipboard.writeText(typeof text === 'function' ? text() : text); b.textContent = '已複製'; }
    catch { b.textContent = '請手動選取複製'; }
    setTimeout(() => (b.textContent = label), 1500);
  });
  return b;
}
const copyRow = (text) => h('div', { className: 'copy' }, h('code', {}, text), copyButton(text));

/** 做一件要等的事：按鈕先鎖住，顯示正在做什麼；失敗就留在原畫面說明原因 */
async function work(text, job, extra) {
  main.querySelector('.err')?.remove();
  main.querySelector('.wait')?.remove();
  const locked = [...main.querySelectorAll('button, input')].filter((x) => !x.disabled);
  locked.forEach((x) => (x.disabled = true));
  const more = h('div', { className: 'soft' });
  const box = h('div', { className: 'wait', role: 'status' }, h('div', {}, h('b', {}, text), more));
  main.append(box);
  box.scrollIntoView({ block: 'nearest' });
  const timer = setInterval(async () => {
    const st = await getState().catch(() => ({}));
    if (extra) extra(st, more);
    else if (st.line) more.textContent = st.line;
  }, 1500);
  try { return await job(); }
  finally { clearInterval(timer); box.remove(); locked.forEach((x) => (x.disabled = false)); }
}
const run = async (text, job, then, extra, again) => {
  try { const r = await work(text, job, extra); await then?.(r); }
  catch (e) { problem(e.error ? e : { error: '發生沒有預期的錯誤。', detail: String(e.stack ?? e) }, again, again); }
};

/* ---------- 接著做還沒完成的事 ---------- */

function next() {
  const d = S.done;
  if (S.repair) return repairPage();
  if (!Object.keys(d).length && S.old) return oldFound();
  if (!d.brand) return welcome();
  if (!d.deploy) return cf?.loggedIn ? afterLogin(address) : cloudflare(address);
  if (!d.google) return google1();
  if (!d.admin) return admin();
  if (!d.drive) return drive();
  return menu();
}
const withCf = (then) => (cf?.loggedIn ? afterLogin(then) : cloudflare(then));

function welcome() {
  show(0,
    h('h1', {}, '架一個你自己的課堂白板網站'),
    p('照著畫面一步一步做，大約 30 分鐘。不用會寫程式，也不用付錢。'),
    h('div', { className: 'card' },
      h('b', {}, '開始前準備這三樣'),
      h('ul', {},
        h('li', {}, '一個 Email 信箱：等一下註冊 Cloudflare 要收信，網站會放在那裡。'),
        h('li', {}, '一個 Google 帳號（Gmail）：老師用它登入網站，你會是最高管理者。'),
        h('li', {}, '穩定的網路：會下載約 250 MB 的工具，請用 Wi-Fi，不要用手機流量。'),
      ),
    ),
    p('中途可以關掉。下次再雙擊「開始安裝」，會從上次的地方繼續。'),
    row(btn('開始', look, 'main'), btn('我以前裝過，要更新到新版', findOld, 'plain')),
  );
}

/* ---------- 更新舊網站 ---------- */

function oldFound() {
  const o = S.old;
  show(0,
    h('h1', {}, `找到你之前裝的「${o.name}」`),
    p(`要把它更新到這個新版本（${S.version}）嗎？網站名字、網址、Google 登入、外觀和所有看板都會保留。`),
    o.siteUrl && h('div', { className: 'address' }, o.siteUrl),
    p(h('span', { className: 'soft' }, `舊網站資料夾：${o.dir}（目前是${o.version}）`)),
    row(btn('更新它', () => withCf(doUpgrade), 'main'), btn('不是，我要另外架一個新的', () => { S.old = null; welcome(); }, 'plain')),
  );
}
function findOld() {
  const input = h('input', { type: 'text', spellcheck: false, placeholder: '例如 C:\\Users\\王老師\\Desktop\\classroom-board' });
  show(0,
    h('h1', {}, '舊網站放在哪個資料夾？'),
    h('ol', { className: 'do' },
      h('li', {}, p('打開你當初雙擊「開始安裝」的那個資料夾。')),
      h('li', {}, p('Windows：點上方的網址列，複製資料夾位置。Mac：在資料夾上按右鍵，按住 Option，選「拷貝為路徑名稱」。')),
      h('li', {}, p('貼到下面，按「找找看」。')),
    ),
    h('form', { onsubmit: (e) => { e.preventDefault(); run('正在讀取舊網站', () => call('pickold', { dir: input.value }), (r) => { S.old = r.old; oldFound(); }); } },
      h('label', {}, '舊網站資料夾的位置', input),
      row(h('button', { className: 'main' }, '找找看'), btn('回上一步', welcome, 'plain')),
    ),
  );
}
const doUpgrade = () => {
  show(0, h('h1', {}, '正在把舊網站更新到新版'), p('大約 2 到 5 分鐘。請不要關掉這個頁面和黑色的視窗。'));
  run('更新中', () => call('upgrade'), (r) => {
    show(0,
      h('h1', {}, '更新好了'),
      h('div', { className: 'ok-box' }, p(`「${S.old?.name ?? siteName()}」已經是新版，網站也重新上線了。`), r.siteUrl && p(link(r.siteUrl, '打開網站看看', ''))),
      h('h2', {}, '接下來'),
      h('ol', { className: 'do' },
        h('li', {}, p('以後請繼續用舊的資料夾：'), copyRow(r.oldDir)),
        r.backup && h('li', {}, p(`舊版的檔案收在舊資料夾裡的「${r.backup}」。確認新版網站正常後，可以把它丟到資源回收筒。`)),
        h('li', {}, p('這次解壓縮出來的新資料夾已經用不到了，關掉安裝精靈後可以丟到資源回收筒。')),
        h('li', {}, p('網站打開如果還是舊畫面，重新整理一次就好。')),
      ),
      row(quitButton()),
    );
  }, null, () => withCf(doUpgrade));
};
function repairPage() {
  show(0,
    h('h1', {}, '找回你的網站設定'),
    p('看起來新版的檔案直接蓋掉了這個資料夾，網站名字和設定變回了預設值。'),
    p('沒關係，看板資料都還在 Cloudflare。安裝精靈會從舊的進度紀錄和你的網站把設定找回來，再重新上線。'),
    row(btn('找回設定並更新', () => withCf(doRepair), 'main')),
  );
}
const doRepair = async (clientId) => {
  try {
    const r = await work('正在找回設定並重新上線，大約 2 分鐘', () => call('repair', { clientId }));
    finished('設定找回來了，網站也更新好了', r.backup);
  } catch (e) {
    if (e.need !== 'clientId') return problem(e.error ? e : { error: '發生沒有預期的錯誤。', detail: String(e.stack ?? e) }, () => withCf(doRepair));
    const id = h('input', { type: 'text', spellcheck: false, required: true, placeholder: '一串數字-一串英數字.apps.googleusercontent.com' });
    show(0,
      h('h1', {}, '還差一樣：Google 用戶端 ID'),
      p('網站的 Google 登入設定被新檔案蓋掉了，網站本身也讀不到。請到 Google 把它複製回來：'),
      steps(
        [p('打開 Google 的「用戶端」頁，用當初的 Gmail 登入，確認左上角是網站用的專案。'), link(G + 'auth/clients', '打開用戶端頁')],
        p('點你的用戶端，複製「用戶端 ID」（結尾是 .apps.googleusercontent.com），貼到下面。'),
      ),
      h('form', { onsubmit: (ev) => { ev.preventDefault(); doRepair(id.value.trim()); } },
        h('label', {}, '用戶端 ID', id),
        row(h('button', { className: 'main' }, '找回設定並更新')),
      ),
    );
  }
};

function updatePage() {
  show(0, h('h1', {}, '更新到新版'));
  run('正在打開新版安裝包', () => call('zipinfo'), (r) => {
    show(0,
      h('h1', {}, r.newer ? '有新版，要更新網站嗎？' : '這個安裝包沒有比較新'),
      h('div', { className: 'address' }, `使用安裝包：${r.zip}`, h('br'), `版本：${r.from} → `, h('b', {}, r.to)),
      p(`「${siteName()}」的網址、名字、外觀、Google 登入和所有看板都會保留。舊的檔案會先收進「舊版備份」資料夾。`),
      p('大約 2 分鐘。更新時正在使用的人會斷線幾秒再自動連回來，建議避開上課時間。'),
      row(
        btn(r.newer ? '現在更新' : '還是要更新', () => withCf(doUpdate), r.newer ? 'main' : ''),
        btn('先不要', menu, 'plain'),
      ),
    );
  }, null, updatePage);
}
const doUpdate = () => run('更新中，大約 2 分鐘', () => call('update'), (r) => {
  show(0,
    h('h1', {}, '網站更新好了'),
    siteCard(),
    r.backup && p(`舊版的檔案收在「${r.backup}」資料夾。確認新版網站正常後，可以把它和 ZIP 檔丟到資源回收筒。`),
    p('網站打開如果還是舊畫面，重新整理一次就好。'),
    h('div', { className: 'card' }, p('安裝精靈本身也更新了，請按下面的按鈕關掉它。下次要改設定時，再雙擊「開始安裝」。')),
    row(quitButton('main')),
  );
}, null, () => withCf(doUpdate));

/* ---------- 1 名字和樣子 ---------- */

const SIZES = [['favicon', 64, false], ['apple-touch-icon', 180, true], ['icon-192', 192, false], ['icon-512', 512, false], ['maskable-512', 512, true]];
/** 用使用者的圖片或一兩個字做出每種大小的圖示 */
function makeIcons({ image, word, colors }) {
  const out = {};
  for (const [name, n, full] of SIZES) {
    const c = h('canvas', { width: n, height: n });
    const g = c.getContext('2d');
    g.imageSmoothingQuality = 'high';
    if (!full) { g.beginPath(); g.roundRect(0, 0, n, n, n * 0.22); g.clip(); }
    // 手機會把主畫面圖示的邊緣裁掉，內容要縮在中間
    const k = name.includes('maskable') ? 0.76 : 1;
    if (image) {
      g.fillStyle = '#ffffff';
      g.fillRect(0, 0, n, n);
      const side = Math.min(image.width, image.height);
      g.drawImage(image, (image.width - side) / 2, (image.height - side) / 2, side, side, (n * (1 - k)) / 2, (n * (1 - k)) / 2, n * k, n * k);
    } else {
      const gr = g.createLinearGradient(0, 0, n, n);
      colors.forEach((col, i) => gr.addColorStop(i / (colors.length - 1), col));
      g.fillStyle = gr;
      g.fillRect(0, 0, n, n);
      g.fillStyle = '#ffffff';
      g.textAlign = 'center';
      g.textBaseline = 'middle';
      g.font = `700 ${n * k * ([...word].length > 1 ? 0.42 : 0.6)}px "Microsoft JhengHei","PingFang TC","Noto Sans TC",sans-serif`;
      g.fillText(word, n / 2, n * 0.53);
    }
    out[name] = c.toDataURL('image/png');
  }
  return out;
}

function look() {
  const s = S.look;
  const again = !!S.done.deploy;
  const f = s.footer || {};
  let skin = s.skin;
  let kind = 'keep';
  let image = null;
  const field = (label, hint, value, props = {}) => {
    const input = h('input', { type: 'text', value: value ?? '', ...props });
    return [h('label', {}, label, hint && h('small', {}, hint), input), input];
  };
  const [nameL, name] = field('網站的名字', '例如「王老師的白板」。打開網站時最上面會看到。', s.name, { maxLength: 20 });
  const [enL, en] = field('英文名字（可以不填）', '', s.enName, { maxLength: 24 });
  const [wordL, word] = field('放哪一兩個字', '', [...(s.name || '白')][0], { maxLength: 4 });
  const file = h('input', { type: 'file', accept: 'image/png,image/jpeg,image/webp', hidden: true });
  const preview = h('img', { src: '/icon-192.png', width: 56, height: 56, alt: '目前的圖示' });
  const title = h('b', {});
  const iconNote = h('p', { className: 'soft', style: 'margin:8px 0 0' });
  const bar = h('div', { className: 'look' }, preview, title);
  const colors = h('div', { className: 'swatches', role: 'group', 'aria-label': '顏色' },
    S.skins.map((t) => h('button', { type: 'button', onclick: () => ((skin = t.id), draw()), 'data-id': t.id }, h('i', { style: `background:linear-gradient(135deg,${t.colors.join(',')})` }), t.name)));
  const KINDS = [['keep', '維持現在的圖示'], ['auto', '內建的便利貼圖案'], ['image', '用我的圖片'], ['word', '用一兩個字']];
  const kinds = h('div', { className: 'swatches', role: 'group', 'aria-label': '圖示' },
    KINDS.map(([id, label]) => h('button', { type: 'button', 'data-id': id, style: 'padding:4px 16px', onclick: () => { if (id === 'image') return file.click(); kind = id; draw(); } }, label)));
  const skinColors = () => S.skins.find((t) => t.id === skin).colors;
  const icons = () => (kind === 'image' ? makeIcons({ image }) : kind === 'word' ? makeIcons({ word: [...word.value.trim()].slice(0, 2).join('') || '白', colors: skinColors() }) : null);
  const draw = () => {
    bar.style.setProperty('--c', `linear-gradient(100deg,${skinColors().join(',')})`);
    title.textContent = [name.value.trim() || '網站的名字', en.value.trim()].filter(Boolean).join(' ');
    for (const b of colors.children) b.setAttribute('aria-pressed', b.dataset.id === skin);
    for (const b of kinds.children) b.setAttribute('aria-pressed', b.dataset.id === kind);
    wordL.hidden = kind !== 'word';
    preview.src = icons()?.['icon-192'] ?? '/icon-192.png';
    iconNote.textContent = kind === 'auto' ? '便利貼圖案會跟著上面選的顏色重新畫，存好後就會看到。' : '';
  };
  file.onchange = async () => {
    if (!file.files[0]) return;
    try { image = await createImageBitmap(file.files[0]); kind = 'image'; draw(); }
    catch { problem({ error: '這張圖片讀不出來，請換一張 PNG 或 JPG。' }); }
  };
  let wordTouched = false;
  word.oninput = () => { wordTouched = true; draw(); };
  name.oninput = () => { if (!wordTouched) word.value = [...name.value.trim()][0] || ''; draw(); };
  en.oninput = draw;

  const showF = h('input', { type: 'checkbox', checked: !!f.show });
  const [badgeL, badge] = field('標籤文字', '例如「王老師的教學實驗室」', f.badge, { maxLength: 40 });
  const [emojiL, emoji] = field('標籤前的小圖案（可以不填）', '一個表情符號，例如 ✨', f.emoji ?? '✨', { maxLength: 8 });
  const [copyL, copy] = field('版權文字（可以不填）', '', f.copyright || `© ${new Date().getFullYear()}`, { maxLength: 60 });
  const [mottoL, motto] = field('一句話標語（可以不填）', '', f.motto, { maxLength: 60 });
  const [linkL, url] = field('點標籤要打開的網址（可以不填）', '以 https:// 開頭', f.link, { maxLength: 300 });
  const footer = h('div', { hidden: !f.show }, badgeL, emojiL, copyL, mottoL, linkL);
  showF.onchange = () => (footer.hidden = !showF.checked);

  const submit = (e) => {
    e.preventDefault();
    const pngs = icons();
    const body = {
      name: name.value, enName: en.value, skin,
      icon: pngs ? 'png' : kind === 'auto' ? 'auto' : 'keep', pngs,
      footer: { show: showF.checked, badge: badge.value, emoji: emoji.value, copyright: copy.value, motto: motto.value, link: url.value },
    };
    run('正在存', () => call('look', body), () => (again ? publish() : next()));
  };
  show(again ? 0 : 1,
    h('h1', {}, again ? '改名字和樣子' : '幫網站取名字'),
    p('不知道要填什麼可以直接按下一步，之後隨時能改。'),
    h('form', { onsubmit: submit },
      bar, nameL, enL,
      h('label', {}, '顏色', h('small', {}, '網站的主色調。每個人之後也能在網站上換成自己喜歡的。')),
      colors,
      h('label', {}, '圖示', h('small', {}, '瀏覽器分頁和手機主畫面上的小圖。')),
      kinds, iconNote, file, wordL,
      h('details', { open: !!f.show },
        h('summary', {}, '網頁最下面放自己的標籤（可以跳過）'),
        h('label', { style: 'font-weight:400' }, showF, ' 要放'),
        footer,
      ),
      row(h('button', { className: 'main' }, again ? '存好並更新網站' : '下一步'), again && btn('取消', menu, 'plain')),
    ),
  );
  draw();
}

/* ---------- 2 Cloudflare ---------- */

const downloading = (st, more) => {
  more.textContent = st.line === '正在下載需要的工具' ? '第一次要下載約 250 MB，大約 1 到 5 分鐘。這段時間不用做任何事。' : st.line || '';
};
async function cloudflare(then) {
  const title = h('h1', {}, '準備放網站的地方');
  const about = p('網站會放在 Cloudflare，一家很多網站都在用的公司。免費方案就夠用，不用填信用卡。');
  if (cf === null) {
    show(2, title, about);
    try { cf = await work('正在準備工具', () => call('check'), downloading); }
    catch (e) { return problem(e, () => cloudflare(then)); }
    return cf.loggedIn ? afterLogin(then) : cloudflare(then);
  }
  show(2, title, about, row(btn('我還沒有帳號', () => signup(then), 'main'), btn('我已經有帳號', () => signin(then))));
}
function signup(then) {
  show(2,
    h('h1', {}, '註冊 Cloudflare'),
    h('ol', { className: 'do' },
      h('li', {}, p('打開註冊頁，填 Email 和密碼，按「Sign up」（註冊）。也可以直接用 Google 帳號註冊。'), link('https://dash.cloudflare.com/sign-up', '打開註冊頁')),
      h('li', {}, p('到信箱找 Cloudflare 寄來的信，按信裡的連結完成驗證。沒看到的話，找一下垃圾信件。')),
      h('li', {}, p('註冊後如果問你要做什麼，或要你加入網域，都不用理會，直接回到這裡。')),
    ),
    row(btn('註冊好了，也驗證過 Email', () => signin(then), 'main'), btn('回上一步', () => cloudflare(then), 'plain')),
  );
}
function signin(then) {
  show(2,
    h('h1', {}, '讓安裝精靈幫你上傳網站'),
    h('ol', { className: 'do' },
      h('li', {}, p('按下面的按鈕，會打開 Cloudflare 的網頁。需要的話先登入。')),
      h('li', {}, p('網頁會列出一長串英文權限，拉到最下面，按「Allow」（允許）。')),
      h('li', {}, p('看到英文說完成了，就回到這個頁面，會自動繼續。')),
    ),
    row(
      btn('打開 Cloudflare 授權頁', () => run('等你在 Cloudflare 的網頁按「Allow」', () => call('login'),
        (r) => ((cf = { loggedIn: true, accounts: r.accounts }), afterLogin(then)),
        (st, more) => { if (st.loginUrl) more.replaceChildren(p('網頁沒有自動打開嗎？', link(st.loginUrl, '按這裡打開', ''))); }), 'main'),
      btn('回上一步', () => cloudflare(then), 'plain'),
    ),
    p(h('span', { className: 'soft' }, '這個授權只存在你的電腦裡，不會傳給別人。')),
  );
}
function afterLogin(then) {
  if (cf.accounts.length <= 1 || S.picked) return then();
  show(2,
    h('h1', {}, '網站要放在哪個帳戶？'),
    p('你的 Cloudflare 登入可以使用這幾個帳戶。'),
    h('div', { className: 'menu' }, cf.accounts.map((a) => btn(a.name, () => run('正在切換', () => call('account', { id: a.id }), () => ((cf.accounts = [a]), then()))))),
  );
}

/* ---------- 3 網址 ---------- */

const slug = (t) => String(t || '').toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 30);
async function address() {
  show(3, h('h1', {}, '決定網址'));
  let known = '';
  try { known = (await work('正在讀取你的帳號', () => call('account', {}))).subdomain; }
  catch (e) { return problem(e, address, address); }
  const worker = h('input', { type: 'text', value: S.worker.name || slug(S.look.enName) || 'my-board', maxLength: 40, spellcheck: false });
  const sub = h('input', { type: 'text', value: '', maxLength: 60, spellcheck: false, placeholder: '例如 wang-teacher' });
  const domain = h('input', { type: 'text', value: S.worker.domain || '', maxLength: 100, spellcheck: false, placeholder: '例如 board.myschool.tw' });
  const url = h('div', { className: 'address' });
  const draw = () => {
    url.replaceChildren('你的網址會是：', h('b', {}, domain.value.trim() ? `https://${domain.value.trim()}` : `https://${worker.value || '網站代號'}.${known || sub.value || '你的名字'}.workers.dev`));
  };
  worker.oninput = sub.oninput = domain.oninput = draw;
  show(3,
    h('h1', {}, '決定網址'),
    p('只能用小寫英文、數字和減號。學生平常掃 QR Code 進來，不用自己打這串網址。'),
    h('form', { onsubmit: (e) => { e.preventDefault(); run('正在確認這個網址能不能用', () => call('address', { worker: worker.value, sub: sub.value, domain: domain.value }), publish); } },
      h('label', {}, '網站代號', h('small', {}, '網址的第一段，也是網站在 Cloudflare 上的名稱'), worker),
      !known && h('label', {}, '你的英文名字或學校簡稱', h('small', {}, '網址的第二段。整個 Cloudflare 帳號共用，之後不能改，請想好再填。'), sub),
      h('details', { open: !!S.worker.domain },
        h('summary', {}, '我有自己的網域（大部分人沒有，可以跳過）'),
        h('label', {}, '要使用的網址', h('small', {}, '網域要先加到這個 Cloudflare 帳號。沒有的話請留空。'), domain),
      ),
      url,
      row(h('button', { className: 'main' }, '用這個網址')),
    ),
  );
  draw();
}

/* ---------- 4 上線 ---------- */

function publish() {
  const again = !!S.done.deploy;
  show(again ? 0 : 4, h('h1', {}, again ? '正在更新網站' : '正在把網站放上網路'), p('請不要關掉這個頁面。'));
  const go = async () => {
    try {
      await work('上傳中，大約 1 分鐘', () => call('deploy'), downloading);
      const { ok } = await work('等網站準備好。新的網址第一次可能要等幾分鐘', () => call('ready'));
      if (!ok) throw { error: '網站已經上傳，但還打不開。新網址有時要等 10 分鐘左右，請過一會兒再按「再試一次」。學校的網路也可能擋住新網址，可以換手機網路試試。' };
      if (again) finished('網站更新好了');
      else next();
    } catch (e) {
      if (/登入過期/.test(e.error ?? '')) { cf = null; return signin(publish); }
      problem(e.error ? e : { error: '發生沒有預期的錯誤。', detail: String(e.stack ?? e) }, publish);
    }
  };
  void go();
}

/* ---------- 5 Google 登入 ---------- */

const G = 'https://console.cloud.google.com/';
const steps = (...li) => h('ol', { className: 'do' }, li.map((x) => h('li', {}, x)));
const googleHead = (n, t) => [h('p', { className: 'soft' }, `Google 登入　第 ${n} 頁，共 5 頁`), h('h1', {}, t)];
const gStep = () => (S.done.google ? 0 : 5);
const nav = (prev, nextFn) => row(btn('做好了，下一頁', nextFn, 'main'), btn('回上一頁', prev, 'plain'));
function google1() {
  show(gStep(),
    googleHead(1, '在 Google 建立專案'),
    p('老師要用 Google 帳號登入才能建立看板（學生不用）。這是 Google 規定的手續，免費，只要做一次，約 10 分鐘。'),
    steps(
      [p('打開 Google 的頁面，用你的 Gmail 登入。第一次會要你同意條款。'), link(G + 'projectcreate', '打開建立專案頁')],
      p('專案名稱隨便填，例如「my board」，按「建立」。'),
      p('等右上角的鈴鐺通知說建立好了，確認畫面左上角顯示的是這個專案。'),
    ),
    nav(S.done.google ? menu : () => finishedOrMenu(), google2),
  );
}
const finishedOrMenu = () => (S.done.google ? menu() : siteOnly());
function siteOnly() {
  show(0, h('h1', {}, '網站已經上線'), siteCard(), p('還差 Google 登入，老師才能建立看板。'), row(btn('繼續設定 Google 登入', google1, 'main'), quitButton()));
}
function google2() {
  show(gStep(),
    googleHead(2, '填登入畫面的資料'),
    steps(
      [p('打開這一頁，按「開始」。'), link(G + 'auth/overview', '打開登入畫面設定')],
      [p('應用程式名稱填網站的名字，使用者支援電子郵件選你的 Gmail，按「下一步」。'), copyRow(siteName())],
      p('目標對象選「外部」，按「下一步」。'),
      p('聯絡資訊填你的 Gmail，按「下一步」，勾選同意，按「建立」。'),
    ),
    nav(google1, google3),
  );
}
// 品牌頁沒填首頁和隱私權政策的話，Google 的「發布應用程式」可能是灰的、按不下去
function google3() {
  show(gStep(),
    googleHead(3, '填網站網址，然後發布'),
    steps(
      [p('打開「品牌」頁，在「應用程式首頁」貼上：'), link(G + 'auth/branding', '打開品牌頁'), copyRow(S.siteUrl + '/')],
      [p('在「應用程式隱私權政策連結」貼上。你的網站已經有這一頁，不用自己寫：'), copyRow(S.siteUrl + '/privacy/')],
      [p('在「應用程式服務條款連結」貼上，這一頁也已經有了：'), copyRow(S.siteUrl + '/terms/')],
      [p('看「已授權網域」有沒有這一行，沒有的話按「新增網域」貼上：'), copyRow(S.authDomain)],
      p('不要上傳標誌，不然要送 Google 驗證。按「儲存」。'),
      [p('打開目標對象頁，按「發布應用程式」，再按「確認」。沒有發布的話，其他老師可能登入不了。'), link(G + 'auth/audience', '打開目標對象頁')],
    ),
    h('div', { className: 'card' }, p('「發布應用程式」還是灰的，先確認上面的網址都儲存了。還是不行，可以在同一頁的「測試使用者」加入你和其他老師的 Gmail，先這樣使用。這時如果有連接雲端硬碟，大約每 7 天要重新連接一次，發布後就不用。')),
    nav(google2, google4),
  );
}
function google4() {
  show(gStep(),
    googleHead(4, '建立用戶端，下載檔案'),
    steps(
      [p('打開這一頁，應用程式類型選「網頁應用程式」。'), link(G + 'auth/clients/create', '打開建立用戶端頁')],
      [p('找到「已授權的 JavaScript 來源」，按「新增 URI」，貼上：'), copyRow(S.siteUrl)],
      [p('再找到下面的「已授權的重新導向 URI」，按「新增 URI」，貼上：'), copyRow(S.siteUrl + '/api/drive/callback')],
      p('按「建立」。跳出的視窗裡按「下載 JSON」。這個視窗關掉就不能再下載，要重新建立。'),
    ),
    nav(google3, google5),
  );
}
function google5() {
  let text = '';
  const file = h('input', { type: 'file', accept: '.json,application/json', hidden: true });
  const pick = btn('選擇下載的 JSON 檔', () => file.click());
  file.onchange = async () => {
    if (!file.files[0]) return;
    text = await file.files[0].text();
    pick.textContent = '已選：' + file.files[0].name.slice(0, 28);
  };
  const email = h('input', { type: 'email', required: true, autocomplete: 'email', placeholder: '例如 wang@gmail.com' });
  const manual = h('input', { type: 'text', spellcheck: false, placeholder: '一串數字-一串英數字.apps.googleusercontent.com' });
  show(gStep(),
    googleHead(5, '交給安裝精靈'),
    h('form', { onsubmit: (e) => {
      e.preventDefault();
      if (!text && !manual.value.trim()) return problem({ error: '請先選剛才從 Google 下載的檔案。' });
      run('正在存進 Cloudflare，並更新網站，大約 1 分鐘', () => call('google', { file: text, clientId: manual.value, email: email.value }), () => next());
    } },
      h('label', {}, '剛才下載的檔案', h('small', {}, '在「下載」資料夾，檔名開頭是 client_secret')),
      h('div', { style: 'margin-top:8px' }, pick),
      file,
      h('label', {}, '你的 Gmail', h('small', {}, '這個帳號是最高管理者，可以進管理後台，決定還有哪些老師能建立看板。'), email),
      h('details', {},
        h('summary', {}, '找不到下載的檔案？'),
        p(h('span', { className: 'soft' }, '可以到 Google 的「用戶端」頁，點你的用戶端，複製「用戶端 ID」貼在這裡。不過之後要把學生的檔案存到雲端硬碟時，還是需要那個檔案。')),
        h('label', {}, '用戶端 ID', manual),
      ),
      h('div', { className: 'card' }, p('設定好後，請把下載的檔案丟到資源回收筒，裡面有密鑰，不要傳給別人。')),
      row(h('button', { className: 'main' }, '設定 Google 登入'), btn('回上一頁', google4, 'plain')),
    ),
  );
}
function admin() {
  const email = h('input', { type: 'email', required: true, autocomplete: 'email', placeholder: '例如 wang@gmail.com' });
  show(0,
    h('h1', {}, '設定最高管理者'),
    p('最高管理者可以進管理後台，決定還有哪些老師能建立看板。通常就是你自己。'),
    h('form', { onsubmit: (e) => { e.preventDefault(); run('正在存進 Cloudflare', () => call('admin', { email: email.value }), () => (S.done.drive ? finished('最高管理者設定好了') : next())); } },
      h('label', {}, '最高管理者的 Gmail', h('small', {}, '有好幾位的話用逗號隔開。這只存在 Cloudflare 的加密設定裡，不會寫進檔案。'), email),
      row(h('button', { className: 'main' }, '存好'), S.done.admin && btn('取消', menu, 'plain')),
    ),
  );
}

/* ---------- 6 雲端硬碟（選用） ---------- */

function drive() {
  const first = !S.done.drive;
  show(first ? 6 : 0,
    h('h1', {}, '學生上傳的檔案要放哪裡？'),
    p('學生貼的照片、錄音、影片，預設存在 Cloudflare：免費 5 GB，單一檔案最大 10 MB，一般課堂很夠用。'),
    p('也可以改存到你的 Google 雲端硬碟：單一檔案可以到 50 MB，空間用你自己的。每個看板會有一個資料夾。'),
    S.hasSecret
      ? h('div', { className: 'card' },
          h('b', {}, '要用雲端硬碟的話，做這兩件事'),
          steps(
            [p('打開這一頁，確認左上角是剛才的專案，按「啟用」。'), link(G + 'apis/library/drive.googleapis.com', '打開雲端硬碟 API')],
            [p('用你的 Gmail 登入網站的管理後台，按「儲存空間」→「連接 Google 雲端硬碟」，照畫面按「允許」。'), link(S.siteUrl + '/admin', '打開管理後台')],
          ))
      : h('div', { className: 'card' }, p('要用雲端硬碟，需要從 Google 下載的那個 JSON 檔。請先到選單按「重新設定 Google 登入」，在最後一頁選那個檔案。')),
    row(
      S.hasSecret && btn('做好了，用雲端硬碟', () => run('正在記下', () => call('drive', {}), () => finished(first ? '完成，可以上課了' : '雲端硬碟設定好了')), 'main'),
      btn(first ? '先不要，用 Cloudflare 就好' : '回選單', () => (first ? run('正在記下', () => call('drive', { skip: true }), () => finished('完成，可以上課了')) : menu()), first ? 'plain' : 'plain'),
    ),
    first && p(h('span', { className: 'soft' }, '之後想改，再雙擊「開始安裝」，選「學生檔案存到雲端硬碟」。')),
  );
}

/* ---------- 完成與選單 ---------- */

function siteCard() {
  const url = S.siteUrl;
  let qr = null;
  try {
    const q = qrcode(0, 'M');
    q.addData(url);
    q.make();
    qr = h('div', { className: 'qr', role: 'img', 'aria-label': '網站的 QR Code' });
    qr.innerHTML = q.createSvgTag({ cellSize: 4, margin: 2, scalable: true });
  } catch {}
  return h('div', { className: 'card done' },
    h('div', {},
      h('b', {}, '你的網站'),
      copyRow(url),
      h('div', { className: 'row', style: 'margin-top:14px' }, link(url, '打開網站', 'btn main'), link(url + '/admin', '管理後台')),
    ),
    qr,
  );
}
function finished(title, backup) {
  show(0,
    h('h1', {}, title),
    siteCard(),
    backup && p(`舊的檔案收在「${backup}」資料夾。確認網站正常後，可以把它丟到資源回收筒。`),
    h('h2', {}, '接下來'),
    h('ol', { className: 'do' },
      h('li', {}, p('打開管理後台，用你的 Gmail 登入。在「老師白名單」加入其他老師的 Gmail，他們就能建立看板。')),
      h('li', {}, p('回到網站首頁，從範本開一個新看板。')),
      h('li', {}, p('學生掃看板上的 QR Code 就能進來，不用帳號。')),
      h('li', {}, p('第一次在教室用之前，先拿一台學生平板連學校 Wi-Fi 打開看看。有些學校會擋新網站，要請資訊組放行。')),
    ),
    p('怎麼用都寫在網站的', link(S.siteUrl + '/guide/', '使用說明', ''), '。'),
    p('網址也存在安裝資料夾的「我的網站資訊.txt」。這個資料夾請留著，之後要改設定或更新都用它。'),
    row(btn('其他設定', menu), quitButton()),
  );
}
const quitButton = (cls = 'plain') => btn('關閉安裝精靈', async () => {
  await call('quit').catch(() => {});
  show(0, h('h1', {}, '已經關閉'), p('可以關掉這個頁面和黑色的視窗了。'));
}, cls);

function menu() {
  const item = (title, text, onclick, cls = '') => h('button', { type: 'button', onclick, className: cls }, title, h('small', {}, text));
  show(0,
    h('h1', {}, siteName()),
    siteCard(),
    h('div', { className: 'menu' },
      S.zip
        ? item('更新到新版', `找到新版安裝包「${S.zip}」。網址、名字、外觀和所有看板都會保留`, updatePage, 'new')
        : item('更新到新版', '先把下載的新版 ZIP 檔放進這個資料夾，再按這裡', updatePage),
      item('改名字、顏色、圖示、頁尾', '改好會自動更新網站', look),
      item('學生檔案存到雲端硬碟', S.done.drive === true ? '目前：存到 Google 雲端硬碟' : '目前：存在 Cloudflare', drive),
      item('換最高管理者', '換成別的 Gmail，或再加一位', admin),
      item('重新設定 Google 登入', 'Google 登入出問題，或要換一個 Google 專案時', google1),
      item('重新上傳網站', '網站怪怪的時候試試看，看板資料不會不見', publish),
    ),
    row(quitButton()),
  );
}

/* ---------- 回到頂端 ---------- */

const topBtn = document.getElementById('top');
addEventListener('scroll', () => (topBtn.hidden = scrollY < 500), { passive: true });
topBtn.onclick = () => scrollTo({ top: 0, behavior: 'smooth' });

/* ---------- 開始 ---------- */

try {
  S = await getState();
  if (S.error) throw S;
  next();
} catch (e) {
  show(0, h('h1', {}, '請重新打開安裝精靈'));
  problem({ error: e.error ?? '這個頁面已經失效。請關掉它，重新雙擊「開始安裝」。' });
}
