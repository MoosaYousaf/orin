const { test } = require('node:test');
const assert = require('node:assert/strict');

const nav = import('../renderer/agents-nav.mjs');
const profile = (id, managerId = null) => ({ id, managerId });
const rowsOf = rows => rows.map(([a, depth]) => [a.id, depth]);

test('agents navigation orders managers and their reports before the next root', async () => {
  const { organization } = await nav;
  const agents = [profile('first', 'lead'), profile('other'), profile('lead'), profile('second', 'lead'), profile('junior', 'first')];
  assert.deepEqual(rowsOf(organization(agents)), [['other', 0], ['lead', 0], ['first', 1], ['junior', 2], ['second', 1]]);
});

test('agents navigation keeps orphaned profiles and breaks cycles without duplicating rows', async () => {
  const { organization } = await nav;
  const agents = [profile('report', 'b'), profile('a', 'b'), profile('orphan', 'missing'), profile('b', 'a'), profile('self', 'self')];
  assert.deepEqual(rowsOf(organization(agents)), [['orphan', 0], ['b', 0], ['report', 1], ['a', 1], ['self', 0]]);
});

test('agents search keeps every manager of a match visible and leaves out unrelated profiles', async () => {
  const { organization } = await nav;
  const agents = [profile('lead'), profile('senior', 'lead'), profile('engineer', 'senior'), profile('other', 'lead')];
  assert.deepEqual(rowsOf(organization(agents, a => a.id.includes('engineer'))), [['lead', 0], ['senior', 1], ['engineer', 2]]);
});

test('overview summary counts actual work and uses the earliest scheduled routine', async () => {
  const { summaryLine } = await nav;
  const executions = [
    { state: 'waiting' }, { state: 'paused' }, { state: 'paused', resumeAt: 123 },
    { state: 'running' }, { state: 'queued' }, { state: 'failed' }
  ];
  const routines = [{ name: 'Later', nextAt: 30 }, { name: 'Manual', nextAt: null }, { name: 'Nightly tests', nextAt: 20 }];
  assert.equal(summaryLine({ executions, routines }, at => `today at ${at}`), '2 need you · 1 working · Next: Nightly tests, today at 20');
  assert.equal(summaryLine({ executions, routines }, at => `today at ${at}`, 3), '3 need you · 1 paused · 1 failed · 1 working · Next: Nightly tests, today at 20');
  assert.equal(summaryLine({ executions, routines }, at => `today at ${at}`, 0), '1 paused · 1 failed · 1 working · Next: Nightly tests, today at 20');
  assert.equal(summaryLine({ executions: [{ state: 'waiting' }], routines: [] }), '1 needs you');
  assert.equal(summaryLine({ executions: [{ state: 'starting' }], routines: [] }), '1 working');
  assert.equal(summaryLine({ executions: [], routines: [{ name: 'Manual', nextAt: null }] }), '');
});

test('Agents resumes a saved destination and only opens a new draft explicitly', async () => {
  const { agentPageTarget } = await nav;
  const last = { part: 'memory', pick: 'agent' };
  assert.deepEqual(agentPageTarget(last, 'runs', 'new'), { part: 'profile', pick: 'new' });
  assert.deepEqual(agentPageTarget(last), last);
  assert.deepEqual(agentPageTarget(last, 'profile', 'saved'), { part: 'profile', pick: 'saved' });
});

test('workspace visibility follows routine and delegated run ownership and counts hidden attention', async () => {
  const { agentWorkspace, organization } = await nav;
  const agents = [profile('manager'), profile('report', 'manager'), profile('outside'), profile('scheduled'), profile('finished')];
  const state = { agents,
    routines: [{ id: 'r', agentId: 'scheduled', workspaceId: 'here' }],
    executions: [
      { workspaceId: 'here', state: 'waiting', agentId: 'manager', delegation: { agentId: 'report' } },
      { workspaceId: 'here', state: 'completed', agentId: 'finished' },
      { workspaceId: 'away', state: 'paused', agentId: 'outside' },
      { workspaceId: 'away', state: 'paused', resumeAt: 100, agentId: 'outside' }
    ]
  };
  const scoped = agentWorkspace(state, 'here');
  assert.deepEqual(rowsOf(organization(agents, scoped.includes)), [['manager', 0], ['report', 1], ['scheduled', 0], ['finished', 0]]);
  assert.equal(scoped.byAgent.get('report')[0].state, 'waiting');
  assert.equal(scoped.byAgent.has('manager'), false);
  assert.equal(scoped.elsewhere, 1);
  assert.equal(agentWorkspace(state, '').elsewhere, 0);
});

test('agent states distinguish unavailable connections, inactive profiles, plan holds, and queued runs', async () => {
  const { agentStatus } = await nav;
  const ready = { ready: true };
  const active = { active: true };
  assert.deepEqual(agentStatus({ active: false }, [], ready), { label: 'Off' });
  assert.deepEqual(agentStatus({ ...active, held: true }, [], ready), { label: 'On hold', detail: 'Active agent plan limit', tone: 'attention' });
  assert.equal(agentStatus(active, [], { ready: false }).detail, 'Connection unavailable');
  assert.equal(agentStatus(active, [], { ...ready, capped: true }).detail, 'Connection unavailable');
  assert.equal(agentStatus(active, [{ state: 'queued' }], ready).label, 'Queued');
  assert.equal(agentStatus(active, [{ state: 'paused', resumeAt: 100 }], ready).label, 'Paused');
  assert.equal(agentStatus(active, [{ state: 'waiting' }], ready).label, '1 needs you');
  assert.equal(agentStatus(active, [{ state: 'running' }], ready).label, 'Working');
});
