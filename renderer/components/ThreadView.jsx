import { toggleArtifacts } from './Artifacts.jsx';
import { WorkspacePicker } from './EmptyPane.jsx';
import { Menu, MenuItem } from './Menu.jsx';
import { useContext, useEffect, useLayoutEffect, useRef, useState } from 'react';
import { FileCode, MoreHorizontal, PanelLeftOpen, GitCompare, Sparkles, Maximize2, Minimize2, X, Columns2, SquareTerminal, Workflow } from 'lucide-react';
import { useStore, setUi, loadThread, loadRuns, openThread, newThread, call, guard, toast, askText, askConfirm, closeSlot, setLayout, toggleFocus, openSkills, openTerminal, MAX_PANES } from '../store.js';
import { LayoutPicker } from './LayoutPicker.jsx';
import { modelLabel } from '../labels.js';
import { Message, LiveMessage } from './Message.jsx';
import { DetailsQuery, find } from './FindBar.jsx';
import { ThreadContext } from './Files.jsx';
import { Composer, setDraft } from './Composer.jsx';
import { Mark } from './Mark.jsx';

const PAGE = 80;

function Header({ thread, workspace, slots, filled, index }) {
  const sidebar = useStore(s => s.ui.sidebar);
  const active = useStore(s => s.ui.threadId);
  const panel = useStore(s => s.ui.panel);
  const layout = useStore(s => s.ui.layout);
  const [more, setMore] = useState(null);
  const action = fn => () => { setMore(null); fn(); };
  const rename = guard(async () => { const title = await askText('Conversation name', thread.title); if (title !== null) await call('thread:rename', thread.id, title); });
  const toggle = name => setUi({ panel: panel === name ? null : name });
  return (
    <header className="topbar drag">
      {!sidebar && index === 0 ? <button className="icon-btn no-drag" title="Show sidebar (⌘\)" onClick={() => setUi({ sidebar: true })}><PanelLeftOpen size={16} /></button> : null}
      <div className="crumbs no-drag">
        <WorkspacePicker index={index} workspace={workspace} />
        <span className="crumb-sep">/</span>
        <h1><button className="crumb-title" onClick={rename} title="Rename">{thread.title}</button></h1>
      </div>
      <div className="top-actions no-drag">
        <button className="icon-btn pane-more" aria-label="More pane actions" aria-haspopup="menu" aria-expanded={!!more} onClick={e => setMore(more ? null : e.currentTarget)}><MoreHorizontal size={16} /></button>
        {more && <Menu trigger={more} anchor={more.getBoundingClientRect()} onClose={() => setMore(null)} label="Pane actions">
          {(thread.planner || thread.runId) && <MenuItem icon={Workflow} onClick={action(() => toggle('run'))}>Overseer run</MenuItem>}
          <MenuItem icon={FileCode} onClick={action(() => toggleArtifacts(thread))}>Artifacts</MenuItem>
          <MenuItem icon={Sparkles} onClick={action(() => toggle('skills'))}>Skills</MenuItem>
          <MenuItem icon={GitCompare} onClick={action(() => toggle('git'))}>Changes</MenuItem>
          <MenuItem icon={SquareTerminal} onClick={action(openTerminal)}>Terminal</MenuItem>
          <MenuItem icon={Maximize2} onClick={action(() => toggleFocus(true))}>Focus mode</MenuItem>
        </Menu>}
        {thread.planner || thread.runId ? <button className={`icon-btn ${panel === 'run' ? 'on' : ''}`} title="Overseer run" aria-pressed={panel === 'run'} onClick={() => toggle('run')}><Workflow size={15} /></button> : null}
        <button className="icon-btn" title="Artifacts" aria-pressed={panel === 'artifacts' && thread.id === active} onClick={() => toggleArtifacts(thread)}><FileCode size={15} /></button>
        <button className={`icon-btn ${panel === 'skills' ? 'on' : ''}`} title="Skills" aria-pressed={panel === 'skills'} onClick={() => toggle('skills')}><Sparkles size={15} /></button>
        <button className={`icon-btn ${panel === 'git' ? 'on' : ''}`} title="Changes" aria-pressed={panel === 'git'} onClick={() => toggle('git')}><GitCompare size={15} /></button>
        <span className="divider" />
        <button className="icon-btn" title="Terminal (tmux)" onClick={openTerminal}><SquareTerminal size={15} /></button>
        {filled < MAX_PANES ? <button className="icon-btn" title="New split pane (⌘D)" onClick={guard(() => newThread(workspace.id, { split: true }))}><Columns2 size={15} /></button> : null}
        <LayoutPicker value={layout} onChange={setLayout} />
        <button className="icon-btn" title="Focus mode (⇧⌘F)" onClick={() => toggleFocus(true)}><Maximize2 size={15} /></button>
        {slots > 1 ? <button className="icon-btn" title="Close pane" onClick={() => closeSlot(index)}><X size={15} /></button> : null}
      </div>
    </header>
  );
}

// The reader is at the end of the messages. A position that does not change sends no scroll event, so code that
// changes the layout or the pin asks this itself.
const atEnd = el => el.scrollHeight - el.scrollTop - el.clientHeight < 80;

export function ThreadView({ threadId, slots = 1, filled = 1, index = 0 }) {
  const focus = useStore(s => s.ui.focus);
  const app = useStore(s => s.app);
  const thread = useStore(s => s.threads[threadId]);
  const details = useContext(DetailsQuery);
  const searchTarget = useStore(s => s.ui.searchTarget);
  const running = useStore(s => !!s.live[threadId]);
  const [count, setCount] = useState(PAGE);
  const scroller = useRef(null);
  const column = useRef(null);
  const view = useRef(null);
  const pinned = useRef(true);
  const [target, setTarget] = useState(null);
  // A reflow can change scrollTop without the reader moving. Reset only on user navigation.
  const leaveInput = () => { if (target) setTarget(null); };
  useLayoutEffect(() => {
    if (!target) return;
    const box = scroller.current;
    const row = [...column.current.querySelectorAll('.msg.user')].find(el => el.dataset.messageId === target.id);
    if (!row || !box) return;
    pinned.current = false;
    box.scrollTop += row.getBoundingClientRect().top - box.getBoundingClientRect().top - 16;
    pinned.current = atEnd(box);
    // The flash stays on the message bubble (or its attachments when it has no text), not the whole row.
    const bubble = row.querySelector('.user-bubble');
    if (bubble) bubble.animate([{ background: 'color-mix(in srgb, var(--accent) 22%, var(--user))' }, { background: 'var(--user)' }], { duration: 950, easing: 'ease-out' });
  }, [target]);
  useEffect(() => { if (!thread) loadThread(threadId); }, [threadId, thread]);
  useEffect(() => { if (thread?.runId) loadRuns(threadId).catch(toast); }, [threadId, thread?.runId]);
  // A sidebar text result may be older than the visible message page. Render it, open matching disclosures,
  // scroll to it, and paint its matching words without changing the saved message text.
  useLayoutEffect(() => {
    if (!searchTarget || searchTarget.threadId !== threadId || !thread) return;
    if (count !== Infinity) { setCount(Infinity); return; }
    const frame = requestAnimationFrame(() => {
      const article = [...(column.current?.querySelectorAll('.msg') || [])].find(el => el.dataset.messageId === searchTarget.messageId);
      if (!article) return;
      pinned.current = false;
      const ranges = searchTarget.query ? find(article, searchTarget.query, { opacity: false }) : [];
      (ranges[0]?.startContainer.parentElement || article).scrollIntoView({ block: 'center' });
      pinned.current = atEnd(scroller.current);
      if (window.CSS?.highlights) CSS.highlights.set('orin-sidebar-search', new Highlight(...ranges));
    });
    return () => cancelAnimationFrame(frame);
  }, [searchTarget, thread, count, threadId]);
  useEffect(() => () => CSS.highlights?.delete('orin-sidebar-search'), [threadId]);
  // Follow new output only while the user is at the bottom.
  useLayoutEffect(() => { const el = scroller.current; if (el && pinned.current) el.scrollTop = el.scrollHeight; });
  // ⌘F (Edit menu) searches the window; earlier messages are shown, so find sees the whole conversation.
  useEffect(() => {
    const on = e => { if (e.detail === 'open') { setTarget(null); setCount(Infinity); } };
    window.addEventListener('orin-find', on);
    return () => window.removeEventListener('orin-find', on);
  }, []);
  // The messages scroll under the composer, so the scroll bar runs the full height of the pane. The composer's
  // height becomes the space after the last message, and its right edge leaves the scroll bar free.
  useLayoutEffect(() => {
    const root = view.current, wrap = root?.querySelector(':scope > .composer-wrap'), el = scroller.current;
    if (!wrap || !el) return;
    const fit = () => {
      root.style.setProperty('--composer-h', `${wrap.offsetHeight}px`);
      // A composer that shrinks can bring the end into view.
      pinned.current ||= atEnd(el);
      if (pinned.current) el.scrollTop = el.scrollHeight;
    };
    let bar = null, frame = 0;
    const fitBar = () => {
      const width = el.offsetWidth - el.clientWidth;
      if (width !== bar) root.style.setProperty('--scrollbar', `${bar = width}px`);
    };
    fit(); fitBar();
    // The scroll bar width changes the width of the composer, which is observed too. So it waits for the next frame:
    // a resize inside the callback is a "ResizeObserver loop" error.
    const observer = new ResizeObserver(() => { fit(); cancelAnimationFrame(frame); frame = requestAnimationFrame(fitBar); });
    observer.observe(wrap); observer.observe(el);
    return () => { observer.disconnect(); cancelAnimationFrame(frame); };
  }, [!!thread]);
  // A live reply and the row of its agents grow without a render of this view.
  useLayoutEffect(() => {
    if (!running || !column.current) return;
    const observer = new ResizeObserver(() => { const el = scroller.current; if (el && pinned.current) el.scrollTop = el.scrollHeight; });
    observer.observe(column.current);
    return () => observer.disconnect();
  }, [running, !!thread]);
  if (!thread) return <div className="thread-loading" />;
  const workspace = app.workspaces.find(w => w.id === thread.workspaceId) || { name: 'Workspace', path: '' };
  const currentLabel = modelLabel(app, thread.connectionId, thread.model);
  const branch = guard(async message => {
    const id = await call('thread:fork', thread.id, message.id);
    setDraft(id, message.parts.filter(p => p.type === 'text').map(p => p.text).join('\n\n'));
    await openThread(id);
  });
  const rewind = guard(async (message, options) => {
    if (options.code && !await askConfirm({ title: 'Restore the workspace files?', message: 'The files return to how they were before this message. Changes made after it, including your own, are lost. Ignored files stay.', confirmLabel: 'Restore files', danger: true })) return;
    const { text, files } = await call('thread:rewind', thread.id, message.id, options);
    if (options.conversation) setDraft(thread.id, text);
    if (files) toast(`Restored ${files.restored.length} and removed ${files.removed.length} files.`);
  });
  // Edit = rewind the conversation to before the message, then send the new text with the original images and files.
  const edit = guard(async (message, text) => {
    const images = message.parts.filter(p => p.type === 'image').map(({ mediaType, data, name }) => ({ mediaType, data, name }));
    // @mention parts come back from the text, so only real attachments are sent again.
    const files = message.parts.filter(p => p.type === 'file' && !p.mention).map(({ path, name }) => ({ path, name }));
    setDraft(thread.id, text);
    await call('run:send', thread.id, { text, images, files, editMessageId: message.id });
    setDraft(thread.id, '');
  });
  // Sign in, then send the user message before the failed reply again. The failed reply is replaced.
  const signIn = guard(async reply => {
    await call('cli:sign-in', reply.signIn);
    const all = thread.messages;
    const user = all.slice(0, all.findIndex(m => m.id === reply.id)).findLast(m => m.role === 'user');
    if (user) await edit(user, user.parts.filter(p => p.type === 'text').map(p => p.text).join('\n\n'));
  });
  const inputs = thread.messages.filter(m => m.role === 'user');
  const current = inputs.findIndex(m => m.id === target?.id);
  const jumpInput = direction => {
    const box = scroller.current;
    let i = current;
    if (i < 0) {
      // Start at the visible page. Keep the selected ID when several rows share a scroll limit.
      const top = box.getBoundingClientRect().top + 16;
      const rows = [...column.current.querySelectorAll('.msg.user')];
      const first = rows.find(row => row.getBoundingClientRect().top > top + direction * 2);
      i = first ? inputs.findIndex(m => m.id === first.dataset.messageId) : inputs.length;
      if (direction < 0) i--;
      if (box.scrollHeight - box.clientHeight - box.scrollTop < 2 && direction < 0) i = inputs.length - 1;
    } else i += direction;
    const message = inputs[(i + inputs.length) % inputs.length];
    const needed = thread.messages.length - thread.messages.indexOf(message);
    if (needed > count) setCount(Math.ceil(needed / PAGE) * PAGE);
    setTarget({ id: message.id });
  };
  // ↑ and ↓ move between your inputs after a click on the messages; ⌥⌘↑ and ⌥⌘↓ do it from the message box too.
  // A field, menu, or embedded page in a message keeps its own arrow keys.
  const onArrows = e => {
    if (!inputs.length || e.defaultPrevented || !['ArrowUp', 'ArrowDown'].includes(e.key) || e.shiftKey || e.ctrlKey || e.target.closest('dialog')) return;
    const anywhere = e.metaKey && e.altKey;
    const inMessages = !e.metaKey && !e.altKey && scroller.current.contains(e.target) && !e.target.closest('input, textarea, [role="menu"], [role="listbox"], [role="separator"]');
    if (!anywhere && !inMessages) return;
    e.preventDefault();
    jumpInput(e.key === 'ArrowUp' ? -1 : 1);
  };
  const messages = thread.messages.slice(-count);
  // The last reply to an input shows the agents that worked on it. A turn can have more than one reply.
  const turns = new Map();
  if (thread.runId) {
    let input = null, reply = null;
    for (const m of thread.messages) {
      if (m.role === 'user') { if (reply) turns.set(reply, input); input = m.id; reply = null; } else if (input) reply = m.id;
    }
    if (reply && !running) turns.set(reply, input);
  }
  return (
    <ThreadContext.Provider value={thread.id}>
    <div className="thread" ref={view} onKeyDown={onArrows}>
      <span className="sr-only input-position" aria-live="polite">{current >= 0 ? `Input ${current + 1} of ${inputs.length}` : ''}</span>
      {focus
        ? <button className="focus-exit" title="Leave focus mode (Esc)" onClick={() => toggleFocus(false)}><Minimize2 size={14} /></button>
        : <Header thread={thread} workspace={workspace} slots={slots} filled={filled} index={index} />}
      <div className="scroller" ref={scroller} tabIndex={-1} onWheel={leaveInput}
        onPointerDown={e => { if (e.target === scroller.current) leaveInput(); }}
        onKeyDown={e => { if (['Home', 'End', 'PageUp', 'PageDown'].includes(e.key)) leaveInput(); }}
        onScroll={e => { const el = e.currentTarget; pinned.current = atEnd(el); }}>
        <div className="column" ref={column}>
          {thread.messages.length > count ? <button className="load-more" onClick={() => setCount(count + PAGE)}>Show earlier messages</button> : null}
          {!thread.messages.length && !running ? (
            <div className="empty">
              <Mark size={34} className="empty-mark" />
              <h1>What are we working on?</h1>
              <p>{currentLabel} in <strong>{workspace.name}</strong>. Switch models below at any time, even mid-conversation.</p>
            </div>
          ) : null}
          {messages.map((m, i) => (
            <DetailsQuery.Provider key={m.id} value={details || (searchTarget?.threadId === threadId && searchTarget.messageId === m.id ? searchTarget.query.toLowerCase() : '')}>
              <Message thread={thread} message={m} turn={turns.get(m.id)} messageIndex={thread.messages.length - messages.length + i} modelLabel={m.role === 'assistant' ? modelLabel(app, m.connectionId || thread.connectionId, m.model ?? thread.model) : ''} onBranch={branch} onRewind={rewind} onEdit={edit} onSignIn={signIn} busy={running} />
            </DetailsQuery.Provider>
          ))}
          {running ? <LiveMessage threadId={threadId} turn={inputs.at(-1)?.id} modelLabel={currentLabel} automated={!!thread.automation} /> : null}
        </div>
        <div className="composer-space" aria-hidden="true" />
      </div>
      <Composer key={thread.id} navigation={navigation} thread={thread} workspace={workspace} modelLabel={currentLabel} />
    </div>
    </ThreadContext.Provider>
  );
}

export function Home() {
  const sidebar = useStore(s => s.ui.sidebar);
  const ready = useStore(s => s.app.connections.some(c => c.ready));
  return (
    <div className="thread">
      <header className="topbar drag">{!sidebar ? <button className="icon-btn no-drag" title="Show sidebar (⌘\)" onClick={() => setUi({ sidebar: true })}><PanelLeftOpen size={16} /></button> : null}
        <span className="grow" />
        <div className="top-actions no-drag">
          <button className="icon-btn" title="Skills" onClick={() => openSkills()}><Sparkles size={15} /></button>
          <button className="icon-btn" title="Terminal (tmux)" onClick={openTerminal}><SquareTerminal size={15} /></button>
        </div>
      </header>
      <div className="home">
        <Mark size={44} className="empty-mark" />
        <h1>Orchestaff</h1>
        <p>One window for every model you use</p>
        {ready
          ? <button className="btn primary lg" onClick={guard(() => newThread())}>New conversation</button>
          : <button className="btn primary lg" onClick={() => setUi({ settings: 'models' })}>Connect a model</button>}
      </div>
    </div>
  );
}
