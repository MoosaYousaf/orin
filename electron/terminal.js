const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const crypto = require('node:crypto');
const { execFile } = require('node:child_process');
const { promisify } = require('node:util');
const { searchPath } = require('./providers/cli');

const runFile = promisify(execFile);

// The Terminal page: a tmux client in a pseudo terminal. The tmux session outlives the page and Orin, so leaving the
// page detaches and opening it again attaches to the same windows. Other terminals reach it with `tmux attach -t orin`.
// Tests and smoke runs set ORIN_TMUX_SOCKET, so they use their own tmux server.
const SESSION = 'orin';
// The status bar style of tmux before the user sets one: up to 3.7, then from 3.8.
const DEFAULT_BAR = '#{||:#{==:#{status-style},bg=green,fg=black},#{==:#{status-style},bg=themegreen,fg=themeblack}}';

const TMUX_LAYOUTS = {
  single: [1, null],
  'cols-2': [2, 'even-horizontal'],
  'rows-2': [2, 'even-vertical'],
  'cols-3': [3, 'even-horizontal'],
  'rows-3': [3, 'even-vertical'],
  'main-left': [3, 'main-vertical'],
  'main-top': [3, 'main-horizontal'],
  'grid-4': [4, 'tiled']
};

function terminalEnv() {
  // Apps opened from Finder get no LANG, and tmux then draws Unicode as underscores.
  const env = { ...process.env, PATH: searchPath().join(path.delimiter), TERM: 'xterm-256color', COLORTERM: 'truecolor', LANG: process.env.LANG || 'en_US.UTF-8' };
  delete env.ELECTRON_RUN_AS_NODE;
  return env;
}

async function tmuxCmd(...args) {
  const tmux = tmuxPath();
  if (!tmux) throw new Error('tmux is not installed. Install it with Homebrew: brew install tmux');
  const socket = process.env.ORIN_TMUX_SOCKET ? ['-L', process.env.ORIN_TMUX_SOCKET] : [];
  try {
    const { stdout } = await runFile(tmux, [...socket, ...args], { env: terminalEnv(), timeout: 5000 });
    return stdout.trim();
  } catch (error) {
    if (/^%\d+/m.test(error.stdout || '')) throw new Error('Pane created. Use Equalize to balance it.');
    const detail = String(error.stderr || error.message || '');
    if (/can't find session|no server running|server exited|failed to connect|No such file or directory/i.test(detail)) {
      throw new Error('Open the Terminal page first.');
    }
    throw new Error(detail.trim() || 'tmux command failed.');
  }
}

function tmuxPath() {
  for (const dir of searchPath()) {
    const file = path.join(dir, 'tmux');
    try { fs.accessSync(file, fs.constants.X_OK); return file; } catch {}
  }
  return null;
}

// npm loses the execute bit of node-pty's helper; without it every spawn fails with "posix_spawnp failed".
function helperReady(pty) {
  const helper = path.join(path.dirname(require.resolve('node-pty/package.json')), 'prebuilds', `${process.platform}-${process.arch}`, 'spawn-helper')
    .replace('app.asar', 'app.asar.unpacked');
  try { if (!(fs.statSync(helper).mode & 0o111)) fs.chmodSync(helper, 0o755); } catch {}
  return pty;
}

class Terminal {
  constructor() {
    this.ptys = new Map();
    // Every attached client controls the same session, including its current window.
    this.pending = Promise.resolve();
  }

  enqueue(action) {
    const result = this.pending.then(action);
    this.pending = result.catch(() => {});
    return result;
  }

  borders(dark) {
    return this.enqueue(async () => {
      // The defaults of tmux up to 3.7, then of 3.8. Any other value is the user's own and stays.
      const defaults = {
        'pane-border-style': ['default', 'fg=themelightgrey'],
        'pane-active-border-style': ['#{?pane_in_mode,fg=yellow,#{?synchronize-panes,fg=red,fg=green}}',
          'fg=#{?pane_modal_flag,themeblue,#{?pane_marked,thememagenta,#{?synchronize-panes,themered,#{?pane_in_mode,themeyellow,themegreen}}}}'],
        'pane-border-indicators': ['colour']
      };
      const colors = {
        'pane-border-style': dark ? 'fg=#202327' : 'fg=#eceff1',
        'pane-active-border-style': dark ? 'fg=#2f3336' : 'fg=#cfd9de',
        'pane-border-indicators': 'off'
      };
      const windows = await tmuxCmd('list-windows', '-t', SESSION, '-F', '#{window_id} #{window_linked}');
      const hook = [];
      for (const [key, value] of Object.entries(colors)) {
        const global = await tmuxCmd('show-options', '-gwv', key).catch(() => null);
        if (!defaults[key].includes(global)) continue;
        hook.push(`set -w ${key} ${value}`, `set -w @orin-${key} ${value}`);
        for (const line of windows.split('\n')) {
          const [id, linked] = line.split(' ');
          if (linked !== '0') continue;
          const current = await tmuxCmd('show-options', '-wv', '-t', id, key).catch(() => null);
          const owned = await tmuxCmd('show-options', '-wqv', '-t', id, '@orin-' + key).catch(() => '');
          if (current === null || (current && current !== owned)) continue;
          await tmuxCmd('set', '-w', '-t', id, key, value, ';', 'set', '-w', '-t', id, '@orin-' + key, value).catch(() => {});
        }
      }
      const slot = 'after-new-window[6746]';
      const hooks = await tmuxCmd('show-hooks', '-t', SESSION);
      const existing = hooks.split('\n').find(line => line.startsWith(slot + ' '));
      if (existing && !existing.includes('@orin-')) return;
      if (hook.length) await tmuxCmd('set-hook', '-t', SESSION, slot, hook.join(' ; '));
      else if (existing) await tmuxCmd('set-hook', '-u', '-t', SESSION, slot);
    });
  }

  status() { return { tmux: tmuxPath() }; }

  // Starts a tmux client for the session, made in `cwd` when it does not exist yet. `emit` gets { id, data } and
  // { id, exit }. Returns the client id.
  open({ cwd, dark = true, cols = 80, rows = 24 } = {}, emit) {
    const tmux = tmuxPath();
    if (!tmux) throw new Error('tmux is not installed. Install it with Homebrew: brew install tmux');
    const pty = helperReady(require('node-pty'));
    const folder = cwd && fs.existsSync(cwd) ? cwd : os.homedir();
    const socket = process.env.ORIN_TMUX_SOCKET ? ['-L', process.env.ORIN_TMUX_SOCKET] : [];
    const env = terminalEnv();
    const id = crypto.randomUUID();
    // tmux's default status bar is green. Orin's own session gets a monochrome one, only while the user has not set a
    // status style of their own, and never for their other sessions.
    const theme = ['if', '-F', '-t', SESSION, DEFAULT_BAR, `set -t ${SESSION} status-style bg=default,fg=colour244 ; set -t ${SESSION} window-status-current-style fg=default,bold`];
    const term = pty.spawn(tmux, [...socket, '-u', 'new-session', '-A', '-s', SESSION, '-c', folder, ';', ...theme, ';', 'set', '-t', SESSION, 'mouse', 'on'], { name: 'xterm-256color', cols: size(cols, 80), rows: size(rows, 24), cwd: folder, env });
    this.ptys.set(id, term);
    const ready = term.onData(() => { ready.dispose(); this.borders(dark).catch(() => {}); });
    term.onData(data => emit({ id, data }));
    term.onExit(({ exitCode }) => { this.ptys.delete(id); emit({ id, exit: exitCode }); });
    return id;
  }

  async split(direction) {
    if (direction !== 'right' && direction !== 'down') throw new Error('Unknown direction.');
    return this.enqueue(async () => {
      const [win, pane] = (await tmuxCmd('display', '-p', '-t', `${SESSION}:`, '#{window_id} #{pane_id}')).split(' ');
      await tmuxCmd('split-window', '-P', '-F', '#{pane_id}', '-t', pane, direction === 'right' ? '-h' : '-v',
        '-c', '#{pane_current_path}', ';', 'select-layout', '-t', win, '-E');
    });
  }

  equalize() {
    return this.enqueue(() => tmuxCmd('select-layout', '-t', `${SESSION}:`, '-E'));
  }

  layout(id) { return this.enqueue(() => this.applyLayout(id)); }

  async applyLayout(id) {
    if (!Object.hasOwn(TMUX_LAYOUTS, id)) throw new Error('Unknown layout.');
    const [need, name] = TMUX_LAYOUTS[id];
    let [countText, zoomed, target] = (await tmuxCmd('display', '-p', '-t', `${SESSION}:`, '#{window_panes} #{window_zoomed_flag} #{window_id}')).split(' ');
    let n = Number(countText);
    if (id === 'single') {
      if (n > 1 && zoomed === '0') await tmuxCmd('resize-pane', '-Z', '-t', target);
      return { window: 'same' };
    }
    let window = 'same';
    if (n > need) {
      target = await tmuxCmd('new-window', '-P', '-F', '#{window_id}', '-t', `${SESSION}:`, '-c', '#{pane_current_path}');
      n = 1;
      window = 'new';
    }
    while (n < need) {
      await tmuxCmd('split-window', '-d', '-t', target, '-c', '#{pane_current_path}');
      n++;
    }
    if (name === 'main-vertical') await tmuxCmd('set-window-option', '-t', target, 'main-pane-width', '50%');
    if (name === 'main-horizontal') await tmuxCmd('set-window-option', '-t', target, 'main-pane-height', '50%');
    await tmuxCmd('select-layout', '-t', target, name);
    return { window };
  }

  async closePane() {
    await this.enqueue(() => tmuxCmd('kill-pane', '-t', `${SESSION}:`));
  }

  async paneCommand() {
    return tmuxCmd('display', '-p', '-t', `${SESSION}:`, '#{pane_current_command}');
  }

  write(id, data) { if (typeof data === 'string') this.ptys.get(id)?.write(data); }
  resize(id, cols, rows) { try { this.ptys.get(id)?.resize(size(cols, 80), size(rows, 24)); } catch {} }
  // Ends the client only: the tmux session and its programs keep running.
  close(id) { const term = this.ptys.get(id); this.ptys.delete(id); try { term?.kill(); } catch {} }
  closeAll() { for (const id of [...this.ptys.keys()]) this.close(id); }
}

const size = (value, fallback) => (Number.isInteger(value) && value > 0 && value < 1000 ? value : fallback);

module.exports = { Terminal, tmuxPath, SESSION, TMUX_LAYOUTS, DEFAULT_BAR };
