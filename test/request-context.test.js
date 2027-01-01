const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const EventEmitter = require('node:events');
const { PassThrough } = require('node:stream');
const acp = require('../electron/providers/copilot-acp');
const { Runner, normalizeQuestions } = require('../electron/runner');
const { PendingDecisions } = require('../electron/pending-decisions');
const { Draft } = require('../electron/draft');

test('FIX 1: ACP choose never falls back to allow_always or reject_always', () => {
  const onlyAlways = [{ optionId: 'a1', kind: 'allow_always' }, { optionId: 'r1', kind: 'reject_always' }];
  assert.deepEqual(acp.choose(onlyAlways, 'allow'), { outcome: 'cancelled' });
  assert.deepEqual(acp.choose(onlyAlways, 'always'), { outcome: 'cancelled' });
  assert.deepEqual(acp.choose(onlyAlways, 'deny'), { outcome: 'cancelled' });

  const onlyOnce = [{ optionId: 'a0', kind: 'allow_once' }, { optionId: 'r0', kind: 'reject_once' }];
  assert.deepEqual(acp.choose(onlyOnce, 'allow'), { outcome: 'selected', optionId: 'a0' });
  assert.deepEqual(acp.choose(onlyOnce, 'deny'), { outcome: 'selected', optionId: 'r0' });
});

test('FIX 1: ACP permissionChoices drops allow when allow_once is missing and buildInput forwards locations and diffs with visible cut notes', () => {
  assert.equal(typeof acp.permissionChoices, 'function');
  assert.deepEqual(acp.permissionChoices([{ optionId: 'a1', kind: 'allow_always' }, { optionId: 'r0', kind: 'reject_once' }]), ['deny']);
  assert.deepEqual(acp.permissionChoices([{ optionId: 'a0', kind: 'allow_once' }, { optionId: 'r0', kind: 'reject_once' }]), ['allow', 'always', 'deny']);

  assert.equal(typeof acp.buildInput, 'function');
  const titleOnly = acp.buildInput({ title: 'Read file', rawInput: 'Read file' });
  assert.equal(titleOnly.hasDetail, false);
  assert.equal(titleOnly.input, undefined);

  const big = 'x'.repeat(9000);
  const withDiff = acp.buildInput({
    title: 'Edit file',
    locations: [{ path: 'a.js', line: 12 }],
    content: [{ type: 'diff', path: 'a.js', oldText: 'old', newText: big }]
  });
  assert.equal(withDiff.hasDetail, true);
  assert.deepEqual(withDiff.input.locations, [{ path: 'a.js', line: 12 }]);
  assert.equal(withDiff.input.diffs[0].path, 'a.js');
  assert.match(withDiff.input.diffs[0].newText, /… \(\d+ more characters not shown\)/);
  assert.ok(withDiff.input.diffs[0].newText.length < big.length);
});

test('FIX 2: runner refuses always and unsupported choices; sign-in never allows always', async () => {
  const thread = { id: 't1', workspaceId: 'w1', title: 'Chat', connectionId: 'demo', allowedTools: [] };
  const store = { data: { workspaces: [{ id: 'w1', name: 'Repo', path: '/tmp/repo' }], threads: [thread] }, thread: () => thread, update: (_, patch) => Object.assign(thread, patch) };
  const runner = new Runner({ store, send: () => {} });

  // Sign-in never offers 'always' and refuses it as 'deny'.
  const signIn = runner.ask('t1', { kind: 'sign-in', server: 'Docs', name: 'sign-in', tool: 'Sign in', input: 'https://example.com', choices: ['allow', 'always', 'deny'] });
  const signInView = runner.decisions.snapshot()[0];
  assert.deepEqual(signInView.choices, ['allow', 'deny']);
  assert.equal(runner.answer(signInView.id, 'always'), true);
  assert.equal(await signIn.decision, 'deny');
  assert.deepEqual(thread.allowedTools, []);

  // Without allow in choices, allow is refused as deny.
  const denyOnly = runner.ask('t1', { server: 'ACP', name: 'Command', tool: 'Command', choices: ['deny'] });
  const denyView = runner.decisions.snapshot()[0];
  assert.deepEqual(denyView.choices, ['deny']);
  assert.equal(runner.answer(denyView.id, 'allow'), true);
  assert.equal(await denyOnly.decision, 'deny');
});

test('FIX 3: codex-server keeps reason in description and passes cwd separately', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'orin-codex-'));
  const script = path.join(dir, 'fake-codex.cjs');
  fs.writeFileSync(script, `#!/usr/bin/env node
const readline = require('node:readline');
const rl = readline.createInterface({ input: process.stdin });
const send = msg => process.stdout.write(JSON.stringify(msg) + '\\n');
rl.on('line', line => {
  const m = JSON.parse(line);
  if (m.method === 'initialize') send({ id: m.id, result: {} });
  else if (m.method === 'thread/start') send({ id: m.id, result: { thread: { id: 'thr-1' } } });
  else if (m.method === 'turn/start') {
    send({ id: m.id, result: { turn: { id: 'turn-1' } } });
    send({ id: 99, method: 'item/commandExecution/requestApproval', params: { itemId: 'c1', command: 'ls', cwd: '/work/sub', reason: 'Need directory listing' } });
  } else if (m.id === 99) {
    send({ method: 'turn/completed', params: { turn: { status: 'completed' } } });
  }
});
`);
  fs.chmodSync(script, 0o755);
  try {
    const codex = require('../electron/providers/codex-server');
    const seen = [];
    const controller = new AbortController();
    await codex.run({
      executable: script,
      env: process.env,
      cwd: dir,
      input: 'hi',
      draft: new Draft(),
      signal: controller.signal,
      onSession: () => {},
      approve: req => { seen.push(req); return { decision: Promise.resolve('deny'), cancel() {} }; }
    });
    assert.equal(seen.length, 1);
    assert.equal(seen[0].description, 'Need directory listing');
    assert.equal(seen[0].cwd, '/work/sub');
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('FIX 4: normalizeQuestions adds visible ellipsis and dropped counts', () => {
  const raw = Array.from({ length: 6 }, (_, i) => ({
    id: `q${i}`,
    question: i === 0 ? 'Q'.repeat(1200) : `Question ${i}`,
    header: i === 0 ? 'H'.repeat(60) : `H${i}`,
    options: Array.from({ length: i === 0 ? 10 : 2 }, (_, j) => ({
      label: i === 0 && j === 0 ? 'L'.repeat(250) : `Opt ${j}`,
      description: i === 0 && j === 0 ? 'D'.repeat(600) : ''
    }))
  }));
  const normalized = normalizeQuestions(raw);
  assert.equal(normalized.length, 4);
  assert.equal(normalized[0].question.length, 1000);
  assert.ok(normalized[0].question.endsWith('…'));
  assert.equal(normalized[0].header.length, 40);
  assert.ok(normalized[0].header.endsWith('…'));
  assert.equal(normalized[0].options.length, 8);
  assert.equal(normalized[0].droppedOptions, 2);
  assert.ok(normalized[0].options[0].label.endsWith('…'));
  assert.ok(normalized[0].options[0].description.endsWith('…'));

  const thread = { id: 't1', workspaceId: 'w1', title: 'Chat', connectionId: 'demo' };
  const store = { data: { workspaces: [], threads: [thread] }, thread: () => thread, update: () => {} };
  const runner = new Runner({ store, send: () => {} });
  runner.question('t1', { questions: raw });
  const view = runner.decisions.snapshot()[0];
  assert.equal(view.droppedQuestions, 2);
  assert.equal(view.questions[0].droppedOptions, 2);
});

test('FIX 5: incomplete question answer keeps request open and throws; explicit null skips', async () => {
  const thread = { id: 't1', workspaceId: 'w1', title: 'Chat', connectionId: 'demo' };
  const store = { data: { workspaces: [], threads: [thread] }, thread: () => thread, update: () => {} };
  const runner = new Runner({ store, send: () => {} });
  const q = runner.question('t1', { questions: [{ id: '0', question: 'First?' }, { id: '1', question: 'Second?' }] });
  const view = runner.decisions.snapshot()[0];
  assert.throws(() => runner.answer(view.id, { 0: ['A'] }), /Answer every question/);
  assert.equal(runner.decisions.snapshot().length, 1, 'request must remain open');

  // Explicit null skips and settles.
  assert.equal(runner.answer(view.id, null), true);
  assert.equal(await q.decision, null);
  assert.equal(runner.decisions.history().at(-1).outcome, 'skipped');

  // Also works with complete answer after a rejected incomplete attempt.
  const q2 = runner.question('t1', { questions: [{ id: '0', question: 'A?' }, { id: '1', question: 'B?' }] });
  const v2 = runner.decisions.snapshot()[0];
  assert.throws(() => runner.answer(v2.id, {}), /Answer every question/);
  assert.equal(runner.answer(v2.id, { 0: ['x'], 1: ['y'] }), true);
  assert.deepEqual(await q2.decision, { 0: ['x'], 1: ['y'] });
});

test('CONTRACT: cwd, owner, choices, detail, and endsAt come from main records and never model text', async () => {
  const ws = { id: 'w1', name: 'My Repo', path: '/abs/repo' };
  const chatThread = { id: 'chat1', workspaceId: 'w1', title: 'Debug tests', connectionId: 'demo', allowedTools: [] };
  const engThread = { id: 'eng1', workspaceId: 'w1', title: 'Task 2: Old', connectionId: 'demo', worktree: '/abs/wt/2', runId: 'run1', task: 2, allowedTools: [] };
  const routineThread = { id: 'rot1', workspaceId: 'w1', title: 'Nightly', connectionId: 'demo', automation: { routineId: 'r1', executionId: 'ex1' }, allowedTools: [] };
  const threads = new Map([[chatThread.id, chatThread], [engThread.id, engThread], [routineThread.id, routineThread]]);
  const store = { data: { workspaces: [ws], threads: [...threads.values()] }, thread: id => threads.get(id), update: () => {} };
  const runner = new Runner({ store, send: () => {} });
  runner.planner = {
    runs: new Map([['run1', { tasks: [{ n: 2, title: 'Fix auth', name: 'Reviewer' }] }]]),
    deadline: id => (id === 'eng1' ? 999999 : null)
  };
  runner.automation = {
    automation: { get: (kind, id) => (kind === 'routines' && id === 'r1' ? { id: 'r1', name: 'Daily Triage', agentId: 'a1' } : kind === 'agents' && id === 'a1' ? { id: 'a1', name: 'Triage Bot' } : null) },
    log: { get: id => (id === 'ex1' ? { id: 'ex1', agentId: 'a1' } : null) },
    decisionContext: id => (id === 'rot1' ? { executionId: 'ex1', unattended: { policy: 'pause' }, expiresAt: Date.now() + 60_000 } : {})
  };

  // Spoofed model fields must be ignored.
  const c = runner.ask('chat1', { server: 'MCP', name: 'ping', tool: 'ping', input: {}, cwd: '/evil', owner: { kind: 'chat', title: 'Fake' }, detail: true, endsAt: 1 });
  const eng = runner.ask('eng1', { server: 'Claude', name: 'Bash', tool: 'Bash', input: { command: 'npm test' } });
  const rot = runner.ask('rot1', { server: 'Codex', name: 'Command', tool: 'Command', input: 'ls' });
  const [cv, ev, rv] = runner.decisions.snapshot();

  assert.equal(cv.cwd, '/abs/repo');
  assert.deepEqual(cv.owner, { kind: 'chat', title: 'Debug tests', workspace: 'My Repo' });
  assert.equal(cv.detail, false);
  assert.equal(cv.endsAt, undefined);
  assert.deepEqual(cv.choices, ['allow', 'always', 'deny']);

  assert.equal(ev.cwd, '/abs/wt/2');
  assert.deepEqual(ev.owner, { kind: 'engineer', title: 'Fix auth', agent: 'Reviewer', workspace: 'My Repo' });
  assert.equal(ev.detail, true);
  assert.equal(ev.endsAt, 999999);

  assert.equal(rv.cwd, '/abs/repo');
  assert.deepEqual(rv.owner, { kind: 'routine', title: 'Daily Triage', agent: 'Triage Bot', workspace: 'My Repo' });
  assert.equal(rv.endsAt, rv.expiresAt);
  assert.equal(rv.detail, true);

  runner.answer(cv.id, 'deny');
  runner.answer(ev.id, 'deny');
  runner.answer(rv.id, 'deny');
  await Promise.all([c.decision, eng.decision, rot.decision]);
});

test('FIX 9: main.js extension hook includes request id in pending snapshot', () => {
  const main = fs.readFileSync(path.join(__dirname, '../electron/main.js'), 'utf8');
  assert.match(main, /pending:\s*decisions\.snapshot\(\)\.map\(\(\{\s*id,\s*threadId,\s*questions,\s*expiresAt\s*\}\)\s*=>\s*\(\{\s*id,\s*threadId,\s*question:\s*!!questions,\s*expiresAt\s*\}\)\)/);
});

test('pending-decisions view exposes endsAt from expiresAt or request endsAt', async () => {
  const decisions = new PendingDecisions();
  const a = decisions.open({ kind: 'approval', threadId: 't1', request: { endsAt: 5000 }, fallback: 'deny', expiresAt: 3000 });
  assert.equal(decisions.snapshot()[0].endsAt, 3000);
  const b = decisions.open({ kind: 'approval', threadId: 't2', request: { endsAt: 5000 }, fallback: 'deny' });
  assert.equal(decisions.snapshot()[1].endsAt, 5000);
  decisions.close();
  await Promise.all([a.decision, b.decision]);
});
