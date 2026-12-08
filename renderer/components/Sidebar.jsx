import { memo, useEffect, useMemo, useRef, useState } from 'react';
import { Menu, MenuItem, MenuSeparator } from './Menu.jsx';
import { Plus, Settings as SettingsIcon, PanelLeftClose, FolderOpen, X, MessageSquare, Code2, MoreHorizontal, Pencil, Columns2, Pin, PinOff, FolderInput, Trash2, ChevronLeft, Check, SquareTerminal, Search, ChartNoAxesCombined, FileDown, FileText } from 'lucide-react';
import { useStore, setUi, openThread, openSearchResult, openInSplit, newThread, deleteThread, exportThread, call, guard, askText, askConfirm, switchView, openProject, openTerminal, openMarket } from '../store.js';

const LIMIT = 8;
const ago = at => {
  const minutes = Math.round((Date.now() - at) / 60000);
  if (minutes < 1) return 'now';
  if (minutes < 60) return `${minutes}m`;
  if (minutes < 1440) return `${Math.round(minutes / 60)}h`;
  return `${Math.round(minutes / 1440)}d`;
};

// Rename, open in a split pane, pin, move to another chat list, project, or folder, and delete.
function ThreadMenu({ thread, anchor, trigger, onClose }) {
  const [moving, setMoving] = useState(false);
  const workspaces = useStore(s => s.app.workspaces);
  const code = workspaces.find(w => w.id === thread.workspaceId)?.kind === 'code';
  const targets = workspaces.filter(w => (w.kind === 'code') === code);
  const act = fn => guard(async () => { onClose(); await fn(); });
  return (
    <Menu anchor={anchor} trigger={trigger} onClose={onClose} label={`Options for ${thread.title}`}>
      {moving ? <>
        <MenuItem icon={ChevronLeft} onClick={() => setMoving(false)}>Back</MenuItem>
        <MenuSeparator />
        {targets.map(w => (
          <MenuItem key={w.id} icon={w.id === thread.workspaceId ? Check : null} disabled={w.id === thread.workspaceId}
            onClick={act(() => call('thread:move', thread.id, w.id))}>{w.name}</MenuItem>
        ))}
      </> : <>
        <MenuItem icon={Pencil} onClick={act(async () => { const title = await askText('Conversation name', thread.title); if (title !== null) await call('thread:rename', thread.id, title); })}>Rename</MenuItem>
        <MenuItem icon={Columns2} onClick={act(() => openInSplit(thread.id))}>Open in split pane</MenuItem>
        <MenuItem icon={thread.pinned ? PinOff : Pin} onClick={act(() => call('thread:pin', thread.id, !thread.pinned))}>{thread.pinned ? 'Unpin' : 'Pin to top'}</MenuItem>
        <MenuItem icon={FolderInput} disabled={targets.length < 2} onClick={() => setMoving(true)}>{code ? 'Move to workspace' : 'Move to project'}</MenuItem>
        <MenuItem icon={FileDown} onClick={act(() => exportThread(thread, 'json'))}>Export as JSON</MenuItem>
        <MenuItem icon={FileText} onClick={act(() => exportThread(thread, 'markdown'))}>Export as Markdown</MenuItem>
        <MenuSeparator />
        <MenuItem icon={Trash2} danger onClick={act(() => deleteThread(thread))}>Delete</MenuItem>
      </>}
    </Menu>
  );
}

// Manual order: a dragged or moved list gets ranks, so its threads keep their places when they get new messages.
// Threads without a rank (new ones) sort by their last activity and so appear on top.
const sortKey = t => t.rank ?? t.updatedAt;
const reorder = guard((ids, id, target) => {
  const next = ids.filter(x => x !== id);
  next.splice(Math.max(0, Math.min(next.length, target)), 0, id);
  return call('thread:reorder', next);
});
let dragging = null; // { id, ids } of the row being dragged; a drop works only inside the same list

const ThreadRow = memo(function ThreadRow({ thread, active, running, waiting, ids, noDrag, note, hit, query }) {
  const [anchor, setAnchor] = useState(null);
  const more = useRef(null);
  const [drop, setDrop] = useState(null); // 'before' | 'after'
  const open = guard(() => hit ? openSearchResult(thread.id, hit.messageId, query) : openThread(thread.id));
  const index = ids ? ids.indexOf(thread.id) : -1;
  const sameList = () => !!ids && dragging && dragging.id !== thread.id && dragging.ids === ids;
  return (
    <div className={`thread-row ${active ? 'active' : ''} ${anchor ? 'menu-open' : ''} ${drop ? `drop-${drop}` : ''} ${hit ? 'search-hit' : ''}`} role="button" tabIndex={0} title={thread.title}
      aria-keyshortcuts={noDrag ? undefined : 'Alt+ArrowUp Alt+ArrowDown'} draggable={!noDrag}
      onDragStart={e => { dragging = { id: thread.id, ids }; e.dataTransfer.effectAllowed = 'move'; e.currentTarget.classList.add('dragging'); }}
      onDragEnd={e => { dragging = null; e.currentTarget.classList.remove('dragging'); }}
      onDragOver={e => { if (noDrag || !sameList()) return; e.preventDefault(); const r = e.currentTarget.getBoundingClientRect(); setDrop(e.clientY < r.top + r.height / 2 ? 'before' : 'after'); }}
      onDragLeave={() => setDrop(null)}
      onDrop={e => { if (noDrag || !sameList()) return; e.preventDefault(); const from = ids.indexOf(dragging.id); const to = index + (drop === 'after' ? 1 : 0) - (from < index ? 1 : 0); setDrop(null); reorder(ids, dragging.id, to); }}
      onClick={open} onKeyDown={e => {
        if (e.key === 'Enter' && e.target === e.currentTarget) open();
        if (!noDrag && e.altKey && (e.key === 'ArrowUp' || e.key === 'ArrowDown') && e.target === e.currentTarget) { e.preventDefault(); reorder(ids, thread.id, index + (e.key === 'ArrowUp' ? -1 : 1)); }
      }}>
      {thread.pinned ? <Pin size={11} className="thread-pin" /> : null}
      <span className="thread-title">{thread.title}{note ? <span className="thread-note">{note}</span> : null}{hit?.snippet ? <span className="thread-snippet">{hit.snippet}</span> : null}</span>
      {running ? <span className="dot-live" aria-label="Running" /> : waiting ? <span className="dot-wait" title="Waiting for background work" aria-label="Waiting for background work" /> : <span className="thread-time">{ago(thread.updatedAt)}</span>}
      <button ref={more} className="thread-more" aria-label={`Options for ${thread.title}`} onClick={e => {
        e.stopPropagation();
        // A hidden button (opened from the keyboard or a script) has no size, so the row gives the position.
        const rect = e.currentTarget.getBoundingClientRect();
        setAnchor(anchor ? null : rect.width ? rect : e.currentTarget.closest('.thread-row').getBoundingClientRect());
      }}><MoreHorizontal size={15} /></button>
      {anchor ? <span onClick={e => e.stopPropagation()}><ThreadMenu thread={thread} anchor={anchor} trigger={more.current} onClose={() => setAnchor(null)} /></span> : null}
    </div>
  );
});

function Workspace({ workspace, threads }) {
  const project = workspace.kind === 'project';
  const [all, setAll] = useState(false);
  const activeId = useStore(s => s.ui.threadId);
  const panes = useStore(s => s.ui.panes);
  const running = useStore(s => s.app.running);
  const tasks = useStore(s => s.tasks);
  const shown = all ? threads : threads.slice(0, LIMIT);
  const ids = useMemo(() => threads.map(t => t.id), [threads.map(t => t.id).join()]);
  const remove = guard(async () => { if (await askConfirm({ title: `Remove “${workspace.name}”?`, message: `Its ${threads.length} conversations are removed from Orin. The files on disk stay.`, confirmLabel: 'Remove', danger: true })) await call('workspace:remove', workspace.id); });
  return (
    <section className="ws">
      <div className="ws-head">
        {project
          ? <button className="ws-name link" title="Open project" onClick={() => openProject(workspace.id)}>{workspace.name}</button>
          : <span className="ws-name" title={workspace.path}>{workspace.name}</span>}
        <span className="ws-actions">
          {workspace.kind === 'code' ? <button className="icon-btn sm" title="Show in Finder" onClick={guard(() => call('workspace:open', workspace.id))}><FolderOpen size={13} /></button> : null}
          {workspace.kind === 'code' ? <button className="icon-btn sm" title="Remove workspace" onClick={remove}><X size={13} /></button> : null}
          <button className="icon-btn sm" title={workspace.kind === 'code' ? 'New conversation here' : 'New chat here'} onClick={guard(() => newThread(workspace.id))}><Plus size={14} /></button>
        </span>
      </div>
      {shown.map(t => <ThreadRow key={t.id} thread={t} ids={ids} active={t.id === activeId || panes.includes(t.id)} running={running.includes(t.id)} waiting={!!tasks[t.id]} />)}
      {threads.length > LIMIT ? <button className="ws-more" onClick={() => setAll(!all)}>{all ? 'Show less' : `Show ${threads.length - LIMIT} more`}</button> : null}
      {!threads.length ? <div className="ws-empty">No conversations yet</div> : null}
    </section>
  );
}

function Pinned({ threads }) {
  const ids = useMemo(() => threads.map(t => t.id), [threads.map(t => t.id).join()]);
  const activeId = useStore(s => s.ui.threadId);
  const panes = useStore(s => s.ui.panes);
  const running = useStore(s => s.app.running);
  const tasks = useStore(s => s.tasks);
  return (
    <section className="ws">
      <div className="ws-head"><span className="ws-name">Pinned</span></div>
      {threads.map(t => <ThreadRow key={t.id} thread={t} ids={ids} active={t.id === activeId || panes.includes(t.id)} running={running.includes(t.id)} waiting={!!tasks[t.id]} />)}
    </section>
  );
}

// Search across every conversation (Chat and Code): titles match at once, message text after a short pause.
function SearchResults({ query, threads, workspaces }) {
  const [inText, setInText] = useState([]);
  const activeId = useStore(s => s.ui.threadId);
  const panes = useStore(s => s.ui.panes);
  const running = useStore(s => s.app.running);
  const tasks = useStore(s => s.tasks);
  useEffect(() => {
    let live = true;
    setInText([]);
    const timer = setTimeout(() => call('threads:search', query).then(hits => { if (live) setInText(hits); }, () => {}), 200);
    return () => { live = false; clearTimeout(timer); };
  }, [query]);
  const q = query.trim().toLowerCase();
  const found = new Map(inText.map(hit => [hit.id, hit]));
  const results = threads.filter(t => t.title.toLowerCase().includes(q) || found.has(t.id));
  const where = t => workspaces.find(w => w.id === t.workspaceId)?.name || '';
  return (
    <section className="ws">
      <div className="ws-head"><span className="ws-name">{results.length ? `${results.length} ${results.length === 1 ? 'result' : 'results'}` : 'No results'}</span></div>
      {results.map(t => <ThreadRow key={t.id} thread={t} noDrag note={where(t)} hit={found.get(t.id)} query={query} active={t.id === activeId || panes.includes(t.id)} running={running.includes(t.id)} waiting={!!tasks[t.id]} />)}
    </section>
  );
}

// Chat holds the general Chats list and projects; Code holds the folders the user added.
const inView = (workspace, view) => (view === 'chat') === (workspace.kind !== 'code');

export function Sidebar() {
  const update = useStore(s => s.app.desktop?.update);
  const workspaces = useStore(s => s.app.workspaces);
  const threads = useStore(s => s.app.threads);
  const view = useStore(s => s.ui.view);
  const sorted = threads.toSorted((a, b) => sortKey(b) - sortKey(a));
  // Engineer conversations of a planner run open from the run panel; the lists show only their planner conversation. Search still finds them.
  const listed = sorted.filter(t => t.task == null);
  const shown = workspaces.filter(w => inView(w, view)).toSorted((a, b) => (a.kind === 'chats') - (b.kind === 'chats'));
  const chats = workspaces.find(w => w.kind === 'chats');
  const terminal = useStore(s => s.ui.terminal);
  const market = useStore(s => s.ui.market);
  const pinned = listed.filter(t => t.pinned && shown.some(w => w.id === t.workspaceId));
  const newProject = guard(async () => { const name = await askText('Project name'); if (name === null) return; const p = await call('project:create', name); openProject(p.id); });
  const newWorkspace = guard(async () => { const w = await call('workspace:choose'); if (w) setUi({ workspaceId: w.id }); });
  const [query, setQuery] = useState('');
  return (
    <aside className="sidebar">
      <div className="sidebar-top drag">
        <button className="icon-btn no-drag" title="Hide sidebar (⌘\)" onClick={() => setUi({ sidebar: false })}><PanelLeftClose size={16} /></button>
      </div>
      <div className="segmented view-switch" role="tablist">
        <button role="tab" aria-selected={view === 'chat'} className={view === 'chat' ? 'on' : ''} onClick={() => switchView('chat')}><MessageSquare size={14} /> Chat</button>
        <button role="tab" aria-selected={view === 'code'} className={view === 'code' ? 'on' : ''} onClick={() => switchView('code')}><Code2 size={14} /> Code</button>
      </div>
      {view === 'chat' ? <>
        <button className="new-chat" onClick={guard(() => newThread(chats?.id))}><Plus size={15} /> New chat <kbd>⌘N</kbd></button>
        <button className="side-action" onClick={newProject}><Plus size={15} /> New Project</button>
      </> : <>
        <button className="new-chat" onClick={guard(() => newThread())}><Plus size={15} /> New conversation <kbd>⌘N</kbd></button>
        <button className="side-action" onClick={newWorkspace}><Plus size={15} /> New Workspace</button>
      </>}
      <label className="side-search">
        <Search size={14} />
        <input value={query} placeholder="Search conversations" aria-label="Search conversations" spellCheck={false}
          onChange={e => setQuery(e.target.value)} onKeyDown={e => { if (e.key === 'Escape') { e.stopPropagation(); setQuery(''); (document.querySelector('.pane.active .composer textarea') || document.querySelector('.composer textarea') || document.querySelector('.new-chat'))?.focus(); } }} />
        {query ? <button className="icon-btn sm" title="Clear" aria-label="Clear search" onClick={() => setQuery('')}><X size={12} /></button> : null}
      </label>
      <nav className="ws-list">
        {query.trim() ? <SearchResults query={query} threads={sorted} workspaces={workspaces} /> : <>
          {pinned.length ? <Pinned threads={pinned} /> : null}
          {shown.map(w => <Workspace key={w.id} workspace={w} threads={listed.filter(t => t.workspaceId === w.id && !t.pinned)} />)}
          {view === 'code' && !shown.length ? <div className="ws-empty">Add a folder with New Workspace.</div> : null}
        </>}
      </nav>
      <div className="sidebar-foot">
        <button className={`foot-btn ${market ? 'on' : ''}`} aria-current={market ? 'page' : undefined} onClick={openMarket}><ChartNoAxesCombined size={15} /> Market</button>
        <button className={`foot-btn ${terminal ? 'on' : ''}`} aria-current={terminal ? 'page' : undefined} onClick={openTerminal}>
          <SquareTerminal size={15} /> Terminal
        </button>
        <button className="foot-btn" onClick={() => setUi({ settings: 'models' })}>
          <SettingsIcon size={15} /> Settings
        </button>
        {update?.newer ? <button className="foot-btn update" onClick={() => setUi({ settings: 'general' })}>Orin {update.latest} is available</button> : null}
      </div>
    </aside>
  );
}
