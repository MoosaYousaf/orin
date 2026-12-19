import { SkillDraft } from './components/SkillReview.jsx';
import { lazy, Suspense, useEffect, useRef, useState, Fragment } from 'react';
import { FindBar, DetailsQuery } from './components/FindBar.jsx';
import { useStore, getState, setUi, focusPane, toggleFocus, equal } from './store.js';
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

// Threads side by side. Each divider resizes its two neighbours; a double click makes all panes equal.
function Panes() {
  const panes = useStore(s => s.ui.panes);
  const sizes = useStore(s => s.ui.sizes);
  const threadId = useStore(s => s.ui.threadId);
  const focus = useStore(s => s.ui.focus);
  const ref = useRef(null);
  const list = focus || !panes.includes(threadId) ? [threadId] : panes;
  const fractions = list.length === sizes.length ? sizes : equal(list.length);
  const drag = (i, start) => {
    const total = ref.current.getBoundingClientRect().width;
    const min = Math.min(MIN_PANE / total, 0.6 / list.length);
    const pair = fractions[i] + fractions[i + 1];
    const move = e => {
      const left = Math.min(pair - min, Math.max(min, fractions[i] + (e.clientX - start) / total));
      setUi({ sizes: fractions.map((f, j) => (j === i ? left : j === i + 1 ? pair - left : f)) });
    };
    const up = () => { document.body.classList.remove('resizing'); window.removeEventListener('mousemove', move); window.removeEventListener('mouseup', up); };
    document.body.classList.add('resizing');
    window.addEventListener('mousemove', move);
    window.addEventListener('mouseup', up);
  };
  return (
    <div className="panes" ref={ref}>
      {list.map((id, i) => (
        <Fragment key={id}>
          {i ? <div className="pane-divider" role="separator" aria-orientation="vertical" aria-label="Resize panes" title="Drag to resize. Double-click to make panes equal."
            onMouseDown={e => { e.preventDefault(); drag(i - 1, e.clientX); }} onDoubleClick={() => setUi({ sizes: equal(list.length) })} /> : null}
          <div className={`pane ${list.length > 1 && id === threadId ? 'active' : ''}`} style={{ flex: `${fractions[i]} 1 0` }} onMouseDownCapture={() => focusPane(id)}>
            <ThreadView threadId={id} panes={list.length} index={i} />
          </div>
        </Fragment>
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
