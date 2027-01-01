// Pure notification rules for pending approval/question requests and quiet hours.
// No Electron, filesystem, or network imports; callers inject the clock and desktop Attention adapter.

const DEFAULT_QUIET_HOURS = Object.freeze({ enabled: false, start: '22:00', end: '08:00' });
const GROUP_MS = 10_000;
const TIME_RE = /^([01]\d|2[0-3]):[0-5]\d$/;
const TITLE_MAX = 80;

const CONTROL_CHARS = /[\u0000-\u001f\u007f-\u009f]/g;
const INVISIBLE_CHARS = /[\u061c\u200b-\u200f\u202a-\u202e\u2060-\u2069\ufeff]/g;

function cleanName(value, max = TITLE_MAX) {
  const cleaned = String(value ?? '')
    .replace(INVISIBLE_CHARS, '')
    .replace(CONTROL_CHARS, ' ')
    .replace(/\s+/g, ' ')
    .trim();
  if (!cleaned) return '';
  return cleaned.length > max ? cleaned.slice(0, max - 1) + '…' : cleaned;
}

// Safe normalization for persisted preferences loaded from disk.
function normalizeQuietHours(raw) {
  if (!raw || typeof raw !== 'object') return { ...DEFAULT_QUIET_HOURS };
  return {
    enabled: raw.enabled === true,
    start: typeof raw.start === 'string' && TIME_RE.test(raw.start) ? raw.start : DEFAULT_QUIET_HOURS.start,
    end: typeof raw.end === 'string' && TIME_RE.test(raw.end) ? raw.end : DEFAULT_QUIET_HOURS.end
  };
}

// Strict validation for IPC preference updates.
function parseQuietHours(patch, current = DEFAULT_QUIET_HOURS) {
  if (!patch || typeof patch !== 'object' || Array.isArray(patch)) {
    throw new Error('Quiet hours must be an object with enabled, start, and end.');
  }
  const base = normalizeQuietHours(current);
  const enabled = 'enabled' in patch ? patch.enabled === true : base.enabled;
  const start = 'start' in patch ? patch.start : base.start;
  const end = 'end' in patch ? patch.end : base.end;
  if (typeof start !== 'string' || !TIME_RE.test(start)) throw new Error('Give quiet hours start time as HH:MM.');
  if (typeof end !== 'string' || !TIME_RE.test(end)) throw new Error('Give quiet hours end time as HH:MM.');
  return { enabled, start, end };
}

function toMinutes(hhmm) {
  const [h, m] = hhmm.split(':').map(Number);
  return h * 60 + m;
}

// Uses local wall clock so midnight crossings, DST transitions, and time zone changes are handled naturally.
function inQuietHours(quietHours, nowMs = Date.now()) {
  const q = normalizeQuietHours(quietHours);
  if (!q.enabled) return false;
  const start = toMinutes(q.start);
  const end = toMinutes(q.end);
  if (start === end) return false;
  const d = new Date(nowMs);
  const current = d.getHours() * 60 + d.getMinutes();
  return start < end ? current >= start && current < end : current >= start || current < end;
}

const OWNER_LABELS = { chat: 'Chat', engineer: 'Engineer', routine: 'Routine' };
const OWNER_FALLBACKS = { chat: 'Conversation', engineer: 'Task', routine: 'Routine' };

// Lock-screen-safe text: engineers show only their workspace (never model-written task title).
// Chats and routines show owner.kind, sanitized owner.title, and a fixed action phrase. Never tool, command, or model text.
function noticeText(kind, owner) {
  const action = kind === 'question' ? 'has a question' : 'needs your approval';
  if (owner?.kind === 'engineer') {
    const ws = cleanName(owner?.workspace);
    return { title: 'Orchestaff', body: ws ? `An engineer in ${ws} ${action}` : `An engineer ${action}` };
  }
  const kindKey = owner?.kind === 'routine' ? 'routine' : 'chat';
  const title = cleanName(owner?.title) || OWNER_FALLBACKS[kindKey];
  return { title: 'Orchestaff', body: `${OWNER_LABELS[kindKey]} "${title}" ${action}` };
}

function groupBody(count) {
  return count === 1 ? '1 request waits for you' : `${count} requests wait for you`;
}

// Groups requests that arrive within groupMs (10s) of the first notice or while an unanswered notice is visible.
// During quiet hours, requests update the badge only and emit one summary notice when quiet hours end.
class RequestNotices {
  constructor({ attention, isFocused, enabled, quietHours, now = Date.now, groupMs = GROUP_MS }) {
    Object.assign(this, { attention, isFocused, enabled, quietHours, now, groupMs });
    this.waiting = new Map(); // requestId -> { id, kind, threadId, owner, at }
    this.group = null; // { ids: Set<string>, firstAt: number, visible: boolean }
    this.wasQuiet = this.isQuiet();
    this.quietPending = false;
  }

  isQuiet(at = this.now()) {
    return inQuietHours(this.quietHours?.(), at);
  }

  resetGroup() {
    this.group = null;
  }

  clear() {
    this.group = null;
    this.quietPending = false;
    this.wasQuiet = this.isQuiet();
  }

  onRequest(kind, request) {
    if (!request?.id || !request?.threadId) return false;
    const at = this.now();
    const quiet = this.isQuiet(at);
    const wasQuiet = this.wasQuiet;
    this.wasQuiet = quiet;
    if (this.isFocused() || !this.enabled()) return false;
    const entry = {
      id: request.id,
      kind: kind === 'question' ? 'question' : 'approval',
      threadId: request.threadId,
      owner: request.owner || { kind: 'chat', title: '' },
      at
    };
    this.waiting.set(entry.id, entry);
    const badgeKey = `req:${entry.id}`;
    if (quiet) {
      this.quietPending = true;
      this.attention.notify({ threadId: entry.threadId, key: badgeKey, title: 'Orchestaff', body: '', urgent: true });
      return false;
    }
    const carryQuiet = this.quietPending || (wasQuiet && this.waiting.size > 1);
    this.quietPending = false;
    const canJoin = this.group && ((at - this.group.firstAt) < this.groupMs || this.group.visible);
    if (canJoin) {
      if (carryQuiet) for (const id of this.waiting.keys()) this.group.ids.add(id);
      this.group.ids.add(entry.id);
    } else {
      const ids = carryQuiet ? new Set(this.waiting.keys()) : new Set([entry.id]);
      this.group = { ids, firstAt: at, visible: true };
    }
    return this.showGroup(entry.threadId, badgeKey);
  }

  onDone(id) {
    if (!id) return;
    this.waiting.delete(id);
    this.attention.unbadge?.(`req:${id}`);
    if (!this.group || !this.group.ids.delete(id)) return;
    if (this.group.ids.size === 0) {
      this.group = null;
      this.attention.closeTag?.('requests');
    } else if (this.group.visible && !this.isQuiet() && !this.isFocused() && this.enabled()) {
      const first = this.waiting.get([...this.group.ids][0]);
      if (first) this.showGroup(first.threadId, null, { silent: true });
    }
  }

  onReply({ threadId, title, error }) {
    this.checkQuiet();
    const body = error ? 'The reply failed. Open Orchestaff to see why.' : 'The reply is ready.';
    return this.attention.notify({ threadId, title, body });
  }

  checkQuiet() {
    const at = this.now();
    const quiet = this.isQuiet(at);
    const ended = this.wasQuiet && !quiet;
    this.wasQuiet = quiet;
    if (!ended) return false;
    if (!this.quietPending || this.waiting.size === 0) {
      this.quietPending = false;
      return false;
    }
    if (this.isFocused() || !this.enabled()) {
      this.quietPending = false;
      return false;
    }
    this.quietPending = false;
    const ids = new Set(this.waiting.keys());
    const first = this.waiting.get([...ids][0]);
    this.group = { ids, firstAt: at, visible: true };
    return this.showGroup(first.threadId, `req:${first.id}`);
  }

  showGroup(fallbackThreadId, badgeKey, { silent = false } = {}) {
    const groupRef = this.group;
    const ids = [...groupRef.ids];
    const count = ids.length;
    let title = 'Orchestaff';
    let body;
    let onClick;
    if (count === 1) {
      const only = this.waiting.get(ids[0]);
      ({ title, body } = noticeText(only?.kind, only?.owner));
      const targetId = only?.id;
      const targetThread = only?.threadId || fallbackThreadId;
      onClick = () => {
        if (this.group === groupRef) this.resetGroup();
        if (!targetId || !this.waiting.has(targetId)) this.attention.openRequests?.();
        else this.attention.show(targetThread);
      };
    } else {
      body = groupBody(count);
      onClick = () => {
        if (this.group === groupRef) this.resetGroup();
        this.attention.openRequests?.();
      };
    }
    groupRef.visible = true;
    return this.attention.notify({
      threadId: fallbackThreadId,
      key: badgeKey,
      tag: 'requests',
      title,
      body,
      urgent: !silent,
      onClick,
      onClose: () => { if (this.group === groupRef) groupRef.visible = false; }
    });
  }
}

module.exports = {
  DEFAULT_QUIET_HOURS,
  GROUP_MS,
  TIME_RE,
  cleanName,
  normalizeQuietHours,
  parseQuietHours,
  inQuietHours,
  noticeText,
  groupBody,
  RequestNotices
};
