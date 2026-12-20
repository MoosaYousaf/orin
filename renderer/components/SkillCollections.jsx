import { useEffect, useMemo, useRef, useState } from 'react';
import { Layers, PackagePlus, Plus, Search } from 'lucide-react';
import { askConfirm, call, guard, setUi, toast } from '../store.js';
import { SkillReview } from './SkillReview.jsx';

const empty = { title: '', members: [] };
const memberKey = member => member.skillId ? 'skill:' + member.skillId : 'catalog:' + member.catalogId;

function CollectionEditor({ collection, data, onSave, onCancel, busy }) {
  const [title, setTitle] = useState(collection.title);
  const [members, setMembers] = useState(collection.members);
  const [query, setQuery] = useState('');
  const [limit, setLimit] = useState(30);
  const choices = useMemo(() => [
    ...data.library.map(skill => ({ ref: { skillId: skill.id }, title: skill.name, hint: 'Installed' })),
    ...data.listings.filter(item => !item.installed || collection.members.some(ref => ref.catalogId === item.id))
      .map(item => ({ ref: { catalogId: item.id }, title: item.title, hint: 'Discover' }))
  ].sort((a, b) => a.title.localeCompare(b.title)), [data, collection.members]);
  const selected = new Map(members.map(member => [memberKey(member), member]));
  const available = new Set(choices.map(choice => memberKey(choice.ref)));
  const results = choices.filter(choice => choice.title.toLowerCase().includes(query.trim().toLowerCase()));
  const toggle = ref => {
    const key = memberKey(ref);
    setMembers(selected.has(key) ? members.filter(member => memberKey(member) !== key) : [...members, ref]);
  };
  return <form className="collection-editor" onSubmit={event => { event.preventDefault(); onSave({ id: collection.id, title, members }); }}>
    <label>Collection name<input value={title} maxLength={80} required onChange={event => setTitle(event.target.value)} /></label>
    <label className="skill-search"><Search size={14} /><input aria-label="Find skills for collection" placeholder="Find skills"
      value={query} onChange={event => { setQuery(event.target.value); setLimit(30); }} /></label>
    <p className="muted">{members.length} selected · {results.length} matches</p>
    <div className="collection-choices">
      {members.filter(ref => !available.has(memberKey(ref))).map(ref => <label key={memberKey(ref)}>
        <input type="checkbox" checked onChange={() => toggle(ref)} />Unavailable skill
      </label>)}
      {results.slice(0, limit).map(({ ref, title, hint }) => <label key={memberKey(ref)}>
        <input type="checkbox" checked={selected.has(memberKey(ref))} onChange={() => toggle(ref)} />
        {title} <span className="muted">{hint}</span>
      </label>)}
    </div>
    {limit < results.length && <button type="button" className="btn sm" onClick={() => setLimit(limit + 30)}>Show more</button>}
    <div className="collection-actions">
      <button type="button" className="btn" onClick={onCancel}>Cancel</button>
      <button className="btn primary" disabled={busy || !title.trim()}>Save collection</button>
    </div>
  </form>;
}

function VariantEditor({ group, data, onSave, onCancel, busy }) {
  const [title, setTitle] = useState(group.title);
  const [members, setMembers] = useState(group.members);
  const [preferred, setPreferred] = useState(group.preferred || '');
  const [query, setQuery] = useState('');
  const used = new Set(data.variants.filter(other => other.id !== group.id).flatMap(other => other.members));
  const available = data.library.filter(skill => !used.has(skill.id));
  return <form className="collection-editor" onSubmit={event => { event.preventDefault(); onSave({ id: group.id, title, members, preferred }); }}>
    <label>Skill group name<input value={title} maxLength={80} required onChange={event => setTitle(event.target.value)} /></label>
    <label className="skill-search"><Search size={14} /><input aria-label="Find installed variants" placeholder="Find installed skills"
      value={query} onChange={event => setQuery(event.target.value)} /></label>
    <div className="collection-choices variant-choices">
      {available.filter(skill => skill.name.toLowerCase().includes(query.trim().toLowerCase())).map(skill => <label key={skill.id}>
        <input type="checkbox" checked={members.includes(skill.id)} onChange={event => {
          const on = event.target.checked;
          setMembers(on ? [...members, skill.id] : members.filter(id => id !== skill.id));
          if (!on && preferred === skill.id) setPreferred('');
        }} />{skill.name} <span className="muted">{Array.isArray(skill.compatibility) || skill.models !== 'all' ? 'Selected models' : 'All models'}</span>
      </label>)}
    </div>
    <label>Preferred version
      <select value={preferred} onChange={event => setPreferred(event.target.value)}>
        <option value="">Choose automatically</option>
        {available.filter(skill => members.includes(skill.id)).map(skill => <option key={skill.id} value={skill.id}>{skill.name}</option>)}
      </select>
    </label>
    <p className="muted">Orin uses the preferred version where eligible. Otherwise it favors the most specific model match. Each version keeps its own scope and settings.</p>
    <div className="collection-actions">
      <button type="button" className="btn" onClick={onCancel}>Cancel</button>
      <button className="btn primary" disabled={busy || members.length < 2 || !title.trim()}>Save variants</button>
    </div>
  </form>;
}

export function SkillCollections({ workspaceId }) {
  const [data, setData] = useState(null);
  const [editor, setEditor] = useState(null);
  const [variant, setVariant] = useState(null);
  const [busy, setBusy] = useState(false);
  const [batch, setBatch] = useState(null);
  const [review, setReview] = useState(null);
  const [failure, setFailure] = useState('');
  const mounted = useRef(false);
  const revision = useRef(0);
  const load = async () => {
    const request = ++revision.current;
    const view = await call('skills:collections');
    if (mounted.current && request === revision.current) setData(view);
  };
  useEffect(() => {
    mounted.current = true;
    const refresh = () => load().catch(toast);
    refresh();
    const unsubscribe = window.orin.on('skills-changed', refresh);
    return () => { mounted.current = false; revision.current++; unsubscribe(); };
  }, []);
  useEffect(() => {
    const stageId = review?.stageId;
    return () => { if (stageId) call('skills:discard', stageId).catch(() => {}); };
  }, [review?.stageId]);
  const current = batch?.items[batch.index];

  const save = guard(async (action, value) => {
    setBusy(true);
    try {
      await call(action, value);
      setEditor(null);
      setVariant(null);
      await load();
    } finally { setBusy(false); }
  });

  const remove = guard(async (entry, group) => {
    if (!await askConfirm({
      title: group ? 'Unlink these variants?' : 'Delete this collection?',
      message: group ? 'Each version remains installed with its own settings and can appear separately.'
        : 'This removes the collection. Its skills stay in My Skills.',
      confirmLabel: group ? 'Unlink' : 'Delete collection'
    })) return;
    await save(group ? 'skills:variants-remove' : 'skills:collection-delete', entry.id);
  });

  const begin = (collection, items) => {
    const missing = items.filter(item => !item.installation && item.catalog);
    if (!missing.length) return;
    setFailure('');
    setBatch({ title: collection.title, items: missing, index: 0, installed: 0 });
  };

  const next = installed => {
    setFailure('');
    setReview(null);
    const done = batch.installed + Number(!!installed);
    if (batch.index + 1 >= batch.items.length) {
      setBatch(null);
      toast(done ? `Installed ${done} of ${batch.items.length} skills.` : 'Finished reviewing. No skills installed.');
    } else setBatch({ ...batch, index: batch.index + 1, installed: done });
  };

  const prepare = async () => {
    if (!current || busy) return;
    setBusy(true);
    setFailure('');
    try {
      const staged = await call('skills:collection-review', current.catalog.id, current.catalog.version);
      if (mounted.current) setReview(staged);
      else await call('skills:discard', staged.stageId);
    } catch (error) {
      if (mounted.current) setFailure(error.message.replace(/^Error invoking remote method '[^']+': (Error: )?/, ''));
    } finally {
      if (mounted.current) setBusy(false);
    }
  };

  if (!data) return <p className="pad">Loading collections…</p>;
  return <div className="library-scroll">
    <div className="my-skills collections-page">
      <div className="skills-head">
        <h1>Collections</h1>
        <button className="btn primary" onClick={() => { setEditor(empty); setVariant(null); }}><Plus size={15} />New collection</button>
      </div>
      {editor && <CollectionEditor key={editor.id || 'new'} collection={editor} data={data} busy={busy}
        onSave={value => save('skills:collection-save', value)} onCancel={() => setEditor(null)} />}
      {batch && <section className="collection-batch" aria-label="Collection install progress">
        <strong>{batch.title} · {batch.index + 1} of {batch.items.length}</strong>
        <p>{current.title}</p>
        {failure && <p className="hint warn" role="alert">{failure}</p>}
        <div className="collection-actions">
          <button className="btn primary" disabled={busy || !!review} onClick={prepare}>{busy ? 'Preparing…' : 'Review skill'}</button>
          <button className="btn" disabled={busy || !!review} onClick={() => next(false)}>Skip skill</button>
          <button className="btn" disabled={busy || !!review} onClick={() => { toast(`Installed ${batch.installed} skills.`); setBatch(null); }}>Finish batch</button>
        </div>
      </section>}
      {review && <SkillReview key={review.stageId} initial={review} workspaceId={workspaceId} share={data.share} reload={load}
        onClose={() => next(false)} advance={next} cancelLabel="Skip this skill" />}
      <ul className="collection-list">
        {data.collections.map(collection => {
          const missing = collection.items.filter(item => !item.installation && item.catalog).length;
          return <li className="collection-card" key={collection.id}>
            <div className="collection-heading">
              <span className="discover-icon"><Layers size={17} /></span>
              <div><h2>{collection.title}</h2><span className="muted">{collection.curated ? 'Orin curated' : 'Personal collection'} · {collection.items.length} skills</span></div>
            </div>
            {collection.description && <p>{collection.description}</p>}
            <details>
              <summary><span className="when-closed">View skills</span><span className="when-open">Hide skills</span></summary>
              <ul>{collection.items.map(item => <li key={memberKey(item.ref)}>
                <div><strong>{item.title}</strong>{item.description && <div className="muted">{item.description}</div>}</div>
                {(item.installation || !item.catalog) && <span className="muted">{item.installation ? 'Installed' : 'Unavailable'}</span>}
              </li>)}</ul>
            </details>
            <div className="collection-actions">
              {missing > 0 && <button className="btn sm" disabled={!!batch} onClick={() => begin(collection, collection.items)}><PackagePlus size={14} />Review and install {missing}</button>}
              {!collection.curated && <><button className="btn sm" onClick={() => { setVariant(null); setEditor(collection); }}>Edit</button>
                <button className="btn sm" disabled={!!batch} onClick={() => remove(collection, false)}>Delete</button></>}
            </div>
          </li>;
        })}
      </ul>
      <section className="variant-section">
        <div className="skills-head"><h2>Skill variants</h2>
          <button className="btn" onClick={() => { setVariant(empty); setEditor(null); }}><Plus size={15} />Group variants</button></div>
        <p className="muted">Link installed versions of the same skill. Orin offers one eligible version per model.</p>
        {variant && <VariantEditor key={variant.id || 'new'} group={variant} data={data} busy={busy} onCancel={() => setVariant(null)}
          onSave={value => save('skills:variants-save', value)} />}
        {!data.variants.length && <p className="muted">Create a portable copy from My Skills or link versions you already have.</p>}
        <ul className="collection-list">
          {data.variants.map(group => <li className="collection-card" key={group.id}>
            <h3>{group.title}</h3>
            <ul className="variant-members">{group.members.map(id => <li key={id}>
              {data.library.find(skill => skill.id === id)?.name || 'Unavailable'}{group.preferred === id && <span className="badge">Preferred</span>}
            </li>)}</ul>
            <div className="collection-actions">
              <button className="btn sm" onClick={() => { setEditor(null); setVariant(group); }}>Edit variants</button>
              <button className="btn sm" onClick={() => remove(group, true)}>Unlink</button>
              <button className="btn sm" onClick={() => setUi({ skillsTab: 'mine' })}>My Skills</button>
            </div>
          </li>)}
        </ul>
      </section>
    </div>
  </div>;
}
