// HangoutVR — voice chat (mesh WebRTC audio + local mic level meter).
// Browser ES module, no dependencies. See docs/VOICE.md.
//
// Topology: one RTCPeerConnection per remote peer (full mesh).
// Negotiation: "perfect negotiation" (polite = myId < peerId). To guarantee exactly ONE audio
// m-line per connection, only the impolite side (myId > peerId) adds the audio transceiver and
// creates the initial offer. The polite side creates its connection lazily when that offer
// arrives, flips the auto-created transceiver to 'sendrecv' and attaches its current mic track.
// Mic on/off/device switch uses sender.replaceTrack() on every peer: no renegotiation.
//
// Signal payloads (relayed by the server as {t:'signal', to, data} / {t:'signal', from, data}):
//   {description, sid}   SDP offer/answer
//   {candidate, sid}     ICE candidate
//   {reconnect: true}    polite side asking the impolite side to rebuild the connection
// `sid` identifies one connection generation (chosen by the impolite side) so that stale
// signals from a torn-down connection are ignored and a rebuilt connection replaces the old one.

const DISCONNECT_TIMEOUT_MS = 8000;   // 'disconnected' longer than this → rebuild
const FAILED_TIMEOUT_MS = 10000;      // 'failed' not fixed by restartIce within this → rebuild
const POLITE_WAIT_MS = 6000;          // polite side: no offer received → ask for one
const MIN_REBUILD_INTERVAL_MS = 3000; // rebuild rate limit per peer

const clamp = (v, lo, hi) => Math.min(hi, Math.max(lo, v));
const randomSid = () => Math.random().toString(36).slice(2, 10);

export class Voice {
  /**
   * @param {object} opts
   * @param {(msg: object) => void} opts.send  Sends a message over the websocket; used with {t:'signal', to, data}.
   * @param {RTCIceServer[]} [opts.iceServers]  ICE servers (empty on a LAN; see docs/VOICE.md).
   */
  constructor({ send, iceServers = [] } = {}) {
    this._send = typeof send === 'function' ? send : () => {};
    this._iceServers = Array.isArray(iceServers) ? iceServers : [];
    this._myId = null;
    /** @type {Map<string, object>} */
    this._peers = new Map();
    this._queuedPeers = [];      // addPeer() calls before setMyId()
    this._queuedSignals = [];    // handleSignal() calls before setMyId()

    this._stream = null;
    this._track = null;
    this._deviceId = null;
    this._muted = false;
    this._micToken = 0;

    this._ctx = null;
    this._source = null;
    this._analyser = null;
    this._buf = null;
    this._level = 0;
    this._levelTime = 0;

    this._container = null;
    this._disposed = false;

    /** Last user-facing error message (string) or null. */
    this.lastError = null;
    /** Optional callback, called with no arguments when mic or peer state changes. */
    this.onStateChange = null;
  }

  // ---------------------------------------------------------------- identity / peers

  /**
   * Set our own id (from the server's welcome). Processes addPeer/handleSignal calls made earlier.
   * @param {string} id
   */
  setMyId(id) {
    if (id == null) return;
    const newId = String(id);
    if (this._myId !== null && this._myId !== newId) {
      // Reconnected to the server with a new id: old connections are meaningless.
      for (const pid of [...this._peers.keys()]) this.removePeer(pid);
    }
    this._myId = newId;
    const peers = this._queuedPeers; this._queuedPeers = [];
    const sigs = this._queuedSignals; this._queuedSignals = [];
    for (const pid of peers) this.addPeer(pid);
    for (const [from, data] of sigs) this.handleSignal(from, data);
  }

  /**
   * Start a voice connection with a peer. Call for each existing peer on welcome and for each join.
   * Safe to call on both sides, more than once, and before setMyId().
   * @param {string} id
   */
  addPeer(id) {
    if (this._disposed || id == null) return;
    id = String(id);
    if (this._myId === null) {
      if (!this._queuedPeers.includes(id)) this._queuedPeers.push(id);
      return;
    }
    if (id === this._myId) return;
    let peer = this._peers.get(id);
    if (!peer) peer = this._newPeerRecord(id);
    if (peer.pc) return;
    if (!peer.polite) this._createPc(peer, randomSid());
    else this._schedulePoliteWait(peer);
    this._changed();
  }

  /**
   * Close the connection with a peer and remove its audio element.
   * @param {string} id
   */
  removePeer(id) {
    if (id == null) return;
    id = String(id);
    this._queuedPeers = this._queuedPeers.filter((p) => p !== id);
    const peer = this._peers.get(id);
    if (!peer) return;
    this._peers.delete(id);
    clearTimeout(peer.waitTimer);
    this._closePc(peer);
    if (peer.audio) {
      try { peer.audio.pause(); } catch {}
      peer.audio.srcObject = null;
      peer.audio.remove();
      peer.audio = null;
    }
    this._changed();
  }

  /**
   * Handle a {t:'signal', from, data} message from the server.
   * @param {string} from
   * @param {object} data  {description, sid} | {candidate, sid} | {reconnect:true}
   */
  async handleSignal(from, data) {
    if (this._disposed || from == null || !data || typeof data !== 'object') return;
    from = String(from);
    if (this._myId === null) { this._queuedSignals.push([from, data]); return; }
    if (from === this._myId) return;
    let peer = this._peers.get(from);
    const polite = this._myId < from;

    try {
      if (data.reconnect) {
        if (polite) return; // only the impolite side initiates
        if (!peer) peer = this._newPeerRecord(from);
        // A reconnect request means the polite side has no working connection: rebuild (rate limited).
        this._rebuild(peer);
        return;
      }

      if (data.description) {
        const desc = data.description;
        if (!peer) {
          if (desc.type !== 'offer' || !polite) return; // stale answer / impolite owns initiation
          peer = this._newPeerRecord(from);
        }
        if (polite && desc.type === 'offer' && (!peer.pc || (data.sid && data.sid !== peer.sid))) {
          // New connection generation from the impolite side: (re)create lazily.
          this._closePc(peer);
          this._createPc(peer, data.sid || randomSid());
        }
        const pc = peer.pc;
        if (!pc) return;
        if (data.sid && data.sid !== peer.sid) return; // stale signal from an old connection

        const readyForOffer = !peer.makingOffer &&
          (pc.signalingState === 'stable' || peer.srdAnswerPending);
        const offerCollision = desc.type === 'offer' && !readyForOffer;
        peer.ignoreOffer = !peer.polite && offerCollision;
        if (peer.ignoreOffer) return;

        peer.srdAnswerPending = desc.type === 'answer';
        await pc.setRemoteDescription(desc);
        peer.srdAnswerPending = false;
        if (peer.pc !== pc) return;

        if (desc.type === 'offer') {
          this._ensureTransceiver(peer);
          await pc.setLocalDescription();
          if (peer.pc !== pc) return;
          this._signal(peer.id, { description: pc.localDescription.toJSON(), sid: peer.sid });
        }
        await this._flushCandidates(peer, pc);
        return;
      }

      if (data.candidate) {
        if (!peer || !peer.pc) return;
        if (data.sid && data.sid !== peer.sid) return;
        const pc = peer.pc;
        if (!pc.remoteDescription) { peer.pendingCandidates.push(data.candidate); return; }
        try {
          await pc.addIceCandidate(data.candidate);
        } catch (err) {
          if (!peer.ignoreOffer) console.warn('[voice] addIceCandidate failed', err);
        }
      }
    } catch (err) {
      if (peer) peer.srdAnswerPending = false;
      console.warn('[voice] signal handling error from', from, err);
    }
  }

  /**
   * Set the playback volume of a peer (0..1), e.g. from distance. Remembered until the audio element exists.
   * @param {string} id
   * @param {number} vol
   */
  setPeerVolume(id, vol) {
    if (id == null) return;
    const v = clamp(Number(vol) || 0, 0, 1);
    const peer = this._peers.get(String(id));
    if (!peer) return;
    peer.volume = v;
    if (peer.audio) peer.audio.volume = v;
  }

  /**
   * Debug helper: connection state per peer ('waiting' when no RTCPeerConnection exists yet).
   * @returns {Object<string,string>}
   */
  getPeerStates() {
    const out = {};
    for (const [id, peer] of this._peers) out[id] = peer.pc ? peer.pc.connectionState : 'waiting';
    return out;
  }

  // ---------------------------------------------------------------- microphone

  /** @returns {boolean} true while a mic track exists (even if muted). */
  get micEnabled() { return !!this._track && this._track.readyState === 'live'; }

  /** @returns {boolean} */
  get muted() { return this._muted; }

  /**
   * Mute/unmute. Muted keeps the track (sends silence) and getLocalLevel() returns 0.
   * @param {boolean} m
   */
  setMuted(m) {
    this._muted = !!m;
    if (this._track) this._track.enabled = !this._muted;
    if (this._muted) this._level = 0;
    this._changed();
  }

  /**
   * Open the microphone (optionally a specific device) and send it to all peers.
   * Never throws. On failure returns false and sets `lastError` to a friendly message.
   * @param {string} [deviceId]
   * @returns {Promise<boolean>}
   */
  async enableMic(deviceId) {
    if (this._disposed) return false;
    const md = typeof navigator !== 'undefined' ? navigator.mediaDevices : undefined;
    if (!md || typeof md.getUserMedia !== 'function') {
      this.lastError = 'Microphone requires HTTPS (or localhost). Open the https:// address.';
      this._changed();
      return false;
    }
    if (this.micEnabled && (!deviceId || deviceId === this._deviceId)) {
      this.lastError = null;
      return true;
    }
    const token = ++this._micToken;
    let stream;
    try {
      stream = await md.getUserMedia({
        audio: {
          deviceId: deviceId ? { exact: deviceId } : undefined,
          echoCancellation: true,
          noiseSuppression: true,
          autoGainControl: true,
        },
        video: false,
      });
    } catch (err) {
      if (token === this._micToken) {
        this.lastError = friendlyMicError(err);
        this._changed();
      }
      return false;
    }
    if (token !== this._micToken || this._disposed) {
      // A newer enableMic/disableMic superseded this one.
      stream.getTracks().forEach((t) => t.stop());
      return token === this._micToken ? false : this.micEnabled;
    }
    const track = stream.getAudioTracks()[0];
    if (!track) {
      stream.getTracks().forEach((t) => t.stop());
      this.lastError = 'No microphone track was provided by the browser.';
      this._changed();
      return false;
    }
    const old = this._track;
    const oldStream = this._stream;
    this._stream = stream;
    this._track = track;
    this._deviceId = deviceId || (track.getSettings ? track.getSettings().deviceId : null) || null;
    track.enabled = !this._muted;
    track.addEventListener('ended', () => {
      if (this._track === track) {
        this.lastError = 'The microphone stopped (unplugged or taken by another app).';
        this.disableMic();
      }
    });
    if (old) old.stop();
    if (oldStream) oldStream.getTracks().forEach((t) => t !== track && t.stop());

    this._replaceAllTracks(track);
    this._setupAnalyser(stream);
    this.lastError = null;
    this._changed();
    return true;
  }

  /** Stop the microphone and stop sending audio to peers (connections stay open). */
  disableMic() {
    this._micToken++;
    const track = this._track;
    this._track = null;
    this._deviceId = null;
    if (track) track.stop();
    if (this._stream) this._stream.getTracks().forEach((t) => t.stop());
    this._stream = null;
    this._replaceAllTracks(null);
    if (this._source) { try { this._source.disconnect(); } catch {} }
    this._source = null;
    this._analyser = null;
    this._buf = null;
    this._level = 0;
    this._changed();
  }

  /**
   * List audio input devices. Labels may be generic until mic permission is granted.
   * @returns {Promise<{deviceId:string,label:string}[]>}
   */
  async listInputDevices() {
    try {
      const md = navigator.mediaDevices;
      if (!md || !md.enumerateDevices) return [];
      const devices = await md.enumerateDevices();
      let n = 0;
      return devices
        .filter((d) => d.kind === 'audioinput')
        .map((d) => ({ deviceId: d.deviceId, label: d.label || `Microphone ${++n}` }));
    } catch {
      return [];
    }
  }

  /**
   * Smoothed local mic loudness 0..1 (0 when muted or no mic). Cheap: computed at most once per ~16 ms.
   * @returns {number}
   */
  getLocalLevel() {
    if (!this._analyser || this._muted || !this.micEnabled) { this._level = 0; return 0; }
    const now = performance.now();
    const dt = now - this._levelTime;
    if (dt < 16) return this._level;
    this._levelTime = now;
    const buf = this._buf;
    this._analyser.getFloatTimeDomainData(buf);
    let sum = 0;
    for (let i = 0; i < buf.length; i++) sum += buf[i] * buf[i];
    const rms = Math.sqrt(sum / buf.length);
    const target = clamp((rms - 0.01) * 12, 0, 1);
    // Fast attack, slower release (time-based so it is frame-rate independent).
    const tau = target > this._level ? 35 : 160;
    const a = 1 - Math.exp(-Math.min(dt, 250) / tau);
    this._level += (target - this._level) * a;
    if (this._level < 0.002) this._level = 0;
    return this._level;
  }

  /**
   * Unlock audio: create/resume the AudioContext and retry play() on all remote audio elements.
   * Call from a user gesture (e.g. the Join click).
   */
  async resumeAudio() {
    try {
      const ctx = this._getCtx();
      if (ctx && ctx.state === 'suspended') await ctx.resume();
    } catch {}
    const plays = [];
    for (const peer of this._peers.values()) {
      if (peer.audio && peer.audio.srcObject) plays.push(peer.audio.play().catch(() => {}));
    }
    await Promise.all(plays);
  }

  /** Close all connections, stop the mic, close the AudioContext and remove audio elements. */
  dispose() {
    for (const id of [...this._peers.keys()]) this.removePeer(id);
    this.disableMic();
    this._disposed = true;
    if (this._ctx) { this._ctx.close().catch(() => {}); this._ctx = null; }
    if (this._container) { this._container.remove(); this._container = null; }
    this._queuedPeers = [];
    this._queuedSignals = [];
    this.onStateChange = null;
  }

  // ---------------------------------------------------------------- internals

  _changed() {
    if (typeof this.onStateChange === 'function') {
      try { this.onStateChange(); } catch (err) { console.warn('[voice] onStateChange error', err); }
    }
  }

  _signal(to, data) {
    try { this._send({ t: 'signal', to, data }); } catch (err) { console.warn('[voice] send failed', err); }
  }

  _newPeerRecord(id) {
    const peer = {
      id,
      polite: this._myId < id,
      pc: null,
      sid: null,
      transceiver: null,
      makingOffer: false,
      ignoreOffer: false,
      srdAnswerPending: false,
      pendingCandidates: [],
      audio: null,
      volume: 1,
      discTimer: null,
      failTimer: null,
      waitTimer: null,
      waitTries: 0,
      lastRebuild: 0,
      rebuildTimer: null,
    };
    this._peers.set(id, peer);
    return peer;
  }

  _createPc(peer, sid) {
    const pc = new RTCPeerConnection({ iceServers: this._iceServers });
    peer.pc = pc;
    peer.sid = sid;
    peer.makingOffer = false;
    peer.ignoreOffer = false;
    peer.srdAnswerPending = false;
    peer.pendingCandidates = [];
    peer.transceiver = null;
    clearTimeout(peer.waitTimer);

    pc.onicecandidate = ({ candidate }) => {
      if (peer.pc !== pc || !candidate) return;
      this._signal(peer.id, { candidate: candidate.toJSON(), sid: peer.sid });
    };

    pc.onnegotiationneeded = async () => {
      if (peer.pc !== pc) return;
      try {
        peer.makingOffer = true;
        await pc.setLocalDescription();
        if (peer.pc !== pc) return;
        this._signal(peer.id, { description: pc.localDescription.toJSON(), sid: peer.sid });
      } catch (err) {
        console.warn('[voice] negotiation failed', err);
      } finally {
        peer.makingOffer = false;
      }
    };

    pc.ontrack = (ev) => {
      if (peer.pc !== pc) return;
      const stream = (ev.streams && ev.streams[0]) || new MediaStream([ev.track]);
      this._attachAudio(peer, stream);
    };

    pc.oniceconnectionstatechange = () => {
      if (peer.pc !== pc) return;
      const st = pc.iceConnectionState;
      if (st === 'connected' || st === 'completed') {
        clearTimeout(peer.discTimer); peer.discTimer = null;
        clearTimeout(peer.failTimer); peer.failTimer = null;
      } else if (st === 'disconnected') {
        if (!peer.discTimer) {
          peer.discTimer = setTimeout(() => {
            peer.discTimer = null;
            if (peer.pc === pc && pc.iceConnectionState !== 'connected' && pc.iceConnectionState !== 'completed') {
              this._handleDead(peer);
            }
          }, DISCONNECT_TIMEOUT_MS);
        }
      } else if (st === 'failed') {
        try { pc.restartIce(); } catch {}
        if (!peer.failTimer) {
          peer.failTimer = setTimeout(() => {
            peer.failTimer = null;
            if (peer.pc === pc && pc.iceConnectionState !== 'connected' && pc.iceConnectionState !== 'completed') {
              this._handleDead(peer);
            }
          }, FAILED_TIMEOUT_MS);
        }
      } else if (st === 'closed') {
        this._handleDead(peer);
      }
      this._changed();
    };

    pc.onconnectionstatechange = () => {
      if (peer.pc !== pc) return;
      if (pc.connectionState === 'closed') this._handleDead(peer);
      this._changed();
    };

    if (!peer.polite) {
      // Impolite side owns the single audio m-line. Adding it fires negotiationneeded → offer.
      peer.transceiver = pc.addTransceiver('audio', { direction: 'sendrecv' });
      peer.transceiver.sender.replaceTrack(this._track).catch(() => {});
    }
    this._changed();
    return pc;
  }

  /** Polite side, after setRemoteDescription(offer): adopt the transceiver, sendrecv + current mic track. */
  _ensureTransceiver(peer) {
    const pc = peer.pc;
    if (!pc) return;
    let tr = peer.transceiver;
    if (!tr || !pc.getTransceivers().includes(tr)) {
      tr = pc.getTransceivers().find((t) => t.receiver && t.receiver.track && t.receiver.track.kind === 'audio' && !t.stopped) || null;
      peer.transceiver = tr;
    }
    if (!tr) return;
    if (tr.direction !== 'sendrecv') {
      try { tr.direction = 'sendrecv'; } catch {}
    }
    if (tr.sender.track !== this._track) tr.sender.replaceTrack(this._track).catch(() => {});
  }

  async _flushCandidates(peer, pc) {
    const list = peer.pendingCandidates;
    peer.pendingCandidates = [];
    for (const c of list) {
      if (peer.pc !== pc) return;
      try { await pc.addIceCandidate(c); } catch (err) {
        if (!peer.ignoreOffer) console.warn('[voice] queued addIceCandidate failed', err);
      }
    }
  }

  _replaceAllTracks(track) {
    for (const peer of this._peers.values()) {
      const tr = peer.transceiver;
      if (!peer.pc || !tr || tr.stopped) continue;
      if (tr.sender.track !== track) tr.sender.replaceTrack(track).catch((err) => console.warn('[voice] replaceTrack failed', err));
    }
  }

  _closePc(peer) {
    clearTimeout(peer.discTimer); peer.discTimer = null;
    clearTimeout(peer.failTimer); peer.failTimer = null;
    clearTimeout(peer.rebuildTimer); peer.rebuildTimer = null;
    const pc = peer.pc;
    peer.pc = null;
    peer.transceiver = null;
    peer.pendingCandidates = [];
    peer.makingOffer = false;
    peer.ignoreOffer = false;
    peer.srdAnswerPending = false;
    if (pc) {
      pc.onicecandidate = pc.onnegotiationneeded = pc.ontrack = null;
      pc.oniceconnectionstatechange = pc.onconnectionstatechange = null;
      try { pc.close(); } catch {}
    }
  }

  /** Connection is dead (closed, or disconnected/failed too long). Rebuild if the peer is still here. */
  _handleDead(peer) {
    if (this._disposed || this._peers.get(peer.id) !== peer) return;
    if (peer.polite) {
      this._closePc(peer);
      this._signal(peer.id, { reconnect: true });
      peer.waitTries = 0;
      this._schedulePoliteWait(peer);
      this._changed();
    } else {
      this._rebuild(peer);
    }
  }

  /** Impolite side: tear down and create a fresh connection (new sid), rate limited. */
  _rebuild(peer) {
    if (this._disposed || this._peers.get(peer.id) !== peer || peer.polite) return;
    const wait = peer.lastRebuild + MIN_REBUILD_INTERVAL_MS - Date.now();
    if (wait > 0) {
      if (!peer.rebuildTimer) {
        peer.rebuildTimer = setTimeout(() => { peer.rebuildTimer = null; this._rebuild(peer); }, wait);
      }
      return;
    }
    peer.lastRebuild = Date.now();
    this._closePc(peer);
    this._createPc(peer, randomSid());
  }

  /** Polite side: if no offer arrives in a while, ask the impolite side to (re)start. */
  _schedulePoliteWait(peer) {
    clearTimeout(peer.waitTimer);
    if (peer.waitTries >= 10) return;
    peer.waitTimer = setTimeout(() => {
      peer.waitTimer = null;
      if (this._disposed || this._peers.get(peer.id) !== peer || peer.pc) return;
      peer.waitTries++;
      this._signal(peer.id, { reconnect: true });
      this._schedulePoliteWait(peer);
    }, POLITE_WAIT_MS * (1 + peer.waitTries));
  }

  _attachAudio(peer, stream) {
    if (typeof document === 'undefined') return;
    if (!this._container) {
      const div = document.createElement('div');
      div.id = 'voice-audio';
      div.style.display = 'none';
      document.body.appendChild(div);
      this._container = div;
    }
    if (!peer.audio) {
      const el = document.createElement('audio');
      el.autoplay = true;
      el.setAttribute('autoplay', '');
      el.setAttribute('playsinline', '');
      el.playsInline = true;
      el.dataset.peer = peer.id;
      this._container.appendChild(el);
      peer.audio = el;
    }
    peer.audio.volume = peer.volume;
    if (peer.audio.srcObject !== stream) peer.audio.srcObject = stream;
    peer.audio.play().catch(() => { /* autoplay blocked: retried in resumeAudio() */ });
    this._changed();
  }

  _getCtx() {
    if (this._ctx) return this._ctx;
    const AC = typeof window !== 'undefined' ? (window.AudioContext || window.webkitAudioContext) : null;
    if (!AC) return null;
    try { this._ctx = new AC(); } catch { this._ctx = null; }
    return this._ctx;
  }

  _setupAnalyser(stream) {
    if (this._source) { try { this._source.disconnect(); } catch {} }
    this._source = null;
    this._analyser = null;
    const ctx = this._getCtx();
    if (!ctx) return;
    try {
      if (ctx.state === 'suspended') ctx.resume().catch(() => {});
      const src = ctx.createMediaStreamSource(stream);
      const an = ctx.createAnalyser();
      an.fftSize = 512;
      an.smoothingTimeConstant = 0;
      src.connect(an); // NOT connected to ctx.destination: no self-echo
      this._source = src;
      this._analyser = an;
      this._buf = new Float32Array(an.fftSize);
      this._levelTime = 0;
    } catch (err) {
      console.warn('[voice] level meter unavailable', err);
    }
  }
}

function friendlyMicError(err) {
  const name = err && err.name;
  switch (name) {
    case 'NotAllowedError':
    case 'SecurityError':
    case 'PermissionDeniedError':
      return 'Microphone permission was denied. Allow mic access for this site in the browser (lock icon in the address bar) and try again.';
    case 'NotFoundError':
    case 'DevicesNotFoundError':
    case 'OverconstrainedError':
      return 'No microphone was found. Plug one in (or pick another device) and try again.';
    case 'NotReadableError':
    case 'TrackStartError':
    case 'AbortError':
      return 'The microphone is busy or unavailable (another app may be using it).';
    default:
      return 'Could not open the microphone' + (err && err.message ? ': ' + err.message : '.');
  }
}
