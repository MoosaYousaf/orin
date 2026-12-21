const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const baseline = require('./fixtures/free-v0.9.0.json');
const { presets } = require('../electron/providers/catalog');
const { Store } = require('../electron/store');
const { startExtensions } = require('../electron/extensions');

test('standalone startup needs no grant, account, network or private IPC handlers', t => {
  t.mock.method(globalThis, 'fetch', () => { throw Error('unexpected network request'); });
  const channels = [];
  const host = startExtensions({ ipcMain: { handle: id => channels.push(id) } });
  t.after(host.dispose);
  const access = host.snapshot();
  assert.equal(access.edition, 'community');
  assert.equal(access.plan, 'free');
  assert.deepEqual(access.settingsPages, []);
  assert.deepEqual(channels, []);
  assert.equal(globalThis.fetch.mock.callCount(), 0);
  assert.ok(baseline.channels.every(id => !id.startsWith('extension:')));
});

test('all v0.9.0 provider routes remain in the community catalog', () => {
  for (const [route, ids] of Object.entries(baseline.routes)) {
    for (const id of ids) assert.equal(presets[id]?.route, route, id);
  }
});

test('existing data stays at version 2 and supports branching and comparison without an account', t => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'orin-free-'));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const file = path.join(root, 'orin-data.json');
  const store = new Store(file);
  const workspace = store.addWorkspace(root);
  const thread = store.addThread(workspace.id, { connectionId: 'codex', planner: true, mode: 'ask' });
  store.append(thread.id, { role: 'user', parts: [{ type: 'text', text: 'Plan a change' }] });
  const followup = store.append(thread.id, { role: 'user', parts: [{ type: 'text', text: 'Review it' }] });
  assert.equal(store.fork(thread.id, followup.id).messages.length, 1);
  assert.equal(store.copy(thread.id, 'Compare').messages.length, 2);
  store.flush();
  const restored = new Store(file);
  assert.equal(restored.data.version, 2);
  assert.equal(restored.thread(thread.id).planner, true);
  assert.equal(restored.data.threads.length, 3);
  assert.equal('access' in restored.summary(), false);
});
