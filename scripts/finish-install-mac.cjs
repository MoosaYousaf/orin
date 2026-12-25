// Run under launchd, outside Orchestaff. A saved final reply is the handoff: never quit the app during its live turn.
// The private JSON config supplies dataFile, threadId, userMessageId, marker, staged, installed, and backup.
// `replaces` is the path of the old copy when the app has a new name (Orin.app became Orchestaff.app).
const fs = require('node:fs');
const path = require('node:path');
const { execFileSync } = require('node:child_process');

function official(app) {
  return fs.existsSync(path.join(app, 'Contents/Resources/Orin-official.json'));
}

// The marker prevents accidental replacement. It grants no access.
function checkReplacement(installed, staged) {
  if (official(installed) && !official(staged)) {
    throw new Error('A community build cannot replace official Orchestaff. Choose a separate ORIN_INSTALL_DIR.');
  }
}

function replySaved(data, config) {
  const messages = data.threads?.find(t => t.id === config.threadId)?.messages || [];
  const lastUser = messages.findLast(m => m.role === 'user');
  const last = messages.at(-1);
  return lastUser?.id === config.userMessageId && last?.role === 'assistant' && !last.stopped && !last.error
    && last.parts?.some(p => p.type === 'text' && p.text.includes(config.marker));
}

// The app that this install replaces: the copy under the old name until the first install under the new name.
function currentApp(config) {
  const old = config.replaces && config.replaces !== config.installed && fs.existsSync(config.replaces);
  if (old && fs.existsSync(config.installed)) throw new Error(`Both ${config.installed} and ${config.replaces} exist. Remove one of them first.`);
  return old ? config.replaces : config.installed;
}

// The program inside an app bundle has the name that Info.plist gives it, which is the name of the app.
const program = app => path.join(app, 'Contents/MacOS', path.basename(app, '.app'));

// Only the newest backup stays: each update makes one, and each is about 360 MB.
// Runs after a successful install, so the backup that was just made is the one kept.
function pruneBackups(keep) {
  const dir = path.dirname(keep);
  const removed = [];
  for (const name of fs.readdirSync(dir)) {
    const file = path.join(dir, name);
    if (!/^\.orin-previous-[0-9a-f-]+\.app$/.test(name) || file === keep) continue;
    fs.rmSync(file, { recursive: true, force: true });
    removed.push(file);
  }
  return removed;
}

async function finish(config) {
  const run = (command, args) => execFileSync(command, args, { stdio: 'inherit', timeout: 120000 });
  const sleep = ms => new Promise(resolve => setTimeout(resolve, ms));
  const saved = () => { try { return replySaved(JSON.parse(fs.readFileSync(config.dataFile, 'utf8')), config); } catch { return false; } };
  const current = currentApp(config);
  const running = app => execFileSync('/bin/ps', ['-axo', 'comm'], { encoding: 'utf8' }).split('\n').some(line => line.trim() === program(app));
  const log = message => console.log(`${new Date().toISOString()} ${message}`);
  if (!fs.existsSync(path.join(config.staged, 'Contents/Resources/app.asar'))) throw new Error('The staged app is missing.');
  if (fs.existsSync(config.backup)) throw new Error('Backup destination already exists.');
  run('/usr/bin/codesign', ['--verify', '--deep', '--strict', config.staged]);
  log('Verified staged app. Waiting for the final reply to be saved.');
  const deadline = Date.now() + 30 * 60 * 1000;
  while (!saved()) {
    if (Date.now() >= deadline) throw new Error('No completed handoff reply within 30 minutes. Orchestaff was left open.');
    await sleep(2000);
  }
  log('Final reply saved. Giving the UI time to display it.');
  await sleep(15000);
  if (!saved()) throw new Error('The conversation changed after the handoff. Orchestaff was left open.');
  checkReplacement(current, config.staged);
  if (running(current)) run('/usr/bin/osascript', ['-e', `tell application "${current}" to quit`]);
  for (let i = 0; running(current); i++) {
    if (i >= 30) throw new Error('Orchestaff did not quit normally. Nothing was replaced.');
    await sleep(1000);
  }
  log('Orchestaff stopped normally. Installing verified build.');
  checkReplacement(current, config.staged);
  let backedUp = false, installedNew = false;
  try {
    if (fs.existsSync(current)) { fs.renameSync(current, config.backup); backedUp = true; }
    fs.renameSync(config.staged, config.installed); installedNew = true;
    run('/usr/bin/codesign', ['--verify', '--deep', '--strict', config.installed]);
    run('/usr/bin/open', [config.installed]);
    let started = false;
    for (let i = 0; i < 30; i++) { if (running(config.installed)) { started = true; break; } await sleep(1000); }
    if (!started) throw new Error('The updated app did not start.');
    await sleep(5000);
    if (!running(config.installed)) throw new Error('The updated app stopped immediately after launch.');
    // Keep the previous copy for recovery; it is hidden from Finder and Spotlight.
    log(`Installation complete. Updated Orchestaff is running at ${config.installed}. Previous app: ${backedUp ? config.backup : 'none'}`);
    if (backedUp) for (const file of pruneBackups(config.backup)) log(`Removed older backup ${file}`);
  } catch (error) {
    // Restore only when no app is running, so rollback cannot interrupt a session.
    if (!running(config.installed)) {
      if (installedNew) fs.renameSync(config.installed, config.staged);
      if (backedUp) { fs.renameSync(config.backup, current); run('/usr/bin/open', [current]); }
    }
    throw error;
  }
}

module.exports = { replySaved, pruneBackups, checkReplacement, currentApp, program };
if (require.main === module) {
  const config = JSON.parse(fs.readFileSync(process.argv[2], 'utf8'));
  const unload = () => {
    if (config.launchLabel) try { execFileSync('/bin/launchctl', ['remove', config.launchLabel], { stdio: 'ignore' }); } catch {}
  };
  finish(config).then(unload, error => { console.error(`${new Date().toISOString()} ${error.stack || error}`); process.exitCode = 1; unload(); });
}
