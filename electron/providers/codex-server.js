const { spawn } = require('node:child_process');

// Each chat turn gets its own app-server. Session ids also resume threads started with codex exec.
const POLICY = { approvalPolicy: 'untrusted', sandbox: 'workspace-write' };
const policies = {
  ask: POLICY,
  auto: { approvalPolicy: 'never', sandbox: 'workspace-write' },
  read: { approvalPolicy: 'never', sandbox: 'read-only' },
  full: { approvalPolicy: 'never', sandbox: 'danger-full-access' },
  default: {}
};
function args(mode, config = []) {
  return [...(mode === 'ask' ? [] : ['-c', 'web_search="live"']), ...config, 'app-server'];
}
const MAX_ACTIVE_ITEMS = 2000;
const NAMES = { 'item/commandExecution/requestApproval': 'Command', 'item/fileChange/requestApproval': 'File change' };
const itemKey = ({ threadId, turnId, itemId }) => JSON.stringify([threadId, turnId, itemId]);
const agrees = (left, right) => left == null || right == null || left === right;

const asText = value => (typeof value === 'string' ? value : Array.isArray(value) ? value.map(v => v.text ?? JSON.stringify(v)).join('\n') : JSON.stringify(value ?? ''));

// Applies one server notification to the draft. Throws when the turn fails.
function apply(method, params, draft) {
  const item = params.item || {};
  if (method === 'thread/tokenUsage/updated') {
    // total includes earlier turns on resume. last is the model call that just finished.
    const { last, modelContextWindow } = params.tokenUsage || {};
    if (!last) return;
    const cached = last.cachedInputTokens || 0;
    draft.addTurn({ input: (last.inputTokens || 0) - cached, cached, output: last.outputTokens });
    if (modelContextWindow) draft.usage = { used: last.totalTokens, window: modelContextWindow };
  } else if (method === 'item/agentMessage/delta') { draft.streamed.add(params.itemId); draft.write('text', params.delta); }
  else if (method === 'item/reasoning/summaryTextDelta') draft.write('thinking', params.delta);
  else if (method === 'item/started') {
    if (item.type === 'agentMessage' && draft.last('text')?.text) draft.write('text', '\n\n');
    else if (item.type === 'commandExecution') draft.tool({ id: item.id, name: 'Command', input: item.command, cwd: item.cwd });
    else if (item.type === 'fileChange') draft.tool({ id: item.id, name: 'File change', input: item.changes });
    else if (item.type === 'mcpToolCall') draft.tool({ id: item.id, name: `${item.server}.${item.tool}`, input: item.arguments });
  } else if (method === 'item/completed') {
    const failed = item.status === 'failed';
    if (item.type === 'agentMessage' && !draft.streamed.has(item.id)) draft.write('text', (draft.last('text')?.text ? '\n\n' : '') + (item.text || ''));
    else if (item.type === 'commandExecution') draft.commandResult(item, item.aggregatedOutput, item.exitCode);
    else if (item.type === 'fileChange') { draft.tool({ id: item.id, name: 'File change', input: item.changes }); draft.toolResult(item.id, { output: item.status, isError: failed }); }
    else if (item.type === 'mcpToolCall') { draft.tool({ id: item.id, name: `${item.server}.${item.tool}`, input: item.arguments }); draft.toolResult(item.id, { output: item.error?.message ?? asText(item.result?.content), isError: failed }); }
  } else if (method === 'error' && !params.willRetry) throw new Error(params.error?.message || 'Codex error.');
  else if (method === 'turn/completed' && params.turn?.status === 'failed') throw new Error(params.turn.error?.message || 'Codex turn failed.');
}

function run({ executable, env, cwd, input, images = [], resume, model, effort, draft, signal, onSession, approve, question, config = [], mode = 'ask', addDirs = [], disabledSkills = [] }) {
  const child = spawn(executable, args(mode, config), { cwd, env, stdio: ['pipe', 'pipe', 'pipe'] });
  child.stdin.on('error', () => {});
  const write = message => { if (child.stdin.writable) child.stdin.write(JSON.stringify(message) + '\n'); };
  const calls = new Map(); // request id -> { resolve, reject }
  const asking = new Map(); // server request id -> cancel
  const activeItems = new Map();
  let nextId = 1, threadId, turnId, usageTurnId, turnOpen = false, acked = false;
  const held = []; // turn/completed before the turn/start response: only that response says whose turn ended
  const findItem = origin => {
    if (origin.threadId != null && origin.turnId != null) {
      const exact = activeItems.get(itemKey(origin));
      if (exact) return exact;
    }
    // A missing ID can match only when the item ID identifies a single active item.
    let only;
    for (const entry of activeItems.values()) {
      if (entry.itemId !== origin.itemId) continue;
      if (only) return;
      only = entry;
    }
    if (only && agrees(only.threadId, origin.threadId) && agrees(only.turnId, origin.turnId)) return only;
  };
  const request = (method, params) => new Promise((resolve, reject) => { const id = nextId++; calls.set(id, { method, resolve, reject }); write({ id, method, params }); });

  let finished, failure = null, stderr = '';
  const done = new Promise(resolve => { finished = resolve; });
  const fail = error => { failure ||= error; finished(); };

  // A server request waits for the user; anything Orchestaff does not handle gets an error so the turn does not hang.
  const serve = message => {
    // A user input request: answers are keyed by question id. An empty answer set means the user skipped.
    if (message.method === 'item/tool/requestUserInput') {
      const p = message.params || {};
      if (!question || typeof p.itemId !== 'string' || !p.itemId || !Array.isArray(p.questions) ||
          !p.questions.every(q => typeof q?.id === 'string' && typeof q.question === 'string' &&
            (q.header == null || typeof q.header === 'string') &&
            (q.options == null || Array.isArray(q.options) && q.options.every(o => typeof o?.label === 'string' &&
              (o.description == null || typeof o.description === 'string'))))) {
        write({ id: message.id, result: { answers: {} } });
        return;
      }
      draft.tool({ id: p.itemId, name: 'Question', input: p.questions.map(q => q.question).join('\n') });
      draft.setStatus(p.itemId, 'pending');
      const fromMcp = findItem(p)?.item.type === 'mcpToolCall';
      const { decision, cancel } = question({ callId: p.itemId, questions: p.questions }, fromMcp ? 'mcp' : 'cli');
      asking.set(message.id, cancel);
      decision.then(answers => {
        asking.delete(message.id);
        draft.toolResult(p.itemId, answers ? { output: Object.values(answers).flat().join('\n') } : { output: 'Skipped', status: 'denied' });
        write({ id: message.id, result: { answers: Object.fromEntries(Object.entries(answers || {}).map(([id, list]) => [id, { answers: list }])) } });
      });
      return;
    }
    const name = NAMES[message.method];
    if (name && mode !== 'ask') { write({ id: message.id, result: { decision: 'decline' } }); return; }
    if (!name || !approve) { write({ id: message.id, error: { code: -32601, message: `Orchestaff does not handle ${message.method}.` } }); return; }
    const p = message.params || {};
    const callId = p.itemId;
    const item = findItem(p)?.item;
    const { input, cwd: commandCwd } = name === 'Command'
      ? { input: p.command ?? (item?.type === 'commandExecution' ? item.command : undefined),
          cwd: p.cwd ?? (item?.type === 'commandExecution' ? item.cwd : undefined) }
      : { input: item?.type === 'fileChange' ? item.changes : undefined, cwd: p.cwd };
    const hasDetail = name === 'Command' ? typeof input === 'string' && !!input.trim() : Array.isArray(input) && input.length > 0;
    draft.tool({ id: callId, name, input });
    draft.setStatus(callId, 'pending');
    const { decision, cancel } = approve({ callId, name, tool: name, input, description: p.reason || undefined,
      cwd: commandCwd || undefined, ...(commandCwd ? { cwdLabel: 'command' } : {}), blockedPath: p.grantRoot || undefined,
      hasDetail, ...(!hasDetail ? { detailNote: name === 'Command' ? 'No command was provided for this item.' : 'No file changes were provided for this item.' } : {}) });
    asking.set(message.id, cancel);
    decision.then(answer => {
      asking.delete(message.id);
      draft.setStatus(callId, answer === 'deny' ? 'denied' : 'running');
      write({ id: message.id, result: { decision: answer === 'deny' ? 'decline' : 'accept' } });
    });
  };
  const notify = message => {
    const { method, params: payload } = message;
    const params = payload || {};
    const { item, turn, threadId: originThread } = params;
    const originTurn = turn?.id ?? params.turnId;
    const mainThread = agrees(threadId, originThread);
    const mainTurn = mainThread && agrees(turnId, originTurn);

    // On resume Codex replays the preceding turn's usage before acknowledging turn/start.
    if (method === 'thread/tokenUsage/updated' && (!usageTurnId || params.turnId !== usageTurnId)) return;
    if (method === 'turn/started' && turnOpen && mainTurn) {
      // Before the response, this can be a replayed old turn.
      if (acked) turnId ??= originTurn;
      usageTurnId = originTurn;
    }
    if (method === 'turn/completed') {
      if (!turnOpen) return;
      if (!acked) { held.push(message); return; }
      if (!mainTurn) {
        for (const [key, entry] of activeItems) {
          const sameThread = originThread != null && entry.threadId === originThread;
          const sameOtherTurn = originTurn != null && originTurn !== turnId && entry.turnId === originTurn;
          if ((sameThread || sameOtherTurn) && agrees(originThread, entry.threadId) && agrees(originTurn, entry.turnId)) activeItems.delete(key);
        }
        return;
      }
      activeItems.clear();
      usageTurnId = undefined;
      turnOpen = false;
    }
    // A different turn on the same identified thread is stale. A turn ID alone may belong to a worker.
    if (originThread != null && originThread === threadId && !mainTurn &&
        method !== 'serverRequest/resolved' && method !== 'thread/tokenUsage/updated') return;
    if (turnOpen && typeof item?.id === 'string') {
      const origin = { threadId: originThread, turnId: originTurn, itemId: item.id };
      const key = itemKey(origin);
      if (method === 'item/started' && (activeItems.has(key) || activeItems.size < MAX_ACTIVE_ITEMS)) {
        activeItems.set(key, { ...origin, item });
      } else if (method === 'item/completed') {
        const entry = activeItems.get(key) || findItem(origin);
        if (entry) activeItems.delete(itemKey(entry));
      }
    }
    try { apply(method, params, draft); } catch (error) { fail(error); }
    // The server withdrew a request, for example because the turn ended.
    if (method === 'serverRequest/resolved') { asking.get(params.requestId)?.(); asking.delete(params.requestId); }
    if (method === 'turn/completed') finished();
  };
  const handle = line => {
    if (!line.trim()) return;
    let message;
    try { message = JSON.parse(line); } catch { return; }
    if (message.method && message.id !== undefined) serve(message);
    else if (message.method) notify(message);
    else if (calls.has(message.id)) {
      const call = calls.get(message.id);
      calls.delete(message.id);
      if (call.method === 'turn/start') {
        if (!message.error) {
          acked = true;
          turnId = message.result?.turn?.id;
          usageTurnId = turnId ?? usageTurnId;
          held.splice(0).forEach(notify);
        }
      }
      if (message.error) call.reject(new Error(message.error.message || 'Codex app-server error.'));
      else call.resolve(message.result);
    }
  };
  let pending = '';
  child.stdout.setEncoding('utf8');
  child.stdout.on('data', chunk => {
    const lines = (pending + chunk).split('\n');
    pending = lines.pop();
    lines.forEach(handle);
  });
  child.stderr.setEncoding('utf8');
  child.stderr.on('data', chunk => { stderr = (stderr + chunk).slice(-16000); });
  child.on('error', fail);
  child.on('close', code => {
    // With no response, a held failure is still the best reason, unless turn/started named another turn.
    const lost = !acked && held.map(m => m.params).find(p => p?.turn?.status === 'failed' &&
      agrees(threadId, p.threadId) && agrees(usageTurnId, p.turn.id));
    if (lost) fail(new Error(lost.turn.error?.message || 'Codex turn failed.'));
    for (const call of calls.values()) call.reject(new Error(stderr.trim() || `Codex app-server exited with code ${code}.`));
    calls.clear();
    fail(new Error(stderr.trim() || `Codex app-server exited with code ${code}.`));
  });
  // Ending the process also rejects open requests, so the handshake cannot keep a stopped run waiting.
  const stop = () => { child.kill('SIGTERM'); finished(); };
  signal.addEventListener('abort', stop, { once: true });
  if (signal.aborted) stop();

  const turn = (async () => {
    await request('initialize', { clientInfo: { name: 'orin', title: 'Orchestaff', version: '1' }, capabilities: { experimentalApi: false, requestAttestation: false } });
    write({ method: 'initialized' });
    if (addDirs.length) await request('skills/extraRoots/set', { extraRoots: addDirs });
    const settings = { cwd, ...(policies[mode] || POLICY), ...(model ? { model } : {}) };
    if (disabledSkills.length) {
      // Preserve existing user overrides and disable only the selected copies, even when names collide.
      const current = await request('config/read', { cwd });
      const off = new Set(disabledSkills);
      const keep = (current.config.skills?.config || []).filter(s => !off.has(s.path));
      settings.config = { 'skills.config': [...keep, ...disabledSkills.map(path => ({ path, enabled: false }))] };
    }
    const started = resume ? await request('thread/resume', { threadId: resume, ...settings, excludeTurns: true }) : await request('thread/start', settings);
    threadId = started.thread.id;
    onSession(threadId);
    turnOpen = true;
    await request('turn/start', { threadId, input: [
      { type: 'text', text: input, text_elements: [] },
      ...images.map(({ mediaType, data }) => ({ type: 'image', url: `data:${mediaType};base64,${data}` }))
    ], ...(effort ? { effort } : {}) });
  })().catch(fail);

  return Promise.all([turn, done]).then(() => {
    signal.removeEventListener('abort', stop);
    child.kill('SIGTERM');
    if (signal.aborted) return { stopped: true };
    if (failure) throw failure;
    return {};
  });
}

// One request to a short-lived `codex app-server`: initialize, the request, then the process ends. No model call.
function request({ executable, env, method, params = {}, timeout = 20000, what = 'answer', paginate = false }) {
  return new Promise((resolve, reject) => {
    const child = spawn(executable, ['app-server'], { env, stdio: ['pipe', 'pipe', 'ignore'] });
    let ended = false;
    const data = [], cursors = new Set();
    const timer = setTimeout(() => end(new Error(`Codex did not ${what} in time.`)), timeout);
    const end = (error, value) => { if (ended) return; ended = true; clearTimeout(timer); child.kill('SIGTERM'); error ? reject(error) : resolve(value); };
    const write = message => { if (child.stdin.writable) child.stdin.write(JSON.stringify(message) + '\n'); };
    child.stdin.on('error', () => {});
    child.on('error', error => end(error));
    child.on('close', code => end(new Error(`Codex app-server exited with code ${code}.`)));
    let pending = '';
    child.stdout.setEncoding('utf8');
    child.stdout.on('data', chunk => {
      const lines = (pending + chunk).split('\n');
      pending = lines.pop();
      for (const line of lines) {
        let message; try { message = JSON.parse(line); } catch { continue; }
        if (message.id === 1) {
          if (message.error) return end(new Error(message.error.message || 'Codex initialization failed.'));
          write({ method: 'initialized' }); write({ id: 2, method, params });
        } else if (message.id === 2) {
          if (message.error) return end(new Error(message.error.message || `Codex could not ${what}.`));
          if (!paginate) return end(null, message.result);
          if (!Array.isArray(message.result?.data)) return end(new Error('Codex returned an invalid model list.'));
          data.push(...message.result.data);
          const cursor = message.result.nextCursor;
          if (!cursor) return end(null, { data });
          if (cursors.has(cursor)) return end(new Error('Codex repeated a model list cursor.'));
          cursors.add(cursor);
          write({ id: 2, method, params: { ...params, cursor } });
        }
      }
    });
    write({ id: 1, method: 'initialize', params: { clientInfo: { name: 'orin', title: 'Orchestaff', version: '1' }, capabilities: { experimentalApi: false } } });
  });
}

// The CLI's current model catalog. The catalog is not a guarantee of account entitlement.
async function listModels(options) {
  const result = await request({ ...options, method: 'model/list', what: 'list its models', paginate: true });
  const seen = new Set();
  return result.data.filter(m => {
    const id = m.model || m.id;
    if (m.hidden || !id || seen.has(id)) return false;
    seen.add(id); return true;
  }).map(m => ({ id: m.model || m.id, label: m.displayName || m.model || m.id, ...(m.description ? { description: m.description } : {}), ...(m.isDefault ? { isDefault: true } : {}) }));
}

// The plan's usage windows from the ChatGPT account (account/rateLimits/read). It needs no earlier Codex reply.
async function rateLimits(options) {
  const result = await request({ ...options, method: 'account/rateLimits/read', what: 'read its plan usage', timeout: 15000 });
  return result?.rateLimits ? { ...result.rateLimits, resets: result.rateLimitResetCredits } : null;
}

// Uses one banked reset of the ChatGPT account. Codex picks the reset. The same key never uses a second one.
async function useReset({ key, ...options }) {
  return (await request({ ...options, method: 'account/rateLimitResetCredit/consume', params: { idempotencyKey: key }, what: 'confirm the reset', timeout: 30000 }))?.outcome;
}

module.exports = { args, policies, apply, run, listModels, rateLimits, useReset, POLICY };
