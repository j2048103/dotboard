// 產生網站圖示（favicon、手機主畫面圖示）
// type: 'auto'（內建便利貼圖案，跟著配色）、'image'（你的圖片）、'text'（一兩個字）
import { deflateSync } from 'node:zlib';
import { writeFileSync, mkdirSync, existsSync, copyFileSync } from 'node:fs';
import { join } from 'node:path';

const SIZES = [['favicon', 64, false], ['apple-touch-icon', 180, true], ['icon-192', 192, false], ['icon-512', 512, false], ['maskable-512', 512, true]];

const crcTable = new Uint32Array(256).map((_, n) => { let c = n; for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1; return c >>> 0; });
const crc = (buf) => { let c = 0xffffffff; for (const b of buf) c = crcTable[(c ^ b) & 0xff] ^ (c >>> 8); return (c ^ 0xffffffff) >>> 0; };
function chunk(type, data) {
  const len = Buffer.alloc(4); len.writeUInt32BE(data.length);
  const td = Buffer.concat([Buffer.from(type), data]);
  const c = Buffer.alloc(4); c.writeUInt32BE(crc(td));
  return Buffer.concat([len, td, c]);
}
function png(size, px) {
  const raw = Buffer.alloc((size * 4 + 1) * size);
  for (let y = 0; y < size; y++) { raw[y * (size * 4 + 1)] = 0; px.copy(raw, y * (size * 4 + 1) + 1, y * size * 4, (y + 1) * size * 4); }
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(size, 0); ihdr.writeUInt32BE(size, 4); ihdr[8] = 8; ihdr[9] = 6;
  return Buffer.concat([Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]), chunk('IHDR', ihdr), chunk('IDAT', deflateSync(raw, { level: 9 })), chunk('IEND', Buffer.alloc(0))]);
}
const hex = (s) => [parseInt(s.slice(1, 3), 16), parseInt(s.slice(3, 5), 16), parseInt(s.slice(5, 7), 16)];
const lerp = (a, b, t) => a.map((v, i) => v + (b[i] - v) * t);
const rrect = (x, y, cx, cy, hw, hh, r) => { const qx = Math.abs(x - cx) - hw + r, qy = Math.abs(y - cy) - hh + r; return Math.hypot(Math.max(qx, 0), Math.max(qy, 0)) + Math.min(Math.max(qx, qy), 0) - r; };
const circle = (x, y, cx, cy, r) => Math.hypot(x - cx, y - cy) - r;

function drawAuto(size, maskable, colors) {
  const px = Buffer.alloc(size * size * 4);
  const A = hex(colors[0]), B = hex(colors[2]);
  const s = size / 100, k = maskable ? 0.72 : 1, T = (v) => 50 + (v - 50) * k;
  for (let y = 0; y < size; y++) for (let x = 0; x < size; x++) {
    const u = (x + 0.5) / s, v = (y + 0.5) / s;
    const bgD = maskable ? -1 : rrect(u, v, 50, 50, 50, 50, 22);
    const a = Math.max(0, Math.min(1, 0.5 - bgD * s));
    let col = lerp(A, B, Math.min(1, Math.max(0, (u + v) / 200)));
    const layer = (d, c, alpha = 1) => { col = lerp(col, c, Math.max(0, Math.min(1, 0.5 - d * s)) * alpha); };
    layer(rrect(u, v, T(58), T(44), 25 * k, 23 * k, 6 * k), [255, 255, 255], 0.35);
    layer(rrect(u, v, T(45), T(55), 27 * k, 25 * k, 7 * k), [255, 255, 255]);
    layer(circle(u, v, T(33), T(55), 6 * k), hex('#f97316'));
    layer(circle(u, v, T(45), T(55), 6 * k), hex('#eab308'));
    layer(circle(u, v, T(57), T(55), 6 * k), hex('#6366f1'));
    const i = (y * size + x) * 4;
    px[i] = col[0]; px[i + 1] = col[1]; px[i + 2] = col[2]; px[i + 3] = Math.round(a * 255);
  }
  return png(size, px);
}

const xml = (s) => String(s).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
function textSvg(size, maskable, text, colors) {
  const chars = [...String(text).trim()].slice(0, 2).join('');
  const fs = chars.length > 1 ? 0.42 : 0.56;
  const r = maskable ? 0 : size * 0.22;
  return Buffer.from(`<svg xmlns="http://www.w3.org/2000/svg" width="${size}" height="${size}" viewBox="0 0 ${size} ${size}">
<defs><linearGradient id="g" x1="0" y1="0" x2="1" y2="1"><stop offset="0" stop-color="${colors[0]}"/><stop offset=".55" stop-color="${colors[1]}"/><stop offset="1" stop-color="${colors[2]}"/></linearGradient></defs>
<rect width="${size}" height="${size}" rx="${r}" fill="url(#g)"/>
<text x="50%" y="50%" dy=".36em" text-anchor="middle" font-size="${size * fs * (maskable ? 0.8 : 1)}" font-weight="900" fill="#fff"
 font-family="Microsoft JhengHei, PingFang TC, Heiti TC, Noto Sans CJK TC, Noto Sans TC, sans-serif">${xml(chars)}</text></svg>`);
}

async function loadSharp() {
  try { return (await import('sharp')).default; } catch { return null; }
}

/** 回傳實際使用的類型（失敗會自動退回 auto） */
export async function makeIcons({ type = 'auto', image, text, colors, version, outDir }, log = console.log) {
  mkdirSync(outDir, { recursive: true });
  let used = type;
  // png：網頁版安裝精靈在瀏覽器裡畫好的圖示（setup/my-icons/<名稱>.png），直接複製，不需要 sharp
  if (type === 'png') {
    const dir = join(outDir, '..', '..', 'setup', 'my-icons');
    if (SIZES.every(([name]) => existsSync(join(dir, name + '.png')))) {
      for (const [name] of SIZES) copyFileSync(join(dir, name + '.png'), join(outDir, `${name}-${version}.png`));
      return 'png';
    }
    log('  （找不到你選的圖示檔，先用內建圖示）'); type = used = 'auto';
  }
  const sharp = type === 'auto' ? null : await loadSharp();
  if (type !== 'auto' && !sharp) { log('  （找不到圖片處理工具 sharp，先用內建圖示。執行 npm install 後再試一次）'); used = 'auto'; }
  if (used === 'image' && (!image || !existsSync(image))) { log(`  （找不到圖片：${image || '未指定'}，先用內建圖示）`); used = 'auto'; }
  if (used === 'text' && !String(text || '').trim()) used = 'auto';
  try {
    for (const [name, size, maskable] of SIZES) {
      const file = join(outDir, `${name}-${version}.png`);
      if (used === 'auto') { writeFileSync(file, drawAuto(size, maskable, colors)); continue; }
      if (used === 'text') { await sharp(textSvg(size, maskable, text, colors)).png().toFile(file); continue; }
      // image：一般圖示裁成正方形；maskable 圖示四周留白（手機會裁成圓形）
      if (!maskable) { await sharp(image).resize(size, size, { fit: 'cover' }).png().toFile(file); continue; }
      const inner = Math.round(size * 0.72);
      const fg = await sharp(image).resize(inner, inner, { fit: 'contain', background: { r: 0, g: 0, b: 0, alpha: 0 } }).png().toBuffer();
      const [r, g, b] = hex(colors[0]);
      await sharp({ create: { width: size, height: size, channels: 4, background: { r, g, b, alpha: 1 } } }).composite([{ input: fg, gravity: 'center' }]).png().toFile(file);
    }
  } catch (e) {
    log(`  （圖示產生失敗：${e.message}，改用內建圖示）`);
    for (const [name, size, maskable] of SIZES) writeFileSync(join(outDir, `${name}-${version}.png`), drawAuto(size, maskable, colors));
    used = 'auto';
  }
  return used;
}
