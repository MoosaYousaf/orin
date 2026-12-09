const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { CliUpdates, configure, managedPath } = require('../electron/cli-updates');
const { cliPath } = require('../electron/providers/cli');
const { listModels } = require('../electron/providers/codex-server');
const { validateSettings } = require('../electron/providers/catalog');

test('CLI updates: install in a private prefix, switch only after validation, deduplicate, and retain a working version on failure', async () => {
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'orin-cli-updates-'));
  let installs = 0, fail = false, release;
  const gate = new Promise(resolve => { release = resolve; });
  const updater = new CliUpdates({ directory, which: name => name === 'npm' ? '/node/bin/npm' : managedPath(name), searchPath: () => ['/usr/bin', '/bin'],
    run: async (file, args, options) => {
      if (file === '/node/bin/npm') {
        assert.equal(options.cwd, os.tmpdir());
        assert.ok(options.env.PATH.startsWith('/node/bin' + path.delimiter));
        if (args[0] === 'view') { assert.equal(args[1], '@openai/codex@latest'); return '1.2.3\n'; }
        installs++;
        assert.ok(args.includes('--ignore-scripts'));
        assert.equal(args.at(-1), '@openai/codex@1.2.3');
        const prefix = args[args.indexOf('--prefix') + 1];
        assert.equal(path.dirname(prefix), directory);
        await gate;
        const bin = path.join(prefix, 'bin');
        fs.mkdirSync(bin, { recursive: true });
        fs.writeFileSync(path.join(bin, 'codex'), '#!/bin/sh\n', { mode: 0o755 });
        return '';
      }
      if (fail) throw new Error('Incompatible CLI binary');
      assert.deepEqual(args, ['--version']);
      return 'codex-cli 1.2.3';
    } });
  configure(directory);
  try {
    assert.equal((await updater.status('codex')).managed, false);
    const first = updater.update('codex');
    assert.equal(updater.update('codex'), first);
    assert.equal(managedPath('codex'), null, 'do not select a partial installation');
    release();
    const result = await first;
    assert.equal(installs, 1);
    assert.equal(managedPath('codex'), result.executable);
    assert.equal(cliPath('codex'), result.executable, 'all callers use the updated CLI immediately');
    assert.equal((await updater.status('codex')).version, 'codex-cli 1.2.3');
    fail = true;
    await assert.rejects(updater.update('codex'), /Incompatible/);
    assert.equal(managedPath('codex'), result.executable);
    assert.equal(fs.readdirSync(directory).filter(f => f.startsWith('codex-')).length, 1, 'failed staging folders are removed');
    assert.equal(updater.pending.size, 0);
    await assert.rejects(updater.update('../anything'), /support Codex, Claude Code, and Antigravity/);
    fs.writeFileSync(path.join(directory, 'codex.json'), JSON.stringify({ folder: '../outside' }));
    assert.equal(managedPath('codex'), null, 'pointers cannot escape the managed folder');
  } finally { configure(null); fs.rmSync(directory, { recursive: true, force: true }); }
});

test('CLI updates: missing npm has an actionable error and creates no files', async () => {
  const directory = path.join(os.tmpdir(), `orin-no-npm-${Date.now()}`);
  const updater = new CliUpdates({ directory, which: () => null, searchPath: () => [] });
  await assert.rejects(updater.update('codex'), /Install Node.js and npm/);
  assert.equal(fs.existsSync(directory), false);
});

test('Codex discovery: paginate, use invocation IDs, filter hidden entries, and surface handshake and pagination errors', async () => {
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'orin-codex-models-'));
  const executable = path.join(directory, 'codex');
  fs.writeFileSync(executable, `#!${process.execPath}
const readline = require('node:readline');
const send = value => process.stdout.write(JSON.stringify(value) + '\\n');
readline.createInterface({ input: process.stdin }).on('line', line => {
  const m = JSON.parse(line);
  if (m.method === 'initialize') return send(process.env.FAIL_INIT ? { id: m.id, error: { message: 'Sign in required' } } : { id: m.id, result: {} });
  if (m.method !== 'model/list') return;
  const data = m.params.cursor ? [
    { id: 'picker-id', model: 'gpt-6.2-astra', displayName: 'GPT-6.2 Astra' },
    { id: 'hidden', hidden: true }, { id: 'gpt-6.2-sol', displayName: 'GPT-6.2 Sol' }
  ] : [{ id: 'picker-id', model: 'gpt-6.2-astra', displayName: 'GPT-6.2 Astra', isDefault: true }];
  send({ id: m.id, result: { data, nextCursor: !m.params.cursor || process.env.LOOP_CURSOR ? 'page-two' : null } });
});
`, { mode: 0o755 });
  try {
    // A cold Node start on a busy 2-core Mac took more than 3 seconds; this test checks the protocol, not speed.
    const options = { executable, env: { ...process.env, FAIL_INIT: '', LOOP_CURSOR: '' }, timeout: 15000 };
    assert.deepEqual(await listModels(options), [
      { id: 'gpt-6.2-astra', label: 'GPT-6.2 Astra', isDefault: true },
      { id: 'gpt-6.2-sol', label: 'GPT-6.2 Sol' }
    ]);
    await assert.rejects(listModels({ ...options, env: { ...options.env, FAIL_INIT: '1' } }), /Sign in required/);
    await assert.rejects(listModels({ ...options, env: { ...options.env, LOOP_CURSOR: '1' } }), /repeated a model list cursor/);
    assert.equal(validateSettings({ preset: 'codex' }, { model: 'gpt-6.2-astra' }).model, 'gpt-6.2-astra');
    assert.throws(() => validateSettings({ preset: 'codex' }, { model: '../bad model' }), /Choose a model/);
  } finally { fs.rmSync(directory, { recursive: true, force: true }); }
});
