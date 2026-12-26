import { lazy, Suspense } from 'react';
import { PanelLeftOpen } from 'lucide-react';
import { openAgents, setUi, useStore } from '../store.js';
import { Agents } from './Agents.jsx';
import { Routines } from './Routines.jsx';

const AgentActivity = lazy(() => import('../extensions/AgentActivity.jsx'));

// The Agents page: the saved profiles, the routines that give them work, and in the official build the Agent manager.
// One button opens all of it, and the plan decides what each part can do.
export default function AgentsPage() {
  const sidebar = useStore(s => s.ui.sidebar);
  const part = useStore(s => s.ui.agentsPage);
  const official = useStore(s => s.app.access?.edition === 'official');
  const pro = useStore(s => !!s.app.access?.capabilities?.advancedOrchestration);
  const parts = [...(official ? [['activity', 'Activity']] : []), ['agents', 'Profiles'], ['routines', 'Routines']];
  return <div className="agents-page">
    <header className="topbar drag">
      {!sidebar ? <button className="icon-btn no-drag" title="Show sidebar" onClick={() => setUi({ sidebar: true })}><PanelLeftOpen size={16} /></button> : null}
      <span className="crumb-title">Agents</span>
      <span className="grow" />
      <div className="segmented no-drag market-tabs" role="group" aria-label="Agents pages">
        {parts.map(([id, label]) => (
          <button key={id} aria-pressed={part === id} className={part === id ? 'on' : ''} onClick={() => openAgents(id)}>{label}{id === 'activity' && !pro ? <span className="plan-tag">Pro</span> : null}</button>
        ))}
      </div>
    </header>
    {part === 'activity' && official
      ? <Suspense fallback={null}><AgentActivity /></Suspense>
      : <div className="agents-scroll"><div className="agents-body">{part === 'routines' ? <Routines /> : <Agents />}</div></div>}
  </div>;
}
