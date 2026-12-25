// Capture the real app with a local demo conversation, then render the README cover at 3x.
// No inference, account requests, or private conversation data are used.
require('./quiet.cjs');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { app, BrowserWindow, nativeTheme } = require('electron');
const { capturePage } = require('./capture-page.cjs');

const root = path.join(__dirname, '..');
const temporary = fs.mkdtempSync(path.join(os.tmpdir(), 'orin-cover-'));
process.env.ORIN_USER_DATA = path.join(temporary, 'data');
process.env.ORIN_LIMITS_FIXTURE = JSON.stringify({ codex: { plan: 'ChatGPT', windows: [{ id: 'primary', label: 'Session (5 hours)', used: 28, left: 72 }] } });
const workspace = path.join(temporary, 'workspace');
fs.mkdirSync(workspace, { recursive: true });
fs.mkdirSync(process.env.ORIN_USER_DATA, { recursive: true });
const now = Date.now();
const text = value => ({ type: 'text', text: value });
fs.writeFileSync(path.join(process.env.ORIN_USER_DATA, 'orin-data.json'), JSON.stringify({
  version: 2, workspaces: [{ id: 'demo', name: 'Orchestaff', path: workspace }], connections: [], mcpServers: [],
  modelCache: { codex: { at: now, models: [{ id: 'gpt-6.2-sol', label: 'GPT-6.2 Sol' }] } },
  preferences: { theme: 'dark', systemPrompt: '', suggestReplies: false, notify: false, shortcut: '' },
  threads: [{ id: 'handoff', workspaceId: 'demo', title: 'Continue across models', connectionId: 'codex', model: 'gpt-6.2-sol', effort: 'high', mode: 'auto', createdAt: now, updatedAt: now, messages: [
    { id: 'question', at: now, role: 'user', parts: [text('How can we update the CLI without interrupting a session?')] },
    { id: 'claude', at: now, role: 'assistant', connectionId: 'claude-code', model: 'claude-sonnet-5-5', parts: [text('Install each version in its own folder. Active sessions keep the old version. New sessions use the update once it passes a launch check.')] },
    { id: 'continue', at: now, role: 'user', parts: [text('What should we test before shipping?')] },
    { id: 'codex', at: now, role: 'assistant', connectionId: 'codex', model: 'gpt-6.2-sol', parts: [
      text('Start a session, install the update, then open a second session. Verify that **both sessions still work**. Repeat with a broken update and check that new sessions use the previous version.')
    ] }
  ] }]
}));

const sleep = ms => new Promise(resolve => setTimeout(resolve, ms));
async function ready(win, expression) {
  const deadline = Date.now() + 15000;
  while (Date.now() < deadline) {
    if (await win.webContents.executeJavaScript(expression)) return;
    await sleep(100);
  }
  throw new Error(`Cover did not become ready: ${expression}`);
}
function save(png, file, width, height) {
  if (png.readUInt32BE(16) !== width || png.readUInt32BE(20) !== height) throw new Error(`Unexpected capture size for ${file}`);
  fs.writeFileSync(file, png);
  console.log(`${path.relative(root, file)}: ${png.readUInt32BE(16)} × ${png.readUInt32BE(20)}`);
}

require('../electron/main.js');
app.whenReady().then(async () => {
  try {
    const win = BrowserWindow.getAllWindows()[0];
    win.setContentSize(860, 690);
    nativeTheme.themeSource = 'dark';
    if (win.webContents.isLoading()) await new Promise(resolve => win.webContents.once('did-finish-load', resolve));
    await ready(win, '!!document.querySelector(".thread-row")');
    await win.webContents.executeJavaScript('document.querySelector(".thread-row").click()');
    await ready(win, 'document.querySelectorAll(".msg").length === 4');
    await win.webContents.executeJavaScript('document.fonts.ready');
    await win.webContents.executeJavaScript('document.activeElement?.blur()');
    await sleep(600);
    save(await capturePage(win, 860, 690, 3), path.join(root, 'docs/cover-app.png'), 2580, 2070);
    const cover = new BrowserWindow({ show: false, width: 920, height: 810, useContentSize: true, frame: false });
    await cover.loadFile(path.join(root, 'docs/cover.html'));
    await ready(cover, 'Promise.all([...document.images].map(img => img.decode())).then(() => true)');
    await cover.webContents.executeJavaScript('document.fonts.ready');
    await sleep(300);
    save(await capturePage(cover, 920, 810, 3), path.join(root, 'docs/cover.png'), 2760, 2430);
    app.exit(0);
  } catch (error) { console.error(error); app.exit(1); }
});
