const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const { FnKeyMonitor, DEFAULT_ADDON } = require('../electron/fn-key');

function fakeWindow(id, destroyed = false) {
  return { id, isDestroyed: () => destroyed };
}

function fakeAddon() {
  let callback = null, started = 0, stopped = 0;
  return {
    start(cb) { callback = cb; started++; },
    stop() { callback = null; stopped++; },
    emit(type) { callback?.(type); },
    get started() { return started; },
    get stopped() { return stopped; }
  };
}

test('fn-key: routes down to the focused window and up/cancel to the same window', () => {
  const w1 = fakeWindow(1), w2 = fakeWindow(2);
  let focused = w1;
  const events = [];
  const addon = fakeAddon();
  const monitor = new FnKeyMonitor({ addon, getFocusedWindow: () => focused, onEvent: (win, type) => events.push([win.id, type]) });

  assert.equal(monitor.start(), true);
  assert.equal(monitor.start(), true); // idempotent
  assert.equal(addon.started, 1);

  addon.emit('down');
  focused = w2;
  addon.emit('up');
  addon.emit('up'); // stale up ignored

  addon.emit('down');
  focused = w1;
  addon.emit('cancel');

  assert.deepEqual(events, [[1, 'down'], [1, 'up'], [2, 'down'], [2, 'cancel']]);
  monitor.stop();
  assert.equal(addon.stopped, 1);
});

test('fn-key: blur sends up for the active window only', () => {
  const w1 = fakeWindow(1), w2 = fakeWindow(2);
  const events = [];
  const addon = fakeAddon();
  const monitor = new FnKeyMonitor({ addon, getFocusedWindow: () => w1, onEvent: (win, type) => events.push([win.id, type]) });

  monitor.start();
  addon.emit('down');
  monitor.blur(w2);
  assert.deepEqual(events, [[1, 'down']]);
  monitor.blur(w1);
  addon.emit('up'); // already cleared on blur
  assert.deepEqual(events, [[1, 'down'], [1, 'up']]);
  monitor.stop();
});

test('fn-key: ignores missing addon, unfocused down, and destroyed windows', () => {
  const missing = new FnKeyMonitor({ addon: null });
  assert.equal(missing.start(), false);

  const dead = fakeWindow(1, true);
  let focused = null;
  const events = [];
  const addon = fakeAddon();
  const monitor = new FnKeyMonitor({ addon, getFocusedWindow: () => focused, onEvent: (win, type) => events.push([win.id, type]) });

  monitor.start();
  addon.emit('down');
  focused = dead;
  addon.emit('down');
  assert.deepEqual(events, []);
  monitor.stop();
});

test('fn-key: reports addon load and start errors without throwing', () => {
  const errors = [];
  const bad = { start() { throw new Error('boom'); }, stop() {} };
  const monitor = new FnKeyMonitor({ addon: bad, onError: error => errors.push(error.message) });
  assert.equal(monitor.start(), false);
  assert.deepEqual(errors, ['boom']);
});

test('fn-key: built native addon loads and validates arguments on macOS', { skip: process.platform !== 'darwin' || !fs.existsSync(DEFAULT_ADDON) }, () => {
  const addon = require(DEFAULT_ADDON);
  assert.equal(typeof addon.start, 'function');
  assert.equal(typeof addon.stop, 'function');
  assert.throws(() => addon.start('not a function'), TypeError);
  addon.start(() => {});
  addon.stop();
});
