const test = require('node:test');
const assert = require('node:assert/strict');
const { searchThreads } = require('../electron/search');

test('sidebar search returns a bounded excerpt and the matching message id', () => {
  const threads = [
    { id: 'one', messages: [{ id: 'm1', parts: [{ type: 'text', text: 'A '.repeat(80) + 'Config moved to orin.json after release.' }] }, { id: 'm2', parts: [{ type: 'text', text: 'Config moved again' }] }] },
    { id: 'two', messages: [{ id: 'm3', parts: [{ type: 'thinking', text: 'Review the config moved case.' }] }] }
  ];
  const hits = searchThreads(threads, 'CONFIG MOVED');
  assert.deepEqual(hits.map(hit => [hit.id, hit.messageId]), [['one', 'm1'], ['two', 'm3']]);
  assert.match(hits[0].snippet, /^…/);
  assert.match(hits[0].snippet, /Config moved/);
  assert.ok(hits[0].snippet.length < 120);
  assert.deepEqual(searchThreads(threads, '   '), []);
});
