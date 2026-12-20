const test = require('node:test');
const assert = require('node:assert/strict');

async function setup(t) {
  const threads = [{ id: 'a', workspaceId: 'one' }, { id: 'b', workspaceId: 'two' }];
  const app = { threads, workspaces: ['one', 'two'].map(id => ({ id, kind: 'code' })) };
  const pending = [];
  global.window = { orin: { invoke(channel, arg) {
    if (channel === 'state') return Promise.resolve(structuredClone(app));
    if (channel === 'thread') return Promise.resolve(threads.find(item => item.id === arg));
    assert.equal(channel, 'thread:new');
    return new Promise(resolve => pending.push({ workspace: arg, finish(id) {
      const item = { id, workspaceId: arg, provisional: true };
      threads.push(item);
      resolve(item);
    } }));
  } } };
  global.requestAnimationFrame = () => {};
  t.after(() => { delete global.window; delete global.requestAnimationFrame; });
  const store = await import('../renderer/store.js?' + encodeURIComponent(t.name));
  await store.refresh();
  await store.openThread('a');
  return { store, pending, ui: () => store.getState().ui };
}

test('pane routing: out-of-order responses preserve placement, focus, capacity and workspace', async t => {
  const { store, pending, ui } = await setup(t);
  store.setUi({ workspaceId: 'two' });
  const grid = store.setLayout('grid-4');
  assert.deepEqual(pending.map(p => p.workspace), ['one', 'one', 'one']);
  pending[2].finish('e');
  pending[0].finish('c');
  pending[1].finish('d');
  await grid;
  assert.deepEqual(ui().panes, ['a', 'c', 'd', 'e']);
  assert.equal(ui().threadId, 'a');
  await assert.rejects(store.newThread(undefined, { split: true }), /Up to 4/);
  assert.equal(pending.length, 3);
  await store.fillSlot(2, 'b');
  assert.equal(ui().workspaceId, 'two');
  store.closeSlot(2);
  assert.equal(ui().workspaceId, 'one');
  const split = store.newThread(undefined, { split: true });
  assert.equal(pending[3].workspace, 'one');
  pending[3].finish('f');
  await split;
  assert.equal(ui().threadId, 'f');
});

test('pane routing: a late split cannot replace a closed slot or another tab', async t => {
  const { store, pending, ui } = await setup(t);
  const first = store.newThread(undefined, { split: true });
  store.closeSlot(1);
  pending[0].finish('late');
  await first;
  assert.deepEqual(ui().panes, ['a']);
  const grid = store.setLayout('cols-2');
  store.switchView('chat');
  pending[1].finish('other');
  await grid;
  assert.equal(ui().view, 'chat');
  assert.deepEqual(ui().panes, []);
});
