import test from 'node:test';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import http from 'node:http';
import assert from 'node:assert/strict';
import { openDb } from '../db.js';
import { createServer } from '../server.js';

const frames = Array.from({ length: 5 }, () => [0.1, 0.2, 0.3]);

async function start(sentence = async () => ({ kk: 'a', ru: 'b' }), dictFile) {
  const db = openDb(':memory:');
  const server = createServer({ db, sentence, dictFile });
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
