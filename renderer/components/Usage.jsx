import { useEffect, useState } from 'react';
import { useStore, call, toast } from '../store.js';

const tokens = n => new Intl.NumberFormat([], { notation: n < 10000 ? 'standard' : 'compact', maximumFractionDigits: 1 }).format(n);
const monthName = key => new Date(`${key}-01T12:00:00`).toLocaleDateString([], { month: 'long', year: 'numeric' });

// The estimate applies only to API keys. A plan has a fixed price, and a local model has none.
function cost(row, kind) {
  if (kind === 'plan') return 'In your plan';
  if (kind === 'local') return 'On this Mac';
  if (row.unpriced) return row.usd ? `Over $${row.usd.toFixed(2)}` : 'No price';
  return row.usd && row.usd < 0.01 ? 'Under $0.01' : `$${row.usd.toFixed(2)}`;
}

export function UsagePane() {
  const connections = useStore(s => s.app.connections);
  const running = useStore(s => Object.keys(s.live).length);
  const [usage, setUsage] = useState(null);
  useEffect(() => {
    let live = true;
    call('usage:month').then(value => { if (live) setUsage(value); }, toast);
    return () => { live = false; };
  }, [running]);
  const connection = row => connections.find(c => c.id === row.connectionId);
  const kindOf = row => { const c = connection(row); return row.connectionId === 'orin-local' ? 'local' : c?.kind === 'cli' ? 'plan' : 'key'; };
  return (
    <>
      <h2>Usage</h2>
      {!usage ? <p className="muted">Loading usage…</p> : <>
        <p className="lede">{monthName(usage.month)}, for each model that replied in Orchestaff.</p>
        {!usage.rows.length ? <p className="muted">No replies with token totals this month.</p> : (
          <table className="usage-table">
            <thead><tr><th scope="col">Model</th><th scope="col">Replies</th><th scope="col">Input</th><th scope="col">Cached</th><th scope="col">Output</th><th scope="col">Cost</th></tr></thead>
            <tbody>
              {usage.rows.map(row => (
                <tr key={`${row.connectionId} ${row.model}`}>
                  <th scope="row"><strong>{row.model || 'Default model'}</strong><span>{connection(row)?.name || row.name}</span></th>
                  <td>{row.replies.toLocaleString()}</td><td>{tokens(row.input)}</td><td>{tokens(row.cached)}</td><td>{tokens(row.output)}</td><td>{cost(row, kindOf(row))}</td>
                </tr>
              ))}
            </tbody>
          </table>
        )}
        <p className="hint">Costs are estimates for API keys. Cached input counts at the full price, so the real cost can be lower. Copilot, Antigravity, and added CLIs can report no totals. Then their replies are not listed. Suggested replies are not counted.</p>
        <p className="hint">Deleting a conversation does not change these totals.</p>
      </>}
    </>
  );
}
