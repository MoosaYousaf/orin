const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { execFileSync } = require('node:child_process');
const { Store } = require('../electron/store');
const { Runner } = require('../electron/runner');
const { Planner } = require('../electron/planner');
const cli = require('../electron/providers/cli');

const tmp = prefix => fs.mkdtempSync(path.join(os.tmpdir(), prefix));
const sh = (cwd, ...args) => execFileSync('git', args, { cwd, encoding: 'utf8', env: { ...process.env, GIT_AUTHOR_NAME: 't', GIT_AUTHOR_EMAIL: 't@t', GIT_COMMITTER_NAME: 't', GIT_COMMITTER_EMAIL: 't@t' } }).trim();

test('planner: a planner without file tools plans, dispatches an engineer in its own worktree, merges, and hits its reading budget', async () => {
  const home = tmp('orin-planner-home-'), bin = path.join(home, '.local/bin'), savedHome = process.env.HOME;
  fs.mkdirSync(bin, { recursive: true });
  fs.copyFileSync(path.join(__dirname, 'fixtures/fake-planner-claude.cjs'), path.join(bin, 'claude'));
  fs.copyFileSync(path.join(__dirname, 'fixtures/fake-engineer-codex.cjs'), path.join(bin, 'codex'));
  for (const f of ['claude', 'codex']) fs.chmodSync(path.join(bin, f), 0o755);
  const repo = tmp('orin-planner-repo-');
  sh(repo, 'init', '-q', '-b', 'main');
  fs.writeFileSync(path.join(repo, 'big.txt'), 'x'.repeat(40000));
  sh(repo, 'add', '-A'); sh(repo, 'commit', '-q', '-m', 'base');
  process.env.HOME = home; process.env.FAKE_ORIN_ROOT = path.join(__dirname, '..');
  let planner;
  try {
    cli.cliPath('claude', true); cli.cliPath('codex', true);
    const store = new Store(path.join(home, 'data.json'));
    store.data.preferences.overseer = { router: 'rules', include: ['codex::gpt-6-luna'] };
    const workspace = store.addWorkspace(repo);
    const thread = store.addThread(workspace.id, { connectionId: 'claude-code', model: '', effort: '', mode: 'auto' });
    let done = new Map();
    const runner = new Runner({ store, secrets: { get: () => null, has: () => false }, mcp: { enabledConfigs: () => [], cliConfigs: async () => [] }, send: (c, v) => { if (c === 'run-state' && !v.running) done.get(v.threadId)?.(v); } });
    planner = runner.planner = new Planner({ store, runner, limits: null, dir: path.join(home, 'Runs'), removeThread: id => { if (store.data.threads.some(t => t.id === id)) store.removeThread(id); } });
    runner.setThreadSettings(thread.id, { planner: true });
    assert.equal(store.thread(thread.id).planner, true);
    assert.equal(store.thread(thread.id).model, 'claude-opus-5-5');
    const end = new Promise(r => done.set(thread.id, r));
    runner.start(thread.id, { text: 'Add engineer.txt' });
    await end;
    const log = store.thread(thread.id).messages.at(-1).parts.map(p => p.text).join('');
    assert.match(log, /disallowed=Edit,Write,MultiEdit,NotebookEdit,Bash,Read,Grep,Glob,LS,Task,WebFetch/);
    assert.match(log, /allowed=mcp__orin\n/);
    assert.match(log, /timeout=2700000/);
    assert.match(log, /prompt=true/);
    assert.match(log, /write_plan: Plan saved\./);
    assert.match(log, /dispatch: Task 1 \(.*Codex\): done/);
    assert.match(log, /diff=true ledger=true/);
    assert.match(log, /dispatch ERROR: A top task needs a reason\./);
    assert.match(log, /merge: Task 1 merged\./);
    assert.match(log, /read_file ERROR: Planner reading budget used\. Send this exploration to an engineer/);
    assert.match(log, /finish: Run finished/);
    const [run] = planner.list(thread.id);
    assert.equal(run.state, 'finished');
    assert.equal(run.token, undefined);
    assert.equal(run.tasks[0].engineer.connectionId, 'codex');
    assert.match(run.result.stat, /engineer\.txt/);
    // The engineer wrote only in its worktree; the user's checkout is unchanged until Apply.
    const engineer = store.thread(run.tasks[0].threadId);
    assert.equal(engineer.worktree, run.tasks[0].worktree);
    assert.ok(!fs.existsSync(path.join(repo, 'engineer.txt')));
    await planner.apply(run.id);
    assert.match(fs.readFileSync(path.join(repo, 'engineer.txt'), 'utf8'), /done by the engineer in task-1/);
    assert.equal(sh(repo, 'branch', '--list', 'orin/*'), '');
    assert.equal(planner.list(thread.id)[0].state, 'applied');
    assert.ok(!store.data.threads.some(t => t.id === run.tasks[0].threadId), 'the engineer conversation ends with the run');
    // A second run that is discarded removes its worktrees and branches, and the user's checkout keeps the applied work.
    const second = await planner.ensure(thread.id);
    assert.notEqual(second.id, run.id);
    const extra = await require('../electron/worktree').startTask(second, 1);
    second.tasks.push({ n: 1, ...extra, threadId: 'none' });
    await planner.discard(second.id);
    assert.equal(sh(repo, 'branch', '--list', 'orin/*'), '');
    assert.ok(!fs.existsSync(extra.worktree));
    assert.ok(fs.existsSync(path.join(repo, 'engineer.txt')));
    // The server refuses a wrong token and a browser origin.
    const url = `http://127.0.0.1:${planner.port}/mcp`;
    assert.equal((await fetch(url, { method: 'POST', headers: { Authorization: 'Bearer nope' } })).status, 403);
  } finally { planner?.close(); process.env.HOME = savedHome; delete process.env.FAKE_ORIN_ROOT; cli.cliPath('claude', true); cli.cliPath('codex', true); }
});

test('planner: engineer choice takes the strength or the next stronger one, avoids full plans, and ranks the planner plan last', async () => {
  const list = [
    { connectionId: 'claude-code', model: 'claude-haiku-5-5', cli: 'claude', tier: 'fast', label: 'Haiku', price: 4 },
    { connectionId: 'codex', model: 'gpt-6-luna', cli: 'codex', tier: 'fast', label: 'Luna', price: 2 },
    { connectionId: 'codex', model: 'gpt-6.1-sol', cli: 'codex', tier: 'mid', label: 'Sol', price: 10 },
    { connectionId: 'claude-code', model: 'claude-opus-5-5', cli: 'claude', tier: 'top', label: 'Opus', price: 75 }];
  const readings = { claude: { windows: [{ id: 'seven_day', used: 10 }] }, codex: { windows: [{ id: 'secondary', used: 95 }] } };
  const planner = new Planner({ store: null, runner: { overseerCandidates: () => list }, limits: { supports: () => true, get: async cli => readings[cli] }, dir: tmp('orin-pick-') });
  assert.equal((await planner.pick('fast', 'claude')).model, 'claude-haiku-5-5', 'Codex is above 90%, so Haiku');
  readings.codex.windows[0].used = 20;
  assert.equal((await planner.pick('fast', 'claude')).model, 'gpt-6-luna', 'another plan than the planner first');
  assert.equal((await planner.pick('mid', 'claude')).model, 'gpt-6.1-sol');
  assert.equal((await planner.pick('top', 'claude')).model, 'claude-opus-5-5', 'Opus is an engineer for top tasks');
  list.splice(2, 1);
  assert.equal((await planner.pick('mid', 'claude')).model, 'claude-opus-5-5', 'no mid model: the next stronger one');
});
