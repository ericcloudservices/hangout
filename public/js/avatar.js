// Hangout — player avatar: default cute primitive character or an uploaded GLB, name tag, mouth, simple animation.
import * as THREE from 'three';
import { loadGLTF, normalizeAvatar, findMouthRig } from './assets.js';

const AVATAR_HEIGHT = 1.7;
const TELEPORT_DIST = 5;
const TAG_HEIGHT = 0.25; // meters
const TAG_GAP = 0.3; // above the top of the head

// ---- shared geometry for the default avatar (tiny, created once, never disposed) ----
let G = null;
function sharedGeometry() {
  if (G) return G;
  const leg = new THREE.CapsuleGeometry(0.075, 0.3, 4, 10);
  leg.translate(0, -0.225, 0); // pivot at the hip
  const arm = new THREE.CapsuleGeometry(0.06, 0.32, 4, 10);
  arm.translate(0, -0.2, 0); // pivot at the shoulder
  G = {
    body: new THREE.CapsuleGeometry(0.25, 0.36, 6, 18),
    head: new THREE.SphereGeometry(0.21, 24, 16),
    eye: new THREE.SphereGeometry(0.032, 12, 8),
    shine: new THREE.SphereGeometry(0.011, 8, 6),
    cheek: new THREE.SphereGeometry(0.03, 10, 6),
    mouth: new THREE.SphereGeometry(0.05, 16, 10),
    leg,
    arm,
  };
  return G;
}

function lerpAngle(a, b, t) {
  let d = (b - a) % (Math.PI * 2);
  if (d > Math.PI) d -= Math.PI * 2;
  if (d < -Math.PI) d += Math.PI * 2;
  return a + d * t;
}

function toVec3(p, out) {
  if (Array.isArray(p)) return out.set(+p[0] || 0, +p[1] || 0, +p[2] || 0);
  if (p && p.isVector3) return out.copy(p);
  if (p && typeof p === 'object') return out.set(+p.x || 0, +p.y || 0, +p.z || 0);
  return out;
}

export class Avatar {
  constructor({ name = 'Guest', color = '#4fa3ff', avatarUrl = null, isLocal = false } = {}) {
    this.name = String(name);
    this.color = color || '#4fa3ff';
    this.isLocal = isLocal;
    this.avatarUrl = null;

    this.object3D = new THREE.Group(); // position + yaw; origin at the feet
    this.object3D.name = 'Avatar';
    this.body = new THREE.Group(); // procedural bob / sway / lean
    // Roll rig (minigame animations): object3D -> rollYaw -> rollPivot -> rollInner -> body
    this._rollYaw = new THREE.Group();
    this._rollPivot = new THREE.Group();
    this._rollInner = new THREE.Group();
    this.object3D.add(this._rollYaw);
    this._rollYaw.add(this._rollPivot);
    this._rollPivot.add(this._rollInner);
    this._rollInner.add(this.body);
    this._anims = {};      // name -> { start, dur, opts }
    this._blockAmt = 0;
    this._blockOn = false;
    this._aimAmt = 0;
    this._aimOn = false;

    // motion state
    this._target = new THREE.Vector3();
    this._targetYaw = 0;
    this._hasTarget = false;
    this._moving = false;
    this._yaw = 0;
    this._lastPos = new THREE.Vector3();
    this._speed = 0;
    this._phase = 0;
    this._time = Math.random() * 10;
    this._swing = 0;

    // mouth
    this._mouthTarget = 0;
    this._mouth = 0;
    this._talking = false;

    // blink
    this._blinkTimer = 1 + Math.random() * 3;
    this._blink = 0;

    // model
    this._modelToken = 0;
    this._model = null; // current model root (default group or GLB clone)
    this._modelKind = null; // 'default' | 'custom'
    this._parts = null; // default avatar parts
    this._materials = []; // materials we created (disposed in dispose)
    this._mixer = null;
    this._actions = null;
    this._mouthRig = null;
    this._mouthApply = null;
    this._headTop = AVATAR_HEIGHT;

    // name tag
    this._tagCanvas = document.createElement('canvas');
    this._tagCtx = this._tagCanvas.getContext('2d');
    this._tagTexture = new THREE.CanvasTexture(this._tagCanvas);
    this._tagTexture.colorSpace = THREE.SRGBColorSpace;
    this._tagTexture.minFilter = THREE.LinearFilter;
    this._tagTexture.generateMipmaps = false;
    this._tagMaterial = new THREE.SpriteMaterial({ map: this._tagTexture, transparent: true, depthWrite: false, sizeAttenuation: true });
    this.nameTag = new THREE.Sprite(this._tagMaterial);
    this.nameTag.center.set(0.5, 0);
    this.nameTag.renderOrder = 10;
    this.object3D.add(this.nameTag);
    this._renderTag();

    this._buildDefault();
    if (avatarUrl) this.setModel(avatarUrl);
  }

  // ---------------- model management ----------------

  async setModel(url) {
    const token = ++this._modelToken;
    this.avatarUrl = url || null;
    if (!url) {
      if (this._modelKind !== 'default') this._buildDefault();
      return;
    }
    try {
      const { scene, animations } = await loadGLTF(url);
      if (token !== this._modelToken || this._disposed) return; // stale or disposed
      this._useCustom(scene, animations);
    } catch (err) {
      if (token !== this._modelToken || this._disposed) return;
      console.warn('[avatar] failed to load model, using default:', url, err);
      this.avatarUrl = null;
      if (this._modelKind !== 'default') this._buildDefault();
    }
  }

  _clearModel() {
    if (this._mixer) {
      this._mixer.stopAllAction();
      if (this._model) this._mixer.uncacheRoot(this._model);
    }
    this._mixer = null;
    this._actions = null;
    if (this._modelHolder) this.body.remove(this._modelHolder);
    this._modelHolder = null;
    this._model = null;
    this._parts = null;
    this._mouthRig = null;
    this._mouthApply = null;
    this._disposeMaterials();
  }

  _disposeMaterials() {
    for (const m of this._materials) m.dispose();
    this._materials = [];
  }

  _mat(params) {
    const m = new THREE.MeshStandardMaterial({ roughness: 0.65, metalness: 0, ...params });
    this._materials.push(m);
    return m;
  }

  _buildDefault() {
    this._clearModel();
    const g = sharedGeometry();
    const root = new THREE.Group();
    root.name = 'DefaultAvatar';

    const bodyMat = this._mat({});
    const headMat = this._mat({ roughness: 0.55 });
    const limbMat = this._mat({});
    const darkMat = this._mat({ color: 0x1d1b24, roughness: 0.35 });
    const shineMat = this._mat({ color: 0xffffff, emissive: 0xffffff, emissiveIntensity: 0.6 });
    const cheekMat = this._mat({ color: 0xff8fa3, roughness: 0.8, transparent: true, opacity: 0.55, depthWrite: false });
    const mouthMat = this._mat({ color: 0x5a1f2b, roughness: 0.5 });

    const mesh = (geo, mat, x, y, z, parent = root) => {
      const m = new THREE.Mesh(geo, mat);
      m.position.set(x, y, z);
      m.castShadow = true;
      parent.add(m);
      return m;
    };

    // Everything faces -Z (forward at yaw 0).
    const torso = mesh(g.body, bodyMat, 0, 0.93, 0);
    const legL = mesh(g.leg, limbMat, -0.11, 0.53, 0);
    const legR = mesh(g.leg, limbMat, 0.11, 0.53, 0);
    const armL = mesh(g.arm, bodyMat, -0.3, 1.2, 0);
    const armR = mesh(g.arm, bodyMat, 0.3, 1.2, 0);
    armL.rotation.z = -0.12;
    armR.rotation.z = 0.12;
    // hand anchors (minigames attach swords / shields here)
    const handL = new THREE.Object3D(); handL.name = 'hand_L'; handL.position.set(0, -0.4, 0); armL.add(handL);
    const handR = new THREE.Object3D(); handR.name = 'hand_R'; handR.position.set(0, -0.4, 0); armR.add(handR);

    const head = new THREE.Group();
    head.position.set(0, 1.47, 0);
    root.add(head);
    mesh(g.head, headMat, 0, 0, 0, head);
    const eyeL = mesh(g.eye, darkMat, -0.075, 0.03, -0.185, head);
    const eyeR = mesh(g.eye, darkMat, 0.075, 0.03, -0.185, head);
    eyeL.castShadow = eyeR.castShadow = false;
    for (const eye of [eyeL, eyeR]) {
      const s = mesh(g.shine, shineMat, 0.012, 0.013, -0.026, eye);
      s.castShadow = false;
    }
    for (const sx of [-1, 1]) {
      const c = mesh(g.cheek, cheekMat, sx * 0.125, -0.035, -0.16, head);
      c.scale.set(1.2, 0.6, 0.4);
      c.castShadow = false;
    }
    const mouth = mesh(g.mouth, mouthMat, 0, -0.065, -0.19, head);
    mouth.scale.set(1, 0.18, 0.45);
    mouth.castShadow = false;

    this._parts = { root, torso, legL, legR, armL, armR, handL, handR, head, eyeL, eyeR, mouth, bodyMat, headMat, limbMat };
    this._model = root;
    this._modelKind = 'default';
    this._modelHolder = root;
    this.body.add(root);
    this._headTop = 1.68;
    this._applyColor();
    this._placeTag();
  }

  _useCustom(scene, animations) {
    this._clearModel();
    normalizeAvatar(scene, AVATAR_HEIGHT);
    scene.traverse((o) => {
      if (o.isMesh) { o.castShadow = true; if (o.isSkinnedMesh) o.frustumCulled = false; }
    });
    // Mouth rig (or a generated mouth placed while the model is still parentless, in model space).
    this._mouthRig = findMouthRig(scene);
    const fallback = this._mouthRig ? null : this._makeFallbackMouth(scene);

    // Models exported from Blender facing the front view (-Y) face +Z in three.js; our forward is -Z.
    const holder = new THREE.Group();
    holder.name = 'CustomAvatarHolder';
    holder.rotation.y = Math.PI;
    holder.add(scene);
    if (fallback) holder.add(fallback);
    this.body.add(holder);
    this._modelHolder = holder;
    this._model = scene;
    this._modelKind = 'custom';
    this._headTop = AVATAR_HEIGHT;

    // Animations: Idle / Walk (or Run) clips if present.
    if (animations && animations.length) {
      const idle = animations.find((a) => /idle/i.test(a.name));
      const walk = animations.find((a) => /walk/i.test(a.name)) || animations.find((a) => /run/i.test(a.name));
      if (idle || walk) {
        this._mixer = new THREE.AnimationMixer(scene);
        this._actions = {
          idle: idle ? this._mixer.clipAction(idle) : null,
          walk: walk ? this._mixer.clipAction(walk) : null,
          current: null,
        };
        this._playAction(this._moving && walk ? 'walk' : (idle ? 'idle' : 'walk'), 0);
      }
    }

    if (this._mouthRig) {
      const rig = this._mouthRig;
      this._mouthApply = (v) => rig.apply(v);
      rig.apply(0);
    }
    this._placeTag();
  }

  // A small dark mouth on the front of the head. Model space: the front is +Z (before the holder's PI flip).
  // `scene` must be parentless here so world space == model space.
  _makeFallbackMouth(scene) {
    scene.updateMatrixWorld(true);
    const box = new THREE.Box3().setFromObject(scene);
    const h = box.max.y - box.min.y;
    const y = box.min.y + h * 0.86;
    // Find the face surface: ray from in front toward the model at mouth height.
    const rc = new THREE.Raycaster(new THREE.Vector3(0, y, box.max.z + 1), new THREE.Vector3(0, 0, -1));
    let z = box.max.z;
    try {
      const hits = rc.intersectObject(scene, true).filter((hh) => hh.object.isMesh);
      if (hits.length) z = hits[0].point.z;
    } catch { /* keep the bounding-box front */ }
    const mat = this._mat({ color: 0x3a1018, roughness: 0.5 });
    const mouth = new THREE.Mesh(sharedGeometry().mouth, mat);
    mouth.name = 'GeneratedMouth';
    mouth.position.set(0, y, z + 0.012);
    mouth.scale.set(1.1, 0.18, 0.4);
    this._mouthApply = (v) => { mouth.scale.y = 0.18 + 0.82 * v; };
    return mouth;
  }

  _playAction(name, fade = 0.25) {
    const a = this._actions;
    if (!a) return;
    const next = a[name];
    if (!next || a.current === next) return;
    next.reset();
    next.enabled = true;
    next.setEffectiveWeight(1);
    next.play();
    if (a.current && fade > 0) a.current.crossFadeTo(next, fade, false);
    else if (a.current) a.current.stop();
    a.current = next;
  }

  // ---------------- appearance ----------------

  setName(name) {
    this.name = String(name ?? '');
    this._renderTag();
  }

  setColor(color) {
    this.color = color || '#4fa3ff';
    this._applyColor();
  }

  _applyColor() {
    const p = this._parts;
    if (!p) return;
    const c = new THREE.Color();
    try { c.set(this.color); } catch { c.set('#4fa3ff'); }
    p.bodyMat.color.copy(c);
    p.headMat.color.set(0xffe4cc).lerp(c, 0.18); // warm light tint of the player color
    p.headMat.emissive.copy(p.headMat.color).multiplyScalar(0.12); // soft cartoon fill so faces never go grey
    p.limbMat.color.copy(c).multiplyScalar(0.62);
  }

  _placeTag() {
    this.nameTag.position.set(0, this._headTop + TAG_GAP, 0);
  }

  _renderTag() {
    const ctx = this._tagCtx;
    const cv = this._tagCanvas;
    const font = '600 44px system-ui, -apple-system, "Segoe UI", Roboto, sans-serif';
    ctx.font = font;
    const text = this.name || ' ';
    const textW = Math.min(ctx.measureText(text).width, 900);
    const pad = 26;
    const ind = 38; // talking indicator area
    const H = 72;
    const W = Math.ceil(textW + pad * 2 + ind);
    if (cv.width !== W || cv.height !== H) {
      cv.width = W; cv.height = H;
      // Canvas size changed: three needs a fresh GPU texture.
      this._tagTexture.dispose();
    }
    ctx.clearRect(0, 0, W, H);
    // rounded dark pill
    const r = H / 2;
    ctx.fillStyle = 'rgba(15, 18, 28, 0.72)';
    ctx.beginPath();
    ctx.moveTo(r, 0); ctx.lineTo(W - r, 0); ctx.arc(W - r, r, r, -Math.PI / 2, Math.PI / 2);
    ctx.lineTo(r, H); ctx.arc(r, r, r, Math.PI / 2, Math.PI * 1.5); ctx.closePath();
    ctx.fill();
    // talking dot
    const cx = pad + ind / 2 - 6, cy = H / 2;
    ctx.beginPath();
    ctx.arc(cx, cy, 11, 0, Math.PI * 2);
    ctx.fillStyle = this._talking ? '#3dff8a' : 'rgba(255,255,255,0.22)';
    ctx.fill();
    if (this._talking) {
      ctx.strokeStyle = 'rgba(61,255,138,0.55)';
      ctx.lineWidth = 3;
      ctx.beginPath(); ctx.arc(cx, cy, 17, -0.9, 0.9); ctx.stroke();
    }
    // name
    ctx.font = font;
    ctx.fillStyle = '#ffffff';
    ctx.textBaseline = 'middle';
    ctx.textAlign = 'left';
    ctx.fillText(text, pad + ind, H / 2 + 2, 900);
    this._tagTexture.needsUpdate = true;
    this.nameTag.scale.set(TAG_HEIGHT * (W / H), TAG_HEIGHT, 1);
  }

  // ---------------- state input ----------------

  /** Remote players: smooth toward this in update(). */
  setTarget(p, r, moving) {
    toVec3(p, this._target);
    if (typeof r === 'number' && isFinite(r)) this._targetYaw = r;
    this._moving = !!moving;
    if (!this._hasTarget || this._target.distanceTo(this.object3D.position) > TELEPORT_DIST) {
      this.object3D.position.copy(this._target);
      this._yaw = this._targetYaw;
      this.object3D.rotation.y = this._yaw;
      this._lastPos.copy(this._target);
    }
    this._hasTarget = true;
  }

  /** Local player: apply immediately. */
  setPose(p, r, moving) {
    toVec3(p, this.object3D.position);
    if (typeof r === 'number' && isFinite(r)) {
      this._yaw = r;
      this._targetYaw = r;
      this.object3D.rotation.y = r;
    }
    this._moving = !!moving;
    this._target.copy(this.object3D.position);
    // Only seed _lastPos on the first pose; re-seeding every frame made the measured
    // speed always 0, so the local avatar never played its walk/run animation.
    if (!this._posed) { this._lastPos.copy(this.object3D.position); this._posed = true; }
    this._hasTarget = false; // local avatars are not interpolated
  }

  setMouth(v) {
    v = +v;
    this._mouthTarget = isFinite(v) ? THREE.MathUtils.clamp(v, 0, 1) : 0;
  }

  setTalking(v) { this.setMouth(v); }

  setVisible(b) { this.object3D.visible = !!b; }

  /** Hand anchor for attachments ('left' | 'right'), or null for models without one. */
  getHand(side) {
    if (this._parts) return side === 'left' ? this._parts.handL : this._parts.handR;
    if (!this._model) return null;
    const names = side === 'left'
      ? ['hand_l', 'hand.l', 'lefthand', 'mixamorig:lefthand', 'mixamoriglefthand', 'hand_left', 'l_hand']
      : ['hand_r', 'hand.r', 'righthand', 'mixamorig:righthand', 'mixamorigrighthand', 'hand_right', 'r_hand'];
    let found = null;
    this._model.traverse((o) => { if (!found && names.includes(String(o.name).toLowerCase())) found = o; });
    return found;
  }

  /**
   * One-shot or held animations requested by minigames (visual only):
   *  'roll'  { dir: [dx, dz] world direction, duration }  tumble forward along dir
   *  'slash' { duration }                                 right-arm sword swing
   *  'block' { on }                                       raise the left arm (held)
   *  'aim'   { on }                                       right arm forward, left hand supporting (held, e.g. a gun)
   */
  playAnim(name, opts = {}) {
    if (name === 'block') { this._blockOn = !!opts.on; return; }
    if (name === 'aim') { this._aimOn = !!opts.on; return; }
    if (name !== 'roll' && name !== 'slash') return;
    const dur = THREE.MathUtils.clamp(+opts.duration || (name === 'roll' ? 0.45 : 0.42), 0.1, 2);
    this._anims[name] = { start: this._time, dur, opts };
  }

  // ---------------- per-frame ----------------

  update(dt, camera) {
    if (!(dt > 0)) dt = 0;
    dt = Math.min(dt, 0.1);
    this._time += dt;
    const o = this.object3D;

    // interpolation (remote)
    if (this._hasTarget) {
      const k = 1 - Math.exp(-dt * 12);
      if (o.position.distanceTo(this._target) > TELEPORT_DIST) o.position.copy(this._target);
      else o.position.lerp(this._target, k);
      this._yaw = lerpAngle(this._yaw, this._targetYaw, 1 - Math.exp(-dt * 14));
      o.rotation.y = this._yaw;
    }

    // measured horizontal speed
    const dx = o.position.x - this._lastPos.x;
    const dz = o.position.z - this._lastPos.z;
    const dist = Math.hypot(dx, dz);
    this._lastPos.copy(o.position);
    const inst = dt > 0 && dist < TELEPORT_DIST ? dist / dt : 0;
    this._speed += (inst - this._speed) * (1 - Math.exp(-dt * 10));
    const moving = this._moving && this._speed > 0.15;
    const speed = moving ? this._speed : 0;

    // walk phase & swing amount
    // walking (~3 m/s) vs running (~6 m/s): running cycles faster and swings wider
    this._phase += (moving ? Math.max(Math.min(speed, 3), 1.2) * 4.2 + Math.max(speed - 3, 0) * 2.6 : 0) * dt;
    const swingTarget = moving
      ? THREE.MathUtils.clamp(speed / 3, 0.35, 1) + THREE.MathUtils.clamp((speed - 3) / 3, 0, 1) * 0.4 : 0;
    this._swing += (swingTarget - this._swing) * (1 - Math.exp(-dt * 8));
    const sw = this._swing;
    const ph = this._phase;
    const breathe = Math.sin(this._time * 2.1);

    const useClips = this._actions && this._actions.walk;
    if (this._mixer) {
      if (this._actions) {
        if (moving && this._actions.walk) this._playAction('walk');
        else if (!moving && this._actions.idle) this._playAction('idle');
        if (this._actions.walk) this._actions.walk.timeScale = moving ? THREE.MathUtils.clamp(speed / 2, 0.7, 2.2) : 1;
      }
      this._mixer.update(dt);
    }

    // procedural body motion
    const b = this.body;
    if (!useClips) {
      b.position.y = Math.abs(Math.sin(ph)) * 0.06 * sw;
      b.rotation.z = Math.sin(ph) * 0.06 * sw;
      b.rotation.x = -0.08 * sw * Math.min(speed / 4, 1); // lean forward (toward -Z)
      const bs = 1 + breathe * 0.012 * (1 - sw);
      b.scale.set(1 + (bs - 1) * 0.5, bs, 1 + (bs - 1) * 0.5);
    } else {
      b.position.y = 0; b.rotation.set(0, 0, 0); b.scale.set(1, 1, 1);
    }

    // default avatar limbs, blink
    const p = this._parts;
    if (p) {
      const a = Math.sin(ph) * 0.75 * sw;
      p.legL.rotation.x = a;
      p.legR.rotation.x = -a;
      p.armL.rotation.x = -a * 0.9;
      p.armR.rotation.x = a * 0.9;
      p.armL.rotation.z = -0.12 - 0.03 * breathe * (1 - sw);
      p.armR.rotation.z = 0.12 + 0.03 * breathe * (1 - sw);
      p.head.rotation.z = Math.sin(ph) * -0.04 * sw;
      p.head.rotation.x = 0.03 * breathe * (1 - sw);

      // minigame arm animations
      this._blockAmt += ((this._blockOn ? 1 : 0) - this._blockAmt) * (1 - Math.exp(-dt * 18));
      if (this._blockAmt > 0.01) {
        const k = this._blockAmt;
        p.armL.rotation.x += (1.35 - p.armL.rotation.x) * k;
        p.armL.rotation.z += (0.6 - p.armL.rotation.z) * k;
      }
      this._aimAmt += ((this._aimOn ? 1 : 0) - this._aimAmt) * (1 - Math.exp(-dt * 16));
      if (this._aimAmt > 0.01) {
        const k = this._aimAmt;
        p.armR.rotation.x += (1.5 - p.armR.rotation.x) * k;
        p.armR.rotation.z += (0.05 - p.armR.rotation.z) * k;
        if (this._blockAmt < 0.01) {
          p.armL.rotation.x += (1.35 - p.armL.rotation.x) * k;
          p.armL.rotation.z += (0.75 - p.armL.rotation.z) * k;
        }
      }
      const sl = this._anims.slash;
      if (sl) {
        const t = (this._time - sl.start) / sl.dur;
        if (t >= 1) { delete this._anims.slash; b.rotation.y = 0; }
        else {
          // rest -> wind-up over the right shoulder -> fast diagonal cut to low left -> rest
          const ease = (x) => x * x * (3 - 2 * x);
          let x, z, w;
          if (t < 0.3) { const u = ease(t / 0.3); x = 2.6 * u; z = 0.12 + 0.4 * u; w = u; }
          else if (t < 0.62) { const u = ease((t - 0.3) / 0.32); x = 2.6 - 1.75 * u; z = 0.52 - 1.45 * u; w = 1; }
          else { const u = ease((t - 0.62) / 0.38); x = 0.85 * (1 - u); z = -0.93 + 1.05 * u; w = 1 - u; }
          p.armR.rotation.x = p.armR.rotation.x * (1 - w) + x * w;
          p.armR.rotation.z = p.armR.rotation.z * (1 - w) + z * w;
          b.rotation.y = (t < 0.3 ? 0.25 * ease(t / 0.3) : t < 0.62 ? 0.25 - 0.6 * ease((t - 0.3) / 0.32) : -0.35 * (1 - ease((t - 0.62) / 0.38)));
        }
      }

      this._blinkTimer -= dt;
      if (this._blinkTimer <= 0) { this._blink = 0.14; this._blinkTimer = 2 + Math.random() * 4; }
      let eyeY = 1;
      if (this._blink > 0) {
        this._blink -= dt;
        eyeY = 0.12 + 0.88 * Math.abs((this._blink / 0.14) * 2 - 1);
      }
      p.eyeL.scale.y = p.eyeR.scale.y = eyeY;
    }

    // roll (Elden Ring style dodge): turn toward the roll direction, tuck and tumble forward
    const rl = this._anims.roll;
    if (rl) {
      const t = (this._time - rl.start) / rl.dur;
      if (t >= 1) {
        delete this._anims.roll;
        this._rollYaw.rotation.y = 0; this._rollPivot.rotation.x = 0; this._rollPivot.position.y = 0;
        this._rollInner.position.y = 0; this._rollInner.scale.set(1, 1, 1);
      } else {
        const d = rl.opts.dir || [0, 1];
        const want = Math.atan2(-(+d[0] || 0), -(+d[1] || 0));
        let dy = want - o.rotation.y;
        dy = Math.atan2(Math.sin(dy), Math.cos(dy));
        const turnIn = Math.min(1, t / 0.12), turnOut = t > 0.85 ? (1 - t) / 0.15 : 1;
        this._rollYaw.rotation.y = dy * Math.min(turnIn, turnOut);
        const u = THREE.MathUtils.clamp((t - 0.08) / 0.8, 0, 1);
        const spin = u * u * (3 - 2 * u);
        const c = 0.55;
        this._rollPivot.position.y = c - 0.25 * Math.sin(Math.PI * t);
        this._rollPivot.rotation.x = -Math.PI * 2 * spin;
        this._rollInner.position.y = -c;
        const tuck = Math.sin(Math.PI * t);
        this._rollInner.scale.set(1, 1 - 0.38 * tuck, 1 - 0.1 * tuck);
      }
    }

    // mouth smoothing: open fast, close a bit slower
    const mk = this._mouthTarget > this._mouth ? 28 : 14;
    this._mouth += (this._mouthTarget - this._mouth) * (1 - Math.exp(-dt * mk));
    if (this._mouth < 0.002) this._mouth = 0;
    const v = this._mouth;
    if (p) {
      p.mouth.scale.y = 0.18 + 0.95 * v;
      p.mouth.scale.x = 1 - 0.15 * v;
      p.mouth.position.y = -0.065 - 0.018 * v;
    } else if (this._mouthApply) {
      this._mouthApply(v);
    }

    // talking indicator with hysteresis
    const talking = this._talking ? this._mouthTarget > 0.03 : this._mouthTarget > 0.08;
    if (talking !== this._talking) {
      this._talking = talking;
      this._renderTag();
    }
    // Sprites face the camera automatically; nothing else needed for `camera`.
    void camera;
  }

  dispose() {
    this._disposed = true;
    this._modelToken++;
    this._clearModel();
    if (this.object3D.parent) this.object3D.parent.remove(this.object3D);
    this._tagTexture.dispose();
    this._tagMaterial.dispose();
  }
}
