// Starts the real app against a temporary data folder, drives the UI, and fails on any broken step.
// Set SMOKE_SHOTS=<folder> to save light and dark screenshots for visual review. The run is invisible (scripts/quiet.cjs);
// ORIN_TEST_SHOW=1 shows it.
require('./quiet.cjs');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
process.env.ORIN_USER_DATA = fs.mkdtempSync(path.join(os.tmpdir(), 'orin-smoke-'));
// An empty home folder with two stub CLIs, so the run is the same on each Mac and never reaches the user's accounts,
// sign-ins, or Keychain. A stub only answers its version.
process.env.HOME = path.join(process.env.ORIN_USER_DATA, 'home');
const stubBin = path.join(process.env.HOME, '.local/bin');
fs.mkdirSync(stubBin, { recursive: true });
for (const [name, version] of [['claude', '2.1.314 (Claude Code)'], ['codex', 'codex-cli 0.150.0']]) {
  fs.writeFileSync(path.join(stubBin, name), `#!/bin/sh\n[ "$1" = --version ] && echo '${version}' && exit 0\necho 'The smoke test has no ${name}.' >&2\nexit 1\n`, { mode: 0o755 });
}
// A CLI that the user adds: it speaks the Agent Client Protocol and is not one of the built-in CLIs.
fs.copyFileSync(path.join(__dirname, '../test/fixtures/fake-agent.cjs'), path.join(stubBin, 'smoke-agent'));
fs.chmodSync(path.join(stubBin, 'smoke-agent'), 0o755);
require('electron').app.commandLine.appendSwitch('use-mock-keychain');
// A removed library skill is deleted, not moved to the user's Trash.
process.env.ORIN_SKILLS_NO_TRASH = '1';
// Seed one conversation so message rendering is exercised.
const folder = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'orin-project-')));
const reviewedFolder = path.join(process.env.ORIN_USER_DATA, 'review-notes');
process.env.ORIN_SKILL_FOLDER = reviewedFolder;
process.env.ORIN_SKILL_MARKET_FIXTURE = path.join(__dirname, '../test/fixtures/skill-market-fixture.json');
fs.mkdirSync(reviewedFolder);
const writeReview = version => fs.writeFileSync(path.join(reviewedFolder, 'SKILL.md'), `---\nname: review-notes\ndescription: Review notes\nhooks: {}\nallowed-tools: Read, Write\n---\n# Version ${version}\n`);
writeReview(1);
const now = Date.now();
const text = t => ({ type: 'text', text: t });
const longWord = 'UnbrokenContent'.repeat(9);
const listFixture = [
  '1. First\n2. Second\n   - Nested bullet\n3. Third',
  '- A bullet\n- [x] A task',
  '10. Tenth\n11. Eleventh\n12. Twelfth',
  '99) Ninety-nine\n100) One hundred',
  '999. Nine hundred ninety-nine\n1000. One thousand',
  `## ${longWord}`,
  `> ${longWord}`,
  ['Column', '---', 'Value'].map(word => `| ${Array(12).fill(word).join(' | ')} |`).join('\n'),
  `\`\`\`text\n${longWord}\n\`\`\``
].join('\n\n');
const pineSource = '//@version=6\nindicator("Key Levels")\nplot(close)';
const sessionsSource = '//@version=6\nindicator("Sessions")\nplot(open)';
// A file part whose file exists in the thread's folder, the way files:attach and write_file leave it.
const fileSeed = (kind, name, body) => {
  const dir = path.join(process.env.ORIN_USER_DATA, 'Files', 't2', kind);
  fs.mkdirSync(dir, { recursive: true });
  fs.writeFileSync(path.join(dir, name), body);
  return { type: 'file', name, path: path.join(dir, name), size: Buffer.byteLength(body), mediaType: name.endsWith('.csv') ? 'text/csv' : 'text/plain' };
};
// Attachments as tiles: a wide screenshot (PNG), a Word file, and a PDF, made with macOS tools.
const { execFileSync: run } = require('node:child_process');
const seedDir = fs.mkdtempSync(path.join(os.tmpdir(), 'orin-seed-'));
const binarySeed = (name, make) => {
  const source = path.join(seedDir, name);
  make(source);
  return fileSeed('in', name, fs.readFileSync(source));
};
const longText = Array.from({ length: 120 }, (_, i) => `Line ${i + 1}: totals by region for the third quarter.`).join('\n');
fs.writeFileSync(path.join(seedDir, 'letter.html'), `<h1>Quarter report</h1>${longText.split('\n').map(l => `<p>${l}</p>`).join('')}`);
fs.writeFileSync(path.join(seedDir, 'guide.txt'), longText);
const tileSeeds = [
  binarySeed('Screen Shot.png', target => run('sips', ['-s', 'format', 'png', '--resampleHeightWidth', '900', '1600', path.join(__dirname, '../build/icon.png'), '--out', target], { stdio: 'ignore' })),
  binarySeed('report.docx', target => run('textutil', ['-convert', 'docx', path.join(seedDir, 'letter.html'), '-output', target])),
  binarySeed('guide.pdf', target => fs.writeFileSync(target, run('cupsfilter', ['-i', 'text/plain', path.join(seedDir, 'guide.txt')], { stdio: ['ignore', 'pipe', 'ignore'] })))
].map(part => ({ ...part, mediaType: { png: 'image/png', pdf: 'application/pdf' }[part.name.split('.').pop()] || 'application/vnd.openxmlformats-officedocument.wordprocessingml.document' }));
// An image saved the old way: bytes in the message, no file.
const legacyImage = { type: 'image', mediaType: 'image/png', name: 'old.png', data: 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==' };
fs.writeFileSync(path.join(process.env.ORIN_USER_DATA, 'orin-data.json'), JSON.stringify({
  version: 2, workspaces: [{ id: 'w1', name: 'orin', path: folder }], connections: [],
  mcpServers: [{ id: 'notes', name: 'Notes', transport: 'stdio', command: 'node', args: [path.join(__dirname, '../test/fixtures/notes-server.cjs')], url: '', oauth: false, enabled: false }], modelCache: {}, preferences: { theme: 'system', systemPrompt: '', lastModel: null },
  threads: [{ id: 't-eng', workspaceId: 'w1', title: 'Task 1: Hidden engineer work', connectionId: 'codex', model: '', effort: '', mode: 'auto', sessionId: null, replay: false, createdAt: now - 120000, updatedAt: now - 120000, runId: 'r0', task: 1, messages: [] }, { id: 't1', workspaceId: 'w1', title: 'Parse the release notes', connectionId: 'claude-code', model: 'claude-opus-5-5', effort: 'high', mode: 'auto', sessionId: null, replay: false, createdAt: now, updatedAt: now, messages: [
    { id: 'm1', at: now, role: 'user', parts: [text('Find every breaking change in CHANGELOG.md and summarize them.')] },
    { id: 'm2', at: now, role: 'assistant', connectionId: 'claude-code', model: 'claude-opus-5-5', usage: { used: 45200, window: 1000000, turn: { input: 1200, cached: 44000, output: 900 } }, suggestions: ['Show the migration steps', 'Check the 1.x releases too'], parts: [
      { type: 'thinking', text: 'Read the changelog first, then group the entries by version.' },
      { type: 'tool', id: 'a', name: 'Read', input: { file_path: 'CHANGELOG.md' }, output: '## 2.0.0\n- Removed the legacy API', status: 'done' },
      { type: 'tool', id: 'b', name: 'Bash', input: { command: 'git log --oneline -5' }, output: 'fatal: not a git repository', status: 'error' },
      text('There are **two** breaking changes in `2.0.0`:\n\n1. The legacy API is removed.\n2. Config moved to `orin.json`.\n\n```js\nconst config = require(\'./orin.json\');\n```\n\n| Version | Change |\n| --- | --- |\n| 2.0.0 | Legacy API removed |')] }
  ] }, { id: 't2', workspaceId: 'w1', title: 'Quarterly table', connectionId: 'claude-code', model: 'claude-opus-5-5', effort: 'high', mode: 'auto', sessionId: null, replay: false, createdAt: now - 60000, updatedAt: now - 60000, messages: [
    { id: 'm3', at: now, role: 'user', parts: [legacyImage, ...tileSeeds, fileSeed('in', 'brief.txt', 'Q3 figures'), text('Make a table of the totals.')] },
    { id: 'm4', at: now, role: 'assistant', connectionId: 'claude-code', model: 'claude-opus-5-5', parts: [
      { type: 'tool', id: 'w', name: 'Write', input: { file_path: path.join(folder, 'report.md'), content: '# Report' }, output: 'File created', status: 'done' },
      fileSeed('out', 'totals.csv', 'region,total\nNorth,12\n'),
      text('```markdown visual "Note"\n**Preview note**\n```\n```markdown artifact sales "Revenue"\nFirst revision\n```\n```markdown artifact sales "Revenue"\nSecond revision\n```'),
      text('# Quarterly totals\n\n```csv totals.csv\nregion,total\nNorth,12\nSouth,9\n```\n\n```python\nprint("done")\n```\n\n```html\n<p id="out">waiting</p><script>document.getElementById("out").textContent = "ran " + (typeof require) + " " + (typeof window.orin)</script>\n```\n\n```mermaid\nflowchart LR\n  Plan --> Build --> Ship\n```\n\n```pinescript KeyLevels.pine\n' + pineSource + '\n```\n\n```text\n' + sessionsSource + '\n```')] }
  ] }, { id: 'list-fixture', workspaceId: 'w1', title: 'List marker fixture', connectionId: 'claude-code', model: 'claude-opus-5-5', createdAt: now - 90000, updatedAt: now - 90000, messages: [
    { id: 'list-user', at: now, role: 'user', parts: [text(longWord)] },
    { id: 'list-reply', at: now, role: 'assistant', parts: [text(listFixture), { type: 'thinking', text: longWord }] }
  ] }]
}));
// The workspace is a Git repository with a GitHub origin. A fake gh answers with one pull request.
const { execFileSync } = require('node:child_process');
const gitIn = (...args) => execFileSync('git', args, { cwd: folder });
gitIn('init', '-q', '-b', 'feature/parser'); gitIn('config', 'user.email', 'smoke@example.com'); gitIn('config', 'user.name', 'Smoke');
gitIn('remote', 'add', 'origin', 'https://github.com/example/orin.git');
fs.writeFileSync(path.join(folder, 'CHANGELOG.md'), '## 2.0.0\n'); gitIn('add', '.'); gitIn('commit', '-qm', 'init');
fs.writeFileSync(path.join(folder, 'notes.md'), 'draft\n');
const ghBin = fs.mkdtempSync(path.join(os.tmpdir(), 'orin-gh-'));
fs.copyFileSync(path.join(__dirname, '../test/fixtures/fake-gh.cjs'), path.join(ghBin, 'gh')); fs.chmodSync(path.join(ghBin, 'gh'), 0o755);
process.env.PATH = `${ghBin}${path.delimiter}${process.env.PATH}`;
// The prompt market reads open issues from a fake GitHub API (main reads ORIN_PROMPT_MARKET_BASE at each list).
const { bodyOf: communityBody } = require('../electron/skill-community-format');
const communitySha = 'a'.repeat(40);
const communityUrl = 'https://github.com/fixture/examples/tree/' + communitySha + '/skills/smoke-skill';
const communityManifest = { url: communityUrl, name: 'smoke-skill', title: 'Review releases', description: 'Check notes for missing upgrade steps.',
  category: 'Writing', compatibility: 'all' };
const communityText = '---\nname: smoke-skill\ndescription: Review release notes\n---\nRead the changelog.\n';
const communityIssue = { number: 31, title: 'Skill: ' + communityManifest.title, body: communityBody(communityManifest), state: 'open',
  labels: [{ name: 'skill' }], created_at: new Date().toISOString(), user: { login: 'fixture-author' }, reactions: { '+1': 2 } };
const fakeGitHub = require('node:http').createServer((req, res) => {
  res.writeHead(200, { 'Content-Type': 'application/json' });
  const state = JSON.parse(fs.readFileSync(process.env.FAKE_GH_STATE, 'utf8'));
  const issue = { ...communityIssue, reactions: { '+1': state.skillReaction === 'content=+1' ? 3 : 2 } };
  const community = req.url.startsWith('/repos/MoosaYousaf/orin/issues?labels=skill') ? [issue]
    : req.url === '/repos/MoosaYousaf/orin/issues/31' ? issue
    : req.url === '/repos/fixture/examples' ? { private: false, stargazers_count: 12, created_at: '2020-01-01T00:00:00Z' }
    : req.url.startsWith('/repos/anthropics/skills/commits/') ? { sha: communitySha }
    : req.url.startsWith('/repos/anthropics/skills/contents/skills?') ? [{ type: 'dir', name: 'publisher-fixture' }]
    : req.url.startsWith('/repos/fixture/examples/commits/') ? { sha: communitySha }
    : req.url.startsWith('/repos/fixture/examples/contents/skills/smoke-skill/SKILL.md?') ? {
      type: 'file', size: Buffer.byteLength(communityText), encoding: 'base64', content: Buffer.from(communityText).toString('base64')
    } : null;
  if (community) { res.end(JSON.stringify(community)); return; }
  res.end(JSON.stringify(req.url.startsWith('/repos/MoosaYousaf/orin/issues?labels=prompt') ? [{ number: 21, title: 'Prompt: Explain a stack trace', body: '<!-- orin-prompt -->\n```text\nExplain this stack trace step by step.\n```', html_url: 'https://github.com/MoosaYousaf/orin/issues/21', user: { login: 'sam' }, reactions: { '+1': 2 } }] : []));
});
fakeGitHub.listen(0, '127.0.0.1', () => { process.env.ORIN_PROMPT_MARKET_BASE = `http://127.0.0.1:${fakeGitHub.address().port}`;
  process.env.ORIN_SKILL_COMMUNITY_BASE = process.env.ORIN_PROMPT_MARKET_BASE; });
process.env.FAKE_GH_LOG = path.join(ghBin, 'log'); process.env.FAKE_GH_STATE = path.join(ghBin, 'state.json');
fs.writeFileSync(process.env.FAKE_GH_STATE, JSON.stringify({ pr: { number: 12, title: 'Parse breaking changes from the changelog', url: 'https://github.com/example/orin/pull/12', state: 'OPEN', isDraft: false, reviewDecision: 'CHANGES_REQUESTED', headRefName: 'feature/parser', baseRefName: 'main', author: { login: 'me' }, updatedAt: '2026-10-29T00:00:00Z' } }));
// Fixed plan limits: the session window is fine, the week is near its cap.
const inHours = h => Date.now() + h * 3600 * 1000;
process.env.ORIN_LIMITS_FIXTURE = JSON.stringify({ claude: { plan: 'Claude Pro', windows: [{ id: 'five_hour', label: 'Session (5 hours)', used: 80, resetsAt: inHours(2) }, { id: 'seven_day', label: 'Week', used: 86, resetsAt: inHours(50) }], note: '' }, codex: { plan: 'ChatGPT Plus', windows: [{ id: 'primary', label: 'Session (5 hours)', used: 30, resetsAt: inHours(3) }], note: '', resets: { count: 2, expiresAt: inHours(300) } } });
process.env.ORIN_MARKET_FIXTURE = JSON.stringify({ models: [
  { key: 'catalog:anthropic:claude-opus-5-5', source: 'models.dev', provider: 'anthropic', id: 'claude-opus-5-5', name: 'Claude Opus 5.5', input: 5, output: 25, context: 200000, release: '2026-12-01', openWeights: false, connectionId: 'claude-code', route: 'subscription', via: 'Claude Code' },
  { key: 'openrouter:open/test', source: 'OpenRouter', provider: 'open', id: 'open/test', name: 'Open Test', input: 0, output: 0, context: 32000, release: '2026-12-01', openWeights: true, connectionId: null, route: null, via: 'OpenRouter API key' }
] });
// A fake speech helper streams words without a microphone.
process.env.ORIN_SPEECH_HELPER = path.join(__dirname, '../test/fixtures/fake-speech.cjs');
// A fake screen helper answers for an app named Notes. Nothing looks at or touches the real screen.
process.env.ORIN_SCREEN_HELPER = path.join(__dirname, '../test/fixtures/fake-screen.cjs');
// The Terminal page runs tmux on its own server, so the user's tmux sessions stay untouched.
process.env.ORIN_TMUX_SOCKET = `orin-smoke-${process.pid}`;
const stopTmux = () => {
  const tmux = require('../electron/terminal.js').tmuxPath();
  if (tmux) try { require('node:child_process').execFileSync(tmux, ['-L', process.env.ORIN_TMUX_SOCKET, 'kill-server'], { stdio: 'ignore' }); } catch {}
  fs.rmSync(path.join(process.env.TMUX_TMPDIR || '/tmp', `tmux-${process.getuid()}`, process.env.ORIN_TMUX_SOCKET), { force: true });
};
// A team needs more than one active agent, which the Free plan does not have. The team step lifts the limits.
let manyAgents = false;
const capabilities = require('../electron/capabilities.js'), realPolicy = capabilities.createPolicy;
capabilities.createPolicy = (...args) => {
  const policy = realPolicy(...args);
  return { ...policy, snapshot: () => (manyAgents ? { ...policy.snapshot(), limits: { activeAgents: null, activeRoutines: null, savedWorkflows: null } } : policy.snapshot()) };
};
const { app, BrowserWindow, Menu, nativeTheme, dialog, systemPreferences, clipboard } = require('electron');
// The smoke window often sits behind other windows. Chromium then throttles timers, animation frames, and resize
// observers of the page, and steps that wait for a layout pass time out at random.
for (const flag of ['disable-renderer-backgrounding', 'disable-background-timer-throttling', 'disable-backgrounding-occluded-windows']) app.commandLine.appendSwitch(flag);
// The microphone first answers "denied", so voice input shows its permission message without a macOS prompt.
let microphone = 'denied';
systemPreferences.getMediaAccessStatus = () => microphone;
systemPreferences.askForMediaAccess = async () => false;
// Save dialogs answer with a fixed path, so downloads run without a person.
let saveTarget = null;
dialog.showSaveDialog = async () => ({ canceled: !saveTarget, filePath: saveTarget });
let openTarget = null;
const realOpen = dialog.showOpenDialog.bind(dialog);
dialog.showOpenDialog = async (...args) => (openTarget ? { canceled: false, filePaths: [openTarget] } : realOpen(...args));
// Local models: a fake Hugging Face answers search, file lists, and downloads.
let hfServer;
const hfReady = require('../test/fixtures/fake-hf.cjs').server().then(({ srv, base }) => { hfServer = srv; process.env.ORIN_HF_BASE = base; });
// Observe real registrations, including the terminal and visual handlers outside
// the central handler table. Do not expose a channel inventory to the page.
const { ipcMain } = require('electron');
const registered = new Set();
const originalHandle = ipcMain.handle;
// While this is a promise, the answer to a tmux layout waits for it.
let layoutHeld = null;
ipcMain.handle = function (name, handler) {
  if (name === 'run:approve') {
    originalHandle.call(this, name, (event, id, ...args) => {
      if (id === 'inbox-answer-error') throw new Error('Smoke could not save the answer.');
      return handler(event, id, ...args);
    });
  } else {
    originalHandle.call(this, name, name === 'terminal:layout' ? async (...args) => { const result = await handler(...args); await layoutHeld; return result; } : handler);
  }
  registered.add(name);
};
require('../electron/main.js');

const sleep = ms => new Promise(r => setTimeout(r, ms));
// Waits grow with the load on the Mac (1x to 4x), so a busy machine does not fail steps at random.
const slow = () => Math.min(4, Math.max(1, require('node:os').loadavg()[0] / require('node:os').cpus().length));
// A run that stops moving ends with the name of its last step, not with a silent wait.
let step = 'start';
setTimeout(() => { process.stderr.write(`The smoke test did not end within 9 minutes. Last step: ${step}\n`); app.exit(1); }, 9 * 60 * 1000).unref();
async function until(win, script, label, timeout = 5000) {
  step = label;
  const end = Date.now() + timeout * slow();
  while (Date.now() < end) { if (await win.webContents.executeJavaScript(script)) return; await sleep(100); }
  const detail = await win.webContents.executeJavaScript(`JSON.stringify(window.__pick || null)`).catch(() => null);
  throw new Error(`Timed out: ${label}${detail && detail !== "null" ? ` ${detail}` : ""}`);
}
// Errors thrown in the page lose their message, so a missing element is reported from here.
// They wait for the element, so a slow machine does not fail a step that a person would wait for.
async function pageHas(win, script, missing) {
  const end = Date.now() + 5000 * slow();
  for (;;) {
    const found = await win.webContents.executeJavaScript(script);
    if (found) return found;
    if (Date.now() > end) throw new Error(missing);
    await sleep(100);
  }
}
const click = (win, selector) => pageHas(win, `(() => { const el = document.querySelector(${JSON.stringify(selector)}); if (!el) return false; el.click(); return true; })()`, `Missing ${selector}`);
// The first element for the selector whose text includes `text`, as page script.
const find = (selector, text) => `[...document.querySelectorAll(${JSON.stringify(selector)})].find(e => e.textContent.includes(${JSON.stringify(text)}))`;
const clickText = (win, selector, text) => pageHas(win, `(() => { const el = ${find(selector, text)}; if (!el) return false; el.click(); return true; })()`, `Missing ${text} in ${selector}`);
// Opens a Select (renderer/components/Select.jsx) and presses the option whose text includes `text`.
const choose = async (win, selector, text) => { await click(win, selector); await clickText(win, '.option-pop:popover-open [role="option"]', text); };
// A real mouse press (down, then up) at the middle of an element. el.click() skips :active, so it cannot catch
// a layout that moves under the pointer during the press.
async function press(win, selector, text) {
  const box = await pageHas(win, `(() => { const el = ${find(selector, text)}; if (!el) return null; const r = el.getBoundingClientRect(); return { x: Math.round(r.left + r.width / 2), y: Math.round(r.top + r.height / 2) }; })()`, `Missing ${text} in ${selector}`);
  win.webContents.sendInputEvent({ type: 'mouseMove', ...box });
  win.webContents.sendInputEvent({ type: 'mouseDown', ...box, button: 'left', clickCount: 1 });
  await sleep(150);
  win.webContents.sendInputEvent({ type: 'mouseUp', ...box, button: 'left', clickCount: 1 });
}
// The user's own mouse can cross the window during a test drag and pull the dragged item away. Its moves have no button
// down, and a test drag holds the left one, so the page drops them until the release. Call it before each drag.
const guardDrag = win => win.webContents.executeJavaScript(`(() => {
  if (window.__dragGuard) return;
  window.__dragGuard = true;
  let down = false;
  addEventListener('pointerdown', () => { down = true; }, true);
  for (const type of ['pointerup', 'pointercancel']) addEventListener(type, () => { down = false; }, true);
  addEventListener('pointermove', e => { if (down && !(e.buttons & 1)) e.stopImmediatePropagation(); }, true);
})()`);
// A real key press. Enter needs its character event, as on a keyboard, to press a button.
async function key(win, keyCode, modifiers = []) {
  win.webContents.sendInputEvent({ type: 'keyDown', keyCode, modifiers });
  if (keyCode === 'Enter') win.webContents.sendInputEvent({ type: 'char', keyCode: '\r', modifiers });
  win.webContents.sendInputEvent({ type: 'keyUp', keyCode, modifiers });
  await sleep(60);
}
// The window without a mouse: focus stays inside Settings and dialogs, menus and pickers take the arrow keys, and
// each of them gives the focus back to the control that opened it.
async function keyboard(win) {
  const page = script => win.webContents.executeJavaScript(script);
  const on = selector => `!!document.activeElement?.matches(${JSON.stringify(selector)})`;
  win.focus(); win.webContents.focus();
  await page(`document.querySelector('.sidebar-foot .foot-btn:last-child').focus()`);
  await key(win, 'Enter');
  await until(win, on('.settings-nav [aria-current="page"]'), 'Settings opens with the focus on its current page');
  await page(`document.querySelector('.settings-nav button').focus()`);
  await key(win, 'Tab', ['shift']);
  await until(win, `document.activeElement.closest('.settings') && !document.activeElement.closest('.settings-nav')`, 'Shift+Tab goes from the first control of Settings to the last');
  await key(win, 'Tab');
  await until(win, on('.settings-nav button:first-child'), 'Tab goes from the last control of Settings to the first');
  await clickText(win, '.settings-nav button', 'Connectors');
  await until(win, `!!document.querySelector('[aria-label="Remove Notes"]')`, 'each connector button names its connector');
  await page(`document.querySelector('[aria-label="Remove Notes"]').focus()`);
  await key(win, 'Enter');
  await until(win, `!!document.querySelector('.dialog')?.contains(document.activeElement)`, 'a dialog takes the focus');
  for (let i = 0; i < 3; i++) await key(win, 'Tab');
  if (!await page(`document.querySelector('.dialog').contains(document.activeElement)`)) throw new Error('Tab leaves an open dialog');
  await key(win, 'Escape');
  await until(win, `!document.querySelector('.dialog') && !!document.querySelector('.settings') && ${on('[aria-label="Remove Notes"]')}`, 'Escape closes only the dialog and gives the focus back');
  await key(win, 'Escape');
  await until(win, `!document.querySelector('.settings') && ${on('.sidebar-foot .foot-btn:last-child')}`, 'Escape closes Settings and gives the focus back');
  await page(`document.querySelector('.ws-list .thread-title').focus()`);
  await key(win, 'Enter');
  await until(win, `!!document.querySelector('.ws-list .thread-title')?.matches('[aria-current="true"]') && !!document.querySelector('.composer textarea')`, 'Enter on a conversation opens it');
  await page(`document.querySelector('.ws-list .thread-title').focus()`);
  await key(win, 'Tab');
  await until(win, on('.thread-more'), 'Tab reaches the options of the conversation');
  await key(win, 'Enter');
  await until(win, on('.menu .menu-item:first-child'), 'the menu opens with the focus on its first item');
  await key(win, 'Down');
  await until(win, on('.menu .menu-item:nth-child(2)'), 'the down arrow moves to the next item');
  await key(win, 'End');
  await until(win, on('.menu .menu-item.danger'), 'End moves to the last item');
  await key(win, 'Escape');
  await until(win, `!document.querySelector('.menu') && ${on('.thread-more')}`, 'Escape closes the menu and gives the focus back');
  await page(`document.querySelector('[data-picker="Access mode"]').focus()`);
  await key(win, 'Enter');
  await until(win, on('.option-item[aria-selected="true"]'), 'a picker opens with the focus on the chosen option');
  await key(win, 'Escape');
  await until(win, `!document.querySelector('.picker-pop') && ${on('[data-picker="Access mode"]')}`, 'Escape closes the picker and gives the focus back');
  win.webContents.send('menu', 'previous-area');
  await until(win, `!!document.activeElement.closest('.sidebar')`, 'Previous Area goes to the sidebar');
  win.webContents.send('menu', 'next-area');
  await until(win, on('.composer textarea'), 'Next Area goes to the message box');
  if (!await page(`(document.querySelector('.announcer')?.textContent || '').length > 0`)) throw new Error('nothing was announced for VoiceOver');
}
async function shot(win, name, viewport) {
  if (!process.env.SMOKE_SHOTS) return;
  fs.mkdirSync(process.env.SMOKE_SHOTS, { recursive: true });
  for (const theme of ['light', 'dark']) {
    nativeTheme.themeSource = theme;
    await sleep(500); // theme-dependent drawings (Mermaid) redraw after a short delay
    let bytes;
    if (viewport) {
      const { data } = await win.webContents.debugger.sendCommand('Page.captureScreenshot', { format: 'png', captureBeyondViewport: true, clip: { x: 0, y: 0, ...viewport, scale: 1 } });
      bytes = Buffer.from(data, 'base64');
    } else {
      bytes = (await win.webContents.capturePage()).toPNG();
    }
    fs.writeFileSync(path.join(process.env.SMOKE_SHOTS, `${name}-${theme}.png`), bytes);
  }
  nativeTheme.themeSource = 'system';
}

// Horizontal client edges of the clipping ancestors, including the settled message's paint containment.
function horizontalClip(element) {
  let left = 0, right = innerWidth;
  for (let ancestor = element.parentElement; ancestor; ancestor = ancestor.parentElement) {
    const style = getComputedStyle(ancestor);
    if (style.overflowX === 'visible' && style.contentVisibility === 'visible' && !/\b(paint|strict|content)\b/.test(style.contain)) continue;
    const edge = ancestor.getBoundingClientRect().left + ancestor.clientLeft;
    left = Math.max(left, edge);
    right = Math.min(right, edge + ancestor.clientWidth);
  }
  return { left, right };
}

function checkListMarkers(reply, clip) {
  const lists = [...reply.querySelectorAll('.prose > ol')];
  const ends = lists.map(list => list.start + list.children.length - 1);
  if (ends.join() !== '3,12,100,1000') return `unexpected list endings ${ends}`;
  if (reply.matches('.live') || getComputedStyle(reply).contentVisibility !== 'auto') return 'expected a settled, paint-contained reply';
  const probe = document.body.appendChild(document.createElement('span'));
  probe.style.cssText = 'position: fixed; visibility: hidden; white-space: pre';
  try {
    for (const [index, list] of lists.entries()) {
      for (const [offset, item] of [...list.children].entries()) {
        const marker = `${list.start + offset}.`;
        const style = getComputedStyle(item, '::marker');
        for (const property of ['fontFamily', 'fontSize', 'fontWeight', 'fontStyle', 'fontVariantNumeric']) probe.style[property] = style[property];
        probe.textContent = marker + ' ';
        const required = probe.getBoundingClientRect().width;
        const itemStyle = getComputedStyle(item);
        const available = item.getBoundingClientRect().left + parseFloat(itemStyle.paddingLeft) + parseFloat(itemStyle.borderLeftWidth) - clip(item).left;
        if (itemStyle.display !== 'list-item' || itemStyle.listStylePosition !== 'outside' || itemStyle.listStyleType !== 'decimal' || required > available + .1) {
          return `ordered marker ${marker} in list ending ${ends[index]} needs ${required.toFixed(2)}px with ${available.toFixed(2)}px available`;
        }
      }
    }
    if (!document.querySelector('.app.focus')) {
      const style = getComputedStyle(lists[0]);
      if (Math.abs(parseFloat(style.paddingLeft) - 1.4 * parseFloat(style.fontSize)) > 1) return 'one-digit normal indent moved by more than 1px';
    }
    const bullets = [...reply.querySelectorAll('ul > li')];
    if (bullets.length !== 3 || !reply.querySelector('ol ul li') || !reply.querySelector('ul input:checked')) return 'expected a nested bullet and a checked task';
    for (const item of bullets) {
      const style = getComputedStyle(item.parentElement);
      const indent = 1.4 * parseFloat(style.fontSize);
      if (Math.abs(parseFloat(style.paddingLeft) - indent) > .1 || item.getBoundingClientRect().left - clip(item).left < indent - .1) return 'bullet gutter changed or is clipped';
    }
  } finally {
    probe.remove();
  }
}

function checkFocusContent(reply, clip) {
  const wrapped = [document.querySelector('[data-message-id="list-user"] .user-bubble'), ...['h2', 'blockquote', '.thinking-body'].map(selector => reply.querySelector(selector))];
  for (const element of wrapped) {
    if (!element) return 'missing wrapped content in the clipping fixture';
    element.scrollIntoView({ block: 'nearest' });
    const range = document.createRange();
    range.selectNodeContents(element);
    const { left, right } = clip(element);
    const rects = [...range.getClientRects()];
    if (!rects.length) return 'missing text geometry in the clipping fixture';
    const outside = rects.find(rect => rect.left < left - 1 || rect.right > right + 1);
    if (outside) return `${element.className || element.tagName} text spans ${outside.left.toFixed(1)}–${outside.right.toFixed(1)}px, clip is ${left.toFixed(1)}–${right.toFixed(1)}px`;
  }
  for (const [selector, head, tail] of [['table', 'th:first-child', 'td:last-child'], ['pre', 'code', 'code']]) {
    const scroll = reply.querySelector(selector);
    scroll.scrollIntoView({ block: 'nearest' });
    const first = scroll.querySelector(head);
    const last = scroll.querySelector(tail);
    const range = document.createRange();
    const { left, right } = clip(last);
    range.selectNodeContents(first);
    const start = range.getBoundingClientRect().left;
    range.selectNodeContents(last);
    scroll.scrollLeft = scroll.scrollWidth;
    const end = range.getBoundingClientRect().right;
    scroll.scrollLeft = 0;
    if (getComputedStyle(scroll).overflowX !== 'auto' || start < left - 1 || start > right || end < left || end > right + 1) return `an edge of ${selector} is clipped`;
  }
}

async function reviewListMarkers(win) {
  const reply = '[data-message-id="list-reply"]';
  const send = (method, params) => win.webContents.debugger.sendCommand(method, params);
  const page = code => win.webContents.executeJavaScript(code);
  await clickText(win, '.thread-row', 'List marker fixture');
  await until(win, `!!document.querySelector('${reply} ol')`, 'saved list fixture renders');
  await click(win, '.top-actions [title="Focus mode (⇧⌘F)"]');
  await until(win, `!!document.querySelector('.app.focus ${reply}')`, 'list fixture in focus mode');
  try {
    for (const mode of ['focus', 'normal']) {
      for (const width of [1200, 620]) {
        const height = 850;
        await send('Emulation.setDeviceMetricsOverride', { width, height, deviceScaleFactor: 1, mobile: false });
        await until(win, `innerWidth === ${width} && innerHeight === ${height}`, 'list review viewport');
        await page(`document.querySelector('${reply} ol').scrollIntoView({ block: 'start' })`);
        const markerFailure = await page(`(${checkListMarkers})(document.querySelector('${reply}'), ${horizontalClip})`);
        if (markerFailure) throw new Error(`${mode} at ${width}px: ${markerFailure}`);
        if (mode === 'focus') {
          const thinking = `${reply} .thinking .disclosure`;
          if (!await page(`document.querySelector('${thinking}').getAttribute('aria-expanded') === 'true'`)) await click(win, thinking);
          await until(win, `!!document.querySelector('${reply} .thinking-body')`, 'fixture thinking is expanded');
          const contentFailure = await page(`(${checkFocusContent})(document.querySelector('${reply}'), ${horizontalClip})`);
          if (contentFailure) throw new Error(`${mode} at ${width}px: ${contentFailure}`);
          if (process.env.SMOKE_SHOTS) {
            await page(`document.querySelector('${reply}').closest('.scroller').scrollTop = 0`);
            await until(win, `(() => {
              const message = document.querySelector('${reply}');
              const bounds = message.closest('.scroller').getBoundingClientRect();
              const lists = message.querySelectorAll('ol');
              return lists[0].getBoundingClientRect().top >= bounds.top && lists[3].getBoundingClientRect().bottom <= bounds.bottom;
            })()`, 'all ordered lists fit in the focus screenshot');
            await shot(win, `focus-lists-${width}`, { width, height });
          }
        }
      }
      if (mode === 'focus') {
        await page(`document.body.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }))`);
        await until(win, `!document.querySelector('.app.focus') && !!document.querySelector('.sidebar')`, 'list fixture returns to normal mode');
      }
    }
  } finally {
    await send('Emulation.clearDeviceMetricsOverride');
  }
  await page(`window.orin.invoke('thread:delete', 'list-fixture')`);
  process.stdout.write('List marker smoke passed: settled lists and focus content at 1200px and 620px.\n');
}

// Exercise exact CSS viewport sizes even on a smaller laptop display.
async function reviewArtifacts(win) {
  if (!process.env.SMOKE_SHOTS) return;
  const client = win.webContents.debugger;
  const send = (method, params) => client.sendCommand(method, params);
  const original = nativeTheme.themeSource;
  const wide = await win.webContents.executeJavaScript('innerWidth');
  try {
    for (const [width, height] of [[1440, 900], [860, 560]]) {
      await send('Emulation.setDeviceMetricsOverride', { width, height, deviceScaleFactor: 1, mobile: false });
      await until(win, 'innerWidth === ' + width + ' && innerHeight === ' + height, 'review viewport');
      for (const sidebar of [true, false]) {
        for (const panel of [false, true]) {
          if (panel) await click(win, '.artifact-pill');
          await until(win, '!!document.querySelector(".artifact-panel") === ' + panel + ' && !!document.querySelector(".sidebar") === ' + sidebar, 'review panel state');
          for (const theme of ['dark', 'light']) {
            nativeTheme.themeSource = theme;
            await sleep(450);
            const name = ['review', width, sidebar ? 'sidebar' : 'wide', panel ? 'artifacts' : 'chat', theme].join('-');
            const { data } = await send('Page.captureScreenshot', { format: 'png', captureBeyondViewport: true, clip: { x: 0, y: 0, width, height, scale: 1 } });
            const bytes = Buffer.from(data, 'base64');
            if (bytes.readUInt32BE(16) !== width || bytes.readUInt32BE(20) !== height) throw Error('Incorrect capture size for ' + name);
            fs.writeFileSync(path.join(process.env.SMOKE_SHOTS, name + '.png'), bytes);
          }
          if (panel) await click(win, '[aria-label="Close artifacts"]');
        }
        win.webContents.send('menu', 'sidebar');
        await until(win, '!!document.querySelector(".sidebar") !== ' + sidebar, 'toggle sidebar');
      }
    }
  } finally {
    nativeTheme.themeSource = original;
    await send('Emulation.clearDeviceMetricsOverride');
  }
  await until(win, 'innerWidth === ' + wide, 'the window has its own width again');
}

async function reviewAgentsLayout(win) {
  const send = (method, params) => win.webContents.debugger.sendCommand(method, params);
  const originalWidth = await win.webContents.executeJavaScript('innerWidth');
  const fits = `[document.documentElement, ...document.querySelectorAll('.sidebar, .agents-page, .ag-head, .ag-main, .ag-body, .ag-nav, .agent-form')].every(e => e.scrollWidth <= e.clientWidth + 1)`;
  const aligned = `(() => {
    const edges = selector => {
      const node = document.querySelector(selector), rect = node.getBoundingClientRect(), style = getComputedStyle(node);
      return [rect.left + parseFloat(style.paddingLeft), rect.right - parseFloat(style.paddingRight)];
    };
    const body = edges('.ag-body');
    return edges('.ag-header-inner').every((edge, i) => Math.abs(edge - body[i]) <= 1);
  })()`;
  try {
    for (const [width, height] of [[1440, 900], [620, 640]]) {
      await send('Emulation.setDeviceMetricsOverride', { width, height, deviceScaleFactor: 1, mobile: false });
      await until(win, `innerWidth === ${width} && ${fits} && ${aligned}`, `Agents fits and aligns at ${width}px with the sidebar open`);
      await shot(win, width === 620 ? 'agents-narrow' : 'agents-profile', { width, height });
      win.webContents.send('menu', 'sidebar');
      await until(win, `!document.querySelector('.sidebar') && !!document.querySelector('[data-picker="Agent view"]') && ${fits} && ${aligned}`, `Agents fits and aligns at ${width}px with the sidebar collapsed`);
      await until(win, `document.querySelector('[data-picker="Agent view"]')?.getAttribute('aria-label')?.includes('Smoke engineer') && document.querySelector('.ag-head h1')?.getBoundingClientRect().width > 40 && document.querySelectorAll('.agents-page .primary').length === 1`, 'the collapsed profile shows its title and one primary action');
      if (width === 1440) await shot(win, 'agents-collapsed', { width, height });
      await choose(win, '[data-picker="Agent view"]', 'Smoke reviewer');
      await until(win, `document.querySelector('.ag-head h1')?.textContent === 'Smoke reviewer'`, 'the collapsed picker reaches a nested report');
      await choose(win, '[data-picker="Agent view"]', 'Smoke engineer');
      await click(win, '.agents-page [title="Show sidebar"]');
      await until(win, `document.querySelector('.ag-entry[aria-current] strong')?.textContent === 'Smoke engineer'`, 'reopening the sidebar preserves selection');
    }
  } finally {
    await send('Emulation.clearDeviceMetricsOverride');
  }
  await until(win, `innerWidth === ${originalWidth}`, 'the Agents viewport returns to the window size');
}

const errors = [];
app.whenReady().then(async () => {
  try {
    await hfReady;
    await sleep(300);
    const win = BrowserWindow.getAllWindows()[0];
    // A page call that never answers (a disposed frame) fails the step instead of hanging the whole run.
    const exec = win.webContents.executeJavaScript.bind(win.webContents);
    win.webContents.executeJavaScript = (code, ...rest) => { let timer; return Promise.race([exec(code, ...rest), new Promise((_, reject) => { timer = setTimeout(() => reject(new Error(`A page call did not answer in time: ${String(code).slice(0, 100)}`)), 30000 * slow()); })]).finally(() => clearTimeout(timer)); };
    if (win.webContents.isLoading()) await new Promise(r => win.webContents.once('did-finish-load', r));
    // The page keeps its focus when another app comes to the front. Without this, a click elsewhere on the Mac closes
    // the menu that a step looks at.
    win.webContents.debugger.attach();
    await win.webContents.debugger.sendCommand('Emulation.setFocusEmulationEnabled', { enabled: true });
    win.webContents.on('console-message', (_e, level, message) => { if (level >= 3) errors.push(`${message} (after the step: ${step})`); });
    await until(win, `!!document.querySelector('.sidebar .ws-name')`, 'sidebar renders');
    ipcMain.handle = originalHandle;
    const missing = require('../test/fixtures/free-v0.9.0.json').channels.filter(name => !registered.has(name));
    if (missing.length) throw new Error('Missing Free handlers: ' + missing.join(', '));
    const access = await exec("window.orin.invoke('state').then(state => state.access)");
    if (access.edition !== 'community' || access.plan !== 'free' || access.settingsPages.length) throw new Error('Expected standalone Free startup.');
    await until(win, `document.querySelector('.home p')?.textContent === 'One window for every model you use' && document.querySelector('.home h1')?.textContent === 'Orchestaff' && !!document.querySelector('.home .empty-mark') && !!document.querySelector('.home .btn.primary')`, 'home shows the mark, the name, the one line, and the button');
    await shot(win, '1-home');
    // The home page is plain. The side panel holds no second way to Skills, Terminal, or Agents; the top right has the tools.
    await until(win, `getComputedStyle(document.querySelector('.home').closest('.thread')).backgroundImage === 'none' && getComputedStyle(document.querySelector('.sidebar')).backgroundImage === 'none'`, 'the home page and the side panel are plain');
    await until(win, `[...document.querySelectorAll('.sidebar-foot .foot-btn')].map(b => b.textContent.trim()).join() === 'Settings' && !!document.querySelector('.top-actions [title="Skills"]') && !!document.querySelector('.top-actions [title="Terminal (tmux)"]')`, 'Skills and Terminal are only at the top right, and the side panel ends with Settings only');
    await until(win, `[...document.querySelectorAll('.side-action')].map(b => b.textContent.trim()).join() === 'New Workspace' && document.querySelectorAll('.ws-actions [title="New conversation here"]').length === document.querySelectorAll('.ws[data-ws]').length`, 'in Code, each workspace has its own new conversation button, and there is no second one');
    // The Model Library has no side panel button: Settings → Models opens it.
    await clickText(win, '.sidebar-foot .foot-btn', 'Settings');
    await clickText(win, '.settings .btn', 'Find models in the Model Library');
    // The Market opens on open models from Hugging Face: sort, publisher, size, and fit filters.
    await until(win, `document.querySelector('.market-tabs button.on')?.textContent === 'Open models' && document.querySelectorAll('.finder-name').length === 2 && document.querySelector('.finder-name').textContent === 'acme/tiny-GGUF'`, 'Market opens on open models, trending first');
    const pick = (label, text) => choose(win, `.market-filters [data-picker="${label}"]`, text);
    await pick('Sort', 'Most downloaded');
    await until(win, `document.querySelector('.finder-name')?.textContent === 'bigco/huge-GGUF'`, 'Most downloaded sorts the open models');
    await pick('Size', 'Up to 4B');
    await until(win, `document.querySelectorAll('.finder-name').length === 1 && document.querySelector('.finder-name').textContent === 'acme/tiny-GGUF' && document.querySelector('.finder-sub').textContent.includes('500M parameters')`, 'the size filter keeps the small model');
    await pick('Size', 'Any size');
    await click(win, '.market-filters [aria-label="Fits this Mac"]');
    await until(win, `[...document.querySelectorAll('.finder-name')].every(n => n.textContent !== 'bigco/huge-GGUF') && document.querySelector('.market-count').textContent.includes('hidden')`, 'the fit filter hides the 400B model');
    await click(win, '.market-filters [aria-label="Fits this Mac"]');
    await shot(win, '1b-market-open');
    await clickText(win, '.market-tabs button', 'API models');
    await until(win, `document.querySelectorAll('.market-row').length === 2 && document.querySelector('.market-count')?.textContent.includes('2 models')`, 'Market lists both catalogs');
    await pick('Weights', 'Open weights');
    await until(win, `document.querySelectorAll('.market-row').length === 1 && document.querySelector('.market-row')?.textContent.includes('Open Test')`, 'Market filters open weights');
    await pick('Weights', 'Open and closed');
    await until(win, `document.querySelectorAll('.market-row').length === 2`, 'Market restores both weight groups');
    await clickText(win, '.market-row .btn', 'Use in a new conversation');
    await until(win, `document.querySelector('.chip[title="Choose a model"] .chip-label')?.textContent.includes('Opus')`, 'Market starts a conversation with the chosen model');
    await until(win, `/near the usage limit/.test(document.querySelector('.toast')?.textContent || '')`, 'a toast warns once near the cap');
    await reviewListMarkers(win);
    await clickText(win, '.thread-row', 'Parse the release notes');
    await until(win, `document.querySelectorAll('.msg').length === 2 && !!document.querySelector('.prose table')`, 'messages render');
    await until(win, `!!document.querySelector('.top-actions [title="Terminal (tmux)"]') && !['Rename', 'Delete conversation', 'Show folder in Finder'].some(t => document.querySelector(\`.top-actions [title="\${t}"]\`))`, 'the thread header has no rename, delete, or Finder buttons');
    await until(win, `document.querySelector('.composer-row .usage-ring')?.getAttribute('aria-label')?.startsWith('Claude Pro. Session (5 hours): 80% used, 20% left. Week: 86% used')`, 'the usage ring names the plan and its windows');
    await until(win, `(() => { const fill = document.querySelector('.usage-fill'); return fill?.getAttribute('pathLength') === '100' && fill.getAttribute('stroke-dasharray') === '80 20' && getComputedStyle(fill).strokeLinecap === 'butt'; })()`, '80 percent usage fills exactly 80 percent of the circumference');
    await until(win, `(() => { const card = document.querySelector('.usage-card')?.textContent || ''; return card.includes('Claude Pro') && card.includes('Week86% used') && card.includes('14% left') && card.includes('Context: 45.2k of 1M tokens (5%)'); })()`, 'usage card shows windows, what is left, and the context');
    await until(win, `document.querySelector('.composer-row .usage-ring').classList.contains('high') && document.querySelector('.limit-warn')?.textContent === 'Week: 14% left'`, 'a window near its cap warns');
    await win.webContents.executeJavaScript(`document.querySelector('.usage-card').style.display = 'flex'`);
    await shot(win, '1a-usage');
    await click(win, '.composer-row [data-picker="Access mode"]');
    await until(win, `(() => { const pop = document.querySelector('.option-pop'); if (!pop) return false; const probe = document.body.appendChild(Object.assign(document.createElement('div'), { style: \`background: var(--\${matchMedia('(prefers-reduced-transparency: reduce)').matches ? 'raised' : 'glass-bottom'})\` })); const raised = getComputedStyle(probe).backgroundColor; probe.remove(); const r = pop.getBoundingClientRect(), s = pop.querySelector('.pick-scroll'); window.__pick = { n: pop.querySelectorAll('.option-item').length, sh: s.scrollHeight, ch: s.clientHeight, top: r.top, bg: getComputedStyle(pop).backgroundColor, raised }; return window.__pick.n >= 4 && s.scrollHeight <= s.clientHeight + 1 && r.top >= 0 && window.__pick.bg === raised; })()`, 'access picker is themed and shows every mode without scrolling');
    await shot(win, '1a-access');
    await win.webContents.executeJavaScript(`document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape' }))`);
    await click(win, '.composer-row [data-picker="Effort"]');
    await until(win, `[...document.querySelectorAll('.option-pop .option-item')].some(b => b.textContent === 'High' && b.classList.contains('selected'))`, 'effort picker marks the current effort');
    await win.webContents.executeJavaScript(`document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape' }))`);
    await win.webContents.executeJavaScript(`document.querySelector('.usage-card').style.display = ''`);
    await until(win, `!!document.querySelector('.composer-wrap > .suggestions .suggestion')`, 'suggestions show as chips above the message box');
    await until(win, `(() => { const row = document.querySelector('.suggestions'); const chips = [...row.children]; return chips.length <= 3 && chips.every(c => c.getBoundingClientRect().top === chips[0].getBoundingClientRect().top); })()`, 'suggestions stay on one line and never exceed three');
    await win.webContents.executeJavaScript(`document.querySelector('.suggestions').style.width = '240px'`);
    await until(win, `(() => { const row = document.querySelector('.suggestions'); const chips = [...row.children], visible = chips.filter(c => getComputedStyle(c).visibility === 'visible'); return visible.length >= 1 && visible.length < chips.length && visible.every(c => c.getBoundingClientRect().right <= row.getBoundingClientRect().right + 1 && !c.inert) && chips.filter(c => !visible.includes(c)).every(c => c.inert && c.getAttribute('aria-hidden') === 'true'); })()`, 'narrow panes hide overflowing suggestion chips', 10000);
    await win.webContents.executeJavaScript(`document.querySelector('.suggestions').style.width = ''`);
    await until(win, `[...document.querySelectorAll('.suggestion')].every(c => getComputedStyle(c).visibility === 'visible' && !c.inert)`, 'suggestions return when the pane widens');
    await clickText(win, '.suggestion', 'Show the migration steps');
    await until(win, `document.querySelector('.composer textarea, textarea').value === 'Show the migration steps'`, 'a suggestion fills the composer');
    await win.webContents.executeJavaScript(`(() => { const t = document.querySelector('.composer textarea, textarea'); Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value').set.call(t, ''); t.dispatchEvent(new Event('input', { bubbles: true })); })()`);
    // A long prompt grows the composer; clearing it (as a send does) puts it back to one row.
    const setComposer = value => win.webContents.executeJavaScript(`(() => { const t = document.querySelector('.composer textarea'); Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value').set.call(t, ${JSON.stringify(value)}); t.dispatchEvent(new Event('input', { bubbles: true })); t.dispatchEvent(new KeyboardEvent('keyup', { bubbles: true })); return t.getBoundingClientRect().height; })()`); // the key-up lets React see the new caret, as after typing
    const oneRow = await setComposer('');
    if (!(await setComposer('A long prompt line\n'.repeat(8)) > oneRow + 60)) throw new Error('a long prompt does not grow the composer');
    if (await setComposer('') !== oneRow) throw new Error('the composer stays tall after it is cleared');
    // Ghost text: the first suggestion shows in the empty box, and Tab takes it.
    const composerKey = name => win.webContents.executeJavaScript(`document.querySelector('.composer textarea').dispatchEvent(new KeyboardEvent('keydown', { key: ${JSON.stringify(name)}, bubbles: true, cancelable: true }))`);
    await until(win, `document.querySelector('.composer textarea').placeholder === 'Show the migration steps' && !!document.querySelector('.ghost-key')`, 'the first suggestion shows as ghost text');
    await composerKey('Tab');
    await until(win, `document.querySelector('.composer textarea').value === 'Show the migration steps' && !document.querySelector('.ghost-key')`, 'Tab takes the ghost text');
    // Inline completion: typed text that starts a suggestion shows the rest in gray, and → takes it.
    await setComposer('show the');
    await until(win, `document.querySelector('.ghost-rest')?.textContent === ' migration steps' && !document.querySelector('.composer-wrap > .suggestions')`, 'typing shows the rest of a matching suggestion');
    await shot(win, '1a-complete');
    await composerKey('ArrowRight');
    await until(win, `document.querySelector('.composer textarea').value === 'show the migration steps' && !document.querySelector('.ghost-rest')`, '→ takes the inline completion');
    await setComposer('');
    // The / menu lists Orchestaff's commands; Enter on /model opens the model picker.
    await setComposer('/cl');
    await until(win, `document.querySelector('.cmd-menu .cmd-item.active .cmd-name')?.textContent === '/clear'`, 'the / menu filters the commands');
    await shot(win, '1b-slash');
    await composerKey('Escape');
    await until(win, `!document.querySelector('.cmd-menu')`, 'Escape closes the / menu');
    await setComposer('/cle');
    if (await win.webContents.executeJavaScript(`!!document.querySelector('.cmd-menu')`)) throw new Error('a closed / menu opens again for the same word');
    await setComposer('');
    await setComposer('/mod');
    await composerKey('Enter');
    await until(win, `!!document.querySelector('.picker-pop .pick-search') && document.querySelector('.composer textarea').value === ''`, '/model opens the model picker');
    await win.webContents.executeJavaScript(`document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape' }))`);
    // The @ menu searches the workspace files; Enter puts the path in the text.
    await setComposer('See @CHANGE');
    await until(win, `[...document.querySelectorAll('.cmd-menu .cmd-name')].some(n => n.textContent === 'CHANGELOG.md')`, 'the @ menu finds workspace files');
    await shot(win, '1c-mention');
    await composerKey('Enter');
    await until(win, `document.querySelector('.composer textarea').value === 'See @CHANGELOG.md ' && !document.querySelector('.cmd-menu')`, 'a picked file goes into the text');
    await setComposer('');
    // The @ menu lists the models that can take a part of the work, before the files.
    await setComposer('Ask @opus');
    await until(win, `document.querySelector('.cmd-menu .cmd-call .cmd-source')?.textContent === 'Model'`, 'the @ menu lists models');
    await shot(win, '1c-mention-agents');
    await composerKey('Enter');
    await until(win, `/^Ask @claude-opus[\\w-]* $/.test(document.querySelector('.composer textarea').value) && !document.querySelector('.cmd-menu') && !!document.querySelector('.composer .mention-chip') && !!document.querySelector('.composer .mention-chip .mention-logo .logo')`, 'a picked model renders as an inline chip with its logo');
    await shot(win, '1c-mention-chip');
    await until(win, `(() => {
      const t = document.querySelector('.composer textarea');
      const chip = document.querySelector('.composer .mention-chip');
      if (!t || !chip || chip.textContent !== '@' + chip.dataset.mention) return false;
      const cs = getComputedStyle(t);
      const probe = document.body.appendChild(document.createElement('span'));
      probe.style.cssText = 'position:fixed;visibility:hidden;white-space:pre;font:' + cs.font + ';letter-spacing:' + cs.letterSpacing;
      probe.textContent = chip.textContent;
      const diff = Math.abs(chip.getBoundingClientRect().width - probe.getBoundingClientRect().width);
      probe.remove();
      return diff <= 0.5;
    })()`, 'mention chip keeps the width of the raw @ref text');
    // Backspace after the trailing space removes only the space; Backspace right after the chip deletes the mention, and Undo restores it.
    const pickedRef = await win.webContents.executeJavaScript(`document.querySelector('.composer .mention-chip').dataset.mention`);
    await win.webContents.executeJavaScript(`(() => { const t = document.querySelector('.composer textarea'); t.focus(); t.setSelectionRange(t.value.length, t.value.length); })()`);
    await key(win, 'Backspace');
    await until(win, `document.querySelector('.composer textarea').value === ${JSON.stringify('Ask @')} + ${JSON.stringify(pickedRef)}`, 'Backspace after trailing space deletes only the space');
    await win.webContents.insertText(' ');
    await until(win, `document.querySelector('.composer textarea').value === ${JSON.stringify('Ask @')} + ${JSON.stringify(pickedRef)} + ' ' && !!document.querySelector('.composer .mention-chip')`, 're-adding the space restores the chip');
    await key(win, 'Left');
    await key(win, 'Backspace');
    await until(win, `document.querySelector('.composer textarea').value === 'Ask  ' && !document.querySelector('.composer .mention-chip')`, 'Backspace right after a chip removes the full mention');
    win.webContents.undo();
    await until(win, `document.querySelector('.composer textarea').value === ${JSON.stringify('Ask @')} + ${JSON.stringify(pickedRef)} + ' ' && !!document.querySelector('.composer .mention-chip')`, 'native undo restores the removed mention');
    // A chip that wraps across two lines keeps mirror and textarea scrollHeight equal.
    await win.webContents.executeJavaScript(`document.querySelector('.composer').style.width = '160px'`);
    await until(win, `(() => {
      const t = document.querySelector('.composer textarea');
      const m = document.querySelector('.composer .ghost-mirror');
      const chip = document.querySelector('.composer .mention-chip');
      return !!chip && chip.getClientRects().length >= 2 && t.clientWidth === m.clientWidth && Math.abs(t.scrollHeight - m.scrollHeight) <= 1;
    })()`, 'wrapping mention chip keeps mirror and textarea scrollHeight equal');
    await win.webContents.executeJavaScript(`document.querySelector('.composer').style.width = ''`);
    // Long wrapping text above the 260px cap keeps equal clientWidth and scrollHeight between textarea and mirror.
    await setComposer('Ask @' + pickedRef + ' ' + 'wrapping mention layout '.repeat(45));
    await until(win, `(() => {
      const t = document.querySelector('.composer textarea');
      const m = document.querySelector('.composer .ghost-mirror');
      if (!t || !m || !document.querySelector('.composer .mention-chip')) return false;
      return t.scrollHeight > 260 && t.clientHeight === 260 && t.clientWidth === m.clientWidth && Math.abs(t.scrollHeight - m.scrollHeight) <= 1;
    })()`, 'mirror matches textarea clientWidth and scrollHeight above 260px');
    await setComposer('');
    win.webContents.send('run-state', { threadId: 't1', running: true, startedAt: Date.now() - 65000 });
    // The agents that work on the last message show under the live reply.
    const lastInput = await win.webContents.executeJavaScript(`[...document.querySelectorAll('.msg.user')].at(-1).dataset.messageId`);
    const engineer = (n, name) => ({ n, name, title: 'Part ' + n, status: 'running', strength: 'mid', turn: lastInput, startedAt: Date.now() - 5000, threadId: 'smoke-engineer-' + n, engineer: { connectionId: 'claude-code', label: name + ' · Claude Code' } });
    const turnRun = tasks => win.webContents.send('planner', { id: 'smoke-turn', threadId: 't1', state: 'discarded', createdAt: 1, plan: '', used: { plannerRead: 0, top: 0 }, limits: { plannerRead: 1, top: 2, dispatches: 25 }, tasks });
    // Start with enough live text to overflow, then grow only the row of agents.
    win.webContents.send('run-update', { threadId: 't1', parts: [text('Both work now.\n\n' + longText)] });
    await until(win, `(() => {
      const view = document.querySelector('.scroller');
      return document.querySelector('.msg.live')?.textContent.includes('Line 120:') && view.scrollHeight > view.clientHeight;
    })()`, 'the live conversation overflows before the reply grows');
    // The reader is at the end, so the view follows; an earlier step scrolled up.
    await win.webContents.executeJavaScript(`(() => { const e = document.querySelector('.scroller'); e.scrollTop = e.scrollHeight; return new Promise(done => requestAnimationFrame(() => requestAnimationFrame(done))); })()`);
    const liveHeight = await win.webContents.executeJavaScript(`document.querySelector('.msg.live').offsetHeight`);
    turnRun([engineer(1, 'Builder'), engineer(2, 'Reviewer')]);
    await until(win, `document.querySelector('.msg.live .turn-agents-head')?.textContent === '2 agents working' && document.querySelectorAll('.msg.live .turn-agent').length === 2`, 'the live reply shows the agents that work on it');
    await until(win, `document.querySelector('.msg.live').offsetHeight > ${liveHeight}`, 'the live reply grows when the agents appear');
    await until(win, `(() => { const e = document.querySelector('.scroller'); return e.scrollHeight > e.clientHeight && e.scrollHeight - e.scrollTop - e.clientHeight < 3; })()`, 'the view follows a live reply that grows');
    await shot(win, '1c-turn-agents');
    turnRun([]);
    await until(win, `!document.querySelector('.turn-agents')`, 'a reply without agents has no row');
    const artifactStart = '```markdown artifact demo "Stream demo"\nHello';
    const streamDemo = source => win.webContents.send('run-update', { threadId: 't1', parts: [text(source)] });
    await win.webContents.executeJavaScript(`document.querySelector('.composer textarea').focus()`);
    streamDemo(artifactStart);
    await until(win, `document.querySelector('.artifact-panel pre')?.textContent === 'Hello' && document.activeElement.matches('.composer textarea')`, 'streaming Code retains composer focus');
    streamDemo(artifactStart + ' world\n```');
    await until(win, `document.querySelector('.artifact-panel .prose')?.textContent === 'Hello world'`, 'completed stream switches to Preview');
    await clickText(win, '.artifact-panel button', 'Code');
    streamDemo(artifactStart + ' world\n```\nMore');
    await until(win, `document.querySelector('.artifact-panel pre')?.textContent === 'Hello world'`, 'explicit Code selection persists');
    await click(win, '[aria-label="Close artifacts"]');
    streamDemo(artifactStart + ' world\n```\nMore text');
    await until(win, `!document.querySelector('.artifact-panel') && document.querySelector('.msg.live')?.textContent.includes('More text')`, 'dismissed artifacts stay closed');
    win.webContents.send('run-update', { threadId: 't1', parts: [text('Checking the docs connector.'), { type: 'tool', id: 'c', name: 'search', server: 'Notion', input: { query: 'release plan' }, status: 'pending' }] });
    win.webContents.send('approval', { id: 'p1', threadId: 't1', callId: 'c', server: 'Notion', tool: 'search', input: { query: 'release plan' } });
    win.webContents.send('question', { id: 'q1', threadId: 't1', callId: 'q', server: 'Claude Code', questions: [{ id: '0', header: 'Scope', question: 'Which releases should I cover?', multiSelect: false, options: [{ label: 'Only 2.x', description: 'The current major version.' }, { label: 'All releases', description: 'Includes 1.x.' }] }] });
    await until(win, `!!document.querySelector('.approval') && !!document.querySelector('.question') && !!document.querySelector('.send.stop')`, 'live reply, approval, and question render');
    await sleep(600); // wait past the 500ms position guard after the live card scrolls in
    if (!await win.webContents.executeJavaScript(`document.querySelector('.question .btn.primary').disabled`)) throw new Error('Send answers is enabled while an answer is missing');
    await clickText(win, '.question-option', 'All releases');
    await until(win, `!document.querySelector('.question .btn.primary').disabled`, 'an option enables Send answers');
    await win.webContents.executeJavaScript(`document.querySelector('.question').scrollIntoView({ block: 'end' })`);
    await shot(win, '1b-thread');
    // The status line counts the time and opens the background work: thinking and tool calls.
    win.webContents.send('run-update', { threadId: 't1', parts: [{ type: 'thinking', text: 'The connector may hold the plan.' }, text('Checking the docs connector.'), { type: 'tool', id: 'c', name: 'search', server: 'Notion', input: { query: 'release plan' }, status: 'pending' }] });
    await until(win, `/^1m 0[5-9]s$/.test(document.querySelector('.activity-time')?.textContent) && document.querySelector('.activity-head .working')?.textContent === 'Waiting for you'`, 'the status line shows the elapsed time');
    await click(win, '.activity-head');
    await until(win, `document.querySelector('.activity-thinking')?.textContent === 'The connector may hold the plan.' && document.querySelector('.activity-tool code')?.textContent === 'release plan'`, 'the status line opens the thinking and tool calls');
    await win.webContents.executeJavaScript(`document.querySelector('.activity').scrollIntoView({ block: 'center' })`);
    await shot(win, '1b-activity');
    win.webContents.send('run-state', { threadId: 't1', running: false });
    await until(win, `!document.querySelector('.approval')`, 'live reply clears');
    // Background tasks of the Claude Code process: a strip above the composer, a sidebar mark, and fixed settings.
    win.webContents.send('tasks', { threadId: 't1', tasks: [{ id: 'b1', type: 'local_bash', description: 'npm run dev', startedAt: Date.now() - 65000 }] });
    await until(win, `document.querySelector('.task-head')?.textContent === 'Waiting for background work · 1' && document.querySelector('.task-name')?.textContent === 'npm run dev' && /^1:0[5-9]$/.test(document.querySelector('.task-time')?.textContent) && !!document.querySelector('.thread-row .dot-wait') && document.querySelector('.composer-row button[data-picker="Access mode"]')?.disabled === true`, 'background tasks show above the composer and in the sidebar');
    await shot(win, '1b-tasks');
    win.webContents.send('tasks', { threadId: 't1', tasks: [] });
    await until(win, `!document.querySelector('.task-strip') && !document.querySelector('.dot-wait')`, 'the task strip clears');
    // A real click in the empty left margin of the messages gives them the focus.
    const focusMessages = async selector => {
      const at = await win.webContents.executeJavaScript(`(() => { const r = document.querySelector(${JSON.stringify(selector)}).getBoundingClientRect(); return { x: Math.round(r.left + 6), y: Math.round(r.top + 60) }; })()`);
      win.webContents.sendInputEvent({ type: 'mouseDown', ...at, button: 'left', clickCount: 1 });
      win.webContents.sendInputEvent({ type: 'mouseUp', ...at, button: 'left', clickCount: 1 });
      await until(win, `document.activeElement === document.querySelector(${JSON.stringify(selector)})`, 'a click on the messages gives them the focus');
    };
    // The messages scroll under the composer: the scroller reaches the bottom of the pane, and space keeps the last message clear.
    await until(win, `(() => { const t = document.querySelector('.thread'), sc = t.querySelector('.scroller'), w = t.querySelector(':scope > .composer-wrap'); return Math.abs(sc.getBoundingClientRect().bottom - t.getBoundingClientRect().bottom) < 1 && Math.abs(t.querySelector('.composer-space').offsetHeight - w.offsetHeight) < 1 && w.offsetHeight > 40; })()`, 'the scroller runs to the bottom under the composer');
    // A click on the messages, then the arrow keys. The message box keeps its own arrow keys.
    await focusMessages('.scroller');
    await key(win, 'Up');
    await until(win, `document.querySelector('.input-position')?.textContent === 'Input 1 of 1'`, 'jump to input');
    await until(win, `(() => { const targets = document.getAnimations().filter(a => !(a instanceof CSSAnimation) && !(a instanceof CSSTransition)).map(a => a.effect?.target).filter(Boolean); return targets.some(t => t.classList.contains('user-bubble')) && !targets.some(t => t.classList.contains('msg')); })()`, 'the jump flash stays on the message bubble');
    const openLibrary = async () => { await click(win, '[aria-label="Prompt library"]'); await until(win, `!!document.querySelector('.prompt-library[open] nav')`, 'the prompt library opens'); };
    const clearDraft = () => win.webContents.executeJavaScript(`(() => { const t = document.querySelector('.composer textarea'); Object.getOwnPropertyDescriptor(Object.getPrototypeOf(t), 'value').set.call(t, ''); t.dispatchEvent(new Event('input', { bubbles: true })); })()`);
    // Prompt library sits left, right after the access button, with its drawn bookshelf. Its name is only a tooltip.
    // A spacer pushes the model button to the right.
    await until(win, `(() => { const row = document.querySelector('.pane .composer-row') || document.querySelector('.composer-row'); const r = s => row.querySelector(s).getBoundingClientRect();
      const access = r('[data-picker="Access mode"]'), book = r('[aria-label="Prompt library"]'), model = r('.chip[title="Choose a model"]'), ring = r('.usage-ring');
      const button = row.querySelector('[aria-label="Prompt library"]'), middle = b => (b.top + b.bottom) / 2;
      return button.textContent === '' && button.dataset.tip === 'Prompt library' && !document.querySelector('[aria-label="Previous input"]') && !!button.querySelector('svg.bookshelf-icon') && Math.abs(middle(book) - middle(access)) < 2
        && book.left >= access.right && book.left - access.right < 8 && model.left - book.right >= 8
        && Math.abs(ring.right - row.getBoundingClientRect().right) < 1; })()`, 'Prompt library sits after access, without a label');
    // The row never wraps: at every width its items share one line inside the row, + and the ring always show, and the
    // model and access buttons keep a usable width. While a level is left, no label is cut: an item hides instead.
    // A hovered tooltip is absolutely positioned and contributes to scrollWidth.
    // Park the pointer outside the composer before measuring the chips themselves.
    win.webContents.sendInputEvent({ type: 'mouseMove', x: 120, y: 80 });
    const rowFit = await win.webContents.executeJavaScript(`(async () => {
      const row = document.querySelector('.pane .composer-row') || document.querySelector('.composer-row'), out = [];
      const frame = () => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve)));
      for (const width of [900, 760, 700, 640, 560, 520, 460, 420, 360, 320, 280, 240, 200, 170]) {
        row.style.width = width + 'px';
        await frame();
        const box = row.getBoundingClientRect(), items = [...row.children].filter(e => e.getClientRects().length).map(e => ({ e, r: e.getBoundingClientRect() }));
        const middle = r => (r.top + r.bottom) / 2, first = middle(items[0].r), size = s => row.querySelector(s)?.getBoundingClientRect().width || 0;
        const bad = items.filter(({ r }) => Math.abs(middle(r) - first) > 2 || r.left < box.left - 0.5 || r.right > box.right + 0.5).map(({ e }) => e.getAttribute('aria-label') || e.className);
        const chips = [...row.querySelectorAll('.chip')].filter(c => c.getClientRects().length && c.scrollWidth > c.clientWidth + 1).map(c => c.getAttribute('aria-label') || c.title);
        const cut = row.hasAttribute('data-c7') ? [] : [...row.querySelectorAll('.chip-label')].filter(l => l.getClientRects().length && l.scrollWidth > l.clientWidth + 1).map(l => l.textContent);
        const level = [...Array(7).keys()].filter(i => row.hasAttribute('data-c' + (i + 1))).length;
        if (bad.length || chips.length || cut.length || !size('.usage-ring') || !size('[aria-label="Add files and more"]') || size('.model-picker') < 50 || size('.picker:has(> [data-picker="Access mode"])') < 30) out.push({ width, level, bad, chips, cut, model: size('.model-picker'), access: size('.picker:has(> [data-picker="Access mode"])') });
      }
      row.style.width = '';
      await frame();
      return out;
    })()`);
    if (rowFit.length) throw new Error(`The composer row does not fit on one line: ${JSON.stringify(rowFit)}`);
    const rowWidth = width => win.webContents.executeJavaScript(`(document.querySelector('.pane .composer-row') || document.querySelector('.composer-row')).style.width = ${JSON.stringify(width)}`);
    for (const width of [760, 600, 420, 300, 200]) { await rowWidth(`${width}px`); await shot(win, `1d-composer-row-${width}`); }
    await rowWidth('');
    await openLibrary();
    await clickText(win, '.prompt-library nav button', 'Recent');
    await click(win, '.prompt-library [aria-label="Favorite"]');
    await until(win, `document.querySelector('.prompt-library [aria-label="Favorite"]')?.getAttribute('aria-pressed') === 'true'`, 'a recent prompt becomes a favorite');
    await clickText(win, '.prompt-library nav button', 'Favorites');
    await click(win, '.prompt-body');
    await until(win, `document.querySelector('.composer textarea').value.startsWith('Find every breaking')`, 'favorite inserts the recent prompt');
    await clearDraft();
    // A saved prompt with a blank asks for its value, then adds the filled text. There is no Picks tab.
    await win.webContents.executeJavaScript(`window.orin.invoke('prompts:add', 'saved', 'Trace this bug: {{bug}}. Then test.')`);
    await openLibrary();
    // Chromium sends a dialog's close event with the next frame. On a slow display that is after the library opens again.
    await win.webContents.executeJavaScript(`new Promise(done => { document.querySelector('.prompt-library[open]').dispatchEvent(new Event('close')); setTimeout(done, 100); })`);
    await until(win, `[...document.querySelectorAll('.prompt-library[open] nav button')].map(b => b.textContent).join('|') === 'Favorites|Saved|Recent|Community'`, 'an open library keeps its tabs (Favorites, Saved, Recent, Community) after a late close event');
    await clickText(win, '.prompt-library nav button', 'Saved');
    await clickText(win, '.prompt-body', 'Trace this bug');
    await until(win, `!!document.querySelector('form.dialog input') && document.querySelector('.dialog-title')?.textContent.includes('bug')`, 'a blank asks for its value');
    await win.webContents.insertText('the login loop');
    await clickText(win, '.dialog .btn', 'OK');
    await until(win, `document.querySelector('.composer textarea').value === 'Trace this bug: the login loop. Then test.'`, 'the filled prompt goes into the draft');
    await clearDraft();
    await openLibrary();
    await clickText(win, '.prompt-library nav button', 'Community');
    await win.webContents.executeJavaScript(`(() => { const t = document.querySelector('[aria-label="Prompt pack"]'); Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value').set.call(t, JSON.stringify(['Pack test', 'Pack test'])); t.dispatchEvent(new Event('input', { bubbles: true })); })()`);
    await clickText(win, '.prompt-library .btn', 'Import');
    await until(win, `!!document.querySelector('.prompt-library [aria-label="Like"]')`, 'the pack imports');
    await click(win, '.prompt-library [aria-label="Like"]');
    await until(win, `document.querySelector('.prompt-library [aria-label="Like"]')?.getAttribute('aria-pressed') === 'true'`, 'the like shows');
    await click(win, '[aria-label="Close library"]');
    await until(win, `!document.querySelector('.prompt-library.dialog')`, 'library closes');
    await openLibrary();
    await clickText(win, '.prompt-library nav button', 'Community');
    await until(win, `document.querySelectorAll('.prompt-library article:not(.market-prompt) .prompt-body').length === 1 && document.querySelector('[aria-label="Like"]')?.getAttribute('aria-pressed') === 'true' && !document.querySelector('.composer textarea').value`, 'pack import deduplicates and likes persist without changing the draft');
    // The GitHub market: reviewed prompts with their likes; a like goes through gh and counts at once.
    await until(win, `document.querySelector('.market-prompt .prompt-body')?.textContent.startsWith('Explain a stack trace') && document.querySelector('.market-prompt .like-count')?.textContent === '2'`, 'the community market lists a reviewed prompt with its likes');
    await click(win, '.market-prompt .like-count');
    await until(win, `document.querySelector('.market-prompt .like-count')?.textContent === '3' && document.querySelector('.market-prompt .like-count').getAttribute('aria-pressed') === 'true'`, 'a like on GitHub counts');
    if (!fs.readFileSync(process.env.FAKE_GH_LOG, 'utf8').includes('"repos/MoosaYousaf/orin/issues/21/reactions"')) throw new Error('the like did not go through gh');
    await shot(win, '1d-market');
    // Report: a public 👎 after a confirm; the prompt is hidden at once.
    await click(win, '.market-prompt [aria-label="Report"]');
    await until(win, `document.querySelector('.dialog-title')?.textContent === 'Report this prompt?'`, 'report asks first');
    await clickText(win, '.dialog .btn', 'Report');
    await until(win, `document.querySelector('.toast')?.textContent === 'Reported. The prompt is hidden.'`, 'a report hides the prompt');
    if (!fs.readFileSync(process.env.FAKE_GH_LOG, 'utf8').includes('"content=-1"')) throw new Error('the report did not go through gh');
    await openLibrary();
    await clickText(win, '.prompt-library nav button', 'Community');
    await until(win, `!!document.querySelector('.prompt-library .prompt-section') && !document.querySelector('.market-prompt')`, 'the reported prompt stays hidden');
    await shot(win, '1c-library');
    const library = JSON.parse(fs.readFileSync(path.join(process.env.ORIN_USER_DATA, 'orin-prompts.json'), 'utf8'));
    if (!library.community.includes('Pack test') || !library.liked.includes('Pack test') || !library.favorites.some(t => t.startsWith('Find every breaking'))) throw new Error('the prompt library is not saved in main');
    await click(win, '[aria-label="Close library"]');
    await click(win, '.msg.user [aria-label="Save as prompt"]');
    await until(win, `document.querySelector('.toast')?.textContent === 'Saved to the prompt library.'`, 'a message saves as a prompt');
    // Publish asks for a name, says the text becomes public, then opens an issue through gh.
    await openLibrary();
    await clickText(win, '.prompt-library nav button', 'Saved');
    await click(win, '.prompt-library [aria-label="Publish"]');
    await until(win, `document.querySelector('form.dialog .dialog-title')?.textContent.startsWith('Name the prompt')`, 'publish asks for a name');
    await clickText(win, '.dialog .btn', 'OK');
    await until(win, `document.querySelector('.dialog-title')?.textContent === 'Publish this prompt on GitHub?'`, 'publish says the prompt becomes public');
    await clickText(win, '.dialog .btn', 'Publish');
    await until(win, `document.querySelector('.toast')?.textContent === 'Published for review: https://github.com/MoosaYousaf/orin/issues/99'`, 'publish opens a GitHub issue');
    if (!fs.readFileSync(process.env.FAKE_GH_LOG, 'utf8').split('\n').some(l => l.includes('"issue","create"') && l.includes('orin-prompt'))) throw new Error('publish did not send the prompt body to gh');
    // ⌘F (Edit menu) finds text in the conversation; Enter moves to the next match; Esc closes the bar.
    win.webContents.send('menu', 'find-open');
    await until(win, `document.activeElement?.matches('.find-bar input')`, 'Find opens with its field focused');
    await win.webContents.insertText('orin.json');
    await until(win, `document.querySelector('.find-count')?.textContent === '1/2' && CSS.highlights.get('orin-find')?.size === 2`, 'Find counts and highlights the matches');
    win.webContents.sendInputEvent({ type: 'keyDown', keyCode: 'Enter' }); win.webContents.sendInputEvent({ type: 'keyUp', keyCode: 'Enter' });
    await until(win, `document.querySelector('.find-count')?.textContent === '2/2'`, 'Enter goes to the next match');
    await shot(win, '1b-find');
    win.webContents.sendInputEvent({ type: 'keyDown', keyCode: 'Escape' }); win.webContents.sendInputEvent({ type: 'keyUp', keyCode: 'Escape' });
    await until(win, `!document.querySelector('.find-bar') && !CSS.highlights.has('orin-find')`, 'Esc closes Find and clears the highlights');
    // Hidden content stays closed by default. Details reveals matches temporarily.
    await until(win, `!document.querySelector('.tool-body') && !document.querySelector('.thinking-body')`, 'background blocks start closed');
    win.webContents.send('menu', 'find-open');
    await until(win, `document.activeElement?.matches('.find-bar input')`, 'Find reopens for tool output');
    await win.webContents.insertText('fatal: not a git repository');
    await until(win, `document.querySelector('.find-count').textContent === 'No results' && !document.querySelector('.tool-body')`, 'closed tools stay closed');
    await click(win, '.find-bar input[type=checkbox]');
    await until(win, `document.querySelector('.tool-body')?.textContent.includes('fatal: not a git repository') && document.querySelector('.find-count')?.textContent === '1/1' && CSS.highlights.get('orin-find-current')?.size === 1`, 'Find opens closed tool output');
    win.webContents.sendInputEvent({ type: 'keyDown', keyCode: 'Escape' }); win.webContents.sendInputEvent({ type: 'keyUp', keyCode: 'Escape' });
    await until(win, `!document.querySelector('.find-bar, .tool-body')`, 'Find restores closed tools');
    win.webContents.send('menu', 'find-open');
    await until(win, `document.activeElement?.matches('.find-bar input')`, 'Find reopens for thinking');
    await click(win, '.find-bar input[type=checkbox]');
    await win.webContents.insertText('group the entries by version');
    await until(win, `document.querySelector('.thinking-body')?.textContent.includes('group the entries by version') && document.querySelector('.find-count')?.textContent === '1/1'`, 'Find opens closed thinking');
    win.webContents.sendInputEvent({ type: 'keyDown', keyCode: 'Escape' }); win.webContents.sendInputEvent({ type: 'keyUp', keyCode: 'Escape' });
    await until(win, `!document.querySelector('.find-bar, .thinking-body')`, 'Find restores closed thinking');
    await click(win, '.tool-head');
    win.webContents.send('menu', 'find-open');
    await until(win, `document.activeElement?.matches('.find-bar input')`, 'Find opens with a manually expanded tool');
    await win.webContents.insertText('Quarterly table');
    await until(win, `document.querySelector('.find-count').textContent === 'No results' && document.querySelector('.sidebar').textContent.includes('Quarterly table')`, 'Find ignores sidebar text');
    await click(win, '[aria-label="Close find"]');
    await until(win, `!document.querySelector('.find-bar') && !!document.querySelector('.tool-body')`, 'manually opened tools remain open');
    await click(win, '.tool-head');
    // Find includes words being typed in the message box.
    await win.webContents.executeJavaScript(`(() => { const t = document.querySelector('.composer textarea'); Object.getOwnPropertyDescriptor(Object.getPrototypeOf(t), 'value').set.call(t, 'Check the legacy notes'); t.dispatchEvent(new Event('input', { bubbles: true })); })()`);
    win.webContents.send('menu', 'find-open');
    await until(win, `document.activeElement?.matches('.find-bar input')`, 'Find opens again');
    await win.webContents.insertText('legacy');
    await until(win, `document.querySelector('.find-count')?.textContent === '1/3' && [...CSS.highlights.get('orin-find')].some(r => r.startContainer.parentElement.closest('.ghost-mirror'))`, 'Find matches typed text in the message box');
    await shot(win, '1b-find-typed');
    win.webContents.sendInputEvent({ type: 'keyDown', keyCode: 'Escape' }); win.webContents.sendInputEvent({ type: 'keyUp', keyCode: 'Escape' });
    await until(win, `!document.querySelector('.find-bar')`, 'Find closes');
    await win.webContents.executeJavaScript(`(() => { const t = document.querySelector('.composer textarea'); Object.getOwnPropertyDescriptor(Object.getPrototypeOf(t), 'value').set.call(t, ''); t.dispatchEvent(new Event('input', { bubbles: true })); })()`);
    // The active conversation row has only its background, no bar on its left edge.
    await until(win, `getComputedStyle(document.querySelector('.thread-row.active')).boxShadow === 'none'`, 'the active row has no left bar');
    // Engineer conversations of a planner run stay out of the sidebar list; search still finds them.
    await until(win, `document.querySelectorAll('.ws-list .thread-row').length > 0 && ![...document.querySelectorAll('.ws-list .thread-row')].some(r => r.textContent.includes('Hidden engineer'))`, 'engineer conversations stay out of the sidebar list');
    await win.webContents.executeJavaScript(`(() => { const t = document.querySelector('.side-search input'); Object.getOwnPropertyDescriptor(Object.getPrototypeOf(t), 'value').set.call(t, 'Hidden engineer'); t.dispatchEvent(new Event('input', { bubbles: true })); })()`);
    await until(win, `[...document.querySelectorAll('.ws-list .thread-row')].some(r => r.textContent.includes('Hidden engineer'))`, 'search finds an engineer conversation');
    // The sidebar search finds conversations by title and by message text, across Chat and Code.
    await win.webContents.executeJavaScript(`(() => { const t = document.querySelector('.side-search input'); Object.getOwnPropertyDescriptor(Object.getPrototypeOf(t), 'value').set.call(t, 'release notes'); t.dispatchEvent(new Event('input', { bubbles: true })); })()`);
    await until(win, `document.querySelector('.ws-list .ws-name')?.textContent === '1 result' && document.querySelector('.ws-list .thread-row .thread-title')?.textContent.startsWith('Parse the release notes')`, 'sidebar search finds a title');
    if (await win.webContents.executeJavaScript(`[...document.querySelectorAll('.ws-list .thread-row')].some(r => r.textContent.includes('Hidden engineer'))`)) throw new Error('an engineer conversation shows in the search for another title');
    await win.webContents.executeJavaScript(`(() => { const t = document.querySelector('.side-search input'); Object.getOwnPropertyDescriptor(Object.getPrototypeOf(t), 'value').set.call(t, 'Config moved'); t.dispatchEvent(new Event('input', { bubbles: true })); })()`);
    await until(win, `document.querySelector('.ws-list .ws-name')?.textContent === '1 result'`, 'sidebar search finds message text');
    await until(win, `document.querySelector('.ws-list .thread-snippet')?.textContent.includes('Config moved')`, 'sidebar search shows the matching message excerpt');
    await clickText(win, '.ws-list .thread-row', 'Parse the release notes');
    await until(win, `CSS.highlights.get('orin-sidebar-search')?.size > 0 && [...CSS.highlights.get('orin-sidebar-search')].some(r => r.startContainer.parentElement.closest('[data-message-id="m2"]'))`, 'sidebar text result opens and highlights the matching message');
    await shot(win, '1e-search');
    await win.webContents.executeJavaScript(`(() => { const t = document.querySelector('.side-search input'); Object.getOwnPropertyDescriptor(Object.getPrototypeOf(t), 'value').set.call(t, 'zzz-no-such-words'); t.dispatchEvent(new Event('input', { bubbles: true })); })()`);
    await until(win, `document.querySelector('.ws-list .ws-name')?.textContent === 'No results'`, 'sidebar search says when nothing matches');
    await win.webContents.executeJavaScript(`(() => { const t = document.querySelector('.side-search input'); Object.getOwnPropertyDescriptor(Object.getPrototypeOf(t), 'value').set.call(t, ''); t.dispatchEvent(new Event('input', { bubbles: true })); })()`);
    await until(win, `!!document.querySelector('.ws-list .thread-row[data-thread]')`, 'clearing the search shows the lists again');
    if (Menu.getApplicationMenu().getMenuItemById('sidebar-search')?.accelerator !== 'CmdOrCtrl+K') throw new Error('View menu is missing Search Conversations (⌘K)');
    win.webContents.send('menu', 'sidebar-search');
    await until(win, `document.activeElement?.matches('.side-search input')`, '⌘K focuses sidebar search');
    win.webContents.sendInputEvent({ type: 'keyDown', keyCode: 'Escape' }); win.webContents.sendInputEvent({ type: 'keyUp', keyCode: 'Escape' });
    await until(win, `document.activeElement?.matches('.composer textarea')`, 'Escape from sidebar search returns to the composer');
    await click(win, '.topbar [title="Changes"]');
    await until(win, `document.querySelector('.branch-btn')?.textContent === 'feature/parser' && document.querySelector('.pr-card .pr-title')?.textContent.includes('#12')`, 'Changes panel shows the branch and its pull request');
    await until(win, `document.querySelector('.pr-meta')?.textContent.includes('Changes requested') && document.querySelector('.pr-checks')?.dataset.tip === 'Checks: 2 passed, 1 failed, 1 pending'`, 'pull request review and checks');
    await until(win, `document.querySelector('.pr-row')?.textContent.includes('Other work') && !!document.querySelector('.git-path[title="notes.md"]')`, 'open pull requests and changed files');
    await shot(win, '1c-changes');
    await click(win, '.branch-btn');
    await until(win, `[...document.querySelectorAll('.menu-item')].some(b => b.textContent === 'New branch…') && [...document.querySelectorAll('.menu-item')].some(b => b.textContent === 'feature/parser' && b.disabled)`, 'branch menu lists branches');
    await win.webContents.executeJavaScript(`document.body.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }))`);
    await click(win, '.topbar [title="Changes"]');
    // Skills: create a library skill in this workspace, turn it off and on here, then remove it.
    const repoSkill = path.join(folder, '.agents', 'skills', 'smoke-repo');
    fs.mkdirSync(repoSkill, { recursive: true });
    fs.writeFileSync(path.join(repoSkill, 'SKILL.md'), '---\nname: smoke-repo\ndescription: Check visibility.\n---\n');
    const skillRow = `${find('.skills-panel .skills li', 'smoke-notes')}`;
    const skillFolder = path.join(process.env.ORIN_USER_DATA, 'Skills', 'library', 'smoke-notes');
    await click(win, '.topbar [title="Skills"]');
    await clickText(win, '.panel .btn', 'Manage my skills');
    await until(win, `!!document.querySelector('.skills-panel [aria-label="Add skill"]')`, 'the Skills panel shows the library');
    await win.webContents.executeJavaScript(`${find('.skills-panel .skills li', 'smoke-repo')}.querySelector('.external-skill .btn').click()`);
    await until(win, `document.querySelector('.skill-review')?.textContent.includes('independent copy')`, 'external skills open a review');
    await clickText(win, '.skill-review .btn', 'Cancel');
    await click(win, '.skills-panel [aria-label="Workspace smoke-repo on in this workspace"]');
    await until(win, `${find('.skills-panel .skills li', 'smoke-repo')}?.textContent.includes('Antigravity still loads')`, 'turning off a repository skill explains Antigravity coverage');
    await until(win, `window.orin.invoke('commands:list', 'w1').then(items => !items.some(item => item.name === 'smoke-repo'))`, 'disabled repository skills leave the command menu');
    fs.rmSync(repoSkill, { recursive: true });
    await click(win, '.skills-panel [aria-label="Add skill"]');
    await clickText(win, '.menu .menu-item', 'Create new');
    await until(win, `document.querySelector('form.dialog .dialog-title')?.textContent.startsWith('Skill name')`, 'Create asks for a name');
    await win.webContents.insertText('smoke-notes');
    await clickText(win, '.dialog .btn', 'OK');
    await until(win, `document.querySelector('form.dialog .dialog-title')?.textContent.startsWith('Description')`, 'Create asks for a description');
    await win.webContents.insertText('Write release notes from the changelog.');
    await clickText(win, '.dialog .btn', 'OK');
    await until(win, `${skillRow}?.querySelector('.badge')?.textContent === 'This workspace' && ${skillRow}.querySelector('.skill-cover').textContent.includes('All models')`, 'the new skill applies to this workspace');
    if (!fs.readFileSync(path.join(skillFolder, 'SKILL.md'), 'utf8').includes('description: "Write release notes from the changelog."')) throw new Error('The created skill has no SKILL.md');
    await shot(win, '1c-skills');
    await click(win, '[aria-label="Back from Skills"]');
    await until(win, `!!${find('.quick-skill', '/smoke-notes')}`, 'quick panel offers current skills');
    await clickText(win, '.panel .btn', 'Manage my skills');
    await until(win, `!!${skillRow}`, 'the Skills panel opens My Skills');
    await click(win, '[aria-label="Select visible Orchestaff skills"]');
    await clickText(win, '.library-bulk button', 'Actions');
    await clickText(win, '.menu-item', 'Disable everywhere');
    await until(win, `${skillRow}?.textContent.includes('Disabled everywhere')`, 'bulk disable preserves assignments');
    await clickText(win, '.my-skills button', 'Enable again');
    await until(win, `${skillRow}?.querySelector('[role="switch"]')?.checked`, 'global enable restores availability');
    await click(win, '[aria-label="Select visible Orchestaff skills"]');
    await clickText(win, '.skills-panel .library-tabs button', 'Disabled');
    await until(win, `!!document.querySelector('.library-empty') && !document.querySelector('.library-bulk')`, 'filter clears selection');
    await clickText(win, '.skills-panel .library-tabs button', 'All');
    await click(win, '.skills-panel [aria-label="smoke-notes on in this workspace"]');
    await until(win, `${skillRow}?.classList.contains('off') && ${skillRow}.querySelector('.badge').textContent === 'Paused here'`, 'the skill turns off in this workspace');
    await click(win, '.skills-panel [aria-label="smoke-notes on in this workspace"]');
    await until(win, `!${skillRow}?.classList.contains('off') && ${skillRow}.querySelector('.badge').textContent === 'This workspace'`, 'the skill turns on again');
    await click(win, '.skills-panel [aria-label="More for smoke-notes"]');
    await clickText(win, '.menu .menu-item', 'Workspaces and models');
    await until(win, `${skillRow}?.querySelector('.skill-settings')?.textContent.includes('All models, including future models')`, 'all models is available');
    await clickText(win, '.skills-panel .skill-settings label', 'All models, including future models');
    await click(win, '.skills-panel [data-picker="Add a model or connection"]');
    await until(win, `!!${find('.option-pop [role="option"]', 'Codex · All models')}`, 'available connections load');
    await clickText(win, '.option-pop [role="option"]', 'Codex · All models');
    await clickText(win, '.skills-panel .skill-settings button', 'Save');
    await until(win, `${skillRow}?.textContent.includes('Selected models')`, 'the policy is saved');
    await until(win, `Promise.all(['claude-code','codex'].map(c => window.orin.invoke('commands:list','w1',c,'future').then(items => items.some(i => i.name === 'smoke-notes')))).then(([a,b]) => !a && b)`, 'composer respects model selection');
    await click(win, '.skills-panel [aria-label="Remove smoke-notes"]');
    await until(win, `document.querySelector('.dialog-title')?.textContent === 'Remove smoke-notes?' && [...document.querySelectorAll('.dialog .btn')].some(b => b.textContent === 'Remove' && !b.disabled)`, 'Remove asks first');
    await win.webContents.executeJavaScript(`(() => { const el = [...document.querySelectorAll('.dialog .btn')].find(b => b.textContent === 'Remove'); if (!el) throw new Error('Missing exact Remove button'); el.click(); })()`);
    await until(win, `!${skillRow} && !!document.querySelector('.skills-panel')`, 'the removed skill leaves the panel');
    const skillRecords = JSON.parse(fs.readFileSync(path.join(process.env.ORIN_USER_DATA, 'orin-skills.json'), 'utf8')).skills;
    if (fs.existsSync(skillFolder) || skillRecords['smoke-notes']) throw new Error('Remove left the skill folder or its record');
    await clickText(win, '.skills-nav button', 'Discover');
    await until(win, `[...document.querySelectorAll('.discover-card')].some(c => c.querySelector('.discover-title')?.textContent === 'pdf' && c.textContent.includes('Official'))`, 'Discover shows official skills');
    await shot(win, '1d-skill-discover');
    for (const [family, name] of [['Claude', 'design-demo'], ['Copilot', 'azure-demo'], ['Other official', 'prisma-demo']]) {
      await clickText(win, '.discover-chips button', family);
      await until(win, `[...document.querySelectorAll('.discover-title')].some(el => el.textContent === ${JSON.stringify(name)})`, 'Discover includes ' + name);
    }
    await clickText(win, '.discover-chips button', 'Codex');
    await until(win, `(() => { const t = [...document.querySelectorAll('.discover-card .discover-title')].map(e => e.textContent); return t.length === 1 && t[0] === 'figma-use'; })()`, 'From chips filter by family');
    await clickText(win, '.discover-chips button', 'All');
    await win.webContents.executeJavaScript(`(() => { const i = document.querySelector('[aria-label="Search official and community skills"]'); Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value').set.call(i, 'review'); i.dispatchEvent(new Event('input', { bubbles: true })); })()`);
    await until(win, `(() => { const s = document.querySelector('.discover-community'); return !!s && s.textContent.includes('acme/review-kit') && s.textContent.includes('900,000 installs on skills.sh'); })()`, 'community search shows skills.sh results', 10000);
    await click(win, '.discover-community [aria-label="Get code-review"]');
    await until(win, `document.querySelector('.catalog-details[open]')?.textContent.includes('Pinned commit')`, 'community details resolve a pinned commit');
    await clickText(win, '.catalog-details .btn', 'Close');
    await click(win, '[aria-label="Clear catalog search"]');
    await clickText(win, '.discover-chips button', 'Orchestaff starter');
    await until(win, `!!document.querySelector('[aria-label="Get Code Review"]')`, 'Discover has bundled skills');
    await click(win, '[aria-label="Get Code Review"]');
    await clickText(win, '.catalog-details .btn', 'Try once');
    await until(win, `document.querySelector('.skill-review[open] .dialog-title')?.textContent === 'Review one-time trial'`, 'Discover trial requires review');
    await click(win, '.skill-review .primary');
    await until(win, `!!document.querySelector('[aria-label="Remove trial code-review"]')`, 'reviewed trial appears as a chip');
    await click(win, '[aria-label="Remove trial code-review"]');
    await until(win, `!document.querySelector('[aria-label="Remove trial code-review"]')`, 'trial chip can be dismissed');
    if (!await win.webContents.executeJavaScript(`!!${find('.btn', 'Manage my skills')}`)) await click(win, '.top-actions [title="Skills"]');
    await clickText(win, '.btn', 'Manage my skills');
    await clickText(win, '.skills-nav button', 'Discover');
    await until(win, `!!document.querySelector('.discover-chips button')`, 'Discover chips ready');
    await clickText(win, '.discover-chips button', 'Orchestaff starter');
    await until(win, `!!document.querySelector('[aria-label="Save Code Review"]')`, 'Discover reopened');
    await click(win, '[aria-label="Save Code Review"]');
    await until(win, `document.querySelector('[aria-label="Save Code Review"]')?.getAttribute('aria-pressed') === 'true'`, 'catalog bookmarks persist');
    await click(win, '[aria-label="Get Code Review"]');
    await until(win, `document.querySelector('.catalog-details[open]')?.textContent.includes('All models')`, 'skill details show model compatibility');
    await clickText(win, '.catalog-details .btn', 'Review and install');
    await until(win, `document.querySelector('.skill-review[open] article h1')?.textContent === 'Code Review'`, 'bundled skills open the standard review');
    const catalogSkill = path.join(process.env.ORIN_USER_DATA, 'Skills/library/code-review/SKILL.md');
    if (fs.existsSync(catalogSkill)) throw new Error('Catalog review installed a skill before approval');
    await click(win, '.skill-review .primary');
    await until(win, `document.querySelector('[aria-label="Details for Code Review"]')?.textContent === 'Installed'`, 'catalog reflects approved installation');
    await clickText(win, '.skills-nav button', 'My Skills');
    await until(win, `!!document.querySelector('[aria-label="More for code-review"]')`, 'catalog install appears in My Skills');
    await click(win, '[aria-label="Back from Skills"]');
    if (!await win.webContents.executeJavaScript(`!!document.querySelector('.quick-skill')`)) {
      if (!await win.webContents.executeJavaScript(`!!document.querySelector('[aria-label="Find available skills"]')`)) await click(win, '.topbar [title="Skills"]');
    }
    await until(win, `!!${find('.quick-skill', '/code-review')}`, 'installed skill is available in quick access');
    await clickText(win, '.quick-skill', '/code-review');
    await until(win, `!!document.querySelector('[aria-label="Remove skill code-review"]')`, 'quick access adds a removable skill chip');
    await click(win, '[aria-label="Remove skill code-review"]');
    await clickText(win, '.panel .btn', 'Manage my skills');
    await until(win, `!!document.querySelector('[aria-label="More for code-review"]')`, 'return to the library');
    await clickText(win, '.skills-nav button', 'Collections');
    await until(win, `!!${find('.collection-card h2', 'Build and Ship')}`, 'Skills shows curated collections');
    await shot(win, '1e-skill-collections');
    await clickText(win, '.collections-page button', 'Review and install 4');
    await clickText(win, '.collection-batch button', 'Review skill');
    await until(win, `document.querySelector('.skill-review[open] article h1')?.textContent === 'Project Plan'`, 'batch opens standard skill review');
    await click(win, '.skill-review .primary');
    await until(win, `document.querySelector('.collection-batch strong')?.textContent.includes('2 of 4')`, 'batch advances after approval');
    await clickText(win, '.collection-batch button', 'Finish batch');
    await clickText(win, '.collections-page button', 'New collection');
    await until(win, `!!document.querySelector('.collection-editor input[required]')`, 'collection editor opens');
    await win.webContents.executeJavaScript(`document.querySelector('.collection-editor input[required]').focus()`);
    await win.webContents.insertText('Smoke collection');
    await clickText(win, '.collection-choices label', 'code-review');
    await clickText(win, '.collection-editor .primary', 'Save collection');
    await until(win, `!!${find('.collection-card h2', 'Smoke collection')}`, 'custom collection is saved');
    await clickText(win, '.skills-nav button', 'My Skills');
    await until(win, `!!document.querySelector('[aria-label="More for code-review"]')`, 'return to My Skills after batch');
    await click(win, '[aria-label="More for code-review"]');
    await clickText(win, '.menu .menu-item', 'Make a copy for other models');
    await until(win, `!!document.querySelector('.skill-editor')`, 'portable variant draft opens');
    await click(win, '.skill-review .primary');
    await until(win, `document.querySelector('.skill-review')?.textContent.includes('as a variant')`, 'review explains variant linking');
    await click(win, '.skill-review .primary');
    await until(win, `!!document.querySelector('[aria-label="More for code-review-portable"]')`, 'portable version is installed');
    await clickText(win, '.skills-nav button', 'Collections');
    await until(win, `!!${find('.variant-members li', 'code-review-portable')}`, 'portable version is linked as a variant');
    await clickText(win, '.variant-section button', 'Edit variants');
    await until(win, `!!document.querySelector('.variant-section [data-picker="Preferred version"]')`, 'variant preference picker opens');
    await clickText(win, '.variant-section .collection-editor button', 'Cancel');
    await win.webContents.executeJavaScript(`Promise.all(['project-plan','code-review-portable'].map(name => window.orin.invoke('skills:remove', name)))`);
    await clickText(win, '.skills-nav button', 'My Skills');
    await until(win, `!!document.querySelector('.skills-panel [aria-label="Add skill"]')`, 'My Skills opens after checking variants');
    const duplicate = path.join(folder, '.agents/skills/code-review');
    fs.mkdirSync(duplicate, { recursive: true });
    fs.writeFileSync(path.join(duplicate, 'SKILL.md'), '---\nname: code-review\ndescription: Repository review fixture.\n---\n');
    await clickText(win, '.skills-nav button', 'Diagnostics');
    await until(win, `!!document.querySelector('[data-picker="Source for code-review"]')`, 'diagnostics finds same-name workspace skills');
    await choose(win, '[data-picker="Source for code-review"]', 'Skills/library');
    await until(win, `document.querySelector('.diagnostic-collision')?.textContent.includes('Composer uses') &&
      document.querySelector('.diagnostic-collision')?.textContent.includes('Skills/library/code-review')`, 'source preference chooses the Orchestaff copy');
    await until(win, `window.orin.invoke('commands:list', 'w1', 'codex', '').then(rows => rows.some(row => row.name === 'code-review' && row.source === 'Library'))`, 'composer uses the same source preference');
    await shot(win, '1f-skill-diagnostics');
    await clickText(win, '.diagnostic-collision button', 'Reset preference');
    await until(win, `document.querySelector('.diagnostic-collision')?.textContent.includes('.agents/skills/code-review') &&
      !${find('.diagnostic-collision button', 'Reset preference')}`, 'reset restores automatic priority');
    fs.rmSync(duplicate, { recursive: true });
    await clickText(win, '.skills-nav button', 'My Skills');
    await until(win, `!!document.querySelector('.skills-panel [aria-label="Add skill"]')`, 'library opens after diagnostics');
    await win.webContents.executeJavaScript(`window.orin.invoke('skills:remove', 'code-review')`);
    const reviewedFile = path.join(process.env.ORIN_USER_DATA, 'Skills/library/review-notes/SKILL.md');
    await click(win, '.skills-panel [aria-label="Add skill"]');
    await clickText(win, '.menu .menu-item', 'From folder');
    await until(win, `document.querySelector('.skill-review[open] article h1')?.textContent === 'Version 1'`, 'review shows the skill before installing');
    if (fs.existsSync(reviewedFile)) throw new Error('Unreviewed skill installed');
    await click(win, '.skill-review .skill-file');
    await until(win, `document.querySelector('.skill-review details pre')?.textContent.includes('allowed-tools')`, 'inspect a staged file');
    await click(win, '.skill-review .primary');
    const more = '.skills-panel [aria-label="More for review-notes"]';
    await until(win, `!!document.querySelector('${more}')`, 'reviewed skill is listed');
    if (/hooks|allowed-tools/.test(fs.readFileSync(reviewedFile, 'utf8'))) throw new Error('Unapproved permissions remained');
    writeReview(2);
    await click(win, more);
    await clickText(win, '.menu .menu-item', 'Review update');
    await until(win, `document.querySelector('.skill-review details pre')?.textContent.includes('+# Version 2')`, 'update shows the upstream diff');
    await click(win, '.skill-review .primary');
    await until(win, `!document.querySelector('.skill-review')`, 'update completes');
    await click(win, more);
    await clickText(win, '.menu .menu-item', 'Roll back');
    await until(win, `document.querySelector('.dialog-title')?.textContent.includes('Roll back')`, 'rollback asks first');
    await clickText(win, '.dialog .btn', 'Roll back');
    await until(win, `window.orin.invoke('skills:list', 'w1').then(v => v.library.some(s => s.name === 'review-notes' && !s.rollback))`, 'rollback restores previous version');
    if (!fs.readFileSync(reviewedFile, 'utf8').includes('Version 1')) throw new Error('Rollback failed');
    await click(win, more);
    await clickText(win, '.menu .menu-item', 'Make a copy for other models');
    await until(win, `document.querySelector('.skill-editor')?.value.includes('review-notes-portable')`, 'portable draft opens for editing');
    await click(win, '.skill-review .primary');
    await until(win, `document.querySelector('.skill-rename input')?.value === 'review-notes-portable'`, 'portable copy goes through review');
    await clickText(win, '.skill-review .btn', 'Cancel');
    await win.webContents.executeJavaScript(`window.orin.invoke('skills:remove', 'review-notes')`);
    await clickText(win, '.skills-nav button', 'Community');
    await until(win, `!!document.querySelector('[aria-label="View community skill Review releases"]')`, 'Community shows approved GitHub issues');
    await shot(win, '1g-skill-community');
    await clickText(win, '.community-sources .btn', 'Browse Anthropic skills');
    await until(win, `document.querySelector('.community-upstream')?.textContent.includes('publisher-fixture')`, 'community browses the pinned publisher directory');
    await click(win, '[aria-label="View community skill Review releases"]');
    await clickText(win, '.community-dialog .btn', 'Like ·');
    await until(win, `!!document.querySelector('.community-confirm')`, 'reaction offers a public confirmation');
    await clickText(win, '.community-confirm .primary', 'Like this skill');
    await until(win, `document.querySelector('.community-dialog')?.textContent.includes('Like · 3')`, 'confirmed like updates the issue');
    await clickText(win, '.community-dialog .btn', 'Close');
    await clickText(win, '.skill-community .btn', 'Submit a skill');
    await click(win, '[aria-label="Community skill URL"]');
    await win.webContents.executeJavaScript(`(() => {
      const form = document.querySelector('.community-dialog form');
      for (const [selector, value] of [['input[type=url]', ${JSON.stringify(communityUrl)}], ['input:not([type=url])', 'Smoke test publication'], ['textarea', 'Check a release for missing upgrade instructions.']]) {
        const field = form.querySelector(selector);
        Object.getOwnPropertyDescriptor(Object.getPrototypeOf(field), 'value').set.call(field, value);
        field.dispatchEvent(new Event('input', { bubbles: true }));
      }
    })()`);
    await clickText(win, '.community-dialog .primary', 'Preview submission');
    await until(win, `document.querySelector('.community-preview')?.textContent.includes('Smoke test publication')`, 'public issue preview shows the exact body');
    if (JSON.parse(fs.readFileSync(process.env.FAKE_GH_STATE, 'utf8')).skillPost) throw new Error('Preview posted a public issue');
    await clickText(win, '.community-dialog .primary', 'Post public issue');
    await until(win, `document.querySelector('.skill-community')?.textContent.includes('Submitted for moderation')`, 'publishing follows explicit approval');
    const posted = JSON.parse(fs.readFileSync(process.env.FAKE_GH_STATE, 'utf8')).skillPost;
    if (posted.title !== 'Skill: Smoke test publication' || !posted.body.includes(communitySha)) throw new Error('Fixture received a post that differs from the preview');
    await click(win, '[aria-label="View community skill Review releases"]');
    await clickText(win, '.community-dialog .btn', 'Report');
    await clickText(win, '.community-confirm .primary', 'Report this skill');
    await until(win, `!document.querySelector('[aria-label="View community skill Review releases"]')`, 'confirmed report hides the listing');
    await click(win, '[aria-label="Back from Skills"]');
    await click(win, '.topbar [title="Skills"]');
    fs.writeFileSync(path.join(folder, 'report.md'), '# Report\n');
    await clickText(win, '.thread-row', 'Quarterly table');
    await until(win, `document.querySelectorAll('.artifact-pill').length === 2 && !!document.querySelector('.inline-visual')`, 'saved artifacts and visual');
    await reviewArtifacts(win);
    await click(win, '.artifact-pill');
    await until(win, `document.querySelector('.artifact-panel .prose')?.textContent === 'First revision'`, 'old pill opens the original version');
    await until(win, 'document.querySelector("[aria-label=\\"Remove artifact reference\\"]")?.textContent.includes("sales v1")', 'visible version reference');
    await clickText(win, '.artifact-panel button', 'Code');
    await until(win, 'document.querySelector(".numbered [data-line]")?.textContent.includes("First revision")', 'numbered code');
    await clickText(win, '.artifact-panel button', 'Preview');
    const bar = await win.webContents.executeJavaScript(`(() => {
      const r = document.querySelector('.artifact-divider').getBoundingClientRect();
      return { x: Math.round(r.left + r.width / 2), y: 160 };
    })()`);
    await guardDrag(win);
    win.webContents.sendInputEvent({ type: 'mouseDown', ...bar, button: 'left', clickCount: 1 });
    win.webContents.sendInputEvent({ type: 'mouseMove', x: bar.x + 40, y: bar.y, modifiers: ['leftButtonDown'] });
    win.webContents.sendInputEvent({ type: 'mouseUp', x: bar.x + 40, y: bar.y, button: 'left', clickCount: 1 });
    await until(win, `document.querySelector('.artifact-divider').getBoundingClientRect().left > ${bar.x + 20}`, 'drag the artifact divider');
    await clickText(win, '.artifact-panel button', 'Open separately');
    let separate;
    for (let attempt = 0; attempt < 60; attempt++) {
      separate = BrowserWindow.getAllWindows().find(w => w.webContents.getURL().endsWith('#artifact-preview'));
      if (separate) break;
      await sleep(100);
    }
    if (!separate) throw Error('Missing separate artifact window');
    await until(separate, 'document.querySelector(".artifact-detached")?.textContent.includes("First revision")', 'detached snapshot');
    if (!await separate.webContents.executeJavaScript("window.orin.invoke('state').then(()=>false,()=>true)")) throw Error('Preview exposed application data');
    separate.close();
    const beforeDrawer = win.getSize();
    win.setSize(860, 560);
    await until(win, '!!document.querySelector(".artifact-drawer .artifact-panel")', 'narrow artifact drawer');
    await clickText(win, '.artifact-panel button', 'Use in chat');
    await until(win, '!document.querySelector(".artifact-panel") && !!document.querySelector(".skill-chip[aria-label=\\"Remove artifact reference\\"]")', 'drawer preserves chosen reference');
    await click(win, '[aria-label="Remove artifact reference"]');
    win.setSize(...beforeDrawer);
    await click(win, '.topbar [title="Artifacts"]');
    await until(win, 'document.querySelector(".artifact-panel .prose")?.textContent === "First revision"', 'reopen last version');
    await clickText(win, '.artifact-panel button', 'Restore');
    await until(win, `document.querySelector('.artifact-panel [data-picker="Artifact version"]')?.textContent.trim() === 'v3' && document.querySelector('.artifact-panel .prose')?.textContent === 'First revision'`, 'restore appends a third revision');
    await click(win, '[aria-label="Close artifacts"]');
    await clickText(win, '.inline-visual button', 'Promote to artifact');
    await until(win, `document.querySelector('.artifact-panel .prose')?.textContent === 'Preview note' && document.querySelector('.artifact-panel [data-picker="Artifact version"]')?.textContent.trim() === 'v1'`, 'promote a visual');
    await click(win, '[aria-label="Close artifacts"]');
    // Named blocks become cards; unnamed blocks (Python, HTML, Mermaid here) stay open with their code bar.
    await until(win, `[...document.querySelectorAll('.file-card .file-name')].map(e => e.textContent).join() === 'report.md,totals.csv,totals.csv,KeyLevels.pine,Sessions.pine' && [...document.querySelectorAll('.code-block .code-lang')].map(e => e.textContent).join() === 'Python,HTML,Mermaid'`, 'existing replies get downloadable cards for named files, including two separate Pine scripts, and unnamed blocks stay open');
    await until(win, `document.querySelectorAll('.code-block').length === 3`, 'named script contents are collapsed; unnamed blocks and diagrams stay open');
    saveTarget = path.join(ghBin, 'KeyLevels.pine');
    await click(win, '.file-card[aria-label="KeyLevels.pine"] [aria-label="Download"]');
    await until(win, `document.querySelector('.toast')?.textContent.includes('KeyLevels.pine')`, 'Pine Script download succeeds');
    if (fs.readFileSync(saveTarget, 'utf8') !== pineSource) throw new Error('Pine Script download changed the source');
    await click(win, '.file-card[aria-label="KeyLevels.pine"] [aria-label="Copy"]');
    await until(win, `document.querySelector('.toast')?.textContent === 'KeyLevels.pine copied to the clipboard'`, 'Pine Script card copies source');
    if (clipboard.readText() !== pineSource) throw new Error('Pine Script card copied something other than source');
    saveTarget = path.join(ghBin, 'Sessions.pine');
    await click(win, '.file-card[aria-label="Sessions.pine"] [aria-label="Download"]');
    await until(win, `document.querySelector('.toast')?.textContent.includes('Saved to') && document.querySelector('.toast')?.textContent.includes('Sessions.pine')`, 'second Pine Script download succeeds');
    if (fs.readFileSync(saveTarget, 'utf8') !== sessionsSource) throw new Error('Sessions download changed the source');
    saveTarget = null;
    await win.webContents.executeJavaScript(`[...document.querySelectorAll('.prose .file-main')].forEach(button => button.click())`);
    await until(win, `[...document.querySelectorAll('.code-lang')].map(e => e.textContent).join() === 'totals.csv,Python,HTML,Mermaid,KeyLevels.pine,Sessions.pine'`, 'file card previews reveal the complete source');
    await clickText(win, '.code-btn', 'Preview');
    await until(win, `[...document.querySelectorAll('.snippet-table td')].map(e => e.textContent).join() === 'North,12,South,9'`, 'CSV preview shows a table');
    await until(win, `(() => { const svg = document.querySelector('.mermaid-svg svg'); return !!svg && ['Plan', 'Build', 'Ship'].every(t => svg.textContent.includes(t)); })()`, 'a Mermaid block opens as a drawn diagram', 15000);
    await win.webContents.executeJavaScript(`document.querySelector('.mermaid-preview').scrollIntoView({ block: 'center' })`);
    await shot(win, '1d-files');
    // Attachments are tiles above the bubble; files the model made stay cards with visible actions.
    await until(win, `[...document.querySelectorAll('.msg.user .tiles .tile-main')].map(b => b.getAttribute('aria-label').split(',')[0]).join('|') === 'Open old.png|Open Screen Shot.png|Open report.docx|Open guide.pdf|Open brief.txt' && document.querySelector('.msg.user .tile-main').getAttribute('aria-label') === 'Open old.png, 70 B'`, 'attached files and old images show as tiles, in order, with name and size');
    await until(win, `!document.querySelector('.msg.user .file-card') && !!document.querySelector('.msg.assistant .file-card [aria-label="Download"]')`, 'only model files keep cards with visible actions');
    await until(win, `document.querySelectorAll('.msg.user .tile.ready img').length === 5`, 'every tile gets its thumbnail (Quick Look for Word, PDF, and text)', 15000);
    await until(win, `(() => { const t = document.querySelector('.msg.user .tile.image:nth-child(2) .tile-main'); const r = t.getBoundingClientRect(); return r.height === 160 && r.width > 250 && getComputedStyle(t.querySelector('.tile-info')).opacity === '0'; })()`, 'a wide screenshot keeps its shape, and its name stays hidden until hover');
    await win.webContents.executeJavaScript(`document.querySelector('.msg.user').scrollIntoView({ block: 'center' }); document.querySelector('.msg.user .tile.image:nth-child(2) .tile-info').style.opacity = '1'`);
    await shot(win, '1f-tiles');
    await win.webContents.executeJavaScript(`document.querySelector('.msg.user .tile.image:nth-child(2) .tile-info').style.opacity = ''`);
    await click(win, '.msg.user .tile:nth-child(3) .tile-main');
    await until(win, `document.querySelector('.viewer .viewer-name')?.textContent === 'report.docx' && /3 of 5/.test(document.querySelector('.viewer-meta').textContent) && /Line 120/.test(document.querySelector('.viewer-page iframe')?.srcdoc || '')`, 'a Word file opens in the viewer as the whole document', 10000);
    await shot(win, '1g-viewer-docx');
    await win.webContents.executeJavaScript(`document.querySelector('.viewer').dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowRight', bubbles: true }))`);
    await until(win, `document.querySelector('.viewer .viewer-name')?.textContent === 'guide.pdf' && /^orin-file:\\/\\/[0-9a-f]{32}\\/guide\\.pdf$/.test(document.querySelector('.viewer-page.pdf iframe')?.src || '')`, 'the right arrow moves to the PDF, which opens in the PDF viewer');
    await sleep(1500);
    await shot(win, '1g-viewer-pdf');
    await win.webContents.executeJavaScript(`document.querySelector('.viewer').dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowLeft', bubbles: true })); document.querySelector('.viewer').dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowLeft', bubbles: true }))`);
    await until(win, `document.querySelector('.viewer .viewer-name')?.textContent === 'Screen Shot.png' && /^data:image\\/png/.test(document.querySelector('.viewer-image')?.src || '') && document.querySelectorAll('.viewer-actions button').length === 5`, 'the left arrow goes back to the full image, with the file actions');
    await shot(win, '1g-viewer-image');
    await win.webContents.executeJavaScript(`document.querySelector('.viewer').dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }))`);
    await until(win, `!document.querySelector('.viewer')`, 'Escape closes the viewer');
    await click(win, '.msg.assistant .file-card[aria-label="totals.csv"] .file-main');
    await until(win, `[...document.querySelectorAll('.viewer .snippet-table td')].map(e => e.textContent).join() === 'North,12'`, 'a model file opens in the viewer too');
    await click(win, '.viewer [aria-label="Close"]');
    // A pasted image becomes a tile in the composer, with a remove button.
    await win.webContents.executeJavaScript(`(async () => {
      const canvas = Object.assign(document.createElement('canvas'), { width: 320, height: 200 });
      const g = canvas.getContext('2d'); g.fillStyle = '#3b82f6'; g.fillRect(0, 0, 320, 200); g.fillStyle = '#fff'; g.fillRect(40, 40, 120, 60);
      const blob = await new Promise(r => canvas.toBlob(r, 'image/png'));
      const data = new DataTransfer(); data.items.add(new File([blob], 'Pasted.png', { type: 'image/png' }));
      document.querySelector('.composer textarea').dispatchEvent(new ClipboardEvent('paste', { clipboardData: data, bubbles: true, cancelable: true }));
    })()`);
    await until(win, `document.querySelector('.composer .tile.sm.ready img') && document.querySelector('.composer .tile-x')?.getAttribute('aria-label') === 'Remove Pasted.png'`, 'a pasted image shows as a thumbnail tile in the composer', 10000);
    await win.webContents.executeJavaScript(`document.querySelector('.composer .tile .tile-info').style.opacity = '1'; document.querySelector('.composer .tile-x').style.opacity = '1'`);
    await win.webContents.executeJavaScript(`document.querySelector('.composer').scrollIntoView()`);
    await shot(win, '1h-composer-tile');
    // The + menu: add files, then skills and commands as lists of their own.
    await click(win, '.composer-row [aria-label="Add files and more"]');
    await until(win, `[...document.querySelectorAll('.menu .menu-item')].map(b => b.textContent).join('|') === 'Upload files⌘U|Add from workspace@|Compare with another model…|Skills|Commands/'`, 'the + menu lists uploads, compare, then skills and commands');
    await shot(win, '1h-add-menu');
    await clickText(win, '.menu .menu-item', 'Commands');
    await until(win, `(() => { const items = [...document.querySelectorAll('.menu .menu-item')].map(b => b.textContent); return items[0] === 'Commands' && items.includes('/rename'); })()`, 'Commands opens in place with a Back row');
    await clickText(win, '.menu .menu-item', '/rename');
    await until(win, `document.querySelector('.composer textarea').value === '/rename '`, 'a command with an argument goes into the message box');
    // The focus follows on the next frame. A menu that opens before it would lose the focus and close.
    await until(win, `document.activeElement === document.querySelector('.composer textarea')`, 'the message box takes the focus');
    await win.webContents.executeJavaScript(`(() => { const el = document.querySelector('.composer textarea'); Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value').set.call(el, ''); el.dispatchEvent(new Event('input', { bubbles: true })); })()`);
    await click(win, '.composer-row [aria-label="Add files and more"]');
    await clickText(win, '.menu .menu-item', 'Add from workspace');
    await until(win, `document.querySelector('.composer textarea').value === '@' && !!document.querySelector('.cmd-menu[aria-label="Agents and files"]')`, 'Add from workspace opens the @ file search');
    await win.webContents.executeJavaScript(`(() => { const el = document.querySelector('.composer textarea'); Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value').set.call(el, ''); el.dispatchEvent(new Event('input', { bubbles: true })); })()`);
    await click(win, '.composer .tile-x');
    await until(win, `!document.querySelector('.composer .tile')`, 'the remove button takes the tile away');
    // Copy puts the exact snippet on the clipboard (through main) and says so.
    clipboard.writeText('');
    await win.webContents.executeJavaScript(`document.querySelectorAll('.code-block')[1].querySelector('[aria-label="Copy code"]').click()`);
    await until(win, `document.querySelector('.toast')?.textContent === 'Code copied to the clipboard'`, 'copy confirms with a toast');
    if (clipboard.readText() !== 'print("done")') throw new Error(`Copy wrote ${JSON.stringify(clipboard.readText())}`);
    // Run opens the HTML snippet with scripts on, in its own window without Node.js or the Orchestaff bridge.
    const windowCount = BrowserWindow.getAllWindows().length;
    await clickText(win, '.code-btn', 'Run');
    let runWin;
    for (let i = 0; i < 50 && !runWin; i++) { await sleep(100); runWin = BrowserWindow.getAllWindows().find(w => w.getTitle().startsWith('Run: ')); }
    if (!runWin || BrowserWindow.getAllWindows().length !== windowCount + 1) throw new Error('Timed out: Run opens a window');
    await until(runWin, `document.getElementById('out')?.textContent === 'ran undefined undefined'`, 'the snippet script runs without require or the Orchestaff bridge');
    const permission = await Promise.race([runWin.webContents.executeJavaScript(`navigator.permissions.query({ name: 'geolocation' }).then(p => p.state)`), sleep(3000).then(() => 'timeout')]);
    if (permission !== 'denied') throw new Error(`Run window permissions are not denied: ${permission}`);
    // Model-written HTML cannot contact loopback services or launch browser windows.
    const reached = await runWin.webContents.executeJavaScript(`fetch(${JSON.stringify(process.env.ORIN_HF_BASE + '/blocked-probe')}, { mode: 'no-cors' }).then(() => true, () => false)`);
    if (reached) throw new Error('Run window reached a loopback service');
    const { shell } = require('electron');
    const external = shell.openExternal; let launches = 0;
    shell.openExternal = async () => { launches++; };
    try {
      await runWin.webContents.executeJavaScript(`window.open('https://example.com/blocked-probe'); location.href = 'https://example.com/blocked-probe'`);
      await sleep(100);
      if (launches) throw new Error('Run window launched the external browser');
    } finally { shell.openExternal = external; }
    runWin.destroy();
    // PDF export must not fetch remote images or embed local file text.
    const http = require('node:http'); let printRequests = 0;
    const printProbe = http.createServer((_req, res) => { printRequests++; res.end('blocked'); });
    await new Promise(resolve => printProbe.listen(0, '127.0.0.1', resolve));
    const secret = path.join(ghBin, 'private.txt');
    fs.writeFileSync(secret, 'ORIN_PRIVATE_PRINT_SENTINEL');
    saveTarget = path.join(ghBin, 'isolated.pdf');
    try {
      const html = `<h1>Public PDF</h1><img src="http://127.0.0.1:${printProbe.address().port}/beacon"><iframe src="${require('node:url').pathToFileURL(secret).href}" width="600" height="400"></iframe>`;
      await win.webContents.executeJavaScript(`window.orin.invoke('files:export', ${JSON.stringify({ name: 'isolated.pdf', html })})`);
      const printed = await require('../electron/extract').extractText(saveTarget);
      if (!printed.includes('Public PDF') || printed.includes('ORIN_PRIVATE_PRINT_SENTINEL') || printRequests) throw new Error('PDF printer isolation failed');
    } finally { printProbe.close(); }
    for (const extension of ['pdf', 'docx']) {
      saveTarget = path.join(ghBin, `reply.${extension}`);
      await click(win, '.msg.assistant .msg-actions [data-tip="Download"]');
      await until(win, `[...document.querySelectorAll('.menu-item')].some(b => b.textContent.includes('(.${extension})'))`, 'reply download menu');
      await clickText(win, '.menu-item', `(.${extension})`);
      const end = Date.now() + 10000;
      while (!fs.existsSync(saveTarget) && Date.now() < end) await sleep(100);
      if (!fs.existsSync(saveTarget)) throw new Error(`Timed out: reply saves as ${extension}`);
    }
    await sleep(300);
    if (!fs.readFileSync(path.join(ghBin, 'reply.pdf')).subarray(0, 5).equals(Buffer.from('%PDF-'))) throw new Error('reply.pdf is not a PDF');
    if (!/Quarterly totals[\s\S]*North/.test(execFileSync('textutil', ['-convert', 'txt', '-stdout', path.join(ghBin, 'reply.docx')], { encoding: 'utf8' }))) throw new Error('reply.docx text is wrong');
    saveTarget = null;
    await win.webContents.executeJavaScript(`(() => { const b = document.querySelector('.composer-row .icon-btn.mic'); b.dispatchEvent(new PointerEvent('pointerdown', { bubbles: true, button: 0 })); b.dispatchEvent(new PointerEvent('pointerup', { bubbles: true, button: 0 })); })()`);
    await until(win, `(document.querySelector('.toast')?.textContent || '').includes('Privacy & Security → Microphone') && !document.querySelector('.icon-btn.mic.live')`, 'voice input explains a denied microphone');
    microphone = 'granted';
    await win.webContents.executeJavaScript(`(() => { const t = document.querySelector('.composer textarea'); Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value').set.call(t, 'Note:'); t.dispatchEvent(new Event('input', { bubbles: true })); document.querySelector('.composer-row .icon-btn.mic').dispatchEvent(new PointerEvent('pointerdown', { bubbles: true, button: 0 })); document.querySelector('.composer-row .icon-btn.mic').dispatchEvent(new PointerEvent('pointerup', { bubbles: true, button: 0 })); })()`);
    await until(win, `!!document.querySelector('.icon-btn.mic.live') && document.querySelector('.composer textarea').value === 'Note: hello from en-US' && /words show as you speak/.test(document.querySelector('.voice-status')?.textContent)`, 'spoken words show in the composer while listening');
    await shot(win, '11-voice');
    await win.webContents.executeJavaScript(`(() => { const b = document.querySelector('.composer-row .icon-btn.mic.live'); b.dispatchEvent(new PointerEvent('pointerdown', { bubbles: true, button: 0 })); b.dispatchEvent(new PointerEvent('pointerup', { bubbles: true, button: 0 })); })()`);
    await until(win, `!document.querySelector('.icon-btn.mic.live') && !document.querySelector('.voice-status') && document.querySelector('.composer textarea').value === 'Note: Hello from en-US.'`, 'the final text replaces the partial text');
    await win.webContents.executeJavaScript(`(() => { const t = document.querySelector('.composer textarea'); Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value').set.call(t, ''); t.dispatchEvent(new Event('input', { bubbles: true })); })()`);
    await clickText(win, '.thread-row', 'Parse the release notes');
    // A reply that used tools ends with a closed review line; a click lists its commands.
    await until(win, `[...document.querySelectorAll('.run-review')].some(r => r.textContent === '1 command, 1 failed' && !r.querySelector('.run-review-body'))`, 'a reply shows its review line, closed');
    await win.webContents.executeJavaScript(`[...document.querySelectorAll('.run-review')].find(r => r.textContent === '1 command, 1 failed').querySelector('button').click()`);
    await until(win, `document.querySelector('.run-review.open .run-command.failed code')?.textContent === 'git log --oneline -5'`, 'the review line lists the failed command');
    await shot(win, '2b-review');
    await win.webContents.executeJavaScript(`document.querySelector('.run-review.open button').click()`);
    await click(win, '.ws-actions [title="New conversation here"]');
    await until(win, `!!document.querySelector('.composer textarea')`, 'composer renders');
    await click(win, '.chip[title="Choose a model"]');
    await until(win, `document.querySelectorAll('.picker-pop .pick-family .logo').length > 1 && document.querySelectorAll('.picker-pop .pick-group').length === 1 && document.querySelector('.picker-pop .pick-family[aria-pressed="true"]').getAttribute('aria-label') === document.querySelector('.picker-pop .pick-group-name').textContent`, 'model picker opens on the provider of the conversation');
    await shot(win, '2-picker');
    // A logo shows its models, a search looks in all providers, and the arrow keys move between the rail and the list.
    const inPicker = code => win.webContents.executeJavaScript(`(() => { const pop = document.querySelector('.picker-pop'); ${code} })()`);
    const other = () => inPicker(`const b = pop.querySelector('.pick-family[aria-pressed="false"]'); b.click(); return b.getAttribute('aria-label');`);
    const shownFamily = name => `document.querySelector('.picker-pop .pick-group-name')?.textContent === ${JSON.stringify(name)}`;
    const second = await other();
    await until(win, `${shownFamily(second)} && document.querySelector('.picker-pop .pick-family[aria-pressed="true"]').getAttribute('aria-label') === ${JSON.stringify(second)}`, 'a provider logo shows the models of that provider');
    await shot(win, '2-picker-provider');
    await inPicker(`const input = pop.querySelector('.pick-search input'); Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value').set.call(input, 'o'); input.dispatchEvent(new Event('input', { bubbles: true })); input.focus();`);
    await until(win, `document.querySelectorAll('.picker-pop .pick-group').length > 1 && !document.querySelector('.picker-pop .pick-family[aria-pressed="true"]')`, 'a model search looks in every provider');
    await shot(win, '2-picker-search');
    await inPicker(`pop.querySelector('.pick-family').click(); pop.querySelector('.pick-family').focus();`);
    await until(win, `document.querySelector('.picker-pop .pick-search input').value === '' && document.querySelectorAll('.picker-pop .pick-group').length === 1`, 'a provider logo clears the search');
    for (const [keyCode, target] of [['Right', '.pick-item'], ['Left', '.pick-family[aria-pressed="true"]']]) {
      for (const type of ['keyDown', 'keyUp']) win.webContents.sendInputEvent({ type, keyCode });
      await until(win, `!!document.activeElement?.matches(${JSON.stringify(target)})`, `${keyCode} moves between the providers and the models`);
    }
    // A model family can be removed from the menu and brought back.
    const removeFamily = async () => {
      const name = await inPicker(`const b = pop.querySelectorAll('.pick-family')[1]; b.click(); return b.getAttribute('aria-label');`);
      await until(win, `${shownFamily(name)} && !!document.querySelector('.picker-pop .pick-remove')`, 'a family that is not in use can be removed');
      await inPicker(`pop.querySelector('.pick-remove').click();`);
      return name;
    };
    const inRail = name => `!!document.querySelector('.picker-pop .pick-family[aria-label=${JSON.stringify(name)}]')`;
    const removed = await removeFamily();
    await until(win, `document.querySelector('.picker-pop .pick-restore')?.textContent === 'Show 1 removed family' && !${inRail(removed)}`, 'a model family is removed from the menu');
    await win.webContents.executeJavaScript(`document.querySelector('.picker-pop .pick-restore').click()`);
    await until(win, `!document.querySelector('.picker-pop .pick-restore') && ${inRail(removed)}`, 'removed families come back');
    const removedAgain = await removeFamily();
    await until(win, `!!document.querySelector('.picker-pop .pick-restore')`, 'a family is removed for Settings');
    await click(win, '.picker-pop [aria-label="Add API keys or local models"]');
    await until(win, `document.querySelector('.settings .removed-families .row')?.textContent.includes(${JSON.stringify(removedAgain)})`, 'Settings lists the removed model family');
    await click(win, '.settings .removed-families .row .btn');
    await until(win, `!document.querySelector('.settings .removed-families .row')`, 'Settings restores one model family');
    await click(win, '.settings-close');
    await until(win, `!document.querySelector('.settings')`, 'Settings closes after restoring a family');
    await click(win, '.chip[title="Choose a model"]');
    await until(win, inRail(removedAgain), 'restored family returns to the model menu');
    // Any CLI can join the model menu. It shows with the logo of its company and its own models, and it can leave again.
    await click(win, '.picker-pop [aria-label="Add a CLI"]');
    await until(win, `document.querySelectorAll('.cli-form .cli-choice .logo').length > 10`, 'Settings offers the known CLIs with their logos');
    await shot(win, '2-add-cli');
    await clickText(win, '.cli-form .cli-choice', 'Other CLI');
    for (const [label, value] of [['Name', 'Grok Smoke'], ['Command or full path', 'smoke-agent'], ['Arguments', 'acp']]) {
      await pageHas(win, `(() => { const el = [...document.querySelectorAll('.cli-form .field')].find(f => f.firstChild.textContent === ${JSON.stringify(label)})?.querySelector('input'); if (!el) return false; Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value').set.call(el, ${JSON.stringify(value)}); el.dispatchEvent(new Event('input', { bubbles: true })); return true; })()`, `Missing the field ${label}`);
    }
    await until(win, `document.querySelector('.cli-form [data-picker="Logo"]')?.textContent.includes('Grok')`, 'the form suggests the logo of the company');
    await shot(win, '2-add-cli-other');
    await click(win, '.cli-form .btn.primary');
    await until(win, `!document.querySelector('.cli-form') && !!document.querySelector('.sub-list [aria-label="Edit Grok Smoke"]')`, 'the added CLI is in Subscriptions');
    await click(win, '.settings-close');
    await click(win, '.chip[title="Choose a model"]');
    await until(win, `!!document.querySelector('.picker-pop .pick-family[aria-label="Grok Smoke"] .logo-grok')`, 'the added CLI is in the model menu with its logo');
    await inPicker(`pop.querySelector('.pick-family[aria-label="Grok Smoke"]').click();`);
    await until(win, `[...document.querySelectorAll('.picker-pop .pick-item')].some(i => i.textContent.includes('Small'))`, 'the model menu shows the models of the added CLI');
    await shot(win, '2-picker-added-cli');
    await click(win, '.picker-pop [aria-label="Add a CLI"]');
    await click(win, '.sub-list [aria-label="Remove Grok Smoke"]');
    await clickText(win, '.dialog .btn', 'Remove');
    await until(win, `!document.querySelector('.sub-list [aria-label="Remove Grok Smoke"]')`, 'the added CLI is removed');
    await click(win, '.settings-close');
    await click(win, '.chip[title="Choose a model"]');
    await until(win, `!!document.querySelector('.picker-pop') && !${inRail('Grok Smoke')}`, 'the removed CLI leaves the model menu');
    // Overseer: one item at the top of the model menu in a code conversation. It turns on the planner run on the chosen
    // model: the chip and the placeholder name it, the header gets the run panel, and a model that can plan keeps it on.
    await click(win, '.picker-pop .overseer-item');
    await until(win, `document.querySelector('.chip[title="Choose a model"] .chip-label')?.textContent.startsWith('Overseer · ') && document.querySelector('.composer textarea').placeholder.startsWith('Message the Overseer') && !!document.querySelector('.top-actions [title="Overseer run"]')`, 'Overseer turns on');
    await click(win, '.chip[title="Choose a model"]');
    await until(win, `document.querySelectorAll('.picker-pop .overseer-item').length === 1 && document.querySelector('.picker-pop .overseer-item.selected')`, 'one Overseer item shows as selected');
    await shot(win, '2a-overseer');
    await click(win, '.chip[title="Choose a model"]');
    await click(win, '.top-actions [title="Overseer run"]');
    await until(win, `/The run starts with your first message/.test(document.querySelector('.panel')?.textContent || '')`, 'the run panel explains an empty run');
    const plannerThread = await win.webContents.executeJavaScript(`window.orin.invoke('state').then(s => s.threads.find(t => t.planner)?.id)`);
    win.webContents.send('planner', { id: 'smoke-run', threadId: plannerThread, state: 'finished', createdAt: Date.now(), plan: '# Goal', summary: 'Added the file.', result: { stat: ' a.txt | 1 +' },
      loop: { ms: 47 * 60000 }, timing: [{ kind: 'build', label: 'build', rounds: 2, ms: 25 * 60000 }, { kind: 'review', label: 'reviews', rounds: 1, ms: 6 * 60000 }], open: ['An old fault in the import'],
      used: { plannerRead: 50000, top: 1 }, limits: { plannerRead: 200000, top: 2, dispatches: 25, targetMinutes: 60 },
      tasks: [{ n: 1, title: 'Write the file', status: 'done', merged: true, strength: 'fast', engineer: { label: 'GPT-6 Luna · Codex' }, threadId: plannerThread, stat: ' 1 file changed, 1 insertion(+)' }] });
    await until(win, `(() => { const p = document.querySelector('.panel'); return /Finished: apply or discard/.test(p.textContent) && /25% of its budget/.test(p.textContent) && /47 of 60 min/.test(p.textContent) && /build 25 min \\(2\\) · reviews 6 min \\(1\\)/.test(p.textContent) && p.querySelector('.run-items li')?.textContent === 'An old fault in the import' && /GPT-6 Luna · Codex · fast/.test(p.textContent) && [...p.querySelectorAll('.btn')].some(b => b.textContent === 'Apply to my branch'); })()`, 'a finished run shows its tasks, budget use, time, open items, and Apply');
    await shot(win, '2b-planner');
    // A new run must not hide a finished run that still waits for Apply, and a refused Apply stays in the panel as text.
    win.webContents.send('planner', { id: 'smoke-run-2', threadId: plannerThread, state: 'running', createdAt: Date.now() + 1000, plan: '# Next', used: { plannerRead: 0, top: 0 }, limits: { plannerRead: 200000, top: 2, dispatches: 25 }, tasks: [] });
    const earlierRun = `document.querySelector('.panel section[aria-label="Earlier run smoke-run"]')`;
    await until(win, `[...(${earlierRun}?.querySelectorAll('.btn') || [])].some(b => b.textContent === 'Apply to my branch') && [...document.querySelectorAll('.panel .btn')].some(b => b.textContent === 'Discard run')`, 'an earlier finished run keeps Apply after a new run starts');
    await win.webContents.executeJavaScript(`[...${earlierRun}.querySelectorAll('.btn')].find(b => b.textContent === 'Apply to my branch').click()`);
    await until(win, `document.querySelector('.dialog-title')?.textContent === 'Apply run smoke-run to your branch?'`, 'Apply names its run');
    await click(win, '.dialog .btn.primary');
    await until(win, `${earlierRun}?.querySelector('[role="alert"]')?.textContent === 'Apply failed: Only a finished run can be applied.' && !${earlierRun}.querySelector('.btn.primary').disabled`, 'a refused Apply shows its error in the panel');
    await shot(win, '2b-planner-earlier');
    await click(win, '.top-actions [title="Overseer run"]');
    await click(win, '.chip[title="Choose a model"]');
    await click(win, '.picker-pop .overseer-item');
    await until(win, `!document.querySelector('.chip[title="Choose a model"] .chip-label')?.textContent.startsWith('Overseer')`, 'selecting Overseer again turns it off');
    await click(win, '.sidebar-foot .foot-btn:last-child');
    await until(win, `!!document.querySelector('.settings .row')`, 'settings opens');
    // Subscriptions have their own page, grouped by state, with plan usage for ready CLIs.
    await clickText(win, '.settings-nav button', 'Subscriptions');
    await until(win, `document.querySelector('.settings-body h2')?.textContent === 'Subscriptions' && document.querySelectorAll('.sub-card').length >= 1 && [...document.querySelectorAll('.settings-body h3')].some(h => ['Ready', 'Not installed'].includes(h.textContent))`, 'the Subscriptions page lists the CLIs by state');
    await until(win, `['Codex', 'Claude Code', 'Antigravity'].every(name => [...document.querySelectorAll('.sub-card')].some(card => card.querySelector('strong')?.textContent === name && [...card.querySelectorAll('button')].some(button => button.textContent.includes('Update to latest'))))`, 'Codex, Claude Code, and Antigravity offer CLI updates');
    // A banked Codex reset asks first. Claude's resets are on its own page.
    await until(win, `[...document.querySelectorAll('.sub-card .link')].some(b => b.textContent.includes('Open Claude usage'))`, 'the Claude card links to its usage page');
    await clickText(win, '.plan-resets .btn', 'Use reset');
    await until(win, `[...document.querySelectorAll('dialog[open], [role="dialog"], [role="alertdialog"]')].some(d => d.textContent.includes('Use a banked Codex reset?') && d.textContent.includes('2 banked resets'))`, 'a banked reset asks before it is used');
    await shot(win, '3c-reset-question');
    await clickText(win, 'button', 'Cancel');
    await until(win, `!document.body.textContent.includes('Use a banked Codex reset?') && !!document.querySelector('.plan-resets .btn:not(:disabled)')`, 'Cancel keeps the reset');
    await shot(win, '3c-subscriptions');
    await clickText(win, '.settings-nav button', 'Usage');
    await until(win, `document.querySelector('.settings-body h2')?.textContent === 'Usage' && [...document.querySelectorAll('.usage-table tbody tr')].some(row => row.querySelector('strong')?.textContent === 'claude-opus-5-5' && [...row.querySelectorAll('td')].map(cell => cell.textContent).join() === '1,1,200,44K,900,In your plan')`, 'the Usage page lists the totals of the saved reply');
    await shot(win, '3d-usage');
    await clickText(win, '.settings-nav button', 'Models');
    await until(win, `!!document.querySelector('.settings .row')`, 'the Models page opens again');
    await clickText(win, '.settings .btn', 'Add a provider');
    await until(win, `!!document.querySelector('.preset-grid')`, 'provider form opens');
    await shot(win, '3-settings');
    // Local models: engine row, search, the file list with a fit rating, a download, and delete.
    await until(win, `[...document.querySelectorAll('.settings h3')].some(h => h.textContent === 'On this Mac') && document.querySelector('.local-engine')?.textContent.includes('Local engine')`, 'the Models pane shows the local engine');
    await until(win, `(() => { const row = document.querySelector('.local-engine'), buttons = [...row.querySelectorAll('.btn')].map(b => b.textContent); return /Needs developer tools/.test(row.textContent) ? buttons.includes('Copy command') && !buttons.includes('Install') && /xcode-select --install|brew install cmake/.test(row.querySelector('code')?.textContent) : buttons.some(b => b === 'Install' || b === 'Unload') || /llama\.cpp/.test(row.textContent); })()`, 'missing build tools replace Install with a command to copy');
    // Settings only manages local models; finding them happens in the Market.
    await until(win, `!document.querySelector('.settings .finder') && [...document.querySelectorAll('.settings .btn')].some(b => b.textContent.trim() === 'Find models in the Model Library')`, 'Settings has no model search, only a link to the Model Library');
    await win.webContents.executeJavaScript(`document.querySelector('.local-engine').scrollIntoView({ block: 'start' })`);
    await sleep(200);
    await shot(win, '3b-local');
    await clickText(win, '.settings .btn', 'Find models in the Model Library');
    await until(win, `!document.querySelector('.settings') && document.querySelector('.market-tabs button.on')?.textContent === 'Open models'`, 'the link opens the Market on open models');
    await win.webContents.executeJavaScript(`(() => { const el = document.querySelector('.market-filters [aria-label="Search open models"]'); const set = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value').set; set.call(el, 'tiny'); el.dispatchEvent(new Event('input', { bubbles: true })); })()`);
    await clickText(win, '.market-filters .btn', 'Search');
    await until(win, `document.querySelector('.finder-name')?.textContent === 'acme/tiny-GGUF'`, 'search lists the fake repository');
    await click(win, '.finder-head');
    await until(win, `document.querySelectorAll('.local-files li').length === 4 && document.querySelector('.local-files .lf-rec') && [...document.querySelectorAll('.local-files .btn')].some(b => b.disabled)`, 'files list with a recommended file and a too-big file that cannot download');
    await shot(win, '3c-market-files');
    await click(win, '.local-files .btn.primary');
    await until(win, `[...document.querySelectorAll('.local-files .btn')].some(b => b.textContent === 'Downloaded')`, 'the download finishes', 15000);
    await click(win, '.sidebar-foot .foot-btn:last-child');
    await clickText(win, '.settings-nav button', 'Models');
    await until(win, `[...document.querySelectorAll('.settings .row strong')].some(s => s.textContent === 'tiny · Q4_K_M')`, 'the downloaded model is listed');
    await win.webContents.executeJavaScript(`document.querySelector('.settings .row .icon-btn[title="Delete from this Mac"]').click()`);
    await until(win, `!!document.querySelector('.dialog .btn.danger') && document.querySelector('.dialog-title').textContent === 'Delete tiny-Q4_K_M.gguf?'`, 'delete asks first');
    await click(win, '.dialog .btn.danger');
    await until(win, `![...document.querySelectorAll('.settings .row strong')].some(s => s.textContent === 'tiny · Q4_K_M')`, 'the model is deleted');
    await clickText(win, '.settings-nav button', 'Connectors');
    await clickText(win, '.settings .row .btn', 'Connect');
    await until(win, `[...document.querySelectorAll('.settings .row .btn')].some(b => b.textContent === 'Disconnect') && document.querySelector('.settings .row').textContent.includes('1 tool')`, 'connector connects', 15000);
    await shot(win, '4a-connected');
    await clickText(win, '.settings .row .btn', 'Disconnect');
    await until(win, `document.querySelector('.settings .row .status').textContent === 'Off'`, 'connector disconnects');
    await clickText(win, '.settings .btn', 'Add a connector');
    await until(win, `document.querySelectorAll('.preset-grid .preset').length === 6`, 'connector presets');
    await clickText(win, '.preset-grid .preset', 'OpenMarket');
    await until(win, `[...document.querySelectorAll('.settings .field input')].some(input => input.value === 'https://mcp.openmarket.xyz/') && document.querySelector('.settings .check input[type="checkbox"]')?.checked === true`, 'OpenMarket preset uses the MCP endpoint with OAuth');
    await shot(win, '4-connectors');
    await clickText(win, '.settings-nav button', 'Skills');
    await until(win, `!!${find('.settings .btn', 'Manage my skills')}`, 'settings link to the skill library');
    await clickText(win, '.settings-nav button', 'General');
    await until(win, `[...document.querySelectorAll('.settings .segmented')][0] && [...document.querySelectorAll('.settings .segmented')][0].textContent === 'DarkLightSystem' && !document.querySelector('.palette')`, 'appearance has dark, light, and system and no palettes');
    await until(win, `[...document.querySelectorAll('.settings h3')].some(h => h.textContent === 'Overseer') && [...document.querySelectorAll('.settings h3')].some(h => h.textContent === 'Engineers') && !document.querySelector('.settings').textContent.includes('Haiku 5.5 + rules') && document.querySelectorAll('.overseer-models .check').length > 0 && [...document.querySelectorAll('.settings label.check')].some(l => l.textContent.trim() === 'Allow CLI engineers when plan usage is unknown' && !l.querySelector('input').checked)`, 'Overseer settings list the engineer models, with no router choice, and unknown plan usage is off');
    await clickText(win, '.settings .segmented button', 'Dark');
    await until(win, `getComputedStyle(document.body).backgroundColor === 'rgb(28, 29, 38)'`, 'dark theme is soft slate');
    await clickText(win, '.settings .segmented button', 'Light');
    await until(win, `getComputedStyle(document.body).backgroundColor === 'rgb(249, 250, 251)'`, 'light theme is soft white');
    await shot(win, '5-theme');
    await until(win, `[...document.querySelectorAll('.settings .shortcut-row')].map(r => r.textContent).join('|').match(/Show Orchestaff from any app.*⌥ Space.*\\|Orchestaff 0\\.\\d+\\.\\d+.*Check now/) !== null`, 'desktop settings show the shortcut and the version');
    await until(win, `document.querySelector('.voice-language .select-btn')?.textContent.trim() === 'English' && !document.querySelector('.settings .hint.warn')`, 'voice settings show the language and a ready helper');
    const screenSwitch = `[...document.querySelectorAll('.settings label.check')].find(l => l.textContent.includes('see and use other apps'))?.querySelector('input')`;
    await until(win, `${screenSwitch}?.checked === false && !document.querySelector('.screen-access')`, 'Screen control is off at first');
    await win.webContents.executeJavaScript(`${screenSwitch}.click()`);
    await until(win, `${screenSwitch}?.checked === true && document.querySelectorAll('.screen-access .status.ok').length === 2`, 'Screen control turns on and shows both macOS permissions');
    await win.webContents.executeJavaScript(`document.querySelector('.screen-access').scrollIntoView({ block: 'center' })`);
    await shot(win, '5-screen-control');
    const autoConnect = `[...document.querySelectorAll('.settings label.check')].find(l => l.textContent.includes('Connect automatically'))?.querySelector('input')`;
    await until(win, `${autoConnect}?.checked === true`, 'automatic connections are on at first');
    await win.webContents.executeJavaScript(`${autoConnect}.click()`);
    await until(win, `${autoConnect}?.checked === false && document.querySelector('.settings').textContent.includes('Automatic checks are off')`, 'automatic connections turn off');
    await clickText(win, '.settings .shortcut-row .btn', 'Turn off');
    await until(win, `[...document.querySelectorAll('.settings .shortcut-row .btn.shortcut')][0]?.textContent === 'Off'`, 'the shortcut turns off');
    await clickText(win, '.settings .shortcut-row .btn', 'Use ⌥ Space');
    await until(win, `[...document.querySelectorAll('.settings .shortcut-row .btn.shortcut')][0]?.textContent.includes('Space')`, 'the shortcut turns on');
    await clickText(win, '.settings .segmented button', 'System');
    await win.webContents.executeJavaScript(`document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape' }))`);
    await click(win, '.settings-close');
    await clickText(win, '.thread-row', 'Parse the release notes');
    await until(win, `document.querySelectorAll('.msg').length === 2`, 'thread reopens');
    await until(win, `['Copy', 'Edit', 'Rewind', 'Branch'].every(t => document.querySelector('.msg.user [data-tip="' + t + '"]'))`, 'user message actions');
    // Edit opens a full-width box that fits the text, then Escape puts the bubble back.
    await click(win, '.msg.user [data-tip="Edit"]');
    await until(win, `(() => { const t = document.querySelector('.edit-box textarea'); return t && t.scrollHeight <= t.clientHeight + 2 && t.getBoundingClientRect().width >= document.querySelector('.msg.user').getBoundingClientRect().width - 1; })()`, 'edit box fits its text and the column');
    await shot(win, '5b-edit');
    await win.webContents.executeJavaScript(`document.querySelector('.edit-box textarea').dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }))`);
    await until(win, `!document.querySelector('.edit-box') && !!document.querySelector('.user-bubble')`, 'Escape leaves edit');
    await click(win, '.msg.user [data-tip="Rewind"]');
    await until(win, `!!document.querySelector('.rewind-menu') && document.querySelector('.rewind-note')?.textContent.includes('Git')`, 'rewind menu opens');
    await shot(win, '6-rewind');
    await clickText(win, '.rewind-menu button', 'Rewind conversation');
    await until(win, `!document.querySelector('.msg') && document.querySelector('.composer textarea, textarea').value.includes('breaking change')`, 'rewind empties the thread and refills the composer');
    const codeThread = await win.webContents.executeJavaScript(`document.querySelector('.crumb-title')?.textContent`);
    await click(win, '.view-switch [aria-label="Chat"]');
    await until(win, `[...document.querySelectorAll('.ws-name')].some(e => e.textContent === 'Chats') && document.querySelector('.new-chat').textContent.includes('New chat')`, 'chat view lists Chats');
    await until(win, `(() => { const [a, b] = [...document.querySelectorAll('.side-action')].map(el => getComputedStyle(el)); return ['backgroundColor', 'borderTopWidth', 'color', 'fontWeight', 'height'].every(k => a[k] === b[k]) && getComputedStyle(document.querySelector('.new-chat kbd')).opacity === '0'; })()`, 'New chat looks like New Project and hides its shortcut');
    await clickText(win, '.side-action', 'New Project');
    await until(win, `!!document.querySelector('.dialog input')`, 'project name dialog opens');
    await win.webContents.executeJavaScript(`(() => { const i = document.querySelector('.dialog input'); Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value').set.call(i, 'Launch plan'); i.dispatchEvent(new Event('input', { bubbles: true })); })()`);
    await click(win, '.dialog .btn.primary');
    await until(win, `document.querySelector('.project-head h1')?.textContent === 'Launch plan'`, 'project page opens');
    await win.webContents.executeJavaScript(`(() => { const t = document.querySelector('.project .system-prompt'); Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value').set.call(t, 'Write for customers.'); t.dispatchEvent(new Event('input', { bubbles: true })); t.dispatchEvent(new FocusEvent('focusout', { bubbles: true })); t.blur(); })()`);
    await shot(win, '7-project');
    await clickText(win, '.project-head .btn', 'New chat');
    await until(win, `(document.querySelector('.composer-row [data-picker="Access mode"]')?.textContent || '').includes('Ask first') && document.querySelector('.crumb-ws')?.textContent === 'Launch plan'`, 'project chat opens with the access picker at Ask first');
    const saved = JSON.parse(fs.readFileSync(path.join(process.env.ORIN_USER_DATA, 'orin-data.json'), 'utf8'));
    await sleep(600);
    const project = JSON.parse(fs.readFileSync(path.join(process.env.ORIN_USER_DATA, 'orin-data.json'), 'utf8')).workspaces.find(w => w.kind === 'project');
    if (!project || project.instructions !== 'Write for customers.' || !fs.readFileSync(path.join(project.path, 'CLAUDE.md'), 'utf8').includes('Write for customers.')) throw new Error('Project instructions were not saved: ' + JSON.stringify(project || saved.workspaces));
    await click(win, '.view-switch [aria-label="Code"]');
    await until(win, `[...document.querySelectorAll('.ws-name')].some(e => e.textContent === 'orin') && ![...document.querySelectorAll('.ws-name')].some(e => e.textContent === 'Chats')`, 'code view lists folders only');
    await until(win, `document.querySelector('.crumb-title')?.textContent === ${JSON.stringify(codeThread)}`, 'the Code tab opens its last conversation again');
    // A workspace opens and closes with the arrow at its name, and stays closed when the list is drawn again.
    const orinGroup = `[...document.querySelectorAll('.ws')].find(w => w.querySelector('.ws-name')?.textContent === 'orin')`;
    // The arrow shows only while the pointer is in the group.
    const arrow = `${orinGroup}.querySelector('.ws-toggle svg')`;
    const point = selector => win.webContents.executeJavaScript(`(() => { document.activeElement?.blur(); const r = document.querySelector('${selector}').getBoundingClientRect(); return { x: Math.round(r.left + r.width / 2), y: Math.round(r.top + r.height / 2) }; })()`).then(at => win.webContents.sendInputEvent({ type: 'mouseMove', ...at }));
    await point('.composer textarea');
    await until(win, `getComputedStyle(${arrow}).opacity === '0'`, 'the arrow of a workspace is hidden');
    await shot(win, '1i-workspace-plain');
    await point('.ws[data-ws] .thread-row');
    await until(win, `getComputedStyle(${arrow}).opacity === '1'`, 'the arrow shows while the pointer is in the workspace');
    await shot(win, '1i-workspace-hover');
    await clickText(win, '.ws-toggle', 'orin');
    await until(win, `${orinGroup} && !${orinGroup}.querySelector('.thread-row') && ${orinGroup}.querySelector('.ws-toggle').getAttribute('aria-expanded') === 'false' && Number(${orinGroup}.querySelector('.ws-note').textContent) > 0`, 'the arrow closes a workspace and shows how many conversations it has');
    await shot(win, '1i-workspace-closed');
    await click(win, '.view-switch [aria-label="Chat"]');
    await click(win, '.view-switch [aria-label="Code"]');
    await until(win, `${orinGroup} && !${orinGroup}.querySelector('.thread-row')`, 'a closed workspace stays closed');
    await clickText(win, '.ws-toggle', 'orin');
    await until(win, `${orinGroup}.querySelectorAll('.thread-row').length > 0`, 'the arrow opens the workspace again');
    await click(win, '.view-switch [aria-label="Chat"]');
    await until(win, `document.querySelector('.crumb-ws')?.textContent === 'Launch plan' && !document.querySelector('.home')`, 'the Chat tab opens its last conversation again');
    await click(win, '.view-switch [aria-label="Code"]');
    await until(win, `document.querySelector('.crumb-title')?.textContent === ${JSON.stringify(codeThread)}`, 'the Code tab opens its last conversation after a second switch');
    await clickText(win, '.thread-row', 'Parse the release notes');
    await until(win, `document.querySelectorAll('.pane').length === 1`, 'thread opens in one pane');
    await click(win, '[title="New split pane (⌘D)"]');
    await until(win, `document.querySelectorAll('.pane').length === 2 && !!document.querySelector('.pane-divider') && !!document.querySelector('.pane.active')`, 'split pane opens');
    const before = await win.webContents.executeJavaScript(`document.querySelector('.pane').getBoundingClientRect().width`);
    const dragHandle = async (axis, dx, dy) => {
      await guardDrag(win);
      const { x, y, thickness } = await win.webContents.executeJavaScript(`(() => {
        const r = document.querySelector('.pane-divider[data-axis=${axis}]').getBoundingClientRect();
        return { x: Math.round(r.left + (r.width === 7 ? 3 : 120)), y: Math.round(r.top + (r.height === 7 ? 3 : 22)), thickness: Math.min(r.width, r.height) };
      })()`);
      if (thickness !== 7) throw new Error('Incorrect divider thickness ' + thickness);
      win.webContents.sendInputEvent({ type: 'mouseMove', x, y });
      win.webContents.sendInputEvent({ type: 'mouseDown', button: 'left', x, y, clickCount: 1 });
      win.webContents.sendInputEvent({ type: 'mouseMove', modifiers: ['leftButtonDown'], x: x + dx, y: y + dy });
      win.webContents.sendInputEvent({ type: 'mouseUp', button: 'left', x: x + dx, y: y + dy, clickCount: 1 });
    };
    await dragHandle('col', 120, 0);
    await until(win, `Math.abs(document.querySelector('.pane').getBoundingClientRect().width - ${before} - 120) < 4`, 'divider resizes panes');
    await shot(win, '8-split');
    await click(win, '.pane.active [aria-label="Pane layout"]');
    await until(win, `!!document.querySelector('.layout-grid [aria-label="2 stacked"]')`, 'layout picker opens');
    await shot(win, '8b-layout-picker');
    await click(win, '.layout-grid [aria-label="2 stacked"]');
    await until(win, `(() => { const p = [...document.querySelectorAll('.pane')]; return p.length === 2 && p[1].getBoundingClientRect().top >= p[0].getBoundingClientRect().top + 100 && !!document.querySelector('.pane-divider[data-axis=row]'); })()`, '2 stacked layout');
    await dragHandle('row', 0, 36);
    await until(win, `document.querySelector('.pane').offsetHeight > document.querySelector('.panes').offsetHeight / 2 + 30 && !document.body.classList.contains('resizing-rows')`, 'row divider resizes panes');
    await click(win, '.pane.active [aria-label="Pane layout"]');
    await until(win, `!!document.querySelector('.layout-grid [aria-label="2 by 2"]')`, 'layout picker opens for 2 by 2');
    await click(win, '.layout-grid [aria-label="2 by 2"]');
    await until(win, `document.querySelectorAll('.pane').length === 4 && document.querySelectorAll('.pane .composer textarea').length === 4 && new Set([...document.querySelectorAll('.pane .crumb-ws')].map(w => w.title)).size === 1`, '2 by 2 opens conversations in the same workspace');
    await win.webContents.executeJavaScript(`(() => {
      const el = document.querySelector('.pane.active .composer textarea');
      Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value').set.call(el, 'Keep my pane draft');
      el.dispatchEvent(new Event('input', { bubbles: true }));
    })()`);
    await until(win, `window.orin.invoke('draft:all').then(d => Object.values(d).some(v => v.text === 'Keep my pane draft'))`, 'split draft persists before shrinking');
    await click(win, '.pane .model-picker > button');
    await until(win, `(() => { const r = document.querySelector('.picker-pop:popover-open')?.getBoundingClientRect(); return r && r.top >= 0 && r.bottom <= innerHeight; })()`, 'model picker fits above the pane');
    await click(win, '.pane .model-picker > button');
    await click(win, '.pane .crumb-ws');
    await until(win, `!!document.querySelector('.pane-picker .select-btn')`, 'workspace routing menu');
    await click(win, '.pane .crumb-ws');
    await click(win, '.pane.active [aria-label="Pane layout"]');
    await until(win, `!!document.querySelector('.layout-grid [aria-label="1 left, 2 right"]')`, 'layout picker opens for main-left');
    await click(win, '.layout-grid [aria-label="1 left, 2 right"]');
    await until(win, `document.querySelectorAll('.pane').length === 3 && document.querySelectorAll('.pane .composer textarea').length === 3`, '1 left, 2 right layout');
    await shot(win, '8c-main-left');
    for (const [label, cols, rows] of [['3 side by side', 3, 1], ['3 stacked', 1, 3], ['1 top, 2 bottom', 2, 2]]) {
      await click(win, '.pane.active [aria-label="Pane layout"]');
      const selector = '.layout-grid [aria-label="' + label + '"]';
      await until(win, '!!document.querySelector(' + JSON.stringify(selector) + ')', label);
      await click(win, selector);
      await until(win, '(() => { const panes = [...document.querySelectorAll(".pane")]; return panes.length === 3 && new Set(panes.map(p => p.offsetLeft)).size === ' + cols + ' && new Set(panes.map(p => p.offsetTop)).size === ' + rows + ' && document.querySelector(".pane.active textarea")?.value === "Keep my pane draft"; })()', 'geometry and draft for ' + label);
    }
    await click(win, '.pane.active [aria-label="Pane layout"]');
    await until(win, `!!document.querySelector('.layout-grid [aria-label="2 side by side"]')`, 'layout picker opens for 2 side by side');
    await click(win, '.layout-grid [aria-label="2 side by side"]');
    await until(win, `document.querySelectorAll('.pane').length === 2 && !document.querySelector('.empty-pane')`, 'back to 2 side by side');
    await until(win, `document.querySelector('.pane.active .composer textarea')?.value === 'Keep my pane draft'`, 'active pane keeps draft through layout changes');
    const openThreadMenu = () => win.webContents.executeJavaScript(`${find('.thread-row', 'Parse the release notes')}.querySelector('.thread-more').click()`);
    await openThreadMenu();
    await until(win, `['Rename', 'Open in split pane', 'Pin to top', 'Move to workspace', 'Delete'].every(t => [...document.querySelectorAll('.menu .menu-item')].some(b => b.textContent === t))`, 'thread menu opens');
    await shot(win, '9-menu');
    // A second real click on the same button closes the menu (no close on mousedown, open again on click).
    await press(win, '.thread-row.menu-open .thread-more', ''); // '' matches the one open row
    await sleep(200);
    if (await win.webContents.executeJavaScript(`!!document.querySelector('.menu')`)) throw new Error('a second click on the thread menu button opens the menu again');
    await openThreadMenu();
    await until(win, `!!document.querySelector('.menu')`, 'thread menu opens again');
    await clickText(win, '.menu .menu-item', 'Pin to top');
    await until(win, `[...document.querySelectorAll('.ws-name')].some(e => e.textContent === 'Pinned')`, 'pinned group shows');
    await openThreadMenu();
    await press(win, '.menu .menu-item', 'Delete');
    await until(win, `!!document.querySelector('.dialog .btn.danger') && document.querySelector('.dialog-title').textContent.includes('Parse the release notes')`, 'a real click on Delete opens the delete dialog');
    await shot(win, '9b-delete');
    await clickText(win, '.dialog .btn', 'Cancel');
    await until(win, `!document.querySelector('.dialog')`, 'delete dialog cancels');
    await click(win, '.pane.active [title="Focus mode (⇧⌘F)"]');
    await until(win, `!!document.querySelector('.app.focus') && !document.querySelector('.sidebar') && document.querySelectorAll('.pane').length === 1`, 'focus mode fills the window');
    await shot(win, '10-focus');
    await win.webContents.executeJavaScript(`document.body.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }))`);
    await until(win, `!document.querySelector('.app.focus') && !!document.querySelector('.sidebar') && document.querySelectorAll('.pane').length === 2`, 'Escape leaves focus mode and the panes return');
    // The macOS full-screen transition can still be moving the window after React exits focus mode.
    await sleep(1000);
    win.focus();
    // Drag with real mouse input, as a user does: a press, small moves, and a release. Mid-drag, a neighbour has slid aside.
    const centre = code => win.webContents.executeJavaScript(`(() => { const r = (${code}).getBoundingClientRect(); return { x: Math.round(r.left + Math.min(40, r.width / 2)), y: Math.round(r.top + r.height / 2) }; })()`);
    const mouseDrag = async (from, to, during) => {
      await guardDrag(win);
      win.webContents.sendInputEvent({ type: 'mouseDown', x: from.x, y: from.y, button: 'left', clickCount: 1 });
      // A person holds the item a moment first. By then its pressed look has made it smaller, and the drag must not measure that.
      await sleep(200);
      for (let i = 1; i <= 16; i++) { win.webContents.sendInputEvent({ type: 'mouseMove', x: from.x, y: Math.round(from.y + (to.y - from.y) * i / 16), modifiers: ['leftButtonDown'] }); await sleep(20); }
      // A stray move, as from the user's mouse: the guard drops it, so the drop still lands at `to`.
      win.webContents.sendInputEvent({ type: 'mouseMove', x: from.x + 600, y: from.y });
      // Chromium hands mouse moves to the page with the next frame, which comes late on a busy machine. Without this wait the
      // check could read the page before the last move. The button is still down, so a neighbour that slid aside stays there.
      let seen = !during;
      for (const end = Date.now() + 2000 * slow(); !seen && Date.now() < end; await sleep(50)) seen = await win.webContents.executeJavaScript(during);
      win.webContents.sendInputEvent({ type: 'mouseUp', x: to.x, y: to.y, button: 'left', clickCount: 1 });
      await sleep(400);
      return seen;
    };
    const list = `[...document.querySelectorAll('.ws')].find(w => w.querySelectorAll(':scope > .thread-row').length > 1)`;
    const order = () => win.webContents.executeJavaScript(`[...${list}.querySelectorAll(':scope > .thread-row .thread-title')].map(t => t.textContent)`);
    const listed = await order();
    const slid = await mouseDrag(await centre(`[...${list}.querySelectorAll(':scope > .thread-row')].at(-1)`), await centre(`${list}.querySelector(':scope > .thread-row')`),
      `[...${list}.querySelectorAll(':scope > .thread-row')].some(r => !r.classList.contains('sorting') && /translateY\\(\\d/.test(r.style.transform)) && !!${list}.querySelector('.thread-row.sorting')`);
    if (!slid) throw new Error('No row slid aside during the drag.');
    await until(win, `(${JSON.stringify(listed)}).at(-1) === [...${list}.querySelectorAll(':scope > .thread-row .thread-title')][0].textContent && ![...document.querySelectorAll('.thread-row')].some(r => r.style.transform)`, 'dragging a conversation reorders the list');
    if ((await order()).length !== listed.length) throw new Error('The drag changed the number of rows.');
    // Whole groups move by their header the same way.
    const groupNames = () => win.webContents.executeJavaScript(`[...document.querySelectorAll('.ws-list > .ws[data-ws] .ws-name')].map(n => n.textContent)`);
    let names = await groupNames(), switched = false;
    if (names.length < 2) { switched = true; await click(win, '.view-switch button:not(.on)'); await until(win, `document.querySelectorAll('.ws-list > .ws[data-ws]').length >= 2`, 'the other tab has two groups'); names = await groupNames(); }
    const groupSlid = await mouseDrag(await centre(`[...document.querySelectorAll('.ws-list > .ws[data-ws]')].at(-1).querySelector('.ws-name')`), await centre(`document.querySelector('.ws-list > .ws[data-ws] .ws-head')`),
      `[...document.querySelectorAll('.ws-list > .ws[data-ws]')].some(w => !w.classList.contains('sorting') && /translateY\\(\\d/.test(w.style.transform))`);
    if (!groupSlid) throw new Error('No group slid aside during the drag.');
    await until(win, `(${JSON.stringify(names)}).at(-1) === document.querySelector('.ws-list > .ws[data-ws] .ws-name')?.textContent`, 'dragging a group header moves the whole group to the top');
    if (switched) { await click(win, '.view-switch button:not(.on)'); await until(win, `[...document.querySelectorAll('.thread-row')].some(r => r.textContent.includes('Quarterly table'))`, 'the first tab shows again'); }
    // Terminal: the button at the top right opens tmux in xterm.js; pasted text reaches the shell and shows on screen.
    await click(win, '.top-actions [title="Terminal (tmux)"]');
    await until(win, `!!document.querySelector('[data-picker="Terminal workspace"]') && /\\[orin-/.test(document.querySelector('.xterm-rows')?.textContent || '')`, 'the Terminal page runs tmux', 30000);
    // The session of the selected workspace. A second workspace gets its own, and the first one keeps its screen.
    const sessions = () => execFileSync(require('../electron/terminal').tmuxPath(), ['-L', process.env.ORIN_TMUX_SOCKET, 'list-sessions', '-F', '#{session_name}'], { encoding: 'utf8' }).trim().split('\n');
    const [session] = sessions();
    { const tmuxBin = require('../electron/terminal').tmuxPath(); const style = execFileSync(tmuxBin, ['-L', process.env.ORIN_TMUX_SOCKET, 'display', '-p', '-t', session, '#{status-style}'], { encoding: 'utf8' }).trim();
      if (style !== 'bg=default,fg=colour244') throw new Error(`the tmux status bar is not monochrome: ${style}`); }
    await win.webContents.executeJavaScript(`(() => { const data = new DataTransfer(); data.setData('text/plain', 'echo orin-smoke-input'); document.querySelector('.xterm-helper-textarea').dispatchEvent(new ClipboardEvent('paste', { bubbles: true, cancelable: true, clipboardData: data })); })()`);
    await until(win, `(document.querySelector('.xterm-rows')?.textContent || '').includes('echo orin-smoke-input')`, 'typed text reaches tmux', 10000);
    {
      const tmuxBin = require('../electron/terminal').tmuxPath();
      const readTmux = fmt => execFileSync(tmuxBin, ['-L', process.env.ORIN_TMUX_SOCKET, 'display', '-p', '-t', `=${session}:`, fmt], { encoding: 'utf8' }).trim();
      const waitPanes = async target => {
        const end = Date.now() + 10000 * slow();
        while (Date.now() < end) { if (readTmux('#{window_panes}') === String(target)) return; await sleep(100); }
        throw new Error(`Timed out waiting for ${target} tmux panes (got ${readTmux('#{window_panes}')})`);
      };
      await win.webContents.executeJavaScript(`document.activeElement.blur()`);
      await click(win, '[aria-label="Split right (⌘D)"]');
      await waitPanes(2);
      await until(win, `document.activeElement?.matches('.xterm-helper-textarea')`, 'a split gives the focus back to the terminal');
      await click(win, '[aria-label="tmux layout"]');
      await until(win, `!!document.querySelector('.layout-grid [aria-label="1 left, 2 right"]')`, 'tmux layout picker opens');
      // A menu that opens before the layout answers stays open: the terminal takes the focus only if the user did not move it.
      let releaseLayout;
      layoutHeld = new Promise(resolve => { releaseLayout = resolve; });
      const picker = '[data-picker="Terminal workspace"]';
      await click(win, '.layout-grid [aria-label="1 left, 2 right"]');
      await waitPanes(3);
      await click(win, picker);
      await until(win, `!!document.activeElement?.closest('.option-pop:popover-open')`, 'the workspace picker opens during a layout change');
      releaseLayout(); layoutHeld = null;
      await until(win, `document.querySelectorAll('[aria-label="tmux layout"] line').length === 2`, 'the layout button shows the new layout');
      await sleep(200);
      if (!await win.webContents.executeJavaScript(`!!document.activeElement?.closest('.option-pop:popover-open')`)) throw new Error('the end of a layout change closed the workspace picker');
      await click(win, picker);
      await until(win, `!document.querySelector('.option-pop')`, 'the workspace picker closes');
      await click(win, '[aria-label="tmux layout"]');
      await click(win, '.layout-grid [aria-label="1 left, 2 right"]');
      await until(win, `document.activeElement?.matches('.xterm-helper-textarea')`, 'a layout gives the focus back to the terminal');
      const mouse = execFileSync(tmuxBin, ['-L', process.env.ORIN_TMUX_SOCKET, 'show', '-t', session, '-v', 'mouse'], { encoding: 'utf8' }).trim();
      if (mouse !== 'on') throw new Error(`tmux mouse mode is not on: ${mouse}`);
    }
    await shot(win, '11-terminal');
    {
      const second = fs.mkdtempSync(path.join(app.getPath('userData'), 'second-'));
      const pick = name => choose(win, '[data-picker="Terminal workspace"]', name);
      const screen = `(document.querySelector('.xterm-rows')?.textContent || '')`;
      openTarget = second;
      const added = await win.webContents.executeJavaScript(`window.orin.invoke('workspace:choose')`);
      openTarget = null;
      await pick(added.name);
      await until(win, `${screen}.includes('[orin-second') && !${screen}.includes('echo orin-smoke-input')`, 'another workspace opens its own terminal', 30000);
      if (sessions().length !== 2) throw new Error('two workspaces do not have two tmux sessions: ' + sessions());
      await pick('orin');
      await until(win, `${screen}.includes('echo orin-smoke-input')`, 'the first workspace shows its terminal again', 30000);
      await win.webContents.executeJavaScript(`window.orin.invoke('workspace:remove', ${JSON.stringify(added.id)})`);
    }
    await clickText(win, '.thread-row', 'Quarterly table');
    await until(win, `!document.querySelector('.xterm') && !document.querySelector('.foot-btn.on') && document.querySelector('.crumb-title')?.textContent === 'Quarterly table'`, 'a conversation replaces the Terminal page');
    // A Mac without a trackpad shows permanent scroll bars, and they take width. The composer leaves them free, without a resize loop.
    // Only a pane under the composer's maximum width changes the composer's own width.
    const wide = win.getSize();
    win.setSize(900, 600);
    for (const px of [30, 0]) {
      const css = await win.webContents.insertCSS(`.thread .scroller { scrollbar-width: auto !important; scrollbar-color: auto !important; } .thread .scroller::-webkit-scrollbar { width: ${px}px !important; }`);
      await until(win, `(() => { const el = document.querySelector('.thread .scroller'), bar = el.offsetWidth - el.clientWidth; return bar === ${2 * px} && getComputedStyle(document.querySelector('.thread > .composer-wrap')).right === bar + 'px'; })()`, `the composer leaves a scroll bar of ${px} px free`);
      await win.webContents.removeInsertedCSS(css);
    }
    win.setSize(...wide);
    await click(win, '.top-actions [title="Focus mode (⇧⌘F)"]');
    await until(win, `(l => l.length > 0 && l.every(e => getComputedStyle(e, '::before').content === 'none'))([...document.querySelectorAll('.app.focus .msg.assistant > :is(.prose, .tool)')])`, 'focus mode shows no bullets');
    await win.webContents.executeJavaScript(`document.body.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }))`);
    await until(win, `!document.querySelector('.app.focus') && !!document.querySelector('.top-actions [title="Terminal (tmux)"]')`, 'Escape leaves focus mode after bullet check');
    await click(win, '.top-actions [title="Terminal (tmux)"]');
    await until(win, `/\\[orin-/.test(document.querySelector('.xterm-rows')?.textContent || '')`, 'the header button opens the Terminal page and attaches again', 30000);
    await until(win, `(document.querySelector('.xterm-rows')?.textContent || '').includes('echo orin-smoke-input')`, 'the tmux session kept its screen');
    if (errors.length) throw new Error('Console errors:\n' + errors.join('\n'));
    // Workspace removal must wait for attachment cleanup before confirming success.
    const fsp = require('node:fs/promises');
    const removeFiles = fsp.rm;
    fsp.rm = async (target, options) => {
      if (String(target).includes(`${path.sep}Files${path.sep}`)) await sleep(100);
      return removeFiles(target, options);
    };
    try {
      const removedThread = await win.webContents.executeJavaScript(`(async () => {
        const workspace = await window.orin.invoke('project:create', 'Deletion probe');
        const thread = await window.orin.invoke('thread:new', workspace.id, { connectionId: 'claude-code', model: '', effort: '', mode: 'ask' });
        await window.orin.invoke('files:attach-data', thread.id, { name: 'private.txt', data: btoa('private attachment') });
        // A path that no drop or paste granted attaches nothing.
        const ungranted = await window.orin.invoke('files:attach', thread.id, ['/etc/hosts']);
        await window.orin.invoke('workspace:remove', workspace.id);
        return ungranted.length ? 'ungranted attach' : thread.id;
      })()`);
      if (removedThread === 'ungranted attach') throw new Error('files:attach accepted a path without a grant');
      if (fs.existsSync(path.join(process.env.ORIN_USER_DATA, 'Files', removedThread))) throw new Error('Workspace deletion returned before private attachments were removed');
    } finally { fsp.rm = removeFiles; }
    // Export as JSON from the thread menu, then File → Import Conversation makes a new conversation with the same messages and files.
    saveTarget = path.join(ghBin, 'export.json');
    await win.webContents.executeJavaScript(`${find('.thread-row', 'Quarterly table')}.querySelector('.thread-more').click()`);
    await clickText(win, '.menu .menu-item', 'Export as JSON');
    for (let i = 0; i < 50 && !fs.existsSync(saveTarget); i++) await sleep(100);
    const exported = JSON.parse(fs.readFileSync(saveTarget, 'utf8'));
    if (exported.format !== 'orin-conversation' || !exported.messages.some(m => m.parts.some(p => p.type === 'file' && p.name === 'brief.txt' && Buffer.from(p.data, 'base64').toString() === 'Q3 figures'))) throw new Error('the JSON export misses the attached file');
    saveTarget = null; openTarget = path.join(ghBin, 'export.json');
    win.webContents.send('menu', 'import');
    await until(win, `[...document.querySelectorAll('.thread-row .thread-title')].filter(e => e.textContent.startsWith('Quarterly table')).length === 2 && /Make a table of the totals/.test(document.querySelector('.pane .thread')?.textContent || '') && [...document.querySelectorAll('.pane .tile')].some(e => e.textContent.includes('brief.txt'))`, 'an imported conversation opens with the same messages and files');
    openTarget = null;
    await until(win, `[...document.querySelectorAll('.inline-visual button')].some(button => button.textContent === 'Open artifact')`, 'imported visual retains promotion');
    await click(win, '.artifact-pill');
    await until(win, `!!document.querySelector('.artifact-panel [data-picker="Artifact version"]')`, 'imported artifact opens');
    await click(win, '.artifact-panel [data-picker="Artifact version"]');
    await until(win, `document.querySelectorAll('.artifact-panel [role="option"]').length === 3`, 'imported artifact retains restore');
    await key(win, 'Escape');
    await click(win, '[aria-label="Close artifacts"]');
    const imported = await win.webContents.executeJavaScript(`window.orin.invoke('state').then(s => s.threads.find(t => t.title === 'Quarterly table' && t.replay)?.id)`);
    if (!imported) throw new Error('the imported conversation is not marked to replay its transcript');
    await win.webContents.executeJavaScript(`window.orin.invoke('thread:delete', ${JSON.stringify(imported)})`);
    await until(win, `[...document.querySelectorAll('.thread-row .thread-title')].filter(e => e.textContent.startsWith('Quarterly table')).length === 1`, 'the imported copy is deleted');
    openTarget = path.join(ghBin, 'long.json');
    fs.writeFileSync(openTarget, JSON.stringify({ format: 'orin-conversation', version: 1, title: 'Long thread',
      messages: Array.from({ length: 90 }, (_, i) => ({ role: i % 2 ? 'assistant' : 'user', parts: [text('Turn ' + i)] })) }));
    win.webContents.send('menu', 'import');
    await until(win, `document.querySelector('.pane .load-more') && document.querySelector('.pane .column').textContent.includes('Turn 89')`, 'long history starts paged');
    await focusMessages('.pane:has(.load-more) .scroller');
    await key(win, 'Up');
    await until(win, `document.querySelector('.pane:has(.load-more) .input-position')?.textContent === 'Input 45 of 45'`, 'previous selects last input');
    await key(win, 'Down');
    await until(win, `[...document.querySelectorAll('.pane')].some(p => p.querySelector('.input-position')?.textContent === 'Input 1 of 45' && p.querySelector('.msg.user')?.textContent.includes('Turn 0') && p.querySelector('.scroller').scrollTop < 60)`, 'next wraps to the first input beyond the initial page');
    await win.webContents.executeJavaScript(`document.querySelector('.pane .composer textarea').dispatchEvent(new KeyboardEvent('keydown', { bubbles: true, key: 'ArrowDown', metaKey: true, altKey: true }))`);
    await until(win, `document.querySelector('.input-position')?.textContent === 'Input 2 of 45'`, 'keyboard advances to the next user input');
    await win.webContents.executeJavaScript(`document.querySelector('.pane .composer textarea').focus()`);
    await key(win, 'Down');
    if (await win.webContents.executeJavaScript(`document.querySelector('.input-position').textContent`) !== 'Input 2 of 45') throw new Error('An arrow key in the message box moves the conversation.');
    // An unsent draft survives a reload of the window (the renderer starts again; main keeps the draft).
    await win.webContents.executeJavaScript(`document.querySelector('.pane .composer textarea').focus()`);
    await win.webContents.insertText('draft that must survive');
    await sleep(700);
    const savedDrafts = JSON.parse(fs.readFileSync(path.join(process.env.ORIN_USER_DATA, 'orin-drafts.json'), 'utf8'));
    if (!Object.values(savedDrafts).some(d => d.text === 'draft that must survive')) throw new Error('the draft was not saved to orin-drafts.json');
    win.webContents.reload();
    await until(win, `!!document.querySelector('.sidebar .thread-row')`, 'the window loads again', 10000);
    if (!await win.webContents.executeJavaScript(`!![...document.querySelectorAll('.composer textarea')].find(t => t.value === 'draft that must survive')`)) await clickText(win, '.thread-row', 'Long thread');
    await until(win, `[...document.querySelectorAll('.composer textarea')].some(t => t.value === 'draft that must survive')`, 'a reload restores the unsent draft');
    // Compare: the same message goes to this conversation and to a copy on another model, side by side. Both run on a
    // fake OpenAI-compatible server, so no real CLI or plan is used.
    let skillRequests = 0;
    const fakeApi = require('node:http').createServer((req, res) => {
      let body = '';
      req.on('data', c => { body += c; });
      req.on('end', () => {
        if (req.url.endsWith('/models')) { res.writeHead(200, { 'Content-Type': 'application/json' }); res.end(JSON.stringify({ object: 'list', data: [{ id: 'fake-a', object: 'model' }, { id: 'fake-b', object: 'model' }] })); return; }
        const request = JSON.parse(body || '{}');
        if (!request.stream) { res.writeHead(200, { 'Content-Type': 'application/json' }); res.end(JSON.stringify({ id: 'y', object: 'chat.completion', choices: [{ index: 0, finish_reason: 'stop', message: { role: 'assistant', content: '[]' } }] })); return; }
        res.writeHead(200, { 'Content-Type': 'text/event-stream' });
        const isDraft = request.messages?.[0]?.content?.startsWith('Return a complete reusable SKILL.md');
        if (isDraft) skillRequests++;
        // SCREEN-SMOKE: the model looks at an app, then acts in it, then answers.
        const screenCalls = (request.messages || []).filter(m => m.role === 'tool').length;
        if (JSON.stringify(request.messages || []).includes('SCREEN-SMOKE') && screenCalls < 2) {
          const [name, args] = screenCalls ? ['orin__screen_act', { purpose: 'Save the note', steps: [{ action: 'click', control: 1 }, { action: 'type', text: 'Hello' }] }] : ['orin__screen_look', {}];
          if (screenCalls && !JSON.stringify(request.messages).includes('data:image/jpeg;base64')) throw new Error('the picture did not reach the model');
          res.write(`data: ${JSON.stringify({ id: 'x', object: 'chat.completion.chunk', choices: [{ index: 0, delta: { tool_calls: [{ index: 0, id: `screen${screenCalls}`, type: 'function', function: { name, arguments: JSON.stringify(args) } }] }, finish_reason: 'tool_calls' }] })}\n\n`);
          res.end('data: [DONE]\n\n');
          return;
        }
        // ASK-ME: the model asks a question through Orchestaff's ask_user tool, then reports the answer it got.
        const answered = request.messages?.find(m => m.role === 'tool');
        if (JSON.stringify(request.messages || []).includes('ASK-ME') && !answered) {
          const args = { questions: [{ question: 'Which colour?', header: 'Colour', options: [{ label: 'Blue', description: 'Cool' }, { label: 'Red', description: 'Warm' }] }] };
          res.write(`data: ${JSON.stringify({ id: 'x', object: 'chat.completion.chunk', choices: [{ index: 0, delta: { tool_calls: [{ index: 0, id: 'ask1', type: 'function', function: { name: 'orin__ask_user', arguments: JSON.stringify(args) } }] }, finish_reason: 'tool_calls' }] })}\n\n`);
          res.end('data: [DONE]\n\n');
          return;
        }
        // TEAM-SMOKE: the chief gives its report one task, then ends when it has the result.
        const asked = JSON.stringify(request.messages?.findLast(m => m.role === 'user')?.content || '');
        const report = asked.includes('TEAM-SMOKE') && asked.includes('## Your team') && asked.match(/\(id: ([\w-]+)\)/)?.[1];
        const content = asked.includes('Write the handoff of this conversation') ? '## Done\nThe notes are written.\n## Drift from the first request\nNone.\n## Commit message\nAdd the notes' : report ? 'I assign the work.\n\n```orin-delegate\n' + JSON.stringify([{ agent: report, task: 'Check the build.' }]) + '\n```' : asked.includes('The agents finished.') ? 'The team is done.\n\n```orin-memory\n[{"add": "A fact."}]\n```' : isDraft ? '---\nname: saved-steps\ndescription: Reuse the steps.\n---\n# Draft steps' : answered ? `Answer recorded: ${answered.content}` : `Answer from ${request.model}`;
        res.write(`data: ${JSON.stringify({ id: 'x', object: 'chat.completion.chunk', choices: [{ index: 0, delta: { content }, finish_reason: 'stop' }] })}\n\n`);
        res.end('data: [DONE]\n\n');
      });
    });
    await new Promise(resolve => fakeApi.listen(0, '127.0.0.1', resolve));
    const compareIds = await win.webContents.executeJavaScript(`(async () => {
      const connectionId = await window.orin.invoke('connection:save', { preset: 'custom', name: 'Fake API', baseURL: 'http://127.0.0.1:${fakeApi.address().port}/v1' });
      const thread = await window.orin.invoke('thread:new', 'w1');
      await window.orin.invoke('models:refresh', connectionId);
      await window.orin.invoke('thread:settings', thread.id, { connectionId, model: 'fake-a' });
      return { connectionId, threadId: thread.id };
    })()`);
    win.webContents.send('open-thread', compareIds.threadId);
    await until(win, `[...document.querySelectorAll('.chip[title="Choose a model"] .chip-label')].some(l => l.textContent.includes('fake-a'))`, 'the compare conversation opens on the fake API');
    await win.webContents.executeJavaScript(`[...document.querySelectorAll('.pane')].find(p => p.querySelector('.chip[title="Choose a model"] .chip-label')?.textContent.includes('fake-a')).querySelector('.composer textarea').focus()`);
    await win.webContents.insertText('Compare this');
    await win.webContents.executeJavaScript(`document.activeElement.closest('.composer-wrap').querySelector('[aria-label="Add files and more"]').click()`);
    await until(win, `[...document.querySelectorAll('.menu .menu-item')].some(b => b.textContent.startsWith('Compare') && !b.disabled)`, 'Compare is on once the draft has text');
    await clickText(win, '.menu .menu-item', 'Compare with another model');
    await until(win, `[...document.querySelectorAll('.picker-pop .pick-item')].some(i => i.textContent.includes('fake-b'))`, 'Compare opens the model chooser');
    await clickText(win, '.picker-pop .pick-item', 'fake-b');
    await until(win, `document.querySelector('.dialog-title')?.textContent.startsWith('Compare with fake-b')`, 'Compare asks before it sends to two models');
    await clickText(win, '.dialog .btn', 'Send to both');
    await until(win, `[...document.querySelectorAll('.pane')].some(p => p.querySelector('.compare-strip') && p.textContent.includes('Answer from fake-b')) && [...document.querySelectorAll('.pane')].some(p => !p.querySelector('.compare-strip') && p.textContent.includes('Answer from fake-a'))`, 'both models answer side by side', 15000);
    await shot(win, '12-compare');
    await until(win, `[...document.querySelectorAll('.thread-row .thread-title')].some(t => t.textContent === 'Compare this · compare')`, 'the copy takes its title from the message');
    await win.webContents.executeJavaScript(`[...document.querySelectorAll('.compare-strip .task-stop')].find(b => b.textContent === 'Apply to my folder')?.click()`);
    await until(win, `document.querySelector('.toast')?.textContent === 'The copy changed no files.'`, 'Apply with no changes moves nothing');
    const saveSkill = `[...document.querySelectorAll('.msg.assistant')].find(m => m.textContent.includes('Answer from fake-a'))?.querySelector('[aria-label="Save as skill"]')`;
    await until(win, `!!${saveSkill}`, 'the fake API reply offers Save as skill');
    await win.webContents.executeJavaScript(`${saveSkill}.click()`);
    await until(win, `document.querySelector('.dialog-title')?.textContent === 'Save as skill?'`, 'ask before using quota');
    if (skillRequests) throw new Error('Skill generation started without a click');
    await clickText(win, '.dialog .btn', 'Generate draft');
    await until(win, `document.querySelector('.skill-editor')?.value.includes('Draft steps')`, 'generated skill opens as a draft');
    await click(win, '.skill-review .primary');
    await until(win, `document.querySelector('.skill-rename input')?.value === 'saved-steps'`, 'generated draft ready for review');
    await clickText(win, '.skill-review .btn', 'Edit draft');
    await until(win, `!!document.querySelector('.skill-editor')`, 'editing returns to the draft');
    await click(win, '.skill-review .primary');
    await until(win, `document.querySelector('.skill-review .primary')?.textContent === 'Install'`, 'edited draft is reviewed again');
    await click(win, '.skill-review .primary');
    await until(win, `window.orin.invoke('skills:list', 'w1').then(v => v.library.some(s => s.name === 'saved-steps' && s.active))`, 'generated skill installed only on approval');
    if (skillRequests !== 1) throw new Error('Editing or reviewing sent an extra model request');
    // Screen control: the look and the actions each wait for the user, also in Full access. Actions have no Always allow.
    const screenId = await win.webContents.executeJavaScript(`(async () => {
      const thread = await window.orin.invoke('thread:new', 'w1');
      await window.orin.invoke('thread:settings', thread.id, { connectionId: ${JSON.stringify(compareIds.connectionId)}, model: 'fake-a', mode: 'full' });
      await window.orin.invoke('run:send', thread.id, { text: 'SCREEN-SMOKE save my note' });
      return thread.id;
    })()`);
    win.webContents.send('open-thread', screenId);
    const screenCard = text => `[...document.querySelectorAll('[aria-label="Tool approval"]')].find(c => c.textContent.includes(${JSON.stringify(text)}))`;
    // A press with no pointer counts only on the focused button.
    const allowScreen = async text => { await until(win, `(() => { const b = [...(${screenCard(text)}?.querySelectorAll('button') || [])].find(b => b.textContent.trim() === 'Allow once'); return !!b && !b.disabled && b.getAttribute('aria-disabled') !== 'true'; })()`, `${text}: Allow once is ready`); await win.webContents.executeJavaScript(`(() => { const b = [...${screenCard(text)}.querySelectorAll('button')].find(b => b.textContent.trim() === 'Allow once'); b.focus(); b.click(); })()`); };
    await allowScreen('look at Notes');
    await until(win, `/Click button "Save"[\\s\\S]*Type: Hello/.test(${screenCard('act in Notes')}?.textContent || '') && !/Allow every/.test(${screenCard('act in Notes')}.textContent)`, 'the card of the actions lists each step and has no grant for later');
    await shot(win, '12-screen-control');
    await allowScreen('act in Notes');
    await until(win, `window.orin.invoke('thread', ${JSON.stringify(screenId)}).then(t => !t.live && /Done: 2 of 2 steps/.test(JSON.stringify(t.messages)) && !JSON.stringify(t.messages).includes('base64'))`, 'the actions run after the approval, and the picture is not saved');
    await win.webContents.executeJavaScript(`window.orin.invoke('thread:delete', ${JSON.stringify(screenId)})`);
    // A real question from the model waits in main (electron/pending-decisions.js): a window reload shows it again,
    // it can be answered once, and the run continues with the answer.
    const askId = await win.webContents.executeJavaScript(`(async () => {
      const thread = await window.orin.invoke('thread:new', 'w1');
      await window.orin.invoke('thread:settings', thread.id, { connectionId: ${JSON.stringify(compareIds.connectionId)}, model: 'fake-a' });
      await window.orin.invoke('run:send', thread.id, { text: 'ASK-ME which colour' });
      return thread.id;
    })()`);
    win.webContents.send('open-thread', askId);
    await until(win, `[...document.querySelectorAll('.question')].some(q => q.textContent.includes('Which colour?'))`, 'a model question from a real run shows');
    win.webContents.reload();
    await until(win, `!!document.querySelector('.sidebar .thread-row')`, 'the window loads again with a question waiting', 10000);
    win.webContents.send('open-thread', askId);
    await until(win, `[...document.querySelectorAll('.question')].some(q => q.textContent.includes('Which colour?'))`, 'a reload shows the waiting question again');
    const pendingId = await win.webContents.executeJavaScript(`window.orin.invoke('decisions:pending').then(list => list.length === 1 && list[0].threadId === ${JSON.stringify(askId)} ? list[0].id : null)`);
    if (!pendingId) throw new Error('main does not list exactly the one waiting question');
    await until(win, `!!document.querySelector('.question:not([data-guarded])')`, 'the waiting question settles before answering');
    await clickText(win, '.question-option', 'Blue');
    await until(win, `[...document.querySelectorAll('.question-option')].find(b => b.textContent.includes('Blue'))?.getAttribute('aria-pressed') === 'true'`, 'Blue option is selected');
    await until(win, `!!document.querySelector('.question:not([data-guarded])')`, 'the question accepts input');
    await clickText(win, '.question .btn', 'Send answers');
    await until(win, `[...document.querySelectorAll('.msg.assistant')].some(m => m.textContent.includes('Answer recorded') && m.textContent.includes('Blue'))`, 'the run continues with the answer');
    // The time stays at the end of a finished reply, also in focus mode, after the live timer is gone.
    const worked = `!document.querySelector('.activity-time') && (e => !!e && /^Worked for (\\d+s|\\d+m \\d\\ds)$/.test(e.textContent) && e.offsetHeight > 0 && getComputedStyle(e).opacity === '1')([...document.querySelectorAll('.msg.assistant .msg-time')].at(-1))`;
    await until(win, worked, 'a finished reply shows the time it took');
    await shot(win, '10-time');
    await click(win, '.top-actions [title="Focus mode (⇧⌘F)"]');
    await until(win, `!!document.querySelector('.app.focus') && ${worked}`, 'focus mode shows the time too');
    await win.webContents.executeJavaScript(`document.body.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }))`);
    await until(win, `!document.querySelector('.app.focus')`, 'Escape leaves focus mode after the time check');
    if (await win.webContents.executeJavaScript(`window.orin.invoke('run:answer', ${JSON.stringify(pendingId)}, { 0: ['Red'] })`) !== false) throw new Error('a settled question accepted a second answer');
    if ((await win.webContents.executeJavaScript(`window.orin.invoke('decisions:pending')`)).length) throw new Error('an answered question is still pending');
    await win.webContents.executeJavaScript(`window.orin.invoke('thread:delete', ${JSON.stringify(askId)})`);
    await until(win, `!!document.querySelector('.thread') && !document.querySelector('.thread').textContent.includes('Which colour?')`, 'the deleted conversation leaves the page');
    // Sent user message mention chips: real send with @ref and inline `@ref`, verified in dark and light themes.
    const mentionPrompt = `Ask @${pickedRef} and keep \`@${pickedRef}\` plain\n\n99. Review\n100. Reply`;
    const mentionId = await win.webContents.executeJavaScript(`(async () => {
      const thread = await window.orin.invoke('thread:new', 'w1');
      await window.orin.invoke('thread:settings', thread.id, { connectionId: ${JSON.stringify(compareIds.connectionId)}, model: 'fake-a' });
      await window.orin.invoke('run:send', thread.id, { text: ${JSON.stringify(mentionPrompt)} });
      return thread.id;
    })()`);
    win.webContents.send('open-thread', mentionId);
    await until(win, `(() => {
      const bubble = document.querySelector('.user-bubble');
      if (!bubble) return false;
      const chips = [...bubble.querySelectorAll('.mention-chip')];
      const code = bubble.querySelector('code');
      const list = bubble.querySelector('ol');
      return chips.length === 1 && !!chips[0].querySelector('.mention-logo .logo') && chips[0].textContent === '@' + ${JSON.stringify(pickedRef)} && code?.textContent === '@' + ${JSON.stringify(pickedRef)} && !code.closest('.mention-chip') && list?.start === 99 && list.style.getPropertyValue('--list-marker-width') === '3';
    })()`, 'sent user message draws a mention chip with logo, keeps inline code plain, and sizes its list marker');
    await shot(win, '10-user-mention-chip');
    await until(win, `[...document.querySelectorAll('.msg.assistant')].some(m => m.textContent.includes('Answer from fake-a'))`, 'mention run finishes before cleanup');
    await win.webContents.executeJavaScript(`window.orin.invoke('thread:delete', ${JSON.stringify(mentionId)})`);
    await until(win, `!!document.querySelector('.thread') && !document.querySelector('.thread').textContent.includes(${JSON.stringify(pickedRef)})`, 'the mention conversation leaves the page');
    // Manage a saved profile on the Agents page, then remove it before the routine exercise.
    const setAgentField = (selector, value) => win.webContents.executeJavaScript(`(() => { const el = document.querySelector(${JSON.stringify(selector)}); const proto = el.tagName === 'TEXTAREA' ? HTMLTextAreaElement.prototype : HTMLInputElement.prototype; Object.getOwnPropertyDescriptor(proto, 'value').set.call(el, ${JSON.stringify(value)}); el.dispatchEvent(new Event('input', { bubbles: true })); })()`);
    const conversation = await win.webContents.executeJavaScript(`document.querySelector('.thread')?.textContent.slice(0, 200)`);
    const searchThreads = await win.webContents.executeJavaScript(`(async () => {
      const ids = [];
      for (let i = 0; i < 28; i++) {
        const thread = await window.orin.invoke('thread:new', 'w1');
        await window.orin.invoke('thread:rename', thread.id, 'Agents sidebar search fixture ' + i);
        ids.push(thread.id);
      }
      return ids;
    })()`);
    await setAgentField('.side-search input', 'Agents sidebar search fixture');
    await until(win, `document.querySelectorAll('.ws-list .thread-row').length === 28 && document.querySelector('.ws-list').scrollHeight > document.querySelector('.ws-list').clientHeight`, 'the earlier search has enough results to scroll');
    const conversationScroll = await win.webContents.executeJavaScript(`(() => {
      const list = document.querySelector('.ws-list');
      list.scrollTop = 96;
      return list.scrollTop;
    })()`);
    await click(win, '.view-switch [aria-label="Agents"]');
    await until(win, `document.querySelector('.ag-head h1')?.textContent === 'Overview' && !!document.querySelector('.ag-starter:not(:disabled)')`, 'the Agents overview loads');
    await until(win, `document.querySelectorAll('.app > aside, .agents-page nav').length === 1 && !!document.querySelector('.sidebar .ag-nav') && !document.querySelector('.sidebar :is(.thread-row, .ws-list, .ws, .new-chat, [aria-label="Search conversations"])')`, 'Agents replaces the conversation sidebar with one navigation');
    if (process.env.SMOKE_SHOTS) await until(win, `!document.querySelector('.toast')`, 'the empty Agents screenshot is clear');
    await until(win, `!document.querySelector('.agents-page .ag-tabs')`, 'empty Overview shows starters without empty tabs');
    await shot(win, 'agents-empty');
    await clickText(win, '.ag-starter', 'Nightly test check');
    await until(win, `document.querySelector('.agent-form input')?.value === 'Nightly test check' && document.querySelector('.agent-form textarea')?.value.includes('report failures') && !document.querySelector('.agent-form textarea')?.value.includes('daily') && document.querySelector('.agent-profile').textContent.includes('Some tests write files') && !document.querySelector('.agent-form input[type=checkbox]').checked`, 'a starter prefills an inactive draft and explains test file writes');
    await until(win, `window.orin.invoke('automation:state').then(s => s.agents.length === 0 && s.routines.length === 0 && s.executions.length === 0)`, 'opening a starter saves and runs nothing');
    await choose(win, '.agent-profile [data-picker="Connection"]', 'Fake API');
    await until(win, `document.querySelector('.agent-profile').textContent.includes('This connection offers no read-only mode') && document.querySelector('.agent-profile [data-picker="Access mode"]')?.textContent.trim() === 'Choose access'`, 'a starter on a connection without read-only access requires a choice');
    await clickText(win, '.agent-form button', 'Cancel');
    await clickText(win, '.dialog .btn', 'Discard');
    await clickText(win, '.sidebar .side-action', 'New agent');
    await click(win, '.view-switch [aria-label="Chat"]');
    await until(win, `!document.querySelector('.agents-page')`, 'leaving a blank new profile closes it');
    await click(win, '.view-switch [aria-label="Agents"]');
    const reopenedDraft = await win.webContents.executeJavaScript(`document.querySelector('.ag-head h1')?.textContent === 'New agent'`);
    if (!reopenedDraft) await clickText(win, '.sidebar .side-action', 'New agent');
    await setAgentField('.agent-form input', 'Settings smoke');
    // The keyboard: an arrow opens the list, a letter moves to an option, and Escape closes only the list.
    const openList = `document.querySelector('.agent-form .option-pop:popover-open')`;
    await win.webContents.executeJavaScript(`document.querySelector('.agent-form [data-picker="Workspace"]').focus()`);
    await key(win, 'Down');
    await until(win, `${openList}?.contains(document.activeElement) && document.activeElement.textContent === 'No workspace'`, 'an arrow key opens a select on its current option');
    await until(win, `getComputedStyle(document.activeElement).outlineOffset === '-2px' && getComputedStyle(document.activeElement).outlineWidth === '2px'`, 'keyboard focus shows the shared ring');
    await shot(win, '10b-select');
    await key(win, 'Escape');
    await until(win, `!${openList} && document.activeElement?.dataset.picker === 'Workspace' && !!document.querySelector('.agents-page .agent-form')`, 'Escape closes only the list and gives the focus back');
    await choose(win, '.agent-form [data-picker="Connection"]', 'Fake API');
    await until(win, `!!document.querySelector('.agent-form [data-picker="Model"]:not(:disabled)')`, 'fake models load for the profile');
    await choose(win, '.agent-form [data-picker="Model"]', 'fake-a');
    await clickText(win, '.agent-form button', 'Save profile');
    await until(win, `window.orin.invoke('automation:state').then(s => s.agents.some(a => a.name === 'Settings smoke' && !a.active && a.model === 'fake-a'))`, 'inactive profile created on the Agents page');
    await until(win, `document.querySelector('.ag-entry.on[data-agent] strong')?.textContent === 'Settings smoke' && document.querySelector('.ag-tabs .on')?.textContent === 'Profile'`, 'the created agent is selected after returning to Agents');
    if (reopenedDraft) throw new Error('Agents must reopen the last saved selection after leaving a new profile.');
    await until(win, `!!document.querySelector('.agent-profile .primary:not(:disabled)')`, 'the saved profile is ready to edit');
    await clickText(win, '.agent-form button', 'Save profile');
    await until(win, `!!document.querySelector('.agent-profile .primary:not(:disabled)') && window.orin.invoke('automation:state').then(s => s.agents.length === 1)`, 'saving again updates the same profile');
    await clickText(win, '.ag-head .btn', 'Activate');
    await until(win, `window.orin.invoke('automation:state').then(s => s.agents[0].active)`, 'the saved profile can be activated');
    await click(win, '.view-switch [aria-label="Code"]');
    await until(win, `!document.querySelector('.agents-page')`, 'Code closes Agents');
    await click(win, '.view-switch [aria-label="Agents"]');
    await until(win, `document.querySelector('.ag-tabs .on')?.textContent === 'Profile' && document.querySelector('.ag-entry.on strong')?.textContent === 'Settings smoke'`, 'Agents resumes the last saved profile and tab');
    await clickText(win, '.ag-tabs button', 'Runs');
    await until(win, `document.querySelector('.ag-agent-facts')?.textContent.includes('State: Active')`, 'an agent without runs still shows its current state');
    if (process.env.SMOKE_SHOTS) await until(win, `!document.querySelector('.toast')`, 'the agent without a routine is ready for its screenshot');
    await shot(win, 'agents-no-routine');
    await clickText(win, '.ag-add-routine', 'Add a routine');
    await until(win, `document.querySelector('.routine-form [data-picker="Agent"]')?.textContent.includes('Settings smoke')`, 'Add a routine opens a draft for this agent');
    await clickText(win, '.routine-form button', 'Cancel');
    await clickText(win, '.ag-tabs button', 'Profile');
    await win.webContents.executeJavaScript(`window.orin.invoke('automation:state').then(s => window.orin.invoke('automation:save', 'agents', s.agents[0].id, { effort: 'high' }))`);
    await setAgentField('.agent-form input', 'Settings smoke edited');
    // A change that is not saved asks before it goes away.
    await clickText(win, '.ag-tabs button', 'Runs');
    await until(win, `document.querySelector('.dialog-title')?.textContent === 'Discard the changes to this profile?'`, 'leaving a changed profile asks first');
    await clickText(win, '.dialog .btn', 'Cancel');
    await until(win, `!document.querySelector('.dialog') && document.querySelector('.agent-form input').value === 'Settings smoke edited'`, 'Cancel keeps the changes');
    for (const [selector, label] of [['.ag-entry', 'Overview'], ['.view-switch [aria-label="Chat"]'], ['.sidebar .side-action', 'New agent']]) {
      if (label) await clickText(win, selector, label); else await click(win, selector);
      await until(win, `document.querySelector('.dialog-title')?.textContent === 'Discard the changes to this profile?'`, 'Agents navigation protects unsaved profile changes');
      await clickText(win, '.dialog .btn', 'Cancel');
      await until(win, `!document.querySelector('.dialog') && document.querySelector('.agent-form input')?.value === 'Settings smoke edited'`, 'Cancel keeps the profile open with its changes');
    }
    const threadIds = `window.orin.invoke('state').then(s => s.threads.map(t => t.id).sort().join())`;
    const beforeNew = await win.webContents.executeJavaScript(threadIds);
    if (!Menu.getApplicationMenu().items.find(item => item.label === 'File')?.submenu.items.some(item => item.label === 'New Conversation' && item.accelerator === 'CmdOrCtrl+N')) throw new Error('File menu is missing New Conversation (⌘N).');
    for (const [action, label] of [['new-thread', '⌘N'], ['sidebar-search', '⌘K']]) {
      win.webContents.send('menu', action);
      await until(win, `document.querySelector('.dialog-title')?.textContent === 'Discard the changes to this profile?'`, `${label} asks before leaving an edited profile`);
      await clickText(win, '.dialog .btn', 'Cancel');
      await until(win, `!document.querySelector('.dialog') && document.querySelector('.agent-profile input')?.value === 'Settings smoke edited'`, `canceling ${label} keeps the draft`);
    }
    if (await win.webContents.executeJavaScript(threadIds) !== beforeNew) throw new Error('Canceled ⌘N created a conversation.');
    await win.webContents.executeJavaScript(`window.__agentDraft = document.querySelector('.agent-profile input')`);
    win.webContents.send('menu', 'settings');
    await until(win, `!!document.querySelector('.settings') && !document.querySelector('.dialog') && document.querySelector('.agent-profile input') === window.__agentDraft`, 'Settings opens over the same unsaved profile without a discard dialog');
    await click(win, '[aria-label="Close Settings"]');
    await until(win, `!document.querySelector('.settings') && document.querySelector('.agent-profile input') === window.__agentDraft && window.__agentDraft.value === 'Settings smoke edited'`, 'closing Settings preserves the profile draft');
    await win.webContents.executeJavaScript(`delete window.__agentDraft`);
    await clickText(win, '.ag-tabs button', 'Runs');
    await until(win, `document.querySelector('.dialog-title')?.textContent === 'Discard the changes to this profile?'`, 'the draft remains guarded after closing Settings');
    await clickText(win, '.dialog .btn', 'Cancel');
    await until(win, `!!document.querySelector('.agent-form .primary:not(:disabled)')`, 'saved model is available for editing');
    await clickText(win, '.agent-form button', 'Save profile');
    await until(win, `window.orin.invoke('automation:state').then(s => s.agents.some(a => a.name === 'Settings smoke edited' && a.effort === 'high'))`, 'name-only edit preserves effort');
    await until(win, `document.querySelector('.ag-entry.on strong')?.textContent === 'Settings smoke edited' && document.querySelector('.ag-head h1').textContent === 'Settings smoke edited'`, 'edited profile appears');
    await until(win, `!!document.querySelector('.agent-form .primary:not(:disabled)')`, 'models loaded for model edit');
    await choose(win, '.agent-form [data-picker="Model"]', 'fake-b');
    await clickText(win, '.agent-form button', 'Save profile');
    await until(win, `window.orin.invoke('automation:state').then(s => s.agents.some(a => a.name === 'Settings smoke edited' && a.model === 'fake-b' && a.effort === ''))`, 'model edit clears effort');
    await until(win, `[...document.querySelectorAll('.ag-head .btn')].some(b => b.textContent === 'Deactivate' && !b.disabled)`, 'the model edit is saved');
    await clickText(win, '.ag-head .btn', 'Deactivate');
    await until(win, `window.orin.invoke('automation:state').then(s => s.agents.some(a => a.name === 'Settings smoke edited' && !a.active))`, 'profile deactivated');
    await until(win, `!!document.querySelector('.agents-page [title="Delete agent"]:not(:disabled)')`, 'profile actions unlock after deactivation');
    await click(win, '.agents-page [title="Delete agent"]');
    await until(win, `document.querySelector('.dialog-title')?.textContent === 'Delete Settings smoke edited?'`, 'profile deletion asks for confirmation');
    await click(win, '.dialog .btn.danger');
    await until(win, `window.orin.invoke('automation:state').then(s => s.agents.length === 0)`, 'profile deleted before routine smoke');
    // The page covers the conversation. Its button is the selected one, and Chat or Code goes back. The buttons show only icons.
    await until(win, `[...document.querySelectorAll('.view-switch [aria-pressed="true"]')].map(b => b.title).join() === 'Agents' && document.querySelector('.view-switch').textContent === '' && !document.querySelector('.thread')`, 'the sidebar marks the Agents page');
    await until(win, `document.querySelector('.ag-head h1')?.textContent === 'Overview'`, 'a deleted agent goes back to the whole team');
    await click(win, '.view-switch [aria-label="Code"]');
    await until(win, `!document.querySelector('.agents-page') && document.querySelector('.thread')?.textContent.slice(0, 200) === ${JSON.stringify(conversation)}`, 'clicking Code returns to the earlier conversation');
    await click(win, '.view-switch [aria-label="Agents"]');
    await until(win, `!!document.querySelector('.agents-page')`, 'Agents reopens before testing Search Conversations');
    win.webContents.send('menu', 'sidebar-search');
    await until(win, `!document.querySelector('.agents-page') && document.activeElement?.getAttribute('aria-label') === 'Search conversations' && document.querySelector('.thread')?.textContent.slice(0, 200) === ${JSON.stringify(conversation)}`, '⌘K returns to the earlier conversation and focuses conversation search');
    await until(win, `document.querySelector('.side-search input')?.value === 'Agents sidebar search fixture' && document.querySelector('.ws-list')?.scrollTop === ${conversationScroll}`, 'conversation search and scroll are restored');
    await click(win, '.side-search [aria-label="Clear search"]');
    await win.webContents.executeJavaScript(`(async () => {
      for (const id of ${JSON.stringify(searchThreads)}) await window.orin.invoke('thread:delete', id);
    })()`);
    process.stdout.write('Agents page smoke passed: create, edit, preserve and clear effort, deactivate, confirm delete.\n');
    // A routine runs through the same Runner in its own conversation (electron/automation). Its question waits in main
    // with the execution id, the execution waits, and after the answer it completes. Nothing is saved with a credential.
    const routineRun = await win.webContents.executeJavaScript(`(async () => {
      const agent = await window.orin.invoke('automation:save', 'agents', null, { name: 'Smoke agent', connectionId: ${JSON.stringify(compareIds.connectionId)}, model: 'fake-a', mode: 'ask', workspaceId: 'w1', active: true, apiKey: 'sk-smoke-never-saved' });
      const routine = await window.orin.invoke('automation:save', 'routines', null, { name: 'Smoke routine', agentId: agent.id, workspaceId: 'w1', prompt: 'ASK-ME routine colour', schedule: { kind: 'manual' }, enabled: true });
      const execution = await window.orin.invoke('automation:run', routine.id);
      return { agentId: agent.id, routineId: routine.id, executionId: execution.id };
    })()`);
    const executionState = `window.orin.invoke('automation:state').then(s => s.executions.find(e => e.id === ${JSON.stringify(routineRun.executionId)}))`;
    await until(win, `${executionState}.then(e => e?.state === 'waiting')`, 'a routine question puts its execution in the waiting state', 10000);
    await click(win, '.view-switch [aria-label="Agents"]');
    await until(win, `document.querySelector('[data-needs] strong')?.textContent === 'Smoke agent' && document.querySelector('.run-rows .ag-state')?.textContent === 'Waiting for you'`, 'the page shows which agent waits for the user');
    await choose(win, '[data-picker="Filter by workspace"]', 'Chats');
    await until(win, `!document.querySelector('[data-needs]') && document.querySelector('.ag-other-workspaces')?.textContent.trim() === '1 needs you in other workspaces' && document.querySelector('.ag-body .ag-none')?.textContent.includes('this workspace')`, 'the active filter mentions attention elsewhere and explains the empty list');
    win.webContents.send('menu', 'sidebar');
    await click(win, '[data-picker="Agent view"]');
    await until(win, `(() => { const list = document.querySelector('.option-pop:popover-open[aria-label="Agent view"]'); return list && !list.textContent.includes('Smoke agent'); })()`, 'the collapsed picker excludes agents outside the filter');
    await key(win, 'Escape');
    await click(win, '.ag-other-workspaces');
    await until(win, `!document.querySelector('.ag-other-workspaces') && document.querySelector('[data-picker="Agent view"]')?.textContent.includes('1 needs you')`, 'clearing the filter restores the attention count in the picker');
    await choose(win, '[data-picker="Agent view"]', 'Smoke agent · 1 needs you');
    await click(win, '.agents-page [title="Show sidebar"]');
    await until(win, `document.querySelector('.ag-head h1')?.textContent === 'Smoke agent'`, 'an agent marked Needs you opens its runs');
    await choose(win, '[data-picker="Filter by workspace"]', 'Chats');
    await until(win, `document.querySelector('.ag-entry.on[data-agent]')?.textContent.includes('Outside this workspace') && !document.querySelector('.run-rows')`, 'the selected agent remains in the tree outside the filter');
    await click(win, '.ag-other-workspaces');
    await until(win, `!!document.querySelector('.run-rows .ag-run-open')`, 'clearing the filter restores the selected agent’s run');
    await until(win, `(() => {
      const row = document.querySelector('.run-rows .ag-run-open');
      return row && !row.textContent.includes('By hand') && !row.textContent.includes('orin');
    })()`, 'the run row omits identical workspace and By hand metadata');
    await shot(win, 'agents-single');
    await clickText(win, '.ag-tabs button', 'Routines');
    await until(win, `[...document.querySelectorAll('.routine-rows button')].some(b => b.textContent === 'Run now' && b.disabled)`, 'an open run blocks a second one');
    await clickText(win, '.ag-tabs button', 'Runs');
    const routineQuestion = await win.webContents.executeJavaScript(`window.orin.invoke('decisions:pending').then(list => list.find(d => d.executionId === ${JSON.stringify(routineRun.executionId)}))`);
    if (!routineQuestion?.expiresAt) throw new Error('the routine question has no execution id or expiry');
    if (await win.webContents.executeJavaScript(`window.orin.invoke('run:answer', ${JSON.stringify(routineQuestion.id)}, { 0: ['Blue'] })`) !== true) throw new Error('the routine question did not accept an answer');
    await until(win, `${executionState}.then(e => e?.state === 'completed')`, 'the routine execution completes after the answer', 10000);
    await until(win, `document.querySelector('.run-rows .ag-state')?.textContent === 'Completed' && !document.querySelector('[data-needs]') && document.querySelector('.ag-agent-facts').textContent.includes('Last result: Completed')`, 'agent follows completion and shows the last result without a reload');
    await win.webContents.executeJavaScript(`document.querySelector('.run-rows .ag-run-open').focus()`);
    await key(win, 'Enter');
    await until(win, `!document.querySelector('.agents-page') && document.querySelector('.thread')?.textContent.includes('Answer recorded')`, 'agent opens the completed run');
    const routineThread = await win.webContents.executeJavaScript(`${executionState}.then(e => window.orin.invoke('thread', e.threadId))`);
    if (routineThread.automation?.routineId !== routineRun.routineId || !JSON.stringify(routineThread.messages).includes('Answer recorded')) throw new Error('the routine conversation is not saved with its reply');
    const automationFile = await win.webContents.executeJavaScript(`window.orin.invoke('automation:export')`);
    if (automationFile.agents.length !== 1 || JSON.stringify(automationFile).includes('sk-smoke')) throw new Error('the automation export is wrong or holds a credential');
    // Agents → Routines: create, run, answer a pause with Resume, cancel, open the conversation, edit, turn off, delete.
    {
      const savedRoutine = `window.orin.invoke('automation:state').then(s => s.routines.find(r => r.name.startsWith('Settings routine')))`;
      const inRow = (list, name, label) => `[...([...document.querySelectorAll('.${list} .ag-row')].find(r => r.querySelector('strong')?.textContent === '${name}')?.querySelectorAll('button') || [])].find(b => (b.title || b.textContent) === '${label}' && !b.disabled)`;
      const press = async (list, name, label) => { await until(win, `!!${inRow(list, name, label)}`, `${label} is ready for ${name}`); await win.webContents.executeJavaScript(`${inRow(list, name, label)}.click()`); };
      const runState = (state, label) => until(win, `[...document.querySelectorAll('.run-rows .ag-row')].find(r => r.querySelector('strong').textContent === 'Settings routine')?.querySelector('.ag-state').textContent === '${state}'`, label, 10000);
      const openRoutines = async () => { await click(win, '.view-switch [aria-label="Agents"]'); await clickText(win, '.ag-entry', 'Overview'); await clickText(win, '.ag-tabs button', 'Routines'); await until(win, `!!document.querySelector('.routine-rows .ag-row')`, 'the routines of the team load'); };
      const openRuns = () => clickText(win, '.ag-tabs button', 'Runs');
      await win.webContents.executeJavaScript(`window.orin.invoke('automation:save', 'routines', ${JSON.stringify(routineRun.routineId)}, { enabled: false })`);
      await openRoutines();
      await clickText(win, '.ag-body button', 'Add routine');
      await setAgentField('.routine-form input', 'Settings routine');
      await choose(win, '.routine-form [data-picker="Agent"]', 'Smoke agent');
      await until(win, `document.querySelector('.routine-form [data-picker="Workspace"]').textContent.trim() === 'orin'`, 'the routine takes the workspace of its agent');
      await setAgentField('.routine-form [aria-label="Task"]', 'ASK-ME settings routine colour');
      await clickText(win, '.ag-tabs button', 'Runs');
      await until(win, `document.querySelector('.dialog-title')?.textContent === 'Discard the changes to this routine?'`, 'the shared guard protects a changed routine');
      await clickText(win, '.dialog .btn', 'Cancel');
      await until(win, `document.querySelector('.routine-form [aria-label="Task"]')?.value === 'ASK-ME settings routine colour'`, 'canceling keeps the routine task');
      await choose(win, '.routine-form [data-picker="Schedule"]', 'At an interval');
      await until(win, `!!document.querySelector('.routine-form [data-picker="Interval unit"]')`, 'the interval fields show');
      await choose(win, '.routine-form [data-picker="Interval unit"]', 'minutes');
      await shot(win, '8-routine-form');
      await clickText(win, '.routine-form button', 'Save routine');
      await until(win, `/15 minutes to 7 days/.test(document.querySelector('.routine-form [role="alert"]')?.textContent)`, 'a too short interval shows its error in the form');
      await choose(win, '.routine-form [data-picker="Schedule"]', 'Weekly');
      await until(win, `!!document.querySelector('.routine-form [data-picker="Day"]')`, 'the weekly fields show');
      await choose(win, '.routine-form [data-picker="Day"]', 'Wednesday');
      await choose(win, '[data-picker="Filter by workspace"]', 'Chats');
      await clickText(win, '.routine-form button', 'Save routine');
      await until(win, `${savedRoutine}.then(r => r?.enabled && r.schedule.kind === 'weekly' && r.schedule.day === 3 && r.schedule.at === '09:00' && new Date(r.nextAt).getDay() === 3 && r.nextAt > Date.now())`, 'the routine is saved with its next time');
      await until(win, `!document.querySelector('.routine-form') && document.querySelector('[data-picker="Filter by workspace"]').textContent.includes('All workspaces') && [...document.querySelectorAll('.routine-rows .ag-row')].some(r => /Wednesday at 09:00.*Next: Wed/.test(r.textContent))`, 'saving outside the filter reveals the routine with its schedule and next time');
      // A budget pause before dispatch, then Resume. The coordinator reads spend.over from the same module.
      const spend = require('../electron/spend.js'), realOver = spend.over;
      spend.over = () => true;
      try { await press('routine-rows', 'Settings routine', 'Run now'); await until(win, `${savedRoutine}.then(r => window.orin.invoke('automation:state').then(s => s.executions.some(e => e.source.id === r.id && e.state === 'paused')))`, 'the run pauses'); if (await win.webContents.executeJavaScript(`!!${inRow('routine-rows', 'Settings routine', 'Run now')}`)) throw new Error('Run now is on while a run is open'); await openRuns(); await runState('Paused', 'a run over budget pauses'); } finally { spend.over = realOver; }
      await press('run-rows', 'Settings routine', 'Resume');
      await runState('Waiting for you', 'a resumed run starts and asks, and the page follows without a reload');
      await shot(win, '8-routines');
      await press('run-rows', 'Settings routine', 'Cancel');
      await runState('Canceled', 'Cancel ends the live run');
      await until(win, `[...document.querySelectorAll('.run-rows .ag-row')].find(r => r.querySelector('strong')?.textContent === 'Settings routine')?.textContent.split('Canceled').length === 2`, 'a canceled run says Canceled once');
      const settingsRunThread = await win.webContents.executeJavaScript(`window.orin.invoke('automation:state').then(s => s.executions.at(-1).threadId)`);
      await press('run-rows', 'Settings routine', 'Open');
      await until(win, `!document.querySelector('.agents-page') && document.querySelector('.thread')?.textContent.includes('settings routine colour')`, 'Open shows the conversation of the run');
      await openRoutines();
      await press('routine-rows', 'Settings routine', 'Edit routine');
      await until(win, `document.querySelector('.routine-form [data-picker="Day"]')?.textContent.trim() === 'Wednesday'`, 'the form loads the saved schedule');
      await setAgentField('.routine-form input', 'Settings routine edited');
      await clickText(win, '.routine-form button', 'Save routine');
      await press('routine-rows', 'Settings routine edited', 'Turn off');
      await until(win, `${savedRoutine}.then(r => r.name === 'Settings routine edited' && !r.enabled && r.nextAt === null && r.schedule.day === 3)`, 'the edit is saved and the routine is off');
      await press('routine-rows', 'Settings routine edited', 'Delete routine');
      await until(win, `document.querySelector('.dialog-title')?.textContent === 'Delete Settings routine edited?'`, 'routine deletion asks for confirmation');
      await click(win, '.dialog .btn.danger');
      await until(win, `${savedRoutine}.then(r => !r)`, 'the routine is deleted');
      await openRuns();
      await until(win, `[...document.querySelectorAll('.run-rows .ag-run-details')].some(e => e.textContent.includes('Deleted routine'))`, 'the run history stays');
      await click(win, '.view-switch [aria-label="Code"]');
      await until(win, `!document.querySelector('.agents-page')`, 'the Agents page closes');
      await win.webContents.executeJavaScript(`window.orin.invoke('thread:delete', ${JSON.stringify(settingsRunThread)})`);
      process.stdout.write('Routines page smoke passed: create, validate, next time, pause, resume, cancel, open, edit, turn off, delete.\n');
    }
    await win.webContents.executeJavaScript(`(async () => {
      await window.orin.invoke('thread:delete', ${JSON.stringify(routineThread.id)});
      await window.orin.invoke('automation:remove', 'routines', ${JSON.stringify(routineRun.routineId)});
      await window.orin.invoke('automation:remove', 'agents', ${JSON.stringify(routineRun.agentId)});
    })()`);
    // A team: the profile form sets the manager, the chief's run gives a task to its report, and the chief gets the result.
    manyAgents = true;
    try {
      const team = await win.webContents.executeJavaScript(`(async () => {
        const make = (name, managerId, active = true) => window.orin.invoke('automation:save', 'agents', null, { name, managerId, connectionId: ${JSON.stringify(compareIds.connectionId)}, model: 'fake-a', mode: 'ask', workspaceId: 'w1', active });
        const chief = await make('Smoke chief'), engineer = await make('Smoke engineer');
        const reviewer = await make('Smoke reviewer', chief.id, false);
        const routine = await window.orin.invoke('automation:save', 'routines', null, { name: 'Smoke team', agentId: chief.id, workspaceId: 'w1', prompt: 'TEAM-SMOKE', schedule: { kind: 'manual' }, enabled: true });
        return { chief: chief.id, engineer: engineer.id, reviewer: reviewer.id, routine: routine.id };
      })()`);
      const runs = `window.orin.invoke('automation:state').then(s => s.executions.filter(e => e.source.id === ${JSON.stringify(team.routine)}))`;
      await click(win, '.view-switch [aria-label="Agents"]');
      await clickText(win, '.ag-entry', 'Smoke engineer');
      await clickText(win, '.ag-tabs button', 'Profile');
      await choose(win, '.agent-form [data-picker="Reports to"]', 'Smoke chief');
      await until(win, `[...document.querySelectorAll('.agent-form button')].some(b => b.textContent === 'Save profile' && !b.disabled)`, 'the profile with a manager can be saved');
      await clickText(win, '.agent-form button', 'Save profile');
      await until(win, `(() => { const [chief, engineer, reviewer] = document.querySelectorAll('.ag-entry[data-agent]'); return reviewer?.textContent.includes('Smoke reviewer') && chief.textContent.includes('Smoke chief') && engineer.textContent.includes('Smoke engineer') && Number.parseFloat(getComputedStyle(engineer).paddingInlineStart) > Number.parseFloat(getComputedStyle(chief).paddingInlineStart) && document.querySelector('.ag-facts').textContent.includes('Reports to Smoke chief'); })()`, 'the report shows below its manager');
      await reviewAgentsLayout(win);
      await clickText(win, '.ag-entry', 'Smoke chief');
      await clickText(win, '.ag-tabs button', 'Routines');
      await clickText(win, '.routine-rows button', 'Run now');
      await until(win, `${runs}.then(list => list.length === 3 && list.every(e => e.state === 'completed'))`, 'the chief, its report, and the chief again complete', 20000);
      await shot(win, '10e-team');
      const saved = await win.webContents.executeJavaScript(`(async () => { const list = await ${runs}; return { ids: list.map(e => e.threadId), chief: JSON.stringify(await window.orin.invoke('thread', list[0].threadId)) }; })()`);
      if (saved.ids[0] !== saved.ids[2] || saved.ids[0] === saved.ids[1] || !saved.chief.includes('Answer from fake-a') || !saved.chief.includes('The team is done.')) throw new Error('the chief did not get the result of its report');
      await clickText(win, '.ag-tabs button', 'Runs');
      await until(win, `[...document.querySelectorAll('.run-rows .ag-row')].some(r => r.textContent.includes('Smoke chief checks the results'))`, 'the runs name the agents');
      await clickText(win, '.ag-entry', 'Overview');
      await until(win, `[...document.querySelectorAll('.run-rows .ag-run-title strong')].some(e => e.textContent === 'Check the build.') && !!document.querySelector('.run-rows time')`, 'the team Overview shows the delegated task and relative run times');
      await shot(win, 'agents-team');
      await clickText(win, '.ag-entry', 'Smoke chief');
      // The block with notes shows as one line. This edition does not learn, so nothing was saved.
      await win.webContents.executeJavaScript(`[...document.querySelectorAll('.run-rows .ag-row')].find(r => r.textContent.includes('checks the results')).querySelector('.ag-run-open').click()`);
      await until(win, `!document.querySelector('.agents-page') && [...document.querySelectorAll('.thread .msg-note')].some(n => n.textContent === 'Notes not saved') && document.querySelector('.thread').textContent.includes('The team is done.') && !document.querySelector('.thread').textContent.includes('A fact.')`, 'a reply shows one line in place of its notes block');
      await click(win, '.view-switch [aria-label="Agents"]');
      await clickText(win, '.ag-entry', 'Smoke chief');
      // Memory: the user's notes. This edition does not learn, so the tab has no switch.
      const rows = `[...document.querySelectorAll('.note-rows .ag-row')]`, noted = `window.orin.invoke('automation:memory', ${JSON.stringify(team.chief)})`;
      await clickText(win, '.ag-tabs button', 'Memory');
      await clickText(win, '.ag-foot button', 'Add note');
      await until(win, `document.querySelector('.note-form [data-picker="Use in"]')?.textContent.trim() === 'orin'`, 'a new note starts in the workspace of its agent');
      await setAgentField('.note-form textarea', 'The admin password is hunter22');
      await clickText(win, '.note-form button', 'Save note');
      await until(win, `/looks like it holds a key/.test(document.querySelector('.note-form [role="alert"]')?.textContent)`, 'a password is refused');
      await setAgentField('.note-form textarea', 'The checkout tests need Redis.');
      await clickText(win, '.note-form button', 'Save note');
      await until(win, `${rows}.length === 1 && ${rows}[0].textContent.includes('orin') && !document.querySelector('.note-form')`, 'the note is saved in its workspace');
      await click(win, '[title="Use in all workspaces"]');
      await until(win, `${rows}[0].textContent.includes('All workspaces') && !document.querySelector('[title="Use in all workspaces"]')`, 'the note moves to all workspaces');
      await click(win, '[title="Edit note"]');
      await setAgentField('.note-form textarea', 'The checkout tests need Redis 7.');
      await clickText(win, '.note-form button', 'Save note');
      await until(win, `${noted}.then(n => n.length === 1 && n[0].text.endsWith('Redis 7.') && n[0].workspaceId === null && ${rows}[0].textContent.includes('Redis 7.'))`, 'the edit is saved');
      if (await win.webContents.executeJavaScript(`!!document.querySelector('.ag-body > .check')`)) throw new Error('the community edition shows the learning switch');
      await shot(win, '10g-memory');
      await clickText(win, '.ag-tabs button', 'Routines');
      await clickText(win, '.routine-rows button', 'Run now');
      await until(win, `${runs}.then(async list => list.length === 6 && list.every(e => e.state === 'completed') && JSON.stringify(await window.orin.invoke('thread', list[3].threadId)).includes('Redis 7.'))`, 'the next run reads the note', 20000);
      saved.ids.push(...await win.webContents.executeJavaScript(`${runs}.then(list => list.slice(3).map(e => e.threadId))`));
      await clickText(win, '.ag-tabs button', 'Memory');
      await clickText(win, '.ag-foot button', 'Forget everything');
      await click(win, '.dialog .btn.danger');
      await until(win, `${noted}.then(n => n.length === 0 && !!document.querySelector('.ag-body .ag-none'))`, 'Forget everything deletes the notes');
      process.stdout.write('Agent memory smoke passed: add, refuse a password, all workspaces, edit, read in a run, forget.\n');
      await click(win, '.view-switch [aria-label="Code"]');
      await win.webContents.executeJavaScript(`(async () => {
        for (const id of ${JSON.stringify([...new Set(saved.ids)])}) await window.orin.invoke('thread:delete', id);
        await window.orin.invoke('automation:remove', 'routines', ${JSON.stringify(team.routine)});
        await window.orin.invoke('automation:remove', 'agents', ${JSON.stringify(team.reviewer)});
        await window.orin.invoke('automation:remove', 'agents', ${JSON.stringify(team.engineer)});
        await window.orin.invoke('automation:remove', 'agents', ${JSON.stringify(team.chief)});
      })()`);
      process.stdout.write('Team smoke passed: manager in the form, task to the report, result back to the chief.\n');
    } finally { manyAgents = false; }
    // Request inbox (answer in place): contract fields, Review separation & 700ms cooldown,
    // real double-click on Review & Deny, real held-Enter with isAutoRepeat, position guard,
    // settled row height preservation, hidden metadata chars, MCP/Codex labels, conversation card.
    await (async () => {
      const prevSize = win.getSize();
      const tNow = Date.now();
      const realDoubleClick = async selector => {
        const pt = await win.webContents.executeJavaScript(`(() => {
          const el = document.querySelector(${JSON.stringify(selector)});
          if (!el) return null;
          el.scrollIntoView({ block: 'center' });
          const r = el.getBoundingClientRect();
          return { x: Math.round(r.left + r.width / 2), y: Math.round(r.top + r.height / 2) };
        })()`);
        if (!pt) throw new Error('Target not found for double click: ' + selector);
        await sleep(550); // wait out any scroll-triggered 500ms position guard
        win.webContents.focus();
        win.webContents.sendInputEvent({ type: 'mouseMove', x: pt.x, y: pt.y });
        for (const clickCount of [1, 2]) {
          win.webContents.sendInputEvent({ type: 'mouseDown', x: pt.x, y: pt.y, button: 'left', clickCount });
          win.webContents.sendInputEvent({ type: 'mouseUp', x: pt.x, y: pt.y, button: 'left', clickCount });
          await sleep(40);
        }
        return pt;
      };
      await click(win, '.view-switch [aria-label="Agents"]');
      await until(win, `document.querySelector('.ag-head h1')?.textContent === 'Overview'`, 'Agents Overview opens for request inbox');
      const longCmd = Array.from({ length: 42 }, (_, i) => `echo step ${i + 1}`).join('\n');

      // 3 mixed requests: routine Bash with cwdOutside + MCP detail:false + Codex diff
      win.webContents.send('approval', {
        id: 'inbox-bidi', threadId: 't1', origin: 'cli', server: 'Claude Code', tool: 'Bash',
        input: { command: 'echo ok\nrm -rf \u202E/tmp/demo\u200B', description: 'Checks staging directory before cleanup.' },
        cwd: '/tmp/\u202Eorin-outside',
        cwdLabel: 'command',
        cwdOutside: true,
        owner: { kind: 'routine', title: 'Nightly \u200Bcheck', agent: 'Tester', workspace: 'Core' },
        choices: ['allow', 'always', 'deny'],
        endsAt: tNow + 6 * 60_000,
        createdAt: tNow - 40_000
      });
      win.webContents.send('approval', {
        id: 'inbox-mcp', threadId: 't1', origin: 'mcp', server: 'GitHub', tool: 'delete',
        detail: false,
        detailNote: 'Only a target name was provided.',
        input: {},
        owner: { kind: 'chat', title: 'Release notes', workspace: 'Core' },
        choices: ['allow', 'always', 'deny'],
        endsAt: tNow + 15 * 60_000,
        createdAt: tNow - 30_000
      });
      win.webContents.send('approval', {
        id: 'inbox-diff', threadId: 't1', origin: 'cli', server: 'Codex', tool: 'File change',
        input: {},
        cwd: '/tmp/orin-wt',
        cwdLabel: 'start',
        owner: { kind: 'engineer', title: 'Task 2: Update parser', workspace: 'Core' },
        locations: [{ path: 'src/parser.js', line: 12 }],
        diffs: [{
          path: 'src/parser.js',
          complete: true,
          hunks: [
            '@@ -10,5 +10,6 @@',
            ' const mode = "strict";',
            '-return parseLegacy(input);',
            '+// Handle escaped input safely.',
            '+return parseSafe(input);',
            ' }'
          ]
        }],
        truncated: '… (1 more diff not shown)',
        detailNote: 'One additional file diff was omitted.',
        endsAt: tNow + 10 * 60_000,
        createdAt: tNow - 20_000
      });
      await until(win, `document.querySelectorAll('.req-inbox .req-row').length === 3`, 'three mixed requests show in the inbox');

      const countsAgree = await win.webContents.executeJavaScript(`(() => {
        const inbox = document.querySelector('.req-inbox-count')?.textContent?.trim();
        const nav = [...document.querySelectorAll('.ag-nav .ag-entry')].find(b => b.textContent.includes('Overview'))?.querySelector('.ag-nav-status')?.textContent?.trim();
        const summary = document.querySelector('.ag-facts')?.textContent || '';
        return inbox === '3' && nav === '3 need you' && summary.includes('3 need you');
      })()`);
      if (!countsAgree) throw new Error('Overview sidebar, summary line, and inbox request counts do not agree');

      const contractOk = await win.webContents.executeJavaScript(`(() => {
        const bidi = document.querySelector('[data-request-id="inbox-bidi"]');
        const mcp = document.querySelector('[data-request-id="inbox-mcp"]');
        const diff = document.querySelector('[data-request-id="inbox-diff"]');
        const hasAlways = [...document.querySelectorAll('.req-inbox button')].some(b => /Allow every|Always allow/i.test(b.textContent));
        const bidiActionFirst = bidi.querySelector('.approval-title strong')?.textContent === 'Run a command';
        const bidiMeta = (bidi.querySelector('.req-meta-line')?.textContent || '') + (bidi.querySelector('.req-cwd')?.textContent || '');
        const bidiMarkers = bidi.textContent.includes('‹U+202E›') && bidi.textContent.includes('‹U+200B›') && bidi.textContent.includes('Runs outside this workspace folder.') && bidi.textContent.includes('Hidden characters in');
        const bidiReason = bidi.textContent.includes('Reason from the model') && bidi.textContent.includes('Checks staging directory before cleanup.');
        const mcpAction = mcp.querySelector('.approval-title strong')?.textContent === 'Use GitHub: delete';
        const mcpNoAllow = ![...mcp.querySelectorAll('button')].some(b => /Allow/i.test(b.textContent));
        const mcpNote = mcp.textContent.includes('Only a target name was provided.');
        const diffAction = diff.querySelector('.approval-title strong')?.textContent === 'Change a file';
        const diffMeta = diff.querySelector('.req-cwd')?.textContent || '';
        const diffFields = diffMeta.includes('Started in') && diff.textContent.includes('src/parser.js:12') && !!diff.querySelector('.diff-add') && !!diff.querySelector('.diff-del') && diff.textContent.includes('1 more diff not shown');
        const allowAria = bidi.querySelector('button.primary')?.getAttribute('aria-label') || '';
        const oneNotice = [bidi, mcp, diff].every(r => r.querySelectorAll('.req-notice').length <= 1) && !mcp.querySelector('.req-cwd');
        return oneNotice && !hasAlways && bidiActionFirst && bidiMeta.includes('Runs in') && bidiMeta.includes('Core') && bidiMarkers && bidiReason && mcpAction && mcpNoAllow && mcpNote && diffAction && diffFields && allowAria.includes('Run a command') && allowAria.includes('Nightly');
      })()`);
      if (!contractOk) throw new Error('Inbox contract checks failed (source actions, metadata scan, cwdLabel, cwdOutside, locations, diffs, truncated, detailNote, aria-label)');

      // Screenshot 1: 3 mixed requests (dark and light).
      await shot(win, 'inbox-mixed');

      // Check focus ring & selected background on roving row + key hints on focused row only.
      const focusCheck = await win.webContents.executeJavaScript(`(() => {
        const row = document.querySelector('[data-request-id="inbox-bidi"]');
        row.focus();
        const style = getComputedStyle(row);
        const hints = row.querySelector('.req-key-hints');
        const otherHints = document.querySelector('[data-request-id="inbox-mcp"] .req-key-hints');
        return {
          tabIndex: row.tabIndex,
          bg: style.backgroundColor,
          outline: style.outlineStyle,
          hintShown: hints && getComputedStyle(hints).display !== 'none',
          otherHintHidden: otherHints && getComputedStyle(otherHints).display === 'none'
        };
      })()`);
      if (focusCheck.tabIndex !== 0 || focusCheck.outline === 'none' || !focusCheck.hintShown || !focusCheck.otherHintHidden) {
        throw new Error('Focused row check failed: ' + JSON.stringify(focusCheck));
      }

      // Check D key does NOT deny when focused on a link or button.
      const dIgnored = await win.webContents.executeJavaScript(`(() => {
        const row = document.querySelector('[data-request-id="inbox-bidi"]');
        const link = row.querySelector('.req-owner-link');
        link.focus();
        link.dispatchEvent(new KeyboardEvent('keydown', { key: 'd', bubbles: true, cancelable: true }));
        return !row.dataset.settled;
      })()`);
      if (!dIgnored) throw new Error('D shortcut must not fire on links/buttons');

      // Screenshot 2: hidden chars close-up.
      await win.webContents.executeJavaScript(`document.querySelector('[data-request-id="inbox-bidi"]').scrollIntoView({ block: 'start' })`);
      await shot(win, 'inbox-hidden');

      // Screenshot 3: diff view close-up.
      await win.webContents.executeJavaScript(`document.querySelector('[data-request-id="inbox-diff"]').scrollIntoView({ block: 'center' })`);
      await shot(win, 'inbox-diff');

      // A focuses Allow once and does not allow. A held Enter does not allow. A new press allows once.
      const diffAllowFocused = `document.activeElement === document.querySelector('[data-request-id="inbox-diff"] .approval-actions .btn.primary')`;
      await win.webContents.executeJavaScript(`(() => { const row = document.querySelector('[data-request-id="inbox-diff"]'); row.scrollIntoView({ block: 'center' }); row.focus(); })()`);
      await sleep(700);
      win.webContents.focus();
      await key(win, 'A');
      await until(win, diffAllowFocused, 'A moves the focus to Allow once');
      await sleep(700);
      if (!await win.webContents.executeJavaScript(`${diffAllowFocused} && !document.querySelector('[data-request-id="inbox-diff"]').dataset.settled`)) throw new Error('A must focus Allow once without allowing');
      win.webContents.sendInputEvent({ type: 'keyDown', keyCode: 'Return', modifiers: ['isAutoRepeat'] });
      win.webContents.sendInputEvent({ type: 'keyUp', keyCode: 'Return', modifiers: ['isAutoRepeat'] });
      await sleep(150);
      if (!await win.webContents.executeJavaScript(`${diffAllowFocused} && !document.querySelector('[data-request-id="inbox-diff"]').dataset.settled`)) throw new Error('Real held-Enter (isAutoRepeat) settled a request');
      await key(win, 'Enter');
      await until(win, `!!document.querySelector('[data-request-id="inbox-diff"]').dataset.settled`, 'a new Enter press after the guard allows once');
      // Measure with the focus in the row, as a click leaves it: a focused row also shows its key hints.
      await win.webContents.executeJavaScript(`(() => { const row = document.querySelector('[data-request-id="inbox-bidi"]'); row.querySelector('.btn.primary').focus(); row.querySelector('.approval-actions button').scrollIntoView({ block: 'center' }); })()`);
      await sleep(600);

      // Real double-click on Deny on inbox-bidi with inbox-mcp right below it:
      // settled row keeps full height so inbox-mcp does NOT move up and is NOT settled!
      const beforeLayout = await win.webContents.executeJavaScript(`(() => {
        const r1 = document.querySelector('[data-request-id="inbox-bidi"]').getBoundingClientRect();
        const r2 = document.querySelector('[data-request-id="inbox-mcp"]').getBoundingClientRect();
        return { h1: r1.height, top2: r2.top };
      })()`);
      await realDoubleClick('[data-request-id="inbox-bidi"] .approval-actions button');
      await until(win, `document.querySelector('[data-request-id="inbox-bidi"]')?.textContent.includes('Already answered or ended')`, 'double-clicked Deny settles synthetic request as Already answered or ended');
      const afterLayout = await win.webContents.executeJavaScript(`(() => {
        const row1 = document.querySelector('[data-request-id="inbox-bidi"]');
        const row2 = document.querySelector('[data-request-id="inbox-mcp"]');
        return { h1: row1.getBoundingClientRect().height, top2: row2.getBoundingClientRect().top, row2Settled: !!row2.dataset.settled };
      })()`);
      if (Math.abs(afterLayout.h1 - beforeLayout.h1) > 4 || Math.abs(afterLayout.top2 - beforeLayout.top2) > 4 || afterLayout.row2Settled) {
        throw new Error('Settled row did not keep height or double-click leaked: ' + JSON.stringify({ beforeLayout, afterLayout }));
      }

      // Position guard check: scroll changes row coordinates and sets data-guarded.
      await win.webContents.executeJavaScript(`(() => {
        const scroller = document.querySelector('.ag-main');
        scroller.scrollTop = scroller.scrollTop > 80 ? scroller.scrollTop - 80 : scroller.scrollTop + 80;
      })()`);
      await until(win, `!!document.querySelector('[data-request-id="inbox-mcp"][data-guarded="true"]')`, 'real position guard activates after scroll');

      // Long command requiring Review (separate button from disabled Allow once), real double-click on Review.
      win.webContents.send('approval-done', { id: 'inbox-bidi' });
      win.webContents.send('approval', {
        id: 'inbox-long', threadId: 't1', origin: 'cli', server: 'Claude Code', tool: 'Bash',
        input: { command: longCmd, description: 'Runs full sequence of parser checks.' },
        cwd: '/tmp/orin-wt',
        cwdLabel: 'start',
        owner: { kind: 'engineer', title: 'Task 2: Update parser' },
        endsAt: tNow + 8 * 60_000,
        createdAt: tNow - 5_000
      });
      await until(win, `!!document.querySelector('[data-request-id="inbox-long"]')`, 'long command appears at end');
      const longClosedCheck = await win.webContents.executeJavaScript(`(() => {
        const row = document.querySelector('[data-request-id="inbox-long"]');
        const review = row.querySelector('.req-review-btn');
        const allow = [...row.querySelectorAll('.approval-actions button')].find(b => b.textContent === 'Allow once');
        const engineerNoWsFolder = row.querySelector('.req-cwd code')?.title === '/tmp/orin-wt';
        return !!review && review.textContent === 'Show all 42 lines' && !!allow && allow.disabled && review !== allow && engineerNoWsFolder;
      })()`);
      if (!longClosedCheck) throw new Error('Long command must have separate Review button, disabled Allow once, and no workspace folder for engineer');
      await win.webContents.executeJavaScript(`document.querySelector('[data-request-id="inbox-long"]').scrollIntoView({ block: 'center' })`);
      await shot(win, 'inbox-long-closed');

      await realDoubleClick('[data-request-id="inbox-long"] .req-review-btn');
      await until(win, `document.querySelector('[data-request-id="inbox-long"]')?.textContent.includes('echo step 42')`, 'real double-click on Review opens all 42 lines');
      const coolCheck = await win.webContents.executeJavaScript(`(() => {
        const row = document.querySelector('[data-request-id="inbox-long"]');
        const allow = [...row.querySelectorAll('.approval-actions button')].find(b => b.textContent === 'Allow once');
        return {
          settled: !!row.dataset.settled,
          disabled: allow.disabled,
          cooling: allow.dataset.cooling,
          focusOnContent: document.activeElement?.classList.contains('req-box')
        };
      })()`);
      if (coolCheck.settled || !coolCheck.disabled || coolCheck.cooling !== 'true' || !coolCheck.focusOnContent) {
        throw new Error('Review cooldown/focus check failed: ' + JSON.stringify(coolCheck));
      }
      await until(win, `[...document.querySelectorAll('[data-request-id="inbox-long"] .approval-actions button')].find(b => b.textContent === 'Allow once')?.disabled === false`, 'Allow once is enabled again after the 700 ms cooldown');
      await shot(win, 'inbox-long-open');

      // A press without a pointer (VoiceOver, click detail 0) counts only on the focused button.
      const longAllow = `[...document.querySelectorAll('[data-request-id="inbox-long"] .approval-actions button')].find(b => b.textContent === 'Allow once')`;
      await win.webContents.executeJavaScript(`(() => { document.activeElement?.blur(); ${longAllow}.scrollIntoView({ block: 'center' }); })()`);
      await sleep(1400);
      await win.webContents.executeJavaScript(`${longAllow}.click()`);
      await sleep(150);
      if (await win.webContents.executeJavaScript(`!!document.querySelector('[data-request-id="inbox-long"]').dataset.settled`)) throw new Error('A press without focus allowed');
      await win.webContents.executeJavaScript(`(() => { const b = ${longAllow}; b.focus(); b.click(); })()`);
      await until(win, `!!document.querySelector('[data-request-id="inbox-long"]').dataset.settled`, 'an assistive press on the focused Allow once allows');

      // Question with droppedQuestions & droppedOptions + persistence across page change.
      win.webContents.send('question', {
        id: 'inbox-q', threadId: 't1', server: 'Claude Code',
        owner: { kind: 'chat', title: 'Migration choices', workspace: 'Core' },
        droppedQuestions: 1,
        endsAt: tNow + 20 * 60_000,
        createdAt: tNow - 1_000,
        questions: [
          { id: 'q1', header: 'Scope', question: 'Which environment?', multiSelect: false, droppedOptions: 2, options: [{ label: 'Staging', description: 'Safe test cluster' }, { label: 'Production', description: 'Live users' }] },
          { id: 'q2', header: 'Extras', question: 'Include checks?', multiSelect: true, options: [{ label: 'Lint', description: 'Style scan' }, { label: 'Smoke', description: 'End-to-end run' }] }
        ]
      });
      await until(win, `!!document.querySelector('[data-request-id="inbox-q"]')`, 'question row appears');
      const qDroppedOk = await win.webContents.executeJavaScript(`(() => {
        const text = document.querySelector('[data-request-id="inbox-q"]').textContent;
        return text.includes('1 more question was not shown.') && text.includes('2 more options were not shown.');
      })()`);
      if (!qDroppedOk) throw new Error('droppedQuestions/droppedOptions warnings missing');
      await win.webContents.executeJavaScript(`document.querySelector('[data-request-id="inbox-q"]').scrollIntoView({ block: 'center' })`);
      await shot(win, 'inbox-question');

      const sendDisabled = `document.querySelector('[data-request-id="inbox-q"] .question .btn.primary').disabled`;
      await until(win, `!!document.querySelector('[data-request-id="inbox-q"]:not([data-guarded]) .question:not([data-guarded])')`, 'the inbox question accepts input');
      if (!await win.webContents.executeJavaScript(sendDisabled)) throw new Error('Send answers is enabled with no answer');
      await win.webContents.executeJavaScript(`[...document.querySelectorAll('[data-request-id="inbox-q"] .question-option')].find(b => b.textContent.includes('Staging'))?.click()`);
      await until(win, `[...document.querySelectorAll('[data-request-id="inbox-q"] .question-option')].find(b => b.textContent.includes('Staging'))?.getAttribute('aria-pressed') === 'true'`, 'Staging is selected');
      if (!await win.webContents.executeJavaScript(sendDisabled)) throw new Error('Send answers is enabled while an answer is missing');
      await click(win, '.view-switch [aria-label="Code"]');
      await until(win, `!document.querySelector('.agents-page')`, 'leave Agents page');
      await click(win, '.view-switch [aria-label="Agents"]');
      await until(win, `[...document.querySelectorAll('[data-request-id="inbox-q"] .question-option')].find(b => b.textContent.includes('Staging'))?.getAttribute('aria-pressed') === 'true'`, 'question selection survives page change');

      // Narrow 620px screenshot.
      win.setSize(620, 760);
      await sleep(300);
      await win.webContents.executeJavaScript(`document.querySelector('.ag-main').scrollTop = 0`);
      await shot(win, 'inbox-narrow');
      win.setSize(prevSize[0], prevSize[1]);
      await sleep(250);

      // Real pending question answered in the inbox.
      const inboxAskId = await win.webContents.executeJavaScript(`(async () => {
        const thread = await window.orin.invoke('thread:new', 'w1');
        await window.orin.invoke('thread:settings', thread.id, { connectionId: ${JSON.stringify(compareIds.connectionId)}, model: 'fake-a' });
        await window.orin.invoke('run:send', thread.id, { text: 'ASK-ME inbox colour' });
        return thread.id;
      })()`);
      await until(win, `document.querySelector('.req-inbox')?.textContent.includes('Which colour?')`, 'real question shows in Agents Overview inbox');
      const realQId = await win.webContents.executeJavaScript(`[...document.querySelectorAll('.req-inbox .req-row')].find(r => r.textContent.includes('Which colour?'))?.dataset.requestId`);
      if (!realQId) throw new Error('Could not find real question row id in inbox');
      await until(win, `!!document.querySelector('[data-request-id="' + ${JSON.stringify(realQId)} + '"]:not([data-guarded]) .question:not([data-guarded])')`, 'real question row settles before answering');
      await win.webContents.executeJavaScript(`[...document.querySelectorAll('[data-request-id="' + ${JSON.stringify(realQId)} + '"] .question-option')].find(b => b.textContent.includes('Blue'))?.click()`);
      await until(win, `[...document.querySelectorAll('[data-request-id="' + ${JSON.stringify(realQId)} + '"] .question-option')].find(b => b.textContent.includes('Blue'))?.getAttribute('aria-pressed') === 'true'`, 'Blue option selected in inbox');
      await clickText(win, `[data-request-id="${realQId}"] .question .btn.primary`, 'Send answers');
      await until(win, `document.querySelector('[data-request-id="' + ${JSON.stringify(realQId)} + '"]')?.textContent.includes('Sent answers')`, 'real question shows Sent answers in place');
      await until(win, `window.orin.invoke('thread', ${JSON.stringify(inboxAskId)}).then(t => t.messages.some(m => JSON.stringify(m.parts).includes('Answer recorded') && JSON.stringify(m.parts).includes('Blue')))`, 'real run continues after answering in inbox');

      const guardRow = '[data-request-id="inbox-answer-error"]';
      win.webContents.send('approval', {
        id: 'inbox-answer-error', threadId: 't1', origin: 'mcp', server: 'GitHub', tool: 'read',
        detail: false, choices: ['deny'], contentText: longCmd
      });
      await until(win, `!!document.querySelector('${guardRow}[data-guarded]')`, 'new inbox card is guarded');
      const inboxGuarded = await win.webContents.executeJavaScript(`(() => {
        const row = document.querySelector('${guardRow}');
        const buttons = [...row.querySelectorAll('button')];
        buttons.forEach(button => button.click());
        return buttons.length >= 3 && buttons.every(button =>
          (button.disabled || button.getAttribute('aria-disabled') === 'true') && Number(getComputedStyle(button).opacity) < 1)
          && !row.textContent.includes('echo step 42') && !!document.querySelector('.agents-page');
      })()`);
      if (!inboxGuarded) throw new Error('New inbox card did not guard its Review, Deny and conversation buttons');
      if (await win.webContents.executeJavaScript(`document.querySelector('${guardRow}').textContent.includes('Open the conversation to allow it.')`)) throw new Error('A deny-only request offers an allow instruction');
      await until(win, `!!document.querySelector('${guardRow}:not([data-guarded])')`, 'inbox guard ends');
      await click(win, `${guardRow} .approval-actions button`);
      await until(win, `document.querySelector('${guardRow} .req-error')?.textContent.includes('Smoke could not save the answer.')`, 'answer error is shown');
      const oneAnnouncement = await win.webContents.executeJavaScript(`(() => {
        const regions = [...document.querySelectorAll('[role="alert"], [aria-live]')].filter(region => region.textContent.includes('Smoke could not save the answer.'));
        return regions.length === 1 && regions[0].getAttribute('aria-live') === 'polite';
      })()`);
      if (!oneAnnouncement) throw new Error('Answer error must be announced once in the polite region');
      win.webContents.send('approval-done', { id: 'inbox-answer-error' });

      const expiredRow = '[data-request-id="inbox-deadline"]';
      win.webContents.send('approval', {
        id: 'inbox-deadline', threadId: 't1', server: 'Claude Code', tool: 'Bash',
        origin: 'cli', owner: { kind: 'engineer', title: 'Task 3: Check deadline', workspace: 'Core' },
        input: { command: 'echo deadline' }, endsAt: Date.now() + 2800
      });
      await until(win, `/Ends in [1-3] sec/.test(document.querySelector('${expiredRow} .req-ends')?.textContent)
        && document.querySelector('${expiredRow} .req-cwd')?.textContent === 'Folder not reported'`, 'inbox deadline counts seconds and the engineer has no reported folder');
      await until(win, `document.querySelector('${expiredRow} .req-ends')?.textContent === 'This request has ended.'
        && [...document.querySelectorAll('${expiredRow} .approval-actions button')].every(button => button.disabled)`, 'inbox deadline disables actions');
      win.webContents.send('approval-done', { id: 'inbox-deadline' });

      // Clean up synthetic items and verify conversation card scope, folder, and Always waits for Review.
      for (const id of ['inbox-mcp', 'inbox-diff', 'inbox-long', 'inbox-q']) win.webContents.send('approval-done', { id });
      await win.webContents.executeJavaScript(`window.orin.invoke('thread:delete', ${JSON.stringify(inboxAskId)})`);
      win.webContents.send('open-thread', 't1');
      await until(win, `!!document.querySelector('.thread') && !document.querySelector('.agents-page')`, 'conversation opens to check shared card');
      win.webContents.send('run-update', { threadId: 't1', parts: [text('Running a check.')] });
      win.webContents.send('approval', { id: 'conv-bash', threadId: 't1', origin: 'cli', server: 'Claude Code', tool: 'Bash', cwd: '/tmp/conv-cwd', cwdLabel: 'command', input: { command: longCmd } });
      await until(win, `document.querySelector('.approval')?.textContent.includes('Allow every Bash command from Claude Code in this conversation')`, 'conversation card describes real grant scope');
      const convGuarded = await win.webContents.executeJavaScript(`(() => {
        const card = document.querySelector('.approval[data-guarded]');
        if (!card) return false;
        const buttons = [...card.querySelectorAll('button')];
        buttons.forEach(button => button.click());
        return buttons.length === 4 && buttons.every(button =>
          button.getAttribute('aria-disabled') === 'true' && Number(getComputedStyle(button).opacity) < 1)
          && !card.textContent.includes('echo step 42');
      })()`);
      if (!convGuarded) throw new Error('New conversation card did not guard Show all, Deny, Always and Allow once');
      const convOk = await win.webContents.executeJavaScript(`(() => {
        const card = document.querySelector('.approval');
        const alwaysBtn = [...card.querySelectorAll('button')].find(b => b.textContent.includes('Allow every Bash'));
        const allowBtn = [...card.querySelectorAll('button')].find(b => b.textContent === 'Allow once');
        const noSilentClip = getComputedStyle(card.querySelector('.approval-input')).maxHeight === 'none';
        const hasFolder = card.textContent.includes('Runs in') && card.textContent.includes('/tmp/conv-cwd');
        return !!alwaysBtn && alwaysBtn.disabled && !!allowBtn && allowBtn.disabled && noSilentClip && hasFolder;
      })()`);
      if (!convOk) throw new Error('Conversation card failed Review gate for Always/Allow or missing folder');
      win.webContents.send('approval-done', { id: 'conv-bash' });
      win.webContents.send('approval', { id: 'conv-partial', threadId: 't1', origin: 'cli', server: 'GitHub Copilot', tool: 'edit', detail: false, detailNote: 'No complete diff or new content was provided.', input: { path: 'src/partial.js' }, contentText: longCmd, diffs: [{ path: 'src/partial.js', complete: false, note: 'Diff stopped early.' }], truncated: '… (diff truncated)', cwd: '/tmp/conv-cwd', cwdLabel: 'start', choices: ['allow', 'always', 'deny'] });
      await until(win, `document.querySelector('.approval')?.textContent.includes('src/partial.js')`, 'a request without all details shows what was received');
      const partialOk = await win.webContents.executeJavaScript(`(() => {
        const card = document.querySelector('.approval');
        const buttons = [...card.querySelectorAll('.approval-actions button')];
        const allow = buttons.find(b => b.textContent === 'Allow once');
        const notice = card.querySelectorAll('.req-notice');
        const points = [...card.querySelectorAll('.req-notice li')].map(li => li.textContent);
        return !!allow?.disabled && !buttons.some(b => b.textContent.startsWith('Allow every')) && notice.length === 1 && notice[0].nextElementSibling === allow.parentElement
          && points.at(-2) === 'The agent did not send all details.' && points.at(-1) === 'No complete diff or new content was provided.' && points.includes('Not shown in full: diff truncated.')
          && points.includes('Incomplete diff: src/partial.js.')
          && points.includes('Diff stopped early.') && !card.querySelector('.req-diff-path').textContent.includes('Incomplete diff')
          && !card.querySelector('.req-diff-note');
      })()`);
      if (!partialOk) throw new Error('A request without all details must gate Allow once behind Review, with the note above it');
      await win.webContents.executeJavaScript(`document.querySelector('.approval').scrollIntoView({ block: 'end' })`);
      await shot(win, 'conversation-partial');
      await until(win, `!!document.querySelector('.approval:not([data-guarded])')`, 'the card accepts input');
      await click(win, '.approval .req-review-btn');
      await until(win, `![...document.querySelectorAll('.approval-actions button')].find(b => b.textContent === 'Allow once').disabled`, 'Review opens Allow once for a request without all details');
      win.webContents.send('question', {
        id: 'conv-focus-next', threadId: 't1', origin: 'cli', server: 'Claude Code',
        questions: [{ id: 'one', question: 'What is next?', options: [] }]
      });
      await until(win, `document.querySelector('.question .req-cwd')?.textContent === 'Folder not reported'`, 'CLI without cwd reports a missing folder');
      await until(win, `!!document.querySelector('.approval:not([data-guarded])')`, 'the first card is ready to answer');
      await win.webContents.executeJavaScript(`(() => {
        const deny = document.querySelector('.approval .approval-actions button');
        deny.focus({ preventScroll: true });
        deny.click();
      })()`);
      await until(win, `!document.querySelector('.approval') && !!document.activeElement.closest('.question')`, 'answer moves focus to the next waiting conversation card');
      await until(win, `!!document.querySelector('.question:not([data-guarded])')`, 'the next card is ready to answer');
      await win.webContents.executeJavaScript(`(() => {
        const skip = document.querySelector('.question .approval-actions button');
        skip.focus({ preventScroll: true });
        skip.click();
      })()`);
      await until(win, `!document.querySelector('.question') && document.activeElement.matches('.composer textarea')`, 'last answer returns focus to the composer');
      win.webContents.send('question', {
        id: 'conv-deadline', threadId: 't1', server: 'Claude Code', cwd: '/tmp/ignored',
        endsAt: Date.now() - 1, questions: [{ id: 'one', question: 'Late question?', options: [{ label: 'Yes' }] }]
      });
      await until(win, `(() => {
        const card = document.querySelector('.question');
        return card?.querySelector('.req-ends')?.textContent === 'This request has ended.'
          && !card.querySelector('.req-cwd') && [...card.querySelectorAll('button, input')].every(control => control.disabled);
      })()`, 'an expired conversation card disables actions, and missing origin shows no folder');
      win.webContents.send('approval-done', { id: 'conv-deadline' });
      win.webContents.send('run-state', { threadId: 't1', running: false });
      await until(win, `!document.querySelector('.approval')`, 'conversation card clears');
      process.stdout.write('Request inbox smoke passed: contract fields, Review separation & 700ms cooldown, real double-click Review/Deny, real held-Enter isAutoRepeat, position guard, settled height, dropped Q/O, conversation card.\n');
    })();
    await keyboard(win);
    // Ship: the model writes the handoff, the user picks a file and the text, and a new conversation holds the draft.
    fs.writeFileSync(path.join(folder, 'ship-notes.md'), 'ship\n');
    const shipId = await win.webContents.executeJavaScript(`(async () => {
      const thread = await window.orin.invoke('thread:new', 'w1', { connectionId: ${JSON.stringify(compareIds.connectionId)}, model: 'fake-a', effort: '', mode: 'ask' });
      await window.orin.invoke('run:send', thread.id, { text: 'Write the ship notes' });
      return thread.id;
    })()`);
    const shipThread = `window.orin.invoke('thread', ${JSON.stringify(shipId)})`;
    await until(win, `${shipThread}.then(t => t.messages.length === 2 && !t.live)`, 'the conversation to ship has a reply');
    win.webContents.send('open-thread', shipId);
    await until(win, `document.querySelector('.thread .user-bubble')?.textContent.includes('Write the ship notes') && !document.querySelector('.ship-hint')`, 'the conversation to ship opens; a short one has no suggestion');
    await setComposer('/ship');
    await composerKey('Enter');
    await until(win, `document.querySelector('.dialog.ship [aria-label="Handoff"]')?.value.includes('> Write the ship notes') && document.querySelector('.ship-handoff').value.includes('The notes are written.') && !document.querySelector('.ship-handoff').value.includes('Add the notes')`, 'the handoff has the first request word for word and the text of the model');
    if (await win.webContents.executeJavaScript(`[...document.querySelectorAll('.ship-files input')].some(i => i.checked)`)) throw new Error('Ship selected a file that the conversation did not change');
    await clickText(win, '.ship-files label', 'ship-notes.md');
    await until(win, `document.querySelector('.ship .field textarea').value === 'Add the notes' && document.querySelectorAll('.ship-checks li').length === 5 && [...document.querySelectorAll('.ship .check')].some(l => l.textContent.startsWith(' Publish ') && !l.querySelector('input').checked)`, 'a selected file asks for a message, and the push is off');
    await shot(win, '11-ship');
    await clickText(win, '.ship .btn.primary', 'Ship');
    await until(win, `!document.querySelector('.dialog.ship') && document.querySelector('.composer textarea')?.value.includes('## Repository') && document.querySelector('.composer textarea').value.includes('Add the notes') && !document.querySelector('.thread .user-bubble')`, 'the new conversation holds the handoff and sent nothing');
    if (gitIn('show', '--name-only', '--format=%s', 'HEAD').toString().trim().split(/\n+/).join() !== 'Add the notes,ship-notes.md') throw new Error('Ship committed something else');
    const shippedTo = await win.webContents.executeJavaScript(`${shipThread}.then(t => t.shipped?.to)`);
    if (!shippedTo) throw new Error('the old conversation is not marked as shipped');
    await until(win, `window.orin.invoke('ship:check', ${JSON.stringify(shipId)}).then(r => r.checks.every(c => c.state !== 'no'))`, 'the old conversation is safe to delete');
    // The second time, the handoff that is there opens without a new turn, also from the conversation menu.
    win.webContents.send('open-thread', shipId);
    await until(win, `document.querySelector('.thread .user-bubble')?.textContent.includes('Write the ship notes')`, 'the shipped conversation opens');
    await click(win, '.thread-row.active .thread-more');
    await clickText(win, '.menu .menu-item', 'Ship…');
    await until(win, `!!document.querySelector('.dialog.ship')`, 'Ship opens from the menu');
    if (await win.webContents.executeJavaScript(`${shipThread}.then(t => t.messages.length)`) !== 4) throw new Error('Ship asked the model again');
    await clickText(win, '.ship .btn', 'Cancel');
    // A rule for /ship in the workspace keeps the typed command for the model.
    fs.writeFileSync(path.join(folder, 'AGENTS.md'), 'When I write `/ship`, commit.\n');
    await setComposer('/ship');
    await composerKey('Enter');
    await until(win, `${shipThread}.then(t => t.messages.length === 6 && !t.live && !t.shipped && !document.querySelector('.dialog.ship'))`, 'the own /ship of a workspace goes to the model');
    fs.rmSync(path.join(folder, 'AGENTS.md'));
    await win.webContents.executeJavaScript(`Promise.all([window.orin.invoke('thread:delete', ${JSON.stringify(shipId)}), window.orin.invoke('thread:delete', ${JSON.stringify(shippedTo)})])`);
    process.stdout.write('Ship smoke passed: handoff, commit of one file, new conversation, safe to delete, own /ship rule.\n');
    const copyId = await win.webContents.executeJavaScript(`window.orin.invoke('state').then(s => s.threads.find(t => t.compare?.with === ${JSON.stringify(compareIds.threadId)})?.id)`);
    if (!copyId) throw new Error('the comparison copy is not saved with its original');
    await win.webContents.executeJavaScript(`Promise.all([window.orin.invoke('thread:delete', ${JSON.stringify(copyId)}), window.orin.invoke('thread:delete', ${JSON.stringify(compareIds.threadId)})]).then(() => window.orin.invoke('connection:remove', ${JSON.stringify(compareIds.connectionId)}))`);
    fakeApi.close();
    process.stdout.write('Smoke passed: keyboard use, pending decisions across a reload, a routine execution with a question, prompt market, compare, run review, draft recovery, prompt library, Find, input navigation, home, ghost-text suggestion, inline completion, suggestion chips, / commands, @ file mentions, saved messages, live reply with approval, elapsed time and background work, themed access and effort pickers, new conversation, model picker, settings, connector connect and disconnect, Overseer, local models (search, files, download, delete), connector presets, dark and light themes, rewind, suggested replies, questions, chat and projects, split panes, thread menu, delete dialog, focus mode, usage ring, drag to reorder, branches and pull requests, code snippet bar, copy, preview, Mermaid diagrams, and isolated Run, message edit, file cards, reply export to PDF and Word, conversation export and import, planner mode and run panel, desktop settings, voice input with live words, plan usage limits, tab memory, skills library, Terminal (tmux).\n');
    stopTmux();
    app.exit(0);
  } catch (error) {
    if (errors.length) console.error('Console errors:\n' + errors.join('\n')); process.stderr.write(String(error.stack || error) + '\n'); stopTmux(); app.exit(1); }
});
