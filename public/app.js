import { FACE, frameFeatures, classify, Segmenter } from './recognize.js';
const $ = id => document.getElementById(id);

// ---------- api ----------
// The server rejects POST/PUT/DELETE without a JSON content type (415), so always send it.
export async function api(method, path, body) {
  const r = await fetch('/api' + path, { method, headers: { 'Content-Type': 'application/json' }, body: body === undefined ? undefined : JSON.stringify(body) });
  if (!r.ok) throw new Error((await r.json().catch(() => ({}))).error || 'HTTP ' + r.status);
  return r.status === 204 ? null : r.json();
}
const sessionId = crypto.randomUUID();
export const logEvent = (type, meta) => { api('POST', '/event', { sessionId, type, ...(meta && { meta }) }).catch(() => {}); };
let team = false;
try { team = localStorage.sb_team === '1'; } catch {}
logEvent('session_start', { team });

// ---------- tabs ----------
document.querySelectorAll('.tab').forEach(t => t.onclick = () => {
  document.querySelectorAll('.tab').forEach(x => x.setAttribute('aria-selected', x === t));
  for (const id of ['signs', 'speechSigns', 'dictionary', 'stats']) $(id).classList.toggle('hidden', t.dataset.tab !== id);
});

// ---------- dictionary ----------
let signs = [];
export async function reloadSigns() {
  try { signs = await api('GET', '/signs'); } catch (e) { signs = []; $('dist').textContent = 'Не удалось загрузить словарь: ' + e.message; return; }
  if (!signs.some(s => s.samples.length)) $('dist').textContent = 'Сначала запишите жесты во вкладке «Словарь»';
}
export const getSigns = () => signs;
const label = g => { const s = signs.find(x => x.gloss === g); return s ? (s.ru ? `${s.kk} / ${s.ru}` : s.kk) : g; };

// ---------- phrase ----------
// Default 0.35: DTW cost is RMS per feature in palm-length units; repeats of one sign land near 0.1-0.3, different signs above ~0.5. Task 9 tunes it.
const thr = () => +$('thr').value;
$('thr').oninput = () => $('thrVal').textContent = $('thr').value;
let glosses = [], built = false, pending = false, done = false, seq = 0;
const renderGlosses = () => $('glosses').textContent = glosses.map(label).join(' · ');
const setSpeakable = on => { $('speakRu').disabled = !on; $('speakKk').disabled = !on; };
setSpeakable(false);
function clearSentence() {
  seq++; built = false; done = false;
  $('sentKk').textContent = ''; $('sentRu').textContent = ''; $('sentStatus').textContent = ''; setSpeakable(false);
}
// force: the "Готово" button retries after a failure; the idle path stays guarded by `built`.
async function buildSentence(force) {
  if (!glosses.length || pending || (built && !force)) return;
  built = pending = true;
  const my = seq, gl = [...glosses];
  $('sentStatus').textContent = 'Собираю предложение…';
  try {
    const { kk, ru } = await api('POST', '/sentence', { glosses: gl });
    if (my !== seq) return;
    $('sentKk').textContent = kk; $('sentRu').textContent = ru; $('sentStatus').textContent = '';
    done = true; setSpeakable(true);
    logEvent('sentence_built');
  } catch {
    if (my === seq) $('sentStatus').textContent = 'Не удалось собрать предложение — показаны жесты';
  } finally { pending = false; }
}
$('doneBtn').onclick = () => buildSentence(true);
$('backBtn').onclick = () => { glosses.pop(); renderGlosses(); clearSentence(); };
$('clearBtn').onclick = () => { glosses = []; renderGlosses(); clearSentence(); };
const speak = (text, lang) => {
  if (!text || !window.speechSynthesis) return;
  const u = new SpeechSynthesisUtterance(text); u.lang = lang;
  const v = speechSynthesis.getVoices().find(v => v.lang.toLowerCase().startsWith(lang.slice(0, 2)));
  if (v) u.voice = v;
  speechSynthesis.speak(u);
};
$('speakRu').onclick = () => speak($('sentRu').textContent, 'ru-RU');
$('speakKk').onclick = () => speak($('sentKk').textContent, 'kk-KZ');
const showKz = () => $('speakKk').classList.toggle('hidden', !window.speechSynthesis?.getVoices().some(v => v.lang.toLowerCase().startsWith('kk')));
if (window.speechSynthesis) { showKz(); speechSynthesis.addEventListener('voiceschanged', showKz); }

// ---------- MediaPipe ----------
let HandLandmarker, DrawingUtils, hand = null, face = null, pose = null, drawer;
const video = $('video'), overlay = $('overlay'), ctx = overlay.getContext('2d');
export const getLandmarkers = () => (hand && face ? { hand, face, pose } : null);
// Torso + whole arm (pose landmarks 11-16 shoulders/elbows/wrists, 23/24 hips). Only looked up when a hand is in frame (saves time).
export const detectPose = (landmarker, source, t, hands) => (landmarker && hands.length ? landmarker.detectForVideo(source, t).landmarks[0] ?? null : landmarker ? null : undefined);

(async () => {
  try {
    const mp = await import('/mp/vision_bundle.mjs');
    ({ HandLandmarker, DrawingUtils } = mp);
    const files = await mp.FilesetResolver.forVisionTasks('/mp/wasm');
    const make = async (Cls, path, extra) => {
      const opts = d => ({ baseOptions: { modelAssetPath: path, delegate: d }, runningMode: 'VIDEO', ...extra });
      try { return await Cls.createFromOptions(files, opts('GPU')); } catch { return Cls.createFromOptions(files, opts('CPU')); }
    };
    hand = await make(HandLandmarker, '/mp/hand_landmarker.task', { numHands: 2 });
    face = await make(mp.FaceLandmarker, '/mp/face_landmarker.task', { numFaces: 1 });
    try { pose = await make(mp.PoseLandmarker, '/mp/pose_landmarker.task', { numPoses: 1 }); } catch (e) { console.warn('pose model unavailable, recognising hands + face only', e); }
    drawer = new DrawingUtils(ctx);
    $('camStatus').textContent = 'Модель готова';
  } catch (e) {
    $('camStatus').textContent = 'Не удалось загрузить модель: ' + e.message;
  }
})();

export const toHands = res => {
  const hd = res.handedness ?? res.handednesses ?? [];
  return res.landmarks.map((lm, i) => ({ lm, side: hd[i]?.[0]?.categoryName || 'Right' }));
};

const ARM_LINKS = [[11, 12], [11, 13], [13, 15], [12, 14], [14, 16], [11, 23], [12, 24], [23, 24]].map(([start, end]) => ({ start, end }));
export function drawSkeleton(c, hands, faceLm, poseLm) {
  if (!drawer || drawer.ctx !== c) { drawer = new DrawingUtils(c); drawer.ctx = c; }
  for (const { lm } of hands) {
    drawer.drawConnectors(lm, HandLandmarker.HAND_CONNECTIONS, { color: '#2f8fef', lineWidth: 4 });
    drawer.drawLandmarks(lm, { color: '#ffffff', radius: 3 });
  }
  if (poseLm) {
    drawer.drawConnectors(poseLm, ARM_LINKS, { color: '#7fc4a8', lineWidth: 3 });
    drawer.drawLandmarks([11, 12, 13, 14, 15, 16, 23, 24].map(i => poseLm[i]), { color: '#ffffff', radius: 3 });
  }
  if (faceLm) drawer.drawLandmarks(Object.values(FACE).map(i => faceLm[i]), { color: '#f2b84b', radius: 4 });
}

// ---------- camera loop ----------
const listeners = [];
export const onFrame = fn => { listeners.push(fn); };
let paused = false; // Task 7 sets this while it feeds a video file through the same landmarkers
export const setBusy = b => { paused = b; };
let stream = null, lastTime = -1, looping = false;
async function startCam() {
  stream?.getTracks().forEach(t => t.stop());
  try {
    stream = await navigator.mediaDevices.getUserMedia({ video: { facingMode: $('facing').value, width: 640, height: 480 }, audio: false });
    video.srcObject = stream; await video.play();
    const mirror = $('facing').value === 'user';
    video.classList.toggle('mirror', mirror); overlay.classList.toggle('mirror', mirror);
    $('camBtn').textContent = 'Перезапустить камеру';
    lastTime = -1; seg = new Segmenter();
    if (!looping) { looping = true; requestAnimationFrame(loop); }
  } catch (e) {
    $('camStatus').textContent = 'Нет доступа к камере: ' + e.message;
  }
}
$('camBtn').onclick = startCam;
$('facing').onchange = () => stream && startCam();

function loop() {
  if (!stream?.active) { looping = false; return; }
  try {
    if (hand && face && !paused && video.readyState >= 2 && video.currentTime !== lastTime) {
      lastTime = video.currentTime;
      const t = performance.now();
      const hands = toHands(hand.detectForVideo(video, t));
      const faceLm = face.detectForVideo(video, t).faceLandmarks[0] || null;
      if (overlay.width !== video.videoWidth) { overlay.width = video.videoWidth; overlay.height = video.videoHeight; }
      ctx.clearRect(0, 0, overlay.width, overlay.height);
      const poseLm = detectPose(pose, video, t, hands);
      drawSkeleton(ctx, hands, faceLm, poseLm);
      onSigns(hands, faceLm, poseLm);
      for (const fn of listeners) fn(hands, faceLm, poseLm);
    }
  } catch (e) { console.error(e); }
  requestAnimationFrame(loop);
}

// ---------- recognition ----------
let seg = new Segmenter();
function onSigns(hands, faceLm, poseLm) {
  const segment = seg.push(hands.length ? frameFeatures(hands, faceLm, video.videoWidth / video.videoHeight, poseLm) : null);
  if (segment) {
    const r = classify(segment, signs);
    if (!r) $('dist').textContent = 'Сначала запишите жесты во вкладке «Словарь»';
    else {
      const ok = r.d <= thr();
      $('current').textContent = ok ? label(r.gloss) : '?';
      $('dist').textContent = `ближе всего: «${r.gloss}», расстояние ${r.d.toFixed(2)} (порог ${thr()})`;
      if (ok) { if (done) glosses = []; glosses.push(r.gloss); renderGlosses(); clearSentence(); logEvent('sign_recognized', { gloss: r.gloss }); }
    }
  }
  if (seg.idleFrames >= 30 && glosses.length) buildSentence(); // `built` stops repeats until the phrase changes
}

reloadSigns();
