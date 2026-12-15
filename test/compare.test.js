const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { execFileSync } = require('node:child_process');
const { Store } = require('../electron/store');
const { Files } = require('../electron/files');
const { Compare } = require('../electron/compare');

const tmp = prefix => fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), prefix)));
const git = (cwd, ...args) => execFileSync('git', args, { cwd, encoding: 'utf8' });
function repo() {
  const dir = tmp('orin-compare-repo-');
  git(dir, 'init', '-q'); git(dir, 'config', 'user.email', 't@t'); git(dir, 'config', 'user.name', 'T');
  fs.writeFileSync(path.join(dir, 'a.txt'), 'one\n');
  git(dir, 'add', '-A'); git(dir, 'commit', '-qm', 'init');
  return dir;
}
function setup(folder) {
  const data = tmp('orin-compare-data-');
  const store = new Store(path.join(data, 'data.json'));
  const workspace = store.addWorkspace(folder);
  const thread = store.addThread(workspace.id, { connectionId: 'claude-code', model: 'claude-opus-5-5', mode: 'auto', effort: '' });
  store.append(thread.id, { role: 'user', parts: [{ type: 'text', text: 'Earlier question' }] });
  const started = [], settings = [];
  const runner = { runs: new Map(), setThreadSettings: (id, next) => { settings.push([id, next]); store.update(id, next); }, start: (id, message) => started.push([id, message]) };
  const files = new Files(path.join(data, 'Files'));
  return { store, thread, runner, started, settings, files, compare: new Compare({ store, runner, files, dir: path.join(data, 'Compare') }) };
}

test('compare: the copy gets the whole conversation, its own worktree from the current files, and the same message', async () => {
  const folder = repo();
  fs.writeFileSync(path.join(folder, 'a.txt'), 'one\nuncommitted\n');
  fs.writeFileSync(path.join(folder, 'new.txt'), 'untracked\n');
  const { store, thread, started, settings, files, compare } = setup(folder);
  const [attached] = await files.attach(thread.id, [path.join(folder, 'new.txt')]);
  const result = await compare.start(thread.id, { connectionId: 'codex', model: 'gpt-6', text: 'Fix it', files: [attached] });
  const copy = store.thread(result.copyId);
  assert.equal(result.isolated, true);
  assert.equal(copy.title, `${thread.title} · compare`);
  assert.equal(copy.replay, true);
  assert.deepEqual(copy.messages.map(m => m.parts[0].text), ['Earlier question']);
  assert.equal(copy.compare.with, thread.id);
  assert.equal(fs.readFileSync(path.join(copy.worktree, 'a.txt'), 'utf8'), 'one\nuncommitted\n');
  assert.equal(fs.readFileSync(path.join(copy.worktree, 'new.txt'), 'utf8'), 'untracked\n');
  assert.deepEqual(settings, [[copy.id, { connectionId: 'codex', model: 'gpt-6' }]]);
  assert.deepEqual(started.map(([id, m]) => [id, m.text]), [[thread.id, 'Fix it'], [copy.id, 'Fix it']]);
  assert.ok(started[1][1].files[0].path.startsWith(files.dir(copy.id, 'in')));
  // The user's index is untouched: a.txt is still only modified in the working tree.
  assert.match(git(folder, 'status', '--porcelain'), /^ M a\.txt/m);

  // Apply moves the copy's change; a second Apply moves only later changes; a change that does not fit moves nothing.
  fs.writeFileSync(path.join(copy.worktree, 'b.txt'), 'from the copy\n');
  assert.deepEqual((await compare.changes(copy.id)).files, ['b.txt']);
  const applied = await compare.apply(copy.id);
  assert.equal(applied.applied, true);
  assert.equal(fs.readFileSync(path.join(folder, 'b.txt'), 'utf8'), 'from the copy\n');
  assert.equal((await compare.apply(copy.id)).error, 'The copy changed no files.');
  fs.writeFileSync(path.join(folder, 'a.txt'), 'changed by the original\n');
  fs.writeFileSync(path.join(copy.worktree, 'a.txt'), 'changed by the copy\n');
  const refused = await compare.apply(store.thread(copy.id).id);
  assert.equal(refused.applied, false);
  assert.match(refused.error, /a\.txt/);
  assert.equal(fs.readFileSync(path.join(folder, 'a.txt'), 'utf8'), 'changed by the original\n');

  await compare.remove(store.thread(copy.id));
  assert.equal(fs.existsSync(copy.worktree), false);
  assert.doesNotMatch(git(folder, 'worktree', 'list'), /Compare/);
});

test('compare: without git the copy runs read only; foreign attachments and Overseer runs are refused', async () => {
  const { store, thread, settings, compare } = setup(tmp('orin-compare-plain-'));
  await assert.rejects(compare.start(thread.id, { connectionId: 'codex', text: 'x', files: [{ path: '/etc/hosts', name: 'hosts' }] }), /Attach files/);
  const result = await compare.start(thread.id, { connectionId: 'codex', text: 'Explain' });
  assert.equal(result.readOnly, true);
  assert.equal(store.thread(result.copyId).worktree, undefined);
  assert.equal(settings[0][1].mode, 'read');
  await assert.rejects(compare.changes(result.copyId), /not a comparison copy/);
  store.update(thread.id, { planner: true });
  await assert.rejects(compare.start(thread.id, { connectionId: 'codex', text: 'x' }), /Overseer/);
  assert.equal(store.data.threads.length, 2);
});

test('compare: when the copy cannot start, only the copy is removed', async () => {
  const { store, thread, runner, compare } = setup(repo());
  runner.start = id => { if (id !== thread.id) throw new Error('signed out'); };
  await assert.rejects(compare.start(thread.id, { connectionId: 'codex', text: 'x' }), /original got the message; the copy could not start: signed out/);
  assert.deepEqual(store.data.threads.map(t => t.id), [thread.id]);
});
