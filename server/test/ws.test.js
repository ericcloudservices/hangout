// WebSocket protocol tests with two (then three) clients.
// Usage: WS_URL=wss://localhost:18443/ws MAP_URL=/uploads/maps/xxx.glb AVATAR_URL=/uploads/avatars/yyy.glb node server/test/ws.test.js
import WebSocket from 'ws';

const WS_URL = process.env.WS_URL || 'wss://localhost:18443/ws';
let failures = 0;
const ok = (cond, label, extra = '') => {
  console.log(`${cond ? '  ✔' : '  ✘'} ${label}${extra ? ' — ' + extra : ''}`);
  if (!cond) failures++;
};

function client() {
  const ws = new WebSocket(WS_URL, { rejectUnauthorized: false });
  const queue = [];
  const waiters = [];
  ws.on('message', (d) => {
    const m = JSON.parse(d.toString());
    const i = waiters.findIndex((w) => w.pred(m));
    if (i >= 0) { const [w] = waiters.splice(i, 1); clearTimeout(w.timer); w.resolve(m); } else queue.push(m);
  });
  const c = {
    ws,
    send: (o) => ws.send(typeof o === 'string' ? o : JSON.stringify(o)),
    open: () => new Promise((res, rej) => { ws.once('open', res); ws.once('error', rej); }),
    next(pred, ms = 2000, label = 'message') {
      const i = queue.findIndex(pred);
      if (i >= 0) return Promise.resolve(queue.splice(i, 1)[0]);
      return new Promise((resolve, reject) => {
        const w = { pred, resolve, timer: setTimeout(() => { waiters.splice(waiters.indexOf(w), 1); reject(new Error(`timeout waiting for ${label}`)); }, ms) };
        waiters.push(w);
      });
    },
    /** resolves true if no matching message arrives within ms */
    async none(pred, ms = 300) {
      try { await c.next(pred, ms); return false; } catch { return true; }
    },
    close: () => new Promise((res) => { if (ws.readyState === WebSocket.CLOSED) return res(); ws.once('close', res); ws.close(); }),
    queue,
  };
  return c;
}

export async function run({ mapUrl = process.env.MAP_URL, avatarUrl = process.env.AVATAR_URL } = {}) {
  console.log(`WebSocket tests against ${WS_URL}`);
  const A = client(); const B = client();
  await Promise.all([A.open(), B.open()]);

  // before hello
  A.send({ t: 'state', p: [1, 2, 3], r: 0, m: 0 });
  let m = await A.next((x) => x.t === 'error', 2000, 'error before hello');
  ok(!!m.error, 'message before hello → error', m.error);
  A.send({ t: 'ping', ts: 42 });
  m = await A.next((x) => x.t === 'pong', 2000, 'pong');
  ok(m.ts === 42, 'ping → pong with same ts (even before hello)');

  // hello A
  A.send({ t: 'hello', name: '  Alice\n the  Great  and very long name indeed  ', color: '#FF0000', avatar: '/etc/passwd' });
  const wa = await A.next((x) => x.t === 'welcome', 2000, 'welcome A');
  ok(typeof wa.id === 'string' && wa.id.length >= 4, 'A gets welcome with id', wa.id);
  ok(Array.isArray(wa.peers) && wa.peers.length === 0, 'A welcome peers empty');
  ok('map' in wa, 'welcome has map field', String(wa.map));

  // hello B
  B.send({ t: 'hello', name: '', color: 'red', avatar: avatarUrl || null });
  const wb = await B.next((x) => x.t === 'welcome', 2000, 'welcome B');
  ok(wb.peers.length === 1 && wb.peers[0].id === wa.id, 'B welcome lists A');
  const pA = wb.peers[0];
  ok(pA.name.length <= 24 && pA.name.startsWith('Alice the Great'), 'A name trimmed/collapsed to ≤24 chars', JSON.stringify(pA.name));
  ok(pA.color === '#ff0000', 'A color normalized', pA.color);
  ok(pA.avatar === null, 'bad avatar url → null');
  ok(Array.isArray(pA.p) && pA.p.length === 3 && typeof pA.r === 'number' && (pA.m === 0 || pA.m === 1), 'Peer shape {p,r,m}');

  const join = await A.next((x) => x.t === 'join', 2000, 'join on A');
  ok(join.peer.id === wb.id, 'A receives join for B');
  ok(/^Guest-\d+$/.test(join.peer.name), 'empty name → Guest-NNN', join.peer.name);
  ok(/^#[0-9a-f]{6}$/.test(join.peer.color), 'invalid color → random palette color', join.peer.color);
  if (avatarUrl) ok(join.peer.avatar === avatarUrl, 'valid avatar url kept', join.peer.avatar);
  m = await A.next((x) => x.t === 'chat' && x.id === 'system', 2000, 'system join chat');
  ok(/joined/.test(m.text), 'system chat announces join', m.text);

  // state relay
  A.send({ t: 'state', p: [1.23456, 0, -5.555], r: 7, m: 1 });
  m = await B.next((x) => x.t === 'state', 2000, 'state on B');
  ok(m.id === wa.id && m.p[0] === 1.23 && (m.p[2] === -5.55 || m.p[2] === -5.56), 'state relayed and rounded to 2 dp', JSON.stringify(m.p));
  ok(Math.abs(m.r - (7 - 2 * Math.PI)) < 0.01 && m.m === 1, 'yaw wrapped, m=1', `${m.r}`);
  ok(await A.none((x) => x.t === 'state'), 'sender does not get its own state');
  A.send({ t: 'state', p: [NaN, 0, 0], r: 0, m: 0 });
  A.send({ t: 'state', p: [1, 2], r: 0, m: 0 });
  A.send({ t: 'state', p: [1, 2, 3], r: 'x', m: 0 });
  ok(await B.none((x) => x.t === 'state'), 'invalid state messages dropped');

  // talk
  A.send({ t: 'talk', v: 0.734 });
  m = await B.next((x) => x.t === 'talk', 2000, 'talk');
  ok(m.id === wa.id && m.v === 0.73, 'talk relayed', `${m.v}`);
  A.send({ t: 'talk', v: 5 });
  m = await B.next((x) => x.t === 'talk', 2000, 'talk clamp');
  ok(m.v === 1, 'talk clamped to 1');
  ok(await A.none((x) => x.t === 'talk'), 'sender does not get own talk');

  // chat
  A.send({ t: 'chat', text: '  hello <b>world</b>  ' + 'x'.repeat(400) });
  const ca = await A.next((x) => x.t === 'chat' && x.id === wa.id, 2000, 'chat echo A');
  const cb = await B.next((x) => x.t === 'chat' && x.id === wa.id, 2000, 'chat B');
  ok(ca.text === cb.text && cb.text.length === 300 && cb.text.startsWith('hello <b>world</b>'), 'chat sent to all incl. sender, capped 300', `len=${cb.text.length}`);
  ok(cb.name === pA.name && typeof cb.ts === 'number', 'chat has name and ts');
  A.send({ t: 'chat', text: '   ' });
  ok(await B.none((x) => x.t === 'chat' && x.id === wa.id), 'empty chat dropped');

  // profile
  A.send({ t: 'profile', name: 'Alicia', color: '#00ff00', avatar: avatarUrl || null });
  const pa = await A.next((x) => x.t === 'profile', 2000, 'profile echo');
  const pb = await B.next((x) => x.t === 'profile', 2000, 'profile on B');
  ok(pa.peer.name === 'Alicia' && pb.peer.color === '#00ff00' && pb.peer.id === wa.id, 'profile broadcast incl. sender');
  ok(Array.isArray(pb.peer.p) && pb.peer.p[0] === 1.23, 'profile peer carries last state');
  A.send({ t: 'profile', avatar: '/uploads/maps/../../x.glb' });
  m = await A.next((x) => x.t === 'error', 2000, 'error bad avatar');
  ok(/avatar/i.test(m.error), 'bad avatar in profile → error');
  A.send({ t: 'profile', avatar: null });
  m = await B.next((x) => x.t === 'profile' && x.peer.avatar === null, 2000, 'avatar reset');
  ok(m.peer.avatar === null, 'avatar null resets to default');

  // built-in skins
  while (!(await B.none((x) => x.t === 'profile', 60))) { /* the echo of the bad avatar above */ }
  A.send({ t: 'profile', avatar: 'skin:devil' });
  m = await B.next((x) => x.t === 'profile', 2000, 'devil skin');
  ok(m.peer.avatar === 'skin:devil', 'built-in skin shown to the others', m.peer.avatar);
  for (const bad of ['skin:nope', 'skin:', 'skin:devil/../x', 'devil', 'skin:constructor', { skin: 'devil' }, 7]) {
    A.send({ t: 'profile', avatar: bad });
    m = await A.next((x) => x.t === 'error', 2000, 'error bad skin');
    const back = await B.next((x) => x.t === 'profile', 2000, 'profile after bad skin');
    ok(/avatar/i.test(m.error) && back.peer.avatar === 'skin:devil', `unknown skin ${JSON.stringify(bad)} rejected, old one kept`);
  }

  // state extras: in the air, looking up or down
  A.send({ t: 'state', p: [1.234, 1, 2], r: 0, m: 0, a: 1, h: 9 });
  m = await B.next((x) => x.t === 'state', 2000, 'state with extras');
  ok(m.a === 1 && m.h === 1.5, 'jump flag and head pitch relayed (clamped)', JSON.stringify(m));
  A.send({ t: 'state', p: [1.234, 0, 2], r: 0, m: 0, h: 'up' });
  m = await B.next((x) => x.t === 'state', 2000, 'state without extras');
  ok(!('a' in m) && !('h' in m), 'missing or bad extras are left out');

  // emotes
  A.send({ t: 'emote', e: 'wave' });
  m = await B.next((x) => x.t === 'emote', 2000, 'emote');
  ok(m.id === wa.id && m.e === 'wave', 'emote relayed');
  ok(await A.none((x) => x.t === 'emote', 200), 'sender does not get its own emote');
  A.send({ t: 'emote', e: 'explode' });
  m = await A.next((x) => x.t === 'error', 2000, 'unknown emote');
  ok(/emote/i.test(m.error) && await B.none((x) => x.t === 'emote', 200), 'unknown emote rejected');
  A.send({ t: 'emote', e: 'dance' });
  await B.next((x) => x.t === 'emote' && x.e === 'dance', 2000, 'dance');
  const E = client(); await E.open();
  E.send({ t: 'hello', name: 'Eve', color: '#abcdef', avatar: 'skin:wizard' });
  const we = await E.next((x) => x.t === 'welcome', 2000, 'welcome E');
  const aInE = we.peers.find((p) => p.id === wa.id);
  ok(aInE.e === 'dance' && aInE.avatar === 'skin:devil', 'a late joiner sees the skin and the running dance');
  m = await B.next((x) => x.t === 'join', 2000, 'join E');
  ok(m.peer.avatar === 'skin:wizard', 'skin from hello is announced');
  A.send({ t: 'emote', e: null });
  m = await B.next((x) => x.t === 'emote', 2000, 'emote stop');
  ok(m.e === null, 'emote stop relayed');
  for (let i = 0; i < 40; i++) A.send({ t: 'emote', e: 'clap' });
  await new Promise((res) => setTimeout(res, 300));
  let claps = 0; while (!(await B.none((x) => x.t === 'emote', 50))) claps++;
  ok(claps > 0 && claps <= 6, 'emote flood is cut', `${claps} of 40`);
  await E.close();
  await B.next((x) => x.t === 'leave', 2000, 'leave E'); await A.next((x) => x.t === 'leave', 2000, 'leave E on A');
  A.send({ t: 'state', p: [1.23456, 0, -5.555], r: 0, m: 0 });
  A.send({ t: 'profile', avatar: null });
  await B.next((x) => x.t === 'profile' && x.peer.avatar === null, 2000, 'back to default');
  while (!(await B.none((x) => x.t === 'state' || x.t === 'profile' || x.t === 'emote', 60))) { /* empty the queue */ }

  // setMap
  if (mapUrl) {
    B.send({ t: 'setMap', url: mapUrl });
    const ma = await A.next((x) => x.t === 'map', 2000, 'map on A');
    const mb = await B.next((x) => x.t === 'map', 2000, 'map on B');
    ok(ma.url === mapUrl && mb.url === mapUrl && ma.by === join.peer.name, 'setMap broadcast to all with by=name', `${ma.by}`);
  }
  B.send({ t: 'setMap', url: '/uploads/avatars/abc.glb' });
  m = await B.next((x) => x.t === 'error', 2000, 'error bad map');
  ok(/map/i.test(m.error), 'non-map url rejected');
  B.send({ t: 'setMap', url: '/uploads/maps/000000000000.glb' });
  m = await B.next((x) => x.t === 'error', 2000, 'error missing map');
  ok(/map/i.test(m.error), 'missing map file rejected');

  // signal
  const sdp = { description: { type: 'offer', sdp: 'v=0\r\n...' } };
  A.send({ t: 'signal', to: wb.id, data: sdp });
  m = await B.next((x) => x.t === 'signal', 2000, 'signal');
  ok(m.from === wa.id && JSON.stringify(m.data) === JSON.stringify(sdp), 'signal relayed as-is with from');
  A.send({ t: 'signal', to: 'nobody', data: {} });
  ok(await B.none((x) => x.t === 'signal'), 'signal to unknown id dropped');

  // late joiner C sees map and both peers
  const C = client(); await C.open();
  C.send({ t: 'hello', name: 'Carol', color: '#123456', avatar: null });
  const wc = await C.next((x) => x.t === 'welcome', 2000, 'welcome C');
  ok(wc.peers.length === 2, 'C welcome lists 2 peers');
  if (mapUrl) ok(wc.map === mapUrl, 'C welcome has current map', wc.map);
  const aInC = wc.peers.find((p) => p.id === wa.id);
  ok(aInC && aInC.name === 'Alicia' && aInC.p[0] === 1.23, 'C sees A latest profile and position');

  // unknown type, bad json
  C.send({ t: 'wat' });
  m = await C.next((x) => x.t === 'error', 2000, 'unknown type error');
  ok(!!m.error, 'unknown type → error');
  C.send('{not json');
  m = await C.next((x) => x.t === 'error', 2000, 'bad json error');
  ok(/json/i.test(m.error), 'invalid JSON → error');

  // oversized message closes the socket
  const D = client(); await D.open();
  const closed = new Promise((res) => D.ws.once('close', (code) => res(code)));
  D.send({ t: 'hello', name: 'x'.repeat(70 * 1024) });
  const code = await Promise.race([closed, new Promise((r) => setTimeout(() => r('timeout'), 2000))]);
  ok(code === 1009, 'message > 64KB closes socket (1009)', String(code));

  // setMap back to default
  if (mapUrl) {
    C.send({ t: 'setMap', url: null });
    m = await A.next((x) => x.t === 'map', 2000, 'map default');
    ok(m.url === null && m.by === 'Carol', 'setMap null → default map');
  }

  // leave
  await B.close();
  m = await A.next((x) => x.t === 'leave', 2000, 'leave on A');
  ok(m.id === wb.id, 'A receives leave for B');
  m = await C.next((x) => x.t === 'leave', 2000, 'leave on C');
  ok(m.id === wb.id, 'C receives leave for B');

  await A.close(); await C.close();
  return { failures };
}

if (import.meta.url === `file://${process.argv[1]}`) {
  run().then(({ failures }) => { console.log(failures ? `\n${failures} FAILED` : '\nall WebSocket tests passed'); process.exit(failures ? 1 : 0); })
    .catch((e) => { console.error('✘', e.message); process.exit(1); });
}
