const test = require('node:test');
const assert = require('node:assert/strict');
const loops = require('../electron/run-loop');

// Starts one dispatch as planner.js does.
const start = (loop, task, args = {}) => { const step = loops.step({ loop, target: 60, ...args }); loops.enter(loop, task, step); return step; };
const minutes = n => n * 60000;

test('run loop: one review round, one fix round, one confirmation, then only a serious fault', () => {
  const loop = loops.newLoop('m1'), a = { n: 1 }, b = { n: 2 }, review = { n: 3 };
  assert.equal(start(loop, a).kind, 'build');
  start(loop, b);
  assert.equal(start(loop, review, { review: true, reviewOf: true }).stage, 'review');
  start(loop, { n: 4 }, { review: true, reviewOf: true }); // a second reviewer of the same round
  assert.deepEqual([start(loop, a, { follow: a }).kind, loop.stage], ['fix', 'fix']);
  start(loop, b, { follow: b });
  assert.throws(() => loops.step({ loop, target: 60, follow: a }), /already had its follow-up/);
  assert.equal(start(loop, review, { follow: review, review: true }).stage, 'confirm');
  assert.throws(() => loops.step({ loop, target: 60, follow: a }), /confirmation are done/);
  assert.throws(() => loops.step({ loop, target: 60, follow: a, serious: '  ' }), /confirmation are done/);
  assert.equal(start(loop, a, { follow: a, serious: 'Save loses the file' }).forced, true);
  assert.equal(loop.stage, 'late');
  assert.throws(() => loops.step({ loop, target: 60, review: true, reviewOf: true }), /confirmation are done/);
});

test('run loop: a task has one follow-up in a round, and a cut-off or failed task can go on', () => {
  const loop = loops.newLoop(), task = { n: 1, status: 'done' };
  start(loop, task);
  for (const status of ['stopped', 'failed', 'stopped']) start(loop, task, { follow: { ...task, status } });
  assert.equal(start(loop, task, { follow: task }).forced, false);
  assert.throws(() => loops.step({ loop, target: 60, follow: task }), /Task 1 already had its follow-up/);
  // The next message of the user gives a new allowance.
  assert.equal(loops.step({ loop: loops.newLoop('m2', 2), target: 60, follow: task }).kind, 'build');
});

test('run loop: a review cannot be asked again and again in one round', () => {
  const loop = loops.newLoop(), review = { n: 2, status: 'done' };
  start(loop, { n: 1 });
  start(loop, review, { review: true, reviewOf: true });
  start(loop, review, { follow: review, review: true });
  assert.throws(() => loops.step({ loop, target: 60, follow: review, review: true }), /already had its follow-up/);
});

test('run loop: reading before the change is a study and does not use the review round', () => {
  const loop = loops.newLoop(), study = { n: 1, status: 'done' };
  assert.equal(start(loop, study, { review: true }).kind, 'study');
  assert.equal(loop.stage, 'build');
  start(loop, { n: 2 });
  assert.equal(start(loop, { n: 3 }, { review: true, study: true }).kind, 'study');
  start(loop, { n: 4 }, { review: true });
  assert.equal(loop.stage, 'review');
  assert.throws(() => loops.step({ loop, target: 60, review: true, study: true }), /before the review/);
});

test('run loop: the full check runs once for the same work', () => {
  const loop = loops.newLoop(), check = { n: 2, status: 'done' };
  start(loop, { n: 1 });
  assert.equal(start(loop, check, { check: true }).kind, 'check');
  assert.throws(() => loops.step({ loop, target: 60, check: true }), /already ran/);
  assert.equal(loops.step({ loop, target: 60, follow: { ...check, status: 'stopped' } }).kind, 'check');
  start(loop, { n: 3 });
  assert.equal(loops.step({ loop, target: 60, check: true }).kind, 'check');
});

test('run loop: the time target stops new work, and the hard limit stops all work', () => {
  const loop = loops.newLoop();
  start(loop, { n: 1 });
  loop.ms = minutes(60) - 1;
  assert.equal(loops.step({ loop, target: 60 }).forced, false);
  loop.ms = minutes(60);
  assert.throws(() => loops.step({ loop, target: 60 }), /60-minute target[\s\S]*finish/);
  assert.throws(() => loops.step({ loop, target: 60, review: true }), /60-minute target/);
  assert.equal(loops.step({ loop, target: 60, check: true }).kind, 'check');
  assert.equal(loops.step({ loop, target: 60, serious: 'Data loss' }).forced, true);
  loop.ms = minutes(90);
  for (const args of [{ check: true }, { serious: 'Data loss' }]) assert.throws(() => loops.step({ loop, target: 60, ...args }), /Nothing more can start/);
});

test('run loop: sleep is not awake time, and the report adds up the rounds of each kind', () => {
  assert.deepEqual([loops.awakeMs(4000), loops.awakeMs(-5), loops.awakeMs(minutes(34))], [4000, 0, loops.TICK_MS]);
  const rounds = [{ kind: 'fix', ms: minutes(12) }, { kind: 'build', ms: minutes(25) }, { kind: 'fix', ms: minutes(8) }];
  assert.equal(loops.timingText(rounds), 'build 25 min in 1 round, fixes 20 min in 2 rounds');
});
