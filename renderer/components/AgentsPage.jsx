import { lazy, Suspense, useCallback, useEffect, useRef, useState } from 'react';
import { ChevronRight, ClipboardCheck, FlaskConical, GitPullRequest, PanelLeftOpen, Plus, Trash2 } from 'lucide-react';
import { agentOf, agentStatus, isOpen, needsLabel, nextRoutine, organization, runCounts, summaryLine, when } from '../agents-nav.mjs';
import { askConfirm, call, getState, openAgents, setUi, toggleFocus, useStore } from '../store.js';
import { AgentForm } from './Agents.jsx';
import { Memory } from './Memory.jsx';
import { RequestInbox } from './RequestInbox.jsx';
import { Routines, Runs } from './Routines.jsx';
import { Select } from './Select.jsx';
import { stateText } from './useAutomation.js';

const AgentActivity = lazy(() => import('../extensions/AgentActivity.jsx'));

const starters = {
  nightly: {
    name: 'Nightly test check', icon: FlaskConical, detail: 'Report test failures. Works well as a daily routine.',
    instructions: 'Run the workspace test suite and report failures with relevant output. If a test needs to write files and access prevents it, report what was blocked.'
  },
  morning: {
    name: 'Morning change summary', icon: ClipboardCheck, detail: 'Summarize changes since yesterday. Works well as a daily routine.',
    instructions: 'Inspect the workspace and git history. Summarize what changed since yesterday, including notable files and unresolved issues. Do not modify files.'
  },
  review: {
    name: 'Code review', icon: GitPullRequest, detail: 'Review uncommitted changes.',
    instructions: 'Review staged and unstaged changes for bugs and missing coverage. Report findings with file and line references. Do not modify files.'
  }
};

export default function AgentsPage({ automation, agent, pick, tab, official, workspace, scope, setAgentsWorkspace, sidebarVisible }) {
  const focus = useStore(s => s.ui.focus);
  const starter = useStore(s => s.ui.agentsStarter);
  const reset = useStore(s => s.ui.agentsReset);
  const newDraft = useStore(s => s.ui.agentsDraft);
  const requestCount = useStore(s => s.approvals.length);
  const { connections, workspaces, modes } = useStore(s => s.app);
  const { state, error, busy, action } = automation;
  const [draft, setDraft] = useState(0);
  const [newRoutineFor, setNewRoutineFor] = useState(null);
  const [inboxVisible, setInboxVisible] = useState(false);
  const inboxRef = useRef(null);
  const showRequest = useCallback(id => inboxRef.current?.showRequest(id) || false, []);
  useEffect(() => { if (tab === 'routines') setNewRoutineFor(null); }, [tab]);
  useEffect(() => { if (pick !== 'all') setInboxVisible(false); }, [pick]);
  const agents = state?.agents || [];
  const readOnly = !!state?.readOnly.includes('agents');
  const save = async (id, input) => {
    const saved = await call('automation:save', 'agents', id || null, input);
    await action(async () => {});
    const ui = getState().ui;
    if (ui.agentsReset !== reset || ui.agentsPage !== 'profile' || ui.agentsPick !== pick || (pick === 'new' && ui.agentsDraft !== newDraft)) return;
    setUi({ agentsDirty: false });
    if (id) setDraft(n => n + 1);
    else openAgents('profile', saved.id);
  };
  const toggle = () => action(async () => {
    if (!agent.active && !(await call('models:list', agent.connectionId)).some(m => m.id === agent.model)) throw new Error('This model is unavailable. Change the profile before you activate it.');
    await call('automation:save', 'agents', agent.id, { active: !agent.active });
  });
  const remove = () => action(async () => {
    if (!await askConfirm({ title: `Delete ${agent.name}?`, message: 'This deletes the saved profile and its notes.', confirmLabel: 'Delete', danger: true })) return;
    await call('automation:remove', 'agents', agent.id);
    setUi({ agentsDirty: false });
    openAgents('runs', 'all');
  });
  const manager = agent && agents.find(a => a.id === agent.managerId);
  const routines = agent ? state.routines.filter(r => r.agentId === agent.id) : [];
  const runs = agent ? state.executions.filter(e => agentOf(e, state) === agent.id) : [];
  const last = runs.reduce((previous, run) => !isOpen(run) &&
    (!previous || (run.endedAt || run.createdAt) > (previous.endedAt || previous.createdAt)) ? run : previous, null);
  const next = nextRoutine(routines);
  const connection = agent && connections.find(c => c.id === agent.connectionId);
  const status = agent && agentStatus(agent, runs, connection);
  const facts = agent && [
    `State: ${status.label || status.detail || 'Active'}`,
    status.label && status.detail,
    next && `Next: ${next.name}, ${when(next.nextAt)}`,
    last && `Last result: ${stateText(last)}`,
    [connection?.name, agent.model || 'Default model',
      [...(modes.cli || []), ...(modes.api || [])].find(m => m.id === agent.mode)?.label].filter(Boolean).join(' · '),
    agent.workspaceId ? `Workspace: ${workspaces.find(w => w.id === agent.workspaceId)?.name || 'Unavailable'}` : agent.detachedWorkspace && 'Workspace removed',
    manager && `Reports to ${manager.name}`
  ].filter(Boolean);
  const tabs = [['runs', 'Runs'], ['routines', 'Routines'], ...(agent ? [['memory', 'Memory'], ['profile', 'Profile']] : [])];
  const heading = agent?.name || (pick === 'new' ? 'New agent' : pick === 'overseer' ? 'Overseer runs' : 'Overview');
  const inWorkspace = scope && runCounts(scope.executions).waiting;
  const headerWaiting = agent ? runCounts(scope?.byAgent.get(agent.id) || []).waiting : pick === 'all' ? requestCount : 0;
  const summary = scope && pick === 'all' && summaryLine(scope, undefined, requestCount);
  const go = (nextPart, nextPick) => { if (nextPart !== tab || nextPick !== pick) openAgents(nextPart, nextPick); };
  const onDirty = agentsDirty => setUi({ agentsDirty });
  const options = sidebarVisible ? [] : [
    ['all', ['Overview', needsLabel(requestCount)].filter(Boolean).join(' · ')],
    ...(official ? [['overseer', 'Overseer runs']] : []),
    ...(pick === 'new' ? [{ id: 'new', label: heading, disabled: true }] : []),
    ...organization(agents, a => scope.includes(a)).map(([a]) => {
      const { waiting } = runCounts(scope.byAgent.get(a.id) || []);
      return [a.id, [a.name, needsLabel(waiting)].filter(Boolean).join(' · ')];
    })
  ];
  if (!sidebarVisible && agent && !options.some(option => Array.isArray(option) && option[0] === pick)) {
    options.push({ id: pick, label: `${agent.name} (outside this workspace)`, disabled: true });
  }
  const empty = pick === 'all' && !agents.length && !state?.executions.length && !state?.routines.length;

  return <div className={`agents-page${pick === 'new' || tab === 'profile' ? ' ag-form-view' : ''}${empty && state ? ' ag-empty-view' : ''}`}>
    <div className="ag-main">
      <header className="ag-head drag">
        <div className="ag-header-inner">
          <div className="ag-header-title">
            <h1 title={heading}>{heading}</h1>
            {!sidebarVisible && <div className="ag-view-picker no-drag">
              <Select label="Agent view" title="Switch agent view" value={pick} onPick={id => go(id === 'overseer' || pick === 'new' ? 'runs' : tab, id)} options={options} />
            </div>}
            {!sidebarVisible && headerWaiting > 0 && <span className="ag-title-attention">{needsLabel(headerWaiting)}</span>}
          </div>
          <div className="ag-header-controls no-drag">
            {workspaces.length > 0 && <Select label="Filter by workspace" value={workspace} onPick={setAgentsWorkspace} options={[['', 'All workspaces'], ...workspaces.map(w => [w.id, w.name])]} />}
            {agent && <button className="btn sm" disabled={readOnly || busy} onClick={toggle}>{agent.active ? 'Deactivate' : 'Activate'}</button>}
            {!sidebarVisible && pick !== 'new' && <button className="btn sm" disabled={!state || readOnly} onClick={() => openAgents('profile', 'new')}><Plus size={14} /> New agent</button>}
            {!sidebarVisible && <button className="icon-btn" title="Show sidebar" onClick={() => { if (focus) toggleFocus(false); setUi({ sidebar: true }); }}><PanelLeftOpen size={16} /></button>}
          </div>
        </div>
      </header>
      <div className="ag-body">
        {state?.warnings.map((warning, i) => <p className="hint warn" key={i}>{warning}</p>)}
        {readOnly && <p className="hint warn">Agent profiles are read only in this version of Orchestaff.</p>}
        {error && <p className="hint warn" role="alert">{error}</p>}
        {scope?.elsewhere > 0 && <button className="link ag-other-workspaces" onClick={() => setAgentsWorkspace('')}>
          {scope.elsewhere}{inWorkspace ? ' more' : ''} {scope.elsewhere === 1 ? 'needs' : 'need'} you in other workspaces
        </button>}
        {state && (pick === 'new' ? <AgentForm key={newDraft} starter={starters[starter]} initial={null} agents={agents} readOnly={readOnly} onDirty={onDirty} onCancel={() => openAgents()} onSave={save} />
          : <>
            {facts ? <p className="ag-facts ag-agent-facts">{facts.map((fact, i) => <span key={i}>{fact}</span>)}</p>
              : summary && <p className="ag-facts">{summary}</p>}
            {pick === 'all' && tab !== 'profile' && <RequestInbox controlRef={inboxRef} onVisibilityChange={setInboxVisible} />}
            {!empty && pick !== 'overseer' && <div className="ag-tabs" role="group" aria-label={agent ? 'Agent sections' : 'Overview sections'}>{tabs.map(([id, label]) => <button key={id} aria-pressed={tab === id} className={tab === id ? 'on' : ''} onClick={() => go(id, pick)}>{label}</button>)}</div>}
            {empty && <section className="ag-empty" aria-label="Agent starters">
              {workspace && <p className="ag-facts">No agents in this workspace.</p>}
              <h2>Create your first agent</h2>
              <p>An agent is a model with a standing job you can run by hand or on a schedule.</p>
              <ul className="ag-nav-list">
                {Object.entries(starters).map(([id, { name, icon: Icon, detail }]) => <li key={id}>
                  <button className="ag-starter" disabled={readOnly} onClick={() => openAgents('profile', 'new', id)}>
                    <Icon size={18} aria-hidden="true" /><span><strong>{name}</strong><small>{detail}</small></span><ChevronRight size={16} aria-hidden="true" />
                  </button>
                </li>)}
              </ul>
            </section>}
            {tab === 'profile' ? <>
              <AgentForm key={`${agent.id}-${draft}`} initial={agent} agents={agents} readOnly={readOnly} onDirty={onDirty} onCancel={() => { onDirty(false); setDraft(n => n + 1); }} onSave={save} />
              <button className="ag-delete" title="Delete agent" aria-label={`Delete ${agent.name}`} disabled={readOnly || busy} onClick={remove}><Trash2 size={14} /> Delete agent</button>
            </> : tab === 'memory' ? <Memory key={pick} automation={automation} agent={agent} />
              : !empty && tab === 'routines' && pick !== 'overseer' ? <Routines key={pick} automation={automation} agent={agent} workspace={workspace} setAgentsWorkspace={setAgentsWorkspace} startNew={newRoutineFor === pick} />
              : <Suspense fallback={null}><AgentActivity agent={agent} overseer={pick === 'overseer'} workspace={workspace} requestsAbove={pick === 'all' && inboxVisible} showRequest={showRequest}>{pick === 'overseer' ? null : <Runs automation={automation} agent={agent} workspace={workspace} hideEmpty={empty} />}</AgentActivity></Suspense>}
            {agent && tab === 'runs' && !routines.length && <button className="link ag-add-routine" disabled={state.readOnly.includes('routines') || busy}
              onClick={() => { setNewRoutineFor(pick); go('routines', pick); }}>Add a routine</button>}
          </>)}
      </div>
    </div>
  </div>;
}
