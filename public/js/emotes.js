// emotes.js — wave, dance, cheer, sit… B (or the 😀 button) opens the wheel, 1 to 8 play an emote.
// In 3D minigames B and the numbers belong to the game: there T opens the wheel, and 1 to 8 work while it is open.
import { EMOTES, emoteById } from './skins.js';

const isTyping = () => { const a = document.activeElement; return !!a && (a.tagName === 'INPUT' || a.tagName === 'TEXTAREA' || a.tagName === 'SELECT' || a.isContentEditable); };

/**
 * net: Net, getAvatar(): local Avatar, canUse(): false before joining and in games on a page (Tic-Tac-Toe),
 * inGame(): a 3D minigame is running, onDone(): give the focus back to the game.
 */
export function initEmotes({ net, getAvatar, canUse, inGame = () => false, onDone = () => {} }) {
  const wheel = document.createElement('div');
  wheel.id = 'emote-wheel'; wheel.className = 'hidden'; wheel.setAttribute('role', 'menu'); wheel.setAttribute('aria-label', 'Emotes');
  const hub = document.createElement('div'); hub.className = 'emote-hub'; hub.textContent = 'Emotes'; wheel.appendChild(hub);
  EMOTES.forEach((e, i) => {
    const b = document.createElement('button');
    b.type = 'button'; b.className = 'emote'; b.dataset.emote = e.id; b.setAttribute('role', 'menuitem');
    const a = (i / EMOTES.length) * Math.PI * 2;
    b.style.setProperty('--x', Math.sin(a).toFixed(4)); b.style.setProperty('--y', (-Math.cos(a)).toFixed(4));
    const icon = document.createElement('span'); icon.textContent = e.icon;
    const label = document.createElement('small'); label.textContent = e.label;
    const key = document.createElement('kbd'); key.textContent = String(i + 1);
    b.append(icon, label, key);
    b.addEventListener('mouseenter', () => { hub.textContent = e.label; });
    b.addEventListener('mouseleave', () => { hub.textContent = 'Emotes'; });
    b.addEventListener('click', () => { play(e.id); toggle(false); });
    wheel.appendChild(b);
  });
  document.body.appendChild(wheel);
  const btn = document.getElementById('btn-emote');

  let last = 0, looping = null;
  const isOpen = () => !wheel.classList.contains('hidden');
  function toggle(on = !isOpen()) {
    if (on && !canUse()) return;
    if (on === isOpen()) return;
    wheel.classList.toggle('hidden', !on);
    btn?.classList.toggle('active', on);
    document.body.classList.toggle('emote-open', on);   // minigames.js keeps the keys away from the game
    if (on) document.exitPointerLock?.(); else onDone();
  }
  function stop() {
    if (!looping) return;
    looping = null;
    getAvatar()?.playEmote(null);
    net.send({ t: 'emote', e: null });
  }
  function play(id) {
    const e = emoteById(id), now = performance.now();
    if (!e || !canUse()) return;
    if (looping === id) { stop(); return; } // the same key again ends a dance
    if (now - last < 600) return;           // the server drops floods anyway
    last = now;
    getAvatar()?.playEmote(id);
    looping = e.loop ? id : null;
    net.send({ t: 'emote', e: id });
  }

  window.addEventListener('keydown', (e) => {
    if (e.ctrlKey || e.metaKey || e.altKey || e.repeat || isTyping() || !canUse()) return;
    if (e.code === 'KeyT' || (e.code === 'KeyB' && !inGame())) { toggle(); return; }
    if (e.key === 'Escape') { toggle(false); return; }
    const n = /^(?:Digit|Numpad)([1-8])$/.exec(e.code);
    if (n && (isOpen() || !inGame())) { play(EMOTES[n[1] - 1].id); toggle(false); return; }
    if (isOpen() && ['KeyW', 'KeyA', 'KeyS', 'KeyD', 'ArrowUp', 'ArrowDown', 'Space'].includes(e.code)) toggle(false);
  });
  btn?.addEventListener('click', () => { toggle(); btn.blur(); });
  document.addEventListener('pointerdown', (e) => { if (isOpen() && !wheel.contains(e.target) && e.target !== btn) toggle(false); });

  // Walking, jumping or starting a game ends a dance: tell the others once.
  setInterval(() => {
    if (isOpen() && !canUse()) toggle(false);
    if (looping && (!canUse() || getAvatar()?.emote !== looping)) stop();
  }, 200);

  return { play, toggle, get open() { return isOpen(); } };
}
