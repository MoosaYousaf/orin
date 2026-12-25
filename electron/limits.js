const fs = require('node:fs');
const { writeJson } = require('./atomic');
const agyUsage = require('./providers/agy-usage');
const codexServer = require('./providers/codex-server');
const copilotServer = require('./providers/copilot-quota');

const FRESH_MS = 60000;
const EVENT_MS = 5 * FRESH_MS;
const valid = (n, max = 100) => Number.isFinite(n) && n >= 0 && n <= max;
const seconds = n => Number.isFinite(n) && n > 0 ? n * 1000 : null;
const span = minutes => minutes === 300 ? 'Session (5 hours)' : minutes === 10080 ? 'Week'
  : minutes % 1440 === 0 ? `${minutes / 1440} days` : `${Math.round(minutes / 60)} hours`;
const unavailable = (status, note) => ({ status, windows: [], note });

// Claude Code plan usage comes only from the rate_limit_event messages of a Claude Code process that Orchestaff runs
// (stream-json). Orchestaff reads no Claude credential. The CLI sends the event when its rate limit info changes, so a
// reading expires after EVENT_MS: usage in other apps is not visible. utilization is a fraction of the window and
// can be above 1 past the cap. unifiedWindows is an internal field; it is used only when it passes validation.
const CLAUDE_WINDOWS = new Map([['five_hour', 'Session (5 hours)'], ['seven_day', 'Week'], ['seven_day_opus', 'Week, Opus'], ['seven_day_sonnet', 'Week, Sonnet']]);
const ALLOWED = ['allowed', 'allowed_warning'];
const fraction = n => Number.isFinite(n) && n >= 0;
function claude(info, previous, now) {
  const plan = 'Claude Code';
  if (!info) return { plan, ...unavailable('unknown', 'Plan usage shows after a Claude Code reply in Orchestaff.') };
  const expiry = resetsAt => Math.min(now + EVENT_MS, resetsAt ?? Infinity);
  if (info.status === 'rejected') return { plan, ...unavailable('exhausted', 'Claude Code reported a usage limit.'), resetsAt: seconds(info.resetsAt), expiresAt: expiry(seconds(info.resetsAt)) };
  const reported = [];
  if (ALLOWED.includes(info.status) && CLAUDE_WINDOWS.has(info.rateLimitType) && fraction(info.utilization)) {
    reported.push({ id: info.rateLimitType, utilization: info.utilization, resetsAt: info.resetsAt });
  }
  for (const id of ['five_hour', 'seven_day']) {
    const w = info.unifiedWindows?.[id];
    if (w && fraction(w.utilization) && seconds(w.resetsAt) && (w.status === undefined || ALLOWED.includes(w.status)) && !reported.some(r => r.id === id)) {
      reported.push({ id, utilization: w.utilization, resetsAt: w.resetsAt });
    }
  }
  const windows = new Map((previous?.windows || []).filter(w => w.expiresAt > now).map(w => [w.id, w]));
  for (const r of reported) {
    const resetsAt = seconds(r.resetsAt);
    windows.set(r.id, { id: r.id, label: CLAUDE_WINDOWS.get(r.id), used: Math.min(100, Math.round(r.utilization * 100)), resetsAt, expiresAt: expiry(resetsAt) });
  }
  // A warning with no percentage means a window is near its cap: keep CLI engineers off this plan.
  if (info.status === 'allowed_warning' && !reported.length) {
    return { plan, ...unavailable('unknown', 'Claude Code warned of a usage limit.'), expiresAt: expiry(seconds(info.resetsAt)), blocked: true };
  }
  // An event with no percentage confirms nothing new. The known windows stay until they expire.
  if (!windows.size) return { plan, ...unavailable('unknown', 'Claude Code did not report a usage percentage.'), expiresAt: expiry(null) };
  const order = [...CLAUDE_WINDOWS.keys()];
  return { plan, windows: [...windows.values()].sort((a, b) => order.indexOf(a.id) - order.indexOf(b.id)), note: 'Only windows reported by Claude Code are shown.' };
}

// The live account read avoids attributing another account's historical session logs to this one.
// An expired window gives no evidence of how much has been used since reset.
async function codex({ live, now = Date.now() }) {
  if (!live) return unavailable('unsupported', 'Codex plan usage requires the Codex CLI.');
  const data = await live();
  const plan = typeof data?.planType === 'string' && /^[a-z0-9_-]{1,32}$/i.test(data.planType)
    ? `ChatGPT ${data.planType[0].toUpperCase()}${data.planType.slice(1)}` : 'Codex';
  const windows = [];
  for (const id of ['primary', 'secondary']) {
    const w = data?.[id];
    if (!w) continue;
    if (!valid(w.usedPercent) || (w.resetsAt != null && !seconds(w.resetsAt))) return unavailable('unknown', 'Codex reported incomplete usage.');
    const resetsAt = seconds(w.resetsAt);
    if (resetsAt != null && resetsAt <= now) return unavailable('stale', 'Codex has not reported usage since reset.');
    windows.push({ id, label: Number.isFinite(w.windowDurationMins) && w.windowDurationMins > 0 ? span(w.windowDurationMins) : 'Plan',
      used: Math.round(w.usedPercent), resetsAt });
  }
  const credits = data?.credits;
  const note = credits?.hasCredits && !credits.unlimited && Number(credits.balance) ? `Credits: ${Math.floor(Number(credits.balance))}` : '';
  return { plan, windows, note };
}

async function copilot({ live }) {
  if (!live) return unavailable('unsupported', 'Plan usage requires a Copilot CLI with account quota support.');
  const { quotaSnapshots } = await live();
  const windows = [];
  for (const [id, label] of [['premium_interactions', 'Premium requests (month)'], ['chat', 'Chat (month)']]) {
    const q = quotaSnapshots?.[id];
    if (!q || q.entitlementRequests === -1 || q.entitlementRequests === 0) continue;
    const resetsAt = q.resetDate == null ? null : Date.parse(q.resetDate);
    if (!Number.isFinite(q.entitlementRequests) || q.entitlementRequests < 0 || !valid(q.remainingPercentage) || Number.isNaN(resetsAt)) {
      return unavailable('unknown', 'Copilot reported incomplete usage.');
    }
    const counts = Number.isFinite(q.usedRequests) && q.usedRequests >= 0
      ? { left: Math.max(0, q.entitlementRequests - q.usedRequests), total: q.entitlementRequests } : {};
    windows.push({ id, label, used: Math.round(100 - q.remainingPercentage), ...counts, resetsAt });
  }
  return { plan: 'GitHub Copilot', windows };
}

const AGY_WINDOWS = new Map([['5h', 'Session (5 hours)'], ['weekly', 'Week']]);
async function agy({ live, now = Date.now() }) {
  if (!live) return unavailable('unsupported', 'Plan usage requires an Antigravity CLI with the usage command.');
  const groups = await live(), order = [...AGY_WINDOWS.keys()], windows = [];
  for (const group of groups) for (const b of group.buckets || []) {
    const resetsAt = Date.parse(b.reset_time);
    if (!AGY_WINDOWS.has(b.window)) continue;
    if (!valid(b.remaining_fraction, 1) || Number.isNaN(resetsAt)) return unavailable('unknown', 'Antigravity reported incomplete usage.');
    if (resetsAt <= now) return unavailable('stale', 'Antigravity has not reported usage since reset.');
    windows.push({ at: order.indexOf(b.window), id: b.id, label: AGY_WINDOWS.get(b.window) + (groups.length > 1 ? `, ${group.name}` : ''), used: Math.round((1 - b.remaining_fraction) * 100), resetsAt });
  }
  return { plan: 'Antigravity', windows: windows.sort((a, b) => a.at - b.at).map(({ at, ...w }) => w) };
}

const SOURCES = { claude: () => claude(), codex, copilot, agy };
const LIVE = { codex: codexServer.rateLimits, copilot: copilotServer.quota, agy: agyUsage.usage };
// `agy usage` takes about 4 seconds, so its reading serves longer.
const FRESH = { agy: 5 * FRESH_MS };

function normalize(data, now) {
  const windows = data?.windows || [];
  const expiresAt = Math.min(data?.expiresAt ?? Infinity, ...windows.map(w => w.expiresAt ?? w.resetsAt ?? Infinity));
  if (expiresAt <= now) return unavailable('stale', 'Plan reading expired. Waiting for a new reading.');
  if (data?.status && !['available', 'exhausted'].includes(data.status)) return { ...data, windows: [] };
  if (data?.status === 'exhausted' && !windows.length) return data;
  if (!windows.length || windows.some(w => !valid(w.used))) return unavailable('unknown', 'Plan usage is unavailable.');
  return { ...data, windows, status: windows.some(w => w.used >= 100) ? 'exhausted' : 'available',
    ...(Number.isFinite(expiresAt) ? { expiresAt } : {}) };
}

class Limits {
  // file: the last numbers of each CLI, for the display only. They survive a restart and an expired reading.
  constructor({ cliPath, sources = SOURCES, onChange = () => {}, now = Date.now, file = null }) {
    Object.assign(this, { cliPath, sources, onChange, now, file });
    this.last = {};
    if (file) try { this.last = Object(JSON.parse(fs.readFileSync(file, 'utf8'))); } catch { /* no saved numbers yet */ }
    this.cache = new Map();
    this.loading = new Map();
  }
  supports(cli) { return Object.hasOwn(this.sources, cli); }
  live(cli) {
    if (this.sources !== SOURCES || !LIVE[cli]) return null;
    const executable = this.cliPath(cli);
    if (!executable) return null;
    const env = require('./providers/cli').childEnv();
    return () => LIVE[cli]({ executable, env });
  }
  publish(cli, data) {
    const at = this.now();
    const reading = { ...normalize(data, at), at: data.at ?? at };
    const previous = this.cache.get(cli);
    if (!reading.windows.length && (previous?.blocked || previous?.status === 'exhausted' || previous?.windows.some(w => w.used >= 90))) {
      reading.blocked = true;
      // When the block can end. The numbers expire sooner than the plan window.
      const full = previous.windows.filter(w => w.used >= 90);
      reading.resetsAt ??= previous.resetsAt ?? (full.length && full.every(w => w.resetsAt) ? Math.max(...full.map(w => w.resetsAt)) : null);
    }
    // `windows` stays empty for a reading without current numbers, so the Overseer never counts `last` as plan room.
    if (reading.windows.length) this.keep(cli, { plan: reading.plan, windows: reading.windows, at: reading.at });
    else if (this.last[cli]) reading.last = this.last[cli];
    this.cache.set(cli, reading);
    this.onChange(cli, reading);
    return reading;
  }
  keep(cli, last) {
    this.last[cli] = last;
    if (this.file) try { writeJson(this.file, this.last); } catch (error) { console.error(`Could not save the plan usage: ${error.message}`); }
  }
  // After a sign-in or a sign-out the numbers can belong to another account.
  forget(cli) {
    this.cache.delete(cli);
    this.keep(cli, undefined);
  }
  observeClaude(info) {
    if (this.sources === SOURCES && info) this.publish('claude', claude(info, this.cache.get('claude'), this.now()));
  }
  async get(cli, { force = false } = {}) {
    if (!this.supports(cli)) return unavailable('unsupported', 'Plan usage is unsupported.');
    if (this.loading.has(cli)) return this.loading.get(cli);
    const cached = this.cache.get(cli);
    if (cached && cli === 'claude' && this.sources === SOURCES) {
      return cached.expiresAt <= this.now() ? this.publish(cli, normalize(cached, this.now())) : cached;
    }
    if (!force && cached && this.now() - cached.at < (FRESH[cli] || FRESH_MS) && !(cached.expiresAt <= this.now())) return cached;
    const job = Promise.resolve().then(async () => {
      if (cli === 'claude' && this.sources === SOURCES) return this.cache.get(cli) || this.publish(cli, claude());
      try { return this.publish(cli, await this.sources[cli]({ live: this.live(cli), now: this.now() })); }
      catch {
        // Provider stderr may contain private details. Never forward it or refresh the timestamp of old numbers.
        return this.publish(cli, cached?.windows.length
          ? unavailable('stale', 'Refresh failed. Previous usage is out of date.')
          : unavailable('error', 'Could not read plan usage. Check your CLI version and sign-in.'));
      }
    }).finally(() => this.loading.delete(cli));
    this.loading.set(cli, job);
    return job;
  }
}

module.exports = { Limits, agy, codex, copilot, span };
