// Minigame sessions (see docs/dev/SPEC-ROUND2.md "Minigames" and docs/MINIGAMES.md).
//
// Minigames are NOT part of the main game. A minigame is a separate web page that each client loads
// into a sandboxed iframe. The server only keeps a small list of sessions, relays messages between the
// participants and stores a little shared state per session. It never fetches or runs minigame code.
import fs from 'node:fs';
import path from 'node:path';
import express from 'express';
import { cleanText } from './assets.js';

export const MG_LIMITS = Object.freeze({
  maxSessions: 10,
  urlMax: 500,
  titleMax: 60,
  msgBytes: 8 * 1024,
  stateBytes: 64 * 1024,
  keyMax: 100,
  maxPlayersPerSession: 64,
});

const LOCAL_PATH_RE = /^\/minigames\/[A-Za-z0-9._~!$&'()*+,;=:@%\/-]*$/;
// eslint-disable-next-line no-control-regex
const BAD_CHARS_RE = /[\u0000-\u0020\u007f-\u009f\\<>"`]/;

/** Returns a cleaned minigame URL or null. Accepts http(s) URLs and /minigames/... paths. */
export function cleanMinigameUrl(u) {
  if (typeof u !== 'string') return null;
  u = u.trim();
  if (!u || u.length > MG_LIMITS.urlMax || BAD_CHARS_RE.test(u)) return null;
  if (u.startsWith('/')) {
    if (u.startsWith('//')) return null; // protocol-relative
    if (!LOCAL_PATH_RE.test(u)) return null;
    let decoded;
    try { decoded = decodeURIComponent(u); } catch { return null; }
    if (decoded.split('/').some((seg) => seg === '..' || seg === '.')) return null;
    if (decoded.includes('\\') || decoded.includes('\0')) return null;
    return u;
  }
  let url;
  try { url = new URL(u); } catch { return null; }
  if (url.protocol !== 'http:' && url.protocol !== 'https:') return null;
  if (url.username || url.password || !url.hostname) return null;
  const href = url.href;
  return href.length <= MG_LIMITS.urlMax ? href : null;
}

function jsonSize(v) {
  try {
    const s = JSON.stringify(v);
    return s === undefined ? -1 : Buffer.byteLength(s, 'utf8');
  } catch { return -1; }
}

function bucket(rate, burst) {
  let tokens = burst;
  let last = Date.now();
  return () => {
    const now = Date.now();
    tokens = Math.min(burst, tokens + ((now - last) / 1000) * rate);
    last = now;
    if (tokens < 1) return false;
    tokens -= 1;
    return true;
  };
}

/**
 * Session manager. The room passes:
 *  sendTo(peerId, obj), broadcast(obj), getPeer(peerId) -> {id,name,color} | undefined
 */
export function createMinigames({ sendTo, broadcast, getPeer, voiceOf = () => null }) {
  /** @type {Map<string, {id, url, title, startedBy:{id,name}, players:string[], state:Map<string,{value,size}>, stateSize:number, createdAt:number}>} */
  const sessions = new Map();
  const limits = new Map(); // peerId -> {msg, state, start, other}
  let seq = 0;

  const lim = (peerId) => {
    let l = limits.get(peerId);
    if (!l) {
      l = { msg: bucket(60, 150), state: bucket(40, 100), start: bucket(0.5, 5), other: bucket(5, 15) };
      limits.set(peerId, l);
    }
    return l;
  };

  const hostOf = (s) => s.players[0] ?? null;
  const sessionOut = (s) => ({
    id: s.id, url: s.url, title: s.title, startedBy: { ...s.startedBy }, players: [...s.players], host: hostOf(s), ...(s.voice ? { voice: s.voice } : {}),
  });
  const playersOut = (s) => s.players.map((id) => {
    const p = getPeer(id);
    return { id, name: p?.name ?? 'Player', color: p?.color ?? '#cccccc' };
  });
  const stateOut = (s) => {
    const o = {};
    for (const [k, v] of s.state) o[k] = v.value;
    return o;
  };

  function list() { return [...sessions.values()].map(sessionOut); }
  function broadcastSessions() { broadcast({ t: 'mg', a: 'sessions', sessions: list() }); }
  function err(peerId, error, sid) { sendTo(peerId, { t: 'mg', a: 'error', ...(sid ? { sid } : {}), error }); }

  function sessionOf(peerId) {
    for (const s of sessions.values()) if (s.players.includes(peerId)) return s;
    return null;
  }

  function notifyPlayers(s) {
    const msg = { t: 'mg', a: 'players', sid: s.id, players: playersOut(s), host: hostOf(s) };
    for (const id of s.players) sendTo(id, msg);
  }

  /** Removes peerId from session s. Returns true if the sessions list changed. */
  function removeFrom(s, peerId) {
    const i = s.players.indexOf(peerId);
    if (i < 0) return false;
    s.players.splice(i, 1);
    if (s.players.length === 0) {
      sessions.delete(s.id);
      console.log(`[mg] session ${s.id} "${s.title}" closed (empty)`);
    } else {
      notifyPlayers(s);
    }
    return true;
  }

  function join(s, peerId) {
    const cur = sessionOf(peerId);
    if (cur === s) {
      // Already in it: resend the snapshot (e.g. the client reloaded the iframe).
      sendTo(peerId, { t: 'mg', a: 'joined', sid: s.id, session: sessionOut(s), state: stateOut(s), players: playersOut(s) });
      return;
    }
    if (cur) {
      removeFrom(cur, peerId);
      sendTo(peerId, { t: 'mg', a: 'left', sid: cur.id });
    }
    if (s.players.length >= MG_LIMITS.maxPlayersPerSession) { err(peerId, 'That game is full', s.id); return; }
    s.players.push(peerId);
    sendTo(peerId, { t: 'mg', a: 'joined', sid: s.id, session: sessionOut(s), state: stateOut(s), players: playersOut(s) });
    notifyPlayers(s);
  }

  function handle(client, msg) {
    const peer = client.peer;
    const me = peer.id;
    const l = lim(me);
    const a = msg.a;
    const s = typeof msg.sid === 'string' ? sessions.get(msg.sid) : undefined;

    switch (a) {
      case 'start': {
        if (!l.other()) return;
        const url = cleanMinigameUrl(msg.url);
        if (!url) { err(me, 'Invalid minigame URL (use an http(s):// link or a /minigames/ path)'); return; }
        // Same game already running: join it, so that everybody ends up in the same world (msg.separate starts another one).
        const running = msg.separate ? null : [...sessions.values()].find((x) => x.url === url);
        if (running) { join(running, me); broadcastSessions(); return; }
        if (!l.start()) { err(me, 'You are starting games too fast'); return; }
        if (sessions.size >= MG_LIMITS.maxSessions) { err(me, `Too many games running (max ${MG_LIMITS.maxSessions})`); return; }
        let title = cleanText(msg.title, MG_LIMITS.titleMax);
        if (!title) {
          if (url.startsWith('/')) title = cleanText(decodeURIComponent(url.split('/')[2] || 'Minigame'), MG_LIMITS.titleMax);
          else title = new URL(url).hostname;
        }
        let id;
        do { id = 'g' + (++seq).toString(36) + Math.random().toString(36).slice(2, 6); } while (sessions.has(id));
        const sess = { id, url, title: title || 'Minigame', startedBy: { id: me, name: peer.name }, players: [], state: new Map(), stateSize: 0, createdAt: Date.now(), voice: voiceOf(url) === 'proximity' ? 'proximity' : null };
        sessions.set(id, sess);
        console.log(`[mg] ${peer.name} started "${sess.title}" (${url}) as ${id}`);
        join(sess, me);
        broadcastSessions();
        return;
      }
      case 'join': {
        if (!l.other()) return;
        if (!s) { err(me, 'That game is no longer running', msg.sid); broadcastSessions(); return; }
        join(s, me);
        broadcastSessions();
        return;
      }
      case 'leave': {
        if (!l.other()) return;
        if (!s) return;
        if (removeFrom(s, me)) {
          sendTo(me, { t: 'mg', a: 'left', sid: s.id });
          broadcastSessions();
        }
        return;
      }
      case 'end': {
        if (!s) return;
        if (hostOf(s) !== me) { err(me, 'Only the host can end the game', s.id); return; }
        broadcast({ t: 'mg', a: 'ended', sid: s.id });
        sessions.delete(s.id);
        console.log(`[mg] ${peer.name} ended "${s.title}" (${s.id})`);
        broadcastSessions();
        return;
      }
      case 'msg': {
        if (!s || !s.players.includes(me)) return;
        if (!l.msg()) return; // silently drop floods
        const size = jsonSize(msg.data);
        if (size < 0) return;
        if (size > MG_LIMITS.msgBytes) { err(me, 'Minigame message too large (max 8 KB)', s.id); return; }
        const out = JSON.stringify({ t: 'mg', a: 'msg', sid: s.id, from: me, data: msg.data });
        for (const id of s.players) if (id !== me) sendTo(id, out);
        return;
      }
      case 'state': {
        if (!s || !s.players.includes(me)) return;
        if (!l.state()) return;
        const key = msg.key;
        if (typeof key !== 'string' || !key || key.length > MG_LIMITS.keyMax) { err(me, 'Invalid state key', s.id); return; }
        const value = msg.value === undefined ? null : msg.value;
        const old = s.state.get(key);
        const oldSize = old ? old.size : 0;
        if (value === null) {
          if (old) { s.state.delete(key); s.stateSize -= oldSize; }
        } else {
          const vs = jsonSize(value);
          if (vs < 0) return;
          const size = vs + Buffer.byteLength(key, 'utf8');
          if (s.stateSize - oldSize + size > MG_LIMITS.stateBytes) { err(me, 'Minigame state is full (max 64 KB)', s.id); return; }
          s.state.set(key, { value, size });
          s.stateSize += size - oldSize;
        }
        const out = JSON.stringify({ t: 'mg', a: 'state', sid: s.id, key, value, from: me });
        for (const id of s.players) sendTo(id, out);
        return;
      }
      default:
        err(me, 'Unknown minigame action');
    }
  }

  /** Call when a player disconnects. */
  function onLeave(peerId) {
    limits.delete(peerId);
    let changed = false;
    for (const s of [...sessions.values()]) if (removeFrom(s, peerId)) changed = true;
    if (changed) broadcastSessions();
  }

  return { handle, onLeave, list, get size() { return sessions.size; } };
}

// ---------------------------------------------------------------------------------------------
// HTTP: GET /api/minigames and static /minigames/ (the host's minigame folder).

function intOr(v, d, min, max) {
  const n = Number(v);
  return Number.isInteger(n) && n >= min && n <= max ? n : d;
}

export function listLocalMinigames(dir) {
  let entries = [];
  try { entries = fs.readdirSync(dir, { withFileTypes: true }); } catch { return []; }
  const out = [];
  for (const e of entries) {
    const name = e.name;
    if (name.startsWith('.') || name.startsWith('_') || name.length > 100 || /[\\/\0]/.test(name)) continue;
    const full = path.join(dir, name);
    try {
      if (!fs.statSync(full).isDirectory()) continue;
      if (!fs.statSync(path.join(full, 'index.html')).isFile()) continue;
    } catch { continue; }
    let meta = {};
    try {
      const mp = path.join(full, 'minigame.json');
      if (fs.statSync(mp).size <= 32 * 1024) {
        const j = JSON.parse(fs.readFileSync(mp, 'utf8'));
        if (j && typeof j === 'object' && !Array.isArray(j)) meta = j;
      }
    } catch { /* no or bad minigame.json */ }
    const minPlayers = intOr(meta.minPlayers, 1, 1, 64);
    out.push({
      folder: name,
      url: `/minigames/${encodeURIComponent(name)}/`,
      title: cleanText(meta.title, MG_LIMITS.titleMax) || cleanText(name, MG_LIMITS.titleMax),
      description: cleanText(meta.description, 300),
      icon: cleanText(meta.icon, 8) || '🎲',
      minPlayers,
      maxPlayers: Math.max(minPlayers, intOr(meta.maxPlayers, 16, 1, 64)),
      ...(meta.voice === 'proximity' ? { voice: 'proximity' } : {}),
    });
  }
  out.sort((a, b) => a.title.localeCompare(b.title));
  return out;
}

/** Express router: GET /api/minigames and the static /minigames/ folder (CORS *, no-cache). */
export function createMinigamesRouter({ dir }) {
  const router = express.Router();
  const root = path.resolve(dir);

  router.get('/api/minigames', (req, res) => {
    res.setHeader('Cache-Control', 'no-store');
    res.json(listLocalMinigames(root));
  });

  const cors = (req, res, next) => {
    res.setHeader('Access-Control-Allow-Origin', '*');
    res.setHeader('Cache-Control', 'no-cache');
    // Belt and braces on top of express.static's own checks: no dot-dot segments, no backslashes, no NUL.
    let p;
    try { p = decodeURIComponent(req.path); } catch { return res.status(400).type('text').send('Bad path'); }
    if (p.includes('\0') || p.includes('\\') || p.split('/').some((seg) => seg === '..')) {
      return res.status(400).type('text').send('Bad path');
    }
    next();
  };
  router.use('/minigames', cors, express.static(root, {
    dotfiles: 'deny',
    index: 'index.html',
    fallthrough: true,
    setHeaders(res) {
      res.setHeader('Access-Control-Allow-Origin', '*');
      res.setHeader('Cache-Control', 'no-cache');
    },
  }));
  router.use('/minigames', (req, res) => {
    res.setHeader('Access-Control-Allow-Origin', '*');
    res.status(404).type('text').send('Not found');
  });
  return router;
}
