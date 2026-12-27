const test = require('node:test');
const assert = require('node:assert/strict');
const { startExtensions } = require('../electron/extensions');

function setup(load, channels = new Map()) {
  const sender = {};
  const ipcMain = {
    handle(id, fn) {
      if (channels.has(id)) throw new Error('Channel taken');
      channels.set(id, fn);
    },
    removeHandler(id) { channels.delete(id); }
  };
  const host = startExtensions({ ipcMain, load, changed() {}, assertSender(event) {
    if (event !== sender) throw new Error('Untrusted IPC sender.');
  } });
  return { host, channels, sender };
}

test('main checks sender and capabilities for each extension call, even after startup', async () => {
  let internal, calls = 0;
  const grant = { plan: 'pro', status: 'expired', validUntil: Date.now() + 60000 };
  const { host, channels, sender } = setup(() => ({
    edition: 'official',
    readGrant: () => grant,
    register({ action, invoke, settingsPage }) {
      internal = invoke;
      action('report', 'historicalAnalytics', () => ++calls);
      settingsPage('reports');
    }
  }));
  assert.deepEqual(host.snapshot().settingsPages, ['reports']);
  const report = channels.get('extension:report');
  assert.throws(() => report({}), /Untrusted/);
  await assert.rejects(report(sender, { plan: 'pro', capabilities: { historicalAnalytics: true } }), /requires Orchestaff Pro/);
  await assert.rejects(internal('report'), /requires Orchestaff Pro/);
  await assert.rejects(internal('run:send'), /unavailable/);
  assert.equal(calls, 0);
  grant.status = 'active';
  assert.equal(await report(sender), 1);
  assert.equal(await internal('report'), 2);
  host.dispose();
  assert.equal(channels.size, 0);
  await assert.rejects(internal('report'), /unavailable/);
});

test('two Free windows share authoritative counts across different actions', async () => {
  const agents = [];
  const { channels, sender } = setup(() => ({
    edition: 'community',
    register({ action, resource }) {
      resource('activeAgents', () => agents.length);
      for (const id of ['create', 'duplicate']) action(id, 'activeAgents', async () => {
        await new Promise(resolve => setImmediate(resolve));
        agents.push(id);
      });
    }
  }));
  const results = await Promise.allSettled(['create', 'duplicate'].map(id => channels.get('extension:' + id)(sender, { count: 0 })));
  assert.deepEqual(agents, ['create']);
  assert.match(results[1].reason.message, /allowance/);
});

test('failed registration rolls back services and IPC without removing other handlers', () => {
  const closed = [];
  const existing = () => 1;
  const channels = new Map([['extension:taken', existing]]);
  const { host } = setup(() => ({
    edition: 'official',
    register({ action, service, signal }) {
      service('first', { dispose() { closed.push('first'); } });
      service('second', { dispose() { closed.push(signal.aborted ? 'second' : 'running'); } });
      action('ok', 'free', () => 1);
      action('taken', 'free', () => 2);
    }
  }), channels);
  host.dispose();
  assert.deepEqual(closed, ['second', 'first']);
  assert.deepEqual([...channels], [['extension:taken', existing]]);
  assert.equal(host.snapshot().plan, 'free');
  assert.equal(host.snapshot().edition, 'community');
});

test('invalid or duplicate registrations, load and setup errors leave only Free', () => {
  for (const register of [
    () => { throw Error('failed'); },
    ({ action }) => action('run:send', 'free', () => true),
    ({ action }) => action('run', 'missing', () => true),
    ({ action }) => action('create', 'activeAgents', () => true),
    ({ action }) => { action('a', 'free', () => 1); action('a', 'free', () => 2); },
    ({ settingsPage }) => { settingsPage('one'); settingsPage('one'); },
    ({ service }) => { service('one', { dispose() {} }); service('one', { dispose() {} }); }
  ]) {
    const { host, channels } = setup(() => ({ edition: 'official', register }));
    assert.equal(host.snapshot().edition, 'community');
    assert.deepEqual(host.snapshot().settingsPages, []);
    assert.equal(channels.size, 0);
  }
  assert.equal(setup(() => { throw Error('load'); }).host.snapshot().plan, 'free');
});

test('registration closes at startup and shutdown aborts pending work and disposes once', async () => {
  let api, disposed = 0, ran = false;
  const { host } = setup(() => ({ edition: 'official', register(ctx) {
    api = ctx;
    ctx.service('tasks', { dispose() { disposed++; } });
    ctx.resource('activeRoutines', () => 0);
    ctx.action('schedule', 'activeRoutines', () => { ran = true; });
  } }));
  assert.throws(() => api.settingsPage('late'), /closed/);
  const pending = host.invoke('schedule');
  host.dispose();
  host.dispose();
  await assert.rejects(pending, /stopped/);
  assert.equal(ran, false);
  assert.equal(disposed, 1);
  assert.equal(api.signal.aborted, true);
});

test('renderer exposes only explicitly registered bundled settings pages', async () => {
  const { settingsPages } = await import('../renderer/extensions/index.js');
  const page = { id: 'account', label: 'Account', icon: () => null, Component: () => null };
  assert.deepEqual(await settingsPages(['account'], async () => ({ pages: [page, { id: 'other' }] })),
    [{ ...page, id: 'extension:account' }]);
  assert.deepEqual(await settingsPages(['account']), []);
  assert.deepEqual(await settingsPages(['account'], async () => ({ pages: [page, page] })), []);
  assert.deepEqual(await settingsPages(['account'], async () => ({ pages: [{ ...page, icon: undefined }] })), [], 'each page brings its own icon');
  assert.deepEqual(await settingsPages(['account'], async () => { throw Error('load'); }), []);
});

test('an official module gets only its own secrets, gated background work, and https links', () => {
  const stored = new Map([['key:openai', 'sk-1']]), jobs = [], opened = [];
  let api, ran = 0;
  const host = startExtensions({
    ipcMain: { handle() {}, removeHandler() {} }, assertSender() {}, changed() {},
    host: {
      secrets: { get: k => stored.get(k), has: k => stored.has(k), set: (k, v) => stored.set(k, v) },
      backgroundChecks: { add: (job, options) => jobs.push([job, options]) },
      openExternal: url => opened.push(url)
    },
    load: () => ({ edition: 'official', register(ctx) { api = ctx; ctx.background(() => ran++, { delay: 5, every: 10 }); } })
  });
  api.secrets.set('license', { a: 1 });
  assert.deepEqual(stored.get('extension:license'), { a: 1 });
  assert.deepEqual(api.secrets.get('license'), { a: 1 });
  assert.deepEqual([api.secrets.has('license'), api.secrets.has('other')], [true, false]);
  assert.throws(() => api.secrets.get('key:openai'), /Invalid secret name/);
  api.openExternal('https://example.com/a');
  for (const url of ['http://example.com', 'file:///etc/passwd', 'https://u:p@example.com']) assert.throws(() => api.openExternal(url), /Unsupported/);
  assert.deepEqual(opened, ['https://example.com/a']);
  assert.deepEqual(jobs[0][1], { delay: 5, every: 10 });
  jobs[0][0]();
  host.dispose();
  jobs[0][0]();
  assert.equal(ran, 1);
});

test('only the live official grant exposes a complete scheduler to main', () => {
  const scheduler = { next() {}, latest() {}, matches() {} };
  const grant = { plan: 'pro', status: 'trial', validUntil: Date.now() + 60000 };
  const load = () => ({ edition: 'official', advancedSchedule: scheduler, readGrant: () => grant, register() {} });
  assert.equal(setup(() => ({ ...load(), edition: 'community' })).host.advancedSchedule(), null);
  assert.equal(setup(() => ({ ...load(), advancedSchedule: {} })).host.advancedSchedule(), null);
  const { host } = setup(load);
  assert.equal(host.advancedSchedule(), scheduler);
  assert.equal(host.snapshot().advancedSchedule, undefined);
  grant.validUntil = Date.now();
  assert.equal(host.advancedSchedule(), null);
  grant.validUntil += 60000;
  assert.equal(host.advancedSchedule(), scheduler);
  host.dispose();
  assert.equal(host.advancedSchedule(), null);
});

test('agent activity is limited to active official access even from a retained callback', () => {
  let activity, reads = 0;
  const grant = { plan: 'pro', status: 'active', validUntil: Date.now() + 60000 };
  const host = startExtensions({
    host: { activity() { return ++reads; } },
    load: () => ({ edition: 'official', readGrant: () => grant, register(api) { activity = api.activity; } })
  });
  assert.equal(activity(), 1);
  grant.validUntil = Date.now();
  assert.throws(activity, /unavailable/);
  grant.validUntil += 60000;
  host.dispose();
  assert.throws(activity, /unavailable/);
  assert.equal(reads, 1);
});

test('parallel engineers need a complete official policy and live Pro access', () => {
  const policy = { prompt: 'Parallel work.', admit: () => '' };
  let grant = { plan: 'pro', status: 'active', validUntil: Date.now() + 60000 };
  const load = () => ({ edition: 'official', orchestration: policy, readGrant: () => grant, register() {} });
  assert.equal(setup(() => ({ ...load(), edition: 'community' })).host.orchestration(), null);
  assert.equal(setup(() => ({ ...load(), orchestration: { prompt: 'x' } })).host.orchestration(), null);
  assert.equal(setup(() => ({ ...load(), orchestration: { admit() {} } })).host.orchestration(), null);
  assert.equal(setup(() => { throw Error('load'); }).host.orchestration(), null);
  const { host } = setup(load);
  assert.equal(host.orchestration(), policy);
  assert.equal(host.snapshot().orchestration, undefined);
  grant = { plan: 'pro', status: 'active', validUntil: Date.now() - 1 };
  assert.equal(host.orchestration(), null);
  grant = { plan: 'pro', status: 'active', validUntil: Date.now() + 60000 };
  host.dispose();
  assert.equal(host.orchestration(), null);
});

test('an agent learns from its runs only with a complete official module and live Pro access', () => {
  const learning = { prompt: 'Write notes.', read: () => null };
  const grant = { plan: 'pro', status: 'active', validUntil: Date.now() + 60000 };
  const load = () => ({ edition: 'official', learning, readGrant: () => grant, register() {} });
  assert.equal(setup(() => ({ ...load(), edition: 'community' })).host.learning(), null);
  assert.equal(setup(() => ({ ...load(), learning: { prompt: 'x' } })).host.learning(), null);
  assert.equal(setup(() => { throw Error('load'); }).host.learning(), null);
  const { host } = setup(load);
  assert.equal(host.learning(), learning);
  grant.validUntil = Date.now() - 1;
  assert.equal(host.learning(), null);
  grant.validUntil = Date.now() + 60000;
  host.dispose();
  assert.equal(host.learning(), null);
});
