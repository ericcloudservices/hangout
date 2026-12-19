# HangoutVR — shared build spec (the contract between all modules)

A browser-based multiplayer social 3D space (in the spirit of VR social apps). Players open
`https://<laptop-ip>:8443/` in a browser, pick a name, optionally enable their mic, walk around
as simple avatars whose **mouths move when they talk**, and can **upload Blender creations
(exported as .glb)** to use as their avatar or as the shared map.

Root: `/home/user/vrgame`. Node 22, plain JS, **no build step**. `package.json` has `"type": "module"`.
Browser code is native ES modules, three.js loaded through an import map from the server
(no CDN; must work on a LAN without internet).

## File ownership (only edit your own files)

| Owner | Files |
|---|---|
| A — server | `package.json`, `server/**`, `scripts/**`, `README.md`, `.gitignore` |
| B — client app | `public/index.html`, `public/css/style.css`, `public/js/main.js`, `public/js/net.js`, `public/js/controls.js`, `public/js/ui.js` |
| C — 3D content | `public/js/avatar.js`, `public/js/world.js`, `public/js/assets.js`, `docs/BLENDER_GUIDE.md` |
| D — voice | `public/js/voice.js`, `docs/VOICE.md` |

## Import map (in index.html)

```html
<script type="importmap">
{ "imports": {
  "three": "/vendor/three/build/three.module.js",
  "three/addons/": "/vendor/three/examples/jsm/"
} }
</script>
```
The server serves `node_modules/three` at `/vendor/three`. three version: latest 0.17x+ from npm.

## Coordinates and conventions
- Y is up, meters. Avatar origin is at the **feet**. Avatar height ~1.7 m, eye height 1.6 m.
- `yaw` is radians around +Y. At yaw = 0 the avatar **faces -Z**. Moving "forward" at yaw `r` = direction `(-sin r, 0, -cos r)`.
- Colors are CSS hex strings like `"#4fa3ff"`.
- Mouth/talk level `v` is a number 0..1.

## HTTP API (server)
- `GET /` → `public/index.html`; everything in `public/` is served statically.
- `GET /vendor/three/...` → `node_modules/three/...`
- `GET /uploads/avatars/<file>.glb`, `GET /uploads/maps/<file>.glb` → uploaded files.
- `POST /api/upload?kind=avatar|map` multipart/form-data, field `file` (a `.glb`), optional field `name`.
  Server checks the GLB magic bytes (`glTF`), stores it as `<sha1-12>.glb`, and records the name.
  Size limit: env `MAX_UPLOAD_MB`, default 100.
  → `200 {"ok":true,"url":"/uploads/avatars/ab12cd34ef56.glb","name":"My Robot","kind":"avatar"}`
  → `400 {"ok":false,"error":"..."}` on bad input.
- `GET /api/assets` → `{"avatars":[{"url","name"}...],"maps":[{"url","name"}...]}` (newest first)
- `GET /api/config` → `{"iceServers":[...]}` (from env `ICE_SERVERS` JSON, default `[]`, since LAN needs no STUN)

## WebSocket protocol
URL: `(location.protocol==='https:'?'wss':'ws') + '://' + location.host + '/ws'`. All messages are JSON with a `t` field.
Positions `p` are `[x,y,z]` rounded to 2 decimals; `r` is yaw; `m` is 1 when walking, else 0.

Client → server
| msg | notes |
|---|---|
| `{t:"hello", name, color, avatar}` | first message. `avatar` is a URL or null. Server trims name (max 24 chars, default "Guest-NNN"). |
| `{t:"state", p, r, m}` | ~15 Hz |
| `{t:"talk", v}` | ~15 Hz while v changes noticeably, and once with 0 when it stops |
| `{t:"profile", name?, color?, avatar?}` | change name, color or avatar |
| `{t:"chat", text}` | max 300 chars |
| `{t:"setMap", url}` | url from `/uploads/maps/...` or null to go back to the default map |
| `{t:"signal", to, data}` | WebRTC signaling, relayed as-is |
| `{t:"ping", ts}` | the server replies `{t:"pong", ts}` |

Server → client
| msg | notes |
|---|---|
| `{t:"welcome", id, peers:[Peer...], map}` | `id` is a short string id; `peers` excludes yourself; `map` is the url or null |
| `{t:"join", peer:Peer}` | |
| `{t:"leave", id}` | |
| `{t:"state", id, p, r, m}` | relayed to everyone but the sender |
| `{t:"talk", id, v}` | relayed to everyone but the sender |
| `{t:"profile", peer:Peer}` | sent to everyone, including the sender |
| `{t:"chat", id, name, text, ts}` | sent to everyone, including the sender. System messages use id `"system"`. |
| `{t:"map", url, by}` | sent to everyone. `by` is the player name. |
| `{t:"signal", from, data}` | |
| `{t:"pong", ts}` | |
| `{t:"error", error}` | |

`Peer = {id, name, color, avatar, p:[x,y,z], r, m}`. The server keeps the last state per peer and
saves the current map to `data/state.json` so it survives restarts. Max players: env `MAX_PLAYERS`, default 32.

## Browser module APIs

### C: `public/js/assets.js`
```js
export async function loadGLB(url)              // cached; resolves to a fresh clone of gltf.scene (use SkeletonUtils.clone)
export function normalizeAvatar(root, targetHeight = 1.7) // scale to height, feet at y=0, centered on x/z, returns root
export function findMouthRig(root)              // returns { apply(v) } or null. See the mouth rules below
```
Mouth rules (documented for Blender users in `docs/BLENDER_GUIDE.md`), checked in this order:
1. A **shape key / morph target** whose name matches /mouth.?open|jaw.?open|viseme_aa|^aa$|^open$/i → set its influence to v.
2. A **bone** whose name matches /jaw/i → rotate it on its local X by up to ~0.35 rad * v.
3. An **object** whose name starts with "mouth" (case-insensitive) → scale its Y by `0.15 + 0.85*v` (base scale kept).
4. Otherwise null; avatar.js then adds a small floating generated mouth on the front of the head bounding box so talking is still visible.

### C: `public/js/avatar.js`
```js
export class Avatar {
  constructor({ name, color, avatarUrl = null, isLocal = false })
  object3D          // THREE.Group to add to the scene. Origin at feet
  async setModel(url)  // null → default primitive avatar (capsule body, sphere head, two eyes, a mouth that opens). On load failure, fall back to default
  setName(name); setColor(color)
  setTarget(p, r, moving)   // remote players: smooth interpolation toward it in update()
  setPose(p, r, moving)     // local player: apply immediately (p can be an array or a Vector3)
  setMouth(v)               // 0..1, smoothed in update()
  setTalking(v)             // alias of setMouth
  update(dt, camera)        // walk bob, gentle sway, idle breathing, mouth smoothing, interpolation; the name tag faces the camera
  setVisible(bool)          // used to hide your own avatar in first person
  dispose()
}
```
Very simple animation: when moving, a bob and a slight side-to-side tilt (with arm/leg swing for the default avatar); when idle, gentle breathing. Name tag = sprite with canvas text above the head, plus a small speaker indicator while talking.

### C: `public/js/world.js`
```js
export class World {
  constructor(scene)    // adds lights, sky color or gradient and fog
  async loadMap(url)    // null → default map: a large ground (~80 m) with a grid or checker texture, a few simple props (boxes, ramps, a stage), invisible boundary walls. Removes the previous map. On a load error it falls back to the default map and rethrows
  getSpawnPoint()       // THREE.Vector3; uses a map object named /^spawn/i if present, plus a small random offset
  getGroundHeight(x, z, fromY = 50)  // raycast down against map meshes → y or null
  raycastHorizontal(origin, dir, maxDist) // Vector3 origin and unit dir → distance or null (for walls)
  collisionMeshes      // array of meshes used for raycasts
}
```
Uploaded maps are used as-is: no rescale, Blender's +Z up becomes three.js +Y up via the glTF exporter. Use a BVH-free simple raycast, but merge or limit work so it stays fast (only test meshes, cache the list).

### D: `public/js/voice.js`
```js
export class Voice {
  constructor({ send, iceServers = [] })   // send(msgObject): sends {t:"signal", to, data} over the websocket
  setMyId(id)
  async enableMic(deviceId)   // getUserMedia with echoCancellation, noiseSuppression and autoGainControl; returns true or false and never throws. Works on getUserMedia failure (no mic, or not a secure context) by returning false and setting lastError
  disableMic()
  setMuted(bool); get muted; get micEnabled; lastError
  async listInputDevices()    // [{deviceId,label}]
  getLocalLevel()             // 0..1 smoothed mic loudness (0 if muted or disabled), cheap to call every frame
  addPeer(id)                 // called for each existing peer on welcome and for each join
  removePeer(id)
  handleSignal(from, data)
  setPeerVolume(id, vol)      // 0..1, main.js sets it from distance (spatial falloff)
  async resumeAudio()         // call from a user gesture (join click) to unlock autoplay
  dispose()
}
```
Mesh WebRTC (fine for ~2–10 people on a LAN). Connections are made for every peer, **even before the mic is
enabled**, so you can hear others without a mic. Recommended: the perfect negotiation pattern (polite = myId < peerId), with
an audio transceiver added up front and `replaceTrack` when the mic toggles, so no renegotiation is needed.
Remote audio plays through hidden `<audio autoplay playsinline>` elements. Mouth movement does **not** depend on analyzing
remote audio: each client sends its own mic level over the websocket as `talk`.

### B: client app (`main.js` and friends)
- Join screen: name, color picker, avatar choice (default plus uploaded avatars from `/api/assets`), "Join" button. The click
  calls `voice.resumeAudio()` and then tries `voice.enableMic()`, showing a non-blocking warning if it fails (for example plain http).
- Third-person camera by default (orbit behind the player, mouse drag or pointer lock to look, wheel to zoom), `V` toggles first person.
  WASD/arrows move, Shift runs, Space jumps (simple gravity using `world.getGroundHeight`, walls via `raycastHorizontal`).
  Touch: an on-screen joystick on the left and drag-to-look on the right.
- Optional WebXR: `VRButton` if `navigator.xr` is supported; left thumbstick moves.
- HUD: player list with talking indicators, chat box (Enter to focus), mic button (mute, unmute, device select), and
  an **Upload panel**: pick a .glb, choose "Avatar" or "Map", upload with a progress bar (XHR), then "Use as my avatar"
  (sends a profile message) or "Set as map for everyone" (sends setMap). It also lists existing uploads to pick from.
- Each frame: local level = `voice.getLocalLevel()` → own `avatar.setMouth`; send `talk` at ~15 Hz when it changes by more than 0.05.
  Send `state` at 15 Hz. Remote `talk` → `avatars[id].setMouth(v)`. Peer distance → `voice.setPeerVolume(id, clamp(1 - (d-2)/20, 0, 1))`.
- `net.js`: `export class Net extends EventTarget` or a small emitter, with auto-reconnect.

## Server deployment (A)
- `npm start` → `node server/index.js`. Env: `PORT` (default 8443, HTTPS), `HTTP_PORT` (default 8080: plain HTTP that redirects to HTTPS and is also usable as plain http where the mic won't work), `HOST` (default 0.0.0.0).
- HTTPS is needed for microphones on other machines (browsers allow getUserMedia only on https or localhost). On first
  run, generate a self-signed cert into `certs/` (with the `selfsigned` npm package or openssl) whose SANs include localhost, the hostname
  and every LAN IPv4 address. Or use `TLS_CERT`/`TLS_KEY` env paths if provided. `HTTPS=0` disables HTTPS.
- At startup, print the URLs to share: `https://192.168.x.y:8443`.
- `scripts/install.sh` (Debian/Ubuntu/Fedora friendly): installs Node 20+ if missing, runs `npm ci` or `npm install`, optionally opens firewall ports (ufw or firewalld) and
  installs a **systemd service** (`scripts/hangoutvr.service` template) so it starts on boot. Also add `scripts/uninstall.sh`.
- README: quick start, how friends join (same Wi-Fi, accept the cert warning once), playing over the internet (Tailscale, or
  router port-forwarding, or a Cloudflare Tunnel, with caveats), uploading from Blender (link to docs/BLENDER_GUIDE.md), and troubleshooting.
