const fs = require('node:fs');
const path = require('node:path');
const http = require('node:http');
const crypto = require('node:crypto');
const { spawn } = require('node:child_process');
const { McpServer } = require('@modelcontextprotocol/sdk/server/mcp.js');
const { StreamableHTTPServerTransport } = require('@modelcontextprotocol/sdk/server/streamableHttp.js');
const { z } = require('zod');
const worktree = require('./worktree');
const git = require('./git');
const overseer = require('./overseer');
const { brief, least } = require('./named');
const { limited } = require('./automation/check');
const loops = require('./run-loop');
const { textOf } = require('./providers/transcript');
const { writeJson } = require('./atomic');

// Overseer phase 2 (docs/superpowers/specs/2026-12-07-overseer-planner-design.md): a planner model that cannot edit files
// sends tasks to engineer models, each in its own git worktree. Delegation is enforced, not requested: the planner has
// no edit, write, shell, or file tools of its own (PLANNER_DISALLOWED), only Orchestaff's tools below, and its own reading has
// a small budget. It names a strength; Orchestaff picks the engineer model.

// Orchestaff's planner tools run without a permission prompt in every access mode (non-Ask modes refuse prompts).
const PLANNER_ALLOWED = ['mcp__orin'];
// The only built-in Claude Code tools a planner gets: questions to the user, and the search that loads the user's own
// connectors. An allow list, because Claude Code adds tools: Workflow (many agents), SendMessage (other sessions), cron
// jobs, and WebSearch all work outside Orchestaff's budgets and review. PLANNER_DISALLOWED stays as a second guard.
const PLANNER_TOOLS = ['AskUserQuestion', 'ToolSearch'];
const PLANNER_DISALLOWED = ['Edit', 'Write', 'MultiEdit', 'NotebookEdit', 'Bash', 'Read', 'Grep', 'Glob', 'LS', 'Task', 'WebFetch'];
const DEFAULTS = { week: 20, plannerRead: 200000, top: 2, dispatches: 25, engineerMinutes: 20, checkMinutes: 30, targetMinutes: 60 };
// After its time limit an engineer gets this long to report, so its work is not lost without a word.
const REPORT_MINUTES = 3;
const RANK = { fast: 0, mid: 1, top: 2 };
const SUMMARY_MAX = 6000, READ_MAX = 40000, SEARCH_MAX = 8000, BODY_MAX = 4 * 1024 * 1024;
// Loopback responses: never cached, never sniffed as another content type.
const HEADERS = { 'Cache-Control': 'no-store', 'X-Content-Type-Options': 'nosniff' };
const newToken = () => crypto.randomBytes(24).toString('hex');

const PLANNER_PROMPT = `You are the planner (Orchestaff's Overseer) of this coding task. Facts about your role:
- You do not edit, write, or run anything. Engineers make every change.
- Your own reading budget is small: read_file and search cost it. Engineers have large budgets on other plans, so send exploration to an engineer too ("Find every place that…, report paths and line numbers").
- dispatch sends one task to one engineer and returns its summary, diff, and the run ledger. After about 4 minutes it returns "still runs" instead: then call wait, again and again, until the result arrives. Never end your reply while an engineer works: that stops the engineer.
- wait also returns the saved full result of any earlier task, so a lost result never needs a new dispatch.
- Give each task: what to do, allowed files, invariants, and acceptance criteria. Engineers do not see this conversation.
- For an explicit user request for a Claude Code or Gemini engineer, set engineerCli to "claude" or "agy" (Antigravity Gemini), respectively. Follow-ups stay on the original engineer.
- strength: "fast" for searches, mechanical edits, and small fixes; "mid" for normal features and debugging; "top" only for the hardest design or debugging, with a reason. Top tasks are rationed.
- Read the actual diff and the evidence before every merge. If it is wrong, dispatch one follow-up (followup_of) with all your notes in it.
- Time: a request has a target of 60 minutes. The ledger shows the time and the round. Small tasks that share no files finish sooner than one large task: an engineer stops after 20 minutes.
- Review limit: build every part first. Then one review round, one fix round, and one confirmation (review again). Put all findings of a round into one dispatch for each task. Fix what this request broke or needs. Do not fix older faults or rare cases: list them in open.
- After the confirmation, or after the time target, only a serious fault that this run caused can start (lost data, a security hole, a broken main function). Give it in serious. The user sees your reason.
- Engineers run only the tests of their change. Do not ask them for the full test suite. When all work is merged, dispatch one task with check: true that runs the full checks once. Skip it when merge already ran the check command of the user on the last merge.
Work: 1) write_plan with the goal, steps, and decisions. 2) dispatch, read, merge, task by task. 3) review, fix, confirm. 4) the full check. 5) finish with a summary and the open items. Tell the user the open items and the time of the run. The user then applies or discards the result.`;

// Codex has a shell even in its read-only sandbox, so a Codex planner gets this rule too.
const CODEX_PLANNER_RULE = 'Your sandbox is read-only. Do not run shell commands, and do not read files with the shell: use read_file and search, or dispatch an engineer. Shell reads skip the reading budget and waste your plan.';
const TOOL_MS = 45 * 60 * 1000; // the clients' own limit; Orchestaff's tools answer long before it
// Claude Code drops an HTTP tool call after 5 minutes without a response, so dispatch and wait answer within 4.
const WAIT_MS = 4 * 60 * 1000;
const BUSY = 'An engineer is already working. This run has one engineer at a time. Call wait for its result.';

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

function searchRun(cwd, query) {
  return new Promise((resolve, reject) => {
    // git.git buffers stdout and drops the exit status. Drain grep's output and keep only the bounded result.
    if (query.includes('\0')) return reject(new Error('Git search failed: the query contains a NUL character.'));
    const child = spawn('git', ['-c', 'core.fsmonitor=false', '-c', 'core.hooksPath=/dev/null',
      'grep', '-z', '-n', '-I', '--no-color', '--no-column', '--no-heading', '--no-break', '-F', '-e', query, '--'],
    { cwd, stdio: ['ignore', 'pipe', 'pipe'], timeout: 15000 });
    let output = '', stderr = '';
    let file = null, nextFile = '', matches = 0, field = 0;
    const append = value => { output += value.slice(0, SEARCH_MAX - output.length); };
    // Records are path<NUL>line number<NUL>text<LF>. Paths can contain colons and newlines.
    child.stdout.setEncoding('utf8').on('data', chunk => {
      for (let start = 0; start < chunk.length && output.length < SEARCH_MAX;) {
        const end = chunk.indexOf(field === 2 ? '\n' : '\0', start);
        const stop = end === -1 ? chunk.length : end;
        if (field === 0) {
          nextFile += chunk.slice(start, Math.min(stop, start + SEARCH_MAX - nextFile.length));
          if (end === -1) break;
          if (file !== nextFile) { file = nextFile; matches = 0; }
          nextFile = '';
          if (++matches <= 20) { append(file); append(':'); }
        } else if (matches <= 20) {
          append(chunk.slice(start, Math.min(stop, start + SEARCH_MAX - output.length)));
          if (end !== -1) append(field === 1 ? ':' : '\n');
        }
        if (end === -1) break;
        field = (field + 1) % 3;
        start = end + 1;
      }
    });
    child.stderr.setEncoding('utf8').on('data', chunk => { stderr += chunk.slice(0, 240 - stderr.length); });
    child.once('error', error => reject(new Error(`Git search failed: ${error.code || 'unable to start Git'}.`)));
    child.once('close', (code, signal) => {
      if (code === 0) resolve(output);
      else if (code === 1) resolve('No matches.');
      else reject(new Error(`Git search failed: ${stderr.trim().split('\n')[0] || (signal ? `stopped (${signal})` : `exit status ${code}`)}`));
    });
  });
}

class Planner {
  // policy() returns the bundled rules for engineers that work at the same time ({ prompt, admit }), or null: then a run
  // has one engineer at a time. It is read at each start, so a lost plan refuses the next engineer and stops none.
  // Its optional check(workspaceId) returns the user's check command as { command, run({ dir, temp, env, signal }) }, or
  // null. Then a merge reaches the run branch only after run() returned { passed: true, code, output } for that commit.
  // notes(agentId, workspaceId) returns the notes of a named agent for its task, or ''.
  constructor({ store, runner, limits, dir, send = () => {}, removeThread = () => {}, policy = () => null, notes = () => '' }) {
    Object.assign(this, { store, runner, limits, dir, send, removeThread, policy, notes });
    this.runs = new Map(); // id -> run
    this.server = null;
    this.port = 0;
    this.live = new Map(); // engineer thread id -> { run, task, threadId, parallel, ended }: the engineers that work now
    this.unread = new Set(); // thread ids of parallel tasks that ended and whose result no call returned yet
    this.merges = new Map(); // run id -> its last merge in line
    this.merging = new Map(); // run id and task -> { commit, job }: a merge whose result no call returned yet
    this.checks = new Map(); // run id -> the AbortController of its check command
    this.clocks = new Set(); // { ms, limit, expire, threadId }: the engineers and checks whose time counts now
    this.ticker = null;
    this.lastBeat = 0;
    this.waitMs = WAIT_MS;
    this.starting = new Map(); // run id -> its last start in line
    fs.mkdirSync(dir, { recursive: true });
    for (const id of fs.readdirSync(dir)) {
      try { const run = JSON.parse(fs.readFileSync(path.join(dir, id, 'run.json'), 'utf8')); if (run.state === 'running') run.state = 'paused'; for (const t of run.tasks || []) { if (['queued', 'running'].includes(t.status)) t.status = 'stopped'; if (t.check?.running) delete t.check; } delete run.token; this.runs.set(run.id, run); } catch {}
    }
  }

  view(run) {
    const { token, named, ...rest } = run;
    return { ...rest, timing: loops.timing(rest.rounds), tasks: (rest.tasks || []).map(({ instructions, ...t }) => t) };
  }
  // Merges and the end of a run use one integration worktree, so they go one after the other.
  integrate(run, job) {
    const next = Promise.resolve(this.merges.get(run.id)).catch(() => {}).then(() => { if (run.state !== 'running') throw new Error(`The run is ${run.state}.`); return job(); });
    this.merges.set(run.id, next);
    return next;
  }
  // True while a run still has work to do, so its conversation stays with the Overseer.
  unfinished(id) { const run = this.runs.get(id); return !!run && ['running', 'paused'].includes(run.state); }
  working(run) { return [...this.live.values()].filter(work => work.run === run.id); }
  list(threadId) { return [...this.runs.values()].filter(r => !threadId || r.threadId === threadId).map(r => this.view(r)); }
  changed(run) { save(run); this.send('planner', this.view(run)); }

  // The run of a planner conversation: the open one, or a new one from the workspace's current commit.
  // turn: the id of the user's message. named: the engineers that it names (electron/named.js). A message without names
  // keeps the last ones while the Overseer is on only for them (thread.plannerTurn).
  async ensure(threadId, { turn = null, named = [] } = {}) {
    const run = await this.openRun(threadId);
    if (!run.loop || turn == null || run.loop.turn !== turn) run.loop = loops.newLoop(turn, (run.loop?.n || 0) + 1);
    run.turn = turn;
    if (named.length || !this.store.thread(threadId).plannerTurn) run.named = named;
    save(run);
    this.tick();
    return run;
  }
  // The clock of the runs. Sleep does not count: a step much longer than a tick is time that the Mac slept.
  // Every reader of a time calls beat() first, so the limits do not depend on a timer that fires on time.
  beat() {
    const now = Date.now(), add = this.lastBeat ? loops.awakeMs(now - this.lastBeat) : 0;
    this.lastBeat = now;
    for (const run of this.runs.values()) {
      if (!run.token || run.state !== 'running' || !run.loop) continue;
      // A question of the Overseer to the user does not use the time of the run.
      if (!this.working(run).length && this.runner?.decisions?.waits(run.threadId)) continue;
      const before = loops.minutes(run.loop.ms);
      run.loop.ms += add;
      if (loops.minutes(run.loop.ms) !== before) this.changed(run);
    }
    for (const clock of [...this.clocks]) {
      clock.ms += add;
      if (clock.ms >= clock.limit) clock.expire();
    }
  }
  tick() {
    if (this.ticker) return;
    this.lastBeat = Date.now();
    const next = () => {
      const left = [...this.clocks].map(c => c.limit - c.ms);
      this.ticker = setTimeout(() => {
        this.beat();
        if (this.clocks.size || [...this.runs.values()].some(r => r.token && r.state === 'running')) next(); else this.ticker = null;
      }, Math.max(1, Math.min(loops.TICK_MS, ...left)));
      this.ticker.unref?.();
    };
    next();
  }
  // Counts the awake time of one job. stop() ends it and returns the time.
  clock(limit = Infinity, expire = () => {}, threadId = null) {
    this.tick();
    this.beat();
    const clock = { ms: 0, limit, threadId, expire: () => { clock.limit = Infinity; expire(); } };
    this.clocks.add(clock);
    return { stop: () => { this.beat(); this.clocks.delete(clock); return clock.ms; } };
  }
  target(run) { return run.limits.targetMinutes || DEFAULTS.targetMinutes; }
  async brief(named, cwd) {
    const dirty = !!(await git.git(cwd, ['status', '--porcelain']).catch(() => '')).trim();
    return brief(named, { dirty, parallel: !!this.policy() });
  }
  async openRun(threadId) {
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
  // Codex: its planner tools run without a prompt in the read-only sandbox, with a tool timeout above WAIT_MS.
  async connector(run, { codex = false } = {}) {
    await this.listen();
    return { id: 'orin-planner', name: 'orin', transport: 'http', url: `http://127.0.0.1:${this.port}/mcp`, headers: { Authorization: `Bearer ${run.token}` }, oauth: false, enabled: true,
      ...(codex ? { approve: true, toolTimeout: TOOL_MS / 1000 } : { alwaysLoad: true }) };
  }

  // The planner tools for an API or local planner model, in process (no HTTP, no token). A stop ends the engineer at once,
  // so a waiting call returns. close() ends the client and the server.
  async apiTools(run, signal) {
    const { Client } = require('@modelcontextprotocol/sdk/client/index.js');
    const { InMemoryTransport } = require('@modelcontextprotocol/sdk/inMemory.js');
    const onAbort = () => this.endTurn(run);
    signal?.addEventListener('abort', onAbort, { once: true });
    const server = this.tools(run);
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
      tools: tools.map(t => ({ qualified: `orin__${t.name}`, server: 'Orchestaff', name: t.name, description: t.description || '', inputSchema: t.inputSchema || { type: 'object', properties: {} }, call: input => call(t.name, input) })),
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
  close() { this.server?.close(); this.server = null; clearTimeout(this.ticker); this.ticker = null; }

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
    const server = this.tools(run);
    const transport = new StreamableHTTPServerTransport({ sessionIdGenerator: undefined, enableJsonResponse: true });
    res.on('close', () => { transport.close(); server.close(); });
    await server.connect(transport);
    await transport.handleRequest(req, res, body ? JSON.parse(body) : undefined);
  }

  accountTop(run) {
    let candidates;
    const tierOfTask = task => {
      const engineer = task.engineer;
      if (!engineer?.model) return null;
      if (engineer.tier) return engineer.tier;
      // Older tasks did not store a tier. Look up candidates only when needed.
      candidates ??= this.runner?.overseerCandidates?.() || [];
      return candidates.find(c => c.connectionId === engineer.connectionId && c.model === engineer.model)?.tier
        || overseer.tierOf(engineer.model, engineer.connectionId === 'local' ? 'local' : '');
    };
    // An engineer that the user named is the user's own choice, so it does not use the ration.
    const actual = run.tasks.filter(t => !t.agent).filter(t => t.strength === 'top' || tierOfTask(t) === 'top').length;
    run.used.top = Math.max(run.used.top || 0, actual);
  }
  ledger(run) {
    this.accountTop(run);
    const plans = Object.entries(run.start).map(([cli, start]) => {
      const now = weekUse(this.limits?.cache?.get(cli));
      if (now == null) return `${cli} week unknown`;
      return `${cli} week ${now}% (${start == null ? 'start unknown' : 'run +' + Math.max(0, now - start)})`;
    });
    const share = Math.round((run.used.plannerRead / run.limits.plannerRead) * 100);
    return `Ledger: planner reading ${share}% of its budget; top tasks ${run.used.top}/${run.limits.top}; dispatches ${run.tasks.length}/${run.limits.dispatches}; ${this.time(run)}${plans.join(', ') || 'no plan readings'}.`;
  }
  time(run) {
    if (!run.loop) return '';
    this.beat();
    const rounds = (run.rounds || []).filter(r => r.loop === run.loop.n);
    return `time ${loops.minutes(run.loop.ms)} of ${this.target(run)} min, stage ${run.loop.stage}, ${rounds.length} rounds ended${rounds.length ? ` (${loops.timingText(rounds)})` : ''}; `;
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

  tools(run) {
    const policy = this.policy(), names = (run.named || []).map(t => t.ref);
    const server = new McpServer({ name: 'orin', version: '1' });
    const guard = fn => async args => {
      if (run.state !== 'running') return this.fail(run, `The run is ${run.state}.`);
      try { return await fn(args); } catch (error) { return this.fail(run, error.message || String(error)); }
    };
    server.registerTool('write_plan', { description: 'Save the plan: goal, steps, decisions. The user sees it.', inputSchema: { plan: z.string() } },
      guard(async ({ plan }) => { run.plan = plan.slice(0, 50000); fs.writeFileSync(path.join(run.dir, 'plan.md'), run.plan); this.changed(run); return this.text(run, 'Plan saved.'); }));
    server.registerTool('dispatch', {
      description: 'Send one task to one engineer and wait up to 4 minutes for it. If it still runs then, call wait. For an explicit Claude Code or Gemini engineer request set engineerCli to claude or agy (Antigravity Gemini); codex and copilot are also selectable. The requested route must be eligible; follow-ups keep their original engineer. Otherwise Orchestaff ranks eligible models by strength and plan room. Returns the summary, diff, and ledger.' + (policy ? ' Set parallel for an independent task: the call then returns at once, so you can dispatch the next one. List its files; tasks that share files cannot work at the same time.' : '')
        + ' Set review for a task that only reads and answers; review_of names a task whose change it reviews. Set study with review for reading before the change; it is not the review round. Set check for the one task that runs the full checks on the merged work and changes nothing. serious: the serious fault that this run caused, only to go past the review limit or the time target.' + (names.length ? ' The user named the engineers of this request: set agent for each new task.' : ''),
      inputSchema: { title: z.string(), task: z.string(), checks: z.string().optional(), files: z.array(z.string()).optional(), strength: z.enum(['fast', 'mid', 'top']), reason: z.string().optional(), engineerCli: z.enum(['claude', 'agy', 'codex', 'copilot']).optional(), followup_of: z.number().int().optional(), review: z.boolean().optional(), review_of: z.number().int().optional(), study: z.boolean().optional(), check: z.boolean().optional(), serious: z.string().optional(), ...(names.length ? { agent: z.enum(names).optional() } : {}), ...(policy ? { parallel: z.boolean().optional() } : {}) }
    }, guard(args => this.dispatch(run, args)));
    server.registerTool('wait', { description: 'Wait up to 4 minutes for a task and return its full result: summary, diff, and the check for files outside its list. Call it again while the task still runs. For a finished task it returns the saved result at once. Without a task number: ' + (policy ? 'the next result you have not read, from the first engineer to end.' : 'the latest task.'), inputSchema: { task: z.number().int().optional() } },
      guard(async ({ task }) => {
        const since = Date.now();
        const t = task == null ? await this.next(run, since) : run.tasks.find(x => x.n === task);
        if (!t && task == null && this.working(run).length) return this.text(run, `Tasks ${this.working(run).map(w => w.task).join(', ')} still run. Call wait without a task number for the next result.`);
        if (!t) throw new Error(task == null ? 'No tasks yet.' : `Task ${task} does not exist.`);
        return this.outcome(run, t, since);
      }));
    server.registerTool('status', { description: 'The tasks and the ledger.', inputSchema: {} },
      guard(async () => this.text(run, run.tasks.map(t => `${t.n}. ${t.title} — ${t.status}${t.engineer ? ` (${t.engineer.label})` : ''}${t.merged ? ', merged' : ''}`).join('\n') || 'No tasks yet.')));
    server.registerTool('merge', { description: 'Merge a reviewed task into the run branch.' + (policy?.check?.(run.workspaceId) ? ' Orchestaff first runs the check command of the user on the merged work. When it fails, the run branch does not change and you get its output. When it needs more than 4 minutes, call merge again for the result.' : ''), inputSchema: { task: z.number().int() } },
      guard(({ task }) => this.merge(run, task)));
    server.registerTool('read_file', { description: 'Read a file of the run branch. Costs planner budget.', inputSchema: { path: z.string() } },
      guard(async ({ path: file }) => {
        // Links out of the worktree are refused, and the read stops at READ_MAX bytes.
        return this.spend(run, await git.readContained(run.integration, file, READ_MAX));
      }));
    server.registerTool('search', { description: 'git grep in the run branch. Costs planner budget.', inputSchema: { query: z.string() } },
      guard(async ({ query }) => this.spend(run, await searchRun(run.integration, query))));
    server.registerTool('finish', { description: 'End the run with a summary. open: each finding or item that you did not fix, one short sentence each; the user sees the list. The user then applies or discards the result.', inputSchema: { summary: z.string(), open: z.array(z.string()).optional() } },
      guard(({ summary, open = [] }) => this.checks.has(run.id) ? Promise.reject(new Error('A check still runs. Call merge for its task again before finish.')) : this.integrate(run, async () => {
        if (this.working(run).length || this.starting.has(run.id)) throw new Error('An engineer still works. Call wait before finish.');
        run.summary = summary.slice(0, 10000);
        run.open = open.map(item => item.trim().slice(0, 500)).filter(Boolean).slice(0, 50);
        const head = (await git.git(run.integration, ['rev-parse', 'HEAD'])).trim();
        run.result = await worktree.diff(run.integration, run.base, head);
        run.state = 'finished'; this.changed(run);
        return this.text(run, `Run finished. The user decides whether to apply it.${run.rounds?.length ? ` Engineer time: ${loops.timingText(run.rounds)}.` : ''}`);
      })));
    return server;
  }

  // A check can need more time than one tool call may take, so the merge goes on without its call, and a later call for
  // the same commit gets the result.
  async merge(run, n) {
    if (!this.policy()?.check?.(run.workspaceId)) return this.integrate(run, () => this.mergeTask(run, n));
    const since = Date.now(), key = `${run.id}:${n}`, commit = run.tasks.find(t => t.n === n)?.commit;
    let entry = this.merging.get(key);
    if (!entry || entry.commit !== commit) {
      entry = { commit, job: this.integrate(run, () => this.mergeTask(run, n)) };
      entry.job.catch(() => {}); // the call that waits reports it
      this.merging.set(key, entry);
    }
    let result;
    try { result = await this.within(entry.job, since); } catch (error) { this.merging.delete(key); throw error; }
    if (!result) return this.text(run, `The check of task ${n} still runs. Call merge with task ${n} again for its result.`);
    this.merging.delete(key);
    return result;
  }
  async mergeTask(run, n) {
    const t = run.tasks.find(x => x.n === n);
    if (t && this.live.has(t.threadId)) throw new Error(`Task ${n} still runs. Call wait, then review its result.`);
    if (!t?.commit) throw new Error(`Task ${n} ${t?.review ? 'is a review, so it' : ''} has no change to merge.`.replace('  ', ' '));
    if (t.outside?.length) throw new Error(`Task ${n} changed files outside its allowed list: ${t.outside.join(', ')}. Dispatch a follow-up that undoes them.`);
    const check = this.policy()?.check?.(run.workspaceId);
    const result = await (check ? worktree.candidate : worktree.merge)(run, t.branch);
    if (!result.merged) return this.fail(run, `Merge conflict in: ${result.conflicts.join(', ') || result.error}. Dispatch a fix task.`);
    if (check) {
      await this.check(run, t, check, result);
      if (!t.check.passed) return this.fail(run, `The check failed (${t.check.code == null ? 'no exit code' : `exit code ${t.check.code}`}), so task ${n} is not merged. Command: ${t.check.command}\n\nEnd of its output:\n${t.check.output || '(none)'}\n\nDispatch a follow-up that fixes the cause. You cannot change or skip the check. When the cause is not in this task, tell the user.`);
      await worktree.promote(run, result.commit);
    }
    t.merged = true; this.changed(run);
    return this.text(run, `Task ${n} merged.${check ? ' The check passed on the merged work.' : ''}`);
  }
  async check(run, t, { command, run: start }, { dir, commit }) {
    const stop = new AbortController();
    this.checks.set(run.id, stop);
    t.check = { command, commit, running: true };
    this.changed(run);
    const clock = this.clock();
    try {
      if (!run.token) stop.abort(); // the reply ended while this merge waited in line
      const result = stop.signal.aborted ? null : await limited(start, { dir, temp: path.join(run.dir, 'check-temp'), signal: stop.signal, minutes: run.limits.checkMinutes || DEFAULTS.checkMinutes });
      if (stop.signal.aborted) { delete t.check; throw new Error('The Overseer stopped, so the check was stopped too.'); }
      t.check = { command, commit, ...result };
    } catch (error) { delete t.check; throw error; } finally { this.round(run, t, 'check', clock.stop()); this.checks.delete(run.id); this.changed(run); }
  }

  round(run, task, kind, ms) { (run.rounds ||= []).push({ loop: run.loop?.n ?? null, n: task.n, kind, ms: Math.round(ms) }); }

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
  // is opt-in and ranks after every eligible measured model.
  async pick(strength, plannerCli, run, follow, plannerIdentity, engineerCli) {
    const matchesRoute = c => c.cli === engineerCli && (engineerCli !== 'agy' || /(^|[-_.:/])gemini($|[-_.:/])/i.test(c.model));
    const candidates = this.runner.overseerCandidates();
    const original = follow && candidates.find(c => c.model === follow.model && c.connectionId === follow.connectionId);
    if (follow && engineerCli && original && !matchesRoute(original)) {
      throw new Error('The requested engineer route conflicts with the original task. Omit engineerCli or use the original route.');
    }
    const list = candidates.filter(c => (!follow || (c.model === follow.model && c.connectionId === follow.connectionId)) && (!engineerCli || matchesRoute(c)));
    const readings = new Map();
    const clis = new Set([...Object.keys(run?.start || {}), ...list.map(c => c.cli)]);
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
      if (!follow && (RANK[c.tier] < RANK[strength] || (strength !== 'top' && c.tier === 'top'))) continue;
      const reading = readings.get(c.cli);
      const use = overseer.planUse(reading, c.model);
      if (use == null ? !allowUnknown || reading?.blocked : use >= 90) continue;
      eligible.push({ c, use });
    }
    if (follow && strength !== 'top' && eligible.some(e => follow.tier === 'top' || e.c.tier === 'top')) {
      throw new Error('This older non-top task used a top engineer. Start a new explicitly justified top task or dispatch a non-top engineer.');
    }
    const samePlanner = e => plannerIdentity && e.c.connectionId === plannerIdentity.connectionId && e.c.model === plannerIdentity.model;
    if (eligible.length && eligible.every(samePlanner)) {
      throw new Error('Only the exact planner model on its connection is eligible. Enable another engineer or choose a different planner model.');
    }
    for (let i = eligible.length - 1; i >= 0; i--) if (samePlanner(eligible[i])) eligible.splice(i, 1);
    eligible.sort((a, b) => (a.use == null) - (b.use == null) || RANK[a.c.tier] - RANK[b.c.tier]
      || (a.c.cli === plannerCli) - (b.c.cli === plannerCli) || a.use - b.use || (a.c.price ?? 0) - (b.c.price ?? 0));
    return eligible[0]?.c ?? null;
  }

  // The engineer that the user named. The user chose it, so strength and exclusions do not count; plan room does.
  async chosen(target) {
    const { connection, preset } = this.runner.resolve(target.connectionId);
    if (!connection?.ready) throw new Error(`${target.label} is not ready${connection?.detail ? `: ${connection.detail}` : ''}. Tell the user.`);
    const reading = this.limits?.supports(preset.cli) ? await this.limits.get(preset.cli).catch(() => null) : null;
    const use = overseer.planUse(reading, target.model);
    if (reading?.blocked || use >= 90) throw new Error(`${target.label} has no plan room${use == null ? '' : ` (${use}% used)`}. Tell the user, or give its part to another named engineer.`);
    return target;
  }

  // The starts of a run go one after the other: each one sees the engineers before it, and task numbers stay unique.
  // The place in line is taken before the first await, so two calls at once cannot both start without a policy.
  async dispatch(run, args) {
    const since = Date.now(), turn = run.token, before = this.starting.get(run.id);
    if (before && !this.policy()) throw new Error(BUSY);
    const start = Promise.resolve(before).catch(() => {}).then(() => this.startEngineer(run, args, turn));
    this.starting.set(run.id, start);
    let task;
    try { task = await start; } finally { if (this.starting.get(run.id) === start) this.starting.delete(run.id); }
    if (this.live.get(task.threadId)?.parallel) return this.text(run, `Task ${task.n} (${task.engineer.label}) started. Dispatch the other independent tasks, then call wait without a task number.`);
    return this.outcome(run, task, since);
  }

  // Throws when one more engineer may not start now.
  admit(run, args, follow, review) {
    const policy = this.policy(), working = this.working(run);
    if (follow && this.live.has(follow.threadId)) throw new Error(policy ? `Task ${follow.n} still runs. Call wait for its result.` : BUSY);
    if (!policy) { if (working.length) throw new Error(BUSY); return; }
    const filesOf = task => task?.files || [];
    const refusal = policy.admit({
      files: (follow ? filesOf(follow) : args.files || []).map(String), review,
      working: working.map(w => run.tasks.find(t => t.n === w.task)).map(t => ({ n: t.n, title: t.title, files: filesOf(t), review: !!t.review })),
      total: this.live.size + [...this.starting.keys()].filter(id => id !== run.id).length
    });
    if (refusal) throw new Error(refusal);
  }

  // The engineer belongs to the planner's reply, not to one tool call: a dropped connection leaves it working, and
  // the end of the reply (finished, stopped, or failed) stops it. The token ends too, so a late call cannot start one.
  replyEnded(threadId) {
    for (const run of this.runs.values()) if (run.threadId === threadId && run.token) this.endTurn(run);
  }
  endTurn(run) {
    run.token = null;
    this.checks.get(run.id)?.abort();
    for (const work of this.working(run)) this.runner.stop(work.threadId);
  }

  async startEngineer(run, args, turn) {
    // endTurn sets the token to null, so a call that arrives after the end has no turn of its own.
    const ended = () => turn === null || run.token !== turn || (run.state && run.state !== 'running');
    if (ended()) throw new Error('The Overseer stopped before the engineer started.');
    const follow = args.followup_of != null ? run.tasks.find(t => t.n === args.followup_of) : null;
    if (args.followup_of != null && !follow) throw new Error(`Task ${args.followup_of} does not exist.`);
    const names = run.named || [], target = follow ? null : names.find(t => t.ref === args.agent);
    if (names.length && !follow && !target) throw new Error(`The user named the engineers of this request. Set agent to one of: ${names.map(t => t.ref).join(', ')}.`);
    if (follow && args.agent && args.agent !== follow.agent) throw new Error(`Task ${follow.n} belongs to ${follow.agent || follow.engineer.label}. Omit agent, or start a new task.`);
    const reviewed = args.review_of == null || follow ? null : run.tasks.find(t => t.n === args.review_of);
    if (args.review_of != null && !follow && !reviewed) throw new Error(`Task ${args.review_of} does not exist.`);
    if (reviewed && this.live.has(reviewed.threadId)) throw new Error(`Task ${reviewed.n} still runs. Call wait, then ask for its review.`);
    const review = follow ? !!follow.review : !!(args.review || reviewed || target?.mode === 'read');
    if (args.check && review) throw new Error('A check runs commands, so it cannot be a review. Omit one of them.');
    this.beat();
    run.loop ||= loops.newLoop(run.turn ?? null);
    const step = loops.step({ loop: run.loop, target: this.target(run), follow, review, reviewOf: !!reviewed, study: args.study, check: args.check, serious: args.serious });
    this.admit(run, args, follow, review);
    if (!follow && run.tasks.length >= run.limits.dispatches) throw new Error('The run reached its dispatch limit. Finish, or ask the user to raise it.');
    if (this.runGrowth(run) >= run.limits.week) throw new Error(`The run used ${run.limits.week}% of a weekly plan. Finish now.`);
    this.accountTop(run);
    if (args.strength === 'top' && !follow && !target) {
      if (!args.reason?.trim()) throw new Error('A top task needs a reason.');
      if (run.used.top >= run.limits.top) throw new Error(`The run used its ${run.limits.top} top tasks. Use "mid", or split the task.`);
    }
    const planner = this.store.thread(run.threadId);
    const plannerCli = this.runner.resolve(planner.connectionId).preset.cli;
    const engineer = target || follow?.agent ? await this.chosen(target || follow.engineer)
      : await this.pick(follow?.strength || args.strength, plannerCli, run, follow?.engineer, planner, args.engineerCli);
    if (!engineer) throw new Error(args.engineerCli ? `No eligible ${args.engineerCli === 'agy' ? 'Antigravity Gemini' : args.engineerCli} engineer has confirmed plan room. Check the route, model access, exclusions, tier, and plan usage or unknown-usage setting in Overseer settings.` : 'No eligible engineer has confirmed plan room. Check model access and plan usage in Overseer settings.');
    if (ended()) throw new Error('The Overseer stopped before the engineer started.');
    let task = follow;
    if (!task) {
      const n = run.tasks.length + 1;
      // A review sees the reviewed task, or the files of the user as they are now while nothing is merged yet.
      const seen = reviewed ? { base: reviewed.from, commit: reviewed.commit || reviewed.from }
        : review && !run.tasks.some(t => t.merged) ? await worktree.currentFiles(run).catch(() => null) : null;
      const branch = await worktree.startTask(run, n, seen?.commit);
      if (ended()) { await worktree.removeTask(run, branch); throw new Error('The Overseer stopped before the engineer started.'); }
      const own = planner.baseMode ?? planner.mode, mode = review ? 'read' : least(target?.mode, own);
      const thread = this.store.addThread(run.workspaceId, { title: `Task ${n}: ${args.title}`.slice(0, 64), connectionId: engineer.connectionId, model: '', effort: '', mode, worktree: branch.worktree, runId: run.id, task: n });
      // The engineer gets the planner's access mode or does not start: a failed setting must not leave other access.
      try {
        this.runner.setThreadSettings(thread.id, { connectionId: engineer.connectionId, model: engineer.model, ...(target?.effort ? { effort: target.effort } : {}), mode });
        if (review && this.store.thread(thread.id).mode !== 'read') throw new Error(`${engineer.label} has no read-only mode, so it cannot review.`);
      }
      catch (error) { this.removeThread(thread.id); await worktree.removeTask(run, branch).catch(() => {}); throw new Error(`The engineer could not get the planner's access mode: ${error.message}`); }
      task = { n, title: args.title, strength: args.strength, reason: args.reason || '', checks: args.checks || '', files: (args.files || []).map(String), engineer: { connectionId: engineer.connectionId, model: engineer.model, label: engineer.label, tier: engineer.tier }, threadId: thread.id, ...branch, status: 'queued', rounds: 0,
        ...(target ? { agent: target.ref, agentId: target.agentId || null, name: target.name, instructions: target.instructions } : {}), ...(review ? { review: true, reviewOf: reviewed?.n ?? null, seen: seen?.base ?? null } : {}) };
      run.tasks.push(task);
      if (args.strength === 'top' && !target) run.used.top++;
    }
    // The change under review goes with the task: a read-only engineer cannot always run git.
    const change = task.review && !follow && task.seen && task.seen !== task.from ? await worktree.diff(task.worktree, task.seen, task.from) : null;
    if (ended()) { task.status = 'stopped'; this.changed(run); throw new Error('The Overseer stopped before the engineer started.'); }
    const packet = [
      task.review ? 'You review a project. The current folder is a copy of its files. You are read-only: change nothing. Read the code that the task needs, then answer with findings, each with its file and line. Say what you did not check.'
        : `You are an engineer on a planned project. Work in the current git worktree. ${step.kind === 'check' ? 'Run the checks that the task names. Change no file: report a failure with its raw output, and do not fix it.' : 'Inspect first, implement the narrow change, and verify the specified checks.'} Report exact commands and outcomes, skipped or blocked checks, and residual risks.`,
      task.instructions ? `Your own instructions:\n${task.instructions}` : '',
      task.agentId && !follow ? this.notes(task.agentId, run.workspaceId) : '',
      follow ? `Review notes:\n${args.task}` : `Task: ${args.title}\n${args.task}`,
      task.checks ? `Original acceptance checks:\n${task.checks}` : '',
      follow && args.checks ? `Additional review checks:\n${args.checks}` : '',
      task.files?.length ? `Files you may change: ${task.files.join(', ')}` : '',
      !follow && run.plan ? `Plan (context only):\n${run.plan.slice(0, 8000)}` : '',
      change?.stat ? `The change under review (${task.reviewOf ? `task ${task.reviewOf}` : 'not committed yet'}):\n${change.stat}\n\n${change.patch}` : '',
      `You have ${run.limits.engineerMinutes} minutes from ${new Date().toTimeString().slice(0, 5)}, then you are stopped. Look at the clock before a long command. Finish and report before the end, also when a part is open.`,
      task.review || step.kind === 'check' ? '' : 'Run only the tests of your change. Do not run the full test suite or a full app test, also when a project rule asks for it: the Overseer runs them once on the merged work.',
      task.review ? '' : `The main checkout, read-only, is at ${run.top}. Do not change files there. Do not commit; Orchestaff commits your work.`
    ].filter(Boolean).join('\n\n');
    Object.assign(task, { status: 'running', turn: run.turn ?? null, startedAt: Date.now(), endedAt: null });
    task.rounds++;
    loops.enter(run.loop, task, step);
    if (step.forced) (run.serious ||= []).push({ n: task.n, reason: args.serious.trim().slice(0, 500) });
    const work = { run: run.id, task: task.n, threadId: task.threadId, parallel: !!args.parallel && !!this.policy() };
    this.live.set(task.threadId, work);
    this.unread.delete(task.threadId);
    this.changed(run);
    work.ended = this.engineer(run, task, packet).finally(() => { this.live.delete(task.threadId); if (work.parallel) this.unread.add(task.threadId); });
    work.ended.catch(() => {}); // a waiting call reports it
    return task;
  }

  // When the engineer of a thread must stop, if the Mac stays awake.
  deadline(threadId) {
    this.beat();
    const clock = [...this.clocks].find(c => c.threadId === threadId);
    return clock ? Date.now() + Math.max(0, Number.isFinite(clock.limit) ? clock.limit - clock.ms : 0) : null;
  }

  // One turn of an engineer under a time limit. late: the limit stopped it, not the user or the end of the reply.
  async turn(run, task, text, limitMinutes) {
    let late = false, reply = null, error = '';
    const clock = this.clock(limitMinutes * 60000, () => { late = true; this.runner.stop(task.threadId); }, task.threadId);
    try {
      this.runner.start(task.threadId, { text });
      reply = await this.runner.done(task.threadId);
      error = reply?.error || '';
    } catch (e) { error = `The engineer could not start: ${e.message}`; }
    return { reply, error, late: late && !!(reply?.stopped || !reply), ms: clock.stop() };
  }
  // Runs the engineer to its end and saves the result in the task, whether or not a planner call still waits for it.
  async engineer(run, task, packet) {
    const kind = task.kind;
    let { reply, error, late, ms } = await this.turn(run, task, packet, run.limits.engineerMinutes);
    const first = reply;
    // The limit cut the work off. Its report is worth a short extra turn; the files stay as they are.
    if (late && run.token) {
      const report = await this.turn(run, task, 'Your time is over. Run no more commands and change no more files. Report in 200 words or less: what is done, what is not done, and which checks passed or failed.', REPORT_MINUTES);
      ms += report.ms;
      if (report.reply?.parts?.length && !report.error) reply = report.reply;
    }
    this.round(run, task, kind, ms);
    try {
      const commit = task.review ? null : await worktree.commitTask(task.worktree, `orin: task ${task.n} ${task.title}`);
      if (commit) task.commit = commit;
      const head = task.commit || task.from;
      // The file list is checked here, not only asked for: a task that changed other files cannot be merged as it is.
      // A check must not change anything, so each file that it changed is outside.
      task.outside = kind === 'check' || task.files?.length ? (await worktree.changedFiles(task.worktree, task.from, head)).filter(f => kind === 'check' || !allowed(task.files, f)) : [];
      task.stat = (await worktree.diff(task.worktree, task.from, head)).stat;
    } catch (e) { error = [error, `Orchestaff could not save the engineer's changes: ${e.message.split('\n')[0]}`].filter(Boolean).join(' '); }
    task.status = error ? 'failed' : late || reply?.stopped || !reply ? 'stopped' : 'done';
    task.late = late;
    task.endedAt = Date.now();
    task.replyId = reply?.id || null;
    task.error = error;
    task.summary = reply ? textOf(reply.parts || []).slice(0, SUMMARY_MAX) : '';
    const turns = [...new Set([first, reply])].map(x => x?.usage?.turn).filter(Boolean);
    if (turns.length) task.tokens = Object.fromEntries(['input', 'cached', 'output'].map(k => [k, turns.reduce((sum, x) => sum + (x[k] || 0), 0)]));
    task.merged = false;
    this.changed(run);
  }

  // Waits for a promise, but not longer than one tool call may take (then the result is undefined).
  async within(promise, since) {
    let timer;
    const limit = new Promise(resolve => { timer = setTimeout(resolve, Math.max(0, since + this.waitMs - Date.now())); });
    try { return await Promise.race([promise, limit]); } finally { clearTimeout(timer); }
  }
  // The task that a wait without a number means: a result not read yet, else the first of several engineers to end
  // (null when none ends in time), else the one that works, else the latest task.
  async next(run, since) {
    const byNumber = n => run.tasks.find(t => t.n === n);
    const unread = run.tasks.find(t => this.unread.has(t.threadId));
    if (unread) return unread;
    const working = this.working(run);
    if (working.length < 2) return byNumber(working[0]?.task) || run.tasks.at(-1);
    await this.within(Promise.race(working.map(w => w.ended.catch(() => {}))), since);
    return byNumber(working.find(w => this.live.get(w.threadId) !== w)?.task) || null;
  }
  // The task's full result, or "still runs" when the engineer needs more time than one tool call may take.
  async outcome(run, task, since) {
    const work = this.live.get(task.threadId);
    if (work) {
      await this.within(work.ended, since);
      if (this.live.get(task.threadId) === work) return this.text(run, `Task ${task.n} (${task.engineer.label}) still runs. Call wait with task ${task.n} for its result.`);
    }
    const text = await this.result(task);
    this.unread.delete(task.threadId);
    return this.text(run, text);
  }
  async result(task) {
    const change = await worktree.diff(task.worktree, task.from, task.commit || task.from);
    const thread = this.store.data.threads?.find(t => t.id === task.threadId);
    return [
      `Task ${task.n} (${task.engineer.label}): ${task.status}${task.merged ? ', merged' : ''}${task.error ? ` — ${task.error}` : ''}${task.late ? ' — its time limit ended. Its changes are saved. A follow-up can finish the rest and does not count as the follow-up of this round' : ''}`,
      `Engineer summary:\n${task.summary || '(none)'}`,
      task.review ? 'A review: nothing to merge.' : change.stat ? `Diff stat:\n${change.stat}\n\nDiff:\n${change.patch}` : 'No file changes.',
      task.outside?.length ? `Outside the allowed files: ${task.outside.join(', ')}. This task cannot be merged until a follow-up undoes those changes.` : '',
      // Claude Code refuses shell commands without approval outside Full access, so its "tests pass" is not checked.
      !task.review && task.engineer.connectionId === 'claude-code' && thread && thread.mode !== 'full'
        ? 'Note: this Claude Code engineer could not run shell commands in this access mode, so it could not run tests. Check its claims, or send verification to a Codex engineer.' : ''
    ].filter(Boolean).join('\n\n');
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
    if (this.starting.has(id)) throw new Error('An engineer is starting. Try again in a moment.');
    const working = this.working(run);
    this.endTurn(run); // the planner's reply may still run: its token ends, so it starts nothing more
    await Promise.all([...working.map(work => work.ended), this.merges.get(id)].map(job => Promise.resolve(job).catch(() => {})));
    await worktree.discard(run, run.tasks.map(t => t.branch));
    for (const t of run.tasks) this.removeThread(t.threadId);
    run.state = 'discarded'; this.changed(run);
    return this.view(run);
  }
}

module.exports = { Planner, PLANNER_PROMPT, CODEX_PLANNER_RULE, PLANNER_TOOLS, PLANNER_DISALLOWED, PLANNER_ALLOWED, DEFAULTS, WAIT_MS, weekUse };
