import { useTopLayer } from './useTopLayer.js';
import { useCallback, useEffect, useRef, useState } from 'react';
import { ChevronDown, ChevronRight, Search, RefreshCw, Check, Terminal, KeyRound, HardDrive, X } from 'lucide-react';
import { Mark } from './Mark.jsx';
import { useStore, call, guard, setUi, toast } from '../store.js';
import { routeLabel } from '../labels.js';
import { listKeys, useReturnFocus } from '../focus.js';

export const routeIcon = { subscription: Terminal, key: KeyRound, local: HardDrive };
const OverseerIcon = ({ size }) => <Mark size={size} />;
const ORDER = ['subscription', 'key', 'local'];

// Closes a popover on Escape, a click outside it, or a move of the focus out of it. The focus goes back to its opener.
export function useDismiss(open, close) {
  const ref = useRef(null);
  useReturnFocus(open);
  useEffect(() => {
    if (!open) return;
    const onDown = e => { if (ref.current && !ref.current.contains(e.target)) close(); };
    const onKey = e => { if (e.key === 'Escape') close(); };
    document.addEventListener('mousedown', onDown);
    document.addEventListener('focusin', onDown);
    document.addEventListener('keydown', onKey);
    return () => { document.removeEventListener('mousedown', onDown); document.removeEventListener('focusin', onDown); document.removeEventListener('keydown', onKey); };
  }, [open, close]);
  return ref;
}

// The /model, /effort, and /access commands open a picker through a window event that names it.
export function useOpenOn(key, open) {
  useEffect(() => {
    if (!key) return;
    const onOpen = e => { if (e.detail === key) open(); };
    window.addEventListener('orin-picker', onOpen);
    return () => window.removeEventListener('orin-picker', onOpen);
  }, [key, open]);
}

// Which model families (connections) the user closed in the menu. A search opens them all.
const COLLAPSED = 'orin.collapsedModelGroups';
const readCollapsed = () => { try { return new Set(JSON.parse(localStorage.getItem(COLLAPSED)) || []); } catch { return new Set(); } };

function ConnectionGroup({ connection, query, current, onPick }) {
  const preset = useStore(s => s.app.presets[connection.preset]);
  const [models, setModels] = useState(preset.models || null);
  const [loading, setLoading] = useState(false);
  const [closed, setClosed] = useState(() => readCollapsed().has(connection.id));
  const [more, setMore] = useState(false);
  const toggle = () => setClosed(was => {
    const set = readCollapsed();
    if (was) set.delete(connection.id); else set.add(connection.id);
    localStorage.setItem(COLLAPSED, JSON.stringify([...set]));
    return !was;
  });
  // CLI menus grow from the model catalog or the CLI's own list, so every group asks main for its current list.
  useEffect(() => {
    if (!connection.ready) return;
    let active = true;
    const show = list => { if (active) setModels(list); };
    // Show the saved menu immediately, then ask the current Codex binary for newly released models.
    call('models:list', connection.id).then(show, toast).then(() => {
      if (active && preset.cli === 'codex') call('models:refresh', connection.id).then(show, () => {});
    });
    return () => { active = false; };
  }, [connection.id, connection.ready, preset.cli]);
  const load = guard(async () => { setLoading(true); try { const list = await call('models:refresh', connection.id); setModels(list); toast(`${connection.name}: ${list.filter(m => m.id).length} models.`); } finally { setLoading(false); } });
  const remove = guard(() => call('models:hide-family', connection.id, true));
  const q = query.trim().toLowerCase();
  const visible = (models || []).filter(m => !q || m.id.toLowerCase().includes(q) || m.label.toLowerCase().includes(q) || connection.name.toLowerCase().includes(q));
  const custom = q && (preset.kind !== 'cli' || preset.customModels) && connection.ready && !visible.some(m => m.id.toLowerCase() === q);
  if (q && !visible.length && !custom) return null;
  const open = !closed || !!q;
  // The newest model of each family shows first; older ones are under "More models". A search shows every match, and
  // the selected model always stays visible.
  const isSelected = m => current.connectionId === connection.id && current.model === m.id;
  const latest = q ? visible : visible.filter(m => !m.older || isSelected(m));
  const older = q ? [] : visible.filter(m => m.older && !isSelected(m));
  const item = m => {
    const selected = isSelected(m);
    return (
      <button key={m.id || 'default'} aria-current={selected || undefined} className={`pick-item ${selected ? 'selected' : ''}`} disabled={!connection.ready} onClick={() => onPick(connection.id, m.id)}>
        <span className="pick-label">{m.label}</span>
        {m.isNew ? <span className="pick-new">New</span> : null}
        {m.label !== m.id && m.id ? <span className="pick-id">{m.id}</span> : null}
        {selected ? <Check size={14} className="pick-check" /> : null}
      </button>
    );
  };
  return (
    <div className="pick-group">
      <div className="pick-group-head">
        <button className="pick-group-toggle" aria-expanded={open} onClick={toggle} disabled={!!q} title={open ? 'Close this family' : 'Open this family'}>
          {open ? <ChevronDown size={12} /> : <ChevronRight size={12} />}<span>{connection.name}</span>
        </button>
        <span className="pick-group-actions">
          {connection.ready ? <button className="icon-btn sm" title="Reload models" aria-label={`Reload ${connection.name} models`} onClick={load}><RefreshCw size={12} className={loading ? 'spinning' : ''} /></button> : null}
          {current.connectionId !== connection.id ? <button className="icon-btn sm pick-remove" title="Remove this family from the menu" aria-label={`Remove ${connection.name} from the menu`} onClick={remove}><X size={12} /></button> : null}
        </span>
      </div>
      {open ? <>
        {!connection.ready ? <div className="pick-note">{connection.detail}</div> : null}
        {connection.ready && models && !models.length && !q ? <button className="pick-item muted" onClick={load}>Load available models</button> : null}
        {latest.map(item)}
        {older.length ? <>
          <button className="pick-item pick-more" aria-expanded={more} onClick={() => setMore(was => !was)}>
            <span className="pick-label">More models</span><span className="pick-more-count">{older.length}</span>
            {more ? <ChevronDown size={13} className="pick-check" /> : <ChevronRight size={13} className="pick-check" />}
          </button>
          {more ? <div className="pick-older">{older.map(item)}</div> : null}
        </> : null}
        {custom ? <button className="pick-item" onClick={() => onPick(connection.id, query.trim())}>Use model <code>{query.trim()}</code></button> : null}
      </> : null}
    </div>
  );
}

// The route after the model name ("Opus 5.5 · Claude Code") is its own span, so a narrow composer row can hide it.
const chipLabel = label => {
  const at = label.indexOf(' · ');
  return at < 0 ? label : <>{label.slice(0, at)}<span className="chip-route">{label.slice(at)}</span></>;
};

// onChoose turns the menu into a chooser (Compare): it opens at once, a pick calls onChoose instead of changing the
// conversation's model, and closing without a pick calls onDismiss. The Overseer row is left out.
export function ModelPicker({ thread, label, disabled, openKey, onChoose, onDismiss }) {
  const [open, setOpen] = useState(!!onChoose);
  useOpenOn(disabled ? null : openKey, useCallback(() => setOpen(true), []));
  const [query, setQuery] = useState('');
  const all = useStore(s => s.app.connections);
  const hiddenFamilies = useStore(s => s.app.preferences?.hiddenFamilies) || [];
  // Removed families leave the menu; the conversation's own family always stays, so its model can still be changed.
  const connections = all.filter(c => !hiddenFamilies.includes(c.id) || c.id === thread.connectionId);
  const removed = all.filter(c => hiddenFamilies.includes(c.id) && c.id !== thread.connectionId).length;
  const close = useCallback(() => { setOpen(false); setQuery(''); onDismiss?.(); }, [onDismiss]);
  const ref = useDismiss(open, close);
  useTopLayer(ref, open);
  const connection = connections.find(c => c.id === thread.connectionId);
  const Icon = thread.planner ? OverseerIcon : routeIcon[connection?.route] || Terminal;
  const code = useStore(s => s.app.workspaces.find(w => w.id === thread.workspaceId)?.kind === 'code');
  const pick = guard(async (connectionId, model) => {
    if (onChoose) { setOpen(false); setQuery(''); onChoose(connectionId, model); return; }
    close(); await call('thread:settings', thread.id, { connectionId, model });
  });
  return (
    <div className="picker model-picker" ref={ref}>
      <button className="chip" disabled={disabled} aria-haspopup="dialog" aria-expanded={open} onClick={() => (open ? close() : setOpen(true))} title={disabled ? 'Wait for the reply to finish' : onChoose ? 'Choose the model to compare with' : 'Choose a model'}>
        <Icon size={13} /> <span className="chip-label">{chipLabel(label)}</span> <ChevronDown size={13} />
      </button>
      {open ? (
        <div popover="manual" className="popover picker-pop" role="dialog" aria-label={onChoose ? 'Choose the model to compare with' : 'Choose a model'}
          onKeyDown={e => listKeys(e, e.currentTarget, { selector: 'input, .pick-item, .pick-group-toggle, .pick-foot' })}>
          <label className="pick-search"><Search size={14} /><input autoFocus value={query} onChange={e => setQuery(e.target.value)} placeholder="Search models or type a model id" aria-label="Search models or type a model id" /></label>
          <div className="pick-scroll">
            {/* The Overseer plans and reviews on the model chosen below; engineers make the changes. It needs a git workspace. */}
            {!query.trim() && code && !onChoose ? (
              <button aria-pressed={!!thread.planner} className={`pick-item overseer-item ${thread.planner ? 'selected' : ''}`} onClick={guard(async () => { close(); await call('thread:settings', thread.id, { planner: !thread.planner }); })}>
                <span className="option-text"><span className="pick-label"><Mark size={13} /> Overseer</span><span className="option-detail">{thread.planner ? 'On. The model you choose below plans and reviews. Select again to turn it off.' : 'The model you choose plans and reviews; engineers on your other plans make each change in its own git worktree.'} Claude Code, Codex, API, or local models can plan.</span></span>
                {thread.planner ? <Check size={14} className="pick-check" /> : null}
              </button>
            ) : null}
            {ORDER.map(route => {
              const list = connections.filter(c => c.route === route);
              if (!list.length) return null;
              return (
                <div key={route} className="pick-route">
                  <div className="pick-route-label">{routeLabel[route]}</div>
                  {list.map(c => <ConnectionGroup key={c.id} connection={c} query={query} current={thread} onPick={pick} />)}
                </div>
              );
            })}
          </div>
          {removed ? <button className="pick-foot pick-restore" onClick={guard(() => call('models:hide-family', null, false))}>Show {removed} removed {removed === 1 ? 'family' : 'families'}</button> : null}
          <button className="pick-foot" onClick={() => { close(); setUi({ settings: 'models' }); }}>Add API keys or local models…</button>
        </div>
      ) : null}
    </div>
  );
}

// A short list of choices (access mode, effort) in the same popover as the model list. Native selects use the
// system menu, which ignores the theme and opens scrolled to the selected item.
export function OptionPicker({ options, value, onPick, disabled, title, danger, label: name, align = 'start', openKey }) {
  const [open, setOpen] = useState(false);
  useOpenOn(disabled ? null : openKey, useCallback(() => setOpen(true), []));
  const close = useCallback(() => setOpen(false), []);
  const ref = useDismiss(open, close);
  useTopLayer(ref, open);
  const current = options.find(o => o.id === value) || options[0];
  return (
    <div className="picker" ref={ref}>
      <button className={`chip ${danger ? 'danger' : ''}`} disabled={disabled} onClick={() => setOpen(!open)} title={title} aria-haspopup="listbox" aria-expanded={open} aria-label={name ? `${name}: ${current?.label}` : undefined} data-picker={name}>
        <span className="chip-label">{current?.label}</span> <ChevronDown size={13} />
      </button>
      {open ? (
        <div popover="manual" className={`popover picker-pop option-pop ${align} ${options.some(o => o.detail) ? 'wide' : ''}`} role="listbox" aria-label={name}
          onKeyDown={e => listKeys(e, e.currentTarget)}>
          <div className="pick-scroll">
            {options.map(o => (
              <button key={o.id} role="option" aria-selected={o.id === value} className={`pick-item option-item ${o.id === value ? 'selected' : ''} ${o.danger ? 'danger' : ''}`} onClick={() => { close(); if (o.id !== value) onPick(o.id); }}>
                <span className="option-text"><span className="pick-label">{o.label}</span>{o.detail ? <span className="option-detail">{o.detail}</span> : null}</span>
                {o.id === value ? <Check size={14} className="pick-check" /> : null}
              </button>
            ))}
          </div>
        </div>
      ) : null}
    </div>
  );
}
