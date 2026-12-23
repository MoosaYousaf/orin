const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

// The layer rules of docs/ARCHITECTURE.md as checks. Each scan also runs on a bad example, so a scan that stops
// matching fails here instead of passing in silence.
const root = path.join(__dirname, '..');
const files = (dir, pattern) => fs.readdirSync(path.join(root, dir), { recursive: true }).filter(name => pattern.test(name)).map(name => path.join(dir, name));
const read = file => fs.readFileSync(path.join(root, file), 'utf8');
const offenders = (list, scan) => list.flatMap(file => scan(read(file), file).map(hit => `${file}: ${hit}`));
const renderer = files('renderer', /\.(js|jsx|mjs)$/);
const main = files('electron', /\.(js|mjs)$/);

// The one main-process module that the renderer shares. It is pure: no imports.
const SHARED = ['electron/artifacts.mjs'];
const PACKAGES = /^(react|react-dom|react-markdown|remark-gfm|lucide-react|mermaid|@xterm\/[\w-]+)(\/|$)/;
function badImports(source, file) {
  const names = [/^\s*import\s*['"]([^'"\n]+)['"]/gm, /^\s*(?:import|export|\})[^'"\n]*\bfrom\s*['"]([^'"\n]+)['"]/gm, /\b(?:import|require)\(\s*['"]([^'"\n]+)['"]\s*\)/g]
    .flatMap(pattern => [...source.matchAll(pattern)].map(m => m[1]));
  return names.filter(name => {
    if (!name.startsWith('.')) return !PACKAGES.test(name);
    const target = path.join(path.dirname(file), name);
    return !target.startsWith('renderer/') && !SHARED.includes(target);
  });
}
test('rules: the renderer imports only its own files, UI packages, and the shared pure module', () => {
  assert.deepEqual(badImports("import fs from 'node:fs';\nimport {\n  x\n} from '../electron/store.js';\nimport y from './a.js';\nimport { reference } from '../electron/artifacts.mjs';\nawait import('electron');", 'renderer/x.js'),
    ['node:fs', '../electron/store.js', 'electron']);
  assert.deepEqual(offenders(renderer, badImports), []);
  for (const file of SHARED) assert.doesNotMatch(read(file), /^\s*import\b|\brequire\(/m, `${file} must stay pure`);
});

const network = source => source.match(/\b(fetch|XMLHttpRequest|WebSocket|EventSource)\s*\(/g) || [];
test('rules: the renderer makes no network requests', () => {
  assert.equal(network("await fetch('https://x'); new WebSocket('wss://x')").length, 2);
  assert.deepEqual(offenders(renderer, network), []);
});

const keychain = source => source.match(/\b(encryptString|decryptString)\s*\(/g) || [];
test('rules: only secrets.js encrypts or decrypts', () => {
  assert.equal(keychain('safeStorage.decryptString(x)').length, 1);
  assert.ok(keychain(read('electron/secrets.js')).length > 0);
  assert.deepEqual(offenders(main.filter(file => file !== 'electron/secrets.js'), keychain), []);
});

// Each handler calls a sender check: assertSender (app windows), isPreview (artifact windows), or ownClient (terminals).
const IPC = ['electron/main.js', 'electron/extensions/index.js'];
const registrations = source => source.split(/(?=\bipcMain\.(?:handle|on)\s*\()/).filter(body => body.startsWith('ipcMain')).map(body => body.slice(0, 260));
const unchecked = source => registrations(source).filter(body => !/assertSender\(event\)|isPreview\(event\)|ownClient\(event\b/.test(body)).map(body => body.split('\n')[0]);
test('rules: IPC handlers are registered in two files, and each one checks its sender', () => {
  assert.equal(unchecked("ipcMain.handle('x', (event, id) => remove(id));").length, 1);
  assert.deepEqual(offenders(main.filter(file => !IPC.includes(file)), registrations), []);
  for (const file of IPC) assert.ok(registrations(read(file)).length > 0, file);
  assert.deepEqual(offenders(IPC, unchecked), []);
});

// Every window and view: isolated and sandboxed, with no Node.js in the page.
function openWindows(source) {
  return [...source.matchAll(/webPreferences:\s*\{([^}]*)\}/g)].map(m => m[1])
    .filter(body => !/contextIsolation: true/.test(body) || !/nodeIntegration: false/.test(body) || !/sandbox: true/.test(body));
}
test('rules: every window isolates and sandboxes its page', () => {
  assert.equal(openWindows('new BrowserWindow({ webPreferences: { sandbox: true } })').length, 1);
  assert.ok(read('electron/main.js').includes('webPreferences:'));
  assert.deepEqual(offenders(main, openWindows), []);
});

test('rules: Electron stays pinned to an exact 43.x version for macOS 12', () => {
  assert.match(JSON.parse(read('package.json')).devDependencies.electron, /^43\.\d+\.\d+$/);
});

// macOS draws these popups itself, and they ignore the theme. renderer/components/Select.jsx is the one select.
const nativePopups = source => source.match(/<(select|datalist)\b|type=["'{]+(date|datetime-local|month|week|color)\b/g) || [];
test('rules: the renderer opens no native popup; a choice uses the Select component', () => {
  assert.equal(nativePopups('<select value={x}><input type="date" /><datalist id="y">').length, 3);
  assert.deepEqual(nativePopups('<Select options={list} /><input type="time" />'), []);
  assert.deepEqual(offenders(renderer, nativePopups), []);
});

// Electron puts a prefix on each error from main. errorText in renderer/store.js is the one place that removes it.
const errorPrefix = source => source.match(/Error invoking remote method/g) || [];
test('rules: the renderer cleans the text of an error only in errorText', () => {
  assert.deepEqual(offenders(renderer, errorPrefix), ['renderer/store.js: Error invoking remote method']);
});

const focused = source => source.match(/\b(test|it|describe)\.only\s*\(|\bonly:\s*true/g) || [];
test('rules: no test file hides the other tests', () => {
  assert.equal(focused("test" + ".only('x', () => {})").length, 1);
  assert.deepEqual(offenders(files('test', /\.test\.js$/).filter(file => file !== 'test/rules.test.js'), focused), []);
});

test('rules: CLAUDE.md loads into every session, so it stays under 4 KB', () => {
  assert.ok(Buffer.byteLength(read('CLAUDE.md')) <= 4096, 'Move area rules to docs/ARCHITECTURE.md');
});
