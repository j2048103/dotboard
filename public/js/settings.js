// 看板設定（管理者）
import { h, modal, toast, promptDialog, confirmDialog, debounce, daysLeft, nextTermEnd, fmtDay, EXPIRE_WARN_DAYS } from './util.js';
import { FORMATS, WALLPAPERS } from './templates.js';
import { errMsg } from './board.js';
import { ico } from './icons.js';
import { uploadFile } from './composer.js';
import { compressImage } from './util.js';

const EMOJIS = ['📌', '💡', '📚', '🎟', '🗳', '🕰', '🗺', '⚖', '📖', '❓', '🎨', '🔬', '🌱', '🚀', '🎵', '⚽', '🍎', '🌏', '🧪', '🧩', '✏', '🏫', '🎉', '❤', '⭐', '🐱', '🌈', '🔥'];

export function openSettings(view, focus) {
  const body = h('div.settings');
  const m = modal({ title: '⚙ 看板設定', body, wide: true, className: 'settings-modal' });
  const set = async (patch) => {
    try { await view.sync.op('board.update', patch); }
    catch (e) { toast(errMsg(e), { type: 'error' }); }
  };
  const draw = () => {
    const b = view.board;
    body.innerHTML = '';
    const sec = (title, ...rows) => h('section.set-sec', h('h3', title), ...rows);
    const row = (label, control, hint) => h('div.set-row', h('div.set-label', h('span', label), hint ? h('small', hint) : null), h('div.set-ctrl', control));
    const coverCtl = () => {
      const file = h('input', { type: 'file', accept: 'image/*', hidden: true });
      const preview = h('div.cover-preview' + (b.cover ? '' : '.empty'), { style: b.cover ? { backgroundImage: `url("${b.cover}")` } : {} }, b.cover ? null : h('span', '還沒有封面'));
      const status = h('small.muted');
      file.onchange = async () => {
        const f = file.files[0];
        if (!f) return;
        if (!f.type.startsWith('image/')) return toast('請選擇圖片檔', { type: 'error' });
        status.textContent = '上傳中…';
        try {
          const img = await compressImage(f, 1800, 0.86);
          const up = await uploadFile(view, img);
          await set({ cover: up.url });
          toast('封面已更新 🎉');
        } catch (e) { toast(e.message || '上傳失敗，請再試一次', { type: 'error' }); }
        status.textContent = '';
        file.value = '';
      };
      return h('div.cover-ctl', preview, h('div.cover-btns',
        h('button.btn.sm', { onclick: () => file.click() }, '🏞 ' + (b.cover ? '更換圖片' : '上傳圖片')),
        b.cover ? h('button.btn.sm.ghost', { onclick: () => set({ cover: '' }) }, '🗑 移除') : null, status, file));
    };
    const toggle = (key, onChange) => h('label.switch', h('input', { type: 'checkbox', checked: !!b[key], onchange: (e) => (onChange ? onChange(e.target.checked) : set({ [key]: e.target.checked })) }), h('span.slider'));
    const select = (key, opts) => h('select.input', { onchange: (e) => set({ [key]: isNaN(+e.target.value) || e.target.value === '' ? e.target.value : +e.target.value }) },
      opts.map(([v, t]) => h('option', { value: v, selected: String(b[key]) === String(v) }, t)));
    const text = (key, max, multiline) => {
      const save = debounce((v) => set({ [key]: v }), 500);
      return multiline
        ? h('textarea.input', { value: b[key] || '', maxlength: max, rows: 2, oninput: (e) => save(e.target.value) })
        : h('input.input', { value: b[key] || '', maxlength: max, oninput: (e) => save(e.target.value) });
    };

    const domainCtl = () => {
      const inp = h('input.input', { value: b.allowedDomain || '', placeholder: 'school.edu.tw（空白＝不限）', maxlength: 100 });
      const save = async () => {
        const v = inp.value.trim().replace(/^@/, '').toLowerCase();
        if (v && !/^[a-z0-9.-]+\.[a-z]{2,}$/.test(v)) return toast('網域格式不正確', { type: 'error' });
        if (v === (b.allowedDomain || '')) return;
        await set({ allowedDomain: v });
        toast(v ? `已限定 @${v}` : '已取消網域限制');
      };
      inp.addEventListener('change', save);
      inp.addEventListener('keydown', (e) => { if (e.key === 'Enter') inp.blur(); });
      return inp;
    };
    const expireCtl = () => {
      const v = b.expiresAt || '';
      const min = new Date(Date.now() + 86400000 + 8 * 3600000).toISOString().slice(0, 10);
      const date = h('input.input', { type: 'date', value: v, min, 'aria-label': '保存到哪一天' });
      date.addEventListener('change', async () => {
        if (!date.value) return;
        if (date.value < min) { toast('請選明天以後的日期', { type: 'error' }); date.value = v; return; }
        await set({ expiresAt: date.value });
        toast(`會保存到 ${fmtDay(date.value)}`);
      });
      const term = nextTermEnd();
      const left = daysLeft(v);
      return h('div.expire-ctl',
        h('div.inline', date,
          h('button.btn.sm', { onclick: async () => { await set({ expiresAt: term }); toast(`會保存到 ${fmtDay(term)}`); } }, '這學期結束'),
          v ? h('button.btn.sm.ghost', { onclick: async () => { await set({ expiresAt: '' }); toast('已改成永久保存'); } }, '永久保存') : null),
        h('small' + (left !== null && left <= EXPIRE_WARN_DAYS ? '.warn-text' : '.muted'), v ? `保存到 ${fmtDay(v)}（還有 ${Math.max(left, 0)} 天）` : '目前永久保存'));
    };
    const accountSec = () => {
      const o = view.s.owner || {};
      const canManage = o.isOwner || o.siteAdmin;
      if (!o.claimed) {
        return sec('帳號',
          h('p.small.muted', '這個看板還沒有綁定老師帳號，目前只能用「管理連結」管理。'),
          view.ctx.user && view.ctx.key ? h('button.btn.primary', { onclick: () => { m.close(); view.ctx.claim(); } }, '👑 加入我的帳號') : h('p.small.muted', '請用老師帳號登入後，用管理連結開啟看板即可綁定。'));
      }
      const list = h('div.coadmin-list');
      const emails = (o.coAdmins || []).slice();
      const drawList = () => {
        list.innerHTML = '';
        if (!emails.length) list.append(h('span.small.muted', '還沒有共同管理者'));
        emails.forEach((e, i) => list.append(h('span.chip.coadmin', e, canManage ? h('button', { title: '移除', onclick: async () => { emails.splice(i, 1); await view.op('board.coadmins', { emails }, '已移除'); } }, '✕') : null)));
      };
      drawList();
      const add = h('input.input', { placeholder: '同事的 Gmail', type: 'email' });
      const addBtn = h('button.btn.sm', { onclick: async () => {
        const v = add.value.trim().toLowerCase();
        if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(v)) return toast('Email 格式不正確');
        if (!emails.includes(v)) emails.push(v);
        await view.op('board.coadmins', { emails }, '已加入共同管理者');
        add.value = '';
      } }, '加入');
      return sec('帳號與協作',
        row('擁有者', h('span', o.email || '—')),
        row('共同管理者', h('div', list, canManage ? h('div.inline', add, addBtn) : null), '用 Google 登入後就有管理權限（可協同備課）'),
        canManage ? row('保存期限', expireCtl(), `到期後看板會自動刪除，再過 30 天連同檔案永久清除。到期前 ${EXPIRE_WARN_DAYS} 天會在首頁和看板提醒你。`) : null,
        canManage ? row('封存／刪除', h('div.inline',
          h('button.btn.sm', { onclick: async () => {
            const r = await fetch(`/api/me/boards/${view.ctx.boardId}/archive`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ archived: true }) });
            toast(r.ok ? '已封存，可在首頁「已封存」找到' : '封存失敗', { type: r.ok ? '' : 'error' });
          } }, '📦 封存'),
          h('button.btn.sm.ghost.danger-text', { onclick: async () => {
            if (!(await confirmDialog('刪除這個看板？學生將無法進入。\n30 天後會連同照片、檔案永久清除；在那之前可以請網站管理者復原。', { okText: '刪除', danger: true }))) return;
            const r = await fetch(`/api/me/boards/${view.ctx.boardId}/delete`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: '{}' });
            if (r.ok) { m.close(); toast('看板已刪除'); view.ctx.goHome(); } else toast('刪除失敗', { type: 'error' });
          } }, '🗑 刪除看板')), '封存只是從清單收起來，看板仍可使用') : null,
      );
    };
    body.append(
      sec('基本資料',
        row('標題', text('title', 120)),
        row('說明', text('description', 1000, true), '支援簡易 Markdown'),
        row('封面圖片', coverCtl(), '會當作首頁看板卡片的縮圖；建議用橫式圖片（例如 1600×500）'),
        row('看板上方顯示橫幅', toggle('showBanner'), '關閉後封面只當縮圖使用'),
        row('圖示', h('div.emoji-row', EMOJIS.map((e) => h('button.emoji' + (b.icon === e ? '.active' : ''), { onclick: () => set({ icon: e }) }, e)),
          h('button.emoji.custom', { title: '自訂', onclick: async () => { const v = await promptDialog('輸入一個表情符號', { value: b.icon, maxlength: 16 }); if (v) set({ icon: v.trim() }); } }, '…'))),
      ),
      sec('版面',
        row('格式', h('div.format-grid', FORMATS.map((f) => h('button.format-opt' + (b.format === f.id ? '.active' : ''), { onclick: () => set({ format: f.id }) },
          h('span.f-ico', ico(f.icon, 22)), h('b', f.name), h('small', f.desc)))), '切換格式不會遺失任何排版資訊'),
        row('桌布', h('div.wp-grid', WALLPAPERS.map((w) => h('button.wp' + (b.wallpaper === w.id ? '.active' : ''), { title: w.name, style: { background: w.css }, onclick: () => set({ wallpaper: w.id }) }, h('span', w.name))),
          h('label.wp.custom', { title: '自訂顏色' }, h('input', { type: 'color', value: /^#/.test(b.wallpaper) ? b.wallpaper : '#e0e7ff', onchange: (e) => set({ wallpaper: e.target.value }) }), h('span', '自訂')))),
        row('卡片色調', select('theme', [['auto', '自動（依桌布）'], ['light', '淺色'], ['dark', '深色']])),
        row('字型', select('font', [['sans', '黑體'], ['serif', '明體'], ['round', '圓體'], ['hand', '手寫風'], ['mono', '等寬']])),
        row('貼文大小', select('postSize', [['S', '小'], ['M', '中'], ['L', '大']])),
        row('排序', select('sort', [['manual', '手動（可拖曳）'], ['newest', '最新在前'], ['oldest', '最舊在前'], ['likes', '依反應數'], ['title', '依標題']])),
        row('新貼文位置', select('newPostPosition', [['end', '加在最後'], ['start', '加在最前']]), '手動排序時有效'),
      ),
      sec('互動',
        row('反應方式', select('reactions', [['none', '無'], ['like', '❤ 喜歡'], ['vote', '▲▼ 投票'], ['star', '★ 星等'], ['grade', '🏅 打分數（老師）']])),
        row('投票預算', select('voteBudget', [[0, '不限'], [1, '每人 1 票'], [2, '每人 2 票'], [3, '每人 3 票'], [5, '每人 5 票'], [10, '每人 10 票']]), '適用於喜歡、贊成票，做點數投票'),
        row('允許留言', toggle('comments')),
        row('顯示作者名字', toggle('showAuthor'), '關閉後只有管理者看得到名字'),
        row('允許匿名發文', toggle('allowAnon')),
        row('學生可以上傳檔案', h('label.switch', h('input', { type: 'checkbox', checked: b.allowUploads !== false, onchange: (e) => set({ allowUploads: e.target.checked }) }), h('span.slider')), '照片、錄音、錄影、手繪；關閉後學生只能打字、貼連結'),
      ),
      sec('權限與安全',
        row('訪客權限', select('permission', [['write', '可以發文'], ['comment', '只能留言與反應'], ['view', '只能看']])),
        row('密碼保護', h('div.inline',
          h('span.small', b.hasPassword ? '🔒 已設定密碼' : '未設定'),
          h('button.btn.sm', { onclick: async () => { const pw = await promptDialog('設定新密碼（訪客需要輸入才能進入）', { type: 'text', maxlength: 100, title: '設定密碼' }); if (pw) { await set({ password: pw }); toast('密碼已設定'); view.ctx.pw = pw; } } }, b.hasPassword ? '更改' : '設定'),
          b.hasPassword ? h('button.btn.sm.ghost', { onclick: async () => { await set({ password: '' }); toast('已移除密碼'); } }, '移除') : null)),
        row('貼文需審核', toggle('moderation'), '管理者核准後才會顯示'),
        row('不雅字詞過濾', toggle('profanityFilter')),
        row('隱藏作答', toggle('hiddenUntilReveal'), '學生只看到自己的貼文，按「揭曉」後全部公開'),
        row('凍結看板', toggle('frozen'), '暫停所有人新增、修改'),
        row('需要 Google 登入', toggle('loginRequired'), '開啟後，訪客必須用 Google 帳號登入才能進入（可追蹤真實身分）'),
        row('限定學校網域', domainCtl(), '例如 school.edu.tw；只有該網域的帳號可以進入（會自動要求登入）'),
        row('學生舉手', toggle('handsEnabled'), '學生畫面顯示「舉手」按鈕'),
      ),
      accountSec(),
    );
    if (focus) {
      const target = { basic: 0 }[focus];
      if (target !== undefined) setTimeout(() => body.querySelectorAll('.set-sec')[target]?.scrollIntoView({ block: 'start' }), 30);
      focus = null;
    }
  };
  draw();
  const off = view.sync.on('board', () => { if (!document.activeElement || !body.contains(document.activeElement) || document.activeElement.tagName !== 'INPUT' && document.activeElement.tagName !== 'TEXTAREA') draw(); });
  const off2 = view.sync.on('snapshot', draw);
  const off3 = view.sync.on('owner', draw);
  m.el.addEventListener('close', () => { off(); off2(); off3(); });
}
