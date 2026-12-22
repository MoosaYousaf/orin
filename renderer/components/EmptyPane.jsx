import { useState } from 'react';
import { Plus, X } from 'lucide-react';
import { useStore, fitsView, fillSlot, closeSlot, newThread, openThread, guard } from '../store.js';
import { Menu, MenuItem } from './Menu.jsx';

export function WorkspacePicker({ index, workspace }) {
  const { threads, workspaces } = useStore(s => s.app);
  const view = useStore(s => s.ui.view);
  const [anchor, setAnchor] = useState(null);
  const [selected, select] = useState(null);
  const [query, search] = useState('');
  const current = workspaces.find(w => w.id === selected) || workspace;
  const local = fitsView(current, view);
  const close = () => { setAnchor(null); select(null); search(''); };
  const act = fn => guard(() => { close(); return fn(); });
  const recent = threads.filter(t => t.workspaceId === current?.id && !t.provisional && t.task == null &&
    t.title.toLowerCase().includes(query.toLowerCase())).toSorted((a,b) => b.updatedAt - a.updatedAt);
  return <>
    <button className="crumb-ws" aria-label={`${workspace?.name || 'No workspace'}: choose workspace and conversation`} title={workspace?.name || 'Choose workspace'}
      aria-haspopup="dialog" aria-expanded={!!anchor} onClick={e => anchor ? close() : setAnchor(e.currentTarget)}>{workspace?.name || 'Choose workspace'}</button>
    {anchor && <Menu trigger={anchor} anchor={anchor.getBoundingClientRect()} onClose={close} role="dialog" label="Choose workspace and conversation">
      <div className="pane-picker">
        <select aria-label="Destination workspace" value={current?.id} onChange={e => { select(e.target.value); search(''); }}>
          {workspaces.toSorted((a,b) => Number(b.id === workspace?.id) - Number(a.id === workspace?.id)).map(w =>
            <option key={w.id} value={w.id}>{w.name}{fitsView(w, view) ? '' : w.kind === 'code' ? ' · Switch to Code' : ' · Switch to Chat'}</option>)}
        </select>
        <MenuItem role={undefined} icon={Plus} disabled={!current} onClick={act(() => newThread(current.id, local ? { slot: index } : {}))}>New conversation</MenuItem>
        <input type="search" aria-label="Search conversations" placeholder="Search conversations" value={query} onChange={e => search(e.target.value)} />
        <div className="pane-recent">
          {recent.map(t => <MenuItem role={undefined} key={t.id} onClick={act(() => local ? fillSlot(index, t.id) : openThread(t.id))}>{t.title}</MenuItem>)}
          {!recent.length && <div className="pad muted">No conversations found</div>}
        </div>
      </div>
    </Menu>}
  </>;
}

export function EmptyPane({ index }) {
  const request = useStore(s => s.ui.pending?.[index]);
  const workspace = useStore(s => s.app.workspaces.find(w => w.id === (request?.workspaceId || s.ui.workspaceId)));
  return (
    <div className="thread empty-pane">
      <header className="topbar drag">
        <div className="crumbs no-drag"><WorkspacePicker index={index} workspace={workspace} /></div>
        <div className="top-actions no-drag">
          <button className="icon-btn" aria-label="Close pane" title="Close pane" onClick={() => closeSlot(index)}><X size={15} /></button>
        </div>
      </header>
      <div className="empty-pane-body">
        {request && !request.failed ? 'Opening conversation…' :
          <button className="btn primary" onClick={guard(() => newThread(workspace?.id, { slot: index }))}>
            <Plus size={14} />{request ? 'Retry' : 'New conversation'}
          </button>}
      </div>
    </div>
  );
}
