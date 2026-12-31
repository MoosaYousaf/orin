import { agoText } from '../limits.js';
import { useEffect, useState } from 'react';
import { ChevronRight, Plus, Pencil, Trash2 } from 'lucide-react';
import { useStore, call, getState, setUi, askConfirm, openAgents, openThread, errorText } from '../store.js';
import { agentOf, isOpen, notesText, stateText, when } from './useAutomation.js';
import { Select } from './Select.jsx';

const DAYS = ['Sunday', 'Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday'];
const UNITS = [['day', 1440], ['hour', 60], ['minute', 1]];
const WAITS = [[60, '1 hour'], [240, '4 hours'], [480, '8 hours'], [1440, '1 day'], [4320, '3 days'], [10080, '7 days']];
const RECENT = 20;

const unitOf = minutes => UNITS.find(([, size]) => minutes % size === 0);
const count = (n, unit) => `${n} ${unit}${n === 1 ? '' : 's'}`;
const extended = kind => kind === 'advanced' || kind === 'event';
function scheduleText(s, routines, advancedSchedule) {
  if (extended(s.kind)) return advancedSchedule?.summary(s, routines) || 'Advanced schedule';
  if (s.kind === 'interval') { const [unit, size] = unitOf(s.minutes); return `Every ${count(s.minutes / size, unit)}`; }
  return s.kind === 'daily' ? `Daily at ${s.at}` : s.kind === 'weekly' ? `${DAYS[s.day]} at ${s.at}` : 'Only by hand';
}

const NEW = { name: '', agentId: '', workspaceId: '', prompt: '', enabled: true, missed: 'skip', approvals: 'pause', approvalMinutes: 1440, resume: 'review' };
function toForm(routine, agent) {
  const s = routine?.schedule || { kind: 'daily' };
  const [, size] = s.kind === 'interval' ? unitOf(s.minutes) : [null, 60];
  return { ...NEW, ...(agent ? { agentId: agent.id } : {}), ...routine, workspaceId: (routine || agent)?.workspaceId || '', kind: s.kind, every: s.kind === 'interval' ? s.minutes / size : 1, size, at: s.at || '09:00', day: s.day ?? 1 };
}
function toRecord(f, advanced) {
  const schedule = extended(f.kind) ? advanced : f.kind === 'interval' ? { kind: f.kind, minutes: Math.round(Number(f.every) * f.size) } : f.kind === 'daily' ? { kind: f.kind, at: f.at } : f.kind === 'weekly' ? { kind: f.kind, day: Number(f.day), at: f.at } : { kind: 'manual' };
  // A routine without a schedule has nothing to turn on, so it does not use the plan's active routine.
  return { name: f.name, agentId: f.agentId, workspaceId: f.workspaceId || null, prompt: f.prompt, schedule, enabled: f.kind !== 'manual' && f.enabled, missed: f.missed, approvals: f.approvals, approvalMinutes: Number(f.approvalMinutes), resume: f.resume };
}

function RoutineForm({ initial, agent: owner, canContinue, advancedSchedule, canSchedule, routines, agents, workspaces, modes, connections, onCancel, onSave }) {
  const [form, setForm] = useState(() => toForm(initial, owner));
  const saved = extended(initial?.schedule.kind) ? initial.schedule : null;
  const [drafts, setDrafts] = useState(() => saved ? { [saved.kind]: saved } : {});
  const draft = drafts[form.kind];
  const advanced = extended(form.kind);
  const locked = advanced && !canSchedule;
  const Editor = advancedSchedule?.Editor;
  const sources = form.kind === 'event' ? routines.filter(r => r.id !== initial?.id && r.workspaceId === form.workspaceId) : [];
  const invalid = locked
    ? !saved || draft !== saved || (form.enabled && !initial.enabled)
    : advanced && advancedSchedule.error(draft, sources);
  const changeKind = kind => {
    if (extended(kind) && !drafts[kind]) setDrafts({ ...drafts, [kind]: advancedSchedule.initial(kind, form) });
    set('kind')(kind);
  };
  const [error, setError] = useState('');
  const [saving, setSaving] = useState(false);
  const change = patch => { setUi({ agentsDirty: 'routine' }); setForm(f => ({ ...f, ...patch })); };
  const set = key => value => change({ [key]: value });
  const field = key => e => set(key)(e.target.type === 'checkbox' ? e.target.checked : e.target.value);
  const agent = agents.find(a => a.id === form.agentId);
  const workspace = workspaces.find(w => w.id === form.workspaceId);
  const cli = connections.find(c => c.id === agent?.connectionId)?.kind === 'cli';
  const danger = agent && modes[cli ? 'cli' : 'api']?.find(m => m.id === agent.mode)?.danger;
  const manual = form.kind === 'manual';
  const save = async () => {
    setSaving(true); setError('');
    const schedule = advanced && !locked ? advancedSchedule.serialize(draft) : saved;
    try { await onSave(initial?.id, toRecord(form, schedule)); } catch (e) { setError(errorText(e)); setSaving(false); }
  };
  return <div className="form agent-form routine-form">
    <label className="field"><span>Name</span><input value={form.name} maxLength={100} onChange={field('name')} /></label>
    <label className="field"><span>Agent</span><Select label="Agent" value={form.agentId} placeholder="Choose an agent" options={agents.map(a => [a.id, a.name + (a.active ? '' : ' (inactive)')])} onPick={agentId => {
      const next = agents.find(a => a.id === agentId);
      change({ agentId, workspaceId: form.workspaceId || (workspaces.some(w => w.id === next?.workspaceId) ? next.workspaceId : '') });
    }} /></label>
    {agent && !agent.active && <p className="hint warn">This agent is inactive. Activate it, or the routine cannot run.</p>}
    {danger && <p className="hint warn">This agent has full access. Its runs change files and run commands without asking you.</p>}
    <label className="field"><span>Workspace</span><Select label="Workspace" value={form.workspaceId} placeholder="Choose a workspace" options={workspaces.map(w => [w.id, w.name])} onPick={set('workspaceId')} /></label>
    <label className="field"><span>Task</span><textarea aria-label="Task" rows={5} maxLength={20000} value={form.prompt} onChange={field('prompt')} placeholder="What the agent does in each run" /></label>
    <div className="field"><span>Schedule</span><div className="schedule-line">
      <Select label="Schedule" value={form.kind} onPick={changeKind} options={[['daily', 'Daily'], ['weekly', 'Weekly'], ['interval', 'At an interval'],
        ...[['advanced', 'Advanced'], ['event', 'On an event']].filter(([kind]) => canSchedule || saved?.kind === kind || form.kind === kind), ['manual', 'Only by hand']]} />
      {form.kind === 'interval' && <><input aria-label="Interval" type="number" min={1} step={1} value={form.every} onChange={field('every')} /><Select label="Interval unit" value={form.size} onPick={set('size')} options={UNITS.toReversed().map(([unit, size]) => [size, `${unit}s`])} /></>}
      {form.kind === 'weekly' && <Select label="Day" value={Number(form.day)} onPick={set('day')} options={DAYS.map((name, day) => [day, name])} />}
      {(form.kind === 'daily' || form.kind === 'weekly') && <input aria-label="Time" type="time" value={form.at} onChange={field('at')} />}
    </div></div>
    {advanced && canSchedule && <Editor value={draft} sources={sources} onChange={value => { setUi({ agentsDirty: 'routine' }); setDrafts({ ...drafts, [form.kind]: value }); }} error={invalid} />}
    {locked && <p className="hint warn" role="status">
      {saved && <>Saved schedule: {scheduleText(saved, routines, advancedSchedule)}. </>}
      Advanced scheduling is unavailable. {invalid ? 'Choose a basic schedule to save these changes or cancel to discard them.' : 'Keep this schedule paused or choose a basic schedule.'}
    </p>}
    {!manual && <>
      {form.kind !== 'event' && <label className="field"><span>If Orchestaff was closed or the Mac slept</span><Select label="Missed time" value={form.missed} onPick={set('missed')} options={[['skip', 'Skip the missed time'], ['once', 'Run once when Orchestaff is back']]} /></label>}
      <label className="field"><span>If a scheduled run needs your approval or answer</span><Select label="Approvals" value={form.approvals} onPick={set('approvals')} options={[['pause', 'Wait for me'], ['stop', 'Deny it and pause the run']]} /></label>
    </>}
    {(manual || form.approvals === 'pause') && <label className="field"><span>Wait for an answer for at most</span><Select label="Longest wait" value={Number(form.approvalMinutes)} onPick={set('approvalMinutes')} options={WAITS.some(([m]) => m === Number(form.approvalMinutes)) ? WAITS : [[Number(form.approvalMinutes), count(form.approvalMinutes, 'minute')], ...WAITS]} /></label>}
    {(canContinue || form.resume === 'continue') && <label className="field"><span>If a plan limit or a restart stops a run</span><Select label="Unfinished run" value={form.resume} onPick={set('resume')} options={[['review', 'Wait for me'], { id: 'continue', label: 'Continue by itself', detail: 'After the limit resets or Orchestaff opens again. The agent first checks what it already did.' }]} /></label>}
    {!canContinue && form.resume === 'continue' && <p className="hint warn">Continuing by itself needs Orchestaff Pro. Until then, the run waits for you.</p>}
    {!manual && <label className="check"><input type="checkbox" disabled={locked && !initial?.enabled && !form.enabled} checked={form.enabled} onChange={field('enabled')} /> {locked ? 'On when advanced scheduling is available' : 'On (runs on its schedule)'}</label>}
    {error && <p className="hint warn" role="alert">{error}</p>}
    <div className="form-actions"><button className="btn" disabled={saving} onClick={onCancel}>Cancel</button><button className="btn primary" disabled={saving || !!invalid || !form.name.trim() || !form.prompt.trim() || !agent || !workspace} onClick={save}>Save routine</button></div>
  </div>;
}

function useAdvancedSchedule() {
  const [advancedSchedule, setAdvancedSchedule] = useState(null);
  useEffect(() => {
    import('../extensions/community.js').then(module => setAdvancedSchedule(module.advancedSchedule))
      .catch(() => console.warn('Advanced scheduling is unavailable.'));
  }, []);
  return advancedSchedule;
}
// Why the routine cannot run now, or ''.
function problem(routine, agents) {
  const agent = agents.find(a => a.id === routine.agentId);
  return !agent ? 'Agent missing' : !agent.active ? `${agent.name} is inactive` : routine.held || agent.held ? 'Held by plan limit' : !routine.workspaceId ? (routine.detachedWorkspace ? 'Workspace removed' : 'No workspace') : '';
}

// The routines of one agent, or of all of them.
export function Routines({ automation: { state, busy, action }, agent, workspace, setAgentsWorkspace, startNew }) {
  const { workspaces, connections, modes } = useStore(s => s.app);
  const advancedSchedule = useAdvancedSchedule();
  const [editing, setEditing] = useState(startNew ? 'new' : null);
  const canSchedule = !!advancedSchedule && state.advancedScheduling === true;
  const readOnly = state.readOnly.includes('routines');
  const locked = readOnly || busy || !!editing;
  const routines = state.routines.filter(r => (!agent || r.agentId === agent.id) && (!workspace || r.workspaceId === workspace));
  const cancel = () => { setUi({ agentsDirty: false }); setEditing(null); };
  const save = async (id, input) => {
    const { agentsReset, agentsPick } = getState().ui;
    const saved = await call('automation:save', 'routines', id || null, input);
    const ui = getState().ui;
    if (ui.agentsPage === 'routines' && ui.agentsReset === agentsReset && ui.agentsPick === agentsPick) {
      cancel();
      setAgentsWorkspace(filter => filter && filter !== saved.workspaceId ? '' : filter);
    }
    action(async () => {});
  };
  return <>
    {readOnly && <p className="hint warn">Routines are read only in this version of Orchestaff.</p>}
    {editing && <RoutineForm routines={state.routines} key={editing.id || 'new'} initial={editing === 'new' ? null : editing} agent={agent} agents={state.agents} canContinue={state.workflowRecovery} {...{ workspaces, modes, connections, advancedSchedule, canSchedule }} onCancel={cancel} onSave={save} />}
    <ul className="ag-rows routine-rows">{routines.map(routine => {
      const why = problem(routine, state.agents), manual = routine.schedule.kind === 'manual';
      const paused = extended(routine.schedule.kind) && !canSchedule;
      const active = state.executions.some(e => e.source.id === routine.id && isOpen(e));
      const owner = !agent && state.agents.find(a => a.id === routine.agentId)?.name;
      return <li className="ag-row" key={routine.id}>
        <div className="ag-row-main"><strong>{routine.name}</strong><span>{[owner, scheduleText(routine.schedule, state.routines, advancedSchedule), workspaces.find(w => w.id === routine.workspaceId)?.name || 'No workspace', !manual && (!routine.enabled ? 'Off' : paused ? 'Paused' : null), routine.nextAt && `Next: ${when(routine.nextAt)}`].filter(Boolean).join(' · ')}{why ? <span className="warn"> · {why}</span> : null}</span></div>
        <button className="btn sm" disabled={locked || active || !!why} onClick={() => action(() => call('automation:run', routine.id))}>Run now</button>
        {manual && !routine.enabled ? null : <button className="btn sm" disabled={locked || (paused && !routine.enabled)} onClick={() => action(() => call('automation:save', 'routines', routine.id, { enabled: !routine.enabled }))}>{routine.enabled ? 'Turn off' : 'Turn on'}</button>}
        <button className="icon-btn" title="Edit routine" aria-label={`Edit ${routine.name}`} disabled={locked} onClick={() => setEditing(routine)}><Pencil size={14} /></button>
        <button className="icon-btn" title="Delete routine" aria-label={`Delete ${routine.name}`} disabled={locked} onClick={() => action(async () => { if (await askConfirm({ title: `Delete ${routine.name}?`, message: `This deletes the routine${active ? ' and cancels its open run' : ''}. Its conversations stay.`, confirmLabel: 'Delete', danger: true })) await call('automation:remove', 'routines', routine.id); })}><Trash2 size={14} /></button>
      </li>;
    })}</ul>
    {!routines.length && !editing ? <p className="ag-none">{workspace ? 'No routines in this workspace.' : 'A routine gives an agent the same task on a schedule or by hand. Orchestaff must be open and the Mac awake.'}</p> : null}
    {!editing && state.agents.length ? <button className="btn" disabled={readOnly || busy} onClick={() => setEditing('new')}><Plus size={14} /> Add routine</button> : null}
  </>;
}

const checkText = check => (!check ? '' : check.passed ? 'Check passed' : 'Check failed');

// The runs of one agent, or of all of them: open work first, then the newest.
export function Runs({ automation: { state, busy, action }, agent, workspace, hideEmpty }) {
  const { workspaces, threads } = useStore(s => s.app);
  const advancedSchedule = useAdvancedSchedule();
  const recover = (execution, mode) => action(async () => {
    const retry = mode === 'retry';
    const confirmed = await askConfirm({
      title: retry ? 'Retry from the beginning?' : 'Continue in the original conversation?',
      message: retry ? 'This starts a new conversation with the current routine settings. Actions that already succeeded may run again.'
        : 'The agent will review the saved conversation and look for unfinished work. Check for actions that may already have taken effect before continuing.',
      confirmLabel: retry ? 'Retry' : 'Continue'
    });
    if (confirmed) await call('automation:recover', execution.id, mode);
  });
  const newest = state.executions.toReversed();
  const mine = newest.filter(e => (!agent || agentOf(e, state) === agent.id) && (!workspace || e.workspaceId === workspace));
  const open = mine.filter(isOpen);
  const recent = [...open, ...mine.filter(e => !isOpen(e))].slice(0, Math.max(RECENT, open.length));
  const cause = e => (e.trigger.recovery ? (e.trigger.recovery.mode === 'retry' ? 'Retry' : 'Continuation') : e.trigger.event ? scheduleText({ ...e.trigger.event, kind: 'event' }, state.routines, advancedSchedule) : e.trigger.kind === 'schedule' ? 'Scheduled' : 'By hand');
  if (!recent.length && hideEmpty) return null;
  if (!recent.length) return <p className="ag-none">{workspace ? 'No runs in this workspace.' : 'No runs yet.'}</p>;
  const showWorkspace = recent.some(e => e.workspaceId !== recent[0].workspaceId);
  const firstCause = cause(recent[0]);
  const showCause = recent.some(e => cause(e) !== firstCause);
  return <ul className="ag-rows run-rows">{recent.map(e => {
    const routine = state.routines.find(r => r.id === e.source.id);
    const name = e.agentName || state.agents.find(a => a.id === agentOf(e, state))?.name || 'Agent';
    const there = e.threadId && threads.some(t => t.id === e.threadId);
    const at = new Date(e.startedAt || e.createdAt);
    const hasTime = Number.isFinite(at.getTime());
    const title = e.delegation?.task?.split('\n')[0] || e.routineName || routine?.name || routine?.prompt?.split('\n')[0] || 'Deleted routine';
    const runTitle = e.delegation?.reportOf ? `${title} · Results review` : title;
    const status = stateText(e);
    const reason = typeof e.reason === 'string' && e.reason.trim().replace(/[.!]+$/, '').toLowerCase() !== status?.toLowerCase() ? e.reason : '';
    const details = [
      e.delegation?.reportOf ? `${name} checks the results` : name,
      showWorkspace && (workspaces.find(w => w.id === e.workspaceId)?.name || 'Workspace unavailable'),
      showCause && cause(e), !routine && e.routineName && 'Deleted routine',
      reason, e.state === 'paused' && e.resumeAt && `Goes on: ${when(e.resumeAt)}`,
      !e.reason && e.state === 'queued' && 'Starts when its workspace and connection are free'
    ].filter(Boolean);
    const content = <>
      <span className="ag-run-title"><strong>{runTitle}</strong>{there && <ChevronRight size={14} aria-hidden="true" />}</span>
      <span className="ag-run-details">
        <span className="ag-run-timing">
          {hasTime && <><time dateTime={at.toISOString()} title={at.toLocaleString()}>{agoText(at.getTime())}</time><span aria-hidden="true">·</span></>}
          <span className={`ag-state ${e.state}`}>{status}</span>
        </span>
        <span>{details.join(' · ')}</span>
      </span>
    </>;
    const canRecover = state.workflowRecovery && !e.delegation && ['failed', 'interrupted'].includes(e.state) &&
      routine?.workspaceId === e.workspaceId && !problem(routine, state.agents) &&
      !newest.some(other => other.source.id === e.source.id && isOpen(other));
    const notes = notesText(e.notes);
    return <li className="ag-row ag-run-row" key={e.id}>
      {there ? <button type="button" className="ag-run-open" title="Open" onClick={() => openThread(e.threadId)}>{content}</button>
        : <div className="ag-run-static">{content}</div>}
      {e.check ? <details className="ag-check"><summary className={e.check.passed ? 'ok' : 'bad'}>{checkText(e.check)} · <code>{e.check.command}</code></summary><pre>{e.check.output || 'No output.'}</pre></details> : null}
      {(notes || canRecover || isOpen(e)) && <div className="ag-run-actions">
        {notes ? <button className={`ag-notes ${e.notes.problem ? 'warn' : ''}`} onClick={() => openAgents('memory', agentOf(e, state))}>{notes}</button> : null}
        {canRecover && <>
          {there ? <button className="btn sm" disabled={busy} onClick={() => recover(e, 'continue')}>Continue</button> : null}
          <button className="btn sm" disabled={busy} onClick={() => recover(e, 'retry')}>Retry</button>
        </>}
        {e.state === 'paused' ? <button className="btn sm" disabled={busy} onClick={() => action(() => call('automation:resume', e.id))}>{e.resumeAt ? 'Resume now' : 'Resume'}</button> : null}
        {isOpen(e) ? <button className="btn sm" disabled={busy} onClick={() => action(() => call('automation:cancel', e.id))}>Cancel</button> : null}
      </div>}
    </li>;
  })}</ul>;
}
