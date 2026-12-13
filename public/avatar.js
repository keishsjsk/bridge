// three.js avatar player: replays 139-number sign frames on the rigged avatar.glb.
import * as THREE from 'three';
import { GLTFLoader } from 'three/addons/loaders/GLTFLoader.js';
import { framePose, loneLeft, solveTwoBone, palmBasis, pushFront, limitWrist, limitJoint, FINGER_LIMITS } from './avatar-pose.js';

const FPS = 30, BLEND = 0.25, HOLD = 0.4, WORD = 1, SMOOTH = 0.5;
const FINGER_LEN = 0.1, TIP_GAP = 0.01, MAX_LIFT = 0.1; // wrist->tip = hand bone + fingers (m); gap kept at the fingertips
const RELAX_MAX = THREE.MathUtils.degToRad(12); // last-resort wrist overshoot when the hand would be inside the body
const PROT_MAX = THREE.MathUtils.degToRad(25), ELEV_RATIO = 0.4, PROT_STEP = THREE.MathUtils.degToRad(2.5); // shoulder protraction / elevation range
const WRIST_GAP = 0.05, ARM_GAP = 0.04; // m between the torso surface and wrist / arm centreline
const FINGERS = [['thumb', 1], ['index', 5], ['middle', 9], ['ring', 13], ['pinky', 17]];
const v3 = (a) => new THREE.Vector3(a[0], a[1], a[2]);
const _q = new THREE.Quaternion(), _q2 = new THREE.Quaternion(), _v = new THREE.Vector3(), _m = new THREE.Matrix4();

export async function createAvatar(container) {
  let gltf;
  try {
    gltf = await new GLTFLoader().loadAsync('/avatar/avatar.glb');
  } catch (e) {
    throw new Error('Не удалось загрузить 3D-персонажа: ' + (e?.message || e));
  }
  const model = gltf.scene;
  const scene = new THREE.Scene();
  scene.background = new THREE.Color(0xE9EFF8);
  scene.add(new THREE.HemisphereLight(0xffffff, 0x8791a3, 1.6));
  const key = new THREE.DirectionalLight(0xffffff, 1.8);
  key.position.set(1, 2, 3);
  scene.add(key, model);
  model.updateMatrixWorld(true);

  const bone = (n) => model.getObjectByName(n);
  const head = bone('head');
  const { faceWidth = 0.25, nose: noseArr } = head.userData;
  const nose = noseArr ? v3(noseArr) : head.getWorldPosition(new THREE.Vector3());

  // Rest data in world (model) space; never assume a bone's local axes.
  const all = [];
  const rig = (name, childName) => {
    const b = bone(name);
    const child = childName && bone(childName);
    b.userData.restLocal = b.quaternion.clone();
    const rw = b.getWorldQuaternion(new THREE.Quaternion());
    const p = b.getWorldPosition(new THREE.Vector3());
    // dir to child; a tip bone keeps its parent's direction
    const dir = child ? child.getWorldPosition(new THREE.Vector3()).sub(p) : p.clone().sub(b.parent.getWorldPosition(new THREE.Vector3()));
    b.userData.restLen = dir.length();
    b.userData.restDir = dir.normalize().applyQuaternion(rw.clone().invert()); // in the bone's own frame
    all.push(b);
    return b;
  };
  const sides = {};
  for (const s of ['R', 'L']) {
    const S = {
      upper: rig(`upper_arm_${s}`, `forearm_${s}`),
      fore: rig(`forearm_${s}`, `hand_${s}`),
      hand: rig(`hand_${s}`, `middle_1_${s}`),
      fingers: FINGERS.map(([f, i0]) => [1, 2, 3].map((k) => [rig(`${f}_${k}_${s}`, k < 3 && `${f}_${k + 1}_${s}`), i0 + k - 1])),
      sign: s === 'R' ? 1 : -1, // index/pinky mirrored on the left hand
      smooth: null,
    };
    // rest hand basis: y = to middle knuckle, n = palm normal (MediaPipe convention), x = y × n
    const hp = S.hand.getWorldPosition(new THREE.Vector3());
    const rel = (n) => bone(n).getWorldPosition(new THREE.Vector3()).sub(hp);
    const y0 = rel(`middle_1_${s}`).normalize();
    const n0 = rel(`index_1_${s}`).cross(rel(`pinky_1_${s}`)).multiplyScalar(S.sign);
    n0.sub(y0.clone().multiplyScalar(n0.dot(y0))).normalize();
    S.rest0 = new THREE.Matrix4().makeBasis(y0.clone().cross(n0), y0, n0);
    S.side = s === 'R' ? -1 : 1; // character's right arm is at -X
    {
      // wrist axes in the forearm bone's frame at rest: finger axis, palm normal (flexion side), radial (index) side
      const qf = S.fore.getWorldQuaternion(new THREE.Quaternion()).invert();
      const ax = S.hand.userData.restDir.clone().applyQuaternion(S.hand.userData.restLocal);
      const n = n0.clone().applyQuaternion(qf);
      n.sub(ax.clone().multiplyScalar(n.dot(ax))).normalize();
      const rad = rel(`index_1_${s}`).sub(rel(`pinky_1_${s}`)).applyQuaternion(qf);
      rad.sub(ax.clone().multiplyScalar(rad.dot(ax))).sub(n.clone().multiplyScalar(rad.dot(n))).normalize();
      S.hand.userData.wrist = { ax, n, rad };
    }
    // finger hinge frames in the PARENT bone's frame: ax = parent bone axis, n = flexion (toward the palm), side = toward the index side
    {
      const radW = rel(`index_1_${s}`).sub(rel(`pinky_1_${s}`));
      S.fingers.forEach((chain, ci) => {
        let par = S.hand;
        chain.forEach(([fb], k) => {
          const qi = par.getWorldQuaternion(new THREE.Quaternion()).invert();
          const ax = par.userData.restDir.clone();
          const perp = (v) => v.sub(ax.clone().multiplyScalar(v.dot(ax)));
          let n = ci === 0 ? perp(fb.userData.restDir.clone().applyQuaternion(fb.getWorldQuaternion(new THREE.Quaternion())).applyQuaternion(qi)) : null; // thumb: rest curl
          if (!n || n.length() < 0.05) n = perp(n0.clone().applyQuaternion(qi));
          n.normalize();
          const side = ax.clone().cross(n);
          if (side.dot(radW.clone().applyQuaternion(qi)) < 0) side.negate();
          fb.userData.hinge = { ax, n, side, lim: FINGER_LIMITS[FINGERS[ci][0]][k] };
          par = fb;
        });
      });
    }
    // shoulder (clavicle) bone: protraction / elevation moves the arm's root toward targets beyond reach
    S.shoulder = bone(`shoulder_${s}`);
    S.shoulder.userData.restLocal = S.shoulder.quaternion.clone();
    all.push(S.shoulder);
    S.pivot = S.shoulder.getWorldPosition(new THREE.Vector3());
    S.sh0 = S.upper.getWorldPosition(new THREE.Vector3());
    S.prot = 0;
    sides[s] = S;
  }
  for (const b of [bone('spine'), bone('neck'), head]) b.userData.restLocal = b.quaternion.clone();

  const renderer = new THREE.WebGLRenderer({ antialias: true });
  renderer.setPixelRatio(Math.min(2, window.devicePixelRatio || 1));
  renderer.outputColorSpace = THREE.SRGBColorSpace;
  if (getComputedStyle(container).position === 'static') container.style.position = 'relative';
  container.appendChild(renderer.domElement);
  const camera = new THREE.PerspectiveCamera(30, 1, 0.05, 20);
  // frame head-to-waist and the arms' full reach; distance depends on the aspect, so it is set in resize()
  const hy = head.getWorldPosition(new THREE.Vector3()).y, sy = bone('spine').getWorldPosition(new THREE.Vector3()).y;
  const top = Math.max(hy + faceWidth * 1.2, new THREE.Box3().setFromObject(model).max.y + 0.02), bottom = sy - faceWidth * 1.4, mid = (top + bottom) / 2;
  const S0 = sides.R;
  const halfWidth = Math.abs(S0.upper.getWorldPosition(new THREE.Vector3()).x) + S0.upper.userData.restLen + S0.fore.userData.restLen + S0.hand.userData.restLen;
  const tanHalf = Math.tan(THREE.MathUtils.degToRad(15));

  let disposed = false, frameReq = 0;
  const render = () => { if (!disposed) renderer.render(scene, camera); };
  const requestRender = () => { if (!frameReq && !disposed) frameReq = requestAnimationFrame(() => { frameReq = 0; render(); }); };
  const resize = () => {
    const w = container.clientWidth || 1, h = container.clientHeight || Math.round(w * 0.75);
    renderer.setSize(w, h, false);
    renderer.domElement.style.width = '100%';
    renderer.domElement.style.height = '100%';
    camera.aspect = w / h;
    const dist = Math.max(((top - bottom) / 2) / tanHalf, halfWidth * (camera.aspect < 1 ? 0.55 : 1) / (tanHalf * camera.aspect)) * 1.1; // portrait: keep shoulders, let wide arm reach clip
    camera.position.set(0, mid, nose.z + dist);
    camera.lookAt(0, mid, 0);
    camera.updateProjectionMatrix();
    requestRender();
  };
  const ro = new ResizeObserver(resize);
  ro.observe(container);
  resize();

  // Aim a bone so its rest bone->child direction points along `target` (world), carrying twist from its parent:
  // world = delta * (parentWorldNow * restLocal), local = parentWorldNow⁻¹ * world.
  const aim = (b, target) => {
    const pw = b.parent.getWorldQuaternion(_q2);
    const carried = _q.multiplyQuaternions(pw, b.userData.restLocal);
    const cur = _v.copy(b.userData.restDir).applyQuaternion(carried);
    const t = target.clone().normalize();
    const delta = new THREE.Quaternion().setFromUnitVectors(cur, t);
    b.quaternion.copy(pw.invert().multiply(delta.multiply(carried)));
    b.updateMatrixWorld(true);
  };

  const resetChain = (S) => { for (const b of [S.shoulder, S.upper, S.fore, S.hand, ...S.fingers.flat().map(([fb]) => fb)]) b.quaternion.copy(b.userData.restLocal); };

  // shoulder rotation delta (world axes, parent has no pose): protract forward about Y, elevate about Z
  const shoulderDelta = (S, p) => new THREE.Quaternion().setFromEuler(new THREE.Euler(0, -S.side * p, S.side * ELEV_RATIO * p, 'YXZ'));
  const shoulderAt = (S, p) => S.sh0.clone().sub(S.pivot).applyQuaternion(shoulderDelta(S, p)).add(S.pivot);

  const poseSide = (S, hp, extra, tries = 0, relax = 0) => {
    if (!hp) { S.smooth = S.elbow = null; S.prot = 0; return resetChain(S); }
    // exponential smoothing of wrist + points (reset after the hand was missing)
    const lerp = (a, b) => a.map((v, i) => v + SMOOTH * (b[i] - v));
    if (extra === undefined) {
      const prev = S.smooth;
      S.elbowPrev = prev ? S.elbow : null; // last frame's elbow (the retries below re-solve the same frame)
      S.smooth = {
        wrist: prev ? lerp(prev.wrist, hp.wrist) : hp.wrist.slice(),
        points: prev ? prev.points.map((p, i) => lerp(p, hp.points[i])) : hp.points.map((p) => p.slice()),
        pole: hp.pole && (prev?.pole ? lerp(prev.pole, hp.pole) : hp.pole.slice()),
      };
    }
    extra ||= 0;
    const { wrist, points, pole: rec } = S.smooth;
    // reset chain to rest so world positions are measured from the rest arm
    resetChain(S);
    S.upper.parent.updateMatrixWorld(true);
    // MediaPipe depth is unreliable: keep the wrist in front of the chest, x/y unchanged
    const target = v3(pushFront(nose.clone().add(v3(wrist).multiplyScalar(faceWidth)).toArray(), WRIST_GAP));
    // the hand hangs off the wrist along the recorded finger direction: lift the wrist (z only) until palm and tips clear the body
    const hd = v3(palmBasis(points).y);
    let lift = 0;
    for (const k of [0.1, 0.19]) { const q = target.clone().addScaledVector(hd, k).toArray(); lift = Math.max(lift, pushFront(q, TIP_GAP)[2] - q[2]); }
    target.z += Math.min(lift + extra, MAX_LIFT);
    const rest = [S.side * 0.6, -1, 0.3]; // down, outward, slightly forward (a back pole sinks the elbow into the jacket)
    // recorded elbow side (from the pose model) dominates; the default keeps it sane when the camera depth is off
    const pole = rec ? v3(rest).normalize().multiplyScalar(0.3).add(v3(rec).normalize()).toArray() : rest;
    const keep = (p) => pushFront(p, ARM_GAP);
    const solveAt = (p, dir) => solveTwoBone(shoulderAt(S, p).toArray(), target.toArray(), S.upper.userData.restLen, S.fore.userData.restLen, pole, keep, dir);
    if (extra === undefined) { // smallest protraction that lets the arm reach the target (smoothed over frames)
      let want = PROT_MAX;
      for (let p = 0; p <= PROT_MAX; p += PROT_STEP) if (solveAt(p).short < 0.01) { want = p; break; }
      S.prot += SMOOTH * (want - S.prot);
    }
    const pw0 = S.shoulder.parent.getWorldQuaternion(new THREE.Quaternion());
    S.shoulder.quaternion.copy(pw0.clone().invert().multiply(shoulderDelta(S, S.prot)).multiply(pw0).multiply(S.shoulder.userData.restLocal));
    S.shoulder.updateMatrixWorld(true);
    const shoulder = S.upper.getWorldPosition(new THREE.Vector3());
    const { elbow, reach } = solveTwoBone(shoulder.toArray(), target.toArray(), S.upper.userData.restLen, S.fore.userData.restLen, pole, keep, hd.toArray(), S.elbowPrev);
    S.elbow = elbow;
    aim(S.upper, v3(elbow).sub(shoulder));
    aim(S.fore, v3(reach).sub(v3(elbow)));
    // hand orientation from the palm basis; the left hand's basis is mirrored
    const pb = palmBasis(points);
    const y = v3(pb.y), n = v3(pb.z).multiplyScalar(S.sign);
    const B = new THREE.Matrix4().makeBasis(y.clone().cross(n), y, n);
    const delta = new THREE.Quaternion().setFromRotationMatrix(B.multiply(_m.copy(S.rest0).transpose()));
    const pw = S.hand.parent.getWorldQuaternion(new THREE.Quaternion());
    S.hand.quaternion.copy(pw.invert().multiply(delta.multiply(S.hand.userData.restWorld)));
    // Share the hand's twist about the forearm axis with the forearm (half each): a full 180 deg turn of the hand alone
    // would pinch the skin blended over the wrist (linear-blend candy wrapper).
    {
      const ax = S.fore.userData.restDir, r = S.hand.quaternion.clone().multiply(S.hand.userData.restLocal.clone().invert());
      const d = r.x * ax.x + r.y * ax.y + r.z * ax.z;
      const tw = new THREE.Quaternion(ax.x * d, ax.y * d, ax.z * d, r.w);
      if (tw.length() > 1e-6) {
        const half = new THREE.Quaternion().slerpQuaternions(new THREE.Quaternion(), tw.normalize(), 0.5);
        S.fore.quaternion.multiply(half);
        S.hand.quaternion.premultiply(half.clone().invert());
        S.fore.updateMatrixWorld(true);
      }
    }
    // Human wrist range: limit flexion / extension / deviation of the hand against the (twisted) forearm frame.
    S.hand.updateMatrixWorld(true);
    const handBefore = S.hand.getWorldQuaternion(new THREE.Quaternion());
    {
      const { ax, n, rad } = S.hand.userData.wrist;
      const t0 = ax.clone().applyQuaternion(S.hand.quaternion.clone().multiply(S.hand.userData.restLocal.clone().invert()));
      let t = t0.clone();
      // a finger tip that would dig into the chest/face swings out along the surface first (then the wrist limits apply)
      const qf = S.fore.getWorldQuaternion(new THREE.Quaternion()), wp = S.hand.getWorldPosition(new THREE.Vector3());
      const L = S.hand.userData.restLen + FINGER_LEN, tipW = wp.clone().add(t.clone().applyQuaternion(qf).multiplyScalar(L));
      const pt = pushFront(tipW.toArray(), TIP_GAP);
      if (pt[2] !== tipW.z) t = v3(pt).sub(wp).normalize().applyQuaternion(qf.invert());
      const [fl, dv] = limitWrist(Math.atan2(t.dot(n), t.dot(ax)), Math.atan2(t.dot(rad), t.dot(ax)));
      const t2 = ax.clone().add(n.clone().multiplyScalar(Math.tan(fl))).add(rad.clone().multiplyScalar(Math.tan(dv))).normalize();
      // last resort: a hand still inside the body leaves the wrist limit (turned out along the surface) instead of staying inside
      if (relax > 0) {
        t2.multiplyScalar(1 - relax).addScaledVector(t, relax).normalize();
        const ex = RELAX_MAX * relax; // never more than RELAX_MAX beyond the human range, and never bent past 90 deg
        const [f2, d2] = [Math.atan2(t2.dot(n), t2.dot(ax)), Math.atan2(t2.dot(rad), t2.dot(ax))];
        const lim = limitWrist(f2, d2), cl = (v, l) => Math.min(l + ex, Math.max(l - ex, v));
        const m = THREE.MathUtils.degToRad(85), [fr, dr] = [cl(f2, lim[0]), cl(d2, lim[1])].map((v) => Math.min(m, Math.max(-m, v)));
        t2.copy(ax).addScaledVector(n, Math.tan(fr)).addScaledVector(rad, Math.tan(dr)).normalize();
      }
      if (t2.distanceToSquared(t0) > 1e-12) S.hand.quaternion.premultiply(new THREE.Quaternion().setFromUnitVectors(t0, t2));
    }
    S.hand.updateMatrixWorld(true);
    // fingers keep their shape relative to the hand: the recorded segments turn with the limited hand
    const corr = S.hand.getWorldQuaternion(new THREE.Quaternion()).multiply(handBefore.invert());
    // fingers: pose points are already in avatar world axes; aim each bone along its segment
    for (const chain of S.fingers) {
      for (const [fb, a] of chain) {
        // express the target in the parent's hinge frame, limit flexion / side, aim at the limited direction
        const { ax, n, side, lim } = fb.userData.hinge, qp = fb.parent.getWorldQuaternion(new THREE.Quaternion());
        const t = v3(points[a + 1]).sub(v3(points[a])).applyQuaternion(corr).normalize().applyQuaternion(qp.clone().invert());
        const [fl, sd] = limitJoint(Math.atan2(t.dot(n), t.dot(ax)), Math.asin(Math.min(1, Math.max(-1, t.dot(side)))), lim);
        const cs = Math.cos(sd);
        aim(fb, ax.clone().multiplyScalar(cs * Math.cos(fl)).addScaledVector(n, cs * Math.sin(fl)).addScaledVector(side, Math.sin(sd)).applyQuaternion(qp));
      }
    }
    // the limited hand can still dig into the body: measure palm and middle fingertip, lift the wrist by the depth and pose again
    if (tries < 4) {
      let need = 0;
      for (const b of [S.fingers[2][0][0], S.fingers[2][2][0]]) {
        const q = b.getWorldPosition(new THREE.Vector3()).toArray();
        need = Math.max(need, pushFront(q, TIP_GAP)[2] - q[2]);
      }
      if (need > 0.003) return poseSide(S, hp, (extra || 0) + need, tries + 1, Math.min(1, Math.max(0, (need - 0.005) / 0.03)));
    }
  };
  for (const S of Object.values(sides)) S.hand.userData.restWorld = S.hand.getWorldQuaternion(new THREE.Quaternion());

  const snapshot = () => all.map((b) => b.quaternion.clone());
  const setPose = (frame, lone) => {
    const p = frame ? framePose(frame, lone) : { R: null, L: null };
    poseSide(sides.R, p.R);
    poseSide(sides.L, p.L);
  };
  const blendFrom = (prev, w) => { if (w < 1) all.forEach((b, i) => b.quaternion.slerpQuaternions(prev[i], b.quaternion.clone(), w)); };

  // timed animation that resolves when done or cancelled
  let cancel = null, playToken = 0;
  const animate = (dur, step) => new Promise((resolve) => {
    const t0 = performance.now();
    let id = 0;
    const done = () => { cancelAnimationFrame(id); cancel = null; resolve(); };
    cancel = done;
    const tick = () => {
      if (disposed) return done();
      const t = (performance.now() - t0) / 1000;
      step(Math.min(t, dur));
      render();
      if (t >= dur) done(); else id = requestAnimationFrame(tick);
    };
    id = requestAnimationFrame(tick);
  });

  const avatar = {
    applyFrame(frame) {
      setPose(frame || null);
      requestRender();
    },
    async play(items, { speed = 1, onWord, onItem } = {}) {
      avatar.stop(false);
      const token = ++playToken;
      const live = () => token === playToken && !disposed;
      const sp = speed > 0 ? speed : 1;
      for (const it of items || []) {
        if (!live()) return;
        let prev = snapshot();
        onItem?.(it);
        if (it.word != null) {
          onWord?.(it.word);
          await animate(WORD, (t) => { setPose(null); blendFrom(prev, t / BLEND); });
          continue;
        }
        const frames = it.frames || [];
        if (!frames.length) continue;
        const lone = loneLeft(frames);
        sides.R.smooth = sides.L.smooth = null;
        await animate(BLEND, (t) => { setPose(frames[0], lone); blendFrom(prev, t / BLEND); });
        if (!live()) return;
        const fps = (it.fps ?? FPS) * sp;
        await animate(frames.length / fps, (t) => setPose(frames[Math.min(frames.length - 1, Math.floor(t * fps))], lone));
      }
      if (!live()) return;
      await animate(HOLD, () => {});
      if (!live()) return;
      const prev = snapshot();
      await animate(BLEND, (t) => { setPose(null); blendFrom(prev, t / BLEND); });
    },
    stop(toRest = true) {
      playToken++;
      cancel?.();
      if (toRest) avatar.applyFrame(null);
    },
    dispose() {
      avatar.stop(false);
      disposed = true;
      cancelAnimationFrame(frameReq);
      ro.disconnect();
      renderer.dispose();
      model.traverse((o) => { o.geometry?.dispose(); [].concat(o.material || []).forEach((m) => m.dispose()); });
      renderer.domElement.remove();
    },
  };
  avatar.applyFrame(null);
  return avatar;
}
