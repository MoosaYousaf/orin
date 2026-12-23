const { execFile } = require('node:child_process');

// Antigravity's own `usage` command: the account's quota groups. It runs no model turn.
function usage({ executable, env, timeout = 20000 }) {
  return new Promise((resolve, reject) => {
    execFile(executable, ['usage', '--json'], { env, timeout, maxBuffer: 1024 * 1024 }, (error, stdout) => {
      let groups = null;
      try { groups = JSON.parse(stdout).command.data.groups; } catch { /* reported below */ }
      if (error || !Array.isArray(groups)) reject(new Error('Antigravity did not report account usage.'));
      else resolve(groups);
    }).stdin.end();
  });
}

module.exports = { usage };
