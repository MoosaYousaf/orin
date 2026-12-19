#!/usr/bin/env node
// Acts as `agy acp`: logs each session option to FAKE_AGY_LOG, then one edit that needs permission and a reply that names the answer.
const fs = require('node:fs');
const readline = require('node:readline');
const out = message => process.stdout.write(JSON.stringify({ jsonrpc: '2.0', ...message }) + '\n');
if (process.argv[2] === 'conversations') { fs.appendFileSync(process.env.FAKE_AGY_LOG, process.argv.slice(2).join(' ') + '\n'); process.exit(0); }
if (process.argv[2] !== 'acp') { console.error('expected acp'); process.exit(2); }
const update = (sessionId, u) => out({ method: 'session/update', params: { sessionId, update: u } });
const options = [{ optionId: 'yes', name: 'Allow', kind: 'allow_once' }, { optionId: 'no', name: 'Deny', kind: 'reject_once' }];
const log = line => fs.appendFileSync(process.env.FAKE_AGY_LOG, line + '\n');
if (process.argv.includes('--add-dir')) log(JSON.stringify(process.argv.slice(2)));
let prompt = null;
readline.createInterface({ input: process.stdin }).on('line', line => {
  const m = JSON.parse(line);
  if ((m.method === 'session/new' || m.method === 'session/load') && m.params.mcpServers?.length) log(`mcp ${JSON.stringify(m.params.mcpServers)}`);
  if (m.method === 'initialize') out({ id: m.id, result: { protocolVersion: 1, agentCapabilities: { loadSession: true } } });
  else if (m.method === 'session/new') out({ id: m.id, result: { sessionId: 'g-new', configOptions: [{ id: 'model', currentValue: 'gemini-4-neon', options: [{ value: 'gemini-4-neon', name: 'Gemini 4 Neon' }, { value: 'gemini-4-hydrogen', name: 'Gemini 4 Hydrogen' }] }] } });
  else if (m.method === 'session/close') { log(`close ${m.params.sessionId}`); out({ id: m.id, result: {} }); }
  else if (m.method === 'session/load') { update(m.params.sessionId, { sessionUpdate: 'agent_message_chunk', content: { type: 'text', text: 'OLD' } }); out({ id: m.id, result: {} }); }
  else if (m.method === 'session/set_config_option') { log(`${m.params.configId}=${m.params.value}`); out({ id: m.id, result: {} }); }
  else if (m.method === 'session/prompt') {
    prompt = m;
    const s = m.params.sessionId;
    update(s, { sessionUpdate: 'tool_call', toolCallId: 't1', title: 'Create a.txt', kind: 'edit', status: 'pending', rawInput: { path: 'a.txt' } });
    out({ id: 'p1', method: 'session/request_permission', params: { sessionId: s, toolCall: { toolCallId: 't1', title: 'Create a.txt', kind: 'edit' }, options } });
  } else if (m.id === 'p1') {
    const s = prompt.params.sessionId, chosen = m.result.outcome.optionId;
    update(s, { sessionUpdate: 'tool_call_update', toolCallId: 't1', status: chosen === 'yes' ? 'completed' : 'failed', content: [{ type: 'content', content: { type: 'text', text: chosen === 'yes' ? 'written' : 'rejected' } }] });
    update(s, { sessionUpdate: 'agent_message_chunk', content: { type: 'text', text: `${s}:${chosen}` } });
    update(s, { sessionUpdate: 'usage_update', used: 1200, size: 1048576 });
    out({ id: prompt.id, result: { stopReason: 'end_turn' } });
  }
});
