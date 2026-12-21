const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { parse } = require('yaml');

test('community CI verifies builds without publishing or retrieving private source', () => {
  const source = fs.readFileSync(path.join(__dirname, '../.github/workflows/release.yml'), 'utf8');
  const workflow = parse(source);
  assert.deepEqual(workflow.permissions, { contents: 'read' });
  assert.doesNotMatch(source, /secrets\.|contents:\s*write|gh release|orin-pro|repository:/);
  assert.match(source, /inventory\.cjs community/);
  assert.match(source, /--publish never/);
});
