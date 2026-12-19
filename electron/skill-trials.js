const { randomUUID } = require('node:crypto');
const { treeHash } = require('./skill-library');
const { problems, frontmatter } = require('./skills');

const MAX_TRIAL_BYTES = 32 * 1024;

class SkillTrials {
  constructor(installer) {
    this.installer = installer;
    this.entries = new Map();
  }

  get(id, threadId) {
    const entry = this.entries.get(id);
    if (!entry || entry.threadId !== threadId) return null;
    if (!this.installer.stages.has(entry.stageId)) {
      this.entries.delete(id);
      return null;
    }
    return entry;
  }

  review(stageId, name) {
    const stage = this.installer.stages.get(stageId);
    const review = stage?.review;
    if (!stage?.source.catalogId || stage.update || !review) throw new Error('Open a new catalog skill review to try it.');
    if (review.files.length !== 1 || review.files[0].rel !== 'SKILL.md' ||
        review.hooks || review.commands || review.tools.length || review.code.length || review.changes.length ||
        Buffer.byteLength(review.raw) > MAX_TRIAL_BYTES) {
      throw new Error('Try once supports instruction-only skills up to 32 KB without supporting files or runtime settings.');
    }
    if (typeof name !== 'string' || problems({ ...review.fields, name }).length || !frontmatter(review.raw).body.trim()) {
      throw new Error('Choose a valid skill name and review its instructions.');
    }
    if (treeHash(stage.folder) !== stage.hash) throw new Error('The reviewed files changed. Review the skill again.');
    if ([...this.entries.values()].some(entry => entry.stageId === stageId)) throw new Error('This review is already queued.');
  }

  queue(stageId, thread, name) {
    this.review(stageId, name);
    for (const [id, existing] of this.entries) {
      if (!this.installer.stages.has(existing.stageId)) this.entries.delete(id);
      else if (existing.threadId === thread.id && existing.state === 'queued') this.dismiss(id, thread.id);
    }
    const entry = { id: randomUUID(), stageId, threadId: thread.id, workspaceId: thread.workspaceId, name, state: 'queued' };
    this.entries.set(entry.id, entry);
    return { id: entry.id, name };
  }

  validate(id, thread, target) {
    const entry = this.get(id, thread.id);
    if (!entry || entry.workspaceId !== thread.workspaceId || entry.state !== 'queued') throw new Error('This trial is no longer available. Remove it and review the skill again.');
    const stage = this.installer.stages.get(entry.stageId);
    if (Array.isArray(stage.source.compatibility) && !stage.source.compatibility.includes(target.connectionId)) {
      throw new Error('This trial is unavailable for the selected model. Switch models or remove it.');
    }
    if (thread.planner) throw new Error('Try once is available in regular conversations.');
    if (treeHash(stage.folder) !== stage.hash) throw new Error('The reviewed files changed. Review the skill again.');
    return { entry, body: stage.review.body.trim() };
  }

  finish(entry, completed) {
    if (!entry) return;
    if (completed && this.get(entry.id, entry.threadId)) entry.state = 'complete';
    else {
      this.installer.discard(entry.stageId);
      this.entries.delete(entry.id);
    }
  }

  dismiss(id, threadId) {
    const entry = this.get(id, threadId);
    if (!entry || entry.state === 'running') return;
    this.installer.discard(entry.stageId);
    this.entries.delete(id);
  }

  forgetThread(threadId) {
    for (const entry of this.entries.values()) if (entry.threadId === threadId) this.dismiss(entry.id, threadId);
  }

  keep(id, thread, all) {
    const entry = this.get(id, thread.id);
    if (entry?.state !== 'complete' || entry.workspaceId !== thread.workspaceId) throw new Error('This trial has expired. Install the skill from Discover.');
    const name = this.installer.install(entry.stageId, entry.workspaceId, { name: entry.name, all: all === true, allow: {} });
    this.entries.delete(id);
    return name;
  }

  status(id, thread, target) {
    const entry = this.get(id, thread.id);
    if (!entry) return 'expired';
    if (entry.state !== 'queued') return entry.state;
    try { this.validate(id, thread, target); return 'available'; }
    catch { return 'unavailable'; }
  }
}

module.exports = { SkillTrials };
