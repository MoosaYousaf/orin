#!/usr/bin/env node
// Acts as Claude Code in planner mode: checks that its own file and shell tools are off, then drives Orchestaff's planner
// tools over the --mcp-config server: plan, dispatch a fast task, merge it, read until the budget stops it, finish.
const fs = require('node:fs'), path = require('node:path'), readline = require('node:readline');
const root = process.env.FAKE_ORIN_ROOT;
const { Client } = require(path.join(root, 'node_modules/@modelcontextprotocol/sdk/dist/cjs/client/index.js'));
const { StreamableHTTPClientTransport } = require(path.join(root, 'node_modules/@modelcontextprotocol/sdk/dist/cjs/client/streamableHttp.js'));
const out = e => process.stdout.write(JSON.stringify(e) + '\n');
const arg = name => process.argv[process.argv.indexOf(name) + 1];
readline.createInterface({ input: process.stdin }).on('line', async line => {
  const event = JSON.parse(line);
  if (event.type !== 'user') return;
  out({ type: 'system', subtype: 'init', session_id: 'planner-session' });
  const log = [`tools=${arg('--tools')}`, `disallowed=${arg('--disallowedTools')}`, `allowed=${arg('--allowedTools')}`, `timeout=${process.env.MCP_TOOL_TIMEOUT}`, `prompt=${/You are the planner/.test(arg('--append-system-prompt') || '')}`];
  try {
    const config = JSON.parse(fs.readFileSync(arg('--mcp-config'), 'utf8')).mcpServers.orin;
    const client = new Client({ name: 'fake-planner', version: '1' });
    await client.connect(new StreamableHTTPClientTransport(new URL(config.url), { requestInit: { headers: config.headers } }));
    const call = async (name, args) => { const r = await client.callTool({ name, arguments: args }); const text = r.content[0].text; log.push(`${name}${r.isError ? ' ERROR' : ''}: ${text.split('\n')[0]}`); return text; };
    if (process.env.FAKE_ENGINEERS_MEET) {
      log.push(`parallel rules=${/Test rules for parallel work/.test(arg('--append-system-prompt') || '')}`);
      for (const n of [1, 2]) await call('dispatch', { title: `Part ${n}`, task: 'x', files: [`task-${n}.txt`], strength: 'fast', parallel: true });
      // wait returns the task that ended first.
      for (let i = 0; i < 2; i++) await call('merge', { task: Number((await call('wait', {})).match(/^Task (\d+)/)[1]) });
      await call('finish', { summary: 'Both parts are in.' });
      await client.close();
      out({ type: 'assistant', message: { content: [{ type: 'text', text: log.join('\n') }] } });
      out({ type: 'result', result: log.join('\n'), session_id: 'planner-session' });
      return;
    }
    await call('write_plan', { plan: '# Goal\nAdd engineer.txt' });
    const result = await call('dispatch', { title: 'Write the file', task: 'Create engineer.txt', checks: 'engineer.txt exists', files: ['engineer.txt'], strength: 'fast' });
    log.push(`diff=${/engineer\.txt/.test(result)} ledger=${/Ledger: planner reading/.test(result)}`);
    await call('dispatch', { title: 'Top without reason', task: 'x', strength: 'top' });
    await call('merge', { task: 1 });
    for (let i = 0; i < 6; i++) await call('read_file', { path: 'big.txt' });
    await call('finish', { summary: 'Added engineer.txt' });
    await client.close();
  } catch (error) { log.push(`FAILED ${error.message}`); }
  out({ type: 'assistant', message: { content: [{ type: 'text', text: log.join('\n') }] } });
  out({ type: 'result', result: log.join('\n'), session_id: 'planner-session' });
});
