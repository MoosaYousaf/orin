const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const log = require('../electron/usage-log');
const { Store, migrate } = require('../electron/store');
const { Runner } = require('../electron/runner');
const { startExtensions } = require('../electron/extensions');

const at = (y, m, d) => new Date(y, m - 1, d, 12).getTime();
const turn = { input: 100, cached: 50, output: 10 };
const base = { connectionId: 'api', model: 'm', workspaceId: 'w', name: 'API', turn };

test('usage log: the month sums days and workspaces, and leaves other months out', () => {
  const data = {};
  log.record(data, { ...base, usd: 0.5, billed: true }, at(2026, 3, 31));
  log.record(data, { ...base, usd: 1, billed: true }, at(2026, 4, 1));
  log.record(data, { ...base, usd: 2, billed: true, workspaceId: 'other' }, at(2026, 4, 2));
  log.record(data, { ...base, turn: null }, at(2026, 4, 2));
  const view = log.month(data, at(2026, 4, 20));
  assert.equal(view.month, '2026-04');
  assert.deepEqual(view.rows, [{ connectionId: 'api', model: 'm', name: 'API', replies: 2, input: 200, cached: 100, output: 20, usd: 3 }]);
  assert.deepEqual(log.month(data, at(2026, 4, 20)), view, 'reading does not change the log');
  assert.deepEqual(log.history(data).map(r => [r.day, r.workspaceId]), [['2026-03-31', 'w'], ['2026-04-01', 'w'], ['2026-04-02', 'other']]);
});

test('usage log: an unknown price is marked for an API connection only, and old days are dropped', () => {
  const data = {};
  log.record(data, { ...base, usd: null, billed: true }, at(2025, 1, 1));
  log.record(data, { ...base, connectionId: 'claude', usd: null }, at(2025, 1, 1));
  assert.deepEqual(log.month(data, at(2025, 1, 1)).rows.map(r => !!r.unpriced), [true, false]);
  log.record(data, base, at(2026, 12, 26));
  assert.deepEqual(Object.keys(data.usage), ['2026-12-26']);
});

test('usage log: old replies fill an empty log once, and a branch does not count twice', () => {
  const reply = { id: 'r', at: at(2026, 12, 8), role: 'assistant', model: 'm', connectionId: 'api', usage: { turn } };
  const threads = [{ workspaceId: 'w', messages: [reply] }, { workspaceId: 'w', messages: [{ ...reply }, { id: 'u', role: 'user' }] }];
  const data = migrate({ version: 2, threads, connections: [{ id: 'api', name: 'API' }] });
  const [row] = log.month(data, at(2026, 12, 9)).rows;
  assert.equal(row.replies, 1);
  assert.equal(row.unpriced, true);
  assert.deepEqual(migrate({ ...data, usage: {} }).usage, {}, 'a saved log is kept');
});

test('usage log: a deleted conversation keeps its totals, and the app state does not carry the log', t => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'orin-usage-'));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const store = new Store(path.join(root, 'data.json'));
  store.data.connections.push({ id: 'api', preset: 'custom', name: 'Fake' });
  const runner = new Runner({ store, send() {}, catalog: { find: () => ({ input: 1, output: 1 }) } });
  const thread = store.addThread(store.addWorkspace(root).id, { connectionId: 'api', model: 'm' });
  runner.recordUsage(thread, turn);
  store.removeThread(thread.id);
  store.flush();
  const restored = new Store(path.join(root, 'data.json'));
  assert.deepEqual(log.month(restored.data).rows.map(r => [r.replies, r.usd]), [[1, 160 / 1e6]]);
  assert.equal('usage' in restored.summary(), false);
});

test('usage history is limited to active official access, also from a retained callback', () => {
  let usage, grant = { plan: 'pro', status: 'active', validUntil: Date.now() + 60000 };
  const start = edition => startExtensions({ ipcMain: { handle() {}, removeHandler() {} }, host: { usage: () => 'rows' },
    load: () => ({ edition, readGrant: () => grant, register(api) { usage = api.usage; } }) });
  const host = start('official');
  assert.equal(usage(), 'rows');
  grant = null;
  assert.throws(usage, /unavailable/);
  host.dispose();
  grant = { plan: 'pro', status: 'active', validUntil: Date.now() + 60000 };
  start('community');
  assert.throws(usage, /unavailable/);
});
