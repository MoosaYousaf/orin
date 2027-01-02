const { app, BrowserWindow, ipcMain, dialog, shell, Menu, safeStorage, nativeTheme, clipboard, nativeImage, Notification, globalShortcut, screen, session, systemPreferences, protocol, powerMonitor, powerSaveBlocker } = require('electron');
const path = require('node:path');
const fs = require('node:fs');
const { isUtf8 } = require('node:buffer');
const crypto = require('node:crypto');
const os = require('node:os');
const { pathToFileURL } = require('node:url');
const { Store } = require('./store');
const { Secrets } = require('./secrets');
const { Mcp, serverUrl, revision, checkTransport } = require('./mcp');
const { appendLine } = require('./atomic');
const { Runner, mapMode } = require('./runner');
const { presets, modes } = require('./providers/catalog');
const agents = require('./providers/agents');
const projects = require('./projects');

const { cliPath, searchPath: cliSearchPath, login: cliLogin, logout: cliLogout, signedIn, LOGIN, LOGOUT } = require('./providers/cli');
const git = require('./git');
const github = require('./github');
const { Files, safeName, mediaType, runs, sweepTemp } = require('./files');
const { Drafts, MAX_TEXT } = require('./drafts');
const { Prompts } = require('./prompts');
const { Compare } = require('./compare');
const { PromptMarket } = require('./prompt-market');
const transfer = require('./transfer');
const { scheme: visualScheme, installVisuals } = require('./visuals');
let visuals;
const { recordAction, resolveArtifact } = require('./artifacts.mjs');
const { Planner } = require('./planner');
const { Speech, localeFor } = require('./speech');
const { Screen, SHELLS } = require('./screen');
const { Panels } = require('./panels');
const { threadAccess } = require('./thread-access');
const { FnKeyMonitor } = require('./fn-key');
const { githubSource } = require('./skill-sources');
const { SkillTrials } = require('./skill-trials');
const { collectionView, saveCollection, saveVariants } = require('./skill-groups');
const { SkillMarket } = require('./skill-market');
const { SkillCommunity } = require('./skill-community');
const { SkillCatalog } = require('./skill-catalog');
const { SkillInstaller } = require('./skill-installer');
const { portable, adaptation } = require('./skill-drafts');
const { SkillLibrary } = require('./skill-library');
const { SkillDelivery } = require('./skill-delivery');
const { contextWindow } = require('./providers/usage');
const commands = require('./commands');
const desktop = require('./desktop');
const { Limits } = require('./limits');
const { migrateFromHanobi } = require('./rename');
const { ModelCatalog } = require('./models-catalog');
const { Market } = require('./market');
const { searchThreads } = require('./search');
const hf = require('./hf');
const { Engine, toolPath } = require('./llama');
const { Terminal } = require('./terminal');
const { startExtensions } = require('./extensions');
const usageLog = require('./usage-log');
const shipping = require('./shipping');
const { parseReply, shipChecks } = require('./ship.mjs');
const { PendingDecisions } = require('./pending-decisions');
const { RequestNotices, normalizeQuietHours, parseQuietHours, inQuietHours } = require('./request-notices');
const { AutomationStore, FREE: FREE_LIMITS } = require('./automation/store');
const { ExecutionLog } = require('./automation/executions');
const { Coordinator, OPEN: OPEN_EXECUTIONS } = require('./automation/coordinator');
const { checkFiles } = require('./automation/check');
const { KINDS: AUTOMATION_KINDS } = require('./automation/schema');
const { CliUpdates, configure: configureClis } = require('./cli-updates');
// From package.json, not from Electron: a script started with `electron <file>` reports Electron's version.
const VERSION = require('../package.json').version;

// The app was called Orin. The internal name stays: it names the data folder and the Keychain item, so a change would
// lose the saved conversations and keys. DISPLAY_NAME is the name people see.
// `npm start` runs as "Orin Dev" with its own data folder and instance lock, so it opens next to the installed app.
const DISPLAY_NAME = 'Orchestaff';
app.setName(app.isPackaged ? 'Orin' : 'Orin Dev');
// The installed app refuses debugging switches: a debug port gives full control of its windows and IPC.
if (app.isPackaged && process.argv.some(arg => /^--(remote-debugging-(port|pipe)|inspect(-brk|-port)?|js-flags)(=|$)/.test(arg))) app.exit(1);
// Tests and smoke runs use a throwaway data folder.
if (process.env.ORIN_USER_DATA) app.setPath('userData', process.env.ORIN_USER_DATA);
else if (!app.isPackaged) app.setPath('userData', path.join(app.getPath('appData'), 'Orin Dev'));
const cliDirectory = path.join(app.getPath('userData'), 'CLIs');
configureClis(cliDirectory);
const cliUpdates = new CliUpdates({ directory: cliDirectory, which: cliPath, searchPath: cliSearchPath });
// Data saved under the old name moves to the new folder once, before anything reads it.
if (!process.env.ORIN_USER_DATA) try { migrateFromHanobi(app.getPath('appData'), app.isPackaged ? 'Hanobi' : 'Hanobi Dev', app.getName()); } catch (error) { console.error('Could not move the Hanobi data folder:', error); }
// One Orchestaff at a time: a second launch shows the open window.
if (!app.requestSingleInstanceLock()) app.quit();
const windows = new Set();
let extensions, decisions, automation, executions, coordinator;
let store, drafts, prompts, promptMarket, compare, secrets, mcp, runner, planner, market, files, speech, fnKey, screenControl, limits, attention, requestNotices, library, downloads, engine, terminal, skillLibrary, skillDelivery, skillInstaller, skillCatalog, skillMarket, skillTrials, skillCommunity, update = null, shortcutError = '';

function send(channel, value) {
  for (const win of windows) if (!win.isDestroyed()) win.webContents.send(channel, value);
  if (attention) noticeFor(channel, value);
  // A finished turn used part of the plan, so its limits are read again.
  if (channel === 'run-state' && !value.running) { const cli = cliOf(store.data.threads.find(t => t.id === value.threadId)?.connectionId); if (cli) limits.get(cli, { force: true }); }
  // A finished turn can free the workspace a queued routine waits for.
  if ((channel === 'run-state' && !value.running) || (channel === 'tasks' && !value.tasks.length)) coordinator?.pump();
  if (channel === 'automation-changed') keepAwake();
}
// With the user's setting on, the Mac does not go to sleep on its own while a routine can start or runs. The display still turns off.
let awake = null;
function keepAwake() {
  const wanted = !!store.data.preferences.keepAwake && !!coordinator?.needsMac();
  if (wanted === (awake !== null)) return;
  if (wanted) awake = powerSaveBlocker.start('prevent-app-suspension');
  else { powerSaveBlocker.stop(awake); awake = null; }
}
function accountCli(connectionId) {
  const { preset } = runner.resolve(connectionId);
  if (preset.kind !== 'cli') throw new Error('Only CLI connections have a sign-in here.');
  return preset.cli;
}
// The CLI of a connection when Orchestaff can read its plan limits, else null.
function cliOf(connectionId) {
  const preset = presets[connectionId] || presets[store.data.connections.find(c => c.id === connectionId)?.preset];
  return preset?.kind === 'cli' && limits.supports(preset.cli) ? preset.cli : null;
}
// A reply that ends, or a request that waits, while Orchestaff is in the background gets a notification.
function noticeFor(channel, value) {
  if (channel === 'approval-done') { requestNotices?.onDone(value?.id); return; }
  if (!value?.threadId) return;
  // Fixed text, not the reply or the error: a notification can show on the lock screen and in Notification Center.
  if (channel === 'run-state' && !value.running) {
    const thread = store.data.threads.find(t => t.id === value.threadId);
    if (thread) requestNotices?.onReply({ threadId: thread.id, title: thread.title, error: value.error });
  } else if (channel === 'approval' || channel === 'question') {
    requestNotices?.onRequest(channel, value);
  }
}
function openRequests() {
  const win = showWindow();
  const open = () => win.webContents.send('open-requests');
  win.webContents.isLoading() ? win.webContents.once('did-finish-load', open) : open();
}
// Shows a window (making one if none is open) and, with a thread id, opens that conversation.
function showWindow(threadId) {
  const win = BrowserWindow.getFocusedWindow() || [...windows].filter(w => !w.isDestroyed()).at(-1) || createWindow();
  if (win.isMinimized()) win.restore();
  win.show(); win.focus(); app.focus({ steal: true });
  if (threadId) { const open = () => win.webContents.send('open-thread', threadId); win.webContents.isLoading() ? win.webContents.once('did-finish-load', open) : open(); }
  return win;
}
const moduleShortcuts = new Map(); // accelerator -> function, from official modules
// What ends a live session from outside: the screen locks, the Mac sleeps, or the user turns Screen control off.
const liveEnds = new Set();
const endLive = reason => { for (const end of liveEnds) end(reason); };
// The global shortcut shows Orchestaff from any app, and hides it when it is already in front.
function registerShortcut() {
  globalShortcut.unregisterAll();
  for (const [keys, run] of moduleShortcuts) try { globalShortcut.register(keys, run); } catch { /* In use by another app: the button still works. */ }
  shortcutError = '';
  const accelerator = store.data.preferences.shortcut ?? desktop.DEFAULT_SHORTCUT;
  if (!accelerator) return;
  try { if (!globalShortcut.register(accelerator, () => (BrowserWindow.getFocusedWindow() ? app.hide() : showWindow()))) shortcutError = `${accelerator} is in use by another app.`; }
  catch { shortcutError = `${accelerator} is not a valid shortcut.`; }
}
// Settings > General > Privacy: "Connect automatically" (preferences.autoConnect) stops all of these.
const backgroundChecks = new desktop.BackgroundChecks(() => store.data.preferences.autoConnect !== false);
async function checkUpdate() { update = await desktop.checkForUpdate(VERSION, undefined, require('../package.json').orinEdition === 'official'); changed(); return update; }
const changed = () => send('changed');
const automationKind = kind => (AUTOMATION_KINDS.includes(kind) ? kind : (() => { throw new Error('Unknown automation collection.'); })());
// Settings, the open and the latest executions, and any file that could not be read. Limits come from the edition's policy.
function automationView() {
  const all = executions.list();
  return {
    ...Object.fromEntries(AUTOMATION_KINDS.map(kind => [kind, automation.list(kind)])),
    routines: automation.list('routines').map(r => ({ ...r, nextAt: coordinator.nextRun(r) })),
    advancedScheduling: !!extensions?.advancedSchedule(),
    workflowRecovery: !!extensions?.recovery(),
    agentLearning: !!extensions?.learning(),
    // Open work always shows, also when it is older than the latest 100.
    executions: all.filter((e, i) => i >= all.length - 100 || OPEN_EXECUTIONS.includes(e.state)),
    limits: extensions?.snapshot().limits || FREE_LIMITS,
    readOnly: [...automation.readOnly],
    warnings: [...automation.warnings, ...executions.warnings]
  };
}
// Menu actions that change one window's layout go only to the focused window.
const focused = action => BrowserWindow.getFocusedWindow()?.webContents.send('menu', action);

const dataFile = () => path.join(app.getPath('userData'), 'orin-data.json');

function createWindow() {
  // The first window opens where the last one closed. More windows open with the default size.
  const first = !windows.size, saved = store.data.preferences.window;
  const bounds = first ? desktop.restoreBounds(saved, screen.getAllDisplays()) : {};
  const win = new BrowserWindow({
    width: 1360, height: 880, ...bounds, minWidth: 860, minHeight: 560,
    backgroundColor: nativeTheme.shouldUseDarkColors ? '#1c1d26' : '#f9fafb',
    titleBarStyle: 'hiddenInset', trafficLightPosition: { x: 16, y: 18 },
    // plugins: Chromium's PDF viewer, for PDFs in the file viewer.
    webPreferences: { preload: path.join(__dirname, 'preload.js'), contextIsolation: true, nodeIntegration: false, sandbox: true, plugins: true }
  });
  windows.add(win);
  visuals.attach(win.webContents);
  win.on('closed', () => windows.delete(win));
  win.on('blur', () => fnKey?.blur(win));
  if (first && saved?.fullScreen) win.once('ready-to-show', () => win.setFullScreen(true));
  // getNormalBounds is the size outside full screen, so a full-screen window still saves a usable size.
  const remember = () => { if (!win.isDestroyed()) { store.data.preferences.window = { ...win.getNormalBounds(), fullScreen: win.isFullScreen() }; store.save(); } };
  let timer;
  for (const event of ['resize', 'move', 'enter-full-screen', 'leave-full-screen']) win.on(event, () => { clearTimeout(timer); timer = setTimeout(remember, 400); });
  win.on('close', remember);
  // Leaving full screen with the window button also leaves focus mode.
  win.on('leave-full-screen', () => win.webContents.send('menu', 'focus-off'));
  if (devEnv('VITE_DEV_SERVER_URL')) win.loadURL(devEnv('VITE_DEV_SERVER_URL'));
  else win.loadFile(path.join(__dirname, '../dist/renderer/index.html'));
  // Only a trusted host click may ask the OS to open an external link.
  win.webContents.setWindowOpenHandler(() => ({ action: 'deny' }));
  win.webContents.on('will-navigate', event => event.preventDefault());
  return win;
}

function state() {
  const summary = store.summary();
  return {
    ...summary,
    access: extensions.snapshot(),
    mcpServers: summary.mcpServers.map(s => { const secret = secrets.get(`mcp:${s.id}`) || {}; return { ...s, envKeys: Object.keys(secret.env || {}), headerKeys: Object.keys(secret.headers || {}) }; }),
    connections: runner.connections(),
    presets: Object.fromEntries(Object.entries(presets).map(([id, p]) => [id, { name: p.name, kind: p.kind, route: p.route, needsKey: !!p.needsKey, baseURL: p.baseURL || '', efforts: p.efforts, keyUrl: p.keyUrl || '', note: p.note || '', customModels: !!p.customModels, asks: !!p.asks, ...(p.access ? { access: p.access } : {}), ...(p.kind === 'cli' ? { models: p.models, cli: p.cli } : {}),
      ...(p.agent ? { agent: { protocol: p.agent.protocol, command: [p.agent.command, ...p.agent.args].join(' '), login: p.agent.login } } : {}) }])),
    voice: { language: store.data.preferences.voice?.language || 'en', available: speech.available() },
    screen: { on: !!store.data.preferences.screen, available: screenControl.available() },
    local: { engine: engine.status(), downloads: downloads.list(), models: library.list() },
    desktop: { version: VERSION, packaged: app.isPackaged, openAtLogin: app.isPackaged && app.getLoginItemSettings().openAtLogin, shortcut: store.data.preferences.shortcut ?? desktop.DEFAULT_SHORTCUT, shortcutError, notify: store.data.preferences.notify !== false, quietHours: normalizeQuietHours(store.data.preferences.quietHours), keepAwake: !!store.data.preferences.keepAwake, update, screenReader: app.accessibilitySupportEnabled },
    modes, mcpStatus: mcp.statuses(), running: Object.keys(runner.live()), background: runner.backgroundTasks(), warning: store.warning || secrets.warning || drafts.warning || prompts.warning, secretsAvailable: secrets.available()
  };
}

// Native turns hold provider request data the renderer never needs.
// Ship works in the user's own conversations. An engineer and a comparison copy have their own ways to finish.
function shippable(id) {
  const thread = store.thread(id);
  if (thread.task != null || thread.worktree || thread.compare || thread.automation) throw new Error('Ship works only in your own conversations.');
  if (runner.runs.has(id)) throw new Error('Stop the reply first.');
  runner.assertNoTasks(id);
  if (!thread.messages.some(m => m.role === 'assistant')) throw new Error('There is nothing to ship yet.');
  return thread;
}
// What Ship knows about a conversation now: its changed files, and the facts for the safe-to-delete check.
async function shipView(id) {
  const thread = store.thread(id), workspace = store.workspace(thread.workspaceId);
  const work = workspace.kind === 'code' ? await shipping.inspect(workspace.path, thread, store.data.threads.filter(t => t.id !== id && t.workspaceId === thread.workspaceId)) : null;
  const next = thread.shipped && store.data.threads.find(t => t.id === thread.shipped.to);
  const draft = drafts.data[id];
  return { work, facts: {
    running: runner.runs.has(id), tasks: runner.tasks.has(id), openRuns: planner.list(id).some(run => !['applied', 'discarded'].includes(run.state)),
    draft: !!draft && (!!draft.files?.length || !!draft.text.trim() && !/^\/ship\b/.test(draft.text.trim())), handoff: !!next && (next.messages.length > 0 || !!drafts.data[next.id]?.text),
    attachments: [...new Set(thread.messages.flatMap(m => m.parts.filter(p => (p.type === 'file' && !p.mention) || p.type === 'image').map(p => p.name || 'image')))],
    git: shipping.checkFacts(work)
  } };
}
async function askMicrophone() {
  const mic = process.platform !== 'darwin' || systemPreferences.getMediaAccessStatus('microphone') === 'granted' || await systemPreferences.askForMediaAccess('microphone');
  if (!mic) throw new Error('Orchestaff cannot use the microphone. Allow it in System Settings → Privacy & Security → Microphone.');
}
const shippingNow = new Set();
const projectsRoot = () => path.join(app.getPath('userData'), 'Projects');
function projectById(id) {
  const project = store.workspace(id);
  if (project.kind !== 'project') throw new Error('Project not found.');
  return project;
}

function threadView(id) {
  const { messages, ...thread } = store.thread(id);
  return { ...thread, messages: messages.map(({ native, checkpoint, ...m }) => ({ ...m, ...(checkpoint ? { checkpoint: true } : {}) })), live: runner.live()[id] || null, startedAt: runner.startedAt(id) };
}

function mcpRecord(input, existing = {}) {
  const name = String(input.name || existing.name || '').trim().slice(0, 60);
  if (!name) throw new Error('Name the server.');
  const transport = input.transport === 'http' ? 'http' : 'stdio';
  if (transport === 'stdio' && !String(input.command || '').trim()) throw new Error('Enter the command that starts the server.');
  if (transport === 'http') checkTransport(String(input.url || '').trim());
  return { id: existing.id || crypto.randomUUID(), name, transport, command: String(input.command || '').trim(), args: (input.args || []).map(a => String(a).replace(/^~(?=\/|$)/, os.homedir())), url: serverUrl(String(input.url || '').trim()), oauth: transport === 'http' && !!input.oauth, enabled: input.enabled ?? existing.enabled ?? !(transport === 'http' && input.oauth) };
}

// Security events: what changed, never a secret value or a prompt. Kept private in <userData>/security-events.jsonl.
const audit = (action, details = {}) => { try { appendLine(path.join(app.getPath('userData'), 'security-events.jsonl'), { at: new Date().toISOString(), action, ...details }); } catch {} };

// Paths of files the user dropped or pasted, granted by the preload for 2 minutes.
const fileGrants = new Map(); // path -> expiry
const useGrant = file => { const ok = fileGrants.get(file) > Date.now(); fileGrants.delete(file); return ok; };

// Development and test overrides (dev server, fake helpers, fixtures). The installed app ignores them, so a changed
// launch environment cannot swap its interface or helpers.
const devEnv = name => (app.isPackaged ? undefined : process.env[name]);

// The window for dialogs and Quick Look; a click can arrive while no window has focus.
const activeWindow = () => BrowserWindow.getFocusedWindow() || [...windows].find(w => !w.isDestroyed());
const threadFile = (threadId, file) => { const thread = store.thread(threadId); return files.resolve(thread.id, store.workspace(thread.workspaceId).path, file); };

// Runs an HTML snippet with JavaScript on, in its own window. The page has an opaque origin (a data URL), its own
// in-memory session (one per window, so snippets share no cookies or storage), no preload and no Node.js, and every
// permission request (camera, microphone, location, notifications) is denied. It may load from the internet over https,
// so CDN libraries work. This Mac and the local network are blocked, by name and by the addresses a name resolves to.
const MAX_RUN = 1.5 * 1024 * 1024;
const privateHost = host => /^(localhost|.*\.localhost|.*\.local|127\..*|0\..*|10\..*|192\.168\..*|169\.254\..*|100\.(6[4-9]|[7-9]\d|1[01]\d|12[0-7])\..*|172\.(1[6-9]|2\d|3[01])\..*|::1|::|::ffff:.*|f[cd][0-9a-f:]*|fe[89ab][0-9a-f:]*)$/i.test(host);
function runHtml(html, title = 'Snippet') {
  html = String(html || '');
  if (Buffer.byteLength(html) > MAX_RUN) throw new Error('The snippet is too large to run (1.5 MB at most).');
  const partition = `orin-run-${crypto.randomUUID()}`;
  const ses = session.fromPartition(partition);
  ses.webRequest.onBeforeRequest((details, callback) => {
    const url = new URL(details.url);
    if (url.protocol === 'data:' || url.protocol === 'blob:') return callback({});
    const host = url.hostname.replace(/^\[|\]$/g, '');
    if (url.protocol !== 'https:' || privateHost(host)) return callback({ cancel: true });
    // A public name can point to a private address; Chromium reuses this lookup for the request.
    ses.resolveHost(host).then(({ endpoints }) => callback({ cancel: !endpoints.length || endpoints.some(e => privateHost(e.address)) }), () => callback({ cancel: true }));
  });
  ses.setPermissionRequestHandler((_wc, _permission, callback) => callback(false));
  ses.setPermissionCheckHandler(() => false);
  const win = new BrowserWindow({ width: 960, height: 720, title: `Run: ${String(title).slice(0, 80)}`, backgroundColor: nativeTheme.shouldUseDarkColors ? '#1f1f1e' : '#ffffff',
    webPreferences: { partition, sandbox: true, contextIsolation: true, nodeIntegration: false, javascript: true, webviewTag: false, spellcheck: false } });
  // webRequest does not see WebRTC. This policy stops its direct UDP traffic and hides the local addresses.
  win.webContents.setWebRTCIPHandlingPolicy('disable_non_proxied_udp');
  win.webContents.setWindowOpenHandler(() => ({ action: 'deny' }));
  win.webContents.on('will-navigate', event => event.preventDefault());
  win.webContents.on('page-title-updated', event => event.preventDefault());
  win.on('closed', () => { ses.webRequest.onBeforeRequest(null); ses.clearStorageData().catch(() => {}); });
  win.loadURL(`data:text/html;charset=utf-8;base64,${Buffer.from(html).toString('base64')}`);
  return win;
}

// HTML to PDF with Chromium's printer, in a hidden window with scripts off.
async function printPdf(html) {
  const source = path.join(app.getPath('temp'), `orin-print-${crypto.randomUUID()}.html`);
  fs.writeFileSync(source, html, { mode: 0o600, flag: 'wx' });
  const partition = `orin-print-${crypto.randomUUID()}`;
  const printSession = session.fromPartition(partition);
  const sourceURL = pathToFileURL(source).href;
  printSession.webRequest.onBeforeRequest((details, callback) => callback({ cancel: !(details.url === sourceURL && details.resourceType === 'mainFrame') && !details.url.startsWith('data:') }));
  const win = new BrowserWindow({ show: false, webPreferences: { partition, sandbox: true, javascript: false, contextIsolation: true, nodeIntegration: false } });
  win.webContents.setWindowOpenHandler(() => ({ action: 'deny' }));
  win.webContents.on('will-navigate', event => event.preventDefault());
  try {
    await win.loadFile(source);
    return await win.webContents.printToPDF({ printBackground: true, margins: { top: 0.6, bottom: 0.6, left: 0.6, right: 0.6 } });
  } finally { win.destroy(); printSession.webRequest.onBeforeRequest(null); fs.rmSync(source, { force: true }); }
}

// Tile thumbnails. PNG and JPEG images are scaled here on every platform, so they keep their shape.
// Other files use the system previewer (Quick Look on macOS), which Electron has only on macOS and Windows.
async function thumbnail(full, size) {
  if (/\.(png|jpe?g|gif|webp)$/i.test(full)) {
    const image = nativeImage.createFromPath(full);
    if (!image.isEmpty()) {
      const { width, height } = image.getSize(), scale = Math.min(1, size / Math.max(width, height));
      return image.resize({ width: Math.max(1, Math.round(width * scale)), height: Math.max(1, Math.round(height * scale)), quality: 'good' }).toPNG();
    }
  }
  if (!['darwin', 'win32'].includes(process.platform)) return null;
  const preview = await nativeImage.createThumbnailFromPath(full, { width: size, height: size });
  return preview.isEmpty() ? null : preview.toPNG();
}

// In full screen, Finder opens in another Space and the screen leaves Orchestaff. A file sheet on Orchestaff's window shows the
// folder instead; Open opens the chosen files. Outside full screen, Finder opens on top of Orchestaff.
async function reveal(target, { file = false } = {}) {
  const win = BrowserWindow.getFocusedWindow();
  if (!win?.isFullScreen()) {
    if (file) return shell.showItemInFolder(target);
    const error = await shell.openPath(target);
    if (error) throw new Error(error);
    return;
  }
  const picked = await dialog.showOpenDialog(win, { defaultPath: target, buttonLabel: 'Open', properties: ['openFile', 'multiSelections', 'createDirectory'] });
  for (const chosen of picked.canceled ? [] : picked.filePaths) {
    const error = await shell.openPath(chosen);
    if (error) throw new Error(error);
  }
}

function skillWorkspace(id, threadId) {
  const workspace = store.workspace(id);
  const thread = threadId && store.data.threads.find(row => row.id === threadId && row.workspaceId === id);
  return thread?.worktree ? { ...workspace, path: thread.worktree } : workspace;
}

function skillsChanged() { send('skills-changed', {}); }
// The Skills panel's view of one workspace: library skills with their scope, the folders found on disk, and the meter.
async function skillView(id) {
  const workspace = id ? store.workspace(id) : null;
  const inventory = await skillDelivery.inventory(workspace || {});
  const names = workspace ? await skillDelivery.claudeNames(workspace, inventory) : new Map();
  const found = inventory.filter(f => !f.managed);
  const window = model => runner.catalog?.find(model)?.context || contextWindow(model);
  return {
    library: skillLibrary.list().map(s => ({ id: s.id, policy: s.policy, adopted: s.placed.filter(c => c.adopted).map(c => c.path), name: s.name, description: s.description, path: s.path, source: s.source?.kind || 'folder', catalogId: s.source?.catalogId, compatibility: s.source?.compatibility, scope: s.scope,
      usage: s.usage, unused: !!workspace && skillLibrary.unused(s, workspace.id), scripts: fs.existsSync(path.join(s.path, 'scripts')),
      commit: s.source?.commit, available: s.available, rollback: !!s.previous,
      placed: s.placed.map(c => c.path), changed: s.placed.filter(c => !skillLibrary.unchanged(s, c)).map(c => c.path),
      agy: inventory.some(f => f.managed && f.name === s.name && f.readers.includes('agy')),
      active: workspace ? skillLibrary.isActive(s, workspace.id) : false, claudeName: names.get(s.name) || null, clash: found.some(f => f.name === s.name) })),
    catalogs: runner.connections().filter(c => c.kind !== 'cli').map(c => ({ id: c.id, name: c.name, enabled: skillLibrary.catalogEnabled(c) })),
    variantGroups: skillLibrary.data.variants, canPlace: !!skillLibrary.placementHome, share: skillLibrary.data.share,
    found: found.map(f => ({ usage: workspace && skillLibrary.data.external[skillLibrary.externalKey(f, workspace)]?.usage, active: f.active, kind: f.kind, source: f.source, readers: f.readers, name: f.name, description: f.description, path: f.path })),
    meter: workspace ? await skillDelivery.meter(workspace, window).catch(() => null) : null,
    workspaces: store.data.workspaces.map(w => ({ id: w.id, name: w.name, kind: w.kind })),
    warning: [skillLibrary.warning, skillLibrary.sharingWarning].filter(Boolean).join(' ')
  };
}

// Serialize scope changes and Trash operations so a second request cannot reuse a pending placement.
let pendingCopies = Promise.resolve();
function changeCopies(change, { sync = true } = {}) {
  const job = pendingCopies.then(async () => {
    try {
      const result = await change();
      if (!sync) return result;
      try {
        const conflicts = await skillLibrary.syncCopies();
        skillLibrary.sharingWarning = conflicts.length ? `Kept existing personal folders unchanged: ${conflicts.join(', ')}` : null;
      } catch (error) { skillLibrary.sharingWarning = `Library saved. Terminal sharing failed. ${error.message}`; }
      return result;
    } finally { skillsChanged(); }
  });
  pendingCopies = job.catch(() => {});
  return job;
}

async function communityView(refresh) {
  return {
    ...await skillCommunity.list({ refresh, records: Object.values(skillLibrary.data.skills) }),
    share: skillLibrary.data.share,
    feeds: skillCatalog.sources()
  };
}

const handlers = {
  state: () => state(),
  thread: id => threadView(id),
  'workspace:choose': async () => {
    const picked = await dialog.showOpenDialog({ properties: ['openDirectory', 'createDirectory'] });
    if (picked.canceled || !picked.filePaths[0]) return null;
    const workspace = store.addWorkspace(picked.filePaths[0]); changed(); return workspace;
  },
  'workspace:remove': async id => {
    if (store.data.threads.some(t => t.workspaceId === id && runner.runs.has(t.id))) throw new Error('Stop running conversations first.');
    if (store.data.threads.some(t => t.workspaceId === id && runner.tasks.has(t.id))) throw new Error('Stop the background tasks of its conversations first.');
    if (coordinator.usesWorkspace(id)) throw new Error('A routine runs in this workspace. Cancel it first.');
    const workspace = store.workspace(id);
    if (workspace.kind === 'chats') throw new Error('The Chats list cannot be removed.');
    const threadIds = store.data.threads.filter(t => t.workspaceId === id).map(t => t.id);
    for (const run of planner.list()) if (run.workspaceId === id && !['applied', 'discarded'].includes(run.state)) await planner.discard(run.id);
    await Promise.all(threadIds.map(threadId => files.remove(threadId)));
    for (const thread of store.data.threads.filter(t => t.workspaceId === id)) await compare.remove(thread).catch(() => {});
    for (const threadId of threadIds) skillTrials.forgetThread(threadId);
    store.removeWorkspace(id);
    // Routines and agents keep their settings without the workspace; routines turn off. Waiting work is canceled.
    coordinator.forgetWorkspace(id);
    try { automation.detachWorkspace(id); } catch (error) { console.warn('Could not update automation records:', error.message); }
    skillLibrary.forgetWorkspace(id);
    fs.rmSync(path.join(app.getPath('userData'), 'Skills', 'delivery', id), { recursive: true, force: true });
    drafts.prune(store.data.threads.map(t => t.id));
    // A project folder belongs to Orchestaff, so it goes with the project. A code folder stays on disk.
    if (workspace.kind === 'project' && fs.existsSync(projectsRoot()) && workspace.path.startsWith(fs.realpathSync(projectsRoot()) + path.sep)) fs.rmSync(workspace.path, { recursive: true, force: true });
    changed();
  },
  'project:create': name => {
    name = String(name || '').trim().slice(0, 80) || 'New project';
    const folder = path.join(projectsRoot(), crypto.randomUUID());
    fs.mkdirSync(folder, { recursive: true });
    const project = store.addWorkspace(folder, name, { kind: 'project', instructions: '' });
    projects.writeContext(project);
    changed(); return project;
  },
  'project:update': (id, patch = {}) => {
    const project = projectById(id);
    if ('name' in patch) project.name = String(patch.name).trim().slice(0, 80) || project.name;
    if ('instructions' in patch) project.instructions = String(patch.instructions).slice(0, 50000);
    store.save(); projects.writeContext(project); changed();
  },
  'project:files': id => projects.files(projectById(id)),
  'project:add-files': async id => {
    const project = projectById(id);
    const picked = await dialog.showOpenDialog({ properties: ['openFile', 'multiSelections'] });
    if (picked.canceled) return [];
    const added = projects.addFiles(project, picked.filePaths);
    projects.warm(project, added);
    return added;
  },
  'project:remove-file': (id, name) => projects.removeFile(projectById(id), name),
  'workspace:open': id => reveal(store.workspace(id).path),
  'thread:new': (workspaceId, settings, provisional) => {
    // A new conversation never starts as an Overseer run; an older saved lastModel can still carry the old flag.
    const { overseer, planner, ...base } = settings || store.data.preferences.lastModel || { connectionId: runner.connections().find(c => c.ready)?.id || 'claude-code', model: '', effort: '', mode: 'auto' };
    // A chat starts at Ask first, whatever access the last code conversation had, and does not change that default.
    // It is created in Ask first, so a model setting that fails below cannot leave it with more access.
    const chat = store.workspace(workspaceId).kind !== 'code', last = store.data.preferences.lastModel;
    const thread = store.addThread(workspaceId, { ...(provisional === true ? { provisional: true } : {}), connectionId: base.connectionId, model: '', effort: '', mode: chat ? 'ask' : 'auto' });
    try { runner.setThreadSettings(thread.id, chat ? { ...base, mode: 'ask' } : base); } catch {}
    if (chat) store.data.preferences.lastModel = last;
    changed(); return threadView(thread.id);
  },
  // Export: JSON keeps text, tool calls, and files, so it can be imported; Markdown is a readable copy.
  'thread:export': async (id, format) => {
    const thread = store.thread(id), markdown = format === 'markdown';
    // The dialog says what the file holds: tool calls can include file contents and command output.
    const message = markdown ? 'The export includes messages, thinking, and tool inputs and outputs.' : 'The export includes messages, thinking, tool inputs and outputs, and attached files (up to 50 MB).';
    const target = await dialog.showSaveDialog(activeWindow(), { message, defaultPath: path.join(app.getPath('downloads'), safeName(`${thread.title}.${markdown ? 'md' : 'json'}`)) });
    if (target.canceled || !target.filePath) return null;
    fs.writeFileSync(target.filePath, markdown ? transfer.toMarkdown(thread) : transfer.toJson(thread));
    return target.filePath;
  },
  // Import makes a new conversation in the workspace. No provider session exists for it, so the next turn replays the transcript.
  'thread:import': async workspaceId => {
    const picked = await dialog.showOpenDialog(activeWindow(), { properties: ['openFile'], filters: [{ name: 'Orchestaff conversation', extensions: ['json'] }] });
    if (picked.canceled || !picked.filePaths[0]) return null;
    if (fs.statSync(picked.filePaths[0]).size > 200 * 1024 * 1024) throw new Error('The export is larger than 200 MB.');
    const { title, messages } = transfer.parse(fs.readFileSync(picked.filePaths[0], 'utf8'));
    const { id } = handlers['thread:new'](workspaceId);
    // A failed import leaves no half conversation and no partly written files.
    let placed;
    try { placed = transfer.writeFiles(messages, files.dir(id, 'in')); }
    catch (error) { store.removeThread(id); await files.remove(id).catch(() => {}); changed(); throw error; }
    store.update(id, { title, replay: true, messages: placed.map(m => ({ id: crypto.randomUUID(), at: Date.now(), ...m })) });
    changed(); send('thread-changed', { threadId: id });
    return id;
  },
  // Planner runs: the run page lists them; Apply merges a finished run into the user's branch, Discard removes it.
  'planner:runs': threadId => planner.list(threadId),
  'planner:apply': async id => { const run = await planner.apply(id); changed(); return run; },
  'planner:discard': async id => { const run = await planner.discard(id); changed(); return run; },
  'thread:pin': (id, pinned) => { store.thread(id).pinned = !!pinned; store.save(); changed(); },
  // ids: one sidebar list in its new order. Ranks start at the current time, so new threads still sort above them.
  'workspace:reorder': ids => {
    if (!Array.isArray(ids)) throw new Error('Expected a list of groups.');
    ids.forEach((id, i) => { store.workspace(String(id)).order = i; });
    store.save(); changed();
  },
  'thread:reorder': ids => {
    if (!Array.isArray(ids)) throw new Error('Expected a list of conversations.');
    const top = Date.now();
    ids.forEach((id, i) => { store.thread(String(id)).rank = top - i; });
    store.save(); changed();
  },
  // Moving changes the working folder, so a CLI session cannot continue; the next turn replays the transcript.
  'thread:move': (id, workspaceId) => {
    if (runner.runs.has(id)) throw new Error('Stop the reply first.');
    const thread = store.thread(id);
    const from = store.workspace(thread.workspaceId), to = store.workspace(workspaceId);
    if ((from.kind === 'code') !== (to.kind === 'code')) throw new Error('A conversation moves only between chats and projects, or between code workspaces.');
    if (from.id !== to.id) store.update(id, { workspaceId, sessionId: null, replay: thread.messages.length > 0, parked: {}, catchUp: null });
    changed(); send('thread-changed', { threadId: id });
  },
  // Unsent drafts: all of them once at start, then one write per change (coalesced in drafts.js).
  'draft:all': () => drafts.all(store.data.threads.map(t => t.id)),
  'draft:set': (id, draft) => {
    const thread = store.thread(id);
    if (thread.provisional && (draft?.text || draft?.files?.length || draft?.skills?.length)) {
      store.update(id, { provisional: false });
      changed();
    }
    drafts.set(id, draft);
  },
  // The prompt library (electron/prompts.js). Each change returns the whole library.
  'prompts:get': () => prompts.get(),
  'prompts:toggle': (list, body) => prompts.toggle(String(list), body),
  'prompts:add': (list, body) => prompts.add(String(list), body),
  'prompts:import': text => prompts.import(text),
  'prompts:remove-community': body => prompts.removeCommunity(body),
  // The GitHub prompt market (electron/prompt-market.js). A like is also kept in the library as "gh#<issue>".
  'prompt-market:list': refresh => promptMarket.list({ refresh: !!refresh }),
  'prompt-market:like': async (number, on) => {
    await promptMarket.like(Number(number), !!on);
    const key = `gh#${Number(number)}`;
    if (prompts.get().liked.includes(key) !== !!on) prompts.toggle('liked', key);
    return { library: prompts.get(), ...(await promptMarket.list()) };
  },
  'prompt-market:report': async number => { await promptMarket.report(Number(number)); return promptMarket.list(); },
  'prompt-market:publish': (title, text) => { audit('prompt-published', { repo: promptMarket.repo }); return promptMarket.publish(title, text); },
  'artifact:record': (id, type, ref, messageId) => {
    const entry = recordAction(store.thread(id).messages, type, ref, messageId);
    store.save();
    send('thread-changed', { threadId: id });
    return { slug: entry.slug, key: entry.key };
  },
  'thread:rename': (id, title) => { store.update(id, { provisional: false, title: String(title).trim().slice(0, 100) || 'Conversation' }); changed(); },
  'thread:delete': async id => {
    if (runner.runs.has(id)) throw new Error('Stop the reply first.');
    const thread = store.thread(id), open = run => run && !['applied', 'discarded'].includes(run.state);
    if (thread.task != null && open(planner.runs.get(thread.runId))) throw new Error('This engineer works for a planner run. Apply or discard the run first.');
    // A planner conversation takes its open runs with it: their engineers stop and their worktrees and branches go.
    for (const run of planner.list(id)) if (open(run)) await planner.discard(run.id);
    runner.endBackground(id); skillTrials.forgetThread(id); await compare.remove(thread).catch(() => {}); store.removeThread(id); drafts.remove(id); files.remove(id).catch(() => {}); changed();
  },
  'thread:rewind': async (id, messageId, options) => { const result = await runner.rewind(id, messageId, options); changed(); send('thread-changed', { threadId: id }); if (options?.code) send('git-changed', store.thread(id).workspaceId); return result; },
  'thread:fork': (id, messageId) => { const branch = store.fork(id, messageId); changed(); return branch.id; },
  // Side-by-side comparison (electron/compare.js): the copy opens in a split pane; Apply moves its changes.
  'compare:start': async (id, input) => { const result = await compare.start(id, input || {}); changed(); send('thread-changed', { threadId: id }); return result; },
  'compare:changes': id => compare.changes(id),
  'compare:apply': async id => { const result = await compare.apply(id); if (result.applied) send('git-changed', store.thread(id).workspaceId); changed(); return result; },
  'thread:settings': (id, next) => { runner.setThreadSettings(id, next); changed(); send('thread-changed', { threadId: id }); },
  'run:send': (id, message) => message?.skills?.length || message?.trialId
    ? runner.startWithSkills(id, message) : runner.start(id, message),
  'run:stop': id => runner.stop(id),
  'run:stop-task': (id, taskId) => runner.stopTask(id, taskId),
  // Each returns false when the request was already settled (answered in another window, ended, or expired).
  'run:approve': (approvalId, decision) => runner.answer(approvalId, decision),
  'run:answer': (questionId, answers) => runner.answer(questionId, answers),
  // The requests that wait for the user, for a window that opened or reloaded after they were sent.
  'decisions:pending': () => decisions.snapshot(),
  // Agents, routines, and their executions (electron/automation), for the Agents page.
  'automation:state': () => automationView(),
  'automation:save': (kind, id, input) => {
    const collection = automationKind(kind);
    const record = id ? automation.update(collection, String(id), input) : automation.create(collection, input);
    coordinator.tick();
    send('automation-changed', {}); // also starts or ends keepAwake
    return record;
  },
  'automation:remove': (kind, id) => {
    automation.remove(automationKind(kind), String(id));
    if (kind === 'routines') coordinator.forgetRoutine(String(id));
    coordinator.pump();
    send('automation-changed', {});
  },
  'automation:memory': agentId => automation.notes(String(agentId)),
  'automation:memory-save': (agentId, input) => { automation.saveNote(String(agentId), input); send('automation-changed', {}); },
  'automation:export': () => automation.export(),
  'automation:import': data => { const result = automation.import(data); send('automation-changed', {}); return result; },
  'automation:run': routineId => coordinator.runNow(String(routineId)),
  'automation:cancel': executionId => coordinator.cancel(String(executionId)),
  'automation:recover': (id, mode) => coordinator.recoverRun(String(id), mode),
  'automation:resume': executionId => coordinator.resume(String(executionId)),
  'models:list': id => runner.models(id, { shown: true }),
  'market:list': force => market.list(!!force),
  'models:hide-family': (id, hidden) => { const list = runner.hideFamily(id, hidden); changed(); return list; },
  // Message text hits, with their first matching message and excerpt. The renderer also matches titles locally.
  'threads:search': query => {
    return searchThreads(store.data.threads, query);
  },
  'models:refresh': async id => { const { preset } = runner.resolve(id); if (preset.cli) cliPath(preset.cli, true); const models = await runner.refreshModels(id); changed(); return models; },
  // Local models: search and download from Hugging Face, and the engine that runs them. Main looks the file up again
  // on Hugging Face, so the size and the SHA-256 never come from the renderer.
  'local:search': (query, sort, options = {}) => hf.search({ query: String(query || ''), sort: String(sort || 'trending'), author: String(options?.author || ''), limit: Number(options?.limit) || 30, base: devEnv('ORIN_HF_BASE') || undefined }),
  'local:files': repo => hf.files(String(repo), { base: devEnv('ORIN_HF_BASE') || undefined }),
  'local:download': async (repo, file) => {
    const entry = (await hf.files(String(repo), { base: devEnv('ORIN_HF_BASE') || undefined })).find(f => f.path === file);
    if (!entry) throw new Error('That file is not in the repository.');
    if (entry.fit === 'no') throw new Error('This model is too big for the memory of this Mac. Choose a smaller file.');
    return downloads.start(String(repo), entry);
  },
  'local:cancel': id => downloads.cancel(String(id)),
  'local:remove': async id => { if (engine.status().server?.model === id) await engine.stop(); library.remove(String(id)); downloads.jobs.delete(String(id)); changed(); },
  'local:install-engine': () => { engine.installEngine().catch(() => {}); },
  'local:cancel-install': () => engine.cancelInstall(),
  'local:unload': () => engine.stop(),
  'connection:save': input => {
    const preset = presets[input.preset];
    if (!preset || preset.kind === 'cli') throw new Error('Choose a provider.');
    const baseURL = String(input.baseURL || preset.baseURL || '').trim();
    if (preset.kind === 'openai') checkTransport(baseURL);
    const existing = store.data.connections.find(c => c.id === input.id);
    const id = existing?.id || crypto.randomUUID();
    // A saved key belongs to one server. When the address moves to another origin, the old key is not sent there:
    // it is deleted unless a new key comes with the change. The key is written first, so a Keychain error saves nothing.
    const origin = url => { try { return new URL(url).origin; } catch { return url; } };
    if (input.apiKey) { secrets.set(`key:${id}`, String(input.apiKey).trim()); audit('api-key-saved', { connection: id, origin: origin(baseURL) }); }
    else if (existing && origin(existing.baseURL || '') !== origin(preset.kind === 'openai' ? baseURL : '')) { secrets.set(`key:${id}`, null); audit('api-key-deleted', { connection: id, reason: 'address changed', origin: origin(baseURL) }); }
    // An optional monthly spend limit in USD; empty or 0 removes it.
    const limit = Number(input.monthlyLimit);
    if (input.monthlyLimit !== undefined && input.monthlyLimit !== '' && input.monthlyLimit !== null && !(Number.isFinite(limit) && limit >= 0 && limit <= 1e6)) throw new Error('Enter a monthly limit in dollars, or leave it empty.');
    const record = store.upsert('connections', { id, preset: input.preset, name: String(input.name || preset.name).trim().slice(0, 60), baseURL: preset.kind === 'openai' ? baseURL : '',
      ...(input.monthlyLimit === undefined ? {} : { monthlyLimit: limit > 0 ? Math.round(limit * 100) / 100 : undefined }) });
    changed(); return record.id;
  },
  'connection:remove': id => { audit('connection-removed', { connection: id }); store.remove('connections', id); secrets.set(`key:${id}`, null); delete store.data.modelCache[id]; if (store.data.spend) delete store.data.spend[id]; changed(); },
  // CLIs that the user adds: a known one by its id, or any command.
  'cli:known': () => agents.known().map(k => ({ ...k, installed: !!cliPath(agents.PREFIX + k.command, true) })),
  'cli:save': input => {
    const existing = store.data.clis.find(c => c.id === input?.id && !c.agent);
    const saved = agents.record(input || {}, existing?.id);
    store.upsert('clis', saved);
    agents.register(store.data.clis);
    cliPath(presets[saved.id].cli, true);
    // A family that the user removed from the menu earlier shows again.
    runner.hideFamily(saved.id, false);
    audit('cli-saved', { cli: saved.id, command: presets[saved.id].agent.command });
    changed(); return saved.id;
  },
  'cli:remove': id => {
    if (!store.data.clis.some(c => c.id === id)) throw new Error('Only a CLI that you added can be removed.');
    runner.hideFamily(id, false);
    store.remove('clis', id);
    delete store.data.modelCache[id];
    agents.register(store.data.clis);
    audit('cli-removed', { cli: id });
    changed();
  },
  'mcp:save': async input => {
    const existing = store.data.mcpServers.find(s => s.id === input.id) || {};
    const record = mcpRecord(input, existing);
    // Stored headers, environment values, and the OAuth sign-in belong to what the connector ran or called. An edit
    // that points it somewhere else keeps none of them; the user enters them again for the new destination.
    const moved = existing.id && revision(existing) !== revision(record);
    if (moved) { secrets.set(`mcp-oauth:${record.id}`, null); audit('connector-secrets-deleted', { connector: record.id, reason: 'destination changed' }); }
    const previous = moved ? {} : secrets.get(`mcp:${record.id}`) || {};
    // Blank values keep the stored secret, so editing never shows or needs the old value.
    const merge = (incoming = {}, stored = {}) => Object.fromEntries(Object.entries(incoming).filter(([k]) => k.trim()).map(([k, v]) => [k.trim(), v === '' ? stored[k.trim()] ?? '' : String(v)]));
    secrets.set(`mcp:${record.id}`, { env: merge(input.env, previous.env), headers: merge(input.headers, previous.headers) });
    store.upsert('mcpServers', record);
    audit('connector-saved', { connector: record.id, transport: record.transport, destination: record.transport === 'http' ? (() => { try { const u = new URL(record.url); return u.origin + u.pathname; } catch { return ''; } })() : record.command, headers: Object.keys(input.headers || {}).filter(k => k.trim()), env: Object.keys(input.env || {}).filter(k => k.trim()) });
    await mcp.disconnect(record.id);
    changed(); return record.id;
  },
  'mcp:remove': async id => { audit('connector-removed', { connector: id }); await mcp.disconnect(id); store.remove('mcpServers', id); secrets.set(`mcp:${id}`, null); secrets.set(`mcp-oauth:${id}`, null); changed(); },
  // The CLI's own browser sign-in, from the Sign in button on a signed-out reply. The CLI opens the browser.
  'cli:sign-in': async connectionId => {
    const cli = accountCli(connectionId);
    await cliLogin(cli, { signal: AbortSignal.timeout(10 * 60 * 1000) });
    limits.forget(cli);
  },
  'cli:sign-out': async connectionId => {
    const cli = accountCli(connectionId);
    await cliLogout(cli);
    limits.forget(cli);
  },
  'cli:account': async connectionId => {
    const cli = accountCli(connectionId);
    return { signedIn: await signedIn(cli), canSignIn: !!LOGIN[cli], canSignOut: !!LOGOUT[cli] };
  },
  // Connect turns the connector on and connects; OAuth connectors open the provider's consent page.
  'mcp:connect': async id => {
    const server = store.data.mcpServers.find(s => s.id === id);
    if (!server) throw new Error('Connector not found.');
    store.upsert('mcpServers', { id, enabled: true });
    await (server.oauth ? mcp.authorize(id) : mcp.reconnect(id));
    changed();
  },
  // Disconnect turns it off; for OAuth it also deletes the saved tokens, so the next Connect asks again.
  'mcp:disconnect': async id => {
    const server = store.data.mcpServers.find(s => s.id === id);
    if (!server) throw new Error('Connector not found.');
    store.upsert('mcpServers', { id, enabled: false });
    await mcp.disconnect(id);
    if (server.oauth) secrets.set(`mcp-oauth:${id}`, null);
    changed();
  },
  'prefs:set': patch => {
    const allowed = ['theme', 'systemPrompt']; for (const k of allowed) if (k in patch) store.data.preferences[k] = String(patch[k]).slice(0, 20000);
    if ('suggestReplies' in patch) store.data.preferences.suggestReplies = !!patch.suggestReplies;
    if ('keepAwake' in patch) { store.data.preferences.keepAwake = !!patch.keepAwake; keepAwake(); }
    if ('screen' in patch) { store.data.preferences.screen = !!patch.screen; audit('screen-control', { on: !!patch.screen }); if (!patch.screen) endLive('Screen control is off.'); }
    if ('notify' in patch) store.data.preferences.notify = !!patch.notify;
    if ('quietHours' in patch) {
      store.data.preferences.quietHours = parseQuietHours(patch.quietHours, store.data.preferences.quietHours);
      requestNotices?.checkQuiet();
    }
    if ('autoConnect' in patch) { store.data.preferences.autoConnect = !!patch.autoConnect; if (patch.autoConnect) backgroundChecks.runAll(); }
    if ('overseer' in patch) {
      const o = { ...(store.data.preferences.overseer || {}), ...patch.overseer };
      store.data.preferences.overseer = { allowUnknownUsage: o.allowUnknownUsage === true, ...Object.fromEntries(['exclude', 'include'].map(k => [k, (Array.isArray(o[k]) ? o[k] : []).map(String).slice(0, 500)])) };
    }
    if ('voice' in patch) {
      const voice = { ...(store.data.preferences.voice || {}), ...patch.voice };
      store.data.preferences.voice = { language: /^[a-z]{2,3}$/.test(voice.language || '') ? voice.language : 'en' };
    }
    if ('shortcut' in patch) { store.data.preferences.shortcut = String(patch.shortcut || '').slice(0, 60); registerShortcut(); }
    // A login item for the development Electron binary would start Electron, not Orchestaff.
    if ('openAtLogin' in patch && app.isPackaged) app.setLoginItemSettings({ openAtLogin: !!patch.openAtLogin });
    store.save(); if ('theme' in patch) nativeTheme.themeSource = ['light', 'dark'].includes(patch.theme) ? patch.theme : 'system'; changed(); },
  'clis:rescan': async () => {
    for (const p of Object.values(presets)) if (p.cli) cliPath(p.cli, true);
    await Promise.allSettled(runner.connections().filter(c => c.kind === 'cli' && c.ready).map(c => runner.refreshModels(c.id)));
    changed();
  },
  'cli:status': name => cliUpdates.status(name),
  'cli:update': async name => {
    const result = await cliUpdates.update(name);
    cliPath(name, true);
    let modelError = null;
    try { await runner.refreshModels(result.connectionId); } catch (error) { modelError = error.message; }
    changed();
    return { ...result, modelError };
  },
  // Skills: the library (Orchestaff's own copies, with a scope per skill) and the skill folders found on disk.
  skills: id => skillView(id),
  'skills:list': id => skillView(id),
  'skill-community:list': refresh => communityView(refresh === true),
  'skill-community:prepare': input => skillCommunity.prepare(input),
  'skill-community:publish': id => skillCommunity.publish(id),
  'skill-community:react': async (number, action) => {
    await skillCommunity.reaction(number, action);
    return communityView(true);
  },
  'skill-community:upstream': () => skillCommunity.upstream(),
  'skill-community:upstream-review': (name, commit) => skillCommunity.stageUpstream(skillInstaller, name, commit),
  'skill-community:review': (number, url) => skillCommunity.stage(skillInstaller, number, url),
  'skills:collections': () => {
    const records = skillLibrary.list();
    const listings = skillCatalog.view(records).items;
    return { collections: collectionView(skillLibrary.data.collections, records, listings), variants: skillLibrary.data.variants,
      library: records.map(({ id, name, policy, description, source }) => ({ id, name, description, models: policy.models, compatibility: source?.compatibility })),
      listings: listings.map(({ id, title, installed }) => ({ id, title, installed })), share: skillLibrary.data.share };
  },
  'skills:collection-save': change => changeCopies(() => {
    const known = { skillId: new Set(skillLibrary.byId().keys()), catalogId: new Set(skillCatalog.items().map(item => item.id)) };
    skillLibrary.replaceGroups('collections', saveCollection(skillLibrary.data.collections, change, known));
  }),
  'skills:collection-delete': id => changeCopies(() => {
    skillLibrary.replaceGroups('collections', skillLibrary.data.collections.filter(collection => collection.id !== id));
  }),
  'skills:collection-review': (id, version) => skillCatalog.stage(skillInstaller, id, version, { newOnly: true }),
  'skills:variants-save': change => changeCopies(() => {
    skillLibrary.replaceGroups('variants', saveVariants(skillLibrary.data.variants, change, skillLibrary.byId()));
  }),
  'skills:variants-remove': id => changeCopies(() => {
    skillLibrary.replaceGroups('variants', skillLibrary.data.variants.filter(group => group.id !== id));
  }),
  'skills:discover': async () => {
    if (skillMarket.stale()) skillMarket.refresh().finally(skillsChanged);
    return {
      ...skillCatalog.view(Object.values(skillLibrary.data.skills)),
      market: skillMarket.status(),
      share: skillLibrary.data.share
    };
  },
  'skills:market-refresh': async () => {
    await skillMarket.refresh({ force: true });
    skillsChanged();
    return skillMarket.status();
  },
  'skills:market-search': async query => {
    const records = Object.values(skillLibrary.data.skills);
    return skillCatalog.decorate(await skillMarket.search(String(query)), records);
  },
  'skills:market-detail': async id => {
    const records = Object.values(skillLibrary.data.skills);
    const result = await skillMarket.detail(String(id));
    return { ...result, listing: skillCatalog.decorate([result.listing], records)[0] };
  },
  'skills:diagnostics': async (id, connectionId, model, threadId) => {
    const workspace = skillWorkspace(id, threadId);
    const { connection } = runner.resolve(connectionId);
    const target = runner.skillTarget(connection.id, typeof model === 'string' ? model : '');
    const selectedModel = target.model;
    return skillDelivery.diagnostics(workspace, target, {
      window: selectedModel ? runner.catalog?.find(selectedModel)?.context || contextWindow(selectedModel) : 0,
      automatic: skillLibrary.catalogEnabled(connection)
    });
  },
  'skills:source-choice': (id, name, key, threadId) => changeCopies(async () => {
    const workspace = skillWorkspace(id, threadId);
    const collision = (await skillDelivery.collisions(workspace)).find(item => item.name === name);
    if (!collision || (key !== null && !collision.copies.some(copy => copy.key === key))) throw new Error('The copies changed. Open diagnostics again.');
    skillLibrary.setSourceChoice(workspace.id, name, key);
  }, { sync: false }),
  'skills:feed-add': async url => { await skillCatalog.add(url); skillsChanged(); },
  'skills:feed-remove': async url => { await skillCatalog.remove(url); skillsChanged(); },
  'skills:feed-refresh': async url => {
    const result = await skillCatalog.refresh(url);
    skillsChanged();
    return result;
  },
  'skills:bookmark': (id, on) => skillCatalog.bookmark(id, on === true),
  'skills:catalog-review': (id, version) => skillCatalog.stage(skillInstaller, id, version),
  'skills:trial-queue': (stage, name, workspaceId, threadId) => {
    const workspace = store.workspace(workspaceId);
    skillTrials.review(stage, name);
    const existing = threadId && store.thread(threadId);
    const thread = existing?.workspaceId === workspace.id && !existing.planner
      ? existing : handlers['thread:new'](workspace.id);
    return { ...skillTrials.queue(stage, thread, name), threadId: thread.id };
  },
  'skills:trial-status': (id, threadId) => {
    const thread = store.thread(threadId);
    const entry = skillTrials.get(id, threadId);
    if (!entry) return 'expired';
    if (entry.state !== 'queued') return entry.state;
    try { return skillTrials.status(id, thread, runner.skillTarget(thread.connectionId, thread.model)); }
    catch { return 'unavailable'; }
  },
  'skills:trial-dismiss': (id, threadId) => skillTrials.dismiss(id, threadId),
  'skills:trial-keep': (id, threadId, all) => changeCopies(() => skillTrials.keep(id, store.thread(threadId), all)),
  'skills:recent': workspaceId => {
    const workspace = store.workspace(workspaceId);
    const names = new Map();
    for (const skill of Object.values(skillLibrary.data.skills)) {
      const last = skill.usage?.byWorkspace?.[workspace.id]?.last;
      if (last) names.set('library:' + skill.id, last);
    }
    for (const group of skillLibrary.data.variants) {
      const last = group.members.map(id => names.get('library:' + id) || '').sort().at(-1);
      if (last) names.set('variant:' + group.id, last);
    }
    return Object.fromEntries(names);
  },
  'skills:targets': () => runner.connections().map(c => {
    const models = new Map(runner.models(c.id).filter(m => m.id).map(m => [m.id, m.label || m.id]));
    for (const thread of store.data.threads) {
      if (thread.connectionId === c.id && thread.model && !models.has(thread.model)) models.set(thread.model, thread.model);
    }
    return { id: c.id, name: c.name, models: Array.from(models, ([id, label]) => ({ id, label })) };
  }),
  'skills:create': (id, name, description) => { skillLibrary.create(name, description, store.workspace(id).id); skillsChanged(); },
  'skills:catalog': (id, enabled) => {
    const connection = runner.connections().find(c => c.id === id && c.kind !== 'cli');
    if (!connection) throw new Error('Unknown model connection.');
    skillLibrary.setCatalog(connection, enabled);
    skillsChanged();
  },
  'skills:prune': (id, names) => changeCopies(() => skillLibrary.prune(store.workspace(id).id, Array.isArray(names) ? names : [])),
  'skills:draft': async (threadId, messageId) => ({ text: await runner.draftSkill(threadId, messageId), share: skillLibrary.data.share }),
  'skills:portable': name => portable(skillLibrary, String(name)),
  'skills:review-draft': (text, original, originalId) => skillInstaller.stage(original ? { kind: 'portable', original: String(original), originalId } : { kind: 'conversation' }, null, text),
  'skills:adapt': async (workspaceId, name) => {
    skillLibrary.record(String(name));
    const { id } = handlers['thread:new'](workspaceId);
    try {
      drafts.set(id, await adaptation(skillLibrary, files, id, String(name)));
      return id;
    } catch (error) { store.removeThread(id); await files.remove(id).catch(() => {}); changed(); throw error; }
  },
  'skills:stage': async (kind, url) => {
    if (kind === 'github') return skillInstaller.stage(githubSource(url));
    if (!['folder', 'zip', 'marketplace'].includes(kind)) throw new Error('Unknown skill source.');
    const folder = kind === 'folder';
    const picked = (folder && devEnv('ORIN_SKILL_FOLDER')) || (await dialog.showOpenDialog(activeWindow(), {
      title: folder ? 'Choose a skill folder' : kind === 'zip' ? 'Choose a ZIP or .skill file' : 'Choose a marketplace JSON file',
      buttonLabel: 'Review', properties: [folder ? 'openDirectory' : 'openFile'],
      ...(!folder ? { filters: [{ name: 'Skill source', extensions: kind === 'zip' ? ['zip', 'skill'] : ['json'] }] } : {})
    })).filePaths?.[0];
    if (!picked) return null;
    const real = fs.realpathSync(picked);
    return skillInstaller.stage({ kind, path: real });
  },
  'skills:choose': (id, index) => skillInstaller.choose(id, index),
  'skills:stage-file': (id, index) => skillInstaller.previewFile(id, index),
  'skills:discard': id => skillInstaller.discard(id),
  'skills:install': (id, ws, options) => changeCopies(async () => {
    const workspace = store.workspace(ws);
    await skillCommunity.verifyReview(skillInstaller.stages.get(id)?.source);
    return skillInstaller.install(id, workspace.id, options);
  }),
  'skills:check-updates': async name => {
    const sha = await skillInstaller.check(String(name), true);
    skillsChanged();
    return sha;
  },
  'skills:update': name => skillInstaller.update(String(name)),
  'skills:rollback': name => changeCopies(() => skillInstaller.rollback(String(name))),
  'skills:external': async (id, folder, on) => {
    const workspace = store.workspace(id);
    const skill = (await skillDelivery.inventory(workspace)).find(f => !f.managed && f.path === folder);
    if (!skill) throw new Error('This skill is no longer available.');
    skillLibrary.toggleExternal(skill, workspace, !!on);
    skillsChanged();
  },
  'skills:remove-external': async (id, folder) => {
    const workspace = store.workspace(id);
    const skill = (await skillDelivery.inventory(workspace)).find(f => !f.managed && f.path === folder);
    if (!skill) throw new Error('This skill folder changed. Refresh the list.');
    await skillLibrary.removeExternal(skill, workspace);
    skillsChanged();
  },
  'skills:import': async (id, folder) => {
    const found = await skillDelivery.inventory(store.workspace(id));
    const skill = found.find(s => !s.managed && s.path === folder);
    if (!skill) throw new Error('This source is no longer available.');
    const review = await skillInstaller.stage({ kind: 'folder', path: fs.realpathSync(skill.path) });
    return { ...review, independent: true };
  },
  'skills:bulk': (id, items, action, value) => changeCopies(() => skillLibrary.bulk(items, action, store.workspace(id).id, value)),
  'skills:share': on => changeCopies(() => {
    if (!skillLibrary.placementHome) throw new Error('Personal copies require the installed app.');
    skillLibrary.data.share = !!on;
    skillLibrary.write();
  }),
  'skills:scope': (name, scope) => changeCopies(() => skillLibrary.setScope(String(name), { all: !!scope?.all, workspaces: (scope?.workspaces || []).filter(id => store.data.workspaces.some(w => w.id === id)), off: (scope?.off || []).filter(id => store.data.workspaces.some(w => w.id === id)) })),
  'skills:policy': (name, id, { enabled, activation, models, scope }) => changeCopies(() => {
    const record = skillLibrary.record(String(name));
    if (id !== record.id) throw new Error('The installation changed. Reopen skill settings.');
    if (scope) {
      if (typeof scope.all !== 'boolean' || !Array.isArray(scope.workspaces) || !Array.isArray(scope.off)) throw new Error('Invalid workspace scope.');
      for (const ws of [...scope.workspaces, ...scope.off]) store.workspace(ws);
    }
    return skillLibrary.configure(record.name, { ...record.policy, id, scope,
      enabled: enabled === undefined ? record.policy.enabled : enabled,
      activation: activation === undefined ? record.policy.activation : activation,
      models: models === undefined ? record.policy.models : models });
  }),
  'skills:toggle': (id, name, on) => changeCopies(() => skillLibrary.toggle(String(name), store.workspace(id).id, !!on)),
  'skills:remove': (name, id, includeAdopted) => changeCopies(() => skillLibrary.remove(String(name), { id, includeAdopted: !!id && includeAdopted === true })),
  'skills:reveal': name => reveal(skillLibrary.folder(String(name))),
  // The / menu lists file commands and skills; the @ menu searches the workspace files.
  'commands:list': async (id, connectionId, model, threadId) => {
    if (!id) return commands.list(null);
    const workspace = skillWorkspace(id, threadId);
    const target = connectionId ? runner.skillTarget(connectionId, model) : undefined;
    return commands.list(workspace.path, await skillDelivery.commandOptions(workspace, target));
  },
  'files:search': (id, query) => commands.searchFiles(store.workspace(id).path, String(query || '').slice(0, 200)),
  'git:status': id => git.status(store.workspace(id).path),
  'git:diff': (id, file, options) => git.diff(store.workspace(id).path, file, options || {}),
  'git:stage': async (id, file, unstage) => { await git.stage(store.workspace(id).path, file, unstage); send('git-changed', id); },
  'git:commit': async (id, message) => {
    const fullHash = !!extensions?.advancedSchedule();
    const out = await git.commit(store.workspace(id).path, message, { fullHash });
    send('git-changed', id);
    const sha = fullHash && /^\[[^\n]*? ([a-f0-9]{40}|[a-f0-9]{64})\]/.exec(out)?.[1];
    if (sha) coordinator.onEvent(id, { event: 'commit' }, sha);
    return out;
  },
  // Ship: one turn of the current model writes the handoff. A handoff that is still the last reply is used again.
  'ship:start': async id => {
    const thread = shippable(id);
    let reply = thread.messages.at(-1);
    if (!reply.ship) {
      runner.start(id, { text: '/ship' }, { ship: true });
      reply = await runner.done(id);
      if (!reply || reply.stopped) return null;
    }
    const error = reply.error ? `The model did not write the handoff: ${reply.error} You can write the open parts yourself.` : '';
    return { ...parseReply(reply.error ? '' : reply.parts.filter(p => p.type === 'text').map(p => p.text).join('\n\n')), error, ...await shipView(id) };
  },
  'ship:run': async (id, { paths = [], message = '', push = false, handoff = '' } = {}) => {
    const thread = shippable(id), workspace = store.workspace(thread.workspaceId), code = workspace.kind === 'code';
    handoff = String(handoff).trim();
    if (!handoff) throw new Error('Write the handoff first.');
    if (handoff.length > MAX_TEXT - 10000) throw new Error('The handoff is too long. Shorten it first.');
    if (!Array.isArray(paths) || paths.some(p => typeof p !== 'string')) throw new Error('Choose the files again.');
    if (shippingNow.has(workspace.id)) throw new Error('Another conversation of this workspace is shipping now.');
    shippingNow.add(workspace.id);
    try {
      if (code && (paths.length || push)) {
        const done = await shipping.publish(workspace.path, { paths, message, push: push === true });
        send('git-changed', workspace.id);
        if (done.commit) coordinator.onEvent(workspace.id, { event: 'commit' }, done.commit);
        if (done.error) return { ...done, ...await shipView(id) };
      }
      const text = [handoff, code ? await shipping.repository(workspace.path) : ''].filter(Boolean).join('\n\n');
      const next = handlers['thread:new'](workspace.id, { connectionId: thread.connectionId, model: thread.model, effort: thread.effort, mode: thread.mode });
      store.update(next.id, { title: shipping.nextTitle(thread.title) });
      drafts.set(next.id, { text });
      drafts.flush();
      store.update(id, { shipped: { to: next.id, at: Date.now() } });
      changed(); send('thread-changed', { threadId: id });
      return { threadId: next.id, handoff: text };
    } finally { shippingNow.delete(workspace.id); }
  },
  'ship:check': async id => { const { facts } = await shipView(id); return { checks: shipChecks(facts), attachments: facts.attachments }; },
  // A workspace with its own /ship command or rule keeps it: the typed command goes to the model.
  'ship:own': async id => { const { path: cwd } = store.workspace(id); return (await commands.list(cwd)).some(c => c.name === 'ship') || shipping.ownRule(cwd); },
  'ship:dismiss': id => { store.thread(id).shipDismissed = true; store.save(); send('thread-changed', { threadId: id }); },
  'git:branches': id => git.branches(store.workspace(id).path),
  'git:checkout': async (id, branch, create) => { await git.checkout(store.workspace(id).path, branch, !!create); send('git-changed', id); },
  'git:push': async id => { await git.push(store.workspace(id).path); send('git-changed', id); },
  'git:pull': async id => { await git.pull(store.workspace(id).path); send('git-changed', id); },
  'github:current': id => github.current(store.workspace(id).path),
  'github:list': id => github.list(store.workspace(id).path),
  'github:default-branch': id => github.defaultBranch(store.workspace(id).path),
  'github:create': async (id, options) => {
    const url = await github.create(store.workspace(id).path, options || {});
    send('git-changed', id);
    if (/^https:\/\/github\.com\/[^/]+\/[^/]+\/pull\/\d+$/i.test(url)) coordinator.onEvent(id, { event: 'pullRequest' }, url.toLowerCase());
    return url;
  },
  'github:checkout': async (id, number) => { await github.checkout(store.workspace(id).path, number); send('git-changed', id); },
  'github:open': url => { if (!/^https:\/\/github\.com\//.test(url)) throw new Error('Not a GitHub link.'); return shell.openExternal(url); },
  'git:remote': async id => { const { remote } = await git.status(store.workspace(id).path); if (!remote) throw new Error('No GitHub origin remote found.'); return shell.openExternal(remote); },
  // Files in conversations. A path is checked against the thread's folder and its workspace before any action.
  'files:pick': async threadId => {
    const picked = await dialog.showOpenDialog(activeWindow(), { properties: ['openFile', 'multiSelections'] });
    return picked.canceled ? [] : files.attach(store.thread(threadId).id, picked.filePaths);
  },
  // Only paths the preload granted for a real dropped or pasted file (see orin-file-grant). Each grant is used once.
  'files:attach': (threadId, paths) => files.attach(store.thread(threadId).id, (Array.isArray(paths) ? paths : []).filter(p => typeof p === 'string' && useGrant(p))),
  'files:attach-data': (threadId, file) => files.attachData(store.thread(threadId).id, file || {}),
  'files:snippet': (threadId, name, text) => files.write(store.thread(threadId).id, name, String(text ?? ''), { raw: true }),
  'files:info': async (threadId, list) => {
    const thread = store.thread(threadId), root = store.workspace(thread.workspaceId).path;
    return Promise.all((Array.isArray(list) ? list : []).slice(0, 50).map(file => files.resolve(thread.id, root, file).then(full => files.part(full), () => null)));
  },
  'files:preview': async (threadId, file) => {
    const full = await threadFile(threadId, file);
    activeWindow()?.previewFile(full, path.basename(full));
  },
  'files:thumb': async (threadId, file) => {
    // A tile can ask after its conversation or file is gone (deleted while thumbnails load); it then shows its icon.
    if (!store.data.threads.some(t => t.id === threadId)) return null;
    const png = await files.thumb(threadId, await threadFile(threadId, file)).catch(error => { if (error.code === 'ENOENT') return null; throw error; });
    return png ? `data:image/png;base64,${png.toString('base64')}` : null;
  },
  'files:reference': async (threadId, file) => {
    if (typeof file !== 'string' || !file || file.length > 8192 || /[:?#\\\x00-\x1f]/.test(file) ||
        file.startsWith('//') || file.split('/').includes('..')) throw new Error('Invalid workspace path.');
    const full = await threadFile(threadId, file);
    return { path: full, name: path.basename(full), size: (await fs.promises.stat(full)).size };
  },
  'files:view': async (threadId, file) => { const view = await files.view(store.thread(threadId).id, await threadFile(threadId, file)); return view.kind === 'pdf' ? { ...view, data: undefined, url: serveFile(view.path) } : view; },
  'files:open': async (threadId, file) => {
    const full = await threadFile(threadId, file);
    if (runs(full)) return shell.showItemInFolder(full);
    const error = await shell.openPath(full); if (error) throw new Error(error);
  },
  'files:reveal': async (threadId, file) => reveal(await threadFile(threadId, file), { file: true }),
  'files:save-copy': async (threadId, file) => {
    const full = await threadFile(threadId, file);
    const target = await dialog.showSaveDialog(activeWindow(), { defaultPath: path.join(app.getPath('downloads'), path.basename(full)) });
    if (target.canceled || !target.filePath) return null;
    fs.copyFileSync(full, target.filePath);
    return target.filePath;
  },
  // Text files copy as text, images as images, and other files as a file that Finder and other apps can paste.
  'files:copy': async (threadId, file) => {
    const full = await threadFile(threadId, file);
    if (/^image\/(png|jpeg|gif|webp)$/.test(mediaType(full))) return clipboard.writeImage(nativeImage.createFromPath(full));
    if (fs.statSync(full).size < 2 * 1024 * 1024) {
      const bytes = fs.readFileSync(full);
      if (!bytes.includes(0) && isUtf8(bytes)) return clipboard.writeText(bytes.toString('utf8'));
    }
    const xml = s => s.replace(/[&<>]/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;' })[c]);
    clipboard.clear();
    clipboard.writeBuffer('NSFilenamesPboardType', Buffer.from(`<?xml version="1.0" encoding="UTF-8"?><!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd"><plist version="1.0"><array><string>${xml(full)}</string></array></plist>`));
  },
  // Saves text the renderer has (a code snippet or a whole reply) as a file. format: text, html, docx, rtf, odt, or pdf.
  'files:export': async ({ name, text = '', html = '', raw = false }) => {
    const target = await dialog.showSaveDialog(activeWindow(), { defaultPath: path.join(app.getPath('downloads'), safeName(name)) });
    if (target.canceled || !target.filePath) return null;
    await files.render(target.filePath, !raw && /\.(docx|rtf|odt|pdf|html?)$/i.test(target.filePath) && html ? html : text, { raw });
    return target.filePath;
  },
  // The renderer has no clipboard permission (see the permission check handler), so text copies go through main.
  'clipboard:write': text => { clipboard.writeText(String(text ?? '')); },
  'snippet:run': (html, title) => { runHtml(html, title); },
  'files:run': async (threadId, file) => { const full = await threadFile(threadId, file); if (!/\.html?$/i.test(full)) throw new Error('Only HTML files can run.'); runHtml(fs.readFileSync(full, 'utf8'), path.basename(full)); },
  // macOS asks once for the microphone. Returns false when the user said no.
  // The helper asks macOS for speech permission itself; the microphone permission belongs to Orchestaff.
  'voice:start': async () => {
    await askMicrophone();
    await speech.start(localeFor(store.data.preferences.voice?.language || 'en', app.getSystemLocale()));
  },
  // The two macOS permissions of Screen control. allow shows the macOS prompts.
  'screen:status': () => screenControl.status(),
  'screen:allow': () => screenControl.allow(),
  'voice:stop': () => speech.stop(),
  'voice:cancel': () => speech.cancel(),
  // Plan limits of the conversation's CLI subscription, or null for API and local models.
  'overseer:candidates': () => runner.overseerCandidates({ all: true }).map(({ id, on, label, tier, route }) => ({ id, on, label, tier, route })),
  // The @ menu: the agents and models of this workspace. The instructions of an agent stay in main.
  'mentions:targets': workspaceId => runner.targets(workspaceId).map(({ ref, kind, name, label, connectionId, mode }) => ({ ref, kind, name, label, connectionId, readOnly: mode === 'read' })),
  // Only the current month: the older days are for the official edition, through the extension host.
  'usage:month': () => usageLog.month(store.data),
  'limits:get': (connectionId, force) => { const cli = cliOf(connectionId); return cli ? limits.get(cli, { force: !!force }) : null; },
  // The user confirmed it in the renderer. A used reset does not come back.
  'limits:reset': async connectionId => {
    const cli = accountCli(connectionId), outcome = await limits.redeem(cli);
    audit('plan-reset', { cli, outcome });
    return outcome;
  },
  'update:check': () => checkUpdate(),
  'update:open': () => { if (update?.url && /^https:\/\/github\.com\//.test(update.url)) return shell.openExternal(update.url); },
  'open:external': url => {
    if (typeof url !== 'string' || url.length > 8192 || !/^https?:\/\//i.test(url)) throw new Error('Unsupported web link.');
    const link = new URL(url);
    if (link.username || link.password) throw new Error('Unsupported web link.');
    return shell.openExternal(link.href);
  },
  'window:new': () => { createWindow(); },
  'window:fullscreen': on => { const win = BrowserWindow.getFocusedWindow(); if (win && win.isFullScreen() !== !!on) win.setFullScreen(!!on); }
};

// The file viewer's PDFs load from orin-file://<token>/<name>.pdf, so Chromium's PDF toolbar shows the file name (a blob URL
// shows its id). A token names one file the user opened in the viewer and is unguessable. It ends 10 minutes after its last
// use, and when the path no longer names the same file (deleted or replaced).
protocol.registerSchemesAsPrivileged([{ scheme: visualScheme, privileges: { standard: true, secure: true } }, { scheme: 'orin-file', privileges: { standard: true, secure: true, supportFetchAPI: true, stream: true } }]);
const served = new Map(); // token -> { file, at }
function serveFile(file) {
  const now = Date.now();
  for (const [token, entry] of served) if (now - entry.at > 10 * 60 * 1000) served.delete(token);
  const token = crypto.randomBytes(16).toString('hex');
  served.set(token, { file, at: now, ino: fs.statSync(file).ino });
  return `orin-file://${token}/${encodeURIComponent(path.basename(file))}`;
}

app.whenReady().then(() => {
  visuals = installVisuals(session.defaultSession, path.join(app.getPath('userData'), 'VisualLibraries'));
  protocol.handle('orin-file', request => {
    const token = new URL(request.url).hostname, entry = served.get(token);
    let stat = null;
    try { stat = entry && fs.statSync(entry.file); } catch {}
    if (!entry || !stat || stat.ino !== entry.ino || Date.now() - entry.at > 10 * 60 * 1000) { served.delete(token); return new Response('Not found', { status: 404 }); }
    entry.at = Date.now();
    return new Response(fs.readFileSync(entry.file), { headers: { 'Content-Type': mediaType(entry.file), 'Cache-Control': 'no-store' } });
  });
  sweepTemp(app.getPath('temp'));
  store = new Store(dataFile());
  agents.register(store.data.clis);
  secrets = new Secrets(path.join(app.getPath('userData'), 'orin-secrets.json'), safeStorage);
  mcp = new Mcp({ store, secrets, openExternal: url => shell.openExternal(url), onChange: changed });
  files = new Files(path.join(app.getPath('userData'), 'Files'), { printPdf, thumbnail });
  drafts = new Drafts(path.join(app.getPath('userData'), 'orin-drafts.json'), { inbox: id => files.dir(id, 'in') });
  // Only at startup, before any window or runner can own a new pane.
  store.pruneProvisional(id => {
    if (drafts.warning || drafts.data[id]) return true;
    try { fs.statSync(files.dir(id, '')); return true; } catch (error) { return error.code !== 'ENOENT'; }
  });
  drafts.prune(store.data.threads.map(t => t.id));
  prompts = new Prompts(path.join(app.getPath('userData'), 'orin-prompts.json'));
  promptMarket = new PromptMarket({ run: (args, options) => github.gh(os.homedir(), args, options), base: () => devEnv('ORIN_PROMPT_MARKET_BASE') || 'https://api.github.com' });
  speech = new Speech({ helper: devEnv('ORIN_SPEECH_HELPER') || (app.isPackaged ? path.join(process.resourcesPath, 'orin-speech') : path.join(__dirname, '../dist/native/orin-speech')), onEvent: event => send('voice', event) });
  // Earlier versions kept Whisper models in Models/onnx-community for voice input; Apple speech recognition needs none.
  // Only that folder goes: local models live next to it in Models/<owner>__<repo>.
  fs.rm(path.join(app.getPath('userData'), 'Models', 'onnx-community'), { recursive: true, force: true }, () => {});
  // Pages get no device permissions: the speech helper records the microphone, not the renderer.
  session.defaultSession.setPermissionRequestHandler((_wc, _permission, callback) => callback(false));
  session.defaultSession.setPermissionCheckHandler(() => false);
  // Smoke runs give fixed readings instead of the user's real accounts.
  const fixture = devEnv('ORIN_LIMITS_FIXTURE') ? JSON.parse(process.env.ORIN_LIMITS_FIXTURE) : null;
  limits = new Limits({ cliPath, file: path.join(app.getPath('userData'), 'orin-usage.json'), ...(fixture ? { sources: Object.fromEntries(Object.entries(fixture).map(([cli, reading]) => [cli, async () => reading])) } : {}), onChange: (cli, reading) => send('limits', { cli, ...reading }) });
  library = new hf.Library({ root: path.join(app.getPath('userData'), 'Models') });
  engine = new Engine({ dir: path.join(app.getPath('userData'), 'engine'), library, which: name => toolPath(name, cliSearchPath()), onChange: status => send('local', { engine: status }) });
  // Progress only updates the download list; a finished or failed download also refreshes the models and connections.
  const lastStates = new Map();
  downloads = new hf.Downloads({ library, base: () => devEnv('ORIN_HF_BASE'), onChange: jobs => {
    send('local', { downloads: jobs });
    if (jobs.some(j => lastStates.get(j.id) !== j.state) || lastStates.size !== jobs.length) { lastStates.clear(); for (const j of jobs) lastStates.set(j.id, j.state); changed(); }
  } });
  // Skills: staging folders of an install that did not finish are left over from a crash.
  const skillsDir = path.join(app.getPath('userData'), 'Skills');
  fs.rmSync(path.join(skillsDir, 'staging'), { recursive: true, force: true });
  skillLibrary = new SkillLibrary({ dir: skillsDir, placementHome: app.isPackaged && !process.env.ORIN_USER_DATA ? os.homedir() : null, file: path.join(app.getPath('userData'), 'orin-skills.json'),
    // Tests and smoke runs delete instead, so a throwaway library does not fill the user's Trash.
    trash: devEnv('ORIN_SKILLS_NO_TRASH') ? folder => fs.promises.rm(folder, { recursive: true, force: true }) : folder => shell.trashItem(folder) });
  skillCommunity = new SkillCommunity({
    file: path.join(app.getPath('userData'), 'orin-skill-community.json'),
    run: (args, options) => github.gh(os.homedir(), args, options),
    base: () => devEnv('ORIN_SKILL_COMMUNITY_BASE') || 'https://api.github.com'
  });
  skillMarket = new SkillMarket({
    file: path.join(app.getPath('userData'), 'orin-skill-market.json'),
    gh: args => github.gh(os.homedir(), args, { timeout: 15000 }),
    fixture: devEnv('ORIN_SKILL_MARKET_FIXTURE')
  });
  skillCatalog = new SkillCatalog(path.join(app.getPath('userData'), 'orin-skill-catalog.json'), undefined, skillMarket);
  skillInstaller = new SkillInstaller(skillLibrary, { gh: args => github.gh(os.homedir(), args, { timeout: 15000 }) });
  skillTrials = new SkillTrials(skillInstaller);
  // Skills stay current while Orchestaff is open. Every 5 minutes, and when a window gets focus (at most once a minute):
  // GitHub skills are checked for updates (each one at most every 30 minutes) and the official listings are read again
  // when they are older than an hour. The Skills views reload only when something changed. An update is only marked
  // as available: installing it still needs the review.
  let skillTick = null, lastSkillTick = 0;
  const checkSkills = () => {
    if (skillTick) return skillTick;
    lastSkillTick = Date.now();
    skillTick = (async () => {
      let changed = await skillInstaller.checkAll().catch(() => false);
      if (!process.env.ORIN_USER_DATA && skillMarket.stale()) changed = (await skillMarket.refresh().catch(() => ({ updated: 0 }))).updated > 0 || changed;
      if (changed) skillsChanged();
    })().finally(() => { skillTick = null; });
    return skillTick;
  };
  const autoCheckSkills = backgroundChecks.add(checkSkills, { every: 5 * 60 * 1000 });
  app.on('browser-window-focus', () => { if (Date.now() - lastSkillTick > 60 * 1000) autoCheckSkills(); });
  // Edits to the skill files on disk (in Orchestaff's library folder) reload the Skills views at once.
  let skillWatchTimer = null;
  try {
    fs.mkdirSync(skillLibrary.root, { recursive: true });
    fs.watch(skillLibrary.root, { recursive: true }, () => {
      clearTimeout(skillWatchTimer);
      skillWatchTimer = setTimeout(skillsChanged, 400);
    }).on('error', () => {});
  } catch { /* No watcher: the views still reload after each change made in Orchestaff. */ }
  skillDelivery = new SkillDelivery({ dir: skillsDir, library: skillLibrary });
  decisions = new PendingDecisions({ send });
  runner = new Runner({ store, secrets, mcp, send, audit, files, limits, decisions, skills: skillDelivery, trials: skillTrials, local: { engine, library }, catalog: new ModelCatalog({ file: path.join(app.getPath('userData'), 'models-catalog.json') }) });
  screenControl = new Screen({ helper: devEnv('ORIN_SCREEN_HELPER') || (app.isPackaged ? path.join(process.resourcesPath, 'orin-screen') : path.join(__dirname, '../dist/native/orin-screen')), runner, enabled: () => !!store.data.preferences.screen, goBack: () => showWindow() });
  runner.screen = screenControl;
  compare = new Compare({ store, runner, files, dir: path.join(app.getPath('userData'), 'Compare') });
  planner = new Planner({ store, runner, limits, dir: path.join(app.getPath('userData'), 'Runs'), send, removeThread: id => { if (store.data.threads.some(t => t.id === id)) { store.removeThread(id); files.remove(id).catch(() => {}); } }, policy: () => extensions?.orchestration() || null, notes: (agentId, workspaceId) => automation.notesPrompt(agentId, workspaceId) });
  runner.planner = planner;
  // Automation keeps its own files in Automation/, apart from orin-data.json. A file that cannot be read never stops
  // the launch (see electron/automation/store.js).
  const automationDir = path.join(app.getPath('userData'), 'Automation');
  automation = new AutomationStore(automationDir, {
    limits: () => extensions?.snapshot().limits || FREE_LIMITS,
    advancedSchedule: () => extensions?.advancedSchedule(),
    workspaceExists: id => store.data.workspaces.some(w => w.id === id)
  });
  // A copy of a check that a crash left behind.
  const checksDir = path.join(app.getPath('userData'), 'Checks');
  fs.rmSync(checksDir, { recursive: true, force: true });
  // The user's check command for the result of a team, or null when the workspace has none.
  const teamCheck = workspaceId => {
    const command = extensions?.orchestration()?.check?.(workspaceId);
    return command ? ({ id, ...job }) => checkFiles(command, { cwd: store.workspace(workspaceId).path, folder: path.join(checksDir, id), ...job }) : null;
  };
  executions = new ExecutionLog(path.join(automationDir, 'executions'));
  coordinator = new Coordinator({ automation, log: executions, runner, store, limits, decisions, send, recovery: () => extensions?.recovery(), learning: () => extensions?.learning() || null, check: teamCheck });
  runner.automation = coordinator;
  runner.agents = () => automation.list('agents');
  coordinator.recover();
  market = new Market({ catalog: runner.catalog, connections: () => runner.connections(), modelsOf: id => runner.models(id), fixture: devEnv('ORIN_MARKET_FIXTURE') });
  // Chats used to run read-only whatever their saved access mode said. Once, they move to Ask first (or the closest mode
  // of their provider), so no old chat gets more access than before without a prompt.
  if (!store.data.preferences.chatAccess) {
    for (const thread of store.data.threads) {
      if (store.data.workspaces.find(w => w.id === thread.workspaceId)?.kind === 'code') continue;
      try { const mode = mapMode('ask', runner.resolve(thread.connectionId).preset); thread.mode = mode; thread.baseMode = mode; } catch {}
    }
    store.data.preferences.chatAccess = true;
    store.save();
  }
  nativeTheme.themeSource = ['light', 'dark'].includes(store.data.preferences.theme) ? store.data.preferences.theme : 'system';
  // A general folder for chats that do not belong to a project.
  const general = path.join(app.getPath('userData'), 'Chats');
  fs.mkdirSync(general, { recursive: true });
  const chats = store.addWorkspace(general, 'Chats', { kind: 'chats' });
  if (chats.kind !== 'chats') { chats.kind = 'chats'; store.save(); }
  // Detached previews are never registered as app windows. Only the snapshot
  // and the isolated frame channels are available to their host document.
  const previews = new Map();
  const previewURL = (devEnv('VITE_DEV_SERVER_URL') || pathToFileURL(path.join(__dirname, '../dist/renderer/index.html')).href) + '#artifact-preview';
  const isPreview = event => previews.has(event.sender) && event.senderFrame === event.sender.mainFrame &&
    event.senderFrame?.url === previewURL;
  const assertSender = event => {
    const frame = event.senderFrame;
    const expected = !app.isPackaged && process.env.VITE_DEV_SERVER_URL || pathToFileURL(path.join(__dirname, '../dist/renderer/index.html')).href;
    if (![...windows].some(w => !w.isDestroyed() && w.webContents === event.sender) || frame !== event.sender.mainFrame || frame.url.split('#')[0] !== expected) throw new Error('Untrusted IPC sender.');
  };
  ipcMain.handle('artifact:open', (event, id, request) => {
    assertSender(event);
    const entry = resolveArtifact(store.thread(id), request);
    const win = new BrowserWindow({ title: entry.title, width: 960, height: 720,
      webPreferences: { preload: path.join(__dirname, 'artifact-preload.js'), sandbox: true, contextIsolation: true, nodeIntegration: false } });
    const wc = win.webContents;
    previews.set(wc, entry);
    visuals.attach(wc);
    wc.setWindowOpenHandler(() => ({ action: 'deny' }));
    wc.on('will-navigate', event => event.preventDefault());
    win.on('closed', () => previews.delete(wc));
    return win.loadURL(previewURL).catch(error => { if (!win.isDestroyed()) win.destroy(); throw error; });
  });
  ipcMain.handle('artifact:snapshot', event => {
    if (!isPreview(event)) throw Error('Preview unavailable.');
    return previews.get(event.sender);
  });
  ipcMain.handle('visual:png', async (event, { x, y, width, height }) => {
    assertSender(event);
    const win = BrowserWindow.fromWebContents(event.sender);
    const bounds = win.getContentBounds();
    const scale = event.sender.getZoomFactor();
    const rect = { x: Math.ceil(x * scale), y: Math.ceil(y * scale),
      width: Math.floor((x + width) * scale) - Math.ceil(x * scale),
      height: Math.floor((y + height) * scale) - Math.ceil(y * scale) };
    if (![x, y, width, height].every(Number.isSafeInteger) || x < 0 || y < 0 ||
        rect.width < 1 || rect.height < 1 || rect.x + rect.width > bounds.width ||
        rect.y + rect.height > bounds.height) throw Error('Invalid preview area.');
    const image = await event.sender.capturePage(rect);
    if (image.isEmpty()) throw Error('Could not capture the preview.');
    const result = await dialog.showSaveDialog(win, { defaultPath: 'visual.png', filters: [{ name: 'PNG', extensions: ['png'] }] });
    if (!result.canceled) await fs.promises.writeFile(result.filePath, image.toPNG());
  });
  ipcMain.handle('visual:issue', (event, generation, source) => {
    if (!isPreview(event)) assertSender(event);
    return visuals.issue(event.sender, generation, source);
  });
  ipcMain.handle('visual:revoke', (event, url) => {
    if (!isPreview(event)) assertSender(event);
    visuals.revoke(event.sender.id, url);
  });
  for (const [name, fn] of Object.entries(handlers)) ipcMain.handle(name, (event, ...args) => { if (name !== 'open:external' || !isPreview(event)) assertSender(event); return fn(...args); });
  // A send channel, not an invoke handler: window.orin.invoke cannot reach it, only the preload's pathFor.
  ipcMain.on('orin-file-grant', (event, file) => {
    try { assertSender(event); } catch { return; }
    if (typeof file !== 'string' || !path.isAbsolute(file)) return;
    const now = Date.now();
    for (const [key, expiry] of fileGrants) if (expiry <= now) fileGrants.delete(key);
    if (fileGrants.size < 1000) fileGrants.set(file, now + 2 * 60 * 1000);
  });
  // The terminal talks only to the window that opened it. A window has one tmux client: a new one (after a reload)
  // ends the old one, and a closed window ends its client.
  terminal = new Terminal();
  const clients = new Map(); // webContents id -> client id
  ipcMain.handle('terminal:status', event => { assertSender(event); return terminal.status(); });
  ipcMain.handle('terminal:open', (event, options) => {
    assertSender(event);
    const sender = event.sender;
    if (clients.has(sender.id)) terminal.close(clients.get(sender.id));
    const first = !clients.has(sender.id);
    const workspace = store.data.workspaces.find(w => w.id === options?.workspaceId && w.kind === 'code');
    const id = terminal.open({ dark: nativeTheme.shouldUseDarkColors, cwd: workspace?.path, cols: options?.cols, rows: options?.rows }, value => { if (!sender.isDestroyed()) sender.send('terminal', value); });
    if (first) sender.once('destroyed', () => { terminal.close(clients.get(sender.id)); clients.delete(sender.id); });
    clients.set(sender.id, id);
    return id;
  });
  const ownClient = (event, id) => { assertSender(event); if (clients.get(event.sender.id) !== id) throw new Error('This terminal belongs to another window.'); };
  ipcMain.handle('terminal:write', (event, id, data) => { ownClient(event, id); return terminal.write(id, data); });
  ipcMain.handle('terminal:resize', (event, id, cols, rows) => { ownClient(event, id); return terminal.resize(id, cols, rows); });
  ipcMain.handle('terminal:close', (event, id) => { ownClient(event, id); return terminal.close(id); });
  nativeTheme.on('updated', () => {
    for (const session of new Set(terminal.sessions.values())) terminal.borders(nativeTheme.shouldUseDarkColors, session).catch(() => {});
  });
  const ownSession = event => terminal.session(clients.get(event.sender.id));
  ipcMain.handle('terminal:equalize', event => { assertSender(event); return terminal.equalize(ownSession(event)); });
  ipcMain.handle('terminal:split', (event, direction) => { assertSender(event); return terminal.split(direction, ownSession(event)); });
  ipcMain.handle('terminal:layout', (event, id) => { assertSender(event); return terminal.layout(id, ownSession(event)); });
  ipcMain.handle('terminal:close-pane', event => { assertSender(event); return terminal.closePane(ownSession(event)); });
  ipcMain.handle('terminal:pane-command', event => { assertSender(event); return terminal.paneCommand(ownSession(event)); });
  const panels = new Panels({ BrowserWindow, displays: screen, url: !app.isPackaged && process.env.VITE_DEV_SERVER_URL || pathToFileURL(path.join(__dirname, '../dist/renderer/index.html')).href });
  const isPanel = event => panels.owns(event);
  ipcMain.handle('panel:call', (event, name, ...args) => { if (!isPanel(event)) throw new Error('Untrusted IPC sender.'); return panels.call(event, name, args); });
  for (const event of ['lock-screen', 'suspend']) powerMonitor.on(event, () => endLive('The Mac was locked or went to sleep.'));
  // Each command of a live session comes from the user's own voice, so see and perform run without a card.
  const live = Object.freeze({
    screen: Object.freeze({ on: () => !!store.data.preferences.screen && screenControl.available(), own: () => !!BrowserWindow.getFocusedWindow(), status: () => screenControl.status(), allow: () => screenControl.allow(),
      see: options => screenControl.see(options), perform: (...args) => screenControl.perform(...args), shells: SHELLS }),
    threads: threadAccess({ store, show: showWindow, menu: action => { const win = showWindow(), go = () => win.webContents.send('menu', action); win.webContents.isLoading() ? win.webContents.once('did-finish-load', go) : go(); },
      start: (id, message) => { runner.start(id, message); changed(); } }),
    microphone: async reason => { await askMicrophone(); return speech.claim(reason); },
    locale: () => localeFor('en', app.getSystemLocale()),
    panel: (id, options) => panels.show(id, options),
    shortcut: (keys, run) => { if (run) moduleShortcuts.set(keys, run); else moduleShortcuts.delete(keys); registerShortcut(); },
    onEnd: end => { liveEnds.add(end); },
    audit: on => audit('live-control', { on: !!on })
  });
  extensions = startExtensions({ ipcMain, assertSender, changed: () => { changed(); send('automation-changed', {}); },
    host: { live, secrets, backgroundChecks, openExternal: url => shell.openExternal(url),
      usage: () => ({ rows: usageLog.history(store.data), workspaces: store.data.workspaces.map(({ id, name }) => ({ id, name })),
        connections: runner.connections().map(({ id, name, kind }) => ({ id, name, kind })) }),
      activity: () => ({
        automation: automationView(), runs: planner.list(), directory: automationDir,
        pending: decisions.snapshot().map(({ id, threadId, questions, expiresAt }) => ({ id, threadId, question: !!questions, expiresAt })),
        threads: new Map(store.data.threads.map(t => [t.id, { id: t.id, title: t.title, model: t.model,
          workspaceId: t.workspaceId, mode: t.mode, running: runner.runs.has(t.id), updatedAt: t.updatedAt,
          last: t.messages.at(-1)?.id, reply: id => t.messages.find(m => m.id === id && m.role === 'assistant')?.parts }]))
      })
    } });
  // Scheduled routines start after the edition's limits are known.
  coordinator.start({ powerMonitor });
  keepAwake();
  app.setAboutPanelOptions({ applicationName: DISPLAY_NAME });
  Menu.setApplicationMenu(Menu.buildFromTemplate([
    { label: DISPLAY_NAME, submenu: [{ role: 'about', label: `About ${DISPLAY_NAME}` }, { type: 'separator' }, { label: 'Settings…', accelerator: 'CmdOrCtrl+,', click: () => send('menu', 'settings') }, { type: 'separator' }, { role: 'hide', label: `Hide ${DISPLAY_NAME}` }, { role: 'hideOthers' }, { type: 'separator' }, { role: 'quit', label: `Quit ${DISPLAY_NAME}` }] },
    { label: 'File', submenu: [{ label: 'New Conversation', accelerator: 'CmdOrCtrl+N', click: () => send('menu', 'new-thread') }, { label: 'New Window', accelerator: 'CmdOrCtrl+Shift+N', click: createWindow }, { type: 'separator' }, { label: 'Attach Files…', accelerator: 'CmdOrCtrl+U', click: () => focused('attach') }, { label: 'Import Conversation…', click: () => focused('import') }, { type: 'separator' }, { role: 'close' }] },
    // The standard Edit menu plus Find, which searches the conversation in the active pane.
    { label: 'Edit', submenu: [{ role: 'undo' }, { role: 'redo' }, { type: 'separator' }, { role: 'cut' }, { role: 'copy' }, { role: 'paste' }, { role: 'pasteAndMatchStyle' }, { role: 'delete' }, { role: 'selectAll' }, { type: 'separator' },
      { label: 'Find…', accelerator: 'CmdOrCtrl+F', click: () => focused('find-open') }, { label: 'Find Next', accelerator: 'CmdOrCtrl+G', click: () => focused('find-next') }, { label: 'Find Previous', accelerator: 'CmdOrCtrl+Shift+G', click: () => focused('find-prev') },
      { type: 'separator' }, { label: 'Speech', submenu: [{ role: 'startSpeaking' }, { role: 'stopSpeaking' }] }] },
    { label: 'View', submenu: [{ label: 'Toggle Sidebar', accelerator: 'CmdOrCtrl+\\', click: () => send('menu', 'sidebar') }, { id: 'sidebar-search', label: 'Search Conversations', accelerator: 'CmdOrCtrl+K', click: () => focused('sidebar-search') }, { label: 'New Split Pane', accelerator: 'CmdOrCtrl+D', click: () => focused('split') }, { label: 'New Split Pane Below', accelerator: 'CmdOrCtrl+Shift+D', click: () => focused('split-down') }, { label: 'Focus Mode', accelerator: 'CmdOrCtrl+Shift+F', click: () => focused('focus') }, { type: 'separator' }, { label: 'Next Area', accelerator: 'Ctrl+Tab', click: () => focused('next-area') }, { label: 'Previous Area', accelerator: 'Ctrl+Shift+Tab', click: () => focused('previous-area') }, { type: 'separator' }, { role: 'reload' }, { role: 'toggleDevTools' }, { type: 'separator' }, { role: 'resetZoom' }, { role: 'zoomIn' }, { role: 'zoomOut' }] },
    { role: 'windowMenu' }
  ]));
  if (!app.isPackaged) app.dock?.setIcon(path.join(__dirname, '../build/icon.png'));
  app.dock?.setMenu(Menu.buildFromTemplate([{ label: 'New Conversation', click: () => { showWindow(); send('menu', 'new-thread'); } }, { label: 'New Window', click: () => createWindow() }]));
  attention = new desktop.Attention({
    app, Notification,
    isFocused: () => !!BrowserWindow.getFocusedWindow(),
    show: showWindow,
    openRequests,
    enabled: () => store.data.preferences.notify !== false,
    quiet: () => inQuietHours(store.data.preferences.quietHours)
  });
  requestNotices = new RequestNotices({
    attention,
    isFocused: () => !!BrowserWindow.getFocusedWindow(),
    enabled: () => store.data.preferences.notify !== false,
    quietHours: () => store.data.preferences.quietHours
  });
  setInterval(() => requestNotices.checkQuiet(), 30000).unref();
  powerMonitor.on('resume', () => requestNotices.checkQuiet());
  app.on('browser-window-focus', () => { attention.clear(); requestNotices.clear(); });
  app.on('second-instance', () => showWindow());
  app.on('accessibility-support-changed', changed);
  registerShortcut();
  fnKey = new FnKeyMonitor({
    getFocusedWindow: () => BrowserWindow.getFocusedWindow(),
    onEvent: (win, type) => win.webContents.send('fn-key', type),
    onError: error => console.warn('Could not start Fn key monitor:', error?.message || error)
  });
  fnKey.start();
  createWindow();
  // A free check against GitHub Releases, once at launch and then once a day. Smoke runs skip it.
  if (!process.env.ORIN_USER_DATA) backgroundChecks.add(checkUpdate, { delay: 5000, every: 24 * 60 * 60 * 1000 });
  // New models show up in the menus without an app update: the catalog and the CLI model lists refresh once a day.
  if (!process.env.ORIN_USER_DATA) backgroundChecks.add(() => runner.refreshCatalog().then(changed), { delay: 8000, every: 6 * 60 * 60 * 1000 });
  app.on('activate', () => { if (windows.size === 0) createWindow(); });
});

app.on('window-all-closed', () => { if (process.platform !== 'darwin') app.quit(); });
app.on('will-quit', () => { fnKey?.stop(); globalShortcut.unregisterAll(); });
// Quitting ends the Claude Code processes that wait for background tasks, and the tasks with them, so Orchestaff asks first.
let quitConfirmed = false;
app.on('before-quit', event => {
  const waiting = runner ? Object.values(runner.backgroundTasks()) : [];
  if (waiting.length && !quitConfirmed) {
    const count = waiting.reduce((n, list) => n + list.length, 0);
    const options = { type: 'warning', buttons: ['Quit', 'Cancel'], defaultId: 1, cancelId: 1, message: `${count === 1 ? 'A background task is' : `${count} background tasks are`} still running.`,
      detail: 'Quitting Orchestaff stops them, and their results do not reach the conversation.' };
    const win = BrowserWindow.getFocusedWindow();
    if ((win ? dialog.showMessageBoxSync(win, options) : dialog.showMessageBoxSync(options)) !== 0) { event.preventDefault(); return; }
    quitConfirmed = true;
  }
  // Routine executions that still run are saved as interrupted, or wait for the next launch (Coordinator.park).
  coordinator?.close();
  // Live approvals and questions end with their default answer (deny, or skipped). None is saved for the next launch.
  decisions?.close('shutdown');
  extensions?.dispose();
  terminal?.closeAll(); speech?.cancel(); screenControl?.close(); engine?.close(); runner?.stopAll(); planner?.close(); mcp?.closeAll(); store?.flush(); try { drafts?.flush(); } catch {} });
