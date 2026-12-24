# Hangout minigames

Minigames are small web pages that run **next to** Hangout, not inside its code. Nothing gets uploaded
through the game: a minigame is either a folder in the host's `minigames/` directory or a page hosted at a URL.
Each one runs in a sandboxed panel and talks to the game only through the `Hangout` SDK.

## Included games

| Folder | Players | What it is |
|---|---|---|
| `tictactoe/` | 2 (others watch) | Classic 3-in-a-row in a panel. Rematch swaps sides; scores carry over. |
| `coin-rush/` | 1+ | 15 gold coins appear on the plaza. Run into them. Most coins after 60 s wins. |
| `tag/` | 2+ | One player is IT (red marker overhead). Get within 1.5 m to pass it on, no tag-backs for 3 s. Least time as IT after 2 min wins. |
| `_template/` | any | A commented starter. Folders starting with `_` don't show in the Games menu. |

To **uninstall** a game, delete its folder. To **install** one, drop its folder in here. No restart needed.

## Make your own

1. Copy `_template/` to a new folder, e.g. `minigames/my-game/` (no leading `_`).
2. Edit `minigame.json`:
   ```json
   { "title": "My Game", "description": "One line about it", "icon": "🎯", "minPlayers": 1, "maxPlayers": 8 }
   ```
3. Write your game in `index.html`. The SDK is injected for you, so just start with
   `const game = await Hangout.ready();`. Other files (JS, CSS, images) next to it can be referenced with
   relative paths.
4. Remember the sandbox: no `localStorage`, cookies, `alert()` or `confirm()`. Keep anything shared in
   `game.setState(...)` so players who join late see it too, and let the host (`game.isHost`) make decisions.

### Test it

- **On the host's computer:** put the folder in the host's `minigames/` folder. It appears in the 🎲 Minigames menu (top bar) under "Games on this server".
  Start it, and have a friend click Join (or open a second browser window yourself).
- **From anywhere, without touching the host's computer:** put the folder in a GitHub repo and turn on
  GitHub Pages (Settings → Pages). Then open the 🎲 Minigames menu and paste
  `https://<you>.github.io/<repo>/my-game/` under "Start a minigame from a link". Other players see "<you> started My Game (<you>.github.io) — Join?"
  and load it only if they click Join. Any host that sends CORS headers works (GitHub Pages, Netlify, …).

## SDK cheat sheet

```js
const game = await Hangout.ready();
game.me, game.players, game.state, game.isHost
game.on('players' | 'host' | 'message' | 'state' | 'tick' | 'key' | 'end', handler)
game.send(data); game.setState(key, value)
game.world.add(id, { shape, p, size, color, glow, spin, bob, label }); game.world.attach(id, playerId, offsetY)
game.setPanel({ visible, width, height, position }); game.toast(text); game.scoreboard(rows)
game.leave(); game.end()
```

Full reference: [docs/MINIGAMES.md](../docs/MINIGAMES.md).
