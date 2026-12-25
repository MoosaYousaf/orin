#!/usr/bin/env node
// An ACP agent that the user added. argv: acp, or text (a plain CLI). FAKE_AGENT sets a behavior:
// signed-out, no-plan, no-load, or bypass (its current mode skips every request).
const fs = require('node:fs');
const readline = require('node:readline');
const behavior = process.env.FAKE_AGENT || '';
if (process.argv[2] === 'text') {
  const input = fs.readFileSync(0, 'utf8');
  if (behavior === 'fail') { console.error('\x1b[31mno account\x1b[0m'); process.exit(3); }
  if (behavior === 'silent') process.exit(0);
  process.stdout.write('\x1b[3'); setTimeout(() => process.stdout.write(`2mYou said:\x1b[0m ${input.trim().split('\n').at(-1)}\n`), 30);
  return;
}
const out = message => process.stdout.write(JSON.stringify({ jsonrpc: '2.0', ...message }) + '\n');
const update = (sessionId, u) => out({ method: 'session/update', params: { sessionId, update: u } });
const state = { model: 'maker/big', mode: behavior === 'bypass' ? 'yolo' : 'build', effort: 'medium', auth: false };
const options = () => [
  { id: 'model', category: 'model', currentValue: state.model, options: [{ group: 'g', name: 'Maker', options: [{ value: 'maker/big', name: 'Big' }, { value: 'maker/small', name: 'Small' }] }] },
  { id: 'agent-mode', category: 'mode', currentValue: state.mode, options: ['yolo', 'build', ...(behavior === 'no-plan' ? [] : ['plan'])].map(value => ({ value, name: value })) },
  { id: 'thinking', category: 'thought_level', currentValue: state.effort, options: ['low', 'high', 'ultra'].map(value => ({ value, name: value })) }
];
let prompt = null, asks = [], answers = [];
const next = () => {
  const s = prompt.params.sessionId;
  if (asks.length) {
    const { id, kind, file } = asks.shift();
    update(s, { sessionUpdate: 'tool_call', toolCallId: id, title: `${kind} ${file || ''}`, kind, status: 'pending' });
    out({ id, method: 'session/request_permission', params: { sessionId: s, toolCall: { toolCallId: id, title: kind, kind, locations: file ? [{ path: file }] : [] }, options: [{ optionId: 'yes', kind: 'allow_once' }, { optionId: 'no', kind: 'reject_once' }] } });
    return;
  }
  const text = prompt.params.prompt.map(p => p.text || `[${p.type}]`).join('|');
  update(s, { sessionUpdate: 'agent_message_chunk', content: { type: 'text', text: JSON.stringify({ session: s, ...state, answers, text }) } });
  out({ id: prompt.id, result: { stopReason: 'end_turn' } });
};
readline.createInterface({ input: process.stdin }).on('line', line => {
  const m = JSON.parse(line);
  if (m.method === 'initialize') out({ id: m.id, result: { protocolVersion: 1, authMethods: [{ id: 'cached_token' }], agentCapabilities: { loadSession: behavior !== 'no-load', sessionCapabilities: { delete: {} } } } });
  else if (m.method === 'authenticate') { state.auth = true; out({ id: m.id, result: {} }); }
  else if (m.method === 'session/new' && behavior === 'signed-out') out({ id: m.id, error: { code: -32000, message: 'Authentication required' } });
  else if (m.method === 'session/new') out({ id: m.id, result: { sessionId: 'a-new', configOptions: options() } });
  else if (m.method === 'session/load') out({ id: m.id, result: { configOptions: options() } });
  else if (m.method === 'session/delete') { if (process.env.FAKE_AGENT_LOG) fs.writeFileSync(process.env.FAKE_AGENT_LOG, m.params.sessionId); out({ id: m.id, result: {} }); }
  else if (m.method === 'session/set_config_option') { state[{ model: 'model', 'agent-mode': 'mode', thinking: 'effort' }[m.params.configId]] = m.params.value; out({ id: m.id, result: { configOptions: options() } }); }
  else if (m.method === 'session/prompt') {
    prompt = m; answers = [];
    asks = process.env.FAKE_AGENT_ASKS ? JSON.parse(process.env.FAKE_AGENT_ASKS) : [];
    next();
  } else if (m.result?.outcome) { answers.push(m.result.outcome.optionId); next(); }
});
