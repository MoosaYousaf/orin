const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { Prompts, parsePack } = require('../electron/prompts');

test('prompt library: lists toggle and persist; packs import once; a removed community prompt loses its like', () => {
  const file = path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'orin-prompts-')), 'orin-prompts.json');
  const one = new Prompts(file);
  one.toggle('saved', 'Review my diff');
  one.add('saved', 'Review my diff');
  one.toggle('favorites', 'Explain this');
  one.import(JSON.stringify(['Pack A', 'Pack A', 'Pack B']));
  one.toggle('liked', 'Pack A');
  const two = new Prompts(file);
  assert.deepEqual(two.get().saved, ['Review my diff']);
  assert.deepEqual(two.get().community, ['Pack A', 'Pack B']);
  two.removeCommunity('Pack A');
  assert.deepEqual(two.get().liked, []);
  two.toggle('favorites', 'Explain this');
  assert.deepEqual(new Prompts(file).get().favorites, []);
  assert.throws(() => two.toggle('secrets', 'x'), /Unknown prompt list/);
  assert.throws(() => two.toggle('saved', '   '), /Save a prompt/);
  assert.equal(fs.statSync(file).mode & 0o777, 0o600);
});

test('prompt library: a pack must be a JSON array of 1-100 nonempty prompts', () => {
  for (const bad of ['', 'nope', '{}', '[]', '[""]', '[1]', JSON.stringify(Array(101).fill('x'))]) assert.throws(() => parsePack(bad), /JSON array/);
  assert.deepEqual(parsePack('["a","a"]'), ['a']);
});

test('prompt blanks: names in order of first use; a value fills every use; unknown blanks stay', async () => {
  const { blanks, fill } = await import('../renderer/blanks.mjs');
  assert.deepEqual(blanks('Fix {{bug}} in {{ file }} then retest {{bug}}'), ['bug', 'file']);
  assert.equal(fill('Fix {{bug}} in {{ file }}; {{bug}} again; {{other}}', { bug: 'B1', file: 'a.js' }), 'Fix B1 in a.js; B1 again; {{other}}');
  assert.equal(fill('{{constructor}}', {}), '{{constructor}}');
});
