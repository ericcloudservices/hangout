# Round 3: shared contract (engine v3, games, skins, lobby)

Work happens in ONE shared checkout (`/home/user/vrgame`) by several people at once. Rules:

- Edit only files you own (table below). For a tiny change in someone else's file, use a small exact-string edit, never a rewrite.
- Never leave a served file broken (others are testing against the same folder). Run `node --check` after every edit.
- If someone else's module fails to load, wait a minute and retry before you investigate.
- No git commits, no pushes, no network installs. Do not touch `.git`. No new npm dependencies, no asset downloads: everything is procedural.
- Text shown to players: short, plain English. Nothing may use names, characters or art of an existing commercial game.

| Owner | Files |
|---|---|
| engine (lead) | `public/js/mgfx.js`, `public/js/minigames.js`, `public/minigame-sdk.js`, `public/js/main.js`, `public/js/controls.js`, `server/minigames.js`, `docs/MINIGAMES.md`, `README.md` |
| figures | `public/js/mgfigures.js` (new) |
| avatar | `public/js/avatar.js`, `public/js/ui.js`, `server/` avatar validation, the avatar/skin parts of `public/index.html` |
| lobby | `public/js/world.js`, `public/css/lobby.css` (new), join-screen parts of `public/index.html` |
| castle | `minigames/castle-wars/**` |
| zombies | `minigames/zombies/**` |

## Coordinates and basics
Meters, y up, a character faces -z at yaw 0; forward = (-sin yaw, 0, -cos yaw). Player: radius 0.35, height 1.7, eye 1.6, walks 3 m/s, runs 6 m/s,
jump velocity 7 m/s with gravity 20 (about 1.2 m high), steps up 0.5 m automatically, walks slopes up to about 45 degrees.
Ground is found by a ray from `feet + 0.5` downwards, so stacked floors and stairs (as ramps) just work. Walls are tested at 0.55 m and 1.2 m above the feet.
Minigame pages are ONE html file each (max 2 MB), sandboxed: no localStorage, no network, no three.js access. Everything below goes through the SDK.

## SDK v3 (adds to v2 in docs/MINIGAMES.md; `game.sdkVersion === 3`)

### Static worlds: `game.world.build(id, items)` / `game.world.remove(id)`
Merges many textured pieces into a few draw calls. Use it for ALL scenery; `world.add` only for things that change. Up to 6000 items per build, 12000 total.
Calling build again with the same id replaces it. Item:
`{ shape, p:[x,y,z] (center), size:[x,y,z], rot:[x,y,z]?, color:'#rrggbb', tex?, solid?, hide?, glow?, metal?, opacity? }`
- shape: `box sphere cylinder taper cone pyramid prism ring`. `taper` = cylinder narrower at the top; `prism` = gable roof with its ridge along x; `ring` lies flat.
- tex: `brick stone cobble wood grass dirt metal plaster tile roof sand snow marble cloth lava water paper`. Greyscale, tinted by `color`, tiled in world units. lava/water flow. Use light-ish colors.
- `solid: true` = players collide and stand on it. `hide: true` + `solid: true` = invisible wall or ramp. `glow` = unlit bright. `metal` = shiny.
- `{ shape:'fire', p, size:1, color:'#ffb347'?, light:true }` = flame (with flickering light); `{ shape:'light', p, color, intensity:20, dist:14 }` = lamp. Only the 6 lamps nearest the camera are lit, so place them where people look.
- The camera bumps into solids.

### Objects (`world.add/update/batch`)
- New shape `parts`: `{ shape:'parts', parts:[items without solid], size: scale }` = custom model (guns, swords, banners, doors, chests...) as one object. Works with attach, solid (bounding pieces collide), smooth, spin, bob, label.
- Attach option `fp:[x,y,z]`: where the item sits relative to the camera (x right, y up, -z forward) when its owner plays in first person. Give it for held weapons, e.g. `[0.28,-0.24,-0.55]`.
- Humanoids: see "Figures".

### Look and feel
- `game.env({ sky:[top,horizon,bottom], glow:'#hex' (sun/moon halo), stars:0..1, fog:[color, near, far], sun:{color,intensity,dir:[x,y,z]}, ambient:{sky,ground,intensity}, exposure?, weather:'snow'|'rain'|'ash'|'ember'|'leaf'|'spore'|null })`, `game.env(null)` = hangout default. Day in the hub is sun 2.4 / ambient 1.25; a readable night is about sun 0.7 (blue) / ambient 0.7.
- `game.fx(kind, opts)` or many at once `game.fx([[kind, opts], ...])`. Local to this screen: send your own message so others play it too.
  - bursts `blood gore goo spark dust smoke fire magic heal gold shock ice splinter rubble`: `{ p, color?, scale?, count?, dir?:[x,y,z], radius? }`. blood/gore/goo also leave puddles on the floor below.
  - `explosion {p, scale, color?}` (light, shake, ring), `ring {p, r, dur, color}` (shockwave), `warn {p, r, dur, color}` (filling danger circle; damage lands when it is full), `bolt {p, to, color}` (lightning), `lob {p, to, r: arc height, dur, scale, color, glow}` (thrown boulder/fireball, visual), `splat {p, scale, color}`, `muzzle {p, color}`, `num {p, text, color, scale}` (floating damage number), `shake {p?, amount}`.
  - `bullet {p, to, speed:85, color, scale, hit:'wall'|'flesh'|null}`: a glowing round that really flies from p to `to`, then sparks or bleeds.
- `game.sound(name, { p?, vol?, rate? })`, with p = positional: `pistol shotgun rifle cannon ray empty reload swing heavy slash clang parry thud hurt bow boom crash groan growl roar screech spit sizzle fire zap freeze coin buy deny heal board wood door horn fanfare bell death step thunder magic`.
- `game.music('camp'|'siege'|'boss'|'dread'|'horde'|null)`.
- `game.screen({ cross:'cross'|'dot'|'none', spread: px, color, hit: true|'kill'|'head' (hit marker), hurt: 0..1 (add blood on the screen edge), low: 0..1 (steady, low health), flash:'#hex', shake: 0..1 })`. The crosshair is ALWAYS the exact center of the screen.

### Camera and aiming
- `game.setCamera({ mode:'shoulder', side:0.6, up:0.15, dist:2.8, fov:70 })` = over-the-shoulder shooter camera; the center of the screen is where the player looks, up and down included. `game.setCamera({ mode:'chase', dist, fov })` = normal third person. `null` = default. Free look is off while a camera mode is set, and one click locks the mouse. First person (V key) keeps working.
- `tick` is `{ me, players, cam:{ p:[x,y,z], d:[x,y,z] } }`; `key` events also carry `cam` (exact at that moment). Aim = ray from `cam.p` along `cam.d`: ignore anything nearer than the player, find the point it hits, then fire from the muzzle toward that point.
- `game.setMove({ speed, frozen, jump, jumpPower:0..2 })`.

### HUD
`game.hud({ bars:[{label,value,max,color}], left:{big,small}, right:{big,small}, text, prompt, objective, boss:{name,value,max,color}, big, bigColor })`. All optional. `left/right` are cards beside the bars (points, ammo). `prompt` = "E: open door" under the crosshair. `objective` = top line. `boss` = wide bar on top. Cheap to call every tick (unchanged specs are skipped).

### Players' bodies
- `game.wear(playerId, { helmet:'full'|'horned'|null, armor:true, metal:'#hex', plume:'#hex', cape:'#hex' } | null)`: outfit over any avatar, on this screen. The knight visor opens while that player talks, so lip sync stays visible.
- `game.anim(playerId, name, opts)`: `roll {dir,duration}`, `slash {duration, style:'right'|'left'|'overhead'|'thrust'|'spin'}`, `stab {duration}`, `block {on}`, `aim {on, pitch}` (pitch in radians, + = up; call it again as it changes), `recoil {amount}`, `reload {duration}`, `drink {duration}`, `hit`, `downed {on}` (crawling, hurt), `die {on}` (lying), `cheer {duration}`.

### Sessions and sync
- The FIRST player in a session is the host (`game.isHost`); the host simulates, everybody else only shows what the host sends. Starting a game that is already running now joins the running one instead, so everyone is in the same world. Ticks keep coming (about 20 a second) when the tab is in the background.
- Limits: `game.send` 60 messages/s, 8 KB each. State 64 KB total. Combine things into one message.

## Figures (`shape:'humanoid'`)
`{ shape:'humanoid', p: feet, r, size: height in m, color: clothes, gear, pose, flash, smooth:true, label }`
gear (all optional): `body:'human'|'zombie'|'skeleton'|'beast'|'dragon'`, `bulk: 0.6..2` (width), `fat`, `armor`, `ragged`, `spikes`, `horns`, `hunch`, `weapon:'none'|'sword'|'greatsword'|'axe'|'mace'|'spear'|'dagger'|'scythe'|'staff'|'bow'`, `shield`, `helmet:false|true|'full'|'horned'|'hood'`, `crown`, `cape:'#hex'`, `wings:'#hex'`, and colors `skin metal shieldColor eyes` (glowing) `glow` (glowing patches/veins), `trim`.
beast = four-legged hound/wolf (size = shoulder height). dragon = big winged boss (size = height to the head when standing, wingspan about 2.6x).
poses: `idle walk windup attack block aim hurt dead` + `crawl climb cast roar charge stagger kneel sweep fly breathe`. Walking/running legs animate by themselves from movement speed. Changing `flash` flashes the figure and makes it flinch.

## Figures module interface (figures -> engine)
`mgfigures.js` exports `buildFigure({ color, size, gear }) -> { root: THREE.Group (origin at the feet, facing -z), height, update({ pose, speed, t, dt }), hit(t) }` plus `POSES` and `WEAPONS` (Sets).
Build it from `partsGroup(items)` / `mergeItems` in `mgfx.js` (merged, vertex-colored, shared materials), one merged mesh set per moving part, and cache geometry by gear so 40 identical soldiers share it. About 10 to 16 meshes per figure. Every mesh has `userData.sharedMat = true` and the engine never disposes them.

## Avatar module interface (avatar -> engine)
`avatar.playAnim(name, opts)` for all names above, `avatar.setOutfit(spec|null)`, `avatar.getHand('left'|'right')`, `avatar.setModel(urlOrSkin)` where built-in skins are the strings `skin:<name>` (`skin:devil`, ...), carried in the existing `avatar` field of the protocol. The engine resets outfit and held animations when a game closes.
