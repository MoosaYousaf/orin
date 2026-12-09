const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { CliUpdates, configure, managedPath } = require('../electron/cli-updates');

const executable = (prefix, body) => {
  const bin = path.join(prefix, 'bin');
  fs.mkdirSync(bin, { recursive: true });
  fs.writeFileSync(path.join(bin, 'agy'), `#!${process.execPath}\n${body}\n`, { mode: 0o755 });
};

test('CLI update accepts a real first-launch process that takes longer than the old ten-second limit', async () => {
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'orin-slow-version-'));
  configure(directory);
  try {
    const updater = new CliUpdates({ directory, which: managedPath, searchPath: () => ['/usr/bin', '/bin'],
      releaseInstaller: async ({ prefix }) => executable(prefix, 'setTimeout(() => console.log("agy 2.0.0"), 11000);') });
    const result = await updater.update('agy');
    assert.equal(result.version, 'agy 2.0.0');
    assert.equal(managedPath('agy'), result.executable);
  } finally { configure(null); fs.rmSync(directory, { recursive: true, force: true }); }
});

test('first-launch timeout names the stage, preserves the working CLI, and clears the pending update', async () => {
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'orin-version-timeout-'));
  const previous = path.join(directory, 'agy-aabb');
  executable(previous, 'console.log("agy 1.0.0");');
  fs.writeFileSync(path.join(directory, 'agy.json'), JSON.stringify({ folder: 'agy-aabb' }));
  configure(directory);
  try {
    const updater = new CliUpdates({ directory, which: managedPath, searchPath: () => ['/usr/bin', '/bin'], versionTimeout: 100,
      releaseInstaller: async ({ prefix }) => executable(prefix, 'setTimeout(() => console.log("agy 2.0.0"), 500);') });
    await assert.rejects(updater.update('agy'), /Antigravity first-launch version check timed out after 0.1 seconds/);
    assert.equal(managedPath('agy'), path.join(previous, 'bin', 'agy'));
    assert.equal(updater.pending.size, 0);
    assert.deepEqual(fs.readdirSync(directory).sort(), ['agy-aabb', 'agy.json']);
  } finally { configure(null); fs.rmSync(directory, { recursive: true, force: true }); }
});

test('a package installation failure reports the install stage and retains its diagnostic', async () => {
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'orin-npm-failure-'));
  const npm = path.join(directory, 'npm');
  // The version lookup works; the installation fails.
  fs.writeFileSync(npm, '#!/bin/sh\nif [ "$1" = view ]; then echo 1.2.3; exit 0; fi\necho "registry unavailable" >&2\nexit 7\n', { mode: 0o755 });
  try {
    const updater = new CliUpdates({ directory, which: name => name === 'npm' ? npm : null, searchPath: () => ['/usr/bin', '/bin'] });
    await assert.rejects(updater.update('codex'), /Codex package installation failed: registry unavailable/);
    assert.deepEqual(fs.readdirSync(directory), ['npm']);
  } finally { fs.rmSync(directory, { recursive: true, force: true }); }
});
