import { useEffect, useState } from 'react';
import { Globe, Pencil, Plus, Trash2 } from 'lucide-react';
import { askConfirm, call, errorText, openThread, useStore } from '../store.js';
import { when } from './useAutomation.js';
import { Select } from './Select.jsx';

const NOTE_MAX = 400;

function NoteForm({ note, workspaceId, workspaces, onCancel, onSave }) {
  const [text, setText] = useState(note?.text || '');
  const [place, setPlace] = useState(workspaceId || '');
  const [error, setError] = useState('');
  const [saving, setSaving] = useState(false);
  const save = async () => {
    setSaving(true); setError('');
    try { await onSave(note ? { id: note.id, text } : { text, workspaceId: place || null }); } catch (e) { setError(errorText(e)); setSaving(false); }
  };
  return <div className="form agent-form note-form">
    <label className="field"><span>Note</span><textarea aria-label="Note" autoFocus rows={3} maxLength={NOTE_MAX} value={text} placeholder="One fact, for example: The checkout tests need Redis." onChange={e => setText(e.target.value)} /></label>
    {note ? null : <label className="field"><span>Use in</span><Select label="Use in" value={place} onPick={setPlace} options={[['', 'All workspaces'], ...workspaces.map(w => [w.id, w.name])]} /></label>}
    {error ? <p className="hint warn" role="alert">{error}</p> : null}
    <div className="form-actions"><button className="btn" disabled={saving} onClick={onCancel}>Cancel</button><button className="btn primary" disabled={saving || !text.trim()} onClick={save}>Save note</button></div>
  </div>;
}

// The notes of one agent. Each run in a workspace reads the notes of that workspace and the ones for all workspaces.
export function Memory({ automation: { state, busy, action }, agent }) {
  const { workspaces, threads } = useStore(s => s.app);
  const official = useStore(s => s.app.access?.edition === 'official');
  const [notes, setNotes] = useState(null);
  const [error, setError] = useState('');
  const [editing, setEditing] = useState(null);
  useEffect(() => {
    let current = true;
    call('automation:memory', agent.id).then(list => { if (current) { setNotes(list); setError(''); } }, e => { if (current) setError(errorText(e)); });
    return () => { current = false; };
  }, [state, agent.id]);
  const change = input => call('automation:memory-save', agent.id, input);
  const save = async input => { await change(input); setEditing(null); action(async () => {}); };
  const locked = busy || !!editing;
  const learns = agent.learn !== false;
  if (error) return <p className="hint warn" role="alert">{error}</p>;
  if (!notes) return null;
  const source = note => {
    if (note.by === 'user') return 'You';
    const run = state.executions.find(e => e.id === note.executionId);
    const text = `From ${run?.routineName || 'a run'}`;
    return run?.threadId && threads.some(t => t.id === run.threadId) ? <button className="ag-notes" onClick={() => openThread(run.threadId)}>{text}</button> : text;
  };
  return <>
    {state.agentLearning ? <label className="check"><input type="checkbox" checked={learns} disabled={busy || state.readOnly.includes('agents')} onChange={() => action(() => call('automation:save', 'agents', agent.id, { learn: !learns }))} /> Learn from its runs (a completed run can add notes and remove its own old ones)</label>
      : official ? <p className="hint">The agent reads your notes in each run. With Orchestaff Pro, it also writes notes from its own runs.</p> : null}
    {editing === 'new' ? <NoteForm workspaceId={agent.workspaceId} workspaces={workspaces} onCancel={() => setEditing(null)} onSave={save} /> : null}
    <ul className="ag-rows note-rows">{notes.toReversed().map(note => <li className="ag-row" key={note.id}>
      {editing === note.id ? <NoteForm note={note} onCancel={() => setEditing(null)} onSave={save} /> : <>
        <div className="ag-row-main"><strong className="ag-note-text">{note.text}</strong>
          <span>{source(note)} · {when(note.at)} · {note.workspaceId ? workspaces.find(w => w.id === note.workspaceId)?.name || 'Workspace removed' : 'All workspaces'}</span></div>
        {note.workspaceId ? <button className="icon-btn" title="Use in all workspaces" aria-label="Use in all workspaces" disabled={locked} onClick={() => action(() => change({ id: note.id, general: true }))}><Globe size={14} /></button> : null}
        <button className="icon-btn" title="Edit note" aria-label="Edit note" disabled={locked} onClick={() => setEditing(note.id)}><Pencil size={14} /></button>
        <button className="icon-btn" title="Delete note" aria-label="Delete note" disabled={locked} onClick={() => action(() => change({ id: note.id, remove: true }))}><Trash2 size={14} /></button>
      </>}
    </li>)}</ul>
    {!notes.length && !editing ? <p className="ag-none">No notes yet. A note is one fact that the agent reads at the start of each run. Do not write passwords or keys here.</p> : null}
    {editing ? null : <div className="ag-foot"><button className="btn" disabled={busy} onClick={() => setEditing('new')}><Plus size={14} /> Add note</button>
      {notes.length ? <button className="btn" disabled={busy} onClick={() => action(async () => { if (await askConfirm({ title: `Forget everything ${agent.name} knows?`, message: `This deletes its ${notes.length} ${notes.length === 1 ? 'note' : 'notes'}. You cannot undo this.`, confirmLabel: 'Forget everything', danger: true })) await change({ forget: true }); })}>Forget everything</button> : null}</div>}
  </>;
}
