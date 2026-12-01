import { api } from './app.js';
const $ = id => document.getElementById(id);
const TOTALS = ['sessions', 'active', 'signs', 'sentences', 'captions'];

async function load() {
  $('statRefresh').disabled = true;
  try {
    const { days, totals } = await api('GET', '/stats');
    for (const k of TOTALS) $('t-' + k).textContent = String(totals[k]);
    const rows = $('statRows'); rows.replaceChildren();
    for (const d of days) {
      const tr = document.createElement('tr');
      for (const v of [d.day, d.sessions, d.active, d.signs, d.sentences, d.captions]) {
        const td = document.createElement('td'); td.textContent = String(v); tr.append(td);
      }
      rows.append(tr);
    }
    $('statTable').classList.toggle('hidden', !days.length);
    $('statEmpty').classList.toggle('hidden', days.length > 0);
    $('statErr').textContent = '';
  } catch (e) {
    $('statErr').textContent = 'Не удалось загрузить статистику: ' + e.message;
  } finally { $('statRefresh').disabled = false; }
}

$('statRefresh').onclick = load;
// The tab button is wired in app.js; refresh every time this tab is opened.
document.querySelector('.tab[data-tab="stats"]').addEventListener('click', load);
