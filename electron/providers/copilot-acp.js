const { spawn } = require('node:child_process');

// Copilot "Ask first" runs `copilot --acp`: Agent Client Protocol, JSON-RPC lines on stdio. With allow_all off,
// Copilot asks before tools, paths, and URLs with session/request_permission. Session ids are the same as `--session-id`.
// Orchestaff declares no fs or terminal capability, so the agent uses its own tools and asks for permission.
// Antigravity (agy-acp.js) uses the same runner with its own arguments, session setup, and permission answers.
const KINDS = { read: 'Read', edit: 'Edit', delete: 'Delete', move: 'Move', search: 'Search', execute: 'Command', fetch: 'Fetch', think: 'Think' };

const kindName = kind => (typeof kind === 'string' && Object.hasOwn(KINDS, kind) ? KINDS[kind] : null);
const toolName = call => kindName(call.kind) || (typeof call.title === 'string' && clipText(call.title, MAX_PATH).text) || 'Tool';
const textOf = value => (typeof value === 'string' ? value : '');
// Tool output is a list of content blocks, diffs, and terminals. Only text and diffs are shown.
const contentText = list => (Array.isArray(list) ? list : []).map(c => (c?.type === 'content' ? textOf(c.content?.text) : c?.type === 'diff' ? `${textOf(c.path)}\n${textOf(c.newText)}` : '')).filter(Boolean).join('\n');
const asText = value => (typeof value === 'string' ? value : value === undefined ? '' : JSON.stringify(value));

// Defines own properties only, so a "__proto__" key from the agent stays a visible field.
const mergeToolCall = (prev = {}, next = {}) => ({ ...prev, ...Object.fromEntries(Object.entries(next).filter(([, v]) => v !== undefined)) });

// A stored grant applies only to a name that the present call states without conflict. A title is agent text:
// it must not pose as a kind name, and a clipped title can stand for more than one tool.
function nameIsCertain(entry = {}, request = {}) {
  const differ = key => !!entry[key] && !!request[key] && entry[key] !== request[key];
  if (differ('kind')) return false;
  const { kind, title } = mergeToolCall(entry, request);
  if (kindName(kind)) return true;
  return !differ('title') && typeof title === 'string' && !!title && title.length <= MAX_PATH && title !== 'Tool' && !Object.values(KINDS).includes(title);
}

const MAX_CALLS = 2000;
const isRecord = value => value !== null && typeof value === 'object' && !Array.isArray(value);
const validCallId = id => id === undefined || (typeof id === 'string' && id.length > 0);

// Reserve IDs for running calls, including updates that have not created a draft part yet.
function newPartId(state, draft, id) {
  state.partIds ||= new Set();
  let partId = id;
  for (let n = 2; state.partIds.has(partId) || draft.toolPart(partId); n++) partId = `${id}#${n}`;
  state.partIds.add(partId);
  return partId;
}

function newCard(state, draft, id, replaces) {
  if (state.callCount === MAX_CALLS && !replaces?.open) {
    if (!state.limitReported) {
      state.limitReported = true;
      const partId = newPartId(state, draft, 'acp-tool-call-limit');
      draft.tool({ id: partId, name: 'ACP tool call limit reached' });
      draft.toolResult(partId, { isError: true, output: `Only ${MAX_CALLS} unfinished tool calls can be kept. New calls are denied.` });
      state.partIds.delete(partId);
    }
    return null;
  }
  if (!replaces?.open) state.callCount = (state.callCount || 0) + 1;
  const partId = newPartId(state, draft, id ?? 'acp-tool');
  if (replaces?.open) state.partIds.delete(replaces.partId);
  state.completed?.delete(id);
  return { partId, open: true };
}

// Applies one session/update to the draft. Copilot sends notices ("Info: …") as whole message chunks with no
// marker, so each notice gets its own paragraph; state.notice is true while the last text was a notice.
function apply(update, draft, state = {}) {
  if (!isRecord(update)) return;
  const kind = update.sessionUpdate;
  if (kind === 'agent_message_chunk' && update.content?.type === 'text') {
    const text = update.content.text, notice = /^Info: /.test(text), gap = draft.last('text')?.text && (notice || state.notice) ? '\n\n' : '';
    draft.write('text', gap + text);
    state.notice = notice;
  }
  else if (kind === 'agent_thought_chunk' && update.content?.type === 'text') draft.write('thinking', update.content.text);
  else if (kind === 'usage_update' && update.used > 0) draft.usage = { used: update.used, window: update.size || null };
  else if (kind === 'tool_call' || kind === 'tool_call_update') {
    const id = update.toolCallId, starts = kind === 'tool_call';
    if (!validCallId(id) || (!starts && id === undefined)) return;
    const done = update.status === 'completed' || update.status === 'failed';
    // toolCalls holds the fields of a call that still runs; cards maps a toolCallId to its latest draft part.
    state.toolCalls ||= new Map();
    state.cards ||= new Map();
    let card = state.cards.get(id);
    const { sessionUpdate: _su, ...fields } = update;
    if (starts) {
      const asked = card?.open && card.askedOnly;
      if (!asked) {
        card = newCard(state, draft, id, card);
        if (!card) return;
      }
      card.askedOnly = false;
      draft.tool({ id: card.partId, name: toolName(update), input: update.rawInput ?? update.title });
      if (asked) {
        const part = draft.toolPart(card.partId);
        part.name = toolName(update);
      }
      if (id !== undefined) {
        state.cards.set(id, card);
        state.toolCalls.set(id, fields);
      }
    } else {
      if (card && !card.open) return;
      if (!card) {
        if (draft.toolPart(id)) return;
        card = newCard(state, draft, id);
        if (!card) return;
        state.cards.set(id, card);
      }
      state.toolCalls.set(id, mergeToolCall(state.toolCalls.get(id), fields));
      if (update.rawInput !== undefined && draft.toolPart(card.partId)) {
        draft.tool({ id: card.partId, input: update.rawInput });
      }
    }
    if (done) {
      state.toolCalls.delete(id);
      card.open = false;
      state.callCount--;
      state.partIds.delete(card.partId);
      if (id !== undefined) {
        state.completed ||= new Set();
        state.completed.add(id);
        if (state.completed.size > MAX_CALLS) {
          const oldest = state.completed.values().next().value;
          state.completed.delete(oldest);
          state.cards.delete(oldest);
        }
      }
      if (draft.toolPart(card.partId)?.status === 'denied') return;
      draft.toolResult(card.partId, { output: contentText(update.content) || asText(update.rawOutput), isError: update.status === 'failed' });
    }
  }
}

const MAX_TEXT = 8000;
const MAX_ARGS = 200000;
const MAX_PATH = 500;
const MAX_LOCATIONS = 40;
const MAX_DIFFS = 10;
const MAX_DIFF_BYTES = 16000;
const MAX_DIFF_INPUT = 64000;
const MAX_DIFF_LINES = 400;
const MAX_DIFF_MS = 50;
const MAX_DIFF_CELLS = 250000;
const KNOWN_OPTION_KINDS = new Set(['allow_once', 'allow_always', 'reject_once', 'reject_always']);
const KNOWN_TOOL_CALL_KEYS = new Set(['toolCallId', 'title', 'kind', 'status', 'rawInput', 'content', 'locations']);
const READ_TARGET_KINDS = new Set(['read', 'search', 'think', 'fetch']);
const NEW_CONTENT_KEYS = ['newText', 'new_string', 'content', 'patch', 'diff', 'text', 'replacement', 'edits', 'changes'];
const BINARY_NOTE = 'Binary file, content not shown';
const NOT_TEXT_NOTE = 'The old or new content is not text, so it cannot be shown.';

function clipText(value, max = MAX_TEXT) {
  if (typeof value !== 'string' || value.length <= max) return { text: value, cut: false };
  return { text: `${value.slice(0, max)}\n… (${value.length - max} more characters not shown)`, cut: true };
}

function isBinaryText(value) {
  return typeof value === 'string' && value.includes('\u0000');
}

// Detects binary text, blob resources, or media blocks at any nesting depth.
function hasBinaryDeep(value, seen = new WeakSet()) {
  if (typeof value === 'string') return value.includes('\u0000');
  if (!value || typeof value !== 'object') return false;
  if (Buffer.isBuffer(value) || ArrayBuffer.isView(value) || value instanceof ArrayBuffer) return true;
  if (seen.has(value)) return false;
  seen.add(value);
  if (Array.isArray(value)) return value.some(item => hasBinaryDeep(item, seen));
  if ('blob' in value && value.blob != null) return true;
  if (value.type === 'image' || value.type === 'audio') return true;
  if (typeof value.mimeType === 'string' && !/^text\/|json|xml|javascript|typescript/i.test(value.mimeType) && ('data' in value || 'blob' in value)) return true;
  return Object.values(value).some(v => hasBinaryDeep(v, seen));
}

function lineEndingStats(text) {
  if (typeof text !== 'string') return null;
  const crlf = (text.match(/\r\n/g) || []).length;
  const noCrlf = text.replace(/\r\n/g, '');
  const lf = (noCrlf.match(/\n/g) || []).length;
  const cr = (noCrlf.match(/\r/g) || []).length;
  const trailingNewline = text.length > 0 && /\r?\n$/.test(text);
  return { crlf, lf, cr, trailingNewline };
}

function lineEndingSeq(text) {
  return [...String(text).matchAll(/\r\n|\n|\r/g)].map(m => m[0]);
}

function lineEndingNotes(oldText, newText) {
  const o = lineEndingStats(oldText);
  const n = lineEndingStats(newText);
  if (!o || !n) return [];
  const notes = [];
  if (o.crlf !== n.crlf || o.lf !== n.lf || o.cr !== n.cr) {
    if (o.crlf === 0 && o.lf > 0 && n.crlf > 0 && n.lf === 0) {
      notes.push(`Line endings change: LF to CRLF in ${n.crlf} ${n.crlf === 1 ? 'line' : 'lines'}`);
    } else if (o.lf === 0 && o.crlf > 0 && n.lf > 0 && n.crlf === 0) {
      notes.push(`Line endings change: CRLF to LF in ${n.lf} ${n.lf === 1 ? 'line' : 'lines'}`);
    } else {
      const parts = [];
      if (o.crlf !== n.crlf) parts.push(`CRLF ${o.crlf}→${n.crlf}`);
      if (o.lf !== n.lf) parts.push(`LF ${o.lf}→${n.lf}`);
      if (o.cr !== n.cr) parts.push(`CR ${o.cr}→${n.cr}`);
      notes.push(`Line endings change: ${parts.join(', ')}`);
    }
  } else {
    const os = lineEndingSeq(oldText);
    const ns = lineEndingSeq(newText);
    if (os.length === ns.length && os.some((e, i) => e !== ns[i])) {
      notes.push('Line endings change (mixed)');
    }
  }
  if (o.trailingNewline !== n.trailingNewline) {
    notes.push(n.trailingNewline ? 'Newline added at end of file' : 'No newline at end of file');
  }
  return notes;
}

function splitLines(text) {
  if (!text) return [];
  const lines = String(text).split(/\r?\n/);
  if (lines.length && lines[lines.length - 1] === '') lines.pop();
  return lines;
}

// Computes unified diff hunks with context lines and 1-based line numbers under strict time and size bounds.
function diffHunks(oldText, newText, { context = 3, maxBytes = MAX_DIFF_BYTES, maxLines = MAX_DIFF_LINES, maxMs = MAX_DIFF_MS, maxCells = MAX_DIFF_CELLS, now = () => performance.now() } = {}) {
  const started = now();
  const tooSlow = () => now() - started >= maxMs;
  const timedOut = { hunks: [], complete: false, note: 'Diff calculation exceeded the time limit.' };
  if ((oldText?.length || 0) + (newText?.length || 0) > MAX_DIFF_INPUT) {
    return { hunks: [], complete: false, note: 'The change is too large to show completely.' };
  }
  if (isBinaryText(oldText) || isBinaryText(newText)) {
    return { hunks: [], complete: false, note: BINARY_NOTE };
  }
  if (oldText === newText) return tooSlow() ? timedOut : { hunks: [], complete: true, note: null };
  const metaNotes = lineEndingNotes(oldText, newText);
  const metaNote = metaNotes.length ? metaNotes.join('; ') : null;
  const a = oldText === undefined ? [] : splitLines(oldText);
  const b = newText === undefined ? [] : splitLines(newText);
  if (tooSlow()) return timedOut;
  let prefix = 0;
  while (prefix < a.length && prefix < b.length && a[prefix] === b[prefix]) prefix++;
  let suffix = 0;
  while (suffix < a.length - prefix && suffix < b.length - prefix && a[a.length - 1 - suffix] === b[b.length - 1 - suffix]) suffix++;
  const aMid = a.slice(prefix, a.length - suffix);
  const bMid = b.slice(prefix, b.length - suffix);
  if (tooSlow()) return timedOut;
  if (!aMid.length && !bMid.length) {
    if (metaNote) return { hunks: [`\\ ${metaNote}`], complete: true, note: metaNote };
    return { hunks: [], complete: true, note: null };
  }

  // Build ops within the changed middle region.
  const ops = [];
  if (aMid.length * bMid.length <= maxCells) {
    const m = aMid.length, n = bMid.length;
    const width = n + 1;
    const dp = new Int32Array((m + 1) * width);
    for (let i = m - 1; i >= 0; i--) {
      if ((i & 31) === 0 && tooSlow()) return timedOut;
      const row = i * width;
      const next = (i + 1) * width;
      for (let j = n - 1; j >= 0; j--) {
        dp[row + j] = aMid[i] === bMid[j] ? dp[next + j + 1] + 1 : Math.max(dp[next + j], dp[row + j + 1]);
      }
    }
    let i = 0, j = 0;
    while (i < m && j < n) {
      if (aMid[i] === bMid[j]) { ops.push({ type: ' ', line: aMid[i], oa: prefix + i, nb: prefix + j }); i++; j++; }
      else if (dp[(i + 1) * width + j] >= dp[i * width + j + 1]) { ops.push({ type: '-', line: aMid[i], oa: prefix + i, nb: prefix + j }); i++; }
      else { ops.push({ type: '+', line: bMid[j], oa: prefix + i, nb: prefix + j }); j++; }
    }
    while (i < m) { ops.push({ type: '-', line: aMid[i], oa: prefix + i, nb: prefix + j }); i++; }
    while (j < n) { ops.push({ type: '+', line: bMid[j], oa: prefix + i, nb: prefix + j }); j++; }
  } else {
    // Fallback when middle edit is too large for full LCS: show removed and added middle lines directly (bounded below).
    for (let i = 0; i < aMid.length && ops.length < maxLines + 1; i++) ops.push({ type: '-', line: aMid[i], oa: prefix + i, nb: prefix });
    for (let j = 0; j < bMid.length && ops.length < maxLines + 1; j++) ops.push({ type: '+', line: bMid[j], oa: prefix + aMid.length, nb: prefix + j });
    if (aMid.length + bMid.length > maxLines) {
      const hunks = [`@@ -${prefix + 1},${aMid.length} +${prefix + 1},${bMid.length} @@`];
      let bytes = Buffer.byteLength(hunks[0], 'utf8');
      for (const op of ops) {
        const entry = op.type + op.line;
        const size = Buffer.byteLength(entry, 'utf8') + 1;
        if (hunks.length >= maxLines || bytes + size > maxBytes) break;
        hunks.push(entry);
        bytes += size;
      }
      return tooSlow() ? timedOut : { hunks, complete: false, note: 'The change is too large to show completely.' };
    }
  }

  if (tooSlow()) return timedOut;

  // Group changed indices into unified hunks with context lines.
  const changed = [];
  for (let k = 0; k < ops.length; k++) if (ops[k].type !== ' ') changed.push(k);
  const ranges = [];
  for (const idx of changed) {
    const start = Math.max(0, idx - context);
    const end = Math.min(ops.length - 1, idx + context);
    if (ranges.length && start <= ranges[ranges.length - 1][1] + 1) ranges[ranges.length - 1][1] = end;
    else ranges.push([start, end]);
  }

  const hunks = [];
  let bytes = 0;
  let complete = true;
  let note = null;
  const pushLine = line => {
    const size = Buffer.byteLength(line, 'utf8') + 1;
    if (hunks.length >= maxLines || bytes + size > maxBytes) {
      complete = false;
      note = 'The change is too large to show completely.';
      return false;
    }
    hunks.push(line);
    bytes += size;
    return true;
  };

  for (const [rStart, rEnd] of ranges) {
    if (tooSlow()) return timedOut;
    // Include outer file context before/after the middle region when adjacent.
    const preStart = rStart === 0 ? Math.max(0, prefix - context) : prefix + rStart;
    const preCount = rStart === 0 ? prefix - preStart : 0;
    const postEnd = rEnd === ops.length - 1 ? Math.min(a.length, a.length - suffix + context) : a.length - suffix;
    const postCount = rEnd === ops.length - 1 ? Math.max(0, postEnd - (a.length - suffix)) : 0;

    let oldCount = preCount + postCount;
    let newCount = preCount + postCount;
    for (let k = rStart; k <= rEnd; k++) {
      if (ops[k].type !== '+') oldCount++;
      if (ops[k].type !== '-') newCount++;
    }
    const oldStart = oldCount === 0 ? 0 : (rStart === 0 ? preStart + 1 : ops[rStart].oa + 1);
    const newStart = newCount === 0 ? 0 : (rStart === 0 ? preStart + 1 : ops[rStart].nb + 1);
    if (!pushLine(`@@ -${oldStart},${oldCount} +${newStart},${newCount} @@`)) break;
    if (rStart === 0) {
      for (let p = preStart; p < prefix; p++) if (!pushLine(' ' + a[p])) break;
      if (!complete) break;
    }
    for (let k = rStart; k <= rEnd; k++) if (!pushLine(ops[k].type + ops[k].line)) break;
    if (!complete) break;
    if (rEnd === ops.length - 1) {
      const tailStart = a.length - suffix;
      for (let p = 0; p < postCount; p++) if (!pushLine(' ' + a[tailStart + p])) break;
      if (!complete) break;
    }
  }
  if (metaNote && complete) pushLine(`\\ ${metaNote}`);
  return tooSlow() ? timedOut : { hunks, complete, note: note || metaNote };
}

function boundPath(value) {
  return clipText(String(value ?? ''), MAX_PATH);
}

const nonEmptyText = value => typeof value === 'string' && !!value.trim();
const textList = value => Array.isArray(value) && value.every(item => typeof item === 'string') && value.some(nonEmptyText);

function hasCommand(input) {
  if (nonEmptyText(input)) return true;
  return isRecord(input) && ['command', 'cmd'].some(key => nonEmptyText(input[key]) || textList(input[key]));
}

function hasNewContent(raw) {
  if (!isRecord(raw)) return false;
  const hasContentField = entry => isRecord(entry) && NEW_CONTENT_KEYS.some(field => nonEmptyText(entry[field]));
  for (const key of NEW_CONTENT_KEYS) {
    const v = raw[key];
    if (typeof v === 'string' && v.length > 0) return true;
    if (Array.isArray(v) && v.length > 0 && v.every(entry => nonEmptyText(entry) || hasContentField(entry))) return true;
    if (hasContentField(v)) return true;
  }
  return false;
}

function isMeaningfulInput(value, title) {
  if (value === undefined || value === null || value === '') return false;
  if (typeof value === 'string') {
    const trimmed = value.trim();
    return !!trimmed && !(typeof title === 'string' && trimmed === title.trim());
  }
  if (Array.isArray(value)) return value.length > 0;
  return true;
}

function hasNonEmptyString(obj, keys) {
  if (!obj || typeof obj !== 'object' || Array.isArray(obj)) return false;
  return keys.some(k => nonEmptyText(obj[k]));
}

function hasPathArg(raw) {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return false;
  if (hasNonEmptyString(raw, ['path', 'file_path', 'file', 'filePath', 'target'])) return true;
  return textList(raw.paths);
}

function hasMovePaths(raw, locations) {
  const hasFrom = raw && typeof raw === 'object' && !Array.isArray(raw) && hasNonEmptyString(raw, ['from', 'oldPath', 'old_path', 'source', 'src', 'path', 'file_path', 'file']);
  const hasTo = raw && typeof raw === 'object' && !Array.isArray(raw) && hasNonEmptyString(raw, ['to', 'newPath', 'new_path', 'destination', 'dest', 'dst', 'target']);
  if (hasFrom && hasTo) return true;
  return Array.isArray(locations) && locations.length >= 2;
}

function hasTarget(raw, locations) {
  if (Array.isArray(locations) && locations.some(l => typeof l?.path === 'string' && l.path.trim().length > 0)) return true;
  if (typeof raw === 'string') return raw.trim().length > 0;
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return false;
  if (hasPathArg(raw)) return true;
  return hasNonEmptyString(raw, ['query', 'pattern', 'search', 'url', 'uri', 'topic', 'prompt', 'thought', 'question']);
}

function hasOnlyKeys(obj, allowed) {
  return Object.entries(obj).every(([k, v]) => v === undefined || allowed.has(k));
}

const DIFF_KEYS = new Set(['type', 'path', 'oldText', 'newText']);
const CONTENT_WRAPPER_KEYS = new Set(['type', 'content']);
const TEXT_BLOCK_KEYS = new Set(['type', 'text']);
const LOCATION_KEYS = new Set(['path', 'line']);

// Single completeness rule:
// detail is true iff (a) every received part (title excluded) is forwarded losslessly,
// AND (b) what is forwarded states an action for the call's kind. Default is false.
function buildInput(toolCall = {}, shownRawInput, diffOptions = {}) {
  const raw = toolCall.rawInput !== undefined ? toolCall.rawInput : shownRawInput;
  const kind = toolCall.kind;

  const notes = [];
  const detailNotes = [];
  let lossless = true;
  const fail = (note, detailNote = note) => {
    lossless = false;
    if (note) notes.push(note);
    if (detailNote) detailNotes.push(detailNote);
  };

  // Unknown top-level fields on the tool call cannot be shown losslessly.
  for (const [k, v] of Object.entries(toolCall)) {
    if (v !== undefined && !KNOWN_TOOL_CALL_KEYS.has(k)) {
      fail('unknown field', `Tool call contained unshown field "${k}".`);
    }
  }

  if (kind !== undefined && kind !== null && typeof kind !== 'string') fail('unknown kind', 'The tool kind was not text.');

  // Binary anywhere in the tool call forces detail: false.
  if (hasBinaryDeep(raw) || hasBinaryDeep(toolCall.content) || hasBinaryDeep(toolCall.locations)) {
    fail('binary file', BINARY_NOTE);
  }

  // 1. Locations (forwarded whole or losslessly rejected).
  let locations;
  if (toolCall.locations !== undefined && toolCall.locations !== null) {
    if (!Array.isArray(toolCall.locations)) {
      fail('locations invalid', 'Unrecognized locations format.');
    } else if (toolCall.locations.length) {
      locations = toolCall.locations.slice(0, MAX_LOCATIONS).map(l => {
        if (!l || typeof l !== 'object' || !nonEmptyText(l.path)) {
          fail('location invalid', 'A file location was missing its path.');
          return { path: '' };
        }
        if (!hasOnlyKeys(l, LOCATION_KEYS)) {
          fail('unknown location field', 'A file location contained unshown fields.');
        }
        if (l.line !== undefined && l.line !== null && !Number.isFinite(l.line)) fail('location line invalid', 'A file location line was not a number.');
        const p = boundPath(l.path);
        if (p.cut) fail('path truncated', 'A file path was too long to show completely.');
        return { path: p.text, ...(Number.isFinite(l.line) ? { line: l.line } : {}) };
      });
      if (toolCall.locations.length > MAX_LOCATIONS) {
        fail(`${toolCall.locations.length - MAX_LOCATIONS} more locations not shown`, 'Not all file locations could be shown.');
      }
    }
  }

  // 2. Content blocks: every block is classified as diff, text, or unknown/dropped.
  let diffs;
  let hasCompleteDiff = false;
  const textLines = [];
  if (toolCall.content !== undefined && toolCall.content !== null) {
    if (!Array.isArray(toolCall.content)) {
      fail('content invalid', 'Unrecognized content format.');
    } else {
      const diffBlocks = [];
      for (const block of toolCall.content) {
        if (!block || typeof block !== 'object') {
          fail('unknown block', 'A tool call content block could not be shown.');
          continue;
        }
        if (block.type === 'diff') {
          if (!hasOnlyKeys(block, DIFF_KEYS)) fail('unknown diff field', 'A diff block contained unshown fields.');
          diffBlocks.push(block);
        } else if (block.type === 'content' && block.content?.type === 'text' && typeof block.content.text === 'string') {
          if (!hasOnlyKeys(block, CONTENT_WRAPPER_KEYS) || !hasOnlyKeys(block.content, TEXT_BLOCK_KEYS)) {
            fail('unknown text block field', 'A text block contained unshown fields.');
          }
          textLines.push(block.content.text);
        } else if (block.type === 'text' && typeof block.text === 'string') {
          if (!hasOnlyKeys(block, TEXT_BLOCK_KEYS)) {
            fail('unknown text block field', 'A text block contained unshown fields.');
          }
          textLines.push(block.text);
        } else {
          if (hasBinaryDeep(block)) fail('binary file', BINARY_NOTE);
          else fail('unknown block', 'A tool call content block could not be shown completely.');
        }
      }
      if (diffBlocks.length) {
        let budget = diffOptions.maxBytes ?? MAX_DIFF_BYTES;
        diffs = diffBlocks.slice(0, MAX_DIFFS).map(d => {
          if (d.path !== undefined && d.path !== null && typeof d.path !== 'string') fail('diff path invalid', 'A diff file path was not text.');
        const p = boundPath(textOf(d.path));
          if (p.cut) fail('diff path truncated', 'A diff file path was too long to show completely.');
          // ACP allows no oldText (a new file); newText is required.
          const notText = (d.oldText !== undefined && d.oldText !== null && typeof d.oldText !== 'string') || typeof d.newText !== 'string';
          const res = notText ? { hunks: [], complete: false, note: NOT_TEXT_NOTE }
            : diffHunks(d.oldText, d.newText, { ...diffOptions, maxBytes: Math.max(0, budget) });
          const used = res.hunks.reduce((sum, line) => sum + Buffer.byteLength(line, 'utf8') + 1, 0);
          budget = Math.max(0, budget - used);
          if (!res.complete) {
            fail(res.note === BINARY_NOTE ? 'binary file' : notText ? 'change not shown' : 'diff truncated', res.note || 'The change could not be shown completely.');
          } else if (res.hunks.length > 0) {
            hasCompleteDiff = true;
          }
          return { path: p.text, hunks: res.hunks, complete: res.complete, ...(res.note ? { note: res.note } : {}) };
        });
        if (diffBlocks.length > MAX_DIFFS) {
          fail(`${diffBlocks.length - MAX_DIFFS} more diffs not shown`, 'Not all file diffs could be shown.');
        }
      }
    }
  }

  // Text blocks are always forwarded in contentText.
  let contentText;
  if (textLines.length) {
    const joined = textLines.join('\n');
    if (isBinaryText(joined)) fail('binary file', BINARY_NOTE);
    const clipped = clipText(joined, MAX_TEXT);
    contentText = `Text from agent:\n${clipped.text}`;
    if (clipped.cut) fail('agent text truncated', 'Agent text was too large to show completely.');
  }

  // 3. rawInput: forwarded whole up to MAX_ARGS characters. The card hides long content behind Review.
  let input;
  const hasRaw = isMeaningfulInput(raw, toolCall.title);
  if (!hasRaw && raw != null && raw !== toolCall.title) {
    fail(null, 'The arguments could not be shown completely.');
  }
  if (hasRaw) {
    if (typeof raw === 'string' && isBinaryText(raw)) {
      fail('binary file', BINARY_NOTE);
    } else {
      let serialized;
      try { serialized = typeof raw === 'string' ? raw : JSON.stringify(raw); } catch { /* reported below */ }
      if (serialized === undefined) {
        fail('arguments unserializable', 'The arguments could not be shown completely.');
      } else if (serialized.length > MAX_ARGS) {
        input = clipText(serialized, MAX_ARGS).text;
        fail('arguments truncated', 'The arguments were too large to show completely.');
      } else {
        input = raw;
      }
    }
  }

  // (b) What is forwarded states an action for this kind. Default false.
  let statesAction = false;
  if (kind === 'edit') {
    statesAction = hasCompleteDiff || hasNewContent(input);
  } else if (kind === 'delete') {
    statesAction = hasPathArg(input) || !!locations?.length || !!diffs?.some(d => nonEmptyText(d.path));
  } else if (kind === 'move') {
    statesAction = hasMovePaths(input, locations);
  } else if (kind === 'execute') {
    statesAction = hasCommand(input);
  } else if (READ_TARGET_KINDS.has(kind)) {
    statesAction = hasTarget(input, locations);
  } else {
    // Missing or unknown kind: only a command or a complete diff states an action.
    statesAction = hasCommand(input) || hasCompleteDiff;
  }

  const truncated = notes.length ? `… (${[...new Set(notes)].join('; ')})` : undefined;
  const hasDetail = lossless && statesAction;
  if (!hasDetail && !detailNotes.length) {
    if (kind === 'execute') detailNotes.push('No command was provided in the arguments.');
    else if (kind === 'edit') detailNotes.push('No complete diff or new content was provided.');
    else if (kind === 'delete') detailNotes.push('No file path was provided.');
    else if (kind === 'move') detailNotes.push('Both source and destination paths are required.');
    else if (READ_TARGET_KINDS.has(kind)) detailNotes.push('No target path, query, or URL was provided.');
    else detailNotes.push('No command or complete diff was provided.');
  }
  const detailNote = !hasDetail ? [...new Set(detailNotes)].join(' ') : undefined;
  return {
    input,
    ...(locations ? { locations } : {}),
    ...(diffs ? { diffs } : {}),
    ...(contentText ? { contentText } : {}),
    ...(truncated ? { truncated } : {}),
    hasDetail,
    ...(detailNote ? { detailNote } : {})
  };
}

// Reject missing, empty, repeated optionIds, or repeated known option kinds so deny can never select allow.
function inspectOptions(options = []) {
  const list = Array.isArray(options) ? options : [];
  const seenIds = new Set();
  const byKind = new Map();
  for (const o of list) {
    if (!o || typeof o.optionId !== 'string' || !o.optionId) {
      return { ambiguous: true, note: 'Permission options are invalid (missing option id).', list, byKind };
    }
    if (seenIds.has(o.optionId)) {
      return { ambiguous: true, note: 'Permission options are ambiguous (repeated option id).', list, byKind };
    }
    seenIds.add(o.optionId);
    if (o.kind) {
      if (!byKind.has(o.kind)) byKind.set(o.kind, []);
      byKind.get(o.kind).push(o);
    }
  }
  for (const kind of KNOWN_OPTION_KINDS) {
    if ((byKind.get(kind)?.length || 0) > 1) {
      return { ambiguous: true, note: `Permission options are ambiguous (multiple ${kind} options).`, list, byKind };
    }
  }
  return { ambiguous: false, note: null, list, byKind };
}

// Which Orchestaff permission choices this request really supports. Ambiguous options or missing allow_once -> deny only.
function permissionChoices(options = []) {
  const info = inspectOptions(options);
  if (info.ambiguous || !info.byKind.has('allow_once')) return ['deny'];
  return ['allow', 'always', 'deny'];
}

// Chosen ACP outcome. Ambiguous options always cancel.
// User 'allow' / 'deny' use only once-options. Automatic answers (Full access or pre-granted allowedTools)
// keep the earlier allow_always fallback when allow_once is missing.
function choose(options = [], answer, { automatic = false } = {}) {
  const info = inspectOptions(options);
  if (info.ambiguous) return { outcome: 'cancelled' };
  let option = null;
  if (answer === 'deny') option = info.byKind.get('reject_once')?.[0] || null;
  else if (answer === 'allow' || answer === 'always') {
    option = info.byKind.get('allow_once')?.[0] || (automatic ? info.byKind.get('allow_always')?.[0] : null) || null;
  }
  return option ? { outcome: 'selected', optionId: option.optionId } : { outcome: 'cancelled' };
}

// The CLI default model is "auto", and auto rejects --reasoning-effort. Effort applies only to a named model.
const effortArgs = (model, effort) => effort && model && model !== 'auto' ? ['--reasoning-effort', effort] : [];

// args, name, setup(request, session, sessionId), and answer are for other ACP agents; the defaults are Copilot's.
// answer: 'allow' or 'deny' for every permission request when there is no approve (a mode without "Ask first").
// Orchestaff connectors for an ACP agent (session/new and session/load). stdio is in every ACP agent; HTTP only when the agent
// declares mcpCapabilities.http. The values go through stdin.
function acpMcp(servers = [], capabilities = {}) {
  const pairs = obj => Object.entries(obj || {}).map(([name, value]) => ({ name, value: String(value) }));
  return servers.flatMap(s => (s.transport === 'stdio' ? [{ name: s.name, command: s.command, args: s.args || [], env: pairs(s.env) }]
    : !s.oauth && capabilities.mcpCapabilities?.http ? [{ type: 'http', name: s.name, url: s.url, headers: pairs(s.headers) }] : []));
}

// Requests and answers on an agent's stdio. onRequest gets the agent's own requests, onUpdate its session updates.
// detail() can explain why the process ended.
function connect(child, { name, onRequest, onUpdate, detail = () => '' } = {}) {
  const calls = new Map(); // request id -> { resolve, reject }
  let nextId = 1, ended = null, pending = '';
  const write = message => { if (child.stdin.writable) child.stdin.write(JSON.stringify({ jsonrpc: '2.0', ...message }) + '\n'); };
  const request = (method, params) => new Promise((resolve, reject) => {
    if (ended) { reject(ended); return; }
    const id = nextId++; calls.set(id, { resolve, reject }); write({ id, method, params });
  });
  const fail = error => { ended ||= error; for (const call of calls.values()) call.reject(ended); calls.clear(); };
  const handle = line => {
    if (!line.trim()) return;
    let message;
    try { message = JSON.parse(line); } catch { return; }
    if (!isRecord(message)) return;
    if (message.method && message.id !== undefined) onRequest?.(message);
    else if (message.method === 'session/update') onUpdate?.(message.params?.update);
    else if (calls.has(message.id)) {
      const call = calls.get(message.id);
      calls.delete(message.id);
      if (message.error) call.reject(Object.assign(new Error(message.error.message || `${name} ACP error.`), { code: message.error.code }));
      else call.resolve(message.result);
    }
  };
  child.stdin.on('error', () => {});
  child.on('error', fail);
  child.on('close', code => fail(new Error(detail() || `${name} exited with code ${code}.`)));
  child.stdout.setEncoding('utf8');
  child.stdout.on('data', chunk => {
    const lines = (pending + chunk).split('\n');
    pending = lines.pop();
    lines.forEach(handle);
  });
  return { write, request, fail };
}

// Starts or loads a session. Some agents (Grok Build) want an "authenticate" call that names their saved sign-in.
// An agent that cannot load a session starts a new one, and fresh is true.
async function open(request, { cwd, resume, mcp = () => [], onLoading = () => {} }) {
  const init = await request('initialize', { protocolVersion: 1, clientCapabilities: { fs: { readTextFile: false, writeTextFile: false }, terminal: false }, clientInfo: { name: 'orin', title: 'Orchestaff', version: '1' } });
  if (init?.authMethods?.some(m => m.id === 'cached_token')) await request('authenticate', { methodId: 'cached_token', _meta: { headless: true } });
  const mcpServers = mcp(init?.agentCapabilities || {});
  if (resume && init?.agentCapabilities?.loadSession) {
    onLoading(true);
    const session = await request('session/load', { sessionId: resume, cwd, mcpServers });
    onLoading(false);
    return { init, session, sessionId: resume, fresh: false };
  }
  const session = await request('session/new', { cwd, mcpServers });
  return { init, session, sessionId: session.sessionId, fresh: !!resume };
}

// freshInput: the prompt with the whole conversation, for an agent that could not load the earlier session.
function run({ executable, env, cwd, input, freshInput = input, images = [], imageFallback, resume, model, effort, draft, signal, onSession, approve, answer, name = 'GitHub Copilot', args, setup = copilotSetup, mcp = () => [], trusted = () => false }) {
  args ||= ['--acp', '--disable-client-telemetry', ...(model ? ['--model', model] : []), ...effortArgs(model, effort)];
  const child = spawn(executable, args, { cwd, env, stdio: ['pipe', 'pipe', 'pipe'] });
  const asking = new Map(); // agent request id -> cancel
  let sessionId = null, loading = false, failure = null, stderr = '';
  const state = {};

  // A permission request waits for the user; anything else gets an error so the turn does not hang.
  const serve = message => {
    if (message.method !== 'session/request_permission' || !(approve || answer)) { write({ id: message.id, error: { code: -32601, message: `Orchestaff does not handle ${message.method}.` } }); return; }
    const { toolCall, options = [] } = message.params || {};
    const deny = () => write({ id: message.id, result: { outcome: choose(options, 'deny') } });
    if (!isRecord(toolCall) || !validCallId(toolCall.toolCallId)) return deny();
    const id = toolCall.toolCallId;
    state.cards ||= new Map();
    let card = state.cards.get(id);
    if (card?.pending) return deny();
    if (!card?.open) {
      card = newCard(state, draft, id);
      if (!card) return deny();
      card.askedOnly = true;
      if (id !== undefined) state.cards.set(id, card);
    }
    const entry = state.toolCalls?.get(id);
    const mergedCall = mergeToolCall(entry, toolCall);
    const tool = toolName(mergedCall);
    const certain = nameIsCertain(entry, toolCall);
    const callId = card.partId;
    const built = buildInput(mergedCall);
    const optInfo = inspectOptions(options);
    const choices = permissionChoices(options).filter(c => certain || c !== 'always');
    const detailNote = [built.detailNote, optInfo.ambiguous ? optInfo.note : null].filter(Boolean).join(' ') || undefined;
    const hasDetail = built.hasDetail && !optInfo.ambiguous;
    // Large data stays out of the draft and the saved thread: diffs never enter it, and arguments enter bounded.
    draft.tool({ id: callId, name: tool, input: built.input ?? toolCall.title });
    draft.setStatus(callId, 'pending');
    // trusted: a tool of a connector the user turned on in Orchestaff, which runs without asking in modes that do not ask.
    const req = approve
      ? approve({
          callId,
          name: tool,
          tool,
          input: built.input,
          ...(built.locations ? { locations: built.locations } : {}),
          ...(built.diffs ? { diffs: built.diffs } : {}),
          ...(built.contentText ? { contentText: built.contentText } : {}),
          ...(built.truncated ? { truncated: built.truncated } : {}),
          description: toolCall.title,
          choices,
          ...(certain ? {} : { grant: false }),
          hasDetail,
          ...(detailNote ? { detailNote } : {})
        })
      : { decision: Promise.resolve(certain && trusted(tool, toolCall) ? 'allow' : answer), auto: true, cancel() {} };
    const { decision, cancel, auto = false } = req;
    card.pending = true;
    asking.set(message.id, cancel);
    decision.then(choice => {
      card.pending = false;
      asking.delete(message.id);
      const outcome = choose(options, choice, { automatic: auto });
      draft.setStatus(callId, choice === 'deny' || outcome.outcome === 'cancelled' ? 'denied' : 'running');
      write({ id: message.id, result: { outcome } });
    });
  };
  // session/load replays the earlier turns as updates; the thread already shows them.
  const { write, request } = connect(child, { name, detail: () => stderr.trim(), onRequest: message => serve(message), onUpdate: update => { if (!loading) apply(update, draft, state); } });
  child.stderr.setEncoding('utf8');
  child.stderr.on('data', chunk => { stderr = (stderr + chunk).slice(-16000); });
  const exited = new Promise(resolve => {
    child.on('error', error => { failure ||= error; resolve(); });
    child.on('close', resolve);
  });
  // Stop cancels the turn and every open permission request, then ends the process.
  const stop = () => {
    if (sessionId) write({ method: 'session/cancel', params: { sessionId } });
    for (const cancel of asking.values()) cancel();
    child.kill('SIGTERM');
  };
  signal.addEventListener('abort', stop, { once: true });

  const turn = (async () => {
    const { init, session, fresh, ...opened } = await open(request, { cwd, resume, mcp, onLoading: on => { loading = on; } });
    sessionId = opened.sessionId;
    onSession(sessionId);
    await setup(request, session, sessionId);
    const vision = init?.agentCapabilities?.promptCapabilities?.image === true;
    const prompt = vision ? images.map(({ mediaType, data }) => ({ type: 'image', mimeType: mediaType, data })) : [];
    const text = fresh ? freshInput : input;
    prompt.push({ type: 'text', text: !vision && imageFallback ? imageFallback + '\n\n' + text : text });
    return request('session/prompt', { sessionId, prompt });
  })();

  return turn.then(() => null, error => error).then(async error => {
    signal.removeEventListener('abort', stop);
    state.toolCalls?.clear();
    state.cards?.clear();
    state.partIds?.clear();
    state.completed?.clear();
    child.kill('SIGTERM');
    await exited;
    if (signal.aborted) return { stopped: true };
    if (error || failure) throw error || failure;
    return {};
  });
}

// A saved Copilot setting can turn allow_all on; Ask first needs it off.
async function copilotSetup(request, session, sessionId) {
  if (session?.configOptions?.some(o => o.id === 'allow_all' && o.currentValue === 'on')) await request('session/set_config_option', { sessionId, configId: 'allow_all', value: 'off' });
}

module.exports = { connect, open, acpMcp, effortArgs, apply, choose, permissionChoices, inspectOptions, diffHunks, buildInput, run };
