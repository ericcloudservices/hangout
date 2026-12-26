// avatar-body.js — the shared character rig, the geometry of every built-in skin, and the outfits (helmets, armour, cape).
//
// One rig for everybody: a fixed set of bones whose rest rotations are all zero (arms hanging, facing -Z).
// A skin is ONE merged skinned geometry (cached, shared by all players that wear it) drawn with ONE material,
// so a player costs about one draw call plus one for an outfit. Per-vertex attributes carry the look:
//   color = base color, pm = (palette slot, roughness, metalness, glow).
// Palette slots are filled per player: 1 = the player's color, 2 = metal, 3 = plume, 4 = cape.
import * as THREE from 'three';
import { RoundedBoxGeometry } from 'three/addons/geometries/RoundedBoxGeometry.js';

const TAU = Math.PI * 2;
const clamp = (v, a, b) => Math.max(a, Math.min(b, v));
const smooth = (a, b, x) => { const t = clamp((x - a) / (b - a), 0, 1); return t * t * (3 - 2 * t); };
const lerp = (a, b, t) => a + (b - a) * t;

// ------------------------------------------------------------------ rig
export const DIM = {
  hipY: 0.66, shoulderX: 0.245, shoulderY: 1.155, upper: 0.21, fore: 0.19, palm: 0.062,
  legX: 0.1, legY: 0.62, thigh: 0.27, shin: 0.26, ankle: 0.09, headY: 1.47,
};
const S = DIM;
// name, parent, rest position in model space (feet at y = 0, front = -z, left = -x)
const BONES = [
  ['hips', null, 0, S.hipY, 0],
  ['spine', 'hips', 0, 0.78, 0],
  ['chest', 'spine', 0, 0.95, 0],
  ['head', 'chest', 0, 1.25, 0],
  ['jaw', 'head', 0, S.headY, 0],
  ['eyeL', 'head', -0.078, 1.495, -0.175], ['eyeR', 'head', 0.078, 1.495, -0.175],
  ['brows', 'head', 0, 1.55, -0.17],
  ['hat', 'head', 0, S.headY, 0], ['hatTip', 'hat', 0, 1.74, 0.02], ['hatTip2', 'hatTip', 0, 1.9, 0.05],
  ['helm', 'head', 0, S.headY, 0], ['visor', 'helm', 0, 1.53, 0.0],
  ['plume1', 'helm', 0, 1.74, 0.02], ['plume2', 'plume1', 0, 1.8, 0.14], ['plume3', 'plume2', 0, 1.74, 0.27],
  ['gear', 'chest', 0, 1.02, 0],
  ['armL', 'chest', -S.shoulderX, S.shoulderY, 0], ['foreL', 'armL', -S.shoulderX, 0.945, 0], ['handL', 'foreL', -S.shoulderX, 0.755, 0], ['fingL', 'handL', -S.shoulderX, 0.672, 0],
  ['armR', 'chest', S.shoulderX, S.shoulderY, 0], ['foreR', 'armR', S.shoulderX, 0.945, 0], ['handR', 'foreR', S.shoulderX, 0.755, 0], ['fingR', 'handR', S.shoulderX, 0.672, 0],
  ['prop', 'handR', S.shoulderX, 0.755 - S.palm, 0],
  ['legL', 'hips', -S.legX, S.legY, 0], ['shinL', 'legL', -S.legX, 0.35, 0], ['footL', 'shinL', -S.legX, S.ankle, 0],
  ['legR', 'hips', S.legX, S.legY, 0], ['shinR', 'legR', S.legX, 0.35, 0], ['footR', 'shinR', S.legX, S.ankle, 0],
  ['tail1', 'hips', 0, 0.71, 0.1], ['tail2', 'tail1', 0, 0.71, 0.2], ['tail3', 'tail2', 0, 0.71, 0.3], ['tail4', 'tail3', 0, 0.71, 0.4], ['tail5', 'tail4', 0, 0.71, 0.5], ['tail6', 'tail5', 0, 0.71, 0.6],
  ['wingL', 'chest', -0.05, 1.1, 0.12], ['wingL2', 'wingL', -0.3, 1.3, 0.14],
  ['wingR', 'chest', 0.05, 1.1, 0.12], ['wingR2', 'wingR', 0.3, 1.3, 0.14],
  ['cape1', 'chest', 0, 1.17, 0.13], ['cape2', 'cape1', 0, 0.92, 0.16], ['cape3', 'cape2', 0, 0.66, 0.18],
];
export const BI = {}; // bone name -> index
BONES.forEach((b, i) => { BI[b[0]] = i; });
const REST = BONES.map((b) => new THREE.Vector3(b[2], b[3], b[4]));
const INVERSES = REST.map((p) => new THREE.Matrix4().makeTranslation(-p.x, -p.y, -p.z));

/** A fresh skeleton in the rest pose. Returns { root, bones: {name: Bone}, skeleton, handL, handR }. */
export function createRig() {
  const list = [], bones = {};
  let root = null;
  BONES.forEach(([name, parent], i) => {
    const b = new THREE.Bone();
    b.name = name;
    b.position.copy(REST[i]);
    if (parent) { b.position.sub(REST[BI[parent]]); bones[parent].add(b); } else root = b;
    bones[name] = b; list.push(b);
  });
  // anchors where minigames attach swords, shields and guns: at the palm, -y points away from the wrist
  const anchor = (name, hand) => { const o = new THREE.Object3D(); o.name = name; o.position.set(0, -S.palm, 0); hand.add(o); return o; };
  const handL = anchor('hand_L', bones.handL), handR = anchor('hand_R', bones.handR);
  return { root, bones, skeleton: new THREE.Skeleton(list, INVERSES), handL, handR };
}

// ------------------------------------------------------------------ materials (one shader program for all avatars)
const PATCH_KEY = 'hangout-avatar-1';
export function createSkinMaterial() {
  const uniforms = {
    uPal: { value: [new THREE.Color('#4fa3ff'), new THREE.Color('#b9c3cf'), new THREE.Color('#d33b3b'), new THREE.Color('#a32020')] },
    uFlash: { value: new THREE.Vector4(1, 0.2, 0.15, 0) },
    uGlow: { value: 1 },
  };
  const m = new THREE.MeshStandardMaterial({ color: 0xffffff, vertexColors: true, roughness: 0.7, metalness: 0 });
  m.onBeforeCompile = (sh) => {
    Object.assign(sh.uniforms, uniforms);
    sh.vertexShader = sh.vertexShader
      .replace('#include <common>', '#include <common>\nattribute vec4 pm;\nvarying vec4 vPm;')
      .replace('#include <begin_vertex>', '#include <begin_vertex>\nvPm = pm;');
    sh.fragmentShader = sh.fragmentShader
      .replace('#include <common>', '#include <common>\nvarying vec4 vPm;\nuniform vec3 uPal[4];\nuniform vec4 uFlash;\nuniform float uGlow;')
      .replace('#include <color_fragment>', `#include <color_fragment>
        { float pi = floor(vPm.x + 0.002), pf = max(0.0, vPm.x - pi);
          if (pi > 0.5) { vec3 pc = pi < 1.5 ? uPal[0] : pi < 2.5 ? uPal[1] : pi < 3.5 ? uPal[2] : uPal[3];
            diffuseColor.rgb = pf < 0.01 ? pc * diffuseColor.rgb : mix(diffuseColor.rgb, pc, 1.0 - pf); } }`)
      .replace('#include <roughnessmap_fragment>', '#include <roughnessmap_fragment>\nroughnessFactor = vPm.y;')
      .replace('#include <metalnessmap_fragment>', '#include <metalnessmap_fragment>\nmetalnessFactor = vPm.z * 0.6;')
      .replace('#include <emissivemap_fragment>', '#include <emissivemap_fragment>\ntotalEmissiveRadiance += diffuseColor.rgb * vPm.w * uGlow;')
      // cartoon rim light and a fake sky reflection for metal; both follow the brightness of the scene
      .replace('#include <opaque_fragment>', `
        #if NUM_HEMI_LIGHTS > 0
        { vec3 V = normalize(vViewPosition), N = normalize(normal);
          float rim = pow(1.0 - saturate(dot(N, V)), 3.0);
          vec3 sky = getHemisphereLightIrradiance(hemisphereLights[0], N);
          outgoingLight += (diffuseColor.rgb * 0.45 + 0.08) * sky * rim * 0.55;
          if (vPm.z > 0.01) {
            vec3 R = reflect(-V, N);
            float up = dot(R, hemisphereLights[0].direction);
            float band = smoothstep(-0.15, 0.25, up) * 0.55 + smoothstep(0.45, 0.95, up) * 0.6 + 0.12;
            outgoingLight += diffuseColor.rgb * getHemisphereLightIrradiance(hemisphereLights[0], R) * band * vPm.z * 0.5;
          } }
        #endif
        outgoingLight = mix(outgoingLight, uFlash.rgb, uFlash.a);
        #include <opaque_fragment>`);
  };
  m.customProgramCacheKey = () => PATCH_KEY;
  m.userData.u = uniforms;
  return m;
}

// ------------------------------------------------------------------ geometry builder
const _c = new THREE.Color(), _v = new THREE.Vector3(), _n = new THREE.Vector3(), _m4 = new THREE.Matrix4(), _nm = new THREE.Matrix3();
const _q = new THREE.Quaternion(), _e = new THREE.Euler(), _sc = new THREE.Vector3();

/** Look of a part: color, palette slot (pal 1..4; mix < 1 blends the slot over the color), roughness, metal, glow. */
const mat = (c, o = {}) => ({ c, pal: 0, mix: 1, ro: 0.72, me: 0, gl: 0, ...o });
const tint = (shade = '#ffffff', o = {}) => mat(shade, { pal: 1, ...o });

const matCache = new Map(); // equal materials of one build count as one, so their cells share vertices
class Geo {
  constructor() { this.pos = []; this.nor = []; this.col = []; this.pm = []; this.si = []; this.sw = []; this.idx = []; this.scale = 1; }

  /** bone: 'name' or (x, y, z) => ['boneA', wA, 'boneB', wB] in model space. */
  add(geo, m, bone, { p = [0, 0, 0], r = [0, 0, 0], s = [1, 1, 1], order = 'XYZ', colorAt = null, matrix = null } = {}) {
    if (matrix) _m4.copy(matrix);
    else _m4.compose(_v.set(p[0], p[1], p[2]), _q.setFromEuler(_e.set(r[0], r[1], r[2], order)), _sc.set(s[0], s[1], s[2]));
    _nm.getNormalMatrix(_m4);
    const flip = _m4.determinant() < 0;
    const P = geo.attributes.position, N = geo.attributes.normal, base = this.pos.length / 3;
    for (let i = 0; i < P.count; i++) {
      _v.fromBufferAttribute(P, i).applyMatrix4(_m4);
      _n.fromBufferAttribute(N, i).applyMatrix3(_nm).normalize();
      this.vert(_v.x, _v.y, _v.z, _n.x, _n.y, _n.z, colorAt ? colorAt(_v.x, _v.y, _v.z, i) || m : m, bone);
    }
    const I = geo.index;
    const n = I ? I.count : P.count;
    for (let i = 0; i < n; i += 3) {
      const a = base + (I ? I.getX(i) : i), b = base + (I ? I.getX(i + 1) : i + 1), c = base + (I ? I.getX(i + 2) : i + 2);
      if (flip) this.idx.push(a, c, b); else this.idx.push(a, b, c);
    }
    return this;
  }

  vert(x, y, z, nx, ny, nz, m, bone, k = 0) {
    this.pos.push(x, y, z); this.nor.push(nx, ny, nz);
    _c.set(m.c);
    this.col.push(_c.r, _c.g, _c.b);
    this.pm.push(m.pal ? m.pal + (m.mix < 1 ? 1 - m.mix : 0) : 0, m.ro, m.me, m.gl);
    if (typeof bone === 'string') { this.si.push(BI[bone], 0, 0, 0); this.sw.push(1, 0, 0, 0); }
    else {
      const w = bone(x, y, z, k);
      const a = w[1], b = w[3] || 0, c = w[5] || 0, t = a + b + c || 1;
      this.si.push(BI[w[0]], w[2] ? BI[w[2]] : 0, w[4] ? BI[w[4]] : 0, 0); this.sw.push(a / t, b / t, c / t, 0);
    }
  }

  /** Grid of points fn(u, v, i, j) -> [x, y, z]; nu, nv = cells. closedU wraps around. Normals are computed. */
  grid(nu, nv, fn, m, bone, { closedU = false, matAt = null, flip = false, back = null, capA = false, capB = false } = {}) {
    const pts = [], cols = closedU ? nu : nu + 1;
    for (let j = 0; j <= nv; j++) for (let i = 0; i < cols; i++) pts.push(fn(i / nu, j / nv, i, j));
    const idx = [];
    for (let j = 0; j < nv; j++) for (let i = 0; i < nu; i++) {
      const a = j * cols + i, b = j * cols + ((i + 1) % cols), c = a + cols, d = b + cols;
      if (flip) idx.push(a, b, c, b, d, c); else idx.push(a, c, b, b, c, d);
    }
    const ring = (j, dir) => { // close an open end with a fan
      const o = j * cols, k = pts.length;
      let x = 0, y = 0, z = 0;
      for (let i = 0; i < cols; i++) { x += pts[o + i][0]; y += pts[o + i][1]; z += pts[o + i][2]; }
      pts.push([x / cols, y / cols, z / cols]);
      for (let i = 0; i < cols; i++) { const a = o + i, b = o + ((i + 1) % cols); if (dir !== flip) idx.push(a, b, k); else idx.push(b, a, k); }
    };
    if (capA) ring(0, true);
    if (capB) ring(nv, false);
    const nor = pts.map(() => [0, 0, 0]);
    for (let k = 0; k < idx.length; k += 3) {
      const A = pts[idx[k]], B = pts[idx[k + 1]], C = pts[idx[k + 2]];
      const ux = B[0] - A[0], uy = B[1] - A[1], uz = B[2] - A[2], vx = C[0] - A[0], vy = C[1] - A[1], vz = C[2] - A[2];
      const nx = uy * vz - uz * vy, ny = uz * vx - ux * vz, nz = ux * vy - uy * vx;
      for (let q = 0; q < 3; q++) { const n = nor[idx[k + q]]; n[0] += nx; n[1] += ny; n[2] += nz; }
    }
    const put = (sign, off, mm) => {
      // matAt colors whole cells (crisp borders): vertices are shared only between cells of the same material
      const at = sign > 0 ? matAt : null, ids = new Map(), pu = [0, 0, 0];
      const vid = (k, mt) => {
        let byMat = ids.get(mt);
        if (!byMat) ids.set(mt, byMat = new Int32Array(pts.length).fill(-1));
        if (byMat[k] >= 0) return byMat[k];
        const p = pts[k], n = nor[k], l = Math.hypot(n[0], n[1], n[2]) || 1, nx = n[0] / l * sign, ny = n[1] / l * sign, nz = n[2] / l * sign;
        byMat[k] = this.pos.length / 3;
        this.vert(p[0] + nx * off, p[1] + ny * off, p[2] + nz * off, nx, ny, nz, mt, bone, k);
        return byMat[k];
      };
      for (let k = 0; k < idx.length; k += 3) {
        const cell = Math.floor(k / 6), i = cell % nu, j = Math.floor(cell / nu);
        let mt = mm;
        if (at && j < nv) {
          const a = j * cols + i, b = j * cols + ((i + 1) % cols), c = a + cols, d = b + cols;
          for (let q = 0; q < 3; q++) pu[q] = (pts[a][q] + pts[b][q] + pts[c][q] + pts[d][q]) / 4;
          mt = at((i + 0.5) / nu, (j + 0.5) / nv, pu) || mm;
          if (matCache.has(mt.c + mt.pal + mt.gl + mt.me)) mt = matCache.get(mt.c + mt.pal + mt.gl + mt.me); else matCache.set(mt.c + mt.pal + mt.gl + mt.me, mt);
        }
        const A = vid(idx[k], mt), B = vid(idx[k + 1], mt), C = vid(idx[k + 2], mt);
        if (sign > 0) this.idx.push(A, B, C); else this.idx.push(A, C, B);
      }
    };
    put(1, back ? back.t / 2 : 0, m);
    if (back) put(-1, back.t / 2, back.m || m); // second side of a thin sheet
    return this;
  }

  /** Vertical body part: rings [{ y, rx, rz, x?, z?, n? }] from top to bottom or bottom to top; superellipse cross-section. */
  loft(rings, m, bone, { seg = 16, n = 2, cap0 = true, cap1 = true, matAt = null, sub = 2 } = {}) {
    const R = [];
    for (let i = 0; i < rings.length - 1; i++) for (let k = 0; k < sub; k++) R.push(ringAt(rings, i, k / sub));
    R.push(rings[rings.length - 1]);
    const up = rings[rings.length - 1].y > rings[0].y;
    return this.grid(seg, R.length - 1, (u, v, i, j) => {
      const g = R[j], a = u * TAU, ca = Math.cos(a), sa = Math.sin(a), e = 2 / (g.n || n);
      return [(g.x || 0) + g.rx * Math.sign(sa) * Math.abs(sa) ** e, g.y + (g.tilt ? g.tilt * ca : 0), (g.z || 0) - g.rz * Math.sign(ca) * Math.abs(ca) ** e];
    }, m, bone, { closedU: true, capA: cap0, capB: cap1, flip: !up, matAt });
  }

  ball(p, r, m, bone, o = {}) { return this.add(sphere(o.seg || 16, o.seg2 || 11), m, bone, { p, s: Array.isArray(r) ? r : [r, r, r], r: o.r || [0, 0, 0], colorAt: o.colorAt }); }
  box(p, size, m, bone, o = {}) {
    const rad = Math.min(o.rad ?? 0.012, Math.min(size[0], size[1], size[2]) * 0.49);
    const g = new RoundedBoxGeometry(size[0], size[1], size[2], 2, rad);
    this.add(g, m, bone, { p, r: o.r || [0, 0, 0], colorAt: o.colorAt }); g.dispose(); return this;
  }
  cyl(p, r0, r1, h, m, bone, o = {}) { const g = new THREE.CylinderGeometry(r1, r0, h, o.seg || 14); this.add(g, m, bone, { p, r: o.r || [0, 0, 0], s: o.s || [1, 1, 1] }); g.dispose(); return this; }
  torus(p, R, r, m, bone, o = {}) { const g = new THREE.TorusGeometry(R, r, o.seg2 || 8, o.seg || 24, o.arc || TAU); this.add(g, m, bone, { p, r: o.r || [0, 0, 0], s: o.s || [1, 1, 1], colorAt: o.colorAt }); g.dispose(); return this; }

  /** Tube along control points with radii (interpolated); flat < 1 squashes the cross-section. */
  tube(points, radii, m, bone, { seg = 8, n = 12, matAt = null, flat = 1, up = null } = {}) {
    const curve = new THREE.CatmullRomCurve3(points.map((p) => new THREE.Vector3(...p)), false, 'centripetal');
    const T = new THREE.Vector3(), A = new THREE.Vector3(), Bn = new THREE.Vector3(), C = new THREE.Vector3(), ref = up ? new THREE.Vector3(...up) : null;
    const frames = [];
    let prev = null;
    for (let j = 0; j <= n; j++) {
      const t = j / n;
      curve.getPoint(t, C); curve.getTangent(t, T);
      if (ref) A.crossVectors(T, ref);
      else if (prev) A.copy(prev).addScaledVector(T, -prev.dot(T));
      else A.crossVectors(T, Math.abs(T.y) < 0.9 ? _v.set(0, 1, 0) : _v.set(1, 0, 0));
      A.normalize(); prev = A.clone(); Bn.crossVectors(T, A).normalize();
      const f = t * (radii.length - 1), k = Math.min(radii.length - 2, Math.floor(f));
      frames.push({ c: C.clone(), a: A.clone(), b: Bn.clone(), r: lerp(radii[k], radii[k + 1], f - k) });
    }
    return this.grid(seg, n, (u, v, i, j) => {
      const f = frames[j], a = u * TAU, x = Math.cos(a) * f.r, y = Math.sin(a) * f.r * flat;
      return [f.c.x + f.a.x * x + f.b.x * y, f.c.y + f.a.y * x + f.b.y * y, f.c.z + f.a.z * x + f.b.z * y];
    }, m, bone, { closedU: true, capA: true, capB: true, matAt, flip: true });
  }

  /** Part of a vertical shell around the head or body: rings as in loft, angles a0..a1 measured from the front (-z), with an inner side. */
  shell(rings, a0, a1, m, bone, { seg = 20, t = 0.012, inner = null, sub = 2, matAt = null, n = 2 } = {}) {
    const R = [];
    for (let i = 0; i < rings.length - 1; i++) for (let k = 0; k < sub; k++) R.push(ringAt(rings, i, k / sub));
    R.push(rings[rings.length - 1]);
    const up = rings[rings.length - 1].y > rings[0].y;
    return this.grid(seg, R.length - 1, (u, v, i, j) => {
      const g = R[j], a = a0 + (a1 - a0) * u, ca = Math.cos(a), sa = Math.sin(a), e = 2 / (g.n || n);
      return [(g.x || 0) + g.rx * Math.sign(sa) * Math.abs(sa) ** e, g.y + (g.tilt || 0) * ca, (g.z || 0) - g.rz * Math.sign(ca) * Math.abs(ca) ** e];
    }, m, bone, { back: { t, m: inner || m }, flip: !up, matAt });
  }

  build() {
    const g = new THREE.BufferGeometry();
    g.setAttribute('position', new THREE.Float32BufferAttribute(this.pos, 3));
    g.setAttribute('normal', new THREE.Float32BufferAttribute(this.nor, 3));
    g.setAttribute('color', new THREE.Float32BufferAttribute(this.col, 3));
    g.setAttribute('pm', new THREE.Float32BufferAttribute(this.pm, 4));
    g.setAttribute('skinIndex', new THREE.Uint8BufferAttribute(this.si, 4));
    g.setAttribute('skinWeight', new THREE.Float32BufferAttribute(this.sw, 4));
    g.setIndex(this.pos.length / 3 > 65535 ? new THREE.Uint32BufferAttribute(this.idx, 1) : new THREE.Uint16BufferAttribute(this.idx, 1));
    g.boundingSphere = new THREE.Sphere(new THREE.Vector3(0, 0.9, 0), 1.9);
    return g;
  }
}
function ringAt(rings, i, f) { // Catmull-Rom between rings, so few rings give smooth shapes
  if (f === 0) return rings[i];
  const a = rings[Math.max(0, i - 1)], b = rings[i], c = rings[i + 1], d = rings[Math.min(rings.length - 1, i + 2)];
  const cr = (k) => { const p0 = a[k] || 0, p1 = b[k] || 0, p2 = c[k] || 0, p3 = d[k] || 0; return 0.5 * (2 * p1 + (p2 - p0) * f + (2 * p0 - 5 * p1 + 4 * p2 - p3) * f * f + (3 * p1 - p0 - 3 * p2 + p3) * f * f * f); };
  return { y: lerp(b.y, c.y, f), rx: Math.max(0.001, cr('rx')), rz: Math.max(0.001, cr('rz')), x: lerp(b.x || 0, c.x || 0, f), z: lerp(b.z || 0, c.z || 0, f), n: b.n ? lerp(b.n, c.n || b.n, f) : undefined, tilt: lerp(b.tilt || 0, c.tilt || 0, f) };
}
const spheres = new Map();
function sphere(a, b) { const k = a * 100 + b; if (!spheres.has(k)) spheres.set(k, new THREE.SphereGeometry(1, a, b)); return spheres.get(k); }

// ------------------------------------------------------------------ skin weights
const W = {
  torso: (x, y) => { const a = smooth(0.7, 0.86, y), b = smooth(0.86, 1.02, y); return ['hips', 1 - a, 'spine', a * (1 - b), 'chest', a * b]; },
  neck: (x, y) => { const t = smooth(1.17, 1.27, y); return ['chest', 1 - t, 'head', t]; },
  arm: (s) => (x, y) => { const e = smooth(0.985, 0.905, y), h = smooth(0.775, 0.735, y); return [`arm${s}`, 1 - e, `fore${s}`, e * (1 - h), `hand${s}`, e * h]; },
  leg: (s) => (x, y) => { const k = smooth(0.4, 0.3, y), f = smooth(0.115, 0.07, y); return [`leg${s}`, 1 - k, `shin${s}`, k * (1 - f), `foot${s}`, k * f]; },
  // long robes: the front follows the legs, so the cloth moves with every step
  tabard: (x, y) => { const d = smooth(0.7, 0.52, y) * 0.94, l = smooth(0.07, -0.07, x); return ['hips', 1 - d, 'legL', d * l, 'legR', d * (1 - l)]; }, // short: follows the thighs closely
  skirt: (x, y) => { const d = smooth(0.72, 0.3, y) * 0.8, l = smooth(0.09, -0.09, x); return ['hips', 1 - d, 'legL', d * l, 'legR', d * (1 - l)]; },
  tail: (x, y, z) => { const f = clamp((z - 0.1) / 0.1, 0, 5.999), i = Math.floor(f), t = smooth(0.25, 1, f - i); return i >= 5 ? ['tail6', 1] : [`tail${i + 1}`, 1 - t, `tail${i + 2}`, t]; },
  cape: (x, y) => { const a = smooth(1.0, 0.86, y), b = smooth(0.74, 0.6, y); return ['cape1', 1 - a, 'cape2', a * (1 - b), 'cape3', a * b]; },
  plume: (x, y, z) => { const a = smooth(0.06, 0.18, z), b = smooth(0.2, 0.32, z); return ['plume1', 1 - a, 'plume2', a * (1 - b), 'plume3', a * b]; },
};
const SIDES = [['L', -1], ['R', 1]];

// ------------------------------------------------------------------ head shape and faces
// The head is a slightly squashed ball around y = 1.47; faceZ gives its front surface, so faces can be drawn on it.
const HEAD = { rx: 0.2, ry: 0.208, rz: 0.19 };
const headW = (uy) => (uy < 0 ? 1 - 0.1 * uy * uy : 1 - 0.03 * uy);
function faceZ(x, y, H = HEAD) {
  const uy = clamp((y - S.headY) / H.ry, -0.98, 0.98), w = headW(uy), ux = x / (H.rx * w), k = 1 - ux * ux - uy * uy;
  return k <= 0.02 ? -0.02 : -Math.sqrt(k) * H.rz * w;
}
// the chin drops a little when the mouth opens
const chin = (k = 0.4) => (x, y, z) => { const t = smooth(S.headY - 0.06, S.headY - 0.17, y) * smooth(0.02, -0.08, z) * k; return ['head', 1 - t, 'jaw', t]; };

function head(g, m, { H = HEAD, ears = true, colorAt = null, chinK = 0.4, seg = 26 } = {}) {
  g.grid(seg, 18, (u, v) => {
    const a = u * TAU, p = v * Math.PI, uy = -Math.cos(p), rr = Math.sin(p), w = headW(uy);
    return [Math.sin(a) * rr * H.rx * w, S.headY + uy * H.ry, -Math.cos(a) * rr * H.rz * w];
  }, m, chin(chinK), { closedU: true, matAt: colorAt });
  g.loft([{ y: 1.17, rx: 0.075, rz: 0.075 }, { y: 1.24, rx: 0.062, rz: 0.062 }, { y: 1.31, rx: 0.07, rz: 0.068 }], m, W.neck, { seg: 12 });
  if (ears) for (const [, s] of SIDES) g.ball([s * (H.rx - 0.002), S.headY + 0.0, 0.01], [0.022, 0.042, 0.03], m, 'head', { r: [0, s * 0.3, s * -0.12] });
}

/** Flat drawing on the face: outline functions top(x), bot(x) over |x| <= hw, lifted by off. wJaw(x01, v) = how much follows the jaw. */
function facePatch(g, m, { cx = 0, hw, top, bot, off, nx = 14, nv = 4, w = null, H = HEAD, matAt = null, bone = 'head' }) {
  const info = [];
  g.grid(nx, nv, (u, v) => {
    const k = u * 2 - 1, x = cx + k * hw, y = lerp(top(k), bot(k), v);
    info.push([k, v]);
    return [x, y, faceZ(x, y, H) - off];
  }, m, (x, y, z, i) => { const [k, v] = info[i], t = w ? w(k, v) : 0; return ['head', 1 - t, 'jaw', t]; }, { matAt, flip: true });
  return bone;
}

/**
 * The talking mouth: a thin smile line that the jaw bone pulls open (upper edge on the head, lower edge on the jaw).
 * fangs: 0 | length; teeth: draw an upper row; y: height of the mouth.
 */
function mouth(g, { y = 1.395, hw = 0.056, smile = 0.02, dark = '#3d0b14', tongue = '#d4566a', lip = null, teeth = true, fangs = 0, glow = 0, H = HEAD } = {}) {
  const top = (k) => y + smile * k * k, arch = (k) => Math.max(0, 1 - k * k) ** 0.62;
  const D = mat(dark, { ro: 0.6, gl: glow });
  if (lip) facePatch(g, mat(lip, { ro: 0.6 }), { hw: hw * 1.14, H, off: 0.003, top: (k) => top(k) + 0.006, bot: (k) => top(k) - 0.018 * arch(k), w: (k, v) => v * arch(k) });
  facePatch(g, D, { hw, H, off: 0.0055, nv: 6, top, bot: (k) => top(k) - 0.011 * arch(k), w: (k, v) => v * arch(k) });
  if (tongue) facePatch(g, mat(tongue, { ro: 0.5 }), { hw: hw * 0.62, H, off: 0.0075, nx: 10, nv: 3, top: (k) => top(k) - 0.007 * arch(k) - 0.002 * k * k, bot: (k) => top(k * 0.62) - 0.0095 * arch(k), w: (k, v) => lerp(0.62 + 0.25 * k * k, 0.9 * arch(k * 0.62), v) * 1 });
  if (teeth) facePatch(g, mat('#fffaf0', { ro: 0.35, gl: 0.1 }), { hw: hw * 0.8, H, off: 0.0085, nx: 10, nv: 2, top: (k) => top(k * 0.8) - 0.0005, bot: (k) => top(k * 0.8) - 0.003 * arch(k), w: (k, v) => v * 0.2 * arch(k * 0.9) });
  if (fangs) for (const [, s] of SIDES) {
    const x = s * hw * 0.62, yy = top(0.62) + 0.001, z = faceZ(x, yy, H) - 0.007;
    g.tube([[x, yy, z], [x, yy - fangs * 0.55, z - 0.004], [x * 0.97, yy - fangs, z + 0.0005]], [0.0085, 0.0065, 0.0008], mat('#fffdf4', { ro: 0.25, gl: 0.15 }), 'head', { seg: 6, n: 4 });
  }
}

/** Cartoon eyes on the eye bones (blinking scales them). */
function eyes(g, { x = 0.078, y = 1.495, r = [0.034, 0.045, 0.014], c = '#1b1822', gl = 0, shine = true, tilt = 0, H = HEAD, pupil = null, white = null, m = null } = {}) {
  for (const [n, s] of SIDES) {
    const z = faceZ(s * x, y, H), yaw = -s * Math.asin(clamp(x / H.rx, 0, 0.9)) * 0.8, b = `eye${n}`;
    if (white) g.ball([s * x, y, z + 0.004], [r[0] * 1.35, r[1] * 1.22, r[2]], mat(white, { ro: 0.3, gl: 0.12 }), b, { r: [0, yaw, s * tilt] });
    g.ball([s * x, y, z + (white ? -0.0055 : 0.002)], r, m || mat(c, { ro: 0.25, gl }), b, { r: [0, yaw, s * tilt] });
    if (pupil) g.ball([s * x, y, z - r[2] * 0.72], [r[0] * pupil.w, r[1] * pupil.h, r[2] * 0.5], mat(pupil.c, { ro: 0.3 }), b, { r: [0, yaw, s * tilt * 0.3], seg: 10, seg2: 8 });
    if (shine) {
      g.ball([s * x + 0.011, y + r[1] * 0.42, z - r[2] * 0.86], [0.0105, 0.0125, 0.005], mat('#ffffff', { gl: 0.9 }), b, { r: [0, yaw, 0], seg: 8, seg2: 6 });
      g.ball([s * x - 0.012, y - r[1] * 0.4, z - r[2] * 0.86], [0.0055, 0.006, 0.004], mat('#ffffff', { gl: 0.7 }), b, { r: [0, yaw, 0], seg: 8, seg2: 6 });
    }
  }
}
function brows(g, c, { y = 1.565, x = 0.078, hw = 0.036, th = 0.009, tilt = 0, H = HEAD } = {}) {
  for (const [, s] of SIDES) {
    const pt = (k) => { const X = s * (x + k * hw), Y = y + tilt * k * hw - 0.006 * k * k; return [X, Y, faceZ(X, Y, H) - 0.004]; };
    g.tube([pt(-1), pt(-0.4), pt(0.3), pt(1)], [th * 0.75, th, th * 0.9, th * 0.35], mat(c, { ro: 0.8 }), 'brows', { seg: 6, n: 6 });
  }
}
function cheeks(g, c) { for (const [, s] of SIDES) { const x = s * 0.125, y = 1.428; g.ball([x, y, faceZ(x, y) + 0.006], [0.03, 0.018, 0.01], mat(c, { ro: 0.85 }), 'head', { r: [0, -s * 0.7, 0], seg: 12, seg2: 8 }); } }

// ------------------------------------------------------------------ the shared body
const TORSO = [
  { y: 0.575, rx: 0.12, rz: 0.095 }, { y: 0.64, rx: 0.15, rz: 0.115 }, { y: 0.74, rx: 0.15, rz: 0.115 }, { y: 0.84, rx: 0.147, rz: 0.112 },
  { y: 0.95, rx: 0.165, rz: 0.12 }, { y: 1.05, rx: 0.186, rz: 0.127 }, { y: 1.12, rx: 0.188, rz: 0.12 }, { y: 1.175, rx: 0.15, rz: 0.1 }, { y: 1.215, rx: 0.085, rz: 0.075 },
];
/**
 * opts: top, bottom, skin, shoes, sole, hand (mats); belt (mat|null); sleeve 0..1 (1 = long); slim (thickness factor);
 * cuff (mat|null); split = height of the waist line.
 */
function body(g, o) {
  const k = o.slim || 1, split = o.split ?? 0.735;
  g.loft(TORSO.map((r) => ({ ...r, rx: r.rx * (0.4 + 0.6 * k), rz: r.rz * (0.4 + 0.6 * k) })), o.top, W.torso, { seg: 22, n: 2.35, matAt: (u, v, p) => (p[1] < split ? o.bottom : null) });
  if (o.belt) {
    g.loft([{ y: split - 0.03, rx: 0.157, rz: 0.122 }, { y: split, rx: 0.16, rz: 0.125 }, { y: split + 0.03, rx: 0.157, rz: 0.122 }], o.belt, W.torso, { seg: 22, n: 2.35, sub: 1, cap0: false, cap1: false });
    g.box([0, split, -0.128], [0.062, 0.05, 0.016], o.buckle || mat('#e8b84a', { me: 1, ro: 0.3 }), 'hips', { rad: 0.008 });
  }
  for (const [n, s] of SIDES) {
    const ax = s * S.shoulderX, lx = s * S.legX, sleeveY = o.sleeve === undefined ? 0 : lerp(1.2, 0.75, o.sleeve);
    // arm: shoulder ball, sleeve, wrist
    const armMat = (u, v, p) => (p[1] < sleeveY ? o.skin : null);
    g.loft([{ y: 1.215, rx: 0.028, rz: 0.03, x: ax - s * 0.014 }, { y: 1.195, rx: 0.056 * k, rz: 0.06 * k, x: ax - s * 0.008 }, { y: 1.15, rx: 0.068 * k, rz: 0.07 * k, x: ax }, { y: 1.06, rx: 0.06 * k, rz: 0.063 * k, x: ax }, { y: 0.95, rx: 0.053 * k, rz: 0.055 * k, x: ax }, { y: 0.86, rx: 0.053 * k, rz: 0.055 * k, x: ax }, { y: 0.77, rx: 0.045 * k, rz: 0.048 * k, x: ax }, { y: 0.745, rx: 0.04 * k, rz: 0.042 * k, x: ax }],
      o.arm || o.top, W.arm(n), { seg: 14, matAt: armMat });
    if (o.cuff) g.loft([{ y: 0.8, rx: 0.056, rz: 0.058, x: ax }, { y: 0.782, rx: 0.06, rz: 0.062, x: ax }, { y: 0.764, rx: 0.055, rz: 0.057, x: ax }], o.cuff, W.arm(n), { seg: 14, sub: 1 });
    if (!o.noHands) hand(g, n, s, o.hand || o.skin, o.nail);
    // leg
    g.loft([{ y: 0.66, rx: 0.07 * k, rz: 0.08 * k, x: lx }, { y: 0.6, rx: 0.086 * k, rz: 0.094 * k, x: lx }, { y: 0.48, rx: 0.08 * k, rz: 0.085 * k, x: lx }, { y: 0.36, rx: 0.067 * k, rz: 0.07 * k, x: lx }, { y: 0.24, rx: 0.066 * k, rz: 0.069 * k, x: lx, z: 0.004 }, { y: 0.13, rx: 0.056 * k, rz: 0.058 * k, x: lx }, { y: 0.07, rx: 0.05 * k, rz: 0.052 * k, x: lx }],
      o.bottom, W.leg(n), { seg: 14 });
    if (!o.noShoes) shoe(g, n, s, o.shoes, o.sole, o.boot);
  }
}
function hand(g, n, s, m, nail) {
  const ax = s * S.shoulderX, inn = -s; // the palm faces the thigh, the thumb points forward
  g.ball([ax, 0.7, 0], [0.036, 0.055, 0.049], m, `hand${n}`, { seg: 14, seg2: 10 });
  const F = `fing${n}`;
  for (let i = 0; i < 3; i++) {
    const z = (i - 1) * 0.029;
    g.tube([[ax, 0.672, z * 0.9], [ax + inn * 0.004, 0.64, z], [ax + inn * 0.013, 0.605 + Math.abs(i - 1) * 0.006, z]], [0.0185, 0.0185, 0.0145], m, F, { seg: 8, n: 5 });
    g.ball([ax + inn * 0.013, 0.605 + Math.abs(i - 1) * 0.006, z], [0.0145, 0.0145, 0.0145], m, F, { seg: 8, seg2: 6 });
    if (nail) g.tube([[ax + inn * 0.013, 0.606, z], [ax + inn * 0.017, 0.585, z], [ax + inn * 0.024, 0.568, z]], [0.012, 0.0085, 0.001], nail, F, { seg: 6, n: 4 });
  }
  g.tube([[ax + inn * 0.012, 0.722, -0.034], [ax + inn * 0.02, 0.69, -0.062], [ax + inn * 0.026, 0.66, -0.068]], [0.0195, 0.018, 0.0145], m, `hand${n}`, { seg: 8, n: 5 });
  g.ball([ax + inn * 0.026, 0.66, -0.068], [0.0145, 0.0145, 0.0145], m, `hand${n}`, { seg: 8, seg2: 6 });
}
function shoe(g, n, s, m, sole, boot) {
  const x = s * S.legX, F = `foot${n}`;
  const outline = (y, k, t = 0) => (u) => { const a = u * TAU, c = Math.cos(a), si = Math.sin(a); const toe = c > 0 ? 1 : 0.62; return [x + si * 0.062 * k * (c > 0 ? 1 + 0.06 * c : 1), y, -0.035 - c * (c > 0 ? 0.118 : 0.075) * k + t * toe * 0]; };
  g.grid(20, 6, (u, v) => {
    const y = [0.022, 0.045, 0.068, 0.086, 0.1, 0.112, 0.118][Math.round(v * 6)], k = [1, 1.02, 0.97, 0.86, 0.68, 0.42, 0.05][Math.round(v * 6)];
    const p = outline(y, k)(u); const back = clamp((p[2] + 0.035) / 0.08, 0, 1); p[1] += back * 0.018 * v; p[2] += (1 - k) * 0.03; return p;
  }, m, F, { closedU: true });
  g.grid(20, 2, (u, v) => outline(v * 0.026, 1.05 - (v === 0 ? 0.05 : 0))(u), sole || mat('#f4f4f4'), F, { closedU: true, capA: true, capB: true });
  if (boot) g.loft([{ y: 0.09, rx: 0.062, rz: 0.066, x }, { y: 0.16, rx: 0.064, rz: 0.066, x }, { y: 0.25, rx: 0.074, rz: 0.077, x }, { y: 0.265, rx: 0.076, rz: 0.079, x }], boot, W.leg(n), { seg: 14, sub: 1 });
}
const starShape = (R, r, d) => { const sh = new THREE.Shape(); for (let i = 0; i < 10; i++) { const a = (i / 10) * TAU + Math.PI / 2, q = i % 2 ? r : R; sh[i ? 'lineTo' : 'moveTo'](Math.cos(a) * q, Math.sin(a) * q); } const e = new THREE.ExtrudeGeometry(sh, { depth: d, bevelEnabled: false }); e.translate(0, 0, -d / 2); return e; };

// ------------------------------------------------------------------ skins
const SKIN_TINT = mat('#ffcda3', { pal: 1, mix: 0.07, ro: 0.62, gl: 0.08 });

const BUILD = {
  // The original friendly character: hoodie and beanie in the player's color.
  classic(g) {
    const hood = tint('#ffffff', { ro: 0.85 }), dark = tint('#b9b9c4', { ro: 0.85 });
    body(g, { top: hood, bottom: mat('#39415c', { pal: 1, mix: 0.14, ro: 0.85 }), skin: SKIN_TINT, hand: SKIN_TINT, shoes: mat('#f4f5f8', { ro: 0.5 }), sole: tint('#d8d8e0'), cuff: dark });
    g.loft([{ y: 0.7, rx: 0.156, rz: 0.121 }, { y: 0.725, rx: 0.163, rz: 0.127 }, { y: 0.752, rx: 0.156, rz: 0.12 }], dark, W.torso, { seg: 22, n: 2.35, cap0: false, cap1: false });
    g.box([0, 0.84, -0.114], [0.17, 0.085, 0.025], dark, W.torso, { rad: 0.012 });
    // hood behind the neck and the two strings
    g.torus([0, 1.185, 0.022], 0.105, 0.04, hood, 'chest', { r: [Math.PI / 2 - 0.28, 0, 0], s: [1.08, 0.96, 1], seg2: 10 });
    for (const [, s] of SIDES) g.tube([[s * 0.05, 1.15, -0.108], [s * 0.055, 1.09, -0.138], [s * 0.05, 1.02, -0.137]], [0.007, 0.007, 0.009], mat('#ffffff'), 'chest', { seg: 6, n: 5 });
    head(g, SKIN_TINT); cheeks(g, '#ff9c9c');
    eyes(g, {}); brows(g, '#5b3a2c', { y: 1.57 });
    mouth(g, { lip: '#e0a184' });
    g.ball([0, 1.45, -0.196], [0.017, 0.013, 0.013], SKIN_TINT, 'head', { seg: 10, seg2: 8 });
    // beanie
    dome(g, tint('#e9e9f2', { ro: 0.9 }), { from: 0.09, k: 1.07, ridges: 0.02 });
    g.loft([{ y: 1.548, rx: 0.2, rz: 0.19 }, { y: 1.562, rx: 0.212, rz: 0.202 }, { y: 1.6, rx: 0.207, rz: 0.197 }, { y: 1.615, rx: 0.19, rz: 0.18 }], tint('#a9a9b8', { ro: 0.9 }), 'hat', { seg: 26, cap0: false, cap1: false });
    g.ball([0, 1.715, 0.005], [0.046, 0.043, 0.046], mat('#ffffff', { ro: 1 }), 'hatTip', { seg: 12, seg2: 9 });
    return { top: 1.75 };
  },

  devil(g) {
    const RED = '#d3202a', red = mat(RED, { ro: 0.5 }), deep = mat('#9c1220', { ro: 0.55 }), coat = mat('#231a26', { ro: 0.6 }), pants = mat('#1a141d', { ro: 0.8 }), acc = tint('#ffffff', { ro: 0.5, gl: 0.08 }), gold = mat('#f0b440', { me: 1, ro: 0.28 }), horn = mat('#2b191d', { ro: 0.4 });
    body(g, { top: coat, bottom: pants, skin: red, hand: red, noShoes: true, belt: mat('#0e0a10', { ro: 0.4 }), buckle: gold, sleeve: 0.62, nail: mat('#1c0d10', { ro: 0.3 }), arm: coat });
    // rolled sleeves, lapels in the player's color, open chest, buttons
    for (const [n, s] of SIDES) {
      const ax = s * S.shoulderX;
      g.loft([{ y: 0.95, rx: 0.06, rz: 0.062, x: ax }, { y: 0.93, rx: 0.066, rz: 0.068, x: ax }, { y: 0.9, rx: 0.062, rz: 0.064, x: ax }], acc, W.arm(n), { seg: 14, sub: 1 });
      g.grid(3, 8, (u, v) => { const y = lerp(1.19, 0.8, v), w = 0.055 * Math.sin(Math.min(1, v * 1.4 + 0.18) * Math.PI) ** 0.6 * (1 - v * 0.45), x0 = lerp(0.075, 0.012, v ** 0.8); const x = s * (x0 + u * w); return [x, y, torsoZ(x, y) - 0.011 - 0.006 * Math.sin(u * Math.PI)]; }, acc, W.torso, { flip: s > 0 });
      // cloven hooves with fur cuffs
      const lx = s * S.legX, F = `foot${n}`;
      for (const q of [-1, 1]) g.loft([{ y: 0, rx: 0.034, rz: 0.075, x: lx + q * 0.03, z: -0.045 }, { y: 0.035, rx: 0.033, rz: 0.07, x: lx + q * 0.029, z: -0.036 }, { y: 0.085, rx: 0.028, rz: 0.05, x: lx + q * 0.022, z: -0.012 }, { y: 0.115, rx: 0.018, rz: 0.034, x: lx + q * 0.014, z: -0.002 }], mat('#120c10', { ro: 0.25 }), F, { seg: 12, sub: 1 });
      for (let i = 0; i < 12; i++) { const a = (i / 12) * TAU, r0 = 0.052; g.tube([[lx + Math.sin(a) * r0, 0.165, Math.cos(a) * r0], [lx + Math.sin(a) * 0.072, 0.13, Math.cos(a) * 0.074], [lx + Math.sin(a) * 0.074, 0.075 + (i % 2) * 0.016, Math.cos(a) * 0.078]], [0.02, 0.018, 0.001], i % 2 ? deep : mat('#7c0d1a', { ro: 0.8 }), W.leg(n), { seg: 5, n: 4 }); }
      // spiked shoulder
      g.ball([ax + s * 0.004, 1.165, 0], [0.079, 0.066, 0.081], mat('#120d14', { ro: 0.35, me: 0.4 }), `arm${n}`, { seg: 14, seg2: 9 });
      for (const [px, py, pz, rz, rx] of [[0.03, 0.05, 0, -0.5, 0], [0.06, 0.025, -0.035, -0.95, -0.5], [0.06, 0.025, 0.035, -0.95, 0.5]]) g.cyl([ax + s * (px + 0.012), 1.165 + py + 0.016, pz], 0.017, 0.001, 0.055, gold, `arm${n}`, { r: [rx, 0, s * rz], seg: 8 });
      // pointed ears
      g.tube([[s * 0.185, 1.465, 0.012], [s * 0.245, 1.5, 0.03], [s * 0.325, 1.56, 0.055]], [0.045, 0.034, 0.002], red, 'hat', { seg: 9, n: 7, flat: 0.45, up: [0, 0, 1] });
      g.tube([[s * 0.2, 1.472, -0.006], [s * 0.247, 1.502, 0.012], [s * 0.3, 1.541, 0.036]], [0.024, 0.019, 0.001], deep, 'hat', { seg: 7, n: 5, flat: 0.4, up: [0, 0, 1] });
      // curved, ridged horns
      g.tube([[s * 0.098, 1.6, -0.055], [s * 0.15, 1.69, -0.085], [s * 0.2, 1.78, -0.07], [s * 0.205, 1.865, -0.015], [s * 0.165, 1.935, 0.025]], [0.047, 0.043, 0.034, 0.021, 0.002], horn, 'head', { seg: 12, n: 26, matAt: (u, v) => (v > 0.86 ? mat('#e9c7a0', { ro: 0.35 }) : v < 0.8 && Math.floor(v * 26) % 4 === 0 ? mat('#5b343a', { ro: 0.4 }) : null) });
      g.torus([s * 0.1, 1.608, -0.058], 0.044, 0.012, deep, 'head', { r: [Math.PI / 2 - 0.35, s * 0.55, 0], seg: 14, seg2: 6 });
      batWing(g, n, s, deep, mat('#7d0f1c', { ro: 0.6 }), horn);
    }
    g.grid(6, 8, (u, v) => { const y = lerp(1.195, 0.93, v), x = lerp(-1, 1, u) * 0.07 * (1 - v) ** 0.7; return [x, y, torsoZ(x, y) - 0.006]; }, red, W.torso, { flip: true });
    g.tube([[-0.055, 1.185, -0.1], [0, 1.1, -0.138], [0.055, 1.185, -0.1]], [0.005, 0.005, 0.005], gold, 'chest', { seg: 6, n: 10 });
    g.add(starShape(0.024, 0.011, 0.01), gold, 'chest', { p: [0, 1.083, -0.146], r: [0, 0, Math.PI] });
    // high collar: dark outside, the player's color inside
    g.shell([{ y: 1.165, rx: 0.115, rz: 0.1, z: 0.01 }, { y: 1.225, rx: 0.135, rz: 0.115, z: 0.018, tilt: -0.02 }, { y: 1.31, rx: 0.185, rz: 0.15, z: 0.03, tilt: -0.045 }], 0.75, TAU - 0.75, coat, 'chest', { seg: 26, inner: acc, t: 0.012 });
    // coat tails
    for (const [, s] of SIDES) g.grid(5, 7, (u, v) => { const a = lerp(0.35, 1.9, u), y = 0.75 - v * lerp(0.3, 0.4, 1 - u); return [s * Math.sin(a) * (0.16 + 0.05 * v), y, Math.cos(a) * (0.126 + 0.07 * v) * (1) + 0.004]; }, coat, W.skirt, { back: { t: 0.012, m: acc }, flip: s < 0, matAt: (u, v) => (v > 0.85 || u < 0.2 ? acc : null) });
    // face
    const H = HEAD;
    head(g, red, { ears: false });
    eyes(g, { y: 1.497, r: [0.043, 0.031, 0.014], m: mat('#ffc21c', { ro: 0.3, gl: 1.15 }), tilt: 0.34, shine: false, pupil: { c: '#1a0508', w: 0.17, h: 0.86 } });
    for (const [, s] of SIDES) { const x = s * 0.078, y = 1.497; g.ball([x, y, faceZ(x, y) + 0.0065], [0.055, 0.042, 0.012], mat('#6d0a14', { ro: 0.7 }), 'head', { r: [0, -s * 0.33, s * 0.34] }); }
    brows(g, '#16080b', { y: 1.548, x: 0.08, hw: 0.05, th: 0.0135, tilt: 0.42 });
    g.tube([[0, 1.5, faceZ(0, 1.5) + 0.004], [0, 1.455, -0.2], [0, 1.437, -0.207]], [0.009, 0.015, 0.01], red, 'head', { seg: 8, n: 6 });
    mouth(g, { y: 1.388, hw: 0.075, smile: 0.03, dark: '#26040a', tongue: '#e8384f', lip: '#8a0f1b', fangs: 0.029 });
    // goatee and hair crest
    const hair = mat('#170a0d', { ro: 0.7 });
    g.tube([[0, 1.322, -0.128], [0, 1.27, -0.158], [0, 1.215, -0.168], [0, 1.17, -0.15]], [0.034, 0.03, 0.019, 0.001], hair, (x, y) => { const t = 0.62; return ['head', 1 - t, 'jaw', t]; }, { seg: 10, n: 9, flat: 0.75 });
    for (const [px, h, z0] of [[0, 0.1, -0.11], [0.035, 0.08, -0.095], [-0.035, 0.08, -0.095], [0.012, 0.095, -0.03], [-0.014, 0.09, 0.03], [0, 0.075, 0.085]]) { const y0 = S.headY + Math.sqrt(Math.max(0, 1 - (z0 / H.rz) ** 2)) * H.ry - 0.02; g.tube([[px, y0, z0], [px * 1.2, y0 + h * 0.6, z0 + 0.02], [px * 1.1, y0 + h, z0 + 0.075]], [0.036, 0.024, 0.001], hair, 'hat', { seg: 8, n: 6 }); }
    // tail with an arrow tip
    g.tube([[0, 0.71, 0.06], [0, 0.71, 0.2], [0, 0.71, 0.4], [0, 0.71, 0.64]], [0.034, 0.026, 0.019, 0.014], red, W.tail, { seg: 10, n: 24, matAt: (u, v) => (Math.floor(v * 24) % 3 === 0 ? mat('#b81823', { ro: 0.5 }) : null) });
    const tip = new THREE.Shape(); tip.moveTo(0, 0.13); tip.quadraticCurveTo(0.03, 0.07, 0.072, 0.012); tip.quadraticCurveTo(0.03, 0.02, 0.012, -0.012); tip.lineTo(-0.012, -0.012); tip.quadraticCurveTo(-0.03, 0.02, -0.072, 0.012); tip.quadraticCurveTo(-0.03, 0.07, 0, 0.13);
    const tg = new THREE.ExtrudeGeometry(tip, { depth: 0.008, bevelEnabled: true, bevelSize: 0.007, bevelThickness: 0.009, bevelSegments: 2, curveSegments: 6 }); tg.translate(0, 0, -0.004);
    g.add(tg, deep, 'tail6', { p: [0, 0.71, 0.63], r: [Math.PI / 2, 0, 0] }); tg.dispose();
    trident(g);
    return { top: 1.95, tail: true, wings: 'bat', prop: 'trident', aura: 'ember' };
  },

  angel(g) {
    const robe = mat('#fbf8f0', { ro: 0.8, gl: 0.05 }), gold = mat('#f3c65a', { me: 1, ro: 0.25 }), acc = tint('#ffffff', { ro: 0.6 }), hair = mat('#f0c86a', { ro: 0.65 });
    body(g, { top: robe, bottom: robe, skin: SKIN_TINT, hand: SKIN_TINT, shoes: mat('#e8d2a0', { ro: 0.6 }), sole: gold, sleeve: 1 });
    skirt(g, robe, { bottom: 0.2, flare: 0.075, hem: gold });
    g.loft([{ y: 0.775, rx: 0.156, rz: 0.121 }, { y: 0.8, rx: 0.163, rz: 0.128 }, { y: 0.825, rx: 0.156, rz: 0.121 }], acc, W.torso, { seg: 22, n: 2.35, cap0: false, cap1: false });
    g.tube([[0.05, 0.8, -0.125], [0.07, 0.68, -0.155], [0.06, 0.52, -0.2]], [0.018, 0.026, 0.02], acc, W.skirt, { flat: 0.3, n: 8, up: [0, 0, 1] });
    g.torus([0, 1.19, 0.0], 0.092, 0.018, gold, 'chest', { r: [Math.PI / 2 - 0.12, 0, 0], s: [1.05, 0.95, 1] });
    for (const [n, s] of SIDES) { const ax = s * S.shoulderX; g.loft([{ y: 0.93, rx: 0.058, rz: 0.06, x: ax }, { y: 0.84, rx: 0.074, rz: 0.08, x: ax, z: 0.008 }, { y: 0.765, rx: 0.086, rz: 0.098, x: ax, z: 0.018 }], robe, W.arm(n), { seg: 14, matAt: (u, v) => (v > 0.88 ? gold : null) }); featherWing(g, n, s); }
    head(g, SKIN_TINT); cheeks(g, '#ff9fa8'); eyes(g, { m: mat('#3c6fd1', { ro: 0.2 }), pupil: { c: '#15264d', w: 0.55, h: 0.6 } }); brows(g, '#c9963d', { y: 1.572 }); mouth(g, { lip: '#e0a184' });
    g.ball([0, 1.45, -0.196], [0.017, 0.013, 0.013], SKIN_TINT, 'head', { seg: 10, seg2: 8 });
    // curly hair
    for (const [x, y, z, r] of [[0, 1.66, -0.1, 0.07], [0.08, 1.64, -0.11, 0.062], [-0.08, 1.64, -0.11, 0.062], [0.15, 1.6, -0.05, 0.062], [-0.15, 1.6, -0.05, 0.062], [0.18, 1.54, 0.03, 0.06], [-0.18, 1.54, 0.03, 0.06], [0, 1.68, 0.0, 0.085], [0.09, 1.66, 0.03, 0.08], [-0.09, 1.66, 0.03, 0.08], [0.13, 1.58, 0.11, 0.08], [-0.13, 1.58, 0.11, 0.08], [0, 1.62, 0.12, 0.09], [0, 1.52, 0.17, 0.08], [0.1, 1.48, 0.15, 0.075], [-0.1, 1.48, 0.15, 0.075], [0, 1.42, 0.16, 0.07], [0.17, 1.46, 0.08, 0.055], [-0.17, 1.46, 0.08, 0.055]]) g.ball([x, y, z], [r, r * 0.92, r], hair, 'hat', { seg: 9, seg2: 7 });
    g.torus([0, 1.86, 0.01], 0.125, 0.017, mat('#ffe58a', { gl: 1.2, ro: 0.4 }), 'head', { r: [Math.PI / 2 - 0.16, 0, 0], seg: 28 });
    return { top: 1.88, wings: 'feather', aura: 'sparkle' };
  },

  knight(g) {
    const steel = mat('#c3cbd6', { me: 1, ro: 0.3 }), dark = mat('#727c8a', { me: 1, ro: 0.4 }), cloth = tint('#ffffff', { ro: 0.85 }), gold = mat('#e4b14a', { me: 1, ro: 0.3 }), mail = mat('#5b6472', { me: 0.7, ro: 0.5 });
    body(g, { top: steel, bottom: mail, skin: SKIN_TINT, hand: steel, shoes: steel, sole: dark, arm: mail, belt: mat('#4b2f1c', { ro: 0.6 }), buckle: gold, split: 0.72 });
    // surcoat
    g.loft(TORSO.slice(1, 7).map((r) => ({ ...r, rx: r.rx + 0.007, rz: r.rz + 0.009 })), cloth, W.torso, { seg: 22, n: 2.35, cap0: false, cap1: false });
    skirt(g, cloth, { bottom: 0.4, flare: 0.05, hem: gold, top: 0.7, w: W.tabard, extra: 0.012 });
    g.add(starShape(0.052, 0.024, 0.012), gold, 'chest', { p: [0, 1.03, -0.139], r: [0, 0, Math.PI] });
    for (const [n, s] of SIDES) {
      const ax = s * S.shoulderX, lx = s * S.legX;
      for (let i = 0; i < 3; i++) g.ball([ax + s * (0.006 + i * 0.006), 1.18 - i * 0.034, 0], [0.086 - i * 0.004, 0.056, 0.092 - i * 0.004], i % 2 ? dark : steel, `arm${n}`, { seg: 14, seg2: 9 });
      g.ball([ax, 0.945, 0.004], [0.064, 0.05, 0.068], steel, W.arm(n), { seg: 12, seg2: 8 });
      g.loft([{ y: 0.9, rx: 0.062, rz: 0.064, x: ax }, { y: 0.82, rx: 0.058, rz: 0.06, x: ax }, { y: 0.755, rx: 0.069, rz: 0.072, x: ax }], steel, W.arm(n), { seg: 14, sub: 1 });
      g.ball([lx, 0.355, -0.018], [0.072, 0.062, 0.068], steel, W.leg(n), { seg: 12, seg2: 8 });
      g.loft([{ y: 0.31, rx: 0.074, rz: 0.077, x: lx }, { y: 0.21, rx: 0.075, rz: 0.077, x: lx }, { y: 0.1, rx: 0.062, rz: 0.066, x: lx }], steel, W.leg(n), { seg: 14, sub: 1 });
    }
    head(g, SKIN_TINT, { ears: false }); cheeks(g, '#ff9c9c'); eyes(g, {}); brows(g, '#4a3022', { y: 1.565, th: 0.011 }); mouth(g, { lip: '#e0a184', y: 1.39 });
    g.ball([0, 1.45, -0.196], [0.018, 0.014, 0.014], SKIN_TINT, 'head', { seg: 10, seg2: 8 });
    // open helmet with cheek guards, crest and raised visor
    g.shell([{ y: 1.27, rx: 0.17, rz: 0.165, z: 0.02 }, { y: 1.34, rx: 0.205, rz: 0.2, z: 0.008 }, { y: 1.47, rx: 0.223, rz: 0.217 }, { y: 1.58, rx: 0.212, rz: 0.205 }], 0.86, TAU - 0.86, steel, 'hat', { seg: 30, inner: mat('#2b2f38'), t: 0.014 });
    g.loft([{ y: 1.575, rx: 0.214, rz: 0.207 }, { y: 1.64, rx: 0.17, rz: 0.166 }, { y: 1.69, rx: 0.1, rz: 0.1 }, { y: 1.712, rx: 0.02, rz: 0.02 }], steel, 'hat', { seg: 28 });
    g.shell([{ y: 1.555, rx: 0.232, rz: 0.24, z: 0 }, { y: 1.605, rx: 0.226, rz: 0.24, z: 0 }, { y: 1.665, rx: 0.17, rz: 0.185, z: -0.01 }], -1.35, 1.35, dark, 'hat', { seg: 22, t: 0.014 });
    for (const [, s] of SIDES) g.ball([s * 0.228, 1.56, 0.02], [0.016, 0.03, 0.03], gold, 'hat', { seg: 10, seg2: 8 });
    g.tube([[0, 1.69, -0.09], [0, 1.775, -0.03], [0, 1.8, 0.07], [0, 1.72, 0.2], [0, 1.56, 0.28]], [0.02, 0.045, 0.058, 0.05, 0.008], cloth, (x, y, z) => { const a = smooth(-0.02, 0.1, z), b = smooth(0.12, 0.24, z); return ['hat', 1 - a, 'hatTip', a * (1 - b), 'hatTip2', a * b]; }, { seg: 10, n: 16, flat: 0.55, up: [1, 0, 0] });
    return { top: 1.82 };
  },

  wizard(g) {
    const robe = tint('#c9c9e0', { ro: 0.85 }), dark = tint('#7a7a98', { ro: 0.85 }), gold = mat('#f3c65a', { me: 1, ro: 0.3 }), beard = mat('#f2f1ee', { ro: 0.95 }), star = mat('#ffe27a', { gl: 0.7 });
    body(g, { top: robe, bottom: robe, skin: SKIN_TINT, hand: SKIN_TINT, shoes: mat('#5a3b26', { ro: 0.6 }), sole: mat('#33200f'), belt: mat('#5a3b26', { ro: 0.6 }), buckle: gold });
    skirt(g, robe, { bottom: 0.13, flare: 0.09, hem: gold });
    for (const [n, s] of SIDES) { const ax = s * S.shoulderX; g.loft([{ y: 1.0, rx: 0.06, rz: 0.062, x: ax }, { y: 0.88, rx: 0.076, rz: 0.084, x: ax, z: 0.012 }, { y: 0.76, rx: 0.096, rz: 0.122, x: ax, z: 0.036 }], robe, W.arm(n), { seg: 16, matAt: (u, v) => (v > 0.85 ? gold : null) }); }
    g.shell([{ y: 1.21, rx: 0.1, rz: 0.09 }, { y: 1.17, rx: 0.2, rz: 0.15, z: 0.005 }, { y: 1.08, rx: 0.262, rz: 0.17, z: 0.012 }, { y: 0.98, rx: 0.285, rz: 0.19, z: 0.03 }], 0.35, TAU - 0.35, dark, 'gear', { seg: 30, t: 0.012 });
    const sg = starShape(0.022, 0.01, 0.006);
    for (const [x, y, z, r] of [[0.1, 0.5, -0.178, 0], [-0.08, 0.38, -0.2, 0.4], [0.04, 0.28, -0.212, 0.2], [-0.13, 0.56, -0.158, 0.1]]) g.add(sg, star, W.skirt, { p: [x, y, z], r: [-0.12, x < 0 ? 0.3 : -0.3, r] });
    head(g, SKIN_TINT); cheeks(g, '#ff9c9c'); eyes(g, { y: 1.5 }); brows(g, '#eeeae4', { y: 1.562, th: 0.017, hw: 0.046, tilt: -0.1 });
    g.ball([0, 1.452, -0.205], [0.026, 0.022, 0.024], mat('#f7b79a', { ro: 0.6 }), 'head', { seg: 12, seg2: 9 });
    mouth(g, { y: 1.392, hw: 0.045, lip: '#d9937a' });
    // moustache stays, beard follows the jaw
    for (const [, s] of SIDES) g.tube([[s * 0.004, 1.42, -0.2], [s * 0.05, 1.421, -0.195], [s * 0.1, 1.392, -0.165], [s * 0.128, 1.372, -0.145]], [0.013, 0.019, 0.013, 0.001], beard, 'head', { seg: 8, n: 9 });
    const jawB = (x, y, z) => { const t = smooth(1.42, 1.34, y) * (1 - smooth(0.1, 0.18, Math.abs(x))) * 0.72; return ['head', 1 - t, 'jaw', t]; };
    g.grid(18, 9, (u, v) => { const a = lerp(-1.55, 1.55, u), c = Math.cos(a), top = lerp(1.35, 1.5, Math.abs(u * 2 - 1) ** 1.6) - 0.015, y = lerp(top, 1.02 + 0.24 * Math.abs(Math.sin(a)) ** 1.3, v), w = lerp(0.196, 0.05, v ** 1.7); const y2 = Math.max(y, 1.3); return [Math.sin(a) * w, y, -c * Math.max(0.055, lerp(-faceZ(0, y2) + 0.012, 0.15, v)) - Math.sin(v * Math.PI) * 0.03 * c - Math.sin(u * 40) * 0.004 * v]; }, beard, jawB, { back: { t: 0.02 } });
    // floppy hat
    const hat = tint('#b4b4d2', { ro: 0.85 }), hatW = (x, y) => { const a = smooth(1.7, 1.8, y), b = smooth(1.88, 1.98, y); return ['hat', 1 - a, 'hatTip', a * (1 - b), 'hatTip2', a * b]; };
    g.grid(30, 3, (u, v) => { const a = u * TAU, r = lerp(0.19, 0.355, v); return [Math.sin(a) * r, 1.585 + 0.012 * Math.sin(a * 3) * v - 0.03 * v * v, -Math.cos(a) * r * 0.98]; }, hat, 'hat', { closedU: true, back: { t: 0.014, m: dark } , flip: true });
    g.loft([{ y: 1.58, rx: 0.212, rz: 0.206 }, { y: 1.66, rx: 0.187, rz: 0.183 }, { y: 1.76, rx: 0.145, rz: 0.142, z: 0.012 }, { y: 1.86, rx: 0.1, rz: 0.1, z: 0.03 }, { y: 1.96, rx: 0.058, rz: 0.058, z: 0.055 }, { y: 2.05, rx: 0.016, rz: 0.016, z: 0.085 }], hat, hatW, { seg: 24 });
    g.loft([{ y: 1.592, rx: 0.214, rz: 0.208 }, { y: 1.615, rx: 0.218, rz: 0.212 }, { y: 1.642, rx: 0.204, rz: 0.199 }], mat('#5a3b26', { ro: 0.6 }), 'hat', { seg: 26, cap0: false, cap1: false, sub: 1 });
    g.box([0, 1.617, -0.213], [0.058, 0.05, 0.014], gold, 'hat', { rad: 0.006 });
    for (const [x, y, z, r] of [[0.07, 1.73, -0.14, 0.2], [-0.05, 1.81, -0.108, -0.2], [0.15, 1.7, 0.08, 0.1]]) g.add(sg, star, hatW, { p: [x, y, z], r: [-0.35, x > 0.1 ? 1.9 : -x * 5, r], s: [1.3, 1.3, 1] });
    sg.dispose();
    staff(g);
    return { top: 2.02, hat: true, prop: 'staff' };
  },

  robot(g) {
    const shell = tint('#ffffff', { ro: 0.35, me: 0.25 }), grey = mat('#cfd6df', { me: 0.8, ro: 0.32 }), dark = mat('#2a303c', { ro: 0.5, me: 0.3 }), led = mat('#5ff3ff', { gl: 1.25, ro: 0.4 });
    // joints
    g.loft([{ y: 0.58, rx: 0.1, rz: 0.08 }, { y: 0.7, rx: 0.1, rz: 0.085 }, { y: 0.84, rx: 0.085, rz: 0.08 }, { y: 0.92, rx: 0.1, rz: 0.09 }], dark, W.torso, { seg: 16, matAt: (u, v) => (Math.floor(v * 6) % 2 ? grey : null) });
    g.box([0, 0.665, 0], [0.27, 0.13, 0.2], shell, 'hips', { rad: 0.045 });
    g.box([0, 1.045, 0], [0.37, 0.27, 0.245], shell, 'gear', { rad: 0.06 });
    g.box([0, 1.05, -0.117], [0.21, 0.15, 0.03], dark, 'gear', { rad: 0.014 });
    g.ball([-0.055, 1.075, -0.132], [0.026, 0.026, 0.01], led, 'gear', { seg: 12, seg2: 8 });
    for (let i = 0; i < 3; i++) g.box([0.035, 1.1 - i * 0.028, -0.133], [0.07 - i * 0.016, 0.012, 0.008], i ? mat('#ffb547', { gl: 0.8 }) : mat('#69f08a', { gl: 0.9 }), 'gear', { rad: 0.003 });
    g.box([0, 1.05, 0.14], [0.2, 0.2, 0.07], grey, 'gear', { rad: 0.02 });
    for (const [, s] of SIDES) g.cyl([s * 0.055, 0.935, 0.15], 0.028, 0.036, 0.06, dark, 'gear');
    g.cyl([0, 1.215, 0], 0.075, 0.075, 0.09, dark, W.neck);
    g.torus([0, 1.215, 0], 0.075, 0.012, grey, W.neck, { r: [Math.PI / 2, 0, 0] });
    for (const [n, s] of SIDES) {
      const ax = s * S.shoulderX, lx = s * S.legX;
      g.ball([ax, S.shoulderY + 0.005, 0], [0.074, 0.074, 0.078], shell, `arm${n}`);
      g.cyl([ax, 1.05, 0], 0.036, 0.036, 0.16, dark, `arm${n}`);
      g.ball([ax, 0.945, 0], 0.048, grey, `arm${n}`, { seg: 12, seg2: 9 });
      g.loft([{ y: 0.935, rx: 0.048, rz: 0.05, x: ax }, { y: 0.9, rx: 0.066, rz: 0.068, x: ax }, { y: 0.8, rx: 0.072, rz: 0.074, x: ax }, { y: 0.762, rx: 0.056, rz: 0.058, x: ax }], shell, `fore${n}`, { seg: 14, sub: 1 });
      g.torus([ax, 0.815, 0], 0.073, 0.007, led, `fore${n}`, { r: [Math.PI / 2, 0, 0], seg: 18, seg2: 6 });
      g.cyl([ax, 0.735, 0], 0.034, 0.034, 0.05, dark, `hand${n}`);
      hand(g, n, s, dark);
      g.box([ax + s * 0.028, 0.7, 0], [0.016, 0.07, 0.074], grey, `hand${n}`, { rad: 0.007 });
      g.ball([lx, 0.61, 0], 0.062, grey, `leg${n}`, { seg: 12, seg2: 9 });
      g.cyl([lx, 0.48, 0], 0.042, 0.042, 0.2, dark, `leg${n}`);
      g.loft([{ y: 0.57, rx: 0.064, rz: 0.066, x: lx }, { y: 0.52, rx: 0.074, rz: 0.076, x: lx }, { y: 0.42, rx: 0.068, rz: 0.07, x: lx }], shell, `leg${n}`, { seg: 14, sub: 1 });
      g.ball([lx, 0.35, 0], 0.052, grey, `leg${n}`, { seg: 12, seg2: 9 });
      g.loft([{ y: 0.325, rx: 0.058, rz: 0.062, x: lx }, { y: 0.26, rx: 0.08, rz: 0.084, x: lx }, { y: 0.14, rx: 0.076, rz: 0.08, x: lx }, { y: 0.115, rx: 0.058, rz: 0.062, x: lx }], shell, `shin${n}`, { seg: 14, sub: 1 });
      g.ball([lx, S.ankle, 0], 0.042, dark, `foot${n}`, { seg: 10, seg2: 8 });
      g.box([lx, 0.042, -0.035], [0.135, 0.084, 0.225], shell, `foot${n}`, { rad: 0.032 });
      g.box([lx, 0.012, -0.035], [0.142, 0.024, 0.235], dark, `foot${n}`, { rad: 0.01 });
      // ear discs
      g.cyl([s * 0.215, 1.47, 0], 0.058, 0.05, 0.04, grey, 'head', { r: [0, 0, s * -Math.PI / 2] });
      g.cyl([s * 0.236, 1.47, 0], 0.028, 0.028, 0.012, led, 'head', { r: [0, 0, s * -Math.PI / 2] });
    }
    g.box([0, 1.475, 0], [0.42, 0.36, 0.37], shell, 'head', { rad: 0.095 });
    g.box([0, 1.475, -0.165], [0.345, 0.27, 0.06], dark, 'head', { rad: 0.028 });
    // screen face: eyes, and a mouth like a sound meter that the jaw opens
    for (const [n, s] of SIDES) { g.box([s * 0.08, 1.505, -0.196], [0.068, 0.084, 0.012], led, `eye${n}`, { rad: 0.02 }); g.box([s * 0.08 + 0.014, 1.525, -0.2035], [0.018, 0.022, 0.006], mat('#ffffff', { gl: 1 }), `eye${n}`, { rad: 0.004 }); }
    for (let i = -3; i <= 3; i++) {
      const x = i * 0.0235, h = 0.0075, k = 1 - Math.abs(i) * 0.2;
      g.grid(1, 1, (u, v) => [x + (u - 0.5) * 0.017, 1.41 + (v < 0.5 ? h : -h) * 0.5, -0.1985], led, (vx, vy) => { const lo = vy < 1.41; return lo ? ['head', 1 - k * 0.72, 'jaw', k * 0.72] : ['head', 1]; }, { flip: true });
    }
    g.cyl([0, 1.69, 0], 0.012, 0.009, 0.1, grey, 'hatTip'); g.ball([0, 1.755, 0], 0.03, led, 'hatTip', { seg: 12, seg2: 9 });
    return { top: 1.8, jaw: { rot: 0, y: -0.1, z: 0 }, helm: 1.24 };
  },

  skeleton(g) {
    const bone = mat('#f1ecdc', { ro: 0.6, gl: 0.04 }), old = mat('#cfc6ac', { ro: 0.7 }), black = mat('#17141c', { ro: 0.9 }), acc = tint('#ffffff', { ro: 0.85 }), glow = tint('#ffffff', { gl: 1.4 });
    const knob = (p, r, b) => g.ball(p, r, bone, b, { seg: 10, seg2: 7 });
    // spine, ribs, pelvis
    for (let i = 0; i < 9; i++) g.ball([0, 0.72 + i * 0.058, 0.03], [0.034, 0.024, 0.034], i % 2 ? old : bone, W.torso, { seg: 9, seg2: 6 });
    for (let i = 0; i < 5; i++) { const y = 1.13 - i * 0.057, R = [0.135, 0.158, 0.162, 0.15, 0.125][i]; g.torus([0, y, 0], R, 0.0145, bone, W.torso, { r: [Math.PI / 2 + 0.16, 0, Math.PI / 2 + 0.36], s: [0.74, 1, 1], arc: TAU - 0.72, seg: 22, seg2: 6 }); }
    g.box([0, 1.045, -0.112], [0.042, 0.2, 0.02], bone, 'chest', { rad: 0.009, r: [0.08, 0, 0] });
    for (const [, s] of SIDES) { g.tube([[s * 0.01, 1.15, -0.095], [s * 0.12, 1.185, -0.05], [s * 0.225, 1.17, 0]], [0.015, 0.013, 0.017], bone, 'chest', { seg: 7, n: 8 }); g.ball([s * 0.07, 0.675, 0.008], [0.082, 0.062, 0.05], bone, 'hips', { r: [0, 0, s * 0.5], seg: 12, seg2: 8 }); g.ball([s * 0.068, 0.672, -0.038], [0.03, 0.026, 0.016], black, 'hips', { seg: 9, seg2: 7 }); }
    knob([0, 0.63, -0.012], [0.05, 0.03, 0.035], 'hips');
    for (const [n, s] of SIDES) {
      const ax = s * S.shoulderX, lx = s * S.legX, long = (pts, r, b) => g.tube(pts, r, bone, b, { seg: 8, n: 8 });
      knob([ax, S.shoulderY, 0], 0.042, `arm${n}`); long([[ax, 1.15, 0], [ax, 1.05, 0], [ax, 0.95, 0]], [0.028, 0.019, 0.026], `arm${n}`); knob([ax, 0.945, 0], [0.036, 0.032, 0.034], `arm${n}`);
      for (const z of [-0.016, 0.016]) long([[ax, 0.94, z], [ax, 0.85, z * 1.3], [ax, 0.76, z]], [0.016, 0.0115, 0.016], `fore${n}`);
      knob([ax, 0.755, 0], [0.03, 0.022, 0.036], `hand${n}`); g.ball([ax, 0.71, 0], [0.021, 0.036, 0.042], old, `hand${n}`, { seg: 10, seg2: 7 });
      for (let i = 0; i < 4; i++) { const z = (i - 1.5) * 0.021; long([[ax, 0.69, z * 0.8], [ax - s * 0.004, 0.64, z], [ax - s * 0.013, 0.598, z]], [0.0115, 0.0085, 0.009], `fing${n}`); knob([ax - s * 0.003, 0.645, z], 0.0125, `fing${n}`); }
      long([[ax - s * 0.008, 0.725, -0.034], [ax - s * 0.018, 0.69, -0.06], [ax - s * 0.024, 0.655, -0.066]], [0.013, 0.01, 0.009], `hand${n}`);
      knob([lx, 0.625, 0], 0.048, `leg${n}`); long([[lx, 0.62, 0], [lx, 0.48, 0], [lx, 0.36, 0]], [0.033, 0.0235, 0.034], `leg${n}`); knob([lx, 0.35, -0.004], [0.046, 0.042, 0.046], `leg${n}`);
      long([[lx, 0.34, 0], [lx, 0.21, 0.004], [lx, 0.09, 0]], [0.032, 0.021, 0.026], `shin${n}`); long([[lx + s * 0.024, 0.33, 0.012], [lx + s * 0.03, 0.21, 0.014], [lx + s * 0.022, 0.1, 0.008]], [0.012, 0.009, 0.012], `shin${n}`);
      knob([lx, S.ankle - 0.012, 0.012], [0.036, 0.034, 0.045], `foot${n}`);
      for (let i = 0; i < 3; i++) long([[lx + (i - 1) * 0.02, 0.06, -0.01], [lx + (i - 1) * 0.032, 0.035, -0.08], [lx + (i - 1) * 0.036, 0.018, -0.145]], [0.02, 0.0145, 0.0145], `foot${n}`);
      g.ball([lx, 0.025, 0.03], [0.036, 0.026, 0.04], bone, `foot${n}`, { seg: 10, seg2: 7 });
    }
    // skull: cranium, cheekbones, teeth on the moving jaw
    const H = { rx: 0.196, ry: 0.2, rz: 0.19 };
    g.grid(26, 16, (u, v) => { const a = u * TAU, p = v * Math.PI, uy = -Math.cos(p) * (Math.cos(p) > 0.55 ? 0.8 : 1), r = Math.sin(p) * (uy < 0 ? 1 - 0.16 * uy * uy : 1); return [Math.sin(a) * r * H.rx, 1.5 + uy * H.ry * (uy < 0 ? 0.84 : 1), -Math.cos(a) * r * H.rz]; }, bone, 'head', { closedU: true });
    g.box([0, 1.385, -0.115], [0.17, 0.07, 0.13], bone, 'head', { rad: 0.03 });
    for (const [n, s] of SIDES) {
      g.ball([s * 0.078, 1.5, -0.163], [0.056, 0.06, 0.03], black, 'head', { r: [0, -s * 0.34, s * 0.12] });
      g.ball([s * 0.076, 1.498, -0.186], [0.02, 0.022, 0.011], glow, `eye${n}`, { seg: 10, seg2: 8 });
      g.ball([s * 0.135, 1.425, -0.1], [0.045, 0.024, 0.05], bone, 'head', { r: [0, -s * 0.5, 0], seg: 10, seg2: 7 });
      g.tube([[s * 0.008, 1.45, -0.184], [s * 0.018, 1.428, -0.184]], [0.009, 0.013], black, 'head', { seg: 6, n: 3 });
      g.tube([[s * 0.142, 1.43, 0.0], [s * 0.136, 1.345, -0.03], [s * 0.088, 1.302, -0.115]], [0.021, 0.022, 0.026], bone, 'jaw', { seg: 8, n: 8 });
    }
    g.box([0, 1.305, -0.13], [0.19, 0.045, 0.075], bone, 'jaw', { rad: 0.02 });
    g.box([0, 1.345, -0.1], [0.14, 0.05, 0.1], black, 'head', { rad: 0.02 });
    for (let i = 0; i < 6; i++) { const x = (i - 2.5) * 0.027, z = -0.176 + Math.abs(i - 2.5) ** 2 * 0.0042; g.box([x, 1.352, z], [0.023, 0.03, 0.02], mat('#fffdf2', { ro: 0.4 }), 'head', { rad: 0.006 }); g.box([x, 1.328, z + 0.004], [0.022, 0.024, 0.02], mat('#fffdf2', { ro: 0.4 }), 'jaw', { rad: 0.006 }); }
    // scarf and a torn cape bit in the player's color
    g.torus([0, 1.2, 0.0], 0.105, 0.042, acc, 'chest', { r: [Math.PI / 2 - 0.12, 0, 0], s: [1.1, 0.95, 1], seg2: 9 });
    g.tube([[0.07, 1.19, -0.1], [0.1, 1.08, -0.16], [0.095, 0.94, -0.162]], [0.035, 0.042, 0.032], acc, 'gear', { flat: 0.3, n: 8, up: [0, 0, 1] });
    g.tube([[0.03, 1.18, -0.1], [0.035, 1.1, -0.158], [0.025, 1.0, -0.158]], [0.03, 0.036, 0.028], tint('#cfcfd8', { ro: 0.85 }), 'gear', { flat: 0.3, n: 8, up: [0, 0, 1] });
    return { top: 1.72, jaw: { rot: -0.36, y: -0.012, z: 0 } };
  },

  astronaut(g) {
    const suit = mat('#f2f4f8', { ro: 0.55 }), grey = mat('#a9b2c0', { ro: 0.5, me: 0.3 }), acc = tint('#ffffff', { ro: 0.5 }), dark = mat('#2c3340', { ro: 0.5 });
    body(g, { top: suit, bottom: suit, skin: SKIN_TINT, hand: acc, shoes: suit, sole: mat('#5c6675'), boot: acc, slim: 1.1, cuff: grey, belt: grey, buckle: acc });
    for (const [n, s] of SIDES) {
      const ax = s * S.shoulderX, lx = s * S.legX;
      for (const y of [1.03, 0.9]) g.loft([{ y: y + 0.02, rx: 0.064, rz: 0.067, x: ax }, { y, rx: 0.074, rz: 0.077, x: ax }, { y: y - 0.02, rx: 0.064, rz: 0.067, x: ax }], y > 1 ? acc : suit, W.arm(n), { seg: 14, sub: 1 });
      g.loft([{ y: 0.44, rx: 0.084, rz: 0.088, x: lx }, { y: 0.41, rx: 0.094, rz: 0.098, x: lx }, { y: 0.38, rx: 0.082, rz: 0.086, x: lx }], suit, W.leg(n), { seg: 14, sub: 1 });
      g.torus([lx, 0.53, 0], 0.095, 0.012, acc, W.leg(n), { r: [Math.PI / 2, 0, 0], seg2: 6 });
      g.cyl([s * 0.075, 1.02, 0.2], 0.05, 0.05, 0.26, grey, 'gear'); g.ball([s * 0.075, 1.15, 0.2], [0.05, 0.03, 0.05], grey, 'gear', { seg: 12, seg2: 8 });
    }
    g.box([0, 1.02, 0.165], [0.26, 0.32, 0.12], suit, 'gear', { rad: 0.035 });
    g.box([0, 1.03, -0.14], [0.17, 0.11, 0.045], grey, 'gear', { rad: 0.014 });
    for (const [x, c] of [[-0.05, '#ff5c6c'], [0, '#ffd166'], [0.05, '#4be08a']]) g.ball([x, 1.05, -0.163], [0.014, 0.014, 0.008], mat(c, { gl: 0.7 }), 'gear', { seg: 9, seg2: 7 });
    g.box([0, 1.008, -0.163], [0.11, 0.022, 0.006], dark, 'gear', { rad: 0.003 });
    g.loft([{ y: 1.18, rx: 0.135, rz: 0.125 }, { y: 1.215, rx: 0.165, rz: 0.158 }, { y: 1.25, rx: 0.16, rz: 0.155 }], grey, W.neck, { seg: 24 });
    head(g, SKIN_TINT, { ears: false }); cheeks(g, '#ff9c9c'); eyes(g, {}); brows(g, '#4a3022', { y: 1.565 }); mouth(g, { lip: '#e0a184' });
    g.ball([0, 1.45, -0.196], [0.017, 0.013, 0.013], SKIN_TINT, 'head', { seg: 10, seg2: 8 });
    g.shell([{ y: 1.235, rx: 0.17, rz: 0.165 }, { y: 1.33, rx: 0.235, rz: 0.23 }, { y: 1.47, rx: 0.262, rz: 0.256 }, { y: 1.585, rx: 0.236, rz: 0.23 }], 0.92, TAU - 0.92, suit, 'hat', { seg: 34, inner: mat('#39445c', { ro: 0.6 }), t: 0.016 });
    g.loft([{ y: 1.575, rx: 0.239, rz: 0.233 }, { y: 1.655, rx: 0.186, rz: 0.182 }, { y: 1.71, rx: 0.115, rz: 0.115 }, { y: 1.732, rx: 0.02, rz: 0.02 }], suit, 'hat', { seg: 30 });
    // rim of the opening and the lifted gold visor
    const rim = []; for (let i = 0; i <= 18; i++) { const a = (i / 18) * TAU, x = Math.sin(a) * 0.202, y = 1.445 + Math.cos(a) * 0.158; const ry = clamp((y - 1.47) / 0.262, -1, 1), R = 0.262 * Math.sqrt(1 - ry * ry * 0.9); rim.push([x, y, -Math.sqrt(Math.max(0.0001, R * R - x * x)) - 0.0]); }
    g.tube(rim, [0.014, 0.014], grey, 'hat', { seg: 7, n: 44 });
    g.shell([{ y: 1.575, rx: 0.262, rz: 0.27 }, { y: 1.64, rx: 0.226, rz: 0.24 }, { y: 1.71, rx: 0.15, rz: 0.165 }], -1.2, 1.2, mat('#ffbf3f', { me: 1, ro: 0.18 }), 'hat', { seg: 22, t: 0.012 });
    for (const [, s] of SIDES) g.cyl([s * 0.262, 1.49, 0.0], 0.05, 0.044, 0.035, acc, 'hat', { r: [0, 0, s * -Math.PI / 2] });
    g.shell([{ y: 1.54, rx: 0.268, rz: 0.262 }, { y: 1.565, rx: 0.256, rz: 0.25 }], 1.25, TAU - 1.25, acc, 'hat', { seg: 24, sub: 1 });
    return { top: 1.75 };
  },

  alien(g) {
    const green = mat('#7ed957', { ro: 0.45 }), deep = mat('#4fae3d', { ro: 0.5 }), suit = mat('#525c7a', { ro: 0.35, me: 0.5 }), acc = tint('#ffffff', { ro: 0.4, gl: 0.25 }), dark = mat('#2c3349', { ro: 0.5 }), bulb = tint('#ffffff', { gl: 1.2 });
    body(g, { top: suit, bottom: dark, skin: green, hand: green, shoes: suit, sole: acc, slim: 0.9, cuff: acc, belt: acc, buckle: mat('#e9f6ff', { me: 1 }) });
    g.torus([0, 1.19, 0], 0.092, 0.022, acc, 'chest', { r: [Math.PI / 2 - 0.1, 0, 0], s: [1.05, 0.95, 1] });
    g.torus([0, 1.02, -0.121], 0.034, 0.009, acc, 'chest', { r: [0.06, 0, 0], seg: 18 }); g.ball([0, 1.02, -0.121], [0.02, 0.02, 0.01], bulb, 'chest', { seg: 10, seg2: 8 });
    for (const [, s] of SIDES) g.tube([[s * 0.035, 1.02, -0.12], [s * 0.1, 1.05, -0.112], [s * 0.165, 1.13, -0.07]], [0.008, 0.008, 0.008], acc, 'chest', { seg: 6, n: 8 });
    const H = { rx: 0.225, ry: 0.225, rz: 0.2 };
    head(g, green, { H, ears: false });
    eyes(g, { H, x: 0.098, y: 1.49, r: [0.061, 0.079, 0.02], c: '#10111f', tilt: -0.32 });
    g.ball([0, 1.6, faceZ(0, 1.6, H) + 0.002], [0.03, 0.036, 0.012], mat('#10111f', { ro: 0.2 }), 'eyeL', { seg: 12, seg2: 9 }); g.ball([0.009, 1.614, faceZ(0, 1.6, H) - 0.01], [0.008, 0.01, 0.004], mat('#ffffff', { gl: 0.9 }), 'eyeL', { seg: 8, seg2: 6 });
    mouth(g, { H, y: 1.382, hw: 0.05, lip: '#4fae3d', dark: '#1c3a17', tongue: '#c86be0', teeth: false });
    for (const [, s] of SIDES) { g.tube([[s * 0.075, 1.66, 0], [s * 0.1, 1.75, -0.01], [s * 0.145, 1.82, -0.02]], [0.017, 0.011, 0.01], green, (x, y) => { const t = smooth(1.68, 1.8, y); return ['head', 1 - t, 'hatTip', t]; }, { seg: 8, n: 8 }); g.ball([s * 0.148, 1.835, -0.02], 0.03, bulb, 'hatTip', { seg: 12, seg2: 9 }); g.ball([s * 0.22, 1.45, 0.01], [0.022, 0.034, 0.026], deep, 'head', { seg: 10, seg2: 8 }); }
    return { top: 1.86, helm: 1.13 };
  },
};

function torsoZ(x, y) { // front surface of the torso
  let i = 0; while (i < TORSO.length - 2 && TORSO[i + 1].y < y) i++;
  const r = ringAt(TORSO, i, clamp((y - TORSO[i].y) / (TORSO[i + 1].y - TORSO[i].y), 0.0001, 0.9999)), k = 1 - Math.min(1, Math.abs(x) / r.rx) ** 2.35;
  return -r.rz * Math.max(0, k) ** (1 / 2.35);
}
function dome(g, m, { from = 0.05, k = 1.06, ridges = 0, bone = 'hat' } = {}) {
  g.grid(28, 8, (u, v) => { const a = u * TAU, uy = lerp(from / HEAD.ry, 1, Math.sin(v * Math.PI / 2)), r = Math.sqrt(Math.max(0, 1 - uy * uy)) * (1 + ridges * Math.cos(a * 14)); return [Math.sin(a) * r * HEAD.rx * k, S.headY + uy * HEAD.ry * k, -Math.cos(a) * r * HEAD.rz * k]; }, m, bone, { closedU: true });
}
function skirt(g, m, { top = 0.76, bottom, flare, hem = null, w = W.skirt, extra = 0 }) {
  const R = []; for (const t of [0, 0.2, 0.4, 0.6, 0.8, 0.93, 1]) { const y = lerp(top, bottom, t); R.push({ y, rx: 0.156 + extra * Math.min(1, t * 3) + flare * t ** 0.9, rz: 0.122 + extra * Math.min(1, t * 3) + flare * 1.15 * t ** 0.9 }); }
  g.shell(R, 0, TAU, m, w, { seg: 26, t: 0.01, n: 2.2, sub: 1, inner: mat('#2a2633'), matAt: hem ? (u, v) => (v > 0.84 ? hem : null) : null });
}
function batWing(g, n, s, bone, skin, claw) {
  // root at the shoulder blade, wrist up and out, three finger tips, then back to the body
  const k = 0.86, at = (x, y, z) => [s * (0.05 + (x - 0.05) * k), 1.1 + (y - 1.1) * k, z];
  const root = at(0.05, 1.12, 0.12), wrist = at(0.33, 1.4, 0.14), tips = [at(0.82, 1.46, 0.2), at(0.8, 1.06, 0.21), at(0.55, 0.76, 0.18), at(0.1, 0.74, 0.13)];
  const w = (x) => { const t = smooth(0.23, 0.35, Math.abs(x)); return [`wing${n}`, 1 - t, `wing${n}2`, t]; };
  const P = (a, b, t) => [lerp(a[0], b[0], t), lerp(a[1], b[1], t), lerp(a[2], b[2], t)];
  const panel = (A0, A1, B0, B1, sc) => g.grid(6, 5, (u, v) => { const a = P(A0, A1, v), b = P(B0, B1, v), p = P(a, b, u), pull = sc * Math.sin(u * Math.PI) * v; const c = P(A0, B0, u); return [p[0] + (c[0] - p[0]) * pull, p[1] + (c[1] - p[1]) * pull, p[2] + 0.018 * Math.sin(u * Math.PI) * Math.sin(v * Math.PI)]; }, skin, w, { back: { t: 0.006, m: bone } });
  panel(wrist, tips[0], wrist, tips[1], 0.28); panel(wrist, tips[1], wrist, tips[2], 0.28); panel(wrist, tips[2], root, tips[3], 0.2);
  g.tube([root, at(0.17, 1.3, 0.145), wrist], [0.021, 0.017, 0.016], bone, w, { seg: 8, n: 8 });
  g.ball(wrist, 0.02, bone, `wing${n}2`, { seg: 9, seg2: 7 });
  g.tube([wrist, at(0.345, 1.46, 0.135), at(0.33, 1.5, 0.115)], [0.012, 0.008, 0.001], claw, `wing${n}2`, { seg: 7, n: 5 });
  for (let i = 0; i < 3; i++) { const mid = P(wrist, tips[i], 0.5); mid[2] -= 0.004; mid[1] += 0.022; g.tube([wrist, mid, tips[i]], [0.0125, 0.009, 0.003], bone, w, { seg: 7, n: 8 }); }
}
function featherWing(g, n, s) {
  const white = mat('#ffffff', { ro: 0.75, gl: 0.12 }), pale = mat('#e3ecfb', { ro: 0.75, gl: 0.1 }), w = (x) => { const t = smooth(0.23, 0.35, Math.abs(x)); return [`wing${n}`, 1 - t, `wing${n}2`, t]; };
  const arm = new THREE.CatmullRomCurve3([[0.05, 1.12, 0.12], [0.18, 1.33, 0.15], [0.36, 1.42, 0.16], [0.6, 1.38, 0.18]].map((p) => new THREE.Vector3(s * p[0], p[1], p[2])));
  const p = new THREE.Vector3(), row = (cnt, len0, len1, th, dz, m) => {
    for (let i = 0; i < cnt; i++) {
      const t = (i + 0.4) / cnt; arm.getPoint(t, p);
      const a = lerp(0.12, 1.18, t ** 1.2), L = lerp(len0, len1, Math.sin(t * 2.2)), ux = s * Math.sin(a), uy = -Math.cos(a);
      g.ball([p.x + ux * L * 0.5, p.y + uy * L * 0.5, p.z + dz + i * 0.0012], [th, L * 0.56, 0.0085], m, w, { r: [0, 0, s * a], seg: 8, seg2: 7 });
    }
  };
  row(11, 0.36, 0.44, 0.036, 0.012, white); row(9, 0.2, 0.26, 0.037, -0.002, pale); row(7, 0.11, 0.14, 0.038, -0.014, white);
  g.tube([[0.05, 1.12, 0.12], [0.18, 1.33, 0.145], [0.36, 1.42, 0.155], [0.6, 1.38, 0.175]].map((q) => [s * q[0], q[1], q[2]]), [0.03, 0.036, 0.032, 0.012], white, w, { seg: 9, n: 12 });
}
// Idle props: held in the right hand, the shaft runs along the hand's z axis (up = -z when the forearm points forward).
function trident(g) {
  const x = S.shoulderX, y = 0.755 - S.palm, sh = mat('#3a1218', { ro: 0.5 }), iron = mat('#c9372f', { me: 1, ro: 0.3, gl: 0.15 }), gold = mat('#f0b440', { me: 1, ro: 0.3 });
  g.tube([[x, y, 0.98], [x, y, 0], [x, y, -0.55]], [0.013, 0.015, 0.014], sh, 'prop', { seg: 8, n: 6 });
  g.ball([x, y, 0.985], [0.02, 0.02, 0.03], gold, 'prop', { seg: 8, seg2: 6 }); g.ball([x, y, -0.55], [0.024, 0.024, 0.03], gold, 'prop', { seg: 10, seg2: 7 });
  g.tube([[x - 0.105, y, -0.74], [x - 0.1, y, -0.64], [x, y, -0.59], [x + 0.1, y, -0.64], [x + 0.105, y, -0.74]], [0.013, 0.015, 0.016, 0.015, 0.013], iron, 'prop', { seg: 8, n: 16 });
  g.tube([[x, y, -0.55], [x, y, -0.76]], [0.015, 0.013], iron, 'prop', { seg: 8, n: 3 });
  for (const [dx, z, h] of [[-0.105, -0.77, 0.1], [0.105, -0.77, 0.1], [0, -0.81, 0.13]]) g.cyl([x + dx, y, z], 0.028, 0.001, h, iron, 'prop', { r: [-Math.PI / 2, 0, 0], s: [1, 1, 0.55], seg: 8 });
}
function staff(g) {
  const x = S.shoulderX, y = 0.755 - S.palm, wood = mat('#7a5230', { ro: 0.8 });
  g.tube([[x, y, 0.98], [x + 0.01, y, 0.3], [x - 0.008, y, -0.2], [x, y, -0.56]], [0.014, 0.018, 0.017, 0.02], wood, 'prop', { seg: 8, n: 14 });
  g.tube([[x, y, -0.55], [x + 0.06, y, -0.62], [x + 0.055, y, -0.72], [x - 0.02, y, -0.76], [x - 0.065, y, -0.69]], [0.02, 0.018, 0.015, 0.012, 0.004], wood, 'prop', { seg: 8, n: 16 });
  g.ball([x, y, -0.665], 0.04, tint('#ffffff', { gl: 1.3 }), 'prop', { seg: 14, seg2: 10 });
}

const skinCache = new Map();
/** Geometry + info of a skin ('classic' or an id of skins.js). Built once, shared by all players, never disposed. */
export function skinModel(id) {
  if (!BUILD[id]) id = 'classic';
  let s = skinCache.get(id);
  if (!s) { const g = new Geo(); const info = BUILD[id](g); s = { id, geometry: g.build(), ...info }; skinCache.set(id, s); }
  return s;
}

// ------------------------------------------------------------------ outfits (minigames: game.wear)
const METAL = { me: 1, ro: 0.3, pal: 2 };
const steel = (shade = '#ffffff') => mat(shade, METAL);
const BRASS = mat('#e4b14a', { me: 1, ro: 0.3 });
const INNER = mat('#1d2027', { ro: 0.9 });

function fullHelm(g) {
  const s = steel(), d = steel('#a6a6ae');
  // shell with an open face; the visor covers it and lifts while the player talks
  g.shell([{ y: 1.235, rx: 0.2, rz: 0.198, z: 0.004 }, { y: 1.33, rx: 0.23, rz: 0.224 }, { y: 1.47, rx: 0.241, rz: 0.234 }, { y: 1.6, rx: 0.236, rz: 0.229 }], 0.95, TAU - 0.95, s, 'helm', { seg: 32, inner: INNER, t: 0.016, sub: 1 });
  g.loft([{ y: 1.6, rx: 0.238, rz: 0.231 }, { y: 1.655, rx: 0.225, rz: 0.219 }, { y: 1.71, rx: 0.17, rz: 0.166 }, { y: 1.735, rx: 0.075, rz: 0.075 }, { y: 1.74, rx: 0.01, rz: 0.01 }], s, 'helm', { seg: 30, cap0: false });
  g.loft([{ y: 1.592, rx: 0.243, rz: 0.236 }, { y: 1.605, rx: 0.248, rz: 0.241 }, { y: 1.622, rx: 0.242, rz: 0.235 }], BRASS, 'helm', { seg: 30, sub: 1, cap0: false, cap1: false });
  g.shell([{ y: 1.232, rx: 0.206, rz: 0.204, z: 0.004 }, { y: 1.262, rx: 0.219, rz: 0.216, z: 0.003 }], 0.95, TAU - 0.95, BRASS, 'helm', { seg: 28, sub: 1, t: 0.016 });
  // visor: plates around a real eye slit, brass cross, breathing holes
  const V = 'visor', R = (y, e = 0) => { const k = clamp((y - 1.24) / 0.23, 0, 1); return { y, rx: lerp(0.214, 0.253, k) + e, rz: lerp(0.225, 0.262, k) + e }; };
  g.shell([R(1.525), R(1.555), R(1.595)], -1.12, 1.12, s, V, { seg: 24, sub: 1, inner: INNER, t: 0.014 });
  g.shell([R(1.262), R(1.33), R(1.4), R(1.478)], -1.12, 1.12, s, V, { seg: 24, sub: 1, inner: INNER, t: 0.014 });
  for (const sd of [-1, 1]) g.shell([R(1.47), R(1.53)], sd * 0.84, sd * 1.12, s, V, { seg: 5, sub: 1, inner: INNER, t: 0.014 });
  g.box([0, 1.43, -0.268], [0.026, 0.32, 0.016], BRASS, V, { rad: 0.006, r: [0.07, 0, 0] });
  g.shell([R(1.468, 0.006), R(1.492, 0.006)], -1.12, 1.12, BRASS, V, { seg: 24, sub: 1, t: 0.014 });
  g.shell([R(1.52, 0.005), R(1.54, 0.005)], -1.12, 1.12, BRASS, V, { seg: 24, sub: 1, t: 0.014 });
  for (const sd of [-1, 1]) {
    for (let i = 0; i < 3; i++) for (let j = 0; j < 3; j++) { const a = sd * (0.26 + i * 0.17), y = 1.418 - j * 0.042, r = R(y, 0.0075); g.ball([Math.sin(a) * r.rx, y, -Math.cos(a) * r.rz], [0.0095, 0.0095, 0.003], INNER, V, { r: [0, -a, 0], seg: 8, seg2: 6 }); }
    g.cyl([sd * 0.247, 1.53, 0], 0.036, 0.03, 0.026, BRASS, 'helm', { r: [0, 0, sd * -Math.PI / 2] });
  }
}
function hornedHelm(g) {
  const s = steel(), d = steel('#a3a3ab'), horn = mat('#efe3c4', { ro: 0.5 });
  g.loft([{ y: 1.53, rx: 0.228, rz: 0.222 }, { y: 1.6, rx: 0.212, rz: 0.207 }, { y: 1.67, rx: 0.16, rz: 0.158 }, { y: 1.72, rx: 0.085, rz: 0.085 }, { y: 1.738, rx: 0.01, rz: 0.01 }], s, 'helm', { seg: 28, cap0: false });
  g.loft([{ y: 1.515, rx: 0.226, rz: 0.22 }, { y: 1.535, rx: 0.237, rz: 0.231 }, { y: 1.57, rx: 0.228, rz: 0.222 }], d, 'helm', { seg: 28, sub: 1, cap0: false, cap1: false });
  g.box([0, 1.64, 0], [0.034, 0.21, 0.33], d, 'helm', { rad: 0.014 });
  g.box([0, 1.47, -0.222], [0.03, 0.13, 0.018], s, 'helm', { rad: 0.007 });
  for (const sd of [-1, 1]) {
    g.shell([{ y: 1.53, rx: 0.222, rz: 0.216 }, { y: 1.44, rx: 0.219, rz: 0.212 }, { y: 1.35, rx: 0.198, rz: 0.194 }], sd * 1.02, sd * 1.95, d, 'helm', { seg: 8, sub: 1, inner: INNER, t: 0.014 });
    g.cyl([sd * 0.222, 1.6, 0], 0.052, 0.046, 0.05, BRASS, 'helm', { r: [0, 0, sd * -(Math.PI / 2 - 0.35)] });
    g.tube([[sd * 0.215, 1.6, 0], [sd * 0.315, 1.645, -0.005], [sd * 0.375, 1.74, -0.03], [sd * 0.365, 1.855, -0.055]], [0.044, 0.038, 0.026, 0.001], horn, 'helm', { seg: 11, n: 16, matAt: (u, v) => (v > 0.78 ? mat('#6d543a', { ro: 0.5 }) : null) });
    for (let i = 0; i < 4; i++) { const a = sd * (0.35 + i * 0.62); g.ball([Math.sin(a) * 0.236, 1.538, -Math.cos(a) * 0.23], 0.011, BRASS, 'helm', { seg: 7, seg2: 5 }); }
  }
}
function plumeGeo(g) {
  const m = mat('#ffffff', { pal: 3, ro: 0.85 }), d = mat('#c4c4c4', { pal: 3, ro: 0.9 });
  g.cyl([0, 1.75, 0.015], 0.024, 0.018, 0.05, BRASS, 'helm');
  for (const [dx, sc, mm] of [[0, 1, m], [0.034, 0.86, d], [-0.034, 0.86, d]]) g.tube([[dx * 0.4, 1.755, 0.015], [dx, 1.755 + 0.1 * sc, 0.05], [dx * 1.5, 1.755 + 0.115 * sc, 0.14], [dx * 1.7, 1.755 + 0.03 * sc, 0.25], [dx * 1.6, 1.755 - 0.12 * sc, 0.315]], [0.016, 0.044, 0.056, 0.046, 0.004], mm, W.plume, { seg: 9, n: 16, flat: 0.62, up: [1, 0, 0] });
}
function armour(g, custom) {
  const s = steel(), d = steel('#9a9aa4'), T = TORSO.slice(3, 9).map((r) => ({ ...r, rx: r.rx + 0.026, rz: r.rz + 0.028 }));
  const chestB = custom ? 'chest' : W.torso;
  T[T.length - 1] = { y: 1.212, rx: 0.115, rz: 0.1 };
  g.loft([{ y: 0.76, rx: 0.168, rz: 0.136 }, ...T], s, chestB, { seg: 26, n: 2.35, cap0: false, cap1: false });
  // ridge, collar, belt plates
  g.grid(4, 10, (u, v) => { const y = lerp(1.17, 0.8, v), x = lerp(-0.02, 0.02, u); return [x, y, torsoZ(x, y) - 0.03 - 0.012 * (1 - Math.abs(u * 2 - 1))]; }, d, chestB, { flip: true });
  g.torus([0, 1.2, 0], 0.112, 0.019, BRASS, 'chest', { r: [Math.PI / 2 - 0.1, 0, 0], s: [1.05, 0.95, 1], seg2: 7 });
  g.loft([{ y: 0.755, rx: 0.172, rz: 0.139 }, { y: 0.775, rx: 0.18, rz: 0.147 }, { y: 0.8, rx: 0.172, rz: 0.14 }], BRASS, custom ? 'chest' : W.torso, { seg: 26, n: 2.35, sub: 1, cap0: false, cap1: false });
  if (custom) return;
  for (const [n, sd] of SIDES) {
    const ax = sd * S.shoulderX, lx = sd * S.legX;
    // tassets over the hips
    for (let i = 0; i < 2; i++) g.shell([{ y: 0.77 - i * 0.075, rx: 0.178 + i * 0.012, rz: 0.145 + i * 0.012 }, { y: 0.67 - i * 0.075, rx: 0.196 + i * 0.012, rz: 0.165 + i * 0.012 }], sd * 0.12, sd * 1.75, i ? d : s, (x, y) => { const t = smooth(0.72, 0.55, y) * 0.55; return ['hips', 1 - t, `leg${n}`, t]; }, { seg: 9, sub: 1, t: 0.012 });
    // pauldrons: three overlapping plates
    for (let i = 2; i >= 0; i--) g.ball([ax + sd * (0.012 + i * 0.008), 1.185 - i * 0.043, 0], [0.1 - i * 0.004, 0.066, 0.108 - i * 0.005], i % 2 ? d : s, (x, y) => ['chest', i ? 0.15 : 0.4, `arm${n}`, i ? 0.85 : 0.6], { seg: 16, seg2: 9 });
    g.torus([ax + sd * 0.012, 1.176, 0], 0.103, 0.0085, BRASS, (x, y) => ['chest', 0.4, `arm${n}`, 0.6], { r: [Math.PI / 2, 0, 0], s: [0.97, 1.05, 1], seg2: 6 });
    // elbow, gauntlet, hand plate
    g.ball([ax + sd * 0.004, 0.945, 0.008], [0.07, 0.055, 0.074], s, W.arm(n), { seg: 12, seg2: 8 });
    g.loft([{ y: 0.905, rx: 0.075, rz: 0.077, x: ax }, { y: 0.89, rx: 0.077, rz: 0.079, x: ax }, { y: 0.77, rx: 0.06, rz: 0.063, x: ax }, { y: 0.752, rx: 0.062, rz: 0.066, x: ax }], s, W.arm(n), { seg: 16, sub: 1 });
    g.torus([ax, 0.895, 0], 0.078, 0.008, BRASS, `fore${n}`, { r: [Math.PI / 2, 0, 0], seg: 18, seg2: 6 });
    g.ball([ax + sd * 0.012, 0.7, 0], [0.038, 0.058, 0.055], d, `hand${n}`, { seg: 12, seg2: 9 });
    // knees and greaves
    g.ball([lx, 0.355, -0.02], [0.079, 0.066, 0.076], s, W.leg(n), { seg: 12, seg2: 8 });
    g.loft([{ y: 0.315, rx: 0.081, rz: 0.086, x: lx }, { y: 0.22, rx: 0.086, rz: 0.09, x: lx }, { y: 0.11, rx: 0.072, rz: 0.076, x: lx }], s, W.leg(n), { seg: 14, sub: 1 });
    g.ball([lx, 0.075, -0.045], [0.068, 0.045, 0.105], d, `foot${n}`, { seg: 14, seg2: 8 });
  }
}
function capeGeo(g) {
  const m = mat('#ffffff', { pal: 4, ro: 0.88 }), d = mat('#8d8d98', { pal: 4, ro: 0.9 });
  g.grid(14, 14, (u, v) => {
    const y = lerp(1.185, 0.36, v), a = lerp(-1, 1, u), w = lerp(0.2, 0.33, v ** 0.8), wrap = lerp(0.085, 0.05, v);
    return [a * w, y + 0.012 * Math.cos(a * 9) * v, 0.135 + v * 0.055 - a * a * wrap + Math.cos(a * 11) * 0.014 * v];
  }, m, W.cape, { back: { t: 0.012, m: d }, flip: true, matAt: (u, v) => (v > 0.95 || u < 0.03 || u > 0.97 ? BRASS : null) });
  for (const [, s] of SIDES) g.ball([s * 0.15, 1.18, -0.075], [0.026, 0.026, 0.014], BRASS, 'chest', { seg: 10, seg2: 8 });
  g.tube([[-0.15, 1.18, -0.085], [0, 1.14, -0.152], [0.15, 1.18, -0.085]], [0.007, 0.007, 0.007], BRASS, 'chest', { seg: 6, n: 10 });
}

// Better armour, visible from afar. tier 1: gold edges and wide shoulders, 2: spikes, winged helmet and a gem, 3: runes that glow,
// a crown of blades, great wings on the helmet and a ring of light behind the shoulders. Glowing parts use palette 1 (spec.glow).
function finery(g, o, custom) {
  const T = o.tier, gold = mat('#ffc94d', { me: 1, ro: 0.22 }), s = steel(), d = steel('#8f8f9c'), gl = tint('#ffffff', { gl: T > 2 ? 1.5 : 1 }), chestB = custom ? 'chest' : W.torso;
  if (o.armor) {
    // gold lines of the breastplate follow its surface
    const line = (pts, r, m) => g.tube(pts.map(([x, y]) => [x, y, torsoZ(x, y) - 0.036]), r, m, chestB, { seg: 7, n: 12 });
    for (const [, k] of SIDES) { line([[k * 0.012, 0.84], [k * 0.05, 0.99], [k * 0.1, 1.08], [k * 0.125, 1.16]], [0.008, 0.0095, 0.0095, 0.007], gold); if (T > 2) line([[k * 0.034, 0.83], [k * 0.075, 0.95], [k * 0.125, 1.03]], [0.004, 0.0065, 0.004], gl); }
    if (T > 1) { const z = torsoZ(0, 1.09) - 0.05; g.ball([0, 1.09, z], [0.036, 0.046, 0.02], gl, 'chest', { seg: 12, seg2: 9 }); g.torus([0, 1.09, z + 0.006], 0.043, 0.0095, gold, 'chest', { s: [1, 1.24, 1], seg: 20, seg2: 7 }); }
    if (!custom) for (const [n, k] of SIDES) {
      const ax = k * S.shoulderX, lx = k * S.legX, B = (x, y) => ['chest', 0.35, `arm${n}`, 0.65];
      // flared shoulder plate with a gold lip
      g.loft([{ y: 1.2, rx: 0.075, rz: 0.09, x: ax + k * 0.012 }, { y: 1.215, rx: 0.105, rz: 0.12, x: ax + k * 0.024 }, { y: 1.243, rx: 0.062, rz: 0.08, x: ax + k * 0.012 }, { y: 1.253, rx: 0.01, rz: 0.01, x: ax }], s, B, { seg: 18 });
      g.torus([ax + k * 0.024, 1.214, 0], 0.113, 0.0095, gold, B, { r: [Math.PI / 2, 0, 0], s: [0.94, 1.08, 1], seg: 24, seg2: 6 });
      if (T > 1) {
        const L = T > 2 ? 1.6 : 1;
        for (const [px, pz, rz, rx] of [[0.052, 0, -0.75, 0], [0.036, -0.06, -0.5, -0.45], [0.036, 0.06, -0.5, 0.45]]) g.cyl([ax + k * (px + 0.03 * L), 1.245 + 0.028 * L, pz * 1.25], 0.02, 0.001, 0.105 * L, T > 2 ? gl : gold, B, { r: [rx, 0, k * rz], seg: 8 });
        g.cyl([lx, 0.372, -0.1], 0.022, 0.001, 0.07, gold, W.leg(n), { r: [-1.2, 0, 0], seg: 8 });
        g.cyl([ax + k * 0.06, 0.965, 0.04], 0.018, 0.001, 0.085, gold, `fore${n}`, { r: [0.9, 0, k * -0.7], seg: 8 });
      }
      if (T > 2) {   // glowing bands on gauntlets and greaves
        g.torus([ax, 0.835, 0], 0.071, 0.006, gl, `fore${n}`, { r: [Math.PI / 2, 0, 0], seg: 18, seg2: 5 });
        g.torus([lx, 0.245, 0], 0.089, 0.006, gl, `shin${n}`, { r: [Math.PI / 2, 0, 0], seg: 18, seg2: 5 });
        g.tube([[lx, 0.3, -0.088], [lx, 0.2, -0.092], [lx, 0.13, -0.08]], [0.004, 0.0075, 0.003], gl, `shin${n}`, { seg: 6, n: 6 });
      }
    }
    if (T > 2) {   // ring of light with rays, behind the shoulders and clear of the cape
      const z = 0.3, y = 1.3;
      g.torus([0, y, z], 0.33, 0.0105, gl, 'chest', { seg: 44, seg2: 6 }); g.torus([0, y, z], 0.285, 0.0055, gold, 'chest', { seg: 40, seg2: 5 });
      for (let i = 0; i < 12; i++) { const a = i / 12 * TAU, r = i % 2 ? 0.375 : 0.4, h = i % 2 ? 0.07 : 0.12; g.cyl([Math.sin(a) * r, y + Math.cos(a) * r, z], 0.013, 0.001, h, i % 2 ? gold : gl, 'chest', { r: [0, 0, -a], seg: 6 }); }
      for (const [, k] of SIDES) g.tube([[k * 0.07, 1.17, 0.14], [k * 0.13, 1.19, 0.24], [k * 0.23, 1.075, z]], [0.012, 0.01, 0.007], gold, 'chest', { seg: 7, n: 8 });
    }
  }
  if (o.helmet && T > 1) for (const [, k] of SIDES) {   // wings on the helmet
    const n = T > 2 ? 5 : 3;
    g.cyl([k * 0.252, 1.535, 0.01], 0.046, 0.038, 0.03, gold, 'helm', { r: [0, 0, k * -Math.PI / 2], seg: 16 });
    for (let i = 0; i < n; i++) {
      const a = 0.25 + i * 0.3, L = (T > 2 ? 0.44 : 0.27) * (1 - i * 0.13), x0 = k * (0.262 + i * 0.002), dy = Math.cos(a) * L, dz = Math.sin(a) * L;
      g.tube([[x0, 1.545, 0.015], [x0 + k * 0.045, 1.545 + dy * 0.5, 0.015 + dz * 0.42], [x0 + k * 0.05, 1.545 + dy, 0.015 + dz]], [0.022, 0.034, 0.002], T > 2 && i === 0 ? gl : i % 2 ? d : gold, 'helm', { seg: 8, n: 10, flat: 0.3, up: [1, 0, 0] });
    }
  }
  if (o.helmet && T > 2) {   // crown of blades
    for (let i = 0; i < 7; i++) { const a = (i - 3) * 0.3, r = 0.232, h = 0.075 + 0.045 * (1 - Math.abs(i - 3) / 3); g.cyl([Math.sin(a) * r, 1.625 + h / 2, -Math.cos(a) * r * 0.97], 0.019, 0.001, h, i === 3 ? gl : gold, 'helm', { r: [0.12 * Math.cos(a), 0, -0.12 * Math.sin(a)], seg: 6 }); }
    g.ball([0, 1.6, -0.243], [0.02, 0.026, 0.012], gl, 'helm', { seg: 10, seg2: 8 });
  }
}

const outfitCache = new Map();
/** Geometry of an outfit ({ helmet, armor, plume, cape }); custom = for an uploaded model (torso and head parts only). */
export function outfitGeometry(o, custom = false) {
  const key = [o.helmet || '', o.armor ? 1 : 0, o.plume && o.helmet ? 1 : 0, o.cape ? 1 : 0, custom ? 1 : 0, o.tier || 0].join('|');
  let geo = outfitCache.get(key);
  if (!geo) {
    const g = new Geo();
    if (o.helmet === 'full') fullHelm(g); else if (o.helmet === 'horned') hornedHelm(g);
    if (o.plume && o.helmet) plumeGeo(g);
    if (o.armor) armour(g, custom);
    if (o.cape) capeGeo(g);
    if (o.tier) finery(g, o, custom);
    geo = g.pos.length ? g.build() : null;
    outfitCache.set(key, geo);
  }
  return geo;
}

// ------------------------------------------------------------------ aura (embers / sparkles), animated in the vertex shader
const auraTime = { value: 0 };
export const tickAura = (t) => { auraTime.value = t; };
let auraGeo = null;
const auraMats = {};
export function createAura(kind) {
  if (!auraGeo) {
    const n = 14, seed = new Float32Array(n * 4);
    for (let i = 0; i < n * 4; i++) seed[i] = Math.random();
    auraGeo = new THREE.BufferGeometry();
    auraGeo.setAttribute('position', new THREE.BufferAttribute(new Float32Array(n * 3), 3));
    auraGeo.setAttribute('seed', new THREE.BufferAttribute(seed, 4));
    auraGeo.boundingSphere = new THREE.Sphere(new THREE.Vector3(0, 1, 0), 1.6);
  }
  if (!auraMats[kind]) {
    const ember = kind === 'ember';
    auraMats[kind] = new THREE.ShaderMaterial({
      transparent: true, depthWrite: false, blending: THREE.AdditiveBlending,
      uniforms: { t: auraTime, c1: { value: new THREE.Color(ember ? '#ffb02e' : '#fff3b8') }, c2: { value: new THREE.Color(ember ? '#ff2a00' : '#8fc7ff') }, up: { value: ember ? 1 : 0.45 }, sz: { value: ember ? 0.03 : 0.036 } },
      vertexShader: `attribute vec4 seed; uniform float t, up, sz; varying float vK; varying float vA;
        void main() { float k = fract(seed.w + t * (0.22 + seed.x * 0.22) * up); float a = seed.y * 6.283 + t * (seed.z - 0.5) * 1.6; float r = 0.2 + seed.x * 0.28 + 0.07 * sin(t * 2.0 + seed.w * 20.0);
          vec3 p = vec3(cos(a) * r, 0.1 + k * 1.9, sin(a) * r + 0.06); vK = k; vA = smoothstep(0.0, 0.12, k) * (1.0 - smoothstep(0.55, 1.0, k)) * (0.6 + 0.4 * sin(t * 9.0 + seed.z * 40.0));
          vec4 mv = modelViewMatrix * vec4(p, 1.0); gl_PointSize = clamp(sz * (1.0 - 0.5 * k) * projectionMatrix[1][1] * 700.0 / max(0.2, -mv.z), 1.0, 40.0); gl_Position = projectionMatrix * mv; }`,
      fragmentShader: `uniform vec3 c1, c2; varying float vK; varying float vA; void main() { float d = length(gl_PointCoord - 0.5) * 2.0; float a = pow(max(0.0, 1.0 - d), 1.6) * vA; if (a < 0.01) discard; gl_FragColor = vec4(mix(c1, c2, vK), a);
        #include <colorspace_fragment>
        }`,
    });
  }
  const p = new THREE.Points(auraGeo, auraMats[kind]);
  p.name = 'aura'; p.renderOrder = 4;
  return p;
}
