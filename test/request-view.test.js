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

test('inspectDiffs marks long or incomplete diffs for Review and reveals hidden chars', async () => {
  const { inspectDiffs } = await view;
  const longDiff = inspectDiffs([{
    path: 'src/a.js',
    complete: true,
    hunks: Array.from({ length: 12 }, (_, i) => (i % 2 ? `+line ${i}` : `-old ${i}`))
  }]);
  assert.equal(longDiff.truncated, true);
  assert.equal(longDiff.expandLabel, 'Show full diff (12 lines)');

  const partial = inspectDiffs([{
    path: 'src/\u202Ea.js',
    complete: false,
    note: 'Diff truncated',
    hunks: ['@@ -1 +1 @@', '-a', '+b']
  }]);
  assert.equal(partial.truncated, true);
  assert.equal(partial.hasHidden, true);
  assert.ok(partial.items[0].path.includes('‹U+202E›'));
});

test('extractContent renders Claude Bash command and description separately and avoids escaped newlines', async () => {
  const { extractContent } = await view;
  const bash = extractContent({ tool: 'Bash', input: { command: 'echo a\necho b', description: 'Prints two lines' } });
  assert.equal(bash.label, 'Command');
  assert.equal(bash.text, 'echo a\necho b');
  assert.equal(bash.reason, 'Prints two lines');

  const obj = extractContent({ tool: 'Edit', input: { file_path: 'a.js', content: 'line1\nline2' } });
  assert.ok(obj.text.includes('line1\n'));
  assert.ok(!obj.text.includes('\\n'));
});

test('actionLabel uses source: Codex Command/File change and MCP always Use <server>: <tool>', async () => {
  const { actionLabel, isMcpRequest } = await view;
  assert.equal(actionLabel({ server: 'Codex', cwdLabel: 'command', tool: 'Command', input: 'ls' }), 'Run a command');
  assert.equal(actionLabel({ server: 'Codex', cwdLabel: 'start', tool: 'File change', diffs: [{ path: 'a.js' }, { path: 'b.js' }] }), 'Change 2 files');
  assert.equal(actionLabel({ server: 'Codex', cwdLabel: 'start', tool: 'File change', input: {} }), 'Change files');
  assert.equal(actionLabel({ origin: 'mcp', server: 'GitHub', tool: 'delete', input: {} }), 'Use GitHub: delete');
  assert.equal(actionLabel({ origin: 'mcp', server: 'Ops', tool: 'execute', input: {} }), 'Use Ops: execute');
  assert.equal(actionLabel({ origin: 'mcp', server: 'GitHub', tool: 'create_issue', input: {} }), 'Use GitHub: create_issue');
  assert.equal(actionLabel({ server: 'Claude Code', cwdLabel: 'start', tool: 'Bash', input: { command: 'ls' } }), 'Run a command');
  assert.equal(actionLabel({ server: 'Claude Code', cwdLabel: 'start', tool: 'Edit', input: { files: [{ path: 'a.js' }, { path: 'b.js' }] } }), 'Change 2 files');
  assert.equal(actionLabel({ kind: 'sign-in', server: 'Linear' }), 'Sign in to Linear');
  assert.equal(isMcpRequest({ server: 'Codex', tool: 'Command' }), false);
  assert.equal(isMcpRequest({ origin: 'api', server: 'Codex', tool: 'Command' }), false);
  assert.equal(isMcpRequest({ origin: 'cli', server: 'Codex', tool: 'Command' }), false);
  assert.equal(isMcpRequest({ origin: 'mcp', cwd: '/tmp/repo', cwdLabel: 'command' }), true);
  assert.equal(actionLabel({ questions: [{ id: '0' }, { id: '1' }] }), 'Answer 2 questions');
});

test('alwaysLabel states real grant and allowedChoices removes always when detail is false', async () => {
  const { alwaysLabel, allowedChoices } = await view;
  assert.equal(alwaysLabel({ server: 'Codex', cwdLabel: 'command', tool: 'Command' }), 'Allow every command from Codex in this conversation');
  assert.equal(alwaysLabel({ server: 'Codex', cwdLabel: 'start', tool: 'File change' }), 'Allow every file change from Codex in this conversation');
  assert.equal(alwaysLabel({ server: 'Claude Code', cwdLabel: 'start', tool: 'Bash' }), 'Allow every Bash command from Claude Code in this conversation');
  assert.equal(alwaysLabel({ origin: 'mcp', server: 'GitHub', tool: 'create_issue' }), 'Allow every call of create_issue on GitHub in this conversation');

  assert.deepEqual([...allowedChoices({ choices: ['allow', 'always', 'deny'], detail: false })], ['allow', 'deny']);
  assert.deepEqual([...allowedChoices({ choices: ['allow', 'always', 'deny'] }, { inbox: true })], ['allow', 'deny']);
  assert.deepEqual([...allowedChoices({ detail: false }, { inbox: true })], ['deny']);
  assert.deepEqual([...allowedChoices({ choices: ['deny'] })], ['deny']);
});

test('scanRequestMetadata catches hidden characters in path, folder, reason, title, tool, server, questions, options', async () => {
  const { scanRequestMetadata } = await view;
  const res = scanRequestMetadata({
    origin: 'cli',
    server: 'Git\u200BHub',
    tool: 'edit',
    cwd: '/tmp/\u202Erepo',
    blockedPath: '/etc/\u0007hosts',
    description: 'ok\u200D',
    contentText: 'note\u202E',
    owner: { title: 'Task\u202A 1', workspace: 'ws\uFEFF' },
    questions: [{ header: 'H\u200B', question: 'Q\u202E?', options: [{ label: 'Opt\u200B', description: 'D\u200C' }] }]
  });
  assert.equal(res.hasHidden, true);
  assert.ok(res.fields.includes('server'));
  assert.ok(res.fields.includes('folder'));
  assert.ok(res.fields.includes('path'));
  assert.ok(res.fields.includes('reason'));
  assert.ok(res.fields.includes('text from agent'));
  assert.ok(res.fields.includes('title'));
  assert.ok(res.fields.includes('workspace'));
  assert.ok(res.fields.includes('question header'));
  assert.ok(res.fields.includes('question'));
  assert.ok(res.fields.includes('option'));
  assert.ok(res.fields.includes('option detail'));
});

test('cwdLabelText and ownerInfo expose workspace and exact source labels', async () => {
  const { cwdLabelText, ownerInfo } = await view;
  assert.equal(cwdLabelText({ cwdLabel: 'command' }), 'Runs in');
  assert.equal(cwdLabelText({ cwdLabel: 'start' }), 'Started in');
  assert.equal(cwdLabelText({}), 'Folder');
  assert.deepEqual(
    ownerInfo({ owner: { kind: 'routine', title: 'Nightly', agent: 'Tester', workspace: 'Core' } }),
    { kind: 'routine', label: 'Routine · Tester', title: 'Nightly', agent: 'Tester', workspace: 'Core' }
  );
  assert.equal(ownerInfo({}, { title: 'Fix bug', task: 2 }).kind, 'engineer');
});

test('endsText, sortOldestFirst, questionReady, rectMoved, and cooldown helpers', async () => {
  const { endsText, sortOldestFirst, questionAnswers, questionReady, rectMoved, isMoveGuarded, isCoolDown, shouldIgnoreInboxKey } = await view;
  const now = 1_000_000;
  assert.equal(endsText({ endsAt: now + 6 * 60_000 }, now), 'Ends in 6 min, then it is denied');
  assert.equal(endsText({ expiresAt: now + 30_000, questions: [] }, now), 'Ends in 30 sec, then it is skipped');
  assert.equal(endsText({ endsAt: now + 1 }, now), 'Ends in 1 sec, then it is denied');
  assert.equal(endsText({ endsAt: now }, now), 'This request has ended.');
  assert.equal(endsText({ endsAt: now - 1 }, now), 'This request has ended.');
  assert.equal(endsText({}, now), '');

  const sorted = sortOldestFirst([{ id: 'c', createdAt: 30 }, { id: 'a1', createdAt: 10 }, { id: 'b' }, { id: 'a2', createdAt: 10 }]);
  assert.deepEqual(sorted.map(x => x.id), ['a1', 'a2', 'c', 'b']);

  const qs = [{ id: 'q1', multiSelect: false }, { id: 'q2', multiSelect: true }];
  assert.equal(questionReady(qs, {}), false);
  const draft = { picked: { q1: ['Blue'], q2: ['A'] }, other: { q2: '  Custom  ' } };
  assert.equal(questionReady(qs, draft), true);
  assert.deepEqual(questionAnswers(qs, draft), { q1: ['Blue'], q2: ['A', 'Custom'] });

  assert.equal(rectMoved({ top: 100, left: 0 }, { top: 100, left: 0 }), false);
  assert.equal(rectMoved({ top: 100, left: 0 }, { top: 140, left: 0 }), true);
  assert.equal(isMoveGuarded(1000, 1499), true);
  assert.equal(isMoveGuarded(1000, 1500), false);
  assert.equal(isCoolDown(2000, 1999), true);
  assert.equal(isCoolDown(2000, 2000), false);
  assert.equal(shouldIgnoreInboxKey({ repeat: true, target: {} }), true);
  assert.equal(shouldIgnoreInboxKey({ metaKey: true, target: {} }), true);
  assert.equal(shouldIgnoreInboxKey({ ctrlKey: true, target: {} }), true);
  assert.equal(shouldIgnoreInboxKey({ altKey: true, target: {} }), true);
  assert.equal(shouldIgnoreInboxKey({ target: { matches: s => s.includes('input') } }), true);
  assert.equal(shouldIgnoreInboxKey({ repeat: false, target: { matches: () => false } }), false);
});

test('a connector named like a CLI stays MCP when its origin is MCP', async () => {
  const { actionLabel, alwaysLabel } = await view;
  for (const server of ['Local', 'Codex', 'Claude Code']) {
    assert.equal(actionLabel({ origin: 'mcp', server, tool: 'command', input: {} }), `Use ${server}: command`);
    assert.equal(alwaysLabel({ origin: 'mcp', server, tool: 'command' }), `Allow every call of command on ${server} in this conversation`);
  }
});

test('shortenMiddle keeps both ends, and clockDue ticks each second only near a deadline', async () => {
  const { shortenMiddle, clockDue } = await view;
  const long = '/Users/someone/' + 'x'.repeat(100) + '/last-folder';
  assert.equal(Array.from(shortenMiddle(long)).length, 64);
  assert.ok(shortenMiddle(long).startsWith('/Users/') && shortenMiddle(long).endsWith('/last-folder'));
  assert.equal(shortenMiddle('/tmp/a'), '/tmp/a');
  assert.equal(clockDue(1000, 2000, [1000 + 10 * 60_000]), false);
  assert.equal(clockDue(1000, 16_000, []), true);
  assert.equal(clockDue(1000, 2000, [90_000]), true);
  assert.equal(clockDue(200_000, 201_000, [90_000]), false);
});

test('extractContent exposes every argument leaf in its text or reason', async () => {
  const { extractContent, inspectContent } = await view;
  let seed = 73, nextLeaf = 0;
  const random = n => (seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0) % n;
  const leaf = () => {
    const marker = `<leaf-${nextLeaf++}>`;
    return nextLeaf % 3 === 0 ? `  ${marker} \r\n  continued` : marker;
  };
  const make = depth => {
    if (!depth) return [leaf(), 100000 + nextLeaf, true, false, null][random(5)];
    switch (random(4)) {
      case 0: return leaf();
      case 1: return Array.from({ length: 1 + random(4) }, () => make(depth - 1));
      case 2: return { first: make(depth - 1), second: make(depth - 1) };
      default: return make(0);
    }
  };
  const leaves = value => value !== null && typeof value === 'object' ? Object.values(value).flatMap(leaves) : [String(value)];
  const hidden = 'x'.repeat(800);
  const example = extractContent({ tool: 'Command', input: { command: 'ls', description: { hidden } } });
  assert.ok(example.text.includes(hidden));
  assert.equal(inspectContent(example.text).truncated, true);
  for (let i = 0; i < 200; i++) {
    const input = { command: leaf(), description: make(3), extra: make(3) };
    const { text, reason } = extractContent({ tool: 'Command', input, description: 'External reason' });
    for (const value of leaves(input)) assert.ok(text.includes(value) || reason.includes(value), `Missing ${value}`);
  }
});
