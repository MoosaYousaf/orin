const test = require('node:test');
const assert = require('node:assert/strict');
const { PendingDecisions } = require('../electron/pending-decisions');
const { Runner } = require('../electron/runner');

const settleApproval = answer => (['allow', 'always', 'deny'].includes(answer) ? answer : 'deny');

test('pending decisions: a request stays in the snapshot until settled, and settles only once', async () => {
  const sent = [];
  const decisions = new PendingDecisions({ send: (channel, value) => sent.push([channel, value]) });
  const { id, decision } = decisions.open({ kind: 'approval', threadId: 't1', request: { server: 'Fake', tool: 'Bash', input: { command: 'rm -rf build' } }, fallback: 'deny', settle: settleApproval });
  assert.deepEqual(sent.map(([c]) => c), ['approval']);
  assert.deepEqual(sent[0][1], decisions.snapshot()[0], 'a reopened window sees exactly what the live event carried');
  assert.equal(decisions.snapshot()[0].tool, 'Bash');
  assert.equal(decisions.resolve(id, 'allow'), true);
  assert.equal(decisions.resolve(id, 'always'), false, 'a second answer does nothing');
  assert.equal(decisions.end(id, 'canceled'), false);
  assert.equal(await decision, 'allow');
  assert.deepEqual(decisions.snapshot(), []);
  assert.deepEqual(sent.filter(([c]) => c === 'approval-done').length, 1);
  const [record] = decisions.history();
  assert.deepEqual([record.outcome, record.tool, record.server, record.threadId], ['allowed', 'Bash', 'Fake', 't1']);
  assert.ok(!JSON.stringify(decisions.history()).includes('rm -rf'), 'the history keeps no tool input');
  // An unknown answer is a denial.
  const other = decisions.open({ kind: 'approval', threadId: 't1', request: {}, fallback: 'deny', settle: settleApproval });
  decisions.resolve(other.id, 'yes please');
  assert.equal(await other.decision, 'deny');
});

test('pending decisions: questions validate answers; run end, expiry, and shutdown use the default answer', async () => {
  const decisions = new PendingDecisions();
  const question = decisions.open({ kind: 'question', threadId: 't1', request: { questions: [{ id: 'q' }] }, fallback: null, settle: a => (a?.q?.length ? a : null) });
  decisions.resolve(question.id, {});
  assert.equal(await question.decision, null);
  assert.equal(decisions.history().at(-1).outcome, 'skipped');

  const a = decisions.open({ kind: 'approval', threadId: 't1', request: {}, fallback: 'deny', settle: settleApproval });
  const b = decisions.open({ kind: 'approval', threadId: 't2', request: {}, fallback: 'deny', settle: settleApproval });
  assert.equal(decisions.endWhere(e => e.threadId === 't1', 'stopped'), 1);
  assert.equal(await a.decision, 'deny');
  assert.deepEqual(decisions.snapshot().map(e => e.threadId), ['t2']);

  const expiring = decisions.open({ kind: 'approval', threadId: 't3', request: {}, fallback: 'deny', settle: settleApproval, expiresAt: Date.now() + 20 });
  assert.equal(await expiring.decision, 'deny');
  assert.equal(decisions.history().at(-1).outcome, 'expired');

  decisions.close();
  assert.equal(await b.decision, 'deny');
  assert.equal(decisions.history().at(-1).outcome, 'shutdown');
  const sent = [];
  decisions.send = (channel) => sent.push(channel);
  const late = decisions.open({ kind: 'approval', threadId: 't4', request: {}, fallback: 'deny', settle: settleApproval });
  assert.equal(await late.decision, 'deny', 'after shutdown no request can wait');
  assert.deepEqual([sent, decisions.snapshot()], [[], []]);
  // A new registry (an app restart) starts empty: no old authorization comes back.
  assert.deepEqual(new PendingDecisions().snapshot(), []);
});

test('pending decisions: unattended work pauses or stops by policy and reports to listeners', async () => {
  const sent = [], events = [];
  const decisions = new PendingDecisions({ send: c => sent.push(c) });
  decisions.subscribe((type, entry, record) => events.push([type, entry.executionId, entry.unattended?.policy, record?.outcome]));
  const stopped = decisions.open({ kind: 'approval', threadId: 't', executionId: 'e1', unattended: { policy: 'stop' }, request: {}, fallback: 'deny', settle: settleApproval });
  assert.equal(await stopped.decision, 'deny');
  assert.deepEqual(sent, [], 'a stop policy never shows a card');
  const paused = decisions.open({ kind: 'approval', threadId: 't', executionId: 'e2', unattended: { policy: 'pause' }, request: {}, fallback: 'deny', settle: settleApproval });
  assert.deepEqual(sent, ['approval']);
  assert.equal(decisions.snapshot()[0].executionId, 'e2');
  decisions.resolve(paused.id, 'allow');
  assert.equal(await paused.decision, 'allow');
  assert.deepEqual(events, [['open', 'e1', 'stop', undefined], ['settle', 'e1', 'stop', 'unattended'], ['open', 'e2', 'pause', undefined], ['settle', 'e2', 'pause', 'allowed']]);
  // A listener that throws cannot break a decision.
  decisions.subscribe(() => { throw new Error('listener'); });
  const next = decisions.open({ kind: 'approval', threadId: 't', request: {}, fallback: 'deny', settle: settleApproval });
  decisions.resolve(next.id, 'deny');
  assert.equal(await next.decision, 'deny');
});

test('pending decisions: the runner asks through the registry, and stop or a second answer cannot approve', async () => {
  const thread = { connectionId: 'demo', allowedTools: [] };
  const sent = [];
  const runner = new Runner({ store: { thread: () => thread, update: (_, patch) => Object.assign(thread, patch) }, send: (c, v) => sent.push([c, v]) });
  const first = runner.ask('t1', { server: 'Fake', name: 'Bash', tool: 'Bash', serverId: 'secret-id', revision: 'r1', input: 'ls' });
  const [view] = runner.decisions.snapshot();
  assert.ok(!('serverId' in view) && !('revision' in view) && !('name' in view), 'grant keys stay in main');
  assert.equal(runner.answer(view.id, 'allow'), true);
  assert.equal(runner.answer(view.id, 'allow'), false);
  assert.equal(await first.decision, 'allow');
  const second = runner.ask('t1', { server: 'Fake', name: 'Bash', tool: 'Bash' });
  runner.stop('t1');
  assert.equal(await second.decision, 'deny');
  const question = runner.question('t1', { questions: [{ question: 'Pick', options: [{ label: 'A' }, { label: 'B' }] }] });
  assert.equal(runner.decisions.snapshot()[0].questions[0].question, 'Pick');
  runner.answer(runner.decisions.snapshot()[0].id, { 0: ['A'] });
  assert.deepEqual(await question.decision, { 0: ['A'] });
  // A scheduled run's requests carry its execution and policy.
  runner.automation = { decisionContext: threadId => (threadId === 'auto' ? { executionId: 'x1', unattended: { policy: 'stop' } } : null) };
  assert.equal(await runner.ask('auto', { server: 'Fake', name: 'Write', tool: 'Write' }).decision, 'deny');
  assert.equal(runner.decisions.history().at(-1).executionId, 'x1');
});

test('an answer after expiry cannot grant permission even before the timer fires', async () => {
  let now = 100;
  const decisions = new PendingDecisions({ now: () => now });
  const request = decisions.open({ kind: 'approval', threadId: 't', fallback: 'deny', expiresAt: 150 });
  now = 150;
  assert.equal(decisions.resolve(request.id, 'always'), false);
  assert.equal(await request.decision, 'deny');
  assert.equal(decisions.history()[0].outcome, 'expired');
});
