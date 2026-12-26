const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { execFileSync, execFile } = require('node:child_process');
const { checkFiles } = require('../electron/automation/check');

// A repository with one commit, one change, and one new file. run is a real command without the macOS sandbox.
function place(t) {
  const root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'orin-team-check-')));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const repo = path.join(root, 'repo'), folder = path.join(root, 'check');
  const git = (...args) => execFileSync('git', args, { cwd: repo, encoding: 'utf8' });
  fs.mkdirSync(repo);
  git('init', '-q'); git('config', 'user.email', 'a@example.com'); git('config', 'user.name', 'A');
  fs.writeFileSync(path.join(repo, 'a.txt'), 'one\n'); fs.writeFileSync(path.join(repo, '.gitignore'), 'secret.env\n');
  git('add', '.'); git('commit', '-qm', 'init');
  fs.writeFileSync(path.join(repo, 'a.txt'), 'two\n'); fs.writeFileSync(path.join(repo, 'new.txt'), 'new\n'); fs.writeFileSync(path.join(repo, 'secret.env'), 'KEY=1\n');
  const runs = [];
  const check = command => ({ command, run: ({ dir, signal }) => new Promise(resolve => { runs.push(dir); execFile('/bin/sh', ['-c', command], { cwd: dir, signal }, (error, stdout, stderr) => resolve({ passed: !error, code: error ? error.code ?? null : 0, output: stdout + stderr })); }) });
  const go = (command, options = {}) => checkFiles(check(command), { cwd: repo, folder, signal: new AbortController().signal, ...options });
  return { repo, folder, git, runs, go };
}

test('team check: it runs on a copy of the current files and leaves the folder of the user alone', async t => {
  const { repo, folder, git, runs, go } = place(t);
  const before = git('status', '--porcelain');
  const result = await go('cat a.txt new.txt; ls -a; echo changed > a.txt; echo x > made; test -f .git');
  assert.equal(result.passed, true);
  assert.match(result.output, /two\nnew\n/, 'the changes that are not committed are in the copy');
  assert.doesNotMatch(result.output, /secret\.env/, 'an ignored file is not');
  assert.notEqual(runs[0], repo);
  assert.equal(git('status', '--porcelain'), before);
  assert.equal(fs.readFileSync(path.join(repo, 'a.txt'), 'utf8'), 'two\n');
  assert.equal(fs.existsSync(folder), false, 'the copy is removed');
  assert.equal(git('worktree', 'list').trim().split('\n').length, 1);
});

test('team check: a failure gives the exit code and the end of the output', async t => {
  const { go } = place(t);
  const result = await go('yes line | head -5000; echo last; exit 3');
  assert.equal(result.passed, false);
  assert.equal(result.code, 3);
  assert.ok(result.output.endsWith('last') && result.output.length <= 6000);
});

test('team check: a check that cannot run is a failure, not a pass', async t => {
  const { folder, go } = place(t);
  const plain = fs.mkdtempSync(path.join(os.tmpdir(), 'orin-no-git-'));
  t.after(() => fs.rmSync(plain, { recursive: true, force: true }));
  const signal = new AbortController().signal;
  const noGit = await go('true', { cwd: plain });
  assert.equal(noGit.passed, false);
  assert.match(noGit.output, /could not run the check/);
  const locked = await checkFiles({ command: 'unknown', run: async () => { throw new Error('Keychain is locked.'); } }, { cwd: place(t).repo, folder, signal });
  assert.equal(locked.passed, false);
  assert.match(locked.output, /Keychain is locked/);
});

test('team check: unchanged files keep a pass; a failure runs again unless it is settled; a stop gives no result', async t => {
  const { repo, folder, runs, go } = place(t);
  const pass = await go('true');
  assert.equal(await go('true', { last: pass }), pass);
  assert.equal(runs.length, 1);
  await go('echo other', { last: pass });
  assert.equal(runs.length, 2, 'another command runs');
  fs.writeFileSync(path.join(repo, 'a.txt'), 'three\n');
  assert.notEqual((await go('true', { last: pass })).tree, pass.tree);
  assert.equal(runs.length, 3, 'changed files run again');
  const fail = await go('false');
  await go('false', { last: fail });
  assert.equal(runs.length, 5);
  assert.equal(await go('false', { last: fail, settled: true }), fail);
  assert.equal(runs.length, 5);
  const stop = new AbortController();
  setTimeout(() => stop.abort(), 300);
  assert.equal(await go('sleep 20', { signal: stop.signal }), null);
  assert.equal(fs.existsSync(folder), false);
});
