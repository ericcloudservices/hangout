// gates.js — the minigame gates of the lobby: stand in one and a prompt offers to start (or join) that game.
// world.portalAt(p) says which gate a point is in; its id is the game's folder in minigames/.

/** initGates({ world, minigames, getPos, canUse }) -> update(), called once per frame. */
export function initGates({ world, minigames, getPos, canUse }) {
  const btn = document.createElement('button');
  btn.id = 'gate-prompt'; btn.type = 'button'; btn.className = 'hidden';
  const icon = document.createElement('i'), text = document.createElement('span'), title = document.createElement('b'), meta = document.createElement('small'), key = document.createElement('kbd');
  key.textContent = 'E'; text.append(title, meta); btn.append(icon, text, key);
  (document.getElementById('hud') || document.body).append(btn);

  let games = null, asked = 0, gate = null, label = '';
  const load = () => {
    if (performance.now() - asked < 10000 && asked) return;
    asked = performance.now();
    fetch('/api/minigames', { cache: 'no-store' }).then((r) => (r.ok ? r.json() : null)).then((l) => { if (Array.isArray(l)) games = l; }).catch(() => {});
  };
  const running = (url) => minigames.sessions.find((s) => { try { return new URL(s.url, location.href).pathname === url && new URL(s.url, location.href).origin === location.origin; } catch { return false; } });
  const go = () => {
    if (!gate) return;
    const g = gate, s = running(g.url);
    hide();
    if (s) minigames.join(s.id); else minigames.start(g.url, g.title);
  };
  const hide = () => { if (gate) { gate = null; label = ''; btn.classList.add('hidden'); } };

  btn.addEventListener('click', go);
  window.addEventListener('keydown', (e) => {
    if (e.code !== 'KeyE' || e.repeat || e.ctrlKey || e.metaKey || e.altKey || !gate) return;
    if (/^(INPUT|TEXTAREA|SELECT)$/.test(document.activeElement?.tagName || '')) return;
    e.preventDefault(); go();
  });

  return () => {
    const at = canUse() && !minigames.cur ? world.portalAt?.(getPos()) : null;
    if (!at) { hide(); return; }
    if (!games) { load(); return; }
    const g = games.find((x) => x && x.folder === at.id);
    if (!g) { hide(); return; }                               // this game is not installed on the server
    const s = running(g.url), n = s && Array.isArray(s.players) ? s.players.length : 0;
    const now = `${g.folder}|${s ? n : '-'}`;
    if (gate === g && label === now) return;
    gate = g; label = now;
    icon.textContent = g.icon || '🎲';
    title.textContent = `${s ? 'Join' : 'Play'} ${g.title || at.title}`;
    meta.textContent = s ? `${n} playing now` : g.minPlayers > 1 ? `Needs ${g.minPlayers} players` : `1 to ${g.maxPlayers || 8} players`;
    btn.classList.remove('hidden');
  };
}
