const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');
const { safeName, mediaType } = require('./files');

// Conversation export and import. JSON keeps everything Orin needs to continue the conversation: text, thinking,
// tool calls, images, and attached or made files (their bytes, up to MAX_FILES in total). Provider-native request
// messages are left out, because they belong to one provider session. Markdown is a readable copy only.
const FORMAT = 'orin-conversation';
const MAX_FILES = 50 * 1024 * 1024;
const PART_TYPES = new Set(['text', 'thinking', 'tool', 'image', 'file']);
const MESSAGE_FIELDS = ['role', 'at', 'parts', 'model', 'connectionId', 'compact', 'error', 'stopped', 'duration', 'prompt'];

function toJson(thread) {
  let budget = MAX_FILES;
  const part = p => {
    if (p.type !== 'file') return p;
    const { path: file, ...rest } = p;
    let data = null;
    try { if (fs.statSync(file).size <= budget) { data = fs.readFileSync(file).toString('base64'); budget -= Buffer.byteLength(data, 'base64'); } } catch {}
    return data ? { ...rest, data } : { ...rest, missing: true };
  };
  const messages = thread.messages.map(m => ({ ...Object.fromEntries(MESSAGE_FIELDS.filter(k => m[k] !== undefined).map(k => [k, m[k]])), parts: (m.parts || []).map(part) }));
  return JSON.stringify({ format: FORMAT, version: 1, title: thread.title, createdAt: thread.createdAt, exportedAt: Date.now(), messages }, null, 2);
}

const fence = text => { const s = String(text ?? ''); const ticks = '`'.repeat(Math.max(3, ...[...s.matchAll(/`+/g)].map(m => m[0].length + 1))); return `${ticks}\n${s}\n${ticks}`; };
const show = value => (typeof value === 'string' ? value : JSON.stringify(value, null, 2));

function toMarkdown(thread) {
  const out = [`# ${thread.title}`, ''];
  for (const m of thread.messages) {
    out.push(m.role === 'user' ? '## User' : `## Assistant${m.model ? ` (${m.model})` : ''}`, '');
    for (const p of m.parts || []) {
      if (p.type === 'text') out.push(p.text, '');
      else if (p.type === 'thinking') out.push('<details><summary>Thought process</summary>', '', p.text, '', '</details>', '');
      else if (p.type === 'tool') out.push(`**Tool:** \`${p.name}\`${p.status ? ` (${p.status})` : ''}`, '', fence(show(p.input ?? '')), '', ...(p.output !== undefined ? ['Output:', '', fence(show(p.output)), ''] : []));
      else if (p.type === 'file') out.push(`*File: ${p.name}*`, '');
      else if (p.type === 'image') out.push(`*Image: ${p.name || 'image'}*`, '');
    }
    if (m.error) out.push(`> Error: ${m.error}`, '');
  }
  return out.join('\n').replace(/\n{3,}/g, '\n\n').trimEnd() + '\n';
}

// Checks an export and returns { title, messages }. File parts keep their data until writeFiles places them.
function parse(text) {
  let data;
  try { data = JSON.parse(text); } catch { throw new Error('This file is not an Orin conversation export.'); }
  if (data?.format !== FORMAT || data.version !== 1 || !Array.isArray(data.messages)) throw new Error('This file is not an Orin conversation export.');
  const messages = data.messages.filter(m => (m?.role === 'user' || m?.role === 'assistant') && Array.isArray(m.parts)).map(m => ({
    ...Object.fromEntries(MESSAGE_FIELDS.filter(k => m[k] !== undefined).map(k => [k, m[k]])),
    parts: m.parts.filter(p => p && PART_TYPES.has(p.type))
  }));
  if (!messages.length) throw new Error('The export has no messages.');
  return { title: String(data.title || 'Imported conversation').slice(0, 200), messages };
}

// Writes the files of imported messages into the new thread's folder and points the parts at them.
function writeFiles(messages, dir) {
  return messages.map(m => ({ ...m, parts: m.parts.flatMap(p => {
    if (p.type !== 'file') return [p];
    if (!p.data) return [{ type: 'text', text: `[File ${p.name} was not included in the export]` }];
    const folder = path.join(dir, crypto.randomUUID());
    fs.mkdirSync(folder, { recursive: true });
    const target = path.join(folder, safeName(String(p.name || 'file')));
    fs.writeFileSync(target, Buffer.from(p.data, 'base64'));
    const { data, missing, ...rest } = p;
    return [{ ...rest, name: path.basename(target), path: target, size: fs.statSync(target).size, mediaType: mediaType(target) }];
  }) }));
}

module.exports = { toJson, toMarkdown, parse, writeFiles, FORMAT };
