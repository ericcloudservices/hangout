// Starts a throwaway server on alternate ports with temp data dirs, runs HTTP + WS tests, stops it.
// Usage: npm test   (or: node server/test/run-all.js)
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..');
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'hangoutvr-test-'));
const PORT = process.env.TEST_PORT || '18443';
const HTTP_PORT = process.env.TEST_HTTP_PORT || '18080';

const env = {
  ...process.env, PORT, HTTP_PORT, HOST: '127.0.0.1',
  UPLOADS_DIR: path.join(tmp, 'uploads'), DATA_DIR: path.join(tmp, 'data'), CERTS_DIR: path.join(tmp, 'certs'),
  MAX_UPLOAD_MB: '5',
};
const srv = spawn(process.execPath, [path.join(root, 'server/index.js')], { env, stdio: ['ignore', 'pipe', 'pipe'] });
let log = '';
srv.stdout.on('data', (d) => { log += d; });
srv.stderr.on('data', (d) => { log += d; });

const stop = () => { try { srv.kill('SIGTERM'); } catch { /* */ } fs.rmSync(tmp, { recursive: true, force: true }); };

try {
  await new Promise((resolve, reject) => {
    const t = setTimeout(() => reject(new Error('server did not start:\n' + log)), 30000);
    const iv = setInterval(() => { if (log.includes('HangoutVR is running')) { clearTimeout(t); clearInterval(iv); resolve(); } }, 100);
    srv.once('exit', (c) => reject(new Error(`server exited (${c}):\n${log}`)));
  });
  process.env.BASE = `https://localhost:${PORT}`;
  process.env.WS_URL = `wss://localhost:${PORT}/ws`;
  const { run: runHttp } = await import('./http.test.js');
  const { run: runWs } = await import('./ws.test.js');

  // redirect check
  const http = await import('node:http');
  const loc = await new Promise((res) => http.get({ host: '127.0.0.1', port: HTTP_PORT, path: '/foo?x=1', headers: { host: 'myhost:' + HTTP_PORT } }, (r) => { res([r.statusCode, r.headers.location]); r.resume(); }));
  const redirectOk = loc[0] === 301 && loc[1] === `https://myhost:${PORT}/foo?x=1`;
  console.log(`${redirectOk ? '  ✔' : '  ✘'} HTTP port redirects to HTTPS — ${loc.join(' ')}`);

  const h = await runHttp();
  const w = await runWs({ mapUrl: h.mapUrl, avatarUrl: h.avatarUrl });
  const total = h.failures + w.failures + (redirectOk ? 0 : 1);

  const state = JSON.parse(fs.readFileSync(path.join(tmp, 'data', 'state.json'), 'utf8'));
  const stOk = 'map' in state;
  console.log(`${stOk ? '  ✔' : '  ✘'} data/state.json persisted — ${JSON.stringify(state)}`);

  console.log(total + (stOk ? 0 : 1) ? `\n${total + (stOk ? 0 : 1)} TEST(S) FAILED` : '\nALL TESTS PASSED');
  stop();
  process.exit(total + (stOk ? 0 : 1) ? 1 : 0);
} catch (e) {
  console.error('✘', e.message);
  console.error('--- server log ---\n' + log);
  stop();
  process.exit(1);
}
