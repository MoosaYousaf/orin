const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

// docs/FEATURE_MAP.md sends an agent to a screen, a file, and a test. A stale row sends it to the wrong place, so
// each selector, text, path, and shortcut in the map must exist. Each scan also runs on a bad example.
const root = path.join(__dirname, '..');
const read = file => fs.readFileSync(path.join(root, file), 'utf8');
const map = read('docs/FEATURE_MAP.md');
const components = fs.readdirSync(path.join(root, 'renderer/components')).filter(name => /\.jsx?$/.test(name)).map(name => 'renderer/components/' + name);
const source = ['renderer/App.jsx', ...components].map(read).join('\n');
const rows = text => text.split('\n').filter(line => line.startsWith('| ')).map(line => line.slice(2, -2).split(' | '))
  .filter(cells => cells.length === 6 && cells[0] !== 'Feature' && !cells[0].startsWith('---'));
const escape = text => text.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

// States that are not a class name or an attribute in the source.
const PSEUDO = /:[\w-]+(\([^)]*\))?/g;
function missing(cells, code) {
  const selectors = [...cells[2].matchAll(/`([^`]+)`/g)].map(m => m[1].replace(PSEUDO, ''));
  const classes = selectors.flatMap(s => [...s.replace(/\[[^\]]*\]/g, '').matchAll(/\.([\w-]+)/g)].map(m => m[1]));
  const values = selectors.flatMap(s => [...s.matchAll(/\[[\w-]+="([^"]+)"\]/g)].map(m => m[1]));
  const texts = [...cells[2].matchAll(/text "([^"]+)"/g)].map(m => m[1]);
  return [
    ...classes.filter(name => !new RegExp(`(className=|class=)[^\\n]*?(?<![\\w-])${escape(name)}(?![\\w-])`).test(code)).map(name => '.' + name),
    ...values.filter(value => !new RegExp(`["'\`]${escape(value)}["'\`]`).test(code)),
    ...texts.filter(text => !new RegExp(`["'>}\\s]${escape(text)}["'<]`).test(code))
  ];
}
test('feature map: each selector and text exists in the renderer', () => {
  const code = '<div className="box on"><button title="Close">Save</button></div>';
  assert.deepEqual(missing(['', '', '`.box [title="Close"]` text "Save"'], code), []);
  assert.deepEqual(missing(['', '', '`.gone [title="Open"]` text "Send"'], code), ['.gone', 'Open', 'Send']);
  assert.ok(rows(map).length > 40, 'the rows are not read');
  assert.deepEqual(rows(map).flatMap(cells => missing(cells, source).map(hit => `${cells[0]}: ${hit}`)), []);
});

test('feature map: each row names files that exist', () => {
  const gone = cells => cells.slice(3).flatMap(cell => cell === 'none' ? [] : [...cell.matchAll(/`([^`]+)`/g)].map(m => m[1]).filter(file => !fs.existsSync(path.join(root, file))));
  assert.deepEqual(gone(['', '', '', '`renderer/no.jsx`', 'none', '`test/core.test.js`']), ['renderer/no.jsx']);
  assert.deepEqual(rows(map).flatMap(gone), []);
});

test('feature map: each component is listed', () => {
  assert.deepEqual(components.filter(file => !map.includes('`' + file + '`')), []);
});

test('feature map: the shortcuts are the ones in the app menu', () => {
  const menu = [...read('electron/main.js').matchAll(/accelerator: '([^']+)'/g)].map(m => m[1].replace('\\\\', '\\')).sort();
  const listed = [...map.matchAll(/^\| `((?:CmdOrCtrl|Ctrl)\+[^`]+)` \|/gm)].map(m => m[1]).sort();
  assert.ok(menu.length > 10);
  assert.deepEqual(listed, menu);
});
