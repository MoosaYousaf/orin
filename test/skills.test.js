const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const http = require('node:http');
const { frontmatter, problems, discover } = require('../electron/skills');
const { SkillLibrary, treeHash } = require('../electron/skill-library');
const { SkillDelivery } = require('../electron/skill-delivery');
const commands = require('../electron/commands');
const cli = require('../electron/providers/cli');
const { Store } = require('../electron/store');
const { Mcp } = require('../electron/mcp');
const { Runner } = require('../electron/runner');

const tmp = prefix => fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), prefix)));
const write = (file, text) => { fs.mkdirSync(path.dirname(file), { recursive: true }); fs.writeFileSync(file, text); };
const skill = (dir, name, description, body = 'Do the thing.') => write(path.join(dir, name, 'SKILL.md'), `---\nname: ${name}\ndescription: ${description}\n---\n${body}\n`);

// A library in a throwaway folder; removal deletes instead of using the Trash, and records what it removed.
function setup() {
  const root = tmp('orin-skills-');
  const trashed = [];
  const library = new SkillLibrary({ dir: path.join(root, 'Skills'), file: path.join(root, 'orin-skills.json'), trash: async folder => { trashed.push(folder); fs.rmSync(folder, { recursive: true, force: true }); } });
  const home = path.join(root, 'home');
  fs.mkdirSync(home);
  const delivery = new SkillDelivery({ dir: path.join(root, 'Skills'), library, home: () => home, pluginRoot: () => path.join(home, '.claude/plugins/cache') });
  return { root, home, library, delivery, trashed };
}

test('skills: frontmatter reads quoted, folded, and wrapped values; the spec rules apply', () => {
  const { fields, body } = frontmatter('---\nname: pdf-tools\ndescription: >-\n  Read PDFs\n  and fill forms.\nlicense: "MIT"\ncompatibility: Needs\n  pdftotext\nmetadata:\n  author: me\n---\nBody text\n');
  assert.equal(fields.name, 'pdf-tools');
  assert.equal(fields.description, 'Read PDFs and fill forms.');
  assert.equal(fields.license, 'MIT');
  assert.equal(fields.compatibility, 'Needs pdftotext');
  assert.deepEqual(fields.metadata, { nested: '  author: me' });
  assert.equal(body, 'Body text\n');
  assert.deepEqual(problems({ name: 'pdf-tools', description: 'x' }), []);
  for (const bad of ['PDF', '-pdf', 'pdf-', 'pd--f', 'a'.repeat(65), 'pdf_tools']) assert.equal(problems({ name: bad, description: 'x' }).length, 1, bad);
  assert.match(problems({ name: 'pdf', description: '' })[0], /no description/);
  assert.match(problems({ name: 'pdf', description: 'x'.repeat(1025) })[0], /1,024/);
  assert.match(problems({ name: 'pdf', description: 'x' }, 'other')[0], /folder name/);
});

test('skills: discovery reads the four personal folders and the repository, skips dot folders, follows links', async () => {
  const { root, home } = setup();
  const ws = path.join(root, 'ws');
  skill(path.join(home, '.claude/skills'), 'claude-one', 'Claude personal');
  skill(path.join(home, '.agents/skills'), 'agents-one', 'Shared personal');
  skill(path.join(home, '.codex/skills'), 'codex-one', 'Codex personal');
  skill(path.join(home, '.gemini/config/skills'), 'agy-one', 'Antigravity personal');
  skill(path.join(home, '.claude/skills/.trash'), 'old', 'A removed skill');
  skill(path.join(root, 'elsewhere'), 'linked', 'Reached through a link');
  fs.symlinkSync(path.join(root, 'elsewhere/linked'), path.join(home, '.claude/skills/linked'));
  skill(path.join(ws, '.agents/skills'), 'repo-one', 'Repository skill');
  skill(path.join(ws, '.claude/skills'), 'repo-two', 'Repository Claude skill');
  const found = await discover(ws, home);
  assert.deepEqual(found.map(s => [s.kind, s.source, s.name, s.readers.join('+')]).sort(), [
    ['personal', 'Agents', 'agents-one', 'codex+agy'], ['personal', 'Antigravity', 'agy-one', 'agy'], ['personal', 'Claude', 'claude-one', 'claude'],
    ['personal', 'Claude', 'linked', 'claude'], ['personal', 'Codex', 'codex-one', 'codex'],
    ['repository', 'Workspace', 'repo-one', 'codex+agy'], ['repository', 'Workspace', 'repo-two', 'claude']
  ]);
});

test('skills: the library creates, copies, scopes, and removes skills; bad input is refused', async () => {
  const { root, library, trashed } = setup();
  const created = library.create('weekly-report', 'Write the weekly report from git log.', 'ws-a');
  assert.deepEqual(created.scope, { all: false, workspaces: ['ws-a'], off: [] });
  assert.match(fs.readFileSync(path.join(library.folder('weekly-report'), 'SKILL.md'), 'utf8'), /^---\nname: weekly-report\ndescription: "Write the weekly report from git log."\n---/);
  assert.throws(() => library.create('weekly-report', 'again', 'ws-a'), /already has a skill named weekly-report/);
  assert.throws(() => library.create('Weekly Report', 'x', 'ws-a'), /lowercase/);
  // A folder copy takes the skill's name, and the source folder is left alone.
  const source = path.join(root, 'src/some-folder');
  write(path.join(source, 'SKILL.md'), '---\nname: pdf\ndescription: Work with PDF files.\n---\nUse pdftotext.\n');
  write(path.join(source, 'references/guide.md'), '# Guide');
  const added = library.addFolder(source, 'ws-b');
  assert.equal(added.name, 'pdf');
  assert.equal(added.source.kind, 'folder');
  assert.equal(added.hash, treeHash(path.join(library.root, 'pdf')));
  assert.equal(fs.readFileSync(path.join(library.root, 'pdf/references/guide.md'), 'utf8'), '# Guide');
  assert.ok(fs.existsSync(path.join(source, 'SKILL.md')));
  // A link inside, a missing SKILL.md, and a folder inside the library are refused; no staging folder is left.
  const linked = path.join(root, 'src/linked');
  write(path.join(linked, 'SKILL.md'), '---\nname: linked\ndescription: x\n---\n');
  fs.symlinkSync('/etc/hosts', path.join(linked, 'hosts'));
  assert.throws(() => library.addFolder(linked, 'ws-a'), /is a link/);
  assert.throws(() => library.addFolder(path.join(root, 'src'), 'ws-a'), /no SKILL.md/);
  assert.throws(() => library.addFolder(path.join(library.root, 'pdf'), 'ws-a'), /already in the Orchestaff skills folder/);
  assert.deepEqual(fs.readdirSync(path.join(library.dir, 'staging')), []);
  // Scope: some workspaces, all workspaces except some, and routes.
  assert.deepEqual(library.active('ws-a').map(s => s.name), ['weekly-report']);
  library.toggle('pdf', 'ws-a', true);
  assert.deepEqual(library.active('ws-a').map(s => s.name), ['pdf', 'weekly-report']);
  library.setScope('weekly-report', { all: true });
  library.toggle('weekly-report', 'ws-c', false);
  assert.deepEqual(library.record('weekly-report').scope, { all: true, workspaces: [], off: [] });
  assert.deepEqual(library.record('weekly-report').policy.paused, ['ws-c']);
  assert.deepEqual(library.active('ws-c').map(s => s.name), []);
  assert.deepEqual(library.active('ws-z').map(s => s.name), ['weekly-report']);
  // The records survive a restart; a removed workspace leaves every scope.
  const again = new SkillLibrary({ dir: library.dir, file: library.file, trash: library.trash });
  assert.deepEqual(again.list().map(s => [s.name, s.description]), [['pdf', 'Work with PDF files.'], ['weekly-report', 'Write the weekly report from git log.']]);
  again.forgetWorkspace('ws-a');
  assert.deepEqual(again.record('pdf').scope.workspaces, ['ws-b']);
  // Remove moves only the library folder to the Trash and forgets the record.
  await again.remove('pdf');
  assert.deepEqual(trashed, [path.join(library.root, 'pdf')]);
  assert.ok(!fs.existsSync(path.join(library.root, 'pdf')));
  assert.deepEqual(again.list().map(s => s.name), ['weekly-report']);
  await assert.rejects(again.remove('pdf'), /no skill named pdf/);
  assert.ok(fs.existsSync(path.join(source, 'SKILL.md')), 'the original folder stays');
});

test('skills: Claude Code gets a folder of copies for the active library skills; a changed copy is rebuilt', async () => {
  const { home, library, delivery } = setup();
  const wsA = { id: 'ws-a', path: path.join(home, 'a') }, wsB = { id: 'ws-b', path: path.join(home, 'b') };
  fs.mkdirSync(wsA.path); fs.mkdirSync(wsB.path);
  library.create('alpha', 'Alpha skill.', 'ws-a');
  library.create('termdock-ast', 'Clashes with a personal skill.', 'ws-a');
  skill(path.join(home, '.claude/skills'), 'termdock-ast', 'The personal one');
  assert.equal(delivery.claude(wsB), null, 'no library skill applies to workspace B');
  const dir = delivery.claude(wsA);
  assert.match(dir, /Skills\/delivery\/ws-a\/[0-9a-f]{16}\/claude\/orin$/);
  assert.deepEqual(fs.readdirSync(path.join(dir, '.claude/skills')).sort(), ['alpha', 'termdock-ast']);
  assert.ok(!fs.lstatSync(path.join(dir, '.claude/skills/alpha')).isSymbolicLink(), 'copies, not links');
  assert.equal(delivery.claude(wsA), dir, 'the same set reuses its folder');
  // A model that edits its copy does not change the library, and the next run gets a clean copy.
  fs.writeFileSync(path.join(dir, '.claude/skills/alpha/SKILL.md'), 'changed');
  assert.equal(delivery.claude(wsA), dir);
  assert.match(fs.readFileSync(path.join(dir, '.claude/skills/alpha/SKILL.md'), 'utf8'), /Alpha skill/);
  assert.match(fs.readFileSync(path.join(library.root, 'alpha/SKILL.md'), 'utf8'), /Alpha skill/);
  // Claude Code names a clashing library skill orin:<name>; the / menu sends that name to Claude Code only.
  assert.deepEqual([...await delivery.claudeNames(wsA)], [['alpha', 'alpha'], ['termdock-ast', 'orin:termdock-ast']]);
  const deliveryOptions = await delivery.cli(wsA, 'claude');
  const args = cli.command('claude', deliveryOptions);
  assert.equal(args[args.indexOf('--plugin-dir') + 1], deliveryOptions.pluginDir);
  assert.deepEqual(deliveryOptions.disabledSkills, ['termdock-ast']);
  assert.deepEqual(fs.readdirSync(path.join(deliveryOptions.pluginDir, 'skills')), ['termdock-ast']);
  assert.deepEqual(fs.readdirSync(path.join(deliveryOptions.addDirs[0], '.claude/skills')), ['alpha']);
  const saved = process.env.HOME;
  process.env.HOME = home;
  try {
    const libraryList = await delivery.commandList(wsA);
    assert.equal(await commands.expand('/termdock-ast now', wsA.path, 'claude', { library: libraryList }), '/orin:termdock-ast now');
    assert.equal(await commands.expand('/alpha now', wsA.path, 'claude', { library: libraryList }), null, 'Claude Code runs its own alpha');
    assert.match(await commands.expand('/alpha now', wsA.path, 'codex', { library: libraryList }), /<skill name="alpha">[\s\S]*now$/);
    assert.equal(await commands.expand('/alpha now', wsB.path, 'codex', { library: await delivery.commandList(wsB) }), null, 'not active in B');
  } finally { process.env.HOME = saved; }
  // A new set makes a new generation; the old one stays for a day (a running process may still read it).
  library.toggle('termdock-ast', 'ws-a', false);
  const next = delivery.claude(wsA);
  assert.notEqual(next, dir);
  assert.ok(fs.existsSync(dir));
});

test('skills: API models get a catalog within the budget and two read-only tools', async () => {
  const { root, home, library, delivery } = setup();
  const ws = { id: 'ws-a', path: path.join(root, 'ws') };
  fs.mkdirSync(ws.path);
  library.create('alpha', 'Alpha <skill> description.', 'ws-a');
  write(path.join(library.root, 'alpha/references/guide.md'), '# Guide text');
  write(path.join(library.root, 'alpha/scripts/run.sh'), 'echo hi');
  write(path.join(library.root, 'alpha/logo.png'), Buffer.from([0x89, 0x50, 0, 1]));
  write(path.join(root, 'secret.txt'), 'no');
  skill(path.join(ws.path, '.agents/skills'), 'alpha', 'The repository copy wins');
  skill(path.join(ws.path, '.agents/skills'), 'repo-only', 'Repository skill');
  skill(path.join(home, '.claude/skills'), 'personal-one', 'Personal skill');
  library.create('beta', 'Beta skill.', 'ws-a');
  const set = await delivery.api(ws, { window: 128000 });
  assert.deepEqual(set.skills.map(s => [s.kind, s.name]), [['repository', 'alpha'], ['repository', 'repo-only'], ['library', 'beta'], ['personal', 'personal-one']]);
  assert.match(set.catalog, /^Skills are folders of instructions/);
  assert.match(set.catalog, /<skill name="alpha">The repository copy wins<\/skill>/);
  assert.deepEqual(set.tools.map(t => t.qualified), ['orin__use_skill', 'orin__read_skill_file']);
  const [use, read] = set.tools;
  assert.match((await use.call({ name: 'beta' })).output, /^<skill name="beta">\n# Beta/);
  assert.equal(library.record('beta').usage.count, 1);
  assert.match((await use.call({ name: 'nope' })).output, /No skill named nope/);
  // The library copy of alpha is not in this workspace's list (the repository's wins), so read it through beta's folder.
  write(path.join(library.root, 'beta/references/guide.md'), '# Beta guide');
  write(path.join(library.root, 'beta/scripts/run.sh'), 'echo hi');
  const used = await use.call({ name: 'beta' });
  assert.match(used.output, /references\/guide\.md \(12 B\)/);
  assert.match(used.output, /Scripts cannot run here/);
  assert.equal((await read.call({ name: 'beta', path: 'references/guide.md' })).output, '# Beta guide');
  assert.match((await read.call({ name: 'beta', path: '../../../secret.txt' })).output, /outside the skill folder|does not exist/);
  fs.symlinkSync(path.join(root, 'secret.txt'), path.join(library.root, 'beta/escape.txt'));
  assert.equal((await read.call({ name: 'beta', path: 'escape.txt' })).output, 'That path is outside the skill folder.');
  write(path.join(library.root, 'beta/logo.png'), Buffer.from([0x89, 0x50, 0, 1]));
  assert.equal((await read.call({ name: 'beta', path: 'logo.png' })).output, 'The file is not text.');
  // A small budget shortens descriptions, then drops the least-used skills.
  for (let i = 0; i < 30; i++) library.create(`extra-${String(i).padStart(2, '0')}`, 'x'.repeat(400), 'ws-a');
  const tight = await delivery.api(ws, { window: 30000 });
  assert.ok(tight.catalog.length <= 2400 + 200, `catalog ${tight.catalog.length} characters`);
  assert.ok(tight.dropped.length > 0);
  assert.ok(!tight.dropped.includes('beta'), 'the used skill stays');
  assert.ok(!/x{250}/.test(tight.catalog), 'descriptions are short');
  // A workspace with no library or repository skills still gets the personal ones.
  assert.deepEqual((await delivery.api({ id: 'ws-b', path: path.join(root, 'empty') })).skills.map(s => s.name), ['personal-one']);
});

// Calls orin__use_skill on the first request when the tool is there, then answers with the system prompt's skill names.
function fakeOpenAI() {
  const requests = [];
  const server = http.createServer((req, res) => {
    let body = '';
    req.on('data', c => { body += c; });
    req.on('end', () => {
      if (req.url.endsWith('/models')) { res.writeHead(200, { 'Content-Type': 'application/json' }); res.end(JSON.stringify({ object: 'list', data: [{ id: 'fake-model', object: 'model' }] })); return; }
      const request = JSON.parse(body);
      requests.push(request);
      res.writeHead(200, { 'Content-Type': 'text/event-stream' });
      const chunk = delta => res.write(`data: ${JSON.stringify({ id: 'x', object: 'chat.completion.chunk', choices: [{ index: 0, ...delta }] })}\n\n`);
      const hasTool = (request.tools || []).some(t => t.function?.name === 'orin__use_skill');
      if (hasTool && !request.messages.some(m => m.role === 'tool')) {
        chunk({ delta: { tool_calls: [{ index: 0, id: 'call_1', type: 'function', function: { name: 'orin__use_skill', arguments: '{"name":"alpha"}' } }] }, finish_reason: 'tool_calls' });
      } else chunk({ delta: { content: 'Done.' }, finish_reason: 'stop' });
      res.end('data: [DONE]\n\n');
    });
  });
  return new Promise(resolve => server.listen(0, '127.0.0.1', () => resolve({ server, requests, url: `http://127.0.0.1:${server.address().port}/v1` })));
}
const memorySecrets = () => { const data = {}; return { get: k => data[k] ?? null, has: k => k in data, set: (k, v) => { if (v == null) delete data[k]; else data[k] = v; }, available: () => true }; };
function runnerWith(root, store, delivery) {
  const mcp = new Mcp({ store, secrets: memorySecrets(), openExternal: () => {}, onChange: () => {} });
  const waiters = [];
  const runner = new Runner({ store, secrets: memorySecrets(), mcp, skills: delivery, send: (channel, value) => {
    if (channel === 'run-state' && !value.running) waiters.splice(0).forEach(w => w(value));
  } });
  const run = (threadId, text) => { const done = new Promise(resolve => waiters.push(resolve)); runner.start(threadId, { text }); return done; };
  return { runner, run };
}

test('skills: an API model in workspace A sees the library skill and loads it; workspace B does not see it', async () => {
  const { root, library, delivery } = setup();
  const fake = await fakeOpenAI();
  const saved = process.env.HOME;
  process.env.HOME = path.join(root, 'home');
  try {
    const store = new Store(path.join(root, 'data.json'));
    const { run } = runnerWith(root, store, delivery);
    store.data.connections.push({ id: 'api', preset: 'custom', name: 'Fake', baseURL: fake.url });
    fs.mkdirSync(path.join(root, 'a')); fs.mkdirSync(path.join(root, 'b'));
    const a = store.addWorkspace(path.join(root, 'a')), b = store.addWorkspace(path.join(root, 'b'));
    library.create('alpha', 'Alpha skill for reports.', a.id);
    const ta = store.addThread(a.id, { connectionId: 'api', model: 'fake-model', effort: '', mode: 'ask' });
    const end = await run(ta.id, 'Write the report.');
    assert.equal(end.error, undefined);
    const first = fake.requests[0];
    assert.match(first.messages[0].content, /<skill name="alpha">Alpha skill for reports.<\/skill>/);
    const reply = store.thread(ta.id).messages.at(-1);
    assert.deepEqual(reply.usedSkills, [{ name: 'alpha', inferred: false }]);
    assert.equal(library.record('alpha').usage.byWorkspace[a.id].count, 1);
    const call = reply.parts.find(p => p.type === 'tool');
    assert.equal(call.name, 'orin__use_skill');
    assert.match(call.output, /<skill name="alpha">/);
    assert.equal(reply.parts.at(-1).text, 'Done.');
    fake.requests.length = 0;
    const tb = store.addThread(b.id, { connectionId: 'api', model: 'fake-model', effort: '', mode: 'ask' });
    await run(tb.id, 'Write the report.');
    assert.ok(!/<skills>/.test(fake.requests[0].messages[0]?.content || ''), 'no catalog in B');
    assert.ok(!(fake.requests[0].tools || []).some(t => t.function.name === 'orin__use_skill'));
  } finally { process.env.HOME = saved; fake.server.close(); }
});

test('skills: Claude Code in workspace A gets the library folder and the meter counts its init list; B gets none', async () => {
  const { root, library, delivery } = setup();
  const home = path.join(root, 'home'), bin = path.join(home, '.local/bin'), saved = process.env.HOME;
  fs.mkdirSync(bin, { recursive: true });
  fs.copyFileSync(path.join(__dirname, 'fixtures/fake-claude-skills.cjs'), path.join(bin, 'claude'));
  fs.chmodSync(path.join(bin, 'claude'), 0o755);
  write(path.join(home, '.claude/plugins/cache/market/superpowers/1.0.0/skills/brainstorming/SKILL.md'), '---\nname: brainstorming\ndescription: Explore ideas first.\n---\n');
  process.env.HOME = home;
  try {
    assert.equal(cli.cliPath('claude', true), path.join(bin, 'claude'));
    const store = new Store(path.join(root, 'data.json'));
    const { run } = runnerWith(root, store, delivery);
    fs.mkdirSync(path.join(root, 'a')); fs.mkdirSync(path.join(root, 'b'));
    const a = store.addWorkspace(path.join(root, 'a')), b = store.addWorkspace(path.join(root, 'b'));
    library.create('alpha', 'Alpha skill for reports.', a.id);
    const ta = store.addThread(a.id, { connectionId: 'claude-code', model: 'claude-haiku-4-5', effort: '', mode: 'auto' });
    const endA = await run(ta.id, 'go');
    assert.equal(endA.error, undefined);
    const gotA = JSON.parse(store.thread(ta.id).messages.at(-1).parts.find(p => p.type === 'text').text);
    assert.equal(gotA.dirs.length, 1);
    assert.equal(library.record('alpha').usage.count, 1);
    assert.deepEqual(store.thread(ta.id).messages.at(-1).usedSkills, [{ name: 'alpha', inferred: false }]);
    await run(ta.id, '/alpha now');
    assert.equal(library.record('alpha').usage.count, 2, 'explicit slash and native call count once');
    assert.match(gotA.dirs[0], new RegExp(`Skills/delivery/${a.id}/[0-9a-f]{16}/claude/orin$`));
    assert.deepEqual(library.loaded(a.id, 'claude').names, ['alpha', 'superpowers:brainstorming']);
    const meter = await delivery.meter(a, () => 200000);
    assert.equal(meter.count, 2);
    assert.equal(meter.estimated, 0, 'both descriptions are known');
    assert.equal(meter.chars, 'alpha'.length + 4 + 'Alpha skill for reports.'.length + 'superpowers:brainstorming'.length + 4 + 'Explore ideas first.'.length);
    assert.equal(meter.budget, 8000);
    const tb = store.addThread(b.id, { connectionId: 'claude-code', model: 'claude-haiku-4-5', effort: '', mode: 'auto' });
    await run(tb.id, 'go');
    const gotB = JSON.parse(store.thread(tb.id).messages.at(-1).parts.find(p => p.type === 'text').text);
    assert.deepEqual(gotB.dirs, []);
    // After Remove, workspace A gets no folder either.
    await library.remove('alpha');
    const tc = store.addThread(a.id, { connectionId: 'claude-code', model: 'claude-haiku-4-5', effort: '', mode: 'auto' });
    await run(tc.id, 'go');
    assert.deepEqual(JSON.parse(store.thread(tc.id).messages.at(-1).parts.find(p => p.type === 'text').text).dirs, []);
    cli.closeAll();
  } finally { process.env.HOME = saved; cli.cliPath('claude', true); }
});

test('workspace overrides follow the workspace into a worktree and filter commands, native routes and the API', async () => {
  const { root, home, delivery, library } = setup();
  const a = { id: 'a', path: path.join(root, 'repo') }, b = { ...a, id: 'b' };
  skill(path.join(a.path, '.agents/skills'), 'repo', 'Repository');
  skill(path.join(home, '.claude/skills'), 'personal', 'Personal');
  for (const s of await delivery.inventory(a)) library.toggleExternal(s, a, false);
  assert.equal(await delivery.api(a), null);
  assert.equal(await commands.expand('/repo', a.path, 'codex', await delivery.commandOptions(a)), null);
  assert.equal((await delivery.api(b)).skills.length, 2);
  const claude = cli.command('claude', await delivery.cli(a, 'claude'));
  assert.deepEqual(JSON.parse(claude[claude.indexOf('--settings') + 1]), { skillOverrides: { personal: 'off' } });
  const worktree = { id: 'a', path: path.join(root, 'worktree') };
  skill(path.join(worktree.path, '.agents/skills'), 'repo', 'Repository');
  assert.deepEqual((await delivery.cli(worktree, 'codex')).disabledSkills, [path.join(worktree.path, '.agents/skills/repo/SKILL.md')]);
  assert.deepEqual((await delivery.cli(a, 'agy')).disabledSkills, []);
  library.forgetWorkspace('a');
  assert.deepEqual(library.data.external, {});
});

test('Codex and Antigravity get distinct real copies, scoped and repaired independently', async () => {
  const { root, library, delivery } = setup();
  const ws = { id: 'a', path: root };
  library.create('hello', 'Say hello.', 'a');
  const { addDirs: [codex] } = await delivery.cli(ws, 'codex');
  const { addDirs: [agy] } = await delivery.cli(ws, 'agy');
  assert.equal(path.basename(codex), 'codex');
  const file = path.join(agy, '.agents/skills/hello/SKILL.md');
  fs.writeFileSync(file, 'edited');
  assert.match(fs.readFileSync(path.join(codex, 'hello/SKILL.md'), 'utf8'), /Say hello/);
  await delivery.cli(ws, 'agy');
  assert.match(fs.readFileSync(file, 'utf8'), /Say hello/);
  for (const route of ['codex', 'agy']) {
    assert.deepEqual((await delivery.cli(ws, route, true)).addDirs, []);
    assert.deepEqual((await delivery.cli({ ...ws, id: 'b' }, route)).addDirs, []);
  }
});

test('adoption reviews differences, retains matching copies once, and protects subsequent edits', async () => {
  const { home, root, library, delivery, trashed } = setup();
  const ws = { id: 'a', path: root };
  assert.throws(() => library.personalPaths('demo'), /installed app/);
  library.placementHome = home;
  const [claude, agents, codex] = library.personalPaths('demo');
  for (const folder of [claude, agents, codex]) skill(path.dirname(folder), 'demo', 'Test');
  write(path.join(codex, 'other.txt'), 'Different');
  const preview = library.preview('demo', agents);
  assert.deepEqual(preview.differences, [{ folder: codex, changed: ['other.txt'] }]);
  write(path.join(claude, 'new.txt'), 'Changed');
  assert.throws(() => library.adopt('demo', agents, preview), /Review/);
  fs.unlinkSync(path.join(claude, 'new.txt'));
  library.adopt('demo', agents, preview);
  assert.equal(library.record('demo').placed.length, 2);
  for (const route of ['claude', 'codex', 'agy']) assert.deepEqual((await delivery.cli(ws, route)).addDirs, []);
  library.toggle('demo', 'a', false);
  assert.deepEqual((await delivery.cli(ws, 'claude')).disabledSkills, ['demo']);
  assert.ok((await delivery.cli(ws, 'codex')).disabledSkills.includes(path.join(agents, 'SKILL.md')));
  write(path.join(agents, 'edited'), 'keep');
  await library.remove('demo', { includeAdopted: true });
  assert.ok(trashed.includes(claude));
  assert.ok(fs.existsSync(path.join(agents, 'edited')) && fs.existsSync(codex));
});

test('terminal sharing is opt-in, skips occupied folders, and removes only matching shared copies', async () => {
  const { home, library } = setup();
  library.placementHome = home;
  library.create('demo', 'Test', 'a');
  library.setScope('demo', { all: true });
  const [claude, agents] = library.personalPaths('demo');
  await library.syncCopies();
  assert.ok(!fs.existsSync(agents));
  skill(path.dirname(claude), 'demo', 'Original');
  library.data.share = true;
  assert.deepEqual(await library.syncCopies(), [claude]);
  assert.equal(treeHash(agents), library.record('demo').hash);
  library.data.share = false;
  await library.syncCopies();
  assert.ok(fs.existsSync(claude) && !fs.existsSync(agents));
});

test('app-server keeps the selected sandbox, roots and existing disables on resume, counting only new usage', async () => {
  const { Draft } = require('../electron/draft');
  const { home } = setup();
  const bin = path.join(home, '.local/bin'), saved = process.env.HOME;
  fs.mkdirSync(bin, { recursive: true });
  for (const name of ['codex', 'agy']) {
    fs.copyFileSync(path.join(__dirname, 'fixtures', `fake-${name}.cjs`), path.join(bin, name));
    fs.chmodSync(path.join(bin, name), 0o755);
  }
  process.env.HOME = home;
  process.env.FAKE_AGY_LOG = path.join(home, 'agy.log');
  try {
    for (const name of ['codex', 'agy']) cli.cliPath(name, true);
    const base = { cwd: home, history: [], prompt: 'hello', signal: AbortSignal.timeout(15000), onSession() {}, addDirs: [home] };
    for (const [mode, sandbox] of Object.entries({ ask: 'workspace-write', auto: 'workspace-write', read: 'read-only', full: 'danger-full-access' })) {
      const draft = new Draft();
      await cli.run({ ...base, preset: { cli: 'codex' }, thread: { mode, sessionId: 'prior', model: 'test', effort: 'high' }, draft, disabledSkills: ['/a/SKILL.md'] });
      const { roots, settings, effort } = JSON.parse(draft.parts.at(-1).text);
      assert.deepEqual(roots, [home]);
      assert.deepEqual([settings.threadId, settings.model, effort, settings.sandbox, settings.approvalPolicy], ['prior', 'test', 'high', sandbox, mode === 'ask' ? 'untrusted' : 'never']);
      assert.deepEqual(settings.config['skills.config'], [{ name: 'previous', enabled: false }, { path: '/a/SKILL.md', enabled: false }]);
      assert.deepEqual(draft.turn, { input: 20, cached: 10, output: 5 });
      assert.deepEqual(draft.usage, { used: 35, window: 10000 });
    }
    await cli.run({ ...base, preset: { cli: 'agy' }, thread: { mode: 'auto' }, draft: new Draft() });
    assert.deepEqual(JSON.parse(fs.readFileSync(process.env.FAKE_AGY_LOG, 'utf8').split('\n')[0]), ['acp', '--add-dir', home]);
  } finally {
    process.env.HOME = saved;
    delete process.env.FAKE_AGY_LOG;
    for (const name of ['codex', 'agy']) cli.cliPath(name, true);
  }
});

test('skill usage is local to the workspace, survives reload and pruning rechecks recent uses', () => {
  const { root, library } = setup();
  let now = '2026-01-01T00:00:00Z';
  library.now = () => now;
  for (const name of ['old', 'active']) {
    library.create(name, 'Demo', 'a');
    library.setScope(name, { all: true });
  }
  now = '2026-01-31T00:00:00Z';
  library.create('recent', 'New', 'a');
  library.recordUses('b', [{ name: 'old' }]);
  const reloaded = new SkillLibrary({ dir: library.dir, file: path.join(root, 'orin-skills.json'), now: () => now });
  const stale = reloaded.list().filter(r => reloaded.unused(r, 'a')).map(r => r.name);
  assert.deepEqual(stale, ['active', 'old']);
  reloaded.recordUses('a', [{ name: 'active' }]);
  assert.deepEqual(reloaded.prune('a', stale), ['old']);
  assert.deepEqual(reloaded.active('a').map(s => s.name), ['active', 'recent']);
  assert.equal(reloaded.record('old').usage.byWorkspace.b.count, 1);
  assert.ok(reloaded.isActive(reloaded.record('old'), 'b'));
  reloaded.forgetWorkspace('b');
  assert.deepEqual(reloaded.record('old').usage.byWorkspace, {});
});

test('only matching Codex and Antigravity reads are inferred, with exact slash use taking precedence', async () => {
  const { SkillUsage } = require('../electron/skill-usage');
  const { root, library, delivery } = setup();
  const ws = { id: 'w', path: root };
  library.create('alpha', 'Demo', 'w');
  for (const cli of ['codex', 'agy']) {
    const usage = new SkillUsage(library, ws);
    const { addDirs: [dir] } = await delivery.cli(ws, cli, false, usage);
    const file = path.join(dir, cli === 'agy' ? '.agents/skills' : '', 'alpha/SKILL.md');
    const read = { type: 'tool', name: cli === 'agy' ? 'Read' : 'Command', input: cli === 'agy' ? { file_path: file } : 'cat ' + file };
    assert.deepEqual(usage.collect([{ ...read, status: 'error' }, { ...read, name: 'Edit' }, { ...read, input: 'cat ' + file + '.bak' }, { ...read, input: 'cat /another/alpha/SKILL.md' }]), []);
    if (cli === 'agy') usage.note({ name: 'alpha', kind: 'library' });
    assert.deepEqual(usage.collect([read, read]), [{ name: 'alpha', inferred: cli === 'codex' }]);
  }
  assert.equal(library.record('alpha').usage.count, 2);
});

test('API slash use survives a disabled catalog, and local connections default to opt-in', async () => {
  const { root, library, delivery } = setup();
  const fake = await fakeOpenAI();
  try {
    const store = new Store(path.join(root, 'data.json'));
    const { runner, run } = runnerWith(root, store, delivery);
    store.data.connections.push({ id: 'api', preset: 'custom', name: 'Fake', baseURL: fake.url });
    const connection = runner.resolve('api').connection;
    const local = { id: 'local', route: 'local' };
    assert.equal(library.catalogEnabled(local), false);
    library.setCatalog(local, true);
    assert.equal(library.catalogEnabled(local), true);
    library.setCatalog(connection, false);
    const ws = store.addWorkspace(root);
    library.create('alpha', 'Alpha skill', ws.id);
    const thread = store.addThread(ws.id, { connectionId: 'api', model: 'fake-model', effort: '', mode: 'ask' });
    await run(thread.id, '/alpha test');
    assert.equal(library.record('alpha').usage.count, 1);
    assert.ok(!fake.requests[0].tools.some(t => t.function.name === 'orin__use_skill'));
    assert.match(JSON.stringify(fake.requests[0].messages), /Alpha|alpha/);
    const before = thread.messages.length;
    const reply = thread.messages.at(-1);
    store.append(thread.id, { role: 'user', parts: [{ type: 'text', text: 'later secret' }] });
    fake.requests.length = 0;
    assert.equal(await runner.draftSkill(thread.id, reply.id), 'Done.\n');
    assert.equal(fake.requests.length, 1);
    assert.equal(fake.requests[0].model, 'fake-model');
    assert.equal(fake.requests[0].tools, undefined);
    assert.match(fake.requests[0].messages[0].content, /alpha test/);
    assert.doesNotMatch(fake.requests[0].messages[0].content, /later secret/);
    assert.equal(thread.messages.length, before + 1);
  } finally { fake.server.close(); }
});

test('portable draft removes Claude fields, preserves supporting files and requires review after edits', async () => {
  const { root, library } = setup();
  const { portable, flags, adaptation, unwrap, promptFor } = require('../electron/skill-drafts');
  const { SkillInstaller } = require('../electron/skill-installer');
  const { Files } = require('../electron/files');
  const installer = new SkillInstaller(library);
  library.create('notes', 'Take notes', 'a');
  const folder = library.folder('notes');
  const original = '---\nname: notes\ndescription: Take notes\ncontext: fork\nagent: test\nmodel: test\neffort: high\nhooks: {}\nshell: bash\npaths: [abc]\nallowed-tools: Read\n---\nRead the notes with Bash.\n';
  write(path.join(folder, 'SKILL.md'), original);
  write(path.join(folder, 'references/demo.md'), 'Keep this file.');
  const draft = portable(library, 'notes');
  assert.doesNotMatch(draft.text, /^(context|agent|model|effort|hooks|shell|paths|allowed-tools):/m);
  assert.deepEqual(flags(draft.text), [5]);
  const staged = await installer.stage({ kind: 'portable', original: 'notes' }, null, draft.text.replace('Read the notes with Bash.', 'Open the notes.'));
  assert.equal(staged.name, 'notes-portable');
  assert.equal(library.list().length, 1);
  installer.install(staged.stageId, 'a', { name: staged.name });
  assert.equal(fs.readFileSync(path.join(library.folder(staged.name), 'references/demo.md'), 'utf8'), 'Keep this file.');
  assert.equal(fs.readFileSync(path.join(folder, 'SKILL.md'), 'utf8'), original);
  const result = await adaptation(library, new Files(path.join(root, 'Files')), 'thread', 'notes');
  assert.equal(result.files.length, 2);
  assert.match(result.text, /SKILL.md lines 11, 13/);
  assert.equal(unwrap('```markdown SKILL.md\n' + original + '```'), original);
  const prompt = promptFor({ messages: [{ role: 'assistant', parts: [{ type: 'thinking', text: 'private reasoning' }, { type: 'tool', output: 'private output' }, { type: 'text', text: 'the answer' }] }] });
  assert.doesNotMatch(prompt, /private reasoning|private output/);
});

test('Claude background replies keep aliases and count plugin skills separately', () => {
  const { SkillUsage } = require('../electron/skill-usage');
  const { root, library } = setup();
  library.create('alpha', 'Demo', 'w');
  const first = new SkillUsage(library, { id: 'w', path: root }, 'claude');
  first.native('claude', { kind: 'library', name: 'alpha' }, root, 'orin:alpha');
  const call = skill => ({ type: 'tool', name: 'Skill', input: { skill } });
  first.collect([call('orin:alpha')]);
  assert.deepEqual(first.background().collect([call('plugin:other')]), [{ name: 'plugin:other', inferred: false }]);
  first.background().collect([call('orin:alpha')]);
  assert.equal(library.record('alpha').usage.count, 2);
  assert.equal(library.data.external['claude:plugin:other'].usage.count, 1);
});

test('SK-R1 migrates v1 once, retains exclusions and usage, and rolls back failed settings writes', () => {
  const { library } = setup();
  library.create('notes', 'Notes', 'w');
  library.setScope('notes', { all: true, off: ['excluded'] });
  library.recordUses('w', [{ name: 'notes' }]);
  const old = library.data;
  old.version = 1;
  delete old.skills.notes.id;
  delete old.skills.notes.policy;
  old.skills.notes.routes.off.push('codex');
  library.write();
  const migrated = new SkillLibrary(library);
  const { id, policy, usage } = migrated.record('notes');
  assert.ok(id);
  assert.equal(policy.models, 'all');
  assert.equal(usage.count, 1);
  assert.equal(migrated.active('excluded').length, 0);
  assert.equal(migrated.active('w', 'codex').length, 0);
  assert.equal(migrated.active('new', 'future').length, 1);
  const reopened = new SkillLibrary(library);
  assert.equal(reopened.record('notes').id, id);
  const backups = fs.readdirSync(path.dirname(library.file)).filter(n => n.endsWith('.bak'));
  assert.equal(backups.length, 1);
  assert.deepEqual(JSON.parse(fs.readFileSync(path.join(path.dirname(library.file), backups[0]))), old);
  reopened.write = () => { throw new Error('No space'); };
  assert.throws(() => reopened.configure('notes', { enabled: false }), /No space/);
  assert.equal(reopened.record('notes').policy.enabled, true);
});

test('SK-R1 pausing, disabling and unassigning are independent of model selection', () => {
  const { library } = setup();
  library.create('notes', 'Notes', 'a');
  const models = [{ connectionId: 'codex' }];
  library.configure('notes', { scope: { workspaces: ['a', 'b'] }, models });
  library.toggle('notes', 'a', false);
  library.configure('notes', { enabled: false });
  assert.equal(library.active('b').length, 0);
  library.configure('notes', { enabled: true });
  assert.equal(library.active('a').length, 0);
  assert.equal(library.active('b').length, 1);
  assert.deepEqual(library.record('notes').scope.workspaces, ['a', 'b']);
  library.setScope('notes', { workspaces: [] });
  assert.deepEqual(library.record('notes').policy.paused, []);
  assert.deepEqual(library.record('notes').policy.models, models);
  assert.equal(library.active('b').length, 0);
  assert.throws(() => library.configure('notes', { models: [] }), /Choose/);
  assert.throws(() => library.configure('notes', { models: [{ connectionId: 'api', model: '' }] }), /Invalid/);
});

test('SK-R1 universal skills follow future models, selected models gate menus, tools, CLI and slash expansion', async () => {
  const { library, delivery, root } = setup();
  const ws = { id: 'a', path: root };
  library.create('notes', 'Notes', ws.id);
  const allowed = { route: 'api', connectionId: 'one', model: 'm' };
  const other = { ...allowed, connectionId: 'two' };
  const slash = async target => commands.expand('/notes', root, target.route, await delivery.commandOptions(ws, target));
  assert.match(await slash({ route: 'future', connectionId: 'new', model: 'future' }), /Write the steps/);
  library.configure('notes', { models: [allowed, { connectionId: 'codex' }] });
  for (const target of [other, { ...allowed, model: 'different' }, { ...allowed, model: '' }]) {
    assert.equal(await delivery.api(ws, { target }), null);
    assert.equal(await slash(target), null);
  }
  assert.match((await delivery.api(ws, { target: allowed })).catalog, /notes/);
  const cli = route => delivery.cli(ws, route, false, null, { connectionId: route, model: 'new' });
  assert.equal((await cli('codex')).addDirs.length, 1);
  assert.equal((await cli('claude')).addDirs.length, 0);
  library.configure('notes', { activation: 'manual', models: 'all' });
  assert.equal((await cli('codex')).addDirs.length, 0);
  assert.match(await slash({ route: 'claude', connectionId: 'claude-code' }), /Write the steps/);
  assert.equal(await delivery.api(ws, { target: allowed }), null);
  const requested = library.folder('notes');
  assert.match((await delivery.api(ws, { target: allowed, requested })).catalog, /notes/);
  library.configure('notes', { enabled: false });
  assert.equal(await slash(allowed), null);
  assert.equal(await delivery.api(ws, { target: allowed, requested }), null);
});

test('SK-R1 delete preserves originals and unrelated delivery copies and rejects stale installation IDs', async () => {
  const { library, delivery, root, home } = setup();
  library.placementHome = home;
  const [original] = library.personalPaths('notes');
  skill(path.dirname(original), 'notes', 'Notes');
  library.adopt('notes', original, library.preview('notes', original));
  const { id } = library.record('notes');
  library.create('other', 'Other', 'a');
  const { addDirs: [dir] } = await delivery.cli({ id: 'a', path: root }, 'codex');
  assert.ok(fs.existsSync(path.join(dir, 'notes')));
  await library.remove('notes', { id });
  assert.ok(fs.existsSync(original));
  assert.ok(fs.existsSync(path.join(dir, 'other')));
  assert.ok(!fs.existsSync(path.join(dir, 'notes')));
  library.create('notes', 'New', 'a');
  await assert.rejects(library.remove('notes', { id }), /changed/);
  assert.notEqual(library.record('notes').id, id);
});

test('SK-R2 bulk edits preserve independent scopes, exceptions, pauses and model choices', () => {
  const { library } = setup();
  const items = ['notes', 'review'].map(name => library.create(name, 'Steps', 'a'));
  library.setScope('review', { all: true, off: ['b', 'c'] });
  const apply = (action, value) => library.bulk(items, action, 'b', value);
  apply('assign');
  assert.deepEqual(library.record('notes').scope.workspaces, ['a', 'b']);
  assert.deepEqual(library.record('review').scope.off, ['c']);
  apply('pause');
  apply('disable');
  apply('models', [{ connectionId: 'codex' }]);
  apply('manual');
  apply('enable');
  assert.equal(library.active('b').length, 0);
  apply('resume');
  assert.equal(library.active('b', 'codex', { connectionId: 'codex' }).length, 0);
  assert.equal(library.active('b', 'codex', { connectionId: 'codex' }, true).length, 2);
  assert.equal(library.active('b', 'claude', { connectionId: 'claude-code' }, true).length, 0);
  apply('unassign');
  assert.deepEqual(library.record('notes').scope.workspaces, ['a']);
  assert.deepEqual(library.record('review').scope.off, ['c', 'b']);
  apply('global');
  assert.equal(library.active('future').length, 2);
  apply('none');
  apply('automatic');
  apply('models', 'all');
  assert.equal(library.active('a').length, 0);
  assert.equal(new SkillLibrary(library).list().length, 2);
});

test('SK-R2 stale selection and failed writes leave every record intact', () => {
  const { library } = setup();
  const a = library.create('one', 'One', 'w');
  const b = library.create('two', 'Two', 'w');
  const before = library.list();
  assert.throws(() => library.bulk([a, { ...b, id: 'stale' }], 'disable', 'w'), /changed/);
  assert.throws(() => library.bulk([a, b], 'models', 'w', []), /Choose/);
  assert.throws(() => library.bulk([a, a], 'disable', 'w'), /Duplicate/);
  library.write = () => { throw new Error('Disk full'); };
  assert.throws(() => library.bulk([a, b], 'disable', 'w'), /Disk full/);
  assert.deepEqual(library.list(), before);
  assert.deepEqual(new SkillLibrary(library).list(), before);
});

test('SK-R4 attaches multiple selected skills for one API turn and validates the current model', async () => {
  const { root, library, delivery } = setup();
  const fake = await fakeOpenAI();
  try {
    const store = new Store(path.join(root, 'data.json'));
    const { runner, run } = runnerWith(root, store, delivery);
    store.data.connections.push({ id: 'api', preset: 'custom', name: 'Fake', baseURL: fake.url });
    const ws = store.addWorkspace(root);
    const thread = store.addThread(ws.id, { connectionId: 'api', model: 'first', effort: '', mode: 'ask' });
    library.setCatalog(runner.resolve('api').connection, false);
    const refs = [];
    for (const name of ['alpha', 'beta']) {
      const record = library.create(name, 'Example skill', ws.id);
      write(path.join(library.folder(name), 'SKILL.md'), `---\nname: ${name}\ndescription: Example skill\n---\nUnique ${name} instructions\n`);
      library.configure(name, { activation: 'manual', models: [{ connectionId: 'api', model: 'first' }] });
      refs.push('library:' + record.id);
    }
    await runner.startWithSkills(thread.id, { text: 'Review the plan', skills: refs });
    const reply = await runner.done(thread.id);
    const sent = JSON.stringify(fake.requests[0].messages);
    assert.match(sent, /Unique alpha instructions/);
    assert.match(sent, /Unique beta instructions/);
    assert.equal(reply.native, undefined);
    assert.equal(reply.usedSkills.length, 2);
    assert.equal(thread.messages[0].prompt, undefined);
    assert.ok(fake.requests[0].tools.some(tool => tool.function.name === 'orin__read_skill_file'));
    await run(thread.id, 'Continue');
    assert.doesNotMatch(JSON.stringify(fake.requests.at(-1).messages), /Unique (alpha|beta) instructions/);
    store.update(thread.id, { model: 'second' });
    await assert.rejects(runner.startWithSkills(thread.id, { text: 'Review again', skills: refs }), /unavailable/);
    assert.equal(thread.messages.length, 4);
  } finally { fake.server.close(); }
});

test('SK-R4 catalog trials keep the reviewed version only after a completed API reply', async () => {
  const { SkillCatalog } = require('../electron/skill-catalog');
  const { SkillInstaller } = require('../electron/skill-installer');
  const { SkillTrials } = require('../electron/skill-trials');
  const { root, library, delivery } = setup();
  const fake = await fakeOpenAI();
  try {
    const store = new Store(path.join(root, 'data.json'));
    const { runner, run } = runnerWith(root, store, delivery);
    const installer = new SkillInstaller(library);
    const trials = runner.trials = new SkillTrials(installer);
    const catalog = new SkillCatalog(path.join(root, 'catalog.json'));
    store.data.connections.push({ id: 'api', preset: 'custom', name: 'Fake', baseURL: fake.url });
    const ws = store.addWorkspace(root);
    const thread = store.addThread(ws.id, { connectionId: 'api', model: 'fake-model', effort: '', mode: 'ask' });
    library.setCatalog(runner.resolve('api').connection, false);
    const stage = await catalog.stage(installer, 'orin:code-review', '1');
    const queued = trials.queue(stage.stageId, thread, stage.name);
    assert.throws(() => trials.keep(queued.id, thread, true), /expired/);
    assert.equal(library.list().length, 0);
    await runner.startWithSkills(thread.id, { text: 'Review this draft', trialId: queued.id });
    const reply = await runner.done(thread.id);
    assert.match(JSON.stringify(fake.requests[0].messages), /Identify the intended behavior/);
    assert.deepEqual(reply.skillTrial, queued);
    assert.equal(library.list().length, 0);
    await assert.rejects(runner.startWithSkills(thread.id, { text: 'Try again', trialId: queued.id }), /no longer available/);
    await run(thread.id, 'Continue normally');
    assert.doesNotMatch(JSON.stringify(fake.requests.at(-1).messages), /Identify the intended behavior/);
    assert.equal(trials.keep(queued.id, thread, true), 'code-review');
    assert.equal(library.record('code-review').scope.all, true);
    assert.equal(installer.stages.has(stage.stageId), false);

    const interrupted = await catalog.stage(installer, 'orin:debugging', '1');
    const stopped = trials.queue(interrupted.stageId, thread, interrupted.name);
    await runner.startWithSkills(thread.id, { text: 'Start and stop the trial', trialId: stopped.id });
    const stoppedReply = runner.done(thread.id);
    runner.stop(thread.id);
    await stoppedReply;
    assert.equal(trials.get(stopped.id, thread.id), null);
    assert.equal(installer.stages.has(interrupted.stageId), false);

    const second = await catalog.stage(installer, 'orin:debugging', '1');
    const cancelled = trials.queue(second.stageId, thread, second.name);
    trials.dismiss(cancelled.id, thread.id);
    assert.equal(installer.stages.has(second.stageId), false);
    await assert.rejects(runner.startWithSkills(thread.id, { text: 'Review', trialId: cancelled.id }), /no longer available/);
  } finally { fake.server.close(); }
});

test('SK-R4 Claude trials use an isolated process and resume the original conversation afterward', async () => {
  const { SkillCatalog } = require('../electron/skill-catalog');
  const { SkillInstaller } = require('../electron/skill-installer');
  const { SkillTrials } = require('../electron/skill-trials');
  const { root, home, library, delivery } = setup();
  const previousHome = process.env.HOME;
  const binary = path.join(home, '.local/bin/claude');
  fs.mkdirSync(path.dirname(binary), { recursive: true });
  fs.copyFileSync(path.join(__dirname, 'fixtures/fake-claude-skills.cjs'), binary);
  fs.chmodSync(binary, 0o755);
  process.env.HOME = home;
  try {
    assert.equal(cli.cliPath('claude', true), binary);
    const store = new Store(path.join(root, 'data.json'));
    const { runner, run } = runnerWith(root, store, delivery);
    const installer = new SkillInstaller(library);
    const trials = runner.trials = new SkillTrials(installer);
    const catalog = new SkillCatalog(path.join(root, 'catalog.json'));
    const ws = store.addWorkspace(root);
    const thread = store.addThread(ws.id, { connectionId: 'claude-code', model: 'claude-haiku-4-5', effort: '', mode: 'auto' });
    await run(thread.id, 'Start the conversation');
    const originalSession = thread.sessionId;
    const before = JSON.parse(thread.messages.at(-1).parts[0].text);
    const stage = await catalog.stage(installer, 'orin:code-review', '1');
    const trial = trials.queue(stage.stageId, thread, stage.name);
    await runner.startWithSkills(thread.id, { text: 'Review the change', trialId: trial.id });
    const reply = await runner.done(thread.id);
    const isolated = JSON.parse(reply.parts[0].text);
    assert.notEqual(isolated.pid, before.pid);
    assert.ok(isolated.args.includes('--no-session-persistence'));
    assert.ok(!isolated.args.includes('--resume'));
    assert.match(JSON.stringify(isolated.prompt), /Identify the intended behavior/);
    assert.equal(thread.sessionId, originalSession);
    assert.equal(thread.catchUp, 2);
    await run(thread.id, 'Continue without the trial');
    const resumed = JSON.parse(thread.messages.at(-1).parts[0].text);
    assert.equal(resumed.pid, before.pid);
    assert.equal(thread.sessionId, originalSession);
    assert.equal(thread.catchUp, null);
    trials.dismiss(trial.id, thread.id);
    assert.ok(!installer.stages.has(stage.stageId));
  } finally {
    cli.closeAll();
    process.env.HOME = previousHome;
    cli.cliPath('claude', true);
  }
});

test('SK-R5 collection membership stays separate from activation and installed files', async () => {
  const { collectionView, saveCollection } = require('../electron/skill-groups');
  const { SkillCatalog } = require('../electron/skill-catalog');
  const { SkillInstaller } = require('../electron/skill-installer');
  const { root, library } = setup();
  const catalog = new SkillCatalog(path.join(root, 'catalog.json'));
  const installer = new SkillInstaller(library);
  const local = library.create('my-checklist', 'Release checks', 'a');
  const ref = { catalogId: 'orin:code-review' };
  const known = { skillId: new Set([local.id]), catalogId: new Set(catalog.items().map(item => item.id)) };
  library.replaceGroups('collections', saveCollection([], { title: 'Release', members: [ref, ref, { skillId: local.id }] }, known));
  const view = () => collectionView(library.data.collections, library.list(), catalog.view(library.list()).items);
  assert.equal(view().at(-1).items.length, 2);
  assert.deepEqual(library.active('a').map(item => item.name), ['my-checklist']);
  const staged = await catalog.stage(installer, ref.catalogId, '1', { newOnly: true });
  installer.install(staged.stageId, 'a', { name: 'my-review' });
  assert.ok(view().at(-1).items.every(item => item.installation));
  await assert.rejects(() => catalog.stage(installer, ref.catalogId, '1', { newOnly: true }), /already installed/);
  await library.remove('my-checklist');
  assert.deepEqual(new SkillLibrary(library).data.collections[0].members, [ref]);
  library.replaceGroups('collections', []);
  assert.equal(library.record('my-review').scope.workspaces[0], 'a');
  assert.ok(view().every(item => item.curated));
});

test('SK-R5 ranks eligible variants consistently across CLI, API, and attached skills', async () => {
  const { saveVariants } = require('../electron/skill-groups');
  const { root, library, delivery } = setup();
  const ws = { id: 'a', path: root };
  const [portable, codex, exact] = ['review', 'review-codex', 'review-exact'].map(name => library.create(name, 'Review changes', ws.id));
  library.configure(codex.name, { models: [{ connectionId: 'codex' }] });
  library.configure(exact.name, { models: [{ connectionId: 'codex', model: 'narrow' }] });
  const group = { title: 'Review', members: [portable.id, codex.id, exact.id] };
  library.replaceGroups('variants', saveVariants([], group, library.byId()));
  const saved = library.data.variants[0];
  const api = { connectionId: 'new-api', model: 'future', route: 'api' };
  const codexTarget = { connectionId: 'codex', model: 'narrow', route: 'codex' };
  const available = async target => (await delivery.selectable(ws, target)).map(skill => [skill.name, skill.skillKey]);
  const key = 'variant:' + saved.id;
  assert.deepEqual(await available(api), [['review', key]]);
  assert.deepEqual(await available(codexTarget), [['review-exact', key]]);
  assert.deepEqual(await available({ ...codexTarget, model: '' }), [['review-codex', key]]);
  const cliRun = await delivery.cli(ws, 'codex', false, null, codexTarget);
  assert.deepEqual(fs.readdirSync(cliRun.addDirs[0]), ['review-exact']);
  assert.deepEqual((await delivery.api(ws, { target: api })).skills.map(skill => skill.name), ['review']);
  assert.equal((await delivery.selected(ws, codexTarget, [key]))[0].name, 'review-exact');
  library.configure(exact.name, { activation: 'manual' });
  assert.deepEqual((await delivery.cli(ws, 'codex', false, null, codexTarget)).addDirs, []);
  assert.deepEqual(await available(codexTarget), [['review-exact', key]]);
  const updated = { ...saved, preferred: portable.id };
  library.replaceGroups('variants', saveVariants([saved], updated, library.byId()));
  assert.deepEqual(await available(codexTarget), [['review', key]]);
  library.toggle(portable.name, ws.id, false);
  assert.deepEqual(await available(codexTarget), [['review-exact', key]]);
  assert.deepEqual(await available(api), []);
  assert.throws(() => saveVariants([saved], group, library.byId()), /already belongs/);
  await library.remove(exact.name);
  assert.deepEqual(library.data.variants[0].members, [portable.id, codex.id]);
  await library.remove(codex.name);
  assert.deepEqual(library.data.variants, []);
  assert.equal(library.record(portable.name).id, portable.id);
});

test('SK-R5 portable drafts link atomically and reject a replacement original', async () => {
  const { portable } = require('../electron/skill-drafts');
  const { SkillInstaller } = require('../electron/skill-installer');
  const { library } = setup();
  const installer = new SkillInstaller(library);
  const original = library.create('notes', 'Take notes', 'w');
  const draft = portable(library, original.name);
  const source = { kind: 'portable', original: draft.original, originalId: draft.originalId };
  const reviewed = await installer.stage(source, null, draft.text);
  const write = library.write.bind(library);
  library.write = () => { throw new Error('Disk full'); };
  assert.throws(() => installer.install(reviewed.stageId, 'w', { name: reviewed.name }), /Disk full/);
  assert.deepEqual(library.data.variants, []);
  assert.equal(library.list().length, 1);
  library.write = write;
  installer.install(reviewed.stageId, 'w', { name: reviewed.name });
  assert.deepEqual(library.data.variants[0].members, [original.id, library.record(reviewed.name).id]);
  await library.remove(original.name);
  library.create(original.name, 'Other notes', 'w');
  await assert.rejects(installer.stage(source, null, draft.text), /original skill changed/);
  assert.equal(library.data.variants.length, 0);
});

test('SK-R6 recommendations use local manifest names and a bounded catalog reports shortening and omissions', async () => {
  const { workspaceSignals, catalogPlan } = require('../electron/skill-insights');
  const { root } = setup();
  write(path.join(root, 'package.json'), 'Contents need not parse');
  write(path.join(root, 'tests', 'example.js'), '');
  fs.symlinkSync(path.join(root, 'tests'), path.join(root, 'docs'));
  const signals = await workspaceSignals({ path: root, kind: 'code' });
  assert.deepEqual(signals, [{ category: 'Development', files: ['package.json'] }, { category: 'Testing', files: ['tests'] }]);
  assert.deepEqual(await workspaceSignals({ path: root, kind: 'chats' }), []);
  const records = Array.from({ length: 10000 }, (_, index) => ({ name: 'item-' + index, description: 'x'.repeat(512), usage: index === 0 ? 10 : 0 }));
  const result = catalogPlan(records, 30000);
  assert.equal(result.budget, 2400);
  assert.ok(result.chars <= result.budget);
  assert.ok(result.shortened && result.dropped.length > 9900);
  assert.ok(result.entries[0].includes('item-0'));
  assert.ok(result.compacted.includes('item-0'));
  assert.ok(!result.dropped.includes('item-0'));
});

test('SK-R6 same-name preferences are workspace specific and fall back to an eligible copy', async () => {
  const { root, home, library, delivery } = setup();
  const ws = { id: 'one', path: path.join(root, 'repo') };
  const other = { ...ws, id: 'two' };
  skill(path.join(ws.path, '.agents/skills'), 'review', 'Repo review');
  skill(path.join(home, '.claude/skills'), 'review', 'Personal review');
  const record = library.create('review', 'My review', ws.id);
  library.configure(record.name, { scope: { all: true } });
  const libraryKey = 'library:' + record.id;
  const api = { route: 'api', connectionId: 'custom', model: 'model' };
  const codex = { route: 'codex', connectionId: 'codex', model: 'model' };
  const agy = { route: 'agy', connectionId: 'antigravity', model: 'model' };
  const claude = { route: 'claude', connectionId: 'claude-code', model: 'model' };
  assert.match((await delivery.selectable(ws, api))[0].description, /Repo/);
  library.setSourceChoice(ws.id, 'review', libraryKey);
  assert.match((await delivery.selectable(ws, api))[0].description, /My review/);
  assert.match((await delivery.resolve(other, 'api', api))[0].description, /Repo/);
  const native = await delivery.cli(ws, 'codex', false, null, codex);
  assert.equal(native.addDirs.length, 1);
  assert.ok(native.disabledSkills[0].endsWith('/review/SKILL.md'));
  assert.ok((await delivery.cli(ws, 'claude', false, null, claude)).pluginDir);
  const agyReport = await delivery.diagnostics(ws, agy, { automatic: true });
  assert.equal(agyReport.entries[0].reason, 'native-collision');
  assert.ok(agyReport.collisions[0].nativeLimit);
  library.configure(record.name, { models: [{ connectionId: 'codex' }] });
  assert.match((await delivery.resolve(ws, 'api', api))[0].description, /Repo/);
  assert.equal((await delivery.diagnostics(ws, api, { automatic: true })).entries[0].reason, 'model');
  library.configure(record.name, { activation: 'manual' });
  assert.deepEqual((await delivery.cli(ws, 'codex', false, null, codex)).addDirs, []);
  assert.match((await delivery.selectable(ws, codex))[0].description, /My review/);
  assert.deepEqual(await delivery.resolve(ws, 'codex', codex), []);
  library.configure(record.name, { activation: 'automatic' });
  const worktree = { ...ws, path: path.join(root, 'worktree') };
  skill(path.join(worktree.path, '.agents/skills'), 'review', 'Worktree review');
  const repoCopy = (await delivery.inventory(ws)).find(copy => copy.kind === 'repository');
  library.setSourceChoice(ws.id, 'review', delivery.sourceKey(ws, repoCopy));
  assert.match((await delivery.selectable(worktree, codex))[0].description, /Worktree/);
  library.setSourceChoice(ws.id, 'review', null);
  assert.equal(new SkillLibrary(library).sourceChoice(ws.id, 'review'), undefined);
});

test('SK-R6 diagnostics distinguish manual use, catalog disabled and context budget', async () => {
  const { root, library, delivery } = setup();
  const ws = { id: 'a', path: root };
  const target = { route: 'api', connectionId: 'api', model: 'fake' };
  library.create('manual', 'Use explicitly', ws.id);
  library.configure('manual', { activation: 'manual' });
  for (let index = 0; index < 14; index++) library.create('long-' + index, 'x'.repeat(512), ws.id);
  const report = await delivery.diagnostics(ws, target, { window: 24000, automatic: true });
  assert.equal(report.entries.find(entry => entry.name === 'manual').reason, 'manual');
  assert.ok(report.entries.some(entry => entry.reason === 'shortened'));
  assert.ok(report.entries.some(entry => entry.reason === 'budget' && entry.selectable));
  const live = await delivery.api(ws, { route: 'api', target, window: 24000 });
  assert.deepEqual(report.plan.dropped, live.dropped);
  const off = await delivery.diagnostics(ws, target, { automatic: false });
  assert.equal(off.plan, null);
  assert.ok(off.entries.some(entry => entry.reason === 'catalog-off' && entry.selectable));
});

test('removeExternal moves a personal copy to the Trash and forgets its settings', async t => {
  const { root, home, library, trashed } = setup();
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const folder = path.join(home, '.claude/skills/notes');
  skill(path.dirname(folder), 'notes', 'Personal notes');
  const workspace = { id: 'a', path: root };
  const entry = { kind: 'personal', path: folder, name: 'notes' };
  library.toggleExternal(entry, workspace, false);
  await library.removeExternal(entry, workspace);
  assert.equal(trashed.at(-1), folder);
  assert.equal(fs.existsSync(folder), false);
  assert.equal(library.data.external['personal:' + folder], undefined);
});

test('removeExternal on a linked folder removes only the link', async t => {
  const { root, home, library } = setup();
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const target = path.join(root, 'elsewhere/linked');
  skill(path.dirname(target), 'linked', 'Linked skill');
  const link = path.join(home, '.claude/skills/linked');
  fs.mkdirSync(path.dirname(link), { recursive: true });
  fs.symlinkSync(target, link);
  await library.removeExternal({ kind: 'personal', path: link, name: 'linked' }, { id: 'a', path: root });
  assert.throws(() => fs.lstatSync(link), /ENOENT/);
  assert.ok(fs.existsSync(path.join(target, 'SKILL.md')));
});

test('removeExternal refuses folders inside Orchestaff skill storage', async t => {
  const { root, library } = setup();
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  await assert.rejects(library.removeExternal({ kind: 'personal', path: path.join(library.dir, 'library', 'x'), name: 'x' }, { id: 'a', path: root }), /Orchestaff manages this folder/);
});
