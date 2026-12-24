// 點點板 — 每日清理與永久清除（由 Directory 的 alarm 每天台灣時間凌晨 3 點執行；免費方案的排程數有上限，所以不用 cron）
// 1. 超過保存期限的看板 → 移到「已刪除」  2. 刪除滿 30 天的看板 → 永久清除（含檔案）
// 3. 之前因為被其他看板引用而暫留的檔案 → 不再被引用就清掉
export async function dailyCleanup(io, at) {
  const list = await io.dir('/boards/cleanup-list', { now: at });
  for (const id of list.expire) {
    await io.board(id, '/_set-deleted', { deleted: true });
    await io.dir('/boards/set', { id, deleted: true });
  }
  const targets = [...list.purge, ...list.recheck].slice(0, 25);
  if (targets.length) await purgeBoards(io, targets, list.live);
  return { expired: list.expire.length, purged: list.purge.length, rechecked: list.recheck.length };
}
export async function purgeBoards(io, ids, live, origin) {
  if (!origin) origin = (await io.dir('/origin', {}).catch(() => ({}))).origin || '';
  if (!live) live = (await io.dir('/boards/cleanup-list', {})).live;
  const targets = new Set(ids);
  // 問每個還在的看板：有沒有用到這些看板的檔案（複製看板會沿用原看板的檔案網址）
  const keep = new Map();
  const others = live.filter((id) => !targets.has(id));
  for (let i = 0; i < others.length; i += 20) { // 一次問 20 個，比較快
    const res = await Promise.all(others.slice(i, i + 20).map((id) => io.board(id, '/_refs', {}).catch(() => ({ ok: false }))));
    // 有看板沒回應就先不清（避免誤刪它還在用的檔案），下次再試
    if (res.some((r) => !r.ok && r.status !== 404)) throw Object.assign(new Error('busy'), { status: 503 });
    for (const r of res) for (const ref of (r.ok && r.data.refs) || []) {
      const [src, fid] = ref.split('/');
      if (!targets.has(src)) continue;
      if (!keep.has(src)) keep.set(src, []);
      keep.get(src).push(fid);
    }
  }
  for (const id of ids) {
    const r = await io.board(id, '/_purge', { keep: keep.get(id) || [] });
    // 清掉這台邊緣伺服器上的檔案快取（其他地方的快取 1 天內自動過期）
    if (origin && r.ok) for (const fid of r.data.removed || []) { try { await caches.default.delete(new Request(`${origin}/api/boards/${id}/files/${fid}`)); } catch { /* 沒有快取可用就略過 */ } }
    await io.dir('/boards/purged', { id, left: r.ok ? r.data.left || 0 : 0 });
  }
}

