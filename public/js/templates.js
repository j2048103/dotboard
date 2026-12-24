// 看板範本
export const WALLPAPERS = [
  { id: 'aurora', name: '極光', css: 'linear-gradient(135deg,#c7d2fe 0%,#fbcfe8 50%,#fde68a 100%)' },
  { id: 'ocean', name: '深海', css: 'linear-gradient(160deg,#1e3a8a 0%,#3b82f6 60%,#93c5fd 100%)', dark: true },
  { id: 'sunset', name: '晚霞', css: 'linear-gradient(135deg,#fb7185 0%,#f97316 55%,#fbbf24 100%)', dark: true },
  { id: 'grape', name: '葡萄', css: 'linear-gradient(135deg,#4c1d95 0%,#7c3aed 50%,#db2777 100%)', dark: true },
  { id: 'night', name: '星夜', css: 'radial-gradient(circle at 20% 20%,#312e81 0%,#0f172a 60%)', dark: true },
  { id: 'paper', name: '紙張', css: '#f6f1e7' },
  { id: 'cork', name: '軟木', css: 'radial-gradient(#00000014 1px,transparent 1.5px) 0 0/14px 14px,#c99b6d' },
  { id: 'dots', name: '點點', css: 'radial-gradient(#6366f133 1.5px,transparent 2px) 0 0/22px 22px,#f8fafc' },
  { id: 'grid', name: '方格', css: 'linear-gradient(#94a3b833 1px,transparent 1px) 0 0/28px 28px,linear-gradient(90deg,#94a3b833 1px,transparent 1px) 0 0/28px 28px,#ffffff' },
  { id: 'chalk', name: '黑板', css: 'radial-gradient(circle at 30% 30%,#334155,#1e293b)', dark: true },
  { id: 'peach', name: '蜜桃', css: 'linear-gradient(135deg,#ffe4e6,#fed7aa)' },
  { id: 'sky', name: '晴空', css: 'linear-gradient(180deg,#bae6fd,#e0e7ff)' },
];
export const wallpaperCss = (id) => (WALLPAPERS.find((w) => w.id === id) || {}).css || id || WALLPAPERS[0].css;
export const wallpaperDark = (id) => !!(WALLPAPERS.find((w) => w.id === id) || {}).dark;

export const FORMATS = [
  { id: 'wall', name: '牆面', icon: '🧱', desc: '瀑布流排列，最萬用' },
  { id: 'grid', name: '網格', icon: '▦', desc: '整齊的格狀排列' },
  { id: 'stream', name: '串流', icon: '☰', desc: '由上而下，像動態牆' },
  { id: 'columns', name: '欄位', icon: '▥', desc: '依分區分欄，適合分類' },
  { id: 'canvas', name: '畫布', icon: '✳', desc: '自由擺放、拉線連結' },
  { id: 'timeline', name: '時間軸', icon: '⟿', desc: '依日期排序' },
  { id: 'map', name: '地圖', icon: '🗺', desc: '貼文釘在地點上' },
  { id: 'table', name: '表格', icon: '▤', desc: '試算表式清單' },
];

export const POST_COLORS = [
  { id: '', name: '預設' },
  { id: 'white', name: '白' },
  { id: 'red', name: '紅' },
  { id: 'orange', name: '橘' },
  { id: 'yellow', name: '黃' },
  { id: 'lime', name: '萊姆' },
  { id: 'blue', name: '藍' },
  { id: 'purple', name: '紫' },
  { id: 'pink', name: '粉' },
  { id: 'gray', name: '灰' },
  { id: 'dark', name: '黑' },
];

export const TEMPLATES = [
  {
    id: 'blank', name: '空白看板', icon: '✨', desc: '從零開始',
    board: { title: '我的看板', format: 'wall', wallpaper: 'aurora', icon: '📌' },
    sections: [{ title: '想法' }],
  },
  {
    id: 'brainstorm', name: '腦力激盪', icon: '💡', desc: '畫布＋連線，自由發想',
    board: { title: '腦力激盪', format: 'canvas', wallpaper: 'dots', icon: '💡', description: '把想到的點子都貼上來，雙擊空白處新增，拖曳卡片右側的圓點到另一張卡片就能連線！' },
    sections: [{ title: '點子' }],
    posts: [
      { id: 'c', title: '核心問題', body: '我們要解決什麼？', color: 'purple', x: 520, y: 260 },
      { id: 'a', title: '點子 A', body: '', color: 'yellow', x: 200, y: 120 },
      { id: 'b', title: '點子 B', body: '', color: 'blue', x: 860, y: 140 },
    ],
    connectors: [{ from: 'c', to: 'a' }, { from: 'c', to: 'b' }],
  },
  {
    id: 'kwl', name: 'KWL 學習單', icon: '📚', desc: '知道／想知道／學到了',
    board: { title: 'KWL 學習單', format: 'columns', wallpaper: 'sky', icon: '📚' },
    sections: [{ title: 'K 我已經知道' }, { title: 'W 我想知道' }, { title: 'L 我學到了' }],
  },
  {
    id: 'exit', name: '出口票', icon: '🎟', desc: '下課前的學習回饋',
    board: { title: '今日出口票', format: 'grid', wallpaper: 'peach', icon: '🎟', description: '寫下：今天學到的一件事＋一個還想問的問題', hiddenUntilReveal: true },
    sections: [{ title: '回饋' }],
  },
  {
    id: 'vote', name: '點子票選', icon: '🗳', desc: '每人限投 3 票',
    board: { title: '點子票選', format: 'wall', wallpaper: 'grape', icon: '🗳', reactions: 'like', voteBudget: 3, sort: 'likes', description: '每人有 3 票，投給你最喜歡的點子！' },
    sections: [{ title: '提案' }],
  },
  {
    id: 'timeline', name: '時間軸', icon: '🕰', desc: '歷史事件、專案進度',
    board: { title: '時間軸', format: 'timeline', wallpaper: 'paper', icon: '🕰' },
    sections: [{ title: '事件' }],
    posts: [
      { title: '開始', body: '第一個里程碑', date: '2026-09-01', color: 'blue' },
      { title: '期中', body: '', date: '2026-11-15', color: 'yellow' },
      { title: '完成', body: '', date: '2027-01-20', color: 'pink' },
    ],
  },
  {
    id: 'map', name: '地圖探索', icon: '🗺', desc: '校外教學、旅遊景點',
    board: { title: '地圖探索', format: 'map', wallpaper: 'sky', icon: '🗺' },
    sections: [{ title: '地點' }],
    posts: [{ title: '台北 101', body: '從這裡出發！', lat: 25.0339, lng: 121.5645, place: '台北 101', color: 'orange' }],
  },
  {
    id: 'proscons', name: '優缺點比較', icon: '⚖', desc: '兩欄對照',
    board: { title: '優缺點比較', format: 'columns', wallpaper: 'paper', icon: '⚖', reactions: 'vote' },
    sections: [{ title: '👍 優點' }, { title: '👎 缺點' }, { title: '🤔 疑問' }],
  },
  {
    id: 'reading', name: '讀書心得牆', icon: '📖', desc: '分享書籍與心得',
    board: { title: '讀書心得牆', format: 'wall', wallpaper: 'cork', icon: '📖', reactions: 'star' },
    sections: [{ title: '心得' }],
  },
  {
    id: 'qa', name: '提問箱', icon: '❓', desc: '匿名提問、按讚排序',
    board: { title: '提問箱', format: 'stream', wallpaper: 'night', icon: '❓', reactions: 'vote', sort: 'likes', showAuthor: false, moderation: true, description: '有問題就問！可匿名，經老師核准後顯示。' },
    sections: [{ title: '問題' }],
  },
];
