import { useEffect, useRef, useState } from 'react';
import { call, guard, toast, useStore, askConfirm } from '../store.js';

const explanations = {
  available: 'Available',
  disabled: 'Disabled everywhere',
  unassigned: 'Outside workspace scope',
  paused: 'Paused here',
  route: 'Excluded on this integration',
  model: 'Outside model selection',
  variant: 'Another variant selected',
  collision: 'Another source selected',
  manual: 'On demand',
  'catalog-off': 'Automatic catalog off',
  budget: 'Omitted from automatic catalog',
  shortened: 'Description shortened',
  'native-collision': 'Native CLI loads another copy',
  'manual-route': 'Available when attached'
};
const numbers = value => value.toLocaleString();
const dates = value => value ? new Date(value).toLocaleDateString() : 'No recorded use';

export function SkillDiagnostics({ workspaceId }) {
  const initial = useStore(s => s.threads[s.ui.threadId]);
  const threadId = initial?.workspaceId === workspaceId ? initial.id : null;
  const [targets, setTargets] = useState(null);
  const [choice, setChoice] = useState({ id: initial?.connectionId || '', model: initial?.model || '' });
  const [report, setReport] = useState(null);
  const [error, setError] = useState('');
  const [filter, setFilter] = useState('all');
  const [sort, setSort] = useState('name');
  const [busy, setBusy] = useState(false);
  const revision = useRef(0);

  useEffect(() => {
    let active = true;
    call('skills:targets').then(items => {
      if (!active) return;
      setTargets(items);
      setChoice(previous => items.some(row => row.id === previous.id) ? previous : { id: items[0]?.id || '', model: '' });
    }, failure => { if (active) setError(failure.message); });
    return () => { active = false; };
  }, []);

  useEffect(() => {
    if (!choice.id) return;
    const load = async () => {
      const id = ++revision.current;
      try {
        const result = await call('skills:diagnostics', workspaceId, choice.id, choice.model, threadId);
        if (id === revision.current) { setReport(result); setError(''); }
      } catch (failure) {
        if (id === revision.current) { setReport(null); setError(failure.message); }
      }
    };
    setReport(null);
    load();
    const off = window.orin.on('skills-changed', load);
    return () => { revision.current++; off(); };
  }, [workspaceId, choice.id, choice.model, threadId]);

  const source = guard(async (name, key) => {
    setBusy(true);
    try { await call('skills:source-choice', workspaceId, name, key || null, threadId); }
    finally { setBusy(false); }
  });
  const pause = guard(async entries => {
    if (!await askConfirm({
      title: 'Pause unused skills in this workspace?',
      message: `Orin has no recorded use here in the last 30 days for ${entries.map(item => item.name).join(', ')}. CLI activity may be incomplete. You can resume these skills in My Skills.`,
      confirmLabel: 'Pause here'
    })) return;
    setBusy(true);
    try {
      const changed = await call('skills:prune', workspaceId, entries.map(item => item.name));
      toast(`Paused ${changed.length} skill${changed.length === 1 ? '' : 's'} here.`);
    } finally { setBusy(false); }
  });
  const manual = guard(async entry => {
    setBusy(true);
    try {
      await call('skills:policy', entry.name, entry.id, { activation: 'manual' });
      toast(entry.name + ' is now on demand in its assigned workspaces.');
    } finally { setBusy(false); }
  });

  const target = targets?.find(row => row.id === choice.id);
  const entries = report?.entries || [];
  const cleanup = entries.filter(entry => entry.unused && entry.eligible && entry.activation === 'automatic');
  const plan = report?.plan;
  const visible = entries.filter(entry =>
    filter === 'all' || (filter === 'unused' ? entry.unused : filter === 'blocked' ? !entry.selectable :
      ['budget', 'shortened'].includes(entry.reason)));
  if (sort === 'recent') visible.sort((a, b) => (b.last || '').localeCompare(a.last || '') || a.name.localeCompare(b.name));
  if (sort === 'used') visible.sort((a, b) => b.count - a.count || a.name.localeCompare(b.name));
  return <div className="library-scroll">
    <div className="my-skills skill-diagnostics">
      <h1>Diagnostics</h1>
      <p className="muted">Check skill availability for the selected workspace and model.</p>
      <div className="library-tools">
        <label>Connection <select aria-label="Diagnostics connection" value={choice.id}
          onChange={event => setChoice({ id: event.target.value, model: '' })}>
          {!targets?.length && <option value="">Choose a connection</option>}
          {targets?.map(row => <option key={row.id} value={row.id}>{row.name}</option>)}
        </select></label>
        <label>Model <select aria-label="Diagnostics model" value={choice.model}
          onChange={event => setChoice({ ...choice, model: event.target.value })}>
          <option value="">Default or unspecified</option>
          {target?.models.map(model => <option key={model.id} value={model.id}>{model.label || model.id}</option>)}
        </select></label>
      </div>
      {error && <p className="hint warn" role="alert">{error}</p>}
      {!report && !error && <p role="status">Checking availability…</p>}
      {report && <>
        <section className="diagnostic-section">
          <h2>Automatic discovery</h2>
          {plan ? <>
            <p><strong>{numbers(plan.chars)} / {numbers(plan.budget)} characters</strong> in the estimated skill catalog · {plan.entries} listed</p>
            {!plan.window && <p className="muted">Using the standard estimate. Choose a model with a known context limit for a model-specific estimate.</p>}
            {!!plan.compacted.length && <p>{plan.compacted.length} descriptions shortened.</p>}
            {!!plan.dropped.length && <p className="hint warn">{plan.dropped.length} skills are omitted from automatic discovery. They can still be attached manually.</p>}
            {(plan.compacted.length > 0 || plan.dropped.length > 0) &&
              <button className="btn sm" onClick={() => setFilter('context')}>Review context impact</button>}
          </> : <p className="muted">{report.discovery === 'off' ? 'Automatic discovery is off for this connection. Available skills can still be attached in the composer.'
            : report.discovery === 'manual' ? 'This integration uses explicit skill attachments.'
            : report.discovery === 'claude' ? 'Claude Code handles native discovery. Its most recent context reading is in Skill settings.'
            : 'This integration handles native discovery.'}</p>}
        </section>
        <section className="diagnostic-section">
          <h2>Same-name skills</h2>
          {!report.collisions.length && <p className="muted">No duplicate names found in this workspace.</p>}
          {report.collisions.map(item => <div key={item.name} className="diagnostic-collision">
            <strong>{item.name}</strong>
            <label>Source in this workspace <select aria-label={'Source for ' + item.name} value={item.copies.some(copy => copy.key === item.preferred) ? item.preferred : ''}
              disabled={busy} onChange={event => source(item.name, event.target.value)}>
              <option value="">Automatic priority</option>
              {item.copies.map((copy, index) => <option key={copy.key} value={copy.key}>{copy.source} · {copy.path.split('/').slice(-3, -1).join('/') || index + 1}{copy.active ? '' : ' · Off here'}</option>)}
            </select></label>
            {item.preferred && !item.copies.some(copy => copy.key === item.preferred) && <p className="hint warn">The preferred copy is missing. Orin uses automatic priority.</p>}
            {item.chosen ? <p className="muted">Composer uses {item.chosen}</p> : <p className="muted">No copy available for this model.</p>}
            {item.nativeLimit && <p className="hint warn">{item.nativeLimit}</p>}
            {item.preferred && <button className="btn sm" disabled={busy} onClick={() => source(item.name, '')}>Reset preference</button>}
          </div>)}
        </section>
        <section className="diagnostic-section">
          <h2>Installed skill status</h2>
          <p className="muted">Usage covers this workspace. CLI detection can miss uses. Switching to on demand applies in all of a skill’s assigned workspaces.</p>
          <div className="library-tools">
            <select aria-label="Filter diagnostic skills" value={filter} onChange={event => setFilter(event.target.value)}>
              <option value="all">All installed</option><option value="blocked">Unavailable to attach</option>
              <option value="context">Context impact</option><option value="unused">No recorded use in 30 days</option>
            </select>
            <select aria-label="Sort diagnostic skills" value={sort} onChange={event => setSort(event.target.value)}>
              <option value="name">Name A–Z</option><option value="recent">Recently used</option><option value="used">Most used here</option>
            </select>
            {cleanup.length > 0 && <button className="btn sm" disabled={busy} onClick={() => pause(cleanup)}>Pause {cleanup.length} unused here…</button>}
          </div>
          <ul className="diagnostic-rows">{visible.map(entry => <li key={entry.id}>
            <div><strong>{entry.name}</strong><div className="muted">{entry.count} recorded · {dates(entry.last)}</div></div>
            <span className="badge">{explanations[entry.reason] || entry.reason}</span>
            {entry.eligible && entry.activation === 'automatic' && ['budget', 'shortened', 'available'].includes(entry.reason) &&
              <button className="btn sm" disabled={busy} onClick={() => manual(entry)}>Use on demand</button>}
          </li>)}</ul>
          {!visible.length && <p className="muted">No installed skills match this view.</p>}
        </section>
      </>}
    </div>
  </div>;
}
