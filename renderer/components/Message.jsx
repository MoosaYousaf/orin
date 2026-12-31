import { TurnAgents } from './TurnAgents.jsx';
import { MentionChip } from './MentionChip.jsx';
import { ReplyLink, transform } from './ReplyLink.jsx';
import { linkReferences } from '../reply-links.mjs';
import { mentionLinks } from '../mention-links.mjs';
import { orderedListMarkerWidth } from '../list-indent.mjs';
import { blocksFor } from '../artifact-state.mjs';
import { ReplyBlock } from './Artifacts.jsx';
import { saveAsSkill } from './SkillReview.jsx';
import { DetailsQuery } from './FindBar.jsx';
import { review, reviewText, TEST_LABEL } from '../review.mjs';
import { createContext, useContext, memo, useMemo, useState, useRef, useLayoutEffect, useEffect } from 'react';
import Markdown from 'react-markdown';
import remarkGfm from 'remark-gfm';
import { ChevronRight, Check, Copy, BookPlus, Bookmark, Wrench, CircleAlert, Ban, Clock, GitBranch, RotateCcw, Pencil, Download, Eye, Code, Play } from 'lucide-react';
import { Working } from './Mark.jsx';
import { Attachments } from './Attachments.jsx';
import { FileCard, ToolFiles, ExportMenu, exportText, snippetName, previewKind, SnippetPreview, LABELS } from './Files.jsx';
import { listKeys, useReturnFocus } from '../focus.js';
import { notesText } from './useAutomation.js';
import { useStore, answerApproval, answerQuestion, guard, call, openAgents, toast, copyText } from '../store.js';

const plugins = [remarkGfm, linkReferences];
const ArtifactContext = createContext(false);
// In the conversation of an agent's run: { live, memory }. memory is what main saved from this reply. Null elsewhere.
const NotesContext = createContext(null);
const NOTES = 'orin-memory';
const withoutNotes = text => text.replace(/^```orin-memory[ \t]*\r?\n[\s\S]*?(?:^```[ \t]*\r?$|(?![\s\S]))/gm, '').trimEnd();

// One line in place of the block with which an agent writes its notes.
function NotesLine({ live, memory }) {
  if (!memory) return <p className="msg-note">{live ? 'Writing notes…' : 'Notes not saved'}</p>;
  return <p className="msg-note"><button className={memory.problem ? 'warn' : ''} onClick={() => openAgents('memory', memory.agentId)}>{notesText(memory) || 'No new notes'}</button></p>;
}

// A fenced code block with its own bar: the language or file name, Preview for HTML, SVG, Markdown, and CSV,
// Download as a file, and Copy. The text comes from the Markdown tree, so it is exact.
const hastText = node => (node?.type === 'text' ? node.value : (node?.children || []).map(hastText).join(''));
const languageOf = code => [].concat(code?.properties?.className || []).find(c => String(c).startsWith('language-'))?.slice(9) || '';
function Block(props) {
  const notes = useContext(NotesContext);
  return notes && languageOf(props.node?.children?.find(c => c.tagName === 'code')) === NOTES ? <NotesLine {...notes} /> : <CodeBlock {...props} />;
}
function CodeBlock({ node, children, ...props }) {
  const code = node?.children?.find(c => c.tagName === 'code');
  const language = languageOf(code);
  const text = hastText(code).replace(/\n$/, '');
  const name = snippetName(language, code?.data?.meta || '', text);
  const artifact = useContext(ArtifactContext);
  const kind = previewKind(name);
  const [copied, setCopied] = useState(false);
  // Diagrams open drawn, as in Claude; other previews open on request.
  const [preview, setPreview] = useState(kind === 'mermaid');
  const [open, setOpen] = useState(false);
  const copy = async () => { if (await copyText(text, 'Code')) { setCopied(true); setTimeout(() => setCopied(false), 1400); } };
  const named = !name.startsWith('snippet.');
  const extension = name.split('.').pop();
  const download = () => exportText({ name, text, raw: true });
  // Only a block with a file name is a deliverable file and collapses to a card. An unnamed block (an email,
  // a message, a command to copy) stays open, so its text shows without a click.
  const card = artifact && named;
  return (
    <>
    {card ? <FileCard key={`${name}:${text}`} file={{ name, content: text, size: new TextEncoder().encode(text).length }} onPreview={() => setOpen(value => !value)} /> : null}
    {(!card || open || kind === 'mermaid') ? (
    <div className="code-block">
      <div className="code-bar">
        <span className="code-lang">{named ? name : LABELS[extension] || language || 'Text'}</span>
        {kind === 'html' ? <button className="code-btn tip tip-end" onClick={() => call('snippet:run', text, name).catch(toast)} data-tip="Run with JavaScript in its own window"><Play size={13} /> Run</button> : null}
        {kind ? <button className={`code-btn ${preview ? 'on' : ''}`} onClick={() => setPreview(!preview)} aria-pressed={preview}>{preview ? <><Code size={13} /> Code</> : <><Eye size={13} /> Preview</>}</button> : null}
        <button className="code-btn tip tip-end" onClick={download} aria-label={`Download ${name}`} data-tip={`Download ${name}`}><Download size={13} /></button>
        <button className="code-btn tip tip-end" onClick={copy} aria-label="Copy code" data-tip={copied ? 'Copied' : 'Copy code'}>{copied ? <Check size={13} /> : <Copy size={13} />}</button>
      </div>
      {preview ? <SnippetPreview interactive kind={kind} text={text} /> : <pre {...props}>{children}</pre>}
    </div>
    ) : null}
    </>
  );
}
function MentionNode({ 'data-mention': mention, 'data-connection': connectionId, children }) {
  const connections = useStore(s => s.app?.connections);
  const connection = connections?.find(c => c.id === connectionId);
  const text = typeof children === 'string' ? children : Array.isArray(children) ? children.join('') : String(children ?? '');
  return <MentionChip mention={mention} text={text} connection={connection} />;
}
function OrderedList({ node, style, ...props }) {
  return <ol {...props} style={{ ...style, '--list-marker-width': orderedListMarkerWidth(node) }} />;
}
const markdownComponents = { pre: Block, a: ReplyLink, ol: OrderedList };
const mentionComponents = { ...markdownComponents, 'orin-mention': MentionNode };

const Prose = memo(function Prose({ text, artifacts = false, mentions = null }) {
  const remarkPlugins = useMemo(() => (mentions?.length ? [remarkGfm, linkReferences, [mentionLinks, mentions]] : plugins), [mentions]);
  return <ArtifactContext.Provider value={artifacts}><div className="prose"><Markdown remarkPlugins={remarkPlugins} components={mentions?.length ? mentionComponents : markdownComponents} urlTransform={transform}>{text}</Markdown></div></ArtifactContext.Provider>;
});

function Thinking({ text, live }) {
  const [open, setOpen] = useDisclosure(text);
  return (
    <div className={`thinking ${open ? 'open' : ''}`}>
      <button className="disclosure" aria-expanded={open} onClick={() => setOpen(!open)}><ChevronRight size={13} />{live ? 'Thinking…' : 'Thought process'}</button>
      {open ? <div className="thinking-body">{text}</div> : null}
    </div>
  );
}

const show = value => (typeof value === 'string' ? value : JSON.stringify(value, null, 2));
function useDisclosure(text, output) {
  const [manual, setManual] = useState(false);
  const [dismissed, setDismissed] = useState('');
  const details = useContext(DetailsQuery);
  const matches = query => String(text || '').toLowerCase().includes(query) || (output !== undefined && show(output).toLowerCase().includes(query));
  useEffect(() => { setDismissed(''); }, [details]);
  return [manual || !!(details && dismissed !== details && matches(details)), next => {
    setManual(next);
    setDismissed(next ? '' : details);
  }];
}
const statusIcon = { running: null, pending: <Clock size={13} />, done: <Check size={13} />, error: <CircleAlert size={13} />, denied: <Ban size={13} /> };
const statusLabel = { running: 'Running', pending: 'Waiting for approval', done: 'Done', error: 'Failed', denied: 'Declined' };

function ToolCall({ part, live }) {
  const input = part.input && Object.keys(part.input).length !== 0 ? show(part.input) : '';
  const [open, setOpen] = useDisclosure(input, part.output);
  const preview = typeof part.input === 'string' ? part.input : part.input?.command || part.input?.query || part.input?.path || part.input?.file_path || '';
  return <>
    <div className={`tool tool-${part.status}`}>
      <button className="tool-head" aria-expanded={open} onClick={() => setOpen(!open)}>
        <ChevronRight size={13} className="chev" />
        <Wrench size={13} />
        <span className="tool-name">{part.server ? `${part.server} · ` : ''}{part.name}</span>
        {preview ? <code className="tool-preview">{String(preview).slice(0, 120)}</code> : null}
        <span className="tool-status" role="img" aria-label={statusLabel[part.status]} title={statusLabel[part.status]}>{part.status === 'running' ? <span className="mini-spin" /> : statusIcon[part.status]}</span>
      </button>
      {open ? (
        <div className="tool-body">
          {input ? <><div className="tool-label">Input</div><pre>{input}</pre></> : null}
          {part.output !== undefined ? <><div className="tool-label">{part.status === 'error' ? 'Error' : 'Output'}</div><pre>{show(part.output)}</pre></> : null}
        </div>
      ) : null}
    </div>
    {!live ? <ToolFiles part={part} /> : null}
  </>;
}

function Approval({ request }) {
  const act = decision => guard(() => answerApproval(request.id, decision));
  if (request.kind === 'sign-in') return (
    <div className="approval" role="group" aria-label="Connector sign-in">
      <div className="approval-title"><strong>{request.server}</strong> needs you to sign in.</div>
      <div className="approval-detail">Sign in opens its page in your browser. The reply continues after you approve. Skip continues without {request.server}.</div>
      <div className="approval-actions">
        <button className="btn" onClick={act('deny')}>Skip</button>
        <button className="btn primary" onClick={act('allow')}>Sign in</button>
      </div>
    </div>
  );
  return (
    <div className="approval" role="group" aria-label="Tool approval">
      <div className="approval-title">Allow <strong>{request.server}</strong> to run <code>{request.tool}</code>?</div>
      {request.description ? <div className="approval-detail">{request.description}</div> : null}
      {request.blockedPath ? <div className="approval-detail">Path: <code>{request.blockedPath}</code></div> : null}
      <pre className="approval-input">{show(request.input)}</pre>
      <div className="approval-actions">
        <button className="btn" onClick={act('deny')}>Deny</button>
        <button className="btn" onClick={act('always')}>Always allow {request.tool} in this chat</button>
        <button className="btn primary" onClick={act('allow')}>Allow once</button>
      </div>
    </div>
  );
}

// Questions from the model. Each question takes one option (or several with multiSelect), or the user's own text.
function Question({ request }) {
  const [picked, setPicked] = useState({}); // question id -> labels
  const [other, setOther] = useState({}); // question id -> typed answer
  const toggle = (q, label) => setPicked(p => {
    const now = p[q.id] || [];
    return { ...p, [q.id]: q.multiSelect ? (now.includes(label) ? now.filter(l => l !== label) : [...now, label]) : [label] };
  });
  const answers = Object.fromEntries(request.questions.map(q => [q.id, [...(picked[q.id] || []), ...(other[q.id]?.trim() ? [other[q.id].trim()] : [])].slice(0, q.multiSelect ? 99 : 1)]));
  const ready = request.questions.every(q => answers[q.id].length);
  const send = value => guard(() => answerQuestion(request.id, value))();
  return (
    <div className="question" role="group" aria-label="Questions from the model">
      {request.questions.map(q => (
        <fieldset key={q.id} className="question-item">
          <legend>{q.header ? <span className="question-header">{q.header}</span> : null}{q.question}</legend>
          <div className="question-options">
            {q.options.map(o => (
              <button key={o.label} className={`question-option ${(picked[q.id] || []).includes(o.label) ? 'on' : ''}`} aria-pressed={(picked[q.id] || []).includes(o.label)} onClick={() => { toggle(q, o.label); if (!q.multiSelect) setOther(t => ({ ...t, [q.id]: '' })); }}>
                <strong>{o.label}</strong>{o.description ? <span>{o.description}</span> : null}
              </button>
            ))}
          </div>
          <input className="question-other" aria-label={`Your own answer: ${q.question}`} placeholder={q.multiSelect ? 'Add your own answer' : 'Or type your own answer'} value={other[q.id] || ''}
            onChange={e => { const value = e.target.value; setOther(t => ({ ...t, [q.id]: value })); if (!q.multiSelect && value) setPicked(p => ({ ...p, [q.id]: [] })); }} />
        </fieldset>
      ))}
      <div className="approval-actions">
        <button className="btn" onClick={() => send(null)}>Skip</button>
        <button className="btn primary" disabled={!ready} onClick={() => send(answers)}>Send answers</button>
      </div>
    </div>
  );
}

function ReplyText({ part, index, messageIndex, live, interrupted, artifacts }) {
  const blocks = blocksFor(part);
  if (!blocks.length) return <Prose text={part.text} artifacts={artifacts} />;
  const children = [];
  let cursor = 0;
  const prose = end => {
    if (end > cursor) children.push(<Prose key={'text-' + cursor} text={part.text.slice(cursor, end)} artifacts={artifacts} />);
  };
  for (const block of blocks) {
    prose(block.start);
    if (interrupted || block.kind === 'invalid' || (!live && !block.complete)) {
      children.push(<pre key={block.start} className="artifact-source">{part.text.slice(block.start, block.end)}</pre>);
    } else {
      children.push(<ReplyBlock key={block.start} block={block} part={index} messageIndex={messageIndex} live={live} />);
    }
    cursor = block.end;
  }
  prose(part.text.length);
  return children;
}

function Parts({ parts, live, artifacts = false, messageIndex, interrupted, mentions = null }) {
  return parts.map((part, i) => {
    if (part.type === 'text') {
      if (!part.text) return null;
      if (!live && messageIndex == null) return <Prose key={i} text={part.text} artifacts={artifacts} mentions={mentions} />;
      return <ReplyText key={i} part={part} index={i} messageIndex={messageIndex} live={live} interrupted={interrupted} artifacts={artifacts} />;
    }
    if (part.type === 'thinking') return <Thinking key={i} text={part.text} live={live && i === parts.length - 1} />;
    if (part.type === 'tool') return <ToolCall key={part.id || i} part={part} live={live} />;
    if (part.type === 'file') return <FileCard key={part.path} file={part} />;
    if (part.type === 'image') return <img key={i} className="msg-image" src={`data:${part.mediaType};base64,${part.data}`} alt={part.name || 'Attached image'} />;
    return null;
  });
}

// Rewind choices follow Claude Code: the conversation, the files, or both. Files need a checkpoint (Git workspaces).
function RewindMenu({ message, onRewind, close }) {
  const pick = options => { close(); onRewind(message, options); };
  const box = useRef(null);
  const back = useReturnFocus(true);
  useLayoutEffect(() => { box.current.opener = back.current; box.current.querySelector('button').focus(); }, []);
  const keys = e => {
    if (e.key === 'Escape') { e.preventDefault(); e.stopPropagation(); close(); }
    else if (e.key === 'Tab') close();
    else listKeys(e, box.current);
  };
  return (
    <div className="rewind-menu" role="menu" aria-label="Rewind" ref={box} onKeyDown={keys} onMouseLeave={close}>
      <button role="menuitem" onClick={() => pick({ conversation: true })}>Rewind conversation<span>Remove this message and the replies after it.</span></button>
      {message.checkpoint ? <>
        <button role="menuitem" onClick={() => pick({ conversation: true, code: true })}>Rewind conversation and code<span>Also return the workspace files to how they were before this message.</span></button>
        <button role="menuitem" onClick={() => pick({ conversation: false, code: true })}>Restore code only<span>Keep the conversation. Return the files.</span></button>
      </> : <div className="rewind-note">No file checkpoint. Code rewind needs a Git workspace.</div>}
    </div>
  );
}

const textOf = message => message.parts.filter(p => p.type === 'text').map(p => p.text).join('\n\n');

// An icon button whose name shows in a tooltip on hover.
function Action({ label, onClick, children, menu }) {
  return <button className="msg-action tip" aria-label={label} data-tip={label} aria-haspopup={menu === undefined ? undefined : 'menu'} aria-expanded={menu} onClick={onClick}>{children}</button>;
}

function DownloadAction({ text }) {
  const [anchor, setAnchor] = useState(null);
  return <>
    <Action label="Download" menu={!!anchor} onClick={e => setAnchor(e.currentTarget.getBoundingClientRect())}><Download size={14} /></Action>
    {anchor ? <ExportMenu text={text} anchor={anchor} onClose={() => setAnchor(null)} /> : null}
  </>;
}

function CopyAction({ text }) {
  const [copied, setCopied] = useState(false);
  const copy = async () => { if (await copyText(text, 'Message')) { setCopied(true); setTimeout(() => setCopied(false), 1400); } };
  return <Action label={copied ? 'Copied' : 'Copy'} onClick={copy}>{copied ? <Check size={14} /> : <Copy size={14} />}</Action>;
}

// Editing a message replaces it and everything after it, then sends the new text.
function EditBox({ message, onSave, onCancel }) {
  const [text, setText] = useState(textOf(message));
  const box = useRef(null);
  // The box grows with the text, wrapped lines included, so a long message does not open in two rows.
  useLayoutEffect(() => {
    const el = box.current;
    if (!el) return;
    el.style.height = 'auto';
    el.style.height = `${el.scrollHeight + 2}px`;
  }, [text]);
  useLayoutEffect(() => { const el = box.current; el?.setSelectionRange(el.value.length, el.value.length); }, []);
  const save = () => { if (text.trim()) onSave(message, text.trim()); };
  return (
    <div className="edit-box">
      <textarea ref={box} autoFocus aria-label="Edit message" value={text} rows={2} onChange={e => setText(e.target.value)}
        onKeyDown={e => { if (e.key === 'Enter' && !e.shiftKey) { e.preventDefault(); save(); } if (e.key === 'Escape') onCancel(); }} />
      <div className="edit-actions">
        <span className="hint">The replies after this message are replaced.</span>
        <button className="btn" onClick={onCancel}>Cancel</button>
        <button className="btn primary" disabled={!text.trim()} onClick={save}>Send</button>
      </div>
    </div>
  );
}

// How the Overseer chose the model of a reply.
const ROUTE_BY = { same: 'Same kind of task, so the model stayed the same (no router call).', router: 'The router model chose this model.', rules: 'Orchestaff\'s fixed rules chose this model.' };

function SkillTrialResult({ trial, threadId, busy }) {
  const [status, setStatus] = useState(null);
  const [pending, setPending] = useState(false);
  useEffect(() => {
    let live = true;
    call('skills:trial-status', trial.id, threadId).then(value => { if (live) setStatus(value); }, () => {});
    return () => { live = false; };
  }, [trial.id, threadId]);
  const decide = guard(async action => {
    setPending(true);
    try {
      if (action === 'dismiss') await call('skills:trial-dismiss', trial.id, threadId);
      else {
        const name = await call('skills:trial-keep', trial.id, threadId, action === 'global');
        toast('Installed ' + name + (action === 'global' ? ' for all workspaces.' : ' in this workspace.'));
      }
      setStatus('done');
    } finally { setPending(false); }
  });
  return <div className="skill-trial-result">
    <strong>Tried {trial.name}</strong>
    {status === 'complete' && <div>
      <button className="btn sm" disabled={busy || pending} onClick={() => decide('here')}>Keep in this workspace</button>
      <button className="btn sm" disabled={busy || pending} onClick={() => decide('global')}>Keep in all workspaces</button>
      <button className="btn sm" disabled={pending} onClick={() => decide('dismiss')}>Dismiss</button>
    </div>}
  </div>;
}

export const Message = memo(function Message({ message, messageIndex, thread, turn, modelLabel, onBranch, onRewind, onEdit, onSignIn, busy }) {
  const [menu, setMenu] = useState(false);
  const [editing, setEditing] = useState(false);
  if (message.role === 'user') {
    // Attached files and images show as tiles above the bubble. @ mentions are workspace files and stay cards.
    const tiles = message.parts.filter(p => p.type === 'image' || (p.type === 'file' && !p.mention));
    const rest = message.parts.filter(p => !tiles.includes(p) && !(p.type === 'text' && !p.text));
    if (editing) return <article className="msg user" data-message-id={message.id}><EditBox message={message} onCancel={() => setEditing(false)} onSave={(m, text) => { setEditing(false); onEdit(m, text); }} /></article>;
    return (
      <article className="msg user" data-message-id={message.id}>
        {message.artifactLabel && <div className="msg-note">{message.artifactLabel}</div>}
        {tiles.length ? <Attachments files={tiles} /> : null}
        {rest.length ? <div className="user-bubble"><Parts parts={rest} mentions={message.mentions?.length ? message.mentions : null} /></div> : null}
        <div className="msg-actions">
          <CopyAction text={textOf(message)} />
          {!busy ? <Action label="Edit" onClick={() => setEditing(true)}><Pencil size={14} /></Action> : null}
          {!busy ? <Action label="Rewind" menu={menu} onClick={() => setMenu(!menu)}><RotateCcw size={14} /></Action> : null}
          <Action label="Branch" onClick={() => onBranch(message)}><GitBranch size={14} /></Action>
          {textOf(message).trim() ? <Action label="Save as prompt" onClick={() => call('prompts:add', 'saved', textOf(message)).then(() => toast('Saved to the prompt library.'), toast)}><Bookmark size={14} /></Action> : null}
          {menu ? <RewindMenu message={message} onRewind={onRewind} close={() => setMenu(false)} /> : null}
        </div>
      </article>
    );
  }
  const shown = thread?.automation ? withoutNotes(textOf(message)) : textOf(message);
  return (
    <article className="msg assistant" data-message-id={message.id}>
      {message.woke ? <div className="msg-note">{message.woke.checkIn ? 'Check-in: background tasks still run after 30 quiet minutes.' : message.woke.notices?.length ? message.woke.notices.join(' · ') : 'A background task ended.'}</div> : null}
      <div className="msg-meta">{modelLabel}{message.route?.effort ? ` · ${message.route.effort}` : ''}{message.stopped ? ' · stopped' : ''}
        {message.route ? <span className="msg-route" title={ROUTE_BY[message.route.by]}> · Overseer: {message.route.reason}</span> : null}</div>
      <NotesContext.Provider value={thread?.automation ? { memory: message.memory } : null}>
        <Parts parts={message.parts} artifacts={!message.stopped && !message.error}
          messageIndex={message.role === 'assistant' && !message.compact ? messageIndex : null}
          interrupted={message.stopped || message.error} />
      </NotesContext.Provider>
      {message.error ? <div className="msg-error"><CircleAlert size={14} /><span>{message.error}</span>
        {message.signIn && onSignIn && !busy ? <SignInButton onSignIn={() => onSignIn(message)} /> : null}
        {message.signInCommand ? <span className="sign-in-command">Run <code>{message.signInCommand}</code> in Terminal. <button className="btn" onClick={() => copyText(message.signInCommand, 'Sign-in command')}>Copy command</button></span> : null}</div> : null}
      {!message.parts.length && !message.error ? <div className="muted">No response.</div> : null}
      <RunReview parts={message.parts} />
      {thread?.runId && turn ? <TurnAgents threadId={thread.id} turn={turn} /> : null}
      {message.skillTrial && thread && <SkillTrialResult trial={message.skillTrial} threadId={thread.id} busy={busy} />}
      {message.usedSkills?.length > 0 && <div className="msg-note">Used {message.usedSkills.length === 1 ? 'skill' : 'skills'} · {message.usedSkills.map(s => s.name + (s.inferred ? ' (inferred)' : '')).join(', ')}</div>}
      {message.ship ? <div className="msg-note">This is the handoff. Choose Ship again to open it.</div> : null}
      {message.compact ? <div className="msg-note">Earlier turns are summarized. From here the model sees this summary and the turns after it.</div> : null}
      {message.notes?.map((note, i) => <div key={i} className="msg-note">{note}</div>)}
      {textOf(message) || message.duration ? <div className="msg-actions start">
        {message.duration ? <span className="msg-time">Worked for {elapsed(Math.max(1000, message.duration))}</span> : null}
        {textOf(message) ? <><CopyAction text={shown} /><DownloadAction text={shown} />
          {thread && !busy && !message.error && <Action label="Save as skill" onClick={() => saveAsSkill(thread, message.id)}><BookPlus size={14} /></Action>}</> : null}</div> : null}
    </article>
  );
});

// One closed line under a reply that used tools: files changed, commands, and the test result. Color only for the
// test result. A click lists the files and commands.
function RunReview({ parts }) {
  const [open, setOpen] = useState(false);
  const result = review(parts);
  const base = reviewText({ ...result, testState: '' });
  if (!base && !result.testState) return null;
  return (
    <div className={`run-review ${open ? 'open' : ''}`}>
      <button className="disclosure" aria-expanded={open} onClick={() => setOpen(!open)}><ChevronRight size={13} />
        <span>{base}</span>
        {result.testState ? <span className={`run-tests ${result.testState.replace(' ', '-')}`}>{base ? '· ' : ''}Tests: {TEST_LABEL[result.testState]}</span> : null}
      </button>
      {open ? <div className="run-review-body">
        {result.files.map(f => <div key={f} className="run-file">{f}</div>)}
        {result.commands.map((c, i) => <div key={i} className={`run-command ${c.failed ? 'failed' : ''}`}><code>{c.command}</code>{c.failed ? ' · failed' : ''}</div>)}
      </div> : null}
    </div>
  );
}

// The CLI's sign-in can take minutes in the browser, so the button shows that it waits.
function SignInButton({ onSignIn }) {
  const [waiting, setWaiting] = useState(false);
  const click = async () => { setWaiting(true); try { await onSignIn(); } finally { setWaiting(false); } };
  return <button className="btn primary msg-error-action" disabled={waiting} onClick={click}>{waiting ? 'Waiting for the browser…' : 'Sign in'}</button>;
}

// Elapsed time as Claude Code shows it: 42s, 1m 05s, 1h 02m.
export function elapsed(ms) {
  const s = Math.max(0, Math.floor(ms / 1000));
  if (s < 60) return `${s}s`;
  if (s < 3600) return `${Math.floor(s / 60)}m ${String(s % 60).padStart(2, '0')}s`;
  return `${Math.floor(s / 3600)}h ${String(Math.floor(s / 60) % 60).padStart(2, '0')}m`;
}

// The live status line: what the agent does now and for how long. A click opens its background work:
// the newest thinking and every tool call of this turn, kept scrolled to the end.
function Activity({ parts, startedAt, waiting }) {
  const [open, setOpen] = useState(false);
  const [now, setNow] = useState(Date.now());
  const body = useRef(null);
  useEffect(() => { const timer = setInterval(() => setNow(Date.now()), 1000); return () => clearInterval(timer); }, []);
  useLayoutEffect(() => { if (open && body.current) body.current.scrollTop = body.current.scrollHeight; }, [open, parts]);
  const steps = parts.filter(p => p.type === 'thinking' || p.type === 'tool');
  const tool = parts.findLast(p => p.type === 'tool' && p.status === 'running');
  const last = parts.at(-1);
  const label = waiting ? 'Waiting for you' : tool ? `Running ${tool.name}` : last?.type === 'thinking' || !parts.length ? 'Thinking' : 'Working';
  return (
    <div className={`activity ${open ? 'open' : ''}`}>
      <button className="activity-head" onClick={() => setOpen(!open)} aria-expanded={open} disabled={!steps.length} title={steps.length ? 'Show the background work' : undefined}>
        <Working label={label} />
        {startedAt ? <span className="activity-time">{elapsed(now - startedAt)}</span> : null}
        {steps.length ? <ChevronRight size={13} className="chev" /> : null}
      </button>
      {open ? (
        <div className="activity-body" ref={body}>
          {steps.map((p, i) => p.type === 'thinking'
            ? <div key={i} className="activity-thinking">{p.text}</div>
            : <div key={p.id || i} className={`activity-tool tool-${p.status}`}>
                <Wrench size={12} /><span className="tool-name">{p.name}</span>
                {(() => { const v = typeof p.input === 'string' ? p.input : p.input?.command || p.input?.query || p.input?.path || p.input?.file_path || p.input?.pattern || ''; return v ? <code>{String(v).slice(0, 160)}</code> : null; })()}
                <span className="tool-status" role="img" aria-label={statusLabel[p.status]}>{p.status === 'running' ? <span className="mini-spin" /> : statusIcon[p.status]}</span>
              </div>)}
        </div>
      ) : null}
    </div>
  );
}

const LIVE_NOTES = { live: true };
// Only this component re-renders while tokens stream in.
export function LiveMessage({ threadId, turn, modelLabel, automated }) {
  const parts = useStore(s => s.live[threadId]);
  const startedAt = useStore(s => s.started[threadId]);
  const approvals = useStore(s => s.approvals);
  if (!parts) return null;
  const mine = approvals.filter(a => a.threadId === threadId);
  return (
    <article className="msg assistant live">
      <div className="msg-meta">{modelLabel}</div>
      <NotesContext.Provider value={automated ? LIVE_NOTES : null}><Parts parts={parts} live /></NotesContext.Provider>
      {mine.map(a => (a.questions ? <Question key={a.id} request={a} /> : <Approval key={a.id} request={a} />))}
      <TurnAgents threadId={threadId} turn={turn} />
      <Activity parts={parts} startedAt={startedAt} waiting={mine.length > 0} />
    </article>
  );
}
