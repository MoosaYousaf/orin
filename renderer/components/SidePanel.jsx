import { loadDrafts } from './Composer.jsx';
import { useCallback, useEffect, useState } from 'react';
import { X, ExternalLink, Plus, Minus, GitBranch, GitPullRequest, Check, Circle, ChevronDown, ArrowUp, ArrowDown, MoreHorizontal, FolderOpen, Trash2 } from 'lucide-react';
import { useStore, setUi, openThread, refresh, call, guard, toast, askText, askConfirm } from '../store.js';
import { Menu, MenuItem, MenuSeparator } from './Menu.jsx';
import { SkillReview } from './SkillReview.jsx';
import { RunPanel } from './RunPanel.jsx';

const REVIEW = { APPROVED: 'Approved', CHANGES_REQUESTED: 'Changes requested', REVIEW_REQUIRED: 'Review required' };

function BranchMenu({ workspaceId, current, anchor, onClose }) {
  const [branches, setBranches] = useState([]);
  useEffect(() => { call('git:branches', workspaceId).then(setBranches, toast); }, [workspaceId]);
  const go = guard(async (name, create) => { onClose(); await call('git:checkout', workspaceId, name, create); toast(`Switched to ${name}.`); });
  const create = async () => { onClose(); const name = await askText('New branch name'); if (name) await go(name.trim(), true); };
  return (
    <Menu anchor={anchor} onClose={onClose} label="Branches">
      {branches.map(b => <MenuItem key={b} icon={b === current ? Check : null} disabled={b === current} onClick={() => go(b, false)}>{b}</MenuItem>)}
      {branches.length ? <MenuSeparator /> : null}
      <MenuItem icon={Plus} onClick={create}>New branch…</MenuItem>
    </Menu>
  );
}

function Checks({ checks }) {
  if (!checks || !(checks.passed + checks.failed + checks.pending)) return null;
  return (
    <span className="pr-checks tip tip-end" data-tip={`Checks: ${checks.passed} passed, ${checks.failed} failed, ${checks.pending} pending`}>
      {checks.failed ? <span className="bad"><X size={11} />{checks.failed}</span> : null}
      {checks.pending ? <span className="wait"><Circle size={9} />{checks.pending}</span> : null}
      {checks.passed ? <span className="good"><Check size={11} />{checks.passed}</span> : null}
    </span>
  );
}

function CreatePr({ workspaceId, branch, onDone, onCancel }) {
  const [form, setForm] = useState({ title: branch.replace(/[-_/]+/g, ' ').replace(/^\w/, c => c.toUpperCase()), body: '', base: '', draft: false });
  const [busy, setBusy] = useState(false);
  useEffect(() => { call('github:default-branch', workspaceId).then(base => setForm(f => ({ ...f, base: f.base || base })), () => {}); }, [workspaceId]);
  const field = key => ({ value: form[key], onChange: e => setForm({ ...form, [key]: e.target.value }) });
  const submit = async e => {
    e.preventDefault(); setBusy(true);
    try { await call('github:create', workspaceId, form); toast('Pull request created.'); onDone(); } catch (error) { toast(error); } finally { setBusy(false); }
  };
  return (
    <form className="pr-form" onSubmit={submit}>
      <input autoFocus placeholder="Title" {...field('title')} />
      <textarea rows={4} placeholder="Description (Markdown)" {...field('body')} />
      <label className="pr-base">Into <input placeholder="main" {...field('base')} /></label>
      <label className="check"><input type="checkbox" checked={form.draft} onChange={e => setForm({ ...form, draft: e.target.checked })} /> Draft</label>
      <div className="pr-actions">
        <button type="button" className="btn sm" onClick={onCancel}>Cancel</button>
        <button type="submit" className="btn sm primary" disabled={busy || !form.title.trim()}>{busy ? 'Creating…' : 'Create pull request'}</button>
      </div>
    </form>
  );
}

// The pull request of the current branch, and the open ones in the repository.
function PullRequests({ workspaceId, status }) {
  const [state, setState] = useState(null); // { current, list } or { error }
  const [creating, setCreating] = useState(false);
  const [menu, setMenu] = useState(null); // { pr, anchor }
  const load = useCallback(() => Promise.all([call('github:current', workspaceId), call('github:list', workspaceId)])
    .then(([current, list]) => setState({ current, list }), error => setState({ error: String(error.message || error).replace(/^Error invoking remote method '[^']+': (Error: )?/, '') })), [workspaceId]);
  useEffect(() => { load(); }, [load, status.branch, status.upstream, status.ahead]);
  if (!state) return <p className="muted pad">Loading pull requests…</p>;
  if (state.error) return <p className="muted pad pr-error">{state.error}</p>;
  const { current, list } = state;
  const others = list.filter(pr => pr.number !== current?.number);
  const open = url => call('github:open', url).catch(toast);
  return (
    <div className="prs">
      {current ? (
        <div className="pr-card">
          <button className="pr-title" onClick={() => open(current.url)} title="Open on GitHub"><GitPullRequest size={14} /> <span>{current.title}</span> <span className="muted">#{current.number}</span></button>
          <div className="pr-meta">
            <span className={`pr-state ${current.draft ? 'draft' : current.state.toLowerCase()}`}>{current.draft ? 'Draft' : cap(current.state)}</span>
            {current.review ? <span>{REVIEW[current.review] || current.review}</span> : null}
            <span className="muted">into {current.base}</span>
            <Checks checks={current.checks} />
          </div>
        </div>
      ) : creating ? <CreatePr workspaceId={workspaceId} branch={status.branch} onCancel={() => setCreating(false)} onDone={() => { setCreating(false); load(); }} />
        : status.detached ? null : (
          <div className="pr-none">
            <span className="muted">{!status.upstream || status.ahead ? 'Push this branch to open a pull request.' : 'No pull request for this branch.'}</span>
            <button className="btn sm" disabled={!status.upstream || !!status.ahead} onClick={() => setCreating(true)}><GitPullRequest size={13} /> Create</button>
          </div>
        )}
      {others.length ? <>
        <div className="panel-sub">Open pull requests</div>
        <ul className="pr-list">
          {others.map(pr => (
            <li key={pr.number}><button className="pr-row" onClick={e => setMenu({ pr, anchor: e.currentTarget.getBoundingClientRect() })}>
              <span className="pr-num">#{pr.number}</span><span className="pr-row-title">{pr.title}</span>{pr.draft ? <span className="badge">Draft</span> : null}
            </button></li>
          ))}
        </ul>
      </> : null}
      {menu ? <Menu anchor={menu.anchor} onClose={() => setMenu(null)} label={`Pull request ${menu.pr.number}`}>
        <MenuItem icon={ExternalLink} onClick={() => { setMenu(null); open(menu.pr.url); }}>Open on GitHub</MenuItem>
        <MenuItem icon={GitBranch} onClick={guard(async () => { setMenu(null); await call('github:checkout', workspaceId, menu.pr.number); toast(`Checked out #${menu.pr.number}.`); })}>Check out {menu.pr.head}</MenuItem>
      </Menu> : null}
    </div>
  );
}

const cap = s => s.charAt(0) + s.slice(1).toLowerCase();

function GitPanel({ workspaceId }) {
  const [status, setStatus] = useState(null);
  const [open, setOpen] = useState(null); // { path, text }
  const [message, setMessage] = useState('');
  const [branchMenu, setBranchMenu] = useState(null);
  const [syncing, setSyncing] = useState(null); // 'push' | 'pull'
  const load = useCallback(() => call('git:status', workspaceId).then(setStatus, toast), [workspaceId]);
  useEffect(() => { load(); return window.orin.on('git-changed', id => { if (id === workspaceId) load(); }); }, [load, workspaceId]);
  // An agent run usually changes files, so refresh when one finishes.
  const running = useStore(s => Object.keys(s.live).length);
  useEffect(() => { if (!running) load(); }, [running, load]);
  if (!status) return <p className="muted pad">Loading changes…</p>;
  if (status.error) return <p className="muted pad">This folder is not a Git repository.</p>;
  const showDiff = guard(async file => {
    if (open?.path === file.path) { setOpen(null); return; }
    setOpen({ path: file.path, text: await call('git:diff', workspaceId, file.path, { staged: file.staged, untracked: file.untracked }) });
  });
  const commit = guard(async () => { await call('git:commit', workspaceId, message); setMessage(''); toast('Commit created.'); });
  const sync = kind => async () => {
    setSyncing(kind);
    try { await call(`git:${kind}`, workspaceId); toast(kind === 'push' ? 'Pushed.' : 'Pulled.'); } catch (error) { toast(error); } finally { setSyncing(null); }
  };
  const staged = status.files.filter(f => f.staged).length;
  return (
    <div className="git">
      <div className="git-branch">
        <button className="branch-btn" title="Switch branch" disabled={!!syncing} onClick={e => setBranchMenu(e.currentTarget.getBoundingClientRect())}><GitBranch size={14} /><span>{status.branch}</span><ChevronDown size={12} /></button>
        {status.upstream ? <span className="git-ab tip" data-tip={`${status.ahead} to push, ${status.behind} to pull`}>{status.ahead ? `↑${status.ahead}` : ''}{status.behind ? ` ↓${status.behind}` : ''}</span> : null}
        <span className="git-sync">
          {status.upstream ? <button className="icon-btn sm tip tip-end" data-tip="Pull" disabled={!!syncing} onClick={sync('pull')}><ArrowDown size={13} /></button> : null}
          {status.remote && !status.detached ? <button className="icon-btn sm tip tip-end" data-tip={status.upstream ? 'Push' : 'Publish branch'} disabled={!!syncing || (status.upstream && !status.ahead)} onClick={sync('push')}><ArrowUp size={13} /></button> : null}
          {status.remote ? <button className="icon-btn sm tip tip-end" data-tip="Open on GitHub" onClick={guard(() => call('git:remote', workspaceId))}><ExternalLink size={13} /></button> : null}
        </span>
      </div>
      {branchMenu ? <BranchMenu workspaceId={workspaceId} current={status.branch} anchor={branchMenu} onClose={() => setBranchMenu(null)} /> : null}
      {status.remote ? <PullRequests workspaceId={workspaceId} status={status} /> : null}
      <div className="panel-sub">Changes</div>
      {!status.files.length ? <p className="muted pad">No changes.</p> : null}
      <ul className="git-files">
        {status.files.map(f => (
          <li key={f.path}>
            <div className="git-file">
              <span className={`git-mark ${f.untracked ? 'new' : f.staged ? 'staged' : 'mod'}`}>{f.untracked ? 'U' : f.staged ? 'S' : 'M'}</span>
              <button className="git-path" onClick={() => showDiff(f)} title={f.path}>{f.path}</button>
              <button className="icon-btn sm" title={f.staged ? 'Unstage' : 'Stage'} onClick={guard(() => call('git:stage', workspaceId, f.path, f.staged))}>{f.staged ? <Minus size={13} /> : <Plus size={13} />}</button>
            </div>
            {open?.path === f.path ? <pre className="diff">{open.text.split('\n').map((line, i) => <span key={i} className={line.startsWith('+') ? 'add' : line.startsWith('-') ? 'del' : line.startsWith('@@') ? 'hunk' : ''}>{line}{'\n'}</span>)}</pre> : null}
          </li>
        ))}
      </ul>
      <div className="commit">
        <textarea rows={2} value={message} onChange={e => setMessage(e.target.value)} placeholder="Commit message" />
        <button className="btn primary full" disabled={!staged || !message.trim()} onClick={commit}>Commit {staged ? `${staged} staged` : ''}</button>
      </div>
    </div>
  );
}

function coverage(skill) {
  if (!skill.active) return skill.agy ? 'Off here · Antigravity still loads the personal copy' : 'Off here';
  const claude = skill.claudeName !== skill.name ? `Claude Code as /${skill.claudeName}` : 'Claude Code';
  return `${claude}, Codex and Antigravity load skills directly · API and local catalog if enabled · /${skill.name}`;
}
const scopeLabel = (skill, workspaceId) => skill.scope.all
  ? (skill.scope.off.includes(workspaceId) ? 'All workspaces, off here' : 'All workspaces')
  : skill.scope.workspaces.length === 1 && skill.active ? 'This workspace' : skill.scope.workspaces.length ? `${skill.scope.workspaces.length} workspaces` : 'No workspace';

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

export function SkillsPanel({ workspaceId, settings = false }) {
  const [filter, setFilter] = useState('all');
  const [view, setView] = useState(null);
  const [menu, setMenu] = useState(null); // { anchor, trigger, skill } or { anchor, trigger, add: true }
  const load = useCallback(() => call('skills:list', workspaceId).then(setView, toast), [workspaceId]);
  useEffect(() => { load(); return window.orin.on('skills-changed', load); }, [load]);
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
      setReview(kind === 'update' ? await call('skills:update', skill.name) : await call('skills:stage', kind, url));
    } finally { setLoading(false); }
  });
  const rollback = guard(async skill => {
    close();
    if (await askConfirm({ title: `Roll back ${skill.name}?`, message: 'Restore the previous installation and its permissions, including managed personal copies. This uses the one saved version.', confirmLabel: 'Roll back' })) await call('skills:rollback', skill.name);
  });
  const scope = guard(async (skill, next) => { close(); await call('skills:scope', skill.name, next); });
  const adopt = guard(async skill => {
    const review = await call('skills:preview', skill.name, skill.path);
    const others = review.differences.map(d => `Keep ${d.folder} separate. Files that differ include ${d.changed.join(', ')}.`);
    const ok = await askConfirm({ title: `Adopt ${skill.name}?`, confirmLabel: 'Adopt',
      message: [`Use ${skill.path} in the library across workspaces. Orin will manage these matching folders and move unchanged copies to Trash if you remove the skill.`, ...review.copies, ...others].join('\n') });
    if (ok) await call('skills:adopt', skill.name, skill.path, review);
  });
  const share = guard(async e => {
    const on = e.target.checked;
    const message = on ? 'Copy all-workspace skills to ~/.claude/skills and ~/.agents/skills for use outside Orin. Existing folders stay intact. Antigravity loads personal copies even where you turn them off.' : 'Move unchanged shared copies to the Trash. Adopted and edited folders stay in place.';
    if (await askConfirm({ title: on ? 'Share with terminal CLIs?' : 'Stop sharing?', message, confirmLabel: on ? 'Share' : 'Stop sharing' })) await call('skills:share', on);
  });
  const remove = guard(async skill => {
    close();
    const users = skill.scope.all ? 'every workspace' : `${skill.scope.workspaces.length} workspace${skill.scope.workspaces.length === 1 ? '' : 's'}`;
    const ok = await askConfirm({ title: `Remove ${skill.name}?`, message: `Orin moves ${[skill.path, ...skill.placed.filter(p => !skill.changed.includes(p))].join(', ')} to the Trash. ${skill.changed.length ? 'Edited or missing copies stay untouched. ' : ''} It applies to ${users} now. A Claude Code conversation that is open keeps it until its process restarts.`, confirmLabel: 'Move to Trash', danger: true });
    if (ok) await call('skills:remove', skill.name);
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
  if (!view) return <p className="muted pad">Loading skills…</p>;
  const library = view.library.filter(s => filter === 'all' || s[filter]).sort((a, b) =>
    (settings ? (b.usage?.last || '').localeCompare(a.usage?.last || '') : Number(b.active) - Number(a.active)) || a.name.localeCompare(b.name));
  const unused = view.library.filter(s => s.unused).map(s => s.name);
  const prune = guard(async () => {
    if (!await askConfirm({ title: 'Turn off unused skills here?', message: `Orin has no recorded use here in 30 days for ${unused.join(', ')}. CLI detection can miss uses. You can turn them back on individually.`, confirmLabel: 'Turn off here' })) return;
    const changed = await call('skills:prune', workspaceId, unused);
    toast(`Turned off ${changed.length} in this workspace.`);
  });
  const repository = view.found.filter(s => s.kind === 'repository'), personal = view.found.filter(s => s.kind === 'personal');
  return (
    <div className="skills-panel">
      {view.warning ? <p className="hint warn">{view.warning}</p> : null}
      {review && <SkillReview initial={review} workspaceId={workspaceId} share={view.share} reload={load} onClose={() => setReview(null)} />}
      {loading && <p role="status" className="skills-note">Checking skill source…</p>}
      <SkillMeter meter={view.meter} />
      {view.canPlace && <label className="skills-note"><input type="checkbox" checked={view.share} onChange={share} /> Share all-workspace skills with terminal CLIs</label>}
      {settings && <div className="skill-settings">
        <h3>Automatic skill catalog</h3>
        <p className="skills-note muted">Let these models discover skills and read their files. Slash commands still work when the catalog is off.</p>
        {view.catalogs.map(c => <label key={c.id}><input type="checkbox" checked={c.enabled} onChange={guard(e => call('skills:catalog', c.id, e.target.checked))} />{c.name}</label>)}
        <h3>Usage in this workspace</h3>
        <p className="skills-note muted">Sorted by most recent use across workspaces. Each reply counts once per skill. Codex and Antigravity file reads are estimates.</p>
        <select aria-label="Filter skills" value={filter} onChange={e => setFilter(e.target.value)}>
          <option value="all">All library skills</option><option value="unused">Unused here for 30 days</option><option value="scripts">Has scripts</option><option value="clash">Name clashes</option>
        </select>
        {unused.length > 0 && <button className="btn sm" onClick={prune}>Turn off {unused.length} unused here…</button>}
      </div>}
      <div className="skills-head">
        <h3>Library</h3>
        <button className="btn sm" aria-label="Add skill" disabled={loading} onClick={e => open(e, { add: true })}><Plus size={13} />Add skill</button>
      </div>
      {library.length ? (
        <ul className="skills">
          {library.map(s => (
            <li key={s.name} className={s.active ? '' : 'off'}>
              <div className="skill-name">
                <label className="skill-on" title={s.active ? 'On in this workspace' : 'Off in this workspace'}><input type="checkbox" aria-label={`${s.name} on in this workspace`} checked={s.active} onChange={guard(e => call('skills:toggle', workspaceId, s.name, e.target.checked))} /></label>
                <span className="skill-title">{s.name}</span>
                <span className="badge">{scopeLabel(s, workspaceId)}</span>
                <button className="icon-btn skill-more" aria-label={`More for ${s.name}`} onClick={e => open(e, { skill: s })}><MoreHorizontal size={14} /></button>
              </div>
              {s.description ? <div className="skill-desc">{s.description}</div> : null}
              <div className="skill-cover">{coverage(s)}</div>
              <div className="skill-cover">{skillStats(s.usage, workspaceId)}</div>
              {s.commit && <div className="skill-cover" title={s.commit}>GitHub · {s.commit.slice(0, 10)}</div>}
              {s.available && <button className="btn sm" disabled={loading} onClick={() => startReview('update', s)}>Review update</button>}
              {s.changed.length > 0 && <div className="hint warn">Personal copies changed or missing at {s.changed.join(', ')}. Orin keeps edits intact.</div>}
            </li>
          ))}
        </ul>
      ) : <p className="muted pad">{filter === 'all' ? 'The library is empty. Add a skill to use it in this workspace.' : 'No skills match this filter.'}</p>}
      {repository.length ? <><h3 className="skills-group">Repository</h3><FoundList list={repository} workspaceId={workspaceId} /></> : null}
      {personal.length ? <><h3 className="skills-group">Personal folders</h3><p className="muted skills-note">Each CLI loads these by itself. API models get them through Orin.</p><FoundList list={personal} workspaceId={workspaceId} adopt={view.canPlace ? adopt : null} /></> : null}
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
          <MenuItem icon={menu.skill.scope.all ? null : Check} onClick={() => scope(menu.skill, { all: false, workspaces: [workspaceId] })}>Only this workspace</MenuItem>
          <MenuItem icon={menu.skill.scope.all ? Check : null} onClick={() => scope(menu.skill, { all: true })}>All workspaces</MenuItem>
          <MenuSeparator />
          <MenuItem onClick={() => portable(menu.skill)}>Make a copy for other models…</MenuItem>
          <MenuItem onClick={() => adapt(menu.skill)}>Adapt in a conversation</MenuItem>
          <MenuSeparator />
          {['github', 'folder', 'zip'].includes(menu.skill.source) && <MenuItem disabled={loading} onClick={() => startReview('update', menu.skill)}>{menu.skill.source === 'github' ? 'Check for updates…' : 'Review update from source…'}</MenuItem>}
          {menu.skill.rollback && <MenuItem onClick={() => rollback(menu.skill)}>Roll back…</MenuItem>}
          <MenuItem icon={FolderOpen} onClick={guard(() => { close(); return call('skills:reveal', menu.skill.name); })}>Show in Finder</MenuItem>
          <MenuSeparator />
          <MenuItem icon={Trash2} danger onClick={() => remove(menu.skill)}>Remove…</MenuItem>
        </Menu>
      ) : null}
    </div>
  );
}

function FoundList({ list, workspaceId, adopt }) {
  return (
    <ul className="skills">
      {list.map(s => (
        <li key={s.path} title={s.path}>
          <div className="skill-name">
            <label className="skill-on"><input type="checkbox" aria-label={`${s.source} ${s.name} on in this workspace`} checked={s.active} onChange={guard(e => call('skills:external', workspaceId, s.path, e.target.checked))} /></label>
            <span className="skill-title">{s.name}</span><span className="badge">{s.source}</span>
            {adopt && <button className="btn sm" onClick={() => adopt(s)}>Adopt…</button>}
          </div>
          {s.description && <div className="skill-desc">{s.description}</div>}
          {s.usage && <div className="skill-cover">{skillStats(s.usage, workspaceId)}</div>}
          {!s.active && <div className="skill-cover">Off here{s.readers.includes('agy') ? ' · Antigravity still loads this folder' : ''}</div>}
        </li>
      ))}
    </ul>
  );
}

export function SidePanel() {
  const panel = useStore(s => s.ui.panel);
  const workspaceId = useStore(s => s.ui.workspaceId);
  const threadId = useStore(s => s.ui.threadId);
  return (
    <aside className="panel">
      <div className="panel-head drag">
        <h2>{panel === 'git' ? 'Changes' : panel === 'run' ? 'Planner run' : 'Skills'}</h2>
        <button className="icon-btn no-drag" title="Close" onClick={() => setUi({ panel: null })}><X size={15} /></button>
      </div>
      <div className="panel-body">{panel === 'run' ? (threadId ? <RunPanel key={threadId} threadId={threadId} /> : null) : workspaceId ? (panel === 'git' ? <GitPanel key={workspaceId} workspaceId={workspaceId} /> : <SkillsPanel key={workspaceId} workspaceId={workspaceId} />) : null}</div>
    </aside>
  );
}
