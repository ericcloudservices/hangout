// HangoutVR — the world: lights, sky, fog, the default plaza map, uploaded maps and collision queries.
import * as THREE from 'three';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import { loadGLTF } from './assets.js';

const IS_MOBILE = typeof navigator !== 'undefined' && /Mobi|Android|iPhone|iPad|iPod/i.test(navigator.userAgent || '');

const SKY_TOP = new THREE.Color('#3a8ce0');
const SKY_HORIZON = new THREE.Color('#cfe6fb');
const SKY_BOTTOM = new THREE.Color('#e6eef3');

// ---------- reusable query objects (no per-call allocations) ----------
const _ray = new THREE.Raycaster();
_ray.firstHitOnly = true; // honored by three-mesh-bvh if ever added; harmless otherwise
const _hits = [];
const _origin = new THREE.Vector3();
const _down = new THREE.Vector3(0, -1, 0);
const _n = new THREE.Vector3();
const _nm = new THREE.Matrix3();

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
    this._spawns = [];
    this._owned = null; // { geometries, materials, textures } for the default map
    this._mapIsGLTF = false;
    this._loadToken = 0;

    this._setupEnvironment();
    // Build the default map synchronously so collisions work before loadMap() is awaited.
    this._buildDefaultMap();
  }

  // ---------------- environment ----------------

  _setupEnvironment() {
    const scene = this.scene;
    scene.background = SKY_HORIZON.clone();
    scene.fog = new THREE.Fog(SKY_HORIZON.clone(), 45, 170);

    const env = new THREE.Group();
    env.name = 'Environment';

    const hemi = new THREE.HemisphereLight(0xdcefff, 0x7a6a55, 1.25);
    env.add(hemi);

    const sun = new THREE.DirectionalLight(0xfff2dc, 2.4);
    sun.position.set(22, 40, 14);
    sun.target.position.set(0, 0, 0);
    sun.castShadow = true;
    const sm = IS_MOBILE ? 1024 : 2048;
    sun.shadow.mapSize.set(sm, sm);
    const c = sun.shadow.camera;
    c.left = -32; c.right = 32; c.top = 32; c.bottom = -32;
    c.near = 1; c.far = 120;
    c.updateProjectionMatrix();
    sun.shadow.bias = -0.0004;
    sun.shadow.normalBias = 0.03;
    env.add(sun, sun.target);
    this.sun = sun;
    this.hemi = hemi;

    // Gradient sky: always centered on the camera and drawn at the far plane (independent of camera.far).
    const sunDir = sun.position.clone().normalize();
    const skyMat = new THREE.ShaderMaterial({
      uniforms: {
        top: { value: SKY_TOP },
        horizon: { value: SKY_HORIZON },
        bottom: { value: SKY_BOTTOM },
        sunDir: { value: sunDir },
      },
      vertexShader: /* glsl */`
        varying vec3 vDir;
        void main() {
          vDir = position;
          vec4 p = projectionMatrix * vec4(mat3(viewMatrix) * position, 1.0);
          gl_Position = p.xyww;
        }`,
      fragmentShader: /* glsl */`
        uniform vec3 top; uniform vec3 horizon; uniform vec3 bottom; uniform vec3 sunDir;
        varying vec3 vDir;
        void main() {
          vec3 d = normalize(vDir);
          vec3 col = d.y > 0.0 ? mix(horizon, top, pow(d.y, 0.42)) : mix(horizon, bottom, pow(-d.y, 0.5));
          float s = max(dot(d, normalize(sunDir)), 0.0);
          col += vec3(1.0, 0.92, 0.75) * (pow(s, 600.0) * 1.5 + pow(s, 12.0) * 0.18);
          gl_FragColor = vec4(col, 1.0);
          #include <tonemapping_fragment>
          #include <colorspace_fragment>
        }`,
      side: THREE.BackSide,
      depthWrite: false,
      fog: false,
    });
    const sky = new THREE.Mesh(new THREE.SphereGeometry(1, 32, 16), skyMat);
    sky.name = 'Sky';
    sky.frustumCulled = false;
    sky.renderOrder = -1000;
    env.add(sky);
    this.sky = sky;

    scene.add(env);
    this.environment = env;
  }

  // ---------------- maps ----------------

  async loadMap(url) {
    const token = ++this._loadToken;
    if (!url) {
      this._buildDefaultMap();
      return;
    }
    let loaded;
    try {
      loaded = await loadGLTF(url, { cache: false }); // maps are big: load fresh, own and free everything
    } catch (err) {
      if (token === this._loadToken) this._buildDefaultMap();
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
    if (this._owned) {
      for (const g of this._owned.geometries) g.dispose();
      for (const m of this._owned.materials) m.dispose();
      for (const t of this._owned.textures) t.dispose();
    }
    this._owned = null;
    this.mapGroup = null;
    this.mapUrl = null;
    this._mapIsGLTF = false;
    this.collisionMeshes = [];
    this._spawns = [];
  }

  _buildDefaultMap() {
    this._clearMap();
    const owned = { geometries: [], materials: [], textures: [] };
    const group = new THREE.Group();
    group.name = 'DefaultMap';

    // --- ground with procedural checker ---
    const tex = makeCheckerTexture();
    tex.repeat.set(40, 40); // 1 m cells over 80 m
    const plazaTex = tex.clone();
    plazaTex.repeat.set(14, 14); // 28 m disc → 1 m cells
    plazaTex.needsUpdate = true;
    owned.textures.push(tex, plazaTex);

    const groundGeo = new THREE.PlaneGeometry(80, 80);
    groundGeo.rotateX(-Math.PI / 2);
    const groundMat = new THREE.MeshStandardMaterial({ map: tex, color: 0x9ccc84, roughness: 0.95 });
    const ground = new THREE.Mesh(groundGeo, groundMat);
    ground.name = 'Ground';
    ground.receiveShadow = true;
    group.add(ground);

    const plazaGeo = new THREE.CircleGeometry(14, 48);
    plazaGeo.rotateX(-Math.PI / 2);
    plazaGeo.translate(0, 0.01, 0);
    const plazaMat = new THREE.MeshStandardMaterial({ map: plazaTex, color: 0xeadfcb, roughness: 0.9 });
    const plaza = new THREE.Mesh(plazaGeo, plazaMat);
    plaza.name = 'Plaza';
    plaza.receiveShadow = true;
    group.add(plaza);

    // --- props, merged into one vertex-colored mesh ---
    const parts = [];
    const tmpColor = new THREE.Color();
    const add = (geo, color, x, y, z, rx = 0, ry = 0, rz = 0) => {
      const m = new THREE.Matrix4().compose(
        new THREE.Vector3(x, y, z),
        new THREE.Quaternion().setFromEuler(new THREE.Euler(rx, ry, rz)),
        new THREE.Vector3(1, 1, 1));
      geo.applyMatrix4(m);
      tmpColor.set(color);
      const n = geo.attributes.position.count;
      const col = new Float32Array(n * 3);
      for (let i = 0; i < n; i++) { col[i * 3] = tmpColor.r; col[i * 3 + 1] = tmpColor.g; col[i * 3 + 2] = tmpColor.b; }
      geo.setAttribute('color', new THREE.BufferAttribute(col, 3));
      for (const k of Object.keys(geo.attributes)) if (!['position', 'normal', 'uv', 'color'].includes(k)) geo.deleteAttribute(k);
      parts.push(geo);
    };
    const box = (w, h, d, color, x, y, z, ry = 0) => add(new THREE.BoxGeometry(w, h, d), color, x, y, z, 0, ry, 0);

    // Stage (north, -Z) with steps toward the plaza
    const STAGE = '#c9a27a', STAGE_TOP = '#8a5a3c', STEP = '#d8b48c';
    box(12, 0.9, 7, STAGE, 0, 0.45, -19.5);
    box(12.2, 0.06, 7.2, STAGE_TOP, 0, 0.93, -19.5);
    box(4, 0.675, 0.4, STEP, 0, 0.3375, -15.8);
    box(4, 0.45, 0.4, STEP, 0, 0.225, -15.4);
    box(4, 0.225, 0.4, STEP, 0, 0.1125, -15.0);
    box(12, 4.2, 0.4, '#6d7fa6', 0, 2.1, -23.2); // backdrop
    box(12.6, 0.4, 0.6, '#4b5a7d', 0, 4.3, -23.2);
    for (const sx of [-1, 1]) {
      add(new THREE.CylinderGeometry(0.28, 0.32, 3.6, 12), '#f1ece2', sx * 5.6, 0.96 + 1.8, -16.4);
    }

    // Fountain at the center (water is visual only)
    const rimProfile = [
      new THREE.Vector2(2.25, 0), new THREE.Vector2(2.6, 0), new THREE.Vector2(2.6, 0.45),
      new THREE.Vector2(2.25, 0.45), new THREE.Vector2(2.25, 0),
    ];
    add(new THREE.LatheGeometry(rimProfile, 32), '#d9d4cb', 0, 0, 0);
    add(new THREE.CylinderGeometry(0.3, 0.42, 1.3, 12), '#cfc8bc', 0, 0.65, 0);
    add(new THREE.CylinderGeometry(0.9, 0.35, 0.3, 16), '#d9d4cb', 0, 1.4, 0);
    add(new THREE.SphereGeometry(0.22, 12, 8), '#e6e0d6', 0, 1.7, 0);

    // Benches around the fountain
    for (let i = 0; i < 4; i++) {
      const a = Math.PI / 4 + i * Math.PI / 2;
      const x = Math.sin(a) * 6, z = Math.cos(a) * 6;
      box(2.2, 0.12, 0.6, '#9a6b47', x, 0.48, z, a);
      box(0.15, 0.42, 0.5, '#5b5b62', x + Math.cos(a) * 0.9, 0.21, z - Math.sin(a) * 0.9, a);
      box(0.15, 0.42, 0.5, '#5b5b62', x - Math.cos(a) * 0.9, 0.21, z + Math.sin(a) * 0.9, a);
    }

    // East: platform reached by a ramp (rises toward +X)
    box(6, 1.5, 6, '#a3b5c9', 18, 0.75, 6);
    {
      const run = 6, rise = 1.5, t = 0.2;
      const ang = Math.atan2(rise, run), len = Math.hypot(run, rise);
      const g = new THREE.BoxGeometry(len, t, 3);
      add(g, '#b8c6d6', 12 + Math.sin(ang) * t / 2, rise / 2 - Math.cos(ang) * t / 2, 6, 0, 0, ang);
    }
    // West: higher lookout reached by a long ramp (rises toward -Z)
    box(6, 3, 6, '#c4a6c9', -18, 1.5, -2);
    {
      const run = 9, rise = 3, t = 0.25;
      const ang = Math.atan2(rise, run), len = Math.hypot(run, rise);
      const g = new THREE.BoxGeometry(3, t, len);
      add(g, '#d3bdd6', -18, rise / 2 - Math.cos(ang) * t / 2, 5.5 - Math.sin(ang) * t / 2, ang, 0, 0);
    }
    // lookout railings
    box(6, 0.8, 0.15, '#7d6283', -18, 3.4, -4.95);
    box(0.15, 0.8, 6, '#7d6283', -20.95, 3.4, -2);
    box(0.15, 0.8, 6, '#7d6283', -15.05, 3.4, -2);

    // Pillars arc around the south side of the plaza
    for (let i = 0; i < 6; i++) {
      const a = Math.PI * (0.25 + i * 0.1);
      const x = Math.cos(a) * 15, z = Math.sin(a) * 15;
      add(new THREE.CylinderGeometry(0.35, 0.4, 3.4, 14), '#efe9df', x, 1.7, z);
      box(1, 0.3, 1, '#d7cfc2', x, 3.55, z);
    }

    // Crates
    const CRATE = '#c28b4e';
    box(1, 1, 1, CRATE, 8, 0.5, -8, 0.3);
    box(1, 1, 1, CRATE, 9.1, 0.5, -7.6, 0.1);
    box(1, 1, 1, '#b07a40', 8.5, 1.5, -7.8, 0.6);
    box(1.4, 0.7, 1.4, '#7fa0c2', -8, 0.35, -9, 0.2);
    box(1, 1, 1, CRATE, -26, 0.5, 18, 0.4);
    box(2, 2, 2, '#e3b25a', 24, 1, -18, 0.5);

    // Low-poly trees
    const trees = [
      [-30, -30], [-22, -32], [-33, -18], [30, -30], [33, -20], [22, -33],
      [-30, 28], [-33, 16], [-20, 32], [30, 30], [33, 18], [20, 32], [-10, 28], [10, 30], [0, 34],
    ];
    trees.forEach(([x, z], i) => {
      const s = 0.85 + ((i * 37) % 10) / 22;
      add(new THREE.CylinderGeometry(0.16 * s, 0.22 * s, 1.4 * s, 7), '#7a5136', x, 0.7 * s, z);
      add(new THREE.ConeGeometry(1.5 * s, 2.2 * s, 8), i % 3 ? '#3f8f4e' : '#4f9e45', x, 2.2 * s, z);
      add(new THREE.ConeGeometry(1.1 * s, 1.8 * s, 8), i % 3 ? '#4ea65c' : '#62b352', x, 3.3 * s, z);
    });

    // Low hedge border just inside the invisible walls
    const HEDGE = '#3d7a46';
    box(79, 0.7, 0.8, HEDGE, 0, 0.35, -39.4);
    box(79, 0.7, 0.8, HEDGE, 0, 0.35, 39.4);
    box(0.8, 0.7, 77.2, HEDGE, -39.4, 0.35, 0);
    box(0.8, 0.7, 77.2, HEDGE, 39.4, 0.35, 0);

    const propsGeo = mergeGeometries(parts, false);
    for (const g of parts) g.dispose();
    const propsMat = new THREE.MeshStandardMaterial({ vertexColors: true, roughness: 0.82, flatShading: true });
    const props = new THREE.Mesh(propsGeo, propsMat);
    props.name = 'Props';
    props.castShadow = true;
    props.receiveShadow = true;
    group.add(props);

    // Water (visual only)
    const waterGeo = new THREE.CircleGeometry(2.25, 32);
    waterGeo.rotateX(-Math.PI / 2);
    waterGeo.translate(0, 0.32, 0);
    const waterMat = new THREE.MeshStandardMaterial({ color: 0x4fb3e8, roughness: 0.15, metalness: 0.1, emissive: 0x0c3a5a, emissiveIntensity: 0.4 });
    const water = new THREE.Mesh(waterGeo, waterMat);
    water.name = 'nocollide_Water';
    water.receiveShadow = true;
    group.add(water);

    // Invisible boundary walls (collidable, not rendered)
    const wallMat = new THREE.MeshBasicMaterial({ side: THREE.DoubleSide, visible: false });
    const wallGeo = new THREE.BoxGeometry(80, 8, 1);
    const walls = [];
    for (const [x, z, ry] of [[0, -40.5, 0], [0, 40.5, 0], [-40.5, 0, Math.PI / 2], [40.5, 0, Math.PI / 2]]) {
      const w = new THREE.Mesh(wallGeo, wallMat);
      w.name = 'collider_Boundary';
      w.position.set(x, 4, z);
      w.rotation.y = ry;
      w.visible = false;
      group.add(w);
      walls.push(w);
    }

    owned.geometries.push(groundGeo, plazaGeo, propsGeo, waterGeo, wallGeo);
    owned.materials.push(groundMat, plazaMat, propsMat, waterMat, wallMat);

    this.scene.add(group);
    group.updateMatrixWorld(true);
    this.mapGroup = group;
    this._owned = owned;
    this._mapIsGLTF = false;
    this.mapUrl = null;
    this.collisionMeshes = [ground, plaza, props, ...walls];
    this._spawns = [new THREE.Vector3(0, 0, 8)];
  }

  // ---------------- queries ----------------

  getSpawnPoint() {
    const base = this._spawns.length
      ? this._spawns[Math.floor(Math.random() * this._spawns.length)]
      : new THREE.Vector3(0, 0, 8);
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

function makeCheckerTexture() {
  const size = 256;
  const cv = document.createElement('canvas');
  cv.width = cv.height = size;
  const ctx = cv.getContext('2d');
  const h = size / 2;
  ctx.fillStyle = '#ffffff'; ctx.fillRect(0, 0, size, size);
  ctx.fillStyle = '#e9e9e9'; ctx.fillRect(0, 0, h, h); ctx.fillRect(h, h, h, h);
  ctx.strokeStyle = 'rgba(0,0,0,0.13)';
  ctx.lineWidth = 3;
  ctx.strokeRect(0, 0, h, h); ctx.strokeRect(h, 0, h, h); ctx.strokeRect(0, h, h, h); ctx.strokeRect(h, h, h, h);
  const tex = new THREE.CanvasTexture(cv);
  tex.wrapS = tex.wrapT = THREE.RepeatWrapping;
  tex.colorSpace = THREE.SRGBColorSpace;
  tex.anisotropy = 8;
  return tex;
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
