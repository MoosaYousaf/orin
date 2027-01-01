import { useEffect, useMemo, useState } from 'react';
import { ChevronRight } from 'lucide-react';
import { guard, openInSplit, useStore } from '../store.js';
import { elapsed } from './Message.jsx';
import { ProviderLogo } from './ProviderLogo.jsx';

const STATE = { queued: 'Starting', running: 'Working', done: 'Done', failed: 'Failed', stopped: 'Stopped' };
const count = (n, word) => `${n} ${word}${n === 1 ? '' : 's'}`;

// The agents that work on one message, under its reply. turn: the id of the user's message (task.turn in planner.js).
// A click opens the conversation of an agent in a split pane.
export function TurnAgents({ threadId, turn }) {
  const runs = useStore(s => s.runs);
  const threads = useStore(s => s.app.threads);
  const connections = useStore(s => s.app.connections);
  const approvals = useStore(s => s.approvals);
  const waitingThreads = useMemo(() => new Set(approvals.map(a => a.threadId)), [approvals]);
  const tasks = useMemo(() => (turn ? Object.values(runs).filter(r => r.threadId === threadId).flatMap(r => r.tasks.filter(t => t.turn === turn)) : []), [runs, threadId, turn]);
  const working = tasks.filter(t => ['queued', 'running'].includes(t.status)).length;
  const [now, setNow] = useState(Date.now());
  useEffect(() => {
    if (!working) return;
    setNow(Date.now());
    const timer = setInterval(() => setNow(Date.now()), 1000);
    return () => clearInterval(timer);
  }, [working]);
  if (!tasks.length) return null;
  const failed = tasks.filter(t => t.status === 'failed').length;
  return (
    <section className="turn-agents" aria-label="Agents of this reply">
      <div className="turn-agents-head" role="status">{working ? `${count(working, 'agent')} working` : count(tasks.length, 'agent')}{working && working < tasks.length ? ` · ${tasks.length - working} ended` : ''}{failed ? ` · ${failed} failed` : ''}</div>
      {tasks.map(t => {
        const connection = connections.find(c => c.id === t.engineer.connectionId);
        const open = threads.some(x => x.id === t.threadId);
        const time = t.startedAt ? elapsed((t.endedAt || now) - t.startedAt) : '';
        const waiting = waitingThreads.has(t.threadId);
        const label = waiting ? 'Waiting for you' : t.review && t.status === 'running' ? 'Reviewing' : STATE[t.status] || t.status;
        const body = <>
          {connection ? <ProviderLogo connection={connection} size={15} /> : <span className="logo" />}
          <strong>{t.name || t.engineer.label.split(' · ')[0]}</strong>
          <span className="turn-agent-task">{t.title}</span>
          <span className={`turn-agent-state ${waiting ? 'waiting' : t.status}`}>{label}{time ? ` · ${time}` : ''}</span>
          {open ? <ChevronRight size={13} aria-hidden="true" /> : null}
        </>;
        return open
          ? <button key={`${t.threadId}:${t.n}`} className="turn-agent" title="Open this agent beside the conversation" onClick={guard(() => openInSplit(t.threadId))}>{body}</button>
          : <div key={`${t.threadId}:${t.n}`} className="turn-agent">{body}</div>;
      })}
    </section>
  );
}
