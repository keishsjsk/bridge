// Pure pose math for the 3D avatar: frames -> hand poses in avatar space, two-bone IK, palm basis. No DOM/three.js.
import { FRAME_LEN, resample, dtw } from './recognize.js';

const SHAPE = 63, SLOT = 69, ZMAX = 0.3;
// Face flag 0 => no usable position part; wrist sits in front of the chest (face widths, nose origin).
export const DEFAULT_WRIST = [0, -2.2, 0.8];
const clamp = (v, lo, hi) => Math.min(hi, Math.max(lo, v));
const sub = (a, b) => [a[0] - b[0], a[1] - b[1], a[2] - b[2]];
const add = (a, b) => [a[0] + b[0], a[1] + b[1], a[2] + b[2]];
const mul = (a, s) => [a[0] * s, a[1] * s, a[2] * s];
const dot = (a, b) => a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
const cross = (a, b) => [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]];
const len = (a) => Math.hypot(a[0], a[1], a[2]);
const unit = (a) => { const l = len(a); return l > 1e-9 ? mul(a, 1 / l) : null; };
// image y down / MediaPipe z toward camera negative -> avatar y up / z toward viewer
// frameFeatures halves z (* 0.5), so undo it here
const flip = (x, y, z) => [x, -y, -2 * z];

export function framePose(frame) {
  const hasFace = frame[FRAME_LEN - 1] === 1;
  const slot = (k) => {
    const o = k * SLOT, s = frame.slice(o, o + SLOT);
    if (!s.some((v) => v !== 0)) return null;
    const points = Array.from({ length: 21 }, (_, i) => flip(s[3 * i], s[3 * i + 1], s[3 * i + 2]));
    let wrist = DEFAULT_WRIST.slice();
    if (hasFace) { wrist = flip(s[SHAPE], s[SHAPE + 1], s[SHAPE + 2]); wrist[2] = clamp(wrist[2], -ZMAX, ZMAX); }
    return { wrist, points };
  };
  return { R: slot(0), L: slot(1) };
}

// Elbow for a two-bone chain; target beyond reach (or inside min reach) is clamped along the line.
export function solveTwoBone(shoulder, target, upperLen, foreLen, pole) {
  const d = sub(target, shoulder);
  const dir = unit(d) || [0, -1, 0];
  const dist = clamp(len(d), Math.abs(upperLen - foreLen) + 1e-9, upperLen + foreLen);
  const reach = add(shoulder, mul(dir, dist));
  const a = (upperLen * upperLen - foreLen * foreLen + dist * dist) / (2 * dist);
  const h = Math.sqrt(Math.max(0, upperLen * upperLen - a * a));
  // pole component perpendicular to the shoulder->target line; fall back to any perpendicular
  let p = pole ? sub(pole, mul(dir, dot(pole, dir))) : [0, 0, 0];
  p = unit(p) || unit(cross(dir, [1, 0, 0])) || unit(cross(dir, [0, 1, 0]));
  return { elbow: add(add(shoulder, mul(dir, a)), mul(p, h)), reach };
}

const IDENTITY = () => ({ x: [1, 0, 0], y: [0, 1, 0], z: [0, 0, 1] });
// points are avatar-space (as from framePose). Right hand, palm to camera, fingers up: index base (5) on +x,
// pinky base (17) on -x, so (p5-p0)x(p17-p0) points +z (toward the viewer) with no extra sign flip.
export function palmBasis(points) {
  const o = points[0];
  const z = unit(cross(sub(points[5], o), sub(points[17], o)));
  const m = sub(points[9], o);
  const y = z && unit(sub(m, mul(z, dot(m, z))));
  if (!z || !y) return IDENTITY();
  return { x: cross(y, z), y, z };
}

export function medoidSample(samples) {
  if (!samples.length) return null;
  if (samples.length === 1) return samples[0];
  const rs = samples.map((s) => resample(s.frames, 16));
  let best = 0, bestSum = Infinity;
  rs.forEach((a, i) => {
    const sum = rs.reduce((t, b, j) => (i === j ? t : t + dtw(a, b)), 0);
    if (sum < bestSum) { bestSum = sum; best = i; }
  });
  return samples[best];
}
