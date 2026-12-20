import { useEffect, useMemo, useRef, useState } from 'react';
import { Bookmark, RefreshCw, Search, X } from 'lucide-react';
import { setTrialDraft } from './Composer.jsx';
import { call, getState, guard, openThread, refresh, setUi, toast } from '../store.js';
import { SkillReview } from './SkillReview.jsx';
import { RemoveSkillDialog } from './RemoveSkill.jsx';

const pageSize = 36;
const names = {
  'claude-code': 'Claude Code', codex: 'Codex', antigravity: 'Antigravity', copilot: 'GitHub Copilot'
};
const FAMILY_ORDER = ['claude', 'codex', 'gemini', 'copilot', 'other'];
const TASK_CHIPS = ['code review', 'testing', 'frontend', 'documents', 'git', 'data'];
const titleOrder = (a, b) => a.title.localeCompare(b.title);
const fold = text => String(text || '').normalize('NFKD').replace(/\p{M}/gu, '').toLowerCase();
const compatibility = item => item.compatibility === 'all' ? 'All models'
  : item.compatibility === 'unknown' ? 'Compatibility unspecified'
  : item.compatibility.map(id => names[id]).join(', ');
const installsText = count => `${count.toLocaleString()} install${count === 1 ? '' : 's'} on skills.sh`;
const isStarter = item => item.id.startsWith('orin:');
const isFeed = item => !item.market && !isStarter(item);
const isMarketId = id => id.startsWith('gh:') || id.startsWith('sh:');
const repoOf = item => {
  if (item.id.startsWith('gh:')) {
    const parts = item.id.slice(3).split('/');
    return parts.slice(0, 2).join('/');
  }
  if (item.id.startsWith('sh:')) {
    const parts = item.id.slice(3).split('/');
    return parts.slice(0, 2).join('/');
  }
  return item.url ? item.url.replace(/^https:\/\/github\.com\//, '') : '';
};
const folderOf = item => {
  if (item.source?.subdir) return item.source.subdir;
  if (item.id.startsWith('gh:')) {
    const parts = item.id.slice(3).split('/');
    return parts.slice(2).join('/');
  }
  return '';
};
const hasUpdate = item => item.installed && item.imported !== (item.revision ?? item.version);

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
  useEffect(() => {
    if (!active || !data?.market?.indexing) return;
    const timer = setTimeout(load, 3000);
    return () => clearTimeout(timer);
  }, [active, data, workspaceId]);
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
    <p className="muted">Official repositories are indexed automatically. Add a public GitHub catalog to browse more skills. Cached listings work offline.</p>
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

function CatalogDetails({ item, close, review, remove, reload, busy }) {
  const ref = useRef(null);
  const needsDetail = isMarketId(item.id);
  const [detail, setDetail] = useState(null);
  const [checking, setChecking] = useState(needsDetail);
  const [error, setError] = useState('');

  useEffect(() => { ref.current?.showModal(); }, []);

  useEffect(() => {
    if (!needsDetail) return;
    let live = true;
    setChecking(true);
    setError('');
    setDetail(null);
    call('skills:market-detail', item.id).then(
      result => {
        if (!live) return;
        setDetail(result);
        setChecking(false);
        if (item.id.startsWith('sh:')) reload?.();
      },
      problem => {
        if (!live) return;
        setError(String(problem?.message || problem).replace(/^Error invoking remote method '[^']+': (Error: )?/, ''));
        setChecking(false);
      }
    );
    return () => { live = false; };
  }, [item.id, needsDetail]);

  const current = detail?.listing || item;
  const repo = repoOf(current);
  const folder = folderOf(current);
  const locked = busy || checking || (needsDetail && (!detail || !!error));

  return <dialog ref={ref} className="dialog catalog-details" aria-labelledby="discover-detail-heading"
    onCancel={event => { event.preventDefault(); close(); }}>
    <header className="dialog-title" id="discover-detail-heading">{current.title}</header>
    {checking && <p className="muted">Checking GitHub…</p>}
    {error && <p className="hint warn" role="alert">{error}</p>}
    {current.description && <p>{current.description}</p>}
    <dl>
      <dt>Publisher</dt><dd>{current.publisher}</dd>
      {!current.market && <><dt>Models</dt><dd>{compatibility(current)}</dd></>}
      {current.requirements && <><dt>Requirements</dt><dd>{current.requirements}</dd></>}
      {current.license && <><dt>License</dt><dd>{current.license}</dd></>}
      {detail?.repo && <><dt>Stars</dt><dd>{detail.repo.stars.toLocaleString()}</dd></>}
      {typeof current.installs === 'number' && <><dt>Installs</dt><dd>{installsText(current.installs)}</dd></>}
      <dt>Source</dt><dd>{repo ? <><code>{repo}</code>{folder ? <> · <code>{folder}</code></> : null}</> : current.url ? <code>{current.url}</code> : 'Orin starter catalog'}</dd>
      {current.version && <><dt>{current.url ? 'Pinned commit' : 'Version'}</dt><dd><code>{current.url ? current.version.slice(0, 10) : current.version}</code></dd></>}
      {current.installed && <><dt>Installed as</dt><dd>{current.installed}</dd></>}
    </dl>
    {detail?.warnings?.map(w => <p className="hint warn" key={w}>{w}</p>)}
    <footer className="dialog-actions">
      <button className="btn" onClick={close}>Close</button>
      {current.installed && <button className="btn danger" disabled={busy} onClick={() => remove(current.installed)}>Remove</button>}
      {!current.installed && <button className="btn primary" disabled={locked} onClick={() => review(current, false)}>{busy ? 'Preparing…' : 'Review and install'}</button>}
      {!current.installed && <button className="btn" disabled={locked} onClick={() => review(current, true)}>Try once</button>}
      {hasUpdate(current) && <button className="btn primary" disabled={locked} onClick={() => review(current, false)}>{busy ? 'Preparing…' : 'Review update'}</button>}
    </footer>
  </dialog>;
}

export function DiscoverSkills({ workspaceId, active }) {
  const { data, error, load } = useCatalog(active, workspaceId);
  const [query, setQuery] = useState('');
  const [publisher, setPublisher] = useState('');
  const [group, setGroup] = useState('');
  const [from, setFrom] = useState('all');
  const [sort, setSort] = useState('relevance');
  const [saved, setSaved] = useState(false);
  const [limit, setLimit] = useState(pageSize);
  const [detail, setDetail] = useState(null);
  const [review, setReview] = useState(null);
  const [removing, setRemoving] = useState(null);
  const [busy, setBusy] = useState(false);
  const [refreshing, setRefreshing] = useState(false);
  const [searchResults, setSearchResults] = useState([]);
  const [searching, setSearching] = useState(false);
  const [searchError, setSearchError] = useState('');
  const reviewRequest = useRef(0);
  const searchRequest = useRef(0);
  const context = useRef({ workspaceId, active });
  context.current = { workspaceId, active };
  useEffect(() => () => { reviewRequest.current++; searchRequest.current++; }, []);

  useEffect(() => {
    const trimmed = query.trim();
    if (trimmed.length < 2) {
      searchRequest.current++;
      setSearchResults([]);
      setSearching(false);
      setSearchError('');
      return;
    }
    const id = ++searchRequest.current;
    setSearching(true);
    setSearchError('');
    const timer = setTimeout(() => {
      call('skills:market-search', trimmed).then(
        results => {
          if (searchRequest.current !== id) return;
          setSearchResults(Array.isArray(results) ? results : []);
          setSearching(false);
        },
        () => {
          if (searchRequest.current !== id) return;
          setSearchResults([]);
          setSearchError('Community search is unavailable.');
          setSearching(false);
        }
      );
    }, 350);
    return () => clearTimeout(timer);
  }, [query]);

  const installById = useMemo(() => {
    const map = new Map();
    for (const item of searchResults) {
      if (typeof item.installs === 'number') map.set(item.id, item.installs);
    }
    return map;
  }, [searchResults]);

  const catalogItems = useMemo(() => (data?.items || [])
    .filter(item => !item.id.startsWith('sh:'))
    .map(item => (installById.has(item.id) ? { ...item, installs: installById.get(item.id) } : item)), [data, installById]);

  const indexed = useMemo(() => catalogItems.map(item => ({
    item,
    title: fold(item.title),
    text: fold([item.title, item.name, item.description, item.publisher, item.group, item.category].join(' '))
  })), [catalogItems]);

  const sources = catalogItems.filter(item => (item.official || item.partner) && (from === 'all' || item.family === from));
  const publishers = [...new Set(sources.map(item => item.publisher))].sort();
  const groups = [...new Set(sources.filter(item => !publisher || publisher === item.publisher).map(item => item.group).filter(Boolean))].sort();
  const familyRank = item => {
    const idx = FAMILY_ORDER.indexOf(item.family);
    return idx >= 0 ? idx : FAMILY_ORDER.length;
  };

  const results = useMemo(() => {
    if (from === 'community') return [];
    const terms = fold(query.trim()).split(/\s+/).filter(Boolean);
    const filtered = indexed.filter(({ item, text }) => {
      if (publisher && publisher !== item.publisher) return false;
      if (group && group !== item.group) return false;
      if (saved && !item.saved) return false;
      if (from === 'all' && isStarter(item)) return false;
      if (FAMILY_ORDER.includes(from) && item.family !== from) return false;
      if (from === 'starter' && !isStarter(item)) return false;
      if (from === 'feeds' && !isFeed(item)) return false;
      return terms.every(term => text.includes(term));
    });
    const compare = (a, b) => {
      if (sort === 'name') return titleOrder(a.item, b.item);
      if (sort === 'installs') {
        const ai = typeof a.item.installs === 'number' ? a.item.installs : -1;
        const bi = typeof b.item.installs === 'number' ? b.item.installs : -1;
        return bi - ai || titleOrder(a.item, b.item);
      }
      if (terms.length) {
        const score = entry => terms.filter(term => entry.title.includes(term)).length;
        return score(b) - score(a) || titleOrder(a.item, b.item);
      }
      return familyRank(a.item) - familyRank(b.item) || titleOrder(a.item, b.item);
    };
    // Group only identical full folder trees. Keep every saved or installed path actionable.
    const seen = new Set();
    return filtered.sort(compare).map(({ item }) => item).filter(item => {
      if (!item.official || !item.revision || item.revision === item.version || item.saved || item.installed) return true;
      const key = JSON.stringify([item.publisher, item.revision]);
      if (seen.has(key)) return false;
      seen.add(key);
      return true;
    });
  }, [indexed, query, from, sort, saved, publisher, group]);

  const shownIds = useMemo(() => new Set(results.map(item => item.id)), [results]);
  const communityResults = useMemo(() => {
    if (publisher || group || (from !== 'all' && from !== 'community')) return [];
    const list = searchResults
      .filter(item => item.id.startsWith('sh:') && !shownIds.has(item.id) && (!saved || item.saved));
    if (sort === 'name') return [...list].sort(titleOrder);
    return [...list].sort((a, b) => (b.installs ?? -1) - (a.installs ?? -1) || titleOrder(a, b));
  }, [searchResults, shownIds, from, saved, sort, publisher, group]);

  function close() {
    reviewRequest.current++;
    setDetail(null);
    setBusy(false);
  }

  const refreshMarket = guard(async () => {
    setRefreshing(true);
    try {
      await call('skills:market-refresh');
      await load();
    } finally { setRefreshing(false); }
  });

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
  const market = data?.market;
  const hasFeeds = (data?.feeds?.length || 0) > 0;
  const chips = [
    ['all', 'All'],
    ['claude', 'Claude'],
    ['codex', 'Codex'],
    ['gemini', 'Gemini'],
    ['copilot', 'Copilot'],
    ['other', 'Other official'],
    ['community', 'Community'],
    ['starter', 'Orin starter'],
    ...(hasFeeds ? [['feeds', 'My catalogs']] : [])
  ];
  const trimmedQuery = query.trim();
  const showCommunity = from === 'community' || (from === 'all' && !publisher && !group && trimmedQuery.length >= 2);
  const sectionTitle = from === 'starter' ? 'Orin starter' : from === 'feeds' ? 'My catalogs' : 'Official';

  return <div className="library-scroll">
    <div className="my-skills skill-discover">
      <div className="skills-head">
        <h1>Discover</h1>
        <div className="collection-actions">
          <button className="btn" disabled={refreshing || market?.indexing} onClick={refreshMarket}><RefreshCw size={14} /> Refresh</button>
          <button className="btn" onClick={() => setUi({ settings: 'skills' })}>Catalog sources</button>
        </div>
      </div>
      <div className="discover-status">
        {market?.at && <span className="muted">Official listings updated {new Date(market.at).toLocaleDateString()}</span>}
        {market?.indexing && <span className="muted">Updating official listings… {market.completed}/{market.total}</span>}
      </div>
      {!!market?.errors?.length && <details className="hint warn">
        <summary>Some sources could not update. Showing available skills.</summary>
        {market.errors.map(entry => <p key={entry}>{entry}</p>)}
      </details>}
      {(error || data?.warning) && <p className="hint warn" role="alert">{error || data.warning}</p>}
      <div className="library-tools">
        <label className="skill-search"><Search size={15} />
          <input value={query} onChange={event => filter(setQuery, event.target.value)}
            aria-label="Search official and community skills" placeholder="Search official and community skills" />
          {query && <button aria-label="Clear catalog search" onClick={() => filter(setQuery, '')}><X size={14} /></button>}
        </label>
        <button className="btn" aria-pressed={saved} onClick={() => filter(setSaved, !saved)}><Bookmark size={15} /> Saved</button>
        <select aria-label="Sort catalog" value={sort} onChange={event => filter(setSort, event.target.value)}>
          <option value="relevance">Relevance</option>
          <option value="installs">Most installed</option>
          <option value="name">Name A–Z</option>
        </select>
      </div>
      {publishers.length > 0 && <div className="library-tools">
        <select aria-label="Publisher" value={publisher} onChange={e => { filter(setPublisher, e.target.value); setGroup(''); }}>
          <option value="">All publishers</option>
          {publishers.map(name => <option key={name}>{name}</option>)}
        </select>
        {groups.length > 0 && <select aria-label="Skill group" value={group} onChange={e => filter(setGroup, e.target.value)}>
          <option value="">All groups</option>
          {groups.map(name => <option key={name}>{name}</option>)}
        </select>}
      </div>}
      <div className="library-tabs discover-chips" role="group" aria-label="From">
        {chips.map(([id, label]) => (
          <button key={id} aria-pressed={from === id} onClick={() => { setPublisher(''); setGroup(''); filter(setFrom, id); }}>{label}</button>
        ))}
        <span className="grow" />
        <span role="status" className="muted">
          {data ? `${results.length + communityResults.length} skill${results.length + communityResults.length === 1 ? '' : 's'}` : 'Loading catalog…'}
        </span>
      </div>

      {from !== 'community' && <>
        {results.length > 0 && <h2 className="discover-section-title">{sectionTitle}</h2>}
        {data && !results.length && !showCommunity && <p className="library-empty">{saved ? 'No saved skills match these filters.' : 'No skills match these filters.'}</p>}
        <ul className="discover-grid">
          {results.slice(0, limit).map(item => {
            const sub = item.group ? `${item.publisher} · ${item.group}` : item.publisher;
            const actionLabel = item.installed ? (hasUpdate(item) ? 'Update' : 'Installed') : 'Get';
            return <li className="discover-card" key={item.id}>
              <div className="discover-card-top">
                {item.official ? <span className="discover-badge">Official</span> : <span />}
                <button className="icon-btn" aria-pressed={item.saved} aria-label={'Save ' + item.title} onClick={() => bookmark(item)}>
                  <Bookmark size={16} fill={item.saved ? 'currentColor' : 'none'} />
                </button>
              </div>
              <button className="discover-title" onClick={() => setDetail(item)}>{item.title}</button>
              <span className="discover-author">{sub}</span>
              <p>{item.description}</p>
              <div className="discover-card-foot">
                <span className="muted">{typeof item.installs === 'number' ? installsText(item.installs) : ''}</span>
                <button className="btn sm" onClick={() => setDetail(item)} aria-label={(item.installed ? 'Details for ' : 'Get ') + item.title}>
                  {actionLabel}
                </button>
              </div>
            </li>;
          })}
        </ul>
        {limit < results.length && <button className="btn discover-more" onClick={() => setLimit(limit + pageSize)}>Show more</button>}
      </>}

      {showCommunity && <section className="discover-community">
        <h2 className="discover-section-title">Community on skills.sh</h2>
        {trimmedQuery.length < 2 ? <>
          <p className="muted">Type at least 2 characters to search skills.sh.</p>
          <div className="library-tabs">
            {TASK_CHIPS.map(term => <button key={term} onClick={() => filter(setQuery, term)}>{term}</button>)}
          </div>
        </> : searchError ? (
          <p className="hint warn" role="alert">{searchError}</p>
        ) : searching ? (
          <p className="muted">Searching skills.sh…</p>
        ) : !communityResults.length ? (
          <p className="muted">No community skills matched.</p>
        ) : (
          <ul className="discover-grid">
            {communityResults.map(item => (
              <li className="discover-card" key={item.id}>
                <div className="discover-card-top">
                  <span />
                  {item.version ? (
                    <button className="icon-btn" aria-pressed={item.saved} aria-label={'Save ' + item.title} onClick={() => bookmark(item)}>
                      <Bookmark size={16} fill={item.saved ? 'currentColor' : 'none'} />
                    </button>
                  ) : null}
                </div>
                <button className="discover-title" onClick={() => setDetail(item)}>{item.title}</button>
                <span className="discover-author">{repoOf(item)}</span>
                <p />
                <div className="discover-card-foot">
                  <span className="muted">{typeof item.installs === 'number' ? installsText(item.installs) : ''}</span>
                  <button className="btn sm" onClick={() => setDetail(item)} aria-label={(item.installed ? 'Details for ' : 'Get ') + item.title}>
                    {item.installed ? 'Installed' : 'Get'}
                  </button>
                </div>
              </li>
            ))}
          </ul>
        )}
      </section>}

      {active && detail && (
        <CatalogDetails
          key={detail.id}
          item={detail}
          close={close}
          review={(resolved, trial) => stage(resolved, trial)}
          remove={name => { close(); setRemoving({ kind: 'library', name }); }}
          reload={load}
          busy={busy}
        />
      )}
      {active && removing && (
        <RemoveSkillDialog
          target={removing}
          workspaceId={workspaceId}
          onClose={() => { setRemoving(null); load(); }}
        />
      )}
      {active && review?.workspaceId === workspaceId && <SkillReview initial={review.item} workspaceId={workspaceId} share={data?.share} reload={load} onClose={() => setReview(null)} queueTrial={review.trial ? async (stageId, name) => {
        const queued = await call('skills:trial-queue', stageId, name, workspaceId, getState().ui.threadId);
        setTrialDraft(queued.threadId, queued);
        await refresh();
        await openThread(queued.threadId);
      } : null} />}
    </div>
  </div>;
}
