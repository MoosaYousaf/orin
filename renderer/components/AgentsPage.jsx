import { PanelLeftOpen } from 'lucide-react';
import { openAgents, setUi, useStore } from '../store.js';
import { Agents } from './Agents.jsx';
import { Routines } from './Routines.jsx';

// The Agents page in the sidebar: the saved profiles, and the routines that give them work.
export default function AgentsPage() {
  const sidebar = useStore(s => s.ui.sidebar);
  const part = useStore(s => s.ui.agentsPage);
  return <div className="agents-page">
    <header className="topbar drag">
      {!sidebar ? <button className="icon-btn no-drag" title="Show sidebar" onClick={() => setUi({ sidebar: true })}><PanelLeftOpen size={16} /></button> : null}
      <span className="crumb-title">Agents</span>
      <span className="grow" />
      <div className="segmented no-drag market-tabs" role="group" aria-label="Agents pages">
        <button aria-pressed={part === 'agents'} className={part === 'agents' ? 'on' : ''} onClick={() => openAgents('agents')}>Profiles</button>
        <button aria-pressed={part === 'routines'} className={part === 'routines' ? 'on' : ''} onClick={() => openAgents('routines')}>Routines</button>
      </div>
    </header>
    <div className="agents-scroll"><div className="agents-body">{part === 'routines' ? <Routines /> : <Agents />}</div></div>
  </div>;
}
