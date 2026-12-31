const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');
const { safeName, mediaType } = require('./files');

// Conversation export and import. JSON keeps everything Orchestaff needs to continue the conversation: text, thinking,
// tool calls, images, and attached or made files (their bytes, up to MAX_FILES in total). Provider-native request
// messages are left out, because they belong to one provider session. Markdown is a readable copy only.
const FORMAT = 'orin-conversation';
const MAX_FILES = 50 * 1024 * 1024;
const PART_TYPES = new Set(['text', 'thinking', 'tool', 'image', 'file']);
const { history } = require('./artifacts.mjs');
const MESSAGE_FIELDS = ['artifactLabel', 'artifactActions', 'role', 'at', 'parts', 'model', 'connectionId', 'compact', 'error', 'stopped', 'duration', 'prompt', 'mentions'];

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
    if (m.artifactLabel) out.push(m.artifactLabel, '');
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

// Field types of a known part or message. An export is a file from anywhere, so a known part with a wrong field type
// is refused before anything is stored. Unknown part types are dropped, so a newer export still opens.
const isString = v => typeof v === 'string';
const optional = check => v => v === undefined || check(v);
const BASE64 = /^[A-Za-z0-9+/]*={0,2}$/;
const PART_FIELDS = {
  text: { text: isString },
  thinking: { text: isString },
  tool: { name: isString, id: optional(isString), status: optional(isString) },
  image: { mediaType: v => /^image\/(png|jpeg|gif|webp)$/.test(v), data: v => isString(v) && BASE64.test(v), name: optional(isString) },
  file: { name: isString, data: optional(v => isString(v) && BASE64.test(v)), missing: optional(v => typeof v === 'boolean'), mediaType: optional(isString), size: optional(Number.isFinite) }
};
const isMention = v => v && typeof v === 'object' && !Array.isArray(v)
  && Object.keys(v).length === 2
  && isString(v.ref) && v.ref.length > 0 && v.ref.length <= 200
  && isString(v.connectionId) && v.connectionId.length > 0 && v.connectionId.length <= 200;
const MESSAGE_TYPES = { artifactLabel: optional(v => typeof v === 'string' && /^Artifact [a-z0-9-]+ v[1-9]\d*$/.test(v)), at: optional(Number.isFinite), model: optional(isString), connectionId: optional(isString), error: optional(isString), stopped: optional(v => typeof v === 'boolean'), duration: optional(Number.isFinite), prompt: optional(isString), mentions: optional(v => Array.isArray(v) && v.length <= 50 && v.every(isMention)) };
const decoded = data => Math.floor((data?.length || 0) * 3 / 4);

// Checks an export and returns { title, messages }. File parts keep their data until writeFiles places them.
function parse(text) {
  let data;
  try { data = JSON.parse(text); } catch { throw new Error('This file is not an Orchestaff conversation export.'); }
  if (data?.format !== FORMAT || data.version !== 1 || !Array.isArray(data.messages)) throw new Error('This file is not an Orchestaff conversation export.');
  let bytes = 0;
  const messages = data.messages.filter(m => (m?.role === 'user' || m?.role === 'assistant') && Array.isArray(m.parts)).map((m, i) => {
    for (const [key, check] of Object.entries(MESSAGE_TYPES)) if (!check(m[key])) throw new Error(`Message ${i + 1} of the export has an invalid ${key}.`);
    const parts = m.parts.filter(p => p && typeof p === 'object' && PART_TYPES.has(p.type));
    for (const p of parts) {
      for (const [key, check] of Object.entries(PART_FIELDS[p.type])) if (!check(p[key])) throw new Error(`Message ${i + 1} of the export has a ${p.type} part with an invalid ${key}.`);
      bytes += decoded(p.data);
    }
    const message = { ...Object.fromEntries(MESSAGE_FIELDS.filter(k => m[k] !== undefined).map(k => [k, m[k]])), parts };
    // prompt is what the model got for a /command; the screen shows the parts. An imported prompt becomes the visible
    // text, so a file cannot send the model words the user does not see.
    if (message.prompt !== undefined) {
      message.parts = [...parts.filter(p => p.type !== 'text'), { type: 'text', text: message.prompt }];
      delete message.prompt;
    }
    return message;
  });
  history(messages, true);
  if (bytes > MAX_FILES) throw new Error('The files in the export are larger than 50 MB.');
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
