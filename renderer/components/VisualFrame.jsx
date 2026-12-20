import { useContext, useEffect, useRef, useState } from 'react';
import { ThreadContext } from './Files.jsx';
import { getDraft, setDraft } from './Composer.jsx';
import { appendSuggestion } from '../reply-links.mjs';
import { call, guard, focusPane } from '../store.js';
import { receiver } from '../visual-events.mjs';

export function VisualFrame({ source, title }) {
  const [attempt, retry] = useState(0);
  // A new document gets a new browsing context, even on a provider correction.
  return <Frame key={JSON.stringify([source, attempt])} source={source} title={title} retry={() => retry(n => n + 1)} />;
}

function Frame({ source, title, retry }) {
  const threadId = useContext(ThreadContext);
  const [generation] = useState(() => crypto.randomUUID());
  const ref = useRef(null);
  const [height, setHeight] = useState(0);
  const [error, setError] = useState('');
  const [proposal, setProposal] = useState(null);
  useEffect(() => {
    const frame = ref.current;
    if (!frame) return;
    let ticket, timer, disposed = false, loaded = false;
    const onLoad = () => {
      if (loaded) setError('Preview navigation blocked.');
      loaded = true;
    };
    const revoke = url => call('visual:revoke', url).catch(() => {});
    const channel = receiver(frame.contentWindow, generation, (type, value) => {
      if (type === 'height') { clearTimeout(timer); setHeight(value); }
      else if (type === 'error') setError(value);
      else if (threadId || type === 'link') setProposal(current => current || { type, value });
    });
    window.addEventListener('message', channel.receive);
    call('visual:issue', generation, source).then(url => {
      if (disposed) return revoke(url);
      ticket = url;
      timer = setTimeout(() => setError('Preview did not start.'), 8000);
      frame.addEventListener('load', onLoad);
      frame.src = url;
    }).catch(reason => { if (!disposed) setError(reason.message || 'Preview unavailable.'); });
    return () => {
      disposed = true;
      clearTimeout(timer);
      frame.removeEventListener('load', onLoad);
      channel.revoke();
      window.removeEventListener('message', channel.receive);
      if (ticket) revoke(ticket);
    };
  }, [source, generation, error !== '']);
  const offer = value => guard(event => {
    if (!event.nativeEvent.isTrusted || !threadId) return;
    const next = appendSuggestion(getDraft(threadId), value);
    focusPane(threadId);
    setDraft(threadId, next);
    setProposal(null);
  });
  if (error) return <section className="visual-fallback">
    <div className="artifact-tools"><span role="alert">Preview unavailable · {error}</span>
      {threadId && <button className="code-btn" title="Append a repair request to the draft" onClick={offer('Please fix the preview “' + title.slice(0, 100) + '”. Reported error:\n' + error.slice(0, 2000))}>Fix with AI</button>}
      <button className="code-btn" onClick={retry}>Retry</button>
    </div>
    <pre className="artifact-source">{source}</pre>
  </section>;
  return <>
    {!height && <span className="muted" role="status">Preparing preview…</span>}
    <iframe ref={ref} name={generation} className="snippet-frame visual-frame" title={title}
      sandbox="allow-scripts" referrerPolicy="no-referrer" style={{ height: height || 1, visibility: height ? 'visible' : 'hidden' }} />
    {proposal && (threadId || proposal.type === 'link') && <div className="artifact-tools visual-proposal" role="status">
      <span>{proposal.type === 'link' ? 'Suggested link' : 'Suggested draft'} · {proposal.value}</span>
      {proposal.type === 'link' ?
        <button className="code-btn" onClick={guard(async event => {
          if (!event.nativeEvent.isTrusted) return;
          await call('open:external', proposal.value);
          setProposal(null);
        })}>Open in browser</button> :
        <button className="code-btn" onClick={offer(proposal.value)}>Add to draft</button>}
      <button className="code-btn" onClick={() => setProposal(null)}>Dismiss</button>
    </div>}
  </>;
}
