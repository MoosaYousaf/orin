const fs = require('node:fs');
const path = require('node:path');
const http = require('node:http');
const crypto = require('node:crypto');
const { EventEmitter } = require('node:events');
const { McpServer } = require('@modelcontextprotocol/sdk/server/mcp.js');
const { StreamableHTTPServerTransport } = require('@modelcontextprotocol/sdk/server/streamableHttp.js');
const { z } = require('zod');
const worktree = require('./worktree');
const git = require('./git');
const overseer = require('./overseer');
const { textOf } = require('./providers/transcript');
const { writeJson } = require('./atomic');

// Overseer phase 2 (docs/superpowers/specs/2026-12-07-overseer-planner-design.md): a planner model that cannot edit files
// sends tasks to engineer models, each in its own git worktree. Delegation is enforced, not requested: the planner has
// no edit, write, shell, or file tools of its own (PLANNER_DISALLOWED), only Orin's tools below, and its own reading has
// a small budget. It names a strength; Orin picks the engineer model.

// Orin's planner tools run without a permission prompt in every access mode (non-Ask modes refuse prompts).
const PLANNER_ALLOWED = ['mcp__orin'];
const PLANNER_DISALLOWED = ['Edit', 'Write', 'MultiEdit', 'NotebookEdit', 'Bash', 'Read', 'Grep', 'Glob', 'LS', 'Task', 'WebFetch'];
const DEFAULTS = { week: 20, plannerRead: 200000, top: 2, dispatches: 25, engineerMinutes: 20 };
const RANK = { fast: 0, mid: 1, top: 2 };
const SUMMARY_MAX = 6000, READ_MAX = 40000, SEARCH_MAX = 8000, BODY_MAX = 4 * 1024 * 1024;
// Loopback responses: never cached, never sniffed as another content type.
const HEADERS = { 'Cache-Control': 'no-store', 'X-Content-Type-Options': 'nosniff' };
const newToken = () => crypto.randomBytes(24).toString('hex');

const PLANNER_PROMPT = `You are the planner (Orin's Overseer) of this coding task. Facts about your role:
- You do not edit, write, or run anything. Engineers make every change.
- Your own reading budget is small: read_file and search cost it. Engineers have large budgets on other plans, so send exploration to an engineer too ("Find every place that…, report paths and line numbers").
- dispatch sends one task to one engineer and returns its summary, diff, and the run ledger. Give each task: what to do, acceptance checks, and the files it may change. Engineers do not see this conversation.
- strength: "fast" for searches, mechanical edits, and small fixes; "mid" for normal features and debugging; "top" only for the hardest design or debugging, with a reason. Top tasks are rationed.
- Review each diff. If it is wrong, dispatch a follow-up (followup_of) with your review notes. If it is right, merge it.
Work: 1) write_plan with the goal, steps, and decisions. 2) dispatch, review, merge, task by task. 3) finish with a summary. The user then applies or discards the result.`;

// Codex has a shell even in its read-only sandbox, so a Codex planner gets this rule too.
const CODEX_PLANNER_RULE = 'Your sandbox is read-only. Do not run shell commands, and do not read files with the shell: use read_file and search, or dispatch an engineer. Shell reads skip the reading budget and waste your plan.';
const TOOL_MS = 45 * 60 * 1000; // a dispatch waits for a whole engineer run

// The token stays in memory: a restart pauses the run, and the next planner turn gets a new token. The file is private (0600).
// A changed file is allowed when it is a listed file or inside a listed folder ("src/" or "src").
const allowed = (list, file) => list.some(entry => { const e = entry.replace(/^\.\//, '').replace(/\/+$/, ''); return file === e || file.startsWith(`${e}/`); });
const save = run => { const { token, ...rest } = run; writeJson(path.join(run.dir, 'run.json'), rest); };
function weekUse(reading) {
  if (!reading?.windows?.length) return null;
  const windows = reading.windows.filter(w => /week|seven_day/i.test(`${w.id} ${w.label}`) || (w.id === 'secondary' && !w.label));
  if (!windows.length) return null;
  return overseer.planUse({ ...reading, windows: windows.map(w => ({ ...w, id: 'week' })),
    status: reading.status === 'exhausted' ? 'available' : reading.status });
}

class Planner {
  constructor({ store, runner, limits, dir, send = () => {}, removeThread = () => {} }) {
    Object.assign(this, { store, runner, limits, dir, send, removeThread });
    this.runs = new Map(); // id -> run
    this.server = null;
    this.port = 0;
    this.live = new Map(); // run id -> engineer thread id that runs now
    this.starting = new Set(); // run ids with a dispatch in progress
    fs.mkdirSync(dir, { recursive: true });
    for (const id of fs.readdirSync(dir)) {
      try { const run = JSON.parse(fs.readFileSync(path.join(dir, id, 'run.json'), 'utf8')); if (run.state === 'running') run.state = 'paused'; delete run.token; this.runs.set(run.id, run); } catch {}
    }
  }

  view(run) {
    const { token, ...rest } = run;
    return rest;
  }
  list(threadId) { return [...this.runs.values()].filter(r => !threadId || r.threadId === threadId).map(r => this.view(r)); }
  changed(run) { save(run); this.send('planner', this.view(run)); }

  // The run of a planner conversation: the open one, or a new one from the workspace's current commit.
  async ensure(threadId) {
    const thread = this.store.thread(threadId);
    const open = thread.runId && this.runs.get(thread.runId);
    if (open && ['running', 'paused'].includes(open.state)) { open.state = 'running'; open.token = newToken(); this.changed(open); return open; }
    const workspace = this.store.workspace(thread.workspaceId);
    if (workspace.kind !== 'code') throw new Error('Planner mode needs a code workspace.');
    const id = crypto.randomUUID().slice(0, 8);
    const dir = path.join(this.dir, id);
    const git = await worktree.startRun(workspace.path, path.join(dir, 'work'), id).catch(error => { throw new Error(`Planner mode needs a git repository with at least one commit (${error.message.split('\n')[0]}).`); });
    const start = {};
    for (const cli of ['claude', 'codex', 'copilot']) if (this.limits?.supports(cli)) start[cli] = weekUse(await this.limits.get(cli).catch(() => null));
    const run = { id, dir, threadId, workspaceId: workspace.id, token: newToken(), state: 'running', createdAt: Date.now(),
      ...git, plan: '', tasks: [], limits: { ...DEFAULTS }, start, used: { plannerRead: 0, top: 0 }, merged: [] };
    this.runs.set(id, run);
    this.store.update(threadId, { runId: id });
    this.changed(run);
    return run;
  }

  // The connector entry that gives a planner run its tools. The token goes in a header, which the CLI gets in a private file.
  // Codex: its planner tools run without a prompt in the read-only sandbox, and a call may wait for a whole engineer run.
  async connector(run, { codex = false } = {}) {
    await this.listen();
    return { id: 'orin-planner', name: 'orin', transport: 'http', url: `http://127.0.0.1:${this.port}/mcp`, headers: { Authorization: `Bearer ${run.token}` }, oauth: false, enabled: true,
      ...(codex ? { approve: true, toolTimeout: TOOL_MS / 1000 } : {}) };
  }

  // The planner tools for an API or local planner model, in process (no HTTP, no token). A stopped reply stops the engineer,
  // as a closed request does for a CLI planner. close() ends the client and the server.
  async apiTools(run, signal) {
    const { Client } = require('@modelcontextprotocol/sdk/client/index.js');
    const { InMemoryTransport } = require('@modelcontextprotocol/sdk/inMemory.js');
    const req = new EventEmitter();
    const onAbort = () => req.emit('close');
    signal?.addEventListener('abort', onAbort, { once: true });
    const server = this.tools(run, req);
    const [serverSide, clientSide] = InMemoryTransport.createLinkedPair();
    await server.connect(serverSide);
    const client = new Client({ name: 'orin-planner', version: '1' });
    await client.connect(clientSide);
    const { tools } = await client.listTools();
    const call = async (name, args) => {
      const result = await client.callTool({ name, arguments: args || {} }, undefined, { timeout: TOOL_MS });
      return { output: (result.content || []).map(c => (c.type === 'text' ? c.text : `[${c.type}]`)).join('\n'), isError: !!result.isError };
    };
    return {
      tools: tools.map(t => ({ qualified: `orin__${t.name}`, server: 'Orin', name: t.name, description: t.description || '', inputSchema: t.inputSchema || { type: 'object', properties: {} }, call: input => call(t.name, input) })),
      close: async () => { signal?.removeEventListener('abort', onAbort); await client.close().catch(() => {}); await server.close().catch(() => {}); }
    };
  }

  listen() {
    if (this.server) return this.ready;
    // An internal error returns a fixed text; the message can hold paths or provider details.
    this.server = http.createServer((req, res) => {
      for (const [name, value] of Object.entries(HEADERS)) res.setHeader(name, value);
      this.handle(req, res).catch(() => { if (!res.headersSent) { res.writeHead(500); res.end('Internal error.'); } });
    });
    this.ready = new Promise(resolve => this.server.listen(0, '127.0.0.1', () => { this.port = this.server.address().port; resolve(); }));
    return this.ready;
  }
  close() { this.server?.close(); this.server = null; }

  async handle(req, res) {
    // Loopback only, a run token, and no browser origin: a web page cannot call these tools.
    const token = String(req.headers.authorization || '').replace(/^Bearer /, '');
    const run = token.length === 48 ? [...this.runs.values()].find(r => r.token && crypto.timingSafeEqual(Buffer.from(r.token), Buffer.from(token))) : null;
    if (req.headers.origin || !run || new URL(req.url, 'http://x').pathname !== '/mcp') { res.writeHead(403); res.end(); return; }
    const chunks = [];
    let size = 0;
    for await (const chunk of req) {
      size += chunk.length;
      if (size > BODY_MAX) { res.writeHead(413); res.end(); req.destroy(); return; }
      chunks.push(chunk);
    }
    const body = Buffer.concat(chunks).toString('utf8');
    const server = this.tools(run, req);
    const transport = new StreamableHTTPServerTransport({ sessionIdGenerator: undefined, enableJsonResponse: true });
    res.on('close', () => { transport.close(); server.close(); });
    await server.connect(transport);
    await transport.handleRequest(req, res, body ? JSON.parse(body) : undefined);
  }

  ledger(run) {
    const plans = Object.entries(run.start).map(([cli, start]) => {
      const now = weekUse(this.limits?.cache?.get(cli));
      if (now == null) return `${cli} week unknown`;
      return `${cli} week ${now}% (${start == null ? 'start unknown' : 'run +' + Math.max(0, now - start)})`;
    });
    const share = Math.round((run.used.plannerRead / run.limits.plannerRead) * 100);
    return `Ledger: planner reading ${share}% of its budget; top tasks ${run.used.top}/${run.limits.top}; dispatches ${run.tasks.length}/${run.limits.dispatches}; ${plans.join(', ') || 'no plan readings'}.`;
  }
  runGrowth(run, readings = this.limits?.cache) {
    // Keep the largest observed increase across refresh failures, resets and pause/resume.
    let growth = run.used.week ?? null;
    for (const [cli, start] of Object.entries(run.start)) {
      const now = weekUse(readings?.get(cli));
      if (now == null) continue;
      if (start == null) { run.start[cli] = now; continue; }
      growth = Math.max(growth ?? 0, now - start);
    }
    if (growth != null) run.used.week = growth;
    return growth;
  }
  text(run, value) { return { content: [{ type: 'text', text: `${value}\n\n${this.ledger(run)}` }] }; }
  fail(run, message) { return { isError: true, content: [{ type: 'text', text: `${message}\n\n${this.ledger(run)}` }] }; }

  tools(run, req) {
    const server = new McpServer({ name: 'orin', version: '1' });
    const guard = fn => async args => {
      if (run.state !== 'running') return this.fail(run, `The run is ${run.state}.`);
      try { return await fn(args); } catch (error) { return this.fail(run, error.message || String(error)); }
    };
    server.registerTool('write_plan', { description: 'Save the plan: goal, steps, decisions. The user sees it.', inputSchema: { plan: z.string() } },
      guard(async ({ plan }) => { run.plan = plan.slice(0, 50000); fs.writeFileSync(path.join(run.dir, 'plan.md'), run.plan); this.changed(run); return this.text(run, 'Plan saved.'); }));
    server.registerTool('dispatch', {
      description: 'Send one task to one engineer and wait for it. Orin picks the cheapest model of the strength with plan room. Returns the summary, the diff, and the ledger.',
      inputSchema: { title: z.string(), task: z.string(), checks: z.string().optional(), files: z.array(z.string()).optional(), strength: z.enum(['fast', 'mid', 'top']), reason: z.string().optional(), followup_of: z.number().int().optional() }
    }, guard(args => this.dispatch(run, args, req)));
    server.registerTool('status', { description: 'The tasks and the ledger.', inputSchema: {} },
      guard(async () => this.text(run, run.tasks.map(t => `${t.n}. ${t.title} — ${t.status}${t.engineer ? ` (${t.engineer.label})` : ''}${t.merged ? ', merged' : ''}`).join('\n') || 'No tasks yet.')));
    server.registerTool('merge', { description: 'Merge a reviewed task into the run branch.', inputSchema: { task: z.number().int() } },
      guard(async ({ task }) => {
        const t = run.tasks.find(x => x.n === task);
        if (!t?.commit) throw new Error(`Task ${task} has no change to merge.`);
        if (t.outside?.length) throw new Error(`Task ${task} changed files outside its allowed list: ${t.outside.join(', ')}. Dispatch a follow-up that undoes them.`);
        const result = await worktree.merge(run, t.branch);
        if (!result.merged) return this.fail(run, `Merge conflict in: ${result.conflicts.join(', ') || result.error}. Dispatch a fix task.`);
        t.merged = true; this.changed(run);
        return this.text(run, `Task ${task} merged.`);
      }));
    server.registerTool('read_file', { description: 'Read a file of the run branch. Costs planner budget.', inputSchema: { path: z.string() } },
      guard(async ({ path: file }) => {
        // Links out of the worktree are refused, and the read stops at READ_MAX bytes.
        return this.spend(run, await git.readContained(run.integration, file, READ_MAX));
      }));
    server.registerTool('search', { description: 'git grep in the run branch. Costs planner budget.', inputSchema: { query: z.string() } },
      guard(async ({ query }) => this.spend(run, (await git.git(run.integration, ['grep', '-n', '-I', '--max-count=20', '-F', '-e', query]).catch(() => 'No matches.')).slice(0, SEARCH_MAX))));
    server.registerTool('finish', { description: 'End the run with a summary. The user then applies or discards the result.', inputSchema: { summary: z.string() } },
      guard(async ({ summary }) => {
        run.summary = summary.slice(0, 10000);
        const head = (await git.git(run.integration, ['rev-parse', 'HEAD'])).trim();
        run.result = await worktree.diff(run.integration, run.base, head);
        run.state = 'finished'; this.changed(run);
        return this.text(run, 'Run finished. The user decides whether to apply it.');
      }));
    return server;
  }

  spend(run, text) {
    // The whole read must fit in what is left; a read never takes the budget past its limit.
    const bytes = Buffer.byteLength(text), left = run.limits.plannerRead - run.used.plannerRead;
    if (bytes > left) throw new Error(`Planner reading budget used. Send this exploration to an engineer with dispatch (strength "fast"). This read needs ${bytes} bytes; ${Math.max(0, left)} are left.`);
    run.used.plannerRead += bytes;
    this.changed(run);
    const warn = run.used.plannerRead >= run.limits.plannerRead * 0.8 ? '\n\n[Planner reading budget is above 80%. Send further reading to engineers.]' : '';
    return this.text(run, text + warn);
  }

  // Recheck policy and plan room on follow-ups as well as new tasks. Unknown usage
  // is opt-in and ranks after every eligible measured or non-subscription model.
  async pick(strength, plannerCli, run, follow) {
    const list = this.runner.overseerCandidates();
    const readings = new Map();
    const clis = new Set([...Object.keys(run?.start || {}), ...list.map(c => c.cli).filter(Boolean)]);
    await Promise.all([...clis].map(async cli => {
      readings.set(cli, this.limits?.supports(cli) ? await this.limits.get(cli).catch(() => null) : null);
    }));
    if (run && this.runGrowth(run, readings) >= run.limits.week) {
      this.changed(run);
      throw new Error(`The run used ${run.limits.week}% of a weekly plan. Finish now.`);
    }
    const allowUnknown = this.store?.data.preferences.overseer?.allowUnknownUsage === true;
    const eligible = [];
    for (const c of list) {
      if (follow && (c.model !== follow.model || c.connectionId !== follow.connectionId)) continue;
      if (!follow && RANK[c.tier] < RANK[strength]) continue;
      const reading = readings.get(c.cli);
      const use = c.cli ? overseer.planUse(reading, c.model) : 0;
      if (use == null ? !allowUnknown || reading?.blocked : use >= 90) continue;
      eligible.push({ c, use });
    }
    eligible.sort((a, b) => (a.use == null) - (b.use == null) || RANK[a.c.tier] - RANK[b.c.tier]
      || (a.c.cli === plannerCli) - (b.c.cli === plannerCli) || a.use - b.use || (a.c.price ?? 0) - (b.c.price ?? 0));
    return eligible[0]?.c ?? null;
  }

  // One task at a time per run. The slot is taken before the first await, so two calls at once cannot both start.
  async dispatch(run, args, req) {
    if (this.live.has(run.id) || this.starting.has(run.id)) throw new Error('An engineer is already working. v1 runs one task at a time.');
    this.starting.add(run.id);
    try { return await this.dispatchTask(run, args, req); } finally { this.starting.delete(run.id); }
  }

  async dispatchTask(run, args, req) {
    const follow = args.followup_of != null ? run.tasks.find(t => t.n === args.followup_of) : null;
    if (args.followup_of != null && !follow) throw new Error(`Task ${args.followup_of} does not exist.`);
    if (!follow && run.tasks.length >= run.limits.dispatches) throw new Error('The run reached its dispatch limit. Finish, or ask the user to raise it.');
    if (this.runGrowth(run) >= run.limits.week) throw new Error(`The run used ${run.limits.week}% of a weekly plan. Finish now.`);
    if (args.strength === 'top' && !follow) {
      if (!args.reason) throw new Error('A top task needs a reason.');
      if (run.used.top >= run.limits.top) throw new Error(`The run used its ${run.limits.top} top tasks. Use "mid", or split the task.`);
    }
    const planner = this.store.thread(run.threadId);
    const plannerCli = this.runner.resolve(planner.connectionId).preset.cli;
    const engineer = await this.pick(args.strength, plannerCli, run, follow?.engineer);
    if (!engineer) throw new Error('No eligible engineer has confirmed plan room. Check model access and plan usage in Overseer settings.');
    let task = follow;
    if (!task) {
      const n = run.tasks.length + 1;
      const branch = await worktree.startTask(run, n);
      const mode = planner.baseMode ?? planner.mode;
      const thread = this.store.addThread(run.workspaceId, { title: `Task ${n}: ${args.title}`.slice(0, 64), connectionId: engineer.connectionId, model: '', effort: '', mode, worktree: branch.worktree, runId: run.id, task: n });
      // The engineer gets the planner's access mode or does not start: a failed setting must not leave other access.
      try { this.runner.setThreadSettings(thread.id, { connectionId: engineer.connectionId, model: engineer.model, mode }); }
      catch (error) { this.removeThread(thread.id); await worktree.removeTask(run, branch).catch(() => {}); throw new Error(`The engineer could not get the planner's access mode: ${error.message}`); }
      task = { n, title: args.title, strength: args.strength, reason: args.reason || '', files: (args.files || []).map(String), engineer: { connectionId: engineer.connectionId, model: engineer.model, label: engineer.label }, threadId: thread.id, ...branch, status: 'queued', rounds: 0 };
      run.tasks.push(task);
      if (args.strength === 'top') run.used.top++;
    }
    const packet = follow ? `Review notes from the planner. Change your work to address them:\n\n${args.task}` : [
      `You are an engineer on a planned project. Do this one task in the current folder (a git worktree), then reply with a short summary of what you changed and how you checked it.`,
      `Task: ${args.title}\n\n${args.task}`,
      args.checks ? `Acceptance checks:\n${args.checks}` : '',
      args.files?.length ? `Files you may change: ${args.files.join(', ')}` : '',
      run.plan ? `Plan (context only):\n${run.plan.slice(0, 8000)}` : '',
      `The main checkout, read-only, is at ${run.top}. Do not change files there. Do not commit; Orin commits your work.`
    ].filter(Boolean).join('\n\n');
    task.status = 'running'; task.rounds++;
    this.live.set(run.id, task.threadId);
    this.changed(run);
    // The planner's request ends when the planner stops; the engineer stops with it.
    const stop = () => { if (this.live.get(run.id) === task.threadId) this.runner.stop(task.threadId); };
    req?.on('close', stop);
    const timer = setTimeout(stop, run.limits.engineerMinutes * 60000);
    let reply;
    try {
      this.runner.start(task.threadId, { text: packet });
      reply = await this.runner.done(task.threadId);
    } catch (error) {
      task.status = 'failed'; task.summary = error.message; this.changed(run);
      throw new Error(`Task ${task.n} could not start: ${error.message}`);
    } finally { clearTimeout(timer); req?.off('close', stop); this.live.delete(run.id); }
    const commit = await worktree.commitTask(task.worktree, `orin: task ${task.n} ${task.title}`).catch(() => null);
    if (commit) task.commit = commit;
    const head = task.commit || task.from;
    const change = await worktree.diff(task.worktree, task.from, head);
    // The file list is checked here, not only asked for: a task that changed other files cannot be merged as it is.
    task.outside = task.files?.length ? (await worktree.changedFiles(task.worktree, task.from, head)).filter(f => !allowed(task.files, f)) : [];
    task.status = reply?.error ? 'failed' : reply?.stopped || !reply ? 'stopped' : 'done';
    task.summary = reply ? textOf(reply.parts || []).slice(0, SUMMARY_MAX) : '';
    task.stat = change.stat;
    if (reply?.usage?.turn) task.tokens = reply.usage.turn;
    task.merged = false;
    this.changed(run);
    return this.text(run, [
      `Task ${task.n} (${task.engineer.label}): ${task.status}${reply?.error ? ` — ${reply.error}` : ''}`,
      `Engineer summary:\n${task.summary || '(none)'}`,
      change.stat ? `Diff stat:\n${change.stat}\n\nDiff:\n${change.patch}` : 'No file changes.',
      task.outside.length ? `Outside the allowed files: ${task.outside.join(', ')}. This task cannot be merged until a follow-up undoes those changes.` : '',
      // Claude Code refuses shell commands without approval outside Full access, so its "tests pass" is not checked.
      this.store.thread(task.threadId).connectionId === 'claude-code' && this.store.thread(task.threadId).mode !== 'full'
        ? 'Note: this Claude Code engineer could not run shell commands in this access mode, so it could not run tests. Check its claims, or send verification to a Codex engineer.' : ''
    ].filter(Boolean).join('\n\n'));
  }

  // The user's choice at the end. Apply makes a checkpoint first, so Rewind can undo it.
  async apply(id) {
    const run = this.runs.get(id);
    if (!run || run.state !== 'finished') throw new Error('Only a finished run can be applied.');
    run.checkpoint = await git.snapshot(run.top).catch(() => null);
    const result = await worktree.apply(run);
    if (!result.applied) throw new Error(`The run conflicts with your branch in: ${result.conflicts.join(', ') || result.error}. Your branch is unchanged.`);
    await worktree.discard(run, run.tasks.map(t => t.branch));
    // The engineer conversations end with the run; their summaries stay in run.json.
    for (const t of run.tasks) this.removeThread(t.threadId);
    run.state = 'applied'; this.changed(run);
    return this.view(run);
  }
  async discard(id) {
    const run = this.runs.get(id);
    if (!run) throw new Error('Run not found.');
    if (this.starting.has(id) && !this.live.has(id)) throw new Error('An engineer is starting. Try again in a moment.');
    if (this.live.has(id)) { const engineer = this.live.get(id); this.runner.stop(engineer); await this.runner.done(engineer); }
    await worktree.discard(run, run.tasks.map(t => t.branch));
    for (const t of run.tasks) this.removeThread(t.threadId);
    run.state = 'discarded'; this.changed(run);
    return this.view(run);
  }
}

module.exports = { Planner, PLANNER_PROMPT, CODEX_PLANNER_RULE, PLANNER_DISALLOWED, PLANNER_ALLOWED, DEFAULTS, weekUse };
