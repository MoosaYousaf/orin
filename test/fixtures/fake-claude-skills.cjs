#!/usr/bin/env node
// Acts as Claude Code for the skills tests: lists the skills of each --add-dir folder (plus one plugin skill) in its
// system/init event, like the real CLI, and answers with the folders it got.
const fs = require('node:fs');
const path = require('node:path');
const readline = require('node:readline');
const out = event => process.stdout.write(JSON.stringify(event) + '\n');
const args = process.argv.slice(2);
const dirs = args.flatMap((arg, i) => (arg === '--add-dir' ? [args[i + 1]] : []));
const skills = [...dirs.flatMap(dir => { try { return fs.readdirSync(path.join(dir, '.claude/skills')); } catch { return []; } }), 'superpowers:brainstorming'];
readline.createInterface({ input: process.stdin }).on('line', line => {
  const event = JSON.parse(line);
  if (event.type !== 'user') return;
  out({ type: 'system', subtype: 'init', session_id: args.includes('--resume') ? args[args.indexOf('--resume') + 1] : 'fake-skills-' + process.pid, skills });
  if (skills.includes('alpha')) out({ type: 'assistant', message: { content: [{ type: 'tool_use', id: 'skill1', name: 'Skill', input: { skill: 'alpha' } }] } });
  const report = JSON.stringify({ dirs, args, pid: process.pid, prompt: event.message.content });
  out({ type: 'assistant', message: { content: [{ type: 'text', text: report }] } });
  out({ type: 'result', result: report, session_id: args.includes('--resume') ? args[args.indexOf('--resume') + 1] : 'fake-skills-' + process.pid });
}).on('close', () => process.exit(0));
