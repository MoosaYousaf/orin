import { useEffect, useMemo, useState } from 'react';
import { PanelLeftOpen, RefreshCw } from 'lucide-react';
import { call, guard, newThread, setUi, toast, useStore } from '../store.js';
import { OpenModels } from './OpenModels.jsx';

const SIX_HOURS = 6 * 60 * 60 * 1000;
const price = n => n == null ? '—' : n < 0.01 && n !== 0 ? `$${n.toFixed(4)}` : `$${n.toFixed(2)}`;
const context = n => n == null ? '—' : n >= 1e6 ? `${(n / 1e6).toFixed(1)}M` : `${Math.round(n / 1000)}K`;

// Two parts: open models to download and run on this Mac, and models offered through cloud APIs.
export function Market() {
  const sidebar = useStore(s => s.ui.sidebar);
  const tab = useStore(s => s.ui.marketTab) || 'open';
  return <div className="market-page">
    <header className="topbar drag">
      {!sidebar ? <button className="icon-btn no-drag" title="Show sidebar" onClick={() => setUi({ sidebar: true })}><PanelLeftOpen size={16} /></button> : null}
      <span className="crumb-title">Model Library</span>
      <div className="segmented no-drag market-tabs" role="group" aria-label="Model source">
        <button aria-pressed={tab === 'open'} className={tab === 'open' ? 'on' : ''} onClick={() => setUi({ marketTab: 'open' })}>Open models</button>
        <button aria-pressed={tab === 'api'} className={tab === 'api' ? 'on' : ''} onClick={() => setUi({ marketTab: 'api' })}>API models</button>
      </div>
    </header>
    <div className="market-scroll">
      {tab === 'open' ? <><h1>Open models</h1><OpenModels /></> : <ApiModels />}
    </div>
  </div>;
}

function ApiModels() {
  const [data, setData] = useState(null);
  const [busy, setBusy] = useState(false);
  const [query, setQuery] = useState('');
  const [provider, setProvider] = useState('');
  const [weights, setWeights] = useState('all');
  const [maxPrice, setMaxPrice] = useState('');
  const [limit, setLimit] = useState(200);
  const load = async (force = false) => {
    setBusy(true);
    try { setData(await call('market:list', force)); } catch (error) { toast(error); }
    finally { setBusy(false); }
  };
  useEffect(() => { load(); const timer = setInterval(() => load(), SIX_HOURS); return () => clearInterval(timer); }, []);
  const providers = useMemo(() => [...new Set((data?.models || []).map(m => m.provider))].sort(), [data]);
  const filtered = useMemo(() => (data?.models || []).filter(m => {
    if (provider && m.provider !== provider) return false;
    if (weights !== 'all' && m.openWeights !== (weights === 'open')) return false;
    if (maxPrice !== '' && (m.input == null || m.output == null || Math.max(m.input, m.output) > Number(maxPrice))) return false;
    const q = query.trim().toLowerCase();
    return !q || `${m.name} ${m.id} ${m.provider}`.toLowerCase().includes(q);
  }), [data, provider, weights, maxPrice, query]);
  const useModel = guard(async model => {
    const thread = await newThread();
    if (thread) await call('thread:settings', thread.id, { connectionId: model.connectionId, model: model.id });
  });
  return <>
      <div className="market-title"><h1>API models</h1><button className="icon-btn" title="Refresh market" disabled={busy} onClick={() => load(true)}><RefreshCw size={15} className={busy ? 'spinning' : ''} /></button></div>
      <p>Public model listings from models.dev and OpenRouter. Prices are USD per million input or output tokens. A ready connection lets you start a conversation.</p>
      <div className="market-filters">
        <input aria-label="Search market models" placeholder="Search models" value={query} onChange={e => { setQuery(e.target.value); setLimit(200); }} />
        <select aria-label="Provider" value={provider} onChange={e => { setProvider(e.target.value); setLimit(200); }}><option value="">All providers</option>{providers.map(p => <option key={p} value={p}>{p}</option>)}</select>
        <select aria-label="Weights" value={weights} onChange={e => { setWeights(e.target.value); setLimit(200); }}><option value="all">Open and closed</option><option value="open">Open weights</option><option value="closed">Closed weights</option></select>
        <select aria-label="Maximum price" value={maxPrice} onChange={e => { setMaxPrice(e.target.value); setLimit(200); }}><option value="">Any price</option><option value="0">Free</option><option value="1">Up to $1</option><option value="10">Up to $10</option><option value="100">Up to $100</option></select>
      </div>
      <div className="market-count">{busy && !data ? 'Loading models…' : `${filtered.length} models`}{data?.warning ? ` · OpenRouter unavailable: ${data.warning}` : ''}</div>
      <div className="market-list">
        {filtered.slice(0, limit).map(m => <div className="market-row" key={m.key}>
          <div className="market-identity"><strong>{m.name}</strong><span>{m.provider} · {m.source} · {m.id}</span></div>
          <div className="market-meta"><span>{m.openWeights ? 'Open weights' : 'Closed weights'}</span><span>Input {price(m.input)}</span><span>Output {price(m.output)}</span><span>{context(m.context)} context</span>{m.release ? <span>{m.release}</span> : null}</div>
          <div className="market-access"><span>{m.via}</span>{m.connectionId ? <button className="btn" onClick={() => useModel(m)}>Use in a new conversation</button> : <span>Connect in Settings → Models</span>}</div>
        </div>)}
      </div>
      {limit < filtered.length ? <button className="btn market-more" onClick={() => setLimit(limit + 200)}>Show more</button> : null}
  </>;
}
