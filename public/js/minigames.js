// minigames.js — host side of the minigame platform (see docs/MINIGAMES.md, docs/dev/SPEC-ROUND2.md).
//
// Minigames are separate web pages that run in a sandboxed iframe (sandbox="allow-scripts", no
// allow-same-origin), so they cannot touch the main game, its cookies, storage or microphone. They talk
// to this manager only through postMessage, and this manager talks to the server with {t:'mg'} messages.
// All text from minigames or other players is shown with textContent only.
import * as THREE from 'three';

const SHAPES = new Set(['box', 'sphere', 'cylinder', 'cone', 'ring', 'text', 'humanoid']);
const POSES = new Set(['idle', 'walk', 'windup', 'attack', 'block', 'aim', 'hurt', 'dead']);
const WEAPONS = new Set(['none', 'sword', 'axe', 'bow', 'spear']);
const MAX_OBJECTS = 800;
const MSG_MAX = 8 * 1024;
const HTML_MAX = 2 * 1024 * 1024;
const TICK_HZ = 10;
const _yAxis = new THREE.Vector3(0, 1, 0);
const _v1 = new THREE.Vector3();
const _m1 = new THREE.Matrix4();
const _m2 = new THREE.Matrix4();
const _q1 = new THREE.Quaternion();
const _e1 = new THREE.Euler();
const _s1 = new THREE.Vector3(1, 1, 1);
const DEFAULT_PANEL = { visible: true, width: 420, height: 480, position: 'right' };
const LIMIT = 10000;

const finite = (n) => typeof n === 'number' && Number.isFinite(n);
const clamp = (v, a, b) => Math.max(a, Math.min(b, v));
const r2 = (n) => Math.round(n * 100) / 100;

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
      weapon: WEAPONS.has(g.weapon) ? g.weapon : 'none', shield: !!g.shield, helmet: g.helmet === 'full' ? 'full' : !!g.helmet, crown: !!g.crown, fat: !!g.fat,
      cape: g.cape ? col(g.cape, '#7a1d1d') : null, skin: col(g.skin, '#e9c9a1'), metal: col(g.metal, '#9aa3ad'),
      shieldColor: col(g.shieldColor, '#7b5a34'), eyes: g.eyes ? col(g.eyes, null) : null,
    };
  }
  return o;
}

// ---------- humanoid figure (enemies, NPCs) ----------
const matCache = new Map();
function cachedMat(color, extra = {}) {
  const key = color + JSON.stringify(extra);
  let m = matCache.get(key);
  if (!m) { m = new THREE.MeshStandardMaterial({ color: new THREE.Color(color), roughness: 0.6, metalness: 0.15, ...extra }); matCache.set(key, m); }
  return m;
}
const flashMat = new THREE.MeshStandardMaterial({ color: 0xffffff, emissive: 0xffffff, emissiveIntensity: 1 });
function box(w, h, d, mat, x = 0, y = 0, z = 0) {
  const m = new THREE.Mesh(geometryFor('box'), mat);
  m.scale.set(w, h, d); m.position.set(x, y, z); m.castShadow = true;
  return m;
}
function buildHumanoid(props) {
  const g = props.gear || { weapon: 'none', skin: '#e9c9a1', metal: '#9aa3ad', shieldColor: '#7b5a34' };
  const body = cachedMat(props.color || '#8b2f2f');
  const skin = cachedMat(g.skin || '#e9c9a1');
  const metal = cachedMat(g.metal || '#9aa3ad', { metalness: 0.6, roughness: 0.35 });
  const dark = cachedMat('#2b2620');
  const root = new THREE.Group();
  const fig = new THREE.Group(); root.add(fig);
  const pivot = (x, y) => { const q = new THREE.Group(); q.position.set(x, y, 0); fig.add(q); return q; };
  const fat = !!g.fat;
  const hx = fat ? 0.22 : 0.14, sx = fat ? 0.62 : 0.42;
  const lLeg = pivot(-hx, 0.86), rLeg = pivot(hx, 0.86);
  const legW = fat ? 0.3 : 0.22;
  lLeg.add(box(legW, 0.86, legW + 0.04, dark, 0, -0.43, 0)); rLeg.add(box(legW, 0.86, legW + 0.04, dark, 0, -0.43, 0));
  const torso = fat ? box(0.98, 0.8, 0.72, body, 0, 1.2, 0) : box(0.62, 0.74, 0.36, body, 0, 1.22, 0); fig.add(torso);
  if (fat) {   // a big round belly and a belt
    const belly = new THREE.Mesh(geometryFor('sphere'), body); belly.scale.set(1.05, 0.85, 0.95); belly.position.set(0, 1.08, -0.08); belly.castShadow = true; fig.add(belly);
    fig.add(box(1.02, 0.1, 0.8, cachedMat('#3a2a12'), 0, 0.92, -0.02));
  }
  const head = new THREE.Mesh(geometryFor('sphere'), skin); head.scale.setScalar(0.36); head.position.set(0, 1.8, 0); head.castShadow = true; fig.add(head);
  const eyeMat = g.eyes ? cachedMat(g.eyes, { emissive: new THREE.Color(g.eyes), emissiveIntensity: 1.6 }) : cachedMat('#111111');
  if (g.helmet !== 'full') for (const ex of [-0.07, 0.07]) { const e = new THREE.Mesh(geometryFor('sphere'), eyeMat); e.scale.setScalar(0.05); e.position.set(ex, 1.82, -0.17); fig.add(e); }
  if (g.helmet === 'full') {   // closed great helm with a visor slit and breathing holes
    fig.add(box(0.44, 0.48, 0.44, metal, 0, 1.82, 0));
    fig.add(box(0.46, 0.05, 0.46, metal, 0, 2.07, 0));
    fig.add(box(0.36, 0.045, 0.02, dark, 0, 1.86, -0.225));
    fig.add(box(0.02, 0.3, 0.02, dark, 0, 1.76, -0.225));
    for (const bx of [-0.1, 0.1]) fig.add(box(0.04, 0.04, 0.02, dark, bx, 1.7, -0.225));
    fig.add(box(0.05, 0.12, 0.3, cachedMat(g.cape || '#7a1d1d'), 0, 2.15, 0.02));
  } else if (g.helmet) {
    const h = new THREE.Mesh(geometryFor('cylinder'), metal); h.scale.set(0.42, 0.26, 0.42); h.position.set(0, 1.9, 0); fig.add(h);
    fig.add(box(0.06, 0.2, 0.06, metal, 0, 2.1, 0));
  }
  if (g.crown) {
    const c = new THREE.Mesh(geometryFor('cylinder'), cachedMat('#f2c230', { emissive: new THREE.Color('#7a5a00'), metalness: 0.8, roughness: 0.3 }));
    c.scale.set(0.34, 0.16, 0.34); c.position.set(0, 2.02, 0); fig.add(c);
  }
  if (g.cape) fig.add(box(fat ? 0.9 : 0.58, 1.05, 0.04, cachedMat(g.cape), 0, 1.05, fat ? 0.38 : 0.21));
  const lArm = pivot(-sx, 1.52), rArm = pivot(sx, 1.52);
  lArm.add(box(0.18, 0.7, 0.2, body, 0, -0.33, 0)); rArm.add(box(0.18, 0.7, 0.2, body, 0, -0.33, 0));
  lArm.add(box(0.16, 0.14, 0.16, skin, 0, -0.72, 0)); rArm.add(box(0.16, 0.14, 0.16, skin, 0, -0.72, 0));
  let weaponMesh = null;
  if (g.weapon === 'sword') { weaponMesh = box(0.07, 0.05, 1.05, metal, 0, -0.72, -0.55); rArm.add(weaponMesh); rArm.add(box(0.3, 0.06, 0.06, dark, 0, -0.72, -0.04)); }
  else if (g.weapon === 'axe') { rArm.add(box(0.06, 0.06, 1.0, dark, 0, -0.72, -0.5)); weaponMesh = box(0.06, 0.4, 0.28, metal, 0, -0.6, -0.95); rArm.add(weaponMesh); }
  else if (g.weapon === 'spear') { rArm.add(box(0.05, 0.05, 2.0, dark, 0, -0.72, -0.8)); weaponMesh = box(0.08, 0.08, 0.3, metal, 0, -0.72, -1.9); rArm.add(weaponMesh); }
  else if (g.weapon === 'bow') { weaponMesh = box(0.05, 1.15, 0.08, cachedMat('#6b4422'), 0, -0.72, -0.08); lArm.add(weaponMesh); }
  if (g.shield) lArm.add(box(0.62, 0.72, 0.08, cachedMat(g.shieldColor || '#7b5a34'), -0.05, -0.5, -0.2));
  const scale = Array.isArray(props.size) ? props.size[1] / 1.8 : (finite(props.size) ? props.size / 1.8 : 1);
  root.scale.setScalar(clamp(scale, 0.2, 10));
  return { root, fig, lLeg, rLeg, lArm, rArm, torso, head, phase: Math.random() * 6, ang: { la: 0, ra: 0, ll: 0, rl: 0, lay: 0 }, flashUntil: 0, lastFlash: props.flash || 0 };
}
function animateHumanoid(h, pose, speed, t, dt) {
  const k = 1 - Math.exp(-14 * dt);
  const walking = speed > 0.25 && pose !== 'dead';
  if (walking) h.phase += dt * clamp(speed, 0.5, 8) * 2.6;
  const sw = walking ? Math.sin(h.phase) * clamp(0.35 + speed * 0.12, 0.35, 0.9) : 0;
  let la = -sw * 0.8, ra = sw * 0.8, ll = sw, rl = -sw, lay = 0;
  if (!walking) { la = 0.05; ra = 0.05; }
  switch (pose) {
    case 'windup': ra = Math.PI + 0.6; break;
    case 'attack': ra = 1.25; break;
    case 'block': la = 1.45; break;
    case 'aim': la = 1.5; ra = 1.3; break;
    case 'hurt': la = -0.4; ra = -0.4; break;
    case 'dead': la = 0.3; ra = -0.3; ll = 0; rl = 0; lay = -Math.PI / 2; break;
    default: break;
  }
  const a = h.ang;
  a.la += (la - a.la) * k; a.ra += (ra - a.ra) * (pose === 'attack' ? 1 - Math.exp(-30 * dt) : k);
  a.ll += (ll - a.ll) * k; a.rl += (rl - a.rl) * k; a.lay += (lay - a.lay) * (1 - Math.exp(-6 * dt));
  h.lArm.rotation.x = a.la; h.rArm.rotation.x = a.ra; h.lLeg.rotation.x = a.ll; h.rLeg.rotation.x = a.rl;
  h.fig.rotation.x = a.lay; h.fig.position.y = pose === 'dead' ? 0.18 : (walking ? Math.abs(Math.sin(h.phase)) * 0.05 : Math.sin(t * 2) * 0.01);
  const flashing = t < h.flashUntil;
  if (flashing !== !!h.flashing) {
    h.flashing = flashing;
    if (flashing) { h.torsoMat = h.torso.material; h.headMat = h.head.material; h.torso.material = flashMat; h.head.material = flashMat; }
    else { h.torso.material = h.torsoMat; h.head.material = h.headMat; }
  }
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
  constructor({ scene, net, ui, world, camera, canvas = null, getMe, getPlayers, teleport, movement = null, respawn = null, avatarOf = null }) {
    Object.assign(this, { scene, net, ui, world, camera, canvas, getMe, getPlayers, teleportFn: teleport, movement, respawnFn: respawn, avatarOf });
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
          if ((pr.flash || 0) !== o.hum.lastFlash) { o.hum.lastFlash = pr.flash || 0; o.hum.flashUntil = t + 0.14; }
          if (o.yawTarget != null) {
            let d = o.yawTarget - o.holder.rotation.y; d = Math.atan2(Math.sin(d), Math.cos(d));
            o.holder.rotation.y += d * (1 - Math.exp(-12 * dt));
          }
          animateHumanoid(o.hum, pr.pose || 'idle', o.target ? (o.speed || 0) : 0, t, dt);
        }
        if (o.attach) {
          players = players || this._players();
          const pl = players.find((p) => p.id === o.attach.playerId);
          if (!pl) { o.holder.visible = false; continue; }
          o.holder.visible = pr.visible !== false;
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
      });
    }
  }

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
      limits: { toast: bucket(2, 4), teleport: bucket(10, 20), send: bucket(40, 80), world: bucket(400, 800), dash: bucket(4, 4), anim: bucket(20, 40) },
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
    this.cur = null;
    for (const id of [...c.objects.keys()]) this._removeObj(c, id);
    try { this.movement?.reset(); } catch { /* ignore */ }
    for (const pl of this._players()) { try { const av = this.avatarOf?.(pl.id); av?.playAnim('block', { on: false }); av?.playAnim('aim', { on: false }); } catch { /* ignore */ } }
    this._hud(null);
    if (c.teleported) { try { this.respawnFn?.(); } catch (err) { console.warn(err); } }
    if (c.iframe) { c.iframe.srcdoc = ''; c.iframe.remove(); }
    this.dom.frameWrap.replaceChildren();
    this.dom.panel.classList.add('hidden');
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
        try { this.movement?.set(mods); } catch (err) { console.warn(err); }
        return;
      }
      case 'setTickRate':
        if (finite(m.hz)) c.tickHz = clamp(Math.round(m.hz), 5, 30);
        return;
      case 'hud': this._hud(m.spec); return;
      case 'anim': {
        if (!c.limits.anim() || typeof m.playerId !== 'string' || !['roll', 'slash', 'block', 'aim'].includes(m.name)) return;
        const o = m.opts && typeof m.opts === 'object' ? m.opts : {};
        const opts = {};
        if (finite(o.duration)) opts.duration = clamp(o.duration, 0.1, 2);
        if (Array.isArray(o.dir) && o.dir.length >= 2 && finite(o.dir[0]) && finite(o.dir[1])) opts.dir = [o.dir[0], o.dir[1]];
        if ('on' in o) opts.on = !!o.on;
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
        const before = o.props;
        o.props = cleanProps(m.props, before);
        const visualKeys = ['shape', 'size', 'color', 'opacity', 'label', 'text', 'glow'];
        if (visualKeys.some((k) => JSON.stringify(before[k]) !== JSON.stringify(o.props[k]))) this._buildVisual(o);
        else this._placeHolder(o);
        return;
      }
      case 'world.remove': if (id) this._removeObj(c, id); return;
      case 'world.clear': for (const k of [...c.objects.keys()]) this._removeObj(c, k); return;
      case 'world.attach': {
        const o = id && c.objects.get(id);
        if (!o) return;
        if (m.playerId == null) { o.attach = null; this._placeHolder(o); return; }
        const ao = m.opts && typeof m.opts === 'object' ? m.opts : {};
        const off = Array.isArray(ao.offset) && ao.offset.length === 3 && ao.offset.every(finite) ? ao.offset.map((v) => clamp(v, -20, 20)) : null;
        const v3 = (a, lim) => Array.isArray(a) && a.length === 3 && a.every(finite) ? a.map((v) => clamp(v, -lim, lim)) : null;
        const hand = ao.hand === 'left' || ao.hand === 'right' ? ao.hand : null;
        o.attach = { playerId: String(m.playerId), offsetY: finite(m.offsetY) ? clamp(m.offsetY, -50, 50) : 2.3, offset: off, followYaw: !!ao.followYaw,
          hand, handOffset: v3(ao.handOffset, 3) || [0, 0, 0], handRot: v3(ao.handRot, 7) || [0, 0, 0] };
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
  }

  _disposeVisual(o) {
    if (o.solidMesh) {
      const c = this.cur;
      c?.solids.delete(o.solidMesh);
      const arr = this.world.collisionMeshes;
      const i = Array.isArray(arr) ? arr.indexOf(o.solidMesh) : -1;
      if (i >= 0) arr.splice(i, 1);
      o.solidMesh = null;
    }
    o.hum = null; o.orient = null;
    for (const child of [...o.holder.children]) {
      o.holder.remove(child);
      child.traverse?.((n) => {
        if (n.material && !n.userData.sharedMat) { n.material.map?.dispose(); n.material.dispose(); }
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
      const h = buildHumanoid(p);
      h.root.traverse((n) => { if (n.isMesh) n.userData.sharedMat = true; });
      o.hum = h;
      o.holder.add(h.root);
      o.mesh = null;
      if (p.label) {
        const s = textSprite(p.label, { height: 0.3 });
        s.position.y = 2.45 * h.root.scale.y;
        o.holder.add(s);
        o.label = s;
      }
      this._placeHolder(o);
      return;
    }
    if (p.shape === 'text') {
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
    if (p.solid && obj.isMesh && this.cur) {
      o.solidMesh = obj;
      this.cur.solids.add(obj);
      const arr = this.world.collisionMeshes;
      if (Array.isArray(arr) && !arr.includes(obj)) arr.push(obj);
    }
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
    if (!this.dom.menu.classList.contains('hidden')) return;
    this._post({ type: 'key', code: e.code, key: e.key, down: e.type === 'keydown' });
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
    ph.append(panelTitle,
      button('–', 'icon', 'Hide the panel (the game keeps running)', () => this._setPanelVisible(false)),
      button('✕', 'icon', 'Leave this minigame', () => this.leave()));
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
    chipHead.append(chipTitle, chipPanel, chipLeave);
    const score = el('table', 'mg-score hidden');
    chip.append(chipHead, score);
    hud.appendChild(chip);

    // Invites live in the toast column.
    this.invites = new Map();
    this.dom = { btn, menu, running, local, urlInput, panel, panelTitle, frameWrap, chip, chipTitle, chipPanel, score };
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

  // v2: native HUD (bars + text) drawn by the game, so world games can show health without a panel.
  _hud(spec) {
    if (!this.hudEl) {
      this.hudEl = el('div', 'mg-nhud hidden');
      this.hudBig = el('div', 'mg-nhud-big hidden');
      (document.getElementById('hud') || document.body).append(this.hudEl, this.hudBig);
    }
    const h = this.hudEl;
    if (!spec || typeof spec !== 'object') { h.classList.add('hidden'); this.hudBig.classList.add('hidden'); return; }
    h.replaceChildren();
    const bars = Array.isArray(spec.bars) ? spec.bars.slice(0, 6) : [];
    for (const b of bars) {
      if (!b || typeof b !== 'object') continue;
      const max = finite(b.max) && b.max > 0 ? b.max : 100;
      const val = finite(b.value) ? clamp(b.value, 0, max) : 0;
      const row = el('div', 'mg-bar');
      const lab = el('span', 'mg-bar-label', cleanStr(b.label, 20));
      const track = el('div', 'mg-bar-track');
      const fill = el('div', 'mg-bar-fill');
      fill.style.width = (100 * val / max).toFixed(1) + '%';
      const col = typeof b.color === 'string' && /^#([0-9a-f]{3}|[0-9a-f]{6})$/i.test(b.color) ? b.color : '#4fa3ff';
      fill.style.background = col;
      track.append(fill);
      row.append(lab, track, el('span', 'mg-bar-val', `${Math.round(val)}`));
      h.append(row);
    }
    if (spec.text) h.append(el('div', 'mg-nhud-text', cleanStr(spec.text, 160)));
    h.classList.toggle('hidden', !h.children.length);
    const big = spec.big ? cleanStr(spec.big, 60) : '';
    this.hudBig.textContent = big;
    this.hudBig.classList.toggle('hidden', !big);
    if (spec.bigColor && /^#([0-9a-f]{3}|[0-9a-f]{6})$/i.test(spec.bigColor)) this.hudBig.style.color = spec.bigColor;
    else this.hudBig.style.color = '';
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
    if (!c || !c.iframe) { p.classList.add('hidden'); return; }
    p.classList.remove('hidden');
    const pnl = c.panel;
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
