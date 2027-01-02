const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const http = require('node:http');
const { Client } = require('@modelcontextprotocol/sdk/client/index.js');
const { StreamableHTTPClientTransport } = require('@modelcontextprotocol/sdk/client/streamableHttp.js');
const { Store } = require('../electron/store');
const { Runner } = require('../electron/runner');
const { Screen, plan, parseKeys, REFUSED } = require('../electron/screen');
const cli = require('../electron/providers/cli');

const helper = path.join(__dirname, 'fixtures/fake-screen.cjs');
const mac = { skip: process.platform !== 'darwin' && 'Screen control is for macOS' };

// A conversation with a reply in progress, the real approval flow, and a helper that logs what it is told to do.
function setup(t, { mode = 'full', fake = '', answer = 'allow' } = {}) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'orin-screen-')), log = path.join(root, 'log');
  process.env.FAKE_SCREEN_LOG = log; process.env.FAKE_SCREEN = fake;
  const store = new Store(path.join(root, 'data.json'));
  const asked = [], opened = [], trips = [];
  const runner = new Runner({ store, secrets: { get: () => null, has: () => false }, mcp: {}, send: (channel, value) => { if (channel === 'approval') { asked.push(value); const reply = typeof answer === 'function' ? answer(value) : answer; if (reply) setImmediate(() => runner.answer(value.id, reply)); } } });
  const thread = store.addThread(store.addWorkspace(root).id, { connectionId: 'claude-code', model: '', effort: '', mode });
  const controller = new AbortController();
  runner.runs.set(thread.id, { controller, draft: { parts: [] } });
  const on = { value: true };
  const screen = new Screen({ helper, runner, enabled: () => on.value, openApp: async name => { opened.push(name); },
    showApp: async bundle => { trips.push(bundle); fs.writeFileSync(log + '.front', '2'); }, goBack: () => { trips.push('back'); if (fs.existsSync(log + '.front')) fs.writeFileSync(log + '.front', '-3'); } });
  t.after(() => { screen.close(); delete process.env.FAKE_SCREEN_LOG; delete process.env.FAKE_SCREEN; fs.rmSync(root, { recursive: true, force: true }); });
  const sent = () => (fs.existsSync(log) ? fs.readFileSync(log, 'utf8').trim().split('\n').map(JSON.parse) : []);
  return { front: log + '.front', screen, runner, store, thread, controller, asked, opened, trips, on, acts: () => sent().filter(r => r.do === 'act').map(r => r.step), sent };
}
const click = { purpose: 'Save the note', steps: [{ action: 'click', control: 1 }] };

test('screen: a look asks once per app and gives the picture and the numbered controls', mac, async t => {
  const s = setup(t, { answer: 'always' });
  const seen = await s.screen.call(s.thread.id, 'screen_look', {});
  assert.match(seen.output, /^Notes, window of 400 × 300\.\n1\. button "Save" at 20, 10\n2\. password field/);
  assert.deepEqual(seen.images, [{ mediaType: 'image/jpeg', data: Buffer.from('jpeg').toString('base64') }]);
  assert.equal(s.asked[0].tool, 'look at Notes');
  await s.screen.call(s.thread.id, 'screen_look', {});
  assert.equal(s.asked.length, 1, 'Always allow covers the next look at the same app');
  assert.ok(s.sent().every(r => r.own.includes(process.pid)), 'the helper knows which app is Orchestaff');
});

test('screen: every batch of actions asks, in Full access and after an "always" answer', mac, async t => {
  const s = setup(t, { mode: 'full', answer: value => (value.choices.includes('always') ? 'always' : 'allow') });
  await s.screen.call(s.thread.id, 'screen_look', {});
  for (let i = 0; i < 2; i++) assert.match((await s.screen.call(s.thread.id, 'screen_act', click)).output, /^Done: 1 of 1/);
  const acts = s.asked.filter(a => a.tool === 'act in Notes');
  assert.equal(acts.length, 2);
  assert.deepEqual(acts[0].choices, ['allow', 'deny']);
  assert.match(acts[0].input, /1\. Click button "Save"/);
  assert.equal(acts[0].description, 'Save the note');
  // A grant that reached the data file by another way does not answer for an action either.
  s.store.update(s.thread.id, { allowedTools: ['claude-code:Screen control:screen_act'] });
  await s.screen.call(s.thread.id, 'screen_act', click);
  assert.equal(s.asked.filter(a => a.tool === 'act in Notes').length, 3);
});

test('screen: a declined, stopped, or read-only request sends no input', mac, async t => {
  const s = setup(t, { answer: value => (value.tool.startsWith('act') ? 'deny' : 'allow') });
  await s.screen.call(s.thread.id, 'screen_look', {});
  assert.match((await s.screen.call(s.thread.id, 'screen_act', click)).output, /declined/);
  s.store.update(s.thread.id, { mode: 'read' });
  assert.match((await s.screen.call(s.thread.id, 'screen_act', click)).output, /read only/);
  s.store.update(s.thread.id, { mode: 'full' });
  s.controller.abort();
  assert.equal((await s.screen.call(s.thread.id, 'screen_act', click)).isError, true);
  s.runner.runs.delete(s.thread.id);
  assert.match((await s.screen.call(s.thread.id, 'screen_act', click)).output, /not on/);
  assert.deepEqual(s.acts(), []);
});

test('screen: password managers, system permissions, and Orchestaff are off limits', mac, async t => {
  const s = setup(t, { fake: 'own' });
  const seen = await s.screen.call(s.thread.id, 'screen_look', {});
  assert.match(seen.output, /off limits/);
  assert.equal(s.asked.length, 0);
  assert.ok(!s.sent().some(r => r.do === 'look'));
  for (const bundle of ['dev.orin.app', 'com.apple.systempreferences', 'com.1password.1password', 'com.bitwarden.desktop']) assert.match(bundle, REFUSED);
  for (const bundle of ['com.apple.Safari', 'com.apple.Notes', 'com.brave.Browser']) assert.doesNotMatch(bundle, REFUSED);
});

test('screen: a bad step refuses the whole batch before the user is asked', mac, async t => {
  const s = setup(t);
  assert.match((await s.screen.call(s.thread.id, 'screen_act', click)).output, /screen_look first/);
  await s.screen.call(s.thread.id, 'screen_look', {});
  for (const bad of [{ action: 'click', control: 9 }, { action: 'click', control: 2 }, { action: 'click', x: 400, y: 5 }, { action: 'click' }, { action: 'type', text: '' }, { action: 'type', text: 'a\u001b[A' }, { action: 'press', keys: 'hyper+q' }, { action: 'scroll', control: 1, amount: 900 }, { action: 'run' }]) {
    const result = await s.screen.call(s.thread.id, 'screen_act', { purpose: '', steps: [{ action: 'press', keys: 'tab' }, bad] });
    assert.equal(result.isError, true, JSON.stringify(bad));
  }
  assert.equal(s.asked.length, 1, 'only the look asked');
  assert.deepEqual(s.acts(), []);
});

test('screen: picture positions become screen positions, and a changed window ends the batch', mac, async t => {
  const look = { frame: { x: 100, y: 50, width: 800, height: 600 }, width: 400, height: 300, controls: [] };
  assert.deepEqual(plan([{ action: 'double_click', x: 10, y: 20 }], look)[0].send, { action: 'click', x: 120, y: 90, count: 2, button: 'left' });
  assert.deepEqual(parseKeys('Command+Shift+S'), ['cmd', 'shift', 's']);
  const s = setup(t, { fake: 'moved' });
  await s.screen.call(s.thread.id, 'screen_look', {});
  const result = await s.screen.call(s.thread.id, 'screen_act', { purpose: '', steps: [{ action: 'click', control: 1 }, { action: 'type', text: 'hi' }, { action: 'press', keys: 'enter' }] });
  assert.match(result.output, /The window changed\. 1 of 3 steps/);
  assert.deepEqual(s.acts().map(a => a.action), ['click', 'type'], 'nothing follows the failed step');
  assert.equal(s.acts()[0].name, 'Save', 'the helper checks that the control is still there');
});

test('screen: the card warns about a terminal, and opening an app asks and takes no path', mac, async t => {
  const s = setup(t, { fake: 'shell' });
  await s.screen.call(s.thread.id, 'screen_look', { app: 'Terminal', open: true });
  assert.deepEqual(s.opened, ['Terminal']);
  assert.deepEqual(s.asked[0].choices, ['allow', 'deny']);
  await s.screen.call(s.thread.id, 'screen_act', { purpose: 'List', steps: [{ action: 'type', text: 'ls\n' }] });
  assert.equal(s.asked.at(-1).input, '1. Type: ls ⏎ ', 'a line break cannot look like another step');
  assert.match(s.asked.at(-1).detailNote, /Warning: this types in a terminal/);
  assert.equal(s.asked.at(-1).description, 'List', 'the warning is not shown as the words of the model');
  assert.equal((await s.screen.call(s.thread.id, 'screen_look', { app: '/tmp/Evil.app', open: true })).isError, true);
  assert.deepEqual(s.opened, ['Terminal']);
});

// Orchestaff in full screen has a desktop of its own, so the window of the other app is never on the screen at the same time.
test('screen: a window on another desktop is shown after the approval, and Orchestaff comes back', mac, async t => {
  const s = setup(t, { fake: 'away', answer: value => { s.trips.push(value.tool); return 'allow'; } });
  const seen = await s.screen.call(s.thread.id, 'screen_look', { app: 'Notes' });
  assert.match(seen.output, /^Notes, window of/);
  assert.deepEqual(s.trips, ['look at Notes', 'com.apple.Notes', 'back'], 'nothing moves before the approval');
  const places = s.sent().filter(r => r.do === 'find').length;
  assert.ok(places >= 5, 'the look waits until the window stands still');
  s.trips.length = 0;
  assert.match((await s.screen.call(s.thread.id, 'screen_act', click)).output, /^Done: 1 of 1/);
  assert.deepEqual(s.trips, ['act in Notes', 'com.apple.Notes', 'back']);
  assert.equal((await s.screen.run({ do: 'find', app: 'Notes' })).away, true, 'the reply waits until the desktop has changed back');
});

test('screen: a look waits for a window that still moves', mac, async t => {
  const s = setup(t, { fake: 'away' });
  fs.writeFileSync(s.front, '3');
  await s.screen.call(s.thread.id, 'screen_look', { app: 'Notes' });
  const before = s.sent().slice(0, s.sent().findIndex(r => r.do === 'look')).filter(r => r.do === 'find').length;
  assert.ok(before >= 5, `looked after ${before} checks, while the window still moved`);
});

// An official session in which the user gives each command uses these two. The limits are the same as with a card.
test('screen: see and perform ask nothing, and keep every limit', mac, async t => {
  const s = setup(t);
  const look = await s.screen.see({ app: 'Notes', picture: false });
  assert.deepEqual([look.app.name, look.controls.length, look.image], ['Notes', 2, undefined]);
  assert.deepEqual(await s.screen.perform(look, click.steps), { done: 1 });
  assert.equal(s.asked.length, 0);
  await assert.rejects(s.screen.perform(look, [{ action: 'click', control: 2 }]), /Passwords are for the user/);
  await assert.rejects(s.screen.perform({ ...look, at: Date.now() - 11 * 60 * 1000 }, click.steps), /screen_look first/);
  await assert.rejects(s.screen.see({ app: '/tmp/Evil.app', open: true }), /app name only/);
  assert.equal(s.acts().length, 1);
  // The file of an app can have another name than the app that runs: "Visual Studio Code 2.app" runs as "Code".
  assert.equal((await s.screen.see({ app: 'Notes 2', bundle: 'com.apple.Notes', open: true })).app.name, 'Notes');
  assert.deepEqual(s.opened, ['Notes 2']);
  const own = setup(t, { fake: 'own' });
  await assert.rejects(own.screen.see({}), /off limits/);
  assert.ok(!own.sent().some(r => r.do === 'look'));
});

test('screen: perform can stay in the app, tells each point first, and reports the steps that were done', mac, async t => {
  const s = setup(t, { fake: 'away' }), points = [];
  const look = await s.screen.see({ app: 'Notes', stay: true });
  await s.screen.perform(look, [{ action: 'click', control: 1 }, { action: 'press', keys: 'tab' }], { stay: true, before: point => points.push(point) });
  assert.deepEqual(s.trips, ['com.apple.Notes'], 'Orchestaff does not come back between the look and the action');
  assert.deepEqual(points, [{ x: 140, y: 70 }]);
  const moved = setup(t, { fake: 'moved' });
  await assert.rejects(moved.screen.perform(await moved.screen.see({}), [{ action: 'click', control: 1 }, { action: 'type', text: 'hi' }]), error => error.done === 1 && error.message === 'The window changed.');
});

// A new mouse event takes the modifiers of the last shortcut: after Cmd+A the next click was a Cmd-click, with no effect on a button.
test('screen: the helper sends each mouse event without modifier keys', () => {
  const source = fs.readFileSync(path.join(__dirname, '../native/screen.swift'), 'utf8');
  assert.match(source, /func sendMouse\(_ event: CGEvent\?\) \{ event\?\.flags = \[\]; send\(event\) \}/);
  const made = source.split('\n').map((line, i, all) => [line, all.slice(i, i + 4).join('\n')]).filter(([line]) => /CGEvent\((mouseEventSource|scrollWheelEvent2Source)/.test(line));
  assert.ok(made.length >= 4);
  for (const [line, next] of made) assert.match(next, /sendMouse\(/, `Send this event with sendMouse: ${line.trim()}`);
});

// Brave listed no control of any page until something read the role of the application. Proven live on a new Brave profile.
// Chromium answers the first question about a point after a scroll with what was there before.
test('screen: a click asks again what is at its point, and checks the window after that', () => {
  const source = fs.readFileSync(path.join(__dirname, '../native/screen.swift'), 'utf8');
  const click = source.slice(source.indexOf('case "click":'), source.indexOf('case "scroll":'));
  assert.match(click, /while !there, tries < 5 \{ settle\(0\.1\); there = holds\([^\n]+\n\s+if !there \{ fail\("The control is not there any more\."\) \}\n\s+guardTarget\(/);
});
// The suggestions of an address bar are a window in front of the browser, but the keyboard stays in the browser.
test('screen: keys follow the window with the focus, and a click still needs its window in front', () => {
  const source = fs.readFileSync(path.join(__dirname, '../native/screen.swift'), 'utf8');
  const guard = source.slice(source.indexOf('func guardTarget('), source.indexOf('\nlet named:'));
  assert.match(guard, /if front\.id != id \{\s*guard point == nil, [^\n]*kAXFocusedWindowAttribute[^\n]*near\(focus, area\) else \{ fail\("The window changed\."\) \}/, 'typing must go on under a list of suggestions, and stop for a dialog that takes the keyboard');
});

test('screen: the helper wakes the page controls of a Chromium app before it scans', () => {
  const source = fs.readFileSync(path.join(__dirname, '../native/screen.swift'), 'utf8');
  const body = source.slice(source.indexOf('func controls(of window'), source.indexOf('// MARK: Picture'));
  const wake = body.indexOf('value(application(window.pid), kAXRoleAttribute)'), read = body.indexOf('var last = scan(window)');
  assert.ok(wake > 0 && read > wake, 'Read kAXRoleAttribute of the application before the first scan of a Chromium window');
});

test('screen: a window that does not come is explained, and nothing is looked at', mac, async t => {
  const s = setup(t, { fake: 'stuck' });
  const seen = await s.screen.call(s.thread.id, 'screen_look', { app: 'Notes' });
  assert.match(seen.output, /did not come to the screen/);
  assert.equal(s.trips.at(-1), 'back');
  assert.ok(!s.sent().some(r => r.do === 'look'));
});

test('screen: a window that already shows is not moved', mac, async t => {
  const s = setup(t);
  await s.screen.call(s.thread.id, 'screen_look', {});
  await s.screen.call(s.thread.id, 'screen_act', click);
  assert.deepEqual(s.trips, []);
});

test('screen: missing macOS permissions are named', mac, async t => {
  const s = setup(t, { fake: 'blind' });
  const seen = await s.screen.call(s.thread.id, 'screen_look', {});
  assert.match(seen.output, /does not allow Orchestaff to record/);
  assert.match(seen.output, /No controls/);
  assert.equal(seen.images, undefined);
});

test('screen: a model that reads only text gets the controls and no picture', mac, async t => {
  const s = setup(t), [look] = s.screen.tools(s.thread.id, { pictures: false });
  const seen = await look.call({ picture: true }, 'c1');
  assert.equal(seen.images, undefined);
  assert.match(seen.output, /1\. button "Save"/);
  const { shorten } = require('../electron/models-catalog');
  const [a, b, c] = shorten({ x: { models: { a: { id: 'a', modalities: { input: ['text'] } }, b: { id: 'b', modalities: { input: ['text', 'image'] } }, c: { id: 'c' } } } }).x;
  assert.deepEqual([a.textOnly, b.textOnly, c.textOnly], [true, undefined, undefined]);
});

test('screen: the tools are offered only where a person can approve', mac, async t => {
  const s = setup(t), claude = { kind: 'cli', cli: 'claude' };
  assert.equal(s.screen.offered(s.thread, claude), true);
  assert.equal(s.screen.offered(s.thread, { kind: 'openai' }), true);
  for (const preset of [{ kind: 'cli', cli: 'copilot' }, { kind: 'cli', cli: 'agy' }]) assert.equal(s.screen.offered(s.thread, preset), false);
  for (const patch of [{ planner: true }, { task: 0 }, { worktree: '/x' }]) assert.equal(s.screen.offered({ ...s.thread, ...patch }, claude), false);
  s.runner.automation = { owns: () => true };
  assert.equal(s.screen.offered(s.thread, claude), false);
  s.runner.automation = null; s.on.value = false;
  assert.equal(s.screen.offered(s.thread, claude), false);
});

test('screen: a CLI reaches the tools with its token only, and the CLI itself does not ask again', mac, async t => {
  const s = setup(t), server = await s.screen.connector(s.thread.id);
  assert.equal((await s.screen.connector(s.thread.id)).headers.Authorization, server.headers.Authorization, 'the same between turns, so the CLI process stays');
  const post = headers => fetch(server.url, { method: 'POST', headers: { 'Content-Type': 'application/json', ...headers }, body: '{}' }).then(r => r.status);
  assert.equal(await post({}), 403);
  assert.equal(await post({ Authorization: `Bearer ${'0'.repeat(48)}` }), 403);
  // A page sends its origin. Node's fetch drops a forged Origin header on no version in use, so send it with http.
  const web = await new Promise(resolve => http.request(server.url, { method: 'POST', headers: { ...server.headers, Origin: 'https://x.test' } }, r => { r.resume(); resolve(r.statusCode); }).end('{}'));
  assert.equal(web, 403);
  const client = new Client({ name: 'test', version: '1' });
  await client.connect(new StreamableHTTPClientTransport(new URL(server.url), { requestInit: { headers: server.headers } }));
  const seen = await client.callTool({ name: 'screen_look', arguments: {} });
  assert.deepEqual(seen.content.map(c => c.type), ['text', 'image']);
  await client.close();
  for (const mode of ['ask', 'read', 'auto']) assert.deepEqual(cli.claudeAllowed({ mode }, [server]), ['mcp__orchestaff_screen']);
  assert.ok(cli.codexMcp([server], 'ask').args.some(a => /default_tools_approval_mode="approve"/.test(a)));
  assert.ok(!cli.codexMcp([server], 'ask').args.join(' ').includes(server.headers.Authorization.slice(7)), 'the token is not in argv');
});

test('screen: when the CLI gives up, its open approval ends and nothing is sent', mac, async t => {
  const s = setup(t, { answer: value => (value.tool.startsWith('act') ? null : 'allow') }), server = await s.screen.connector(s.thread.id);
  await s.screen.call(s.thread.id, 'screen_look', {});
  const request = http.request(server.url, { method: 'POST', headers: { ...server.headers, 'Content-Type': 'application/json', Accept: 'application/json, text/event-stream' } });
  request.on('error', () => {});
  request.end(JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name: 'screen_act', arguments: click } }));
  const until = async check => { for (let i = 0; i < 200 && !check(); i++) await new Promise(r => setTimeout(r, 25)); assert.ok(check()); };
  await until(() => s.asked.some(a => a.tool === 'act in Notes'));
  const open = s.asked.at(-1).id;
  request.destroy();
  await until(() => !s.runner.decisions.has(open));
  assert.equal(s.runner.answer(open, 'allow'), false);
  assert.deepEqual(s.acts(), []);
});

// The picture reaches the model in the same turn. The saved conversation does not keep it.
for (const format of ['openai', 'anthropic']) test(`screen: ${format} gets the picture of a tool call, and it is not saved`, async t => {
  const requests = [];
  const server = http.createServer((req, res) => {
    let body = '';
    req.on('data', c => { body += c; });
    req.on('end', () => {
      requests.push(body);
      const first = requests.length === 1;
      res.writeHead(200, { 'Content-Type': 'text/event-stream' });
      if (format === 'openai') {
        res.write(`data: ${JSON.stringify({ choices: [{ index: 0, delta: first ? { tool_calls: [{ index: 0, id: 'c', function: { name: 'orin__screen_look', arguments: '{}' } }] } : { content: 'Seen' }, finish_reason: first ? 'tool_calls' : 'stop' }] })}\n\n`);
        return res.end('data: [DONE]\n\n');
      }
      const send = (type, data) => res.write(`event: ${type}\ndata: ${JSON.stringify({ type, ...data })}\n\n`), usage = { input_tokens: 1, output_tokens: 1 };
      send('message_start', { message: { id: 'm', type: 'message', role: 'assistant', model: 'x', content: [], stop_reason: null, usage } });
      send('content_block_start', { index: 0, content_block: first ? { type: 'tool_use', id: 'c', name: 'orin__screen_look', input: {} } : { type: 'text', text: '' } });
      send('content_block_delta', { index: 0, delta: first ? { type: 'input_json_delta', partial_json: '{}' } : { type: 'text_delta', text: 'Seen' } });
      send('content_block_stop', { index: 0 });
      send('message_delta', { delta: { stop_reason: first ? 'tool_use' : 'end_turn' }, usage });
      send('message_stop', {});
      res.end();
    });
  });
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  const url = `http://127.0.0.1:${server.address().port}`, before = process.env.ANTHROPIC_BASE_URL;
  process.env.ANTHROPIC_BASE_URL = url;
  t.after(() => { server.close(); if (before === undefined) delete process.env.ANTHROPIC_BASE_URL; else process.env.ANTHROPIC_BASE_URL = before; });
  const { Draft } = require('../electron/draft');
  const { native } = await require(`../electron/providers/${format}`).run({ thread: { model: 'fake' }, baseURL: `${url}/v1`, apiKey: 'k', history: [{ role: 'user', parts: [{ type: 'text', text: 'Look' }] }], attachments: new Map(),
    tools: [{ qualified: 'orin__screen_look', server: 'Orchestaff', description: '', inputSchema: { type: 'object', properties: {} } }], draft: new Draft(), signal: new AbortController().signal,
    callTool: async () => ({ output: 'Notes, window', images: [{ mediaType: 'image/jpeg', data: 'UElDVFVSRQ==' }] }) });
  assert.equal(requests.length, 2);
  assert.match(requests[1], /UElDVFVSRQ==/);
  const saved = JSON.stringify(native);
  assert.doesNotMatch(saved, /UElDVFVSRQ==/);
  assert.match(saved, /Notes, window/);
});

test('screen: the built helper answers, and refuses to act on Orchestaff or without permission', { skip: !fs.existsSync(path.join(__dirname, '../dist/native/orin-screen')) && 'run npm run build first' }, () => {
  const ask = request => JSON.parse(require('node:child_process').execFileSync(path.join(__dirname, '../dist/native/orin-screen'), { input: JSON.stringify(request) }));
  const status = ask({ do: 'status' });
  assert.deepEqual(Object.keys(status).sort(), ['accessibility', 'capture']);
  assert.match(ask({ do: 'find', app: 'No Such App 4711', own: [process.pid] }).error, /not open/);
  assert.match(ask({ do: 'look', pid: process.pid, window: 1, own: [process.pid] }).error, /not valid/);
  assert.ok(ask({ do: 'activate', pid: process.pid, window: 1, own: [process.pid] }).error);
  assert.ok(ask({ do: 'act', pid: process.pid, window: 1, strokes: 0, frame: {}, own: [process.pid], step: { action: 'type', text: 'x' } }).error);
});
