const fs = require('node:fs');
const path = require('node:path');
const os = require('node:os');
const crypto = require('node:crypto');
const { execFile } = require('node:child_process');
const { writeJson } = require('./atomic');
const { installAgy } = require('./agy-release');

const PROVIDERS = new Map([
  ['codex', { title: 'Codex', connectionId: 'codex', package: '@openai/codex' }],
  ['claude', { title: 'Claude Code', connectionId: 'claude-code', package: '@anthropic-ai/claude-code' }],
  ['agy', { title: 'Antigravity', connectionId: 'antigravity' }]
]);
function provider(name) {
  const entry = PROVIDERS.get(name);
  if (!entry) throw new Error('CLI updates support Codex, Claude Code, and Antigravity.');
  return entry;
}

// Install into versioned, app-owned folders. Switching the pointer affects the next process;
// existing turns keep their executable and an unsuccessful update keeps the previous version.
let root = null;
const configure = directory => { root = directory; };
function selected(directory, name) {
  if (!directory || !PROVIDERS.has(name)) return null;
  try {
    const { folder } = JSON.parse(fs.readFileSync(path.join(directory, `${name}.json`), 'utf8'));
    if (typeof folder !== 'string' || !folder.startsWith(`${name}-`) || !/^[a-z]+-[a-f0-9-]+$/.test(folder)) return null;
    const executable = path.join(directory, folder, 'bin', name);
    fs.accessSync(executable, fs.constants.X_OK);
    return executable;
  } catch { return null; }
}
const managedPath = name => selected(root, name);
const execute = (file, args, options) => new Promise((resolve, reject) => {
  const { what = 'CLI command', ...settings } = options;
  execFile(file, args, { encoding: 'utf8', maxBuffer: 1024 * 1024, ...settings }, (error, stdout, stderr) => {
    if (error) reject(new Error(error.killed ? `${what} timed out after ${settings.timeout / 1000} seconds. Try again.` : `${what} failed: ${(stderr || error.message).trim().slice(-2000)}`));
    else resolve(stdout.trim());
  });
});

class CliUpdates {
  constructor({ directory, which, searchPath, run = execute, releaseInstaller = installAgy, versionTimeout = 120000 }) {
    Object.assign(this, { directory, which, searchPath, run, releaseInstaller, versionTimeout });
    this.pending = new Map();
  }
  async status(name) {
    const entry = provider(name);
    const executable = this.which(name, true);
    const env = { ...process.env, PATH: this.searchPath().join(path.delimiter) };
    const version = executable ? await this.run(executable, ['--version'], { env, cwd: os.tmpdir(), timeout: this.versionTimeout, what: `${entry.title} version check` }) : null;
    return { executable, version, managed: !!executable && executable === selected(this.directory, name), updating: this.pending.has(name) };
  }
  update(name) {
    try { provider(name); } catch (error) { return Promise.reject(error); }
    if (this.pending.has(name)) return this.pending.get(name);
    const job = this.install(name).finally(() => this.pending.delete(name));
    this.pending.set(name, job);
    return job;
  }
  async install(name) {
    const entry = provider(name);
    const npm = entry.package ? this.which('npm', true) : null;
    if (entry.package && !npm) throw new Error(`Install Node.js and npm to update ${entry.title} from Orchestaff, then try again.`);
    const folder = `${name}-${crypto.randomUUID()}`;
    const prefix = path.join(this.directory, folder);
    fs.mkdirSync(prefix, { recursive: true });
    // npm and node must come from the same installation, including nvm installations.
    const env = { ...process.env, PATH: [...new Set([...(npm ? [path.dirname(npm)] : []), ...this.searchPath()])].join(path.delimiter) };
    try {
      if (entry.package) {
        // An exact version, so the install is one known release; npm checks its integrity hash from the registry.
        const version = String(await this.run(npm, ['view', `${entry.package}@latest`, 'version'], { env, cwd: os.tmpdir(), timeout: 60000, what: `${entry.title} version lookup` }) || '').trim();
        if (!/^\d+\.\d+\.\d+(-[0-9A-Za-z.-]+)?$/.test(version)) throw new Error(`npm did not return a version for ${entry.title}.`);
        // Install scripts of dependencies do not run. Only the CLI package's own scripts run (Claude Code links its
        // native binary in postinstall).
        await this.run(npm, ['install', '--global', '--prefix', prefix, '--no-audit', '--no-fund', '--ignore-scripts', `${entry.package}@${version}`], { env, cwd: os.tmpdir(), timeout: 5 * 60 * 1000, what: `${entry.title} package installation` });
        const folder = path.join(prefix, 'lib', 'node_modules', ...entry.package.split('/'));
        let scripts = {};
        try { scripts = JSON.parse(fs.readFileSync(path.join(folder, 'package.json'), 'utf8')).scripts || {}; } catch {}
        for (const hook of ['preinstall', 'install', 'postinstall']) {
          if (scripts[hook]) await this.run(npm, ['run-script', hook], { env, cwd: folder, timeout: 5 * 60 * 1000, what: `${entry.title} ${hook} script` });
        }
      } else await this.releaseInstaller({ prefix, env, run: this.run });
      const executable = path.join(prefix, 'bin', name);
      fs.accessSync(executable, fs.constants.X_OK);
      // First execution can wait on macOS Gatekeeper/XProtect after npm has already succeeded.
      // Ten seconds was too short on Monterey and discarded successfully installed releases.
      const version = await this.run(executable, ['--version'], { env, cwd: os.tmpdir(), timeout: this.versionTimeout, what: `${entry.title} first-launch version check` });
      if (!version) throw new Error(`The updated ${entry.title} CLI did not report its version.`);
      writeJson(path.join(this.directory, `${name}.json`), { folder });
      return { executable, version, managed: true, connectionId: entry.connectionId };
    } catch (error) {
      fs.rmSync(prefix, { recursive: true, force: true });
      throw error;
    }
  }
}

module.exports = { CliUpdates, configure, managedPath };
