import { useEffect, useLayoutEffect, useRef, useState } from 'react';
import { X, ChevronLeft, ChevronRight, Eye, Copy, Check, Download, ExternalLink, FolderOpen } from 'lucide-react';
import { useStore, set, call, toast } from '../store.js';
import { useModal } from '../focus.js';
import { ThreadContext, fileIcon, formatSize, previewKind, SnippetPreview, KIND, ext } from './Files.jsx';
import { attachmentSize } from './Attachments.jsx';

// The file viewer over the window. It shows images, PDFs (Chromium's viewer), Word, RTF, and ODT as HTML,
// text and code, and a Quick Look picture of other files. ← and → move between the files of the message; Esc closes.
export function Viewer() {
  const viewer = useStore(s => s.viewer);
  return viewer ? <ThreadContext.Provider value={viewer.threadId}><ViewerBody viewer={viewer} /></ThreadContext.Provider> : null;
}

const close = () => set({ viewer: null });

function ViewerBody({ viewer }) {
  const { threadId, files, index } = viewer;
  const file = files[index];
  const [view, setView] = useState(null);
  const box = useRef(null);
  useEffect(() => {
    let live = true;
    setView(null);
    if (file.data) setView({ kind: 'image', data: `data:${file.mediaType};base64,${file.data}` });
    else call('files:view', threadId, file.path).then(v => { if (live) setView(v); }, error => { if (live) setView({ kind: 'error', message: String(error?.message || error).replace(/^Error invoking remote method '[^']+': (Error: )?/, '') }); });
    return () => { live = false; };
  }, [threadId, file.path, file.data]);
  // Reads the store, so two quick key presses move two files.
  const go = step => set(s => ({ viewer: s.viewer && { ...s.viewer, index: (s.viewer.index + step + files.length) % files.length } }));
  // The viewer itself starts with the focus, so ← and → work at once. It goes back to the tile that opened the viewer.
  useLayoutEffect(() => { box.current.focus(); }, []);
  useModal(box, close, { back: viewer.back });
  const onKey = e => {
    if (e.key === 'Escape') { e.preventDefault(); e.stopPropagation(); close(); }
    if (files.length > 1 && (e.key === 'ArrowLeft' || e.key === 'ArrowRight')) { e.preventDefault(); go(e.key === 'ArrowLeft' ? -1 : 1); }
  };
  const bytes = attachmentSize(file);
  const meta = [KIND[ext(file.name)] || ext(file.name).toUpperCase(), bytes != null ? formatSize(bytes) : ''].filter(Boolean).join(' · ');
  return (
    <div className="viewer" role="dialog" aria-modal="true" aria-label={file.name || 'Image'} tabIndex={-1} ref={box} onKeyDown={onKey}
      onMouseDown={e => { if (e.target === e.currentTarget || e.target.classList.contains('viewer-stage')) close(); }}>
      <header className="viewer-bar">
        <div className="viewer-title"><span className="viewer-name">{file.name || 'Image'}</span><span className="viewer-meta">{meta}{files.length > 1 ? ` · ${index + 1} of ${files.length}` : ''}</span></div>
        {file.path ? <Actions threadId={threadId} path={file.path} name={file.name} /> : null}
        <button className="icon-btn tip" data-tip="Close (Esc)" aria-label="Close" onClick={close}><X size={16} /></button>
      </header>
      <div className="viewer-stage">
        {files.length > 1 ? <button className="viewer-nav prev" aria-label="Previous file" onClick={() => go(-1)}><ChevronLeft size={20} /></button> : null}
        <Content key={file.path || index} view={view} file={file} threadId={threadId} />
        {files.length > 1 ? <button className="viewer-nav next" aria-label="Next file" onClick={() => go(1)}><ChevronRight size={20} /></button> : null}
      </div>
    </div>
  );
}

function Actions({ threadId, path, name }) {
  const [copied, setCopied] = useState(false);
  const act = (channel, done) => async () => { try { done?.(await call(channel, threadId, path)); } catch (error) { toast(error); } };
  const button = (label, Icon, onClick) => <button className="icon-btn tip" data-tip={label} aria-label={label} onClick={onClick}><Icon size={15} /></button>;
  return (
    <div className="viewer-actions">
      {button('Quick Look', Eye, act('files:preview'))}
      {button(copied ? 'Copied' : 'Copy', copied ? Check : Copy, act('files:copy', () => { toast(`${name} copied to the clipboard`); setCopied(true); setTimeout(() => setCopied(false), 1400); }))}
      {button('Download', Download, act('files:save-copy', saved => saved && toast(`Saved to ${saved}`)))}
      {button('Open with default app', ExternalLink, act('files:open'))}
      {button('Show in Finder', FolderOpen, act('files:reveal'))}
    </div>
  );
}

// textutil's HTML has no page margin.
const PAGE_MARGIN = '<style>body { margin: 32px 40px; }</style>';

function Highlight({ text, line }) {
  const mark = useRef(null);
  useEffect(() => { mark.current?.scrollIntoView({ block: 'center' }); }, [line, text]);
  const lines = text.split('\n');
  if (line > lines.length) return <div className="viewer-note">Line {line} is outside this preview.</div>;
  return <pre className="viewer-text">{lines.slice(0, line - 1).join('\n')}{line > 1 && '\n'}
    <mark ref={mark} aria-label={'Line ' + line}>{lines[line - 1] || ' '}</mark>{line < lines.length && '\n'}{lines.slice(line).join('\n')}</pre>;
}

function Content({ view, file, threadId }) {
  const [zoom, setZoom] = useState(false);
  if (!view) return <div className="viewer-note muted">Loading…</div>;
  if (view.kind === 'image') return (
    <div className={`viewer-scroll ${zoom ? 'zoom' : ''}`}>
      <button className="viewer-zoom" aria-pressed={zoom} aria-label={`${file.name || 'Attached image'}, actual size`} title={zoom ? 'Fit to window' : 'Actual size'} onClick={() => setZoom(!zoom)}>
        <img className="viewer-image" src={view.data} alt="" />
      </button>
    </div>
  );
  if (view.kind === 'pdf') return view.url ? <div className="viewer-page pdf"><iframe src={view.url} title={file.name} /></div> : <PdfFrame data={view.data} name={file.name} />;
  // Scripts stay off in documents. The page inherits Orin's policy, so it cannot load anything from outside.
  if (view.kind === 'html') return <div className="viewer-page"><iframe sandbox="" srcDoc={PAGE_MARGIN + view.html} title={file.name} /></div>;
  if (view.kind === 'text') {
    if (file.line) return <div className="viewer-page text"><Highlight text={view.text} line={file.line} /></div>;
    const kind = previewKind(file.name);
    return <div className="viewer-page text">{kind ? <SnippetPreview kind={kind} text={view.text} /> : <pre className="viewer-text">{view.text}</pre>}</div>;
  }
  if (view.kind === 'error') return <div className="viewer-note"><span className="danger">{view.message}</span></div>;
  const Icon = fileIcon(file.name);
  const quickLook = () => call('files:preview', threadId, file.path).catch(toast);
  return (
    <div className="viewer-note">
      {view.kind === 'picture' ? <img className="viewer-picture" src={view.data} alt={`First page of ${file.name}`} /> : <Icon size={40} strokeWidth={1.4} />}
      <p className="muted">{view.kind === 'picture' ? 'This is a picture of the first page. Quick Look shows the whole file.' : 'Orin cannot show this file.'}</p>
      <button className="btn" onClick={quickLook}><Eye size={14} /> Open in Quick Look</button>
    </div>
  );
}

// The PDF goes in as a blob URL, so it never leaves the window and needs no file access.
function PdfFrame({ data, name }) {
  const [url, setUrl] = useState(null);
  useEffect(() => {
    const bytes = Uint8Array.from(atob(data), c => c.charCodeAt(0));
    const next = URL.createObjectURL(new Blob([bytes], { type: 'application/pdf' }));
    setUrl(next);
    return () => URL.revokeObjectURL(next);
  }, [data]);
  return <div className="viewer-page pdf">{url ? <iframe src={url} title={name} /> : null}</div>;
}
