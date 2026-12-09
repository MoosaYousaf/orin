const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const http = require('node:http');
const { Store } = require('../electron/store');
const { Runner } = require('../electron/runner');
const spend = require('../electron/spend');

test('spend: cost uses the price per million tokens and counts cached input at the full price', () => {
  assert.equal(spend.cost({ input: 600000, cached: 400000, output: 500000 }, { input: 3, output: 15 }), 3 + 7.5);
  assert.equal(spend.cost({ input: 10, cached: 0, output: 10 }, null), null);
  assert.equal(spend.cost(null, { input: 1, output: 1 }), null);
  assert.equal(spend.cost({ input: 10, output: 10 }, { input: undefined, output: 1 }), null);
});

test('spend: totals are per connection and per calendar month', () => {
  const data = {};
  const march = new Date(2026, 2, 15).getTime();
  const april = new Date(2026, 3, 1).getTime();
  spend.record(data, 'a', 1.25, march);
  spend.record(data, 'a', 0.75, march);
  spend.record(data, 'a', 0, march);
  spend.record(data, 'a', -5, march);
  assert.equal(spend.spent(data, 'a', march), 2);
  assert.equal(spend.spent(data, 'b', march), 0);
  // A new month starts at zero, and the first record replaces the old month.
  assert.equal(spend.spent(data, 'a', april), 0);
  spend.record(data, 'a', 0.5, april);
  assert.deepEqual(data.spend.a, { month: '2026-04', usd: 0.5 });
});

test('spend: the limit stops new runs only when it is set and reached', () => {
  const now = new Date(2026, 5, 10).getTime();
  const data = { spend: { a: { month: '2026-06', usd: 5 } } };
  assert.equal(spend.over(data, { id: 'a', name: 'A' }, now), false);
  assert.equal(spend.over(data, { id: 'a', name: 'A', monthlyLimit: 0 }, now), false);
  assert.equal(spend.over(data, { id: 'a', name: 'A', monthlyLimit: 10 }, now), false);
  assert.equal(spend.over(data, { id: 'a', name: 'A', monthlyLimit: 5 }, now), true);
  assert.throws(() => spend.check(data, { id: 'a', name: 'A', monthlyLimit: 5 }, now), /A reached its monthly spend limit \(\$5\.00; about \$5\.00/);
  assert.doesNotThrow(() => spend.check(data, { id: 'a', name: 'A', monthlyLimit: 6 }, now));
});

// Streams one text reply that reports 1M prompt tokens and 0.5M completion tokens.
function fakeOpenAI() {
  let calls = 0;
  const server = http.createServer((req, res) => {
    let body = '';
    req.on('data', c => { body += c; });
    req.on('end', () => {
      const request = JSON.parse(body);
      calls++;
      if (!request.stream) { res.writeHead(200, { 'Content-Type': 'application/json' }); res.end(JSON.stringify({ id: 'y', object: 'chat.completion', choices: [{ index: 0, finish_reason: 'stop', message: { role: 'assistant', content: '[]' } }] })); return; }
      res.writeHead(200, { 'Content-Type': 'text/event-stream' });
      res.write(`data: ${JSON.stringify({ id: 'x', object: 'chat.completion.chunk', choices: [{ index: 0, delta: { content: 'Hello.' }, finish_reason: 'stop' }] })}\n\n`);
      res.write(`data: ${JSON.stringify({ id: 'x', object: 'chat.completion.chunk', choices: [], usage: { prompt_tokens: 1000000, completion_tokens: 500000 } })}\n\n`);
      res.end('data: [DONE]\n\n');
    });
  });
  return new Promise(resolve => server.listen(0, '127.0.0.1', () => resolve({ server, calls: () => calls, url: `http://127.0.0.1:${server.address().port}/v1` })));
}

test('an API connection records its estimated spend and refuses new replies at its monthly limit', async () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'orin-spend-'));
  const fake = await fakeOpenAI();
  const store = new Store(path.join(root, 'data.json'));
  const secrets = { get: () => null, has: () => false, set() {}, available: () => true };
  const catalog = { find: id => (id === 'priced' ? { input: 1, output: 2 } : null), isNew: () => false, tier: () => null, price: () => null, refresh: async () => {} };
  let resolve;
  const runner = new Runner({ store, secrets, mcp: { tools: async () => [] }, catalog, send: (channel, value) => { if (channel === 'run-state' && !value.running) resolve(value); } });
  const run = (threadId, text) => new Promise(r => { resolve = r; runner.start(threadId, { text }); });
  try {
    store.data.connections.push({ id: 'paid', preset: 'custom', name: 'Paid', baseURL: fake.url, monthlyLimit: 1.5 });
    const workspace = store.addWorkspace(root);
    const thread = store.addThread(workspace.id, { connectionId: 'paid', model: 'priced', effort: '', mode: 'ask' });
    assert.equal((await run(thread.id, 'Hi')).error, undefined);
    // 1M input × $1 + 0.5M output × $2 = $2.
    assert.equal(spend.spent(store.data, 'paid'), 2);
    const listed = runner.connections().find(c => c.id === 'paid');
    assert.equal(listed.spent, 2);
    assert.equal(listed.capped, true);
    const before = fake.calls();
    const end = await run(thread.id, 'Again');
    assert.match(end.error, /Paid reached its monthly spend limit/);
    assert.equal(fake.calls(), before, 'no request goes to the provider at the limit');
    // A model without a known price adds nothing; a connection with no limit is never capped.
    store.data.connections.push({ id: 'free', preset: 'custom', name: 'Free', baseURL: fake.url });
    const other = store.addThread(workspace.id, { connectionId: 'free', model: 'unpriced', effort: '', mode: 'ask' });
    assert.equal((await run(other.id, 'Hi')).error, undefined);
    assert.equal(spend.spent(store.data, 'free'), 0);
    assert.equal(runner.connections().find(c => c.id === 'free').capped, false);
    // The Overseer does not pick a capped connection.
    store.data.preferences.overseer.allowPaid = true;
    store.data.modelCache.paid = { models: [{ id: 'priced' }] };
    store.data.modelCache.free = { models: [{ id: 'unpriced' }] };
    const picks = runner.overseerCandidates({ all: true }).map(c => c.connectionId);
    assert.ok(picks.includes('free') && !picks.includes('paid'), picks.join());
  } finally {
    fake.server.close();
    fs.rmSync(root, { recursive: true, force: true });
  }
});
