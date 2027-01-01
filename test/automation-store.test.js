const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { AutomationStore, FREE } = require('../electron/automation/store');
const { ExecutionLog } = require('../electron/automation/executions');
const { VERSION } = require('../electron/automation/schema');

const temp = () => fs.mkdtempSync(path.join(os.tmpdir(), 'orin-automation-'));
const clock = (start = 1_000_000) => { let t = start; return () => ++t; };
const agentInput = (extra = {}) => ({ name: 'Reviewer', connectionId: 'claude-cli', model: 'sonnet', mode: 'ask', instructions: 'Review the diff.', workspaceId: 'ws1', active: true, ...extra });
const routineInput = (agentId, extra = {}) => ({ name: 'Nightly', agentId, workspaceId: 'ws1', prompt: 'Run the tests.', schedule: { kind: 'daily', at: '02:00' }, enabled: true, ...extra });
const read = (dir, kind) => JSON.parse(fs.readFileSync(path.join(dir, `${kind}.json`), 'utf8'));

test('automation store: records save in versioned files, and a credential in the input is never written', () => {
  const dir = temp();
  const store = new AutomationStore(dir, { now: clock() });
  const agent = store.create('agents', agentInput({ apiKey: 'sk-secret-123', env: { ANTHROPIC_API_KEY: 'sk-x' }, headers: { Authorization: 'Bearer t' } }));
  const routine = store.create('routines', routineInput(agent.id, { token: 'ghp_abc' }));
  store.create('workflows', { name: 'Ship', workspaceId: 'ws1', steps: [{ id: 's1', name: 'Test', agentId: agent.id, prompt: 'npm test', secret: 'x' }] });
  for (const kind of ['agents', 'routines', 'workflows']) {
    const file = read(dir, kind);
    assert.equal(file.format, `orin-automation-${kind}`);
    assert.equal(file.version, VERSION);
    assert.equal(file.items.length, 1);
    assert.equal((fs.statSync(path.join(dir, `${kind}.json`)).mode & 0o777), 0o600);
  }
  const all = ['agents', 'routines', 'workflows'].map(k => fs.readFileSync(path.join(dir, `${k}.json`), 'utf8')).join('');
  for (const secret of ['sk-secret-123', 'sk-x', 'Bearer', 'ghp_abc', 'apiKey', 'secret']) assert.ok(!all.includes(secret), `${secret} is not saved`);
  assert.ok(fs.statSync(path.join(dir, 'executions')).isDirectory());
  assert.ok(fs.statSync(path.join(dir, 'memory')).isDirectory());
  // A second store reads the same records back.
  const again = new AutomationStore(dir);
  assert.deepEqual(again.get('routines', routine.id), routine);
  assert.deepEqual(again.warnings, []);
  // Validation errors are plain messages.
  assert.throws(() => store.create('routines', routineInput(agent.id, { schedule: { kind: 'interval', minutes: 5 } })), /15 minutes/);
  assert.throws(() => store.create('routines', routineInput('missing')), /existing agent/);
  assert.throws(() => store.create('routines', routineInput(agent.id, { workspaceId: null })), /workspace/);
});

test('automation store: a malformed file, invalid records, and a newer version never stop startup or lose data', () => {
  const dir = temp();
  fs.writeFileSync(path.join(dir, 'agents.json'), '{not json');
  const good = { id: 'a1', name: 'Kept', connectionId: 'c', mode: 'ask', active: false, createdAt: 5, updatedAt: 5 };
  fs.writeFileSync(path.join(dir, 'workflows.json'), JSON.stringify({ format: 'orin-automation-workflows', version: 1, items: [{ id: 'w1', name: 'Broken', steps: [] }, { id: 'w2' }] }));
  const newer = { format: 'orin-automation-routines', version: VERSION + 1, items: [{ id: 'r1', future: true }] };
  fs.writeFileSync(path.join(dir, 'routines.json'), JSON.stringify(newer));

  const store = new AutomationStore(dir, { now: () => 42 });
  assert.deepEqual(store.list('agents'), []);
  assert.ok(fs.existsSync(path.join(dir, 'agents.json.corrupt-42')), 'the unreadable file is kept as a recovery copy');
  assert.equal(fs.readFileSync(path.join(dir, 'agents.json.corrupt-42'), 'utf8'), '{not json');
  assert.deepEqual(store.list('workflows'), []);
  assert.equal(store.invalid.workflows.length, 2);
  assert.ok(store.readOnly.has('routines'));
  assert.equal(store.warnings.length, 3);

  // Writing elsewhere keeps the invalid records in the file; the newer file is never changed.
  const agent = store.create('agents', { ...good, id: undefined });
  store.create('workflows', { name: 'Ok', steps: [{ id: 's', name: 'S', agentId: agent.id, prompt: 'p' }] });
  assert.equal(read(dir, 'workflows').invalid.length, 2);
  assert.throws(() => store.create('routines', routineInput(agent.id)), /read only/);
  assert.equal(store.detachWorkspace('ws1'), 0);
  assert.deepEqual(read(dir, 'routines'), newer);
  // A duplicate id is kept as invalid, not dropped.
  fs.writeFileSync(path.join(dir, 'agents.json'), JSON.stringify({ format: 'orin-automation-agents', version: 1, items: [good, good] }));
  const reread = new AutomationStore(dir);
  assert.equal(reread.list('agents').length, 1);
  assert.equal(reread.invalid.agents.length, 1);
});

test('automation store: a corrupt file that cannot be moved aside stays unchanged and read only', t => {
  const dir = temp();
  for (const sub of ['executions', 'memory']) fs.mkdirSync(path.join(dir, sub));
  fs.writeFileSync(path.join(dir, 'agents.json'), '{not json');
  fs.writeFileSync(path.join(dir, 'executions', 'x.json'), '{');
  fs.chmodSync(path.join(dir, 'executions'), 0o500);
  fs.chmodSync(dir, 0o500);
  t.after(() => { fs.chmodSync(dir, 0o700); fs.chmodSync(path.join(dir, 'executions'), 0o700); });
  const store = new AutomationStore(dir);
  const log = new ExecutionLog(path.join(dir, 'executions'));
  assert.ok(store.readOnly.has('agents'));
  assert.match(store.warnings.join(' '), /agents could not be read\. The file is unchanged/);
  assert.equal(fs.readFileSync(path.join(dir, 'agents.json'), 'utf8'), '{not json');
  assert.equal(log.warnings.length, 1);
  assert.throws(() => store.create('agents', agentInput()), /read only/);
});

test('automation store: plan limits hold records past the limit and never delete or change them', () => {
  const dir = temp();
  let limits = { activeAgents: null, activeRoutines: null, savedWorkflows: null };
  const store = new AutomationStore(dir, { limits: () => limits, now: clock() });
  const agents = [1, 2, 3].map(n => store.create('agents', agentInput({ name: `A${n}` })));
  const routines = agents.map(a => store.create('routines', routineInput(a.id)));
  store.create('workflows', { name: 'W1', steps: [{ id: 's', name: 'S', agentId: agents[0].id, prompt: 'p' }] });
  store.create('workflows', { name: 'W2', steps: [{ id: 's', name: 'S', agentId: agents[0].id, prompt: 'p' }] });
  const before = ['agents', 'routines', 'workflows'].map(k => fs.readFileSync(path.join(dir, `${k}.json`), 'utf8'));

  limits = FREE; // A downgrade.
  assert.deepEqual(store.list('agents').map(a => !!a.held), [false, true, true], 'the oldest active agent keeps running');
  assert.deepEqual(store.list('routines').map(r => !!r.held), [false, true, true]);
  assert.deepEqual(store.list('workflows').map(w => !!w.held), [false, true]);
  assert.deepEqual(['agents', 'routines', 'workflows'].map(k => fs.readFileSync(path.join(dir, `${k}.json`), 'utf8')), before, 'the downgrade changed no file');
  assert.throws(() => store.create('agents', agentInput()), /plan allows 1 active agent\./);
  assert.throws(() => store.create('workflows', { name: 'W3', steps: [{ id: 's', name: 'S', agentId: agents[0].id, prompt: 'p' }] }), /1 saved workflow/);
  // A held record can still be edited or turned off; turning it on again needs room.
  store.update('routines', routines[2].id, { name: 'Renamed' });
  store.update('routines', routines[1].id, { enabled: false });
  store.update('routines', routines[2].id, { enabled: false });
  assert.throws(() => store.update('routines', routines[1].id, { enabled: true }), /1 active routine/);
  store.create('agents', agentInput({ active: false }));

  limits = { activeAgents: null, activeRoutines: null, savedWorkflows: null }; // An upgrade.
  assert.ok(store.list('agents').every(a => !a.held));
  store.update('routines', routines[1].id, { enabled: true });
});

test('automation store: a removed workspace detaches records, and agents in use are not removed', () => {
  const dir = temp();
  const workspaces = new Set(['ws1', 'ws2']);
  const store = new AutomationStore(dir, { workspaceExists: id => workspaces.has(id), limits: () => null, now: clock() });
  const agent = store.create('agents', agentInput());
  const routine = store.create('routines', routineInput(agent.id));
  assert.throws(() => store.create('agents', agentInput({ workspaceId: 'gone' })), /workspace does not exist/);
  workspaces.delete('ws1');
  assert.equal(store.detachWorkspace('ws1'), 2);
  const detached = store.get('routines', routine.id);
  assert.deepEqual([detached.workspaceId, detached.detachedWorkspace, detached.enabled, detached.prompt], [null, 'ws1', false, 'Run the tests.']);
  assert.throws(() => store.update('routines', routine.id, { enabled: true }), /Choose a workspace/);
  const moved = store.update('routines', routine.id, { workspaceId: 'ws2', enabled: true });
  assert.equal(moved.detachedWorkspace, undefined);
  assert.equal(new AutomationStore(dir).get('agents', agent.id).detachedWorkspace, 'ws1');

  store.saveNote(agent.id, { text: 'Remember the flaky test.' });
  assert.throws(() => store.remove('agents', agent.id), /use this agent/);
  store.remove('routines', routine.id);
  store.remove('agents', agent.id);
  assert.ok(!fs.existsSync(store.memoryFile(agent.id)), 'the agent memory goes with the agent');
});

test('automation store: export holds settings only; import is all or nothing and starts records turned off', () => {
  const source = new AutomationStore(temp(), { limits: () => null, now: clock() });
  const agent = source.create('agents', agentInput());
  source.create('routines', routineInput(agent.id));
  source.create('workflows', { name: 'W', workspaceId: 'ws1', steps: [{ id: 's', name: 'S', agentId: agent.id, prompt: 'p' }] });
  source.saveNote(agent.id, { text: 'private notes' });
  const file = source.export();
  assert.equal(file.format, 'orin-automation-export');
  assert.ok(!JSON.stringify(file).includes('private notes'));

  const target = new AutomationStore(temp(), { limits: () => FREE, workspaceExists: id => id === 'other', now: clock() });
  assert.deepEqual(target.import(file), { agents: 1, routines: 1, workflows: 1 });
  const [imported] = target.list('agents');
  assert.notEqual(imported.id, agent.id);
  assert.equal(imported.active, false);
  assert.equal(imported.workspaceId, null, 'a workspace that is not on this Mac is dropped');
  const [routine] = target.list('routines');
  assert.deepEqual([routine.agentId, routine.enabled], [imported.id, false]);
  assert.equal(target.list('workflows')[0].steps[0].agentId, imported.id);
  // A second import passes the Free workflow limit: nothing is added.
  assert.throws(() => target.import(file), /Nothing was imported/);
  assert.equal(target.list('agents').length, 1);
  assert.throws(() => target.import({ format: 'other' }), /not an Orchestaff automation export/);
  assert.throws(() => target.import({ ...file, workflows: [], routines: [{ ...file.routines[0], agentId: 'unknown' }] }), /not in the file/);
  assert.equal(target.list('routines').length, 1);
});

test('execution log: one file per execution, checked transitions, duplicate keys, and recovery after a restart', () => {
  const dir = temp();
  const log = new ExecutionLog(dir, { now: clock() });
  const base = { source: { kind: 'routine', id: 'r1' }, workspaceId: 'ws1', trigger: { kind: 'schedule', scheduledFor: 1000 } };
  const { record: first, duplicate } = log.create({ ...base, key: 'r1@1000' });
  assert.equal(duplicate, false);
  assert.equal(first.state, 'queued');
  assert.equal(log.create({ ...base, key: 'r1@1000' }).duplicate, true, 'the same scheduled time never runs twice');
  assert.equal(log.create({ ...base, key: 'r1@1000' }).record.id, first.id);
  assert.throws(() => log.update(first.id, { state: 'completed' }), /cannot go from queued to completed/);
  log.update(first.id, { state: 'starting' });
  const running = log.update(first.id, { state: 'running', threadId: 't1' });
  assert.ok(running.startedAt);
  log.update(first.id, { state: 'waiting' });
  log.noteDecision(first.id, { kind: 'approval', tool: 'Bash', outcome: 'allowed' });

  const queued = log.create({ ...base, key: 'r1@2000', trigger: { kind: 'schedule', scheduledFor: 2000 } }).record;
  const done = log.create({ ...base, key: 'r1@3000' }).record;
  log.update(done.id, { state: 'canceled' });
  assert.throws(() => log.update(done.id, { state: 'queued' }), /cannot go from canceled/);

  // A restart: live work becomes interrupted and is never started again; queued work stays queued.
  fs.writeFileSync(path.join(dir, 'broken.json'), '{');
  const after = new ExecutionLog(dir, { now: clock(2_000_000) });
  assert.equal(after.warnings.length, 1);
  const interrupted = after.recover();
  assert.deepEqual(interrupted.map(r => r.id), [first.id]);
  const saved = after.get(first.id);
  assert.deepEqual([saved.state, saved.threadId, saved.decisions.length], ['interrupted', 't1', 1]);
  assert.match(saved.reason, /Review its conversation/);
  assert.ok(saved.endedAt);
  assert.equal(after.get(queued.id).state, 'queued');
  assert.equal(after.create({ ...base, key: 'r1@1000' }).duplicate, true, 'the key survives a restart');
  assert.ok(!JSON.stringify(saved).includes('input'));

  // Pruning keeps unfinished executions and the newest finished ones.
  const small = new ExecutionLog(temp(), { now: clock(), keep: 2 });
  const ids = [1, 2, 3, 4].map(n => small.create({ ...base, trigger: { kind: 'manual' }, key: `k${n}` }).record.id);
  small.update(ids[0], { state: 'canceled' });
  small.update(ids[1], { state: 'canceled' });
  small.create({ ...base, trigger: { kind: 'manual' }, key: 'k5' });
  assert.equal(small.get(ids[0]), null);
  assert.equal(small.get(ids[1]), null);
  assert.ok(small.get(ids[2]) && small.get(ids[3]), 'queued executions are never pruned');
});

test('failed saves never activate unsaved routines or modify the running configuration', () => {
  const dir = temp(), store = new AutomationStore(dir);
  const agent = store.create('agents', agentInput());
  fs.mkdirSync(path.join(dir, 'routines.json'));
  assert.throws(() => store.create('routines', routineInput(agent.id)));
  assert.deepEqual(store.list('routines'), []);
  store.readOnly.add('agents');
  assert.throws(() => store.update('agents', agent.id, { mode: 'full' }), /read only/);
  assert.deepEqual(store.get('agents', agent.id), agent);
  assert.throws(() => store.remove('agents', agent.id), /read only/);
  assert.deepEqual(store.get('agents', agent.id), agent);
});

test('future formats survive changes to the collection layout and execution states', () => {
  const dir = temp();
  const data = { format: 'orin-automation-agents', version: VERSION + 1, rows: [] };
  fs.writeFileSync(path.join(dir, 'agents.json'), JSON.stringify(data));
  const store = new AutomationStore(dir);
  assert.ok(store.readOnly.has('agents'));
  assert.deepEqual(read(dir, 'agents'), data);
  const file = path.join(dir, 'executions', 'x.json');
  fs.writeFileSync(file, JSON.stringify({ format: 'orin-automation-execution', version: VERSION + 1, id: 'x', key: 'r@100', state: 'future' }));
  const log = new ExecutionLog(path.dirname(file));
  assert.ok(fs.existsSync(file));
  assert.equal(log.create({ key: 'r@100' }).duplicate, true);
});

test('a burst of manual runs cannot prune the latest scheduled key and cause a replay', () => {
  const dir = temp(), log = new ExecutionLog(dir, { now: clock(), keep: 1 });
  const base = { source: { kind: 'routine', id: 'r' }, workspaceId: 'w' };
  const scheduled = { ...base, key: 'r@1000', trigger: { kind: 'schedule', scheduledFor: 1000 } };
  log.update(log.create(scheduled).record.id, { state: 'canceled' });
  log.create({ ...base, key: 'manual', trigger: { kind: 'manual' } });
  assert.equal(new ExecutionLog(dir).create(scheduled).duplicate, true);
});

test('failed import rolls back earlier collections and rejects repeated IDs', () => {
  const source = new AutomationStore(temp());
  source.create('routines', routineInput(source.create('agents', agentInput()).id));
  const file = source.export();
  const dir = temp(), target = new AutomationStore(dir);
  assert.throws(() => target.import({ ...file, agents: [...file.agents, ...file.agents] }), /duplicate/);
  fs.mkdirSync(path.join(dir, 'routines.json'));
  assert.throws(() => target.import(file));
  assert.deepEqual(target.list('agents'), []);
  assert.deepEqual(new AutomationStore(dir).list('agents'), []);
});

test('advanced schedules are canonical, validated and preserved without granting write access', () => {
  const dir = temp();
  let access = {};
  const store = new AutomationStore(dir, { advancedSchedule: () => access });
  const a = store.create('agents', agentInput());
  const schedule = { kind: 'advanced', days: [3, 0, 3], times: ['23:59', '00:00', '00:00'], token: 'secret' };
  for (const bad of [{ days: [] }, { days: [7] }, { days: ['0'] }, { times: ['24:00'] }, { times: ['8:00'] }, { times: [] }, { times: Array(25).fill('00:00') }]) {
    assert.throws(() => store.create('routines', routineInput(a.id, { schedule: { ...schedule, ...bad } })), /days|times/);
  }
  const r = store.create('routines', routineInput(a.id, { schedule }));
  assert.deepEqual(r.schedule, { kind: 'advanced', days: [0, 3], times: ['00:00', '23:59'] });
  access = null;
  assert.deepEqual(new AutomationStore(dir).get('routines', r.id), r);
  assert.throws(() => store.create('routines', routineInput(a.id, { schedule, enabled: false, advancedScheduling: true })), /Pro/);
  assert.throws(() => store.update('routines', r.id, { schedule: { ...schedule, days: [1] } }), /Pro/);
  store.update('routines', r.id, { name: 'Renamed', schedule, enabled: false });
  assert.throws(() => store.update('routines', r.id, { enabled: true }), /Pro/);
  store.update('routines', r.id, { schedule: { kind: 'manual' }, enabled: true });
});

test('success links reject cycles and missing or cross-workspace targets and survive disabled imports', () => {
  const store = new AutomationStore(temp(), { limits: () => null, advancedSchedule: () => ({}) });
  const a = store.create('agents', agentInput());
  const follow = routineId => ({ kind: 'event', event: 'success', routineId });
  const first = store.create('routines', routineInput(a.id, { schedule: { kind: 'event', event: 'commit' } }));
  const second = store.create('routines', routineInput(a.id, { schedule: follow(first.id) }));
  const third = store.create('routines', routineInput(a.id, { schedule: follow(second.id) }));
  for (const id of [first.id, third.id]) assert.throws(() => store.update('routines', first.id, { schedule: follow(id) }), /itself/);
  assert.throws(() => store.update('routines', first.id, { workspaceId: 'ws2' }), /same workspace/);
  assert.throws(() => store.update('routines', third.id, { schedule: follow('missing') }), /previous routine/);
  assert.throws(() => store.remove('routines', first.id), /follows/);
  const data = store.export();
  data.routines.reverse();
  const free = new AutomationStore(temp());
  free.import(data);
  const [c, b, predecessor] = free.list('routines');
  assert.equal(c.schedule.routineId, b.id);
  assert.equal(b.schedule.routineId, predecessor.id);
  assert.notEqual(predecessor.id, first.id);
  assert.ok(free.list('routines').every(r => !r.enabled));
  assert.throws(() => free.update('routines', predecessor.id, { enabled: true }), /Pro/);
  data.routines[2].schedule = follow(third.id);
  assert.throws(() => free.import(data), /itself/);
  assert.equal(free.list('routines').length, 3);
  store.detachWorkspace('ws1');
  for (const id of [first.id, second.id, third.id]) store.update('routines', id, { workspaceId: 'ws2', enabled: true });
});

test('agents report to one manager, without a loop, also after an import', () => {
  const dir = temp(), store = new AutomationStore(dir, { limits: () => null });
  const chief = store.create('agents', agentInput({ name: 'Chief' }));
  const lead = store.create('agents', agentInput({ name: 'Lead', managerId: chief.id }));
  const worker = store.create('agents', agentInput({ name: 'Worker', managerId: lead.id }));
  assert.ok(!('managerId' in chief));
  for (const id of [chief.id, lead.id, worker.id]) assert.throws(() => store.update('agents', chief.id, { managerId: id }), /itself/);
  assert.throws(() => store.update('agents', worker.id, { managerId: 'missing' }), /existing manager/);
  assert.throws(() => store.remove('agents', lead.id), /report to this agent/);
  assert.equal(new AutomationStore(dir).get('agents', worker.id).managerId, lead.id);
  const data = store.export();
  data.agents.reverse();
  const other = new AutomationStore(temp());
  other.import(data);
  const by = name => other.list('agents').find(a => a.name === name);
  assert.equal(by('Worker').managerId, by('Lead').id);
  assert.equal(by('Lead').managerId, by('Chief').id);
  assert.notEqual(by('Chief').id, chief.id);
  data.agents.find(a => a.name === 'Chief').managerId = worker.id;
  assert.throws(() => other.import(data), /itself/);
  assert.ok(!('managerId' in store.update('agents', lead.id, { managerId: null })));
  store.remove('agents', worker.id);
});

test('executions: records of the same millisecond keep their order after a restart', () => {
  const dir = temp(), options = { now: () => 1_000_000 }, log = new ExecutionLog(dir, options);
  for (let i = 0; i < 12; i++) log.create({ key: `k${i}`, source: { kind: 'routine', id: 'r' }, workspaceId: 'w', trigger: { kind: 'manual' } });
  const order = log.list().map(r => r.key);
  assert.deepEqual(order, Array.from({ length: 12 }, (_, i) => `k${i}`));
  // The files load in the order of their random names.
  assert.deepEqual(new ExecutionLog(dir, options).list().map(r => r.key), order);
});
