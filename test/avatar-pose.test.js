import test from 'node:test';
import assert from 'node:assert/strict';
import { FRAME_LEN, frameFeatures } from '../public/recognize.js';
import { FACE } from '../public/recognize.js';
import { framePose, loneLeft, solveTwoBone, palmBasis, medoidSample, DEFAULT_WRIST, pushFront, torsoRadii, limitWrist, softClamp, limitJoint, FINGER_LIMITS, ELBOW_MAX_FLEX } from '../public/avatar-pose.js';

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
test('hands are assigned to the arm on their own side', () => {
  const two = (xr, xl) => { const f = frame(xr, 0, 0); f.splice(69, 69, ...frame(xl, 0, 0).slice(0, 69)); return f; };
  assert.ok(framePose(two(1, -1)).R.wrist[0] < framePose(two(1, -1)).L.wrist[0]); // crossed slots are swapped
  near(framePose(two(-1, 1)).R.wrist[0], -1); // already right: untouched
  const lone = framePose(frame(1.2, 0, 0)); // lone hand far on the image-right goes to the left arm
  assert.equal(lone.R, null); assert.ok(lone.L);
  assert.ok(framePose(frame(-1.2, 0, 0)).R);
});
test('a lone hand keeps one arm for the whole clip', () => {
  const xs = [0.1, 0.5, 0.2, 0.6, 0.25, 0.45], clip = xs.map((x) => frame(x, 0, 0)); // wanders across the 0.3 line
  const lone = loneLeft(clip);
  assert.equal(new Set(clip.map((f) => (framePose(f, lone).R ? 'R' : 'L'))).size, 1);
  assert.equal(loneLeft([frame(-1.2, 0, 0)]), false);
  assert.equal(loneLeft([frame(1.2, 0, 0)]), true);
  assert.equal(loneLeft([new Array(FRAME_LEN).fill(0)]), undefined);
});
test('y flips up, z clamps, face flag 0 gives default wrist', () => {
  assert.equal(framePose(frame(0.2, 1, 0)).R.wrist[1], -1);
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
test('solveTwoBone never folds the elbow past ELBOW_MAX_FLEX', () => {
  const r = solveTwoBone([0, 0, 0], [0, 0, 0], 0.3, 0.25, [0, 0, 1]);
  const a = (p, q) => p.map((v, i) => v - q[i]), n = (v) => Math.hypot(...v);
  const u = a([0, 0, 0], r.elbow), f = a(r.reach, r.elbow);
  const ang = Math.acos((u[0] * f[0] + u[1] * f[1] + u[2] * f[2]) / (n(u) * n(f))) * 180 / Math.PI;
  assert.ok(ang >= 180 - ELBOW_MAX_FLEX - 0.5, `interior angle ${ang}`);
  assert.ok(Math.abs(ang - (180 - ELBOW_MAX_FLEX)) < 0.5);
});
test('limitJoint: in range unchanged, beyond range clamped, hinge side is exactly 0', () => {
  const d = Math.PI / 180, lim = FINGER_LIMITS.index[0];
  const [f, s] = limitJoint(30 * d, 2 * d, lim);
  near(f, 30 * d); near(s, 2 * d);
  const [f2, s2] = limitJoint(170 * d, -80 * d, lim);
  assert.ok(f2 <= 90 * d && f2 > 80 * d && s2 >= -15 * d && s2 < -10 * d);
  assert.ok(limitJoint(-90 * d, 0, lim)[0] >= -20 * d);
  for (const a of [-60, -3, 0, 4, 45, 170]) assert.equal(limitJoint(30 * d, a * d, FINGER_LIMITS.index[1])[1], 0);
  assert.equal(limitJoint(0, 10 * d, FINGER_LIMITS.thumb[2])[1], 0);
  assert.ok(limitJoint(0, -30 * d, FINGER_LIMITS.thumb[0])[1] >= 0);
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
  const short = { frames: a.frames.slice(0, 2) };
  assert.equal(medoidSample([short, a]), a); // two samples tie: the longer one wins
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

test('pushFront moves a point inside the torso in front of it, keeping x/y', () => {
  const [, rz] = torsoRadii(1.2);
  const p = pushFront([0.05, 1.2, 0], 0.05);
  assert.deepEqual([p[0], p[1]], [0.05, 1.2]);
  assert.ok(p[2] >= rz + 0.04, `z ${p[2]}`); // beyond the chest surface at that x (ellipse shrinks off-centre)
  assert.ok(pushFront([0, 1.2, -0.05], 0.05)[2] > 0); // behind the centre plane goes to the front, not through
});
test('pushFront leaves points in front, beside, above or invalid untouched and is continuous at the edge', () => {
  const front = [0, 1.2, 0.5], side = [0.5, 1.2, 0], above = [0, 1.9, 0];
  assert.equal(pushFront(front, 0.05), front);
  assert.equal(pushFront(side, 0.05), side);
  assert.equal(pushFront(above, 0.05), above);
  const bad = [NaN, 1.2, 0];
  assert.equal(pushFront(bad, 0.05), bad);
  const [rx] = torsoRadii(1.2);
  near(pushFront([rx + 0.0499, 1.2, 0], 0.05)[2], 0, 0.02);
});
test('solveTwoBone with keepOut: arm stretched across the chest bulges the elbow out, lengths stay exact', () => {
  const sh = [0.2, 1.27, 0], target = [-0.35, 1.3, 0.05], keep = (p) => pushFront(p, 0.04);
  const wrist = keep(target);
  const { elbow, reach } = solveTwoBone(sh, wrist, 0.23, 0.2, [0.6, -1, 0.3], keep);
  near(dist(sh, elbow), 0.23, 1e-6); near(dist(elbow, reach), 0.2, 1e-6);
  const mid = (a, b) => a.map((v, i) => (v + b[i]) / 2);
  for (const q of [elbow, mid(sh, elbow), mid(elbow, reach)]) assert.ok(dist(keep(q), q) < 0.006, `inside torso: ${q}`);
  const plain = solveTwoBone(sh, wrist, 0.23, 0.2, [0.6, -1, 0.3]); // without keepOut the elbow sinks into the chest
  assert.ok(dist(keep(plain.elbow), plain.elbow) > 0.02);
});

test('pushFront moves a point inside the head to the front, keeping x/y; chin-touching distance is allowed', () => {
  const p = pushFront([0.02, 1.52, 0.02], 0.05);
  assert.deepEqual([p[0], p[1]], [0.02, 1.52]);
  assert.ok(p[2] > 0.11, `z ${p[2]}`); // head half-depth 0.115 (less the smaller head margin falloff)
  const front = [0, 1.52, 0.2]; assert.equal(pushFront(front, 0.05), front);
  assert.ok(pushFront([0, 1.5, 0.1], 0.05)[2] >= 0.1); // never pulled back
  assert.deepEqual(pushFront([0.3, 1.52, 0], 0.05), [0.3, 1.52, 0]); // beside the head: untouched
});
test('limitWrist: hyperextension is clamped to the limit, in-range angles are unchanged', () => {
  const d = Math.PI / 180;
  const [fl, dv] = limitWrist(-90 * d, 0);
  assert.ok(fl >= -55 * d - 1e-9 && fl < -50 * d, `ext ${fl / d}`);
  assert.equal(dv, 0);
  const [f2, d2] = limitWrist(40 * d, -20 * d);
  near(f2, 40 * d); near(d2, -20 * d);
  const [f3, d3] = limitWrist(150 * d, 90 * d);
  assert.ok(f3 <= 75 * d && d3 <= 20 * d);
  assert.ok(limitWrist(-60 * d, 0)[0] < limitWrist(-56 * d, 0)[0] + 1e-12); // never beyond the limit and monotone
  near(softClamp(0.1, -1, 1, 0.2), 0.1);
});

test('pose block gives the hand its recorded elbow direction (crossed arms stay matched)', () => {
  const f = frame(-1, 0, 0).concat(new Array(25).fill(0));
  f[FRAME_LEN] = 1;
  const set = (i, x, y) => { f[FRAME_LEN + 1 + 3 * i] = x; f[FRAME_LEN + 2 + 3 * i] = y; };
  set(0, 0.5, 0); set(2, 0.5, 1); set(4, 0.45, 0.4); // arm A: image-right shoulder, wrist near +0.45
  set(1, -0.5, 0); set(3, -0.5, 1); set(5, -0.45, 0.4); // arm B: wrist near -0.45 -> this is the hand at x = -1
  const p = framePose(f);
  assert.deepEqual(p.R.pole, [0, -1, 0]);
  assert.equal(p.L, null);
  assert.equal(framePose(frame(-1, 0, 0)).R.pole, undefined);
});

test('solveTwoBone: prevElbow moves the elbow part way and keeps bone lengths', () => {
  const sh = [0, 0, 0], tg = [0.1, -0.3, 0.1], pole = [0, -1, 0];
  const free = solveTwoBone(sh, tg, 0.24, 0.2, pole).elbow;
  const prev = [0.2, -0.1, 0];
  const { elbow, reach } = solveTwoBone(sh, tg, 0.24, 0.2, pole, null, null, prev);
  near(dist(elbow, sh), 0.24, 1e-6); near(dist(elbow, reach), 0.2, 1e-6);
  assert.ok(dist(elbow, prev) < dist(free, prev));
});

test('solveTwoBone: a hand against the chest at shoulder height keeps the elbow low (wrist moves forward)', () => {
  const sh = [-0.075, 1.282, -0.03], keep = (p) => pushFront(p, 0.04);
  const { elbow, reach } = solveTwoBone(sh, [-0.127, 1.24, 0.051], 0.241, 0.187, [-0.6, -1, 0.3], keep);
  assert.ok(elbow[1] < sh[1] - 0.1, `elbow y ${elbow[1]}`); // below the shoulder, not swung up across the chest
  assert.ok(elbow[0] < -0.1, `elbow x ${elbow[0]}`);
  near(dist(elbow, sh), 0.241, 1e-6); near(dist(elbow, reach), 0.187, 1e-6);
});
