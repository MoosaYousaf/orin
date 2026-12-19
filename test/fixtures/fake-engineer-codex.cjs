#!/usr/bin/env node
// Acts as `codex app-server` for an engineer task: writes engineer.txt in its folder (the task worktree) and replies.
const fs = require('node:fs'), path = require('node:path');
const out = e => process.stdout.write(JSON.stringify(e) + '\n');
require('node:readline').createInterface({ input: process.stdin }).on('line', async line => {
  const { id, method, params } = JSON.parse(line);
  if (method === 'initialize') return out({ id, result: {} });
  if (method === 'thread/start') return out({ id, result: { thread: { id: 'engineer-thread' } } });
  if (method !== 'turn/start') return;
  out({ id, result: {} });
  const input = params.input[0].text;
  fs.writeFileSync(path.join(process.cwd(), 'engineer.txt'), `done by the engineer in ${path.basename(process.cwd())}\n`);
  out({ method: 'item/completed', params: { item: { id: 'a1', type: 'agentMessage', text: `Created engineer.txt. Task packet had checks: ${/Acceptance checks/.test(input)}` } } });
  out({ method: 'turn/completed', params: { turn: { status: 'completed' } } });
});
