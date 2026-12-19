// net.js — WebSocket wrapper: JSON messages, event emitter, auto-reconnect, ping.
// Events: 'open', 'close', 'status' ({detail:{state}}), 'ping' ({detail:{ms}}),
// 'message' ({detail:msg}) and one event per message type, named after msg.t.

export class Net extends EventTarget {
  constructor(url) {
    super();
    this.url = url || ((location.protocol === 'https:' ? 'wss' : 'ws') + '://' + location.host + '/ws');
    this.ws = null;
    this.state = 'idle';       // idle | connecting | open | closed
    this.latency = null;
    this._backoff = 500;
    this._reconnectTimer = null;
    this._pingTimer = null;
    this._closedByUser = false;
    this.everConnected = false;
  }

  /** Register a handler for a message type (or 'open'/'close'/...). Handler receives the detail. */
  on(type, fn) {
    const wrapped = (e) => fn(e.detail, e);
    this.addEventListener(type, wrapped);
    return () => this.removeEventListener(type, wrapped);
  }

  _emit(type, detail) {
    this.dispatchEvent(new CustomEvent(type, { detail }));
  }

  _setState(state) {
    this.state = state;
    this._emit('status', { state });
  }

  connect() {
    this._closedByUser = false;
    clearTimeout(this._reconnectTimer);
    if (this.ws && (this.ws.readyState === WebSocket.OPEN || this.ws.readyState === WebSocket.CONNECTING)) return;
    this._setState('connecting');
    let ws;
    try {
      ws = new WebSocket(this.url);
    } catch (err) {
      console.warn('[net] WebSocket construct failed', err);
      this._scheduleReconnect();
      return;
    }
    this.ws = ws;
    ws.onopen = () => {
      if (this.ws !== ws) return;
      this._backoff = 500;
      const reconnect = this.everConnected;
      this.everConnected = true;
      this._setState('open');
      this._startPing();
      this._emit('open', { reconnect });
    };
    ws.onmessage = (ev) => {
      if (this.ws !== ws) return;
      let msg;
      try { msg = JSON.parse(ev.data); } catch { return; }
      if (!msg || typeof msg.t !== 'string') return;
      if (msg.t === 'pong' && typeof msg.ts === 'number') {
        this.latency = Math.max(0, Math.round(performance.now() - msg.ts));
        this._emit('ping', { ms: this.latency });
      }
      this._emit('message', msg);
      try {
        this._emit(msg.t, msg);
      } catch (err) {
        console.error('[net] handler error for', msg.t, err);
      }
    };
    ws.onerror = () => { /* close follows */ };
    ws.onclose = () => {
      if (this.ws !== ws) return;
      this._stopPing();
      this.ws = null;
      this._setState('closed');
      this._emit('close', {});
      if (!this._closedByUser) this._scheduleReconnect();
    };
  }

  _scheduleReconnect() {
    clearTimeout(this._reconnectTimer);
    const delay = this._backoff + Math.random() * 300;
    this._backoff = Math.min(this._backoff * 2, 10000);
    this._reconnectTimer = setTimeout(() => this.connect(), delay);
  }

  _startPing() {
    this._stopPing();
    const ping = () => this.send({ t: 'ping', ts: performance.now() });
    ping();
    this._pingTimer = setInterval(ping, 5000);
  }

  _stopPing() {
    clearInterval(this._pingTimer);
    this._pingTimer = null;
  }

  get connected() {
    return !!this.ws && this.ws.readyState === WebSocket.OPEN;
  }

  send(obj) {
    if (!this.connected) return false;
    try {
      this.ws.send(JSON.stringify(obj));
      return true;
    } catch (err) {
      console.warn('[net] send failed', err);
      return false;
    }
  }

  close() {
    this._closedByUser = true;
    clearTimeout(this._reconnectTimer);
    this._stopPing();
    if (this.ws) { try { this.ws.close(); } catch {} }
    this.ws = null;
    this._setState('closed');
  }
}
