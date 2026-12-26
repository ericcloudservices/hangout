// avatar.js — a player's body: built-in skins or an uploaded GLB, name tag, talking mouth, emotes and all animation.
//
// The shape of the skins lives in avatar-body.js, the poses in avatar-poses.js. This file turns what the game knows
// (position, heading, voice level, minigame requests) into motion: it measures speed, acceleration, turning and jumps
// from the movement itself, picks and blends the poses, and solves arms, legs, tail, wings and cape.
import * as THREE from 'three';
import { loadGLTF, normalizeAvatar, findMouthRig } from './assets.js';
import { DIM, createRig, createSkinMaterial, skinModel, outfitGeometry, createAura, tickAura } from './avatar-body.js';
import * as A from './avatar-poses.js';
import { skinId, emoteById } from './skins.js';

const { clamp, lerp, smooth, wrap, R, L } = A;
const AVATAR_HEIGHT = 1.7;
const TELEPORT_DIST = 5;
const TAG_HEIGHT = 0.25; // meters
const TAG_GAP = 0.3; // above the top of the head
const NET_DELAY = 0.1;   // remote players are shown this long in the past, so there is always a next position to move to
const TAU = Math.PI * 2;
const HIDDEN = 0.0001;   // bone scale of hidden parts

function lerpAngle(a, b, t) { return a + wrap(b - a) * t; }
const damp = (k, dt) => 1 - Math.exp(-k * dt);

function toVec3(p, out) {
  if (Array.isArray(p)) return out.set(+p[0] || 0, +p[1] || 0, +p[2] || 0);
  if (p && p.isVector3) return out.copy(p);
  if (p && typeof p === 'object') return out.set(+p.x || 0, +p.y || 0, +p.z || 0);
  return out;
}

// scratch objects (never allocated per frame)
const _v = new THREE.Vector3(), _v2 = new THREE.Vector3(), _v3 = new THREE.Vector3(), _u = new THREE.Vector3(), _w = new THREE.Vector3(), _d = new THREE.Vector3(), _pole = new THREE.Vector3();
const _X = new THREE.Vector3(), _Y = new THREE.Vector3(), _Z = new THREE.Vector3(), _m = new THREE.Matrix4(), _m2 = new THREE.Matrix4();
const _q = new THREE.Quaternion(), _q2 = new THREE.Quaternion(), _qh = new THREE.Quaternion(), _e = new THREE.Euler();
const _qHips = new THREE.Quaternion(), _qChest = new THREE.Quaternion(), _qSpine = new THREE.Quaternion(), _pHips = new THREE.Vector3(), _pChest = new THREE.Vector3(), _inv = new THREE.Quaternion();
const T = A.newPose(); // scratch pose of the layer being evaluated

/** Point bone A (rest direction -y) and bend its child so that the chain reaches t. pole = where the joint goes; knee: bends backwards. Returns the bend angle. */
function solveLimb(t, la, lb, pole, knee, outQ) {
  const d = clamp(t.length(), Math.abs(la - lb) + 0.02, (la + lb) * 0.9995);
  _d.copy(t).normalize();
  _u.copy(pole).addScaledVector(_d, -pole.dot(_d));
  if (_u.lengthSq() < 1e-6) _u.set(0, 0, knee ? -1 : 1).addScaledVector(_d, knee ? _d.z : -_d.z);
  _u.normalize();
  const ca = clamp((la * la + d * d - lb * lb) / (2 * la * d), -1, 1), sa = Math.sqrt(1 - ca * ca);
  // upper bone direction, and the hinge frame around it
  _Y.copy(_d).multiplyScalar(-ca).addScaledVector(_u, -sa);
  _Z.copy(_u).multiplyScalar(ca).addScaledVector(_d, -sa);
  if (knee) _Z.negate();
  _X.crossVectors(_Y, _Z);
  outQ.setFromRotationMatrix(_m.makeBasis(_X, _Y, _Z));
  return Math.PI - Math.acos(clamp((la * la + lb * lb - d * d) / (2 * la * lb), -1, 1));
}

/** Everybody on screen, so players can look at whoever is talking. */
const ALL = new Set();
const isHead = /(^|[^a-z])head($|[^a-z])|^mixamorig:?head$/i;

export class Avatar {
  constructor({ name = 'Guest', color = '#4fa3ff', avatarUrl = null, isLocal = false, solo = false } = {}) {
    this.name = String(name);
    this.color = color || '#4fa3ff';
    this.isLocal = isLocal;
    this.avatarUrl = null;

    // object3D (position + heading) -> spin -> roll pivot -> inner -> body (squash) -> model
    this.object3D = new THREE.Group();
    this.object3D.name = 'Avatar';
    this._spin = new THREE.Group(); this._pivot = new THREE.Group(); this._inner = new THREE.Group();
    this.body = new THREE.Group();
    this.object3D.add(this._spin); this._spin.add(this._pivot); this._pivot.add(this._inner); this._inner.add(this.body);

    // animation state
    this._P = A.newPose();
    this._acts = {};        // running one-shots: name -> { t0, dur, opts }
    this._held = { block: 0, aim: 0, downed: 0, die: 0 };  // blend weights of held animations
    this._on = { block: false, aim: false, downed: false, die: false };
    this._aimPitch = 0; this._aimPitchS = 0; this._recoil = 0; this._dieT = 0;
    this._emote = null; this._emoteW = 0;
    this._stand = { t: 0, stepL: 0, stepR: 0, yawL: 0, yawR: 0 };
    this._move = { phase: Math.random(), speed: 0, dx: 0, dz: -1, hipYaw: 0, accF: 0, accR: 0, lean: 0, heldR: false, heldL: false };
    this._plantL = 0; this._plantR = 0; this._stepT = -1; this._stepDir = 1; this._settle = 0;
    this._fidget = null; this._nextFidget = 4 + Math.random() * 6; this._idleT = 0; this._propW = 0;
    this._moveW = 0; this._airW = 0; this._airT = 0; this._airborne = false; this._bounce = 0; this._bounceV = 0;
    this._talkW = 0; this._visor = 0; this._visorHold = 0; this._flash = 0;
    this._itemT = { left: -9, right: -9 };
    this._look = { pitch: 0, yaw: 0, p: 0, y: 0, next: 0, at: null };
    // springs for tail, cape, plume, hat, wings
    this._tail = new Float32Array(24); this._cape = new Float32Array(12); this._plume = new Float32Array(12); this._hat = new Float32Array(8);
    this._wing = 0; this._stretch = 0; this._wingPhase = 0; this._flutterOff = Math.random() * 5; this._spinYaw = 0; this._fallV = 0; this._crawl = 0; this._crawlW = 0; this._actW = 0;

    // motion state
    this._target = new THREE.Vector3(); this._targetYaw = 0; this._hasTarget = false;
    this._snaps = Array.from({ length: 10 }, () => ({ t: 0, x: 0, y: 0, z: 0, r: 0, air: -1, pitch: 0 })); this._nSnap = 0; this._interval = 0.067; this._lastMsg = 0;
    this._yaw = 0; this._lastPos = new THREE.Vector3(); this._lastYaw = 0;
    this._vel = new THREE.Vector3(); this._vy = 0; this._yawRate = 0; this._accF = 0; this._accR = 0; this._lastF = 0; this._lastR = 0; this._moving = false; this._airFlag = -1;
    this._time = Math.random() * 10;

    // mouth and eyes
    this._mouthTarget = 0; this._mouth = 0; this._talking = false;
    this._blinkTimer = 1 + Math.random() * 3; this._blink = 0;

    // model
    this._modelToken = 0; this._model = null; this._modelKind = null; this._skin = null; this._rig = null;
    this._materials = []; this._mixer = null; this._actions = null; this._mouthRig = null; this._mouthApply = null;
    this._headTop = AVATAR_HEIGHT; this._outfit = null; this._outfitMesh = null; this._outfitMat = null; this._outfitRig = null;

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

    A.stand(this._P, this._stand);
    this._useSkin(skinId(avatarUrl) || 'classic');
    if (avatarUrl) this.setModel(avatarUrl);
    if (!solo) ALL.add(this); // solo: a preview that is not in the room
  }

  // ---------------- model management ----------------

  /** null = classic buddy, 'skin:<id>' = built-in skin, anything else = URL of a .glb. */
  async setModel(url) {
    const token = ++this._modelToken;
    this.avatarUrl = url || null;
    const skin = skinId(url);
    if (!url || skin) { this._useSkin(skin || 'classic'); return; }
    if (String(url).startsWith('skin:')) { this.avatarUrl = null; this._useSkin('classic'); return; } // a skin this version does not know
    try {
      const { scene, animations } = await loadGLTF(url);
      if (token !== this._modelToken || this._disposed) return; // stale or disposed
      this._useCustom(scene, animations);
    } catch (err) {
      if (token !== this._modelToken || this._disposed) return;
      console.warn('[avatar] failed to load model, using default:', url, err);
      this.avatarUrl = null;
      this._useSkin('classic');
    }
  }

  _clearModel() {
    this._removeOutfit();
    if (this._mixer) {
      this._mixer.stopAllAction();
      if (this._model) this._mixer.uncacheRoot(this._model);
    }
    this._mixer = null; this._actions = null;
    if (this._modelHolder) this.body.remove(this._modelHolder);
    if (this._rig) this._rig.skeleton.dispose();
    if (this._aura) { this.object3D.remove(this._aura); this._aura = null; }
    this._modelHolder = null; this._model = null; this._rig = null; this._skin = null; this._mouthRig = null; this._mouthApply = null; this._headBone = null;
    if (this._ghost) { this._inner.remove(this._ghost.root, this._hands.left, this._hands.right); this._ghost = null; }
    this._hands = null; this._handBones = null; this._handFix = null;
    for (const m of this._materials) m.dispose();
    this._materials = [];
  }

  _useSkin(id) {
    if (this._skin && this._skin.id === id) return;
    this._clearModel();
    const skin = skinModel(id), rig = createRig(), mat = createSkinMaterial();
    this._materials.push(mat);
    const root = new THREE.Group();
    root.name = 'Skin:' + skin.id;
    const mesh = new THREE.SkinnedMesh(skin.geometry, mat);
    mesh.name = 'SkinMesh';
    mesh.castShadow = true; mesh.receiveShadow = true;
    mesh.boundingSphere = skin.geometry.boundingSphere;
    root.add(rig.root, mesh);
    mesh.bind(rig.skeleton, new THREE.Matrix4());
    this._rig = rig; this._skin = skin; this._skinMat = mat; this._mesh = mesh;
    this._model = root; this._modelHolder = root; this._modelKind = 'skin';
    this._hands = { left: rig.handL, right: rig.handR };
    this.body.add(root);
    rig.bones.prop.scale.setScalar(HIDDEN);
    if (skin.aura) { this._aura = createAura(skin.aura); this.object3D.add(this._aura); }
    this._headTop = skin.top;
    this._applyColor();
    this._buildOutfit();
    this._placeTag();
    this._applyRig(this._P);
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
    this._handBones = { left: null, right: null };
    const names = { left: ['hand_l', 'hand.l', 'handl', 'lefthand', 'mixamorig:lefthand', 'mixamoriglefthand', 'hand_left', 'l_hand'], right: ['hand_r', 'hand.r', 'handr', 'righthand', 'mixamorig:righthand', 'mixamorigrighthand', 'hand_right', 'r_hand'] };
    scene.traverse((o) => {
      const n = String(o.name).toLowerCase();
      for (const s of ['left', 'right']) if (!this._handBones[s] && names[s].includes(n)) this._handBones[s] = o;
      if (!this._headBone && isHead.test(o.name) && !o.isMesh) this._headBone = o;
    });

    this._makeHands();

    // Animations: Idle / Walk (or Run) clips if present.
    if (animations && animations.length) {
      const idle = animations.find((a) => /idle/i.test(a.name));
      const walk = animations.find((a) => /walk/i.test(a.name)) || animations.find((a) => /run/i.test(a.name));
      if (idle || walk) {
        this._mixer = new THREE.AnimationMixer(scene);
        this._actions = { idle: idle ? this._mixer.clipAction(idle) : null, walk: walk ? this._mixer.clipAction(walk) : null, current: null };
        this._playAction(this._moveW > 0.5 && walk ? 'walk' : (idle ? 'idle' : 'walk'), 0);
      }
    }
    if (this._mouthRig) {
      const rig = this._mouthRig;
      this._mouthApply = (v) => rig.apply(v);
      rig.apply(0);
    }
    this._buildOutfit();
    this._placeTag();
  }

  // Things that games put into the hands of an uploaded model hang on invisible arms (the shared rig without a skin), so
  // swords swing and guns point where the player looks. While nothing happens they rest in the model's own hands, if it has any.
  _makeHands() {
    const ghost = this._ghost = createRig();
    ghost.skeleton.dispose();
    this._inner.add(ghost.root);
    this._hands = {}; this._handFix = {};
    this.object3D.updateMatrixWorld(true);
    _m2.copy(this._inner.matrixWorld).invert();
    for (const s of ['left', 'right']) {
      const h = this._hands[s] = new THREE.Object3D(), bone = this._handBones[s], x = s === 'left' ? -1 : 1;
      h.position.set(x * 0.32, 0.72, 0);
      this._inner.add(h);
      if (!bone || !bone.parent) continue;
      // our hand frame: -y runs along the forearm, -z is forward while the arm hangs down
      _v.setFromMatrixPosition(bone.matrixWorld).applyMatrix4(_m2); _v2.setFromMatrixPosition(bone.parent.matrixWorld).applyMatrix4(_m2);
      _Y.copy(_v2).sub(_v); if (_Y.lengthSq() < 1e-6) _Y.set(0, 1, 0); _Y.normalize();
      _Z.set(0, 0, 1); if (Math.abs(_Y.z) > 0.9) _Z.set(0, 1, 0); _Z.addScaledVector(_Y, -_Y.dot(_Z)).normalize(); _X.crossVectors(_Y, _Z);
      _v.addScaledVector(_Y, -DIM.palm);
      h.position.copy(_v);
      _m.makeBasis(_X, _Y, _Z).setPosition(_v);
      this._handFix[s] = new THREE.Matrix4().copy(bone.matrixWorld).invert().multiply(this._inner.matrixWorld).multiply(_m);
    }
  }

  _placeHands() {
    if (this._time - Math.max(this._itemT.left, this._itemT.right) > 0.5) return;
    const g = this._ghost;
    this._solve(this._P, g.bones);
    g.root.updateMatrixWorld(true);
    _m2.copy(this._inner.matrixWorld).invert();
    const w = clamp(this._actW, 0, 1);
    for (let i = 0; i < 2; i++) {
      const s = i ? 'right' : 'left', h = this._hands[s], fix = this._handFix[s];
      if (fix && w < 0.999) {
        this._handBones[s].updateWorldMatrix(true, false);
        _m.copy(_m2).multiply(this._handBones[s].matrixWorld).multiply(fix).decompose(_v, _q, _v3);
      }
      if (!fix || w > 0.001) {
        _m.copy(_m2).multiply((i ? g.handR : g.handL).matrixWorld).decompose(_v2, _q2, _v3);
        if (!fix) { _v.copy(_v2); _q.copy(_q2); } else { _v.lerp(_v2, w); _q.slerp(_q2, w); }
      }
      h.position.copy(_v); h.quaternion.copy(_q);
    }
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
    const mat = new THREE.MeshStandardMaterial({ color: 0x3a1018, roughness: 0.5 });
    this._materials.push(mat);
    if (!Avatar._mouthGeo) Avatar._mouthGeo = new THREE.SphereGeometry(0.05, 16, 10);
    const mouth = new THREE.Mesh(Avatar._mouthGeo, mat);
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

  // ---------------- outfits (minigames) ----------------

  /** { helmet: 'full'|'horned'|null, armor, metal, plume, cape } over any body, or null to take it off. */
  setOutfit(spec) {
    const o = spec && typeof spec === 'object' ? { helmet: spec.helmet === 'full' || spec.helmet === 'horned' ? spec.helmet : null, armor: !!spec.armor, metal: spec.metal || '#c3ccd8', plume: spec.plume || null, cape: spec.cape || null, tier: clamp(Math.round(+spec.tier || 0), 0, 3), glow: spec.glow || null } : null;
    const key = o ? JSON.stringify(o) : '';
    if (key === (this._outfitKey || '')) return;
    this._outfitKey = key;
    this._outfit = o && (o.helmet || o.armor || o.cape) ? o : null;
    this._buildOutfit();
    this._placeTag();
  }

  _removeOutfit() {
    if (this._outfitMesh) { this._outfitMesh.parent?.remove(this._outfitMesh); this._outfitMesh = null; }
    if (this._outfitRig) { this._outfitRig.group.parent?.remove(this._outfitRig.group); this._outfitRig.rig.skeleton.dispose(); this._outfitRig = null; }
    if (this._outfitMat) { this._outfitMat.dispose(); this._outfitMat = null; }
    if (this._outfitAura) { this.object3D.remove(this._outfitAura); this._outfitAura = null; }
  }

  _buildOutfit() {
    this._removeOutfit();
    const o = this._outfit, custom = this._modelKind === 'custom';
    if (this._rig) {
      const b = this._rig.bones, k = this._skin.helm || 1;
      b.hat.scale.setScalar(o?.helmet ? HIDDEN : 1);
      b.gear.scale.setScalar(o && (o.armor || o.cape) ? HIDDEN : 1);
      b.helm.scale.setScalar(k);
      b.cape1.position.z = CAPE_Z + (o?.armor ? 0.042 : 0); // clear of the backplate
    }
    if (!o) return;
    const geo = outfitGeometry(o, custom);
    if (!geo) return;
    if (o.tier > 2) { this._outfitAura = createAura('sparkle'); this.object3D.add(this._outfitAura); }
    const mat = this._outfitMat = createSkinMaterial(), pal = mat.userData.u.uPal.value;
    const put = (i, c, d) => { try { pal[i].set(c || d); } catch { pal[i].set(d); } };
    put(0, o.glow || this.color, '#4fa3ff'); put(1, o.metal, '#c3ccd8'); put(2, o.plume, '#d33b3b'); put(3, o.cape, '#a32020');
    const mesh = this._outfitMesh = new THREE.SkinnedMesh(geo, mat);
    mesh.name = 'Outfit'; mesh.castShadow = true; mesh.receiveShadow = true; mesh.boundingSphere = geo.boundingSphere;
    if (!custom) { this._modelHolder.add(mesh); mesh.bind(this._rig.skeleton, new THREE.Matrix4()); return; }
    this._fitCustomOutfit(mesh);
  }

  // Uploaded models: measure head and chest in the rest pose and scale helmet, breastplate and cape to them.
  _fitCustomOutfit(mesh) {
    const rig = createRig(), group = new THREE.Group(), b = rig.bones;
    group.name = 'CustomOutfit';
    group.add(rig.root, mesh);
    this.body.add(group);
    mesh.bind(rig.skeleton, new THREE.Matrix4());
    mesh.frustumCulled = false;
    const holder = this._modelHolder;
    this.body.updateWorldMatrix(true, true);
    _m2.copy(this.body.matrixWorld).invert();
    let headY = AVATAR_HEIGHT * 0.74;
    if (this._headBone) { _v.setFromMatrixPosition(this._headBone.matrixWorld).applyMatrix4(_m2); if (_v.y > AVATAR_HEIGHT * 0.5 && _v.y < AVATAR_HEIGHT * 0.95) headY = _v.y; }
    const headBox = new THREE.Box3(), chestBox = new THREE.Box3(), H = AVATAR_HEIGHT, neck = headY - 0.02;
    holder.traverse((m) => {
      if (!m.isMesh || !m.geometry?.attributes?.position) return;
      const pos = m.geometry.attributes.position, step = Math.max(1, Math.floor(pos.count / 4000));
      for (let i = 0; i < pos.count; i += step) {
        if (m.isSkinnedMesh) m.getVertexPosition(i, _v); else _v.fromBufferAttribute(pos, i);
        _v.applyMatrix4(m.matrixWorld).applyMatrix4(_m2);
        if (_v.y > headY) headBox.expandByPoint(_v);
        else if (_v.y > neck - 0.5 && Math.abs(_v.x) < 0.15) chestBox.expandByPoint(_v); // the middle of the body only: arms do not count
      }
    });
    const head = new THREE.Vector3(1, 1, 1), chest = new THREE.Vector3(1, 1, 1), hc = new THREE.Vector3(0, DIM.headY, 0);
    if (!headBox.isEmpty()) {
      headBox.getSize(_v); headBox.getCenter(hc);
      const w = clamp(Math.max(_v.x / 0.42, _v.z / 0.41) * 1.03, 0.45, 2.1);
      head.set(w, clamp((H + 0.03 - headY) / 0.455, 0.45, 1.7), w);
    }
    if (!chestBox.isEmpty()) { chestBox.getSize(_v); chestBox.getCenter(_v2); const k = clamp((_v.z / 0.25) * 1.05, 0.6, 2.9); chest.set(clamp(k, 0.85, 2.5), clamp((neck - H * 0.42) / 0.52, 0.8, 1.25), k); b.chest.position.z += clamp(_v2.z, -0.1, 0.1); }
    if (this._outfit.armor) b.cape1.position.z = CAPE_Z + 0.042;
    const chestY = neck - (1.235 - 0.95) * chest.y; // the collar ends just below the head
    b.chest.position.y += chestY - 0.95;
    // helmet: bottom edge at the chin, centered on the head
    b.chest.scale.copy(chest);
    b.head.scale.set(head.x / chest.x, head.y / chest.y, head.z / chest.z);
    b.head.position.set(hc.x / chest.x, (H + 0.03 - (1.735 - 1.25) * head.y - chestY) / chest.y, (hc.z - b.chest.position.z) / chest.z);
    rig.root.updateMatrixWorld(true);
    this._outfitRig = { rig, group, rest: b.head.matrixWorld.clone(), offset: null };
    if (this._headBone) { // remember the helmet relative to the head bone
      this._headBone.updateWorldMatrix(true, false);
      this._outfitRig.offset = new THREE.Matrix4().copy(this._headBone.matrixWorld).invert().multiply(b.head.matrixWorld);
      b.head.matrixAutoUpdate = false;
    }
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
    for (const m of [this._rig && this._skinMat, this._outfitMat]) {
      if (!m) continue;
      const c = m.userData.u.uPal.value[0];
      try { c.set(this.color); } catch { c.set('#4fa3ff'); }
    }
  }

  _placeTag() {
    let top = this._headTop;
    if (this._outfit?.helmet) top = Math.max(this._modelKind === 'skin' && this._skin.id !== 'devil' ? 1.7 * (this._skin.helm || 1) : top, this._outfit.plume ? 1.9 : 1.78);
    this._tagY = top + TAG_GAP;
    this.nameTag.position.set(0, this._tagY, 0);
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

  static clock = () => performance.now() / 1000; // arrival time of network positions (tests replace it)

  /** Remote players: a position from the network. extra (optional): { air: 0|1, pitch }. */
  setTarget(p, r, moving, extra) {
    toVec3(p, this._target);
    if (typeof r === 'number' && isFinite(r)) this._targetYaw = r;
    this._moving = !!moving;
    const now = Avatar.clock(), S = this._snaps;
    const jump = !this._hasTarget || (this._nSnap && Math.hypot(this._target.x - S[this._nSnap - 1].x, this._target.y - S[this._nSnap - 1].y, this._target.z - S[this._nSnap - 1].z) > TELEPORT_DIST);
    const air = extra && extra.air != null ? (extra.air ? 1 : 0) : -1, pitch = extra && isFinite(extra.pitch) ? +extra.pitch : 0;
    if (jump) {
      this._nSnap = 0;
      this.object3D.position.copy(this._target); this._yaw = this._targetYaw; this.object3D.rotation.y = this._yaw;
      this._lastPos.copy(this._target); this._lastYaw = this._yaw; this._vel.set(0, 0, 0); this._vy = 0;
    } else if (this._nSnap && now - S[this._nSnap - 1].t > 0.2) {
      // the player stood still for a while (no messages): start moving from there now, not from back then
      const l = S[this._nSnap - 1]; this._pushSnap(now - 0.067, l.x, l.y, l.z, l.r, l.air, l.pitch);
    }
    // messages arrive unevenly: space them by the average interval and drift slowly toward the real arrival time
    let at = now;
    if (this._nSnap > 1) {
      const last = S[this._nSnap - 1].t, gap = clamp(now - this._lastMsg, 0.02, 0.2);
      this._interval += (gap - this._interval) * 0.1;
      at = clamp(last + this._interval + (now - last - this._interval) * 0.15, last + 0.005, now + 0.06);
    }
    this._lastMsg = now;
    this._pushSnap(at, this._target.x, this._target.y, this._target.z, this._targetYaw, air, pitch);
    this._hasTarget = true;
  }

  _pushSnap(t, x, y, z, r, air, pitch) {
    const S = this._snaps;
    let s;
    if (this._nSnap === S.length) { s = S.shift(); S.push(s); } else s = S[this._nSnap++];
    s.t = t; s.x = x; s.y = y; s.z = z; s.r = r; s.air = air; s.pitch = pitch;
  }

  /** Local player: apply immediately. extra (optional): { air: boolean, pitch: radians }. */
  setPose(p, r, moving, extra) {
    toVec3(p, this.object3D.position);
    if (typeof r === 'number' && isFinite(r)) {
      this._yaw = r;
      this._targetYaw = r;
      this.object3D.rotation.y = r;
    }
    this._moving = !!moving;
    this._target.copy(this.object3D.position);
    if (extra) { this._airFlag = extra.air == null ? -1 : extra.air ? 1 : 0; if (isFinite(extra.pitch)) this._look.pitch = +extra.pitch; }
    // Only seed _lastPos on the first pose; re-seeding every frame would make the measured speed always 0.
    if (!this._posed) { this._lastPos.copy(this.object3D.position); this._lastYaw = this._yaw; this._plantL = this._plantR = this._yaw; this._posed = true; }
    this._hasTarget = false; // local avatars are not interpolated
    this._nSnap = 0;
  }

  setMouth(v) {
    v = +v;
    this._mouthTarget = isFinite(v) ? clamp(v, 0, 1) : 0;
  }

  setTalking(v) { this.setMouth(v); }

  setVisible(b) { this.object3D.visible = !!b; }

  /**
   * Hand anchor for attachments ('left' | 'right'), or null for models without one. At the palm; -y points away from
   * the wrist along the forearm, -z is forward while the arm hangs down. Asking for it also closes the fingers.
   */
  getHand(side) {
    side = side === 'left' ? 'left' : 'right';
    this._itemT[side] = this._time;
    return this._hands ? this._hands[side] : null;
  }

  // ---------------- animation requests ----------------

  /**
   * Minigame animations (visual only). One-shots: 'roll' {dir:[dx, dz], duration}, 'slash' {duration, style: right|left|
   * overhead|thrust|spin}, 'stab', 'reload', 'drink', 'cheer' {duration}, 'hit', 'recoil' {amount}.
   * Held until switched off: 'block' {on}, 'aim' {on, pitch}, 'downed' {on}, 'die' {on}.
   */
  playAnim(name, opts = {}) {
    opts = opts || {};
    if (name in this._on) {
      const on = !!opts.on;
      if (name === 'aim' && isFinite(opts.pitch)) this._aimPitch = clamp(+opts.pitch, -1.5, 1.5);
      if (on && !this._on[name]) { this.playEmote(null); if (name === 'die') { this._dieT = 0; this._acts = {}; } if (name === 'aim' && this._held.aim < 0.02) this._aimPitchS = this._aimPitch; }
      this._on[name] = on;
      return;
    }
    if (name === 'recoil') { this._recoil = Math.min(1.6, this._recoil + clamp(+opts.amount || 1, 0.1, 2) * 0.8); return; }
    const def = name === 'roll' ? { dur: 0.45 } : A.ACTIONS[name];
    if (!def) return;
    this.playEmote(null);
    if (name === 'hit') this._flash = 1;
    const dur = clamp(+opts.duration || def.dur, 0.1, 6);
    const style = name === 'slash' ? (A.SLASH_STYLES.includes(opts.style) ? opts.style : 'right') : undefined;
    this._acts[name] = { t0: this._time, dur, opts: { duration: dur, dir: Array.isArray(opts.dir) ? [+opts.dir[0] || 0, +opts.dir[1] || 0] : null, style, side: Math.random() < 0.5 ? -1 : 1 } };
  }

  /** Lobby emotes (ids in skins.js). null stops. They also stop by themselves when the player walks or jumps. */
  playEmote(id) {
    const e = emoteById(id);
    if (e && A.EMOTE_ANIM[id]) this._emote = { id, t: 0, dur: A.EMOTE_ANIM[id].dur, stop: false, fresh: 0.25 };
    else if (this._emote) this._emote.stop = true;
  }
  get emote() { return this._emote && !this._emote.stop ? this._emote.id : null; }

  /** Stop everything a minigame may have left behind. */
  resetAnims() {
    for (const k of Object.keys(this._on)) this._on[k] = false;
    this._acts = {}; this._recoil = 0;
  }

  // ---------------- per-frame ----------------

  update(dt, camera) {
    if (!(dt > 0)) dt = 0;
    dt = Math.min(dt, 0.1);
    this._time += dt;
    const o = this.object3D;
    if (this._hasTarget) this._interpolate(dt);
    this._measure(dt);
    this._compose(dt);
    if (this._rig) { this._applyRig(this._P); this._secondary(dt); } else this._applyCustom(this._P, dt);
    this._applyRoll();
    if (this._ghost) this._placeHands();
    this._face(dt);
    if (this._outfitAura && !this._aura) tickAura(performance.now() / 1000 % 1000);
    if (this._aura) { tickAura(performance.now() / 1000 % 1000); this._aura.scale.y = 1 - 0.62 * Math.max(this._held.downed, this._held.die, this._emote?.id === 'sit' ? this._emoteW * 0.55 : 0); }
    const drop = Math.min(0, this._P[A.HY] + 0.1);
    this.nameTag.position.y = this._tagY + drop;
    void camera; void o; // sprites face the camera by themselves
  }

  _interpolate(dt) {
    const o = this.object3D, S = this._snaps, n = this._nSnap;
    if (!n) return;
    const rt = Avatar.clock() - NET_DELAY, last = S[n - 1];
    let x, y, z, r, air = last.air, pitch = last.pitch;
    if (rt >= last.t || n === 1) {
      const p = n > 1 ? S[n - 2] : last, gap = last.t - p.t, ex = this._moving && gap > 0.01 && gap < 0.25 ? clamp((rt - last.t) / gap, 0, 0.8) : 0; // short extrapolation hides jitter
      x = last.x + (last.x - p.x) * ex; y = last.y; z = last.z + (last.z - p.z) * ex; r = last.r;
    } else {
      let i = n - 1; while (i > 0 && S[i - 1].t > rt) i--;
      const a = S[Math.max(0, i - 1)], b = S[i], f = b.t > a.t ? clamp((rt - a.t) / (b.t - a.t), 0, 1) : 1;
      x = lerp(a.x, b.x, f); y = lerp(a.y, b.y, f); z = lerp(a.z, b.z, f); r = lerpAngle(a.r, b.r, f); air = f > 0.5 ? b.air : a.air; pitch = lerp(a.pitch, b.pitch, f);
    }
    const k = damp(26, dt);
    _v.set(x, y, z);
    if (o.position.distanceTo(_v) > TELEPORT_DIST) o.position.copy(_v); else o.position.lerp(_v, k);
    this._yaw = lerpAngle(this._yaw, r, k); o.rotation.y = this._yaw;
    this._airFlag = air; this._look.pitch = pitch;
  }

  // speed, acceleration, turning and jumping, all from the movement itself
  _measure(dt) {
    if (dt <= 0) return;
    const o = this.object3D, dx = o.position.x - this._lastPos.x, dy = o.position.y - this._lastPos.y, dz = o.position.z - this._lastPos.z, yaw = o.rotation.y;
    this._lastPos.copy(o.position);
    const tele = Math.hypot(dx, dy, dz) > TELEPORT_DIST * 0.6 && Math.hypot(dx, dz) / dt > 40;
    const c = Math.cos(yaw), s = Math.sin(yaw), k = damp(this.isLocal ? 16 : 13, dt);
    const vf = tele ? 0 : (-s * dx - c * dz) / dt, vr = tele ? 0 : (c * dx - s * dz) / dt;
    this._vel.x += (vr - this._vel.x) * k; this._vel.z += (-vf - this._vel.z) * k;
    const vy = tele ? 0 : dy / dt, dvy = vy - this._vy;
    this._vy += dvy * damp(25, dt);
    const f = -this._vel.z, r = this._vel.x;
    this._accF += (clamp((f - this._lastF) / dt, -30, 30) - this._accF) * damp(9, dt); this._accR += (clamp((r - this._lastR) / dt, -30, 30) - this._accR) * damp(9, dt);
    this._lastF = f; this._lastR = r;
    this._yawRate += (clamp(wrap(yaw - this._lastYaw) / dt, -14, 14) - this._yawRate) * damp(12, dt);
    if (tele) { this._plantL = this._plantR = yaw; }
    this._lastYaw = yaw;
    // in the air? Use the flag when we have one, else guess: rising or falling much faster than any slope would explain
    const steep = Math.abs(this._vy) > 1.6 && Math.abs(this._vy) > Math.hypot(f, r) * 1.25;
    const raw = this._airFlag >= 0 ? this._airFlag === 1 : steep;
    this._airT = raw ? this._airT + dt : 0;
    const was = this._airborne;
    this._airborne = raw && (this._airT > 0.11 || this._vy > 2.2);
    if (this._airborne && !was && this._vy > 1) this._bounceV += 2.6;                             // stretch at take-off
    if (!this._airborne && was) this._bounceV -= clamp(-this._fallV * 0.62, 1.4, 6.5);              // squash at landing
    this._fallV = this._airborne ? Math.min(this._vy, this._fallV * 0.9) : 0;
    for (let i = 0; i < 2; i++) { this._bounceV += (-260 * this._bounce - 17 * this._bounceV) * dt * 0.5; this._bounce += this._bounceV * dt * 0.5; }
    this._bounce = clamp(this._bounce, -0.32, 0.3);
  }

  /** Blend layer fn over the current pose. wu / wl = weight for the upper body / hips and legs. */
  _layer(wu, wl) { A.mixPose(this._P, T, wu, wl); }

  _compose(dt) {
    const P = this._P, M = this._move, St = this._stand, time = this._time, on = this._on, held = this._held;
    const speed = Math.hypot(this._vel.x, this._vel.z), yaw = this.object3D.rotation.y;
    const itemR = time - this._itemT.right < 0.3, itemL = time - this._itemT.left < 0.3;
    for (const k in held) held[k] += ((on[k] ? 1 : 0) - held[k]) * damp(k === 'die' ? (on.die ? 30 : 7) : k === 'downed' ? 8 : 17, dt);
    const down = Math.max(held.downed, held.die);

    // ---- on the ground: stand, turn on the spot, walk
    const walking = speed > 0.3 && !this._airborne;
    this._moveW += ((walking ? 1 : 0) - this._moveW) * damp(walking ? 13 : 11, dt);
    const mw = smooth(0, 1, this._moveW);
    if (speed > 0.05) { const k = damp(18, dt), inv = 1 / speed; M.dx += (this._vel.x * inv - M.dx) * k; M.dz += (this._vel.z * inv - M.dz) * k; }
    M.speed = lerp(M.speed, Math.max(speed, 0.5), damp(20, dt));
    M.phase = (M.phase + A.cadence(M.speed, Math.abs(M.dx)) * dt * (this._airborne ? 0.35 : 1) * (walking || mw > 0.05 ? 1 : 0)) % 1;
    const dir = Math.atan2(M.dx, -M.dz), hip = Math.abs(dir) < 1.75 ? dir * 0.42 : -Math.sign(dir) * (Math.PI - Math.abs(dir)) * 0.42; // hips turn toward a strafe
    M.hipYaw += (-hip - M.hipYaw) * damp(9, dt);
    M.accF = this._accF; M.accR = this._accR; M.lean = clamp(this._yawRate * -this._vel.z * 0.012, -0.24, 0.24); M.heldR = itemR; M.heldL = itemL;
    this._turnSteps(dt, yaw, mw);
    St.t = time;
    A.stand(P, St);

    if (itemR) P[R + A.WX] = -0.32; // blades point at the ground ahead, not at people
    const free = mw < 0.05 && !this._airborne && down < 0.05 && !on.aim && !on.block && !this._emote;
    const act = this._acts;
    let busy = false; for (const k in act) { busy = true; void k; }
    this._idleT = free && !busy && Math.abs(this._yawRate) < 0.4 ? this._idleT + dt : 0;
    // idle prop (devil's trident, wizard's staff) after a while, never while a game put something in the hand
    const wantProp = this._skin?.prop && this._idleT > 6 && !itemR && !itemL && !this._outfit;
    this._propW += ((wantProp ? 1 : 0) - this._propW) * damp(wantProp ? 5 : 16, dt);
    if (this._idleT <= 0 && this._fidget) this._fidget.stop = true;
    if (this._idleT > this._nextFidget && !this._fidget && !itemR && !itemL && this._propW < 0.02 && !wantProp && this._talkW < 0.2) this._fidget = { def: A.FIDGETS[this._outfit?.helmet ? [0, 3, 4][Math.floor(Math.random() * 3)] : Math.floor(Math.random() * A.FIDGETS.length)], t: 0, w: 1, stop: false }; // no scratching through a helmet
    if (this._fidget) {
      const F = this._fidget; F.t += dt; if (F.stop) F.w -= dt * 6;
      if (F.t >= F.def.dur || F.w <= 0) { this._fidget = null; this._nextFidget = this._idleT + 3.5 + Math.random() * 7; }
      else { T.set(P); F.def.fn(T, F.t / F.def.dur); this._layer(clamp(F.w, 0, 1)); }
    }
    if (this._idleT <= 0) this._nextFidget = 3 + Math.random() * 6;
    if (this._propW > 0.01) { T.set(P); A.leanOnProp(T, time); this._layer(smooth(0, 0.7, this._propW)); }

    // talking with the hands
    this._talkW += ((this._mouthTarget > 0.06 ? 1 : 0) - this._talkW) * damp(this._mouthTarget > 0.06 ? 5 : 1.4, dt);
    if (this._talkW > 0.02) A.talkGesture(P, time, this._talkW * (itemR || itemL ? 0.25 : 0.8) * (1 - mw));

    if (mw > 0.001) { T.set(P); A.move(T, M); this._layer(mw); }
    this._airW += ((this._airborne ? 1 : 0) - this._airW) * damp(this._airborne ? 16 : 13, dt);
    if (this._airW > 0.004) { T.set(P); A.air(T, this._vy, this._airT, speed); this._layer(this._airW * (itemR || itemL ? 0.6 : 1), this._airW); }

    // ---- emotes
    const E = this._emote;
    let spin = 0;
    if (E) {
      E.t += dt; E.fresh -= dt;
      if ((speed > 0.6 && E.fresh < 0) || this._airborne || down > 0.1 || (E.dur && E.t > E.dur - 0.22)) E.stop = true;
      this._emoteW += ((E.stop ? 0 : 1) - this._emoteW) * damp(E.stop ? 11 : 9, dt);
      if (E.stop && this._emoteW < 0.02) { this._emote = null; this._emoteW = 0; }
      else { T.set(P); A.EMOTE_ANIM[E.id].fn(T, E.t); this._layer(this._emoteW, this._emoteW * (1 - mw)); spin += A.emoteSpin(E.id, E.t) * smooth(0.5, 1, this._emoteW); }
    }

    // ---- fighting
    const still = 1 - mw * 0.9 - 0.1 * mw;
    if (held.block > 0.01) { T.set(P); A.block(T, time); if (still > 0.01) A.brace(T, still); this._layer(held.block, held.block * still + 0.001); }
    this._recoil *= Math.exp(-10.5 * dt); if (this._recoil < 0.002) this._recoil = 0;
    if (held.aim > 0.01) {
      this._aimPitchS += (this._aimPitch - this._aimPitchS) * damp(22, dt);
      if (held.downed < 0.5) { T.set(P); A.aim(T, this._aimPitchS, this._recoil, P[A.HY] * 0.75); if (still > 0.01) A.brace(T, still * 0.8); this._layer(held.aim, held.aim * still); }
    }
    let actW = Math.max(held.block, held.aim, held.downed, held.die);
    for (const name in act) {
      if (name === 'roll') continue;
      const a = act[name], t = (time - a.t0) / a.dur, def = A.ACTIONS[name];
      if (t >= 1) { delete act[name]; continue; }
      T.set(P); def.fn(T, t, a.opts, itemL || held.block > 0.3);
      const w = def.env(t); this._layer(w, def.add ? w : w * def.legs * (name === 'slash' || name === 'stab' ? still : 1));
      if (def.spin) spin += def.spin(a.opts, t);
      if (!def.add) actW = Math.max(actW, w);
    }
    this._actW = actW;

    // ---- hurt and dead
    if (held.downed > 0.01 && held.die < 0.99) {
      this._crawl = (this._crawl + (speed > 0.15 ? Math.min(speed, 2) * 0.75 : 0) * dt) % 1; this._crawlW = lerp(this._crawlW, speed > 0.15 ? 1 : 0, damp(8, dt));
      T.set(P); A.downed(T, time, this._crawl, this._crawlW, on.aim);
      if (on.aim) A.hand(T, R, 0.13, 0.32 + Math.sin(this._aimPitchS) * 0.3, -0.62, 0, Math.sin(this._aimPitchS), -Math.cos(this._aimPitchS), -1, 0, 0, 1, -0.2, 0.3);
      this._layer(held.downed);
    }
    if (on.die) this._dieT += dt;
    if (held.die > 0.01) { T.set(P); A.die(T, this._dieT); this._layer(held.die); }
    const rl = act.roll;
    if (rl) { const t = (time - rl.t0) / rl.dur, w = smooth(0, 0.16, t) * (1 - smooth(0.8, 1, t)); T.set(P); A.tuck(T); this._layer(w); }
    this._spinYaw = spin;

    // ---- whole-body squash and stretch, and where the head looks
    P[A.SQ] += this._bounce * 0.75; P[A.HY] += Math.min(0, this._bounce) * 0.75 * (1 - down);
    this._lookAround(dt, (1 - down) * (E ? 0.25 : 1) * (rl ? 0 : 1), held.aim, mw);
  }

  // Feet stay planted while the body turns, then step after it one by one.
  _turnSteps(dt, yaw, mw) {
    const St = this._stand;
    let dl = wrap(this._plantL - yaw), dr = wrap(this._plantR - yaw);
    if (mw > 0.4 || this._airborne) { const k = damp(20, dt); this._plantL = yaw + dl * (1 - k); this._plantR = yaw + dr * (1 - k); this._stepT = -1; St.stepL = St.stepR = 0; St.yawL = dl * (1 - k); St.yawR = dr * (1 - k); return; }
    const big = Math.max(Math.abs(dl), Math.abs(dr));
    this._settle = Math.abs(this._yawRate) < 0.25 ? this._settle + dt : 0;
    if (this._stepT < 0 && (big > 0.62 || (this._settle > 0.22 && big > 0.13))) { this._stepT = 0; this._stepDir = (dl + dr) > 0 ? 1 : -1; }
    St.stepL = St.stepR = 0;
    if (this._stepT >= 0) {
      this._stepT += dt / (0.3 - 0.1 * clamp(Math.abs(this._yawRate) / 5, 0, 1));
      const t = this._stepT, a = clamp(t * 2, 0, 1), b = clamp(t * 2 - 1, 0, 1), lead = clamp(this._yawRate * 0.07, -0.4, 0.4); // step a bit ahead of a running turn
      const mv = (d, u) => d + (lead - d) * smooth(0, 1, u) * (u > 0 ? 1 : 0);
      if (this._stepDir > 0) { // turning right: the right foot leads
        dr = a < 1 ? mv(dr, a * 0.6) : dr; dl = b > 0 ? mv(dl, b * 0.6) : dl; St.stepR = Math.sin(Math.PI * a) * (a < 1 ? 1 : 0); St.stepL = Math.sin(Math.PI * b) * (b < 1 ? 1 : 0);
      } else { dl = a < 1 ? mv(dl, a * 0.6) : dl; dr = b > 0 ? mv(dr, b * 0.6) : dr; St.stepL = Math.sin(Math.PI * a) * (a < 1 ? 1 : 0); St.stepR = Math.sin(Math.PI * b) * (b < 1 ? 1 : 0); }
      if (t >= 1) this._stepT = -1;
    }
    dl = clamp(dl, -1.05, 1.05); dr = clamp(dr, -1.05, 1.05);
    if (dl - dr > 1.1) dl = dr + 1.1; if (dr - dl > 0.5) dr = dl + 0.5; // knees do not cross
    this._plantL = yaw + dl; this._plantR = yaw + dr; St.yawL = dl; St.yawR = dr;
  }

  // The head follows the camera pitch, turns, and whoever is talking nearby.
  _lookAround(dt, w, aimW, mw) {
    const K = this._look, P = this._P;
    K.next -= dt;
    if (K.next <= 0) {
      K.next = 0.25; K.at = null;
      if (mw < 0.3 && aimW < 0.1) {
        let best = 0.12; const p = this.object3D.position;
        for (const a of ALL) {
          if (a === this || a._mouthTarget < 0.05 && a._talkW < 0.45 || !a.object3D.visible && !a.isLocal) continue;
          const q = a.object3D.position, dx = q.x - p.x, dz = q.z - p.z, d = Math.hypot(dx, dz);
          if (d > 7 || d < 0.4 || Math.abs(q.y - p.y) > 4) continue;
          const rel = wrap(Math.atan2(-dx, -dz) - this.object3D.rotation.y), score = (1 - d / 8) * (0.4 + a._talkW) * (Math.abs(rel) < 1.7 ? 1 : 0);
          if (score > best) { best = score; K.at = a; }
        }
      }
    }
    let ty = 0, tp = clamp((K.pitch + 0.12) * 0.62, -0.5, 0.6);
    if (K.at) {
      const p = this.object3D.position, q = K.at.object3D.position, d = Math.max(0.5, Math.hypot(q.x - p.x, q.z - p.z));
      ty = clamp(wrap(Math.atan2(-(q.x - p.x), -(q.z - p.z)) - this.object3D.rotation.y), -1.25, 1.25); tp = clamp(Math.atan2(q.y - p.y, d), -0.5, 0.5);
    } else ty = clamp(this._yawRate * 0.09, -0.5, 0.5); // look into the turn
    const k = damp(K.at ? 6 : 9, dt);
    K.y += (ty - K.y) * k; K.p += (tp - K.p) * k;
    w *= 1 - aimW;
    P[A.NRY] += K.y * 0.72 * w; P[A.SRY] += K.y * 0.24 * w; P[A.NRX] += K.p * w;
  }

  // ---------------- pose -> bones ----------------

  _applyRig(P) {
    const sq = clamp(P[A.SQ], 0.72, 1.3), xz = 1 / Math.sqrt(sq);
    this.body.scale.set(xz, sq, xz);
    this.body.position.set(0, 0, 0); this.body.rotation.set(0, 0, 0);
    this._solve(P, this._rig.bones);
  }

  _solve(P, b) {
    b.hips.position.set(P[A.HX], DIM.hipY + P[A.HY], P[A.HZ]);
    b.hips.quaternion.setFromEuler(_e.set(P[A.HRX], P[A.HRY], P[A.HRZ], 'YXZ'));
    b.spine.quaternion.setFromEuler(_e.set(P[A.SRX] * 0.48, P[A.SRY] * 0.45, P[A.SRZ] * 0.5, 'YXZ'));
    b.chest.quaternion.setFromEuler(_e.set(P[A.SRX] * 0.52, P[A.SRY] * 0.55, P[A.SRZ] * 0.5, 'YXZ'));
    b.head.quaternion.setFromEuler(_e.set(clamp(P[A.NRX], -1, 0.9), clamp(P[A.NRY], -1.35, 1.35), clamp(P[A.NRZ], -0.6, 0.6), 'YXZ'));
    _qHips.copy(b.hips.quaternion); _pHips.copy(b.hips.position);
    _qSpine.copy(_qHips).multiply(b.spine.quaternion);
    _pChest.copy(b.spine.position).applyQuaternion(_qHips).add(_pHips).add(_v.copy(b.chest.position).applyQuaternion(_qSpine));
    _qChest.copy(_qSpine).multiply(b.chest.quaternion);
    this._leg(P, A.FL, -1, b.legL, b.shinL, b.footL); this._leg(P, A.FR, 1, b.legR, b.shinR, b.footR);
    this._arm(P, L, -1, b.armL, b.foreL, b.handL, b.fingL, 'left'); this._arm(P, R, 1, b.armR, b.foreR, b.handR, b.fingR, 'right');
  }

  _leg(P, o, s, leg, shin, ft) {
    // the foot rolls over the toes when the heel lifts, over the heel when the toes lift
    const pitch = P[o + 3];
    _qh.setFromEuler(_e.set(pitch, P[o + 4], 0, 'YXZ'));
    const cz = pitch < 0 ? -0.105 : 0.05;
    _v.set(0, -DIM.ankle, cz); _w.set(P[o], P[o + 1] + DIM.ankle, P[o + 2]);
    _v2.copy(_v).applyQuaternion(_q.setFromAxisAngle(_Y.set(0, 1, 0), P[o + 4])); _w.add(_v2).sub(_v.applyQuaternion(_qh));
    // hip joint and target in hips space
    _inv.copy(_qHips).invert();
    _w.sub(_pHips).applyQuaternion(_inv).sub(leg.position);
    _pole.set(s * P[A.SPL] * 0.9 - Math.sin(P[o + 4]) * 0.45, 0, -1);
    const bend = solveLimb(_w, DIM.thigh, DIM.shin, _pole, true, leg.quaternion);
    shin.quaternion.setFromAxisAngle(_X.set(1, 0, 0), -bend);
    ft.quaternion.copy(_q.copy(_qHips).multiply(leg.quaternion).multiply(shin.quaternion).invert()).multiply(_qh);
  }

  _arm(P, o, s, arm, fore, hd, fing, side) {
    const ik = clamp(P[o + A.IK], 0, 1);
    let bend = P[o + A.EL];
    arm.quaternion.setFromEuler(_e.set(P[o + A.AX], s * P[o + A.AT], s * P[o + A.AO], 'XYZ'));
    hd.quaternion.setFromEuler(_e.set(P[o + A.WX], 0, s * P[o + A.WZ]));
    if (ik > 0.001) {
      _qh.set(P[o + A.QX], P[o + A.QX + 1], P[o + A.QX + 2], P[o + A.QX + 3]).normalize();
      _w.set(0, DIM.palm, 0).applyQuaternion(_qh).add(_v.set(P[o + A.TX], P[o + A.TX + 1], P[o + A.TX + 2])); // wrist
      _inv.copy(_qChest).invert();
      _w.sub(_pChest).applyQuaternion(_inv).sub(arm.position);
      _pole.set(P[o + A.PX], P[o + A.PX + 1], P[o + A.PX + 2]).applyQuaternion(_inv);
      const bend2 = solveLimb(_w, DIM.upper, DIM.fore, _pole, false, _q2);
      if (ik > 0.999) arm.quaternion.copy(_q2); else arm.quaternion.slerp(_q2, ik);
      bend = lerp(bend, bend2, ik);
      fore.quaternion.setFromAxisAngle(_X.set(1, 0, 0), bend);
      _q.copy(_qChest).multiply(arm.quaternion).multiply(fore.quaternion).invert().multiply(_qh);
      if (ik > 0.999) hd.quaternion.copy(_q); else hd.quaternion.slerp(_q, ik);
    } else fore.quaternion.setFromAxisAngle(_X.set(1, 0, 0), bend);
    const grip = this._time - this._itemT[side] < 0.3 ? 1 : P[o + A.GR];
    fing.quaternion.setFromAxisAngle(_X.set(0, 0, 1), -s * grip * 1.75);
  }

  // Uploaded models have no known limbs: hips, spine and squash move the whole body; clips keep running.
  _applyCustom(P, dt) {
    const speed = Math.hypot(this._vel.x, this._vel.z), mw = this._moveW, clip = this._actions?.walk ? mw : 0, still = this._actions?.idle ? 0.3 : 1;
    if (this._mixer) {
      if (mw > 0.4 && this._actions.walk) this._playAction('walk'); else if (mw <= 0.4 && this._actions.idle) this._playAction('idle');
      if (this._actions.walk) this._actions.walk.timeScale = mw > 0.4 ? clamp(speed / 2, 0.7, 2.6) : 1;
      this._mixer.update(dt);
    }
    const lying = smooth(0.5, 1.2, Math.abs(P[A.HRX])), k = (1 - 0.75 * clip) * lerp(1, still, 1 - mw);
    const rx = lerp((P[A.HRX] + P[A.SRX] * 0.55) * k, P[A.HRX], lying), ry = (P[A.HRY] + P[A.SRY] * 0.6) * (1 - 0.7 * clip), rz = (P[A.HRZ] + P[A.SRZ] * 0.6) * k + Math.sin(this._move.phase * TAU) * 0.05 * mw * (1 - clip);
    const sit = this._emote?.id === 'sit' ? this._emoteW : 0;
    const sq = clamp(P[A.SQ], 0.72, 1.3) * (1 - 0.38 * sit), xz = 1 / Math.sqrt(sq), b = this.body;
    const hop = (1 - clip) * mw * Math.abs(Math.sin(this._move.phase * TAU)) * 0.055;
    const hy = lerp(clamp(P[A.HY] + 0.05, -0.06, 0.3) * k + hop, P[A.HY], lying);
    b.scale.set(xz, sq, xz);
    _q.setFromEuler(_e.set(rx, ry, rz, 'YXZ'));
    b.quaternion.copy(_q);
    b.position.set(P[A.HX], DIM.hipY + hy, P[A.HZ] * lying).sub(_v.set(0, DIM.hipY, 0).applyQuaternion(_q));
    if (sit > 0) b.position.y -= 0.02 * sit;
    const O = this._outfitRig;
    if (O) {
      this._springs(dt, O.rig.bones);
      if (O.offset) { // keep the helmet on the head bone
        O.rig.bones.chest.updateWorldMatrix(true, false); this._headBone.updateWorldMatrix(true, false);
        O.rig.bones.head.matrix.copy(O.rig.bones.chest.matrixWorld).invert().multiply(this._headBone.matrixWorld).multiply(O.offset);
        O.rig.bones.head.matrixWorldNeedsUpdate = true;
      }
    }
  }

  _applyRoll() {
    const rl = this._acts.roll, sp = this._spin, pv = this._pivot, inn = this._inner;
    sp.rotation.y = this._spinYaw || 0;
    if (!rl) { if (this._rolled) { pv.rotation.x = 0; pv.position.y = 0; inn.position.y = 0; inn.scale.set(1, 1, 1); this._rolled = false; } return; }
    const t = (this._time - rl.t0) / rl.dur;
    if (t >= 1) { delete this._acts.roll; this._applyRoll(); return; }
    this._rolled = true;
    const d = rl.opts.dir || [0, 0], yaw = this.object3D.rotation.y;
    const want = d[0] || d[1] ? Math.atan2(-d[0], -d[1]) : yaw, dy = wrap(want - yaw);
    sp.rotation.y = dy * Math.min(1, t / 0.12) * (t > 0.85 ? (1 - t) / 0.15 : 1);
    const u = clamp((t - 0.08) / 0.8, 0, 1), spin = u * u * (3 - 2 * u), tk = Math.sin(Math.PI * t) ** 0.7;
    const c = this._rig ? 0.74 : 0.55; // turn around the middle of the curled body, which rolls along the ground
    pv.position.y = lerp(c, this._rig ? 0.43 : 0.36, tk); pv.rotation.x = -TAU * spin; inn.position.y = -c;
    if (!this._rig) inn.scale.set(1, 1 - 0.38 * tk, 1 - 0.1 * tk);
  }

  // ---------------- things that swing: tail, wings, cape, plume, hat ----------------

  /** Damped spring: a[i] = angle, a[i + n] = velocity. */
  _spring(a, i, n, target, k, c, dt) {
    a[i + n] += ((target - a[i]) * k - a[i + n] * c) * dt; a[i] = clamp(a[i] + a[i + n] * dt, -2.4, 2.4);
    return a[i];
  }

  _springs(dt, b) { // cape, plume, visor: parts of the outfit
    const o = this._outfit;
    if (!o) return;
    dt = Math.min(dt, 0.034);
    const t = this._time, P = this._P, f = -this._vel.z, r = this._vel.x, vy = clamp(this._vy, -9, 9), yr = this._yawRate, sp = Math.hypot(f, r), chest = P[A.HRX] + P[A.SRX], wind = Math.sin(t * 7.3) * 0.05 * clamp(sp / 3, 0, 1.4) + Math.sin(t * 1.3) * 0.015;
    if (o.cape) {
      const back = 0.05 + Math.max(0, f) * 0.125 + Math.abs(r) * 0.035 - Math.min(0, vy) * 0.1 + Math.max(0, chest) * 0.3;
      const c = this._cape, one = Math.min(-0.015, -back + clamp(-chest, 0, 0.5) * 0.65);
      b.cape1.rotation.x = Math.min(-0.01, this._spring(c, 0, 3, clamp(one, -1.35, -0.015), 70, 9, dt));
      b.cape2.rotation.x = clamp(this._spring(c, 1, 3, clamp(-0.02 - back * 0.22 + wind, -0.7, 0.12), 55, 7, dt), -0.8, 0.3);
      b.cape3.rotation.x = clamp(this._spring(c, 2, 3, clamp(-0.02 - back * 0.12 + wind * 2.2, -0.7, 0.25), 45, 6, dt), -0.8, 0.45);
      const side = clamp(-r * 0.05 + yr * 0.035, -0.4, 0.4);
      b.cape1.rotation.z = this._spring(c, 6, 3, side, 60, 9, dt); b.cape2.rotation.z = this._spring(c, 7, 3, side * 0.7 + wind * 0.5, 50, 7, dt); b.cape3.rotation.z = this._spring(c, 8, 3, side * 0.8 - wind, 40, 6, dt);
    }
    if (o.helmet && o.plume) {
      const p = this._plume, d = -this._accF * 0.012 - vy * 0.035 + Math.sin(this._move.phase * TAU * 2) * 0.1 * this._moveW;
      b.plume1.rotation.x = this._spring(p, 0, 3, d * 0.6, 130, 11, dt); b.plume2.rotation.x = this._spring(p, 1, 3, d + wind, 90, 8, dt); b.plume3.rotation.x = this._spring(p, 2, 3, d * 1.3 + wind * 2, 60, 6, dt);
      b.plume2.rotation.y = this._spring(p, 6, 3, -yr * 0.05, 80, 8, dt); b.plume3.rotation.y = this._spring(p, 7, 3, -yr * 0.08, 60, 6, dt);
    }
    if (o.helmet === 'full') { // the visor opens while the player talks, so the mouth stays visible
      this._visorHold = this._mouthTarget > 0.05 ? 0.9 : this._visorHold - dt;
      this._visor += ((this._visorHold > 0 ? 1 : 0) - this._visor) * damp(this._visorHold > 0 ? 16 : 9, dt);
      b.visor.rotation.x = 1.32 * smooth(0, 1, this._visor);
    }
  }

  _secondary(dt0) {
    const b = this._rig.bones, sk = this._skin, t = this._time, P = this._P;
    this._springs(dt0, b);
    const dt = Math.min(dt0, 0.034), f = -this._vel.z, vy = clamp(this._vy, -9, 9), yr = this._yawRate, mw = this._moveW, down = Math.max(this._held.downed, this._held.die), roll = this._rolled ? 1 : 0;
    b.prop.scale.setScalar(Math.max(HIDDEN, smooth(0.25, 1, this._propW)));
    if (sk.tail) {
      // S-curve that sways when idle, streams out when running and whips after turns, jumps and hits
      const T = this._tail, run = clamp(f / 5, -0.4, 1), sit = this._emote?.id === 'sit' ? this._emoteW : 0, mood = this._emote && !sit ? 1.6 : 1 + this._talkW * 0.4;
      const w = lerp(1.7, 7.5, mw) * (this._emote && !sit ? 2.2 : 1), amp = lerp(0.2, 0.15, mw) * mood, flick = this._idleT > 0 && (t % 6.3) < 0.5 ? Math.sin((t % 6.3) / 0.5 * TAU) * 0.35 : 0;
      for (let i = 0; i < 6; i++) {
        const rx = lerp(TAILREST[i], TAILRUN[i], Math.max(0, run)) + vy * 0.045 * (i < 3 ? 1 : 0.6) + sit * TAILSIT[i] - down * (i ? 0 : 0.7), ry = Math.sin(t * w - i * 0.75) * amp * (0.55 + i * 0.2) - yr * 0.055 * (1 + i * 0.12) + flick * (i > 3 ? 1 : 0);
        const k = 150 - i * 16, c = 2 * 0.42 * Math.sqrt(k), bone = b[TAILS[i]];
        bone.rotation.x = this._spring(T, i, 6, clamp(rx, -1.3, 1.3), k, c, dt); bone.rotation.y = this._spring(T, 12 + i, 6, clamp(ry, -1.1, 1.1), k, c, dt);
      }
    }
    if (sk.wings) {
      const open = clamp(Math.max(P[A.WING], this._airW, this._emote ? 0.35 : 0) * (1 - roll), 0, 1);
      this._wing += (open - this._wing) * damp(open > this._wing ? 14 : 5, dt);
      const W = this._wing, rise = clamp(vy / 5, 0, 1), air = this._airW;
      this._wingPhase += dt * lerp(lerp(2.2, 9, mw), 20 + 6 * rise, air);
      const fl = (t + this._flutterOff) % 7.5, st = fl < 1.8 && this._idleT > 0 ? Math.sin(fl / 1.8 * Math.PI) ** 2 : 0; // now and then a slow, lazy stretch
      this._stretch += (st - this._stretch) * damp(9, dt);
      const amp = lerp(lerp(0.05, 0.1, mw), 0.5 * (0.35 + 0.65 * rise), air), fp = Math.sin(this._wingPhase) * amp, fp2 = Math.sin(this._wingPhase - 0.9) * amp * 0.8;
      // at rest the wings stay half open behind the shoulders: folded flat they would point straight at the camera and vanish
      const feather = sk.wings === 'feather', fold = (feather ? 0.62 : 0.5) - 0.24 * this._stretch, tip = (feather ? 0.3 : 0.24) - 0.16 * this._stretch;
      for (let i = 0; i < 2; i++) {
        const s = i ? 1 : -1, a = i ? b.wingR : b.wingL, c = i ? b.wingR2 : b.wingL2;
        a.rotation.set(0.05 + 0.1 * (1 - W), -s * lerp(fold, 0.12, W), s * (fp + lerp(-0.12, 0.12, W) - vy * 0.012 * air), 'YXZ');
        c.rotation.set(0, -s * lerp(tip, 0.04, W) - s * fp * 0.3, s * (fp2 + lerp(-0.25, 0.1, W)), 'YXZ');
      }
    }
    // hat tip, antennas, halo of the beanie: wobble after every move
    const h = this._hat, drive = clamp(this._accF * 0.018 + vy * 0.03 - this._bounceV * 0.02, -0.6, 0.6) + Math.sin(this._move.phase * TAU * 2) * 0.1 * mw, side = clamp(this._accR * -0.016 + yr * 0.035, -0.5, 0.5);
    b.hatTip.rotation.x = this._spring(h, 0, 2, -drive * -0.6, 140, 8, dt); b.hatTip2.rotation.x = this._spring(h, 1, 2, drive * 1.2 + (sk.hat ? -0.35 + Math.sin(t * 1.1) * 0.05 : 0), 80, 6, dt);
    b.hatTip.rotation.z = this._spring(h, 4, 2, side, 140, 8, dt); b.hatTip2.rotation.z = this._spring(h, 5, 2, side * 1.5 + (sk.hat ? 0.18 : 0), 80, 6, dt);
  }

  // ---------------- face ----------------

  _face(dt) {
    // open fast, close a bit slower
    const mk = this._mouthTarget > this._mouth ? 28 : 14;
    this._mouth += (this._mouthTarget - this._mouth) * damp(mk, dt);
    if (this._mouth < 0.002) this._mouth = 0;
    const P = this._P, talk = this._mouth;
    if (this._rig) {
      const b = this._rig.bones, j = this._skin.jaw;
      const v = clamp(Math.max(talk > 0 ? talk ** 0.8 * (0.94 + 0.06 * Math.sin(this._time * 31)) : 0, clamp(P[A.JAW], 0, 1) * 0.9), 0, 1);
      b.jaw.rotation.x = (j ? j.rot : -0.5) * v; b.jaw.position.set(0, DIM.headY - 1.25 + (j ? j.y : 0) * v, (j ? j.z : -0.03) * v);
      this._blinkTimer -= dt;
      if (this._blinkTimer <= 0) { this._blink = 0.15; this._blinkTimer = Math.random() < 0.15 ? 0.25 : 2 + Math.random() * 4; }
      let e = clamp(P[A.EYE], 0.06, 1.1);
      if (this._blink > 0) { this._blink -= dt; e *= 0.08 + 0.92 * Math.abs((clamp(this._blink, 0, 0.15) / 0.15) * 2 - 1); }
      b.eyeL.scale.y = b.eyeR.scale.y = Math.max(0.06, e);
      b.brows.position.y = 0.3 + P[A.BROW] * 0.014 + talk * 0.012;
      if (this._skinMat) {
        this._flash = Math.max(0, this._flash - dt * 6);
        this._skinMat.userData.u.uFlash.value.w = this._flash * 0.55; if (this._outfitMat) this._outfitMat.userData.u.uFlash.value.w = this._flash * 0.4;
      }
    } else if (this._mouthApply) this._mouthApply(talk);

    // talking indicator with hysteresis
    const talking = this._talking ? this._mouthTarget > 0.03 : this._mouthTarget > 0.08;
    if (talking !== this._talking) {
      this._talking = talking;
      this._renderTag();
    }
  }

  dispose() {
    this._disposed = true;
    ALL.delete(this);
    this._modelToken++;
    this._clearModel();
    if (this.object3D.parent) this.object3D.parent.remove(this.object3D);
    this._tagTexture.dispose();
    this._tagMaterial.dispose();
  }
}
const CAPE_Z = 0.13; // where the cape hangs, see avatar-body.js
const TAILS = ['tail1', 'tail2', 'tail3', 'tail4', 'tail5', 'tail6'];
const TAILREST = [0.95, 0.3, -0.2, -0.55, -0.65, -0.5], TAILRUN = [0.35, 0.05, -0.12, -0.15, -0.12, -0.1], TAILSIT = [-0.75, -0.3, 0.1, 0.2, 0.2, 0.1];
