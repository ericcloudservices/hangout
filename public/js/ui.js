// ui.js — HUD: player list, chat, mic button, upload panel, help, status, toasts.
// All user-provided text goes through textContent (never innerHTML).

import { SkinPicker } from './skinpicker.js';

const $ = (id) => document.getElementById(id);

function el(tag, cls, text) {
  const e = document.createElement(tag);
  if (cls) e.className = cls;
  if (text != null) e.textContent = String(text);
  return e;
}

export async function fetchAssets() {
  try {
    const r = await fetch('/api/assets', { cache: 'no-store' });
    if (!r.ok) throw new Error('HTTP ' + r.status);
    const j = await r.json();
    return {
      avatars: Array.isArray(j.avatars) ? j.avatars : [],
      maps: Array.isArray(j.maps) ? j.maps : [],
    };
  } catch (err) {
    console.warn('[ui] /api/assets failed', err);
    return { avatars: [], maps: [] };
  }
}

export class UI {
  /**
   * handlers: getMe() -> { avatar, color }, onChat(text), onMicToggle(), onMicDevice(deviceId), onUseAvatar(url|null),
   * onSetMap(url|null), onToggleView(), onToggleHelp()
   */
  constructor(handlers = {}) {
    this.h = handlers;
    this.myId = null;
    this.players = new Map(); // id -> {li, nameEl, dot, peer}
    this._bindPanels();
    this._bindChat();
    this._bindMic();
    this._bindUpload();
    this._bindTopbar();
  }

  // ---------- generic ----------
  toast(text, type = 'info', ms = 5000) {
    const box = $('toasts');
    const t = el('div', 'toast ' + type, text);
    box.appendChild(t);
    requestAnimationFrame(() => t.classList.add('show'));
    const kill = () => { t.classList.remove('show'); setTimeout(() => t.remove(), 300); };
    t.addEventListener('click', kill);
    setTimeout(kill, ms);
    while (box.children.length > 5) box.firstChild.remove();
  }

  showHUD() {
    $('join').classList.add('hidden');
    $('hud').classList.remove('hidden');
  }

  isModalOpen() {
    return !$('upload').classList.contains('hidden') || !$('help').classList.contains('hidden');
  }

  toggleHelp(force) {
    const h = $('help');
    const show = force != null ? force : h.classList.contains('hidden');
    h.classList.toggle('hidden', !show);
    if (show) $('upload').classList.add('hidden');
  }

  toggleUpload(force) {
    const u = $('upload');
    const show = force != null ? force : u.classList.contains('hidden');
    u.classList.toggle('hidden', !show);
    if (show) {
      $('help').classList.add('hidden');
      this.refreshAssets();
      if (document.pointerLockElement) document.exitPointerLock?.();
    }
  }

  _bindPanels() {
    document.querySelectorAll('.panel-head[data-toggle]').forEach((head) => {
      head.addEventListener('click', () => {
        const panel = head.parentElement;
        panel.classList.toggle('collapsed');
      });
    });
    document.querySelectorAll('[data-close]').forEach((b) => {
      b.addEventListener('click', () => $(b.dataset.close).classList.add('hidden'));
    });
    // Collapse player list by default on small screens.
    if (window.matchMedia('(max-width: 700px)').matches) {
      $('players').classList.add('collapsed');
      $('chat').classList.add('collapsed');
    }
  }

  _bindTopbar() {
    $('btn-help').addEventListener('click', () => this.toggleHelp());
    $('btn-upload').addEventListener('click', () => this.toggleUpload());
    $('btn-view').addEventListener('click', () => this.h.onToggleView?.());
  }

  // ---------- connection ----------
  setConnection(state) {
    const c = $('conn');
    c.dataset.state = state;
    const text = { connecting: 'Connecting…', open: 'Connected', closed: 'Reconnecting…', idle: 'Offline' }[state] || state;
    $('conn-text').textContent = text;
    if (state !== 'open') $('ping').textContent = '';
  }

  setPing(ms) {
    $('ping').textContent = ms != null ? ms + ' ms' : '';
  }

  // ---------- players ----------
  setMyId(id) { this.myId = id; }

  clearPlayers() {
    this.players.clear();
    $('players-body').replaceChildren();
    this._count();
  }

  upsertPlayer(peer) {
    if (!peer || peer.id == null) return;
    let row = this.players.get(peer.id);
    if (!row) {
      const li = el('li', 'player');
      const swatch = el('i', 'swatch');
      const nameEl = el('span', 'pname');
      const you = el('span', 'you', '(you)');
      const talk = el('span', 'talk', '🔊');
      li.append(swatch, nameEl, you, talk);
      row = { li, swatch, nameEl, you, talk, peer: {} };
      this.players.set(peer.id, row);
      const list = $('players-body');
      if (peer.id === this.myId) list.prepend(li); else list.appendChild(li);
    }
    row.peer = { ...row.peer, ...peer };
    row.nameEl.textContent = row.peer.name || 'Guest';
    row.swatch.style.background = /^#[0-9a-f]{3,8}$/i.test(row.peer.color || '') ? row.peer.color : '#888';
    row.you.style.display = peer.id === this.myId ? '' : 'none';
    row.li.classList.toggle('me', peer.id === this.myId);
    this._count();
  }

  removePlayer(id) {
    const row = this.players.get(id);
    if (row) row.li.remove();
    this.players.delete(id);
    this._count();
  }

  getPlayerName(id) {
    return this.players.get(id)?.peer?.name;
  }

  setTalking(id, v) {
    const row = this.players.get(id);
    if (!row) return;
    const on = v > 0.08;
    if (row._on !== on) {
      row._on = on;
      row.li.classList.toggle('talking', on);
    }
  }

  _count() { $('player-count').textContent = String(this.players.size); }

  // ---------- chat ----------
  _bindChat() {
    const input = $('chat-input');
    $('chat-form').addEventListener('submit', (e) => {
      e.preventDefault();
      const text = input.value.trim().slice(0, 300);
      if (text) this.h.onChat?.(text);
      input.value = '';
      input.blur();
    });
    input.addEventListener('keydown', (e) => {
      if (e.key === 'Escape') { input.value = ''; input.blur(); }
      e.stopPropagation();
    });
    window.addEventListener('keydown', (e) => {
      const a = document.activeElement;
      const typing = a && (a.tagName === 'INPUT' || a.tagName === 'TEXTAREA' || a.tagName === 'SELECT');
      if (e.key === 'Escape' && !typing) {
        if (this.isModalOpen()) { this.toggleHelp(false); this.toggleUpload(false); }
      }
      if (typing || $('hud').classList.contains('hidden')) return;
      if (e.key === 'Enter') {
        e.preventDefault();
        $('chat').classList.remove('collapsed');
        if (document.pointerLockElement) document.exitPointerLock?.();
        input.focus();
      } else if (e.code === 'KeyM' && !e.ctrlKey && !e.metaKey) {
        this.h.onMicMute?.();
      }
    });
  }

  addChat(msg) {
    const log = $('chat-log');
    const line = el('div', 'chat-line');
    if (msg.id === 'system') {
      line.classList.add('system');
      line.textContent = String(msg.text ?? '');
    } else {
      const who = el('b', 'who', (msg.name || 'Guest') + ': ');
      const color = this.players.get(msg.id)?.peer?.color;
      if (color && /^#[0-9a-f]{3,8}$/i.test(color)) who.style.color = color;
      if (msg.id === this.myId) line.classList.add('mine');
      line.append(who, document.createTextNode(String(msg.text ?? '')));
    }
    if (msg.ts) {
      try { line.title = new Date(msg.ts).toLocaleTimeString(); } catch {}
    }
    const atBottom = log.scrollTop + log.clientHeight >= log.scrollHeight - 30;
    log.appendChild(line);
    while (log.children.length > 200) log.firstChild.remove();
    if (atBottom) log.scrollTop = log.scrollHeight;
  }

  addSystem(text) { this.addChat({ id: 'system', text, ts: Date.now() }); }

  // ---------- mic ----------
  _bindMic() {
    $('mic-btn').addEventListener('click', () => this.h.onMicToggle?.());
    $('mic-device').addEventListener('change', (e) => this.h.onMicDevice?.(e.target.value));
  }

  /** state: off | live | muted | error */
  setMicState(state, tooltip) {
    const b = $('mic-btn');
    b.classList.remove('off', 'live', 'muted', 'error');
    b.classList.add(state);
    const labels = { off: 'Mic off', live: 'Live', muted: 'Muted', error: 'Mic error' };
    $('mic-label').textContent = labels[state] || state;
    const tips = {
      off: 'Microphone off — click to enable',
      live: 'Microphone live — click to mute (M)',
      muted: 'Muted — click to unmute (M)',
      error: 'Microphone unavailable — click to retry',
    };
    b.title = tooltip || tips[state] || '';
    $('mic-device').disabled = state === 'error';
  }

  setMicLevel(v) {
    const bar = $('mic-meter').firstElementChild;
    const pct = Math.round(Math.min(1, Math.max(0, v)) * 100);
    if (this._lastPct !== pct) { bar.style.width = pct + '%'; this._lastPct = pct; }
  }

  setInputDevices(list, selected) {
    const sel = $('mic-device');
    const cur = selected ?? sel.value;
    sel.replaceChildren();
    sel.appendChild(new Option('Default mic', ''));
    (list || []).forEach((d, i) => {
      if (!d || !d.deviceId || d.deviceId === 'default') return;
      sel.appendChild(new Option(d.label || `Microphone ${i + 1}`, d.deviceId));
    });
    sel.value = [...sel.options].some((o) => o.value === cur) ? cur : '';
  }

  // ---------- upload / assets ----------
  _bindUpload() {
    $('upload-form').addEventListener('submit', (e) => {
      e.preventDefault();
      this._upload();
    });
  }

  _upload() {
    const file = $('upload-file').files?.[0];
    const status = $('upload-status');
    const actions = $('upload-actions');
    actions.classList.add('hidden');
    actions.replaceChildren();
    if (!file) { status.textContent = 'Choose a .glb file first.'; return; }
    if (!/\.glb$/i.test(file.name)) { status.textContent = 'Only .glb files (glTF Binary) are supported.'; return; }
    const kind = document.querySelector('input[name="kind"]:checked')?.value === 'map' ? 'map' : 'avatar';
    const name = $('upload-name').value.trim() || file.name.replace(/\.glb$/i, '');
    const fd = new FormData();
    fd.append('name', name);
    fd.append('file', file, file.name);

    const prog = $('upload-progress');
    const bar = prog.firstElementChild;
    prog.classList.remove('hidden');
    bar.style.width = '0%';
    status.textContent = 'Uploading…';
    $('upload-go').disabled = true;

    const xhr = new XMLHttpRequest();
    xhr.open('POST', '/api/upload?kind=' + kind);
    xhr.upload.onprogress = (ev) => {
      if (ev.lengthComputable) bar.style.width = Math.round((ev.loaded / ev.total) * 100) + '%';
    };
    xhr.onerror = () => {
      $('upload-go').disabled = false;
      status.textContent = 'Upload failed (network error).';
      prog.classList.add('hidden');
    };
    xhr.onload = () => {
      $('upload-go').disabled = false;
      prog.classList.add('hidden');
      let res = null;
      try { res = JSON.parse(xhr.responseText); } catch {}
      if (xhr.status !== 200 || !res || !res.ok || !res.url) {
        status.textContent = 'Upload failed: ' + ((res && res.error) || ('HTTP ' + xhr.status));
        return;
      }
      status.textContent = `Uploaded “${res.name || name}”.`;
      if ((res.kind || kind) === 'map') {
        const b = el('button', 'btn primary', 'Set as map for everyone');
        b.type = 'button';
        b.addEventListener('click', () => this.h.onSetMap?.(res.url));
        actions.appendChild(b);
      } else {
        const b = el('button', 'btn primary', 'Use as my avatar');
        b.type = 'button';
        b.addEventListener('click', () => { this.h.onUseAvatar?.(res.url); this.skins?.setValue(res.url); });
        actions.appendChild(b);
      }
      actions.classList.remove('hidden');
      $('upload-file').value = '';
      $('upload-name').value = '';
      this.refreshAssets();
    };
    xhr.send(fd);
  }

  async refreshAssets() {
    const { avatars, maps } = await fetchAssets();
    const fill = (ul, items, defaultLabel, onUse) => {
      ul.replaceChildren();
      const add = (label, url) => {
        const li = el('li');
        li.appendChild(el('span', 'aname', label));
        const b = el('button', 'btn small', 'Use');
        b.type = 'button';
        b.addEventListener('click', () => onUse(url));
        li.appendChild(b);
        ul.appendChild(li);
      };
      add(defaultLabel, null);
      items.forEach((a) => { if (a && a.url) add(a.name || a.url.split('/').pop(), a.url); });
    };
    const me = this.h.getMe?.() || {};
    this.skins = this.skins || new SkinPicker($('list-avatars'), { value: me.avatar, color: me.color, onPick: (u) => this.h.onUseAvatar?.(u) });
    this.skins.setColor(me.color);
    this.skins.value = me.avatar || null;
    this.skins.setUploads(avatars);
    fill($('list-maps'), maps, 'Default map', (u) => this.h.onSetMap?.(u));
    return { avatars, maps };
  }
}
