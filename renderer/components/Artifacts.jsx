import { VisualFrame } from './VisualFrame.jsx';
import { useContext, useLayoutEffect, useEffect, useRef, useState } from 'react';
import { FileCode, X } from 'lucide-react';
import { artifactIndex, selection, selectedEntry } from '../artifact-state.mjs';
import { location, reference } from '../../electron/artifacts.mjs';
import { useStore, copyText, getState, setUi, guard, call, loadThread, focusPane } from '../store.js';
import { ThreadContext, exportText, SnippetPreview, snippetName, previewKind } from './Files.jsx';

export function toggleArtifacts(thread) {
  focusPane(thread.id);
  const ui = getState().ui;
  if (ui.panel === 'artifacts') return setUi({ panel: ui.artifact.back, artifact: null });
  const previous = ui.artifactDrafts?.[thread.id] || ui.artifactHistory?.[thread.id];
  const latest = [...artifactIndex(thread.messages).versions.values()].map(list => list.at(-1)).sort((a,b) => b.at - a.at)[0];
  open(thread.id, selectedEntry(thread.messages, { block: previous }) || latest || null);
}

function open(threadId, block, live = false) {
  if (getState().ui.threadId !== threadId) focusPane(threadId);
  const { panel, artifact } = selection(getState().ui, threadId, block, live);
  const ui = getState().ui;
  setUi({ panel, artifact, artifactDrafts: { ...ui.artifactDrafts, [threadId]: null } });
}

async function record(threadId, type, source) {
  const { slug, key } = await call('artifact:record', threadId, type, source.ref, source.messageId);
  await loadThread(threadId);
  const { threads, ui } = getState();
  if (ui.threadId !== threadId) return;
  const entry = artifactIndex(threads[threadId].messages).versions.get(slug)?.find(v => v.key === key);
  if (entry) open(threadId, entry);
}

function filename(block) {
  const name = snippetName(block.language, '', block.source);
  return name.replace(/^snippet\./, (block.slug || 'visual') + '.');
}

function Preview({ block }) {
  const kind = previewKind(filename(block));
  if (kind === 'html') return <VisualFrame title={block.title} source={block.source} />;
  if (kind) return <SnippetPreview kind={kind} text={block.source} />;
  return <pre className="artifact-source">{block.source}</pre>;
}

// Capture the rendered surface only. Leave proposals and host controls outside.
async function saveImage(container) {
  const surface = container.querySelector('.visual-frame, .snippet-image, .snippet-prose, .snippet-table, :scope > .artifact-source');
  if (!surface || !surface.checkVisibility({ visibilityProperty: true })) throw Error('Wait for the preview to finish.');
  surface.scrollIntoView({ block: 'center', behavior: 'instant' });
  await new Promise(done => requestAnimationFrame(() => requestAnimationFrame(done)));
  const rect = surface.getBoundingClientRect();
  const pane = surface.closest('.scroller').getBoundingClientRect();
  const composer = surface.closest('.thread').querySelector('.composer-wrap')?.getBoundingClientRect();
  const x = Math.ceil(Math.max(0, rect.left, pane.left)), y = Math.ceil(Math.max(0, rect.top, pane.top));
  const width = Math.floor(Math.min(innerWidth, rect.right, pane.right)) - x;
  const height = Math.floor(Math.min(innerHeight, rect.bottom, pane.bottom, composer?.top ?? Infinity)) - y;
  if (width < 1 || height < 1) throw Error('Bring the preview into view first.');
  for (const dx of [0, width / 2, width - 1]) for (const dy of [0, height / 2, height - 1]) {
    if (!surface.contains(document.elementFromPoint(x + dx, y + dy))) throw Error('Uncover the preview first.');
  }
  await call('visual:png', { x, y, width, height });
}

export function ReplyBlock({ block, part, messageIndex, live }) {
  const threadId = useContext(ThreadContext);
  const messages = useStore(s => s.threads[threadId]?.messages);
  const [code, setCode] = useState(false);
  const rendered = useRef(null);
  const ref = location(messageIndex, part, block.start);
  const index = !live && messages ? artifactIndex(messages) : null;
  const source = index?.sources.get(ref) || { ...block, part };
  const promoted = index?.promoted.get(ref);
  if (block.kind === 'artifact') return (
    <button className="artifact-pill" onClick={() => open(threadId, source, live)}>
      <FileCode size={16} /><strong>{block.title}</strong>
      <span>{live ? block.complete ? 'Preview' : 'Generating…' : 'v' + source.version}</span>
    </button>
  );
  if (!block.complete) return <div className="muted pad" role="status">Generating {block.title}…</div>;
  return <section className="inline-visual">
    <div className="artifact-tools"><strong>{block.title}</strong>
      <span className="muted">{block.language.toUpperCase()}</span>
      <button className="code-btn" aria-pressed={code} onClick={() => setCode(!code)}>{code ? 'Preview' : 'Code'}</button>
      <button className="code-btn" onClick={() => exportText({ name: filename(block), text: block.source, raw: true })}>Download source</button>
      {!code && <button className="code-btn" title="Save the visible preview area as a PNG" onClick={guard(event => event.nativeEvent.isTrusted && saveImage(rendered.current))}>Save PNG</button>}
      {!live && <button className="code-btn" onClick={guard(() => promoted ? open(threadId, promoted) : record(threadId, 'promote', source))}>
        {promoted ? 'Open artifact' : 'Promote to artifact'}
      </button>}
    </div>
    <div hidden={code} ref={rendered}><Preview block={block} /></div>
    {code && <pre className="artifact-source">{block.source}</pre>}
  </section>;
}

function Source({ source, follow }) {
  const pre = useRef(null);
  useEffect(() => {
    if (follow && pre.current) pre.current.scrollTop = pre.current.scrollHeight;
  }, [follow, source]);
  // Render tokens as text, including markup. Bound work on long generated files.
  const tokens = /(\/\/.*|<!--.*?-->|"(?:\\.|[^"\\])*"|'(?:\\.|[^'\\])*'|<\/?[\w-]+|\b(?:const|let|var|return|if|else|while|class|function|def|import|from|export|async|await|true|false|null|\d+)\b)/g;
  let budget = 12000;
  const lines = source.split('\n');
  return <pre ref={pre} className="artifact-source numbered" tabIndex={0}>{lines.map((line, i) => {
    const pieces = budget > 0 && line.length < 4096 ? line.split(tokens) : [line];
    budget -= pieces.length;
    return <span key={i} data-line={i + 1}>{pieces.map((part, j) => j % 2 ?
      <span key={j} className={/^\/\/|^<!--/.test(part) ? 'comment' : /^['"]/.test(part) ? 'literal' : 'keyword'}>{part}</span> : part)}
      {i < lines.length - 1 ? '\n' : ''}</span>;
  })}</pre>;
}

export function DetachedArtifact({ block }) {
  useEffect(() => { document.title = block.title + ' · v' + block.version; }, [block]);
  return <main className="artifact-detached"><Preview block={block} /></main>;
}

function Divider({ size }) {
  const resize = width => setUi({ artifactWidth: Math.min(size.max, Math.max(340, width)) });
  return <div role="separator" tabIndex={0} aria-label="Resize artifacts" aria-orientation="vertical"
    aria-valuemin={340} aria-valuemax={size.max} aria-valuenow={size.width} className="artifact-divider no-drag"
    onDoubleClick={() => resize(460)}
    onPointerDown={e => { if (e.button === 0) e.currentTarget.setPointerCapture(e.pointerId); }}
    onPointerMove={e => { if (e.currentTarget.hasPointerCapture(e.pointerId)) resize(window.innerWidth - e.clientX); }}
    onKeyDown={e => {
      if (e.key === 'ArrowLeft' || e.key === 'ArrowRight') {
        e.preventDefault();
        resize(size.width + (e.key === 'ArrowLeft' ? 16 : -16));
      }
    }} />;
}

export function ArtifactPanel({ threadId, size }) {
  const view = useStore(s => s.ui.artifact);
  const messages = useStore(s => s.threads[threadId]?.messages);
  const groups = messages ? artifactIndex(messages).versions : new Map();
  const entry = view.live ? view.block : selectedEntry(messages, view);
  const code = view.code || !entry?.complete || !previewKind(filename(entry));
  const closeButton = useRef(null);
  useLayoutEffect(() => {
    if (size.drawer) closeButton.current?.focus();
  }, [size.drawer]);
  const close = (patch = {}) => setUi({ panel: view.back, artifact: null, ...patch });
  const choose = block => open(threadId, block);
  const useInChat = () => {
    close({ artifactDrafts: { ...getState().ui.artifactDrafts, [threadId]: reference(threadId, entry) } });
    requestAnimationFrame(() => {
      if (getState().ui.threadId === threadId) document.querySelector('.pane.active .composer textarea, .pane:only-child .composer textarea')?.focus();
    });
  };
  return <ThreadContext.Provider value={threadId}><aside className="panel artifact-panel" aria-label="Artifacts"
    onKeyDown={e => { if (e.key === 'Escape') close(); }}>
    {!size.drawer && <Divider size={size} />}
    <div className="panel-head drag">
      <h2>Artifacts</h2>
      <button ref={closeButton} className="icon-btn no-drag" aria-label="Close artifacts" onClick={() => close()}><X size={15} /></button>
    </div>
    <div className="panel-body">
      {(groups.size > 0 || view.live) && <div className="artifact-tools artifact-selectors">
        <select aria-label="Artifact" value={entry?.slug || ''} onChange={e => choose(groups.get(e.target.value).at(-1))}>
          {!entry && <option value="" disabled>Choose an artifact</option>}
          {view.live && !groups.has(entry.slug) && <option value={entry.slug}>{entry.title}</option>}
          {[...groups].map(([slug, list]) => <option key={slug} value={slug}>{list.at(-1).title} · {slug}</option>)}
        </select>
        {view.live ? <span className="muted">Generating…</span> :
          entry && <select aria-label="Artifact version" value={entry.version} onChange={e => choose(groups.get(entry.slug)[Number(e.target.value) - 1])}>
            {groups.get(entry.slug).map(v => <option key={v.key} value={v.version}>v{v.version}</option>)}
          </select>}
      </div>}
      {entry ? <>
        <strong>{entry.title}</strong>
        <div className="artifact-tools">
          {['Preview', 'Code'].map(label => <button key={label} className="code-btn" disabled={label === 'Preview' && (!entry.complete || !previewKind(filename(entry)))}
            aria-pressed={code === (label === 'Code')} onClick={() => setUi({ artifact: { ...view, automatic: false, code: label === 'Code' } })}>{label}</button>)}
          <button className="code-btn" onClick={() => copyText(entry.source, 'Source')}>Copy</button>
          <button className="code-btn" disabled={!entry.complete} onClick={() => exportText({ name: filename(entry), text: entry.source, raw: true })}>Download</button>
          {!view.live && <>
            {entry.version < groups.get(entry.slug).length &&
              <button className="code-btn" onClick={guard(() => record(threadId, 'restore', entry))}>Restore</button>}
            <button className="code-btn" onClick={guard(() => call('artifact:open', threadId, reference(threadId, entry)))}>Open separately</button>
            <button className="code-btn" onClick={() => close({ searchTarget: { threadId, messageId: entry.messageId, query: '' } })}>Show message</button>
            <button className="code-btn" onClick={useInChat}>Use in chat</button>
          </>}
        </div>
        {code ? <Source source={entry.source} follow={view.live} /> : <Preview key={entry.key} block={entry} />}
      </> : <p className="muted">{view.block ? 'This version is unavailable. Reselect an artifact.' : 'Artifacts from this conversation will appear here.'}</p>}
    </div>
  </aside></ThreadContext.Provider>;
}
