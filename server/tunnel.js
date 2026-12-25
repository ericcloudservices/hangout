// Sharing: an optional Cloudflare quick tunnel (cloudflared), the public/LAN link list for the
// Invite button (GET /api/share) and a QR code for those links (GET /api/share/qr.svg?u=...).
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawn } from 'node:child_process';
import express from 'express';
import { lanIPv4s } from './certs.js';

const QUICK_URL_RE = /https:\/\/([a-z0-9-]+)\.trycloudflare\.com\b/i;
const MIN_BACKOFF_MS = 2000;
const MAX_BACKOFF_MS = 60000;
const STABLE_MS = 60000;           // a process that ran this long resets the backoff

const state = {
  publicUrl: null,                 // current public URL (fixed PUBLIC_URL or the quick-tunnel URL)
  kind: null,                      // 'fixed' | 'quick-tunnel' | null
  lan: [],
};

/** The data returned by GET /api/share. */
export function getShareInfo() {
  return { public: state.publicUrl, lan: state.lan.slice(), kind: state.publicUrl ? state.kind : null };
}

/** Builds the list of LAN links (the same ones printed at startup, minus virtual interfaces). */
export function computeLanUrls({ https, port }) {
  const proto = https ? 'https' : 'http';
  const portPart = (https && port === 443) || (!https && port === 80) ? '' : `:${port}`;
  const urls = [];
  for (const { ifname, address } of lanIPv4s()) {
    if (/^(docker|br-|veth|virbr)/.test(ifname)) continue;
    urls.push(`${proto}://${address}${portPart}/`);
  }
  const host = os.hostname().split('.')[0];
  if (host) urls.push(`${proto}://${host}.local${portPart}/`);
  return urls;
}

/** Express router: GET /api/share and GET /api/share/qr.svg?u=<url>. */
export function createShareRouter() {
  const router = express.Router();
  let qrLib = null;
  router.get('/api/share', (req, res) => {
    res.setHeader('Cache-Control', 'no-store');
    res.json(getShareInfo());
  });
  router.get('/api/share/qr.svg', async (req, res, next) => {
    try {
      const u = typeof req.query.u === 'string' ? req.query.u : '';
      const allowed = [state.publicUrl, ...state.lan].filter(Boolean);
      // Only the current links: this is not an open QR-code generator.
      if (!u || !allowed.includes(u)) return res.status(404).json({ ok: false, error: 'Unknown link' });
      if (!qrLib) qrLib = (await import('qrcode')).default;
      const svg = await qrLib.toString(u, { type: 'svg', margin: 1, errorCorrectionLevel: 'M', color: { dark: '#000000', light: '#ffffff' } });
      res.setHeader('Cache-Control', 'no-store');
      res.type('image/svg+xml').send(svg);
    } catch (e) {
      next(e);
    }
  });
  return router;
}

// ---------------------------------------------------------------- cloudflared

/** Finds the cloudflared binary: CLOUDFLARED_PATH, then PATH, /opt/homebrew/bin, /usr/local/bin. */
export function findCloudflared(override) {
  const isExec = (p) => {
    try { fs.accessSync(p, fs.constants.X_OK); return fs.statSync(p).isFile(); } catch { return false; }
  };
  if (override) return isExec(override) ? override : null;
  const exe = process.platform === 'win32' ? 'cloudflared.exe' : 'cloudflared';
  const dirs = [...String(process.env.PATH || '').split(path.delimiter), '/opt/homebrew/bin', '/usr/local/bin', '/usr/bin'];
  for (const d of dirs) {
    if (!d) continue;
    const p = path.join(d, exe);
    if (isExec(p)) return p;
  }
  return null;
}

function printInstallHints(override) {
  const lines = [
    '',
    '  ┌──────────────────────────────────────────────────────────────',
    override
      ? `  │  Public link: CLOUDFLARED_PATH=${override} is not an executable file.`
      : '  │  Public link: "cloudflared" is not installed, so there is no public link.',
    '  │  The game keeps running for friends on your Wi-Fi (LAN links above).',
    '  │',
    '  │  Install cloudflared, then run "npm run share" again:',
    '  │    macOS:          brew install cloudflared',
    '  │    Debian/Ubuntu:  see docs/SHARING.md (Cloudflare apt repo, 4 commands)',
    '  │    Other:          https://developers.cloudflare.com/cloudflare-one/connections/connect-networks/downloads/',
    '  └──────────────────────────────────────────────────────────────',
    '',
  ];
  console.log(lines.join('\n'));
}

function printBanner(url) {
  const msg = `Send this link to friends:  ${url}`;
  const width = Math.max(msg.length, 62) + 4;
  const bar = '═'.repeat(width);
  const pad = (s) => `  ║  ${s}${' '.repeat(Math.max(0, width - 2 - s.length))}║`;
  console.log([
    '',
    `  ╔${bar}╗`,
    pad(''),
    pad(msg),
    pad(''),
    pad('Works from anywhere (no Wi-Fi needed); friends install nothing.'),
    pad('This link CHANGES every time the server or tunnel restarts.'),
    pad('For a permanent link, see docs/SHARING.md (Tailscale Funnel).'),
    pad(''),
    `  ╚${bar}╝`,
    '',
  ].join('\n'));
}

/** Copies text to the system clipboard; best effort, never throws. Resolves to the tool used or null. */
export function copyToClipboard(text) {
  const tools = [];
  if (process.platform === 'darwin') tools.push(['pbcopy', []]);
  else if (process.platform === 'win32') tools.push(['clip', []]);
  else {
    if (process.env.WAYLAND_DISPLAY) tools.push(['wl-copy', []]);
    if (process.env.DISPLAY) tools.push(['xclip', ['-selection', 'clipboard']], ['xsel', ['--clipboard', '--input']]);
    if (fs.existsSync('/proc/sys/fs/binfmt_misc/WSLInterop')) tools.push(['clip.exe', []]);
  }
  return new Promise((resolve) => {
    const tryNext = (i) => {
      if (i >= tools.length) return resolve(null);
      const [cmd, args] = tools[i];
      let done = false;
      const finish = (ok) => { if (done) return; done = true; clearTimeout(timer); ok ? resolve(cmd) : tryNext(i + 1); };
      let child;
      try {
        child = spawn(cmd, args, { stdio: ['pipe', 'ignore', 'ignore'] });
      } catch { return finish(false); }
      // xclip/wl-copy fork a helper that keeps serving the selection; we only wait for the parent.
      const timer = setTimeout(() => { try { child.kill(); } catch {} finish(false); }, 3000);
      child.on('error', () => finish(false));
      child.on('exit', (code) => finish(code === 0));
      child.stdin.on('error', () => {});
      child.stdin.end(text);
    };
    tryNext(0);
  });
}

function saveShareUrl(dataDir, url) {
  try {
    fs.mkdirSync(dataDir, { recursive: true });
    fs.writeFileSync(path.join(dataDir, 'share-url.txt'), url ? url + '\n' : '');
  } catch (e) {
    console.warn('[tunnel] could not write share-url.txt:', e.message);
  }
}

/**
 * Sets up sharing. Always fills the LAN list; uses PUBLIC_URL if set, otherwise starts a quick tunnel
 * when `tunnel` is true. Returns { stop() } — call stop() on shutdown so no cloudflared is left behind.
 */
export function startSharing({ https, port, httpPort, tunnel, publicUrl, cloudflaredPath, dataDir }) {
  state.lan = computeLanUrls({ https, port: https ? port : (httpPort || port) });

  if (publicUrl) {
    let u = publicUrl.trim();
    if (!/^https?:\/\//i.test(u)) u = 'https://' + u;
    if (!u.endsWith('/')) u += '/';
    state.publicUrl = u;
    state.kind = 'fixed';
    saveShareUrl(dataDir, u);
    console.log(`[share] public link (PUBLIC_URL): ${u}`);
    if (tunnel) console.log('[share] PUBLIC_URL is set, so the Cloudflare quick tunnel is not started.');
    return { stop() {} };
  }
  if (!tunnel) return { stop() {} };

  const bin = findCloudflared(cloudflaredPath);
  if (!bin) {
    printInstallHints(cloudflaredPath);
    return { stop() {} };
  }

  const origin = https ? `https://localhost:${port}` : `http://localhost:${httpPort || port}`;
  const args = ['tunnel', '--no-autoupdate', '--url', origin];
  if (https) args.push('--no-tls-verify');   // our own self-signed cert on localhost

  let child = null;
  let stopped = false;
  let backoff = MIN_BACKOFF_MS;
  let restartTimer = null;

  const setUrl = (url) => {
    state.publicUrl = url;
    state.kind = url ? 'quick-tunnel' : null;
  };

  const launch = () => {
    if (stopped) return;
    console.log(`[tunnel] starting ${bin} ${args.join(' ')}`);
    const startedAt = Date.now();
    let found = false;
    try {
      child = spawn(bin, args, { stdio: ['ignore', 'pipe', 'pipe'] });
    } catch (e) {
      console.warn('[tunnel] could not start cloudflared:', e.message);
      return scheduleRestart(startedAt);
    }
    const me = child;
    const recent = [];           // cloudflared's last lines, shown if no link arrives
    console.log('[tunnel] waiting for Cloudflare to hand out a public link (usually 5-20 seconds)...');
    const slowTimers = [25000, 60000].map((ms) => setTimeout(() => {
      if (found || child !== me) return;
      console.warn(`[tunnel] still no public link after ${ms / 1000} s. cloudflared's last messages:`);
      for (const l of (recent.length ? recent : ['(cloudflared has printed nothing yet)'])) console.warn('    ' + l);
      console.warn('[tunnel] Common causes: no internet, a VPN/firewall blocking Cloudflare, Cloudflare rate-limiting quick');
      console.warn('[tunnel] tunnels (wait a few minutes), or a ~/.cloudflared/config.yml file (rename it and try again).');
    }, ms));
    me.once('exit', () => slowTimers.forEach(clearTimeout));
    const onData = (buf) => {
      me._acc = ((me._acc || '') + buf.toString('utf8')).slice(-8192);
      if (found) return;
      const lines = me._acc.split(/\r?\n/);
      me._acc = lines.pop();     // keep the partial last line
      for (const line of lines) {
        if (line.trim()) { recent.push(line.trim()); if (recent.length > 8) recent.shift(); }
        if (/\b(ERR|WRN)\b|error|failed/i.test(line) && !QUICK_URL_RE.test(line.replace(/api\.trycloudflare\.com/gi, ''))) console.warn('[cloudflared] ' + line.trim());
        const m = QUICK_URL_RE.exec(line);
        if (!m || m[1].toLowerCase() === 'api') continue;   // api.trycloudflare.com shows up in error messages
        found = true;
        const url = `https://${m[1].toLowerCase()}.trycloudflare.com/`;
        setUrl(url);
        saveShareUrl(dataDir, url);
        printBanner(url);
        copyToClipboard(url).then((tool) => {
          if (tool) console.log(`[share] the link is copied to your clipboard (${tool}) — just paste it to your friends.`);
        });
        break;
      }
    };
    child.stdout.on('data', onData);
    child.stderr.on('data', onData);
    child.on('error', (e) => console.warn('[tunnel] cloudflared error:', e.message));
    child.on('exit', (code, signal) => {
      if (child === me) child = null;
      if (found) { setUrl(null); saveShareUrl(dataDir, ''); }
      if (stopped) return;
      console.warn(`[tunnel] cloudflared exited (${signal || 'code ' + code}); the public link no longer works.`);
      scheduleRestart(startedAt);
    });
  };

  const scheduleRestart = (startedAt) => {
    if (stopped) return;
    if (Date.now() - startedAt > STABLE_MS) backoff = MIN_BACKOFF_MS;
    const wait = backoff;
    backoff = Math.min(MAX_BACKOFF_MS, backoff * 2);
    console.warn(`[tunnel] restarting in ${Math.round(wait / 1000)} s (you will get a NEW link)`);
    restartTimer = setTimeout(launch, wait);
  };

  // Last-resort cleanup: if the process exits any other way, still kill the child.
  const onExit = () => { if (child) { try { child.kill('SIGKILL'); } catch {} } };
  process.on('exit', onExit);

  launch();

  return {
    /** Stops cloudflared (SIGTERM, then SIGKILL after 2 s). Resolves when it is gone. */
    stop() {
      stopped = true;
      clearTimeout(restartTimer);
      const c = child;
      if (!c || c.exitCode !== null || c.signalCode !== null) return Promise.resolve();
      return new Promise((resolve) => {
        const t = setTimeout(() => { try { c.kill('SIGKILL'); } catch {} resolve(); }, 2000);
        c.once('exit', () => { clearTimeout(t); resolve(); });
        try { c.kill('SIGTERM'); } catch { clearTimeout(t); resolve(); }
      });
    },
  };
}
