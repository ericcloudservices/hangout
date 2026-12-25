// controls.js — keyboard, mouse, wheel, pointer lock and touch input.
// Read state: moveX (-1..1, +right), moveZ (-1..1, +forward), run, jump, yaw, camYaw, pitch, zoom.
// yaw    = the direction the character faces (Left/Right arrows turn it; so does the mouse in locked mode).
// camYaw = the direction the camera looks. Locked mode (default): it follows yaw, so the camera stays
//          behind the character. Free look (C key): the mouse moves camYaw on its own.

const isTypingTarget = (el) => {
  if (!el) return false;
  const tag = el.tagName;
  return tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT' || el.isContentEditable;
};

export class Controls {
  constructor(dom, { onToggleView, onToggleHelp, onToggleFreeLook } = {}) {
    this.dom = dom;
    this.onToggleFreeLook = onToggleFreeLook;
    this.onToggleView = onToggleView;
    this.onToggleHelp = onToggleHelp;

    this.moveX = 0;
    this.moveZ = 0;
    this.run = false;
    this.jump = false;   // true while jump key held (main consumes with consumeJump)
    this.yaw = 0;
    this.camYaw = 0;
    this.freeLook = false;
    this.turnSpeed = 2.4;   // rad/s for the arrow keys
    this.pitch = -0.2;
    this.zoom = 4;
    this.minZoom = 1.2;
    this.maxZoom = 12;
    this.enabled = true;
    this.lookSensitivity = 0.0035;

    this._keys = new Set();
    this._jumpQueued = false;
    this._dragging = false;
    this._lastX = 0; this._lastY = 0;
    this._dragDist = 0;
    this._joy = null;    // {id, x0, y0, dx, dy}
    this._lookTouch = null;
    this._touchJump = false;

    this._bind();
    this._buildJoystick();
  }

  consumeJump() {
    const j = this._jumpQueued;
    this._jumpQueued = false;
    return j;
  }

  _bind() {
    this._onKeyDown = (e) => {
      if (isTypingTarget(document.activeElement)) return;
      if (e.ctrlKey || e.metaKey || e.altKey) return;
      const k = e.code;
      if (!this._keys.has(k)) {
        if (k === 'Space') this._jumpQueued = true;
        if (k === 'KeyV' && this.onToggleView) this.onToggleView();
        if (k === 'KeyH' && this.onToggleHelp) this.onToggleHelp();
        if (k === 'KeyC' && !this.gameCamera) { this.setFreeLook(!this.freeLook); this.onToggleFreeLook?.(this.freeLook); }
      }
      this._keys.add(k);
      if (['Space', 'ArrowUp', 'ArrowDown', 'ArrowLeft', 'ArrowRight'].includes(k)) e.preventDefault();
      this._updateKeys();
    };
    this._onKeyUp = (e) => {
      this._keys.delete(e.code);
      this._updateKeys();
    };
    this._onBlur = () => { this._keys.clear(); this._updateKeys(); };

    window.addEventListener('keydown', this._onKeyDown);
    window.addEventListener('keyup', this._onKeyUp);
    window.addEventListener('blur', this._onBlur);

    // Mouse: drag-to-look; click (without drag) requests pointer lock.
    const dom = this.dom;
    dom.addEventListener('mousedown', (e) => {
      if (e.button !== 0 && e.button !== 2) return;
      this._dragging = true;
      this._dragDist = 0;
      this._lastX = e.clientX; this._lastY = e.clientY;
      // aiming games lock the mouse on the first press instead of on a click without dragging
      if (this.gameCamera && this.pointerLockOnClick && document.pointerLockElement !== dom) { try { dom.requestPointerLock?.(); } catch {} }
    });
    window.addEventListener('mousemove', (e) => {
      if (!this.enabled) return;
      if (document.pointerLockElement === dom) {
        // Browsers can report one fake jump (as big as the cursor position) right after the lock starts: ignore it.
        const mx = Math.abs(e.movementX), my = Math.abs(e.movementY);
        if (performance.now() - this._lockedAt < 150 && mx + my > 25) return;
        if (mx > window.innerWidth * 0.4 || my > window.innerHeight * 0.4) return;
        this._look(e.movementX, e.movementY);
      } else if (this._dragging) {
        const dx = e.clientX - this._lastX, dy = e.clientY - this._lastY;
        this._dragDist += Math.abs(dx) + Math.abs(dy);
        this._lastX = e.clientX; this._lastY = e.clientY;
        this._look(dx, dy);
      }
    });
    document.addEventListener('pointerlockchange', () => { this._lockedAt = performance.now(); });
    window.addEventListener('mouseup', (e) => {
      if (this._dragging && this._dragDist < 4 && e.target === dom && this.pointerLockOnClick && document.pointerLockElement !== dom) {
        try { dom.requestPointerLock?.(); } catch {}
      }
      this._dragging = false;
    });
    dom.addEventListener('contextmenu', (e) => e.preventDefault());
    dom.addEventListener('wheel', (e) => {
      e.preventDefault();
      const f = Math.exp(Math.sign(e.deltaY) * Math.min(Math.abs(e.deltaY), 200) * 0.0015);
      this.zoom = Math.min(this.maxZoom, Math.max(this.minZoom, this.zoom * f));
    }, { passive: false });

    // Touch
    dom.addEventListener('touchstart', (e) => this._touchStart(e), { passive: false });
    dom.addEventListener('touchmove', (e) => this._touchMove(e), { passive: false });
    dom.addEventListener('touchend', (e) => this._touchEnd(e), { passive: false });
    dom.addEventListener('touchcancel', (e) => this._touchEnd(e), { passive: false });
  }

  pointerLockOnClick = true;
  _lockedAt = -1e9;
  gameCamera = false;   // a minigame controls the camera: no free look, camera and character turn as one

  /** Free look on: the mouse/touch moves only the camera. Off: the camera locks behind the character. */
  setFreeLook(on) {
    this.freeLook = !!on;
  }

  /** Set heading and camera together (spawn, leaving VR). */
  setYaw(y) {
    this.yaw = y;
    this.camYaw = y;
  }

  /** Call once per frame: arrow-key turning and the locked camera follow. */
  update(dt) {
    if (this._kturn && this.enabled) this.yaw += this._kturn * this.turnSpeed * dt * (this._krun ? 1.4 : 1);
    this.yaw = Math.atan2(Math.sin(this.yaw), Math.cos(this.yaw));
    if (!this.freeLook || this.gameCamera) {
      let d = this.yaw - this.camYaw;
      d = Math.atan2(Math.sin(d), Math.cos(d));
      this.camYaw = Math.abs(d) < 0.0005 ? this.yaw : this.camYaw + d * (this.gameCamera ? 1 : Math.min(1, dt * 14));
    }
    this.camYaw = Math.atan2(Math.sin(this.camYaw), Math.cos(this.camYaw));
  }

  _look(dx, dy) {
    if (this.freeLook && !this.gameCamera) this.camYaw -= dx * this.lookSensitivity;
    else this.yaw -= dx * this.lookSensitivity;
    this.pitch -= dy * this.lookSensitivity;
    const lim = 1.45;
    this.pitch = Math.max(-lim, Math.min(lim, this.pitch));
  }

  _updateKeys() {
    const k = this._keys;
    let x = 0, z = 0;
    if (k.has('KeyW') || k.has('ArrowUp')) z += 1;
    if (k.has('KeyS') || k.has('ArrowDown')) z -= 1;
    if (k.has('KeyD')) x += 1;
    if (k.has('KeyA')) x -= 1;
    let turn = 0;
    if (k.has('ArrowLeft')) turn += 1;
    if (k.has('ArrowRight')) turn -= 1;
    this._kturn = turn;
    this._kx = x; this._kz = z;
    this._krun = k.has('ShiftLeft') || k.has('ShiftRight');
    this._kjump = k.has('Space');
    this._combine();
  }

  _combine() {
    let x = this._kx || 0, z = this._kz || 0;
    let run = !!this._krun;
    if (this._joy) {
      const R = 50;
      const jx = Math.max(-1, Math.min(1, this._joy.dx / R));
      const jz = Math.max(-1, Math.min(1, -this._joy.dy / R));
      x += jx; z += jz;
      if (Math.hypot(this._joy.dx, this._joy.dy) > R * 1.3) run = true;
    }
    const len = Math.hypot(x, z);
    if (len > 1) { x /= len; z /= len; }
    this.moveX = x; this.moveZ = z;
    this.run = run;
    this.jump = !!this._kjump || this._touchJump;
  }

  /** Add analog input (e.g. XR thumbstick) on top of keyboard/touch for this frame. */
  setExternalMove(x, z) {
    this._combine();
    let mx = this.moveX + x, mz = this.moveZ + z;
    const len = Math.hypot(mx, mz);
    if (len > 1) { mx /= len; mz /= len; }
    this.moveX = mx; this.moveZ = mz;
  }

  // ---------- touch ----------
  _buildJoystick() {
    const base = document.createElement('div');
    base.className = 'joy-base hidden';
    const knob = document.createElement('div');
    knob.className = 'joy-knob';
    base.appendChild(knob);
    document.body.appendChild(base);
    this._joyBase = base; this._joyKnob = knob;

    const jumpBtn = document.createElement('button');
    jumpBtn.className = 'touch-jump';
    jumpBtn.type = 'button';
    jumpBtn.textContent = 'Jump';
    jumpBtn.setAttribute('aria-label', 'Jump');
    jumpBtn.addEventListener('touchstart', (e) => {
      e.preventDefault();
      this._jumpQueued = true;
      this._touchJump = true; this._combine();
    }, { passive: false });
    jumpBtn.addEventListener('touchend', (e) => {
      e.preventDefault();
      this._touchJump = false; this._combine();
    }, { passive: false });
    document.body.appendChild(jumpBtn);
    this._jumpBtn = jumpBtn;
    if (('ontouchstart' in window) || navigator.maxTouchPoints > 0) {
      document.body.classList.add('touch');
    }
  }

  _touchStart(e) {
    e.preventDefault();
    for (const t of e.changedTouches) {
      if (t.clientX < window.innerWidth / 2 && !this._joy) {
        this._joy = { id: t.identifier, x0: t.clientX, y0: t.clientY, dx: 0, dy: 0 };
        this._joyBase.style.left = t.clientX + 'px';
        this._joyBase.style.top = t.clientY + 'px';
        this._joyKnob.style.transform = 'translate(-50%,-50%)';
        this._joyBase.classList.remove('hidden');
      } else if (!this._lookTouch) {
        this._lookTouch = { id: t.identifier, x: t.clientX, y: t.clientY };
      }
    }
    this._combine();
  }

  _touchMove(e) {
    e.preventDefault();
    for (const t of e.changedTouches) {
      if (this._joy && t.identifier === this._joy.id) {
        this._joy.dx = t.clientX - this._joy.x0;
        this._joy.dy = t.clientY - this._joy.y0;
        const d = Math.hypot(this._joy.dx, this._joy.dy), max = 50;
        const s = d > max ? max / d : 1;
        this._joyKnob.style.transform =
          `translate(calc(-50% + ${this._joy.dx * s}px), calc(-50% + ${this._joy.dy * s}px))`;
      } else if (this._lookTouch && t.identifier === this._lookTouch.id) {
        const dx = t.clientX - this._lookTouch.x, dy = t.clientY - this._lookTouch.y;
        this._lookTouch.x = t.clientX; this._lookTouch.y = t.clientY;
        this._look(dx * 1.3, dy * 1.3);
      }
    }
    this._combine();
  }

  _touchEnd(e) {
    e.preventDefault();
    for (const t of e.changedTouches) {
      if (this._joy && t.identifier === this._joy.id) {
        this._joy = null;
        this._joyBase.classList.add('hidden');
      } else if (this._lookTouch && t.identifier === this._lookTouch.id) {
        this._lookTouch = null;
      }
    }
    this._combine();
  }
}
