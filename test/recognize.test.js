import test from 'node:test';
import assert from 'node:assert/strict';
import { FACE, FRAME_LEN, frameFeatures, resample, dtw, classify, Segmenter } from '../public/recognize.js';

const hand = (dx = 0, dy = 0, side = 'Right') => ({ side, lm: Array.from({ length: 21 }, (_, i) => ({ x: i * 0.01 + dx, y: i * 0.02 + dy, z: 0.01 * i })) });
const face = (w = 0.2) => {
  const f = Array.from({ length: 478 }, () => ({ x: 0.5, y: 0.5, z: 0 }));
  f[FACE.left] = { x: 0.5 - w / 2, y: 0.5, z: 0 };
  f[FACE.right] = { x: 0.5 + w / 2, y: 0.5, z: 0 };
  return f;
};
const finite = (a) => a.every(Number.isFinite);
const rep = (f, n = 8) => Array.from({ length: n }, () => f);

test('constants', () => assert.equal(FRAME_LEN, 139));

test('shape is translation-invariant, position part follows the face', () => {
  const a = frameFeatures([hand(0, 0)], face());
  const b = frameFeatures([hand(0.3, 0.1)], face());
  assert.equal(a.length, FRAME_LEN);
  a.slice(0, 63).forEach((v, i) => assert.ok(Math.abs(v - b[i]) < 1e-9));
  assert.notDeepEqual(a.slice(63, 69), b.slice(63, 69)); // slot 0 position part (hand 0 = Right in slot 0)
});

test('chin vs forehead differ in dtw more than two chin copies', () => {
  const at = (y) => { const f = face(); return frameFeatures([hand(0.5, y)], f); };
  const chin = rep(at(0.7)), chin2 = rep(at(0.7)), fore = rep(at(0.3));
  assert.ok(dtw(chin, fore) > dtw(chin, chin2));
});

test('face = null gives finite zeros-flag frame', () => {
  const f = frameFeatures([hand()], null);
  assert.equal(f.length, FRAME_LEN);
  assert.equal(f[FRAME_LEN - 1], 0);
  assert.ok(finite(f));
  assert.ok(f.slice(63, 69).every((v) => v === 0));
  assert.ok(finite(frameFeatures([], face(0))));
  assert.ok(finite(frameFeatures([hand()], face(0))));
});

test('resample', () => {
  const fr = [[0, 0], [1, 2], [2, 4]];
  const r = resample(fr, 16);
  assert.equal(r.length, 16);
  assert.deepEqual(r[0], fr[0]);
  assert.deepEqual(r[15], fr[2]);
});

test('dtw', () => {
  const mk = (n, f) => Array.from({ length: n }, (_, i) => Array.from({ length: FRAME_LEN }, (_, j) => f(i / (n - 1), j)));
  const x = mk(16, (t, j) => (j < 63 ? t : 0));
  const stretched = mk(24, (t, j) => (j < 63 ? t : 0));
  const other = mk(16, (t, j) => (j < 63 ? 1 - t : 0));
  assert.equal(dtw(x, x), 0);
  assert.ok(dtw(x, resample(stretched, 16)) < dtw(x, other));
});

test('classify', () => {
  const mk = (f) => Array.from({ length: 10 }, (_, i) => Array.from({ length: FRAME_LEN }, (_, j) => f(i / 9, j)));
  const A = mk((t, j) => (j < 63 ? t : 0)), B = mk((t, j) => (j < 63 ? 1 - t : 0));
  assert.equal(classify(A, []), null);
  const signs = [{ gloss: 'A', samples: [{ frames: A }] }, { gloss: 'B', samples: [{ frames: B }] }];
  const noisy = A.map((f, i) => f.map((v, j) => v + ((i + j) % 3) * 0.01));
  assert.equal(classify(noisy, signs).gloss, 'A');
});

test('Segmenter', () => {
  const moving = (i) => Array.from({ length: FRAME_LEN }, () => (i % 2 ? 1 : 0));
  const still = moving(9);
  let s = new Segmenter(), out = [];
  for (let i = 0; i < 10; i++) out.push(s.push(moving(i)));
  for (let i = 0; i < 9; i++) out.push(s.push(still));
  assert.equal(out.filter(Boolean).length, 1);
  s = new Segmenter(); out = [];
  for (let i = 0; i < 3; i++) out.push(s.push(moving(i)));
  out.push(s.push(null));
  assert.equal(out.filter(Boolean).length, 0);
  assert.equal(s.idleFrames, 1);
  s = new Segmenter(); out = [];
  for (let i = 0; i < 100; i++) out.push(s.push(moving(i)));
  assert.equal(out.findIndex(Boolean), 89);
});

test('Segmenter: fixed shape moving chin to forehead is motion, not stillness', () => {
  const f = face();
  const at = (y) => frameFeatures([hand(0.5, y)], f);
  const s = new Segmenter(), out = [];
  for (let i = 0; i < 12; i++) out.push(s.push(at(0.7 - i * 0.036)));
  for (let i = 0; i < 9; i++) out.push(s.push(at(0.7 - 11 * 0.036)));
  const segs = out.filter(Boolean);
  assert.equal(segs.length, 1);
  assert.ok(segs[0].length >= 10);
});

test('Segmenter: state resets after emit', () => {
  const mv = (tag, i) => Array.from({ length: FRAME_LEN }, (_, j) => (j === 0 ? tag : 0) + (i % 2));
  const s = new Segmenter({ maxFrames: 10 });
  let first = null, second = null;
  for (let i = 0; i < 10; i++) first = s.push(mv(100, i)) ?? first;
  for (let i = 0; i < 10; i++) second = s.push(mv(200, i)) ?? second;
  assert.ok(first && second);
  assert.ok(second.every((fr) => fr[0] >= 200));
});

test('same physical hand at 9:16 and 4:3 gives the same features when aspect is passed', () => {
  const view = (aspect) => {
    const mk = (X, Y, Z = 0) => ({ x: 0.5 + X / aspect, y: 0.5 + Y, z: Z });
    const h = { side: 'Right', lm: Array.from({ length: 21 }, (_, i) => mk(0.1 + i * 0.01, 0.2 + i * 0.02)) };
    const f = Array.from({ length: 478 }, () => mk(0, 0));
    f[FACE.left] = mk(-0.1, 0); f[FACE.right] = mk(0.1, 0);
    return frameFeatures([h], f, aspect);
  };
  const a = view(9 / 16), b = view(4 / 3);
  a.forEach((v, i) => assert.ok(Math.abs(v - b[i]) < 1e-9, `feature ${i}`));
  assert.deepEqual(frameFeatures([hand()], face(), NaN), frameFeatures([hand()], face(), 1));
  assert.deepEqual(frameFeatures([hand()], face(), 0), frameFeatures([hand()], face(), 1));
});

import { poseFeatures, FULL_LEN, POSE_LEN } from '../public/recognize.js';
test('pose block: shoulder-relative, flag 0 without shoulders, old frames still classify', () => {
  const lm = Array.from({ length: 33 }, () => ({ x: 0.5, y: 0.5, z: 0, visibility: 1 }));
  lm[11] = { x: 0.6, y: 0.5, z: 0, visibility: 1 }; lm[12] = { x: 0.4, y: 0.5, z: 0, visibility: 1 }; lm[13] = { x: 0.6, y: 0.7, z: 0, visibility: 1 };
  const f = poseFeatures(lm);
  assert.equal(f.length, POSE_LEN);
  assert.equal(f[0], 1);
  assert.ok(Math.abs(f[1 + 6 + 1] - 1) < 1e-9); // left elbow: 0.2 below the midpoint = 1 shoulder width (shoulders 0.2 apart)
  assert.equal(poseFeatures(null)[0], 0);
  assert.equal(frameFeatures([], null, 1, lm).length, FULL_LEN);
  assert.equal(frameFeatures([], null, 1).length, FRAME_LEN);
  const old = { gloss: 'a', samples: [{ frames: Array.from({ length: 6 }, () => new Array(FRAME_LEN).fill(0.3)) }] };
  const live = Array.from({ length: 6 }, () => new Array(FULL_LEN).fill(0.3));
  assert.equal(classify(live, [old]).gloss, 'a');
});
