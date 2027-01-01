// Pure helpers for displaying approval and question requests safely and consistently
// in both the conversation cards and the Agents Overview inbox.

export const PREVIEW_LINES = 8;
export const PREVIEW_CHARS = 600;
export const MOVE_GUARD_MS = 500;
export const REVIEW_COOL_MS = 700;
export const MIN_LINGER_MS = 1500;
export const ASSIST_PRESS_MS = 700;

// Characters that can spoof, reorder, hide, or silently alter text shown to a reviewer.
// Real newlines (\n) and tabs (\t) stay readable; CRLF (\r\n) normalizes to \n while lone \r is revealed.
const INVISIBLE_RE = /[\p{Cc}\p{Cf}\p{Zl}\p{Zp}\u00AD\u034F\u115F\u1160\u17B4\u17B5\u180E\u202F\u205F\u3000\u3164\uFFA0\uFE00-\uFE0F\u{E0100}-\u{E01EF}]/gu;

export function formatCodePoint(cp) {
  return `‹U+${cp.toString(16).toUpperCase().padStart(4, '0')}›`;
}

export function sanitizeText(raw) {
  const input = typeof raw === 'string' ? raw : raw == null ? '' : String(raw);
  const normalized = input.replace(/\r\n/g, '\n');
  const codes = new Map();
  let hiddenCount = 0;

  const text = normalized.replace(INVISIBLE_RE, ch => {
    if (ch === '\n' || ch === '\t') return ch;
    const cp = ch.codePointAt(0);
    const marker = formatCodePoint(cp);
    hiddenCount += 1;
    codes.set(marker, (codes.get(marker) || 0) + 1);
    return marker;
  });

  return {
    text,
    hiddenCount,
    hiddenCodes: [...codes.keys()],
    hasHidden: hiddenCount > 0,
    warning: hiddenCount
      ? `Contains ${hiddenCount} hidden or control ${hiddenCount === 1 ? 'character' : 'characters'} (${[...codes.keys()].slice(0, 4).join(', ')}${codes.size > 4 ? '…' : ''}).`
      : ''
  };
}

function sliceCodePoints(text, max) {
  const points = Array.from(text);
  return points.length > max ? points.slice(0, max).join('') : text;
}

export function inspectContent(raw, { previewLines = PREVIEW_LINES, previewChars = PREVIEW_CHARS } = {}) {
  const scanned = sanitizeText(raw);
  const safe = scanned.text;
  const lines = safe.length ? safe.split('\n') : [];
  const lineCount = lines.length;
  const tooManyLines = lineCount > previewLines;
  const tooManyChars = safe.length > previewChars;
  const truncated = tooManyLines || tooManyChars;

  let preview = safe;
  let expandLabel = '';
  if (tooManyLines) {
    preview = lines.slice(0, previewLines).join('\n');
    if (preview.length > previewChars) preview = sliceCodePoints(preview, previewChars);
    expandLabel = `Show all ${lineCount} lines`;
  } else if (tooManyChars) {
    preview = sliceCodePoints(safe, previewChars);
    expandLabel = `Show all ${Array.from(safe).length} characters`;
  }

  return {
    safe,
    preview,
    truncated,
    expandLabel,
    lineCount,
    hiddenCount: scanned.hiddenCount,
    hiddenCodes: scanned.hiddenCodes,
    hasHidden: scanned.hasHidden,
    warning: scanned.warning
  };
}

export function inspectDiffs(diffs, { previewLines = PREVIEW_LINES, previewChars = PREVIEW_CHARS } = {}) {
  if (!Array.isArray(diffs) || !diffs.length) {
    return { items: [], totalLines: 0, truncated: false, expandLabel: '', hasHidden: false, hiddenCount: 0, hiddenCodes: [], warning: '' };
  }
  const codes = new Map();
  let hiddenCount = 0;
  let totalLines = 0;
  let totalChars = 0;
  let hasIncomplete = false;

  const track = scanned => {
    hiddenCount += scanned.hiddenCount;
    for (const c of scanned.hiddenCodes) codes.set(c, (codes.get(c) || 0) + 1);
    return scanned.text;
  };

  const items = diffs.map(d => {
    const pathText = track(sanitizeText(d?.path || ''));
    const noteText = d?.note ? track(sanitizeText(d.note)) : '';
    const hunks = Array.isArray(d?.hunks) ? d.hunks.map(line => track(sanitizeText(line))) : [];
    totalLines += hunks.length;
    totalChars += hunks.reduce((sum, l) => sum + l.length + 1, 0);
    if (d?.complete === false) hasIncomplete = true;
    return { path: pathText, hunks, complete: d?.complete !== false, note: noteText };
  });

  const tooManyLines = totalLines > previewLines;
  const tooManyChars = totalChars > previewChars;
  const truncated = tooManyLines || tooManyChars || hasIncomplete;
  const expandLabel = tooManyLines
    ? `Show full diff (${totalLines} lines)`
    : tooManyChars
      ? `Show full diff (${totalChars} characters)`
      : hasIncomplete
        ? 'Review partial diff'
        : '';

  return {
    items,
    totalLines,
    truncated,
    expandLabel,
    hasIncomplete,
    hasHidden: hiddenCount > 0,
    hiddenCount,
    hiddenCodes: [...codes.keys()],
    warning: hiddenCount
      ? `Contains ${hiddenCount} hidden or control ${hiddenCount === 1 ? 'character' : 'characters'} (${[...codes.keys()].slice(0, 4).join(', ')}${codes.size > 4 ? '…' : ''}).`
      : ''
  };
}

// Collect hidden-character findings across all model/provider metadata strings.
export function scanRequestMetadata(request, owner = null) {
  const strings = [];
  const push = (label, value) => {
    if (typeof value === 'string' && value) strings.push([label, value]);
  };
  push('server', request?.server);
  push('tool', request?.tool);
  push('folder', request?.cwd);
  push('path', request?.blockedPath);
  push('reason', request?.description);
  push('note', request?.detailNote);
  push('truncated', request?.truncated);
  push('text from agent', request?.contentText);
  if (owner) {
    push('title', owner.title);
    push('agent', owner.agent);
    push('workspace', owner.workspace);
  } else if (request?.owner) {
    push('title', request.owner.title);
    push('agent', request.owner.agent);
    push('workspace', request.owner.workspace);
  }
  if (Array.isArray(request?.locations)) {
    for (const loc of request.locations) push('location', loc?.path);
  }
  if (Array.isArray(request?.questions)) {
    for (const q of request.questions) {
      push('question header', q?.header);
      push('question', q?.question);
      if (Array.isArray(q?.options)) {
        for (const o of q.options) {
          push('option', o?.label);
          push('option detail', o?.description);
        }
      }
    }
  }
  const fields = new Set();
  const codes = new Set();
  let hiddenCount = 0;
  for (const [label, value] of strings) {
    const res = sanitizeText(value);
    if (res.hasHidden) {
      hiddenCount += res.hiddenCount;
      fields.add(label);
      for (const code of res.hiddenCodes) codes.add(code);
    }
  }
  return {
    hasHidden: hiddenCount > 0,
    hiddenCount,
    hiddenCodes: [...codes],
    fields: [...fields],
    warning: hiddenCount
      ? `Hidden characters in ${[...fields].join(', ')} (${[...codes].slice(0, 4).join(', ')}${codes.size > 4 ? '…' : ''}).`
      : ''
  };
}

// Render objects as readable key/value lines without escaped \n sequences.
function formatValueLines(value, indent = '') {
  if (typeof value === 'string') {
    const lines = value.replace(/\r\n/g, '\n').split('\n');
    return lines.length > 1 ? `\n${lines.map(l => `${indent}  ${l}`).join('\n')}` : value;
  }
  if (value === null || value === undefined) return String(value);
  if (typeof value !== 'object') return String(value);
  if (Array.isArray(value)) {
    if (!value.length) return '[]';
    return '\n' + value.map(item => `${indent}  - ${formatValueLines(item, indent + '  ').trimStart()}`).join('\n');
  }
  const entries = Object.entries(value);
  if (!entries.length) return '{}';
  return '\n' + entries.map(([k, v]) => `${indent}  ${k}: ${formatValueLines(v, indent + '  ')}`).join('\n');
}

// Extracts display text + content label + model reason from request.input.
// Handles Claude Bash { command, description } cleanly and renders other objects without escaped \n.
export function extractContent(request) {
  const input = request?.input;
  const baseReason = typeof request?.description === 'string' ? request.description : '';
  if (typeof input === 'string') {
    return {
      text: input,
      label: isShellTool(request?.tool) ? 'Command' : 'Details',
      reason: baseReason
    };
  }
  if (input == null) {
    return { text: '', label: '', reason: baseReason };
  }
  if (typeof input === 'object' && !Array.isArray(input)) {
    const keys = Object.keys(input);
    if (!keys.length) return { text: '', label: '', reason: baseReason };
    if (typeof input.command === 'string') {
      const restKeys = keys.filter(k => k !== 'command' && k !== 'description');
      const inputReason = typeof input.description === 'string' ? input.description : '';
      const combinedReason = baseReason && inputReason && baseReason !== inputReason
        ? `${baseReason}\n${inputReason}`
        : baseReason || inputReason;
      if (!restKeys.length) {
        return { text: input.command, label: 'Command', reason: combinedReason };
      }
      const extras = restKeys.map(k => `${k}: ${formatValueLines(input[k])}`).join('\n');
      return { text: `${input.command}\n\n${extras}`, label: 'Command', reason: combinedReason };
    }
    const text = Object.entries(input).map(([k, v]) => `${k}: ${formatValueLines(v)}`).join('\n');
    return {
      text,
      label: isWriteTool(request?.tool) ? 'Change' : 'Arguments',
      reason: baseReason
    };
  }
  return { text: formatValueLines(input).trimStart(), label: 'Arguments', reason: baseReason };
}

export function contentOf(request) {
  return extractContent(request).text;
}

const SHELL_TOOLS = new Set(['bash', 'shell', 'sh', 'zsh', 'exec', 'terminal', 'run_command', 'execute', 'command']);
const WRITE_TOOLS = new Set(['write', 'edit', 'multiedit', 'str_replace', 'str_replace_editor', 'patch', 'apply_patch', 'replace_file_content', 'multi_replace_file_content', 'write_to_file', 'file change']);
const READ_TOOLS = new Set(['read', 'view', 'read_file', 'view_file', 'cat']);
const DELETE_TOOLS = new Set(['delete', 'remove', 'rm', 'delete_file']);
const FETCH_TOOLS = new Set(['webfetch', 'web_fetch', 'fetch']);
const SEARCH_TOOLS = new Set(['websearch', 'web_search', 'search_web']);

function isWriteTool(tool) {
  return WRITE_TOOLS.has(String(tool || '').trim().toLowerCase());
}

export function isShellTool(tool) {
  return SHELL_TOOLS.has(String(tool || '').trim().toLowerCase());
}

// Only a CLI request has a folder: main sends none for an MCP tool. A connector name proves nothing (a connector can
// be named "Codex"), so a request without cwdLabel counts as MCP.
export function isMcpRequest(request) {
  if (!request || request.kind === 'sign-in' || request.questions) return false;
  if (!String(request.server || '').trim()) return false;
  return request.cwdLabel !== 'command' && request.cwdLabel !== 'start';
}

function changedFileCount(request) {
  const input = request?.input;
  const paths = new Set();
  if (input && typeof input === 'object') {
    for (const key of ['file_path', 'path', 'targetFile', 'file']) {
      if (typeof input[key] === 'string' && input[key]) paths.add(input[key]);
    }
    if (Array.isArray(input.files)) {
      for (const f of input.files) {
        if (typeof f === 'string' && f) paths.add(f);
        else if (f && typeof f === 'object') {
          const p = f.file_path || f.path || f.targetFile || f.file;
          if (typeof p === 'string' && p) paths.add(p);
        }
      }
    }
    if (Array.isArray(input.edits)) {
      for (const e of input.edits) {
        const p = e?.file_path || e?.path;
        if (typeof p === 'string' && p) paths.add(p);
      }
    }
  }
  if (Array.isArray(request?.diffs)) {
    for (const d of request.diffs) {
      if (typeof d?.path === 'string' && d.path) paths.add(d.path);
    }
  }
  return paths.size;
}

export function actionLabel(request) {
  if (!request) return 'Review a request';
  const server = sanitizeText(request.server || '').text.trim();
  const tool = sanitizeText(request.tool || '').text.trim();
  if (request.kind === 'sign-in') return `Sign in to ${server || 'connector'}`;
  if (request.questions) {
    const n = request.questions.length;
    return n === 1 ? 'Answer a question' : `Answer ${n} questions`;
  }
  // MCP tools always show their server and tool name, even when named delete/execute/bash.
  if (isMcpRequest(request)) {
    return `Use ${server}: ${tool || 'action'}`;
  }
  const lower = tool.toLowerCase();
  const lowerServer = server.toLowerCase();
  // Codex exact source tool names.
  if (lowerServer === 'codex') {
    if (lower === 'command') return 'Run a command';
    if (lower === 'file change') {
      const n = changedFileCount(request);
      if (n === 1) return 'Change a file';
      if (n > 1) return `Change ${n} files`;
      return 'Change files';
    }
  }
  if (SHELL_TOOLS.has(lower)) return 'Run a command';
  if (WRITE_TOOLS.has(lower)) {
    const n = changedFileCount(request);
    if (n > 1) return `Change ${n} files`;
    if (n === 1) return 'Change a file';
    return 'Change files';
  }
  if (DELETE_TOOLS.has(lower)) return 'Delete a file';
  if (READ_TOOLS.has(lower)) return 'Read a file';
  if (FETCH_TOOLS.has(lower)) return 'Fetch a web page';
  if (SEARCH_TOOLS.has(lower)) return 'Search the web';
  if (server && tool) return `Use ${server}: ${tool}`;
  return tool ? `Use ${tool}` : 'Use a tool';
}

// States the exact conversation-wide grant recorded by electron/runner.js.
export function alwaysLabel(request) {
  const server = sanitizeText(request?.server || '').text.trim();
  const tool = sanitizeText(request?.tool || 'tool').text.trim();
  if (isMcpRequest(request)) {
    return `Allow every call of ${tool} on ${server} in this conversation`;
  }
  const lower = tool.toLowerCase();
  const from = server ? ` from ${server}` : '';
  if (lower === 'command') return `Allow every command${from} in this conversation`;
  if (lower === 'file change') return `Allow every file change${from} in this conversation`;
  if (isShellTool(tool)) return `Allow every ${tool} command${from} in this conversation`;
  return `Allow every ${tool} call${from} in this conversation`;
}

const ALL_CHOICES = ['allow', 'always', 'deny'];

export function allowedChoices(request, { inbox = false } = {}) {
  const raw = Array.isArray(request?.choices)
    ? request.choices.filter(c => ALL_CHOICES.includes(c))
    : request?.kind === 'sign-in'
      ? ['allow', 'deny']
      : ALL_CHOICES;
  const set = new Set(raw);
  // Safety: never allow "always" when provider sent no details.
  if (request?.detail === false) set.delete('always');
  if (inbox) {
    set.delete('always');
    if (request?.detail === false) set.delete('allow');
  }
  return set;
}

export function cwdLabelText(request) {
  if (request?.cwdLabel === 'command') return 'Runs in';
  if (request?.cwdLabel === 'start') return 'Started in';
  return 'Folder';
}

export function ownerInfo(request, thread = null) {
  const owner = request?.owner;
  if (owner && typeof owner === 'object') {
    const kind = owner.kind === 'engineer' || owner.kind === 'routine' ? owner.kind : 'chat';
    const rawTitle = owner.title || thread?.title || (kind === 'engineer' ? 'Engineer task' : kind === 'routine' ? 'Routine' : 'Conversation');
    const title = sanitizeText(rawTitle).text;
    const agent = sanitizeText(owner.agent || '').text;
    const workspace = sanitizeText(owner.workspace || '').text;
    const label = kind === 'engineer'
      ? (agent ? `Engineer task · ${agent}` : 'Engineer task')
      : kind === 'routine'
        ? (agent ? `Routine · ${agent}` : 'Routine')
        : 'Conversation';
    return { kind, label, title, agent, workspace };
  }
  if (thread?.task != null) {
    return { kind: 'engineer', label: 'Engineer task', title: sanitizeText(thread.title || 'Engineer task').text, agent: '', workspace: '' };
  }
  if (thread?.automation) {
    return { kind: 'routine', label: 'Routine', title: sanitizeText(thread.title || 'Routine').text, agent: '', workspace: '' };
  }
  return { kind: 'chat', label: 'Conversation', title: sanitizeText(thread?.title || 'Conversation').text, agent: '', workspace: '' };
}

export function endsText(request, now = Date.now()) {
  const target = request?.endsAt ?? request?.expiresAt;
  if (!Number.isFinite(target) || target <= 0) return '';
  const verb = request?.questions ? 'skipped' : 'denied';
  const remaining = target - now;
  if (remaining <= 0) return `Ending now, then it is ${verb}`;
  const mins = Math.ceil(remaining / 60000);
  if (mins <= 1) return `Ends in under 1 min, then it is ${verb}`;
  if (mins < 60) return `Ends in ${mins} min, then it is ${verb}`;
  const hours = Math.floor(mins / 60);
  const remMins = mins % 60;
  if (hours < 24) {
    return remMins
      ? `Ends in ${hours} hr ${remMins} min, then it is ${verb}`
      : `Ends in ${hours} hr, then it is ${verb}`;
  }
  const days = Math.round(hours / 24);
  return `Ends in ${days} ${days === 1 ? 'day' : 'days'}, then it is ${verb}`;
}

// Keeps the start and the end of a long path; the caller puts the full path in a title.
export function shortenMiddle(text, max = 64) {
  const points = Array.from(text);
  if (points.length <= max) return text;
  const head = Math.floor((max - 1) / 3);
  return `${points.slice(0, head).join('')}…${points.slice(head + 1 - max).join('')}`;
}

// "Ends in" refreshes every 15 s, and every second in the last 2 minutes before a deadline.
export function clockDue(previous, now, deadlines) {
  return now - previous >= 15_000 || deadlines.some(d => Number.isFinite(d) && d - now <= 121_000 && d - previous > -1_000);
}

export function sortOldestFirst(requests) {
  return requests
    .map((req, index) => ({ req, index, at: Number.isFinite(req.createdAt) ? req.createdAt : Number.MAX_SAFE_INTEGER }))
    .sort((a, b) => (a.at !== b.at ? a.at - b.at : a.index - b.index))
    .map(item => item.req);
}

export function settledText(outcome) {
  switch (outcome) {
    case 'allow': return 'Allowed once';
    case 'sign-in': return 'Opened sign-in';
    case 'deny': return 'Denied';
    case 'answer': return 'Sent answers';
    case 'skip': return 'Skipped';
    case 'always': return 'Allowed in this conversation';
    case 'stale': return 'Already answered or ended';
    default: return 'Already answered or ended';
  }
}

export function questionAnswers(questions, draft) {
  const picked = draft?.picked || {};
  const other = draft?.other || {};
  const answers = {};
  for (const q of questions || []) {
    const custom = other[q.id]?.trim();
    const list = [...(picked[q.id] || []), ...(custom ? [custom] : [])];
    answers[q.id] = list.slice(0, q.multiSelect ? 99 : 1);
  }
  return answers;
}

export function questionReady(questions, draft) {
  if (!Array.isArray(questions) || !questions.length) return false;
  const answers = questionAnswers(questions, draft);
  return questions.every(q => answers[q.id].length > 0);
}

export function movedIds(previousOrder, nextOrder) {
  const prevIndex = new Map(previousOrder.map((id, i) => [id, i]));
  const moved = [];
  nextOrder.forEach((id, i) => {
    const before = prevIndex.get(id);
    if (before !== undefined && i < before) moved.push(id);
  });
  return moved;
}

export function rectMoved(prev, next, epsilon = 1) {
  if (!prev || !next) return false;
  return Math.abs(prev.top - next.top) > epsilon || Math.abs(prev.left - next.left) > epsilon;
}

export function isMoveGuarded(movedAt, now = Date.now(), guardMs = MOVE_GUARD_MS) {
  return Number.isFinite(movedAt) && now - movedAt < guardMs;
}

export function isCoolDown(readyAt, now = Date.now()) {
  return Number.isFinite(readyAt) && now < readyAt;
}

export function shouldIgnoreInboxKey(e) {
  if (!e) return true;
  if (e.repeat || e.isComposing || e.nativeEvent?.isComposing) return true;
  if (e.metaKey || e.ctrlKey || e.altKey) return true;
  const target = e.target;
  if (target?.matches?.('input, textarea, select, [contenteditable="true"], [contenteditable=""]')) return true;
  return false;
}
