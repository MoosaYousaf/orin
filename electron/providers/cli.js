const { spawn } = require('node:child_process');
const crypto = require('node:crypto');
const fs = require('node:fs');
const path = require('node:path');
const os = require('node:os');
const { replayPrompt, catchUpPrompt } = require('./transcript');
const codexServer = require('./codex-server');
const copilotAcp = require('./copilot-acp');
const agyAcp = require('./agy-acp');
const acpAgent = require('./acp-agent');
const agents = require('./agents');
const textAgent = require('./text-agent');
const usage = require('./usage');
const { Draft } = require('../draft');
const { ClaudeSession } = require('./claude-session');
const { managedPath } = require('../cli-updates');

// Apps opened from Finder get a minimal PATH, so look where CLIs and npx are usually installed.
function searchPath() {
  const home = process.env.HOME || '';
  const nvm = (() => { try { return fs.readdirSync(path.join(home, '.nvm/versions/node')).reverse().map(v => path.join(home, '.nvm/versions/node', v, 'bin')); } catch { return []; } })();
  return [...new Set([path.join(home, '.local/bin'), path.join(home, '.npm-global/bin'), ...(process.env.PATH || '').split(path.delimiter), ...nvm, '/opt/homebrew/bin', '/usr/local/bin', '/usr/bin', '/bin'].filter(Boolean))];
}

const located = new Map();
const runnable = file => { try { fs.accessSync(file, fs.constants.X_OK); return fs.statSync(file).isFile(); } catch { return false; } };
function cliPath(name, refresh = false) {
  // A CLI that the user added: a command name, or a full path.
  if (name.startsWith(agents.PREFIX)) {
    const command = name.slice(agents.PREFIX.length);
    if (!command.includes('/')) return locate(command, refresh);
    const file = command.startsWith('~/') ? path.join(os.homedir(), command.slice(2)) : command;
    return runnable(file) ? file : null;
  }
  const managed = managedPath(name);
  return managed || locate(name, refresh);
}
function locate(name, refresh) {
  if (!refresh && located.has(name)) return located.get(name);
  const found = searchPath().map(d => path.join(d, name)).find(runnable) || null;
  located.set(name, found);
  return found;
}

// OAuth configs are resolved by Mcp.cliConfigs after the user's Orchestaff sign-in. Unresolved ones stay out.
function claudeMcpConfig(servers) {
  const mcpServers = {};
  for (const s of servers) {
    if (s.transport === 'stdio') mcpServers[s.name] = { command: s.command, args: s.args || [], env: s.env || {} };
    else if (!s.oauth) mcpServers[s.name] = { type: 'http', url: s.url, headers: s.headers || {} };
    // Claude Code shows only the names of MCP tools until the model searches for them. The planner uses its few tools in
    // every run, and without their arguments its first calls fail.
    if (s.alwaysLoad && mcpServers[s.name]) mcpServers[s.name].alwaysLoad = true;
  }
  return { mcpServers };
}

// Orchestaff connectors for Codex: `-c mcp_servers.<name>.…` overrides. Secret values never enter argv: they go in the
// environment under ORIN_MCP_SECRET_* names, and argv names only the variables. The model's own shell commands may still
// see them, unless Codex's shell_environment_policy default excludes (names with KEY, SECRET, or TOKEN) apply. The model
// can call the connector anyway. A stdio server gets its own variable names through a /bin/sh wrapper,
// so two servers can use the same name; HTTP headers use env_http_headers.
function codexMcp(servers = [], mode = 'auto') {
  const args = [], env = {}, used = new Set();
  const toml = value => JSON.stringify(value);
  servers.forEach((s, i) => {
    if (s.oauth && s.transport !== 'stdio') return;
    // The orin_ prefix keeps an override from merging into a server of the same name in ~/.codex/config.toml.
    let key = `orin_${String(s.name || 'connector').replace(/[^A-Za-z0-9_-]/g, '_')}`;
    while (used.has(key)) key += '_';
    used.add(key);
    const set = (field, value) => args.push('-c', `mcp_servers.${key}.${field}=${value}`);
    // A connector the user turned on in Orchestaff runs without asking in Auto and Full, as Codex runs its own tools there.
    // The planner connector (approve: true) runs without asking in every mode: its tools are Orchestaff's own.
    if (s.approve || mode === 'auto' || mode === 'full') set('default_tools_approval_mode', toml('approve'));
    if (Number.isFinite(s.toolTimeout)) set('tool_timeout_sec', String(s.toolTimeout));
    const secret = (part, value) => { const name = `ORIN_MCP_SECRET_${i}_${part}`; env[name] = String(value); return name; };
    if (s.transport === 'stdio') {
      const vars = Object.entries(s.env || {}).map(([name, value], j) => [name, secret(`E${j}`, value)]);
      if (vars.length) {
        // env takes any variable name; the name is single-quoted, the value comes from the private variable.
        const assign = vars.map(([name, from]) => `'${name.replace(/'/g, "'\\''")}'="$${from}"`).join(' ');
        set('command', toml('/bin/sh'));
        set('args', toml(['-c', `exec /usr/bin/env ${assign} "$0" "$@"`, s.command, ...(s.args || [])]));
        set('env_vars', toml(vars.map(([, from]) => from)));
      } else {
        set('command', toml(s.command));
        set('args', toml(s.args || []));
      }
    } else {
      set('url', toml(s.url));
      const headers = Object.entries(s.headers || {});
      if (headers.length) set('env_http_headers', `{${headers.map(([name, value], j) => `${toml(name)}=${toml(secret(`H${j}`, value))}`).join(',')}}`);
    }
  });
  return { args, env };
}

// Tools Claude Code may use without a permission prompt. In Auto, Orchestaff refuses prompts, so the connectors the user turned on
// in Orchestaff are allowed by name (Claude names their tools mcp__<server>__<tool>); the planner adds its own server.
// A server with approve: true asks the user itself, so the CLI does not ask a second time in any mode.
const mcpName = name => String(name).replace(/[^A-Za-z0-9_-]/g, '_');
const claudeAllowed = (thread, servers = []) => [...new Set([...(thread.allowed || []), ...(thread.mode === 'auto' ? servers : servers.filter(s => s.approve)).map(s => `mcp__${mcpName(s.name)}`)])];

// The prompt always goes through stdin, so prompt text can never be parsed as a CLI option.
function command(cli, { sessionId, model = '', effort = '', mode = 'auto', mcpConfig, system = '', mcpArgs = [], tools = [], disallowed = [], allowed = [], addDirs = [], pluginDir, disabledSkills = [], ephemeral = false }) {
  const modelArgs = model ? ['--model', model] : [];
  if (cli === 'claude') {
    // The prompt goes to stdin as a stream-json message, and permission prompts and questions come back as control requests.
    // In "ask" Orchestaff shows the permission prompts; in the other modes it denies them, as the CLI does without a person.
    const permission = { ask: ['--permission-mode', 'default'], default: ['--permission-mode', 'default'], read: ['--permission-mode', 'plan'], auto: ['--permission-mode', 'acceptEdits'], full: ['--permission-mode', 'bypassPermissions'] }[mode];
    return ['-p', '--input-format', 'stream-json', '--permission-prompt-tool', 'stdio', '--output-format', 'stream-json', '--include-partial-messages', '--verbose', ...permission, ...modelArgs, ...(ephemeral ? ['--no-session-persistence'] : []), ...(pluginDir ? ['--plugin-dir', pluginDir] : []), ...(disabledSkills.length ? ['--settings', JSON.stringify({ skillOverrides: Object.fromEntries(disabledSkills.map(name => [name, 'off'])) })] : []), ...addDirs.flatMap(dir => ['--add-dir', dir]), ...(effort ? ['--effort', effort] : []), ...(sessionId ? ['--resume', sessionId] : []), ...(mcpConfig ? ['--mcp-config', mcpConfig] : []), ...(system ? ['--append-system-prompt', system] : []), ...(tools.length ? ['--tools', tools.join(',')] : []), ...(disallowed.length ? ['--disallowedTools', disallowed.join(',')] : []), ...(allowed.length ? ['--allowedTools', allowed.join(',')] : [])];
  }
  if (cli === 'codex') return codexServer.args(mode, mcpArgs);
  if (cli === 'copilot') {
    const access = { default: [], read: ['--deny-tool=write', '--deny-tool=shell'], auto: ['--allow-tool=write'], full: ['--allow-all'] }[mode];
    // Copilot accepts a caller-chosen session id, so a new session can be resumed by that same id later.
    return ['--output-format', 'json', '--no-ask-user', '--disable-client-telemetry', ...access, ...modelArgs, ...copilotAcp.effortArgs(model, effort), '--session-id', sessionId];
  }
  throw new Error('Unknown CLI.');
}

const asText = value => (typeof value === 'string' ? value : Array.isArray(value) ? value.map(v => v.text ?? '').join('\n') : JSON.stringify(value ?? ''));

// Applies one JSON event from a CLI to the draft. Returns a session id when the event carries one.
function apply(cli, event, draft) {
  if (cli === 'claude') {
    if (event.type === 'rate_limit_event') { draft.onClaudeLimit?.(event.rate_limit_info); return; }
    if (event.type === 'system' && event.subtype === 'init') {
      // The skills Claude Code loaded for this run, for the Skills panel's budget meter.
      if (Array.isArray(event.skills)) draft.loadedSkills = event.skills.map(String);
      return event.session_id;
    }
    if (event.type === 'prompt_suggestion' && event.suggestion) draft.suggestions = [...new Set([...draft.suggestions, event.suggestion.trim()])];
    if (event.type === 'stream_event') {
      const e = event.event;
      if (e?.type === 'content_block_start' && e.content_block?.type === 'text' && draft.last('text')) draft.parts.push({ type: 'text', text: '' });
      if (e?.type === 'content_block_delta' && e.delta?.type === 'text_delta') draft.write('text', e.delta.text);
      if (e?.type === 'content_block_delta' && e.delta?.type === 'thinking_delta') draft.write('thinking', e.delta.thinking);
    } else if (event.type === 'assistant') {
      // The main agent's last call shows how full the context is. Subagent calls have their own context.
      const u = event.message?.usage;
      if (u && !event.parent_tool_use_id) draft.usage = { used: (u.input_tokens || 0) + (u.cache_creation_input_tokens || 0) + (u.cache_read_input_tokens || 0) + (u.output_tokens || 0), window: draft.usage?.window ?? null };
      // Text already arrived as deltas; only tool calls are taken from the full message.
      for (const block of event.message?.content || []) if (block.type === 'tool_use') draft.tool({ id: block.id, name: block.name, input: block.input });
    } else if (event.type === 'user') {
      for (const block of event.message?.content || []) if (block.type === 'tool_result') draft.toolResult(block.tool_use_id, { output: asText(block.content), isError: !!block.is_error });
    } else if (event.type === 'result') {
      if (event.is_error) {
        const message = asText(event.result) || (event.errors || []).join('\n') || 'Claude Code reported an error.';
        if (event.error === 'authentication_failed' || signedOut('claude', message)) throw signInError(PRESET_NAMES.claude);
        throw new Error(message);
      }
      if (!draft.hasText() && event.result) draft.write('text', event.result);
      const window = Math.max(0, ...Object.values(event.modelUsage || {}).map(m => m.contextWindow || 0));
      if (draft.usage && window) draft.usage.window = window;
      // The result carries the whole turn's tokens (subagents included).
      const u = event.usage;
      if (u) { draft.turn = null; draft.addTurn({ input: (u.input_tokens || 0) + (u.cache_creation_input_tokens || 0), cached: u.cache_read_input_tokens || 0, output: u.output_tokens || 0 }); }
      return event.session_id;
    }
  } else if (cli === 'codex') {
    if (event.type === 'thread.started') return event.thread_id;
    const item = event.item || {};
    if (event.type === 'item.started' && item.type === 'command_execution') draft.tool({ id: item.id, name: 'Command', input: item.command, cwd: item.cwd });
    if (event.type === 'item.completed') {
      if (item.type === 'agent_message') draft.write('text', (draft.last('text') ? '\n\n' : '') + (item.text || ''));
      else if (item.type === 'reasoning') draft.write('thinking', item.text || '');
      else if (item.type === 'command_execution') draft.commandResult(item, item.aggregated_output, item.exit_code);
      else if (item.type === 'file_change') { draft.tool({ id: item.id, name: 'File change', input: item.changes }); draft.toolResult(item.id, { output: item.status || 'applied' }); }
      else if (item.type === 'mcp_tool_call') { draft.tool({ id: item.id, name: `${item.server}.${item.tool}`, input: item.arguments }); draft.toolResult(item.id, { output: asText(item.result?.content), isError: item.status === 'failed' }); }
    }
    // Codex counts cached input inside input_tokens.
    if (event.type === 'turn.completed' && event.usage) draft.addTurn({ input: (event.usage.input_tokens || 0) - (event.usage.cached_input_tokens || 0), cached: event.usage.cached_input_tokens || 0, output: event.usage.output_tokens || 0 });
    if (event.type === 'turn.failed') throw new Error(event.error?.message || 'Codex turn failed.');
    if (event.type === 'error') throw new Error(event.message || 'Codex error.');
  } else if (cli === 'copilot') {
    const d = event.data || {};
    if (event.type === 'assistant.message_start' && draft.last('text')?.text) draft.parts.push({ type: 'text', text: '' });
    else if (event.type === 'assistant.message_delta') { draft.streamed.add(d.messageId); draft.write('text', d.deltaContent); }
    else if (event.type === 'assistant.reasoning_delta') draft.write('thinking', d.deltaContent);
    else if (event.type === 'assistant.message') {
      if (d.content && !draft.streamed.has(d.messageId)) draft.write('text', (draft.last('text')?.text ? '\n\n' : '') + d.content);
      for (const t of d.toolRequests || []) draft.tool({ id: t.toolCallId, name: t.name, input: t.arguments });
    } else if (event.type === 'tool.execution_start') draft.tool({ id: d.toolCallId, name: d.toolName, input: d.arguments });
    else if (event.type === 'tool.execution_complete') draft.toolResult(d.toolCallId, { output: asText(d.result?.content ?? d.error?.message ?? d.error), isError: d.success === false || !!d.error, unconfirmed: d.success !== true });
    else if (/error$/.test(event.type) && !event.ephemeral) throw new Error(d.message || d.error?.message || 'GitHub Copilot reported an error.');
  }
  return null;
}

// A signed-out CLI fails its turn with one of these messages. Codex patterns are guesses from its error texts.
const SIGNED_OUT = {
  claude: /OAuth session expired|Not logged in|Please run \/login|Login expired|Failed to authenticate|Invalid API key · Please run/i,
  codex: /Not logged in|codex login|401 Unauthorized|refresh token .*(expired|already been used|revoked)|token_expired|re-?authenticate/i,
  copilot: /Not authenticated|Not logged in|please (run|use) \/login|authentication required|401 Unauthorized|Sign in to GitHub/i,
  // Measured 2026-12-08 with agy 1.5.25 and no sign-in (an empty HOME): the turn fails with "Authentication required".
  agy: /not authenticated|authentication required|auth(entication)? (is )?required|Log in with Google|not logged in|please (log|sign) in/i
};
const PRESET_NAMES = { claude: 'Claude Code', codex: 'Codex' };
const signedOut = (cli, text) => !!SIGNED_OUT[cli]?.test(String(text || ''));
function signInError(name) {
  return Object.assign(new Error(`${name} is signed out or its sign-in expired. Select Sign in and finish the page in your browser. Orchestaff then sends your message again.`), { signIn: true });
}
// The CLI's own browser sign-in. Only CLIs with a non-interactive login command are listed.
const LOGIN = { claude: ['auth', 'login', '--claudeai'], codex: ['login'], copilot: ['login', '--web-flow'] };
function signInHint(name, error, connectionId) {
  if (error?.signInCommand) return { signInCommand: error.signInCommand };
  if (!error?.signIn && !signedOut(name, error?.message)) return {};
  if (LOGIN[name]) return { signIn: connectionId };
  return name === 'agy' ? { signInCommand: name } : {};
}
const LOGOUT = { claude: ['auth', 'logout'], codex: ['logout'], agy: ['logout'] };
const STATUS = { claude: ['auth', 'status', '--json'], codex: ['login', 'status'], agy: ['login', '--status'] };
// Runs one of the CLI's own account commands. Orchestaff reads no credential, and the output can name the account, so only
// the caller sees it.
function account(cli, args, { signal } = {}) {
  const executable = cliPath(cli);
  const child = track(spawn(executable, args, { cwd: os.homedir(), env: { ...childEnv(), ...(cli === 'claude' && managedPath(cli) ? { DISABLE_UPDATES: '1' } : {}) }, stdio: ['ignore', 'pipe', 'pipe'], signal }));
  let output = '';
  const keep = chunk => { output = (output + chunk).slice(-4000); };
  child.stdout.on('data', keep); child.stderr.on('data', keep);
  return new Promise((resolve, reject) => {
    child.on('error', reject);
    child.on('close', code => resolve({ code, output }));
  });
}
async function changeSignIn(cli, args, options) {
  const { code, output } = await account(cli, args, options);
  if (code !== 0) throw new Error(output.trim().split('\n').at(-1) || `${cli} ${args.join(' ')} exited with code ${code}.`);
}
async function login(cli, options) {
  if (!cliPath(cli) || !LOGIN[cli]) throw new Error('This CLI has no sign-in command Orchestaff can run. Sign in from Terminal.');
  await changeSignIn(cli, LOGIN[cli], options);
}
async function logout(cli) {
  if (!cliPath(cli) || !LOGOUT[cli]) throw new Error('This CLI has no sign-out command Orchestaff can run. Sign out from Terminal.');
  await changeSignIn(cli, LOGOUT[cli], { signal: AbortSignal.timeout(30000) });
}
// true, false, or null when the CLI does not say (no status command, or an older version without one).
async function signedIn(cli) {
  if (!cliPath(cli) || !STATUS[cli]) return null;
  const { output } = await account(cli, STATUS[cli], { signal: AbortSignal.timeout(30000) }).catch(() => ({ output: '' }));
  if (/not (logged|signed) in|"loggedIn":\s*false/i.test(output)) return false;
  return /^(logged|signed) in\b|"loggedIn":\s*true/im.test(output) || null;
}


// Session files supply context usage when the CLI did not stream it.
async function run(options) {
  let session = options.thread.sessionId;
  const result = await runTurn({ ...options, onSession: id => { session = id; options.onSession(id); } });
  if (!options.draft.usage && !result.stopped) options.draft.usage = usage.fromSession(options.preset.cli, session);
  return result;
}

// How long a turn waits for the output pipes after the CLI exits.
const EXIT_GRACE_MS = 400;

// Claude Code runs in a ClaudeSession that can outlive the turn; see claude-session.js.
const sessions = new Map(); // thread id -> ClaudeSession

async function claudeTurn({ preset, thread, input, resume, system, cwd, env, executable, mcpServers, addDirs = [], pluginDir, disabledSkills = [], draft, signal, onSession, approve, question, background }) {
  const key = JSON.stringify([thread.model || '', thread.effort || '', thread.mode, cwd, system || '', mcpServers || [], thread.tools || [], thread.disallowed || [], thread.allowed || [], addDirs, pluginDir, disabledSkills]);
  let session = thread.id ? sessions.get(thread.id) : null;
  // A wake-up turn that began while this message was being prepared ends first; its reply is saved before this one.
  while (session?.busy) {
    await session.turnEnded();
    if (signal.aborted) return { stopped: true };
    session = sessions.get(thread.id);
  }
  // The same process takes the next message while it is open, with the same settings and session. While its tasks run,
  // it is kept even when the connector config changed (a refreshed token): the runner blocks setting changes then.
  const reusable = session?.open && !thread.replay && session.sessionId && session.sessionId === resume && (session.key === key || session.tasks.length > 0);
  if (session && !reusable) {
    if (session.open && session.tasks.length) throw new Error('Background tasks are running in this conversation. Stop them first.');
    session.closeInput(); session.kill();
    session = null;
  }
  if (!session) {
    let configDir, mcpConfig;
    if (mcpServers?.length) {
      configDir = fs.mkdtempSync(path.join(os.tmpdir(), 'orin-mcp-'));
      mcpConfig = path.join(configDir, 'config.json');
      fs.writeFileSync(mcpConfig, JSON.stringify(claudeMcpConfig(mcpServers)), { mode: 0o600 });
    }
    const cleanup = () => { if (configDir) fs.rmSync(configDir, { recursive: true, force: true }); };
    let child;
    try { child = track(spawn(executable, command('claude', { ...thread, sessionId: resume, mcpConfig, system, addDirs, pluginDir, disabledSkills, allowed: claudeAllowed(thread, mcpServers) }), { cwd, env, stdio: ['pipe', 'pipe', 'pipe'] })); }
    catch (error) { cleanup(); throw error; }
    const id = thread.id;
    session = new ClaudeSession({
      child, key, sessionId: resume, name: preset.name, cleanup,
      hooks: { ...background, onClose: s => { if (id && sessions.get(id) === s) sessions.delete(id); background?.onClose?.(s); } },
      apply: (event, d) => apply('claude', event, d),
      fail: error => (signedOut('claude', error.message) && !error.signIn ? signInError(preset.name) : error)
    });
    if (id) sessions.set(id, session);
  }
  return session.send(input, { draft, signal, mode: thread.mode, approve, question, onSession });
}
// The background tasks of a conversation's open Claude Code process, and actions on them.
function background(threadId) {
  const session = sessions.get(threadId);
  return session?.alive ? { tasks: session.tasks, busy: session.busy, stopTask: id => session.stopTask(id), end: () => { session.closeInput(); session.kill(); } } : null;
}

// A CLI gets the user's environment, as in Terminal (proxies, CA files, provider settings), minus Electron's and Orchestaff's
// own switches: ELECTRON_RUN_AS_NODE would change how a Node-based CLI starts.
function childEnv() {
  return { ...Object.fromEntries(Object.entries(process.env).filter(([key]) => !/^(ELECTRON_|ORIN_)/.test(key))), PATH: searchPath().join(path.delimiter), NO_COLOR: '1' };
}

function runTurn({ preset, thread, history, prompt, images = [], imageFallback, replayLimit, system, cwd, mcpServers, addDirs, pluginDir, disabledSkills, draft, signal, onSession, approve, question, background: hooks }) {
  const executable = cliPath(preset.cli);
  if (!executable) throw new Error(`${preset.name} is not installed or not on PATH.`);
  let resume = thread.replay ? null : thread.sessionId;
  // A new session gets the transcript; a resumed session that missed turns on other models gets only those (catchUp).
  const input = thread.replay || (!thread.sessionId && history.length) ? replayPrompt(history, prompt, replayLimit)
    : thread.catchUp != null && thread.catchUp < history.length ? catchUpPrompt(history.slice(thread.catchUp), prompt, replayLimit) : prompt;
  const env = { ...childEnv(), COPILOT_AUTO_UPDATE: 'false' };
  if (preset.cli === 'claude' && managedPath('claude')) env.DISABLE_UPDATES = '1';
  // A planner's dispatch and wait calls take up to 4 minutes (planner.js WAIT_MS); this limit must stay above that.
  // Screen control waits for the user's approval inside its tool call (screen.js).
  if (thread.planner || mcpServers?.some(s => s.toolTimeout)) env.MCP_TOOL_TIMEOUT = String(45 * 60 * 1000);
  if (preset.cli === 'claude') {
    const content = images.length ? [
      ...images.map(({ mediaType, data }) => ({ type: 'image', source: { type: 'base64', media_type: mediaType, data } })),
      ...(input ? [{ type: 'text', text: input }] : [])
    ] : input;
    return claudeTurn({ preset, thread, input: content, resume, system, cwd, env, executable, mcpServers, addDirs, pluginDir, disabledSkills, draft, signal, onSession, approve, question, background: hooks });
  }
  if (preset.agent) return addedTurn({ preset, executable, env, cwd, input, images, imageFallback, resume, thread, draft, signal, onSession, approve, mcpServers, freshInput: history.length ? replayPrompt(history, prompt, replayLimit) : prompt });
  if (preset.cli === 'agy') return agyAcp.run({ executable, env, cwd, input, images, imageFallback, resume, thread, draft, signal, onSession, approve, mcpServers, addDirs });
  const codexConfig = preset.cli === 'codex' ? codexMcp(mcpServers, thread.mode) : { args: [], env: {} };
  Object.assign(env, codexConfig.env);
  if (preset.cli === 'codex') return codexServer.run({ images, mode: thread.mode || 'auto', addDirs, disabledSkills, executable, env, cwd, input, resume, model: thread.model, effort: thread.effort, draft, signal, onSession, approve, question, config: codexConfig.args });
  if (preset.cli === 'copilot' && thread.mode === 'ask') return copilotAcp.run({ images, imageFallback, executable, env, cwd, input, resume, model: thread.model, effort: thread.effort, draft, signal, onSession, approve });
  if (preset.cli === 'copilot' && !resume) { resume = crypto.randomUUID(); onSession(resume); }
  const child = track(spawn(executable, command(preset.cli, { ...thread, sessionId: resume, system, mcpArgs: codexConfig.args }), { cwd, env, stdio: ['pipe', 'pipe', 'pipe'] }));
  child.stdin.on('error', () => {});
  child.stdin.end(input);
  let pending = '', stderr = '', failure = null;
  const handle = line => {
    if (!line.trim()) return;
    let event;
    try { event = JSON.parse(line); } catch { if (!signal.aborted) draft.write('text', line + '\n'); return; }
    try { const session = apply(preset.cli, event, draft); if (session) onSession(session); }
    catch (error) { failure ||= error; }
  };
  child.stdout.setEncoding('utf8');
  child.stdout.on('data', chunk => {
    const lines = (pending + chunk).split('\n');
    pending = lines.pop();
    lines.forEach(handle);
  });
  child.stderr.setEncoding('utf8');
  child.stderr.on('data', chunk => { stderr = (stderr + chunk).slice(-16000); });
  const stop = () => {
    child.kill('SIGTERM');
    const kill = setTimeout(() => child.kill('SIGKILL'), 1500);
    kill.unref(); child.once('exit', () => clearTimeout(kill));
  };
  signal.addEventListener('abort', stop, { once: true });
  if (signal.aborted) stop();
  // 'close' waits for every holder of the output pipes. A background process that the agent started (a dev server,
  // `npm start`) inherits them, so the turn also ends shortly after the CLI exits. Orchestaff leaves such processes running.
  return new Promise((resolve, reject) => {
    let done = false, timer = null;
    const finish = (code, killedBy) => {
      if (done) return;
      done = true;
      clearTimeout(timer);
      signal.removeEventListener('abort', stop);
      handle(pending); pending = '';
      child.stdout.removeAllListeners('data'); child.stderr.removeAllListeners('data');
      child.stderr.destroy(); child.unref();
      child.stdout.destroy();
      if (signal.aborted) resolve({ stopped: true });
      else if (failure) reject(signedOut(preset.cli, failure.message) && !failure.signIn ? signInError(preset.name) : failure);
      else if (code === 0) resolve({});
      else reject(signedOut(preset.cli, stderr) ? signInError(preset.name) : new Error(stderr.trim() || `${preset.name} exited with ${killedBy || `code ${code}`}.`));
    };
    child.on('error', reject);
    child.on('exit', (code, killedBy) => { timer = setTimeout(() => finish(code, killedBy), EXIT_GRACE_MS); });
    child.on('close', finish);
  });
}

// A turn of a CLI that the user added. Its sign-in runs in Terminal, because each CLI has its own steps.
async function addedTurn({ preset, ...options }) {
  try { return await (preset.agent.protocol === 'text' ? textAgent : acpAgent).run({ preset, ...options }); }
  catch (error) { throw addedError(preset, error); }
}
function addedError(preset, error) {
  if (error?.code !== acpAgent.AUTH_REQUIRED) return error;
  const command = preset.agent.login;
  return Object.assign(new Error(`${preset.name} is signed out. Sign in from Terminal, then send your message again.`), { signIn: true, ...(command ? { signInCommand: command } : {}) });
}
async function listAddedModels(preset) {
  const executable = cliPath(preset.cli, true);
  if (!executable) throw new Error(`${preset.name} is not installed or not on PATH.`);
  if (preset.agent.protocol === 'text') return { models: [], efforts: [] };
  try { return await acpAgent.listModels({ executable, preset, env: childEnv() }); }
  catch (error) { throw addedError(preset, error); }
}

// One short request without a session, tools, or files, for helper text such as suggested replies.
// It runs in the temporary folder with read-only access and low effort, and returns the reply text.
// Claude Code: --tools '' also removes ToolSearch, so the user's MCP tools would go in full (~85k tokens a call);
// --strict-mcp-config loads none.
function completeArgs(cli, model) {
  if (cli === 'codex') return ['exec', '--json', '--skip-git-repo-check', '--ephemeral', '--sandbox', 'read-only', '-c', 'approval_policy="never"', '-c', 'model_reasoning_effort="low"', ...(model ? ['--model', model] : []), '-'];
  if (cli === 'claude') return ['-p', '--output-format', 'stream-json', '--verbose', '--tools', '', '--strict-mcp-config', '--setting-sources', '', '--system-prompt', 'Return only the requested short answer.', '--no-session-persistence', ...(model ? ['--model', model] : [])];
  return command(cli, { model, effort: 'low', mode: 'read', sessionId: cli === 'copilot' ? crypto.randomUUID() : undefined });
}
function complete({ preset, model = '', prompt, signal }) {
  const executable = cliPath(preset.cli);
  if (!executable) return Promise.reject(new Error(`${preset.name} is not installed.`));
  const draft = new Draft();
  const env = { ...childEnv(), COPILOT_AUTO_UPDATE: 'false' };
  if (preset.cli === 'claude' && managedPath('claude')) env.DISABLE_UPDATES = '1';
  const child = track(spawn(executable, completeArgs(preset.cli, model), { cwd: os.tmpdir(), env, stdio: ['pipe', 'pipe', 'ignore'], signal }));
  child.stdin.on('error', () => {});
  child.stdin.end(prompt);
  let pending = '';
  child.stdout.setEncoding('utf8');
  child.stdout.on('data', chunk => {
    const lines = (pending + chunk).split('\n');
    pending = lines.pop();
    for (const line of lines) { try { apply(preset.cli, JSON.parse(line), draft); } catch {} }
  });
  return new Promise((resolve, reject) => {
    child.on('error', reject);
    child.on('close', code => {
      try { if (pending.trim()) apply(preset.cli, JSON.parse(pending), draft); } catch {}
      const text = draft.parts.filter(p => p.type === 'text').map(p => p.text).join('\n');
      if (text.trim()) resolve(text); else reject(new Error(`${preset.name} exited with code ${code}.`));
    });
  });
}

const children = new Set();
function track(child) { children.add(child); child.once('exit', () => children.delete(child)); child.once('error', () => children.delete(child)); return child; }
function closeAll() { for (const child of children) child.kill('SIGKILL'); children.clear(); sessions.clear(); }

module.exports = { listAddedModels, childEnv, closeAll, background, claudeMcpConfig, codexMcp, claudeAllowed, searchPath, cliPath, command, apply, run, complete, completeArgs, login, logout, signedIn, signedOut, signInHint, LOGIN, LOGOUT };
