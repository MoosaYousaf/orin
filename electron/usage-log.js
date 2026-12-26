const spend = require('./spend');

// Token totals for each day, connection, model, and workspace: data.usage = { 'YYYY-MM-DD': [row] } in local time.
// They are apart from the conversations, so a deleted conversation does not change them. usd is the estimate from
// spend.js for an API connection; `unpriced` marks a row with turns whose price is unknown.
const KEEP_DAYS = 400;
const day = (now = Date.now()) => `${spend.month(now)}-${String(new Date(now).getDate()).padStart(2, '0')}`;
const FIELDS = ['replies', 'input', 'cached', 'output', 'usd'];
const count = value => (Number.isFinite(value) && value > 0 ? value : 0);

function add(target, turn, { usd = null, billed = false }) {
  target.replies += 1;
  for (const key of ['input', 'cached', 'output']) target[key] += count(turn[key]);
  target.usd += count(usd);
  if (billed && usd == null) target.unpriced = true;
}

// billed: the connection is an API key, so an unknown price is a gap in the estimate.
function record(data, { connectionId, model, workspaceId, name, turn, usd, billed }, now = Date.now()) {
  if (!turn || !connectionId) return;
  data.usage = data.usage || {};
  const rows = data.usage[day(now)] ||= [];
  let row = rows.find(r => r.connectionId === connectionId && r.model === (model || '') && r.workspaceId === (workspaceId || ''));
  if (!row) rows.push(row = { connectionId, model: model || '', workspaceId: workspaceId || '', name: name || connectionId, replies: 0, input: 0, cached: 0, output: 0, usd: 0 });
  add(row, turn, { usd, billed });
  const oldest = new Date(now);
  oldest.setDate(oldest.getDate() - KEEP_DAYS);
  for (const key of Object.keys(data.usage)) if (key < day(oldest.getTime())) delete data.usage[key];
}

// The first start with this log reads the totals that older replies carry. A branch and a comparison copy the
// messages with their ids, so each id counts once. Their cost was not saved: API rows are marked unpriced.
function backfill(threads, connections, now = Date.now()) {
  const data = { usage: {} }, seen = new Set();
  const api = new Map(connections.map(c => [c.id, c.name]));
  for (const thread of threads) for (const message of thread.messages || []) {
    const turn = message.usage?.turn;
    if (!turn || !message.at || message.at > now || seen.has(message.id)) continue;
    seen.add(message.id);
    const connectionId = message.connectionId || thread.connectionId;
    record(data, { connectionId, model: message.model || thread.model, workspaceId: thread.workspaceId, name: api.get(connectionId), turn, billed: api.has(connectionId) }, message.at);
  }
  return data.usage;
}

// This month, one row for each connection and model, the most tokens first.
function month(data, now = Date.now()) {
  const current = spend.month(now), rows = new Map();
  for (const [key, list] of Object.entries(data.usage || {})) {
    if (!key.startsWith(current + '-')) continue;
    for (const { workspaceId, ...row } of list) {
      const id = JSON.stringify([row.connectionId, row.model]), sum = rows.get(id);
      if (!sum) { rows.set(id, { ...row }); continue; }
      for (const field of FIELDS) sum[field] += row[field];
      if (row.unpriced) sum.unpriced = true;
    }
  }
  const tokens = r => r.input + r.cached + r.output;
  return { month: current, rows: [...rows.values()].sort((a, b) => tokens(b) - tokens(a)) };
}

// Every saved day, for the official edition's history.
const history = data => Object.entries(data.usage || {}).flatMap(([key, rows]) => rows.map(row => ({ day: key, ...row }))).sort((a, b) => a.day.localeCompare(b.day));

module.exports = { day, record, backfill, month, history };
