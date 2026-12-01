// three.js avatar player: replays 139-number sign frames on the rigged avatar.glb.
import * as THREE from 'three';
import { GLTFLoader } from 'three/addons/loaders/GLTFLoader.js';
import { framePose, solveTwoBone, palmBasis } from './avatar-pose.js';

const FPS = 30, BLEND = 0.25, HOLD = 0.4, WORD = 1, SMOOTH = 0.5;
const MAX_BEND = THREE.MathUtils.degToRad(110);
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
  scene.background = new THREE.Color(0x0f1720);
  scene.add(new THREE.HemisphereLight(0xffffff, 0x334455, 1.6));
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
  const top = hy + faceWidth * 1.2, bottom = sy - faceWidth * 1.4, mid = (top + bottom) / 2;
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
    const dist = Math.max(((top - bottom) / 2) / tanHalf, halfWidth / (tanHalf * camera.aspect)) * 1.1;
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
  const aim = (b, target, maxFromParentDir) => {
    const pw = b.parent.getWorldQuaternion(_q2);
    const carried = _q.multiplyQuaternions(pw, b.userData.restLocal);
    const cur = _v.copy(b.userData.restDir).applyQuaternion(carried);
    const t = target.clone().normalize();
    if (maxFromParentDir) {
      const ang = t.angleTo(maxFromParentDir);
      if (ang > MAX_BEND) { // rotate parent dir toward target by at most MAX_BEND
        const axis = maxFromParentDir.clone().cross(t).normalize();
        if (axis.lengthSq() > 0) t.copy(maxFromParentDir).applyAxisAngle(axis, MAX_BEND).normalize();
      }
    }
    const delta = new THREE.Quaternion().setFromUnitVectors(cur, t);
    b.quaternion.copy(pw.invert().multiply(delta.multiply(carried)));
    b.updateMatrixWorld(true);
  };
  const worldDir = (b) => _v.copy(b.userData.restDir).applyQuaternion(b.getWorldQuaternion(_q)).clone();

  const resetChain = (S) => { for (const b of [S.upper, S.fore, S.hand, ...S.fingers.flat().map(([fb]) => fb)]) b.quaternion.copy(b.userData.restLocal); };

  const poseSide = (S, hp) => {
    if (!hp) { S.smooth = null; return resetChain(S); }
    // exponential smoothing of wrist + points (reset after the hand was missing)
    const lerp = (a, b) => a.map((v, i) => v + SMOOTH * (b[i] - v));
    S.smooth = S.smooth
      ? { wrist: lerp(S.smooth.wrist, hp.wrist), points: S.smooth.points.map((p, i) => lerp(p, hp.points[i])) }
      : { wrist: hp.wrist.slice(), points: hp.points.map((p) => p.slice()) };
    const { wrist, points } = S.smooth;
    // reset chain to rest so world positions are measured from the rest arm
    resetChain(S);
    S.upper.parent.updateMatrixWorld(true);
    const shoulder = S.upper.getWorldPosition(new THREE.Vector3());
    const target = nose.clone().add(v3(wrist).multiplyScalar(faceWidth));
    const pole = [S.side * 0.6, -1, -0.3]; // down, outward, slightly back
    const { elbow, reach } = solveTwoBone(shoulder.toArray(), target.toArray(), S.upper.userData.restLen, S.fore.userData.restLen, pole);
    aim(S.upper, v3(elbow).sub(shoulder));
    aim(S.fore, v3(reach).sub(v3(elbow)));
    // hand orientation from the palm basis; the left hand's basis is mirrored
    const pb = palmBasis(points);
    const y = v3(pb.y), n = v3(pb.z).multiplyScalar(S.sign);
    const B = new THREE.Matrix4().makeBasis(y.clone().cross(n), y, n);
    const delta = new THREE.Quaternion().setFromRotationMatrix(B.multiply(_m.copy(S.rest0).transpose()));
    const pw = S.hand.parent.getWorldQuaternion(new THREE.Quaternion());
    S.hand.quaternion.copy(pw.invert().multiply(delta.multiply(S.hand.userData.restWorld)));
    S.hand.updateMatrixWorld(true);
    // fingers: pose points are already in avatar world axes; aim each bone along its segment
    for (const chain of S.fingers) {
      let parentDir = worldDir(S.hand);
      for (const [fb, a] of chain) {
        aim(fb, v3(points[a + 1]).sub(v3(points[a])), parentDir);
        parentDir = worldDir(fb);
      }
    }
  };
  for (const S of Object.values(sides)) S.hand.userData.restWorld = S.hand.getWorldQuaternion(new THREE.Quaternion());

  const snapshot = () => all.map((b) => b.quaternion.clone());
  const setPose = (frame) => {
    const p = frame ? framePose(frame) : { R: null, L: null };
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
        sides.R.smooth = sides.L.smooth = null;
        await animate(BLEND, (t) => { setPose(frames[0]); blendFrom(prev, t / BLEND); });
        if (!live()) return;
        const fps = (it.fps ?? FPS) * sp;
        await animate(frames.length / fps, (t) => setPose(frames[Math.min(frames.length - 1, Math.floor(t * fps))]));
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
