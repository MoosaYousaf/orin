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

test('removed models leave the menu, the CLI default stays, and Show brings them back', () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'orin-hide-'));
  try {
    const store = new Store(path.join(root, 'data.json'));
    const runner = new Runner({ store, secrets: {}, mcp: {}, send() {} });
    const all = runner.models('claude-code').map(m => m.id);
    const target = all.find(Boolean);
    assert.ok(!runner.hideModel('claude-code', target).some(m => m.id === target));
    assert.ok(runner.models('claude-code').some(m => m.id === ''));
    assert.throws(() => runner.hideModel('claude-code', ''), /CLI default/);
    assert.deepEqual(runner.hideModel('claude-code', null, false).map(m => m.id), all);
    assert.equal(store.data.preferences.hiddenModels['claude-code'], undefined);
  } finally { fs.rmSync(root, { recursive: true, force: true }); }
});
