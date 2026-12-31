const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { execFileSync } = require('node:child_process');
const naming = require('../electron/named');
const { Store } = require('../electron/store');
const { Runner } = require('../electron/runner');
const { Planner } = require('../electron/planner');

const tmp = prefix => fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), prefix)));
const sh = (cwd, ...args) => execFileSync('git', args, { cwd, encoding: 'utf8', env: { ...process.env, GIT_AUTHOR_NAME: 't', GIT_AUTHOR_EMAIL: 't@t', GIT_COMMITTER_NAME: 't', GIT_COMMITTER_EMAIL: 't@t' } }).trim();
const connections = [{ id: 'claude-code', name: 'Claude Code', kind: 'cli', cli: 'claude', ready: true }, { id: 'codex', name: 'Codex', kind: 'cli', cli: 'codex', ready: true }, { id: 'key', name: 'Key', kind: 'openai', ready: true }];
const model = (connectionId, cli, id, x = {}) => ({ id: `${connectionId}::${id}`, on: true, named: true, connectionId, cli, model: id, label: `${id} · ${connectionId}`, tier: 'mid', ...x });
const CANDIDATES = [model('claude-code', 'claude', 'opus', { tier: 'top' }), model('codex', 'codex', 'gpt'), model('codex', 'codex', 'old', { named: false })];
const agent = x => ({ id: 'a', name: 'Code Reviewer', connectionId: 'codex', model: 'gpt', mode: 'read', active: true, workspaceId: null, instructions: 'Be strict.', ...x });

test('named: @ lists active agents of the workspace and ready CLI models, and each name is unique', () => {
  const list = naming.targets({ workspaceId: 'w', connections, candidates: [...CANDIDATES, model('copilot', 'copilot', 'gpt')], agents: [
    agent({}), agent({ id: 'b' }), agent({ id: 'c', name: 'Off', active: false }), agent({ id: 'd', name: 'Held', held: true }),
    agent({ id: 'e', name: 'Elsewhere', workspaceId: 'other' }), agent({ id: 'f', name: 'On a key', connectionId: 'key' }), agent({ id: 'g', name: 'Équipe', model: '' })] });
  assert.deepEqual(list.map(t => t.ref), ['code-reviewer', 'code-reviewer-2', 'equipe', 'opus', 'gpt', 'copilot:gpt']);
});

test('named: a text names engineers once, in order, and a real file keeps its name', () => {
  const list = naming.targets({ workspaceId: 'w', connections, candidates: CANDIDATES, agents: [agent({})] });
  const refs = (text, isFile) => naming.named(text, list, isFile).map(t => t.ref);
  assert.deepEqual(refs('@gpt fix it, then @Code-Reviewer, and @gpt again'), ['gpt', 'code-reviewer']);
  assert.deepEqual(refs('mail me@gpt or @gpt-9 or @src/gpt'), []);
  assert.deepEqual(refs('read @gpt', ref => ref === 'gpt'), []);
});

test('named: an engineer never gets more access than the conversation', () => {
  assert.deepEqual([['full', 'auto'], ['read', 'full'], ['auto', 'read'], ['default', 'auto'], [null, 'auto']].map(([a, b]) => naming.least(a, b)), ['auto', 'read', 'read', 'default', 'auto']);
});

// A planner on a real repository, with engineers that the test ends by hand.
function held(t, { policy = () => ({ admit: () => '', prompt: '' }), limits = null } = {}) {
  const repo = tmp('orin-named-repo-'), dir = tmp('orin-named-run-');
  sh(repo, 'init', '-q', '-b', 'main');
  fs.writeFileSync(path.join(repo, 'a.txt'), 'one\n');
  sh(repo, 'add', '-A'); sh(repo, 'commit', '-q', '-m', 'base');
  const threads = [{ id: 'planner', workspaceId: 'w', connectionId: 'claude-code', model: 'opus', mode: 'auto' }];
  const store = { data: { preferences: {}, threads }, workspace: () => ({ id: 'w', kind: 'code', path: repo }), thread: id => threads.find(x => x.id === id), update: (id, x) => Object.assign(threads.find(y => y.id === id), x),
    addThread: (_, x) => { const thread = { ...x, id: `engineer-${threads.length}` }; threads.push(thread); return thread; } };
  const jobs = new Map(), packets = new Map(), asked = [];
  const runner = { overseerCandidates: () => CANDIDATES.filter(c => c.on && c.named), setThreadSettings: (id, x) => Object.assign(store.thread(id), x),
    resolve: id => ({ connection: connections.find(c => c.id === id), preset: { cli: id === 'codex' ? 'codex' : 'claude' } }),
    start: (id, { text }) => { const job = {}; job.ended = new Promise(resolve => { job.end = resolve; }); jobs.set(id, job); packets.set(id, text); },
    done: id => jobs.get(id).ended, stop: id => jobs.get(id).end({ stopped: true, parts: [] }) };
  const planner = new Planner({ store, runner, limits, dir, policy: () => { const p = policy(); return p && { ...p, admit: x => { asked.push(x); return p.admit(x); } }; }, notes: (agentId, workspaceId) => `Notes of ${agentId} in ${workspaceId}` });
  planner.waitMs = 60000;
  t.after(async () => { for (const run of planner.runs.values()) { const left = planner.working(run); planner.endTurn(run); await Promise.all(left.map(w => w.ended)); } for (const d of [repo, dir]) fs.rmSync(d, { recursive: true, force: true }); });
  const list = naming.targets({ workspaceId: 'w', connections, candidates: CANDIDATES, agents: [agent({})] });
  return { repo, planner, store, jobs, packets, asked, named: refs => refs.map(ref => list.find(x => x.ref === ref)) };
}
const task = (who, x = {}) => ({ title: `Part of ${who}`, task: 'Do it.', strength: 'mid', agent: who, parallel: true, files: [`${who}/`], ...x });

test('named: only the named engineers get work, side by side, and each task keeps its turn and name', async t => {
  const { planner, named, store, packets } = held(t);
  const run = await planner.ensure('planner', { turn: 'message-1', named: named(['opus', 'gpt']) });
  await assert.rejects(planner.dispatch(run, task(undefined)), /named the engineers[\s\S]*opus, gpt/);
  await assert.rejects(planner.dispatch(run, task('code-reviewer')), /Set agent to one of/);
  await planner.dispatch(run, task('opus'));
  await planner.dispatch(run, task('gpt'));
  assert.equal(planner.working(run).length, 2);
  assert.deepEqual(run.tasks.map(x => [x.agent, x.engineer.connectionId, x.turn, x.status]), [['opus', 'claude-code', 'message-1', 'running'], ['gpt', 'codex', 'message-1', 'running']]);
  assert.equal(run.used.top, 0, 'the choice of the user does not use the top ration');
  assert.equal(store.thread(run.tasks[0].threadId).mode, 'auto');
  assert.ok(packets.get(run.tasks[1].threadId).includes('You are an engineer'));
  assert.doesNotMatch(packets.get(run.tasks[1].threadId), /Notes of/, 'a model without a profile has no notes');
  assert.equal(planner.view(run).named, undefined, 'the instructions of an agent stay in main');
});

test('named: a review is read-only, sees the uncommitted files, commits nothing, and cannot be merged', async t => {
  const { repo, planner, named, store, jobs, packets, asked } = held(t);
  fs.writeFileSync(path.join(repo, 'a.txt'), 'two\n');
  fs.writeFileSync(path.join(repo, 'new.txt'), 'new\n');
  const before = sh(repo, 'status', '--porcelain');
  const run = await planner.ensure('planner', { turn: 'm', named: named(['code-reviewer', 'opus']) });
  await planner.dispatch(run, task('code-reviewer', { files: [] })); // read-only by its profile
  const [review] = run.tasks;
  assert.equal(review.review, true);
  assert.equal(asked[0].review, true);
  assert.doesNotMatch(JSON.stringify(planner.view(run)), /Be strict/, 'the instructions of an agent stay in main');
  assert.equal(review.agentId, 'a');
  assert.equal(store.thread(review.threadId).mode, 'read');
  assert.equal(fs.readFileSync(path.join(review.worktree, 'a.txt'), 'utf8'), 'two\n');
  assert.ok(fs.existsSync(path.join(review.worktree, 'new.txt')));
  assert.equal(sh(repo, 'status', '--porcelain'), before, 'the files and the index of the user do not change');
  const packet = packets.get(review.threadId);
  assert.match(packet, /You are read-only[\s\S]*Be strict\.\n\nNotes of a in w\n\n[\s\S]*not committed yet[\s\S]*\+two/);
  fs.writeFileSync(path.join(review.worktree, 'stray.txt'), 'x');
  jobs.get(review.threadId).end({ parts: [{ type: 'text', text: 'a.txt:1 is wrong' }] });
  const { content } = await planner.outcome(run, review, Date.now());
  assert.match(content[0].text, /a\.txt:1 is wrong[\s\S]*A review: nothing to merge/);
  assert.equal(review.commit, undefined);
  await assert.rejects(planner.merge(run, 1), /has no change to merge/);
});

test('named: review_of gives the change of another task, after that task ended', async t => {
  const { planner, named, jobs, packets } = held(t);
  const run = await planner.ensure('planner', { turn: 'm', named: named(['gpt', 'opus']) });
  await planner.dispatch(run, task('gpt'));
  await assert.rejects(planner.dispatch(run, task('opus', { review_of: 1 })), /still runs/);
  const [built] = run.tasks;
  fs.writeFileSync(path.join(built.worktree, 'a.txt'), 'built\n');
  const ended = planner.working(run)[0].ended;
  jobs.get(built.threadId).end({ parts: [] });
  await ended;
  await planner.dispatch(run, task('opus', { review_of: 1 }));
  assert.match(packets.get(run.tasks[1].threadId), /change under review \(task 1\)[\s\S]*\+built/);
});

test('named: an engineer without plan room is refused, and nothing starts', async t => {
  const { planner, named } = held(t, { limits: { cache: new Map(), supports: () => true, get: async () => ({ status: 'exhausted', windows: [] }) } });
  const run = await planner.ensure('planner', { turn: 'm', named: named(['gpt']) });
  await assert.rejects(planner.dispatch(run, task('gpt')), /has no plan room \(100% used\)/);
  assert.equal(run.tasks.length, 0);
});

test('named: names turn the Overseer on for the run, stay for an answer, and end with it', async t => {
  const home = tmp('orin-named-home-'), repo = tmp('orin-named-ws-'), saved = process.env.HOME;
  process.env.HOME = home;
  t.after(() => { process.env.HOME = saved; for (const d of [home, repo]) fs.rmSync(d, { recursive: true, force: true }); });
  sh(repo, 'init', '-q', '-b', 'main'); fs.writeFileSync(path.join(repo, 'a'), 'a'); sh(repo, 'add', '-A'); sh(repo, 'commit', '-q', '-m', 'base');
  const store = new Store(path.join(home, 'data.json'));
  const workspace = store.addWorkspace(repo);
  const runner = new Runner({ store, secrets: { get: () => null, has: () => false }, mcp: { enabledConfigs: () => [], cliConfigs: async () => [] }, send: () => {} });
  const planner = runner.planner = new Planner({ store, runner, limits: null, dir: path.join(home, 'Runs') });
  runner.overseerCandidates = () => CANDIDATES;
  const real = runner.resolve.bind(runner);
  runner.resolve = id => { const found = real(id); return { ...found, connection: { ...found.connection, ready: true } }; };
  const sent = [];
  runner.execute = async job => { sent.push(job); };
  const thread = store.addThread(workspace.id, { connectionId: 'claude-code', model: '', effort: '', mode: 'auto' });
  runner.start(thread.id, { text: '@gpt add tests' });
  assert.deepEqual(sent[0].named.map(x => x.ref), ['gpt']);
  assert.deepEqual([thread.planner, thread.plannerTurn], [true, true]);
  const run = await planner.ensure(thread.id, { turn: sent[0].userId, named: sent[0].named });
  const end = () => runner.endRun(thread.id, { thread, draft: { suggestions: [] }, ticker: null, message: null });
  end();
  assert.equal(thread.planner, true, 'an unfinished run waits for the answer of the user');
  await planner.ensure(thread.id, { turn: 'next', named: [] });
  assert.deepEqual(run.named.map(x => x.ref), ['gpt']);
  run.state = 'finished';
  end();
  assert.deepEqual([thread.planner, thread.plannerTurn], [false, false]);

  const other = store.addThread(workspace.id, { connectionId: 'copilot', model: '', effort: '', mode: 'auto' });
  assert.throws(() => runner.start(other.id, { text: '@gpt add tests' }), /cannot coordinate other agents/);
  assert.equal(other.messages.length, 0);
  const engineer = store.addThread(workspace.id, { connectionId: 'claude-code', model: '', effort: '', mode: 'auto', worktree: repo, task: 1 });
  runner.start(engineer.id, { text: '@gpt add tests' });
  assert.equal(engineer.planner, undefined, 'an engineer cannot call others');
});

test('named: sent messages save mentions with only ref and connectionId, and omit them when empty', t => {
  const home = tmp('orin-mentions-home-'), repo = tmp('orin-mentions-ws-'), saved = process.env.HOME;
  process.env.HOME = home;
  t.after(() => { process.env.HOME = saved; for (const d of [home, repo]) fs.rmSync(d, { recursive: true, force: true }); });
  sh(repo, 'init', '-q', '-b', 'main'); fs.writeFileSync(path.join(repo, 'a'), 'a'); sh(repo, 'add', '-A'); sh(repo, 'commit', '-q', '-m', 'base');
  const store = new Store(path.join(home, 'data.json'));
  const workspace = store.addWorkspace(repo);
  const runner = new Runner({ store, secrets: { get: () => null, has: () => false }, mcp: { enabledConfigs: () => [], cliConfigs: async () => [] }, send: () => {} });
  runner.planner = new Planner({ store, runner, limits: null, dir: path.join(home, 'Runs') });
  runner.overseerCandidates = () => CANDIDATES;
  const real = runner.resolve.bind(runner);
  runner.resolve = id => { const found = real(id); return { ...found, connection: { ...found.connection, ready: true } }; };
  runner.execute = async () => {};

  const thread = store.addThread(workspace.id, { connectionId: 'claude-code', model: '', effort: '', mode: 'auto' });
  runner.start(thread.id, { text: 'Ask @GPT and @unknown' });
  assert.deepEqual(thread.messages[0].mentions, [{ ref: 'gpt', connectionId: 'codex' }]);
  assert.deepEqual(Object.keys(thread.messages[0].mentions[0]).sort(), ['connectionId', 'ref']);

  runner.runs.delete(thread.id);
  runner.start(thread.id, { text: 'No mention here' });
  assert.equal('mentions' in thread.messages[1], false);

  runner.runs.delete(thread.id);
  fs.writeFileSync(path.join(repo, 'gpt'), 'a real file');
  runner.start(thread.id, { text: 'Read @gpt' });
  assert.equal('mentions' in thread.messages[2], false);

  runner.runs.delete(thread.id);
  runner.start(thread.id, { text: 'Ask @opus instead', editMessageId: thread.messages[2].id });
  assert.deepEqual(thread.messages[2].mentions, [{ ref: 'opus', connectionId: 'claude-code' }]);
});

test('named: the coordinator gets the names as the only choices of the dispatch tool', async t => {
  const { planner, named } = held(t);
  const run = await planner.ensure('planner', { turn: 'm', named: named(['gpt', 'opus']) });
  const names = async () => { const api = await planner.apiTools(run); try { return { api, agent: api.tools.find(x => x.name === 'dispatch').inputSchema.properties.agent }; } finally { await api.close(); } };
  assert.deepEqual((await names()).agent.enum, ['gpt', 'opus']);
  const api = await planner.apiTools(run);
  const dispatch = api.tools.find(x => x.name === 'dispatch');
  assert.equal((await dispatch.call(task('someone-else'))).isError, true);
  const started = await dispatch.call(task('gpt'));
  assert.deepEqual([started.isError, run.tasks.length], [false, 1], started.output);
  await api.close();
  await planner.ensure('planner', { turn: 'n' });
  assert.equal((await names()).agent, undefined, 'a message without names has no such option');
});
