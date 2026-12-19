import { useEffect, useRef, useState } from 'react';
import Markdown from 'react-markdown';
import { askConfirm, call, getState, guard, setUi, toast, useStore } from '../store.js';

const validName = /^(?!-)(?!.*--)[a-z0-9-]{1,64}(?<!-)$/;
const size = n => n < 1024 ? n + ' B' : (n / 1024).toFixed(1) + ' KB';
// The review must not fetch images, follow links, execute HTML, or run code in a preview.
const plain = { img: ({ alt }) => <span>{alt || 'Image'}</span>, a: ({ children }) => <span>{children}</span> };

export const saveAsSkill = guard(async (thread, messageId) => {
  if (getState().ui.skillDraft) return;
  const model = thread.model || getState().app.connections.find(c => c.id === thread.connectionId)?.name || 'the current model';
  const ok = await askConfirm({ title: 'Save as skill?', confirmLabel: 'Generate draft',
    message: `Send recent conversation text${messageId ? ' through this reply' : ''} to ${model} for one model turn. This can use quota or API credit. You can edit and review the draft before installing it.` });
  if (!ok || getState().ui.skillDraft) return;
  setUi({ skillDraft: { loading: true } });
  try {
    const { text, share } = await call('skills:draft', thread.id, messageId);
    setUi({ skillDraft: { workspaceId: thread.workspaceId, text, share } });
  } catch (error) { setUi({ skillDraft: null }); throw error; }
});

export function SkillDraft() {
  const draft = useStore(s => s.ui.skillDraft);
  if (!draft) return null;
  if (draft.loading) return <div className="toast" role="status">Writing skill draft…</div>;
  return <SkillReview initial={draft} share={draft.share} workspaceId={draft.workspaceId} onClose={() => setUi({ skillDraft: null })} />;
}

function Editor({ text, setText, original, cancel, busy, review }) {
  const lines = text.split(/\r?\n/).flatMap((line, i) => /\b(Bash|Task|Read|Write|Edit|Glob|Grep|WebFetch|TodoWrite|AskUserQuestion)\b/.test(line) ? [i + 1] : []);
  const editor = useRef(null);
  const jump = line => {
    const input = editor.current;
    const rows = text.split('\n');
    const start = rows.slice(0, line - 1).reduce((n, row) => n + row.length + 1, 0);
    input.focus();
    input.setSelectionRange(start, start + rows[line - 1].length);
    input.scrollTop = Math.max(0, (line - 3) * 20);
  };
  return <>
    <div className="muted">{original ? 'Claude-specific settings and tool approvals were removed. Other files will be copied.' : 'Check the instructions and remove private details before installing.'}</div>
    <textarea ref={editor} className="skill-editor" aria-label="Edit SKILL.md" value={text} spellCheck={false} disabled={busy} onChange={e => setText(e.target.value)} />
    {lines.length > 0 && <div className="skill-flags">Check tool names on lines {lines.map(n => <button key={n} onClick={() => jump(n)}>{n}</button>)}</div>}
    <footer className="dialog-actions">
      <button className="btn" disabled={busy} onClick={cancel}>Cancel</button>
      <button className="btn primary" disabled={busy || !text.trim()} onClick={review}>Review skill</button>
    </footer>
  </>;
}

export function SkillReview({ initial, workspaceId, share, reload, onClose }) {
  const modal = useRef(null);
  const [item, setItem] = useState(initial);
  const [text, setText] = useState(initial.text);
  const editing = text != null && !item.stageId;
  const edit = text == null ? null : () => {
    call('skills:discard', item.stageId).catch(toast);
    setError('');
    setItem(initial);
  };
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  useEffect(() => {
    const dialog = modal.current;
    dialog.showModal();
    return () => dialog.close();
  }, []);
  const cancel = () => {
    if (busy) return;
    call('skills:discard', item.stageId).catch(toast);
    onClose();
  };
  const submit = async (options, index) => {
    setBusy(true);
    setError('');
    try {
      if (editing) setItem(await call('skills:review-draft', text, initial.original));
      else if (item.choices) setItem(await call('skills:choose', item.stageId, index));
      else {
        const name = await call('skills:install', item.stageId, workspaceId, options);
        await reload?.();
        onClose();
        toast(`${item.update ? 'Updated' : 'Installed'} ${name}.`);
      }
    } catch (e) { setError(e.message.replace(/^Error invoking remote method '[^']+': (Error: )?/, '')); }
    finally { setBusy(false); }
  };
  return (
    <dialog className="dialog skill-review" ref={modal} aria-labelledby="skill-review-title" onKeyDown={e => e.stopPropagation()} onCancel={e => { e.preventDefault(); cancel(); }}>
      <header className="dialog-title" id="skill-review-title">{editing ? 'Edit SKILL.md' : item.title || (item.update ? 'Review update' : 'Review skill')}</header>
      {editing ? <Editor text={text} setText={setText} original={initial.original} cancel={cancel} busy={busy} review={() => submit()} /> : item.choices ? <>
        <div className="skill-scroll">{item.choices.map((label, i) => <button className="btn" disabled={busy} key={i} onClick={() => submit(null, i)}>{label}</button>)}</div>
        <div className="dialog-actions"><button className="btn" disabled={busy} onClick={cancel}>Cancel</button></div>
      </> : <ReviewDetails edit={edit} item={item} share={share} busy={busy} cancel={cancel} submit={submit} />}
      {busy && <div role="status">Preparing skill…</div>}
      {error && <div className="hint warn" role="alert">{error}</div>}
    </dialog>
  );
}

function ReviewDetails({ edit, item, share, busy, cancel, submit }) {
  const [name, setName] = useState(item.name);
  const [allow, setAllow] = useState({ tools: [] });
  const [preview, setPreview] = useState(null);
  const [all, setAll] = useState(false);
  const { source, update } = item;
  const issues = item.problems.filter(problem => !problem.startsWith('The name ') && problem !== 'SKILL.md has no name.');
  const blocked = !validName.test(name) || issues.length || (item.code.length && !allow.code) || (item.commands && !allow.commands);
  const toggle = (key, label) => <label><input type="checkbox" checked={!!allow[key]} onChange={e => setAllow({ ...allow, [key]: e.target.checked })} />{label}</label>;
  return <>
    <div className="skill-scroll">
      <div className="skill-origin">{source.kind === 'github' ? <>
        <strong>{source.repo}</strong> / {source.subdir || 'repository root'} · {source.ref}
        <div>Commit <code>{source.commit}</code></div>
        {item.previousCommit && <div>Installed <code>{item.previousCommit}</code></div>}
      </> : source.path || (source.original ? `Portable copy of ${source.original}` : 'Conversation draft')}{source.folder && source.folder !== '.' && <div>{source.folder}</div>}</div>
      <label className="skill-rename">Skill name<input aria-label="Skill name" value={name} disabled={!!update} onChange={e => setName(e.target.value)} /></label>
      {!validName.test(name) && <div className="hint warn">Use 1–64 lowercase letters, digits or single hyphens between words.</div>}
      {item.folderName && item.folderName !== name && <div className="muted">The folder “{item.folderName}” will be installed as “{name}”.</div>}
      {issues.map(issue => <div className="hint warn" key={issue}>{issue}</div>)}
      <div className="muted">Claude Code, Codex and Antigravity load this skill directly. API and local models can use /{name} or the catalog when enabled.{item.code.length > 0 && ' API models can read scripts but cannot run them.'}</div>
      {update ? <div>Keep current scope · {item.priorScope.all ? 'All workspaces with existing exceptions' : item.priorScope.workspaces.length + ' workspaces'}</div> :
        <label>Install in<select aria-label="Install in" value={all ? 'all' : 'here'} onChange={e => setAll(e.target.value === 'all')}>
          <option value="here">This workspace</option><option value="all">All workspaces</option>
        </select></label>}
      {share && all && <div className="hint warn">Terminal sharing will also place personal copies.</div>}
      {item.diff && <details open><summary>Upstream changes</summary><pre>{item.diff}</pre></details>}
      {item.localDiff && <details open><summary>Local changes that will be replaced</summary><pre>{item.localDiff}</pre></details>}
      <section>
        <strong>Permissions and findings</strong>
        {item.code.length > 0 && toggle('code', 'I reviewed the included code and executable files.')}
        {item.commands && toggle('commands', 'Allow commands to run when Claude Code loads this skill.')}
        {item.hooks && toggle('hooks', 'Keep Claude Code hooks')}
        {item.tools.map((tool, i) => <label key={i}><input type="checkbox" checked={allow.tools.includes(i)} onChange={e => setAllow({ ...allow, tools: e.target.checked ? [...allow.tools, i] : allow.tools.filter(t => t !== i) })} />Pre-approve {tool}</label>)}
        {(item.tools.length > 0 || item.hooks) && <div className="muted">Unchecked hooks and tool permissions are removed from the installed copy.</div>}
        {item.changes.map(change => <div key={change}>{change}</div>)}
        {item.flags.map(flag => <div className="hint warn" key={flag}>Check this · {flag}</div>)}
        <div className="muted">Automated checks can miss unsafe instructions. Only install skills from sources you trust.</div>
      </section>
      <details open><summary>Files · {item.files.length}</summary>
        {item.files.map((f, i) => <div key={f.rel}>
          <button className="skill-file" aria-expanded={preview?.index === i} onClick={async () => {
            if (preview?.index === i) return setPreview(null);
            try { setPreview({ index: i, text: await call('skills:stage-file', item.stageId, i) }); }
            catch (error) { setPreview({ index: i, text: error.message }); }
          }}><code>{f.rel}{f.executable && ' (executable)'}</code><span>{size(f.size)}</span></button>
          {preview?.index === i && <pre>{preview.text}</pre>}
        </div>)}
      </details>
      <details><summary>Original SKILL.md</summary><pre>{item.raw}</pre></details>
      <article className="prose"><Markdown skipHtml components={plain}>{item.body}</Markdown></article>
    </div>
    <footer className="dialog-actions">
      <button className="btn" disabled={busy} onClick={cancel}>Cancel</button>
      {edit && <button className="btn" disabled={busy} onClick={edit}>Edit draft</button>}
      <button className="btn primary" disabled={busy || !!blocked} onClick={() => submit({ name, allow, all })}>{update ? 'Update' : 'Install'}</button>
    </footer>
  </>;
}
