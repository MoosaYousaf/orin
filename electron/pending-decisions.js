const crypto = require('node:crypto');

// The authoritative list of approval requests and model questions that wait for the user. It lives in main, so a
// window that opens (or reloads) after a request was sent still shows it. Nothing here is written to disk: an app
// restart never brings back an old request, and so never brings back an old authorization.
//
// open() returns { id, decision, cancel }. The decision settles exactly once: by the user (resolve), by the run
// (cancel), at expiry, or at shutdown. A second answer does nothing and returns false.
//
// Unattended requests (scheduled work with no person watching) follow a policy: 'pause' waits for the user until
// expiresAt; 'stop' settles at once with the default answer. Both report the request to listeners, so the
// automation coordinator can mark its execution as waiting or paused.

const KINDS = new Set(['approval', 'question']);
const HISTORY = 200;
const REJECT = Symbol('reject');

class PendingDecisions {
  constructor({ send = () => {}, now = Date.now, historyLimit = HISTORY } = {}) {
    Object.assign(this, { send, now, historyLimit });
    this.entries = new Map(); // id -> entry
    this.log = []; // settled requests, newest last, without inputs or answers
    this.listeners = new Set();
    this.closed = false;
  }

  // kind: 'approval' | 'question'. fallback: the answer for cancel, expiry, and shutdown. settle(value) maps the
  // user's answer to the decision value (and validates it). request: exactly the fields the window shows, the same
  // fields the live event carries. Callers keep internal keys (grant names, connector revisions) out of it.
  open({ kind, threadId, request = {}, fallback, settle = value => value, expiresAt = null, executionId = null, unattended = null }) {
    if (!KINDS.has(kind)) throw new Error('Unknown decision kind.');
    const id = crypto.randomUUID();
    if (this.closed) return { id, decision: Promise.resolve(fallback), cancel() {} };
    let finish;
    const decision = new Promise(resolve => { finish = resolve; });
    const deadlines = [request.endsAt, expiresAt].filter(Number.isFinite);
    const endsAt = deadlines.length ? Math.min(...deadlines) : null;
    const entry = { id, kind, threadId, executionId, request, fallback, settle, finish, createdAt: this.now(), expiresAt, endsAt, unattended, timer: null };
    this.entries.set(id, entry);
    if (endsAt !== null) {
      const arm = () => {
        entry.timer = setTimeout(() => {
          if (this.now() >= endsAt) this.end(id, 'expired');
          else arm();
        }, Math.max(0, Math.min(endsAt - this.now(), 30000)));
        entry.timer.unref?.();
      };
      arm();
    }
    this.emit('open', entry);
    if (unattended?.policy === 'stop') { this.end(id, 'unattended'); return { id, decision, cancel() {} }; }
    entry.shown = true;
    this.send(kind, this.view(entry));
    return { id, decision, cancel: () => this.end(id, 'canceled') };
  }

  // The user's answer. Returns true when this call settled the request.
  resolve(id, value) {
    const entry = this.entries.get(id);
    if (!entry) return false;
    // A sleeping Mac or a busy event loop can delay the expiry timer.
    if (entry.endsAt !== null && this.now() >= entry.endsAt) {
      this.end(id, 'expired');
      return false;
    }
    let result;
    try { result = entry.settle(value); }
    catch (error) { if (error?.reject) throw error; result = entry.fallback; }
    if (result === REJECT) return false;
    this.finish(entry, result, outcomeOf(entry, result));
    return true;
  }

  waits(threadId) { return [...this.entries.values()].some(entry => entry.threadId === threadId); }

  // Ends a request without a user answer: the default answer, with the reason in the history.
  end(id, reason) {
    const entry = this.entries.get(id);
    if (!entry) return false;
    this.finish(entry, entry.fallback, reason);
    return true;
  }
  endWhere(match, reason) {
    let count = 0;
    for (const entry of [...this.entries.values()]) if (match(entry)) count += this.end(entry.id, reason) ? 1 : 0;
    return count;
  }
  // At shutdown: every live request gets its default answer and no new request can open.
  close(reason = 'shutdown') {
    this.closed = true;
    this.endWhere(() => true, reason);
  }

  finish(entry, result, outcome) {
    this.entries.delete(entry.id);
    clearTimeout(entry.timer);
    const record = { id: entry.id, kind: entry.kind, threadId: entry.threadId, executionId: entry.executionId,
      tool: entry.request.tool || entry.request.name || null, server: entry.request.server || null,
      outcome, createdAt: entry.createdAt, settledAt: this.now() };
    this.log.push(record);
    if (this.log.length > this.historyLimit) this.log.splice(0, this.log.length - this.historyLimit);
    if (entry.shown) this.send('approval-done', { id: entry.id });
    this.emit('settle', entry, record);
    entry.finish(result);
  }

  view(entry) {
    const { endsAt } = entry;
    return { ...entry.request, id: entry.id, threadId: entry.threadId, createdAt: entry.createdAt,
      ...(entry.expiresAt ? { expiresAt: entry.expiresAt } : {}),
      ...(endsAt !== null ? { endsAt } : {}),
      ...(entry.executionId ? { executionId: entry.executionId } : {}) };
  }
  // What a newly opened window needs. Oldest first, like the events that a window already open received.
  snapshot() { return [...this.entries.values()].filter(e => e.shown).map(e => this.view(e)); }
  history() { return this.log.map(r => ({ ...r })); }
  has(id) { return this.entries.has(id); }
  forThread(threadId) { return [...this.entries.values()].filter(e => e.threadId === threadId).map(e => e.id); }

  subscribe(listener) { this.listeners.add(listener); return () => this.listeners.delete(listener); }
  emit(type, entry, record) {
    for (const listener of this.listeners) {
      try { listener(type, { id: entry.id, kind: entry.kind, threadId: entry.threadId, executionId: entry.executionId, unattended: entry.unattended }, record); }
      catch { /* A listener must not break the decision. */ }
    }
  }
}

function outcomeOf(entry, result) {
  if (entry.kind === 'question') return result ? 'answered' : 'skipped';
  return result === 'allow' ? 'allowed' : result === 'always' ? 'always-allowed' : 'denied';
}

module.exports = { PendingDecisions, REJECT };
