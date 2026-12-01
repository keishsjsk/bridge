import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { openDb } from '../db.js';
import { serializeDictionary, loadDictionary, saveDictionary } from '../dictsync.js';

const fr = (n) => Array.from({ length: 5 }, () => [n, 0.2]);
const tmp = () => path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'sbdict-')), 'sub', 'dict.json');
const strip = (signs) => signs.map(({ gloss, kk, ru, samples }) => ({ gloss, kk, ru, samples: samples.map(({ frames, source }) => ({ frames, source })) }));

test('serialize is deterministic, one sample per line', () => {
  const a = { version: 1, signs: [
    { id: 1, gloss: 'b', kk: 'k', ru: 'r', samples: [{ id: 1, frames: fr(2), source: 'camera' }, { id: 2, frames: fr(1), source: 'video' }] },
    { id: 2, gloss: 'a', kk: 'k', ru: 'r', samples: [] }] };
  const b = { version: 1, signs: [
    { id: 9, gloss: 'a', kk: 'k', ru: 'r', samples: [] },
    { id: 8, gloss: 'b', kk: 'k', ru: 'r', samples: [{ id: 7, frames: fr(1), source: 'video' }, { id: 5, frames: fr(2), source: 'camera' }] }] };
  const s = serializeDictionary(a);
  assert.equal(s, serializeDictionary(b));
  assert.ok(s.endsWith('\n'));
  assert.equal(s.split('\n').filter((l) => l.includes('"frames"')).length, 2);
  assert.ok(!s.includes('"id"'));
});

test('save then load into fresh db round-trips', () => {
  const f = tmp();
  const db = openDb(':memory:');
  const { id } = db.createSign({ gloss: 'hi', kk: 'k', ru: 'r' });
  db.addSample(id, { frames: fr(1), source: 'camera' });
  saveDictionary(db, f);
  const db2 = openDb(':memory:');
  assert.deepEqual(loadDictionary(db2, f), { signs: 1, samples: 1 });
  assert.deepEqual(strip(db2.listSigns()), strip(db.listSigns()));
});

test('load replaces db content, missing file gives null', () => {
  const f = tmp();
  const a = openDb(':memory:');
  a.createSign({ gloss: 'keep', kk: 'k', ru: 'r' });
  saveDictionary(a, f);
  const db = openDb(':memory:');
  db.createSign({ gloss: 'X', kk: 'k', ru: 'r' });
  loadDictionary(db, f);
  assert.deepEqual(db.listSigns().map((s) => s.gloss), ['keep']);
  assert.equal(loadDictionary(db, f + '.nope'), null);
});

test('corrupt file throws Russian error, db untouched', () => {
  const f = tmp();
  fs.mkdirSync(path.dirname(f), { recursive: true });
  fs.writeFileSync(f, '{"version":1,"signs":[{"gloss":""}]}');
  const db = openDb(':memory:');
  db.createSign({ gloss: 'X', kk: 'k', ru: 'r' });
  assert.throws(() => loadDictionary(db, f), /Словарь/);
  assert.deepEqual(db.listSigns().map((s) => s.gloss), ['X']);
  fs.writeFileSync(f, 'not json');
  assert.throws(() => loadDictionary(db, f), /Словарь/);
});

test('save is skipped with a warning when the file changed on disk after load', () => {
  const f = tmp();
  const a = openDb(':memory:');
  a.createSign({ gloss: 'one', kk: 'k', ru: 'r' });
  saveDictionary(a, f);
  const db = openDb(':memory:');
  loadDictionary(db, f);
  const pulled = serializeDictionary({ signs: [{ gloss: 'other', kk: 'k', ru: 'r', samples: [] }] });
  fs.writeFileSync(f, pulled);
  db.createSign({ gloss: 'mine', kk: 'k', ru: 'r' });
  const logged = [], orig = console.error;
  console.error = (m) => logged.push(m);
  try { saveDictionary(db, f); } finally { console.error = orig; }
  assert.equal(fs.readFileSync(f, 'utf8'), pulled);
  assert.match(logged.join(), /Словарь изменился на диске/);
});

test('consecutive saves after load keep working', () => {
  const f = tmp();
  const db = openDb(':memory:');
  assert.equal(loadDictionary(db, f), null); // missing file is remembered as null
  db.createSign({ gloss: 'a', kk: 'k', ru: 'r' });
  saveDictionary(db, f);
  db.createSign({ gloss: 'b', kk: 'k', ru: 'r' });
  saveDictionary(db, f);
  assert.deepEqual(JSON.parse(fs.readFileSync(f, 'utf8')).signs.map((s) => s.gloss), ['a', 'b']);
});
