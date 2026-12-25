const { spawn } = require('node:child_process');
const os = require('node:os');
const acp = require('./copilot-acp');

// Antigravity runs `agy acp`, the official ACP server, in every mode. The unmodified agy keeps its own sign-in,
// tools, and agent loop; Orchestaff only shows the stream and answers permission requests. Google's terms allow this
// ("wrapping it with a third-party user interface"); they forbid using agy as a model proxy for another agent loop.
// Each Orchestaff mode maps to an agy mode and to an answer for the requests agy still sends.
const MODES = {
  ask: { mode: 'default' }, // Orchestaff asks the user
  default: { mode: 'default', answer: 'deny' },
  read: { mode: 'plan', answer: 'deny' },
  auto: { mode: 'accept-edits', answer: 'deny' },
  full: { mode: 'auto', answer: 'allow' }
};

// The model, thinking level, and mode are session options. A loaded session keeps its last values, so all are set each turn.
function setup({ model, effort, mode }) {
  return async (request, session, sessionId) => {
    const set = (configId, value) => request('session/set_config_option', { sessionId, configId, value });
    if (model) await set('model', model);
    if (effort) await set('thought_level', effort);
    await set('mode', MODES[mode].mode);
  };
}

function run({ thread, approve, mcpServers = [], addDirs = [], ...rest }) {
  const { model = '', effort = '', mode = 'ask' } = thread;
  const policy = MODES[mode] || MODES.ask;
  return acp.run({ ...rest, model, effort, name: 'Antigravity', args: ['acp', ...addDirs.flatMap(dir => ['--add-dir', dir])], setup: setup({ model, effort, mode: MODES[mode] ? mode : 'ask' }),
    approve: policy.answer ? undefined : approve, answer: policy.answer, mcp: capabilities => acp.acpMcp(mcpServers, capabilities),
    // In Auto, agy asks before connector tools (titles like "Run mcp_<server>_<tool>"); Orchestaff's own connectors are allowed.
    // The name must start the title: a title can also quote text that the model chose.
    trusted: mode === 'auto' ? tool => connectorTool(tool, mcpServers) : undefined });
}

const connectorTool = (title, servers) => {
  const name = String(title).toLowerCase().replace(/^run\s+/, '');
  return servers.some(s => name.startsWith(`mcp_${String(s.name).toLowerCase().replace(/[^a-z0-9]/g, '_')}_`));
};

// The models the signed-in account can use: the model option of a new session, which agy fills from the account's plan.
// The session gets no prompt, so it uses no quota. agy saves even an empty session (about 400 KB), so it is closed
// and then deleted by its id with `agy conversations clean`; the daily refresh would otherwise leave one each day.
function listModels({ executable, env, timeout = 30000 }) {
  return new Promise((resolve, reject) => {
    const child = spawn(executable, ['acp'], { cwd: os.tmpdir(), env, stdio: ['pipe', 'pipe', 'ignore'] });
    let done = false, models = null, sessionId = null;
    const timer = setTimeout(() => (models ? end(null, models) : end(new Error('Antigravity did not list its models in time.'))), timeout);
    const end = (error, value) => {
      if (done) return;
      done = true; clearTimeout(timer); child.kill('SIGTERM');
      if (sessionId) child.once('exit', () => spawn(executable, ['conversations', 'clean', '--yes', sessionId], { env, stdio: 'ignore' }).on('error', () => {}));
      error ? reject(error) : resolve(value);
    };
    const write = message => { if (child.stdin.writable) child.stdin.write(JSON.stringify({ jsonrpc: '2.0', ...message }) + '\n'); };
    child.stdin.on('error', () => {});
    child.on('error', error => end(error));
    child.on('close', code => (models ? end(null, models) : end(new Error(`Antigravity exited with code ${code}.`))));
    let pending = '';
    child.stdout.setEncoding('utf8');
    child.stdout.on('data', chunk => {
      const lines = (pending + chunk).split('\n');
      pending = lines.pop();
      for (const line of lines) {
        let message; try { message = JSON.parse(line); } catch { continue; }
        if (message.error && (message.id === 1 || message.id === 2)) return end(new Error(message.error.message || 'Antigravity could not list its models.'));
        if (message.id === 1) write({ id: 2, method: 'session/new', params: { cwd: os.tmpdir(), mcpServers: [] } });
        else if (message.id === 2) {
          const option = (message.result?.configOptions || []).find(o => o.id === 'model');
          models = (option?.options || []).filter(o => o.value).map(o => ({ id: o.value, label: o.name || o.value, ...(o.value === option.currentValue ? { isDefault: true } : {}) }));
          sessionId = message.result?.sessionId || null;
          if (!sessionId) return end(null, models);
          write({ id: 3, method: 'session/close', params: { sessionId } });
        } else if (message.id === 3) return end(null, models);
      }
    });
    write({ id: 1, method: 'initialize', params: { protocolVersion: 1, clientCapabilities: { fs: { readTextFile: false, writeTextFile: false }, terminal: false }, clientInfo: { name: 'orin', title: 'Orchestaff', version: '1' } } });
  });
}

module.exports = { MODES, run, listModels, connectorTool };
