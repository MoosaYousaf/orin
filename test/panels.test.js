const test = require('node:test');
const assert = require('node:assert/strict');
const { EventEmitter } = require('node:events');
const { Panels, place } = require('../electron/panels');
const { threadAccess } = require('../electron/thread-access');
const { Speech } = require('../electron/speech');
const { startExtensions } = require('../electron/extensions');

test('panels: a panel leaves the place of a click, and stays when the point is free', () => {
  const area = { x: 0, y: 25, width: 1440, height: 800 }, at = { x: 1044, y: 677, width: 380, height: 132 };
  assert.equal(place(at, { x: 100, y: 100 }, area), at);
  for (const point of [{ x: 1200, y: 700 }, { x: 1040, y: 670 }]) {
    const next = place(at, point, area);
    assert.ok(point.x < next.x || point.x >= next.x + next.width || point.y < next.y || point.y >= next.y + next.height, JSON.stringify(next));
    assert.deepEqual([next.width, next.height], [380, 132]);
  }
});

test('panels: a page reaches only the functions of its own panel, never takes the keyboard, and loses access when it closes', () => {
  const made = [];
  class Win extends EventEmitter {
    constructor(options) { super(); this.options = options; this.webContents = Object.assign(new EventEmitter(), { mainFrame: {}, setWindowOpenHandler() {}, send() {} }); made.push(this); }
    setAlwaysOnTop(...a) { this.top = a; } setVisibleOnAllWorkspaces(...a) { this.spaces = a; } loadURL(url) { this.webContents.mainFrame.url = url; return Promise.resolve(); } isDestroyed() { return false; }
  }
  const panels = new Panels({ BrowserWindow: Win, url: 'file:///app.html', displays: { getPrimaryDisplay: () => ({ workArea: { x: 0, y: 0, width: 1000, height: 700 } }) } });
  panels.show('live', { title: 'Live', width: 300, height: 100, calls: { start: n => n + 1 } });
  const { webContents, options } = made[0], event = { sender: webContents, senderFrame: webContents.mainFrame };
  assert.equal(options.focusable, false);
  assert.equal(panels.call(event, 'start', [1]), 2);
  for (const name of ['secrets:get', 'constructor', 'toString']) assert.throws(() => panels.call(event, name, []), /Unavailable/);
  assert.equal(panels.owns({ sender: {}, senderFrame: {} }), false);
  assert.equal(panels.owns({ sender: webContents, senderFrame: { url: webContents.mainFrame.url } }), false, 'a frame inside the page is not the page');
  webContents.mainFrame.url = 'file:///app.html#panel-other';
  assert.equal(panels.owns(event), false);
  made[0].emit('closed');
  assert.throws(() => panels.call(event, 'start', [1]), /Unavailable/);
});

test('thread access: only the conversations of the user, and nothing that answers an approval', () => {
  const reply = { role: 'assistant', parts: [{ type: 'thinking', text: 'no' }, { type: 'text', text: 'Done.' }] }, calls = [];
  const thread = (id, extra = {}) => ({ id, title: id, workspaceId: 'w', updatedAt: 1, messages: [reply, { role: 'user', parts: [] }], ...extra });
  const store = { data: { workspaces: [{ id: 'w', name: 'Site' }], threads: [thread('a'), thread('b', { updatedAt: 5 }), thread('engineer', { task: 1 }), thread('tree', { worktree: '/x' }), thread('copy', { compare: {} }), thread('routine', { automation: {} }), thread('blank', { provisional: true, messages: [] })] } };
  const access = threadAccess({ store, start: (...a) => calls.push(a), show: id => calls.push(['show', id]), menu: action => calls.push(['menu', action]) });
  assert.deepEqual(Object.keys(access), ['list', 'open', 'lastReply', 'send', 'openSettings', 'create']);
  assert.deepEqual(access.list(), [{ id: 'b', name: 'b', workspace: 'Site' }, { id: 'a', name: 'a', workspace: 'Site' }]);
  assert.equal(access.lastReply('a'), 'Done.');
  access.send('a', 'hi'); access.open('a');
  assert.deepEqual(calls, [['a', { text: 'hi' }], ['show', 'a']]);
  for (const id of ['engineer', 'tree', 'copy', 'routine', 'nope']) assert.throws(() => access.send(id, 'x'), /not available/);
});

test('speech: one user of the microphone at a time', async () => {
  const speech = new Speech({ helper: __filename });
  const release = speech.claim('Live control uses the microphone.');
  await assert.rejects(speech.start('en-US'), /Live control uses the microphone/);
  assert.throws(() => speech.claim('x'), /Live control uses/);
  release();
  speech.current = {};
  assert.throws(() => speech.claim('x'), /Voice input is on/);
  speech.current = null;
  release(); // a late second release does not free the claim of another user
  speech.claim('second');
  release();
  await assert.rejects(speech.start('en-US'), /second/);
});

test('extensions: the live host needs the official edition with the capability, at each use', () => {
  const grant = { plan: 'pro', status: 'active', validUntil: Date.now() + 60000 }, live = {};
  let get;
  const host = startExtensions({ ipcMain: { handle() {}, removeHandler() {} }, host: { live }, changed() {}, assertSender() {},
    load: () => ({ edition: 'official', readGrant: () => grant, register: api => { get = api.live; } }) });
  assert.equal(get(), live);
  grant.status = 'expired';
  assert.throws(get, /Live control unavailable/);
  grant.status = 'active'; host.dispose();
  assert.throws(get, /Live control unavailable/);
});
