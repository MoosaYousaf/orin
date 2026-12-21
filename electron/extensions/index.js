const loadEdition = require('../edition');
const { createPolicy } = require('../capabilities');
const { registry } = require('./contracts');

function startExtensions({ ipcMain, assertSender, changed, load = loadEdition }) {
  const entries = registry();
  const installed = [];
  const controller = new AbortController();
  let policy;
  function dispose() {
    if (controller.signal.aborted) return;
    controller.abort();
    for (const name of installed) ipcMain.removeHandler(name);
    entries.dispose();
  }
  // Background callers use exactly the same dispatch as the app windows.
  async function invoke(id, ...args) {
    const action = entries.actions.get(id);
    if (!action || !policy || controller.signal.aborted) throw new Error('Extension action unavailable.');
    return policy.execute(action.requirement, () => {
      if (controller.signal.aborted) throw new Error('Extension stopped.');
      return action.handle(...args);
    }, entries.counts.get(action.requirement));
  }
  try {
    const extension = load();
    const { edition } = extension;
    if (!['community', 'official'].includes(edition)) throw new Error('Unknown build edition.');
    if (typeof extension.register !== 'function') throw new Error('Missing extension registration.');
    const result = extension.register(Object.freeze({ ...entries.api, invoke, changed, signal: controller.signal }));
    if (result?.then) {
      Promise.resolve(result).catch(() => {});
      throw new Error('Extension registration must be synchronous.');
    }
    entries.seal();
    policy = createPolicy(edition, edition === 'official' ? extension.readGrant?.bind(extension) : undefined);
    for (const id of entries.actions.keys()) {
      const name = 'extension:' + id;
      ipcMain.handle(name, (event, ...args) => {
        assertSender(event);
        return invoke(id, ...args);
      });
      installed.push(name);
    }
    return { invoke, dispose, snapshot: () => ({ ...policy.snapshot(), settingsPages: [...entries.pages] }) };
  } catch {
    dispose();
    console.warn('Orin extensions unavailable. Starting with Free features.');
    const fallback = createPolicy('community');
    return { invoke, dispose, snapshot: () => ({ ...fallback.snapshot(), settingsPages: [] }) };
  }
}
module.exports = { startExtensions };
