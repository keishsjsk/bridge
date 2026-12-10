import test from 'node:test';
import assert from 'node:assert/strict';
import { openDb, isValidFrames } from '../db.js';

const strip = (signs) => signs.map(({ gloss, kk, ru, samples }) => ({ gloss, kk, ru, samples: samples.map(({ frames, source }) => ({ frames, source })) }));

test('createSign then listSigns', () => {
  const db = openDb(':memory:');
  const { id } = db.createSign({ gloss: 'HELLO', kk: 'сәлем', ru: 'привет' });
  assert.deepEqual(db.listSigns(), [{ id, gloss: 'HELLO', kk: 'сәлем', ru: 'привет', samples: [] }]);
});

test('duplicate gloss throws', () => {
  const db = openDb(':memory:');
  db.createSign({ gloss: 'A', kk: 'a', ru: 'a' });
  assert.throws(() => db.createSign({ gloss: 'A', kk: 'b', ru: 'b' }), /duplicate gloss/);
});

test('update, samples round-trip, cascade delete', () => {
  const db = openDb(':memory:');
  const { id } = db.createSign({ gloss: 'A', kk: 'a', ru: 'a' });
  assert.equal(db.updateSign(id, { gloss: 'A2', kk: 'k', ru: 'r' }), true);
  assert.equal(db.updateSign(999, { gloss: 'Z', kk: 'k', ru: 'r' }), false);
  const frames = [[1, 2], [3, 4], [5, 6], [7, 8], [9, 10]];
  const s = db.addSample(id, { frames, source: 'camera' });
  assert.deepEqual(db.listSigns()[0].samples, [{ id: s.id, frames, source: 'camera' }]);
  assert.equal(db.deleteSample(s.id), true);
  assert.equal(db.deleteSample(s.id), false);
  db.addSample(id, { frames, source: 'video' });
  assert.equal(db.deleteSign(id), true);
  assert.deepEqual(db.listSigns(), []);
  assert.equal(db.exportAll().signs.length, 0);
  assert.equal(db.deleteSign(id), false);
});

test('stats excludes team sessions', () => {
  const db = openDb(':memory:');
  db.addEvent({ sessionId: 'A', type: 'session_start' });
  db.addEvent({ sessionId: 'A', type: 'sign_recognized' });
  db.addEvent({ sessionId: 'B', type: 'session_start' });
  db.addEvent({ sessionId: 'T', type: 'session_start', meta: { team: true } });
  db.addEvent({ sessionId: 'T', type: 'sign_recognized' });
  db.addEvent({ sessionId: 'T', type: 'sentence_built' });
  db.addEvent({ sessionId: 'A', type: 'sentence_built' });
  db.addEvent({ sessionId: 'A', type: 'captions_started' });
  const s = db.stats();
  assert.deepEqual(s.totals, { sessions: 2, active: 1, signs: 1, sentences: 1, captions: 1 });
  assert.equal(s.days.length, 1);
  assert.deepEqual({ ...s.days[0], day: undefined }, { day: undefined, ...s.totals });
});

const F = [[1, 2], [3, 4], [5, 6], [7, 8], [9, 10]];
const seed = () => {
  const db = openDb(':memory:');
  const { id } = db.createSign({ gloss: 'A', kk: 'a', ru: 'a' });
  db.addSample(id, { frames: F, source: 'camera' });
  return db;
};

test('export then import is equal and idempotent', () => {
  const a = seed();
  const data = a.exportAll();
  assert.equal(data.version, 1);
  const b = openDb(':memory:');
  assert.deepEqual(b.importAll(data), { signs: 1, samples: 1 });
  assert.deepEqual(strip(b.listSigns()), strip(a.listSigns()));
  b.importAll(data);
  assert.deepEqual(strip(b.listSigns()), strip(a.listSigns()));
});

test('importAll merges new samples into existing sign', () => {
  const b = seed();
  const F2 = F.map((f) => f.map((v) => v + 1));
  b.importAll({ version: 1, signs: [{ gloss: 'A', kk: 'x', ru: 'x', samples: [{ frames: F2, source: 'video' }] }] });
  assert.equal(b.listSigns().length, 1);
  assert.equal(b.listSigns()[0].samples.length, 2);
});

test('replaceDictionary replaces signs, keeps events', () => {
  const db = seed();
  db.addEvent({ sessionId: 'A', type: 'session_start' });
  const r = db.replaceDictionary({ version: 1, signs: [{ gloss: 'B', kk: 'b', ru: 'b', samples: [{ frames: F, source: 'video' }] }] });
  assert.deepEqual(r, { signs: 1, samples: 1 });
  assert.deepEqual(db.listSigns().map((s) => s.gloss), ['B']);
  assert.equal(db.stats().totals.sessions, 1);
});

test('isValidFrames', () => {
  assert.equal(isValidFrames(F), true);
  assert.equal(isValidFrames(F, 2), true);
  assert.equal(isValidFrames(F, 3), false);
  assert.equal(isValidFrames(F.slice(0, 4)), false);
  assert.equal(isValidFrames(Array(121).fill([1])), false);
  assert.equal(isValidFrames([...F.slice(0, 4), [1]]), false);
  assert.equal(isValidFrames([...F.slice(0, 4), [1, NaN]]), false);
  assert.equal(isValidFrames([...F.slice(0, 4), [1, '2']]), false);
  assert.equal(isValidFrames('x'), false);
  assert.equal(isValidFrames(Array(5).fill([])), false);
});

test('invalid input leaves DB unchanged', () => {
  const db = seed();
  const before = db.listSigns();
  const bad = { version: 1, signs: [{ gloss: 'Z', kk: 'z', ru: 'z', samples: [{ frames: [[1]], source: 'camera' }] }] };
  assert.throws(() => db.importAll(bad), /invalid frames/);
  assert.throws(() => db.replaceDictionary(bad), /invalid frames/);
  assert.deepEqual(db.listSigns(), before);
  assert.throws(() => db.addSample(before[0].id, { frames: [[1]], source: 'camera' }), /invalid frames/);
});

test('null or omitted meta does not break stats', () => {
  const db = openDb(':memory:');
  db.addEvent({ sessionId: 'N', type: 'session_start', meta: null });
  db.addEvent({ sessionId: 'N', type: 'sign_recognized', meta: null });
  db.addEvent({ sessionId: 'O', type: 'session_start' });
  assert.deepEqual(db.stats().totals, { sessions: 2, active: 1, signs: 1, sentences: 0, captions: 0 });
});

test('a session that later ticks the team box is excluded entirely', () => {
  const db = openDb(':memory:');
  db.addEvent({ sessionId: 'S', type: 'session_start' });
  db.addEvent({ sessionId: 'S', type: 'sign_recognized' });
  db.addEvent({ sessionId: 'S', type: 'session_start', meta: { team: true } });
  db.addEvent({ sessionId: 'P', type: 'session_start' });
  assert.deepEqual(db.stats().totals, { sessions: 1, active: 0, signs: 0, sentences: 0, captions: 0 });
});

test('isValidFrames accepts a list of allowed lengths', () => {
  assert.equal(isValidFrames(F, [3, 2]), true);
  assert.equal(isValidFrames(F, [3, 4]), false);
});
