import { DatabaseSync } from 'node:sqlite';

export function isValidFrames(frames, frameLen) {
  if (!Array.isArray(frames) || frames.length < 5 || frames.length > 120) return false;
  const ok = [].concat(frameLen ?? frames[0]?.length), len = frames[0]?.length; // frameLen: one length or a list of allowed ones
  if (!(len > 0) || !ok.includes(len)) return false;
  return frames.every((f) => Array.isArray(f) && f.length === len && f.every((v) => typeof v === 'number' && Number.isFinite(v)));
}

const SCHEMA = `
CREATE TABLE IF NOT EXISTS signs(id INTEGER PRIMARY KEY, gloss TEXT UNIQUE NOT NULL, kk TEXT NOT NULL, ru TEXT NOT NULL, created_at TEXT DEFAULT CURRENT_TIMESTAMP);
CREATE TABLE IF NOT EXISTS sign_samples(id INTEGER PRIMARY KEY, sign_id INTEGER NOT NULL REFERENCES signs(id) ON DELETE CASCADE, frames TEXT NOT NULL, source TEXT NOT NULL CHECK(source IN ('camera','video')), created_at TEXT DEFAULT CURRENT_TIMESTAMP);
CREATE TABLE IF NOT EXISTS events(id INTEGER PRIMARY KEY, session_id TEXT NOT NULL, type TEXT NOT NULL CHECK(type IN ('session_start','sign_recognized','sentence_built','captions_started')), meta TEXT, created_at TEXT DEFAULT CURRENT_TIMESTAMP);
`;

export function openDb(path) {
  const d = new DatabaseSync(path);
  d.exec('PRAGMA foreign_keys=ON');
  d.exec(SCHEMA);

  const q = (sql) => d.prepare(sql);
  const insSign = q('INSERT INTO signs(gloss,kk,ru) VALUES(?,?,?)');
  const insSample = q('INSERT INTO sign_samples(sign_id,frames,source) VALUES(?,?,?)');
  const insEvent = q('INSERT INTO events(session_id,type,meta) VALUES(?,?,?)');

  const tx = (fn) => {
    d.exec('BEGIN');
    try { const r = fn(); d.exec('COMMIT'); return r; } catch (e) { d.exec('ROLLBACK'); throw e; }
  };
  const checkFrames = (frames, frameLen) => {
    if (!isValidFrames(frames, frameLen)) throw new Error('invalid frames');
  };

  const listSigns = () => {
    const bySign = new Map();
    for (const r of q('SELECT id, sign_id, frames, source FROM sign_samples ORDER BY id').all()) {
      if (!bySign.has(r.sign_id)) bySign.set(r.sign_id, []);
      bySign.get(r.sign_id).push({ id: r.id, frames: JSON.parse(r.frames), source: r.source });
    }
    return q('SELECT id, gloss, kk, ru FROM signs ORDER BY id').all()
      .map((s) => ({ id: s.id, gloss: s.gloss, kk: s.kk, ru: s.ru, samples: bySign.get(s.id) ?? [] }));
  };

  const createSign = ({ gloss, kk, ru }) => {
    try {
      return { id: Number(insSign.run(gloss, kk, ru).lastInsertRowid) };
    } catch (e) {
      if (/UNIQUE/.test(e.message)) throw new Error('duplicate gloss');
      throw e;
    }
  };

  const addSample = (signId, { frames, source }) => {
    checkFrames(frames);
    return { id: Number(insSample.run(signId, JSON.stringify(frames), source).lastInsertRowid) };
  };

  // Validate the whole file first so nothing is touched on bad input.
  const checkData = (data, frameLen) => {
    if (!data || !Array.isArray(data.signs)) throw new Error('invalid dictionary');
    for (const s of data.signs) {
      if (!s || !s.gloss || typeof s.kk !== 'string' || typeof s.ru !== 'string') throw new Error('invalid sign');
      for (const sm of s.samples ?? []) checkFrames(sm.frames, frameLen);
    }
  };

  const merge = (data) => {
    let signs = 0, samples = 0;
    for (const s of data.signs) {
      let row = q('SELECT id FROM signs WHERE gloss=?').get(s.gloss);
      if (!row) { row = { id: createSign(s).id }; signs++; }
      for (const sm of s.samples ?? []) {
        const json = JSON.stringify(sm.frames);
        if (q('SELECT 1 FROM sign_samples WHERE sign_id=? AND frames=?').get(row.id, json)) continue;
        insSample.run(row.id, json, sm.source);
        samples++;
      }
    }
    return { signs, samples };
  };

  return {
    listSigns,
    createSign,
    updateSign: (id, { gloss, kk, ru }) => q('UPDATE signs SET gloss=?, kk=?, ru=? WHERE id=?').run(gloss, kk, ru, id).changes > 0,
    deleteSign: (id) => q('DELETE FROM signs WHERE id=?').run(id).changes > 0,
    addSample,
    deleteSample: (id) => q('DELETE FROM sign_samples WHERE id=?').run(id).changes > 0,
    addEvent: ({ sessionId, type, meta }) => { insEvent.run(sessionId, type, meta == null ? null : JSON.stringify(meta)); },
    stats() {
      const team = new Set(q('SELECT session_id, meta FROM events WHERE type=?').all('session_start')
        .filter((r) => r.meta && JSON.parse(r.meta)?.team === true).map((r) => r.session_id));
      const days = new Map();
      const empty = () => ({ sessions: new Set(), active: new Set(), signs: 0, sentences: 0, captions: 0 });
      const totals = empty();
      for (const e of q("SELECT session_id, type, date(created_at,'localtime') AS day FROM events ORDER BY id").all()) {
        if (team.has(e.session_id)) continue;
        if (!days.has(e.day)) days.set(e.day, empty());
        for (const b of [days.get(e.day), totals]) {
          if (e.type === 'session_start') b.sessions.add(e.session_id);
          else if (e.type === 'sign_recognized') { b.active.add(e.session_id); b.signs++; }
          else if (e.type === 'sentence_built') b.sentences++;
          else b.captions++;
        }
      }
      const out = (b) => ({ sessions: b.sessions.size, active: b.active.size, signs: b.signs, sentences: b.sentences, captions: b.captions });
      return { days: [...days].sort(([a], [b]) => (a < b ? -1 : 1)).map(([day, b]) => ({ day, ...out(b) })), totals: out(totals) };
    },
    exportAll: () => ({ version: 1, signs: listSigns() }),
    importAll(data, frameLen) {
      checkData(data, frameLen);
      return tx(() => merge(data));
    },
    replaceDictionary(data, frameLen) {
      checkData(data, frameLen);
      return tx(() => { d.exec('DELETE FROM sign_samples; DELETE FROM signs'); return merge(data); });
    },
  };
}
