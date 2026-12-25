const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const os = require('node:os');
const { parseBlocks, createScanner, history, recordAction } = require('../electron/artifacts.mjs');
const { artifactStream } = require('../renderer/artifact-state.mjs');
const { snippetName } = require('../renderer/file-names.mjs');
const { Store } = require('../electron/store');
const transfer = require('../electron/transfer');

const text = text => ({ type: 'text', text });
const message = (id, source, extra) => ({ id, at: 1, role: 'assistant', parts: [text(source)], ...extra });
const artifact = body => '```html artifact sales-dashboard "Sales dashboard"\n' + body + '\n```';
const visual = '```svg visual "A visual"\n<svg/>\n```';

test('artifact scanner handles every split, incomplete endings, CRLF, longer fences and snapshot corrections', () => {
  const source = ('Intro\n````markdown artifact demo "Demo"\n```js\nexample\n```\n````\n' + visual + '\nEnd').replaceAll('\n', '\r\n');
  const expected = parseBlocks(source);
  assert.equal(expected.length, 2);
  assert.equal(expected[0].source, '```js\r\nexample\r\n```');
  assert.equal(expected[1].source, '<svg/>');
  const one = createScanner();
  for (let i = 0; i <= source.length; i++) {
    const prefix = source.slice(0, i);
    const scan = createScanner();
    assert.deepEqual(one(prefix), scan(prefix));
    assert.deepEqual(scan(source), expected);
  }
  assert.equal(one(artifact('new'))[0].source, 'new');
  assert.equal(one(artifact('new') + 'suffix')[0].complete, false);
  assert.deepEqual(one('corrected'), []);
});

test('ordinary fences, quotations, nested examples and malformed roles cannot become versions', () => {
  for (const value of ['```html demo.html\nx\n```', '```js\nalert()\n```', '~~~md\n' + visual + '\n~~~',
    '> ' + visual.replaceAll('\n', '\n> '), '    ' + visual.replaceAll('\n', '\n    ')]) assert.deepEqual(parseBlocks(value), []);
  for (const value of ['```html artifact Bad "No"\nx\n```', '```html artifact a No\nx\n```',
    '```html visual ""\na\n```', artifact('partial').slice(0, -1)]) {
    assert.equal(history([message('m', value)]).sources.size, 0);
  }
  for (const flags of [{ role: 'user' }, { stopped: true }, { compact: true }, { error: 'cancelled' }]) {
    assert.equal(history([message('m', artifact('bad'), flags)]).sources.size, 0);
  }
  assert.equal(history([{ role: 'assistant', parts: [{ type: 'thinking', text: visual }, { type: 'tool', output: visual }] }]).sources.size, 0);
  assert.equal(snippetName(parseBlocks('```pinescript artifact chart "Chart"\nplot(close)\n```')[0].language), 'snippet.pine');
});

test('history spans pages, multiple parts, repeated slugs and isolated threads', () => {
  const messages = [message('old', artifact('one') + '\n' + artifact('two'))];
  for (let i = 0; i < 101; i++) messages.push(message(String(i), 'normal text'));
  messages.push(message('last', '', { parts: [text(visual), text(artifact('three'))] }));
  const list = history(messages).versions.get('sales-dashboard');
  assert.deepEqual(list.map(v => [v.version, v.source]), [[1, 'one'], [2, 'two'], [3, 'three']]);
  assert.equal(list.at(-1).messageId, 'last');
  assert.equal(history([messages.at(-1)]).versions.get('sales-dashboard')[0].version, 1);
});

test('actions survive restart, JSON ID replacement and copying, with branch and rewind boundaries', t => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'orin-artifacts-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const file = path.join(dir, 'data.json');
  const store = new Store(file);
  const thread = store.addThread(store.addWorkspace(dir).id, {});
  const m = thread.messages;
  m.push(message('first', visual), message('second', artifact('old')));
  const promoted = recordAction(m, 'promote', '0/0/0', 'first');
  assert.equal(recordAction(m, 'promote', '0/0/0', 'first').key, promoted.key);
  assert.equal(m[1].artifactActions.length, 1);
  m.push(message('user', 'change', { role: 'user' }), message('third', artifact('new')));
  assert.throws(() => recordAction(m, 'restore', '1/0/0', 'stale'));
  assert.equal(recordAction(m, 'restore', '1/0/0', 'second').version, 3);
  assert.ok(!JSON.stringify(m.at(-1).artifactActions).includes('old'));
  store.save();
  store.flush();
  const check = messages => {
    const index = history(messages);
    assert.equal(index.promoted.size, 1);
    assert.deepEqual(index.versions.get('sales-dashboard').map(e => e.source), ['old', 'new', 'old']);
  };
  check(new Store(file).thread(thread.id).messages);
  check(store.copy(thread.id, 'Copy').messages);
  const data = JSON.parse(transfer.toJson(thread));
  data.messages[0].artifactActions = [{ type: 'restore', ref: '99/1/1', at: 3 }];
  const imported = transfer.parse(JSON.stringify(data)).messages;
  assert.equal(imported[0].artifactActions, undefined);
  check(imported.map((item, i) => ({ ...item, id: 'new-' + i })));
  assert.ok(transfer.toMarkdown(thread).includes(artifact('old')));
  const branch = store.fork(thread.id, 'user');
  assert.equal(history(branch.messages).versions.get('sales-dashboard').length, 1);
  assert.equal(history(branch.messages).promoted.size, 1);
  store.update(thread.id, { messages: m.slice(0, 1) });
  assert.equal(history(thread.messages).promoted.size, 0);
  store.flush();
});

test('live presentation keeps Code, respects dismissal, and ignores background threads', () => {
  const ui = { threadId: 'active', panel: null };
  const stream = artifactStream('active');
  const parts = [text(artifact('first'))];
  assert.equal(artifactStream('other')(ui, parts), ui);
  const open = stream(ui, [text(artifact('first').slice(0, -3))]);
  assert.equal(open.panel, 'artifacts');
  assert.equal(open.artifact.block.complete, false);
  open.artifact.code = true;
  const closed = stream(open, parts);
  assert.equal(closed.artifact.block.complete, true);
  assert.equal(closed.artifact.code, true);
  assert.equal(stream(ui, parts).panel, null);
  assert.equal(stream(ui, parts, message('final', artifact('first'))).panel, null);
  const fast = artifactStream('active')(ui, parts, message('fast', artifact('first')));
  assert.equal(fast.artifact.live, false);
  assert.equal(fast.artifact.block.messageId, 'fast');
  assert.equal(stream(open, parts, { stopped: true }).panel, null);
});

test('a second block follows the first automatically unless the reader made a selection', () => {
  const first = artifact('one');
  const both = first + '\n' + artifact('two');
  for (const manual of [false, true]) {
    const stream = artifactStream('a');
    const view = stream({ threadId: 'a', panel: null }, [text(first)]);
    if (manual) view.artifact.automatic = false;
    const next = stream(view, [text(both)]);
    assert.equal(next.artifact.block.source, manual ? 'one' : 'two');
    const final = stream(next, [text(both)], message('finished', both));
    assert.equal(final.artifact.block.messageId, 'finished');
    assert.equal(final.artifact.live, false);
    assert.equal(final.artifact.block.source, manual ? 'one' : 'two');
  }
});

test('an in-flight follow-up resolves the original revision and rejects rewound or foreign references', async () => {
  const { reference, artifactContext } = require('../electron/artifacts.mjs');
  const { Runner } = require('../electron/runner');
  const thread = { id: 'a', workspaceId: 'w', connectionId: 'fake', model: 'fake', messages: [message('m', artifact('first'))] };
  const request = reference(thread.id, history(thread.messages).versions.get('sales-dashboard')[0]);
  let resume, sent;
  const runner = Object.assign(Object.create(Runner.prototype), {
    runs: new Map(), send() {}, execute(args) { sent = args; },
    resolve: () => ({ connection: { ready: true }, preset: { kind: 'openai' } }),
    store: { thread: () => thread, workspace: () => ({ id: 'w', path: os.tmpdir() }),
      append(id, user) { thread.messages.push(user); return user; } },
    skillTarget: () => ({ connectionId: 'fake', model: 'fake', route: 'api' }),
    skills: { selected: () => new Promise(done => { resume = done; }) }
  });
  const pending = runner.startWithSkills('a', { text: 'Revise', artifact: request });
  thread.messages.push(message('later', artifact('second')));
  resume([]);
  await pending;
  assert.match(sent.context.text, /first$/);
  assert.equal(thread.messages.at(-1).artifactLabel, 'Artifact sales-dashboard v1');
  assert.equal(thread.messages.at(-1).parts[0].text, 'Revise');
  assert.throws(() => artifactContext({ ...thread, id: 'b' }, request), /Reselect/);
  thread.messages = [message('different', artifact('replacement'))];
  assert.throws(() => artifactContext(thread, request), /Reselect/);
});

test('large references are marked and bounded, drawer respects pane minima', () => {
  const { reference, artifactContext } = require('../electron/artifacts.mjs');
  const { panelSize } = require('../renderer/artifact-state.mjs');
  const thread = { id: 'a', messages: [message('m', artifact('a'.repeat(50000)))] };
  const entry = history(thread.messages).versions.get('sales-dashboard')[0];
  const result = artifactContext(thread, reference('a', entry));
  assert.match(result.text, /Middle omitted/);
  assert.ok(result.text.length < 24000);
  assert.equal(panelSize(860, true, 1).drawer, true);
  assert.equal(panelSize(860, false, 1).drawer, false);
  assert.equal(panelSize(1440, true, 2, 700).width, 508);
  assert.equal(panelSize(1440, true, 3).drawer, true);
});

test('generation guidance matches the fence parser, pinned scripts and available tools', () => {
  const { outputInstructions } = require('../electron/runner');
  const { manifest } = require('../electron/visuals');
  const { PLANNER_PROMPT, CODEX_PLANNER_RULE } = require('../electron/planner');
  for (const options of [{ cli: 'claude' }, { cli: 'codex' }, { cli: 'gemini' }, {}, { writeFile: true }]) {
    const prompt = outputInstructions(options);
    const headers = prompt.match(/\x60{3}html (?:visual|artifact [\w-]+) "[^"]+"/g);
    assert.deepEqual(headers.map(line => parseBlocks(line + '\nHi\n\x60\x60\x60')[0].kind), ['visual', 'artifact']);
    assert.deepEqual([...prompt.matchAll(/<script src="([^"]+)"><\/script>/g)].map(m => m[1]), [...manifest.keys()]);
    assert.equal(prompt.includes('orin__write_file'), !!options.writeFile);
    assert.match(prompt, /KeyLevels\.pine/);
    assert.match(prompt, /same slug/);
    assert.match(prompt, /Orchestaff assigns versions/);
  }
  assert.equal(outputInstructions({ planner: true, cli: 'codex' }), PLANNER_PROMPT + '\n\n' + CODEX_PLANNER_RULE);
  for (const cli of ['claude', undefined]) assert.equal(outputInstructions({ planner: true, cli }), PLANNER_PROMPT);
  assert.equal(outputInstructions({ compact: true }), '');
});

test('runner routes generation instructions once without moving user data into the Claude system prompt', async t => {
  const { Runner } = require('../electron/runner');
  const { Draft } = require('../electron/draft');
  const calls = [];
  for (const provider of ['cli', 'openai', 'anthropic']) {
    t.mock.method(require('../electron/providers/' + provider), 'run', async request => { calls.push(request); });
  }
  const text = 'Private user request';
  const thread = { id: 'thread', model: 'fake', messages: [{ role: 'user', id: 'user', parts: [{ type: 'text', text }] }] };
  const runner = Object.assign(Object.create(Runner.prototype), {
    store: { thread: () => thread, data: { preferences: { systemPrompt: 'Personal instruction' } } },
    runs: new Map(), secrets: { get: () => '' }, files: { promptTexts: async () => new Map() },
    mcp: { tools: async () => [], enabledConfigs: () => [], cliConfigs: async () => [] },
    local: { engine: { use: async () => 'fake', done() {}, apiKey: () => '' } },
    ticker() {}, recordSpend() {}, afterReply() {}, endRun(id, { message }) { assert.ifError(message.error); }
  });
  for (const route of ['claude', 'codex', 'gemini', 'orin-local', 'openai', 'anthropic']) {
    const cli = ['claude', 'codex', 'gemini'].includes(route);
    const preset = cli ? { kind: 'cli', cli: route } : { kind: route === 'anthropic' ? route : 'openai' };
    await runner.execute({ threadId: thread.id, thread, history: [], userId: 'user', workspace: { kind: 'chats', path: os.tmpdir() },
      connection: { id: route }, preset, text, draft: new Draft(), controller: new AbortController() });
    assert.equal(calls.length, 1, route);
    const request = calls.pop();
    const guidance = cli && route !== 'claude' ? request.prompt : request.system;
    assert.match(guidance, /html artifact sales-dashboard/);
    assert.equal((String(request.prompt) + request.system).split('html visual "Title"').length, 2);
    assert.ok(!request.system.includes(text));
    if (cli) assert.ok(request.prompt.endsWith(text));
    else {
      assert.ok(request.system.includes('Personal instruction'));
      assert.equal(request.system.includes('orin__write_file'), route !== 'orin-local');
      assert.equal(request.history[0].parts[0].text, text);
    }
  }
});
