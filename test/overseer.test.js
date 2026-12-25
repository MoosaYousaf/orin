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

// An engineer edits files and runs commands in its worktree. Orchestaff gives API and local models no such tools.
test('overseer: only CLI connections can be engineers, whatever the saved settings say', () => {
  const others = [...connections, { id: 'local', preset: 'local', name: 'Local', route: 'local', ready: true }];
  const prefs = { allowPaid: true, include: ['k1::gpt-x-mini', 'local::qwen'] };
  const ids = overseer.candidates({ connections: others, modelsOf: id => (id === 'local' ? [{ id: 'qwen' }] : modelsOf(id)), presets, used: new Set([...used, 'k1', 'local']), prefs, all: true }).map(c => c.connectionId);
  assert.deepEqual([...new Set(ids)], ['claude-code', 'codex']);
});

test('overseer: candidates skip CLI defaults, missing or unused CLIs, and excluded models', () => {
  assert.ok(list.every(c => c.model && c.on && c.connectionId !== 'antigravity'));
  assert.equal(list.length, 8);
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

test('overseer: access modes map to the closest mode of each provider', () => {
  assert.equal(mapMode('auto', presets['claude-code']), 'auto');
  assert.equal(mapMode('auto', presets.anthropic), 'ask');
  assert.equal(mapMode('full', presets.anthropic), 'full');
  assert.equal(mapMode('ask', { ...presets.copilot, asks: false }), 'default');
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
    const runner = new Runner({ store, secrets: { get: () => null, has: () => false }, mcp: { enabledConfigs: () => [], cliConfigs: async () => [] }, send: (c, v) => { if (c === 'run-state' && !v.running) done(v); } });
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

    // The one-shot fixture exits after writing its result. Wait for the close event before testing --resume.
    for (let i = 0; cli.background(thread.id) && i < 500; i++) await new Promise(resolve => setTimeout(resolve, 10));
    assert.equal(cli.background(thread.id), null);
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
