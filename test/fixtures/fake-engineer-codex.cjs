#!/usr/bin/env node
// Acts as `codex exec --json` for an engineer task: writes engineer.txt in its folder (the task worktree) and replies.
const fs = require('node:fs'), path = require('node:path');
let input = '';
process.stdin.on('data', c => { input += c; });
process.stdin.on('end', () => {
  const out = e => process.stdout.write(JSON.stringify(e) + '\n');
  out({ type: 'thread.started', thread_id: 'engineer-thread' });
  fs.writeFileSync(path.join(process.cwd(), 'engineer.txt'), `done by the engineer in ${path.basename(process.cwd())}\n`);
  out({ type: 'item.completed', item: { id: 'a1', type: 'agent_message', text: `Created engineer.txt. Task packet had checks: ${/Acceptance checks/.test(input)}` } });
  out({ type: 'turn.completed', usage: {} });
});
