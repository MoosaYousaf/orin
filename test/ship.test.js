const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const http = require('node:http');
const os = require('node:os');
const path = require('node:path');
const { execFileSync } = require('node:child_process');
const git = require('../electron/git');
const shipping = require('../electron/shipping');
const { parseReply, firstRequest, buildHandoff, shipChecks, safe, isLong } = require('../electron/ship.mjs');
const { Store } = require('../electron/store');
const { Runner } = require('../electron/runner');

const text = value => [{ type: 'text', text: value }];
const user = (value, extra) => ({ id: value, role: 'user', parts: text(value), at: Date.now(), ...extra });
const edit = file => ({ role: 'assistant', parts: [{ type: 'tool', name: 'Edit', status: 'done', input: { file_path: file } }] });

function repo(t) {
  const base = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'orin-ship-')));
  t.after(() => fs.rmSync(base, { recursive: true, force: true }));
  const dir = path.join(base, 'work'), remote = path.join(base, 'remote.git');
  fs.mkdirSync(dir);
  const run = (...args) => execFileSync('git', args, { cwd: dir, encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] }).trim();
  execFileSync('git', ['init', '-q', '--bare', remote]);
  run('init', '-q', '-b', 'main'); run('config', 'user.email', 'a@example.com'); run('config', 'user.name', 'A');
  const write = (name, body) => fs.writeFileSync(path.join(dir, name), body);
  write('a.txt', '1\n'); write('b.txt', '1\n'); write('old name.txt', 'a long line that a rename keeps\n'); run('add', '.'); run('commit', '-qm', 'init');
  run('remote', 'add', 'origin', remote); run('push', '-q', '-u', 'origin', 'main');
  return { base, dir, remote, run, write };
}

test('ship: the commit holds only the chosen files, and a file staged before stays staged', async t => {
  const { dir, run, write } = repo(t);
  write('a.txt', '2\n'); write('b.txt', '2\n'); write('new [1].txt', 'x\n'); write('other.txt', 'x\n');
  run('add', 'b.txt');
  const id = await git.commitFiles(dir, ['a.txt', 'new [1].txt'], 'Two files');
  assert.equal(id, run('rev-parse', 'HEAD'));
  assert.deepEqual(run('show', '--name-only', '--format=', 'HEAD').split('\n').sort(), ['a.txt', 'new [1].txt']);
  assert.equal(run('diff', '--cached', '--name-only'), 'b.txt');
  assert.equal(run('ls-files', '-o'), 'other.txt');
});

test('ship: a staged rename and a deleted file are committed whole', async t => {
  const { dir, run } = repo(t);
  run('mv', 'old name.txt', 'moved.txt'); fs.rmSync(path.join(dir, 'a.txt'));
  await git.commitFiles(dir, ['moved.txt', 'a.txt'], 'Move and delete');
  assert.equal(run('status', '--porcelain'), '');
  assert.deepEqual(run('ls-files').split('\n'), ['b.txt', 'moved.txt']);
});

test('ship: a refused commit leaves a new file untracked, and an unchanged file is refused', async t => {
  const { dir, run, write } = repo(t);
  write('new.txt', 'x\n');
  await assert.rejects(git.commitFiles(dir, ['new.txt', 'a.txt'], 'x'), /a\.txt has no changes/);
  await assert.rejects(git.commitFiles(dir, ['../outside.txt'], 'x'), /no changes/);
  run('config', 'user.useConfigOnly', 'true'); run('config', '--unset', 'user.email');
  const home = process.env.HOME; process.env.HOME = dir;
  try { await assert.rejects(git.commitFiles(dir, ['new.txt'], 'x')); } finally { process.env.HOME = home; }
  assert.equal(run('status', '--porcelain'), '?? new.txt');
});

test('ship: a filter of the repository stops the commit, so an encrypted file is not saved as plain text', async t => {
  const { dir, run, write } = repo(t);
  write('.gitattributes', 'secret.txt filter=crypt\n'); write('secret.txt', 'plain\n');
  run('config', 'filter.crypt.clean', 'touch ran; cat');
  await assert.rejects(git.commitFiles(dir, ['secret.txt'], 'x'), /starts a program/);
  assert.equal(fs.existsSync(path.join(dir, 'ran')), false);
});

test('ship: a rejected push keeps the commit and says which step failed', async t => {
  const { base, dir, remote, run, write } = repo(t);
  const other = path.join(base, 'other');
  execFileSync('git', ['clone', '-q', '-b', 'main', remote, other]);
  fs.writeFileSync(path.join(other, 'c.txt'), 'x');
  for (const args of [['add', '.'], ['-c', 'user.name=B', '-c', 'user.email=b@example.com', 'commit', '-qm', 'other'], ['push', '-q']]) execFileSync('git', args, { cwd: other, stdio: 'ignore' });
  write('a.txt', '2\n');
  const result = await shipping.publish(dir, { paths: ['a.txt'], message: 'Mine', push: true });
  assert.match(result.error, /^The push failed: /);
  assert.equal(result.commit, run('rev-parse', 'HEAD'));
  assert.equal(result.pushed, false);
  assert.match((await shipping.publish(dir, { paths: ['a.txt'], message: 'Again' })).error, /^The commit failed: /);
});

test('ship: the files of the conversation are known, and mixed work is marked', async t => {
  const { dir, write } = repo(t);
  write('b.txt', 'dirty\n');
  // The checkpoint is of the time before the first turn, so b.txt was dirty then. Git dates have whole seconds.
  const first = user('Start', { checkpoint: await git.snapshot(dir), at: Date.now() + 1000 });
  write('a.txt', '2\n'); write('b.txt', '3\n'); write('shell.txt', 'x\n'); write('old name.txt', 'x\n');
  const thread = { createdAt: 1, messages: [first, edit(path.join(dir, 'a.txt')), edit('b.txt'), edit(path.join(dir, 'old name.txt')), edit('/etc/hosts')] };
  const others = [{ updatedAt: 2, createdAt: 1, messages: [edit(path.join(dir, 'old name.txt'))] }];
  const work = await shipping.inspect(dir, thread, others);
  assert.deepEqual(work.files.map(f => [f.path, f.own, f.mixed]), [['a.txt', true, null], ['b.txt', true, 'before'], ['old name.txt', true, 'another'], ['shell.txt', false, null]]);
  assert.deepEqual([work.remote, work.upstream, work.ahead], [true, 'origin/main', 0]);
  assert.equal(shipping.checkFacts(work).uncommitted, 3);
  assert.equal(await shipping.inspect(os.tmpdir(), thread), null, 'a folder outside Git has no work part');
});

test('ship: the first request stays word for word, also after a compact and over many handoffs', () => {
  const request = 'Fix the parser.\n\n> keep this quote\n## and this heading';
  const messages = [user(request), { role: 'assistant', compact: true, parts: text('A summary') }, user('Now paint it red')];
  assert.equal(firstRequest(messages), request);
  const one = buildHandoff({ title: 'Parser', messages, notes: '## Done\nAll.', files: ['a.js'], tests: 'passed' });
  assert.match(one, /> Fix the parser\.\n>\n> > keep this quote\n> ## and this heading/);
  assert.match(one, /## Files this conversation changed\n- a\.js\n\n## Tests\nLast test run: passed\./);
  const two = buildHandoff({ title: 'Parser · 2', messages: [user('/ship'), user(one)], notes: '' });
  assert.equal(firstRequest([user(two)]), request);
  assert.match(two, /## Open work and next step/, 'without a reply the sections are there to fill in');
  assert.equal(firstRequest([{ role: 'user', parts: [{ type: 'file', name: 'spec.pdf' }] }]), '[Attached: spec.pdf]');
});

test('ship: the commit message leaves the handoff, and a heading in a code block is not a section', () => {
  const reply = 'Here it is.\n\n## Done\n```md\n## Commit message\nnot this\n```\n## Commit message\n```\nFix the parser\n\nDetails\n```\n';
  assert.deepEqual(parseReply(reply), { commit: 'Fix the parser\n\nDetails', notes: '## Done\n```md\n## Commit message\nnot this\n```' });
  assert.deepEqual(parseReply('Only prose.'), { commit: '', notes: 'Only prose.' });
  assert.equal(parseReply('').notes, '');
});

test('ship: running work, a changed file, a draft, and a missing handoff are each not safe; not pushed is a warning', () => {
  const clean = { running: false, tasks: false, openRuns: false, draft: false, handoff: true, git: { uncommitted: 0, remote: true, upstream: 'origin/main', ahead: 0 } };
  assert.ok(shipChecks(clean).every(c => c.state === 'ok'));
  for (const bad of [{ running: true }, { tasks: true }, { openRuns: true }, { draft: true }, { handoff: false }, { git: { ...clean.git, uncommitted: 1 } }]) assert.equal(safe(shipChecks({ ...clean, ...bad })), false, JSON.stringify(bad));
  for (const warn of [{ ahead: 2 }, { upstream: null }, { remote: false }]) {
    const checks = shipChecks({ ...clean, git: { ...clean.git, ...warn } });
    assert.ok(safe(checks) && checks.some(c => c.state === 'warn'), JSON.stringify(warn));
  }
  assert.equal(shipChecks({ ...clean, git: null }).length, 3);
});

test('ship: the suggestion needs a mostly full context or 40 messages', () => {
  const reply = used => ({ role: 'assistant', parts: [], usage: { used, window: 100 } });
  assert.equal(isLong([user('a'), reply(69)]), false);
  assert.equal(isLong([user('a'), reply(70)]), true);
  assert.equal(isLong([reply(90), reply(10)]), false, 'the last reply counts');
  assert.equal(isLong(Array.from({ length: 40 }, () => user('a'))), true);
});

test('ship: titles count up, and a rule for /ship in the workspace is found', async t => {
  assert.deepEqual(['Parser', 'Parser · 2', 'Parser · 9'].map(shipping.nextTitle), ['Parser · 2', 'Parser · 3', 'Parser · 10']);
  const { dir, write } = repo(t);
  write('AGENTS.md', 'See docs/ship.md and path/ship.\n');
  assert.equal(await shipping.ownRule(dir), false);
  write('AGENTS.md', '- `/ship` commits and pushes.\n');
  assert.equal(await shipping.ownRule(dir), true);
});

test('ship: the handoff turn has no tools, is marked, and new work clears the shipped mark', async t => {
  const root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'orin-ship-run-')));
  const requests = [];
  const server = http.createServer((req, res) => {
    let body = ''; req.on('data', c => { body += c; }).on('end', () => {
      requests.push(JSON.parse(body));
      res.writeHead(200, { 'Content-Type': 'text/event-stream' });
      res.end(`data: ${JSON.stringify({ choices: [{ delta: { content: '## Done\nAll.' }, finish_reason: 'stop' }] })}\n\ndata: [DONE]\n\n`);
    });
  });
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  t.after(() => { server.close(); fs.rmSync(root, { recursive: true, force: true }); });
  const store = new Store(path.join(root, 'data.json'));
  store.data.connections.push({ id: 'api', preset: 'custom', name: 'Fake', baseURL: `http://127.0.0.1:${server.address().port}/v1` });
  const runner = new Runner({ store, secrets: { get() {}, has: () => false }, mcp: { tools: async () => [{ qualified: 'n__read', server: 'N', name: 'read', description: '', inputSchema: { type: 'object' } }] }, send() {} });
  const thread = store.addThread(store.addWorkspace(root).id, { connectionId: 'api', model: 'm', effort: '', mode: 'full' });
  store.append(thread.id, { role: 'user', parts: text('Start') }); store.append(thread.id, { role: 'assistant', parts: text('Done') });
  runner.start(thread.id, { text: '/ship' }, { ship: true });
  const reply = await runner.done(thread.id);
  assert.equal(reply.error, undefined);
  assert.equal(reply.ship, true);
  assert.equal(requests[0].tools?.length || 0, 0);
  assert.match(JSON.stringify(requests[0].messages.at(-1)), /Write the handoff of this conversation/);
  assert.equal(store.thread(thread.id).messages.at(-2).parts[0].text, '/ship');
  store.update(thread.id, { shipped: { to: 'x' }, shipDismissed: true });
  assert.equal('shipped' in store.copy(thread.id, 'Copy'), false);
  runner.start(thread.id, { text: 'More' });
  assert.equal(store.thread(thread.id).shipped, null);
  const next = await runner.done(thread.id);
  assert.equal(next.ship, undefined);
  assert.ok(requests[1].tools.length > 0);
  store.flush();
});
