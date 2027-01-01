const { createHash } = require('node:crypto');

const MAX_TOOL_INPUT = 12000;
const MAX_TOOL_FIELD = 4096;
const MAX_TOOL_OUTPUT = 20000;

function clipInput(text, limit) {
  if (text.length <= limit) return text;
  const mark = `\n… (${text.length - limit} or more characters not shown)`;
  return limit <= mark.length ? '…' : text.slice(0, limit - mark.length) + mark;
}

const size = value => JSON.stringify(value)?.length ?? 0;

const INPUT_PREFIXES = {
  file_path: MAX_TOOL_FIELD, notebook_path: MAX_TOOL_FIELD, path: MAX_TOOL_FIELD, command: MAX_TOOL_FIELD,
  old_string: 4000, new_string: 4000, content: 4000
};

function inputPrefix(text, chars, limit) {
  if (text.length <= chars && size(text) <= limit) return text;
  let best = '…', low = 0, high = Math.min(chars, text.length - 1);
  while (low <= high) {
    const mid = Math.floor((low + high) / 2);
    const candidate = text.slice(0, mid) + '…';
    if (size(candidate) <= limit) {
      best = candidate;
      low = mid + 1;
    } else high = mid - 1;
  }
  return best;
}

function boundedEdits(edits, limit) {
  const result = [];
  let remaining = limit - 2;
  for (const edit of edits) {
    if (!edit || typeof edit !== 'object' || Array.isArray(edit)) break;
    const cost = size(edit) + (result.length ? 1 : 0);
    if (cost > remaining) {
      // Keep the start of the replay even if the first edit alone is oversized.
      if (!result.length && remaining >= 3) {
        const first = boundedValue(edit, remaining, true);
        if (size(first) <= remaining) result.push(first);
      }
      break;
    }
    result.push(edit);
    remaining -= cost;
  }
  return result;
}

// Keep container types. When the shape alone exceeds the budget, mark omitted entries in the same container.
function boundedValue(value, limit, toolInput = false, wholeEdits = false) {
  if (size(value) <= limit) return value;
  if (typeof value === 'string') {
    const clipped = clipInput(value, Math.min(limit - 2, value.length - 1));
    if (size(clipped) <= limit) return clipped;
    return '…';
  }
  if (!value || typeof value !== 'object') return value;
  const array = Array.isArray(value);
  const result = [];
  const mark = '…';
  let marker = mark;
  while (!array && Object.hasOwn(value, marker)) marker += mark;
  let left = limit - 2 - (array ? 4 : size(marker) + 5);
  const entries = Object.entries(value);
  const preferred = toolInput && !array
    ? Object.keys(INPUT_PREFIXES).filter(key => Object.hasOwn(value, key) && typeof value[key] === 'string')
    : [];
  if (wholeEdits && Array.isArray(value.edits)) preferred.push('edits');
  const priority = new Set(preferred);
  const ordered = preferred.length
    ? [...preferred.map(key => [key, value[key]]), ...entries.filter(([key]) => !priority.has(key))]
    : entries;
  // Reserve room for later priority keys even when escaped text uses more than one JSON character.
  let reserved = preferred.reduce((total, key) => total + size(key) + 5, 0);
  let omittedEdits = false;
  for (const [key, child] of ordered) {
    const overhead = array ? 1 : size(key) + 2;
    const preferredKey = priority.has(key);
    if (preferredKey) reserved -= overhead + 3;
    const room = left - overhead - reserved;
    if (room < 3) break;
    let short;
    if (preferredKey && key === 'edits') {
      short = boundedEdits(child, room);
      omittedEdits = short.length !== child.length || short[0] !== child[0];
    } else if (preferredKey) {
      const cap = INPUT_PREFIXES[key];
      short = inputPrefix(child, cap === MAX_TOOL_FIELD && child.length > cap ? cap - 1 : cap, room);
    } else {
      short = boundedValue(child, typeof child === 'string' ? Math.min(room, 1002) : room);
    }
    const used = overhead + size(short);
    if (used > left) break;
    result.push(array ? short : [key, short]);
    left -= used;
  }
  if (omittedEdits || result.length < entries.length) result.push(array ? mark : [marker, mark]);
  return array ? result : Object.fromEntries(result);
}

// A file list is still useful when its paths and kinds alone exceed the soft limit.
function fileChangesInput(changes) {
  const withTextLimit = limit => changes.map(change => {
    if (!change || typeof change !== 'object' || Array.isArray(change)) return change;
    return Object.fromEntries(Object.entries(change).map(([key, value]) => [
      key, key !== 'path' && key !== 'kind' && typeof value === 'string' ? clipInput(value, limit) : value
    ]));
  });
  let best = withTextLimit(0);
  if (size(best) >= MAX_TOOL_INPUT) return best;
  let low = 1, high = MAX_TOOL_INPUT;
  while (low <= high) {
    const mid = Math.floor((low + high) / 2);
    const candidate = withTextLimit(mid);
    if (size(candidate) <= MAX_TOOL_INPUT) {
      best = candidate;
      low = mid + 1;
    } else high = mid - 1;
  }
  return best;
}

function draftInput(value, name) {
  if (typeof value === 'string') return clipInput(value, MAX_TOOL_INPUT);
  if (Array.isArray(value) && size(value) > MAX_TOOL_INPUT &&
      (name === 'File change' || (name == null && value.every(change => typeof change?.path === 'string' && Object.hasOwn(change, 'kind'))))) {
    return fileChangesInput(value);
  }
  return boundedValue(value, MAX_TOOL_INPUT, true, name === 'MultiEdit');
}

const boundField = value => typeof value === 'string' ? clipInput(value, MAX_TOOL_FIELD) : value;

function toolId(id) {
  if (typeof id !== 'string') return id;
  // Escape the prefix reserved for hashed IDs so a short protocol ID cannot alias one.
  const escaped = id.startsWith('…') ? `…${id}` : id;
  if (escaped.length <= MAX_TOOL_FIELD) return escaped;
  return `…${createHash('sha256').update(id, 'utf16le').digest('hex')}`;
}

// The one place where streamed output becomes message parts.
// Parts: { type: 'text' | 'thinking', text }, { type: 'tool', id, name, input, output, status }, and { type: 'file', name, path, size, mediaType }.
class Draft {
  constructor() {
    this.parts = [];
    this.version = 0;
    this.streamed = new Set(); // message ids whose text already arrived as deltas
    this.suggestions = []; // replies the user could send next, when the provider makes them
    this.usage = null; // { used, window }: context tokens of the last model call, when the provider reports them
    this.turn = null; // { input, cached, output }: tokens of the whole turn, summed over its model calls
    this.loadedSkills = null; // skill names that Claude Code listed in its system/init event
  }
  // One model call's tokens. input excludes cached input; cached is input read from the prompt cache.
  addTurn({ input = 0, cached = 0, output = 0 }) {
    const t = this.turn || { input: 0, cached: 0, output: 0 };
    this.turn = { input: t.input + Math.max(0, input), cached: t.cached + Math.max(0, cached), output: t.output + Math.max(0, output) };
  }
  last(type) { const part = this.parts.at(-1); return part?.type === type ? part : null; }
  // append=false replaces the current block of that type (used for CLIs that resend whole messages).
  write(type, text, append = true) {
    if (!text) return;
    const part = this.last(type);
    if (part && append) part.text += text;
    else if (part && !append) part.text = text;
    else this.parts.push({ type, text });
    this.version++;
  }
  toolPart(id) {
    const key = toolId(id);
    return this.parts.find(p => p.type === 'tool' && p.id === key);
  }
  tool({ id, name, server, input, cwd }) {
    const existing = id && this.toolPart(id);
    const saved = draftInput(input, existing?.name ?? name);
    const location = typeof cwd === 'string' ? { cwd: boundField(cwd) } : {};
    if (existing) Object.assign(existing, { input: saved ?? existing.input, ...location });
    else this.parts.push({ type: 'tool', id: toolId(id), name: boundField(name), server: boundField(server), input: saved, ...location, status: 'running' });
    this.version++;
  }
  // Both Codex transports can complete a command without an exit code.
  commandResult(item, output, exitCode) {
    this.tool({ id: item.id, name: 'Command', input: item.command, cwd: item.cwd });
    const failed = item.status === 'failed' || (Number.isInteger(exitCode) && exitCode !== 0);
    const status = item.status === 'declined' ? 'denied' : undefined;
    this.toolResult(item.id, { output: output || '', status, isError: failed, unconfirmed: !failed && exitCode !== 0 });
  }
  toolResult(id, { output, isError = false, status, unconfirmed = false }) {
    const part = this.toolPart(id) || (!id && this.parts.findLast(p => p.type === 'tool' && p.status === 'running'));
    if (!part) return;
    part.output = typeof output === 'string' ? clipInput(output, MAX_TOOL_OUTPUT) : boundedValue(output, MAX_TOOL_OUTPUT);
    // A declined call stays declined when the CLI later reports it as an error result.
    part.status = part.status === 'denied' ? 'denied' : status || (isError ? 'error' : 'done');
    if (unconfirmed && part.status === 'done') part.unconfirmed = true;
    else delete part.unconfirmed;
    this.version++;
  }
  setStatus(id, status) { const part = this.toolPart(id); if (part) { part.status = status; this.version++; } }
  file(part) { this.parts.push(part); this.version++; }
  hasText() { return this.parts.some(p => p.type === 'text' && p.text.trim()); }
  // Finished tools that never reported a result are marked done, not left spinning. unconfirmed keeps the fact
  // that no result came, so the review line does not count such a test run as passed.
  final() {
    return this.parts.map(p => (p.type === 'tool' && p.status === 'running' ? { ...p, status: 'done', unconfirmed: true } : p));
  }
}

module.exports = { Draft, draftInput };
