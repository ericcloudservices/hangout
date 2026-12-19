// Upload API and asset index (uploads/index.json).
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import express from 'express';
import multer from 'multer';

export const KINDS = { avatar: 'avatars', map: 'maps' };
const URL_RE = /^\/uploads\/(avatars|maps)\/[A-Za-z0-9_-]{1,64}\.glb$/;

/** Returns the url if it is an allowed upload URL for the given dirs (array of 'avatars'|'maps'), else null. */
export function sanitizeUploadUrl(url, dirs = ['avatars', 'maps']) {
  if (typeof url !== 'string') return null;
  const u = url.trim();
  if (u.length > 200) return null;
  const m = URL_RE.exec(u);
  if (!m || !dirs.includes(m[1])) return null;
  return u;
}

export function cleanText(s, max) {
  if (typeof s !== 'string') return '';
  // strip control chars and bidi overrides, collapse whitespace
  return s
    .replace(/[\u0000-\u001f\u007f-\u009f\u200b-\u200f\u202a-\u202e\u2066-\u2069\ufeff]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, max)
    .trim();
}

/** Validates a GLB container: 'glTF' magic, version 2, sane declared length, first chunk is JSON. */
export function validateGLB(buf) {
  if (!Buffer.isBuffer(buf) || buf.length < 20) return 'File is too small to be a .glb';
  if (buf.toString('latin1', 0, 4) !== 'glTF') return 'Not a GLB file (missing "glTF" header). Export as glTF Binary (.glb) from Blender.';
  const version = buf.readUInt32LE(4);
  if (version !== 2) return `Unsupported glTF version ${version} (need 2)`;
  const length = buf.readUInt32LE(8);
  if (length < 20 || length > buf.length) return 'Corrupt GLB (declared length does not match file size)';
  const chunkLen = buf.readUInt32LE(12);
  const chunkType = buf.readUInt32LE(16);
  if (chunkType !== 0x4e4f534a) return 'Corrupt GLB (first chunk is not JSON)';
  if (20 + chunkLen > length) return 'Corrupt GLB (JSON chunk overruns file)';
  return null;
}

export function createAssetStore({ uploadsDir }) {
  const indexPath = path.join(uploadsDir, 'index.json');
  for (const d of Object.values(KINDS)) fs.mkdirSync(path.join(uploadsDir, d), { recursive: true });

  let index = { avatars: [], maps: [] };
  try {
    const raw = JSON.parse(fs.readFileSync(indexPath, 'utf8'));
    for (const d of Object.values(KINDS)) if (Array.isArray(raw[d])) index[d] = raw[d];
  } catch { /* no index yet */ }

  function save() {
    const tmp = indexPath + '.tmp';
    fs.writeFileSync(tmp, JSON.stringify(index, null, 2));
    fs.renameSync(tmp, indexPath);
  }

  function fileForUrl(url) {
    const u = sanitizeUploadUrl(url);
    if (!u) return null;
    return path.join(uploadsDir, u.slice('/uploads/'.length));
  }

  function exists(url) {
    const f = fileForUrl(url);
    return !!f && fs.existsSync(f);
  }

  function list() {
    const out = {};
    for (const [kind, d] of Object.entries(KINDS)) {
      // Also pick up .glb files dropped in by hand that are not in the index.
      const known = new Set(index[d].map((e) => e.url));
      try {
        for (const f of fs.readdirSync(path.join(uploadsDir, d))) {
          const url = `/uploads/${d}/${f}`;
          if (!known.has(url) && sanitizeUploadUrl(url)) {
            const st = fs.statSync(path.join(uploadsDir, d, f));
            index[d].push({ url, name: f.replace(/\.glb$/i, ''), ts: st.mtimeMs, kind });
          }
        }
      } catch { /* ignore */ }
      out[d] = index[d]
        .filter((e) => exists(e.url))
        .sort((a, b) => (b.ts || 0) - (a.ts || 0))
        .map((e) => ({ url: e.url, name: e.name }));
    }
    return out;
  }

  function add(kind, buf, name) {
    const d = KINDS[kind];
    const hash = crypto.createHash('sha1').update(buf).digest('hex').slice(0, 12);
    const file = `${hash}.glb`;
    const url = `/uploads/${d}/${file}`;
    const full = path.join(uploadsDir, d, file);
    if (!fs.existsSync(full)) {
      const tmp = full + '.tmp';
      fs.writeFileSync(tmp, buf);
      fs.renameSync(tmp, full);
    }
    index[d] = index[d].filter((e) => e.url !== url);
    index[d].push({ url, name, ts: Date.now(), kind, size: buf.length });
    save();
    return { url, name, kind };
  }

  return { list, add, exists, indexPath };
}

export function createUploadRouter({ store, maxUploadMB }) {
  const router = express.Router();
  const upload = multer({
    storage: multer.memoryStorage(),
    limits: { fileSize: maxUploadMB * 1024 * 1024, files: 1, fields: 5, fieldSize: 1024 },
  });

  router.post('/api/upload', (req, res) => {
    const kind = String(req.query.kind || '');
    if (!KINDS[kind]) return res.status(400).json({ ok: false, error: 'kind must be "avatar" or "map"' });

    upload.single('file')(req, res, (err) => {
      if (err) {
        const msg = err.code === 'LIMIT_FILE_SIZE'
          ? `File too large (max ${maxUploadMB} MB)`
          : `Upload failed: ${err.message}`;
        return res.status(400).json({ ok: false, error: msg });
      }
      const f = req.file;
      if (!f) return res.status(400).json({ ok: false, error: 'No file uploaded (multipart field "file")' });
      const bad = validateGLB(f.buffer);
      if (bad) return res.status(400).json({ ok: false, error: bad });

      let name = cleanText(req.body?.name, 48);
      if (!name) name = cleanText(String(f.originalname || '').replace(/\.glb$/i, ''), 48);
      if (!name) name = kind === 'avatar' ? 'Avatar' : 'Map';

      try {
        const result = store.add(kind, f.buffer, name);
        console.log(`[upload] ${kind} "${name}" -> ${result.url} (${(f.size / 1024).toFixed(1)} KB) from ${req.ip}`);
        res.json({ ok: true, ...result });
      } catch (e) {
        console.error('[upload] save failed', e);
        res.status(500).json({ ok: false, error: 'Could not save file on the server' });
      }
    });
  });

  return router;
}
