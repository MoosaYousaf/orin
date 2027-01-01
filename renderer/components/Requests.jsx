import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import {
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
  requestEnded,
  sanitizeText,
  scanRequestMetadata
} from '../request-view.mjs';
import { answerApproval, answerQuestion, guard, openThread, setQuestionDraft, useStore } from '../store.js';

// The inbox and each conversation list own their clock.
export function useRequestNow(deadlines) {
  const [now, setNow] = useState(() => Date.now());
  const deadlinesRef = useRef(deadlines);
  deadlinesRef.current = deadlines;
  const active = deadlines.length > 0;
  useEffect(() => {
    if (!active) return;
    setNow(Date.now());
    const timer = setInterval(() => {
      const t = Date.now();
      setNow(previous => clockDue(previous, t, deadlinesRef.current) ? t : previous);
    }, 1000);
    return () => clearInterval(timer);
  }, [active]);
  return now;
}

// Tracks real screen coordinates of an element. When it appears or shifts (scroll, resize, sibling change,
// collapse, new row), buttons ignore input for MOVE_GUARD_MS (500ms).
function usePositionGuard(ref, active) {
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
    if (!active) return;
    arm();
    return () => clearTimeout(timerRef.current);
  }, [active, arm]);

  useLayoutEffect(() => {
    if (active) check();
  });

  useEffect(() => {
    const el = ref.current;
    if (!active || !el) return;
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
  }, [active, check, ref]);

  const isGuarded = () => {
    check();
    return Date.now() - movedAtRef.current < MOVE_GUARD_MS;
  };
  return { guarded, isGuarded };
}

function useRequestCard(request, { inbox, now, busy, externalGuarded, externalIsGuarded }) {
  const localRef = useRef(null);
  const answering = useRef(false);
  const localPos = usePositionGuard(localRef, !inbox);
  const guarded = inbox ? externalGuarded : localPos.guarded;
  const isGuarded = inbox ? externalIsGuarded : localPos.isGuarded;
  const ended = requestEnded(request, now);
  const disabled = busy || ended;
  const blocksPress = () => busy || requestEnded(request) || isGuarded();

  useLayoutEffect(() => {
    if (inbox) return;
    const card = localRef.current;
    return () => {
      if (!answering.current || !card?.contains(document.activeElement)) return;
      const thread = card.closest('.thread');
      if (!thread) return;
      const cards = [...thread.querySelectorAll('[data-conversation-request]')];
      const index = cards.indexOf(card);
      const candidates = [...cards.slice(index + 1), ...cards.slice(0, index)];
      queueMicrotask(() => {
        if (document.activeElement !== document.body || !thread.isConnected) return;
        const next = candidates.find(el => el.isConnected && !el.hasAttribute('data-ended'));
        (next || thread.querySelector('.composer textarea'))?.focus();
      });
    };
  }, [inbox]);

  const answer = async submit => {
    if (answering.current) return;
    answering.current = true;
    try {
      await submit();
    } catch (error) {
      answering.current = false;
      throw error;
    }
  };

  const cardProps = {
    ref: localRef,
    tabIndex: inbox ? undefined : -1,
    'data-conversation-request': inbox ? undefined : '',
    'data-ended': ended || undefined,
    'data-guarded': guarded || undefined,
    onClickCapture: e => {
      if (e.target.closest('button') && (e.detail > 1 || blocksPress())) {
        e.preventDefault();
        e.stopPropagation();
      }
    }
  };
  const buttonProps = { disabled, 'aria-disabled': guarded || undefined, onKeyDown: ignoreRepeatedConfirm };
  return { localRef, cardProps, buttonProps, guarded, blocksPress, disabled, answer };
}

function ignoreRepeatedConfirm(e) {
  if (e.repeat && (e.key === 'Enter' || e.key === ' ')) {
    e.preventDefault();
    e.stopPropagation();
  }
}

// Allow / Always button that only accepts its own pointerdown->click or keydown->keyup
// that began AFTER the button became available (not disabled, cooling, or move-guarded). A press without a pointer
// (VoiceOver: click detail 0) counts on the focused button after the guards clear.
function SafeAllowButton({ buttonRef, className, disabled, guarded, isGuarded, cooling, label, ariaLabel, onConfirm }) {
  const available = !disabled && !cooling;
  const pointerArmedRef = useRef(false);
  const keyArmedRef = useRef(null);

  useLayoutEffect(() => {
    if (!available || guarded) {
      pointerArmedRef.current = false;
      keyArmedRef.current = null;
    }
  }, [available, guarded]);

  const canBegin = () => available && !guarded && !isGuarded();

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
        if (!armed || e.repeat || !canBegin()) return;
        onConfirm();
      }}
      onClick={e => {
        const armed = pointerArmedRef.current;
        pointerArmedRef.current = false;
        if (!canBegin()) return;
        const assisted = e.detail === 0 && document.activeElement === e.currentTarget;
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

function DiffBlock({ diffInfo, expanded, contentRef, onReview, showReview, buttonProps }) {
  if (!diffInfo.items.length) return null;
  let remaining = expanded ? Infinity : 8;
  return (
    <div className="req-box" ref={contentRef} tabIndex={-1} aria-label="Requested file changes">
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
              <div className="req-diff-path"><code>{item.path || 'File'}</code></div>
              {shown.length ? (
                <pre className="req-diff-pre">{shown.map((line, i) => <div key={i} className={diffLineClass(line)}>{line}</div>)}</pre>
              ) : null}
              {hiddenLines > 0 ? <div className="req-diff-more">{hiddenLines} more lines hidden</div> : null}
            </div>
          );
        })}
      </div>
      {showReview ? (
        <button type="button" className="btn sm req-review-btn" {...buttonProps} onClick={onReview}>
          {expanded ? 'Collapse changes' : diffInfo.expandLabel || 'Review changes'}
        </button>
      ) : null}
    </div>
  );
}

function RequestContent({ label, raw, expanded, contentRef, onReview, buttonProps, showReview = true }) {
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
          {...buttonProps}
          onClick={onReview}
        >
          {expanded ? 'Show fewer lines' : info.expandLabel}
        </button>
      ) : null}
    </div>
  );
}

function MetaLine({ request, thread, now, inbox, buttonProps }) {
  const owner = ownerInfo(request, thread);
  const ends = endsText(request, now);
  const cwd = request.origin === 'cli' ? sanitizeText(request.cwd).text : '';
  return (
    <>
      <div className="req-meta-line">
        <span className="req-owner-kind">{owner.label}</span>
        {inbox ? (
          <button
            type="button"
            className="link req-owner-link"
            {...buttonProps}
            onClick={guard(() => openThread(request.threadId))}
          >
            {owner.title}
          </button>
        ) : owner.title ? <span>{owner.title}</span> : null}
        {owner.workspace ? <span>{owner.workspace}</span> : null}
        {ends ? <span className="req-ends">{ends}</span> : null}
      </div>
      {request.origin === 'cli' ? (
        <div className="req-cwd">{cwd ? <>{cwdLabelText(request)} <code title={cwd}>{shortenMiddle(cwd)}</code></> : 'Folder not reported'}</div>
      ) : null}
    </>
  );
}

function LocationsBlock({ locations, expanded, onReview, buttonProps }) {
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
        <button type="button" className="btn sm req-review-btn" aria-expanded={expanded} {...buttonProps} onClick={onReview}>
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
  now,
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
  const { localRef, cardProps, buttonProps, guarded, blocksPress, disabled, answer } = useRequestCard(
    request, { inbox, now, busy, externalGuarded, externalIsGuarded }
  );
  const contentRef = useRef(null);
  const diffRef = useRef(null);
  const agentTextRef = useRef(null);
  const coolTimerRef = useRef(null);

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
  const openToAllow = inbox && noDetail && allowedChoices(request).has('allow');
  const ariaTarget = `${action}, ${owner.label}: ${owner.title}`;

  const sanitizedBlockedPath = request.blockedPath ? sanitizeText(request.blockedPath).text : '';
  const sanitizedServer = sanitizeText(request.server || '').text;
  const sanitizedTool = sanitizeText(request.tool || '').text;
  const detailNote = request.detailNote ? sanitizeText(request.detailNote).text : '';
  const notShown = request.truncated ? sanitizeText(request.truncated).text.replace(/^…\s*\((.*)\)$/, '$1') : '';
  const points = [
    request.origin === 'cli' && request.cwdOutside && 'Runs outside this workspace folder.',
    metaScan.hasHidden && metaScan.warning,
    info.warning,
    diffInfo.warning,
    ...diffInfo.items.flatMap(item => [
      !item.complete && (item.path ? `Incomplete diff: ${item.path}.` : 'Incomplete diff.'),
      item.note
    ]),
    !metaScan.fields.includes('reason') && reasonInfo.warning,
    notShown && `Not shown in full: ${notShown}.`,
    !choices.has('allow') && !detailNote && !openToAllow && 'This request can only be denied here.',
    openToAllow && 'Open the conversation to allow it.',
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
    if (blocksPress()) return;
    if (decision !== 'deny' && (needsReview || isCoolDown(readyAt))) return;
    if (onDecide) onDecide(decision);
    else guard(() => answer(() => answerApproval(request.id, decision)))();
  };

  const title = isSignIn ? 'Connector sign-in' : 'Tool approval';
  const allowLabel = isSignIn ? 'Sign in' : 'Allow once';
  const denyLabel = isSignIn ? 'Skip' : 'Deny';

  return (
    <div {...cardProps} className={`approval${inbox ? ' req-card' : ''}`} role={inbox ? undefined : 'group'} aria-label={inbox ? undefined : title}>
      <div className="approval-title">
        <strong>{action}</strong>
        {!inbox && !isSignIn && sanitizedServer && sanitizedTool ? <span className="req-conv-sub"> · {sanitizedServer}: <code>{sanitizedTool}</code></span> : null}
      </div>
      <MetaLine request={request} thread={thread} now={now} inbox={inbox} buttonProps={buttonProps} />
      {isSignIn && !noDetail ? <div className="approval-detail">Sign in opens its page in your browser. The reply continues after you approve. Skip continues without {sanitizedServer}.</div> : null}
      {sanitizedBlockedPath ? <div className="approval-detail">Path: <code>{sanitizedBlockedPath}</code></div> : null}
      <LocationsBlock locations={locations} expanded={expanded} onReview={toggleExpand} buttonProps={buttonProps} />
      <RequestContent
        label={isSignIn ? 'Address' : extracted.label}
        raw={extracted.text}
        expanded={expanded}
        contentRef={contentRef}
        onReview={toggleExpand}
        buttonProps={buttonProps}
        showReview={!diffInfo.items.length || hasTruncatedContent}
      />
      <DiffBlock
        diffInfo={diffInfo}
        expanded={expanded}
        contentRef={diffRef}
        onReview={toggleExpand}
        buttonProps={buttonProps}
        showReview={hasTruncatedDiff}
      />
      <RequestContent
        label="Text from the agent"
        raw={request.contentText}
        expanded={expanded}
        contentRef={agentTextRef}
        onReview={toggleExpand}
        buttonProps={buttonProps}
        showReview={hasTruncatedAgentText}
      />
      <RequestContent
        label="Reason from the model"
        raw={extracted.reason}
        expanded={expanded}
        onReview={toggleExpand}
        buttonProps={buttonProps}
      />
      {needsReview && choices.has('allow') ? <div className="req-review-note">Review the full content above before allowing.</div> : null}
      {error ? <div className="req-error">{error}</div> : null}
      <Notice points={points} />
      <div className="approval-actions">
        {choices.has('deny') ? (
          <button type="button" className="btn" {...buttonProps} aria-label={`${denyLabel}: ${ariaTarget}`} onClick={() => decide('deny')}>{denyLabel}</button>
        ) : null}
        {!inbox && !isSignIn && choices.has('always') ? (
          <SafeAllowButton
            className="btn"
            disabled={disabled || needsReview}
            guarded={guarded}
            isGuarded={blocksPress}
            cooling={cooling}
            label={alwaysLabel(request)}
            ariaLabel={`${alwaysLabel(request)}: ${owner.title}`}
            onConfirm={() => decide('always')}
          />
        ) : null}
        {inbox && noDetail ? (
          <button type="button" className="btn" {...buttonProps} aria-label={`Open conversation: ${owner.title}`} onClick={guard(() => openThread(request.threadId))}>Open conversation</button>
        ) : choices.has('allow') ? (
          <SafeAllowButton
            buttonRef={allowRef}
            className={`btn${needsReview || cooling ? '' : ' primary'}`}
            disabled={disabled || needsReview}
            guarded={guarded}
            isGuarded={blocksPress}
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
  now,
  busy = false,
  guarded: externalGuarded = false,
  isGuarded: externalIsGuarded = null,
  onAnswer,
  error = '',
  hints = null
}) {
  const { cardProps, buttonProps, blocksPress, disabled, answer } = useRequestCard(
    request, { inbox, now, busy, externalGuarded, externalIsGuarded }
  );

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
    if (blocksPress()) return;
    if (onAnswer) onAnswer(value);
    else guard(() => answer(() => answerQuestion(request.id, value)))();
  };

  return (
    <div {...cardProps} className={`question${inbox ? ' req-card' : ''}`} role={inbox ? undefined : 'group'} aria-label={inbox ? undefined : 'Questions from the model'}>
      <div className="approval-title"><strong>{action}</strong></div>
      <MetaLine request={request} thread={thread} now={now} inbox={inbox} buttonProps={buttonProps} />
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
                    {...buttonProps}
                    className={`question-option ${(picked[q.id] || []).includes(o.label) ? 'on' : ''}`}
                    aria-pressed={(picked[q.id] || []).includes(o.label)}
                    onClick={() => toggle(q, o.label)}
                  >
                    <strong>{label}</strong>{desc ? <span>{desc}</span> : null}
                  </button>
                );
              })}
            </div>
            <input
              className="question-other"
              disabled={disabled}
              aria-label={`Your own answer: ${qText}`}
              placeholder={q.multiSelect ? 'Add your own answer' : 'Or type your own answer'}
              value={other[q.id] || ''}
              onChange={e => changeOther(q, e.target.value)}
            />
          </fieldset>
        );
      })}
      {error ? <div className="req-error">{error}</div> : null}
      <Notice points={[
        metaScan.hasHidden && metaScan.warning,
        request.droppedQuestions > 0 && `${request.droppedQuestions} more ${request.droppedQuestions === 1 ? 'question was' : 'questions were'} not shown.`,
        ...questions.filter(q => q.droppedOptions > 0).map(q => `${sanitizeText(q.header || q.question || '').text}: ${q.droppedOptions} more ${q.droppedOptions === 1 ? 'option was' : 'options were'} not shown.`)
      ].filter(Boolean)} />
      <div className="approval-actions">
        <button type="button" className="btn" {...buttonProps} aria-label={`Skip: ${ariaTarget}`} onClick={() => send(null)}>Skip</button>
        <button type="button" className="btn primary" {...buttonProps} disabled={disabled || !ready} aria-label={`Send answers: ${ariaTarget}`} onClick={() => send(answers)}>Send answers</button>
      </div>
      <KeyHints hints={hints} />
    </div>
  );
}
