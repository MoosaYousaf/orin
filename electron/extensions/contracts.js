const { requirementKind } = require('../capabilities');

// Build a complete registry before exposing any channels. Only code packaged
// with the app can register services. This is not a runtime plugin loader.
function registry() {
  const actions = new Map(), counts = new Map(), services = new Map(), pages = new Set();
  let sealed = false;
  function check(group, id) {
    if (sealed) throw new Error('Extension registration has closed.');
    if (typeof id !== 'string' || !/^[a-z][a-z0-9-]{0,63}$/.test(id)) throw new Error('Invalid extension name.');
    if (group.has(id)) throw new Error('Duplicate extension registration: ' + id);
  }
  const api = {
    service(id, instance) {
      check(services, id);
      if (typeof instance?.dispose !== 'function') throw new Error('Extension services need a dispose method.');
      services.set(id, instance);
      return instance;
    },
    resource(key, count) {
      if (sealed || requirementKind(key) !== 'resource' || typeof count !== 'function') throw new Error('Invalid resource registration.');
      if (counts.has(key)) throw new Error('Duplicate resource registration.');
      counts.set(key, count);
    },
    action(id, requirement, handle) {
      check(actions, id);
      requirementKind(requirement);
      if (typeof handle !== 'function') throw new Error('Invalid extension handler.');
      actions.set(id, { requirement, handle });
    },
    settingsPage(id) {
      check(pages, id);
      pages.add(id);
    }
  };
  function seal() {
    sealed = true;
    for (const { requirement } of actions.values()) {
      if (requirementKind(requirement) === 'resource' && !counts.has(requirement)) throw new Error('Missing local resource counter.');
    }
  }
  function dispose() {
    sealed = true;
    for (const service of [...services.values()].reverse()) {
      try { service.dispose(); } catch { console.warn('An extension service failed to stop.'); }
    }
    services.clear();
  }
  return { api, seal, dispose, actions, counts, pages };
}
module.exports = { registry };
