// Desktop app behavior: the window comes back where it was, background replies notify, a global shortcut
// shows Orchestaff from any app, and a free update check reads GitHub Releases. Electron objects are passed in.
const RELEASES = 'https://api.github.com/repos/MoosaYousaf/orin/releases/latest';
const DEFAULT_SHORTCUT = 'Alt+Space';

// Saved bounds are used only when most of the window is on a display that still exists.
function restoreBounds(saved, displays, fallback = { width: 1360, height: 880 }) {
  if (!saved || !Number.isFinite(saved.width) || !Number.isFinite(saved.height)) return fallback;
  const visible = displays.some(({ workArea: a }) => {
    const w = Math.min(saved.x + saved.width, a.x + a.width) - Math.max(saved.x, a.x);
    const h = Math.min(saved.y + saved.height, a.y + a.height) - Math.max(saved.y, a.y);
    return w > 0 && h > 0 && w * h >= 0.5 * saved.width * saved.height;
  });
  const size = { width: Math.max(860, Math.round(saved.width)), height: Math.max(560, Math.round(saved.height)) };
  return visible && Number.isFinite(saved.x) && Number.isFinite(saved.y) ? { ...size, x: Math.round(saved.x), y: Math.round(saved.y) } : size;
}

// 0.10.0 > 0.9.2; a leading v and pre-release tags are ignored, so "v1.2.0-beta" compares as 1.2.0.
function compareVersions(a, b) {
  const parse = v => String(v).replace(/^v/, '').split('-')[0].split('.').map(n => parseInt(n, 10) || 0);
  const [x, y] = [parse(a), parse(b)];
  for (let i = 0; i < Math.max(x.length, y.length); i++) if ((x[i] || 0) !== (y[i] || 0)) return (x[i] || 0) > (y[i] || 0) ? 1 : -1;
  return 0;
}

// { current, latest, newer, url } or { current, error }. A private repository or no release returns 404.
async function checkForUpdate(current, fetchJson = defaultFetch, official = false) {
  try {
    const release = await fetchJson(RELEASES);
    // Only the official publisher supplies this companion asset. It identifies
    // the channel even when the entitlement service has fallen back to Free.
    if (official && !release.assets?.some(asset => asset.name === 'Orin-official.json')) {
      return { current, error: 'No official update available yet.' };
    }
    const latest = String(release.tag_name || '').replace(/^v/, '');
    if (!latest) return { current, error: 'No release found.' };
    return { current, latest, newer: compareVersions(latest, current) > 0, url: release.html_url, checkedAt: Date.now() };
  } catch (error) {
    return { current, error: /404/.test(error.message) ? 'No public release yet.' : `Could not check: ${error.message}` };
  }
}

async function defaultFetch(url) {
  const response = await fetch(url, { headers: { Accept: 'application/vnd.github+json', 'User-Agent': 'Orchestaff' }, signal: AbortSignal.timeout(10000) });
  if (!response.ok) throw new Error(`HTTP ${response.status}`);
  return response.json();
}

// Background attention: a notification, a Dock badge with the count, and one Dock bounce for approvals.
// Everything clears when an Orchestaff window gets focus. Quiet hours silence notices, sound, and bounce while keeping the badge.
class Attention {
  constructor({ app, Notification, isFocused, show, enabled, quiet = () => false, openRequests = () => {} }) {
    Object.assign(this, { app, Notification, isFocused, show, enabled, quiet, openRequests });
    this.pending = new Set();
    this.notes = new Map(); // tag -> active Notification
  }
  updateBadge() {
    this.app.dock?.setBadge(this.pending.size ? String(this.pending.size) : '');
  }
  unbadge(key) {
    if (this.pending.delete(key)) this.updateBadge();
  }
  closeTag(tag) {
    const note = this.notes.get(tag);
    if (!note) return;
    note._replaced = true;
    this.notes.delete(tag);
    note.close?.();
  }
  notify({ threadId, key = threadId, tag = null, title, body, urgent = false, onClick = null, onClose = null }) {
    if (this.isFocused() || !this.enabled()) return false;
    if (key != null) {
      this.pending.add(key);
      this.updateBadge();
    }
    if (this.quiet?.()) return false;
    if (urgent) this.app.dock?.bounce('informational');
    if (this.Notification.isSupported()) {
      if (tag && this.notes.has(tag)) {
        const prev = this.notes.get(tag);
        prev._replaced = true;
        this.notes.delete(tag);
        prev.close?.();
      }
      const note = new this.Notification({ title, body: String(body || '').slice(0, 180), silent: !urgent });
      note.on('click', () => (onClick ? onClick() : this.show(threadId)));
      if (onClose || tag) {
        note.on('close', () => {
          if (tag && this.notes.get(tag) === note) this.notes.delete(tag);
          if (!note._replaced) onClose?.();
        });
      }
      if (tag) this.notes.set(tag, note);
      note.show();
    }
    return true;
  }
  clear() {
    this.pending.clear();
    this.app.dock?.setBadge('');
    for (const note of this.notes.values()) { note._replaced = true; note.close?.(); }
    this.notes.clear();
  }
}

// Requests that Orchestaff makes on its own (updates, skills, model lists). Every timer goes through here, so one setting
// stops all of them. enabled() is read again on each run. Requests that the user starts do not use this class.
class BackgroundChecks {
  constructor(enabled) { this.enabled = enabled; this.jobs = []; }
  // Runs job after delay ms, then every `every` ms. Returns a function that runs it now, if the setting allows it.
  add(job, { delay = 0, every }) {
    const run = () => { if (this.enabled()) job(); };
    this.jobs.push(run);
    if (delay) setTimeout(run, delay).unref(); else run();
    setInterval(run, every).unref();
    return run;
  }
  runAll() { for (const run of this.jobs) run(); }
}

module.exports = { restoreBounds, compareVersions, checkForUpdate, Attention, BackgroundChecks, DEFAULT_SHORTCUT, RELEASES };
