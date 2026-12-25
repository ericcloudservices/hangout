// skinpicker.js — choose a skin: a live preview and a card with a small picture for every skin and uploaded avatar.
// Used on the join screen and in the "Avatars & Maps" panel. One small off-screen renderer serves all pickers; it draws
// only while a picker is visible and is thrown away a little later.
import * as THREE from 'three';
import { Avatar } from './avatar.js';
import { SKINS, skinId } from './skins.js';

const CARD_W = 152, CARD_H = 156; // pixels of a card picture
const HERO_W = 300, HERO_H = 400;

// ---------- the studio: draws avatars for the pickers ----------
const studio = {
  renderer: null, scene: null, camera: null, model: null, idle: 0,

  open() {
    clearTimeout(this.idle);
    this.idle = setTimeout(() => this.close(), 8000);
    if (this.renderer) return true;
    if (this.broken) return false;
    try {
      const r = this.renderer = new THREE.WebGLRenderer({ antialias: true, alpha: true, preserveDrawingBuffer: true });
      r.setPixelRatio(1); r.setSize(HERO_W, HERO_H, false); r.setClearColor(0x000000, 0); r.autoClear = false; this.fresh = true;
    } catch (err) { console.warn('[skins] no preview', err); this.broken = true; return false; }
    const s = this.scene = new THREE.Scene();
    s.add(new THREE.HemisphereLight(0xe6f0ff, 0x6a5a70, 1.5));
    const key = new THREE.DirectionalLight(0xfff0dc, 2.6); key.position.set(-2.5, 4, -4);
    const rim = new THREE.DirectionalLight(0x9fb8ff, 2.2); rim.position.set(3, 3, 4);
    s.add(key, rim);
    this.camera = new THREE.PerspectiveCamera(26, 1, 0.1, 30);
    this.model = new Avatar({ name: '', isLocal: true, solo: true }); // poses for the card pictures
    this.model.nameTag.visible = false;
    return true;
  },

  close() {
    clearTimeout(this.idle);
    if (!this.renderer) return;
    this.model.dispose();
    this.renderer.dispose(); this.renderer.forceContextLoss?.();
    this.renderer = this.scene = this.camera = this.model = null;
  },

  /** Draw one avatar into a 2D canvas. yaw 0 = from the front. */
  shoot(avatar, canvas, { yaw = 0.42, y = 1.4, d = 2.65, pitch = 0.05 } = {}) {
    const r = this.renderer, c = this.camera, w = canvas.width, h = canvas.height;
    this.scene.add(avatar.object3D);
    c.aspect = w / h; c.updateProjectionMatrix();
    c.position.set(-Math.sin(yaw) * d, y + d * Math.sin(pitch), -Math.cos(yaw) * d); c.lookAt(0, y, 0);
    r.setViewport(0, 0, w, h); r.setScissor(0, 0, w, h); r.setScissorTest(true);
    r.clear(); r.render(this.scene, c);
    if (this.fresh) { this.fresh = false; r.clear(); r.render(this.scene, c); } // the very first clear is opaque
    this.scene.remove(avatar.object3D);
    const g = canvas.getContext('2d');
    g.clearRect(0, 0, w, h);
    g.drawImage(r.domElement, 0, r.domElement.height - h, w, h, 0, 0, w, h); // the viewport starts at the bottom left
  },
};

const el = (tag, cls, text) => { const e = document.createElement(tag); if (cls) e.className = cls; if (text != null) e.textContent = String(text); return e; };

export class SkinPicker {
  /**
   * box: container element. options: value, color, onPick(value|null) (user clicked a card),
   * select: a <select> that is kept in step (join form).
   */
  constructor(box, { value = null, color = '#4fa3ff', onPick = null, select = null } = {}) {
    this.box = box; this.color = color; this.onPick = onPick; this.select = select;
    this.value = value || null;
    this._loop = this._loop.bind(this);
    this.cards = new Map(); // value ('' = classic) -> { btn, canvas, drawn }
    box.classList.add('skinpick');
    this.stage = el('div', 'skinpick-stage');
    this.hero = el('canvas', 'skinpick-hero'); this.hero.width = HERO_W; this.hero.height = HERO_H; this.hero.setAttribute('aria-hidden', 'true');
    this.title = el('b', 'skinpick-name');
    this.stage.append(this.hero, this.title);
    this.grid = el('div', 'skinpick-grid'); this.grid.setAttribute('role', 'radiogroup'); this.grid.setAttribute('aria-label', 'Skin');
    box.replaceChildren(this.stage, this.grid);
    const [first, ...rest] = SKINS;
    this._card(`skin:${first.id}`, first.label); // the devil comes first
    this._card('', 'Classic');
    for (const s of rest) this._card(`skin:${s.id}`, s.label);
    if (select) for (const [v, c] of this.cards) if (v) select.appendChild(new Option(c.label, v));
    this.grid.addEventListener('keydown', (e) => this._keys(e));
    this.setValue(this.value, true);
    this.open();
  }

  _card(value, label, upload = false) {
    const btn = el('button', 'skin-card'); btn.type = 'button'; btn.dataset.skin = value; btn.setAttribute('role', 'radio'); btn.title = label;
    const canvas = el('canvas'); canvas.width = CARD_W; canvas.height = CARD_H;
    btn.append(canvas, el('span', null, label));
    if (upload) { btn.classList.add('upload'); btn.append(el('i', 'skin-letter', (label.trim()[0] || '?').toUpperCase())); }
    btn.addEventListener('click', () => { this.setValue(value); this.wave = true; this.onPick?.(value || null); });
    this.grid.appendChild(btn);
    this.cards.set(value, { btn, canvas, label, upload, drawn: '' });
  }

  _keys(e) { // arrow keys move through the cards, like radio buttons
    const d = { ArrowRight: 1, ArrowDown: 1, ArrowLeft: -1, ArrowUp: -1 }[e.key];
    if (!d) return;
    e.preventDefault(); e.stopPropagation();
    const all = [...this.grid.children], i = all.indexOf(document.activeElement);
    if (i >= 0) { const b = all[(i + d + all.length) % all.length]; b.focus(); b.click(); }
  }

  /** Uploaded avatars from /api/assets: [{ url, name }]. */
  setUploads(list) {
    const urls = new Set();
    for (const a of Array.isArray(list) ? list : []) {
      if (!a || typeof a.url !== 'string') continue;
      urls.add(a.url);
      if (this.cards.has(a.url)) continue;
      const label = String(a.name || a.url.split('/').pop());
      this._card(a.url, label, true);
      this.select?.appendChild(new Option(label, a.url));
    }
    for (const [v, c] of this.cards) if (c.upload && !urls.has(v)) { c.btn.remove(); this.cards.delete(v); }
    if (this.value && !this.cards.has(this.value)) this.value = null; // the file is gone
    this.setValue(this.value, true);
  }

  setValue(value, quiet = false) {
    const known = !value || this.cards.has(value) || !String(value).startsWith('skin:');
    this.value = known ? value || null : null;
    for (const [v, c] of this.cards) {
      const on = v === (this.value || '');
      c.btn.classList.toggle('on', on); c.btn.setAttribute('aria-checked', on ? 'true' : 'false'); c.btn.tabIndex = on ? 0 : -1;
      if (on && !quiet) c.btn.scrollIntoView?.({ block: 'nearest', inline: 'nearest' });
    }
    if (this.select) this.select.value = this.cards.has(this.value || '') ? this.value || '' : '';
    this.title.textContent = this.cards.get(this.value || '')?.label || '';
    if (this.actor && this.actorValue !== this.value) { this.actorValue = this.value; this.actor.setModel(this.value); }
    this.open();
  }

  setColor(color) {
    if (!color || color === this.color) return;
    this.color = color;
    this.actor?.setColor(color);
    clearTimeout(this._tint); this._tint = setTimeout(() => this.open(), 120);
  }

  get visible() { return !this.closed && this.box.isConnected && this.box.offsetParent !== null && !document.hidden; }

  /** (Re)start drawing. Stops by itself when the picker is hidden. */
  open() {
    if (this._raf || this.closed) return;
    this._raf = requestAnimationFrame(this._loop);
  }

  _loop(now) {
    this._raf = 0;
    if (!this.visible) { this.actor?.dispose(); this.actor = null; if (!this.closed && !this._wake) this._wake = setTimeout(() => { this._wake = 0; this.open(); }, 700); return; }
    if (!studio.open()) return;
    // one card picture per frame, so the page never stutters
    for (const [v, c] of this.cards) {
      const want = `${this.color}`;
      if (c.drawn === want || (c.upload && v !== this.value)) continue; // uploads can be big: only the chosen one is loaded
      if (c.upload) { if (this.actor?._modelKind !== 'custom' || this.actorValue !== v) continue; studio.shoot(this.actor, c.canvas, { d: 4.2, y: 1.05 }); c.btn.classList.add('ready'); } else {
        const m = studio.model;
        m.setColor(this.color); m.setModel(v || null);
        m.setPose([0, 0, 0], 0, false, { air: false, pitch: 0 }); m.update(0.02);
        studio.shoot(m, c.canvas);
      }
      c.drawn = want;
      break;
    }
    if (now - (this._last || 0) > 30) { // live preview, about 30 frames a second
      const dt = Math.min(0.05, (now - (this._last || now)) / 1000); this._last = now;
      if (!this.actor) {
        this.actor = new Avatar({ name: '', color: this.color, isLocal: true, solo: true }); this.actor.nameTag.visible = false;
        this.actorValue = this.value; this.actor.setModel(this.value);
      }
      if (this.wave) { this.wave = false; this.actor.playEmote(['wave', 'cheer', 'flex'][Math.floor(Math.random() * 3)]); }
      this.actor.setPose([0, 0, 0], 0, false, { air: false, pitch: 0 });
      this.actor.update(dt);
      studio.shoot(this.actor, this.hero, { yaw: 0.35 + Math.sin(now / 2600) * 0.35, y: 1.02, d: 5.1, pitch: 0.05 });
    }
    this.open();
  }

  /** For good (the join screen after joining). */
  close() {
    this.closed = true;
    cancelAnimationFrame(this._raf); clearTimeout(this._wake); clearTimeout(this._tint); this._raf = 0;
    this.actor?.dispose(); this.actor = null;
    studio.close();
  }
}

/** Short name of an avatar value, for messages. */
export const skinLabel = (value) => SKINS.find((s) => s.id === skinId(value))?.label || (value ? 'your own avatar' : 'Classic');
