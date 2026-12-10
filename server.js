// Camera and microphone only work on https or localhost, so serve on 127.0.0.1 only.
import http from 'node:http';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { openDb, isValidFrames } from './db.js';
import { FRAME_LEN, FULL_LEN } from './public/recognize.js';
const FRAME_LENS = [FRAME_LEN, FULL_LEN]; // base frame, or base + pose block
import { makeSentence } from './sentence.js';
import { makeGlossMapper } from './glosses.js';
import { loadDictionary, saveDictionary } from './dictsync.js';

const ROOT = path.dirname(fileURLToPath(import.meta.url));
const PUBLIC = path.join(ROOT, 'public');
const MAX_BODY = 5 * 1024 * 1024;
const TYPES = { '.svg': 'image/svg+xml', '.png': 'image/png', '.woff2': 'font/woff2', '.html': 'text/html; charset=utf-8', '.js': 'text/javascript; charset=utf-8', '.css': 'text/css; charset=utf-8', '.json': 'application/json; charset=utf-8' };
const MP_TYPES = { '.mjs': 'text/javascript', '.js': 'text/javascript', '.wasm': 'application/wasm', '.task': 'application/octet-stream' };
const MP_CDN = 'https://cdn.jsdelivr.net/npm/@mediapipe/tasks-vision@0.10.14/';
const MP_MODELS = 'https://storage.googleapis.com/mediapipe-models/';
// Allowlist: cache-relative name -> upstream URL.
const mpUpstream = (name) => {
  if (name === 'vision_bundle.mjs') return MP_CDN + name;
  if (/^wasm\/\w[\w.-]*$/.test(name) && !name.includes('..')) return MP_CDN + name;
  if (name === 'hand_landmarker.task') return MP_MODELS + 'hand_landmarker/hand_landmarker/float16/1/hand_landmarker.task';
  if (name === 'pose_landmarker.task') return MP_MODELS + 'pose_landmarker/pose_landmarker_lite/float16/latest/pose_landmarker_lite.task';
  if (name === 'face_landmarker.task') return MP_MODELS + 'face_landmarker/face_landmarker/float16/1/face_landmarker.task';
  if (name.startsWith('three/') && THREE_FILES.has(name.slice(6))) return THREE_CDN + name.slice(6);
  return null;
};
const THREE_CDN = 'https://cdn.jsdelivr.net/npm/three@0.187.0/';
// GLTFLoader also imports SkeletonUtils, so it is allowlisted too.
const THREE_FILES = new Set(['build/three.module.js', 'build/three.core.js', 'examples/jsm/loaders/GLTFLoader.js', 'examples/jsm/utils/BufferGeometryUtils.js', 'examples/jsm/utils/SkeletonUtils.js']);
const SESSION_RE = /^[a-z0-9-]{8,64}$/i;

class HttpError extends Error {
  constructor(status, message) { super(message); this.status = status; }
}

const str = (v) => typeof v === 'string' && v.trim().length > 0 && v.trim().length <= 100;

function readJson(req) {
  return new Promise((resolve, reject) => {
    let size = 0;
    const chunks = [];
    req.on('data', (c) => { size += c.length; if (size <= MAX_BODY) chunks.push(c); }); // keep draining so the 413 can be delivered
    req.on('error', reject);
    req.on('end', () => {
      if (size > MAX_BODY) return reject(new HttpError(413, 'body too large'));
      if (size === 0) return resolve(undefined);
      try { resolve(JSON.parse(Buffer.concat(chunks).toString('utf8'))); } catch { reject(new HttpError(400, 'bad json')); }
    });
  });
}

function signBody(b) {
  // ru is optional: sentences get their Russian from Claude; gloss is optional: the Kazakh word names the sign
  if (b && (b.gloss == null || b.gloss === '')) b = { ...b, gloss: b.kk };
  if (!b || !str(b.gloss) || !str(b.kk) || (b.ru != null && b.ru !== '' && !str(b.ru))) throw new HttpError(400, 'kk must be a non-empty string up to 100 chars; gloss and ru are optional');
  return { gloss: b.gloss.trim(), kk: b.kk.trim(), ru: (b.ru ?? '').trim() };
}

export function createServer({ db, sentence, glosses, cacheDir, dictFile, fetchImpl = fetch }) {
  // The mutation is already in the DB; a failed file write must not turn it into a 500.
  const sync = () => {
    if (!dictFile) return;
    try { saveDictionary(db, dictFile); } catch (e) {
      console.error(`Не удалось сохранить словарь в файл ${dictFile}: ${e.message}. Изменения есть в базе, но не в файле — не перезапускайте сервер, пока это не исправлено`);
    }
  };
  const hits = new Map(); // sessionId -> timestamps within the last minute
  const limited = (id) => {
    const now = Date.now();
    const recent = (hits.get(id) ?? []).filter((t) => now - t < 60000);
    if (recent.length >= 120) { hits.set(id, recent); return true; }
    recent.push(now);
    hits.set(id, recent);
    return false;
  };

  const staticFile = (req, res, pathname) => {
    let rel;
    try { rel = decodeURIComponent(pathname); } catch { throw new HttpError(404, 'not found'); }
    const file = path.resolve(PUBLIC, '.' + (rel === '/' ? '/index.html' : rel));
    if (!file.startsWith(PUBLIC + path.sep) || !fs.existsSync(file) || !fs.statSync(file).isFile()) throw new HttpError(404, 'not found');
    res.writeHead(200, { 'Content-Type': TYPES[path.extname(file)] ?? 'application/octet-stream', 'X-Frame-Options': 'DENY', 'Content-Security-Policy': "frame-ancestors 'none'" });
    fs.createReadStream(file).on('error', (e) => {
      console.error(e);
      res.destroy(); // headers are already sent
    }).pipe(res);
  };

  const inflight = new Map(); // name -> Promise of an in-progress download
  const download = async (name, url) => {
    const r = await fetchImpl(url, { redirect: 'follow', signal: AbortSignal.timeout(60000) }).catch((e) => { throw new HttpError(502, `upstream: ${e.message}`); });
    if (!r.ok) throw new HttpError(502, `upstream status ${r.status}`);
    const file = path.join(cacheDir, name);
    const tmp = `${file}.${process.pid}.tmp`;
    try {
      fs.mkdirSync(path.dirname(file), { recursive: true });
      fs.writeFileSync(tmp, Buffer.from(await r.arrayBuffer()));
      fs.renameSync(tmp, file);
    } catch (e) { fs.rmSync(tmp, { force: true }); throw e instanceof HttpError ? e : new HttpError(502, `download failed: ${e.message}`); }
  };

  const mediapipe = async (res, pathname) => {
    let name;
    try { name = decodeURIComponent(pathname.slice('/mp/'.length)); } catch { throw new HttpError(404, 'not found'); }
    const url = cacheDir && mpUpstream(name);
    if (!url) throw new HttpError(404, 'not found');
    const file = path.join(cacheDir, name);
    if (!fs.existsSync(file) || !fs.statSync(file).isFile()) {
      if (!inflight.has(name)) inflight.set(name, download(name, url).finally(() => inflight.delete(name)));
      await inflight.get(name);
    }
    res.writeHead(200, { 'Content-Type': MP_TYPES[path.extname(name)] ?? 'application/octet-stream' });
    fs.createReadStream(file).on('error', (e) => { console.error(e); res.destroy(); }).pipe(res);
  };

  const api = async (req, res, pathname) => {
    const send = (status, body, headers = {}) => {
      if (body === undefined) { res.writeHead(status, headers); return res.end(); }
      res.writeHead(status, { 'Content-Type': 'application/json; charset=utf-8', ...headers });
      res.end(JSON.stringify(body));
    };
    const m = req.method;
    let p;
    const is = (method, re) => m === method && (p = re.exec(pathname));

    if (is('GET', /^\/api\/signs$/)) return send(200, db.listSigns());
    if (is('POST', /^\/api\/signs$/)) {
      let out;
      try { out = db.createSign(signBody(await readJson(req))); } catch (e) { throw dup(e); }
      sync();
      return send(201, out);
    }
    if (is('PUT', /^\/api\/signs\/(\d+)$/)) {
      const body = signBody(await readJson(req));
      let ok;
      try { ok = db.updateSign(Number(p[1]), body); } catch (e) { throw dup(e); }
      if (!ok) throw new HttpError(404, 'sign not found');
      sync();
      return send(200, { ok: true });
    }
    if (is('DELETE', /^\/api\/signs\/(\d+)$/)) {
      if (!db.deleteSign(Number(p[1]))) throw new HttpError(404, 'sign not found');
      sync();
      return send(200, { ok: true });
    }
    if (is('POST', /^\/api\/signs\/(\d+)\/samples$/)) {
      const b = await readJson(req);
      if (!b || !isValidFrames(b.frames, FRAME_LENS) || !['camera', 'video'].includes(b.source)) throw new HttpError(400, 'invalid frames or source');
      let out;
      try { out = db.addSample(Number(p[1]), b); } catch (e) {
        if (/FOREIGN KEY/.test(e.message)) throw new HttpError(404, 'sign not found');
        throw e;
      }
      sync();
      return send(201, out);
    }
    if (is('DELETE', /^\/api\/samples\/(\d+)$/)) {
      if (!db.deleteSample(Number(p[1]))) throw new HttpError(404, 'sample not found');
      sync();
      return send(200, { ok: true });
    }
    if (is('POST', /^\/api\/event$/)) {
      const b = await readJson(req);
      if (!b || typeof b.sessionId !== 'string' || !SESSION_RE.test(b.sessionId)) throw new HttpError(400, 'bad sessionId');
      if (limited(b.sessionId)) throw new HttpError(429, 'rate limit');
      try { db.addEvent(b); } catch { throw new HttpError(400, 'bad event'); }
      return send(204);
    }
    if (is('GET', /^\/api\/stats$/)) return send(200, db.stats());
    if (is('GET', /^\/api\/export$/)) return send(200, db.exportAll(), { 'Content-Disposition': 'attachment; filename=signbridge-dictionary.json' });
    if (is('POST', /^\/api\/import$/)) {
      let out;
      try { out = db.importAll(await readJson(req), FRAME_LENS); } catch (e) {
        if (e instanceof HttpError) throw e;
        throw new HttpError(400, e.message);
      }
      sync();
      return send(200, out);
    }
    if (is('POST', /^\/api\/sentence$/)) {
      const g = (await readJson(req))?.glosses;
      if (!Array.isArray(g) || g.length < 1 || g.length > 30 || !g.every((x) => typeof x === 'string' && x.length <= 100)) throw new HttpError(400, 'glosses: 1-30 strings up to 100 chars');
      try { return send(200, await sentence(g)); } catch (e) { throw new HttpError(502, e.message); }
    }
    if (is('POST', /^\/api\/glosses$/)) {
      const text = (await readJson(req))?.text;
      if (typeof text !== 'string' || !text.trim() || text.trim().length > 500) throw new HttpError(400, 'text: 1-500 chars');
      const signs = db.listSigns().map(({ gloss, kk, ru }) => ({ gloss, kk, ru }));
      try { return send(200, { items: await glosses(text.trim(), signs) }); } catch (e) { throw new HttpError(502, e.message); }
    }
    throw new HttpError(404, 'not found');
  };

  const dup = (e) => (e instanceof HttpError ? e : /duplicate gloss|UNIQUE/.test(e.message) ? new HttpError(409, 'duplicate gloss') : e);

  return http.createServer(async (req, res) => {
    try {
      const { pathname } = new URL(req.url, 'http://x');
      if (pathname.startsWith('/api/')) {
        const port = req.socket.localPort;
        if (req.headers.host !== `127.0.0.1:${port}` && req.headers.host !== `localhost:${port}`) throw new HttpError(403, 'forbidden host');
        if (['POST', 'PUT', 'DELETE'].includes(req.method) && !(req.headers['content-type'] ?? '').startsWith('application/json')) throw new HttpError(415, 'content-type must be application/json');
        return await api(req, res, pathname);
      }
      if (pathname.startsWith('/mp/')) {
        const port = req.socket.localPort;
        if (req.headers.host !== `127.0.0.1:${port}` && req.headers.host !== `localhost:${port}`) throw new HttpError(403, 'forbidden host');
        if (req.method !== 'GET') throw new HttpError(405, 'method not allowed');
        return await mediapipe(res, pathname);
      }
      if (req.method !== 'GET') throw new HttpError(404, 'not found');
      staticFile(req, res, pathname);
    } catch (e) {
      const status = e.status ?? 500;
      if (status === 500) console.error(e);
      if (res.headersSent) return res.end();
      res.writeHead(status, { 'Content-Type': 'application/json; charset=utf-8' });
      res.end(JSON.stringify({ error: status === 500 ? 'internal error' : e.message }));
    }
  });
}

export function main() {
  fs.mkdirSync(path.join(ROOT, 'data'), { recursive: true });
  const db = openDb(path.join(ROOT, 'data', 'signbridge.db'));
  const dictFile = path.join(ROOT, 'dictionary', 'signbridge-dictionary.json');
  const server = createServer({ db, sentence: makeSentence({}), glosses: makeGlossMapper({}), dictFile, cacheDir: path.join(ROOT, 'data', 'mediapipe') });
  server.on('error', (e) => {
    console.error(e.code === 'EADDRINUSE' ? 'Порт 5173 занят — возможно, bridge уже запущен' : e.message);
    process.exit(1);
  });
  // Listen first: a second `npm start` must fail before it replaces the DB from the file.
  server.listen(5173, '127.0.0.1', () => {
    try {
      const n = loadDictionary(db, dictFile, FRAME_LENS);
      if (n) console.log(`Словарь загружен: ${n.signs} жестов, ${n.samples} записей`);
    } catch (e) {
      console.error(e.message);
      process.exit(1);
    }
    console.log('bridge: http://localhost:5173');
  });
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) main();
