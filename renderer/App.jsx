import { agentWorkspace } from './agents-nav.mjs';
import { panelSize } from './artifact-state.mjs';
import { SkillDraft } from './components/SkillReview.jsx';
import { Component, lazy, Suspense, useEffect, useMemo, useRef, useState } from 'react';
import { FindBar, DetailsQuery } from './components/FindBar.jsx';
import { useStore, getState, setUi, focusPane, toggleFocus, equal } from './store.js';
import { LAYOUTS, gridStyle, dividers, dividerStyle, resize } from './layouts.mjs';
import { EmptyPane } from './components/EmptyPane.jsx';
import { Sidebar } from './components/Sidebar.jsx';
import { useAutomation } from './components/useAutomation.js';
import { ThreadView, Home } from './components/ThreadView.jsx';
import { SidePanel } from './components/SidePanel.jsx';
import { ProjectView } from './components/ProjectView.jsx';
import { Dialog } from './components/Dialog.jsx';
import { Ship } from './components/Ship.jsx';
import { Viewer } from './components/Viewer.jsx';
import { Announcer } from './components/Announcer.jsx';

// Settings is opened rarely, so it loads on first use.
const Settings = lazy(() => import('./components/Settings.jsx'));
// The terminal (xterm.js) loads when the Terminal page first opens.
const TerminalView = lazy(() => import('./components/TerminalView.jsx'));
const SkillsPage = lazy(() => import('./components/Skills.jsx'));
const AgentsPage = lazy(() => import('./components/AgentsPage.jsx'));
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
  const dragging = useRef(null);
  const stop = () => {
    if (!dragging.current) return;
    dragging.current = null;
    document.body.classList.remove('resizing', 'resizing-rows');
  };
  useEffect(() => {
    window.addEventListener('blur', stop);
    return () => { stop(); window.removeEventListener('blur', stop); };
  }, [activeLayout]);
  const adjust = (d, start, pixels) => {
    const col = d.axis === 'col';
    const size = col ? ref.current.offsetWidth : ref.current.offsetHeight;
    if (!size) return;
    const next = resize(start, d.index, pixels / size, (col ? MIN_PANE : MIN_ROW) / size);
    setUi(col ? { cols: next } : { rows: next });
  };
  const handles = dividers(activeLayout);
  const startDrag = e => {
    if (e.button !== 0 || dragging.current) return;
    e.preventDefault();
    const hits = document.elementsFromPoint(e.clientX, e.clientY)
      .filter(el => el.classList.contains('pane-divider') && el.parentElement === ref.current);
    const distance = el => {
      const r = el.getBoundingClientRect();
      return Math.abs(el.dataset.axis === 'col' ? e.clientX - r.left - 3.5 : e.clientY - r.top - 3.5);
    };
    const handle = hits.sort((a,b) => distance(a) - distance(b))[0] || e.currentTarget;
    const d = handles[handle.dataset.handle];
    const col = d.axis === 'col';
    e.currentTarget.setPointerCapture(e.pointerId);
    dragging.current = { d, pointer: e.pointerId, start: col ? activeCols : activeRows, origin: col ? e.clientX : e.clientY };
    document.body.classList.add(col ? 'resizing' : 'resizing-rows');
  };
  const move = e => {
    const drag = dragging.current;
    if (drag?.pointer !== e.pointerId) return;
    adjust(drag.d, drag.start, (drag.d.axis === 'col' ? e.clientX : e.clientY) - drag.origin);
  };
  return (
    <div className="pane-scroll">
    <div className="panes" ref={ref} style={{ ...gridStyle(activeLayout, activeCols, activeRows),
      minWidth: spec.cols > 1 ? MIN_PANE / Math.min(...activeCols) : 0,
      minHeight: spec.rows > 1 ? MIN_ROW / Math.min(...activeRows) : 0 }}>
      {activePanes.map((id, i) => (
        <div key={id || `empty-${i}`} className={`pane ${activePanes.length > 1 && id === threadId ? 'active' : ''}`}
          data-top={spec.areas[0].includes(i)} style={{ gridArea: `s${i}` }} onMouseDownCapture={() => id && focusPane(id)}>
          {id ? <ThreadView threadId={id} slots={activePanes.length} filled={filled} index={i} /> : <EmptyPane index={i} />}
        </div>
      ))}
      {handles.map((d, i) => (
        <div key={`${d.axis}-${d.index}-${d.from}`} className="pane-divider" data-axis={d.axis} data-handle={i} tabIndex={0} role="separator"
          aria-orientation={d.axis === 'col' ? 'vertical' : 'horizontal'} aria-label="Resize panes" aria-valuemin={0} aria-valuemax={100}
          title="Drag to resize. Double-click to make panes equal." style={dividerStyle(d, activeCols, activeRows)}
          aria-valuenow={Math.round(100 * (d.axis === 'col' ? activeCols : activeRows).slice(0, d.index + 1).reduce((a,b) => a+b, 0))}
          onPointerDown={startDrag} onPointerMove={move} onPointerUp={stop} onPointerCancel={stop} onLostPointerCapture={stop}
          onKeyDown={e => {
            const col = d.axis === 'col';
            const keys = col ? ['ArrowLeft', 'ArrowRight'] : ['ArrowUp', 'ArrowDown'];
            if (!keys.includes(e.key)) return;
            e.preventDefault();
            adjust(d, col ? activeCols : activeRows, e.key === keys[0] ? -12 : 12);
          }}
          onDoubleClick={() => setUi(d.axis === 'col' ? { cols: equal(spec.cols) } : { rows: equal(spec.rows) })} />
      ))}
    </div>
    </div>
  );
}

// Capture the reading position before the grid changes width. Restore it only
// if the reader stayed put, so closing never undoes navigation in the chat.
class PanelReturn extends Component {
  getSnapshotBeforeUpdate(prev) {
    if (prev.open || !this.props.open) return null;
    const panel = document.querySelector('.panel-body');
    const rows = [...document.querySelectorAll('.pane .scroller')].map(el => ({
      el, top: el.scrollTop, bottom: el.scrollHeight - el.clientHeight - el.scrollTop < 8
    }));
    return { focus: document.activeElement, panelTop: panel?.scrollTop, rows };
  }
  componentDidUpdate(prev, _, snapshot) {
    if (snapshot) {
      this.saved = snapshot;
      this.moved = false;
    }
    if (!prev.open || this.props.open || !this.saved) return;
    const { focus, panelTop, rows } = this.saved;
    this.saved = null;
    if (prev.threadId !== this.props.threadId) return;
    const panel = document.querySelector('.panel-body');
    if (panel && panelTop != null) panel.scrollTop = panelTop;
    if (focus?.isConnected && document.activeElement === document.body) focus.focus({ preventScroll: true });
    if (!this.moved && !this.props.jumping) for (const { el, top, bottom } of rows) {
      if (el.isConnected) el.scrollTop = bottom ? el.scrollHeight : top;
    }
  }
  render() { return this.props.children; }
}

export function App() {
  const ready = useStore(s => !!s.app);
  const threadId = useStore(s => s.ui.threadId);
  const projectId = useStore(s => s.ui.projectId);
  const terminal = useStore(s => s.ui.terminal);
  const market = useStore(s => s.ui.market);
  const sidebar = useStore(s => s.ui.sidebar);
  const skillsPage = useStore(s => s.ui.skillsPage);
  const part = useStore(s => s.ui.agentsPage);
  const agentsReset = useStore(s => s.ui.agentsReset);
  const chosen = useStore(s => s.ui.agentsPick);
  const official = useStore(s => s.app?.access?.edition === 'official');
  const workspaces = useStore(s => s.app?.workspaces);
  const conversationNav = useRef({ query: '', scroll: 0 });
  const [workspaceFilter, setAgentsWorkspace] = useState('');
  const automation = useAutomation(!!part);
  const agent = automation.state?.agents.find(a => a.id === chosen) || null;
  const pick = agent || chosen === 'new' || (official && chosen === 'overseer') ? chosen : 'all';
  const tab = agent || !['profile', 'memory'].includes(part) ? part : 'runs';
  const workspace = workspaces?.some(w => w.id === workspaceFilter) ? workspaceFilter : '';
  const scope = useMemo(() => automation.state && agentWorkspace(automation.state, workspace), [automation.state, workspace]);
  const agentsPage = part ? { automation, agent, pick, tab, official, workspace, scope, setAgentsWorkspace } : null;
  const panel = useStore(s => !s.ui.skillsPage && !s.ui.agentsPage && (s.ui.panel !== 'artifacts' || s.ui.artifact?.threadId === s.ui.threadId) && s.ui.panel);
  const settings = useStore(s => s.ui.settings);
  const toast = useStore(s => s.toast);
  const focus = useStore(s => s.ui.focus);
  const restore = useRef(null);
  const jumping = useStore(s => !!s.ui.searchTarget);
  const [width, setWidth] = useState(window.innerWidth);
  const preferred = useStore(s => s.ui.artifactWidth);
  const columns = useStore(s => s.ui.cols.length);
  const size = panelSize(width, sidebar, columns, preferred);
  const artifacts = panel === 'artifacts' && !focus;
  const drawer = artifacts && size.drawer;
  useEffect(() => {
    const resize = () => setWidth(window.innerWidth);
    window.addEventListener('resize', resize);
    return () => window.removeEventListener('resize', resize);
  }, []);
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
      if (document.activeElement?.closest('.edit-box, .menu, .dialog, .viewer, .settings, .rewind-menu, .picker-pop, .find-bar')) return;
      toggleFocus(false);
    };
    document.addEventListener('keydown', key);
    return () => document.removeEventListener('keydown', key);
  }, []);
  if (!ready) return <div className="boot" />;
  return (
    <PanelReturn ref={restore} open={artifacts} threadId={threadId} jumping={jumping}>
    <div style={artifacts ? { '--artifact-width': size.width + 'px' } : undefined} className={`app ${artifacts ? drawer ? 'artifact-drawer' : 'artifact-split' : ''} ${sidebar && !focus ? '' : 'no-sidebar'} ${panel && !focus && !drawer ? 'with-panel' : ''} ${focus && threadId ? 'focus' : ''}`}>
      {sidebar && !focus ? <Sidebar agentsPage={agentsPage} conversationNav={conversationNav} /> : null}
      <DetailsQuery.Provider value={details}><main className="main" inert={drawer} onWheelCapture={() => { if (restore.current) restore.current.moved = true; }}
        onPointerDownCapture={() => { if (artifacts && restore.current) restore.current.moved = true; }}>{skillsPage ? <Suspense fallback={null}><SkillsPage /></Suspense> : agentsPage ? <Suspense fallback={null}><AgentsPage key={agentsReset} {...agentsPage} sidebarVisible={sidebar && !focus} /></Suspense> : market ? <Suspense fallback={null}><Market /></Suspense> : terminal ? <Suspense fallback={null}><TerminalView /></Suspense> : threadId ? <Panes /> : projectId ? <ProjectView key={projectId} projectId={projectId} /> : <Home />}</main></DetailsQuery.Provider>
      {panel && !focus ? <SidePanel size={size} /> : null}
      {settings ? <Suspense fallback={null}><Settings /></Suspense> : null}
      <SkillDraft />
      <Viewer />
      <Ship /><Dialog />
      {finding ? <FindBar onDetails={setDetails} onClose={() => setFinding(false)} /> : null}
      <div className="toast-region" role="status">{toast ? <div className="toast">{toast}</div> : null}</div>
      <Announcer />
    </div>
    </PanelReturn>
  );
}
