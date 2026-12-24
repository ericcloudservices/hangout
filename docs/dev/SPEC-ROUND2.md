# Hangout — round 2 spec (contract between parallel agents)

Read SPEC.md first (the original contract, still valid). The code base is in /home/user/vrgame (git repo, branch main).
All agents work at the same time in the same folder. **Shared files (public/js/main.js, public/index.html,
public/js/ui.js, public/css/style.css, server/index.js, server/room.js) must only get small, surgical edits with
the Edit tool. Re-read just before each edit, since other agents are also editing them.** Put new code in your
own new files. Never rewrite a shared file wholesale. Don't edit README.md (the coordinator does). Don't run git commit.
Don't leave servers running. Use a unique port for tests (given per agent).

## Ownership
| Agent | Own files (create freely) | Allowed surgical edits |
|---|---|---|
| R — run anim + updates | `scripts/apply-updates.sh`, `updates/.gitkeep`, `docs/UPDATING.md` | `public/js/avatar.js`, `public/js/main.js` (only the local-avatar animation fix), `.gitignore` |
| S — sharing | `server/tunnel.js`, `public/js/share.js`, `docs/SHARING.md` | `server/index.js`, `server/config.js`, `package.json` (scripts and deps), `public/index.html` (one topbar button), `public/css/style.css` (append), `public/js/main.js` (import plus init lines), `scripts/install.sh`, `scripts/hangout.service` |
| M — minigame platform | `server/minigames.js`, `public/js/minigames.js`, `public/minigame-sdk.js`, `docs/MINIGAMES.md` | `server/room.js` (hook mg messages, include sessions in welcome), `server/index.js` (static /minigames, /api/minigames), `public/index.html` (one topbar button), `public/css/style.css` (append), `public/js/main.js` (import, init, per-frame update, message routing) |
| G — example minigames | everything under `minigames/**` | none |

Test ports: R 31443/31080, S 32443/32080, M 33443/33080, G 34443/34080 (with `PORT=.. HTTP_PORT=..`).

## Minigames: design
Minigames are **separate from the main game** and never uploaded to the server through the game. A minigame is a
small web page (an HTML file plus optional JS and assets) that uses the Hangout minigame SDK. It comes from one of two places:
1. **The host's `minigames/` folder**: `minigames/<folder>/index.html` plus an optional `minigames/<folder>/minigame.json`
   `{ "title": "...", "description": "...", "icon": "🎯", "minPlayers": 1, "maxPlayers": 8 }`. These are listed in the
   game's Games menu. They are not part of the main game code, and you add or remove a folder to install or uninstall one.
2. **Any URL** where a player hosts their own minigame (GitHub Pages, Netlify, their own server…). In the Games menu a
   player pastes the URL to start it. Other players see "<name> started <title> (<hostname>) — Join?" and only load it if they click Join.

### Loading and sandboxing (client, M)
`public/js/minigames.js` does `fetch(url)` (cross-origin needs CORS; GitHub Pages and raw.githubusercontent.com send
`Access-Control-Allow-Origin: *`; on failure, show a clear error) → HTML text. It injects
`<base href="URL">` plus an inline `<script>` holding the SDK source (fetched once from `/minigame-sdk.js`) as the
first children of `<head>`, then puts it in an `<iframe sandbox="allow-scripts" srcdoc=...>` (NO allow-same-origin, so the
minigame cannot touch the main game, cookies or storage). Communication uses postMessage only; the parent checks
`event.source === iframe.contentWindow`. Minigame URLs must be `http(s)://...` or a path starting with `/minigames/`.
One iframe per joined session. The iframe lives in a panel overlay that the minigame can show or hide (hidden = a 3D "world" game).

### SDK API (inside the minigame page): global `Hangout`
```js
const game = await Hangout.ready();
// game.me = {id, name, color}; game.session = {id, title, url, startedBy}; game.isHost (bool, updates)
// game.players = [{id, name, color}] participants in this session (live); game.state = {} shared state (live)
game.on('players', (players) => {})            // a participant joined or left
game.on('host', (isHost) => {})                // host changes when the host leaves (oldest remaining participant)
game.send(data)                                // JSON-serialisable, ≤ 8 KB, to all OTHER participants
game.on('message', (data, fromId) => {})
game.setState(key, value)                      // shared per-session state stored on the server (≤ 64 KB total), broadcast to everyone incl. sender
game.on('state', (key, value, fromId) => {})
game.on('tick', ({ me: {p:[x,y,z], r}, players: [{id, name, p, r}] }) => {})  // 10 Hz positions of everyone in the ROOM (not just participants)
game.on('key', ({ code, down }) => {})         // keyboard events from the main page while the panel is hidden (the player still moves normally)
game.on('end', () => {})                       // session ended
// World: local-only 3D objects, per client; the minigame keeps clients in sync itself via state/messages. Removed when the minigame closes.
game.world.add(id, { shape: 'box'|'sphere'|'cylinder'|'cone'|'ring'|'text', p:[x,y,z], size: number | [x,y,z],
                     color: '#hex', opacity: 1, label: 'text above it', spin: radiansPerSec, bob: true, glow: false, text: 'for shape text' })
game.world.update(id, partialProps); game.world.remove(id); game.world.clear()
game.world.attach(id, playerId, offsetY)       // make an object follow a player (e.g. an "IT" marker above the head); playerId null detaches
const y = await game.world.groundHeight(x, z)  // y or null
game.teleport([x,y,z], yaw)                    // moves MY player
game.setPanel({ visible: true, width: 420, height: 480, position: 'center'|'right'|'left' })
game.toast(text)
game.scoreboard([{ name, score }] | null)      // small HUD table while the game is joined
game.leave()                                   // close it for me
game.end()                                     // host only: end it for everyone
```
SDK message envelope: `{ __hangout: 1, type, ... }` both ways. Requests that need a reply carry `reqId`.
`Hangout.ready()` resolves after the parent sends `init`.

### Server protocol additions (M)
Client → server (all `t:"mg"`):
| msg | effect |
|---|---|
| `{t:"mg", a:"start", url, title}` | create a session `{id, url, title, startedBy:{id,name}, players:[starterId], state:{}}`; the starter auto-joins; broadcast the sessions list |
| `{t:"mg", a:"join", sid}` / `{a:"leave", sid}` | update participants; send the joiner `{t:"mg", a:"joined", sid, session, state, players}`; tell participants `{a:"players", sid, players, host}` |
| `{t:"mg", a:"end", sid}` | only the current host: broadcast `{a:"ended", sid}` and delete it |
| `{t:"mg", a:"msg", sid, data}` | relay to other participants `{t:"mg", a:"msg", sid, from, data}` (size ≤ 8 KB, rate-limited ~30/s) |
| `{t:"mg", a:"state", sid, key, value}` | store (total ≤ 64 KB) and send to all participants `{a:"state", sid, key, value, from}` |
Server → all: `{t:"mg", a:"sessions", sessions:[{id, url, title, startedBy:{id,name}, players:[ids], host}]}` on any change.
`welcome` gains `minigames: [sessions]`. A session is deleted when its last participant leaves (or disconnects). Max 10 sessions.
Host = the earliest-joined participant still present. `GET /api/minigames` → `[{folder, url:"/minigames/<folder>/", title, description, icon, minPlayers, maxPlayers}]`;
it lists folders that have an index.html, skipping names starting with `_` or `.`. `/minigames/` is served statically with CORS `*` and no-cache.

### Default map facts (for G)
Y-up, meters. The plaza is centered on the origin; the fountain is at (0,0,0), radius ~3 (avoid). The default spawn is around (0,0,8). The open plaza
area is roughly |x|,|z| < 14; the stage is to the north (negative z, around z ≈ -14), the platforms east and west. The ground is y = 0 on the plaza.
Use `game.world.groundHeight` to place objects on uploaded maps.

## Sharing (S)
- `npm run share` (= start the server with `TUNNEL=1`). The server spawns `cloudflared tunnel --url <origin> --no-autoupdate`
  (origin `https://localhost:PORT` plus `--no-tls-verify` when HTTPS is on, else `http://localhost:HTTP_PORT`), finds the binary in PATH,
  /opt/homebrew/bin or /usr/local/bin, parses the `https://*.trycloudflare.com` URL from its output, restarts it if it exits, prints a big banner,
  copies the link to the clipboard (pbcopy, wl-copy, xclip, xsel or clip.exe; best effort), and saves it to `data/share-url.txt`.
  If cloudflared is missing, print install hints (brew install cloudflared; Debian/Ubuntu apt instructions) and keep running LAN-only.
- `PUBLIC_URL` env: a fixed public URL (Tailscale Funnel or a Cloudflare named tunnel) shown instead of the quick tunnel.
- `GET /api/share` → `{ public: url|null, lan: [urls], kind: "quick-tunnel"|"fixed"|null }`.
- In game: a 🔗 "Invite" topbar button opens a modal with the public link (big, with a Copy button), a QR code (scan with a phone) and the LAN links.
  The QR code is generated client-side or server-side (the `qrcode` npm package is fine, e.g. `GET /api/share/qr.svg` only for the current public or LAN URL).
- docs/SHARING.md explains that quick-tunnel links change on every restart and how to get a **permanent link**: Tailscale Funnel (free, stable
  `https://<machine>.<tailnet>.ts.net`; set PUBLIC_URL) or a Cloudflare named tunnel with your own domain. Also the Linux-laptop systemd setup.
