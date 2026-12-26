const test = require('node:test');
const assert = require('node:assert/strict');
const { execFileSync } = require('node:child_process');
const crypto = require('node:crypto');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { Terminal, tmuxPath, sessionName, SESSION, DEFAULT_BAR } = require('../electron/terminal');

const tmux = tmuxPath();

function setup(t) {
  const socket = `orin-test-${process.pid}-${crypto.randomUUID().slice(0, 8)}`;
  const prev = process.env.ORIN_TMUX_SOCKET;
  process.env.ORIN_TMUX_SOCKET = socket;
  const run = (...args) => execFileSync(tmux, ['-L', socket, ...args], { encoding: 'utf8' }).trim();
  // kill-server returns before the server ends, and a client that starts in between attaches to the closing server.
  const stop = () => {
    run('kill-server');
    for (let i = 0; i < 500; i++) {
      try { execFileSync(tmux, ['-L', socket, 'list-sessions'], { stdio: 'ignore' }); } catch { return; }
    }
    throw new Error('The tmux server did not stop.');
  };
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
  return { terminal: new Terminal(), run, stop, panes, socket };
}

const maybe = tmux ? test : test.skip;

maybe('terminal: the default status bar of each tmux version is known, and a style of the user is not one', t => {
  const { run } = setup(t);
  assert.equal(run('display', '-p', '-t', SESSION, DEFAULT_BAR), '1', `this tmux has a new default: ${run('show', '-gv', 'status-style')}. Add it to DEFAULT_BAR in electron/terminal.js`);
  // An older tmux refuses the color names of a newer one in status-style, so a free option carries the text.
  const known = style => { run('set', '-g', '@style', style); return run('display', '-p', '-t', SESSION, DEFAULT_BAR.replaceAll('status-style', '@style')); };
  assert.deepEqual(['bg=green,fg=black', 'bg=themegreen,fg=themeblack', 'bg=red,fg=black', 'bg=green'].map(known), ['1', '1', '0', '0']);
});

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

for (const direction of ['right', 'down']) maybe('terminal: balanced concurrent splits ' + direction, async t => {
  const { terminal, panes, run } = setup(t);
  const active = () => run('display', '-pt', 'orin:', '#{pane_id} #{pane_current_path}');
  const before = active();
  await Promise.all(Array.from({ length: 3 }, () => terminal.split(direction)));
  assert.notEqual(active(), before);
  assert.equal(active().split(' ').slice(1).join(' '), before.split(' ').slice(1).join(' '));
  const sizes = () => panes().map(p => direction === 'right' ? p.width : p.height);
  assert.equal(sizes().length, 4);
  assert.ok(Math.max(...sizes()) - Math.min(...sizes()) <= 1);
  run('resize-pane', '-t', 'orin:', direction === 'right' ? '-x' : '-y', '6');
  assert.ok(Math.max(...sizes()) - Math.min(...sizes()) > 1);
  await terminal.equalize();
  assert.ok(Math.max(...sizes()) - Math.min(...sizes()) <= 1);
  const first = panes().slice(0, 3);
  const cross = direction === 'right' ? 'down' : 'right';
  await terminal.split(cross);
  await terminal.split(cross);
  assert.deepEqual(panes().slice(0, 3), first);
  const nested = panes().slice(3).map(p => cross === 'right' ? p.width : p.height);
  assert.ok(Math.max(...nested) - Math.min(...nested) <= 1);
});

maybe('terminal: borders follow theme and preserve other sessions, hooks and overrides', async t => {
  const { terminal, run } = setup(t);
  run('new-session', '-ds', 'other');
  run('set-hook', '-t', SESSION, 'after-new-window[2]', 'set -w @custom yes');
  const border = target => run('show-options', '-wv', '-t', target, 'pane-border-style');
  await terminal.borders(true);
  assert.equal(border('orin:'), 'fg=#32343f');
  run('new-window', '-t', 'orin:');
  assert.equal(border('orin:'), 'fg=#32343f');
  assert.equal(run('show-options', '-wv', '-t', 'orin:', '@custom'), 'yes');
  run('set', '-w', '-t', 'orin:', 'pane-border-style', 'fg=blue');
  await terminal.borders(false);
  assert.equal(border('orin:'), 'fg=blue');
  assert.equal(border('orin:0'), 'fg=#e3e5ea');
  assert.equal(border('other:'), '');
});

maybe('terminal: a tiny window refuses a split without losing the active pane or blocking the queue', async t => {
  const { terminal, panes, run } = setup(t);
  run('resize-window', '-t', 'orin:', '-x', '2', '-y', '30');
  await assert.rejects(terminal.split('right'), /no space|too small|too narrow/i);
  assert.equal(panes().length, 1);
  await terminal.split('down');
  assert.equal(panes().length, 2);
});

maybe('terminal: theming skips windows linked to another session', async t => {
  const { terminal, run } = setup(t);
  run('new-session', '-ds', 'other');
  run('link-window', '-s', 'orin:', '-t', 'other:4');
  await terminal.borders(true);
  assert.equal(run('show-options', '-wv', '-t', 'other:4', 'pane-border-style'), '');
});

test('terminal: each workspace folder has its own session name, also for folders with the same name', () => {
  assert.equal(sessionName(null), SESSION);
  assert.match(sessionName('/a/My App.v2'), /^orin-My-App-v2-[0-9a-f]{6}$/);
  assert.notEqual(sessionName('/a/app'), sessionName('/b/app'));
  assert.equal(sessionName('/a/app'), sessionName('/a/app'));
  assert.match(sessionName('/a/\u65e5\u672c'), /^orin-[0-9a-f]{6}$/);
});

maybe('terminal: two workspaces open two sessions in their own folders, and a command reaches only its own', async t => {
  const { terminal, run, stop } = setup(t);
  stop();
  const root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'orin-ws-')));
  t.after(() => { terminal.closeAll(); fs.rmSync(root, { recursive: true, force: true }); });
  const folders = ['app', 'app-two'].map(name => { const dir = path.join(root, name); fs.mkdirSync(dir); return dir; });
  const open = cwd => new Promise(resolve => { const id = terminal.open({ cwd, cols: 120, rows: 40 }, () => resolve(id)); });
  const [one, two] = [await open(folders[0]), await open(folders[1])];
  const at = (id, format) => run('display', '-p', '-t', `=${terminal.session(id)}:`, format);
  assert.deepEqual([one, two].map(id => at(id, '#{session_path}')), folders);
  await terminal.split('right', terminal.session(two));
  assert.deepEqual([one, two].map(id => at(id, '#{window_panes}')), ['1', '2']);
  const session = terminal.session(one);
  terminal.close(one);
  assert.throws(() => terminal.session(one), /Open the Terminal page first/);
  const back = await open(folders[0]);
  assert.equal(terminal.session(back), session, 'the workspace attaches to its session again');
  // The session "orin" is not there. Its name also starts the other names, and they must not take its commands.
  await assert.rejects(terminal.split('right'), /Open the Terminal page first/);
});
