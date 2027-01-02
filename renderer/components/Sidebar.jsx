import { AgentsNav } from './AgentsNav.jsx';
import { saveAsSkill } from './SkillReview.jsx';
import { createContext, memo, useCallback, useContext, useEffect, useMemo, useRef, useState } from 'react';
import { flushSync } from 'react-dom';
import { makeSortable } from '../sortable.js';
import { Menu, MenuItem, MenuSeparator } from './Menu.jsx';
import { Plus, Settings as SettingsIcon, PanelLeftClose, FolderOpen, X, MessageSquare, Code2, MoreHorizontal, Pencil, Columns2, Pin, PinOff, FolderInput, Trash2, ChevronLeft, ChevronDown, ChevronRight, Check, Search, Bot, FileDown, FileText, BookPlus, PackageCheck } from 'lucide-react';
import { useStore, set, setUi, openThread, openSearchResult, openInSplit, newThread, deleteThread, exportThread, shipThread, call, guard, askText, askConfirm, switchView, openProject, openAgents } from '../store.js';
import SidebarTools from '../extensions/SidebarTools.jsx';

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
  // Shipped: the new conversation has its first reply, so it works without this one.
  const shipped = useStore(s => !!thread.shipped && s.app.threads.some(t => t.id === thread.shipped.to && t.messageCount > 1));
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
        <MenuItem icon={PackageCheck} disabled={!thread.messageCount} onClick={act(() => shipThread(thread.id))}>Ship…</MenuItem>
        <MenuItem icon={BookPlus} onClick={act(() => saveAsSkill(thread))}>Save as skill…</MenuItem>
        <MenuItem icon={FileDown} onClick={act(() => exportThread(thread, 'json'))}>Export as JSON</MenuItem>
        <MenuItem icon={FileText} onClick={act(() => exportThread(thread, 'markdown'))}>Export as Markdown</MenuItem>
        <MenuSeparator />
        <MenuItem icon={Trash2} danger onClick={act(() => deleteThread(thread))} hint={shipped ? 'Shipped' : undefined}>Delete</MenuItem>
      </>}
    </Menu>
  );
}

// Manual order: a dragged or moved list gets ranks, so its threads keep their places when they get new messages.
// Threads without a rank (new ones) sort by their last activity and so appear on top.
const sortKey = t => t.rank ?? t.updatedAt;
const moved = (ids, id, target) => { const next = ids.filter(x => x !== id); next.splice(Math.max(0, Math.min(next.length, target)), 0, id); return next; };
// The new order shows at once (the same ranks main gives), then main saves it.
const reorder = guard((ids, id, target) => {
  const next = moved(ids, id, target), top = Date.now(), rank = new Map(next.map((x, i) => [x, top - i]));
  set(st => ({ app: { ...st.app, threads: st.app.threads.map(t => (rank.has(t.id) ? { ...t, rank: rank.get(t.id) } : t)) } }));
  return call('thread:reorder', next);
});
// Groups (workspaces, projects, chats) keep a manual order too. Groups with no order yet: new ones on top, Chats last.
const groupKey = (w, i) => w.order ?? (w.kind === 'chats' ? 1e9 : -1e9 + i);
const reorderGroups = guard((ids, id, target) => {
  const next = moved(ids, id, target), order = new Map(next.map((x, i) => [x, i]));
  set(st => ({ app: { ...st.app, workspaces: st.app.workspaces.map(w => (order.has(w.id) ? { ...w, order: order.get(w.id) } : w)) } }));
  return call('workspace:reorder', next);
});

// Drag to reorder, as in TradingView's favourite-tools bar (renderer/sortable.js): the row follows the pointer and its
// neighbours slide aside live. The sidebar keeps its list while a press is down, so a streaming reply cannot reorder
// rows under the pointer; the drop applies the new order in the same frame the slide ends.
const Hold = createContext({ press() {}, release() {} });
function useSortable(ref, options, own, hidden) {
  const shared = useContext(Hold);
  const hold = own || shared;
  const latest = useRef(options);
  latest.current = options;
  useEffect(() => {
    const container = ref.current;
    if (!container) return;
    const sortable = makeSortable(container, {
      items: () => latest.current.items(container),
      axis: 'y',
      filter: (e, el) => !latest.current.filter || latest.current.filter(e, el),
      scroller: container.closest('.ws-list') || undefined,
      onPress: hold.press,
      onEnd: () => hold.release(),
      onDrop: (from, to) => flushSync(() => { latest.current.onDrop(from, to); hold.release(); })
    });
    return () => sortable.destroy();
  }, [hold, hidden]);
}
const rowsOf = container => [...container.querySelectorAll(':scope > .thread-row')];
const notMenu = e => !e.target.closest('.thread-more, .menu');

const ThreadRow = memo(function ThreadRow({ thread, active, running, waiting, ids, noDrag, note, hit, query }) {
  const [anchor, setAnchor] = useState(null);
  const more = useRef(null);
  const open = guard(() => hit ? openSearchResult(thread.id, hit.messageId, query) : openThread(thread.id));
  const index = ids ? ids.indexOf(thread.id) : -1;
  return (
    <div className={`thread-row ${active ? 'active' : ''} ${anchor ? 'menu-open' : ''} ${hit ? 'search-hit' : ''}`} title={thread.title} data-thread={thread.id} onClick={open}>
      {thread.pinned ? <Pin size={11} className="thread-pin" /> : null}
      {/* The row takes the mouse; this button is the keyboard and VoiceOver way in. Its click reaches the row. */}
      <button className="thread-title" aria-current={active || undefined} aria-keyshortcuts={noDrag ? undefined : 'Alt+ArrowUp Alt+ArrowDown'} onKeyDown={e => {
        if (!noDrag && e.altKey && (e.key === 'ArrowUp' || e.key === 'ArrowDown')) { e.preventDefault(); reorder(ids, thread.id, index + (e.key === 'ArrowUp' ? -1 : 1)); }
      }}>{thread.title}{note ? <span className="thread-note">{note}</span> : null}{hit?.snippet ? <span className="thread-snippet">{hit.snippet}</span> : null}</button>
      {running ? <span className="dot-live" role="img" aria-label="Running" /> : waiting ? <span className="dot-wait" role="img" title="Waiting for background work" aria-label="Waiting for background work" /> : <span className="thread-time">{ago(thread.updatedAt)}</span>}
      <button ref={more} className="thread-more" aria-label={`Options for ${thread.title}`} aria-haspopup="menu" aria-expanded={!!anchor} onClick={e => {
        e.stopPropagation();
        // A hidden button (opened from the keyboard or a script) has no size, so the row gives the position.
        const rect = e.currentTarget.getBoundingClientRect();
        setAnchor(anchor ? null : rect.width ? rect : e.currentTarget.closest('.thread-row').getBoundingClientRect());
      }}><MoreHorizontal size={15} /></button>
      {anchor ? <span onClick={e => e.stopPropagation()}><ThreadMenu thread={thread} anchor={anchor} trigger={more.current} onClose={() => setAnchor(null)} /></span> : null}
    </div>
  );
});

// Closed groups stay closed after a restart. This is view state of this Mac, so it is not in the data file.
const CLOSED = 'orin.closedGroups';
const readClosed = () => { try { return new Set(JSON.parse(localStorage.getItem(CLOSED)) || []); } catch { return new Set(); } };
function useGroupOpen(id) {
  const [open, setOpen] = useState(() => !readClosed().has(id));
  const change = next => {
    const closed = readClosed();
    if (next) closed.delete(id); else closed.add(id);
    localStorage.setItem(CLOSED, JSON.stringify([...closed]));
    setOpen(next);
  };
  return [open, change];
}
// The arrow of a group shows only while the pointer or the keyboard is in the group. With a name before it, the whole
// name opens and closes the group.
const GroupToggle = ({ name, open, onToggle, children }) => (
  <button className={`ws-toggle ${children ? 'named' : ''}`} aria-expanded={open} aria-label={children ? undefined : `Conversations in ${name}`} title={open ? 'Close' : 'Open'} onClick={() => onToggle(!open)}>
    {children}{open ? <ChevronDown size={13} /> : <ChevronRight size={13} />}
  </button>
);
// A closed group still shows how many conversations it has and that one of them runs.
const GroupNote = ({ count, live }) => <span className="ws-note">{live ? <span className="dot-live" role="img" aria-label="Running" /> : null}{count}</span>;

function Workspace({ workspace, threads, groups }) {
  const project = workspace.kind === 'project';
  const section = useRef(null);
  const [all, setAll] = useState(false);
  const [open, setOpen] = useGroupOpen(workspace.id);
  const activeId = useStore(s => s.ui.threadId);
  const panes = useStore(s => s.ui.panes);
  const running = useStore(s => s.app.running);
  const tasks = useStore(s => s.tasks);
  const shown = all ? threads : threads.slice(0, LIMIT);
  const ids = useMemo(() => threads.map(t => t.id), [threads.map(t => t.id).join()]);
  // The rows shown are the first ones of ids, so a row's place in the section is its place in ids.
  useSortable(section, { items: rowsOf, filter: notMenu, onDrop: (from, to) => reorder(ids, ids[from], to) });
  const groupIndex = groups.indexOf(workspace.id);
  const remove = guard(async () => { if (await askConfirm({ title: `Remove “${workspace.name}”?`, message: `Its ${threads.length} conversations and the agent notes about it are removed from Orchestaff. The files on disk stay.`, confirmLabel: 'Remove', danger: true })) await call('workspace:remove', workspace.id); });
  return (
    <section className="ws" ref={section} data-ws={workspace.id}>
      <div className="ws-head" role="group" aria-label={workspace.name} tabIndex={0} title="Drag to move this group. Alt+Up or Alt+Down moves it from the keyboard." aria-keyshortcuts="Alt+ArrowUp Alt+ArrowDown"
        onKeyDown={e => { if (e.altKey && (e.key === 'ArrowUp' || e.key === 'ArrowDown') && e.target === e.currentTarget) { e.preventDefault(); reorderGroups(groups, workspace.id, groupIndex + (e.key === 'ArrowUp' ? -1 : 1)); } }}>
        {project
          ? <><button className="ws-name link" title="Open project" onClick={() => openProject(workspace.id)}>{workspace.name}</button><GroupToggle name={workspace.name} open={open} onToggle={setOpen} /></>
          : <GroupToggle name={workspace.name} open={open} onToggle={setOpen}><span className="ws-name" title={workspace.path}>{workspace.name}</span></GroupToggle>}
        {open ? null : <GroupNote count={threads.length} live={threads.some(t => running.includes(t.id))} />}
        <span className="ws-actions">
          {workspace.kind === 'code' ? <button className="icon-btn sm" title="Show in Finder" aria-label={`Show ${workspace.name} in Finder`} onClick={guard(() => call('workspace:open', workspace.id))}><FolderOpen size={13} /></button> : null}
          {workspace.kind === 'code' ? <button className="icon-btn sm" title="Remove workspace" aria-label={`Remove workspace ${workspace.name}`} onClick={remove}><X size={13} /></button> : null}
          <button className="icon-btn sm" title={workspace.kind === 'code' ? 'New conversation here' : 'New chat here'} aria-label={`${workspace.kind === 'code' ? 'New conversation' : 'New chat'} in ${workspace.name}`} onClick={guard(() => { setOpen(true); return newThread(workspace.id); })}><Plus size={14} /></button>
        </span>
      </div>
      {open ? <>
        {shown.map(t => <ThreadRow key={t.id} thread={t} ids={ids} active={t.id === activeId || panes.includes(t.id)} running={running.includes(t.id)} waiting={!!tasks[t.id]} />)}
        {threads.length > LIMIT ? <button className="ws-more" aria-expanded={all} onClick={() => setAll(!all)}>{all ? 'Show less' : `Show ${threads.length - LIMIT} more`}</button> : null}
        {!threads.length ? <div className="ws-empty">No conversations yet</div> : null}
      </> : null}
    </section>
  );
}

function Pinned({ threads }) {
  const ids = useMemo(() => threads.map(t => t.id), [threads.map(t => t.id).join()]);
  const [open, setOpen] = useGroupOpen('pinned');
  const section = useRef(null);
  useSortable(section, { items: rowsOf, filter: notMenu, onDrop: (from, to) => reorder(ids, ids[from], to) });
  const activeId = useStore(s => s.ui.threadId);
  const panes = useStore(s => s.ui.panes);
  const running = useStore(s => s.app.running);
  const tasks = useStore(s => s.tasks);
  return (
    <section className="ws" ref={section}>
      <div className="ws-head"><GroupToggle name="Pinned" open={open} onToggle={setOpen}><span className="ws-name">Pinned</span></GroupToggle>
        {open ? null : <GroupNote count={threads.length} live={threads.some(t => running.includes(t.id))} />}</div>
      {open && threads.map(t => <ThreadRow key={t.id} thread={t} ids={ids} active={t.id === activeId || panes.includes(t.id)} running={running.includes(t.id)} waiting={!!tasks[t.id]} />)}
    </section>
  );
}

// Search across every conversation (Chat and Code): titles match at once, message text after a short pause.
function SearchResults({ query, threads, workspaces, conversationNav }) {
  const [search, setSearch] = useState(conversationNav.current.matches);
  const activeId = useStore(s => s.ui.threadId);
  const panes = useStore(s => s.ui.panes);
  const running = useStore(s => s.app.running);
  const tasks = useStore(s => s.tasks);
  useEffect(() => {
    let live = true;
    const timer = setTimeout(() => call('threads:search', query).then(hits => {
      if (!live) return;
      const matches = { query, hits };
      conversationNav.current.matches = matches;
      setSearch(matches);
    }, () => {}), 200);
    return () => { live = false; clearTimeout(timer); };
  }, [query, conversationNav]);
  const inText = search?.query === query ? search.hits : [];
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

export function Sidebar({ agentsPage, conversationNav }) {
  const update = useStore(s => s.app.desktop?.update);
  const liveWorkspaces = useStore(s => s.app.workspaces);
  const liveThreads = useStore(s => s.app.threads);
  const view = useStore(s => s.ui.view);
  // While a press is down the lists stay as they were; the release (or the drop) shows the current state again.
  const [held, setHeld] = useState(false);
  const frozen = useRef(null);
  if (!held || !frozen.current) frozen.current = { workspaces: liveWorkspaces, threads: liveThreads };
  const { workspaces, threads } = frozen.current;
  const hold = useMemo(() => ({ press: () => setHeld(true), release: () => setHeld(false) }), []);
  const nav = useRef(null);
  const attachNav = useCallback(node => {
    if (node) node.scrollTop = conversationNav.current.scroll;
    else if (nav.current) conversationNav.current.scroll = nav.current.scrollTop;
    nav.current = node;
  }, [conversationNav]);
  const sorted = threads.filter(t => !t.provisional).toSorted((a, b) => sortKey(b) - sortKey(a));
  // Engineer conversations of a planner run open from the run panel; the lists show only their planner conversation. Search still finds them.
  const listed = sorted.filter(t => t.task == null);
  const shown = workspaces.map((w, i) => [w, groupKey(w, i)]).filter(([w]) => inView(w, view)).toSorted((a, b) => a[1] - b[1]).map(([w]) => w);
  const groups = shown.map(w => w.id);
  // A group moves by its header (not its buttons); its rows move inside it.
  useSortable(nav, { items: container => [...container.querySelectorAll(':scope > .ws[data-ws]')], filter: e => !!e.target.closest('.ws-head') && !e.target.closest('.ws-actions'),
    onDrop: (from, to) => reorderGroups(groups, groups[from], to) }, hold, !!agentsPage);
  const chats = workspaces.find(w => w.kind === 'chats');
  const agents = !!agentsPage;
  const pinned = listed.filter(t => t.pinned && shown.some(w => w.id === t.workspaceId));
  const newProject = guard(async () => { const name = await askText('Project name'); if (name === null) return; const p = await call('project:create', name); openProject(p.id); });
  const newWorkspace = guard(async () => { const w = await call('workspace:choose'); if (w) setUi({ workspaceId: w.id }); });
  const [query, setSearch] = useState(conversationNav.current.query);
  const setQuery = value => { conversationNav.current.query = value; setSearch(value); };
  return (
    <aside className="sidebar" aria-label="Sidebar">
      <div className="sidebar-top drag">
        <button className="icon-btn no-drag" title="Hide sidebar (⌘\)" onClick={() => setUi({ sidebar: false })}><PanelLeftClose size={16} /></button>
      </div>
      <div className="segmented view-switch" role="group" aria-label="View">
        <button title="Chat" aria-label="Chat" aria-pressed={!agents && view === 'chat'} className={!agents && view === 'chat' ? 'on' : ''} onClick={() => switchView('chat')}><MessageSquare size={16} /></button>
        <button title="Code" aria-label="Code" aria-pressed={!agents && view === 'code'} className={!agents && view === 'code' ? 'on' : ''} onClick={() => switchView('code')}><Code2 size={16} /></button>
        <button title="Agents" aria-label="Agents" aria-pressed={!!agents} className={agents ? 'on' : ''} onClick={() => { if (!agents) openAgents(); }}><Bot size={16} /></button>
      </div>
      {agents ? <AgentsNav {...agentsPage} /> : <>
        {view === 'chat' ? <>
          <button className="side-action new-chat" aria-keyshortcuts="Meta+N" onClick={guard(() => newThread(chats?.id))}><Plus size={15} /> New chat <kbd>⌘N</kbd></button>
          <button className="side-action" onClick={newProject}><Plus size={15} /> New Project</button>
        </> : <button className="side-action" onClick={newWorkspace}><Plus size={15} /> New Workspace</button>}
        <label className="side-search">
          <Search size={14} />
          <input value={query} placeholder="Search conversations" aria-label="Search conversations" spellCheck={false}
            onChange={e => setQuery(e.target.value)} onKeyDown={e => { if (e.key === 'Escape') { e.stopPropagation(); setQuery(''); (document.querySelector('.pane.active .composer textarea') || document.querySelector('.composer textarea') || document.querySelector('.new-chat'))?.focus(); } }} />
          {query ? <button className="icon-btn sm" title="Clear" aria-label="Clear search" onClick={() => setQuery('')}><X size={12} /></button> : null}
        </label>
        <Hold.Provider value={hold}>
        <nav className="ws-list" aria-label="Conversations" ref={attachNav}>
          {query.trim() ? <SearchResults query={query} threads={sorted} workspaces={workspaces} conversationNav={conversationNav} /> : <>
            {pinned.length ? <Pinned threads={pinned} /> : null}
            {shown.map(w => <Workspace key={w.id} workspace={w} groups={groups} threads={listed.filter(t => t.workspaceId === w.id && !t.pinned)} />)}
            {view === 'code' && !shown.length ? <div className="ws-empty">Add a folder with New Workspace.</div> : null}
          </>}
        </nav>
        </Hold.Provider>
      </>}
      <div className="sidebar-foot">
        <SidebarTools />
        <button className="foot-btn" onClick={() => setUi({ settings: 'models' })}>
          <SettingsIcon size={15} /> Settings
        </button>
        {update?.newer ? <button className="foot-btn update" onClick={() => setUi({ settings: 'general' })}>Orchestaff {update.latest} is available</button> : null}
      </div>
    </aside>
  );
}
