// lobby.js — "Lantern Isle", the default map: a floating island at dusk with a plaza and fountain, a waterfall
// cliff with the great lantern tree, a portal court for the minigames, a stage, a campfire, a mushroom grove,
// a moored sky ship and the Sky Steps (a jump course). Everything is generated here; world.js shows it.
//
// x = east, z = south, y = up, meters. You arrive south of the fountain and look north.
import * as THREE from 'three';
import {
  AREA, Builder, Colliders, IS_MOBILE, PK, Sparkles, TAU, U, beamMaterial, birdMaterial, clamp, cloudMaterial, contour, fallMaterial, flameMaterial, flat,
  groundMaterial, lerp, lin, makeNoise, matrix, padMaterial, portalMaterial, prism, propMaterial, rng, seaMaterial, shape, skyLanternMaterial, smooth,
  soupOf, tuftMaterial, waterMaterial,
} from './lobbykit.js';

const WARM = '#ffae57', AMBER = '#ffc877', CORAL = '#ff7a59', TEAL = '#35c4b5', PINK = '#ff7fb2', VIOLET = '#a77bff', CYAN = '#6fe3ff', CREAM = '#ffe9c9';
const WOOD = '#8d5539', WOOD2 = '#b27748', DARKWOOD = '#54334a', ROCK = ['#5b4a72', '#9a85a0'], MOSS = '#5f9f55', STONE = '#cbb3b0', IRON = '#3a3350';
const PAVE = ['#e8c9a8', '#dcb693', '#d3a78f', '#ecd6b8', '#cb9c8d', '#e0c2a6'];

// ------------------------------------------------------------------ the island's outline and its water
const RIM = [[0, 47], [20, 45], [45, 41.5], [70, 38.5], [90, 37.5], [115, 34.5], [135, 33.5], [160, 32], [180, 31], [205, 32], [225, 34], [250, 35.5], [270, 37], [295, 36.5], [317, 38.5], [340, 47.3], [360, 47]];
function rim(a) {                                         // a = 0 north, clockwise, radians
  const d = ((a * 180 / Math.PI) % 360 + 360) % 360, n = RIM.length - 1;
  let i = 0; while (RIM[i + 1][0] <= d) i++;
  const at = (k) => { const w = Math.floor(k / n); const e = RIM[k - w * n]; return [e[0] + w * 360, e[1]]; };
  const [x0, y0] = at(i - 1), [x1, y1] = at(i), [x2, y2] = at(i + 1), [x3, y3] = at(i + 2), h = x2 - x1, t = (d - x1) / h;
  const m1 = (y2 - y0) / (x2 - x0) * h, m2 = (y3 - y1) / (x3 - x1) * h, t2 = t * t, t3 = t2 * t;
  const v = (2 * t3 - 3 * t2 + 1) * y1 + (t3 - 2 * t2 + t) * m1 + (3 * t2 - 2 * t3) * y2 + (t3 - t2) * m2;
  return v + Math.sin(a * 9) * 0.45 + Math.sin(a * 17 + 2) * 0.35;
}
const rimPoint = (a, inset = 0) => { const r = rim(a) - inset; return [Math.sin(a) * r, -Math.cos(a) * r]; };
const landSdf = (x, z) => Math.hypot(x, z) - rim(Math.atan2(x, -z));
const POND = { x: 0, z: -17.9, a: 8.5, b: 4.9 };
const STREAM = [[5.5, -17.6, 1.9], [12.6, -13.9, 1.35], [20, -11.9, 1.3], [28, -12.6, 1.35], [44, -14.2, 1.9]];
function waterSdf(x, z) {
  const ex = (x - POND.x) / POND.a, ez = (z - POND.z) / POND.b, k = Math.hypot(ex, ez);
  let d = (k - 1) * Math.min(POND.a, POND.b) * (0.75 + 0.25 * Math.min(1, k)) + Math.sin(x * 1.3) * 0.18 + Math.sin(z * 1.7 + x) * 0.14;
  for (let i = 0; i < STREAM.length - 1; i++) {
    const [ax, az, aw] = STREAM[i], [bx, bz, bw] = STREAM[i + 1], dx = bx - ax, dz = bz - az;
    const t = clamp(((x - ax) * dx + (z - az) * dz) / (dx * dx + dz * dz), 0, 1), q = Math.hypot(x - ax - dx * t, z - az - dz * t) - lerp(aw, bw, t);
    const h = clamp(0.5 + 0.5 * (q - d) / 1.4, 0, 1);
    d = lerp(q, d, h) - 1.4 * h * (1 - h);
  }
  return d;
}

export const SPAWN = [4.6, 0, 8.4];

export class Lobby {
  constructor() {
    this.group = new THREE.Group(); this.group.name = 'DefaultMap';
    this.M = null;                    // current frame for nested coordinates
    this.lamps = []; this.flames = []; this.pads = []; this.boosts = []; this.portals = []; this.movers = [];
    this.dirt = []; this.shade = []; this.blocked = [];
    this.R = rng(20260);
    this.col = new Colliders(this);
    this.dots = new Sparkles();
    this.signs = []; this.falls = { pos: [], uv: [], across: [], k: [] };
    this.water = { pos: [], shore: [], flow: [] };
    this.portalGeo = { pos: [], uv: [], c1: [], c2: [], rim: [] };
    this.padGeo = { pos: [], nor: [], col: [], pad: [] };
    this.time = 0; this.burstNext = 0; this.burstWait = 0;
    if (!U.uNoise.value) U.uNoise.value = makeNoise();

    const B = (n) => new Builder(n, this);
    const b = this.b = { rock: B('rock'), pave: B('pave'), mid: B('plaza'), cliff: B('cliff'), tree: B('tree'), portal: B('portals'), stage: B('stage'), camp: B('camp'), grove: B('grove'), dock: B('dock'), sky: B('skysteps'), trees: B('trees'), far: B('far') };
    this._island(b.rock);
    this._plaza(b.pave, b.mid);
    this._cliff(b.cliff);
    this._grandTree(b.tree);
    this._portalCourt(b.portal, b.pave);
    this._stage(b.stage, b.pave);
    this._camp(b.camp, b.pave);
    this._grove(b.grove);
    this._dock(b.dock);
    this._skySteps(b.sky);
    this._planting(b.trees);
    this._far(b.far);
    this._assemble();
  }

  // ---------------------------------------------------------------- helpers
  /** Run fn with everything placed relative to (x, y, z), turned by ry. */
  at(x, y, z, ry, fn, s = 1) {
    const before = this.M, m = matrix([x, y, z], [0, ry, 0], s);
    this.M = before ? before.clone().multiply(m) : m;
    fn(); this.M = before;
  }
  wp(x, y, z) { const v = new THREE.Vector3(x, y, z); if (this.M) v.applyMatrix4(this.M); return [v.x, v.y, v.z]; }
  lamp(x, y, z, c = WARM, i = 1, d = 7, halo = 1.5) {
    const p = this.wp(x, y, z);
    if (i > 0) this.lamps.push({ p, lc: lin(c), i, d });
    if (halo) this.dots.add(PK.halo, p, c, halo);
    return p;
  }
  fire(x, y, z, size = 0.6, c = '#ff9a35') { this.flames.push({ p: this.wp(x, y, z), size, c: lin(c) }); }
  shadeAt(x, z, r, a = 0.5) { const p = this.wp(x, 0, z); this.shade.push([p[0], p[2], r, a]); }
  block(x, z, r) { const p = this.wp(x, 0, z); this.blocked.push([p[0], p[2], r]); }
  sign(text, x, y, z, ry, h, c = CREAM, tilt = 0) { const m = matrix([x, y, z], [tilt, ry, 0]); if (this.M) m.premultiply(this.M); this.signs.push({ text, m, h, c }); }

  /** A paper lantern (hangs from its top at y). */
  paper(b, x, y, z, s = 1, c = WARM, o = {}) {
    const ph = x * 3.1 + z * 1.7, sw = { sway: o.sway ?? 0.03, ph };
    b.add(shape('sph', 8, 5), { p: [x, y - 0.3 * s, z], s: [0.21 * s, 0.25 * s, 0.21 * s], c: [c, o.hi || '#ffd08a'], glow: o.glow ?? 0.72, j: 0.05, ...sw });
    b.cyl(0.1 * s, 0.1 * s, 0.05 * s, x, y - 0.08 * s, z, DARKWOOD, { n: 6, ...sw }); b.cyl(0.08 * s, 0.08 * s, 0.05 * s, x, y - 0.58 * s, z, DARKWOOD, { n: 6, ...sw });
    b.box(0.015 * s, 0.22 * s, 0.015 * s, x, y - 0.69 * s, z, '#ffcf6b', sw);
    this.lamp(x, y - 0.3 * s, z, c, o.i ?? 0.8, o.d ?? 6, (o.halo ?? 1.5) * s);
  }
  /** Lamp post with one hanging lantern on a bracket (toward local +x). */
  post(b, x, z, ry = 0, c = WARM, h = 2.75, y = 0) {
    this.at(x, y, z, ry, () => {
      b.cyl(0.16, 0.24, 0.22, 0, 0, 0, STONE, { n: 6 });
      b.cyl(0.05, 0.075, h, 0, 0.15, 0, DARKWOOD, { n: 6 });
      b.beam([-0.12, h, 0], [0.62, h + 0.08, 0], 0.06, DARKWOOD); b.beam([0, h - 0.42, 0], [0.36, h + 0.02, 0], 0.045, DARKWOOD);
      this.paper(b, 0.52, h, 0, 1.12, c, { i: 1.15, d: 7.5, halo: 1.8 });
      this.col.cyl('~posts', 0.13, h, 0, 0, 0, 6);
      this.shadeAt(0, 0, 0.5, 0.35);
    });
  }
  /** String of little lights between two points. */
  garland(b, p, q, sag = 0.8, n = 9, cs = [WARM, CORAL, AMBER, PINK, TEAL], o = {}) {
    const at = (t) => [lerp(p[0], q[0], t), lerp(p[1], q[1], t) - sag * 4 * t * (1 - t), lerp(p[2], q[2], t)];
    const seg = Math.max(6, Math.round(n * 0.9));
    for (let i = 0; i < seg; i++) b.beam(at(i / seg), at((i + 1) / seg), 0.012, IRON, { round: true, n: 3 });
    for (let i = 0; i < n; i++) {
      const w = at((i + 0.5) / n), c = cs[i % cs.length];
      if (o.paper && i % o.paper === 0) { this.paper(b, w[0], w[1], w[2], 0.85, c, { i: 0.45, d: 5, halo: 1.2 }); continue; }
      b.add(shape('oct'), { p: [w[0], w[1] - 0.11, w[2]], s: [0.075, 0.11, 0.075], c, glow: 1.7, sway: 0.012 });
      this.dots.add(PK.halo, this.wp(w[0], w[1] - 0.11, w[2]), c, 0.5);
    }
    const m = at(0.5), z = this.wp(m[0], m[1], m[2]); this.lamps.push({ p: z, lc: lin(cs[0]), i: 0.35, d: 6 });
  }
  bench(b, x, z, ry, w = 1.8, y = 0, c = WOOD2) {
    this.at(x, y, z, ry, () => {
      for (let i = 0; i < 3; i++) b.box(w, 0.06, 0.15, 0, 0.45, -0.18 + i * 0.18, c, { j: 0.16 });
      b.box(w, 0.1, 0.05, 0, 0.72, -0.31, c); b.box(w, 0.1, 0.05, 0, 0.88, -0.34, c);
      for (const s of [-1, 1]) { b.box(0.09, 0.44, 0.44, s * (w / 2 - 0.16), 0.22, 0, IRON); b.box(0.06, 0.55, 0.06, s * (w / 2 - 0.16), 0.68, -0.33, IRON, { r: [-0.12, 0, 0] }); }
      this.col.box('~seats', w, 0.47, 0.6, 0, 0.235, -0.02);
      this.shadeAt(0, 0, 1.1, 0.35);
    });
  }
  /** Boulder: a bumpy lump, mossy on top. */
  boulder(b, x, y, z, sx, sy, sz, ry = 0, o = {}) { b.add(shape(o.big ? 'ico' : 'dod', 1), { p: [x, y, z], r: [0, ry, 0], s: [sx, sy, sz], c: o.c || ROCK, top: o.top ?? MOSS, d: 0.34, j: 0.1 }); }
  /** Paving stone: a ring segment with a chamfer. */
  wedge(b, r0, r1, a0, a1, y0, y1, c, o = {}) {
    const n = o.seg || 2, g = (o.gap ?? 0.035), P = (r, a, y) => [Math.sin(a) * r, y, -Math.cos(a) * r];
    for (let i = 0; i < n; i++) {
      const u = lerp(a0, a1, i / n), v = lerp(a0, a1, (i + 1) / n), e = 0.03, ui = i ? u : u + (g + e) / r1, vi = i < n - 1 ? v : v - (g + e) / r1, uo = i ? u : u + g / r1, vo = i < n - 1 ? v : v - g / r1;
      const R0 = r0 + g + e, R1 = r1 - g - e, q0 = r0 + g, q1 = r1 - g;
      b.face([P(R0, ui, y1), P(R0, vi, y1), P(R1, vi, y1), P(R1, ui, y1)], { c, ...o });
      b.face([P(q1, uo, y0), P(R1, ui, y1), P(R1, vi, y1), P(q1, vo, y0)], { c, ...o });
      b.face([P(R0, ui, y1), P(q0, uo, y0), P(q0, vo, y0), P(R0, vi, y1)], { c, ...o });
      if (!i) b.face([P(q0, uo, y0), P(R0, ui, y1), P(R1, ui, y1), P(q1, uo, y0)], { c, ...o });
      if (i === n - 1) b.face([P(R0, vi, y1), P(q0, vo, y0), P(q1, vo, y0), P(R1, vi, y1)], { c, ...o });
    }
  }
  /** Tile that reacts to feet. poly = flat corners [[x,z]...]; pattern 0 rune, 1 dance, 2 mushroom. */
  pad(poly, y, c, pattern, phase, trig) {
    const g = this.padGeo, idx = this.pads.length, col = lin(c);
    const W = poly.map(([x, z, dy = 0]) => this.wp(x, y + dy, z));
    let cx = 0, cy = 0, cz = 0; for (const p of W) { cx += p[0]; cy += p[1]; cz += p[2]; } cx /= W.length; cy /= W.length; cz /= W.length;
    for (let i = 0; i < W.length; i++) { const p = W[i], q = W[(i + 1) % W.length]; this._padTri([cx, cy, cz], p, q, col, idx, pattern, phase, g); }
    this.pads.push({ x: cx, y: cy, z: cz, r: trig, s: 0 });
    return idx;
  }
  _padTri(a, b, c, col, idx, pattern, phase, g = this.padGeo) {
    let ux = b[0] - a[0], uy = b[1] - a[1], uz = b[2] - a[2], vx = c[0] - a[0], vy = c[1] - a[1], vz = c[2] - a[2];
    let nx = uy * vz - uz * vy, ny = uz * vx - ux * vz, nz = ux * vy - uy * vx; const L = Math.hypot(nx, ny, nz) || 1;
    if (ny < 0 && pattern !== 2) { nx = -nx; ny = -ny; nz = -nz; [b, c] = [c, b]; }
    for (const p of [a, b, c]) { g.pos.push(...p); g.nor.push(nx / L, ny / L, nz / L); g.col.push(...col); g.pad.push(idx, pattern, phase); }
  }
  /** Water sheet falling along a side profile [[y, out], ...], w wide, facing local +z. */
  fall(profile, w, o = {}) {
    const f = this.falls, n = o.n || 3; let len = 0; const S = profile.map((p, i) => { if (i) len += Math.hypot(p[0] - profile[i - 1][0], p[1] - profile[i - 1][1]); return len; });
    const V = (i, k) => { const t = k / n, bulge = Math.sin(t * Math.PI) * (o.bulge ?? 0.25) * (S[i] / len); return { p: this.wp((t - 0.5) * w * (1 + (o.flare || 0) * S[i] / len), profile[i][0], profile[i][1] + bulge), u: [t * w + (o.u || 0), S[i]], a: [t, S[i] / len] }; };
    for (let i = 0; i < profile.length - 1; i++) for (let k = 0; k < n; k++) for (const q of [V(i, k), V(i + 1, k), V(i + 1, k + 1), V(i, k), V(i + 1, k + 1), V(i, k + 1)]) { f.pos.push(...q.p); f.uv.push(...q.u); f.across.push(...q.a); f.k.push(o.speed || 1, o.alpha || 1, o.fade || 0); }
  }
  /** Round curtain of water (fountain tiers). */
  curtain(r0, r1, y0, y1, seg = 18, alpha = 0.75) {
    const f = this.falls, H = y0 - y1;
    for (let i = 0; i < seg; i++) for (let j = 0; j < 4; j++) {
      const P = (a, t) => { const k = a / seg * TAU, r = lerp(r0, r1, Math.sqrt(t)); return { p: this.wp(Math.sin(k) * r, y0 - H * t * t, Math.cos(k) * r), u: [a / seg * TAU * r1, H * t], a: [0.5, t] }; };
      const t0 = j / 4, t1 = (j + 1) / 4;
      for (const q of [P(i, t0), P(i, t1), P(i + 1, t1), P(i, t0), P(i + 1, t1), P(i + 1, t0)]) { f.pos.push(...q.p); f.uv.push(...q.u); f.across.push(...q.a); f.k.push(0.55, alpha, 0); }
    }
  }
  /** Flat disc of living water. */
  pool(r, y, depth = 2) {
    const w = this.water, n = 24;
    for (let i = 0; i < n; i++) { const a = i / n * TAU, c = (i + 1) / n * TAU; for (const [q, s] of [[[0, 0], -depth], [[Math.sin(a) * r, Math.cos(a) * r], 0], [[Math.sin(c) * r, Math.cos(c) * r], 0]]) { w.pos.push(...this.wp(q[0], y, q[1])); w.shore.push(s); w.flow.push(0, 0); } }
  }

  // ---------------------------------------------------------------- island
  _island(b) {
    const loops = contour((x, z) => Math.max(landSdf(x, z), -waterSdf(x, z)), AREA / 2, 0.5, 0.06);
    const land = this.land = loops[0];
    this.groundPolys = [land];
    // banks and the green lip along every edge
    for (let i = 0; i < land.length; i++) {
      const p = land[i], q = land[(i + 1) % land.length], edge = landSdf((p[0] + q[0]) / 2, (p[1] + q[1]) / 2) > -0.4;
      if (edge) b.face([[p[0], 0, p[1]], [q[0], 0, q[1]], [q[0] * 1.004, -0.5, q[1] * 1.004], [p[0] * 1.004, -0.5, p[1] * 1.004]], { c: ['#5f9a48', '#2f6a4a'], k: [0, 0, 1, 1], both: true });
      else b.face([[p[0], 0.0, p[1]], [q[0], 0.0, q[1]], [q[0], -0.62, q[1]], [p[0], -0.62, p[1]]], { c: ['#7d6a72', '#3b4a66'], k: [0, 0, 1, 1], both: true });
    }
    // rocky underside, layer by layer
    const N = 60, L = [[-0.45, 1.004], [-2.2, 1.012], [-5, 0.95], [-9, 0.8], [-14, 0.58], [-19, 0.36], [-24, 0.17], [-28, 0.03]], cs = ['#6d8a55', '#8b7391', '#7a6488', '#67537c', '#554470', '#463a64', '#3a3059', '#302850'];
    const R = rng(77), J = L.map((_, i) => Array.from({ length: N }, () => [1 + (R() - 0.5) * (i > 1 ? 0.2 : 0.02), (R() - 0.5) * (i > 1 ? 2.2 : 0.3)]));
    const V = (l, i) => { const a = (i % N) / N * TAU, r = rim(a) * L[l][1] * J[l][i % N][0], cx = l > 3 ? -2 * (l - 3) * 0.6 : 0; return [Math.sin(a) * r + cx, L[l][0] + J[l][i % N][1], -Math.cos(a) * r - (l > 3 ? 3 : 0)]; };
    for (let l = 0; l < L.length - 1; l++) for (let i = 0; i < N; i++) { b.face([V(l, i), V(l, i + 1), V(l + 1, i + 1)], { c: [cs[l], cs[l + 1]], k: [0, 0, 1], j: 0.14 }); b.face([V(l, i), V(l + 1, i + 1), V(l + 1, i)], { c: [cs[l], cs[l + 1]], k: [0, 1, 1], j: 0.14 }); }
    for (let i = 0; i < 96; i++) { const a = (i + R() * 0.6) / 96 * TAU, l = i % 3, q = lerp(1.0, 0.82, l / 2), r = rim(a) * q, s = 1.3 + R() * 1.7; b.add(shape('dod'), { p: [Math.sin(a) * r, -0.7 - s * 1.25 - l * 2.9 - R() * 0.8, -Math.cos(a) * r], r: [R(), a, R()], s: [s * 1.1, s * 1.25, s * 0.95], c: ['#5a4874', '#8f7a98'], d: 0.36, j: 0.12 }); }
    // glowing crystals and roots under the rim
    for (let i = 0; i < 34; i++) {
      const a = R() * TAU, l = 2 + Math.floor(R() * 3), p = V(l, Math.round(a / TAU * N)), c = [CYAN, VIOLET, PINK][i % 3], s = 0.5 + R() * 1.1;
      b.add(shape('cyl', 0.02, 0.5, 5), { p: [p[0], p[1] - s * 0.4, p[2]], r: [Math.PI + (R() - 0.5) * 0.9, a, (R() - 0.5) * 0.9], s: [s * 0.55, s * 2.6, s * 0.55], c: [c, '#ffffff'], glow: 0.75 });
      this.dots.add(PK.halo, [p[0], p[1] - s, p[2]], c, 3.4 * s);
    }
    // river bed
    const bed = this.bed = contour((x, z) => Math.max(waterSdf(x, z) - 0.7, landSdf(x, z) + 0.15), AREA / 2, 0.5, 0.1);
    for (const poly of bed) { b.add(soupOf(flat(poly, -0.47)), { c: '#3f6f86' }); this.col.geo('bed', flat(poly, -0.47)); }
    this.col.geo('ground', flat(land, 0));
    // stones on the river bed and along the shore
    for (let i = 0; i < land.length; i++) {
      const [x, z] = land[i]; if (landSdf(x, z) > -0.6 || R() < 0.35) continue;
      if (Math.hypot(x, z) < 13.4 || Math.abs(x) < 3.2 && z < -21) continue;
      const s = 0.18 + R() * 0.34; this.boulder(b, x + (R() - 0.5) * 0.4, 0.02, z + (R() - 0.5) * 0.4, s * 1.4, s * 0.8, s * 1.2, R() * 6, { top: R() < 0.6 ? MOSS : '#b9a3ac' });
    }
    for (let i = 0; i < 40; i++) { const x = (R() - 0.5) * 16, z = -17.9 + (R() - 0.5) * 9; if (waterSdf(x, z) < -0.5) this.boulder(b, x, -0.47, z, 0.3, 0.14, 0.26, R() * 6, { c: ['#46607c', '#6f8fa0'], top: '#7fa0a8' }); }
    // the water surface: a grid that ducks under the banks
    const S = 0.8, w = this.water;
    for (let x = -10; x < 42; x += S) for (let z = -24.8; z < -8; z += S) {
      const c = [[x, z], [x, z + S], [x + S, z + S], [x + S, z]], d = c.map(([u, v]) => waterSdf(u, v));
      if (Math.min(...d) > 0.5 || Math.max(...c.map(([u, v]) => landSdf(u, v))) > 0.3) continue;
      for (const i of [0, 1, 2, 0, 2, 3]) {
        const [u, v] = c[i], k = smooth(5, 12, u); w.pos.push(u, -0.13, v); w.shore.push(d[i]);
        let fx = 1, fz = 0; for (let s = 0; s < STREAM.length - 1; s++) if (u >= STREAM[s][0]) { const dx = STREAM[s + 1][0] - STREAM[s][0], dz = STREAM[s + 1][1] - STREAM[s][1], q = Math.hypot(dx, dz); fx = dx / q; fz = dz / q; }
        w.flow.push(fx * k * 1.7, fz * k * 1.7);
      }
    }
    // where the stream leaves the island
    const mouth = [37.0, -13.6];
    this.at(mouth[0], 0, mouth[1], Math.PI / 2 - 0.05, () => this.fall([[-0.13, -0.5], [-0.15, 0.35], [-0.7, 0.95], [-4, 1.5], [-10, 1.9], [-26, 2.4]], 3.4, { fade: 1, n: 3, flare: 0.5 }));
    for (let i = 0; i < 10; i++) this.dots.add(PK.mist, [38.6, -4 - i * 1.6, -13.8], '#d8c8ea', 3.2, 1.6);

    // the rim: rope fence you can see, solid wall you cannot
    const gate = (x, z) => (Math.abs(x) < 1.75 && z > 28) || Math.hypot(x - 23.6, z - 23.6) < 2.6 || Math.hypot(x + 24.6, z - 23.6) < 2.6;
    const W = 96, wall = [];
    for (let i = 0; i < W; i++) {
      const p = rimPoint(i / W * TAU, 0.75), q = rimPoint((i + 1) / W * TAU, 0.75);
      const steps = 4;
      for (let s = 0; s < steps; s++) {
        const u = [lerp(p[0], q[0], s / steps), lerp(p[1], q[1], s / steps)], v = [lerp(p[0], q[0], (s + 1) / steps), lerp(p[1], q[1], (s + 1) / steps)];
        if (gate((u[0] + v[0]) / 2, (u[1] + v[1]) / 2)) continue;
        const last = wall[wall.length - 1];
        if (last && last.i === i && last.v[0] === u[0]) last.v = v; else wall.push({ i, u, v });
      }
    }
    const P = []; for (const { u, v } of wall) P.push(u[0], -1, u[1], v[0], -1, v[1], v[0], 2.1, v[1], u[0], -1, u[1], v[0], 2.1, v[1], u[0], 2.1, u[1]);
    const wg = new THREE.BufferGeometry(); wg.setAttribute('position', new THREE.Float32BufferAttribute(P, 3)); this.col.geo('~rim|', wg);
    const posts = []; const F = 84;
    for (let i = 0; i <= F; i++) { const a = i / F * TAU, p = rimPoint(a, 0.55); posts.push(gate(p[0], p[1]) || waterSdf(p[0], p[1]) < 0.5 || (Math.abs(a - TAU) > 0.36 && a > 0.36 ? false : p[1] < -44 && false) ? null : p); }
    posts.forEach((p, i) => {
      if (!p) return;
      b.cyl(0.07, 0.1, 0.95, p[0], -0.05, p[1], DARKWOOD, { n: 5, r: [0, i, 0] }); b.ball(0.11, p[0], 0.95, p[1], WOOD2, { n: 0 });
      const q = posts[i + 1]; if (!q) return;
      for (const h of [0.82, 0.45]) { const m = [(p[0] + q[0]) / 2, h - 0.16, (p[1] + q[1]) / 2]; b.beam([p[0], h, p[1]], m, 0.028, '#d8b184', { round: true, n: 3 }); b.beam(m, [q[0], h, q[1]], 0.028, '#d8b184', { round: true, n: 3 }); }
    });
  }

  /** Stepping-stone path along a curve: dirt below, flat stones on top. */
  path(b, pts, width = 2, o = {}) {
    const c = new THREE.CatmullRomCurve3(pts.map(([x, z]) => new THREE.Vector3(x, 0, z)), false, 'centripetal'), L = c.getLength(), n = Math.round(L / 0.78), R = this.R;
    this.dirt.push({ pts: c.getSpacedPoints(Math.max(4, Math.round(L))).map((p) => [p.x, p.z]), w: width });
    for (let i = 0; i <= n; i++) {
      const p = c.getPointAt(i / n), t = c.getTangentAt(i / n), rows = Math.max(1, Math.round(width / 0.82));
      for (let k = 0; k < rows; k++) {
        const s = ((k + 0.5) / rows - 0.5) * width * 0.94 + (R() - 0.5) * 0.16, u = (R() - 0.5) * 0.2 + (k % 2) * 0.32, x = p.x - t.z * s + t.x * u, z = p.z + t.x * s + t.z * u;
        if (Math.hypot(x, z) < 13.05 || waterSdf(x, z) < 0.45 || landSdf(x, z) > -0.5 || o.skip?.(x, z) || R() < 0.06) continue;
        this.slab(b, x, 0, z, 0.36 + R() * 0.1, Math.atan2(t.x, t.z) + (R() - 0.5) * 0.7);
      }
    }
  }
  slab(b, x, y, z, r, ry, c = PAVE[Math.floor(this.R() * PAVE.length)], h = 0.045) {
    const n = 5 + Math.floor(this.R() * 3), P = [], Q = [], R = this.R;
    for (let i = 0; i < n; i++) { const a = ry + i / n * TAU + (R() - 0.5) * 0.3, q = r * (0.88 + R() * 0.26); P.push([x + Math.sin(a) * q * 0.9, y + h, z + Math.cos(a) * q * 0.9]); Q.push([x + Math.sin(a) * q, y - 0.01, z + Math.cos(a) * q]); }
    const j = 1 + (R() - 0.5) * 0.12, o = { c, j: 0.03 * j };
    for (let i = 1; i < n - 1; i++) b.face([P[0], P[i], P[i + 1]], o);
    for (let i = 0; i < n; i++) { const k = (i + 1) % n; b.face([Q[i], Q[k], P[k], P[i]], { c, j: 0.06 }); }
  }

  // ---------------------------------------------------------------- plaza
  _plaza(pv, b) {
    const R = this.R;
    this.dirt.push({ disc: [0, 0, 13.1] });
    const rings = [[3.45, 4.35, 20], [4.35, 5.3, 25], [5.3, 6.2, 30], [6.2, 7.0, 35], [7.0, 7.85, 40], [9.15, 10.1, 46], [10.1, 11.1, 50], [11.1, 12.05, 54]];
    rings.forEach(([r0, r1, n], q) => { const off = R(); for (let i = 0; i < n; i++) this.wedge(pv, r0, r1, (i + off) / n * TAU, (i + 1 + off) / n * TAU, 0, 0.035 + R() * 0.012, q === 1 || q === 4 ? ['#c98d86', '#d59c8d', '#b97f86'][Math.floor(R() * 3)] : PAVE[Math.floor(R() * PAVE.length)], { j: 0.05, seg: q > 2 ? 1 : 2 }); });
    for (let i = 0; i < 52; i++) this.wedge(pv, 12.1, 12.75, i / 52 * TAU, (i + 1) / 52 * TAU, 0, 0.11, i % 2 ? '#a88a9d' : '#bb9da6', { j: 0.05 });
    // the rune ring: 28 tiles that light up under your feet
    for (let i = 0; i < 28; i++) {
      const a0 = i / 28 * TAU, a1 = (i + 1) / 28 * TAU, am = (a0 + a1) / 2;
      this.wedge(pv, 7.9, 9.1, a0, a1, 0, 0.045, '#5d4b78', { j: 0.05 });
      this.at(Math.sin(am) * 8.5, 0, -Math.cos(am) * 8.5, -am, () => {
        const c = [CYAN, PINK, AMBER, VIOLET][i % 4], y = 0.058, idx = this.pad([[0, -0.36], [0.30, 0], [0, 0.36], [-0.30, 0]], y, c, 0, i / 28 * TAU * 2, 1.0);
        const g = this.padGeo, col = lin(c);
        const quad = (p) => { const W = p.map(([x, z]) => this.wp(x, y, z)); this._padTri(W[0], W[1], W[2], col, idx, 0, i / 28 * TAU * 2, g); this._padTri(W[0], W[2], W[3], col, idx, 0, i / 28 * TAU * 2, g); };
        for (const s of [-1, 1]) { quad([[s * 0.42, -0.46], [s * 0.49, -0.46], [s * 0.49, 0.46], [s * 0.42, 0.46]]); }
      });
    }
    this.block(0, 0, 13.4);

    // fountain
    const lathe = (pts, c, y = 0, seg = 20, o = {}) => b.add(soupOf(new THREE.LatheGeometry(pts.map(([r, h]) => new THREE.Vector2(r, h)), seg)), { p: [0, y, 0], c, ...o });
    lathe([[2.72, 0], [3.3, 0], [3.34, 0.12], [3.16, 0.18], [3.16, 0.4], [3.36, 0.46], [3.36, 0.56], [2.8, 0.56], [2.72, 0.44], [2.72, 0.02]], ['#b495a4', '#f2ddc9'], 0, 24);
    b.cyl(2.75, 2.75, 0.06, 0, 0, 0, '#3f6f86', { n: 20 });
    lathe([[1.0, 0], [0.72, 0.3], [0.42, 0.7], [0.5, 1.0], [1.55, 1.36], [1.72, 1.52], [1.62, 1.56], [1.3, 1.44], [0.3, 1.38]], ['#b495a4', '#f2ddc9'], 0, 16);
    lathe([[0.34, 1.3], [0.24, 1.7], [0.22, 2.1], [0.75, 2.36], [0.9, 2.5], [0.82, 2.54], [0.6, 2.44], [0.1, 2.42]], ['#c4a4ae', '#fbead6'], 0, 14);
    for (let i = 0; i < 8; i++) { const a = i / 8 * TAU; b.add(shape('sph', 6, 5), { p: [Math.sin(a) * 3.08, 0.66, Math.cos(a) * 3.08], s: 0.14, c: [WARM, '#fff0c0'], glow: 1.3 }); this.lamp(Math.sin(a) * 3.08, 0.68, Math.cos(a) * 3.08, WARM, 0.4, 3.5, 0.8); }
    this.pool(2.76, 0.4, 1.7); this.pool(1.42, 1.5, 0.8); this.pool(0.66, 2.49, 0.5);
    this.curtain(1.66, 1.95, 1.52, 0.4, 22, 0.62); this.curtain(0.86, 1.05, 2.5, 1.5, 16, 0.7);
    for (let i = 0; i < (IS_MOBILE ? 70 : 150); i++) this.dots.add(PK.drop, [0, 2.6, 0], i % 3 ? '#d6f3ff' : '#ffffff', 0.09 + R() * 0.07, 0.5 + R() * 0.3, 2.5 + R() * 0.4);
    for (let k = 0; k < 6; k++) { const a = (k + 0.5) / 6 * TAU; for (let i = 0; i < (IS_MOBILE ? 5 : 9); i++) this.dots.add(PK.swirl, [Math.sin(a) * 2.2, 0.4, Math.cos(a) * 2.2], '#c9f4ff', 0.07, 0.10, 1.1); }
    this.col.cyl('fountain', 3.36, 0.5, 0, 0, 0, 16); this.col.cyl('fountain', 0.8, 2.6, 0, 0, 0, 8);
    // the star that hovers above it
    const sb = new Builder('star', this);
    sb.add(shape('oct'), { s: [0.42, 0.74, 0.42], c: ['#ff9f6b', '#fff3c4'], glow: 1.35, j: 0.12 });
    for (let i = 0; i < 4; i++) sb.add(shape('oct'), { p: [Math.sin(i * TAU / 4) * 0.62, 0, Math.cos(i * TAU / 4) * 0.62], s: [0.1, 0.24, 0.1], c: ['#ffb27a', '#fff3c4'], glow: 1.3 });
    sb.add(shape('torus', 0.028, 4, 28), { r: [Math.PI / 2, 0, 0], s: 0.95, c: '#ffe3a0', glow: 1.2 });
    this.starMesh = sb; this.dots.add(PK.halo, [0, 3.95, 0], '#ffb867', 5.2); this.lamps.push({ p: [0, 3.9, 0], lc: lin(AMBER), i: 2.0, d: 12 });

    // poles around the plaza with light strings; gaps line up with the paths
    const poles = [];
    for (let i = 0; i < 8; i++) {
      const a = (i === 3 ? 0.417 : i === 4 ? 0.583 : (i + 0.5) / 8) * TAU, x = Math.sin(a) * 13.7, z = -Math.cos(a) * 13.7;   // the south pair stands wide: you arrive between them
      if (waterSdf(x, z) < 0.6) { poles.push([Math.sin(a) * 12.9, -Math.cos(a) * 12.9, a]); continue; }
      poles.push([x, z, a]);
    }
    poles.forEach(([x, z, a], i) => {
      b.cyl(0.2, 0.28, 0.35, x, 0, z, STONE, { n: 6 }); b.cyl(0.07, 0.1, 4.5, x, 0.3, z, DARKWOOD, { n: 6 });
      b.cone(0.16, 0.34, x, 4.8, z, AMBER, { n: 6, glow: 0.9 });
      b.face([[x, 4.5, z], [x + Math.cos(a) * 0.9, 4.3, z + Math.sin(a) * 0.9], [x, 3.2, z]], { c: [[CORAL, TEAL, '#ffc94d', VIOLET][i % 4], '#ffffff'], k: [0, 0.4, 0], both: true, sway: 0.03 });
      this.paper(b, x - Math.sin(a) * 0.45, 3.6, z + Math.cos(a) * 0.45, 1.25, i % 2 ? WARM : CORAL, { i: 1.2, d: 8.5, halo: 2 });
      b.beam([x, 3.62, z], [x - Math.sin(a) * 0.55, 3.62, z + Math.cos(a) * 0.55], 0.05, DARKWOOD);
      this.col.cyl('~posts', 0.16, 4.5, x, 0, z, 6); this.shadeAt(x, z, 0.6, 0.4);
      const q = poles[(i + 1) % 8]; this.garland(b, [x, 4.62, z], [q[0], 4.62, q[1]], 0.95, 11);
    });
    for (let i = 0; i < 4; i++) { const a = (i * 2 + 1) / 8 * TAU + 0.02, r = 11.2; this.bench(b, Math.sin(a) * r, -Math.cos(a) * r, -a, 2.0); }
    // flower tubs
    for (let i = 0; i < 8; i++) {
      const a = (i / 8 + (i % 2 ? 0.034 : -0.034)) * TAU, x = Math.sin(a) * 12.4, z = -Math.cos(a) * 12.4; if (z < -11.2 && Math.abs(x) < 4) continue;
      b.cyl(0.46, 0.34, 0.42, x, 0.02, z, ['#8c5a63', '#c98a72'], { n: 7 }); for (let k = 0; k < 6; k++) b.ball(0.2 + R() * 0.1, x + (R() - 0.5) * 0.5, 0.52 + R() * 0.12, z + (R() - 0.5) * 0.5, k % 2 ? ['#d9477f', '#ff9ec2'] : ['#3d8a55', '#7fbf5c'], { n: 0, sway: 0.01 });
      this.col.cyl('~posts', 0.42, 0.75, x, 0, z, 6); this.shadeAt(x, z, 0.8, 0.4);
    }

    // market stalls south of the plaza
    const stall = (x, z, ry, c1, c2, goods, title) => this.at(x, 0, z, ry, () => {
      for (const sx of [-1.35, 1.35]) for (const sz of [-0.8, 0.8]) b.cyl(0.05, 0.06, sz > 0 ? 2.25 : 2.7, sx, 0, sz, DARKWOOD, { n: 5 });
      b.box(2.7, 0.9, 0.7, 0, 0.45, 0.5, [WOOD, WOOD2], { j: 0.14 }); b.box(2.95, 0.08, 0.95, 0, 0.93, 0.5, '#d99a62');
      for (let i = 0; i < 8; i++) { const u = -1.6 + i * 0.4, c = i % 2 ? c1 : c2; b.face([[u, 2.8, -1.0], [u + 0.4, 2.8, -1.0], [u + 0.4, 2.22, 1.25], [u, 2.22, 1.25]], { c, both: true, j: 0.03 }); b.face([[u, 2.22, 1.25], [u + 0.4, 2.22, 1.25], [u + 0.2, 1.95, 1.3]], { c, both: true, j: 0.03 }); }
      for (let i = 0; i < goods.length * 5; i++) b.ball(0.09 + R() * 0.05, -1.1 + (i % goods.length + R() * 0.5) * (2.3 / goods.length), 1.03 + (i > goods.length * 3 ? 0.12 : 0), 0.3 + R() * 0.45, goods[i % goods.length], { n: 0 });
      b.box(2.6, 1.0, 0.12, 0, 1.6, -0.82, WOOD); for (let i = 0; i < 7; i++) b.cyl(0.07, 0.09, 0.24, -1.05 + i * 0.35, 1.72, -0.68, [TEAL, CORAL, AMBER, VIOLET][i % 4], { n: 6 }); b.box(2.5, 0.05, 0.3, 0, 1.68, -0.68, WOOD2);
      this.paper(b, -1.2, 2.2, 1.05, 0.9, WARM, { i: 0.8, d: 5 }); this.paper(b, 1.2, 2.2, 1.05, 0.9, CORAL, { i: 0.8, d: 5 });
      b.box(1.9, 0.46, 0.06, 0, 2.62, 1.12, DARKWOOD, { r: [-0.15, 0, 0] }); this.sign(title, 0, 2.62, 1.17, 0, 0.3, AMBER, -0.15);
      this.col.box('stalls', 2.8, 0.97, 0.9, 0, 0.485, 0.5); this.col.box('stalls', 2.8, 2.2, 0.3, 0, 1.1, -0.82); this.shadeAt(0, 0.1, 2.2, 0.5); this.block(0, 0.2, 2.1);
    });
    stall(-4.6, 17.6, 2.88, '#ff6f59', CREAM, ['#ffb03b', '#ff6b4a', '#ffe08a'], 'SKY FRUIT');
    stall(4.6, 17.6, -2.88, '#2fa79b', CREAM, ['#ff8fb8', '#b98bff', '#8fe3ff'], 'STAR TEA');
    // barrels and crates next to them
    for (const [x, z, k] of [[-6.7, 16.9, 0], [-7.1, 17.9, 1], [6.8, 17.0, 1], [7.3, 17.9, 0], [6.5, 18.2, 1]]) {
      if (k) { b.cyl(0.28, 0.24, 0.4, x, 0, z, WOOD2, { n: 9 }); b.cyl(0.24, 0.28, 0.4, x, 0.4, z, WOOD2, { n: 9 }); b.cyl(0.29, 0.29, 0.05, x, 0.38, z, IRON, { n: 9 }); }
      else { b.box(0.7, 0.7, 0.7, x, 0.35, z, WOOD2, { r: [0, 0.4, 0], j: 0.15 }); b.box(0.45, 0.45, 0.45, x + 0.05, 0.92, z, WOOD, { r: [0, 0.9, 0] }); }
      this.col.box('stalls', 0.6, k ? 0.8 : 1.1, 0.6, x, k ? 0.4 : 0.55, z, 0.4); this.shadeAt(x, z, 0.7, 0.5); this.block(x, z, 0.7);
    }

    // paths
    const P = (pts, w, o) => this.path(pv, pts, w, o);
    P([[8.8, -8.8], [12.6, -12.4]], 2.3); P([[14.9, -15.2], [17, -17.6]], 2.3);
    P([[12.6, -1], [15.2, -1]], 3, { skip: (x) => x > 14.1 }); P([[8.8, 8.8], [14.5, 14], [20, 19.5], [23.2, 23.2]], 2.2);
    P([[0, 12.6], [0, 21], [0, 30]], 2.8); P([[-8.8, 8.8], [-14, 13], [-17, 17.5]], 2.1); P([[-12.6, -1], [-19, -2]], 2.3);
    P([[-8.8, -8.8], [-11.4, -12.2], [-12.8, -15.2]], 2.3); P([[-20.5, -6.5], [-16.5, -10.5], [-12.4, -13.2]], 1.6);
    P([[20.5, 4.4], [22.4, 12], [21.5, 18.5]], 1.7, { skip: (x, z) => z < 3.6 }); P([[-23.5, 16.5], [-27.5, 10], [-26.5, 4]], 1.6); P([[23.5, -15.6], [24.0, -10.4], [22.6, -6.2]], 1.6, { skip: (x, z) => z > -6.2 });
    P([[-10.6, -13.5], [-9.9, -18.5], [-7.4, -22.4], [-3.4, -23.5]], 1.3); P([[3.4, -23.5], [8.5, -23.2], [14.5, -22.5]], 1.4);
    P([[4.5, 26], [13, 24], [20, 21.5]], 1.4); P([[-3.5, 26], [-11, 25], [-17, 22.5]], 1.4);
    for (const [x, z, ry, c] of [[10.6, -13.0, -0.8], [16.4, 13.2, 2.4], [18.0, 20.6, -0.8, CORAL], [2.1, 21.4, Math.PI], [-2.1, 21.4, 0], [2.3, 26.6, Math.PI], [-2.3, 26.6, 0], [-12.4, 14.4, 2.5], [-16.2, 0.4, 1.6, CORAL], [-14.2, -11.0, -0.8], [-17.6, -7.4, 2.2], [23.8, 9.4, 3.0], [-28.6, 8.4, 0.4], [21.0, -7.2, 0.6, PINK], [-11.4, -17.0, 0, TEAL], [-8.6, -23.2, 0.6, TEAL], [11.5, -21.4, 0.5, TEAL], [12.8, 26.0, 1.6], [-10.2, 26.6, 1.4]]) this.post(b, x, z, ry, c || WARM);
    // signpost: every arrow really points at its place
    this.at(10.7, 0, 3.7, 0, () => {
      b.cyl(0.07, 0.1, 2.95, 0, 0, 0, DARKWOOD, { n: 6 }); b.cone(0.17, 0.25, 0, 2.95, 0, CORAL, { n: 6 }); this.col.cyl('~posts', 0.14, 2.8, 0, 0, 0, 6); this.shadeAt(0, 0, 0.6, 0.4);
      [['PORTALS', 19.5, -21, '#7c5cff'], ['STAGE', 26, -1, '#ff5f8f'], ['LOOKOUT', -12.8, -15, '#2fa79b'], ['CAMPFIRE', -24, -2, '#ff7a3d'], ['SKY STEPS', 23, 23, '#4c8dff'], ['SKY SHIP', 0, 38, '#b3435a']].forEach(([t, x, z, c], i) => {
        const dx = x - 10.7, dz = z - 3.7, r = Math.atan2(-dz, dx), side = Math.sin(r) * -0.6 + Math.cos(r) * 0.8 > 0 ? 1 : -1;
        this.at(0, 2.72 - i * 0.32, 0, side > 0 ? r : r + Math.PI, () => {
          b.box(1.3, 0.26, 0.06, side * 0.6, 0, 0, c, { j: 0.04 }); b.add(shape('cyl', 1, 1, 3), { p: [side * 1.32, 0, 0], r: [Math.PI / 2, 0, 0], s: [0.15, 0.06, 0.15], c, j: 0.03, m: null });
          this.sign(t, side * 0.62, 0, 0.036, 0, 0.17, '#fff6e2'); this.sign(t, side * 0.62, 0, -0.036, Math.PI, 0.17, '#fff6e2');
        });
      });
    });

    // arched bridge over the stream, on the way to the portals
    this.at(13.75, 0, -13.75, -Math.PI / 4, () => {      // local z runs across the stream
      const N = 11, H = (t) => Math.sin(t * Math.PI) * 0.62, L = 5.6;
      for (let i = 0; i < N; i++) { const t = (i + 0.5) / N, z = (t - 0.5) * L, h = H(t), sl = Math.cos(t * Math.PI) * 0.62 * Math.PI / L; b.box(2.5, 0.1, L / N * 0.92, 0, h + 0.02, z, i % 2 ? WOOD2 : '#c48a57', { r: [-Math.atan(sl), 0, 0], j: 0.12 }); }
      for (const s of [-1, 1]) {
        for (let i = 0; i < 6; i++) { const t = i / 5, t1 = (i + 1) / 5, z = (t - 0.5) * L; b.cyl(0.05, 0.06, 0.95, s * 1.22, H(t) - 0.05, z, '#b3435a', { n: 6 }); b.ball(0.08, s * 1.22, H(t) + 0.94, z, '#ffc94d', { n: 0 }); if (i < 5) for (const u of [0.45, 0.82]) b.beam([s * 1.22, H(t) + u, z], [s * 1.22, H(t1) + u, (t1 - 0.5) * L], 0.055, '#c9506a'); }
        this.col.box('~bridge', 0.12, 1.35, L * 0.92, s * 1.22, 0.75, 0);
      }
      const q = 5; for (let i = 0; i < q; i++) { const t0 = i / q, t1 = (i + 1) / q; this.col.ramp('bridge', [0, H(t0) + 0.07, (t0 - 0.5) * L], [0, H(t1) + 0.07, (t1 - 0.5) * L], 2.5, -0.35); }
    });
    // stepping stones over the stream between the portals and the stage: they light up
    for (let i = 0; i < 4; i++) {
      const x = 24.1 + Math.sin(i * 2) * 0.18, z = -14.6 + i * 0.95; b.cyl(0.42, 0.5, 0.52, x, -0.5, z, ROCK, { n: 8, d: 0.06, top: '#b7a3b0' });
      this.at(x, 0, z, i, () => this.pad(Array.from({ length: 6 }, (_, k) => [Math.sin(k / 6 * TAU) * 0.24, Math.cos(k / 6 * TAU) * 0.24]), 0.05, CYAN, 0, i, 0.7)); this.col.cyl('stones', 0.48, 0.5, x, -0.47, z, 8);
    }
    // lily pads on the pond
    for (const [x, z, r] of [[-5.6, -16.4, 0.5], [-4.7, -19.6, 0.42], [-6.6, -18.4, 0.36], [4.6, -15.6, 0.46], [5.6, -19.7, 0.4], [-2.6, -14.9, 0.38], [3.5, -20.4, 0.34], [1.8, -14.6, 0.3]]) this.at(x, 0, z, x, () => {
      const poly = []; for (let k = 0; k <= 9; k++) { const a = 0.25 + k / 9 * (TAU - 0.5); poly.push([Math.sin(a) * r, Math.cos(a) * r]); } this.pad([[0, 0], ...poly], -0.1, '#3aa56b', 0, x, 0.9);
      if (r > 0.4) { for (let k = 0; k < 6; k++) b.add(shape('oct'), { p: [Math.sin(k / 6 * TAU) * 0.09, 0.0, Math.cos(k / 6 * TAU) * 0.09], r: [0.9, k / 6 * TAU, 0], s: [0.05, 0.13, 0.03], c: ['#ff8fc0', '#ffe1ee'], glow: 0.5 }); this.dots.add(PK.halo, this.wp(0, 0.05, 0), PINK, 0.9); }
    });
  }

  // ---------------------------------------------------------------- the cliff: waterfall, hidden cave, stairs, lookout
  _cliff(b) {
    const R = rng(5), C = [0, -34], H = 8, ring = [];
    for (let i = 0; i < 22; i++) { const a = i / 22 * TAU, r = 10.1 + (R() - 0.5) * 0.7; ring.push([C[0] + Math.sin(a) * r, Math.min(-24.3, C[1] - Math.cos(a) * r)]); }
    const cave = [[1.7, -24.3], [1.7, -25.9], [3.5, -26.7], [3.6, -29.8], [1.6, -31], [-1.8, -31], [-3.6, -29.8], [-3.5, -26.7], [-1.7, -25.9], [-1.7, -24.3]];
    const lower = ring.filter(([x, z]) => !(Math.abs(x) < 2.6 && z > -26)), k = lower.findIndex(([x, z]) => x < 0 && z > -30 && lower[(lower.indexOf(lower.find((p) => p[0] === x && p[1] === z)) - 1 + lower.length) % lower.length][0] > 0);
    lower.splice(k, 0, ...cave);
    this.col.prism('cliff', lower, -0.2, 3.3); this.col.prism('cliff', ring, 3.3, H); this.col.box('cliff', 3.4, 7.3, 8.6, -9.8, 3.65, -33.9);
    b.add(soupOf(prism(lower, -0.4, 3.35)), { c: ROCK, j: 0.12 }); b.add(soupOf(prism(ring, 3.3, H - 0.02)), { c: ['#7a6788', '#ab96a8'], j: 0.12 });
    this.groundPolys.push(ring.map(([x, z]) => [x, z])); this.plateau = H;
    // the overhang that throws the water clear of the cave
    b.box(6.4, 0.9, 2.6, 0, H - 0.46, -23.3, ROCK, { d: 0.12, top: MOSS }); this.col.box('cliff', 6.0, 0.9, 2.5, 0, H - 0.45, -23.35);
    for (const s of [-1, 1]) for (let i = 0; i < 3; i++) this.boulder(b, s * (1.75 + i * 0.75), H - 0.15 + R() * 0.2, -22.3 - i * 0.35, 0.65, 0.62, 0.75, R() * 6);
    // boulders all around, in courses
    ring.forEach(([x, z], i) => {
      const [x2, z2] = ring[(i + 1) % ring.length];
      for (const [t, y, s] of [[0.1, 0.7, 1.55], [0.55, 1.6, 1.35], [0.3, 3.4, 1.5], [0.8, 4.9, 1.4], [0.1, 6.5, 1.25], [0.55, 6.9, 1.1]]) {
        const u = lerp(x, x2, t), v = lerp(z, z2, t), dx = u - C[0], dz = v - C[1], q = Math.hypot(dx, dz), behind = Math.abs(u) < 2.9 && v > -26;
        if (behind && y < 3.3) continue;
        const o = behind ? -0.15 : 0.15; this.boulder(b, u + dx / q * o, y, v + dz / q * o, s * (0.85 + R() * 0.4), s * (0.9 + R() * 0.4), s * (0.8 + R() * 0.3), R() * 6, { c: y > 4 ? ['#76638a', '#ae9aaa'] : ROCK });
      }
    });
    for (const [x, y, z, s] of [[-2.7, 0.7, -24.4, 0.95], [2.8, 0.8, -24.4, 1.0], [-2.5, 2.4, -24.45, 0.8], [2.4, 2.5, -24.5, 0.8], [0, 3.6, -24.3, 0.9], [-1.2, 3.5, -24.4, 0.75], [1.2, 3.6, -24.4, 0.75]]) this.boulder(b, x, y, z, s, s * 1.1, s * 0.6, R() * 6);
    // waterfall
    this.at(0, 0, -23.4, 0, () => this.fall([[8.07, 0.75], [8.0, 1.25], [7.6, 1.7], [6.4, 1.98], [3.6, 2.15], [-0.15, 2.25]], 3.3, { bulge: 0.32, n: 5, flare: 0.22 }));
    for (let i = 0; i < (IS_MOBILE ? 14 : 34); i++) this.dots.add(PK.mist, [0, -0.1, -21.2], i % 3 ? '#e9f4ff' : '#ffd9c9', 1.5 + R() * 0.8, 2.3);
    this.shadeAt(0, -23.4, 2.4, 0.35);

    // hidden cave behind the water
    const cr = (x, y, z, s, c, lean = 0) => { for (let i = 0; i < 4; i++) { const h = s * (0.6 + R() * 0.8), q = 0.16 * s; b.add(shape('cyl', 0.02, 0.5, 5), { p: [x + (R() - 0.5) * s * 0.6, y + h * 0.35, z + (R() - 0.5) * s * 0.6], r: [(R() - 0.5) * 0.8, R() * 6, (R() - 0.5) * 0.8 + lean], s: [q * 2.2, h, q * 2.2], c: [c, '#ffffff'], glow: 0.8 }); } this.lamp(x, y + s * 0.4, z, c, 1.1, 5.5, 1.9 * s); };
    cr(-3.0, 0, -29.3, 1.1, CYAN); cr(3.1, 0, -29.0, 0.9, VIOLET); cr(-3.1, 0, -27.2, 0.7, PINK); cr(1.7, 0, -30.4, 0.8, CYAN); cr(3.2, 1.9, -27.4, 0.6, CYAN, 0.9);
    for (let i = 0; i < 7; i++) b.add(shape('cone', 5), { p: [(R() - 0.5) * 5.4, 3.0, -27 - R() * 3.2], r: [Math.PI, R() * 6, 0], s: [0.16, 0.5 + R() * 0.6, 0.16], c: ['#a48fa8', '#6a5880'] });
    b.add(soupOf(flat(cave.map(([x, z]) => [x * 1.06, z]), 0.012)), { c: '#4a3f63' });
    for (let i = 0; i < 46; i++) { const a = R() * TAU, q = Math.sqrt(R()), x = Math.sin(a) * q * 3.1, z = -28.6 + Math.cos(a) * q * 2.0; this.slab(b, x, 0.012, z, 0.26 + R() * 0.2, a, ['#6b5f86', '#7a6d94', '#5c5178'][i % 3], 0.03); } for (let i = 0; i < 5; i++) this.slab(b, (i % 2 - 0.5) * 0.9, 0.012, -24.5 - i * 0.42, 0.38, i, '#7a6d94', 0.03);
    for (let i = 0; i < cave.length; i++) { const [x, z] = cave[i], [x2, z2] = cave[(i + 1) % cave.length]; if (i === cave.length - 1) continue; const n = Math.max(2, Math.round(Math.hypot(x2 - x, z2 - z) / 0.9)); for (let k = 0; k < n; k++) for (const y of [0.45, 1.45, 2.4, 3.15]) { const t = (k + 0.5) / n, u = lerp(x, x2, t), v = lerp(z, z2, t), dx = u, dz = v + 28.4, L = Math.hypot(dx, dz) || 1; this.boulder(b, u + dx / L * 0.32, y + (R() - 0.5) * 0.3, v + dz / L * 0.32, 0.72, 0.72, 0.62, R() * 6, { c: ['#4a3f66', '#7f7299'], top: '#8d80a8' }); } }
    for (let i = 0; i < (IS_MOBILE ? 40 : 110); i++) { const a = R() * TAU, q = Math.sqrt(R()), p = [Math.sin(a) * q * 3.2, 3.2 - R() * 0.12, -28.6 + Math.cos(a) * q * 2.3]; this.dots.add(PK.halo, p, i % 4 ? '#7df2ff' : '#c9a2ff', 0.22 + R() * 0.3); }
    this.lamps.push({ p: [0, 2.6, -28.4], lc: lin('#59b9ff'), i: 1.5, d: 6 });
    this.bench(b, 0, -30.1, 0, 1.7, 0, '#a46a4d');
    b.box(0.72, 0.4, 0.46, -2.3, 0.2, -30.2, WOOD, { r: [0, 0.6, 0] }); b.add(shape('cyl', 1, 1, 8), { p: [-2.3, 0.4, -30.2], r: [0, 0.6, Math.PI / 2], s: [0.23, 0.72, 0.23], c: '#b9793f' }); b.box(0.1, 0.16, 0.05, -2.17, 0.42, -29.96, AMBER, { r: [0, 0.6, 0], glow: 0.7 }); this.dots.add(PK.halo, [-2.2, 0.5, -29.9], AMBER, 0.8);
    this.col.box('~seats', 0.72, 0.6, 0.46, -2.3, 0.3, -30.2, 0.6);
    for (let i = 0; i < 9; i++) this.dots.add(PK.firefly, [(R() - 0.5) * 3, 1.4, -28.5], i % 2 ? CYAN : PINK, 0.12, 1.3);
    this.sign('YOU FOUND IT', 0, 1.75, -30.42, 0, 0.2, CYAN); this.block(0, -28, 4);

    // stairs up the west side: two flights and a garden terrace
    const X = -12.8, W = 2.7;
    const flight = (z0, y0, z1, y1) => {
      const n = Math.round(Math.abs(y1 - y0) / 0.2), dz = (z1 - z0) / n, dy = (y1 - y0) / n;
      for (let i = 0; i < n; i++) b.box(W, dy + 0.5, Math.abs(dz) + 0.02, X, y0 + dy * (i + 1) - (dy + 0.5) / 2 - dy * 0.45, z0 + dz * (i + 0.5), i % 2 ? '#d9b89e' : '#cba58f', { j: 0.05 });
      b.face([[X - W / 2, y0 - 0.3, z0], [X - W / 2, y1 - 0.3, z1], [X - W / 2, -0.2, z1], [X - W / 2, -0.2, z0]], { c: ['#8a7490', '#5b4a72'], k: [0, 0, 1, 1], both: true });
      b.face([[X + W / 2, y0 - 0.3, z0], [X + W / 2, y1 - 0.3, z1], [X + W / 2, -0.2, z1], [X + W / 2, -0.2, z0]], { c: ['#8a7490', '#5b4a72'], k: [0, 0, 1, 1], both: true });
      b.face([[X - W / 2, y1 - 0.2, z1], [X + W / 2, y1 - 0.2, z1], [X + W / 2, -0.2, z1], [X - W / 2, -0.2, z1]], { c: '#6d5b80', both: true });
      this.col.ramp('stairs', [X, y0, z0], [X, y1, z1], W, -0.2);
      for (const s of [-1, 1]) for (let i = 0; i < 46; i++) { const t = R(), top = lerp(y0, y1, t) - 0.35, y = 0.15 + Math.floor(R() * 9) * 0.42 + (y0 ? 3.4 : 0); if (y > top - 0.15) continue; b.box(0.1, 0.34, 0.5 + R() * 0.5, X + s * (W / 2 + 0.01), y, lerp(z0, z1, t), ['#9a849c', '#85708f', '#77638a'][i % 3], { j: 0.1 }); }
      for (const s of [-1, 1]) {
        const x = X + s * (W / 2 + 0.02), m = 5;
        for (let i = 0; i <= m; i++) { const t = i / m, y = lerp(y0, y1, t), z = lerp(z0, z1, t); b.cyl(0.06, 0.07, 1.0, x, y - 0.1, z, '#b3435a', { n: 6 }); b.ball(0.085, x, y + 0.94, z, '#ffc94d', { n: 0 }); }
        for (const h of [0.42, 0.84]) b.beam([x, y0 + h, z0], [x, y1 + h, z1], 0.05, '#c9506a');
        const P = [x, y0 - 0.2, z0, x, y1 - 0.2, z1, x, y1 + 1.5, z1, x, y0 - 0.2, z0, x, y1 + 1.5, z1, x, y0 + 1.5, z0];
        const wg = new THREE.BufferGeometry(); wg.setAttribute('position', new THREE.Float32BufferAttribute(P, 3)); this.col.geo('~rails|', wg);
      }
    };
    flight(-15.4, 0, -25.4, 4); flight(-29.6, 4, -38.2, 8);
    const rail = (x0, z0, x1, z1, y, n = 3) => {
      for (let i = 0; i <= n; i++) { const t = i / n; b.cyl(0.06, 0.07, 1.0, lerp(x0, x1, t), y - 0.05, lerp(z0, z1, t), '#b3435a', { n: 6 }); b.ball(0.085, lerp(x0, x1, t), y + 0.98, lerp(z0, z1, t), '#ffc94d', { n: 0 }); }
      for (const h of [0.45, 0.86]) b.beam([x0, y + h, z0], [x1, y + h, z1], 0.05, '#c9506a');
      const P = [x0, y - 0.1, z0, x1, y - 0.1, z1, x1, y + 1.5, z1, x0, y - 0.1, z0, x1, y + 1.5, z1, x0, y + 1.5, z0], wg = new THREE.BufferGeometry(); wg.setAttribute('position', new THREE.Float32BufferAttribute(P, 3)); this.col.geo('~rails|', wg);
    };
    // terrace at 4 m
    b.box(8.2, 4.2, 4.4, -13.0, 1.9, -27.5, ['#5b4a72', '#8a7690'], { d: 0.04 }); b.box(8.3, 0.12, 4.5, -13.0, 3.95, -27.5, '#c9a78f'); this.col.box('stairs', 8.0, 4.2, 4.3, -13.0, 1.9, -27.5);
    for (let i = 0; i < 9; i++) this.boulder(b, -17.0 + (R() - 0.5) * 0.4, 0.6 + (i % 3) * 1.3, -29.2 + (i / 9) * 3.6, 1.0, 1.0, 0.95, R() * 6);
    for (let i = 0; i < 6; i++) this.boulder(b, -16.6 + (i % 2) * 1.1, 0.6 + Math.floor(i / 2) * 1.25, -25.2, 0.95, 0.95, 0.7, R() * 6); for (let i = 0; i < 9; i++) this.boulder(b, -10.9 + (i % 3) * 0.85, 0.6 + Math.floor(i / 3) * 1.22, -25.2, 0.86, 0.92, 0.62, R() * 6);
    rail(-17.0, -29.5, -17.0, -25.5, 4); rail(-17.0, -25.45, -14.3, -25.45, 4, 2); rail(-17.0, -29.6, -14.3, -29.6, 4, 2); rail(-11.3, -25.45, -9.2, -25.45, 4, 1);
    this.bench(b, -16.3, -27.5, Math.PI / 2, 1.7, 4); this.post(b, -15.2, -29.0, 0.3, WARM, 2.5, 4);
    // bonsai in a pot
    b.cyl(0.5, 0.36, 0.4, -9.9, 4.0, -26.3, ['#7d4a5c', '#c0757a'], { n: 7 }); b.cyl(0.07, 0.12, 0.8, -9.9, 4.35, -26.3, WOOD, { n: 5, r: [0.2, 0, 0.25] }); for (const [x, y, z, r] of [[-10.2, 5.1, -26.3, 0.42], [-9.7, 5.4, -26.1, 0.36], [-9.8, 4.95, -26.7, 0.3]]) b.ball(r, x, y, z, ['#d4487f', '#ffa6c8'], { d: 0.3, sway: 0.015 });
    this.col.cyl('~seats', 0.42, 1.2, -9.9, 4, -26.3, 6);
    // top landing
    b.box(9.2, 8.3, 3.6, -10.1, 3.85, -40.0, ['#5b4a72', '#8a7690'], { d: 0.03 }); b.box(9.3, 0.12, 3.7, -10.1, 7.95, -40.0, '#c9a78f'); this.col.box('stairs', 9.0, 8.2, 3.5, -10.1, 3.9, -40.0);
    for (let i = 0; i < 12; i++) this.boulder(b, -14.7 + (R() - 0.5) * 0.3, 0.8 + (i % 4) * 1.8, -41.5 + (i / 12) * 3.2, 1.05, 1.15, 0.95, R() * 6); for (let i = 0; i < 12; i++) this.boulder(b, -14 + i * 0.75, 0.9 + (i % 4) * 1.8, -41.9, 1.1, 1.15, 0.8, R() * 6);
    rail(-14.6, -41.7, -14.6, -38.4, 8); rail(-14.6, -41.75, -6.2, -41.75, 8, 5); rail(-11.3, -38.25, -9.6, -38.25, 8, 1);
    this.post(b, -13.9, -41.1, -0.8, WARM, 2.5, 8);

    // plateau edge: low walls of bushes and a rail, so nobody walks off by accident; the lip of the fall stays open
    for (let i = 0; i < ring.length; i++) {
      const [x, z] = ring[i], [x2, z2] = ring[(i + 1) % ring.length], mx = (x + x2) / 2, mz = (z + z2) / 2;
      if ((mz > -26.5 && Math.abs(mx) < 3) || (mx > 3 && mz > -31.5) || (mx < -5.5 && mz < -37.6)) continue;
      const ix = (mx - C[0]) * 0.955, iz = C[1] + (mz - C[1]) * 0.955;
      for (let k = 0; k < 3; k++) b.ball(0.5 + R() * 0.22, lerp(x, x2, (k + 0.5) / 3) * 0.95, H + 0.25, C[1] + (lerp(z, z2, (k + 0.5) / 3) - C[1]) * 0.95, k % 2 ? ['#2f7a55', '#7cc062'] : ['#c2487e', '#ff9ec2'], { d: 0.3, sway: 0.015 });
      this.col.box('~rails|', Math.hypot(x2 - x, z2 - z) + 0.1, 1.9, 0.1, ix, H + 0.9, iz, Math.atan2(-(z2 - z), x2 - x));
    }
    // brook on top
    for (let i = 0; i < 9; i++) for (const s of [-1, 1]) this.boulder(b, s * (1.75 + R() * 0.2), H + 0.02, -31 + i * 0.95, 0.3 + R() * 0.16, 0.22, 0.34, R() * 6);
    b.box(3.4, 0.05, 9.4, 0, H + 0.01, -27.6, '#3f6f86');
    { const w = this.water, S = 0.52; for (let i = 0; i < 6; i++) for (let j = 0; j < 19; j++) { const x = -1.56 + i * S, z = -32.3 + j * S, sh = (u) => Math.abs(u) - 1.42; for (const [u, v] of [[0, 0], [0, 1], [1, 1], [0, 0], [1, 1], [1, 0]]) { w.pos.push(x + u * S, H + 0.075, z + v * S); w.shore.push(sh(x + u * S)); w.flow.push(0, 1.5); } } }
    for (let i = 0; i < 4; i++) { const x = -1.15 + i * 0.78; b.cyl(0.33, 0.38, 0.16, x, H, -27.2 + (i % 2) * 0.3, ROCK, { n: 7, top: '#c6b1b8' }); }

    // lookout deck
    b.box(7.4, 0.16, 7.0, 8.2, H - 0.08, -25.8, WOOD2, { j: 0.02 }); for (let i = 0; i < 14; i++) b.box(7.4, 0.05, 0.44, 8.2, H + 0.02, -29.05 + i * 0.5, i % 2 ? WOOD2 : '#c48a57', { j: 0.1 });
    this.col.box('deck', 7.4, 0.3, 7.0, 8.2, H - 0.12, -25.8);
    for (const [x, z] of [[5.0, -22.7], [8.2, -22.7], [11.4, -22.7], [11.4, -26]]) { b.cyl(0.13, 0.17, H, x, 0, z, DARKWOOD, { n: 6 }); this.col.cyl('~posts', 0.2, 3, x, 0, z, 6); this.shadeAt(x, z, 0.7, 0.4); }
    for (const [x0, x1] of [[5.0, 8.2], [11.4, 8.2]]) b.beam([x0, 5.4, -22.7], [x1, 7.8, -22.7], 0.12, DARKWOOD); b.beam([11.4, 5.4, -26], [11.4, 7.8, -23.4], 0.12, DARKWOOD);
    rail(4.55, -22.4, 11.8, -22.4, H, 5); rail(11.85, -22.4, 11.85, -26.2, H, 3); rail(11.85, -28.0, 11.85, -29.2, H, 1); rail(4.5, -22.4, 4.5, -24.6, H, 1);
    // telescope, bench, lamp
    this.at(7.6, H, -23.5, 0.35, () => { for (let i = 0; i < 3; i++) b.beam([0, 1.1, 0], [Math.sin(i / 3 * TAU) * 0.42, 0, Math.cos(i / 3 * TAU) * 0.42], 0.045, DARKWOOD); b.beam([0, 1.0, 0.45], [0, 1.45, -0.55], 0.09, '#d8a24a', { round: true, n: 8 }); b.beam([0, 1.4, -0.45], [0, 1.5, -0.68], 0.12, '#b3435a', { round: true, n: 8 }); this.col.cyl('~posts', 0.25, 1.4, 0, 0, 0, 6); });
    this.bench(b, 9.9, -28.5, 0.2, 1.8, H); this.post(b, 11.2, -23.0, Math.PI, WARM, 2.5, H); this.post(b, 5.2, -23.0, 0, WARM, 2.5, H);
    this.sign('LOOKOUT', 8.2, H - 0.42, -22.28, 0, 0.34, AMBER);

    // wind ring: throws you up to the lookout
    this.boost(13.6, 0, -24.8, 19.6, TEAL);
    this.block(-13, -27, 9); this.block(-13, -20, 3.4); this.block(0, -34, 12); this.block(8.4, -25.6, 5); this.block(-13, -35, 5);
  }
  /** Launch pad: a glowing ring with rising sparks. v = upward speed. */
  boost(x, y, z, v, c = TEAL, r = 0.95) {
    const b = this.b.cliff;
    this.at(x, y, z, 0, () => {
      b.cyl(r, r + 0.15, 0.12, 0, 0, 0, '#6b5a86', { n: 12 }); b.add(shape('torus', 0.07, 4, 20), { p: [0, 0.13, 0], r: [Math.PI / 2, 0, 0], s: r, c, glow: 1.2 });
      for (let k = 0; k < 3; k++) { const s = 0.62 - k * 0.2; this.pad(Array.from({ length: 10 }, (_, i) => [Math.sin(i / 10 * TAU) * s, Math.cos(i / 10 * TAU) * s]), 0.125 + k * 0.012, k % 2 ? '#17456b' : c, 0, -k * 1.4, r); }
      for (let i = 0; i < 26; i++) this.dots.add(PK.swirl, this.wp(0, 0.15, 0), c, 0.13, r * 0.85, 2.4); this.lamp(0, 0.5, 0, c, 0.8, 4, 2.2);
      this.col.cyl('pads', r, 0.12, 0, 0, 0, 10);
    });
    this.boosts.push({ x, y: y + 0.12, z, r: r + 0.1, v }); this.block(x, z, r + 0.4);
  }

  _grandTree(b) {
    const R = rng(42), y = 8, T = [0, y, -35.6];
    // trunk: three twisting stems over spreading roots
    const limb = (pts, r0, r1, n = 7) => { for (let i = 0; i < pts.length - 1; i++) { const a = lerp(r0, r1, i / (pts.length - 1)), c = lerp(r0, r1, (i + 1) / (pts.length - 1)); b.beam(pts[i], pts[i + 1], a, ['#5a3550', '#8e5a5c'], { round: true, t2: c, n, d: 0.08, j: 0.14 }); if (i) b.ball(a * 1.0, ...pts[i], '#744658', { n: 0 }); } };
    limb([[0, y - 0.5, -35.6], [0.35, y + 2.4, -35.4], [-0.3, y + 5.0, -35.7], [0.3, y + 7.6, -35.6]], 1.55, 0.7, 9);
    for (let i = 0; i < 9; i++) { const a = i / 9 * TAU + 0.2, L = 2.4 + R() * 1.3; limb([[T[0] + Math.sin(a) * 0.8, y + 1.5, T[2] + Math.cos(a) * 0.8], [T[0] + Math.sin(a) * 1.7, y + 0.45, T[2] + Math.cos(a) * 1.7], [T[0] + Math.sin(a + 0.2) * L, y - 0.15, T[2] + Math.cos(a + 0.2) * L]], 0.5, 0.14, 5); }
    const tips = [[-5.6, 6.6, 1.6], [5.4, 6.2, 1.9], [-3.4, 9.0, -1.8], [3.6, 8.8, -1.6], [0.2, 7.2, 4.0], [-6.8, 8.6, -0.6], [6.7, 8.4, -0.4], [0, 10.6, 0.2], [-1.4, 7.6, -4.4], [2.2, 7.4, -4.2]];
    for (const [tx, ty, tz] of tips) limb([[0.1, y + 4.2 + R() * 1.6, -35.6], [tx * 0.45, y + ty * 0.72 + 0.8, -35.6 + tz * 0.4], [tx * 0.95, y + ty + 0.2, -35.6 + tz * 0.95]], 0.42, 0.13, 5);
    // crown
    const blobs = [...tips.map(([a, c, d]) => [a, c + 0.9, d, 2.35 + R() * 0.55]), [0, 9.0, 2.6, 2.6], [-3.2, 7.6, 3.2, 2.0], [3.3, 7.4, 3.3, 2.0], [-4.6, 10.2, 0.6, 2.0], [4.4, 10.0, 0.4, 2.0], [0.4, 12.3, -0.4, 2.3], [-2.3, 11.6, -0.8, 1.9], [2.6, 11.5, -0.6, 1.9], [-8.0, 7.6, 1.2, 1.5], [7.9, 7.3, 1.4, 1.5]];
    const pal = [['#b8447f', '#ffa3c6'], ['#cf5489', '#ffbfd3'], ['#a63d80', '#ff8fb6'], ['#dd6a86', '#ffd0c4']];
    blobs.forEach(([x, h, z, r], i) => {
      const c = pal[i % 4]; b.add(shape('ico', 2), { p: [x, y + h, -35.6 + z], r: [0, i, 0], s: [r * 1.12, r * 0.82, r * 1.12], c, d: 0.16, sway: 0.05, ph: i * 0.8, j: 0.12 });
      this.leaves(b, x, y + h, -35.6 + z, r * 1.12, r * 0.82, IS_MOBILE ? 40 : 120, 0.24, [c[1], '#fff0f2'], i * 0.8, 0.09, R);
    });
    // lanterns in the branches
    for (const [x, h, z, L, s, c] of [[-5.2, 6.7, 2.6, 1.6, 1.9, WARM], [5.1, 6.4, 2.8, 1.9, 1.9, CORAL], [-2.4, 7.0, 4.2, 1.3, 1.6, AMBER], [2.5, 6.9, 4.4, 2.1, 1.7, WARM], [0.2, 6.9, 5.2, 1.7, 1.5, PINK], [-7.4, 6.9, 1.4, 1.0, 1.4, AMBER], [7.5, 6.6, 1.6, 1.3, 1.5, WARM], [-3.8, 6.4, 0.2, 2.2, 1.4, CORAL], [4.0, 6.2, 0.0, 2.0, 1.4, AMBER], [-1.6, 6.4, -4.4, 1.5, 1.4, WARM], [3.0, 6.2, -4.0, 1.8, 1.4, WARM]]) {
      b.box(0.02, L, 0.02, x, y + h - L / 2, -35.6 + z, IRON, { sway: 0.03, ph: x * 3.1 + (-35.6 + z) * 1.7 }); this.paper(b, x, y + h - L, -35.6 + z, s, c, { i: 1.5, d: 8, halo: 2.4 });
    }
    // a swing for two
    this.at(-4.6, y, -30.6, 0.35, () => { for (const s of [-0.75, 0.75]) b.beam([s, 7.4, 0], [s, 0.55, 0.0], 0.025, '#d8b184', { round: true, n: 4 }); b.box(1.8, 0.07, 0.5, 0, 0.52, 0, WOOD2); b.box(1.8, 0.4, 0.05, 0, 0.82, 0.25, WOOD2, { r: [0.15, 0, 0] }); for (const s of [-0.45, 0.45]) b.ball(0.2, s, 0.72, 0.05, s > 0 ? CORAL : TEAL, { n: 1 }); this.col.box('~seats', 1.8, 0.3, 0.55, 0, 0.42, 0.05); });
    this.lamps.push({ p: [0, y + 5, -31], lc: lin('#ff9a7a'), i: 2.4, d: 15 }, { p: [0, y + 14, -28], lc: lin('#ffb08a'), i: 1.2, d: 16 });
    this.col.cyl('cliff', 1.55, 4, 0, y, -35.6, 9);
    for (let i = 0; i < (IS_MOBILE ? 50 : 150); i++) this.dots.add(PK.petal, [-9 + R() * 16, y + 8 + R() * 3, -40 + R() * 13], ['#ffb3cf', '#ff8fb8', '#ffd6e0'][i % 3], 0.16 + R() * 0.1, 17);
    this.dots.add(PK.halo, [0, y + 7.6, -31], '#ff8f6a', 11);
    // fireworks: stand on the star in front of the tree
    this.at(-3.4, y, -26.6, 0, () => { b.cyl(0.75, 0.85, 0.12, 0, 0, 0, '#5d4b78', { n: 10 }); const st = []; for (let i = 0; i < 10; i++) { const a = i / 10 * TAU, q = i % 2 ? 0.26 : 0.6; st.push([Math.sin(a) * q, Math.cos(a) * q]); } this.fireworkPad = this.pad(st, 0.135, AMBER, 0, 0, 0.85); this.col.cyl('pads', 0.75, 0.12, 0, 0, 0, 8); });
  }

  // ---------------------------------------------------------------- portal court: one gate for every minigame
  _portalCourt(b, pv) {
    const CX = 19.5, CZ = -21;
    this.dirt.push({ disc: [CX, CZ, 6.9] });
    this.at(CX, 0, CZ, 0.4, () => {
      const R = this.R;
      for (const [r0, r1, n] of [[1.7, 3.1, 12], [3.1, 4.6, 18], [4.6, 6.2, 24]]) for (let i = 0; i < n; i++) this.wedge(pv, r0, r1, i / n * TAU, (i + 1) / n * TAU, 0, 0.035 + R() * 0.012, ['#a08cb8', '#b19ac0', '#8f7dac', '#c0a9c6'][Math.floor(R() * 4)], { j: 0.04 });
      for (let i = 0; i < 40; i++) this.wedge(pv, 6.2, 6.6, i / 40 * TAU, (i + 1) / 40 * TAU, 0, 0.08, i % 2 ? '#6d5a8c' : '#7f6a9c');
      b.cyl(1.5, 1.65, 0.1, 0, 0, 0, '#5d4b78', { n: 16 });
    });
    // compass: five glowing arrows, each points at its gate
    [[-24, '#6fe3ff'], [9, '#5fb4ff'], [46, '#7dff6a'], [78, '#ffd45a'], [107, '#ff6f7d']].forEach(([deg, c], i) => this.at(CX, 0, CZ, -deg * Math.PI / 180 + Math.PI, () => this.pad([[-0.11, 0.42], [-0.13, 0.9], [-0.27, 0.9], [0, 1.36], [0.27, 0.9], [0.13, 0.9], [0.11, 0.42]], 0.115, c, 0, i * 1.2, 1.7)));
    this.at(CX, 0, CZ, 0, () => {
    });
    this.block(CX, CZ, 7.2);
    const G = [['tictactoe', -24, 9.0], ['castle-wars', 9, 10.0], ['zombies', 46, 9.7], ['coin-rush', 78, 9.3], ['tag', 107, 8.9]];
    for (const [id, deg, r] of G) {
      const a = deg * Math.PI / 180, x = CX + Math.sin(a) * r, z = CZ - Math.cos(a) * r;
      this.at(x, 0, z, Math.atan2(CX - x, CZ - z), () => { this['_gate_' + id.replace(/-/g, '_')](b); this.block(0, 0, 3.2); this.shadeAt(0, -0.3, 3.4, 0.45); });
      this.path(pv, [[CX + Math.sin(a) * 6.4, CZ - Math.cos(a) * 6.4], [CX + Math.sin(a) * (r - 0.4), CZ - Math.cos(a) * (r - 0.4)]], 2.2);
    }
    for (const deg of [-7.5, 27, 62, 93]) { const a = deg * Math.PI / 180; this.post(b, CX + Math.sin(a) * 7.4, CZ - Math.cos(a) * 7.4, -a + Math.PI, [CYAN, CORAL, WARM, PINK][Math.round(deg / 30) & 3], 2.6); }
  }
  /** The shimmering surface: arch w wide, h high, bottom at y0. */
  portal(id, title, w, h, c1, c2, z = 0, y0 = 0.05) {
    const g = this.portalGeo, P = [[-w / 2, y0], [w / 2, y0]], n = 14; for (let i = 0; i <= n; i++) { const a = i / n * Math.PI; P.push([Math.cos(a) * w / 2, y0 + h - w / 2 + Math.sin(a) * w / 2]); }
    const cy = y0 + h * 0.5, a1 = lin(c1), a2 = lin(c2), put = ([x, y], r) => { g.pos.push(...this.wp(x, y, z)); g.uv.push(x / (w / 2), (y - cy) / (h / 2)); g.c1.push(...a1); g.c2.push(...a2); g.rim.push(r); };
    for (let i = 0; i < P.length; i++) { put([0, cy], 1); put(P[i], 0); put(P[(i + 1) % P.length], 0); }
    const p = this.wp(0, 0, z + 0.4); this.portals.push({ id, title, p, r: 1.5, h: 3 });
    this.lamp(0, h * 0.55, z + 0.9, c1, 1.9, 8.5, 0); this.dots.add(PK.halo, this.wp(0, h * 0.5, z + 0.3), c1, w * 1.9);
    for (let i = 0; i < (IS_MOBILE ? 7 : 16); i++) this.dots.add(PK.swirl, this.wp((this.R() - 0.5) * w * 0.8, 0.1, z + 0.5), this.R() < 0.5 ? c1 : c2, 0.11, 0.35, h * 0.9);
    this.col.box('portals', w + 0.2, h, 0.3, 0, h / 2, z - 0.35);
  }
  _board(b, text, y, z, w, c = CREAM, bc = DARKWOOD, h = 0.42) { b.box(w, h + 0.24, 0.12, 0, y, z, bc); b.box(w + 0.14, 0.07, 0.16, 0, y + h / 2 + 0.14, z, '#d8a24a'); b.box(w + 0.14, 0.07, 0.16, 0, y - h / 2 - 0.14, z, '#d8a24a'); this.sign(text, 0, y, z + 0.075, 0, h, c); }

  _gate_castle_wars(b) {
    const S = ['#8f7f9c', '#c9b7b8'], S2 = '#d8c6c0';
    this.portal('castle-wars', 'Castle Wars', 2.5, 3.3, '#5fb4ff', '#9a7bff');
    b.box(1.0, 4.6, 1.1, -1.85, 2.3, -0.2, S, { j: 0.1 }); b.box(1.0, 4.6, 1.1, 1.85, 2.3, -0.2, S, { j: 0.1 }); b.box(3.0, 1.25, 1.1, 0, 4.0, -0.2, S, { j: 0.08 });
    for (let i = 0; i < 9; i++) { const a = (i + 0.5) / 9 * Math.PI; b.box(0.42, 0.34, 1.24, Math.cos(a) * 1.43, 2.1 + Math.sin(a) * 1.43, -0.2, i % 2 ? S2 : '#b7a4ae', { r: [0, 0, a - Math.PI / 2] }); }
    for (let i = 0; i < 5; i++) b.box(0.44, 0.45, 1.15, -1.5 + i * 0.75, 4.85, -0.2, S2);
    for (let i = 0; i < 6; i++) b.add(shape('cone', 4), { p: [-1.0 + i * 0.4, 2.98 - Math.abs(i - 2.5) * 0.11, 0.18], r: [Math.PI, 0, 0], s: [0.08, 0.42, 0.08], c: IRON });
    for (const s of [-1, 1]) {
      b.cyl(0.98, 1.12, 5.4, s * 3.0, 0, -0.3, S, { n: 10, j: 0.11 }); b.cyl(1.2, 0.98, 0.4, s * 3.0, 5.3, -0.3, S2, { n: 10 }); for (let i = 0; i < 8; i++) { const a = i / 8 * TAU; b.box(0.36, 0.42, 0.3, s * 3.0 + Math.sin(a) * 1.05, 5.9, -0.3 + Math.cos(a) * 1.05, S2, { r: [0, a, 0] }); }
      b.cone(1.02, 2.1, s * 3.0, 5.75, -0.3, ['#c8405a', '#ff8a6b'], { n: 10 }); b.cyl(0.03, 0.03, 0.9, s * 3.0, 7.75, -0.3, IRON, { n: 4 }); b.face([[s * 3.0, 8.6, -0.3], [s * 3.0 + 0.8, 8.38, -0.3], [s * 3.0, 8.15, -0.3]], { c: '#ffc94d', both: true, sway: 0.05 });
      b.box(0.26, 0.6, 0.1, s * 3.0, 3.9, 0.72, AMBER, { glow: 0.9 }); this.dots.add(PK.halo, this.wp(s * 3.0, 3.9, 0.85), AMBER, 1.1);
      b.face([[s * 1.85 - 0.36, 4.2, 0.42], [s * 1.85 + 0.36, 4.2, 0.42], [s * 1.85 + 0.36, 2.5, 0.46], [s * 1.85 - 0.36, 2.5, 0.46]], { c: ['#2f5fc4', '#4c8dff'], k: [1, 1, 0, 0], both: true, j: 0.02, sway: 0.012 }); b.face([[s * 1.85 - 0.36, 2.5, 0.46], [s * 1.85 + 0.36, 2.5, 0.46], [s * 1.85, 2.15, 0.46]], { c: '#2f5fc4', both: true, sway: 0.012 });
      b.add(shape('oct'), { p: [s * 1.85, 3.4, 0.47], s: [0.2, 0.3, 0.03], c: '#ffd36b', glow: 0.3, sway: 0.012 });
      b.beam([s * 1.55, 1.5, 0.5], [s * 1.55, 1.95, 0.72], 0.05, DARKWOOD); this.fire(s * 1.55, 1.95, 0.74, 0.42); this.lamp(s * 1.55, 2.2, 0.95, '#ff9a35', 0.9, 5, 1.6);
      this.col.cyl('portals', 1.12, 5.6, s * 3.0, 0, -0.3, 8); this.col.box('portals', 0.8, 4.6, 1.1, s * 1.75, 2.3, -0.2);
    }
    this._board(b, 'CASTLE WARS', 4.02, 0.44, 3.05, '#ffe09a', '#5a2740', 0.36);
  }
  _gate_zombies(b) {
    const W = ['#3c3248', '#64556e'];
    this.portal('zombies', 'Zombies', 1.9, 2.9, '#7dff6a', '#7a3dff');
    this.at(0, 0, 0, 0, () => {
      for (const s of [-1, 1]) { for (let i = 0; i < 6; i++) b.box(0.42, 4.3 - Math.abs(i - 1) * 0.18, 0.2, s * (1.2 + i * 0.36), 2.05 - Math.abs(i - 1) * 0.09, -0.2, W, { r: [0, 0, (this.R() - 0.5) * 0.09], j: 0.22 }); this.col.box('portals', 2.2, 4.0, 0.4, s * 2.1, 2, -0.2); }
      b.box(2.4, 1.3, 0.2, 0, 3.7, -0.2, W, { j: 0.2, r: [0, 0, 0.03] });
      for (const s of [-1, 1]) { b.add(shape('box'), { p: [s * 1.6, 5.05, -0.15], r: [0, 0, s * -0.72], s: [4.2, 0.22, 0.95], c: ['#2a2238', '#4a3c58'], j: 0.2 }); b.box(0.22, 3.25, 0.34, s * 1.06, 1.55, -0.02, '#2c2438', { r: [0, 0, s * 0.03] }); }
      b.box(2.5, 0.3, 0.36, 0, 3.12, 0.0, '#2c2438', { r: [0, 0, -0.04] }); b.add(shape('prism'), { p: [0, 5.0, -0.2], s: [3.6, 1.5, 0.18], c: W, j: 0.2 });
      b.add(shape('cyl', 1, 1, 8), { p: [0, 4.95, -0.08], r: [Math.PI / 2, 0, 0], s: [0.34, 0.08, 0.34], c: '#8dff6a', glow: 1.1 }); for (const r of [0, Math.PI / 2]) b.box(0.72, 0.06, 0.06, 0, 4.95, -0.0, '#241c30', { r: [0, 0, r] }); this.lamp(0, 4.95, 0.35, '#7dff6a', 0.7, 4, 2);
      for (const s of [-1, 1]) {
        b.box(0.72, 0.85, 0.06, s * 2.2, 2.3, -0.08, '#8dff6a', { glow: 0.95 }); for (let i = 0; i < 3; i++) b.box(1.05, 0.15, 0.07, s * 2.2, 2.0 + i * 0.3, 0.0, '#6b5a5e', { r: [0, 0, (i - 1) * 0.22 * s] }); this.lamp(s * 2.2, 2.3, 0.5, '#7dff6a', 0.6, 3.5, 1.8);
        // gravestones
        this.at(s * (2.3 + (s > 0 ? 0.5 : 0)), 0, 1.7 + (s > 0 ? 0.5 : 0), s * -0.35, () => { b.box(0.62, 0.7, 0.18, 0, 0.35, 0, ['#6a6480', '#9d95ad'], { r: [-0.08, 0, 0.06] }); b.add(shape('cyl', 1, 1, 10), { p: [0.02, 0.7, -0.03], r: [Math.PI / 2 - 0.08, 0, 0], s: [0.31, 0.18, 0.31], c: '#9d95ad' }); b.box(0.32, 0.05, 0.03, 0, 0.62, 0.1, '#544d68'); b.box(0.05, 0.3, 0.03, 0, 0.6, 0.1, '#544d68'); this.col.box('~seats', 0.6, 0.95, 0.25, 0, 0.47, 0); });
        // dead trees
        this.at(s * 3.7, 0, -0.5, s, () => { b.beam([0, 0, 0], [0.2, 2.2, 0.1], 0.2, '#41344e', { round: true, t2: 0.12, n: 5 }); for (const [x, y, z, h] of [[0.9, 3.3, 0.3, 2.1], [-0.7, 3.6, -0.2, 2.2], [0.5, 4.1, -0.6, 2.2], [-0.5, 2.7, 0.7, 1.5]]) { b.beam([0.2, h, 0.1], [x, y, z], 0.09, '#41344e', { round: true, t2: 0.03, n: 4 }); b.beam([x, y, z], [x * 1.3, y + 0.55, z * 1.5], 0.035, '#41344e', { round: true, t2: 0.01, n: 3 }); } this.col.cyl('~posts', 0.2, 2.4, 0.05, 0, 0, 6); });
      }
      // pumpkins with a grin
      for (const [x, z, r] of [[-1.45, 0.9, 0.3], [1.5, 0.8, 0.24], [1.95, 1.0, 0.17]]) { b.add(shape('sph', 8, 5), { p: [x, r * 0.8, z], s: [r, r * 0.8, r], c: ['#c4501f', '#ff9440'], j: 0.12, glow: 0.12 }); b.cyl(0.03, 0.04, 0.12, x, r * 1.5, z, '#4d7a3a', { n: 4 }); for (const e of [-1, 1]) b.add(shape('cone', 3), { p: [x + e * r * 0.36, r * 1.0, z + r * 0.86], r: [0.2, 0, 0], s: [r * 0.17, r * 0.26, 0.02], c: '#ffe07a', glow: 1.6 }); b.box(r * 0.8, r * 0.15, 0.03, x, r * 0.6, z + r * 0.9, '#ffe07a', { glow: 1.6 }); this.lamp(x, r, z + r + 0.2, '#ffa13d', 0.35, 2.4, 0.8); }
      for (let i = 0; i < 10; i++) this.dots.add(PK.mist, this.wp((this.R() - 0.5) * 5, 0.0, 0.8), '#9affa0', 1.6, 1.4);
    });
    this._board(b, 'ZOMBIES', 3.72, 0.02, 2.3, '#a6ff8f', '#1f1730', 0.42);
  }
  _gate_coin_rush(b) {
    const Gd = ['#d08a1e', '#ffd667'];
    this.portal('coin-rush', 'Coin Rush', 2.1, 2.9, '#ffd45a', '#ff8a2b');
    // a huge coin ring around the gate
    b.add(shape('torus', 0.16, 6, 30), { p: [0, 1.75, -0.1], s: [2.0, 2.0, 1.6], c: Gd, j: 0.1, glow: 0.12 }); b.add(shape('torus', 0.05, 4, 30), { p: [0, 1.75, 0.1], s: [1.62, 1.62, 1.3], c: '#ffefad', glow: 0.55 });
    for (let i = 0; i < 16; i++) { const a = i / 16 * TAU; if (Math.sin(a) < -0.75) continue; b.ball(0.085, Math.cos(a) * 2.0, 1.75 + Math.sin(a) * 2.0, 0.17, '#fff3c0', { n: 0, glow: 0.7 }); }
    for (const s of [-1, 1]) {
      for (let k = 0; k < 3; k++) { const n = [9, 6, 4][k], x = s * (2.35 + k * 0.5), z = 0.25 + (k % 2) * 0.55; for (let i = 0; i < n; i++) b.cyl(0.34, 0.34, 0.1, x + (this.R() - 0.5) * 0.07, i * 0.115, z + (this.R() - 0.5) * 0.07, i % 2 ? '#ffc53d' : '#ffdc7a', { n: 10, glow: 0.1 }); this.col.cyl('~seats', 0.36, n * 0.115, x, 0, z, 8); }
      this.lamp(s * 2.4, 1.6, 0.9, AMBER, 0.7, 4, 0);
    }
    b.box(1.0, 0.5, 0.62, -2.1, 0.25, 1.5, WOOD, { r: [0, 0.5, 0] }); b.add(shape('cyl', 1, 1, 8, 1), { p: [-2.22, 0.78, 1.28], r: [0.5, 0.5, Math.PI / 2], s: [0.32, 1.0, 0.32], c: '#a5673a' }); for (let i = 0; i < 12; i++) b.cyl(0.1, 0.1, 0.035, -2.1 + (this.R() - 0.5) * 0.7, 0.5 + this.R() * 0.12, 1.5 + (this.R() - 0.5) * 0.4, '#ffd45a', { n: 6, glow: 0.5, r: [this.R(), 0, this.R()] }); this.col.box('~seats', 1.0, 0.8, 0.62, -2.1, 0.4, 1.5, 0.5);
    for (let i = 0; i < 12; i++) this.dots.add(PK.swirl, this.wp(0, 0.2, 0.6), '#ffe49a', 0.16, 1.9, 3.6);
    this._board(b, 'COIN RUSH', 4.15, 0.05, 2.5, '#ffe28a', '#6a3a1c', 0.4); for (const s of [-1, 1]) b.beam([s * 1.1, 3.55, -0.05], [s * 1.1, 4.0, 0], 0.09, WOOD);
  }
  _gate_tag(b) {
    this.portal('tag', 'Tag', 2.0, 2.9, '#ff5f6d', '#ffc371');
    // two arrows chasing each other around the gate
    for (const [off, c] of [[0, ['#ff3f58', '#ff8a6b']], [2.02, ['#ff9a2b', '#ffd36b']]]) {
      const P = (a, r, z) => [Math.cos(a + off) * r, 1.75 + Math.sin(a + off) * r, z], N = 9, a0 = -0.62, a1 = 1.0;
      for (let i = 0; i < N; i++) { const u = lerp(a0, a1, i / N), v = lerp(a0, a1, (i + 1) / N), q = 0.3, m = 1.98, o = { c, k: [i / N, i / N, (i + 1) / N, (i + 1) / N], glow: 0.35, j: 0.04 };
        b.face([P(u, m - q, 0.14), P(u, m + q, 0.14), P(v, m + q, 0.14), P(v, m - q, 0.14)], o); b.face([P(v, m - q, -0.26), P(v, m + q, -0.26), P(u, m + q, -0.26), P(u, m - q, -0.26)], o); b.face([P(u, m + q, 0.14), P(u, m + q, -0.26), P(v, m + q, -0.26), P(v, m + q, 0.14)], o); b.face([P(v, m - q, 0.14), P(v, m - q, -0.26), P(u, m - q, -0.26), P(u, m - q, 0.14)], o); }
      const tip = P(a1 + 0.42, 1.98, 0), A = P(a1, 1.38, 0), B = P(a1, 2.58, 0), Z = (p, z) => [p[0], p[1], z];
      b.face([Z(A, 0.14), Z(B, 0.14), Z(tip, 0.14)], { c: c[1], glow: 0.35 }); b.face([Z(B, -0.26), Z(A, -0.26), Z(tip, -0.26)], { c: c[1], glow: 0.35 }); b.face([Z(B, 0.14), Z(B, -0.26), Z(tip, -0.26), Z(tip, 0.14)], { c: c[1], both: true }); b.face([Z(A, 0.14), Z(A, -0.26), Z(tip, -0.26), Z(tip, 0.14)], { c: c[1], both: true }); b.face([Z(A, 0.14), Z(A, -0.26), Z(B, -0.26), Z(B, 0.14)], { c: c[1], both: true });
    }
    b.box(2.7, 0.24, 0.9, 0, 0.0, -0.1, '#7d3f57'); for (const s of [-1, 1]) { b.cyl(0.05, 0.05, 2.0, s * 2.55, 0, 0.5, IRON, { n: 5 }); b.face([[s * 2.55, 2.0, 0.5], [s * 2.55 + s * 0.9, 1.72, 0.5], [s * 2.55, 1.35, 0.5]], { c: s > 0 ? '#ff5f6d' : '#ffc94d', both: true, sway: 0.05 }); this.col.box('portals', 0.6, 3, 0.5, s * 1.4, 1.5, -0.1); this.col.cyl('~posts', 0.1, 2, s * 2.55, 0, 0.5, 5); }
    this._board(b, 'TAG', 4.75, 0, 1.5, '#ffd9b0', '#7a2038', 0.46); for (const s of [-1, 1]) b.beam([s * 0.5, 2.9, -0.1], [s * 0.5, 4.5, -0.02], 0.08, IRON);
  }
  _gate_tictactoe(b) {
    const S = ['#6a7fa8', '#b8c6da'];
    this.portal('tictactoe', 'Tic-Tac-Toe', 1.8, 2.7, '#5ff0ff', '#ff6bd0');
    for (const s of [-1, 1]) { b.box(0.62, 3.1, 0.7, s * 1.25, 1.55, -0.1, S, { j: 0.1 }); b.box(0.8, 0.2, 0.86, s * 1.25, 0.1, -0.1, '#cfd9e6'); this.col.box('portals', 0.7, 5, 0.75, s * 1.25, 2.5, -0.1); }
    b.box(3.3, 0.42, 0.8, 0, 3.0, -0.1, S);
    // the board on top
    b.box(2.7, 2.7, 0.3, 0, 4.55, -0.1, ['#2c3560', '#43508a'], { j: 0.04 }); for (const k of [-0.43, 0.43]) { b.box(0.07, 2.4, 0.08, k, 4.55, 0.07, '#a8f3ff', { glow: 0.9 }); b.box(2.4, 0.07, 0.08, 0, 4.55 + k, 0.07, '#a8f3ff', { glow: 0.9 }); }
    const X = (c, r) => { for (const q of [-1, 1]) b.box(0.62, 0.11, 0.09, (c - 1) * 0.86, 4.55 + (1 - r) * 0.86, 0.09, '#ff7fd4', { r: [0, 0, q * Math.PI / 4], glow: 1.2 }); }, O = (c, r) => b.add(shape('torus', 0.2, 4, 14), { p: [(c - 1) * 0.86, 4.55 + (1 - r) * 0.86, 0.09], s: [0.23, 0.23, 0.25], c: '#6ff3ff', glow: 1.2 });
    X(0, 0); O(1, 0); X(2, 0); O(0, 1); X(1, 1); O(2, 2); X(0, 2); O(1, 2); this.lamp(0, 4.5, 0.9, '#9fd8ff', 0.7, 4, 2.6);
    this._board(b, 'TIC-TAC-TOE', 3.02, 0.36, 2.4, '#c9f7ff', '#26305a', 0.32);
    // stone X and O to sit on
    this.at(-2.5, 0, 1.2, 0.5, () => { for (const q of [-1, 1]) b.box(1.05, 0.42, 0.3, 0, 0.21, 0, ['#c7599f', '#ff9ede'], { r: [0, q * Math.PI / 4, 0] }); this.col.cyl('~seats', 0.45, 0.42, 0, 0, 0, 6); });
    this.at(2.4, 0, 1.4, 0, () => { b.add(shape('torus', 0.36, 6, 14), { p: [0, 0.2, 0], r: [Math.PI / 2, 0, 0], s: [0.42, 0.42, 0.55], c: ['#3a9fc0', '#8fe8f5'] }); this.col.cyl('~seats', 0.5, 0.4, 0, 0, 0, 6); });
  }

  // ---------------------------------------------------------------- stage and dance floor (local +z = toward the crowd)
  _stage(b, pv) {
    const R = this.R;
    this.at(27, 0, -1, -Math.PI / 2, () => {
      b.box(11, 0.86, 5.6, 0, 0.43, 0, ['#4a3560', '#7a5a86'], { j: 0.06 }); for (let i = 0; i < 14; i++) b.box(11.1, 0.07, 0.38, 0, 0.88, -2.6 + i * 0.4, i % 2 ? '#a9694a' : '#b97a55', { j: 0.05 });
      b.box(11.2, 0.12, 0.1, 0, 0.8, 2.83, PINK, { glow: 1.1 }); for (let i = 0; i < 12; i++) { b.ball(0.07, -5.2 + i * 0.945, 0.52, 2.84, AMBER, { n: 0, glow: 1.5 }); this.dots.add(PK.halo, this.wp(-5.2 + i * 0.945, 0.52, 2.9), AMBER, 0.6); }
      this.col.box('stage', 11, 0.92, 5.6, 0, 0.46, 0);
      for (const [x, z] of [[-6.6, 1.2], [6.6, 1.2]]) { const s = Math.sign(x); for (let i = 0; i < 5; i++) b.box(0.42, 0.18 * (5 - i), 1.8, s * (5.7 + i * 0.4), 0.09 * (5 - i), z, i % 2 ? '#8a6694' : '#9d78a4'); this.col.ramp('stage', [s * 7.6, 0, z], [s * 5.4, 0.92, z], 1.8); }
      for (let i = 0; i < 4; i++) b.box(3.2, 0.18 * (4 - i) + 0.04, 0.42, 0, (0.18 * (4 - i) + 0.04) / 2, 3.0 + i * 0.42, i % 2 ? '#8a6694' : '#9d78a4'); this.col.ramp('stage', [0, 0, 4.75], [0, 0.92, 2.75], 3.2);
      // sunburst shell behind the players
      const N = 11, cs = [['#ff5f8f', '#ffc1a0'], ['#ff8f4d', '#ffe39a'], ['#a25bff', '#ff9bd6']];
      for (let i = 0; i < N; i++) {
        const a = (i + 0.5) / N * Math.PI, c = cs[i % 3], L = 5.3 + (i % 2) * 0.5, w = 0.155, P = (r, q, z) => [Math.cos(a + q) * r, 1.0 + Math.sin(a + q) * r, z];
        const z0 = -2.5, tip = P(L + 0.7, 0, z0 + 0.45), l0 = P(1.2, -w * 1.1, z0), r0 = P(1.2, w * 1.1, z0), l1 = P(L, -w * 0.92, z0 + 0.35), r1 = P(L, w * 0.92, z0 + 0.35), m0 = P(1.2, 0, z0 - 0.18), m1 = P(L, 0, z0 + 0.05);
        b.face([m0, l0, l1, m1], { c, k: [0, 0, 1, 1], both: true, glow: 0.1 }); b.face([r0, m0, m1, r1], { c, k: [0, 0, 1, 1], both: true, glow: 0.18 }); b.face([m1, l1, tip], { c: c[1], both: true, glow: 0.25 }); b.face([r1, m1, tip], { c: c[1], both: true, glow: 0.3 });
        b.beam(P(1.25, w * 1.12, z0 + 0.04), P(L, w * 0.95, z0 + 0.4), 0.045, '#fff0c0', { glow: 1.1 }); b.ball(0.13, ...tip, '#fff0c0', { n: 0, glow: 1.5 }); this.dots.add(PK.halo, this.wp(...tip), AMBER, 1.1);
      }
      b.add(shape('cyl', 1, 1, 20), { p: [0, 1.0, -2.5], r: [Math.PI / 2, 0, 0], s: [1.5, 0.3, 1.5], c: '#ffd98a', glow: 0.55 }); b.add(shape('cyl', 1, 1, 20), { p: [0, 1.0, -2.38], r: [Math.PI / 2, 0, 0], s: [1.15, 0.3, 1.15], c: '#ff7f6b', glow: 0.35 });
      this.col.box('stage', 11, 6, 0.4, 0, 3.4, -2.75);
      // truss with moving heads
      for (const s of [-1, 1]) { for (const d of [-0.18, 0.18]) { b.cyl(0.05, 0.05, 6.3, s * 5.9 + d, 0, 2.2, IRON, { n: 4 }); b.cyl(0.05, 0.05, 6.3, s * 5.9 + d, 0, 2.55, IRON, { n: 4 }); } for (let i = 0; i < 9; i++) b.beam([s * 5.9 - 0.18, i * 0.7, 2.2], [s * 5.9 + 0.18, i * 0.7 + 0.7, 2.55], 0.035, IRON); b.box(0.8, 0.2, 0.8, s * 5.9, 0.1, 2.38, IRON); this.col.box('~posts', 0.45, 6, 0.45, s * 5.9, 3, 2.38); }
      for (const y of [6.1, 6.5]) for (const z of [2.2, 2.55]) b.beam([-6.1, y, z], [6.1, y, z], 0.05, IRON); for (let i = 0; i < 18; i++) b.beam([-6 + i * 0.67, 6.1, 2.38], [-5.33 + i * 0.67, 6.5, 2.38], 0.03, IRON);
      this.heads = []; for (let i = 0; i < 6; i++) { const x = -5 + i * 2; b.box(0.3, 0.34, 0.3, x, 5.9, 2.38, '#241c38'); b.ball(0.13, x, 5.68, 2.38, '#ffffff', { n: 0, glow: 1.5 }); this.heads.push(this.wp(x, 5.7, 2.38)); }
      // sound system
      for (const s of [-1, 1]) for (let k = 0; k < 3; k++) { const w = [1.3, 1.15, 0.95][k], y = [0.92, 2.12, 3.17][k]; b.box(w, w * 0.92, 0.9, s * 4.55, y + w * 0.46, 1.3, ['#2a2140', '#463861']); b.add(shape('cyl', 1, 0.7, 12), { p: [s * 4.55, y + w * 0.44, 1.78], r: [Math.PI / 2, 0, 0], s: [w * 0.33, 0.08, w * 0.33], c: '#8a76a8' }); b.add(shape('cyl', 1, 1, 10), { p: [s * 4.55, y + w * 0.44, 1.83], r: [Math.PI / 2, 0, 0], s: [w * 0.13, 0.05, w * 0.13], c: k % 2 ? CYAN : PINK, glow: 1.0 }); this.col.box('stage', w, w * 0.92, 0.9, s * 4.55, y + w * 0.46, 1.3); }
      // DJ desk and microphones
      b.box(2.2, 0.95, 0.75, 0, 1.4, -0.7, ['#3a2a58', '#6a4c86']); b.box(2.35, 0.08, 0.85, 0, 1.9, -0.7, '#d8b6e8'); for (const s of [-1, 1]) { b.add(shape('cyl', 1, 1, 14), { p: [s * 0.65, 1.96, -0.7], s: [0.3, 0.04, 0.3], c: '#231a35' }); b.add(shape('cyl', 1, 1, 10), { p: [s * 0.65, 1.985, -0.7], s: [0.1, 0.04, 0.1], c: s > 0 ? CORAL : CYAN, glow: 1.1 }); } for (let i = 0; i < 6; i++) b.box(0.06, 0.05, 0.06, -0.17 + (i % 3) * 0.17, 1.97, -0.8 + Math.floor(i / 3) * 0.2, [PINK, AMBER, TEAL][i % 3], { glow: 1.4 }); for (let i = 0; i < 9; i++) b.box(0.14, 0.12 + (i % 4) * 0.12, 0.04, -0.9 + i * 0.225, 1.4, -0.3, [PINK, VIOLET, CYAN][i % 3], { glow: 1.0 });
      this.col.box('~seats', 2.3, 1.0, 0.8, 0, 1.42, -0.7);
      for (const x of [-2.2, 2.2]) { b.cyl(0.02, 0.02, 1.3, x, 0.92, 1.7, IRON, { n: 4 }); b.cyl(0.18, 0.2, 0.04, x, 0.92, 1.7, IRON, { n: 8 }); b.beam([x, 2.2, 1.7], [x, 2.3, 1.88], 0.05, '#cfc6dc', { round: true, n: 6 }); }
      this.eq = this.M.clone();
      // dance floor: 8 x 8 light tiles
      const S = 0.86; b.box(8 * S + 0.5, 0.05, 8 * S + 0.5, 0, 0.015, 9.0, '#3a2c55'); for (let i = 0; i < 8; i++) for (let j = 0; j < 8; j++) { const x = (i - 3.5) * S, z = 9.0 + (j - 3.5) * S, h = S / 2 - 0.035; this.at(x, 0, z, 0, () => this.pad([[-h, -h], [h, -h], [h, h], [-h, h]], 0.052, '#46325f', 1, i + j / 100, S * 0.62)); }
      this.block(0, 9, 5.2); this.block(0, 0, 6.6); this.shadeAt(0, 0, 6.4, 0.5); this.dirt.push({ disc: [...(() => { const p = this.wp(0, 0, 9); return [p[0], p[2]]; })(), 4.6] });
      for (const [x, z] of [[-4.6, 5.4], [4.6, 5.4], [-4.6, 12.6], [4.6, 12.6]]) { b.cyl(0.06, 0.08, 3.6, x, 0, z, DARKWOOD, { n: 6 }); b.ball(0.12, x, 3.65, z, AMBER, { n: 0, glow: 1 }); this.col.cyl('~posts', 0.12, 3.5, x, 0, z, 6); }
      this.garland(b, [-4.6, 3.5, 5.4], [-4.6, 3.5, 12.6], 0.7, 9, [PINK, VIOLET, CYAN]); this.garland(b, [4.6, 3.5, 5.4], [4.6, 3.5, 12.6], 0.7, 9, [PINK, VIOLET, CYAN]); this.garland(b, [-4.6, 3.5, 12.6], [4.6, 3.5, 12.6], 0.7, 10, [PINK, VIOLET, CYAN]);
      this.lamps.push({ p: this.wp(0, 3.2, 2.0), lc: lin('#ff7fb2'), i: 1.6, d: 11 }, { p: this.wp(0, 1.0, 9), lc: lin('#c77bff'), i: 1.4, d: 7.5 });
      this.sign('LANTERN STAGE', 0, 6.3, 2.62, 0, 0.36, AMBER); b.box(3.9, 0.62, 0.08, 0, 6.3, 2.56, '#2a1c40');
      this.stageLight = this.wp(0, 4.2, 4.2);
    });
  }

  // ---------------------------------------------------------------- campfire lounge
  _camp(b, pv) {
    const R = this.R;
    this.at(-24.5, 0, -2, 0, () => {
      this.dirt.push({ disc: [-24.5, -2, 5.0] }); this.block(0, 0, 5.4);
      for (let i = 0; i < 12; i++) { const a = i / 12 * TAU; this.boulder(b, Math.sin(a) * 0.98, 0.12, Math.cos(a) * 0.98, 0.27, 0.22, 0.24, a, { top: '#b6a2ac' }); }
      for (let i = 0; i < 6; i++) { const a = i / 6 * TAU; b.beam([Math.sin(a) * 0.62, 0.06, Math.cos(a) * 0.62], [-Math.sin(a) * 0.06, 0.62, -Math.cos(a) * 0.06], 0.085, ['#5a3038', '#3a2030'], { round: true, n: 6 }); }
      b.ball(0.42, 0, 0.08, 0, ['#ff5a1f', '#ffc04a'], { d: 0.4, glow: 1.2 });
      this.fire(0, 0.12, 0, 1.25); this.fire(0.2, 0.1, 0.16, 0.8); this.fire(-0.2, 0.1, 0.12, 0.85); this.fire(0.02, 0.1, -0.22, 0.75);
      this.lamp(0, 1.0, 0, '#ff8a3a', 3.4, 11, 5.0); for (let i = 0; i < (IS_MOBILE ? 14 : 34); i++) this.dots.add(PK.ember, this.wp((R() - 0.5) * 0.4, 0.5, (R() - 0.5) * 0.4), '#ffb04a', 0.07 + R() * 0.05, 3.6);
      this.col.cyl('camp', 1.1, 0.6, 0, 0, 0, 10);
      // rug rings and curved sofas
      for (const [r0, r1, n, cs] of [[1.5, 2.0, 22, ['#ffb35a', '#ff7a59']], [2.0, 2.45, 26, ['#2fa79b', '#ffe3b8']], [2.45, 2.75, 30, ['#b3435a', '#ffc94d']]]) for (let i = 0; i < n; i++) this.wedge(pv, r0, r1, i / n * TAU, (i + 1) / n * TAU, 0, 0.03, cs[i % 2], { seg: 1, gap: 0.004, j: 0.04 });
      for (let q = 0; q < 4; q++) for (let k = 0; k < 4; k++) {
        const a = (q + 0.5) / 4 * TAU + (k - 1.5) * 0.235, x = Math.sin(a) * 3.55, z = Math.cos(a) * 3.55, c = [['#c8504f', '#ff8e6b'], ['#268f86', '#5fd6bd'], ['#8a55c4', '#c79bff'], ['#d98a2b', '#ffcf6b']][q];
        this.at(x, 0, z, a + Math.PI, () => { b.box(0.92, 0.26, 0.82, 0, 0.17, 0, WOOD, { j: 0.12 }); b.box(0.86, 0.18, 0.78, 0, 0.38, 0.03, c, { d: 0.05 }); b.box(0.9, 0.42, 0.2, 0, 0.62, -0.36, c, { r: [-0.14, 0, 0], d: 0.05 }); if (k % 3 === 0) b.add(shape('box'), { p: [0.05, 0.6, -0.14], r: [-0.4, 0.2, 0.1], s: [0.42, 0.38, 0.14], c: CREAM, d: 0.12 }); });
        this.at(x, 0, z, a + Math.PI, () => { this.col.box('~seats', 0.95, 0.46, 0.8, 0, 0.23, 0); this.col.box('~seats', 0.95, 0.8, 0.2, 0, 0.4, -0.38); }); this.shadeAt(x, z, 0.8, 0.35);
      }
      // two open tents
      const tent = (x, z, ry, c1, c2) => this.at(x, 0, z, ry, () => {
        const W = 1.7, D = 1.5, H = 2.7; for (let i = 0; i < 6; i++) { const z0 = -D + i * (D * 2 / 6), z1 = z0 + D * 2 / 6, c = i % 2 ? c1 : c2; for (const s of [-1, 1]) { b.face([[0, H, z0], [0, H, z1], [s * W * 0.62, H * 0.52, z1], [s * W * 0.62, H * 0.52, z0]], { c, both: true, j: 0.03 }); b.face([[s * W * 0.62, H * 0.52, z0], [s * W * 0.62, H * 0.52, z1], [s * W * 1.1, 0, z1], [s * W * 1.1, 0, z0]], { c, both: true, j: 0.03 }); } }
        b.face([[0, H, -D], [W * 1.1, 0, -D], [-W * 1.1, 0, -D]], { c: c1, both: true }); b.beam([0, H + 0.12, -D - 0.2], [0, H + 0.12, D + 0.25], 0.07, DARKWOOD); b.cyl(0.05, 0.05, H + 0.1, 0, 0, D, DARKWOOD, { n: 5 });
        b.box(2.6, 0.1, 2.4, 0, 0.05, -0.1, '#7a4a6c'); for (let i = 0; i < 5; i++) b.add(shape('box'), { p: [-0.9 + i * 0.45, 0.24, -0.95 + (i % 2) * 0.25], r: [-0.5, i, 0], s: [0.46, 0.4, 0.17], c: [CORAL, CREAM, TEAL, AMBER, VIOLET][i], d: 0.12 });
        this.paper(b, 0, H - 0.1, 0.6, 0.95, WARM, { i: 1.2, d: 5.5 }); this.shadeAt(0, 0, 2.4, 0.5); this.block(0, 0, 2.4);
        for (const s of [-1, 1]) this.col.box('camp', 0.3, 1.5, 3, s * 1.55, 0.75, 0); this.col.box('camp', 3.2, 2, 0.25, 0, 1, -1.5);
      });
      tent(-6.4, -3.3, 1.1, '#ff7a59', '#ffe7c4'); tent(-6.6, 3.4, 2.05, '#2fa79b', '#ffe7c4');
      // poles and lights
      const poles = [[-5.0, -4.6], [2.2, -5.6], [5.4, 0.9 + 2.6], [-1.2, 5.6], [-7.6, 0.1]]; poles.forEach(([x, z], i) => { b.cyl(0.06, 0.09, 3.7, x, 0, z, DARKWOOD, { n: 6 }); b.ball(0.13, x, 3.75, z, AMBER, { n: 0, glow: 1 }); this.col.cyl('~posts', 0.12, 3.5, x, 0, z, 6); const q = poles[(i + 1) % 5]; this.garland(b, [x, 3.6, z], [q[0], 3.6, q[1]], 0.9, 9, [WARM, AMBER, CORAL], { paper: 4 }); });
      // tea table, log pile, guitar
      this.at(3.6, 0, -4.2, 0, () => { b.cyl(0.5, 0.5, 0.07, 0, 0.5, 0, WOOD2, { n: 10 }); b.cyl(0.08, 0.16, 0.5, 0, 0, 0, WOOD, { n: 6 }); b.add(shape('sph', 8, 5), { p: [0.05, 0.7, 0], s: [0.17, 0.14, 0.17], c: '#d8a24a' }); b.beam([0.2, 0.7, 0], [0.36, 0.8, 0], 0.035, '#d8a24a', { round: true, n: 5 }); for (const [x, z] of [[-0.25, 0.15], [-0.15, -0.25], [0.2, 0.3]]) b.cyl(0.06, 0.05, 0.09, x, 0.57, z, CREAM, { n: 6 }); this.col.cyl('~seats', 0.5, 0.6, 0, 0, 0, 8); this.shadeAt(0, 0, 0.8, 0.4); });
      for (let i = 0; i < 7; i++) b.add(shape('cyl', 1, 1, 7), { p: [-3.2 + (i < 4 ? i * 0.3 : (i - 4) * 0.3 + 0.15), i < 4 ? 0.15 : 0.41, 6.7], r: [Math.PI / 2, 0.2, 0], s: [0.15, 1.1, 0.15], c: i % 2 ? '#9a6246' : '#b07650' }); this.col.box('~seats', 1.2, 0.55, 1.1, -2.7, 0.27, 6.7, 0.2);
      this.at(2.95, 0, 2.95, Math.PI * 1.25, () => { b.add(shape('cyl', 1, 1, 10), { p: [0.75, 0.45, 0.45], r: [Math.PI / 2 - 0.25, 0, 0], s: [0.24, 0.1, 0.28], c: '#e0913f' }); b.add(shape('cyl', 1, 1, 10), { p: [0.75, 0.78, 0.37], r: [Math.PI / 2 - 0.25, 0, 0], s: [0.17, 0.1, 0.2], c: '#e0913f' }); b.beam([0.75, 0.75, 0.4], [0.75, 1.5, 0.18], 0.05, '#5a3038'); });
    });
  }

  // ---------------------------------------------------------------- mushroom grove and the cloud balcony
  _grove(b) {
    const R = rng(9);
    const shroom = (x, z, h, r, c, o = {}) => this.at(x, 0, z, R() * 6, () => {
      const lean = o.lean ?? 0.12, tx = lean * h * 0.4; b.beam([0, -0.1, 0], [tx * 0.6, h * 0.55, 0], r * 0.24 + 0.06, ['#c9b2d8', '#efe0f2'], { round: true, t2: r * 0.17 + 0.04, n: 8 }); b.beam([tx * 0.6, h * 0.52, 0], [tx, h, 0], r * 0.17 + 0.04, ['#d9c4e4', '#fff2f2'], { round: true, t2: r * 0.2 + 0.03, n: 8 });
      const hh = r * (o.tall || 0.62); b.add(shape('dome', 14, 5), { p: [tx, h - 0.02, 0], s: [r, hh, r], c: [c[0], c[1]], d: 0.05, j: 0.06, glow: 0.18 });
      b.add(shape('cyl', 1, 0.3, 14), { p: [tx, h - r * 0.09, 0], s: [r * 0.99, r * 0.18, r * 0.99], c: [c[2], c[1]], glow: 0.55, j: 0.1 });
      for (let i = 0; i < 9; i++) { const a = i * 2.4, q = 0.25 + (i % 4) * 0.19, y = Math.sqrt(1 - q * q); b.add(shape('ico', 0), { p: [tx + Math.sin(a) * q * r, h + y * hh, Math.cos(a) * q * r], s: r * (0.06 + R() * 0.07), c: '#fff6e0', glow: 0.8 }); }
      this.lamp(tx, h - r * 0.5 - 0.1, 0, c[2], 1.0 + r * 0.35, 3.5 + r * 1.6, r * 2.2); this.shadeAt(0, 0, r * 0.6 + 0.3, 0.3);
      this.col.cyl('grove', r * 0.22 + 0.08, Math.max(0.2, h - 0.25), tx * 0.4, 0, 0, 6);
      if (o.top) { this.col.cyl('grove', r * 0.72, hh * 0.72 + 0.15, tx, h - 0.1, 0, 8, 0.72); } else if (h < 1.6) this.col.cyl('grove', r * 0.8, hh * 0.8, tx, h, 0, 8, 0.6);
      if (o.boost) this.boosts.push({ x: this.wp(tx, 0, 0)[0], y: h + hh * 0.8, z: this.wp(tx, 0, 0)[2], r: r * 0.95, v: o.boost });
    });
    const CY = ['#1c6fa8', '#6fe3ff', '#7df2ff'], PK2 = ['#b8307e', '#ff94c8', '#ff9ad5'], VI = ['#6a35c4', '#c69bff', '#c8a0ff'], OR = ['#d9502c', '#ffb46b', '#ffc27a'];
    this.block(-20, 20.5, 6.2); this.dirt.push({ disc: [-20, 20.2, 3.2] });
    shroom(-24.6, 18.4, 4.6, 2.1, PK2, { top: true, lean: 0.1 }); shroom(-19.8, 25.0, 3.4, 1.8, CY, { top: true, lean: 0.1 }); shroom(-16.0, 21.6, 5.6, 2.3, VI, { top: true, lean: 0.06 }); shroom(-25.0, 13.4, 2.6, 1.2, CY); shroom(-14.0, 25.4, 2.2, 1.1, OR); shroom(-28.4, 17.0, 3.0, 1.3, VI);
    // bouncy ones
    shroom(-21.6, 22.0, 0.5, 1.0, OR, { boost: 14.6, tall: 0.45, lean: 0 }); shroom(-18.4, 18.6, 0.5, 1.0, CY, { boost: 17.4, tall: 0.45, lean: 0 }); shroom(-22.8, 20.2, 0.5, 0.85, PK2, { boost: 16.2, tall: 0.45, lean: 0 });
    // small caps that glow brighter when somebody comes near
    for (let i = 0; i < 44; i++) {
      const a = R() * TAU, q = 2.4 + R() * 7.2, x = -20 + Math.sin(a) * q, z = 20 + Math.cos(a) * q, s = 0.1 + R() * 0.16, c = [CYAN, PINK, VIOLET, AMBER][i % 4];
      if (landSdf(x, z) > -1.4 || Math.hypot(x + 14, z - 13) < 2.4) continue;
      b.cyl(s * 0.22, s * 0.3, s * 1.5, x, 0, z, '#efe0f2', { n: 5 });
      this.at(x, 0, z, a, () => { const idx = this.pads.length, col = lin(c), n = 7, y = s * 1.4, T = [0, y + s * 0.8, 0]; for (let k = 0; k < n; k++) { const u = k / n * TAU, v = (k + 1) / n * TAU, W = (p) => this.wp(...p), A = [Math.sin(u) * s, y, Math.cos(u) * s], B = [Math.sin(v) * s, y, Math.cos(v) * s], C = [Math.sin(u) * s * 0.7, y + s * 0.55, Math.cos(u) * s * 0.7], D = [Math.sin(v) * s * 0.7, y + s * 0.55, Math.cos(v) * s * 0.7]; this._padTri(W(A), W(B), W(D), col, idx, 2, i); this._padTri(W(A), W(D), W(C), col, idx, 2, i); this._padTri(W(C), W(D), W(T), col, idx, 2, i); } const p = this.wp(0, 0, 0); this.pads.push({ x: p[0], y: 0, z: p[2], r: 1.7, s: 0 }); });
      if (i % 3 === 0) this.dots.add(PK.halo, [x, s * 1.8, z], c, 0.9);
    }
    for (let i = 0; i < (IS_MOBILE ? 14 : 34); i++) this.dots.add(PK.firefly, [-20 + (R() - 0.5) * 9, 1.3 + R() * 1.6, 20 + (R() - 0.5) * 9], i % 3 ? '#c8ff8a' : CYAN, 0.13, 1.6);
    // stump house
    this.at(-27.0, 0, 21.2, 2.2, () => {
      b.cyl(1.05, 1.35, 1.9, 0, 0, 0, ['#5a3550', '#8e5a5c'], { n: 10, d: 0.06, j: 0.16 }); b.cone(1.75, 1.5, 0, 1.75, 0, ['#c8405a', '#ff8a6b'], { n: 10, d: 0.05 }); b.cyl(0.13, 0.15, 0.7, 0.6, 2.3, -0.3, STONE, { n: 6 });
      b.box(0.62, 1.05, 0.1, 0, 0.55, 1.22, '#2fa79b'); b.add(shape('cyl', 1, 1, 12), { p: [0, 1.06, 1.22], r: [Math.PI / 2, 0, 0], s: [0.31, 0.1, 0.31], c: '#2fa79b' }); b.ball(0.045, 0.2, 0.6, 1.3, AMBER, { n: 0, glow: 0.8 });
      for (const s of [-1, 1]) { b.add(shape('cyl', 1, 1, 10), { p: [s * 0.78, 1.15, 0.92], r: [Math.PI / 2, s * 0.7, 0], s: [0.24, 0.1, 0.24], c: AMBER, glow: 1.0 }); this.lamp(s * 0.85, 1.15, 1.2, AMBER, 0.6, 3.5, 1.2); } this.col.cyl('grove', 1.3, 2.6, 0, 0, 0, 8); this.block(0, 0, 1.8); this.shadeAt(0, 0, 2, 0.5);
    });
    // balcony over the clouds
    this.at(-24.6, 0, 23.6, -Math.atan2(23.6, -24.6) - Math.PI / 2 + Math.PI, () => {
      for (let i = 0; i < 9; i++) b.box(3.2, 0.1, 0.42, 0, -0.03, 0.0 + i * 0.45, i % 2 ? WOOD2 : '#c48a57', { j: 0.1 }); for (const s of [-1, 1]) b.beam([s * 1.2, -0.1, 3.6], [s * 1.0, -2.6, 0], 0.13, DARKWOOD);
      this.col.box('balcony', 3.2, 0.3, 4.1, 0, -0.13, 1.8); const rl = (x0, z0, x1, z1) => { for (let i = 0; i < 4; i++) b.cyl(0.05, 0.06, 1.0, lerp(x0, x1, i / 3), 0, lerp(z0, z1, i / 3), '#b3435a', { n: 6 }); for (const h of [0.5, 0.95]) b.beam([x0, h, z0], [x1, h, z1], 0.055, '#c9506a'); this.col.box('~rails|', Math.abs(x1 - x0) + 0.1, 2.4, Math.abs(z1 - z0) + 0.1, (x0 + x1) / 2, 1.1, (z0 + z1) / 2); };
      rl(-1.55, 0.6, -1.55, 3.8); rl(1.55, 0.6, 1.55, 3.8); rl(-1.55, 3.8, 1.55, 3.8); this.bench(b, 0, 2.2, 0, 1.8); this.paper(b, -1.45, 1.9, 3.7, 1.1, TEAL, { i: 1.1, d: 6 }); this.paper(b, 1.45, 1.9, 3.7, 1.1, TEAL, { i: 1.1, d: 6 }); for (const s of [-1, 1]) b.cyl(0.05, 0.06, 1.95, s * 1.5, 0, 3.75, DARKWOOD, { n: 6 });
    });
  }

  // ---------------------------------------------------------------- pier and sky ship
  _dock(b) {
    const zs = 29.2, ze = 36.6;
    for (let i = 0; i < 15; i++) b.box(3.3, 0.12, 0.46, 0, 0.0, zs + i * 0.52, i % 2 ? WOOD2 : '#c48a57', { j: 0.12 }); this.col.box('pier', 3.3, 0.3, ze - zs + 0.4, 0, -0.09, (zs + ze) / 2);
    for (const s of [-1, 1]) { for (let i = 0; i < 4; i++) { const z = 30.6 + i * 1.95; b.cyl(0.09, 0.12, 3.0, s * 1.68, -1.9, z, DARKWOOD, { n: 6 }); b.ball(0.13, s * 1.68, 1.12, z, '#ffc94d', { n: 0 }); if (i < 3) for (const h of [0.5, 0.95]) b.beam([s * 1.68, h, z], [s * 1.68, h, z + 1.95], 0.05, '#d8b184', { round: true, n: 4 }); } this.col.box('~rails|', 0.1, 2.4, 6.6, s * 1.68, 1.1, 33.4); b.beam([s * 1.4, -0.1, 35.8], [s * 1.1, -3.2, 30.6], 0.16, DARKWOOD); this.post(b, s * 1.68, 30.6, s > 0 ? Math.PI : 0, s > 0 ? CORAL : WARM, 2.6); }
    // gate arch
    for (const s of [-1, 1]) { b.cyl(0.13, 0.17, 3.6, s * 2.1, 0, 28.6, '#b3435a', { n: 8 }); this.col.cyl('~posts', 0.18, 3.6, s * 2.1, 0, 28.6, 6); } b.box(5.6, 0.24, 0.34, 0, 3.62, 28.6, '#8c2f48'); b.box(5.0, 0.18, 0.26, 0, 3.1, 28.6, '#b3435a'); for (const s of [-1, 1]) b.box(0.5, 0.2, 0.36, s * 2.85, 3.72, 28.6, '#8c2f48', { r: [0, 0, s * 0.3] });
    this.paper(b, -1.2, 3.0, 28.6, 1.3, CORAL); this.paper(b, 1.2, 3.0, 28.6, 1.3, CORAL); b.box(1.9, 0.42, 0.1, 0, 3.36, 28.42, '#3a1c33'); this.sign('SKY SHIP', 0, 3.36, 28.36, Math.PI, 0.28, AMBER);
    // the ship, broadside to the pier; local x = bow
    this.at(0, 0, 40.4, 0, () => {
      const L = 8.6, dk = 0.75, W = (t) => 2.55 * Math.pow(Math.max(0, 1 - Math.pow(Math.abs(t), 2.6)), 0.55), N = 14, lev = [[1.35, 1.03], [0.55, 1.0], [-0.55, 0.82], [-1.5, 0.45], [-2.1, 0.06]], hc = ['#b8654a', '#a4553f', '#8a4538', '#6d3536', '#522a34'];
      const V = (i, l, s) => { const t = i / N * 2 - 1, sh = l === 0 ? Math.pow(Math.abs(t), 2.5) * 0.75 : l === 1 ? Math.pow(Math.abs(t), 2.5) * 0.4 : 0; return [t * L * (1 - l * 0.035), lev[l][0] + sh + (l > 2 ? Math.pow(Math.abs(t), 2) * 1.1 : 0), s * W(t) * lev[l][1]]; };
      for (const s of [-1, 1]) for (let l = 0; l < 4; l++) for (let i = 0; i < N; i++) { b.face([V(i, l, s), V(i + 1, l, s), V(i + 1, l + 1, s), V(i, l + 1, s)], { c: hc[l], both: true, j: 0.12 }); if (!l) { b.beam(V(i, 0, s), V(i + 1, 0, s), 0.09, '#ffc94d'); } }
      for (let i = 0; i < N; i++) { const a = V(i, 1, -1), c = V(i + 1, 1, -1), t0 = i / N * 2 - 1, t1 = (i + 1) / N * 2 - 1; b.face([[a[0], dk, -W(t0)], [a[0], dk, W(t0)], [c[0], dk, W(t1)], [c[0], dk, -W(t1)]], { c: i % 2 ? '#b97a55' : '#a9694a' }); }
      const deck = []; for (let i = 0; i <= N; i++) deck.push([(i / N * 2 - 1) * L * 0.97, W(i / N * 2 - 1)]); for (let i = N; i >= 0; i--) deck.push([(i / N * 2 - 1) * L * 0.97, -W(i / N * 2 - 1) - 0.001]); this.col.prism('ship', deck, 0.3, dk);
      // rails all round, open where the gangway lands (toward the pier: -z)
      for (let i = 0; i < N; i++) for (const s of [-1, 1]) { const p = V(i, 0, s), q = V(i + 1, 0, s); if (s < 0 && Math.abs((p[0] + q[0]) / 2) < 1.3) continue; const wg = new THREE.BufferGeometry(); wg.setAttribute('position', new THREE.Float32BufferAttribute([p[0], 0, p[2] * 0.97, q[0], 0, q[2] * 0.97, q[0], 3.0, q[2] * 0.97, p[0], 0, p[2] * 0.97, q[0], 3.0, q[2] * 0.97, p[0], 3.0, p[2] * 0.97], 3)); this.col.geo('~rails|', wg); }
      // gangway
      for (let i = 0; i < 4; i++) b.box(1.9, 0.09, 0.4, 0, 0.12 + i * 0.2, -3.75 + i * 0.38, i % 2 ? WOOD2 : '#c48a57', { r: [-0.45, 0, 0] }); this.col.ramp('ship', [0, 0.05, -4.05], [0, dk, -2.35], 2.4);
      // stern cabin
      this.at(-5.1, dk, 0, Math.PI / 2, () => { b.box(3.4, 2.0, 2.2, 0, 1.0, 0, ['#7a3a44', '#c0745a'], { j: 0.08 }); b.add(shape('prism'), { p: [0, 2.35, 0], s: [3.9, 0.75, 2.7], c: '#35507f', j: 0.1 }); b.box(0.8, 1.5, 0.08, 0, 0.75, 1.12, DARKWOOD); b.ball(0.05, 0.28, 0.75, 1.18, AMBER, { n: 0 }); for (const s of [-1, 1]) { b.box(0.62, 0.62, 0.08, s * 1.05, 1.2, 1.12, AMBER, { glow: 1.1 }); b.box(0.66, 0.05, 0.1, s * 1.05, 1.2, 1.14, DARKWOOD); b.box(0.05, 0.66, 0.1, s * 1.05, 1.2, 1.14, DARKWOOD); this.lamp(s * 1.05, 1.2, 1.5, AMBER, 0.8, 4, 1.3); b.box(0.08, 0.6, 0.8, s * 1.72, 1.2, 0, AMBER, { glow: 1.1 }); } this.col.box('ship', 3.4, 2.6, 2.2, 0, 1.3, 0); });
      // helm, crates, lounge cushions
      b.cyl(0.07, 0.1, 0.9, 4.6, dk, 0, DARKWOOD, { n: 6 }); b.add(shape('torus', 0.09, 5, 14), { p: [4.6, dk + 1.05, 0], r: [0, Math.PI / 2, 0], s: 0.42, c: '#d8a24a' }); for (let i = 0; i < 4; i++) b.box(0.05, 1.05, 0.05, 4.6, dk + 1.05, 0, '#d8a24a', { r: [i * Math.PI / 4, 0, 0] }); this.col.cyl('~posts', 0.25, 1.4, 4.6, dk, 0, 6);
      for (const [x, z, s] of [[2.6, 1.55, 0.7], [3.3, 1.45, 0.55], [2.7, 1.5, 0.45]]) b.box(s, s, s, x, dk + (s === 0.45 ? 0.92 : s / 2), z, WOOD2, { r: [0, x, 0], j: 0.14 }); this.col.box('ship', 1.4, 0.8, 0.8, 2.9, dk + 0.4, 1.5);
      for (let i = 0; i < 5; i++) b.add(shape('box'), { p: [-2.4 + i * 0.75, dk + 0.18, 1.75], r: [0.1, i * 0.4, 0], s: [0.62, 0.3, 0.62], c: [CORAL, TEAL, AMBER, VIOLET, PINK][i], d: 0.12 }); b.box(3.9, 0.03, 1.5, -0.9, dk + 0.02, 1.3, '#7a4a6c');
      // balloon
      const BY = 9.6, bl = 9.6, br = 3.5, U1 = 18, V1 = 16, P = (i, j) => { const u = i / U1 * TAU, t = j / V1 * 2 - 1, r = br * Math.pow(Math.max(0, 1 - Math.pow(Math.abs(t), 2.3)), 0.5) * (0.985 + 0.03 * Math.cos(u * 9)); return [t * bl, BY + Math.cos(u) * r, Math.sin(u) * r]; };
      for (let j = 0; j < V1; j++) for (let i = 0; i < U1; i++) b.face([P(i, j), P(i + 1, j), P(i + 1, j + 1), P(i, j + 1)], { c: j % 4 === 1 ? '#ffc94d' : Math.floor(i / 2) % 2 ? '#ffe9cf' : '#f0604f', j: 0.05, glow: Math.cos((i + 0.5) / U1 * TAU) < -0.5 ? 0.22 : 0.05 });
      for (const s of [-1, 1]) for (let i = 0; i < 6; i++) { const x = -6.4 + i * 2.56; b.beam([x, 1.4 + (Math.abs(x) > 6 ? 0.3 : 0), s * W(x / L) * 1.0], [x * 1.05, BY - 1.4, s * 3.0], 0.035, '#e2c49a', { round: true, n: 4 }); }
      for (const r of [0, Math.PI / 2, -Math.PI / 2]) { const f = (x, h) => [x, BY + Math.cos(r) * h, Math.sin(r) * h]; b.face([f(-6.2, 2.4), f(-9.0, 1.2), f(-10.8, 4.4), f(-8.6, 4.9)], { c: ['#35507f', '#5f86c9'], k: [0, 0, 1, 1], both: true }); }
      for (const x of [-6, -2, 2, 6]) this.paper(b, x, 3.1, -2.5 * (W(x / L) / 2.55), 1.2, x % 4 ? WARM : CORAL, { i: 1, d: 6 }); for (const x of [-3.5, 1, 5]) this.paper(b, x, 3.1, 2.4 * (W(x / L) / 2.55), 1.2, AMBER, { i: 1, d: 6 });
      this.fire(0, 3.3, 0, 0.55); b.cyl(0.3, 0.2, 0.35, 0, 2.95, 0, IRON, { n: 8 }); for (const a of [0.8, 2.4, 4, 5.5]) b.beam([Math.sin(a) * 0.25, 3.1, Math.cos(a) * 0.25], [Math.sin(a) * 2.2, BY - 2.6, Math.cos(a) * 2.2], 0.02, IRON); this.lamp(0, 3.7, 0, '#ff9a35', 1.8, 9, 3.4);
      this.props = [this.wp(-8.9, 0.6, -1.0), this.wp(-8.9, 0.6, 1.0)]; for (const s of [-1, 1]) b.beam([-7.2, 0.7, s * 0.9], [-8.9, 0.6, s * 1.0], 0.1, IRON);
    });
    this.block(0, 29, 2.6);
  }

  // ---------------------------------------------------------------- Sky Steps: the jump course
  _skySteps(b) {
    const R = rng(3), S = [[26.4, 0.45, 26.1, 1.2], [29.4, 1.05, 28.2, 1.05], [32.9, 1.65, 27.7, 1.0], [35.4, 2.3, 24.9, 1.05], [38.7, 2.9, 23.3, 1.3], [41.7, 3.6, 25.7, 0.95], [42.7, 4.3, 29.4, 0.95], [40.7, 4.95, 33.0, 1.05], [37.0, 5.6, 34.9, 1.05], [33.3, 6.25, 36.3, 0.95], [29.7, 6.9, 37.7, 1.05]];
    this.steps = S;
    const cs = [CYAN, TEAL, '#8dff9a', AMBER, CORAL, PINK, VIOLET];
    S.forEach(([x, y, z, r], i) => {
      b.cyl(r, r * 1.06, 0.3, x, y - 0.3, z, ['#6d8a55', '#7fb35e'], { n: 9, d: 0.03 }); b.add(shape('cyl', 1, 0.12, 9), { p: [x, y - 0.3 - r * 0.62, z], r: [0, i, 0], s: [r * 1.04, r * 1.3, r * 1.04], c: ['#4a3d68', '#927c9c'], d: 0.16, j: 0.14 });
      this.at(x, y, z, i, () => { const c = cs[i % 7], n = 12; for (let k = 0; k < n; k++) { const a0 = k / n * TAU, a1 = (k + 1) / n * TAU, W = (a, q) => this.wp(Math.sin(a) * q * r, 0.02, Math.cos(a) * q * r); this._padTri(W(a0, 0.72), W(a0, 0.88), W(a1, 0.88), lin(c), this.pads.length, 0, i * 0.7); this._padTri(W(a0, 0.72), W(a1, 0.88), W(a1, 0.72), lin(c), this.pads.length, 0, i * 0.7); } this.pads.push({ x, y, z, r: r + 0.1, s: 0 }); this.dots.add(PK.halo, this.wp(0, 0.3, 0), c, 1.7); });
      this.col.cyl('steps', r, 0.5, x, y - 0.5, z, 9);
    });
    // start gate on the island
    this.at(22.7, 0, 22.7, Math.PI / 4 + Math.PI, () => { for (const s of [-1, 1]) { b.cyl(0.1, 0.13, 3.0, s * 1.6, 0, 0, DARKWOOD, { n: 6 }); this.col.cyl('~posts', 0.16, 3, s * 1.6, 0, 0, 6); b.cone(0.2, 0.4, s * 1.6, 3, 0, CYAN, { n: 6, glow: 1 }); this.dots.add(PK.halo, this.wp(s * 1.6, 3.2, 0), CYAN, 1.4); } b.box(3.6, 0.62, 0.1, 0, 2.75, 0, '#26305a'); this.sign('SKY STEPS', 0, 2.8, 0.07, 0, 0.38, CYAN); this.sign('run + jump', 0, 2.54, 0.07, 0, 0.13, CREAM); });
    // the star isle at the end
    this.at(24.6, 7.5, 40.4, 0, () => {
      const pts = Array.from({ length: 14 }, (_, i) => { const a = i / 14 * TAU, r = 3.7 + Math.sin(i * 2.3) * 0.35; return [Math.sin(a) * r, Math.cos(a) * r]; });
      b.add(soupOf(prism(pts, -0.5, 0)), { c: ['#5f9a48', '#7fb35e'], j: 0.08 }); b.add(shape('cyl', 1, 0.1, 14, 2), { p: [0, -2.6, 0], s: [3.7, 4.2, 3.7], c: ['#3f3460', '#8d7899'], d: 0.14, j: 0.14 }); this.col.prism('steps', pts, -0.6, 0);
      for (let i = 0; i < 6; i++) { const a = (i + 0.5) / 6 * TAU; b.cyl(0.08, 0.1, 2.5, Math.sin(a) * 1.9, 0, Math.cos(a) * 1.9, '#f2ddc9', { n: 6 }); this.col.cyl('~posts', 0.12, 2.5, Math.sin(a) * 1.9, 0, Math.cos(a) * 1.9, 6); } b.cone(2.55, 1.35, 0, 2.45, 0, ['#4a63c9', '#8fb0ff'], { n: 6 }); b.ball(0.2, 0, 3.95, 0, AMBER, { n: 0, glow: 1.4 }); this.dots.add(PK.halo, this.wp(0, 3.95, 0), AMBER, 2.4);
      this.paper(b, 0, 2.7, 0, 1.6, AMBER, { i: 1.8, d: 8 }); b.cyl(0.8, 0.95, 0.12, 0, 0, 0, '#5d4b78', { n: 10 }); const st = []; for (let i = 0; i < 10; i++) { const a = i / 10 * TAU, q = i % 2 ? 0.28 : 0.66; st.push([Math.sin(a) * q, Math.cos(a) * q]); } this.fireworkPad2 = this.pad(st, 0.135, AMBER, 0, 0, 0.9); this.col.cyl('steps', 0.8, 0.12, 0, 0, 0, 8);
      for (let i = 0; i < 26; i++) { const a = i / 26 * TAU; this.slab(b, Math.sin(a) * 1.35, 0, Math.cos(a) * 1.35, 0.26, a, undefined, 0.035); } for (let i = 0; i < 10; i++) { const a = 1.2 + i * 0.62; if (Math.abs(((a % TAU) - Math.PI - 0.3)) < 0.5) continue; for (let k = 0; k < 3; k++) b.ball(0.22 + R() * 0.16, Math.sin(a) * 3.2 + (R() - 0.5) * 0.5, 0.12, Math.cos(a) * 3.2 + (R() - 0.5) * 0.5, i % 3 ? ['#2f7a55', '#86c564'] : ['#c2487e', '#ff9ec2'], { d: 0.25 }); }
      this.bench(b, -2.9, 0.4, Math.PI / 2, 1.5); b.box(0.9, 0.08, 2.0, -1.2, 0.04, -4.2, WOOD2); this.col.box('steps', 0.9, 0.2, 2.0, -1.2, -0.02, -4.2); this.at(-2.0, 0, -3.0, Math.PI, () => { b.cyl(0.05, 0.06, 1.2, 0, 0, 0, DARKWOOD, { n: 5 }); b.box(1.15, 0.34, 0.06, 0, 1.15, 0.05, '#ff7a59'); this.sign('LEAP HOME', 0, 1.15, 0.09, 0, 0.17, '#fff6e2'); });
    });
  }

  // ---------------------------------------------------------------- trees, bushes, grass and flowers
  /** Pointed leaves standing off an ellipsoid (rx wide, ry high): they break up the outline of a crown. */
  leaves(b, x, y, z, rx, ry, n, size, c, ph, sway, R = this.R) {
    for (let k = 0; k < n; k++) {
      const a = R() * TAU, u = R() * 1.75 - 0.75, q = Math.sqrt(1 - u * u), N = [Math.sin(a) * q, u, Math.cos(a) * q], P = [x + N[0] * rx * 1.0, y + N[1] * ry * 1.0, z + N[2] * rx * 1.0], s = size * (0.6 + R() * 0.7);
      const e = R() * TAU, T = [Math.cos(e) * 0.8 + N[0] * 0.7, 0.25 + R() * 0.5 + N[1] * 0.4, Math.sin(e) * 0.8 + N[2] * 0.7], S = [-Math.sin(e) * 0.36, (R() - 0.5) * 0.3, Math.cos(e) * 0.36], A = (i, j) => [P[0] + (T[0] * i + S[0] * j) * s, P[1] + (T[1] * i + S[1] * j) * s, P[2] + (T[2] * i + S[2] * j) * s], nr = [N[0] * 0.8, N[1] * 0.8 + 0.35, N[2] * 0.8];
      b.face([A(0, 0), A(0.55, 1), A(1.3, 0), A(0.55, -1)], { c, k: [0, 0.35, 0.2 + R() * 0.8, 0.35], both: true, sway, ph: ph + k * 0.37, j: 0.1, nrm: nr });
    }
  }
  tree(b, kind, x, z, s = 1, y = 0) {
    const R = this.R;
    this.at(x, y, z, R() * 6, () => {
      if (kind === 'pine') {
        b.cyl(0.12, 0.2, 1.3, 0, 0, 0, '#5a3a50', { n: 6 }); const n = 4; for (let i = 0; i < n; i++) { const k = i / n; b.add(shape('cone', 8), { p: [0, 1.5 + i * 0.95, 0], r: [0, i, 0], s: [1.45 - k * 1.05, 1.7 - k * 0.35, 1.45 - k * 1.05], c: ['#1f5a5e', '#57ab8b'], d: 0.16, sway: 0.012 * (i + 1), ph: x, j: 0.12 }); }
      } else {
        const c = { pink: [['#c04c84', '#ffaccb'], ['#d0608f', '#ffc6d6']], gold: [['#d2672a', '#ffc65a'], ['#e0822f', '#ffd980']], green: [['#2c7d58', '#8dca62'], ['#3a8f5c', '#a8d86a']] }[kind];
        b.beam([0, -0.1, 0], [0.12, 1.3, 0.05], 0.2, ['#54334a', '#8a5a58'], { round: true, t2: 0.13, n: 6 }); b.beam([0.12, 1.25, 0.05], [-0.1, 2.5, 0], 0.13, '#8a5a58', { round: true, t2: 0.07, n: 6 }); b.beam([0.1, 1.5, 0], [0.85, 2.4, 0.3], 0.08, '#8a5a58', { round: true, t2: 0.04, n: 5 }); b.beam([0.05, 1.7, 0], [-0.8, 2.5, -0.3], 0.08, '#8a5a58', { round: true, t2: 0.04, n: 5 });
        for (const [i, [bx, by, bz, r]] of [[0, 3.2, 0, 1.25], [0.95, 2.75, 0.35, 0.9], [-0.95, 2.85, -0.3, 0.95], [0.1, 2.8, 0.95, 0.85], [-0.15, 2.9, -0.95, 0.85], [0.25, 4.0, 0.05, 0.8]].entries()) b.add(shape('ico', 1), { p: [bx, by, bz], r: [i, i * 2, 0], s: [r * 1.05, r * 0.82, r * 1.05], c: c[i % 2], d: 0.22, sway: 0.035, ph: x + i, j: 0.12 });
      }
    }, s);
    this.col.cyl('~trees', 0.24 * s, 3 * s, x, y, z, 6); this.shade.push([x, z, 1.9 * s, 0.42]); this.blocked.push([x, z, 0.5]);
  }
  _planting(b) {
    const R = this.R, T = [];
    const put = (kind, x, z, s) => { T.push([x, z]); this.tree(b, kind, x, z, s); };
    for (const [k, x, z, s] of [['pink', -17.4, 7.4, 1.25], ['gold', 16.6, 8.2, 1.2], ['green', 10.8, 21.2, 1.15], ['pink', -9.6, 21.6, 1.2], ['gold', -30.8, -10.6, 1.35], ['green', -28.2, -16.6, 1.2], ['pine', -23.4, -18.2, 1.3], ['pine', -26.5, -22.2, 1.15], ['pine', -21.0, -23.6, 1.5], ['pine', -20.4, -29.5, 1.2], ['pine', -19.2, -35.6, 1.45], ['pine', -7.2, -45.2, 0.95], ['pine', 5.8, -44.8, 1.3], ['pine', 12.6, -40.4, 1.5], ['pine', 14.6, -34.6, 1.25], ['gold', 8.6, -46.4, 0.8], ['pine', 21.3, -36.4, 1.35], ['pine', 31.8, -24.6, 1.4], ['gold', 33.6, -18.6, 1.1], ['pine', 33.3, 8.4, 1.3], ['pink', 30.2, 11.6, 1.3], ['green', 27.4, 16.4, 1.2], ['gold', 15.0, 27.4, 1.0], ['pine', 8.4, 28.4, 1.1], ['pine', -7.4, 28.8, 1.15], ['green', -33.4, 3.6, 1.3], ['pink', -33.2, 10.8, 1.1], ['pine', -34.0, -4.6, 1.2], ['pink', 31.5, -7.8 - 1.5, 1.0], ['green', -18.8, -14.6, 1.05]]) put(k, x, z, s);
    // bushes and rocks along the rim
    for (let i = 0; i < 74; i++) {
      const a = i / 74 * TAU + R() * 0.05, [x, z] = rimPoint(a, 1.5 + R() * 1.4); if ((Math.abs(x) < 3.4 && z > 24) || Math.hypot(x - 23, z - 23) < 4 || Math.hypot(x + 24, z - 23) < 4.5 || waterSdf(x, z) < 1 || T.some((t) => Math.hypot(t[0] - x, t[1] - z) < 1.3) || (x < -9 && x > -17 && z < -24)) continue;
      const s = 0.5 + R() * 0.45; if (R() < 0.3) { this.boulder(b, x, s * 0.25, z, s * 0.95, s * 0.7, s * 0.8, R() * 6); this.col.cyl('~trees', s * 0.7, s * 0.7, x, 0, z, 6); } else { const c = R() < 0.3 ? ['#c2487e', '#ff9ec2'] : R() < 0.4 ? ['#d9822f', '#ffd06b'] : ['#2f7a55', '#86c564']; for (let k = 0; k < 3; k++) b.ball(s * (0.75 + R() * 0.4), x + (R() - 0.5) * s * 1.5, s * 0.42, z + (R() - 0.5) * s * 1.5, c, { d: 0.25, sway: 0.015 }); }
      this.shade.push([x, z, s * 1.9, 0.4]); this.blocked.push([x, z, s]);
    }
    for (const [x, z] of [[-6.4, 20.6], [14.4, 11.4], [-15.0, 10.6], [17.6, 5.9], [-16.8, -4.8], [-15.6, 3.6], [13.4, -4.6 - 1.4], [6.6, 24], [-13.4, 19.4]]) for (let k = 0; k < 4; k++) b.ball(0.38 + R() * 0.25, x + (R() - 0.5) * 1.3, 0.25, z + (R() - 0.5) * 1.3, k % 2 ? ['#2f7a55', '#86c564'] : ['#c2487e', '#ff9ec2'], { d: 0.25, sway: 0.012 });
  }

  // ---------------------------------------------------------------- the world around: islands, peaks, balloons
  _far(b) {
    const R = rng(101);
    const isle = (x, y, z, s, o = {}) => this.at(x, y, z, R() * 6, () => {
      const n = 12, L = [[0, 1, '#6fa556'], [-0.12, 1.03, '#7d8a58'], [-0.5, 0.86, '#8a7391'], [-1.0, 0.55, '#67537c'], [-1.7, 0.2, '#463a64'], [-2.0, 0.02, '#352c55']], J = L.map(() => Array.from({ length: n }, () => 0.85 + R() * 0.3)), V = (l, i) => { const a = (i % n) / n * TAU, r = L[l][1] * J[Math.max(1, l)][i % n]; return [Math.sin(a) * r, L[l][0] + (l > 1 ? (J[l][i % n] - 1) * 0.5 : 0), Math.cos(a) * r]; };
      for (let i = 0; i < n; i++) b.face([[0, 0.05, 0], V(0, i), V(0, i + 1)], { c: '#7fb35e', j: 0.14 }); for (let l = 0; l < L.length - 1; l++) for (let i = 0; i < n; i++) b.face([V(l, i + 1), V(l, i), V(l + 1, i), V(l + 1, i + 1)], { c: [L[l][2], L[l + 1][2]], k: [0, 0, 1, 1], j: 0.14 });
      for (let i = 0; i < (o.trees ?? 6); i++) { const a = R() * TAU, r = R() * 0.7, t = 0.10 + R() * 0.09, c = [['#1f5a5e', '#57ab8b'], ['#c04c84', '#ffaccb'], ['#d2672a', '#ffc65a']][Math.floor(R() * 3)]; b.add(shape('cone', 6), { p: [Math.sin(a) * r, t * 1.3, Math.cos(a) * r], s: [t, t * 2.8, t], c }); }
      if (o.peak) { b.add(shape('cone', 7), { p: [-0.1, 0.55, 0.05], s: [0.62, 1.3, 0.56], c: ['#77648a', '#e8d2da'], d: 0.24, j: 0.12 }); b.add(shape('cone', 6), { p: [0.38, 0.3, 0.2], s: [0.4, 0.8, 0.38], c: ['#77648a', '#cdb6c6'], d: 0.24 }); }
      if (o.house) { b.box(0.2, 0.22, 0.2, 0.3, 0.12, 0.25, '#e6cdb4'); b.add(shape('cone', 4), { p: [0.3, 0.33, 0.25], r: [0, Math.PI / 4, 0], s: [0.2, 0.22, 0.2], c: CORAL }); b.box(0.05, 0.07, 0.21, 0.3, 0.12, 0.25, AMBER, { glow: 1.4 }); b.box(0.21, 0.07, 0.05, 0.3, 0.12, 0.25, AMBER, { glow: 1.4 }); this.dots.add(PK.halo, this.wp(0.3, 0.15, 0.25), AMBER, 0.45 * s); }
      if (o.tower) { b.cyl(0.07, 0.1, 0.9, -0.3, 0, 0.2, '#e6cdb4', { n: 7 }); b.cone(0.12, 0.22, -0.3, 0.9, 0.2, CORAL, { n: 7 }); b.cyl(0.075, 0.075, 0.07, -0.3, 0.78, 0.2, AMBER, { n: 7, glow: 1.6 }); this.dots.add(PK.halo, this.wp(-0.3, 0.8, 0.2), AMBER, 0.6 * s); }
      if (o.fall) this.at(0, 0, 0, 0, () => { const f = this.wp(0, 0, 0), a = Math.atan2(-f[0], -f[2]); this.M = matrix([f[0], f[1], f[2]], [0, a, 0], s); this.fall([[0.02, 0.7], [0, 0.98], [-0.25, 1.06], [-1.6, 1.12]], 0.3, { fade: 1, alpha: 0.42, n: 1, speed: 0.35, bulge: 0, flare: 0.4 }); });
    }, s);
    isle(-64, 6, -96, 17, { peak: true, trees: 8, house: true, fall: true }); isle(58, 16, -112, 14, { tower: true, trees: 7, fall: true }); isle(112, -4, -58, 20, { peak: true, trees: 9, fall: true }); isle(92, 10, 34, 11, { house: true, trees: 6 }); isle(-108, -2, -20, 18, { peak: true, trees: 8, fall: true }); isle(-86, 14, 52, 12, { tower: true, trees: 6, fall: true }); isle(34, -6, 108, 16, { trees: 9, house: true }); isle(-38, 9, 112, 10, { trees: 5, tower: true }); isle(-26, 24, -150, 12, { trees: 5, house: true, fall: true }); isle(18, 34, -205, 20, { peak: true, fall: true }); isle(150, 26, -140, 22, { peak: true }); isle(-165, 20, -120, 24, { peak: true });
    // small rocks nearby for depth
    for (let i = 0; i < 26; i++) { const a = R() * TAU, r = 52 + R() * 26, y = -12 + R() * 22, s = 0.7 + R() * 2.0; if (Math.abs(a - 2.4) < 0.75) continue; this.at(Math.sin(a) * r, y, -Math.cos(a) * r, R() * 6, () => { b.add(shape('cyl', 1, 0.15, 7), { p: [0, -0.7, 0], s: [1, 1.5, 1], c: ['#463a64', '#8a7391'], d: 0.2 }); b.add(shape('dome', 7, 2), { s: [1.02, 0.35, 1.02], c: '#6fa556', d: 0.1 }); if (i % 3 === 0) b.add(shape('cone', 6), { p: [0, 0.9, 0], s: [0.45, 1.5, 0.45], c: ['#1f5a5e', '#57ab8b'] }); }, s); }
    // snowy ranges on the horizon, above the clouds
    {
      const A = 176, rings = [[240, 0], [270, 0.42], [294, 0.86], [314, 1], [338, 0.7], [380, 0.1]], tau = (k) => Math.abs(((k % 1) + 1) % 1 * 2 - 1);
      const ridge = (a, q) => { const u = a / TAU; return 0.22 + 0.5 * Math.pow(1 - tau(u * 9 + 0.1 + q * 0.13), 1.5) * (0.55 + 0.45 * Math.sin(a * 3 + 1)) + 0.34 * (1 - tau(u * 23 + q * 0.31)) + 0.16 * (1 - tau(u * 53 + q * 0.7)); };
      const J = rings.map(() => Array.from({ length: A }, () => R())), V = (i, j) => { const k = ((i % A) + A) % A, a = (i + (J[j][k] - 0.5) * 0.9) / A * TAU, h = rings[j][1] * ridge(k / A * TAU, j) * 92 * (0.86 + J[j][k] * 0.28), r = rings[j][0] + (J[j][k] - 0.5) * 14; return [Math.sin(a) * r, -40 + h, -Math.cos(a) * r, h]; };
      const K = (v) => smooth(22, 74, v[3]);
      for (let j = 0; j < rings.length - 1; j++) for (let i = 0; i < A; i++) { const p = [V(i, j), V(i + 1, j), V(i + 1, j + 1), V(i, j + 1)], o = { c: ['#57488c', '#fff0ea'], j: 0.07 }, t = (a, b2, c) => b.face([a, b2, c].map((v) => v.slice(0, 3)), { ...o, k: [K(a), K(b2), K(c)] }); if ((i + j) % 2) { t(p[0], p[1], p[2]); t(p[0], p[2], p[3]); } else { t(p[0], p[1], p[3]); t(p[1], p[2], p[3]); } }
    }
    // hot-air balloons
    for (const [x, y, z, s, c1, c2] of [[-46, 22, -66, 1.0, CORAL, CREAM], [52, 28, -70, 0.9, TEAL, CREAM], [70, 20, 14, 1.1, '#ffc94d', '#b3435a'], [-66, 26, 22, 0.95, VIOLET, CREAM], [20, 30, 88, 1, CORAL, AMBER]]) this.at(x, y, z, x, () => {
      const sw = { sway: 1.6, ph: x * 0.1 }, n = 12, Q = [[0, 4.6], [1.9, 4.2], [3.0, 2.9], [3.3, 1.3], [2.7, -0.4], [1.5, -2.1], [0.75, -2.9]]; for (let i = 0; i < n; i++) for (let j = 0; j < Q.length - 1; j++) { const P = (u, v) => [Math.sin(u / n * TAU) * Q[v][0], Q[v][1], Math.cos(u / n * TAU) * Q[v][0]]; b.face([P(i, j), P(i, j + 1), P(i + 1, j + 1), P(i + 1, j)], { c: j === 2 ? AMBER : i % 2 ? c1 : c2, j: 0.05, glow: 0.12 + j * 0.05, ...sw }); }
      b.box(1.1, 0.8, 1.1, 0, -4.9, 0, WOOD2, sw); for (const [u, v] of [[-1, -1], [1, -1], [1, 1], [-1, 1]]) b.beam([u * 0.5, -4.5, v * 0.5], [u * 0.6, -2.9, v * 0.6], 0.04, IRON, sw); b.ball(0.3, 0, -3.3, 0, AMBER, { n: 0, glow: 1.8, ...sw }); this.dots.add(PK.halo, this.wp(0, -3.0, 0), WARM, 5);
    }, s);
  }

  // ---------------------------------------------------------------- turn the lists into meshes
  _assemble() {
    const G = this.group, b = this.b, prop = this.propMat = propMaterial();
    this.col.build(G); this.colliders = this.col.meshes;
    this._masks();
    this.meshes = {};
    for (const [k, B] of Object.entries(b)) { const m = B.finish(prop, { cast: !(k === 'pave' || k === 'far' || k === 'rock'), receive: k !== 'far' }); G.add(m); this.meshes[k] = m; }
    // star over the fountain
    this.star = this.starMesh.finish(prop, { cast: false }); this.star.position.set(0, 3.95, 0); G.add(this.star);
    // ground
    const gm = groundMaterial();
    const parts = this.groundPolys.map((p, i) => flat(p, i ? this.plateau : 0));
    for (const g of parts) { const m = new THREE.Mesh(g, gm); m.name = 'lobby_ground'; m.receiveShadow = true; G.add(m); }
    this._grass();
    const geo = (o) => { const g = new THREE.BufferGeometry(); for (const [k, [a, n]] of Object.entries(o)) g.setAttribute(k, new THREE.Float32BufferAttribute(a, n)); return g; };
    const add = (g, m, name, order = 0) => { const o = new THREE.Mesh(g, m); o.name = 'lobby_' + name; o.renderOrder = order; G.add(o); return o; };
    const pg = this.padGeo; const pads = add(geo({ position: [pg.pos, 3], normal: [pg.nor, 3], color: [pg.col, 3], aPad: [pg.pad, 3] }), padMaterial(), 'pads'); pads.receiveShadow = true;
    this.padState = new Uint8Array(256); this.padTex = new THREE.DataTexture(this.padState, 16, 16, THREE.RedFormat); this.padTex.needsUpdate = true; U.uPads.value = this.padTex;
    if (this.pads.length > 256) console.warn('[lobby] too many pads', this.pads.length);
    const w = this.water; add(geo({ position: [w.pos, 3], aShore: [w.shore, 1], aFlow: [w.flow, 2] }), waterMaterial(), 'water', 2);
    const f = this.falls; add(geo({ position: [f.pos, 3], uv: [f.uv, 2], aAcross: [f.across, 2], aK: [f.k, 3] }), fallMaterial(), 'falls', 3);
    const p = this.portalGeo; add(geo({ position: [p.pos, 3], uv: [p.uv, 2], aC1: [p.c1, 3], aC2: [p.c2, 3], aRim: [p.rim, 1] }), portalMaterial(), 'portalglow');
    // flames
    const inst = (base, attrs, n) => { const g = new THREE.InstancedBufferGeometry(); for (const [k, a] of Object.entries(base.attributes)) g.setAttribute(k, a); g.setIndex(base.index); for (const [k, [a, s]] of Object.entries(attrs)) g.setAttribute(k, new THREE.InstancedBufferAttribute(new Float32Array(a), s)); g.instanceCount = n; return g; };
    const q = new THREE.PlaneGeometry(1, 1); q.translate(0, 0.5, 0);
    add(inst(q, { iPos: [this.flames.flatMap((e) => [...e.p, e.size]), 4], iCol: [this.flames.flatMap((e, i) => [...e.c, (i * 0.37) % 1]), 4] }, this.flames.length), flameMaterial(), 'flames', 6).frustumCulled = false;
    this._signs(add);
    this._life(add, inst);
    // sparkles: ambient fireflies and dust all over the island
    const R = this.R; for (let i = 0; i < (IS_MOBILE ? 40 : 120); i++) { const a = R() * TAU, r = 14 + R() * 20; this.dots.add(PK.firefly, [Math.sin(a) * r, 0.7 + R() * 2.4, -Math.cos(a) * r], i % 4 ? '#ffe08a' : '#ffb0d0', 0.10 + R() * 0.06, 2.2); }
    for (let k = 0; k < 6; k++) for (let i = 0; i < (IS_MOBILE ? 50 : 110); i++) this.dots.add(PK.burst, [0, 0, 0], '#ffffff', 0.36 + R() * 0.2, 7.5, k);
    this.sparkles = this.dots.build(); G.add(this.sparkles);
    // four lamps that also light people (a fixed number: changing it would rebuild every shader)
    const L = (c, i, d, x, y, z) => { const l = new THREE.PointLight(c, i, d, 1.7); l.position.set(x, y, z); G.add(l); return l; };
    this.lights = { star: L('#ffc07a', 26, 17, 0, 4.4, 0), fire: L('#ff8a3a', 26, 14, -24.5, 1.3, -2), stage: L('#ff6bb0', 30, 16, ...this.stageLight), court: L('#a98bff', 26, 16, 19.5, 3.4, -22) };
    G.updateMatrixWorld(true);
    G.traverse((o) => { if (o.isMesh && o.name.startsWith('lobby_') && !this.movers.includes(o) && o !== this.star) o.matrixAutoUpdate = false; });
    // building data is no longer needed
    for (const k of ['falls', 'water', 'portalGeo', 'padGeo', 'signs', 'dirt', 'shade', 'blocked', 'flames', 'b', 'starMesh', 'dots', 'groundPolys', 'land', 'bed']) this[k] = null;
  }

  /** Two small canvases: where the ground is worn or shaded, and how much lantern light it gets. */
  _masks() {
    const S = 512, K = S / AREA, X = (v) => (v / AREA + 0.5) * S;
    const mk = () => { const c = document.createElement('canvas'); c.width = c.height = S; const g = c.getContext('2d', { willReadFrequently: true }); g.fillStyle = '#000'; g.fillRect(0, 0, S, S); g.globalCompositeOperation = 'lighter'; return [c, g]; };
    const tex = (c) => { const t = new THREE.CanvasTexture(c); t.flipY = false; t.colorSpace = THREE.NoColorSpace; t.generateMipmaps = false; t.minFilter = THREE.LinearFilter; return t; };
    const [mc, m] = mk(), [lc, l] = mk();
    m.lineCap = m.lineJoin = 'round';
    for (const d of this.dirt) for (const [e, a] of [[1.3, 60], [0.8, 60], [0.4, 70], [0.0, 80]]) {
      m.fillStyle = m.strokeStyle = `rgb(${a},0,0)`;
      if (d.disc) { m.beginPath(); m.arc(X(d.disc[0]), X(d.disc[1]), Math.max(0.1, d.disc[2] + e) * K, 0, TAU); m.fill(); }
      else { m.lineWidth = Math.max(0.2, d.w - 0.3 + e) * K; m.beginPath(); d.pts.forEach(([x, z], i) => (i ? m.lineTo(X(x), X(z)) : m.moveTo(X(x), X(z)))); m.stroke(); }
    }
    for (const [x, z, r, a] of this.shade) { const g = m.createRadialGradient(X(x), X(z), 0, X(x), X(z), r * K); g.addColorStop(0, `rgba(0,255,0,${a})`); g.addColorStop(0.5, `rgba(0,255,0,${a * 0.6})`); g.addColorStop(1, 'rgba(0,255,0,0)'); m.fillStyle = g; m.fillRect(X(x) - r * K, X(z) - r * K, r * K * 2, r * K * 2); }
    for (const e of this.lamps) {
      const h = Math.abs(e.p[1] > 7.9 ? e.p[1] - 8 : e.p[1]); if (h >= e.d) continue;
      const r = Math.sqrt(e.d * e.d - h * h), g = l.createRadialGradient(X(e.p[0]), X(e.p[2]), 0, X(e.p[0]), X(e.p[2]), r * K);
      for (let k = 0; k <= 8; k++) { const q = (k / 8 * r) ** 2 + h * h, f = 1 - q / (e.d * e.d), a = e.i * f * f / (0.7 + 0.35 * q) * (0.25 + 0.75 * h / Math.sqrt(q + 0.01)) / 2.6 * 1.5, v = e.lc.map((c) => Math.round(clamp(c * a, 0, 1) * 255)); g.addColorStop(k / 8, `rgb(${v})`); }
      l.fillStyle = g; l.beginPath(); l.arc(X(e.p[0]), X(e.p[2]), r * K, 0, TAU); l.fill();
    }
    U.uMask.value = tex(mc); U.uLight.value = tex(lc);
    const D = m.getImageData(0, 0, S, S).data; this._free = (x, z) => D[((X(z) | 0) * S + (X(x) | 0)) * 4] < 70;
  }

  _grass() {
    const R = rng(8), blade = [], col = [], one = (x, z, h, w, a, lean) => { const c = Math.cos(a) * w, s = Math.sin(a) * w; blade.push(x - c, 0, z - s, x + c, 0, z + s, x + Math.sin(a * 3) * lean, h, z + Math.cos(a * 3) * lean); col.push(1, 1, 1, 1, 1, 1, 1, 1, 1); };
    for (let i = 0; i < 6; i++) one((R() - 0.5) * 0.3, (R() - 0.5) * 0.3, 0.16 + R() * 0.2, 0.028, R() * 6, 0.1);
    const tuft = new THREE.BufferGeometry(); tuft.setAttribute('position', new THREE.Float32BufferAttribute(blade, 3)); tuft.setAttribute('color', new THREE.Float32BufferAttribute(col, 3)); tuft.setAttribute('normal', new THREE.Float32BufferAttribute(blade.map((_, i) => (i % 3 === 1 ? 1 : 0)), 3));
    // flower: two leaves and a five-sided bloom
    const fp = [], fc = []; const tri = (a, b, c, k) => { fp.push(...a, ...b, ...c); for (let i = 0; i < 3; i++) fc.push(k, k, k); };
    tri([-0.012, 0, 0], [0.012, 0, 0], [0, 0.27, 0], 0.2); tri([0, 0.02, 0], [0.1, 0.1, 0.02], [0.02, 0.07, 0.03], 0.2);
    for (let i = 0; i < 5; i++) { const a = i / 5 * TAU, c = (i + 0.5) / 5 * TAU, d = (i - 0.5) / 5 * TAU; tri([0, 0.265, 0], [Math.sin(d) * 0.05, 0.285, Math.cos(d) * 0.05], [Math.sin(a) * 0.085, 0.30, Math.cos(a) * 0.085], 1); tri([0, 0.265, 0], [Math.sin(a) * 0.085, 0.30, Math.cos(a) * 0.085], [Math.sin(c) * 0.05, 0.285, Math.cos(c) * 0.05], 1); }
    const fl = new THREE.BufferGeometry(); fl.setAttribute('position', new THREE.Float32BufferAttribute(fp, 3)); fl.setAttribute('color', new THREE.Float32BufferAttribute(fc, 3)); fl.setAttribute('normal', new THREE.Float32BufferAttribute(fp.map((_, i) => (i % 3 === 1 ? 1 : 0)), 3));
    const ok = (x, z) => landSdf(x, z) < -1.0 && waterSdf(x, z) > 0.45 && this._free(x, z) && !this.blocked.some(([a, b, r]) => (a - x) ** 2 + (b - z) ** 2 < r * r);
    const scatter = (geo, mat, n, name, pos, setup) => {
      const m = new THREE.InstancedMesh(geo, mat, n), o = new THREE.Object3D(); let i = 0, guard = 0;
      while (i < n && guard++ < n * 8) { const p = pos(); if (!p || !ok(p[0], p[1])) continue; o.position.set(p[0], 0, p[1]); o.rotation.y = R() * 6; o.scale.setScalar(p[2] || 0.8 + R() * 0.7); o.updateMatrix(); m.setMatrixAt(i, o.matrix); setup?.(m, i, p); i++; }
      m.count = i; m.name = 'lobby_' + name; m.receiveShadow = true; m.computeBoundingSphere(); this.group.add(m); return m;
    };
    const anywhere = () => { const a = R() * TAU, r = Math.sqrt(R()) * 46; return [Math.sin(a) * r, -Math.cos(a) * r]; };
    this.grass = scatter(tuft, tuftMaterial(false), IS_MOBILE ? 1800 : 5200, 'grass', anywhere);
    const beds = Array.from({ length: 46 }, () => [...anywhere(), Math.floor(R() * 5)]), fcs = ['#ff8fc0', '#ffd45a', '#c69bff', '#ffffff', '#ff7a59'].map((c) => new THREE.Color(c));
    scatter(fl, tuftMaterial(true), IS_MOBILE ? 260 : 620, 'flowers', () => { const q = beds[Math.floor(R() * beds.length)], a = R() * TAU, r = R() * 1.7; return [q[0] + Math.sin(a) * r, q[1] + Math.cos(a) * r, 0.9 + R() * 0.6, q[2]]; }, (m, i, p) => m.setColorAt(i, fcs[R() < 0.8 ? p[3] : Math.floor(R() * 5)]));
  }

  _signs(add) {
    const uniq = [...new Set(this.signs.map((s) => s.text + '|' + s.c))], ROW = 72, W = 1024, cv = document.createElement('canvas'); cv.width = W;
    const c = cv.getContext('2d'), font = '800 50px "Avenir Next", "Trebuchet MS", "Segoe UI", system-ui, sans-serif'; c.font = font;
    let x = 0, y = 0; const at = new Map(), spaced = (t) => t.split('').join('\u200a');
    for (const u of uniq) { const w = Math.ceil(c.measureText(spaced(u.split('|')[0])).width) + 24; if (x + w > W) { x = 0; y += ROW; } at.set(u, [x, y, w]); x += w; }
    const H = cv.height = THREE.MathUtils.ceilPowerOfTwo(y + ROW); c.font = font; c.textBaseline = 'middle'; c.textAlign = 'center';
    for (const u of uniq) { const [t, col] = u.split('|'), [px, py, w] = at.get(u); c.shadowColor = col; c.shadowBlur = 9; c.fillStyle = col; c.fillText(spaced(t), px + w / 2, py + ROW / 2 + 3); c.shadowBlur = 0; c.fillText(spaced(t), px + w / 2, py + ROW / 2 + 3); }
    const pos = [], uv = [], v = new THREE.Vector3();
    for (const s of this.signs) { const [px, py, w] = at.get(s.text + '|' + s.c), h = s.h * 1.35, hw = h * w / ROW / 2, hh = h / 2, U0 = px / W, U1 = (px + w) / W, V0 = 1 - (py + ROW) / H, V1 = 1 - py / H; for (const [a, b, p, q] of [[-hw, -hh, U0, V0], [hw, -hh, U1, V0], [hw, hh, U1, V1], [-hw, -hh, U0, V0], [hw, hh, U1, V1], [-hw, hh, U0, V1]]) { v.set(a, b, 0).applyMatrix4(s.m); pos.push(v.x, v.y, v.z); uv.push(p, q); } }
    const g = new THREE.BufferGeometry(); g.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3)); g.setAttribute('uv', new THREE.Float32BufferAttribute(uv, 2));
    const t = new THREE.CanvasTexture(cv); t.colorSpace = THREE.SRGBColorSpace; t.anisotropy = 4;
    add(g, new THREE.MeshBasicMaterial({ map: t, transparent: true, depthWrite: false }), 'signs', 1);
  }

  /** Things that move: stage beams, equalizer, propellers, sky whale, birds, sky lanterns, clouds. */
  _life(add, inst) {
    const G = this.group, R = rng(55), o = this._o = new THREE.Object3D();
    const cone = new THREE.CylinderGeometry(0.07, 0.95, 1, 20, 1, true); cone.translate(0, 0.5, 0); cone.scale(1, 1, 1); { const p = cone.attributes.position; for (let i = 0; i < p.count; i++) p.setY(i, 1 - p.getY(i)); cone.computeVertexNormals(); }
    this.beams = new THREE.InstancedMesh(cone, beamMaterial(), 6); this.beams.name = 'lobby_beams'; this.beams.frustumCulled = false; this.beams.renderOrder = 7; for (let i = 0; i < 6; i++) { this.beams.setMatrixAt(i, o.matrix); this.beams.setColorAt(i, new THREE.Color([PINK, CYAN, AMBER][i % 3])); } G.add(this.beams);
    const bar = new THREE.BoxGeometry(0.34, 1, 0.12); bar.translate(0, 0.5, 0); this.bars = new THREE.InstancedMesh(bar, new THREE.MeshBasicMaterial({ color: 0xffffff }), 17); this.bars.name = 'lobby_eq'; for (let i = 0; i < 17; i++) { this.bars.setMatrixAt(i, o.matrix); this.bars.setColorAt(i, new THREE.Color().setHSL((0.88 + Math.abs(i - 8) * 0.018) % 1, 0.95, 0.62)); } this.bars.frustumCulled = false; G.add(this.bars);
    // propellers
    const B = new Builder('prop', this); for (let i = 0; i < 4; i++) B.add(shape('box'), { m: matrix([0, 0, 0], [i * Math.PI / 2, 0, 0]), p: [0, 0.5, 0], r: [0, 0.5, 0], s: [0.05, 0.95, 0.24], c: '#ffc94d' }); B.ball(0.14, 0, 0, 0, '#b3435a', { n: 0 });
    const pm = B.finish(this.propMat); this.propellers = this.props.map((p) => { const m = new THREE.Mesh(pm.geometry, this.propMat); m.position.set(...p); m.name = 'lobby_propeller'; G.add(m); this.movers.push(m); return m; });
    // sky whale
    const w = new Builder('whale', this), N = 16, K = 12, prof = (t) => 1.9 * Math.pow(Math.sin(Math.PI * Math.pow(clamp(t * 0.96 + 0.035, 0, 1), 0.62)), 0.8) + 0.05, V = (i, k) => { const t = i / N, a = k / K * TAU, r = prof(t); return [Math.sin(a) * r * 1.05, Math.cos(a) * r * 0.86 + (t > 0.6 ? (t - 0.6) * 1.4 : 0), -6.2 + t * 13.4]; };
    for (let i = 0; i < N; i++) for (let k = 0; k < K; k++) { const q = Math.cos((k + 0.5) / K * TAU), under = q < -0.35; w.face([V(i, k), V(i, k + 1), V(i + 1, k + 1), V(i + 1, k)].reverse(), { c: under ? '#f7d9dc' : q > 0.6 ? '#3c69b0' : q > 0 ? '#4a7fc6' : '#6fa6de', glow: under ? 0.28 : 0.12, j: 0.05 }); }
    for (const s of [-1, 1]) {
      w.face([[s * 1.6, -0.6, -2.4], [s * 1.7, -0.7, -0.8], [s * 5.6, -1.2, 1.4], [s * 4.6, -1.0, -0.9]], { c: ['#3f6fb5', '#8fc0ee'], k: [0, 0, 1, 1], both: true, glow: 0.12 }); w.face([[0, 0.85, 6.6], [s * 0.4, 0.8, 7.4], [s * 3.1, 1.0, 9.0], [s * 1.6, 0.95, 7.0]], { c: ['#3f6fb5', '#8fc0ee'], k: [0, 0, 1, 1], both: true, glow: 0.12 });
      w.ball(0.13, s * 1.72, -0.1, -4.35, '#1a1430', { n: 1 }); w.ball(0.045, s * 1.83, -0.04, -4.42, '#ffffff', { n: 0, glow: 1 }); for (let i = 0; i < 9; i++) { const t = 0.16 + i * 0.075, r = prof(t); w.ball(0.1 + (i % 3) * 0.04, s * r * 0.98, 0.35 + Math.sin(i * 1.7) * 0.25 + (t > 0.6 ? (t - 0.6) * 1.4 : 0), -6.2 + t * 13.4, '#a8f3ff', { n: 0, glow: 1.6 }); }
    }
    w.face([[0, 1.6, 0.6], [0, 1.5, 2.2], [0, 2.7, 2.6]], { c: ['#3f6fb5', '#8fc0ee'], both: true });
    const wm = propMaterial(), prev = wm.onBeforeCompile; wm.onBeforeCompile = (s) => { prev(s); s.vertexShader = s.vertexShader.replace('if (aFx.y > 0.0) transformed += swayOff();', 'float tl = max(0.0, position.z + 1.0); transformed.y += sin(uTime * 1.15 - position.z * 0.22) * tl * tl * 0.018 + sin(uTime * 1.15 + 0.6) * max(0.0, abs(position.x) - 1.7) * 0.42;'); }; wm.customProgramCacheKey = () => 'lobby-whale';
    this.whale = w.finish(wm, { cast: false, receive: false }); this.whale.frustumCulled = false; this.whale.scale.setScalar(1.15); G.add(this.whale); this.movers.push(this.whale);
    // birds
    const bg = new THREE.BufferGeometry(); bg.setAttribute('position', new THREE.Float32BufferAttribute([0, 0, 0.22, 0, 0, -0.26, 0.9, 0, -0.12, 0, 0, 0.22, -0.9, 0, -0.12, 0, 0, -0.26, 0, 0.02, -0.2, 0.14, 0, -0.55, -0.14, 0, -0.55], 3));
    const nb = IS_MOBILE ? 14 : 30, bA = [], bB = []; for (let i = 0; i < nb; i++) { const f = i % 3, c = [[-8, 26, -30, 24], [30, 20, 24, 30], [-34, 30, 20, 22]][f]; bA.push(c[0], c[1] + (R() - 0.5) * 5, c[2], c[3] + (R() - 0.5) * 6); bB.push((f === 1 ? -1 : 1) * (0.16 + (f * 0.03)), i * 0.12 + f * 2 + R() * 0.12, 0.42 + R() * 0.16, 2.5); }
    add(inst(bg, { iA: [bA, 4], iB: [bB, 4] }, nb), birdMaterial(), 'birds').frustumCulled = false;
    // sky lanterns
    const lg = new THREE.CylinderGeometry(0.42, 0.30, 0.9, 7, 1), nl = IS_MOBILE ? 26 : 64, lA = [], lB = []; for (let i = 0; i < nl; i++) { const a = R() * TAU, r = i < nl * 0.4 ? 44 + R() * 20 : 70 + R() * 110; lA.push(Math.sin(a) * r, -16, -Math.cos(a) * r, R()); lB.push(0.55 + R() * 0.7, 1 + R() * 2.5, 0.8 + R() * 0.8); }
    add(inst(lg, { iA: [lA, 4], iB: [lB, 3] }, nl), skyLanternMaterial(), 'skylanterns').frustumCulled = false;
    // clouds: clusters of round puffs, drifting around the island, plus the soft floor below
    const puff = new THREE.IcosahedronGeometry(1, IS_MOBILE ? 1 : 2), cl = [], dr = []; { const p = puff.attributes.position; for (let i = 0; i < p.count; i++) if (p.getY(i) < -0.25) p.setY(i, -0.25 + (p.getY(i) + 0.25) * 0.25); puff.computeVertexNormals(); const n = puff.attributes.normal; for (let i = 0; i < p.count; i++) { const l = Math.hypot(p.getX(i), p.getY(i), p.getZ(i)) || 1; n.setXYZ(i, p.getX(i) / l, p.getY(i) / l, p.getZ(i) / l); } }
    const clusters = IS_MOBILE ? 14 : 30; for (let i = 0; i < clusters; i++) { const a = i / clusters * TAU * 2.62, low = i % 3 !== 0, r = low ? 60 + R() * 90 : 120 + R() * 120, y = low ? -17 + R() * 9 : 26 + R() * 34, s = low ? 5 + R() * 6 : 5 + R() * 5, n = 5 + Math.floor(R() * 4), sp = (0.004 + R() * 0.004) * (low ? 1 : 1.4), ph = R() * 6; for (let k = 0; k < n; k++) { const t = (k - (n - 1) / 2), q = 1 - Math.abs(t) / n * 1.25; const z = (R() - 0.5) * s * 0.9, m = s * q * (0.72 + R() * 0.5); cl.push(matrix([Math.sin(a) * r + Math.cos(a) * t * s * 0.78 + Math.sin(a) * z, y + (1 - Math.abs(t) / n * 2) * s * 0.18 * R(), -Math.cos(a) * r + Math.sin(a) * t * s * 0.78 - Math.cos(a) * z], [0, R() * 6, 0], [m * 1.12, m * 0.82, m])); dr.push(sp, ph, 0); } }
    puff.setAttribute('iDrift', new THREE.InstancedBufferAttribute(new Float32Array(dr), 3)); const ci = new THREE.InstancedMesh(puff, cloudMaterial(), cl.length); cl.forEach((m, i) => ci.setMatrixAt(i, m)); ci.name = 'lobby_clouds'; ci.frustumCulled = false; G.add(ci);
    const sea = new THREE.CircleGeometry(460, 48); sea.rotateX(-Math.PI / 2); sea.translate(0, -27, 0); add(sea, seaMaterial(), 'cloudsea', -1);
  }

  // ---------------------------------------------------------------- every frame
  update(dt, camera, players) {
    const t = this.time += dt; U.uTime.value = t;
    // footsteps: tiles fade in fast and out slowly
    const S = this.padState; let dirty = false, launch = false;
    for (let i = 0; i < this.pads.length; i++) {
      const p = this.pads[i]; let on = 0;
      for (const q of players) { const a = q.p; if (Math.abs(a[1] - p.y) < 0.7 && (a[0] - p.x) ** 2 + (a[2] - p.z) ** 2 < p.r * p.r) { on = 1; break; } }
      if (on || p.s > 0) { p.s = clamp(p.s + (on ? dt * 9 : -dt * 0.9), 0, 1); const v = Math.round(p.s * 255); if (S[i] !== v) { S[i] = v; dirty = true; } }
      if (on && (i === this.fireworkPad || i === this.fireworkPad2)) launch = i === this.fireworkPad ? [0, 30, -20] : [16, 24, 34];
    }
    if (dirty) this.padTex.needsUpdate = true;
    this.burstWait -= dt; if (launch && this.burstWait <= 0) { this.burstWait = 0.55; this.firework(launch); }

    this.star.rotation.y = t * 0.5; this.star.position.y = 3.95 + Math.sin(t * 0.9) * 0.16;
    const L = this.lights; L.fire.intensity = 24 + Math.sin(t * 11) * 2.2 + Math.sin(t * 17.3) * 2.2 + Math.sin(t * 5.1) * 2; L.star.intensity = 25 + Math.sin(t * 0.9) * 2;
    const beat = Math.pow(0.5 + 0.5 * Math.sin(t * 3.8), 3); L.stage.color.setHSL(0.86 + 0.14 * Math.sin(t * 0.31), 0.9, 0.66); L.stage.intensity = 18 + beat * 16;
    for (const p of this.propellers) p.rotation.x = t * 3.1;
    const near = !camera || camera.position.distanceToSquared(_stage) < 90 * 90;
    if (near) {
      const o = this._o;
      for (let i = 0; i < 6; i++) { const h = this.heads[i], a = Math.sin(t * 0.8 + i * 1.1) * 0.55 + (i - 2.5) * 0.06, e = 0.75 + Math.sin(t * 0.6 + i * 0.8) * 0.45, up = i % 2; o.position.set(h[0], h[1], h[2]); o.rotation.set(0, 0, 0); _d.set(-Math.sin(e), up ? 0.75 : -Math.cos(e), Math.sin(a)).normalize(); o.quaternion.setFromUnitVectors(_y, _d); o.scale.set(up ? 1.5 : 1.0, up ? 17 : 8.5, up ? 1.5 : 1.0); o.updateMatrix(); this.beams.setMatrixAt(i, o.matrix); }
      this.beams.instanceMatrix.needsUpdate = true;
      for (let i = 0; i < 17; i++) { const k = Math.abs(i - 8) / 8, h = 0.25 + (1 - k * 0.6) * (0.55 + 0.45 * Math.sin(t * (4.1 + (i * 7 % 5) * 0.7) + i * 1.9)) * (0.7 + beat * 0.9); _m.makeScale(1, h, 1).setPosition(-3.6 + i * 0.45, 0.93, -2.05); _m.premultiply(this.eq); this.bars.setMatrixAt(i, _m); }
      this.bars.instanceMatrix.needsUpdate = true;
    }
    // the whale swims a wide, lazy circle
    const a = t * 0.045 + 5.6, r = 58, y = 17 + Math.sin(t * 0.11) * 4, w = this.whale; w.position.set(Math.sin(a) * r, y, -Math.cos(a) * r - 6); w.rotation.set(Math.cos(t * 0.11) * 0.06, -a - Math.PI / 2, Math.sin(t * 0.2) * 0.07 - 0.12, 'YXZ');
  }
  firework(at) {
    const i = this.burstNext++ % 6, v = U.uBurst.value[i]; v.set(at[0] + (Math.random() - 0.5) * 20, at[1] + (Math.random() - 0.5) * 9, at[2] + (Math.random() - 0.5) * 14, this.time);
    U.uBurstCol.value[i].set(['#ff6bb0', '#ffc94d', '#6fe3ff', '#a77bff', '#8dff9a', '#ff7a59'][Math.floor(Math.random() * 6)]);
  }
}
const _d = new THREE.Vector3(), _y = new THREE.Vector3(0, 1, 0), _m = new THREE.Matrix4(), _stage = new THREE.Vector3(24, 2, -1);
