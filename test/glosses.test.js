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
