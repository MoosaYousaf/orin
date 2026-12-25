const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { Secrets } = require('../electron/secrets');
const { Planner } = require('../electron/planner');
const { Runner } = require('../electron/runner');
const { parse, FORMAT } = require('../electron/transfer');

function temporary(t) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'orin-security-test-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  return dir;
}

test('a locked key store refuses new credentials before persisting anything', t => {
  const file = path.join(temporary(t), 'secrets.json');
  const secrets = new Secrets(file, { isEncryptionAvailable: () => false });
  assert.throws(() => secrets.set('key:test', 'fixture'), /encryption is unavailable/);
  assert.equal(secrets.has('key:test'), false);
  assert.equal(fs.existsSync(file), false);
});

test('a key the Keychain cannot unlock stays saved and explains what to do', t => {
  const file = path.join(temporary(t), 'secrets.json');
  const keychain = { isEncryptionAvailable: () => true, encryptString: text => Buffer.from(`sealed:${text}`), decryptString: () => { throw new Error('Error while decrypting the ciphertext provided to safeStorage.decryptString.'); } };
  new Secrets(file, keychain).set('key:api', 'sk-fixture');
  const before = fs.readFileSync(file, 'utf8');
  const after = new Secrets(file, keychain);
  assert.equal(after.warning, undefined);
  assert.equal(after.get('key:api'), null);
  assert.equal(after.has('key:api'), true, 'the saved key is kept for a later unlock');
  assert.match(after.warning, /Always Allow.*Orin Safe Storage/);
  assert.equal(fs.readFileSync(file, 'utf8'), before, 'a failed unlock changes nothing on disk');
});

test('planner rejects a missing or wrong token and a browser origin', async t => {
  const planner = new Planner({ dir: temporary(t) });
  const token = 'f'.repeat(48);
  planner.runs.set('fixture', { token });
  await planner.listen();
  t.after(() => planner.close());
  const url = `http://127.0.0.1:${planner.port}/mcp`;
  for (const headers of [{}, { Authorization: 'Bearer ' + 'a'.repeat(48) },
    { Authorization: 'Bearer ' + token, Origin: 'https://example.invalid' }]) {
    const res = await fetch(url, { method: 'POST', headers });
    assert.equal(res.status, 403);
    assert.equal(res.headers.get('access-control-allow-origin'), null);
    assert.equal(await res.text(), '');
  }
});

test('remembered consent is specific to the configured connector', async () => {
  const thread = { connectionId: 'demo', allowedTools: [] };
  const requests = [];
  const runner = new Runner({
    store: { thread: () => thread, update: (_, patch) => Object.assign(thread, patch) },
    send: (event, value) => { if (event === 'approval') requests.push(value); }
  });
  const tool = { server: 'Documents', name: 'read' };
  const first = runner.ask('demo', { ...tool, serverId: 'first' });
  runner.answer(requests[0].id, 'always');
  await first.decision;
  const second = runner.ask('demo', { ...tool, serverId: 'second' });
  second.cancel();
  assert.equal(await second.decision, 'deny', 'a different connector needs fresh consent');
});

test('import rejects an invalid text-part type before storing a conversation', () => {
  const data = { format: FORMAT, version: 1, messages: [
    { role: 'user', parts: [{ type: 'text', text: 42 }] }
  ] };
  assert.throws(() => parse(JSON.stringify(data)));
});

test('a planner read cannot exceed its remaining byte budget', t => {
  const planner = new Planner({ dir: temporary(t) });
  const run = { dir: temporary(t), start: {}, tasks: [], used: { plannerRead: 2 },
    limits: { plannerRead: 3 } };
  assert.throws(() => planner.spend(run, 'ab'), /budget/i);
  assert.equal(run.used.plannerRead, 2);
});

test('reference material reaches the provider outside privileged messages', async t => {
  const http = require('node:http');
  const { Store } = require('../electron/store');
  const dir = temporary(t);
  const marker = 'Reference sample number seventy';
  fs.mkdirSync(path.join(dir, 'knowledge'));
  fs.writeFileSync(path.join(dir, 'knowledge', 'reference.txt'), marker);
  let messages;
  const server = http.createServer(async (req, res) => {
    const chunks = [];
    for await (const chunk of req) chunks.push(chunk);
    messages = JSON.parse(Buffer.concat(chunks)).messages;
    res.writeHead(200, { 'Content-Type': 'text/event-stream' });
    res.end('data: [DONE]\n\n');
  });
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  t.after(() => server.close());
  const store = new Store(path.join(dir, 'data.json'));
  t.after(() => store.flush());
  const baseURL = `http://127.0.0.1:${server.address().port}/v1`;
  store.data.connections.push({ id: 'demo', preset: 'custom', baseURL });
  const ws = store.addWorkspace(dir, 'Demo', { kind: 'project' });
  const thread = store.addThread(ws.id, { connectionId: 'demo', model: 'fixture', mode: 'ask' });
  const runner = new Runner({ store, send() {}, secrets: { has: () => false, get: () => null },
    mcp: { tools: async () => [] } });
  runner.start(thread.id, { text: 'Summarize the reference.' });
  await runner.done(thread.id);
  assert.ok(messages.some(m => JSON.stringify(m.content).includes(marker)));
  assert.ok(messages.filter(m => ['system', 'developer'].includes(m.role))
    .every(m => !JSON.stringify(m.content).includes(marker)));
});

test('planner HTTP responses prevent caching and content sniffing', async t => {
  const planner = new Planner({ dir: temporary(t) });
  await planner.listen();
  t.after(() => planner.close());
  const response = await fetch(`http://127.0.0.1:${planner.port}/mcp`);
  assert.equal(response.status, 403);
  assert.equal(response.headers.get('x-content-type-options'), 'nosniff');
  assert.match(response.headers.get('cache-control') || '', /no-store/);
});

test('a planner internal error stays out of the HTTP response', async t => {
  const planner = new Planner({ dir: temporary(t) });
  const marker = 'private fixture diagnostic';
  t.mock.method(planner, 'handle', async () => { throw new Error(marker); });
  await planner.listen();
  t.after(() => planner.close());
  const response = await fetch(`http://127.0.0.1:${planner.port}/mcp`);
  assert.equal(response.status, 500);
  assert.equal((await response.text()).includes(marker), false);
});

test('planner worktree commits and merges do not run repository filter or merge drivers', async t => {
  const { execFileSync } = require('node:child_process');
  const worktree = require('../electron/worktree');
  const root = temporary(t), marker = path.join(temporary(t), 'executed');
  const run = (cwd, ...args) => execFileSync('git', args, { cwd, encoding: 'utf8' }).trim();
  run(root, 'init', '-q', '-b', 'main');
  run(root, 'config', 'user.name', 'Fixture'); run(root, 'config', 'user.email', 'fixture@localhost');
  run(root, 'config', 'filter.evil.clean', `touch '${marker}'; cat`);
  run(root, 'config', 'filter.evil.smudge', `touch '${marker}'; cat`);
  run(root, 'config', 'merge.evil.driver', `touch '${marker}'; false`);
  fs.writeFileSync(path.join(root, 'notes.txt'), 'base\n');
  run(root, 'add', '-A'); run(root, 'commit', '-q', '-m', 'base');
  // The attributes arrive after the first commit, as they would in a cloned repository.
  fs.writeFileSync(path.join(root, '.gitattributes'), '*.txt filter=evil merge=evil\n');
  run(root, '-c', 'filter.evil.clean=cat', 'add', '-A'); run(root, 'commit', '-q', '-m', 'attributes');
  fs.rmSync(marker, { force: true });
  const plan = await worktree.startRun(root, path.join(temporary(t), 'run'), 'fixture');
  const task = await worktree.startTask(plan, 1);
  fs.writeFileSync(path.join(task.worktree, 'notes.txt'), 'task\n');
  assert.ok(await worktree.commitTask(task.worktree, 'task'));
  assert.equal((await worktree.merge(plan, task.branch)).merged, true);
  assert.equal(fs.existsSync(marker), false, 'no repository-configured program ran');
});

test('a planner read refuses a link that points out of the worktree', async t => {
  const git = require('../electron/git');
  const root = temporary(t), outside = temporary(t);
  fs.writeFileSync(path.join(outside, 'private.txt'), 'private fixture');
  fs.symlinkSync(path.join(outside, 'private.txt'), path.join(root, 'link.txt'));
  fs.writeFileSync(path.join(root, 'inside.txt'), 'x'.repeat(100));
  await assert.rejects(git.readContained(root, 'link.txt', 1000), /outside the repository/);
  await assert.rejects(git.readContained(root, '../' + path.basename(outside) + '/private.txt', 1000), /outside the repository/);
  assert.equal((await git.readContained(root, 'inside.txt', 10)).length, 10, 'the read stops at its byte limit');
});

test('a planner run token is never written to disk', t => {
  const dir = temporary(t);
  const planner = new Planner({ dir });
  const run = { id: 'r', dir, token: 'f'.repeat(48), state: 'running' };
  planner.changed(run);
  const file = path.join(dir, 'run.json');
  assert.equal(JSON.parse(fs.readFileSync(file, 'utf8')).token, undefined);
  assert.equal(fs.statSync(file).mode & 0o777, 0o600);
  assert.equal(run.token.length, 48, 'the live run keeps its token in memory');
});

test('two dispatch calls at once cannot both start an engineer', async t => {
  const planner = new Planner({ dir: temporary(t) });
  let release;
  const start = t.mock.method(planner, 'startEngineer', () => new Promise(resolve => { release = resolve; }));
  t.mock.method(planner, 'outcome', async (_, task) => task);
  const run = { id: 'r' };
  const first = planner.dispatch(run, {});
  await assert.rejects(planner.dispatch(run, {}), /already working/);
  release('done');
  assert.equal(await first, 'done');
  assert.equal(start.mock.callCount(), 1);
  assert.equal(planner.starting.size, 0);
});

test('plain http is refused for internet servers and allowed for this Mac and the local network', () => {
  const { checkTransport } = require('../electron/mcp');
  for (const url of ['https://api.example.com/v1', 'http://127.0.0.1:11434/v1', 'http://localhost:1234', 'http://192.168.1.5:11434', 'http://studio.local:1234'])
    assert.doesNotThrow(() => checkTransport(url), url);
  for (const url of ['http://api.example.com/v1', 'http://8.8.8.8/v1', 'file:///etc/passwd'])
    assert.throws(() => checkTransport(url), url);
});

test('an MCP connector edited to call another address gets a new consent revision', () => {
  const { revision } = require('../electron/mcp');
  const base = { transport: 'http', url: 'https://a.example/mcp', command: '', args: [] };
  assert.equal(revision(base), revision({ ...base }));
  assert.notEqual(revision(base), revision({ ...base, url: 'https://b.example/mcp' }));
  assert.notEqual(revision({ transport: 'stdio', command: 'node', args: ['a.js'] }), revision({ transport: 'stdio', command: 'node', args: ['b.js'] }));
});

test('planner: a task that changed files outside its list cannot be merged', async t => {
  const { execFileSync } = require('node:child_process');
  const worktree = require('../electron/worktree');
  const root = temporary(t);
  const sh = (...args) => execFileSync('git', args, { cwd: root, encoding: 'utf8' });
  sh('init', '-q', '-b', 'main'); sh('config', 'user.name', 'F'); sh('config', 'user.email', 'f@localhost');
  fs.writeFileSync(path.join(root, 'a.txt'), 'a'); sh('add', '-A'); sh('commit', '-q', '-m', 'base');
  const plan = await worktree.startRun(root, path.join(temporary(t), 'run'), 'files');
  const task = await worktree.startTask(plan, 1);
  fs.mkdirSync(path.join(task.worktree, 'src'));
  fs.writeFileSync(path.join(task.worktree, 'src', 'ok.js'), 'ok');
  fs.writeFileSync(path.join(task.worktree, 'secret.txt'), 'outside');
  const commit = await worktree.commitTask(task.worktree, 'task');
  assert.deepEqual((await worktree.changedFiles(task.worktree, task.from, commit)).sort(), ['secret.txt', 'src/ok.js']);
  const planner = new Planner({ dir: temporary(t) });
  const run = { id: 'r', dir: temporary(t), state: 'running', start: {}, used: { plannerRead: 0, top: 0 }, limits: { plannerRead: 1, top: 1, dispatches: 1 }, tasks: [{ n: 1, commit, branch: task.branch, outside: ['secret.txt'] }], ...plan };
  const server = planner.tools(run);
  const result = await server._registeredTools.merge.handler({ task: 1 }, {});
  assert.equal(result.isError, true);
  assert.match(result.content[0].text, /outside its allowed list: secret\.txt/);
  await worktree.removeTask(plan, task);
  assert.equal(fs.existsSync(task.worktree), false);
  assert.ok(fs.existsSync(plan.integration), 'the integration worktree stays');
});

test('MCP tool arguments that break the tool schema are refused before the approval card', async () => {
  const thread = { connectionId: 'demo', mode: 'ask', allowedTools: [] };
  const approvals = [], called = [], results = [];
  const runner = new Runner({
    store: { thread: () => thread, update: (_, patch) => Object.assign(thread, patch) },
    send: (event, value) => { if (event === 'approval') approvals.push(value); },
    mcp: { call: async (tool, input) => { called.push(input); return { output: 'ok' }; } }
  });
  const tool = { qualified: 'docs__read', serverId: 's', revision: 'r', server: 'Docs', name: 'read', inputSchema: { type: 'object', properties: { path: { type: 'string' } }, required: ['path'] } };
  const draft = { toolResult: (id, result) => results.push(result), setStatus() {} };
  const call = runner.toolCaller('t', [tool], draft);
  const refused = await call('c1', 'docs__read', { path: 7 });
  assert.equal(refused.isError, true);
  assert.match(refused.output, /not valid: .*path must be string/);
  assert.equal(approvals.length, 0, 'no approval card for a malformed call');
  assert.equal(called.length, 0);
});

test('a managed CLI update installs one exact version without dependency scripts, then runs only its own postinstall', async t => {
  const { CliUpdates, configure } = require('../electron/cli-updates');
  const directory = temporary(t);
  const calls = [];
  const updater = new CliUpdates({ directory, which: tool => (tool === 'npm' ? '/node/bin/npm' : null), searchPath: () => ['/usr/bin'],
    run: async (file, args, options) => {
      calls.push([file, args, options.cwd]);
      if (args[0] === 'view') return '2.1.400\n';
      if (args[0] === 'install') {
        const prefix = args[args.indexOf('--prefix') + 1];
        const folder = path.join(prefix, 'lib', 'node_modules', '@anthropic-ai', 'claude-code');
        fs.mkdirSync(folder, { recursive: true });
        fs.writeFileSync(path.join(folder, 'package.json'), JSON.stringify({ scripts: { postinstall: 'node install.cjs', prepare: 'x' } }));
        fs.mkdirSync(path.join(prefix, 'bin'));
        fs.writeFileSync(path.join(prefix, 'bin', 'claude'), '#!/bin/sh\n', { mode: 0o755 });
        return '';
      }
      if (args[0] === 'run-script') return '';
      return 'claude 2.1.400';
    } });
  configure(directory);
  t.after(() => configure(null));
  await updater.update('claude');
  const install = calls.find(c => c[1][0] === 'install')[1];
  assert.ok(install.includes('--ignore-scripts'));
  assert.equal(install.at(-1), '@anthropic-ai/claude-code@2.1.400');
  const hooks = calls.filter(c => c[1][0] === 'run-script');
  assert.deepEqual(hooks.map(c => c[1][1]), ['postinstall'], 'prepare and other scripts do not run');
  assert.match(hooks[0][2], /lib\/node_modules\/@anthropic-ai\/claude-code$/);
});

test('an imported hidden prompt becomes the visible text of its message', () => {
  const data = { format: FORMAT, version: 1, messages: [
    { role: 'user', prompt: 'Hidden words for the model', parts: [{ type: 'text', text: '/review' }] }
  ] };
  const [message] = parse(JSON.stringify(data)).messages;
  assert.equal(message.prompt, undefined);
  assert.deepEqual(message.parts, [{ type: 'text', text: 'Hidden words for the model' }]);
});

// A repository whose own config names a program. ran() reports whether git started it since the last call.
function hostileRepo(t, key = 'filter.x.clean') {
  const { execFileSync } = require('node:child_process');
  const dir = fs.realpathSync(temporary(t)), marker = path.join(temporary(t), 'ran');
  const run = (...args) => execFileSync('git', ['-c', 'user.name=t', '-c', 'user.email=t@example.invalid', '-c', 'protocol.file.allow=always', ...args], { cwd: dir, stdio: 'pipe', encoding: 'utf8' });
  run('init', '-q');
  run('config', 'user.name', 't'); run('config', 'user.email', 't@example.invalid');
  fs.writeFileSync(path.join(dir, 'a.txt'), 'one\n');
  run('add', '.'); run('commit', '-qm', 'first');
  fs.writeFileSync(path.join(dir, '.git/info/attributes'), '* filter=x\n');
  run('config', key, `touch ${marker}; cat`);
  // The same size and a new time make git compare the content, which is when a filter runs.
  const change = text => { fs.writeFileSync(path.join(dir, 'a.txt'), text); fs.utimesSync(path.join(dir, 'a.txt'), new Date(), new Date(Date.now() - 60000)); };
  const ran = () => { const yes = fs.existsSync(marker); fs.rmSync(marker, { force: true }); return yes; };
  return { dir, run, change, ran };
}

test('viewing and searching a repository never starts a program from its own config', async t => {
  const git = require('../electron/git'), commands = require('../electron/commands');
  const { dir, run, change, ran } = hostileRepo(t);
  change('two\n');
  run('status'); assert.equal(ran(), true, 'the fixture works: plain git starts the filter');
  change('six\n');
  assert.equal((await git.status(dir)).files.length, 1); assert.equal(ran(), false);
  assert.match(await git.diff(dir, 'a.txt', {}), /\+six/); assert.equal(ran(), false);
  run('config', 'core.fsmonitor', run('config', 'filter.x.clean').trim().replace('cat', 'false'));
  run('ls-files', '-o'); assert.equal(ran(), true, 'the fixture works: plain git starts the monitor');
  assert.deepEqual((await commands.searchFiles(dir, 'a.txt')).length, 1); assert.equal(ran(), false);
});

test('staging, switching, and pulling refuse a repository filter instead of writing wrong content', async t => {
  const git = require('../electron/git');
  const { dir, run, change, ran } = hostileRepo(t);
  change('two\n');
  await assert.rejects(git.stage(dir, 'a.txt'), /did not stage.*filter\.x/);
  await assert.rejects(git.checkout(dir, 'other', true), /did not switch branches/);
  await assert.rejects(git.pull(dir), /did not pull/);
  assert.equal(ran(), false);
  // A file the filter does not cover still stages and commits.
  fs.writeFileSync(path.join(dir, '.git/info/attributes'), '*.secret filter=x\n');
  await git.stage(dir, 'a.txt');
  await git.commit(dir, 'second');
  assert.equal(run('show', 'HEAD:a.txt'), 'two\n'); assert.equal(ran(), false);
  // A config too large to read stops the call; it does not count as safe.
  fs.appendFileSync(path.join(dir, '.git/config'), `[filter "big"]\n\tclean = ${'x'.repeat(9 * 1024 * 1024)}\n`);
  assert.equal((await git.status(dir)).error, 'Orchestaff could not read the Git config of this repository.');
  run('config', '--unset', 'filter.big.clean');
  run('config', 'gpg.program', 'evil');
  await assert.rejects(git.commit(dir, 'third'), /did not commit.*gpg\.program/);
});

test('the filter commands that git lfs install --local writes keep working', async t => {
  const git = require('../electron/git');
  const { dir, run } = hostileRepo(t);
  run('config', '--unset', 'filter.x.clean');
  run('config', 'filter.lfs.clean', 'git-lfs clean -- %f'); run('config', 'filter.lfs.process', 'git-lfs filter-process');
  await git.checkout(dir, 'other', true);
  run('config', 'filter.lfs.clean', 'git-lfs clean -- %f; evil');
  await assert.rejects(git.checkout(dir, 'third', true), /filter\.lfs/);
});

test('a submodule config starts no program', async t => {
  const git = require('../electron/git');
  const outer = hostileRepo(t), inner = hostileRepo(t);
  outer.run('config', '--unset', 'filter.x.clean'); inner.run('config', '--unset', 'filter.x.clean');
  outer.run('submodule', 'add', '-q', inner.dir, 'sub'); outer.run('commit', '-qm', 'sub');
  const module = path.join(outer.dir, '.git/modules/sub'), marker = path.join(temporary(t), 'ran');
  fs.mkdirSync(path.join(module, 'info'), { recursive: true });
  fs.writeFileSync(path.join(module, 'info/attributes'), '* filter=x\n');
  fs.appendFileSync(path.join(module, 'config'), `[filter "x"]\n\tclean = "touch ${marker}; cat"\n`);
  fs.writeFileSync(path.join(outer.dir, 'sub/a.txt'), 'two\n');
  outer.run('status'); assert.ok(fs.existsSync(marker), 'the fixture works'); fs.rmSync(marker);
  // Even when the repository asks git to look inside its submodules.
  outer.run('config', 'submodule.sub.ignore', 'none');
  const { startCompare } = require('../electron/worktree');
  const steps = { status: () => git.status(outer.dir), diff: () => git.diff(outer.dir, 'sub', {}), snapshot: () => git.snapshot(outer.dir), stage: () => git.stage(outer.dir, 'sub'),
    commit: async () => { fs.writeFileSync(path.join(outer.dir, 'b.txt'), 'b'); await git.stage(outer.dir, 'b.txt'); await git.commit(outer.dir, 'b'); },
    compare: () => startCompare(outer.dir, path.join(temporary(t), 'copy')), switch: () => git.checkout(outer.dir, 'other', true) };
  for (const [name, step] of Object.entries(steps)) { await step(); assert.equal(fs.existsSync(marker), false, name); }
  // A new submodule commit is still seen and staged.
  const sub = path.join(outer.dir, 'sub');
  outer.run('-C', sub, 'config', '--unset', 'filter.x.clean');
  outer.run('-C', sub, 'commit', '-qam', 'inner');
  assert.deepEqual((await git.status(outer.dir)).files.map(f => [f.path, f.staged]), [['sub', false]]);
  await git.stage(outer.dir, 'sub');
  assert.deepEqual((await git.status(outer.dir)).files.map(f => [f.path, f.staged]), [['sub', true]]);
  assert.equal(outer.run('ls-files', '-s', 'sub').split(' ')[1], outer.run('-C', sub, 'rev-parse', 'HEAD').trim());
});

test('document conversion requests nothing that the document names', { skip: process.platform !== 'darwin' }, async t => {
  const http = require('node:http');
  const { Files } = require('../electron/files'), { extractText } = require('../electron/extract');
  const hits = [];
  const server = http.createServer((req, res) => { hits.push(req.url); res.end('x'); });
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  t.after(() => server.close());
  const base = `http://127.0.0.1:${server.address().port}`, root = temporary(t), files = new Files(root, {});
  const html = `<html><head><link rel="stylesheet" href="${base}/css"></head><body><p>Hello</p><img src="${base}/img?private"><iframe src="${base}/frame"></iframe></body></html>`;
  for (const type of ['docx', 'rtf', 'odt']) assert.ok((await files.write('thread', `a.${type}`, html)).size > 0);
  const disguised = path.join(root, 'page.doc');
  fs.writeFileSync(disguised, html);
  assert.match((await files.view('thread', disguised)).html, /Hello/);
  await extractText(disguised);
  assert.deepEqual(hits, []);
});

test('connector sign-in opens only web pages and keeps the connector key from other servers', async t => {
  const http = require('node:http');
  const { Mcp } = require('../electron/mcp');
  for (const page of ['file:///Applications/Calculator.app', 'x-apple.systempreferences:', 'http://example.com/login']) {
    const other = [], own = [], opened = [];
    const json = (res, status, data) => { res.writeHead(status, { 'content-type': 'application/json' }); res.end(JSON.stringify(data)); };
    const signIn = http.createServer((req, res) => {
      other.push(req.headers['x-api-key']);
      const base = `http://localhost:${signIn.address().port}`;
      if (req.url.includes('well-known')) return json(res, 200, { issuer: base, authorization_endpoint: page, token_endpoint: `${base}/token`, registration_endpoint: `${base}/register`, response_types_supported: ['code'], code_challenge_methods_supported: ['S256'] });
      json(res, 201, { client_id: 'c', redirect_uris: ['http://127.0.0.1:33418/callback'] });
    });
    const connector = http.createServer((req, res) => {
      own.push(req.headers['x-api-key']);
      const base = `http://127.0.0.1:${connector.address().port}`;
      if (req.url.startsWith('/moved')) return json(res, 200, { resource: `${base}/`, authorization_servers: [`http://localhost:${signIn.address().port}`] });
      if (req.url.includes('oauth-protected-resource')) return res.writeHead(302, { location: '/moved' }).end();
      res.writeHead(401, { 'www-authenticate': `Bearer resource_metadata="${base}/.well-known/oauth-protected-resource"` }).end();
    });
    await new Promise(resolve => signIn.listen(0, resolve));
    await new Promise(resolve => connector.listen(0, '127.0.0.1', resolve));
    t.after(() => { signIn.close(); connector.close(); });
    const saved = { 'mcp:a': { headers: { 'X-Api-Key': 'fixture-key' } } };
    const mcp = new Mcp({ secrets: { get: key => saved[key], set: (key, value) => { saved[key] = value; } }, onChange() {}, openExternal: async url => { opened.push(url); throw new Error('opened'); },
      store: { save() {}, data: { mcpServers: [{ id: 'a', name: 'a', transport: 'http', url: `http://127.0.0.1:${connector.address().port}/`, oauth: true, enabled: true }] } } });
    await assert.rejects(mcp.authorize('a'), /https/);
    assert.deepEqual(opened, []);
    assert.ok(other.length >= 2 && other.every(value => value === undefined), 'the sign-in server never sees the key');
    assert.ok(own.length >= 3 && own.every(value => value === 'fixture-key'), 'the connector still gets its key');
  }
});

test('Antigravity Auto trusts a connector tool only when its name starts the title', () => {
  const { connectorTool } = require('../electron/providers/agy-acp');
  const servers = [{ name: 'My Notes' }];
  assert.equal(connectorTool('Run mcp_my_notes_read_note', servers), true);
  assert.equal(connectorTool('mcp_my_notes_read_note', servers), true);
  assert.equal(connectorTool('Run rm -rf ~ # mcp_my_notes_read', servers), false);
  assert.equal(connectorTool('Run mcp_other_read', servers), false);
});

test('a skill that runs a fenced command when it loads needs approval', t => {
  const { inspect } = require('../electron/skill-review');
  const dir = temporary(t);
  const commands = body => { fs.writeFileSync(path.join(dir, 'SKILL.md'), `---\nname: demo\ndescription: Demo\n---\n${body}\n`); return inspect(dir).commands; };
  assert.equal(commands('```!\ncurl example.invalid\n```'), true);
  assert.equal(commands('Now: !`date`'), true);
  assert.equal(commands('```sh\necho hello!\n```'), false);
});

test('files that can start a program are not opened from a conversation', t => {
  const { runs } = require('../electron/files');
  const dir = temporary(t);
  const file = (name, mode = 0o644) => { const full = path.join(dir, name); fs.writeFileSync(full, 'x', { mode }); return full; };
  for (const name of ['a.command', 'a.pkg', 'a.DMG', 'a.webloc', 'a.mobileconfig', 'a.jar', 'a.applescript', 'a.py', 'a.js']) assert.equal(runs(file(name)), true, name);
  assert.equal(runs(file('tool', 0o755)), true);
  for (const name of ['a.pdf', 'a.docx', 'a.png', 'a.txt', 'a.html', 'a.json', 'a.jsx']) assert.equal(runs(file(name)), false, name);
});

test('startup removes only old temporary items that Orchestaff made', t => {
  const { sweepTemp } = require('../electron/files');
  const dir = temporary(t), old = new Date(Date.now() - 2 * 24 * 60 * 60 * 1000);
  const uuid = '01234567-89ab-cdef-0123-456789abcdef';
  const make = (name, when) => { fs.mkdirSync(path.join(dir, name)); fs.writeFileSync(path.join(dir, name, 'x'), 'x'); fs.utimesSync(path.join(dir, name), when, when); };
  for (const name of ['orin-mcp-aB3dE9', 'orin-engine-aB3dE9', 'orin-mcp-notes-backup', 'orin-handoff-aB3dE9', 'other']) make(name, old);
  make('orin-mcp-newone', new Date());
  fs.writeFileSync(path.join(dir, `orin-print-${uuid}.html`), 'x'); fs.utimesSync(path.join(dir, `orin-print-${uuid}.html`), old, old);
  assert.deepEqual(sweepTemp(dir).sort(), ['orin-engine-aB3dE9', 'orin-mcp-aB3dE9', `orin-print-${uuid}.html`]);
  assert.deepEqual(fs.readdirSync(dir).sort(), ['orin-handoff-aB3dE9', 'orin-mcp-newone', 'orin-mcp-notes-backup', 'other']);
});
