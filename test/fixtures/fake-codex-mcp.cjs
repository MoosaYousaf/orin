#!/usr/bin/env node
// Acts as `codex exec --json` with Orin connectors: reads `-c mcp_servers.<name>.<field>=<value>` overrides, starts
// each stdio server as Codex does (only PATH, HOME, and the env_vars it names), calls read_note, and replies with the result.
const path = require('node:path');
const { Client } = require(path.join(process.env.FAKE_CODEX_ROOT, 'node_modules/@modelcontextprotocol/sdk/dist/cjs/client/index.js'));
const { StdioClientTransport } = require(path.join(process.env.FAKE_CODEX_ROOT, 'node_modules/@modelcontextprotocol/sdk/dist/cjs/client/stdio.js'));
const args = process.argv.slice(2), servers = {};
for (let i = 0; i < args.length; i++) {
  const m = args[i] === '-c' && /^mcp_servers\.([^.]+)\.([a-z_]+)=(.*)$/s.exec(args[i + 1] || '');
  if (m) (servers[m[1]] ||= {})[m[2]] = m[2] === 'env_http_headers' ? m[3] : JSON.parse(m[3]);
}
const out = e => process.stdout.write(JSON.stringify(e) + '\n');
process.stdin.resume();
process.stdin.on('end', async () => {
  out({ type: 'thread.started', thread_id: 'th-mcp' });
  const texts = [`argv=${JSON.stringify(args)}`];
  for (const [name, s] of Object.entries(servers)) {
    if (!s.command) { texts.push(`${name}: http ${s.url} ${s.env_http_headers || ''}`); continue; }
    const env = { PATH: process.env.PATH, HOME: process.env.HOME };
    for (const v of s.env_vars || []) if (process.env[v] != null) env[v] = process.env[v];
    const client = new Client({ name: 'fake-codex', version: '1' });
    await client.connect(new StdioClientTransport({ command: s.command, args: s.args || [], env }));
    const result = await client.callTool({ name: 'read_note', arguments: { name: 'plan' } });
    out({ type: 'item.completed', item: { id: `m-${name}`, type: 'mcp_tool_call', server: name, tool: 'read_note', arguments: { name: 'plan' }, result, status: 'completed' } });
    texts.push(`${name}: ${result.content[0].text}`);
    await client.close();
  }
  out({ type: 'item.completed', item: { id: 'a1', type: 'agent_message', text: texts.join('\n') } });
  out({ type: 'turn.completed', usage: {} });
});
