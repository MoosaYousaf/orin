const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

const root = path.join(__dirname, '..');
// Pages that only open in the browser (where a user gets an API key) and a DTD name. Orchestaff does not contact them.
const LINKS = new Set(['aistudio.google.com', 'console.groq.com', 'console.mistral.ai', 'console.x.ai', 'platform.claude.com', 'platform.deepseek.com', 'platform.openai.com', 'www.apple.com']);

test('privacy: the README lists every server that Orchestaff code names', () => {
  const readme = fs.readFileSync(path.join(root, 'README.md'), 'utf8');
  const section = readme.split('### Connections')[1].split('\n## ')[0];
  const missing = new Set();
  for (const file of fs.readdirSync(path.join(root, 'electron'), { recursive: true }).filter(f => f.endsWith('.js'))) {
    const code = fs.readFileSync(path.join(root, 'electron', file), 'utf8');
    for (const [, host] of code.matchAll(/https?:\/\/([a-z0-9-]+(?:\.[a-z0-9-]+)+)/gi)) {
      if (host === '127.0.0.1' || LINKS.has(host) || section.includes('`' + host + '`')) continue;
      missing.add(`${host} (${file})`);
    }
  }
  assert.deepEqual([...missing], []);
});
