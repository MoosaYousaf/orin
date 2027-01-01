import { useCallback, useEffect, useImperativeHandle, useLayoutEffect, useMemo, useRef, useState } from 'react';
import {
  MIN_LINGER_MS,
  MOVE_GUARD_MS,
  actionLabel,
  allowedChoices,
  isMoveGuarded,
  ownerInfo,
  rectMoved,
  settledText,
  shouldIgnoreInboxKey,
  sortOldestFirst
} from '../request-view.mjs';
import { ackFocusRequests, answerApproval, answerQuestion, errorText, useStore } from '../store.js';
import { Approval, Question, useSharedNow } from './Requests.jsx';

export function RequestInbox({ controlRef, onVisibilityChange }) {
  const approvals = useStore(s => s.approvals);
  const threads = useStore(s => s.app?.threads || []);
  const workspaces = useStore(s => s.app?.workspaces || []);
  const connections = useStore(s => s.app?.connections || []);
  const focusRequests = useStore(s => s.ui.focusRequests || 0);

  const sectionRef = useRef(null);
  const headingRef = useRef(null);
  const rowRefs = useRef(new Map());
  const allowRefs = useRef(new Map());
  const rowRects = useRef(new Map());
  const rowHeights = useRef(new Map());
  const movedAt = useRef(new Map());
  const guardTimers = useRef(new Map());
  const pointerInside = useRef(false);
  const focusInside = useRef(false);
  const settledTimers = useRef(new Map());
  const pendingRef = useRef(new Set());

  const [busyIds, setBusyIds] = useState(() => new Set());
  const [errors, setErrors] = useState(() => ({}));
  const [expanded, setExpanded] = useState(() => ({}));
  const [rovingId, setRovingId] = useState(null);
  const [guardTick, setGuardTick] = useState(0);
  const [announcement, setAnnouncement] = useState({ id: 0, text: '' });
  const [rows, setRows] = useState(() => sortOldestFirst(approvals).map(req => ({ id: req.id, request: req, settled: null })));

  const hasDeadline = rows.some(r => !r.settled && Number.isFinite(r.request.endsAt ?? r.request.expiresAt));
  const now = useSharedNow(hasDeadline);

  const threadById = useMemo(() => new Map(threads.map(t => [t.id, t])), [threads]);
  const workspaceById = useMemo(() => new Map(workspaces.map(w => [w.id, w])), [workspaces]);
  const cliServers = useMemo(() => new Set(connections.filter(c => c?.kind === 'cli' && c.name).map(c => c.name)), [connections]);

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
    for (const timer of guardTimers.current.values()) clearTimeout(timer);
    guardTimers.current.clear();
  }, []);

  // Measure real screen positions of every row and guard any row that moved in the last 500ms.
  const measureAllRows = useCallback(() => {
    const t = Date.now();
    let changed = false;
    for (const [id, el] of rowRefs.current.entries()) {
      if (!el?.isConnected) continue;
      const rect = el.getBoundingClientRect();
      const next = { top: rect.top, left: rect.left };
      const prev = rowRects.current.get(id);
      if (prev && rectMoved(prev, next)) {
        movedAt.current.set(id, t);
        changed = true;
        const prevTimer = guardTimers.current.get(id);
        if (prevTimer) clearTimeout(prevTimer);
        guardTimers.current.set(id, setTimeout(() => {
          guardTimers.current.delete(id);
          setGuardTick(v => v + 1);
        }, MOVE_GUARD_MS + 10));
      }
      rowRects.current.set(id, next);
      if (!el.dataset.settled && rect.height > 0) rowHeights.current.set(id, rect.height);
    }
    if (changed) setGuardTick(v => v + 1);
  }, []);

  useLayoutEffect(() => {
    measureAllRows();
  });

  useEffect(() => {
    const onMove = () => measureAllRows();
    window.addEventListener('scroll', onMove, true);
    window.addEventListener('resize', onMove);
    let ro = null;
    if (typeof ResizeObserver !== 'undefined' && sectionRef.current) {
      ro = new ResizeObserver(onMove);
      ro.observe(sectionRef.current);
    }
    return () => {
      window.removeEventListener('scroll', onMove, true);
      window.removeEventListener('resize', onMove);
      ro?.disconnect();
    };
  }, [measureAllRows, rows.length]);

  // Reconcile incoming live approvals with retained settled rows without reordering existing items.
  // Announcer.jsx already announces new requests once globally; this region announces settled outcomes only.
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
        // Request disappeared externally: keep its full height in place briefly so nothing jumps under pointer.
        scheduleFlush(item.id, MIN_LINGER_MS);
        const height = rowRefs.current.get(item.id)?.getBoundingClientRect().height || rowHeights.current.get(item.id) || 0;
        return { ...item, settled: { outcome: 'stale', at: nowTime, height } };
      });
      const added = sortOldestFirst(approvals.filter(a => !keptIds.has(a.id)))
        .map(req => ({ id: req.id, request: req, settled: null }));
      if (!added.length && updated.every((item, i) => item === current[i])) return current;
      return [...updated, ...added];
    });
  }, [approvals, scheduleFlush]);

  const activeRows = rows.filter(r => !r.settled);
  const activeCount = activeRows.length;
  const visible = rows.length > 0;
  useEffect(() => { onVisibilityChange?.(visible); }, [visible, onVisibilityChange]);

  // Keep roving tabIndex on a valid active row.
  useEffect(() => {
    if (!activeRows.length) return;
    if (!rovingId || !activeRows.some(r => r.id === rovingId)) {
      setRovingId(activeRows[0].id);
    }
  }, [activeRows, rovingId]);

  // Focus the heading when triggered by 'open-requests', including on the first mount.
  useEffect(() => {
    if (!focusRequests || !visible) return;
    headingRef.current?.scrollIntoView({ block: 'nearest' });
    headingRef.current?.focus();
    ackFocusRequests(focusRequests);
  }, [focusRequests, visible]);

  const focusRequestRow = useCallback(id => {
    const el = rowRefs.current.get(id);
    if (!el) return false;
    setRovingId(id);
    el.tabIndex = 0;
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
    const height = Math.max(rowHeights.current.get(req.id) || 0, rowRefs.current.get(req.id)?.getBoundingClientRect().height || 0);
    let targetId = null;
    setRows(current => {
      const next = current.map(item => (item.id === req.id ? { ...item, settled: { outcome, at, height } } : item));
      const idx = next.findIndex(r => r.id === req.id);
      const nextActive = next.slice(idx + 1).find(r => !r.settled)
        || next.slice(0, Math.max(0, idx)).findLast(r => !r.settled);
      targetId = nextActive?.id || null;
      return next;
    });
    setErrors(prev => {
      if (!prev[req.id]) return prev;
      const copy = { ...prev };
      delete copy[req.id];
      return copy;
    });
    scheduleFlush(req.id, MIN_LINGER_MS);
    setAnnouncement(s => ({ id: s.id + 1, text: settledText(outcome) }));
    queueMicrotask(() => {
      if (targetId) focusRequestRow(targetId);
      else headingRef.current?.focus();
    });
  }, [focusRequestRow, scheduleFlush]);

  const isRowGuarded = useCallback(id => isMoveGuarded(movedAt.current.get(id)), []);

  const settleApproval = useCallback(async (req, decision) => {
    if (pendingRef.current.has(req.id) || isRowGuarded(req.id)) return;
    // Capture height BEFORE disabling buttons (disabling drops :focus-within and hides key hints).
    const preHeight = rowRefs.current.get(req.id)?.getBoundingClientRect().height || 0;
    if (preHeight > 0) rowHeights.current.set(req.id, preHeight);
    pendingRef.current.add(req.id);
    setBusyIds(new Set(pendingRef.current));
    setErrors(prev => {
      if (!prev[req.id]) return prev;
      const copy = { ...prev };
      delete copy[req.id];
      return copy;
    });
    try {
      const settled = await answerApproval(req.id, decision, { silent: true });
      const outcome = settled === false
        ? 'stale'
        : req.kind === 'sign-in' && decision === 'allow'
          ? 'sign-in'
          : decision;
      markSettled(req, outcome);
    } catch (err) {
      const msg = errorText(err);
      setErrors(prev => ({ ...prev, [req.id]: msg }));
      setAnnouncement(s => ({ id: s.id + 1, text: msg }));
    } finally {
      pendingRef.current.delete(req.id);
      setBusyIds(new Set(pendingRef.current));
    }
  }, [isRowGuarded, markSettled]);

  const settleQuestion = useCallback(async (req, answers) => {
    if (pendingRef.current.has(req.id) || isRowGuarded(req.id)) return;
    const preHeight = rowRefs.current.get(req.id)?.getBoundingClientRect().height || 0;
    if (preHeight > 0) rowHeights.current.set(req.id, preHeight);
    pendingRef.current.add(req.id);
    setBusyIds(new Set(pendingRef.current));
    setErrors(prev => {
      if (!prev[req.id]) return prev;
      const copy = { ...prev };
      delete copy[req.id];
      return copy;
    });
    try {
      const settled = await answerQuestion(req.id, answers, { silent: true });
      const outcome = settled === false ? 'stale' : answers ? 'answer' : 'skip';
      markSettled(req, outcome);
    } catch (err) {
      const msg = errorText(err);
      setErrors(prev => ({ ...prev, [req.id]: msg }));
      setAnnouncement(s => ({ id: s.id + 1, text: msg }));
    } finally {
      pendingRef.current.delete(req.id);
      setBusyIds(new Set(pendingRef.current));
    }
  }, [isRowGuarded, markSettled]);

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

    // Up/Down act ONLY when a row itself has focus; otherwise the page scrolls normally.
    if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
      if (e.target !== rowEl) return;
      const navigable = rows.filter(r => !r.settled);
      if (!navigable.length) return;
      const activeIdx = navigable.findIndex(r => r.id === id);
      e.preventDefault();
      const from = activeIdx >= 0 ? activeIdx : 0;
      const step = e.key === 'ArrowDown' ? 1 : -1;
      const target = navigable[Math.max(0, Math.min(navigable.length - 1, from + step))];
      if (target) focusRequestRow(target.id);
      return;
    }

    if (row.settled || busyIds.has(id)) return;
    if (isRowGuarded(id)) {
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

    // D / A never fire on interactive descendants (links, Show all, Review, buttons, inputs).
    if (e.target.closest?.('a, button, input, textarea, select, [contenteditable]')) return;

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
      </div>
      <div className="sr-only" aria-live="polite"><span key={announcement.id}>{announcement.text}</span></div>
      <div className="req-inbox-list">
        {rows.map(item => {
          const req = item.request;
          const thread = threadById.get(req.threadId) || null;
          const ws = thread ? workspaceById.get(thread.workspaceId) : null;
          const owner = ownerInfo(req, thread);
          // Never show the workspace folder as the folder of an engineer.
          const folder = req.cwd || (owner.kind === 'engineer' ? '' : ws?.path || '');
          const guarded = isMoveGuarded(movedAt.current.get(req.id), checkNow);
          const busy = busyIds.has(req.id);
          const action = actionLabel(req, cliServers);
          const isRoving = item.id === rovingId;

          if (item.settled) {
            return (
              <div
                key={item.id}
                ref={el => { if (el) rowRefs.current.set(item.id, el); else rowRefs.current.delete(item.id); }}
                data-request-id={item.id}
                data-settled={item.settled.outcome}
                className="req-row req-row-settled"
                style={item.settled.height ? { minHeight: `${item.settled.height}px` } : undefined}
                role="group"
                tabIndex={-1}
                aria-label={`${action}: ${settledText(item.settled.outcome)}`}
              >
                <span className="req-settled-action">{action}</span>
                <span className="req-settled-owner">{owner.title}</span>
                <span className="req-settled-status">{settledText(item.settled.outcome)}</span>
              </div>
            );
          }

          const label = `${action}, ${owner.label}: ${owner.title}`;
          const rowHints = req.questions ? (
            <><kbd>↑</kbd><kbd>↓</kbd><span>move</span></>
          ) : (
            <><kbd>↑</kbd><kbd>↓</kbd><span>move</span><kbd>Enter</kbd><span>open</span><kbd>A</kbd><span>focus Allow</span><kbd>D</kbd><span>deny</span></>
          );

          return (
            <div
              key={item.id}
              ref={el => { if (el) rowRefs.current.set(item.id, el); else rowRefs.current.delete(item.id); }}
              data-request-id={req.id}
              data-guarded={guarded || undefined}
              className="req-row"
              style={busy && rowHeights.current.get(req.id) ? { minHeight: `${rowHeights.current.get(req.id)}px` } : undefined}
              role="group"
              tabIndex={isRoving ? 0 : -1}
              aria-label={label}
              onFocus={() => { if (rovingId !== item.id) setRovingId(item.id); }}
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
                  isGuarded={() => isRowGuarded(req.id)}
                  onAnswer={answers => settleQuestion(req, answers)}
                  error={errors[req.id] || ''}
                  hints={rowHints}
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
                  isGuarded={() => isRowGuarded(req.id)}
                  expanded={!!expanded[req.id]}
                  onToggleExpand={() => setExpanded(prev => ({ ...prev, [req.id]: !prev[req.id] }))}
                  onDecide={decision => settleApproval(req, decision)}
                  allowRef={el => { if (el) allowRefs.current.set(req.id, el); else allowRefs.current.delete(req.id); }}
                  error={errors[req.id] || ''}
                  hints={rowHints}
                />
              )}
            </div>
          );
        })}
      </div>
    </section>
  );
}
