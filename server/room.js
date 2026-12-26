// WebSocket room: implements the protocol in docs/dev/SPEC.md.
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { WebSocketServer, WebSocket } from 'ws';
import { sanitizeUploadUrl, cleanText } from './assets.js';
import { createMinigames } from './minigames.js';
import { skinId, emoteById } from '../public/js/skins.js'; // the same list the browser uses

const COLOR_RE = /^#[0-9a-fA-F]{6}$/;
const PALETTE = ['#4fa3ff', '#ff6b6b', '#ffd93d', '#6bcb77', '#c77dff', '#ff9f43', '#00d2d3', '#f78fb3'];
const LIMIT = 10000; // world coordinate clamp (meters)

const round = (n, d) => { const f = 10 ** d; return Math.round(n * f) / f; };
const finite = (n) => typeof n === 'number' && Number.isFinite(n);
const clamp = (n, a, b) => Math.min(b, Math.max(a, n));

function cleanPos(p) {
  if (!Array.isArray(p) || p.length !== 3 || !p.every(finite)) return null;
  return p.map((v) => round(clamp(v, -LIMIT, LIMIT), 2));
}
function cleanYaw(r) {
  if (!finite(r)) return null;
  let a = r % (Math.PI * 2);
  if (a > Math.PI) a -= Math.PI * 2;
  if (a < -Math.PI) a += Math.PI * 2;
  return round(a, 3);
}
function cleanColor(c) {
  return typeof c === 'string' && COLOR_RE.test(c.trim()) ? c.trim().toLowerCase() : null;
}
/** 'skin:<id>' of a built-in skin, or the URL of an uploaded avatar; anything else is null. */
function cleanAvatar(a) {
  const skin = skinId(a);
  return skin ? `skin:${skin}` : sanitizeUploadUrl(a, ['avatars']);
}
function cleanName(n) {
  return cleanText(n, 24);
}

/** Token bucket rate limiter. */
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

export function createRoom({ voiceOf, dataDir, maxPlayers, maxPayload, heartbeatMs, assetExists }) {
  const statePath = path.join(dataDir, 'state.json');
  fs.mkdirSync(dataDir, { recursive: true });

  let map = null;
  try {
    const s = JSON.parse(fs.readFileSync(statePath, 'utf8'));
    const u = sanitizeUploadUrl(s.map, ['maps']);
    if (u && assetExists(u)) map = u;
  } catch { /* fresh start */ }

  function saveState() {
    try {
      const tmp = statePath + '.tmp';
      fs.writeFileSync(tmp, JSON.stringify({ map, savedAt: new Date().toISOString() }, null, 2));
      fs.renameSync(tmp, statePath);
    } catch (e) {
      console.error('[state] save failed', e.message);
    }
  }

  /** @type {Map<string, {ws: WebSocket, peer: object, limit: Function, chatLimit: Function, alive: boolean}>} */
  const clients = new Map();
  const pending = new Set(); // sockets that have not sent hello yet

  const wss = new WebSocketServer({ noServer: true, maxPayload, perMessageDeflate: false });

  // Minigame sessions (server/minigames.js). sendTo accepts an object or a pre-serialised string.
  const minigames = createMinigames({
    voiceOf,
    sendTo: (id, obj) => { const c = clients.get(id); if (c && c.ws.readyState === WebSocket.OPEN) c.ws.send(typeof obj === 'string' ? obj : JSON.stringify(obj)); },
    broadcast: (obj) => broadcast(obj),
    getPeer: (id) => clients.get(id)?.peer,
  });

  function newId() {
    let id;
    do { id = crypto.randomBytes(4).toString('base64url').replace(/[-_]/g, '').slice(0, 6); } while (!id || id.length < 4 || clients.has(id) || id === 'system');
    return id;
  }
  function guestName() {
    const used = new Set([...clients.values()].map((c) => c.peer.name));
    for (let i = 0; i < 50; i++) {
      const n = `Guest-${String(Math.floor(100 + Math.random() * 900))}`;
      if (!used.has(n)) return n;
    }
    return `Guest-${Math.floor(Math.random() * 1e6)}`;
  }

  function send(ws, obj) {
    if (ws.readyState === WebSocket.OPEN) ws.send(JSON.stringify(obj));
  }
  function broadcast(obj, exceptId = null) {
    const s = JSON.stringify(obj);
    for (const [id, c] of clients) {
      if (id !== exceptId && c.ws.readyState === WebSocket.OPEN) c.ws.send(s);
    }
  }
  function systemChat(text) {
    broadcast({ t: 'chat', id: 'system', name: 'System', text, ts: Date.now() });
  }
  const peerOut = (p) => ({ id: p.id, name: p.name, color: p.color, avatar: p.avatar, p: p.p, r: p.r, m: p.m, ...(p.e ? { e: p.e } : null) });

  function handleHello(ws, msg, ip) {
    if (clients.size >= maxPlayers) {
      send(ws, { t: 'error', error: `Server is full (${maxPlayers} players max)` });
      ws.close(1013, 'server full');
      return null;
    }
    const id = newId();
    const peer = {
      id,
      name: cleanName(msg.name) || guestName(),
      color: cleanColor(msg.color) || PALETTE[Math.floor(Math.random() * PALETTE.length)],
      avatar: cleanAvatar(msg.avatar),
      p: [0, 0, 0],
      r: 0,
      m: 0,
      e: null, // emote that is still going on (dance, sit)
    };
    const client = { ws, peer, limit: bucket(140, 300), chatLimit: bucket(1, 5), emoteLimit: bucket(1.5, 5), alive: true };
    send(ws, { t: 'welcome', id, peers: [...clients.values()].map((c) => peerOut(c.peer)), map, minigames: minigames.list() });
    clients.set(id, client);
    pending.delete(ws);
    broadcast({ t: 'join', peer: peerOut(peer) }, id);
    systemChat(`${peer.name} joined`);
    console.log(`[room] + ${peer.name} (${id}) from ${ip} — ${clients.size} online`);
    return client;
  }

  function handleMessage(client, msg) {
    const { peer, ws } = client;
    switch (msg.t) {
      case 'state': {
        const p = cleanPos(msg.p);
        const r = cleanYaw(msg.r);
        if (!p || r === null) return;
        peer.p = p; peer.r = r; peer.m = msg.m ? 1 : 0;
        if (peer.m) peer.e = null; // walking ends an emote
        const out = { t: 'state', id: peer.id, p, r, m: peer.m };
        if (msg.a !== undefined) out.a = msg.a ? 1 : 0;                              // in the air
        if (finite(msg.h)) out.h = round(clamp(msg.h, -1.5, 1.5), 2);                // looking up or down
        broadcast(out, peer.id);
        return;
      }
      case 'talk': {
        if (!finite(msg.v)) return;
        broadcast({ t: 'talk', id: peer.id, v: round(clamp(msg.v, 0, 1), 2) }, peer.id);
        return;
      }
      case 'profile': {
        const old = peer.name;
        if ('name' in msg) { const n = cleanName(msg.name); if (n) peer.name = n; }
        if ('color' in msg) { const c = cleanColor(msg.color); if (c) peer.color = c; }
        if ('avatar' in msg) {
          if (msg.avatar === null || msg.avatar === '') peer.avatar = null;
          else { const a = cleanAvatar(msg.avatar); if (a) peer.avatar = a; else send(ws, { t: 'error', error: 'Invalid avatar url' }); }
        }
        broadcast({ t: 'profile', peer: peerOut(peer) });
        if (old !== peer.name) systemChat(`${old} is now ${peer.name}`);
        return;
      }
      case 'emote': {
        if (msg.e === null) { // stop
          if (peer.e) { peer.e = null; broadcast({ t: 'emote', id: peer.id, e: null }, peer.id); }
          return;
        }
        const e = emoteById(msg.e);
        if (!e) { send(ws, { t: 'error', error: 'Unknown emote' }); return; }
        if (!client.emoteLimit()) return;
        peer.e = e.loop ? e.id : null;
        broadcast({ t: 'emote', id: peer.id, e: e.id }, peer.id);
        return;
      }
      case 'chat': {
        const text = cleanText(msg.text, 300);
        if (!text) return;
        if (!client.chatLimit()) { send(ws, { t: 'error', error: 'You are sending messages too fast' }); return; }
        broadcast({ t: 'chat', id: peer.id, name: peer.name, text, ts: Date.now() });
        return;
      }
      case 'setMap': {
        let url = null;
        if (msg.url !== null && msg.url !== undefined && msg.url !== '') {
          url = sanitizeUploadUrl(msg.url, ['maps']);
          if (!url || !assetExists(url)) { send(ws, { t: 'error', error: 'Invalid map url' }); return; }
        }
        map = url;
        saveState();
        broadcast({ t: 'map', url, by: peer.name });
        systemChat(url ? `${peer.name} changed the map` : `${peer.name} switched back to the default map`);
        console.log(`[room] map -> ${url ?? 'default'} by ${peer.name}`);
        return;
      }
      case 'signal': {
        if (typeof msg.to !== 'string' || msg.to === peer.id) return;
        const target = clients.get(msg.to);
        if (!target || msg.data === undefined || msg.data === null || typeof msg.data !== 'object') return;
        send(target.ws, { t: 'signal', from: peer.id, data: msg.data });
        return;
      }
      case 'mg': {
        minigames.handle(client, msg);
        return;
      }
      case 'ping': {
        send(ws, { t: 'pong', ts: finite(msg.ts) ? msg.ts : Date.now() });
        return;
      }
      case 'hello':
        return; // already joined
      default:
        send(ws, { t: 'error', error: `Unknown message type` });
    }
  }

  wss.on('connection', (ws, req) => {
    const ip = req.socket.remoteAddress;
    let client = null;
    ws.isAlive = true;
    pending.add(ws);
    ws.on('pong', () => { ws.isAlive = true; });

    // Must say hello within 20 s.
    const helloTimer = setTimeout(() => { if (!client) ws.close(4000, 'hello timeout'); }, 20000);
    const preLimit = bucket(5, 10);

    ws.on('message', (data, isBinary) => {
      ws.isAlive = true;
      if (isBinary) return;
      let msg;
      try { msg = JSON.parse(data.toString('utf8')); } catch { send(ws, { t: 'error', error: 'Invalid JSON' }); return; }
      if (!msg || typeof msg !== 'object' || Array.isArray(msg) || typeof msg.t !== 'string') return;

      if (!client) {
        if (!preLimit()) return;
        if (msg.t === 'ping') { send(ws, { t: 'pong', ts: finite(msg.ts) ? msg.ts : Date.now() }); return; }
        if (msg.t !== 'hello') { send(ws, { t: 'error', error: 'Send hello first' }); return; }
        client = handleHello(ws, msg, ip);
        if (client) clearTimeout(helloTimer);
        return;
      }
      if (!client.limit()) return; // silently drop floods
      try { handleMessage(client, msg); } catch (e) { console.error('[room] handler error', e); }
    });

    ws.on('close', () => {
      clearTimeout(helloTimer);
      pending.delete(ws);
      if (client && clients.get(client.peer.id) === client) {
        clients.delete(client.peer.id);
        minigames.onLeave(client.peer.id);
        broadcast({ t: 'leave', id: client.peer.id });
        systemChat(`${client.peer.name} left`);
        console.log(`[room] - ${client.peer.name} (${client.peer.id}) — ${clients.size} online`);
      }
    });
    ws.on('error', () => { /* close follows */ });
  });

  // Heartbeat: drop sockets that stop answering pings (sleeping laptops, dropped Wi-Fi...).
  const hb = setInterval(() => {
    for (const ws of wss.clients) {
      if (!ws.isAlive) { ws.terminate(); continue; }
      ws.isAlive = false;
      try { ws.ping(); } catch { /* ignore */ }
    }
  }, heartbeatMs);
  hb.unref();

  function handleUpgrade(req, socket, head) {
    let pathname = '';
    try { pathname = new URL(req.url, 'http://x').pathname; } catch { /* bad url */ }
    if (pathname !== '/ws') { socket.destroy(); return; }
    wss.handleUpgrade(req, socket, head, (ws) => wss.emit('connection', ws, req));
  }

  function close() {
    clearInterval(hb);
    saveState();
    for (const ws of wss.clients) ws.close(1001, 'server shutting down');
    wss.close();
  }

  return { handleUpgrade, close, get playerCount() { return clients.size; }, get map() { return map; } };
}
