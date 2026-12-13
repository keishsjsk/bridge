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

// A lone hand near x = 0.3 would flip arms frame to frame (looks like a two-hand sign), so a clip decides its lone-hand arm once.
// true = left arm: mean lone-wrist x over the clip's face frames is past the same 0.3 line framePose uses per frame.
export function loneLeft(frames) {
  const xs = frames.map((f) => framePose(f)).flatMap((p, i) => (frames[i][FRAME_LEN - 1] === 1 && !(p.R && p.L) && (p.R || p.L) ? [(p.R || p.L).wrist[0]] : []));
  return xs.length ? xs.reduce((a, b) => a + b, 0) / xs.length > 0.3 : undefined;
}

export function framePose(frame, lone) {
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
  if (hasFace && (R && L ? R.wrist[0] > L.wrist[0] : R && (lone ?? R.wrist[0] > 0.3))) [R, L] = [L, R];
  // Recorded elbow side from the pose block (shoulders 0,1, elbows 2,3, wrists 4,5; shoulder widths, shoulder midpoint origin).
  // Each hand takes the arm whose wrist x is closest (face widths ~ 0.45 shoulder widths), so crossed arms stay matched.
  if (frame.length > FRAME_LEN && frame[FRAME_LEN] === 1) {
    const P = (i) => { const v = frame.slice(FRAME_LEN + 1 + 3 * i, FRAME_LEN + 4 + 3 * i); return v.some((x) => x !== 0) ? flip(v[0], v[1], v[2]) : null; };
    const arm = (k) => ({ sh: P(k), el: P(2 + k), wr: P(4 + k) });
    const A = arm(0), B = arm(1), d = (c, h) => (h && c.wr ? Math.abs(c.wr[0] - 0.45 * h.wrist[0]) : 0);
    const [cR, cL] = d(A, R) + d(B, L) <= d(B, R) + d(A, L) ? [A, B] : [B, A];
    for (const [h, c] of [[R, cR], [L, cL]]) if (h && c.sh && c.el) { const v = sub(c.el, c.sh); h.pole = [v[0], v[1], v[2] * 0.5]; } // depth is the noisy axis
  }
  return { R, L };
}

// Torso keep-out (outer surface of tools/blender/build_taila.py's model: capelet, jacket, skirt; arms and long hair excluded),
// avatar space, y up, centre z = 0: [y, half-width, front depth]. Measured by that script (TORSO line of its output).
const TORSO = [[0.800, 0.280, 0.181], [0.860, 0.247, 0.157], [0.920, 0.168, 0.155], [0.980, 0.175, 0.152], [1.040, 0.144, 0.133], [1.100, 0.104, 0.069], [1.150, 0.142, 0.119], [1.200, 0.102, 0.114], [1.240, 0.078, 0.094], [1.270, 0.056, 0.071], [1.290, 0.067, 0.040], [1.305, 0.071, 0.021], [1.320, 0.071, 0.027], [1.335, 0.067, 0.047]];
export function torsoRadii(y) {
  if (!(y >= TORSO[0][0] && y <= TORSO[TORSO.length - 1][0])) return null; // above the collar is head/neck: camera depth is trusted
  const i = TORSO.findIndex((r, k) => k < TORSO.length - 1 && y <= TORSO[k + 1][0]), a = TORSO[i], b = TORSO[i + 1], t = (y - a[0]) / (b[0] - a[0]);
  return [a[1] + (b[1] - a[1]) * t, a[2] + (b[2] - a[2]) * t];
}
// Head ellipsoid (face + front/side hair volume of build_taila.py's model, avatar space; the long back hair is not included):
// centre height, half-width / half-height / front depth.
const HEAD = { cy: 1.453, rx: 0.127, ry: 0.148, rz: 0.098 };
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

// Finger joint limits (degrees) per segment (MCP, PIP, DIP): flex > 0 toward the palm; side > 0 toward the radial (index)
// side of the hand, for the thumb = abduction away from the palm. A side range of [0, 0] is a pure hinge (hard 0).
const F4 = [{ flex: [-20, 90], side: [-15, 15] }, { flex: [0, 100], side: [0, 0] }, { flex: [-5, 80], side: [0, 0] }];
export const FINGER_LIMITS = {
  thumb: [{ flex: [-10, 45], side: [0, 50] }, { flex: [0, 55], side: [0, 0] }, { flex: [-10, 80], side: [0, 0] }],
  index: F4, middle: F4, ring: F4, pinky: F4,
};
// flex / side in radians -> limited pair; lim = one FINGER_LIMITS entry
export function limitJoint(flex, side, lim) {
  const k = 8 * DEG, f = (a, [lo, hi]) => (lo === hi ? lo * DEG : softClamp(a, lo * DEG, hi * DEG, Math.min(k, (hi - lo) * DEG / 4)));
  return [f(flex, lim.flex), f(side, lim.side)];
}

const ELBOW_SMOOTH = 0.5; // share of last frame's elbow kept
const SWING_MAX = 0.6; // rad the torso may swing the elbow away from its pole side before the wrist is moved forward instead
export const ELBOW_MAX_FLEX = 145; // degrees; elbow interior angle never below 180 - this
// Elbow for a two-bone chain; target beyond reach (or inside min reach) is clamped along the line.
// keepOut(point) -> point (optional): wrist, elbow and the forearm middle must stay outside the torso. The elbow
// swings around the shoulder->wrist axis; if that is not enough (arm stretched across the chest) the wrist is pulled
// towards the shoulder in small steps so the elbow can bulge out; a swing past SWING_MAX moves the wrist forward instead.
// Bone lengths always stay exact.
// handDir (unit, optional): the recorded finger direction; the elbow swing is nudged so the forearm does not end up
// more than ~45 deg away from it (the wrist cannot follow bigger angles), as far as keepOut allows.
// prevElbow (optional): last frame's elbow; the new one moves only part way towards its solution (on the valid circle).
export function solveTwoBone(shoulder, target, upperLen, foreLen, pole, keepOut, handDir, prevElbow) {
  const d = sub(target, shoulder);
  const dir = unit(d) || [0, -1, 0];
  const maxD = upperLen + foreLen, minD = Math.sqrt(upperLen ** 2 + foreLen ** 2 - 2 * upperLen * foreLen * Math.cos((180 - ELBOW_MAX_FLEX) * DEG)) + 1e-9, D = clamp(len(d), minD, maxD);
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
      const m2 = mul(add(elbow, reach), 0.5);
      // The upper arm's middle is not checked: the shoulder joint sits inside the capelet volume, so even a hanging arm "hits" it
      // and the push swung a folded elbow forward across the chest.
      const f = (q) => sub(keepOut(q), q), s2 = f(m2), se = f(elbow);
      err = Math.max(len(se), len(s2) * 2, len(f(reach)));
      const q = h > 1e-6 && perp(sub(add(elbow, add(se, mul(s2, 2))), base));
      if (err < 0.004 || !q) break;
      elbow = add(base, mul(q, h));
    }
    return { elbow, reach, err, base, wd, h, swing: h > 1e-6 ? Math.acos(clamp(dot(unit(sub(elbow, base)) || p, p), -1, 1)) : 0 };
  };
  let best = solve(keepOut ? keepOut(add(shoulder, mul(dir, D))) : add(shoulder, mul(dir, D)));
  for (let f = 0.98; keepOut && best.err >= 0.004 && f > 0.5; f -= 0.02) {
    const r = solve(keepOut(add(shoulder, mul(dir, D * f))));
    if (r.err < best.err) best = r;
  }
  // Camera depth is lost: a hand recorded near the shoulder lands flat against the chest, and keepOut then swings the elbow
  // up and across the body. A real arm keeps the elbow low and holds the hand in front, so move the wrist forward instead.
  for (let dz = 0.02; keepOut && best.swing > SWING_MAX && dz <= 0.2 + 1e-9; dz += 0.02) {
    const r = solve(keepOut(add(add(shoulder, mul(dir, D)), [0, 0, dz])));
    if (r.err < 0.004 && r.swing <= SWING_MAX) { best = r; break; }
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
      const m2 = mul(add(e, reach), 0.5);
      // never inward across the chest (pole x is outward): neighbouring frames spun opposite ways and the elbow flicked
      if (pole && (e[0] - base[0]) * pole[0] < 0) continue;
      if (c < bestC && [e, m2].every((q) => len(sub(keepOut(q), q)) < 0.004)) { bestC = c; bestE = e; }
    }
    best.elbow = bestE;
  }
  if (prevElbow && best.h > 1e-6) { // one-frame glitches in the recording otherwise flick the elbow
    const v = sub(add(mul(prevElbow, ELBOW_SMOOTH), mul(best.elbow, 1 - ELBOW_SMOOTH)), best.base), q = unit(sub(v, mul(best.wd, dot(v, best.wd))));
    const e = q && add(best.base, mul(q, best.h)), ok = (x) => !keepOut || len(sub(keepOut(x), x)) < 0.004;
    if (e && ok(e) && ok(mul(add(e, best.reach), 0.5))) best.elbow = e;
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
  // Ties (always the case with two samples) go to the longest recording: a short fragment plays as a jerk.
  let best = 0, bestSum = Infinity;
  const order = samples.map((_, i) => i).sort((i, j) => samples[j].frames.length - samples[i].frames.length);
  for (const i of order) {
    const sum = rs.reduce((t, b, j) => (i === j ? t : t + dtw(rs[i], b)), 0);
    if (sum < bestSum * (1 - 1e-9)) { bestSum = sum; best = i; }
  }
  return samples[best];
}
