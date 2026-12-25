const test = require('node:test');
const assert = require('node:assert/strict');
const { replySaved, pruneBackups } = require('../scripts/finish-install-mac.cjs');

test('installation handoff waits for the completed reply to the current user message', () => {
  const config = { threadId: 't', userMessageId: 'u', marker: 'Ready to finish installation.' };
  const user = { id: 'u', role: 'user' };
  const reply = { role: 'assistant', parts: [{ type: 'text', text: config.marker }] };
  const data = messages => ({ threads: [{ id: 't', messages }] });
  assert.equal(replySaved(data([user]), config), false);
  assert.equal(replySaved(data([user, reply]), config), true);
  assert.equal(replySaved(data([user, { ...reply, stopped: true }]), config), false);
  assert.equal(replySaved(data([user, { ...reply, error: 'interrupted' }]), config), false);
  assert.equal(replySaved(data([user, { ...reply, parts: [{ type: 'text', text: 'Still working' }] }]), config), false);
  assert.equal(replySaved(data([user, reply, { role: 'user', id: 'next' }]), config), false);
  assert.equal(replySaved(data([user, reply]), { ...config, threadId: 'other' }), false);
});

test('installation keeps only the newest backup and leaves other apps alone', () => {
  const fs = require('node:fs'), os = require('node:os'), path = require('node:path');
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'orin-backups-'));
  try {
    const names = ['.orin-previous-aaaa-1111.app', '.orin-previous-bbbb-2222.app', '.orin-previous-cccc-3333.app', 'Orchestaff.app', 'Other.app', '.orin-previous-notes.txt'];
    for (const name of names) fs.mkdirSync(path.join(dir, name));
    const keep = path.join(dir, '.orin-previous-cccc-3333.app');
    assert.deepEqual(pruneBackups(keep).map(f => path.basename(f)).sort(), ['.orin-previous-aaaa-1111.app', '.orin-previous-bbbb-2222.app']);
    assert.deepEqual(fs.readdirSync(dir).sort(), ['.orin-previous-cccc-3333.app', '.orin-previous-notes.txt', 'Orchestaff.app', 'Other.app']);
  } finally { fs.rmSync(dir, { recursive: true, force: true }); }
});

test('community installers leave official applications alone', t => {
  const { checkReplacement } = require('../scripts/finish-install-mac.cjs');
  const fs = require('node:fs'), os = require('node:os'), path = require('node:path');
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'orin-edition-'));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const app = path.join(root, 'Orchestaff.app'), other = path.join(root, 'other.app');
  fs.mkdirSync(path.join(app, 'Contents/Resources'), { recursive: true });
  fs.writeFileSync(path.join(app, 'Contents/Resources/Orin-official.json'), '{}');
  assert.throws(() => checkReplacement(app, other), /cannot replace/);
  checkReplacement(other, app);
  checkReplacement(app, app);
});

test('the first install under the new name replaces the copy under the old name', t => {
  const { currentApp, program } = require('../scripts/finish-install-mac.cjs');
  const fs = require('node:fs'), os = require('node:os'), path = require('node:path');
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'orin-renamed-'));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const installed = path.join(root, 'Orchestaff.app'), replaces = path.join(root, 'Orin.app');
  assert.equal(currentApp({ installed }), installed);
  assert.equal(currentApp({ installed, replaces }), installed);
  fs.mkdirSync(replaces);
  assert.equal(currentApp({ installed, replaces }), replaces);
  assert.equal(program(replaces), path.join(replaces, 'Contents/MacOS/Orin'));
  assert.equal(program(installed), path.join(installed, 'Contents/MacOS/Orchestaff'));
  fs.mkdirSync(installed);
  assert.throws(() => currentApp({ installed, replaces }), /Both .* exist/);
});
