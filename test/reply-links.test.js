const test = require('node:test');
const assert = require('node:assert/strict');
const { destination, linkReferences, appendSuggestion } = require('../renderer/reply-links.mjs');

test('reply destinations distinguish files, fragments and web URLs', () => {
  assert.deepEqual(destination('src/path%20here.js:128'), { path: 'src/path here.js', line: 128 });
  assert.deepEqual(destination('./test.js#L2'), { path: './test.js', line: 2 });
  assert.deepEqual(destination('#Some%20heading'), { fragment: 'Some heading' });
  assert.deepEqual(destination('https://example.org/a.js:2'), { web: 'https://example.org/a.js:2' });
  for (const url of ['../secret.js', 'src/%2e%2e/file.js', '//host/a.js', 'file:///a.js', 'javascript:bad.js',
    'https://user@example.org', 'a.js:0', 'a.js#L-1', 'x%00.js', 'a.js:2:3']) assert.throws(() => destination(url));
});

test('references preserve inline code and skip examples and links', () => {
  const tree = { children: [
    { type: 'text', value: 'See a.js:1, b.md#L2. https://example.com/c.js:3' },
    { type: 'inlineCode', value: 'lib/x.js:9' },
    { type: 'code', value: 'ignored.js:1' },
    { type: 'link', url: '#here', children: [{ type: 'text', value: 'ignored.js:1' }] }
  ] };
  linkReferences()(tree);
  const links = tree.children.filter(n => n.type === 'link');
  assert.deepEqual(links.map(l => l.url), ['a.js:1', 'b.md#L2', 'lib/x.js:9', '#here']);
  assert.equal(links[2].children[0].type, 'inlineCode');
  assert.equal(links[3].children[0].type, 'text');
});

test('draft additions preserve existing text and refuse overflow', () => {
  assert.equal(appendSuggestion('typed ', 'next'), 'typed \n\nnext');
  assert.equal(appendSuggestion('', 'next'), 'next');
  assert.throws(() => appendSuggestion('typed', 'x'.repeat(2201)));
  assert.throws(() => appendSuggestion('x'.repeat(199999), 'next'));
});
