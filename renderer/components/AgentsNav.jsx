import { useState } from 'react';
import { Plus, Search, Users } from 'lucide-react';
import { agentStatus, needsLabel, nextRoutine, organization, runCounts, when } from '../agents-nav.mjs';
import { openAgents, useStore } from '../store.js';
import { Mark } from './Mark.jsx';
import { ProviderLogo } from './ProviderLogo.jsx';
import '../agents.css';

function Entry({ current, level = 0, icon, name, detail, status, tone, ...props }) {
  return <li>
    <button className={`ag-entry${current ? ' on' : ''}`} aria-current={current ? 'page' : undefined}
      style={level ? { paddingInlineStart: 8 + Math.min(level, 4) * 20 } : undefined} {...props}>
      {icon && <span className="ag-logo" aria-hidden="true">{icon}</span>}
      <span className="ag-entry-text"><strong title={name}>{name}</strong>{detail && <small title={detail}>{detail}</small>}</span>
      {status && <span className={`ag-nav-status ${tone || ''}`}>{status}</span>}
    </button>
  </li>;
}

export function AgentsNav({ automation: { state }, pick, tab, official, workspace, scope }) {
  const connections = useStore(s => s.app.connections);
  const requestCount = useStore(s => s.approvals.length);
  const [search, setSearch] = useState('');
  const query = search.trim().toLowerCase();
  const agents = state?.agents || [];
  const linkOf = a => connections.find(c => c.id === a.connectionId);
  const rows = organization(agents, a => (scope.includes(a) || a.id === pick) &&
    (!query || [a.name, a.model, linkOf(a)?.name].join(' ').toLowerCase().includes(query)));

  return <>
    <button className="side-action" disabled={!state || state.readOnly.includes('agents')} onClick={() => openAgents('profile', 'new')}><Plus size={15} /> New agent</button>
    <label className="side-search"><Search size={14} /><input type="search" value={search} placeholder="Search agents" aria-label="Search agents" spellCheck={false} onChange={e => setSearch(e.target.value)} /></label>
    <nav className="ag-nav" aria-label="Agents">
      <ul className="ag-nav-list">
        <Entry current={pick === 'all'} name="Overview" icon={<Users size={16} />} status={needsLabel(requestCount)} tone="attention"
          onClick={() => { if (pick !== 'all') openAgents(tab === 'routines' ? tab : 'runs', 'all'); }} />
        {official && <Entry current={pick === 'overseer'} name="Overseer runs" icon={<Mark size={16} />} onClick={() => { if (pick !== 'overseer') openAgents('runs', 'overseer'); }} />}
      </ul>
      {agents.length > 0 && <>
        <h2 id="agent-list-heading">Agents</h2>
        <ul className="ag-nav-list" aria-labelledby="agent-list-heading">
          {rows.map(([a, level]) => {
            const runs = scope.byAgent.get(a.id) || [];
            const { waiting } = runCounts(runs);
            const connection = linkOf(a);
            const next = nextRoutine(scope.routines.filter(r => r.agentId === a.id));
            const status = agentStatus(a, runs, connection);
            return <Entry key={a.id} current={pick === a.id} level={level} name={a.name}
              icon={connection ? <ProviderLogo connection={connection} size={16} /> : <Users size={15} />}
              detail={status.detail || (!scope.includes(a) ? 'Outside this workspace' : next && `Next: ${when(next.nextAt)}`)}
              status={status.label} tone={status.tone}
              aria-description={level ? `Reports to ${agents.find(m => m.id === a.managerId)?.name}` : undefined}
              data-agent={a.id} data-needs={waiting ? a.id : undefined}
              onClick={() => { if (pick !== a.id || (waiting && tab !== 'runs')) openAgents(waiting || pick === 'new' ? 'runs' : tab, a.id); }} />;
          })}
        </ul>
        {!rows.length && <p className="ag-none">{workspace ? 'No matching agents in this workspace.' : 'No matching agents.'}</p>}
      </>}
    </nav>
  </>;
}
