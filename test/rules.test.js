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
// A failure says what to do instead, because the reader is often an agent that has not read the rules.
const none = (hits, fix) => assert.ok(!hits.length, `${fix}\n${hits.join('\n')}`);

// The main-process modules that the renderer shares. They are pure: no imports.
const SHARED = ['electron/artifacts.mjs', 'electron/ship.mjs', 'electron/mention-syntax.mjs'];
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
test('rules: the renderer imports only its own files, UI packages, and the shared pure modules', () => {
  assert.deepEqual(badImports("import fs from 'node:fs';\nimport {\n  x\n} from '../electron/store.js';\nimport y from './a.js';\nimport { reference } from '../electron/artifacts.mjs';\nawait import('electron');", 'renderer/x.js'),
    ['node:fs', '../electron/store.js', 'electron']);
  none(offenders(renderer, badImports), 'The renderer cannot import this. Add an IPC handler in electron/main.js and use call() from renderer/store.js.');
  for (const file of SHARED) assert.doesNotMatch(read(file), /^\s*import\b|\brequire\(/m, `${file} must stay pure`);
});

const network = source => source.match(/\b(fetch|XMLHttpRequest|WebSocket|EventSource)\s*\(/g) || [];
test('rules: the renderer makes no network requests', () => {
  assert.equal(network("await fetch('https://x'); new WebSocket('wss://x')").length, 2);
  none(offenders(renderer, network), 'The renderer makes no requests. Make the request in electron/ and return the result through an IPC handler.');
});

const keychain = source => source.match(/\b(encryptString|decryptString)\s*\(/g) || [];
test('rules: only secrets.js encrypts or decrypts', () => {
  assert.equal(keychain('safeStorage.decryptString(x)').length, 1);
  assert.ok(keychain(read('electron/secrets.js')).length > 0);
  none(offenders(main.filter(file => file !== 'electron/secrets.js'), keychain), 'Read and write secrets with get and set of electron/secrets.js.');
});

// Each handler calls a sender check: assertSender (app windows), isPreview (artifact windows), isPanel (panels), or ownClient (terminals).
const IPC = ['electron/main.js', 'electron/extensions/index.js'];
const registrations = source => source.split(/(?=\bipcMain\.(?:handle|on)\s*\()/).filter(body => body.startsWith('ipcMain')).map(body => body.slice(0, 260));
const unchecked = source => registrations(source).filter(body => !/assertSender\(event\)|isPreview\(event\)|isPanel\(event\)|ownClient\(event\b/.test(body)).map(body => body.split('\n')[0]);
test('rules: IPC handlers are registered in two files, and each one checks its sender', () => {
  assert.equal(unchecked("ipcMain.handle('x', (event, id) => remove(id));").length, 1);
  none(offenders(main.filter(file => !IPC.includes(file)), registrations), 'Add the handler to the table in electron/main.js, not to a module.');
  for (const file of IPC) assert.ok(registrations(read(file)).length > 0, file);
  none(offenders(IPC, unchecked), 'Call assertSender(event) first in the handler, or add the handler to the table in electron/main.js.');
});

// Every window and view: isolated and sandboxed, with no Node.js in the page.
function openWindows(source) {
  return [...source.matchAll(/webPreferences:\s*\{([^}]*)\}/g)].map(m => m[1])
    .filter(body => !/contextIsolation: true/.test(body) || !/nodeIntegration: false/.test(body) || !/sandbox: true/.test(body));
}
test('rules: every window isolates and sandboxes its page', () => {
  assert.equal(openWindows('new BrowserWindow({ webPreferences: { sandbox: true } })').length, 1);
  assert.ok(read('electron/main.js').includes('webPreferences:'));
  none(offenders(main, openWindows), 'Set contextIsolation: true, nodeIntegration: false, and sandbox: true in webPreferences.');
});

test('rules: Electron stays pinned to an exact 43.x version for macOS 12', () => {
  assert.match(JSON.parse(read('package.json')).devDependencies.electron, /^43\.\d+\.\d+$/);
});

// macOS draws these popups itself, and they ignore the theme. renderer/components/Select.jsx is the one select.
const nativePopups = source => source.match(/<(select|datalist)\b|type=["'{]+(date|datetime-local|month|week|color)\b/g) || [];
test('rules: the renderer opens no native popup; a choice uses the Select component', () => {
  assert.equal(nativePopups('<select value={x}><input type="date" /><datalist id="y">').length, 3);
  assert.deepEqual(nativePopups('<Select options={list} /><input type="time" />'), []);
  none(offenders(renderer, nativePopups), 'Use <Select> from renderer/components/Select.jsx, or a text or time field.');
});

// Electron puts a prefix on each error from main. errorText in renderer/store.js is the one place that removes it.
const errorPrefix = source => source.match(/Error invoking remote method/g) || [];
test('rules: the renderer cleans the text of an error only in errorText', () => {
  assert.deepEqual(offenders(renderer, errorPrefix), ['renderer/store.js: Error invoking remote method']);
});

const focused = source => source.match(/\b(test|it|describe)\.only\s*\(|\bonly:\s*true/g) || [];
test('rules: no test file hides the other tests', () => {
  assert.equal(focused("test" + ".only('x', () => {})").length, 1);
  none(offenders(files('test', /\.test\.js$/).filter(file => file !== 'test/rules.test.js'), focused), 'Remove .only, so that the other tests run too.');
});

// Each agent reads AGENTS.md. Claude Code reads only CLAUDE.md when both exist, so that file imports AGENTS.md.
test('rules: AGENTS.md is the one rule file, and it stays under 4 KB', () => {
  assert.ok(Buffer.byteLength(read('AGENTS.md')) <= 4096, 'It loads into every session. Move area rules to docs/ARCHITECTURE.md.');
  assert.equal(read('CLAUDE.md').trim(), '@AGENTS.md', 'Write the rule in AGENTS.md. CLAUDE.md holds only the import.');
});

// A script that opens the real app takes the screen and the focus from the user, unless it loads quiet.cjs first.
const loud = source => { const app = source.search(/require\(['"]\.\.\/electron\/main/), quiet = source.search(/require\(['"]\.\/quiet/); return app >= 0 && (quiet < 0 || quiet > app) ? ['opens the app'] : []; };
test('rules: a script that opens the real app does it out of sight', () => {
  assert.equal(loud("require('../electron/main.js');").length, 1);
  assert.equal(loud("require('../electron/main.js');\nrequire('./quiet.cjs');").length, 1);
  assert.deepEqual(loud("require('./quiet.cjs');\nrequire('../electron/main.js');"), []);
  none(offenders(files('scripts', /\.cjs$/), loud), "Put require('./quiet.cjs'); at the top of the script.");
});

// `promise.then(…) && x` is only `x`: a promise is always true. A smoke step written like that does not wait.
const unawaited = source => [...source.matchAll(/until\(\w+, `((?:[^`\\]|\\.)*)`/g)].filter(([, script]) => {
  let depth = 0, top = '';
  for (const c of script.replace(/\$\{[^}]*\}/g, 'x')) { if ('([{'.includes(c)) depth++; else if (')]}'.includes(c)) depth--; else if (!depth) top += c; }
  return /\.then\b[^&|]*(&&|\|\|)/.test(top);
}).map(([, script]) => script.slice(0, 100));
test('rules: a smoke step waits for its promise', () => {
  assert.equal(unawaited("until(win, `${a}.then(t => t.ok && t.b) && !document.querySelector('.c')`, 'x')").length, 1);
  assert.deepEqual(unawaited("until(win, `${a}.then(t => t.ok && !document.querySelector('.c'))`, 'x')"), []);
  none(offenders(files('scripts', /\.cjs$/), unawaited), 'Put the other condition inside the callback of .then().');
});
