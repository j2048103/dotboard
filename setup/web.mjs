#!/usr/bin/env node
// 網頁版安裝精靈：在自己的電腦開一個只有自己連得到的網頁，一步一步帶著做。
//
//   node setup/web.mjs        打開網頁版安裝精靈（雙擊「開始安裝」就是執行這個）
//   node setup/setup.mjs      文字版（網頁打不開時用，功能一樣）
import { randomBytes } from 'node:crypto';
import { readFileSync, existsSync } from 'node:fs';
import { createServer } from 'node:http';
import { join } from 'node:path';
import { spawn } from 'node:child_process';
import * as core from './core.mjs';

const { Stop, ROOT } = core;

// Node.js 太舊時，改用文字版（它會幫忙更新 Node.js）
const [major, minor] = process.versions.node.split('.').map(Number);
if (major < 22 || (major === 22 && minor < 19)) {
  spawn(process.execPath, [join(ROOT, 'setup', 'setup.mjs')], { stdio: 'inherit' }).on('close', (c) => process.exit(c ?? 1));
} else serve();

const FILES = {
  '/': ['web/page.html', 'text/html'],
  '/page.js': ['web/page.js', 'text/javascript'],
  '/page.css': ['web/page.css', 'text/css'],
};

/** 頁面能做的事。每一件都可以重做，中途關掉再打開會接著做 */
const actions = {
  look: (b) => core.setLook(b),
  check: async () => {
    await core.tools();
    const me = await core.whoami();
    return me.loggedIn ? { loggedIn: true, accounts: core.useAccounts(me) } : { loggedIn: false, accounts: [] };
  },
  login: async () => { await core.tools(); return { accounts: await core.login() }; },
  logout: () => core.logout(),
  account: async (b) => { if (b.id) core.save({ accountId: String(b.id), picked: true }); return { subdomain: await core.subdomain() }; },
  address: (b) => core.setAddress(b),
  deploy: async () => {
    await core.tools();
    const me = await core.whoami();
    if (!me.loggedIn) throw new Stop('Cloudflare 的登入過期了。請先重新登入，再試一次。');
    core.useAccounts(me);
    await core.deploy();
  },
  ready: async () => ({ ok: await core.ready() }),
  google: (b) => core.setGoogle(b),
  admin: (b) => core.setAdmin(b),
  drive: (b) => core.setDrive(b),
  pickold: (b) => core.pickOld(b),
  upgrade: () => core.upgradeOld(),
  zipinfo: () => core.zipInfo(),
  update: () => core.updateFromZip(),
  repair: (b) => core.repair(b),
  open: (b) => { if (/^https:\/\//.test(b.url || '')) core.openUrl(b.url); },
  quit: () => void setTimeout(() => process.exit(0), 300),
};

function serve() {
  // 網址裡有一次性的密碼，而且只接受這台電腦自己的連線，其他網頁不能偷偷操作
  const pass = randomBytes(18).toString('hex');
  let busy = null;
  let line = '';
  core.watchLines((s) => (line = s));
  const server = createServer(async (req, res) => {
    const { port } = server.address();
    const host = `127.0.0.1:${port}`;
    const url = new URL(req.url, `http://${host}`);
    const send = (status, body, type = 'application/json') => {
      res.writeHead(status, {
        'content-type': type + '; charset=utf-8',
        'cache-control': 'no-store',
        'x-frame-options': 'DENY',
        'referrer-policy': 'no-referrer',
        'content-security-policy': "default-src 'self'; img-src 'self' data: blob:; style-src 'self' 'unsafe-inline'; frame-ancestors 'none'",
      });
      res.end(typeof body === 'string' || Buffer.isBuffer(body) ? body : JSON.stringify(body));
    };
    if (req.headers.host !== host || (req.headers.origin && req.headers.origin !== `http://${host}`)) return send(403, { error: '不接受這個連線。' });
    if (req.method === 'GET') {
      const f = FILES[url.pathname];
      if (f) return send(200, readFileSync(join(ROOT, 'setup', f[0])), f[1]);
      if (url.pathname === '/qrcode.js') return send(200, readFileSync(join(ROOT, 'public', 'vendor', 'qrcode.js')), 'text/javascript');
      if (url.pathname === '/icon-192.png') {
        res.writeHead(200, { 'content-type': 'image/png', 'cache-control': 'no-store' });
        return res.end(readFileSync(core.iconFile()));
      }
    }
    if (req.headers['x-pass'] !== pass) return send(403, { error: '這個頁面已經失效。請關掉它，重新雙擊「開始安裝」。' });
    if (url.pathname === '/state') return send(200, { ...core.status(), skins: Object.entries(core.SKINS).map(([id, s]) => ({ id, name: s.name, colors: s.colors })), busy, line, loginUrl: core.getLoginUrl() });
    const name = (url.pathname.match(/^\/do\/(\w+)$/) || [])[1];
    if (req.method !== 'POST' || !name || !Object.hasOwn(actions, name)) return send(404, { error: '找不到' });
    if (busy) return send(409, { error: '上一個動作還在進行，請等它做完。' });
    busy = name;
    line = '';
    try {
      const parts = [];
      let size = 0;
      for await (const c of req) {
        if ((size += c.length) > 12_000_000) throw new Stop('圖片太大了，請換一張小一點的。');
        parts.push(c);
      }
      const out = await actions[name](parts.length ? JSON.parse(Buffer.concat(parts).toString()) : {});
      send(200, { ...out, state: core.status() });
    } catch (e) {
      if (!(e instanceof Stop)) console.error(e);
      send(400, { error: e instanceof Stop ? e.message : '發生沒有預期的錯誤，請再試一次。', detail: e instanceof Stop ? e.detail : String(e.stack ?? e), need: e.need });
    } finally {
      busy = null;
    }
  });
  server.listen(Number(process.env.KIT_PORT ?? 0), '127.0.0.1', () => {
    const url = `http://127.0.0.1:${server.address().port}/#${pass}`;
    console.log('\n  白板網站安裝精靈已經在瀏覽器打開。\n');
    console.log('  沒有自動打開的話，請把下面這行複製到瀏覽器的網址列：');
    console.log('  ' + url + '\n');
    console.log('  安裝完成以前，請不要關掉這個視窗（可以縮到最小）。\n');
    core.openUrl(url);
  });
}
