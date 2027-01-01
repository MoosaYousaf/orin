import { useMemo, useState } from 'react';
import {
  actionLabel,
  allowedChoices,
  alwaysLabel,
  contentOf,
  endsText,
  inspectContent,
  ownerInfo,
  questionAnswers,
  questionReady
} from '../request-view.mjs';
import { answerApproval, answerQuestion, guard, openThread, setQuestionDraft, useStore } from '../store.js';

function ignoreRepeatedConfirm(e) {
  if (e.repeat && (e.key === 'Enter' || e.key === ' ')) {
    e.preventDefault();
    e.stopPropagation();
  }
}

export function RequestContent({ raw, expanded, onToggleExpand }) {
  const info = useMemo(() => inspectContent(raw), [raw]);
  if (!info.safe) return null;
  const shown = info.truncated && !expanded ? info.preview : info.safe;
  return (
    <div className="req-content">
      {info.hasHidden ? (
        <div className="req-warning" role="note">{info.warning}</div>
      ) : null}
      <pre className="approval-input">{shown}</pre>
      {info.truncated ? (
        <button
          type="button"
          className="link req-expand"
          aria-expanded={expanded}
          onKeyDown={ignoreRepeatedConfirm}
          onClick={onToggleExpand}
        >
          {expanded ? 'Show fewer lines' : info.expandLabel}
        </button>
      ) : null}
    </div>
  );
}

function OwnerLine({ request, thread, inbox }) {
  if (!inbox) return null;
  const owner = ownerInfo(request, thread);
  return (
    <div className="req-owner">
      <span className="req-owner-kind">{owner.label}</span>
      <span aria-hidden="true">·</span>
      <button
        type="button"
        className="link req-owner-link"
        onKeyDown={ignoreRepeatedConfirm}
        onClick={guard(() => openThread(request.threadId))}
      >
        {owner.title}
      </button>
    </div>
  );
}

function MetaFooter({ request, folder, now }) {
  const ends = endsText(request, now);
  return (
    <>
      {folder ? <div className="req-meta"><span className="req-meta-label">Folder</span> <code>{folder}</code></div> : null}
      {request.description ? (
        <div className="req-reason">
          <span className="req-meta-label">Reason from the model</span>
          <span>{request.description}</span>
        </div>
      ) : null}
      {ends ? <div className="req-ends">{ends}</div> : null}
    </>
  );
}

export function Approval({
  request,
  inbox = false,
  thread = null,
  folder = '',
  now = Date.now(),
  busy = false,
  guarded = false,
  expanded: controlledExpanded,
  onToggleExpand,
  onDecide,
  allowRef = null
}) {
  const [localExpanded, setLocalExpanded] = useState(false);
  const expanded = controlledExpanded ?? localExpanded;
  const toggleExpand = onToggleExpand || (() => setLocalExpanded(v => !v));

  const raw = useMemo(() => contentOf(request), [request]);
  const info = useMemo(() => inspectContent(raw), [raw]);
  const needsReview = request.kind !== 'sign-in' && request.detail !== false && info.truncated && !expanded;
  const choices = allowedChoices(request, { inbox });
  const isSignIn = request.kind === 'sign-in';
  const noDetail = request.detail === false;
  const where = request.cwd || folder || '';

  const decide = decision => {
    if (busy || guarded) return;
    if (onDecide) onDecide(decision);
    else guard(() => answerApproval(request.id, decision))();
  };

  const reviewOrAllow = () => {
    if (busy || guarded) return;
    if (needsReview) {
      toggleExpand();
      return;
    }
    decide('allow');
  };

  if (isSignIn) {
    return (
      <div className={`approval${inbox ? ' req-card' : ''}`} role={inbox ? undefined : 'group'} aria-label={inbox ? undefined : 'Connector sign-in'}>
        <OwnerLine request={request} thread={thread} inbox={inbox} />
        <div className="approval-title">
          {inbox ? actionLabel(request) : <><strong>{request.server}</strong> needs you to sign in.</>}
        </div>
        {noDetail ? (
          <div className="approval-detail">This provider did not send details for this request.{inbox ? ' Open the conversation to inspect it.' : ''}</div>
        ) : (
          <div className="approval-detail">Sign in opens its page in your browser. The reply continues after you approve. Skip continues without {request.server}.</div>
        )}
        <MetaFooter request={request} folder={inbox ? where : ''} now={now} />
        <div className="approval-actions">
          {choices.has('deny') ? (
            <button type="button" className="btn" disabled={busy} aria-disabled={guarded || undefined} onKeyDown={ignoreRepeatedConfirm} onClick={() => decide('deny')}>Skip</button>
          ) : null}
          {inbox && noDetail ? (
            <button type="button" className="btn" disabled={busy} onKeyDown={ignoreRepeatedConfirm} onClick={guard(() => openThread(request.threadId))}>Open conversation</button>
          ) : choices.has('allow') ? (
            <button ref={allowRef} type="button" className="btn primary" disabled={busy} aria-disabled={guarded || undefined} onKeyDown={ignoreRepeatedConfirm} onClick={() => decide('allow')}>Sign in</button>
          ) : null}
        </div>
      </div>
    );
  }

  return (
    <div className={`approval${inbox ? ' req-card' : ''}`} role={inbox ? undefined : 'group'} aria-label={inbox ? undefined : 'Tool approval'}>
      <OwnerLine request={request} thread={thread} inbox={inbox} />
      <div className="approval-title">
        {inbox ? (
          <strong>{actionLabel(request)}</strong>
        ) : (
          <>Allow <strong>{request.server}</strong> to run <code>{request.tool}</code>?</>
        )}
      </div>
      {request.blockedPath ? <div className="approval-detail">Path: <code>{request.blockedPath}</code></div> : null}
      {noDetail ? (
        <div className="approval-detail">
          This provider did not send details for this request.{inbox ? ' Open the conversation to inspect it before allowing.' : ''}
        </div>
      ) : (
        <RequestContent raw={raw} expanded={expanded} onToggleExpand={toggleExpand} />
      )}
      {inbox ? (
        <MetaFooter request={request} folder={where} now={now} />
      ) : (
        <>
          {request.description ? (
            <div className="req-reason">
              <span className="req-meta-label">Reason from the model</span>
              <span>{request.description}</span>
            </div>
          ) : null}
          {endsText(request, now) ? <div className="req-ends">{endsText(request, now)}</div> : null}
        </>
      )}
      <div className="approval-actions">
        {choices.has('deny') ? (
          <button type="button" className="btn" disabled={busy} aria-disabled={guarded || undefined} onKeyDown={ignoreRepeatedConfirm} onClick={() => decide('deny')}>Deny</button>
        ) : null}
        {!inbox && choices.has('always') ? (
          <button type="button" className="btn" disabled={busy} aria-disabled={guarded || undefined} onKeyDown={ignoreRepeatedConfirm} onClick={() => decide('always')}>{alwaysLabel(request)}</button>
        ) : null}
        {inbox && noDetail ? (
          <button type="button" className="btn" disabled={busy} onKeyDown={ignoreRepeatedConfirm} onClick={guard(() => openThread(request.threadId))}>Open conversation</button>
        ) : choices.has('allow') || (needsReview && !noDetail) ? (
          <button ref={allowRef} type="button" className={`btn ${needsReview ? '' : 'primary'}`} disabled={busy} aria-disabled={guarded || undefined} onKeyDown={ignoreRepeatedConfirm} onClick={reviewOrAllow}>
            {needsReview ? 'Review' : 'Allow once'}
          </button>
        ) : null}
      </div>
    </div>
  );
}

// Questions from the model. Selections live in the store by request id, so they survive page changes and re-renders.
export function Question({
  request,
  inbox = false,
  thread = null,
  folder = '',
  now = Date.now(),
  busy = false,
  guarded = false,
  onAnswer
}) {
  const draft = useStore(s => s.questionDrafts[request.id]);
  const picked = draft?.picked || {};
  const other = draft?.other || {};
  const questions = request.questions || [];
  const where = request.cwd || folder || '';

  const toggle = (q, label) => setQuestionDraft(request.id, prev => {
    const nowPicked = prev.picked?.[q.id] || [];
    const nextPicked = q.multiSelect
      ? (nowPicked.includes(label) ? nowPicked.filter(l => l !== label) : [...nowPicked, label])
      : [label];
    const nextOther = !q.multiSelect ? { ...prev.other, [q.id]: '' } : prev.other;
    return { picked: { ...prev.picked, [q.id]: nextPicked }, other: nextOther };
  });

  const changeOther = (q, value) => setQuestionDraft(request.id, prev => ({
    picked: !q.multiSelect && value ? { ...prev.picked, [q.id]: [] } : prev.picked,
    other: { ...prev.other, [q.id]: value }
  }));

  const answers = questionAnswers(questions, draft);
  const ready = questionReady(questions, draft);

  const send = value => {
    if (busy || guarded) return;
    if (onAnswer) onAnswer(value);
    else guard(() => answerQuestion(request.id, value))();
  };

  return (
    <div className={`question${inbox ? ' req-card' : ''}`} role={inbox ? undefined : 'group'} aria-label={inbox ? undefined : 'Questions from the model'}>
      <OwnerLine request={request} thread={thread} inbox={inbox} />
      {inbox ? <div className="approval-title"><strong>{actionLabel(request)}</strong></div> : null}
      {questions.map(q => (
        <fieldset key={q.id} className="question-item">
          <legend>{q.header ? <span className="question-header">{q.header}</span> : null}{q.question}</legend>
          <div className="question-options">
            {q.options.map(o => (
              <button
                type="button"
                key={o.label}
                disabled={busy}
                aria-disabled={guarded || undefined}
                className={`question-option ${(picked[q.id] || []).includes(o.label) ? 'on' : ''}`}
                aria-pressed={(picked[q.id] || []).includes(o.label)}
                onKeyDown={ignoreRepeatedConfirm}
                onClick={() => { if (!busy && !guarded) toggle(q, o.label); }}
              >
                <strong>{o.label}</strong>{o.description ? <span>{o.description}</span> : null}
              </button>
            ))}
          </div>
          <input
            className="question-other"
            disabled={busy}
            aria-label={`Your own answer: ${q.question}`}
            placeholder={q.multiSelect ? 'Add your own answer' : 'Or type your own answer'}
            value={other[q.id] || ''}
            onChange={e => changeOther(q, e.target.value)}
          />
        </fieldset>
      ))}
      {inbox ? <MetaFooter request={request} folder={where} now={now} /> : (endsText(request, now) ? <div className="req-ends">{endsText(request, now)}</div> : null)}
      <div className="approval-actions">
        <button type="button" className="btn" disabled={busy} aria-disabled={guarded || undefined} onKeyDown={ignoreRepeatedConfirm} onClick={() => send(null)}>Skip</button>
        <button type="button" className="btn primary" disabled={busy || !ready} aria-disabled={guarded || undefined} onKeyDown={ignoreRepeatedConfirm} onClick={() => send(answers)}>Send answers</button>
      </div>
    </div>
  );
}
