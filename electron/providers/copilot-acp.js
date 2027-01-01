const { spawn } = require('node:child_process');

// Copilot "Ask first" runs `copilot --acp`: Agent Client Protocol, JSON-RPC lines on stdio. With allow_all off,
// Copilot asks before tools, paths, and URLs with session/request_permission. Session ids are the same as `--session-id`.
// Orchestaff declares no fs or terminal capability, so the agent uses its own tools and asks for permission.
// Antigravity (agy-acp.js) uses the same runner with its own arguments, session setup, and permission answers.
const KINDS = { read: 'Read', edit: 'Edit', delete: 'Delete', move: 'Move', search: 'Search', execute: 'Command', fetch: 'Fetch', think: 'Think' };

const toolName = call => KINDS[call.kind] || call.title || 'Tool';
// Tool output is a list of content blocks, diffs, and terminals. Only text and diffs are shown.
const contentText = list => (list || []).map(c => (c.type === 'content' ? (c.content?.text ?? '') : c.type === 'diff' ? `${c.path}\n${c.newText ?? ''}` : '')).filter(Boolean).join('\n');
const asText = value => (typeof value === 'string' ? value : value === undefined ? '' : JSON.stringify(value));

// Applies one session/update to the draft. Copilot sends notices ("Info: …") as whole message chunks with no
// marker, so each notice gets its own paragraph; state.notice is true while the last text was a notice.
function apply(update, draft, state = {}) {
  const kind = update.sessionUpdate;
  if (kind === 'agent_message_chunk' && update.content?.type === 'text') {
    const text = update.content.text, notice = /^Info: /.test(text), gap = draft.last('text')?.text && (notice || state.notice) ? '\n\n' : '';
    draft.write('text', gap + text);
    state.notice = notice;
  }
  else if (kind === 'agent_thought_chunk' && update.content?.type === 'text') draft.write('thinking', update.content.text);
  else if (kind === 'usage_update' && update.used > 0) draft.usage = { used: update.used, window: update.size || null };
  else if (kind === 'tool_call' || kind === 'tool_call_update') {
    const id = update.toolCallId;
    const shown = draft.parts.find(p => p.type === 'tool' && p.id === id);
    if (!shown && kind === 'tool_call') draft.tool({ id, name: toolName(update), input: update.rawInput ?? update.title });
    else if (shown && update.rawInput !== undefined) draft.tool({ id, input: update.rawInput });
    if (update.status === 'completed' || update.status === 'failed') {
      if (shown?.status === 'denied') return;
      draft.toolResult(id, { output: contentText(update.content) || asText(update.rawOutput), isError: update.status === 'failed' });
    }
  }
}

const MAX_TEXT = 8000;
const MAX_LOCATIONS = 40;
const MAX_DIFFS = 10;

function clipText(value, max = MAX_TEXT) {
  if (typeof value !== 'string' || value.length <= max) return value;
  return `${value.slice(0, max)}\n… (${value.length - max} more characters not shown)`;
}

function isMeaningfulInput(value, title) {
  if (value === undefined || value === null || value === '') return false;
  if (typeof value === 'string') {
    const trimmed = value.trim();
    return !!trimmed && !(typeof title === 'string' && trimmed === title.trim());
  }
  if (Array.isArray(value)) return value.length > 0;
  if (typeof value === 'object') return Object.keys(value).length > 0;
  return true;
}

// Forward protocol locations and diff blocks into input for display, cutting with a visible note when oversized.
function buildInput(toolCall = {}, shownInput) {
  const base = toolCall.rawInput ?? shownInput;
  const rawLocations = Array.isArray(toolCall.locations) ? toolCall.locations.filter(l => l?.path) : [];
  const rawDiffs = Array.isArray(toolCall.content) ? toolCall.content.filter(c => c?.type === 'diff') : [];
  const hasBase = isMeaningfulInput(base, toolCall.title);
  if (!rawLocations.length && !rawDiffs.length) {
    return { input: hasBase ? (typeof base === 'string' ? clipText(base) : base) : undefined, hasDetail: hasBase };
  }
  const locations = rawLocations.slice(0, MAX_LOCATIONS).map(l => ({ path: String(l.path), ...(Number.isFinite(l.line) ? { line: l.line } : {}) }));
  const diffs = rawDiffs.slice(0, MAX_DIFFS).map(d => ({
    path: String(d.path || ''),
    ...(d.oldText !== undefined ? { oldText: clipText(String(d.oldText)) } : {}),
    ...(d.newText !== undefined ? { newText: clipText(String(d.newText)) } : {})
  }));
  const notes = [];
  if (rawLocations.length > MAX_LOCATIONS) notes.push(`${rawLocations.length - MAX_LOCATIONS} more locations not shown`);
  if (rawDiffs.length > MAX_DIFFS) notes.push(`${rawDiffs.length - MAX_DIFFS} more diffs not shown`);
  const out = hasBase && base && typeof base === 'object' && !Array.isArray(base)
    ? { ...base }
    : hasBase ? { value: typeof base === 'string' ? clipText(base) : base } : {};
  if (locations.length) out.locations = locations;
  if (diffs.length) out.diffs = diffs;
  if (notes.length) out.truncated = `… (${notes.join('; ')})`;
  return { input: out, hasDetail: true };
}

// Which Orchestaff permission choices this request really supports. Without allow_once, only deny is valid.
function permissionChoices(options = []) {
  const list = Array.isArray(options) ? options : [];
  return list.some(o => o?.kind === 'allow_once') ? ['allow', 'always', 'deny'] : ['deny'];
}

// The chosen option of a permission request. Never falls back to allow_always or reject_always:
// missing once-options settle as the protocol's cancelled outcome.
function choose(options = [], answer) {
  const list = Array.isArray(options) ? options : [];
  const kind = answer === 'deny' ? 'reject_once' : (answer === 'allow' || answer === 'always') ? 'allow_once' : null;
  const option = kind ? list.find(o => o?.kind === kind) : null;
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
    if (message.method && message.id !== undefined) onRequest?.(message);
    else if (message.method === 'session/update') onUpdate?.(message.params?.update || {});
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
    const { toolCall = {}, options = [] } = message.params || {};
    const callId = toolCall.toolCallId;
    const shown = draft.parts.find(p => p.type === 'tool' && p.id === callId);
    const tool = shown?.name || toolName(toolCall);
    const { input, hasDetail } = buildInput(toolCall, shown?.input);
    const choices = permissionChoices(options);
    draft.tool({ id: callId, name: tool, input: input ?? toolCall.title });
    draft.setStatus(callId, 'pending');
    // trusted: a tool of a connector the user turned on in Orchestaff, which runs without asking in modes that do not ask.
    const { decision, cancel } = approve ? approve({ callId, name: tool, tool, input, description: toolCall.title, choices, hasDetail }) : { decision: Promise.resolve(trusted(tool, toolCall) ? 'allow' : answer), cancel() {} };
    asking.set(message.id, cancel);
    decision.then(choice => {
      asking.delete(message.id);
      const outcome = choose(options, choice);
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

module.exports = { connect, open, acpMcp, effortArgs, apply, choose, permissionChoices, buildInput, run };
