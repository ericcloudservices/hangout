// mgfigures.js — animated enemies and NPCs for minigames (shape 'humanoid').
// One figure = one skinned mesh (one draw call) with vertex colors and a small procedural skeleton. Geometry is cached per
// look, all figures share one material, and every pose is computed: feet are planted with inverse kinematics, so they do
// not slide, and any pose blends into any other. Interface: docs/dev/SPEC-ROUND3.md, "Figures module interface".
import * as THREE from 'three';
import { mergeItems } from './mgfx.js';

export const POSES = new Set(['idle', 'walk', 'windup', 'attack', 'block', 'aim', 'hurt', 'dead', 'crawl', 'climb', 'cast', 'roar', 'charge', 'stagger', 'kneel', 'sweep', 'fly', 'breathe']);
export const WEAPONS = new Set(['none', 'sword', 'greatsword', 'axe', 'mace', 'spear', 'dagger', 'scythe', 'staff', 'bow']);
export const BODIES = new Set(['human', 'zombie', 'skeleton', 'beast', 'dragon']);

const PI = Math.PI, TAU = PI * 2;
const sin = Math.sin, cos = Math.cos, abs = Math.abs, min = Math.min, max = Math.max;
const clamp = (v, a, b) => max(a, min(b, v));
const mixn = (a, b, k) => a + (b - a) * k;
const ss = (a, b, v) => { const k = clamp((v - a) / (b - a), 0, 1); return k * k * (3 - 2 * k); };     // smooth step
const acc = (a, b, v) => { const k = clamp((v - a) / (b - a), 0, 1); return k * k; };                   // speeds up
const whip = (a, b, v) => clamp((v - a) / (b - a), 0, 1) ** 1.6;                                        // speeds up, for strikes
const dec = (a, b, v) => { const k = clamp((v - a) / (b - a), 0, 1); return 1 - (1 - k) * (1 - k); };   // slows down

// ------------------------------------------------------------------ colors and surfaces
const _col = new THREE.Color();
const C = (hex) => { if (Array.isArray(hex)) return hex; _col.set(hex); return [_col.r, _col.g, _col.b]; };
const mul = (c, k) => { c = C(c); return [c[0] * k, c[1] * k, c[2] * k]; };
const mixc = (a, b, k) => { a = C(a); b = C(b); return [mixn(a[0], b[0], k), mixn(a[1], b[1], k), mixn(a[2], b[2], k)]; };
/** Very dark colors are lifted a little: pure black hides all the shape. */
const lift = (c) => { c = C(c); const l = c[0] * 0.3 + c[1] * 0.6 + c[2] * 0.1, a = max(0, 0.055 - l) * 0.8; return [c[0] * 1.08 + a, c[1] * 1.08 + a, c[2] * 1.08 + a * 1.1]; };
const M = { cloth: [0.92, 0, 0], skin: [0.68, 0, 0], leather: [0.6, 0.05, 0], metal: [0.34, 0.5, 0], gold: [0.3, 0.5, 0.06], bone: [0.6, 0, 0], wet: [0.3, 0.05, 0], glow: [1, 0, 1], glass: [0.15, 0.1, 0.35] };
const LEATHER = '#5a3a22', DARK = '#241f1b', GOLD = '#e0a92a', BONE = '#d9cfb2', BLOOD = '#6b0c0c', WOOD = '#6e4a2a';

/** The shared material: roughness, metalness and glow come from a vertex attribute, so a whole figure is one draw call. */
function makeMaterial(flash) {
  const m = new THREE.MeshStandardMaterial({ vertexColors: true, roughness: 1, metalness: 0 });
  m.name = 'mgfigure';
  m.onBeforeCompile = (s) => {
    s.uniforms.uFlash = { value: flash };
    s.vertexShader = s.vertexShader.replace('#include <common>', '#include <common>\nattribute vec3 surf; varying vec3 vSurf;').replace('#include <begin_vertex>', '#include <begin_vertex>\nvSurf = surf;');
    s.fragmentShader = s.fragmentShader.replace('#include <common>', '#include <common>\nvarying vec3 vSurf; uniform float uFlash;')
      .replace('#include <roughnessmap_fragment>', 'float roughnessFactor = vSurf.x;')
      .replace('#include <metalnessmap_fragment>', 'float metalnessFactor = vSurf.y;')
      .replace('#include <emissivemap_fragment>', 'totalEmissiveRadiance += vColor.rgb * vSurf.z * 1.9;')
      // a faint rim keeps figures readable against dark scenery; flash = hit feedback
      .replace('#include <opaque_fragment>', `float rim = pow(1.0 - clamp(dot(normalize(vViewPosition), normal), 0.0, 1.0), 3.0);
outgoingLight += (vColor.rgb * 0.5 + 0.03) * rim * 0.45;
if (vSurf.y > 0.2) {   // metal mirrors a simple sky, so blades and armor shine without an environment map
  vec3 wr = inverseTransformDirection(reflect(-normalize(vViewPosition), normal), viewMatrix);
  outgoingLight += vColor.rgb * irradiance * vSurf.y * (0.12 + 0.5 * smoothstep(-0.2, 0.7, wr.y) + 0.45 * smoothstep(0.22, 0.0, abs(wr.y - 0.1)));
}
outgoingLight = mix(outgoingLight, vec3(1.25, 1.2, 1.12), uFlash);
#include <opaque_fragment>`);
  };
  m.customProgramCacheKey = () => 'mgfigure2';
  return m;
}
let MATS = null;
const materials = () => MATS || (MATS = [makeMaterial(0), makeMaterial(0.85), makeMaterial(0.4)]);

// ------------------------------------------------------------------ geometry builder (skinned, vertex-colored)
const _v = new THREE.Vector3(), _v2 = new THREE.Vector3(), _v3 = new THREE.Vector3(), _v4 = new THREE.Vector3();
const _q = new THREE.Quaternion(), _q2 = new THREE.Quaternion(), _q3 = new THREE.Quaternion(), _e = new THREE.Euler();
const _m = new THREE.Matrix4(), _m2 = new THREE.Matrix4(), _one = new THREE.Vector3(1, 1, 1);

class Geo {
  constructor() { this.pos = []; this.nor = []; this.col = []; this.srf = []; this.si = []; this.sw = []; this.idx = []; this.tag = []; this.mat = new THREE.Matrix4(); this.flip = false; this.n = 0; this.b = [0, 1]; this.curTag = 0; this.nm = new THREE.Matrix3(); this.reset(); }
  reset() { this.mat.identity(); this.flip = false; this.nm.identity(); return this; }
  /** Local frame for the next shapes. sx = -1 mirrors to the other side. */
  at(x = 0, y = 0, z = 0, rx = 0, ry = 0, rz = 0, sx = 1, sy = 1, sz = 1) {
    this.mat.compose(_v.set(x, y, z), _q.setFromEuler(_e.set(rx, ry, rz, 'YXZ')), _v2.set(sx, sy, sz));
    this.flip = sx * sy * sz < 0; this.nm.getNormalMatrix(this.mat); return this;
  }
  bone(...b) { this.b = b; return this; }
  vert(x, y, z, nx, ny, nz, c, m, b) {
    _v.set(x, y, z).applyMatrix4(this.mat); this.pos.push(_v.x, _v.y, _v.z);
    _v.set(nx, ny, nz).applyMatrix3(this.nm).normalize(); this.nor.push(_v.x, _v.y, _v.z);
    this.col.push(c[0], c[1], c[2]); this.srf.push(m[0], m[1], m[2]);
    b = typeof b === 'function' ? b(this.pos[this.n * 3], this.pos[this.n * 3 + 1], this.pos[this.n * 3 + 2]) : b || this.b;
    let tot = 0; for (let i = 1; i < b.length; i += 2) tot += b[i];
    for (let i = 0; i < 4; i++) { this.si.push(b[i * 2] ?? 0); this.sw.push(b[i * 2 + 1] !== undefined ? b[i * 2 + 1] / tot : 0); }
    this.tag.push(this.curTag);
    return this.n++;
  }
  tri(a, b, c) { if (this.flip) this.idx.push(a, c, b); else this.idx.push(a, b, c); }
  /** Rows of points (each row closed) -> smooth surface. rows[i] = {p:[[x,y,z]..], b, c}. */
  skin(rows, o) {
    if (!o.cs) {   // two colors meet in a crisp line, half way between the rows
      const out = [];
      rows.forEach((r, i) => {
        out.push(r); const q = rows[i + 1]; if (!q || r.cf || q.cf || !(r.c || q.c)) return;
        const a = C(r.c || o.c), b = C(q.c || o.c); if (abs(a[0] - b[0]) + abs(a[1] - b[1]) + abs(a[2] - b[2]) < 0.05) return;
        const ba = r.b || o.b, bb = q.b || o.b, bw = ba === bb || typeof ba === 'function' || typeof bb === 'function' || !ba || !bb ? ba : [...ba, ...bb], p = r.p.map((v, j) => v.map((k, n) => (k + q.p[j][n]) / 2));
        out.push({ p, b: bw, c: a, m: r.m }, { p, b: bw, c: b, m: q.m });
      });
      rows = out;
    }
    const n = rows[0].p.length, R = rows.length, c = C(o.c || '#888888'), m = o.m || M.cloth;
    // orientation: outward = away from each row's center
    const ctr = rows.map((r) => { const s = [0, 0, 0]; for (const p of r.p) { s[0] += p[0] / n; s[1] += p[1] / n; s[2] += p[2] / n; } return s; });
    const N = rows.map(() => Array.from({ length: n }, () => [0, 0, 0]));
    const faces = []; let sign = 0;
    for (let i = 0; i < R - 1; i++) for (let j = 0; j < n; j++) {
      const k = (j + 1) % n, A = rows[i].p[j], B = rows[i].p[k], D = rows[i + 1].p[j], E = rows[i + 1].p[k];
      const u = [E[0] - A[0], E[1] - A[1], E[2] - A[2]], v = [D[0] - B[0], D[1] - B[1], D[2] - B[2]];
      const f = [u[1] * v[2] - u[2] * v[1], u[2] * v[0] - u[0] * v[2], u[0] * v[1] - u[1] * v[0]];
      const cx = (ctr[i][0] + ctr[i + 1][0]) / 2, cy = (ctr[i][1] + ctr[i + 1][1]) / 2, cz = (ctr[i][2] + ctr[i + 1][2]) / 2;
      sign += f[0] * ((A[0] + E[0]) / 2 - cx) + f[1] * ((A[1] + E[1]) / 2 - cy) + f[2] * ((A[2] + E[2]) / 2 - cz);
      for (const [r, q] of [[i, j], [i, k], [i + 1, j], [i + 1, k]]) { const t = N[r][q]; t[0] += f[0]; t[1] += f[1]; t[2] += f[2]; }
      faces.push([i, j, k, f]);
    }
    if (o.out) { sign = 0; for (const [, , , f] of faces) sign += f[0] * o.out[0] + f[1] * o.out[1] + f[2] * o.out[2]; }     // flat pieces say which way they face
    const s = sign < 0 ? -1 : 1;
    const colOf = (i, j) => { const r = rows[i]; return r.cf ? r.cf(j / n * TAU) : r.c || c; };
    if (o.facet) {
      for (const [i, j, k, f] of faces) {
        const ids = [[i, j], [i, k], [i + 1, k], [i + 1, j]].map(([r, q]) => { const p = rows[r].p[q]; return this.vert(p[0], p[1], p[2], f[0] * s, f[1] * s, f[2] * s, colOf(r, q), rows[r].m || m, rows[r].b || o.b); });
        if (s > 0) { this.tri(ids[0], ids[1], ids[2]); this.tri(ids[0], ids[2], ids[3]); } else { this.tri(ids[0], ids[2], ids[1]); this.tri(ids[0], ids[3], ids[2]); }
      }
    } else {
      const base = this.n;
      for (let i = 0; i < R; i++) for (let j = 0; j < n; j++) { const p = rows[i].p[j], q = N[i][j]; this.vert(p[0], p[1], p[2], q[0] * s, q[1] * s, q[2] * s, colOf(i, j), rows[i].m || m, rows[i].b || o.b); }
      for (const [i, j, k] of faces) {
        const a = base + i * n + j, b = base + i * n + k, d = base + (i + 1) * n + j, e = base + (i + 1) * n + k;
        if (s > 0) { this.tri(a, b, e); this.tri(a, e, d); } else { this.tri(a, e, b); this.tri(a, d, e); }
      }
    }
    const cap = o.cap ?? 3;
    for (const [bit, i, j] of [[1, 0, 1], [2, R - 1, R - 2]]) {
      if (!(cap & bit) || R < 2) continue;
      const a = ctr[i], d = [a[0] - ctr[j][0], a[1] - ctr[j][1], a[2] - ctr[j][2]], r = rows[i], cc = o.capC ? C(o.capC) : r.c || c;
      const mid = this.vert(a[0], a[1], a[2], d[0], d[1], d[2], cc, r.m || m, r.b || o.b), st = this.n;
      for (const p of r.p) this.vert(p[0], p[1], p[2], d[0], d[1], d[2], cc, r.m || m, r.b || o.b);
      const out = (bit === 1) === (s > 0);
      for (let q = 0; q < n; q++) { const k = (q + 1) % n; if (out) this.tri(mid, st + k, st + q); else this.tri(mid, st + q, st + k); }
    }
    return this;
  }
  /** Horizontal rings: [y, rx, front, back?, {x,z,b,c}?] (super-ellipse exponent e: 2 round, 4 boxy). */
  loft(rings, o = {}) {
    const n = o.n || 10, e = 2 / (o.e || 2);
    return this.skin(rings.map((r) => {
      const [y, rx, f, bk = f, x = {}] = r, p = [];
      for (let j = 0; j < n; j++) {
        const a = (j + (o.off || 0)) / n * TAU, ca = cos(a), sa = sin(a);
        p.push([(x.x || 0) + Math.sign(ca) * abs(ca) ** e * rx, y + (x.tilt || 0) * sa + (x.zig && j % 2 ? x.zig : 0), (x.z || 0) + Math.sign(sa) * abs(sa) ** e * (sa < 0 ? f : bk)]);
      }
      return { p, b: x.b, c: x.c && C(x.c), cf: x.cf, m: x.m };
    }), o);
  }
  /** Tube along a path; radii per point: number or [across, thick]. */
  tube(pts, radii, o = {}) {
    const n = o.n || 7, up = new THREE.Vector3(...(o.up || [0, 0, 1])), t = new THREE.Vector3(), u = new THREE.Vector3(), w = new THREE.Vector3();
    const rows = pts.map((p, i) => {
      const a = pts[max(0, i - 1)], b = pts[min(pts.length - 1, i + 1)];
      t.set(b[0] - a[0], b[1] - a[1], b[2] - a[2]).normalize();
      if (abs(t.dot(up)) > 0.98) up.set(t.z, t.x, t.y);
      u.crossVectors(up, t).normalize(); w.crossVectors(t, u); up.copy(w);
      const r = Array.isArray(radii) ? radii[i] : radii, ra = Array.isArray(r) ? r[0] : r, rb = Array.isArray(r) ? r[1] : r, q = [];
      for (let j = 0; j < n; j++) { const an = j / n * TAU, x = cos(an) * ra, y = sin(an) * rb; q.push([p[0] + u.x * x + w.x * y, p[1] + u.y * x + w.y * y, p[2] + u.z * x + w.z * y]); }
      return { p: q, b: o.bs ? o.bs[i] : undefined, c: o.cs ? C(o.cs[i]) : undefined };
    });
    return this.skin(rows, o);
  }
  ell(x, y, z, rx, ry, rz, o = {}) {
    const k = o.k || 5, rings = [];
    for (let i = 0; i <= k; i++) { const a = -PI / 2 + PI * i / k, s = max(0.02, cos(a)); rings.push([y + sin(a) * ry, rx * s, rz * s, rz * s, { x, z }]); }
    return this.loft(rings, { n: 8, cap: 0, ...o });
  }
  /** Tapered box with hard edges. size = [w,h,d] at the bottom, top = [w,d] factors at the top. */
  box(x, y, z, w, h, d, o = {}) {
    const [tw, td] = o.top || [1, 1], sh = o.shift || [0, 0], c = C(o.c || '#888888'), m = o.m || M.cloth;
    const P = [[-w / 2, -h / 2, -d / 2], [w / 2, -h / 2, -d / 2], [w / 2, -h / 2, d / 2], [-w / 2, -h / 2, d / 2], [-w / 2 * tw + sh[0], h / 2, -d / 2 * td + sh[1]], [w / 2 * tw + sh[0], h / 2, -d / 2 * td + sh[1]], [w / 2 * tw + sh[0], h / 2, d / 2 * td + sh[1]], [-w / 2 * tw + sh[0], h / 2, d / 2 * td + sh[1]]];
    let q = null; if (o.rot) q = new THREE.Quaternion().setFromEuler(new THREE.Euler(...o.rot, 'YXZ'));
    const pp = P.map((p) => { const v = new THREE.Vector3(...p); if (q) v.applyQuaternion(q); return [v.x + x, v.y + y, v.z + z]; });
    for (const f of [[0, 1, 2, 3], [4, 7, 6, 5], [0, 4, 5, 1], [1, 5, 6, 2], [2, 6, 7, 3], [3, 7, 4, 0]]) {
      const [a, b, e] = [pp[f[0]], pp[f[1]], pp[f[2]]];
      const u = [b[0] - a[0], b[1] - a[1], b[2] - a[2]], v = [e[0] - a[0], e[1] - a[1], e[2] - a[2]];
      const nn = [u[1] * v[2] - u[2] * v[1], u[2] * v[0] - u[0] * v[2], u[0] * v[1] - u[1] * v[0]];
      const i = f.map((k) => this.vert(pp[k][0], pp[k][1], pp[k][2], nn[0], nn[1], nn[2], c, m, o.b));
      this.tri(i[0], i[1], i[2]); this.tri(i[0], i[2], i[3]);
    }
    return this;
  }
  /** Two-sided sheet from fn(u,v) (0..1) -> [x,y,z]. */
  sheet(nu, nv, fn, o = {}) {
    const m = o.m || M.cloth, c = C(o.c || '#888888');
    // us / vs: extra rows where the color changes, so borders are crisp instead of blended
    const lines = (n, cuts) => { let a = Array.from({ length: n + 1 }, (_, i) => i / n); for (const c of cuts || []) { a = a.filter((q) => abs(q - c) > 0.028 || q === 0 || q === 1); a.push(c - 1e-4, c + 1e-4); } return a.sort((x, y) => x - y); };
    const US = lines(nu, o.us), VS = lines(nv, o.vs); nu = US.length - 1; nv = VS.length - 1;
    const P = []; for (let j = 0; j <= nv; j++) for (let i = 0; i <= nu; i++) P.push(fn(US[i], VS[j]));
    const N = P.map(() => [0, 0, 0]), W = nu + 1, F = [];
    for (let j = 0; j < nv; j++) for (let i = 0; i < nu; i++) {
      const a = j * W + i, b = a + 1, d = a + W, e = d + 1, u = P[e].map((q, k) => q - P[a][k]), v = P[d].map((q, k) => q - P[b][k]);
      const f = [u[1] * v[2] - u[2] * v[1], u[2] * v[0] - u[0] * v[2], u[0] * v[1] - u[1] * v[0]];
      for (const k of [a, b, d, e]) { N[k][0] += f[0]; N[k][1] += f[1]; N[k][2] += f[2]; }
      F.push([a, b, e, d]);
    }
    for (const s of [1, -1]) {
      const base = this.n;
      P.forEach((p, k) => { const u = US[k % W], v = VS[k / W | 0], t = (o.th || 0) * s / 2, l = Math.hypot(...N[k]) || 1; this.vert(p[0] + N[k][0] / l * t, p[1] + N[k][1] / l * t, p[2] + N[k][2] / l * t, N[k][0] * s, N[k][1] * s, N[k][2] * s, o.cf ? C(o.cf(u, v, s)) : c, m, o.bf ? o.bf(u, v) : o.b); });
      for (const [a, b, e, d] of F) { if (s > 0) { this.tri(base + a, base + b, base + e); this.tri(base + a, base + e, base + d); } else { this.tri(base + a, base + e, base + b); this.tri(base + a, base + d, base + e); } }
    }
    return this;
  }
  /** Plain mgfx items (box, cylinder, cone...), merged with the same function the rest of the game uses. */
  items(list, b) {
    for (const { geometry: g, material: mt } of mergeItems(list)) {
      const P = g.attributes.position, N = g.attributes.normal, K = g.attributes.color, base = this.n, I = g.index;
      const m = mt.isMeshBasicMaterial ? M.glow : [mt.roughness, mt.metalness, 0];
      for (let i = 0; i < P.count; i++) this.vert(P.getX(i), P.getY(i), P.getZ(i), N.getX(i), N.getY(i), N.getZ(i), [K.getX(i), K.getY(i), K.getZ(i)], m, b);
      for (let i = 0; i < I.count; i += 3) this.tri(base + I.getX(i), base + I.getX(i + 1), base + I.getX(i + 2));
      g.dispose();
    }
    return this;
  }
  build() {
    const g = new THREE.BufferGeometry(), A = (name, arr, n, norm) => g.setAttribute(name, new THREE.BufferAttribute(arr, n, norm));
    A('position', new Float32Array(this.pos), 3);
    A('normal', new Int8Array(this.nor.length / 3 * 4).map((_, i) => (i % 4 === 3 ? 0 : Math.round(this.nor[(i >> 2) * 3 + i % 4] * 127))), 4, true);
    A('color', new Float32Array(this.col), 3);
    A('surf', new Uint8Array(this.n * 4).map((_, i) => (i % 4 === 3 ? 0 : Math.round(clamp(this.srf[(i >> 2) * 3 + i % 4], 0, 1) * 255))), 4, true);
    A('skinIndex', new Uint8Array(this.si), 4);
    A('skinWeight', new Float32Array(this.sw), 4);
    g.setIndex(this.n > 65535 ? new THREE.Uint32BufferAttribute(this.idx, 1) : new THREE.Uint16BufferAttribute(this.idx, 1));
    g.userData.tag = Uint8Array.from(this.tag);
    return g;
  }
}
// vertex tags: which vertices count when a dead body is laid on the ground
const TAG = { body: 0, soft: 1, weapon: 2 };

// ------------------------------------------------------------------ rig description
class Rig {
  constructor() { this.names = []; this.parent = []; this.pos = []; this.i = {}; }
  add(name, parent, x, y, z) { this.i[name] = this.names.length; this.names.push(name); this.parent.push(parent == null ? -1 : this.i[parent]); this.pos.push([x, y, z]); return this; }
  finish() { this.inv = this.pos.map((p) => new THREE.Matrix4().makeTranslation(-p[0], -p[1], -p[2])); return this; }
  create() {
    const list = this.names.map((n, i) => { const b = new THREE.Bone(); b.name = n; const p = this.pos[i], q = this.parent[i] >= 0 ? this.pos[this.parent[i]] : [0, 0, 0]; b.position.set(p[0] - q[0], p[1] - q[1], p[2] - q[2]); return b; });
    const map = {};
    list.forEach((b, i) => { if (this.parent[i] >= 0) list[this.parent[i]].add(b); map[this.names[i]] = b; });
    return { list, map, skeleton: new THREE.Skeleton(list, this.inv) };
  }
}

// ------------------------------------------------------------------ gear
const hash = (s) => { let h = 2166136261; for (let i = 0; i < s.length; i++) { h ^= s.charCodeAt(i); h = Math.imul(h, 16777619); } h ^= h >>> 13; h = Math.imul(h, 0x5bd1e995); return (h ^ h >>> 15) >>> 0; };
const HEX = /^#([0-9a-f]{3}|[0-9a-f]{6})$/i;
const hex = (c, d) => (typeof c === 'string' && HEX.test(c.trim()) ? c.trim().toLowerCase() : d);
function cleanGear(color, gear, seed) {
  const g = gear && typeof gear === 'object' ? gear : {};
  const body = BODIES.has(g.body) ? g.body : 'human';
  const s = {
    body, color: hex(color, '#8b2f2f'), bulk: Number.isFinite(g.bulk) ? clamp(g.bulk, 0.6, 2) : 1, fat: !!g.fat, armor: !!g.armor, ragged: !!g.ragged, spikes: !!g.spikes, horns: !!g.horns, hunch: !!g.hunch,
    weapon: WEAPONS.has(g.weapon) ? g.weapon : 'none', shield: !!g.shield && g.weapon !== 'bow',
    helmet: ['full', 'horned', 'hood'].includes(g.helmet) ? g.helmet : g.helmet ? 'open' : '', crown: !!g.crown,
    cape: g.cape ? hex(g.cape, '#7a1d1d') : null, wings: g.wings ? hex(g.wings, '#5a1a1a') : null,
    skin: hex(g.skin, body === 'zombie' ? '#86a06b' : body === 'skeleton' ? BONE : body === 'beast' ? null : '#e2b48c'),
    metal: hex(g.metal, '#a3acb8'), shieldColor: hex(g.shieldColor, null), eyes: g.eyes ? hex(g.eyes, null) : null, glow: g.glow ? hex(g.glow, null) : null, trim: hex(g.trim, null), offhand: g.offhand === 'wine' ? 'wine' : '',
  };
  if (s.weapon === 'bow') s.shield = false;
  if (s.shield || s.weapon === 'bow') s.offhand = '';
  // small differences (hair, a missing arm, face) come from the seed, or from the look itself: the same on every screen
  const h = seed == null ? hash(JSON.stringify(s)) : hash('s' + seed);
  s.v = h % 6;
  return s;
}

// ------------------------------------------------------------------ humanoid geometry (human, zombie, skeleton)
// Model units: 1.8 tall, feet at y 0, facing -z, arms hanging. Right hand = +x.
const Y = { hip: 0.95, sp: 1.06, ch: 1.24, nk: 1.46, hd: 1.535, jw: 1.615, sho: 1.415, elb: 1.14, wri: 0.9, hand: 0.835, leg: 0.92, knee: 0.5, ank: 0.09 };
const HEAD = 1.17;      // slightly large heads read better from a distance
const UPPER = Y.sho - Y.elb, FORE = Y.elb - Y.hand, THIGH = Y.leg - Y.knee, SHIN = Y.knee - Y.ank;

function humanDims(s) {
  const w = s.bulk ** 0.85 * (s.body === 'skeleton' ? 0.92 : 1), l = s.bulk ** 0.6;
  return { w, l, sx: 0.185 * w + 0.035 * l + (s.fat ? 0.05 : 0), hx: 0.095 * w ** 0.8 + (s.fat ? 0.045 : 0), head: 1 + (1 - min(1, s.bulk)) * 0.06 };
}
function humanRig(s) {
  const d = humanDims(s), r = new Rig();
  r.add('hip', null, 0, Y.hip, 0).add('sp', 'hip', 0, Y.sp, 0).add('ch', 'sp', 0, Y.ch, 0).add('nk', 'ch', 0, Y.nk, 0).add('hd', 'nk', 0, Y.hd, 0).add('jw', 'hd', 0, Y.jw, 0.015);
  for (const [k, x] of [['L', -1], ['R', 1]]) {
    r.add('a' + k, 'ch', x * d.sx, Y.sho, 0).add('f' + k, 'a' + k, x * d.sx, Y.elb, 0).add('h' + k, 'f' + k, x * d.sx, Y.hand, 0);
    r.add('t' + k, 'hip', x * d.hx, Y.leg, 0).add('s' + k, 't' + k, x * d.hx, Y.knee, 0).add('o' + k, 's' + k, x * d.hx, Y.ank, 0);
  }
  if (s.weapon !== 'none') r.add('wp', s.weapon === 'bow' ? 'hL' : 'hR', (s.weapon === 'bow' ? -1 : 1) * d.sx, Y.hand, 0);
  if (s.offhand) r.add('gl', 'hL', -d.sx, Y.hand - 0.01, -0.012);
  if (s.weapon === 'bow') r.add('st', 'wp', -d.sx, Y.hand, 0).add('ar', 'st', -d.sx, Y.hand, 0);
  if (s.cape) { const z = s.fat ? 0.2 : 0.13 * d.w; r.add('c1', 'ch', 0, 1.44, z).add('c2', 'c1', 0, 1.1, z + 0.02).add('c3', 'c2', 0, 0.74, z + 0.03); }
  if (s.wings) for (const [k, x] of [['L', -1], ['R', 1]]) r.add('w' + k, 'ch', x * 0.07, 1.36, 0.12 * d.w).add('v' + k, 'w' + k, x * 0.5, 1.62, 0.12 * d.w);
  r.d = d; return r.finish();
}

function buildHuman(s) {
  const rig = humanRig(s), d = rig.d, I = rig.i, g = new Geo();
  const { w, l } = d, Z = s.body === 'zombie', S = s.body === 'skeleton', fat = s.fat;
  const cloth = lift(s.color), dk = mul(cloth, 0.62), trim = C(s.trim || (s.armor || s.crown || s.cape ? '#c9a24a' : mixc(s.color, '#e8dcc0', 0.35))), skin = C(s.skin), metal = C(s.metal), metalD = mul(metal, 0.62);
  const pants = Z ? mixc(mixc(cloth, '#2c2a30', 0.75), '#3a3630', 0.4) : mixc(cloth, '#2a2520', 0.78), ragged = s.ragged || Z;
  const oneArm = Z && s.v === 1 && s.weapon === 'none' && !s.shield;      // this one lost its left arm
  // torso weights by height
  const wt = (y) => (y < 1.0 ? [I.hip, 1] : y < 1.12 ? [I.hip, 1 - ss(1.0, 1.12, y), I.sp, ss(1.0, 1.12, y)] : y < 1.3 ? [I.sp, 1 - ss(1.14, 1.3, y), I.ch, ss(1.14, 1.3, y)] : y < 1.47 ? [I.ch, 1] : [I.ch, 1 - ss(1.46, 1.53, y), I.nk, ss(1.46, 1.53, y)]);
  const T = (rows, o = {}) => g.loft(rows.map((r) => [r[0], r[1], r[2], r[3], { b: wt(r[0]), ...(r[4] || {}) }]), o);
  // front surface depth of the torso at a height (for things lying on it)
  const prof = fat
    ? [[0.86, 0.14, 0.13, 0.13], [0.93, 0.235, 0.24, 0.17], [1.03, 0.285, 0.33, 0.19], [1.13, 0.285, 0.33, 0.2], [1.22, 0.26, 0.27, 0.19], [1.32, 0.235, 0.19, 0.17], [1.4, 0.21, 0.135, 0.14], [1.455, 0.14, 0.1, 0.11], [1.5, 0.075, 0.07, 0.075]]
    : [[0.86, 0.1, 0.085, 0.09], [0.93, 0.142, 0.1, 0.118], [1.02, 0.13, 0.095, 0.1], [1.09, 0.13, 0.1, 0.098], [1.19, 0.158, 0.12, 0.112], [1.3, 0.186, 0.135, 0.125], [1.385, 0.186, 0.12, 0.12], [1.44, 0.142, 0.095, 0.104], [1.475, 0.092, 0.078, 0.086], [1.5, 0.064, 0.062, 0.068]];
  const body = prof.map((r) => [r[0], r[1] * w, r[2] * (0.5 + 0.5 * w), r[3] * (0.5 + 0.5 * w)]);
  const at = (y, k) => { for (let i = 1; i < body.length; i++) if (y <= body[i][0]) { const q = (y - body[i - 1][0]) / (body[i][0] - body[i - 1][0]); return mixn(body[i - 1][k], body[i][k], q); } return body[body.length - 1][k]; };
  const shell = (ys, grow, o = {}, ex) => T(ys.map((y) => [y, at(y, 1) + grow, at(y, 2) + grow, at(y, 3) + grow, ex]), o);
  const sides = [['L', -1], ['R', 1]];

  // ---- torso
  if (S) skeletonBody(g, I, rig, s, wt);
  else {
    T(body.map((r) => [...r, { cf: (a) => (r[0] < 0.95 ? pants : mul(cloth, 0.86 + 0.16 * ss(0.95, 1.4, r[0]) - (sin(a) > 0.4 ? 0.06 : 0))) }]), { n: 12, e: 2.5, capC: mul(cloth, 0.4) });
    // neck
    g.loft([[1.44, 0.062 * l, 0.06, 0.066, { b: [I.ch, 1] }], [1.5, 0.054 * l, 0.052, 0.058, { b: [I.ch, 0.4, I.nk, 0.6] }], [1.6, 0.052 * l, 0.05, 0.058, { b: [I.nk, 0.3, I.hd, 0.7] }]], { c: mul(skin, 0.88), m: M.skin, cap: 0, n: 8 });
    if (Z) {   // ribs showing through the torn shirt, and dried blood
      const z = -at(1.24, 2);
      g.ell(0.075 * w, 1.225, z + 0.022, 0.085 * w, 0.11, 0.04, { c: '#3b0a0a', m: M.wet, b: wt(1.22), n: 8, k: 4 });
      for (let i = 0; i < 4; i++) { const y = 1.15 + i * 0.045, zz = -at(y, 2) + 0.004; g.tube([[0.01 * w, y + 0.012, zz + 0.012], [0.06 * w, y + 0.006, zz - 0.006], [0.115 * w, y - 0.006, zz + 0.012], [0.15 * w, y - 0.014, zz + 0.045]], [0.009, 0.012, 0.012, 0.008], { c: BONE, m: M.bone, n: 5, b: wt(y) }); }
      g.ell(-0.08 * w, 1.33, -at(1.33, 2) + 0.035, 0.07, 0.085, 0.045, { c: '#4d0b0b', m: M.wet, b: wt(1.33), k: 4 });
    } else if (!s.armor && !fat) {   // open collar and a chest strap
      g.sheet(4, 3, (u, v) => { const x = (u - 0.5) * 0.1 * (1 - v * 0.85); return [x, 1.485 - v * 0.13, -at(1.485 - v * 0.13, 2) * (1 - (x / 0.2) ** 2) - 0.009]; }, { c: mul(skin, 0.94), m: M.skin, b: [I.ch, 1] });
    }
  }
  // ---- skirt of the tunic / robe, moving with the thighs
  const legW = (x, y, z) => { const k = ss(0.98, 0.68, y) * 0.72, r = ss(-0.05, 0.05, x); void z; return [I.hip, 1 - k, I.tR, k * r, I.tL, k * (1 - r)]; };
  const hx = at(0.98, 1), hf = at(0.98, 2), hb = at(0.98, 3);
  if (!S || s.color) {
    const hem = S ? 0.66 : fat ? 0.7 : 0.72, fl = S ? 0.05 : 0.065;
    g.loft([[hem, hx + fl * w, hf * (fat ? 0.8 : 1) + fl + 0.02, hb + fl + 0.01, { zig: ragged || S ? 0.07 : 0, c: ragged || S ? mul(cloth, 0.55) : trim }], ...(ragged || S ? [] : [[hem + 0.03, hx + fl * 0.91 * w, hf * (fat ? 0.84 : 1) + fl * 0.95 + 0.015, hb + fl * 0.91, { c: trim }]]), [hem + (ragged || S ? 0.07 : 0.031), hx + fl * 0.9 * w, hf * (fat ? 0.84 : 1) + fl * 0.95 + 0.015, hb + fl * 0.9, { c: dk }], [0.86, hx + 0.035, hf * (fat ? 0.95 : 1) + 0.03, hb + 0.03, { c: mul(cloth, 0.78) }], [1.0, hx + 0.008, hf + 0.012, hb + 0.008, { c: mul(cloth, 0.9) }]], { n: ragged || S ? 18 : 14, e: 2.4, b: legW, cap: 1, capC: mul(cloth, 0.25) });
  }
  // ---- belt
  if (!(Z && s.v % 2)) {
    shell([0.985, 0.99, 1.035, 1.04], 0.016, { c: LEATHER, m: M.leather, n: 12, e: 2.5, cap: 0 });
    g.box(0, 1.012, -at(1.01, 2) - 0.022, 0.075, 0.066, 0.02, { c: s.crown ? GOLD : s.armor ? metal : trim, m: M.metal, b: wt(1.01) });
    g.box(0.1 * w, 0.955, -at(1.0, 2) * 0.72 - 0.03, 0.075, 0.085, 0.05, { c: mul(LEATHER, 0.8), m: M.leather, b: [I.hip, 0.7, I.tR, 0.3], rot: [0, -0.5, 0] });
  }
  // ---- armor on the chest, tabard
  if (s.armor) {
    const c0 = S ? mul(metal, 0.7) : metal, gr = S ? 0.025 : 0.022;
    shell([1.05, 1.1, 1.19, 1.3, 1.385, 1.435], gr, { c: c0, m: M.metal, n: 12, e: 2.6, cap: 0, facet: true });
    shell([1.425, 1.45, 1.475], gr + 0.012, { c: trim, m: M.metal, n: 12, e: 2.6, cap: 0 });
    for (const [k, x] of sides) {   // tassets over the hips
      g.at(0, 0, 0, 0, 0, 0, x, 1, 1);
      g.sheet(3, 2, (u, v) => { const a = -PI / 2 + (u * 0.95 + 0.3) * 1.25, r = 1 + v * 0.22; return [cos(a) * (hx + 0.045) * r, 1.02 - v * (0.13 + 0.05 * sin(u * PI)), sin(a) * (hf + 0.05) * r]; }, { vs: [0.8], cf: (u, v) => (v > 0.8 ? trim : mul(metal, 0.72 - v * 0.15)), m: M.metal, th: 0.01, bf: () => [I.hip, 0.55, I['t' + k], 0.45] });
      g.reset();
    }
    // tabard with a border, team color in front
    for (const f of [-1, 1]) g.sheet(4, 6, (u, v) => { const y = 1.37 - v * (S ? 0.6 : 0.74), x = (u - 0.5) * (0.2 + v * 0.05) * (0.6 + 0.4 * w), zz = y > 0.99 ? (f < 0 ? at(y, 2) : at(y, 3)) + 0.034 : (f < 0 ? hf : hb) + 0.05 + (0.99 - y) * 0.16; return [x, y - (S && v > 0.95 ? 0.05 * (u * 4 % 2) : 0), f * zz * (1 - (x / (at(max(y, 0.93), 1) + 0.05)) ** 2 * 0.35)]; },
      { us: [0.1, 0.9], vs: S ? [] : [0.93], cf: (u, v) => (u < 0.1 || u > 0.9 || (v > 0.93 && !S) ? trim : mul(cloth, 1.02 - v * 0.22)), bf: (u, v) => (1.37 - v * 0.74 > 0.98 ? wt(1.37 - v * 0.74) : legW((u - 0.5) * 0.12, 1.37 - v * 0.74)) });
    // emblem
    g.at(0, 1.22, -at(1.22, 2) - 0.042).bone(...wt(1.22)); g.box(0, 0, 0, 0.022, 0.12, 0.01, { c: trim, m: M.gold }); g.box(0, 0.02, 0, 0.075, 0.022, 0.01, { c: trim, m: M.gold }); g.reset();
  }
  if (s.hunch && !S) g.ell(0, 1.4, 0.11 * w, 0.15 * w, 0.12, 0.1 * w, { c: mul(cloth, 0.82), b: [I.ch, 1] });

  // ---- arms
  for (const [k, x] of sides) {
    const A = I['a' + k], F = I['f' + k], H = I['h' + k], X = d.sx;
    g.at(0, 0, 0, 0, 0, 0, x, 1, 1);
    const stump = oneArm && k === 'L';
    const ring = (y, r, b, c, rz = r) => [y, r * l, rz * l, rz * l, { x: X, b, c }];
    if (S) { if (!stump) skeletonArm(g, X, A, F, H, s); }
    else if (stump) {
      g.loft([ring(1.47, 0.045, [I.ch, 0.4, A, 0.6]), ring(1.42, 0.078, [A, 1]), ring(1.32, 0.072, [A, 1]), ring(1.27, 0.07, [A, 1])], { c: mul(cloth, 0.85), n: 9 });
      g.ell(X, 1.265, 0, 0.056 * l, 0.03, 0.056 * l, { c: BLOOD, m: M.wet, b: [A, 1] }); g.tube([[X, 1.27, 0], [X, 1.2, 0.01]], [0.02, 0.014], { c: BONE, m: M.bone, b: [A, 1], n: 5 });
    } else {
      const bare = s.armor ? 0 : Z || fat ? 1 : 0, up = (y) => (y < 1.2 ? [A, 0.8, F, 0.2] : [A, 1]);
      const fore = bare ? skin : mul(cloth, 0.7), arm = mul(cloth, 0.92);
      const thick = fat ? 1.18 : 1;
      g.loft([ring(1.478, 0.012, [I.ch, 0.5, A, 0.5], arm), ring(1.466, 0.044 * thick, [I.ch, 0.4, A, 0.6], arm), ring(1.44, 0.066 * thick, [I.ch, 0.2, A, 0.8], arm), ring(1.4, 0.075 * thick, [I.ch, 0.05, A, 0.95], arm), ring(1.34, 0.073 * thick, [A, 1], arm), ring(1.24, 0.066 * thick, up(1.24), arm),
        ...(bare ? [ring(1.225, 0.074 * thick, [A, 1], mul(cloth, 0.7)), ring(1.222, 0.054 * thick, [A, 1], skin)] : []),
        ring(1.18, 0.055 * thick, [A, 0.75, F, 0.25], bare ? skin : arm), ring(1.14, 0.053 * thick, [A, 0.5, F, 0.5], bare ? skin : arm), ring(1.1, 0.055 * thick, [A, 0.2, F, 0.8], fore), ring(1.04, 0.056 * thick, [F, 1], fore), ring(0.95, 0.044 * thick, [F, 1], fore), ring(0.885, 0.036 * thick, [F, 0.6, H, 0.4], fore)], { n: 9, m: bare ? M.skin : M.cloth, cap: 0 });
      // bracer / gauntlet cuff
      if (s.armor) {
        g.loft([ring(1.07, 0.069, [F, 1], metal), ring(1.05, 0.066, [F, 1], metal), ring(0.95, 0.055, [F, 1], metal), ring(0.905, 0.066, [F, 0.8, H, 0.2], trim)], { m: M.metal, n: 8, facet: true });
        g.ell(X, 1.145, 0.03, 0.05 * l, 0.045, 0.04 * l, { c: metal, m: M.metal, b: [A, 0.5, F, 0.5], n: 7, k: 4 });
      } else if (!Z) g.loft([ring(1.06, 0.061 * thick, [F, 1]), ring(0.95, 0.052 * thick, [F, 1]), ring(0.92, 0.054 * thick, [F, 1])], { c: s.crown ? GOLD : LEATHER, m: s.crown ? M.gold : M.leather, n: 9 });
      hand(g, X, l * (fat ? 1.2 : 1.12), H, s.armor ? metalD : skin, s.armor ? M.metal : M.skin, k === 'R' ? s.weapon !== 'none' : s.weapon === 'bow' || s.shield || !!s.offhand, Z);
    }
    // shoulder armor
    if (s.armor && !stump) {
      const c1 = S ? mul(metal, 0.7) : metal;
      for (let i = 0; i < 3; i++) g.loft([[1.505 - i * 0.05, 0.03 + i * 0.012, 0.035, 0.035, { x: X - 0.02 + i * 0.012 }], [1.485 - i * 0.052, 0.078 * l + i * 0.006, 0.09 * l, 0.09 * l, { x: X + 0.005 + i * 0.008 }], [1.43 - i * 0.052, 0.1 * l + i * 0.002, 0.108 * l, 0.108 * l, { x: X + 0.012 + i * 0.008 }], [1.42 - i * 0.052, 0.101 * l + i * 0.002, 0.109 * l, 0.109 * l, { x: X + 0.013 + i * 0.008, c: i === 2 ? trim : mul(c1, 0.7) }], [1.408 - i * 0.052, 0.101 * l + i * 0.002, 0.109 * l, 0.109 * l, { x: X + 0.013 + i * 0.008, c: i === 2 ? trim : mul(c1, 0.7) }]], { c: mul(c1, 1 - i * 0.08), m: M.metal, n: 10, cap: 1, b: [I.ch, 0.3 - i * 0.1, A, 0.7 + i * 0.1] });
    } else if (!S && !Z && !stump && !fat && (s.weapon !== 'none' || s.shield)) g.loft([[1.496, 0.02, 0.022, 0.022, { x: X - 0.012 }], [1.486, 0.052 * l, 0.058 * l, 0.058 * l, { x: X - 0.004 }], [1.455, 0.08 * l, 0.083 * l, 0.083 * l, { x: X + 0.003 }], [1.41, 0.088 * l, 0.089 * l, 0.089 * l, { x: X + 0.006 }], [1.395, 0.084 * l, 0.085 * l, 0.085 * l, { x: X + 0.006, c: mul(LEATHER, 0.6) }]], { c: mul(LEATHER, 0.95), m: M.leather, n: 9, b: [I.ch, 0.25, A, 0.75], cap: 1 });
    if (s.spikes && !stump) for (const [a, h] of [[-0.55, 0.12], [0, 0.17], [0.55, 0.12]]) g.tube([[X + 0.03, 1.47, a * 0.12], [X + 0.03 + h * 0.75, 1.47 + h, a * 0.22]], [0.032 * l, 0.003], { c: S || Z ? BONE : metal, m: S || Z ? M.bone : M.metal, n: 6, b: [I.ch, 0.25, A, 0.75] });
    g.reset();
  }
  // ---- legs
  for (const [k, x] of sides) {
    const A = I['t' + k], B = I['s' + k], F = I['o' + k], X = d.hx, bareLeg = Z && k === 'L' && s.v % 3 !== 2, bareFoot = Z && k === (s.v % 2 ? 'L' : 'R');
    g.at(0, 0, 0, 0, 0, 0, x, 1, 1);
    if (S) { skeletonLeg(g, X, A, B, F, s); g.reset(); continue; }
    const t = l * (fat ? 1.2 : 1), ring = (y, r, b, c, z = 0) => [y, r * t, r * t, r * t * 1.08, { x: X, z, b, c }];
    g.loft([ring(0.95, 0.07, [I.hip, 0.7, A, 0.3], pants), ring(0.88, 0.088, [I.hip, 0.25, A, 0.75], pants), ring(0.76, 0.086, [A, 1], pants), ring(0.62, 0.072, [A, 1], pants),
      ...(bareLeg ? [ring(0.61, 0.08, [A, 1], mul(pants, 0.7)), ring(0.6, 0.058, [A, 1], skin)] : []),
      ring(0.55, 0.062, [A, 0.75, B, 0.25], bareLeg ? skin : pants), ring(0.5, 0.06, [A, 0.5, B, 0.5], bareLeg ? skin : pants), ring(0.45, 0.058, [A, 0.2, B, 0.8], bareLeg ? skin : pants), ring(0.36, 0.062, [B, 1], bareLeg ? skin : pants, 0.008), ring(0.2, 0.046, [B, 1], bareLeg ? skin : pants), ring(0.08, 0.04, [B, 0.4, F, 0.6], bareLeg ? skin : pants)], { n: 9, cap: 0 });
    const boot = s.armor ? metalD : C(mul(LEATHER, 0.72)), bm = s.armor ? M.metal : M.leather;
    if (!bareFoot && !(Z && bareLeg)) {
      g.loft([ring(0.4, 0.078, [B, 1], s.armor ? metal : mul(LEATHER, 1.05), 0.004), ring(0.365, 0.072, [B, 1], boot, 0.006), ring(0.22, 0.058, [B, 1], boot), ring(0.12, 0.054, [B, 0.6, F, 0.4], boot)], { n: 9, m: bm, cap: 0, facet: s.armor });
      if (s.armor) g.ell(X, 0.505, -0.042 * t, 0.055 * t, 0.06, 0.035 * t, { c: metal, m: M.metal, b: [A, 0.5, B, 0.5], n: 7, k: 4 });
    }
    foot(g, X, t, F, bareFoot ? skin : boot, bareFoot ? M.skin : bm, bareFoot ? null : '#17130f');
    g.reset();
  }
  if (!S) head(g, I, s, { cloth, dk, trim, skin, metal, metalD, Z });
  headgear(g, I, s, { cloth, dk, trim, skin, metal, metalD, Z, S });
  if (s.glow) {   // glowing cracks and patches
    const c = s.glow, o = { c, m: M.glow, n: 5 };
    const lie = (y, x) => -at(y, 2) * Math.sqrt(max(0.1, 1 - (x / (at(y, 1) + 0.02)) ** 2)) - (s.armor ? 0.04 : 0.004);
    if (S) g.ell(0, 1.27, 0, 0.055, 0.075, 0.05, { c, m: M.glow, b: [I.ch, 1] });
    else {
      g.ell(0, 1.29, lie(1.29, 0) + 0.008, 0.035, 0.045, 0.02, { c, m: M.glow, b: [I.ch, 1], n: 6, k: 4 });
      for (const pts of [[[0.03, 1.3], [0.075, 1.35], [0.09, 1.39], [0.14, 1.41]], [[-0.03, 1.31], [-0.06, 1.36], [-0.11, 1.37], [-0.14, 1.41]], [[0, 1.26], [0.02, 1.2], [-0.015, 1.15], [0.01, 1.09]], [[-0.03, 1.27], [-0.09, 1.23], [-0.12, 1.16]], [[0.03, 1.27], [0.1, 1.24], [0.125, 1.17]]]) g.tube(pts.map(([x, y]) => [x * w, y, lie(y, x * w)]), pts.map((_, i) => 0.009 * (1 - i / pts.length * 0.7)), { ...o, b: wt(pts[1][1]), n: 4 });
    }
    for (const [k, x] of sides) if (!(oneArm && k === 'L')) {
      const X = x * d.sx, r = S ? 0.02 : 0.06 * l;
      g.tube([[X + x * r * 0.8, 1.36, -r * 0.7], [X + x * r * 0.4, 1.28, -r], [X + x * r * 0.8, 1.2, -r * 0.6]], [0.004, 0.009, 0.004], { ...o, n: 4, b: [I['a' + k], 1] });
      g.tube([[X, 1.08, -r], [X + x * r * 0.6, 1.02, -r * 0.8], [X, 0.94, -r * 0.8]], [0.004, 0.008, 0.004], { ...o, n: 4, b: [I['f' + k], 1] });
    }
  }
  if (s.spikes && !S) for (let i = 0; i < 4; i++) { const y = 1.42 - i * 0.1, z = at(y, 3) + (s.hunch ? 0.06 - i * 0.02 : 0); g.tube([[0, y, z - 0.02], [0, y + 0.05, z + 0.12 - i * 0.012]], [0.03, 0.003], { c: Z ? BONE : metal, m: Z ? M.bone : M.metal, n: 6, b: wt(y) }); }

  g.curTag = TAG.soft;
  if (s.cape) cape(g, I, s, rig, trim);
  if (s.wings) batWings(g, I, s, rig);
  if (s.weapon === 'bow') {   // quiver
    g.at(0.05, 1.27, at(1.27, 3) + 0.055, 0, 0, 0.45).bone(...wt(1.3)); g.loft([[-0.2, 0.04, 0.04], [0.2, 0.052, 0.052]], { c: LEATHER, m: M.leather, n: 8 });
    for (let i = 0; i < 5; i++) { const a = i * 1.3, px = cos(a) * 0.025, pz = sin(a) * 0.025; g.box(px, 0.26, pz, 0.006, 0.14, 0.006, { c: WOOD }); g.box(px, 0.3, pz, 0.028, 0.06, 0.004, { c: i % 2 ? '#e8e2d0' : '#b0382c' }); }
    g.reset();
  }
  g.curTag = TAG.weapon;
  if (s.weapon !== 'none') { g.at((s.weapon === 'bow' ? -1 : 1) * d.sx, Y.hand, 0).bone(I.wp, 1); weapon(g, s.weapon, s, { metal, trim, I }); g.reset(); }
  if (s.shield) { g.at(-d.sx - 0.055 * l - 0.03, 0.97, -0.01).bone(I.fL, 1); shield(g, s, { cloth, trim, metal }); g.reset(); }
  if (s.offhand === 'wine') {      // a big glass of red wine: foot, stem, bowl with the wine in it, rim
    g.at(-d.sx, Y.hand - 0.01, -0.012, 0, 0, 0, 1.25, 1.25, 1.25).bone(I.gl, 1);
    const gc = '#e4f0f2', wine = '#8c0f2c';
    g.loft([[-0.075, 0.05, 0.05], [-0.068, 0.046, 0.046], [-0.058, 0.01, 0.01], [0.055, 0.0085, 0.0085], [0.066, 0.02, 0.02]], { c: gc, m: M.glass, n: 14 });
    g.loft([[0.066, 0.02, 0.02], [0.085, 0.046, 0.046], [0.115, 0.063, 0.063], [0.142, 0.066, 0.066]], { c: wine, m: M.glass, n: 16 });
    g.loft([[0.142, 0.066, 0.066], [0.175, 0.062, 0.062], [0.2, 0.054, 0.054], [0.198, 0.05, 0.05], [0.158, 0.058, 0.058]], { c: gc, m: M.glass, n: 16, cap: 0 });
    g.ell(0, 0.158, 0, 0.058, 0.004, 0.058, { c: '#5e0a1e', m: M.wet, n: 14, k: 3 });
    g.reset();
  }
  g.curTag = 0;
  const geo = g.build();
  const top = 1.83 + (s.helmet === 'full' ? 0.2 : s.helmet === 'horned' || s.horns ? 0.14 : s.crown ? 0.1 : s.helmet === 'open' ? 0.06 : 0);
  return { geo, rig, d, kind: 'human', unit: 1.83, top, oneArm, radius: 1.9 };
}

function hand(g, X, k, H, c, m, fist, claw) {
  const o = { b: [H, 1], c, m }, y = Y.hand;
  if (fist) {
    g.loft([[y + 0.055, 0.032 * k, 0.034 * k, 0.034 * k, { x: X }], [y + 0.03, 0.04 * k, 0.05 * k, 0.044 * k, { x: X }], [y - 0.02, 0.042 * k, 0.054 * k, 0.046 * k, { x: X }], [y - 0.05, 0.032 * k, 0.042 * k, 0.036 * k, { x: X }]], { ...o, n: 8, e: 3.2 });
    g.box(X - 0.03 * k, y + 0.012, -0.046 * k, 0.03 * k, 0.03 * k, 0.045 * k, { ...o, rot: [0.3, 0.3, 0] });
  } else {
    g.loft([[y + 0.055, 0.028 * k, 0.034 * k, 0.034 * k, { x: X }], [y + 0.03, 0.026 * k, 0.046 * k, 0.042 * k, { x: X }], [y - 0.02, 0.022 * k, 0.046 * k, 0.044 * k, { x: X }]], { ...o, n: 8, e: 3 });
    for (let i = 0; i < 4; i++) { const z = (-0.034 + i * 0.023) * k, L = (i === 0 || i === 3 ? 0.058 : 0.07) * (claw ? 1.25 : 1) * k; g.tube([[X, y - 0.015, z], [X - 0.006, y - 0.015 - L * 0.55, z * 1.15], [X - (claw ? 0.035 : 0.022), y - 0.015 - L, z * 1.2]], [0.0125 * k, 0.011 * k, claw ? 0.004 : 0.008 * k], { ...o, n: 5, cs: claw ? [c, c, mul(c, 0.35)] : undefined }); }
    g.tube([[X - 0.004, y + 0.02, -0.036 * k], [X - 0.02, y - 0.005, -0.066 * k], [X - 0.03, y - 0.034, -0.07 * k]], [0.014 * k, 0.013 * k, 0.006 * k], { ...o, n: 5 });
  }
}
function foot(g, X, k, F, c, m, sole) {
  const w = 0.046 * k, rows = [[0.075, 0.03, 0.05, 0.03], [0.045, 0.045, 0.1, 0.055], [-0.02, 0.047, 0.115, 0.06], [-0.08, 0.05, 0.075, 0.042], [-0.14, 0.047, 0.052, 0.032], [-0.175, 0.026, 0.034, 0.024]];
  g.skin(rows.map(([z, hw, h, cy]) => { const p = []; for (let j = 0; j < 8; j++) { const a = (j + 0.5) / 8 * TAU; p.push([X + Math.sign(cos(a)) * abs(cos(a)) ** 0.7 * hw / 0.046 * w, max(0.014, cy + sin(a) * h * 0.55), z * (0.5 + 0.5 * k)]); } return { p }; }), { c, m, b: [F, 1] });
  if (sole) g.box(X, 0.011, -0.05 * (0.5 + 0.5 * k), w * 2.1, 0.022, 0.25 * (0.5 + 0.5 * k), { c: sole, m: M.leather, b: [F, 1] });
}

const FACE = [[1.598, 0.062, 0.078, 0.07], [1.615, 0.07, 0.085, 0.082], [1.64, 0.08, 0.0865, 0.094], [1.662, 0.0845, 0.083, 0.101], [1.682, 0.0865, 0.084, 0.105], [1.7, 0.088, 0.0945, 0.107], [1.728, 0.088, 0.0955, 0.109], [1.758, 0.078, 0.083, 0.098], [1.782, 0.057, 0.06, 0.074], [1.796, 0.03, 0.031, 0.04], [1.8, 0.008, 0.008, 0.01]];
/** Front of the face at (x, y): things placed there sit on the skin. */
const faceZ = (x, y) => { let i = 1; while (i < FACE.length - 1 && y > FACE[i][0]) i++; const A = FACE[i - 1], B = FACE[i], k = clamp((y - A[0]) / (B[0] - A[0]), 0, 1), rx = mixn(A[1], B[1], k), f = mixn(A[2], B[2], k); return -f * max(0, 1 - min(1, abs(x) / rx) ** 2.3) ** (1 / 2.3); };
function head(g, I, s, { skin, Z }) {
  const H = [I.hd, 1], J = [I.jw, 1], sk = skin, dark = mul(sk, 0.68), full = s.helmet === 'full', gaunt = Z || s.horns;
  // skull and face; the jaw is a separate hinged piece
  g.loft(FACE.map((r, i) => [...r, { cf: (a) => mul(sk, (i < 2 ? 0.9 : 1) * (sin(a) < -0.5 && i > 2 && i < 5 ? 0.86 : 1)) }]), { n: 14, e: 2.3, m: M.skin, b: H, capC: '#3a0d0d', cap: 1 });
  g.loft([[1.536, 0.02, 0.062, -0.025], [1.543, 0.037, 0.0735, 0.0], [1.56, 0.051, 0.079, 0.03], [1.583, 0.059, 0.0775, 0.046], [1.602, 0.062, 0.0765, 0.052]], { n: 14, e: 2.3, c: mul(sk, Z ? 0.84 : 0.97), m: M.skin, b: J, capC: '#2c0808', cap: 3 });
  if (full) return;
  const hair = C(['#2b1c12', '#5a3518', '#8a5a26', '#1a1613', '#6b6158', '#a8703a'][s.v]);
  for (const x of [-1, 1]) {
    const ex = x * 0.036, ey = 1.676, ez = faceZ(ex, ey);
    g.ell(ex, ey, ez + 0.006, 0.026, 0.0185, 0.012, { c: mul(sk, gaunt || s.eyes ? 0.25 : 0.6), m: M.skin, b: H, n: 8, k: 4 });       // socket
    if (s.eyes) g.ell(ex, ey, ez - 0.0005, 0.0175, 0.0115, 0.0095, { c: s.eyes, m: M.glow, b: H, n: 8, k: 4 });
    else { g.ell(ex, ey, ez + 0.001, 0.0185, 0.0125, 0.0105, { c: Z ? '#d9d39a' : '#f2eee6', m: M.glass, b: H, n: 8, k: 4 }); g.ell(ex - x * 0.002, ey, ez - 0.0068, 0.0082, 0.0088, 0.004, { c: Z ? '#5a1010' : s.v % 2 ? '#2b1d12' : '#1d3040', m: M.leather, b: H, n: 7, k: 3 }); }
    const by = 1.702; g.box(ex + x * 0.002, by, faceZ(ex, by) - 0.0025, 0.05, Z ? 0.014 : 0.0115, 0.013, { c: Z ? dark : s.fat || s.armor ? mul(hair, 0.7) : mul(hair, 0.85), m: M.skin, b: H, rot: [0, -x * 0.32, x * (Z ? 0.12 : 0.2)], top: [0.9, 0.7] });
    g.ell(x * 0.088, 1.664, 0.012, 0.011, 0.026, 0.017, { c: mul(sk, 0.82), m: M.skin, b: H, n: 7, k: 4 });      // ear
    if (gaunt) g.ell(x * 0.056, 1.622, faceZ(x * 0.056, 1.622) + 0.004, 0.017, 0.02, 0.008, { c: mul(sk, 0.55), m: M.skin, b: H, n: 7, k: 4 });       // hollow cheek
  }
  if (Z) g.box(0, 1.65, faceZ(0, 1.65), 0.02, 0.026, 0.006, { c: '#2b0b0b', b: H, top: [0.4, 1] });
  else g.box(0, 1.6565, faceZ(0, 1.65) - 0.0085, 0.025, 0.046, 0.026, { c: mul(sk, 0.97), m: M.skin, b: H, top: [0.5, 0.2], shift: [0, 0.009] });
  for (let i = -2; i <= 2; i++) { const x = i * 0.0145; g.box(x, 1.5945, faceZ(x, 1.6) + (Z ? 0.002 : 0.014), 0.0115, 0.015, 0.007, { c: Z ? '#c9bd86' : '#ece6d6', m: M.bone, b: H, top: [1, 1] }); if (Z) g.box(x + 0.006, 1.607, faceZ(x + 0.006, 1.6) + 0.006, 0.009, 0.015, 0.007, { c: '#b7aa74', m: M.bone, b: J, top: [0.4, 0.6] }); }
  if (!Z) for (const [y, bn, d] of [[1.6015, H, 0.8], [1.5955, J, 1]]) g.box(0, y, faceZ(0, 1.6) + 0.0015, 0.046, 0.0065, 0.01, { c: mul(mixc(sk, '#a03a34', 0.55), d), m: M.skin, b: bn, top: [0.85, 0.8] });
  if (Z) { g.ell(0.045, 1.628, faceZ(0.045, 1.628) + 0.008, 0.026, 0.026, 0.012, { c: '#4d0b0b', m: M.wet, b: H, n: 7, k: 4 }); g.ell(0.008, 1.556, -0.076, 0.034, 0.026, 0.014, { c: '#4d0b0b', m: M.wet, b: J, n: 7, k: 4 }); if (s.v % 3 === 0) g.ell(-0.05, 1.752, -0.05, 0.032, 0.02, 0.032, { c: '#6b1212', m: M.wet, b: H, n: 7, k: 4 }); }
  // hair
  const covered = s.helmet === 'open' || s.helmet === 'horned' || s.helmet === 'hood';
  const style = Z ? (s.v % 2 ? 'patchy' : 'bald') : s.crown ? 'long' : ['short', 'long', 'short', 'bald', 'short', 'long'][s.v];
  const top = [[1.725, 0.094, 0.05, 0.116], [1.752, 0.098, 0.098, 0.12], [1.785, 0.082, 0.09, 0.1], [1.815, 0.05, 0.055, 0.062], [1.823, 0.012, 0.014, 0.014]];
  if (!covered && (style === 'short' || style === 'long')) {
    g.loft([[1.64, 0.088, -0.02, 0.108], [1.69, 0.096, 0.0, 0.116], ...top], { n: 12, e: 2.2, c: hair, b: H, cap: 0 });
    for (let i = -2; i <= 2; i++) g.tube([[i * 0.034 + 0.012, 1.785, -0.062 + abs(i) * 0.008], [i * 0.036 + 0.004, 1.762, -0.1 + abs(i) * 0.013], [i * 0.037 - 0.006, 1.734 + (i % 2 ? 0.006 : 0), -0.103 + abs(i) * 0.015]], [0.022, 0.018, 0.004], { n: 5, c: mul(hair, 1.1 + (i % 2) * 0.12), b: H });
  }
  if (style === 'long' && !covered) g.loft([[1.5, 0.075, -0.03, 0.112, { b: [I.hd, 0.5, I.nk, 0.5] }], [1.56, 0.092, -0.02, 0.122], [1.66, 0.099, 0.0, 0.12], [1.72, 0.096, 0.02, 0.116]], { n: 12, c: mul(hair, 0.92), b: H, cap: 1 });
  if (style === 'patchy') for (const [x, z, r] of [[-0.05, 0.03, 0.05], [0.03, 0.07, 0.045], [0.05, -0.01, 0.03]]) g.ell(x, 1.77 - abs(x) * 0.3, z, r, 0.035, r, { c: mul(hair, 0.6), b: H, n: 6, k: 4 });
  if (!Z && (s.crown || s.fat || s.v === 3 || s.v === 4)) {   // beard
    g.loft([[s.crown ? 1.44 : 1.485, 0.016, 0.075, -0.045, { b: [I.jw, 0.75, I.ch, 0.25] }], [1.51, 0.042, 0.1, -0.03], [1.56, 0.066, 0.102, 0.0], [1.603, 0.073, 0.089, 0.01], [1.645, 0.09, 0.02, 0.01, { b: H }]], { n: 10, c: mul(hair, s.crown ? 1.25 : 0.95), b: J, cap: 1 });
    for (const x of [-1, 1]) g.tube([[0, 1.616, -0.09], [x * 0.024, 1.612, -0.088], [x * 0.046, 1.598, -0.076]], [0.008, 0.0095, 0.002], { n: 5, c: mul(hair, 1.12), b: H });
  }
}

function headgear(g, I, s, { cloth, trim, metal, metalD, Z, S }) {
  const H = [I.hd, 1];
  if (s.helmet === 'full') {
    g.loft([[1.525, 0.112, 0.135, 0.128, { c: mul(metal, 0.7) }], [1.545, 0.11, 0.134, 0.126], [1.64, 0.112, 0.138, 0.128], [1.735, 0.112, 0.13, 0.126], [1.8, 0.098, 0.105, 0.112], [1.84, 0.055, 0.058, 0.064], [1.85, 0.01, 0.01, 0.01]], { n: 12, e: 2.7, c: metal, m: M.metal, b: H, cap: 1, facet: true });
    for (const x of [-1, 1]) g.box(x * 0.046, 1.69, -0.128, 0.066, 0.016, 0.02, { c: '#050505', m: M.leather, b: H, rot: [0, -x * 0.28, 0] });
    if (s.eyes) for (const x of [-1, 1]) g.box(x * 0.04, 1.69, -0.1355, 0.03, 0.01, 0.01, { c: s.eyes, m: M.glow, b: H, rot: [0, -x * 0.28, 0] });
    g.box(0, 1.64, -0.14, 0.022, 0.23, 0.014, { c: trim, m: M.gold, b: H }); g.box(0, 1.722, -0.133, 0.2, 0.02, 0.012, { c: trim, m: M.gold, b: H });
    for (const x of [-1, 1]) for (let i = 0; i < 3; i++) for (let j = 0; j < 2; j++) g.box(x * (0.036 + j * 0.026), 1.575 + i * 0.026, -0.131 + j * 0.008, 0.01, 0.01, 0.01, { c: '#0a0a0a', b: H });
    if (!s.crown) {   // plume: a crest sweeping back
      const pc = C(s.cape || s.color), pts = [[-0.075, 1.845], [-0.03, 1.915], [0.045, 1.94], [0.12, 1.9], [0.175, 1.8], [0.2, 1.68]];
      g.tube(pts.map(([z, y]) => [0, y, z]), [[0.014, 0.014], [0.028, 0.05], [0.032, 0.06], [0.032, 0.056], [0.026, 0.046], [0.008, 0.012]], { n: 8, up: [0, 1, 0], c: pc, cs: pts.map((_, i) => mul(pc, i % 2 ? 1.15 : 0.85)), b: H });
      g.box(0, 1.845, -0.01, 0.03, 0.03, 0.14, { c: trim, m: M.gold, b: H });
    }
  } else if (s.helmet === 'open' || s.helmet === 'horned') {
    g.loft([[1.7, 0.105, 0.116, 0.126, { c: trim }], [1.732, 0.107, 0.118, 0.128, { c: trim }], [1.733, 0.1, 0.11, 0.12], [1.775, 0.095, 0.102, 0.114], [1.815, 0.07, 0.074, 0.084], [1.845, 0.03, 0.03, 0.034], [1.86, 0.006, 0.006, 0.006]], { n: 12, c: metal, m: M.metal, b: H, cap: 0, e: 2.2 });
    g.loft([[1.56, 0.088, -0.045, 0.11], [1.62, 0.104, -0.035, 0.122], [1.71, 0.104, -0.01, 0.124]], { n: 12, c: mul(metal, 0.8), m: M.metal, b: H, cap: 0, e: 2.4 });   // neck and cheek guard
    g.box(0, 1.672, -0.112, 0.02, 0.085, 0.014, { c: trim, m: M.metal, b: H, top: [1.5, 1] });
    if (s.helmet === 'open') g.box(0, 1.8, 0, 0.02, 0.07, 0.17, { c: trim, m: M.metal, b: H, top: [0.8, 0.4] });
    else for (const x of [-1, 1]) g.tube([[x * 0.09, 1.76, 0], [x * 0.17, 1.775, -0.005], [x * 0.225, 1.835, -0.02], [x * 0.225, 1.93, -0.045]], [0.032, 0.029, 0.02, 0.003], { n: 7, cs: [mul(BONE, 0.6), mul(BONE, 0.8), BONE, '#f3ecd8'], m: M.bone, b: H });
  } else if (s.helmet === 'hood') {
    const c = S || Z ? mul(cloth, 0.75) : cloth, dw = humanDims(s).w;
    // open in front, closing over the forehead; the edge comes forward and shades the face
    const HP = [[0, 1.43, 0.165 * dw, 0.135, 0.01], [0.16, 1.485, 0.115, 0.105, 0.012], [0.3, 1.55, 0.103, 0.108, 0.014], [0.5, 1.65, 0.114, 0.13, 0.014], [0.68, 1.74, 0.11, 0.132, 0.016], [0.84, 1.805, 0.084, 0.108, 0.02], [0.94, 1.838, 0.048, 0.07, 0.03], [1, 1.848, 0.012, 0.03, 0.05]];
    const hp = (u, v) => { let i = 1; while (i < HP.length - 1 && v > HP[i][0]) i++; const A = HP[i - 1], B = HP[i], k = clamp((v - A[0]) / (B[0] - A[0]), 0, 1), a0 = 0.98 * (1 - ss(0.62, 0.92, v)) * ss(0.0, 0.22, v) + 0.02, an = mixn(a0, TAU - a0, u), ed = max(0, 1 - min(u, 1 - u) * 5) * ss(0.12, 0.35, v) * (1 - ss(0.9, 1, v)); return [sin(an) * mixn(A[2], B[2], k), mixn(A[1], B[1], k) + ed * 0.01, -cos(an) * mixn(A[3], B[3], k) + mixn(A[4], B[4], k) - ed * 0.035]; };
    g.sheet(14, 10, hp, { cf: (u, v, f) => (f < 0 ? mul(c, 0.82 + 0.2 * v) : mul(c, 0.28)), th: 0.012, bf: (u, v) => (v < 0.12 ? [I.ch, 1] : v < 0.26 ? [I.ch, 0.4, I.nk, 0.4, I.hd, 0.2] : v < 0.38 ? [I.nk, 0.35, I.hd, 0.65] : H) });
    for (const e of [0, 1]) g.tube([0.24, 0.36, 0.48, 0.6, 0.72, 0.84, 0.95].map((v) => hp(e, v)), 0.0135, { n: 5, up: [0, 0, 1], c: mul(c, 1.15), b: H });
  }
  if (s.crown) {
    const y = s.helmet ? 1.8 : 1.765, r = s.helmet ? 0.112 : 0.1, B = [I.hd, 1];
    g.loft([[y, r, r + 0.008, r + 0.018, { c: mul(GOLD, 0.7) }], [y + 0.012, r + 0.006, r + 0.014, r + 0.024], [y + 0.05, r + 0.006, r + 0.014, r + 0.024], [y + 0.052, r - 0.01, r, r + 0.01]], { n: 16, c: GOLD, m: M.gold, b: B, cap: 0 });
    for (let i = 0; i < 8; i++) { const a = -PI / 2 + i / 8 * TAU, x = cos(a) * (r + 0.004), z = sin(a) * (r + 0.012) + (sin(a) > 0 ? 0.01 : 0), big = i % 2 === 0; g.box(x, y + (big ? 0.085 : 0.07), z, 0.04, big ? 0.08 : 0.05, 0.012, { c: GOLD, m: M.gold, b: B, top: [0.05, 0.6], rot: [0, -a - PI / 2, 0] }); if (big) g.ell(x * 1.06, y + 0.032, z * 1.06, 0.014, 0.014, 0.014, { c: i % 4 ? '#2f7fe0' : '#d8202f', m: M.glass, b: B, n: 6, k: 4 }); }
  }
  if (s.horns) for (const x of [-1, 1]) g.tube([[x * 0.055, 1.755, -0.045], [x * 0.105, 1.81, -0.055], [x * 0.14, 1.875, -0.02], [x * 0.125, 1.95, 0.035]], [0.027, 0.024, 0.017, 0.003], { n: 7, cs: ['#3a2a22', '#4a372c', '#6d5644', '#d8c7a2'], m: M.bone, b: H });
}

function cape(g, I, s, rig, trim) {
  const w = rig.d.w, z0 = rig.pos[I.c1][2] + 0.012, c = C(s.cape), W = (y) => (y > 1.4 ? [I.ch, 1] : y > 1.12 ? [I.c1, 1 - ss(1.12, 1.05, y) * 0.5, I.ch, ss(1.3, 1.42, y)] : y > 0.76 ? [I.c1, 1 - ss(1.15, 1.02, y), I.c2, ss(1.15, 1.02, y)] : [I.c2, 1 - ss(0.8, 0.66, y), I.c3, ss(0.8, 0.66, y)]);
  const hw = (rig.d.sx + 0.03);
  g.sheet(8, 9, (u, v) => { const x = (u - 0.5) * 2, y = 1.47 - v * 1.15; return [x * (hw * (0.85 + 0.15 * v) + v * 0.13), y + (s.ragged && v > 0.95 ? (u * 8 % 2) * 0.09 : 0), z0 + v * 0.05 - x * x * 0.075 * (1 - v * 0.8) + sin(x * 7.5) * 0.02 * v]; },
    { th: 0.008, us: s.ragged ? [] : [0.04, 0.96], vs: s.ragged ? [] : [0.955], cf: (u, v, f) => (!s.ragged && (v > 0.955 || u < 0.04 || u > 0.96) ? trim : f > 0 ? mul(c, 0.55) : mul(c, 1 - v * 0.25)), bf: (u, v) => W(1.47 - v * 1.15) });
  // collar over the shoulders; kings get fur
  const fur = s.crown, o = { n: 16, c: fur ? '#efe8da' : mul(c, 0.9), b: (x, y) => (y > 1.47 ? [I.ch, 0.7, I.nk, 0.3] : [I.ch, 1]), cap: 0 };
  const f = s.fat ? 0.06 : 0, f1 = s.fat ? 0.035 : 0.012;
  g.loft([[1.405, hw + 0.05 + f1, 0.12 * w + f, 0.15 * w + f * 0.6], [1.43, hw + 0.062 + f1, 0.135 * w + f, 0.165 * w + f * 0.6], [1.487, hw * 0.84 + f1, 0.115 * w + f * 0.5, 0.14 * w + f * 0.3], [1.52, 0.092, 0.085, 0.1], [1.5, 0.075, 0.066, 0.08]], o);
  if (fur) for (let i = 0; i < 12; i++) { const a = i / 12 * TAU; g.box(cos(a) * (hw + 0.045), 1.43, sin(a) * (sin(a) < 0 ? 0.135 * w + f : 0.165 * w + f * 0.6), 0.016, 0.03, 0.016, { c: '#2b2320', b: [I.ch, 1] }); }
  g.ell(0, 1.44, -(0.125 * w + f * 0.8), 0.028, 0.028, 0.014, { c: GOLD, m: M.gold, b: [I.ch, 1], n: 8, k: 4 });
}

/** Leathery wings on the back, spread to the sides. */
function batWings(g, I, s, rig) {
  const z = rig.pos[I.wR][2] + 0.01, c = C(s.wings), bone = mul(c, 0.5);
  for (const [k, x] of [['L', -1], ['R', 1]]) {
    const A = I['w' + k], B = I['v' + k]; g.at(0, 0, 0, 0, 0, 0, x, 1, 1);
    const bw = (px) => { const q = ss(0.4, 0.6, abs(px)); return [A, 1 - q, B, q]; };
    const wrist = [0.5, 1.62, z], tips = [[1.12, 1.78, z + 0.05], [1.2, 1.3, z + 0.06], [0.95, 0.92, z + 0.05], [0.55, 0.78, z + 0.03]], root = [0.07, 1.36, z], low = [0.07, 1.0, z];
    g.tube([root, [0.28, 1.56, z], wrist], [0.032, 0.026, 0.024], { c: bone, n: 6, b: [A, 1], m: M.skin });
    for (const t of tips) g.tube([wrist, [(wrist[0] + t[0]) / 2 + 0.02, (wrist[1] + t[1]) / 2 + 0.03, (wrist[2] + t[2]) / 2], t], [0.017, 0.012, 0.003], { c: bone, n: 5, b: bw, bs: [[A, 0.4, B, 0.6], [B, 1], [B, 1]], m: M.skin });
    const fan = [...tips, low];
    for (let i = 0; i < fan.length - 1; i++) { const a = fan[i], b = fan[i + 1]; g.sheet(4, 3, (u, v) => { const sag = 1 - sin(u * PI) * 0.16, h = i === fan.length - 2 ? [mixn(wrist[0], root[0], u), mixn(wrist[1], root[1], u), z] : wrist; const e = [mixn(a[0], b[0], u), mixn(a[1], b[1], u), mixn(a[2], b[2], u)]; const q = v * sag; return [mixn(h[0], e[0], q), mixn(h[1], e[1], q), mixn(h[2], e[2], q) + sin(u * PI) * v * 0.03]; }, { cf: (u, v) => mul(c, 0.65 + v * 0.45), m: M.skin, b: bw, th: 0.01 }); }
    g.reset();
  }
}

// ---- weapons. Grip at the origin, shaft along -z, cutting edge towards -y: that is the way the hand moves in a downward
// strike (arm hanging: -y = along the forearm, away from the shoulder), so the edge always leads the swing.
/** Flat blade: rows from the back (thick) to the edge (thin); fn(u along, v 0 back..1 edge) -> [y,z]. */
function blade(g, nu, fn, th, c, o = {}) {
  for (const sd of [1, -1]) {
    const P = []; for (let j = 0; j <= 3; j++) for (let i = 0; i <= nu; i++) { const v = [0, 0.62, 0.9, 1][j], [y, z] = fn(i / nu, v); P.push([sd * th * (v > 0.95 ? 0.02 : v > 0.7 ? 0.62 : 1) / 2, y, z]); }
    const W = nu + 1;
    for (let j = 0; j < 3; j++) for (let i = 0; i < nu; i++) {
      const q = [P[j * W + i], P[j * W + i + 1], P[(j + 1) * W + i + 1], P[(j + 1) * W + i]];
      const u = q[2].map((k, n) => k - q[0][n]), v = q[3].map((k, n) => k - q[1][n]); let nn = [u[1] * v[2] - u[2] * v[1], u[2] * v[0] - u[0] * v[2], u[0] * v[1] - u[1] * v[0]];
      const wrong = nn[0] * sd < 0; if (wrong) nn = nn.map((k) => -k);
      const cc = j === 2 ? mixc(c, '#ffffff', 0.55) : j === 1 ? mul(c, 0.92) : mul(c, 0.72), id = q.map((p) => g.vert(p[0], p[1], p[2], nn[0], nn[1], nn[2], cc, o.m || M.metal, o.b));
      if (wrong) { g.tri(id[0], id[2], id[1]); g.tri(id[0], id[3], id[2]); } else { g.tri(id[0], id[1], id[2]); g.tri(id[0], id[2], id[3]); }
    }
  }
}
const LIE = { mace: 0.105, spear: 0.055, staff: 0.075, axe: 0.034, scythe: 0.03, greatsword: 0.036 };      // height of the haft when it lies on the floor
/** Where the business end is, for tests and effects: [x,y,z] in weapon space. */
export const WEAPON_EDGE = { sword: [0, -0.03, -0.8], greatsword: [0, -0.05, -1.15], axe: [0, -0.33, -0.72], mace: [0, -0.1, -0.66], spear: [0, 0, -1.45], dagger: [0, -0.02, -0.34], scythe: [0, -0.62, -0.86], staff: [0, 0, -1.0], bow: [0, -0.1, 0] };
function weapon(g, kind, s, { metal, trim, I }) {
  const wood = C(WOOD), haft = (z0, z1, r = 0.017, c = wood) => g.items([{ shape: 'cylinder', p: [0, 0, (z0 + z1) / 2], size: [r * 2, abs(z1 - z0), r * 2], rot: [PI / 2, 0, 0], color: '#' + new THREE.Color().setRGB(...c).getHexString() }]);
  const wrap = (z0, z1, r = 0.021) => { const n = 5; for (let i = 0; i < n; i++) g.box(0, 0, mixn(z0, z1, (i + 0.5) / n), r * 2, r * 2, abs(z1 - z0) / n * 0.8, { c: i % 2 ? LEATHER : mul(LEATHER, 0.75), m: M.leather }); };
  const sword = (len, w, th, guard, grip) => {
    const rows = [[-0.05, 1], [-0.05 - len * 0.8, 0.82], [-0.05 - len, 0.02]];
    for (const sd of [1, -1]) blade(g, 6, (u, v) => { const z = -0.05 - u * len, k = u < 0.8 ? mixn(1, 0.82, u / 0.8) : mixn(0.82, 0.02, ((u - 0.8) / 0.2) ** 1.3); return [sd * v * w * k, z]; }, th, metal);
    void rows;
    g.box(0, 0, -0.06 - len * 0.36, th * 1.15, w * 0.32, len * 0.6, { c: mul(metal, 0.55), m: M.metal });
    g.box(0, 0, -0.055, 0.04, guard, 0.035, { c: trim, m: M.gold }); for (const y of [-1, 1]) g.ell(0, y * guard / 2, -0.055, 0.024, 0.024, 0.024, { c: trim, m: M.gold, n: 6, k: 4 });
    haft(-0.05, grip, 0.016); wrap(-0.035, grip - 0.01, 0.019); g.ell(0, 0, grip + 0.015, 0.028, 0.028, 0.028, { c: trim, m: M.gold, n: 7, k: 4 });
  };
  switch (kind) {
    case 'sword': sword(0.86, 0.042, 0.018, 0.24, 0.11); break;
    case 'greatsword': sword(1.3, 0.066, 0.026, 0.38, 0.3); break;
    case 'dagger': sword(0.36, 0.03, 0.014, 0.13, 0.09); break;
    case 'axe': {
      haft(0.34, -0.86, 0.018); wrap(0.1, -0.12, 0.022); g.box(0, 0, 0.345, 0.045, 0.045, 0.03, { c: trim, m: M.gold }); g.box(0, 0, -0.72, 0.056, 0.07, 0.17, { c: mul(metal, 0.7), m: M.metal }); g.box(0, 0, -0.875, 0.045, 0.045, 0.035, { c: trim, m: M.gold, top: [0.5, 1] });
      // the big crescent, edge towards -y; the short spike is on the back
      blade(g, 10, (u, v) => { const a = (u - 0.5) * 2; return [mixn(-0.03, -0.34 + a * a * 0.13, v), -0.72 + a * mixn(0.065, 0.235, v ** 1.4)]; }, 0.05, metal);
      blade(g, 3, (u, v) => [mixn(0.03, 0.17, v), -0.72 + (u - 0.5) * 2 * mixn(0.05, 0.004, v)], 0.045, metal);
      break;
    }
    case 'mace': {
      haft(0.22, -0.6, 0.018); wrap(0.12, -0.1, 0.022); g.ell(0, 0, 0.235, 0.028, 0.028, 0.028, { c: trim, m: M.gold, n: 7, k: 4 });
      g.ell(0, 0, -0.66, 0.062, 0.062, 0.08, { c: mul(metal, 0.7), m: M.metal, n: 8, k: 5 });
      for (let i = 0; i < 6; i++) { const a = i / 6 * TAU - PI / 2; g.at(rigX(g), rigY(g), 0, 0, 0, a + PI / 2); blade(g, 3, (u, v) => { const q = (u - 0.5) * 2; return [-mixn(0.03, 0.12 - q * q * 0.055, v), -0.66 + q * 0.1]; }, 0.024, metal); }
      g.at(rigX(g), rigY(g), 0); g.tube([[0, 0, -0.73], [0, 0, -0.82]], [0.03, 0.003], { c: metal, m: M.metal, n: 6 });
      break;
    }
    case 'spear': {
      haft(0.75, -1.16, 0.016); wrap(0.12, -0.12, 0.02); g.box(0, 0, 0.77, 0.03, 0.03, 0.05, { c: metal, m: M.metal });
      for (const sd of [1, -1]) blade(g, 5, (u, v) => [sd * v * 0.055 * sin(clamp(u * 1.25, 0, 1) ** 0.6 * PI * (u < 0.8 ? 0.55 : 0.55) + (u > 0.5 ? (u - 0.5) * 2.6 : 0)) * (1 - u ** 4), -1.16 - u * 0.3], 0.024, metal);
      g.ell(0, 0, -1.15, 0.026, 0.026, 0.045, { c: trim, m: M.gold, n: 7, k: 4 });
      for (let i = 0; i < 6; i++) { const a = i / 6 * TAU; g.tube([[cos(a) * 0.012, sin(a) * 0.012, -1.1], [cos(a) * 0.045, sin(a) * 0.045, -1.04], [cos(a) * 0.035, sin(a) * 0.035, -0.97]], [0.008, 0.014, 0.002], { c: s.color, n: 4 }); }
      break;
    }
    case 'scythe': {
      g.tube([[0, 0, 0.62], [0, 0.02, 0.2], [0, 0, -0.3], [0, 0.025, -0.95]], 0.018, { c: wood, n: 7 }); wrap(0.08, -0.08, 0.022); g.box(0, 0.02, -0.92, 0.05, 0.06, 0.09, { c: mul(metal, 0.6), m: M.metal });
      // blade sweeps out from the haft towards -y, its point leading the swing, cutting edge on the inside of the curve
      blade(g, 9, (u, v) => { const y = 0.02 - u * 0.68, back = -0.98 - sin(u * PI * 0.62) * 0.1 + u * u * 0.2; return [y, back + v * 0.13 * (1 - u) ** 0.55]; }, 0.03, metal);
      break;
    }
    case 'staff': {
      haft(0.8, -0.86, 0.018); wrap(0.12, -0.12, 0.022); const gl = s.glow || s.eyes || '#6fd0ff';
      for (let i = 0; i < 3; i++) { const a = i / 3 * TAU - PI / 2, cx = cos(a), cy = sin(a); g.tube([[0, 0, -0.82], [cx * 0.075, cy * 0.075, -0.9], [cx * 0.08, cy * 0.08, -0.99], [cx * 0.025, cy * 0.025, -1.08]], [0.02, 0.016, 0.012, 0.003], { c: mul(wood, 0.8), n: 5 }); }
      g.tube([[0, 0, -0.9], [0, 0, -0.97], [0, 0, -1.06]], [0.008, 0.042, 0.004], { c: gl, m: M.glow, n: 6, facet: true }); g.box(0, 0, -0.84, 0.05, 0.05, 0.03, { c: trim, m: M.gold });
      break;
    }
    case 'bow': {   // held in the left hand: limbs along z, belly towards the archer (+y), arrow flies along -y
      for (const e of [-1, 1]) g.tube([[0, 0, e * 0.05], [0, -0.03, e * 0.2], [0, 0.0, e * 0.42], [0, 0.1, e * 0.62], [0, 0.085, e * 0.69]], [[0.017, 0.022], [0.017, 0.016], [0.015, 0.013], [0.011, 0.009], [0.006, 0.005]], { up: [1, 0, 0], c: wood, cs: [mul(wood, 0.8), wood, mul(wood, 1.2), wood, trim], n: 6 });
      wrap(-0.07, 0.07, 0.021);
      for (const e of [-1, 1]) g.tube([[0, 0.09, e * 0.67], [0, 0.09, 0]], 0.0035, { c: '#e9e2cf', n: 3, bs: [[I.wp, 1], [I.st, 1]] });
      g.items([{ shape: 'cylinder', p: [0, -0.24, 0], size: [0.012, 0.66, 0.012], color: '#c9a877' }, { shape: 'cone', p: [0, -0.6, 0], size: [0.03, 0.07, 0.03], rot: [PI, 0, 0], color: '#c9d2dc', metal: true }], [I.ar, 1]);
      g.box(0, 0.05, 0, 0.004, 0.08, 0.036, { c: '#c23a2c', b: [I.ar, 1] }); g.box(0, 0.05, 0, 0.036, 0.08, 0.004, { c: '#e9e2cf', b: [I.ar, 1] });
      break;
    }
    default:
  }
}
const rigX = (g) => g.mat.elements[12], rigY = (g) => g.mat.elements[13];

/** Shield on the left forearm: outside = -x, its top points to -z (up, when the forearm is raised). */
function shield(g, s, { cloth, trim, metal }) {
  const face = C(s.shieldColor || s.color), round = !s.armor && s.helmet !== 'full';
  const outline = [];
  const n = 16;
  for (let i = 0; i < n; i++) {
    const a = i / n * TAU, ca = cos(a), sa = sin(a);      // [across (y), up (-z)]
    if (round) outline.push([ca * 0.33, sa * 0.33]);
    else outline.push(sa >= 0 ? [Math.sign(ca) * min(1, abs(ca) * 1.35) * 0.25, min(1, sa * 1.35) * 0.27] : [Math.sign(ca) * (1 - abs(sa) ** 1.9) * 0.25, sa * 0.42]);
  }
  const bulge = (y, z) => -0.05 * (1 - (y / 0.34) ** 2 - (z / 0.6) ** 2);
  const row = (k, dx) => ({ p: outline.map(([y, z]) => [bulge(y * k, z * k) + dx, y * k, -z * k]) });
  g.skin([row(1.0, 0.02), row(1.0, -0.004), row(0.9, -0.012)], { c: trim, m: M.metal, cap: 0 });
  g.skin([{ ...row(0.9, -0.006), cf: (a) => ((Math.floor(a / (PI / 2)) % 2) ? face : mul(cloth, s.shieldColor ? 0.8 : 1.35)) }, { ...row(0.02, -0.006), cf: (a) => ((Math.floor(a / (PI / 2)) % 2) ? face : mul(cloth, s.shieldColor ? 0.8 : 1.35)) }], { m: M.cloth, cap: 0, facet: true, out: [-1, 0, 0] });
  g.skin([row(1.0, 0.018), row(0.02, 0.018)], { c: mul(WOOD, 0.7), cap: 0, out: [1, 0, 0] });
  g.ell(-0.058, 0, 0, 0.035, 0.065, 0.065, { c: metal, m: M.metal, n: 8, k: 4 });
  for (let i = 0; i < 8; i++) { const [y, z] = outline[i * 2]; g.ell(bulge(y, z) - 0.012, y * 0.95, -z * 0.95, 0.01, 0.012, 0.012, { c: metal, m: M.metal, n: 5, k: 3 }); }
}

// ---- skeleton parts
function skeletonBody(g, I, rig, s, wt) {
  const c = C(s.skin), o = { c, m: M.bone }, w = rig.d.w;
  for (let i = 0; i < 9; i++) { const y = 0.99 + i * 0.055; g.box(0, y, 0.035 - sin(i / 8 * PI) * 0.02, 0.05, 0.036, 0.05, { ...o, c: mul(c, 0.92), b: wt(y), top: [0.8, 0.8] }); g.box(0, y, 0.075, 0.016, 0.03, 0.035, { ...o, b: wt(y) }); }
  g.tube([[0, 1.46, 0.03], [0, 1.54, 0.015], [0, 1.61, 0.01]], 0.024, { ...o, bs: [[I.ch, 1], [I.nk, 1], [I.hd, 1]], n: 6 });
  // ribs: half hoops from the spine to the breastbone
  for (let i = 0; i < 6; i++) {
    const y = 1.4 - i * 0.05, rx = [0.105, 0.135, 0.15, 0.152, 0.142, 0.12][i] * w, rz = [0.075, 0.095, 0.108, 0.112, 0.1, 0.085][i], end = i < 5 ? 1 : 0.62;
    for (const x of [-1, 1]) { const p = [], r = []; for (let k = 0; k <= 6; k++) { const a = PI / 2 - k / 6 * PI * end; p.push([x * cos(a) * rx, y + 0.02 - (k / 6) * 0.055 + (k > 4 ? 0.012 * (k - 4) : 0), 0.01 + sin(a) * rz]); r.push([0.008, 0.0135]); } g.tube(p, r, { ...o, up: [0, 1, 0], n: 5, b: wt(y) }); }
  }
  g.box(0, 1.31, -0.1, 0.036, 0.19, 0.016, { ...o, b: [I.ch, 1], top: [1.4, 1] });
  for (const x of [-1, 1]) {
    g.tube([[x * 0.02, 1.43, -0.075], [x * 0.1 * w, 1.45, -0.06], [x * rig.d.sx, 1.435, 0]], [0.012, 0.012, 0.015], { ...o, n: 5, b: [I.ch, 1] });
    g.at(x * 0.1 * w, 1.33, 0.085, 0.1, x * 0.35, 0).bone(I.ch, 1); g.box(0, 0, 0, 0.1, 0.13, 0.014, { ...o, c: mul(c, 0.85), top: [1.2, 1] }); g.reset();
    g.ell(x * 0.065, 0.965, 0.015, 0.062, 0.075, 0.03, { ...o, b: [I.hip, 1], n: 8, k: 4 });      // pelvis
  }
  g.ell(0, 0.9, 0.0, 0.06, 0.03, 0.045, { ...o, b: [I.hip, 1], n: 8, k: 4 });
  // skull
  const H = [I.hd, 1], J = [I.jw, 1], K = 0.02;
  g.loft([[1.612, 0.05, 0.078, 0.06, { c: mul(c, 0.7) }], [1.635, 0.062, 0.083, 0.082], [1.655, 0.07, 0.084, 0.1], [1.69, 0.08, 0.086, 0.11], [1.735, 0.084, 0.092, 0.114], [1.775, 0.07, 0.074, 0.096], [1.797, 0.04, 0.04, 0.056], [1.803, 0.01, 0.01, 0.012]], { ...o, n: 12, e: 2.3, b: H, cap: 1 });
  for (const x of [-1, 1]) {
    g.ell(x * 0.034, 1.683, -0.078, 0.026, 0.024, 0.018, { c: '#120c08', b: H, n: 8, k: 4 });
    g.ell(x * 0.034, 1.683, -0.09, 0.0125, 0.0125, 0.01, { c: s.eyes || s.glow || '#7fe3ff', m: M.glow, b: H, n: 6, k: 4 });
    g.ell(x * 0.062, 1.65, -0.055, 0.02, 0.012, 0.03, { ...o, b: H, n: 6, k: 4 });
    g.box(x * 0.036, 1.71, -0.088, 0.046, 0.012, 0.014, { ...o, b: H, rot: [0, 0, x * 0.25] });
  }
  g.box(0, 1.648, -0.082, 0.02, 0.028, 0.01, { c: '#120c08', b: H, top: [0.3, 1] });
  g.loft([[1.55, 0.03, 0.074, -0.03], [1.562, 0.042, 0.082, -0.01], [1.59, 0.05, 0.08, 0.02]], { ...o, n: 10, b: J, capC: '#1a100a' });
  for (const x of [-1, 1]) g.tube([[x * 0.046, 1.575, -0.01], [x * 0.054, 1.63, 0.02]], [0.012, 0.01], { ...o, n: 5, b: J });
  for (let i = -3; i <= 3; i++) { const z = -0.079 + abs(i) * 0.0035 + K * 0; g.box(i * 0.012, 1.612, z, 0.009, 0.018, 0.008, { c: '#efe7cf', m: M.bone, b: H }); g.box(i * 0.012, 1.594, z + 0.002, 0.009, 0.015, 0.008, { c: '#e6dcc0', m: M.bone, b: J }); }
}
function boneLimb(g, X, y0, y1, r, B, c, z = 0) { g.loft([[y0, r * 0.9, r * 0.9, r * 0.9, { x: X, z }], [y0 - 0.02, r * 1.7, r * 1.5, r * 1.5, { x: X, z }], [y0 - 0.05, r, r, r, { x: X, z }], [(y0 + y1) / 2, r * 0.82, r * 0.82, r * 0.82, { x: X, z }], [y1 + 0.05, r, r, r, { x: X, z }], [y1 + 0.02, r * 1.6, r * 1.4, r * 1.4, { x: X, z }], [y1, r * 0.8, r * 0.8, r * 0.8, { x: X, z }]], { n: 6, c, m: M.bone, b: B }); }
function skeletonArm(g, X, A, F, H, s) {
  const c = C(s.skin), l = s.bulk ** 0.6;
  boneLimb(g, X, 1.445, 1.14, 0.02 * l, [A, 1], c); boneLimb(g, X + 0.014, 1.15, 0.895, 0.0125 * l, [F, 1], c, 0.004); boneLimb(g, X - 0.016, 1.15, 0.895, 0.0115 * l, [F, 1], mul(c, 0.9), -0.004);
  hand(g, X, 0.88 * l, H, c, M.bone, s.weapon !== 'none' || s.shield, true);
}
function skeletonLeg(g, X, A, B, F, s) {
  const c = C(s.skin), l = s.bulk ** 0.6;
  boneLimb(g, X, 0.935, 0.5, 0.024 * l, [A, 1], c); boneLimb(g, X - 0.008, 0.5, 0.085, 0.02 * l, [B, 1], c); boneLimb(g, X + 0.028, 0.47, 0.1, 0.01 * l, [B, 1], mul(c, 0.85), 0.01);
  g.ell(X, 0.505, -0.024, 0.022, 0.026, 0.014, { c, m: M.bone, b: [A, 0.5, B, 0.5], n: 6, k: 4 });
  if (s.armor) foot(g, X, l, F, mul(LEATHER, 0.7), M.leather, '#17130f');
  else { g.ell(X, 0.04, 0.03, 0.026, 0.034, 0.045, { c, m: M.bone, b: [F, 1], n: 6, k: 4 }); for (let i = -1; i <= 1; i++) g.tube([[X + i * 0.012, 0.06, -0.01], [X + i * 0.022, 0.034, -0.09], [X + i * 0.03, 0.012, -0.16]], [0.014, 0.011, 0.006], { c, m: M.bone, b: [F, 1], n: 5 }); }
}

// ------------------------------------------------------------------ pose channels
// Every pose writes these numbers; update() cross-fades them, then turns them into joint rotations.
let _n = 0;
const PX = _n++, PY = _n++, PZ = _n++, PRX = _n++, PRY = _n++, PRZ = _n++, SPX = _n++, SPY = _n++, SPZ = _n++, CHX = _n++, CHY = _n++, CHZ = _n++, NKX = _n++, NKY = _n++, NKZ = _n++, HDX = _n++, HDY = _n++, HDZ = _n++, JAW = _n++;
const LSX = _n++, LSY = _n++, LSZ = _n++, LEX = _n++, LHX = _n++, RSX = _n++, RSY = _n++, RSZ = _n++, REX = _n++, RHX = _n++;
const WX = _n++, WY = _n++, WZ = _n++, G2 = _n++, PULL = _n++, ARROW = _n++, AIM = _n++;      // weapon turn, off hand on the weapon, bow string, arrow visible, weapon pointed exactly forward
const LFX = _n++, LFY = _n++, LFZ = _n++, LFP = _n++, RFX = _n++, RFY = _n++, RFZ = _n++, RFP = _n++;   // planted feet: position and pitch
const FK = _n++, LTX = _n++, LTZ = _n++, LKX = _n++, LAX = _n++, RTX = _n++, RTZ = _n++, RKX = _n++, RAX = _n++;   // FK 1 = legs use these angles instead
const FLAP = _n++, FOLD = _n++, CAPE = _n++, DROP = _n++;
const N2X = _n++, TLX = _n++, TLY = _n++, TLW = _n++, HLX = _n++, HLY = _n++, HLZ = _n++, HLP = _n++, HRX = _n++, HRY = _n++, HRZ = _n++, HRP = _n++;   // four-legged: upper neck, tail, hind feet
const NCH = _n;
const CHN = { PX, PY, PZ, PRX, PRY, PRZ, SPX, SPY, SPZ, CHX, CHY, CHZ, NKX, NKY, NKZ, HDX, HDY, HDZ, JAW, LSX, LSY, LSZ, LEX, LHX, RSX, RSY, RSZ, REX, RHX, WX, WY, WZ, G2, PULL, ARROW, AIM, FLAP, FOLD, CAPE };

/** Key poses of a strike: [windup, impact, overshoot, recover]. Channels missing in a later key keep the value of the one before. */
function keys(...list) {
  const names = [...new Set(list.flatMap((k) => Object.keys(k)))], ch = names.map((n) => CHN[n]);
  let last = {};
  const k = list.map((o) => { last = { ...last, ...o }; return names.map((n) => last[n] ?? 0); });
  return { ch, k };
}
const setKeys = (T, S, i, j, k) => { const A = S.k[i], B = S.k[j], ch = S.ch; for (let n = 0; n < ch.length; n++) T[ch[n]] = A[n] + (B[n] - A[n]) * k; };
const toKey = (T, S, i, k) => { const A = S.k[i], ch = S.ch; for (let n = 0; n < ch.length; n++) T[ch[n]] += (A[n] - T[ch[n]]) * k; };

const STRIKE = {
  // one hand, from above the shoulder down across the body
  one: { t: [0.13, 0.24, 0.34, 0.68], step: 0.16, s: keys(
    { RSX: 2.6, RSY: 0, RSZ: 0.3, REX: 1.5, WX: 0.1, WY: 0, WZ: 0, CHY: -0.45, CHX: 0.12, SPX: 0.07, SPY: -0.15, PRY: -0.15, NKY: 0.3, HDY: 0.35, HDX: 0, LSX: 0.75, LSY: -0.2, LSZ: -0.4, LEX: 0.9 },
    { RSX: 1.0, RSZ: -0.05, REX: 0.15, WX: -0.2, CHY: 0.4, CHX: -0.24, SPX: -0.2, SPY: 0.15, PRY: 0.15, NKY: -0.25, HDY: -0.25, HDX: 0.3, LSX: -0.4, LSZ: -0.4, LEX: 0.8 },
    { RSX: 0.42, RSZ: -0.3, REX: 0.12, WX: -0.4, CHY: 0.55, CHX: -0.32, SPX: -0.26, HDX: 0.42, LSX: -0.55 },
    { RSX: 0.25, RSZ: 0.1, REX: 0.8, WX: -0.2, CHY: 0.05, CHX: -0.08, SPX: -0.06, SPY: 0, PRY: 0, NKY: 0, HDY: 0, HDX: 0.1, LSX: 0.2, LSZ: -0.25, LEX: 0.6 }) },
  // two hands, straight overhead: axe, greatsword, scythe
  two: { t: [0.16, 0.29, 0.45, 0.9], step: 0.2, s: keys(
    { RSX: 2.75, RSY: 0.45, RSZ: 0.05, REX: 1.2, WX: 0.15, WY: 0, WZ: 0, G2: 1, CHX: 0.24, SPX: 0.14, CHY: -0.18, HDX: -0.2, LSX: 2.4, LSZ: -0.1, LEX: 1.1, JAW: 0.15 },
    { RSX: 1.05, RSY: 0.3, RSZ: -0.12, REX: 0.15, WX: -0.1, CHX: -0.36, SPX: -0.32, CHY: 0.08, HDX: 0.42, LSX: 1.0, LEX: 0.3, JAW: 0.3 },
    { RSX: 0.6, REX: 0.12, WX: -0.3, CHX: -0.46, SPX: -0.4, HDX: 0.55, LSX: 0.7 },
    { RSX: 0.35, RSY: 0.35, RSZ: 0.05, REX: 0.95, WX: -0.1, G2: 1, CHX: -0.1, SPX: -0.08, CHY: 0, HDX: 0.12, LSX: 0.5, LEX: 0.8, JAW: 0 }) },
  // spear: a straight thrust
  pole: { t: [0.11, 0.2, 0.28, 0.62], step: 0.24, s: keys(
    { RSX: -0.75, RSY: 0.1, RSZ: 0.22, REX: 1.65, WX: -0.95, WY: 0, WZ: 0, AIM: 1, G2: 1, CHY: -0.42, SPY: -0.15, PRY: -0.12, CHX: 0.02, SPX: 0, NKY: 0.3, HDY: 0.36, HDX: 0, LSX: 1.2, LSZ: -0.3, LEX: 0.4 },
    { RSX: 1.1, RSZ: -0.12, REX: 0.15, WX: -1.0, CHY: 0.26, SPY: 0.1, PRY: 0.08, CHX: -0.14, SPX: -0.14, NKY: -0.2, HDY: -0.22, HDX: 0.2, G2: 0.6, LSX: 0.4, LSZ: -0.7, LEX: 0.9 },
    { RSX: 1.28, RSZ: -0.16, REX: 0.03, WX: -0.95, CHY: 0.32, CHX: -0.2, SPX: -0.18, G2: 0 },
    { RSX: 0.1, RSZ: 0.15, REX: 1.15, WX: -0.95, CHY: 0, SPY: 0, PRY: 0, CHX: 0, SPX: 0, NKY: 0, HDY: 0, HDX: 0, LSX: 0.3, LSZ: -0.2, LEX: 0.5 }) },
  staff: { t: [0.13, 0.24, 0.45, 0.8], step: 0.14, s: keys(
    { RSX: 2.1, RSY: 0, RSZ: 0.3, REX: 0.9, WX: -1.15, WY: 0, WZ: 0, CHY: -0.35, CHX: 0.16, SPX: 0.08, NKY: 0.2, HDY: 0.15, HDX: -0.1, LSX: 1.2, LSZ: -0.7, LEX: 1.2 },
    { RSX: 1.45, RSZ: -0.1, REX: 0.12, WX: -1.0, CHY: 0.3, CHX: -0.16, SPX: -0.16, NKY: -0.15, HDY: -0.15, HDX: 0.2, LSX: 1.35, LSZ: -0.2, LEX: 0.15 },
    { RSX: 1.4, REX: 0.05, WX: -1.05, CHX: -0.2 },
    { RSX: 0.4, RSZ: 0.12, REX: 1.0, WX: 0.1, CHY: 0, CHX: 0, SPX: 0, NKY: 0, HDY: 0, HDX: 0, LSX: 0.1, LSZ: -0.15, LEX: 0.3 }) },
  fist: { t: [0.1, 0.18, 0.26, 0.52], step: 0.2, s: keys(
    { RSX: -0.65, RSY: 0.15, RSZ: 0.35, REX: 2.1, CHY: -0.6, SPY: -0.15, PRY: -0.15, CHX: 0.04, SPX: 0, NKY: 0.35, HDY: 0.35, HDX: 0, LSX: 1.0, LSY: -0.3, LSZ: -0.15, LEX: 1.5 },
    { RSX: 1.5, RSY: 0, RSZ: -0.12, REX: 0.05, CHY: 0.5, SPY: 0.2, PRY: 0.2, CHX: -0.16, SPX: -0.14, NKY: -0.35, HDY: -0.3, HDX: 0.2, LSX: 0.1, LSZ: -0.3, LEX: 1.9 },
    { RSX: 1.55, RSZ: -0.25, REX: 0.0, CHY: 0.62, CHX: -0.22 },
    { RSX: 0.5, RSZ: 0.1, REX: 1.6, CHY: 0, SPY: 0, PRY: 0, CHX: -0.04, SPX: 0, NKY: 0, HDY: 0, HDX: 0, LSX: 0.7, LSZ: -0.1, LEX: 1.6 }) },
  // both claws and a lunge with the teeth
  claw: { t: [0.16, 0.28, 0.45, 0.85], step: 0.2, s: keys(
    { RSX: 2.7, RSY: 0.1, RSZ: 0.5, REX: 0.8, RHX: -0.5, LSX: 2.4, LSY: -0.1, LSZ: -0.6, LEX: 1.0, LHX: -0.5, CHX: 0.22, SPX: 0.14, CHY: -0.2, CHZ: 0.1, NKX: -0.05, HDX: 0.15, HDZ: 0.2, JAW: 0.75 },
    { RSX: 1.05, RSY: 0.35, RSZ: -0.1, REX: 0.35, RHX: 0.5, LSX: 1.2, LSY: -0.3, LSZ: 0.05, LEX: 0.35, LHX: 0.5, CHX: -0.38, SPX: -0.36, CHY: 0.15, CHZ: 0, NKX: 0.15, HDX: 0.5, HDZ: 0, JAW: 0.6 },
    { RSX: 0.6, REX: 0.5, LSX: 0.75, LEX: 0.5, CHX: -0.46, SPX: -0.42, NKX: 0.1, HDX: 0.45, JAW: 0.05 },
    { RSX: 0.85, RSY: 0.1, RSZ: 0.12, REX: 0.5, RHX: 0, LSX: 0.7, LSY: 0, LSZ: -0.12, LEX: 0.6, LHX: 0, CHX: -0.18, SPX: -0.16, CHY: 0, NKX: 0.12, HDX: 0.3, HDZ: 0.1, JAW: 0.3 }) },
};
const SWEEP = keys(
  { RSX: 1.5, RSY: 0, RSZ: 1.25, REX: 0.35, WX: -1.35, WY: 0, WZ: -PI / 2, CHY: -0.65, SPY: -0.35, PRY: -0.35, CHX: 0.02, SPX: -0.05, NKY: 0.5, HDY: 0.6, LSX: 1.3, LSY: 0, LSZ: 0.3, LEX: 0.9, HDX: 0, JAW: 0.1 },
  { RSX: 1.5, RSZ: 0.1, REX: 0.08, WX: -1.5, CHY: 0.2, SPY: 0.1, PRY: 0.05, CHX: -0.12, SPX: -0.18, NKY: -0.1, HDY: -0.1, LSX: 0.6, LSZ: -0.7, LEX: 0.7, HDX: 0.15, JAW: 0.35 },
  { RSX: 1.4, RSZ: -0.75, REX: 0.25, WX: -1.5, CHY: 0.7, SPY: 0.35, PRY: 0.3, NKY: -0.5, HDY: -0.5, LSX: -0.3, LSZ: -0.9, LEX: 0.5 },
  { RSX: 0.35, RSZ: 0.1, REX: 0.8, WX: -0.4, WZ: 0, CHY: 0, SPY: 0, PRY: 0, CHX: 0, SPX: 0, NKY: 0, HDY: 0, LSX: 0.1, LSZ: -0.15, LEX: 0.4, HDX: 0, JAW: 0 });

// ------------------------------------------------------------------ humanoid motion
const HAND2 = { greatsword: 0.17, axe: 0.27, scythe: 0.36, spear: -0.5, staff: 0.3 };   // where the off hand holds the haft (z)

/** Standing: breathing, shifting weight, looking around. */
function rest(T, f) {
  const s = f.s, d = f.d, t = f.t, h = f.hunch, b = sin(t * f.br + f.off), sw = sin(t * 0.53 + f.off), lk = sin(t * 0.31 + f.off * 2) * sin(t * 0.77 + f.off) * f.calm;
  const ab = s.fat ? 0.34 : 0.13 + (s.bulk - 1) * 0.08;
  T[LSZ] = -ab - 0.02 * b; T[RSZ] = ab + 0.02 * b; T[LEX] = 0.24; T[REX] = 0.24; T[LSX] = 0.04 + 0.62 * h; T[RSX] = 0.04 + 0.62 * h;
  T[LFX] = -d.hx * 1.12 - 0.012; T[RFX] = d.hx * 1.12 + 0.012; T[LFZ] = -0.02; T[RFZ] = 0.05;
  T[PY] = -0.006 + 0.004 * b - 0.05 * h; T[PX] = 0.014 * sw; T[PRZ] = 0.018 * sw; T[SPZ] = -0.03 * sw; T[PRX] = -0.06 * h;
  T[SPX] = -0.26 * h; T[CHX] = 0.022 * b - 0.34 * h; T[NKX] = -0.012 * b + 0.22 * h; T[HDX] = 0.03 * sin(t * 0.9 + f.off) + 0.34 * h; T[HDY] = 0.4 * lk; T[NKY] = 0.15 * lk; T[CHY] = 0.08 * lk;
  T[FOLD] = 1; T[FLAP] = 0.06 * b; T[ARROW] = 0;
  if (f.zombie) {
    const q = sin(t * 0.8 + f.off), j = sin(t * 2.3 + f.off * 3);
    T[HDZ] = 0.28 + 0.1 * q; T[NKZ] = 0.1; T[CHZ] = -0.07; T[JAW] = 0.3 + 0.1 * j; T[HDY] += 0.2 * q;
    T[LSX] += 0.3; T[LEX] = 0.55; T[RSX] -= 0.05; T[REX] = 0.3; T[SPZ] += 0.05; T[RFP] = 0; T[LHX] = -0.35; T[RHX] = -0.25;
  } else if (s.body === 'skeleton') { T[JAW] = 0.06 + 0.05 * max(0, sin(t * 7 + f.off)) * max(0, sin(t * 0.6)); T[HDZ] = 0.08 * sin(t * 0.7 + f.off); T[LHX] = -0.1; }
}
/** How the weapon is carried when nothing happens. */
function carry(T, f) {
  const s = f.s, r = f.run * f.mv;
  switch (s.weapon) {
    case 'sword': case 'dagger': T[RSX] = 0.06; T[REX] = 0.95; T[WX] = -0.35 + r * 0.5; T[RSZ] += 0.05; break;
    case 'mace': T[RSX] = 0.05; T[REX] = 1.25; T[WX] = 0.1; break;
    case 'axe': T[RSX] = 0.12; T[REX] = 1.35; T[WX] = 0.22; T[RSZ] += 0.04; T[RSY] = 0.12; break;
    case 'greatsword': T[RSX] = 0.32; T[RSY] = 0.5; T[RSZ] = 0.05; T[REX] = 1.05; T[WX] = -0.2; T[G2] = 1; T[LSX] = 0.5; T[LEX] = 0.9; break;
    case 'scythe': T[RSX] = 0.42; T[RSY] = 0.25; T[REX] = 1.0; T[WX] = 0.12; T[G2] = 1; T[LSX] = 0.4; T[LEX] = 0.8; break;
    case 'spear': T[RSX] = 0.3; T[REX] = 1.1; T[WX] = 0.14 - r * 1.3; T[RSZ] += 0.1; break;
    case 'staff': T[RSX] = 0.42; T[REX] = 0.95; T[WX] = 0.18; T[RSZ] += 0.12; break;
    case 'bow': T[LSX] = 0.22; T[LEX] = 0.55; T[WX] = 0.25; T[LSZ] -= 0.08; break;
    default: if (f.fists) { T[RSX] = 0.1; T[LSX] = 0.1; T[REX] = 0.4; T[LEX] = 0.4; }
  }
  if (s.shield) shieldUp(T, 0.0);
}
function shieldUp(T, k) { T[LSX] = mixn(0.3, 0.95, k); T[LSY] = mixn(-0.45, -1.2, k); T[LSZ] = mixn(-0.22, -0.1, k); T[LEX] = mixn(1.3, 1.45, k); T[LHX] = 0; }

function step(T, F, p, st, S, lift, run, flat) {
  p -= Math.floor(p);
  let z, y, a;
  if (p < st) { const q = p / st; z = -S / 2 + q * S; y = 0; a = flat ? 0 : mixn(0.3 * (1 - ss(0, 0.18, q)) - 0.55 * ss(0.62, 1, q), -0.75 * ss(0.5, 1, q), run); }
  else { const q = (p - st) / (1 - st), e = q * q * (3 - 2 * q); z = S / 2 - e * S; y = lift * sin(PI * q ** 0.8) * (1 + 0.6 * run * sin(PI * min(1, q * 1.6))); a = flat ? -0.25 * sin(PI * q) : mixn(-0.55 * (1 - ss(0, 0.55, q)) + 0.3 * ss(0.6, 1, q), -0.9 * (1 - ss(0.1, 0.8, q)), run); }
  T[F] = 0; T[F + 1] = y; T[F + 2] = z; T[F + 3] = a;
}
const _st = new Float32Array(NCH);
/** Walking and running: stride length and cadence come from the real speed, so planted feet stay where they are. */
function gait(f, dt) {
  const v = f.v, h = f.zombie;
  f.run = ss(2.0, 4.0, v);
  f.mv += (ss(0.08, 0.45, v) - f.mv) * (1 - Math.exp(-12 * dt));
  f.sf = h ? mixn(0.66, 0.42, f.run) : mixn(0.62, 0.38, f.run);
  f.S = clamp(h ? 0.3 + 0.2 * v : 0.36 + 0.24 * v, 0.3, 1.08);
  f.ph += dt * v * f.sf / f.S; f.ph -= Math.floor(f.ph);
}
function locomote(T, f, arms) {
  const k = f.mv; if (k < 0.004) return;
  const p = f.ph, r = f.run, S = f.S, h = f.zombie ? 1 - r * 0.6 : 0, c = cos(TAU * p), s1 = sin(TAU * p), d = f.d;
  const lx = T[LFX], rx = T[RFX];
  const drag = f.zombie && r < 0.5;
  step(_st, 0, p, f.sf, S, mixn(0.09, 0.2, r), r, false);
  T[LFX] = mixn(lx, lx * mixn(0.85, 0.45, r), k); T[LFY] = mixn(T[LFY], _st[1], k); T[LFZ] = mixn(T[LFZ], _st[2] - 0.02 + f.lean * 0.05, k); T[LFP] = mixn(T[LFP], _st[3], k);
  step(_st, 0, p + (drag ? 0.44 : 0.5), f.sf, S, drag ? 0.012 : mixn(0.09, 0.2, r), r, drag);
  T[RFX] = mixn(rx, rx * mixn(0.85, 0.45, r) + h * 0.05, k); T[RFY] = mixn(T[RFY], _st[1], k); T[RFZ] = mixn(T[RFZ], _st[2] + (drag ? 0.08 : -0.02) + f.lean * 0.05, k); T[RFP] = mixn(T[RFP], _st[3], k);
  const half = min(0.5, S / 2), dropY = 0.83 - Math.sqrt(0.6889 - half * half);
  const wob = mixn(-0.012 - dropY * 0.38 * (1 + cos(2 * TAU * p)), -0.075 - 0.045 * cos(2 * TAU * (p - f.sf / 2)), r);
  T[PY] = mixn(T[PY], wob - 0.035 * h - f.crouch, k);
  const amp = mixn(0.12, 0.26, r), sm = 1 + (f.s.fat ? 0.8 : 0) + (f.s.bulk - 1) * 0.5;
  T[PX] = mixn(T[PX], -0.022 * s1 * sm * (1 - r * 0.6), k);
  T[PRY] += -amp * 0.8 * c * k; T[PRZ] = mixn(T[PRZ], -0.045 * s1 * sm - 0.07 * h * s1, k); T[PRX] += (-0.03 - 0.12 * r) * k;
  T[SPZ] = mixn(T[SPZ], 0.05 * s1 * sm, k); T[SPX] += (-0.03 - 0.1 * r - 0.03 * cos(2 * TAU * p) * r) * k; T[SPY] += amp * 0.5 * c * k; T[CHY] += amp * 1.35 * c * k; T[CHX] += (-0.03 - 0.06 * r) * k; T[CHZ] += -0.02 * s1 * k;
  T[NKY] -= amp * 0.6 * c * k; T[HDY] -= amp * 0.45 * c * k; T[HDX] += (0.05 + 0.22 * r) * k; T[HDZ] += (0.02 - 0.12 * h) * s1 * k;
  if (f.zombie) { T[CHZ] += -0.13 * s1 * h * k; T[SPX] += -0.07 * h * c * k; }
  if (!arms) return;
  // arms swing against the legs; heavier swing when running, bent elbows
  const sw = mixn(0.2 + 0.12 * min(v2(f), 2), 0.95, r), cl = cos(TAU * (p - 0.04)), hold = f.s.weapon !== 'none' ? mixn(0.4, 0.55, r) : 1;
  if (f.zombie && r < 0.6) { T[LSX] += 0.18 * -cl * k; T[RSX] += 0.22 * cl * k; T[LEX] += 0.12 * s1 * k; return; }
  const rh = f.s.weapon === 'bow' ? 1 : hold, lh = f.s.weapon === 'bow' ? 0.4 : f.s.shield ? 0.25 : T[G2] > 0.5 ? 0.2 : 1;
  T[RSX] += (sw * cl - 0.1 * r) * rh * k; T[LSX] += (-sw * cl - 0.1 * r) * lh * k;
  if (rh === 1) T[REX] = mixn(T[REX], mixn(0.35 + 0.2 * max(0, cl), 1.45 + 0.25 * cl, r), k);
  if (lh === 1) T[LEX] = mixn(T[LEX], mixn(0.35 + 0.2 * max(0, -cl), 1.45 - 0.25 * cl, r), k);
  if (f.zombie) { T[LSX] += 0.7 * r * k; T[RSX] += 0.7 * r * k; T[LEX] = mixn(T[LEX], 0.6, r * k); T[REX] = mixn(T[REX], 0.6, r * k); }
}
const v2 = (f) => f.v;
/** Planted fighting stance (only while standing): left foot forward, weight shifted by `z`. */
function stance(T, f, k, z = 0, low = 0.06) {
  k *= 1 - f.mv; if (k <= 0) return;
  T[LFZ] = mixn(T[LFZ], -0.2 - max(0, -z) * 0.9, k); T[RFZ] = mixn(T[RFZ], 0.24, k); T[LFX] = mixn(T[LFX], T[LFX] * 1.15, k); T[RFX] = mixn(T[RFX], T[RFX] * 1.35, k);
  T[RFP] = mixn(T[RFP], z < 0 ? -0.35 * min(1, -z * 6) : 0, k); T[PY] -= low * k; T[PZ] = mixn(T[PZ], z, k);
}
const drawBow = (T, f, k) => {
  const y = 0.55 * k;
  T[CHY] = -y - 0.1 * k; T[NKY] = 0.3 * k; T[HDY] = 0.3 * k; T[SPY] = -0.12 * k; T[PRY] = -0.2 * k;
  T[LSX] = mixn(T[LSX], 1.5, k); T[LSZ] = mixn(T[LSZ], -0.9, k); T[LEX] = mixn(T[LEX], 0.04, k); T[WX] = mixn(T[WX], 0, k); T[LSY] = 0; T[AIM] = k;
  T[HDX] = 0; T[CHX] = 0.02 * k; stance(T, f, k, 0.02, 0.03);
};
const styleOf = (f) => (f.s.weapon === 'none' ? (f.fists ? 'fist' : 'claw') : f.s.weapon === 'spear' ? 'pole' : f.s.weapon === 'staff' ? 'staff' : f.two ? 'two' : 'one');

const HUMAN = {
  idle(T, f) { rest(T, f); carry(T, f); locomote(T, f, true); },
  windup(T, f, u) {
    rest(T, f); carry(T, f); locomote(T, f, false);
    if (f.s.weapon === 'bow') { const k = dec(0, 0.25, u); drawBow(T, f, k); T[G2] = ss(0, 0.18, u); T[PULL] = ss(0.16, 0.5, u); T[ARROW] = 1; return; }
    const S = STRIKE[f.style], k = dec(0, 0.3, u), creep = ss(0.25, 1.1, u), sh = u > 0.25 ? sin(u * 46) * 0.012 : 0;
    toKey(T, S.s, 0, k); stance(T, f, k, 0.05 * k + 0.03 * creep, 0.05 + 0.03 * creep);
    T[RSX] += 0.12 * creep + sh; T[CHX] += 0.06 * creep; T[CHY] -= 0.08 * creep;
    if (f.s.shield) shieldUp(T, 0.45 * k);
  },
  attack(T, f, u) {
    rest(T, f); carry(T, f); locomote(T, f, false);
    if (f.s.weapon === 'bow') {   // loose: the string snaps back, the hand flies off
      const k = 1 - ss(0.35, 0.8, u); drawBow(T, f, k); T[G2] = u < 0.02 ? 1 : 0; T[PULL] = u < 0.03 ? 1 - u / 0.03 : -0.1 * sin(u * 90) * Math.exp(-u * 16);
      T[RSX] = mixn(T[RSX], 1.35, k); T[RSZ] = mixn(T[RSZ], 1.25 + 0.3 * dec(0, 0.12, u), k); T[REX] = mixn(T[REX], 2.0 - 0.7 * dec(0, 0.14, u), k); T[LSX] += 0.06 * Math.exp(-u * 12); return;
    }
    const S = STRIKE[f.style], q = S.t;
    if (u < q[0]) setKeys(T, S.s, 0, 1, whip(0, q[0], u)); else if (u < q[1]) setKeys(T, S.s, 1, 2, dec(q[0], q[1], u)); else setKeys(T, S.s, 2, 3, ss(q[2], q[3], u));
    const go = ss(0, q[0], u), back = 1 - ss(q[2], q[3], u);
    stance(T, f, 1, mixn(0.08, -S.step, go) * mixn(0.3, 1, back), mixn(0.07, 0.13, go) * mixn(0.4, 1, back));
    if (f.s.fat && f.two) { T[RSX] += 0.34 * go * back; T[WX] -= 0.2 * go * back; }      // keep the hands in front of the belly
    if (f.s.weapon === 'scythe') T[WX] += 0.28 * go * back;      // its point would dig too deep
    if (f.s.shield) shieldUp(T, 0.1);
  },
  sweep(T, f, u) {
    rest(T, f); carry(T, f); locomote(T, f, false);
    if (u < 0.18) toKey(T, SWEEP, 0, dec(0, 0.18, u)); else if (u < 0.32) setKeys(T, SWEEP, 0, 1, whip(0.18, 0.32, u)); else if (u < 0.47) setKeys(T, SWEEP, 1, 2, dec(0.32, 0.47, u)); else setKeys(T, SWEEP, 2, 3, ss(0.55, 0.95, u));
    if (f.s.weapon === 'none' && !f.zombie) T[LEX] += 0.2;
    stance(T, f, 1 - ss(0.6, 1, u), -0.06, 0.13); T[RFX] *= 1.15; T[LFX] *= 1.2;
    if (f.s.weapon === 'bow') T[WX] = 0;
  },
  block(T, f, u) {
    rest(T, f); carry(T, f); locomote(T, f, false);
    const k = dec(0, 0.16, u); stance(T, f, k, -0.02, 0.1);
    T[SPX] -= 0.1 * k; T[HDX] += 0.12 * k; T[CHY] = mixn(T[CHY], -0.25, k); T[HDY] = mixn(T[HDY], 0.25, k);
    if (f.s.shield) { shieldUp(T, k); T[REX] = mixn(T[REX], 1.3, k); T[RSX] = mixn(T[RSX], -0.2, k); }
    else if (f.s.weapon !== 'none' && f.s.weapon !== 'bow') { T[RSX] = mixn(T[RSX], 1.25, k); T[RSY] = mixn(T[RSY], 0.7, k); T[RSZ] = mixn(T[RSZ], 0.25, k); T[REX] = mixn(T[REX], 0.95, k); T[WX] = mixn(T[WX], -0.65, k); T[WY] = mixn(T[WY], 0.75, k); T[LSX] = mixn(T[LSX], 1.2, k); T[LEX] = mixn(T[LEX], 1.2, k); T[LSY] = -0.4 * k; T[G2] = f.two ? k : 0; }
    else { T[RSX] = T[LSX] = mixn(0.2, 1.15, k); T[REX] = T[LEX] = mixn(0.3, 2.0, k); T[RSY] = 0.55 * k; T[LSY] = -0.55 * k; T[HDX] -= 0.15 * k; }
  },
  aim(T, f, u) {
    rest(T, f); carry(T, f); locomote(T, f, false);
    const k = dec(0, 0.28, u);
    if (f.s.weapon === 'bow') { drawBow(T, f, k); T[G2] = ss(0, 0.2, u); T[PULL] = ss(0.18, 0.55, u); T[ARROW] = 1; T[RSX] += 0.01 * sin(u * 30); return; }
    if (f.s.weapon === 'spear') { toKey(T, STRIKE.pole.s, 0, k); stance(T, f, k, 0.03, 0.07); return; }
    if (f.s.weapon !== 'none') { T[RSX] = mixn(T[RSX], 1.35, k); T[REX] = mixn(T[REX], 0.15, k); T[WX] = mixn(T[WX], -1.35, k); T[AIM] = k; T[CHY] += -0.15 * k; if (f.s.shield) shieldUp(T, 0.5 * k); return; }
    // empty hands: arms reaching forward (zombies unevenly, swaying)
    const w = f.zombie ? sin(f.t * 1.9 + f.off) * 0.12 : 0, un = f.zombie ? 0.22 : 0;
    T[RSX] = mixn(T[RSX], 1.42 + w + 0.3 * f.hunch, k); T[LSX] = mixn(T[LSX], 1.42 - un - w + 0.3 * f.hunch, k); T[REX] = mixn(T[REX], 0.2 + un * 0.5, k); T[LEX] = mixn(T[LEX], 0.2 + un * 1.5, k); T[RSZ] = 0.05; T[LSZ] = -0.05; T[RHX] = T[LHX] = f.zombie ? -0.45 : 0; T[JAW] += f.zombie ? 0.12 : 0;
  },
  hurt(T, f, u) {
    rest(T, f); carry(T, f); locomote(T, f, true);
    const k = dec(0, 0.07, u) * mixn(1, 0.25, ss(0.15, 0.6, u)), m = f.side;
    T[CHX] += 0.32 * k; T[SPX] += 0.16 * k; T[SPY] += 0.3 * m * k; T[CHZ] += 0.12 * m * k; T[HDX] += 0.35 * k; T[HDZ] += -0.2 * m * k; T[JAW] += 0.4 * k;
    T[LSX] += -0.5 * k; T[RSX] += -0.35 * k; T[LSZ] -= 0.5 * k; T[RSZ] += 0.45 * k; T[LEX] += 0.6 * k; T[REX] += 0.4 * k; T[G2] *= 1 - k;
    stance(T, f, k, 0.12, 0.08);
  },
  stagger(T, f, u) {   // dizzy, stumbling backwards
    rest(T, f); carry(T, f); locomote(T, f, false);
    const k = dec(0, 0.1, u), a = sin(u * 4.2), b = cos(u * 4.2), im = Math.exp(-u * 5);
    T[CHX] = (0.16 + 0.35 * im + 0.1 * b) * k; T[SPX] = (0.08 + 0.15 * im) * k; T[SPZ] = 0.16 * a * k; T[PRZ] = -0.08 * a * k; T[CHZ] = 0.12 * a * k; T[HDX] = (0.25 - 0.4 * (1 - im)) * k; T[HDZ] = 0.3 * b * k; T[HDY] = 0.2 * a * k;
    T[LSX] = 0.25 - 0.5 * im + 0.2 * b; T[RSX] = 0.2 - 0.5 * im - 0.2 * b; T[LSZ] = -0.65 - 0.2 * a; T[RSZ] = 0.6 - 0.2 * a; T[LEX] = 0.7; T[REX] = 0.8; T[JAW] += 0.25; T[G2] = 0;
    const q = 1 - f.mv; T[PX] = 0.07 * a * q; T[PZ] = (0.1 + 0.03 * b) * k * q; T[PY] = -0.07 * k - 0.02 * abs(b); T[LFZ] += (0.12 + 0.07 * max(0, b)) * q; T[LFY] += 0.05 * max(0, b) * q; T[RFZ] += 0.12 * q; T[RFY] += 0.05 * max(0, -b) * q; T[LFX] -= 0.06 * q; T[RFX] += 0.07 * q;
  },
  roar(T, f, u) {
    rest(T, f); carry(T, f); locomote(T, f, false);
    const a = ss(0, 0.22, u), b = ss(0.22, 0.42, u), sh = b * sin(u * 52) * 0.022, k = a;
    stance(T, f, k, 0.02 - 0.06 * b, 0.05 + 0.06 * b);
    T[CHX] = mixn(T[CHX], mixn(-0.35, 0.3, b) + sh, k); T[SPX] = mixn(T[SPX], mixn(-0.25, 0.14, b), k); T[NKX] = mixn(T[NKX], 0.12 * b, k); T[HDX] = mixn(T[HDX], mixn(-0.25, 0.42, b) + sh, k); T[HDY] = sh; T[HDZ] *= 1 - k; T[JAW] = mixn(T[JAW], 0.85 * b, k);
    T[LSX] = mixn(T[LSX], mixn(0.7, -0.25, b), k); T[RSX] = mixn(T[RSX], mixn(0.7, f.s.weapon === 'none' ? -0.25 : 2.6, b), k); T[LSZ] = mixn(T[LSZ], mixn(0.1, -1.0, b), k); T[RSZ] = mixn(T[RSZ], mixn(-0.1, f.s.weapon === 'none' ? 1.0 : 0.45, b), k); T[LEX] = mixn(T[LEX], mixn(1.6, 0.75, b), k); T[REX] = mixn(T[REX], mixn(1.6, 0.5, b), k); T[LSY] = 0; T[RSY] = 0; T[G2] = 0; T[RSX] += sh; T[LSX] += sh; T[FOLD] = 1 - b; T[FLAP] = 0.2 * sin(u * 9);
  },
  charge(T, f, u) {   // head down, shoulder first
    rest(T, f); carry(T, f); locomote(T, f, !f.s.shield && f.s.weapon === 'none');
    const k = dec(0, 0.2, u);
    T[SPX] += -0.3 * k; T[CHX] += -0.28 * k; T[PRX] += -0.14 * k; T[NKX] += 0.2 * k; T[HDX] += 0.12 * k; T[CHY] += 0.22 * k; T[PY] -= 0.05 * k; stance(T, f, k, -0.1, 0.05);
    if (f.s.shield) shieldUp(T, 0.85 * k); if (f.s.weapon === 'spear') { T[RSX] = 0.1; T[REX] = 1.2; T[AIM] = k; }
    if (f.s.weapon === 'none') { T[LEX] = mixn(T[LEX], 1.9, k); T[REX] = mixn(T[REX], 1.9, k); T[LSX] += 0.3 * k; T[RSX] += 0.3 * k; } T[JAW] += 0.2 * k;
  },
  kneel(T, f, u) {
    rest(T, f); carry(T, f); const k = ss(0, 0.35, u);
    T[PY] = mixn(T[PY], -0.4, k); T[PZ] = 0.06 * k; T[LFZ] = mixn(T[LFZ], -0.3, k); T[RFZ] = mixn(T[RFZ], 0.46, k); T[RFP] = -1.25 * k; T[RFY] = -0.02 * k; T[LFX] -= 0.03 * k; T[SPX] -= 0.16 * k; T[CHX] -= 0.12 * k; T[HDX] -= 0.3 * k; T[HDY] = 0; T[LSX] = mixn(T[LSX], 0.75, k); T[LEX] = mixn(T[LEX], 0.9, k); T[LSY] = -0.2 * k; T[CAPE] = 0.12 * k; if (f.s.weapon === 'spear' || f.s.weapon === 'staff' || f.s.weapon === 'scythe') { T[RSX] += 0.45 * k; T[WX] -= 0.4 * k; }
  },
  cast(T, f, u) {   // gather, then push forward; repeats
    rest(T, f); carry(T, f); locomote(T, f, false);
    const c = u % 1.15, k = dec(0, 0.2, u), a = u < 1.15 ? ss(0, 0.45, c) : 1 - ss(0.62, 0.75, c) * (1 - ss(0.95, 1.15, c)) * 0, p = ss(0.55, 0.68, c) * (1 - ss(0.85, 1.12, c)), sh = 0.02 * sin(f.t * 34) * (1 - p); void a;
    stance(T, f, k, 0.05 - 0.14 * p, 0.05 + 0.03 * p);
    T[CHX] = mixn(0.16, -0.18, p) * k; T[SPX] = mixn(0.08, -0.14, p) * k; T[HDX] = mixn(0.1, 0.12, p); T[JAW] += 0.25 * p; T[HDY] = 0;
    T[LSX] = mixn(T[LSX], mixn(2.1, 1.5, p) + sh, k); T[LSZ] = mixn(T[LSZ], mixn(-0.55, -0.12, p), k); T[LEX] = mixn(T[LEX], mixn(1.1, 0.12, p), k); T[LHX] = mixn(-0.3, -0.9, p) * k;
    if (f.s.weapon === 'none') { T[RSX] = mixn(T[RSX], mixn(2.1, 1.5, p) - sh, k); T[RSZ] = mixn(T[RSZ], mixn(0.55, 0.12, p), k); T[REX] = mixn(T[REX], mixn(1.1, 0.12, p), k); T[RHX] = mixn(-0.3, -0.9, p) * k; }
    else if (f.s.weapon !== 'bow') { T[RSX] = mixn(T[RSX], mixn(2.3, 1.35, p) + sh, k); T[RSZ] = mixn(T[RSZ], 0.35, k); T[REX] = mixn(T[REX], mixn(0.35, 0.2, p), k); T[WX] = mixn(T[WX], mixn(-1.05, -0.9, p), k); T[G2] = 0; }
    T[FOLD] = 1 - 0.7 * k;
  },
  breathe(T, f, u) {   // breath attack: draw in, then lean out with the jaw wide open
    rest(T, f); carry(T, f); locomote(T, f, false);
    const a = ss(0, 0.3, u), b = ss(0.3, 0.48, u), sh = b * sin(u * 44) * 0.014;
    stance(T, f, a, mixn(0.06, -0.12, b), 0.06 + 0.05 * b); T[CHX] = mixn(0.28, -0.28, b) * a + sh; T[SPX] = mixn(0.14, -0.3, b) * a; T[NKX] = mixn(0.1, 0.1, b) * a; T[HDX] = mixn(0.3, 0.38, b) * a + sh; T[HDY] = 0.25 * sin(u * 2.2) * b; T[HDZ] *= 1 - a; T[JAW] = mixn(T[JAW], 0.9, b);
    T[LSX] = mixn(T[LSX], -0.6, a); T[RSX] = mixn(T[RSX], -0.6, a); T[LSZ] = mixn(T[LSZ], -0.6, a); T[RSZ] = mixn(T[RSZ], 0.6, a); T[LEX] = mixn(T[LEX], 0.9, a); T[REX] = mixn(T[REX], 0.9, a); T[G2] = 0; T[FOLD] = 1 - 0.6 * b;
  },
  fly(T, f, u) {
    rest(T, f); carry(T, f); const k = ss(0, 0.3, u), w = f.t * (f.s.wings ? 11 : 3) + f.off, fl = sin(w), v = min(1, f.v / 5);
    T[PY] = (0.12 - 0.035 * cos(w - 0.6)) * k; T[PRX] = (-0.18 - 0.55 * v) * k; T[FK] = k; T[LTX] = 0.25 * k + 0.05 * fl; T[RTX] = -0.05 * k; T[LKX] = -0.75 * k; T[RKX] = -0.5 * k; T[LAX] = T[RAX] = -0.6 * k; T[LTZ] = -0.08; T[RTZ] = 0.08;
    T[SPX] = 0.08 * k; T[HDX] = (0.1 + 0.4 * v) * k; T[LSZ] -= 0.35 * k; T[RSZ] += 0.3 * k; T[FOLD] = 1 - k; T[FLAP] = 0.62 * fl + 0.1; T[CAPE] = 0.3;
  },
  climb(T, f, u) {
    rest(T, f); const k = dec(0, 0.2, u), w = u * 6.2 + f.off, a = sin(w), b = -a; T[G2] = 0; if (f.s.weapon !== 'none') carry(T, f);
    T[PRX] = -0.12 * k; T[PY] = -0.02 + 0.03 * abs(cos(w)) * k; T[PRZ] = 0.07 * a * k; T[SPZ] = -0.1 * a * k; T[CHX] = 0; T[SPX] = 0; T[HDX] = 0.45 * k; T[HDY] = 0.15 * a;
    T[LSX] = mixn(T[LSX], 2.55 + 0.42 * a, k); T[RSX] = mixn(T[RSX], 2.55 + 0.42 * b, k); T[LEX] = mixn(T[LEX], 0.75 - 0.6 * a, k); T[REX] = mixn(T[REX], 0.75 - 0.6 * b, k); T[LSZ] = -0.12; T[RSZ] = 0.12; T[LHX] = T[RHX] = 0.4 * k;
    T[FK] = k; T[LTX] = 0.75 + 0.55 * b; T[RTX] = 0.75 + 0.55 * a; T[LKX] = -1.25 - 0.45 * b; T[RKX] = -1.25 - 0.45 * a; T[LTZ] = -0.16; T[RTZ] = 0.16; T[LAX] = T[RAX] = 0.3;
  },
  crawl(T, f, u) {   // dragging itself along the floor with its arms
    rest(T, f); if (f.s.weapon !== 'none') carry(T, f); const k = ss(0, 0.4, u), p = f.cr, a = sin(p), b = -a; T[G2] = 0;
    T[PY] = mixn(T[PY], -0.95 + f.lie, k); T[PZ] = 0.1 * k; T[PRX] = mixn(T[PRX], -1.42, k); T[PRY] = 0.1 * a * k; T[PRZ] = 0.1 * a * k; T[SPX] = 0.24 * k; T[CHX] = 0.2 * k; T[SPY] = 0; T[CHY] = 0; T[SPZ] = 0.14 * a * k; T[CHZ] = 0.1 * a * k; T[NKX] = 0.42 * k; T[HDX] = 0.45 * k; T[HDY] = 0.2 * a; T[HDZ] = 0.15 * a;
    T[LSX] = mixn(T[LSX], 2.15 + 0.5 * a, k); T[RSX] = mixn(T[RSX], 2.15 + 0.5 * b, k); T[LEX] = mixn(T[LEX], 0.75 - 0.6 * a, k); T[REX] = mixn(T[REX], 0.75 - 0.6 * b, k); T[LSZ] = -0.42 * k; T[RSZ] = 0.42 * k; T[LSY] = -0.3 * k; T[RSY] = 0.3 * k; T[LHX] = T[RHX] = -0.2 * k;
    T[FK] = k; T[LTX] = -0.13 + 0.05 * b; T[RTX] = -0.13 + 0.05 * a; T[LKX] = -0.04 - 0.05 * a; T[RKX] = -0.03; T[LTZ] = -0.16; T[RTZ] = 0.2; T[LAX] = T[RAX] = -1.2; T[JAW] += 0.2 * k; T[WX] = mixn(T[WX], -1.2, k);
  },
  dead(T, f, u) { FALL[f.fall](T, f, u); },
};
HUMAN.walk = HUMAN.idle;

const bounce = (u, t0, t1, a) => (u > t0 && u < t1 ? a * sin(PI * (u - t0) / (t1 - t0)) : 0);
/** Three ways to go down. All end flat; f.gy[] is measured from the mesh so the body rests on the floor. */
const FALL = [
  (T, f, u) => {   // backwards
    rest(T, f); const b = dec(0, 0.14, u), k = acc(0.08, 0.6, u), e = ss(0.1, 0.5, u), land = ss(0.5, 0.75, u), rx = PI / 2 * k - bounce(u, 0.6, 0.82, 0.09);
    T[PRX] = rx; T[PY] = -0.12 * b * (1 - k) - (0.95 - f.gy[0]) * (1 - cos(rx) * (1 - 0.25 * k)); T[PZ] = 0.62 * sin(rx); T[PX] = 0; T[PRZ] = 0.06 * k; T[FK] = ss(0.12, 0.4, u);
    T[LTX] = mixn(0.5, 0.62, land); T[LKX] = mixn(-0.7, -1.3, land); T[LAX] = 0.0; T[RTX] = mixn(0.75, -0.04, land); T[RKX] = mixn(-0.6, -0.1, land); T[RAX] = -0.5 * land; T[LTZ] = -0.16; T[RTZ] = 0.3;
    T[SPX] = 0.2 * e * (1 - land); T[CHX] = mixn(0.25 * e, 0.0, land); T[NKX] = mixn(-0.35 * e, 0.05, land); T[HDX] = mixn(-0.3 * e, 0.08, land); T[HDY] = 0.55 * land; T[HDZ] = 0.15 * land; T[JAW] = 0.35;
    T[LSX] = mixn(mixn(T[LSX], 1.2, b), -0.16, ss(0.3, 0.62, u)); T[RSX] = mixn(mixn(T[RSX], 1.0, b), -0.14, ss(0.3, 0.66, u)); T[LSZ] = mixn(-0.5, -1.25, e); T[RSZ] = mixn(0.5, 0.8, e); T[LSY] = 0; T[RSY] = -1.2 * land; T[LEX] = mixn(0.7, 0.35, land); T[REX] = mixn(0.7, 0.65, land); T[DROP] = ss(0.02, 0.5, u); T[FOLD] = 0.4;
  },
  (T, f, u) => {   // to the knees, then on the face
    rest(T, f); const kn = ss(0, 0.32, u), k = acc(0.3, 0.72, u), land = ss(0.62, 0.85, u), rx = -0.12 * kn - (PI / 2 - 0.12) * k + bounce(u, 0.72, 0.9, 0.06);
    T[PRX] = rx; T[PY] = mixn(-0.42 * kn, -0.95 + f.gy[1], k); T[PZ] = -0.45 * k; T[PX] = 0; T[FK] = 1; T[LTX] = mixn(0.12 * kn, -0.02, k); T[RTX] = mixn(-0.05 * kn, 0.05, k); T[LKX] = mixn(-1.55 * kn, -0.12, k); T[RKX] = mixn(-1.45 * kn, -0.35, k); T[LAX] = mixn(-0.9 * kn, -1.3, k); T[RAX] = mixn(-0.9 * kn, -1.2, k); T[LTZ] = -0.14; T[RTZ] = 0.24;
    T[SPX] = mixn(-0.25 * kn, 0.02, land); T[CHX] = mixn(-0.2 * kn, 0.03, land); T[NKX] = mixn(-0.3 * kn, 0.12, land); T[HDX] = mixn(-0.35 * kn, 0.1, land); T[HDY] = mixn(0, 1.15, land); T[HDZ] = 0.1 * land; T[JAW] = 0.3;
    T[LSX] = mixn(mixn(T[LSX], 0.1, kn), 0.12, k); T[RSX] = mixn(mixn(T[RSX], 0.1, kn), 0.12, k); T[LSZ] = mixn(-0.25, -2.35, ss(0.35, 0.72, u)); T[RSZ] = mixn(0.25, 0.65, k); T[LSY] = 0.9 * k; T[RSY] = 1.5 * k; T[LEX] = mixn(0.2, 0.7, k); T[REX] = mixn(0.2, 0.6, k); T[DROP] = ss(0.02, 0.5, u); T[FOLD] = 0.4;
  },
  (T, f, u) => {   // spun round and thrown down on the back
    rest(T, f); const b = dec(0, 0.16, u), k = acc(0.1, 0.62, u), land = ss(0.52, 0.8, u), m = f.side, rx = PI / 2 * k - bounce(u, 0.62, 0.84, 0.08);
    T[PRY] = m * 2.1 * dec(0, 0.66, u); T[PRX] = rx; T[PY] = -0.1 * b * (1 - k) - (0.95 - f.gy[2]) * (1 - cos(rx) * (1 - 0.25 * k)); const y = T[PRY]; T[PX] = 0.45 * sin(y) * sin(rx); T[PZ] = 0.45 * cos(y) * sin(rx) + 0.1 * k; T[FK] = ss(0.1, 0.36, u);
    T[LTX] = mixn(0.7, -0.04, land); T[RTX] = mixn(0.25, 0.5, land); T[LKX] = mixn(-0.8, -0.14, land); T[RKX] = mixn(-0.9, -1.1, land); T[RAX] = 0; T[LAX] = -0.5 * land; T[LTZ] = -0.32; T[RTZ] = 0.05;
    T[SPY] = 0.4 * m * b * (1 - land); T[CHX] = 0.18 * b * (1 - land); T[NKX] = 0.05; T[HDX] = mixn(0.3 * b, 0.1, land); T[HDY] = -0.6 * m * land; T[JAW] = 0.35; T[LSX] = mixn(0.6 * b, -0.15, k); T[RSX] = mixn(-0.3 * b, -0.14, k); T[LSZ] = mixn(-0.9 * b - 0.1, -0.95, k); T[RSZ] = mixn(1.2 * b, 1.9, k); T[LSY] = 1.3 * land; T[RSY] = 0; T[LEX] = mixn(0.8, 0.6, land); T[REX] = mixn(0.5, 0.5, land); T[DROP] = ss(0.0, 0.45, u); T[FOLD] = 0.4;
  },
];
const FADE = { attack: 0.045, sweep: 0.08, hurt: 0.05, stagger: 0.09, dead: 0.1, windup: 0.14, block: 0.12, roar: 0.16, charge: 0.18, cast: 0.16, breathe: 0.18, aim: 0.2, idle: 0.24, walk: 0.24, crawl: 0.3, climb: 0.22, kneel: 0.25, fly: 0.3 };

const T = new Float32Array(NCH), O = new Float32Array(NCH);
const _P = new THREE.Vector3(), _ax = new THREE.Vector3();
/** Two-bone leg: thigh and knee angles that put the ankle at a point given in the pelvis frame. Result in _leg. */
const _leg = [0, 0, 0];
function solveLeg(vx, vy, vz, a, b) {
  let d = Math.hypot(vx, vy, vz); const D = min(d, (a + b) * 0.9995); d = max(d, 1e-4);
  const kn = Math.acos(clamp((a * a + b * b - D * D) / (2 * a * b), -1, 1)), al = Math.acos(clamp((a * a + D * D - b * b) / (2 * a * D), -1, 1));
  _leg[0] = Math.asin(clamp(-vz / d, -1, 1)) + al; _leg[1] = Math.atan2(vx, max(0.02, -vy)); _leg[2] = -(PI - kn);
}
/** Bend an arm so that its hand reaches a point given in the chest frame. */
function reachArm(shoulder, elbow, P, k, side, ex) {
  const sx = shoulder.position; _v.copy(P).sub(sx); let d = _v.length(); const D = clamp(d, abs(UPPER - FORE) + 0.02, (UPPER + FORE) * 0.998);
  const fl = PI - Math.acos(clamp((UPPER * UPPER + FORE * FORE - D * D) / (2 * UPPER * FORE), -1, 1));
  _v.multiplyScalar(1 / max(d, 1e-4));
  _v2.set(0, -UPPER - FORE * cos(fl), -FORE * sin(fl)).normalize();
  _q2.setFromUnitVectors(_v2, _v);
  _v3.set(0, -1, 0).applyQuaternion(_q2).addScaledVector(_v, -_v3.dot(_v));            // where the elbow points now...
  _v4.set(side * 0.55, -0.8, 0.25).addScaledVector(_v, -(side * 0.55 * _v.x - 0.8 * _v.y + 0.25 * _v.z));   // ...and where it should
  if (_v3.lengthSq() > 1e-6 && _v4.lengthSq() > 1e-6) { const an = Math.atan2(_ax.crossVectors(_v3, _v4).dot(_v), _v3.dot(_v4)); _q3.setFromAxisAngle(_v, an); _q2.premultiply(_q3); }
  if (k > 0.999) shoulder.quaternion.copy(_q2); else shoulder.quaternion.slerp(_q2, k);
  elbow.rotation.x = mixn(ex, fl, k);
}

class HumanFig {
  constructor(built, s) {
    const { list, map, skeleton } = built.rig.create();
    this.b = map; this.skeleton = skeleton; this.rootBone = list[0]; this.built = built; this.s = s; this.d = built.d;
    for (const n of ['hip', 'sp', 'ch', 'nk', 'hd']) map[n].rotation.order = 'YXZ';
    map.tL.rotation.order = map.tR.rotation.order = 'ZXY'; map.aL.rotation.order = map.aR.rotation.order = 'XZY';
    this.zombie = s.body === 'zombie'; this.two = !s.shield && !s.offhand && (s.weapon === 'greatsword' || s.weapon === 'scythe' || (s.weapon === 'axe' && true)); this.fists = s.weapon === 'none' && !this.zombie && s.body !== 'skeleton';
    this.style = styleOf(this); this.hunch = (this.zombie ? 0.55 : s.body === 'skeleton' ? 0.16 : 0) + (s.hunch ? 0.55 : 0); this.calm = this.zombie ? 0.4 : 1; this.br = this.zombie ? 1.2 : s.fat ? 1.35 : 1.7;
    this.off = Math.random() * 20; this.ph = Math.random(); this.v = 0; this.mv = 0; this.run = 0; this.S = 0.5; this.sf = 0.6; this.lean = 0; this.crouch = 0; this.cr = 0; this.t = 0; this.u = 0; this.side = 1; this.fall = 0; this.lie = 0.2;
    map.hd.scale.setScalar(HEAD * this.d.head * (1 + max(0, s.bulk - 1) * 0.14 + (s.fat ? 0.05 : 0))); map.nk.position.y -= 0.03;
    this.gy = built.gy; this.sw = [0, 0, 0]; this.swv = [0, 0, 0];
    this.poses = HUMAN; this.dropFrom = null;
    const wp = map.wp; if (wp) { this.wp0 = wp.position.clone(); const k = s.weapon === 'bow' ? 'L' : 'R'; this.chain = [map['h' + k], map['f' + k], map['a' + k], map.ch, map.sp, map.hip]; }      // from the weapon hand to the hips
  }
  motion(dt) { gait(this, dt); this.cr += dt * (1.2 + this.v * 3.2); }
  begin(pose) { if (pose === 'dead') this.fall = this.nextFall(); if (pose === 'hurt') this.side = -this.side; }
  nextFall() { this.deaths = (this.deaths || 0) + 1; const n = (this.s.v + this.deaths) % 3; this.side = (this.s.v & 1) ? 1 : -1; return n; }
  apply(O, dt) {
    const b = this.b, d = this.d;
    b.hip.position.set(O[PX], Y.hip + O[PY], O[PZ]); b.hip.rotation.set(O[PRX], O[PRY], O[PRZ]);
    b.sp.rotation.set(O[SPX], O[SPY], O[SPZ]); b.ch.rotation.set(O[CHX], O[CHY], O[CHZ]); b.nk.rotation.set(O[NKX], O[NKY], O[NKZ]); b.hd.rotation.set(O[HDX], O[HDY], O[HDZ]); b.jw.rotation.x = -O[JAW];
    if (this.s.offhand) {   // the glass is held up in front of the shoulder, level, and he takes a sip now and then
      const k = 1 - min(1, O[DROP] * 3), c = (this.t + this.off) % 6.5, sip = this.pose === 'idle' || this.pose === 'walk' ? ss(0, 0.45, c) * (1 - ss(1.3, 1.8, c)) : 0, f = this.s.fat ? 0.18 : 0;
      b.aL.rotation.set(mixn(O[LSX], 0.5 + f + 0.5 * sip, k * 0.88), mixn(O[LSY], -0.15 - 0.55 * sip, k), mixn(O[LSZ], -0.34 - f, k * 0.88)); b.fL.rotation.x = mixn(O[LEX], 1.5 + 0.62 * sip, k * 0.9); b.hL.rotation.x = mixn(O[LHX], 0, k);
      _q2.copy(b.hip.quaternion).multiply(b.sp.quaternion).multiply(b.ch.quaternion).multiply(b.aL.quaternion).multiply(b.fL.quaternion).multiply(b.hL.quaternion).invert();
      b.gl.quaternion.copy(_q2).multiply(_q3.setFromEuler(_e.set(-0.75 * sip + 0.05 * sin(this.t * 3.1), 0, 0.05 * sin(this.t * 2.3), 'XYZ'))); b.gl.scale.setScalar(k > 0.05 ? 1 : 0.001);
    } else { b.aL.rotation.set(O[LSX], O[LSY], O[LSZ]); b.fL.rotation.x = O[LEX]; b.hL.rotation.x = O[LHX]; }
    b.aR.rotation.set(O[RSX], O[RSY], O[RSZ]); b.fR.rotation.x = O[REX]; b.hR.rotation.x = O[RHX];
    // legs
    _q.copy(b.hip.quaternion).invert();
    this.leg(b.tL, b.sL, b.oL, -d.hx, O, LFX, LTX); this.leg(b.tR, b.sR, b.oR, d.hx, O, RFX, RTX);
    // weapon, second hand
    const wp = b.wp;
    if (wp) {
      wp.position.copy(this.wp0); wp.rotation.set(O[WX], O[WY], O[WZ]);
      const bow = this.s.weapon === 'bow';
      if (O[AIM] > 0.01) {   // point it straight ahead, whatever the body does
        _q2.copy(b.hip.quaternion).multiply(b.sp.quaternion).multiply(b.ch.quaternion); if (bow) _q2.multiply(b.aL.quaternion).multiply(b.fL.quaternion).multiply(b.hL.quaternion); else _q2.multiply(b.aR.quaternion).multiply(b.fR.quaternion).multiply(b.hR.quaternion);
        _q2.invert(); if (bow) _q2.multiply(_q3.setFromAxisAngle(_ax.set(1, 0, 0), PI / 2)); wp.quaternion.slerp(_q2, O[AIM]);
      }
      if (bow) { const y = 0.44 * O[PULL]; b.st.position.y = y; b.ar.scale.setScalar(O[ARROW] > 0.5 ? 1 : 0.001); }
      if (O[G2] > 0.01 && O[DROP] < 0.01) {
        if (bow) _P.set(0.0, 0.09 + 0.44 * max(0, O[PULL]), 0); else _P.set(0, 0, HAND2[this.s.weapon] ?? 0.2);
        const S = this.chain; _P.applyQuaternion(wp.quaternion).add(wp.position); for (let i = 0; i < 3; i++) _P.applyQuaternion(S[i].quaternion).add(S[i].position);
        if (bow) reachArm(b.aR, b.fR, _P, O[G2], 1, O[REX]); else reachArm(b.aL, b.fL, _P, O[G2], -1, O[LEX]);
      }
      if (O[DROP] > 0.001) this.dropWeapon(O[DROP]);
    }
    if (b.c1) this.cape(O, dt);
    if (b.wL) { const fo = O[FOLD], fl = O[FLAP]; b.wR.rotation.set(0, -1.05 * fo - 0.25, 0.12 * fo + fl); b.wL.rotation.set(0, 1.05 * fo + 0.25, -0.12 * fo - fl); b.vR.rotation.set(0, 0.35 * fo, -0.95 * fo + fl * 0.55); b.vL.rotation.set(0, -0.35 * fo, 0.95 * fo - fl * 0.55); }
  }
  leg(th, sh, ft, hx, O, F, A) {
    const p = O[F + 3], fk = O[FK], hip = this.b.hip;
    let tx = 0, tz = 0, kx = 0, ax = 0;
    if (fk < 0.999) {
      // the ankle rides up when the heel or toe lifts
      const ay = Y.ank + O[F + 1] + (p < 0 ? 0.15 * sin(-p) - 0.09 * (1 - cos(p)) : 0.06 * sin(p)), az = O[F + 2] + (p < 0 ? -0.14 * (1 - cos(p)) - 0.05 * sin(-p) : 0);
      _v.set(O[F] - hip.position.x, ay - hip.position.y, az - hip.position.z).applyQuaternion(_q); _v.x -= hx; _v.y -= Y.leg - Y.hip;
      solveLeg(_v.x, _v.y, _v.z, THIGH, SHIN); tx = _leg[0]; tz = _leg[1]; kx = _leg[2]; ax = p - (tx + kx + O[PRX]);
    }
    if (fk > 0.001) { tx = mixn(tx, O[A], fk); tz = mixn(tz, O[A + 1], fk); kx = mixn(kx, O[A + 2], fk); ax = mixn(ax, O[A + 3], fk); }
    th.rotation.set(tx, 0, tz); sh.rotation.x = kx; ft.rotation.x = clamp(ax, -1.4, 0.9); if (this.zombie && hx > 0) ft.rotation.y = -0.45 * (1 - fk);
  }
  cape(O, dt) {
    const v = this.v, bend = O[SPX] + O[CHX], lying = O[DROP], h = min(dt, 0.05), k = this.sw, q = this.swv, st = min(4, v), w = sin(this.t * (2 + st * 1.6) + this.off);
    // hangs from the shoulders, streams out with speed; when the chest leans forward the cloth folds at the waist
    const lean = min(0, bend), tilt = O[PRX] + max(0, bend), base = 0.05 + O[CAPE] + min(1.0, v * 0.15) + w * (0.02 + st * 0.018);
    for (let i = 0; i < 3; i++) {
      const tg = lying > 0 ? (i ? 0 : -0.06) : i === 0 ? clamp(base + lean * 0.3 + tilt * 0.9, -0.12, 1.3) : clamp((i === 1 ? lean * 0.7 : 0) + max(0, k[0]) * 0.15 + sin(this.t * (2.3 + v) + this.off - i * 1.1) * (0.02 + st * 0.025) + min(0.25, v * 0.03), -0.9, 0.6);
      q[i] += ((tg - k[i]) * 90 - q[i] * 13) * h; k[i] += q[i] * h;
    }
    const b = this.b; b.c1.rotation.x = -k[0]; b.c2.rotation.x = -k[1]; b.c3.rotation.x = -k[2];
  }
  /** The weapon slips out of the dead hand and ends flat on the floor beside the body. */
  dropWeapon(k) {
    const wp = this.b.wp, chain = this.chain;
    wp.position.copy(this.wp0); wp.quaternion.setFromEuler(_e.set(O[WX], O[WY], O[WZ], 'XYZ')); _m.compose(wp.position, wp.quaternion, _one); _m2.identity();
    for (let i = 0; i < chain.length; i++) { const n = chain[i]; _m.premultiply(n.matrix.compose(n.position, n.quaternion, _one)); _m2.premultiply(n.matrix); }
    _m.decompose(_v, _q2, _v2); const sd = this.s.weapon === 'bow' ? -1 : 1;
    _v3.set(sd * 0.62, (LIE[this.s.weapon] || 0.03) + 0.75 * max(0, sin(PI * min(1, k * 1.0)) * (1 - k)), 0.25); _q3.setFromEuler(_e.set(0, -sd * 0.7, sd * PI / 2, 'YXZ')); void _v2;
    _v.lerp(_v3, k); _q2.slerp(_q3, k); _m.compose(_v, _q2, _one); _m2.invert().multiply(_m); _m2.decompose(wp.position, wp.quaternion, _v4);
  }
}

// ------------------------------------------------------------------ four legs: beast and dragon
function quadRig(P) {
  const r = new Rig();
  r.add('hip', null, ...P.hip).add('sp', 'hip', ...P.sp).add('ch', 'sp', ...P.ch);
  P.neck.forEach((p, i) => r.add('n' + (i + 1), i ? 'n' + i : 'ch', ...p)); r.add('hd', 'n' + P.neck.length, ...P.hd).add('jw', 'hd', ...P.jw);
  P.tail.forEach((p, i) => r.add('t' + (i + 1), i ? 't' + i : 'hip', ...p));
  for (const [k, x] of [['L', -1], ['R', 1]]) {
    const [fx, fy, fz] = P.fj, [hx, hy, hz] = P.hj;
    r.add('a' + k, 'ch', x * fx, fy, fz).add('f' + k, 'a' + k, x * fx, fy - P.up, fz).add('p' + k, 'f' + k, x * fx, fy - P.up - P.fo, fz);
    r.add('h' + k, 'hip', x * hx, hy, hz).add('s' + k, 'h' + k, x * hx, hy - P.th, hz).add('m' + k, 's' + k, x * hx, hy - P.th - P.sh, hz).add('q' + k, 'm' + k, x * hx, hy - P.th - P.sh - P.mt, hz);
  }
  return r;
}
const BEAST = { hip: [0, 0.8, 0.4], sp: [0, 0.8, 0.1], ch: [0, 0.79, -0.2], neck: [[0, 0.85, -0.44], [0, 0.94, -0.57]], hd: [0, 1.01, -0.68], jw: [0, 0.985, -0.755], tail: [[0, 0.86, 0.58], [0, 0.82, 0.8], [0, 0.78, 1.0]],
  fj: [0.13, 0.7, -0.3], hj: [0.115, 0.74, 0.42], up: 0.335, fo: 0.36, th: 0.32, sh: 0.31, mt: 0.25, af: 0.055, ah: 0.055, beta: 0.42, fz: -0.33, hz: 0.42, sway: 1 };
const DRAGON = { hip: [0, 1.95, 0.95], sp: [0, 2.0, 0.25], ch: [0, 2.0, -0.55], neck: [[0, 2.3, -1.15], [0, 2.68, -1.42], [0, 3.05, -1.6], [0, 3.38, -1.8]], hd: [0, 3.62, -2.08], jw: [0, 3.52, -2.25],
  tail: [[0, 1.98, 1.6], [0, 1.96, 2.2], [0, 1.94, 2.8], [0, 1.92, 3.4], [0, 1.9, 4.0], [0, 1.88, 4.6]], fj: [0.52, 1.72, -0.75], hj: [0.5, 1.8, 0.95], up: 0.82, fo: 0.82, th: 0.95, sh: 0.88, mt: 0.52, af: 0.16, ah: 0.14, beta: 0.45, fz: -0.85, hz: 0.95, sway: 0.5 };

function quadLegs(g, I, P, K, o) {      // K = thickness scale, o = colors
  for (const [k, x] of [['L', -1], ['R', 1]]) {
    g.at(0, 0, 0, 0, 0, 0, x, 1, 1);
    const [fx, fy, fz] = P.fj, [hx, hy, hz] = P.hj, r = (y, a, b, c, bk = b, z = 0, X = fx, Z = fz) => [y, a * K, b * K, bk * K, { b: c, x: X, z: Z + z }];
    const A = I['a' + k], F = I['f' + k], W = I['p' + k], e = fy - P.up, w = e - P.fo, L = P.up, M1 = P.fo;
    g.loft([r(fy + 0.32 * L, 0.05, 0.08, [I.ch, 0.8, A, 0.2]), r(fy + 0.1 * L, 0.088, 0.125, [I.ch, 0.4, A, 0.6]), r(fy - 0.25 * L, 0.084, 0.11, [A, 1]), r(fy - 0.68 * L, 0.062, 0.075, [A, 0.9, F, 0.1]), r(e, 0.05, 0.056, [A, 0.5, F, 0.5]), r(e - 0.18 * M1, 0.048, 0.054, [F, 1]), r(e - 0.6 * M1, 0.034, 0.038, [F, 1]), r(w + 0.02, 0.037, 0.04, [F, 0.6, W, 0.4]), r(w - P.af * 0.5, 0.042, 0.05, [W, 1])], { ...o.leg, n: 8, cap: 0 });
    const B = I['h' + k], S = I['s' + k], Q = I['m' + k], V = I['q' + k], kn = hy - P.th, ho = kn - P.sh, pa = ho - P.mt, q = (y, a, b, c, bk, z) => r(y, a, b, c, bk, z, hx, hz);
    g.loft([q(hy + 0.3 * P.th, 0.06, 0.1, [I.hip, 0.8, B, 0.2]), q(hy, 0.098, 0.15, [I.hip, 0.3, B, 0.7], 0.14), q(hy - 0.4 * P.th, 0.09, 0.125, [B, 1], 0.12), q(hy - 0.8 * P.th, 0.064, 0.075, [B, 0.85, S, 0.15]), q(kn, 0.052, 0.062, [B, 0.5, S, 0.5]), q(kn - 0.25 * P.sh, 0.05, 0.05, [S, 1], 0.062), q(kn - 0.75 * P.sh, 0.031, 0.034, [S, 1]), q(ho, 0.032, 0.036, [S, 0.5, Q, 0.5], 0.05, 0.005), q(ho - 0.3 * P.mt, 0.028, 0.032, [Q, 1]), q(pa + 0.02, 0.034, 0.038, [Q, 0.6, V, 0.4]), q(pa - P.ah * 0.5, 0.04, 0.046, [V, 1])], { ...o.leg, n: 8, cap: 0 });
    for (const [X, y, z, bn, s] of [[fx, w - P.af, fz, W, 1.08], [hx, pa - P.ah, hz, V, 1]]) {     // paws and claws
      const h = (bn === W ? P.af : P.ah), u = K * s;
      g.skin([[0.055, 0.03, 0.5], [0.02, 0.046, 1.05], [-0.05, 0.056, 0.95], [-0.1, 0.05, 0.6], [-0.125, 0.03, 0.35]].map(([dz, hw, hh]) => { const p = []; for (let j = 0; j < 8; j++) { const a = (j + 0.5) / 8 * TAU; p.push([X + cos(a) * hw * u, y + max(0.004, h * 0.55 * hh + sin(a) * h * 0.62 * hh), z + dz * u]); } return { p }; }), { ...o.leg, c: o.paw, b: [bn, 1] });
      for (let i = -1; i <= 1; i++) g.tube([[X + i * 0.03 * u, y + h * 0.42, z - 0.105 * u], [X + i * 0.034 * u, y + h * 0.36, z - 0.15 * u], [X + i * 0.036 * u, y + 0.004, z - 0.18 * u]], [0.014 * u, 0.011 * u, 0.002 * u], { c: o.claw, m: M.bone, n: 5, b: [bn, 1], up: [0, 1, 0] });
    }
    g.reset();
  }
}
/** Weights along the spine: list of [z, bone] control points. */
const along = (pts) => (x, y, z) => { if (z >= pts[0][0]) return [pts[0][1], 1]; for (let i = 1; i < pts.length; i++) if (z >= pts[i][0]) { const k = ss(pts[i - 1][0], pts[i][0], z); return [pts[i - 1][1], 1 - k, pts[i][1], k]; } return [pts[pts.length - 1][1], 1]; };

function buildBeast(s) {
  const P = BEAST, rig = quadRig(P), I = rig.i, g = new Geo(), fur = mul(mixc(lift(s.color), '#ffffff', 0.05), 1.25), belly = s.skin ? C(s.skin) : mixc(fur, '#d8c8b0', 0.3), dark = mul(fur, 0.5), w = s.bulk ** 0.8 * (s.fat ? 1.25 : 1), bone = C(BONE), zom = s.ragged;
  const spine = along([[0.55, I.hip], [0.3, I.hip], [0.1, I.sp], [-0.12, I.ch], [-0.34, I.ch], [-0.46, I.n1], [-0.58, I.n2], [-0.7, I.hd]]);
  const body = [[0.62, 0.8, 0.04, 0.05], [0.56, 0.8, 0.105, 0.115], [0.42, 0.8, 0.142, 0.165], [0.22, 0.79, 0.126, 0.145], [0.03, 0.775, 0.135, 0.165], [-0.15, 0.755, 0.158, 0.212], [-0.31, 0.77, 0.16, 0.222], [-0.43, 0.835, 0.135, 0.185], [-0.53, 0.91, 0.112, 0.145], [-0.63, 0.985, 0.09, 0.11], [-0.7, 1.02, 0.075, 0.08]];
  g.tube(body.map(([z, y]) => [0, y, z]), body.map((r) => [r[2] * w, r[3] * (0.6 + 0.4 * w)]), { n: 10, up: [0, 1, 0], c: fur, m: M.cloth, b: spine });
  g.tube([[0, 0.7, 0.3], [0, 0.655, 0.0], [0, 0.6, -0.2], [0, 0.64, -0.38], [0, 0.76, -0.51]], [[0.05 * w, 0.03], [0.085 * w, 0.045], [0.1 * w, 0.055], [0.09 * w, 0.06], [0.05 * w, 0.06]], { n: 8, up: [0, 1, 0], c: belly, b: spine });
  // shaggy ruff and a crest along the back
  const tuft = (x, y, z, dx, dy, dz, r, c, b) => g.tube([[x, y, z], [x + dx * 0.6, y + dy * 0.6, z + dz * 0.45], [x + dx, y + dy, z + dz]], [r, r * 0.75, 0.003], { n: 4, c, b: b || spine });
  for (let ring = 0; ring < 3; ring++) for (let i = 0; i < 9; i++) { const a = -0.55 + i / 8 * (PI + 1.1), z = -0.36 - ring * 0.095, yy = 0.79 + ring * 0.072, r = (0.165 - ring * 0.022) * (0.5 + 0.5 * w), q = 1 + ((i * 7 + ring * 3) % 4) * 0.12; tuft(cos(a) * r, yy + sin(a) * r * 1.15, z, cos(a) * 0.05 * q, sin(a) * 0.055 * q, 0.14 * q, 0.042, mul(fur, 0.62 + ((i + ring) % 3) * 0.14)); }
  for (let i = 0; i < 8; i++) { const z = -0.14 + i * 0.095, y = 0.955 - i * 0.004 - (i > 2 && i < 6 ? 0.03 : 0); if (s.spikes) g.tube([[0, y - 0.03, z], [0, y + 0.05, z + 0.02], [0, y + 0.15 - i * 0.008, z + 0.07]], [0.026, 0.018, 0.002], { n: 5, c: s.metal !== '#a3acb8' ? s.metal : BONE, m: M.bone, b: spine }); else tuft(0, y - 0.02, z, (i % 2 - 0.5) * 0.03, 0.055, 0.1, 0.034, dark); }
  for (const x of [-1, 1]) for (let i = 0; i < 3; i++) tuft(x * 0.11 * w, 0.72 + i * 0.05, 0.5 + i * 0.02, x * 0.03, -0.04, 0.09, 0.036, mul(fur, 0.75));
  quadLegs(g, I, P, 0.6 + 0.4 * w, { leg: { c: fur, m: M.cloth }, paw: dark, claw: '#1c1815' });
  // tail
  g.tube([[0, 0.86, 0.55], [0, 0.85, 0.68], [0, 0.82, 0.84], [0, 0.78, 1.0], [0, 0.755, 1.12], [0, 0.74, 1.2]], [0.034, 0.04, 0.052, 0.05, 0.034, 0.003], { n: 7, up: [0, 1, 0], cs: [fur, fur, mul(fur, 0.8), mul(fur, 0.65), dark, dark], bs: [[I.hip, 0.4, I.t1, 0.6], [I.t1, 1], [I.t1, 0.4, I.t2, 0.6], [I.t2, 0.5, I.t3, 0.5], [I.t3, 1], [I.t3, 1]] });
  // head
  const H = [I.hd, 1], J = [I.jw, 1], m = M.cloth;
  g.tube([[0, 1.03, -0.64], [0, 1.045, -0.7], [0, 1.05, -0.78], [0, 1.03, -0.85], [0, 1.005, -0.9], [0, 0.995, -0.98], [0, 0.99, -1.04]], [[0.07, 0.07], [0.098, 0.088], [0.096, 0.082], [0.068, 0.06], [0.05, 0.043], [0.044, 0.036], [0.026, 0.022]], { n: 10, up: [0, 1, 0], b: H, m, cs: [fur, fur, fur, mul(fur, 0.9), mul(fur, 0.75), mul(fur, 0.6), mul(fur, 0.5)] });
  g.ell(0, 1.008, -1.05, 0.02, 0.016, 0.014, { c: '#15100e', m: M.wet, b: H, n: 6, k: 4 });
  g.tube([[0, 0.985, -0.74], [0, 0.965, -0.82], [0, 0.96, -0.93], [0, 0.965, -1.0]], [[0.06, 0.028], [0.05, 0.024], [0.036, 0.018], [0.018, 0.01]], { n: 8, up: [0, 1, 0], b: J, c: mul(fur, 0.7), m });
  g.box(0, 0.974, -0.88, 0.056, 0.012, 0.2, { c: '#7a1c1c', m: M.wet, b: J, top: [0.9, 0.95] }); g.box(0, 0.982, -0.9, 0.06, 0.012, 0.16, { c: '#3a0c0c', m: M.wet, b: H });
  for (const x of [-1, 1]) {
    for (let i = 0; i < 4; i++) { const z = -0.88 - i * 0.043, big = i === 2 ? 1.9 : 1; g.tube([[x * (0.036 - i * 0.004), 0.985, z], [x * (0.036 - i * 0.004), 0.985 - 0.02 * big, z - 0.004]], [0.0085, 0.0015], { n: 4, c: '#efe8d2', m: M.bone, b: H }); g.tube([[x * (0.03 - i * 0.003), 0.965, z - 0.016], [x * (0.03 - i * 0.003), 0.965 + 0.017 * big, z - 0.018]], [0.007, 0.0015], { n: 4, c: '#e2d9bd', m: M.bone, b: J }); }
    g.ell(x * 0.058, 1.062, -0.83, 0.02, 0.014, 0.018, { c: s.eyes || '#ffcf4a', m: M.glow, b: H, n: 6, k: 4 }); g.box(x * 0.055, 1.086, -0.825, 0.055, 0.018, 0.06, { c: dark, b: H, rot: [0.25, x * 0.35, x * -0.35] });
    g.tube([[x * 0.055, 1.09, -0.71], [x * 0.078, 1.155, -0.695], [x * 0.088, 1.225, -0.68]], [[0.035, 0.018], [0.026, 0.013], [0.003, 0.002]], { n: 6, up: [0, 0, 1], c: dark, b: H });
    for (let i = 0; i < 3; i++) tuft(x * 0.08, 1.0 + i * 0.03, -0.72, x * 0.05, -0.03 + i * 0.01, 0.1, 0.03, mul(fur, 0.7), H);
    if (s.horns) g.tube([[x * 0.05, 1.11, -0.77], [x * 0.1, 1.17, -0.76], [x * 0.14, 1.24, -0.8], [x * 0.135, 1.3, -0.88]], [0.024, 0.021, 0.014, 0.002], { n: 6, cs: ['#3a2a22', '#54402f', '#8a7358', '#d8c7a2'], m: M.bone, b: H });
  }
  const mt = C(s.metal);
  if (s.armor) {
    g.tube([[0, 0.845, -0.42], [0, 0.875, -0.47]], [[0.165 * w, 0.205], [0.155 * w, 0.195]], { n: 12, up: [0, 1, 0], c: mt, m: M.metal, b: spine });
    for (let i = 0; i < 7; i++) { const a = i / 6 * PI; g.tube([[cos(a) * 0.155 * w, 0.86 + sin(a) * 0.19, -0.445], [cos(a) * 0.215 * w, 0.875 + sin(a) * 0.265, -0.46]], [0.018, 0.002], { n: 5, c: mt, m: M.metal, b: spine }); }
    for (let i = 0; i < 4; i++) g.sheet(6, 1, (u, v) => { const a = u * PI, z = 0.02 + i * 0.12 + v * 0.14, r = 0.168 * (0.5 + 0.5 * w) - (i > 1 ? 0.004 : 0); return [cos(a) * r, 0.79 + sin(a) * (r + 0.035) + (1 - v) * 0.016, z]; }, { c: mul(mt, 0.9 - (i % 2) * 0.12), m: M.metal, b: spine, th: 0.012 });
    g.box(0, 1.115, -0.79, 0.1, 0.03, 0.15, { c: mt, m: M.metal, b: H, top: [0.7, 0.8], rot: [0.22, 0, 0] }); g.box(0, 1.055, -0.92, 0.05, 0.02, 0.13, { c: mt, m: M.metal, b: H, rot: [0.28, 0, 0], top: [0.7, 0.9] });
  }
  if (zom) { for (const [x, y, z, r] of [[0.13, 0.8, 0.08, 0.08], [-0.13, 0.78, -0.12, 0.09]]) { g.ell(x * w, y, z, 0.03, r, r * 1.1, { c: '#4d0b0b', m: M.wet, b: spine, n: 7, k: 4 }); for (let i = -1; i <= 1; i++) g.tube([[x * w * 1.05, y + r * 0.8, z + i * 0.045], [x * w * 1.24, y, z + i * 0.045 - 0.01], [x * w * 0.95, y - r * 0.9, z + i * 0.045 - 0.02]], [0.006, 0.0105, 0.006], { n: 4, c: bone, m: M.bone, b: spine }); } }
  if (s.glow) for (const x of [-1, 1]) for (const pts of [[[0.13, 0.86, 0.45], [0.142, 0.8, 0.35], [0.13, 0.84, 0.25], [0.135, 0.76, 0.12]], [[0.152, 0.84, -0.02], [0.17, 0.76, -0.12], [0.16, 0.85, -0.22], [0.165, 0.74, -0.3]], [[0.1, 0.9, 0.3], [0.09, 0.925, 0.15], [0.1, 0.92, 0.0]]]) g.tube(pts.map(([a, y, z]) => [x * a * w * 1.02, y, z]), [0.004, 0.013, 0.011, 0.004], { n: 4, up: [0, 1, 0], c: s.glow, m: M.glow, b: spine });
  if (s.glow && !s.eyes) void 0;
  rig.d = P; rig.finish();
  return { geo: g.build(), rig, d: P, kind: 'beast', unit: 1, top: 1.25, radius: 1.35, center: [0, 0.75, 0], w };
}

function buildDragon(s) {
  const P = DRAGON, rig = quadRig(P);
  // wings: shoulder, elbow, wrist, three fingers, spread flat in the bind pose
  const W0 = [0.38, 2.45, -0.55], W1 = [1.5, 2.45, -0.05], W2 = [2.6, 2.45, -0.75], TIP = [[5.2, 2.45, 0.35], [4.55, 2.45, 1.7], [3.2, 2.45, 2.35]];
  for (const [k, x] of [['L', -1], ['R', 1]]) { rig.add('w' + k, 'ch', x * W0[0], W0[1], W0[2]).add('v' + k, 'w' + k, x * W1[0], W1[1], W1[2]).add('x' + k, 'v' + k, x * W2[0], W2[1], W2[2]); for (let i = 0; i < 3; i++) rig.add('y' + i + k, 'x' + k, x * W2[0], W2[1], W2[2]); }
  const I = rig.i, g = new Geo(), hide = lift(s.color), belly = s.skin ? C(s.skin) : mixc(hide, '#e6cf9a', 0.55), dark = mul(hide, 0.45), w = 1.14 * s.bulk ** 0.7 * (s.fat ? 1.2 : 1), wing = s.wings ? C(s.wings) : mixc(hide, '#d98a4a', 0.35), sk = [0.5, 0.05, 0];
  const horn = ['#2b211c', '#4a392d', '#8a7355', '#e0d0aa'];
  const spine = along([[1.35, I.hip], [0.75, I.hip], [0.1, I.sp], [-0.35, I.ch], [-0.95, I.ch], [-1.25, I.n1]]);
  const body = [[1.75, 1.97, 0.3, 0.33], [1.4, 1.97, 0.44, 0.48], [0.95, 1.96, 0.56, 0.6], [0.45, 1.96, 0.58, 0.6], [-0.05, 1.96, 0.62, 0.66], [-0.5, 1.97, 0.64, 0.72], [-0.88, 2.05, 0.55, 0.66], [-1.15, 2.24, 0.4, 0.5]];
  const nb = [[I.ch, 1], [I.ch, 0.4, I.n1, 0.6], [I.n1, 0.6, I.n2, 0.4], [I.n2, 0.8, I.n1, 0.2], [I.n2, 0.4, I.n3, 0.6], [I.n3, 0.6, I.n4, 0.4], [I.n4, 0.8, I.hd, 0.2], [I.hd, 1]];
  const neck = [[0, 2.0, -0.75], [0, 2.26, -1.08], [0, 2.52, -1.32], [0, 2.75, -1.46], [0, 3.0, -1.58], [0, 3.24, -1.71], [0, 3.45, -1.88], [0, 3.6, -2.06]], nr = [[0.5, 0.5], [0.47, 0.52], [0.38, 0.42], [0.325, 0.355], [0.285, 0.315], [0.262, 0.285], [0.25, 0.27], [0.23, 0.24]];
  const shade = (c) => (a) => mul(c, sin(a) > 0.3 ? 0.82 : 1.0);
  g.skin(body.map(([z, y, rx, ry]) => { const p = []; for (let j = 0; j < 14; j++) { const a = j / 14 * TAU; p.push([cos(a) * rx * w, y + sin(a) * ry * (sin(a) < 0 ? 0.95 : 1), z]); } return { p, cf: (a) => (sin(a) < -0.62 ? belly : mul(hide, 0.8 + 0.25 * max(0, 1 - sin(a)))) }; }), { m: sk, b: spine });
  g.tube(neck, nr, { n: 12, up: [0, 1, 0], c: hide, m: sk, bs: nb, cap: 0 });
  // belly and throat plates
  const under = [[0.5, 1.4, 0], [0.0, 1.32, 0], [-0.45, 1.27, 0], [-0.85, 1.42, 0], [-1.24, 1.76, 0.25], [-1.54, 2.13, 0.5], [-1.73, 2.46, 0.7], [-1.86, 2.78, 0.9], [-2.0, 3.06, 1], [-2.17, 3.3, 1]];
  under.forEach(([z, y], i) => { const n = under[min(i + 1, under.length - 1)], pv = under[max(0, i - 1)], an = Math.atan2(n[1] - pv[1], -(n[0] - pv[0])), W = [0.6, 0.66, 0.66, 0.62, 0.56, 0.47, 0.42, 0.38, 0.35, 0.3][i] * w; g.box(0, y, z, W, 0.07, 0.42 - i * 0.012, { c: i % 2 ? belly : mul(belly, 0.86), m: sk, rot: [an + 0.12, 0, 0], top: [0.86, 1], b: i < 4 ? spine : [[I.ch, 0.6, I.n1, 0.4], [I.n1, 0.7, I.n2, 0.3], [I.n2, 1], [I.n3, 1], [I.n3, 0.5, I.n4, 0.5], [I.n4, 1]][i - 4] }); });
  if (s.glow) { const c = s.glow; for (let i = 4; i < 9; i++) { const [z, y] = under[i], q = under[i + 1], b = [[I.ch, 0.6, I.n1, 0.4], [I.n1, 0.7, I.n2, 0.3], [I.n2, 1], [I.n3, 1], [I.n3, 0.5, I.n4, 0.5]][i - 4]; g.box(0, (y + q[1]) / 2 + 0.02, (z + q[0]) / 2 + 0.02, 0.3 - (i - 4) * 0.02, 0.1, 0.07, { c, m: M.glow, b, rot: [1.0, 0, 0] }); } for (const x of [-1, 1]) for (const p of [[[0.6, 2.1, -0.75], [0.655, 1.9, -0.5], [0.63, 2.05, -0.2], [0.645, 1.85, 0.1]], [[0.6, 2.05, 0.4], [0.59, 1.88, 0.65], [0.56, 2.05, 0.95]]]) g.tube(p.map(([a, y, z]) => [x * a * w, y, z]), p.map((_, i) => (i === 0 || i === p.length - 1 ? 0.012 : 0.035)), { n: 4, up: [0, 1, 0], c, m: M.glow, b: spine }); }
  // tail
  const tp = [], tr = [], tb = []; for (let i = 0; i <= 12; i++) { const k = i / 12, z = 1.55 + k * 3.7, q = clamp((z - 1.6) / 0.6, 0, 5.999), a = Math.floor(q), f = q - a; tp.push([0, 1.98 - k * 0.12, z]); tr.push([mixn(0.38, 0.035, k ** 0.75) * (0.5 + 0.5 * w), mixn(0.42, 0.04, k ** 0.75)]); tb.push(i === 0 ? [I.hip, 0.6, I.t1, 0.4] : f < 0.4 && a > 0 ? [I['t' + (a + 1)], 0.5 + f * 1.25, I['t' + a], 0.5 - f * 1.25] : [I['t' + (a + 1)], 1]); }
  g.tube(tp, tr, { n: 10, up: [0, 1, 0], c: hide, m: sk, bs: tb, cs: tp.map((_, i) => mul(hide, 0.95 - i * 0.025)) });
  g.sheet(2, 4, (u, v) => { const k = [0.05, 0.3, 0.34, 0.2, 0.0][Math.round(v * 4)]; return [(u - 0.5) * 2 * k, 1.862, 5.05 + v * 0.62]; }, { c: dark, m: sk, b: [I.t6, 1], th: 0.05 });
  // crest of fins from the head to the tail
  const fin = (y, z, h, l, b, lean = 0.6) => g.box(0, y + h * 0.42, z + h * lean * 0.3, 0.05, h, l, { c: s.spikes ? mul(BONE, 0.9) : dark, m: s.spikes ? M.bone : sk, top: [0.15, 0.12], shift: [0, h * lean], b });
  for (let i = 0; i < 6; i++) { const z = -0.95 + i * 0.45, y = 2.6 + [-0.04, 0.06, 0.02, 0, -0.03, -0.1][i]; fin(y, z, 0.36 - abs(i - 1.5) * 0.02, 0.26, spine); }
  [[2.86, -1.13, I.n1], [3.08, -1.28, I.n2], [3.27, -1.4, I.n3], [3.48, -1.55, I.n4]].forEach(([y, z, b], i) => fin(y - 0.05, z, 0.3 - i * 0.02, 0.2, [b, 1], 0.9));
  for (let i = 0; i < 9; i++) { const z = 1.75 + i * 0.38, k = (z - 1.55) / 3.7, a = clamp(Math.floor((z - 1.6) / 0.6), 0, 5); fin(1.98 - k * 0.12 + mixn(0.42, 0.04, k ** 0.75) - 0.04, z, 0.3 - i * 0.022, 0.22 - i * 0.01, [I['t' + (a + 1)], 1]); }
  quadLegs(g, I, P, 3.05 * (0.7 + 0.3 * w), { leg: { c: hide, m: sk }, paw: dark, claw: '#e0d3b4' });
  // head
  const H = [I.hd, 1], J = [I.jw, 1], z = (d) => -2.06 - d;
  g.tube([[0, 3.6, z(-0.06)], [0, 3.66, z(0.1)], [0, 3.68, z(0.3)], [0, 3.64, z(0.48)], [0, 3.59, z(0.68)], [0, 3.57, z(0.88)], [0, 3.55, z(1.0)]], [[0.2, 0.2], [0.27, 0.22], [0.27, 0.2], [0.205, 0.145], [0.165, 0.105], [0.16, 0.095], [0.09, 0.05]], { n: 12, up: [0, 1, 0], b: H, m: sk, c: hide, cs: [1, 1, 1, 0.95, 0.88, 0.8, 0.7].map((k) => mul(hide, k)) });
  g.tube([[0, 3.5, z(0.12)], [0, 3.45, z(0.35)], [0, 3.44, z(0.65)], [0, 3.46, z(0.92)]], [[0.2, 0.075], [0.175, 0.065], [0.13, 0.05], [0.06, 0.03]], { n: 10, up: [0, 1, 0], b: J, m: sk, c: mul(hide, 0.85) });
  g.box(0, 3.495, z(0.52), 0.24, 0.03, 0.7, { c: '#8a1f1a', m: M.wet, b: J, top: [0.8, 0.95] }); g.box(0, 3.515, z(0.55), 0.24, 0.03, 0.66, { c: '#3a0c0c', m: M.wet, b: H });
  g.tube([[0, 3.51, z(0.3)], [0, 3.52, z(0.6)], [0, 3.53, z(0.8)]], [[0.05, 0.02], [0.05, 0.018], [0.015, 0.008]], { n: 6, up: [0, 1, 0], c: '#c2382c', m: M.wet, b: J });
  for (const x of [-1, 1]) {
    for (let i = 0; i < 6; i++) { const d = 0.42 + i * 0.1, r = [0.17, 0.155, 0.145, 0.14, 0.13, 0.1][i], big = i === 4 ? 1.8 : i % 2 ? 1 : 1.25; g.tube([[x * r * 0.92, 3.525, z(d)], [x * r, 3.525 - 0.065 * big, z(d + 0.015)]], [0.024, 0.003], { n: 5, c: '#f3ead0', m: M.bone, b: H }); if (i < 5) g.tube([[x * r * 0.78, 3.47, z(d + 0.05)], [x * r * 0.8, 3.47 + 0.06 * big, z(d + 0.055)]], [0.02, 0.003], { n: 5, c: '#e6dcbc', m: M.bone, b: J }); }
    g.ell(x * 0.215, 3.715, z(0.33), 0.045, 0.04, 0.06, { c: '#120c08', b: H, n: 8, k: 4 }); g.ell(x * 0.235, 3.715, z(0.345), 0.033, 0.03, 0.045, { c: s.eyes || s.glow || '#ffb52e', m: M.glow, b: H, n: 7, k: 4 });
    g.box(x * 0.2, 3.785, z(0.31), 0.13, 0.06, 0.28, { c: dark, m: sk, b: H, rot: [0.12, x * 0.22, x * -0.25], top: [0.5, 0.7] }); g.ell(x * 0.075, 3.645, z(0.93), 0.035, 0.03, 0.045, { c: dark, m: sk, b: H, n: 6, k: 4 }); g.ell(x * 0.09, 3.65, z(0.965), 0.014, 0.014, 0.016, { c: s.glow || '#0c0705', m: s.glow ? M.glow : M.cloth, b: H, n: 5, k: 3 });
    g.tube([[x * 0.14, 3.8, z(0.08)], [x * 0.22, 3.93, z(-0.14)], [x * 0.3, 4.0, z(-0.42)], [x * 0.33, 4.12, z(-0.72)]], [0.085, 0.072, 0.048, 0.005], { n: 8, up: [0, 1, 0], cs: horn, m: M.bone, b: H });
    if (s.horns) g.tube([[x * 0.22, 3.68, z(0.08)], [x * 0.36, 3.7, z(-0.08)], [x * 0.42, 3.74, z(-0.3)]], [0.06, 0.045, 0.004], { n: 7, up: [0, 1, 0], cs: [horn[0], horn[1], horn[3]], m: M.bone, b: H });
    for (let i = 0; i < 3; i++) g.tube([[x * 0.22, 3.66 - i * 0.075, z(0.02 + i * 0.05)], [x * (0.38 - i * 0.03), 3.67 - i * 0.1, z(-0.2 + i * 0.06)]], [0.045, 0.004], { n: 5, up: [0, 1, 0], cs: [dark, horn[2]], m: M.bone, b: i === 2 ? J : H });
  }
  if (s.crown) { g.loft([[3.86, 0.17, 0.17, 0.17, { z: z(0.13) }], [3.95, 0.18, 0.18, 0.18, { z: z(0.13) }]], { n: 12, c: GOLD, m: M.gold, b: H, cap: 0 }); for (let i = 0; i < 6; i++) { const a = i / 6 * TAU; g.box(cos(a) * 0.17, 4.0, z(0.13) + sin(a) * 0.17, 0.07, 0.12, 0.02, { c: GOLD, m: M.gold, b: H, top: [0.05, 1], rot: [0, -a - PI / 2, 0] }); } }
  if (s.armor) {
    const mt = C(s.metal); g.sheet(8, 5, (u, v) => { const a = u * PI, zz = -0.95 + v * 1.0, r = 0.67 * w; return [cos(a) * r, 1.98 + sin(a) * 0.76 - (v < 0.2 ? 0.05 : 0), zz]; }, { cf: (u, v) => mul(mt, 0.75 + (Math.round(v * 5) % 2) * 0.25), m: M.metal, b: spine, th: 0.04 });
    g.box(0, 3.84, z(0.36), 0.3, 0.06, 0.36, { c: mt, m: M.metal, b: H, top: [0.6, 0.8], rot: [0.2, 0, 0] }); g.box(0, 3.7, z(0.7), 0.16, 0.05, 0.4, { c: mt, m: M.metal, b: H, top: [0.6, 0.9], rot: [0.16, 0, 0] });
  }
  // wings
  g.curTag = TAG.soft;
  for (const [k, x] of [['L', -1], ['R', 1]]) {
    g.at(0, 0, 0, 0, 0, 0, x, 1, 1);
    const a = I['w' + k], b = I['v' + k], c = I['x' + k], f = [0, 1, 2].map((i) => I['y' + i + k]);
    g.tube([[0.3, 2.4, -0.55], W0, [0.95, 2.47, -0.28], W1], [0.2, 0.19, 0.14, 0.105], { n: 8, up: [0, 1, 0], c: hide, m: sk, bs: [[I.ch, 1], [I.ch, 0.4, a, 0.6], [a, 1], [a, 0.5, b, 0.5]] });
    g.tube([W1, [2.05, 2.46, -0.42], W2], [0.105, 0.085, 0.085], { n: 8, up: [0, 1, 0], c: hide, m: sk, bs: [[a, 0.5, b, 0.5], [b, 1], [b, 0.5, c, 0.5]] });
    g.tube([W2, [2.72, 2.5, -1.02], [2.7, 2.42, -1.22]], [0.06, 0.04, 0.004], { n: 6, up: [0, 1, 0], c: horn[3], m: M.bone, b: [c, 1] });
    TIP.forEach((t, i) => { const mid = (q, up) => [mixn(W2[0], t[0], q) + (i === 0 ? 0 : 0.02), W2[1] + up, mixn(W2[2], t[2], q) - (i === 0 ? 0.1 : 0.05) * sin(q * PI)]; g.tube([W2, mid(0.35, 0.02), mid(0.7, 0.01), t], [0.066, 0.05, 0.034, 0.006], { n: 6, up: [0, 1, 0], c: mul(hide, 0.75), m: sk, bs: [[c, 0.5, f[i], 0.5], [f[i], 1], [f[i], 1], [f[i], 1]] }); });
    const shadeW = (u, v, sd) => mul(wing, (0.62 + 0.45 * v) * (sd < 0 ? 0.8 : 1));
    for (let i = 0; i < 2; i++) { const p = TIP[i], q = TIP[i + 1]; g.sheet(5, 5, (u, v) => { const r = v * (1 - sin(u * PI) * 0.17); return [mixn(W2[0], mixn(p[0], q[0], u), r), W2[1] - 0.09 * sin(u * PI) * v, mixn(W2[2], mixn(p[2], q[2], u), r) - (u < 0.5 && i === 0 ? 0.1 * sin(v * PI) * (1 - u * 2) : 0)]; }, { cf: shadeW, th: 0.02, m: M.skin, bf: (u, v) => { void v; return [f[i], 1 - u, f[i + 1], u]; } }); }
    // inner panel: from the arm back to the flank and the last finger
    const back = [0.42, 2.2, 1.35];
    g.sheet(8, 5, (u, v) => {
      const top = u < 0.5 ? [mixn(W0[0], W1[0], u * 2), 2.44, mixn(W0[2], W1[2], u * 2)] : [mixn(W1[0], W2[0], u * 2 - 1), 2.44, mixn(W1[2], W2[2], u * 2 - 1)], t = TIP[2], low = [mixn(back[0], t[0], u), mixn(back[1], t[1], ss(0, 0.6, u)), mixn(back[2], t[2], u) - sin(u * PI) * 0.4], r = v;
      return [mixn(top[0], low[0], r), mixn(top[1], low[1], r) - 0.1 * sin(u * PI) * v, mixn(top[2], low[2], r)];
    }, { cf: shadeW, th: 0.02, m: M.skin, bf: (u, v) => { const ft = u, bd = max(0, 1 - u * 2.2) * v; const wa = u < 0.5 ? 1 : max(0, 1 - (u - 0.5) * 4), arm = [a, wa * (1 - v * 0.6), b, (1 - wa) * (1 - v * 0.6)]; const lo = v * 0.6 + 0.4 * v * 0; return u === 1 ? [f[2], 1] : bd > 0.02 ? [a, max(0.01, (1 - bd) * (1 - ft * v)), I.hip, bd * 0.7, I.sp, bd * 0.3, f[2], ft * v] : [arm[0], arm[1], arm[2], arm[3], f[2], lo * ft * 1.6]; } });
    g.reset();
  }
  g.curTag = 0; rig.d = P; rig.finish();
  return { geo: g.build(), rig, d: P, kind: 'dragon', unit: 4, top: 4.15, radius: 7, center: [0, 2.2, 0.5], w };
}

// ---- motion of the four-legged bodies
const PAWS = [LFX, RFX, HLX, HRX], _off = [0, 0, 0, 0];
const Q4 = {
  rest(T, f) {
    const t = f.t, D = f.dragon, r = D ? 0.55 : 1, b = sin(t * 2.0 * r + f.off), P = f.d, lk = sin(t * 0.43 * r + f.off) * sin(t * 0.91 * r + f.off * 2), sw = sin(t * 0.6 * r + f.off), u = D ? 4 : 1;
    T[LFX] = -P.fj[0] * 1.02; T[RFX] = P.fj[0] * 1.02; T[LFZ] = P.fz - 0.03 * u; T[RFZ] = P.fz + 0.05 * u; T[HLX] = -P.hj[0] * 1.08; T[HRX] = P.hj[0] * 1.08; T[HLZ] = P.hz + 0.05 * u; T[HRZ] = P.hz - 0.04 * u;
    T[PY] = 0.004 * u * b; T[PX] = 0.008 * u * sw; T[CHX] = 0.014 * b; T[NKX] = 0.03 * b + (D ? 0.03 * sw : 0.02); T[N2X] = -0.03 * b; T[NKY] = 0.3 * lk; T[HDY] = 0.35 * lk; T[HDX] = 0.05 * sin(t * 0.8 * r); T[HDZ] = 0.08 * sw;
    T[TLX] = D ? 0 : 0.55; T[TLY] = 0.18 * sin(t * 1.3 * r + f.off); T[TLW] = 1; T[JAW] = D ? 0.05 + 0.03 * b : 0.1 + 0.06 * sin(t * 9) * max(0, sin(t * 0.5 + f.off)); T[FOLD] = 1; T[FLAP] = 0.04 * b;
  },
  gait(f, dt) {
    const v = f.v, D = f.dragon, U = D ? 3 : 1;
    f.trot = ss(0.8 * U * 0.8, 1.7 * U * 0.7, v); f.run = D ? ss(4.5, 7, v) * 0.6 : ss(2.4, 4.2, v);
    f.mv += (ss(0.08 * U, 0.4 * U, v) - f.mv) * (1 - Math.exp(-12 * dt));
    f.sf = mixn(mixn(0.64, 0.48, f.trot), 0.3, f.run); f.S = clamp((0.26 + 0.2 * v / U) * U, 0.2 * U, D ? 1.7 : 0.78);
    f.ph += dt * v * f.sf / f.S; f.ph -= Math.floor(f.ph);
  },
  move(T, f) {
    const k = f.mv; if (k < 0.004) return;
    const p = f.ph, r = f.run, tr = f.trot, D = f.dragon, U = D ? 3 : 1, S = f.S, P = f.d;
    _off[0] = mixn(mixn(0.25, 0.5, tr), 0.46, r); _off[1] = mixn(mixn(0.75, 1.0, tr), 0.58, r); _off[2] = 0; _off[3] = mixn(0.5, 0.12, r);      // left fore, right fore, left hind, right hind
    for (let i = 0; i < 4; i++) { const F = PAWS[i], x = T[F], z0 = i < 2 ? P.fz : P.hz; step(_st, 0, p + _off[i], f.sf, S, (D ? 0.1 : 0.085 + 0.09 * r) * U, r, false); T[F] = mixn(x, x * mixn(0.9, 0.7, r), k); T[F + 1] = mixn(T[F + 1], _st[1], k); T[F + 2] = mixn(T[F + 2], z0 + _st[2] + (i < 2 ? -0.02 : 0.02) * U, k); T[F + 3] = mixn(T[F + 3], _st[3] * 0.9, k); }
    const c = cos(TAU * p), s1 = sin(TAU * p), g = TAU * (p - 0.2), A = U;
    T[PY] += (mixn(-0.02 - 0.012 * cos(2 * TAU * p), -0.045 + 0.05 * sin(g), r) * A) * k; T[PRX] += r * 0.1 * cos(g) * k; T[SPX] += r * -0.2 * sin(g + 0.5) * k; T[CHX] += r * 0.14 * sin(g + 0.4) * k; T[PZ] = 0;
    T[PRZ] += -0.035 * s1 * (1 - r) * k; T[PRY] += 0.05 * c * (1 - r) * k; T[SPY] -= 0.05 * c * (1 - r) * k; T[CHZ] += 0.03 * s1 * (1 - r) * k;
    T[NKX] += (-0.1 * r - 0.14 * r * cos(g + 0.3) + (D ? 0.05 : -0.18) * cos(2 * TAU * p) * (1 - r) * 0.4) * k; T[N2X] += (-0.05 - 0.08 * r) * k; T[HDX] += (0.05 + 0.12 * r + 0.1 * r * cos(g + 0.6)) * k; T[NKY] *= 1 - 0.7 * k; T[HDY] *= 1 - 0.6 * k;
    if (!D) T[TLX] += (-0.35 * tr - 0.25 * r + 0.15 * r * sin(g)) * k; T[TLY] += 0.12 * s1 * k; T[JAW] += 0.15 * r * k;
  },
  base(T, f) { Q4.rest(T, f); Q4.move(T, f); },
};
/** Crouch or lunge with planted feet: moves the body, not the paws. */
const brace = (T, f, z, y, k) => { const U = f.dragon ? 4 : 1; T[PZ] += z * U * k; T[PY] += y * U * k; };
const QUAD = {
  idle(T, f) { Q4.base(T, f); },
  aim(T, f, u) { Q4.base(T, f); const k = dec(0, 0.3, u); brace(T, f, 0.02, -0.09, k); T[NKX] += -0.45 * k; T[HDX] += 0.4 * k; T[JAW] += 0.2 * k; T[TLX] -= 0.3 * k * (f.dragon ? 0 : 1); },     // stalking
  windup(T, f, u) {
    Q4.base(T, f); const k = dec(0, 0.3, u), D = f.dragon, sh = u > 0.2 ? sin(u * 44) * 0.012 : 0;
    brace(T, f, 0.12, D ? -0.03 : -0.13, k); T[PRX] += (D ? 0.1 : -0.06) * k; T[CHX] += (D ? 0.12 : -0.1) * k; T[NKX] += (D ? 0.75 : 0.35) * k + sh; T[N2X] += (D ? -0.35 : 0.1) * k; T[HDX] += (D ? -0.6 : -0.25) * k; T[JAW] = mixn(T[JAW], 0.5, k); T[FOLD] = 1 - (D ? 0.55 : 0) * k; T[FLAP] += 0.3 * k; T[HDY] = 0; T[NKY] = 0; T[TLX] -= D ? 0 : 0.5 * k;
  },
  attack(T, f, u) {      // lunge and snap
    Q4.base(T, f); const D = f.dragon, h = D ? 0.15 : 0.1, go = acc(0, h, u), hold = 1 - ss(h * 2.6, D ? 0.95 : 0.62, u), k = go * hold, bite = ss(h * 0.75, h * 1.15, u);
    brace(T, f, mixn(0.12 * hold, D ? -0.16 : -0.28, k), mixn(-0.08 * hold, -0.05, k), 1); T[PRX] += -0.04 * k; T[CHX] += (D ? -0.12 : 0.06) * k; T[NKX] += mixn((D ? 0.75 : 0.35) * hold, D ? -0.85 : -0.42, go * hold); T[N2X] += mixn((D ? -0.35 : 0.1) * hold, D ? -0.1 : -0.2, go * hold); T[HDX] += mixn(-0.3 * hold, D ? 0.75 : 0.42, go * hold) + 0.3 * bounce(u, h * 1.3, h * 2.6, 1);
    T[JAW] = mixn(T[JAW], mixn(0.95, -0.02, bite), hold); T[HDZ] += 0.35 * bounce(u, h, h * 3, 1) * f.side; T[NKY] = T[HDY] = 0; T[FOLD] = 1 - 0.55 * hold * (D ? 1 : 0); T[TLX] += 0.2 * k * (D ? 0 : 1); if (!D) { const a = bounce(u, 0, 0.24, 1) * (1 - f.mv); T[LFY] += 0.12 * a; T[RFY] += 0.09 * a; T[LFZ] -= 0.3 * go * hold * (1 - f.mv); T[RFZ] -= 0.26 * go * hold * (1 - f.mv); }
  },
  sweep(T, f, u) {      // dragon: tail whip. beast: raking bite to the side
    Q4.base(T, f); const D = f.dragon, a = dec(0, 0.22, u) * (1 - ss(0.22, 0.42, u)), b = ss(0.22, 0.42, u) * (1 - ss(0.6, 1.05, u)), m = f.side;
    if (D) { T[PRY] += (-0.35 * a + 0.75 * b) * m; T[SPY] += (-0.15 * a + 0.2 * b) * m; T[TLY] += (-1.5 * a + 2.6 * b) * m; T[NKY] += (0.4 * a - 0.7 * b) * m; T[FOLD] = 1 - 0.5 * (a + b); brace(T, f, 0, -0.04, a + b); T[JAW] += 0.4 * b; }
    else { T[NKY] = (-0.7 * a + 0.8 * b) * m; T[HDY] = (-0.5 * a + 0.6 * b) * m; T[CHY] += (-0.2 * a + 0.3 * b) * m; T[NKX] -= 0.3 * b; T[JAW] = 0.6 * a + 0.3 * b; brace(T, f, -0.1 * b, -0.08, a + b); T[TLY] -= b * m; }
  },
  block(T, f, u) { Q4.base(T, f); const k = dec(0, 0.2, u); brace(T, f, 0.08, -0.12, k); T[NKX] -= 0.5 * k; T[HDX] += 0.3 * k; T[FOLD] = 1 - 0.35 * k; T[FLAP] -= 0.25 * k; T[JAW] = 0.25; },
  hurt(T, f, u) { Q4.base(T, f); const k = dec(0, 0.07, u) * mixn(1, 0.2, ss(0.15, 0.6, u)), m = f.side; brace(T, f, 0.1, -0.05, k); T[NKX] += 0.4 * k; T[NKY] += 0.5 * m * k; T[HDX] += 0.25 * k; T[HDZ] += 0.4 * m * k; T[CHY] += 0.15 * m * k; T[PRZ] += 0.08 * m * k; T[JAW] += 0.6 * k; T[TLX] += (f.dragon ? 0.05 : 0.4) * k; T[FOLD] = 1 - 0.3 * k; },
  stagger(T, f, u) { Q4.base(T, f); const a = sin(u * 3.6), b = cos(u * 3.6), k = dec(0, 0.12, u); brace(T, f, 0.05 + 0.03 * b, -0.07, k); T[PX] += 0.06 * a * (f.dragon ? 4 : 1) * k; T[PRZ] += 0.12 * a * k; T[NKX] += -0.35 * k + 0.15 * b; T[NKY] = 0.5 * a * k; T[HDZ] = 0.45 * b * k; T[HDX] += 0.15; T[JAW] = 0.45; T[FOLD] = 0.7; T[FLAP] = 0.15 * a; },
  roar(T, f, u) {
    Q4.base(T, f); const D = f.dragon, a = ss(0, 0.28, u), b = ss(0.28, D ? 0.6 : 0.5, u), sh = b * sin(u * 46) * 0.016;
    brace(T, f, mixn(0.05, 0.0, b), mixn(-0.06, 0.01, b), a); T[PRX] += (D ? 0.12 : 0.05) * b; T[CHX] += (D ? 0.14 : 0.08) * b; T[NKX] += mixn(-0.35 * a, D ? 0.42 : 0.6, b) + sh; T[N2X] += mixn(-0.2 * a, D ? 0.12 : 0.3, b); T[HDX] += mixn(0.3 * a, D ? -0.35 : 0.35, b) + sh; T[NKY] *= 1 - a; T[HDY] = 0.3 * sin(u * 1.7) * b; T[JAW] = mixn(T[JAW], D ? 0.95 : 0.6, b); T[FOLD] = 1 - 0.92 * b; T[FLAP] = 0.42 * b + 0.05 * sin(u * 7) * b; T[TLY] += 0.4 * sin(u * 3) * b; T[TLX] += D ? 0 : -0.4 * b;
  },
  breathe(T, f, u) {
    Q4.base(T, f); const D = f.dragon, a = dec(0, 0.42, u), b = ss(0.42, 0.62, u), sh = b * sin(u * 40) * 0.01;
    brace(T, f, mixn(0.1 * a, -0.08, b), mixn(0.0, -0.05, b), 1); T[PRX] += mixn(0.12 * a, -0.03, b); T[NKX] += mixn((D ? 0.7 : 0.4) * a, D ? -0.62 : -0.35, b) + sh; T[N2X] += mixn(-0.25 * a, D ? 0.0 : -0.1, b); T[HDX] += mixn(-0.2 * a, D ? 0.5 : 0.35, b); T[NKY] = 0.32 * sin((u - 0.6) * 1.9) * b; T[HDY] = 0.25 * sin((u - 0.6) * 1.9) * b; T[JAW] = mixn(0.15 + 0.2 * a, 0.95, b) + sh; T[FOLD] = 1 - 0.6 * a; T[FLAP] = 0.25 * a;
  },
  charge(T, f, u) { Q4.base(T, f); const k = dec(0, 0.2, u); brace(T, f, 0, -0.05, k); T[NKX] += (f.dragon ? -0.7 : -0.35) * k; T[HDX] += (f.dragon ? 0.6 : 0.25) * k; T[JAW] = 0.35 * k; T[NKY] = T[HDY] = 0; T[TLX] -= f.dragon ? 0 : 0.2 * k; },
  kneel(T, f, u) {      // lying down, head up
    Q4.rest(T, f); const k = ss(0, 0.6, u), U = f.dragon ? 4 : 1; T[PY] -= (f.dragon ? 0.17 : 0.44) * U * k; T[LFZ] -= 0.16 * U * k; T[RFZ] -= 0.16 * U * k; T[HLX] *= 1 + 0.5 * k; T[HRX] *= 1 + 0.5 * k; T[HLZ] -= 0.12 * U * k; T[HRZ] -= 0.12 * U * k; T[NKX] += 0.15 * k; T[TLX] -= f.dragon ? 0.1 : 0.4 * k;
  },
  fly(T, f, u) {
    Q4.rest(T, f); const D = f.dragon, k = ss(0, 0.45, u), v = min(1, f.v / (D ? 8 : 5)), w = f.t * (D ? 3.6 : 9) * mixn(1.15, 0.9, v) + f.off, fl = sin(w), U = D ? 4 : 1; f.wingPh = w;
    T[PY] = ((D ? 0.37 : 0.35) - 0.05 * cos(w - 0.5)) * U * dec(0, 0.4, u); T[PRX] = mixn(D ? 0.2 : 0.3, 0.02, v) * k + 0.03 * fl; T[SPX] = -0.06 * k; T[CHX] = -0.02 * k + 0.04 * cos(w); T[NKX] = mixn(-0.25, -0.62, v) * k - 0.06 * cos(w); T[N2X] = mixn(-0.1, -0.15, v) * k; T[HDX] = mixn(0.1, 0.72, v) * k; T[FK] = k; T[LTX] = -0.55 - 0.3 * v; T[LKX] = 1.0 + 0.3 * v; T[LAX] = -0.7; T[RTX] = -0.35 - 0.45 * v; T[RKX] = -0.55 + 0.1 * v; T[RAX] = 0.2; T[LTZ] = 0.1; T[TLX] = (D ? -0.35 : -0.4) * k; T[TLW] = 1.6; T[TLY] = 0.15 * sin(w * 0.5); T[FOLD] = 1 - k; T[FLAP] = (0.12 + 0.62 * fl) * k; T[JAW] = 0.12;
  },
  climb(T, f, u) { Q4.rest(T, f); const D = f.dragon, k = ss(0, 0.3, u), a = sin(u * 7), U = D ? 4 : 1; T[PRX] = 0.75 * k; T[PY] += 0.02 * U; T[PZ] = 0.05 * U * k; T[LFZ] -= (0.28 + 0.0) * U * k; T[RFZ] -= 0.28 * U * k; T[LFY] = (0.62 + 0.14 * a) * U * k; T[RFY] = (0.62 - 0.14 * a) * U * k; T[HLZ] -= 0.02 * U * a * k; T[HRZ] += 0.02 * U * a * k; T[HLY] = 0.05 * U * max(0, a) * k; T[HRY] = 0.05 * U * max(0, -a) * k; T[NKX] -= 0.2 * k; T[HDX] -= 0.1 * k; T[JAW] = 0.3; },
  cast(T, f, u) { QUAD.roar(T, f, u); },
  crawl(T, f) { Q4.base(T, f); const U = f.dragon ? 4 : 1; T[PY] -= 0.2 * U; T[NKX] -= 0.3; T[HDX] += 0.25; T[JAW] += 0.2; },
  dead(T, f, u) {
    const D = f.dragon, m = f.fall === 1 ? -1 : 1, U = D ? 4 : 1;
    Q4.rest(T, f); T[HDY] = T[NKY] = T[TLY] = 0; T[TLW] = 0.15 * (1 - ss(0, 1.5, u));
    if (D) {      // rears up, crashes on its belly, the neck drops last, wings limp
      const a = dec(0, 0.35, u) * (1 - ss(0.35, 0.7, u)), b = acc(0.35, 0.85, u), c = acc(0.55, 1.15, u), land = b + bounce(u, 0.85, 1.05, -0.06), c2 = c + bounce(u, 1.15, 1.32, -0.05);
      T[PRX] = 0.28 * a; T[PY] = -(1.95 - f.gy[f.fall]) * land; T[PRZ] = 0.2 * m * b; T[FK] = ss(0.4, 0.85, u); T[LTX] = 1.38 * b; T[LKX] = 0.12 * b; T[LAX] = 0.1 * b; T[LTZ] = -0.35 * b; T[RTX] = 1.4 * b; T[RKX] = -2.7 * b; T[RAX] = 2.6 * b; T[RTZ] = -0.55 * b;
      T[NKX] = 0.55 * a - f.nk * c2; T[N2X] = -0.1 * a - 0.42 * c2; T[HDX] = -0.3 * a + (f.nk * 0.92 - 0.1) * c2; T[NKY] = 0.5 * m * c; T[HDZ] = 0.35 * m * c; T[JAW] = 0.6 * a + 0.35; T[FOLD] = mixn(1, 0.3, ss(0.05, 0.5, u)); T[FLAP] = 0.45 * a - f.wl * b; T[TLX] = f.tl * b; T[TLY] = -0.7 * m * c;
    } else {      // legs give way, falls on its side
      const b = dec(0, 0.14, u), k = acc(0.08, 0.5, u), rz = (PI / 2 - 0.04) * k - bounce(u, 0.5, 0.68, 0.1);
      T[PRZ] = rz * m; T[PY] = -0.1 * b * (1 - k) - (0.8 - f.gy[f.fall]) * (1 - cos(rz)) / (1 - cos(PI / 2 - 0.04)); T[PX] = -0.45 * m * sin(rz); T[FK] = ss(0.05, 0.35, u); T[LTX] = 0.35 * k; T[LKX] = 0.25; T[LAX] = -0.4; T[RTX] = 0.15; T[RKX] = -0.45; T[RAX] = 0.4; T[LTZ] = 0; T[RTZ] = 0; T[NKX] = 0.3 * b * (1 - k) - 0.12 * k; T[HDX] = 0.1 * k; T[NKY] = 0; T[HDZ] = -0.1 * m * k; T[JAW] = 0.45; T[TLX] = 0.25; void U;
    }
  },
};
QUAD.walk = QUAD.idle;

const _qp = new THREE.Quaternion(), _qi = new THREE.Quaternion(), _p0 = new THREE.Vector3();
class QuadFig {
  constructor(built, s) {
    const { map, skeleton, list } = built.rig.create();
    this.b = map; this.skeleton = skeleton; this.rootBone = list[0]; this.built = built; this.s = s; this.d = built.d; this.dragon = s.body === 'dragon';
    for (const b of list) b.rotation.order = 'YXZ'; for (const n of ['aL', 'aR', 'hL', 'hR']) map[n].rotation.order = 'ZXY';
    this.poses = QUAD; this.gy = built.gy; this.off = Math.random() * 20; this.ph = Math.random(); this.t = 0; this.u = 0; this.v = 0; this.mv = 0; this.run = 0; this.trot = 0; this.S = 0.4; this.sf = 0.6; this.side = 1; this.fall = 0; this.wingPh = 0; this.neck = built.d.neck.length; this.tails = built.d.tail.length; this.nk = 1.1; this.tl = 0.3; this.wl = 0.4; this.lagY = 0; this.fl1 = 0; this.fl2 = 0;
    this.neckB = []; for (let i = 1; i <= this.neck; i++) this.neckB.push(map['n' + i]); this.tailB = []; for (let i = 1; i <= this.tails; i++) this.tailB.push(map['t' + i]);
    if (this.dragon) map.hd.scale.setScalar(1.22);
    if (this.dragon) this.fing = ['L', 'R'].map((k) => [0, 1, 2].map((i) => map['y' + i + k]));
  }
  motion(dt) { Q4.gait(this, dt); }
  begin(pose) { if (pose === 'hurt' || pose === 'attack' || pose === 'sweep') this.side = -this.side; if (pose === 'dead') { this.deaths = (this.deaths || 0) + 1; this.fall = (this.s.v + this.deaths) & 1; } }
  flinch(O, a, side) { if (O[DROP] > 0.5) return; O[NKX] += 0.16 * a; O[NKY] += 0.22 * a * side; O[HDZ] += 0.2 * a * side; O[CHY] += 0.07 * a * side; O[PRZ] += 0.04 * a * side; O[JAW] += 0.3 * max(0, a); }
  apply(O, dt) {
    const b = this.b, P = this.d, n = this.neckB, D = this.dragon;
    b.hip.position.set(P.hip[0] + O[PX], P.hip[1] + O[PY], P.hip[2] + O[PZ]); b.hip.rotation.set(O[PRX], O[PRY], O[PRZ]); b.sp.rotation.set(O[SPX], O[SPY], O[SPZ]); b.ch.rotation.set(O[CHX], O[CHY], O[CHZ]);
    const ny = O[NKY] / n.length;
    if (D) { n[0].rotation.set(O[NKX] * 0.55, ny, 0); n[1].rotation.set(O[NKX] * 0.45, ny, 0); n[2].rotation.set(O[N2X] * 0.5, ny, 0); n[3].rotation.set(O[N2X] * 0.5, ny, 0); } else { n[0].rotation.set(O[NKX], ny, 0); n[1].rotation.set(O[N2X] + O[NKX] * 0.3, ny, 0); }
    b.hd.rotation.set(O[HDX], O[HDY], O[HDZ]); b.jw.rotation.x = -O[JAW];
    // tail: a wave runs down it, and it lags behind when the body turns
    const m = this.tailB, w = this.t * (D ? 1.5 : 3.2), am = (D ? 0.07 : 0.1) * O[TLW]; for (let i = 0; i < m.length; i++) { const c = D ? TAILC[i] : i === 0 ? 1 : -0.25; m[i].rotation.set((i === 0 && D ? (min(0, O[PY]) * 0.3 - O[PRX]) * (1 - O[FK]) : 0) + (D ? c * (1 - O[FK]) + O[TLX] * (i < 2 ? 0.6 : 0.12) * (O[FK] > 0.5 && O[TLX] > 0 ? (i === 0 ? 1.6 : i === 1 ? 0.2 : -0.6) : 1) : O[TLX] * c), O[TLY] / m.length * (0.6 + i * 0.16) + am * sin(w - i * 0.8), 0); }
    // legs: fore legs hang on the chest, hind legs on the hips
    const pf = O[PRX] + O[SPX] + O[CHX]; _qp.copy(b.hip.quaternion); _p0.copy(b.sp.position).applyQuaternion(_qp).add(b.hip.position); _qp.multiply(b.sp.quaternion); _v.copy(b.ch.position).applyQuaternion(_qp); _p0.add(_v); _qp.multiply(b.ch.quaternion);
    _qi.copy(_qp).invert(); this.fore(b.aL, b.fL, b.pL, O, LFX, pf, -1); this.fore(b.aR, b.fR, b.pR, O, RFX, pf, 1);
    _qi.copy(b.hip.quaternion).invert(); _p0.copy(b.hip.position); this.hind(b.hL, b.sL, b.mL, b.qL, O, HLX, O[PRX], -1); this.hind(b.hR, b.sR, b.mR, b.qR, O, HRX, O[PRX], 1);
    if (D) this.wings(O, dt);
  }
  fore(a, f, p, O, F, pitch, sd) {
    const P = this.d, fk = O[FK], pt = O[F + 3], U = this.dragon ? 2.6 : 1; let ax = 0, az = 0, ex = 0, px = 0;
    if (fk < 0.999) { _v.set(O[F], P.af + O[F + 1] + max(0, -pt) * 0.06 * U, O[F + 2]).sub(_p0).applyQuaternion(_qi).sub(a.position); solveLeg(_v.x, _v.y, _v.z, P.up, P.fo); const al = _leg[0] - Math.asin(clamp(-_v.z / max(1e-4, _v.length()), -1, 1)); ax = _leg[0] - 2 * al; az = _leg[1]; ex = -_leg[2]; px = clamp(pt - (pitch + ax + ex), -1.6, 1.2); }
    if (fk > 0.001) { ax = mixn(ax, O[LTX] + (sd > 0 ? 0.12 : 0), fk); az = mixn(az, sd * -O[LTZ], fk); ex = mixn(ex, O[LKX], fk); px = mixn(px, O[LAX], fk); }
    a.rotation.set(ax, 0, az); f.rotation.x = ex; p.rotation.x = px;
  }
  hind(h, s, m, q, O, F, pitch, sd) {
    const P = this.d, fk = O[FK], pt = O[F + 3], be = P.beta - min(0, pt) * 0.75; let hx = 0, hz = 0, kx = 0, mx = 0, px = 0;
    if (fk < 0.999) { _v.set(O[F], P.ah + O[F + 1] + P.mt * cos(be), O[F + 2] + P.mt * sin(be) - 0.02).sub(_p0).applyQuaternion(_qi).sub(h.position); solveLeg(_v.x, _v.y, _v.z, P.th, P.sh); hx = _leg[0]; hz = _leg[1]; kx = _leg[2]; mx = be - (pitch + hx + kx); px = pt - be; }
    if (fk > 0.001) { hx = mixn(hx, O[RTX] - (sd > 0 ? 0.15 : 0), fk); hz = mixn(hz, sd * -O[RTZ], fk); kx = mixn(kx, O[RKX], fk); mx = mixn(mx, O[RAX], fk); px = mixn(px, -0.3, fk); }
    h.rotation.set(hx, 0, hz); s.rotation.x = kx; m.rotation.x = mx; q.rotation.x = px;
  }
  wings(O, dt) {
    const b = this.b, fo = clamp(O[FOLD], 0, 1), fl = O[FLAP], k = 1 - Math.exp(-dt * 9); this.fl1 += (fl - this.fl1) * k; this.fl2 += (this.fl1 - this.fl2) * k;       // the outer wing follows a moment later
    if (dt === 0) this.fl1 = this.fl2 = fl;
    for (let i = 0; i < 2; i++) { const x = i ? 1 : -1, K = i ? 'R' : 'L', a = b['w' + K], v = b['v' + K], w = b['x' + K], F = this.fing[i]; const open = 1 - fo;
      a.rotation.set(0.0, x * mixn(-0.05, -1.0, fo), x * mixn(0.12 + fl, FW[0] + fl * 0.5, fo)); v.rotation.set(0, x * mixn(0, FW[1], fo), x * (this.fl1 * 0.5) * open); w.rotation.set(0, x * mixn(0, FW[2], fo), x * (this.fl2 * 0.75 - 0.05) * open); F[0].rotation.y = x * mixn(0.0, -0.75, fo); F[1].rotation.y = x * mixn(0, -0.22, fo); F[2].rotation.y = x * mixn(0, 0.4, fo);
      F[0].rotation.z = x * this.fl2 * 0.25 * open; F[1].rotation.z = x * this.fl2 * 0.2 * open; }
  }
}
const FW = [0.8, 1.9, -1.6];      // folded wing: roll at the shoulder, elbow, wrist

const TAILC = [0.52, 0.2, -0.05, -0.2, -0.22, -0.18];

// ------------------------------------------------------------------ the figure
const cache = new Map();        // look -> built geometry and rig
function builtFor(s) {
  const key = JSON.stringify(s);
  let b = cache.get(key);
  if (b) { cache.delete(key); cache.set(key, b); return b; }
  b = s.body === 'beast' ? buildBeast(s) : s.body === 'dragon' ? buildDragon(s) : buildHuman(s);
  b.gy = [0.13, 0.13, 0.13]; b.grounded = false;
  b.geo.boundingSphere = new THREE.Sphere(b.center ? new THREE.Vector3(...b.center) : new THREE.Vector3(0, b.unit * 0.5, 0), b.radius || b.unit);
  cache.set(key, b);
  if (cache.size > 90) { const [k, old] = cache.entries().next().value; cache.delete(k); old.geo.dispose(); }    // still in use? three uploads it again
  return b;
}
/** Lowest point of the posed body (cape, wings and weapon not counted), in model units. */
const _rows = [];
function lowest(fig, rig, geo, skip = 1) {
  const list = fig.skeleton.bones; list[0].updateMatrixWorld(true);
  const P = geo.attributes.position.array, I = geo.attributes.skinIndex.array, W = geo.attributes.skinWeight.array, tag = geo.userData.tag, n = tag.length;
  for (let i = 0; i < list.length; i++) { const e = list[i].matrixWorld.elements, p = rig.pos[i]; const r = _rows[i] || (_rows[i] = [0, 0, 0, 0]); r[0] = e[1]; r[1] = e[5]; r[2] = e[9]; r[3] = e[13] - e[1] * p[0] - e[5] * p[1] - e[9] * p[2]; }
  let m = Infinity;
  for (let i = 0; i < n; i++) { if (tag[i] >= skip) continue; let y = 0; for (let k = 0; k < 4; k++) { const w = W[i * 4 + k]; if (!w) continue; const r = _rows[I[i * 4 + k]]; y += w * (r[0] * P[i * 3] + r[1] * P[i * 3 + 1] + r[2] * P[i * 3 + 2] + r[3]); } if (y < m) m = y; }
  return m;
}
/** Outermost vertices of every bone, in bone space: enough to tell whether a posed body goes through the floor. */
const DIRS = [[1, 0, 0], [-1, 0, 0], [0, 1, 0], [0, -1, 0], [0, 0, 1], [0, 0, -1], [0, 1, 1], [0, 1, -1], [0, -1, 1], [0, -1, -1], [1, 0, 1], [-1, 0, 1], [1, 0, -1], [-1, 0, -1]];
function contactsOf(b) {
  const P = b.geo.attributes.position.array, I = b.geo.attributes.skinIndex.array, W = b.geo.attributes.skinWeight.array, tag = b.geo.userData.tag, best = new Map();
  for (let i = 0; i < tag.length; i++) {
    if (tag[i] && (tag[i] !== TAG.soft || b.kind !== 'dragon')) continue;
    for (let k = 0; k < 4; k++) if (W[i * 4 + k] > 0.55) { const j = I[i * 4 + k]; let e = best.get(j); if (!e) best.set(j, e = DIRS.map(() => [-1e9, 0])); DIRS.forEach((d, n) => { const v = d[0] * P[i * 3] + d[1] * P[i * 3 + 1] + d[2] * P[i * 3 + 2]; if (v > e[n][0]) e[n] = [v, i]; }); }
  }
  const out = []; for (const [j, e] of best) { const r = b.rig.pos[j]; for (const i of new Set(e.map((q) => q[1]))) out.push(j, P[i * 3] - r[0], P[i * 3 + 1] - r[1], P[i * 3 + 2] - r[2]); }
  return Float32Array.from(out);
}
const _yr = Array.from({ length: 64 }, () => new Float64Array(4)), _y0 = [0, 1, 0, 0];
/** How far the body has to be raised so that nothing is below the floor (0 when it already rests on it). */
function floorLift(f, only) {
  const B = f.skeleton.bones, par = f.built.rig.parent, C0 = f.built.contacts || (f.built.contacts = contactsOf(f.built));
  for (let i = 0; i < B.length; i++) {      // only the y row of each bone matrix
    const q = B[i].quaternion, p = B[i].position, s = B[i].scale.x, a = par[i] < 0 ? _y0 : _yr[par[i]], r = _yr[i], x = q.x, y = q.y, z = q.z, w = q.w;
    r[0] = (a[0] * (1 - 2 * (y * y + z * z)) + a[1] * 2 * (x * y + w * z) + a[2] * 2 * (x * z - w * y)) * s; r[1] = (a[0] * 2 * (x * y - w * z) + a[1] * (1 - 2 * (x * x + z * z)) + a[2] * 2 * (y * z + w * x)) * s; r[2] = (a[0] * 2 * (x * z + w * y) + a[1] * 2 * (y * z - w * x) + a[2] * (1 - 2 * (x * x + y * y))) * s; r[3] = a[0] * p.x + a[1] * p.y + a[2] * p.z + a[3];
  }
  let m = only ? 1e9 : 0; for (let i = 0; i < C0.length; i += 4) { const nm = B[C0[i]].name; if (only ? !only(nm) : WINGB[nm]) continue; const r = _yr[C0[i]], y = r[0] * C0[i + 1] + r[1] * C0[i + 2] + r[2] * C0[i + 3] + r[3]; if (y < m) m = y; }
  return -m;
}
const WINGB = {}; for (const k of ['L', 'R']) for (const n of ['w', 'v', 'x', 'y0', 'y1', 'y2']) WINGB[n + k] = true;
const ONFLOOR = { dead: 1, crawl: 1, kneel: 1, climb: 0 };
function groundPoses(f) {   // measured once per look, on a spare skeleton
  const b = f.built; if (b.grounded) return; b.grounded = true;
  const g = new f.constructor(b, f.s); g.v = 0;
  if (g.dragon) {     // belly down first, then find the neck and tail bend that lays head and tail on the floor
    const pose = () => { T.fill(0); g.poses.dead(T, g, 99); T[DROP] = 0; g.apply(T, 0); }, find = (key, lo, hi, test) => { for (let k = 0; k < 14; k++) { g[key] = (lo + hi) / 2; pose(); if (-floorLift(g, test) > 0.03) lo = g[key]; else hi = g[key]; } b[key] = g[key]; };
    for (let i = 0; i < 3; i++) { g.fall = i; b.gy[i] = 0; pose(); b.gy[i] = floorLift(g, (n) => !/^(n\d|hd|jw|t\d|[wvxy]\d?[LR])$/.test(n)) + 0.003; }
    g.fall = 0; find('nk', 0, 1.7, (n) => n === 'hd' || n === 'jw' || n === 'n4'); find('tl', -0.6, 1.2, (n) => /^t[3-6]$/.test(n)); find('wl', -0.4, 1.4, (n) => /^y\dL$|^y\dR$/.test(n)); return;
  }
  for (let i = 0; i < 3; i++) { b.gy[i] = 0; g.fall = i; T.fill(0); g.poses.dead(T, g, 99); T[DROP] = 0; g.apply(T, 0); b.gy[i] = -lowest(g, b.rig, b.geo) + 0.003; }
}

/**
 * Build one figure. size = height in meters (beast: shoulder height; dragon: height of the head).
 * seed (optional, any string or number) picks the small differences (hair, missing arm); pass the object id to get the same on every screen.
 */
export function buildFigure({ color, size, gear, seed } = {}) {
  const s = cleanGear(color, gear, seed), built = builtFor(s), f = built.kind === 'human' ? new HumanFig(built, s) : new QuadFig(built, s);
  let h = Array.isArray(size) ? size[1] : size; if (!Number.isFinite(h)) h = 1.8; h = clamp(h, 0.2, 40);
  const scale = h / built.unit, root = new THREE.Group(), mats = materials();
  root.name = 'figure:' + s.body; root.scale.setScalar(scale);
  const mesh = new THREE.SkinnedMesh(built.geo, mats[0]);
  mesh.bindMode = 'attached'; mesh.bind(f.skeleton, new THREE.Matrix4()); mesh.boundingSphere = built.geo.boundingSphere.clone();
  mesh.castShadow = mesh.receiveShadow = true; mesh.userData.sharedMat = true;
  root.add(f.rootBone, mesh);

  const out = new Float32Array(NCH), from = new Float32Array(NCH);
  let pose = null, was = null, fade = 0, dur = 0.2, hitAt = -10, hitSide = 1, flash = 0, still = false, first = true, last = 0;
  f.t = f.off;
  /** Per frame. speed = real ground speed in m/s. */
  function update({ pose: want = 'idle', speed = 0, t = 0, dt = 0.016 } = {}) {
    if (!POSES.has(want)) want = 'idle';
    dt = Number.isFinite(dt) ? clamp(dt, 0, 0.1) : 0; if (!Number.isFinite(speed)) speed = 0; if (Number.isFinite(t)) last = t; else t = last;
    if (want !== pose) {
      was = pose; pose = want; still = false;
      if (pose === 'dead') { groundPoses(f); f.lie = built.gy[1]; if (f.dragon) { f.nk = built.nk; f.tl = built.tl; f.wl = built.wl; } }
      else if (pose === 'crawl') { groundPoses(f); f.lie = built.gy[1] + 0.03; }
      f.pose = pose; f.begin(pose, was); f.u = first && pose === 'dead' ? 10 : 0; from.set(out); fade = 0; dur = first ? 0 : FADE[pose] ?? 0.2; if (was === 'dead') dur = 0.35;
      if ((was === 'attack' || was === 'sweep') && dur > 0.1) dur = 0.32;
    }
    const since = t - hitAt, hurt = since >= 0 && since < 0.7;
    const lv = hurt && since < 0.07 ? 1 : hurt && since < 0.15 ? 2 : 0;
    if (lv !== flash) { flash = lv; mesh.material = mats[lv]; }
    if (still && !hurt) return;
    f.t += dt; f.u += dt; fade += dt;
    const v = pose === 'dead' ? 0 : clamp(speed, 0, 30) / scale; f.v += (v - f.v) * (1 - Math.exp(-14 * dt)); if (first) f.v = v;
    f.motion(dt);
    T.fill(0); f.poses[pose](T, f, f.u);
    const k = dur > 0 ? ss(0, dur, fade) : 1;
    if (k >= 1) out.set(T); else for (let i = 0; i < NCH; i++) out[i] = from[i] + (T[i] - from[i]) * k;
    O.set(out);
    if (hurt) f.flinch(O, Math.exp(-since * 8) * sin(min(PI, since * 26) + max(0, since - 0.12) * 14), hitSide);
    f.apply(O, dt);
    if (ONFLOOR[pose] || (ONFLOOR[was] && k < 1)) { const up = floorLift(f); if (up > 0.001) { f.rootBone.position.y += up; if (O[DROP] > 0.001 && f.b.wp) f.dropWeapon(O[DROP]); } }
    first = false; if (pose === 'dead' && f.u > 1.6 && fade > dur) still = true;
  }
  /** Hit feedback: white flash and a flinch. */
  function hit(t) { hitAt = Number.isFinite(t) ? t : last; hitSide = -hitSide; }
  update({ pose: 'idle', speed: 0, t: -1, dt: 0 }); first = true; pose = null;
  return { root, height: built.top * scale, update, hit, mesh, body: s.body, gear: s, dispose() { f.skeleton.dispose(); } };
}
HumanFig.prototype.flinch = function (O, a, side) {
  if (this.u > 0.5 && O[DROP] > 0.5) { O[CHX] += 0.05 * a; O[HDZ] += 0.1 * a * side; return; }
  O[CHX] += 0.2 * a; O[SPX] += 0.09 * a; O[SPY] += 0.16 * a * side; O[CHZ] += 0.1 * a * side; O[HDX] += 0.22 * a; O[HDZ] -= 0.16 * a * side; O[LSZ] -= 0.2 * a; O[RSZ] += 0.2 * a; O[PZ] += 0.03 * a; O[PY] -= 0.02 * abs(a); O[JAW] += 0.25 * max(0, a);
};
