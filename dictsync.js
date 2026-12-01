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

export function loadDictionary(db, file, frameLen) {
  if (!fs.existsSync(file)) return null;
  try {
    return db.replaceDictionary(JSON.parse(fs.readFileSync(file, 'utf8')), frameLen);
  } catch (e) {
    throw new Error(`Словарь ${file} повреждён или некорректен: ${e.message}`);
  }
}

export function saveDictionary(db, file) {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  const tmp = `${file}.tmp`;
  fs.writeFileSync(tmp, serializeDictionary(db.exportAll()));
  // OneDrive/antivirus can briefly lock the target on Windows.
  for (let i = 1; ; i++) {
    try { fs.renameSync(tmp, file); return; } catch (e) {
      if (i >= 5 || !['EPERM', 'EBUSY', 'EACCES'].includes(e.code)) throw e;
      Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 100);
    }
  }
}
