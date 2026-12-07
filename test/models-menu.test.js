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
