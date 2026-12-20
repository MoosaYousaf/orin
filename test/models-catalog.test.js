const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { ModelCatalog, tierFromCost, claudeModels, shorten, arrangeModels, familyOf, isNew } = require('../electron/models-catalog');
const { validateSettings } = require('../electron/providers/catalog');

const day = 24 * 60 * 60 * 1000, now = Date.parse('2026-11-09T12:00:00Z');
const iso = ms => new Date(ms).toISOString().slice(0, 10);
const raw = { anthropic: { models: {
  'claude-fable-5-2': { id: 'claude-fable-5-2', name: 'Claude Fable 5.2', release_date: iso(now), cost: { input: 8, output: 40 }, limit: { context: 1000000 } },
  'claude-haiku-5-5': { id: 'claude-haiku-5-5', name: 'Claude Haiku 5.5', release_date: iso(now - 33 * day), cost: { input: 0.1, output: 0.5 } },
  'claude-sonnet-5-5': { id: 'claude-sonnet-5-5', name: 'Claude Sonnet 5.5', release_date: iso(now - 42 * day), cost: { input: 2, output: 10 } },
  'claude-3-haiku-20240307': { id: 'claude-3-haiku-20240307', name: 'Claude Haiku 3', release_date: '2024-03-07', cost: { output: 1.25 } },
  'claude-old-4': { id: 'claude-old-4', name: 'Claude Old 4', release_date: iso(now - 400 * day) }
} }, openai: { models: { 'gpt-6-astra': { id: 'gpt-6-astra', name: 'GPT-6 Astra', release_date: '2026-09-04', cost: { output: 50 } } } }, unused: { models: {} } };

test('catalog: short form, strength from price, and the Claude Code menu of every listed model without snapshots', () => {
  const providers = shorten(raw);
  assert.deepEqual(Object.keys(providers), ['anthropic', 'openai']);
  assert.deepEqual(providers.openai[0], { id: 'gpt-6-astra', name: 'GPT-6 Astra', release: '2026-09-04', input: null, output: 50, context: null, openWeights: false });
  assert.deepEqual(['top', 'mid', 'fast', null], [{ output: 40 }, { output: 10 }, { output: 0.5 }, {}].map(tierFromCost));
  assert.deepEqual(claudeModels(providers, now), [{ id: 'claude-fable-5-2', label: 'Fable 5.2', isNew: true }, { id: 'claude-haiku-5-5', label: 'Haiku 5.5' }, { id: 'claude-sonnet-5-5', label: 'Sonnet 5.5' }, { id: 'claude-old-4', label: 'Old 4' }]);
  assert.deepEqual(claudeModels({ anthropic: [{ id: 'claude-gone-1', name: 'Claude Gone 1', release: '2025-01-01', deprecated: true }] }, now), []);
});

test('catalog: downloads once a day, keeps the last good copy on a failure, and finds OpenRouter ids', async () => {
  const file = path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'orin-catalog-')), 'models-catalog.json');
  let calls = 0, ok = true;
  const fetch = async () => { calls++; return ok ? { ok: true, json: async () => raw } : { ok: false, status: 503 }; };
  const catalog = new ModelCatalog({ file, fetch });
  await catalog.refresh();
  await catalog.refresh();
  assert.equal(calls, 1);
  assert.equal(catalog.tier('anthropic/claude-fable-5-2'), 'top');
  assert.equal(catalog.tier('unknown-model'), null);
  ok = false;
  await assert.rejects(catalog.refresh({ force: true }), /HTTP 503/);
  assert.equal(new ModelCatalog({ file, fetch }).find('gpt-6-astra').output, 50);
});

test('catalog: a CLI model from a newer menu is valid, and a built-in model stays valid when the menu drops it', () => {
  const connection = { preset: 'claude-code' };
  assert.equal(validateSettings(connection, { model: 'claude-fable-5-2', mode: 'auto' }, [{ id: 'claude-fable-5-2' }]).model, 'claude-fable-5-2');
  assert.equal(validateSettings(connection, { model: 'claude-opus-5-5', mode: 'auto' }, [{ id: 'claude-fable-5-2' }]).model, 'claude-opus-5-5');
  assert.throws(() => validateSettings(connection, { model: 'claude-fable-5-2', mode: 'auto' }), /Choose a model/);
});

test('catalog: the NEW badge lasts 14 days from the release date and needs a valid past date', () => {
  assert.equal(isNew(iso(now - 13 * day), now), true);
  assert.equal(isNew(iso(now - 15 * day), now), false);
  assert.equal(isNew('', now), false);
  assert.equal(isNew('not a date', now), false);
  assert.equal(isNew(iso(now + 10 * day), now), false);
});

test('catalog: menus put the newest model of each family first and the older ones after, grouped by family', () => {
  assert.deepEqual(familyOf('claude-opus-4-8'), { family: 'claude-opus', version: [4, 8] });
  assert.deepEqual(familyOf('openai/gpt-6.3-astra'), { family: 'gpt-astra', version: [6, 3] });
  const list = [{ label: 'CLI default' }, ...['claude-fable-5-2', 'claude-opus-4-8', 'claude-sonnet-5-5', 'claude-opus-5-5', 'claude-fable-5', 'claude-haiku-5-5', 'claude-opus-5', 'claude-sonnet-4-6', 'claude-fable-5-1'].map(id => ({ id, label: id, older: true }))];
  const menu = arrangeModels(list);
  assert.deepEqual(menu.map(m => [m.id, !!m.older]), [
    [undefined, false], ['claude-fable-5-2', false], ['claude-sonnet-5-5', false], ['claude-opus-5-5', false], ['claude-haiku-5-5', false],
    ['claude-fable-5-1', true], ['claude-fable-5', true], ['claude-sonnet-4-6', true], ['claude-opus-5', true], ['claude-opus-4-8', true]
  ]);
  const codex = arrangeModels(['gpt-6.3-astra', 'gpt-6.2-astra', 'gpt-6.2-sol', 'gpt-6.1-terra', 'gpt-6.1-sol', 'gpt-6-astra', 'gpt-6-luna', 'gpt-5.6-luna'].map(id => ({ id, label: id })));
  assert.deepEqual(codex.filter(m => !m.older).map(m => m.id), ['gpt-6.3-astra', 'gpt-6.2-sol', 'gpt-6.1-terra', 'gpt-6-luna']);
  // Same version: the later release wins (a dated snapshot and its alias).
  const tie = arrangeModels([{ id: 'x-1-20250101', label: 'a' }, { id: 'x-1', label: 'b' }], id => (id === 'x-1' ? '2025-06-01' : '2025-01-01'));
  assert.deepEqual(tie.map(m => [m.id, !!m.older]), [['x-1', false], ['x-1-20250101', true]]);
});
