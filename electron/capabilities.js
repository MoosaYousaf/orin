// Only new extension operations opt into this policy. Provider access, tool grants,
// spend limits and the v0.9.0 actions keep their own independent checks.
const resources = ['activeAgents', 'activeRoutines', 'savedWorkflows'];
const features = ['advancedScheduling', 'workflowRecovery', 'verificationPipelines',
  'historicalAnalytics', 'advancedOrchestration', 'agentLearning', 'liveControl'];

function requirementKind(key) {
  if (key === 'free') return 'free';
  if (resources.includes(key)) return 'resource';
  if (features.includes(key)) return 'feature';
  throw new Error('Unknown extension capability.');
}

// An official build supplies a synchronous, already verified local grant. Never
// read an entitlement from the renderer, preferences or a launch argument.
function createPolicy(edition, readGrant, now = Date.now) {
  function snapshot() {
    let status = 'free';
    if (edition === 'official' && readGrant) {
      try {
        const grant = readGrant();
        if (grant?.plan === 'pro' && ['active', 'trial'].includes(grant.status) && Number.isSafeInteger(grant.validUntil)) {
          status = grant.validUntil > now() ? grant.status : 'expired';
        } else if (grant?.status === 'expired') status = 'expired';
      } catch { /* An unavailable local grant leaves Free usable. */ }
    }
    const paid = status === 'active' || status === 'trial';
    return {
      edition, plan: paid ? 'pro' : 'free', status,
      limits: Object.fromEntries(resources.map(key => [key, paid ? null : 1])),
      capabilities: Object.fromEntries(features.map(key => [key, paid]))
    };
  }

  // Each counted operation consumes exactly one new slot. The count is read
  // inside the queue. A second caller must see the first caller's committed write.
  const queues = new Map();
  function execute(key, operation, count) {
    const kind = requirementKind(key);
    if (kind === 'resource') {
      const previous = queues.get(key) || Promise.resolve();
      const job = previous.then(() => {
        const used = count();
        if (!Number.isSafeInteger(used) || used < 0) throw new Error('Invalid resource count.');
        const limit = snapshot().limits[key];
        if (limit !== null && used >= limit) throw new Error('Free allowance reached for ' + key + '.');
        return operation();
      });
      queues.set(key, job.catch(() => {}));
      return job;
    }
    if (kind === 'feature' && !snapshot().capabilities[key]) throw new Error('This action requires Orchestaff Pro.');
    return operation();
  }
  return { snapshot, execute };
}

module.exports = { createPolicy, requirementKind };
