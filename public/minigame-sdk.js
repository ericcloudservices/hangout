/* Hangout minigame SDK — defines the global `Hangout`.
 * This file is injected inline into every minigame page by the game (you do not need to include it).
 * For local testing outside the game you can also load it with <script src="https://<host>/minigame-sdk.js">.
 * Docs: docs/MINIGAMES.md. Plain script (not a module); no dependencies.
 */
(function () {
  'use strict';
  if (typeof window === 'undefined' || window.Hangout) return;

  var parentWin = window.parent;
  var inGame = parentWin && parentWin !== window;
  var initialized = false;
  var outQueue = [];          // messages posted before init
  var readyResolvers = [];
  var handlers = {};          // event -> [fn]
  var reqSeq = 0;
  var pending = {};           // reqId -> {resolve, timer}

  function post(type, payload) {
    var msg = { __hangout: 1, type: type };
    if (payload) for (var k in payload) if (Object.prototype.hasOwnProperty.call(payload, k)) msg[k] = payload[k];
    if (!inGame) return;
    if (!initialized && type !== 'hello') { outQueue.push(msg); return; }
    try { parentWin.postMessage(msg, '*'); } catch (e) { console.warn('[Hangout] postMessage failed', e); }
  }

  function request(type, payload, fallback) {
    return new Promise(function (resolve) {
      var reqId = ++reqSeq;
      var timer = setTimeout(function () { delete pending[reqId]; resolve(fallback); }, 5000);
      pending[reqId] = { resolve: resolve, timer: timer };
      var p = payload || {};
      p.reqId = reqId;
      post(type, p);
    });
  }

  function emit(event) {
    var args = Array.prototype.slice.call(arguments, 1);
    var list = (handlers[event] || []).slice();
    for (var i = 0; i < list.length; i++) {
      try { list[i].apply(null, args); } catch (e) { console.error('[Hangout] error in "' + event + '" handler:', e); }
    }
  }

  function copyProps(o) {
    var out = {};
    if (o && typeof o === 'object') for (var k in o) if (Object.prototype.hasOwnProperty.call(o, k)) out[k] = o[k];
    return out;
  }

  var game = {
    me: null,
    session: null,
    isHost: false,
    players: [],
    state: {},
    sdkVersion: 3,

    on: function (event, fn) {
      if (typeof fn !== 'function') return game;
      (handlers[event] = handlers[event] || []).push(fn);
      return game;
    },
    off: function (event, fn) {
      var list = handlers[event];
      if (!list) return game;
      handlers[event] = fn ? list.filter(function (f) { return f !== fn; }) : [];
      return game;
    },
    send: function (data) { post('send', { data: data }); },
    setState: function (key, value) { post('setState', { key: String(key), value: value === undefined ? null : value }); },
    teleport: function (p, yaw) { post('teleport', { p: p, yaw: yaw }); },
    setPanel: function (opts) { post('setPanel', { opts: copyProps(opts) }); },
    toast: function (text) { post('toast', { text: String(text) }); },
    scoreboard: function (rows) { post('scoreboard', { rows: rows || null }); },
    leave: function () { post('leave'); },
    /** v2: quick move of MY player (a dodge roll / dash) in world direction (dx, dz), with wall collision. */
    dash: function (dx, dz, distance, duration) { post('dash', { dx: +dx, dz: +dz, distance: +distance, duration: +duration }); },
    /** v2: movement modifiers for MY player: { speed: 0..2 (1 = normal), frozen: bool, jump: bool, jumpPower: 0..2, jumps: 1..3 (2 = double jump) }. */
    setMove: function (opts) { post('setMove', { opts: copyProps(opts) }); },
    /** v2: how often 'tick' fires (5..30 per second, default 10). */
    setTickRate: function (hz) { post('setTickRate', { hz: +hz }); },
    // Visual-only avatar animation on THIS screen: 'roll' {dir:[dx,dz], duration}, 'slash' {duration}, 'block' {on}, 'aim' {on}
    anim: function (playerId, name, opts) { post('anim', { playerId: String(playerId), name: String(name), opts: copyProps(opts) }); },
    /** v2: native HUD drawn by the game: { bars:[{label, value, max, color}], text, big } or null to hide. */
    hud: function (spec) { post('hud', { spec: spec ? JSON.parse(JSON.stringify(spec)) : null }); },
    end: function () { post('end'); },
    // ---- v3 (see docs/MINIGAMES.md) ----
    /** Sky, fog, sun, ambient light and weather of the whole scene; null = the hangout's own look. */
    env: function (spec) { post('env', { spec: spec || null }); },
    /** Visual effects on THIS screen: fx(kind, opts) or fx([[kind, opts], ...]). */
    fx: function (kind, opts) { post('fx', { list: Array.isArray(kind) ? kind : [[String(kind), copyProps(opts)]] }); },
    /** Synthesized sound; opts { p: [x,y,z], vol, rate }. */
    sound: function (name, opts) { post('sound', { name: String(name), opts: copyProps(opts) }); },
    /** Looping music mood or null. */
    music: function (mood) { post('music', { mood: mood || null }); },
    /** Crosshair (always the exact center), hit marker, blood on the screen edge, flash, shake. */
    screen: function (opts) { post('screen', { opts: copyProps(opts) }); },
    /** { mode: 'shoulder' | 'chase', side, up, dist, fov } or null. */
    setCamera: function (spec) { post('setCamera', { spec: spec || null }); },
    /** May players use the emote wheel (T) in this game? Default: yes while the game's page is hidden or at the side. */
    setEmotes: function (on) { post('setEmotes', { on: !!on }); },
    /** Turn MY view towards a point: call it on every tick for as long as it should hold. k = speed 0.01..1 (default 0.2); null stops. */
    look: function (p, k) { post('look', { p: p || null, k: k }); },
    /** Outfit over a player's avatar on THIS screen, or null to take it off. */
    wear: function (playerId, spec) { post('wear', { playerId: String(playerId), spec: spec || null }); },
    world: {
      /** v3: many static pieces merged into a few draw calls; same id again replaces them, world.remove(id) removes them. */
      build: function (id, items) { post('world.build', { id: String(id), items: items || [] }); },
      add: function (id, props) { post('world.add', { id: String(id), props: copyProps(props) }); },
      update: function (id, props) { post('world.update', { id: String(id), props: copyProps(props) }); },
      remove: function (id) { post('world.remove', { id: String(id) }); },
      clear: function () { post('world.clear'); },
      attach: function (id, playerId, offsetY, opts) {
        post('world.attach', { id: String(id), playerId: playerId == null ? null : String(playerId), offsetY: typeof offsetY === 'number' ? offsetY : null, opts: copyProps(opts) });
      },
      /** v2: many add/update/remove operations in one message: [{op:'add'|'update'|'remove', id, props}]. */
      batch: function (ops) {
        var list = [];
        for (var i = 0; i < (ops || []).length; i++) {
          var o = ops[i];
          if (!o || !o.op) continue;
          list.push({ op: String(o.op), id: String(o.id), props: copyProps(o.props) });
        }
        if (list.length) post('world.batch', { ops: list });
      },
      groundHeight: function (x, z) { return request('groundHeight', { x: +x, z: +z }, null); },
    },
  };

  function onInit(m) {
    game.me = m.me || null;
    game.session = m.session || null;
    game.isHost = !!m.isHost;
    game.players = Array.isArray(m.players) ? m.players : [];
    game.state = m.state && typeof m.state === 'object' ? m.state : {};
    var first = !initialized;
    initialized = true;
    if (first) {
      var q = outQueue; outQueue = [];
      for (var i = 0; i < q.length; i++) { try { parentWin.postMessage(q[i], '*'); } catch (e) { /* ignore */ } }
      var r = readyResolvers; readyResolvers = [];
      for (var j = 0; j < r.length; j++) r[j](game);
    }
    emit('init', game);
  }

  window.addEventListener('message', function (ev) {
    if (ev.source !== parentWin) return;
    var m = ev.data;
    if (!m || typeof m !== 'object' || m.__hangout !== 1 || typeof m.type !== 'string') return;
    switch (m.type) {
      case 'init': onInit(m); break;
      case 'players':
        game.players = Array.isArray(m.players) ? m.players : [];
        emit('players', game.players);
        break;
      case 'host':
        game.isHost = !!m.isHost;
        emit('host', game.isHost);
        break;
      case 'message': emit('message', m.data, m.from); break;
      case 'state':
        if (m.value === null || m.value === undefined) delete game.state[m.key];
        else game.state[m.key] = m.value;
        emit('state', m.key, m.value, m.from);
        break;
      case 'tick': emit('tick', { me: m.me, players: m.players || [], cam: m.cam || null }); break;
      case 'key': emit('key', { code: m.code, key: m.key, down: !!m.down, cam: m.cam || null }); break;
      case 'panel': emit('panel', { visible: !!m.visible }); break;
      case 'end': emit('end'); break;
      case 'reply': {
        var p = pending[m.reqId];
        if (p) { clearTimeout(p.timer); delete pending[m.reqId]; p.resolve(m.result === undefined ? null : m.result); }
        break;
      }
      default: break;
    }
  });

  window.Hangout = {
    version: 3,
    /** Resolves with the game object once the game has sent `init`. */
    ready: function () {
      if (initialized) return Promise.resolve(game);
      return new Promise(function (resolve) { readyResolvers.push(resolve); });
    },
    get inGame() { return inGame; },
    game: game,
    on: game.on, off: game.off, send: game.send, setState: game.setState, teleport: game.teleport,
    setPanel: game.setPanel, toast: game.toast, scoreboard: game.scoreboard, leave: game.leave, end: game.end,
    world: game.world, dash: game.dash, setMove: game.setMove, setTickRate: game.setTickRate, hud: game.hud, anim: game.anim,
    env: game.env, fx: game.fx, sound: game.sound, music: game.music, screen: game.screen, setCamera: game.setCamera, wear: game.wear, setEmotes: game.setEmotes, look: game.look,
  };

  if (inGame) {
    post('hello', { sdkVersion: 3 });
    // In case the first hello raced the game's listener, ask again a few times until init arrives.
    var tries = 0;
    var helloTimer = setInterval(function () {
      if (initialized || ++tries > 10) { clearInterval(helloTimer); return; }
      post('hello', { sdkVersion: 3 });
    }, 700);
  } else {
    console.info('[Hangout] Not running inside Hangout: Hangout.ready() will wait until the page is opened from the game.');
  }
})();
