# Minigames

Minigames are small extra games that players can start inside a Hangout room: tag, a coin hunt,
tic-tac-toe, a quiz… anything you can build as a web page. Click the gamepad button in the top bar to see
what's available, start one, or join one somebody else started.

## Why they are separate from the main game

- **Not part of the main game.** A minigame is just a web page (an `index.html` plus optional JS, CSS and
  images). The Hangout code doesn't change when you add, remove or edit one, so updates to the game never
  break your minigames and your minigames never break the game.
- **Nothing is uploaded through the game.** A minigame comes either from the host's `minigames/` folder or
  from a link to a website where its author hosts it (GitHub Pages, Netlify, their own server…).
- **Sandboxed.** Every player who joins loads the page into an `<iframe sandbox="allow-scripts">`. It runs in
  its own locked-down box: it cannot read or change the main game page, your cookies or saved settings, your
  microphone, or the server. It can only talk to the game through the small **SDK** below (send messages, keep
  shared state, place simple 3D objects, show a scoreboard…).
- **Opt-in.** When someone starts a game, everyone else sees "Alice started Tag — Join?". Nothing is loaded on
  your computer until you click **Join**.

## Playing

1. Click the gamepad button in the top bar.
2. **Running now** lists games other players have started, with how many are playing. Click **Join**.
3. **Games on this server** lists the host's installed minigames. Click **Start**: you join it, and everyone
   else gets a Join prompt.
4. **Start a minigame from a link**: paste a link like `https://yourname.github.io/my-minigame/` and press Start.
   Only do this with links from people you trust (see Security below).

While you're in a game, a small box in the top right shows its name, a **▣** button (show or hide the game's
panel) and **Leave**. You can be in one minigame at a time; joining another one leaves the current one.
Some games ("world games" like Tag) hide their panel and happen in the 3D world: you keep walking around
normally, and the game reads your position and keys.

## Installing a minigame on your server (host)

The host's minigames live in the `minigames/` folder next to `server/` (or the folder in the `MINIGAMES_DIR`
environment variable):

```
minigames/
  tag/
    index.html        ← required
    minigame.json     ← optional: title, description, icon, player counts
    game.js, style.css, sounds/… (anything else the page uses)
```

- **Install** = copy the folder in. **Uninstall** = delete it. No restart is needed: the list is read
  each time someone opens the Games menu.
- Folders whose name starts with `_` or `.` are not listed (handy for templates or drafts), and neither are
  folders without an `index.html`.
- `minigame.json` (all fields optional):

```json
{ "title": "Tag", "description": "One player is IT…", "icon": "🏃", "minPlayers": 2, "maxPlayers": 16 }
```

Add `"voice": "proximity"` if the voices of the players in this game should fade with the distance between them (Castle Wars
does). Without it everybody hears everybody at full volume.

Without it, the folder name is used as the title.

## Making your own minigame

A minigame is one HTML file. The game injects the SDK for you, so the global `Hangout` is always there.
Here is a complete game where everyone shares one counter:

```html
<!DOCTYPE html>
<html>
<head><meta charset="utf-8"><title>Clicker</title></head>
<body style="font-family: sans-serif; color: white; background: #1b2238">
  <h2>Shared clicker</h2>
  <button id="b">+1</button> <span id="n">0</span>
  <script>
    Hangout.ready().then((game) => {
      const show = () => { document.getElementById('n').textContent = game.state.count || 0; };
      show();
      game.on('state', show);                        // anyone changed it (me too)
      document.getElementById('b').onclick = () => game.setState('count', (game.state.count || 0) + 1);
      game.setPanel({ visible: true, width: 300, height: 200, position: 'right' });
    });
  </script>
</body>
</html>
```

### Trying it locally

Put it in the server's `minigames/my-clicker/index.html`, open the game in two browser windows (two players),
click the gamepad button and Start it from **Games on this server**. Edit, then Leave and Start again to reload it.

### Hosting it for free on GitHub Pages (so friends on other servers can play it)

1. Create a free account at <https://github.com> and click **New repository**. Name it e.g. `my-minigame`,
   make it **Public**, and tick "Add a README".
2. In the repository, click **Add file → Upload files**, drag in your `index.html` (and any other files),
   and click **Commit changes**.
3. Go to **Settings → Pages**. Under "Build and deployment", set **Source: Deploy from a branch**, branch
   **main**, folder **/ (root)**, and click **Save**.
4. Wait a minute. The page shows your link: `https://<your-username>.github.io/my-minigame/`.
5. In Hangout, click the gamepad button, paste that link into **Start a minigame from a link**, and press Start.

GitHub Pages automatically sends the `Access-Control-Allow-Origin: *` header (CORS), which the game needs to
load the page, so there is nothing else to set up. Netlify, Cloudflare Pages and `raw.githubusercontent.com`
also work. If you host it on your own server, make it send `Access-Control-Allow-Origin: *` or the game shows
a "did not allow it (CORS)" error.

Relative links in your page (`<script src="game.js">`, `<img src="img/coin.png">`) work as usual: the game
adds a `<base href>` pointing at your page's address.

## SDK reference

Everything is on the global `Hangout`. Call `Hangout.ready()` first; it resolves with the `game` object once
the game has connected (calls made earlier are queued).

### Info

```js
const game = await Hangout.ready();
game.me        // { id, name, color }          — you
game.session   // { id, title, url, startedBy: { id, name } }
game.isHost    // true for exactly one participant (the one who joined earliest); updates live
game.players   // [{ id, name, color }]        — everyone in THIS minigame; updates live
game.state     // { key: value }               — the shared state; updates live
```

The **host** is the earliest-joined participant still present. When the host leaves, the next one becomes
host (`'host'` event). Use the host for things only one client should do: starting rounds, placing coins,
deciding who won.

### Events

```js
game.on('players', (players) => {})               // someone joined or left this minigame
game.on('host', (isHost) => {})                   // I became (or stopped being) the host
game.on('message', (data, fromId) => {})          // from game.send() of another participant
game.on('state', (key, value, fromId) => {})      // shared state changed (value null = deleted)
game.on('tick', ({ me, players }) => {})          // 10×/s: me = { p:[x,y,z], r }, players = [{ id, name, p, r }]
game.on('key', ({ code, key, down }) => {})       // keyboard while the panel is hidden, e.g. code 'KeyE'
game.on('end', () => {})                          // the host ended the game
game.off('tick', fn)                              // remove a handler (or all handlers for that event)
```

`tick` includes **everyone in the room**, not only participants, including yourself. `p` is the position of
the feet in meters (y is up) and `r` is the facing angle in radians (0 = facing −z). Errors thrown in your
handlers are caught and logged, so one bug doesn't stop the other handlers.

### Talking to the other players

```js
game.send({ type: 'shoot', x: 1 })     // to all OTHER participants (≤ 8 KB, about 30/s max)
game.setState('scores', { [game.me.id]: 3 })   // stored on the server, sent to everyone incl. me
game.setState('scores', null)          // delete a key
```

- `send` is for quick events. Players who join later don't see old messages.
- `setState` is for things a late joiner must know (the board, the scores, the round's phase). It is kept
  on the server while the game runs, up to 64 KB in total. A new player receives the whole `game.state` at once.

### The 3D world

Each player's client draws the objects, and only for that player, so the game keeps players in sync itself
(usually: the host decides, puts it in `setState`, and everyone draws from the state).

```js
game.world.add('coin1', {
  shape: 'sphere',      // 'box' | 'sphere' | 'cylinder' | 'cone' | 'ring' | 'text'
  p: [2, 0.75, 4],      // CENTER of the object, in meters
  size: 0.5,            // meters: a number, or [width, height, depth]
  color: '#ffcc33',
  opacity: 1,           // 0..1
  label: 'Gold',        // optional text floating above it
  spin: 2,              // optional: turn around the vertical axis, radians per second
  bob: true,            // optional: float up and down
  glow: true,           // optional: emissive (glows)
  r: 0,                 // optional: yaw in radians
});
game.world.add('sign', { shape: 'text', p: [0, 3, -5], text: 'Round 2!', size: 0.6 }); // size = text height
game.world.update('coin1', { color: '#888888', spin: 0 });   // change some properties
game.world.attach('itMarker', playerId, 2.3);  // follow a player, 2.3 m above their feet (null = detach)
game.world.remove('coin1');
game.world.clear();
const y = await game.world.groundHeight(x, z); // ground height at x,z (null if there's no ground)
```

Sizes: a box is `[w, h, d]`; a sphere's `size` is its diameter; a cylinder or cone is `[diameter, height,
diameter]`; a ring is a flat hoop lying on the ground whose size is its outer diameter. Up to 300 objects.
All objects are removed when the player leaves or the game ends.

Default map: the plaza is centered on (0, 0, 0) with a fountain of radius ~3 in the middle; the open area is
about |x|, |z| < 14, and the ground is at y = 0. Hosts can load other maps, so use `groundHeight` to put things
on the floor: `p: [x, (await game.world.groundHeight(x, z)) + 0.5, z]`.

### Moving the player, panel, toasts, scoreboard

```js
game.teleport([0, 0, 8], Math.PI)       // move ME there, facing the given yaw (optional)
game.setPanel({ visible: true, width: 420, height: 480, position: 'center' })  // 'center' | 'right' | 'left'
game.setPanel({ visible: false })       // hide it: a "world game" played by walking around
game.setPanel({ close: 'hide' })        // the ✕ only hides the panel (good for a shop); 'leave' (default): it leaves the game
game.toast('You are IT!')               // a short message at the top of the screen
game.scoreboard([{ name: 'Alice', score: 3 }, { name: 'Bob', score: 1 }])  // small HUD table; null hides it
game.leave()                            // close the game for me
game.end()                              // host only: end it for everyone
```

The panel is visible by default (right side, 420×480). Players can also hide or show it with ▣ (your page
gets a `'panel'` event `{ visible }`). While it's hidden, the page keeps running but the browser may slow
down `requestAnimationFrame`, so use `tick` or `setInterval` for game logic.

### SDK v2: action games (solid worlds, figures, combat input)

Added for **Castle Wars** and **Zombies** (`minigames/castle-wars/`, `minigames/zombies/`), and available to every minigame. Check `game.sdkVersion >= 2`.

**New world object props** (for `world.add` / `world.update`):

| Prop | Meaning |
|---|---|
| `solid: true` | Players collide with it and can stand on it (walls, floors, ramps). The camera also bumps into it. |
| `rot: [x, y, z]` | Rotation in radians (order YXZ). Tilt a box with `rot: [-0.4, 0, 0]` to make a ramp; slopes up to about 45° are walkable. |
| `dir: [x, y, z]` | Point the object's long (Y) axis along a direction, e.g. an arrow along its velocity. |
| `vel: [x, y, z]` | The game moves the object by this velocity every frame (projectiles), so you only add and remove it. |
| `smooth: true` | Position and yaw updates glide instead of jumping. Send updates about 10 times a second. |
| `shape: 'humanoid'` | A simple animated figure; `p` is its feet. `size` = height in m, `color` = clothes. `gear: { weapon: 'sword'\|'axe'\|'bow'\|'spear'\|'none', shield, helmet (true, or 'full' for a closed great helm), crown, fat, eyes: '#hex' (glowing), cape: '#hex', shieldColor, skin, metal }`. It walks automatically while it moves. |
| `pose` | Humanoid pose: `idle`, `walk`, `windup`, `attack`, `block`, `aim`, `hurt` or `dead`. |
| `flash` | Change this number to flash a humanoid white for a moment (hit feedback). |

**New calls:**

```js
game.world.batch([{ op: 'add', id: 'e1', props: {...} }, { op: 'update', id: 'e2', props: { p: [1, 0, 2] } }, { op: 'remove', id: 'x' }]);
game.world.attach(id, playerId, 0, { offset: [0.4, 1.0, -0.4], followYaw: true }); // in the player's local space: x right, y up, -z forward
// Hold it in a hand instead (moves with the arm; custom avatars without a hand bone use `offset`):
game.world.attach(id, playerId, 0, { hand: 'right', handOffset: [0, -0.28, -0.41], handRot: [-0.6, 0, 0], offset: [0.4, 1.0, -0.4], followYaw: true });
game.anim(playerId, 'slash', { duration: 0.42 }); // visual only, on THIS screen: 'slash', 'roll' { dir: [dx, dz] }, 'block' { on: true }, 'aim' { on: true } (arms forward holding a gun)
game.dash(dx, dz, distance, duration);   // a dodge roll / dash for MY player, with wall collision
game.setMove({ speed: 0.5, frozen: false, jump: true }); // slow down, freeze or stop jumping (reset when the minigame closes)
game.setTickRate(30);                    // 'tick' up to 30 times a second (default 10)
game.hud({ bars: [{ label: 'Health', value: 80, max: 100, color: '#e5484d' }], text: '...', big: 'YOU DIED', bigColor: '#ff4d4d' });
game.hud(null);                          // hide it
```

- While the panel is hidden, **mouse buttons** on the 3D view arrive as `key` events with `code` `'Mouse0'` (left) and `'Mouse2'` (right).
- Opening the panel frees the mouse, so buttons in it can be clicked right away.
- Players can use emotes in your game with **T**, except while the panel covers the middle of the screen. `game.setEmotes(false)` switches them off (Tic-tac-toe does).
- `game.anim` only changes what this screen shows. Send a message so the other players call it too (Castle Wars does this for swings, blocks and rolls).
- If the minigame used `teleport`, the player is put back at the hangout's spawn point when they leave it.

### SDK v3: textured worlds, effects, sound, aiming and outfits

Check `game.sdkVersion >= 3`. Castle Wars and Zombies are built on it.

**Scenery.** `game.world.build(id, items)` merges thousands of textured pieces into a few draw calls; the same id again replaces them and `game.world.remove(id)` removes them. Use it for everything that doesn't move.

```js
game.world.build('hall', [
  { shape: 'box', p: [0, 99.5, 0], size: [40, 1, 40], color: '#8a8478', tex: 'cobble', solid: true },
  { shape: 'taper', p: [5, 102, 5], size: [1.2, 4, 1.2], color: '#b8b0a0', tex: 'stone', solid: true },
  { shape: 'box', p: [0, 101.5, 8], size: [2, 3, 0.2], solid: true, hide: true },   // invisible wall
  { shape: 'fire', p: [5, 104.3, 5], size: 1 },                                      // torch with light
  { shape: 'light', p: [0, 104, 0], color: '#ffe0b0', intensity: 25, dist: 16 },
]);
```

- shapes `box sphere cylinder taper cone pyramid prism ring`; `size` is `[x, y, z]`, `rot` is `[x, y, z]` radians.
- `tex`: `brick stone cobble wood grass dirt metal plaster tile roof sand snow marble cloth lava water paper` (grey, tinted by `color`).
- also `solid`, `hide`, `glow`, `metal`, `opacity`. The six lamps nearest the camera give real light.

**Models.** `game.world.add(id, { shape: 'parts', parts: [items], p, r, size })` makes one object from many pieces (a gun, a door, a banner). It can be attached to a hand; `fp: [0.28, -0.24, -0.55]` in the attach options places it in front of the camera in first person (x right, y up, -z forward), `fpRot: [x, y, z]` turns it there and `fpScale` changes its size. Swings, blocks, recoil and reloads move it by themselves.

**Figures.** `shape: 'humanoid'` gear also takes `body: 'human'|'zombie'|'skeleton'|'beast'|'dragon'`, `bulk`, `armor`, `ragged`, `spikes`, `horns`, `hunch`, `wings`, `glow`, `trim`, `helmet: 'horned'|'hood'`, `offhand: 'wine'` (a glass in the left hand) and weapons `greatsword mace dagger scythe staff`. More poses: `crawl climb cast roar charge stagger kneel sweep fly breathe`.

**Look and sound** (only on this screen; send a message so that others play it too):

```js
game.env({ sky: ['#0b1030', '#2a3560', '#151826'], glow: '#cfe0ff', stars: 1, fog: ['#20284a', 15, 80],
  sun: { color: '#9db8ff', intensity: 0.7, dir: [-10, 20, -14] }, ambient: { sky: '#6f86c8', ground: '#3a3040', intensity: 0.7 }, weather: 'snow' });
game.fx('blood', { p });                                  // gore goo spark dust smoke fire magic heal gold shock ice splinter rubble explosion
game.fx([['muzzle', { p }], ['bullet', { p, to, hit: 'wall' }]]);  // a round that really flies; hit: 'wall' | 'flesh'
game.fx('warn', { p, r: 3, dur: 1.2 });                   // danger circle that fills up
game.fx('lob', { p, to, r: 8, dur: 1.4, scale: 0.8 });    // thrown boulder; also ring bolt splat num shake
game.sound('rifle', { p });                               // see SOUND_NAMES in public/js/mgfx.js
game.music('boss');                                       // camp siege boss dread horde, or null
game.screen({ cross: 'cross', spread: 8, hit: 'head', hurt: 0.4, low: 0, flash: '#ffffff', shake: 0.3 });
```

**Aiming.** `game.setCamera({ mode: 'shoulder' })` is an over-the-shoulder camera; the crosshair is always the exact center of the screen. `tick` and `key` events carry `cam: { p, d }`: shoot along that ray, ignore what is nearer than the player, and fire from the muzzle to the point it hits. `game.setCamera(null)` goes back to normal. `game.look([x, y, z], 0.3)` turns my view towards a point; call it on every tick for as long as it should hold (the Auto Aim of Zombies does).

**Outfits and moves.** `game.wear(playerId, { helmet: 'full', armor: true, metal, plume, cape })` dresses a player's avatar on this screen (the visor lifts while they talk). `tier: 0..3` makes the armor richer (gold, spikes, a ring of light) and `glow: '#66e0ff'` is the color of its shining parts. `game.anim` also knows `stab recoil reload drink hit downed die cheer`, `slash` has `style: 'right'|'left'|'overhead'|'thrust'|'spin'`, and `aim` takes a `pitch`. `game.setMove` also takes `jumpPower` and `jumps` (2 = double jump, at most 3).

**HUD.** `game.hud({ bars, left: { big: 1250, small: 'points' }, right: { big: '24/180', small: 'Carbine' }, prompt: 'E: open', objective: 'Find 3 fuses', boss: { name, value, max }, text, big })`.

**Keeping everybody in sync.** Let the host simulate and send snapshots 10 to 15 times a second; everybody else only draws them. Starting a game that is already running joins the running one, and ticks keep coming when the host's tab is in the background. Drive your logic from `tick` and `performance.now()`, not from `requestAnimationFrame`.

### Example: a tiny world game (tag marker)

```js
const game = await Hangout.ready();
game.setPanel({ visible: false });
game.world.add('it', { shape: 'cone', p: [0, 0, 0], size: [0.4, 0.5, 0.4], color: '#ff3355', glow: true });
game.on('state', (key, it) => { if (key === 'it') game.world.attach('it', it, 2.3); });
if (game.isHost && !game.state.it) game.setState('it', game.me.id);
if (game.state.it) game.world.attach('it', game.state.it, 2.3);
game.on('tick', ({ me, players }) => {
  if (game.state.it !== game.me.id) return;
  for (const p of players) {
    if (p.id === game.me.id || !game.players.some((q) => q.id === p.id)) continue;
    if (Math.hypot(p.p[0] - me.p[0], p.p[2] - me.p[2]) < 1.2) { game.setState('it', p.id); break; }
  }
});
```

See the folders in `minigames/` for complete games, and `minigames/_template` as a starting point.

## Limits

| What | Limit |
|---|---|
| Games running at once (per server) | 10 |
| Minigames one player can be in | 1 |
| `game.send` message size / rate | 8 KB / about 60 per second (extra ones are dropped) |
| Shared state (`setState`) | 64 KB in total per game; keys up to 100 characters |
| Title | 60 characters |
| Link length | 500 characters; must start with `http://` or `https://` (or be a `/minigames/…` path) |
| World objects | 1200 per game, ids up to 64 characters |
| `world.build` pieces | 6000 per build, 12000 per game |
| Page size | 2 MB for the HTML file (scripts and images it loads are separate) |

A game ends when its host calls `game.end()` or when the last participant leaves or disconnects. Shared
state is not saved to disk: it is gone once the game ends or the server restarts.

## Security

- Minigames run in a sandboxed iframe **without** `allow-same-origin`: they can't read or change the main game,
  your cookies, saved settings or storage, and they don't get your microphone or camera. They only see what the
  SDK gives them: names, colors and positions of the players in the room, and the game's own messages and state.
- They are still real code running in your browser, so **only start or join games from people you trust**. A
  hostile page could show misleading content, use CPU, or send whatever it wants to the other participants.
- The server never downloads or runs minigame code. It only relays messages between participants (with size
  and rate limits) and keeps the small shared state.
- Starting a game from a link loads that website for every player who clicks Join, so that site sees their IP
  address (just like visiting it).
