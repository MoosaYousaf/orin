const crypto = require('node:crypto');
const { presets } = require('./catalog');

// CLIs that the user adds. Known ones speak the Agent Client Protocol (ACP); their commands come from the public ACP
// registry (cdn.agentclientprotocol.com). Any other CLI needs a command, and a protocol: acp, or text (the prompt goes to
// stdin and the reply comes from stdout). Each saved CLI (store.data.clis) becomes a preset, so the rest of the app sees
// it as one more CLI connection. The prefix keeps "claude" typed as a custom command apart from the built-in Claude Code.
const PREFIX = 'added:';

// OpenCode 1.x runs commands and edits without asking unless its rules say "ask" (measured with 1.19.6). Later rules win.
const opencodeRules = mode => (mode === 'full' ? { '*': 'allow' } : { '*': 'ask', read: 'allow', glob: 'allow', grep: 'allow', list: 'allow', ...(mode === 'read' ? { edit: 'deny', bash: 'deny' } : {}) });
const KNOWN = {
  opencode: { name: 'OpenCode', company: 'Anomaly', command: 'opencode', args: ['acp'], login: 'opencode auth login', env: mode => ({ OPENCODE_PERMISSION: JSON.stringify(opencodeRules(mode)) }) },
  grok: { name: 'Grok Build', company: 'xAI', command: 'grok', args: ['--no-auto-update', 'agent', 'stdio'], login: 'grok login' },
  muse: { name: 'Muse Code', company: 'Meta', command: 'muse', args: ['acp'], login: 'muse login', logo: 'meta', env: () => ({ MUSE_EXPERIMENTAL_ACP: 'on' }) },
  kimi: { name: 'Kimi Code', company: 'Moonshot AI', command: 'kimi', args: ['acp'], login: 'kimi login' },
  qwen: { name: 'Qwen Code', company: 'Alibaba', command: 'qwen', args: ['--acp'], login: 'qwen' },
  cursor: { name: 'Cursor', company: 'Cursor', command: 'cursor-agent', args: ['acp'], login: 'cursor-agent login' },
  mistral: { name: 'Mistral Vibe', company: 'Mistral AI', command: 'vibe-acp', args: [], login: 'vibe' },
  gemini: { name: 'Gemini CLI', company: 'Google', command: 'gemini', args: ['--acp'], login: 'gemini' },
  kiro: { name: 'Kiro', company: 'Amazon', command: 'kiro-cli', args: ['acp'], login: 'kiro-cli login' },
  goose: { name: 'goose', company: 'Block', command: 'goose', args: ['acp'], login: 'goose configure' },
  cline: { name: 'Cline', company: 'Cline', command: 'cline', args: ['--acp'], login: 'cline auth' },
  kilocode: { name: 'Kilo Code', company: 'Kilo', command: 'kilo', args: ['acp'], login: 'kilo auth login' },
  junie: { name: 'Junie', company: 'JetBrains', command: 'junie', args: ['--acp=true'], login: 'junie' },
  devin: { name: 'Devin', company: 'Cognition', command: 'devin', args: ['acp'], login: 'devin' },
  codebuddy: { name: 'CodeBuddy', company: 'Tencent', command: 'codebuddy', args: ['--acp'], login: 'codebuddy' },
  qoder: { name: 'Qoder', company: 'Qoder', command: 'qodercli', args: ['--acp'], login: 'qodercli' },
  bob: { name: 'Bob', company: 'IBM', command: 'bob', args: ['acp'], login: 'bob', logo: 'ibm' }
};
const PROTOCOLS = ['acp', 'text'];
const EFFORTS = ['low', 'medium', 'high', 'xhigh', 'max'];
const NOTE = {
  acp: 'Asks before an action only when this CLI asks. Check its own permission settings.',
  text: 'Sends the conversation to the command and shows its output. The CLI controls its own access.'
};

// "--flag 'two words'" → ['--flag', 'two words']. No shell runs, so $, |, and ; have no meaning.
function splitArgs(text) {
  const out = [];
  let word = '', open = false, quote = '';
  for (const char of String(text || '')) {
    if (quote) { if (char === quote) quote = ''; else word += char; }
    else if (char === '"' || char === "'") { quote = char; open = true; }
    else if (/\s/.test(char)) { if (open || word) out.push(word); word = ''; open = false; }
    else word += char;
  }
  if (quote) throw new Error('A quotation mark in the arguments is not closed.');
  if (open || word) out.push(word);
  return out;
}

// input: { agent } for a known CLI, or { name, command, args, protocol, logo } for any other. id: the CLI to change.
function record(input, id) {
  const known = Object.hasOwn(KNOWN, input.agent || '') ? KNOWN[input.agent] : null;
  if (input.agent && !known) throw new Error('Unknown CLI.');
  if (known) return { id: `cli-${input.agent}`, agent: input.agent, name: known.name };
  const name = String(input.name || '').trim().slice(0, 60);
  const command = String(input.command || '').trim();
  if (!name) throw new Error('Give the CLI a name.');
  if (command.length > 1000 || !/^[\w][\w.+-]*$/.test(command) && !/^(~\/|\/)[^\0\n]+$/.test(command)) throw new Error('Enter the command name, for example mycli, or its full path. Put the arguments in their own field.');
  const args = splitArgs(input.args);
  if (args.length > 50 || args.some(arg => arg.length > 1000 || arg.includes('\0'))) throw new Error('The arguments are too long.');
  if (!PROTOCOLS.includes(input.protocol)) throw new Error('Choose how Orchestaff talks to the CLI.');
  return { id: id || `cli-${crypto.randomUUID()}`, name, command, args, protocol: input.protocol, logo: /^[a-z]{1,30}$/.test(input.logo || '') ? input.logo : '' };
}

function preset(saved) {
  const known = saved.agent ? KNOWN[saved.agent] : null;
  if (saved.agent && !known) return null;
  const spec = known ? { ...known, protocol: 'acp', logo: known.logo || saved.agent } : { ...saved, company: '', login: '' };
  const acp = spec.protocol === 'acp';
  return { kind: 'cli', cli: PREFIX + spec.command, name: saved.name, route: 'subscription', note: NOTE[spec.protocol],
    efforts: ['', ...EFFORTS.filter(level => acp && saved.efforts?.includes(level))], customModels: acp, asks: acp,
    // A text CLI has no permission requests, so Orchestaff can promise no other access mode.
    ...(acp ? {} : { access: ['default'] }), models: [{ id: '', label: 'CLI default' }],
    agent: { protocol: spec.protocol, command: spec.command, args: spec.args, env: spec.env || (() => ({})), login: spec.login, logo: spec.logo || '', company: spec.company } };
}

// Makes the presets match the saved list.
function register(list = []) {
  for (const id of Object.keys(presets)) if (presets[id].agent) delete presets[id];
  for (const saved of list) {
    if (!saved?.agent && !(typeof saved?.command === 'string' && Array.isArray(saved.args) && PROTOCOLS.includes(saved.protocol))) continue;
    const made = preset(saved);
    if (made) presets[saved.id] = made;
  }
}

const known = () => Object.entries(KNOWN).map(([id, k]) => ({ id, name: k.name, company: k.company, command: k.command, logo: k.logo || id }));

module.exports = { PREFIX, KNOWN, known, record, register, preset, splitArgs };
