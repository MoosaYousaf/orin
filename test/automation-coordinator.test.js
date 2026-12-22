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

function setup({ now = () => Date.now(), limits = () => null, reading = null, workspaces = ['ws1', 'ws2'], dir = fs.mkdtempSync(path.join(os.tmpdir(), 'orin-coordinator-')) } = {}) {
  let id = 0;
  const store = { data: { threads: [], workspaces: workspaces.map(w => ({ id: w })), spend: {} },
    addThread(workspaceId, settings) { const t = { id: `t${++id}`, workspaceId, messages: [], ...settings }; this.data.threads.unshift(t); return t; } };
  const decisions = new PendingDecisions({ now });
  const runner = new FakeRunner(store, decisions);
  const automation = new AutomationStore(dir, { limits, workspaceExists: w => workspaces.includes(w), now });
  const log = new ExecutionLog(path.join(dir, 'executions'), { now });
  const usage = { supports: cli => cli === 'claude' || cli === 'codex', get: async () => reading };
  const coordinator = new Coordinator({ automation, log, runner, store, limits: usage, decisions, now });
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

  // Orin quits.
  s.coordinator.close();
  assert.equal(s.log.get(live.id).state, 'interrupted');
  assert.match(s.log.get(live.id).reason, /Orin quit/);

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
  assert.match(interrupted.reason, /Orin stopped during this execution/);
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
