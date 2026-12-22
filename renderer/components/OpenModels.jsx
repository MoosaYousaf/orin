import { useEffect, useMemo, useRef, useState } from 'react';
import { Search, Download, X, ChevronRight, Heart, ArrowDownToLine, TrendingUp } from 'lucide-react';
import { useStore, call, guard, toast, setUi } from '../store.js';

// The open-model market: search Hugging Face GGUF repositories, sort and filter them, and download a file to run on this Mac.
// Settings → Models manages what is downloaded; this page is where models are found.
const GB = 1e9;
export const size = bytes => (bytes >= GB ? `${(bytes / GB).toFixed(bytes >= 10 * GB ? 0 : 1)} GB` : `${Math.max(1, Math.round(bytes / 1e6))} MB`);
const count = n => (n >= 1e6 ? `${(n / 1e6).toFixed(1)}M` : n >= 1e3 ? `${(n / 1e3).toFixed(n >= 1e4 ? 0 : 1)}K` : String(n));
const billions = n => (n >= 1e9 ? `${(n / 1e9).toFixed(n >= 1e10 ? 0 : 1)}B` : `${Math.round(n / 1e6)}M`);
const ago = iso => {
  const days = Math.floor((Date.now() - Date.parse(iso)) / 864e5);
  return !iso || Number.isNaN(days) ? '' : days < 1 ? 'today' : days < 31 ? `${days}d ago` : days < 365 ? `${Math.floor(days / 30)}mo ago` : `${Math.floor(days / 365)}y ago`;
};
const FIT = { good: ['Runs well', 'ok'], tight: ['Tight: slow, may swap', 'warn'], no: ['Too big for this Mac', 'bad'] };
const SORTS = [['trending', 'Trending'], ['downloads', 'Most downloaded'], ['likes', 'Most liked'], ['new', 'Newest'], ['updated', 'Recently updated']];
// Publishers that convert many models to GGUF. Any other name can be typed in the search box.
const PUBLISHERS = ['ggml-org', 'unsloth', 'bartowski', 'lmstudio-community', 'mradermacher', 'Qwen', 'google', 'microsoft', 'mistralai'];
const SIZES = [['', 'Any size'], ['0-4', 'Up to 4B parameters'], ['4-14', '4B to 14B'], ['14-40', '14B to 40B'], ['40-', 'Over 40B']];
const PAGE = 30, MAX = 100;

function inSize(params, range) {
  if (!range) return true;
  if (!params) return false;
  const [low, high] = range.split('-').map(v => (v === '' ? null : Number(v) * 1e9));
  return params >= (low ?? 0) && (high == null || params < high);
}

function Bar({ value, label }) { return <div className="bar" role="progressbar" aria-label={label} aria-valuenow={Math.round(value * 100)}><i style={{ width: `${Math.round(Math.max(0, Math.min(1, value)) * 100)}%` }} /></div>; }

function Files({ repo, files, installed, active }) {
  if (!files) return <div className="hint">Loading files…</div>;
  if (!files.length) return <div className="hint">This repository has no model files Orin can run.</div>;
  return (
    <ul className="local-files">
      {files.map(f => {
        const id = `${repo.replace('/', '__')}/${f.name}`;
        const have = installed.has(id), busy = active.has(id), [label, tone] = FIT[f.fit];
        return (
          <li key={f.path}>
            <span className="lf-quant">{f.quant || 'GGUF'}</span>
            <span className="lf-name" title={f.path}>{f.name}</span>
            <span className="lf-size">{size(f.size)}</span>
            <span className={`lf-fit ${tone}`}>{label}</span>
            {f.recommended ? <span className="lf-rec">Recommended</span> : <span />}
            <button className={`btn sm ${f.recommended && !have ? 'primary' : ''}`} disabled={have || busy || f.fit === 'no'} onClick={guard(() => call('local:download', repo, f.path))}>
              {have ? 'Downloaded' : busy ? 'Downloading' : <><Download size={12} /> Download</>}
            </button>
          </li>
        );
      })}
    </ul>
  );
}

export function OpenModels() {
  const local = useStore(s => s.app.local);
  const [query, setQuery] = useState('');
  const [sort, setSort] = useState('trending');
  const [publisher, setPublisher] = useState('');
  const [range, setRange] = useState('');
  const [fits, setFits] = useState(false);
  const [limit, setLimit] = useState(PAGE);
  const [results, setResults] = useState(null);
  const [busy, setBusy] = useState(false);
  const [open, setOpen] = useState(null);
  const [files, setFiles] = useState({});
  const latest = useRef(0);
  const installed = new Set(local.models.map(m => m.id));
  const jobs = local.downloads.filter(j => j.state !== 'done');
  const active = new Set(jobs.filter(j => j.state === 'downloading').map(j => j.id));

  // Search, sort, publisher, and page size go to Hugging Face; the size and fit filters apply to the loaded list.
  const find = async ({ q = query, s = sort, p = publisher, n = limit } = {}) => {
    const mine = ++latest.current;
    setBusy(true);
    try { const list = await call('local:search', q, s, { author: p, limit: n }); if (mine === latest.current) setResults(list); }
    catch (error) { if (mine === latest.current) { setResults([]); toast(error); } }
    finally { if (mine === latest.current) setBusy(false); }
  };
  useEffect(() => { find(); }, []);
  const change = patch => { setLimit(PAGE); setOpen(null); find({ ...patch, n: PAGE }); };
  const show = repo => {
    setOpen(open === repo ? null : repo);
    if (!files[repo]) call('local:files', repo).then(list => setFiles(f => ({ ...f, [repo]: list })), error => { toast(error); setOpen(null); });
  };
  const shown = useMemo(() => (results || []).filter(m => inSize(m.params, range) && (!fits || m.fit === 'good' || m.fit === 'tight')), [results, range, fits]);
  const ram = local.engine.memory;

  return (
    <>
      <p>Open-weight models from Hugging Face in GGUF format. They run on this Mac with no account, and with no network use after the download. This Mac has {Math.round(ram / 2 ** 30)} GB of memory. Manage downloaded models in <button className="link" onClick={() => setUi({ settings: 'models' })}>Settings → Models</button>.</p>
      {!local.engine.installed ? <p className="hint">Downloaded models need the local engine. Install it in <button className="link" onClick={() => setUi({ settings: 'models' })}>Settings → Models</button>.</p> : null}
      {jobs.length ? (
        <ul className="rows open-jobs">
          {jobs.map(j => (
            <li key={j.id} className="row">
              <Download size={15} />
              <div className="row-main"><strong>{j.name}</strong>{j.state === 'failed' ? <span className="hint warn">{j.error}</span> : <><span>{size(j.done)} of {size(j.size)}</span><Bar label={`Download of ${j.name}`} value={j.size ? j.done / j.size : 0} /></>}</div>
              <button className="icon-btn sm" title={j.state === 'failed' ? 'Dismiss' : 'Cancel the download'} aria-label={`${j.state === 'failed' ? 'Dismiss' : 'Cancel the download of'} ${j.name}`} onClick={guard(() => call('local:cancel', j.id))}><X size={13} /></button>
            </li>
          ))}
        </ul>
      ) : null}
      <form className="market-filters" onSubmit={e => { e.preventDefault(); change({ q: query }); }}>
        <input aria-label="Search open models" placeholder="Search, for example qwen, llama, gemma" value={query} onChange={e => setQuery(e.target.value)} />
        <select aria-label="Sort" value={sort} onChange={e => { setSort(e.target.value); change({ s: e.target.value }); }}>{SORTS.map(([id, name]) => <option key={id} value={id}>{name}</option>)}</select>
        <select aria-label="Publisher" value={publisher} onChange={e => { setPublisher(e.target.value); change({ p: e.target.value }); }}><option value="">All publishers</option>{PUBLISHERS.map(p => <option key={p} value={p}>{p}</option>)}</select>
        <select aria-label="Size" value={range} onChange={e => setRange(e.target.value)}>{SIZES.map(([id, name]) => <option key={id} value={id}>{name}</option>)}</select>
        <label className="check market-check"><input type="checkbox" aria-label="Fits this Mac" checked={fits} onChange={e => setFits(e.target.checked)} /> Fits this Mac</label>
        <button className="btn" type="submit"><Search size={14} /> Search</button>
      </form>
      <div className="market-count" role="status">{busy && !results ? 'Searching Hugging Face…' : `${shown.length} models`}{results && shown.length < results.length ? ` (${results.length - shown.length} hidden by the size or fit filter)` : ''}</div>
      <ul className="rows finder-results">
        {shown.map(m => (
          <li key={m.id} className={`finder-item ${open === m.id ? 'open' : ''}`}>
            <button className="finder-head" onClick={() => show(m.id)} aria-expanded={open === m.id}>
              <ChevronRight size={14} className="chev" />
              <span className="finder-title">
                <span className="finder-name">{m.id}</span>
                <span className="finder-sub">{[m.params ? `${billions(m.params)} parameters` : '', m.architecture, m.context ? `${count(m.context)} context` : '', m.license].filter(Boolean).join(' · ')}</span>
              </span>
              {m.fit ? <span className={`finder-meta lf-fit ${FIT[m.fit][1]}`} title={`Estimate before the file list loads. A Q4_K_M file is about ${size(m.estimate)}.${m.fit === 'tight' ? ' Only smaller, lower-quality files fit.' : ''}`}>{FIT[m.fit][0]}</span> : null}
              <span className="finder-meta" title="Trending score"><TrendingUp size={11} /> {count(m.trending || 0)}</span>
              <span className="finder-meta" title="Downloads in the last month"><ArrowDownToLine size={11} /> {count(m.downloads)}</span>
              <span className="finder-meta" title="Likes"><Heart size={11} /> {count(m.likes)}</span>
              <span className="finder-meta" title="Last update">{ago(m.updated)}</span>
            </button>
            {open === m.id ? <Files repo={m.id} files={files[m.id]} installed={installed} active={active} /> : null}
          </li>
        ))}
      </ul>
      {results && results.length >= limit && limit < MAX ? <button className="btn market-more" disabled={busy} onClick={() => { const n = Math.min(MAX, limit + PAGE); setLimit(n); find({ n }); }}>Show more</button> : null}
    </>
  );
}
