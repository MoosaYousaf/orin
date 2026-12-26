// Engineer candidates for the Overseer (the planner, electron/planner.js): every ready model with a strength (tier),
// a price, and the plan use that keeps work off a nearly used plan. The per-message router that was here is gone.

// Strength of the built-in CLI models when the model catalog is not loaded yet (from their prices on 2026-11-09).
const TIERS = {
  'claude-opus-5-5': 'top', 'claude-fable-5-1': 'top', 'claude-sonnet-5-5': 'mid', 'claude-haiku-5-5': 'fast',
  'gpt-6-astra': 'top', 'gpt-6.1-sol': 'mid', 'gpt-6.1-terra': 'mid', 'gpt-6-luna': 'fast'
};
// Other model ids get a tier from words in the id. Local models are always "fast": they run on this Mac.
function tierOf(model, route) {
  if (route === 'local') return 'fast';
  if (TIERS[model]) return TIERS[model];
  const id = model.toLowerCase();
  // Words count only at the start of an id part, so "gemini" is not "mini".
  if (/(^|[-_.:/])(mini|nano|flash|haiku|lite|small|tiny|\d{1,2}b)($|[-_.:/])/.test(id)) return 'fast';
  if (/(^|[-_.:/])(opus|ultra|max|large|pro|reasoner|o\d)($|[-_.:/])/.test(id)) return 'top';
  return 'mid';
}

// The windows that count for a model. Claude also has weekly windows per model family: a window of one model family counts only for that family.
function windowsFor(reading, model = '') {
  const family = /opus/.test(model) ? 'opus' : /sonnet/.test(model) ? 'sonnet' : '';
  return (reading?.windows || []).filter(w => !/_(opus|sonnet)$/.test(w.id) || w.id.endsWith(`_${family}`));
}
// Highest use of the plan windows that apply to a model.
function planUse(reading, model = '') {
  if (reading?.status === 'exhausted') return 100;
  if (!reading?.windows?.length || reading.error || reading.expiresAt <= Date.now() ||
      (reading.status && reading.status !== 'available')) return null;
  const windows = windowsFor(reading, model);
  if (!windows.length || windows.some(w => !Number.isFinite(w.used) || w.used < 0 || w.used > 100 ||
      (w.resetsAt != null && w.resetsAt <= Date.now()))) return null;
  return Math.max(...windows.map(w => w.used));
}

// Every model the Overseer may give tasks to: the listed or loaded models of ready CLIs. An engineer edits files and runs
// commands in its worktree, and Orchestaff gives API and local models no such tools.
// An installed CLI may not be signed in, so a CLI counts only after it gave a reply (used) or the user included it.
// on: false marks a model that the Overseer skips; all: true keeps those in the list for the settings.
// tierOf(model id) gives a strength from the model catalog's prices; the built-in table and id words are the fallback.
function candidates({ connections, modelsOf, presets, prefs = {}, used = new Set(), all = false, tierOf: catalogTier, priceOf }) {
  const exclude = new Set(prefs.exclude || []), include = new Set(prefs.include || []);
  const out = [];
  for (const c of connections) {
    const preset = presets[c.preset];
    if (!c.ready || preset?.kind !== 'cli') continue;
    for (const m of modelsOf(c.id) || []) {
      if (!m.id || m.id === 'auto') continue;
      const id = `${c.id}::${m.id}`;
      // An older model of a family ("More models" in the menu) needs a choice too, so the newest models get the work.
      // A CLI that the user added works as an engineer only after the user chose it: Orchestaff has not tested its access modes.
      // named: the user can call it with @ in a message (electron/named.js). An exclusion stops only the automatic choice.
      const named = !m.older && used.has(c.id) && !preset.agent || include.has(id);
      const on = !exclude.has(id) && named;
      if (on || all) out.push({ id, on, named, connectionId: c.id, model: m.id, label: `${m.label || m.id} · ${c.name}`, route: c.route, cli: preset.cli, efforts: preset.efforts, tier: catalogTier?.(m.id) || tierOf(m.id), price: priceOf?.(m.id) ?? null });
    }
  }
  return out;
}


module.exports = { candidates, tierOf, planUse, windowsFor, TIERS };
