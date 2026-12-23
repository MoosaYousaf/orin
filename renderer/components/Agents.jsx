import { useEffect, useRef, useState } from 'react';
import '../agents.css';
import { Plus, Pencil, Trash2 } from 'lucide-react';
import { useStore, call, askConfirm, openThread, errorText } from '../store.js';
import { Select } from './Select.jsx';

export const STATES = { queued: 'Queued', starting: 'Starting', running: 'Running', waiting: 'Waiting for you', paused: 'Paused', completed: 'Completed', failed: 'Failed', canceled: 'Canceled', interrupted: 'Interrupted' };
export const OPEN = ['queued', 'starting', 'running', 'waiting', 'paused'];


// Managers first, each followed by its reports: [agent, level]. A damaged chain still lists every agent once.
function organization(agents) {
  const rows = [], seen = new Set();
  const add = (agent, level) => { if (seen.has(agent.id)) return; seen.add(agent.id); rows.push([agent, level]); agents.filter(a => a.managerId === agent.id).forEach(a => add(a, level + 1)); };
  agents.filter(a => !agents.some(m => m.id === a.managerId)).forEach(a => add(a, 0));
  agents.forEach(a => add(a, 0));
  return rows;
}

function AgentForm({ initial, agents, connections, presets, modes, workspaces, onCancel, onSave }) {
  const [form, setForm] = useState(() => initial ? { ...initial } : { name: '', connectionId: '', model: null, mode: '', workspaceId: '', managerId: '', instructions: '', active: false });
  const [modelState, setModelState] = useState(null);
  const [error, setError] = useState('');
  const [saving, setSaving] = useState(false);
  const savingRef = useRef(false);
  const connection = connections.find(c => c.id === form.connectionId && c.ready && !c.capped);
  const preset = connection && presets[connection.preset];
  const choices = preset ? (modes[connection.kind === 'cli' ? 'cli' : 'api'] || []).filter(m => !m.asks || preset.asks) : [];
  useEffect(() => {
    let current = true;
    setModelState(null);
    if (connection) call('models:list', connection.id).then(list => { if (current) setModelState({ id: connection.id, list }); }, e => { if (current) setModelState({ id: connection.id, error: errorText(e) }); });
    return () => { current = false; };
  }, [connection?.id]);
  const set = key => value => setForm(f => ({ ...f, [key]: value }));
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
  return <div className="form agent-form">
    <label className="field"><span>Name</span><input value={form.name} maxLength={100} onChange={field('name')} /></label>
    <label className="field"><span>Connection</span><Select label="Connection" value={form.connectionId} placeholder="Choose a ready connection" options={connections.filter(c => c.ready && !c.capped).map(c => [c.id, c.name])} onPick={connectionId => {
      const c = connections.find(item => item.id === connectionId);
      const p = c && presets[c.preset];
      const available = c ? (modes[c.kind === 'cli' ? 'cli' : 'api'] || []).filter(m => !m.asks || p?.asks) : [];
      setForm(f => ({ ...f, connectionId, model: null, mode: available.find(m => m.id === 'read')?.id || available.find(m => m.id === 'ask')?.id || available[0]?.id || '' }));
      setError('');
    }} /></label>
    <label className="field"><span>Model</span><Select label="Model" value={form.model} onPick={set('model')} disabled={!connection || !models} options={models?.map(m => [m.id, m.label || m.id || 'Default model']) || []}
      placeholder={!connection ? 'Select a connection' : modelResult?.error ? 'Models unavailable' : models ? 'Choose a model' : 'Loading models…'} /></label>
    {modelResult?.error && <p className="hint warn" role="alert">Could not load models: {modelResult.error}</p>}
    {initial && models && !validModel && form.model !== null ? <p className="hint warn">Saved model is unavailable. Choose an available connection and model to save changes.</p> : null}
    <label className="field"><span>Access mode</span><Select label="Access mode" value={form.mode} placeholder="Choose access" onPick={set('mode')} options={choices.map(m => [m.id, m.label + (m.danger ? ' — full access' : '')])} /></label>
    {choices.find(m => m.id === form.mode) ? <p className={`hint ${choices.find(m => m.id === form.mode).danger ? 'warn' : ''}`}>{choices.find(m => m.id === form.mode).detail}</p> : null}
    <label className="field"><span>Workspace (optional)</span><Select label="Workspace" value={form.workspaceId || ''} onPick={set('workspaceId')} options={[['', 'No workspace'], ...workspaces.map(w => [w.id, w.name])]} /></label>
    {managers.length ? <label className="field"><span>Reports to</span><Select label="Reports to" value={form.managerId || ''} onPick={set('managerId')} options={[['', 'No one'], ...managers.map(a => [a.id, a.name])]} /></label> : null}
    {form.managerId ? <p className="hint">The manager can give this agent tasks when its own routine runs. The task uses the access mode of this agent.</p> : null}
    <label className="field"><span>Instructions</span><textarea rows={4} maxLength={20000} value={form.instructions} onChange={field('instructions')} /></label>
    <label className="check"><input type="checkbox" checked={form.active} onChange={field('active')} /> Active (scheduled routines may run)</label>
    {error && <p className="hint warn" role="alert">{error}</p>}
    <div className="form-actions"><button className="btn" disabled={saving} onClick={onCancel}>Cancel</button><button className="btn primary" disabled={saving || !form.name.trim() || !connection || !validModel || !validMode} onClick={save}>Save profile</button></div>
  </div>;
}

function LinkedRoutines({ agent, state, workspaces, locked, action }) {
  const threads = useStore(s => s.app.threads);
  const routines = state.routines.filter(r => r.agentId === agent.id);
  if (!routines.length) return null;
  return <ul className="rows linked-routines" aria-label={`Routines for ${agent.name}`}>{routines.map(r => {
    const last = state.executions.findLast(e => e.source.id === r.id);
    const live = last && OPEN.includes(last.state);
    const workspace = workspaces.find(w => w.id === r.workspaceId);
    const next = r.nextAt && new Date(r.nextAt).toLocaleString([], { weekday: 'short', hour: 'numeric', minute: '2-digit' });
    const schedule = r.schedule.kind === 'manual' ? 'Manual' : !r.enabled ? 'Off' : next ? 'Next ' + next
      : r.schedule.kind === 'event' && state.advancedScheduling && agent.active && !agent.held && !r.held && workspace ? 'On event' : 'Paused';
    return <li className="row" key={r.id}>
      <div className="row-main"><strong>{r.name}</strong><span>{workspace?.name || 'No workspace'} · {schedule}</span>
        {last && <span role="status">{live ? 'Current run' : 'Last run'} · {STATES[last.state]}{last.reason ? ' · ' + last.reason : ''}</span>}
      </div>
      {last?.threadId && threads.some(t => t.id === last.threadId) &&
        <button className="btn sm" disabled={locked} onClick={() => action(() => openThread(last.threadId))}>Open run</button>}
      <button className="btn sm" disabled={locked || live || !agent.active || agent.held || r.held || !workspace}
        onClick={() => action(() => call('automation:run', r.id))}>Run now</button>
    </li>;
  })}</ul>;
}

export function Agents() {
  const connections = useStore(s => s.app.connections);
  const presets = useStore(s => s.app.presets);
  const modes = useStore(s => s.app.modes);
  const workspaces = useStore(s => s.app.workspaces);
  const [state, setState] = useState(null);
  const [editing, setEditing] = useState(null);
  const [catalog, setCatalog] = useState({});
  const [busy, setBusy] = useState(false);
  const busyRef = useRef(false);
  const [error, setError] = useState('');
  const latest = useRef(0);
  const refresh = async () => {
    const n = ++latest.current;
    const next = await call('automation:state');
    if (n === latest.current) setState(next);
  };
  useEffect(() => {
    const read = () => refresh().catch(e => setError(errorText(e)));
    read();
    const off = window.orin.on('automation-changed', read);
    return () => { latest.current++; off?.(); };
  }, []);
  const catalogIds = JSON.stringify([...new Set((state?.agents || []).map(a => a.connectionId))].sort());
  useEffect(() => {
    let current = true;
    const ids = JSON.parse(catalogIds).filter(id => connections.some(c => c.id === id && c.ready && !c.capped));
    Promise.all(ids.map(async id => [id, await call('models:list', id).catch(() => null)])).then(entries => { if (current) setCatalog(Object.fromEntries(entries)); });
    return () => { current = false; };
  }, [catalogIds, connections]);
  const action = async fn => {
    if (busyRef.current || editing) return;
    busyRef.current = true; setBusy(true); setError('');
    try { await fn(); await refresh(); } catch (e) { setError(errorText(e)); } finally { busyRef.current = false; setBusy(false); }
  };
  const readOnly = state?.readOnly.includes('agents');
  return <>
    <h2>Agents</h2>
    <p className="lede">Each profile lists its assigned routines. A manager gives tasks to the active agents that report to it. Activating a profile can start scheduled work. Each run uses your plan or API credit.</p>
    {state?.warnings.map((warning, i) => <p className="hint warn" key={i}>{warning}</p>)}
    {readOnly && <p className="hint warn">Agent profiles are read only in this version of Orin.</p>}
    {error && <p className="hint warn" role="alert">{error}</p>}
    {editing && <AgentForm key={editing.id || 'new'} initial={editing === 'new' ? null : editing} {...{ agents: state.agents, connections, presets, modes, workspaces }} onCancel={() => setEditing(null)} onSave={async (id, input) => { await call('automation:save', 'agents', id || null, input); setEditing(null); try { await refresh(); } catch (e) { setError(errorText(e)); } }} />}
    <ul className="rows agent-rows">{organization(state?.agents || []).map(([agent, level]) => {
      const connection = connections.find(c => c.id === agent.connectionId);
      const workspace = workspaces.find(w => w.id === agent.workspaceId);
      const available = connection?.ready && !connection.capped && catalog[agent.connectionId]?.some(m => m.id === agent.model);
      const locked = readOnly || busy || !!editing;
      const manager = state.agents.find(a => a.id === agent.managerId);
      return <li className="row" key={agent.id} style={level ? { marginInlineStart: Math.min(level, 4) * 24 } : undefined}><div className="row-main"><strong>{agent.name}</strong><span>{connection?.name || 'Connection unavailable'} · {agent.model || 'Default model'}{manager ? ` · Reports to ${manager.name}` : ''}{agent.workspaceId ? ` · ${workspace?.name || 'Workspace unavailable'}` : agent.detachedWorkspace ? ' · Workspace removed' : ''}{!connection?.ready || connection?.capped ? ' · Connection unavailable' : ''}{catalog[agent.connectionId] && !catalog[agent.connectionId].some(m => m.id === agent.model) ? ' · Model unavailable' : ''}{agent.held ? ' · Held by plan limit' : ''}</span></div>
        <span className={`status ${agent.active && !agent.held ? 'ok' : 'off'}`}><i />{agent.active ? 'Active' : 'Inactive'}</span>
        <button className="btn sm" disabled={locked || (!agent.active && !available)} onClick={() => action(async () => {
          if (!agent.active) {
            const list = await call('models:list', agent.connectionId);
            if (!list.some(m => m.id === agent.model)) throw new Error('This model is unavailable. Edit the profile before activating it.');
          }
          await call('automation:save', 'agents', agent.id, { active: !agent.active });
        })}>{agent.active ? 'Deactivate' : 'Activate'}</button>
        <button className="icon-btn sm" title="Edit agent" aria-label={`Edit ${agent.name}`} disabled={locked} onClick={() => setEditing(agent)}><Pencil size={13} /></button>
        <button className="icon-btn sm" title="Delete agent" aria-label={`Delete ${agent.name}`} disabled={locked} onClick={() => action(async () => { if (await askConfirm({ title: `Delete ${agent.name}?`, message: 'This deletes the saved profile and its notes.', confirmLabel: 'Delete', danger: true })) await call('automation:remove', 'agents', agent.id); })}><Trash2 size={13} /></button>
        <LinkedRoutines {...{ agent, state, workspaces, locked, action }} />
      </li>;
    })}</ul>
    {state && !state.agents.length && !editing && <p className="muted">No agent profiles yet.</p>}
    {state && !editing && <button className="btn" disabled={readOnly || busy} onClick={() => setEditing('new')}><Plus size={14} /> Add agent</button>}
  </>;
}
