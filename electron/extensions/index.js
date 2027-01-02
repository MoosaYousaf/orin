const loadEdition = require('../edition');
const { createPolicy } = require('../capabilities');
const { registry } = require('./contracts');

// What an official module can use of the app: its own encrypted values, background checks that follow the
// "Connect automatically" setting, and the browser for https links. Without a host (tests), nothing is stored or run.
function hostServices({ secrets, backgroundChecks, openExternal } = {}, signal) {
  const own = key => {
    if (typeof key !== 'string' || !/^[a-z][a-z0-9-]{0,63}$/.test(key)) throw new Error('Invalid secret name.');
    return 'extension:' + key;
  };
  return {
    secrets: Object.freeze({
      get: key => secrets?.get(own(key)) ?? null,
      has: key => !!secrets?.has(own(key)),
      set: (key, value) => { if (!secrets) throw new Error('Secure storage is unavailable.'); secrets.set(own(key), value); }
    }),
    background: (job, options) => backgroundChecks?.add(() => { if (!signal.aborted) job(); }, options),
    openExternal: url => {
      const link = new URL(url);
      if (link.protocol !== 'https:' || link.username || link.password) throw new Error('Unsupported web link.');
      return openExternal?.(link.href);
    }
  };
}

function startExtensions({ ipcMain, assertSender, changed, host, load = loadEdition }) {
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
    function activity() {
      if (controller.signal.aborted || !policy?.snapshot().capabilities.advancedOrchestration || !host?.activity) throw new Error('Agent activity unavailable.');
      return host.activity();
    }
    // The usage of every saved day. Free has the current month in Settings.
    function usage() {
      if (controller.signal.aborted || !policy?.snapshot().capabilities.historicalAnalytics || !host?.usage) throw new Error('Usage history unavailable.');
      return host.usage();
    }
    // Live control: the screen, the microphone, a panel, and the user's conversations (see host.live in main.js).
    function live() {
      if (controller.signal.aborted || edition !== 'official' || !policy?.snapshot().capabilities.liveControl || !host?.live) throw new Error('Live control unavailable.');
      return host.live;
    }
    const result = extension.register(Object.freeze({ ...entries.api, activity, usage, live, ...hostServices(host, controller.signal), invoke, changed, signal: controller.signal }));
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
    // Only main can ask the bundled scheduler for occurrences. Never cache access across a grant change.
    const scheduler = edition === 'official' && extension.advancedSchedule;
    function advancedSchedule() {
      if (controller.signal.aborted || !scheduler || !policy.snapshot().capabilities.advancedScheduling) return null;
      return ['next', 'latest', 'matches'].every(key => typeof scheduler[key] === 'function') ? scheduler : null;
    }
    function recovery() {
      if (controller.signal.aborted || edition !== 'official' || !policy.snapshot().capabilities.workflowRecovery) return null;
      return typeof extension.continuePrompt === 'string' ? extension.continuePrompt : null;
    }
    // The rules for engineers that work at the same time in one Overseer run. The planner asks again at each start.
    const parallel = edition === 'official' && extension.orchestration;
    function orchestration() {
      if (controller.signal.aborted || !parallel || !policy.snapshot().capabilities.advancedOrchestration) return null;
      return typeof parallel.admit === 'function' && typeof parallel.prompt === 'string' ? parallel : null;
    }
    // How a routine run writes notes for its agent. The coordinator asks again when the run ends.
    function learning() {
      const bundled = edition === 'official' && extension.learning;
      if (controller.signal.aborted || !bundled || !policy.snapshot().capabilities.agentLearning) return null;
      return typeof bundled.prompt === 'string' && typeof bundled.read === 'function' ? bundled : null;
    }
    return { invoke, dispose, advancedSchedule, recovery, orchestration, learning, snapshot: () => ({ ...policy.snapshot(), settingsPages: [...entries.pages] }) };
  } catch {
    dispose();
    console.warn('Orchestaff extensions unavailable. Starting with Free features.');
    const fallback = createPolicy('community');
    return { invoke, dispose, advancedSchedule: () => null, recovery: () => null, orchestration: () => null, learning: () => null, snapshot: () => ({ ...fallback.snapshot(), settingsPages: [] }) };
  }
}
module.exports = { startExtensions };
