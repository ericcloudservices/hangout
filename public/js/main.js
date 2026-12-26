// main.js — Hangout client: renderer, game loop, movement, camera, networking glue.
import * as THREE from 'three';
import { Avatar } from './avatar.js';
import { World } from './world.js';
import { Voice } from './voice.js';
import { Net } from './net.js';
import { Controls } from './controls.js';
import { UI, fetchAssets } from './ui.js';
import { SkinPicker, skinLabel } from './skinpicker.js';
import { initEmotes } from './emotes.js';
import { Minigames } from './minigames.js';
import { initGates } from './gates.js';
import { initShare } from './share.js';

// ---------- constants ----------
const WALK = 3, RUN = 6, JUMP_V = 7, GRAVITY = -20;
const STEP_UP = 0.5, RADIUS = 0.35, EYE = 1.6;
const KNEE = STEP_UP + 0.05, CHEST = 1.2;
const NET_HZ = 15;
const LS = { freeLook: 'hangout.freeLook', name: 'hangout.name', color: 'hangout.color', avatar: 'hangout.avatar', mic: 'hangout.mic', micDevice: 'hangout.micDevice', fp: 'hangout.firstPerson' };

const lsGet = (k, d = null) => { try { const v = localStorage.getItem(k); return v == null ? d : v; } catch { return d; } };
const lsSet = (k, v) => { try { v == null ? localStorage.removeItem(k) : localStorage.setItem(k, v); } catch {} };
const round2 = (n) => Math.round(n * 100) / 100;
const clamp = (v, a, b) => Math.max(a, Math.min(b, v));
const isLocalHost = ['localhost', '127.0.0.1', '::1', '[::1]'].includes(location.hostname);
const insecure = location.protocol === 'http:' && !isLocalHost;
const httpsUrl = `https://${location.hostname}:8443${location.pathname}`;

// ---------- renderer / scene ----------
const container = document.getElementById('app');
const renderer = new THREE.WebGLRenderer({ antialias: true, powerPreference: 'high-performance' });
renderer.setPixelRatio(Math.min(window.devicePixelRatio || 1, 2));
renderer.setSize(window.innerWidth, window.innerHeight);
renderer.outputColorSpace = THREE.SRGBColorSpace;
renderer.shadowMap.enabled = true;
renderer.shadowMap.type = THREE.PCFShadowMap;
container.appendChild(renderer.domElement);
renderer.domElement.tabIndex = 0;

const scene = new THREE.Scene();
const camera = new THREE.PerspectiveCamera(70, window.innerWidth / window.innerHeight, 0.05, 500);
camera.position.set(0, 3, 8);
scene.add(camera);

const world = new World(scene);
let lastFrameT = performance.now();

// ---------- state ----------
const me = {
  id: null,
  name: lsGet(LS.name, ''),
  color: lsGet(LS.color, ['#4fa3ff','#ff6b6b','#ffd166','#06d6a0','#b388ff','#ff9f1c','#2ec4b6','#f15bb5'][Math.floor(Math.random()*8)]),
  avatar: lsGet(LS.avatar, null) || null,
  pos: new THREE.Vector3(0, 0, 0),
  velY: 0,
  onGround: false,
  facing: 0,
  moving: false,
};
let localAvatar = null;
let joined = false;
let welcomed = false;
let firstPerson = lsGet(LS.fp) === '1';
let currentMap = undefined;   // undefined = nothing loaded yet; null = default map
let mapLoadSeq = 0;
let mapReady = false;
let voice = null;
const remotes = new Map();    // id -> { avatar, peer }

// ---------- UI / controls ----------
const ui = new UI({
  onChat: (text) => { if (!net.send({ t: 'chat', text })) ui.toast('Not connected', 'warn'); },
  onMicToggle: () => micToggle(),
  onMicMute: () => micMuteKey(),
  onMicDevice: (id) => micDevice(id),
  getMe: () => me,
  onUseAvatar: (url) => useAvatar(url),
  onSetMap: (url) => {
    if (!net.send({ t: 'setMap', url: url || null })) ui.toast('Not connected', 'warn');
    else ui.toggleUpload(false);
  },
  onToggleView: () => toggleView(),
});
initShare({ ui });

const controls = new Controls(renderer.domElement, {
  onToggleView: () => toggleView(),
  onToggleHelp: () => ui.toggleHelp(),
  onToggleFreeLook: (on) => applyFreeLook(on, true),
});

function applyFreeLook(on, announce) {
  controls.setFreeLook(on);
  lsSet(LS.freeLook, on ? '1' : '0');
  const b = document.getElementById('btn-look');
  if (b) { b.classList.toggle('active', on); b.setAttribute('aria-pressed', on ? 'true' : 'false'); }
  if (announce) ui.toast(on ? 'Free look: the mouse moves only the camera (C to lock)' : 'Camera locked behind you', 'info', 1600);
}
document.getElementById('btn-look')?.addEventListener('click', () => applyFreeLook(!controls.freeLook, true));
applyFreeLook(lsGet(LS.freeLook) === '1', false);

// First person, except while an emote plays: then the camera steps back so that you see yourself.
let fpNow = firstPerson;
function applyView() {
  fpNow = firstPerson && !localAvatar?.emote;
  if (localAvatar) localAvatar.setVisible(!(fpNow || isXR()));
}
function toggleView() {
  firstPerson = !firstPerson;
  lsSet(LS.fp, firstPerson ? '1' : '0');
  applyView();
  ui.toast(firstPerson ? 'First person' : 'Third person', 'info', 1200);
}

// ---------- networking ----------
const net = new Net();

// ---------- minigames (separate, sandboxed web pages; see docs/MINIGAMES.md) ----------
// Movement modifiers a minigame may set (SDK v2: game.setMove / game.dash).
const moveMods = { speed: 1, frozen: false, jump: true, jumpPower: 1, jumps: 1, dash: null };
let lookAt = null;             // game.look: { p: [x, y, z], k: how fast (0..1), t: seconds it still counts }
let airJumps = 0;              // extra jumps used since the last landing (moveMods.jumps = 2 allows a double jump)
let camMode = null;            // SDK v3 game.setCamera: { mode, side, up, dist, fov }
const BASE_FOV = 70;
const minigames = new Minigames({
  scene, net, ui, world, camera, canvas: renderer.domElement,
  getMe: () => ({ id: me.id, name: me.name, color: me.color, p: [round2(me.pos.x), round2(me.pos.y), round2(me.pos.z)], r: me.facing, object3D: localAvatar?.object3D || null }),
  getPlayers: () => {
    const out = me.id ? [{ id: me.id, name: me.name, color: me.color, p: [round2(me.pos.x), round2(me.pos.y), round2(me.pos.z)], r: me.facing, object3D: localAvatar?.object3D || null }] : [];
    for (const [id, r] of remotes) {
      const o = r.avatar.object3D.position;
      out.push({ id, name: r.peer.name, color: r.peer.color, p: [round2(o.x), round2(o.y), round2(o.z)], r: +r.peer.r || 0, object3D: r.avatar.object3D });
    }
    return out;
  },
  movement: {
    dash: (dx, dz, distance, duration) => { moveMods.dash = { dx, dz, v: distance / duration, dur: duration, t: 0 }; },
    set: (mods) => Object.assign(moveMods, mods),
    look: (p, k) => { lookAt = p ? { p, k, t: 0.25 } : null; },
    reset: () => Object.assign(moveMods, { speed: 1, frozen: false, jump: true, jumpPower: 1, jumps: 1, dash: null }),
  },
  respawn: () => respawn(),
  setCameraMode: (spec) => {
    camMode = spec;
    controls.gameCamera = !!spec;
    if (localAvatar?.nameTag) localAvatar.nameTag.visible = !spec;   // your own name would sit in front of the crosshair
    const fov = spec ? spec.fov : BASE_FOV;
    if (camera.fov !== fov) { camera.fov = fov; camera.updateProjectionMatrix(); }
  },
  avatarOf: (id) => (id === me.id ? localAvatar : remotes.get(String(id))?.avatar) || null,
  teleport: (p, yaw) => {
    me.pos.set(p[0], p[1], p[2]);
    me.velY = 0; me.onGround = false;
    if (Number.isFinite(yaw)) { me.facing = yaw; safe(() => controls.setYaw?.(yaw)); }
    safe(() => localAvatar?.setPose(me.pos, me.facing, false));
    sendState(true);
  },
});
net.on('mg', (msg) => minigames.handle(msg));
net.on('welcome', (msg) => minigames.setSessions(msg.minigames || [], true));
net.on('close', () => minigames.reset());

net.on('status', ({ state }) => ui.setConnection(state));
net.on('ping', ({ ms }) => ui.setPing(ms));

net.on('open', () => {
  sendHello();
});

net.on('close', () => {
  // Rebuild cleanly on reconnect: drop all remote players and voice peers.
  welcomed = false;
  clearRemotes();
  ui.clearPlayers();
});

function sendHello() {
  net.send({ t: 'hello', name: me.name, color: me.color, avatar: me.avatar || null });
}

net.on('welcome', async (msg) => {
  clearRemotes();
  me.id = String(msg.id);
  ui.setMyId(me.id);
  ui.clearPlayers();
  safe(() => voice?.setMyId(me.id));
  ui.upsertPlayer({ id: me.id, name: me.name, color: me.color });
  for (const peer of Array.isArray(msg.peers) ? msg.peers : []) {
    if (peer && peer.id != null && String(peer.id) !== me.id) addRemote(peer);
  }
  const map = msg.map || null;
  const firstWelcome = !welcomed && localAvatar && !localAvatar._placed;
  welcomed = true;
  if (map !== currentMap) {
    await loadMap(map);
    respawn();
  } else if (firstWelcome) {
    respawn();
  }
  if (localAvatar) localAvatar._placed = true;
  sendState(true);
});

net.on('join', ({ peer }) => {
  if (!peer || peer.id == null || String(peer.id) === me.id) return;
  addRemote(peer);
});

net.on('leave', ({ id }) => {
  id = String(id);
  removeRemote(id);
});

net.on('state', (msg) => {
  const r = remotes.get(String(msg.id));
  if (!r || !Array.isArray(msg.p)) return;
  r.peer.p = msg.p; r.peer.r = msg.r; r.peer.m = msg.m;
  safe(() => r.avatar.setTarget(msg.p, +msg.r || 0, !!msg.m, { air: msg.a, pitch: msg.h }));
});

net.on('emote', (msg) => { const r = remotes.get(String(msg.id)); if (r) safe(() => r.avatar.playEmote(msg.e)); });

net.on('talk', (msg) => {
  const id = String(msg.id);
  const r = remotes.get(id);
  const v = clamp(+msg.v || 0, 0, 1);
  if (r) safe(() => r.avatar.setMouth(v));
  ui.setTalking(id, v);
});

net.on('profile', ({ peer }) => {
  if (!peer || peer.id == null) return;
  const id = String(peer.id);
  if (id === me.id) {
    if (peer.name != null && peer.name !== me.name) { me.name = peer.name; lsSet(LS.name, me.name); safe(() => localAvatar?.setName(me.name)); }
    if (peer.color != null && peer.color !== me.color) { me.color = peer.color; lsSet(LS.color, me.color); safe(() => localAvatar?.setColor(me.color)); }
    if ('avatar' in peer && (peer.avatar || null) !== localAvatar?._url) {
      me.avatar = peer.avatar || null;
      lsSet(LS.avatar, me.avatar);
      setAvatarModel(localAvatar, me.avatar);
    }
    ui.upsertPlayer({ id, name: me.name, color: me.color });
    return;
  }
  const r = remotes.get(id);
  if (!r) { addRemote(peer); return; }
  if (peer.name != null && peer.name !== r.peer.name) safe(() => r.avatar.setName(peer.name));
  if (peer.color != null && peer.color !== r.peer.color) safe(() => r.avatar.setColor(peer.color));
  if ('avatar' in peer && (peer.avatar || null) !== r.avatar._url) setAvatarModel(r.avatar, peer.avatar || null);
  Object.assign(r.peer, peer);
  ui.upsertPlayer(r.peer);
});

net.on('chat', (msg) => ui.addChat({ ...msg, id: msg.id != null ? String(msg.id) : msg.id }));

net.on('map', async (msg) => {
  const url = msg.url || null;
  await loadMap(url);
  respawn();
  sendState(true);
});

net.on('signal', (msg) => {
  if (msg.from == null) return;
  safe(() => voice?.handleSignal(String(msg.from), msg.data));
});

net.on('error', (msg) => ui.toast(String(msg.error || 'Server error'), 'error'));

function addRemote(peer) {
  const id = String(peer.id);
  if (remotes.has(id)) removeRemote(id);
  let avatar;
  try {
    avatar = new Avatar({ name: peer.name || 'Guest', color: peer.color || '#cccccc', avatarUrl: null, isLocal: false });
  } catch (err) {
    console.error('[main] Avatar construct failed', err);
    return;
  }
  avatar._url = null;
  scene.add(avatar.object3D);
  const p = Array.isArray(peer.p) ? peer.p : [0, 0, 0];
  safe(() => avatar.setPose(p, +peer.r || 0, false));
  safe(() => avatar.setTarget(p, +peer.r || 0, !!peer.m));
  if (peer.avatar) setAvatarModel(avatar, peer.avatar);
  if (peer.e) safe(() => avatar.playEmote(peer.e));
  remotes.set(id, { avatar, peer: { ...peer, id } });
  ui.upsertPlayer({ ...peer, id });
  safe(() => voice?.addPeer(id));
}

function removeRemote(id) {
  const r = remotes.get(id);
  if (r) {
    scene.remove(r.avatar.object3D);
    safe(() => r.avatar.dispose());
  }
  remotes.delete(id);
  safe(() => voice?.removePeer(id));
  ui.removePlayer(id);
}

function clearRemotes() {
  for (const id of [...remotes.keys()]) removeRemote(id);
}

function setAvatarModel(avatar, url) {
  if (!avatar) return;
  avatar._url = url || null;
  Promise.resolve()
    .then(() => avatar.setModel(url || null))
    .then(() => { if (avatar === localAvatar) applyView(); })
    .catch((err) => {
      console.warn('[main] setModel failed', err);
      if (avatar === localAvatar) ui.toast('Could not load that avatar, using the default.', 'warn');
    });
}

function useAvatar(url) {
  url = url || null;
  me.avatar = url;
  lsSet(LS.avatar, url);
  if (localAvatar && localAvatar._url !== url) setAvatarModel(localAvatar, url);
  net.send({ t: 'profile', avatar: url });
  ui.toast(`New look: ${skinLabel(url)}`, 'info', 1500);
}

let lastState = { p: null, r: null, m: null, a: null, h: null, at: 0 };
function sendState(force = false) {
  if (!welcomed || !net.connected) return;
  const p = [round2(me.pos.x), round2(me.pos.y), round2(me.pos.z)];
  const r = Math.round(me.facing * 1000) / 1000;
  const m = me.moving ? 1 : 0;
  const a = me.onGround ? 0 : 1, h = Math.round(controls.pitch * 20) / 20;   // in the air, looking up or down
  const now = performance.now();
  const same = lastState.p && lastState.p[0] === p[0] && lastState.p[1] === p[1] && lastState.p[2] === p[2] &&
    lastState.r === r && lastState.m === m && lastState.a === a && lastState.h === h;
  if (!force && same && now - lastState.at < 1000) return;
  net.send({ t: 'state', p, r, m, a, h });
  lastState = { p, r, m, a, h, at: now };
}

let lastTalkSent = 0;
function sendTalk(level) {
  if (!welcomed) return;
  const v = round2(level);
  if (Math.abs(v - lastTalkSent) > 0.05 || (v < 0.02 && lastTalkSent !== 0)) {
    const out = v < 0.02 ? 0 : v;
    if (net.send({ t: 'talk', v: out })) lastTalkSent = out;
  }
}

// ---------- map ----------
async function loadMap(url) {
  const seq = ++mapLoadSeq;
  currentMap = url;
  mapReady = false;
  if (url) ui.toast('Loading map…', 'info', 2000);
  try {
    await world.loadMap(url);
  } catch (err) {
    console.warn('[main] map load failed', err);
    if (url) ui.toast('Map failed to load — using the default map.', 'error');
  }
  if (seq === mapLoadSeq) mapReady = true;
}

function respawn() {
  let sp;
  try { sp = world.getSpawnPoint(); } catch {}
  if (!sp) sp = new THREE.Vector3(0, 0, 0);
  me.pos.set(sp.x, sp.y, sp.z);
  let g = null;
  try { g = world.getGroundHeight(sp.x, sp.z, sp.y + 2); } catch {}
  if (g == null) {
    // Spawn point has no floor under it: try the map origin from high up.
    let g0 = null;
    try { g0 = world.getGroundHeight(0, 0, 200); } catch {}
    if (g0 != null) { me.pos.set(0, g0, 0); g = g0; }
  }
  if (g != null) me.pos.y = g;
  me.velY = 0;
  me.onGround = g != null;
  safe(() => localAvatar?.setPose(me.pos, me.facing, false));
}

// ---------- voice / mic ----------
async function setupVoice() {
  let iceServers = [];
  try {
    const r = await fetch('/api/config', { cache: 'no-store' });
    if (r.ok) { const j = await r.json(); if (Array.isArray(j.iceServers)) iceServers = j.iceServers; }
  } catch (err) { console.warn('[main] /api/config failed', err); }
  try {
    voice = new Voice({ send: (msg) => net.send(msg), iceServers });
    voice.onStateChange = () => { if (joined) refreshMicUI(); };
  } catch (err) {
    console.error('[main] Voice init failed', err);
    voice = null;
  }
}

function refreshMicUI() {
  if (!voice) { ui.setMicState('error', 'Voice is unavailable'); return; }
  if (!voice.micEnabled) {
    if (micErrored || voice.lastError) ui.setMicState('error', voice.lastError ? String(voice.lastError) : undefined);
    else ui.setMicState('off');
  } else ui.setMicState(voice.muted ? 'muted' : 'live');
}

let micErrored = false;
async function enableMic() {
  if (!voice) return false;
  let ok = false;
  try { ok = await voice.enableMic(lsGet(LS.micDevice, '') || undefined); } catch (err) { console.warn(err); ok = false; }
  micErrored = !ok;
  if (!ok) {
    const why = voice.lastError ? String(voice.lastError) : 'Microphone unavailable';
    if (insecure) ui.toast(`Mic needs HTTPS — open ${httpsUrl}`, 'warn', 9000);
    else ui.toast(`Mic: ${why}`, 'warn', 7000);
  } else {
    lsSet(LS.mic, '1');
    refreshDevices();
  }
  refreshMicUI();
  return ok;
}

async function refreshDevices() {
  if (!voice) return;
  try { ui.setInputDevices(await voice.listInputDevices(), lsGet(LS.micDevice, '')); } catch {}
}

async function micToggle() {
  if (!voice) return;
  if (!voice.micEnabled) {
    await enableMic();
  } else {
    safe(() => voice.setMuted(!voice.muted));
    refreshMicUI();
  }
}

function micMuteKey() {
  if (voice && voice.micEnabled) { safe(() => voice.setMuted(!voice.muted)); refreshMicUI(); }
  else micToggle();
}

async function micDevice(id) {
  lsSet(LS.micDevice, id || null);
  if (voice && voice.micEnabled) {
    const wasMuted = voice.muted;
    await enableMic();
    if (wasMuted && voice.micEnabled) safe(() => voice.setMuted(true));
    refreshMicUI();
  }
}

// ---------- join ----------
const joinName = document.getElementById('join-name');
const joinColor = document.getElementById('join-color');
const joinAvatar = document.getElementById('join-avatar');
const joinMic = document.getElementById('join-mic');
const joinNote = document.getElementById('join-note');
joinName.value = me.name;
joinColor.value = /^#[0-9a-f]{6}$/i.test(me.color) ? me.color : '#4fa3ff';
joinMic.checked = lsGet(LS.mic, '1') !== '0';
if (insecure) joinNote.textContent = `Microphones only work over HTTPS. For voice, open ${httpsUrl}`;
setTimeout(() => joinName.focus(), 50);

// The cards of the picker drive the (hidden) select.
const joinSkins = new SkinPicker(document.getElementById('join-skins'), { value: me.avatar, color: joinColor.value, select: joinAvatar });
joinColor.addEventListener('input', () => joinSkins.setColor(joinColor.value));
fetchAssets().then(({ avatars }) => joinSkins.setUploads(avatars));

document.getElementById('join-form').addEventListener('submit', async (e) => {
  e.preventDefault();
  if (joined) return;
  joined = true;
  document.getElementById('join-btn').disabled = true;
  me.name = joinName.value.trim().slice(0, 24);
  me.color = joinColor.value;
  me.avatar = joinSkins.value;
  lsSet(LS.name, me.name); lsSet(LS.color, me.color); lsSet(LS.avatar, me.avatar);
  lsSet(LS.mic, joinMic.checked ? '1' : '0');

  // Voice needs the user gesture to unlock audio.
  await voiceReady;
  try { await voice?.resumeAudio(); } catch {}
  await initialMapLoad;

  try {
    localAvatar = new Avatar({ name: me.name || 'You', color: me.color, avatarUrl: null, isLocal: true });
    localAvatar._url = null;
    scene.add(localAvatar.object3D);
    if (me.avatar) setAvatarModel(localAvatar, me.avatar);
    applyView();
  } catch (err) {
    console.error('[main] local avatar failed', err);
  }
  respawn();
  ui.showHUD();
  joinSkins.close();
  refreshMicUI();
  net.connect();
  renderer.domElement.focus();
  if (insecure) ui.toast(`Mic needs HTTPS — open ${httpsUrl}`, 'warn', 9000);
  if (joinMic.checked && !insecure) enableMic();
  else if (joinMic.checked && insecure) { micErrored = true; refreshMicUI(); }
  refreshDevices();
  setTimeout(() => ui.toast('Press H for controls', 'info', 3000), 800);
});

// ---------- emotes (B, 1 to 8; in 3D minigames T, because games use the other keys) ----------
const emotes = initEmotes({ net, getAvatar: () => localAvatar, canUse: () => joined && minigames.emotesAllowed, inGame: () => !!minigames.cur, onDone: () => renderer.domElement.focus() });
const updateGates = initGates({ world, minigames, getPos: () => me.pos, canUse: () => joined && !ui.isModalOpen() });   // lobby gates start minigames

const voiceReady = setupVoice();
const initialMapLoad = loadMap(null).then(() => { if (!localAvatar) respawn(); });

// ---------- WebXR (optional) ----------
const rig = new THREE.Group();
rig.name = 'playerRig';
scene.add(rig);
let xrSnapArmed = true;
const isXR = () => !!(renderer.xr && renderer.xr.isPresenting);

if (navigator.xr) {
  renderer.xr.enabled = true;
  navigator.xr.isSessionSupported?.('immersive-vr').then((ok) => {
    if (!ok) return;
    import('three/addons/webxr/VRButton.js').then(({ VRButton }) => {
      const btn = VRButton.createButton(renderer);
      btn.classList.add('vr-button');
      document.body.appendChild(btn);
    }).catch((err) => console.warn('[main] VRButton unavailable', err));
  }).catch(() => {});
  renderer.xr.addEventListener('sessionstart', () => {
    rig.position.copy(me.pos);
    rig.rotation.set(0, controls.camYaw, 0);
    camera.position.set(0, 0, 0);
    camera.rotation.set(0, 0, 0);
    rig.add(camera);
    if (localAvatar) localAvatar.setVisible(false);
    Promise.resolve().then(() => voice?.resumeAudio()).catch(() => {});
  });
  renderer.xr.addEventListener('sessionend', () => {
    scene.add(camera);
    controls.setYaw(rig.rotation.y);
    applyView();
  });
}

const _v = new THREE.Vector3();
function readXRInput() {
  // Returns {mx, mz, headYaw}
  const session = renderer.xr.getSession();
  let mx = 0, mz = 0;
  const xrCam = renderer.xr.getCamera();
  xrCam.getWorldDirection(_v);
  const headYaw = Math.atan2(-_v.x, -_v.z);
  if (session) {
    for (const src of session.inputSources) {
      const gp = src.gamepad;
      if (!gp || !gp.axes) continue;
      const ax = gp.axes.length >= 4 ? gp.axes[2] : gp.axes[0] || 0;
      const ay = gp.axes.length >= 4 ? gp.axes[3] : gp.axes[1] || 0;
      if (src.handedness === 'left') {
        if (Math.abs(ax) > 0.15) mx = ax;
        if (Math.abs(ay) > 0.15) mz = -ay;
      } else if (src.handedness === 'right') {
        if (xrSnapArmed && Math.abs(ax) > 0.7) {
          rig.rotation.y -= Math.sign(ax) * (Math.PI / 6);
          xrSnapArmed = false;
        } else if (Math.abs(ax) < 0.3) xrSnapArmed = true;
        // A / trigger on right controller = jump
        if (gp.buttons && gp.buttons[4] && gp.buttons[4].pressed) xrJump = true;
      }
    }
  }
  return { mx, mz, headYaw };
}
let xrJump = false;

// ---------- movement / physics ----------
const _origin = new THREE.Vector3();
const _dir = new THREE.Vector3();

function wallLimit(dx, dz) {
  // Returns the allowed fraction of the horizontal move (dx,dz) using rays at knee and chest height.
  const len = Math.hypot(dx, dz);
  if (len < 1e-6) return 0;
  _dir.set(dx / len, 0, dz / len);
  let allowed = len;
  for (const h of [KNEE, CHEST]) {
    _origin.set(me.pos.x, me.pos.y + h, me.pos.z);
    let hit = null;
    try { hit = world.raycastHorizontal(_origin, _dir, len + RADIUS); } catch {}
    if (hit != null && hit < len + RADIUS) allowed = Math.min(allowed, Math.max(0, hit - RADIUS));
  }
  return allowed / len;
}

function updateMovement(dt) {
  let mx, mz, yaw;
  if (isXR()) {
    const x = readXRInput();
    mx = x.mx; mz = x.mz; yaw = x.headYaw;
    if (controls.moveX || controls.moveZ) { mx += controls.moveX; mz += controls.moveZ; }
  } else {
    mx = controls.moveX; mz = controls.moveZ; yaw = controls.yaw;
  }
  const typing = isTyping();
  if (typing || moveMods.frozen) { mx = 0; mz = 0; }

  const speed = (controls.run ? RUN : WALK) * moveMods.speed;
  const fx = -Math.sin(yaw), fz = -Math.cos(yaw);
  const rx = Math.cos(yaw), rz = -Math.sin(yaw);
  let vx = (fx * mz + rx * mx), vz = (fz * mz + rz * mx);
  const vl = Math.hypot(vx, vz);
  if (vl > 1) { vx /= vl; vz /= vl; }
  vx *= speed; vz *= speed;
  me.moving = vl > 0.05;
  if (moveMods.dash) {
    const d = moveMods.dash;
    d.t += dt;
    if (d.t > d.dur) moveMods.dash = null;
    else { vx = d.dx * d.v; vz = d.dz * d.v; me.moving = true; }
  }

  // Horizontal move, axis-separated so we slide along walls.
  const dx = vx * dt, dz = vz * dt;
  if (dx) me.pos.x += dx * wallLimit(dx, 0);
  if (dz) me.pos.z += dz * wallLimit(0, dz);

  // Facing: the character always faces its heading (arrow keys / mouse turn it).
  me.facing = yaw;
  me.facing = Math.atan2(Math.sin(me.facing), Math.cos(me.facing));

  // Jump + gravity + ground snap
  const wantJump = (controls.consumeJump() || xrJump) && !typing && moveMods.jump && !moveMods.frozen;
  xrJump = false;
  if (me.onGround) airJumps = 0;
  if (wantJump && me.onGround) { me.velY = JUMP_V * moveMods.jumpPower; me.onGround = false; }
  else if (wantJump && airJumps < moveMods.jumps - 1) { airJumps++; me.velY = JUMP_V * 0.92 * moveMods.jumpPower; safe(() => minigames.airJump([me.pos.x, me.pos.y, me.pos.z])); }
  const prevY = me.pos.y;
  const wasGround = me.onGround;
  me.velY += GRAVITY * dt;
  me.velY = Math.max(me.velY, -50);
  me.pos.y += me.velY * dt;
  let g = null;
  try { g = world.getGroundHeight(me.pos.x, me.pos.z, prevY + STEP_UP + 0.01); } catch {}
  if (g != null && me.velY <= 0 && me.pos.y <= g) {
    me.pos.y = g; me.velY = 0; me.onGround = true;
  } else if (g != null && wasGround && me.velY <= 0 && me.pos.y - g < 0.35) {
    me.pos.y = g; me.velY = 0; me.onGround = true;   // stick to slopes / small steps down
  } else {
    me.onGround = false;
  }
  // Launch pads and bouncy mushrooms of the lobby map.
  if (me.onGround && !moveMods.frozen) { const up = world.boostAt?.(me.pos); if (up) { me.velY = up; me.onGround = false; } }

  if (me.pos.y < -30) {
    respawn();
    ui.toast('Respawned', 'info', 1500);
  }
}

function isTyping() {
  const a = document.activeElement;
  return !!a && (a.tagName === 'INPUT' || a.tagName === 'TEXTAREA' || a.tagName === 'SELECT');
}

// ---------- camera ----------
const camRay = new THREE.Raycaster();
const _target = new THREE.Vector3();
const _look = new THREE.Vector3();
let camDist = 4;

/** game.look: turn the view towards a point until the game stops asking for it. */
function followLook(dt) {
  if ((lookAt.t -= dt) <= 0 || !minigames.cur) { lookAt = null; return; }
  const [x, y, z] = lookAt.p, dx = x - camera.position.x, dy = y - camera.position.y, dz = z - camera.position.z, flat = Math.hypot(dx, dz);
  if (flat < 0.3) return;
  const s = 1 - Math.pow(1 - lookAt.k, Math.min(dt, 0.1) * 60), turn = Math.atan2(-dx, -dz) - controls.camYaw;
  controls.setYaw(controls.camYaw + Math.atan2(Math.sin(turn), Math.cos(turn)) * s);
  controls.pitch = clamp(controls.pitch + (Math.atan2(dy, flat) - controls.pitch) * s, -1.45, 1.45);
}

function updateCamera(dt) {
  if (isXR()) {
    rig.position.copy(me.pos);
    return;
  }
  if (lookAt) followLook(dt);
  const yaw = controls.camYaw, pitch = controls.pitch;
  if (fpNow) {
    const f = minigames.first;   // a roll dips the view, a fall drops it to the ground
    camera.position.set(me.pos.x, me.pos.y + EYE + (minigames.cur ? f.y : 0), me.pos.z);
    camera.rotation.set(clamp(pitch + (minigames.cur ? f.pitch : 0), -1.55, 1.55), yaw, minigames.cur ? f.tilt : 0, 'YXZ');
    return;
  }
  _target.set(me.pos.x, me.pos.y + 1.5, me.pos.z);
  _look.set(-Math.sin(yaw) * Math.cos(pitch), Math.sin(pitch), -Math.cos(yaw) * Math.cos(pitch));
  if (camMode?.mode === 'shoulder') { updateShoulderCamera(dt, yaw, pitch); return; }
  let want = camMode ? camMode.dist * (controls.zoom / 4) : controls.zoom;
  // Simple camera collision: pull in if something is between the head and the camera.
  const meshes = world.collisionMeshes;
  if (Array.isArray(meshes) && meshes.length) {
    camRay.set(_target, _look.clone().negate());
    camRay.far = want + 0.3;
    camRay.near = 0;
    try {
      const hits = camRay.intersectObjects(meshes, false);
      if (hits.length) want = Math.max(0.6, Math.min(want, hits[0].distance - 0.3));
    } catch {}
  }
  // Pull in fast, ease out slowly.
  camDist = want < camDist ? want : camDist + (want - camDist) * Math.min(1, dt * 4);
  camera.position.copy(_target).addScaledVector(_look, -camDist);
  // Never let the camera sink below the player's feet when looking up.
  if (camera.position.y < me.pos.y + 0.3) camera.position.y = me.pos.y + 0.3;
  camera.lookAt(_target);
}

// Over-the-shoulder camera for shooting games: the center of the screen is exactly where the player looks.
const _right = new THREE.Vector3();
function clearDistance(from, dir, dist, pad) {
  const meshes = world.collisionMeshes;
  if (!Array.isArray(meshes) || !meshes.length) return dist;
  camRay.set(from, dir); camRay.near = 0; camRay.far = dist + pad;
  try {
    const hits = camRay.intersectObjects(meshes, false);
    if (hits.length) return Math.max(0, Math.min(dist, hits[0].distance - pad));
  } catch {}
  return dist;
}
let shoulder = 0.6;
function updateShoulderCamera(dt, yaw, pitch) {
  _target.y += camMode.up;
  const side = camMode.side, s = Math.sign(side) || 1;
  _right.set(Math.cos(yaw) * s, 0, -Math.sin(yaw) * s);
  const sideFree = clearDistance(_target, _right, Math.abs(side), 0.22);
  shoulder = sideFree < shoulder ? sideFree : shoulder + (sideFree - shoulder) * Math.min(1, dt * 6);
  _target.addScaledVector(_right, shoulder);
  const want = Math.max(0.35, clearDistance(_target, _right.copy(_look).negate(), camMode.dist * clamp(controls.zoom / 4, 0.6, 1.6), 0.25));
  camDist = want < camDist ? want : camDist + (want - camDist) * Math.min(1, dt * 5);
  camera.position.copy(_target).addScaledVector(_look, -camDist);
  camera.rotation.set(pitch, yaw, 0, 'YXZ');
}
function applyShake() {
  const k = minigames.shake;
  if (!(k > 0.01) || isXR()) return;
  const t = performance.now() / 1000, a = k * k * 0.05 + k * 0.012;
  camera.rotateZ(Math.sin(t * 61) * a);
  camera.position.x += Math.sin(t * 73) * a * 1.5; camera.position.y += Math.sin(t * 89 + 1) * a * 1.5;
}

let idleT = 0;
function updateIdleCamera(dt) {
  idleT += dt * 0.08;
  const v = world.getIntroCamera ? safe(() => world.getIntroCamera(idleT / 0.08)) : null;   // seconds since the page opened
  if (v && Array.isArray(v.p) && Array.isArray(v.look)) { camera.position.fromArray(v.p); camera.lookAt(v.look[0], v.look[1], v.look[2]); return; }
  camera.position.set(Math.sin(idleT) * 14, 6, Math.cos(idleT) * 14);
  camera.lookAt(0, 1, 0);
}

// ---------- main loop ----------
let netAcc = 0, volAcc = 0;
function frame(render = true) {
  const now = performance.now();
  const dt = Math.min((now - lastFrameT) / 1000, 0.1);
  lastFrameT = now;

  if (joined && localAvatar) {
    if (!isXR() && !isTyping()) controls.update(dt);
    if (mapReady) updateMovement(dt);
    safe(() => localAvatar.setPose(me.pos, me.facing, me.moving && me.onGround, { air: !me.onGround, pitch: controls.pitch }));
    const level = voice ? (safe(() => voice.getLocalLevel()) || 0) : 0;
    safe(() => localAvatar.setMouth(level));
    if (me.id) ui.setTalking(me.id, level);
    ui.setMicLevel(level);
    if (firstPerson && fpNow !== !localAvatar.emote) applyView();
    safe(() => localAvatar.update(dt, camera));
    updateCamera(dt);

    netAcc += dt;
    if (netAcc >= 1 / NET_HZ) {
      netAcc %= 1 / NET_HZ;
      sendState();
      sendTalk(level);
    }
  } else {
    updateIdleCamera(dt);
  }

  volAcc += dt;
  const doVol = volAcc > 0.2;
  if (doVol) volAcc = 0;
  for (const [id, r] of remotes) {
    safe(() => r.avatar.update(dt, camera));
    if (doVol && voice) {
      // Everybody hears everybody, wherever they stand. Only between players of the same game that asks for it
      // ("voice": "proximity" in minigame.json, like Castle Wars) do voices fade with the distance.
      let v = 1;
      const game = minigames.sessionOf(me.id);
      if (game?.voice === 'proximity' && minigames.sessionOf(id) === game) {
        const o = r.avatar.object3D.position;
        v = clamp(1 - (Math.hypot(o.x - me.pos.x, o.y - me.pos.y, o.z - me.pos.z) - 2) / 20, 0, 1);
      }
      safe(() => voice.setPeerVolume(id, v));
    }
  }

  safe(() => world.focus?.(joined ? me.pos.x : 0, joined ? me.pos.y : 0, joined ? me.pos.z : 0));
  safe(() => world.update?.(dt, camera, worldPlayers()));
  safe(() => minigames.update(dt));
  safe(updateGates);
  if (!render) return;
  safe(applyShake);
  renderer.render(scene, camera);
}
const _wp = [];
function worldPlayers() {
  _wp.length = 0;
  if (joined) _wp.push({ p: [me.pos.x, me.pos.y, me.pos.z] });
  for (const r of remotes.values()) { const o = r.avatar.object3D.position; _wp.push({ p: [o.x, o.y, o.z] }); }
  return _wp;
}
renderer.setAnimationLoop(() => frame(true));

// Browsers stop animation frames in background tabs. If this player hosts a minigame, everybody else's
// enemies would freeze, so keep the simulation (not the drawing) going from a worker timer while hidden.
try {
  const ticker = new Worker(URL.createObjectURL(new Blob(['setInterval(() => postMessage(0), 50);'], { type: 'text/javascript' })));
  ticker.onmessage = () => { if (document.hidden && joined && performance.now() - lastFrameT > 40) frame(false); };
} catch (err) { console.warn('[main] background ticker unavailable', err); }

// ---------- misc ----------
window.addEventListener('resize', () => {
  camera.aspect = window.innerWidth / window.innerHeight;
  camera.updateProjectionMatrix();
  renderer.setSize(window.innerWidth, window.innerHeight);
});

document.addEventListener('visibilitychange', () => {
  if (document.visibilityState === 'visible') Promise.resolve().then(() => voice?.resumeAudio()).catch(() => {});
});

function safe(fn) {
  try { return fn(); } catch (err) { console.error(err); return undefined; }
}

// Debug handle for the console.
window.hangout = { scene, camera, renderer, world, me, remotes, net, emotes, get voice() { return voice; }, get avatar() { return localAvatar; } };
