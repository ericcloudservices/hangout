// HangoutVR — asset helpers: GLB loading (cached), avatar normalization, mouth rig detection.
import * as THREE from 'three';
import { GLTFLoader } from 'three/addons/loaders/GLTFLoader.js';
import * as SkeletonUtils from 'three/addons/utils/SkeletonUtils.js';

const loader = new GLTFLoader();
// url -> Promise<gltf>. The promise itself is cached so parallel requests share one download.
const cache = new Map();

function fetchGLTF(url) {
  return new Promise((resolve, reject) => {
    loader.load(url, resolve, undefined, (err) => {
      reject(err instanceof Error ? err : new Error(`Failed to load ${url}: ${err && err.message ? err.message : err}`));
    });
  });
}

function prepareScene(scene) {
  scene.traverse((o) => {
    if (o.isMesh) {
      o.castShadow = true;
      o.receiveShadow = true;
      fixMaterials(o);
    }
  });
}

// Make odd/missing materials render reasonably instead of crashing or being invisible.
function fixMaterials(mesh) {
  const fix = (m) => {
    if (!m) return new THREE.MeshStandardMaterial({ color: 0xcccccc });
    // Alpha-blended materials with full opacity render more reliably as opaque (avoids sorting artifacts).
    if (m.transparent && m.opacity >= 0.999 && !m.map && !m.alphaMap) m.transparent = false;
    if (m.map) m.map.anisotropy = Math.max(m.map.anisotropy || 1, 4);
    return m;
  };
  if (Array.isArray(mesh.material)) mesh.material = mesh.material.map(fix);
  else mesh.material = fix(mesh.material);
}

/**
 * Load a GLB/GLTF. Returns { scene, animations }.
 * - cache: true (default) → the download/parse is cached, and each call returns a fresh
 *   SkeletonUtils clone (geometry/materials/textures are SHARED with the cache: never dispose them).
 * - cache: false → loads fresh, returns the original scene (caller owns and may dispose everything).
 */
export async function loadGLTF(url, { cache: useCache = true } = {}) {
  if (!useCache) {
    const gltf = await fetchGLTF(url);
    prepareScene(gltf.scene);
    return { scene: gltf.scene, animations: gltf.animations || [] };
  }
  let p = cache.get(url);
  if (!p) {
    p = fetchGLTF(url).then((gltf) => {
      prepareScene(gltf.scene);
      return gltf;
    });
    cache.set(url, p);
    // Don't keep failed loads cached, so a retry can succeed.
    p.catch(() => { if (cache.get(url) === p) cache.delete(url); });
  }
  const gltf = await p;
  return { scene: SkeletonUtils.clone(gltf.scene), animations: gltf.animations || [] };
}

/** Cached load; resolves to a fresh clone of gltf.scene. */
export async function loadGLB(url) {
  return (await loadGLTF(url)).scene;
}

/** Drop a cached entry (e.g. big files you no longer need). */
export function clearGLBCache(url) {
  if (url === undefined) cache.clear();
  else cache.delete(url);
}

const _box = new THREE.Box3();
const _size = new THREE.Vector3();
const _center = new THREE.Vector3();

/**
 * Scale uniformly so the model is targetHeight tall, put the feet at y = 0, center on x/z.
 * Assumes root has no parent (or an identity parent). Returns root.
 */
export function normalizeAvatar(root, targetHeight = 1.7) {
  root.updateMatrixWorld(true);
  _box.setFromObject(root);
  if (_box.isEmpty()) return root;
  _box.getSize(_size);
  if (_size.y > 1e-6 && isFinite(_size.y)) {
    const s = targetHeight / _size.y;
    root.scale.multiplyScalar(s);
    root.updateMatrixWorld(true);
    _box.setFromObject(root);
  }
  _box.getCenter(_center);
  root.position.x -= _center.x;
  root.position.z -= _center.z;
  root.position.y -= _box.min.y;
  root.updateMatrixWorld(true);
  return root;
}

// Mouth rule 1 patterns, in priority order (only the best match per mesh is driven).
const MORPH_PATTERNS = [/mouth.?open/i, /jaw.?open/i, /viseme_aa/i, /^aa$/i, /^open$/i];
const JAW_MAX = 0.35; // radians

/**
 * Find a way to open the model's mouth. Returns { type, apply(v) } or null.
 * 1. morph target /mouth.?open|jaw.?open|viseme_aa|^aa$|^open$/i on ANY mesh (all such meshes are driven)
 * 2. bone /jaw/i → rotate on local X by up to 0.35 rad * v (relative to its rest rotation).
 *    A bone name containing "inv" (e.g. "jaw_inv") rotates the other way.
 * 3. object whose name starts with "mouth" → scale Y by 0.15 + 0.85 * v (relative to its base scale)
 */
export function findMouthRig(root) {
  if (!root) return null;

  // 1. Morph targets
  const morphs = [];
  root.traverse((o) => {
    if (!o.isMesh || !o.morphTargetDictionary || !o.morphTargetInfluences) return;
    const names = Object.keys(o.morphTargetDictionary);
    for (const re of MORPH_PATTERNS) {
      const name = names.find((n) => re.test(n));
      if (name !== undefined) {
        morphs.push({ mesh: o, index: o.morphTargetDictionary[name] });
        break;
      }
    }
  });
  if (morphs.length) {
    return {
      type: 'morph',
      targets: morphs,
      apply(v) {
        for (const t of morphs) t.mesh.morphTargetInfluences[t.index] = v;
      },
    };
  }

  // 2. Jaw bone
  let jaw = null;
  root.traverse((o) => { if (!jaw && o.isBone && /jaw/i.test(o.name)) jaw = o; });
  if (jaw) {
    const rest = jaw.quaternion.clone();
    const sign = /inv/i.test(jaw.name) ? -1 : 1;
    const axis = new THREE.Vector3(1, 0, 0);
    const q = new THREE.Quaternion();
    return {
      type: 'jaw',
      bone: jaw,
      apply(v) {
        q.setFromAxisAngle(axis, sign * JAW_MAX * v);
        jaw.quaternion.copy(rest).multiply(q);
      },
    };
  }

  // 3. Mouth object (shallowest match wins)
  let mouth = null;
  let bestDepth = Infinity;
  const walk = (o, depth) => {
    if (o !== root && !o.isBone && /^mouth/i.test(o.name) && depth < bestDepth) {
      mouth = o; bestDepth = depth;
    }
    for (const c of o.children) walk(c, depth + 1);
  };
  walk(root, 0);
  if (mouth) {
    const baseY = mouth.scale.y;
    return {
      type: 'object',
      object: mouth,
      apply(v) { mouth.scale.y = baseY * (0.15 + 0.85 * v); },
    };
  }
  return null;
}
