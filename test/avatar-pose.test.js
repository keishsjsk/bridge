import test from 'node:test';
import assert from 'node:assert/strict';
import { FRAME_LEN, frameFeatures } from '../public/recognize.js';
import { FACE } from '../public/recognize.js';
import { framePose, solveTwoBone, palmBasis, medoidSample, DEFAULT_WRIST } from '../public/avatar-pose.js';

const near = (a, b, e = 1e-6) => assert.ok(Math.abs(a - b) < e, `${a} != ${b}`);
const nearV = (a, b) => a.forEach((v, i) => near(v, b[i]));
const dist = (a, b) => Math.hypot(a[0] - b[0], a[1] - b[1], a[2] - b[2]);
// slot 0 filled: shape = flat right hand, position = wrist (wx,wy,wz)
const frame = (wx, wy, wz, face = 1) => {
  const f = new Array(FRAME_LEN).fill(0);
  for (let i = 0; i < 21; i++) { f[3 * i] = i * 0.1; f[3 * i + 1] = -i * 0.2; }
  f[63] = wx; f[64] = wy; f[65] = wz; f[FRAME_LEN - 1] = face;
  return f;
};

test('empty and single-slot frames', () => {
  assert.deepEqual(framePose(new Array(FRAME_LEN).fill(0)), { R: null, L: null });
  const p = framePose(frame(0, 0, 0));
  assert.ok(p.R); assert.equal(p.L, null);
});
test('y flips up, z clamps, face flag 0 gives default wrist', () => {
  assert.equal(framePose(frame(0.5, 1, 0)).R.wrist[1], -1);
  near(framePose(frame(0, 0, -5)).R.wrist[2], 0.3);
  near(framePose(frame(0, 0, 5)).R.wrist[2], -0.3);
  near(framePose(frame(0, 0, -0.1)).R.wrist[2], 0.2); // z doubled back
  assert.deepEqual(framePose(frame(1, 1, 1, 0)).R.wrist, DEFAULT_WRIST);
});
test('solveTwoBone reach and bone lengths', () => {
  const s = [0, 0, 0];
  let r = solveTwoBone(s, [3, 0, 0], 1.5, 1.5, [0, 0, 1]);
  nearV(r.reach, [3, 0, 0]); nearV(r.elbow, [1.5, 0, 0]);
  r = solveTwoBone(s, [10, 0, 0], 1.5, 1.5, [0, 0, 1]);
  nearV(r.reach, [3, 0, 0]);
  r = solveTwoBone(s, [1.5, 1, 0.5], 2, 1.5, [0, 0, 1]);
  near(dist(r.elbow, s), 2); near(dist(r.reach, r.elbow), 1.5);
  r = solveTwoBone(s, [0, 0, 0], 2, 1.5, [0, 0, 1]);
  assert.ok(r.elbow.every(Number.isFinite));
  near(dist(r.elbow, s), 2);
});
test('solveTwoBone elbow bends toward pole', () => {
  assert.ok(solveTwoBone([0, 0, 0], [2, 0, 0], 1.5, 1.5, [0, 0, 1]).elbow[2] > 0);
});
test('palmBasis: orthonormal, z toward viewer for right palm to camera', () => {
  // avatar space, fingers up: wrist origin, p9 straight up, index base (5) at +x, pinky base (17) at -x
  const pts = Array.from({ length: 21 }, () => [0, 0, 0]);
  pts[9] = [0, 1, 0]; pts[5] = [0.3, 1, 0]; pts[17] = [-0.3, 0.9, 0];
  const b = palmBasis(pts);
  nearV(b.z, [0, 0, 1]); nearV(b.y, [0, 1, 0]); nearV(b.x, [1, 0, 0]);
  const d = (u, v) => u[0] * v[0] + u[1] * v[1] + u[2] * v[2];
  near(d(b.x, b.y), 0); near(d(b.y, b.z), 0); near(d(b.x, b.z), 0);
});
test('palmBasis degenerate -> identity, framePose finite', () => {
  const same = Array.from({ length: 21 }, () => [1, 1, 1]);
  assert.deepEqual(palmBasis(same), { x: [1, 0, 0], y: [0, 1, 0], z: [0, 0, 1] });
  const f = new Array(FRAME_LEN).fill(0.5);
  const p = framePose(f).R;
  assert.ok(p.wrist.every(Number.isFinite) && p.points.flat().every(Number.isFinite));
});
test('medoidSample', () => {
  const mk = (v) => ({ frames: Array.from({ length: 5 }, () => new Array(FRAME_LEN).fill(v)) });
  const a = mk(0.1), b = mk(0.11), c = mk(5);
  assert.ok([a, b].includes(medoidSample([a, b, c])));
  assert.equal(medoidSample([a]), a);
  assert.equal(medoidSample([]), null);
});

test('frameFeatures -> framePose round trip (layout guard)', () => {
  const lm = Array.from({ length: 21 }, (_, i) => ({ x: 0.5 + i * 0.01, y: 0.6 - i * 0.02, z: -i * 0.01 }));
  lm[0] = { x: 0.5, y: 0.6, z: 0 }; lm[9] = { x: 0.5, y: 0.5, z: 0 }; // hand size s = 0.1
  const face = Array.from({ length: 500 }, () => ({ x: 0.5, y: 0.3, z: 0 }));
  for (const [k, p] of Object.entries(FACE)) face[p] = { x: 0.5 + (k === 'right' ? 0.1 : k === 'left' ? -0.1 : 0), y: 0.3, z: 0 };
  const R = framePose(frameFeatures([{ side: 'Right', lm }], face)).R;
  // face width 0.2; wrist (0.5, 0.6) vs nose (0.5, 0.3): 1.5 widths below the nose
  nearV(R.wrist, [0, -1.5, 0]);
  // tip lm[8]: dx 0.08/0.1, dy up 0.16/0.1, z toward the camera 0.08/0.1 -> +z
  nearV(R.points[8], [0.8, 1.6, 0.8]);
});
