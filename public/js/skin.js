// 網站風格切換（存在這台裝置）
import { h, modal, toast } from './util.js';
import { ico } from './icons.js';

export const SKINS = [
  { id: 'violet', name: '紫羅蘭', colors: ['#4f46e5', '#9333ea', '#db2777'], bg: '#f5f6fb' },
  { id: 'ocean', name: '海洋藍', colors: ['#1d4ed8', '#2563eb', '#0ea5e9'], bg: '#f2f6fc' },
  { id: 'sunset', name: '夕陽橘', colors: ['#c2410c', '#ea580c', '#f59e0b'], bg: '#fbf7f2' },
  { id: 'sakura', name: '櫻花粉', colors: ['#be185d', '#db2777', '#f472b6'], bg: '#fcf5f8' },
  { id: 'berry', name: '番茄紅', colors: ['#b91c1c', '#dc2626', '#f97316'], bg: '#fbf5f4' },
  { id: 'forest', name: '森林綠', colors: ['#166534', '#15803d', '#65a30d'], bg: '#f3f8f4' },
  { id: 'ink', name: '墨色簡約', colors: ['#1f2937', '#374151', '#6b7280'], bg: '#f4f4f3' },
];
const KEY = 'db_skin';
const DEFAULT_SKIN = 'violet';

export const currentSkin = () => { try { const v = localStorage.getItem(KEY) || DEFAULT_SKIN; return SKINS.some((s) => s.id === v) ? v : DEFAULT_SKIN; } catch { return DEFAULT_SKIN; } };

export function applySkin(id) {
  const skin = SKINS.find((s) => s.id === id) || SKINS[0];
  if (skin.id === 'violet') delete document.documentElement.dataset.skin;
  else document.documentElement.dataset.skin = skin.id;
  const meta = document.querySelector('meta[name="theme-color"]');
  if (meta) meta.content = skin.colors[0];
  try { localStorage.setItem(KEY, skin.id); } catch {}
  return skin;
}

export function skinDialog() {
  const grid = h('div.skin-grid');
  const draw = () => {
    grid.replaceChildren(...SKINS.map((s) => h('button.skin-opt' + (s.id === currentSkin() ? '.on' : ''), {
      onclick: () => { applySkin(s.id); draw(); toast(`已換成「${s.name}」風格`); },
    }, h('div.skin-sw', { style: { background: s.bg } }, h('i', { style: { background: `linear-gradient(135deg, ${s.colors[0]}, ${s.colors[1]} 55%, ${s.colors[2]})` } }), h('span', { style: { background: s.colors[0] } }), h('span', { style: { background: s.colors[2] } })), s.name)));
  };
  draw();
  modal({ title: '網站風格', body: [h('p.muted', '換一個喜歡的配色，只會套用在這台裝置。'), grid] });
}

export const skinButton = () => h('button.icon-btn.skin-btn', { title: '網站風格', 'aria-label': '網站風格', onclick: skinDialog }, ico('🎨', 19));
