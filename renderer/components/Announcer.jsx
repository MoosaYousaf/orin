import { useEffect, useRef, useState } from 'react';
import { useStore, getState } from '../store.js';

const what = request => request.questions ? `The model asks: ${request.questions[0]?.question || ''}`
  : request.kind === 'sign-in' ? `${request.server} needs you to sign in.`
  : `Approval needed: ${request.server} wants to run ${request.tool}.`;

// VoiceOver hears what changes while the focus is somewhere else: a reply ends, or the model waits for the user. The
// streaming text itself is not announced, because it changes many times a second.
export function Announcer() {
  const running = useStore(s => Object.keys(s.live).join());
  const approvals = useStore(s => s.approvals);
  const last = useRef({ running: [], seen: new Set(approvals.map(a => a.id)) });
  const [said, setSaid] = useState({ id: 0, text: '' });
  useEffect(() => {
    const now = running ? running.split(',') : [], { seen } = last.current;
    const { app, threads } = getState();
    const title = id => app.threads.find(t => t.id === id)?.title || 'Conversation';
    const news = last.current.running.filter(id => !now.includes(id) && threads[id]?.task == null).map(id => {
      const reply = threads[id]?.messages.at(-1);
      return `${reply?.stopped ? 'Reply stopped' : reply?.error ? 'Reply failed' : 'Reply finished'}: ${title(id)}.`;
    });
    for (const a of approvals) if (!seen.has(a.id)) { seen.add(a.id); news.push(`${what(a)} ${title(a.threadId)}.`); }
    last.current.running = now;
    if (news.length) setSaid(s => ({ id: s.id + 1, text: news.join(' ') }));
  }, [running, approvals]);
  // A new element for each message, so the same words are read again.
  return <div className="sr-only announcer" aria-live="polite"><span key={said.id}>{said.text}</span></div>;
}
