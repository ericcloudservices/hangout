// mgfirst.js — first-person view of what a minigame puts into the player's hands: rest pose, swings, blocking, walking bob,
// and a camera that dips with a roll and drops when the player falls. Used by minigames.js, only while the own avatar is hidden.
import * as THREE from 'three';

const TAU = Math.PI * 2, clamp = (v, a, b) => Math.min(b, Math.max(a, v)), lerp = (a, b, k) => a + (b - a) * k;
const ease = (k) => { k = clamp(k, 0, 1); return k * k * (3 - 2 * k); };
const _e = new THREE.Euler(), _q = new THREE.Quaternion(), _q2 = new THREE.Quaternion(), _v = new THREE.Vector3(), _v2 = new THREE.Vector3(), _s = new THREE.Vector3(), _m = new THREE.Matrix4();

// Camera space (right, up, back). A blade runs along -z of the weapon, its edges along y. [windup, end of the stroke]
const SWINGS = {
  right: [[0.52, -0.12, -0.62], [0.4, -1.25, -1.15], [-0.42, -0.26, -0.72], [0.08, 1.1, -1.35]],
  left: [[-0.34, -0.12, -0.66], [0.4, 1.2, 1.15], [0.52, -0.28, -0.72], [0.08, -0.95, 1.35]],
  overhead: [[0.2, 0.12, -0.5], [1.85, 0.05, 0.05], [0.06, -0.36, -0.78], [-0.3, 0.12, 0.02]],
  thrust: [[0.36, -0.26, -0.3], [0.12, 0.05, 1.3], [0.1, -0.2, -1.08], [0.06, 0.1, 1.3]],
};

export class FirstPerson {
  constructor() { this.reset(); }
  reset() {
    this.swing = null; this.kick = 0; this.low = 0; this.roll = null; this.fallen = 0; this.fall = 0;
    this.bob = 0; this.walk = 0; this.last = null; this.y = 0; this.tilt = 0; this.pitch = 0;
  }
  /** A visual animation of my own avatar was started: play its first-person side. */
  anim(name, o = {}) {
    if (name === 'slash') this.swing = { style: o.style || 'right', t: 0, dur: o.duration || 0.5 };
    else if (name === 'stab') this.swing = { style: 'thrust', t: 0, dur: o.duration || 0.35 };
    else if (name === 'drink') this.lowT = o.duration || 1.2;
    else if (name === 'recoil') this.kick = Math.min(1.5, this.kick + (o.amount ?? 1) * 0.6);
    else if (name === 'reload') this.lowT = (o.duration || 1.4) * 0.8;
    else if (name === 'roll') this.roll = { t: 0, dur: o.duration || 0.45 };
    else if (name === 'die') this.fallen = o.on ? 1 : 0;
    else if (name === 'downed') this.fallen = o.on ? 0.55 : 0;
  }
  update(dt, pos) {
    this.kick *= Math.exp(-dt * 14);
    if (this.swing && (this.swing.t += dt) > this.swing.dur) this.swing = null;
    this.lowT = Math.max(0, (this.lowT || 0) - dt);
    this.low += ((this.lowT > 0 ? 1 : 0) - this.low) * Math.min(1, dt * 10);
    this.fall += (this.fallen - this.fall) * Math.min(1, dt * (this.fallen ? 5 : 8));
    if (pos) {
      const v = this.last && dt > 0 ? Math.min(8, Math.hypot(pos[0] - this.last[0], pos[2] - this.last[2]) / dt) : 0;
      this.last = [pos[0], pos[1], pos[2]];
      this.walk += (clamp(v / 6, 0, 1) - this.walk) * Math.min(1, dt * 8); this.bob = (this.bob + dt * lerp(1, 2.1, this.walk)) % 1;
    }
    let dip = 0;
    if (this.roll) { this.roll.t += dt; const u = this.roll.t / this.roll.dur; if (u >= 1) this.roll = null; else dip = Math.sin(u * Math.PI); }
    this.y = -0.55 * dip - 1.25 * this.fall; this.tilt = 0.1 * dip + 0.75 * this.fall; this.pitch = -0.22 * dip;
  }
  /** World matrix of an attached thing: fp = { p, rot, scale }, hand = 'left' | 'right' | null. o keeps the smoothed pose. */
  place(o, fp, hand, camera, dt, out) {
    const st = o.fpState || (o.fpState = { p: new THREE.Vector3().fromArray(fp.p), q: new THREE.Quaternion().setFromEuler(_e.set(...fp.rot, 'YXZ')) });
    _q.setFromEuler(_e.set(fp.rot[0], fp.rot[1], fp.rot[2], 'YXZ')); _v.fromArray(fp.p);
    const k = Math.min(1, dt * 16);
    st.p.lerp(_v, k); st.q.slerp(_q, k);
    _v.copy(st.p); _q.copy(st.q);
    const W = this.walk, a = this.bob * TAU, sd = hand === 'left' ? -1 : 1;
    _v.x += Math.sin(a) * 0.014 * W * sd; _v.y += Math.abs(Math.cos(a)) * 0.02 * W - 0.01 * W + Math.sin(performance.now() / 900) * 0.004;
    const s = this.swing;
    if (s && hand !== 'left') {
      const spin = s.style === 'spin', K = SWINGS[spin ? 'right' : s.style] || SWINGS.right, u = spin ? (s.t / s.dur * 3) % 1 : s.t / s.dur;
      // rest -> windup -> through -> hold -> rest
      const w = ease(u / 0.2) * (1 - ease((u - 0.68) / 0.32)), c = ease((u - 0.2) / 0.26);
      _q2.setFromEuler(_e.set(lerp(K[1][0], K[3][0], c), lerp(K[1][1], K[3][1], c), lerp(K[1][2], K[3][2], c), 'YXZ'));
      _v2.set(lerp(K[0][0], K[2][0], c), lerp(K[0][1], K[2][1], c) + Math.sin(c * Math.PI) * 0.06, lerp(K[0][2], K[2][2], c) - Math.sin(c * Math.PI) * 0.16);
      _v.lerp(_v2, w); _q.slerp(_q2, w);
    } else if (s) _v.y -= 0.06 * Math.sin(clamp(s.t / s.dur, 0, 1) * Math.PI);
    _v.z += this.kick * 0.12; _v.y -= 0.42 * this.low + 0.6 * this.fall;
    if (this.kick > 0.01) _q.multiply(_q2.setFromEuler(_e.set(this.kick * 0.09, 0, 0)));
    _m.compose(_v, _q, _s.setScalar(fp.scale));
    return out.multiplyMatrices(camera.matrixWorld, _m);
  }
}
