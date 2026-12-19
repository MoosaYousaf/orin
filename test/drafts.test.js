const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { Drafts, MAX_TEXT } = require('../electron/drafts');

const tmp = () => fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'orin-drafts-')));

test('drafts: text and attachments survive a restart; empty drafts, gone files, and foreign paths are dropped', () => {
  const dir = tmp(), file = path.join(dir, 'orin-drafts.json');
  const inbox = id => path.join(dir, 'Files', id, 'in');
  const attached = path.join(inbox('t1'), 'a', 'notes.txt');
  fs.mkdirSync(path.dirname(attached), { recursive: true });
  fs.writeFileSync(attached, 'x');
  const one = new Drafts(file, { inbox });
  one.set('t1', { text: 'half a thought', files: [{ name: 'notes.txt', path: attached, size: 1, mediaType: 'text/plain' }, { name: 'passwd', path: '/etc/passwd' }] });
  one.set('t2', { text: 'gone later', files: [] });
  one.set('t3', { text: 'x'.repeat(MAX_TEXT + 10) });
  one.flush();
  assert.equal(fs.statSync(file).mode & 0o777, 0o600);

  const two = new Drafts(file, { inbox });
  const all = two.all(['t1', 't3']);
  assert.deepEqual(Object.keys(all).sort(), ['t1', 't3']);
  assert.equal(all.t1.text, 'half a thought');
  assert.deepEqual(all.t1.files.map(f => f.name), ['notes.txt']);
  assert.equal(all.t3.text.length, MAX_TEXT);

  fs.rmSync(attached);
  two.set('t1', { text: '', files: [] });
  two.prune(['t1', 't3']);
  two.flush();
  assert.deepEqual(Object.keys(JSON.parse(fs.readFileSync(file, 'utf8'))), ['t3']);
});

test('drafts: an unreadable file starts empty with a warning', () => {
  const dir = tmp(), file = path.join(dir, 'orin-drafts.json');
  fs.writeFileSync(file, '{broken');
  const drafts = new Drafts(file, { inbox: id => path.join(dir, id) });
  assert.deepEqual(drafts.all([]), {});
  assert.match(drafts.warning, /could not be read/);
});

test('SK-R4 selected skills survive draft reload while trial approvals stay in memory', () => {
  const dir = tmp(), file = path.join(dir, 'orin-drafts.json');
  const options = { inbox: id => path.join(dir, id) };
  const one = new Drafts(file, options);
  const skills = [{ key: 'library:stable-id', name: 'review' }];
  one.set('t1', { skills, trialId: 'transient' });
  one.flush();
  assert.deepEqual(new Drafts(file, options).all(['t1']), { t1: { text: '', files: [], skills } });
});
