const { test } = require('node:test');
const assert = require('node:assert/strict');

const view = import('../renderer/request-view.mjs');

test('inspectContent reveals bidi, zero-width, and control characters while keeping real newlines', async () => {
  const { inspectContent } = await view;
  const raw = 'echo safe\nrm -rf \u202E/tmp/x\u200B\u0007\rnext';
  const result = inspectContent(raw);
  assert.equal(result.hasHidden, true);
  assert.equal(result.hiddenCount, 4);
  assert.ok(result.safe.includes('‹U+202E›'));
  assert.ok(result.safe.includes('‹U+200B›'));
  assert.ok(result.safe.includes('‹U+0007›'));
  assert.ok(result.safe.includes('‹U+000D›'));
  assert.equal(result.safe.split('\n').length, 2);
  assert.match(result.warning, /4 hidden or control characters/);
});

test('inspectContent keeps CRLF as real newlines without false warning', async () => {
  const { inspectContent } = await view;
  const result = inspectContent('line one\r\nline two\r\n');
  assert.equal(result.hasHidden, false);
  assert.equal(result.hiddenCount, 0);
  assert.equal(result.safe, 'line one\nline two\n');
});

test('inspectContent truncates long multi-line and single-line content with explicit labels', async () => {
  const { inspectContent } = await view;
  const lines = Array.from({ length: 42 }, (_, i) => `echo line ${i + 1}`).join('\n');
  const multi = inspectContent(lines);
  assert.equal(multi.truncated, true);
  assert.equal(multi.lineCount, 42);
  assert.equal(multi.expandLabel, 'Show all 42 lines');
  assert.equal(multi.preview.split('\n').length, 8);
  assert.ok(multi.safe.includes('echo line 42'));

  const longLine = 'x'.repeat(750);
  const single = inspectContent(longLine);
  assert.equal(single.truncated, true);
  assert.equal(single.expandLabel, 'Show all 750 characters');
  assert.equal(single.preview.length, 600);
});

test('actionLabel translates common tools and MCP calls into plain words', async () => {
  const { actionLabel } = await view;
  assert.equal(actionLabel({ tool: 'Bash', input: { command: 'ls' } }), 'Run a command');
  assert.equal(actionLabel({ tool: 'Edit', input: { files: [{ path: 'a.js' }, { path: 'b.js' }] } }), 'Change 2 files');
  assert.equal(actionLabel({ tool: 'Write', input: { file_path: 'a.js' } }), 'Change a file');
  assert.equal(actionLabel({ server: 'GitHub', tool: 'create_issue', input: {} }), 'Use GitHub: create_issue');
  assert.equal(actionLabel({ kind: 'sign-in', server: 'Linear' }), 'Sign in to Linear');
  assert.equal(actionLabel({ questions: [{ id: '0' }, { id: '1' }] }), 'Answer 2 questions');
});

test('alwaysLabel explains conversation-wide scope and allowedChoices respects inbox and detail=false', async () => {
  const { alwaysLabel, allowedChoices } = await view;
  assert.equal(alwaysLabel({ tool: 'Bash' }), 'Allow every Bash command in this conversation');
  assert.equal(alwaysLabel({ tool: 'create_issue' }), 'Allow every create_issue call in this conversation');

  assert.deepEqual([...allowedChoices({ choices: ['allow', 'deny'] })], ['allow', 'deny']);
  assert.deepEqual([...allowedChoices({ choices: ['allow', 'always', 'deny'] }, { inbox: true })], ['allow', 'deny']);
  assert.deepEqual([...allowedChoices({ detail: false }, { inbox: true })], ['deny']);
  assert.deepEqual([...allowedChoices({ detail: false, choices: ['allow', 'always'] }, { inbox: true })], []);
});

test('ownerInfo falls back safely when owner field is missing', async () => {
  const { ownerInfo } = await view;
  assert.deepEqual(
    ownerInfo({ owner: { kind: 'routine', title: 'Nightly', agent: 'Tester', workspace: 'Core' } }),
    { kind: 'routine', label: 'Routine · Tester', title: 'Nightly', agent: 'Tester', workspace: 'Core' }
  );
  assert.equal(ownerInfo({}, { title: 'Fix bug', task: 2 }).kind, 'engineer');
  assert.equal(ownerInfo({}, { title: 'Chat 1' }).label, 'Conversation');
});

test('endsText formats remaining time for approvals and questions', async () => {
  const { endsText } = await view;
  const now = 1_000_000;
  assert.equal(endsText({ endsAt: now + 6 * 60_000 }, now), 'Ends in 6 min, then it is denied');
  assert.equal(endsText({ expiresAt: now + 30_000, questions: [] }, now), 'Ends in under 1 min, then it is skipped');
  assert.equal(endsText({ endsAt: now + 2 * 3600_000 }, now), 'Ends in 2 hr, then it is denied');
  assert.equal(endsText({}, now), '');
});

test('sortOldestFirst keeps oldest first and preserves arrival order on ties', async () => {
  const { sortOldestFirst } = await view;
  const sorted = sortOldestFirst([
    { id: 'c', createdAt: 30 },
    { id: 'a1', createdAt: 10 },
    { id: 'b' },
    { id: 'a2', createdAt: 10 }
  ]);
  assert.deepEqual(sorted.map(x => x.id), ['a1', 'a2', 'c', 'b']);
});

test('questionReady and questionAnswers validate single and multi-select questions', async () => {
  const { questionAnswers, questionReady } = await view;
  const questions = [
    { id: 'q1', multiSelect: false },
    { id: 'q2', multiSelect: true }
  ];
  assert.equal(questionReady(questions, {}), false);
  assert.equal(questionReady(questions, { picked: { q1: ['Blue'] } }), false);
  const draft = { picked: { q1: ['Blue'], q2: ['A'] }, other: { q2: '  Custom  ' } };
  assert.equal(questionReady(questions, draft), true);
  assert.deepEqual(questionAnswers(questions, draft), { q1: ['Blue'], q2: ['A', 'Custom'] });
});

test('movedIds and shouldIgnoreInboxKey enforce move guard and key safety', async () => {
  const { movedIds, isMoveGuarded, shouldIgnoreInboxKey } = await view;
  assert.deepEqual(movedIds(['a', 'b', 'c'], ['b', 'c', 'd']), ['b', 'c']);
  assert.equal(isMoveGuarded(1000, 1499), true);
  assert.equal(isMoveGuarded(1000, 1500), false);
  assert.equal(shouldIgnoreInboxKey({ repeat: true, target: {} }), true);
  assert.equal(shouldIgnoreInboxKey({ metaKey: true, target: {} }), true);
  assert.equal(shouldIgnoreInboxKey({ ctrlKey: true, target: {} }), true);
  assert.equal(shouldIgnoreInboxKey({ altKey: true, target: {} }), true);
  assert.equal(shouldIgnoreInboxKey({ target: { matches: s => s.includes('input') } }), true);
  assert.equal(shouldIgnoreInboxKey({ repeat: false, target: { matches: () => false } }), false);
});
