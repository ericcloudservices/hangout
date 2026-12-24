// Central configuration, read once from environment variables.
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));

function intEnv(name, def, min = 0, max = Number.MAX_SAFE_INTEGER) {
  const raw = process.env[name];
  if (raw === undefined || raw === '') return def;
  const n = Number.parseInt(raw, 10);
  if (!Number.isFinite(n) || n < min || n > max) {
    console.warn(`[config] ignoring invalid ${name}=${raw}, using ${def}`);
    return def;
  }
  return n;
}

function boolEnv(name, def) {
  const raw = process.env[name];
  if (raw === undefined || raw === '') return def;
  return !/^(0|false|no|off)$/i.test(raw.trim());
}

function iceServersEnv() {
  const raw = process.env.ICE_SERVERS;
  // Default: a public STUN server so voice also connects over the internet (a LAN works with or without it).
  // Set ICE_SERVERS='[]' for a fully offline LAN.
  if (!raw) return [{ urls: 'stun:stun.l.google.com:19302' }];
  try {
    const v = JSON.parse(raw);
    if (Array.isArray(v)) return v;
    console.warn('[config] ICE_SERVERS must be a JSON array; ignoring');
  } catch (e) {
    console.warn('[config] ICE_SERVERS is not valid JSON; ignoring:', e.message);
  }
  return [];
}

const ROOT = path.resolve(__dirname, '..');

export const config = {
  ROOT,
  PUBLIC_DIR: path.join(ROOT, 'public'),
  THREE_DIR: path.join(ROOT, 'node_modules', 'three'),
  UPLOADS_DIR: process.env.UPLOADS_DIR ? path.resolve(process.env.UPLOADS_DIR) : path.join(ROOT, 'uploads'),
  DATA_DIR: process.env.DATA_DIR ? path.resolve(process.env.DATA_DIR) : path.join(ROOT, 'data'),
  CERTS_DIR: process.env.CERTS_DIR ? path.resolve(process.env.CERTS_DIR) : path.join(ROOT, 'certs'),

  HOST: process.env.HOST || '0.0.0.0',
  PORT: intEnv('PORT', 8443, 1, 65535),
  HTTP_PORT: intEnv('HTTP_PORT', 8080, 0, 65535), // 0 disables the plain-HTTP listener
  HTTPS: boolEnv('HTTPS', true),
  // When HTTPS is on, the HTTP port redirects to HTTPS. HTTP_REDIRECT=0 makes it serve the app instead
  // (useful behind a tunnel/reverse proxy that terminates TLS itself).
  HTTP_REDIRECT: boolEnv('HTTP_REDIRECT', true),
  TLS_CERT: process.env.TLS_CERT || '',
  TLS_KEY: process.env.TLS_KEY || '',

  MAX_PLAYERS: intEnv('MAX_PLAYERS', 32, 1, 1000),
  MAX_UPLOAD_MB: intEnv('MAX_UPLOAD_MB', 100, 1, 4096),
  ICE_SERVERS: iceServersEnv(),
  WS_MAX_PAYLOAD: 64 * 1024,
  HEARTBEAT_MS: intEnv('HEARTBEAT_MS', 15000, 1000, 600000),

  // Sharing (server/tunnel.js). TUNNEL=1 (or `npm run share`, or `npm start -- --share`) starts a
  // Cloudflare quick tunnel; PUBLIC_URL is a fixed public link (Tailscale Funnel, named tunnel) shown instead.
  TUNNEL: boolEnv('TUNNEL', false) || process.argv.includes('--share'),
  PUBLIC_URL: (process.env.PUBLIC_URL || '').trim(),
  CLOUDFLARED_PATH: process.env.CLOUDFLARED_PATH || '',
};
