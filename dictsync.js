import fs from 'node:fs';
import path from 'node:path';

// One sample per line keeps git diffs readable; ids and timestamps are left out on purpose.
export function serializeDictionary(data) {
  const signs = [...data.signs].sort((a, b) => (a.gloss < b.gloss ? -1 : a.gloss > b.gloss ? 1 : 0)).map((s) => {
    const samples = (s.samples ?? [])
      .map((sm) => JSON.stringify({ source: sm.source, frames: sm.frames }))
      .sort();
    const head = JSON.stringify({ gloss: s.gloss, kk: s.kk, ru: s.ru }).slice(0, -1);
    return `  ${head},"samples":[${samples.length ? '\n    ' + samples.join(',\n    ') + '\n  ' : ''}]}`;
  });
  return `{"version":1,"signs":[${signs.length ? '\n' + signs.join(',\n') + '\n' : ''}]}\n`;
}

// Exact file text this process last loaded or wrote (null = file missing); a different text on disk means someone else changed it.
const known = new Map();
const readText = (file) => (fs.existsSync(file) ? fs.readFileSync(file, 'utf8') : null);

export function loadDictionary(db, file, frameLen) {
  if (!fs.existsSync(file)) { known.set(file, null); return null; }
  try {
    const text = fs.readFileSync(file, 'utf8');
    const r = db.replaceDictionary(JSON.parse(text), frameLen);
    known.set(file, text);
    return r;
  } catch (e) {
    throw new Error(`Словарь ${file} повреждён или некорректен: ${e.message}`);
  }
}

export function saveDictionary(db, file) {
  if (known.has(file) && readText(file) !== known.get(file)) {
    console.error('Словарь изменился на диске (git pull?) — перезапустите сервер, иначе изменения не попадут в файл');
    return;
  }
  fs.mkdirSync(path.dirname(file), { recursive: true });
  const tmp = `${file}.tmp`;
  const text = serializeDictionary(db.exportAll());
  fs.writeFileSync(tmp, text);
  // OneDrive/antivirus can briefly lock the target on Windows.
  for (let i = 1; ; i++) {
    try { fs.renameSync(tmp, file); known.set(file, text); return; } catch (e) {
      if (i >= 5 || !['EPERM', 'EBUSY', 'EACCES'].includes(e.code)) throw e;
      Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 100);
    }
  }
}
