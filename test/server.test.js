import test from 'node:test';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import http from 'node:http';
import assert from 'node:assert/strict';
import { openDb } from '../db.js';
import { createServer } from '../server.js';

const frames = Array.from({ length: 5 }, () => Array(139).fill(0.1));

async function start(sentence = async () => ({ kk: 'a', ru: 'b' }), dictFile, glosses = async () => [{ word: 'x' }]) {
  const db = openDb(':memory:');
  const server = createServer({ db, sentence, dictFile, glosses });
  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  const base = `http://127.0.0.1:${server.address().port}`;
  const call = (method, path, body) => fetch(base + path, {
    method, headers: { 'content-type': 'application/json' },
    body: body === undefined ? undefined : typeof body === 'string' ? body : JSON.stringify(body),
  });
  return { db, call, base, close: () => new Promise((r) => { server.close(r); server.closeAllConnections(); }) };
}

test('static files and traversal', async () => {
  const s = await start();
  const r = await s.call('GET', '/');
  assert.equal(r.status, 200);
  assert.match(r.headers.get('content-type'), /text\/html/);
  assert.equal(r.headers.get('x-frame-options'), 'DENY');
  assert.match(r.headers.get('content-security-policy'), /frame-ancestors 'none'/);
  for (const [p, re] of [['/brand/logo-mark.png', /^image\/png/], ['/fonts/inter-latin.woff2', /^font\/woff2/]]) {
    const f = await s.call('GET', p);
    assert.equal(f.status, 200);
    assert.match(f.headers.get('content-type'), re);
  }
  assert.equal((await s.call('GET', '/../server.js')).status, 404);
  assert.equal((await s.call('GET', '/%2e%2e/server.js')).status, 404);
  await s.close();
});

test('sign create, list, sample, delete flow', async () => {
  const s = await start();
  let r = await s.call('POST', '/api/signs', { gloss: 'hi', kk: 'сәлем', ru: 'привет' });
  assert.equal(r.status, 201);
  const { id } = await r.json();
  assert.equal((await s.call('POST', '/api/signs', { gloss: 'hi', kk: 'k', ru: 'r' })).status, 409);
  assert.equal((await s.call('POST', '/api/signs', { gloss: ' ', kk: 'k', ru: 'r' })).status, 400);
  await s.call('POST', '/api/signs', { gloss: 'bye', kk: 'k', ru: 'r' });
  assert.equal((await s.call('PUT', `/api/signs/${id}`, { gloss: 'bye', kk: 'k', ru: 'r' })).status, 409);
  assert.equal((await s.call('PUT', `/api/signs/${id}`, { gloss: 'hi2', kk: 'k', ru: 'r' })).status, 200);
  assert.equal((await s.call('PUT', '/api/signs/999', { gloss: 'z', kk: 'k', ru: 'r' })).status, 404);
  // Russian word is optional: sentences are translated by Claude
  assert.equal((await s.call('POST', '/api/signs', { gloss: 'kitap', kk: 'кітап' })).status, 201);
  r = await s.call('POST', '/api/signs', { kk: ' су ' });
  assert.equal(r.status, 201);
  const made = (await r.json()).id;
  assert.equal((await (await s.call('GET', '/api/signs')).json()).find((x) => x.id === made).gloss, 'су');
  assert.equal((await s.call('POST', '/api/signs', { kk: 'су' })).status, 409);
  assert.equal((await s.call('POST', '/api/signs', { gloss: 'x', kk: 'k', ru: 5 })).status, 400);
  r = await s.call('POST', `/api/signs/${id}/samples`, { frames, source: 'camera' });
  assert.equal(r.status, 201);
  const sid = (await r.json()).id;
  assert.equal((await s.call('POST', `/api/signs/${id}/samples`, { frames: [[1]], source: 'camera' })).status, 400);
  assert.equal((await s.call('POST', '/api/signs/999/samples', { frames, source: 'camera' })).status, 404);
  const list = await (await s.call('GET', '/api/signs')).json();
  assert.equal(list.find((x) => x.id === id).samples.length, 1);
  assert.equal((await s.call('DELETE', `/api/samples/${sid}`)).status, 200);
  assert.equal((await s.call('DELETE', `/api/signs/${id}`)).status, 200);
  assert.equal((await s.call('DELETE', `/api/signs/${id}`)).status, 404);
  await s.close();
});

test('bad JSON and oversized body leave db unchanged', async () => {
  const s = await start();
  assert.equal((await s.call('POST', '/api/signs', '{nope')).status, 400);
  const big = JSON.stringify({ gloss: 'x', kk: 'y'.repeat(6 * 1024 * 1024), ru: 'z' });
  assert.equal((await s.call('POST', '/api/signs', big)).status, 413);
  assert.deepEqual(s.db.listSigns(), []);
  await s.close();
});

test('event rate limit and validation', async () => {
  const s = await start();
  const ev = (sessionId) => s.call('POST', '/api/event', { sessionId, type: 'session_start' });
  assert.equal((await ev('bad id!')).status, 400);
  for (let i = 0; i < 120; i++) assert.equal((await ev('session-1')).status, 204);
  assert.equal((await ev('session-1')).status, 429);
  assert.equal((await ev('session-2')).status, 204);
  assert.equal((await s.call('GET', '/api/stats')).status, 200);
  await s.close();
});

test('sentence, export, import', async () => {
  let s = await start();
  let r = await s.call('POST', '/api/sentence', { glosses: ['a'] });
  assert.deepEqual(await r.json(), { kk: 'a', ru: 'b' });
  assert.equal((await s.call('POST', '/api/sentence', { glosses: [] })).status, 400);
  await s.close();
  s = await start(async () => { throw new Error('boom'); });
  assert.equal((await s.call('POST', '/api/sentence', { glosses: ['a'] })).status, 502);
  await s.call('POST', '/api/signs', { gloss: 'hi', kk: 'k', ru: 'r' });
  r = await s.call('GET', '/api/export');
  assert.match(r.headers.get('content-disposition'), /signbridge-dictionary\.json/);
  const dump = await r.json();
  const t = await start();
  r = await t.call('POST', '/api/import', dump);
  assert.deepEqual(await r.json(), { signs: 1, samples: 0 });
  assert.equal((await t.call('POST', '/api/import', { nope: 1 })).status, 400);
  await s.close(); await t.close();
});

test('dictionary file follows mutations over HTTP', async () => {
  const dictFile = path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'sbsrv-')), 'd', 'dict.json');
  const s = await start(undefined, dictFile);
  const { id } = await (await s.call('POST', '/api/signs', { gloss: 'hi', kk: 'k', ru: 'r' })).json();
  assert.deepEqual(JSON.parse(fs.readFileSync(dictFile, 'utf8')).signs.map((x) => x.gloss), ['hi']);
  await s.call('DELETE', `/api/signs/${id}`);
  assert.deepEqual(JSON.parse(fs.readFileSync(dictFile, 'utf8')).signs, []);
  await s.close();
});

test('API rejects non-JSON writes (415) and foreign Host (403)', async () => {
  const s = await start();
  const r = await fetch(s.base + '/api/signs', { method: 'POST', headers: { 'content-type': 'text/plain' }, body: JSON.stringify({ gloss: 'x', kk: 'k', ru: 'r' }) });
  assert.equal(r.status, 415);
  assert.deepEqual(s.db.listSigns(), []);
  const { port } = new URL(s.base);
  const bad = await new Promise((resolve) => {
    http.get({ host: '127.0.0.1', port, path: '/api/signs', headers: { host: 'evil.example' } }, (res) => { res.resume(); resolve(res.statusCode); });
  });
  assert.equal(bad, 403);
  assert.equal((await fetch(s.base + '/api/signs', { headers: { host: `localhost:${port}` } })).status, 200);
  await s.close();
});

test('failed dictionary file write still returns success and logs', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'sbfail-')); // a directory as dictFile makes the save fail
  const s = await start(undefined, dir);
  const orig = console.error; const logged = [];
  console.error = (m) => logged.push(String(m));
  try {
    assert.equal((await s.call('POST', '/api/signs', { gloss: 'hi', kk: 'k', ru: 'r' })).status, 201);
  } finally { console.error = orig; }
  assert.equal(s.db.listSigns().length, 1);
  assert.match(logged.join('\n'), /Не удалось сохранить словарь/);
  await s.close();
});

async function withMp(fetchImpl, fn) {
  const cacheDir = fs.mkdtempSync(path.join(os.tmpdir(), 'mp-'));
  const server = createServer({ db: openDb(':memory:'), sentence: async () => ({}), cacheDir, fetchImpl });
  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  try { await fn(`http://127.0.0.1:${server.address().port}`, cacheDir, server.address().port); } finally {
    server.close(); server.closeAllConnections();
    fs.rmSync(cacheDir, { recursive: true, force: true });
  }
}

test('mediapipe cache: serves seeded file, rejects unknown, 502 on upstream error', async () => {
  let fetched = 0;
  await withMp(async () => { fetched++; return new Response('no', { status: 404 }); }, async (base, cacheDir) => {
    fs.writeFileSync(path.join(cacheDir, 'hand_landmarker.task'), 'abc');
    const r = await fetch(base + '/mp/hand_landmarker.task');
    assert.equal(r.status, 200);
    assert.equal(await r.text(), 'abc');
    assert.equal(fetched, 0);
    assert.equal((await fetch(base + '/mp/evil.task')).status, 404);
    assert.equal((await fetch(base + '/mp/wasm/..%2fx')).status, 404);
    assert.equal((await fetch(base + '/mp/face_landmarker.task')).status, 502);
    assert.deepEqual(fs.readdirSync(cacheDir), ['hand_landmarker.task']);
    assert.equal((await fetch(base + '/mp/hand_landmarker.task', { method: 'POST' })).status, 405);
  });
});

test('mediapipe cache: downloads once, concurrent requests share it, wasm content type', async () => {
  const urls = [];
  const fetchImpl = async (u) => { urls.push(u); await new Promise((r) => setTimeout(r, 20)); return new Response('wasmbytes'); };
  await withMp(fetchImpl, async (base, cacheDir) => {
    const rs = await Promise.all([1, 2, 3].map(() => fetch(base + '/mp/wasm/vision_wasm_internal.wasm')));
    for (const r of rs) { assert.equal(r.status, 200); assert.equal(r.headers.get('content-type'), 'application/wasm'); assert.equal(await r.text(), 'wasmbytes'); }
    assert.deepEqual(urls, ['https://cdn.jsdelivr.net/npm/@mediapipe/tasks-vision@0.10.14/wasm/vision_wasm_internal.wasm']);
    assert.deepEqual(fs.readdirSync(path.join(cacheDir, 'wasm')), ['vision_wasm_internal.wasm']);
  });
});

test('mediapipe cache: raw /mp/wasm/. is 404 and creates nothing', async () => {
  let fetched = 0;
  await withMp(async () => { fetched++; return new Response('x'); }, async (base, cacheDir, port) => {
    const status = await new Promise((resolve, reject) => {
      http.request({ host: '127.0.0.1', port, path: '/mp/wasm/.', headers: { host: `127.0.0.1:${port}` } }, (res) => { res.resume(); resolve(res.statusCode); }).on('error', reject).end();
    });
    assert.equal(status, 404);
    assert.equal(fetched, 0);
    assert.deepEqual(fs.readdirSync(cacheDir), []);
  });
});

test('mediapipe cache: failed download is retried and then cached', async () => {
  let n = 0;
  await withMp(async () => (++n === 1 ? new Response('e', { status: 500 }) : new Response('ok')), async (base, cacheDir) => {
    assert.equal((await fetch(base + '/mp/vision_bundle.mjs')).status, 502);
    assert.deepEqual(fs.readdirSync(cacheDir), []);
    const r = await fetch(base + '/mp/vision_bundle.mjs');
    assert.equal(r.status, 200);
    assert.equal(await r.text(), 'ok');
    assert.equal(n, 2);
  });
});

test('three.js cache: seeded file served, allowlist only, download URL pinned', async () => {
  const urls = [];
  await withMp(async (u) => { urls.push(u); return new Response('x'); }, async (base, cacheDir, port) => {
    fs.mkdirSync(path.join(cacheDir, 'three/build'), { recursive: true });
    fs.writeFileSync(path.join(cacheDir, 'three/build/three.module.js'), 'm');
    const r = await fetch(base + '/mp/three/build/three.module.js');
    assert.equal(r.status, 200);
    assert.match(r.headers.get('content-type'), /^text\/javascript/);
    assert.equal(urls.length, 0);
    assert.equal((await fetch(base + '/mp/three/build/other.js')).status, 404);
    const raw = await new Promise((resolve, reject) => {
      http.request({ host: '127.0.0.1', port, path: '/mp/three/..%2f..%2fserver.js', headers: { host: `127.0.0.1:${port}` } }, (res) => { res.resume(); resolve(res.statusCode); }).on('error', reject).end();
    });
    assert.equal(raw, 404);
    assert.equal((await fetch(base + '/mp/three/examples/jsm/utils/SkeletonUtils.js')).status, 200);
    assert.deepEqual(urls, ['https://cdn.jsdelivr.net/npm/three@0.187.0/examples/jsm/utils/SkeletonUtils.js']);
  });
});

test('phrase to glosses', async () => {
  const s = await start();
  try {
    assert.equal((await s.call('POST', '/api/glosses', { text: '  ' })).status, 400);
    assert.equal((await s.call('POST', '/api/glosses', { text: 'a'.repeat(501) })).status, 400);
    const r = await s.call('POST', '/api/glosses', { text: 'привет' });
    assert.equal(r.status, 200);
    assert.deepEqual(await r.json(), { items: [{ word: 'x' }] });
  } finally { await s.close(); }
});
