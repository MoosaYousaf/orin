import { useCallback, useEffect, useRef, useState } from 'react';
import { ChevronDown, ChevronRight, Search, RefreshCw, Check, Terminal, KeyRound, HardDrive, X } from 'lucide-react';
import { Mark } from './Mark.jsx';
import { useStore, call, guard, setUi, toast } from '../store.js';
import { routeLabel } from '../labels.js';

export const routeIcon = { subscription: Terminal, key: KeyRound, local: HardDrive };
const OverseerIcon = ({ size }) => <Mark size={size} />;
const ORDER = ['subscription', 'key', 'local'];

// Closes a popover on Escape or a click outside it.
export function useDismiss(open, close) {
  const ref = useRef(null);
  useEffect(() => {
    if (!open) return;
    const onDown = e => { if (ref.current && !ref.current.contains(e.target)) close(); };
    const onKey = e => { if (e.key === 'Escape') close(); };
    document.addEventListener('mousedown', onDown);
    document.addEventListener('keydown', onKey);
    return () => { document.removeEventListener('mousedown', onDown); document.removeEventListener('keydown', onKey); };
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
  const hiddenCount = useStore(s => s.app.preferences?.hiddenModels?.[connection.id]?.length || 0);
  const [models, setModels] = useState(preset.models || null);
  const [loading, setLoading] = useState(false);
  const [closed, setClosed] = useState(() => readCollapsed().has(connection.id));
  const toggle = () => setClosed(was => {
    const set = readCollapsed();
    if (was) set.delete(connection.id); else set.add(connection.id);
    localStorage.setItem(COLLAPSED, JSON.stringify([...set]));
    return !was;
  });
  // CLI menus grow from the model catalog or the CLI's own list, so every group asks main for its current list.
  useEffect(() => { if (connection.ready) call('models:list', connection.id).then(setModels, toast); }, [connection.id, connection.ready, hiddenCount]);
  const load = guard(async () => { setLoading(true); try { const list = await call('models:refresh', connection.id); setModels(list); toast(`${connection.name}: ${list.filter(m => m.id).length} models.`); } finally { setLoading(false); } });
  const hide = guard(async (id, hidden = true) => setModels(await call('models:hide', connection.id, id, hidden)));
  const q = query.trim().toLowerCase();
  const visible = (models || []).filter(m => !q || m.id.toLowerCase().includes(q) || m.label.toLowerCase().includes(q) || connection.name.toLowerCase().includes(q));
  const custom = q && (preset.kind !== 'cli' || preset.customModels) && connection.ready && !visible.some(m => m.id.toLowerCase() === q);
  if (q && !visible.length && !custom) return null;
  const open = !closed || !!q;
  return (
    <div className="pick-group">
      <div className="pick-group-head">
        <button className="pick-group-toggle" aria-expanded={open} onClick={toggle} disabled={!!q} title={open ? 'Close this family' : 'Open this family'}>
          {open ? <ChevronDown size={12} /> : <ChevronRight size={12} />}<span>{connection.name}</span>
        </button>
        {connection.ready ? <button className="icon-btn sm" title="Reload models" onClick={load}><RefreshCw size={12} className={loading ? 'spinning' : ''} /></button> : null}
      </div>
      {open ? <>
        {!connection.ready ? <div className="pick-note">{connection.detail}</div> : null}
        {connection.ready && models && !models.length && !q ? <button className="pick-item muted" onClick={load}>Load available models</button> : null}
        {visible.map(m => {
          const selected = !current.overseer && current.connectionId === connection.id && current.model === m.id;
          return (
            <div key={m.id || 'default'} className="pick-row">
              <button className={`pick-item ${selected ? 'selected' : ''}`} disabled={!connection.ready} onClick={() => onPick(connection.id, m.id)}>
                <span className="pick-label">{m.label}</span>
                {m.isNew ? <span className="pick-new">New</span> : null}
                {m.label !== m.id && m.id ? <span className="pick-id">{m.id}</span> : null}
                {selected ? <Check size={14} className="pick-check" /> : null}
              </button>
              {m.id && !selected ? <button className="pick-hide" title="Remove from this list" aria-label={`Remove ${m.label} from the list`} onClick={() => hide(m.id)}><X size={12} /></button> : null}
            </div>
          );
        })}
        {custom ? <button className="pick-item" onClick={() => onPick(connection.id, query.trim())}>Use model <code>{query.trim()}</code></button> : null}
        {hiddenCount && !q ? <button className="pick-item muted pick-restore" onClick={() => hide(null, false)}>Show {hiddenCount} removed {hiddenCount === 1 ? 'model' : 'models'}</button> : null}
      </> : null}
    </div>
  );
}

export function ModelPicker({ thread, label, disabled, openKey }) {
  const [open, setOpen] = useState(false);
  useOpenOn(disabled ? null : openKey, useCallback(() => setOpen(true), []));
  const [query, setQuery] = useState('');
  const connections = useStore(s => s.app.connections);
  const close = useCallback(() => { setOpen(false); setQuery(''); }, []);
  const ref = useDismiss(open, close);
  const connection = connections.find(c => c.id === thread.connectionId);
  const Icon = thread.overseer ? OverseerIcon : routeIcon[connection?.route] || Terminal;
  const pick = guard(async (connectionId, model) => { close(); await call('thread:settings', thread.id, { connectionId, model }); });
  return (
    <div className="picker" ref={ref}>
      <button className="chip" disabled={disabled} onClick={() => setOpen(!open)} title={disabled ? 'Wait for the reply to finish' : 'Choose a model'}>
        <Icon size={13} /> <span className="chip-label">{label}</span> <ChevronDown size={13} />
      </button>
      {open ? (
        <div className="popover picker-pop">
          <label className="pick-search"><Search size={14} /><input autoFocus value={query} onChange={e => setQuery(e.target.value)} placeholder="Search models or type a model id" /></label>
          <div className="pick-scroll">
            {!query.trim() ? (
              <button className={`pick-item overseer-item ${thread.overseer ? 'selected' : ''}`} onClick={guard(async () => { close(); await call('thread:settings', thread.id, { overseer: true }); })}>
                <span className="option-text"><span className="pick-label"><Mark size={13} /> Overseer</span><span className="option-detail">Chooses the model and effort for each message, and avoids plans near their limit.</span></span>
                {thread.overseer ? <Check size={14} className="pick-check" /> : null}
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
  const current = options.find(o => o.id === value) || options[0];
  return (
    <div className="picker" ref={ref}>
      <button className={`chip ${danger ? 'danger' : ''}`} disabled={disabled} onClick={() => setOpen(!open)} title={title} aria-haspopup="listbox" aria-expanded={open} aria-label={name}>
        <span className="chip-label">{current?.label}</span> <ChevronDown size={13} />
      </button>
      {open ? (
        <div className={`popover picker-pop option-pop ${align} ${options.some(o => o.detail) ? 'wide' : ''}`} role="listbox" aria-label={name}>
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
