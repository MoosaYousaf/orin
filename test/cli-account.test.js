const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const cli = require('../electron/providers/cli');

// Fake CLIs with the status texts measured on 2026-12-22 (Claude Code 2.1.354, codex-cli 0.177.1, agy). The file "in" is the sign-in.
const FAKES = {
  claude: `const commands = { 'auth status --json': () => { console.log(JSON.stringify({ loggedIn: on(), email: 'someone@example.com' }, null, 2)); process.exit(on() ? 0 : 1); }, 'auth logout': out };`,
  codex: `const commands = { 'login status': () => { console.error(on() ? 'Logged in using ChatGPT' : 'Not logged in'); process.exit(on() ? 0 : 1); }, logout: out };`,
  agy: `const commands = { 'login --status': () => { console.log(on() ? 'Signed in as someone@example.com (Google OAuth).' : 'Not signed in.'); process.exit(on() ? 0 : 1); }, logout: out };`
};
function withFakes(t, fakes = FAKES) {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), 'orin-account-')), bin = path.join(home, '.local/bin'), saved = process.env.HOME;
  fs.mkdirSync(bin, { recursive: true });
  for (const [name, commands] of Object.entries(fakes)) {
    const mark = path.join(home, `${name}-in`);
    fs.writeFileSync(mark, '');
    fs.writeFileSync(path.join(bin, name), `#!/usr/bin/env node
const fs = require('node:fs'), mark = ${JSON.stringify(mark)}, on = () => fs.existsSync(mark), out = () => fs.rmSync(mark);
${commands}
const run = commands[process.argv.slice(2).join(' ')];
if (!run) { console.error('error: unknown command'); process.exit(2); }
run();`, { mode: 0o755 });
  }
  process.env.HOME = home;
  for (const name of Object.keys(fakes)) cli.cliPath(name, true);
  t.after(() => { process.env.HOME = saved; for (const name of Object.keys(fakes)) cli.cliPath(name, true); fs.rmSync(home, { recursive: true, force: true }); });
}

test('account: the sign-in state comes from each CLI, and sign out uses its own command', async t => {
  withFakes(t);
  for (const name of Object.keys(FAKES)) {
    assert.equal(await cli.signedIn(name), true, name);
    await cli.logout(name);
    assert.equal(await cli.signedIn(name), false, name);
  }
});

test('account: a CLI without a status command has an unknown state, not a signed-out one', async t => {
  withFakes(t, { claude: 'const commands = {};', codex: `const commands = { 'login status': () => console.log('Logged in using ChatGPT'), logout: () => { console.error('disk is read-only'); process.exit(1); } };` });
  assert.equal(await cli.signedIn('claude'), null);
  assert.equal(await cli.signedIn('copilot'), null);
  await assert.rejects(cli.logout('codex'), /disk is read-only/);
  await assert.rejects(cli.logout('copilot'), /no sign-out command/);
});
