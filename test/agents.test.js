const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const agents = require('../electron/providers/agents');
const cli = require('../electron/providers/cli');
const { presets, modesFor, validateSettings } = require('../electron/providers/catalog');
const { Draft } = require('../electron/draft');

const fake = path.join(__dirname, 'fixtures/fake-agent.cjs');
function setup(t, protocol = 'acp') {
  const dir = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'orin-agent-'))), command = path.join(dir, 'my cli');
  fs.copyFileSync(fake, command); fs.chmodSync(command, 0o755);
  const saved = agents.record({ name: ' My CLI ', command, args: protocol, protocol, logo: 'meta' });
  agents.register([saved]);
  const work = path.join(dir, 'work'); fs.mkdirSync(work);
  t.after(() => { agents.register([]); for (const k of ['FAKE_AGENT', 'FAKE_AGENT_ASKS', 'FAKE_AGENT_LOG']) delete process.env[k]; fs.rmSync(dir, { recursive: true, force: true }); });
  const turn = async (thread = {}, extra = {}) => {
    const draft = new Draft(), asked = [], sessions = [];
    const result = await cli.run({ preset: presets[saved.id], thread: { mode: 'ask', model: '', effort: '', ...thread }, history: [], prompt: 'hello', cwd: work, mcpServers: [], draft, signal: new AbortController().signal,
      onSession: id => sessions.push(id), approve: request => { asked.push(request.name); return { decision: Promise.resolve('allow'), cancel() {} }; }, ...extra });
    const text = draft.parts.filter(p => p.type === 'text').map(p => p.text).join('');
    return { result, asked, sessions, text, said: protocol === 'acp' ? JSON.parse(text) : null };
  };
  return { dir, work, saved, preset: presets[saved.id], turn };
}

test('added CLIs: a saved CLI becomes a preset, and removing it leaves the built-in ones', () => {
  const builtIn = Object.keys(presets);
  const grok = agents.record({ agent: 'grok' }), own = agents.record({ name: 'claude', command: 'claude', args: `-p "two words" ''`, protocol: 'text' });
  agents.register([grok, own]);
  assert.equal(grok.id, 'cli-grok');
  assert.deepEqual(own.args, ['-p', 'two words', '']);
  assert.equal(presets[own.id].cli, 'added:claude', 'a custom command never takes the place of the built-in Claude Code');
  assert.deepEqual(modesFor(presets[grok.id]).map(m => m.id), ['ask', 'default', 'read', 'auto', 'full']);
  assert.deepEqual(modesFor(presets[own.id]).map(m => m.id), ['default'], 'a plain CLI has no approvals, so no other mode is offered');
  assert.throws(() => validateSettings({ preset: own.id }, { model: 'x', mode: 'default' }), /model/);
  agents.register([]);
  assert.deepEqual(Object.keys(presets), builtIn);
  // A damaged saved entry is left out and does not stop the app.
  agents.register([null, { id: 'cli-x', name: 'x', command: 'x' }, { id: 'cli-gone', agent: 'gone', name: 'Gone' }]);
  assert.deepEqual(Object.keys(presets), builtIn);
});

test('added CLIs: a command is a name or a full path, never a shell line', () => {
  const save = command => agents.record({ name: 'x', command, protocol: 'acp' });
  for (const bad of ['', 'rm -rf /', 'a;b', '$(x)', '../x', '-flag', 'a\nb']) assert.throws(() => save(bad), /command name/);
  for (const good of ['mycli', 'my-cli.2', '/opt/x/my cli', '~/bin/x']) assert.equal(save(good).command, good);
  assert.throws(() => agents.record({ name: 'x', command: 'x', args: '"open', protocol: 'acp' }), /not closed/);
  assert.throws(() => agents.record({ name: 'x', command: 'x', protocol: 'http' }), /talks/);
  assert.throws(() => agents.record({ agent: 'constructor' }), /Unknown/);
});

test('added CLIs: the known CLIs have a logo, and OpenCode and Muse Code get the settings they need', async () => {
  const { LOGOS } = await import('../renderer/provider-logos.mjs');
  for (const k of agents.known()) assert.ok(LOGOS[k.logo], k.id);
  const rules = mode => JSON.parse(agents.KNOWN.opencode.env(mode).OPENCODE_PERMISSION);
  assert.equal(rules('ask')['*'], 'ask');
  assert.equal(rules('auto')['*'], 'ask');
  assert.deepEqual([rules('read').edit, rules('read').bash], ['deny', 'deny']);
  assert.equal(rules('full')['*'], 'allow');
  assert.deepEqual(agents.KNOWN.muse.env('ask'), { MUSE_EXPERIMENTAL_ACP: 'on' });
});

test('added CLIs: models and efforts come from the session, which is deleted after that', async t => {
  const { dir, preset, saved } = setup(t);
  process.env.FAKE_AGENT_LOG = path.join(dir, 'log');
  const listed = await cli.listAddedModels(preset);
  assert.deepEqual(listed.models, [{ id: 'maker/big', label: 'Big', isDefault: true }, { id: 'maker/small', label: 'Small' }]);
  assert.equal(fs.readFileSync(process.env.FAKE_AGENT_LOG, 'utf8'), 'a-new');
  agents.register([{ ...saved, efforts: listed.efforts }]);
  assert.deepEqual(presets[saved.id].efforts, ['', 'low', 'high'], 'an effort that Orchestaff does not know is left out');
});

test('added CLIs: a turn sets the model, effort, and mode, and Ask first asks', async t => {
  const { turn, work } = setup(t);
  process.env.FAKE_AGENT_ASKS = JSON.stringify([{ id: 't1', kind: 'edit', file: path.join(work, 'a.txt') }]);
  const { said, asked, sessions } = await turn({ model: 'maker/small', effort: 'high' });
  assert.deepEqual([said.model, said.effort, said.mode, said.auth, said.text], ['maker/small', 'high', 'build', true, 'hello']);
  assert.deepEqual([asked, said.answers, sessions], [['Edit'], ['yes'], ['a-new']]);
  process.env.FAKE_AGENT_ASKS = '';
  assert.equal((await turn({ sessionId: 'a-old' })).said.session, 'a-old');
});

test('added CLIs: each mode answers a request by its kind and its folder', async t => {
  const { turn, work, dir } = setup(t);
  fs.symlinkSync(dir, path.join(work, 'link'));
  process.env.FAKE_AGENT_ASKS = JSON.stringify([
    { id: '1', kind: 'read', file: path.join(work, 'a') }, { id: '2', kind: 'edit', file: path.join(work, 'new/b') }, { id: '3', kind: 'execute' },
    { id: '4', kind: 'edit', file: path.join(dir, 'c') }, { id: '5', kind: 'edit', file: path.join(work, 'link/c') }, { id: '6', kind: 'edit' }, { id: '7', kind: 'delete', file: path.join(work, 'a') }]);
  const answers = async mode => (await turn({ mode })).said;
  assert.deepEqual((await answers('auto')).answers, ['yes', 'yes', 'no', 'no', 'no', 'no', 'no']);
  assert.deepEqual((await answers('default')).answers, Array(7).fill('no'));
  assert.deepEqual((await answers('full')).answers, Array(7).fill('yes'));
  const read = await answers('read');
  assert.deepEqual([read.mode, read.answers], ['plan', ['yes', ...Array(6).fill('no')]]);
});

test('added CLIs: Read only fails without a plan mode, and a mode that skips requests is left', async t => {
  const { turn } = setup(t);
  process.env.FAKE_AGENT = 'no-plan';
  await assert.rejects(turn({ mode: 'read' }), /no read-only mode/);
  process.env.FAKE_AGENT = 'bypass';
  assert.equal((await turn({ mode: 'ask' })).said.mode, 'build');
  assert.equal((await turn({ mode: 'full' })).said.mode, 'yolo');
});

test('added CLIs: a CLI that cannot load a session gets the whole conversation again', async t => {
  const { turn } = setup(t);
  process.env.FAKE_AGENT = 'no-load';
  const history = [{ id: 'u', role: 'user', parts: [{ type: 'text', text: 'the first question' }] }, { id: 'a', role: 'assistant', parts: [{ type: 'text', text: 'the first answer' }] }];
  const { said, sessions } = await turn({ sessionId: 'a-old' }, { history });
  assert.match(said.text, /the first answer[\s\S]*hello/);
  assert.deepEqual(sessions, ['a-new']);
});

test('added CLIs: a signed-out CLI names its sign-in command', async t => {
  setup(t);
  process.env.FAKE_AGENT = 'signed-out';
  const preset = { ...Object.values(presets).find(p => p.agent) };
  preset.agent = { ...preset.agent, login: 'mycli login' };
  const error = await cli.listAddedModels(preset).then(() => null, e => e);
  assert.match(error.message, /signed out/);
  assert.deepEqual(cli.signInHint(preset.cli, error, 'x'), { signInCommand: 'mycli login' });
});

test('added CLIs: a plain CLI gets the prompt on stdin, and its text shows without color codes', async t => {
  const { turn } = setup(t, 'text');
  assert.equal((await turn({ mode: 'default' })).text, 'You said: hello\n');
  process.env.FAKE_AGENT = 'fail';
  await assert.rejects(turn({ mode: 'default' }), { message: 'no account' });
  process.env.FAKE_AGENT = 'silent';
  await assert.rejects(turn({ mode: 'default' }), /gave no reply/);
});
