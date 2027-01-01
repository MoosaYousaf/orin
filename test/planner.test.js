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
  const project = path.join(__dirname, '..');
  const modules = fs.existsSync(path.join(project, 'node_modules')) ? path.join(project, 'node_modules') : process.env.NODE_PATH?.split(path.delimiter)[0];
  if (modules) fs.symlinkSync(modules, path.join(home, 'node_modules'), 'dir');
  process.env.HOME = home; process.env.FAKE_ORIN_ROOT = home;
  let planner;
  try {
    cli.cliPath('claude', true); cli.cliPath('codex', true);
    const store = new Store(path.join(home, 'data.json'));
    store.data.preferences.overseer = { router: 'rules', allowUnknownUsage: true, include: ['codex::gpt-6-luna'] };
    const workspace = store.addWorkspace(repo);
    const thread = store.addThread(workspace.id, { connectionId: 'claude-code', model: '', effort: '', mode: 'auto' });
    let done = new Map();
    const runner = new Runner({ store, secrets: { get: () => null, has: () => false }, mcp: { enabledConfigs: () => [], cliConfigs: async () => [] }, send: (c, v) => { if (c === 'run-state' && !v.running) done.get(v.threadId)?.(v); } });
    planner = runner.planner = new Planner({ store, runner, limits: null, dir: path.join(home, 'Runs'), removeThread: id => { if (store.data.threads.some(t => t.id === id)) store.removeThread(id); } });
    // The Overseer keeps the chosen Claude Code model (here the CLI default); a route that cannot plan starts on Opus.
    runner.setThreadSettings(thread.id, { planner: true });
    assert.equal(store.thread(thread.id).planner, true);
    assert.deepEqual([store.thread(thread.id).connectionId, store.thread(thread.id).model], ['claude-code', '']);
    const other = store.addThread(workspace.id, { connectionId: 'antigravity', model: '', effort: '', mode: 'auto' });
    runner.setThreadSettings(other.id, { overseer: true });
    assert.deepEqual([store.thread(other.id).planner, store.thread(other.id).connectionId, store.thread(other.id).model], [true, 'claude-code', 'claude-opus-5-5']);
    runner.setThreadSettings(other.id, { connectionId: 'codex', model: 'gpt-6-luna' });
    assert.equal(store.thread(other.id).planner, true, 'choosing a Codex model keeps the Overseer on');
    store.removeThread(other.id);
    const end = new Promise(r => done.set(thread.id, r));
    runner.start(thread.id, { text: 'Add engineer.txt' });
    await end;
    const log = store.thread(thread.id).messages.at(-1).parts.map(p => p.text).join('');
    assert.match(log, /tools=AskUserQuestion,ToolSearch\n/);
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
    assert.equal(run.tasks[0].replyId, engineer.messages.at(-1).id);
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

test('planner: engineer choice bounds fallback, avoids full plans, and ranks the planner plan last', async () => {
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
  assert.equal(await planner.pick('mid', 'claude'), null, 'mid never falls back to top');
  list.splice(0, 2);
  list.unshift({ connectionId: 'codex', model: 'gpt-6.1-sol', cli: 'codex', tier: 'mid', price: 10 });
  assert.equal((await planner.pick('fast', 'claude')).model, 'gpt-6.1-sol', 'fast can fall back to mid');
});

test('planner: explicit engineer routes constrain candidates before quota reads', async () => {
  const list = [
    { connectionId: 'codex', cli: 'codex', model: 'gpt-fast', tier: 'fast', price: 1 },
    { connectionId: 'claude-code', cli: 'claude', model: 'claude-fast', tier: 'fast' },
    { connectionId: 'antigravity', cli: 'agy', model: 'claude-sonnet', tier: 'fast', price: 5 },
    { connectionId: 'antigravity', cli: 'agy', model: 'gemini-flash', tier: 'fast' }];
  const reads = [];
  const readings = { codex: { windows: [{ id: 'week', used: 10 }] }, claude: { windows: [{ id: 'week', used: 20 }] }, agy: { status: 'unknown', windows: [] } };
  const prefs = { allowUnknownUsage: false };
  const planner = new Planner({ store: { data: { preferences: { overseer: prefs } } }, runner: { overseerCandidates: () => list }, limits: { supports: () => true, get: async cli => { reads.push(cli); return readings[cli]; } }, dir: tmp('orin-routes-') });
  const pick = cli => planner.pick('fast', null, null, null, null, cli);
  assert.equal((await pick('claude')).model, 'claude-fast');
  assert.deepEqual(reads.splice(0), ['claude']);
  assert.equal(await pick('agy'), null);
  prefs.allowUnknownUsage = true;
  assert.equal((await pick('agy')).model, 'gemini-flash');
  assert.deepEqual(reads.splice(0), ['agy', 'agy']);
  readings.agy = { status: 'unknown', windows: [], blocked: true };
  assert.equal(await pick('agy'), null);
  readings.agy = { windows: [{ id: 'week', used: 95 }] };
  assert.equal(await pick('agy'), null);
  readings.agy = { windows: [{ id: 'week', used: 10 }] };
  list[3].tier = 'top';
  assert.equal(await pick('agy'), null, 'no implicit escalation to top');
  list.pop();
  assert.equal(await pick('agy'), null, 'non-Gemini Antigravity models do not match');
  assert.equal(await pick('copilot'), null);
  assert.equal((await planner.pick('fast', null)).model, 'gpt-fast', 'automatic ranking is unchanged');
  reads.length = 0;
  await pick('claude');
  assert.deepEqual(reads, ['claude']);
  reads.length = 0;
  await planner.pick('fast', null, { start: { codex: 10 }, used: {}, limits: { week: 20 } }, null, null, 'claude');
  assert.deepEqual(reads.sort(), ['claude', 'codex'], 'run budget readings are retained');
});

test('planner: shared dispatch schema exposes the engineer selector', async () => {
  const planner = new Planner({ dir: tmp('orin-schema-') });
  const api = await planner.apiTools({ state: 'running' });
  try {
    const dispatch = api.tools.find(t => t.name === 'dispatch');
    assert.deepEqual(dispatch.inputSchema.properties.engineerCli.enum, ['claude', 'agy', 'codex', 'copilot']);
    assert.ok(!dispatch.inputSchema.required.includes('engineerCli'));
  } finally { await api.close(); }
});

test('planner: search handles literal queries, limits output, and reports Git failures', async t => {
  const dir = tmp('orin-search-');
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const repo = path.join(dir, 'repo');
  fs.mkdirSync(repo);
  sh(repo, 'init', '-q', '-b', 'main');
  fs.writeFileSync(path.join(repo, 'literal.txt'), 'needle [literal]\n-leading\n');
  fs.writeFileSync(path.join(repo, 'many:1.txt'), 'repeated\n'.repeat(25));
  fs.writeFileSync(path.join(repo, 'other.txt'), 'repeated\n');
  fs.writeFileSync(path.join(repo, 'large.txt'), (`common ${'x'.repeat(500)}\n`).repeat(20000));
  sh(repo, 'add', '-A');
  const planner = new Planner({ dir });
  planner.changed = () => {};
  const run = { state: 'running', integration: repo, start: {}, tasks: [], limits: { plannerRead: 200000 }, used: { plannerRead: 0 } };
  const api = await planner.apiTools(run);
  t.after(() => api.close());
  const search = query => api.tools.find(tool => tool.name === 'search').call({ query });

  await t.test('returns a fixed-string match', async () => {
    const result = await search('needle [literal]');
    assert.equal(result.isError, false);
    assert.match(result.output, /^literal\.txt:1:needle \[literal\]/);
  });
  await t.test('reports no matches for a clean miss', async () => {
    const result = await search('absent');
    assert.equal(result.isError, false);
    assert.match(result.output, /^No matches\./);
  });
  await t.test('treats a leading dash as part of the query', async () => {
    const result = await search('-leading');
    assert.equal(result.isError, false);
    assert.match(result.output, /^literal\.txt:2:-leading/);
  });
  await t.test('keeps at most 20 lines per file and still includes later files', async () => {
    const result = await search('repeated');
    assert.equal(result.isError, false);
    assert.equal(result.output.match(/^many:1\.txt:\d+:repeated$/gm)?.length, 20);
    assert.match(result.output, /^many:1\.txt:20:repeated$/m);
    assert.match(result.output, /^other\.txt:1:repeated$/m);
  });
  await t.test('caps the result even when Git writes more than 8 MiB', async () => {
    const result = await search('common');
    assert.equal(result.isError, false);
    assert.match(result.output, /^large\.txt:1:common /);
    assert.equal(result.output.split('\n\n')[0].length, 8000);
  });
  await t.test('reports a Git failure as a tool error', async () => {
    run.integration = dir;
    const result = await search('needle');
    assert.equal(result.isError, true);
    assert.match(result.output, /^Git search failed: /);
    assert.doesNotMatch(result.output, /No matches\./);
  });
});

test('planner: unknown plan usage is not zero; it is opt-in, ranks last, and a blocked plan stays off', async () => {
  const list = [
    { connectionId: 'claude-code', model: 'claude-haiku-5-5', cli: 'claude', tier: 'fast', label: 'Haiku', price: 4 },
    { connectionId: 'codex', model: 'gpt-6-luna', cli: 'codex', tier: 'fast', label: 'Luna', price: 2 }];
  const readings = { claude: { status: 'unknown', windows: [] }, codex: { status: 'stale', windows: [] } };
  const prefs = { allowUnknownUsage: false };
  const store = { data: { preferences: { overseer: prefs } } };
  const planner = new Planner({ store, runner: { overseerCandidates: () => list }, limits: { supports: cli => cli !== null, get: async cli => readings[cli] }, dir: tmp('orin-unknown-') });
  assert.equal(await planner.pick('fast', 'claude'), null, 'unknown usage is off by default');
  prefs.allowUnknownUsage = true;
  assert.equal((await planner.pick('fast', 'claude')).model, 'gpt-6-luna', 'opted in: unknown plans, another plan than the planner first');
  readings.claude = { status: 'available', windows: [{ id: 'five_hour', used: 70 }] };
  assert.equal((await planner.pick('fast', 'claude')).model, 'claude-haiku-5-5', 'a measured plan ranks before an unknown one');
  readings.claude = { status: 'exhausted', windows: [] };
  readings.codex = { status: 'stale', windows: [], blocked: true };
  assert.equal(await planner.pick('fast', 'claude'), null, 'an exhausted plan and a blocked plan are both off');
  // A follow-up goes to the same engineer only while that engineer is still eligible.
  readings.codex = { status: 'available', windows: [{ id: 'primary', used: 10 }] };
  assert.equal((await planner.pick('top', 'claude', null, { connectionId: 'codex', model: 'gpt-6-luna' })).model, 'gpt-6-luna');
  assert.equal(await planner.pick('top', 'claude', null, { connectionId: 'claude-code', model: 'claude-haiku-5-5' }), null);
  // The weekly budget keeps the largest growth seen, also when a later reading is unknown.
  const run = { start: { codex: 20 }, used: {}, limits: { week: 25 } };
  readings.codex = { status: 'available', windows: [{ id: 'secondary', label: 'Week', used: 50 }] };
  planner.changed = () => {};
  await assert.rejects(planner.pick('fast', 'claude', run), /used 25% of a weekly plan/);
  assert.equal(run.used.week, 30);
  readings.codex = { status: 'unknown', windows: [] };
  assert.equal(planner.runGrowth(run, new Map([['codex', readings.codex]])), 30);
  const late = { start: { codex: null }, used: {}, limits: { week: 25 } };
  assert.equal(planner.runGrowth(late, new Map([['codex', { status: 'available', windows: [{ id: 'secondary', label: 'Week', used: 30 }] }]])), null);
  assert.equal(late.start.codex, 30, 'an unknown start takes the first known reading');
});

// An OpenAI-compatible model as the Overseer: a scripted plan, then finish, then a closing text.
test('planner: an API model can be the Overseer; it gets only the planner tools and ask_user, in process', async () => {
  const http = require('node:http');
  const requests = [];
  const server = http.createServer((req, res) => {
    let body = '';
    req.on('data', c => { body += c; });
    req.on('end', () => {
      const request = JSON.parse(body);
      requests.push(request);
      res.writeHead(200, { 'Content-Type': 'text/event-stream' });
      const chunk = delta => res.write(`data: ${JSON.stringify({ id: 'x', object: 'chat.completion.chunk', choices: [{ index: 0, ...delta }] })}\n\n`);
      const results = request.messages.filter(m => m.role === 'tool').length;
      const call = (name, args) => chunk({ delta: { tool_calls: [{ index: 0, id: `c${results}`, type: 'function', function: { name, arguments: JSON.stringify(args) } }] }, finish_reason: 'tool_calls' });
      if (results === 0) call('orin__write_plan', { plan: 'Goal: nothing to change.' });
      else if (results === 1) call('orin__finish', { summary: 'No change needed.' });
      else chunk({ delta: { content: 'Done.' }, finish_reason: 'stop' });
      res.end('data: [DONE]\n\n');
    });
  });
  await new Promise(r => server.listen(0, '127.0.0.1', r));
  const home = tmp('orin-api-planner-'), repo = tmp('orin-api-planner-repo-');
  sh(repo, 'init', '-q', '-b', 'main');
  fs.writeFileSync(path.join(repo, 'a.txt'), 'a');
  sh(repo, 'add', '-A'); sh(repo, 'commit', '-q', '-m', 'base');
  let planner;
  try {
    const store = new Store(path.join(home, 'data.json'));
    store.data.preferences.suggestReplies = false;
    store.data.connections.push({ id: 'fake', preset: 'custom', name: 'Fake', baseURL: `http://127.0.0.1:${server.address().port}/v1` });
    store.data.modelCache.fake = { models: [{ id: 'planner-model' }] };
    const workspace = store.addWorkspace(repo);
    const thread = store.addThread(workspace.id, { connectionId: 'fake', model: 'planner-model', effort: '', mode: 'auto' });
    let resolve;
    const runner = new Runner({ store, secrets: { get: () => null, has: () => false }, mcp: { tools: async () => { throw new Error('user connectors must not load'); } }, send: (c, v) => { if (c === 'run-state' && !v.running) resolve(v); } });
    planner = runner.planner = new Planner({ store, runner, limits: null, dir: path.join(home, 'Runs') });
    runner.setThreadSettings(thread.id, { overseer: true });
    assert.deepEqual([store.thread(thread.id).planner, store.thread(thread.id).connectionId, store.thread(thread.id).model], [true, 'fake', 'planner-model']);
    const end = new Promise(r => { resolve = r; });
    runner.start(thread.id, { text: 'Check the repo.' });
    assert.equal((await end).error, undefined);
    const names = requests[0].tools.map(t => t.function.name).sort();
    assert.deepEqual(names, ['orin__ask_user', 'orin__dispatch', 'orin__finish', 'orin__merge', 'orin__read_file', 'orin__search', 'orin__status', 'orin__wait', 'orin__write_plan']);
    assert.match(requests[0].messages[0].content, /Overseer/);
    const [run] = planner.list(thread.id);
    assert.equal(run.plan, 'Goal: nothing to change.');
    assert.equal(planner.runs.get(run.id).token, null, 'the end of the reply ends the run token');
    assert.equal(run.state, 'finished');
    assert.equal(textOfReply(store.thread(thread.id).messages.at(-1)), 'Done.');
  } finally { server.close(); planner?.close(); }
});
const textOfReply = message => message.parts.filter(p => p.type === 'text').map(p => p.text).join('');

test('planner: Claude Code gets the planner tool definitions up front; other connectors stay deferred', async t => {
  const planner = new Planner({ dir: tmp('orin-load-') });
  t.after(() => planner.close());
  const own = await planner.connector({ token: 'a'.repeat(48) });
  const { orin, Docs } = cli.claudeMcpConfig([own, { name: 'Docs', transport: 'http', url: 'https://x' }]).mcpServers;
  assert.equal(orin.alwaysLoad, true);
  assert.equal(orin.headers.Authorization, `Bearer ${'a'.repeat(48)}`);
  assert.equal('alwaysLoad' in Docs, false);
  assert.equal('alwaysLoad' in await planner.connector({ token: 'a' }, { codex: true }), false);
});

test('planner: a Codex Overseer gets the planner connector without prompts and a long tool timeout', () => {
  const { args, env } = cli.codexMcp([{ name: 'orin', transport: 'http', url: 'http://127.0.0.1:1/mcp', headers: { Authorization: 'Bearer secret' }, approve: true, toolTimeout: 2700 }], 'read');
  assert.ok(args.includes('mcp_servers.orin_orin.default_tools_approval_mode="approve"'));
  assert.ok(args.includes('mcp_servers.orin_orin.tool_timeout_sec=2700'));
  assert.ok(!args.join(' ').includes('secret'), 'the token stays out of argv');
  assert.equal(Object.values(env)[0], 'Bearer secret');
});

test('planner: exact planner identity is excluded at every tier', async () => {
  const list = [
    { connectionId: 'a', cli: 'claude', model: 'shared', tier: 'fast', price: 0 },
    { connectionId: 'b', cli: 'codex', model: 'shared', tier: 'mid', price: 1 }];
  const limits = { supports: () => true, get: async () => ({ windows: [{ id: 'week', used: 10 }] }) };
  const planner = new Planner({ runner: { overseerCandidates: () => list }, limits, dir: tmp('orin-identity-') });
  const identity = { connectionId: 'a', model: 'shared' };
  assert.equal((await planner.pick('fast', null, null, null, identity)).connectionId, 'b');
  list.pop();
  await assert.rejects(planner.pick('fast', null, null, null, identity), /Enable another engineer/);
  await assert.rejects(planner.pick('fast', null, null, identity, identity), /Enable another engineer/);
  list[0].tier = 'top';
  await assert.rejects(planner.pick('top', null, null, null, identity), /Enable another engineer/);
  await assert.rejects(planner.pick('top', null, null, identity, identity), /Enable another engineer/);
});

test('planner: follow-ups retain original scope and checks, and legacy top selections count', async () => {
  const repo = tmp('orin-contract-repo-'), dir = tmp('orin-contract-run-');
  sh(repo, 'init', '-q', '-b', 'main');
  fs.writeFileSync(path.join(repo, 'base'), 'base');
  sh(repo, 'add', '-A'); sh(repo, 'commit', '-q', '-m', 'base');
  const git = await require('../electron/worktree').startRun(repo, path.join(dir, 'work'), 'contract');
  const packets = [];
  const threads = { planner: { connectionId: 'planner', model: 'p', mode: 'auto' } };
  const candidate = { connectionId: 'engineer', cli: 'claude', model: 'fast', tier: 'fast', label: 'Fast' };
  const store = { data: { preferences: { overseer: {} } }, thread: id => threads[id], addThread: (workspace, t) => (threads.engineer = { ...t, id: 'engineer' }) };
  const runner = { overseerCandidates: () => [candidate], resolve: () => ({ preset: {} }), setThreadSettings: (id, settings) => Object.assign(threads[id], settings), start: (id, { text }) => packets.push(text), done: async () => ({ parts: [] }) };
  const planner = new Planner({ store, runner, dir, limits: { supports: () => true, get: async () => ({ windows: [{ id: 'week', used: 10 }] }) } });
  planner.changed = () => {};
  const run = { id: 'contract', dir, threadId: 'planner', workspaceId: 'w', ...git, plan: '', start: {}, tasks: [], used: { top: 0, plannerRead: 0 }, limits: { top: 1, week: 20, dispatches: 5, engineerMinutes: 1, plannerRead: 100 } };
  await assert.rejects(planner.dispatch(run, { title: 'Top', task: 'x', strength: 'top', reason: '  ' }), /top task needs a reason/);
  await assert.rejects(planner.dispatch(run, { title: 'Unavailable', task: 'x', strength: 'fast', engineerCli: 'agy' }), /No eligible Antigravity Gemini engineer/);
  assert.equal(run.tasks.length, 0);
  await planner.dispatch(run, { title: 'Fix', task: 'original task', strength: 'fast', engineerCli: 'claude', files: ['src/'], checks: 'run original check' });
  await assert.rejects(planner.dispatch(run, { title: 'Conflict', task: 'x', strength: 'fast', followup_of: 1, engineerCli: 'codex' }), /conflicts with the original/);
  assert.equal(packets.length, 1);
  run.limits.dispatches = 1;
  await assert.rejects(planner.dispatch(run, { title: 'Extra', task: 'x', strength: 'fast' }), /dispatch limit/);
  await planner.dispatch(run, { title: 'Review', task: 'review notes', strength: 'fast', followup_of: 1, files: ['outside'], checks: 'run review check' });
  assert.match(packets[1], /Original acceptance checks:\nrun original check/);
  assert.match(packets[1], /Additional review checks:\nrun review check/);
  assert.match(packets[1], /Files you may change: src\//);
  assert.doesNotMatch(packets[1], /outside/);
  assert.equal(run.tasks[0].checks, 'run original check');
  run.limits.dispatches = 5;
  candidate.tier = 'top';
  for (const strength of ['fast', 'mid']) {
    await assert.rejects(planner.dispatch(run, { title: 'No escalation', task: 'x', strength }), /No eligible engineer/);
  }
  threads.planner.connectionId = candidate.connectionId;
  threads.planner.model = candidate.model;
  await assert.rejects(planner.dispatch(run, { title: 'Top', task: 'x', strength: 'top', reason: 'complex' }), /Enable another engineer/);
  assert.equal(run.used.top, 0);
  threads.planner.connectionId = 'planner';
  threads.planner.model = 'p';
  await planner.dispatch(run, { title: 'Top', task: 'complex work', strength: 'top', reason: 'requires top' });
  assert.equal(run.used.top, 1, 'an explicitly justified top task is counted');
  run.tasks.pop();
  run.used.top = 0;
  run.tasks.push({ n: 2, strength: 'mid', engineer: { connectionId: candidate.connectionId, model: candidate.model } });
  await assert.rejects(planner.dispatch(run, { title: 'Review legacy', task: 'x', strength: 'mid', followup_of: 2 }), /older non-top task used a top engineer/);
  run.tasks[1].engineer.tier = 'fast';
  await assert.rejects(planner.dispatch(run, { title: 'Review legacy', task: 'x', strength: 'mid', followup_of: 2 }), /older non-top task used a top engineer/);
  run.tasks[1].engineer.tier = 'top';
  candidate.tier = 'mid';
  await assert.rejects(planner.dispatch(run, { title: 'Review legacy', task: 'x', strength: 'mid', followup_of: 2 }), /older non-top task used a top engineer/);
  await assert.rejects(planner.dispatch(run, { title: 'Top', task: 'x', strength: 'top', reason: 'complex' }), /used its 1 top tasks/);
  assert.equal(run.used.top, 1);
});


test('planner: ledger resolves legacy tiers lazily and tolerates a missing runner', () => {
  const run = { tasks: [{ strength: 'fast', engineer: { model: 'fast', tier: 'fast' } }], start: {}, used: { top: 0, plannerRead: 0 }, limits: { top: 2, plannerRead: 100, dispatches: 5 } };
  let calls = 0;
  const planner = new Planner({ runner: { overseerCandidates: () => { calls++; return [{ connectionId: 'old', model: 'custom', tier: 'top' }]; } }, dir: tmp('orin-ledger-') });
  assert.match(planner.ledger(run), /top tasks 0\/2/);
  assert.equal(calls, 0);
  run.tasks.push({ strength: 'mid', engineer: { connectionId: 'old', model: 'custom' } });
  assert.match(planner.ledger(run), /top tasks 1\/2/);
  assert.equal(calls, 1);
  planner.runner = undefined;
  run.tasks = [{ strength: 'fast', engineer: { model: 'claude-opus-5-5' } }];
  run.used.top = 0;
  assert.match(planner.ledger(run), /top tasks 1\/2/);
});

// A planner with a real repository and MCP server, and an engineer that the test ends by hand.
async function heldEngineer(t, { policy, cli = null } = {}) {
  const { startRun } = require('../electron/worktree');
  const repo = tmp('orin-wait-repo-'), dir = tmp('orin-wait-run-');
  sh(repo, 'init', '-q', '-b', 'main');
  fs.writeFileSync(path.join(repo, 'base'), 'base');
  sh(repo, 'add', '-A'); sh(repo, 'commit', '-q', '-m', 'base');
  const threads = [{ id: 'planner', connectionId: 'planner', model: 'p', mode: 'auto' }];
  const store = { data: { preferences: { overseer: { allowUnknownUsage: true } }, threads }, thread: id => threads.find(x => x.id === id), addThread: (_, x) => { const thread = { ...x, id: `engineer-${threads.length}` }; threads.push(thread); return thread; } };
  const candidate = { connectionId: 'engineer', cli, model: 'fast', tier: 'fast', label: 'Fast' };
  const engineer = { stops: 0, starts: 0, end: null, jobs: new Map() }; // jobs: thread id -> its own end
  const runner = {
    overseerCandidates: () => [candidate], resolve: () => ({ preset: {} }), setThreadSettings() {},
    start: id => { engineer.starts++; const job = {}; job.ended = new Promise(resolve => { job.end = resolve; }); engineer.jobs.set(id, job); engineer.end = job.end; },
    done: id => engineer.jobs.get(id).ended,
    stop: id => { engineer.stops++; engineer.jobs.get(id).end({ stopped: true, parts: [{ type: 'text', text: 'partial' }] }); }
  };
  const planner = new Planner({ store, runner, dir, policy });
  planner.waitMs = 60;
  const run = { id: 'held', dir: path.join(dir, 'held'), threadId: 'planner', workspaceId: 'w', token: 'a'.repeat(48), state: 'running', createdAt: 1, ...await startRun(repo, path.join(dir, 'held', 'work'), 'held'),
    plan: '', start: {}, tasks: [], used: { top: 0, plannerRead: 0 }, limits: { top: 1, week: 20, dispatches: 5, engineerMinutes: 1, plannerRead: 1000 } };
  planner.runs.set(run.id, run);
  await planner.listen();
  const post = (name, args = {}, signal) => fetch(`http://127.0.0.1:${planner.port}/mcp`, { method: 'POST', signal,
    headers: { Authorization: `Bearer ${run.token}`, 'Content-Type': 'application/json', Accept: 'application/json, text/event-stream' },
    body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name, arguments: args } }) });
  const call = async (name, args) => { const { result } = await (await post(name, args)).json(); return { text: result.content[0].text, isError: !!result.isError }; };
  // An engineer that still works would use its worktree after the folders are gone.
  t.after(async () => { planner.close(); const left = planner.working(run); planner.endTurn(run); await Promise.all(left.map(w => w.ended)); for (const d of [repo, dir]) fs.rmSync(d, { recursive: true, force: true }); });
  return { planner, run, engineer, runner, candidate, post, call, dir };
}
const until = async check => { for (let i = 0; i < 500; i++) { if (check()) return; await new Promise(r => setTimeout(r, 10)); } assert.fail('timed out'); };
const TASK = { title: 'Fix', task: 'x', strength: 'fast', files: ['src/'] };

test('planner: dispatch answers before the client limit, and wait returns the full result as often as needed', async t => {
  const { WAIT_MS } = require('../electron/planner');
  assert.ok(WAIT_MS <= 240000, 'Claude Code drops an HTTP tool call after 300 seconds');
  const { run, engineer, planner, call } = await heldEngineer(t);
  assert.match((await call('wait')).text, /No tasks yet/);
  const first = await call('dispatch', TASK);
  assert.equal(first.isError, false);
  assert.match(first.text, /^Task 1 \(Fast\) still runs\. Call wait/);
  assert.match((await call('wait', { task: 1 })).text, /still runs/);
  for (const [name, args, message] of [['dispatch', TASK, /already working/], ['merge', { task: 1 }, /still runs/], ['finish', { summary: 's' }, /still works/], ['wait', { task: 9 }, /does not exist/]]) {
    const refused = await call(name, args);
    assert.equal(refused.isError, true, name);
    assert.match(refused.text, message);
  }
  assert.equal(engineer.stops, 0);
  fs.writeFileSync(path.join(run.tasks[0].worktree, 'outside.txt'), 'work\n');
  planner.waitMs = 60000; // the commit after the engineer takes longer than the short limit above
  engineer.end({ parts: [{ type: 'text', text: 'report' }] });
  const result = await call('wait');
  assert.match(result.text, /Task 1 \(Fast\): done/);
  assert.match(result.text, /report/);
  assert.match(result.text, /\+work/);
  assert.match(result.text, /Outside the allowed files: outside\.txt/);
  assert.equal((await call('wait', { task: 1 })).text, result.text);
  assert.match((await call('merge', { task: 1 })).text, /outside its allowed list/);
});

test('planner: a dropped connection leaves the engineer working and keeps its result', async t => {
  const { run, engineer, planner, post, call } = await heldEngineer(t);
  planner.waitMs = 60000;
  const drop = new AbortController();
  const lost = post('dispatch', TASK, drop.signal).catch(error => error.name);
  await until(() => engineer.starts === 1);
  drop.abort();
  assert.equal(await lost, 'AbortError');
  await new Promise(r => setTimeout(r, 50));
  assert.equal(engineer.stops, 0);
  fs.mkdirSync(path.join(run.tasks[0].worktree, 'src'));
  fs.writeFileSync(path.join(run.tasks[0].worktree, 'src/a.txt'), 'kept\n');
  engineer.end({ parts: [{ type: 'text', text: 'kept report' }] });
  const result = await call('wait', { task: 1 });
  assert.match(result.text, /kept report[\s\S]*\+kept/);
  assert.match((await call('merge', { task: 1 })).text, /Task 1 merged/);
  assert.match((await call('wait', { task: 1 })).text, /done, merged/);
});

test('planner: the end of the reply stops the engineer, saves its work, and refuses a late start', async t => {
  const { run, engineer, planner, post, call, dir } = await heldEngineer(t);
  await call('dispatch', TASK);
  fs.writeFileSync(path.join(run.tasks[0].worktree, 'part.txt'), 'part\n');
  const [{ ended }] = planner.working(run);
  planner.replyEnded('another conversation');
  assert.equal(engineer.stops, 0);
  planner.replyEnded('planner');
  await ended;
  assert.equal(engineer.stops, 1);
  assert.equal(run.tasks[0].status, 'stopped');
  assert.ok(run.tasks[0].commit, 'partial work is committed');
  assert.equal((await post('status')).status, 403, 'the old token is dead');
  // The reply ends while the dispatch still prepares the worktree.
  run.token = 'b'.repeat(48);
  const late = planner.dispatch(run, TASK);
  planner.replyEnded('planner');
  await assert.rejects(late, /stopped before the engineer started/);
  assert.equal(engineer.starts, 1);
  assert.equal(run.tasks.length, 1);
  // An API planner's stop reaches a waiting call at once.
  run.token = 'c'.repeat(48); planner.waitMs = 60000;
  const stop = new AbortController(), api = await planner.apiTools(run, stop.signal);
  const waiting = api.tools.find(x => x.name === 'dispatch').call(TASK);
  await until(() => engineer.starts === 2);
  stop.abort();
  assert.match((await waiting).output, /Task 2 \(Fast\): stopped/);
  await api.close();
  // Orchestaff quit while an engineer worked: the task is not shown as running after the restart.
  fs.writeFileSync(path.join(run.dir, 'run.json'), JSON.stringify({ ...run, tasks: [{ ...run.tasks[0], status: 'running' }] }));
  assert.equal(new Planner({ dir }).runs.get('held').tasks[0].status, 'stopped');
});

test('planner: dispatch keeps the review limit, and finish gives the open items and the time of each kind', async t => {
  const { run, engineer, planner, call } = await heldEngineer(t);
  const work = async args => {
    await call('dispatch', { ...TASK, ...args });
    engineer.end({ parts: [{ type: 'text', text: 'ok' }] });
    await Promise.all(planner.working(run).map(w => w.ended));
  };
  planner.waitMs = 20;
  await work({});
  await work({ review_of: 1 });
  await work({ followup_of: 1 });
  await work({ followup_of: 2 });
  assert.match((await call('status')).text, /stage confirm, 4 rounds ended \(build 0 min in 1 round, reviews 0 min in 2 rounds, fixes 0 min in 1 round\)/);
  const refused = await call('dispatch', { ...TASK, followup_of: 1 });
  assert.equal(refused.isError, true);
  assert.match(refused.text, /confirmation are done[\s\S]*open/);
  assert.equal(engineer.starts, 4);
  await work({ followup_of: 1, serious: 'Save loses the file' });
  assert.deepEqual(run.serious, [{ n: 1, reason: 'Save loses the file' }]);
  assert.match((await call('finish', { summary: 's', open: [' An old fault ', ''] })).text, /Engineer time: build/);
  assert.deepEqual(run.open, ['An old fault']);
  assert.deepEqual(planner.view(run).timing.map(x => [x.kind, x.rounds]), [['build', 1], ['review', 2], ['fix', 2]]);
});

test('planner: an engineer at its time limit is stopped, reports in a short extra turn, and can go on', async t => {
  const { run, engineer, runner, planner, call } = await heldEngineer(t);
  const packets = [], start = runner.start;
  runner.start = (id, message) => { packets.push(message.text); start(id, message); };
  run.limits.engineerMinutes = 0.02;
  await call('dispatch', TASK);
  await until(() => engineer.starts === 2);
  assert.equal(engineer.stops, 1);
  assert.match(packets[0], /minutes from \d\d:\d\d, then you are stopped[\s\S]*Do not run the full test suite/);
  assert.match(packets[1], /Your time is over/);
  planner.waitMs = 60000;
  engineer.end({ parts: [{ type: 'text', text: 'half is done' }] });
  const result = await call('wait', { task: 1 });
  assert.match(result.text, /stopped — its time limit ended[\s\S]*half is done/);
  assert.equal(run.rounds.length, 1, 'the report belongs to the same round');
});

test('planner: a full check changes nothing, so its changes cannot be merged', async t => {
  const { run, engineer, planner, call } = await heldEngineer(t);
  assert.match((await call('dispatch', { ...TASK, check: true, review: true })).text, /cannot be a review/);
  await call('dispatch', { ...TASK, check: true });
  fs.mkdirSync(path.join(run.tasks[0].worktree, 'src'));
  fs.writeFileSync(path.join(run.tasks[0].worktree, 'src/a.txt'), 'x\n');
  planner.waitMs = 60000;
  engineer.end({ parts: [] });
  assert.match((await call('wait', { task: 1 })).text, /Outside the allowed files: src\/a\.txt/);
});

test('planner: the time of a run leaves out sleep and questions to the user, and a new message starts again', async t => {
  const { run, runner, planner, call } = await heldEngineer(t);
  const real = Date.now; let now = real();
  Date.now = () => now; t.after(() => { Date.now = real; });
  const awake = minutes => { for (let i = 0; i < minutes * 3; i++) { now += 20000; planner.beat(); } };
  planner.store.data.threads[0].runId = run.id;
  await planner.ensure('planner', { turn: 'm1' });
  awake(10);
  now += 34 * 60000; planner.beat();
  assert.match(planner.ledger(run), /time 10 of 60 min/);
  let asks = true;
  runner.decisions = { waits: id => asks && id === 'planner' };
  awake(30);
  assert.match(planner.ledger(run), /time 10 of 60 min/);
  asks = false;
  awake(51);
  assert.match((await call('dispatch', TASK)).text, /60-minute target/);
  await planner.ensure('planner', { turn: 'm1' });
  assert.match(planner.ledger(run), /time 61 of 60 min/, 'the same message keeps its time');
  await planner.ensure('planner', { turn: 'm2' });
  assert.match(planner.ledger(run), /time 0 of 60 min, stage build/);
});

// A bundled policy decides what may run side by side; Orchestaff's own limits and guards stay in the planner.
const lanes = max => () => ({ prompt: 'Independent tasks can run at the same time.', admit: ({ working }) => (working.length >= max ? `All ${max} lanes are busy.` : '') });
const PARALLEL = n => ({ title: `Part ${n}`, task: 'x', strength: 'fast', files: [`part${n}/`], parallel: true });
const write = (task, file) => { fs.mkdirSync(path.dirname(path.join(task.worktree, file)), { recursive: true }); fs.writeFileSync(path.join(task.worktree, file), `${file}\n`); };
const report = text => ({ parts: [{ type: 'text', text }] });

test('planner: without a policy a run keeps one engineer and has no parallel option', async t => {
  const { planner, run, call } = await heldEngineer(t, { cli: 'codex' });
  const api = await planner.apiTools(run);
  assert.equal(api.tools.find(x => x.name === 'dispatch').inputSchema.properties.parallel, undefined);
  await api.close();
  assert.match((await call('dispatch', PARALLEL(1))).text, /still runs/, 'the option is ignored');
  assert.match((await call('dispatch', PARALLEL(2))).text, /already working/);
});

test('planner: a policy lets independent engineers work at once, and each ends, merges, and stops on its own', async t => {
  const { planner, run, engineer, runner, call } = await heldEngineer(t, { cli: 'codex', policy: lanes(3) });
  planner.waitMs = 60000; // a parallel dispatch must not wait for its engineer
  const started = await Promise.all([1, 2, 3].map(n => call('dispatch', PARALLEL(n))));
  assert.deepEqual(started.map(x => x.isError), [false, false, false]);
  assert.match(started[0].text, /^Task 1 \(Fast\) started\./);
  assert.deepEqual(run.tasks.map(x => [x.n, x.title, x.status]), [[1, 'Part 1', 'running'], [2, 'Part 2', 'running'], [3, 'Part 3', 'running']]);
  assert.equal(new Set(run.tasks.map(x => x.worktree)).size, 3);
  const fourth = await call('dispatch', PARALLEL(4));
  assert.equal(fourth.isError, true);
  assert.match(fourth.text, /All 3 lanes are busy/);
  assert.match((await call('dispatch', { ...PARALLEL(1), followup_of: 1 })).text, /Task 1 still runs/);
  assert.equal(run.tasks.length, 3);

  const [one, two, three] = run.tasks;
  for (const task of run.tasks) write(task, `part${task.n}/a.txt`);
  engineer.jobs.get(two.threadId).end(report('second is ready'));
  assert.match((await call('wait')).text, /^Task 2 \(Fast\): done[\s\S]*second is ready[\s\S]*part2\/a\.txt/, 'the first one to end answers');
  assert.match((await call('merge', { task: 2 })).text, /Task 2 merged/);
  assert.match((await call('merge', { task: 1 })).text, /still runs/);
  assert.match((await call('finish', { summary: 's' })).text, /still works/);

  runner.stop(one.threadId);
  assert.match((await call('wait')).text, /^Task 1 \(Fast\): stopped/);
  assert.equal(three.status, 'running', 'one stopped engineer leaves the others working');
  engineer.jobs.get(three.threadId).end(report('third is ready'));
  assert.match((await call('wait')).text, /^Task 3 \(Fast\): done/);
  assert.match((await call('merge', { task: 3 })).text, /Task 3 merged/);
  assert.match((await call('finish', { summary: 'done' })).text, /Run finished/);
  assert.match(run.result.stat, /part2\/a\.txt[\s\S]*part3\/a\.txt/);
  assert.doesNotMatch(run.result.stat, /part1/);
});

test('planner: wait gives each result that no call returned yet before it repeats one', async t => {
  const { planner, run, engineer, call } = await heldEngineer(t, { cli: 'codex', policy: lanes(3) });
  for (const n of [1, 2]) await call('dispatch', PARALLEL(n));
  const ends = planner.working(run).map(w => w.ended);
  for (const task of run.tasks) engineer.jobs.get(task.threadId).end(report(`report ${task.n}`));
  await Promise.all(ends);
  const seen = [(await call('wait')).text, (await call('wait')).text].map(x => x.match(/report \d/)[0]);
  assert.deepEqual(seen.sort(), ['report 1', 'report 2']);
});

test('planner: the end of the reply stops every engineer, saves their work, and refuses queued starts', async t => {
  const { planner, run, engineer, call } = await heldEngineer(t, { cli: 'codex', policy: lanes(3) });
  for (const n of [1, 2]) { await call('dispatch', PARALLEL(n)); write(run.tasks[n - 1], `part${n}/a.txt`); }
  const ends = planner.working(run).map(w => w.ended);
  const queued = [planner.dispatch(run, PARALLEL(3)), planner.dispatch(run, PARALLEL(4))];
  planner.replyEnded('planner');
  for (const start of queued) await assert.rejects(start, /stopped before the engineer started/);
  await Promise.all(ends);
  assert.equal(engineer.stops, 2);
  assert.deepEqual(run.tasks.map(x => [x.status, !!x.commit]), [['stopped', true], ['stopped', true]]);
  assert.equal(planner.working(run).length, 0);
});

test('planner: discard stops every engineer and removes their worktrees', async t => {
  const { planner, run, engineer, call } = await heldEngineer(t, { cli: 'codex', policy: lanes(3) });
  for (const n of [1, 2]) await call('dispatch', PARALLEL(n));
  const gone = planner.discard(run.id);
  await assert.rejects(planner.dispatch(run, PARALLEL(3)), /stopped before the engineer started/, 'nothing starts while the run goes away');
  await gone;
  assert.equal(engineer.stops, 2);
  assert.equal(run.tasks.length, 2);
  assert.ok(run.tasks.every(x => !fs.existsSync(x.worktree)));
});

test('planner: merges asked for at the same time run one after the other', async t => {
  const { run, engineer, planner, call } = await heldEngineer(t, { cli: 'codex', policy: lanes(3) });
  for (const n of [1, 2, 3]) { await call('dispatch', PARALLEL(n)); write(run.tasks[n - 1], `part${n}/a.txt`); }
  const ends = planner.working(run).map(w => w.ended);
  for (const job of engineer.jobs.values()) job.end(report('ready'));
  await Promise.all(ends);
  const merged = [1, 2, 3].map(n => call('merge', { task: n }));
  const finished = call('finish', { summary: 'done' });
  assert.deepEqual((await Promise.all(merged)).map(x => x.text.split('\n')[0]), ['Task 1 merged.', 'Task 2 merged.', 'Task 3 merged.']);
  assert.match((await finished).text, /Run finished/);
  assert.match(run.result.stat, /3 files changed/, 'finish waits for the merges before it');
});

test('planner: losing the policy keeps running engineers and refuses another one', async t => {
  let on = true;
  const { planner, run, engineer, call } = await heldEngineer(t, { cli: 'codex', policy: () => (on ? lanes(3)() : null) });
  for (const n of [1, 2]) await call('dispatch', PARALLEL(n));
  on = false;
  assert.match((await call('dispatch', PARALLEL(3))).text, /already working/);
  assert.equal(engineer.stops, 0);
  assert.equal(planner.working(run).length, 2);
});

// A policy with a check: Orchestaff runs it on the merged work in a separate worktree, before the run branch moves.
// waitMs is the time limit of the merge call only. It also covers the git commands before the check, which take seconds on
// a busy Mac, so it grows with the load. The engineer before it gets the normal limit.
async function checkedRun(t, run, waitMs = 20000) {
  const slow = Math.min(6, Math.max(1, os.loadavg()[0] / os.cpus().length));
  const seen = [], policy = () => ({ prompt: '', admit: () => '', check: id => (id === 'w' ? { command: 'npm test', run: async job => { seen.push(job); return run(job, seen.length); } } : null) });
  const held = await heldEngineer(t, { cli: 'codex', policy });
  const work = async (n, file, text, args = {}) => {
    held.planner.waitMs = 20000;
    await held.call('dispatch', { ...TASK, files: [], parallel: true, ...args });
    const task = held.run.tasks[n - 1];
    fs.writeFileSync(path.join(task.worktree, file), text);
    held.engineer.end({ parts: [] });
    await held.call('wait', { task: n });
    held.planner.waitMs = waitMs * slow;
    return task;
  };
  const head = () => execFileSync('git', ['rev-parse', 'HEAD'], { cwd: held.run.integration, encoding: 'utf8' }).trim();
  return { ...held, seen, work, head };
}

test('planner: a merge reaches the run branch only after the check passed on that commit', async t => {
  const { run, call, seen, work, head } = await checkedRun(t, async ({ dir }, n) => {
    fs.writeFileSync(path.join(dir, 'left-by-check'), 'x');
    return fs.readFileSync(path.join(dir, 'a'), 'utf8') === 'good' ? { passed: true, code: 0, output: 'ok' } : { passed: false, code: 1, output: `run ${n}: a is bad` };
  });
  const base = head(), task = await work(1, 'a', 'bad');
  const refused = await call('merge', { task: 1 });
  assert.equal(refused.isError, true);
  assert.match(refused.text, /check failed \(exit code 1\)[\s\S]*run 1: a is bad/);
  assert.equal(head(), base, 'the run branch did not move');
  assert.equal(fs.existsSync(path.join(run.integration, 'a')), false);
  assert.deepEqual([task.merged, task.check.passed, task.check.command, task.check.code], [false, false, 'npm test', 1]);
  assert.notEqual(seen[0].dir, run.integration);
  await work(1, 'a', 'good', { followup_of: 1 });
  assert.match((await call('merge', { task: 1 })).text, /Task 1 merged\. The check passed/);
  assert.equal(head(), task.check.commit);
  assert.equal(fs.readFileSync(path.join(run.integration, 'a'), 'utf8'), 'good');
  assert.equal(fs.existsSync(path.join(run.integration, 'left-by-check')), false, 'files of the check never enter the run');
  assert.equal((await call('finish', { summary: 's' })).isError, false);
});

test('planner: a check that cannot start stops the merge', async t => {
  const { call, work, head } = await checkedRun(t, async () => { throw new Error('Orchestaff cannot read the saved checks'); });
  const base = head(), task = await work(1, 'a', 'x');
  const refused = await call('merge', { task: 1 });
  assert.equal(refused.isError, true);
  assert.match(refused.text, /cannot read the saved checks/);
  assert.deepEqual([head(), !!task.merged, task.check], [base, false, undefined]);
});

test('planner: a long check answers before the client limit, runs once, and holds back finish', async t => {
  let pass; const held = new Promise(resolve => { pass = resolve; });
  const { call, seen, work } = await checkedRun(t, () => held, 1500);
  const task = await work(1, 'a', 'x');
  const first = await call('merge', { task: 1 });
  assert.equal(first.isError, false);
  assert.match(first.text, /check of task 1 still runs\. Call merge with task 1 again/i);
  assert.equal(task.check.running, true);
  assert.match((await call('finish', { summary: 's' })).text, /check still runs/i);
  pass({ passed: true, code: 0, output: '' });
  await until(() => task.merged);
  assert.match((await call('merge', { task: 1 })).text, /Task 1 merged/);
  assert.equal(seen.length, 1);
});

test('planner: the end of the reply stops the check, and nothing is merged', async t => {
  const { planner, run, call, work, head } = await checkedRun(t, ({ signal }) => new Promise(resolve => signal.addEventListener('abort', () => resolve({ passed: true, code: 0, output: '' }))), 1500);
  const base = head(), task = await work(1, 'a', 'x');
  await call('merge', { task: 1 });
  planner.replyEnded('planner');
  await planner.merges.get(run.id).catch(() => {});
  assert.deepEqual([head(), task.merged, task.check], [base, false, undefined]);
});

test('planner: the policy sees the work in this run and in other runs', async t => {
  const asked = [];
  const { planner, call } = await heldEngineer(t, { cli: 'codex', policy: () => ({ prompt: '', admit: x => { asked.push(x); return ''; } }) });
  planner.live.set('elsewhere', { run: 'other', task: 1, threadId: 'elsewhere', ended: Promise.resolve() });
  await call('dispatch', PARALLEL(1));
  assert.deepEqual(asked[0], { files: ['part1/'], review: false, working: [], total: 1 });
  await call('dispatch', PARALLEL(2));
  assert.deepEqual(asked[1], { files: ['part2/'], review: false, working: [{ n: 1, title: 'Part 1', files: ['part1/'], review: false }], total: 2 });
  planner.live.delete('elsewhere');
});

test('planner: two engineer processes work at the same time and both results reach the run branch', async t => {
  const home = tmp('orin-parallel-home-'), bin = path.join(home, '.local/bin'), repo = tmp('orin-parallel-repo-'), meet = tmp('orin-parallel-meet-');
  const saved = Object.fromEntries(['HOME', 'FAKE_ORIN_ROOT', 'FAKE_ENGINEERS_MEET'].map(k => [k, process.env[k]]));
  fs.mkdirSync(bin, { recursive: true });
  for (const [name, file] of [['claude', 'fake-planner-claude.cjs'], ['codex', 'fake-engineer-codex.cjs']]) { fs.copyFileSync(path.join(__dirname, 'fixtures', file), path.join(bin, name)); fs.chmodSync(path.join(bin, name), 0o755); }
  const project = path.join(__dirname, '..');
  const modules = fs.existsSync(path.join(project, 'node_modules')) ? path.join(project, 'node_modules') : process.env.NODE_PATH?.split(path.delimiter)[0];
  if (modules) fs.symlinkSync(modules, path.join(home, 'node_modules'), 'dir');
  sh(repo, 'init', '-q', '-b', 'main'); fs.writeFileSync(path.join(repo, 'base'), 'base'); sh(repo, 'add', '-A'); sh(repo, 'commit', '-q', '-m', 'base');
  Object.assign(process.env, { HOME: home, FAKE_ORIN_ROOT: home, FAKE_ENGINEERS_MEET: meet });
  let planner;
  t.after(() => {
    planner?.close();
    for (const [k, v] of Object.entries(saved)) if (v === undefined) delete process.env[k]; else process.env[k] = v;
    cli.cliPath('claude', true); cli.cliPath('codex', true);
    for (const d of [home, repo, meet]) fs.rmSync(d, { recursive: true, force: true });
  });
  cli.cliPath('claude', true); cli.cliPath('codex', true);
  const store = new Store(path.join(home, 'data.json'));
  store.data.preferences.overseer = { allowUnknownUsage: true, include: ['codex::gpt-6-luna'] };
  const workspace = store.addWorkspace(repo);
  const thread = store.addThread(workspace.id, { connectionId: 'claude-code', model: '', effort: '', mode: 'auto' });
  let end; const ended = new Promise(resolve => { end = resolve; });
  const runner = new Runner({ store, secrets: { get: () => null, has: () => false }, mcp: { enabledConfigs: () => [], cliConfigs: async () => [] }, send: (c, v) => { if (c === 'run-state' && !v.running && v.threadId === thread.id) end(); } });
  planner = runner.planner = new Planner({ store, runner, limits: null, dir: path.join(home, 'Runs'), policy: () => ({ prompt: 'Test rules for parallel work.', admit: () => '' }) });
  runner.setThreadSettings(thread.id, { planner: true });
  runner.start(thread.id, { text: 'Do both parts' });
  await ended;
  const log = store.thread(thread.id).messages.at(-1).parts.map(p => p.text).join('');
  assert.match(log, /parallel rules=true/);
  assert.equal(log.match(/wait: Task \d \(.*Codex\): done/g)?.length, 2, log);
  assert.match(log, /finish: Run finished/);
  const [run] = planner.list(thread.id);
  assert.match(run.result.stat, /task-1\.txt[\s\S]*task-2\.txt/);
  assert.deepEqual(fs.readdirSync(repo).filter(f => f !== '.git'), ['base'], 'the user checkout is unchanged');
});
