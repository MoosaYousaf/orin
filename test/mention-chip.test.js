const test = require('node:test');
const assert = require('node:assert/strict');
const { unified } = require('unified');
const remarkParse = require('remark-parse').default;
const { tokenizeMentions, completeMentions } = require('../electron/mention-syntax.mjs');
const { mentionLinks } = require('../renderer/mention-links.mjs');

const TARGETS = [
  { ref: 'opus', kind: 'model', name: 'Opus', label: 'Opus · Claude Code', connectionId: 'claude-code' },
  { ref: 'gpt', kind: 'model', name: 'GPT', label: 'GPT · Codex', connectionId: 'codex' },
  { ref: 'code-reviewer', kind: 'agent', name: 'Code Reviewer', label: 'Code Reviewer · gpt · Codex', connectionId: 'codex' }
];

const parseMentions = (markdown, mentions) => {
  const processor = unified().use(remarkParse).use(mentionLinks, mentions);
  return processor.runSync(processor.parse(markdown));
};

const collectMentions = (node, out = []) => {
  if (!node || typeof node !== 'object') return out;
  if (node.type === 'mention') out.push({ ref: node.data.hProperties['data-mention'], connectionId: node.data.hProperties['data-connection'], text: node.children.map(c => c.value).join('') });
  if (Array.isArray(node.children)) for (const child of node.children) collectMentions(child, out);
  return out;
};

test('mention syntax: tokenizes start of text, after a newline, and strips trailing punctuation', () => {
  assert.deepEqual(tokenizeMentions('@opus fix it'), [{ start: 0, end: 5, rawEnd: 5, ref: 'opus' }]);
  assert.deepEqual(tokenizeMentions('first line\n@gpt check'), [{ start: 11, end: 15, rawEnd: 15, ref: 'gpt' }]);
  assert.deepEqual(tokenizeMentions('Ask @opus, then @gpt!) and @opus?;'), [
    { start: 4, end: 9, rawEnd: 10, ref: 'opus' },
    { start: 16, end: 20, rawEnd: 22, ref: 'gpt' },
    { start: 27, end: 32, rawEnd: 34, ref: 'opus' }
  ]);
});

test('mention syntax: ignores email addresses and bare punctuation', () => {
  assert.deepEqual(tokenizeMentions('mail me@opus or test@gpt.com'), []);
  assert.deepEqual(tokenizeMentions('@. @...'), []);
});

test('completeMentions: recognizes complete known refs, duplicates, and two mentions, and ignores unknown or file-like refs', () => {
  const chips = completeMentions('@opus and @Code-Reviewer, plus @opus and @unknown and @opus-9 and me@gpt ', TARGETS);
  assert.deepEqual(
    chips.map(c => ({ start: c.start, end: c.end, ref: c.ref, targetRef: c.target.ref })),
    [
      { start: 0, end: 5, ref: 'opus', targetRef: 'opus' },
      { start: 10, end: 24, ref: 'Code-Reviewer', targetRef: 'code-reviewer' },
      { start: 31, end: 36, ref: 'opus', targetRef: 'opus' }
    ]
  );
});

test('completeMentions: leaves an unfinished token at the caret plain, and completes on whitespace, punctuation, or non-caret end', () => {
  assert.deepEqual(completeMentions('Ask @opus', TARGETS, { caret: 9 }), []);
  assert.deepEqual(completeMentions('Ask @opus', TARGETS, { caret: 6 }), []);
  assert.equal(completeMentions('Ask @opus', TARGETS, { caret: 4 }).length, 1);
  assert.equal(completeMentions('Ask @opus', TARGETS, { caret: null }).length, 1);
  assert.equal(completeMentions('Ask @opus ', TARGETS, { caret: 10 }).length, 1);
  assert.equal(completeMentions('Ask @opus ', TARGETS, { caret: 9 }).length, 1);
  assert.equal(completeMentions('Ask @opus,', TARGETS, { caret: 10 }).length, 1);
  assert.deepEqual(completeMentions('Ask @opus\\a', TARGETS, { caret: 11 }), []);
});

test('mentionLinks: marks only saved refs case-insensitively, keeps trailing punctuation outside, and handles duplicates', () => {
  const mentions = [{ ref: 'opus', connectionId: 'claude-code' }, { ref: 'gpt', connectionId: 'codex' }];
  const tree = parseMentions('Ask @Opus, @gpt!) and @OPUS plus @unknown', mentions);
  assert.deepEqual(collectMentions(tree), [
    { ref: 'opus', connectionId: 'claude-code', text: '@Opus' },
    { ref: 'gpt', connectionId: 'codex', text: '@gpt' },
    { ref: 'opus', connectionId: 'claude-code', text: '@OPUS' }
  ]);
  const textValues = tree.children[0].children.filter(n => n.type === 'text').map(n => n.value);
  assert.deepEqual(textValues, ['Ask ', ', ', '!) and ', ' plus @unknown']);
});

test('mentionLinks: leaves inline code, code blocks, links, and mid-word emphasis text untouched', () => {
  const mentions = [{ ref: 'opus', connectionId: 'claude-code' }, { ref: 'gpt', connectionId: 'codex' }];
  const md = [
    'Inline `@opus` and [@gpt](https://example.com) and *hi*@opus and hi*@gpt* stay plain.',
    '',
    '*hi* @opus and *@gpt* and *bold*  \n@opus become chips.',
    '',
    '```js',
    '@opus @gpt',
    '```'
  ].join('\n');
  const tree = parseMentions(md, mentions);
  assert.deepEqual(collectMentions(tree), [
    { ref: 'opus', connectionId: 'claude-code', text: '@opus' },
    { ref: 'gpt', connectionId: 'codex', text: '@gpt' },
    { ref: 'opus', connectionId: 'claude-code', text: '@opus' }
  ]);
  assert.equal(tree.children[0].children.some(n => n.type === 'inlineCode' && n.value === '@opus'), true);
  assert.equal(tree.children[0].children.some(n => n.type === 'link' && n.children[0].value === '@gpt'), true);
  assert.equal(tree.children[2].type, 'code');
  assert.equal(tree.children[2].value, '@opus @gpt');
});

test('mentionLinks: does nothing when mentions is empty or absent', () => {
  const tree = parseMentions('Ask @opus', []);
  assert.deepEqual(collectMentions(tree), []);
  assert.deepEqual(collectMentions(parseMentions('Ask @opus', null)), []);
});
