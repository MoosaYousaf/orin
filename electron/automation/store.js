const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');
const { writeJson } = require('../atomic');
const { isDeepStrictEqual } = require('node:util');
const { VERSION, KINDS, FORMAT, EXPORT_FORMAT, validate, needsScheduler } = require('./schema');
const { checkManagers } = require('./team');
const memory = require('./memory');

// Agents, routines, and workflows in Application Support/Orin/Automation, one versioned file per collection, apart
// from orin-data.json (no change to conversation storage). Rules:
// - A file that is not JSON is kept as <file>.corrupt-<time> and the collection starts empty. Startup never fails.
// - A record that fails validation is kept unchanged in the file's "invalid" list, never deleted.
// - A file from a newer format version is not changed: that collection is read only here.
// - Plan limits never delete or change a record. Records past a Free limit are "held": kept, but not run.
// - A removed workspace leaves its records in place without the reference, and turns their routines off. Notes about it go.

const LIMITS = {
  agents: { key: 'activeAgents', on: r => r.active, label: n => `${n} active agent${n === 1 ? '' : 's'}` },
  routines: { key: 'activeRoutines', on: r => r.enabled, label: n => `${n} active routine${n === 1 ? '' : 's'}` },
  workflows: { key: 'savedWorkflows', on: () => true, label: n => `${n} saved workflow${n === 1 ? '' : 's'}` }
};
const FREE = { activeAgents: 1, activeRoutines: 1, savedWorkflows: 1 };
const copy = value => structuredClone(value);
const oldestFirst = (a, b) => a.createdAt - b.createdAt || a.id.localeCompare(b.id);

// Each routine has at most one predecessor. Walk each path once, without recursing on user data.
function checkChains(routines, affected = routines) {
  const byId = new Map(routines.map(r => [r.id, r]));
  const checked = new Set();
  for (let routine of affected) {
    const path = new Set();
    while (routine.schedule.event === 'success' && !checked.has(routine.id)) {
      if (path.has(routine.id)) throw new Error('A routine cannot follow itself, even through another routine.');
      path.add(routine.id);
      const previous = byId.get(routine.schedule.routineId);
      // Imported and detached routines can be assigned a workspace again, predecessor first.
      if (!previous || (routine.workspaceId && routine.workspaceId !== previous.workspaceId)) {
        throw new Error('Choose a previous routine in the same workspace.');
      }
      routine = previous;
    }
    for (const id of path) checked.add(id);
  }
}

class AutomationStore {
  // limits(): the plan's limits ({ activeAgents, activeRoutines, savedWorkflows }, null = no limit), read at each
  // change. workspaceExists(id): whether the main store has the workspace.
  constructor(dir, { limits = () => FREE, advancedSchedule = () => null, workspaceExists = () => true, now = Date.now } = {}) {
    Object.assign(this, { dir, limits, advancedSchedule, workspaceExists, now });
    this.warnings = [];
    this.readOnly = new Set();
    this.data = {};
    this.invalid = {};
    try { for (const sub of ['executions', 'memory']) fs.mkdirSync(path.join(dir, sub), { recursive: true, mode: 0o700 }); }
    catch (error) { this.warnings.push(`The Automation folder could not be made (${error.code || 'error'}).`); }
    for (const kind of KINDS) this.load(kind);
  }

  file(kind) { return path.join(this.dir, `${kind}.json`); }
  load(kind) {
    this.data[kind] = [];
    this.invalid[kind] = [];
    let raw;
    try { raw = fs.readFileSync(this.file(kind), 'utf8'); }
    catch (error) {
      if (error.code === 'ENOENT') return;
      this.readOnly.add(kind);
      this.warnings.push(`Automation ${kind} could not be read (${error.code || 'error'}). The file is unchanged.`);
      return;
    }
    let parsed;
    try {
      parsed = JSON.parse(raw);
      if (!parsed || parsed.format !== FORMAT(kind) || !Number.isSafeInteger(parsed.version) || parsed.version < 1 || (parsed.version <= VERSION && !Array.isArray(parsed.items))) throw new Error('shape');
    } catch {
      const backup = `${this.file(kind)}.corrupt-${this.now()}`;
      try { fs.renameSync(this.file(kind), backup); }
      catch {
        // The file stays where it is, and nothing overwrites it.
        this.readOnly.add(kind);
        this.warnings.push(`Automation ${kind} could not be read. The file is unchanged.`);
        return;
      }
      this.warnings.push(`Automation ${kind} could not be read. A recovery copy is at ${backup}.`);
      return;
    }
    if (parsed.version > VERSION) {
      this.readOnly.add(kind);
      this.warnings.push(`Automation ${kind} were saved by a newer version of Orchestaff. They are kept unchanged and are read only here.`);
      return;
    }
    const seen = new Set();
    for (const item of parsed.items) {
      try {
        const record = validate(kind, item);
        if (seen.has(record.id)) throw new Error('duplicate');
        seen.add(record.id);
        this.data[kind].push(record);
      } catch { this.invalid[kind].push(item); }
    }
    if (Array.isArray(parsed.invalid)) this.invalid[kind].push(...parsed.invalid);
    if (this.invalid[kind].length) this.warnings.push(`${this.invalid[kind].length} automation ${kind} record(s) are not valid. They are kept in ${this.file(kind)}.`);
  }
  save(kind, items) {
    if (this.readOnly.has(kind)) throw new Error(`Automation ${kind} are read only in this version of Orchestaff.`);
    writeJson(this.file(kind), { format: FORMAT(kind), version: VERSION, items, ...(this.invalid[kind].length ? { invalid: this.invalid[kind] } : {}) });
    // Only persisted records can become runnable.
    this.data[kind] = items;
  }

  // Records past the plan's limit, oldest kept first. Held records stay saved and can be run again after an upgrade.
  held(kind) {
    const { key, on } = LIMITS[kind];
    const limit = this.limits()?.[key];
    if (limit == null) return new Set();
    return new Set(this.data[kind].filter(on).sort(oldestFirst).slice(limit).map(r => r.id));
  }
  list(kind) {
    const held = this.held(kind);
    return this.data[kind].map(r => ({ ...copy(r), ...(held.has(r.id) ? { held: true } : {}) }));
  }
  get(kind, id) {
    const record = this.data[kind]?.find(r => r.id === id);
    return record ? { ...copy(record), ...(this.held(kind).has(id) ? { held: true } : {}) } : null;
  }

  check(kind, record, before = null) {
    if (record.workspaceId && !this.workspaceExists(record.workspaceId)) throw new Error('That workspace does not exist.');
    const agents = new Set(this.data.agents.map(a => a.id));
    if (kind === 'agents' && record.managerId && record.managerId !== before?.managerId) {
      if (!agents.has(record.managerId)) throw new Error('Choose an existing manager.');
      checkManagers([...this.data.agents.filter(a => a.id !== record.id), record]);
    }
    if (kind === 'routines' && !agents.has(record.agentId)) throw new Error('Choose an existing agent.');
    if (kind === 'routines') {
      if (needsScheduler(record.schedule) && (!isDeepStrictEqual(before?.schedule, record.schedule) ||
          (record.enabled && !before?.enabled)) && !this.advancedSchedule()) {
        throw new Error('Advanced scheduling requires Orchestaff Pro.');
      }
      // An orphan in a hand-edited file must not block unrelated changes.
      const affected = [record];
      if (before && before.workspaceId !== record.workspaceId) {
        affected.push(...this.data.routines.filter(r => r.schedule.routineId === record.id));
      }
      checkChains([...this.data.routines, record], affected);
    }
    if (kind === 'workflows' && record.steps.some(s => !agents.has(s.agentId))) throw new Error('Every step needs an existing agent.');
    const { key, on, label } = LIMITS[kind];
    const limit = this.limits()?.[key];
    if (limit != null && on(record) && !(before && on(before)) && this.data[kind].filter(r => r.id !== record.id && on(r)).length >= limit) {
      throw new Error(`Your plan allows ${label(limit)}. Turn one off or remove one first.`);
    }
  }
  create(kind, input) {
    const at = this.now();
    const record = validate(kind, { ...input, id: crypto.randomUUID(), createdAt: at, updatedAt: at, detachedWorkspace: null });
    this.check(kind, record);
    this.save(kind, [...this.data[kind], record]);
    return copy(record);
  }
  update(kind, id, patch) {
    const index = this.data[kind]?.findIndex(r => r.id === id) ?? -1;
    if (index < 0) throw new Error('Not found.');
    const before = this.data[kind][index];
    const merged = { ...before, ...patch, id: before.id, createdAt: before.createdAt, updatedAt: Math.max(this.now(), before.updatedAt) };
    // Choosing a workspace again ends the detached state.
    if (patch.workspaceId) merged.detachedWorkspace = null;
    const record = validate(kind, merged);
    this.check(kind, record, before);
    this.save(kind, this.data[kind].with(index, record));
    return copy(record);
  }
  remove(kind, id) {
    if (!this.data[kind]?.some(r => r.id === id)) throw new Error('Not found.');
    if (kind === 'routines' && this.data.routines.some(r => r.schedule.routineId === id)) {
      throw new Error('Another routine follows this routine. Change its schedule first.');
    }
    if (kind === 'agents' && (this.data.routines.some(r => r.agentId === id) || this.data.workflows.some(w => w.steps.some(s => s.agentId === id)))) {
      throw new Error('Routines or workflows use this agent. Change or remove them first.');
    }
    if (kind === 'agents' && this.data.agents.some(a => a.managerId === id)) throw new Error('Other agents report to this agent. Change them first.');
    this.save(kind, this.data[kind].filter(r => r.id !== id));
    if (kind === 'agents') fs.rmSync(this.memoryFile(id), { force: true });
  }

  // The workspace was removed from Orchestaff. Records keep their settings without the reference; routines turn off.
  detachWorkspace(workspaceId) {
    let count = 0;
    for (const kind of KINDS) {
      if (this.readOnly.has(kind)) continue;
      let changed = false;
      const items = this.data[kind].map(r => {
        if (r.workspaceId !== workspaceId) return r;
        changed = true; count++;
        return { ...r, workspaceId: null, detachedWorkspace: workspaceId, ...(kind === 'routines' ? { enabled: false } : {}), updatedAt: Math.max(this.now(), r.updatedAt) };
      });
      if (changed) this.save(kind, items);
    }
    // Notes about a workspace go with it, like its conversations.
    for (const { id } of this.data.agents) {
      try {
        const book = this.memoryBook(id), notes = book.notes.filter(n => n.workspaceId !== workspaceId);
        if (notes.length < book.notes.length) this.saveBook(id, { ...book, notes });
      } catch (error) { this.warnings.push(`The notes of an agent still name a removed workspace. ${error.message}`); }
    }
    return count;
  }

  // Settings include user-authored text. Execution history and memory stay local.
  export() {
    return { format: EXPORT_FORMAT, version: VERSION, exportedAt: this.now(), ...Object.fromEntries(KINDS.map(kind => [kind, copy(this.data[kind])])) };
  }
  // Validate before writing and roll back prior collections on a write failure. Imported records get new ids, start turned off, and drop workspaces that do not exist here.
  import(data) {
    if (data?.format !== EXPORT_FORMAT || !Number.isSafeInteger(data.version) || data.version > VERSION) throw new Error('This is not an Orchestaff automation export this version can read.');
    for (const kind of KINDS) if (this.readOnly.has(kind)) throw new Error(`Automation ${kind} are read only in this version of Orchestaff.`);
    const at = this.now(), ids = new Map();
    const fresh = old => {
      if (typeof old !== 'string' || !old || ids.has(old)) throw new Error('Missing or duplicate record ID in import.');
      ids.set(old, crypto.randomUUID());
      return ids.get(old);
    };
    const place = id => (id && this.workspaceExists(id) ? id : null);
    const imported = (data.agents || []).map(a => validate('agents', { ...a, id: fresh(a?.id), workspaceId: place(a?.workspaceId), detachedWorkspace: null, active: false, createdAt: at, updatedAt: at }));
    const known = new Map(ids);
    const agent = old => (known.has(old) ? known.get(old) : (() => { throw new Error('An imported record names an agent that is not in the file.'); })());
    const agents = imported.map(a => (a.managerId ? { ...a, managerId: agent(a.managerId) } : a));
    checkManagers(agents);
    // Allocate all routine IDs before rewriting links, including forward references.
    const routineIds = new Map((data.routines || []).map(r => [r?.id, fresh(r?.id)]));
    const routines = (data.routines || []).map(r => {
      const schedule = r.schedule?.event === 'success' ? { ...r.schedule, routineId: routineIds.get(r.schedule.routineId) } : r.schedule;
      return validate('routines', { ...r, schedule, id: routineIds.get(r.id), agentId: agent(r.agentId), workspaceId: place(r.workspaceId), detachedWorkspace: null, enabled: false, createdAt: at, updatedAt: at });
    });
    checkChains(routines);
    const workflows = (data.workflows || []).map(w => validate('workflows', { ...w, id: fresh(w?.id), workspaceId: place(w?.workspaceId), detachedWorkspace: null, steps: (w?.steps || []).map(s => ({ ...s, agentId: agent(s?.agentId) })), createdAt: at, updatedAt: at }));
    const limit = this.limits()?.savedWorkflows;
    if (limit != null && this.data.workflows.length + workflows.length > limit) throw new Error(`Your plan allows ${LIMITS.workflows.label(limit)}. Nothing was imported.`);
    const additions = { agents, routines, workflows };
    const previous = { ...this.data };
    try {
      for (const kind of KINDS) if (additions[kind].length) this.save(kind, [...previous[kind], ...additions[kind]]);
    } catch (error) {
      for (const kind of [...KINDS].reverse()) {
        if (this.data[kind] === previous[kind]) continue;
        try { this.save(kind, previous[kind]); }
        catch { this.readOnly.add(kind); this.warnings.push('Import rollback failed for ' + kind + '. Review the saved records.'); }
      }
      throw error;
    }
    return { agents: agents.length, routines: routines.length, workflows: workflows.length };
  }

  // The notes of an agent (memory.js), one file for each agent. A damaged file is kept as <file>.corrupt-<time>.
  memoryFile(agentId) { return path.join(this.dir, 'memory', `${agentId}.json`); }
  memoryBook(agentId) {
    if (!this.data.agents.some(a => a.id === agentId)) throw new Error('Not found.');
    const file = this.memoryFile(agentId);
    let raw, saved;
    try { raw = fs.readFileSync(file, 'utf8'); }
    catch (error) { if (error.code === 'ENOENT') return memory.open(null); throw new Error(`The notes could not be read (${error.code || 'error'}).`); }
    try {
      saved = JSON.parse(raw);
      if (saved?.format !== memory.FORMAT || !Number.isSafeInteger(saved.version)) throw new Error('shape');
    } catch {
      const backup = `${file}.corrupt-${this.now()}`;
      fs.renameSync(file, backup);
      this.warnings.push(`The notes of an agent could not be read. A recovery copy is at ${backup}.`);
      return memory.open(null);
    }
    if (saved.version > VERSION) throw new Error('The notes were saved by a newer version of Orchestaff.');
    return memory.open(saved);
  }
  saveBook(agentId, { next, notes }) {
    writeJson(this.memoryFile(agentId), { format: memory.FORMAT, version: VERSION, next, notes, updatedAt: this.now() });
  }
  notes(agentId) { return this.memoryBook(agentId).notes; }
  // The user's change.
  saveNote(agentId, input) {
    const book = this.memoryBook(agentId);
    if (input?.workspaceId && !this.workspaceExists(input.workspaceId)) throw new Error('That workspace does not exist.');
    this.saveBook(agentId, memory.edit(book, input, this.now()));
  }
  // The changes of a completed run. Read and written in one step, so two runs that end together keep both.
  learn(agentId, changes, { workspaceId, executionId }) {
    if (!workspaceId || !this.workspaceExists(workspaceId)) throw new Error('That workspace does not exist.');
    const { book, added, removed } = memory.learn(this.memoryBook(agentId), changes, { workspaceId, executionId, at: this.now() });
    if (added || removed) this.saveBook(agentId, book);
    return { added, removed };
  }
  // The notes for a prompt. Notes that cannot be read never stop the work.
  notesPrompt(agentId, workspaceId) {
    try { return memory.prompt(this.notes(agentId), workspaceId); }
    catch (error) { console.warn('The notes of an agent were left out:', error.message); return ''; }
  }
}

module.exports = { AutomationStore, FREE, checkChains };
