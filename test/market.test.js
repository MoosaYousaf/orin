const test = require('node:test');
const assert = require('node:assert/strict');
const { Market, catalogRows, routerRows } = require('../electron/market');

test('market combines public catalogs and offers only usable connections', async () => {
  const connections = [
    { id: 'claude-code', preset: 'claude-code', ready: true, route: 'subscription', name: 'Claude Code' },
    { id: 'anthropic-key', preset: 'anthropic', ready: true, route: 'key', name: 'Anthropic API' },
    { id: 'router', preset: 'openrouter', ready: true, route: 'key', name: 'OpenRouter' }
  ];
  const providers = { anthropic: [{ id: 'claude-test', name: 'Claude Test', input: 1, output: 5, context: 100000, release: '2026-12-01', openWeights: false }], other: [{ id: 'other-model', name: 'Other', openWeights: true }] };
  const catalog = { data: { providers }, async refresh() { return this.data; } };
  let calls = 0;
  const market = new Market({ catalog, connections: () => connections, modelsOf: () => [], fetch: async () => { calls++; return { ok: true, text: async () => JSON.stringify({ data: [{ id: 'other/model', name: 'Other Model', pricing: { prompt: '0.000001', completion: '0.000002' }, context_length: 32000, is_open_weight: true, created: 1796083200 }] }) }; } });
  const first = await market.list();
  const again = await market.list();
  assert.equal(calls, 1);
  assert.equal(first.models.length, 3);
  assert.equal(first.models[0].connectionId, 'anthropic-key');
  assert.equal(first.models[1].connectionId, null);
  assert.equal(first.models[2].connectionId, 'router');
  assert.equal(first.models[2].input, 1);
  assert.equal(first.models[2].output, 2);
  assert.equal(first.models[2].openWeights, true);
  assert.equal(again.models.length, 3);
  assert.equal(catalogRows(providers, [connections[0]], () => [{ id: 'claude-test' }])[0].connectionId, 'claude-code');
  assert.equal(routerRows({ data: [{ id: 'x/y', pricing: { prompt: null, completion: 'invalid' } }] }, []).at(0).input, null);
});
