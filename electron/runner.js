const { artifactContext } = require('./artifacts.mjs');
const { shipPrompt } = require('./ship.mjs');
const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');
const { presets, modesFor, validateSettings } = require('./providers/catalog');
const { arrangeModels } = require('./models-catalog');
const spend = require('./spend');
const usageLog = require('./usage-log');
const { promptFor, unwrap } = require('./skill-drafts');
const { SkillUsage } = require('./skill-usage');
const { MAX_SKILL_SELECTION } = require('./drafts');
const { Draft } = require('./draft');
const cli = require('./providers/cli');
const anthropic = require('./providers/anthropic');
const git = require('./git');
const suggest = require('./suggest');
const commands = require('./commands');
const projects = require('./projects');
const openai = require('./providers/openai');
const { contextWindow } = require('./providers/usage');
const { attachmentBlock, mediaType, IMAGE } = require('./files');
const overseer = require('./overseer');
const naming = require('./named');
const { PendingDecisions } = require('./pending-decisions');
const { cleanName } = require('./request-notices');
const { replayLimit, COMPACT, compactPrompt, sinceCompact } = require('./providers/transcript');
const { PLANNER_PROMPT, PLANNER_TOOLS, PLANNER_DISALLOWED, PLANNER_ALLOWED, CODEX_PLANNER_RULE } = require('./planner');
const codexServer = require('./providers/codex-server');
// CLIs that get the user's Orchestaff connectors. Copilot loads its own ~/.copilot/mcp-config.json.
const CONNECTOR_CLIS = new Set(['claude', 'codex', 'agy']);
const agyAcp = require('./providers/agy-acp');
const agents = require('./providers/agents');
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
const DAY = 24 * 60 * 60 * 1000;
const NEW_FOR = 3 * DAY;
const { manifest: visualLibraries } = require('./visuals');
const FILE_OUTPUT = [
  'Follow the user’s explicit format, including requests for named fences, plain text, excerpts or patches. Deliver each result once in this reply. Use normal prose for answers and ordinary code blocks for examples.',
  'For a quick explanatory diagram, chart or interactive control, open a fenced code block with ```html visual "Title". For a standalone work the user will revisit or revise (typically over 15 lines), use ```html artifact sales-dashboard "Sales dashboard". Replace html with svg, mermaid, markdown, csv or a code language as appropriate. Put each opening fence at the start of a line, then the complete source, then a closing ``` on its own line. Use a double-quoted title and a stable lowercase hyphenated slug (letters and digits, starting with a letter). For revisions return a complete replacement under the same slug. Use a different slug for a different work. Orchestaff assigns versions.',
  'For interactive previews use self-contained HTML, CSS and JavaScript. React and JSX are source only. No network, local files or remote assets. For optional libraries use only these exact script tags.',
  ...Array.from(visualLibraries.keys(), url => '<script src="' + url + '"></script>'),
  'Use responsive sizes and labeled controls. A button can call sendPrompt("suggestion") to propose a draft for user review. Web links need user confirmation.',
  'For ordinary file requests, including splitting scripts, deliver each complete file immediately with its original extension (.pine for Pine Script). For a named fence use one fenced code block per file, for example ```pinescript KeyLevels.pine. For pasteable messages or short notes use an unnamed text fence and do not save a file.'
].join('\n');

function outputInstructions({ cli, planner, rules, writeFile, compact }) {
  if (planner) return [PLANNER_PROMPT, rules, cli === 'codex' && CODEX_PLANNER_RULE].filter(Boolean).join('\n\n');
  if (compact) return '';
  return FILE_OUTPUT + '\n' + (writeFile
    ? 'Prefer orin__write_file for ordinary file downloads unless the user requests fences. After success describe the file briefly. Never repeat it or use this tool for visual or artifact fences.'
    : 'Return ordinary downloadable text files as named fences so Orchestaff can display file cards.');
}

const SKIPPED = 'The user skipped the questions. Continue with your best judgment, or ask in plain text.';
// API and local models get this tool next to the MCP tools, so any model can ask structured questions.
const ASK_TOOL = {
  qualified: 'orin__ask_user', server: 'Orchestaff', name: 'ask_user',
  description: 'Ask the user 1 to 4 multiple-choice questions when a decision is theirs to make and you cannot resolve it from context. The user can also type their own answer. Returns the answers, keyed by question text.',
  inputSchema: { type: 'object', required: ['questions'], properties: { questions: { type: 'array', minItems: 1, maxItems: 4, items: { type: 'object', required: ['question', 'options'], properties: {
    question: { type: 'string' }, header: { type: 'string', description: 'A label of at most 12 characters.' }, multiSelect: { type: 'boolean' },
    options: { type: 'array', minItems: 2, maxItems: 4, items: { type: 'object', required: ['label'], properties: { label: { type: 'string' }, description: { type: 'string' } } } }
  } } } } }
};

// API and local models make files with this tool. The user gets a file card with Preview, Open, and Save.
const WRITE_TOOL = {
  qualified: 'orin__write_file', server: 'Orchestaff', name: 'write_file',
  description: 'Create a downloadable file for the user. Use this for ordinary downloads, including separate scripts when splitting an indicator. Skip this tool for requested fenced output, inline visuals and artifacts. Text source and config files accept any text extension, including .pine (Pine Script), .py, .js, .csv, .json, .svg, and extensionless names such as Dockerfile. Supply complete file contents. Rich formats (.docx, .pdf, .rtf, .odt, .html) take HTML body content. Binary formats such as ZIP and XLSX cannot be made from text. Returns the saved file name. Do not also repeat the file contents in a code block.',
  inputSchema: { type: 'object', required: ['name', 'content'], properties: { name: { type: 'string', description: 'File name with extension, for example report.docx or data.csv.' }, content: { type: 'string' } } }
};

const MAX_QUESTIONS = 4;
const MAX_OPTIONS = 8;
const VALID_CHOICES = ['allow', 'always', 'deny'];
const clipVisible = (value, max) => {
  const text = String(value ?? '');
  return text.length > max ? text.slice(0, max - 1) + '…' : text;
};

// One question shape for every source: { id, question, header, options: [{ label, description }], multiSelect }.
// Truncated text ends with a visible ellipsis, and dropped options/questions are counted explicitly.
function normalizeQuestionBatch(list) {
  if (!Array.isArray(list)) return { questions: [], droppedQuestions: 0 };
  const withText = list.filter(q => String(q?.question || '').length > 0);
  const droppedQuestions = Math.max(0, withText.length - MAX_QUESTIONS);
  const questions = withText.slice(0, MAX_QUESTIONS).map((q, i) => {
    const rawOptions = Array.isArray(q?.options) ? q.options : [];
    const droppedOptions = Math.max(0, rawOptions.length - MAX_OPTIONS);
    return {
      id: String(q?.id ?? i),
      question: clipVisible(q?.question || '', 1000),
      header: clipVisible(q?.header || '', 40),
      multiSelect: !!q?.multiSelect,
      options: rawOptions.slice(0, MAX_OPTIONS).map(o => ({
        label: clipVisible(o?.label ?? o, 200),
        description: clipVisible(o?.description || '', 500)
      })),
      ...(droppedOptions ? { droppedOptions } : {})
    };
  });
  return { questions, droppedQuestions };
}
function normalizeQuestions(list) {
  return normalizeQuestionBatch(list).questions;
}
// Every question needs at least one answer; anything else returns null.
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
function hasInputDetail(input, description, { knownTool = false } = {}) {
  if (input == null) return false;
  if (typeof input === 'string') {
    const trimmed = input.trim();
    if (!trimmed) return false;
    if (typeof description === 'string' && trimmed === description.trim()) return false;
    return true;
  }
  if (Array.isArray(input)) return input.length > 0;
  if (typeof input === 'object') return knownTool || Object.keys(input).length > 0;
  return true;
}
function resolveReal(input, seen = new Set()) {
  if (typeof input !== 'string' || !path.isAbsolute(input)) return { path: null, certain: false };
  const parts = input.split(path.sep).filter(Boolean);
  let current = path.parse(input).root;
  let missing = false;
  let certain = true;
  for (let i = 0; i < parts.length; i++) {
    const part = parts[i];
    if (part === '.') continue;
    if (part === '..') {
      if (missing) certain = false;
      current = path.dirname(current);
      continue;
    }
    const next = path.join(current, part);
    if (!missing) {
      try { current = fs.realpathSync.native(next); }
      catch (err) {
        if (err && err.code === 'ENOENT') {
          let isLink = false;
          try { isLink = fs.lstatSync(next).isSymbolicLink(); } catch {}
          if (isLink) {
            if (seen.has(next) || seen.size >= 32) return { path: null, certain: false };
            try {
              const target = fs.readlinkSync(next);
              const joined = path.isAbsolute(target) ? target : `${current}/${target}`;
              const rest = parts.slice(i + 1);
              const nextSeen = new Set(seen);
              nextSeen.add(next);
              return resolveReal(rest.length ? `${joined}/${rest.join('/')}` : joined, nextSeen);
            } catch {
              return { path: null, certain: false };
            }
          }
          missing = true;
          current = next;
        } else if (err && err.code === 'ENOTDIR') {
          missing = true;
          current = next;
        } else {
          return { path: null, certain: false };
        }
      }
    } else {
      current = next;
    }
  }
  return { path: current, certain };
}
function isOutsideFolder(target, root) {
  if (!target || !root) return true;
  const t = resolveReal(target);
  const r = resolveReal(root);
  if (!t.certain || !r.certain || !t.path || !r.path) return true;
  const rel = path.relative(r.path, t.path);
  return rel === '..' || rel.startsWith('..' + path.sep) || path.isAbsolute(rel);
}

class Runner {
  // skills: SkillDelivery (electron/skill-delivery.js), the workspace's skills for each run; optional.
  // decisions: the pending approvals and questions (electron/pending-decisions.js). automation: set by the automation
  // coordinator; decisionContext(threadId) gives the execution id and unattended policy of a scheduled run.
  constructor({ store, secrets, mcp, send, files, limits, catalog, local, skills = null, trials = null, audit = () => {}, decisions = null }) {
    Object.assign(this, { store, secrets, mcp, send, files, limits, catalog, local, skills, trials, audit });
    this.decisions = decisions || new PendingDecisions({ send });
    this.automation = null;
    this.waiting = new Map(); // threadId -> resolvers of done()
    this.planner = null; // set by main: the planner runs (electron/planner.js)
    this.screen = null; // set by main: Screen control (electron/screen.js)
    this.runs = new Map(); // threadId -> { controller, draft }
    this.helpers = new Set();
    this.tasks = new Map(); // threadId -> background tasks of its open Claude Code process
  }

  // CLI connections exist when the CLI is installed; API connections are what the user added.
  connections() {
    const clis = Object.entries(presets).filter(([, p]) => p.kind === 'cli').map(([id, p]) => ({ id, preset: id, name: p.name, route: p.route, kind: p.kind, ready: !!cli.cliPath(p.cli), detail: cli.cliPath(p.cli) ? 'Uses your CLI sign-in' : 'Not installed',
      ...(p.agent ? { added: true, logo: p.agent.logo, company: p.agent.company } : {}) }));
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
    // modelsAt: when the model list was loaded, so an open menu knows that a newer list is there.
    return [...clis, ...apis, ...local].map(c => ({ ...c, modelsAt: this.store.data.modelCache[c.id]?.at || 0 }));
  }
  resolve(connectionId) {
    const connection = this.connections().find(c => c.id === connectionId);
    if (!connection) throw new Error('This model connection was removed. Choose another model.');
    return { connection, preset: presets[connection.preset] };
  }
  skillTarget(connectionId, model) {
    const { connection, preset } = this.resolve(connectionId);
    return { connectionId, model, route: preset.cli || (connection.route === 'local' ? 'local' : 'api') };
  }
  // A CLI's menu is its loaded list (Claude Code from the model catalog, Codex from the CLI) after "CLI default",
  // else the built-in list. isNew is computed again on every call (a saved flag would never expire): models released
  // in the last 14 days that the user has not had in the menu for longer than NEW_FOR. The newest model of each family comes first; older ones carry older: true ("More models").
  // The New tag stays for 3 days from the first time that the user loads a list with the model (shown).
  models(connectionId, { shown = false } = {}) {
    const { preset } = this.resolve(connectionId);
    if (connectionId === LOCAL_ID) return this.localModels();
    // Claude Code's list is built from the local catalog on each read, so a list saved by an older Orchestaff cannot hide models.
    const fromCatalog = preset.cli === 'claude' ? this.catalog?.claudeModels?.() : null;
    const cached = fromCatalog?.length ? fromCatalog : this.store.data.modelCache[connectionId]?.models;
    const list = preset.kind === 'cli' ? (cached?.length ? [preset.models[0], ...cached.filter(m => m.id)] : preset.models) : cached || [];
    const now = Date.now();
    const marked = list.map(({ isNew: _, ...m }) => (m.id && this.isNewModel(m.id, now, shown) ? { ...m, isNew: true } : m));
    return arrangeModels(marked, id => this.catalog?.release?.(id) || '');
  }
  isNewModel(id, now, shown) {
    const seen = this.store.data.newModels, at = Object.hasOwn(seen, id) ? seen[id] : null;
    if (at) return now - at < NEW_FOR;
    if (!this.catalog?.isNew(id, now)) return false;
    if (shown) {
      for (const [old, time] of Object.entries(seen)) if (now - time > 60 * DAY) delete seen[old]; // long past its release window
      seen[id] = now;
      this.store.save();
    }
    return true;
  }
  localModels() { return (this.local?.library.list() || []).map(m => ({ id: m.id, label: `${m.repo.split('/')[1].replace(/-GGUF$/i, '')} · ${m.quant || 'GGUF'}` })); }
  async refreshModels(connectionId) {
    const { connection, preset } = this.resolve(connectionId);
    if (connectionId === LOCAL_ID) return this.localModels();
    let models;
    if (preset.kind === 'cli') {
      if (preset.cli === 'claude' && this.catalog) { await this.catalog.refresh({ force: true }); models = this.catalog.claudeModels(); }
      else if (preset.cli === 'codex') models = await codexServer.listModels({ executable: cli.cliPath('codex'), env: cli.childEnv() });
      else if (preset.cli === 'agy') models = await agyAcp.listModels({ executable: cli.cliPath('agy'), env: cli.childEnv() });
      else if (preset.agent) {
        const listed = await cli.listAddedModels(preset);
        models = listed.models;
        const saved = (this.store.data.clis || []).find(c => c.id === connectionId);
        if (saved) { saved.efforts = listed.efforts; agents.register(this.store.data.clis); this.store.save(); }
      }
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
  // baseMode keeps the access mode the user chose, so a provider without that mode does not lose it.
  // planner: true (the Overseer in the menu; overseer: true means the same) makes the conversation a planner run
  // (electron/planner.js) on the model chosen for it. A planner route must be one Orchestaff can keep from editing:
  // Claude Code, Codex, or an API or local model. Any other route starts on Claude Code with Opus.
  plannerRoute(connectionId) { const { preset } = this.resolve(connectionId); return preset.kind !== 'cli' || ['claude', 'codex'].includes(preset.cli); }
  setThreadSettings(threadId, next) {
    const thread = this.store.thread(threadId);
    if (this.runs.has(threadId)) throw new Error('Wait for the current reply to finish.');
    this.assertNoTasks(threadId);
    if ('overseer' in next) { const { overseer: on, ...rest } = next; next = { ...rest, planner: !!on }; }
    if (next.planner) {
      if (this.store.workspace(thread.workspaceId).kind !== 'code') throw new Error('The Overseer needs a code workspace in git.');
      if (!this.plannerRoute(next.connectionId ?? thread.connectionId)) next = { ...next, connectionId: 'claude-code', model: 'claude-opus-5-5' };
    }
    // Choosing another model keeps the Overseer on when that model can plan, so the menu also picks the planner model.
    const plannerOn = 'planner' in next ? !!next.planner : !!thread.planner && this.plannerRoute(next.connectionId ?? thread.connectionId);
    // plannerTurn: a message with @names turned the Overseer on, and the end of its run turns it off (endRun).
    if (plannerOn !== !!thread.planner || 'planner' in next && thread.plannerTurn) this.store.update(threadId, { planner: plannerOn, plannerTurn: false });
    const connectionId = next.connectionId ?? thread.connectionId;
    const { connection, preset } = this.resolve(connectionId);
    const mode = mapMode(next.mode ?? thread.baseMode ?? thread.mode, preset, 'mode' in next ? preset : { kind: thread.baseKind || this.resolve(thread.connectionId).preset.kind });
    const effort = preset.efforts.includes(next.effort ?? thread.effort) ? (next.effort ?? thread.effort) : '';
    const settings = validateSettings(connection, { model: next.model ?? thread.model, effort, mode }, this.models(connectionId));
    const switched = connectionId !== thread.connectionId;
    this.store.update(threadId, { connectionId, ...settings, baseMode: 'mode' in next ? settings.mode : thread.baseMode ?? thread.mode, baseKind: 'mode' in next ? preset.kind : thread.baseKind || this.resolve(thread.connectionId).preset.kind,
      ...(switched ? switchSessions(thread, connectionId, thread.messages.length) : {}) });
    this.store.data.preferences.lastModel = { connectionId, ...settings };
    return this.store.thread(threadId);
  }

  // The models the Overseer may give tasks to, with the user's exclusions applied (or all, for the settings list).
  overseerCandidates({ all = false } = {}) {
    const prefs = this.store.data.preferences.overseer || {};
    const used = new Set(this.store.data.threads.flatMap(t => t.messages.filter(m => m.role === 'assistant' && !m.error && m.connectionId).map(m => m.connectionId)));
    return overseer.candidates({ connections: this.connections(), modelsOf: id => this.models(id), presets, prefs, used, all, tierOf: this.catalog && (id => this.catalog.tier(id)), priceOf: this.catalog && (id => this.catalog.price(id)) });
  }
  // The agents and models that the user can call with @ in a workspace, for the @ menu and for start().
  targets(workspaceId) {
    if (!this.planner || this.store.workspace(workspaceId).kind !== 'code') return [];
    return naming.targets({ workspaceId, candidates: this.overseerCandidates({ all: true }), agents: this.agents?.() || [],
      connections: this.connections().map(c => ({ ...c, kind: presets[c.preset]?.kind, cli: presets[c.preset]?.cli })) });
  }
  // The engineers that a message names. Names count only in the user's own conversation: not for a routine, and not in
  // the conversation of an engineer or a comparison copy.
  named(thread, workspace, text) {
    if (thread.worktree || thread.task != null || this.automation?.owns(thread.id) || !/(^|\s)@/.test(text)) return [];
    return naming.named(text, this.targets(thread.workspaceId), ref => fs.existsSync(path.join(workspace.path, ref)));
  }
  async startWithSkills(threadId, message) {
    const thread = this.store.thread(threadId);
    const base = this.store.workspace(thread.workspaceId);
    const worktree = thread.worktree;
    const workspace = { ...base, path: worktree || base.path };
    const target = this.skillTarget(thread.connectionId, thread.model);
    const refs = message.skills ?? [];
    if (!Array.isArray(refs) || refs.length > MAX_SKILL_SELECTION || refs.some(key => typeof key !== 'string' || key.length > 4096)) {
      throw new Error('Choose up to five skills per request.');
    }
    if (thread.planner || COMPACT.test(String(message.text || '').trim())) {
      throw new Error('Skill selections are available for regular messages.');
    }
    const selected = await this.skills.selected(workspace, target, [...new Set(refs)]);
    const current = this.store.thread(threadId);
    if (current.connectionId !== target.connectionId || current.model !== target.model ||
        current.workspaceId !== workspace.id || current.worktree !== worktree || current.planner) {
      throw new Error('The conversation changed. Check your skill selections and send again.');
    }
    const trial = message.trialId ? this.trials.validate(message.trialId, current, target) : null;
    if (target.route !== 'api' && target.route !== 'local') this.assertNoTasks(threadId);
    this.start(threadId, message, { selected, trial });
  }

  // Validation throws synchronously so the caller sees it; the run itself continues in the background.
  start(threadId, { text, images = [], files = [], editMessageId, artifact }, { selected = [], trial = null, ship = false } = {}) {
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
    if (this.automation?.usesWorkspace(thread.workspaceId) && !this.automation.owns(threadId)) {
      throw new Error('A routine is running in this workspace. Wait for it to finish or cancel it first.');
    }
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
    if (artifact && (editMessageId || COMPACT.test(text))) throw Error('Remove the artifact reference before editing or compacting.');
    // More work after Ship: the old conversation is in use again.
    if (thread.shipped) this.store.update(threadId, { shipped: null });
    const context = artifact ? artifactContext(thread, artifact) : null;
    // @path mentions of workspace files go with the message like attachments, read where they are.
    if (compact == null) for (const part of commands.mentions(text, workspace.path)) if (!attached.some(p => p.path === part.path)) attached.push(part);

    const named = compact == null && !ship ? this.named(thread, workspace, text) : [];
    if (named.length) {
      if (selected.length || trial) throw new Error('Remove the selected skill: a message that names agents cannot carry one.');
      if (!this.plannerRoute(thread.connectionId)) throw new Error(`${preset.name} cannot coordinate other agents. Choose Claude Code, Codex, an API model, or a local model for this conversation.`);
      this.assertNoTasks(threadId);
      if (!thread.planner) this.store.update(threadId, { planner: true, plannerTurn: true });
    }

    if (editMessageId) {
      this.assertNoTasks(threadId);
      const index = thread.messages.findIndex(m => m.id === editMessageId && m.role === 'user');
      if (index < 0) throw new Error('Message not found.');
      this.store.update(threadId, { messages: thread.messages.slice(0, index), ...dropSessions(index) });
    }
    const history = thread.messages.slice();
    const oneTurn = selected.length > 0 || !!trial;
    if (oneTurn && preset.kind === 'cli' && thread.sessionId && !thread.replay) {
      this.store.update(threadId, { catchUp: thread.catchUp ?? history.length });
    }
    const mentions = named.length ? named.map(({ ref, connectionId }) => ({ ref, connectionId })) : null;
    const user = this.store.append(threadId, { role: 'user', ...(context && { artifactLabel: context.label }), ...(mentions && { mentions }), parts: [...images.map(i => ({ type: 'image', mediaType: i.mediaType, data: i.data, name: i.name })), ...attached, ...(text ? [{ type: 'text', text }] : [])] });
    const draft = new Draft();
    if (preset.cli === 'claude') draft.onClaudeLimit = info => this.limits?.observeClaude?.(info);
    const controller = new AbortController();
    if (trial) trial.entry.state = 'running';
    this.runs.set(threadId, { controller, draft, startedAt: Date.now() });
    this.send('thread-changed', { threadId });
    this.send('run-state', { threadId, running: true, startedAt: this.runs.get(threadId).startedAt });
    this.execute({ threadId, thread, workspace, connection, preset, history, context, text, attached, draft, controller, userId: user.id, compact, selected, trial, oneTurn, named, ship });
  }

  async execute({ threadId, thread, workspace, connection, preset, history, context, text, attached = [], draft, controller, userId, compact = null, selected = [], trial, oneTurn, named = [], ship = false }) {
    // The handoff turn only writes: it is never an Overseer turn, and it gets no approval.
    if (ship) thread = { ...thread, planner: false, plannerTurn: false, mode: preset.kind !== 'cli' ? thread.mode : preset.cli === 'claude' || preset.agent ? 'default' : mapMode('read', preset) };
    const plain = ship || compact != null;
    // A file checkpoint before the model acts makes "Rewind code" possible. Folders outside Git have none.
    // Chats and projects are not code folders, so they get no checkpoints.
    const chat = workspace.kind === 'chats' || workspace.kind === 'project';
    const checkpoint = chat ? null : await git.snapshot(workspace.path).catch(() => null);
    if (checkpoint) this.store.patchMessage(threadId, userId, { checkpoint });
    // A /name file command or skill becomes its prompt text. The message shows what the user typed.
    const target = { connectionId: connection.id, model: thread.model, route: preset.cli || (connection.route === 'local' ? 'local' : 'api') };
    const options = this.skills && compact == null && text.startsWith('/')
      ? await this.skills.commandOptions(workspace, target).catch(() => ({ found: [] })) : {};
    if (this.skills && compact == null) {
      draft.skillUsage = new SkillUsage(this.skills.library, workspace, preset.cli);
      options.onSkill = command => {
        options.requested = command.path;
        const skill = options.found?.find(s => s.path === command.path);
        draft.skillUsage.note(skill || { kind: 'library', name: command.name });
      };
    }
    const expanded = ship ? shipPrompt : compact != null ? compactPrompt(compact) : await commands.expand(text, workspace.path, preset.cli, options).catch(() => null);
    if (expanded) text = expanded;
    if (named.length) text = `${await this.planner.brief(named, workspace.path)}\n\nThe message of the user:\n${text}`;
    if (expanded || named.length) this.store.patchMessage(threadId, userId, { prompt: text });
    const turn = { turn: userId, named };
    const ticker = this.ticker(threadId, draft);
    const finish = message => {
      const completed = !!message && !message.error && !message.stopped;
      if (trial) {
        this.trials.finish(trial.entry, completed);
        if (completed && this.trials.get(trial.entry.id, threadId)) message.skillTrial = { id: trial.entry.id, name: trial.entry.name };
      }
      if (message && oneTurn) delete message.native;
      return this.endRun(threadId, { thread, draft, ticker, message });
    };
    const isolatedId = oneTurn && preset.kind === 'cli' ? 'skill-turn-' + crypto.randomUUID() : null;

    try {
      if (context) text = context.text + '\n\nUser request\n' + text;
      const skillText = selected.map(skill => {
        draft.skillUsage.note(skill);
        const reference = preset.kind === 'cli' ? '\nSupporting files are in ' + skill.path + '.'
          : '\nUse orin__read_skill_file for supporting text if needed.';
        return `<skill name="${skill.name}">\n${skill.body}\n</skill>${reference}`;
      });
      if (trial) skillText.push(`<skill name="${trial.entry.name}">\n${trial.body}\n</skill>`);
      if (skillText.length) text = ['Use these explicitly selected skill instructions for this request.', ...skillText, text].join('\n\n');
      const transcript = this.store.thread(threadId).messages;
      const messages = oneTurn || context ? transcript.map(message => message.id === userId ? { ...message, prompt: text } : message) : transcript;
      const common = { thread, history: messages, draft, signal: controller.signal };
      // CLI agents get this message's attachment text and paths in the prompt; API models get every attachment through the transcript.
      const attachments = this.files ? await this.files.promptTexts(preset.kind === 'cli' ? [{ parts: attached }] : messages) : new Map();
      let result, saved, plannerTools = null;
      if (preset.kind === 'cli') {
        // Claude Code takes Orchestaff's instructions as a system prompt; other CLIs have no such option, so they go in the prompt.
        const claude = preset.cli === 'claude';
        // The Overseer (planner) gets Orchestaff's planner tools and none of its own edit tools. Claude Code: its file, edit,
        // and shell tools are disallowed. Codex: a read-only sandbox, only the planner connector, and a prompt rule
        // against shell reads (Codex can still read files with its shell; that is outside the planner's reading budget).
        let plannerServer = null;
        const codexPlanner = thread.planner && preset.cli === 'codex';
        if (thread.planner) {
          if (!this.planner) throw new Error('The Overseer is not available.');
          if (!claude && !codexPlanner) throw new Error('The Overseer plans on Claude Code, Codex, or an API or local model. Choose one of those models.');
          plannerServer = await this.planner.connector(await this.planner.ensure(threadId, turn), { codex: codexPlanner });
          common.thread = thread = claude ? { ...thread, tools: PLANNER_TOOLS, disallowed: PLANNER_DISALLOWED, allowed: PLANNER_ALLOWED } : { ...thread, mode: 'read' };
        }
        const screenServer = !plain && !ship && this.screen?.offered(thread, preset) ? await this.screen.connector(threadId) : null;
        const instructions = outputInstructions({ cli: preset.cli, planner: thread.planner, rules: thread.planner && this.planner.policy()?.prompt, compact: plain });
        const delivery = this.skills ? await this.skills.cli(workspace, preset.cli, thread.planner, draft.skillUsage, target) : {};
        if (isolatedId) common.thread = { ...thread, id: isolatedId, ephemeral: true, sessionId: null, catchUp: null, replay: history.length > 0 };
        const native = claude || preset.agent?.protocol === 'acp' || preset.cli === 'codex' || preset.cli === 'agy' || (preset.cli === 'copilot' && thread.mode === 'ask');
        const parts = messages.find(m => m.id === userId)?.parts || [];
        const images = native ? parts.filter(p => p.type === 'image' && IMAGE.test(p.mediaType)).map(({ mediaType, data }) => ({ mediaType, data })) : [];
        const pictures = native ? attached.filter(p => IMAGE.test(p.mediaType) && !p.mention) : [];
        for (const picture of pictures) {
          const file = await this.files.resolve(threadId, workspace.path, picture.path);
          const data = await fs.promises.readFile(file, 'base64');
          images.push({ mediaType: picture.mediaType, data });
        }
        const documents = attached.filter(p => !pictures.includes(p));
        const imageFallback = attachmentBlock(pictures, attachments, { paths: true });
        result = await cli.run({ ...common, preset, history, images, imageFallback, ...delivery, replayLimit: replayLimit(this.catalog?.find(thread.model)?.context || contextWindow(thread.model)), prompt: [claude ? '' : instructions, attachmentBlock(documents, attachments, { paths: true }), text].filter(Boolean).join('\n\n'), system: claude ? instructions : '', cwd: workspace.path,
          mcpServers: codexPlanner ? [plannerServer] : [...(CONNECTOR_CLIS.has(preset.cli) || preset.agent ? await this.mcp.cliConfigs(this.connectorSignIn(threadId, draft)) : this.mcp.enabledConfigs()), ...(plannerServer ? [plannerServer] : []), ...(screenServer ? [screenServer] : [])],
          onSession: id => { if (!isolatedId && id !== thread.sessionId) this.store.update(threadId, { sessionId: id, replay: false }); },
          approve: (request, source) => (ship ? { decision: Promise.resolve('deny'), cancel() {} } : this.ask(threadId, { server: preset.name, ...request }, source)),
          question: (request, source) => (ship ? { decision: Promise.resolve(null), cancel() {} } : this.question(threadId, { server: preset.name, ...request }, source)),
          background: claude && !isolatedId ? this.backgroundHooks(threadId, draft.skillUsage) : undefined });
        // The resumed session got its missed turns.
        if (!isolatedId && thread.catchUp != null) this.store.update(threadId, { catchUp: null });
        if (claude && !isolatedId && draft.loadedSkills && this.skills) try { this.skills.library.noteLoaded(workspace.id, 'claude', draft.loadedSkills, thread.model || ''); } catch {}
      } else {
        // A small local model misuses Orchestaff's own tools (a 0.5B model asked about 50 junk questions in a row), and their
        // text costs about 1,600 tokens of prompt on every first turn. Local models get only the connectors the user added.
        const local = connection.id === LOCAL_ID;
        // The Overseer on an API or local model gets only the planner tools (in process) and ask_user: Orchestaff gives an API
        // model no file or shell tools, so it cannot edit.
        if (thread.planner && !this.planner) throw new Error('The Overseer is not available.');
        plannerTools = thread.planner && compact == null ? await this.planner.apiTools(await this.planner.ensure(threadId, turn), controller.signal) : null;
        // API models get the workspace's skills: a catalog in the system prompt and two read-only tools. Local models get
        // none by default (decision D3): small models misuse tools; /name still works for them.
        const automatic = this.skills?.library.catalogEnabled(connection);
        const skillSet = this.skills && !thread.planner && !plain && (automatic || selected.length)
          ? await this.skills.api(workspace, { usage: draft.skillUsage, route: target.route, target, requested: options.requested, explicit: selected, automatic, window: this.catalog?.find(thread.model)?.context || contextWindow(thread.model) }).catch(() => null) : null;
        const tools = plain ? [] : plannerTools ? [...plannerTools.tools, ASK_TOOL] : [...await this.mcp.tools(this.connectorSignIn(threadId, draft)), ...(local ? [] : [ASK_TOOL, ...(this.files ? [WRITE_TOOL] : [])]), ...(skillSet?.tools || []), ...(!ship && this.screen?.offered(thread, preset) ? this.screen.tools(threadId, { pictures: !local && !this.catalog?.find(thread.model)?.textOnly }) : [])];
        const project = workspace.kind === 'project' ? await projects.apiContext(workspace) : null;
        const instructions = outputInstructions({ planner: thread.planner, rules: thread.planner && this.planner.policy()?.prompt, writeFile: tools.includes(WRITE_TOOL), compact: plain });
        const system = [instructions, this.store.data.preferences.systemPrompt, ...(thread.planner ? [] : [project?.instructions, skillSet?.catalog])].filter(Boolean).join('\n\n');
        const api = { ...common, attachments, apiKey: this.secrets.get(`key:${connection.id}`), system: system || undefined, reference: project?.reference || undefined, tools, callTool: this.toolCaller(threadId, tools, draft) };
        // A downloaded model needs the engine running with it. The thinking text shows while it loads into memory.
        const baseURL = local ? await this.local.engine.use(thread.model, { signal: controller.signal, onStatus: text => draft.write('thinking', `${text}\n`) }) : connection.baseURL || preset.baseURL;
        if (local) api.apiKey = this.local.engine.apiKey();
        else spend.check(this.store.data, connection);
        try { result = preset.kind === 'anthropic' ? await anthropic.run(api) : await openai.run({ ...api, baseURL }); }
        finally { if (local) this.local.engine.done(); else this.recordSpend(connection, thread.model, draft.turn); plannerTools?.close().catch(() => {}); }
      }
      const stopped = controller.signal.aborted;
      // A stopped summary is not a summary: it stays a normal reply, so later turns still see the full history.
      saved = finish(stopped && !draft.parts.length ? null : { parts: draft.final(), native: result?.native, ...(stopped ? { stopped: true } : compact != null ? { compact: true } : ship ? { ship: true } : {}) });
      this.afterReply(threadId, connection, preset, saved);
    } catch (error) {
      // A user stop is not a failure: keep whatever arrived and mark it stopped.
      if (controller.signal.aborted) finish(draft.parts.length ? { parts: draft.final(), stopped: true } : null);
      // A signed-out CLI gets a Sign in button on the error; after the sign-in the renderer sends the message again.
      else finish({ parts: draft.final(), error: error.message || String(error), ...(preset.kind === 'cli' ? cli.signInHint(preset.cli, error, connection.id) : {}) });
    } finally {
      if (isolatedId) cli.background(isolatedId)?.end();
    }
  }
  // Sends the live parts to the renderer at most every UPDATE_MS.
  ticker(threadId, draft) {
    let sent = -1;
    return setInterval(() => { if (draft.version !== sent) { sent = draft.version; this.send('run-update', { threadId, parts: draft.parts }); } }, UPDATE_MS);
  }
  // Resolves with the saved reply (or null) when the conversation's current run ends.
  done(threadId) { return this.runs.has(threadId) ? new Promise(resolve => this.waiting.set(threadId, [...(this.waiting.get(threadId) || []), resolve])) : Promise.resolve(null); }
  recordSkills(draft, message) {
    if (message && draft.skillUsage) {
      try {
        const uses = draft.skillUsage.collect(message.parts);
        if (uses.length) { message.usedSkills = uses; this.send('skills-changed', {}); }
      } catch (error) { this.skills.library.warning = `Could not record skill use. ${error.message}`; }
    }
  }
  // Ends a run and saves its reply (or nothing, for a stop before any output).
  endRun(threadId, { thread, draft, ticker, message }) {
    clearInterval(ticker);
    const startedAt = this.runs.get(threadId)?.startedAt;
    this.runs.delete(threadId);
    if (thread.planner) this.planner?.replyEnded(threadId); // its engineer stops with the reply
    const now = this.store.data.threads.find(t => t.id === threadId);
    if (now?.plannerTurn && !this.planner?.unfinished(now.runId)) this.store.update(threadId, { planner: false, plannerTurn: false });
    this.decisions.endWhere(entry => entry.threadId === threadId, 'run-ended');
    this.recordUsage(thread, draft.turn);
    this.recordSkills(draft, message);
    const saved = message && this.store.append(threadId, { role: 'assistant', connectionId: thread.connectionId, model: thread.model, ...(draft.suggestions.length ? { suggestions: draft.suggestions } : {}), ...(startedAt ? { duration: Date.now() - startedAt } : {}), ...(draft.usage || draft.turn ? { usage: { ...(draft.usage ? { used: draft.usage.used, window: draft.usage.window || contextWindow(thread.model) } : {}), ...(draft.turn ? { turn: draft.turn } : {}) } } : {}), ...message });
    this.send('thread-changed', { threadId });
    this.send('run-state', { threadId, running: false, messageId: saved?.id, error: message?.error });
    for (const resolve of this.waiting.get(threadId) || []) resolve(saved || null);
    this.waiting.delete(threadId);
    return saved;
  }
  // Optional short helper requests provide up to three suggestions.
  // Suggestions from a local model would load it again and take minutes on a small Mac, so they are skipped.
  afterReply(threadId, connection, preset, saved) {
    if (saved && !saved.stopped && !saved.error && !saved.compact && !saved.ship && connection.id !== LOCAL_ID && !preset.agent && !['copilot', 'agy'].includes(preset.cli) && this.store.data.preferences.suggestReplies) this.suggestReplies(threadId, connection, preset, saved).catch(() => {});
  }

  // Claude Code keeps its process while background tasks run (claude-session.js). The renderer shows the tasks,
  // and a turn that the CLI starts when a task ends becomes a new reply with a note.
  backgroundHooks(threadId, usage) {
    return {
      onTasks: tasks => {
        if (tasks.length) this.tasks.set(threadId, tasks.map(t => ({ ...t }))); else this.tasks.delete(threadId);
        this.send('tasks', { threadId, tasks: this.tasks.get(threadId) || [] });
      },
      onWake: ({ notices, checkIn }) => this.wake(threadId, notices, checkIn, usage),
      onCap: ({ count, checkIns, hours }) => this.note(threadId, `Orchestaff stopped check-ins after ${checkIns} ${checkIns === 1 ? 'check-in' : 'check-ins'} (about ${hours} h) with no message from you. ${count === 1 ? 'The background task keeps running' : `${count} background tasks keep running`}; stop ${count === 1 ? 'it' : 'them'} above the message box, or send a message to start check-ins again.`)
    };
  }
  wake(threadId, notices, checkIn = false, usage) {
    if (!this.store.data.threads.some(t => t.id === threadId)) return null;
    const thread = this.store.thread(threadId);
    const { connection, preset } = this.resolve(thread.connectionId);
    const draft = new Draft();
    if (preset.cli === 'claude') draft.onClaudeLimit = info => this.limits?.observeClaude?.(info);
    draft.skillUsage = usage?.background();
    const woke = { notices: notices.slice(0, 5), ...(checkIn ? { checkIn: true } : {}) };
    // The user's next message is being prepared (its run exists, the CLI has not received it): this reply is saved
    // first, without live display, and that message's turn waits for it.
    if (this.runs.has(threadId)) {
      return { draft, mode: thread.mode, onSession() {}, approve: () => ({ decision: Promise.resolve('deny'), cancel() {} }), question: () => ({ decision: Promise.resolve(null), cancel() {} }),
        settle: error => {
          this.recordUsage(thread, draft.turn);
          if (!draft.parts.length && !error) return;
          const message = { role: 'assistant', connectionId: thread.connectionId, model: thread.model, parts: draft.final(), woke, ...(error ? { error: error.message || String(error) } : {}) };
          this.recordSkills(draft, message);
          this.store.append(threadId, message);
          this.send('thread-changed', { threadId });
        } };
    }
    const controller = new AbortController();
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
  // Adds a turn to the usage log, also when it was stopped or failed. Only an API connection has a cost.
  recordUsage({ connectionId, model, workspaceId }, turn) {
    if (!turn) return;
    const api = this.store.data.connections.find(c => c.id === connectionId);
    usageLog.record(this.store.data, { connectionId, model, workspaceId, name: api?.name || presets[connectionId]?.name, turn, billed: !!api, usd: api ? spend.cost(turn, this.catalog?.find(model)) : null });
    this.store.save();
  }
  // A user-requested, isolated turn. No conversation, connector, or planner session is resumed.
  async draftSkill(threadId, messageId) {
    const thread = this.store.thread(threadId);
    const { connection, preset } = this.resolve(thread.connectionId);
    const prompt = promptFor(thread, messageId), model = thread.model;
    const controller = new AbortController(), signal = AbortSignal.any([controller.signal, AbortSignal.timeout(180000)]);
    this.helpers.add(controller);
    const draft = new Draft();
    try {
      if (preset.kind === 'cli') {
        if (preset.cli !== 'agy' && !preset.agent) return unwrap(await cli.complete({ preset, model, prompt, signal }));
        const fs = require('node:fs');
        const cwd = fs.mkdtempSync(path.join(require('node:os').tmpdir(), 'orin-draft-'));
        try {
          await cli.run({ preset, thread: { model, mode: preset.agent ? 'default' : 'read' }, cwd, prompt, signal, history: [], mcpServers: [], draft, onSession() {} });
        } finally { fs.rmSync(cwd, { recursive: true, force: true }); }
      } else {
        const local = connection.id === LOCAL_ID;
        if (!local) spend.check(this.store.data, connection);
        const baseURL = local ? await this.local.engine.use(model, { signal, onStatus() {} }) : connection.baseURL || preset.baseURL;
        try {
          const api = { thread: { model }, signal, draft, baseURL, apiKey: local ? this.local.engine.apiKey() : this.secrets.get(`key:${connection.id}`),
            history: [{ role: 'user', parts: [{ type: 'text', text: prompt }] }], tools: [], callTool: () => { throw new Error('Drafting does not use tools.'); } };
          await (preset.kind === 'anthropic' ? anthropic : openai).run(api);
        } finally { if (local) this.local.engine.done(); else this.recordSpend(connection, model, draft.turn); }
      }
      signal.throwIfAborted();
      return unwrap(draft.parts.filter(p => p.type === 'text').map(p => p.text).join('\n'));
    } finally { this.recordUsage({ ...thread, model }, draft.turn); this.helpers.delete(controller); }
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
    this.decisions.endWhere(entry => entry.threadId === threadId, 'stopped');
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
      signIn: server => this.ask(threadId, { kind: 'sign-in', server: server.name, name: 'sign-in', tool: 'Sign in', input: server.url, choices: ['allow', 'deny'] }).decision.then(answer => answer !== 'deny'),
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
        const answers = await this.question(threadId, { callId, server: 'Orchestaff', questions }, 'api').decision;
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
      // Planner tools are Orchestaff's own (the run's plan, engineers, and reads of the run branch): no approval, as on Claude Code.
      if (tool.call) {
        try { const result = await tool.call(input, callId); draft.toolResult(callId, result); return result; }
        catch (error) { const result = { output: error.message, isError: true }; draft.toolResult(callId, result); return result; }
      }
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
  // Context derived from main's own records (never model text) for pending decision cards and notices.
  requestContext(threadId, { origin, protocolCwd, protocolCwdLabel, omitCwd = false }) {
    const thread = this.store.thread(threadId);
    let workspace = null;
    if (thread?.workspaceId) {
      if (Array.isArray(this.store.data?.workspaces)) workspace = this.store.data.workspaces.find(w => w.id === thread.workspaceId) || null;
      else try { workspace = this.store.workspace?.(thread.workspaceId) || null; } catch {}
    }
    const rawRunCwd = thread?.worktree || workspace?.path;
    const runCwd = typeof rawRunCwd === 'string' && path.isAbsolute(rawRunCwd) ? rawRunCwd : undefined;
    let cwd, cwdLabel, cwdOutside = false;
    if (origin === 'cli' && !omitCwd) {
      if (typeof protocolCwd === 'string' && protocolCwd.length > 0) {
        if (path.isAbsolute(protocolCwd)) {
          cwd = protocolCwd;
          cwdLabel = 'command';
          cwdOutside = isOutsideFolder(cwd, runCwd);
        }
        // Relative protocol cwd has no guaranteed resolution rule: send no cwd and never label run root as 'command'.
      } else if (runCwd) {
        cwd = runCwd;
        cwdLabel = 'start';
      }
    }
    const wsName = cleanName(workspace?.name);
    let owner;
    if (thread?.task != null && thread?.runId) {
      const run = this.planner?.runs?.get?.(thread.runId);
      const task = run?.tasks?.find(t => t.n === thread.task);
      const title = cleanName(task?.title || thread.title || `Task ${thread.task}`);
      const agent = cleanName(task?.name || task?.agent || task?.engineer?.label);
      owner = { kind: 'engineer', title, ...(agent ? { agent } : {}), ...(wsName ? { workspace: wsName } : {}) };
    } else if (thread?.automation?.routineId) {
      const routine = this.automation?.automation?.get?.('routines', thread.automation.routineId);
      const execution = thread.automation.executionId ? this.automation?.log?.get?.(thread.automation.executionId) : null;
      const agentId = execution?.delegation?.agentId || execution?.agentId || routine?.agentId;
      const agentRec = agentId ? this.automation?.automation?.get?.('agents', agentId) : null;
      const title = cleanName(routine?.name || thread.title || 'Routine');
      const agent = cleanName(agentRec?.name);
      owner = { kind: 'routine', title, ...(agent ? { agent } : {}), ...(wsName ? { workspace: wsName } : {}) };
    } else {
      owner = { kind: 'chat', title: cleanName(thread?.title || 'Conversation'), ...(wsName ? { workspace: wsName } : {}) };
    }
    const ctx = this.decisionContext(threadId);
    const engineerDeadline = this.planner?.deadline?.(threadId);
    const deadlines = [ctx.expiresAt, engineerDeadline].filter(Number.isFinite);
    const endsAt = deadlines.length ? Math.min(...deadlines) : undefined;
    return { ctx, origin, cwd, cwdLabel, cwdOutside, owner, endsAt };
  }
  // One approval flow for MCP calls and CLI permission prompts. A tool the user always allowed in this thread passes at once.
  // Returns { decision, cancel, auto? }; cancel denies and removes the request, for example when the CLI withdraws it.
  // grant: false means that the tool name is not certain, so no stored grant answers for it.
  // An MCP tool is remembered by connector id and revision, not by its display name: two connectors with one name, or a
  // connector edited to run something else, ask again. CLI permission prompts have no connector id and keep the old key.
  // source comes from the in-process call site, outside the adapter's request fields.
  ask(threadId, { name, serverId, revision, choices: requestedChoices, hasDetail: reportedDetail, detailNote, locations, diffs, contentText, truncated, cwd: protocolCwd, cwdLabel: protocolCwdLabel, noCwd = false, owner: _owner, detail: _detail, endsAt: _endsAt, cwdOutside: _cwdOutside, origin: _origin, grant, ...request }, source = 'cli') {
    if (this.runs.get(threadId)?.controller.signal.aborted) return { decision: Promise.resolve('deny'), cancel() {} };
    const connection = this.store.thread(threadId).connectionId;
    name = serverId ? `${connection}:mcp:${serverId}@${revision || ''}:${name}` : `${connection}:${request.server || ''}:${name}`;
    const isSignIn = request.kind === 'sign-in';
    const baseChoices = isSignIn ? ['allow', 'deny'] : VALID_CHOICES;
    const choices = Array.isArray(requestedChoices) ? baseChoices.filter(c => requestedChoices.includes(c)) : baseChoices;
    const knownTool = Boolean(serverId || (request.tool && !isSignIn));
    const detail = typeof reportedDetail === 'boolean'
      ? reportedDetail
      : hasInputDetail(request.input, request.description, { knownTool });
    const { ctx, origin, cwd, cwdLabel, cwdOutside, owner, endsAt } = this.requestContext(threadId, {
      origin: isSignIn ? 'sign-in' : serverId ? 'mcp' : source,
      protocolCwd, protocolCwdLabel, omitCwd: noCwd === true
    });
    if (!isSignIn && grant !== false && (this.store.thread(threadId).allowedTools || []).includes(name)) {
      const expired = endsAt !== undefined && this.decisions.now() >= endsAt;
      return { decision: Promise.resolve(expired ? 'deny' : 'allow'), auto: true, cancel() {} };
    }
    const payload = {
      ...request,
      ...(Array.isArray(locations) ? { locations } : {}),
      ...(Array.isArray(diffs) ? { diffs } : {}),
      ...(typeof contentText === 'string' && contentText ? { contentText } : {}),
      ...(typeof truncated === 'string' && truncated ? { truncated } : {}),
      ...(typeof detailNote === 'string' && detailNote ? { detailNote } : {}),
      ...(cwd ? { cwd, cwdLabel } : {}),
      ...(cwdOutside ? { cwdOutside: true } : {}),
      owner,
      origin,
      choices,
      detail,
      ...(endsAt !== undefined ? { endsAt } : {})
    };
    const pending = this.decisions.open({ kind: 'approval', threadId, request: payload, fallback: 'deny',
      settle: answer => (choices.includes(answer) ? answer : 'deny'), ...ctx });
    const decision = pending.decision.then(answer => {
      const allowed = this.store.thread(threadId).allowedTools || [];
      if (answer === 'always' && choices.includes('always') && !allowed.includes(name)) { this.store.update(threadId, { allowedTools: [...allowed, name] }); this.audit('always-allowed', { thread: threadId, grant: name }); }
      return answer;
    });
    return { decision, cancel: pending.cancel };
  }
  // Scheduled runs have no person watching: their requests carry the execution and its unattended policy.
  decisionContext(threadId) { return this.automation?.decisionContext?.(threadId) || {}; }
  // Questions from the model: Claude Code's AskUserQuestion, Codex user input requests, and the ask_user tool of API runs.
  // Resolves to { [question id]: [answer, …] }, or null when the user skips or the run ends.
  question(threadId, { questions, cwd: _cwd, cwdLabel: _cwdLabel, cwdOutside: _cwdOutside, noCwd = false, owner: _owner, endsAt: _endsAt, origin: _origin, ...request }, source = 'cli') {
    if (this.runs.get(threadId)?.controller.signal.aborted) return { decision: Promise.resolve(null), cancel() {} };
    const { questions: normalized, droppedQuestions } = normalizeQuestionBatch(questions);
    const { ctx, origin, cwd, cwdLabel, owner, endsAt } = this.requestContext(threadId, { origin: source, omitCwd: noCwd === true });
    const payload = { questions: normalized, ...(droppedQuestions ? { droppedQuestions } : {}), ...request, ...(cwd ? { cwd, cwdLabel } : {}), owner, origin, ...(endsAt !== undefined ? { endsAt } : {}) };
    const { decision, cancel } = this.decisions.open({ kind: 'question', threadId, request: payload, fallback: null,
      settle: answers => {
        if (answers === null) return null;
        const valid = validAnswers(normalized, answers);
        if (!valid) throw Object.assign(new Error('Answer every question, or skip.'), { reject: true });
        return valid;
      }, ...ctx });
    return { decision, cancel };
  }
  // The user's answer to an approval or question. Returns false when the request was already settled.
  answer(approvalId, decision) { return this.decisions.resolve(approvalId, decision); }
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

module.exports = { Runner, outputInstructions, mapMode, switchSessions, ASK_TOOL, WRITE_TOOL, normalizeQuestions, normalizeQuestionBatch, validAnswers };
