// Capture the real app with a local demo conversation, then render the README cover at 2x.
// No inference, account requests, or private conversation data are used.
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
  version: 2, workspaces: [{ id: 'demo', name: 'Orin', path: workspace }], connections: [], mcpServers: [],
  modelCache: { codex: { at: now, models: [{ id: 'gpt-6.2-sol', label: 'GPT-6.2 Sol' }] } },
  preferences: { theme: 'dark', systemPrompt: '', suggestReplies: false, notify: false, shortcut: '' },
  threads: [{ id: 'handoff', workspaceId: 'demo', title: 'Continue across models', connectionId: 'codex', model: 'gpt-6.2-sol', effort: 'high', mode: 'auto', createdAt: now, updatedAt: now, messages: [
    { id: 'question', at: now, role: 'user', parts: [text('Review the CLI updater. Keep active sessions running when a new version is installed.')] },
    { id: 'claude', at: now, role: 'assistant', connectionId: 'claude-code', model: 'claude-sonnet-5-5', parts: [text('I’d stage each release in its own folder, check the executable, then switch new sessions to that version. Existing sessions can finish with the previous executable.')] },
    { id: 'continue', at: now, role: 'user', parts: [text('Continue from that plan in Codex. What happens if the update fails?')] },
    { id: 'codex', at: now, role: 'assistant', connectionId: 'codex', model: 'gpt-6.2-sol', parts: [
      text('The working version stays selected until the new CLI passes its first-launch check.\n\n- **Stage** the download in a separate folder.\n- **Verify** the executable before selecting it.\n- **Keep** the previous version if installation or verification fails.\n\nNew sessions use the update. Active sessions continue with their existing executable.')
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
    win.setContentSize(1360, 790);
    nativeTheme.themeSource = 'dark';
    if (win.webContents.isLoading()) await new Promise(resolve => win.webContents.once('did-finish-load', resolve));
    await ready(win, '!!document.querySelector(".thread-row")');
    await win.webContents.executeJavaScript('document.querySelector(".thread-row").click()');
    await ready(win, 'document.querySelectorAll(".msg").length === 4');
    await win.webContents.executeJavaScript('document.fonts.ready');
    await win.webContents.executeJavaScript('document.activeElement?.blur()');
    await sleep(600);
    save(await capturePage(win, 1360, 790), path.join(root, 'docs/cover-app.png'), 2720, 1580);
    const cover = new BrowserWindow({ show: false, width: 1440, height: 1080, useContentSize: true, frame: false });
    await cover.loadFile(path.join(root, 'docs/cover.html'));
    await ready(cover, 'Promise.all([...document.images].map(img => img.decode())).then(() => true)');
    await cover.webContents.executeJavaScript('document.fonts.ready');
    await sleep(300);
    save(await capturePage(cover, 1440, 1080), path.join(root, 'docs/cover.png'), 2880, 2160);
    app.exit(0);
  } catch (error) { console.error(error); app.exit(1); }
});
