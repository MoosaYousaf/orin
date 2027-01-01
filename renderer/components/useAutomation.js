import { useEffect, useRef, useState } from 'react';
import { call, errorText } from '../store.js';

// The saved agents, routines, and runs, read again on each change in main. One action runs at a time.
export { agentOf, isOpen, needsYou, organization, when } from '../agents-nav.mjs';

export function useAutomation(enabled = true) {
  const [state, setState] = useState(null);
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  const acting = useRef(false), latest = useRef(0);
  // Only the newest answer counts: runs can change several times during one read.
  const refresh = async () => { const n = ++latest.current; const next = await call('automation:state'); if (n === latest.current) setState(next); };
  useEffect(() => {
    if (!enabled) {
      setState(null);
      setError('');
      return;
    }
    let active = true;
    const read = () => refresh().catch(e => { if (active) setError(errorText(e)); });
    read();
    const off = window.orin.on('automation-changed', read);
    return () => { active = false; latest.current++; off?.(); };
  }, [enabled]);
  const action = async fn => {
    if (acting.current) return;
    acting.current = true; setBusy(true); setError('');
    try { await fn(); await refresh(); } catch (e) { setError(errorText(e)); } finally { acting.current = false; setBusy(false); }
  };
  return { state, error, busy, action };
}

const STATES = { queued: 'Queued', starting: 'Starting', running: 'Working', waiting: 'Waiting for you', paused: 'Paused', completed: 'Completed', failed: 'Failed', canceled: 'Canceled', interrupted: 'Interrupted' };
export const stateText = run => (run.checking ? 'Checking' : STATES[run.state]);
// What a run did with the notes of its agent, or ''.
export function notesText(notes) {
  if (!notes) return '';
  if (notes.problem) return `Notes not saved: ${notes.problem}`;
  const say = (n, verb) => n && `${n} ${n === 1 ? 'note' : 'notes'} ${verb}`;
  return [say(notes.added, 'saved'), say(notes.removed, 'removed')].filter(Boolean).join(', ');
}
