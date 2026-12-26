import { lazy, Suspense, useRef, useState } from 'react';
import '../agents.css';
import { PanelLeftOpen, Plus, Search, Trash2, Users } from 'lucide-react';
import { askConfirm, call, openAgents, setUi, useStore } from '../store.js';
import { AgentForm } from './Agents.jsx';
import { Mark } from './Mark.jsx';
import { Memory } from './Memory.jsx';
import { ProviderLogo } from './ProviderLogo.jsx';
import { Routines, Runs } from './Routines.jsx';
import { Select } from './Select.jsx';
import { agentOf, isOpen, needsYou, organization, stateText, useAutomation, when } from './useAutomation.js';

const AgentActivity = lazy(() => import('../extensions/AgentActivity.jsx'));

const minutes = from => { const m = Math.floor((Date.now() - from) / 60000); return m < 1 ? 'now' : m < 60 ? `${m}m` : `${Math.floor(m / 60)}h`; };

// What an agent does now, in a few words. tone: 'live', 'wait', or 'idle'.
function statusOf(agent, state, connection) {
  const runs = state.executions.filter(e => isOpen(e) && agentOf(e, state) === agent.id);
  const wait = runs.find(needsYou), run = wait || runs.find(e => e.state !== 'queued') || runs[0];
  if (run) return { tone: wait ? 'wait' : ['starting', 'running'].includes(run.state) ? 'live' : 'idle', text: `${stateText(run)} · ${minutes(run.startedAt || run.createdAt)}` };
  if (agent.held) return { tone: 'off', text: 'Held by plan limit' };
  if (!agent.active) return { tone: 'off', text: 'Inactive' };
  if (!connection?.ready || connection.capped) return { tone: 'wait', text: 'Connection unavailable' };
  const next = Math.min(...state.routines.filter(r => r.agentId === agent.id && r.nextAt).map(r => r.nextAt));
  return { tone: 'idle', text: Number.isFinite(next) ? `Next: ${when(next)}` : 'Idle' };
}

function Entry({ on, level = 0, logo, tone, name, text, onPick, ...rest }) {
  return <button className={`ag-entry ${on ? 'on' : ''}`} aria-current={on || undefined} style={level ? { paddingInlineStart: 10 + Math.min(level, 4) * 18 } : undefined} onClick={onPick} {...rest}>
    <span className={`ag-logo ${tone || ''}`}>{logo}</span>
    <span className="ag-entry-text"><strong>{name}</strong><small>{text}</small></span>
  </button>;
}

// The Agents page: the team on the left, and the runs, routines, and profile of the selected agent on the right.
export default function AgentsPage() {
  const sidebar = useStore(s => s.ui.sidebar);
  const part = useStore(s => s.ui.agentsPage);
  const chosen = useStore(s => s.ui.agentsPick);
  const { connections, workspaces, modes } = useStore(s => s.app);
  const official = useStore(s => s.app.access?.edition === 'official');
  const automation = useAutomation();
  const { state, error, busy, action } = automation;
  const [search, setSearch] = useState('');
  const [workspace, setWorkspace] = useState('');
  const [draft, setDraft] = useState(0);
  // An open profile form with changes asks before it goes away.
  const dirty = useRef(false);
  const go = async (nextPart, pick) => {
    if (dirty.current && !await askConfirm({ title: 'Discard the changes to this profile?', message: 'They are not saved yet.', confirmLabel: 'Discard', danger: true })) return;
    dirty.current = false;
    openAgents(nextPart, pick);
  };
  const agents = state?.agents || [];
  const pick = ['all', 'new'].includes(chosen) || (chosen === 'overseer' && official) || agents.some(a => a.id === chosen) ? chosen : 'all';
  const agent = agents.find(a => a.id === pick) || null;
  const tab = agent || !['profile', 'memory'].includes(part) ? part : 'runs';
  const linkOf = a => connections.find(c => c.id === a.connectionId);
  const logoOf = a => (linkOf(a) ? <ProviderLogo connection={linkOf(a)} size={18} /> : <Users size={16} />);
  const readOnly = !!state?.readOnly.includes('agents');
  const query = search.trim().toLowerCase();
  const listed = organization(agents).filter(([a]) => (!query || [a.name, a.model, linkOf(a)?.name].join(' ').toLowerCase().includes(query)) &&
    (!workspace || a.workspaceId === workspace || state.routines.some(r => r.agentId === a.id && r.workspaceId === workspace)));
  const waiting = state ? agents.map(a => [a, state.executions.find(e => needsYou(e) && agentOf(e, state) === a.id)]).filter(([, run]) => run) : [];
  const open = state?.executions.filter(isOpen).length || 0;
  const save = async (id, input) => {
    const saved = await call('automation:save', 'agents', id || null, input);
    dirty.current = false;
    await action(async () => {});
    setDraft(n => n + 1);
    if (!id) openAgents('profile', saved.id);
  };
  const toggle = () => action(async () => {
    if (!agent.active && !(await call('models:list', agent.connectionId)).some(m => m.id === agent.model)) throw new Error('This model is unavailable. Change the profile before you activate it.');
    await call('automation:save', 'agents', agent.id, { active: !agent.active });
  });
  const remove = () => action(async () => {
    if (!await askConfirm({ title: `Delete ${agent.name}?`, message: 'This deletes the saved profile and its notes.', confirmLabel: 'Delete', danger: true })) return;
    await call('automation:remove', 'agents', agent.id);
    dirty.current = false;
    openAgents('runs', 'all');
  });
  const status = agent && statusOf(agent, state, linkOf(agent));
  const manager = agent && agents.find(a => a.id === agent.managerId);
  const facts = agent && [linkOf(agent)?.name || 'Connection unavailable', agent.model || 'Default model', [...(modes.cli || []), ...(modes.api || [])].find(m => m.id === agent.mode)?.label,
    agent.workspaceId ? workspaces.find(w => w.id === agent.workspaceId)?.name || 'Workspace unavailable' : agent.detachedWorkspace && 'Workspace removed', manager && `Reports to ${manager.name}`].filter(Boolean).join(' · ');
  const tabs = [['runs', 'Runs'], ['routines', 'Routines'], ...(agent ? [['memory', 'Memory'], ['profile', 'Profile']] : [])];

  return <div className="agents-page">
    <header className="topbar drag">
      {!sidebar ? <button className="icon-btn no-drag" title="Show sidebar" onClick={() => setUi({ sidebar: true })}><PanelLeftOpen size={16} /></button> : null}
      <span className="crumb-title">Agents</span>
      <span className="grow" />
      {workspaces.length > 1 ? <Select label="Filter by workspace" value={workspace} onPick={setWorkspace} options={[['', 'All workspaces'], ...workspaces.map(w => [w.id, w.name])]} /> : null}
      <button className="btn primary sm no-drag" disabled={!state || readOnly} onClick={() => go('profile', 'new')}><Plus size={14} /> New agent</button>
    </header>
    <div className="ag-split">
      <nav className="ag-list" aria-label="Agents">
        <label className="side-search"><Search size={14} /><input type="search" value={search} placeholder="Search agents" aria-label="Search agents" spellCheck={false} onChange={e => setSearch(e.target.value)} /></label>
        <Entry on={pick === 'all'} logo={<Users size={16} />} tone={open ? 'live' : ''} name="All agents" text={open ? `${open} open ${open === 1 ? 'run' : 'runs'}` : `${agents.length} ${agents.length === 1 ? 'agent' : 'agents'}`} onPick={() => go(['profile', 'memory'].includes(tab) ? 'runs' : tab, 'all')} />
        {official ? <Entry on={pick === 'overseer'} logo={<Mark size={18} />} name="Overseer runs" text="Plans and engineers" onPick={() => go('runs', 'overseer')} /> : null}
        {waiting.length ? <><h3>Needs you</h3>{waiting.map(([a, run]) => <Entry key={a.id} logo={logoOf(a)} tone="wait" name={a.name} text={run.delegation?.task?.split('\n')[0] || run.reason || stateText(run)} data-needs={a.id} onPick={() => go('runs', a.id)} />)}</> : null}
        {listed.length ? <h3>Team</h3> : null}
        {listed.map(([a, level]) => { const now = statusOf(a, state, linkOf(a)); return <Entry key={a.id} on={pick === a.id} level={level} logo={logoOf(a)} tone={now.tone} name={a.name} text={now.text} data-agent={a.id} onPick={() => go(tab, a.id)} />; })}
        {state && !agents.length ? <p className="ag-none">No agents yet.</p> : state && !listed.length ? <p className="ag-none">No agent matches.</p> : null}
      </nav>
      <main className="ag-main"><div className="ag-body">
        {state?.warnings.map((warning, i) => <p className="hint warn" key={i}>{warning}</p>)}
        {readOnly ? <p className="hint warn">Agent profiles are read only in this version of Orchestaff.</p> : null}
        {error ? <p className="hint warn" role="alert">{error}</p> : null}
        {!state ? null : pick === 'new' ? <>
          <h2>New agent</h2>
          <p className="ag-facts">An agent is a model with a job. A manager gives tasks to the active agents that report to it. Each run uses your plan or API credit.</p>
          <AgentForm key="new" initial={null} agents={agents} readOnly={readOnly} onDirty={value => { dirty.current = value; }} onCancel={() => go('runs', 'all')} onSave={save} />
        </> : <>
          <div className="ag-head">
            <div className="grow">
              <h2>{agent ? agent.name : pick === 'overseer' ? 'Overseer runs' : 'All agents'}</h2>
              <p className="ag-facts">{agent ? <><span className={`ag-dot ${status.tone}`} />{status.text} · {facts}</> : pick === 'overseer' ? 'Each run has a plan and engineers in their own git worktrees.' : agents.length ? 'The runs and routines of the whole team.' : 'Add an agent, then give it a routine.'}</p>
            </div>
            {agent ? <>
              <button className="btn" disabled={readOnly || busy} onClick={toggle}>{agent.active ? 'Deactivate' : 'Activate'}</button>
              <button className="icon-btn" title="Delete agent" aria-label={`Delete ${agent.name}`} disabled={readOnly || busy} onClick={remove}><Trash2 size={15} /></button>
            </> : null}
          </div>
          {pick === 'overseer' ? null : <div className="ag-tabs" role="group" aria-label="Parts of this agent">{tabs.map(([id, label]) => <button key={id} aria-pressed={tab === id} className={tab === id ? 'on' : ''} onClick={() => go(id, pick)}>{label}</button>)}</div>}
          {tab === 'profile' ? <AgentForm key={`${agent.id}-${draft}`} initial={agent} agents={agents} readOnly={readOnly} onDirty={value => { dirty.current = value; }} onCancel={() => { dirty.current = false; setDraft(n => n + 1); }} onSave={save} />
            : tab === 'memory' ? <Memory key={pick} automation={automation} agent={agent} />
            : tab === 'routines' && pick !== 'overseer' ? <Routines key={pick} automation={automation} agent={agent} />
            : <Suspense fallback={null}><AgentActivity agent={agent} overseer={pick === 'overseer'} workspace={workspace}>{pick === 'overseer' ? null : <Runs automation={automation} agent={agent} />}</AgentActivity></Suspense>}
        </>}
      </div></main>
    </div>
  </div>;
}
