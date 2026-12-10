// Pure recognition core: face-relative features, DTW, few-shot kNN, motion segmenter. No DOM globals.
export const FACE = { nose: 1, chin: 152, forehead: 10, left: 234, right: 454 };
const SHAPE = 63, SLOT = SHAPE + 6;
export const FRAME_LEN = 2 * SLOT + 1;
// Optional pose block after the base frame: [flag, 8 points x 3] = shoulders, elbows, wrists, hips (pose landmarks 11,12,13,14,15,16,23,24),
// relative to the shoulder midpoint in shoulder widths. Old 139-number samples stay valid: they read as "no pose".
export const POSE_IDX = [11, 12, 13, 14, 15, 16, 23, 24];
export const POSE_LEN = 1 + 3 * POSE_IDX.length;
export const FULL_LEN = FRAME_LEN + POSE_LEN;

export function poseFeatures(pose, aspect = 1) {
  const out = new Array(POSE_LEN).fill(0), l = pose?.[11], r = pose?.[12], seen = (p, v) => p && (p.visibility ?? 1) >= v;
  if (!seen(l, 0.5) || !seen(r, 0.5)) return out;
  const a = Number.isFinite(aspect) && aspect > 0 ? aspect : 1;
  const sw = Math.hypot((r.x - l.x) * a, r.y - l.y) || 1, mx = (l.x + r.x) / 2, my = (l.y + r.y) / 2, mz = (l.z + r.z) / 2;
  out[0] = 1;
  POSE_IDX.forEach((idx, i) => {
    const p = pose[idx];
    if (!seen(p, 0.3)) return; // off-screen hips etc. stay 0 (= unknown)
    out[1 + 3 * i] = (p.x - mx) * a / sw; out[2 + 3 * i] = (p.y - my) / sw; out[3 + 3 * i] = (p.z - mz) / sw * 0.5;
  });
  return out;
}

// x/y are fractions of width/height, so every x difference is scaled by aspect (width/height) to make both axes equal.
// pose: undefined = no pose model (base 139-number frame); null / landmarks = full frame (flag 0 when nobody is seen).
export function frameFeatures(hands, face, aspect = 1, pose) {
  const a = Number.isFinite(aspect) && aspect > 0 ? aspect : 1;
  const sorted = [...hands].sort((a, b) => (a.side < b.side ? -1 : 1));
  const fw = face ? Math.hypot((face[FACE.right].x - face[FACE.left].x) * a, face[FACE.right].y - face[FACE.left].y) || 1 : 1;
  const out = [];
  for (let h = 0; h < 2; h++) {
    const lm = sorted[h]?.lm;
    if (!lm) { for (let i = 0; i < SLOT; i++) out.push(0); continue; }
    const w = lm[0], s = Math.hypot((lm[9].x - w.x) * a, lm[9].y - w.y) || 1;
    for (const p of lm) out.push((p.x - w.x) * a / s, (p.y - w.y) / s, (p.z - w.z) / s * 0.5);
    if (!face) { for (let i = 0; i < 6; i++) out.push(0); continue; }
    const n = face[FACE.nose];
    for (const p of [lm[0], lm[8]]) out.push((p.x - n.x) * a / fw, (p.y - n.y) / fw, (p.z - n.z) / fw * 0.5);
  }
  out.push(face ? 1 : 0);
  if (pose !== undefined) out.push(...poseFeatures(pose, a));
  return out;
}

export function resample(frames, n = 16) {
  const m = frames.length;
  return Array.from({ length: n }, (_, i) => {
    const t = n === 1 ? 0 : (i * (m - 1)) / (n - 1), lo = Math.floor(t), hi = Math.min(lo + 1, m - 1), f = t - lo;
    return frames[lo].map((v, j) => v + (frames[hi][j] - v) * f);
  });
}

const isPos = (j) => j < 2 * SLOT && j % SLOT >= SHAPE;
function cost(a, b) {
  let s = 0;
  // the pose block only counts when both frames have it
  const n = a.length > FRAME_LEN && a[FRAME_LEN] && b[FRAME_LEN] ? a.length : Math.min(a.length, FRAME_LEN);
  for (let j = 0; j < n; j++) { const d = (a[j] - b[j]) * (isPos(j) ? 2 : 1); s += d * d; }
  return Math.sqrt(s / n);
}

export function dtw(a, b, window = 4) {
  const n = a.length, m = b.length, w = Math.max(window, Math.abs(n - m));
  const D = Array.from({ length: n + 1 }, () => new Float64Array(m + 1).fill(Infinity));
  const L = Array.from({ length: n + 1 }, () => new Float64Array(m + 1));
  D[0][0] = 0;
  for (let i = 1; i <= n; i++) {
    for (let j = Math.max(1, i - w); j <= Math.min(m, i + w); j++) {
      const c = cost(a[i - 1], b[j - 1]);
      let p = D[i - 1][j - 1], l = L[i - 1][j - 1];
      if (D[i - 1][j] < p) { p = D[i - 1][j]; l = L[i - 1][j]; }
      if (D[i][j - 1] < p) { p = D[i][j - 1]; l = L[i][j - 1]; }
      D[i][j] = p + c; L[i][j] = l + 1;
    }
  }
  return D[n][m] / L[n][m];
}

const full = (f) => (f.length === FRAME_LEN ? f.concat(new Array(POSE_LEN).fill(0)) : f);
const resampleFull = (frames) => resample(frames.map(full), 16);
export function classify(segment, signs, k = 3) {
  const seg = resampleFull(segment), near = [];
  for (const s of signs) for (const sm of s.samples) near.push({ gloss: s.gloss, d: dtw(seg, resampleFull(sm.frames)) });
  if (!near.length) return null;
  near.sort((x, y) => x.d - y.d);
  const top = near.slice(0, k), votes = {};
  for (const x of top) votes[x.gloss] = (votes[x.gloss] || 0) + 1 / (x.d + 1e-6);
  const gloss = Object.keys(votes).sort((x, y) => votes[y] - votes[x])[0];
  return { gloss, d: Math.min(...top.filter((x) => x.gloss === gloss).map((x) => x.d)) };
}

export class Segmenter {
  constructor({ still = 0.02, stillFrames = 9, minFrames = 6, maxFrames = 90 } = {}) {
    Object.assign(this, { still, stillFrames, minFrames, maxFrames });
    this.buf = []; this.stillCount = 0; this.idleFrames = 0;
  }
  #emit(trim = 0) {
    const seg = this.buf.slice(0, this.buf.length - trim);
    this.buf = []; this.stillCount = 0;
    return seg.length >= this.minFrames ? seg : null;
  }
  push(frame) {
    if (!frame) { this.idleFrames++; return this.buf.length ? this.#emit() : null; }
    this.idleFrames = 0;
    const prev = this.buf[this.buf.length - 1];
    if (prev) {
      // Shape and face-relative position are measured separately so a fixed shape moving across the face still counts as motion.
      let sh = 0, po = 0;
      for (let j = 0; j < 2 * SLOT; j++) { const d = Math.abs(frame[j] - prev[j]); if (isPos(j)) po += 2 * d; else sh += d; }
      this.stillCount = Math.max(sh / (2 * SHAPE), po / 12) < this.still ? this.stillCount + 1 : 0;
    }
    this.buf.push(frame);
    if (this.stillCount >= this.stillFrames) return this.#emit(this.stillCount);
    if (this.buf.length >= this.maxFrames) return this.#emit();
    return null;
  }
}
