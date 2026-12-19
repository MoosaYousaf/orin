import { Plus, X } from 'lucide-react';
import { useStore, fitsView, fillSlot, closeSlot, newThread, guard } from '../store.js';

export function EmptyPane({ index }) {
  const threads = useStore(s => s.app.threads);
  const workspaces = useStore(s => s.app.workspaces);
  const view = useStore(s => s.ui.view);
  const panes = useStore(s => s.ui.panes);
  const recent = threads
    .filter(t => t.task == null && !panes.includes(t.id) && fitsView(workspaces.find(w => w.id === t.workspaceId), view))
    .toSorted((a, b) => b.updatedAt - a.updatedAt)
    .slice(0, 8);
  return (
    <div className="thread empty-pane">
      <header className="topbar drag">
        <div className="crumbs no-drag"><span className="crumb-title">Empty pane</span></div>
        <div className="top-actions no-drag">
          <button className="icon-btn" aria-label="Close pane" title="Close pane" onClick={() => closeSlot(index)}><X size={15} /></button>
        </div>
      </header>
      <div className="empty-pane-body">
        <button className="btn primary" onClick={guard(() => newThread(undefined, { slot: index }))}><Plus size={14} /> New conversation</button>
        {recent.length > 0 && (
          <div className="empty-pane-list">
            {recent.map(t => {
              const ws = workspaces.find(w => w.id === t.workspaceId);
              return (
                <button key={t.id} className="empty-pane-row" onClick={guard(() => fillSlot(index, t.id))}>
                  <span>{t.title}</span>
                  {ws ? <span className="muted">{ws.name}</span> : null}
                </button>
              );
            })}
          </div>
        )}
      </div>
    </div>
  );
}
