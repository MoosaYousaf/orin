const crypto = require('node:crypto');
const fs = require('node:fs');
const { writeJson } = require('./atomic');
const { managedPath } = require('./cli-updates');
const agyUsage = require('./providers/agy-usage');
const claudeUsage = require('./providers/claude-usage');
const codexServer = require('./providers/codex-server');
const copilotServer = require('./providers/copilot-quota');

const FRESH_MS = 60000;
const EVENT_MS = 5 * FRESH_MS;
const valid = (n, max = 100) => Number.isFinite(n) && n >= 0 && n <= max;
const seconds = n => Number.isFinite(n) && n > 0 ? n * 1000 : null;
const span = minutes => minutes === 300 ? 'Session (5 hours)' : minutes === 10080 ? 'Week'
  : minutes % 1440 === 0 ? `${minutes / 1440} days` : `${Math.round(minutes / 60)} hours`;
const unavailable = (status, note) => ({ status, windows: [], note });

// Claude Code plan usage has two sources, and Orchestaff reads no Claude credential for them. claudeAccount reads the
// answer of the CLI to a usage request. claude reads the rate_limit_event messages of a running reply (stream-json),
// which arrive sooner. The CLI sends the event when its rate limit info changes, so a reading expires after EVENT_MS.
// In an event, utilization is a fraction of the window and can be above 1 past the cap. In an answer it is a percentage.
// unifiedWindows is an internal field; it is used only when it passes validation.
const CLAUDE_WINDOWS = new Map([['five_hour', 'Session (5 hours)'], ['seven_day', 'Week'], ['seven_day_opus', 'Week, Opus'], ['seven_day_sonnet', 'Week, Sonnet']]);
const ALLOWED = ['allowed', 'allowed_warning'];
const fraction = n => Number.isFinite(n) && n >= 0;
function claude(info, previous, now) {
  const plan = previous?.plan || 'Claude Code';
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

// The weekly windows of one model family have ids that overseer.windowsFor knows, so each counts only for its family.
const FAMILY = /\b(opus|sonnet|haiku|fable)\b/i;
function claudeAccount(data, now) {
  if (!data.rate_limits_available || !data.rate_limits) return { plan: 'Claude Code', ...unavailable('unknown', 'Claude Code reported no plan usage. Check its sign-in.') };
  const type = data.subscription_type;
  const plan = typeof type === 'string' && /^[a-z0-9_-]{1,32}$/i.test(type) ? `Claude ${type[0].toUpperCase()}${type.slice(1)}` : 'Claude Code';
  const windows = new Map();
  const add = (id, label, w) => {
    const resetsAt = w?.resets_at == null ? null : Date.parse(w.resets_at);
    if (windows.has(id) || !fraction(w?.utilization) || Number.isNaN(resetsAt)) return;
    windows.set(id, { id, label, used: Math.min(100, Math.round(w.utilization)), resetsAt, expiresAt: Math.min(now + EVENT_MS, resetsAt ?? Infinity) });
  };
  for (const [id, label] of CLAUDE_WINDOWS) add(id, label, data.rate_limits[id]);
  for (const w of Array.isArray(data.rate_limits.model_scoped) ? data.rate_limits.model_scoped : []) {
    const family = FAMILY.exec(w?.display_name)?.[1].toLowerCase();
    if (family) add(`seven_day_${family}`, `Week, ${family[0].toUpperCase()}${family.slice(1)}`, w);
  }
  return { plan, windows: [...windows.values()] };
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
  return { plan, windows, note, ...bankedResets(data?.resets) };
}
// The banked resets that the account can still use, and when the first one expires. Their ids stay out of the reading.
function bankedResets(resets) {
  const count = resets?.availableCount;
  if (!Number.isInteger(count) || count < 1) return {};
  const ends = (resets.credits || []).filter(c => c.status === 'available').map(c => seconds(c.expiresAt)).filter(Boolean);
  return { resets: { count, expiresAt: ends.length ? Math.min(...ends) : null } };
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
const LIVE = { claude: claudeUsage.usage, codex: codexServer.rateLimits, copilot: copilotServer.quota, agy: agyUsage.usage };
const RESET = { codex: codexServer.useReset };
// `agy usage` takes about 4 seconds, and a Claude read about 1 second, so their readings serve longer.
const FRESH = { agy: 5 * FRESH_MS, claude: 2 * FRESH_MS };
// A full week of one model family leaves the other models of the plan free (overseer.windowsFor).
const ONE_FAMILY = /^seven_day_/;

function normalize(data, now) {
  const windows = data?.windows || [];
  const expiresAt = Math.min(data?.expiresAt ?? Infinity, ...windows.map(w => w.expiresAt ?? w.resetsAt ?? Infinity));
  if (expiresAt <= now) return unavailable('stale', 'Plan reading expired. Waiting for a new reading.');
  if (data?.status && !['available', 'exhausted'].includes(data.status)) return { ...data, windows: [] };
  if (data?.status === 'exhausted' && !windows.length) return data;
  if (!windows.length || windows.some(w => !valid(w.used))) return unavailable('unknown', 'Plan usage is unavailable.');
  return { ...data, windows, status: windows.some(w => w.used >= 100 && !ONE_FAMILY.test(w.id)) ? 'exhausted' : 'available',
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
    this.asked = 0; // the last usage request to Claude Code, also a failed one
    this.attempts = new Map(); // the reset attempts with no answer yet: cli -> { key, job }
  }
  supports(cli) { return Object.hasOwn(this.sources, cli); }
  // The options to start a CLI for its account, or null in tests with their own sources and without the CLI.
  start(cli) {
    const executable = this.sources === SOURCES ? this.cliPath(cli) : null;
    if (!executable) return null;
    const env = require('./providers/cli').childEnv();
    if (cli === 'claude' && managedPath(cli)) env.DISABLE_UPDATES = '1';
    return { executable, env };
  }
  live(cli) {
    const options = LIVE[cli] && this.start(cli);
    return options ? () => LIVE[cli](options) : null;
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
    if (cli === 'claude') this.asked = 0;
    this.attempts.delete(cli);
    this.keep(cli, undefined);
  }
  observeClaude(info) {
    if (this.sources === SOURCES && info) this.publish('claude', claude(info, this.cache.get('claude'), this.now()));
  }
  // The answer of the CLI, or the events when it gives none.
  async readClaude(force) {
    const live = force || this.now() - this.asked >= FRESH.claude ? this.live('claude') : null;
    if (live) {
      this.asked = this.now();
      const data = await live().catch(() => null);
      if (data) {
        const now = this.now(), reading = normalize(claudeAccount(data, now), now), held = this.cache.get('claude');
        // The answer can be older than the limit that a reply just reported. That limit counts until its reading expires.
        const limited = held?.status === 'exhausted' && !held.windows.length && !(held.expiresAt <= now);
        return limited && reading.status !== 'exhausted' ? held : this.publish('claude', reading);
      }
    }
    const cached = this.cache.get('claude');
    if (!cached) return this.publish('claude', claude());
    return cached.expiresAt <= this.now() ? this.publish('claude', normalize(cached, this.now())) : cached;
  }
  // Uses one banked reset of the plan and reads the plan again. It gives the provider's outcome.
  redeem(cli) {
    const options = RESET[cli] && this.start(cli);
    if (!options) return Promise.reject(new Error('Orchestaff cannot use a reset of this plan.'));
    const attempt = this.attempts.get(cli) || { key: crypto.randomUUID(), job: null };
    this.attempts.set(cli, attempt);
    // The key stays until an answer arrives, so a retry after a lost answer cannot use a second reset.
    return attempt.job ??= (async () => {
      let outcome;
      try { outcome = await RESET[cli]({ ...options, key: attempt.key }); }
      catch { throw new Error('The CLI did not confirm the reset. Try again: a second try cannot use a second reset.'); }
      finally { attempt.job = null; }
      this.attempts.delete(cli);
      await this.loading.get(cli);
      await this.get(cli, { force: true });
      return outcome;
    })();
  }
  async get(cli, { force = false } = {}) {
    if (!this.supports(cli)) return unavailable('unsupported', 'Plan usage is unsupported.');
    if (this.loading.has(cli)) return this.loading.get(cli);
    const cached = this.cache.get(cli);
    if (!force && cached && this.now() - cached.at < (FRESH[cli] || FRESH_MS) && !(cached.expiresAt <= this.now())) return cached;
    const job = Promise.resolve().then(async () => {
      if (cli === 'claude' && this.sources === SOURCES) return this.readClaude(force);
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
