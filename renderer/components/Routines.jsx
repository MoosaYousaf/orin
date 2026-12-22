import { useEffect, useRef, useState } from 'react';
import '../agents.css';
import { Plus, Pencil, Trash2 } from 'lucide-react';
import { useStore, call, askConfirm, openThread, setUi } from '../store.js';
import { message } from './Agents.jsx';

const DAYS = ['Sunday', 'Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday'];
const UNITS = [['day', 1440], ['hour', 60], ['minute', 1]];
const WAITS = [[60, '1 hour'], [240, '4 hours'], [480, '8 hours'], [1440, '1 day'], [4320, '3 days'], [10080, '7 days']];
const STATES = { queued: 'Queued', starting: 'Starting', running: 'Running', waiting: 'Waiting for you', paused: 'Paused', completed: 'Completed', failed: 'Failed', canceled: 'Canceled', interrupted: 'Interrupted' };
const OPEN = ['queued', 'starting', 'running', 'waiting', 'paused'];
const RECENT = 20;

const when = at => new Date(at).toLocaleString([], { weekday: 'short', month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit' });
const unitOf = minutes => UNITS.find(([, size]) => minutes % size === 0);
const count = (n, unit) => `${n} ${unit}${n === 1 ? '' : 's'}`;
function scheduleText(s) {
  if (s.kind === 'interval') { const [unit, size] = unitOf(s.minutes); return `Every ${count(s.minutes / size, unit)}`; }
  return s.kind === 'daily' ? `Daily at ${s.at}` : s.kind === 'weekly' ? `${DAYS[s.day]} at ${s.at}` : 'Only by hand';
}

const NEW = { name: '', agentId: '', workspaceId: '', prompt: '', enabled: true, missed: 'skip', approvals: 'pause', approvalMinutes: 1440 };
function toForm(routine) {
  const s = routine?.schedule || { kind: 'daily' };
  const [, size] = s.kind === 'interval' ? unitOf(s.minutes) : [null, 60];
  return { ...NEW, ...routine, workspaceId: routine?.workspaceId || '', kind: s.kind, every: s.kind === 'interval' ? s.minutes / size : 1, size, at: s.at || '09:00', day: s.day ?? 1 };
}
function toRecord(f) {
  const schedule = f.kind === 'interval' ? { kind: f.kind, minutes: Math.round(Number(f.every) * f.size) } : f.kind === 'daily' ? { kind: f.kind, at: f.at } : f.kind === 'weekly' ? { kind: f.kind, day: Number(f.day), at: f.at } : { kind: 'manual' };
  // A routine without a schedule has nothing to turn on, so it does not use the plan's active routine.
  return { name: f.name, agentId: f.agentId, workspaceId: f.workspaceId || null, prompt: f.prompt, schedule, enabled: f.kind !== 'manual' && f.enabled, missed: f.missed, approvals: f.approvals, approvalMinutes: Number(f.approvalMinutes) };
}

function RoutineForm({ initial, agents, workspaces, modes, connections, onCancel, onSave }) {
  const [form, setForm] = useState(() => toForm(initial));
  const [error, setError] = useState('');
  const [saving, setSaving] = useState(false);
  const field = key => e => setForm(f => ({ ...f, [key]: e.target.type === 'checkbox' ? e.target.checked : e.target.value }));
  const agent = agents.find(a => a.id === form.agentId);
  const workspace = workspaces.find(w => w.id === form.workspaceId);
  const cli = connections.find(c => c.id === agent?.connectionId)?.kind === 'cli';
  const danger = agent && modes[cli ? 'cli' : 'api']?.find(m => m.id === agent.mode)?.danger;
  const manual = form.kind === 'manual';
  const save = async () => {
    setSaving(true); setError('');
    try { await onSave(initial?.id, toRecord(form)); } catch (e) { setError(message(e)); setSaving(false); }
  };
  return <div className="form agent-form routine-form">
    <label className="field"><span>Name</span><input value={form.name} maxLength={100} onChange={field('name')} /></label>
    <label className="field"><span>Agent</span><select aria-label="Agent" value={agent?.id || ''} onChange={e => {
      const next = agents.find(a => a.id === e.target.value);
      setForm(f => ({ ...f, agentId: e.target.value, workspaceId: f.workspaceId || (workspaces.some(w => w.id === next?.workspaceId) ? next.workspaceId : '') }));
    }}><option value="">Choose an agent</option>{agents.map(a => <option key={a.id} value={a.id}>{a.name}{a.active ? '' : ' (inactive)'}</option>)}</select></label>
    {agent && !agent.active && <p className="hint warn">This agent is inactive. Activate it in Settings → Agents, or the routine cannot run.</p>}
    {danger && <p className="hint warn">This agent has full access. Its runs change files and run commands without asking you.</p>}
    <label className="field"><span>Workspace</span><select aria-label="Workspace" value={workspace?.id || ''} onChange={field('workspaceId')}><option value="">Choose a workspace</option>{workspaces.map(w => <option key={w.id} value={w.id}>{w.name}</option>)}</select></label>
    <label className="field"><span>Task</span><textarea aria-label="Task" rows={5} maxLength={20000} value={form.prompt} onChange={field('prompt')} placeholder="What the agent does in each run" /></label>
    <div className="field"><span>Schedule</span><div className="schedule-line">
      <select aria-label="Schedule" value={form.kind} onChange={field('kind')}><option value="daily">Daily</option><option value="weekly">Weekly</option><option value="interval">At an interval</option><option value="manual">Only by hand</option></select>
      {form.kind === 'interval' && <><input aria-label="Interval" type="number" min={1} step={1} value={form.every} onChange={field('every')} /><select aria-label="Interval unit" value={form.size} onChange={e => setForm(f => ({ ...f, size: Number(e.target.value) }))}>{UNITS.toReversed().map(([unit, size]) => <option key={unit} value={size}>{unit}s</option>)}</select></>}
      {form.kind === 'weekly' && <select aria-label="Day" value={form.day} onChange={field('day')}>{DAYS.map((d, i) => <option key={d} value={i}>{d}</option>)}</select>}
      {(form.kind === 'daily' || form.kind === 'weekly') && <input aria-label="Time" type="time" value={form.at} onChange={field('at')} />}
    </div></div>
    {!manual && <>
      <label className="field"><span>If Orin was closed or the Mac slept</span><select aria-label="Missed time" value={form.missed} onChange={field('missed')}><option value="skip">Skip the missed time</option><option value="once">Run once when Orin is back</option></select></label>
      <label className="field"><span>If a scheduled run needs your approval or answer</span><select aria-label="Approvals" value={form.approvals} onChange={field('approvals')}><option value="pause">Wait for me</option><option value="stop">Deny it and pause the run</option></select></label>
    </>}
    {(manual || form.approvals === 'pause') && <label className="field"><span>Wait for an answer for at most</span><select aria-label="Longest wait" value={form.approvalMinutes} onChange={field('approvalMinutes')}>{WAITS.some(([m]) => m === Number(form.approvalMinutes)) ? null : <option value={form.approvalMinutes}>{count(form.approvalMinutes, 'minute')}</option>}{WAITS.map(([m, label]) => <option key={m} value={m}>{label}</option>)}</select></label>}
    {!manual && <label className="check"><input type="checkbox" checked={form.enabled} onChange={field('enabled')} /> On (runs on its schedule)</label>}
    {error && <p className="hint warn" role="alert">{error}</p>}
    <div className="form-actions"><button className="btn" disabled={saving} onClick={onCancel}>Cancel</button><button className="btn primary" disabled={saving || !form.name.trim() || !form.prompt.trim() || !agent || !workspace} onClick={save}>Save routine</button></div>
  </div>;
}

export function Routines() {
  const { workspaces, threads, connections, modes } = useStore(s => s.app);
  const [state, setState] = useState(null);
  const [editing, setEditing] = useState(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const latest = useRef(0);
  // Only the newest answer counts: executions can change several times during one read.
  const refresh = async () => { const n = ++latest.current; const next = await call('automation:state'); if (n === latest.current) setState(next); };
  useEffect(() => {
    const read = () => refresh().catch(e => setError(message(e)));
    read();
    const off = window.orin.on('automation-changed', read);
    return () => { latest.current = Infinity; off?.(); };
  }, []);
  const action = async fn => {
    if (busy) return;
    setBusy(true); setError('');
    try { await fn(); await refresh(); } catch (e) { setError(message(e)); } finally { setBusy(false); }
  };
  const open = async threadId => { setUi({ settings: null }); await openThread(threadId); };
  if (!state) return <><h2>Routines</h2>{error && <p className="hint warn" role="alert">{error}</p>}</>;

  const readOnly = state.readOnly.includes('routines');
  const locked = readOnly || busy || !!editing;
  const isOpen = e => OPEN.includes(e.state);
  const newest = state.executions.toReversed();
  const recent = [...newest.filter(isOpen), ...newest.filter(e => !isOpen(e))].slice(0, Math.max(RECENT, newest.filter(isOpen).length));
  // Why the routine cannot run now, or ''.
  const problem = routine => {
    const agent = state.agents.find(a => a.id === routine.agentId);
    return !agent ? 'Agent missing' : !agent.active ? `Agent ${agent.name} is inactive` : routine.held || agent.held ? 'Held by plan limit' : !routine.workspaceId ? (routine.detachedWorkspace ? 'Workspace removed' : 'No workspace') : '';
  };
  return <>
    <h2>Routines</h2>
    <p className="lede">A routine gives an agent the same task on a schedule. Orin must be open and the Mac awake. Each run is a conversation and uses your plan or API credit.</p>
    {state.warnings.map((warning, i) => <p className="hint warn" key={i}>{warning}</p>)}
    {readOnly && <p className="hint warn">Routines are read only in this version of Orin.</p>}
    {error && <p className="hint warn" role="alert">{error}</p>}
    {editing && <RoutineForm key={editing.id || 'new'} initial={editing === 'new' ? null : editing} agents={state.agents} {...{ workspaces, modes, connections }} onCancel={() => setEditing(null)} onSave={async (id, input) => { await call('automation:save', 'routines', id || null, input); setEditing(null); await refresh().catch(e => setError(message(e))); }} />}
    <ul className="rows agent-rows routine-rows">{state.routines.map(routine => {
      const why = problem(routine), manual = routine.schedule.kind === 'manual';
      const active = state.executions.some(e => e.source.id === routine.id && isOpen(e));
      return <li className="row" key={routine.id}>
        <div className="row-main"><strong>{routine.name}</strong><span>{scheduleText(routine.schedule)} · {workspaces.find(w => w.id === routine.workspaceId)?.name || 'No workspace'}{routine.nextAt ? ` · Next: ${when(routine.nextAt)}` : ''}{why ? <span className="warn"> · {why}</span> : null}</span></div>
        {manual && !routine.enabled ? null : <span className={`status ${routine.nextAt ? 'ok' : 'off'}`}><i />{routine.enabled ? 'On' : 'Off'}</span>}
        <button className="btn sm" disabled={locked || active || !!why} onClick={() => action(() => call('automation:run', routine.id))}>Run now</button>
        {manual && !routine.enabled ? null : <button className="btn sm" disabled={locked} onClick={() => action(() => call('automation:save', 'routines', routine.id, { enabled: !routine.enabled }))}>{routine.enabled ? 'Turn off' : 'Turn on'}</button>}
        <button className="icon-btn sm" title="Edit routine" aria-label={`Edit ${routine.name}`} disabled={locked} onClick={() => setEditing(routine)}><Pencil size={13} /></button>
        <button className="icon-btn sm" title="Delete routine" aria-label={`Delete ${routine.name}`} disabled={locked} onClick={() => action(async () => { if (await askConfirm({ title: `Delete ${routine.name}?`, message: `This deletes the routine${active ? ' and cancels its open run' : ''}. Its conversations stay.`, confirmLabel: 'Delete', danger: true })) await call('automation:remove', 'routines', routine.id); })}><Trash2 size={13} /></button>
      </li>;
    })}</ul>
    {!state.agents.length ? <p className="muted">A routine needs an agent. <button className="link" onClick={() => setUi({ settings: 'agents' })}>Add an agent first</button></p>
      : !state.routines.length && !editing ? <p className="muted">No routines yet.</p> : null}
    {!editing && state.agents.length ? <button className="btn" disabled={readOnly || busy} onClick={() => setEditing('new')}><Plus size={14} /> Add routine</button> : null}
    {recent.length ? <>
      <h3>Recent runs</h3>
      <ul className="rows agent-rows run-rows">{recent.map(e => <li className="row" key={e.id}>
        <div className="row-main"><strong>{state.routines.find(r => r.id === e.source.id)?.name || 'Deleted routine'}</strong><span>{when(e.startedAt || e.createdAt)} · {e.trigger.kind === 'schedule' ? 'Scheduled' : 'By hand'}{e.reason ? ` · ${e.reason}` : e.state === 'queued' ? ' · Starts when its workspace and connection are free' : ''}</span></div>
        <span className={`status ${e.state === 'completed' ? 'ok' : 'off'}`}><i />{STATES[e.state]}</span>
        {e.threadId && threads.some(t => t.id === e.threadId) ? <button className="btn sm" onClick={() => open(e.threadId)}>Open</button> : null}
        {e.state === 'paused' ? <button className="btn sm" disabled={busy} onClick={() => action(() => call('automation:resume', e.id))}>Resume</button> : null}
        {isOpen(e) ? <button className="btn sm" disabled={busy} onClick={() => action(() => call('automation:cancel', e.id))}>Cancel</button> : null}
      </li>)}</ul>
    </> : null}
  </>;
}
