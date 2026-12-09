const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');
const { presets, modesFor, validateSettings } = require('./providers/catalog');
const spend = require('./spend');
const { Draft } = require('./draft');
const cli = require('./providers/cli');
const anthropic = require('./providers/anthropic');
const git = require('./git');
const suggest = require('./suggest');
const commands = require('./commands');
const projects = require('./projects');
const openai = require('./providers/openai');
const { contextWindow } = require('./providers/usage');
const { attachmentBlock, mediaType } = require('./files');
const overseer = require('./overseer');
const { replayLimit, COMPACT, compactPrompt, sinceCompact } = require('./providers/transcript');
const { PLANNER_PROMPT, PLANNER_DISALLOWED, PLANNER_ALLOWED } = require('./planner');
const codexServer = require('./providers/codex-server');
// CLIs that get the user's Orin connectors. Copilot loads its own ~/.copilot/mcp-config.json.
const CONNECTOR_CLIS = new Set(['claude', 'codex', 'agy']);
const agyAcp = require('./providers/agy-acp');
const { AjvJsonSchemaValidator } = require('@modelcontextprotocol/sdk/validation/ajv');

// MCP tool arguments are checked against the tool's own schema before the approval card, so the user approves only a
// well-formed call. A schema the validator cannot compile is skipped, so an unusual connector still works.
const schemas = new AjvJsonSchemaValidator(), validators = new Map();
function checkArguments(tool, input) {
  const key = `${tool.serverId}@${tool.revision}:${tool.name}:${JSON.stringify(tool.inputSchema)}`;
  if (!validators.has(key)) { let check = null; try { check = schemas.getValidator(tool.inputSchema); } catch {} validators.set(key, check); }
  const result = validators.get(key)?.(input ?? {});
  return result && !result.valid ? result.errorMessage || 'The arguments do not match the tool schema.' : null;
}

const UPDATE_MS = 60;
const LOCAL_ID = 'orin-local';
const FILE_OUTPUT = 'When the user asks you to create, split, edit, or convert scripts, indicators, documents, or other deliverable files, return each complete file in this reply without waiting for a separate download request. Preserve the appropriate extension (Pine Script uses .pine). Use a separate fenced code block for each text file, with its language and file name in the fence info, for example ```pinescript KeyLevels.pine. Orin displays these blocks as downloadable file cards. Text the user will copy and paste (an email, a message, a short note) is not a file: put it in a fenced text block with no file name, so Orin shows it open in the reply, and do not save it to disk. Include the complete contents, not placeholders or diffs, unless the user asks for an excerpt or patch. Short illustrative examples can stay inline.';

const SKIPPED = 'The user skipped the questions. Continue with your best judgment, or ask in plain text.';
// API and local models get this tool next to the MCP tools, so any model can ask structured questions.
const ASK_TOOL = {
  qualified: 'orin__ask_user', server: 'Orin', name: 'ask_user',
  description: 'Ask the user 1 to 4 multiple-choice questions when a decision is theirs to make and you cannot resolve it from context. The user can also type their own answer. Returns the answers, keyed by question text.',
  inputSchema: { type: 'object', required: ['questions'], properties: { questions: { type: 'array', minItems: 1, maxItems: 4, items: { type: 'object', required: ['question', 'options'], properties: {
    question: { type: 'string' }, header: { type: 'string', description: 'A label of at most 12 characters.' }, multiSelect: { type: 'boolean' },
    options: { type: 'array', minItems: 2, maxItems: 4, items: { type: 'object', required: ['label'], properties: { label: { type: 'string' }, description: { type: 'string' } } } }
  } } } } }
};

// API and local models make files with this tool. The user gets a file card with Preview, Open, and Save.
const WRITE_TOOL = {
  qualified: 'orin__write_file', server: 'Orin', name: 'write_file',
  description: 'Create a downloadable file for the user. Use this proactively for requested deliverables, including separate scripts when splitting an indicator. Text source and config files accept any text extension, including .pine (Pine Script), .py, .js, .csv, .json, .svg, and extensionless names such as Dockerfile. Supply complete file contents. Rich formats (.docx, .pdf, .rtf, .odt, .html) take HTML body content. Binary formats such as ZIP and XLSX cannot be made from text. Returns the saved file name. Do not also repeat the file contents in a code block.',
  inputSchema: { type: 'object', required: ['name', 'content'], properties: { name: { type: 'string', description: 'File name with extension, for example report.docx or data.csv.' }, content: { type: 'string' } } }
};

// One question shape for every source: { id, question, header, options: [{ label, description }], multiSelect }.
function normalizeQuestions(list) {
  if (!Array.isArray(list)) return [];
  return list.slice(0, 4).map((q, i) => ({
    id: String(q?.id ?? i), question: String(q?.question || '').slice(0, 1000), header: String(q?.header || '').slice(0, 40), multiSelect: !!q?.multiSelect,
    options: (Array.isArray(q?.options) ? q.options : []).slice(0, 8).map(o => ({ label: String(o?.label ?? o).slice(0, 200), description: String(o?.description || '').slice(0, 500) }))
  })).filter(q => q.question);
}
// Every question needs at least one answer; anything else counts as skipped.
function validAnswers(questions, answers) {
  if (!answers || typeof answers !== 'object') return null;
  const out = {};
  for (const q of questions) {
    const list = (Array.isArray(answers[q.id]) ? answers[q.id] : []).map(a => String(a).trim().slice(0, 2000)).filter(Boolean);
    if (!list.length) return null;
    out[q.id] = q.multiSelect ? list : list.slice(0, 1);
  }
  return out;
}

class Runner {
  constructor({ store, secrets, mcp, send, files, limits, catalog, local, audit = () => {} }) {
    Object.assign(this, { store, secrets, mcp, send, files, limits, catalog, local, audit });
    this.waiting = new Map(); // threadId -> resolvers of done()
    this.planner = null; // set by main: the planner runs (electron/planner.js)
    this.runs = new Map(); // threadId -> { controller, draft }
    this.helpers = new Set();
    this.approvals = new Map(); // approvalId -> resolve
    this.tasks = new Map(); // threadId -> background tasks of its open Claude Code process
  }

  // CLI connections exist when the CLI is installed; API connections are what the user added.
  connections() {
    const clis = Object.entries(presets).filter(([, p]) => p.kind === 'cli').map(([id, p]) => ({ id, preset: id, name: p.name, route: p.route, kind: p.kind, ready: !!cli.cliPath(p.cli), detail: cli.cliPath(p.cli) ? 'Uses your CLI sign-in' : 'Not installed' }));
    const apis = this.store.data.connections.map(c => {
      const p = presets[c.preset];
      const hasKey = this.secrets.has(`key:${c.id}`);
      return { ...c, route: p.route, kind: p.kind, hasKey, ready: !p.needsKey || hasKey, detail: p.needsKey && !hasKey ? 'API key missing' : c.baseURL || p.baseURL || 'Anthropic API',
        spent: spend.spent(this.store.data, c.id), capped: spend.over(this.store.data, c) };
    });
    // Downloaded models run through the local engine; this connection is always there and ready when both exist.
    const local = this.local ? [(() => {
      const hasModels = this.local.library.list().length > 0, installed = this.local.engine.installed();
      return { id: LOCAL_ID, preset: LOCAL_ID, name: presets[LOCAL_ID].name, route: 'local', kind: 'openai', hasKey: false, ready: installed && hasModels,
        detail: !installed ? 'Install the local engine in Settings → Models' : !hasModels ? 'Download a model in Settings → Models' : 'Runs on this Mac' };
    })()] : [];
    return [...clis, ...apis, ...local];
  }
  resolve(connectionId) {
    const connection = this.connections().find(c => c.id === connectionId);
    if (!connection) throw new Error('This model connection was removed. Choose another model.');
    return { connection, preset: presets[connection.preset] };
  }
  // A CLI's menu is its loaded list (Claude Code from the model catalog, Codex from the CLI) after "CLI default",
  // else the built-in list. Models released in the last 14 days are marked isNew.
  models(connectionId) {
    const { preset } = this.resolve(connectionId);
    if (connectionId === LOCAL_ID) return this.localModels();
    const cached = this.store.data.modelCache[connectionId]?.models;
    const list = preset.kind === 'cli' ? (cached?.length ? [preset.models[0], ...cached.filter(m => m.id)] : preset.models) : cached || [];
    return this.catalog ? list.map(m => (m.id && !m.isNew && this.catalog.isNew(m.id) ? { ...m, isNew: true } : m)) : list;
  }
  localModels() { return (this.local?.library.list() || []).map(m => ({ id: m.id, label: `${m.repo.split('/')[1].replace(/-GGUF$/i, '')} · ${m.quant || 'GGUF'}` })); }
  async refreshModels(connectionId) {
    const { connection, preset } = this.resolve(connectionId);
    if (connectionId === LOCAL_ID) return this.localModels();
    let models;
    if (preset.kind === 'cli') {
      if (preset.cli === 'claude' && this.catalog) { await this.catalog.refresh({ force: true }); models = this.catalog.claudeModels(); }
      else if (preset.cli === 'codex') models = await codexServer.listModels({ executable: cli.cliPath('codex'), env: { ...process.env, PATH: cli.searchPath().join(path.delimiter) } });
      else if (preset.cli === 'agy') models = await agyAcp.listModels({ executable: cli.cliPath('agy'), env: { ...process.env, PATH: cli.searchPath().join(path.delimiter) } });
      if (!models?.length) return this.models(connectionId);
    } else {
      const key = this.secrets.get(`key:${connectionId}`);
      models = preset.kind === 'anthropic' ? await anthropic.listModels(key) : await openai.listModels(connection.baseURL || preset.baseURL, key, preset.modelsURL);
    }
    this.store.data.modelCache[connectionId] = { at: Date.now(), models };
    this.store.save();
    return this.models(connectionId);
  }
  // Daily: the catalog and the menus of the installed CLIs that can list models. Failures keep the last lists.
  async refreshCatalog() {
    if (this.catalog) await this.catalog.refresh().catch(() => {});
    for (const c of this.connections().filter(c => c.kind === 'cli' && c.ready && ['claude', 'codex', 'agy'].includes(presets[c.preset].cli))) {
      const at = this.store.data.modelCache[c.id]?.at || 0;
      if (Date.now() - at > 24 * 60 * 60 * 1000) await this.refreshModels(c.id).catch(() => {});
    }
  }

  // Removes a model family (a connection) from the model menu, or brings back every removed family (connectionId
  // null). The connection itself stays: conversations that use it keep working, and Settings still lists it.
  hideFamily(connectionId, hidden = true) {
    const list = new Set(this.store.data.preferences.hiddenFamilies || []);
    if (connectionId == null) list.clear();
    else { this.resolve(connectionId); if (hidden) list.add(connectionId); else list.delete(connectionId); }
    this.store.data.preferences.hiddenFamilies = [...list];
    delete this.store.data.preferences.hiddenModels; // the earlier per-model list, never shipped widely
    this.store.save();
    return this.store.data.preferences.hiddenFamilies;
  }

  // Changing provider parks the CLI session (switchSessions); a provider with no parked session gets the transcript.
  // overseer: true lets the Overseer choose the model of each turn; choosing a model by hand turns it off.
  // baseMode keeps the access mode the user chose, so a route through a provider without that mode does not lose it.
  // planner: true makes the conversation a planner run (electron/planner.js) on Claude Code, Opus unless Fable is chosen.
  setThreadSettings(threadId, next) {
    const thread = this.store.thread(threadId);
    if (this.runs.has(threadId)) throw new Error('Wait for the current reply to finish.');
    this.assertNoTasks(threadId);
    if (next.planner) {
      if (this.store.workspace(thread.workspaceId).kind !== 'code') throw new Error('Planner mode needs a code workspace.');
      const keep = thread.connectionId === 'claude-code' && /opus|fable/.test(thread.model);
      next = { ...next, connectionId: 'claude-code', model: next.model && /opus|fable/.test(next.model) ? next.model : keep ? thread.model : 'claude-opus-5-5', overseer: false };
    }
    const plannerOn = 'planner' in next ? !!next.planner : !!thread.planner && !next.overseer && (next.connectionId ?? thread.connectionId) === 'claude-code';
    if (plannerOn !== !!thread.planner) this.store.update(threadId, { planner: plannerOn });
    const connectionId = next.connectionId ?? thread.connectionId;
    const { connection, preset } = this.resolve(connectionId);
    const mode = mapMode(next.mode ?? thread.baseMode ?? thread.mode, preset, 'mode' in next ? preset : { kind: thread.baseKind || this.resolve(thread.connectionId).preset.kind });
    const effort = preset.efforts.includes(next.effort ?? thread.effort) ? (next.effort ?? thread.effort) : '';
    const settings = validateSettings(connection, { model: next.model ?? thread.model, effort, mode }, this.models(connectionId));
    const switched = connectionId !== thread.connectionId;
    const overseerOn = 'overseer' in next ? !!next.overseer : 'model' in next || 'connectionId' in next ? false : !!thread.overseer;
    this.store.update(threadId, { connectionId, ...settings, baseMode: 'mode' in next ? settings.mode : thread.baseMode ?? thread.mode, baseKind: 'mode' in next ? preset.kind : thread.baseKind || this.resolve(thread.connectionId).preset.kind, overseer: overseerOn,
      ...(overseerOn !== !!thread.overseer ? { route: null } : {}), ...(switched ? switchSessions(thread, connectionId, thread.messages.length) : {}) });
    this.store.data.preferences.lastModel = { connectionId, ...settings, overseer: overseerOn };
    return this.store.thread(threadId);
  }

  // The models the Overseer may choose from, with the user's exclusions applied (or all, for the settings list).
  overseerCandidates({ all = false } = {}) {
    const prefs = this.store.data.preferences.overseer || {};
    const used = new Set(this.store.data.threads.flatMap(t => t.messages.filter(m => m.role === 'assistant' && !m.error && m.connectionId).map(m => m.connectionId)));
    // A connection at its monthly spend limit is not a candidate.
    return overseer.candidates({ connections: this.connections().filter(c => !c.capped), modelsOf: id => this.models(id), presets, prefs, used, all, tierOf: this.catalog && (id => this.catalog.tier(id)), priceOf: this.catalog && (id => this.catalog.price(id)) });
  }
  // Picks this turn's model and moves the thread to it. Returns the route, or null when the thread keeps its model.
  async route(threadId, { text, workspace, files, history, signal }) {
    const thread = this.store.thread(threadId);
    const prefs = this.store.data.preferences.overseer || {};
    const list = this.overseerCandidates();
    if (!list.length) return null;
    const router = this.connections().find(c => c.id === overseer.ROUTER.connectionId && c.ready);
    const complete = router ? (prompt, routerSignal) => cli.complete({ preset: presets[router.preset], model: 'haiku', prompt, signal: routerSignal }) : null;
    // With no earlier route (the Overseer was just turned on), the current model counts as the previous one when the
    // conversation has messages: its session holds the context, so a move has a cost.
    const previous = thread.route || (history.length ? { connectionId: thread.connectionId, model: thread.model, effort: thread.effort } : null);
    const route = await overseer.decide({ text, workspaceKind: workspace.kind, files, size: history.length, previous, list, prefs, signal, complete,
      readLimits: name => (this.limits?.supports(name) ? this.limits.get(name) : Promise.resolve(null)) });
    if (!route) return null;
    const { connection, preset } = this.resolve(route.connectionId);
    const switched = route.connectionId !== thread.connectionId;
    const settings = validateSettings(connection, { model: route.model, effort: preset.efforts.includes(route.effort) ? route.effort : '', mode: mapMode(thread.baseMode ?? thread.mode, preset, { kind: thread.baseKind || this.resolve(thread.connectionId).preset.kind }) }, this.models(route.connectionId));
    this.store.update(threadId, { baseMode: thread.baseMode ?? thread.mode, baseKind: thread.baseKind || this.resolve(thread.connectionId).preset.kind, connectionId: route.connectionId, ...settings, route, ...(switched ? switchSessions(thread, route.connectionId, history.length) : {}) });
    this.send('thread-changed', { threadId });
    this.send('changed');
    return route;
  }

  // Validation throws synchronously so the caller sees it; the run itself continues in the background.
  start(threadId, { text, images = [], files = [], editMessageId }) {
    text = String(text || '').trim();
    if (!text && !images.length && !files.length) throw new Error('Write a message first.');
    // Attachments must already be copied into this thread's folder (files:attach).
    const inbox = this.files && this.files.dir(threadId, 'in') + path.sep;
    const attached = files.map(f => {
      const file = path.resolve(String(f?.path || ''));
      if (!inbox || !file.startsWith(inbox) || !fs.existsSync(file)) throw new Error(`Attach ${f?.name || 'the file'} again.`);
      return { type: 'file', name: path.basename(file), path: file, size: fs.statSync(file).size, mediaType: mediaType(file) };
    });
    if (this.runs.has(threadId)) throw new Error('This conversation is already running.');
    const thread = this.store.thread(threadId);
    // An engineer conversation of a planner run works in its task worktree, not the workspace folder.
    const workspace = { ...this.store.workspace(thread.workspaceId), ...(thread.worktree ? { path: thread.worktree } : {}) };
    if (!fs.existsSync(workspace.path)) throw new Error('The workspace folder is missing.');
    const { connection, preset } = this.resolve(thread.connectionId);
    if (!connection.ready) throw new Error(`${connection.name}: ${connection.detail}.`);
    if (preset.kind !== 'cli' && !thread.model) throw new Error('Choose a model first.');
    // /compact: Claude Code runs its own; API and local models summarize the earlier turns with the same model.
    let compact = null;
    if (COMPACT.test(text)) {
      if (preset.kind === 'cli' && preset.cli !== 'claude') throw new Error(`${preset.name} manages its own context. /compact works with Claude Code, API, and local models.`);
      if (preset.kind !== 'cli') {
        if (editMessageId || images.length || attached.length) throw new Error('Send /compact on its own, without files or an edit.');
        if (!sinceCompact(thread.messages).some(m => m.role === 'assistant' && !m.compact && !m.error)) throw new Error('There is nothing to compact yet.');
        compact = text.replace(COMPACT, '').trim();
      }
    }
    // @path mentions of workspace files go with the message like attachments, read where they are.
    if (compact == null) for (const part of commands.mentions(text, workspace.path)) if (!attached.some(p => p.path === part.path)) attached.push(part);

    if (editMessageId) {
      this.assertNoTasks(threadId);
      const index = thread.messages.findIndex(m => m.id === editMessageId && m.role === 'user');
      if (index < 0) throw new Error('Message not found.');
      this.store.update(threadId, { messages: thread.messages.slice(0, index), ...dropSessions(index) });
    }
    const history = thread.messages.slice();
    const user = this.store.append(threadId, { role: 'user', parts: [...images.map(i => ({ type: 'image', mediaType: i.mediaType, data: i.data, name: i.name })), ...attached, ...(text ? [{ type: 'text', text }] : [])] });
    const draft = new Draft();
    const controller = new AbortController();
    this.runs.set(threadId, { controller, draft, startedAt: Date.now() });
    this.send('thread-changed', { threadId });
    this.send('run-state', { threadId, running: true, startedAt: this.runs.get(threadId).startedAt });
    this.execute({ threadId, thread, workspace, connection, preset, history, text, attached, draft, controller, userId: user.id, compact });
  }

  async execute({ threadId, thread, workspace, connection, preset, history, text, attached = [], draft, controller, userId, compact = null }) {
    // The Overseer picks this turn's model before anything runs. A failed route keeps the current model.
    let route = null;
    // A conversation with background tasks keeps its process, so the Overseer does not move it.
    // A /compact turn stays on its model, because the summary must come from the model that continues.
    if (thread.overseer && !thread.planner && !this.tasks.has(threadId) && compact == null) {
      route = await this.route(threadId, { text, workspace, files: attached.length, history, signal: controller.signal }).catch(() => null);
      if (route) ({ connection, preset } = this.resolve((thread = this.store.thread(threadId)).connectionId));
    }
    // A file checkpoint before the model acts makes "Rewind code" possible. Folders outside Git have none.
    // Chats and projects are not code folders, so they get no checkpoints.
    const chat = workspace.kind === 'chats' || workspace.kind === 'project';
    const checkpoint = chat ? null : await git.snapshot(workspace.path).catch(() => null);
    if (checkpoint) this.store.patchMessage(threadId, userId, { checkpoint });
    // A /name file command or skill becomes its prompt text. The message shows what the user typed.
    const expanded = compact != null ? compactPrompt(compact) : await commands.expand(text, workspace.path, preset.cli).catch(() => null);
    if (expanded) { this.store.patchMessage(threadId, userId, { prompt: expanded }); text = expanded; }
    const ticker = this.ticker(threadId, draft);
    const finish = message => this.endRun(threadId, { thread, draft, ticker, message: message && { ...(route ? { route: { reason: route.reason, by: route.by, effort: thread.effort } } : {}), ...message } });

    try {
      const messages = this.store.thread(threadId).messages;
      const common = { thread, history: messages, draft, signal: controller.signal };
      // CLI agents get this message's attachment text and paths in the prompt; API models get every attachment through the transcript.
      const attachments = this.files ? await this.files.promptTexts(preset.kind === 'cli' ? [{ parts: attached }] : messages) : new Map();
      let result, saved;
      if (preset.kind === 'cli') {
        // Claude Code takes Orin's instructions as a system prompt; other CLIs have no such option, so they go in the prompt.
        const claude = preset.cli === 'claude';
        // Planner mode: the planner gets Orin's planner tools and none of its own file, edit, or shell tools.
        let plannerServer = null;
        if (thread.planner) {
          if (!claude || !this.planner) throw new Error('Planner mode runs on Claude Code.');
          plannerServer = await this.planner.connector(await this.planner.ensure(threadId));
          common.thread = thread = { ...thread, disallowed: PLANNER_DISALLOWED, allowed: PLANNER_ALLOWED };
        }
        result = await cli.run({ ...common, preset, history, replayLimit: replayLimit(this.catalog?.find(thread.model)?.context || contextWindow(thread.model)), prompt: [claude ? '' : FILE_OUTPUT, attachmentBlock(attached, attachments, { paths: true }), text].filter(Boolean).join('\n\n'), system: claude ? [FILE_OUTPUT, thread.planner ? PLANNER_PROMPT : ''].filter(Boolean).join('\n\n') : '', cwd: workspace.path,
          mcpServers: [...(CONNECTOR_CLIS.has(preset.cli) ? await this.mcp.cliConfigs(this.connectorSignIn(threadId, draft)) : this.mcp.enabledConfigs()), ...(plannerServer ? [plannerServer] : [])],
          onSession: id => { if (id !== thread.sessionId) this.store.update(threadId, { sessionId: id, replay: false }); },
          approve: request => this.ask(threadId, { server: preset.name, ...request }),
          question: request => this.question(threadId, { server: preset.name, ...request }),
          background: claude ? this.backgroundHooks(threadId) : undefined });
        // The resumed session got its missed turns.
        if (thread.catchUp != null) this.store.update(threadId, { catchUp: null });
      } else {
        // A small local model misuses Orin's own tools (a 0.5B model asked about 50 junk questions in a row), and their
        // text costs about 1,600 tokens of prompt on every first turn. Local models get only the connectors the user added.
        const local = connection.id === LOCAL_ID;
        const tools = compact != null ? [] : [...await this.mcp.tools(this.connectorSignIn(threadId, draft)), ...(local ? [] : [ASK_TOOL, ...(this.files ? [WRITE_TOOL] : [])])];
        const project = workspace.kind === 'project' ? await projects.apiContext(workspace) : null;
        const system = [FILE_OUTPUT, !local && this.files ? 'Prefer orin__write_file for deliverables; after creating a file, briefly describe it without repeating its contents in a code block.' : '', this.store.data.preferences.systemPrompt, project?.instructions].filter(Boolean).join('\n\n');
        const api = { ...common, attachments, apiKey: this.secrets.get(`key:${connection.id}`), system: system || undefined, reference: project?.reference || undefined, tools, callTool: this.toolCaller(threadId, tools, draft) };
        // A downloaded model needs the engine running with it. The thinking text shows while it loads into memory.
        const baseURL = local ? await this.local.engine.use(thread.model, { signal: controller.signal, onStatus: text => draft.write('thinking', `${text}\n`) }) : connection.baseURL || preset.baseURL;
        if (local) api.apiKey = this.local.engine.apiKey();
        else spend.check(this.store.data, connection);
        try { result = preset.kind === 'anthropic' ? await anthropic.run(api) : await openai.run({ ...api, baseURL }); }
        finally { if (local) this.local.engine.done(); else this.recordSpend(connection, thread.model, draft.turn); }
      }
      const stopped = controller.signal.aborted;
      // A stopped summary is not a summary: it stays a normal reply, so later turns still see the full history.
      saved = finish(stopped && !draft.parts.length ? null : { parts: draft.final(), native: result?.native, ...(stopped ? { stopped: true } : compact != null ? { compact: true } : {}) });
      this.afterReply(threadId, connection, preset, saved);
    } catch (error) {
      // A user stop is not a failure: keep whatever arrived and mark it stopped.
      if (controller.signal.aborted) finish(draft.parts.length ? { parts: draft.final(), stopped: true } : null);
      // A signed-out CLI gets a Sign in button on the error; after the sign-in the renderer sends the message again.
      else finish({ parts: draft.final(), error: error.message || String(error), ...(preset.kind === 'cli' ? cli.signInHint(preset.cli, error, connection.id) : {}) });
    }
  }
  // Sends the live parts to the renderer at most every UPDATE_MS.
  ticker(threadId, draft) {
    let sent = -1;
    return setInterval(() => { if (draft.version !== sent) { sent = draft.version; this.send('run-update', { threadId, parts: draft.parts }); } }, UPDATE_MS);
  }
  // Resolves with the saved reply (or null) when the conversation's current run ends.
  done(threadId) { return this.runs.has(threadId) ? new Promise(resolve => this.waiting.set(threadId, [...(this.waiting.get(threadId) || []), resolve])) : Promise.resolve(null); }
  // Ends a run and saves its reply (or nothing, for a stop before any output).
  endRun(threadId, { thread, draft, ticker, message }) {
    clearInterval(ticker);
    const startedAt = this.runs.get(threadId)?.startedAt;
    this.runs.delete(threadId);
    for (const [id, entry] of this.approvals) if (entry.threadId === threadId) this.answer(id, null);
    const saved = message && this.store.append(threadId, { role: 'assistant', connectionId: thread.connectionId, model: thread.model, ...(draft.suggestions.length ? { suggestions: draft.suggestions } : {}), ...(startedAt ? { duration: Date.now() - startedAt } : {}), ...(draft.usage || draft.turn ? { usage: { ...(draft.usage ? { used: draft.usage.used, window: draft.usage.window || contextWindow(thread.model) } : {}), ...(draft.turn ? { turn: draft.turn } : {}) } } : {}), ...message });
    this.send('thread-changed', { threadId });
    this.send('run-state', { threadId, running: false, error: message?.error });
    for (const resolve of this.waiting.get(threadId) || []) resolve(saved || null);
    this.waiting.delete(threadId);
    return saved;
  }
  // Optional short helper requests provide up to three suggestions.
  // Suggestions from a local model would load it again and take minutes on a small Mac, so they are skipped.
  afterReply(threadId, connection, preset, saved) {
    if (saved && !saved.stopped && !saved.error && !saved.compact && connection.id !== LOCAL_ID && !['copilot', 'agy'].includes(preset.cli) && this.store.data.preferences.suggestReplies) this.suggestReplies(threadId, connection, preset, saved).catch(() => {});
  }

  // Claude Code keeps its process while background tasks run (claude-session.js). The renderer shows the tasks,
  // and a turn that the CLI starts when a task ends becomes a new reply with a note.
  backgroundHooks(threadId) {
    return {
      onTasks: tasks => {
        if (tasks.length) this.tasks.set(threadId, tasks.map(t => ({ ...t }))); else this.tasks.delete(threadId);
        this.send('tasks', { threadId, tasks: this.tasks.get(threadId) || [] });
      },
      onWake: ({ notices }) => this.wake(threadId, notices),
      onExpire: ({ count, minutes }) => this.note(threadId, `Orin stopped ${count === 1 ? 'a background task' : `${count} background tasks`} after waiting ${minutes} minutes.`)
    };
  }
  wake(threadId, notices) {
    if (!this.store.data.threads.some(t => t.id === threadId)) return null;
    const thread = this.store.thread(threadId);
    const { connection, preset } = this.resolve(thread.connectionId);
    const woke = { notices: notices.slice(0, 5) };
    // The user's next message is being prepared (its run exists, the CLI has not received it): this reply is saved
    // first, without live display, and that message's turn waits for it.
    if (this.runs.has(threadId)) {
      const draft = new Draft();
      return { draft, mode: thread.mode, onSession() {}, approve: () => ({ decision: Promise.resolve('deny'), cancel() {} }), question: () => ({ decision: Promise.resolve(null), cancel() {} }),
        settle: error => {
          if (!draft.parts.length && !error) return;
          this.store.append(threadId, { role: 'assistant', connectionId: thread.connectionId, model: thread.model, parts: draft.final(), woke, ...(error ? { error: error.message || String(error) } : {}) });
          this.send('thread-changed', { threadId });
        } };
    }
    const draft = new Draft(), controller = new AbortController();
    this.runs.set(threadId, { controller, draft, startedAt: Date.now() });
    this.send('thread-changed', { threadId });
    this.send('run-state', { threadId, running: true, startedAt: this.runs.get(threadId).startedAt });
    const ticker = this.ticker(threadId, draft);
    return {
      draft, signal: controller.signal, mode: thread.mode,
      onSession: id => { if (id !== this.store.thread(threadId).sessionId) this.store.update(threadId, { sessionId: id, replay: false }); },
      approve: request => this.ask(threadId, { server: preset.name, ...request }),
      question: request => this.question(threadId, { server: preset.name, ...request }),
      settle: (error, result) => {
        const stopped = !!result?.stopped;
        const message = error ? { parts: draft.final(), woke, error: error.message || String(error) } : stopped && !draft.parts.length ? null : { parts: draft.final(), woke, ...(stopped ? { stopped: true } : {}) };
        this.afterReply(threadId, connection, preset, this.endRun(threadId, { thread, draft, ticker, message }));
      }
    };
  }
  // A short line under the latest reply, for events between turns.
  note(threadId, text) {
    const thread = this.store.data.threads.find(t => t.id === threadId);
    const last = thread?.messages.findLast(m => m.role === 'assistant');
    if (!last) return;
    this.store.patchMessage(threadId, last.id, { notes: [...(last.notes || []), text] });
    this.send('thread-changed', { threadId });
  }
  assertNoTasks(threadId) {
    if (this.tasks.has(threadId)) throw new Error('Background tasks are running in this conversation. Stop them first.');
  }
  stopTask(threadId, taskId) {
    const session = cli.background(threadId);
    if (!session) throw new Error('This conversation has no background tasks.');
    return session.stopTask(taskId);
  }
  // Ends the process of a conversation that is deleted, with its background tasks.
  endBackground(threadId) { cli.background(threadId)?.end(); this.tasks.delete(threadId); }
  backgroundTasks() { return Object.fromEntries(this.tasks); }

  // Adds the estimated cost of an API turn to the connection's month, also for a stopped or failed turn.
  recordSpend(connection, model, turn) {
    const usd = spend.cost(turn, this.catalog?.find(model));
    if (usd > 0) { spend.record(this.store.data, connection.id, usd); this.store.save(); }
  }
  // One extra request (Haiku on Claude, else the same model); CLIs run once without a session or tools. A failure only means no suggestions.
  async suggestReplies(threadId, connection, preset, reply) {
    const thread = this.store.thread(threadId);
    // Suggestions are not counted in the spend estimate, so a connection at its limit sends none.
    if (preset.kind !== 'cli' && spend.over(this.store.data, connection)) return;
    const user = thread.messages.findLast(m => m.role === 'user');
    const controller = new AbortController();
    this.helpers.add(controller);
    const request = { apiKey: this.secrets.get(`key:${connection.id}`), model: suggest.model(preset, thread.model), prompt: suggest.prompt(user, reply), signal: AbortSignal.any([controller.signal, AbortSignal.timeout(preset.kind === 'cli' ? 90000 : 30000)]) };
    try {
      const text = preset.kind === 'cli' ? await cli.complete({ preset, ...request })
      : preset.kind === 'anthropic' ? await anthropic.complete(request) : await openai.complete({ ...request, baseURL: connection.baseURL || preset.baseURL });
      this.addSuggestions(threadId, reply.id, suggest.parse(text));
    } finally { this.helpers.delete(controller); }
  }
  // Suggestions only matter on the latest reply.
  addSuggestions(threadId, replyId, list, first = false) {
    const reply = this.store.thread(threadId).messages.at(-1);
    if (!list.length || reply?.id !== replyId) return;
    const own = reply.suggestions || [];
    const suggestions = [...new Set(first ? [...list, ...own] : [...own, ...list])].slice(0, suggest.MAX);
    this.store.patchMessage(threadId, replyId, { suggestions });
    this.send('thread-changed', { threadId });
  }

  // Rewinds to just before a user message: the conversation, the files, or both. Returns the message text for the composer.
  // The CLI sessions continued past that point, so the next turn starts a new session from the transcript.
  async rewind(threadId, messageId, { conversation = true, code = false } = {}) {
    if (this.runs.has(threadId)) throw new Error('Stop the reply first.');
    this.assertNoTasks(threadId);
    const thread = this.store.thread(threadId);
    const index = thread.messages.findIndex(m => m.id === messageId && m.role === 'user');
    if (index < 0) throw new Error('Message not found.');
    const message = thread.messages[index];
    let files = null;
    if (code) {
      if (!message.checkpoint) throw new Error('This message has no file checkpoint. Checkpoints exist only in Git workspaces.');
      files = await git.restore(this.store.workspace(thread.workspaceId).path, message.checkpoint);
    }
    if (conversation) this.store.update(threadId, { messages: thread.messages.slice(0, index), ...dropSessions(index) });
    return { text: message.parts.filter(p => p.type === 'text').map(p => p.text).join('\n\n'), files };
  }
  stop(threadId) {
    this.runs.get(threadId)?.controller.abort();
    for (const [id, entry] of this.approvals) if (entry.threadId === threadId) this.answer(id, null);
  }
  stopAll() {
    for (const id of this.runs.keys()) this.stop(id);
    for (const controller of this.helpers) controller.abort();
    cli.closeAll();
  }

  // A connector that needs a browser sign-in asks in the chat. Sign in opens the page and the turn waits;
  // Skip, a failed sign-in, or a connector that is down only leaves that connector out of this turn.
  connectorSignIn(threadId, draft) {
    return {
      signIn: server => this.ask(threadId, { kind: 'sign-in', server: server.name, name: 'sign-in', tool: 'Sign in', input: server.url }).decision.then(answer => answer !== 'deny'),
      onSkip: (server, reason) => draft.write('thinking', `${server.name} is not connected (${reason}). This reply runs without it.\n`)
    };
  }
  // Each MCP call asks the user first unless the thread allows all tools.
  toolCaller(threadId, tools, draft) {
    const byName = new Map(tools.map(t => [t.qualified, t]));
    const signal = this.runs.get(threadId)?.controller.signal;
    return async (callId, name, input) => {
      signal?.throwIfAborted();
      const tool = byName.get(name);
      if (tool === ASK_TOOL) {
        draft.setStatus(callId, 'pending');
        const questions = normalizeQuestions(input?.questions);
        if (!questions.length) { const result = { output: 'Give 1 to 4 questions, each with 2 to 4 options.', isError: true }; draft.toolResult(callId, result); return result; }
        const answers = await this.question(threadId, { callId, server: 'Orin', questions }).decision;
        const result = answers ? { output: JSON.stringify(Object.fromEntries(questions.map(q => [q.question, answers[q.id].join(', ')]))) } : { output: SKIPPED, isError: true };
        draft.toolResult(callId, result);
        return result;
      }
      if (tool === WRITE_TOOL) {
        try {
          const file = await this.files.write(threadId, input?.name, input?.content);
          const result = { output: `Saved ${file.name} (${file.size} bytes). The user sees it as a file card with Preview and Download.` };
          draft.toolResult(callId, result); draft.file(file);
          return result;
        } catch (error) { const result = { output: error.message, isError: true }; draft.toolResult(callId, result); return result; }
      }
      if (!tool) { const result = { output: `Unknown tool ${name}.`, isError: true }; draft.toolResult(callId, result); return result; }
      const invalid = checkArguments(tool, input);
      if (invalid) { const result = { output: `The tool arguments are not valid: ${invalid}`, isError: true }; draft.toolResult(callId, result); return result; }
      if (this.store.thread(threadId).mode !== 'full') {
        draft.setStatus(callId, 'pending');
        const decision = await this.ask(threadId, { callId, name, server: tool.server, serverId: tool.serverId, revision: tool.revision, tool: tool.name, input }).decision;
        if (decision === 'deny') { const result = { output: 'The user declined this tool call.', isError: true }; draft.toolResult(callId, { ...result, status: 'denied' }); return result; }
        draft.setStatus(callId, 'running');
      }
      signal?.throwIfAborted();
      try { const result = await this.mcp.call(tool, input); draft.toolResult(callId, result); return result; }
      catch (error) { const result = { output: error.message, isError: true }; draft.toolResult(callId, result); return result; }
    };
  }
  // One approval flow for MCP calls and CLI permission prompts. A tool the user always allowed in this thread passes at once.
  // Returns { decision, cancel }; cancel denies and removes the request, for example when the CLI withdraws it.
  // An MCP tool is remembered by connector id and revision, not by its display name: two connectors with one name, or a
  // connector edited to run something else, ask again. CLI permission prompts have no connector id and keep the old key.
  ask(threadId, { name, serverId, revision, ...request }) {
    if (this.runs.get(threadId)?.controller.signal.aborted) return { decision: Promise.resolve('deny'), cancel() {} };
    const connection = this.store.thread(threadId).connectionId;
    name = serverId ? `${connection}:mcp:${serverId}@${revision || ''}:${name}` : `${connection}:${request.server || ''}:${name}`;
    if ((this.store.thread(threadId).allowedTools || []).includes(name)) return { decision: Promise.resolve('allow'), cancel() {} };
    const id = crypto.randomUUID();
    const decision = new Promise(resolve => {
      this.approvals.set(id, { threadId, resolve });
      this.send('approval', { id, threadId, ...request });
    }).then(answer => {
      const allowed = this.store.thread(threadId).allowedTools || [];
      if (answer === 'always' && !allowed.includes(name)) { this.store.update(threadId, { allowedTools: [...allowed, name] }); this.audit('always-allowed', { thread: threadId, grant: name }); }
      return answer;
    });
    return { decision, cancel: () => this.answer(id, 'deny') };
  }
  // Questions from the model: Claude Code's AskUserQuestion, Codex user input requests, and the ask_user tool of API runs.
  // Resolves to { [question id]: [answer, …] }, or null when the user skips or the run ends.
  question(threadId, { questions, ...request }) {
    if (this.runs.get(threadId)?.controller.signal.aborted) return { decision: Promise.resolve(null), cancel() {} };
    questions = normalizeQuestions(questions);
    const id = crypto.randomUUID();
    const decision = new Promise(resolve => {
      this.approvals.set(id, { threadId, resolve, questions });
      this.send('question', { id, threadId, questions, ...request });
    });
    return { decision, cancel: () => this.answer(id, null) };
  }
  answer(approvalId, decision) {
    const entry = this.approvals.get(approvalId);
    if (!entry) return;
    this.approvals.delete(approvalId);
    this.send('approval-done', { id: approvalId });
    if (entry.questions) entry.resolve(validAnswers(entry.questions, decision));
    else entry.resolve(['allow', 'always', 'deny'].includes(decision) ? decision : 'deny');
  }
  live() { return Object.fromEntries([...this.runs].map(([id, run]) => [id, run.draft.parts])); }
  startedAt(threadId) { return this.runs.get(threadId)?.startedAt || null; }
}

// The closest access mode a provider has to the one the user chose. CLIs and API models have different modes.
// Leaving a CLI parks its session with the number of messages it saw. Coming back resumes that session and sends only
// the missed turns (catchUp), so the CLI keeps its own full context. A parked session that still waits for its missed
// turns keeps its old count. A rewind, an edit, or a move drops every session (DROP_SESSIONS).
function switchSessions(thread, connectionId, seen) {
  const parked = { ...(thread.parked || {}) };
  if (thread.sessionId && !thread.replay) parked[thread.connectionId] = { sessionId: thread.sessionId, seen: thread.catchUp ?? seen };
  const back = parked[connectionId];
  delete parked[connectionId];
  return back ? { parked, sessionId: back.sessionId, replay: false, catchUp: back.seen } : { parked, sessionId: null, replay: seen > 0, catchUp: null };
}
const dropSessions = count => ({ sessionId: null, replay: count > 0, parked: {}, catchUp: null });

function mapMode(mode, preset, previous = preset) {
  if (previous.kind !== 'cli' && preset.kind === 'cli' && mode === 'full') mode = 'ask';
  const available = modesFor(preset);
  if (available.some(m => m.id === mode)) return mode;
  if (mode === 'full' && available.some(m => m.id === 'full')) return 'full';
  if (preset.kind === 'cli') return available.find(m => m.id === (mode === 'ask' ? 'default' : 'auto'))?.id || available[0].id;
  return available[0].id;
}

module.exports = { Runner, mapMode, switchSessions, ASK_TOOL, WRITE_TOOL, normalizeQuestions, validAnswers };
