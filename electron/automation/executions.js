const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');
const { writeJson } = require('../atomic');
const { VERSION } = require('./schema');

// One file per execution in Automation/executions/<id>.json. The record is written before each step that has an
// effect (state "starting" before the run begins), so a restart always finds what was in progress.
//
// States: queued, starting, running, waiting (for an approval or answer), paused (needs the user), completed,
// failed, canceled, interrupted (Orchestaff stopped during the run). A restart marks starting, running, and waiting
// executions interrupted and never starts them again: an action outside Orchestaff may already have happened.

const FORMAT = 'orin-automation-execution';
const NEXT = {
  queued: ['starting', 'canceled', 'paused'],
  starting: ['running', 'paused', 'failed', 'canceled', 'interrupted'],
  running: ['waiting', 'paused', 'completed', 'failed', 'canceled', 'interrupted'],
  waiting: ['running', 'paused', 'completed', 'failed', 'canceled', 'interrupted'],
  paused: ['queued', 'canceled'],
  completed: [], failed: [], canceled: [], interrupted: []
};
const STATES = Object.keys(NEXT);
const LIVE = new Set(['starting', 'running', 'waiting']);
const TERMINAL = new Set(['completed', 'failed', 'canceled', 'interrupted']);
const DECISIONS = 50;
const copy = value => structuredClone(value);

class ExecutionLog {
  constructor(dir, { now = Date.now, keep = 500 } = {}) {
    Object.assign(this, { dir, now, keep });
    this.records = new Map();
    this.keys = new Map(); // dedupe key -> execution id
    this.warnings = [];
    let names = [];
    try {
      fs.mkdirSync(dir, { recursive: true, mode: 0o700 });
      names = fs.readdirSync(dir).filter(f => f.endsWith('.json'));
    } catch (error) { this.warnings.push(`Execution records could not be read (${error.code || 'error'}).`); }
    for (const name of names) {
      const file = path.join(dir, name);
      try {
        const record = JSON.parse(fs.readFileSync(file, 'utf8'));
        if (record?.format !== FORMAT || !Number.isSafeInteger(record.version) || `${record.id}.json` !== name || typeof record.key !== 'string') throw new Error('shape');
        // A newer record stays unchanged, but its key still blocks a second run of the same scheduled time.
        if (record.version > VERSION) { this.keys.set(record.key, record.id); this.warnings.push(`Execution ${record.id} was saved by a newer version of Orchestaff and is left unchanged.`); continue; }
        if (record.version !== VERSION || !STATES.includes(record.state) || !Array.isArray(record.decisions) ||
            record.source?.kind !== 'routine' || typeof record.source.id !== 'string' ||
            !['manual', 'schedule'].includes(record.trigger?.kind) ||
            (record.trigger.kind === 'schedule' && !Number.isSafeInteger(record.trigger.scheduledFor))) throw new Error('shape');
        this.records.set(record.id, record);
        this.keys.set(record.key, record.id);
      } catch {
        try { fs.renameSync(file, `${file}.corrupt-${this.now()}`); } catch {}
        this.warnings.push(`An execution record could not be read: ${name}.`);
      }
    }
  }
  file(id) { return path.join(this.dir, `${id}.json`); }
  write(record) { writeJson(this.file(record.id), record); }

  // Returns { record, duplicate }. A key that exists returns the earlier execution instead of a new one.
  create({ key, source, workspaceId, connectionId = null, model = '', trigger, threadId = null, delegation = null }) {
    if (typeof key !== 'string' || !key || key.length > 300) throw new Error('Invalid execution key.');
    const existing = this.keys.get(key);
    if (existing) return { record: this.get(existing), duplicate: true };
    const at = this.now();
    // Places a record among those of the same millisecond, because a restart loads the files in the order of their random names.
    const order = [...this.records.values()].reduce((next, r) => (r.createdAt === at ? Math.max(next, (r.order || 0) + 1) : next), 0);
    const record = { format: FORMAT, version: VERSION, id: crypto.randomUUID(), key, source, workspaceId, connectionId, model, threadId,
      trigger: { kind: trigger?.kind === 'schedule' ? 'schedule' : 'manual', scheduledFor: Number.isSafeInteger(trigger?.scheduledFor) ? trigger.scheduledFor : null,
        ...(trigger?.recovery ? { recovery: copy(trigger.recovery) } : {}), ...(trigger?.advanced ? { advanced: true } : {}), ...(trigger?.event ? { event: copy(trigger.event) } : {}) },
      // A task that a manager assigned, or the manager's turn with the results (coordinator.js).
      ...(delegation ? { delegation: copy(delegation) } : {}),
      state: 'queued', reason: '', attempts: 0, decisions: [], createdAt: at, ...(order ? { order } : {}), updatedAt: at, startedAt: null, endedAt: null };
    this.write(record);
    this.records.set(record.id, record);
    this.keys.set(key, record.id);
    this.prune();
    return { record: copy(record), duplicate: false };
  }
  get(id) { const record = this.records.get(id); return record ? copy(record) : null; }
  byKey(key) { const id = this.keys.get(key); return id ? this.get(id) : null; }
  list({ states = null, source = null } = {}) {
    return [...this.records.values()].filter(r => (!states || states.includes(r.state)) && (!source || r.source?.id === source))
      .sort((a, b) => a.createdAt - b.createdAt || (a.order || 0) - (b.order || 0)).map(copy);
  }

  // A state change must follow NEXT. Other fields (threadId, reason, attempts) can change with it.
  update(id, patch) {
    const record = this.records.get(id);
    if (!record) throw new Error('Execution not found.');
    if (patch.state && patch.state !== record.state && !NEXT[record.state].includes(patch.state)) {
      throw new Error(`An execution cannot go from ${record.state} to ${patch.state}.`);
    }
    const at = this.now();
    const next = { ...record, ...patch, id: record.id, key: record.key, updatedAt: at };
    if (patch.state === 'starting' && !record.startedAt) next.startedAt = at;
    if (patch.state && TERMINAL.has(patch.state)) next.endedAt = at;
    this.write(next);
    this.records.set(id, next);
    return copy(next);
  }
  // A settled approval or question, without its input or answer.
  noteDecision(id, decision) {
    const record = this.records.get(id);
    if (!record) return null;
    return this.update(id, { decisions: [...record.decisions, decision].slice(-DECISIONS) });
  }

  // At startup: work that was in progress when Orchestaff stopped is interrupted. Queued work never started; it stays queued.
  recover(reason = 'Orchestaff stopped during this execution. Review its conversation before you run it again.') {
    const interrupted = [];
    for (const record of [...this.records.values()]) {
      if (!LIVE.has(record.state)) continue;
      try { interrupted.push(this.update(record.id, { state: 'interrupted', reason })); }
      catch (error) { this.warnings.push(`Execution ${record.id} could not be marked interrupted (${error.code || error.message}).`); }
    }
    return interrupted;
  }

  // Keeps the newest finished executions. Unfinished ones are never removed.
  prune() {
    const done = [...this.records.values()].filter(r => TERMINAL.has(r.state)).sort((a, b) => a.updatedAt - b.updatedAt);
    // Keep the most recent scheduled key per routine, even if a large batch of
    // manual jobs fills the history before the next interval.
    const latest = new Map();
    for (const record of this.records.values()) {
      if (record.trigger.kind !== 'schedule' || record.delegation) continue;
      const source = record.source.id;
      if (!latest.has(source) || latest.get(source).trigger.scheduledFor <= record.trigger.scheduledFor) latest.set(source, record);
    }
    const retain = new Set(latest.values());
    for (const record of done) {
      if (this.records.size <= this.keep) break;
      if (retain.has(record)) continue;
      fs.rmSync(this.file(record.id), { force: true });
      this.records.delete(record.id);
      this.keys.delete(record.key);
    }
  }
}

module.exports = { ExecutionLog, STATES, NEXT, LIVE, TERMINAL };
