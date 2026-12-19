const fs = require('node:fs');
const path = require('node:path');
const { writeJson } = require('./atomic');

const MAX_TEXT = 200000;
const MAX_FILES = 10;
const MAX_SKILL_SELECTION = 5;

// Unsent composer drafts (text and attachments), one per conversation, in their own file. Typing saves often,
// so the drafts do not rewrite the large conversation file. A restart restores them; nothing is sent.
class Drafts {
  // inbox(threadId) is the folder of the conversation's attachments; a draft keeps only files inside it.
  constructor(file, { inbox }) {
    this.file = file;
    this.inbox = inbox;
    this.timer = null;
    this.warning = null;
    try {
      const loaded = JSON.parse(fs.readFileSync(file, 'utf8'));
      this.data = loaded && typeof loaded === 'object' && !Array.isArray(loaded) ? loaded : {};
    } catch (error) {
      this.data = {};
      if (error.code !== 'ENOENT') {
        const backup = `${file}.corrupt-${Date.now()}`;
        try { fs.renameSync(file, backup); } catch {}
        this.warning = `Unsent drafts could not be read (${error.message}). A copy is at ${backup}.`;
      }
    }
  }
  clean(threadId, draft) {
    const text = typeof draft?.text === 'string' ? draft.text.slice(0, MAX_TEXT) : '';
    let root = null;
    try { root = this.inbox(threadId) + path.sep; } catch {}
    const files = (Array.isArray(draft?.files) ? draft.files : []).slice(0, MAX_FILES)
      .filter(f => f && typeof f.path === 'string' && typeof f.name === 'string' && root && path.resolve(f.path).startsWith(root))
      .map(f => ({ type: 'file', name: f.name.slice(0, 255), path: path.resolve(f.path), size: Number(f.size) || 0, mediaType: typeof f.mediaType === 'string' ? f.mediaType.slice(0, 120) : '' }));
    const skills = (Array.isArray(draft?.skills) ? draft.skills : []).slice(0, MAX_SKILL_SELECTION)
      .filter(skill => typeof skill?.key === 'string' && skill.key.length <= 4096 && typeof skill.name === 'string')
      .map(skill => ({ key: skill.key, name: skill.name.slice(0, 100) }));
    return { text, files, ...(skills.length ? { skills } : {}) };
  }
  set(threadId, draft) {
    const value = this.clean(threadId, draft);
    if (!value.text && !value.files.length && !value.skills?.length) delete this.data[threadId];
    else this.data[threadId] = { ...value, at: Date.now() };
    this.save();
  }
  // Drafts of existing conversations; attachments that no longer exist are left out.
  all(threadIds) {
    const known = new Set(threadIds);
    const result = {};
    for (const [id, draft] of Object.entries(this.data)) {
      if (!known.has(id)) continue;
      const value = this.clean(id, draft);
      value.files = value.files.filter(f => fs.existsSync(f.path));
      if (value.text || value.files.length || value.skills?.length) result[id] = value;
    }
    return result;
  }
  remove(threadId) { if (threadId in this.data) { delete this.data[threadId]; this.save(); } }
  // Drops drafts of conversations that no longer exist.
  prune(threadIds) {
    const known = new Set(threadIds);
    const gone = Object.keys(this.data).filter(id => !known.has(id));
    for (const id of gone) delete this.data[id];
    if (gone.length) this.save();
  }
  save() {
    clearTimeout(this.timer);
    this.timer = setTimeout(() => {
      try { this.flush(); } catch (error) { this.warning = `Could not save drafts: ${error.message}`; console.error(this.warning); }
    }, 300);
  }
  flush() {
    clearTimeout(this.timer);
    this.timer = null;
    writeJson(this.file, this.data);
  }
}

module.exports = { Drafts, MAX_TEXT, MAX_SKILL_SELECTION };
