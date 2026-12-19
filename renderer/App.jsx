import { SkillDraft } from './components/SkillReview.jsx';
import { lazy, Suspense, useEffect, useRef, useState } from 'react';
import { FindBar, DetailsQuery } from './components/FindBar.jsx';
import { useStore, getState, setUi, focusPane, toggleFocus, equal } from './store.js';
import { LAYOUTS, gridStyle, dividers, dividerStyle, resize } from './layouts.mjs';
import { EmptyPane } from './components/EmptyPane.jsx';
import { Sidebar } from './components/Sidebar.jsx';
import { ThreadView, Home } from './components/ThreadView.jsx';
import { SidePanel } from './components/SidePanel.jsx';
import { ProjectView } from './components/ProjectView.jsx';
import { Dialog } from './components/Dialog.jsx';
import { Viewer } from './components/Viewer.jsx';

// Settings is opened rarely, so it loads on first use.
const Settings = lazy(() => import('./components/Settings.jsx'));
// The terminal (xterm.js) loads when the Terminal page first opens.
const TerminalView = lazy(() => import('./components/TerminalView.jsx'));
const SkillsPage = lazy(() => import('./components/Skills.jsx'));
const Market = lazy(() => import('./components/Market.jsx').then(m => ({ default: m.Market })));

const MIN_PANE = 340; // px
const MIN_ROW = 220; // px

// Panes arranged in one of 8 grid presets. Dividers resize neighbouring tracks; a double click resets an axis.
function Panes() {
  const panes = useStore(s => s.ui.panes);
  const layout = useStore(s => s.ui.layout);
  const cols = useStore(s => s.ui.cols);
  const rows = useStore(s => s.ui.rows);
  const threadId = useStore(s => s.ui.threadId);
  const focus = useStore(s => s.ui.focus);
  const ref = useRef(null);
  const single = focus || !panes.includes(threadId);
  const activeLayout = single || !LAYOUTS[layout] ? 'single' : layout;
  const spec = LAYOUTS[activeLayout];
  const activePanes = single ? [threadId] : panes;
  const activeCols = cols.length === spec.cols ? cols : equal(spec.cols);
  const activeRows = rows.length === spec.rows ? rows : equal(spec.rows);
  const filled = activePanes.filter(Boolean).length;
  const drag = (d, startEvent) => {
    const isCol = d.axis === 'col';
    const rect = ref.current.getBoundingClientRect();
    const total = isCol ? rect.width : rect.height;
    const startFracs = isCol ? activeCols : activeRows;
    const start = isCol ? startEvent.clientX : startEvent.clientY;
    const min = Math.min((isCol ? MIN_PANE : MIN_ROW) / total, 0.6 / startFracs.length);
    const move = e => {
      const delta = ((isCol ? e.clientX : e.clientY) - start) / total;
      const next = resize(startFracs, d.index, delta, min);
      setUi(isCol ? { cols: next } : { rows: next });
    };
    const cls = isCol ? 'resizing' : 'resizing-rows';
    const up = () => { document.body.classList.remove(cls); window.removeEventListener('mousemove', move); window.removeEventListener('mouseup', up); };
    document.body.classList.add(cls);
    window.addEventListener('mousemove', move);
    window.addEventListener('mouseup', up);
  };
  return (
    <div className="panes" ref={ref} style={gridStyle(activeLayout, activeCols, activeRows)}>
      {activePanes.map((id, i) => (
        <div key={id || `empty-${i}`} className={`pane ${activePanes.length > 1 && id === threadId ? 'active' : ''}`}
          style={{ gridArea: `s${i}` }} onMouseDownCapture={() => id && focusPane(id)}>
          {id ? <ThreadView threadId={id} slots={activePanes.length} filled={filled} index={i} /> : <EmptyPane index={i} />}
        </div>
      ))}
      {dividers(activeLayout).map(d => (
        <div key={`${d.axis}-${d.index}-${d.from}`} className={`pane-divider ${d.axis}`} role="separator"
          aria-orientation={d.axis === 'col' ? 'vertical' : 'horizontal'} aria-label="Resize panes"
          title="Drag to resize. Double-click to make panes equal." style={dividerStyle(d, activeCols, activeRows)}
          onMouseDown={e => { e.preventDefault(); drag(d, e); }}
          onDoubleClick={() => setUi(d.axis === 'col' ? { cols: equal(spec.cols) } : { rows: equal(spec.rows) })} />
      ))}
    </div>
  );
}

export function App() {
  const ready = useStore(s => !!s.app);
  const threadId = useStore(s => s.ui.threadId);
  const projectId = useStore(s => s.ui.projectId);
  const terminal = useStore(s => s.ui.terminal);
  const market = useStore(s => s.ui.market);
  const sidebar = useStore(s => s.ui.sidebar);
  const skillsPage = useStore(s => s.ui.skillsPage);
  const panel = useStore(s => !s.ui.skillsPage && s.ui.panel);
  const settings = useStore(s => s.ui.settings);
  const toast = useStore(s => s.toast);
  const focus = useStore(s => s.ui.focus);
  const [details, setDetails] = useState('');
  const [finding, setFinding] = useState(false);
  // ⌘F, ⌘G, and ⇧⌘G come from the Edit menu as window events; the first ⌘F opens the bar.
  useEffect(() => {
    const on = e => { if (e.detail === 'open') setFinding(true); };
    window.addEventListener('orin-find', on);
    return () => window.removeEventListener('orin-find', on);
  }, []);
  // Escape leaves focus mode unless a dialog, menu, or message edit is open.
  useEffect(() => {
    const key = e => {
      if (e.key !== 'Escape' || !getState().ui.focus || getState().dialog) return;
      if (document.activeElement?.closest('.edit-box, .menu, .dialog, .viewer, .settings, .rewind-menu, .find-bar')) return;
      toggleFocus(false);
    };
    document.addEventListener('keydown', key);
    return () => document.removeEventListener('keydown', key);
  }, []);
  if (!ready) return <div className="boot" />;
  return (
    <div className={`app ${sidebar && !focus ? '' : 'no-sidebar'} ${panel && !focus ? 'with-panel' : ''} ${focus && threadId ? 'focus' : ''}`}>
      {sidebar && !focus ? <Sidebar /> : null}
      <DetailsQuery.Provider value={details}><main className="main">{skillsPage ? <Suspense fallback={null}><SkillsPage /></Suspense> : market ? <Suspense fallback={null}><Market /></Suspense> : terminal ? <Suspense fallback={null}><TerminalView /></Suspense> : threadId ? <Panes /> : projectId ? <ProjectView key={projectId} projectId={projectId} /> : <Home />}</main></DetailsQuery.Provider>
      {panel && !focus ? <SidePanel /> : null}
      {settings ? <Suspense fallback={null}><Settings /></Suspense> : null}
      <SkillDraft />
      <Viewer />
      <Dialog />
      {finding ? <FindBar onDetails={setDetails} onClose={() => setFinding(false)} /> : null}
      {toast ? <div className="toast" role="status">{toast}</div> : null}
    </div>
  );
}
