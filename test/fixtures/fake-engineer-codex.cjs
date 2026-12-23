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
  // FAKE_ENGINEERS_MEET: a folder where two engineers must both be present before either one ends.
  const meet = process.env.FAKE_ENGINEERS_MEET;
  if (meet) {
    const name = path.basename(process.cwd());
    fs.writeFileSync(path.join(meet, name), '');
    for (let i = 0; i < 500 && fs.readdirSync(meet).length < 2; i++) await new Promise(r => setTimeout(r, 20));
    if (fs.readdirSync(meet).length < 2) return out({ method: 'turn/completed', params: { turn: { status: 'failed', error: { message: 'The other engineer never started.' } } } });
    // The first engineer ends last, so the planner gets the results in the other order.
    if (name === 'task-1') await new Promise(r => setTimeout(r, 1500));
    fs.writeFileSync(path.join(process.cwd(), `${name}.txt`), name);
    out({ method: 'item/completed', params: { item: { id: 'a1', type: 'agentMessage', text: 'Met the other engineer.' } } });
    return out({ method: 'turn/completed', params: { turn: { status: 'completed' } } });
  }
  fs.writeFileSync(path.join(process.cwd(), 'engineer.txt'), `done by the engineer in ${path.basename(process.cwd())}\n`);
  out({ method: 'item/completed', params: { item: { id: 'a1', type: 'agentMessage', text: `Created engineer.txt. Task packet had checks: ${/Acceptance checks/.test(input)}` } } });
  out({ method: 'turn/completed', params: { turn: { status: 'completed' } } });
});
