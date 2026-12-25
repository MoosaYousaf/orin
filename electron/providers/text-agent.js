const { spawn } = require('node:child_process');

// A CLI without a protocol: the prompt goes to stdin and the plain text of stdout is the reply. The CLI has no session in
// Orchestaff, so each turn sends the whole conversation. Color codes are removed.
const ESCAPES = /\x1b(?:\[[0-?]*[ -/]*[@-~]|\][^\x07\x1b]*(?:\x07|\x1b\\)|[@-Z\\-_])/g;
const EXIT_GRACE_MS = 400;

function run({ preset, executable, env, cwd, freshInput, draft, signal }) {
  return new Promise((resolve, reject) => {
    const child = spawn(executable, preset.agent.args, { cwd, env: { ...env, ...preset.agent.env() }, stdio: ['pipe', 'pipe', 'pipe'] });
    let pending = '', stderr = '', timer = null, done = false;
    // An escape code can be split between two chunks, so an unfinished one waits for the next chunk.
    const show = (chunk, end) => {
      const text = pending + chunk, at = end ? -1 : text.lastIndexOf('\x1b');
      const cut = at >= 0 && text.slice(at).search(ESCAPES) < 0 ? at : text.length;
      pending = text.slice(cut);
      const clean = text.slice(0, cut).replace(ESCAPES, '').replace(/\r\n/g, '\n');
      if (clean) draft.write('text', clean);
    };
    const stop = () => {
      child.kill('SIGTERM');
      const kill = setTimeout(() => child.kill('SIGKILL'), 1500);
      kill.unref(); child.once('exit', () => clearTimeout(kill));
    };
    // A process that the CLI left running can hold the output open, so the turn also ends shortly after the CLI exits.
    const finish = code => {
      if (done) return;
      done = true; clearTimeout(timer); signal.removeEventListener('abort', stop);
      if (pending) show('', true);
      child.stdout.destroy(); child.stderr.destroy();
      if (signal.aborted) resolve({ stopped: true });
      else if (code === 0 && draft.hasText()) resolve({});
      else reject(new Error(stderr.replace(ESCAPES, '').trim() || (code === 0 ? `${preset.name} gave no reply. Check its command and arguments in Settings → Subscriptions.` : `${preset.name} exited with code ${code}.`)));
    };
    child.on('error', error => { done = true; signal.removeEventListener('abort', stop); reject(error); });
    child.on('exit', code => { timer = setTimeout(() => finish(code), EXIT_GRACE_MS); });
    child.on('close', finish);
    child.stdout.setEncoding('utf8'); child.stdout.on('data', chunk => show(chunk));
    child.stderr.setEncoding('utf8'); child.stderr.on('data', chunk => { stderr = (stderr + chunk).slice(-16000); });
    child.stdin.on('error', () => {});
    child.stdin.end(freshInput);
    signal.addEventListener('abort', stop, { once: true });
    if (signal.aborted) stop();
  });
}

module.exports = { run };
