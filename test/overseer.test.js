const test = require('node:test');
const assert = require('node:assert/strict');
const overseer = require('../electron/overseer');
const { presets } = require('../electron/providers/catalog');
const { mapMode } = require('../electron/runner');

const connections = [
  { id: 'claude-code', preset: 'claude-code', name: 'Claude Code', route: 'subscription', ready: true },
  { id: 'codex', preset: 'codex', name: 'Codex', route: 'subscription', ready: true },
  { id: 'antigravity', preset: 'antigravity', name: 'Antigravity', route: 'subscription', ready: false },
  { id: 'k1', preset: 'openai', name: 'OpenAI', route: 'key', ready: true }
];
const modelsOf = id => (presets[id]?.models || [{ id: 'gpt-x-mini', label: 'mini' }]);
const used = new Set(['claude-code', 'codex']);
const list = overseer.candidates({ connections, modelsOf, presets, used });
const limits = readings => async cli => readings[cli] || null;
const decide = (text, extra = {}) => overseer.decide({ text, workspaceKind: 'code', list, readLimits: limits({}), prefs: { router: 'rules' }, ...extra });

test('overseer: candidates skip CLI defaults, missing or unused CLIs, paid keys (unless allowed), and excluded models', () => {
  assert.ok(list.every(c => c.model && c.on && c.connectionId !== 'antigravity' && c.connectionId !== 'k1'));
  assert.equal(list.length, 8);
  assert.ok(overseer.candidates({ connections, modelsOf, presets, used, prefs: { allowPaid: true } }).some(c => c.connectionId === 'k1'));
  assert.ok(!overseer.candidates({ connections, modelsOf, presets, used, prefs: { exclude: ['codex::gpt-6-luna'] } }).some(c => c.id === 'codex::gpt-6-luna'));
  // A CLI with no reply yet is off unless the user included its model; the settings list shows it as off.
  assert.deepEqual(overseer.candidates({ connections, modelsOf, presets, used: new Set(['codex']), prefs: { include: ['claude-code::claude-haiku-5-5'] } }).filter(c => c.connectionId === 'claude-code').map(c => c.model), ['claude-haiku-5-5']);
  const all = overseer.candidates({ connections, modelsOf, presets, used: new Set(), all: true });
  assert.ok(all.length === 8 && all.every(c => !c.on));
  assert.equal(overseer.tierOf('llama-3.1-8b', 'key'), 'fast');
  assert.equal(overseer.tierOf('anything', 'local'), 'fast');
  assert.equal(overseer.tierOf('gemini-3-flash-preview', 'key'), 'fast');
  assert.equal(overseer.tierOf('gemini-3.1-pro-preview', 'key'), 'top');
  assert.equal(overseer.tierOf('gpt-4o-mini', 'key'), 'fast');
});

test('overseer: tasks are quick, normal, or hard', () => {
  assert.equal(overseer.classify('what is a monad?', { workspaceKind: 'chats' }), 'quick');
  assert.equal(overseer.classify('add a --verbose flag to the cli', { workspaceKind: 'code' }), 'normal');
  assert.equal(overseer.classify('debug why the tests hang on CI', { workspaceKind: 'code' }), 'hard');
  assert.equal(overseer.classify('x'.repeat(2000)), 'hard');
});

test('overseer: rules pick the tier and effort, and plan limits move work to another plan', async () => {
  const hard = await decide('design the plugin architecture');
  assert.deepEqual([hard.connectionId, hard.model, hard.effort, hard.by], ['claude-code', 'claude-opus-5-5', 'high', 'rules']);
  const normal = await decide('rename the helper to parseArgs');
  assert.equal(normal.model, 'claude-sonnet-5-5');
  // Claude at 85%: soft limit, so Codex takes the work. At 95% Claude is out even when Codex is busy too.
  const busy = await decide('design the plugin architecture', { readLimits: limits({ claude: { windows: [{ id: 'five_hour', used: 85 }] } }) });
  assert.equal(busy.connectionId, 'codex');
  const full = await decide('design it', { readLimits: limits({ claude: { windows: [{ id: 'five_hour', used: 95 }] }, codex: { windows: [{ id: 'primary', used: 85 }] } }) });
  assert.equal(full.connectionId, 'codex');
  assert.equal(await decide('hi', { readLimits: limits({ claude: { windows: [{ id: 'w', used: 99 }] }, codex: { windows: [{ id: 'w', used: 99 }] } }) }), null);
  // A model-family window only counts for that family.
  assert.equal(overseer.planUse({ windows: [{ id: 'five_hour', used: 10 }, { id: 'seven_day_opus', used: 92 }] }, 'claude-sonnet-5-5'), 10);
});

test('overseer: the same kind of task stays on the model without a router call; a new task asks the router', async () => {
  let calls = 0;
  const complete = async prompt => { calls++; assert.match(prompt, /codex::gpt-6.1-terra/); return 'Sure: {"id": "codex::gpt-6.1-terra", "effort": "medium", "reason": "Routine edit"}'; };
  const previous = { connectionId: 'claude-code', model: 'claude-sonnet-5-5', effort: 'medium', kind: 'normal' };
  const same = await decide('rename the helper to parseArgs', { previous, complete, prefs: {} });
  assert.deepEqual([same.model, same.by, calls], ['claude-sonnet-5-5', 'same', 0]);
  // The router moves to Codex Terra (mid), but Claude has Sonnet (mid) too: a move with no gain in strength is refused.
  const kept = await decide('debug the flaky test', { previous, complete, prefs: {} });
  assert.deepEqual([kept.connectionId, kept.model, kept.effort, kept.by, calls], ['claude-code', 'claude-sonnet-5-5', 'medium', 'rules', 1]);
  // With Claude over the soft limit, the router's move stands.
  const routed = await decide('debug the flaky test', { previous, complete, prefs: {}, readLimits: limits({ claude: { windows: [{ id: 'five_hour', used: 85 }] } }) });
  assert.deepEqual([routed.connectionId, routed.model, routed.effort, routed.by, routed.reason, calls], ['codex', 'gpt-6.1-terra', 'medium', 'router', 'Routine edit', 2]);
});

test('overseer: the rules stay on a connection with a model one tier too strong, but move rather than use a weaker one', () => {
  const c = (connectionId, model, tier) => ({ id: `${connectionId}::${model}`, connectionId, model, route: 'subscription', tier, price: null });
  const previous = { connectionId: 'a', model: 'big' };
  // Normal task (mid wanted): connection a has only a top model, b has a mid one. Staying costs 2, moving costs 2: a wins the tie.
  assert.equal(overseer.byRules({ kind: 'normal', list: [c('a', 'big', 'top'), c('b', 'mid', 'mid')], use: () => 0, previous }).connectionId, 'a');
  // Hard task (top wanted): connection a has only a fast model (cost 5), b has a top one (cost 2): b wins.
  assert.equal(overseer.byRules({ kind: 'hard', list: [c('a', 'small', 'fast'), c('b', 'big', 'top')], use: () => 0, previous }).connectionId, 'b');
  // No previous connection: no switch cost.
  assert.equal(overseer.byRules({ kind: 'normal', list: [c('a', 'big', 'top'), c('b', 'mid', 'mid')], use: () => 0 }).connectionId, 'b');
  const prompt = overseer.routerPrompt({ text: 'x', kind: 'normal', workspaceKind: 'code', list: [c('a', 'big', 'top'), c('b', 'mid', 'mid')], use: () => 0, previous, size: 12 });
  assert.match(prompt, /a::big .*\| same connection/);
  assert.match(prompt, /b::mid .*\| switch/);
  assert.match(prompt, /Conversation so far: 12 messages/);
});

test('overseer: a wrong, failed, or slow router falls back to the rules', async () => {
  for (const complete of [async () => '{"id": "nope::model"}', async () => 'no json', async () => { throw new Error('CLI failed'); }]) {
    const route = await decide('debug the flaky test', { complete, prefs: {} });
    assert.equal(route.by, 'rules');
    assert.equal(route.model, 'claude-opus-5-5');
  }
  const stopped = new AbortController(); stopped.abort();
  await assert.rejects(decide('debug it', { prefs: {}, signal: stopped.signal, complete: async (p, signal) => { signal.throwIfAborted(); } }));
});

test('overseer: access modes map to the closest mode of each provider', () => {
  assert.equal(mapMode('auto', presets['claude-code']), 'auto');
  assert.equal(mapMode('auto', presets.anthropic), 'ask');
  assert.equal(mapMode('full', presets.anthropic), 'full');
  assert.equal(mapMode('ask', { ...presets.copilot, asks: false }), 'default');
});

test('overseer: a turn routes through the router model, runs on the chosen model, and the next same task skips the router', async () => {
  const fs = require('node:fs'), os = require('node:os'), path = require('node:path');
  const { Store } = require('../electron/store');
  const { Runner } = require('../electron/runner');
  const cli = require('../electron/providers/cli');
  const home = fs.mkdtempSync(path.join(os.tmpdir(), 'orin-overseer-')), bin = path.join(home, '.local/bin'), saved = { HOME: process.env.HOME, ROUTER_LOG: process.env.ROUTER_LOG };
  fs.mkdirSync(bin, { recursive: true });
  fs.copyFileSync(path.join(__dirname, 'fixtures/fake-router-claude.cjs'), path.join(bin, 'claude'));
  fs.chmodSync(path.join(bin, 'claude'), 0o755);
  Object.assign(process.env, { HOME: home, ROUTER_LOG: path.join(home, 'router.log') });
  try {
    cli.cliPath('claude', true); cli.cliPath('codex', true);
    const store = new Store(path.join(home, 'data.json'));
    const workspace = store.addWorkspace(fs.mkdtempSync(path.join(os.tmpdir(), 'orin-overseer-ws-')));
    const thread = store.addThread(workspace.id, { connectionId: 'claude-code', model: 'claude-opus-5-5', effort: '', mode: 'auto' });
    let done;
    const runner = new Runner({ store, secrets: { get: () => null, has: () => false }, mcp: { enabledConfigs: () => [], claudeConfigs: async () => [] }, send: (c, v) => { if (c === 'run-state' && !v.running) done(v); } });
    store.data.preferences.overseer = { include: ['claude-code::claude-opus-5-5', 'claude-code::claude-sonnet-5-5', 'claude-code::claude-haiku-5-5'] };
    runner.setThreadSettings(thread.id, { overseer: true });
    assert.equal(store.thread(thread.id).overseer, true);
    const turn = async text => { const end = new Promise(r => { done = r; }); runner.start(thread.id, { text }); assert.equal((await end).error, undefined); return store.thread(thread.id).messages.at(-1); };
    const first = await turn('add a --verbose flag to the cli');
    assert.equal(first.model, 'claude-sonnet-5-5');
    assert.deepEqual(first.route, { reason: 'Fake router', by: 'router', effort: 'low' });
    assert.match(first.parts.at(-1).text, /--model claude-sonnet-5-5/);
    const second = await turn('also add a --quiet flag to the cli');
    assert.equal(second.route.by, 'same');
    assert.equal(fs.readFileSync(process.env.ROUTER_LOG, 'utf8'), 'route\n');
    // Choosing a model by hand turns the Overseer off.
    runner.setThreadSettings(thread.id, { connectionId: 'claude-code', model: 'claude-opus-5-5' });
    assert.equal(store.thread(thread.id).overseer, false);
  } finally {
    Object.assign(process.env, saved); if (!saved.ROUTER_LOG) delete process.env.ROUTER_LOG;
    cli.cliPath('claude', true); cli.cliPath('codex', true);
  }
});

test('overseer: in one strength group the lower price wins; an unknown price comes last', () => {
  const c = (id, price) => ({ id, connectionId: 'claude-code', model: id, route: 'subscription', tier: 'top', price });
  const pick = list => overseer.byRules({ kind: 'hard', list, use: () => 0 }).model;
  assert.equal(pick([c('fable', 40), c('opus', 20)]), 'opus');
  assert.equal(pick([c('mystery', null), c('fable', 40)]), 'fable');
});

test('sessions: leaving a CLI parks its session; coming back resumes it and sends only the missed turns', async () => {
  const fs = require('node:fs'), os = require('node:os'), path = require('node:path');
  const { Store } = require('../electron/store');
  const { Runner } = require('../electron/runner');
  const cli = require('../electron/providers/cli');
  const home = fs.mkdtempSync(path.join(os.tmpdir(), 'orin-park-')), bin = path.join(home, '.local/bin'), saved = { HOME: process.env.HOME, ECHO_INPUT: process.env.ECHO_INPUT };
  fs.mkdirSync(bin, { recursive: true });
  fs.copyFileSync(path.join(__dirname, 'fixtures/fake-router-claude.cjs'), path.join(bin, 'claude'));
  fs.chmodSync(path.join(bin, 'claude'), 0o755);
  Object.assign(process.env, { HOME: home, ECHO_INPUT: '1' });
  try {
    cli.cliPath('claude', true); cli.cliPath('codex', true);
    const store = new Store(path.join(home, 'data.json'));
    const workspace = store.addWorkspace(fs.mkdtempSync(path.join(os.tmpdir(), 'orin-park-ws-')));
    const thread = store.addThread(workspace.id, { connectionId: 'claude-code', model: 'claude-opus-5-5', effort: '', mode: 'auto' });
    let done;
    const runner = new Runner({ store, secrets: { get: () => null, has: () => false }, mcp: { enabledConfigs: () => [], claudeConfigs: async () => [] }, send: (c, v) => { if (c === 'run-state' && !v.running) done(v); } });
    const turn = async text => { const end = new Promise(r => { done = r; }); runner.start(thread.id, { text }); assert.equal((await end).error, undefined); return store.thread(thread.id).messages.at(-1).parts.at(-1).text; };
    await turn('first question');
    assert.equal(store.thread(thread.id).sessionId, 'router-session');

    // To Codex: the Claude session is parked with the 2 messages it saw; Codex has no session, so it gets the transcript.
    runner.setThreadSettings(thread.id, { connectionId: 'codex', model: '' });
    assert.deepEqual(store.thread(thread.id).parked, { 'claude-code': { sessionId: 'router-session', seen: 2 } });
    assert.deepEqual([store.thread(thread.id).sessionId, store.thread(thread.id).replay], [null, true]);
    // Turns on Codex (written directly; no Codex binary here).
    store.append(thread.id, { role: 'user', parts: [{ type: 'text', text: 'codex question' }] });
    store.append(thread.id, { role: 'assistant', connectionId: 'codex', parts: [{ type: 'text', text: 'codex answer' }, { type: 'tool', name: 'File change', input: [{ path: 'src/a.js', diff: '-old\n+new' }], output: 'completed' }] });

    // Back to Claude: the parked session resumes with a catch-up from message 2.
    runner.setThreadSettings(thread.id, { connectionId: 'claude-code', model: 'claude-opus-5-5' });
    const back = store.thread(thread.id);
    assert.deepEqual([back.sessionId, back.replay, back.catchUp, back.parked], ['router-session', false, 2, {}]);
    const reply = await turn('next step');
    assert.match(reply, /--resume router-session/);
    assert.match(reply, /While you were away/);
    assert.match(reply, /codex question[\s\S]*codex answer[\s\S]*\[Change src\/a\.js\][\s\S]*next step/);
    assert.match(reply, /Files changed in this conversation: src\/a\.js/);
    assert.doesNotMatch(reply, /first question/);
    assert.equal(store.thread(thread.id).catchUp, null);

    // A rewind drops every session, parked ones too.
    runner.setThreadSettings(thread.id, { connectionId: 'codex', model: '' });
    assert.ok(store.thread(thread.id).parked['claude-code']);
    await runner.rewind(thread.id, store.thread(thread.id).messages[2].id);
    assert.deepEqual([store.thread(thread.id).parked, store.thread(thread.id).sessionId, store.thread(thread.id).catchUp], [{}, null, null]);
  } finally {
    Object.assign(process.env, saved); if (!saved.ECHO_INPUT) delete process.env.ECHO_INPUT;
    cli.cliPath('claude', true); cli.cliPath('codex', true);
  }
});

test('sessions: a parked session that still waits for its missed turns keeps its old count', () => {
  const { switchSessions } = require('../electron/runner');
  // Back on Claude with a catch-up from 2 pending, then away again at 6 messages: Claude still missed everything from 2.
  const patch = switchSessions({ connectionId: 'claude-code', sessionId: 's1', replay: false, catchUp: 2, parked: { codex: { sessionId: 'c1', seen: 4 } } }, 'codex', 6);
  assert.deepEqual(patch, { parked: { 'claude-code': { sessionId: 's1', seen: 2 } }, sessionId: 'c1', replay: false, catchUp: 4 });
  // A thread that waits for a transcript replay has no session to park.
  assert.deepEqual(switchSessions({ connectionId: 'claude-code', sessionId: null, replay: true }, 'codex', 3), { parked: {}, sessionId: null, replay: true, catchUp: null });
});
