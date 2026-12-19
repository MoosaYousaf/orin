const test = require('node:test');
const assert = require('node:assert/strict');

test('layouts: every preset has a consistent grid', async () => {
  const { LAYOUTS, ORDER } = await import('../renderer/layouts.mjs');
  assert.deepEqual(Object.keys(LAYOUTS), ORDER);
  for (const [id, l] of Object.entries(LAYOUTS)) {
    assert.equal(l.areas.length, l.rows, id);
    assert.ok(l.areas.every(r => r.length === l.cols), id);
    assert.deepEqual([...new Set(l.areas.flat())].sort(), [...Array(l.slots).keys()], id);
  }
});

test('layouts: grow and shrink follow the tables', async () => {
  const { grow, shrink, LAYOUTS, ORDER } = await import('../renderer/layouts.mjs');
  assert.equal(grow('single'), 'cols-2');
  assert.equal(grow('single', 'rows'), 'rows-2');
  assert.equal(grow('cols-2', 'rows'), 'main-left');
  assert.equal(grow('rows-2'), 'main-top');
  assert.equal(grow('main-top'), 'grid-4');
  assert.equal(grow('grid-4'), null);
  for (const id of ORDER.filter(id => id !== 'single')) {
    assert.equal(LAYOUTS[shrink(id)].slots, LAYOUTS[id].slots - 1, id);
  }
});

test('layouts: place fills an empty slot before it grows', async () => {
  const { place } = await import('../renderer/layouts.mjs');
  assert.deepEqual(place({ layout: 'grid-4', panes: ['a', null, 'b', null], threadId: 'a' }, 'c'), { layout: 'grid-4', panes: ['a', 'c', 'b', null] });
  assert.deepEqual(place({ layout: 'cols-2', panes: ['a', 'b'], threadId: 'a' }, 'c', 'rows'), { layout: 'main-left', panes: ['a', 'b', 'c'] });
  assert.deepEqual(place({ layout: 'cols-2', panes: ['a', 'b'], threadId: 'a' }, 'b'), { layout: 'cols-2', panes: ['a', 'b'] });
  assert.throws(() => place({ layout: 'grid-4', panes: ['a', 'b', 'c', 'd'], threadId: 'a' }, 'e'), /Up to 4 panes fit/);
});

test('layouts: choose keeps the active thread', async () => {
  const { choose } = await import('../renderer/layouts.mjs');
  assert.deepEqual(choose({ layout: 'grid-4', panes: ['a', 'b', 'c', 'd'], threadId: 'd' }, 'cols-2'), { layout: 'cols-2', panes: ['a', 'd'] });
  assert.deepEqual(choose({ layout: 'cols-2', panes: ['a', 'b'], threadId: 'a' }, 'grid-4'), { layout: 'grid-4', panes: ['a', 'b', null, null] });
  assert.deepEqual(choose({ layout: 'cols-2', panes: ['a', null], threadId: 'a' }, 'single'), { layout: 'single', panes: ['a'] });
});

test('layouts: removeSlot shrinks the preset', async () => {
  const { removeSlot } = await import('../renderer/layouts.mjs');
  assert.deepEqual(removeSlot({ layout: 'grid-4', panes: ['a', 'b', 'c', 'd'] }, 1), { layout: 'main-left', panes: ['a', 'c', 'd'] });
  assert.deepEqual(removeSlot({ layout: 'cols-2', panes: ['a', 'b'] }, 0), { layout: 'single', panes: ['b'] });
});

test('layouts: dividers follow the areas', async () => {
  const { dividers } = await import('../renderer/layouts.mjs');
  assert.deepEqual(dividers('single'), []);
  assert.deepEqual(dividers('cols-2'), [{ axis: 'col', index: 0, from: 0, to: 1 }]);
  assert.deepEqual(dividers('main-left'), [{ axis: 'col', index: 0, from: 0, to: 2 }, { axis: 'row', index: 0, from: 1, to: 2 }]);
  assert.deepEqual(dividers('main-top'), [{ axis: 'col', index: 0, from: 1, to: 2 }, { axis: 'row', index: 0, from: 0, to: 2 }]);
  assert.deepEqual(dividers('grid-4'), [{ axis: 'col', index: 0, from: 0, to: 2 }, { axis: 'row', index: 0, from: 0, to: 2 }]);
});

test('layouts: grid style and resize', async () => {
  const { gridStyle, resize } = await import('../renderer/layouts.mjs');
  assert.deepEqual(gridStyle('main-top', [0.5, 0.5], [0.4, 0.6]), {
    gridTemplateColumns: 'minmax(0, 0.5fr) minmax(0, 0.5fr)',
    gridTemplateRows: 'minmax(0, 0.4fr) minmax(0, 0.6fr)',
    gridTemplateAreas: '"s0 s0" "s1 s2"'
  });
  const near = (actual, expected) => actual.forEach((v, i) => assert.ok(Math.abs(v - expected[i]) < 1e-9, `${actual} vs ${expected}`));
  near(resize([0.5, 0.5], 0, 0.2, 0.1), [0.7, 0.3]);
  near(resize([0.5, 0.5], 0, 0.9, 0.1), [0.9, 0.1]);
  near(resize([0.25, 0.25, 0.5], 1, -0.2, 0.1), [0.25, 0.1, 0.65]);
});
