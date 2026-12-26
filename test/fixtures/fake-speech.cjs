#!/usr/bin/env node
// A stand-in for the speech helper. FAKE_SPEECH picks the behavior: talk (default), deny, abort.
const mode = process.env.FAKE_SPEECH || 'talk';
const out = o => process.stdout.write(JSON.stringify(o) + '\n');
if (mode === 'abort') process.kill(process.pid, 'SIGABRT');
else if (mode === 'deny') { out({ type: 'error', message: 'Orchestaff cannot use speech recognition.' }); process.exit(1); }
else {
  // One write: the first words reach the app before the answer that the microphone is on.
  process.stdout.write([{ type: 'ready', locale: process.argv[2] }, { type: 'level', value: 0.4 }, { type: 'partial', text: `hello from ${process.argv[2]}` }].map(o => JSON.stringify(o) + '\n').join(''));
  let input = '';
  process.stdin.on('data', chunk => {
    input += chunk;
    if (input.includes('stop\n')) { out({ type: 'final', text: ` Hello from ${process.argv[2]}. ` }); process.exit(0); }
    if (input.includes('cancel\n')) process.exit(0);
  });
}
