import { useEffect, useMemo, useRef, useState } from 'react';
import { Bookmark, Code2, FileText, FlaskConical, Layers, Layout, RefreshCw, Search, X } from 'lucide-react';
import { setTrialDraft } from './Composer.jsx';
import { call, getState, guard, openThread, refresh, setUi, toast } from '../store.js';
import { SkillReview } from './SkillReview.jsx';

const pageSize = 36;
const names = {
  'claude-code': 'Claude Code', codex: 'Codex', antigravity: 'Antigravity', copilot: 'GitHub Copilot'
};
const icons = { Development: Code2, Writing: FileText, Testing: FlaskConical, Design: Layout };
const titleOrder = (a, b) => a.title.localeCompare(b.title);
const fold = text => text.normalize('NFKD').replace(/\p{M}/gu, '').toLowerCase();
const compatibility = item => item.compatibility === 'all' ? 'All models'
  : item.compatibility === 'unknown' ? 'Compatibility unspecified'
  : item.compatibility.map(id => names[id]).join(', ');

function useCatalog(active, workspaceId) {
  const [data, setData] = useState(null);
  const [error, setError] = useState('');
  const request = useRef(0);
  async function load() {
    const id = ++request.current;
    try {
      const result = await call('skills:discover', workspaceId);
      if (id === request.current) { setData(result); setError(''); }
    } catch (problem) { if (id === request.current) setError(problem.message); }
  }
  useEffect(() => {
    if (!active) return;
    load();
    const unsubscribe = window.orin.on('skills-changed', load);
    return () => { request.current++; unsubscribe(); };
  }, [active, workspaceId]);
  return { data, error, load };
}

export function SkillCatalogSources() {
  const { data, error, load } = useCatalog(true);
  const [url, setUrl] = useState('');
  const [busy, setBusy] = useState(false);
  const change = guard(async (action, value) => {
    setBusy(true);
    try {
      const result = await call(action, value);
      if (action === 'skills:feed-add') setUrl('');
      if (result?.errors.length) toast('Kept cached listings for ' + result.errors.join(', '));
      else if (action === 'skills:feed-refresh') toast('Catalogs refreshed.');
      await load();
    } finally { setBusy(false); }
  });
  return <section className="catalog-sources">
    <h3>Discover sources</h3>
    <p className="muted">The Orin starter catalog is bundled. Add a public GitHub catalog to browse more skills. Cached listings work offline.</p>
    {error && <p role="alert">{error}</p>}
    <form onSubmit={event => { event.preventDefault(); change('skills:feed-add', url); }}>
      <label className="skill-search"><input type="url" value={url} onChange={event => setUrl(event.target.value)}
        placeholder="https://raw.githubusercontent.com/…" aria-label="Catalog URL" required /></label>
      <button className="btn" disabled={busy || !url.trim()}>Add catalog</button>
    </form>
    {data?.feeds.map(feed => <div className="catalog-source" key={feed.url}>
      <div><strong>{feed.name}</strong><div className="muted">{feed.count} listings · {new Date(feed.at).toLocaleDateString()}</div></div>
      <div className="collection-actions">
        <button className="btn sm" disabled={busy} onClick={() => change('skills:feed-refresh', feed.url)}>Refresh</button>
        <button className="btn sm" disabled={busy} onClick={() => change('skills:feed-remove', feed.url)}>Remove source</button>
      </div>
    </div>)}
    {!!data?.feeds.length && <button className="btn" disabled={busy} onClick={() => change('skills:feed-refresh')}><RefreshCw size={14} /> Refresh catalogs</button>}
    <details>
      <summary>Catalog format</summary>
      <p>Use a JSON object with <code>version</code> set to 1, a catalog <code>name</code> and a <code>skills</code> array. Each listing has a unique <code>id</code>, the skill folder <code>name</code>, <code>title</code>, <code>description</code>, <code>category</code>, <code>publisher</code> and a GitHub <code>url</code> pointing to a full commit and skill folder. Optional fields include <code>keywords</code>, <code>requirements</code>, <code>license</code> and <code>compatibility</code>.</p>
    </details>
  </section>;
}

function CatalogDetails({ item, close, review, busy }) {
  const ref = useRef(null);
  useEffect(() => { ref.current.showModal(); }, []);
  return <dialog ref={ref} className="dialog catalog-details" aria-labelledby="discover-detail-heading"
    onCancel={event => { event.preventDefault(); close(); }}>
    <header className="dialog-title" id="discover-detail-heading">{item.title}</header>
    <p>{item.description}</p>
    <dl>
      <dt>Publisher</dt><dd>{item.publisher}</dd>
      <dt>Category</dt><dd>{item.category}</dd>
      <dt>Models</dt><dd>{compatibility(item)}</dd>
      {item.requirements && <><dt>Requirements</dt><dd>{item.requirements}</dd></>}
      {item.license && <><dt>License</dt><dd>{item.license}</dd></>}
      <dt>Source</dt><dd>{item.url ? <code>{item.url}</code> : 'Orin starter catalog'}</dd>
      <dt>{item.url ? 'Pinned commit' : 'Version'}</dt><dd><code>{item.version}</code></dd>
      {item.installed && <><dt>Installed as</dt><dd>{item.installed}</dd></>}
    </dl>
    <footer className="dialog-actions">
      <button className="btn" onClick={close}>Close</button>
      {!item.installed && <button className="btn primary" disabled={busy} onClick={() => review(false)}>{busy ? 'Preparing…' : 'Review and install'}</button>}
      {!item.installed && <button className="btn" disabled={busy} onClick={() => review(true)}>Try once</button>}
      {item.installed && item.imported !== item.version && <button className="btn primary" disabled={busy} onClick={() => review(false)}>{busy ? 'Preparing…' : 'Review update'}</button>}
    </footer>
  </dialog>;
}

export function DiscoverSkills({ workspaceId, active }) {
  const { data, error, load } = useCatalog(active, workspaceId);
  const [query, setQuery] = useState('');
  const [category, setCategory] = useState('');
  const [model, setModel] = useState('');
  const [source, setSource] = useState('');
  const [sort, setSort] = useState('featured');
  const [saved, setSaved] = useState(false);
  const [limit, setLimit] = useState(pageSize);
  const [detail, setDetail] = useState(null);
  const [review, setReview] = useState(null);
  const [busy, setBusy] = useState(false);
  const reviewRequest = useRef(0);
  const context = useRef({ workspaceId, active });
  context.current = { workspaceId, active };
  useEffect(() => () => { reviewRequest.current++; }, []);
  const indexed = useMemo(() => (data?.items || []).map(item => ({
    item, title: fold(item.title), text: fold([item.title, item.name, item.category, item.description, item.keywords, item.publisher].join(' '))
  })), [data]);
  const categories = useMemo(() => [...new Set(indexed.map(({ item }) => item.category))].sort(), [indexed]);
  const sources = useMemo(() => [...new Set(indexed.map(({ item }) => item.feed).filter(Boolean))].sort(), [indexed]);
  const reasons = useMemo(() => new Map(data?.signals?.map(({ category, files }) => [category, files]) || []), [data]);
  const results = useMemo(() => {
    const terms = fold(query.trim()).split(/\s+/).filter(Boolean);
    const found = indexed.filter(({ item, text }) =>
      (!category || item.category === category) &&
      (!source || (source === 'starter' ? !item.feed : 'feed:' + item.feed === source)) &&
      (!saved || item.saved) &&
      (!model || item.compatibility === model || (Array.isArray(item.compatibility) && item.compatibility.includes(model)) ||
        (names[model] && item.compatibility === 'all')) &&
      terms.every(term => text.includes(term)));
    if (sort === 'name') found.sort((a, b) => titleOrder(a.item, b.item));
    else if (terms.length) {
      const score = entry => terms.filter(term => entry.title.includes(term)).length;
      found.sort((a, b) => score(b) - score(a));
    }
    else found.sort((a, b) => (reasons.get(b.item.category)?.length || 0) - (reasons.get(a.item.category)?.length || 0));
    return found.map(({ item }) => item);
  }, [indexed, query, category, source, model, sort, saved, reasons]);

  function close() {
    reviewRequest.current++;
    setDetail(null);
    setBusy(false);
  }

  const stage = guard(async (item, trial) => {
    const id = ++reviewRequest.current;
    setBusy(true);
    try {
      const result = await call('skills:catalog-review', item.id, item.version);
      const current = context.current;
      if (reviewRequest.current !== id || !current.active || current.workspaceId !== workspaceId) {
        await call('skills:discard', result.stageId);
        return;
      }
      setReview({ item: result, workspaceId, trial });
      setDetail(null);
    } finally { if (id === reviewRequest.current) setBusy(false); }
  });
  const bookmark = guard(async item => {
    await call('skills:bookmark', item.id, !item.saved);
    await load();
  });
  const filter = (setter, value) => { setter(value); setLimit(pageSize); };
  const currentDetail = active && detail && data?.items.find(item => item.id === detail);
  return <div className="library-scroll">
    <div className="my-skills skill-discover">
      <div className="skills-head">
        <h1>Discover</h1>
        <button className="btn" onClick={() => setUi({ settings: 'skills' })}>Catalog sources</button>
      </div>
      <p className="discover-summary">Find skills by task and choose where to use them.</p>
      <div className="library-tools">
        <label className="skill-search"><Search size={15} /><input value={query} onChange={event => filter(setQuery, event.target.value)}
          aria-label="Search catalog" placeholder="Try code review, writing or API design" />
          {query && <button aria-label="Clear catalog search" onClick={() => filter(setQuery, '')}><X size={14} /></button>}
        </label>
        <button className="btn" aria-pressed={saved} onClick={() => filter(setSaved, !saved)}><Bookmark size={15} /> Saved</button>
      </div>
      <div className="library-tools discover-filters">
        <select aria-label="Category" value={category} onChange={event => filter(setCategory, event.target.value)}>
          <option value="">All categories</option>{categories.map(name => <option key={name}>{name}</option>)}
        </select>
        <select aria-label="Model compatibility" value={model} onChange={event => filter(setModel, event.target.value)}>
          <option value="">Any compatibility</option><option value="all">All models</option>
          {Object.entries(names).map(([id, name]) => <option key={id} value={id}>{name}</option>)}
          <option value="unknown">Unspecified</option>
        </select>
        <select aria-label="Catalog source" value={source} onChange={event => filter(setSource, event.target.value)}>
          <option value="">All sources</option><option value="starter">Orin starter catalog</option>
          {sources.map(name => <option key={name} value={'feed:' + name}>{name}</option>)}
        </select>
        <select aria-label="Sort catalog" value={sort} onChange={event => filter(setSort, event.target.value)}>
          <option value="featured">Recommended</option><option value="name">Name A–Z</option>
        </select>
        <span className="grow" /><span role="status" className="muted">{data ? results.length + (results.length === 1 ? ' skill' : ' skills') : 'Loading catalog…'}</span>
      </div>
      {!query.trim() && sort === 'featured' && reasons.size > 0 &&
        <p className="discover-summary">Suggested categories use file names at the workspace root.</p>}
      {(error || data?.warning) && <p className="hint warn" role="alert">{error || data.warning}</p>}
      {data && !results.length && <p className="library-empty">{saved ? 'No saved skills match these filters.' : 'No skills match these filters.'}</p>}
      <ul className="discover-grid">
        {results.slice(0, limit).map(item => {
          const Icon = Object.hasOwn(icons, item.category) ? icons[item.category] : Layers;
          return <li className="discover-card" key={item.id}>
            <div className="discover-card-top"><span className="discover-icon"><Icon size={18} /></span>
              <button className="icon-btn" aria-pressed={item.saved} aria-label={'Save ' + item.title} onClick={() => bookmark(item)}><Bookmark size={16} fill={item.saved ? 'currentColor' : 'none'} /></button>
            </div>
            <button className="discover-title" onClick={() => setDetail(item.id)}>{item.title}</button>
            <span className="discover-author">{item.publisher} · {item.category}</span>
            {!query.trim() && sort === 'featured' && reasons.has(item.category) && <span className="discover-reason"
              title={reasons.get(item.category).join(', ')}>Matches {reasons.get(item.category)[0]}</span>}
            <p>{item.description}</p>
            <div className="discover-card-foot"><span className="muted">{compatibility(item)}</span>
              <button className="btn sm" onClick={() => setDetail(item.id)} aria-label={(item.installed ? 'Details for ' : 'Get ') + item.title}>
                {item.installed ? item.imported !== item.version ? 'Update' : 'Installed' : 'Get'}
              </button>
            </div>
          </li>;
        })}
      </ul>
      {limit < results.length && <button className="btn discover-more" onClick={() => setLimit(limit + pageSize)}>Show more</button>}
      {currentDetail && <CatalogDetails key={currentDetail.id} item={currentDetail} close={close} review={trial => stage(currentDetail, trial)} busy={busy} />}
      {active && review?.workspaceId === workspaceId && <SkillReview initial={review.item} workspaceId={workspaceId} share={data?.share} reload={load} onClose={() => setReview(null)} queueTrial={review.trial ? async (stageId, name) => {
        const queued = await call('skills:trial-queue', stageId, name, workspaceId, getState().ui.threadId);
        setTrialDraft(queued.threadId, queued);
        await refresh();
        await openThread(queued.threadId);
      } : null} />}
    </div>
  </div>;
}
