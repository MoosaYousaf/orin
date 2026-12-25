import { useTopLayer } from './useTopLayer.js';
import { useCallback, useEffect, useRef, useState } from 'react';
import { ChevronDown, ChevronRight, Search, RefreshCw, Check, Plus, Terminal, KeyRound, HardDrive, X } from 'lucide-react';
import { Mark } from './Mark.jsx';
import { ProviderLogo, logoOf, companyOf } from './ProviderLogo.jsx';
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

// The models of one connection. Every connection stays mounted, so its list is ready when the user selects its logo.
function ConnectionGroup({ connection, shown, query, current, onPick }) {
  const preset = useStore(s => s.app.presets[connection.preset]);
  const [models, setModels] = useState(preset.models || null);
  const [loading, setLoading] = useState(false);
  const [more, setMore] = useState(false);
  // CLI menus grow from the model catalog or the CLI's own list, so every group asks main for its current list, and
  // asks again when a newer list arrives.
  useEffect(() => {
    if (!connection.ready) return;
    let active = true;
    call('models:list', connection.id).then(list => { if (active) setModels(list); }, toast);
    return () => { active = false; };
  }, [connection.id, connection.ready, connection.modelsAt]);
  // The saved menu shows at once. Then the current Codex binary reports newly released models.
  useEffect(() => {
    if (connection.ready && preset.cli === 'codex') call('models:refresh', connection.id).catch(() => {});
  }, [connection.id, connection.ready, preset.cli]);
  const load = guard(async () => { setLoading(true); try { const list = await call('models:refresh', connection.id); setModels(list); toast(`${connection.name}: ${list.filter(m => m.id).length} models.`); } finally { setLoading(false); } });
  const remove = guard(() => call('models:hide-family', connection.id, true));
  const q = query.trim().toLowerCase();
  if (!q && !shown) return null;
  const company = companyOf(connection);
  const visible = (models || []).filter(m => !q || [m.id, m.label, connection.name, company].some(text => text.toLowerCase().includes(q)));
  const custom = q && (preset.kind !== 'cli' || preset.customModels) && connection.ready && !visible.some(m => m.id.toLowerCase() === q);
  if (q && !visible.length && !custom) return null;
  // The newest model of each family shows first; older ones are under "More models". A search shows every match, and
  // the selected model always stays visible.
  const isSelected = m => current.connectionId === connection.id && current.model === m.id;
  const latest = q ? visible : visible.filter(m => !m.older || isSelected(m));
  const older = q ? [] : visible.filter(m => m.older && !isSelected(m));
  const item = m => {
    const selected = isSelected(m);
    return (
      <button key={m.id || 'default'} aria-current={selected || undefined} title={m.id && m.id !== m.label ? m.id : undefined} className={`pick-item ${selected ? 'selected' : ''} ${m.older ? 'older' : ''}`} disabled={!connection.ready} onClick={() => onPick(connection.id, m.id)}>
        <span className="pick-label">{m.label}</span>
        <span className="pick-end">
          {m.isNew ? <span className="pick-tag">New</span> : null}
          {selected ? <Check size={16} /> : <Plus size={15} className="pick-add" />}
        </span>
      </button>
    );
  };
  return (
    <section className="pick-group" aria-label={connection.name}>
      <div className="pick-group-head">
        <ProviderLogo connection={connection} size={17} />
        <strong className="pick-group-name">{connection.name}</strong>
        <span className="pick-group-by">{[company, routeLabel[connection.route]].filter(Boolean).join(' · ')}</span>
        <span className="pick-group-actions">
          {current.connectionId !== connection.id ? <button className="icon-btn sm pick-remove" title="Remove this family from the menu" aria-label={`Remove ${connection.name} from the menu`} onClick={remove}><X size={13} /></button> : null}
          {connection.ready ? <button className="icon-btn sm" title="Reload models" aria-label={`Reload ${connection.name} models`} onClick={load}><RefreshCw size={13} className={loading ? 'spinning' : ''} /></button> : null}
        </span>
      </div>
      {!connection.ready ? <div className="pick-note">{connection.detail}</div> : null}
      {connection.ready && models && !models.length && !q ? <button className="pick-item muted" onClick={load}>Load available models</button> : null}
      {latest.map(item)}
      {older.length ? <>
        <button className="pick-item pick-more" aria-expanded={more} onClick={() => setMore(was => !was)}>
          <span className="pick-label">More models</span>
          <span className="pick-end"><span className="pick-more-count">{older.length}</span>{more ? <ChevronDown size={15} /> : <ChevronRight size={15} />}</span>
        </button>
        {more ? older.map(item) : null}
      </> : null}
      {custom ? <button className="pick-item" onClick={() => onPick(connection.id, query.trim())}><span className="pick-label">Use model <code>{query.trim()}</code></span></button> : null}
    </section>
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
  const [family, setFamily] = useState(null);
  const all = useStore(s => s.app.connections);
  const hiddenFamilies = useStore(s => s.app.preferences?.hiddenFamilies) || [];
  // Removed families leave the menu; the conversation's own family always stays, so its model can still be changed.
  const connections = all.filter(c => !hiddenFamilies.includes(c.id) || c.id === thread.connectionId);
  const removed = all.filter(c => hiddenFamilies.includes(c.id) && c.id !== thread.connectionId).length;
  const close = useCallback(() => { setOpen(false); setQuery(''); setFamily(null); onDismiss?.(); }, [onDismiss]);
  const ref = useDismiss(open, close);
  useTopLayer(ref, open);
  const connection = connections.find(c => c.id === thread.connectionId);
  // The rail lists the connections by route. The menu opens on the conversation's own connection.
  const rail = ORDER.map(route => connections.filter(c => c.route === route)).filter(list => list.length);
  const flat = rail.flat();
  const shown = flat.find(c => c.id === family) || connection || flat.find(c => c.ready) || flat[0];
  const searching = !!query.trim();
  const twin = c => c.route === 'key' && logoOf(c) && flat.some(o => o !== c && logoOf(o) === logoOf(c));
  // Up and Down stay in the rail or in the list. Left and Right move between them.
  const keys = e => {
    const pop = e.currentTarget, inRail = e.target.closest('.pick-rail');
    const across = !e.target.matches('input') && !e.altKey && !e.metaKey && !e.ctrlKey && (inRail ? e.key === 'ArrowRight' : e.key === 'ArrowLeft');
    if (across) {
      e.preventDefault();
      const order = inRail ? ['.pick-group .pick-item.selected:enabled', '.pick-group .pick-item:enabled', '.pick-search input'] : ['.pick-family[aria-pressed="true"]', '.pick-family'];
      order.map(selector => pop.querySelector(selector)).find(Boolean)?.focus();
      return;
    }
    listKeys(e, inRail || pop.querySelector('.pick-main'), { selector: inRail ? 'button' : 'input, .pick-item, .pick-foot' });
  };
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
        <div popover="manual" className="popover picker-pop model-pop" role="dialog" aria-label={onChoose ? 'Choose the model to compare with' : 'Choose a model'} onKeyDown={keys}>
          <div className="pick-rail" role="group" aria-label="Providers">
            {rail.map(list => (
              <div key={list[0].route} className="pick-route" role="group" aria-label={routeLabel[list[0].route]}>
                {list.map(c => (
                  <button key={c.id} className={`pick-family ${c.ready ? '' : 'off'}`} aria-pressed={!searching && c === shown} aria-label={c.name} title={`${c.name} · ${routeLabel[c.route]}`} onClick={() => { setQuery(''); setFamily(c.id); }}>
                    <ProviderLogo connection={c} size={19} />
                    {twin(c) ? <KeyRound size={10} className="pick-family-key" /> : null}
                  </button>
                ))}
              </div>
            ))}
            <button className="pick-family pick-connect" title="Add a CLI" aria-label="Add a CLI" onClick={() => { close(); setUi({ settings: 'subscriptions', addCli: true }); }}><Terminal size={16} /></button>
            <button className="pick-family pick-connect" title="Add API keys or local models" aria-label="Add API keys or local models" onClick={() => { close(); setUi({ settings: 'models' }); }}><Plus size={16} /></button>
          </div>
          <div className="pick-main">
            <label className="pick-search"><Search size={16} /><input autoFocus value={query} onChange={e => setQuery(e.target.value)} placeholder="Search" aria-label="Search models or type a model id" /></label>
            <div className="pick-scroll">
              {flat.map(c => <ConnectionGroup key={c.id} connection={c} shown={c === shown} query={query} current={thread} onPick={pick} />)}
              {searching ? <div className="pick-note pick-none">No model matches.</div> : null}
            </div>
            {/* The Overseer plans and reviews on the model chosen above; engineers make the changes. It needs a git workspace. */}
            {!searching && code && !onChoose ? (
              <button aria-pressed={!!thread.planner} className={`pick-item overseer-item ${thread.planner ? 'selected' : ''}`} title="Claude Code, Codex, API, or local models can plan." onClick={guard(async () => { close(); await call('thread:settings', thread.id, { planner: !thread.planner }); })}>
                <Mark size={17} />
                <span className="option-text"><span className="pick-label">Overseer</span><span className="option-detail">{thread.planner ? 'On. Your model plans and reviews. Select again to turn it off.' : 'Your model plans and reviews. Engineers on your other plans make each change.'}</span></span>
                {thread.planner ? <span className="pick-end"><Check size={16} /></span> : null}
              </button>
            ) : null}
            {removed ? <button className="pick-foot pick-restore" onClick={guard(() => call('models:hide-family', null, false))}>Show {removed} removed {removed === 1 ? 'family' : 'families'}</button> : null}
          </div>
        </div>
      ) : null}
    </div>
  );
}
