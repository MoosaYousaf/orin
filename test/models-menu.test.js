const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { Store } = require('../electron/store');
const { Runner } = require('../electron/runner');

test('a removed model family leaves the menu list; its connection and models stay; Show brings all back', () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'orin-hide-'));
  try {
    const store = new Store(path.join(root, 'data.json'));
    const runner = new Runner({ store, secrets: {}, mcp: {}, send() {} });
    const models = runner.models('antigravity').map(m => m.id);
    assert.deepEqual(runner.hideFamily('antigravity'), ['antigravity']);
    assert.deepEqual(runner.hideFamily('codex'), ['antigravity', 'codex']);
    assert.deepEqual(runner.models('antigravity').map(m => m.id), models, 'the family keeps its models for its conversations');
    assert.ok(runner.connections().some(c => c.id === 'antigravity'), 'the connection stays');
    assert.deepEqual(runner.hideFamily('codex', false), ['antigravity']);
    assert.throws(() => runner.hideFamily('no-such-connection'), /removed/);
    assert.deepEqual(runner.hideFamily(null, false), []);
  } finally { fs.rmSync(root, { recursive: true, force: true }); }
});

test('a saved NEW flag expires: the menu computes it again from the catalog on every read', () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'orin-new-'));
  try {
    const store = new Store(path.join(root, 'data.json'));
    const releases = { 'gpt-6.3-astra': '2026-12-11', 'gpt-6-astra': '2026-09-04' };
    let fresh = new Set(['gpt-6.3-astra']);
    const catalog = { isNew: id => fresh.has(id), release: id => releases[id] || '', find: () => null, tier: () => null, price: () => null };
    const runner = new Runner({ store, secrets: {}, mcp: {}, send() {}, catalog });
    store.data.modelCache.codex = { at: Date.now(), models: [{ id: 'gpt-6-astra', label: 'GPT-6-Astra', isNew: true }, { id: 'gpt-6.3-astra', label: 'GPT-6.3-Astra' }] };
    const read = () => runner.models('codex').filter(m => m.id).map(m => [m.id, !!m.isNew, !!m.older]);
    assert.deepEqual(read(), [['gpt-6.3-astra', true, false], ['gpt-6-astra', false, true]]);
    fresh = new Set();
    assert.deepEqual(read(), [['gpt-6.3-astra', false, false], ['gpt-6-astra', false, true]]);
  } finally { fs.rmSync(root, { recursive: true, force: true }); }
});

test('the New tag of a model leaves 3 days after the user first loads the list with it', t => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'orin-new-for-'));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const store = new Store(path.join(root, 'data.json')), day = 24 * 60 * 60 * 1000;
  let now = Date.parse('2026-12-01T10:00:00Z'), released = true;
  t.mock.method(Date, 'now', () => now);
  const catalog = { isNew: () => released, release: () => '', find: () => null, tier: () => null, price: () => null };
  const runner = new Runner({ store, secrets: {}, mcp: {}, send() {}, catalog });
  store.data.modelCache.codex = { at: now, models: [{ id: 'gpt-9', label: 'GPT-9' }] };
  const isNew = options => !!runner.models('codex', options).find(m => m.id === 'gpt-9').isNew;
  assert.equal(isNew(), true);
  assert.deepEqual(store.data.newModels, {}, 'a read in the background does not start the 3 days');
  now += 5 * day;
  assert.equal(isNew({ shown: true }), true);
  now += 3 * day - 1;
  released = false;
  assert.equal(isNew({ shown: true }), true, 'the full 3 days, also past the release window');
  now += 1;
  released = true;
  assert.equal(isNew({ shown: true }), false);
  assert.equal(isNew({ shown: true }), false, 'the tag does not come back');
});

test('the Claude Code menu comes from the current catalog, not a list saved by an older Orchestaff', () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'orin-claude-menu-'));
  try {
    const store = new Store(path.join(root, 'data.json'));
    const list = [{ id: 'claude-opus-5-5', label: 'Opus 5.5' }, { id: 'claude-opus-5', label: 'Opus 5' }, { id: 'claude-sonnet-5-5', label: 'Sonnet 5.5' }];
    const catalog = { isNew: () => false, release: () => '', find: () => null, tier: () => null, price: () => null, claudeModels: () => list };
    const runner = new Runner({ store, secrets: {}, mcp: {}, send() {}, catalog });
    store.data.modelCache['claude-code'] = { at: Date.now(), models: [{ id: 'claude-opus-5-5', label: 'Opus 5.5' }, { id: 'claude-sonnet-5-5', label: 'Sonnet 5.5' }] };
    assert.deepEqual(runner.models('claude-code').map(m => [m.id, !!m.older]),
      [['', false], ['claude-opus-5-5', false], ['claude-sonnet-5-5', false], ['claude-opus-5', true]]);
  } finally { fs.rmSync(root, { recursive: true, force: true }); }
});
