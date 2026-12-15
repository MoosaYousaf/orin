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
    tool('Bash', { command: 'cd app && npm run test -- --watch=false' })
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
