import { useEffect, useMemo, useRef, useState } from 'react';
import { ExternalLink, Flag, Plus, RefreshCw, Search, ThumbsUp } from 'lucide-react';
import { call, guard, setUi, toast } from '../store.js';
import { SkillReview } from './SkillReview.jsx';

const categories = ['Development', 'Design', 'Testing', 'Writing', 'Research', 'Data', 'Planning', 'Other'];
const modelNames = { 'claude-code': 'Claude Code', codex: 'Codex', antigravity: 'Antigravity', copilot: 'GitHub Copilot' };
const compatibilityLabel = compatibility => compatibility === 'all' ? 'All models' :
  compatibility === 'unknown' ? 'Compatibility unspecified' : compatibility.map(id => modelNames[id]).join(', ');

function useDialog() {
  const ref = useRef(null);
  useEffect(() => {
    const dialog = ref.current;
    dialog.showModal();
    return () => dialog.close();
  }, []);
  return ref;
}

function Submission({ close, published }) {
  const ref = useDialog();
  const [fields, setFields] = useState({ url: '', title: '', description: '', category: 'Development', compatibility: 'unknown' });
  const [preview, setPreview] = useState(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const change = (key, value) => setFields(current => ({ ...current, [key]: value }));
  const submit = async event => {
    event.preventDefault();
    setError('');
    setBusy(true);
    try {
      if (!preview) setPreview(await call('skill-community:prepare', fields));
      else {
        const url = await call('skill-community:publish', preview.id);
        published(url);
      }
    } catch (failure) {
      setError(failure.message.replace(/^Error invoking remote method '[^']+': (Error: )?/, ''));
      if (preview) setPreview(null);
    } finally { setBusy(false); }
  };
  return <dialog ref={ref} className="dialog community-dialog" aria-labelledby="community-submit" onCancel={event => { event.preventDefault(); if (!busy) close(); }}>
    <form onSubmit={submit}>
      <header className="dialog-title" id="community-submit">{preview ? 'Review public submission' : 'Submit a community skill'}</header>
      {preview ? <>
        <p>Post a public issue to <strong>{preview.repository}</strong> as <strong>@{preview.login}</strong>. The listing appears after moderation.</p>
        <div className="community-preview"><strong>{preview.title}</strong><pre>{preview.body}</pre></div>
      </> : <>
        <p>Share a public GitHub skill folder. Orin pins its commit and previews the issue before posting.</p>
        <label>GitHub repository or skill folder URL
          <input required type="url" aria-label="Community skill URL" value={fields.url} maxLength={1100} onChange={event => change('url', event.target.value)} /></label>
        <label>Title<input required value={fields.title} minLength={3} maxLength={120} onChange={event => change('title', event.target.value)} /></label>
        <label>Description<textarea required value={fields.description} minLength={12} maxLength={500} rows={3} onChange={event => change('description', event.target.value)} /></label>
        <div className="community-fields">
          <label>Category<select value={fields.category} onChange={event => change('category', event.target.value)}>{categories.map(item => <option key={item}>{item}</option>)}</select></label>
          <label>Model compatibility<select value={Array.isArray(fields.compatibility) ? fields.compatibility[0] : fields.compatibility}
            onChange={event => change('compatibility', Object.hasOwn(modelNames, event.target.value) ? [event.target.value] : event.target.value)}>
            <option value="unknown">Unspecified</option><option value="all">All models</option>
            {Object.entries(modelNames).map(([id, name]) => <option value={id} key={id}>{name}</option>)}
          </select></label>
        </div>
      </>}
      {error && <p className="hint warn" role="alert">{error}</p>}
      <footer className="dialog-actions">
        <button className="btn" type="button" disabled={busy} onClick={close}>Cancel</button>
        {preview && <button className="btn" type="button" disabled={busy} onClick={() => setPreview(null)}>Edit</button>}
        <button className="btn primary" disabled={busy}>{busy ? 'Working…' : preview ? 'Post public issue' : 'Preview submission'}</button>
      </footer>
    </form>
  </dialog>;
}

function ListingDetails({ item, close, review, react, busy }) {
  const ref = useDialog();
  const [confirmation, setConfirmation] = useState(null);
  const labels = { like: 'Like this skill', unlike: 'Remove your like', report: 'Report this skill' };
  const date = item.repositoryCreated ? new Date(item.repositoryCreated).toLocaleDateString() : '';
  return <dialog ref={ref} className="dialog community-dialog" aria-labelledby="community-detail" onCancel={event => { event.preventDefault(); if (!busy) close(); }}>
    <header className="dialog-title" id="community-detail">{item.title}</header>
    <p>{item.description}</p>
    <dl>
      <dt>Submitted by</dt><dd>@{item.author}</dd>
      <dt>Models</dt><dd>{compatibilityLabel(item.compatibility)}</dd>
      <dt>Source</dt><dd><button className="community-link" onClick={guard(() => call('github:open', item.url))}>{item.url}</button></dd>
      {item.stars != null && <><dt>Repository</dt><dd>{item.stars.toLocaleString()} stars{date ? ' · Since ' + date : ''}</dd></>}
    </dl>
    <div className="community-actions">
      <button className="btn sm" disabled={busy} onClick={() => setConfirmation('like')}><ThumbsUp size={13} /> Like · {item.likes}</button>
      <button className="btn sm" disabled={busy} onClick={() => setConfirmation('unlike')}>Remove my like</button>
      <button className="btn sm" disabled={busy} onClick={() => setConfirmation('report')}><Flag size={13} /> Report</button>
      <button className="btn sm" onClick={guard(() => call('github:open', item.issueUrl))}><ExternalLink size={13} /> GitHub issue</button>
    </div>
    {confirmation && <section className="community-confirm" aria-label={labels[confirmation]}>
      <p>{confirmation === 'report' ? 'Post a public thumbs-down reaction and hide this listing on this Mac?' :
        'Update your public reaction using the active GitHub CLI account?'}</p>
      <div className="community-actions">
        <button className="btn sm" onClick={() => setConfirmation(null)}>Cancel reaction</button>
        <button className="btn sm primary" disabled={busy} onClick={() => {
          react(item, confirmation);
          setConfirmation(null);
        }}>{labels[confirmation]}</button>
      </div>
    </section>}
    <footer className="dialog-actions">
      <button className="btn" disabled={busy} onClick={close}>Close</button>
      {(!item.installed || item.update) && <button className="btn primary" disabled={busy} onClick={() => review(item)}>
        {busy ? 'Working…' : item.update ? 'Review update' : 'Review and install'}
      </button>}
    </footer>
  </dialog>;
}

export function SkillCommunityPage({ workspaceId }) {
  const [data, setData] = useState(null);
  const [error, setError] = useState('');
  const [query, setQuery] = useState('');
  const [category, setCategory] = useState('');
  const [order, setOrder] = useState('liked');
  const [sending, setSending] = useState(false);
  const [selected, select] = useState(null);
  const [review, setReview] = useState(null);
  const [upstream, setUpstream] = useState(null);
  const [upstreamError, setUpstreamError] = useState('');
  const [notice, setNotice] = useState('');
  const [busy, setBusy] = useState(false);
  const [limit, setLimit] = useState(36);
  const live = useRef(false);
  const generation = useRef(0);

  const load = async (refresh = false) => {
    const id = ++generation.current;
    try {
      const next = await call('skill-community:list', refresh);
      if (live.current && generation.current === id) { setData(next); setError(next.error || ''); }
    } catch (failure) {
      if (live.current && generation.current === id) setError(failure.message);
    }
  };

  useEffect(() => {
    live.current = true;
    load();
    const off = window.orin.on('skills-changed', () => load());
    return () => { live.current = false; generation.current++; off(); };
  }, []);
  useEffect(() => {
    const stageId = review?.stageId;
    return () => { if (stageId) call('skills:discard', stageId).catch(() => {}); };
  }, [review?.stageId]);

  const rows = useMemo(() => {
    const text = query.trim().toLowerCase();
    const result = (data?.items || []).filter(item => (!category || item.category === category) &&
      (!text || [item.title, item.description, item.author, item.name].join(' ').toLowerCase().includes(text)));
    return order === 'new' ? result.sort((a, b) => b.created.localeCompare(a.created)) : result;
  }, [data, query, category, order]);
  const groups = [...new Set((data?.items || []).map(item => item.category))].sort();
  const item = data?.items.find(row => row.number === selected);

  const stage = guard(async (action, ...args) => {
    setBusy(true);
    try {
      const staged = await call(action, ...args);
      if (live.current) { setReview(staged); select(null); }
      else await call('skills:discard', staged.stageId);
    } finally { if (live.current) setBusy(false); }
  });
  const browseUpstream = async () => {
    setBusy(true);
    setUpstreamError('');
    try {
      const index = await call('skill-community:upstream');
      if (live.current) setUpstream(index);
    } catch (failure) {
      if (live.current) setUpstreamError(failure.message);
    } finally { if (live.current) setBusy(false); }
  };
  const react = guard(async (listing, action) => {
    setBusy(true);
    // Loads that started before the reaction return the older index: cancel them.
    generation.current++;
    try {
      const next = await call('skill-community:react', listing.number, action);
      // The reply is read from GitHub after the change, so it is the newest index. A load that started meanwhile
      // (a skills-changed event) can return the older cache: cancel it and keep this reply.
      generation.current++;
      if (live.current) { setData(next); setError(next.error || ''); }
      if (action === 'report') select(null);
      toast(action === 'report' ? 'Reported and hidden on this Mac.' : 'GitHub reaction updated.');
    } finally { if (live.current) setBusy(false); }
  });

  return <div className="library-scroll">
    <div className="my-skills skill-community">
      <div className="skills-head"><h1>Community</h1>
        <button className="btn primary" onClick={() => setSending(true)}><Plus size={15} />Submit a skill</button>
      </div>
      <p className="muted">Browse public skills submitted through GitHub. Each installation opens a review of the pinned files.</p>
      {notice && <p role="status">Submitted for moderation. <button className="community-link" onClick={guard(() => call('github:open', notice))}>View your public issue</button></p>}
      <div className="library-tools">
        <label className="skill-search"><Search size={15} /><input aria-label="Search community skills" value={query}
          placeholder="Search skills or authors" onChange={event => { setQuery(event.target.value); setLimit(36); }} /></label>
        <button className="btn" disabled={busy} onClick={async () => { setBusy(true); await load(true); if (live.current) setBusy(false); }}><RefreshCw size={14} />Refresh</button>
      </div>
      <div className="library-tools community-filters">
        <select aria-label="Community category" value={category} onChange={event => { setCategory(event.target.value); setLimit(36); }}>
          <option value="">All categories</option>{groups.map(group => <option key={group}>{group}</option>)}
        </select>
        <select aria-label="Sort community skills" value={order} onChange={event => { setOrder(event.target.value); setLimit(36); }}>
          <option value="liked">Most liked</option><option value="new">Newest</option>
        </select>
        <span role="status" className="muted">{data ? rows.length + (rows.length === 1 ? ' skill' : ' skills') : 'Loading community skills…'}</span>
      </div>
      {error && <p className="hint warn" role="alert">{data?.cachedAt ? 'Showing the cached index. ' : ''}{error}</p>}
      {data?.truncated && <p className="muted">Showing results from the latest 500 GitHub issues.</p>}
      {data && !rows.length && !error && <p className="library-empty">{query || category ? 'No community skills match these filters.' : 'No approved community listings yet.'}</p>}
      <ul className="discover-grid">
        {rows.slice(0, limit).map(row => <li className="discover-card" key={row.number}>
          <div className="discover-card-top"><span className="discover-author">@{row.author} · {row.category}</span>{row.recent && <span className="badge">New</span>}</div>
          <button className="discover-title" onClick={() => select(row.number)}>{row.title}</button>
          <p>{row.description}</p>
          <div className="discover-card-foot"><span className="muted">{compatibilityLabel(row.compatibility)} · {row.likes.toLocaleString()} likes</span>
            <button className="btn sm" aria-label={'View community skill ' + row.title} onClick={() => select(row.number)}>
              {row.installed ? row.update ? 'Update' : 'Installed' : 'View'}
            </button></div>
        </li>)}
      </ul>
      {rows.length > limit && <button className="btn discover-more" onClick={() => setLimit(limit + 36)}>Show more</button>}
      <section className="community-sources">
        <h2>Other skill sources</h2>
        <div className="community-actions">
          <button className="btn" onClick={() => setUi({ skillsTab: 'discover' })}>Browse Discover</button>
          <button className="btn" onClick={() => setUi({ settings: 'skills' })}>Manage catalog feeds</button>
          <button className="btn" disabled={busy} onClick={browseUpstream}><ExternalLink size={14} /> Browse Anthropic skills</button>
        </div>
        {data?.feeds?.length > 0 && <p className="muted">Configured feeds · {data.feeds.map(feed => feed.name).join(', ')}</p>}
        {upstreamError && <p className="hint warn" role="alert">{upstreamError}</p>}
        {upstream && <div className="community-upstream">
          <strong>Anthropic public skills</strong>
          <p className="muted">Pinned at <code>{upstream.commit.slice(0, 10)}</code>. License and requirements vary by skill.</p>
          <ul className="diagnostic-rows">
            {upstream.names.map(name => <li key={name}><div>{name}</div>
              <button className="btn sm" disabled={busy} onClick={() => stage('skill-community:upstream-review', name, upstream.commit)}>Review source</button>
            </li>)}
          </ul>
        </div>}
        <p className="muted">Import marketplace files or a GitHub folder from My Skills → Add skill.</p>
      </section>
      {sending && <Submission close={() => setSending(false)} published={url => { setNotice(url); setSending(false); }} />}
      {item && <ListingDetails key={item.number} item={item} close={() => select(null)} review={listing => stage('skill-community:review', listing.number, listing.url)} react={react} busy={busy} />}
      {review && <SkillReview key={review.stageId} initial={review} workspaceId={workspaceId} share={data?.share} reload={() => load()} onClose={() => setReview(null)} />}
    </div>
  </div>;
}
