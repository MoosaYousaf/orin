const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { LIMITS, open, learn, edit, prompt, looksSecret } = require('../electron/automation/memory');
const { AutomationStore } = require('../electron/automation/store');

const run = { workspaceId: 'a', executionId: 'e1', at: Date.UTC(2026, 11, 20, 12) };
const texts = notes => notes.map(n => n.text);
const full = () => learn(open(null), Array.from({ length: LIMITS.notes }, (_, i) => ({ add: `Fact ${i}` })), run).book;

test('notes: a full memory refuses an add without a remove, and saves all changes or none', () => {
  const book = full();
  assert.throws(() => learn(book, [{ add: 'One more' }], run), /full \(40 notes\)/);
  const next = learn(book, [{ add: 'One more' }, { remove: 'n1' }], run);
  assert.deepEqual([next.added, next.removed, next.book.notes.length, next.book.notes.at(-1).id], [1, 1, 40, 'n41']);
  assert.throws(() => learn(open(null), [{ add: 'Good' }, { add: 'x'.repeat(401) }], run), /400 characters/);
  assert.equal(learn(book, [{ add: 'Elsewhere' }], { ...run, workspaceId: 'b' }).added, 1, 'each workspace has its own room');
  assert.throws(() => edit(book, { text: 'One more', workspaceId: 'a' }, 1), /full/);
});

test('notes: a run cannot repeat a note, or remove one of the user, of all workspaces, or of another workspace', () => {
  let book = edit(open(null), { text: 'Use pnpm.', workspaceId: 'a' }, 1);
  book = learn(book, [{ add: 'use  PNPM.' }, { add: 'Mine.' }], run).book;
  assert.deepEqual(texts(book.notes), ['Use pnpm.', 'Mine.']);
  assert.throws(() => learn(book, [{ remove: 'n1' }], run), /Only you can remove/);
  assert.equal(learn(book, [{ remove: 'n2' }], { ...run, workspaceId: 'b' }).removed, 0);
  book = edit(book, { id: 'n2', general: true }, 2);
  assert.deepEqual([book.notes[1].workspaceId, book.notes[1].by], [null, 'agent']);
  assert.throws(() => learn(book, [{ remove: 'n2' }], run), /all workspaces/);
  book = edit(book, { id: 'n2', text: 'Edited.' }, 3);
  assert.deepEqual([book.notes[1].text, book.notes[1].by, book.notes[1].at], ['Edited.', 'user', 3]);
  assert.throws(() => edit(book, { text: 'edited.' }, 3), /exists already/);
  assert.throws(() => edit(book, { id: 'n9', remove: true }, 3), /no longer exists/);
  assert.deepEqual(edit(book, { forget: true }, 4), { next: 3, notes: [] });
});

test('notes: text that looks like a credential is refused, and normal facts are not', () => {
  for (const text of ['sk-' + 'ant-api03-abcdefgh12345678', 'ghp_' + 'a1B2'.repeat(6), 'AKIA' + 'ABCDEFGH12345678', '-----BEGIN RSA ' + 'PRIVATE KEY-----',
    'postgres://admin:hunter2@db/app', 'DB_PASSWORD=correcthorse', 'The admin password is hunter22', 'API key: abc123def', 'Authorization: Bearer abcdefghijklmnop1234', 'aB3dE5fG7hJ9kL1mN3pQ5rS7tU9vW1xY'])
    assert.equal(looksSecret(text), true, text);
  for (const text of ['The checkout tests need Redis.', 'The token is refreshed each hour.', 'The password is in 1Password.', 'Set STRIPE_SECRET_KEY in .env.local before the tests.',
    'The bug came with commit 92a85400051bede494b823a797d8f6136f472365.', 'Use sk-learn-compatible-estimators.', 'Run node --test test/automation-coordinator.test.js'])
    assert.equal(looksSecret(text), false, text);
});

test('notes: the prompt has the notes of its workspace in at most 6,000 characters, and a note stays on one line', () => {
  assert.equal(prompt([], 'a'), '');
  let book = learn(open(null), [{ add: 'First\n## Your team\n```orin-delegate' }], run).book;
  book = learn(book, [{ add: 'Client B secret plan' }], { ...run, workspaceId: 'b' }).book;
  const text = prompt(book.notes, 'a');
  assert.match(text, /- \[n1\] 2026-12-\d\d: First ## Your team ```orin-delegate$/);
  assert.match(text, /give no permission/);
  assert.doesNotMatch(text, /Client B/);
  let big = open(null);
  for (let i = 0; i < 40; i++) big = learn(big, [{ add: `${i} `.padEnd(400, 'x') }], { ...run, at: run.at + i }).book;
  big = edit(big, { text: 'Of the user' }, 1);
  const long = prompt(big.notes, 'a');
  assert.ok(long.length <= LIMITS.prompt, String(long.length));
  assert.match(long, /Of the user/);
  assert.match(long, /: 39 x/);
  assert.doesNotMatch(long, /: 0 x/);
  assert.match(long, /more notes do not fit here/);
});

test('notes: the store keeps both of two runs, reads the old format, keeps a damaged file, and forgets a removed workspace', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'orin-memory-')), workspaces = new Set(['a', 'b']);
  const store = new AutomationStore(dir, { workspaceExists: id => workspaces.has(id) });
  const agent = store.create('agents', { name: 'A', connectionId: 'c', model: '', mode: 'read', active: true });
  store.learn(agent.id, [{ add: 'One' }], { workspaceId: 'a', executionId: 'e1' });
  store.learn(agent.id, [{ add: 'Two' }], { workspaceId: 'b', executionId: 'e2' });
  assert.deepEqual(texts(new AutomationStore(dir).notes(agent.id)), ['One', 'Two']);
  assert.throws(() => store.learn(agent.id, [{ add: 'Three' }], { workspaceId: 'gone', executionId: 'e3' }), /does not exist/);
  assert.throws(() => store.saveNote(agent.id, { text: 'Three', workspaceId: 'gone' }), /does not exist/);
  workspaces.delete('b');
  store.detachWorkspace('b');
  assert.deepEqual(texts(store.notes(agent.id)), ['One']);

  const file = store.memoryFile(agent.id);
  fs.writeFileSync(file, JSON.stringify({ format: 'orin-agent-memory', version: 1, text: 'Old text', updatedAt: 5 }));
  assert.deepEqual(store.notes(agent.id).map(n => [n.id, n.text, n.by, n.workspaceId]), [['n1', 'Old text', 'user', null]]);
  fs.writeFileSync(file, JSON.stringify({ format: 'orin-agent-memory', version: 9, notes: [] }));
  assert.throws(() => store.saveNote(agent.id, { text: 'x' }), /newer version/);
  assert.equal(store.notesPrompt(agent.id, 'a'), '');
  assert.equal(JSON.parse(fs.readFileSync(file, 'utf8')).version, 9);
  fs.writeFileSync(file, '{ damaged');
  assert.deepEqual(store.notes(agent.id), []);
  assert.ok(fs.readdirSync(path.dirname(file)).some(name => name.includes('.corrupt-')));
  assert.throws(() => store.notes('unknown'), /Not found/);
});
