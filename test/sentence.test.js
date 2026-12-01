import test from 'node:test';
import assert from 'node:assert/strict';
import { buildInput, parseReply, makeSentence, ARGS } from '../sentence.js';

test('parseReply reads the cli envelope', () => {
  const out = parseReply(JSON.stringify({ type: 'result', result: '{"kk":"Сәлем","ru":"Привет"}' }));
  assert.deepEqual(out, { kk: 'Сәлем', ru: 'Привет' });
});
test('parseReply tolerates a json fence', () => {
  const out = parseReply(JSON.stringify({ result: '```json\n{"kk":"a","ru":"b"}\n```' }));
  assert.deepEqual(out, { kk: 'a', ru: 'b' });
});
test('parseReply throws on missing or empty fields', () => {
  assert.throws(() => parseReply(JSON.stringify({ result: '{"kk":"x"}' })));
  assert.throws(() => parseReply(JSON.stringify({ result: '{"kk":"x","ru":" "}' })));
  assert.throws(() => parseReply('not json'));
});
test('buildInput round-trips', () => {
  const g = ['a"b', 'line\nbreak'];
  assert.deepEqual(JSON.parse(buildInput(g)), { glosses: g });
});
test('makeSentence rejects on timeout', async () => {
  const s = makeSentence({ run: () => new Promise(() => {}), timeoutMs: 50 });
  await assert.rejects(s(['a']), /timeout/);
});
test('makeSentence serializes calls', async () => {
  const log = [];
  const run = async (input) => {
    log.push('start'); await new Promise((r) => setTimeout(r, 30)); log.push('end');
    return JSON.stringify({ result: '{"kk":"k","ru":"r"}' });
  };
  const s = makeSentence({ run });
  await Promise.all([s(['a']), s(['b'])]);
  assert.deepEqual(log, ['start', 'end', 'start', 'end']);
});
test('cli args isolate from user setup', () => {
  assert.ok(ARGS.includes('--disable-slash-commands'));
  assert.equal(ARGS[ARGS.indexOf('--setting-sources') + 1], '');
  assert.ok(!ARGS.includes('--bare'));
});
