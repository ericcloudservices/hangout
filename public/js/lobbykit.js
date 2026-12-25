// lobbykit.js — the toolbox behind the lobby map (lobby.js): a low-poly mesh builder with baked lantern light,
// simple collision shapes, and the animated materials (foliage, water, waterfalls, fire, particles, portals).
import * as THREE from 'three';

export const IS_MOBILE = typeof navigator !== 'undefined' && /Mobi|Android|iPhone|iPad|iPod/i.test(navigator.userAgent || '');
export const TAU = Math.PI * 2;
export const clamp = (v, a, b) => Math.max(a, Math.min(b, v));
export const lerp = (a, b, k) => a + (b - a) * k;
export const smooth = (a, b, v) => { const k = clamp((v - a) / (b - a), 0, 1); return k * k * (3 - 2 * k); };
export function rng(seed) {
  let s = seed >>> 0;
  return () => { s = (s + 0x6d2b79f5) >>> 0; let t = s; t = Math.imul(t ^ (t >>> 15), t | 1); t ^= t + Math.imul(t ^ (t >>> 7), t | 61); return ((t ^ (t >>> 14)) >>> 0) / 4294967296; };
}
const hash3 = (x, y, z, s = 0) => { const v = Math.sin(x * 127.1 + y * 311.7 + z * 74.7 + s * 19.19) * 43758.5453; return v - Math.floor(v); };

/** Side of the square (meters, centered on the origin) covered by the ground masks. */
export const AREA = 100;

// ------------------------------------------------------------------ shared uniforms
export const U = {
  uTime: { value: 0 },
  uH: { value: 700 },                                   // drawing buffer height: sizes the point sprites
  uNoise: { value: null },
  uLight: { value: null }, uMask: { value: null }, uPads: { value: null },
  uSunDir: { value: new THREE.Vector3(0, 1, 0) }, uMoonDir: { value: new THREE.Vector3(0, 0.3, -1).normalize() },
  uSunCol: { value: new THREE.Color('#ffd0a0') },
  uSkyTop: { value: new THREE.Color('#2b2a6b') }, uSkyHor: { value: new THREE.Color('#ffb38a') },
  uBurst: { value: Array.from({ length: 6 }, () => new THREE.Vector4(0, 0, 0, -99)) },
  uBurstCol: { value: Array.from({ length: 6 }, () => new THREE.Color('#ffd98a')) },
  uStage: { value: new THREE.Color('#ff6bb0') },
};
const pick = (...names) => Object.fromEntries(names.map((n) => [n, U[n]]));

/** Tiling noise. R, G = soft noise at two scales, B = cell borders (0 in the cell, 1 on the border), A = white noise. */
export function makeNoise() {
  const S = 256, d = new Uint8Array(S * S * 4), R = rng(11);
  const layer = (n) => {
    const a = new Float32Array(n * n); for (let i = 0; i < a.length; i++) a[i] = R();
    return (u, v) => {
      const x = u * n, y = v * n, xi = Math.floor(x), yi = Math.floor(y), fx = x - xi, fy = y - yi, sx = fx * fx * (3 - 2 * fx), sy = fy * fy * (3 - 2 * fy);
      const x0 = xi % n, x1 = (xi + 1) % n, y0 = (yi % n) * n, y1 = ((yi + 1) % n) * n;
      return (a[y0 + x0] * (1 - sx) + a[y0 + x1] * sx) * (1 - sy) + (a[y1 + x0] * (1 - sx) + a[y1 + x1] * sx) * sy;
    };
  };
  const A = [4, 8, 16, 32].map(layer), B = [8, 16, 32, 64].map(layer);
  const fbm = (L, u, v) => (L[0](u, v) * 0.5 + L[1](u, v) * 0.26 + L[2](u, v) * 0.15 + L[3](u, v) * 0.09);
  const N = 7, cx = [], cy = [];
  for (let i = 0; i < N * N; i++) { cx.push(R()); cy.push(R()); }
  for (let y = 0; y < S; y++) for (let x = 0; x < S; x++) {
    const u = x / S, v = y / S, i = (y * S + x) * 4, gx = Math.floor(u * N), gy = Math.floor(v * N);
    let f1 = 9, f2 = 9;
    for (let oy = -1; oy <= 1; oy++) for (let ox = -1; ox <= 1; ox++) {
      const k = ((gy + oy + N) % N) * N + ((gx + ox + N) % N);
      const dx = gx + ox + cx[k] - u * N, dy = gy + oy + cy[k] - v * N, q = Math.sqrt(dx * dx + dy * dy);
      if (q < f1) { f2 = f1; f1 = q; } else if (q < f2) f2 = q;
    }
    d[i] = 255 * clamp((fbm(A, u, v) - 0.5) * 1.7 + 0.5, 0, 1);
    d[i + 1] = 255 * clamp((fbm(B, u, v) - 0.5) * 1.7 + 0.5, 0, 1);
    d[i + 2] = 255 * clamp(1 - (f2 - f1) * 1.6, 0, 1);
    d[i + 3] = 255 * R();
  }
  const t = new THREE.DataTexture(d, S, S);
  t.wrapS = t.wrapT = THREE.RepeatWrapping;
  t.magFilter = THREE.LinearFilter; t.minFilter = THREE.LinearMipmapLinearFilter; t.generateMipmaps = true;
  t.needsUpdate = true;
  return t;
}

// ------------------------------------------------------------------ base shapes (non-indexed triangle soup)
const GEO = new Map();
function soup(g) {
  const n = g.index ? g.toNonIndexed() : g, P = n.attributes.position.array;
  let y0 = Infinity, y1 = -Infinity;
  for (let i = 1; i < P.length; i += 3) { y0 = Math.min(y0, P[i]); y1 = Math.max(y1, P[i]); }
  return { P, y0, y1 };
}
/** Unit shapes: 'box', 'cyl' (rTop, rBottom, sides), 'cone' (sides), 'ico' (detail), 'dod', 'sph' (w, h), 'torus' (tube, sides, segments, arc), 'prism'. */
export function shape(kind, ...a) {
  const key = kind + a.join();
  let g = GEO.get(key);
  if (g) return g;
  switch (kind) {
    case 'cyl': g = new THREE.CylinderGeometry(a[0] ?? 1, a[1] ?? 1, 1, a[2] ?? 8, a[3] ?? 1); break;
    case 'cone': g = new THREE.ConeGeometry(1, 1, a[0] ?? 8); break;
    case 'ico': g = new THREE.IcosahedronGeometry(1, a[0] ?? 1); break;
    case 'dod': g = new THREE.DodecahedronGeometry(1, 0); break;
    case 'oct': g = new THREE.OctahedronGeometry(1, 0); break;
    case 'sph': g = new THREE.SphereGeometry(1, a[0] ?? 10, a[1] ?? 7); break;
    case 'dome': g = new THREE.SphereGeometry(1, a[0] ?? 10, a[1] ?? 4, 0, TAU, 0, Math.PI / 2); break;
    case 'torus': g = new THREE.TorusGeometry(1, a[0] ?? 0.1, a[1] ?? 5, a[2] ?? 20, a[3] ?? TAU); break;
    case 'prism': {
      const s = new THREE.Shape([new THREE.Vector2(-0.5, -0.5), new THREE.Vector2(0.5, -0.5), new THREE.Vector2(0, 0.5)]);
      g = new THREE.ExtrudeGeometry(s, { depth: 1, bevelEnabled: false }); g.translate(0, 0, -0.5); break;   // ridge along z
    }
    default: g = new THREE.BoxGeometry(1, 1, 1);
  }
  g = soup(g);
  GEO.set(key, g);
  return g;
}
export const soupOf = soup;

const _q = new THREE.Quaternion(), _e = new THREE.Euler(), _c = new THREE.Color();
export function matrix(p = [0, 0, 0], r = [0, 0, 0], s = 1) {
  const S = Array.isArray(s) ? s : [s, s, s];
  _q.setFromEuler(_e.set(r[0], r[1], r[2], 'YXZ'));
  return new THREE.Matrix4().compose(new THREE.Vector3(...p), _q, new THREE.Vector3(...S));
}
const colCache = new Map();
export function lin(hex) {
  let c = colCache.get(hex);
  if (!c) { _c.set(hex); c = [_c.r, _c.g, _c.b]; colCache.set(hex, c); }
  return c;
}

// ------------------------------------------------------------------ mesh builder
/**
 * Collects flat-shaded, vertex-colored triangles. Colors get a small per-face variation, `glow` makes a part shine,
 * `sway` moves it in the wind, and `finish()` bakes the light of all lanterns into the vertices, so a hundred
 * lamps cost nothing at run time.
 */
export class Builder {
  constructor(name, world) { this.name = name; this.w = world; this.pos = []; this.nor = []; this.col = []; this.fx = []; this.seed = 1; }

  /**
   * o: p, r (YXZ euler), s (scale) · c '#hex' or ['bottom','top'] · top '#hex' for faces that look up (moss, snow) ·
   *    j color variation · d bumpiness · glow · sway · ph sway phase · m extra matrix · keep: true = no variation
   */
  add(g, o = {}) {
    const M = matrix(o.p, o.r, o.s);
    if (o.m) M.premultiply(o.m);
    if (this.w.M) M.premultiply(this.w.M);
    const e = M.elements, P = g.P, span = Math.max(1e-6, g.y1 - g.y0);
    const c0 = lin(Array.isArray(o.c) ? o.c[0] : o.c || '#ffffff'), c1 = Array.isArray(o.c) ? lin(o.c[1]) : c0;
    const top = o.top ? lin(o.top) : null, j = o.j ?? 0.09, d = o.d || 0, glow = o.glow || 0, sway = o.sway || 0;
    const ph = o.ph ?? (e[12] * 0.31 + e[14] * 0.23), sd = ++this.seed;
    const flip = M.determinant() < 0;
    const v = [0, 0, 0, 0, 0, 0, 0, 0, 0], k = [0, 0, 0];
    for (let i = 0; i < P.length; i += 9) {
      for (let q = 0; q < 3; q++) {
        const s = flip ? 2 - q : q;
        let x = P[i + s * 3], y = P[i + s * 3 + 1], z = P[i + s * 3 + 2];
        k[q] = (y - g.y0) / span;
        if (d) {
          const a = Math.round(x * 97) / 97, b = Math.round(y * 97) / 97, c = Math.round(z * 97) / 97;
          x += (hash3(a, b, c, sd) - 0.5) * d; y += (hash3(b, c, a, sd + 3) - 0.5) * d; z += (hash3(c, a, b, sd + 7) - 0.5) * d;
        }
        v[q * 3] = e[0] * x + e[4] * y + e[8] * z + e[12];
        v[q * 3 + 1] = e[1] * x + e[5] * y + e[9] * z + e[13];
        v[q * 3 + 2] = e[2] * x + e[6] * y + e[10] * z + e[14];
      }
      this._tri(v, k, c0, c1, top, j, glow, sway, ph, i + sd);
    }
    return this;
  }
  _tri(v, k, c0, c1, top, j, glow, sway, ph, sd, N) {
    const ax = v[3] - v[0], ay = v[4] - v[1], az = v[5] - v[2], bx = v[6] - v[0], by = v[7] - v[1], bz = v[8] - v[2];
    let nx = ay * bz - az * by, ny = az * bx - ax * bz, nz = ax * by - ay * bx;
    const L = Math.hypot(nx, ny, nz);
    if (L < 1e-9) return;
    nx /= L; ny /= L; nz /= L;
    if (N) [nx, ny, nz] = N;
    const h = 1 + (hash3(sd, v[0], v[2]) - 0.5) * 2 * j, up = top && ny > 0.55;
    for (let q = 0; q < 3; q++) {
      this.pos.push(v[q * 3], v[q * 3 + 1], v[q * 3 + 2]);
      this.nor.push(nx, ny, nz);
      const t = k[q];
      if (up) this.col.push(top[0] * h, top[1] * h, top[2] * h);
      else this.col.push((c0[0] + (c1[0] - c0[0]) * t) * h, (c0[1] + (c1[1] - c0[1]) * t) * h, (c0[2] + (c1[2] - c0[2]) * t) * h);
      this.fx.push(glow, sway, ph);
    }
  }
  /** Loose triangles or quads in world (or frame) space: pts = [[x,y,z] x3 or x4]. */
  face(pts, o = {}) {
    const M = this.w.M, W = pts.map((p) => { if (!M) return p; const u = new THREE.Vector3(...p).applyMatrix4(M); return [u.x, u.y, u.z]; });
    const c0 = lin(Array.isArray(o.c) ? o.c[0] : o.c || '#ffffff'), c1 = Array.isArray(o.c) ? lin(o.c[1]) : c0, K = o.k || [0, 0, 1, 1];
    const sd = ++this.seed, ph = o.ph ?? (W[0][0] * 0.31 + W[0][2] * 0.23);
    const t = (a, b, c) => this._tri([...W[a], ...W[b], ...W[c]], [K[a], K[b], K[c]], c0, c1, null, o.j ?? 0.09, o.glow || 0, o.sway || 0, ph, sd, o.nrm);
    t(0, 1, 2); if (W.length > 3) t(0, 2, 3);
    if (o.both) { t(2, 1, 0); if (W.length > 3) t(3, 2, 0); }
    return this;
  }
  box(w, h, d, x, y, z, c, o = {}) { return this.add(shape('box'), { ...o, p: [x, y, z], s: [w, h, d], c }); }
  /** Cylinder standing on y. */
  cyl(rt, rb, h, x, y, z, c, o = {}) { return this.add(shape('cyl', rt, rb, o.n || 8), { ...o, p: [x, y + h / 2, z], s: [1, h, 1], c }); }
  cone(r, h, x, y, z, c, o = {}) { return this.add(shape('cone', o.n || 8), { ...o, p: [x, y + h / 2, z], s: [r, h, r], c }); }
  ball(r, x, y, z, c, o = {}) { return this.add(shape('ico', o.n ?? 1), { ...o, p: [x, y, z], s: r, c }); }
  /** Beam between two points. */
  beam(a, b, t, c, o = {}) {
    const dx = b[0] - a[0], dy = b[1] - a[1], dz = b[2] - a[2], L = Math.hypot(dx, dy, dz);
    const q = new THREE.Quaternion().setFromUnitVectors(new THREE.Vector3(0, 1, 0), new THREE.Vector3(dx / L, dy / L, dz / L));
    const m = new THREE.Matrix4().compose(new THREE.Vector3((a[0] + b[0]) / 2, (a[1] + b[1]) / 2, (a[2] + b[2]) / 2), q, new THREE.Vector3(1, 1, 1));
    return this.add(o.round ? shape('cyl', o.t2 !== undefined ? o.t2 / t : 1, 1, o.n || 5) : shape('box'), { ...o, m, p: [0, 0, 0], s: o.round ? [t, L, t] : [t, L, o.w || t], c });
  }
  get triangles() { return this.pos.length / 9; }

  finish(material, { cast = true, receive = true } = {}) {
    const n = this.pos.length / 3, pos = new Float32Array(this.pos), nor = new Float32Array(this.nor);
    const lamp = new Float32Array(n * 3), lamps = this.w.lamps;
    for (let i = 0; i < n; i++) {
      const X = pos[i * 3], Y = pos[i * 3 + 1], Z = pos[i * 3 + 2];
      if (this.fx[i * 3] > 0.4) continue;
      let r = 0, g = 0, b = 0;
      for (const l of lamps) {
        const dx = l.p[0] - X, dy = l.p[1] - Y, dz = l.p[2] - Z, D = l.d;
        if (dx > D || dx < -D || dz > D || dz < -D || dy > D || dy < -D) continue;
        const q = dx * dx + dy * dy + dz * dz;
        if (q > D * D) continue;
        const dist = Math.sqrt(q) + 1e-4, f = 1 - q / (D * D);
        const nl = (nor[i * 3] * dx + nor[i * 3 + 1] * dy + nor[i * 3 + 2] * dz) / dist;
        const a = l.i * f * f / (0.7 + 0.35 * q) * Math.max(0, nl * 0.75 + 0.25);
        r += l.lc[0] * a; g += l.lc[1] * a; b += l.lc[2] * a;
      }
      const m = Math.max(r, g, b), lim = m > 1.6 ? 1.6 / m : 1;
      lamp[i * 3] = r * lim; lamp[i * 3 + 1] = g * lim; lamp[i * 3 + 2] = b * lim;
    }
    const geo = new THREE.BufferGeometry();
    geo.setAttribute('position', new THREE.BufferAttribute(pos, 3));
    geo.setAttribute('normal', new THREE.BufferAttribute(nor, 3));
    geo.setAttribute('color', new THREE.BufferAttribute(new Float32Array(this.col), 3));
    geo.setAttribute('aLamp', new THREE.BufferAttribute(lamp, 3));
    geo.setAttribute('aFx', new THREE.BufferAttribute(new Float32Array(this.fx), 3));
    geo.computeBoundingSphere();
    const m = new THREE.Mesh(geo, material);
    m.name = 'lobby_' + this.name; m.castShadow = cast; m.receiveShadow = receive;
    this.pos = this.nor = this.col = this.fx = null;
    return m;
  }
}

// ------------------------------------------------------------------ collision shapes
/**
 * Collision is separate from what you see: a few boxes, ramps and prisms per place, merged by name.
 * Names that start with "~" go on layer 1: players bump into them, but the camera looks past them
 * (thin posts, benches and rails would make it jump).
 */
// Collision rays are short or vertical, so each collider keeps its triangles in 2.5 m cells (x, z) and only looks at
// the cells under the ray. Same hits as the normal test, many times faster (minigames call this hundreds of times).
const CELL = 2.5, _p = new THREE.Vector3(), _ta = new THREE.Vector3(), _tb = new THREE.Vector3(), _tc = new THREE.Vector3();
function cellIndex(mesh) {
  const P = mesh.geometry.attributes.position.array, bb = mesh.geometry.boundingBox, n = P.length / 9;
  const x0 = bb.min.x, z0 = bb.min.z, w = Math.floor((bb.max.x - x0) / CELL) + 1, h = Math.floor((bb.max.z - z0) / CELL) + 1, cells = Array.from({ length: w * h }, () => []);
  const normals = [];
  for (let t = 0; t < n; t++) {
    const o = t * 9, lx = Math.min(P[o], P[o + 3], P[o + 6]), hx = Math.max(P[o], P[o + 3], P[o + 6]), lz = Math.min(P[o + 2], P[o + 5], P[o + 8]), hz = Math.max(P[o + 2], P[o + 5], P[o + 8]);
    const i1 = Math.min(w - 1, Math.floor((hx - x0) / CELL)), j1 = Math.min(h - 1, Math.floor((hz - z0) / CELL));
    for (let j = Math.max(0, Math.floor((lz - z0) / CELL)); j <= j1; j++) for (let i = Math.max(0, Math.floor((lx - x0) / CELL)); i <= i1; i++) cells[j * w + i].push(t);
    _ta.fromArray(P, o); _tb.fromArray(P, o + 3); _tc.fromArray(P, o + 6); normals.push(THREE.Triangle.getNormal(_ta, _tb, _tc, new THREE.Vector3()));
  }
  return { P, bb, x0, z0, w, h, cells, normals, n, stamp: new Uint32Array(n), tick: 0, cull: mesh.material.side === THREE.FrontSide };
}
function cellRaycast(rc, out) {
  const g = this.userData.cells || (this.userData.cells = cellIndex(this)), o = rc.ray.origin, d = rc.ray.direction, { min, max } = g.bb, E = 1e-4;
  let t0 = rc.near, t1 = Math.min(rc.far, 1e5);
  for (const a of ['x', 'y', 'z']) {
    const v = d[a];
    if (Math.abs(v) < 1e-9) { if (o[a] < min[a] - E || o[a] > max[a] + E) return; continue; }
    let u = (min[a] - E - o[a]) / v, w = (max[a] + E - o[a]) / v; if (u > w) { const s = u; u = w; w = s; }
    if (u > t0) t0 = u; if (w < t1) t1 = w; if (t0 > t1) return;
  }
  const ci = (v, lo, n) => Math.max(0, Math.min(n - 1, Math.floor((v - lo) / CELL)));
  const ax = o.x + d.x * t0, bx = o.x + d.x * t1, az = o.z + d.z * t0, bz = o.z + d.z * t1;
  const i0 = ci(Math.min(ax, bx) - 0.01, g.x0, g.w), i1 = ci(Math.max(ax, bx) + 0.01, g.x0, g.w), j0 = ci(Math.min(az, bz) - 0.01, g.z0, g.h), j1 = ci(Math.max(az, bz) + 0.01, g.z0, g.h);
  const test = (t) => {
    const q = t * 9, P = g.P; _ta.set(P[q], P[q + 1], P[q + 2]); _tb.set(P[q + 3], P[q + 4], P[q + 5]); _tc.set(P[q + 6], P[q + 7], P[q + 8]);
    if (!rc.ray.intersectTriangle(_ta, _tb, _tc, g.cull, _p)) return;
    const dist = o.distanceTo(_p); if (dist < rc.near || dist > rc.far) return;
    out.push({ distance: dist, point: _p.clone(), object: this, faceIndex: t, face: { a: t * 3, b: t * 3 + 1, c: t * 3 + 2, normal: g.normals[t], materialIndex: 0 } });
  };
  if ((i1 - i0 + 1) * (j1 - j0 + 1) > 60) { for (let t = 0; t < g.n; t++) test(t); return; }
  const tick = ++g.tick;
  for (let j = j0; j <= j1; j++) for (let i = i0; i <= i1; i++) for (const t of g.cells[j * g.w + i]) { if (g.stamp[t] === tick) continue; g.stamp[t] = tick; test(t); }
}

export class Colliders {
  constructor(world) { this.w = world; this.map = new Map(); this.meshes = []; }
  _push(name, P, M) {
    let a = this.map.get(name); if (!a) this.map.set(name, a = []);
    const v = new THREE.Vector3(), W = this.w.M;
    for (let i = 0; i < P.length; i += 3) { v.set(P[i], P[i + 1], P[i + 2]); if (M) v.applyMatrix4(M); if (W) v.applyMatrix4(W); a.push(v.x, v.y, v.z); }
  }
  box(name, w, h, d, x, y, z, ry = 0) { this._push(name, shape('box').P, matrix([x, y, z], [0, ry, 0], [w, h, d])); }
  // Posts end in a point: nobody can stand, and no coin can lie, on top of one.
  cyl(name, r, h, x, y, z, n = 8, rt = name === '~posts' ? 0.02 : 1) { this._push(name, shape('cyl', rt, 1, n).P, matrix([x, y + h / 2, z], [0, Math.PI / n, 0], [r, h, r])); }
  geo(name, g) { this._push(name, soup(g).P); }
  /** Slope whose walkable surface runs from a to b; solid down to y = base. */
  ramp(name, a, b, width, base = Math.min(a[1], b[1]) - 0.2) {
    const dx = b[0] - a[0], dz = b[2] - a[2], L = Math.hypot(dx, dz), sx = -dz / L * width / 2, sz = dx / L * width / 2;
    const A0 = [a[0] - sx, a[1], a[2] - sz], A1 = [a[0] + sx, a[1], a[2] + sz], B0 = [b[0] - sx, b[1], b[2] - sz], B1 = [b[0] + sx, b[1], b[2] + sz];
    const lo = (p) => [p[0], base, p[2]], a0 = lo(A0), a1 = lo(A1), b0 = lo(B0), b1 = lo(B1), T = [];
    const q = (p, r, s, t) => T.push(...p, ...r, ...s, ...p, ...s, ...t);
    q(A0, A1, B1, B0); q(a0, b0, b1, a1); q(A0, B0, b0, a0); q(A1, a1, b1, B1); q(A0, a0, a1, A1); q(B0, B1, b1, b0);
    this._push(name, T);
  }
  /** Prism over a polygon of [x, z] points. */
  prism(name, pts, y0, y1) { this.geo(name, prism(pts, y0, y1)); }
  build(group) {
    const mat = new THREE.MeshBasicMaterial({ visible: false }), both = new THREE.MeshBasicMaterial({ visible: false, side: THREE.DoubleSide });
    for (const [name, a] of this.map) {
      const g = new THREE.BufferGeometry();
      g.setAttribute('position', new THREE.BufferAttribute(new Float32Array(a), 3));
      g.computeBoundingSphere(); g.computeBoundingBox();
      const m = new THREE.Mesh(g, name.endsWith('|') ? both : mat);
      m.name = 'collider_' + name; m.visible = false; m.raycast = cellRaycast;
      if (name[0] === '~') m.layers.set(1);
      group.add(m); this.meshes.push(m);
    }
    return this.meshes;
  }
}
export function polyShape(pts) { return new THREE.Shape(pts.map(([x, z]) => new THREE.Vector2(x, -z))); }
export function flat(pts, y = 0) { const g = new THREE.ShapeGeometry(polyShape(pts)); g.rotateX(-Math.PI / 2); g.translate(0, y, 0); return g; }
export function prism(pts, y0, y1) { const g = new THREE.ExtrudeGeometry(polyShape(pts), { depth: y1 - y0, bevelEnabled: false }); g.rotateX(-Math.PI / 2); g.translate(0, y0, 0); return g; }

// ------------------------------------------------------------------ contours: closed polygons of an implicit shape (f < 0 inside)
export function contour(f, half, step, tolerance = 0.05) {
  const N = Math.ceil(half * 2 / step), W = N + 1, F = new Float32Array(W * W);
  for (let j = 0; j < W; j++) for (let i = 0; i < W; i++) F[j * W + i] = f(-half + i * step, -half + j * step) || 1e-6;
  const next = new Map(), pts = new Map();
  const edge = (i, j, dir) => {                       // crossing on the grid edge that starts at (i, j)
    const key = (j * W + i) * 2 + dir;
    if (!pts.has(key)) {
      const a = F[j * W + i], b = dir ? F[(j + 1) * W + i] : F[j * W + i + 1], k = a / (a - b);
      pts.set(key, [-half + (i + (dir ? 0 : k)) * step, -half + (j + (dir ? k : 0)) * step]);
    }
    return key;
  };
  for (let j = 0; j < N; j++) for (let i = 0; i < N; i++) {
    const a = F[j * W + i] < 0, b = F[j * W + i + 1] < 0, c = F[(j + 1) * W + i + 1] < 0, d = F[(j + 1) * W + i] < 0;
    const code = a * 1 + b * 2 + c * 4 + d * 8;
    if (!code || code === 15) continue;
    const T = () => edge(i, j, 0), R = () => edge(i + 1, j, 1), B = () => edge(i, j + 1, 0), L = () => edge(i, j, 1);
    const link = (p, q) => next.set(p, q);            // inside is on the right hand side
    switch (code) {
      case 1: link(T(), L()); break; case 2: link(R(), T()); break; case 3: link(R(), L()); break; case 4: link(B(), R()); break;
      case 5: link(T(), L()); link(B(), R()); break; case 6: link(B(), T()); break; case 7: link(B(), L()); break; case 8: link(L(), B()); break;
      case 9: link(T(), B()); break; case 10: link(R(), T()); link(L(), B()); break; case 11: link(R(), B()); break; case 12: link(L(), R()); break;
      case 13: link(T(), R()); break; case 14: link(L(), T()); break;
    }
  }
  const loops = [];
  while (next.size) {
    const start = next.keys().next().value, loop = [];
    let k = start;
    while (next.has(k)) { loop.push(pts.get(k)); const n = next.get(k); next.delete(k); k = n; }
    if (loop.length > 8) loops.push(simplify(loop, tolerance));
  }
  return loops.sort((p, q) => q.length - p.length);
}
function simplify(L, tol) {
  const keep = new Uint8Array(L.length);
  const run = (a, b) => {
    let best = -1, bd = tol;
    const [ax, ay] = L[a], [bx, by] = L[b % L.length], dx = bx - ax, dy = by - ay, q = Math.hypot(dx, dy) || 1e-6;
    for (let i = a + 1; i < b; i++) { const d = q < 1e-5 ? Math.hypot(L[i][0] - ax, L[i][1] - ay) : Math.abs((L[i][0] - ax) * dy - (L[i][1] - ay) * dx) / q; if (d > bd) { bd = d; best = i; } }
    if (best >= 0) { keep[best] = 1; run(a, best); run(best, b); }
  };
  const h = L.length >> 1; keep[0] = keep[h] = 1; run(0, h); run(h, L.length);
  return L.filter((_, i) => keep[i]);
}

// ------------------------------------------------------------------ materials
const SWAY = 'attribute vec3 aFx; uniform float uTime;\nvec3 swayOff(){ float ph = aFx.z; return aFx.y * vec3(sin(uTime*1.3+ph), sin(uTime*1.9+ph*1.7)*0.35, cos(uTime*1.07+ph*1.3)); }\n';

export function propMaterial() {
  const m = new THREE.MeshLambertMaterial({ vertexColors: true });
  m.onBeforeCompile = (s) => {
    Object.assign(s.uniforms, pick('uTime', 'uNoise'));
    s.vertexShader = s.vertexShader
      .replace('#include <common>', `#include <common>\n${SWAY}attribute vec3 aLamp; varying vec3 vLamp; varying float vGlow; varying vec2 vGr;`)
      .replace('#include <begin_vertex>', '#include <begin_vertex>\n vLamp = aLamp; vGlow = aFx.x; vGr = position.xz + position.y * vec2(0.73, 0.41); if (aFx.y > 0.0) transformed += swayOff();');
    s.fragmentShader = s.fragmentShader
      .replace('#include <common>', '#include <common>\nvarying vec3 vLamp; varying float vGlow; varying vec2 vGr; uniform sampler2D uNoise;')
      .replace('#include <color_fragment>', '#include <color_fragment>\n diffuseColor.rgb *= 0.80 + 0.26 * texture2D(uNoise, vGr * 0.33).g + 0.14 * texture2D(uNoise, vGr * 1.7).r;')
      .replace('#include <emissivemap_fragment>', 'totalEmissiveRadiance += diffuseColor.rgb * (vLamp + vGlow);');
  };
  m.customProgramCacheKey = () => 'lobby-prop';
  return m;
}

export const GRASS = /* glsl */`
uniform sampler2D uNoise;
vec3 grassColor(vec2 g) {
  float a = texture2D(uNoise, g * 0.021).r, b = texture2D(uNoise, g * 0.09 + 0.31).g;
  vec3 c = mix(vec3(0.052, 0.200, 0.088), vec3(0.165, 0.330, 0.075), smoothstep(0.32, 0.66, a));
  return mix(c, vec3(0.330, 0.400, 0.085), smoothstep(0.56, 0.8, b) * 0.55);
}`;
const AREA_UV = `* ${(1 / AREA).toFixed(5)} + 0.5`;

/** Grass with dirt under the paths, soft contact shadows and lantern light, all from two small canvases. */
export function groundMaterial() {
  const m = new THREE.MeshLambertMaterial({ color: 0xffffff });
  m.onBeforeCompile = (s) => {
    Object.assign(s.uniforms, pick('uNoise', 'uLight', 'uMask'));
    s.vertexShader = s.vertexShader.replace('#include <common>', '#include <common>\nvarying vec3 vW;').replace('#include <begin_vertex>', '#include <begin_vertex>\n vW = position;');
    s.fragmentShader = s.fragmentShader
      .replace('#include <common>', `#include <common>\nvarying vec3 vW; uniform sampler2D uLight; uniform sampler2D uMask;\n${GRASS}`)
      .replace('#include <color_fragment>', /* glsl */`
        vec2 g = vW.xz; vec4 mk = texture2D(uMask, g ${AREA_UV});
        vec4 fine = texture2D(uNoise, g * 0.55), fine2 = texture2D(uNoise, g * vec2(1.9, 1.4) + 0.2);
        vec3 grass = grassColor(g) * (0.78 + 0.44 * fine2.g) * (0.9 + 0.2 * fine.r);
        float dirt = smoothstep(0.38, 0.62, mk.r + (fine.g - 0.5) * 0.42);
        vec3 soil = mix(vec3(0.33, 0.205, 0.135), vec3(0.47, 0.32, 0.21), fine2.r) * (0.85 + 0.3 * fine.b);
        diffuseColor.rgb = mix(grass, soil, dirt) * (1.0 - 0.62 * mk.g);`)
      .replace('#include <emissivemap_fragment>', `totalEmissiveRadiance += diffuseColor.rgb * texture2D(uLight, vW.xz ${AREA_UV}).rgb * 2.6;`);
  };
  m.customProgramCacheKey = () => 'lobby-ground';
  return m;
}

/** Instanced grass tufts and flowers: take the ground's color at their foot and bend in the wind. */
export function tuftMaterial(flower) {
  const m = new THREE.MeshLambertMaterial({ color: 0xffffff, side: THREE.DoubleSide, vertexColors: true });
  m.onBeforeCompile = (s) => {
    Object.assign(s.uniforms, pick('uNoise', 'uLight', 'uTime'));
    s.vertexShader = s.vertexShader
      .replace('#include <common>', `#include <common>\n${GRASS}\nuniform float uTime; uniform sampler2D uLight; varying vec3 vTint; varying vec3 vL;`)
      .replace('#include <beginnormal_vertex>', 'vec3 objectNormal = vec3(0.0, 1.0, 0.0);')
      .replace('#include <begin_vertex>', /* glsl */`#include <begin_vertex>
        vec3 root = instanceMatrix[3].xyz; float up = position.y;
        vL = texture2D(uLight, root.xz ${AREA_UV}).rgb * 2.6;
        vTint = ${flower ? 'mix(vec3(0.07,0.24,0.08), vColor.rgb, step(0.9, color.g))' : 'grassColor(root.xz) * mix(0.75, 1.75, up * 2.2)'};
        float gust = texture2D(uNoise, root.xz * 0.02 + uTime * 0.03).r;
        transformed.x += (sin(uTime * 1.7 + root.x * 0.6) * 0.12 + gust * 0.35 - 0.1) * up * up * 2.0;
        transformed.z += cos(uTime * 1.3 + root.z * 0.5) * 0.14 * up * up * 2.0;`);
    s.fragmentShader = s.fragmentShader
      .replace('#include <common>', '#include <common>\nvarying vec3 vTint; varying vec3 vL;')
      .replace('#include <color_fragment>', 'diffuseColor.rgb = vTint;')
      .replace('#include <normal_fragment_begin>', 'vec3 normal = normalize((viewMatrix * vec4(0.0, 1.0, 0.0, 0.0)).xyz);')
      .replace('#include <emissivemap_fragment>', 'totalEmissiveRadiance += diffuseColor.rgb * vL;');
  };
  m.customProgramCacheKey = () => 'lobby-tuft' + (flower ? 1 : 0);
  return m;
}

/** Tiles, lily pads and mushroom caps that answer to footsteps. aPad = (index in uPads, pattern, phase). */
export function padMaterial() {
  const m = new THREE.MeshLambertMaterial({ vertexColors: true });
  m.onBeforeCompile = (s) => {
    Object.assign(s.uniforms, pick('uTime', 'uPads'));
    s.vertexShader = s.vertexShader
      .replace('#include <common>', '#include <common>\nattribute vec3 aPad; uniform sampler2D uPads; uniform float uTime; varying float vOn; varying float vPat; varying float vPh;')
      .replace('#include <begin_vertex>', /* glsl */`#include <begin_vertex>
        vOn = texture2D(uPads, vec2((mod(aPad.x, 16.0) + 0.5) / 16.0, (floor(aPad.x / 16.0) + 0.5) / 16.0)).r; vPat = aPad.y; vPh = aPad.z;`);
    s.fragmentShader = s.fragmentShader
      .replace('#include <common>', /* glsl */`#include <common>
        varying float vOn; varying float vPat; varying float vPh; uniform float uTime;
        vec3 hue(float h) { return clamp(abs(fract(h + vec3(0.0, 0.667, 0.333)) * 6.0 - 3.0) - 1.0, 0.0, 1.0); }`)
      .replace('#include <emissivemap_fragment>', /* glsl */`
        if (vPat < 0.5) totalEmissiveRadiance += diffuseColor.rgb * (0.35 + 0.3 * sin(uTime * 1.5 + vPh) + vOn * 2.6);
        else if (vPat < 1.5) {
          vec2 q = vec2(floor(vPh), fract(vPh) * 100.0);
          float w = sin(q.x * 0.9 + uTime * 2.2) + sin(q.y * 0.8 - uTime * 1.7) + sin(length(q - 3.5) * 1.6 - uTime * 3.1);
          vec3 h = mix(hue(0.80 + 0.13 * sin(uTime * 0.23) + w * 0.055), vec3(1.0, 0.45, 0.3), 0.18);
          totalEmissiveRadiance += h * (0.16 + 0.95 * smoothstep(-0.2, 2.0, w) + vOn * 1.2) + vec3(vOn * 0.5);
        } else totalEmissiveRadiance += diffuseColor.rgb * (0.55 + 0.35 * sin(uTime * 0.9 + vPh) + vOn * 2.0);`);
  };
  m.customProgramCacheKey = () => 'lobby-pad';
  return m;
}

function shader(o, uniforms, vertexShader, fragmentShader) {
  return new THREE.ShaderMaterial({ ...o, fog: true, uniforms: { ...THREE.UniformsUtils.clone(THREE.UniformsLib.fog), ...uniforms }, vertexShader: '#include <fog_pars_vertex>\n' + vertexShader, fragmentShader: '#include <common>\n#include <fog_pars_fragment>\n' + fragmentShader });
}
const END = '\n#include <colorspace_fragment>\n#include <fog_fragment>\n';

/** Pond and stream: drifting light net, sky and moon mirrored, foam along the shore. */
export function waterMaterial() {
  return shader({ transparent: true, depthWrite: false }, pick('uTime', 'uNoise', 'uLight', 'uSunDir', 'uMoonDir', 'uSunCol', 'uSkyTop', 'uSkyHor'), /* glsl */`
    attribute float aShore; attribute vec2 aFlow; varying vec3 vP; varying float vShore; varying vec2 vFlow;
    void main() { vShore = aShore; vFlow = aFlow; vP = (modelMatrix * vec4(position, 1.0)).xyz; vec4 mvPosition = viewMatrix * vec4(vP, 1.0); gl_Position = projectionMatrix * mvPosition;
      #include <fog_vertex>
    }`, /* glsl */`
    uniform float uTime; uniform sampler2D uNoise, uLight; uniform vec3 uSunDir, uMoonDir, uSunCol, uSkyTop, uSkyHor;
    varying vec3 vP; varying float vShore; varying vec2 vFlow;
    // caustics (2), surface slope and flecks, carried along by the current. The current differs from place to place, so
    // each layer only drifts for 4 s and fades into the next one (or the pattern would be pulled apart over time).
    vec4 layer(vec2 p, vec2 wob, vec2 q, out float fleck) {
      float a = texture2D(uNoise, q * 0.085 + wob * 0.22 + uTime * 0.006).b, b = texture2D(uNoise, q * 0.13 - wob * 0.18 - uTime * 0.009 + 0.4).b;
      fleck = texture2D(uNoise, q * vec2(0.5, 0.6) + uTime * 0.02).g;
      return vec4(a, b, texture2D(uNoise, q * 0.11 + uTime * 0.02).rg - 0.5);
    }
    void main() {
      vec2 p = vP.xz, wob = (texture2D(uNoise, p * 0.05 + uTime * 0.01).rg - 0.5);
      float ph = fract(uTime * 0.25), ph2 = fract(ph + 0.5), k = abs(1.0 - 2.0 * ph), f1, f2;
      vec4 L = mix(layer(p, wob, p - vFlow * (ph - 0.5) * 4.0, f1), layer(p, wob, p - vFlow * (ph2 - 0.5) * 4.0 + 7.3, f2), k);
      float c1 = L.x, c2 = L.y;
      float net = smoothstep(0.52, 0.98, c1) * 0.6 + smoothstep(0.6, 1.0, c2) * 0.4;
      vec2 nn = L.zw + (texture2D(uNoise, p * 0.23 - uTime * 0.017).gr - 0.5) * 0.6;
      vec3 N = normalize(vec3(nn.x * 0.24, 1.0, nn.y * 0.24)), V = normalize(cameraPosition - vP), R = reflect(-V, N); R.y = abs(R.y);
      float fr = 0.05 + 0.62 * pow(1.0 - max(dot(N, V), 0.0), 3.2);
      float deep = smoothstep(0.0, 2.6, -vShore);
      vec3 base = mix(vec3(0.075, 0.47, 0.47), vec3(0.020, 0.135, 0.265), deep);
      base += vec3(0.22, 0.62, 0.60) * net * (0.55 - 0.25 * deep);
      vec3 sky = mix(uSkyHor, uSkyTop, pow(clamp(R.y, 0.0, 1.0), 0.55));
      vec3 col = mix(base, sky, clamp(fr, 0.0, 0.85));
      col += uSunCol * pow(max(dot(R, uSunDir), 0.0), 90.0) * 1.2 + vec3(1.0, 0.95, 0.85) * pow(max(dot(R, uMoonDir), 0.0), 60.0) * 0.55;
      col += texture2D(uLight, (p + nn * 5.0) ${AREA_UV}).rgb * 0.55;
      float foam = smoothstep(-0.20, -0.02, vShore + (c2 - 0.55) * 0.34 + 0.05 * sin(uTime * 1.3 + p.x * 0.8 + p.y));
      foam = max(foam * 0.85, smoothstep(0.80, 0.98, mix(f1, f2, k) * (0.55 + 0.6 * c1)) * 0.35);
      col = mix(col, vec3(0.92, 0.95, 1.0), foam * 0.8);
      gl_FragColor = vec4(col, clamp(0.72 + 0.2 * deep + foam * 0.3 + fr * 0.2, 0.0, 0.97));${END}
    }`);
}

/** Falling water. uv.x = meters across, uv.y = meters fallen, aEdge = 0..1 across, aLen = 0..1 down, aK = (speed, alpha, fade at the end). */
export function fallMaterial() {
  return shader({ transparent: true, depthWrite: false, side: THREE.DoubleSide }, pick('uTime', 'uNoise', 'uSunCol'), /* glsl */`
    attribute vec2 aAcross; attribute vec3 aK; varying vec2 vUv; varying vec2 vA; varying vec3 vK;
    void main() { vUv = uv; vA = aAcross; vK = aK; vec4 mvPosition = modelViewMatrix * vec4(position, 1.0); gl_Position = projectionMatrix * mvPosition;
      #include <fog_vertex>
    }`, /* glsl */`
    uniform float uTime; uniform sampler2D uNoise; uniform vec3 uSunCol; varying vec2 vUv; varying vec2 vA; varying vec3 vK;
    void main() {
      float t = uTime * vK.x;
      float a = texture2D(uNoise, vec2(vUv.x * 0.32, vUv.y * 0.030 - t * 0.11)).g;
      float b = texture2D(uNoise, vec2(vUv.x * 0.71 + 0.3, vUv.y * 0.055 - t * 0.17)).g;
      float s = a * 0.6 + b * 0.5;
      float lines = smoothstep(0.42, 0.78, s);
      vec3 col = mix(vec3(0.13, 0.47, 0.62), vec3(0.62, 0.88, 0.95), lines);
      col = mix(col, vec3(1.0), smoothstep(0.66, 0.86, s) * 0.85);
      col *= mix(vec3(1.0), uSunCol, 0.35);
      float edge = smoothstep(0.0, 0.13, vA.x - (a - 0.5) * 0.22) * smoothstep(0.0, 0.13, 1.0 - vA.x - (b - 0.5) * 0.22);
      float foam = smoothstep(0.80, 1.0, vA.y + (b - 0.5) * 0.35) * (1.0 - vK.z) + smoothstep(0.10, 0.0, vA.y) * 0.6;
      col = mix(col, vec3(0.97, 0.99, 1.0), clamp(foam, 0.0, 1.0));
      float al = edge * vK.y * (0.62 + 0.38 * lines) * mix(1.0, smoothstep(1.0, 0.25, vA.y), vK.z);
      if (al < 0.01) discard;
      gl_FragColor = vec4(col, al);${END}
    }`);
}

/** Flames: one camera-facing quad each (instanced: iPos xyz + size, iCol rgb + seed). */
export function flameMaterial() {
  return shader({ transparent: true, depthWrite: false, blending: THREE.CustomBlending, blendSrc: THREE.OneFactor, blendDst: THREE.OneMinusSrcAlphaFactor }, pick('uTime', 'uNoise'), /* glsl */`
    attribute vec4 iPos; attribute vec4 iCol; varying vec2 vUv; varying vec4 vC;
    void main() { vUv = uv; vC = iCol;
      vec3 right = normalize(vec3(viewMatrix[0][0], 0.0, viewMatrix[2][0]));
      vec3 w = iPos.xyz + right * position.x * iPos.w + vec3(0.0, position.y * iPos.w * 1.55, 0.0);
      vec4 mvPosition = viewMatrix * vec4(w, 1.0); mvPosition.z += 0.12; gl_Position = projectionMatrix * mvPosition;
      #include <fog_vertex>
    }`, /* glsl */`
    uniform float uTime; uniform sampler2D uNoise; varying vec2 vUv; varying vec4 vC;
    void main() {
      float t = uTime * 0.85 + vC.a * 7.0;
      vec2 p = vec2((vUv.x - 0.5) * 2.0, vUv.y);
      float n = texture2D(uNoise, vec2(p.x * 0.16 + vC.a, p.y * 0.20 - t * 0.42)).r, n2 = texture2D(uNoise, vec2(p.x * 0.35 - vC.a, p.y * 0.42 - t * 0.8)).g;
      p.x += (n - 0.5) * 1.5 * p.y;
      float w = mix(0.62, 0.02, pow(p.y, 0.8)) * smoothstep(-0.02, 0.16, p.y);
      float f = smoothstep(w, w * 0.25, abs(p.x)) * smoothstep(1.0, 0.45, p.y + (n2 - 0.5) * 0.7);
      vec3 col = mix(vC.rgb * vec3(1.0, 0.42, 0.30), vC.rgb, smoothstep(0.1, 0.55, f));
      col = mix(col, vec3(1.0, 0.95, 0.74), smoothstep(0.55, 1.0, f) * smoothstep(0.75, 0.1, p.y));
      gl_FragColor = vec4(col, 1.0);
      #include <colorspace_fragment>
      gl_FragColor = vec4(gl_FragColor.rgb * f, f * 0.55);
    }`);
}

/** Portal surface: swirling light between two colors. uv = -1..1, aKey = arch shape: distance to the frame. */
export function portalMaterial() {
  return shader({ side: THREE.DoubleSide }, pick('uTime', 'uNoise'), /* glsl */`
    attribute vec3 aC1; attribute vec3 aC2; attribute float aRim; varying vec2 vUv; varying vec3 vC1, vC2; varying float vRim;
    void main() { vUv = uv; vC1 = aC1; vC2 = aC2; vRim = aRim; vec4 mvPosition = modelViewMatrix * vec4(position, 1.0); gl_Position = projectionMatrix * mvPosition;
      #include <fog_vertex>
    }`, /* glsl */`
    uniform float uTime; uniform sampler2D uNoise; varying vec2 vUv; varying vec3 vC1, vC2; varying float vRim;
    void main() {
      vec2 p = vUv; float r = length(p), a = atan(p.y, p.x);
      float tw = a + 2.6 / (r + 0.35) + uTime * 0.55;
      vec2 q = vec2(cos(tw), sin(tw)) * r;
      float n = texture2D(uNoise, q * 0.22 + uTime * 0.013).r, m = texture2D(uNoise, q * 0.55 - uTime * 0.02).g;
      float arms = 0.5 + 0.5 * sin(a * 3.0 + 5.0 / (r + 0.3) + uTime * 1.6 + n * 4.0);
      vec3 col = mix(vC2 * 0.22, vC1, smoothstep(0.25, 0.85, n * 0.6 + arms * 0.45));
      col += vC2 * smoothstep(0.55, 0.95, m * 0.7 + arms * 0.4) * 0.8;
      col += (vC1 * 0.6 + 0.4) * exp(-r * 4.2) * 1.3;
      col += (vC1 + 0.25) * smoothstep(0.30, 0.0, vRim) * (0.8 + 0.25 * sin(uTime * 2.3));
      col += vec3(1.0) * smoothstep(0.93, 0.99, texture2D(uNoise, q * 1.4 + uTime * 0.05).a) * 0.35 * (1.0 - r * 0.6);
      gl_FragColor = vec4(col, 1.0);${END}
    }`);
}

/** Soft light shafts for the stage. */
export function beamMaterial() {
  return shader({ transparent: true, depthWrite: false, side: THREE.DoubleSide, blending: THREE.AdditiveBlending }, pick('uTime', 'uNoise'), /* glsl */`
    varying float vY; varying vec3 vC; varying float vF; varying vec3 vP;
    void main() { vY = position.y; vC = instanceColor; vec4 w = instanceMatrix * vec4(position, 1.0); vP = w.xyz;
      vec4 mvPosition = modelViewMatrix * w; vec3 n = normalize((modelViewMatrix * instanceMatrix * vec4(normal, 0.0)).xyz); vF = abs(dot(n, normalize(mvPosition.xyz))); gl_Position = projectionMatrix * mvPosition;
      #include <fog_vertex>
    }`, /* glsl */`
    uniform float uTime; uniform sampler2D uNoise; varying float vY; varying vec3 vC; varying float vF; varying vec3 vP;
    void main() {
      float d = texture2D(uNoise, vP.xy * 0.08 + uTime * 0.03).r;
      float a = pow(vF, 1.6) * pow(1.0 - vY, 1.4) * (0.55 + 0.6 * d) * 0.55;
      gl_FragColor = vec4(vC, a);
      #include <colorspace_fragment>
    }`);
}

/** Plump evening clouds (instanced blobs) and the soft sea of cloud under the island. */
export function cloudMaterial() {
  return shader({}, pick('uTime', 'uSunDir', 'uSunCol', 'uSkyTop'), /* glsl */`
    attribute vec3 iDrift; varying vec3 vN; varying float vH; uniform float uTime;
    void main() {
      float a = iDrift.x * uTime; float c = cos(a), s = sin(a);
      vec4 w = instanceMatrix * vec4(position, 1.0); w.xz = mat2(c, s, -s, c) * w.xz; w.y += sin(uTime * 0.12 + iDrift.y) * 0.8;
      vec3 n = mat3(instanceMatrix) * normal; n.xz = mat2(c, s, -s, c) * n.xz; vN = normalize(n); vH = position.y;
      vec4 mvPosition = viewMatrix * w; gl_Position = projectionMatrix * mvPosition;
      #include <fog_vertex>
    }`, /* glsl */`
    varying vec3 vN; varying float vH; uniform vec3 uSunDir, uSunCol, uSkyTop;
    void main() {
      vec3 n = normalize(vN); float l = smoothstep(-0.35, 0.95, dot(n, normalize(uSunDir * vec3(1.0, 0.7, 1.0))));
      vec3 col = mix(vec3(0.36, 0.27, 0.52), vec3(0.93, 0.46, 0.43), smoothstep(0.0, 0.55, l));
      col = mix(col, vec3(1.0, 0.80, 0.62), smoothstep(0.45, 1.0, l));
      col = mix(col, vec3(0.62, 0.42, 0.62), smoothstep(0.2, -0.6, vH) * 0.6);
      gl_FragColor = vec4(col, 1.0);${END}
    }`);
}
export function seaMaterial() {
  return shader({ transparent: true, depthWrite: false }, pick('uTime', 'uNoise', 'uSunDir'), /* glsl */`
    varying vec3 vP;
    void main() { vP = (modelMatrix * vec4(position, 1.0)).xyz; vec4 mvPosition = viewMatrix * vec4(vP, 1.0); gl_Position = projectionMatrix * mvPosition;
      #include <fog_vertex>
    }`, /* glsl */`
    uniform float uTime; uniform sampler2D uNoise; uniform vec3 uSunDir; varying vec3 vP;
    void main() {
      vec2 p = vP.xz; float r = length(p);
      float a = texture2D(uNoise, p * 0.0042 + uTime * 0.0006).r, b = texture2D(uNoise, p * 0.013 - uTime * 0.0011).r, c = texture2D(uNoise, p * 0.035 + uTime * 0.0016).g;
      float h = a * 0.55 + b * 0.3 + c * 0.15;
      vec2 e = normalize(uSunDir.xz) * 9.0;
      float h2 = texture2D(uNoise, (p + e) * 0.0042 + uTime * 0.0006).r * 0.55 + texture2D(uNoise, (p + e) * 0.013 - uTime * 0.0011).r * 0.3 + c * 0.15;
      float l = clamp(0.5 + (h - h2) * 5.0, 0.0, 1.0);
      vec3 col = mix(vec3(0.24, 0.17, 0.42), vec3(0.86, 0.42, 0.47), smoothstep(0.32, 0.62, h));
      col = mix(col, vec3(1.0, 0.70, 0.52), l * smoothstep(0.35, 0.75, h));
      gl_FragColor = vec4(col, smoothstep(0.24, 0.50, h + smoothstep(90.0, 260.0, r) * 0.4));${END}
    }`);
}

/** Sky lanterns that rise for ever (instanced: iA = start xyz + phase, iB = speed, sway, size). */
export function skyLanternMaterial() {
  return shader({}, pick('uTime'), /* glsl */`
    attribute vec4 iA; attribute vec3 iB; uniform float uTime; varying float vY; varying float vK;
    void main() {
      float H = 62.0, f = fract(iA.w + uTime * iB.x / H); vec3 c = iA.xyz + vec3(sin(uTime * 0.21 + iA.w * 40.0) * iB.y, f * H, cos(uTime * 0.17 + iA.w * 60.0) * iB.y);
      float grow = smoothstep(0.0, 0.06, f) * smoothstep(1.0, 0.82, f); vY = position.y; vK = 0.88 + 0.12 * sin(uTime * 3.0 + iA.w * 90.0);
      vec4 mvPosition = viewMatrix * vec4(c + position * iB.z * grow, 1.0); gl_Position = projectionMatrix * mvPosition;
      #include <fog_vertex>
    }`, /* glsl */`
    varying float vY; varying float vK;
    void main() { gl_FragColor = vec4(mix(vec3(1.0, 0.66, 0.24), vec3(0.95, 0.24, 0.07), smoothstep(-0.45, 0.75, vY)) * vK, 1.0);${END} }`);
}

/** Birds: two flapping triangles each, circling. iA = (center xyz, radius), iB = (speed, phase, size, height swing). */
export function birdMaterial() {
  return shader({ side: THREE.DoubleSide }, pick('uTime'), /* glsl */`
    attribute vec4 iA; attribute vec4 iB; uniform float uTime;
    void main() {
      float a = uTime * iB.x + iB.y, s = sign(iB.x); vec3 c = iA.xyz + vec3(cos(a) * iA.w, sin(uTime * 0.4 + iB.y * 3.0) * iB.w, sin(a) * iA.w);
      float fl = sin(uTime * 7.0 + iB.y * 9.0) * smoothstep(-0.4, 0.5, sin(uTime * 0.6 + iB.y * 5.0));
      vec3 p = position * iB.z; p.y += abs(position.x) * fl * 0.75 * iB.z;
      vec3 fw = vec3(-sin(a), 0.0, cos(a)) * s, rt = vec3(fw.z, 0.0, -fw.x);
      vec4 mvPosition = viewMatrix * vec4(c + rt * p.x + vec3(0.0, p.y, 0.0) + fw * p.z, 1.0); gl_Position = projectionMatrix * mvPosition;
      #include <fog_vertex>
    }`, `void main() { gl_FragColor = vec4(0.16, 0.10, 0.24, 1.0);${END} }`);
}

// ------------------------------------------------------------------ particles (all motion happens on the graphics card)
export const PK = { halo: 0, firefly: 1, petal: 2, ember: 3, mist: 4, drop: 5, swirl: 6, burst: 7 };
export class Sparkles {
  constructor() { this.a = { position: [], aSeed: [], aKind: [], aColor: [] }; }
  add(kind, p, color, size, reach = 0, extra = 0) {
    const c = lin(color), a = this.a;
    a.position.push(...p); a.aSeed.push(Math.random(), Math.random(), Math.random(), Math.random()); a.aKind.push(kind, size, reach, extra); a.aColor.push(...c);
  }
  build() {
    const g = new THREE.BufferGeometry();
    for (const [k, n] of [['position', 3], ['aSeed', 4], ['aKind', 4], ['aColor', 3]]) g.setAttribute(k, new THREE.Float32BufferAttribute(this.a[k], n));
    const m = new THREE.ShaderMaterial({
      uniforms: pick('uTime', 'uH', 'uBurst', 'uBurstCol'), transparent: true, depthWrite: false,
      blending: THREE.CustomBlending, blendSrc: THREE.OneFactor, blendDst: THREE.OneMinusSrcAlphaFactor,
      vertexShader: /* glsl */`
        attribute vec4 aSeed; attribute vec4 aKind; attribute vec3 aColor; uniform float uTime, uH; uniform vec4 uBurst[6]; uniform vec3 uBurstCol[6];
        varying vec4 vC; varying vec3 vS;
        void main() {
          vec3 p = position, col = aColor; float k = aKind.x, sz = aKind.y, R = aKind.z, t = uTime, a = 1.0, cover = 0.0, sh = 0.0, pull = 0.0, ang = 0.0;
          if (k < 0.5) { a = 0.42 + 0.05 * sin(t * 3.0 + aSeed.x * 40.0) + 0.03 * sin(t * 11.0 + aSeed.y * 40.0); pull = 0.35 + sz * 0.12; }
          else if (k < 1.5) {
            float s = t * (0.18 + 0.25 * aSeed.y);
            p += R * vec3(sin(s + aSeed.x * 6.28) + 0.4 * sin(s * 2.7 + aSeed.z * 9.0), 0.3 * sin(s * 1.9 + aSeed.w * 6.28), cos(s * 1.1 + aSeed.z * 6.28) + 0.4 * cos(s * 2.3 + aSeed.x * 9.0));
            a = smoothstep(0.15, 0.95, 0.5 + 0.5 * sin(t * (0.8 + aSeed.y * 1.6) + aSeed.w * 40.0));
          } else if (k < 2.5) {
            float f = fract(aSeed.x + t * (0.030 + 0.03 * aSeed.y)); p.y -= f * R; p.x += sin(t * 0.7 + aSeed.z * 20.0) * 0.9 + f * 5.0; p.z += cos(t * 0.5 + aSeed.w * 20.0) * 0.9 + f * 3.0;
            a = smoothstep(0.0, 0.05, f) * smoothstep(1.0, 0.93, f) * 0.95; cover = 1.0; sh = 1.0; ang = t * (0.8 + aSeed.y * 1.6) + aSeed.z * 30.0;
          } else if (k < 3.5) {
            float f = fract(aSeed.x + t * (0.22 + 0.25 * aSeed.y)); p.y += f * R; p.x += sin(f * 9.0 + aSeed.z * 20.0) * 0.3 * f * R * 0.4; p.z += cos(f * 7.0 + aSeed.w * 20.0) * 0.3 * f * R * 0.4; a = 1.0 - f; sz *= 1.0 - 0.5 * f;
          } else if (k < 4.5) {
            float f = fract(aSeed.x + t * (0.16 + 0.12 * aSeed.y)); p += vec3((aSeed.y - 0.5) * 2.0 * R, f * 1.7, (aSeed.z - 0.4) * 1.6 + f * 1.3); sz *= 0.7 + 1.6 * f; a = 0.20 * sin(3.14159 * f); cover = 0.7;
          } else if (k < 5.5) {
            float v = aKind.w, T = 2.05 * v / 9.0, tt = fract(aSeed.x + t / T) * T, q = aSeed.y * 6.2832; p += vec3(cos(q) * R * tt, v * tt - 4.5 * tt * tt, sin(q) * R * tt); a = 0.8; cover = 0.4;
          } else if (k < 6.5) {
            float f = fract(aSeed.x + t * (0.14 + 0.1 * aSeed.y)), q = aSeed.y * 6.2832 + f * 7.0; p += vec3(cos(q) * R * (1.0 - 0.35 * f), f * aKind.w, sin(q) * R * (1.0 - 0.35 * f)); a = sin(3.14159 * f);
          } else {
            int i = int(aKind.w + 0.5); vec4 b = uBurst[0]; vec3 bc = uBurstCol[0];
            for (int j = 1; j < 6; j++) if (j == i) { b = uBurst[j]; bc = uBurstCol[j]; }
            float tt = t - b.w;
            if (tt < 0.0 || tt > 2.4) { gl_Position = vec4(2.0, 2.0, 2.0, 1.0); gl_PointSize = 0.0; return; }
            vec3 d = normalize(aSeed.xyz - 0.5); p = b.xyz + d * R * (0.8 + 0.4 * aSeed.w) * (1.0 - exp(-2.6 * tt)); p.y -= 1.1 * tt * tt;
            a = smoothstep(2.4, 0.9, tt) * (0.75 + 0.25 * sin(t * 30.0 + aSeed.x * 50.0)); col = mix(vec3(1.0), bc, smoothstep(0.0, 0.35, tt)); sz *= 1.0 - 0.25 * tt;
          }
          vec4 mv = viewMatrix * vec4(p, 1.0); mv.z += pull; float dist = max(0.1, -mv.z);
          gl_PointSize = clamp(sz * uH * projectionMatrix[1][1] * 0.5 / dist, 1.0, 420.0);
          if (k < 0.5) a *= smoothstep(0.6, 2.5, dist) * exp(-dist * 0.006);
          vC = vec4(col, a); vS = vec3(cover, sh, ang); gl_Position = projectionMatrix * mv;
        }`,
      fragmentShader: /* glsl */`
        varying vec4 vC; varying vec3 vS;
        void main() {
          vec2 q = gl_PointCoord - 0.5; float a;
          if (vS.y > 0.5) { float c = cos(vS.z), s = sin(vS.z); q = mat2(c, s, -s, c) * q; q.y *= 1.4 + 1.3 * abs(sin(vS.z * 1.7)); a = smoothstep(0.5, 0.40, length(q)); }
          else { float d = max(0.0, 1.0 - length(q) * 2.0); a = d * d * (0.65 + 0.7 * d * d); }
          a *= vC.a; if (a < 0.004) discard;
          gl_FragColor = vec4(vC.rgb, 1.0);
          #include <colorspace_fragment>
          gl_FragColor = vec4(gl_FragColor.rgb * a, a * vS.x);
        }`,
    });
    const o = new THREE.Points(g, m);
    o.name = 'lobby_sparkles'; o.frustumCulled = false; o.renderOrder = 8;
    this.a = null;
    return o;
  }
}
