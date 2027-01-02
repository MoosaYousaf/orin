const test = require('node:test');
const assert = require('node:assert/strict');
const { createPolicy } = require('../electron/capabilities');

test('community always uses Free allowances and never reads grants', () => {
  let reads = 0;
  const policy = createPolicy('community', () => { reads++; });
  const state = policy.snapshot();
  assert.equal(state.plan, 'free');
  assert.deepEqual(state.limits, { activeAgents: 1, activeRoutines: 1, savedWorkflows: 1 });
  assert.deepEqual(state.capabilities, {
    advancedScheduling: false, workflowRecovery: false, verificationPipelines: false,
    historicalAnalytics: false, advancedOrchestration: false, agentLearning: false, liveControl: false
  });
  state.capabilities.workflowRecovery = true;
  state.limits.activeAgents = null;
  assert.equal(policy.snapshot().limits.activeAgents, 1);
  for (const key of Object.keys(state.capabilities)) {
    assert.throws(() => policy.execute(key, () => true), /requires Orchestaff Pro/);
  }
  assert.equal(policy.execute('free', () => 'ok'), 'ok');
  assert.equal(reads, 0);
});

test('official access rechecks the local grant for every action and selects only safe fields', () => {
  let now = 100;
  const grant = { plan: 'pro', status: 'trial', validUntil: 110, token: 'private', permissions: ['write'] };
  const policy = createPolicy('official', () => grant, () => now);
  const trial = policy.snapshot();
  assert.equal(trial.status, 'trial');
  assert.equal(trial.plan, 'pro');
  assert.equal(trial.limits.activeAgents, null);
  assert.deepEqual(Object.keys(trial).sort(), ['capabilities', 'edition', 'limits', 'plan', 'status']);
  grant.status = 'active';
  assert.equal(policy.execute('workflowRecovery', () => 42), 42);
  now = 110;
  assert.equal(policy.snapshot().status, 'expired');
  assert.equal(policy.snapshot().plan, 'free');
  assert.throws(() => policy.execute('workflowRecovery', () => 42), /requires Orchestaff Pro/);
  assert.equal(policy.execute('free', () => 1), 1);
});

test('missing, invalid and unavailable grants fail closed for Pro only', () => {
  for (const grant of [undefined, {}, { status: 'trial' }, { plan: 'pro', status: 'active', validUntil: Infinity },
    { plan: 'pro', status: 'expired', validUntil: 999 }, { plan: 'pro', status: 'unknown', validUntil: 999 }]) {
    assert.equal(createPolicy('official', () => grant, () => 1).snapshot().plan, 'free');
  }
  const policy = createPolicy('official', () => { throw new Error('offline'); });
  assert.equal(policy.snapshot().plan, 'free');
  assert.equal(policy.execute('free', () => true), true);
  for (const key of ['', 'constructor', '__proto__', 'toString', 'filesystem', undefined]) {
    assert.throws(() => policy.execute(key, () => 1), /Unknown/);
  }
});

test('counted actions serialize by resource, recover after errors, and recheck after downgrade', async () => {
  const grant = { plan: 'pro', status: 'active', validUntil: 999 };
  const policy = createPolicy('official', () => grant, () => 1);
  let count = 0;
  const gate = Promise.withResolvers();
  const first = policy.execute('activeAgents', async () => { await gate.promise; count++; }, () => count);
  const second = policy.execute('activeAgents', () => count++, () => count);
  await policy.execute('activeRoutines', () => {}, () => 7);
  assert.equal(count, 0);
  grant.status = 'expired';
  gate.resolve();
  await first;
  await assert.rejects(second, /allowance/);
  assert.equal(count, 1);
  await assert.rejects(policy.execute('activeAgents', () => { throw Error('failed'); }, () => 0), /failed/);
  await policy.execute('activeAgents', () => {}, () => 0);
  for (const value of [-1, NaN, 0.5, '0', undefined]) {
    await assert.rejects(policy.execute('savedWorkflows', () => {}, () => value), /Invalid resource/);
  }
});
