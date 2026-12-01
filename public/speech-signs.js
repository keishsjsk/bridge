// «Речь → жесты»: spoken/typed phrase -> glosses (server) -> dictionary medoids -> 3D avatar.
import { api, getSigns, reloadSigns } from './app.js';
import { createAvatar } from './avatar.js';
import { medoidSample } from './avatar-pose.js';
const $ = id => document.getElementById(id);
const SR = window.SpeechRecognition || window.webkitSpeechRecognition;
const status = t => { $('ssStatus').textContent = t; };

let avatar = null, avatarP = null, last = null, seq = 0;
const getAvatar = () => avatarP ??= createAvatar($('ssStage')).then(a => (avatar = a), e => { avatarP = null; throw e; });

const cache = new Map(); // sign id -> { n: sample count, frames }
function framesOf(s) {
  if (!s.samples.length) return null;
  const c = cache.get(s.id);
  if (c?.n === s.samples.length) return c.frames;
  const frames = medoidSample(s.samples);
  cache.set(s.id, { n: s.samples.length, frames });
  return frames;
}

async function play(items) {
  const my = ++seq;
  try {
    const a = await getAvatar();
    if (my !== seq) return;
    $('ssCaption').textContent = '';
    await a.play(items, { speed: +$('ssSpeed').value, onItem: it => { $('ssCaption').textContent = it.kk ?? it.word; } });
  } catch (e) { status(e.message); }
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
  if (my !== seq) return; // a newer request superseded this one
  const byGloss = new Map(signs.map(s => [s.gloss, s]));
  last = items.map(it => {
    const s = it.gloss != null && byGloss.get(it.gloss);
    if (!s) return { word: it.word ?? it.gloss };
    const frames = framesOf(s);
    return frames ? { gloss: s.gloss, kk: s.kk, frames } : { word: s.kk };
  });
  const miss = items.filter(it => it.word != null).map(it => it.word);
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
  $('ssMic').textContent = on ? '⏹ Стоп' : '🎤 Говорить';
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
      setMic(false); status('Ошибка микрофона: ' + e.error);
    };
    sr.onend = () => { if (listening) sr.start(); };
    sr.start(); setMic(true); status('Слушаю…');
  };
  $('ssLang').onchange = stopMic;
}

// ---------- tab ----------
document.querySelectorAll('.tab').forEach(t => t.addEventListener('click', () => {
  if (t.dataset.tab !== 'speechSigns') { stopMic(); seq++; avatar?.stop(); $('ssCaption').textContent = ''; return; }
  reloadSigns().then(() => { if (!getSigns().length) status('Словарь пуст — сначала запишите жесты'); });
  getAvatar().catch(e => status(e.message));
}));
