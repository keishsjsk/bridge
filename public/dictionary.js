import { api, logEvent, onFrame, reloadSigns, getSigns, visionReady, detect, setBusy, drawSkeleton } from './app.js';
import { frameFeatures } from './recognize.js';
const $ = id => document.getElementById(id);
const MIN = 5, MAX = 120;
const say = (t, err) => { $('dStatus').textContent = t; $('dStatus').style.color = err ? '#b3261e' : ''; };
const el = (tag, text, props) => { const e = document.createElement(tag); if (text != null) e.textContent = text; return Object.assign(e, props); };

let signs = [], editId = null;
async function refresh() {
  const err = await reloadSigns(); // one 5 MB fetch shared with app.js
  if (err) return say('Не удалось загрузить словарь: ' + err, true);
  signs = getSigns();
  const keep = $('recSign').value;
  $('recSign').replaceChildren(...signs.map(s => el('option', s.kk, { value: s.id })));
  if (signs.some(s => String(s.id) === keep)) $('recSign').value = keep;
  const ul = $('signList'); ul.replaceChildren();
  if (!signs.length) ul.append(el('li', 'Словарь пуст'));
  for (const s of signs) {
    const li = el('li'); li.style.cssText = 'flex-wrap:wrap;gap:6px';
    li.append(el('span', `${s.kk}${s.ru ? ' · ' + s.ru : ''} (записей: ${s.samples.length})`));
    const b = el('span'); b.className = 'row'; b.style.margin = 0;
    b.append(el('button', 'Изменить', { onclick: () => startEdit(s) }), el('button', 'Удалить жест', { onclick: () => delSign(s) }));
    li.append(b);
    const sl = el('div'); sl.style.cssText = 'width:100%;display:flex;gap:6px;flex-wrap:wrap;align-items:center';
    s.samples.forEach((m, i) => sl.append(
      el('span', `#${i + 1} (${m.frames.length} кадр., ${m.source === 'video' ? 'видео' : 'камера'})`),
      el('button', '▶', { title: 'Показать запись', onclick: () => replay(s, m.frames, m.source === 'video' ? 15 : 30) }),
      el('button', 'Удалить', { onclick: () => delSample(m) })));
    li.append(sl); ul.append(li);
  }
}
const run = async f => { try { await f(); } catch (e) { say(/duplicate gloss/.test(e.message) ? 'Такое слово уже есть в словаре' : 'Ошибка: ' + e.message, true); } };

// ---- sign form ----
function startEdit(s) {
  editId = s.id; $('fKk').value = s.kk;
  $('fSave').textContent = 'Сохранить'; $('fCancel').classList.remove('hidden');
}
function endEdit() { editId = null; $('signForm').reset(); $('fSave').textContent = 'Добавить жест'; $('fCancel').classList.add('hidden'); }
$('fCancel').onclick = endEdit;
$('signForm').onsubmit = e => { e.preventDefault(); run(async () => {
  const kk = $('fKk').value.trim(), body = { gloss: kk, kk }; // the word is the sign's name
  const r = await (editId ? api('PUT', '/signs/' + editId, body) : api('POST', '/signs', body));
  const created = !editId && r?.id;
  endEdit(); await refresh();
  if (created) { $('recSign').value = r.id; say(`«${kk}» добавлено — теперь нажмите «Записать»`); } else say('Сохранено');
}); };
const delSign = s => run(async () => {
  if (!confirm(`Удалить жест «${s.kk}» и все его записи?`)) return;
  await api('DELETE', '/signs/' + s.id); say('Жест удалён'); await refresh();
});
const delSample = m => run(async () => { await api('DELETE', '/samples/' + m.id); await refresh(); });

// ---- consent (per page load) ----
const gate = () => { const on = $('consent').checked; $('recBtn').disabled = !on; $('vidFiles').disabled = !on; };
$('consent').onchange = gate; gate();

// ---- camera recording ----
// Frames without a face get zero position features, which would erase chin/forehead, so they are skipped.
const NOFACE = 'Лицо не видно в кадре — запишите ещё раз';
const faceCheck = (kept, noFace) => (kept + noFace >= MIN && noFace * 2 > kept + noFace ? NOFACE : kept < MIN ? 'Рука не попала в кадр' : null);
let recording = null, noFace = 0, idle = 0, waited = 0, countdown = null;
$('dCam').onclick = () => $('camBtn').click();
// The preview follows the camera itself, not detection results: with the model still loading (or failed) the camera is still on.
const syncPreview = () => {
  const main = $('video'), pv = $('dPreview');
  if (pv.srcObject !== main.srcObject) { pv.srcObject = main.srcObject; pv.play().catch(() => {}); }
  pv.className = main.className;
  $('dHint').classList.toggle('hidden', !!main.srcObject);
};
$('video').addEventListener('playing', syncPreview);
onFrame((hands, face, poseLm) => {
  const main = $('video');
  syncPreview();
  const ov = $('dOverlay'), g = ov.getContext('2d');
  if (ov.width !== main.videoWidth) { ov.width = main.videoWidth; ov.height = main.videoHeight; }
  ov.className = main.className;
  g.clearRect(0, 0, ov.width, ov.height);
  drawSkeleton(g, hands, face, poseLm);
  if (recording) {
    if (hands.length) { idle = 0; if (face) recording.push(frameFeatures(hands, face, main.videoWidth / main.videoHeight, poseLm)); else noFace++; }
    // Hands lowered after the sign (~0.5 s), the 4 s cap, or ~10 s with no hands at all ends the take.
    else if ((recording.length + noFace >= MIN && ++idle >= 15) || ++waited >= 300) return stopRec();
    if (recording.length >= MAX) stopRec();
  }
});
const recUi = on => { $('recBtn').classList.toggle('on', on); $('recBtn').textContent = on ? '■ Стоп' : '● Записать'; };
const startRec = () => {
  if (recording || countdown) return stopRec(); // second click stops early or cancels the countdown
  if (!$('recSign').value) return say('Сначала добавьте слово слева', true);
  if (!$('video').srcObject) return say('Сначала нажмите «Включить камеру»', true);
  let n = 3; recUi(true); say(`Приготовьтесь… ${n}`);
  countdown = setInterval(() => {
    if (--n > 0) return say(`Приготовьтесь… ${n}`);
    clearInterval(countdown); countdown = null;
    recording = []; noFace = idle = waited = 0; say('Запись! Покажите жест, потом опустите руки');
  }, 1000);
};
function stopRec() {
  if (countdown) { clearInterval(countdown); countdown = null; recUi(false); return say('Запись отменена'); }
  if (!recording) return;
  const frames = recording, id = $('recSign').value; recording = null; recUi(false);
  const bad = faceCheck(frames.length, noFace);
  if (bad) return say(bad, true);
  run(async () => { await api('POST', `/signs/${id}/samples`, { frames, source: 'camera' }); say(`Записано кадров: ${frames.length}`); await refresh(); });
}
$('recBtn').onclick = startRec;

// ---- video import ----
const seekTo = (v, t) => new Promise((ok, no) => {
  const timer = setTimeout(() => no(new Error('видео не читается (таймаут)')), 3000);
  v.onseeked = () => { clearTimeout(timer); ok(); };
  v.onerror = () => { clearTimeout(timer); no(new Error('ошибка декодирования видео')); };
  v.currentTime = t;
});
async function framesFromVideo(file) {
  if (!visionReady()) throw new Error('модель ещё загружается');
  const v = document.createElement('video'); v.muted = true; v.playsInline = true; v.src = URL.createObjectURL(file);
  setBusy(true);
  try {
    await new Promise((ok, no) => { v.onloadeddata = ok; v.onerror = () => no(new Error('не удалось открыть видео')); });
    if (!Number.isFinite(v.duration) || v.duration <= 0) throw new Error('не удалось определить длительность видео');
    const all = [], step = 1 / 15; let skipped = 0;
    for (let t = 0; t < v.duration; t += step) {
      await seekTo(v, t);
      const { hands, faceLm: fl, poseLm } = await detect(v);
      if (!hands.length) continue;
      if (fl) all.push(frameFeatures(hands, fl, v.videoWidth / v.videoHeight, poseLm)); else skipped++;
    }
    const bad = faceCheck(all.length, skipped);
    if (bad) throw new Error(bad);
    const cut = Math.floor(all.length * 0.15), mid = all.slice(cut, all.length - cut);
    if (mid.length < MIN) throw new Error('рука не попала в кадр');
    return mid.length <= MAX ? mid : Array.from({ length: MAX }, (_, i) => mid[Math.round(i * (mid.length - 1) / (MAX - 1))]);
  } finally { setBusy(false); URL.revokeObjectURL(v.src); }
}
$('vidFiles').onchange = async e => {
  const files = [...e.target.files]; e.target.value = '';
  const out = [];
  $('vidFiles').disabled = $('recBtn').disabled = true;
  try { for (const f of files) {
    const gloss = f.name.replace(/\.[^.]+$/, '').trim(), s = signs.find(x => [x.gloss, x.kk].some(k => k.trim().toLowerCase() === gloss.toLowerCase()));
    say(`Обрабатываю ${f.name}…`);
    try {
      if (!s) throw new Error(`нет жеста «${gloss}»`);
      const frames = await framesFromVideo(f);
      await api('POST', `/signs/${s.id}/samples`, { frames, source: 'video' });
      out.push(`${f.name}: готово (${frames.length} кадр.)`);
    } catch (er) { out.push(`${f.name}: ${er.message}`); }
  } } finally { gate(); }
  say(out.join('; '), out.some(o => !o.includes('готово'))); await refresh();
};

// ---- replay: schematic from features (face outline + handshape at the wrist position) ----
const CHAINS = [[0, 1, 2, 3, 4], [0, 5, 6, 7, 8], [0, 9, 10, 11, 12], [0, 13, 14, 15, 16], [0, 17, 18, 19, 20], [5, 9, 13, 17]];
let timer = null;
function drawFrame(c, f) {
  const g = c.getContext('2d'), S = 110, ox = c.width / 2, oy = c.height * 0.4;
  g.clearRect(0, 0, c.width, c.height); g.strokeStyle = '#f2b84b'; g.lineWidth = 2;
  g.beginPath(); g.ellipse(ox, oy + 0.15 * S, 0.5 * S, 0.7 * S, 0, 0, 7); g.stroke();
  for (let h = 0; h < 2; h++) {
    const sl = f.slice(h * 69, h * 69 + 69); // 63 shape values then wrist xyz, index-tip xyz
    if (!sl.some(x => x)) continue;
    const wx = ox + sl[63] * S, wy = oy + sl[64] * S, k = S * 0.6; // palm is ~0.6 face widths
    const P = i => [wx + sl[i * 3] * k, wy + sl[i * 3 + 1] * k];
    g.strokeStyle = h ? '#6fd08c' : '#2f8fef'; g.lineWidth = 3; g.beginPath();
    for (const ch of CHAINS) ch.forEach((i, j) => { const [x, y] = P(i); j ? g.lineTo(x, y) : g.moveTo(x, y); });
    g.stroke();
  }
}
let avatarP = null;
// Lazy: if three.js can't load, only the 3D view fails; the 2D replay keeps working.
const getAvatar = () => avatarP ??= import('./avatar.js').then(m => m.createAvatar($('dStage'))).catch(e => {
  avatarP = null;
  throw new Error(String(e?.message || e).startsWith('Не удалось загрузить 3D') ? e.message : 'Не удалось загрузить 3D-персонажа: ' + (e?.message || e));
});
let rseq = 0;
function replay(s, frames, fps) {
  clearInterval(timer); let i = 0; const my = ++rseq;
  timer = setInterval(() => { if (i >= frames.length) clearInterval(timer); else drawFrame($('replay'), frames[i++]); }, 66);
  getAvatar().then(a => { if (my === rseq) a.play([{ gloss: s.gloss, kk: s.kk, frames, fps }], { speed: 1 }); }).catch(e => say(e.message, true));
}
document.querySelectorAll('.tab').forEach(t => t.addEventListener('click', () => {
  if (t.dataset.tab !== 'dictionary') { rseq++; avatarP?.then(a => a.stop(), () => {}); }
}));

// ---- export / import / team ----
$('expBtn').onclick = () => el('a', null, { href: '/api/export', download: 'signbridge-dictionary.json' }).click();
$('impFile').onchange = e => run(async () => {
  const f = e.target.files[0]; e.target.value = ''; if (!f) return;
  const r = await api('POST', '/import', JSON.parse(await f.text()));
  say('Импортировано: ' + JSON.stringify(r)); await refresh();
});
try { $('team').checked = localStorage.sb_team === '1'; } catch {}
$('team').onchange = () => {
  try { localStorage.sb_team = $('team').checked ? '1' : '0'; } catch {}
  if ($('team').checked) logEvent('session_start', { team: true }); // stats drop any session with a team start
};

refresh();
