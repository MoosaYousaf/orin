// The engineers that the user names in a message with @: the user's own agents, and the models of ready CLIs.
// A message that names one or more goes to the Overseer (planner.js) on the conversation's own model, which hands each
// part to the named engineer. Main reads the names from the text, so a sent message needs no extra field.
const TOKEN = /(?:^|\s)@((?:[^\s\\]|\\ )+)/g;
const slug = name => String(name).normalize('NFKD').replace(/[̀-ͯ]/g, '').toLowerCase().replace(/[^\p{L}\p{N}]+/gu, '-').replace(/^-+|-+$/g, '').slice(0, 60);

// candidates: overseer.candidates with all: true. agents: the active agents of the Automation store.
function targets({ candidates = [], agents = [], connections = [], workspaceId }) {
  const out = [], seen = new Set();
  const add = (ref, target) => {
    let unique = ref;
    for (let n = 2; seen.has(unique.toLowerCase()); n++) unique = `${ref}-${n}`;
    seen.add(unique.toLowerCase());
    out.push({ ref: unique, ...target });
  };
  for (const a of agents) {
    const connection = connections.find(c => c.id === a.connectionId);
    if (!a.active || a.held || !connection?.ready || connection.kind !== 'cli' || (a.workspaceId && a.workspaceId !== workspaceId)) continue;
    const model = candidates.find(c => c.connectionId === a.connectionId && c.model === a.model);
    add(slug(a.name) || 'agent', { kind: 'agent', agentId: a.id, name: a.name, label: `${a.name} · ${model?.label || [a.model, connection.name].filter(Boolean).join(' · ')}`,
      connectionId: a.connectionId, cli: connection.cli, model: a.model || '', effort: a.effort || '', mode: a.mode, tier: model?.tier || 'mid', instructions: a.instructions || '' });
  }
  for (const c of candidates) {
    if (!c.named) continue;
    // Two CLIs can have the same model id. The first one keeps the plain name.
    add(seen.has(c.model.toLowerCase()) ? `${c.cli}:${c.model}` : c.model, { kind: 'model', name: c.label.split(' · ')[0], label: c.label, connectionId: c.connectionId, cli: c.cli, model: c.model, effort: '', mode: null, tier: c.tier, instructions: '' });
  }
  return out;
}

// The targets that a text names, in order. isFile: a real file with the same name stays a file.
function named(text, list, isFile = () => false) {
  const byRef = new Map(list.map(t => [t.ref.toLowerCase(), t]));
  const found = [];
  for (const [, raw] of String(text).matchAll(TOKEN)) {
    const ref = raw.replace(/[.,;:!?)]+$/, ''), target = byRef.get(ref.toLowerCase());
    if (target && !found.includes(target) && !isFile(ref)) found.push(target);
  }
  return found;
}

// What the coordinator gets with the message.
function brief(list, { dirty = false, parallel = false } = {}) {
  const lines = list.map(t => `- ${t.ref}: ${t.label}${t.mode === 'read' ? ' (read-only: it reviews and changes nothing)' : ''}`);
  return [
    `The user named the engineers for this message with @:\n${lines.join('\n')}`,
    `You coordinate. Give each of them the part of the work that the user asked it to do, with dispatch and its name in "agent". Use no other engineer. When the user gave no split, split the work by file or by concern.${list.length > 1 ? parallel ? ' Let them work at the same time: set parallel for each task that does not need another result.' : ' They work one after the other.' : ''}`,
    'For a review, an opinion, or a question, set review: the engineer reads and changes nothing. Set review_of to a task number for a review of that task before its merge. Several engineers can review the same files.',
    dirty ? 'The checkout of the user has changes that are not committed. A review sees them. A task that changes files starts from the last commit, so say so when it matters.' : '',
    'End with one answer to the user that says what each engineer found or did, and where they disagree. Call finish when the work is complete.'
  ].filter(Boolean).join('\n');
}

// An engineer never gets more access than the conversation that called it.
const LEVEL = { read: 0, ask: 1, default: 1, auto: 2, full: 3 };
const least = (mode, limit) => (mode != null && (LEVEL[mode] ?? 0) < (LEVEL[limit] ?? 0) ? mode : limit);

module.exports = { targets, named, brief, least, slug };
