const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const transfer = require('../electron/transfer');
const { toProvider } = require('../electron/providers/transcript');

const tmp = prefix => fs.mkdtempSync(path.join(os.tmpdir(), prefix));

test('conversation export: JSON round trip keeps text, thinking, tool calls, images, and files; Markdown is readable', () => {
  const root = tmp('orin-transfer-');
  const file = path.join(root, 'brief.txt');
  fs.writeFileSync(file, 'Q3 figures');
  const thread = { id: 't', title: 'Release notes', createdAt: 1, messages: [
    { id: 'm1', at: 2, role: 'user', parts: [{ type: 'file', name: 'brief.txt', path: file, size: 10, mediaType: 'text/plain' }, { type: 'image', mediaType: 'image/png', data: 'iVBOR', name: 'a.png' }, { type: 'text', text: 'Summarize the brief.' }] },
    { id: 'm2', at: 3, role: 'assistant', model: 'gpt-x', connectionId: 'k', native: { format: 'openai', messages: [{ role: 'assistant', content: 'secret native' }] }, parts: [
      { type: 'thinking', text: 'Read it first.' },
      { type: 'tool', id: 'a', name: 'Read', input: { file_path: 'brief.txt' }, output: 'Q3 figures', status: 'done' },
      { type: 'text', text: 'Q3 has figures. ```code``` inside.' }] },
    { id: 'm3', at: 4, role: 'user', parts: [{ type: 'file', name: 'gone.txt', path: path.join(root, 'gone.txt'), size: 1, mediaType: 'text/plain' }, { type: 'text', text: 'And this?' }] }] };
  const json = transfer.toJson(thread);
  assert.ok(!json.includes('secret native'));
  assert.ok(!json.includes(root), 'local paths stay out of the export');
  const imported = transfer.parse(json);
  assert.equal(imported.title, 'Release notes');
  const dir = path.join(tmp('orin-import-'), 'in');
  const messages = transfer.writeFiles(imported.messages, dir);
  const filePart = messages[0].parts[0];
  assert.equal(fs.readFileSync(filePart.path, 'utf8'), 'Q3 figures');
  assert.ok(filePart.path.startsWith(dir));
  assert.deepEqual(messages[0].parts.slice(1), thread.messages[0].parts.slice(1));
  assert.deepEqual(messages[1].parts, thread.messages[1].parts);
  assert.equal(messages[1].model, 'gpt-x');
  assert.equal(messages[1].native, undefined);
  assert.deepEqual(messages[2].parts[0], { type: 'text', text: '[File gone.txt was not included in the export]' });
  // The imported history works as model input.
  assert.equal(toProvider(messages, 'openai').length, 3);
  const md = transfer.toMarkdown(thread);
  assert.match(md, /^# Release notes\n\n## User\n\n\*File: brief\.txt\*/);
  assert.match(md, /## Assistant \(gpt-x\)/);
  assert.match(md, /\*\*Tool:\*\* `Read` \(done\)\n\n```\n\{\n  "file_path": "brief\.txt"\n\}\n```/);
  assert.match(md, /<summary>Thought process<\/summary>/);
  assert.throws(() => transfer.parse('{"format":"other"}'), /not an Orchestaff conversation/);
  assert.throws(() => transfer.parse('not json'), /not an Orchestaff conversation/);
});

test('conversation export: round trip keeps mentions, old exports without mentions import, and malformed mentions fail', () => {
  const mentions = [{ ref: 'gpt', connectionId: 'codex' }, { ref: 'opus', connectionId: 'claude-code' }];
  const withMentions = { id: 't', title: 'Mentions', createdAt: 1, messages: [
    { id: 'm1', at: 2, role: 'user', mentions, parts: [{ type: 'text', text: 'Ask @gpt and @opus' }] }
  ] };
  const imported = transfer.parse(transfer.toJson(withMentions));
  assert.deepEqual(imported.messages[0].mentions, mentions);

  const withoutMentions = { format: transfer.FORMAT, version: 1, title: 'Old', createdAt: 1, messages: [
    { role: 'user', parts: [{ type: 'text', text: 'Ask @gpt' }] }
  ] };
  const oldImported = transfer.parse(JSON.stringify(withoutMentions));
  assert.equal(oldImported.messages[0].mentions, undefined);

  const badValues = [
    null,
    '@gpt',
    [123],
    [{ ref: 'gpt' }],
    [{ ref: 'gpt', connectionId: 'codex', label: 'extra' }],
    [{ ref: '', connectionId: 'codex' }],
    [{ ref: 'x'.repeat(201), connectionId: 'codex' }],
    [{ ref: 'gpt', connectionId: 'y'.repeat(201) }],
    Array.from({ length: 51 }, (_, i) => ({ ref: `m${i}`, connectionId: 'codex' }))
  ];
  for (const bad of badValues) {
    const payload = { format: transfer.FORMAT, version: 1, title: 'Bad', createdAt: 1, messages: [{ role: 'user', mentions: bad, parts: [{ type: 'text', text: 'hi' }] }] };
    assert.throws(() => transfer.parse(JSON.stringify(payload)), /invalid mentions/);
  }
});
