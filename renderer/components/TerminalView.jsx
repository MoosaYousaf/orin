import { useEffect, useRef, useState } from 'react';
import { Terminal } from '@xterm/xterm';
import { FitAddon } from '@xterm/addon-fit';
import '@xterm/xterm/css/xterm.css';
import { Columns2, PanelLeftOpen, RotateCcw, Rows2, X } from 'lucide-react';
import { useStore, getState, setUi, call, guard, toast, askConfirm } from '../store.js';
import { LayoutPicker } from './LayoutPicker.jsx';

// The Terminal page: a tmux client that main runs in a pseudo terminal (electron/terminal.js). Leaving the page
// detaches; the tmux session and its programs keep running, and the page attaches to them again.
const darkScheme = window.matchMedia('(prefers-color-scheme: dark)');
const SHELLS = new Set(['zsh', 'bash', 'fish', 'sh']);
const theme = () => {
  const css = getComputedStyle(document.documentElement);
  const v = name => css.getPropertyValue(name).trim();
  return { background: v('--bg'), foreground: v('--text'), cursor: v('--accent'), cursorAccent: v('--bg'),
    selectionBackground: darkScheme.matches ? 'rgba(245, 246, 247, .28)' : 'rgba(15, 20, 25, .18)' };
};
const message = error => String(error?.message || error).replace(/^Error invoking remote method '[^']+': (Error: )?/, '');

export default function TerminalView() {
  const sidebar = useStore(s => s.ui.sidebar);
  const box = useRef(null);
  const termRef = useRef(null);
  const [error, setError] = useState('');
  const [ended, setEnded] = useState(false);
  const [attempt, setAttempt] = useState(0);
  const [chosen, setChosen] = useState(null);
  // VoiceOver reads the terminal through a text copy that xterm makes only when it is needed.
  const reader = useStore(s => !!s.app.desktop?.screenReader);
  useEffect(() => { if (termRef.current) termRef.current.options.screenReaderMode = reader; }, [reader]);

  const split = guard(async direction => {
    try { await call('terminal:split', direction); setChosen(null); }
    finally { termRef.current?.focus(); }
  });
  const applyLayout = guard(async id => {
    try {
      const result = await call('terminal:layout', id);
      setChosen(id);
      if (result?.window === 'new') toast('This window has more panes than the layout. tmux opened it in a new window.');
    } finally { termRef.current?.focus(); }
  });
  const closeActive = guard(async () => {
    try {
      const command = await call('terminal:pane-command');
      if (command && !SHELLS.has(command)) {
        const ok = await askConfirm({
          title: 'Close the active pane?',
          message: `${command} runs in it. tmux stops it.`,
          confirmLabel: 'Close pane',
          danger: true
        });
        if (!ok) return;
      }
      await call('terminal:close-pane'); setChosen(null);
    } finally { termRef.current?.focus(); }
  });

  useEffect(() => {
    const on = e => {
      if (e.detail === 'split-right') split('right');
      if (e.detail === 'split-down') split('down');
    };
    window.addEventListener('orin-terminal', on);
    return () => window.removeEventListener('orin-terminal', on);
  }, []);

  useEffect(() => {
    setError(''); setEnded(false);
    const css = getComputedStyle(document.documentElement);
    const term = new Terminal({ fontFamily: css.getPropertyValue('--mono').trim(), fontSize: 13, lineHeight: 1.2, theme: theme(), cursorBlink: true, macOptionIsMeta: true, macOptionClickForcesSelection: true, scrollback: 5000, minimumContrastRatio: 4.5, screenReaderMode: !!getState().app.desktop?.screenReader });
    termRef.current = term;
    // Tab belongs to the shell. Control+Tab goes to the View menu, which moves the focus out of the terminal.
    term.attachCustomKeyEventHandler(e => !(e.key === 'Tab' && e.ctrlKey));
    const fit = new FitAddon();
    term.loadAddon(fit);
    term.open(box.current);
    fit.fit();
    let id = null, live = true;
    const early = []; // output that arrives before the client id
    const show = m => { if (m.data) term.write(m.data); if ('exit' in m) setEnded(true); };
    const off = window.orin.on('terminal', m => { if (id === null) early.push(m); else if (m.id === id) show(m); });
    // The workspace of the Code tab gives the folder of a new session; an existing session keeps its own.
    const { view, workspaceId } = getState().ui;
    call('terminal:open', { workspaceId: view === 'code' ? workspaceId : null, cols: term.cols, rows: term.rows }).then(client => {
      if (!live) { call('terminal:close', client).catch(() => {}); return; }
      id = client;
      early.filter(m => m.id === id).forEach(show);
      term.focus();
    }, e => live && setError(message(e)));
    const input = term.onData(data => { if (id) call('terminal:write', id, data).catch(() => {}); });
    const resized = term.onResize(({ cols, rows }) => { if (id) call('terminal:resize', id, cols, rows).catch(() => {}); });
    const observer = new ResizeObserver(() => { try { fit.fit(); } catch {} });
    observer.observe(box.current);
    document.fonts?.ready.then(() => { if (live) try { fit.fit(); } catch {} }).catch(() => {});
    const recolor = () => { term.options.theme = theme(); };
    darkScheme.addEventListener('change', recolor);
    return () => {
      live = false;
      termRef.current = null;
      darkScheme.removeEventListener('change', recolor);
      observer.disconnect(); input.dispose(); resized.dispose(); off();
      if (id) call('terminal:close', id).catch(() => {});
      term.dispose();
    };
  }, [attempt]);
  return (
    <div className="thread">
      <header className="topbar drag">
        {!sidebar ? <button className="icon-btn no-drag" title="Show sidebar (⌘\)" onClick={() => setUi({ sidebar: true })}><PanelLeftOpen size={16} /></button> : null}
        <div className="crumbs no-drag"><span className="crumb-ws">Terminal</span><span className="crumb-sep">/</span><span className="crumb-title">tmux</span></div>
        <div className="top-actions no-drag">
          <button className="icon-btn no-drag" aria-label="Split right (⌘D)" title="Split right (⌘D)" onClick={() => split('right')}><Columns2 size={15} /></button>
          <button className="icon-btn no-drag" aria-label="Split down (⇧⌘D)" title="Split down (⇧⌘D)" onClick={() => split('down')}><Rows2 size={15} /></button>
          <button className="icon-btn no-drag" aria-label="Equalize panes" title="Equalize panes" onClick={guard(async () => {
            try { await call('terminal:equalize'); setChosen(null); } finally { termRef.current?.focus(); }
          })}><svg width="16" height="16" viewBox="0 0 16 16" fill="none" stroke="currentColor"><path d="M2 2v12M8 2v12M14 2v12M4 8h2m4 0h2" /></svg></button>
          <LayoutPicker value={chosen} onChange={applyLayout} label="tmux layout" />
          <button className="icon-btn no-drag" aria-label="Close pane" title="Close pane" onClick={closeActive}><X size={15} /></button>
        </div>
      </header>
      <div className="terminal-wrap"><div className="terminal-box" onPointerMove={e => { if (chosen && e.buttons === 1) setChosen(null); }} ref={box} title="Option-drag selects text" /></div>
      {error || ended ? (
        <div className="terminal-note" role="status">
          <span>{error || 'tmux closed. The session ended or you detached from it.'}</span>
          {ended ? <button className="btn" onClick={() => setAttempt(attempt + 1)}><RotateCcw size={14} /> Open tmux again</button> : null}
        </div>
      ) : null}
    </div>
  );
}
