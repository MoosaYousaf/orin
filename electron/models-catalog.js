// The model catalog: what models exist, when they came out, and what they cost. It comes from models.dev, a free
// public catalog (no key), once a day, and is kept in <userData>/models-catalog.json in a short form.
// Claude Code's model menu comes from it (the CLI has no model list); prices give the Overseer each model's strength.
const fs = require('node:fs');

const URL = 'https://models.dev/api.json';
const DAY = 24 * 60 * 60 * 1000;
const NEW_DAYS = 14;

// Only the fields Orchestaff uses; the full catalog is about 6 MB.
function shorten(data) {
  const providers = {};
  for (const id of Object.keys(data || {})) {
    const models = data?.[id]?.models;
    if (!models || !Object.keys(models).length) continue;
    const number = n => Number.isFinite(n) && n >= 0 ? n : null;
    providers[id] = Object.values(models).filter(m => m && typeof m.id === 'string' && m.id.length <= 200).slice(0, 10000).map(m => ({ id: m.id, name: typeof m.name === 'string' ? m.name.slice(0, 200) : m.id, release: typeof m.release_date === 'string' ? m.release_date.slice(0, 40) : '', input: number(m.cost?.input), output: number(m.cost?.output), context: number(m.limit?.context), openWeights: m.open_weights === true, ...(Array.isArray(m.modalities?.input) && !m.modalities.input.includes('image') ? { textOnly: true } : {}), ...(m.status === 'deprecated' ? { deprecated: true } : {}) }));
  }
  return providers;
}

// Strength from the output price per million tokens: frontier models cost the most. Null when the price is unknown.
function tierFromCost(model) {
  if (model?.output == null) return null;
  return model.output >= 15 ? 'top' : model.output >= 2 ? 'mid' : 'fast';
}
// NEW for 14 days after the release date. A missing, invalid, or future date gives no badge.
const isNew = (release, now = Date.now()) => {
  const at = release ? Date.parse(release) : NaN;
  return Number.isFinite(at) && at <= now + DAY && now - at < NEW_DAYS * DAY;
};

// A model family is its id without version numbers and dates: claude-opus-4-8 and claude-opus-5-5 are "claude-opus",
// gpt-6.3-astra and gpt-6-astra are "gpt-astra". The version is the numbers in the id, in order.
const VERSION = /^\d+(\.\d+)*$/;
function familyOf(id) {
  const parts = String(id || '').split('/').pop().toLowerCase().replace(/-\d{8}$/, '').split('-');
  return { family: parts.filter(p => !VERSION.test(p)).join('-'), version: parts.filter(p => VERSION.test(p)).flatMap(p => p.split('.').map(Number)) };
}
function compareVersions(a, b) {
  for (let i = 0; i < Math.max(a.length, b.length); i++) { const d = (a[i] ?? 0) - (b[i] ?? 0); if (d) return d; }
  return 0;
}

// The model menu: the newest model of each family first, in the given order, then every older model with
// older: true, grouped by family (newest first). Models without an id ("CLI default") always stay first.
// releaseOf(id) breaks ties between models with the same version (a dated snapshot and its alias).
function arrangeModels(list, releaseOf = () => '') {
  const models = (list || []).map((m, index) => ({ m, index, ...familyOf(m.id), release: (m.id && releaseOf(m.id)) || '' }));
  const families = new Map();
  for (const entry of models) {
    if (!entry.m.id || !entry.family) continue;
    const best = families.get(entry.family);
    if (!best || compareVersions(entry.version, best.version) > 0 || (!compareVersions(entry.version, best.version) && entry.release > best.release)) families.set(entry.family, entry);
  }
  const order = [...families.keys()].sort((a, b) => families.get(a).index - families.get(b).index);
  const latest = models.filter(e => !e.m.id || !e.family || families.get(e.family) === e).map(e => (e.m.older ? (({ older, ...rest }) => rest)(e.m) : e.m));
  const older = models.filter(e => e.m.id && e.family && families.get(e.family) !== e)
    .sort((a, b) => order.indexOf(a.family) - order.indexOf(b.family) || compareVersions(b.version, a.version) || b.release.localeCompare(a.release) || a.index - b.index)
    .map(e => ({ ...e.m, older: true }));
  return [...latest, ...older];
}

// Claude Code accepts any Anthropic model id. The menu lists every Anthropic model the catalog still lists (none marked
// deprecated), newest first, without dated snapshots (claude-…-20250101) or "latest" aliases. arrangeModels puts the
// newest of each family first and the rest under "More models".
function claudeModels(providers, now = Date.now()) {
  const list = (providers?.anthropic || []).filter(m => m && typeof m.name === 'string' && typeof m.release === 'string' && typeof m.id === 'string' && /^claude-/.test(m.id) && !/-\d{8}$/.test(m.id) && !/latest/.test(m.id) && !m.deprecated)
    .sort((a, b) => b.release.localeCompare(a.release) || a.id.localeCompare(b.id));
  return list.map(m => ({ id: m.id, label: m.name.replace(/^Claude /, '').replace(/ \(latest\)$/, ''), ...(isNew(m.release, now) ? { isNew: true } : {}) }));
}

class ModelCatalog {
  constructor({ file, fetch = globalThis.fetch }) {
    Object.assign(this, { file, fetch });
    try {
      const loaded = JSON.parse(fs.readFileSync(file, 'utf8'));
      const providers = Object.fromEntries(Object.entries(loaded?.providers || {}).map(([id, list]) => [id, (Array.isArray(list) ? list : []).filter(m => m && typeof m.id === 'string' && typeof m.name === 'string' && typeof m.release === 'string').map(m => ({ ...m, output: Number.isFinite(m.output) && m.output >= 0 ? m.output : null }))]));
      this.data = { at: Number.isFinite(loaded?.at) ? loaded.at : 0, providers };
    } catch { this.data = { at: 0, providers: {} }; }
  }
  fresh() { return Date.now() - (this.data.at || 0) < DAY; }
  // Keeps the last good catalog when the download fails.
  async refresh({ force = false } = {}) {
    if (!force && this.fresh()) return this.data;
    const response = await this.fetch(URL, { headers: { 'User-Agent': 'Orchestaff' }, signal: AbortSignal.timeout(30000) });
    if (!response.ok) throw new Error(`The model catalog is unavailable (HTTP ${response.status}).`);
    let data;
    if (response.body) {
      let size = 0; const chunks = [];
      for await (const chunk of response.body) {
        size += chunk.length; if (size > 16 * 1024 * 1024) throw new Error('The model catalog exceeds 16 MB.');
        chunks.push(Buffer.from(chunk));
      }
      data = JSON.parse(Buffer.concat(chunks).toString('utf8'));
    } else data = await response.json();
    this.data = { at: Date.now(), providers: shorten(data) };
    fs.writeFileSync(this.file, JSON.stringify(this.data));
    return this.data;
  }
  // The catalog entry of a model id, from any provider. Ids from OpenRouter ("anthropic/claude-…") also match.
  find(id) {
    const bare = String(id || '').split('/').pop();
    for (const list of Object.values(this.data.providers || {})) { const hit = list.find(m => m.id === bare); if (hit) return hit; }
    return null;
  }
  tier(id) { return tierFromCost(this.find(id)); }
  price(id) { return this.find(id)?.output ?? null; }
  isNew(id, now = Date.now()) { return isNew(this.find(id)?.release, now); }
  release(id) { return this.find(id)?.release || ''; }
  claudeModels() { return claudeModels(this.data.providers); }
}

module.exports = { ModelCatalog, shorten, tierFromCost, claudeModels, arrangeModels, familyOf, isNew };
