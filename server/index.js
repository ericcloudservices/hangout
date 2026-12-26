// Hangout server: static files, upload API, WebSocket room, HTTPS with a self-signed cert.
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import http from 'node:http';
import https from 'node:https';
import express from 'express';
import { config } from './config.js';
import { loadOrCreateCert, lanIPv4s } from './certs.js';
import { createAssetStore, createUploadRouter } from './assets.js';
import { createRoom } from './room.js';
import { createMinigamesRouter, listLocalMinigames } from './minigames.js';
import { createShareRouter, startSharing } from './tunnel.js';

const store = createAssetStore({ uploadsDir: config.UPLOADS_DIR });
const minigamesDir = process.env.MINIGAMES_DIR ? path.resolve(process.env.MINIGAMES_DIR) : path.join(config.ROOT, 'minigames');
const room = createRoom({
  voiceOf: (url) => listLocalMinigames(minigamesDir).find((g) => g.url === url)?.voice || null,
  dataDir: config.DATA_DIR,
  maxPlayers: config.MAX_PLAYERS,
  maxPayload: config.WS_MAX_PAYLOAD,
  heartbeatMs: config.HEARTBEAT_MS,
  assetExists: (url) => store.exists(url),
});

const app = express();
app.disable('x-powered-by');
app.set('trust proxy', 'loopback');

app.use((req, res, next) => {
  res.setHeader('X-Content-Type-Options', 'nosniff');
  next();
});

const noCacheExt = /\.(m?js|html|css|json|map)$/i;
const staticOpts = {
  setHeaders(res, filePath) {
    if (noCacheExt.test(filePath)) res.setHeader('Cache-Control', 'no-cache');
  },
};

// API
app.get('/api/assets', (req, res) => {
  res.setHeader('Cache-Control', 'no-store');
  res.json(store.list());
});
app.get('/api/config', (req, res) => {
  res.setHeader('Cache-Control', 'no-store');
  res.json({ iceServers: config.ICE_SERVERS });
});
app.get('/api/status', (req, res) => {
  res.setHeader('Cache-Control', 'no-store');
  res.json({ ok: true, players: room.playerCount, maxPlayers: config.MAX_PLAYERS, map: room.map });
});
app.use(createUploadRouter({ store, maxUploadMB: config.MAX_UPLOAD_MB }));
app.use(createShareRouter());
// Minigames: GET /api/minigames and the host's minigames/ folder at /minigames/ (CORS *). Not part of the main game.
app.use(createMinigamesRouter({ dir: minigamesDir }));
app.use('/api', (req, res) => res.status(404).json({ ok: false, error: 'Not found' }));

// Uploaded models: content-addressed file names, so they can be cached forever.
app.use('/uploads', express.static(config.UPLOADS_DIR, {
  index: false,
  dotfiles: 'deny',
  immutable: true,
  maxAge: '365d',
  setHeaders(res, filePath) {
    if (filePath.endsWith('.glb')) res.setHeader('Content-Type', 'model/gltf-binary');
    if (filePath.endsWith('.json')) res.setHeader('Cache-Control', 'no-cache');
  },
}));

// three.js straight from node_modules (no CDN; works on an offline LAN).
app.use('/vendor/three', express.static(config.THREE_DIR, staticOpts));

// The browser app.
app.use(express.static(config.PUBLIC_DIR, staticOpts));

app.use((req, res) => {
  if (req.path === '/' && !fs.existsSync(path.join(config.PUBLIC_DIR, 'index.html'))) {
    return res.status(503).type('text').send('Hangout server is running, but public/index.html is missing.');
  }
  res.status(404).type('text').send('Not found');
});

app.use((err, req, res, _next) => {
  console.error('[http] error', err);
  if (res.headersSent) return;
  res.status(500).json({ ok: false, error: 'Internal server error' });
});

function redirectApp(httpsPort) {
  return (req, res) => {
    let host = String(req.headers.host || 'localhost');
    // strip the port, keep IPv6 brackets
    const m = /^(\[[^\]]+\]|[^:]+)(?::\d+)?$/.exec(host);
    host = m ? m[1] : 'localhost';
    if (!/^[\w.\-\[\]:]+$/.test(host)) host = 'localhost';
    const portPart = httpsPort === 443 ? '' : `:${httpsPort}`;
    let url = '/';
    try { url = new URL(req.url, 'http://x').pathname + new URL(req.url, 'http://x').search; } catch { /* default */ }
    res.writeHead(301, { Location: `https://${host}${portPart}${url}`, 'Cache-Control': 'no-cache' });
    res.end();
  };
}

function listen(server, port, label) {
  return new Promise((resolve, reject) => {
    server.once('error', (e) => {
      if (e.code === 'EADDRINUSE') reject(new Error(`${label} port ${port} is already in use (set ${label === 'HTTPS' ? 'PORT' : 'HTTP_PORT'} to change it)`));
      else reject(e);
    });
    server.listen(port, config.HOST, resolve);
  });
}

function printUrls(proto, port) {
  const ips = lanIPv4s();
  const portPart = (proto === 'https' && port === 443) || (proto === 'http' && port === 80) ? '' : `:${port}`;
  console.log('');
  console.log('  ┌──────────────────────────────────────────────────────────────');
  console.log('  │  Hangout is running!  Share one of these URLs with friends:');
  console.log('  │');
  for (const { ifname, address } of ips) {
    const note = /^(docker|br-|veth|virbr)/.test(ifname) ? '  (virtual interface)' : (/^100\./.test(address) || /tailscale/.test(ifname) ? '  (Tailscale)' : '');
    console.log(`  │    ${proto}://${address}${portPart}   [${ifname}]${note}`);
  }
  console.log(`  │    ${proto}://${os.hostname().split('.')[0]}.local${portPart}   (mDNS, if your network supports it)`);
  console.log(`  │    ${proto}://localhost${portPart}   (this machine)`);
  console.log('  │');
  if (proto === 'https') {
    console.log('  │  The certificate is self-signed: each friend clicks "Advanced → Proceed"');
    console.log('  │  once. HTTPS is required for microphones to work in the browser.');
  } else {
    console.log('  │  WARNING: plain HTTP. Microphones only work on http://localhost, not from');
    console.log('  │  other machines. Enable HTTPS (default) for voice chat.');
  }
  console.log('  └──────────────────────────────────────────────────────────────');
  console.log('');
}

async function main() {
  const servers = [];
  if (config.HTTPS) {
    const tls = await loadOrCreateCert({ certsDir: config.CERTS_DIR, tlsCert: config.TLS_CERT, tlsKey: config.TLS_KEY });
    console.log(`[tls] using ${tls.source}`);
    const httpsServer = https.createServer({ cert: tls.cert, key: tls.key }, app);
    httpsServer.on('upgrade', room.handleUpgrade);
    await listen(httpsServer, config.PORT, 'HTTPS');
    servers.push(httpsServer);
    console.log(`[http] HTTPS listening on ${config.HOST}:${config.PORT}`);

    if (config.HTTP_PORT) {
      const httpServer = config.HTTP_REDIRECT ? http.createServer(redirectApp(config.PORT)) : http.createServer(app);
      if (!config.HTTP_REDIRECT) httpServer.on('upgrade', room.handleUpgrade);
      try {
        await listen(httpServer, config.HTTP_PORT, 'HTTP');
        servers.push(httpServer);
        console.log(`[http] HTTP  listening on ${config.HOST}:${config.HTTP_PORT} (${config.HTTP_REDIRECT ? 'redirects to HTTPS' : 'serves the app'})`);
      } catch (e) {
        console.warn(`[http] ${e.message} — continuing with HTTPS only`);
      }
    }
    printUrls('https', config.PORT);
  } else {
    const port = config.HTTP_PORT || config.PORT;
    const httpServer = http.createServer(app);
    httpServer.on('upgrade', room.handleUpgrade);
    await listen(httpServer, port, 'HTTP');
    servers.push(httpServer);
    console.log(`[http] HTTPS disabled; plain HTTP listening on ${config.HOST}:${port}`);
    printUrls('http', port);
  }

  const sharing = startSharing({
    https: config.HTTPS, port: config.PORT, httpPort: config.HTTP_PORT, tunnel: config.TUNNEL,
    publicUrl: config.PUBLIC_URL, cloudflaredPath: config.CLOUDFLARED_PATH, dataDir: config.DATA_DIR,
  });

  let stopping = false;
  const shutdown = (sig) => {
    if (stopping) return;
    stopping = true;
    console.log(`\n[server] ${sig} received, shutting down`);
    room.close();
    sharing.stop();
    for (const s of servers) { s.close(); s.closeAllConnections?.(); }
    setTimeout(() => process.exit(0), 500).unref();
  };
  process.on('SIGINT', () => shutdown('SIGINT'));
  process.on('SIGTERM', () => shutdown('SIGTERM'));
}

main().catch((e) => {
  console.error('[server] failed to start:', e.message);
  process.exit(1);
});
