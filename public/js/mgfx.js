// mgfx.js — effects layer for minigames: textured static worlds, particles, blood, bullets, warning circles,
// torches and lights, synthesized sound and music, and the screen overlay (crosshair, hit marker, hurt flash).
// Everything here is driven by sanitized values from minigames.js and is torn down when the game closes.
import * as THREE from 'three';

const TAU = Math.PI * 2;
const rand = (a = 1, b) => (b === undefined ? Math.random() * a : a + Math.random() * (b - a));
const clamp = (v, a, b) => Math.max(a, Math.min(b, v));

// ------------------------------------------------------------------ procedural textures (grey, tinted by color)
export const TEXTURES = ['brick', 'stone', 'cobble', 'wood', 'grass', 'dirt', 'metal', 'plaster', 'tile', 'roof', 'sand', 'snow', 'marble', 'cloth', 'lava', 'water', 'paper'];
const TILE = { brick: 2.4, stone: 3.2, cobble: 2.6, wood: 2, grass: 4, dirt: 4, metal: 2, plaster: 3, tile: 2, roof: 2, sand: 5, snow: 5, marble: 4, cloth: 1.2, lava: 6, water: 7, paper: 2 };
const texCache = new Map();
function texture(kind) {
  if (texCache.has(kind)) return texCache.get(kind);
  const S = 256, cv = document.createElement('canvas');
  cv.width = cv.height = S;
  const c = cv.getContext('2d');
  let seed = 7;
  const R = () => { seed = (seed * 16807) % 2147483647; return seed / 2147483647; };
  const g = (v, a = 1) => `rgba(${v | 0},${v | 0},${v | 0},${a})`;
  const fill = (v) => { c.fillStyle = g(v); c.fillRect(0, 0, S, S); };
  const speckle = (n, lo, hi, size, a = 0.35) => { for (let i = 0; i < n; i++) { c.fillStyle = g(lo + R() * (hi - lo), a * R()); const s = 1 + R() * size; c.fillRect(R() * S, R() * S, s, s); } };
  const blot = (n, lo, hi, r, a) => {
    for (let i = 0; i < n; i++) {
      const x = R() * S, y = R() * S, rr = r * (0.4 + R()), v = lo + R() * (hi - lo);
      for (const ox of [-S, 0, S]) for (const oy of [-S, 0, S]) {
        if (x + ox + rr < 0 || x + ox - rr > S || y + oy + rr < 0 || y + oy - rr > S) continue;
        const gr = c.createRadialGradient(x + ox, y + oy, 0, x + ox, y + oy, rr);
        gr.addColorStop(0, g(v, a)); gr.addColorStop(1, g(v, 0));
        c.fillStyle = gr; c.fillRect(x + ox - rr, y + oy - rr, rr * 2, rr * 2);
      }
    }
  };
  const blocks = (rows, cols, gap, shade) => {
    fill(105);
    const h = S / rows;
    for (let r = 0; r < rows; r++) {
      const w = S / cols, off = r % 2 ? w / 2 : 0;
      for (let k = -1; k <= cols; k++) {
        const v = shade - 28 + R() * 48, x = k * w + off;
        if (off && k === cols) continue;
        c.fillStyle = g(v);
        c.fillRect(x + gap, r * h + gap, w - gap * 2, h - gap * 2);
        c.fillStyle = g(255, 0.22); c.fillRect(x + gap, r * h + gap, w - gap * 2, 2);
        c.fillStyle = g(0, 0.22); c.fillRect(x + gap, r * h + h - gap - 3, w - gap * 2, 3);
      }
    }
  };
  switch (kind) {
    case 'brick': blocks(6, 3, 2.5, 205); blot(26, 90, 255, 38, 0.16); speckle(1500, 40, 255, 2); break;
    case 'stone': blocks(4, 2, 3, 210); blot(30, 80, 255, 46, 0.2); speckle(2200, 40, 255, 2); break;
    case 'cobble':
      fill(92);
      for (let y = 0; y < 8; y++) for (let x = 0; x < 8; x++) {
        const v = 165 + R() * 70, px = (x + 0.5 + (y % 2) * 0.5) * 32, py = (y + 0.5) * 32;
        for (const o of [0, -S]) { c.fillStyle = g(v); c.beginPath(); c.ellipse(px + o, py, 14 + R() * 1.5, 13 + R(), R() * 0.6, 0, TAU); c.fill(); }
      }
      speckle(1500, 40, 255, 2); break;
    case 'wood':
      fill(190);
      for (let p = 0; p < 4; p++) {
        const v = 170 + R() * 55; c.fillStyle = g(v); c.fillRect(0, p * 64, S, 64);
        for (let i = 0; i < 16; i++) { c.strokeStyle = g(v - 45 + R() * 40, 0.4); c.lineWidth = 0.6 + R() * 1.4; const y = p * 64 + R() * 64; c.beginPath(); c.moveTo(0, y); c.bezierCurveTo(80, y + R() * 6 - 3, 170, y + R() * 6 - 3, S, y); c.stroke(); }
        c.fillStyle = g(50, 0.85); c.fillRect(0, p * 64, S, 2.5);
        const x = R() * S; c.fillRect(x, p * 64, 2.5, 64);
      }
      break;
    case 'grass':
      fill(200); blot(40, 120, 255, 44, 0.25);
      for (let i = 0; i < 2600; i++) { c.strokeStyle = g(110 + R() * 145, 0.5); c.lineWidth = 1; const x = R() * S, y = R() * S; c.beginPath(); c.moveTo(x, y); c.lineTo(x + R() * 4 - 2, y - 3 - R() * 4); c.stroke(); }
      break;
    case 'dirt': case 'sand': fill(205); blot(46, 110, 255, 40, 0.24); speckle(2600, 60, 255, 2.4, 0.4); if (kind === 'sand') for (let i = 0; i < 16; i++) { c.strokeStyle = g(255, 0.12); c.lineWidth = 5; c.beginPath(); c.moveTo(0, i * 16); c.bezierCurveTo(80, i * 16 + 9, 170, i * 16 - 9, S, i * 16); c.stroke(); } break;
    case 'snow': fill(238); blot(36, 205, 255, 50, 0.3); speckle(700, 210, 255, 2, 0.6); break;
    case 'metal':
      fill(200); for (let i = 0; i < 380; i++) { c.fillStyle = g(140 + R() * 110, 0.22); c.fillRect(R() * S, R() * S, 20 + R() * 80, 1); }
      c.strokeStyle = g(70, 0.8); c.lineWidth = 3; c.strokeRect(1, 1, S - 2, S - 2); c.beginPath(); c.moveTo(0, S / 2); c.lineTo(S, S / 2); c.stroke();
      for (const x of [14, S / 2, S - 14]) for (const y of [14, S / 2 - 14, S / 2 + 14, S - 14]) { c.fillStyle = g(90); c.beginPath(); c.arc(x, y, 4, 0, TAU); c.fill(); c.fillStyle = g(240); c.beginPath(); c.arc(x - 1, y - 1, 2, 0, TAU); c.fill(); }
      break;
    case 'plaster': fill(214); blot(40, 130, 255, 50, 0.16); speckle(900, 80, 255, 2, 0.25); for (let i = 0; i < 5; i++) { c.strokeStyle = g(80, 0.4); c.lineWidth = 1; let x = R() * S, y = R() * S; c.beginPath(); c.moveTo(x, y); for (let k = 0; k < 7; k++) { x += R() * 26 - 13; y += R() * 22; c.lineTo(x, y); } c.stroke(); } break;
    case 'tile': for (let y = 0; y < 4; y++) for (let x = 0; x < 4; x++) { c.fillStyle = g((x + y) % 2 ? 228 : 150); c.fillRect(x * 64, y * 64, 64, 64); c.strokeStyle = g(80); c.lineWidth = 2; c.strokeRect(x * 64, y * 64, 64, 64); } blot(18, 60, 255, 40, 0.12); break;
    case 'marble': fill(232); for (let i = 0; i < 14; i++) { c.strokeStyle = g(140, 0.25); c.lineWidth = 1 + R() * 3; let x = R() * S, y = 0; c.beginPath(); c.moveTo(x, y); while (y < S) { x += R() * 40 - 18; y += 18 + R() * 20; c.lineTo(x, y); } c.stroke(); } c.strokeStyle = g(110); c.lineWidth = 2; c.strokeRect(0, 0, S, S); break;
    case 'roof': fill(100); for (let y = 0; y < 8; y++) for (let x = -1; x < 8; x++) { c.fillStyle = g(150 + R() * 80); c.beginPath(); c.roundRect((x + (y % 2) * 0.5) * 32 + 1, y * 32 - 6, 30, 36, 8); c.fill(); } break;
    case 'cloth': fill(215); for (let i = 0; i < S; i += 4) { c.fillStyle = g(150, 0.35); c.fillRect(i, 0, 1, S); c.fillRect(0, i, S, 1); } break;
    case 'paper': fill(215); for (let x = 0; x < 8; x++) { c.fillStyle = g(x % 2 ? 235 : 190); c.fillRect(x * 32, 0, 32, S); } for (let y = 0; y < 4; y++) for (let x = 0; x < 4; x++) { c.fillStyle = g(150, 0.6); c.beginPath(); c.arc(x * 64 + 16, y * 64 + 32, 7, 0, TAU); c.fill(); } blot(16, 60, 255, 44, 0.14); break;
    case 'lava': fill(110); blot(60, 40, 90, 34, 0.7); blot(34, 235, 255, 26, 0.8); break;
    case 'water': fill(200); for (let i = 0; i < 70; i++) { c.strokeStyle = g(255, 0.22); c.lineWidth = 1 + R() * 2; const x = R() * S, y = R() * S; c.beginPath(); c.ellipse(x, y, 10 + R() * 26, 3 + R() * 6, 0, 0, TAU); c.stroke(); } break;
    default: fill(230);
  }
  const t = new THREE.CanvasTexture(cv);
  t.wrapS = t.wrapT = THREE.RepeatWrapping;
  t.colorSpace = THREE.SRGBColorSpace;
  t.anisotropy = 8;
  texCache.set(kind, t);
  return t;
}

// ------------------------------------------------------------------ merged geometry ("parts" and static builds)
const baseGeo = {};
export function base(shape) {
  if (baseGeo[shape]) return baseGeo[shape];
  let g;
  switch (shape) {
    case 'sphere': g = new THREE.SphereGeometry(0.5, 14, 10); break;
    case 'cylinder': g = new THREE.CylinderGeometry(0.5, 0.5, 1, 16); break;
    case 'taper': g = new THREE.CylinderGeometry(0.34, 0.5, 1, 12); break;
    case 'cone': g = new THREE.ConeGeometry(0.5, 1, 16); break;
    case 'pyramid': g = new THREE.ConeGeometry(Math.SQRT1_2, 1, 4); g.rotateY(Math.PI / 4); break;
    case 'prism': { // gable roof: ridge along x
      const s = new THREE.Shape([new THREE.Vector2(-0.5, -0.5), new THREE.Vector2(0.5, -0.5), new THREE.Vector2(0, 0.5)]);
      g = new THREE.ExtrudeGeometry(s, { depth: 1, bevelEnabled: false }); g.translate(0, 0, -0.5); g.rotateY(Math.PI / 2); break;
    }
    case 'ring': g = new THREE.TorusGeometry(0.45, 0.05, 8, 28); g.rotateX(-Math.PI / 2); break;
    default: g = new THREE.BoxGeometry(1, 1, 1);
  }
  if (!g.index) { const n = g.attributes.position.count; g.setIndex([...Array(n).keys()]); }
  g.computeBoundingSphere();
  baseGeo[shape] = g;
  return g;
}
export const PART_SHAPES = new Set(['box', 'sphere', 'cylinder', 'taper', 'cone', 'pyramid', 'prism', 'ring']);

const _m = new THREE.Matrix4(), _q = new THREE.Quaternion(), _e = new THREE.Euler(), _p = new THREE.Vector3(), _s = new THREE.Vector3(), _v = new THREE.Vector3(), _n3 = new THREE.Matrix3(), _c = new THREE.Color();
export function itemMatrix(it, out = new THREE.Matrix4()) {
  const r = it.rot || [0, 0, 0];
  _q.setFromEuler(_e.set(r[0], r[1], r[2], 'YXZ'));
  return out.compose(_p.set(it.p[0], it.p[1], it.p[2]), _q, _s.set(it.size[0], it.size[1], it.size[2]));
}
/** Merge items into as few meshes as possible. Items: {shape, p, size, rot, color, tex, glow, metal, opacity, hide}. */
export function mergeItems(items) {
  const buckets = new Map();
  for (const it of items) {
    if (it.hide) continue;
    const key = [it.tex || '', it.glow ? 1 : 0, it.metal ? 1 : 0, it.opacity ?? 1].join('|');
    let b = buckets.get(key);
    if (!b) buckets.set(key, b = { it, pos: [], nor: [], uv: [], col: [], idx: [], n: 0 });
    const g = base(it.shape), P = g.attributes.position, N = g.attributes.normal;
    itemMatrix(it, _m); _n3.getNormalMatrix(_m);
    _c.set(it.color || '#ffffff');
    const T = TILE[it.tex] || 2, round = it.shape === 'cylinder' || it.shape === 'taper' || it.shape === 'cone' || it.shape === 'sphere';
    for (let i = 0; i < P.count; i++) {
      const lx = P.getX(i), ly = P.getY(i), lz = P.getZ(i), nx = N.getX(i), ny = N.getY(i), nz = N.getZ(i);
      _v.set(lx, ly, lz).applyMatrix4(_m); b.pos.push(_v.x, _v.y, _v.z);
      _v.set(nx, ny, nz).applyMatrix3(_n3).normalize(); b.nor.push(_v.x, _v.y, _v.z);
      const wx = lx * it.size[0] + (it.rot ? 0 : it.p[0]), wy = ly * it.size[1] + (it.rot ? 0 : it.p[1]), wz = lz * it.size[2] + (it.rot ? 0 : it.p[2]);
      let u, v;
      if (round && Math.abs(ny) < 0.9) { u = g.attributes.uv.getX(i) * Math.max(1, Math.round(Math.PI * it.size[0] / T)) * T; v = wy; }
      else if (Math.abs(ny) > 0.7) { u = wx; v = wz; } else if (Math.abs(nx) > Math.abs(nz)) { u = wz; v = wy; } else { u = wx; v = wy; }
      b.uv.push(u / T, v / T);
      b.col.push(_c.r, _c.g, _c.b);
    }
    const I = g.index;
    for (let i = 0; i < I.count; i++) b.idx.push(I.getX(i) + b.n);
    b.n += P.count;
  }
  const out = [];
  for (const b of buckets.values()) {
    const g = new THREE.BufferGeometry();
    g.setAttribute('position', new THREE.Float32BufferAttribute(b.pos, 3));
    g.setAttribute('normal', new THREE.Float32BufferAttribute(b.nor, 3));
    g.setAttribute('uv', new THREE.Float32BufferAttribute(b.uv, 2));
    g.setAttribute('color', new THREE.Float32BufferAttribute(b.col, 3));
    g.setIndex(b.idx);
    out.push({ geometry: g, material: sharedMaterial(b.it) });
  }
  return out;
}
const mats = new Map();
export function sharedMaterial({ tex, glow, metal, opacity = 1 }) {
  const key = [tex || '', !!glow, !!metal, opacity].join('|');
  let m = mats.get(key);
  if (m) return m;
  const common = { vertexColors: true, transparent: opacity < 1, opacity, depthWrite: opacity >= 1 };
  if (tex === 'lava' || tex === 'water') common.map = texture(tex).clone();      // own offset: it flows
  else if (tex) common.map = texture(tex);
  if (glow) m = new THREE.MeshBasicMaterial({ ...common, toneMapped: false });
  else {
    m = new THREE.MeshStandardMaterial({ ...common, roughness: metal ? 0.34 : tex === 'marble' ? 0.35 : tex === 'water' ? 0.15 : 0.86, metalness: metal ? 0.55 : 0 });
    if (tex && tex !== 'water') { m.bumpMap = common.map; m.bumpScale = tex === 'grass' || tex === 'snow' ? 0.8 : 2.2; }
  }
  m.userData.flow = tex === 'lava' || tex === 'water' ? (tex === 'lava' ? 0.012 : 0.03) : 0;
  mats.set(key, m);
  return m;
}
export function partsGroup(items, castShadow = true) {
  const g = new THREE.Group();
  for (const { geometry, material } of mergeItems(items)) {
    const m = new THREE.Mesh(geometry, material);
    m.castShadow = castShadow && !material.transparent && !material.isMeshBasicMaterial;
    m.receiveShadow = true;
    m.userData.sharedMat = true; m.userData.ownGeo = true;
    g.add(m);
  }
  return g;
}

/** Many invisible colliders behind one object: a flat box test first, exact mesh tests only for what is close to the ray. */
const colliderMat = new THREE.MeshBasicMaterial({ side: THREE.FrontSide });
export class ColliderSet extends THREE.Object3D {
  constructor(items) {
    super();
    this.name = 'mg:colliders';
    this.items = [];
    const B = [], bb = new THREE.Box3();
    for (const it of items) {
      const m = new THREE.Mesh(base(it.shape), colliderMat);
      m.matrixAutoUpdate = false; itemMatrix(it, m.matrix); m.matrixWorld.copy(m.matrix);
      if (!m.geometry.boundingBox) m.geometry.computeBoundingBox();
      bb.copy(m.geometry.boundingBox).applyMatrix4(m.matrixWorld);
      B.push(bb.min.x, bb.min.y, bb.min.z, bb.max.x, bb.max.y, bb.max.z);
      this.items.push(m);
    }
    this.B = new Float32Array(B);
  }
  raycast(rc, hits) {
    const o = rc.ray.origin, d = rc.ray.direction, B = this.B, far = rc.far, ix = 1 / d.x, iy = 1 / d.y, iz = 1 / d.z;
    for (let i = 0, k = 0; i < this.items.length; i++, k += 6) {
      const x0 = d.x === 0 ? (o.x < B[k] - 1e-3 || o.x > B[k + 3] + 1e-3 ? NaN : -Infinity) : ((ix > 0 ? B[k] : B[k + 3]) - o.x) * ix;
      if (x0 !== x0) continue;
      const x1 = d.x === 0 ? Infinity : ((ix > 0 ? B[k + 3] : B[k]) - o.x) * ix;
      const y0 = d.y === 0 ? (o.y < B[k + 1] - 1e-3 || o.y > B[k + 4] + 1e-3 ? NaN : -Infinity) : ((iy > 0 ? B[k + 1] : B[k + 4]) - o.y) * iy;
      if (y0 !== y0) continue;
      const y1 = d.y === 0 ? Infinity : ((iy > 0 ? B[k + 4] : B[k + 1]) - o.y) * iy;
      const z0 = d.z === 0 ? (o.z < B[k + 2] - 1e-3 || o.z > B[k + 5] + 1e-3 ? NaN : -Infinity) : ((iz > 0 ? B[k + 2] : B[k + 5]) - o.z) * iz;
      if (z0 !== z0) continue;
      const z1 = d.z === 0 ? Infinity : ((iz > 0 ? B[k + 5] : B[k + 2]) - o.z) * iz;
      const t0 = Math.max(x0, y0, z0, 0), t1 = Math.min(x1, y1, z1);
      if (t0 > t1 + 1e-3 || t0 > far) continue;
      this.items[i].raycast(rc, hits);
    }
  }
}

// ------------------------------------------------------------------ particles
class Particles {
  constructor(max, additive) {
    this.max = max; this.list = [];
    const g = new THREE.BufferGeometry();
    this.pos = new Float32Array(max * 3); this.col = new Float32Array(max * 4); this.size = new Float32Array(max);
    g.setAttribute('position', new THREE.BufferAttribute(this.pos, 3).setUsage(THREE.DynamicDrawUsage));
    g.setAttribute('acol', new THREE.BufferAttribute(this.col, 4).setUsage(THREE.DynamicDrawUsage));
    g.setAttribute('asize', new THREE.BufferAttribute(this.size, 1).setUsage(THREE.DynamicDrawUsage));
    g.setDrawRange(0, 0);
    const m = new THREE.ShaderMaterial({
      uniforms: { h: { value: 700 } }, transparent: true, depthWrite: false,
      blending: additive ? THREE.AdditiveBlending : THREE.NormalBlending,
      vertexShader: 'attribute vec4 acol; attribute float asize; uniform float h; varying vec4 vC; void main(){ vC=acol; vec4 mv=modelViewMatrix*vec4(position,1.0); gl_PointSize=clamp(asize*h*projectionMatrix[1][1]*0.5/max(0.1,-mv.z),1.0,400.0); gl_Position=projectionMatrix*mv; }',
      fragmentShader: `varying vec4 vC; void main(){ float d=length(gl_PointCoord-0.5)*2.0; float a=${additive ? 'pow(max(0.0,1.0-d),1.5)' : 'smoothstep(1.0,0.55,d)'}; if(a*vC.a<0.01) discard; gl_FragColor=vec4(vC.rgb,a*vC.a); #include <colorspace_fragment>\n }`,
    });
    // `#include` must start its own line
    m.fragmentShader = m.fragmentShader.replace('; #include', ';\n#include');
    this.points = new THREE.Points(g, m); this.points.frustumCulled = false; this.points.renderOrder = 5;
  }
  add(o) { if (this.list.length >= this.max) this.list.splice(0, 20); this.list.push(o); }
  update(dt, viewH) {
    const L = this.list;
    let n = 0;
    for (let i = 0; i < L.length; i++) {
      const p = L[i];
      p.t += dt;
      if (p.t >= p.life) continue;
      p.vy -= p.g * dt;
      const dr = Math.exp(-p.drag * dt); p.vx *= dr; p.vy *= dr; p.vz *= dr;
      p.x += p.vx * dt; p.y += p.vy * dt; p.z += p.vz * dt;
      if (p.floor !== undefined && p.y < p.floor) { p.y = p.floor; p.vx = p.vz = p.vy = 0; }
      const k = p.t / p.life;
      this.pos[n * 3] = p.x; this.pos[n * 3 + 1] = p.y; this.pos[n * 3 + 2] = p.z;
      const c = p.c, e = p.c2 || c;
      this.col[n * 4] = c[0] + (e[0] - c[0]) * k; this.col[n * 4 + 1] = c[1] + (e[1] - c[1]) * k; this.col[n * 4 + 2] = c[2] + (e[2] - c[2]) * k;
      this.col[n * 4 + 3] = p.a * (k < 0.1 && p.soft ? k * 10 : 1) * (k > 0.6 ? (1 - k) / 0.4 : 1);
      this.size[n] = p.s + (p.s2 - p.s) * k;
      L[n++] = p;
    }
    L.length = n;
    const g = this.points.geometry;
    g.setDrawRange(0, n);
    if (n) for (const k of ['position', 'acol', 'asize']) { const a = g.attributes[k]; a.clearUpdateRanges(); a.addUpdateRange(0, n * a.itemSize); a.needsUpdate = true; }
    this.points.material.uniforms.h.value = viewH;
    this.points.visible = n > 0;
  }
}
const rgb = (hex) => { _c.set(hex); return [_c.r, _c.g, _c.b]; };

// kind -> burst recipe
const FX = {
  blood:  { n: 16, c: '#8d0a0a', c2: '#4a0404', sp: 3.4, up: 1.6, g: 11, life: [0.35, 0.8], s: [0.05, 0.13], s2: 0.6, a: 0.95, splat: 1, mist: '#7a0808' },
  gore:   { n: 46, c: '#9a0c0c', c2: '#3f0303', sp: 5.6, up: 3.4, g: 12, life: [0.5, 1.2], s: [0.07, 0.24], s2: 0.7, a: 1, splat: 4, mist: '#7a0808' },
  goo:    { n: 26, c: '#8fe03a', c2: '#3b6b12', sp: 4, up: 2, g: 10, life: [0.4, 0.9], s: [0.06, 0.18], s2: 0.6, a: 0.95, splat: 2, splatC: '#6fbf2a' },
  spark:  { n: 10, add: 1, c: '#ffd98a', c2: '#ff7a1a', sp: 5, up: 1, g: 8, life: [0.12, 0.4], s: [0.05, 0.1], s2: 0.2, a: 1 },
  dust:   { n: 12, c: '#b7a88c', sp: 1.5, up: 0.8, g: -0.3, drag: 2, life: [0.5, 1.1], s: [0.25, 0.5], s2: 2, a: 0.35, soft: 1 },
  smoke:  { n: 10, c: '#4a4a4a', sp: 0.8, up: 1.2, g: -1, drag: 1, life: [0.8, 1.8], s: [0.4, 0.8], s2: 2.4, a: 0.4, soft: 1 },
  fire:   { n: 14, add: 1, c: '#ffb347', c2: '#d42a00', sp: 0.9, up: 1.8, g: -2, drag: 1, life: [0.3, 0.8], s: [0.25, 0.5], s2: 0.3, a: 0.8 },
  magic:  { n: 22, add: 1, c: '#9fd8ff', c2: '#3a5bff', sp: 2.4, up: 1, g: -0.6, drag: 2, life: [0.4, 1], s: [0.08, 0.2], s2: 0.3, a: 1 },
  heal:   { n: 18, add: 1, c: '#8bff9d', c2: '#1fbf55', sp: 0.7, up: 1.6, g: -1.4, drag: 1, life: [0.6, 1.2], s: [0.08, 0.2], s2: 0.4, a: 1 },
  gold:   { n: 14, add: 1, c: '#ffe08a', c2: '#c98a10', sp: 1.8, up: 2.6, g: 6, life: [0.4, 0.9], s: [0.07, 0.14], s2: 0.6, a: 1 },
  shock:  { n: 20, add: 1, c: '#c9f0ff', c2: '#2a8bff', sp: 5, up: 1, g: 0, drag: 3, life: [0.1, 0.35], s: [0.06, 0.14], s2: 0.3, a: 1 },
  ice:    { n: 24, c: '#dff6ff', c2: '#8fc9e8', sp: 4, up: 1.8, g: 9, life: [0.4, 0.9], s: [0.06, 0.18], s2: 0.5, a: 0.95 },
  splinter: { n: 14, c: '#9a6f42', c2: '#5a3d20', sp: 3.6, up: 2, g: 10, life: [0.4, 0.9], s: [0.06, 0.15], s2: 0.9, a: 1 },
  rubble: { n: 40, c: '#9a9488', c2: '#5e594f', sp: 5.5, up: 4, g: 12, life: [0.6, 1.4], s: [0.1, 0.32], s2: 0.9, a: 1 },
};
export const FX_KINDS = new Set([...Object.keys(FX), 'explosion', 'ring', 'warn', 'bolt', 'lob', 'splat', 'muzzle', 'bullet', 'num', 'shake']);

function splatTexture() {
  const S = 128, cv = document.createElement('canvas'); cv.width = cv.height = S;
  const c = cv.getContext('2d'); c.fillStyle = '#fff';
  const blob = (x, y, r) => { c.beginPath(); c.arc(x, y, r, 0, TAU); c.fill(); };
  blob(64, 64, 26);
  for (let i = 0; i < 26; i++) { const a = i / 26 * TAU + Math.sin(i * 9.1), d = 20 + (i * 37 % 34), r = 2 + (i * 53 % 9) * (1 - d / 74); blob(64 + Math.cos(a) * d, 64 + Math.sin(a) * d, r + 1.5); if (i % 3 === 0) { c.lineWidth = r; c.strokeStyle = '#fff'; c.beginPath(); c.moveTo(64, 64); c.lineTo(64 + Math.cos(a) * d, 64 + Math.sin(a) * d); c.stroke(); } }
  return new THREE.CanvasTexture(cv);
}

export class Effects {
  constructor({ root, camera, world }) {
    Object.assign(this, { camera, world });
    this.group = new THREE.Group(); this.group.name = 'mgfx'; root.add(this.group);
    this.root = root;
    this.solid = new Particles(2200, false); this.glow = new Particles(2600, true);
    this.group.add(this.solid.points, this.glow.points);
    const q = new THREE.PlaneGeometry(1, 1); q.rotateX(-Math.PI / 2);
    this.splats = new THREE.InstancedMesh(q, new THREE.MeshStandardMaterial({ map: splatTexture(), transparent: true, depthWrite: false, roughness: 0.35, polygonOffset: true, polygonOffsetFactor: -3, polygonOffsetUnits: -3 }), 140);
    this.splats.frustumCulled = false; this.splats.renderOrder = 2; this.splats.receiveShadow = true;
    this.splatData = Array.from({ length: 140 }, () => null); this.splatNext = 0;
    this.bullets = new THREE.InstancedMesh(new THREE.BoxGeometry(1, 1, 1), new THREE.MeshBasicMaterial({ color: 0xffffff, toneMapped: false, transparent: true, blending: THREE.AdditiveBlending, depthWrite: false }), 96);
    this.bullets.frustumCulled = false; this.bullets.renderOrder = 6;
    this.shots = [];
    for (let i = 0; i < 140; i++) { this.splats.setMatrixAt(i, _m.makeScale(0, 0, 0)); this.splats.setColorAt(i, _c.set('#fff')); }
    for (let i = 0; i < 96; i++) { this.bullets.setMatrixAt(i, _m.makeScale(0, 0, 0)); this.bullets.setColorAt(i, _c.set('#fff')); }
    this.group.add(this.splats, this.bullets);
    this.temps = [];           // short-lived meshes: {o, t, dur, step(k, o), end}
    this.emitters = new Map(); // build id -> [{p, size, color}]
    this.lamps = new Map();    // build id -> [{p, color, i, d}]
    this.pool = []; this.flashes = [];
    for (let i = 0; i < 6; i++) { const l = new THREE.PointLight(0xffffff, 0, 16, 1.6); this.pool.push(l); this.group.add(l); }
    for (let i = 0; i < 2; i++) { const l = new THREE.PointLight(0xffffff, 0, 18, 1.6); l.userData.t = 0; this.flashes.push(l); this.group.add(l); }
    this.lampT = 0; this.weather = null; this.time = 0; this.shake = 0; this.nums = 0;
  }
  dispose() {
    this.root.remove(this.group);
    this.group.traverse((o) => { if (o.isPoints) { o.geometry.dispose(); o.material.dispose(); } });
    for (const im of [this.splats, this.bullets]) { im.geometry.dispose(); im.material.map?.dispose(); im.material.dispose(); im.dispose(); }
    for (const t of this.temps) disposeTemp(t.o);
  }
  setFixtures(id, fires, lamps) { if (fires.length) this.emitters.set(id, fires); else this.emitters.delete(id); if (lamps.length) this.lamps.set(id, lamps); else this.lamps.delete(id); this.lampT = 0; }

  burst(r, p, o = {}) {
    const sys = r.add ? this.glow : this.solid;
    const c = rgb(o.color || r.c), c2 = o.color ? c.map((v) => v * 0.35) : (r.c2 ? rgb(r.c2) : null);
    const scale = o.scale || 1, n = Math.min(90, Math.round(r.n * (o.count || 1)));
    const d = o.dir;
    for (let i = 0; i < n; i++) {
      const a = rand(TAU), u = rand(-0.5, 1), k = Math.sqrt(1 - Math.min(1, u * u)), sp = r.sp * rand(0.3, 1) * Math.sqrt(scale);
      const spread = (o.radius || 0) * Math.sqrt(Math.random()), a2 = rand(TAU);
      const s = rand(r.s[0], r.s[1]) * scale;
      sys.add({ x: p[0] + Math.cos(a2) * spread, y: p[1], z: p[2] + Math.sin(a2) * spread, vx: Math.cos(a) * k * sp + (d ? d[0] * r.sp : 0), vy: u * sp * 0.6 + r.up * rand(0.4, 1.2) + (d ? d[1] * r.sp : 0), vz: Math.sin(a) * k * sp + (d ? d[2] * r.sp : 0),
        g: r.g, drag: r.drag || 0.4, t: 0, life: rand(r.life[0], r.life[1]), s, s2: s * r.s2, c, c2, a: r.a, soft: r.soft });
    }
  }
  splat(p, size, color) {
    let y = null;
    try { y = this.world.getGroundHeight(p[0], p[2], p[1] + 0.2); } catch { /* ignore */ }
    if (y == null || p[1] - y > 6) return;
    const i = this.splatNext; this.splatNext = (i + 1) % this.splatData.length;
    this.splatData[i] = { x: p[0], y: y + 0.015 + (i % 12) * 0.0012, z: p[2], r: rand(TAU), s: size * rand(0.7, 1.3), t: 0 };
    this.splats.setColorAt(i, _c.set(color)); this.splats.instanceColor.needsUpdate = true;
  }
  flash(p, color, intensity, dur, dist = 14) {
    const l = this.flashes[0].userData.t <= this.flashes[1].userData.t ? this.flashes[0] : this.flashes[1];
    l.position.set(p[0], p[1], p[2]); l.color.set(color); l.distance = dist; l.userData = { t: dur, dur, i: intensity };
  }
  addShake(p, amount, reach = 30) {
    const d = p ? this.camera.position.distanceTo(_v.set(p[0], p[1], p[2])) : 0;
    this.shake = Math.min(1.2, this.shake + amount * Math.max(0, 1 - d / reach));
  }
  temp(o, dur, step, end) { this.group.add(o); if (this.temps.length > 80) { const t = this.temps.shift(); this.group.remove(t.o); disposeTemp(t.o); } this.temps.push({ o, t: 0, dur, step, end }); }

  /** Play one effect. `o` is sanitized: numbers finite, colors valid, vectors of 3. */
  play(kind, o) {
    const p = o.p || [0, 0, 0];
    const r = FX[kind];
    if (r) {
      this.burst(r, p, o);
      if (r.splat) for (let i = 0; i < r.splat; i++) this.splat([p[0] + rand(-0.6, 0.6) * Math.min(3, r.splat), p[1], p[2] + rand(-0.6, 0.6) * Math.min(3, r.splat)], r.splat > 1 ? 1.5 : 0.85, o.color || r.splatC || '#6d0505');
      if (r.mist) this.solid.add({ x: p[0], y: p[1], z: p[2], vx: 0, vy: 0.3, vz: 0, g: 0, drag: 1, t: 0, life: 0.4, s: 0.3, s2: 1.1, c: rgb(o.color || r.mist), a: 0.4, soft: 0 });
      return;
    }
    switch (kind) {
      case 'explosion': {
        const s = o.scale || 1, col = o.color;
        this.burst(FX.fire, p, { count: 4, scale: 2.2 * s, radius: s, color: col });
        this.burst(FX.spark, p, { count: 4, scale: 1.6 * s, color: col });
        this.burst(FX.smoke, p, { count: 1.6, scale: 1.8 * s, radius: s });
        this.flash(p, col || '#ffa04a', 70 * s, 0.45, 24); this.addShake(p, 0.6 * s, 34);
        this.play('ring', { p, r: 3 * s, dur: 0.45, color: col || '#ffb35a' });
        return;
      }
      case 'ring': {
        const m = new THREE.Mesh(ringGeo(), new THREE.MeshBasicMaterial({ color: o.color || '#ffffff', transparent: true, blending: THREE.AdditiveBlending, depthWrite: false, side: THREE.DoubleSide }));
        m.position.set(p[0], p[1] + 0.08, p[2]);
        const R = o.r || 3;
        this.temp(m, o.dur || 0.5, (k) => { const s = Math.max(0.01, R * k); m.scale.set(s, 1, s); m.material.opacity = 0.9 * (1 - k); });
        return;
      }
      case 'warn': {   // red circle that fills up: "leave this spot"
        const g = new THREE.Group(), R = o.r || 2, col = o.color || '#ff3b2f';
        const mk = (geo, op) => { const m = new THREE.Mesh(geo, new THREE.MeshBasicMaterial({ color: col, transparent: true, opacity: op, depthWrite: false, side: THREE.DoubleSide, polygonOffset: true, polygonOffsetFactor: -4, polygonOffsetUnits: -4 })); g.add(m); return m; };
        const edge = mk(ringGeo(), 0.95), fill = mk(discGeo(), 0.34);
        edge.scale.set(R, 1, R); g.position.set(p[0], p[1] + 0.07, p[2]);
        this.temp(g, o.dur || 1, (k) => { fill.scale.set(R * k, 1, R * k); edge.material.opacity = 0.55 + 0.4 * Math.sin(k * 40); });
        return;
      }
      case 'bolt': {   // lightning from p to `to`
        const to = o.to || [p[0], p[1] + 6, p[2]], pts = [], N = 12;
        for (let i = 0; i <= N; i++) { const k = i / N, w = i === 0 || i === N ? 0 : 0.35; pts.push(new THREE.Vector3(p[0] + (to[0] - p[0]) * k + rand(-w, w), p[1] + (to[1] - p[1]) * k + rand(-w, w), p[2] + (to[2] - p[2]) * k + rand(-w, w))); }
        const m = new THREE.Mesh(new THREE.TubeGeometry(new THREE.CatmullRomCurve3(pts, false, 'catmullrom', 0), 24, 0.05, 5), new THREE.MeshBasicMaterial({ color: o.color || '#bfe9ff', transparent: true, blending: THREE.AdditiveBlending, depthWrite: false, toneMapped: false }));
        m.userData.ownGeo = true;
        this.temp(m, o.dur || 0.22, (k) => { m.material.opacity = 1 - k; });
        this.flash(p, o.color || '#9fd8ff', 40, 0.2);
        return;
      }
      case 'lob': {    // something thrown in an arc from p to `to`
        const to = o.to || p, arc = o.r || 8, m = new THREE.Mesh(base('sphere'), new THREE.MeshStandardMaterial({ color: o.color || '#6d675c', emissive: o.glow ? new THREE.Color(o.color || '#ff8a2b') : new THREE.Color(0), emissiveIntensity: 1.4, roughness: 0.9 }));
        m.scale.setScalar(o.scale || 1); m.castShadow = true;
        const trail = o.glow ? FX.fire : null;
        this.temp(m, o.dur || 1, (k) => { m.position.set(p[0] + (to[0] - p[0]) * k, p[1] + (to[1] - p[1]) * k + Math.sin(Math.PI * k) * arc, p[2] + (to[2] - p[2]) * k); m.rotation.x += 0.2; if (trail && Math.random() < 0.7) this.burst(trail, m.position.toArray(), { count: 0.15, color: o.color, scale: o.scale || 1 }); });
        return;
      }
      case 'shake': this.addShake(o.p || null, o.amount ?? 0.4); return;
      case 'splat': this.splat(p, o.scale || 1, o.color || '#6d0505'); return;
      case 'muzzle': this.glow.add({ x: p[0], y: p[1], z: p[2], vx: 0, vy: 0, vz: 0, g: 0, drag: 0, t: 0, life: 0.06, s: 0.55 * (o.scale || 1), s2: 0.3, c: rgb(o.color || '#ffd27a'), a: 1 }); this.flash(p, o.color || '#ffcf7a', 14, 0.07, 11); return;
      case 'bullet': {
        const to = o.to || p, dx = to[0] - p[0], dy = to[1] - p[1], dz = to[2] - p[2], L = Math.hypot(dx, dy, dz);
        if (L < 0.05) return;
        if (this.shots.length > 95) this.shots.shift();
        this.shots.push({ p, d: [dx / L, dy / L, dz / L], L, v: o.speed || 85, t: 0, c: o.color || '#ffd884', w: 0.055 * (o.scale || 1), len: Math.min(L, 1.9 * (o.scale || 1)), hit: o.hit });
        return;
      }
      case 'num': {
        if (this.nums > 24 || !o.text) return;
        const s = numSprite(o.text, o.color || '#ffffff', o.scale || 1); s.position.set(p[0] + rand(-0.25, 0.25), p[1], p[2] + rand(-0.25, 0.25));
        const y0 = p[1]; this.nums++;
        this.temp(s, 0.85, (k) => { s.position.y = y0 + k * 0.9; s.material.opacity = k > 0.6 ? (1 - k) / 0.4 : 1; }, () => { this.nums--; });
        return;
      }
      default:
    }
  }

  update(dt) {
    this.time += dt;
    const cam = this.camera.position;
    for (const m of mats.values()) if (m.userData.flow && m.map) { m.map.offset.x = this.time * m.userData.flow; m.map.offset.y = Math.sin(this.time * 0.2) * 0.1; }
    // torches: flames only near the camera
    for (const list of this.emitters.values()) for (const e of list) {
      const d = Math.abs(e.p[0] - cam.x) + Math.abs(e.p[1] - cam.y) * 2 + Math.abs(e.p[2] - cam.z);
      if (d > 60 || Math.random() > dt * 22 * (d > 30 ? 0.4 : 1)) continue;
      const s = e.size;
      this.glow.add({ x: e.p[0] + rand(-0.09, 0.09) * s, y: e.p[1], z: e.p[2] + rand(-0.09, 0.09) * s, vx: rand(-0.15, 0.15), vy: rand(0.7, 1.4) * Math.sqrt(s), vz: rand(-0.15, 0.15), g: -0.6, drag: 0.6, t: 0, life: rand(0.3, 0.65), s: 0.34 * s, s2: 0.06 * s, c: e.c, c2: e.c2, a: 0.75 });
    }
    // the nearest lamps get the real lights
    this.lampT -= dt;
    if (this.lampT <= 0) {
      this.lampT = 0.35;
      const all = [];
      for (const list of this.lamps.values()) for (const l of list) { const d = (l.p[0] - cam.x) ** 2 + ((l.p[1] - cam.y) * 1.6) ** 2 + (l.p[2] - cam.z) ** 2; if (d < 60 * 60) all.push([d, l]); }
      all.sort((a, b) => a[0] - b[0]);
      const want = all.slice(0, this.pool.length).map((x) => x[1]);
      for (const L of this.pool) if (L.userData.src && !want.includes(L.userData.src)) L.userData.src = null;
      for (const l of want) if (!this.pool.some((L) => L.userData.src === l)) { const L = this.pool.find((x) => !x.userData.src); if (L) { L.userData.src = l; L.position.set(...l.p); L.color.set(l.color); L.distance = l.d; L.intensity = 0; } }
    }
    for (const L of this.pool) { const src = L.userData.src, tgt = src ? src.i * (0.9 + 0.1 * Math.sin(this.time * 11 + src.p[0] * 7) + 0.05 * Math.sin(this.time * 23)) : 0; L.intensity += (tgt - L.intensity) * Math.min(1, dt * 8); }
    for (const l of this.flashes) { if (l.userData.t > 0) { l.userData.t -= dt; l.intensity = Math.max(0, l.userData.i * l.userData.t / l.userData.dur); } else l.intensity = 0; }
    if (this.weather) this._weather(dt, cam);
    const h = this.viewH || 700;
    this.solid.update(dt, h); this.glow.update(dt, h);
    // blood pools: spread quickly, fade after a while
    for (let i = 0; i < this.splatData.length; i++) {
      const s = this.splatData[i]; if (!s) continue;
      s.t += dt;
      const k = Math.min(1, 0.35 + s.t * 3) * (s.t > 26 ? Math.max(0, 1 - (s.t - 26) / 4) : 1) * s.s;
      _q.setFromAxisAngle(_v.set(0, 1, 0), s.r); this.splats.setMatrixAt(i, _m.compose(_p.set(s.x, s.y, s.z), _q, _s.set(k, 1, k)));
      if (s.t > 30) this.splatData[i] = null;
    }
    this.splats.instanceMatrix.needsUpdate = true;
    // bullets in flight
    const S = this.shots;
    let n = 0;
    for (const b of S) {
      b.t += dt;
      const head = b.t * b.v;
      if (head >= b.L) {
        const e = [b.p[0] + b.d[0] * b.L, b.p[1] + b.d[1] * b.L, b.p[2] + b.d[2] * b.L], back = b.d.map((v) => -v * 0.5);
        if (b.hit === 'flesh') this.play('blood', { p: e, dir: b.d.map((v) => v * 0.7) });
        else if (b.hit === 'wall') { this.burst(FX.spark, e, { dir: back, count: 0.8 }); this.burst(FX.dust, e, { count: 0.3, scale: 0.6 }); }
        continue;
      }
      const tail = Math.max(0, head - b.len), mid = (head + tail) / 2, len = Math.max(0.05, head - tail);
      _q.setFromUnitVectors(_v.set(0, 0, 1), _s.set(...b.d));
      this.bullets.setMatrixAt(n, _m.compose(_p.set(b.p[0] + b.d[0] * mid, b.p[1] + b.d[1] * mid, b.p[2] + b.d[2] * mid), _q, _s.set(b.w, b.w, len)));
      this.bullets.setColorAt(n, _c.set(b.c));
      S[n++] = b;
    }
    S.length = n; this.bullets.count = n; this.bullets.instanceMatrix.needsUpdate = true; this.bullets.instanceColor.needsUpdate = true;
    for (let i = this.temps.length - 1; i >= 0; i--) {
      const t = this.temps[i]; t.t += dt;
      const k = Math.min(1, t.t / t.dur); t.step(k);
      if (k >= 1) { this.temps.splice(i, 1); this.group.remove(t.o); disposeTemp(t.o); t.end?.(); }
    }
    this.shake *= Math.exp(-dt * 5);
  }
  _weather(dt, cam) {
    const W = { snow: [70, '#ffffff', -1.6, 0.09, 5, 0], ash: [30, '#8a8a8a', -0.6, 0.08, 6, 0], ember: [34, '#ff8a2b', 1.1, 0.09, 4, 1], rain: [150, '#9fb8d8', -15, 0.05, 1, 0], leaf: [8, '#c9a13a', -0.9, 0.12, 7, 0], spore: [22, '#9be15d', 0.25, 0.07, 6, 1] }[this.weather];
    if (!W) return;
    let n = W[0] * dt; n = Math.floor(n) + (Math.random() < n % 1 ? 1 : 0);
    for (let i = 0; i < n; i++) (W[5] ? this.glow : this.solid).add({ x: cam.x + rand(-20, 20), y: cam.y + (W[2] < 0 ? rand(2, 12) : rand(-5, 4)), z: cam.z + rand(-20, 20), vx: rand(-0.8, 0.8), vy: W[2] * rand(0.7, 1.3), vz: rand(-0.8, 0.8), g: 0, drag: 0, t: 0, life: W[4], s: W[3], s2: W[3], c: rgb(W[1]), a: 0.8, soft: 1 });
  }
}
let _ring, _disc;
function ringGeo() { if (!_ring) { _ring = new THREE.RingGeometry(0.93, 1, 48); _ring.rotateX(-Math.PI / 2); } return _ring; }
function discGeo() { if (!_disc) { _disc = new THREE.CircleGeometry(1, 40); _disc.rotateX(-Math.PI / 2); } return _disc; }
function disposeTemp(o) { o.traverse((n) => { if (n.material) { n.material.map?.dispose(); n.material.dispose(); } if (n.userData.ownGeo) n.geometry.dispose(); }); }
function numSprite(text, color, scale) {
  const cv = document.createElement('canvas'); cv.width = 160; cv.height = 64;
  const c = cv.getContext('2d'); c.font = '800 44px system-ui, sans-serif'; c.textAlign = 'center'; c.textBaseline = 'middle';
  c.lineWidth = 8; c.strokeStyle = 'rgba(0,0,0,.75)'; c.strokeText(text, 80, 34); c.fillStyle = color; c.fillText(text, 80, 34);
  const t = new THREE.CanvasTexture(cv); t.colorSpace = THREE.SRGBColorSpace;
  const s = new THREE.Sprite(new THREE.SpriteMaterial({ map: t, transparent: true, depthTest: false, depthWrite: false })); s.scale.set(1.1 * scale, 0.44 * scale, 1); s.renderOrder = 20;
  return s;
}

// ------------------------------------------------------------------ sound (all synthesized, no files)
// recipe steps: n = filtered noise [type, f0, f1, Q], o = oscillator [wave, f0, f1]; v volume, d duration, w delay, a attack
const SND = {
  pistol: [{ n: ['lowpass', 5200, 500, 1], v: 0.5, d: 0.16 }, { o: ['square', 190, 50], v: 0.22, d: 0.09 }],
  shotgun: [{ n: ['lowpass', 3400, 200, 1], v: 0.85, d: 0.38 }, { o: ['sawtooth', 130, 35], v: 0.35, d: 0.2 }],
  rifle: [{ n: ['lowpass', 6500, 700, 1], v: 0.42, d: 0.12 }, { o: ['square', 150, 45], v: 0.2, d: 0.07 }],
  cannon: [{ n: ['lowpass', 2600, 120, 1], v: 0.95, d: 0.5 }, { o: ['sine', 110, 28], v: 0.6, d: 0.35 }],
  ray: [{ o: ['sawtooth', 1500, 180], v: 0.22, d: 0.26 }, { o: ['sine', 2400, 400], v: 0.18, d: 0.22 }],
  empty: [{ n: ['highpass', 3000, 3000, 1], v: 0.18, d: 0.03 }],
  reload: [{ n: ['bandpass', 2400, 1800, 6], v: 0.4, d: 0.05 }, { n: ['bandpass', 1600, 1300, 6], v: 0.45, d: 0.06, w: 0.22 }],
  swing: [{ n: ['bandpass', 500, 2600, 1.6], v: 0.4, d: 0.2, a: 0.06 }],
  heavy: [{ n: ['bandpass', 260, 1500, 1.4], v: 0.6, d: 0.34, a: 0.1 }],
  slash: [{ n: ['bandpass', 2600, 700, 1.2], v: 0.5, d: 0.13 }, { o: ['sine', 150, 60], v: 0.35, d: 0.11 }],
  clang: [{ o: ['triangle', 1850, 1700], v: 0.24, d: 0.5 }, { o: ['triangle', 2930, 2800], v: 0.16, d: 0.4 }, { n: ['highpass', 4000, 3000, 1], v: 0.24, d: 0.05 }],
  parry: [{ o: ['triangle', 2500, 2480], v: 0.3, d: 0.9 }, { o: ['sine', 3760, 3740], v: 0.22, d: 0.8 }, { n: ['highpass', 5000, 3000, 1], v: 0.4, d: 0.08 }],
  thud: [{ o: ['sine', 130, 40], v: 0.7, d: 0.2 }, { n: ['lowpass', 500, 100, 1], v: 0.4, d: 0.13 }],
  hurt: [{ o: ['sawtooth', 210, 90], v: 0.24, d: 0.2 }, { n: ['lowpass', 900, 200, 1], v: 0.4, d: 0.13 }],
  bow: [{ o: ['triangle', 520, 160], v: 0.24, d: 0.12 }, { n: ['bandpass', 2600, 900, 2], v: 0.24, d: 0.2 }],
  boom: [{ n: ['lowpass', 1500, 50, 1], v: 1, d: 0.95 }, { o: ['sine', 90, 22], v: 0.8, d: 0.7 }],
  crash: [{ n: ['lowpass', 2600, 160, 1], v: 0.8, d: 0.6 }, { n: ['bandpass', 1300, 600, 3], v: 0.4, d: 0.3, w: 0.12 }],
  groan: [{ o: ['sawtooth', 96, 66], v: 0.2, d: 0.9, a: 0.2, f: [520, 300], vib: 7 }],
  growl: [{ o: ['sawtooth', 70, 46], v: 0.34, d: 0.8, a: 0.08, f: [700, 260], vib: 18 }],
  roar: [{ o: ['sawtooth', 120, 44], v: 0.55, d: 1.7, a: 0.12, f: [1100, 260], vib: 24 }, { n: ['bandpass', 700, 220, 1], v: 0.55, d: 1.6, a: 0.15 }],
  screech: [{ o: ['sawtooth', 900, 420], v: 0.2, d: 0.7, a: 0.05, f: [2600, 1200], vib: 60 }],
  spit: [{ n: ['bandpass', 900, 300, 2], v: 0.5, d: 0.26 }, { o: ['sine', 330, 120], v: 0.24, d: 0.2 }],
  sizzle: [{ n: ['highpass', 3000, 5000, 1], v: 0.2, d: 0.6 }],
  fire: [{ n: ['bandpass', 420, 900, 0.8], v: 0.5, d: 0.55, a: 0.1 }],
  zap: [{ o: ['square', 1400, 90], v: 0.16, d: 0.18 }, { n: ['highpass', 3500, 2000, 1], v: 0.3, d: 0.14 }],
  freeze: [{ o: ['sine', 1900, 2700], v: 0.18, d: 0.5 }, { n: ['highpass', 5000, 7000, 1], v: 0.2, d: 0.35 }],
  coin: [{ o: ['square', 988, 988], v: 0.1, d: 0.07 }, { o: ['square', 1319, 1319], v: 0.1, d: 0.22, w: 0.07 }],
  buy: [{ o: ['triangle', 660, 660], v: 0.2, d: 0.1 }, { o: ['triangle', 880, 880], v: 0.2, d: 0.1, w: 0.09 }, { o: ['triangle', 1320, 1320], v: 0.2, d: 0.3, w: 0.18 }],
  deny: [{ o: ['square', 190, 150], v: 0.14, d: 0.2 }],
  heal: [{ o: ['sine', 520, 1040], v: 0.24, d: 0.5, a: 0.1 }],
  board: [{ o: ['triangle', 240, 110], v: 0.45, d: 0.08 }, { n: ['bandpass', 1600, 900, 3], v: 0.4, d: 0.06 }],
  wood: [{ n: ['bandpass', 800, 300, 2], v: 0.7, d: 0.2 }, { o: ['triangle', 170, 70], v: 0.4, d: 0.12 }],
  door: [{ n: ['lowpass', 320, 140, 2], v: 0.8, d: 1.5, a: 0.2 }, { o: ['sine', 60, 40], v: 0.5, d: 1.4, a: 0.2 }],
  horn: [{ o: ['sawtooth', 146, 147], v: 0.24, d: 1.6, a: 0.25, f: [900, 700] }, { o: ['sawtooth', 220, 220], v: 0.18, d: 1.6, a: 0.3, f: [900, 700] }],
  fanfare: [{ o: ['sawtooth', 294, 294], v: 0.16, d: 0.2, f: [1800, 1500] }, { o: ['sawtooth', 392, 392], v: 0.16, d: 0.2, w: 0.2, f: [1800, 1500] }, { o: ['sawtooth', 494, 494], v: 0.16, d: 0.2, w: 0.4, f: [1800, 1500] }, { o: ['sawtooth', 587, 587], v: 0.2, d: 1.1, w: 0.6, f: [2000, 1300] }, { o: ['sawtooth', 392, 392], v: 0.14, d: 1.1, w: 0.6, f: [1800, 1300] }],
  bell: [{ o: ['sine', 220, 218], v: 0.4, d: 2.6 }, { o: ['sine', 523, 520], v: 0.2, d: 1.8 }, { o: ['sine', 880, 876], v: 0.12, d: 1.2 }],
  death: [{ o: ['sawtooth', 220, 50], v: 0.3, d: 1.2, f: [900, 200] }, { o: ['sine', 110, 40], v: 0.4, d: 1.3 }],
  step: [{ n: ['lowpass', 420, 160, 1], v: 0.2, d: 0.07 }],
  thunder: [{ n: ['lowpass', 700, 40, 1], v: 1, d: 2.6, a: 0.05 }],
  magic: [{ o: ['sine', 440, 1300], v: 0.2, d: 0.4, a: 0.05 }, { o: ['triangle', 660, 1980], v: 0.12, d: 0.4, a: 0.1 }],
};
export const SOUND_NAMES = new Set(Object.keys(SND));
// mood -> step length, drum pattern (x = big, o = small), drone notes, melody pool
const MUSIC = {
  camp: { step: 0.36, drum: '................', drone: [98, 147], notes: [294, 330, 392, 440, 587], every: 3, vol: 0.5 },
  siege: { step: 0.2, drum: 'x..ox.o.x..ox.oo', drone: [73, 110], notes: [220, 262, 294, 330], every: 8, vol: 0.8 },
  boss: { step: 0.155, drum: 'x.oxx.oxx.oxxxoo', drone: [55, 82], notes: [220, 233, 330, 349], every: 4, vol: 1 },
  dread: { step: 0.5, drum: 'x.......o.......', drone: [49, 52], notes: [311, 370, 415], every: 7, vol: 0.7 },
  horde: { step: 0.19, drum: 'x...x..ox...x.oo', drone: [55, 58], notes: [208, 220, 311], every: 8, vol: 0.85 },
};
export const MUSIC_NAMES = new Set(Object.keys(MUSIC));

export class Sound {
  constructor(camera) { this.camera = camera; this.on = true; try { this.on = localStorage.getItem('hangout.gameSound') !== '0'; } catch { /* ignore */ } this.active = 0; this.mood = null; }
  _ctx() {
    if (!this.ctx) {
      const AC = window.AudioContext || window.webkitAudioContext;
      if (!AC) return null;
      const c = this.ctx = new AC();
      this.master = c.createGain(); this.master.gain.value = this.on ? 0.55 : 0;
      const comp = c.createDynamicsCompressor(); this.master.connect(comp); comp.connect(c.destination);
      this.noise = c.createBuffer(1, c.sampleRate * 2, c.sampleRate);
      const d = this.noise.getChannelData(0); for (let i = 0; i < d.length; i++) d[i] = Math.random() * 2 - 1;
    }
    if (this.ctx.state === 'suspended') this.ctx.resume().catch(() => {});
    return this.ctx;
  }
  setOn(v) { this.on = !!v; try { localStorage.setItem('hangout.gameSound', v ? '1' : '0'); } catch { /* ignore */ } if (this.master) this.master.gain.setTargetAtTime(v ? 0.55 : 0, this.ctx.currentTime, 0.05); }
  play(name, { p, vol = 1, rate = 1 } = {}) {
    const rec = SND[name];
    if (!rec || !this.on || this.active > 36) return;
    const c = this._ctx(); if (!c) return;
    let v = vol, pan = 0;
    if (p) {
      _v.set(p[0], p[1], p[2]); const d = this.camera.position.distanceTo(_v);
      if (d > 60) return;
      v *= 1 / (1 + (d / 9) ** 1.5);
      _v.applyMatrix4(this.camera.matrixWorldInverse); pan = clamp(_v.x / Math.max(3, d), -0.8, 0.8);
    }
    if (v < 0.012) return;
    this._run(rec, c.currentTime + 0.002, v, rate * rand(0.94, 1.06), pan);
  }
  _run(rec, t0, vol, rate, pan) {
    const c = this.ctx, out = c.createStereoPanner(); out.pan.value = pan; out.connect(this.master);
    let left = rec.length; this.active++;
    for (const s of rec) {
      const t = t0 + (s.w || 0), end = t + s.d, g = c.createGain();
      g.gain.setValueAtTime(0.0001, t); g.gain.linearRampToValueAtTime(s.v * vol, t + (s.a || 0.004)); g.gain.exponentialRampToValueAtTime(0.0001, end);
      let src;
      if (s.n) {
        src = c.createBufferSource(); src.buffer = this.noise; src.loop = true;
        const f = c.createBiquadFilter(); f.type = s.n[0]; f.Q.value = s.n[3]; f.frequency.setValueAtTime(s.n[1] * rate, t); f.frequency.exponentialRampToValueAtTime(s.n[2] * rate, end);
        src.connect(f); f.connect(g); src.start(t, Math.random());
      } else {
        src = c.createOscillator(); src.type = s.o[0]; src.frequency.setValueAtTime(s.o[1] * rate, t); src.frequency.exponentialRampToValueAtTime(s.o[2] * rate, end);
        if (s.vib) { const l = c.createOscillator(), lg = c.createGain(); l.frequency.value = s.vib; lg.gain.value = s.o[1] * 0.14; l.connect(lg); lg.connect(src.frequency); l.start(t); l.stop(end); }
        if (s.f) { const f = c.createBiquadFilter(); f.type = 'lowpass'; f.Q.value = 4; f.frequency.setValueAtTime(s.f[0], t); f.frequency.exponentialRampToValueAtTime(s.f[1], end); src.connect(f); f.connect(g); } else src.connect(g);
        src.start(t);
      }
      src.stop(end + 0.02); g.connect(out);
      src.onended = () => { g.disconnect(); if (--left === 0) { out.disconnect(); this.active--; } };
    }
  }
  music(mood) {
    if (mood === this.mood) return;
    this.mood = mood; clearInterval(this.timer); this.timer = null;
    if (this.drone) { const d = this.drone, t = this.ctx.currentTime; d.g.gain.setTargetAtTime(0.0001, t, 0.5); d.os.forEach((o) => o.stop(t + 2.5)); this.drone = null; }
    const M = MUSIC[mood]; if (!M) return;
    const c = this._ctx(); if (!c) return;
    const g = c.createGain(); g.gain.value = 0.0001; g.gain.setTargetAtTime(0.07 * M.vol, c.currentTime, 1.2);
    const f = c.createBiquadFilter(); f.type = 'lowpass'; f.frequency.value = 420; f.connect(g); g.connect(this.master);
    const os = M.drone.flatMap((hz) => [hz, hz * 1.006]).map((hz) => { const o = c.createOscillator(); o.type = 'sawtooth'; o.frequency.value = hz; o.connect(f); o.start(); return o; });
    this.drone = { g, os };
    let next = c.currentTime + 0.2, i = 0;
    this.timer = setInterval(() => {
      if (!this.on || c.state !== 'running') { next = c.currentTime + 0.1; return; }
      if (next < c.currentTime) next = c.currentTime + 0.02;
      while (next < c.currentTime + 0.5) {
        const d = M.drum[i % M.drum.length], a = this.active;
        if (d === 'x') this._run([{ o: ['sine', 92, 34], v: 0.5, d: 0.36 }, { n: ['lowpass', 380, 90, 1], v: 0.24, d: 0.12 }], next, 0.6 * M.vol, 1, 0);
        if (d === 'o') this._run([{ o: ['sine', 170, 80], v: 0.3, d: 0.16 }], next, 0.5 * M.vol, 1, 0.2);
        if (i % M.every === 0 && Math.random() < 0.6) { const hz = M.notes[Math.floor(Math.random() * M.notes.length)]; this._run([{ o: ['triangle', hz, hz * 0.998], v: 0.12, d: M.step * 6, a: 0.05, f: [1500, 500] }], next, 0.55 * M.vol, 1, rand(-0.3, 0.3)); }
        this.active = a; next += M.step; i++;
      }
    }, 150);
  }
  stop() { this.music(null); this.active = 0; }
}

// ------------------------------------------------------------------ screen overlay
export class ScreenFX {
  constructor() {
    const e = this.el = document.createElement('div'); e.className = 'mg-screen hidden';
    e.innerHTML = '<canvas class="mg-hurt"></canvas><div class="mg-flash"></div><div class="mg-cross"><i></i><i></i><i></i><i></i><b></b></div><div class="mg-hitm"></div>';
    document.body.appendChild(e);
    [this.hurtEl, this.flashEl, this.cross, this.hitEl] = e.children;
    this.hurt = 0; this.low = 0; this.hitT = 0; this.flashT = 0;
    const cv = this.hurtEl, W = cv.width = 512, H = cv.height = 288, c = cv.getContext('2d');
    const gr = c.createRadialGradient(W / 2, H / 2, H * 0.34, W / 2, H / 2, W * 0.58); gr.addColorStop(0, 'rgba(120,0,0,0)'); gr.addColorStop(1, 'rgba(120,0,0,.85)'); c.fillStyle = gr; c.fillRect(0, 0, W, H);
    for (let i = 0; i < 90; i++) { const a = i * 2.4, r = 0.86 + (i * 17 % 30) / 90, x = W / 2 + Math.cos(a) * W / 2 * r, y = H / 2 + Math.sin(a) * H / 2 * r; c.fillStyle = `rgba(${90 + i % 50},0,0,.75)`; c.beginPath(); c.arc(x, y, 2 + i * 13 % 14, 0, TAU); c.fill(); }
  }
  set(o) {
    this.el.classList.remove('hidden');
    if ('cross' in o) { this.cross.dataset.type = o.cross || 'none'; }
    if ('spread' in o) this.cross.style.setProperty('--gap', clamp(o.spread, 2, 60) + 'px');
    if ('color' in o) this.cross.style.setProperty('--col', o.color);
    if (o.hurt) this.hurt = Math.min(1, this.hurt + o.hurt);
    if ('low' in o) this.low = clamp(o.low, 0, 1);
    if (o.hit) { this.hitT = 0.16; this.hitEl.style.color = o.hit === 'kill' ? '#ff4b3a' : o.hit === 'head' ? '#ffd23a' : '#ffffff'; }
    if (o.flash) { this.flashT = 0.35; this.flashEl.style.background = o.flash; }
  }
  update(dt) {
    this.hurt = Math.max(0, this.hurt - dt * 0.9); this.hitT = Math.max(0, this.hitT - dt); this.flashT = Math.max(0, this.flashT - dt);
    const h = Math.max(this.hurt, this.low).toFixed(2); if (h !== this._h) { this._h = h; this.hurtEl.style.opacity = h; }
    this.hitEl.style.opacity = this.hitT > 0 ? 1 : 0; this.flashEl.style.opacity = (this.flashT / 0.35 * 0.5).toFixed(2);
  }
  reset() { this.hurt = this.low = this.hitT = this.flashT = 0; this.cross.dataset.type = 'none'; this.el.classList.add('hidden'); }
}
