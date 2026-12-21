const path = require('node:path');
const codexServer = require('./providers/codex-server');
const copilotServer = require('./providers/copilot-quota');

const FRESH_MS = 60000;
const EVENT_MS = 5 * FRESH_MS;
const valid = (n, max = 100) => Number.isFinite(n) && n >= 0 && n <= max;
const seconds = n => Number.isFinite(n) && n > 0 ? n * 1000 : null;
const span = minutes => minutes === 300 ? 'Session (5 hours)' : minutes === 10080 ? 'Week'
  : minutes % 1440 === 0 ? `${minutes / 1440} days` : `${Math.round(minutes / 60)} hours`;
const unavailable = (status, note) => ({ status, windows: [], note });

// Claude Code plan usage comes only from the rate_limit_event messages of a Claude Code process that Orin runs
// (stream-json). Orin reads no Claude credential. The CLI sends the event when its rate limit info changes, so a
// reading expires after EVENT_MS: usage in other apps is not visible. utilization is a fraction of the window and
// can be above 1 past the cap. unifiedWindows is an internal field; it is used only when it passes validation.
const CLAUDE_WINDOWS = new Map([['five_hour', 'Session (5 hours)'], ['seven_day', 'Week'], ['seven_day_opus', 'Week, Opus'], ['seven_day_sonnet', 'Week, Sonnet']]);
const ALLOWED = ['allowed', 'allowed_warning'];
const fraction = n => Number.isFinite(n) && n >= 0;
function claude(info, previous, now) {
  const plan = 'Claude Code';
  if (!info) return { plan, ...unavailable('unknown', 'Plan usage shows after a Claude Code reply in Orin.') };
  const expiry = resetsAt => Math.min(now + EVENT_MS, resetsAt ?? Infinity);
  if (info.status === 'rejected') return { plan, ...unavailable('exhausted', 'Claude Code reported a usage limit.'), expiresAt: expiry(seconds(info.resetsAt)) };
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

const SOURCES = { claude: () => claude(), codex, copilot, agy: () => unavailable('unsupported', 'Antigravity does not report plan usage to Orin.') };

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
  constructor({ cliPath, sources = SOURCES, onChange = () => {}, now = Date.now }) {
    Object.assign(this, { cliPath, sources, onChange, now });
    this.cache = new Map();
    this.loading = new Map();
  }
  supports(cli) { return Object.hasOwn(this.sources, cli); }
  live(cli) {
    if (this.sources !== SOURCES || !['codex', 'copilot'].includes(cli)) return null;
    const executable = this.cliPath(cli);
    if (!executable) return null;
    const env = { ...process.env, PATH: require('./providers/cli').searchPath().join(path.delimiter) };
    return () => (cli === 'codex' ? codexServer.rateLimits : copilotServer.quota)({ executable, env });
  }
  publish(cli, data) {
    const at = this.now();
    const reading = { ...normalize(data, at), at: data.at ?? at };
    const previous = this.cache.get(cli);
    if (!reading.windows.length && (previous?.blocked || previous?.status === 'exhausted' || previous?.windows.some(w => w.used >= 90))) {
      reading.blocked = true;
    }
    this.cache.set(cli, reading);
    this.onChange(cli, reading);
    return reading;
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
    if (!force && cached && this.now() - cached.at < FRESH_MS && !(cached.expiresAt <= this.now())) return cached;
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

module.exports = { Limits, codex, copilot, span };
