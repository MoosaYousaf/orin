const test = require('node:test');
const assert = require('node:assert/strict');
const { check, reported, gateIssue, gateReports } = require('../scripts/prompt-gate.cjs');
const { bodyOf, promptOf } = require('../electron/prompt-market');

const DAY = 86400000, now = Date.parse('2026-12-15T00:00:00Z');
const old = { type: 'User', created_at: '2020-01-01T00:00:00Z' };
const issue = (text, extra = {}) => ({ number: 9, state: 'open', title: 'Prompt: Review a diff', body: bodyOf(text), author_association: 'NONE', user: { login: 'sam' }, labels: [], ...extra });
const good = 'Review the current diff for regressions and cite file and line.';

test('prompt gate: valid prompts pass; format, links, spam, duplicates, young accounts, and floods are rejected', () => {
  const ok = (i, ctx = {}) => check(i, { author: old, recent: [i], listed: [], now, ...ctx }).reason;
  assert.equal(ok(issue(good)), '');
  assert.equal(ok(issue('Rename item.link to item.href in app.js and update the tests.')), '');
  assert.match(ok(issue(good, { title: 'Review a diff' })), /title must be/);
  assert.match(ok(issue(good, { body: good })), /Publish prompts from Orchestaff/);
  assert.match(ok(issue('too short')), /20 to 50,000/);
  assert.match(ok(issue(`${good} See https://spam.example`)), /links/);
  assert.match(ok(issue(`${good} Visit cheap-pills.com today`)), /links/);
  assert.match(ok(issue(`${good} Best online casino bonus`)), /advertising/);
  assert.match(ok(issue(`${good}‮ hidden`)), /control characters/);
  assert.match(ok(issue(good), { listed: [good] }), /already listed/);
  assert.match(ok(issue(good), { author: { type: 'User', created_at: new Date(now - 3 * DAY).toISOString() } }), /14 days/);
  assert.match(ok(issue(good), { author: { type: 'Bot', created_at: '2020-01-01T00:00:00Z' } }), /personal GitHub accounts/);
  assert.match(ok(issue(good), { recent: [1, 2, 3, 4] }), /At most 3/);
  // The owner skips the account and rate limits, not the content checks.
  const owner = issue(good, { author_association: 'OWNER' });
  assert.equal(ok(owner, { author: { type: 'User', created_at: new Date(now).toISOString() }, recent: [1, 2, 3, 4, 5] }), '');
  assert.match(ok(issue(`${good} https://x.example`, { author_association: 'OWNER' })), /links/);
  assert.equal(reported({ reactions: { '+1': 2, '-1': 3 } }), true);
  assert.equal(reported({ reactions: { '+1': 3, '-1': 3 } }), false);
  assert.equal(reported({ reactions: { '-1': 2 } }), false);
});

// A fake GitHub API that records every call.
function fakeGitHub({ author = old, mine = [], listed = [] } = {}) {
  const calls = [];
  const call = async (method, path, body) => {
    calls.push([method, path, body]);
    if (path.startsWith('/users/')) return author;
    if (path.includes('creator=')) return mine;
    if (path.includes('labels=prompt')) return listed;
    return {};
  };
  return { calls, call };
}

test('prompt gate: a passing issue gets the label; a failing or reported one is commented, unlabeled, closed, and locked', async () => {
  const pass = fakeGitHub({ mine: [{ ...issue(good), created_at: new Date().toISOString() }] });
  assert.equal(await gateIssue(pass.call, issue(good)), 'listed');
  assert.deepEqual(pass.calls.filter(c => c[0] !== 'GET').map(c => `${c[0]} ${c[1]}`), ['POST /repos/{repo}/labels', 'POST /repos/{repo}/issues/9/labels']);

  const edited = issue(`${good} https://bait.example`, { labels: [{ name: 'prompt' }] });
  const fail = fakeGitHub();
  assert.match(await gateIssue(fail.call, edited), /^rejected: Prompts cannot contain links/);
  assert.deepEqual(fail.calls.filter(c => c[0] !== 'GET').map(c => `${c[0]} ${c[1]} ${JSON.stringify(c[2] || {})}`), [
    `POST /repos/{repo}/issues/9/comments ${JSON.stringify({ body: 'This prompt was not listed: Prompts cannot contain links or web addresses.\n\n_Checked automatically by the prompt gate._' })}`,
    'DELETE /repos/{repo}/issues/9/labels/prompt {}',
    'PATCH /repos/{repo}/issues/9 {"state":"closed","state_reason":"not_planned"}',
    'PUT /repos/{repo}/issues/9/lock {"lock_reason":"spam"}'
  ]);
  const other = fakeGitHub();
  assert.equal(await gateIssue(other.call, { ...issue(good), title: 'Bug: crash', body: 'It crashes' }), 'skipped');
  assert.equal(await gateIssue(other.call, issue(good, { state: 'closed' })), 'skipped');
  assert.equal(other.calls.length, 0);

  const reports = fakeGitHub({ listed: [issue(good, { number: 4, reactions: { '+1': 1, '-1': 4 }, labels: [{ name: 'prompt' }] }), issue(good, { number: 5, reactions: { '+1': 5, '-1': 3 } })] });
  assert.deepEqual(await gateReports(reports.call), [4]);
  assert.ok(reports.calls.some(c => c[0] === 'PUT' && c[1] === '/repos/{repo}/issues/4/lock'));
  assert.equal(promptOf(issue(good).body), good);
});
