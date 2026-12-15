const fs = require('node:fs');
const { writeJson } = require('./atomic');

// The prompt library: saved prompts, favorites, imported (community) prompts, and likes. Each list holds prompt
// texts, newest first; the text is the identity, so the same prompt never shows twice in one list.
const LISTS = ['saved', 'favorites', 'community', 'liked'];
const MAX_TEXT = 50000;
const MAX_LIST = 2000;
const MAX_PACK = 100;
const valid = value => typeof value === 'string' && !!value.trim() && value.length <= MAX_TEXT;
const unique = list => [...new Set(list)];
const empty = () => ({ version: 1, saved: [], favorites: [], community: [], liked: [] });

// Parses a shared pack: a JSON array of prompt texts. Throws a short message for anything else.
function parsePack(text) {
  let items;
  try { items = JSON.parse(String(text || '')); } catch { /* the message below names the format */ }
  if (!Array.isArray(items) || !items.length || items.length > MAX_PACK || !items.every(valid)) {
    throw new Error(`Paste a JSON array of 1–${MAX_PACK} prompts, each up to ${MAX_TEXT.toLocaleString('en-US')} characters.`);
  }
  return unique(items);
}

class Prompts {
  constructor(file) {
    this.file = file;
    this.warning = null;
    try {
      const loaded = JSON.parse(fs.readFileSync(file, 'utf8'));
      this.data = empty();
      for (const list of LISTS) this.data[list] = unique((Array.isArray(loaded[list]) ? loaded[list] : []).filter(valid)).slice(0, MAX_LIST);
    } catch (error) {
      this.data = empty();
      if (error.code !== 'ENOENT') {
        const backup = `${file}.corrupt-${Date.now()}`;
        try { fs.renameSync(file, backup); } catch {}
        this.warning = `The prompt library could not be read (${error.message}). A copy is at ${backup}.`;
      }
    }
  }
  get() { return structuredClone(this.data); }
  // Adds the prompt to the list, or takes it out when it is there.
  toggle(list, body) {
    if (!LISTS.includes(list)) throw new Error('Unknown prompt list.');
    if (!valid(body)) throw new Error(`Save a prompt of up to ${MAX_TEXT.toLocaleString('en-US')} characters.`);
    const items = this.data[list];
    this.data[list] = items.includes(body) ? items.filter(x => x !== body) : [body, ...items].slice(0, MAX_LIST);
    return this.write();
  }
  // Adds the prompt when the list does not have it yet ("Save as prompt" on a message).
  add(list, body) {
    if (this.data[list]?.includes(body)) return this.get();
    return this.toggle(list, body);
  }
  import(text) {
    this.data.community = unique([...parsePack(text), ...this.data.community]).slice(0, MAX_LIST);
    return this.write();
  }
  // A removed community prompt loses its like too.
  removeCommunity(body) {
    this.data.community = this.data.community.filter(x => x !== body);
    this.data.liked = this.data.liked.filter(x => x !== body);
    return this.write();
  }
  write() {
    writeJson(this.file, this.data);
    return this.get();
  }
}

module.exports = { Prompts, parsePack, MAX_TEXT };
