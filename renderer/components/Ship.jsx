import { useRef, useState } from 'react';
import { Check, CircleAlert, X } from 'lucide-react';
import { buildHandoff, changedPaths, safe, shipChecks } from '../../electron/ship.mjs';
import { review, TEST_LABEL } from '../review.mjs';
import { useModal } from '../focus.js';
import { useStore, getState, setUi, call, errorText, focusPane, openThread, toast } from '../store.js';
import { setDraft } from './Composer.jsx';

// The app window shows one Ship dialog, for the conversation in ui.ship (set by shipThread in store.js).
export function Ship() {
  const ship = useStore(s => s.ui.ship);
  const thread = useStore(s => ship && s.threads[ship.threadId]);
  return ship && thread ? <ShipDialog key={ship.threadId} ship={ship} thread={thread} /> : null;
}

const MARK = { ok: Check, warn: CircleAlert, no: X };
const MIXED = { before: 'changed before this conversation too', another: 'changed by another conversation too' };

export function ShipChecks({ checks }) {
  return <ul className="ship-checks">{checks.map(c => {
    const Mark = MARK[c.state];
    return <li key={c.text} className={c.state}><Mark size={13} aria-hidden="true" />{c.text}</li>;
  })}</ul>;
}

function ShipDialog({ ship, thread }) {
  const box = useRef(null);
  const [work, setWork] = useState(ship.work);
  const [facts, setFacts] = useState(ship.facts);
  const [picked, setPicked] = useState(() => new Set((ship.work?.files || []).filter(f => f.own && !f.conflict).map(f => f.path)));
  const [message, setMessage] = useState(ship.commit);
  const [push, setPush] = useState(false);
  const [handoff, setHandoff] = useState(() => {
    const { testState } = review(thread.messages.filter(m => m.role === 'assistant').flatMap(m => m.parts));
    return buildHandoff({ title: thread.title, messages: thread.messages, notes: ship.notes, files: changedPaths(thread.messages), tests: testState ? TEST_LABEL[testState] : '' });
  });
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState(ship.error || '');
  const close = () => { if (!busy) setUi({ ship: null }); };
  useModal(box, close);
  const own = (work?.files || []).filter(f => f.own && !picked.has(f.path)).length;
  const commits = (work?.ahead || 0) + (picked.size ? 1 : 0);
  const canPush = work?.remote && !work.detached && (commits > 0 || !work.upstream);
  const pushing = push && canPush;
  // The checks as they will be after Ship.
  const checks = shipChecks({ ...facts, handoff: true, git: work && { ...facts.git, uncommitted: own, ahead: pushing ? 0 : commits, upstream: work.upstream || pushing } });
  const toggle = file => setPicked(set => { const next = new Set(set); if (!next.delete(file)) next.add(file); return next; });
  const submit = async event => {
    event.preventDefault();
    setBusy(true); setError('');
    try {
      const result = await call('ship:run', thread.id, { paths: [...picked], message, push: pushing, handoff });
      if (result.error) {
        // The steps that worked are not offered again.
        setWork(result.work); setFacts(result.facts); setError(result.error);
        if (result.commit) setPicked(new Set());
        return;
      }
      setDraft(result.threadId, result.handoff);
      setUi({ ship: null });
      if (getState().ui.panes.includes(thread.id)) focusPane(thread.id);
      await openThread(result.threadId);
      toast('Read the handoff, then send it.');
    } catch (e) { setError(errorText(e)); } finally { setBusy(false); }
  };
  return (
    <div className="overlay" onKeyDown={e => { if (e.key === 'Escape') close(); }}>
      <form className="dialog ship" role="dialog" aria-modal="true" aria-label={`Ship ${thread.title}`} ref={box} onSubmit={submit}>
        <div className="dialog-title">Ship “{thread.title}”</div>
        {work ? <section>
          <h3>Work</h3>
          {work.files.length ? <>
            <p className="hint">Select the files to commit on {work.branch}. The files that this conversation changed are selected.</p>
            <ul className="ship-files">{work.files.map(f => (
              <li key={f.path}><label className="check"><input type="checkbox" checked={picked.has(f.path)} disabled={busy || f.conflict} onChange={() => toggle(f.path)} /><span>{f.path}</span>
                {f.conflict ? <em>merge conflict</em> : f.mixed ? <em>{MIXED[f.mixed]}</em> : null}</label></li>
            ))}</ul>
          </> : <p className="hint">No changed files.</p>}
          {picked.size ? <label className="field"><span>Commit message</span><textarea rows={3} value={message} disabled={busy} onChange={e => setMessage(e.target.value)} /></label> : null}
          {canPush ? <label className="check"><input type="checkbox" checked={push} disabled={busy} onChange={e => setPush(e.target.checked)} /> {work.upstream ? `Push ${commits} commit${commits === 1 ? '' : 's'} to ${work.upstream}` : `Publish ${work.branch} to the remote`}</label> : null}
        </section> : null}
        <section>
          <h3>Handoff</h3>
          <label className="field"><span className="hint">The new conversation opens with this text in the message box. Nothing is sent until you send it.</span>
            <textarea className="ship-handoff" aria-label="Handoff" rows={12} value={handoff} disabled={busy} onChange={e => setHandoff(e.target.value)} /></label>
        </section>
        <section>
          <h3>{safe(checks) ? 'The old conversation will be safe to delete' : 'The old conversation is not safe to delete yet'}</h3>
          <ShipChecks checks={checks} />
          {facts.attachments.length ? <p className="hint">These attached files are deleted with it: {facts.attachments.join(', ')}.</p> : null}
          <p className="hint">Orchestaff does not delete it. File changes that a shell command made are listed above, but not as changes of this conversation.</p>
        </section>
        {error ? <p className="hint warn" role="alert">{error}</p> : null}
        <div className="dialog-actions">
          <button type="button" className="btn" disabled={busy} onClick={close}>Cancel</button>
          <button type="submit" className="btn primary" disabled={busy || !handoff.trim() || (picked.size > 0 && !message.trim())}>{busy ? 'Shipping…' : 'Ship'}</button>
        </div>
      </form>
    </div>
  );
}
