// Pure helpers for displaying approval and question requests safely and consistently
// in both the conversation cards and the Agents Overview inbox.

export const PREVIEW_LINES = 8;
export const PREVIEW_CHARS = 600;
export const MOVE_GUARD_MS = 500;
export const MIN_LINGER_MS = 1500;

// Characters that can spoof, reorder, hide, or silently alter text shown to a reviewer.
// Real newlines (\n) and tabs (\t) stay readable; CRLF (\r\n) normalizes to \n while lone \r is revealed.
const INVISIBLE_RE = /[\p{Cc}\p{Cf}\p{Zl}\p{Zp}\u00AD\u034F\u115F\u1160\u17B4\u17B5\u180E\u202F\u205F\u3000\u3164\uFFA0\uFE00-\uFE0F\u{E0100}-\u{E01EF}]/gu;

export function formatCodePoint(cp) {
  return `‹U+${cp.toString(16).toUpperCase().padStart(4, '0')}›`;
}

export function inspectContent(raw, { previewLines = PREVIEW_LINES, previewChars = PREVIEW_CHARS } = {}) {
  const input = typeof raw === 'string' ? raw : raw == null ? '' : String(raw);
  // Keep standard CRLF line endings as real newlines; lone CR stays visible because it overwrites terminal lines.
  const normalized = input.replace(/\r\n/g, '\n');
  const codes = new Map();
  let hiddenCount = 0;

  const safe = normalized.replace(INVISIBLE_RE, ch => {
    if (ch === '\n' || ch === '\t') return ch;
    const cp = ch.codePointAt(0);
    const marker = formatCodePoint(cp);
    hiddenCount += 1;
    codes.set(marker, (codes.get(marker) || 0) + 1);
    return marker;
  });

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

export function contentOf(request) {
  const input = request?.input;
  if (typeof input === 'string') return input;
  if (input == null) return '';
  if (typeof input === 'object' && !Array.isArray(input)) {
    const keys = Object.keys(input);
    if (!keys.length) return '';
    if (keys.length === 1 && typeof input.command === 'string') return input.command;
  }
  return JSON.stringify(input, null, 2);
}

const SHELL_TOOLS = new Set(['bash', 'shell', 'sh', 'zsh', 'exec', 'terminal', 'run_command', 'execute', 'command']);
const WRITE_TOOLS = new Set(['write', 'edit', 'multiedit', 'str_replace', 'str_replace_editor', 'patch', 'apply_patch', 'replace_file_content', 'multi_replace_file_content', 'write_to_file']);
const READ_TOOLS = new Set(['read', 'view', 'read_file', 'view_file', 'cat']);
const DELETE_TOOLS = new Set(['delete', 'remove', 'rm', 'delete_file']);
const FETCH_TOOLS = new Set(['webfetch', 'web_fetch', 'fetch']);
const SEARCH_TOOLS = new Set(['websearch', 'web_search', 'search_web']);

function changedFileCount(request) {
  const input = request?.input;
  if (!input || typeof input !== 'object') return 0;
  const paths = new Set();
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
  return paths.size;
}

export function isShellTool(tool) {
  return SHELL_TOOLS.has(String(tool || '').toLowerCase());
}

export function actionLabel(request) {
  if (!request) return 'Review a request';
  if (request.kind === 'sign-in') return `Sign in to ${request.server || 'connector'}`;
  if (request.questions) {
    const n = request.questions.length;
    return n === 1 ? 'Answer a question' : `Answer ${n} questions`;
  }
  const tool = String(request.tool || '');
  const lower = tool.toLowerCase();
  const server = request.server && String(request.server).trim();
  const isMcp = server && !['cli', 'claude', 'codex', 'copilot', 'gemini', 'local'].includes(lowerServer(server)) && !SHELL_TOOLS.has(lower) && !WRITE_TOOLS.has(lower) && !READ_TOOLS.has(lower) && !DELETE_TOOLS.has(lower);
  if (isMcp) return `Use ${server}: ${tool || 'action'}`;
  if (SHELL_TOOLS.has(lower)) return 'Run a command';
  if (WRITE_TOOLS.has(lower)) {
    const n = changedFileCount(request);
    if (n > 1) return `Change ${n} files`;
    return 'Change a file';
  }
  if (DELETE_TOOLS.has(lower)) return 'Delete a file';
  if (READ_TOOLS.has(lower)) return 'Read a file';
  if (FETCH_TOOLS.has(lower)) return 'Fetch a web page';
  if (SEARCH_TOOLS.has(lower)) return 'Search the web';
  if (server && tool) return `Use ${server}: ${tool}`;
  return tool ? `Use ${tool}` : 'Use a tool';
}

function lowerServer(server) {
  return String(server || '').trim().toLowerCase();
}

export function alwaysLabel(request) {
  const tool = String(request?.tool || 'tool');
  if (isShellTool(tool)) return `Allow every ${tool} command in this conversation`;
  return `Allow every ${tool} call in this conversation`;
}

const ALL_CHOICES = ['allow', 'always', 'deny'];

export function allowedChoices(request, { inbox = false } = {}) {
  const raw = Array.isArray(request?.choices)
    ? request.choices.filter(c => ALL_CHOICES.includes(c))
    : request?.kind === 'sign-in'
      ? ['allow', 'deny']
      : ALL_CHOICES;
  const set = new Set(raw);
  if (inbox) {
    set.delete('always');
    if (request?.detail === false) set.delete('allow');
  }
  return set;
}

export function ownerInfo(request, thread = null) {
  const owner = request?.owner;
  if (owner && typeof owner === 'object') {
    const kind = owner.kind === 'engineer' || owner.kind === 'routine' ? owner.kind : 'chat';
    const title = owner.title || thread?.title || (kind === 'engineer' ? 'Engineer task' : kind === 'routine' ? 'Routine' : 'Conversation');
    const parts = [];
    if (kind === 'engineer') {
      parts.push('Engineer task');
    } else if (kind === 'routine') {
      parts.push(owner.agent ? `Routine · ${owner.agent}` : 'Routine');
    } else {
      parts.push('Conversation');
    }
    return { kind, label: parts.join(' · '), title, agent: owner.agent || '', workspace: owner.workspace || '' };
  }
  if (thread?.task != null) {
    return { kind: 'engineer', label: 'Engineer task', title: thread.title || 'Engineer task', agent: '', workspace: '' };
  }
  if (thread?.automation) {
    return { kind: 'routine', label: 'Routine', title: thread.title || 'Routine', agent: '', workspace: '' };
  }
  return { kind: 'chat', label: 'Conversation', title: thread?.title || 'Conversation', agent: '', workspace: '' };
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

// Compute which rows just moved closer to the top of the list (e.g. index decreased).
export function movedIds(previousOrder, nextOrder) {
  const prevIndex = new Map(previousOrder.map((id, i) => [id, i]));
  const moved = [];
  nextOrder.forEach((id, i) => {
    const before = prevIndex.get(id);
    if (before !== undefined && i < before) moved.push(id);
  });
  return moved;
}

export function isMoveGuarded(movedAt, now = Date.now(), guardMs = MOVE_GUARD_MS) {
  return Number.isFinite(movedAt) && now - movedAt < guardMs;
}

export function shouldIgnoreInboxKey(e) {
  if (!e) return true;
  if (e.repeat || e.isComposing || e.nativeEvent?.isComposing) return true;
  if (e.metaKey || e.ctrlKey || e.altKey) return true;
  const target = e.target;
  if (target?.matches?.('input, textarea, select, [contenteditable="true"], [contenteditable=""]')) return true;
  return false;
}
