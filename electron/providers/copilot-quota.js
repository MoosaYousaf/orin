const { spawn } = require('node:child_process');

// The Copilot SDK's account.getQuota over its Content-Length framed stdio transport.
// No session, prompt, or credential parameters. Ignore notifications and bound the reply.
function quota({ executable, env, timeout = 15000 }) {
  return new Promise((resolve, reject) => {
    const child = spawn(executable, ['--headless', '--no-auto-update', '--stdio', '--disable-client-telemetry'], { env, stdio: ['pipe', 'pipe', 'ignore'] });
    let buffer = Buffer.alloc(0), finished = false;
    const timer = setTimeout(() => finish(), timeout);
    function finish(result) {
      if (finished) return;
      finished = true;
      clearTimeout(timer);
      child.kill('SIGKILL');
      if (result?.quotaSnapshots) resolve(result);
      else reject(new Error('Copilot did not report account quotas.'));
    }
    child.on('error', () => finish());
    child.on('close', () => finish());
    child.stdin.on('error', () => finish());
    child.stdout.on('data', chunk => {
      buffer = Buffer.concat([buffer, chunk]);
      if (buffer.length > 1024 * 1024) return finish();
      for (;;) {
        const end = buffer.indexOf('\r\n\r\n');
        if (end < 0) return;
        const size = Number(/^Content-Length: *(\d+)\s*$/im.exec(buffer.toString('ascii', 0, end))?.[1]);
        if (!Number.isSafeInteger(size) || size > 1024 * 1024) return finish();
        const next = end + 4 + size;
        if (buffer.length < next) return;
        let reply;
        try { reply = JSON.parse(buffer.toString('utf8', end + 4, next)); } catch { return finish(); }
        if (reply?.id === 1) return finish(reply.result);
        buffer = buffer.subarray(next);
      }
    });
    const body = JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'account.getQuota', params: {} });
    child.stdin.write(`Content-Length: ${Buffer.byteLength(body)}\r\n\r\n${body}`);
  });
}

module.exports = { quota };
