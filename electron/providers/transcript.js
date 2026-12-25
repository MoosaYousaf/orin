// Converts Orchestaff's neutral message history into what each provider expects.
// Assistant turns keep their native request messages (`native`), so a conversation that stays on one
// provider replays exactly, including thinking blocks. Turns from another provider become plain text.
const fs = require('node:fs');
const { attachmentBlock, IMAGE } = require('../files');
const textOf = parts => parts.filter(p => p.type === 'text').map(p => p.text).join('\n\n');
const clip = (value, max) => { const text = typeof value === 'string' ? value : JSON.stringify(value ?? ''); return text.length > max ? text.slice(0, max) + '…' : text; };

function summary(parts) {
  return parts.map(p => {
    if (p.type === 'text') return p.text;
    if (p.type === 'file') return `[File ${p.name}]`;
    if (p.type === 'tool') return `[Tool ${p.name}: ${clip(p.input, 400)}${p.output !== undefined ? ` → ${clip(p.output, 800)}` : ''}]`;
    return '';
  }).filter(Boolean).join('\n\n');
}

// texts: attachment text by path (Files.promptTexts). Attachments come before the typed text.
function userContent(message, format, texts = new Map()) {
  // Pasted images carry their data; attached image files are read here. A deleted file is skipped.
  const images = message.parts.flatMap(p => {
    if (p.type === 'image') return [p];
    if (p.type !== 'file' || !IMAGE.test(p.mediaType)) return [];
    try { return [{ mediaType: p.mediaType, data: fs.readFileSync(p.path).toString('base64') }]; } catch { return []; }
  });
  // prompt: the expanded text of a /name command; the parts keep what the user typed.
  const text = [attachmentBlock(message.parts, texts), message.prompt ?? textOf(message.parts)].filter(Boolean).join('\n\n');
  if (!images.length) return text;
  if (format === 'anthropic') return [...images.map(i => ({ type: 'image', source: { type: 'base64', media_type: i.mediaType, data: i.data } })), { type: 'text', text }];
  return [...images.map(i => ({ type: 'image_url', image_url: { url: `data:${i.mediaType};base64,${i.data}` } })), { type: 'text', text }];
}

// /compact on an API or local model saves the model's summary as a reply with compact: true. Later turns start from
// the newest summary: it becomes the first user message, and only the turns after it follow.
const COMPACT = /^\/compact(?:\s|$)/;
const compactPrompt = instructions => ['Summarize this conversation so far, so that it can continue from your summary alone. Keep the goals, decisions, facts, open questions, file names, and code that later turns need. Leave out greetings and repeated text. Write the summary only.', instructions ? `Focus: ${instructions}` : ''].filter(Boolean).join('\n\n');
const sinceCompact = messages => messages.slice(Math.max(0, messages.findLastIndex(m => m.compact)));

function toProvider(messages, format, texts) {
  const out = [];
  const start = messages.findLastIndex(m => m.compact);
  if (start >= 0) {
    out.push({ role: 'user', content: `Summary of the earlier conversation:\n\n${textOf(messages[start].parts)}` }, { role: 'assistant', content: 'Understood. I will continue from this summary.' });
    messages = messages.slice(start + 1);
  }
  for (const message of messages) {
    if (message.role === 'user') out.push({ role: 'user', content: userContent(message, format, texts) });
    else if (message.native?.format === format && message.native.messages?.length) out.push(...message.native.messages);
    else { const text = summary(message.parts); if (text) out.push({ role: 'assistant', content: text }); }
  }
  return out;
}

// Paths of the files that a turn changed: Claude Code edit tools and Codex file changes.
const FILE_TOOLS = new Set(['Edit', 'MultiEdit', 'Write', 'NotebookEdit']);
function changedFiles(part) {
  if (part.type !== 'tool') return [];
  if (FILE_TOOLS.has(part.name)) return [part.input?.file_path || part.input?.notebook_path].filter(p => typeof p === 'string');
  if (part.name === 'File change' && Array.isArray(part.input)) return part.input.map(c => c?.path).filter(p => typeof p === 'string');
  return [];
}
const diff = (before, after) => [...String(before ?? '').split('\n').map(l => `- ${l}`), ...String(after ?? '').split('\n').map(l => `+ ${l}`)].join('\n');

// A replay line keeps more than the API summary: full text, file edits as diffs, and longer tool input and output.
function replayParts(parts) {
  return parts.map(p => {
    if (p.type === 'text') return p.text;
    if (p.type === 'file') return `[File ${p.name}]`;
    if (p.type !== 'tool') return '';
    const input = p.input || {};
    if (p.name === 'Edit') return `[Edit ${input.file_path}]\n${clip(diff(input.old_string, input.new_string), 4000)}`;
    if (p.name === 'MultiEdit') return `[Edit ${input.file_path}]\n${clip((input.edits || []).map(e => diff(e.old_string, e.new_string)).join('\n…\n'), 4000)}`;
    if (p.name === 'Write') return `[Write ${input.file_path}]\n${clip(input.content, 2000)}`;
    if (p.name === 'File change' && Array.isArray(p.input)) return p.input.map(c => `[Change ${c?.path}]\n${clip(c?.diff ?? '', 4000)}`).join('\n\n');
    return `[Tool ${p.name}: ${clip(p.input, 1000)}${p.output !== undefined ? ` → ${clip(p.output, 2000)}` : ''}]`;
  }).filter(Boolean).join('\n\n');
}

// Characters of transcript a CLI gets when it cannot resume: a quarter of the model's context window
// (about 4 characters per token), at least 40,000 and at most 200,000. An unknown window counts as 128k tokens.
const replayLimit = contextTokens => Math.min(200000, Math.max(40000, Math.round((contextTokens || 128000) * 4 * 0.25)));

// Transcript lines, newest first, up to the limit; i is the index of the newest omitted message (-1: none omitted).
function lastLines(messages, limit) {
  const lines = [];
  let size = 0, i = messages.length - 1;
  for (; i >= 0 && size < limit; i--) {
    const line = `${messages[i].role === 'user' ? 'User' : 'Assistant'}: ${replayParts(messages[i].parts)}`;
    lines.unshift(line);
    size += line.length;
  }
  return { lines, i };
}
// How many of the messages a transcript of this limit includes.
const keptCount = (messages, limit) => lastLines(messages, limit).lines.length;

// Newest turns first, up to the limit. The list of changed files covers every turn, also the omitted ones.
function transcript(messages, limit) {
  const { lines, i } = lastLines(messages, limit);
  const files = [...new Set(messages.flatMap(m => m.parts.flatMap(changedFiles)))];
  return [
    files.length ? `Files changed in this conversation: ${files.join(', ')}` : '',
    i >= 0 ? `[${i + 1} earlier messages omitted]` : '',
    lines.join('\n\n').slice(-limit)
  ].filter(Boolean).join('\n\n');
}

// For CLI sessions that cannot resume (branches, provider switches, moves).
function replayPrompt(messages, prompt, limit = 40000) {
  return `Continue this earlier conversation. Its transcript is included for context; check the current files before changing them.\n\n${transcript(messages, limit)}\n\nUser: ${prompt}`;
}

// For a resumed CLI session that missed turns on other models: only the missed turns go in.
function catchUpPrompt(missed, prompt, limit = 40000) {
  if (!missed.length) return prompt;
  return `While you were away, this conversation continued with other models. The missed turns follow; check the current files before changing them.\n\n${transcript(missed, limit)}\n\nUser: ${prompt}`;
}

// Puts project documents in front of the first user message, marked as data. They stay out of the system prompt, so
// text in a document does not get system authority. The text joins that message: some local chat templates refuse two
// user messages in a row. The first user message is rebuilt on every turn and is not saved in native history.
function withReference(messages, reference) {
  if (!reference) return messages;
  const first = messages.findIndex(m => m.role === 'user');
  if (first < 0) return [{ role: 'user', content: reference }, ...messages];
  const message = messages[first];
  const content = typeof message.content === 'string' ? `${reference}\n\n${message.content}` : [{ type: 'text', text: reference }, ...message.content];
  return messages.map((m, i) => (i === first ? { ...message, content } : m));
}

module.exports = { withReference, toProvider, replayPrompt, catchUpPrompt, replayLimit, keptCount, textOf, summary, COMPACT, compactPrompt, sinceCompact };
