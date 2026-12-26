// minigames.js — host side of the minigame platform (see docs/MINIGAMES.md, docs/dev/SPEC-ROUND2.md).
//
// Minigames are separate web pages that run in a sandboxed iframe (sandbox="allow-scripts", no
// allow-same-origin), so they cannot touch the main game, its cookies, storage or microphone. They talk
// to this manager only through postMessage, and this manager talks to the server with {t:'mg'} messages.
// All text from minigames or other players is shown with textContent only.
import { FirstPerson } from './mgfirst.js';
import * as THREE from 'three';
import { Effects, Sound, ScreenFX, ColliderSet, partsGroup, base, TEXTURES, PART_SHAPES, FX_KINDS, SOUND_NAMES, MUSIC_NAMES } from './mgfx.js';
import { buildFigure, POSES, WEAPONS } from './mgfigures.js';

const SHAPES = new Set(['box', 'sphere', 'cylinder', 'cone', 'ring', 'text', 'humanoid', 'parts']);
const MAX_OBJECTS = 1200;
const MAX_BUILD = 6000, MAX_BUILD_TOTAL = 12000, MAX_PARTS = 80;
const ANIMS = new Set(['roll', 'slash', 'stab', 'block', 'aim', 'recoil', 'reload', 'drink', 'hit', 'downed', 'die', 'cheer']);
const SLASHES = new Set(['right', 'left', 'overhead', 'thrust', 'spin']);
const HEX = /^#([0-9a-f]{3}|[0-9a-f]{6})$/i;
const TEX = new Set(TEXTURES);
const WEATHER = new Set(['snow', 'rain', 'ash', 'ember', 'leaf', 'spore']);
const MSG_MAX = 8 * 1024;
const HTML_MAX = 2 * 1024 * 1024;
const TICK_HZ = 10;
const _hu = { pose: 'idle', speed: 0, t: 0, dt: 0 };
const _yAxis = new THREE.Vector3(0, 1, 0);
const _v1 = new THREE.Vector3();
const _m1 = new THREE.Matrix4();
const _m2 = new THREE.Matrix4();
const _q1 = new THREE.Quaternion();
const _e1 = new THREE.Euler();
const _s1 = new THREE.Vector3(1, 1, 1);
const DEFAULT_PANEL = { visible: true, width: 420, height: 480, position: 'right' };
const PROXY_MAT = new THREE.MeshBasicMaterial();
const LIMIT = 10000;
const VISUAL = ['shape', 'size', 'color', 'opacity', 'label', 'text', 'glow', 'parts', 'gear', 'solid'];

const finite = (n) => typeof n === 'number' && Number.isFinite(n);
const clamp = (v, a, b) => Math.max(a, Math.min(b, v));
const r2 = (n) => Math.round(n * 100) / 100;
const r3 = (n) => Math.round(n * 1000) / 1000;

function el(tag, cls, text) {
  const e = document.createElement(tag);
  if (cls) e.className = cls;
  if (text != null) e.textContent = String(text);
  return e;
}
function button(text, cls, title, onClick) {
  const b = el('button', 'btn ' + (cls || ''), text);
  b.type = 'button';
  if (title) b.title = title;
  if (onClick) b.addEventListener('click', onClick);
  return b;
}
function cleanStr(s, max) {
  if (s == null) return '';
  // eslint-disable-next-line no-control-regex
  return String(s).replace(/[\u0000-\u001f\u007f-\u009f\u202a-\u202e\u2066-\u2069]/g, ' ').trim().slice(0, max);
}
function escAttr(s) {
  return String(s).replace(/&/g, '&amp;').replace(/"/g, '&quot;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
}
function bucket(rate, burst) {
  let tokens = burst, last = performance.now();
  return () => {
    const now = performance.now();
    tokens = Math.min(burst, tokens + ((now - last) / 1000) * rate);
    last = now;
    if (tokens < 1) return false;
    tokens -= 1;
    return true;
  };
}
function isTyping() {
  const a = document.activeElement;
  return !!a && (a.tagName === 'INPUT' || a.tagName === 'TEXTAREA' || a.tagName === 'SELECT' || a.isContentEditable);
}

/** Client-side check of a minigame URL (the server checks again). Returns the cleaned URL or null. */
export function checkMinigameUrl(u) {
  if (typeof u !== 'string') return null;
  u = u.trim();
  if (!u || u.length > 500) return null;
  if (u.startsWith('/minigames/') && !u.split('/').includes('..')) return u;
  try {
    const url = new URL(u);
    if ((url.protocol === 'http:' || url.protocol === 'https:') && !url.username && !url.password) return url.href;
  } catch { /* not a URL */ }
  return null;
}

export function describeSource(url) {
  if (typeof url !== 'string') return '';
  if (url.startsWith('/')) return 'this server';
  try { return new URL(url).hostname; } catch { return ''; }
}

// ---------- 3D helpers ----------
const unitGeo = {};
function geometryFor(shape) {
  if (unitGeo[shape]) return unitGeo[shape];
  let g;
  switch (shape) {
    case 'sphere': g = new THREE.SphereGeometry(0.5, 24, 16); break;
    case 'cylinder': g = new THREE.CylinderGeometry(0.5, 0.5, 1, 24); break;
    case 'cone': g = new THREE.ConeGeometry(0.5, 1, 24); break;
    case 'ring': g = new THREE.TorusGeometry(0.45, 0.05, 12, 48); g.rotateX(-Math.PI / 2); break;
    default: g = new THREE.BoxGeometry(1, 1, 1);
  }
  unitGeo[shape] = g;
  return g;
}

function textSprite(text, { height = 0.35, color = '#ffffff', background = 'rgba(10,14,26,0.72)' } = {}) {
  const fontPx = 48, pad = 16;
  const canvas = document.createElement('canvas');
  const ctx = canvas.getContext('2d');
  const font = `600 ${fontPx}px system-ui, -apple-system, Segoe UI, Roboto, sans-serif`;
  ctx.font = font;
  const lines = String(text).split('\n').slice(0, 6);
  const w = Math.min(2048, Math.ceil(Math.max(...lines.map((l) => ctx.measureText(l).width), 10)) + pad * 2);
  const h = lines.length * (fontPx + 8) + pad * 2 - 8;
  canvas.width = w; canvas.height = h;
  ctx.font = font;
  if (background) {
    ctx.fillStyle = background;
    const rr = 18;
    ctx.beginPath();
    ctx.roundRect ? ctx.roundRect(0, 0, w, h, rr) : ctx.rect(0, 0, w, h);
    ctx.fill();
  }
  ctx.fillStyle = color;
  ctx.textAlign = 'center';
  ctx.textBaseline = 'top';
  lines.forEach((l, i) => ctx.fillText(l, w / 2, pad + i * (fontPx + 8)));
  const tex = new THREE.CanvasTexture(canvas);
  tex.colorSpace = THREE.SRGBColorSpace;
  tex.anisotropy = 4;
  const mat = new THREE.SpriteMaterial({ map: tex, transparent: true, depthWrite: false });
  const s = new THREE.Sprite(mat);
  s.scale.set(height * (w / h), height, 1);
  return s;
}

function cleanProps(p, base = {}) {
  const o = { ...base };
  if (!p || typeof p !== 'object') return o;
  if ('shape' in p) o.shape = SHAPES.has(p.shape) ? p.shape : 'box';
  if ('p' in p && Array.isArray(p.p) && p.p.length === 3 && p.p.every(finite)) o.p = p.p.map((v) => clamp(v, -LIMIT, LIMIT));
  if ('size' in p) {
    if (finite(p.size)) o.size = clamp(p.size, 0.01, 200);
    else if (Array.isArray(p.size) && p.size.length === 3 && p.size.every(finite)) o.size = p.size.map((v) => clamp(v, 0.01, 200));
  }
  if ('color' in p) o.color = typeof p.color === 'string' && /^#([0-9a-f]{3}|[0-9a-f]{6})$/i.test(p.color.trim()) ? p.color.trim() : '#ffffff';
  if ('opacity' in p) o.opacity = finite(p.opacity) ? clamp(p.opacity, 0, 1) : 1;
  if ('label' in p) o.label = p.label == null ? '' : cleanStr(p.label, 60);
  if ('text' in p) o.text = p.text == null ? '' : cleanStr(String(p.text).replace(/\r/g, ''), 200);
  if ('spin' in p) o.spin = finite(p.spin) ? clamp(p.spin, -50, 50) : 0;
  if ('bob' in p) o.bob = !!p.bob;
  if ('glow' in p) o.glow = !!p.glow;
  if ('parts' in p) o.parts = Array.isArray(p.parts) ? p.parts.slice(0, MAX_PARTS).map(cleanItem).filter((x) => x && x.shape !== 'fire' && x.shape !== 'light') : [];
  if ('r' in p) o.r = finite(p.r) ? p.r : 0;
  if ('visible' in p) o.visible = p.visible !== false;
  // v2 props
  const vec3 = (v, lim) => Array.isArray(v) && v.length === 3 && v.every(finite) ? v.map((x) => clamp(x, -lim, lim)) : null;
  if ('rot' in p) o.rot = vec3(p.rot, 100);
  if ('dir' in p) { const d = vec3(p.dir, 1e6); o.dir = d && Math.hypot(...d) > 1e-6 ? d : null; }
  if ('vel' in p) o.vel = vec3(p.vel, 500);
  if ('smooth' in p) o.smooth = !!p.smooth;
  if ('solid' in p) o.solid = !!p.solid;
  if ('pose' in p) o.pose = POSES.has(p.pose) ? p.pose : 'idle';
  if ('flash' in p) o.flash = finite(p.flash) ? p.flash : 0;
  if ('gear' in p) {
    const g = p.gear && typeof p.gear === 'object' ? p.gear : {};
    const col = (c, d) => typeof c === 'string' && /^#([0-9a-f]{3}|[0-9a-f]{6})$/i.test(c.trim()) ? c.trim() : d;
    o.gear = {
      weapon: WEAPONS.has(g.weapon) ? g.weapon : 'none', shield: !!g.shield,
      helmet: ['full', 'horned', 'hood'].includes(g.helmet) ? g.helmet : !!g.helmet, crown: !!g.crown, fat: !!g.fat,
      cape: g.cape ? col(g.cape, '#7a1d1d') : null, skin: col(g.skin, null), metal: col(g.metal, '#9aa3ad'),
      shieldColor: col(g.shieldColor, null), eyes: g.eyes ? col(g.eyes, null) : null,
      body: ['zombie', 'skeleton', 'beast', 'dragon'].includes(g.body) ? g.body : 'human',
      bulk: finite(g.bulk) ? Math.round(clamp(g.bulk, 0.5, 2.2) * 20) / 20 : 1,
      armor: !!g.armor, ragged: !!g.ragged, spikes: !!g.spikes, horns: !!g.horns, hunch: !!g.hunch,
      wings: g.wings ? col(g.wings, '#3a1420') : null, glow: g.glow ? col(g.glow, null) : null, offhand: g.offhand === 'wine' ? 'wine' : null, trim: g.trim ? col(g.trim, null) : null,
    };
  }
  return o;
}

// ---------- v3: sanitizing (everything from a minigame page is untrusted) ----------
const hex = (c, d) => (typeof c === 'string' && HEX.test(c.trim()) ? c.trim() : d);
const num = (v, a, b, d) => (finite(v) ? clamp(v, a, b) : d);
const vecN = (v, lim) => (Array.isArray(v) && v.length === 3 && finite(v[0]) && finite(v[1]) && finite(v[2]) ? [clamp(v[0], -lim, lim), clamp(v[1], -lim, lim), clamp(v[2], -lim, lim)] : null);
/** One piece of world.build or of a 'parts' object. Returns null if it is unusable. */
function cleanItem(it) {
  if (!it || typeof it !== 'object') return null;
  const p = vecN(it.p || [0, 0, 0], LIMIT);
  if (!p) return null;
  if (it.shape === 'fire') return { shape: 'fire', p, size: num(it.size, 0.1, 8, 1), color: hex(it.color, '#ffb347'), light: it.light !== false };
  if (it.shape === 'light') return { shape: 'light', p, color: hex(it.color, '#ffd9a0'), intensity: num(it.intensity, 0, 200, 20), dist: num(it.dist, 1, 60, 14) };
  const size = finite(it.size) ? [it.size, it.size, it.size] : vecN(it.size || [1, 1, 1], 500);
  if (!size) return null;
  const o = { shape: PART_SHAPES.has(it.shape) ? it.shape : 'box', p, size: size.map((v) => Math.max(0.005, Math.abs(v))), color: hex(it.color, '#ffffff') };
  const rot = it.rot ? vecN(it.rot, 100) : finite(it.r) && it.r ? [0, it.r, 0] : null;
  if (rot && (rot[0] || rot[1] || rot[2])) o.rot = rot;
  if (TEX.has(it.tex)) o.tex = it.tex;
  if (it.solid) o.solid = true;
  if (it.hide) o.hide = true;
  if (it.glow) o.glow = true;
  if (it.metal) o.metal = true;
  if (finite(it.opacity) && it.opacity < 1) o.opacity = Math.round(clamp(it.opacity, 0.05, 1) * 20) / 20;
  return o;
}
function cleanFx(o) {
  if (!o || typeof o !== 'object') return {};
  const out = {};
  for (const [k, lim] of [['p', LIMIT], ['to', LIMIT], ['dir', 50]]) { const v = o[k] ? vecN(o[k], lim) : null; if (v) out[k] = v; }
  if (o.color) { const c = hex(o.color, null); if (c) out.color = c; }
  for (const [k, a, b] of [['scale', 0.05, 12], ['count', 0, 8], ['radius', 0, 40], ['r', 0, 80], ['dur', 0.05, 12], ['speed', 2, 400], ['amount', 0, 2]]) if (finite(o[k])) out[k] = clamp(o[k], a, b);
  if (o.glow) out.glow = true;
  if (o.hit === 'wall' || o.hit === 'flesh') out.hit = o.hit;
  if (o.text != null) out.text = cleanStr(o.text, 12);
  return out;
}
function cleanEnv(e) {
  if (!e || typeof e !== 'object') return null;
  const o = {};
  if (Array.isArray(e.sky)) o.sky = [0, 1, 2].map((i) => hex(e.sky[i], '#8fb4d8'));
  if (e.glow) o.glow = hex(e.glow, undefined);
  o.stars = num(e.stars, 0, 1, 0);
  if (Array.isArray(e.fog)) o.fog = [hex(e.fog[0], '#8fb4d8'), num(e.fog[1], 0, 1000, 40), num(e.fog[2], 1, 2000, 170)];
  if (e.sun && typeof e.sun === 'object') o.sun = { color: hex(e.sun.color, '#fff2dc'), intensity: num(e.sun.intensity, 0, 8, 2), dir: vecN(e.sun.dir, 1000) || [22, 40, 14] };
  if (e.ambient && typeof e.ambient === 'object') o.ambient = { sky: hex(e.ambient.sky, '#dcefff'), ground: hex(e.ambient.ground, '#7a6a55'), intensity: num(e.ambient.intensity, 0, 6, 1) };
  o.exposure = num(e.exposure, 0.2, 3, 1);
  o.weather = WEATHER.has(e.weather) ? e.weather : null;
  return o;
}

function sizeVec(size, fallback = 1) {
  if (Array.isArray(size)) return size;
  const s = finite(size) ? size : fallback;
  return [s, s, s];
}

export class Minigames {
  /**
   * @param {object} o
   *  scene, net, ui, world, camera, canvas (optional: focus target when the panel hides)
   *  getMe() -> {id, name, color, p:[x,y,z], r, object3D?}
   *  getPlayers() -> [{id, name, color, p, r, object3D?}]  (everyone in the room, including me)
   *  teleport(p, yaw)
   */
  constructor({ scene, net, ui, world, camera, canvas = null, getMe, getPlayers, teleport, movement = null, respawn = null, avatarOf = null, setCameraMode = null }) {
    Object.assign(this, { scene, net, ui, world, camera, canvas, getMe, getPlayers, teleportFn: teleport, movement, respawnFn: respawn, avatarOf, setCameraMode });
    this.sound = new Sound(camera);
    this.screen = new ScreenFX();
    this.fx = null;          // created when a game uses it
    this.first = new FirstPerson();
    this.sessions = [];
    this.known = new Set();
    this.cur = null;          // current session context
    this.sdkSource = null;
    this.tickAcc = 0;
    this.time = 0;
    this.root = new THREE.Group();
    this.root.name = 'minigames';
    scene.add(this.root);
    this._buildDom();
    this._onMessage = (ev) => this._fromFrame(ev);
    window.addEventListener('message', this._onMessage);
    this._onKey = (e) => this._forwardKey(e);
    window.addEventListener('keydown', this._onKey);
    window.addEventListener('keyup', this._onKey);
    // v2: forward left/right mouse buttons on the 3D view as keys 'Mouse0' / 'Mouse2'.
    if (canvas) {
      const fwd = (e) => {
        if (e.button !== 0 && e.button !== 2) return;
        this._forwardKey({ code: 'Mouse' + e.button, key: '', type: e.type === 'mousedown' ? 'keydown' : 'keyup', repeat: false });
      };
      canvas.addEventListener('mousedown', fwd);
      window.addEventListener('mouseup', fwd);
    }
    window.addEventListener('resize', () => this._applyPanel());
    // Debug handle (window.hangout is created at the end of main.js).
    setTimeout(() => { if (window.hangout) window.hangout.minigames = this; }, 0);
  }

  // ================= server messages =================
  handle(msg) {
    if (!msg || msg.t !== 'mg') return;
    switch (msg.a) {
      case 'sessions': this.setSessions(msg.sessions, false); break;
      case 'joined': this._joined(msg); break;
      case 'left': if (this.cur && this.cur.sid === msg.sid) this._teardown(); break;
      case 'players': {
        const c = this.cur;
        if (!c || c.sid !== msg.sid) return;
        c.players = Array.isArray(msg.players) ? msg.players : [];
        const isHost = msg.host === this._myId();
        this._post({ type: 'players', players: c.players });
        if (isHost !== c.isHost) {
          c.isHost = isHost;
          this._post({ type: 'host', isHost });
          if (isHost) this.ui.toast(`You are now the host of ${c.session.title}`, 'info', 2500);
        }
        this._renderHud();
        break;
      }
      case 'msg':
        if (this.cur && this.cur.sid === msg.sid) this._post({ type: 'message', data: msg.data, from: msg.from });
        break;
      case 'state': {
        const c = this.cur;
        if (!c || c.sid !== msg.sid) return;
        if (msg.value === null || msg.value === undefined) delete c.state[msg.key];
        else c.state[msg.key] = msg.value;
        this._post({ type: 'state', key: msg.key, value: msg.value ?? null, from: msg.from });
        break;
      }
      case 'ended': {
        if (this.cur && this.cur.sid === msg.sid) {
          const title = this.cur.session.title;
          this._post({ type: 'end' });
          const c = this.cur;
          setTimeout(() => { if (this.cur === c) this._teardown(); }, 150);
          this.ui.toast(`${title} ended`, 'info', 3000);
        }
        this._dropInvite(msg.sid);
        break;
      }
      case 'error':
        this.ui.toast(cleanStr(msg.error || 'Minigame error', 200), 'warn');
        break;
      default: break;
    }
  }

  /** Sessions list from welcome (initial = true: no invites) or from a sessions broadcast. */
  setSessions(list, initial = false) {
    this.sessions = Array.isArray(list) ? list.filter((s) => s && typeof s.id === 'string') : [];
    const ids = new Set(this.sessions.map((s) => s.id));
    const myId = this._myId();
    for (const s of this.sessions) {
      if (this.known.has(s.id)) continue;
      this.known.add(s.id);
      const mine = s.startedBy?.id === myId || (Array.isArray(s.players) && s.players.includes(myId));
      if (!initial && !mine) this._invite(s);
    }
    for (const id of [...this.known]) if (!ids.has(id)) { this.known.delete(id); this._dropInvite(id); }
    if (this.cur && !ids.has(this.cur.sid) && !initial) this._teardown();
    this._renderSessions();
    this._renderHud();
  }

  /** Call when the connection drops: the server forgets sessions of disconnected players. */
  reset() {
    if (this.cur) this._teardown();
    this.sessions = [];
    this.known.clear();
    for (const id of [...this.invites.keys()]) this._dropInvite(id);
    this._renderSessions();
  }

  // ================= actions =================
  start(url, title) {
    const u = checkMinigameUrl(url);
    if (!u) { this.ui.toast('That is not a valid minigame link (it must start with https:// or http://)', 'warn'); return false; }
    if (!this.net.send({ t: 'mg', a: 'start', url: u, title: cleanStr(title || '', 60) })) { this.ui.toast('Not connected', 'warn'); return false; }
    this.toggleMenu(false);
    return true;
  }
  join(sid) {
    if (this.cur && this.cur.sid === sid) { this._setPanelVisible(true); return; }
    if (!this.net.send({ t: 'mg', a: 'join', sid })) this.ui.toast('Not connected', 'warn');
    this._dropInvite(sid);
  }
  leave() {
    const c = this.cur;
    if (!c) return;
    this.net.send({ t: 'mg', a: 'leave', sid: c.sid });
    this._teardown();
  }

  // ================= per frame =================
  update(dt) {
    this.time += dt;
    const c = this.cur;
    if (!c) return;
    this.camera.updateMatrixWorld();
    if (this.fx) { this.fx.viewH = this.canvas?.height || 700; this.fx.update(dt); }
    this.screen.update(dt);
    this.first.update(dt, this.getMe()?.p);
    let players = null;
    if (c.solids.size && this.world.collisionMeshes !== c.solidRef) {
      // The map was (re)loaded and replaced the collision list: put our solid objects back in.
      const arr = this.world.collisionMeshes;
      if (Array.isArray(arr)) { for (const m of c.solids) if (!arr.includes(m)) arr.push(m); }
      c.solidRef = arr;
    }
    if (c.objects.size) {
      const t = this.time;
      for (const o of c.objects.values()) {
        const pr = o.props;
        if (pr.vel && !o.attach) {
          o.holder.position.x += pr.vel[0] * dt; o.holder.position.y += pr.vel[1] * dt; o.holder.position.z += pr.vel[2] * dt;
          if (pr.p) { pr.p[0] = o.holder.position.x; pr.p[1] = o.holder.position.y; pr.p[2] = o.holder.position.z; }
        } else if (o.target && !o.attach) {
          const before = _v1.copy(o.holder.position);
          o.holder.position.lerp(o.target, 1 - Math.exp(-10 * dt));
          o.speed = before.distanceTo(o.holder.position) / Math.max(dt, 1e-4);
        }
        if (o.mesh) {
          if (pr.spin) o.mesh.rotation.y += pr.spin * dt;
          o.mesh.position.y = pr.bob ? Math.sin(t * 2.2 + o.phase) * 0.15 : 0;
        }
        if (o.hum) {
          if ((pr.flash || 0) !== o.lastFlash) { o.lastFlash = pr.flash || 0; o.hum.hit(t); }
          if (o.yawTarget != null) {
            let d = o.yawTarget - o.holder.rotation.y; d = Math.atan2(Math.sin(d), Math.cos(d));
            o.holder.rotation.y += d * (1 - Math.exp(-12 * dt));
          }
          if (o.holder.visible) {
            _hu.pose = pr.pose || 'idle'; _hu.speed = o.target ? (o.speed || 0) : 0; _hu.t = t; _hu.dt = dt;
            o.hum.update(_hu);
          }
        }
        if (o.attach) {
          players = players || this._players();
          const pl = players.find((p) => p.id === o.attach.playerId);
          if (!pl) { o.holder.visible = false; continue; }
          o.holder.visible = pr.visible !== false;
          if (o.attach.fp && pl.object3D && !pl.object3D.visible && o.attach.playerId === this._myId()) {
            // first person: hold it in front of the camera
            this.first.place(o, o.attach.fp, o.attach.hand, this.camera, dt, _m2).decompose(o.holder.position, o.holder.quaternion, o.holder.scale);
            o.handMode = true;
            continue;
          }
          if (o.attach.hand) {
            let hand = null;
            try { hand = this.avatarOf?.(o.attach.playerId)?.getHand(o.attach.hand) || null; } catch { hand = null; }
            if (hand) {
              hand.updateWorldMatrix(true, false);
              const ho = o.attach.handOffset, hr = o.attach.handRot;
              _q1.setFromEuler(_e1.set(hr[0], hr[1], hr[2], 'YXZ'));
              _m1.compose(_v1.set(ho[0], ho[1], ho[2]), _q1, _s1);
              _m2.multiplyMatrices(hand.matrixWorld, _m1);
              _m2.decompose(o.holder.position, o.holder.quaternion, o.holder.scale);
              o.handMode = true;
              if (pl.object3D && !pl.object3D.visible) o.holder.visible = false;
              continue;
            }
          }
          if (o.handMode) { o.handMode = false; o.holder.quaternion.identity(); o.holder.scale.set(1, 1, 1); }
          const src = pl.object3D ? pl.object3D.position : null;
          const yaw = pl.object3D ? pl.object3D.rotation.y : (+pl.r || 0);
          if (src) o.holder.position.set(src.x, src.y + o.attach.offsetY, src.z);
          else o.holder.position.set(pl.p[0], pl.p[1] + o.attach.offsetY, pl.p[2]);
          if (o.attach.offset) {
            _v1.set(o.attach.offset[0], o.attach.offset[1], o.attach.offset[2]).applyAxisAngle(_yAxis, o.attach.followYaw ? yaw : 0);
            o.holder.position.add(_v1);
          }
          if (o.attach.followYaw) o.holder.rotation.y = yaw + (pr.r || 0);
        }
      }
    }
    this.tickAcc += dt;
    const tickHz = c.tickHz || TICK_HZ;
    if (this.tickAcc >= 1 / tickHz && c.ready) {
      this.tickAcc %= 1 / tickHz;
      players = players || this._players();
      const me = this.getMe();
      this._post({
        type: 'tick',
        me: me ? { p: me.p, r: me.r } : null,
        players: players.map((p) => ({ id: p.id, name: p.name, p: p.p, r: p.r })),
        cam: this._cam(),
      });
    }
  }

  _cam() {
    this.camera.updateMatrixWorld();
    const p = this.camera.getWorldPosition(_v1), out = { p: [r3(p.x), r3(p.y), r3(p.z)], d: null };
    const d = this.camera.getWorldDirection(_v1);
    out.d = [d.x, d.y, d.z];
    return out;
  }
  _fx() { if (!this.fx) this.fx = new Effects({ root: this.root, camera: this.camera, world: this.world }); return this.fx; }
  /** Emotes are fine in games that play in the 3D world; not while a page like Tic-Tac-Toe covers the view (game.setEmotes decides). */
  get emotesAllowed() { const c = this.cur; return !c || (c.emotes ?? true) && !(c.panel.visible && c.iframe && (c.panel.position === 'center' || !c.ready)); }
  /** The own player jumped again in the air: a puff under the feet. */
  airJump(p) { if (!this.cur) return; this._fx().play('dust', { p, count: 0.9, scale: 0.8 }); this._fx().play('ring', { p, r: 1.1, dur: 0.28, color: '#e8f4ff' }); this.sound.play('swing', { p, vol: 0.5, rate: 1.5 }); }
  /** Session a player is in, or null. */
  sessionOf(id) { return this.sessions.find((s) => Array.isArray(s.players) && s.players.includes(id)) || null; }
  /** Camera shake for main.js: 0..1.2 */
  get shake() { return this.fx ? this.fx.shake : 0; }
  _players() {
    try { return (this.getPlayers() || []).filter((p) => p && p.id != null && Array.isArray(p.p)); } catch { return []; }
  }
  _myId() { try { return this.getMe()?.id ?? null; } catch { return null; } }

  // ================= session lifecycle =================
  async _joined(msg) {
    if (this.cur && this.cur.sid !== msg.sid) this._teardown();
    if (this.cur && this.cur.sid === msg.sid) {
      // Snapshot resent: refresh our copy and re-init the page.
      Object.assign(this.cur, { state: msg.state || {}, players: msg.players || [], isHost: msg.session?.host === this._myId() });
      this._sendInit();
      return;
    }
    const session = msg.session || {};
    const c = {
      sid: msg.sid,
      session: { id: msg.sid, title: cleanStr(session.title, 60) || 'Minigame', url: session.url, startedBy: session.startedBy || null },
      players: Array.isArray(msg.players) ? msg.players : [],
      state: msg.state && typeof msg.state === 'object' ? msg.state : {},
      isHost: session.host === this._myId(),
      objects: new Map(),
      panel: { ...DEFAULT_PANEL },
      ready: false,
      iframe: null,
      limits: { toast: bucket(2, 4), teleport: bucket(10, 20), send: bucket(60, 150), world: bucket(500, 1000), dash: bucket(4, 4), anim: bucket(120, 240), fx: bucket(500, 1000), sound: bucket(60, 90) },
      builds: new Map(), buildCount: 0,
      solids: new Set(), solidRef: null, tickHz: TICK_HZ, teleported: false,
    };
    this.cur = c;
    this._dropInvite(msg.sid);
    this._renderSessions();
    this._renderHud();
    let html;
    try {
      html = await this._buildSrcdoc(c.session.url);
    } catch (err) {
      if (this.cur !== c) return;
      console.warn('[minigames] load failed', err);
      this.ui.toast(`Could not load ${c.session.title}: ${err.message}`, 'error', 9000);
      this.leave();
      return;
    }
    if (this.cur !== c) return;
    const iframe = document.createElement('iframe');
    iframe.setAttribute('sandbox', 'allow-scripts');
    iframe.setAttribute('referrerpolicy', 'no-referrer');
    iframe.setAttribute('allow', "microphone 'none'; camera 'none'; geolocation 'none'; display-capture 'none'");
    iframe.title = c.session.title;
    iframe.className = 'mg-frame';
    iframe.srcdoc = html;
    c.iframe = iframe;
    this.dom.frameWrap.replaceChildren(iframe);
    this.dom.panelTitle.textContent = c.session.title;
    this._applyPanel();
  }

  async _buildSrcdoc(url) {
    if (!this.sdkSource) {
      const r = await fetch('/minigame-sdk.js', { cache: 'no-cache' });
      if (!r.ok) throw new Error('the minigame SDK is missing on this server');
      this.sdkSource = await r.text();
    }
    const abs = new URL(url, location.href).href;
    let res;
    try {
      res = await fetch(abs, { cache: 'no-cache', credentials: 'omit', redirect: 'follow' });
    } catch {
      throw new Error(url.startsWith('/') ? 'network error' : 'the site did not allow it (CORS) or is offline');
    }
    if (!res.ok) throw new Error(`HTTP ${res.status}`);
    const text = await res.text();
    if (text.length > HTML_MAX) throw new Error('the page is too big');
    const base = res.url || abs;
    const inject = `<meta charset="utf-8"><base href="${escAttr(base)}"><script>${this.sdkSource.replace(/<\/(script)/gi, '<\\/$1')}</script>`;
    const head = /<head(\s[^>]*)?>/i.exec(text);
    if (head) return text.slice(0, head.index + head[0].length) + inject + text.slice(head.index + head[0].length);
    const html = /<html(\s[^>]*)?>/i.exec(text);
    if (html) return text.slice(0, html.index + html[0].length) + '<head>' + inject + '</head>' + text.slice(html.index + html[0].length);
    return '<!DOCTYPE html><head>' + inject + '</head>' + text;
  }

  _teardown() {
    const c = this.cur;
    if (!c) return;
    this.cur = null; this._tearing = c;
    for (const id of [...c.objects.keys()]) this._removeObj(c, id);
    for (const id of [...c.builds.keys()]) this._removeBuild(c, id);
    try { this.movement?.reset(); } catch { /* ignore */ }
    try { this.setCameraMode?.(null); this.world.setEnvironment?.(null); } catch (err) { console.warn(err); }
    if (this.fx) { this.fx.dispose(); this.fx = null; }
    this.sound.stop(); this.screen.reset(); this.first.reset(); this._hudKey = null;
    for (const pl of this._players()) { try { const av = this.avatarOf?.(pl.id); for (const n of ['block', 'aim', 'downed', 'die']) av?.playAnim(n, { on: false }); av?.setOutfit?.(null); } catch { /* ignore */ } }
    this._hud(null);
    this._tearing = null;
    if (c.teleported) { try { this.respawnFn?.(); } catch (err) { console.warn(err); } }
    if (c.iframe) { c.iframe.srcdoc = ''; c.iframe.remove(); }
    this.dom.frameWrap.replaceChildren();
    this.dom.panel.classList.add('hidden');
    document.body.classList.remove('mg-playing');
    this._scoreRows = null;
    this._renderSessions();
    this._renderHud();
    this._focusGame();
  }

  _post(msg) {
    const c = this.cur;
    if (!c || !c.iframe || !c.iframe.contentWindow) return;
    if (!c.ready && msg.type !== 'init' && msg.type !== 'reply') return;
    try { c.iframe.contentWindow.postMessage({ __hangout: 1, ...msg }, '*'); } catch (err) { console.warn('[minigames] post failed', err); }
  }

  _sendInit() {
    const c = this.cur;
    if (!c) return;
    const me = this.getMe() || {};
    c.ready = true;
    this._post({
      type: 'init',
      me: { id: me.id, name: me.name, color: me.color },
      session: { ...c.session },
      isHost: c.isHost,
      players: c.players,
      state: c.state,
    });
  }

  // ================= messages from the minigame iframe =================
  _fromFrame(ev) {
    const c = this.cur;
    if (!c || !c.iframe || ev.source !== c.iframe.contentWindow) return;
    const m = ev.data;
    if (!m || typeof m !== 'object' || m.__hangout !== 1 || typeof m.type !== 'string') return;
    try { this._frameMsg(c, m); } catch (err) { console.warn('[minigames] bad message from minigame', err); }
  }

  _frameMsg(c, m) {
    const sid = c.sid;
    switch (m.type) {
      case 'hello': this._sendInit(); return;
      case 'send': {
        if (!c.limits.send()) return;
        let size = 0;
        try { size = JSON.stringify(m.data ?? null).length; } catch { return; }
        if (size > MSG_MAX) { console.warn('[minigames] game.send: message over 8 KB dropped'); return; }
        this.net.send({ t: 'mg', a: 'msg', sid, data: m.data ?? null });
        return;
      }
      case 'setState':
        if (typeof m.key !== 'string' || !m.key) return;
        this.net.send({ t: 'mg', a: 'state', sid, key: m.key.slice(0, 100), value: m.value ?? null });
        return;
      case 'world.add': case 'world.update': case 'world.remove': case 'world.clear': case 'world.attach':
        if (!c.limits.world()) return;
        this._world(c, m);
        return;
      case 'world.build': if (c.limits.world()) this._build(c, m); return;
      case 'env': {
        const e = cleanEnv(m.spec);
        try { this.world.setEnvironment?.(e); } catch (err) { console.warn(err); }
        this._fx().weather = e ? e.weather : null;
        return;
      }
      case 'fx':
        if (!Array.isArray(m.list)) return;
        for (const it of m.list.slice(0, 120)) {
          if (!Array.isArray(it) || !FX_KINDS.has(it[0]) || !c.limits.fx()) continue;
          this._fx().play(it[0], cleanFx(it[1]));
        }
        return;
      case 'sound': {
        if (!SOUND_NAMES.has(m.name) || !c.limits.sound()) return;
        const o = m.opts || {};
        this.sound.play(m.name, { p: o.p ? vecN(o.p, LIMIT) : null, vol: num(o.vol, 0, 2, 1), rate: num(o.rate, 0.25, 4, 1) });
        return;
      }
      case 'music': this.sound.music(MUSIC_NAMES.has(m.mood) ? m.mood : null); return;
      case 'screen': {
        const o = m.opts || {}, out = {};
        if ('cross' in o) out.cross = ['cross', 'dot'].includes(o.cross) ? o.cross : 'none';
        if (finite(o.spread)) out.spread = o.spread;
        if (o.color) out.color = hex(o.color, '#ffffff');
        if (o.hit) out.hit = o.hit === 'kill' || o.hit === 'head' ? o.hit : true;
        if (finite(o.hurt)) out.hurt = clamp(o.hurt, 0, 1);
        if (finite(o.low)) out.low = o.low;
        if (o.flash) out.flash = hex(o.flash, null);
        this.screen.set(out);
        if (finite(o.shake)) this._fx().addShake(null, clamp(o.shake, 0, 1));
        return;
      }
      case 'setCamera': {
        const o = m.spec;
        let spec = null;
        if (o && typeof o === 'object') spec = { mode: o.mode === 'shoulder' ? 'shoulder' : 'chase', side: num(o.side, -2, 2, 0.6), up: num(o.up, -1, 3, 0.15), dist: num(o.dist, 0.5, 14, o.mode === 'shoulder' ? 2.8 : 5), fov: num(o.fov, 40, 100, 70) };
        this.setCameraMode?.(spec);
        return;
      }
      case 'wear': {
        if (typeof m.playerId !== 'string' || !c.limits.anim()) return;
        const o = m.spec;
        const spec = o && typeof o === 'object' ? { helmet: ['full', 'horned'].includes(o.helmet) ? o.helmet : null, armor: !!o.armor, metal: hex(o.metal, '#b9c2cc'), plume: hex(o.plume, null), cape: hex(o.cape, null), tier: Math.round(num(o.tier, 0, 3, 0)), glow: hex(o.glow, null) } : null;
        try { this.avatarOf?.(m.playerId)?.setOutfit?.(spec); } catch (err) { console.warn(err); }
        return;
      }
      case 'world.batch': {
        if (!c.limits.world() || !Array.isArray(m.ops)) return;
        for (const op of m.ops.slice(0, 600)) {
          if (!op || !['add', 'update', 'remove'].includes(op.op)) continue;
          this._world(c, { type: 'world.' + op.op, id: op.id, props: op.props });
        }
        return;
      }
      case 'dash': {
        if (!c.limits.dash() || !finite(m.dx) || !finite(m.dz)) return;
        const len = Math.hypot(m.dx, m.dz);
        if (len < 1e-6) return;
        try { this.movement?.dash(m.dx / len, m.dz / len, clamp(finite(m.distance) ? m.distance : 4, 0, 10), clamp(finite(m.duration) ? m.duration : 0.35, 0.05, 1.5)); } catch (err) { console.warn(err); }
        return;
      }
      case 'setMove': {
        const o = m.opts || {};
        const mods = {};
        if (finite(o.speed)) mods.speed = clamp(o.speed, 0, 2);
        if ('frozen' in o) mods.frozen = !!o.frozen;
        if ('jump' in o) mods.jump = o.jump !== false;
        if (finite(o.jumpPower)) mods.jumpPower = clamp(o.jumpPower, 0, 2);
        if (finite(o.jumps)) mods.jumps = clamp(Math.round(o.jumps), 1, 3);
        try { this.movement?.set(mods); } catch (err) { console.warn(err); }
        return;
      }
      case 'setEmotes': c.emotes = !!m.on; return;
      case 'look': {
        const p = Array.isArray(m.p) && m.p.length === 3 && m.p.every(finite) ? m.p.map((v) => clamp(v, -LIMIT, LIMIT)) : null;
        try { this.movement?.look?.(p, finite(m.k) ? clamp(m.k, 0.01, 1) : 0.2); } catch (err) { console.warn(err); }
        return;
      }
      case 'setTickRate':
        if (finite(m.hz)) c.tickHz = clamp(Math.round(m.hz), 5, 30);
        return;
      case 'hud': this._hud(m.spec); return;
      case 'anim': {
        if (!c.limits.anim() || typeof m.playerId !== 'string' || !ANIMS.has(m.name)) return;
        const o = m.opts && typeof m.opts === 'object' ? m.opts : {};
        const opts = {};
        if (finite(o.duration)) opts.duration = clamp(o.duration, 0.1, 6);
        if (finite(o.pitch)) opts.pitch = clamp(o.pitch, -1.5, 1.5);
        if (finite(o.amount)) opts.amount = clamp(o.amount, 0, 3);
        if (SLASHES.has(o.style)) opts.style = o.style;
        if (Array.isArray(o.dir) && o.dir.length >= 2 && finite(o.dir[0]) && finite(o.dir[1])) opts.dir = [o.dir[0], o.dir[1]];
        if ('on' in o) opts.on = !!o.on;
        if (m.playerId === this._myId()) this.first.anim(m.name, opts);
        try { this.avatarOf?.(m.playerId)?.playAnim(m.name, opts); } catch (err) { console.warn(err); }
        return;
      }
      case 'groundHeight': {
        let y = null;
        if (finite(m.x) && finite(m.z)) {
          try { y = this.world.getGroundHeight(m.x, m.z, 60); } catch { y = null; }
        }
        this._post({ type: 'reply', reqId: m.reqId, result: finite(y) ? r2(y) : null });
        return;
      }
      case 'teleport': {
        if (!c.limits.teleport()) return;
        if (!Array.isArray(m.p) || m.p.length !== 3 || !m.p.every(finite)) return;
        const p = m.p.map((v) => clamp(v, -LIMIT, LIMIT));
        c.teleported = true;
        try { this.teleportFn?.(p, finite(m.yaw) ? m.yaw : undefined); } catch (err) { console.warn(err); }
        return;
      }
      case 'setPanel': {
        const o = m.opts || {};
        const pnl = c.panel;
        if ('visible' in o) pnl.visible = !!o.visible;
        if (finite(o.width)) pnl.width = clamp(Math.round(o.width), 160, 1600);
        if (finite(o.height)) pnl.height = clamp(Math.round(o.height), 100, 1200);
        if (['center', 'right', 'left'].includes(o.position)) pnl.position = o.position;
        if (o.close === 'hide' || o.close === 'leave') pnl.close = o.close;
        this._applyPanel();
        return;
      }
      case 'toast':
        if (!c.limits.toast()) return;
        this.ui.toast(`${c.session.title}: ${cleanStr(m.text, 200)}`, 'info', 3500);
        return;
      case 'scoreboard': this._scoreboard(m.rows); return;
      case 'leave': this.leave(); return;
      case 'end':
        if (!c.isHost) { console.warn('[minigames] game.end(): only the host can end the game'); return; }
        this.net.send({ t: 'mg', a: 'end', sid });
        return;
      default: return;
    }
  }

  // ================= world objects =================
  _world(c, m) {
    const id = typeof m.id === 'string' ? m.id.slice(0, 64) : null;
    switch (m.type) {
      case 'world.add': {
        if (!id) return;
        if (!c.objects.has(id) && c.objects.size >= MAX_OBJECTS) { console.warn('[minigames] too many world objects'); return; }
        const props = cleanProps({ shape: 'box', p: [0, 1, 0], size: 1, color: '#ffffff', opacity: 1, label: '', spin: 0, bob: false, glow: false, text: '', r: 0, ...m.props });
        const old = c.objects.get(id);
        if (old) { old.props = props; this._buildVisual(old); return; }
        const holder = new THREE.Group();
        holder.name = 'mg:' + id;
        const o = { id, holder, props, mesh: null, label: null, attach: null, phase: Math.random() * Math.PI * 2 };
        this._buildVisual(o);
        this.root.add(holder);
        c.objects.set(id, o);
        return;
      }
      case 'world.update': {
        const o = id && c.objects.get(id);
        if (!o) return;
        if (!m.props || typeof m.props !== 'object') return;
        const before = o.props;
        o.props = cleanProps(m.props, before);
        const visualKeys = VISUAL.filter((k) => k in m.props);
        if (visualKeys.some((k) => JSON.stringify(before[k]) !== JSON.stringify(o.props[k]))) this._buildVisual(o);
        else this._placeHolder(o);
        return;
      }
      case 'world.remove': if (id) { this._removeObj(c, id); this._removeBuild(c, id); } return;
      case 'world.clear': for (const k of [...c.objects.keys()]) this._removeObj(c, k); for (const k of [...c.builds.keys()]) this._removeBuild(c, k); return;
      case 'world.attach': {
        const o = id && c.objects.get(id);
        if (!o) return;
        if (m.playerId == null) { o.attach = null; this._placeHolder(o); return; }
        const ao = m.opts && typeof m.opts === 'object' ? m.opts : {};
        const off = Array.isArray(ao.offset) && ao.offset.length === 3 && ao.offset.every(finite) ? ao.offset.map((v) => clamp(v, -20, 20)) : null;
        const v3 = (a, lim) => Array.isArray(a) && a.length === 3 && a.every(finite) ? a.map((v) => clamp(v, -lim, lim)) : null;
        const hand = ao.hand === 'left' || ao.hand === 'right' ? ao.hand : null;
        o.attach = { playerId: String(m.playerId), offsetY: finite(m.offsetY) ? clamp(m.offsetY, -50, 50) : 2.3, offset: off, followYaw: !!ao.followYaw,
          fp: v3(ao.fp, 3) ? { p: v3(ao.fp, 3), rot: v3(ao.fpRot, 7) || [0, 0, 0], scale: finite(ao.fpScale) ? clamp(ao.fpScale, 0.05, 5) : 1 } : null, hand, handOffset: v3(ao.handOffset, 3) || [0, 0, 0], handRot: v3(ao.handRot, 7) || [0, 0, 0] };
        return;
      }
      default: return;
    }
  }

  _placeHolder(o) {
    const p = o.props;
    if (!o.attach && p.p) {
      if (p.smooth && o.placed && !p.vel) {
        o.target = o.target || new THREE.Vector3();
        o.target.set(p.p[0], p.p[1], p.p[2]);
        if (o.target.distanceTo(o.holder.position) > 8) o.holder.position.copy(o.target);
      } else {
        o.holder.position.set(p.p[0], p.p[1], p.p[2]);
        if (p.smooth) { o.target = o.target || new THREE.Vector3(); o.target.set(p.p[0], p.p[1], p.p[2]); }
      }
      o.placed = true;
    }
    if (o.orient) {
      if (p.dir) { _v1.set(p.dir[0], p.dir[1], p.dir[2]).normalize(); o.orient.quaternion.setFromUnitVectors(_yAxis, _v1); }
      else if (p.rot) o.orient.rotation.set(p.rot[0], p.rot[1], p.rot[2], 'YXZ');
      else o.orient.rotation.set(0, 0, 0);
    }
    if (o.hum && p.smooth && o.placed && o.holder.children.length) o.yawTarget = p.r || 0;
    else if (!o.attach || !o.attach.followYaw) { o.holder.rotation.y = p.r || 0; o.yawTarget = null; }
    o.holder.visible = p.visible !== false;
    if (o.solidMesh || o.colliders) o.holder.updateMatrixWorld(true);
  }

  // Static scenery: merged meshes to look at, one ColliderSet to bump into, torches and lamps for the effects layer.
  _build(c, m) {
    const id = typeof m.id === 'string' ? m.id.slice(0, 64) : null;
    if (!id || !Array.isArray(m.items)) return;
    this._removeBuild(c, id);
    if (m.items.length > MAX_BUILD || c.buildCount + m.items.length > MAX_BUILD_TOTAL) console.warn(`[minigames] world.build('${id}'): too many pieces, the rest is dropped`);
    const items = [];
    for (const raw of m.items.slice(0, Math.max(0, Math.min(MAX_BUILD, MAX_BUILD_TOTAL - c.buildCount)))) { const it = cleanItem(raw); if (it) items.push(it); }
    const fires = [], lamps = [], pieces = [], solids = [];
    for (const it of items) {
      if (it.shape === 'fire') {
        const col = new THREE.Color(it.color);
        fires.push({ p: it.p, size: it.size, c: [col.r, col.g, col.b], c2: [col.r * 0.7, col.g * 0.15, col.b * 0.05] });
        if (it.light) lamps.push({ p: [it.p[0], it.p[1] + 0.4 * it.size, it.p[2]], color: it.color, i: 16 * Math.sqrt(it.size), d: 13 * Math.sqrt(it.size) });
      } else if (it.shape === 'light') lamps.push({ p: it.p, color: it.color, i: it.intensity, d: it.dist });
      else { if (!it.hide) pieces.push(it); if (it.solid) solids.push(it); }
    }
    const group = partsGroup(pieces);
    group.name = 'mgbuild:' + id;
    group.traverse((n) => { n.matrixAutoUpdate = false; });
    group.updateMatrixWorld(true);
    this.root.add(group);
    const b = { group, count: items.length, colliders: null };
    if (solids.length) { b.colliders = new ColliderSet(solids); this._addSolid(c, b.colliders); }
    c.builds.set(id, b);
    c.buildCount += b.count;
    this._fx().setFixtures(id, fires, lamps);
  }
  _removeBuild(c, id) {
    const b = c.builds.get(id);
    if (!b) return;
    this.root.remove(b.group);
    b.group.traverse((n) => { if (n.isMesh) n.geometry.dispose(); });
    if (b.colliders) this._dropSolid(c, b.colliders);
    c.builds.delete(id);
    c.buildCount -= b.count;
    this.fx?.setFixtures(id, [], []);
  }
  _addSolid(c, mesh) {
    c.solids.add(mesh);
    const arr = this.world.collisionMeshes;
    if (Array.isArray(arr) && !arr.includes(mesh)) arr.push(mesh);
  }
  _dropSolid(c, mesh) {
    c?.solids.delete(mesh);
    const arr = this.world.collisionMeshes;
    const i = Array.isArray(arr) ? arr.indexOf(mesh) : -1;
    if (i >= 0) arr.splice(i, 1);
  }

  _disposeVisual(o) {
    if (o.solidMesh) { this._dropSolid(this._tearing || this.cur, o.solidMesh); o.solidMesh = null; }
    if (o.colliders) { for (const m of o.colliders) this._dropSolid(this._tearing || this.cur, m); o.colliders = null; }
    o.hum?.dispose?.(); o.hum = null; o.orient = null;
    for (const child of [...o.holder.children]) {
      o.holder.remove(child);
      child.traverse?.((n) => {
        if (n.material && !n.userData.sharedMat) { n.material.map?.dispose(); n.material.dispose(); }
        if (n.userData.ownGeo) n.geometry.dispose();
      });
    }
    o.mesh = null; o.label = null;
  }

  _buildVisual(o) {
    this._disposeVisual(o);
    const p = o.props;
    const size = sizeVec(p.size, p.shape === 'text' ? 0.6 : 1);
    let height = size[1];
    let obj;
    if (p.shape === 'humanoid') {
      const h = buildFigure({ color: p.color || '#8b2f2f', size: clamp(Array.isArray(p.size) ? p.size[1] : finite(p.size) ? p.size : 1.8, 0.3, 14), gear: p.gear || {}, seed: o.id });
      h.root.traverse((n) => { if (n.isMesh) n.userData.sharedMat = true; });
      o.hum = h; o.lastFlash = p.flash || 0;
      o.holder.add(h.root);
      o.mesh = null;
      if (p.label) {
        const s = textSprite(p.label, { height: 0.3 });
        s.position.y = h.height + 0.55;
        o.holder.add(s);
        o.label = s;
      }
      this._placeHolder(o);
      return;
    }
    if (p.shape === 'parts') {
      obj = partsGroup(p.parts || []);
      obj.scale.set(size[0], size[1], size[2]);
      let top = 0;
      for (const it of p.parts || []) top = Math.max(top, it.p[1] + it.size[1] / 2);
      height = top * size[1] * 2;
      if (p.solid && this.cur) {
        o.colliders = [];
        for (const it of p.parts || []) {
          const m = new THREE.Mesh(base(it.shape), PROXY_MAT);
          m.position.set(...it.p); if (it.rot) m.rotation.set(it.rot[0], it.rot[1], it.rot[2], 'YXZ'); m.scale.set(...it.size);
          m.visible = false; m.userData.sharedMat = true;
          obj.add(m); o.colliders.push(m); this._addSolid(this.cur, m);
        }
      }
    } else if (p.shape === 'text') {
      obj = textSprite(p.text || p.label || '', { height: size[1], color: p.color || '#ffffff' });
      obj.material.opacity = p.opacity ?? 1;
    } else {
      const color = new THREE.Color();
      try { color.setStyle(p.color || '#ffffff'); } catch { color.set('#ffffff'); }
      const transparent = (p.opacity ?? 1) < 1;
      const mat = new THREE.MeshStandardMaterial({
        color, roughness: 0.55, metalness: 0.1, transparent, opacity: p.opacity ?? 1, depthWrite: !transparent,
        emissive: p.glow ? color : new THREE.Color(0x000000), emissiveIntensity: p.glow ? 0.85 : 0,
      });
      obj = new THREE.Mesh(geometryFor(p.shape), mat);
      obj.scale.set(size[0], size[1], size[2]);
      obj.castShadow = !transparent;
      obj.receiveShadow = true;
      if (p.shape === 'ring') height = Math.max(0.1, size[1] * 0.1);
    }
    const wrap = new THREE.Group(); // spin + bob happen on this wrapper
    const orient = new THREE.Group(); // v2: rot / dir orientation
    orient.add(obj);
    wrap.add(orient);
    o.orient = orient;
    if (p.solid && obj.isMesh && this.cur) { o.solidMesh = obj; this._addSolid(this.cur, obj); }
    o.holder.add(wrap);
    o.mesh = wrap;
    if (p.label && p.shape !== 'text') {
      const s = textSprite(p.label, { height: 0.32 });
      s.position.y = height / 2 + 0.35;
      o.holder.add(s);
      o.label = s;
    }
    this._placeHolder(o);
  }

  _removeObj(c, id) {
    const o = c.objects.get(id);
    if (!o) return;
    this._disposeVisual(o);
    this.root.remove(o.holder);
    c.objects.delete(id);
  }

  // ================= keyboard forwarding =================
  _forwardKey(e) {
    const c = this.cur;
    if (!c || !c.ready || c.panel.visible || e.repeat || isTyping()) return;
    if (!this.dom.menu.classList.contains('hidden') || (e.type === 'keydown' && document.body.classList.contains('emote-open'))) return;
    this._post({ type: 'key', code: e.code, key: e.key, down: e.type === 'keydown', cam: this._cam() });
  }

  // ================= DOM =================
  _buildDom() {
    const hud = document.getElementById('hud') || document.body;

    // Topbar button (index.html has #btn-games; create it if missing).
    let btn = document.getElementById('btn-games');
    if (!btn) {
      const bar = document.getElementById('topbar');
      btn = button('🎲', 'icon', 'Minigames');
      btn.id = 'btn-games';
      if (bar) bar.insertBefore(btn, document.getElementById('btn-help'));
    }
    btn?.addEventListener('click', () => this.toggleMenu());

    // Games menu (modal).
    const menu = el('section', 'glass panel modal hidden mg-menu');
    menu.id = 'games';
    const head = el('header', 'panel-head');
    head.append(el('span', null, 'Minigames'), button('✕', 'icon close', 'Close', () => this.toggleMenu(false)));
    const body = el('div', 'panel-body mg-menu-body');
    const runningH = el('h3', null, 'Running now');
    const running = el('ul', 'asset-list mg-list');
    const localH = el('h3', null, 'Games on this server');
    const local = el('ul', 'asset-list mg-list');
    const urlH = el('h3', null, 'Start a minigame from a link');
    const form = el('form', 'mg-url-form');
    form.autocomplete = 'off';
    const urlInput = el('input');
    urlInput.type = 'text'; urlInput.id = 'mg-url'; urlInput.maxLength = 500;
    urlInput.placeholder = 'https://yourname.github.io/my-minigame/';
    const urlGo = button('Start', 'primary');
    urlGo.type = 'submit';
    form.append(urlInput, urlGo);
    form.addEventListener('submit', (e) => { e.preventDefault(); if (this.start(urlInput.value)) urlInput.value = ''; });
    const warn = el('p', 'hint mg-warn', '⚠ This runs code from that website inside a sandbox: it cannot reach the main game, your mic or your cookies, but only start links from people you trust. Everyone who joins loads it too.');
    const docs = el('p', 'hint', 'Make your own: see docs/MINIGAMES.md in the Hangout folder.');
    body.append(runningH, running, localH, local, urlH, form, warn, docs);
    menu.append(head, body);
    hud.appendChild(menu);
    menu.addEventListener('keydown', (e) => { if (e.key === 'Escape') this.toggleMenu(false); });

    // Panel overlay holding the iframe.
    const panel = el('div', 'glass mg-panel hidden');
    panel.id = 'mg-panel';
    const ph = el('div', 'mg-panel-head');
    const panelTitle = el('span', 'mg-title', '');
    // ✕ leaves games that live in this window; a 3D game keeps running and only its window closes (setPanel({ close: 'hide' })).
    const panelClose = button('✕', 'icon', 'Leave this minigame', () => { if (this.cur?.panel.close === 'hide') this._setPanelVisible(false); else this.leave(); });
    ph.append(panelTitle,
      button('–', 'icon', 'Hide the panel (the game keeps running)', () => this._setPanelVisible(false)),
      panelClose);
    const frameWrap = el('div', 'mg-frame-wrap');
    panel.append(ph, frameWrap);
    hud.appendChild(panel);

    // HUD chip + scoreboard.
    const chip = el('div', 'glass mg-hud hidden');
    chip.id = 'mg-hud';
    const chipHead = el('div', 'mg-hud-head');
    const chipTitle = el('span', 'mg-hud-title', '');
    const chipPanel = button('▣', 'icon', 'Show / hide the minigame panel', () => this._setPanelVisible(!(this.cur?.panel.visible)));
    const chipLeave = button('Leave', '', 'Leave this minigame', () => this.leave());
    const chipSound = button(this.sound.on ? '🔊' : '🔇', 'icon', 'Game sound on / off', () => { this.sound.setOn(!this.sound.on); chipSound.textContent = this.sound.on ? '🔊' : '🔇'; });
    chipHead.append(chipTitle, chipSound, chipPanel, chipLeave);
    const score = el('table', 'mg-score hidden');
    chip.append(chipHead, score);
    hud.appendChild(chip);

    // Invites live in the toast column.
    this.invites = new Map();
    this.dom = { btn, menu, running, local, urlInput, panel, panelClose, panelTitle, frameWrap, chip, chipTitle, chipPanel, score };
  }

  toggleMenu(force) {
    const m = this.dom.menu;
    const show = force != null ? force : m.classList.contains('hidden');
    m.classList.toggle('hidden', !show);
    if (show) {
      for (const id of ['upload', 'help']) document.getElementById(id)?.classList.add('hidden');
      if (document.pointerLockElement) document.exitPointerLock?.();
      this._renderSessions();
      this._loadLocal();
    } else {
      this._focusGame();
    }
  }

  async _loadLocal() {
    const ul = this.dom.local;
    ul.replaceChildren(el('li', 'mg-empty', 'Loading…'));
    let list = [];
    try {
      const r = await fetch('/api/minigames', { cache: 'no-store' });
      if (r.ok) list = await r.json();
    } catch { /* offline */ }
    ul.replaceChildren();
    if (!Array.isArray(list) || !list.length) {
      ul.append(el('li', 'mg-empty', 'No minigames installed. Put a folder with an index.html into minigames/ on the server.'));
      return;
    }
    for (const g of list) {
      if (!g || typeof g.url !== 'string') continue;
      const li = el('li', 'mg-item');
      const info = el('div', 'mg-info');
      const t = el('div', 'aname');
      t.append(el('span', 'mg-icon', cleanStr(g.icon, 8) || '🎲'), document.createTextNode(' ' + cleanStr(g.title || g.folder, 60)));
      info.append(t);
      if (g.description) info.append(el('div', 'mg-desc', cleanStr(g.description, 300)));
      const range = g.minPlayers && g.maxPlayers ? (g.minPlayers === g.maxPlayers ? `${g.minPlayers}` : `${g.minPlayers}–${g.maxPlayers}`) : '';
      if (range) info.append(el('div', 'mg-meta', `${range} players`));
      li.append(info, button('Start', 'primary', 'Start this minigame for everyone to join', () => this.start(g.url, g.title)));
      ul.append(li);
    }
  }

  _renderSessions() {
    const ul = this.dom?.running;
    if (!ul) return;
    ul.replaceChildren();
    if (!this.sessions.length) { ul.append(el('li', 'mg-empty', 'Nothing running. Start one below!')); return; }
    const myId = this._myId();
    for (const s of this.sessions) {
      const li = el('li', 'mg-item');
      const info = el('div', 'mg-info');
      info.append(el('div', 'aname', cleanStr(s.title, 60)));
      const n = Array.isArray(s.players) ? s.players.length : 0;
      const src = describeSource(s.url);
      info.append(el('div', 'mg-meta', `${n} playing · started by ${cleanStr(s.startedBy?.name, 24) || '?'}${src ? ' · ' + src : ''}`));
      const inIt = this.cur?.sid === s.id || (Array.isArray(s.players) && s.players.includes(myId));
      li.append(info, inIt
        ? button('Leave', '', 'Leave this minigame', () => this.leave())
        : button('Join', 'primary', s.url && !s.url.startsWith('/') ? `Loads ${s.url}` : 'Join this minigame', () => { this.join(s.id); this.toggleMenu(false); }));
      ul.append(li);
    }
  }

  _renderHud() {
    const c = this.cur;
    const d = this.dom;
    if (!d) return;
    d.chip.classList.toggle('hidden', !c);
    d.btn?.classList.toggle('active', !!c);
    if (!c) return;
    const n = c.players.length;
    d.chipTitle.textContent = `🎲 ${c.session.title} · ${n} ${n === 1 ? 'player' : 'players'}${c.isHost ? ' · host' : ''}`;
    d.chipPanel.classList.toggle('active', c.panel.visible);
  }

  _scoreboard(rows) {
    const t = this.dom.score;
    t.replaceChildren();
    if (!Array.isArray(rows) || !rows.length) { t.classList.add('hidden'); this._applyPanel(); return; }
    for (const r of rows.slice(0, 20)) {
      if (!r || typeof r !== 'object') continue;
      const tr = el('tr');
      const sc = typeof r.score === 'number' && Number.isFinite(r.score) ? String(r.score) : cleanStr(r.score, 16);
      tr.append(el('td', 'mg-sname', cleanStr(r.name, 40)), el('td', 'mg-sval', sc));
      t.append(tr);
    }
    t.classList.remove('hidden');
    this._applyPanel();
  }

  // Native HUD drawn by the game, so world games can show health, ammo, objectives and bosses without a panel.
  _hud(spec) {
    if (!this.hudEl) {
      this.hudEl = el('div', 'mg-nhud hidden');
      this.hudBig = el('div', 'mg-nhud-big hidden');
      this.hudTop = el('div', 'mg-top hidden');
      this.hudPrompt = el('div', 'mg-prompt hidden');
      (document.getElementById('hud') || document.body).append(this.hudEl, this.hudBig, this.hudTop, this.hudPrompt);
    }
    const key = spec ? JSON.stringify(spec) : '';
    if (key === this._hudKey) return;
    this._hudKey = key;
    const h = this.hudEl;
    if (!spec || typeof spec !== 'object') { for (const e of [h, this.hudBig, this.hudTop, this.hudPrompt]) e.classList.add('hidden'); return; }
    const track = (b, d) => {
      const max = finite(b.max) && b.max > 0 ? b.max : 100, val = finite(b.value) ? clamp(b.value, 0, max) : 0;
      const t = el('div', 'mg-bar-track'), f = el('div', 'mg-bar-fill');
      f.style.width = (100 * val / max).toFixed(1) + '%'; f.style.background = hex(b.color, d);
      t.append(f);
      return [t, val];
    };
    h.replaceChildren();
    const mid = el('div', 'mg-nhud-mid');
    for (const b of (Array.isArray(spec.bars) ? spec.bars : []).slice(0, 6)) {
      if (!b || typeof b !== 'object') continue;
      const row = el('div', 'mg-bar'), [t, val] = track(b, '#4fa3ff');
      row.append(el('span', 'mg-bar-label', cleanStr(b.label, 20)), t, el('span', 'mg-bar-val', `${Math.round(val)}`));
      mid.append(row);
    }
    const card = (c) => { const e = el('div', 'mg-card'); e.append(el('strong', null, cleanStr(c.big, 12)), el('span', null, cleanStr(c.small, 28))); return e; };
    const row = el('div', 'mg-nhud-row');
    if (spec.left && typeof spec.left === 'object') row.append(card(spec.left));
    if (mid.children.length) row.append(mid);
    if (spec.right && typeof spec.right === 'object') row.append(card(spec.right));
    if (row.children.length) h.append(row);
    if (spec.text) h.append(el('div', 'mg-nhud-text', cleanStr(spec.text, 200)));
    h.classList.toggle('hidden', !h.children.length);
    this.hudTop.replaceChildren();
    if (spec.objective) this.hudTop.append(el('div', 'mg-top-obj', cleanStr(spec.objective, 140)));
    if (spec.boss && typeof spec.boss === 'object') { const b = el('div', 'mg-boss'); b.append(el('div', 'mg-boss-name', cleanStr(spec.boss.name, 50)), track(spec.boss, '#d6352b')[0]); this.hudTop.append(b); }
    this.hudTop.classList.toggle('hidden', !this.hudTop.children.length);
    this.hudPrompt.textContent = cleanStr(spec.prompt, 90);
    this.hudPrompt.classList.toggle('hidden', !spec.prompt);
    const big = spec.big ? cleanStr(spec.big, 60) : '';
    if (this.hudBig.textContent !== big) this.hudBig.textContent = big;
    this.hudBig.classList.toggle('hidden', !big);
    this.hudBig.style.color = hex(spec.bigColor, '');
  }

  _setPanelVisible(v) {
    const c = this.cur;
    if (!c) return;
    c.panel.visible = !!v;
    this._applyPanel();
    this._post({ type: 'panel', visible: c.panel.visible });
  }

  _applyPanel() {
    const c = this.cur;
    const p = this.dom.panel;
    document.body.classList.toggle('mg-playing', !!(c && c.iframe && !c.panel.visible));
    if (!c || !c.iframe) { p.classList.add('hidden'); return; }
    p.classList.remove('hidden');
    const pnl = c.panel;
    this.dom.panelClose.title = pnl.close === 'hide' ? 'Close this window (the game goes on)' : 'Leave this minigame';
    // A window just opened: give the mouse back, or every click would still go to the 3D view behind it.
    if (pnl.visible && !c.panelShown && document.pointerLockElement) document.exitPointerLock?.();
    c.panelShown = pnl.visible;
    // Hidden = kept alive but invisible (a 3D "world" game).
    p.classList.toggle('mg-hidden', !pnl.visible);
    p.dataset.pos = pnl.position;
    const w = Math.min(pnl.width, window.innerWidth - 24);
    const h = Math.min(pnl.height, window.innerHeight - 130);
    p.style.width = w + 'px';
    let hh = h;
    p.style.top = '';
    if (pnl.position === 'right' && window.innerWidth > 700 && !this.dom.chip.classList.contains('hidden')) {
      // Sit below the HUD chip / scoreboard so it is never covered.
      const top = Math.round(this.dom.chip.getBoundingClientRect().bottom + 8);
      p.style.top = top + 'px';
      hh = Math.min(h, window.innerHeight - top - 50);
    }
    this.dom.frameWrap.style.height = Math.max(80, hh) + 'px';
    if (!pnl.visible) this._focusGame();
    this._renderHud();
  }

  _focusGame() {
    const a = document.activeElement;
    if (a && (a.tagName === 'IFRAME' || this.dom?.panel.contains(a))) a.blur?.();
    if (this.canvas && !isTyping()) { try { this.canvas.focus({ preventScroll: true }); } catch { /* ignore */ } }
  }

  // ================= invites =================
  _invite(s) {
    const box = document.getElementById('toasts');
    if (!box || this.invites.has(s.id)) return;
    const t = el('div', 'toast info mg-invite');
    const src = describeSource(s.url);
    const text = `${cleanStr(s.startedBy?.name, 24) || 'Someone'} started ${cleanStr(s.title, 60)}${src && src !== 'this server' ? ` (${src})` : ''} — Join?`;
    const row = el('div', 'mg-invite-row');
    row.append(
      button('Join', 'primary', s.url && !s.url.startsWith('/') ? `Loads ${s.url}` : 'Join', (e) => { e.stopPropagation(); this.join(s.id); }),
      button('Not now', '', 'Dismiss', (e) => { e.stopPropagation(); this._dropInvite(s.id); }));
    t.append(el('div', null, text), row);
    box.appendChild(t);
    requestAnimationFrame(() => t.classList.add('show'));
    const timer = setTimeout(() => this._dropInvite(s.id), 20000);
    this.invites.set(s.id, { t, timer });
  }

  _dropInvite(sid) {
    const inv = this.invites?.get(sid);
    if (!inv) return;
    this.invites.delete(sid);
    clearTimeout(inv.timer);
    inv.t.classList.remove('show');
    setTimeout(() => inv.t.remove(), 300);
  }
}
