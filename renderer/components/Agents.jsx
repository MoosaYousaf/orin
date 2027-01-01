import { useEffect, useRef, useState } from 'react';
import { modesOf } from '../labels.js';
import { useStore, call, errorText } from '../store.js';
import { Select } from './Select.jsx';
import { organization } from './useAutomation.js';

// The profile of an agent: which model it is, what it may do, and who it reports to.
export function AgentForm({ initial, starter, agents, readOnly, onDirty, onCancel, onSave }) {
  const { connections, presets, modes, workspaces } = useStore(s => s.app);
  const [form, setForm] = useState(() => initial ? { ...initial } : { name: starter?.name || '', connectionId: '', model: null, mode: '', workspaceId: '', managerId: '', instructions: starter?.instructions || '', active: false });
  const [modelState, setModelState] = useState(null);
  const [error, setError] = useState('');
  const [saving, setSaving] = useState(false);
  const savingRef = useRef(false);
  const connection = connections.find(c => c.id === form.connectionId && c.ready && !c.capped);
  const preset = connection && presets[connection.preset];
  const choices = modesOf(modes, preset);
  useEffect(() => {
    let current = true;
    setModelState(null);
    if (connection) call('models:list', connection.id).then(list => { if (current) setModelState({ id: connection.id, list }); }, e => { if (current) setModelState({ id: connection.id, error: errorText(e) }); });
    return () => { current = false; };
  }, [connection?.id]);
  const change = patch => { onDirty(true); setForm(f => ({ ...f, ...patch })); };
  const set = key => value => change({ [key]: value });
  const field = key => e => set(key)(e.target.type === 'checkbox' ? e.target.checked : e.target.value);
  const modelResult = modelState?.id === connection?.id ? modelState : null;
  const models = modelResult?.list;
  // Agents below this one cannot manage it.
  const below = initial ? organization(agents.map(a => a.id === initial.id ? { ...a, managerId: null } : a)) : [];
  const start = below.findIndex(([a]) => a.id === initial?.id);
  const end = below.findIndex(([, level], i) => i > start && level === 0);
  const own = new Set(start < 0 ? [] : below.slice(start, end < 0 ? undefined : end).map(([a]) => a.id));
  const managers = agents.filter(a => !own.has(a.id));
  const validModel = !!models?.some(m => m.id === form.model);
  const validMode = choices.some(m => m.id === form.mode);
  const save = async () => {
    if (savingRef.current) return;
    savingRef.current = true;
    setSaving(true);
    setError('');
    try {
      await onSave(initial?.id, { name: form.name, connectionId: form.connectionId, model: form.model, mode: form.mode, workspaceId: form.workspaceId || null, managerId: form.managerId || null, instructions: form.instructions, active: form.active, ...(initial && (form.connectionId !== initial.connectionId || form.model !== initial.model) ? { effort: '' } : {}) });
    } catch (e) { setError(errorText(e)); } finally { savingRef.current = false; setSaving(false); }
  };
  return <div className="form agent-form agent-profile" inert={saving}>
    <label className="field"><span>Name</span><input autoFocus={!initial} value={form.name} maxLength={100} onChange={field('name')} /></label>
    <label className="field"><span>Connection</span><Select label="Connection" value={form.connectionId} placeholder="Choose a ready connection" options={connections.filter(c => c.ready && !c.capped).map(c => [c.id, c.name])} onPick={connectionId => {
      const c = connections.find(item => item.id === connectionId);
      const p = c && presets[c.preset];
      const available = modesOf(modes, p);
      const read = available.find(m => m.id === 'read');
      const fallback = starter ? '' : available.find(m => m.id === 'ask')?.id || available[0]?.id || '';
      change({ connectionId, model: null, mode: read?.id || fallback });
      setError('');
    }} /></label>
    <label className="field"><span>Model</span><Select label="Model" value={form.model} onPick={set('model')} disabled={!connection || !models} options={models?.map(m => [m.id, m.label || m.id || 'Default model']) || []}
      placeholder={!connection ? 'Select a connection' : modelResult?.error ? 'Models unavailable' : models ? 'Choose a model' : 'Loading models…'} /></label>
    {modelResult?.error && <p className="hint warn" role="alert">Could not load models: {modelResult.error}</p>}
    {initial && models && !validModel && form.model !== null ? <p className="hint warn">Saved model is unavailable. Choose an available connection and model to save changes.</p> : null}
    <label className="field"><span>Access mode</span><Select label="Access mode" value={form.mode} placeholder="Choose access" onPick={set('mode')} options={choices.map(m => [m.id, m.label + (m.danger ? ' — full access' : '')])} /></label>
    {starter && connection && !choices.some(m => m.id === 'read') && <p className="hint warn">This connection offers no read-only mode. Choose an access mode for this agent.</p>}
    {starter?.name === 'Nightly test check' && <p className="hint">Some tests write files and need an access mode that permits those writes.</p>}
    {choices.find(m => m.id === form.mode) ? <p className={`hint ${choices.find(m => m.id === form.mode).danger ? 'warn' : ''}`}>{choices.find(m => m.id === form.mode).detail}</p> : null}
    <label className="field"><span>Workspace (optional)</span><Select label="Workspace" value={form.workspaceId || ''} onPick={set('workspaceId')} options={[['', 'No workspace'], ...workspaces.map(w => [w.id, w.name])]} /></label>
    {managers.length ? <label className="field"><span>Reports to</span><Select label="Reports to" value={form.managerId || ''} onPick={set('managerId')} options={[['', 'No one'], ...managers.map(a => [a.id, a.name])]} /></label> : null}
    {form.managerId ? <p className="hint">The manager can give this agent tasks when its own routine runs. The task uses the access mode of this agent.</p> : null}
    <label className="field"><span>Instructions</span><textarea rows={4} maxLength={20000} value={form.instructions} onChange={field('instructions')} /></label>
    <label className="check"><input type="checkbox" checked={form.active} onChange={field('active')} /> Active (its routines may run, and its manager can give it tasks)</label>
    {error && <p className="hint warn" role="alert">{error}</p>}
    <div className="form-actions"><button className="btn" disabled={saving} onClick={onCancel}>{initial ? 'Undo changes' : 'Cancel'}</button><button className="btn primary" disabled={readOnly || saving || !form.name.trim() || !connection || !validModel || !validMode} onClick={save}>Save profile</button></div>
  </div>;
}
