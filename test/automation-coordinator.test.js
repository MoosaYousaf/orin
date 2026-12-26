const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { AutomationStore, FREE } = require('../electron/automation/store');
const { ExecutionLog } = require('../electron/automation/executions');
const { Coordinator, latestOccurrence, nextOccurrence, GRACE_MS } = require('../electron/automation/coordinator');
const { PendingDecisions } = require('../electron/pending-decisions');

const MIN = 60 * 1000;
const flush = async (n = 4) => { for (let i = 0; i < n; i++) await new Promise(resolve => setImmediate(resolve)); };
const CONNECTIONS = {
  'claude-code': { connection: { id: 'claude-code', name: 'Claude Code' }, preset: { kind: 'cli', cli: 'claude' } },
  'codex': { connection: { id: 'codex', name: 'Codex' }, preset: { kind: 'cli', cli: 'codex' } },
  'api-1': { connection: { id: 'api-1', name: 'My API', monthlyLimit: 5 }, preset: { kind: 'anthropic' } }
};

// The parts of Runner the coordinator uses. Tests end runs by hand with end().
class FakeRunner {
  constructor(store, decisions) {
    Object.assign(this, { store, decisions });
    this.runs = new Map(); this.tasks = new Map(); this.waiting = new Map(); this.started = []; this.automation = null;
  }
  resolve(id) { if (!CONNECTIONS[id]) throw new Error('Unknown connection.'); return CONNECTIONS[id]; }
  setThreadSettings(threadId, next) { Object.assign(this.store.data.threads.find(t => t.id === threadId), next); }
  start(threadId, { text }) {
    if (this.runs.has(threadId)) throw new Error('This conversation is already running.');
    this.runs.set(threadId, {}); this.started.push({ threadId, text });
  }
  done(threadId) { return this.runs.has(threadId) ? new Promise(resolve => this.waiting.set(threadId, [...(this.waiting.get(threadId) || []), resolve])) : Promise.resolve(null); }
  end(threadId, reply = { id: 'm', parts: [] }) {
    this.runs.delete(threadId);
    this.decisions.endWhere(e => e.threadId === threadId, 'run-ended');
    for (const resolve of this.waiting.get(threadId) || []) resolve(reply);
    this.waiting.delete(threadId);
  }
  stop(threadId) { if (this.runs.has(threadId)) { this.decisions.endWhere(e => e.threadId === threadId, 'stopped'); this.end(threadId, { id: 'm', parts: [], stopped: true }); } }
  // What Runner.ask does for a tool call.
  ask(threadId) {
    return this.decisions.open({ kind: 'approval', threadId, request: { server: 'Claude Code', tool: 'Bash', input: { command: 'git push' } }, fallback: 'deny',
      settle: a => (['allow', 'always', 'deny'].includes(a) ? a : 'deny'), ...this.automation.decisionContext(threadId) });
  }
}

function setup({ check, learning, advancedSchedule, now = () => Date.now(), limits = () => null, reading = null, workspaces = ['ws1', 'ws2'], dir = fs.mkdtempSync(path.join(os.tmpdir(), 'orin-coordinator-')) } = {}) {
  let id = 0;
  const store = { data: { threads: [], workspaces: workspaces.map(w => ({ id: w })), spend: {} },
    addThread(workspaceId, settings) { const t = { id: `t${++id}`, workspaceId, messages: [], ...settings }; this.data.threads.unshift(t); return t; },
    patches: [], patchMessage(threadId, messageId, patch) { this.patches.push({ threadId, messageId, ...patch }); } };
  const decisions = new PendingDecisions({ now });
  const runner = new FakeRunner(store, decisions);
  const automation = new AutomationStore(dir, { advancedSchedule, limits, workspaceExists: w => workspaces.includes(w), now });
  const log = new ExecutionLog(path.join(dir, 'executions'), { now });
  const usage = { supports: cli => cli === 'claude' || cli === 'codex', get: async () => reading };
  const coordinator = new Coordinator({ automation, log, runner, store, limits: usage, decisions, now, ...(check ? { check } : {}), ...(learning ? { learning } : {}) });
  runner.automation = coordinator;
  const agent = (extra = {}) => automation.create('agents', { name: 'Agent', connectionId: 'claude-code', model: 'sonnet', mode: 'auto', instructions: 'You keep CI green.', active: true, ...extra });
  const routine = (agentId, extra = {}) => automation.create('routines', { name: 'Nightly', agentId, workspaceId: 'ws1', prompt: 'Run the tests.', schedule: { kind: 'manual' }, enabled: true, ...extra });
  return { dir, store, decisions, runner, automation, log, coordinator, agent, routine, setReading: value => { reading = value; } };
}

test('schedules: the latest time at or before now, in local time', () => {
  const anchor = new Date(2026, 11, 1, 9, 0).getTime();
  assert.equal(latestOccurrence({ kind: 'interval', minutes: 60 }, anchor, anchor + 30 * MIN), null);
  assert.equal(latestOccurrence({ kind: 'interval', minutes: 60 }, anchor, anchor + 150 * MIN), anchor + 120 * MIN);
  const now = new Date(2026, 11, 20, 1, 30).getTime(); // A Sunday, 01:30.
  assert.equal(latestOccurrence({ kind: 'daily', at: '02:00' }, anchor, now), new Date(2026, 11, 19, 2, 0).getTime());
  assert.equal(latestOccurrence({ kind: 'daily', at: '01:00' }, anchor, now), new Date(2026, 11, 20, 1, 0).getTime());
  assert.equal(latestOccurrence({ kind: 'weekly', day: 3, at: '09:15' }, anchor, now), new Date(2026, 11, 16, 9, 15).getTime());
  assert.equal(latestOccurrence({ kind: 'manual' }, anchor, now), null);
});

test('schedules: the next time after now, in local time, and only for a routine that can run', () => {
  const anchor = new Date(2026, 11, 1, 9, 0).getTime();
  assert.equal(nextOccurrence({ kind: 'interval', minutes: 60 }, anchor, anchor), anchor + 60 * MIN);
  assert.equal(nextOccurrence({ kind: 'interval', minutes: 60 }, anchor, anchor + 60 * MIN), anchor + 120 * MIN, 'a time that is now is not the next one');
  const now = new Date(2026, 11, 20, 1, 30).getTime(); // A Sunday, 01:30.
  assert.equal(nextOccurrence({ kind: 'daily', at: '02:00' }, anchor, now), new Date(2026, 11, 20, 2, 0).getTime());
  assert.equal(nextOccurrence({ kind: 'daily', at: '01:30' }, anchor, now), new Date(2026, 11, 21, 1, 30).getTime());
  assert.equal(nextOccurrence({ kind: 'weekly', day: 0, at: '01:00' }, anchor, now), new Date(2026, 11, 27, 1, 0).getTime(), 'the same weekday, a week later');
  assert.equal(nextOccurrence({ kind: 'weekly', day: 3, at: '09:15' }, anchor, now), new Date(2026, 11, 23, 9, 15).getTime());
  assert.equal(nextOccurrence({ kind: 'manual' }, anchor, now), null);

  const s = setup({ now: () => now });
  const a = s.agent(), r = s.routine(a.id, { schedule: { kind: 'daily', at: '02:00' } });
  const next = () => s.coordinator.nextRun(s.automation.get('routines', r.id));
  assert.equal(next(), new Date(2026, 11, 20, 2, 0).getTime());
  s.automation.update('agents', a.id, { active: false });
  assert.equal(next(), null, 'an agent that is off');
  s.automation.update('agents', a.id, { active: true });
  s.automation.update('routines', r.id, { enabled: false });
  assert.equal(next(), null, 'a routine that is off');
});

test('coordinator: a deleted routine takes its open work with it', async () => {
  const s = setup();
  const a = s.agent(), live = s.routine(a.id), paused = s.routine(a.id, { name: 'Paused', workspaceId: 'ws2' });
  s.setReading({ status: 'exhausted', windows: [] });
  const stuck = s.coordinator.runNow(paused.id);
  await flush();
  assert.equal(s.log.get(stuck.id).state, 'paused');
  s.setReading(null);
  const run = s.coordinator.runNow(live.id);
  await flush();
  assert.equal(s.log.get(run.id).state, 'running');
  for (const r of [live, paused]) { s.automation.remove('routines', r.id); s.coordinator.forgetRoutine(r.id); }
  await flush();
  assert.equal(s.log.get(run.id).state, 'canceled');
  assert.equal(s.log.get(stuck.id).state, 'canceled');
  assert.equal(s.runner.runs.size, 0);
});

test('coordinator: a scheduled time runs once; missed times follow the routine; Free holds the second routine', async () => {
  let t = new Date(2026, 11, 20, 1, 0).getTime();
  let plan = null;
  const s = setup({ now: () => t, limits: () => plan });
  const a = s.agent();
  const nightly = s.routine(a.id, { schedule: { kind: 'daily', at: '02:00' } });
  t += 1000; // The oldest active routine keeps running after a downgrade.
  s.routine(a.id, { name: 'Second', schedule: { kind: 'daily', at: '02:00' } });
  plan = FREE; // A downgrade: Free allows one active routine, so the second one is held, not run.
  assert.deepEqual(s.coordinator.tick(), [], 'a time before the routine was saved never runs');
  t = new Date(2026, 11, 20, 2, 3).getTime();
  const due = s.coordinator.tick();
  assert.equal(due.length, 1, 'the held routine does not queue');
  const [first] = due;
  assert.equal(first.source.id, nightly.id);
  assert.equal(first.key, `${nightly.id}@${new Date(2026, 11, 20, 2, 0).getTime()}`);
  assert.deepEqual(s.coordinator.tick(), [], 'the same time never queues twice');
  await flush();
  assert.equal(s.runner.started.length, 1);
  assert.equal(s.runner.started[0].text, 'You keep CI green.\n\nRun the tests.');
  const thread = s.store.data.threads[0];
  assert.deepEqual(thread.automation, { routineId: nightly.id, executionId: first.id });
  assert.equal(s.log.get(first.id).state, 'running');
  s.runner.end(thread.id);
  await flush();
  assert.equal(s.log.get(first.id).state, 'completed');
  assert.equal(s.log.get(first.id).replyId, 'm');
  assert.equal(s.log.get(first.id).agentId, nightly.agentId);
  assert.deepEqual(s.coordinator.tick(), [], 'a finished time does not run again');

  // The Mac slept through the next 02:00. skip: nothing runs late. once: the latest missed time runs once.
  t = new Date(2026, 11, 21, 7, 0).getTime();
  assert.deepEqual(s.coordinator.tick(), []);
  s.automation.update('routines', nightly.id, { missed: 'once' });
  t = new Date(2026, 11, 22, 8, 0).getTime();
  const [late] = s.coordinator.tick();
  assert.equal(late.trigger.scheduledFor, new Date(2026, 11, 22, 2, 0).getTime());
  assert.equal(s.coordinator.tick().length, 0);
});

test('coordinator: one automated execution per workspace and provider; conversations in the workspace come first', async () => {
  const s = setup();
  const claude = s.agent();
  const codex = s.agent({ name: 'Codex agent', connectionId: 'codex' });
  const r1 = s.routine(claude.id, { name: 'One' });
  const r2 = s.routine(codex.id, { name: 'Two' });
  const r3 = s.routine(codex.id, { name: 'Three', workspaceId: 'ws2' });
  const e1 = s.coordinator.runNow(r1.id);
  const e2 = s.coordinator.runNow(r2.id);
  const e3 = s.coordinator.runNow(r3.id);
  await flush();
  assert.deepEqual([e1, e2, e3].map(e => s.log.get(e.id).state), ['running', 'queued', 'running'], 'same workspace waits; another workspace runs');
  assert.throws(() => s.coordinator.runNow(r1.id), /already queued, running, or paused/);
  s.runner.end(s.log.get(e3.id).threadId);
  s.runner.end(s.log.get(e1.id).threadId);
  await flush();
  assert.equal(s.log.get(e2.id).state, 'running', 'the next one starts when the workspace is free');
  s.runner.end(s.log.get(e2.id).threadId);
  await flush();

  // A conversation of the user runs in ws1: the routine waits until it ends.
  const user = s.store.addThread('ws1', {});
  s.runner.runs.set(user.id, {});
  const e4 = s.coordinator.runNow(r1.id);
  await flush();
  assert.equal(s.log.get(e4.id).state, 'queued');
  s.runner.runs.delete(user.id);
  await s.coordinator.pump();
  await flush();
  assert.equal(s.log.get(e4.id).state, 'running');
});

test('coordinator: spend limits and an exhausted plan pause before dispatch; unknown plan usage does not', async () => {
  const s = setup();
  const api = s.agent({ connectionId: 'api-1', model: 'claude-sonnet-5-5' });
  const routine = s.routine(api.id);
  s.store.data.spend = { 'api-1': { month: require('../electron/spend').month(), usd: 6 } };
  const e1 = s.coordinator.runNow(routine.id);
  await flush();
  const paused = s.log.get(e1.id);
  assert.equal(paused.state, 'paused');
  assert.match(paused.reason, /monthly spend limit/);
  assert.equal(s.runner.started.length, 0);
  s.coordinator.cancel(e1.id);

  const cli = s.agent({ name: 'CLI agent' });
  const cliRoutine = s.routine(cli.id, { name: 'CLI' });
  s.setReading({ status: 'exhausted', windows: [] });
  const e2 = s.coordinator.runNow(cliRoutine.id);
  await flush();
  assert.equal(s.log.get(e2.id).state, 'paused');
  s.setReading({ status: 'unknown', windows: [] });
  s.coordinator.resume(e2.id);
  await flush();
  assert.equal(s.log.get(e2.id).state, 'running', 'unknown usage runs, like a message the user sends');
});

test('coordinator: approvals wait, pause when nobody answers, and resume in the same conversation', async () => {
  let t = new Date(2026, 11, 20, 2, 1).getTime();
  const s = setup({ now: () => t });
  const a = s.agent();
  const created = new Date(2026, 11, 19, 12, 0).getTime();
  t = created;
  const stopper = s.routine(a.id, { schedule: { kind: 'daily', at: '02:00' }, approvals: 'stop' });
  t = new Date(2026, 11, 20, 2, 1).getTime();
  const [scheduled] = s.coordinator.tick();
  await flush();
  const threadId = s.log.get(scheduled.id).threadId;
  const denied = s.runner.ask(threadId);
  assert.equal(await denied.decision, 'deny', 'policy stop: no card, an immediate denial');
  assert.deepEqual(s.decisions.snapshot(), []);
  await flush();
  const paused = s.log.get(scheduled.id);
  assert.equal(paused.state, 'paused');
  assert.match(paused.reason, /set to stop/);
  assert.deepEqual(paused.decisions.map(d => [d.tool, d.outcome]), [['Bash', 'unattended']]);
  assert.ok(!JSON.stringify(paused).includes('git push'), 'the execution keeps no tool input');
  assert.equal(s.coordinator.tick().length, 0, 'a paused routine does not queue the next time');

  // Resume: the same conversation continues, and a person is now expected to answer.
  s.coordinator.resume(scheduled.id);
  await flush();
  assert.equal(s.store.data.threads.filter(th => th.automation?.routineId === stopper.id).length, 1);
  assert.equal(s.runner.started.at(-1).threadId, threadId);
  assert.match(s.runner.started.at(-1).text, /Continue the task/);
  const asked = s.runner.ask(threadId);
  assert.equal(s.log.get(scheduled.id).state, 'waiting');
  assert.equal(s.decisions.snapshot()[0].executionId, scheduled.id);
  assert.ok(s.decisions.snapshot()[0].expiresAt > t);
  s.decisions.resolve(asked.id, 'allow');
  assert.equal(await asked.decision, 'allow');
  assert.equal(s.log.get(scheduled.id).state, 'running');
  s.runner.end(threadId);
  await flush();
  assert.equal(s.log.get(scheduled.id).state, 'completed');
});

test('coordinator: an unanswered request expires and pauses; cancel leaves no queued duplicate', async () => {
  const s = setup();
  const a = s.agent();
  const routine = s.routine(a.id, { approvalMinutes: 1 });
  const execution = s.coordinator.runNow(routine.id);
  await flush();
  const threadId = s.log.get(execution.id).threadId;
  const request = s.runner.ask(threadId);
  assert.equal(s.log.get(execution.id).state, 'waiting');
  s.decisions.end(request.id, 'expired'); // What the expiry timer does.
  await flush();
  assert.equal(s.log.get(execution.id).state, 'paused');
  assert.match(s.log.get(execution.id).reason, /waited longer/);

  const again = s.coordinator.runNow(s.routine(a.id, { name: 'Other', workspaceId: 'ws2' }).id);
  await flush();
  assert.equal(s.log.get(again.id).state, 'running');
  assert.equal(s.coordinator.cancel(again.id), true);
  await flush();
  assert.equal(s.log.get(again.id).state, 'canceled');
  assert.equal(s.coordinator.cancel(execution.id), true);
  assert.deepEqual(s.log.list({ states: ['queued', 'starting', 'running', 'waiting', 'paused'] }), [], 'nothing is left in the queue');
});

test('coordinator: a restart interrupts live work and never starts it again; queued work still runs', async () => {
  let t = new Date(2026, 11, 20, 2, 1).getTime();
  const s = setup({ now: () => t });
  const a = s.agent();
  const busy = s.routine(a.id, { name: 'Busy' });
  t = new Date(2026, 11, 19, 12, 0).getTime();
  const daily = s.routine(a.id, { name: 'Daily', schedule: { kind: 'daily', at: '02:00' } });
  t = new Date(2026, 11, 20, 2, 1).getTime();
  const live = s.coordinator.runNow(busy.id);
  await flush();
  const [queued] = s.coordinator.tick(); // Waits for ws1.
  const manual = s.coordinator.runNow(s.routine(a.id, { name: 'Later' }).id);
  await flush();
  assert.deepEqual([live, queued, manual].map(e => s.log.get(e.id).state), ['running', 'queued', 'queued']);

  // Orchestaff quits.
  s.coordinator.close();
  assert.equal(s.log.get(live.id).state, 'interrupted');
  assert.match(s.log.get(live.id).reason, /Orchestaff quit/);

  // Next launch, an hour later: nothing that started runs again. The scheduled time is past its grace period.
  t += 60 * MIN;
  const next = setup({ now: () => t, dir: s.dir });
  next.coordinator.recover();
  assert.equal(next.log.get(live.id).state, 'interrupted');
  assert.equal(next.log.get(queued.id).state, 'canceled');
  assert.equal(next.log.get(manual.id).state, 'queued');
  await next.coordinator.pump();
  await flush();
  assert.equal(next.log.get(manual.id).state, 'running');
  assert.equal(next.runner.started.length, 1, 'only the work that never started runs');
  assert.equal(next.coordinator.tick().length, 0, `the missed ${daily.name} time stays skipped (grace ${GRACE_MS / MIN} min)`);
});

test('coordinator: a crash between steps is found at the next launch', () => {
  const s = setup();
  const routine = s.routine(s.agent().id);
  const { record } = s.coordinator.submit(routine, { kind: 'manual' }, 'crash-test');
  s.log.update(record.id, { state: 'starting' });
  const next = setup({ dir: s.dir });
  const [interrupted] = next.coordinator.recover();
  assert.equal(interrupted.id, record.id);
  assert.match(interrupted.reason, /Orchestaff stopped during this execution/);
});

test('startup drains existing queued work even when no schedule is due', async t => {
  const s = setup();
  const r = s.routine(s.agent().id);
  const { record } = s.coordinator.submit(r, { kind: 'manual' }, 'before-restart');
  const next = setup({ dir: s.dir });
  t.after(() => next.coordinator.close());
  next.coordinator.recover();
  next.coordinator.start();
  await flush();
  assert.equal(next.log.get(record.id).state, 'running');
});

test('workspace and saved settings are rechecked after an asynchronous plan read', async () => {
  for (const change of ['busy', 'disabled']) {
    const s = setup();
    const a = s.agent();
    const routine = s.routine(a.id);
    const gate = Promise.withResolvers();
    s.coordinator.limits.get = () => gate.promise;
    const e = s.coordinator.runNow(routine.id);
    await flush();
    if (change === 'busy') s.runner.runs.set(s.store.addThread('ws1', {}).id, {});
    else s.automation.update('agents', a.id, { active: false });
    gate.resolve(null);
    await flush();
    assert.equal(s.runner.started.length, 0);
    assert.equal(s.log.get(e.id).state, change === 'busy' ? 'queued' : 'canceled');
  }
});

test('resuming a paused run never silently replays the task after conversation deletion', async () => {
  const s = setup();
  const e = s.coordinator.runNow(s.routine(s.agent().id).id);
  await flush();
  s.decisions.end(s.runner.ask(s.log.get(e.id).threadId).id, 'expired');
  await flush();
  s.store.data.threads = [];
  s.coordinator.resume(e.id);
  await flush();
  assert.equal(s.runner.started.length, 1);
  assert.equal(s.log.get(e.id).state, 'canceled');
});

const custom = { kind: 'advanced', days: [1, 2], times: ['09:00', '16:00'] };
const commit = { kind: 'event', event: 'commit' };

test('advanced times use the live provider, existing grace period and durable dedupe keys', async () => {
  let t = 1_000_000, due = t + MIN;
  const provider = {
    next(schedule, after) { assert.deepEqual(schedule, custom); assert.equal(after, t); return due; },
    latest(schedule, now) { assert.deepEqual(schedule, custom); assert.equal(now, t); return due; }
  };
  const options = { now: () => t, advancedSchedule: () => provider };
  const s = setup(options);
  const r = s.routine(s.agent().id, { schedule: custom });
  assert.equal(s.coordinator.nextRun(r), due);
  assert.deepEqual(s.coordinator.tick(), [], 'a future result is ignored');
  t = due;
  assert.equal(s.coordinator.nextRun(r), null, 'next must be strictly later');
  const [first] = s.coordinator.tick();
  assert.equal(first.key, r.id + '@' + due);
  await flush();
  s.runner.end(s.runner.started[0].threadId);
  await flush();
  const again = setup({ ...options, dir: s.dir });
  assert.deepEqual(again.coordinator.tick(), []);
  due += MIN;
  t = due + GRACE_MS + 1;
  assert.deepEqual(again.coordinator.tick(), []);
  again.automation.update('routines', r.id, { missed: 'once' });
  assert.deepEqual(again.coordinator.tick(), [], 'an edit never backfills an old occurrence');
  due = t + MIN;
  t = due + GRACE_MS + 1;
  assert.equal(again.coordinator.tick().length, 1);
  provider.next = () => { throw Error('offline'); };
  assert.equal(again.coordinator.nextRun(r), null);
});

test('access expiring during a budget check cancels scheduled work and leaves manual runs available', async () => {
  let t = 1_000_000;
  let scheduler = { latest: () => t, next: () => t + MIN };
  const s = setup({ now: () => t, advancedSchedule: () => scheduler });
  const r = s.routine(s.agent().id, { schedule: custom });
  t += MIN;
  const [run] = s.coordinator.tick();
  scheduler = null;
  await flush();
  assert.equal(s.log.get(run.id).state, 'canceled');
  assert.equal(s.runner.started.length, 0);
  t += MIN;
  assert.equal(s.coordinator.nextRun(r), null);
  assert.deepEqual(s.coordinator.tick(), []);
  s.coordinator.runNow(r.id);
  await flush();
  assert.equal(s.runner.started.length, 1);
});

test('local events use the provider, workspace and durable identity and only successful runs trigger followers', async () => {
  const events = [];
  const s = setup({ advancedSchedule: () => ({
    matches(schedule, event) { events.push(event); return schedule.event === event.event && schedule.routineId === event.routineId; }
  }) });
  const a = s.agent();
  const first = s.routine(a.id, { schedule: commit });
  s.routine(a.id, { schedule: commit, workspaceId: 'ws2' });
  const second = s.routine(a.id, { schedule: { kind: 'event', event: 'success', routineId: first.id } });
  assert.equal(s.coordinator.nextRun(first), null);
  assert.deepEqual(s.coordinator.tick(), []);
  const [run] = s.coordinator.onEvent('ws1', { event: 'commit' }, 'sha1');
  assert.equal(run.source.id, first.id);
  await flush();
  s.runner.end(s.runner.started[0].threadId, { error: 'failed' });
  await flush();
  assert.equal(s.log.list().length, 1);
  assert.deepEqual(s.coordinator.onEvent('ws1', { event: 'commit' }, 'sha1'), []);
  s.coordinator.onEvent('ws1', { event: 'commit' }, 'sha2');
  await flush();
  s.runner.end(s.runner.started[1].threadId);
  await flush();
  assert.equal(s.runner.started.length, 3);
  const [follower] = s.log.list({ states: ['running'] });
  assert.equal(follower.source.id, second.id);
  assert.deepEqual(follower.trigger.event, { event: 'success', routineId: first.id });
  assert.ok(events.some(e => e.event === 'success'));
  assert.deepEqual(s.coordinator.onEvent('ws1', { event: 'pullRequest' }, 'pr1'), []);
});

test('event runs recheck access on resume and on restart, including changes to a basic schedule', async () => {
  const provider = { matches: () => true };
  for (const change of ['resume', 'restart', 'edit']) {
    let current = provider;
    const s = setup({ advancedSchedule: () => current, reading: { status: 'exhausted' } });
    const r = s.routine(s.agent().id, { schedule: { kind: 'event', event: 'pullRequest' } });
    if (change !== 'resume') s.runner.tasks.set(s.store.addThread('ws1', {}).id, {});
    const [e] = s.coordinator.onEvent('ws1', { event: 'pullRequest' }, 'pr1');
    await flush();
    current = null;
    if (change === 'edit') s.automation.update('routines', r.id, { schedule: { kind: 'manual' } });
    const next = change === 'resume' ? s : setup({ dir: s.dir });
    if (change === 'resume') {
      s.setReading(null);
      s.coordinator.resume(e.id);
    } else {
      next.coordinator.recover();
      next.coordinator.tick();
    }
    await flush();
    assert.equal(next.log.get(e.id).state, 'canceled');
    assert.equal(next.runner.started.length, 0);
  }
});

test('an orphan on disk cannot block edits or successful chains in unrelated routines', async () => {
  const advancedSchedule = () => ({ matches: (schedule, event) => schedule.routineId === event.routineId });
  const s = setup({ advancedSchedule });
  const a = s.agent();
  const first = s.routine(a.id);
  const following = { kind: 'event', event: 'success', routineId: first.id };
  const follower = s.routine(a.id, { schedule: following });
  const orphan = s.routine(a.id, { schedule: following });
  const file = path.join(s.dir, 'routines.json');
  const data = JSON.parse(fs.readFileSync(file, 'utf8'));
  data.items.find(r => r.id === orphan.id).schedule.routineId = 'gone';
  fs.writeFileSync(file, JSON.stringify(data));
  const next = setup({ dir: s.dir, advancedSchedule });
  next.automation.update('routines', first.id, { name: 'Renamed' });
  next.coordinator.runNow(first.id);
  await flush();
  next.runner.end(next.runner.started[0].threadId);
  await flush();
  assert.deepEqual(next.log.list({ states: ['running'] }).map(e => e.source.id), [follower.id]);
});

test('an edit to an advanced schedule cancels a stale queued time', async () => {
  let t = 1_000_000;
  const s = setup({ now: () => t, advancedSchedule: () => ({ latest: () => t }) });
  const r = s.routine(s.agent().id, { schedule: custom });
  t += MIN;
  const [run] = s.coordinator.tick();
  s.automation.update('routines', r.id, { schedule: { ...custom, days: [5] } });
  await flush();
  assert.equal(s.log.get(run.id).state, 'canceled');
  assert.equal(s.runner.started.length, 0);
});

test('manual recovery keeps the failure, continues only the original conversation and checks access at dispatch', async () => {
  const { coordinator, runner, routine, agent, store, log } = setup();
  const r = routine(agent().id);
  const first = coordinator.runNow(r.id);
  await flush();
  const thread = store.data.threads[0];
  const error = { id: 'failed-reply', error: 'Offline' };
  thread.messages.push({ role: 'user', id: 'request' }, error);
  runner.end(thread.id, error);
  await flush();
  assert.throws(() => coordinator.recoverRun(first.id, 'continue'), /Pro/);
  coordinator.recovery = () => 'Verify the previous work first.';
  assert.throws(() => coordinator.recoverRun(first.id, 'unknown'), /recovery/);
  const next = coordinator.recoverRun(first.id, 'continue');
  assert.throws(() => coordinator.recoverRun(first.id, 'retry'), /already/);
  await flush();
  assert.equal(log.get(first.id).state, 'failed');
  assert.equal(log.get(next.id).trigger.recovery.from, first.id);
  assert.deepEqual(runner.started[1], { threadId: thread.id, text: coordinator.recovery() });
  const failure = { id: 'second', error: 'Again' };
  thread.messages.push(failure);
  runner.end(thread.id, failure);
  await flush();
  thread.messages.push({ id: 'later' });
  assert.throws(() => coordinator.recoverRun(next.id, 'continue'), /conversation/);
  const retry = coordinator.recoverRun(next.id, 'retry');
  coordinator.recovery = () => null;
  await flush();
  assert.equal(log.get(retry.id).state, 'canceled');
  assert.equal(runner.started.length, 2);
});

test('retry after interruption starts a new conversation and never silently falls back from Continue', async () => {
  const { coordinator, runner, routine, agent, store, log } = setup();
  coordinator.recovery = () => 'Continue safely';
  const run = coordinator.runNow(routine(agent().id).id);
  await flush();
  const original = runner.started[0];
  runner.end(original.threadId, { error: 'failed' });
  log.recover();
  await flush();
  assert.equal(log.get(run.id).state, 'interrupted');
  store.data.threads.length = 0;
  assert.throws(() => coordinator.recoverRun(run.id, 'continue'), /conversation/);
  const retry = coordinator.recoverRun(run.id, 'retry');
  await flush();
  assert.equal(log.get(retry.id).state, 'running');
  assert.notEqual(runner.started[1].threadId, original.threadId);
  assert.equal(runner.started[1].text, original.text);
});

// A chief with one manager (Engineering) and one specialist (Legal). Engineering leads Builder.
function company(options) {
  const s = setup(options);
  const chief = s.agent({ name: 'Chief', instructions: 'You run the company.' });
  const engineering = s.agent({ name: 'Engineering', managerId: chief.id });
  const legal = s.agent({ name: 'Legal', managerId: chief.id, instructions: 'You read contracts.' });
  const builder = s.agent({ name: 'Builder', managerId: engineering.id });
  const routine = s.routine(chief.id, { prompt: 'Ship the release.' });
  const block = tasks => 'Plan.\n\n```orin-delegate\n' + JSON.stringify(tasks) + '\n```';
  // Ends the only live run with this text and lets the next one start.
  const reply = async text => {
    const [threadId] = s.runner.runs.keys();
    const message = { id: `r${s.runner.started.length}`, parts: [{ type: 'text', text }] };
    s.store.data.threads.find(t => t.id === threadId).messages.push(message);
    s.runner.end(threadId, message);
    await flush(12);
  };
  const states = () => s.log.list().map(e => e.state);
  return { ...s, chief, engineering, legal, builder, routine, block, reply, states };
}

test('teams: work goes down the hierarchy, the results come back up, and only then is the routine done', async () => {
  const s = company();
  const events = [];
  s.coordinator.onEvent = (workspaceId, event) => events.push(event.event);
  s.coordinator.runNow(s.routine.id);
  await flush(8);
  const [first] = s.runner.started;
  assert.match(first.text, /You run the company\.[\s\S]*Ship the release\.[\s\S]*## Your team/);
  assert.ok(first.text.includes(s.engineering.id) && first.text.includes(s.legal.id));
  assert.ok(!first.text.includes(s.builder.id), 'a manager sees only its direct reports');

  await s.reply(s.block([{ agent: s.engineering.id, task: 'Build it.' }, { agent: s.legal.id, task: 'Check the license.' }]));
  assert.equal(s.runner.runs.size, 1, 'one task at a time in a workspace');
  assert.match(s.runner.started[1].text, /Build it\.[\s\S]*## Your team/);
  assert.throws(() => s.coordinator.runNow(s.routine.id), /already queued/);

  await s.reply(s.block([{ agent: s.builder.id, task: 'Write the code.' }]));
  assert.match(s.runner.started[2].text, /You read contracts\.\n\nCheck the license\.$/, 'an agent with no reports gets no team text');
  await s.reply('The license is fine.');
  assert.match(s.runner.started[3].text, /Write the code\.$/);
  await s.reply('Code written.');
  assert.equal(s.runner.started[4].threadId, s.runner.started[1].threadId, 'the manager continues in its own conversation');
  assert.match(s.runner.started[4].text, /### Builder: completed[\s\S]*Code written\./);
  await s.reply('Engineering is done.');
  assert.equal(s.runner.started[5].threadId, first.threadId);
  assert.match(s.runner.started[5].text, /### Engineering: completed[\s\S]*Engineering is done\.[\s\S]*### Legal: completed[\s\S]*The license is fine\./);
  assert.deepEqual(events, [], 'the routine is not done while the chief checks');
  await s.reply('Released.');
  assert.deepEqual(events, ['success']);
  assert.ok(s.states().every(state => state === 'completed'));
  assert.equal(s.runner.started.length, 6);
});

// Answers each check with the next result, and records what it was asked.
function checks(...answers) {
  const asked = [];
  return { asked, check: () => async job => { asked.push(job); const answer = answers.length > 1 ? answers.shift() : answers[0]; return typeof answer === 'function' ? answer(job) : answer; } };
}
const PASS = { command: 'npm test', tree: 'a', passed: true, code: 0, output: 'ok' };
const FAIL = { command: 'npm test', tree: 'b', passed: false, code: 1, output: '1 failing' };

test('teams: the check runs before a manager gets the results, and a run that ends on a failure is failed', async () => {
  const { asked, check } = checks(FAIL);
  const s = company({ check }), events = [];
  s.coordinator.onEvent = (workspaceId, event) => events.push(event.event);
  s.coordinator.runNow(s.routine.id);
  await flush(8);
  await s.reply(s.block([{ agent: s.legal.id, task: 'One.' }]));
  assert.equal(asked.length, 0, 'a worker alone starts no check');
  await s.reply('All good.');
  assert.equal(asked.length, 1);
  assert.match(s.runner.started[2].text, /All good\.[\s\S]*### The check failed \(exit code 1\)[\s\S]*npm test[\s\S]*1 failing/);
  await s.reply('Everything passed, we are done.');
  assert.equal(asked[1].settled, true, 'the last word of the manager is checked too');
  const last = s.log.list().at(-1);
  assert.equal(last.state, 'failed');
  assert.match(last.reason, /The check failed \(exit code 1\): npm test/);
  assert.equal(last.replyId, 'r3');
  assert.deepEqual(events, [], 'a failed check starts no other routine');
  assert.equal(s.runner.runs.size, 0);
});

test('teams: a failed check can be fixed with another task, and a pass finishes the routine', async () => {
  const { asked, check } = checks(FAIL, PASS);
  const s = company({ check }), events = [];
  s.coordinator.onEvent = (workspaceId, event) => events.push(event.event);
  s.coordinator.runNow(s.routine.id);
  await flush(8);
  await s.reply(s.block([{ agent: s.legal.id, task: 'One.' }]));
  await s.reply('Done.');
  await s.reply(s.block([{ agent: s.legal.id, task: 'Fix it.' }]));
  assert.equal(asked.length, 1, 'a manager that assigns work is not checked yet');
  await s.reply('Fixed.');
  assert.match(s.runner.started[4].text, /### The check passed/);
  await s.reply('Released.');
  assert.deepEqual(asked[2].last, PASS);
  assert.deepEqual(events, ['success']);
  assert.ok(s.states().every(state => state === 'completed'));
});

test('teams: a manager that breaks the files after a pass does not finish the routine', async () => {
  const { check } = checks(PASS, FAIL);
  const s = company({ check });
  s.coordinator.runNow(s.routine.id);
  await flush(8);
  await s.reply(s.block([{ agent: s.legal.id, task: 'One.' }]));
  await s.reply('Done.');
  await s.reply('I changed one more file.');
  assert.equal(s.states().at(-1), 'failed');
});

test('teams: without a check command the manager is told that nothing was checked', async () => {
  const s = company();
  s.coordinator.runNow(s.routine.id);
  await flush(8);
  await s.reply(s.block([{ agent: s.legal.id, task: 'One.' }]));
  await s.reply('Done.');
  assert.match(s.runner.started[2].text, /### Not checked/);
  await s.reply('Released.');
  assert.ok(s.states().every(state => state === 'completed'));
});

test('teams: a cancel or a quit stops the check, and a restart begins that turn again', async () => {
  const wait = ({ signal }) => new Promise(resolve => signal.addEventListener('abort', () => resolve(null)));
  const s = company({ check: checks(wait).check });
  s.coordinator.runNow(s.routine.id);
  await flush(8);
  await s.reply(s.block([{ agent: s.legal.id, task: 'One.' }]));
  await s.reply('Done.');
  const live = s.log.list().at(-1);
  assert.equal(live.state, 'starting');
  assert.equal(live.checking, true);
  s.coordinator.cancel(live.id);
  await flush(12);
  assert.equal(s.states().at(-1), 'canceled');
  assert.equal(s.coordinator.usesWorkspace('ws1'), false, 'the workspace is free again');

  const t = company({ check: checks(wait).check });
  t.coordinator.runNow(t.routine.id);
  await flush(8);
  await t.reply(t.block([{ agent: t.legal.id, task: 'One.' }]));
  await t.reply('Done.');
  t.coordinator.close();
  await flush(12);
  assert.equal(t.log.list().at(-1).state, 'interrupted');
  assert.equal(t.runner.started.length, 2, 'the manager gets no turn after the quit');
});

test('teams: a failed task goes back to the manager; a canceled task stops the whole team', async () => {
  const s = company();
  s.coordinator.runNow(s.routine.id);
  await flush(8);
  await s.reply(s.block([{ agent: s.legal.id, task: 'Check.' }]));
  s.runner.end(s.runner.started[1].threadId, { id: 'x', parts: [], error: 'No connection' });
  await flush(12);
  assert.match(s.runner.started[2].text, /### Legal: failed[\s\S]*No connection/);
  await s.reply(s.block([{ agent: s.legal.id, task: 'Again.' }, { agent: s.engineering.id, task: 'Build.' }]));
  const live = s.log.list({ states: ['running'] })[0];
  s.coordinator.cancel(live.id);
  await flush(12);
  assert.equal(s.runner.runs.size, 0);
  assert.equal(s.runner.started.length, 4, 'nothing starts after the cancel');
  assert.deepEqual(s.log.list({ states: ['queued', 'running', 'paused'] }), []);
});

test('teams: a block that Orchestaff cannot use fails the run, and the limits hold', async () => {
  const bad = [
    s => 'Go.\n```orin-delegate\n[{"agent":',
    s => s.block('nothing'), s => s.block([]),
    s => s.block([{ agent: s.builder.id, task: 'Skip a level.' }]),
    s => s.block([{ agent: s.legal.id, task: ' ' }]),
    s => s.block(Array.from({ length: 6 }, () => ({ agent: s.legal.id, task: 'Too many.' }))),
    s => s.block([{ agent: s.legal.id, task: 'One.' }]) + '\n' + s.block([{ agent: s.legal.id, task: 'Two.' }])
  ];
  for (const make of bad) {
    const s = company();
    s.coordinator.runNow(s.routine.id);
    await flush(8);
    await s.reply(make(s));
    assert.deepEqual(s.states(), ['failed'], make(s));
  }
  const s = company();
  s.coordinator.runNow(s.routine.id);
  await flush(8);
  for (let guard = 0; s.runner.runs.size && guard < 60; guard++) {
    const text = s.runner.started.at(-1).text, most = Number(text.match(/at most (\d+) tasks/)?.[1] || 0);
    await s.reply(most && text.includes(s.legal.id) ? s.block(Array.from({ length: most }, () => ({ agent: s.legal.id, task: 'More.' }))) : 'Done.');
  }
  assert.equal(s.log.list().filter(e => e.delegation?.task).length, 12, 'a chief that never stops reaches the total limit');
  assert.ok(s.states().every(state => state === 'completed'));
});

test('teams: a restart stops a team with an interrupted part, and gives a finished team back to its manager', async () => {
  const s = company();
  s.coordinator.runNow(s.routine.id);
  await flush(8);
  await s.reply(s.block([{ agent: s.legal.id, task: 'One.' }, { agent: s.engineering.id, task: 'Two.' }]));
  s.coordinator.close();
  const again = setup({ dir: s.dir });
  again.coordinator.recover();
  assert.deepEqual(again.log.list().map(e => e.state), ['completed', 'interrupted', 'canceled']);

  const t = company();
  t.coordinator.runNow(t.routine.id);
  await flush(8);
  await t.reply(t.block([{ agent: t.legal.id, task: 'One.' }]));
  t.coordinator.report = () => {}; // Orchestaff stops between the result and the manager's turn.
  await t.reply('Done.');
  const next = setup({ dir: t.dir });
  next.coordinator.recover();
  assert.equal(next.log.list({ states: ['queued'] })[0]?.delegation.reportOf, t.log.list()[0].id);
});

test('teams: an inactive or held agent gets no work, so a plan with one active agent has no team', async () => {
  let plan = null;
  const s = company({ limits: () => plan });
  plan = FREE;
  s.coordinator.runNow(s.routine.id);
  await flush(8);
  assert.ok(!s.runner.started[0].text.includes('## Your team'));
});

test('coordinator: a run whose connection is gone ends with the reason and does not block the queue', async () => {
  const s = setup();
  const gone = s.routine(s.agent({ connectionId: 'gone' }).id), fine = s.routine(s.agent().id, { name: 'Fine' });
  const a = s.coordinator.runNow(gone.id), b = s.coordinator.runNow(fine.id);
  await flush(8);
  assert.equal(s.log.get(a.id).state, 'canceled');
  assert.match(s.log.get(a.id).reason, /Unknown connection/);
  assert.equal(s.log.get(b.id).state, 'running');
});

test('coordinator: the Mac is needed only for open work or a schedule that can run', async () => {
  const s = setup();
  const a = s.agent(), r = s.routine(a.id);
  assert.equal(s.coordinator.needsMac(), false, 'a manual routine');
  s.coordinator.runNow(r.id);
  await flush(8);
  assert.equal(s.coordinator.needsMac(), true, 'open work');
  s.runner.end(s.runner.started[0].threadId);
  await flush(8);
  assert.equal(s.coordinator.needsMac(), false);
  s.automation.update('routines', r.id, { schedule: { kind: 'daily', at: '02:00' } });
  assert.equal(s.coordinator.needsMac(), true, 'a schedule');
  s.automation.update('agents', a.id, { active: false });
  assert.equal(s.coordinator.needsMac(), false, 'its agent is off');
});

// A routine that goes on by itself (resume: 'continue') needs the recovery access.
const HOUR = 60 * MIN;
const alone = options => { const s = setup(options); s.coordinator.recovery = () => 'Check what already happened, then go on.'; return s; };

test('unattended: a full plan waits for its reset, then the run starts by itself; without the setting it waits for the user', async () => {
  let t = Date.now();
  const s = alone({ now: () => t });
  const a = s.agent();
  const r = s.routine(a.id, { resume: 'continue' });
  const reset = t + 2 * HOUR;
  s.setReading({ status: 'available', windows: [{ id: 'five_hour', used: 95, resetsAt: reset }, { id: 'seven_day', used: 20, resetsAt: t + 90 * HOUR }] });
  const run = s.coordinator.runNow(r.id);
  await flush();
  assert.deepEqual([s.log.get(run.id).state, s.log.get(run.id).resumeAt], ['paused', reset + MIN], 'only the full window counts');
  assert.match(s.log.get(run.id).reason, /by itself/);
  assert.equal(s.coordinator.needsMac(), true);
  t = reset; s.coordinator.tick(); await flush();
  assert.equal(s.log.get(run.id).state, 'paused', 'not before the margin');
  t = reset + MIN; s.setReading({ status: 'stale', windows: [], blocked: true, resetsAt: reset });
  s.coordinator.tick(); await flush();
  assert.equal(s.log.get(run.id).state, 'running', 'a block without current numbers ends with its window');
  assert.match(s.runner.started[0].text, /Run the tests/);
  s.runner.end(s.log.get(run.id).threadId); await flush();

  const waits = s.routine(a.id, { name: 'Waits' });
  s.setReading({ status: 'available', windows: [{ id: 'five_hour', used: 95, resetsAt: t + HOUR }] });
  const other = s.coordinator.runNow(waits.id);
  await flush();
  assert.deepEqual([s.log.get(other.id).state, s.log.get(other.id).resumeAt], ['paused', null]);
  assert.equal(s.coordinator.needsMac(), false);
});

test('unattended: a run that hits its plan limit goes on in its conversation; another error still fails', async () => {
  let t = Date.now();
  const s = alone({ now: () => t });
  const r = s.routine(s.agent().id, { resume: 'continue', approvals: 'stop', missed: 'once', schedule: { kind: 'daily', at: '02:00' } });
  t += 48 * HOUR;
  const [run] = s.coordinator.tick();
  await flush();
  const { threadId } = s.log.get(run.id);
  s.setReading({ status: 'exhausted', windows: [], resetsAt: t + HOUR });
  s.runner.end(threadId, { id: 'm1', parts: [], error: 'Usage limit reached' });
  await flush(8);
  assert.deepEqual([s.log.get(run.id).state, s.log.get(run.id).resumeAt], ['paused', t + HOUR + MIN]);
  t += HOUR + MIN; s.setReading(null);
  s.coordinator.tick(); await flush();
  assert.deepEqual(s.runner.started.at(-1), { threadId, text: 'Check what already happened, then go on.' });
  assert.equal(s.coordinator.decisionContext(threadId).unattended.policy, 'stop', 'nobody is there to answer');
  s.runner.end(threadId, { id: 'm2', parts: [], error: 'Offline' });
  await flush(8);
  assert.equal(s.log.get(run.id).state, 'failed');
  assert.equal(s.coordinator.active(r.id), false);
});

test('unattended: a cancel during the plan check wins', async () => {
  const s = alone();
  const run = s.coordinator.runNow(s.routine(s.agent().id, { resume: 'continue' }).id);
  await flush();
  let answer;
  s.coordinator.limits.get = () => new Promise(resolve => { answer = resolve; });
  s.runner.end(s.log.get(run.id).threadId, { id: 'm', parts: [], error: 'Usage limit reached' });
  await flush();
  s.coordinator.cancel(run.id);
  answer({ status: 'exhausted', windows: [], resetsAt: Date.now() + HOUR });
  await flush();
  assert.equal(s.log.get(run.id).state, 'canceled');
});

test('unattended: work goes on after a restart, at most three times, and only with access', async () => {
  let s = alone();
  const r = s.routine(s.agent().id, { resume: 'continue' });
  const run = s.coordinator.runNow(r.id);
  await flush();
  const thread = s.store.data.threads[0];
  const again = () => { s.coordinator.close(); s = alone({ dir: s.dir }); s.store.data.threads.push(thread); s.coordinator.recover(); };
  for (let i = 1; i <= 3; i++) {
    again();
    assert.equal(s.log.get(run.id).state, 'paused');
    s.coordinator.tick(); await flush();
    assert.deepEqual([s.log.get(run.id).state, s.log.get(run.id).restarts], ['running', i]);
    assert.deepEqual(s.runner.started, [{ threadId: thread.id, text: 'Check what already happened, then go on.' }]);
  }
  again();
  assert.equal(s.log.get(run.id).state, 'interrupted', 'a crash loop ends');

  const free = alone();
  const held = free.coordinator.runNow(free.routine(free.agent().id, { resume: 'continue' }).id);
  await flush();
  free.coordinator.close();
  const next = setup({ dir: free.dir });
  next.coordinator.recover(); next.coordinator.tick(); await flush();
  assert.deepEqual([next.log.get(held.id).state, next.log.get(held.id).resumeAt, next.runner.started.length], ['paused', null, 0]);
});

test('unattended: a crash before the run began starts it from the top; a team keeps its other work', async () => {
  const s = alone();
  const lead = s.agent({ name: 'Lead' });
  const r = s.routine(lead.id, { resume: 'continue' });
  const { record } = s.coordinator.submit(r, { kind: 'manual' }, 'crash');
  s.coordinator.add(record, 'crash@task-0', lead, { parent: record.id, depth: 1, task: 'Other work' });
  s.log.update(record.id, { state: 'starting', attempts: 1 });
  const next = alone({ dir: s.dir });
  next.coordinator.recover();
  assert.equal(next.log.byKey('crash@task-0').state, 'queued', 'the team was not stopped');
  next.coordinator.cancel(next.log.byKey('crash@task-0').id);
  assert.equal(next.log.get(record.id).state, 'canceled', 'a cancel still stops the whole team');

  const one = alone();
  const only = one.coordinator.submit(one.routine(one.agent().id, { resume: 'continue' }), { kind: 'manual' }, 'one').record;
  one.log.update(only.id, { state: 'starting', attempts: 1 });
  const back = alone({ dir: one.dir });
  back.coordinator.recover(); back.coordinator.tick(); await flush();
  assert.match(back.runner.started[0].text, /Run the tests/);
});

// A stand-in for the learning module of the official build: the reply is the list of changes, or not a list at all.
const LEARNING = { prompt: 'Write notes.', read: text => { if (!text.startsWith('[')) return null; try { return JSON.parse(text); } catch { throw new Error('unreadable'); } } };
const saying = value => ({ id: 'm', parts: [{ type: 'text', text: typeof value === 'string' ? value : JSON.stringify(value) }] });
async function runOnce(s, routine, reply) {
  const { id } = s.coordinator.runNow(routine.id);
  await flush();
  const { threadId, text } = s.runner.started.at(-1);
  if (reply) { s.runner.end(threadId, reply); await flush(); }
  return { id, threadId, text, record: () => s.log.get(id) };
}

test('notes: what one run saves, the next run of that workspace reads, and no other workspace', async () => {
  const s = setup({ learning: () => LEARNING });
  const agent = s.agent(), here = s.routine(agent.id), there = s.routine(agent.id, { name: 'Other', workspaceId: 'ws2' });
  s.automation.saveNote(agent.id, { text: 'Use pnpm.' });
  const first = await runOnce(s, here, saying([{ add: 'The checkout tests need Redis.' }]));
  assert.match(first.text, /You keep CI green\.\n\n## Your notes[\s\S]*Use pnpm\.[\s\S]*Run the tests\.\n\nWrite notes\.$/);
  assert.deepEqual([first.record().state, first.record().notes], ['completed', { added: 1, removed: 0 }]);
  assert.equal(s.automation.notes(agent.id)[1].executionId, first.id);
  assert.deepEqual(s.store.patches, [{ threadId: first.threadId, messageId: 'm', memory: { agentId: agent.id, added: 1, removed: 0 } }], 'the reply shows what was saved');
  const other = await runOnce(s, there, saying('Done.'));
  assert.match(other.text, /Use pnpm/);
  assert.doesNotMatch(other.text, /Redis/);
  assert.equal(other.record().notes, undefined);
  assert.match((await runOnce(s, here, saying('Done.'))).text, /\[n2\] \d{4}-\d\d-\d\d: The checkout tests need Redis\./);
});

test('notes: a failed, stopped, or canceled run saves nothing; a bad block leaves the run completed', async () => {
  const s = setup({ learning: () => LEARNING });
  const agent = s.agent(), routine = s.routine(agent.id), fact = saying([{ add: 'A fact.' }]);
  assert.equal((await runOnce(s, routine, { ...fact, error: 'broken' })).record().state, 'failed');
  assert.equal((await runOnce(s, routine, { ...fact, stopped: true })).record().state, 'canceled');
  const live = await runOnce(s, routine);
  s.coordinator.canceling.add(live.id);
  s.runner.end(live.threadId, fact);
  await flush();
  assert.equal(live.record().state, 'canceled');
  const bad = (await runOnce(s, routine, saying('[oops'))).record();
  assert.deepEqual([bad.state, bad.notes], ['completed', { problem: 'unreadable' }]);
  assert.deepEqual(s.store.patches.map(p => p.memory.problem), ['unreadable']);
  s.store.patchMessage = () => { throw new Error('gone'); };
  const secret = (await runOnce(s, routine, saying([{ add: 'Fine.' }, { add: 'The password: hunter22' }]))).record();
  assert.equal(secret.state, 'completed');
  assert.match(secret.notes.problem, /key, a token, or a password/);
  assert.deepEqual(s.automation.notes(agent.id), []);
});

test('notes: without the plan, or with the switch off, a run reads notes and writes none', async () => {
  let access = LEARNING;
  const s = setup({ learning: () => access });
  const agent = s.agent({ learn: false }), routine = s.routine(agent.id), fact = saying([{ add: 'A fact.' }]);
  s.automation.saveNote(agent.id, { text: 'Use pnpm.' });
  const off = await runOnce(s, routine, fact);
  assert.match(off.text, /Use pnpm/);
  assert.doesNotMatch(off.text, /Write notes/);
  s.automation.update('agents', agent.id, { learn: true });
  const live = await runOnce(s, routine);
  assert.match(live.text, /Write notes/);
  access = null; // the plan ends during the run
  s.runner.end(live.threadId, fact);
  await flush();
  assert.equal(live.record().state, 'completed');
  assert.doesNotMatch((await runOnce(s, routine, fact)).text, /Write notes/);
  assert.equal(s.automation.notes(agent.id).length, 1);
});

test('notes: a manager saves after it read the results, not when it assigns, and not when the check failed', async () => {
  for (const passed of [true, false]) {
    const block = id => '```orin-delegate\n' + JSON.stringify([{ agent: id, task: 'Do it.' }]) + '\n```';
    const learning = { prompt: 'Write notes.', read: () => [{ add: 'The team needs Redis.' }] };
    const s = setup({ learning: () => learning, check: () => async () => ({ command: 'npm test', passed, code: passed ? 0 : 1, output: '' }) });
    const chief = s.agent(), worker = s.agent({ name: 'Worker', managerId: chief.id, learn: false }), routine = s.routine(chief.id);
    const first = await runOnce(s, routine, saying(block(worker.id)));
    assert.equal(first.record().notes, undefined);
    assert.deepEqual(s.automation.notes(chief.id), []);
    s.runner.end(s.runner.started.at(-1).threadId, saying('Done.'));
    await flush(8);
    assert.match(s.runner.started.at(-1).text, /The agents finished[\s\S]*Write notes\.$/);
    s.runner.end(s.runner.started.at(-1).threadId, saying('All done.'));
    await flush(8);
    const last = s.log.byKey(`${first.id}@report`);
    assert.deepEqual([last.state, last.notes?.added], passed ? ['completed', 1] : ['failed', undefined]);
    assert.equal(s.automation.notes(chief.id).length, passed ? 1 : 0);
  }
});
