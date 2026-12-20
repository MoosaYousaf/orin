const path = require('node:path');
const worktree = require('./worktree');

// Side-by-side comparison: the same message goes to this conversation and to a copy of it on another model.
// In a git code folder the copy works in its own worktree (worktree.startCompare), so the two never edit the same
// files; the user's folder changes only through Apply. Without git the copy runs read only.
// thread.compare = { with: original id, top, base, worktree } (top, base, and worktree only with a worktree).
class Compare {
  constructor({ store, runner, files, dir }) {
    Object.assign(this, { store, runner, files, dir });
  }

  async start(id, { connectionId, model = '', text = '', files = [], artifact } = {}) {
    const original = this.store.thread(id);
    if (this.runner.runs.has(id)) throw new Error('Wait for the current reply to finish.');
    if (original.planner || original.task != null) throw new Error('Compare works in normal conversations, not in Overseer runs.');
    if (!String(text).trim() && !files.length) throw new Error('Write the message to compare first.');
    if (typeof connectionId !== 'string' || !connectionId) throw new Error('Choose a model to compare with.');
    // Attachments must be in this conversation's folder (as for a normal send); the copy gets its own copies.
    const inbox = this.files.dir(id, 'in') + path.sep;
    const sources = (Array.isArray(files) ? files : []).map(f => path.resolve(String(f?.path || '')));
    if (sources.some(p => !p.startsWith(inbox))) throw new Error('Attach files to this conversation first.');
    const workspace = this.store.workspace(original.workspaceId);
    // A new conversation gets its title from its first message, which is sent after the copy is made.
    const title = !original.messages.length && original.title === 'New conversation' ? String(text).replace(/\s+/g, ' ').trim().slice(0, 64) || original.title : original.title;
    const copy = this.store.copy(id, `${title} · compare`);
    let compare = { with: id };
    try {
      if (workspace.kind === 'code') {
        const made = await worktree.startCompare(original.worktree || workspace.path, path.join(this.dir, copy.id)).catch(() => null);
        if (made) { compare = { ...compare, top: made.top, base: made.base, worktree: made.worktree }; this.store.update(copy.id, { worktree: made.cwd }); }
      }
      this.store.update(copy.id, { compare });
      // Without its own worktree the copy must not edit the user's folder at the same time as the original.
      const readOnly = workspace.kind === 'code' && !compare.worktree;
      this.runner.setThreadSettings(copy.id, { connectionId, model, ...(readOnly ? { mode: 'read' } : {}) });
      const attached = sources.length ? await this.files.attach(copy.id, sources) : [];
      this.runner.start(id, { text, artifact, files: (files || []).map(({ path: p, name }) => ({ path: p, name })) });
      try { this.runner.start(copy.id, { text, artifact: artifact && { ...artifact, threadId: copy.id }, files: attached.map(({ path: p, name }) => ({ path: p, name })) }); }
      catch (error) { error.started = true; throw error; }
      return { copyId: copy.id, isolated: !!compare.worktree, readOnly };
    } catch (error) {
      // The original may already run; only the copy goes.
      await this.remove({ ...copy, compare }).catch(() => {});
      this.store.removeThread(copy.id);
      await this.files.remove(copy.id).catch(() => {});
      throw new Error(error.started ? `The original got the message; the copy could not start: ${error.message}` : error.message);
    }
  }

  own(id) {
    const thread = this.store.thread(id);
    if (!thread.compare?.worktree) throw new Error('This conversation is not a comparison copy with its own worktree.');
    if (this.runner.runs.has(id)) throw new Error('Wait for the reply to finish.');
    return thread;
  }

  // The copy's changes since its base (or since the last Apply).
  async changes(id) { return worktree.compareChanges(this.own(id).compare); }

  async apply(id) {
    const thread = this.own(id);
    const result = await worktree.applyCompare(thread.compare);
    // Later applies move only what changed after this one.
    if (result.applied) this.store.update(id, { compare: { ...thread.compare, base: result.head } });
    return result;
  }

  // Removes the copy's worktree, when it has one. The conversation itself is removed by the caller.
  async remove(thread) {
    if (thread?.compare?.worktree) await worktree.removeCompare(thread.compare);
  }
}

module.exports = { Compare };
