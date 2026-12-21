const test = require('node:test');
const assert = require('node:assert/strict');

const tool = (name, input, status = 'done') => ({ type: 'tool', name, input, status });

test('run review: files, commands, and the last test run decide the line; declined calls do not count', async () => {
  const { review, reviewText } = await import('../renderer/review.mjs');
  const parts = [
    { type: 'text', text: 'Working' },
    tool('Edit', { file_path: '/r/a.js' }),
    tool('Write', { file_path: '/r/b.js' }),
    tool('Edit', { file_path: '/r/a.js' }),
    tool('Edit', { file_path: '/r/denied.js' }, 'denied'),
    tool('File change', [{ path: '/r/c.js', kind: 'update' }]),
    tool('Bash', { command: 'npm test' }, 'error'),
    tool('Command', 'git status'),
    tool('Bash', { command: 'npm run test -- --watch=false' })
  ];
  const result = review(parts);
  assert.deepEqual(result.files, ['/r/a.js', '/r/b.js', '/r/c.js']);
  assert.equal(result.testState, 'passed');
  assert.equal(reviewText(result), '3 files changed · 3 commands, 1 failed · Tests: passed');
  assert.equal(review(parts.slice(0, 7)).testState, 'failed');
  assert.equal(review(parts.slice(0, 3)).testState, 'not run');
  assert.equal(reviewText(review([tool('Read', { file_path: '/r/a.js' })])), '');
  for (const cmd of ['pytest -q', 'go test ./...', 'cargo test', 'node --test test/*.test.js', 'make check', 'npx vitest run']) assert.equal(review([tool('Bash', { command: cmd })]).testState, 'passed', cmd);
  for (const cmd of ['npm run build', 'npm run lint', 'git log --grep=test', 'cat test/a.js']) assert.equal(review([tool('Bash', { command: cmd })]).testState, '', cmd);
});

test('run review: a narrower passing run does not clear a broader failure', async () => {
  const { review } = await import('../renderer/review.mjs');
  const state = (...parts) => review(parts).testState;
  assert.equal(state(tool('Bash', { command: 'npm test' }, 'error'), tool('Bash', { command: 'npm test -- test/a.test.js' })), 'failed');
  assert.equal(state(tool('Bash', { command: 'pytest' }, 'error'), tool('Bash', { command: 'pytest -k parser' })), 'failed');
  assert.equal(state(tool('Bash', { command: 'go test ./...' }, 'error'), tool('Bash', { command: 'go test ./pkg/x' })), 'failed');
  // The same tests or more clear it. Output flags and "npm run test" do not change the tests.
  assert.equal(state(tool('Bash', { command: 'npm test -- test/a.test.js' }, 'error'), tool('Bash', { command: 'npm test' })), 'passed');
  assert.equal(state(tool('Bash', { command: 'pytest -k parser' }, 'error'), tool('Bash', { command: 'pytest -q' })), 'passed');
  assert.equal(state(tool('Bash', { command: 'npm run test' }, 'error'), tool('Bash', { command: 'cd app && CI=1 npm test -- --silent 2>&1' })), 'failed');
  // A pass of one runner does not clear a failure of a command that also ran another runner.
  assert.equal(state(tool('Bash', { command: 'npm test && pytest' }, 'error'), tool('Bash', { command: 'npm test' })), 'failed');
  assert.equal(state(tool('Bash', { command: 'npm test && pytest' }, 'error'), tool('Bash', { command: 'npm test && pytest' })), 'passed');
});

test('run review: a pass counts only when the exit status belongs to the tests and a result came', async () => {
  const { review, reviewText, segments } = await import('../renderer/review.mjs');
  const state = (...parts) => review(parts).testState;
  for (const command of ['npm test | tail -20', 'npm test || true', 'npm test; echo done', 'pytest |& tee log', 'npm test &']) {
    assert.equal(state(tool('Bash', { command })), 'unverified', command);
  }
  for (const command of ['npm run build && npm test', 'npm test && echo ok', 'npm test 2>&1', 'npm test &>/dev/null', 'npm test;', "pytest -k 'a or b|c'"]) {
    assert.equal(state(tool('Bash', { command })), 'passed', command);
  }
  // A failed pipeline is not a test failure either: grep exits 1 when it finds no failures.
  assert.equal(state(tool('Bash', { command: 'npm test | grep FAIL' }, 'error')), 'unverified');
  assert.equal(state(tool('Bash', { command: 'npm test' }, 'running')), 'unverified');
  assert.equal(state({ ...tool('Bash', { command: 'npm test' }), unconfirmed: true }), 'unverified');
  assert.equal(reviewText(review([tool('Bash', { command: 'npm test | tail' })])), '1 command · Tests: result unknown');
  // A later run with a known result decides; an unknown failure stays a failure.
  assert.equal(state(tool('Bash', { command: 'npm test | tail' }), tool('Bash', { command: 'npm test' })), 'passed');
  assert.equal(state(tool('Bash', { command: 'npm test' }, 'error'), tool('Bash', { command: 'npm test | tail' })), 'failed');
  // Codex reports commands inside a shell wrapper. The operators inside it count.
  assert.equal(state(tool('Command', "/bin/zsh -lc 'cd app && npm test | tail -5'")), 'unverified');
  assert.equal(state(tool('Command', '/bin/bash -lc "cd app && npm test"')), 'passed');
  assert.equal(state(tool('Command', { command: ['bash', '-lc', 'npm test || true'] })), 'unverified');
  assert.equal(state(tool('Bash', { command: 'npm test' }, 'error'), tool('Command', "bash -c 'npm test'")), 'passed');
  assert.deepEqual(segments('a "x && y" && b | c; d'), [{ text: 'a "x && y"', next: '&&' }, { text: 'b', next: '|' }, { text: 'c', next: ';' }, { text: 'd', next: '' }]);
});

test('run review: tests that passed before a later edit are outdated until the same tests pass again', async () => {
  const { review, reviewText } = await import('../renderer/review.mjs');
  const state = (...parts) => review(parts).testState;
  const edit = tool('Edit', { file_path: '/r/a.js' });
  assert.equal(state(tool('Bash', { command: 'npm test' }), edit), 'outdated');
  assert.equal(reviewText(review([tool('Bash', { command: 'npm test' }), edit])), '1 file changed · 1 command · Tests: passed before later edits');
  assert.equal(state(tool('Bash', { command: 'npm test' }), edit, tool('Bash', { command: 'npm test -- a.test.js' })), 'outdated');
  assert.equal(state(tool('Bash', { command: 'npm test' }), edit, tool('Bash', { command: 'npm test' })), 'passed');
  assert.equal(state(tool('Bash', { command: 'npm test' }), tool('Edit', { file_path: '/r/a.js' }, 'error')), 'passed', 'a failed edit changed nothing');
});

test('run review: command scope, missing results and unrelated output cannot certify a suite', async () => {
  const { review } = await import('../renderer/review.mjs');
  const state = (...parts) => review(parts).testState;
  const fail = tool('Bash', { command: 'cd api && npm test' }, 'error');
  assert.equal(state(fail, tool('Bash', 'cd web && npm test')), 'failed');
  assert.equal(state(fail, tool('Bash', 'cd api && npm test')), 'passed');
  assert.equal(state(tool('Bash', 'echo npm test')), '');
  assert.equal(state(tool('Bash', 'false && echo ok || npm test')), 'unverified');
  assert.equal(state(tool('Bash', 'npm test', 'canceled')), 'unverified');
  const { Draft } = require('../electron/draft');
  const { apply } = require('../electron/providers/codex-server');
  const draft = new Draft();
  const run = (id, cwd, exitCode) => apply('item/completed', { item: { type: 'commandExecution', id, command: 'npm test', cwd, exitCode } }, draft);
  run('a', '/api', null);
  assert.equal(state(...draft.final()), 'unverified');
  run('b', '/api', 1);
  run('c', '/web', 0);
  assert.equal(state(...draft.final()), 'failed');
  run('d', '/api', 0);
  assert.equal(state(...draft.final()), 'passed');
  draft.tool({ id: 'e', name: 'Bash', input: 'pytest' });
  draft.toolResult('other', { output: 'ok' });
  assert.equal(state(...draft.final()), 'unverified');
});
