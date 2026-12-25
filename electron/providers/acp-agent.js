const { spawn } = require('node:child_process');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const acp = require('./copilot-acp');

// Any CLI that speaks ACP and that the user added (agents.js). The connection code is the one of Copilot. Models, efforts,
// and modes come from the session's own options, because each agent names them in its own way.
const AUTH_REQUIRED = -32000;
const last = id => String(id || '').split(/[#/]/).pop();
const isPlan = id => /^(plan|read[-_ ]?only)$/i.test(last(id));
const isBypass = id => /yolo|bypass|full|auto-?approve|always|danger|autopilot/i.test(last(id));

const choices = option => (option?.options || []).flatMap(o => (Array.isArray(o.options) ? o.options : [o])).filter(o => o.value);
const optionOf = (session, category, pattern) => {
  const list = session?.configOptions || [];
  return list.find(o => o.category === category) || list.find(o => pattern.test(o.id));
};
// { list: [id], current, set(id) } of the agent's modes, from the config options or the older "modes" field.
function modesOf(session, request, sessionId) {
  const option = optionOf(session, 'mode', /^mode$/);
  if (option) return { list: choices(option).map(o => o.value), current: option.currentValue, set: value => request('session/set_config_option', { sessionId, configId: option.id, value }) };
  const modes = session?.modes;
  return modes ? { list: (modes.availableModes || []).map(m => m.id), current: modes.currentModeId, set: modeId => request('session/set_mode', { sessionId, modeId }) } : null;
}

function setup({ name, model, effort, mode }) {
  return async (request, session, sessionId) => {
    if (model) {
      const option = optionOf(session, 'model', /^model$/);
      if (!option && session?.models) await request('session/set_model', { sessionId, modelId: model });
      else await request('session/set_config_option', { sessionId, configId: option?.id || 'model', value: model });
    }
    const thinking = optionOf(session, 'thought_level', /effort|thought|reasoning/i);
    if (effort && choices(thinking).some(o => o.value === effort)) await request('session/set_config_option', { sessionId, configId: thinking.id, value: effort });
    const modes = modesOf(session, request, sessionId);
    if (mode === 'read') {
      const plan = modes?.list.find(isPlan);
      if (!plan) throw new Error(`${name} offers no read-only mode. Choose another access mode.`);
      if (modes.current !== plan) await modes.set(plan);
    } else if (modes && (isPlan(modes.current) || (isBypass(modes.current) && mode !== 'full'))) {
      // A plan mode from an earlier turn, or a mode that skips every request, does not fit the chosen access mode.
      const normal = modes.list.find(id => !isPlan(id) && !isBypass(id));
      if (!normal) throw new Error(`${name} has no mode that asks first. Choose Full access or change its settings.`);
      await modes.set(normal);
    }
  };
}

// True when each file of a tool call is in the folder, also after symbolic links. A call that names no file is not.
function inside(call, cwd) {
  const real = file => {
    let at = path.resolve(cwd, file), rest = '';
    for (;;) {
      try { return path.join(fs.realpathSync(at), rest); }
      catch { if (path.dirname(at) === at) return null; rest = path.join(path.basename(at), rest); at = path.dirname(at); }
    }
  };
  const root = fs.realpathSync(cwd);
  const files = [...(call.locations || []).map(l => l?.path), ...(call.content || []).filter(c => c?.type === 'diff').map(c => c.path)];
  return files.length > 0 && files.every(file => { const at = typeof file === 'string' && real(file); return !!at && (at === root || at.startsWith(root + path.sep)); });
}
// The kinds that a mode allows without a question, inside the workspace. All other requests are denied.
const ALLOWED = { read: ['read', 'search'], auto: ['read', 'search', 'edit'], default: [] };

function run({ preset, thread, approve, cwd, mcpServers = [], env, ...rest }) {
  const { model = '', effort = '', mode = 'ask' } = thread;
  return acp.run({ ...rest, cwd, env: { ...env, ...preset.agent.env(mode) }, model, effort, name: preset.name, args: preset.agent.args,
    setup: setup({ name: preset.name, model, effort, mode }), approve: mode === 'ask' ? approve : undefined, answer: mode === 'full' ? 'allow' : 'deny',
    trusted: (tool, call) => !!ALLOWED[mode]?.includes(call.kind) && inside(call, cwd), mcp: capabilities => acp.acpMcp(mcpServers, capabilities) });
}

// The models and efforts of a new session. It gets no prompt, so it uses no quota. It is deleted or closed when the agent
// can do that. Rejects with { signIn: true } when the CLI has no sign-in.
async function listModels({ executable, preset, env, timeout = 45000 }) {
  const cwd = fs.mkdtempSync(path.join(os.tmpdir(), 'orin-models-'));
  const child = spawn(executable, preset.agent.args, { cwd, env: { ...env, ...preset.agent.env('read') }, stdio: ['pipe', 'pipe', 'ignore'] });
  const agent = acp.connect(child, { name: preset.name });
  const timer = setTimeout(() => agent.fail(new Error(`${preset.name} did not list its models in time.`)), timeout);
  try {
    const { session, init } = await acp.open(agent.request, { cwd });
    const option = optionOf(session, 'model', /^model$/), current = option?.currentValue ?? session.models?.currentModelId;
    const list = option ? choices(option).map(o => ({ id: o.value, label: o.name || o.value })) : (session.models?.availableModels || []).map(m => ({ id: m.modelId, label: m.name || m.modelId }));
    const can = init?.agentCapabilities?.sessionCapabilities || {}, method = can.delete ? 'session/delete' : can.close ? 'session/close' : null;
    if (method) await agent.request(method, { sessionId: session.sessionId }).catch(() => {});
    return { models: list.map(m => (m.id === current ? { ...m, isDefault: true } : m)), efforts: choices(optionOf(session, 'thought_level', /effort|thought|reasoning/i)).map(o => o.value) };
  } finally {
    clearTimeout(timer);
    child.kill('SIGTERM');
    fs.rmSync(cwd, { recursive: true, force: true });
  }
}

module.exports = { AUTH_REQUIRED, run, listModels, inside };
