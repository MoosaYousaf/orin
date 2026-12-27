const { spawn } = require('node:child_process');
const os = require('node:os');

// Claude Code's own `get_usage` control request: the plan's windows of the signed-in account. It starts no model turn.
// The user's hooks and connectors stay off, because this process answers one question and ends. The request is not in
// the public documentation, so a version that does not know it gives an error, and limits.js falls back to the events.
const ARGS = ['-p', '--input-format', 'stream-json', '--output-format', 'stream-json', '--verbose', '--strict-mcp-config', '--no-session-persistence', '--settings', JSON.stringify({ disableAllHooks: true })];
const EXIT_MS = 5000;

function usage({ executable, env, timeout = 20000 }) {
  return new Promise((resolve, reject) => {
    const child = spawn(executable, ARGS, { cwd: os.tmpdir(), env, stdio: ['pipe', 'pipe', 'ignore'] });
    const failed = () => new Error('Claude Code did not report account usage.');
    let ended = false, pending = '';
    const end = (error, value) => {
      if (ended) return;
      ended = true;
      clearTimeout(timer);
      // The CLI ends by itself when its input closes, so it can finish saving a refreshed sign-in.
      child.stdin.end();
      const stop = setTimeout(() => child.kill('SIGTERM'), error ? 0 : EXIT_MS);
      child.on('close', () => clearTimeout(stop));
      error ? reject(error) : resolve(value);
    };
    const timer = setTimeout(() => end(failed()), timeout);
    child.stdin.on('error', () => {});
    child.on('error', () => end(failed()));
    child.on('close', () => end(failed()));
    child.stdout.setEncoding('utf8');
    child.stdout.on('data', chunk => {
      const lines = (pending + chunk).split('\n');
      pending = lines.pop();
      for (const line of lines) {
        let message; try { message = JSON.parse(line); } catch { continue; }
        if (message.type !== 'control_response' || message.response?.request_id !== 'usage') continue;
        if (message.response.subtype === 'success' && message.response.response) end(null, message.response.response);
        else end(failed());
      }
    });
    child.stdin.write(JSON.stringify({ type: 'control_request', request_id: 'usage', request: { subtype: 'get_usage', skip_behaviors: true } }) + '\n');
  });
}

module.exports = { usage };
