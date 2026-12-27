const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { Limits, agy, codex, copilot, span } = require('../electron/limits');
const { apply } = require('../electron/providers/cli');
const { Draft } = require('../electron/draft');

const tmp = prefix => fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), prefix)));
const script = (name, body) => { const file = path.join(tmp('orin-limits-bin-'), name); fs.writeFileSync(file, `#!/usr/bin/env node\n${body}`, { mode: 0o755 }); return file; };

test('limits: Orchestaff reads no Claude credential, sends no usage request, and uses no gh endpoint', () => {
  const source = fs.readFileSync(path.join(__dirname, '../electron/limits.js'), 'utf8');
  for (const banned of ['find-generic-password', 'Claude Code-credentials', 'oauth/usage', 'copilot_internal', 'claudeAiOauth', 'fetch(']) {
    assert.ok(!source.includes(banned), banned);
  }
});

test('limits: Claude usage comes from rate_limit_event messages of the running CLI, and expires', async () => {
  let now = Date.parse('2026-12-20T12:00:00Z');
  const changes = [];
  const limits = new Limits({ cliPath: () => null, now: () => now, onChange: (cli, r) => changes.push([cli, r.status]) });
  const first = await limits.get('claude');
  assert.deepEqual([first.status, first.windows], ['unknown', []]);
  assert.match(first.note, /after a Claude Code reply/);

  // The stream reducer hands the event to the observer and writes nothing into the reply.
  const draft = new Draft();
  draft.onClaudeLimit = info => limits.observeClaude(info);
  const reset = now / 1000 + 3600;
  apply('claude', { type: 'rate_limit_event', rate_limit_info: { status: 'allowed', rateLimitType: 'five_hour', utilization: 0.42, resetsAt: reset } }, draft);
  assert.deepEqual(draft.parts, []);
  let reading = await limits.get('claude');
  assert.equal(reading.status, 'available');
  assert.deepEqual(reading.windows.map(w => [w.id, w.label, w.used, w.resetsAt]), [['five_hour', 'Session (5 hours)', 42, reset * 1000]]);

  // A later event for another window keeps the first one. Past the cap reads 100% and the plan is exhausted.
  limits.observeClaude({ status: 'allowed_warning', rateLimitType: 'seven_day', utilization: 1.08, resetsAt: reset + 86400 });
  reading = await limits.get('claude');
  assert.deepEqual(reading.windows.map(w => [w.id, w.used]), [['five_hour', 42], ['seven_day', 100]]);
  assert.equal(reading.status, 'exhausted');

  // The internal per-window field is used when it validates; a bad one is ignored.
  limits.observeClaude({ status: 'allowed', unifiedWindows: { five_hour: { utilization: 0.5, resetsAt: reset }, seven_day: { utilization: 0.3, resetsAt: reset + 86400 } } });
  assert.deepEqual((await limits.get('claude')).windows.map(w => [w.id, w.used]), [['five_hour', 50], ['seven_day', 30]]);
  limits.observeClaude({ status: 'allowed', unifiedWindows: { five_hour: { utilization: 'x', resetsAt: reset } } });
  assert.deepEqual((await limits.get('claude')).windows.map(w => [w.id, w.used]), [['five_hour', 50], ['seven_day', 30]], 'an event with no percentage changes nothing');

  // No event for 5 minutes: the numbers are out of date, so the reading becomes stale.
  now += 5 * 60000 + 1;
  reading = await limits.get('claude');
  assert.deepEqual([reading.status, reading.windows, !!reading.blocked], ['stale', [], false]);

  // A warning without a percentage blocks the plan; so does a rejection, also after it expires.
  limits.observeClaude({ status: 'allowed_warning', rateLimitType: 'five_hour' });
  reading = await limits.get('claude');
  assert.deepEqual([reading.status, reading.blocked], ['unknown', true]);
  limits.observeClaude({ status: 'rejected', rateLimitType: 'five_hour', resetsAt: now / 1000 + 60 });
  assert.equal((await limits.get('claude')).status, 'exhausted');
  now += 61000;
  reading = await limits.get('claude');
  assert.deepEqual([reading.status, reading.blocked, reading.resetsAt], ['stale', true, now - 1000], 'the block keeps the time when it ends');
  assert.ok(changes.length >= 6 && changes.every(([cli]) => cli === 'claude'));
});

test('limits: Codex reads the account through app-server; expired windows stay unknown', async () => {
  const { rateLimits } = require('../electron/providers/codex-server');
  const now = Date.parse('2026-12-07T18:00:00Z');
  const fake = script('codex', `
const rl = require('node:readline').createInterface({ input: process.stdin });
const out = m => process.stdout.write(JSON.stringify(m) + '\\n');
rl.on('line', line => { const m = JSON.parse(line);
  if (m.method === 'initialize') out({ id: m.id, result: {} });
  if (m.method === 'account/rateLimits/read') out({ id: m.id, result: { rateLimits: { planType: 'pro', primary: { usedPercent: 12.4, windowDurationMins: 300, resetsAt: ${now / 1000 + 600} }, secondary: { usedPercent: 52, windowDurationMins: 10080, resetsAt: ${now / 1000 + 86400} }, credits: { hasCredits: true, unlimited: false, balance: '40.7' } } } });
});
`);
  const reading = await codex({ now, live: () => rateLimits({ executable: fake, env: process.env }) });
  assert.deepEqual(reading, { plan: 'ChatGPT Pro', note: 'Credits: 40', windows: [
    { id: 'primary', label: 'Session (5 hours)', used: 12, resetsAt: now + 600000 },
    { id: 'secondary', label: 'Week', used: 52, resetsAt: now + 86400000 }] });
  const old = await codex({ now, live: async () => ({ primary: { usedPercent: 90, windowDurationMins: 300, resetsAt: now / 1000 - 60 } }) });
  assert.deepEqual([old.status, old.windows], ['stale', []]);
  assert.equal((await codex({ now, live: async () => ({ primary: { usedPercent: 0 } }) })).windows[0].used, 0);
  assert.equal((await codex({ now, live: async () => ({ primary: { usedPercent: 140 } }) })).status, 'unknown');
  assert.equal((await codex({ now })).status, 'unsupported');
  assert.equal(span(1440 * 30), '30 days');
});

test('limits: Copilot quotas come from the CLI account read; unlimited and empty quotas are left out', async () => {
  const { quota } = require('../electron/providers/copilot-quota');
  const log = path.join(tmp('orin-copilot-log-'), 'argv');
  const fake = script('copilot', `
require('node:fs').writeFileSync(${JSON.stringify(log)}, JSON.stringify(process.argv.slice(2)));
let buffer = '';
process.stdin.on('data', chunk => {
  buffer += chunk;
  const end = buffer.indexOf('\\r\\n\\r\\n');
  if (end < 0) return;
  const size = Number(/Content-Length: (\\d+)/.exec(buffer)[1]);
  const m = JSON.parse(buffer.slice(end + 4, end + 4 + size));
  const send = value => { const body = JSON.stringify(value); process.stdout.write('Content-Length: ' + Buffer.byteLength(body) + '\\r\\n\\r\\n' + body); };
  send({ jsonrpc: '2.0', method: 'session.event', params: {} });
  send({ jsonrpc: '2.0', id: m.id, result: { method: m.method, quotaSnapshots: {
    premium_interactions: { entitlementRequests: 300, usedRequests: 120, remainingPercentage: 60, resetDate: '2027-01-01T00:00:00Z' },
    chat: { entitlementRequests: -1, usedRequests: 5, remainingPercentage: 100 },
    completions: { entitlementRequests: 0, usedRequests: 0, remainingPercentage: 100 } } } });
});
`);
  const result = await quota({ executable: fake, env: process.env });
  assert.equal(result.method, 'account.getQuota');
  assert.deepEqual(JSON.parse(fs.readFileSync(log, 'utf8')), ['--headless', '--no-auto-update', '--stdio', '--disable-client-telemetry']);
  const reading = await copilot({ live: async () => result });
  assert.deepEqual(reading, { plan: 'GitHub Copilot', windows: [{ id: 'premium_interactions', label: 'Premium requests (month)', used: 40, left: 180, total: 300, resetsAt: Date.parse('2027-01-01T00:00:00Z') }] });
  assert.equal((await copilot({ live: async () => ({ quotaSnapshots: { chat: { entitlementRequests: 50, remainingPercentage: 'x' } } }) })).status, 'unknown');
  await assert.rejects(quota({ executable: script('copilot', 'process.exit(1)'), env: process.env }), /did not report/);
  await assert.rejects(quota({ executable: script('copilot', 'setInterval(() => {}, 1000)'), env: process.env, timeout: 200 }), /did not report/);
});

test('limits: one shared refresh, a fresh cache, and no old numbers or provider text after an error', async () => {
  let calls = 0, fail = false, now = 1000000;
  const changes = [];
  const limits = new Limits({ cliPath: () => null, now: () => now, onChange: (cli, r) => changes.push([cli, r.status]),
    sources: { codex: async () => { calls++; await new Promise(r => setTimeout(r, 10)); if (fail) throw new Error('secret stderr'); return { plan: 'P', windows: [{ id: 'w', label: 'Week', used: 10 * calls }] }; } } });
  assert.equal(limits.supports('agy'), false);
  assert.equal((await limits.get('agy')).status, 'unsupported');
  const [a, b] = await Promise.all([limits.get('codex'), limits.get('codex')]);
  assert.equal(a, b);
  assert.equal(calls, 1);
  assert.equal((await limits.get('codex')).windows[0].used, 10); // cached
  fail = true;
  const stale = await limits.get('codex', { force: true });
  assert.deepEqual([stale.status, stale.windows, stale.blocked], ['stale', [], undefined]);
  assert.ok(!JSON.stringify(stale).includes('secret'));
  assert.deepEqual(changes, [['codex', 'available'], ['codex', 'stale']]);
  // A failed read after a plan at 90% or more keeps the plan blocked.
  fail = false; calls = 8;
  assert.equal((await limits.get('codex', { force: true })).windows[0].used, 90);
  fail = true;
  assert.equal((await limits.get('codex', { force: true })).blocked, true);
  assert.equal((await limits.get('codex', { force: true })).blocked, true, 'the block stays until a reading has numbers');
  fail = false; calls = 1;
  assert.equal((await limits.get('codex', { force: true })).blocked, undefined);
  // A reading expires at its earliest reset.
  const resetsAt = now + 1000;
  const timed = new Limits({ cliPath: () => null, now: () => now, sources: { codex: async () => ({ windows: [{ id: 'w', used: 5, resetsAt }] }) } });
  assert.equal((await timed.get('codex')).expiresAt, resetsAt);
  now += 1001;
  assert.equal((await timed.get('codex')).status, 'stale');
});

test('limits: Antigravity usage comes from its own usage command, with no model turn', async () => {
  const { usage } = require('../electron/providers/agy-usage');
  const now = Date.parse('2026-12-22T12:00:00Z');
  const reply = groups => `if (process.argv.slice(2).join(' ') !== 'usage --json') process.exit(2);
console.log(${JSON.stringify(JSON.stringify({ status: 'SUCCESS', num_turns: 0, command: { name: 'usage', data: { groups } } }))});`;
  const buckets = [{ id: 'gemini-weekly', window: 'weekly', remaining_fraction: 0.755, reset_time: '2026-12-29T04:33:22Z' }, { id: 'gemini-5h', window: '5h', remaining_fraction: 1, reset_time: '2026-12-22T16:00:00Z' }];
  const read = groups => agy({ now, live: () => usage({ executable: script('agy', reply(groups)), env: process.env }) });
  assert.deepEqual(await read([{ name: 'Gemini Models', buckets }]), { plan: 'Antigravity', windows: [
    { id: 'gemini-5h', label: 'Session (5 hours)', used: 0, resetsAt: Date.parse('2026-12-22T16:00:00Z') },
    { id: 'gemini-weekly', label: 'Week', used: 25, resetsAt: Date.parse('2026-12-29T04:33:22Z') }] });
  // Two groups share the window names, so each window also names its group.
  assert.deepEqual((await read([{ name: 'Gemini Models', buckets: [buckets[0]] }, { name: 'Other Models', buckets: [{ ...buckets[0], id: 'other-weekly' }] }])).windows.map(w => w.label), ['Week, Gemini Models', 'Week, Other Models']);
  assert.equal((await read([{ name: 'Gemini Models', buckets: [{ ...buckets[0], remaining_fraction: 'x' }] }])).status, 'unknown');
  assert.equal((await agy({ now })).status, 'unsupported');
  await assert.rejects(usage({ executable: script('agy', 'process.exit(1)'), env: process.env }), /did not report/);
});

test('limits: the last numbers stay for the display, also after a restart, and never count as plan room', async () => {
  const { planUse } = require('../electron/overseer');
  const file = path.join(tmp('orin-usage-'), 'usage.json');
  let now = Date.now();
  const at = now, open = () => new Limits({ cliPath: () => null, now: () => now, file });
  const limits = open();
  limits.observeClaude({ status: 'allowed', rateLimitType: 'five_hour', utilization: 0.4, resetsAt: (now + 3600000) / 1000 });
  now += 6 * 60000;
  const expired = await limits.get('claude');
  assert.deepEqual([expired.status, expired.windows, planUse(expired)], ['stale', [], null], 'an expired reading gives the Overseer no numbers');
  assert.deepEqual([expired.last.plan, expired.last.at, expired.last.windows.map(w => w.used)], ['Claude Code', at, [40]]);
  const reopened = await open().get('claude');
  assert.deepEqual([reopened.windows, reopened.last], [[], expired.last]);
  // Another account can sign in next, so a sign-out removes the numbers.
  limits.forget('claude');
  assert.equal((await limits.get('claude')).last, undefined);
  assert.equal((await open().get('claude')).last, undefined);
  fs.writeFileSync(file, 'not json');
  assert.equal((await open().get('claude')).last, undefined, 'a damaged file is not an error');
});

test('usage display: old numbers keep their time, and a window that has reset shows no number', async () => {
  const { shownUsage } = await import('../renderer/plan-usage.mjs');
  const week = { id: 'w', label: 'Week', used: 60, resetsAt: 9000 }, session = { id: 's', label: 'Session', used: 80, resetsAt: 2000 };
  assert.equal(shownUsage(null), null);
  const fresh = { status: 'available', plan: 'P', windows: [session, week], at: 1000 };
  assert.deepEqual(shownUsage(fresh, 1500), { ...fresh, old: false });
  const old = shownUsage({ status: 'stale', note: 'Plan reading expired.', windows: [], at: 1900, last: { plan: 'P', at: 1000, windows: [session, week] } }, 3000);
  assert.deepEqual([old.plan, old.at, old.old, old.note], ['P', 1000, true, '']);
  assert.deepEqual(old.windows, [{ ...session, used: null }, week]);
  // A limit the CLI reported stays visible next to the old numbers.
  assert.equal(shownUsage({ status: 'exhausted', note: 'Limit.', windows: [], at: 1, last: { plan: 'P', at: 1, windows: [week] } }, 2).note, 'Limit.');
  assert.deepEqual(shownUsage({ status: 'unknown', note: 'None yet.', windows: [], at: 1 }, 2).windows, []);
});

// A fake Claude Code that answers get_usage from a file, so one Limits can see several answers.
function fakeClaude(answer) {
  const file = path.join(tmp('orin-claude-usage-'), 'answer.json'), log = file + '.log';
  const reply = value => fs.writeFileSync(file, JSON.stringify(value));
  reply(answer);
  const executable = script('claude', `
const fs = require('node:fs');
fs.appendFileSync(${JSON.stringify(log)}, JSON.stringify(process.argv.slice(2)) + '\\n');
const out = m => process.stdout.write(JSON.stringify(m) + '\\n');
require('node:readline').createInterface({ input: process.stdin }).on('line', line => {
  const m = JSON.parse(line), response = JSON.parse(fs.readFileSync(${JSON.stringify(file)}, 'utf8'));
  if (m.type !== 'control_request' || m.request.subtype !== 'get_usage' || !m.request.skip_behaviors) process.exit(3);
  out({ type: 'system', subtype: 'status' });
  out({ type: 'control_response', response: response ? { subtype: 'success', request_id: m.request_id, response } : { subtype: 'error', request_id: m.request_id, error: 'private text' } });
});
`);
  return { executable, reply, runs: () => (fs.existsSync(log) ? fs.readFileSync(log, 'utf8').trim().split('\n').map(line => JSON.parse(line)) : []) };
}
const usageAnswer = (session, week, more = {}) => ({ subscription_type: 'pro', rate_limits_available: true, rate_limits: {
  five_hour: { utilization: session, resets_at: '2026-12-27T08:30:00+00:00' }, seven_day: { utilization: week, resets_at: '2027-01-03T02:00:00+00:00' }, seven_day_opus: null, ...more } });

test('limits: Claude usage is read from the CLI with no reply, no hooks, and no connectors', async () => {
  const fake = fakeClaude(usageAnswer(16.4, 104));
  let now = Date.parse('2026-12-27T05:00:00Z');
  const limits = new Limits({ cliPath: () => fake.executable, now: () => now });
  const reading = await limits.get('claude');
  assert.equal(reading.plan, 'Claude Pro');
  assert.deepEqual(reading.windows.map(w => [w.id, w.label, w.used, w.resetsAt]), [
    ['five_hour', 'Session (5 hours)', 16, Date.parse('2026-12-27T08:30:00Z')], ['seven_day', 'Week', 100, Date.parse('2027-01-03T02:00:00Z')]]);
  assert.equal(reading.status, 'exhausted');
  const [argv] = fake.runs();
  assert.deepEqual(JSON.parse(argv[argv.indexOf('--settings') + 1]), { disableAllHooks: true });
  assert.ok(argv.includes('--strict-mcp-config') && argv.includes('--no-session-persistence'));

  // The reading serves two minutes. A finished reply forces a new one.
  fake.reply(usageAnswer(20, 3));
  now += 60000;
  assert.equal((await limits.get('claude')).windows[0].used, 16);
  assert.equal((await limits.get('claude', { force: true })).windows[0].used, 20);
  now += 120001; fake.reply(usageAnswer(21, 3));
  assert.equal((await limits.get('claude')).windows[0].used, 21);

  // An event of a running reply updates its window at once and keeps the other one.
  limits.observeClaude({ status: 'allowed', rateLimitType: 'five_hour', utilization: 0.25, resetsAt: Date.parse('2026-12-27T08:30:00Z') / 1000 });
  assert.deepEqual((await limits.get('claude')).windows.map(w => [w.id, w.used]), [['five_hour', 25], ['seven_day', 3]]);
  assert.equal((await limits.get('claude')).plan, 'Claude Pro', 'an event does not name the plan, so the name stays');
  assert.equal(fake.runs().length, 3);
});

test('limits: a Claude limit that a reply reports outranks an older usage answer', async () => {
  const fake = fakeClaude(usageAnswer(97, 30));
  let now = Date.parse('2026-12-27T05:00:00Z');
  const limits = new Limits({ cliPath: () => fake.executable, now: () => now });
  await limits.get('claude');
  limits.observeClaude({ status: 'rejected', rateLimitType: 'five_hour', resetsAt: Date.parse('2026-12-27T08:30:00Z') / 1000 });
  assert.equal((await limits.get('claude', { force: true })).status, 'exhausted');
  now += 5 * 60000 + 1; fake.reply(usageAnswer(2, 30));
  assert.equal((await limits.get('claude')).status, 'available', 'after 5 minutes the answer counts again, for example after a reset');
});

test('limits: without a usage answer, Claude keeps the events, and does not ask again at once', async () => {
  const fake = fakeClaude(null);
  let now = Date.parse('2026-12-27T05:00:00Z');
  const limits = new Limits({ cliPath: () => fake.executable, now: () => now });
  const first = await limits.get('claude');
  assert.deepEqual([first.status, first.windows], ['unknown', []]);
  assert.ok(!JSON.stringify(first).includes('private'));
  limits.observeClaude({ status: 'allowed', rateLimitType: 'five_hour', utilization: 0.4, resetsAt: now / 1000 + 3600 });
  await limits.get('claude');
  assert.equal(fake.runs().length, 1);
  now += 120001;
  assert.equal((await limits.get('claude')).windows[0].used, 40, 'the event still counts');
  assert.equal(fake.runs().length, 2);
  fake.reply({ subscription_type: null, rate_limits_available: false, rate_limits: null });
  const signedOut = await limits.get('claude', { force: true });
  assert.deepEqual([signedOut.status, signedOut.windows], ['unknown', []]);
  assert.match(signedOut.note, /sign-in/);
});

test('limits: a full week of one Claude model family stops only that family', async () => {
  const { planUse } = require('../electron/overseer');
  const at = new Date(Date.now() + 86400000).toISOString(), window = utilization => ({ utilization, resets_at: at });
  const fake = fakeClaude(usageAnswer(10, 40, { five_hour: window(10), seven_day: window(40), seven_day_opus: window(100), model_scoped: [{ display_name: 'Fable', ...window(100) }, { display_name: 'Other', ...window(100) }, { display_name: 'Haiku', utilization: 'x' }] }));
  const reading = await new Limits({ cliPath: () => fake.executable }).get('claude');
  assert.deepEqual(reading.windows.map(w => [w.id, w.label]), [['five_hour', 'Session (5 hours)'], ['seven_day', 'Week'], ['seven_day_opus', 'Week, Opus'], ['seven_day_fable', 'Week, Fable']]);
  assert.equal(reading.status, 'available');
  assert.deepEqual(['claude-sonnet-5-6', 'claude-opus-5-6', 'claude-fable-5-2'].map(model => planUse(reading, model)), [40, 100, 100]);
});

test('limits: a banked Codex reset is shown and used once, also after an attempt with no answer', async () => {
  const dir = tmp('orin-codex-reset-'), log = path.join(dir, 'log'), mode = path.join(dir, 'mode');
  fs.writeFileSync(mode, 'silent');
  const fake = script('codex', `
const fs = require('node:fs');
const out = m => process.stdout.write(JSON.stringify(m) + '\\n');
require('node:readline').createInterface({ input: process.stdin }).on('line', line => {
  const m = JSON.parse(line), mode = fs.readFileSync(${JSON.stringify(mode)}, 'utf8'), used = mode === 'done';
  if (m.method === 'initialize') out({ id: m.id, result: {} });
  if (m.method === 'account/rateLimits/read') out({ id: m.id, result: { rateLimits: { planType: 'plus', primary: { usedPercent: used ? 0 : 90, windowDurationMins: 300, resetsAt: 4000000000 } },
    rateLimitResetCredits: { availableCount: used ? 0 : 2, credits: used ? [] : [{ id: 'private-id', status: 'available', expiresAt: 3000000000 }, { id: 'b', status: 'available', expiresAt: 2900000000 }, { id: 'c', status: 'redeemed', expiresAt: 1 }] } } });
  if (m.method === 'account/rateLimitResetCredit/consume') {
    fs.appendFileSync(${JSON.stringify(log)}, m.params.idempotencyKey + '\\n');
    if (mode === 'silent') process.exit(1);
    if (mode === 'reset') fs.writeFileSync(${JSON.stringify(mode)}, 'done');
    out({ id: m.id, result: { outcome: mode === 'reset' ? 'reset' : 'nothingToReset' } });
  }
});
`);
  const limits = new Limits({ cliPath: () => fake });
  const reading = await limits.get('codex');
  assert.deepEqual(reading.resets, { count: 2, expiresAt: 2900000000000 });
  assert.ok(!JSON.stringify(reading).includes('private-id'));
  await assert.rejects(limits.redeem('claude'), /cannot use a reset/);
  await assert.rejects(limits.redeem('codex'), /did not confirm/);
  fs.writeFileSync(mode, 'reset');
  const [a, b] = await Promise.all([limits.redeem('codex'), limits.redeem('codex')]);
  assert.deepEqual([a, b], ['reset', 'reset'], 'a double click is one attempt');
  const after = await limits.get('codex');
  assert.deepEqual([after.windows[0].used, after.resets], [0, undefined], 'the numbers are read again');
  fs.writeFileSync(mode, 'low');
  assert.equal(await limits.redeem('codex'), 'nothingToReset');
  const keys = fs.readFileSync(log, 'utf8').trim().split('\n');
  assert.equal(keys.length, 3);
  assert.equal(keys[0], keys[1], 'a retry has the same key, so it cannot use a second reset');
  assert.notEqual(keys[1], keys[2]);
});
