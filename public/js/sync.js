// 即時同步：WebSocket 連線、自動重連、狀態倉庫
import { uid } from './util.js';

export class BoardSync extends EventTarget {
  constructor({ boardId, cid, name, pw, key }) {
    super();
    Object.assign(this, { boardId, cid, name, pw, key });
    this.pending = new Map();
    this.state = null;
    this.retry = 0;
    this.closed = false;
    this.serverSkew = 0;
    this.connect();
  }

  emit(type, detail) { this.dispatchEvent(new CustomEvent(type, { detail })); }
  on(type, fn) { const f = (e) => fn(e.detail); this.addEventListener(type, f); return () => this.removeEventListener(type, f); }

  connect() {
    const q = new URLSearchParams({ cid: this.cid, name: this.name || '' });
    if (this.pw) q.set('pw', this.pw);
    if (this.key) q.set('k', this.key);
    const proto = location.protocol === 'https:' ? 'wss:' : 'ws:';
    const ws = new WebSocket(`${proto}//${location.host}/api/boards/${this.boardId}/ws?${q}`);
    this.ws = ws;
    this.emit('status', 'connecting');
    ws.onopen = () => {
      this.retry = 0;
      this.emit('status', 'online');
      clearInterval(this.pingTimer);
      this.pingTimer = setInterval(() => this.raw({ t: 'ping' }), 25000);
    };
    ws.onmessage = (e) => {
      let msg;
      try { msg = JSON.parse(e.data); } catch { return; }
      this.handle(msg);
    };
    ws.onclose = (e) => {
      clearInterval(this.pingTimer);
      for (const [, p] of this.pending) p.reject(new Error('disconnected'));
      this.pending.clear();
      if (this.closed) return;
      if (e.code === 4000 || e.code === 4001) { this.closed = true; return; }
      this.emit('status', 'offline');
      const delay = Math.min(15000, 500 * 2 ** this.retry++) + Math.random() * 400;
      this.reconnectTimer = setTimeout(() => this.connect(), delay);
    };
    ws.onerror = () => {};
  }

  close() { this.closed = true; clearTimeout(this.reconnectTimer); clearInterval(this.pingTimer); try { this.ws.close(); } catch {} }

  raw(msg) {
    if (this.ws && this.ws.readyState === 1) { this.ws.send(JSON.stringify(msg)); return true; }
    return false;
  }

  op(op, data) {
    return new Promise((resolve, reject) => {
      const rid = uid(8);
      if (!this.raw({ t: 'op', op, data, rid })) return reject(new Error('offline'));
      this.pending.set(rid, { resolve, reject });
      setTimeout(() => { if (this.pending.has(rid)) { this.pending.delete(rid); reject(new Error('timeout')); } }, 15000);
    });
  }

  presence(data) { this.raw({ t: 'presence', ...data }); }

  handle(msg) {
    const s = this.state;
    switch (msg.t) {
      case 'hello': {
        // 登入 Google 時伺服器會改用帳號身分
        this.cid = msg.you.cid;
        this.state = {
          you: msg.you,
          board: msg.board,
          sections: new Map(msg.sections.map((x) => [x.id, x])),
          posts: new Map(msg.posts.map((x) => [x.id, x])),
          comments: new Map(msg.comments.map((x) => [x.id, x])),
          reactions: msg.reactions,
          connectors: new Map(msg.connectors.map((x) => [x.id, x])),
          presence: new Map(msg.presence.map((x) => [x.sid, x])),
          timer: msg.timer,
          spotlight: msg.spotlight,
          hands: msg.hands || [],
          quiz: msg.quiz || null,
          attention: msg.attention || null,
          scoreboard: msg.scoreboard || null,
          review: msg.review || null,
          owner: msg.owner || {},
        };
        this.emit('snapshot', this.state);
        return;
      }
      case 'ack': {
        const p = this.pending.get(msg.rid);
        if (!p) return;
        this.pending.delete(msg.rid);
        msg.ok ? p.resolve(msg.result) : p.reject(new Error(msg.error));
        return;
      }
      case 'pong': return;
      case 'kicked': this.closed = true; this.emit('kicked', msg.reason); return;
    }
    if (!s) return;
    switch (msg.t) {
      case 'board': s.board = msg.board; this.emit('board', msg); break;
      case 'section': s.sections.set(msg.section.id, msg.section); this.emit('change', { kind: 'section', ...msg }); break;
      case 'section-del': s.sections.delete(msg.id); this.emit('change', { kind: 'section', ...msg }); break;
      case 'post': {
        const prev = s.posts.get(msg.post.id);
        s.posts.set(msg.post.id, msg.post);
        this.emit('change', { kind: 'post', id: msg.post.id, post: msg.post, prev, by: msg.by });
        break;
      }
      case 'post-del': {
        const prev = s.posts.get(msg.id);
        s.posts.delete(msg.id);
        if (msg.purge) {
          for (const [id, c] of s.comments) if (c.postId === msg.id) s.comments.delete(id);
          s.reactions = s.reactions.filter((r) => r.p !== msg.id);
        }
        this.emit('change', { kind: 'post', id: msg.id, removed: true, prev, by: msg.by });
        break;
      }
      case 'comment': s.comments.set(msg.comment.id, msg.comment); this.emit('change', { kind: 'comment', postId: msg.comment.postId, comment: msg.comment }); break;
      case 'comment-del': s.comments.delete(msg.id); this.emit('change', { kind: 'comment', postId: msg.postId }); break;
      case 'react': {
        const r = msg.r;
        const i = s.reactions.findIndex((x) => x.p === r.p && x.c === r.c && x.k === r.k);
        if (r.v === 0) { if (i >= 0) s.reactions.splice(i, 1); }
        else if (i >= 0) s.reactions[i] = r;
        else s.reactions.push(r);
        this.emit('change', { kind: 'react', postId: r.p, r });
        break;
      }
      case 'connector': s.connectors.set(msg.connector.id, msg.connector); this.emit('change', { kind: 'connector' }); break;
      case 'connector-del': s.connectors.delete(msg.id); this.emit('change', { kind: 'connector' }); break;
      case 'join': s.presence.set(msg.user.sid, msg.user); this.emit('presence', { type: 'join', user: msg.user }); break;
      case 'leave': { const u = s.presence.get(msg.sid); s.presence.delete(msg.sid); this.emit('presence', { type: 'leave', sid: msg.sid, user: u }); break; }
      case 'presence': {
        const u = s.presence.get(msg.sid);
        if (u) { if (msg.name) u.name = msg.name; if ('typing' in msg) u.typing = msg.typing; }
        this.emit('cursor', msg);
        break;
      }
      case 'timer': s.timer = msg.timer; if (msg.serverNow) this.serverSkew = msg.serverNow - Date.now(); this.emit('timer', msg.timer); break;
      case 'spotlight': s.spotlight = msg.spotlight; this.emit('spotlight', msg.spotlight); break;
      case 'hands': {
        const had = s.hands.some((x) => x.cid === this.cid);
        s.hands = msg.hands;
        this.emit('hands', { ...msg, wasMine: had && msg.lowered === this.cid });
        break;
      }
      case 'quiz': s.quiz = msg.quiz; this.emit('quiz', msg.quiz); break;
      case 'review': s.review = msg.review; this.emit('review', msg.review); break;
      case 'attention': s.attention = msg.attention; this.emit('attention', msg.attention); break;
      case 'scoreboard': s.scoreboard = msg.scoreboard; this.emit('scoreboard', msg); break;
      case 'owner': s.owner = msg.owner; this.emit('owner', msg.owner); break;
    }
  }

  // ---------- 衍生資料 ----------
  reactionsFor(postId) {
    const out = { like: 0, up: 0, down: 0, starSum: 0, starN: 0, grade: null, poll: [], mine: {} };
    for (const r of this.state.reactions) {
      if (r.p !== postId) continue;
      const me = r.c === this.cid;
      if (r.k === 'like') { out.like++; if (me) out.mine.like = 1; }
      else if (r.k === 'vote') { r.v > 0 ? out.up++ : out.down++; if (me) out.mine.vote = r.v; }
      else if (r.k === 'star') { out.starSum += r.v; out.starN++; if (me) out.mine.star = r.v; }
      else if (r.k === 'grade') { out.grade = r.v; }
      else if (r.k === 'poll') { const i = r.v - 1; out.poll[i] = (out.poll[i] || 0) + 1; if (me) out.mine.poll = i; }
    }
    out.score = out.like + out.up - out.down + (out.starN ? out.starSum / out.starN : 0);
    return out;
  }
  votesUsed() {
    return this.state.reactions.filter((r) => r.c === this.cid && (r.k === 'like' || r.k === 'vote') && r.v > 0).length;
  }
  commentsFor(postId) {
    return [...this.state.comments.values()].filter((c) => c.postId === postId).sort((a, b) => a.createdAt - b.createdAt);
  }
  get isAdmin() { return this.state && this.state.you.role === 'admin'; }
  get canWrite() {
    if (!this.state) return false;
    if (this.isAdmin) return true;
    return this.state.you.role === 'write' && !this.state.board.frozen;
  }
  get canComment() {
    if (!this.state) return false;
    if (this.isAdmin) return true;
    return ['write', 'comment'].includes(this.state.you.role) && !this.state.board.frozen;
  }
  canEdit(post) { return this.isAdmin || (post.authorId === this.cid && !this.state.board.frozen); }
}
