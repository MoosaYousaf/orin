const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');

const { writeJson } = require('./atomic');
const usageLog = require('./usage-log');
const { DEFAULT_QUIET_HOURS, normalizeQuietHours } = require('./request-notices');

const VERSION = 2;
const empty = () => ({ version: VERSION, workspaces: [], threads: [], connections: [], clis: [], mcpServers: [], modelCache: {}, newModels: {}, spend: {}, usage: {}, preferences: { theme: 'dark', overseer: { allowUnknownUsage: false, exclude: [], include: [] }, suggestReplies: false, autoConnect: true, quietHours: { ...DEFAULT_QUIET_HOURS }, systemPrompt: '', lastModel: null, voice: { model: '', language: 'en' } } });

// Fills in fields added after a file was written. Workspaces from before Chat and Projects are code folders;
// main marks the general Chats folder at startup.
// Data from before Orchestaff's monochrome theme has a palette: it is dropped, and the old default (system) becomes dark.
function migrate(loaded) {
  if (loaded.version !== VERSION) throw new Error(`Unknown data version ${loaded.version}.`);
  const { palette, accent, ...preferences } = loaded.preferences || {};
  if (palette && preferences.theme === 'system') preferences.theme = 'dark';
  // The per-message Overseer (a router) is gone: the Overseer is now the planner. Its flag and route state are dropped,
  // so those conversations keep their current model.
  const threads = (loaded.threads || []).map(({ overseer, route, ...t }) => t);
  const { router, ...overseerPrefs } = preferences.overseer || {};
  const usage = loaded.usage || usageLog.backfill(threads, loaded.connections || []);
  return { ...empty(), ...loaded, usage, threads, workspaces: (loaded.workspaces || []).map(w => ({ kind: 'code', ...w })), preferences: { ...empty().preferences, ...preferences, quietHours: normalizeQuietHours(preferences.quietHours), overseer: { ...empty().preferences.overseer, ...overseerPrefs } } };
}

class Store {
  constructor(file) {
    this.file = file;
    this.timer = null;
    this.warning = null;
    try {
      this.data = migrate(JSON.parse(fs.readFileSync(file, 'utf8')));
    } catch (error) {
      this.data = empty();
      if (error.code !== 'ENOENT') {
        // Keep the unreadable file for recovery instead of refusing to start.
        const backup = `${file}.corrupt-${Date.now()}`;
        try { fs.renameSync(file, backup); } catch {}
        this.warning = `Saved data could not be read (${error.message}). A copy is at ${backup}.`;
      }
    }
  }
  // Writes are coalesced; flush() runs synchronously at quit.
  save() {
    clearTimeout(this.timer);
    this.timer = setTimeout(() => {
      try { this.flush(); } catch (error) { this.warning = `Could not save conversations: ${error.message}`; console.error(this.warning); }
    }, 300);
  }
  flush() {
    clearTimeout(this.timer);
    this.timer = null;
    writeJson(this.file, this.data);
  }
  // Thread list without message bodies; the renderer loads one thread at a time. The usage log has its own action.
  summary() {
    const { threads, modelCache, usage, ...rest } = this.data;
    return { ...rest, threads: threads.map(({ messages, ...t }) => ({ ...t, messageCount: messages.length })) };
  }
  workspace(id) {
    const value = this.data.workspaces.find(w => w.id === id);
    if (!value) throw new Error('Workspace not found.');
    return value;
  }
  thread(id) {
    const value = this.data.threads.find(t => t.id === id);
    if (!value) throw new Error('Conversation not found.');
    return value;
  }
  // kind: 'code' (a folder the user chose), 'chats' (the general chat folder), or 'project' (an app-owned project folder).
  addWorkspace(folder, name = path.basename(folder), extra = {}) {
    const real = fs.realpathSync(folder);
    if (!fs.statSync(real).isDirectory()) throw new Error('Choose a folder.');
    const existing = this.data.workspaces.find(w => w.path === real);
    if (existing) return existing;
    const workspace = { id: crypto.randomUUID(), name, path: real, kind: 'code', ...extra };
    this.data.workspaces.unshift(workspace);
    this.save();
    return workspace;
  }
  removeWorkspace(id) {
    this.workspace(id);
    this.data.workspaces = this.data.workspaces.filter(w => w.id !== id);
    this.data.threads = this.data.threads.filter(t => t.workspaceId !== id);
    this.save();
  }
  addThread(workspaceId, settings) {
    this.workspace(workspaceId);
    const now = Date.now();
    const thread = { id: crypto.randomUUID(), workspaceId, title: 'New conversation', sessionId: null, replay: false, messages: [], createdAt: now, updatedAt: now, ...settings };
    this.data.threads.unshift(thread);
    this.save();
    return thread;
  }
  pruneProvisional(hasWork) {
    const keep = this.data.threads.filter(t => !t.provisional || t.messages.length || t.sessionId ||
      t.runId || t.task || t.pinned || t.title !== 'New conversation' || hasWork(t.id));
    if (keep.length === this.data.threads.length) return;
    this.data.threads = keep;
    this.save();
  }
  append(id, message) {
    const thread = this.thread(id);
    const value = { id: crypto.randomUUID(), at: Date.now(), ...message };
    delete thread.provisional;
    thread.messages.push(value);
    if (thread.title === 'New conversation' && message.role === 'user') {
      const text = message.parts.find(p => p.type === 'text')?.text || '';
      thread.title = text.replace(/\s+/g, ' ').trim().slice(0, 64) || thread.title;
    }
    thread.updatedAt = Date.now();
    this.save();
    return value;
  }
  patchMessage(id, messageId, patch) { const message = this.thread(id).messages.find(m => m.id === messageId); if (message) { Object.assign(message, patch); this.save(); } }
  update(id, patch) { Object.assign(this.thread(id), patch, { updatedAt: Date.now() }); this.save(); }
  removeThread(id) { this.thread(id); this.data.threads = this.data.threads.filter(t => t.id !== id); this.save(); }
  // The branch ends just before the chosen user message, so the user can edit and resend it.
  fork(id, messageId) {
    const original = this.thread(id);
    const index = original.messages.findIndex(m => m.id === messageId && m.role === 'user');
    if (index < 0) throw new Error('Message not found.');
    const { id: _id, messages, sessionId, createdAt, updatedAt, title, shipped, shipDismissed, ...settings } = original;
    const now = Date.now();
    const branch = { ...settings, id: crypto.randomUUID(), title: `${title} · branch`, sessionId: null, replay: index > 0, parked: {}, catchUp: null, messages: structuredClone(messages.slice(0, index)), createdAt: now, updatedAt: now };
    this.data.threads.unshift(branch);
    this.save();
    return branch;
  }
  // A copy of the whole conversation for a comparison. It starts a new session from the transcript and leaves out
  // the Overseer, planner-run, worktree, and comparison fields of the original.
  copy(id, title) {
    const original = this.thread(id);
    const { id: _id, messages, sessionId, createdAt, updatedAt, title: _title, planner, plannerTurn, runId, task, worktree, compare, parked, catchUp, shipped, shipDismissed, ...settings } = original;
    const now = Date.now();
    const copy = { ...settings, id: crypto.randomUUID(), title: String(title).slice(0, 100), sessionId: null, replay: messages.length > 0, parked: {}, catchUp: null, messages: structuredClone(messages), createdAt: now, updatedAt: now };
    this.data.threads.unshift(copy);
    this.save();
    return copy;
  }
  upsert(collection, value) {
    const list = this.data[collection];
    const index = list.findIndex(item => item.id === value.id);
    if (index < 0) list.push(value); else list[index] = { ...list[index], ...value };
    this.save();
    return list[index < 0 ? list.length - 1 : index];
  }
  remove(collection, id) { this.data[collection] = this.data[collection].filter(item => item.id !== id); this.save(); }
}

module.exports = { Store, migrate };
