const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { geminiModels } = require('../electron/models-catalog');
const { Store } = require('../electron/store');
const { Runner } = require('../electron/runner');

test('Gemini CLI menu: newest of each family and recent models, text models only', () => {
  const now = Date.parse('2026-12-04');
  const google = [
    { id: 'gemini-3.1-pro-preview', name: 'Gemini 3.1 Pro Preview', release: '2026-10-01' },
    { id: 'gemini-3-pro', name: 'Gemini 3 Pro', release: '2026-03-01' },
    { id: 'gemini-3-flash-preview', name: 'Gemini 3 Flash', release: '2026-09-01' },
    { id: 'gemini-2.5-flash-preview-tts', name: 'Gemini TTS', release: '2026-11-01' },
    { id: 'gemini-embedding-001', name: 'Embedding', release: '2026-11-01' },
    { id: 'gemini-2.0-flash-001', name: 'Dated', release: '2026-11-01' },
    { id: 'gemini-1.5-pro', name: 'Old', release: '2024-01-01' }
  ];
  assert.deepEqual(geminiModels({ google }, now).map(m => m.id), ['gemini-3.1-pro-preview', 'gemini-3-flash-preview']);
});

test('a removed model family leaves the menu list; its connection and models stay; Show brings all back', () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'orin-hide-'));
  try {
    const store = new Store(path.join(root, 'data.json'));
    const runner = new Runner({ store, secrets: {}, mcp: {}, send() {} });
    const models = runner.models('gemini').map(m => m.id);
    assert.deepEqual(runner.hideFamily('gemini'), ['gemini']);
    assert.deepEqual(runner.hideFamily('codex'), ['gemini', 'codex']);
    assert.deepEqual(runner.models('gemini').map(m => m.id), models, 'the family keeps its models for its conversations');
    assert.ok(runner.connections().some(c => c.id === 'gemini'), 'the connection stays');
    assert.deepEqual(runner.hideFamily('codex', false), ['gemini']);
    assert.throws(() => runner.hideFamily('no-such-connection'), /removed/);
    assert.deepEqual(runner.hideFamily(null, false), []);
  } finally { fs.rmSync(root, { recursive: true, force: true }); }
});
