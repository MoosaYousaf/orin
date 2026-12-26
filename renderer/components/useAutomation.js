import { useEffect, useRef, useState } from 'react';
import { call, errorText } from '../store.js';

// The saved agents, routines, and runs, read again on each change in main. One action runs at a time.
export function useAutomation() {
  const [state, setState] = useState(null);
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  const acting = useRef(false), latest = useRef(0);
  // Only the newest answer counts: runs can change several times during one read.
  const refresh = async () => { const n = ++latest.current; const next = await call('automation:state'); if (n === latest.current) setState(next); };
  useEffect(() => {
    const read = () => refresh().catch(e => setError(errorText(e)));
    read();
    const off = window.orin.on('automation-changed', read);
    return () => { latest.current = Infinity; off?.(); };
  }, []);
  const action = async fn => {
    if (acting.current) return;
    acting.current = true; setBusy(true); setError('');
    try { await fn(); await refresh(); } catch (e) { setError(errorText(e)); } finally { acting.current = false; setBusy(false); }
  };
  return { state, error, busy, action };
}

const STATES = { queued: 'Queued', starting: 'Starting', running: 'Working', waiting: 'Waiting for you', paused: 'Paused', completed: 'Completed', failed: 'Failed', canceled: 'Canceled', interrupted: 'Interrupted' };
export const isOpen = run => ['queued', 'starting', 'running', 'waiting', 'paused'].includes(run.state);
export const stateText = run => (run.checking ? 'Checking' : STATES[run.state]);
// A run that a person has to look at. Paused work with a time goes on by itself.
export const needsYou = run => run.state === 'waiting' || (run.state === 'paused' && !run.resumeAt);
export const agentOf = (run, state) => run.agentId || run.delegation?.agentId || state.routines.find(r => r.id === run.source.id)?.agentId || null;
// What a run did with the notes of its agent, or ''.
export function notesText(notes) {
  if (!notes) return '';
  if (notes.problem) return `Notes not saved: ${notes.problem}`;
  const say = (n, verb) => n && `${n} ${n === 1 ? 'note' : 'notes'} ${verb}`;
  return [say(notes.added, 'saved'), say(notes.removed, 'removed')].filter(Boolean).join(', ');
}
export const when = at => new Date(at).toLocaleString([], { weekday: 'short', month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit' });

// Managers first, each followed by its reports: [agent, level]. A damaged chain still lists every agent once.
export function organization(agents) {
  const rows = [], seen = new Set();
  const add = (agent, level) => { if (seen.has(agent.id)) return; seen.add(agent.id); rows.push([agent, level]); agents.filter(a => a.managerId === agent.id).forEach(a => add(a, level + 1)); };
  agents.filter(a => !agents.some(m => m.id === a.managerId)).forEach(a => add(a, 0));
  agents.forEach(a => add(a, 0));
  return rows;
}
