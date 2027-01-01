import { useEffect, useMemo } from 'react';
import { useStore, getState, set, call, guard, toast, askConfirm, openThread, errorText, loadRuns } from '../store.js';

const unchanged = run => run.state === 'finished' && !run.result?.stat;
const stateOf = run => (unchanged(run) ? 'Finished: no file changes' : STATE[run.state] || run.state);
const STATE = { running: 'Running', paused: 'Paused', finished: 'Finished: apply or discard', applied: 'Applied to your branch', discarded: 'Discarded' };
const checkText = check => (!check ? '' : check.running ? ' · checking' : check.passed ? ' · check passed' : ' · check failed');
const min = ms => Math.floor(ms / 60000);
const TASK = { queued: 'Queued', running: 'Working', done: 'Done', failed: 'Failed', stopped: 'Stopped' };

// The planner runs of a conversation: the latest in full, and every earlier finished run that still waits for Apply or Discard.
export function RunPanel({ threadId }) {
  const all = useStore(s => s.runs);
  const runs = useMemo(() => Object.values(all).filter(r => r.threadId === threadId).sort((a, b) => b.createdAt - a.createdAt), [all, threadId]);
  useEffect(() => { loadRuns(threadId).catch(toast); }, [threadId]);
  const [latest, ...earlier] = runs;
  if (!latest) return <p className="muted pad">The run starts with your first message. The Overseer writes a plan, then engineers do each task in their own git worktree.</p>;
  return <>
    {earlier.filter(run => run.state === 'finished').map(run => <Run key={run.id} run={run} earlier />)}
    <Run key={latest.id} run={latest} />
  </>;
}

function RunActions({ run }) {
  const busy = useStore(s => !!s.plannerAction);
  const applyError = useStore(s => s.plannerApplyErrors?.[run.id]);
  const finished = run.state === 'finished';
  const act = guard(async action => {
    if (getState().plannerAction) return;
    set({ plannerAction: true });
    const applying = action === 'apply';
    try {
      const confirmed = await askConfirm(applying
        ? { title: `Apply run ${run.id} to your branch?`, message: 'Orchestaff merges the run branch into the branch you have checked out. A checkpoint is saved first.', confirmLabel: 'Apply' }
        : { title: `Discard run ${run.id}?`, message: 'Its worktrees and branches are deleted. Your branch does not change.', confirmLabel: 'Discard', danger: true });
      if (!confirmed) return;
      await call(`planner:${action}`, run.id);
      set(s => {
        const plannerApplyErrors = { ...s.plannerApplyErrors };
        delete plannerApplyErrors[run.id];
        return { plannerApplyErrors };
      });
      if (applying) toast('Run applied to your branch.');
    } catch (error) {
      if (!applying) throw error;
      const message = errorText(error);
      set(s => ({ plannerApplyErrors: { ...s.plannerApplyErrors, [run.id]: message } }));
    } finally {
      set({ plannerAction: false });
    }
  });
  return <>
    {applyError ? <p className="danger-text" role="alert" style={{ margin: 0, overflowWrap: 'anywhere' }}>Apply failed: {applyError}</p> : null}
    <div className="form-actions">
      <button className="btn danger" disabled={busy} onClick={() => act('discard')}>{finished ? 'Discard' : 'Discard run'}</button>
      {finished && !unchanged(run) ? <button className="btn primary" disabled={busy} onClick={() => act('apply')}>Apply to my branch</button> : null}
    </div>
  </>;
}

function Items({ title, items }) {
  return <details className="run-plan" open><summary>{title} ({items.length})</summary><ul className="run-items">{items.map((text, i) => <li key={i}>{text}</li>)}</ul></details>;
}

function Run({ run, earlier = false }) {
  const approvals = useStore(s => s.approvals);
  const waitingThreads = useMemo(() => new Set(approvals.map(a => a.threadId)), [approvals]);
  if (earlier) return (
    <section className="run" aria-label={`Earlier run ${run.id}`}>
      <div className="run-state">Earlier run {run.id} · {stateOf(run)}</div>
      {run.summary || run.result?.stat ? <details className="run-plan">
        <summary>Run summary</summary>
        {run.summary ? <p className="run-summary">{run.summary}</p> : null}
        {run.result?.stat ? <pre className="run-stat">{run.result.stat}</pre> : null}
      </details> : null}
      <RunActions run={run} />
    </section>
  );
  const read = Math.round((run.used.plannerRead / run.limits.plannerRead) * 100);
  const closed = run.state === 'applied' || run.state === 'discarded';
  return (
    <div className="run">
      <div className={`run-state ${run.state}`}>{stateOf(run)}</div>
      <dl className="run-ledger">
        <dt>Overseer reading</dt><dd>{read}% of its budget</dd>
        <dt>Top tasks</dt><dd>{run.used.top} of {run.limits.top}</dd>
        <dt>Tasks</dt><dd>{run.tasks.length} of {run.limits.dispatches}</dd>
        {run.loop ? <><dt>Time</dt><dd>{min(run.loop.ms)} of {run.limits.targetMinutes || 60} min</dd></> : null}
        {run.timing?.length ? <><dt>Engineer time</dt><dd>{run.timing.map(x => `${x.label} ${Math.round(x.ms / 60000)} min (${x.rounds})`).join(' · ')}</dd></> : null}
        {run.tasks.some(t => t.tokens) ? <><dt>Engineer tokens</dt><dd>{run.tasks.reduce((n, t) => n + (t.tokens ? t.tokens.input + t.tokens.cached + t.tokens.output : 0), 0).toLocaleString()}</dd></> : null}
      </dl>
      {run.plan ? <details className="run-plan" open={!run.tasks.length}><summary>Plan</summary><pre>{run.plan}</pre></details> : null}
      <ol className="run-tasks">
        {run.tasks.map(t => (
          <li key={t.n} className={`run-task ${waitingThreads.has(t.threadId) ? 'waiting' : t.status}`}>
            {(() => {
              const waiting = waitingThreads.has(t.threadId);
              const body = <><span className="run-task-title">{t.n}. {t.title}</span><span className="run-task-meta">{waiting ? 'Waiting for you' : TASK[t.status] || t.status}{t.merged ? ' · merged' : ''}{checkText(t.check)} · {t.name ? `${t.name} · ` : ''}{t.engineer.label} · {t.kind && t.kind !== 'build' ? t.kind : t.review ? 'review' : t.strength}</span></>;
              // After Apply or Discard the engineer conversations are gone; the summary stays here.
              return closed ? <div className="run-task-head">{body}</div> : <button className="run-task-head" onClick={guard(() => openThread(t.threadId))} title="Open the engineer's conversation">{body}</button>;
            })()}
            {closed && t.summary ? <p className="run-summary">{t.summary.slice(0, 400)}</p> : null}
            {t.stat ? <pre className="run-stat">{t.stat.split('\n').at(-1)}</pre> : null}
            {t.check?.output ? <details className="run-plan"><summary>Check output</summary><pre>{t.check.command}{'\n\n'}{t.check.output}</pre></details> : null}
          </li>
        ))}
      </ol>
      {run.serious?.length ? <Items title="Work past the limit" items={run.serious.map(x => `Task ${x.n}: ${x.reason}`)} /> : null}
      {run.open?.length ? <Items title="Open items" items={run.open} /> : null}
      {run.state === 'finished' ? <>
        {run.summary ? <p className="run-summary">{run.summary}</p> : null}
        {run.result?.stat ? <pre className="run-stat">{run.result.stat}</pre> : null}
      </> : null}
      {closed ? null : <RunActions run={run} />}
    </div>
  );
}
