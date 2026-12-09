import { useEffect, useMemo } from 'react';
import { useStore, set, call, guard, toast, askConfirm, openThread } from '../store.js';

const STATE = { running: 'Running', paused: 'Paused', finished: 'Finished: apply or discard', applied: 'Applied to your branch', discarded: 'Discarded' };
const TASK = { queued: 'Queued', running: 'Working', done: 'Done', failed: 'Failed', stopped: 'Stopped' };

// The planner run of a conversation: plan, tasks with their engineers, budget use, and the user's Apply or Discard.
export function RunPanel({ threadId }) {
  const all = useStore(s => s.runs);
  const runs = useMemo(() => Object.values(all).filter(r => r.threadId === threadId).sort((a, b) => b.createdAt - a.createdAt), [all, threadId]);
  useEffect(() => { call('planner:runs', threadId).then(list => set(s => ({ runs: { ...s.runs, ...Object.fromEntries(list.map(r => [r.id, r])) } })), toast); }, [threadId]);
  const run = runs[0];
  if (!run) return <p className="muted pad">The run starts with your first message. The Overseer writes a plan, then engineers do each task in their own git worktree.</p>;
  const apply = guard(async () => { if (await askConfirm({ title: 'Apply this run to your branch?', message: 'Orin merges the run branch into the branch you have checked out. A checkpoint is saved first.', confirmLabel: 'Apply' })) { await call('planner:apply', run.id); toast('Run applied to your branch.'); } });
  const discard = guard(async () => { if (await askConfirm({ title: 'Discard this run?', message: 'Its worktrees and branches are deleted. Your branch does not change.', confirmLabel: 'Discard', danger: true })) await call('planner:discard', run.id); });
  const read = Math.round((run.used.plannerRead / run.limits.plannerRead) * 100);
  const closed = run.state === 'applied' || run.state === 'discarded';
  return (
    <div className="run">
      <div className={`run-state ${run.state}`}>{STATE[run.state] || run.state}</div>
      <dl className="run-ledger">
        <dt>Overseer reading</dt><dd>{read}% of its budget</dd>
        <dt>Top tasks</dt><dd>{run.used.top} of {run.limits.top}</dd>
        <dt>Tasks</dt><dd>{run.tasks.length} of {run.limits.dispatches}</dd>
        {run.tasks.some(t => t.tokens) ? <><dt>Engineer tokens</dt><dd>{run.tasks.reduce((n, t) => n + (t.tokens ? t.tokens.input + t.tokens.cached + t.tokens.output : 0), 0).toLocaleString()}</dd></> : null}
      </dl>
      {run.plan ? <details className="run-plan" open={!run.tasks.length}><summary>Plan</summary><pre>{run.plan}</pre></details> : null}
      <ol className="run-tasks">
        {run.tasks.map(t => (
          <li key={t.n} className={`run-task ${t.status}`}>
            {(() => {
              const body = <><span className="run-task-title">{t.n}. {t.title}</span><span className="run-task-meta">{TASK[t.status] || t.status}{t.merged ? ' · merged' : ''} · {t.engineer.label} · {t.strength}</span></>;
              // After Apply or Discard the engineer conversations are gone; the summary stays here.
              return closed ? <div className="run-task-head">{body}</div> : <button className="run-task-head" onClick={guard(() => openThread(t.threadId))} title="Open the engineer's conversation">{body}</button>;
            })()}
            {closed && t.summary ? <p className="run-summary">{t.summary.slice(0, 400)}</p> : null}
            {t.stat ? <pre className="run-stat">{t.stat.split('\n').at(-1)}</pre> : null}
          </li>
        ))}
      </ol>
      {run.state === 'finished' ? <>
        {run.summary ? <p className="run-summary">{run.summary}</p> : null}
        {run.result?.stat ? <pre className="run-stat">{run.result.stat}</pre> : null}
        <div className="form-actions"><button className="btn danger" onClick={discard}>Discard</button><button className="btn primary" onClick={apply}>Apply to my branch</button></div>
      </> : ['running', 'paused'].includes(run.state) ? <div className="form-actions"><button className="btn danger" onClick={discard}>Discard run</button></div> : null}
    </div>
  );
}
