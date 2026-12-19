import { useCallback, useEffect, useRef, useState } from 'react';
import { ArrowLeft, FolderOpen, MoreHorizontal, Plus, Search, Settings, Trash2, X } from 'lucide-react';
import { loadDrafts } from './Composer.jsx';
import { useStore, setUi, openSkills, openThread, refresh, call, guard, toast, askText, askConfirm } from '../store.js';
import { Menu, MenuItem, MenuSeparator } from './Menu.jsx';
import { SkillReview, ModelAccess } from './SkillReview.jsx';
import { SkillCommunityPage } from './SkillCommunity.jsx';
import { SkillDiagnostics } from './SkillDiagnostics.jsx';
import { SkillCollections } from './SkillCollections.jsx';
import { DiscoverSkills, SkillCatalogSources } from './SkillDiscover.jsx';

export default function SkillsPage() {
  const selected = useStore(s => s.ui.skillsPage);
  const tab = useStore(s => s.ui.skillsTab) || 'mine';
  const workspaces = useStore(s => s.app.workspaces);
  const id = workspaces.find(w => w.id === selected)?.id || workspaces[0]?.id;
  return <>
    <header className="topbar drag">
      <button className="icon-btn no-drag" aria-label="Back from Skills" onClick={() => setUi({ skillsPage: null })}><ArrowLeft size={16} /></button>
      <strong>Skills</strong><span className="grow" />
      <label className="no-drag library-workspace">Workspace
        <select aria-label="Skills workspace" value={id || ''} onChange={e => openSkills(e.target.value, tab)}>
          {workspaces.map(w => <option key={w.id} value={w.id}>{w.name}</option>)}
        </select>
      </label>
      <button className="icon-btn no-drag" title="Skill settings" onClick={() => setUi({ settings: 'skills' })}><Settings size={16} /></button>
    </header>
    <nav className="skills-nav" aria-label="Skills pages">
      <button aria-current={tab === 'mine' ? 'page' : undefined} onClick={() => setUi({ skillsTab: 'mine' })}>My Skills</button>
      <button aria-current={tab === 'discover' ? 'page' : undefined} onClick={() => setUi({ skillsTab: 'discover' })}>Discover</button>
      <button aria-current={tab === 'collections' ? 'page' : undefined} onClick={() => setUi({ skillsTab: 'collections' })}>Collections</button>
      <button aria-current={tab === 'community' ? 'page' : undefined} onClick={() => setUi({ skillsTab: 'community' })}>Community</button>
      <button aria-current={tab === 'diagnostics' ? 'page' : undefined} onClick={() => setUi({ skillsTab: 'diagnostics' })}>Diagnostics</button>
    </nav>
    {tab === 'community' && id && <SkillCommunityPage key={id} workspaceId={id} />}
    {tab === 'diagnostics' && id && <SkillDiagnostics key={id} workspaceId={id} />}
    {tab === 'collections' && id && <SkillCollections key={id} workspaceId={id} />}
    {id && <div className="skills-discover-host" hidden={tab !== 'discover'}>
      <DiscoverSkills workspaceId={id} active={tab === 'discover'} />
    </div>}
    {tab === 'mine' && (id ? <Library key={id} workspaceId={id} /> : <p className="pad">Open a workspace to manage skills.</p>)}
  </>;
}

function useLibrary(workspaceId) {
  const [view, setView] = useState(null);
  const revision = useRef(0);
  const load = useCallback(async () => {
    const current = ++revision.current;
    const result = await call('skills:list', workspaceId);
    if (current === revision.current) setView(result);
  }, [workspaceId]);
  useEffect(() => {
    const refresh = () => load().catch(toast);
    refresh();
    return window.orin.on('skills-changed', refresh);
  }, [load]);
  return [view, load];
}

function scopeLabel({ scope, policy }, id) {
  if (policy.paused.includes(id)) return 'Paused here';
  if (scope.all) return scope.off.includes(id) ? 'Excluded here' : 'All workspaces';
  if (!scope.workspaces.length) return 'Installed only';
  if (scope.workspaces.length === 1) return scope.workspaces[0] === id ? 'This workspace' : '1 other workspace';
  return scope.workspaces.length + ' workspaces';
}

function SkillAccess({ skill, view, close }) {
  const [scope, setScope] = useState(skill.scope);
  const [models, setModels] = useState(skill.policy.models);
  const [activation, setActivation] = useState(skill.policy.activation);
  const [busy, setBusy] = useState(false);
  const field = scope.all ? 'off' : 'workspaces';
  const save = guard(async () => {
    setBusy(true);
    try {
      await call('skills:policy', skill.name, skill.id, { scope, models, activation });
      close();
    } finally { setBusy(false); }
  });
  return <div className="skill-settings skills-note">
    <h3>Workspaces</h3>
    <label><input type="checkbox" checked={scope.all} onChange={e => setScope({ ...scope, all: e.target.checked })} />All current and future workspaces</label>
    <p>{scope.all ? 'Exclude these workspaces' : 'Choose workspaces or leave empty to keep installed only'}</p>
    {view.workspaces.map(w => <label key={w.id}><input type="checkbox" checked={scope[field].includes(w.id)}
      onChange={e => setScope({ ...scope, [field]: e.target.checked ? [...scope[field], w.id] : scope[field].filter(id => id !== w.id) })} />{w.name}</label>)}
    <ModelAccess {...{ models, setModels, activation, setActivation }} compatibility={skill.compatibility} />
    <p className="muted">Applies to new requests in Orin. Tools and automatic discovery depend on the model. Separate personal copies may still load.</p>
    <button className="btn sm" onClick={close}>Cancel</button>
    <button className="btn sm primary" disabled={busy || !models.length} onClick={save}>Save</button>
  </div>;
}

function SkillMeter({ meter }) {
  if (!meter) return <p className="muted skill-meter">Run Claude Code once in this workspace to measure its skill list.</p>;
  const over = meter.chars > meter.budget;
  return (
    <p className={`skill-meter ${over ? 'over' : ''}`} title={`Budget: 1% of a ${meter.window.toLocaleString('en-US')}-token context, about 4 characters a token.${meter.estimated ? ` ${meter.estimated} skills Orin cannot read count as 250 characters each.` : ''}`}>
      Claude Code lists {meter.count} skills: about {meter.chars.toLocaleString('en-US')} of {meter.budget.toLocaleString('en-US')} characters.
      {over ? ' Over the budget, Claude Code drops descriptions, and those skills rarely trigger. Turn off skills that you do not use here.' : ''}
    </p>
  );
}

function skillStats(usage, workspaceId) {
  const here = usage?.byWorkspace?.[workspaceId];
  const date = value => new Date(value).toLocaleDateString();
  if (!usage?.count) return 'No recorded use';
  return `${usage.count} total · Last used ${date(usage.last)} · ${here ? `${here.count} here, last on ${date(here.last)}` : 'No recorded use here'}`;
}

export function AdvancedSkills({ workspaceId }) {
  const [view] = useLibrary(workspaceId);
  if (!view) return <p>Loading…</p>;
  const share = guard(async e => {
    const on = e.target.checked;
    const message = on ? 'Copy all-workspace skills to ~/.claude/skills and ~/.agents/skills for use outside Orin. Existing folders stay intact. Antigravity loads personal copies even where you turn them off.' : 'Move unchanged shared copies to the Trash. Original and edited folders stay in place.';
    if (await askConfirm({ title: on ? 'Share with terminal CLIs?' : 'Stop sharing?', message, confirmLabel: on ? 'Share' : 'Stop sharing' })) await call('skills:share', on);
  });
  const unused = view.library.filter(s => s.unused).map(s => s.name);
  const prune = guard(async () => {
    if (!await askConfirm({ title: 'Turn off unused skills here?', message: `Orin has no recorded use here in 30 days for ${unused.join(', ')}. CLI detection can miss uses. You can turn them back on individually.`, confirmLabel: 'Turn off here' })) return;
    const changed = await call('skills:prune', workspaceId, unused);
    toast(`Turned off ${changed.length} in this workspace.`);
  });
  return <>
    <button className="btn" onClick={() => openSkills(workspaceId)}>Manage my skills</button>
    <div className="skill-settings">
      <h3>Automatic skill catalog</h3>
      <p className="muted">Let these connections discover skills and read their files. Slash commands still work when discovery is off.</p>
      {view.catalogs.map(c => <label key={c.id}><input type="checkbox" checked={c.enabled} onChange={guard(e => call('skills:catalog', c.id, e.target.checked))} />{c.name}</label>)}
      <h3>Context and usage</h3>
      <SkillMeter meter={view.meter} />
      <button className="btn sm" onClick={() => openSkills(workspaceId, 'diagnostics')}>Open skill diagnostics</button>
      <p className="muted">Usage counts each reply once per skill. Codex and Antigravity file reads are estimates.</p>
      {unused.length > 0 && <button className="btn sm" onClick={prune}>Pause {unused.length} unused here…</button>}
      {view.canPlace && <><h3>Terminal sharing</h3><label><input type="checkbox" checked={view.share} onChange={share} />Share unrestricted global skills with terminal CLIs</label></>}
    </div>
    <SkillCatalogSources />
  </>;
}

function Library({ workspaceId }) {
  const [view, load] = useLibrary(workspaceId);
  const [query, setQuery] = useState('');
  const [selection, select] = useState([]);
  const [bulkModels, setBulkModels] = useState(null);
  const [sort, setSort] = useState('name');
  const [editing, setEditing] = useState(null);
  const [filter, setFilter] = useState('all');
  const [menu, setMenu] = useState(null);
  const open = (event, extra) => setMenu({ anchor: event.currentTarget.getBoundingClientRect(), trigger: event.currentTarget, ...extra });
  const close = () => setMenu(null);
  const create = guard(async () => {
    close();
    const name = await askText('Skill name: lowercase letters, digits, and hyphens');
    if (!name) return;
    const description = await askText('Description: what the skill does, and when to use it');
    if (!description) return;
    await call('skills:create', workspaceId, name.trim(), description.trim());
    toast(`Added ${name.trim()} to this workspace. Use Show in Finder to write its steps.`);
  });
  const [review, setReview] = useState(null);
  const [loading, setLoading] = useState(false);
  const startReview = guard(async (kind, skill) => {
    close();
    const url = kind === 'github' ? await askText('Public GitHub repository or skill folder URL') : null;
    if (kind === 'github' && !url) return;
    setLoading(true);
    try {
      if (kind === 'update' && skill.source === 'github' && !await call('skills:check-updates', skill.name)) {
        toast(`${skill.name} is up to date.`);
        return;
      }
      setReview(kind === 'external' ? await call('skills:import', workspaceId, skill.path) : kind === 'update' ? await call('skills:update', skill.name) : await call('skills:stage', kind, url));
    } finally { setLoading(false); }
  });
  const rollback = guard(async skill => {
    close();
    if (await askConfirm({ title: `Roll back ${skill.name}?`, message: 'Restore the previous installation and its permissions, including managed personal copies. This uses the one saved version.', confirmLabel: 'Roll back' })) await call('skills:rollback', skill.name);
  });
  const scope = guard(async (skill, next) => {
    close();
    await call('skills:policy', skill.name, skill.id, { scope: { workspaces: [], off: [], ...next } });
  });
  const remove = guard(async (skill, originals = false) => {
    close();
    const users = view.workspaces.filter(w => skill.scope.all ? !skill.scope.off.includes(w.id) : skill.scope.workspaces.includes(w.id)).length;
    const paths = skill.placed.filter(p => !skill.changed.includes(p) && (originals || !skill.adopted.includes(p)));
    const message = [
      `This removes ${skill.name} from ${users} workspace${users === 1 ? '' : 's'} and moves its library files, saved versions and generated copies to the Trash.`,
      paths.length ? 'Also moving these unchanged copies to the Trash' : '', ...paths,
      !originals && skill.adopted.length ? 'Original personal copies will remain.' : '',
      view.found.some(f => f.name === skill.name) ? 'Other copies with this name may still load.' : '',
      skill.changed.length ? 'Edited copies stay untouched.' : ''
    ].filter(Boolean).join('\n');
    const ok = await askConfirm({ title: `Delete ${skill.name}?`, message, confirmLabel: 'Move to Trash', danger: true });
    if (ok) await call('skills:remove', skill.name, skill.id, originals);
  });
  const portable = guard(async skill => {
    close();
    setReview(await call('skills:portable', skill.name));
  });
  const adapt = guard(async skill => {
    close();
    const id = await call('skills:adapt', workspaceId, skill.name);
    await Promise.all([loadDrafts(), refresh()]);
    setUi({ settings: null });
    await openThread(id);
  });
  if (!view) return <p className="pad">Loading skills…</p>;
  const matches = s => [s.name, s.description, s.source].join(' ').toLowerCase().includes(query.trim().toLowerCase());
  const groups = new Map();
  for (const s of view.library) groups.set(s.name, { skill: s, copies: [] });
  for (const s of view.found) {
    if (!groups.has(s.name)) groups.set(s.name, { copies: [] });
    groups.get(s.name).copies.push(s);
  }
  const filters = {
    all: ['All', () => true],
    here: ['On here', s => s.active],
    global: ['Global', s => s.scope?.all],
    disabled: ['Disabled', s => s.policy && !s.policy.enabled],
    manual: ['On demand', s => s.policy?.activation === 'manual'],
    paused: ['Paused here', s => s.policy?.paused.includes(workspaceId)],
    saved: ['Installed only', s => s.scope && !s.scope.all && !s.scope.workspaces.length],
    external: ['External', s => !s.policy],
    updates: ['Updates', s => s.available],
    unused: ['Unused here for 30 days', s => s.unused],
    scripts: ['Has scripts', s => s.scripts],
    clashes: ['Name conflicts', s => groups.get(s.name).copies.length + Number(!!groups.get(s.name).skill) > 1]
  };
  const rows = [...groups.values()].map(({ skill, copies }) => {
    const show = s => matches(s) && filters[filter][1](s);
    return { skill: skill && show(skill) ? skill : null, copies: copies.filter(show) };
  }).filter(r => r.skill || r.copies.length);
  const primary = r => r.skill || r.copies[0];
  rows.sort((a, b) => Number(!!b.skill) - Number(!!a.skill) ||
    (sort === 'recent' ? (primary(b).usage?.last || '').localeCompare(primary(a).usage?.last || '') : 0) ||
    primary(a).name.localeCompare(primary(b).name));
  const variantBySkill = new Map(view.variantGroups.flatMap(group => group.members.map(id => [id, group])));
  const visible = rows.flatMap(r => r.skill ? [r.skill] : []);
  const chosen = visible.filter(s => selection.includes(s.id));
  const reset = () => { setEditing(null); select([]); setBulkModels(null); };
  const apply = guard(async (action, value) => {
    close();
    if (!chosen.length || loading) return;
    const names = chosen.map(s => s.name).join(', ');
    const count = chosen.length + (chosen.length === 1 ? ' skill' : ' skills');
    if (action === 'delete' && !await askConfirm({ title: `Delete ${count}?`, danger: true, confirmLabel: 'Move to Trash',
      message: `Remove ${names} from every workspace and move their library folders, saved versions and unchanged Orin-created copies to the Trash. Original and edited external copies stay in place.` })) return;
    if (['none', 'global'].includes(action) && !await askConfirm({ title: 'Replace workspace assignments?', confirmLabel: 'Apply',
      message: `${names} will be assigned to ${action === 'none' ? 'no workspaces' : 'all current and future workspaces'}. This replaces existing assignments and exclusions.` })) return;
    setLoading(true);
    try {
      if (action === 'delete') {
        const failed = [];
        for (const s of chosen) {
          try { await call('skills:remove', s.name, s.id); }
          catch (error) { failed.push(s.name + ' (' + error.message + ')'); }
        }
        if (failed.length) throw new Error(`Deleted ${chosen.length - failed.length} of ${count}. Could not finish deleting ${failed.join(', ')}`);
      } else {
        await call('skills:bulk', workspaceId, chosen.map(({ id, name }) => ({ id, name })), action, value);
      }
      reset();
      toast(`${count} ${action === 'delete' ? 'deleted' : 'updated'}.`);
    } finally { setLoading(false); }
  });
  const external = s => <div className="external-skill" key={s.path}>
    <div className="skill-name">
      <input type="checkbox" aria-label={`${s.source} ${s.name} on in this workspace`} checked={s.active} onChange={guard(e => call('skills:external', workspaceId, s.path, e.target.checked))} />
      <span>{s.source}</span>
      <button className="btn sm" disabled={loading} onClick={() => startReview('external', s)}>Add to Orin…</button>
    </div>
    <div className="skill-cover">{s.path}</div>
    {!s.active && s.readers.includes('agy') && <p className="hint warn">Antigravity still loads this folder.</p>}
  </div>;
  return (
    <div className="library-scroll" onScroll={close}>
    <div className="skills-panel my-skills">
      <div className="skills-head">
        <h1>My Skills</h1>
        <button className="btn primary" aria-label="Add skill" disabled={loading} onClick={e => open(e, { add: true })}><Plus size={15} />Add skill</button>
      </div>
      {(view.meter?.chars > view.meter?.budget || view.library.some(s => s.clash)) &&
        <button className="btn sm skill-insights-link" onClick={() => setUi({ skillsTab: 'diagnostics' })}>
          Review {view.meter?.chars > view.meter?.budget ? 'skill context' : 'same-name skills'}
        </button>}
      {view.warning && <p className="hint warn">{view.warning}</p>}
      {review && <SkillReview initial={review} workspaceId={workspaceId} share={view.share} reload={load} onClose={() => setReview(null)} />}
      <div className="library-tools">
        <label className="skill-search"><Search size={15} /><input aria-label="Search skills" placeholder="Search by name, description or source" value={query} onChange={e => { reset(); setQuery(e.target.value); }} />
          {query && <button aria-label="Clear skill search" onClick={() => { reset(); setQuery(''); }}><X size={14} /></button>}
        </label>
        <select aria-label="Filter skills" value={filter} onChange={e => { reset(); setFilter(e.target.value); }}>
          {Object.entries(filters).map(([key, [label]]) => <option key={key} value={key}>{label}</option>)}
        </select>
        <select aria-label="Sort skills" value={sort} onChange={e => setSort(e.target.value)}><option value="name">Name A–Z</option><option value="recent">Recently used</option></select>
      </div>
      <div className="library-tabs">
        {['all', 'here', 'global', 'disabled', 'external'].map(key => <button aria-pressed={filter === key} key={key} onClick={() => { reset(); setFilter(key); }}>{filters[key][0]}</button>)}
        <span className="grow" /><span role="status">{loading ? 'Working…' : rows.length + (rows.length === 1 ? ' skill' : ' skills')}</span>
      </div>
      {!!chosen.length && <div className="library-bulk">
        <strong>{chosen.length} selected</strong>
        <button className="btn sm" disabled={loading} onClick={e => open(e, { bulk: true })}>Actions…</button>
        <button className="btn sm" onClick={() => setBulkModels('all')}>Models…</button>
        <button className="btn sm" disabled={loading} onClick={guard(async () => {
          const title = await askText('Name this collection');
          if (!title?.trim()) return;
          await call('skills:collection-save', { title, members: chosen.map(skill => ({ skillId: skill.id })) });
          setUi({ skillsTab: 'collections' });
        })}>Save as collection…</button>
        <button className="icon-btn" aria-label="Clear selection" onClick={reset}><X size={15}/></button>
        {bulkModels && <div className="skill-settings">
          <ModelAccess models={bulkModels} setModels={setBulkModels} />
          <button className="btn sm primary" disabled={loading || !bulkModels.length} onClick={() => apply('models', bulkModels)}>Replace model choices</button>
          <button className="btn sm" onClick={() => setBulkModels(null)}>Cancel</button>
        </div>}
      </div>}
      {menu?.bulk && <Menu anchor={menu.anchor} trigger={menu.trigger} onClose={close} label="Selected skill actions">
        {Object.entries({ pause: 'Pause here', resume: 'Resume here', enable: 'Enable again', disable: 'Disable everywhere',
          assign: 'Assign here', unassign: 'Unassign here', global: 'All workspaces…', none: 'Unassign everywhere…',
          automatic: 'Automatic', manual: 'On demand', delete: 'Delete skills…' }).map(([key, label]) =>
          <MenuItem key={key} danger={key === 'delete'} onClick={() => apply(key)}>{label}</MenuItem>)}
      </Menu>}
      {visible.length > 0 && <div className="library-grid library-labels">
        <input type="checkbox" aria-label="Select visible Orin skills" ref={el => { if (el) el.indeterminate = !!chosen.length && chosen.length < visible.length; }}
          checked={chosen.length === visible.length} onChange={e => { reset(); if (e.target.checked) select(visible.map(s => s.id)); }} />
        <span>Skill</span><span>Workspaces</span><span>Models</span><span>On here</span>
      </div>}
      <ul className="skills">
        {rows.map(({ skill: s, copies }) => s ? <li key={s.id} className={s.active ? '' : 'off'}>
          <div className="library-grid">
            <input type="checkbox" aria-label={`Select ${s.name}`} checked={selection.includes(s.id)} onChange={e => { setBulkModels(null); select(e.target.checked ? [...selection, s.id] : selection.filter(id => id !== s.id)); }} />
            <button className="library-title" onClick={() => setEditing(editing === s.id ? null : s.id)} aria-expanded={editing === s.id}>
              <strong className="skill-title">{s.name}</strong>
              <span className="skill-desc">{s.description}</span>
              {variantBySkill.has(s.id) && <span className="skill-cover">{variantBySkill.get(s.id).title} · Variant</span>}
            </button>
            <span className="badge">{scopeLabel(s, workspaceId)}</span>
            <span className="skill-cover">{Array.isArray(s.compatibility) ? 'Specific integrations' : s.policy.models === 'all' ? 'All models' : 'Selected models'}{s.policy.activation === 'manual' && ' · On demand'}</span>
            <input type="checkbox" role="switch" aria-label={`${s.name} on in this workspace`} disabled={!s.policy.enabled} checked={s.active} onChange={guard(e => call('skills:toggle', workspaceId, s.name, e.target.checked))} />
            <button className="icon-btn skill-more" aria-label={`More for ${s.name}`} onClick={e => open(e, { skill: s })}><MoreHorizontal size={16} /></button>
          </div>
          {!s.policy.enabled && <button className="skill-cover" onClick={guard(() => call('skills:policy', s.name, s.id, { enabled: true }))}>Disabled everywhere · Enable again</button>}
          {editing === s.id && <div className="library-editor">
            <p>{skillStats(s.usage, workspaceId)} · {s.source} {s.commit?.slice(0, 10)}</p>
            <SkillAccess skill={s} view={view} close={() => setEditing(null)} />
          </div>}
          {s.available && <button className="btn sm" disabled={loading} onClick={() => startReview('update', s)}>Review update</button>}
          {s.changed.length > 0 && <div className="hint warn">Personal copies changed or missing at {s.changed.join(', ')}. Orin keeps edits intact.</div>}
          {s.agy && (!s.active || s.policy.activation === 'manual' || s.policy.models !== 'all') && <p className="hint warn">Antigravity still loads the personal copy.</p>}
          {!!copies.length && <details><summary>{copies.length} external {copies.length === 1 ? 'copy' : 'copies'} with this name</summary>{copies.map(external)}</details>}
        </li> : <li key={copies[0].path}>
          <strong>{copies[0].name}</strong> <span className="badge">External</span>
          <div className="skill-desc">{copies[0].description}</div>
          {copies.length === 1 ? copies.map(external) : <details>
            <summary>{copies.length} external copies</summary>
            {copies.map(external)}
          </details>}
        </li>)}
      </ul>
      {!rows.length && <div className="library-empty">{groups.size ? <><strong>No matching skills</strong><button className="btn" onClick={() => { reset(); setQuery(''); setFilter('all'); }}>Clear filters</button></> :
        <><strong>Your library is empty</strong><p>Create a skill or import one from a folder, archive, or GitHub.</p><button className="btn" onClick={() => setUi({ skillsTab: 'discover' })}>Browse skills</button></>}</div>}
      {menu?.add ? (
        <Menu anchor={menu.anchor} trigger={menu.trigger} onClose={close} label="Add skill">
          <MenuItem icon={Plus} onClick={create}>Create new…</MenuItem>
          <MenuItem icon={FolderOpen} onClick={() => startReview('folder')}>From folder…</MenuItem>
          <MenuItem onClick={() => startReview('zip')}>From ZIP or .skill…</MenuItem>
          <MenuItem onClick={() => startReview('github')}>From GitHub…</MenuItem>
          <MenuItem onClick={() => startReview('marketplace')}>From marketplace file…</MenuItem>
        </Menu>
      ) : null}
      {menu?.skill ? (
        <Menu anchor={menu.anchor} trigger={menu.trigger} onClose={close} label={`${menu.skill.name} actions`}>
          <MenuItem onClick={() => { setEditing(menu.skill.id); close(); }}>Workspaces and models…</MenuItem>
          <MenuItem onClick={guard(async () => { close(); await call('skills:policy', menu.skill.name, menu.skill.id, { enabled: !menu.skill.policy.enabled }); })}>
            {menu.skill.policy.enabled ? 'Disable everywhere' : 'Enable again'}
          </MenuItem>
          <MenuItem onClick={() => scope(menu.skill, { all: false, workspaces: [workspaceId] })}>Only this workspace</MenuItem>
          <MenuItem onClick={() => scope(menu.skill, { all: true })}>All workspaces</MenuItem>
          <MenuItem onClick={() => scope(menu.skill, menu.skill.scope.all
            ? { all: true, off: [...menu.skill.scope.off, workspaceId] }
            : { all: false, workspaces: menu.skill.scope.workspaces.filter(id => id !== workspaceId) })}>Unassign here</MenuItem>
          <MenuItem onClick={() => scope(menu.skill, { all: false, workspaces: [] })}>Unassign everywhere</MenuItem>
          <MenuSeparator />
          <MenuItem onClick={() => { close(); setUi({ skillsTab: 'collections' }); }}>Manage variants…</MenuItem>
          <MenuItem onClick={() => portable(menu.skill)}>Make a copy for other models…</MenuItem>
          <MenuItem onClick={() => adapt(menu.skill)}>Adapt in a conversation</MenuItem>
          <MenuSeparator />
          {!menu.skill.catalogId && ['github', 'folder', 'zip'].includes(menu.skill.source) && <MenuItem disabled={loading} onClick={() => startReview('update', menu.skill)}>{menu.skill.source === 'github' ? 'Check for updates…' : 'Review update from source…'}</MenuItem>}
          {menu.skill.rollback && <MenuItem onClick={() => rollback(menu.skill)}>Roll back…</MenuItem>}
          <MenuItem icon={FolderOpen} onClick={guard(() => { close(); return call('skills:reveal', menu.skill.name); })}>Show in Finder</MenuItem>
          <MenuSeparator />
          <MenuItem icon={Trash2} danger onClick={() => remove(menu.skill)}>Delete skill…</MenuItem>
          {menu.skill.adopted.length > 0 && <MenuItem danger onClick={() => remove(menu.skill, true)}>Delete with original copies…</MenuItem>}
        </Menu>
      ) : null}
    </div></div>
  );
}
