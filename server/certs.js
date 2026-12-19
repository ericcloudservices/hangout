// TLS certificate handling: user-provided cert/key, or an auto-generated self-signed cert
// whose SANs cover localhost, 127.0.0.1, the hostname and every LAN IPv4 address.
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import crypto from 'node:crypto';
import { execFileSync } from 'node:child_process';

export function lanIPv4s() {
  const out = [];
  for (const [ifname, addrs] of Object.entries(os.networkInterfaces())) {
    for (const a of addrs || []) {
      const fam = typeof a.family === 'string' ? a.family : (a.family === 4 ? 'IPv4' : 'IPv6');
      if (fam === 'IPv4' && !a.internal) out.push({ ifname, address: a.address });
    }
  }
  return out;
}

function wantedNames() {
  const host = os.hostname();
  const dns = new Set(['localhost']);
  if (host) {
    dns.add(host);
    dns.add(`${host.split('.')[0]}.local`);   // mDNS/Bonjour name, e.g. my-laptop.local
  }
  const ips = new Set(['127.0.0.1', ...lanIPv4s().map((x) => x.address)]);
  return { dns: [...dns].sort(), ips: [...ips].sort() };
}

function certIsUsable(certPem, names) {
  try {
    const x = new crypto.X509Certificate(certPem);
    const validTo = new Date(x.validTo).getTime();
    if (!Number.isFinite(validTo) || validTo - Date.now() < 14 * 24 * 3600 * 1000) return false;
    const san = x.subjectAltName || '';
    for (const d of names.dns) if (!san.includes(`DNS:${d}`)) return false;
    for (const ip of names.ips) if (!san.includes(`IP Address:${ip}`)) return false;
    return true;
  } catch {
    return false;
  }
}

async function generateWithSelfsigned(names) {
  const { default: selfsigned } = await import('selfsigned');
  const notBeforeDate = new Date(Date.now() - 24 * 3600 * 1000);
  const notAfterDate = new Date(Date.now() + 820 * 24 * 3600 * 1000);
  const pems = await selfsigned.generate(
    [
      { name: 'commonName', value: names.dns.find((d) => d !== 'localhost') || 'localhost' },
      { name: 'organizationName', value: 'HangoutVR self-signed' },
    ],
    {
      keyType: 'rsa',
      keySize: 2048,
      algorithm: 'sha256',
      notBeforeDate,
      notAfterDate,
      extensions: [
        { name: 'basicConstraints', cA: false, critical: true },
        { name: 'keyUsage', digitalSignature: true, keyEncipherment: true, critical: true },
        { name: 'extKeyUsage', serverAuth: true },
        {
          name: 'subjectAltName',
          altNames: [
            ...names.dns.map((value) => ({ type: 2, value })),
            ...names.ips.map((ip) => ({ type: 7, ip })),
          ],
        },
      ],
    }
  );
  return { cert: pems.cert, key: pems.private };
}

function generateWithOpenssl(names, dir) {
  const keyPath = path.join(dir, 'tmp-key.pem');
  const certPath = path.join(dir, 'tmp-cert.pem');
  const san = [...names.dns.map((d) => `DNS:${d}`), ...names.ips.map((i) => `IP:${i}`)].join(',');
  execFileSync('openssl', [
    'req', '-x509', '-newkey', 'rsa:2048', '-sha256', '-nodes', '-days', '820',
    '-keyout', keyPath, '-out', certPath,
    '-subj', '/CN=HangoutVR self-signed',
    '-addext', `subjectAltName=${san}`,
    '-addext', 'extendedKeyUsage=serverAuth',
  ], { stdio: 'ignore' });
  const res = { cert: fs.readFileSync(certPath, 'utf8'), key: fs.readFileSync(keyPath, 'utf8') };
  fs.rmSync(keyPath, { force: true });
  fs.rmSync(certPath, { force: true });
  return res;
}

/** Returns { cert, key, source } (PEM strings). */
export async function loadOrCreateCert({ certsDir, tlsCert, tlsKey }) {
  if (tlsCert || tlsKey) {
    if (!tlsCert || !tlsKey) throw new Error('Set both TLS_CERT and TLS_KEY (or neither).');
    return { cert: fs.readFileSync(tlsCert), key: fs.readFileSync(tlsKey), source: `TLS_CERT=${tlsCert}` };
  }

  fs.mkdirSync(certsDir, { recursive: true });
  const certPath = path.join(certsDir, 'cert.pem');
  const keyPath = path.join(certsDir, 'key.pem');
  const names = wantedNames();

  if (fs.existsSync(certPath) && fs.existsSync(keyPath)) {
    const certPem = fs.readFileSync(certPath, 'utf8');
    if (certIsUsable(certPem, names)) {
      return { cert: certPem, key: fs.readFileSync(keyPath, 'utf8'), source: `${certPath} (existing self-signed)` };
    }
    console.log('[tls] host names / IP addresses changed (or cert expiring): regenerating self-signed certificate');
  } else {
    console.log('[tls] generating a self-signed certificate (first run)');
  }

  let pems;
  try {
    pems = await generateWithSelfsigned(names);
  } catch (e) {
    console.warn('[tls] selfsigned failed, trying openssl:', e.message);
    pems = generateWithOpenssl(names, certsDir);
  }
  fs.writeFileSync(keyPath, pems.key, { mode: 0o600 });
  fs.writeFileSync(certPath, pems.cert);
  fs.writeFileSync(path.join(certsDir, 'names.json'), JSON.stringify(names, null, 2));
  console.log(`[tls] certificate SANs: ${[...names.dns, ...names.ips].join(', ')}`);
  return { cert: pems.cert, key: pems.key, source: `${certPath} (new self-signed)` };
}
