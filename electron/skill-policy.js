// Model selection is independent of the source and workspace. "all" also
// covers future connections. An omitted model selects a whole connection.
function policy({ enabled = true, activation = 'automatic', models = 'all', paused = [] } = {}) {
  if (typeof enabled !== 'boolean' || !['automatic', 'manual'].includes(activation)) throw new Error('Invalid skill activation.');
  if (models !== 'all') {
    if (!Array.isArray(models) || !models.length) throw new Error('Choose at least one model or all models.');
    models = models.map(({ connectionId, model }) => {
      if (typeof connectionId !== 'string' || !connectionId.trim() ||
          (model !== undefined && (typeof model !== 'string' || !model.trim()))) throw new Error('Invalid model selection.');
      return model === undefined ? { connectionId } : { connectionId, model };
    });
  }
  return { enabled, activation, models, paused: [...new Set(paused)] };
}

function assigned(scope, id) {
  return scope.all ? !scope.off.includes(id) : scope.workspaces.includes(id);
}

// Omitting the target asks for workspace status only. A runtime target
// without a known model never matches an individual model restriction.
function availability(record, id, target, manual = false) {
  const { scope, policy: p } = record;
  if (!p.enabled) return 'disabled';
  if (!assigned(scope, id)) return 'unassigned';
  if (p.paused.includes(id)) return 'paused';
  if (target) {
    if (record.routes?.off?.includes(target.route)) return 'route';
    const compatibility = record.source?.compatibility;
    if (Array.isArray(compatibility) && !compatibility.includes(target.connectionId)) return 'model';
    if (p.models !== 'all' && !p.models.some(m => m.connectionId === target.connectionId &&
        (m.model === undefined || m.model === target.model))) return 'model';
    if (!manual && p.activation === 'manual') return 'manual';
  }
  return 'available';
}

module.exports = { policy, assigned, availability };
