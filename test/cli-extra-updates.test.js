const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const crypto = require('node:crypto');
const { execFile, execFileSync } = require('node:child_process');
const { promisify } = require('node:util');
const { CliUpdates, configure, managedPath } = require('../electron/cli-updates');
const { cliPath } = require('../electron/providers/cli');
const { installAgy } = require('../electron/agy-release');

for (const [name, connectionId] of [['claude', 'claude-code'], ['agy', 'antigravity']]) {
  test(`${name}: staged update, correct connection, shared pending job, and failed update preserves selection`, async () => {
    const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'orin-extra-update-'));
    let fail = false, installs = 0;
    const stage = prefix => {
      installs++;
      assert.equal(managedPath(name), null, 'first install has not been selected');
      fs.mkdirSync(path.join(prefix, 'bin'), { recursive: true });
      fs.writeFileSync(path.join(prefix, 'bin', name), '#!/bin/sh\n', { mode: 0o755 });
    };
    const updater = new CliUpdates({ directory, which: tool => tool === 'npm' && name === 'claude' ? '/node/bin/npm' : managedPath(tool), searchPath: () => ['/usr/bin', '/bin'],
      releaseInstaller: async ({ prefix }) => {
        if (fail) throw new Error('Download failed');
        stage(prefix);
      },
      run: async (file, args) => {
        if (file === '/node/bin/npm') {
          if (args[0] === 'view') { assert.equal(args[1], '@anthropic-ai/claude-code@latest'); return '1.2.3\n'; }
          assert.ok(args.includes('--ignore-scripts'));
          assert.equal(args.at(-1), '@anthropic-ai/claude-code@1.2.3');
          if (fail) throw new Error('Download failed');
          stage(args[args.indexOf('--prefix') + 1]);
          return '';
        }
        assert.deepEqual(args, ['--version']);
        return `${name} 2.0.0`;
      } });
    configure(directory);
    try {
      const job = updater.update(name);
      assert.equal(updater.update(name), job);
      const result = await job;
      assert.equal(result.connectionId, connectionId);
      assert.equal(cliPath(name), result.executable);
      assert.equal((await updater.status(name)).managed, true);
      assert.equal(installs, 1);
      fail = true;
      await assert.rejects(updater.update(name), /Download failed/);
      assert.equal(managedPath(name), result.executable);
      assert.equal(fs.readdirSync(directory).filter(f => f.startsWith(`${name}-`)).length, 1);
      fs.writeFileSync(path.join(directory, `${name}.json`), JSON.stringify({ folder: 'codex-abcd' }));
      assert.equal(managedPath(name), null, 'one provider cannot select another provider’s folder');
    } finally { configure(null); fs.rmSync(directory, { recursive: true, force: true }); }
  });
}

test('Antigravity: official platform manifest, verified archive extraction, checksum failure and HTTP errors', async () => {
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'orin-agy-release-'));
  try {
    const source = path.join(directory, 'source');
    fs.mkdirSync(source);
    fs.writeFileSync(path.join(source, 'antigravity'), '#!/bin/sh\necho agy-test\n');
    const archive = path.join(directory, 'test.tar.gz');
    execFileSync('/usr/bin/tar', ['-czf', archive, '-C', source, 'antigravity']);
    const bytes = fs.readFileSync(archive);
    const manifest = { url: 'https://storage.googleapis.com/antigravity-public/test.tar.gz', sha512: crypto.createHash('sha512').update(bytes).digest('hex') };
    const asked = [];
    const fetch = async url => {
      asked.push(url);
      return url.endsWith('.json') ? Response.json(manifest) : new Response(bytes);
    };
    const prefix = path.join(directory, 'stage');
    fs.mkdirSync(prefix);
    const options = { prefix, run: promisify(execFile), env: process.env, fetch, platform: 'darwin', arch: 'x64' };
    await installAgy(options);
    assert.ok(asked[0].endsWith('/manifests/darwin_amd64.json'));
    const executable = path.join(prefix, 'bin', 'agy');
    assert.match(fs.readFileSync(executable, 'utf8'), /agy-test/);
    fs.accessSync(executable, fs.constants.X_OK);
    manifest.sha512 = '0'.repeat(128);
    await assert.rejects(installAgy(options), /checksum did not match/);
    assert.match(fs.readFileSync(executable, 'utf8'), /agy-test/, 'a checksum failure never replaces the binary');
    await assert.rejects(installAgy({ ...options, fetch: async () => new Response('', { status: 503 }) }), /HTTP 503/);
    manifest.url = 'https://untrusted.example/test.tar.gz';
    await assert.rejects(installAgy(options), /Invalid Antigravity release manifest/);
    await assert.rejects(installAgy({ ...options, arch: 'unsupported' }), /Intel and Apple Silicon/);
  } finally { fs.rmSync(directory, { recursive: true, force: true }); }
});
