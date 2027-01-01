import { useCallback, useEffect, useImperativeHandle, useMemo, useRef, useState } from 'react';
import {
  MIN_LINGER_MS,
  MOVE_GUARD_MS,
  actionLabel,
  allowedChoices,
  isMoveGuarded,
  movedIds,
  ownerInfo,
  settledText,
  shouldIgnoreInboxKey,
  sortOldestFirst
} from '../request-view.mjs';
import { answerApproval, answerQuestion, useStore } from '../store.js';
import { Approval, Question } from './Requests.jsx';

export function RequestInbox({ controlRef, onVisibilityChange }) {
  const approvals = useStore(s => s.approvals);
  const threads = useStore(s => s.app?.threads || []);
  const workspaces = useStore(s => s.app?.workspaces || []);
  const focusRequests = useStore(s => s.ui.focusRequests || 0);

  const sectionRef = useRef(null);
  const headingRef = useRef(null);
  const rowRefs = useRef(new Map());
  const allowRefs = useRef(new Map());
  const pointerInside = useRef(false);
  const focusInside = useRef(false);
  const prevOrder = useRef([]);
  const movedAt = useRef(new Map());
  const seenIds = useRef(null);
  const settledTimers = useRef(new Map());
  const pendingRef = useRef(new Set());

  const [now, setNow] = useState(() => Date.now());
  const [busyIds, setBusyIds] = useState(() => new Set());
  const [expanded, setExpanded] = useState(() => ({}));
  const [guardTick, setGuardTick] = useState(0);
  const [announcement, setAnnouncement] = useState({ id: 0, text: '' });
  // Displayed rows keep settled items in place until min linger time passes and pointer & focus leave.
  const [rows, setRows] = useState(() => sortOldestFirst(approvals).map(req => ({ id: req.id, request: req, settled: null })));

  const threadById = useMemo(() => new Map(threads.map(t => [t.id, t])), [threads]);
  const workspaceById = useMemo(() => new Map(workspaces.map(w => [w.id, w])), [workspaces]);

  const flushSettled = useCallback(() => {
    const t = Date.now();
    setRows(current => {
      if (pointerInside.current || focusInside.current) return current;
      const next = current.filter(item => !item.settled || t - item.settled.at < MIN_LINGER_MS);
      return next.length === current.length ? current : next;
    });
  }, []);

  const scheduleFlush = useCallback((id, delay = MIN_LINGER_MS) => {
    const existing = settledTimers.current.get(id);
    if (existing) clearTimeout(existing);
    const timer = setTimeout(() => {
      settledTimers.current.delete(id);
      flushSettled();
    }, delay);
    settledTimers.current.set(id, timer);
  }, [flushSettled]);

  useEffect(() => () => {
    for (const timer of settledTimers.current.values()) clearTimeout(timer);
    settledTimers.current.clear();
  }, []);

  // Reconcile incoming live approvals with retained settled rows without reordering existing items.
  useEffect(() => {
    const liveMap = new Map(approvals.map(a => [a.id, a]));
    const nowTime = Date.now();

    setRows(current => {
      const keptIds = new Set();
      const updated = current.map(item => {
        keptIds.add(item.id);
        const live = liveMap.get(item.id);
        if (live) {
          return item.settled ? item : { ...item, request: live };
        }
        if (item.settled || pendingRef.current.has(item.id)) return item;
        // Request disappeared externally (expired or answered elsewhere): keep in place briefly.
        scheduleFlush(item.id, MIN_LINGER_MS);
        return { ...item, settled: { outcome: 'stale', at: nowTime } };
      });
      const added = sortOldestFirst(approvals.filter(a => !keptIds.has(a.id)))
        .map(req => ({ id: req.id, request: req, settled: null }));
      if (!added.length && updated.every((item, i) => item === current[i])) return current;
      return [...updated, ...added];
    });

    // Polite announcement for new requests after initial mount, without moving focus.
    if (seenIds.current === null) {
      seenIds.current = new Set(approvals.map(a => a.id));
      return;
    }
    const fresh = approvals.filter(a => !seenIds.current.has(a.id));
    if (fresh.length) {
      for (const req of fresh) seenIds.current.add(req.id);
      const first = fresh[0];
      const owner = ownerInfo(first, threadById.get(first.threadId));
      const text = fresh.length === 1
        ? `New request waiting: ${actionLabel(first)} from ${owner.title}.`
        : `${fresh.length} new requests waiting for your answer.`;
      setAnnouncement(s => ({ id: s.id + 1, text }));
    }
  }, [approvals, scheduleFlush, threadById]);

  // Track row index shifts so rows that move up ignore clicks and keys for 500ms.
  const orderIds = rows.map(r => r.id);
  const orderKey = orderIds.join('\n');
  useEffect(() => {
    const moved = movedIds(prevOrder.current, orderIds);
    prevOrder.current = orderIds;
    if (!moved.length) return;
    const t = Date.now();
    for (const id of moved) movedAt.current.set(id, t);
    setGuardTick(v => v + 1);
    const timer = setTimeout(() => setGuardTick(v => v + 1), MOVE_GUARD_MS + 10);
    return () => clearTimeout(timer);
  }, [orderKey]);

  // Keep expiry countdowns fresh while at least one active request has a deadline.
  const hasDeadline = rows.some(r => !r.settled && Number.isFinite(r.request.endsAt ?? r.request.expiresAt));
  useEffect(() => {
    if (!hasDeadline) return;
    const timer = setInterval(() => setNow(Date.now()), 30_000);
    return () => clearInterval(timer);
  }, [hasDeadline]);

  const activeCount = rows.filter(r => !r.settled).length;
  const visible = rows.length > 0;
  useEffect(() => { onVisibilityChange?.(visible); }, [visible, onVisibilityChange]);

  // Focus the heading when triggered by the open-requests event.
  const lastFocusRequests = useRef(focusRequests);
  useEffect(() => {
    if (focusRequests === lastFocusRequests.current) return;
    lastFocusRequests.current = focusRequests;
    if (visible) {
      headingRef.current?.scrollIntoView({ block: 'nearest' });
      headingRef.current?.focus();
    }
  }, [focusRequests, visible]);

  const focusRequestRow = useCallback(id => {
    const el = rowRefs.current.get(id);
    if (!el) return false;
    el.scrollIntoView({ block: 'nearest' });
    el.focus();
    return true;
  }, []);

  useImperativeHandle(controlRef, () => ({
    showRequest: focusRequestRow,
    focusHeading: () => headingRef.current?.focus()
  }), [focusRequestRow]);

  const markSettled = useCallback((req, outcome) => {
    const at = Date.now();
    let targetId = null;
    setRows(current => {
      const next = current.map(item => (item.id === req.id ? { ...item, settled: { outcome, at } } : item));
      const idx = next.findIndex(r => r.id === req.id);
      const nextActive = next.slice(idx + 1).find(r => !r.settled)
        || next.slice(0, Math.max(0, idx)).findLast(r => !r.settled);
      targetId = nextActive?.id || null;
      return next;
    });
    scheduleFlush(req.id, MIN_LINGER_MS);
    setAnnouncement(s => ({ id: s.id + 1, text: settledText(outcome) }));
    queueMicrotask(() => {
      if (targetId) focusRequestRow(targetId);
      else headingRef.current?.focus();
    });
  }, [focusRequestRow, scheduleFlush]);

  const settleApproval = useCallback(async (req, decision) => {
    if (pendingRef.current.has(req.id) || isMoveGuarded(movedAt.current.get(req.id))) return;
    pendingRef.current.add(req.id);
    setBusyIds(new Set(pendingRef.current));
    try {
      const settled = await answerApproval(req.id, decision, { silent: true });
      const outcome = settled === false
        ? 'stale'
        : req.kind === 'sign-in' && decision === 'allow'
          ? 'sign-in'
          : decision;
      markSettled(req, outcome);
    } finally {
      pendingRef.current.delete(req.id);
      setBusyIds(new Set(pendingRef.current));
    }
  }, [markSettled]);

  const settleQuestion = useCallback(async (req, answers) => {
    if (pendingRef.current.has(req.id) || isMoveGuarded(movedAt.current.get(req.id))) return;
    pendingRef.current.add(req.id);
    setBusyIds(new Set(pendingRef.current));
    try {
      const settled = await answerQuestion(req.id, answers, { silent: true });
      const outcome = settled === false ? 'stale' : answers ? 'answer' : 'skip';
      markSettled(req, outcome);
    } finally {
      pendingRef.current.delete(req.id);
      setBusyIds(new Set(pendingRef.current));
    }
  }, [markSettled]);

  const activeRows = rows.filter(r => !r.settled);

  const onKeyDownCapture = e => {
    if (e.repeat && (e.key === 'Enter' || e.key === ' ' || e.key === 'ArrowUp' || e.key === 'ArrowDown' || e.key.toLowerCase() === 'a' || e.key.toLowerCase() === 'd')) {
      e.preventDefault();
      e.stopPropagation();
    }
  };

  const onKeyDown = e => {
    if (shouldIgnoreInboxKey(e)) return;
    const rowEl = e.target.closest?.('[data-request-id]');
    if (!rowEl || !sectionRef.current?.contains(rowEl)) return;
    const id = rowEl.dataset.requestId;
    const row = rows.find(r => r.id === id);
    if (!row) return;

    const activeIdx = activeRows.findIndex(r => r.id === id);
    if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
      const navigable = rows.filter(r => !r.settled);
      if (!navigable.length) return;
      e.preventDefault();
      const from = activeIdx >= 0 ? activeIdx : 0;
      const step = e.key === 'ArrowDown' ? 1 : -1;
      const target = navigable[Math.max(0, Math.min(navigable.length - 1, from + step))];
      if (target) focusRequestRow(target.id);
      return;
    }

    if (row.settled || busyIds.has(id)) return;
    if (isMoveGuarded(movedAt.current.get(id))) {
      if (e.key === 'Enter' || e.key === ' ' || e.key.toLowerCase() === 'a' || e.key.toLowerCase() === 'd') {
        e.preventDefault();
        e.stopPropagation();
      }
      return;
    }

    const req = row.request;
    if (e.key === 'Enter' && e.target === rowEl && !req.questions && req.detail !== false) {
      e.preventDefault();
      setExpanded(prev => ({ ...prev, [id]: !prev[id] }));
      return;
    }

    const key = e.key.toLowerCase();
    if (key === 'd' && !req.questions) {
      const choices = allowedChoices(req, { inbox: true });
      if (!choices.has('deny')) return;
      e.preventDefault();
      settleApproval(req, 'deny');
      return;
    }
    if (key === 'a' && !req.questions) {
      const allowBtn = allowRefs.current.get(id);
      if (!allowBtn || allowBtn.disabled) return;
      e.preventDefault();
      allowBtn.focus();
    }
  };

  if (!visible) return null;

  const checkNow = Date.now();
  // Read guardTick so React refreshes guarded attributes after the 500ms window ends.
  void guardTick;

  return (
    <section
      ref={sectionRef}
      className="req-inbox"
      aria-labelledby="req-inbox-heading"
      onPointerEnter={() => { pointerInside.current = true; }}
      onPointerLeave={() => { pointerInside.current = false; flushSettled(); }}
      onFocusCapture={() => { focusInside.current = true; }}
      onBlurCapture={e => {
        if (!e.currentTarget.contains(e.relatedTarget)) {
          focusInside.current = false;
          flushSettled();
        }
      }}
      onKeyDownCapture={onKeyDownCapture}
      onKeyDown={onKeyDown}
    >
      <div className="req-inbox-head">
        <h2 id="req-inbox-heading" ref={headingRef} tabIndex={-1}>
          Waiting for your answer <span className="req-inbox-count">{activeCount}</span>
        </h2>
        <span className="req-inbox-hint">Keys: ↑ ↓ move · Enter show content · A focus Allow · D deny</span>
      </div>
      <div className="sr-only" aria-live="polite"><span key={announcement.id}>{announcement.text}</span></div>
      <div className="req-inbox-list">
        {rows.map(item => {
          const req = item.request;
          const thread = threadById.get(req.threadId) || null;
          const ws = thread ? workspaceById.get(thread.workspaceId) : null;
          const folder = req.cwd || ws?.path || '';
          const owner = ownerInfo(req, thread);
          const guarded = isMoveGuarded(movedAt.current.get(req.id), checkNow);
          const busy = busyIds.has(req.id);

          if (item.settled) {
            return (
              <div
                key={item.id}
                ref={el => { if (el) rowRefs.current.set(item.id, el); else rowRefs.current.delete(item.id); }}
                data-request-id={item.id}
                data-settled={item.settled.outcome}
                className="req-row req-row-settled"
                role="group"
                tabIndex={-1}
                aria-label={`${actionLabel(req)}: ${settledText(item.settled.outcome)}`}
              >
                <span className="req-settled-action">{actionLabel(req)}</span>
                <span className="req-settled-owner">{owner.title}</span>
                <span className="req-settled-status">{settledText(item.settled.outcome)}</span>
              </div>
            );
          }

          const label = `${actionLabel(req)}, ${owner.label}: ${owner.title}`;
          return (
            <div
              key={item.id}
              ref={el => { if (el) rowRefs.current.set(item.id, el); else rowRefs.current.delete(item.id); }}
              data-request-id={req.id}
              data-guarded={guarded || undefined}
              className="req-row"
              role="group"
              tabIndex={-1}
              aria-label={label}
            >
              {req.questions ? (
                <Question
                  request={req}
                  inbox
                  thread={thread}
                  folder={folder}
                  now={now}
                  busy={busy}
                  guarded={guarded}
                  onAnswer={answers => settleQuestion(req, answers)}
                />
              ) : (
                <Approval
                  request={req}
                  inbox
                  thread={thread}
                  folder={folder}
                  now={now}
                  busy={busy}
                  guarded={guarded}
                  expanded={!!expanded[req.id]}
                  onToggleExpand={() => setExpanded(prev => ({ ...prev, [req.id]: !prev[req.id] }))}
                  onDecide={decision => settleApproval(req, decision)}
                  allowRef={el => { if (el) allowRefs.current.set(req.id, el); else allowRefs.current.delete(req.id); }}
                />
              )}
            </div>
          );
        })}
      </div>
    </section>
  );
}
