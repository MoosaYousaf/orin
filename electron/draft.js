const MAX_TOOL_INPUT = 12000;

function clipInput(text, limit) {
  return text.length <= limit ? text : `${text.slice(0, limit)}\n… (${text.length - limit} more characters not shown)`;
}

// Keep short fields such as a path readable when one argument is large.
function draftInput(value) {
  const serialize = v => typeof v === 'string' ? v : JSON.stringify(v);
  const text = serialize(value);
  if (!text || text.length <= MAX_TOOL_INPUT) return value;
  if (typeof value === 'object' && !Array.isArray(value)) {
    const short = Object.fromEntries(Object.entries(value).map(([k, v]) => [k, typeof v === 'string' ? clipInput(v, 1000) : v]));
    if (serialize(short).length <= MAX_TOOL_INPUT) return short;
  }
  return clipInput(text, MAX_TOOL_INPUT);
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
  tool({ id, name, server, input, cwd }) {
    const existing = id && this.parts.find(p => p.type === 'tool' && p.id === id);
    const location = typeof cwd === 'string' ? { cwd } : {};
    if (existing) Object.assign(existing, { input: input ?? existing.input, ...location });
    else this.parts.push({ type: 'tool', id, name, server, input, ...location, status: 'running' });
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
    const part = this.parts.find(p => p.type === 'tool' && p.id === id) || (!id && this.parts.findLast(p => p.type === 'tool' && p.status === 'running'));
    if (!part) return;
    part.output = typeof output === 'string' ? output.slice(0, 20000) : output;
    // A declined call stays declined when the CLI later reports it as an error result.
    part.status = part.status === 'denied' ? 'denied' : status || (isError ? 'error' : 'done');
    if (unconfirmed && part.status === 'done') part.unconfirmed = true;
    else delete part.unconfirmed;
    this.version++;
  }
  setStatus(id, status) { const part = this.parts.find(p => p.type === 'tool' && p.id === id); if (part) { part.status = status; this.version++; } }
  file(part) { this.parts.push(part); this.version++; }
  hasText() { return this.parts.some(p => p.type === 'text' && p.text.trim()); }
  // Finished tools that never reported a result are marked done, not left spinning. unconfirmed keeps the fact
  // that no result came, so the review line does not count such a test run as passed.
  final() {
    return this.parts.map(p => (p.type === 'tool' && p.status === 'running' ? { ...p, status: 'done', unconfirmed: true } : p));
  }
}

module.exports = { Draft, draftInput };
