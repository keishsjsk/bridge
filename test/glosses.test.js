import test from 'node:test';
import assert from 'node:assert/strict';
import { buildGlossInput, parseGlossReply, fallbackGlosses, makeGlossMapper } from '../glosses.js';

const signs = [{ gloss: 'мен', kk: 'мен', ru: '' }];
const env = (o) => JSON.stringify({ result: JSON.stringify(o) });

test('parseGlossReply maps unknown glosses to words', () => {
  const out = parseGlossReply(env({ items: [{ gloss: 'мен' }, { gloss: 'ufo' }, { word: 'дүкен' }, { word: '' }, { gloss: 5 }] }), signs);
  assert.deepEqual(out, [{ gloss: 'мен' }, { word: 'ufo' }, { word: 'дүкен' }]);
  assert.throws(() => parseGlossReply(JSON.stringify({ result: 'not json' }), signs));
});

test('fallbackGlosses', () => {
  const s = [{ gloss: 'мен', kk: 'мен', ru: 'я' }];
  assert.deepEqual(fallbackGlosses('Я иду, МЕН!', s), [{ gloss: 'мен' }, { word: 'иду' }, { gloss: 'мен' }]);
  assert.deepEqual(fallbackGlosses('', s), []);
});

test('makeGlossMapper falls back on error', async () => {
  const map = makeGlossMapper({ run: async () => { throw new Error('x'); } });
  assert.deepEqual(await map('мен дүкен', signs), [{ gloss: 'мен' }, { word: 'дүкен' }]);
});

test('buildGlossInput round-trips', () => {
  assert.deepEqual(JSON.parse(buildGlossInput('a"b', signs)), { text: 'a"b', dictionary: signs });
});

test('makeGlossMapper success path: case-insensitive match, unknown gloss -> word, signs set', async () => {
  const list = [{ gloss: 'Мен', kk: 'мен', ru: 'я' }];
  let seen;
  const run = async (input) => { seen = JSON.parse(input).dictionary; return env({ items: [{ gloss: ' мЕН ' }, { gloss: 'ufo' }, { word: 'дүкен' }] }); };
  assert.deepEqual(await makeGlossMapper({ run })('я дүкен', list), [{ gloss: 'Мен' }, { word: 'ufo' }, { word: 'дүкен' }]);
  assert.deepEqual(seen, list);
  const empty = makeGlossMapper({ run: async () => env({ items: [] }) });
  assert.deepEqual(await empty('я', list), [{ gloss: 'Мен' }]); // empty reply -> fallback
});
