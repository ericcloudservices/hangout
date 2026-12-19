// HTTP API tests. Usage: BASE=https://localhost:18443 node server/test/http.test.js
import { makeGLB } from './glb.js';

process.env.NODE_TLS_REJECT_UNAUTHORIZED = '0'; // self-signed test cert
const BASE = process.env.BASE || 'https://localhost:18443';
let failures = 0;
const ok = (cond, label, extra = '') => {
  console.log(`${cond ? '  ✔' : '  ✘'} ${label}${extra ? ' — ' + extra : ''}`);
  if (!cond) failures++;
};

async function upload(kind, buf, filename, name) {
  const fd = new FormData();
  fd.append('file', new Blob([buf]), filename);
  if (name !== undefined) fd.append('name', name);
  const r = await fetch(`${BASE}/api/upload?kind=${kind}`, { method: 'POST', body: fd });
  return { status: r.status, body: await r.json() };
}

export async function run() {
  console.log(`HTTP tests against ${BASE}`);

  let r = await fetch(`${BASE}/api/config`);
  let j = await r.json();
  ok(r.status === 200 && Array.isArray(j.iceServers), 'GET /api/config returns iceServers array', JSON.stringify(j));

  r = await fetch(`${BASE}/vendor/three/build/three.module.js`, { method: 'HEAD' });
  ok(r.status === 200 && /javascript/.test(r.headers.get('content-type') || ''), 'three.module.js served from /vendor/three', r.headers.get('content-type'));
  ok(r.headers.get('cache-control') === 'no-cache', 'JS has Cache-Control: no-cache');

  r = await fetch(`${BASE}/vendor/three/examples/jsm/loaders/GLTFLoader.js`, { method: 'HEAD' });
  ok(r.status === 200, 'three/addons GLTFLoader.js served');

  // valid avatar upload
  const glb = makeGLB();
  let u = await upload('avatar', glb, 'robot.glb', '  My  Robot\u0007  ');
  ok(u.status === 200 && u.body.ok === true, 'valid GLB avatar upload accepted', JSON.stringify(u.body));
  ok(/^\/uploads\/avatars\/[0-9a-f]{12}\.glb$/.test(u.body.url || ''), 'url is /uploads/avatars/<sha1-12>.glb', u.body.url);
  ok(u.body.name === 'My Robot' && u.body.kind === 'avatar', 'name sanitized, kind echoed', `${u.body.name}`);
  const avatarUrl = u.body.url;

  r = await fetch(`${BASE}${avatarUrl}`);
  const got = Buffer.from(await r.arrayBuffer());
  ok(r.status === 200 && got.equals(glb), 'uploaded file downloadable and identical');
  ok(r.headers.get('content-type') === 'model/gltf-binary', 'served as model/gltf-binary', r.headers.get('content-type'));

  // map upload with name taken from filename
  const glb2 = makeGLB({ asset: { version: '2.0' }, scenes: [{ name: 'map' }] });
  u = await upload('map', glb2, 'Castle Level.glb');
  ok(u.status === 200 && u.body.ok && /^\/uploads\/maps\//.test(u.body.url) && u.body.name === 'Castle Level', 'map upload; name defaults to filename', JSON.stringify(u.body));
  const mapUrl = u.body.url;

  // invalid uploads
  u = await upload('avatar', Buffer.from('this is definitely not a glb file at all'), 'fake.glb');
  ok(u.status === 400 && u.body.ok === false && u.body.error, 'non-GLB rejected with 400', u.body.error);
  const badVer = makeGLB(); badVer.writeUInt32LE(1, 4);
  u = await upload('avatar', badVer, 'v1.glb');
  ok(u.status === 400 && u.body.ok === false, 'GLB version 1 rejected', u.body.error);
  const truncated = makeGLB().subarray(0, 22);
  u = await upload('avatar', truncated, 'trunc.glb');
  ok(u.status === 400 && u.body.ok === false, 'truncated GLB rejected', u.body.error);
  u = await upload('hat', glb, 'x.glb');
  ok(u.status === 400 && u.body.ok === false, 'bad kind rejected', u.body.error);
  r = await fetch(`${BASE}/api/upload?kind=avatar`, { method: 'POST', body: new FormData() });
  j = await r.json();
  ok(r.status === 400 && j.ok === false, 'missing file rejected', j.error);

  // assets list
  r = await fetch(`${BASE}/api/assets`);
  j = await r.json();
  ok(Array.isArray(j.avatars) && Array.isArray(j.maps), '/api/assets has avatars and maps');
  ok(j.avatars.some((a) => a.url === avatarUrl && a.name === 'My Robot'), 'avatar listed with name');
  ok(j.maps[0]?.url === mapUrl, 'map listed (newest first)');

  // path traversal attempt
  r = await fetch(`${BASE}/uploads/..%2fpackage.json`);
  ok(r.status === 404 || r.status === 400 || r.status === 403, 'no traversal out of /uploads', String(r.status));

  r = await fetch(`${BASE}/api/nope`);
  ok(r.status === 404, 'unknown /api route → 404 JSON');

  return { failures, avatarUrl, mapUrl };
}

if (import.meta.url === `file://${process.argv[1]}`) {
  run().then(({ failures }) => { console.log(failures ? `\n${failures} FAILED` : '\nall HTTP tests passed'); process.exit(failures ? 1 : 0); })
    .catch((e) => { console.error(e); process.exit(1); });
}
