export const isOpen = run => ['queued', 'starting', 'running', 'waiting', 'paused'].includes(run.state);
export const needsYou = run => run.state === 'waiting' || (run.state === 'paused' && !run.resumeAt);
export const agentOf = (run, state) => run.delegation?.agentId || run.agentId || state.routines.find(r => r.id === run.source?.id)?.agentId || null;
const working = run => ['starting', 'running'].includes(run.state);

export const when = at => new Date(at).toLocaleString([], { weekday: 'short', month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit' });

// Managers precede their reports. Orphans and damaged cycles still appear once.
export function organization(agents, matches = () => true) {
  const byId = new Map(agents.map(agent => [agent.id, agent]));
  const reports = new Map();
  const visible = new Set();
  for (const agent of agents) {
    if (!reports.has(agent.managerId)) reports.set(agent.managerId, []);
    reports.get(agent.managerId).push(agent);
    if (!matches(agent)) continue;
    for (let current = agent; current && !visible.has(current.id); current = byId.get(current.managerId)) {
      visible.add(current.id);
    }
  }
  const rows = [], seen = new Set();
  const add = root => {
    const pending = [[root, 0]];
    while (pending.length) {
      const [agent, level] = pending.pop();
      if (!visible.has(agent.id) || seen.has(agent.id)) continue;
      seen.add(agent.id);
      rows.push([agent, level]);
      for (const report of (reports.get(agent.id) || []).slice().reverse()) pending.push([report, level + 1]);
    }
  };
  for (const agent of agents) if (!byId.has(agent.managerId)) add(agent);
  // Start damaged chains at a cycle member so its reports still follow it.
  for (const agent of agents) {
    const chain = new Set();
    let current = agent;
    while (current && visible.has(current.id) && !seen.has(current.id) && !chain.has(current.id)) {
      chain.add(current.id);
      current = byId.get(current.managerId);
    }
    if (current && chain.has(current.id)) add(current);
  }
  return rows;
}

export function nextRoutine(routines) {
  return routines.reduce((next, r) => Number.isFinite(r.nextAt) && r.nextAt > 0 && (!next || r.nextAt < next.nextAt) ? r : next, null);
}

export function runCounts(runs) {
  const paused = runs.filter(r => r.state === 'paused' && !r.resumeAt).length;
  const failed = runs.filter(r => r.state === 'failed' || r.state === 'interrupted').length;
  return { waiting: runs.filter(needsYou).length, paused, failed, working: runs.filter(working).length };
}

export const needsLabel = waiting => waiting ? `${waiting} ${waiting === 1 ? 'needs' : 'need'} you` : '';
export const waitingRequestsLabel = count => count ? `${count} waiting` : '';

export function summaryLine({ executions, routines }, format = when, requestCount = null) {
  const counts = runCounts(executions);
  const next = nextRoutine(routines);
  if (requestCount !== null) {
    return [
      needsLabel(requestCount),
      counts.paused && `${counts.paused} paused`,
      counts.failed && `${counts.failed} failed`,
      counts.working && `${counts.working} working`,
      next && `Next: ${next.name}, ${format(next.nextAt)}`
    ].filter(Boolean).join(' · ');
  }
  return [
    needsLabel(counts.waiting),
    counts.working && `${counts.working} working`,
    next && `Next: ${next.name}, ${format(next.nextAt)}`
  ].filter(Boolean).join(' · ');
}

// New profiles are temporary. Opening the mode resumes a real destination.
export function agentPageTarget(last, part, pick) {
  if (pick === 'new') return { part: 'profile', pick };
  return { part: part || last.part, pick: pick || last.pick };
}

export function agentWorkspace(state, workspace) {
  const routines = state.routines.filter(r => !workspace || r.workspaceId === workspace);
  const executions = state.executions.filter(e => !workspace || e.workspaceId === workspace);
  const byAgent = new Map();
  for (const run of executions) {
    const id = agentOf(run, state);
    if (!byAgent.has(id)) byAgent.set(id, []);
    byAgent.get(id).push(run);
  }
  const activeHere = new Set([...byAgent.keys(), ...routines.map(r => r.agentId)]);
  return {
    routines, executions, byAgent,
    includes: agent => !workspace || agent.workspaceId === workspace || activeHere.has(agent.id),
    elsewhere: workspace ? state.executions.filter(e => e.workspaceId !== workspace && needsYou(e)).length : 0
  };
}

export function agentStatus(agent, runs, connection) {
  const { waiting, working } = runCounts(runs);
  if (waiting) return { label: needsLabel(waiting), tone: 'attention' };
  if (working) return { label: 'Working', tone: 'working' };
  if (agent.held) return { label: 'On hold', detail: 'Active agent plan limit', tone: 'attention' };
  if (!agent.active) return { label: 'Off' };
  if (!connection?.ready || connection.capped) return { detail: 'Connection unavailable', tone: 'attention' };
  if (runs.some(r => r.state === 'paused')) return { label: 'Paused', tone: 'attention' };
  if (runs.some(r => r.state === 'queued')) return { label: 'Queued' };
  return {};
}
