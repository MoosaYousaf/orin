import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import {
  ASSIST_PRESS_MS,
  MOVE_GUARD_MS,
  PREVIEW_LINES,
  REVIEW_COOL_MS,
  actionLabel,
  allowedChoices,
  alwaysLabel,
  clockDue,
  cwdLabelText,
  endsText,
  shortenMiddle,
  extractContent,
  inspectContent,
  inspectDiffs,
  isCoolDown,
  ownerInfo,
  questionAnswers,
  questionReady,
  rectMoved,
  sanitizeText,
  scanRequestMetadata
} from '../request-view.mjs';
import { answerApproval, answerQuestion, guard, openThread, setQuestionDraft, useStore } from '../store.js';

// One shared clock for all "Ends in" labels so values stay exact and tick together.
const clockSubscribers = new Set();
let clockTimer = null;
function subscribeClock(cb) {
  clockSubscribers.add(cb);
  if (!clockTimer) {
    clockTimer = setInterval(() => {
      const now = Date.now();
      for (const fn of clockSubscribers) fn(now);
    }, 1_000);
  }
  return () => {
    clockSubscribers.delete(cb);
    if (!clockSubscribers.size && clockTimer) {
      clearInterval(clockTimer);
      clockTimer = null;
    }
  };
}
export function useSharedNow(active = true, deadlines = []) {
  const [now, setNow] = useState(() => Date.now());
  const deadlinesRef = useRef(deadlines);
  deadlinesRef.current = deadlines;
  useEffect(() => {
    if (!active) return;
    setNow(Date.now());
    return subscribeClock(t => setNow(previous => (clockDue(previous, t, deadlinesRef.current) ? t : previous)));
  }, [active]);
  return now;
}

// Tracks real screen coordinates of an element. When it appears or shifts (scroll, resize, sibling change,
// collapse, new row), buttons ignore input for MOVE_GUARD_MS (500ms).
export function usePositionGuard(ref) {
  const rectRef = useRef(null);
  const movedAtRef = useRef(0);
  const timerRef = useRef(null);
  const [guarded, setGuarded] = useState(false);

  const arm = useCallback(() => {
    movedAtRef.current = Date.now();
    setGuarded(true);
    if (timerRef.current) clearTimeout(timerRef.current);
    timerRef.current = setTimeout(() => {
      timerRef.current = null;
      if (Date.now() - movedAtRef.current >= MOVE_GUARD_MS) setGuarded(false);
    }, MOVE_GUARD_MS + 10);
  }, []);

  const check = useCallback(() => {
    const el = ref.current;
    if (!el) return;
    const rect = el.getBoundingClientRect();
    const next = { top: rect.top, left: rect.left };
    if (rectRef.current && rectMoved(rectRef.current, next)) arm();
    rectRef.current = next;
  }, [arm, ref]);

  useLayoutEffect(() => {
    arm();
    return () => clearTimeout(timerRef.current);
  }, [arm]);

  useLayoutEffect(() => {
    check();
  });

  useEffect(() => {
    const el = ref.current;
    if (!el) return;
    const onMove = () => check();
    window.addEventListener('scroll', onMove, true);
    window.addEventListener('resize', onMove);
    let ro = null;
    if (typeof ResizeObserver !== 'undefined') {
      ro = new ResizeObserver(onMove);
      if (el.parentElement) ro.observe(el.parentElement);
      ro.observe(el);
    }
    return () => {
      window.removeEventListener('scroll', onMove, true);
      window.removeEventListener('resize', onMove);
      ro?.disconnect();
    };
  }, [check, ref]);

  const isGuarded = useCallback(() => movedAtRef.current > 0 && Date.now() - movedAtRef.current < MOVE_GUARD_MS, []);
  return { guarded, isGuarded, checkPosition: check };
}

function ignoreRepeatedConfirm(e) {
  if (e.repeat && (e.key === 'Enter' || e.key === ' ')) {
    e.preventDefault();
    e.stopPropagation();
  }
}

// Allow / Always button that only accepts its own pointerdown->click or keydown->keyup
// that began AFTER the button became available (not disabled, cooling, or move-guarded). A press without a pointer
// (VoiceOver: click detail 0) counts only on the focused button after ASSIST_PRESS_MS.
function SafeAllowButton({ buttonRef, className, disabled, guarded, isGuarded, cooling, label, ariaLabel, onConfirm }) {
  const available = !disabled && !cooling;
  const enabledAtRef = useRef(available ? Date.now() : Infinity);
  const pointerArmedRef = useRef(false);
  const keyArmedRef = useRef(null);

  useEffect(() => {
    if (available && !guarded) {
      enabledAtRef.current = Date.now();
    } else {
      enabledAtRef.current = Infinity;
      pointerArmedRef.current = false;
      keyArmedRef.current = null;
    }
  }, [available, guarded]);

  const canBegin = () => available && !isGuarded() && Date.now() >= enabledAtRef.current;

  return (
    <button
      ref={buttonRef}
      type="button"
      className={className}
      disabled={disabled || cooling}
      aria-disabled={guarded || undefined}
      aria-label={ariaLabel}
      data-cooling={cooling || undefined}
      onPointerDown={e => {
        if (e.button !== 0 || !canBegin()) {
          pointerArmedRef.current = false;
          return;
        }
        pointerArmedRef.current = true;
      }}
      onPointerCancel={() => { pointerArmedRef.current = false; }}
      onBlur={() => {
        pointerArmedRef.current = false;
        keyArmedRef.current = null;
      }}
      onKeyDown={e => {
        if (e.key !== 'Enter' && e.key !== ' ') return;
        // Suppress native click on Enter/Space so confirmation always requires keydown + keyup after enablement.
        e.preventDefault();
        if (e.repeat || !canBegin()) {
          keyArmedRef.current = null;
          e.stopPropagation();
          return;
        }
        keyArmedRef.current = e.key;
      }}
      onKeyUp={e => {
        if (e.key !== 'Enter' && e.key !== ' ') return;
        e.preventDefault();
        const armed = keyArmedRef.current === e.key;
        keyArmedRef.current = null;
        if (!armed || e.repeat || !available || isGuarded() || Date.now() < enabledAtRef.current) return;
        onConfirm();
      }}
      onClick={e => {
        const armed = pointerArmedRef.current;
        pointerArmedRef.current = false;
        if (!available || isGuarded() || Date.now() < enabledAtRef.current) return;
        const assisted = e.detail === 0 && document.activeElement === e.currentTarget && Date.now() - enabledAtRef.current >= ASSIST_PRESS_MS;
        if (!armed && !assisted) return;
        onConfirm();
      }}
    >
      {label}
    </button>
  );
}

function diffLineClass(line) {
  if (line.startsWith('@@')) return 'diff-hunk';
  if (line.startsWith('+') && !line.startsWith('+++')) return 'diff-add';
  if (line.startsWith('-') && !line.startsWith('---')) return 'diff-del';
  return 'diff-ctx';
}

function DiffBlock({ diffInfo, expanded, contentRef, onReview, showReview }) {
  if (!diffInfo.items.length) return null;
  let remaining = expanded ? Infinity : 8;
  return (
    <div className="req-box req-diff-box" ref={contentRef} tabIndex={-1} aria-label="Requested file changes">
      <div className="req-box-head">
        <span className="req-box-label">Changes</span>
      </div>
      <div className="req-diff-list">
        {diffInfo.items.map((item, idx) => {
          const shown = remaining === Infinity ? item.hunks : item.hunks.slice(0, Math.max(0, remaining));
          if (remaining !== Infinity) remaining = Math.max(0, remaining - shown.length);
          const hiddenLines = item.hunks.length - shown.length;
          return (
            <div key={`${item.path}-${idx}`} className="req-diff-file">
              <div className="req-diff-path"><code>{item.path || 'File'}</code>{!item.complete ? <span className="req-warning"> · Incomplete diff</span> : null}</div>
              {item.note ? <div className="req-diff-note">{item.note}</div> : null}
              {shown.length ? (
                <pre className="req-diff-pre">{shown.map((line, i) => <div key={i} className={diffLineClass(line)}>{line}</div>)}</pre>
              ) : null}
              {hiddenLines > 0 ? <div className="req-diff-more">{hiddenLines} more lines hidden</div> : null}
            </div>
          );
        })}
      </div>
      {showReview ? (
        <button type="button" className="btn sm req-review-btn" onKeyDown={ignoreRepeatedConfirm} onClick={e => { if (e.detail > 1) return; onReview(); }}>
          {expanded ? 'Collapse changes' : diffInfo.expandLabel || 'Review changes'}
        </button>
      ) : null}
    </div>
  );
}

export function RequestContent({ label, raw, expanded, contentRef, onReview, showReview = true }) {
  const info = useMemo(() => inspectContent(raw), [raw]);
  if (!info.safe) return null;
  const shown = info.truncated && !expanded ? info.preview : info.safe;
  return (
    <div className="req-box" ref={contentRef} tabIndex={-1} aria-label={label || 'Request content'}>
      <div className="req-box-head">
        <span className="req-box-label">{label || 'Details'}</span>
      </div>
      <pre className="approval-input">{shown}</pre>
      {showReview && info.truncated ? (
        <button
          type="button"
          className="btn sm req-review-btn"
          aria-expanded={expanded}
          onKeyDown={ignoreRepeatedConfirm}
          onClick={e => { if (e.detail > 1) return; onReview(); }}
        >
          {expanded ? 'Show fewer lines' : info.expandLabel}
        </button>
      ) : null}
    </div>
  );
}

function MetaLine({ request, thread, now, inbox }) {
  const owner = ownerInfo(request, thread);
  const ends = endsText(request, now);
  const cwd = request.cwd ? sanitizeText(request.cwd).text : '';
  return (
    <>
      <div className="req-meta-line">
        <span className="req-owner-kind">{owner.label}</span>
        {inbox ? (
          <button
            type="button"
            className="link req-owner-link"
            onKeyDown={ignoreRepeatedConfirm}
            onClick={guard(() => openThread(request.threadId))}
          >
            {owner.title}
          </button>
        ) : owner.title ? <span>{owner.title}</span> : null}
        {owner.workspace ? <span>{owner.workspace}</span> : null}
        {ends ? <span className="req-ends">{ends}</span> : null}
      </div>
      {cwd ? <div className="req-cwd">{cwdLabelText(request)} <code title={cwd}>{shortenMiddle(cwd)}</code></div> : null}
    </>
  );
}

function LocationsBlock({ locations, expanded, onReview }) {
  if (!locations.length) return null;
  const long = locations.length > PREVIEW_LINES;
  return (
    <div className="req-locations">
      <span className="req-box-label">Locations</span>
      <ul>
        {(expanded ? locations : locations.slice(0, PREVIEW_LINES)).map((loc, i) => {
          const p = sanitizeText(loc?.path || '').text;
          const line = Number.isFinite(loc?.line) ? `:${loc.line}` : '';
          return <li key={`${p}-${i}`}><code>{p}{line}</code></li>;
        })}
      </ul>
      {long ? (
        <button type="button" className="btn sm req-review-btn" aria-expanded={expanded} onKeyDown={ignoreRepeatedConfirm} onClick={e => { if (e.detail > 1) return; onReview(); }}>
          {expanded ? 'Show fewer locations' : `Show all ${locations.length} locations`}
        </button>
      ) : null}
    </div>
  );
}

// The one warning block of a request. The last point sits directly above the buttons.
function Notice({ points }) {
  if (!points.length) return null;
  return (
    <div className="req-notice" role="note">
      <ul>{points.map((point, i) => <li key={i}>{point}</li>)}</ul>
    </div>
  );
}

function KeyHints({ hints }) {
  if (!hints) return null;
  return <div className="req-key-hints" aria-hidden="true">{hints}</div>;
}

export function Approval({
  request,
  inbox = false,
  thread = null,
  now: externalNow,
  busy = false,
  guarded: externalGuarded = false,
  isGuarded: externalIsGuarded = null,
  expanded: controlledExpanded,
  onToggleExpand,
  onDecide,
  allowRef = null,
  error = '',
  hints = null
}) {
  const localRef = useRef(null);
  const contentRef = useRef(null);
  const diffRef = useRef(null);
  const agentTextRef = useRef(null);
  const coolTimerRef = useRef(null);
  const deadline = request.endsAt ?? request.expiresAt;
  const sharedNow = useSharedNow(externalNow === undefined && Boolean(deadline), [deadline]);
  const now = externalNow ?? sharedNow;

  const localPos = usePositionGuard(localRef);
  const guarded = externalGuarded || localPos.guarded;
  const isGuarded = useCallback(() => Boolean(externalIsGuarded?.()) || localPos.isGuarded(), [externalIsGuarded, localPos]);

  const [localExpanded, setLocalExpanded] = useState(false);
  const expanded = controlledExpanded ?? localExpanded;
  const [readyAt, setReadyAt] = useState(0);
  const [cooling, setCooling] = useState(false);

  const extracted = useMemo(() => extractContent(request), [request]);
  const info = useMemo(() => inspectContent(extracted.text), [extracted.text]);
  const agentTextInfo = useMemo(() => inspectContent(typeof request.contentText === 'string' ? request.contentText : ''), [request.contentText]);
  const diffInfo = useMemo(() => inspectDiffs(request.diffs), [request.diffs]);
  const owner = useMemo(() => ownerInfo(request, thread), [request, thread]);
  const metaScan = useMemo(() => scanRequestMetadata(request, owner), [request, owner]);
  const action = useMemo(() => actionLabel(request), [request]);

  const reasonInfo = useMemo(() => inspectContent(extracted.reason), [extracted.reason]);
  const locations = Array.isArray(request.locations) ? request.locations : [];

  const hasTruncatedContent = info.truncated;
  const hasTruncatedAgentText = agentTextInfo.truncated;
  const hasTruncatedDiff = diffInfo.truncated;
  // Every received field that does not show in full is behind Review, with or without full details.
  const long = hasTruncatedContent || hasTruncatedAgentText || hasTruncatedDiff || reasonInfo.truncated || locations.length > PREVIEW_LINES;
  const needsReview = long && !expanded;
  const choices = allowedChoices(request, { inbox });
  const isSignIn = request.kind === 'sign-in';
  const noDetail = request.detail === false;
  const ariaTarget = `${action}, ${owner.label}: ${owner.title}`;

  const sanitizedBlockedPath = request.blockedPath ? sanitizeText(request.blockedPath).text : '';
  const sanitizedServer = sanitizeText(request.server || '').text;
  const sanitizedTool = sanitizeText(request.tool || '').text;
  const detailNote = request.detailNote ? sanitizeText(request.detailNote).text : '';
  const notShown = request.truncated ? sanitizeText(request.truncated).text.replace(/^…\s*\((.*)\)$/, '$1') : '';
  const points = [
    request.cwdOutside && 'Runs outside this workspace folder.',
    metaScan.hasHidden && metaScan.warning,
    info.warning,
    diffInfo.warning,
    !metaScan.fields.includes('reason') && reasonInfo.warning,
    notShown && `Not shown in full: ${notShown}.`,
    !choices.has('allow') && !detailNote && !(inbox && noDetail) && 'This request can only be denied here.',
    inbox && noDetail && 'Open the conversation to allow it.',
    noDetail && 'The agent did not send all details.',
    detailNote
  ].filter(Boolean);

  const prevExpandedRef = useRef(expanded);
  useEffect(() => {
    const justOpened = expanded && !prevExpandedRef.current;
    prevExpandedRef.current = expanded;
    if (!justOpened || !long) return;
    const untilTime = Date.now() + REVIEW_COOL_MS;
    setReadyAt(untilTime);
    setCooling(true);
    if (coolTimerRef.current) clearTimeout(coolTimerRef.current);
    coolTimerRef.current = setTimeout(() => {
      coolTimerRef.current = null;
      setCooling(false);
    }, REVIEW_COOL_MS + 10);
    // Focus goes to the content box, never to Allow.
    queueMicrotask(() => {
      const target = hasTruncatedDiff && diffInfo.items.length
        ? diffRef.current
        : hasTruncatedContent && info.safe
          ? contentRef.current
          : agentTextRef.current || localRef.current?.querySelector('.req-box, .req-review-btn');
      target?.focus({ preventScroll: true });
    });
  }, [expanded, long, hasTruncatedContent, hasTruncatedDiff, diffInfo.items.length, info.safe]);

  useEffect(() => () => { if (coolTimerRef.current) clearTimeout(coolTimerRef.current); }, []);

  const toggleExpand = () => {
    if (onToggleExpand) onToggleExpand();
    else setLocalExpanded(v => !v);
  };

  const decide = decision => {
    if (busy || isGuarded()) return;
    if (decision !== 'deny' && (needsReview || isCoolDown(readyAt))) return;
    if (onDecide) onDecide(decision);
    else guard(() => answerApproval(request.id, decision))();
  };

  const title = isSignIn ? 'Connector sign-in' : 'Tool approval';
  const allowLabel = isSignIn ? 'Sign in' : 'Allow once';
  const denyLabel = isSignIn ? 'Skip' : 'Deny';

  return (
    <div ref={localRef} data-guarded={guarded || undefined} className={`approval${inbox ? ' req-card' : ''}`} role={inbox ? undefined : 'group'} aria-label={inbox ? undefined : title}>
      <div className="approval-title">
        <strong>{action}</strong>
        {!inbox && !isSignIn && sanitizedServer && sanitizedTool ? <span className="req-conv-sub"> · {sanitizedServer}: <code>{sanitizedTool}</code></span> : null}
      </div>
      <MetaLine request={request} thread={thread} now={now} inbox={inbox} />
      {isSignIn && !noDetail ? <div className="approval-detail">Sign in opens its page in your browser. The reply continues after you approve. Skip continues without {sanitizedServer}.</div> : null}
      {sanitizedBlockedPath ? <div className="approval-detail">Path: <code>{sanitizedBlockedPath}</code></div> : null}
      <LocationsBlock locations={locations} expanded={expanded} onReview={toggleExpand} />
      <RequestContent
        label={isSignIn ? 'Address' : extracted.label}
        raw={extracted.text}
        expanded={expanded}
        contentRef={contentRef}
        onReview={toggleExpand}
        showReview={!diffInfo.items.length || hasTruncatedContent}
      />
      <DiffBlock
        diffInfo={diffInfo}
        expanded={expanded}
        contentRef={diffRef}
        onReview={toggleExpand}
        showReview={hasTruncatedDiff}
      />
      <RequestContent
        label="Text from the agent"
        raw={request.contentText}
        expanded={expanded}
        contentRef={agentTextRef}
        onReview={toggleExpand}
        showReview={hasTruncatedAgentText}
      />
      <RequestContent
        label="Reason from the model"
        raw={extracted.reason}
        expanded={expanded}
        onReview={toggleExpand}
      />
      {needsReview && choices.has('allow') ? <div className="req-review-note">Review the full content above before allowing.</div> : null}
      {error ? <div className="req-error" role="alert">{error}</div> : null}
      <Notice points={points} />
      <div className="approval-actions">
        {choices.has('deny') ? (
          <button type="button" className="btn" disabled={busy} aria-disabled={guarded || undefined} aria-label={`${denyLabel}: ${ariaTarget}`} onKeyDown={ignoreRepeatedConfirm} onClick={() => decide('deny')}>{denyLabel}</button>
        ) : null}
        {!inbox && !isSignIn && choices.has('always') ? (
          <SafeAllowButton
            className="btn"
            disabled={busy || needsReview}
            guarded={guarded}
            isGuarded={isGuarded}
            cooling={cooling}
            label={alwaysLabel(request)}
            ariaLabel={`${alwaysLabel(request)}: ${owner.title}`}
            onConfirm={() => decide('always')}
          />
        ) : null}
        {inbox && noDetail ? (
          <button type="button" className="btn" disabled={busy} aria-label={`Open conversation: ${owner.title}`} onKeyDown={ignoreRepeatedConfirm} onClick={guard(() => openThread(request.threadId))}>Open conversation</button>
        ) : choices.has('allow') ? (
          <SafeAllowButton
            buttonRef={allowRef}
            className={`btn${needsReview || cooling ? '' : ' primary'}`}
            disabled={busy || needsReview}
            guarded={guarded}
            isGuarded={isGuarded}
            cooling={cooling}
            label={allowLabel}
            ariaLabel={`${allowLabel}: ${ariaTarget}`}
            onConfirm={() => decide('allow')}
          />
        ) : null}
      </div>
      <KeyHints hints={hints} />
    </div>
  );
}

// Questions from the model. Selections live in the store by request id, so they survive page changes and re-renders.
export function Question({
  request,
  inbox = false,
  thread = null,
  now: externalNow,
  busy = false,
  guarded: externalGuarded = false,
  isGuarded: externalIsGuarded = null,
  onAnswer,
  error = '',
  hints = null
}) {
  const localRef = useRef(null);
  const deadline = request.endsAt ?? request.expiresAt;
  const sharedNow = useSharedNow(externalNow === undefined && Boolean(deadline), [deadline]);
  const now = externalNow ?? sharedNow;

  const localPos = usePositionGuard(localRef);
  const guarded = externalGuarded || localPos.guarded;
  const isGuarded = useCallback(() => Boolean(externalIsGuarded?.()) || localPos.isGuarded(), [externalIsGuarded, localPos]);

  const draft = useStore(s => s.questionDrafts[request.id]);
  const picked = draft?.picked || {};
  const other = draft?.other || {};
  const questions = request.questions || [];
  const owner = useMemo(() => ownerInfo(request, thread), [request, thread]);
  const metaScan = useMemo(() => scanRequestMetadata(request, owner), [request, owner]);
  const action = useMemo(() => actionLabel(request), [request]);
  const ariaTarget = `${action}, ${owner.label}: ${owner.title}`;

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
    if (busy || isGuarded()) return;
    if (onAnswer) onAnswer(value);
    else guard(() => answerQuestion(request.id, value))();
  };

  return (
    <div ref={localRef} data-guarded={guarded || undefined} className={`question${inbox ? ' req-card' : ''}`} role={inbox ? undefined : 'group'} aria-label={inbox ? undefined : 'Questions from the model'}>
      <div className="approval-title"><strong>{action}</strong></div>
      <MetaLine request={request} thread={thread} now={now} inbox={inbox} />
      {questions.map(q => {
        const header = q.header ? sanitizeText(q.header).text : '';
        const qText = sanitizeText(q.question || '').text;
        return (
          <fieldset key={q.id} className="question-item">
            <legend>{header ? <span className="question-header">{header}</span> : null}{qText}</legend>
            <div className="question-options">
              {q.options.map(o => {
                const label = sanitizeText(o.label || '').text;
                const desc = o.description ? sanitizeText(o.description).text : '';
                return (
                  <button
                    type="button"
                    key={o.label}
                    disabled={busy}
                    aria-disabled={guarded || undefined}
                    className={`question-option ${(picked[q.id] || []).includes(o.label) ? 'on' : ''}`}
                    aria-pressed={(picked[q.id] || []).includes(o.label)}
                    onKeyDown={ignoreRepeatedConfirm}
                    onClick={() => { if (!busy && !isGuarded()) toggle(q, o.label); }}
                  >
                    <strong>{label}</strong>{desc ? <span>{desc}</span> : null}
                  </button>
                );
              })}
            </div>
            <input
              className="question-other"
              disabled={busy}
              aria-label={`Your own answer: ${qText}`}
              placeholder={q.multiSelect ? 'Add your own answer' : 'Or type your own answer'}
              value={other[q.id] || ''}
              onChange={e => changeOther(q, e.target.value)}
            />
          </fieldset>
        );
      })}
      {error ? <div className="req-error" role="alert">{error}</div> : null}
      <Notice points={[
        metaScan.hasHidden && metaScan.warning,
        request.droppedQuestions > 0 && `${request.droppedQuestions} more ${request.droppedQuestions === 1 ? 'question was' : 'questions were'} not shown.`,
        ...questions.filter(q => q.droppedOptions > 0).map(q => `${sanitizeText(q.header || q.question || '').text}: ${q.droppedOptions} more ${q.droppedOptions === 1 ? 'option was' : 'options were'} not shown.`)
      ].filter(Boolean)} />
      <div className="approval-actions">
        <button type="button" className="btn" disabled={busy} aria-disabled={guarded || undefined} aria-label={`Skip: ${ariaTarget}`} onKeyDown={ignoreRepeatedConfirm} onClick={() => send(null)}>Skip</button>
        <button type="button" className="btn primary" disabled={busy || !ready} aria-disabled={guarded || undefined} aria-label={`Send answers: ${ariaTarget}`} onKeyDown={ignoreRepeatedConfirm} onClick={() => send(answers)}>Send answers</button>
      </div>
      <KeyHints hints={hints} />
    </div>
  );
}
