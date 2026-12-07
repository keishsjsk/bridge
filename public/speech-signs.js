// «Речь → жесты»: spoken/typed phrase -> glosses (server) -> dictionary medoids -> 3D avatar.
import { api, getSigns, reloadSigns } from './app.js';
import { medoidSample } from './avatar-pose.js';
const $ = id => document.getElementById(id);
const SR = window.SpeechRecognition || window.webkitSpeechRecognition;
const status = t => { $('ssStatus').textContent = t; };
const addStatus = t => status($('ssStatus').textContent ? $('ssStatus').textContent + ' · ' + t : t); // keep «Нет в словаре»

let avatar = null, avatarP = null, last = null, seq = 0;
// Dynamic import: if three.js can't load, only the 3D part fails; text -> glosses and the caption keep working.
const getAvatar = () => avatarP ??= import('./avatar.js').then(m => m.createAvatar($('ssStage'))).then(a => (avatar = a), e => {
  avatarP = null;
  throw new Error(String(e?.message || e).startsWith('Не удалось загрузить 3D') ? e.message : 'Не удалось загрузить 3D-персонажа: ' + (e?.message || e));
});

const cache = new Map(); // sign id -> { key: joined sample ids, m: medoid sample }
function medoidOf(s) {
  if (!s.samples.length) return null;
  const key = s.samples.map(x => x.id).join(); // ids, not count: delete+add keeps the count
  const c = cache.get(s.id);
  if (c?.key === key) return c.m;
  const m = medoidSample(s.samples);
  cache.set(s.id, { key, m });
  return m;
}

const sleep = ms => new Promise(r => setTimeout(r, ms));
async function play(items) {
  const my = ++seq;
  let a = null;
  try { a = await getAvatar(); } catch (e) { if (my === seq) addStatus(e.message); }
  if (my !== seq) return;
  $('ssCaption').textContent = '';
  if (a) await a.play(items, { speed: +$('ssSpeed').value, onItem: it => { $('ssCaption').textContent = it.kk ?? it.word; } }).catch(e => { if (my === seq) addStatus(e.message); });
  else for (const it of items) { if (my !== seq) return; $('ssCaption').textContent = it.kk ?? it.word; await sleep(1000 / +$('ssSpeed').value); }
  if (my === seq) $('ssCaption').textContent = '';
}

async function show() {
  const text = $('ssText').value.trim();
  if (!text) return;
  const my = ++seq;
  avatar?.stop();
  const signs = getSigns();
  if (!signs.length) return status('Словарь пуст — сначала запишите жесты');
  status('Перевожу…');
  let items;
  try { ({ items } = await api('POST', '/glosses', { text })); } catch (e) { if (my === seq) status('Не удалось перевести: ' + e.message); return; }
  if (my !== seq) return; // superseded: the newer request owns the status
  const byGloss = new Map(signs.map(s => [s.gloss, s]));
  last = items.map(it => {
    const s = it.gloss != null && byGloss.get(it.gloss);
    if (!s) return { word: it.word ?? it.gloss };
    const m = medoidOf(s);
    return m ? { gloss: s.gloss, kk: s.kk, frames: m.frames, fps: m.source === 'video' ? 15 : 30 } : { word: s.kk };
  });
  const miss = last.filter(it => it.frames == null).map(it => it.word);
  status(miss.length ? 'Нет в словаре: ' + miss.join(', ') : '');
  play(last);
}

$('ssShow').onclick = show;
$('ssText').onkeydown = e => { if (e.key === 'Enter') show(); };
$('ssRepeat').onclick = () => { if (last) play(last); };
$('ssSpeed').oninput = () => { $('ssSpeedVal').textContent = $('ssSpeed').value; };

// ---------- mic ----------
let sr = null, listening = false;
function setMic(on) {
  listening = on;
  $('ssMic').querySelector('.micTxt').textContent = on ? '⏹ Стоп' : 'Говорить';
  $('ssMic').setAttribute('aria-label', on ? 'Остановить' : 'Говорить');
  $('ssMic').setAttribute('aria-pressed', on);
  $('ssMic').classList.toggle('on', on);
}
const stopMic = () => { if (listening) { setMic(false); sr.stop(); } };
if (!SR) {
  $('ssMic').disabled = true;
  status('Этот браузер не умеет распознавать речь — откройте страницу в Chrome (фразу можно набрать).');
} else {
  $('ssMic').onclick = () => {
    if (listening) return stopMic();
    sr = new SR(); sr.lang = $('ssLang').value; sr.continuous = true; sr.interimResults = true;
    sr.onresult = e => {
      let interim = '';
      for (let i = e.resultIndex; i < e.results.length; i++) {
        const t = e.results[i][0].transcript.trim();
        if (!e.results[i].isFinal) interim += t + ' ';
        else if (t) { $('ssText').value = t; show(); }
      }
      if (interim) status('Слушаю: ' + interim.trim());
    };
    sr.onerror = e => {
      if (e.error === 'no-speech' || e.error === 'aborted') return;
      setMic(false); status('Ошибка микрофона: ' + (e.error === 'network' ? 'нет связи с сервисом распознавания (нужен интернет)' : e.error));
    };
    sr.onend = () => { if (listening) sr.start(); };
    sr.start(); setMic(true); status('Слушаю…');
  };
  $('ssLang').onchange = stopMic;
}

// ---------- tab ----------
document.querySelectorAll('.tab').forEach(t => t.addEventListener('click', () => {
  if (t.dataset.tab !== 'speechSigns') { stopMic(); seq++; avatar?.stop(); $('ssCaption').textContent = ''; status(''); return; }
  reloadSigns().then(() => { if (!getSigns().length) status('Словарь пуст — сначала запишите жесты'); });
  getAvatar().catch(e => status(e.message));
}));

// mobile mode switch (desktop hides it; .write only matters under 600px)
const setMode = m => { $('speechSigns').classList.toggle('write', m === 'write'); document.querySelectorAll('.ssMode button').forEach(b => b.setAttribute('aria-checked', b.dataset.mode === m)); try { localStorage.ssMode = m; } catch {} };
document.querySelectorAll('.ssMode button').forEach(b => b.onclick = () => { setMode(b.dataset.mode); if (b.dataset.mode === 'write') stopMic(); });
try { if (localStorage.ssMode === 'write') setMode('write'); } catch {}
