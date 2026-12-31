const test = require('node:test');
const assert = require('node:assert/strict');

const item = { tagName: 'li' };
const list = (properties, count) => ({ tagName: 'ol', properties, children: Array(count).fill(item) });

test('ordered list marker width follows the widest number across start values and lengths', async () => {
  const { orderedListMarkerWidth } = await import('../renderer/list-indent.mjs');
  for (const [start, count, width] of [[1, 3, 1], [1, 12, 2], [10, 3, 2], [99, 2, 3], [100, 1, 3], [999, 2, 4], [1000, 1, 4], [999999999, 2, 10], [0, 1, 1]]) {
    assert.equal(orderedListMarkerWidth(list({ start }, count)), width);
  }
});

test('ordered list marker width ignores nested lists and whitespace', async () => {
  const { orderedListMarkerWidth } = await import('../renderer/list-indent.mjs');
  const nested = list({ start: 999 }, 2);
  const outer = { children: [{ type: 'text', value: '\n' }, { ...item, children: [nested] }, item] };
  assert.equal(orderedListMarkerWidth(outer), 1);
  assert.equal(orderedListMarkerWidth(nested), 4);
});

test('ordered list marker width handles omitted starts, reversed lists, and minus signs', async () => {
  const { orderedListMarkerWidth } = await import('../renderer/list-indent.mjs');
  assert.equal(orderedListMarkerWidth(list({}, 10)), 2);
  assert.equal(orderedListMarkerWidth(list({ reversed: true }, 100)), 3);
  assert.equal(orderedListMarkerWidth(list({ start: 1000, reversed: true }, 2)), 4);
  assert.equal(orderedListMarkerWidth(list({ start: 2, reversed: true }, 103)), 4);
  assert.equal(orderedListMarkerWidth(list({ start: -100 }, 102)), 4);
  assert.equal(orderedListMarkerWidth(list({}, 0)), 1);
});
