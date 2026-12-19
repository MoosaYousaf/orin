const test = require('node:test');
const assert = require('node:assert/strict');
const { execFileSync } = require('node:child_process');
const crypto = require('node:crypto');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { Terminal, tmuxPath, SESSION } = require('../electron/terminal');

const tmux = tmuxPath();

function setup(t) {
  const socket = `orin-test-${process.pid}-${crypto.randomUUID().slice(0, 8)}`;
  const prev = process.env.ORIN_TMUX_SOCKET;
  process.env.ORIN_TMUX_SOCKET = socket;
  const run = (...args) => execFileSync(tmux, ['-L', socket, ...args], { encoding: 'utf8' }).trim();
  const cleanup = () => {
    try { execFileSync(tmux, ['-L', socket, 'kill-server'], { stdio: 'ignore' }); } catch {}
    fs.rmSync(path.join(process.env.TMUX_TMPDIR || os.tmpdir(), `tmux-${process.getuid()}`, socket), { force: true });
    if (prev === undefined) delete process.env.ORIN_TMUX_SOCKET;
    else process.env.ORIN_TMUX_SOCKET = prev;
  };
  t.after(cleanup);
  run('new-session', '-d', '-s', SESSION, '-x', '200', '-y', '50');
  const panes = (target = `${SESSION}:`) => run('list-panes', '-t', target, '-F', '#{pane_left} #{pane_top} #{pane_width} #{pane_height}')
    .split('\n')
    .filter(Boolean)
    .map(line => {
      const [left, top, width, height] = line.split(' ').map(Number);
      return { left, top, width, height };
    });
  return { terminal: new Terminal(), run, panes, socket };
}

const maybe = tmux ? test : test.skip;

maybe('terminal: split right and down add panes', async t => {
  const { terminal, panes } = setup(t);
  await terminal.split('right');
  assert.equal(panes().length, 2);
  await terminal.split('down');
  assert.equal(panes().length, 3);
});

maybe('terminal: a layout adds the missing panes and arranges them', async t => {
  const { terminal, panes } = setup(t);
  assert.deepEqual(await terminal.layout('main-left'), { window: 'same' });
  const list = panes();
  assert.equal(list.length, 3);
  const fullLeft = list.filter(p => p.left === 0 && p.height === 50);
  assert.equal(fullLeft.length, 1);
  assert.ok(Math.abs(fullLeft[0].width - 100) <= 2, `width was ${fullLeft[0].width}`);
});

maybe('terminal: a layout never closes panes', async t => {
  const { terminal, panes, run } = setup(t);
  const firstWindow = run('display', '-p', '-t', `${SESSION}:`, '#{window_id}');
  await terminal.layout('grid-4');
  assert.equal(panes(firstWindow).length, 4);
  assert.deepEqual(await terminal.layout('cols-2'), { window: 'new' });
  assert.equal(panes(firstWindow).length, 4);
  assert.equal(panes().length, 2);
});

maybe('terminal: one pane zooms the active pane', async t => {
  const { terminal, panes, run } = setup(t);
  await terminal.split('right');
  assert.equal(panes().length, 2);
  assert.deepEqual(await terminal.layout('single'), { window: 'same' });
  assert.equal(run('display', '-p', '-t', `${SESSION}:`, '#{window_zoomed_flag}'), '1');
  assert.equal(panes().length, 2);
});

maybe('terminal: close pane ends only the active pane', async t => {
  const { terminal, panes } = setup(t);
  await terminal.split('right');
  assert.equal(panes().length, 2);
  await terminal.closePane();
  assert.equal(panes().length, 1);
});

maybe('terminal: commands fail clearly without a session', async t => {
  const { terminal, run } = setup(t);
  run('kill-server');
  await assert.rejects(terminal.split('right'), /Open the Terminal page first/);
});

maybe('terminal: unknown directions and layouts are refused', async t => {
  const { terminal } = setup(t);
  await assert.rejects(terminal.split('left'), /Unknown direction/);
  await assert.rejects(terminal.layout('x'), /Unknown layout/);
});
