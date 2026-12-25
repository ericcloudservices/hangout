// Hangout — the world: sky, sun, fog, shadows, the default map (lobby.js), uploaded maps and collision queries.
import * as THREE from 'three';
import { loadGLTF } from './assets.js';
import { Lobby, SPAWN } from './lobby.js';
import { IS_MOBILE, U, makeNoise } from './lobbykit.js';

// How the lobby looks: dusk, a low warm sun behind the player's left shoulder, a big moon in the north.
// Minigames override any part of this with world.setEnvironment({ sky, glow, stars, fog, sun, ambient, exposure }).
const LOBBY_ENV = {
  sky: ['#2a2a72', '#ff9f86', '#b06a9c'], mid: '#9a5fae', glow: '#ffc27a', stars: 0.85, moon: 1, clouds: 1,
  fog: ['#d98f9e', 70, 430],
  sun: { color: '#ffc793', intensity: 2.75, dir: [-0.62, 0.55, 0.60] },
  ambient: { sky: '#b3b2ff', ground: '#b98a86', intensity: 1.45 },
  exposure: 1,
};
const MOON_DIR = new THREE.Vector3(0.31, 0.27, -0.93).normalize();
const SHADOW_R = 34;                                      // half the side of the shadow square around the player

// ---------- reusable query objects (no per-call allocations) ----------
const _ray = new THREE.Raycaster();
_ray.firstHitOnly = true; // honored by three-mesh-bvh if ever added; harmless otherwise
_ray.layers.enableAll();  // layer 1 = colliders that only stop players (the camera looks past them)
const _hits = [];
const _origin = new THREE.Vector3();
const _down = new THREE.Vector3(0, -1, 0);
const _n = new THREE.Vector3();
const _nm = new THREE.Matrix3();
const _v = new THREE.Vector3(), _size = new THREE.Vector2();

function worldNormal(hit, out) {
  if (!hit.face) return out.set(0, 1, 0);
  _nm.getNormalMatrix(hit.object.matrixWorld);
  return out.copy(hit.face.normal).applyMatrix3(_nm).normalize();
}

export class World {
  constructor(scene) {
    this.scene = scene;
    this.collisionMeshes = [];
    this.mapUrl = null;
    this.mapGroup = null;
    this.lobby = null;        // the default map; built once and kept while an uploaded map is shown
    this._spawns = [];
    this._mapIsGLTF = false;
    this._loadToken = 0;
    this._env = null;         // a minigame's look, or null
    this._focus = null;       // where the local player is
    this._away = false;       // the player has gone up to a minigame's own world

    this._setupEnvironment();
    // Build the default map synchronously so collisions work before loadMap() is awaited.
    this._showDefaultMap();
  }

  // ---------------- environment ----------------

  _setupEnvironment() {
    const scene = this.scene;
    if (!U.uNoise.value) U.uNoise.value = makeNoise();
    scene.background = new THREE.Color();
    scene.fog = new THREE.Fog(new THREE.Color(), 45, 170);

    const env = new THREE.Group();
    env.name = 'Environment';

    const hemi = this.hemi = new THREE.HemisphereLight(0xffffff, 0xffffff, 1);
    const sun = this.sun = new THREE.DirectionalLight(0xffffff, 1);
    sun.castShadow = true;
    const sm = IS_MOBILE ? 1024 : 2048;
    sun.shadow.mapSize.set(sm, sm);
    const c = sun.shadow.camera;
    c.left = c.bottom = -SHADOW_R; c.right = c.top = SHADOW_R;
    c.near = 1; c.far = 170;
    c.updateProjectionMatrix();
    sun.shadow.bias = -0.0005;
    sun.shadow.normalBias = 0.05;
    sun.shadow.radius = 2.2;
    env.add(hemi, sun, sun.target);
    this._sunDir = new THREE.Vector3(0, 1, 0);

    // Sky: always centered on the camera and drawn at the far plane (independent of camera.far).
    const sky = this.sky = new THREE.Mesh(new THREE.SphereGeometry(1, 32, 20), skyMaterial());
    sky.name = 'Sky';
    sky.frustumCulled = false;
    sky.renderOrder = -1000;
    sky.onBeforeRender = (renderer) => { this._renderer = renderer; U.uH.value = renderer.getDrawingBufferSize(_size).y; };
    env.add(sky);

    scene.add(env);
    this.environment = env;
    this._applyEnv();
  }

  /**
   * A minigame's sky and light, or null for the lobby's own look. Every part is optional:
   * { sky:[top, horizon, bottom], glow, stars:0..1, fog:[color, near, far], sun:{color, intensity, dir}, ambient:{sky, ground, intensity}, exposure }
   * While a game's look is on, the lobby map is not drawn or animated (its collision stays), unless the
   * player is still down in the lobby (games that are played on the plaza keep it).
   */
  setEnvironment(spec) {
    this._env = spec || null;
    this._away = false;
    this._applyEnv();
    this._syncLobby();
  }

  _applyEnv() {
    const e = this._env, d = LOBBY_ENV, k = Math.max(0.05, e?.exposure ?? 1);
    const sky = e?.sky || d.sky, fog = e?.fog || (e?.sky ? [e.sky[1], 45, 170] : d.fog), sun = { ...d.sun, ...(e?.sun || {}) }, amb = { ...d.ambient, ...(e?.ambient || {}) };
    const u = this.sky.material.uniforms, own = !e?.sky;
    u.top.value.set(sky[0]); u.horizon.value.set(sky[1]); u.bottom.value.set(sky[2]);
    if (own) u.mid.value.set(d.mid); else u.mid.value.copy(u.horizon.value).lerp(u.top.value, 0.55);
    u.glow.value.set(e?.glow || (own ? d.glow : e.sun?.color || '#ffebbf'));
    u.stars.value = e ? e.stars ?? 0 : d.stars;
    u.moon.value = own ? d.moon : 0;
    u.clouds.value = own ? d.clouds : 0.35;
    u.gain.value = k;
    this._sunDir.fromArray(sun.dir).normalize();
    if (!Number.isFinite(this._sunDir.x) || this._sunDir.lengthSq() < 0.5) this._sunDir.set(0, 1, 0);
    u.sunDir.value.copy(this._sunDir);
    this.sun.color.set(sun.color); this.sun.intensity = sun.intensity * k;
    this.hemi.color.set(amb.sky); this.hemi.groundColor.set(amb.ground); this.hemi.intensity = amb.intensity * k;
    this.scene.background.set(sky[1]);
    this.scene.fog.color.set(fog[0]); this.scene.fog.near = fog[1]; this.scene.fog.far = Math.max(fog[2], fog[1] + 1);
    if (!e) {
      U.uSunDir.value.copy(this._sunDir); U.uMoonDir.value.copy(MOON_DIR); U.uSunCol.value.set(sun.color);
      U.uSkyTop.value.set(d.mid); U.uSkyHor.value.set(sky[1]);
    }
    this.focus(...(this._focus || [0, 0, 0]));
  }

  /** Keep the sun's shadows around this point (call with the player's position every frame). */
  focus(x, y, z) {
    if (!Number.isFinite(x + y + z)) return;
    const f = this._focus || (this._focus = [0, 0, 0]); f[0] = x; f[1] = y; f[2] = z;
    // Move in whole shadow pixels, or shadow edges would crawl while walking.
    const sun = this.sun, cam = sun.shadow.camera, step = (SHADOW_R * 2) / sun.shadow.mapSize.x * 8;
    _v.set(Math.round(x / step) * step, Math.round(y / step) * step, Math.round(z / step) * step);
    if (!sun.target.position.equals(_v) || this._lastDir !== this._sunDir.x + this._sunDir.y * 7) {
      this._lastDir = this._sunDir.x + this._sunDir.y * 7;
      sun.target.position.copy(_v);
      sun.position.copy(_v).addScaledVector(this._sunDir, (cam.far - cam.near) * 0.55);
      sun.target.updateMatrixWorld(); sun.updateMatrixWorld();
    }
    if (this._env && !this._away && y > 50) { this._away = true; this._syncLobby(); }
  }

  /** Draw the lobby map or not. */
  _syncLobby() {
    if (!this.lobby) return;
    const inLobby = !this._env || (this._focus && this._focus[1] < 50 && !this._away);
    this.lobby.group.visible = !this._mapIsGLTF && !!inLobby;
  }

  /** Once per frame: animate the map and let it react to players ([{ p:[x,y,z] }, ...]). */
  update(dt, camera, players = []) {
    this.time = (this.time || 0) + dt;
    this.sky.material.uniforms.time.value = this.time;
    if (IS_MOBILE) { const s = this.sun.shadow; s.autoUpdate = false; if ((this._frame = (this._frame || 0) + 1) & 1) s.needsUpdate = true; }   // phones: shadows at half the frame rate
    if (this.lobby?.group.visible) this.lobby.update(dt, camera, players);
  }

  // ---------------- lobby extras (all safe to call at any time) ----------------

  _inLobby() { return !this._mapIsGLTF && this.lobby?.group.visible; }

  /** Upward speed (m/s) if a player standing at p = {x, y, z} is on a launch pad, else 0. */
  boostAt(p) {
    if (!this._inLobby()) return 0;
    for (const b of this.lobby.boosts) if (Math.abs(p.y - b.y) < 0.45 && (p.x - b.x) ** 2 + (p.z - b.z) ** 2 < b.r * b.r) return b.v;
    return 0;
  }

  /** The minigame gate a player at p = {x, y, z} stands in: { id: folder in minigames/, title } or null. */
  portalAt(p) {
    if (!this._inLobby()) return null;
    for (const g of this.lobby.portals) if (Math.abs(p.y - g.p[1]) < 2 && (p.x - g.p[0]) ** 2 + (p.z - g.p[2]) ** 2 < g.r * g.r) return g;
    return null;
  }

  /**
   * Slow film-like camera for the join screen. t = seconds since the page opened (any speed is fine).
   * It glides in over the island and then sways in front of the plaza. The subject sits right of center on wide
   * screens (the join card is on the left) and in the upper half on tall ones (the card is at the bottom).
   */
  getIntroCamera(t) {
    const k = 1 - Math.pow(1 - Math.min(1, Math.max(0, t) / 11), 3), mix = (a, b) => a + (b - a) * k;
    const s = Math.sin(t * 0.052 - 0.5), c = Math.sin(t * 0.037 + 0.4), aspect = typeof innerWidth === 'number' && innerHeight ? innerWidth / innerHeight : 1.6;
    const wide = Math.min(1, Math.max(0, (aspect - 0.8) / 0.7)), tall = 1 - wide, back = tall * 6;
    const p = [mix(-19, -1.6 + s * 4.6), mix(17, 5.1 + c * 1.3 + tall * 2.2), mix(37, 20.6 + c * 1.6 + back)];
    return { p, look: [mix(-2, 1.6 + s * 1.2) - wide * 11, mix(2, 6.3) - tall * 9.5, -20] };
  }

  // ---------------- maps ----------------

  async loadMap(url) {
    const token = ++this._loadToken;
    if (!url) {
      this._showDefaultMap();
      return;
    }
    let loaded;
    try {
      loaded = await loadGLTF(url, { cache: false }); // maps are big: load fresh, own and free everything
    } catch (err) {
      if (token === this._loadToken) this._showDefaultMap();
      throw err;
    }
    if (token !== this._loadToken) { disposeTree(loaded.scene); return; } // a newer loadMap won
    this._clearMap();
    const root = loaded.scene;
    root.name = 'Map';
    this.scene.add(root);
    root.updateMatrixWorld(true);
    this.mapGroup = root;
    this.mapUrl = url;
    this._mapIsGLTF = true;
    this._indexMap(root);
    this._syncLobby();
  }

  _indexMap(root) {
    const spawns = [];
    const colliderMeshes = new Set();
    const noCollide = new Set();
    const hide = [];

    const markAll = (o, set) => o.traverse((c) => { if (c.isMesh) set.add(c); });
    root.traverse((o) => {
      if (o === root) return;
      const name = o.name || '';
      if (/^spawn/i.test(name)) {
        spawns.push(o.getWorldPosition(new THREE.Vector3()));
        hide.push(o);
        markAll(o, noCollide);
      } else if (/^collider/i.test(name)) {
        markAll(o, colliderMeshes);
        hide.push(o);
      } else if (/^nocollide|^nocol/i.test(name)) {
        markAll(o, noCollide);
      }
    });

    const meshes = [];
    root.traverse((o) => {
      if (!o.isMesh || o.isSkinnedMesh || noCollide.has(o)) return;
      if (colliderMeshes.has(o)) {
        // Invisible colliders: make them hittable from both sides.
        for (const m of Array.isArray(o.material) ? o.material : [o.material]) if (m) m.side = THREE.DoubleSide;
        meshes.push(o);
        return;
      }
      // effectively visible?
      for (let p = o; p; p = p.parent) { if (!p.visible) return; if (p === root) break; }
      if (o.isMesh) { o.castShadow = true; o.receiveShadow = true; }
      meshes.push(o);
    });
    for (const o of hide) o.visible = false;

    this.collisionMeshes = meshes;
    this._spawns = spawns;
  }

  _clearMap() {
    if (this.mapGroup) {
      this.scene.remove(this.mapGroup);
      if (this._mapIsGLTF) disposeTree(this.mapGroup);
    }
    this.mapGroup = null;
    this.mapUrl = null;
    this._mapIsGLTF = false;
    this.collisionMeshes = [];
    this._spawns = [];
  }

  _showDefaultMap() {
    if (this.lobby && this.mapGroup === this.lobby.group) return;   // already there
    this._clearMap();
    if (!this.lobby) this.lobby = new Lobby();
    this.scene.add(this.lobby.group);
    this.mapGroup = this.lobby.group;
    this.collisionMeshes = [...this.lobby.colliders];
    this._spawns = [new THREE.Vector3(...SPAWN)];
    this._syncLobby();
  }

  // ---------------- queries ----------------

  getSpawnPoint() {
    const base = this._spawns.length
      ? this._spawns[Math.floor(Math.random() * this._spawns.length)]
      : new THREE.Vector3(...SPAWN);
    const a = Math.random() * Math.PI * 2;
    const r = Math.random() * 1.5;
    const p = new THREE.Vector3(base.x + Math.cos(a) * r, base.y, base.z + Math.sin(a) * r);
    const g = this.getGroundHeight(p.x, p.z, base.y + 2);
    if (g !== null && Math.abs(g - base.y) < 2) p.y = g;
    else p.set(base.x, base.y, base.z);
    return p;
  }

  /** Raycast down from (x, fromY, z); the first up-facing surface's y, or null. */
  getGroundHeight(x, z, fromY = 50) {
    const meshes = this.collisionMeshes;
    if (!meshes.length) return null;
    _origin.set(x, fromY, z);
    _ray.set(_origin, _down);
    _ray.near = 0;
    _ray.far = Infinity;
    _hits.length = 0;
    _ray.intersectObjects(meshes, false, _hits);
    for (let i = 0; i < _hits.length; i++) {
      if (worldNormal(_hits[i], _n).y > 0.3) {
        const y = _hits[i].point.y;
        _hits.length = 0;
        return y;
      }
    }
    _hits.length = 0;
    return null;
  }

  /**
   * Horizontal obstacle test. Returns the distance to the first wall-like surface along `dir`
   * within maxDist, or null. Walkable slopes (normal.y > 0.7, < ~45°) are ignored so ramps don't block.
   */
  raycastHorizontal(origin, dir, maxDist) {
    const meshes = this.collisionMeshes;
    if (!meshes.length || !(maxDist > 0)) return null;
    _ray.set(origin, dir);
    _ray.near = 0;
    _ray.far = maxDist;
    _hits.length = 0;
    _ray.intersectObjects(meshes, false, _hits);
    let result = null;
    for (let i = 0; i < _hits.length; i++) {
      if (Math.abs(worldNormal(_hits[i], _n).y) <= 0.7) { result = _hits[i].distance; break; }
    }
    _hits.length = 0;
    _ray.far = Infinity;
    return result;
  }
}

// ---------------- helpers ----------------

/** Gradient sky with sun halo, stars, a large moon and thin evening clouds. */
function skyMaterial() {
  const C = () => ({ value: new THREE.Color() }), N = (v = 0) => ({ value: v });
  return new THREE.ShaderMaterial({
    uniforms: { top: C(), mid: C(), horizon: C(), bottom: C(), glow: C(), stars: N(), moon: N(), clouds: N(), gain: N(1), time: N(), sunDir: { value: new THREE.Vector3(0, 1, 0) }, moonDir: { value: MOON_DIR }, uNoise: U.uNoise },
    vertexShader: /* glsl */`
      varying vec3 vDir;
      void main() {
        vDir = position;
        vec4 p = projectionMatrix * vec4(mat3(viewMatrix) * position, 1.0);
        gl_Position = p.xyww;
      }`,
    fragmentShader: /* glsl */`
      uniform vec3 top, mid, horizon, bottom, glow, sunDir, moonDir; uniform float stars, moon, clouds, gain, time; uniform sampler2D uNoise;
      varying vec3 vDir;
      float h21(vec2 p) { p = fract(p * vec2(123.34, 456.21)); p += dot(p, p + 45.32); return fract(p.x * p.y); }
      void main() {
        vec3 d = normalize(vDir);
        float y = max(d.y, 0.0), s = max(dot(d, sunDir), 0.0);
        vec3 col = d.y > 0.0 ? mix(mix(horizon, mid, smoothstep(0.0, 0.34, y)), top, smoothstep(0.16, 0.85, y)) : mix(horizon, bottom, pow(-d.y, 0.5));
        col += glow * (pow(s, 900.0) * 2.0 + pow(s, 60.0) * 0.22 + pow(s, 7.0) * 0.17);
        if (d.y > 0.0) {
          // thin streaks of cloud, brighter toward the sun
          vec2 q = d.xz / (d.y + 0.16);
          float c = texture2D(uNoise, q * vec2(0.045, 0.085) + time * 0.0007).r * 0.6 + texture2D(uNoise, q * vec2(0.13, 0.24) - time * 0.0009).g * 0.4;
          float cl = smoothstep(0.50, 0.80, c) * smoothstep(0.02, 0.20, d.y) * clouds;
          vec3 cc = mix(mix(mid, horizon, 0.65) + 0.06, glow, 0.25 + 0.6 * pow(s, 3.0));
          // stars on a grid in direction space, twinkling
          vec3 a = abs(d); vec2 g = (a.y > a.x && a.y > a.z ? d.xz / a.y : a.x > a.z ? d.yz / a.x + 3.0 : d.xy / a.z + 7.0) * 46.0;
          vec2 id = floor(g), f = fract(g) - 0.5; float r = h21(id);
          vec2 off = (vec2(h21(id + 3.1), h21(id + 7.7)) - 0.5) * 0.7;
          float tw = 0.65 + 0.35 * sin(time * (1.0 + r * 3.0) + r * 80.0), sz = 0.035 + 0.075 * pow(h21(id + 1.7), 6.0);
          float st = step(0.60, r) * smoothstep(sz, sz * 0.25, length(f - off)) * tw * smoothstep(0.10, 0.55, d.y) * (1.0 - cl);
          col += vec3(1.0, 0.95, 0.88) * st * stars;
          if (moon > 0.0) {
            float m = dot(d, moonDir), R = 0.99640;
            col += vec3(0.95, 0.74, 0.72) * (pow(max(m, 0.0), 220.0) * 0.40 + pow(max(m, 0.0), 26.0) * 0.16) * moon;
            if (m > R - 0.0006) {
              vec3 u = normalize(cross(vec3(0.0, 1.0, 0.0), moonDir)), v = cross(moonDir, u); vec2 p = vec2(dot(d, u), dot(d, v)) / sqrt(1.0 - R * R);
              float rr = dot(p, p), seas = smoothstep(0.44, 0.66, texture2D(uNoise, p * 0.12 + 0.37).r * 0.75 + texture2D(uNoise, p * 0.10 + 0.6).g * 0.25);
              vec3 mc = mix(vec3(1.0, 0.90, 0.74), vec3(0.86, 0.58, 0.62), seas * 0.75);
              mc *= 0.78 + 0.22 * sqrt(max(0.0, 1.0 - rr)) + p.x * -0.08;
              col = mix(col, mc, smoothstep(R - 0.0002, R + 0.0001, m) * moon);
            }
          }
          col = mix(col, cc, cl * 0.62);
        }
        gl_FragColor = vec4(col * gain, 1.0);
        #include <tonemapping_fragment>
        #include <colorspace_fragment>
      }`,
    side: THREE.BackSide, depthWrite: false, fog: false,
  });
}

function disposeTree(root) {
  const seenTex = new Set();
  root.traverse((o) => {
    if (o.geometry) o.geometry.dispose();
    const mats = o.material ? (Array.isArray(o.material) ? o.material : [o.material]) : [];
    for (const m of mats) {
      for (const k of Object.keys(m)) {
        const v = m[k];
        if (v && v.isTexture && !seenTex.has(v)) { seenTex.add(v); v.dispose(); }
      }
      m.dispose();
    }
  });
}
