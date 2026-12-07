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
  let R = slot(0), L = slot(1);
  // The recordings label hands unreliably: in every two-hand sign the "right" slot sits on the image-right of the "left" one, and a lone
  // "right" hand can sit well across the midline (hand chirality shows the slots are swapped, not the arms crossed). Assign by x instead.
  if (hasFace && (R && L ? R.wrist[0] > L.wrist[0] : R && R.wrist[0] > 0.3)) [R, L] = [L, R];
  return { R, L };
}

// Torso (jacket + trousers lofts of tools/blender/build_avatar.py, avatar space, y up, centre z = 0): [y, half-width, half-depth].
const TORSO = [[0.79, 0.060, 0.040], [0.80, 0.095, 0.062], [0.82, 0.124, 0.080], [0.86, 0.138, 0.086], [0.925, 0.152, 0.094], [0.95, 0.146, 0.090],
  [1.01, 0.136, 0.086], [1.10, 0.142, 0.090], [1.19, 0.162, 0.094], [1.25, 0.186, 0.094], [1.285, 0.172, 0.088], [1.31, 0.122, 0.072],
  [1.338, 0.085, 0.064], [1.346, 0.076, 0.060]];
export function torsoRadii(y) {
  if (!(y >= TORSO[0][0] && y <= TORSO[TORSO.length - 1][0])) return null; // above the collar is head/neck: camera depth is trusted
  const i = TORSO.findIndex((r, k) => k < TORSO.length - 1 && y <= TORSO[k + 1][0]), a = TORSO[i], b = TORSO[i + 1], t = (y - a[0]) / (b[0] - a[0]);
  return [a[1] + (b[1] - a[1]) * t, a[2] + (b[2] - a[2]) * t];
}
// Head ellipsoid (HEAD_C / HEAD_R of build_avatar.py, avatar space): centre height, half-width / half-height / half-depth.
const HEAD = { cy: 1.52, rx: 0.125, ry: 0.14, rz: 0.115 };
// Push a point in front of the torso ellipse and the head ellipsoid (grown by `margin`, head by 0.6 x margin so a hand
// may still touch the chin/cheek) along z only; x/y (what the camera measures) stay.
// Continuous: the push fades to 0 at the surface. Points behind the centre plane are pushed to the front too.
export function pushFront(p, margin) {
  if (!p.every(Number.isFinite)) return p;
  let z = p[2];
  const r = torsoRadii(p[1]);
  if (r) {
    const u = Math.abs(p[0]) / (r[0] + margin);
    if (u < 1) z = Math.max(z, (r[1] + margin) * Math.sqrt(1 - u * u));
  }
  const m = margin * 0.6, u2 = (p[0] / (HEAD.rx + m)) ** 2 + ((p[1] - HEAD.cy) / (HEAD.ry + m)) ** 2;
  if (u2 < 1) z = Math.max(z, (HEAD.rz + m) * Math.sqrt(1 - u2));
  return z === p[2] ? p : [p[0], p[1], z];
}

// Human wrist range (degrees): flexion = fingers toward the palm, extension = toward the back of the hand,
// radial = toward the thumb, ulnar = toward the little finger. Limits are soft: linear inside, then eased into the limit.
const WRIST = { flex: 75, ext: 55, radial: 20, ulnar: 35, soft: 15 }, DEG = Math.PI / 180;
export function softClamp(a, lo, hi, k) {
  if (a > hi - k) return hi - k + k * Math.tanh((a - hi + k) / k);
  if (a < lo + k) return lo + k - k * Math.tanh((lo + k - a) / k);
  return a;
}
// flex / dev in radians (flex > 0 toward the palm, dev > 0 radial) -> limited pair
export function limitWrist(flex, dev) {
  const k = WRIST.soft * DEG;
  return [softClamp(flex, -WRIST.ext * DEG, WRIST.flex * DEG, k), softClamp(dev, -WRIST.ulnar * DEG, WRIST.radial * DEG, k * 0.6)];
}

// Elbow for a two-bone chain; target beyond reach (or inside min reach) is clamped along the line.
// keepOut(point) -> point (optional): wrist, elbow and both segment middles must stay outside the torso. The elbow
// swings around the shoulder->wrist axis; if that is not enough (arm stretched across the chest) the wrist is pulled
// towards the shoulder in small steps so the elbow can bulge out. Bone lengths always stay exact.
// handDir (unit, optional): the recorded finger direction; the elbow swing is nudged so the forearm does not end up
// more than ~45 deg away from it (the wrist cannot follow bigger angles), as far as keepOut allows.
export function solveTwoBone(shoulder, target, upperLen, foreLen, pole, keepOut, handDir) {
  const d = sub(target, shoulder);
  const dir = unit(d) || [0, -1, 0];
  const maxD = upperLen + foreLen, minD = Math.abs(upperLen - foreLen) + 1e-9, D = clamp(len(d), minD, maxD);
  const solve = (wrist) => {
    const w = sub(wrist, shoulder), wd = unit(w) || dir, dist = clamp(len(w), minD, maxD);
    const reach = add(shoulder, mul(wd, dist));
    const a = (upperLen * upperLen - foreLen * foreLen + dist * dist) / (2 * dist);
    const h = Math.sqrt(Math.max(0, upperLen * upperLen - a * a));
    const base = add(shoulder, mul(wd, a));
    const perp = (v) => unit(sub(v, mul(wd, dot(v, wd))));
    // pole component perpendicular to the shoulder->wrist line; fall back to any perpendicular
    const p = (pole && perp(pole)) || unit(cross(wd, [1, 0, 0])) || unit(cross(wd, [0, 1, 0]));
    let elbow = add(base, mul(p, h)), err = 0;
    for (let it = 0; keepOut && it < 4; it++) {
      const m1 = mul(add(shoulder, elbow), 0.5), m2 = mul(add(elbow, reach), 0.5);
      const f = (q) => sub(keepOut(q), q), s1 = f(m1), s2 = f(m2), se = f(elbow);
      err = Math.max(len(se), len(s1) * 2, len(s2) * 2, len(f(reach)));
      const q = h > 1e-6 && perp(sub(add(elbow, add(se, mul(add(s1, s2), 2))), base));
      if (err < 0.004 || !q) break;
      elbow = add(base, mul(q, h));
    }
    return { elbow, reach, err, base, wd, h };
  };
  let best = solve(keepOut ? keepOut(add(shoulder, mul(dir, D))) : add(shoulder, mul(dir, D)));
  for (let f = 0.98; keepOut && best.err >= 0.004 && f > 0.5; f -= 0.02) {
    const r = solve(keepOut(add(shoulder, mul(dir, D * f))));
    if (r.err < best.err) best = r;
  }
  if (handDir && keepOut && best.h > 1e-6) {
    const { base, wd, reach } = best, ang = (e) => Math.acos(clamp(dot(unit(sub(reach, e)) || wd, handDir), -1, 1));
    const spin = (e, t) => { // rotate e about the axis through base along wd (Rodrigues)
      const v = sub(e, base), c = Math.cos(t), s = Math.sin(t);
      return add(base, add(add(mul(v, c), mul(cross(wd, v), s)), mul(wd, dot(wd, v) * (1 - c))));
    };
    const cost = (e, t) => Math.max(0, ang(e) - 0.8) ** 2 + 0.02 * t * t;
    let bestE = best.elbow, bestC = cost(bestE, 0);
    for (let t = 0.1; t <= 1.3; t += 0.1) for (const sg of [1, -1]) {
      const e = spin(best.elbow, sg * t), c = cost(e, t);
      const m1 = mul(add(shoulder, e), 0.5), m2 = mul(add(e, reach), 0.5);
      if (c < bestC && [e, m1, m2].every((q) => len(sub(keepOut(q), q)) < 0.004)) { bestC = c; bestE = e; }
    }
    best.elbow = bestE;
  }
  return { elbow: best.elbow, reach: best.reach, err: best.err, short: Math.max(0, len(d) - maxD) }; // short: how far the target is beyond reach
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
