// avatar-poses.js — the animation library of the shared character rig (see avatar-body.js).
//
// A pose is a flat Float32Array. Everything is measured in the character's own space (feet at 0, facing -z, right = +x).
// Feet are always targets on the ground that the legs reach by IK, so steps match the walking speed. Arms are either
// joint angles or, when IK > 0, a palm position plus hand direction. Animations are layers: copy the pose so far,
// change it, and blend the result in with a weight. Nothing here allocates per frame.
import * as THREE from 'three';

const TAU = Math.PI * 2, PI = Math.PI;
const sin = Math.sin, cos = Math.cos, abs = Math.abs, min = Math.min, max = Math.max;
export const clamp = (v, a, b) => max(a, min(b, v));
export const lerp = (a, b, t) => a + (b - a) * t;
export const smooth = (a, b, x) => { const t = clamp((x - a) / (b - a), 0, 1); return t * t * (3 - 2 * t); };
export const wrap = (a) => { a = (a + PI) % TAU; return a < 0 ? a + PI : a - PI; };
/** 0 -> 1 -> 0 envelope: fades in over a, out over b (fractions of t = 0..1). */
const env = (t, a, b) => smooth(0, a, t) * (1 - smooth(1 - b, 1, t));

// ---- pose layout ----
export const HX = 0, HY = 1, HZ = 2, HRX = 3, HRY = 4, HRZ = 5; // hips offset and rotation
export const SRX = 6, SRY = 7, SRZ = 8;                          // spine (shared by spine and chest)
export const NRX = 9, NRY = 10, NRZ = 11;                        // head
export const R = 12, L = 30;                                     // arm blocks
export const AX = 0, AO = 1, AT = 2, EL = 3, WX = 4, WZ = 5, GR = 6, IK = 7, TX = 8, QX = 11, PX = 15; // raise, out, twist, elbow, wrist, grip, ik weight, palm, hand quaternion, elbow direction
export const FR = 48, FL = 53;                                   // feet: x, y, z, pitch, yaw
export const SQ = 58, WING = 59, BROW = 60, SPL = 61, JAW = 62, EYE = 63; // squash, wings open, brows, knees out, mouth, eyes
export const N = 64;
const isLower = new Uint8Array(N);
for (const i of [HX, HY, HZ, HRX, HRY, HRZ, SPL, SQ]) isLower[i] = 1;
for (let i = FR; i < FL + 5; i++) isLower[i] = 1;

export const newPose = () => new Float32Array(N);

/** a := mix(a, b): upper body by wu, hips and legs by wl. */
export function mixPose(a, b, wu, wl = wu) {
  for (let s = 0; s < 2; s++) { // hand targets only make sense while IK is on: take them from whoever has them
    const o = s ? L : R;
    if (a[o + IK] < 0.001 && b[o + IK] >= 0.001) for (let i = TX; i < PX + 3; i++) a[o + i] = b[o + i];
    else if (b[o + IK] < 0.001 && a[o + IK] >= 0.001) for (let i = TX; i < PX + 3; i++) b[o + i] = a[o + i];
    const q = o + QX;
    if (a[q] * b[q] + a[q + 1] * b[q + 1] + a[q + 2] * b[q + 2] + a[q + 3] * b[q + 3] < 0) for (let i = 0; i < 4; i++) b[q + i] = -b[q + i];
  }
  for (let i = 0; i < N; i++) a[i] += (b[i] - a[i]) * (isLower[i] ? wl : wu);
}

// ---- hand placement ----
const _x = new THREE.Vector3(), _y = new THREE.Vector3(), _z = new THREE.Vector3(), _m = new THREE.Matrix4(), _q = new THREE.Quaternion(), _q2 = new THREE.Quaternion();
/** Palm of arm o at (x, y, z), fingers pointing along f, the palm facing p; the elbow leans toward e. */
export function hand(P, o, x, y, z, fx, fy, fz, px, py, pz, ex = o === R ? 0.5 : -0.5, ey = -1, ez = 0.35) {
  _y.set(-fx, -fy, -fz).normalize();
  const s = o === R ? -1 : 1; // the right palm looks to -x of the hand, the left one to +x
  _x.set(px * s, py * s, pz * s); _x.addScaledVector(_y, -_x.dot(_y)).normalize();
  _z.crossVectors(_x, _y);
  _q.setFromRotationMatrix(_m.makeBasis(_x, _y, _z));
  P[o + IK] = 1; P[o + TX] = x; P[o + TX + 1] = y; P[o + TX + 2] = z;
  P[o + QX] = _q.x; P[o + QX + 1] = _q.y; P[o + QX + 2] = _q.z; P[o + QX + 3] = _q.w;
  P[o + PX] = ex; P[o + PX + 1] = ey; P[o + PX + 2] = ez;
}
// Swords are attached with handRot [-0.6, 0, 0]: the blade leaves the palm along this direction of the hand.
const BLADE = new THREE.Vector3(0, -0.5646, -0.8253), E1 = BLADE.clone(), E2 = new THREE.Vector3(0, 1, 0).addScaledVector(BLADE, 0.5646).normalize(), E3 = new THREE.Vector3().crossVectors(E1, E2);
const HAND_INV = new THREE.Matrix4().makeBasis(E1, E2, E3).transpose();
/** Palm of the right hand at (x, y, z) with a sword blade pointing along b; the wrist stays on the side of the arm. */
function blade(P, x, y, z, bx, by, bz) {
  _x.set(bx, by, bz).normalize();
  _y.set(0.3 - x, 1.0 - y, 0.12 - z).normalize(); // roughly toward the elbow
  _y.addScaledVector(_x, -_y.dot(_x));
  if (_y.lengthSq() < 0.002) _y.set(0, 0, 1).addScaledVector(_x, -_x.z);
  _y.normalize(); _z.crossVectors(_x, _y);
  _q.setFromRotationMatrix(_m.makeBasis(_x, _y, _z).multiply(HAND_INV));
  P[R + IK] = 1; P[R + TX] = x; P[R + TX + 1] = y; P[R + TX + 2] = z;
  P[R + QX] = _q.x; P[R + QX + 1] = _q.y; P[R + QX + 2] = _q.z; P[R + QX + 3] = _q.w;
  P[R + PX] = 0.8; P[R + PX + 1] = -0.7; P[R + PX + 2] = 0.5;
}
const fk = (P, o, ax, ao, el, at = 0) => { P[o + AX] = ax; P[o + AO] = ao; P[o + EL] = el; P[o + AT] = at; P[o + IK] = 0; };
const foot = (P, o, x, y, z, pitch = 0, yaw = 0) => { P[o] = x; P[o + 1] = y; P[o + 2] = z; P[o + 3] = pitch; P[o + 4] = yaw; };

// ------------------------------------------------------------------ standing
/** Rest pose + breathing + weight shift. s: { t, talk, stepL, stepR (lift), yawL, yawR (planted feet, relative to the body) }. */
export function stand(P, s) {
  P.fill(0);
  const t = s.t, br = sin(t * 1.9), sway = sin(t * 0.53);
  P[SQ] = 1; P[EYE] = 1; P[R + QX + 3] = P[L + QX + 3] = 1; P[R + PX + 1] = P[L + PX + 1] = -1;
  P[HX] = 0.014 * sway; P[HY] = -0.014 + 0.004 * br; P[HRZ] = 0.025 * sway; P[HRX] = -0.015;
  P[SRX] = 0.02 + 0.022 * br; P[SRZ] = -0.03 * sway; P[SRY] = 0.03 * sin(t * 0.37);
  P[NRX] = -0.018 * br; P[NRZ] = 0.02 * sin(t * 0.41 + 1); P[NRY] = -P[SRY];
  fk(P, R, 0.04 + 0.03 * br, 0.17 + 0.02 * br, 0.26 + 0.05 * sin(t * 0.7)); fk(P, L, 0.04 + 0.03 * sin(t * 1.9 + 0.3), 0.17 + 0.02 * br, 0.26 + 0.05 * sin(t * 0.63 + 2));
  P[R + GR] = P[L + GR] = 0.42;
  // feet stay planted while the body turns above them
  const yl = s.yawL, yr = s.yawR, c = 0.105;
  foot(P, FL, -c * cos(yl) - 0.01 * sin(yl), s.stepL * 0.07, c * sin(yl) + 0.012, -s.stepL * 0.35, yl + 0.16);
  foot(P, FR, c * cos(yr) - 0.01 * sin(yr), s.stepR * 0.07, -c * sin(yr) - 0.012, -s.stepR * 0.35, yr - 0.16);
  const tw = (yl + yr) * 0.5;
  P[HRY] = tw * 0.6; P[SRY] -= tw * 0.35; P[HY] -= 0.02 * (s.stepL + s.stepR); P[HX] += 0.03 * (s.stepL - s.stepR);
}

/** Hand gestures while talking (k = how much). */
export function talkGesture(P, t, k) {
  const a = 0.5 + 0.5 * sin(t * 1.7), b = 0.5 + 0.5 * sin(t * 2.3 + 2), beat = sin(t * 5.1);
  P[R + AX] += (0.35 + 0.25 * a) * k; P[R + EL] += (0.75 + 0.35 * a + 0.1 * beat) * k; P[R + AO] += 0.12 * a * k; P[R + GR] *= 1 - 0.7 * k;
  P[L + AX] += (0.18 + 0.28 * b) * k; P[L + EL] += (0.35 + 0.65 * b) * k; P[L + AO] += 0.1 * b * k; P[L + GR] *= 1 - 0.7 * k;
  P[NRX] += (0.05 * beat + 0.02) * k; P[NRZ] += 0.05 * sin(t * 1.3) * k; P[SRY] += 0.06 * sin(t * 1.1) * k; P[BROW] += 0.5 * k * max(0, sin(t * 2.9));
}

// Little idle moments. u = 0..1 over the fidget.
export const FIDGETS = [
  { dur: 3.4, fn(P, u) { const a = env(u, 0.2, 0.2); const d = u < 0.5 ? 1 : -1, k = u < 0.5 ? env(u * 2, 0.25, 0.25) : env(u * 2 - 1, 0.25, 0.25); P[NRY] += 0.85 * d * k; P[NRX] += 0.1 * k; P[SRY] += 0.22 * d * k; P[HX] += 0.02 * d * k; P[BROW] += 0.5 * a; } }, // look around
  { dur: 3.2, fn(P, u) { const k = env(u, 0.3, 0.3), s = sin(u * 40) * 0.01 * k; P[SRX] += 0.26 * k; P[NRX] += 0.3 * k; P[HY] += 0.022 * k; P[EYE] = 1 - 0.85 * k; P[JAW] += 0.55 * k; mixHand(P, R, k, 0.2 + s, 1.72, 0.02, 0, 1, 0.1, -1, 0, 0, 1, 0.2, 0.2); mixHand(P, L, k, -0.2 + s, 1.72, 0.02, 0, 1, 0.1, 1, 0, 0, -1, 0.2, 0.2); } }, // stretch and yawn
  { dur: 2.4, fn(P, u) { const k = env(u, 0.22, 0.25), w = sin(u * 46) * 0.018; P[NRZ] -= 0.16 * k; P[NRX] -= 0.08 * k; P[BROW] += 0.6 * k; mixHand(P, R, k, 0.205 + w, 1.6 + w * 0.5, -0.02, -0.55, 0.75, 0.3, -0.7, -0.2, -0.3, 1, -0.3, 0.1); } }, // scratch the head
  { dur: 2.6, fn(P, u) { const k = env(u, 0.18, 0.2), r = sin(u * TAU * 2.5) * k; P[HY] += 0.03 * max(0, r); P[HRX] -= 0.04 * r; P[SRX] += 0.05 * r; const up = max(0, r), dn = max(0, -r); P[FL + 3] = -0.5 * up + 0.35 * dn; P[FR + 3] = -0.5 * up + 0.35 * dn; P[R + AX] -= 0.35 * k; P[L + AX] -= 0.35 * k; P[R + AO] -= 0.1 * k; P[L + AO] -= 0.1 * k; P[NRX] += 0.1 * k; } }, // rock on the heels
  { dur: 2.2, fn(P, u) { const k = env(u, 0.2, 0.2), tap = max(0, sin(u * TAU * 5)) * k; P[HX] -= 0.035 * k; P[HRZ] -= 0.05 * k; P[FR] += 0.05 * k; P[FR + 2] -= 0.07 * k; P[FR + 3] = 0.4 * tap; P[NRY] -= 0.35 * k; P[NRZ] -= 0.1 * k; mixHand(P, R, k, 0.2, 0.86, -0.045, -0.8, -0.35, -0.3, -0.5, 0, 0.8, 1, 0.1, 0.5); mixHand(P, L, k, -0.2, 0.86, -0.045, 0.8, -0.35, -0.3, 0.5, 0, 0.8, -1, 0.1, 0.5); } }, // hands on the hips, tapping a foot
];
const _h = newPose();
/** Move one hand toward an IK target by k without touching anything else. */
function mixHand(P, o, k, x, y, z, fx, fy, fz, px, py, pz, ex, ey, ez) {
  if (k < 0.002) return;
  hand(_h, o, x, y, z, fx, fy, fz, px, py, pz, ex, ey, ez);
  if (P[o + IK] < 0.001) for (let i = TX; i < PX + 3; i++) P[o + i] = _h[o + i];
  else {
    const q = o + QX, s = P[q] * _h[q] + P[q + 1] * _h[q + 1] + P[q + 2] * _h[q + 2] + P[q + 3] * _h[q + 3] < 0 ? -1 : 1;
    for (let i = TX; i < PX + 3; i++) P[o + i] += (_h[o + i] * (i >= QX && i < QX + 4 ? s : 1) - P[o + i]) * k;
  }
  P[o + IK] = max(P[o + IK], k); P[o + GR] *= 1 - 0.6 * k;
}

// ------------------------------------------------------------------ walking and running
const G = { duty: 0, stride: 0 };
/** Step cycles per second at speed s. */
export function cadence(s, strafe) {
  G.duty = clamp(0.66 - 0.1 * s + 0.0058 * s * s, 0.25, 0.64); G.stride = clamp(0.36 + 0.085 * s - 0.004 * s * s, 0.28, 0.76) * (1 - 0.2 * strafe);
  return (s * G.duty) / G.stride;
}
const F = { a: 0, h: 0, p: 0 };
function footPath(ph, duty, lift, run) { // position along the step (-0.5..0.5), height and pitch of a foot
  ph -= Math.floor(ph);
  if (ph < duty) {
    const u = ph / duty;
    F.a = 0.5 - u; F.h = 0; F.p = u < 0.22 ? lerp(0.34, 0, u / 0.22) * (1 - run * 0.7) : u > 0.55 ? -0.85 * ((u - 0.55) / 0.45) ** 1.6 : 0;
  } else {
    const u = (ph - duty) / (1 - duty), e = u * u * (3 - 2 * u);
    F.a = -0.5 + e * 1.0 + 0.07 * sin(PI * u) * (1 - run); F.h = lift * sin(PI * u ** 0.72); F.p = lerp(-0.85 - 0.5 * run * sin(PI * min(1, u * 1.6)), 0.34 * (1 - run * 0.7), smooth(0.1, 0.95, u));
  }
}
/**
 * s: { phase, speed, dx, dz (movement direction, body space), hipYaw, accF, accR, lean (turning), held }.
 */
export function move(P, s) {
  const v = s.speed, run = smooth(2.2, 5.4, v), k = clamp(v / 3, 0.3, 1), fwd = -s.dz, side = s.dx, ph = s.phase * TAU;
  cadence(v, abs(side));
  const { duty, stride } = G, lift = lerp(0.06, 0.2, run) + 0.03 * k, w = lerp(0.1, 0.05, run) + 0.035 * abs(side), hy = s.hipYaw;
  const c = cos(ph), sn = sin(ph);
  // hips: a jog dips in mid stance and floats in between; a walk does the opposite
  const flight = smooth(0.58, 0.44, duty), bob = lerp(-0.016, 0.02 + 0.028 * run, flight);
  P[HY] = -0.018 - 0.018 * k - 0.038 * run - bob * cos(2 * (ph - PI * duty)); P[HX] = -0.022 * k * sin(ph + 0.5) * (1 - 0.5 * run) + side * 0.02; P[HZ] = -0.02 * fwd * run;
  const lean = clamp(v * fwd * 0.034 + s.accF * 0.012, -0.3, 0.42), roll = clamp(v * side * 0.026 + s.accR * 0.008 - s.lean, -0.3, 0.3);
  P[HRX] = -lean * 0.45; P[HRY] = hy - 0.17 * k * c * fwd; P[HRZ] = -roll * 0.45 + 0.055 * k * sn;
  P[SRX] = -lean * 0.65 - 0.03 * run * cos(2 * ph) + 0.02; P[SRY] = -hy * 0.85 + (0.3 + 0.12 * run) * k * c * fwd; P[SRZ] = -roll * 0.6 - 0.075 * k * sn;
  P[NRX] = lean * 0.75 + 0.025 * run * cos(2 * ph + 0.6); P[NRY] = -(P[HRY] + P[SRY]) * 0.9; P[NRZ] = roll * 0.55 + 0.02 * k * sn;
  // feet follow the direction of movement, so strafing and walking backwards come for free
  for (let i = 0; i < 2; i++) {
    const o = i ? FR : FL, sg = i ? 1 : -1;
    footPath(s.phase + i * 0.5, duty, lift * (fwd < -0.3 ? 0.75 : 1), run);
    const along = F.a * stride, cross = abs(side) * F.h * 0.35;
    P[o] = sg * w + s.dx * along; P[o + 1] = F.h; P[o + 2] = s.dz * along - cross - 0.01; P[o + 3] = F.p * (fwd > -0.3 ? max(0.25, fwd) : -0.35); P[o + 4] = hy * 0.9 - sg * 0.05;
  }
  // arms swing against the legs, elbows bend with speed
  const A = lerp(0.42, 0.95, run) * k * (0.4 + 0.6 * abs(fwd)), el = lerp(0.3, 1.5, smooth(1.8, 5.4, v)), sw = c * (fwd < -0.3 ? -1 : 1);
  P[R + IK] = P[L + IK] = 0;
  const hr = s.heldR ? 0.45 : 1, hl = s.heldL ? 0.5 : 1;
  P[R + AX] = sw * A * hr - 0.12 + (s.heldR ? 0.12 : 0); P[R + EL] = (el + (0.4 * run + 0.18) * sw) * (s.heldR ? 0.75 : 1) + (s.heldR ? 0.15 : 0);
  P[L + AX] = -sw * A * hl - 0.12 + (s.heldL ? 0.12 : 0); P[L + EL] = (el - (0.4 * run + 0.18) * sw) * (s.heldL ? 0.75 : 1) + (s.heldL ? 0.15 : 0);
  P[R + AO] = 0.15 + 0.1 * run + 0.12 * abs(side); P[L + AO] = 0.15 + 0.1 * run + 0.12 * abs(side);
  P[R + AT] = 0.22 * run; P[L + AT] = 0.22 * run; P[R + GR] = P[L + GR] = lerp(0.45, 0.95, run);
  P[WING] = 0.1 + 0.25 * run;
}

// ------------------------------------------------------------------ in the air
/** vy = vertical speed (m/s), t = time in the air. */
export function air(P, vy, t, speed) {
  const up = smooth(-1, 5, vy), fall = smooth(-1, -8, vy), run = smooth(1.5, 5, speed), flap = sin(t * 17) * fall;
  P[HY] = 0.02; P[HRX] = -0.12 - 0.1 * run; P[SRX] = lerp(-0.16, 0.1, up) + 0.12 * fall; P[NRX] = lerp(-0.14, 0.18, up) - 0.12 * fall; P[HRY] = P[HRZ] = P[SRY] = P[SRZ] = 0;
  // one knee comes up, the other leg trails; both reach for the ground when falling
  const tuck = 1 - fall;
  foot(P, FL, -0.1, 0.03 + 0.24 * tuck, -0.1 - 0.12 * run - 0.02 * tuck, -0.35 * tuck - 0.25 * fall, 0.08);
  foot(P, FR, 0.1, 0.02 + 0.1 * tuck, 0.1 + 0.16 * run * tuck - 0.06 * fall, -0.95 * tuck - 0.3 * fall, -0.08);
  const o = lerp(0.55, 0.95, up) + 1.0 * fall;
  fk(P, R, lerp(0.35, 1.5, up) * (1 - fall) - 0.1, o + 0.3 * flap, lerp(0.7, 0.45, up)); fk(P, L, lerp(0.35, 1.2, up) * (1 - fall) - 0.1, o - 0.3 * flap, lerp(0.7, 0.45, up));
  P[R + GR] = P[L + GR] = 0.1; P[WING] = 1; P[BROW] = 0.6 * fall + 0.3 * up;
}

// ------------------------------------------------------------------ emotes (t in seconds since the start)
export const EMOTE_ANIM = {
  wave: { dur: 2.4, fn(P, t) {
    const w = sin(t * 11), a = w * 0.42;
    hand(P, R, 0.42 + 0.05 * w, 1.62 - 0.02 * abs(w), -0.1, sin(a) * 0.9 + 0.15, cos(a), -0.08, 0, 0.05, -1, 1, -0.5, 0.1);
    P[R + GR] = 0; P[SRZ] += 0.09; P[HX] -= 0.02; P[NRZ] -= 0.13; P[NRX] += 0.06; P[SRY] += 0.05 * w; P[BROW] = 0.8; P[JAW] = 0.18;
  } },
  cheer: { dur: 2.6, fn(P, t) {
    const hop = abs(sin(t * 6.4)), land = 1 - hop, w = sin(t * 13);
    P[HY] = hop * 0.17 - 0.09 * land * land; P[SQ] = 1 + 0.07 * hop - 0.09 * land ** 3; P[HRX] = -0.02; P[SRX] = 0.12; P[NRX] = 0.18; P[SRZ] = 0.05 * w;
    foot(P, FL, -0.12, max(0, hop * 0.17 - 0.03), 0.01, -0.7 * hop, 0.2); foot(P, FR, 0.12, max(0, hop * 0.17 - 0.03), -0.01, -0.7 * hop, -0.2);
    hand(P, R, 0.3 + 0.03 * w, 1.6 + 0.07 * hop, -0.03, 0.18, 1, -0.05, -0.2, 0, -1, 1, -0.2, 0.2); hand(P, L, -0.3 + 0.03 * w, 1.6 + 0.07 * hop, -0.03, -0.18, 1, -0.05, 0.2, 0, -1, -1, -0.2, 0.2);
    P[R + GR] = P[L + GR] = 1; P[WING] = 1; P[BROW] = 1; P[JAW] = 0.75;
  } },
  laugh: { dur: 3, fn(P, t) {
    const ha = abs(sin(t * 12.5)), back = smooth(1.35, 1.75, t);
    P[SRX] = lerp(-0.42, 0.26, back) + 0.05 * ha; P[HRX] = lerp(-0.12, 0.05, back); P[HY] = lerp(-0.06, -0.03, back) + 0.018 * ha; P[HZ] = lerp(0.03, -0.03, back); P[NRX] = lerp(0.12, 0.34, back) + 0.05 * ha; P[NRZ] = 0.07 * sin(t * 3); P[SRZ] = 0.05 * sin(t * 3.1);
    hand(P, R, 0.075, 0.95 + 0.02 * ha, -0.19 + lerp(-0.05, 0, back), -0.95, 0.15, 0, 0, 0, 1, 1, -0.4, 0.2); hand(P, L, -0.075, 0.9 + 0.02 * ha, -0.19 + lerp(-0.05, 0, back), 0.95, 0.15, 0, 0, 0, 1, -1, -0.4, 0.2);
    P[JAW] = 0.55 + 0.45 * ha; P[EYE] = 0.16; P[BROW] = 0.9;
  } },
  point: { dur: 2, fn(P, t) {
    const k = smooth(0, 0.22, t), j = 0.02 * sin(min(1, t * 2.2) * PI * 2.5) * (1 - smooth(0.4, 0.9, t));
    hand(P, R, lerp(0.3, 0.16, k), 1.2, lerp(-0.1, -0.55, k) - j, -0.05, 0.05, -1, -1, 0, 0, 0.8, -0.8, 0.1);
    hand(P, L, -0.2, 0.86, -0.045, 0.8, -0.35, -0.3, 0.5, 0, 0.8, -1, 0.1, 0.5);
    P[R + GR] = 0.0; P[SRY] = 0.32 * k; P[HRY] = 0.1 * k; P[NRY] = -0.36 * k; P[SRX] = -0.07; P[HZ] = -0.03 * k; foot(P, FR, 0.11, 0, -0.1 * k, 0, -0.1); P[BROW] = -0.4;
  } },
  clap: { dur: 2.4, fn(P, t) {
    const c = abs(sin(t * 11)) ** 0.7, d = 0.028 + 0.11 * c;
    hand(P, R, d, 1.16, -0.36, 0, 0.75, -0.6, -1, 0, 0, 1, -0.6, 0.2); hand(P, L, -d, 1.15, -0.36, 0, 0.75, -0.6, 1, 0, 0, -1, -0.6, 0.2);
    P[R + GR] = P[L + GR] = 0.05; P[HY] = -0.03 + 0.015 * c; P[SRZ] = 0.05 * sin(t * 5.5); P[NRX] = 0.05 + 0.04 * c; P[BROW] = 0.7; P[JAW] = 0.25;
  } },
  flex: { dur: 2.8, fn(P, t) {
    const p = smooth(0, 0.3, t) * (0.8 + 0.2 * sin(t * 9)), side = t > 1.4 ? 1 : -1, k = smooth(1.3, 1.6, t);
    hand(P, R, 0.31 - 0.03 * p, 1.4 + 0.03 * p, -0.1, -0.75, 0.62, -0.1, -0.5, -0.8, 0, 1, 0.12, 0.05); hand(P, L, -0.31 + 0.03 * p, 1.4 + 0.03 * p, -0.1, 0.75, 0.62, -0.1, 0.5, -0.8, 0, -1, 0.12, 0.05);
    P[R + GR] = P[L + GR] = 1; P[SRX] = 0.14 * p; P[HY] = -0.05; P[NRY] = lerp(0.55, -0.55, k); P[SRZ] = 0.1 * lerp(-1, 1, k); P[SRY] = 0.12 * side; foot(P, FL, -0.16, 0, 0.02, 0, 0.4); foot(P, FR, 0.16, 0, 0.02, 0, -0.4); P[SPL] = 0.4; P[BROW] = 0.6; P[JAW] = 0.12; P[WING] = 0.7;
  } },
  sit: { dur: 0, fn(P, t) { // cross-legged
    const br = sin(t * 1.6);
    P[HY] = -0.545 + 0.004 * br; P[HZ] = 0.06; P[HRX] = 0.08; P[SRX] = -0.12 + 0.03 * br; P[NRX] = 0.05 - 0.02 * br; P[HX] = 0; P[HRZ] = 0; P[SRZ] = 0.02 * sin(t * 0.6); P[HRY] = 0; P[SRY] = 0;
    foot(P, FL, 0.075, 0.03, -0.185, -0.2, -1.15); foot(P, FR, -0.075, 0.015, -0.27, -0.2, 1.15); P[SPL] = 1.9;
    hand(P, R, 0.265, 0.315, -0.15, 0.25, -0.35, -0.9, 0, 1, 0, 1, 0.1, 0.4); hand(P, L, -0.265, 0.315, -0.15, -0.25, -0.35, -0.9, 0, 1, 0, -1, 0.1, 0.4); P[R + GR] = P[L + GR] = 0.35;
  } },
  dance: { dur: 0, fn(P, t) { // 120 beats per minute, three moves of 8 beats
    const b = t * 2, mv = Math.floor(b / 8) % 3, s = sin(b * PI), bounce = abs(cos(b * PI)), odd = Math.floor(b) % 2 ? 1 : -1, q = lerp(-odd, odd, smooth(0, 0.5, b - Math.floor(b)));
    P[HY] = -0.04 - 0.055 * bounce; P[SQ] = 1 - 0.03 * bounce; P[HX] = 0.065 * q; P[HRZ] = -0.13 * q; P[SRZ] = 0.17 * q; P[NRZ] = -0.1 * q; P[NRX] = 0.1 * bounce - 0.02;
    foot(P, FL, -0.15, 0.05 * max(0, q) * bounce, 0, -0.45 * max(0, q), 0.3); foot(P, FR, 0.15, 0.05 * max(0, -q) * bounce, 0, -0.45 * max(0, -q), -0.3); P[SPL] = 0.35;
    P[BROW] = 0.7; P[JAW] = 0.2; P[WING] = 0.55 + 0.3 * q; P[R + GR] = P[L + GR] = 0.8;
    if (mv === 0) { // shoulder groove, arms pump in turn
      P[SRY] = 0.32 * q; P[NRY] = -0.25 * q;
      hand(P, R, 0.24 + 0.04 * q, 1.12 + 0.13 * q, -0.3 - 0.05 * q, -0.35, 0.55, -0.75, -1, 0, 0, 1, -0.6, 0.3); hand(P, L, -0.24 + 0.04 * q, 1.12 - 0.13 * q, -0.3 + 0.05 * q, 0.35, 0.55, -0.75, 1, 0, 0, -1, -0.6, 0.3);
    } else if (mv === 1) { // point to the sky and across the hip
      const u = (q + 1) * 0.5;
      P[SRY] = lerp(0.5, -0.35, u); P[NRY] = lerp(-0.2, -0.3, u); P[NRX] = lerp(-0.12, 0.25, u); P[SRZ] = lerp(-0.12, 0.1, u); P[R + GR] = 0.1;
      hand(P, R, lerp(-0.17, 0.5, u), lerp(0.86, 1.56, u), lerp(-0.27, -0.12, u), lerp(-0.7, 0.62, u), lerp(-0.7, 0.8, u), -0.1, 0, 0, -1, 1, -0.2, 0.3); hand(P, L, -0.2, 0.86, -0.045, 0.8, -0.35, -0.3, 0.5, 0, 0.8, -1, 0.1, 0.5);
    } else { // roll the arms, then both up
      const r = t * 13, up = smooth(5.5, 6.2, b % 8);
      P[SRX] = lerp(-0.1, 0.12, up) + 0.04 * s; P[SRY] = 0.18 * s; P[NRY] = -0.12 * s; P[HY] -= 0.03 * (1 - up);
      hand(P, R, lerp(0.05, 0.34, up), lerp(1.08 + 0.075 * sin(r), 1.6, up), lerp(-0.33 + 0.075 * cos(r), -0.06, up), lerp(-0.95, 0.3, up), lerp(0, 1, up), 0, 0, lerp(-0.2, 0, up), lerp(1, -1, up) + 0.01, 1, -0.4, 0.1); hand(P, L, lerp(-0.05, -0.34, up), lerp(1.08 - 0.075 * sin(r), 1.6, up), lerp(-0.33 - 0.075 * cos(r), -0.06, up), lerp(0.95, -0.3, up), lerp(0, 1, up), 0, 0, lerp(-0.2, 0, up), lerp(1, -1, up) + 0.01, -1, -0.4, 0.1);
    }
  } },
};
/** Extra body turn of an emote (radians). */
export const emoteSpin = (id, t) => (id === 'dance' && Math.floor(t / 4) % 3 === 2 ? smooth(3.0, 3.85, t % 4) * TAU : 0);

// ------------------------------------------------------------------ fighting
// Sword cuts: time, palm x y z, blade direction x y z, torso twist, lean, side bend, crouch, step
const CUTS = {
  right: [[0, 0.36, 1.2, 0.0, 0.4, 0.75, 0.4, -0.35, 0, 0, 0, 0], [0.25, 0.4, 1.42, 0.1, 0.32, 0.6, 0.72, -0.8, 0.1, -0.08, -0.03, -0.05], [0.37, 0.42, 1.28, -0.3, 0.8, 0.25, -0.5, -0.25, -0.05, 0, -0.06, 0.05], [0.46, 0.12, 1.1, -0.53, 0.2, -0.12, -0.98, 0.25, -0.2, 0.05, -0.09, 0.14], [0.56, -0.22, 0.94, -0.36, -0.85, -0.3, -0.45, 0.72, -0.26, 0.1, -0.1, 0.16], [0.72, -0.3, 0.88, -0.16, -0.72, -0.35, 0.6, 0.88, -0.24, 0.1, -0.08, 0.14], [1, 0.02, 0.95, -0.25, -0.35, 0.05, -0.85, 0.25, -0.05, 0, -0.03, 0.03]],
  left: [[0, 0.0, 1.12, -0.32, -0.4, 0.45, -0.3, 0.35, -0.05, 0, 0, 0], [0.25, -0.28, 1.24, -0.14, -0.62, 0.5, 0.6, 0.9, 0, 0.08, -0.04, -0.04], [0.37, -0.2, 1.16, -0.42, -0.88, 0.12, -0.45, 0.4, -0.12, 0.03, -0.07, 0.05], [0.46, 0.14, 1.12, -0.55, -0.1, 0, -1, -0.1, -0.16, 0, -0.09, 0.13], [0.56, 0.46, 1.2, -0.34, 0.86, 0.18, -0.46, -0.62, -0.08, -0.08, -0.09, 0.14], [0.72, 0.54, 1.26, -0.06, 0.72, 0.3, 0.62, -0.88, 0.02, -0.1, -0.06, 0.12], [1, 0.38, 1.08, -0.12, 0.4, 0.35, -0.4, -0.2, 0, 0, -0.02, 0.03]],
  overhead: [[0, 0.26, 1.35, -0.18, 0.12, 0.95, -0.1, -0.12, 0.05, 0, 0, 0], [0.3, 0.17, 1.6, 0.08, 0.02, 0.35, 0.95, -0.22, 0.3, 0, 0.02, -0.08], [0.42, 0.14, 1.52, -0.3, 0, 0.75, -0.62, -0.05, -0.02, 0, -0.02, 0.05], [0.51, 0.1, 1.12, -0.54, 0, -0.28, -0.95, 0.15, -0.4, 0, -0.1, 0.2], [0.62, 0.07, 0.8, -0.46, 0, -0.72, -0.68, 0.22, -0.56, 0, -0.15, 0.22], [0.75, 0.07, 0.8, -0.44, 0, -0.7, -0.7, 0.22, -0.52, 0, -0.14, 0.2], [1, 0.22, 0.95, -0.26, 0.05, -0.1, -0.95, 0, -0.08, 0, -0.03, 0.04]],
  thrust: [[0, 0.32, 1.1, 0.0, 0, 0.1, -1, -0.25, 0, 0, 0, 0], [0.32, 0.36, 1.12, 0.16, -0.12, 0.04, -1, -0.85, 0.06, 0, -0.07, -0.08], [0.46, 0.1, 1.2, -0.6, 0, 0, -1, 0.45, -0.2, 0, -0.1, 0.24], [0.62, 0.08, 1.2, -0.62, 0, 0, -1, 0.5, -0.22, 0, -0.1, 0.24], [1, 0.28, 1.06, -0.16, 0, 0.1, -1, -0.05, 0, 0, -0.02, 0.03]],
  spin: [[0, 0.3, 1.1, -0.2, 0.7, 0.2, -0.6, -0.4, 0, 0, -0.02, 0], [0.18, 0.42, 1.14, 0.12, 0.75, 0.12, 0.62, -0.75, -0.06, 0, -0.12, 0], [0.34, 0.56, 1.1, -0.2, 0.98, 0, -0.15, 0.15, -0.12, -0.05, -0.11, 0], [0.7, 0.54, 1.08, -0.22, 0.96, -0.05, -0.25, 0.25, -0.12, -0.05, -0.1, 0], [0.85, 0.3, 1.02, -0.38, 0.4, -0.05, -0.9, 0.3, -0.1, 0, -0.06, 0.05], [1, 0.3, 1.0, -0.22, 0.2, 0.05, -0.95, 0.05, 0, 0, -0.02, 0.02]],
};
export const SLASH_STYLES = Object.keys(CUTS);
const _k = new Float32Array(12);
function sampleKeys(K, t) {
  let i = 0; while (i < K.length - 2 && K[i + 1][0] < t) i++;
  const b = K[i], c = K[i + 1], a = K[max(0, i - 1)], d = K[min(K.length - 1, i + 2)], f = clamp((t - b[0]) / (c[0] - b[0]), 0, 1), f2 = f * f, f3 = f2 * f;
  for (let j = 1; j < 12; j++) _k[j] = 0.5 * (2 * b[j] + (c[j] - a[j]) * f + (2 * a[j] - 5 * b[j] + 4 * c[j] - d[j]) * f2 + (3 * b[j] - a[j] - 3 * c[j] + d[j]) * f3);
  return _k;
}
const slashSpin = (style, t) => (style === 'spin' ? smooth(0.18, 0.74, t) * TAU : 0);

/** Actions with a fixed length: fn(P, t = 0..1, opts, w) changes the pose; env(t) is the blend weight; legs = how much they own the legs. */
export const ACTIONS = {
  slash: { dur: 0.42, env: (t) => smooth(0, 0.12, t) * (1 - smooth(0.74, 1, t)), legs: 1, spin: (o, t) => slashSpin(o.style, t),
    fn(P, t, o, held) {
      const k = sampleKeys(CUTS[o.style] || CUTS.right, t);
      blade(P, k[1], k[2], k[3], k[4], k[5], k[6]);
      P[SRY] = k[7] * 0.72; P[HRY] = k[7] * 0.3; P[NRY] = -k[7] * 0.7; P[SRX] = k[8] * 0.8; P[HRX] = k[8] * 0.3; P[NRX] = -k[8] * 0.7; P[SRZ] = k[9]; P[HY] = k[10]; P[HZ] = -k[11] * 0.5; P[HX] = 0;
      foot(P, FR, 0.13, 0, 0.04 + k[11] * 0.7, k[11] > 0.08 ? -0.45 : 0, -0.35); foot(P, FL, -0.12, max(0, sin(clamp((t - 0.25) / 0.2, 0, 1) * PI)) * 0.05, -0.03 - k[11] * 0.9, 0, 0.1); P[SPL] = 0.2;
      if (!held) { P[L + IK] = 0; P[L + AX] = 0.35 - k[7] * 0.5; P[L + AO] = 0.55; P[L + EL] = 0.9; }
      P[R + GR] = 1; P[BROW] = -0.8; P[WING] = 0.6; P[JAW] = t > 0.3 && t < 0.6 ? 0.45 : 0.1;
    } },
  stab: { dur: 0.35, env: (t) => smooth(0, 0.15, t) * (1 - smooth(0.7, 1, t)), legs: 0.8,
    fn(P, t, o, held) {
      const back = smooth(0, 0.26, t) * (1 - smooth(0.26, 0.42, t)), out = smooth(0.26, 0.42, t) * (1 - smooth(0.62, 1, t));
      hand(P, R, 0.26 + 0.1 * back - 0.2 * out, 1.14 + 0.02 * back + 0.06 * out, -0.18 + 0.22 * back - 0.44 * out, -0.1 * back, 0.05, -1, -1, 0, 0, 0.9, -0.5, 0.4);
      P[SRY] = -0.55 * back + 0.5 * out; P[HRY] = -0.15 * back + 0.18 * out; P[NRY] = -(P[SRY] + P[HRY]) * 0.9; P[SRX] = -0.18 * out; P[NRX] = 0.15 * out; P[HY] = -0.05 - 0.05 * out; P[HZ] = -0.07 * out;
      foot(P, FL, -0.12, 0, -0.04 - 0.14 * out, 0, 0.1); foot(P, FR, 0.13, 0, 0.08 + 0.06 * out, -0.4 * out, -0.35);
      if (!held) { P[L + IK] = 0; P[L + AX] = 0.5; P[L + AO] = 0.45; P[L + EL] = 1.1; }
      P[R + GR] = 1; P[BROW] = -0.8; P[JAW] = 0.35 * out;
    } },
  reload: { dur: 1.4, env: (t) => env(t, 0.12, 0.14), legs: 0,
    fn(P, t) {
      const down = env(t, 0.15, 0.2), a = smooth(0.12, 0.26, t), b = smooth(0.34, 0.5, t), push = smooth(0.52, 0.58, t) * (1 - smooth(0.6, 0.7, t)), rack = smooth(0.72, 0.78, t) * (1 - smooth(0.8, 0.9, t));
      const gx = 0.1, gy = 1.12 + 0.02 * push, gz = -0.33;
      hand(P, R, gx, gy, gz, -0.35 * down, 0.4 * down, -0.9, -0.9, -0.45 * down, 0, 0.9, -0.7, 0.2);
      // left hand: gun -> belt -> back up with the magazine -> push -> pull the slide
      const x = lerp(lerp(0.02, -0.2, a), 0.03, b), y = lerp(lerp(1.1, 0.76, a), 1.02 + 0.05 * push + 0.12 * smooth(0.64, 0.72, t), b), z = lerp(lerp(-0.42, -0.07, a), -0.36 + 0.1 * rack, b);
      hand(P, L, x, y, z, 0.55, lerp(-0.4, 0.55, b), -0.55, 0.6, 0.5, 0.2, -1, -0.7, 0.2);
      P[L + GR] = 0.9; P[R + GR] = 1; P[NRX] = -0.3 * down; P[NRY] = 0.12 * down; P[SRX] = -0.06; P[SRY] = -0.08 + 0.1 * rack; P[SRZ] = -0.04 * push;
    } },
  drink: { dur: 1.6, env: (t) => env(t, 0.12, 0.14), legs: 0,
    fn(P, t) {
      const up = smooth(0.08, 0.28, t) * (1 - smooth(0.8, 0.95, t)), tip = smooth(0.24, 0.42, t) * (1 - smooth(0.74, 0.84, t)), gulp = sin(t * 34) * 0.02 * tip, a = tip * 1.25;
      hand(P, L, lerp(-0.26, -0.05, up), lerp(0.95, 1.33 + 0.05 * tip, up), lerp(-0.25, -0.31 + 0.02 * tip, up), 0.9, 0.12, -0.1, 0, -sin(a), cos(a), -1, -0.35 + 0.6 * tip, 0);
      P[L + GR] = 1; P[SRX] = 0.12 * tip; P[NRX] = 0.42 * tip + gulp; P[EYE] = 1 - 0.8 * tip; P[JAW] = 0.3 * tip + abs(gulp) * 4; P[BROW] = 0.6;
    } },
  cheer: { dur: 2.2, env: (t) => env(t, 0.1, 0.12), legs: 1, fn(P, t, o) { EMOTE_ANIM.cheer.fn(P, t * (o.duration || 2.2)); } },
  hit: { dur: 0.38, add: true, legs: 1, env: () => 1,
    fn(P, t, o) {
      const e = sin(PI * min(1, t * 1.15) ** 0.45) * (1 - t) * 1.4, d = o.side || 1;
      P[SRX] += 0.42 * e; P[SRY] += 0.38 * d * e; P[SRZ] += 0.14 * d * e; P[HRX] += 0.12 * e; P[NRX] += 0.3 * e; P[NRZ] -= 0.25 * d * e; P[HY] -= 0.05 * e; P[HZ] += 0.06 * e;
      if (P[R + IK] < 0.5) { P[R + AO] += 0.55 * e; P[R + EL] += 0.5 * e; } if (P[L + IK] < 0.5) { P[L + AO] += 0.55 * e; P[L + EL] += 0.5 * e; }
      P[EYE] = min(P[EYE], 1 - 0.85 * min(1, e)); P[BROW] = -1; P[JAW] = max(P[JAW], 0.65 * e); P[SQ] -= 0.05 * e;
    } },
};

/** Two-handed gun pose along the look direction. pitch: up is positive; k = recoil 0..1. */
export function aim(P, pitch, k, y0) {
  const cp = cos(pitch), sp = sin(pitch), reach = 0.36 - 0.1 * k, up = 0.035 + 0.035 * k;
  const cx = 0.085, cy = 1.165 + y0, cz = -0.03, pk = pitch + 0.3 * k, dy = sin(pk), dz = -cos(pk);
  const rx = cx, ry = cy + sp * reach + cp * up, rz = cz - cp * reach + sp * up;
  hand(P, R, rx, ry, rz, 0, dy, dz, -1, 0, 0, 0.9, -0.8, 0.25);
  // the left hand supports the barrel from below
  hand(P, L, rx - 0.012, ry + dy * 0.2 - cp * 0.052, rz + dz * 0.2 - sp * 0.052, 0.62, 0.12 * cp + dy * 0.78, -0.12 * sp + dz * 0.78, 0.35, cp, sp, -0.75, -1, 0.1);
  P[R + GR] = 1; P[L + GR] = 0.75;
  P[SRY] = P[SRY] * 0.3 - 0.3; P[HRY] = P[HRY] - 0.05; P[SRX] = pitch * 0.3 - 0.09 + 0.17 * k; P[SRZ] = P[SRZ] * 0.4; P[NRY] = 0.33 - P[HRY] * 0.6; P[NRX] = pitch * 0.55 + 0.06; P[NRZ] = -0.1; P[BROW] = -0.5;
}
/** Crouched ready stance for the legs while standing still (guard and aim). */
export function brace(P, k) {
  P[HY] -= 0.05 * k; P[FL] = lerp(P[FL], -0.115, k); P[FL + 2] = lerp(P[FL + 2], -0.09, k); P[FR] = lerp(P[FR], 0.13, k); P[FR + 2] = lerp(P[FR + 2], 0.1, k); P[FR + 4] = lerp(P[FR + 4], -0.5, k); P[SPL] = 0.2 * k;
}
export function block(P, t) {
  const j = 0.008 * sin(t * 3);
  hand(P, L, -0.045, 1.13 + j, -0.4, 0.12, 0.02, -1, 1, 0, 0, -1, -0.55, 0.1);
  P[L + GR] = 1; P[SRY] = P[SRY] * 0.3 - 0.2; P[SRX] -= 0.1; P[NRY] = P[NRY] * 0.3 + 0.18; P[NRX] = 0.08; P[BROW] = -0.7;
  if (P[R + IK] < 0.5) { P[R + AX] = P[R + AX] * 0.4 - 0.15; P[R + AO] = 0.42; P[R + EL] = 0.9; }
}

/** Crawling on the belly (co-op games: "downed"). c = crawl phase, m = moving 0..1, armed: the right arm keeps aiming. */
export function downed(P, t, c, m, armed) {
  const br = sin(t * 3.2), a = sin(c * TAU) * m, b = cos(c * TAU) * m;
  P[HX] = 0.02 * a; P[HY] = -0.52 + 0.012 * abs(b); P[HZ] = 0.2; P[HRX] = -1.36; P[HRY] = 0; P[HRZ] = 0.14 * a;
  P[SRX] = 0.62 + 0.03 * br; P[SRY] = 0.12 * a; P[SRZ] = 0.1 * a; P[NRX] = 0.55 - 0.05 * br + 0.05 * abs(a); P[NRY] = 0.12 * sin(t * 0.9); P[NRZ] = 0.12 * sin(t * 0.7); P[SQ] = 1;
  foot(P, FL, -0.15, 0.02, 0.72 - 0.13 * max(0, a), -1.45, 0.25); foot(P, FR, 0.15, 0.02, 0.72 + 0.13 * min(0, a), -1.45, -0.25); P[SPL] = 0.6;
  hand(P, L, -0.24, 0.05, -0.5 - 0.12 * a, 0.25, -0.25, -1, 0.1, -1, 0, -1, 0.35, 0.5);
  if (!armed) hand(P, R, 0.24, 0.05, -0.5 + 0.12 * a, -0.25, -0.25, -1, -0.1, -1, 0, 1, 0.35, 0.5);
  P[L + GR] = 0.3; P[EYE] = 0.6; P[BROW] = 0.7; P[JAW] = max(P[JAW], 0.12 + 0.08 * br); P[WING] = 0;
}
/** Falling on the back and staying there. t = seconds since the death. */
export function die(P, t) {
  const a = smooth(0, 0.2, t), f = clamp((t - 0.14) / 0.42, 0, 1), fall = f * f, bounce = t > 0.56 ? abs(sin((t - 0.56) * 14)) * 0.05 * max(0, 1 - (t - 0.56) * 3.2) : 0;
  P[HX] = 0; P[HY] = lerp(-0.14 * a, -0.555, fall) + bounce; P[HZ] = lerp(0, 0.26, fall); P[HRX] = lerp(0.12 * a, 1.5, fall); P[HRY] = 0.1 * fall; P[HRZ] = 0;
  P[SRX] = lerp(0.3 * a, 0.04, fall) - bounce; P[SRY] = 0.05; P[SRZ] = 0.06 * fall; P[NRX] = lerp(-0.2 * a, 0.16, fall) - bounce * 4; P[NRY] = 0.45 * fall; P[NRZ] = 0.1 * fall; P[SQ] = 1;
  foot(P, FL, -0.16, lerp(0, 0.03, fall), lerp(-0.02, -0.26, fall), 1.1 * fall, 0.35); foot(P, FR, 0.13, lerp(0, 0.0, fall), lerp(-0.02, -0.1, fall), 0, -0.25); P[SPL] = 0.4 * fall;
  const h = lerp(1.35, 0.06, fall) + bounce;
  hand(P, R, lerp(0.4, 0.5, fall), h, lerp(-0.2, 0.62, fall), 1, 0.05, 0.25, 0, lerp(0, 1, fall), lerp(-1, 0, fall) - 0.01, 0.4, -0.2, 0.8); hand(P, L, lerp(-0.4, -0.46, fall), h, lerp(-0.2, 0.86, fall), -1, 0.05, 0.75, 0, lerp(0, 1, fall), lerp(-1, 0, fall) - 0.01, -0.4, -0.2, 0.8);
  P[R + GR] = P[L + GR] = 0.35; P[EYE] = lerp(1, 0.08, smooth(0.3, 0.6, t)); P[BROW] = 0.6; P[JAW] = lerp(0.8 * a, 0.22, smooth(0.5, 0.9, t)); P[WING] = 0.8 * fall;
}
/** Curled up for a roll; the tumbling itself is done by the avatar's roll groups. */
export function tuck(P) {
  P[HX] = 0; P[HY] = 0.0; P[HZ] = 0.06; P[HRX] = -0.55; P[HRY] = P[HRZ] = 0; P[SRX] = -1.15; P[SRY] = P[SRZ] = 0; P[NRX] = -0.75; P[NRY] = P[NRZ] = 0;
  foot(P, FL, -0.1, 0.32, -0.14, -0.5, 0); foot(P, FR, 0.1, 0.32, -0.14, -0.5, 0); P[SPL] = 0.2;
  P[R + IK] = P[L + IK] = 0; fk(P, R, 1.15, 0.12, 1.35, 0.5); fk(P, L, 1.15, 0.12, 1.35, 0.5); P[R + GR] = P[L + GR] = 1; P[WING] = 0; P[EYE] = 0.3;
}
/** Leaning on a long prop (trident, staff) that stands beside the right foot. */
export function leanOnProp(P, t) {
  hand(P, R, 0.4, 0.985 + 0.004 * sin(t * 1.9), -0.17, 0.25, 0.05, -1, -1, 0, -0.2, 1, -0.7, 0.3);
  P[R + GR] = 1; P[HX] += 0.025; P[HRZ] -= 0.05; P[SRZ] -= 0.05; P[NRZ] += 0.06; P[SRY] -= 0.08;
}
