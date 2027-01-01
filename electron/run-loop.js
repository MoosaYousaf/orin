// The time and review limits of an Overseer run. No Electron, file, or process code: planner.js keeps the clock and asks here.
//
// Each message of the user starts a new loop: build -> review -> fix -> confirm. A review can have several reviewers at
// once, and a fix round several fixes. After the confirmation only a named serious fault continues (late).
const KINDS = ['study', 'build', 'review', 'fix', 'check'];
const LABEL = { study: 'study', build: 'build', review: 'reviews', fix: 'fixes', check: 'checks' };
// Past the target only a check or a serious fault may start. Past this factor nothing may.
const HARD = 1.5;
// The clock ticks more often than this, so a longer step means that the Mac slept.
const TICK_MS = 5000, SLEEP_MS = 30000;

const newLoop = (turn = null, n = 1) => ({ n, turn, stage: 'build', ms: 0, built: false, checked: false });
const awakeMs = gap => (gap <= 0 ? 0 : gap > SLEEP_MS ? TICK_MS : gap);
const minutes = ms => Math.floor((ms || 0) / 60000);
const SERIOUS = 'Only a serious fault that this run caused (lost data, a security hole, a broken main function, a failed check) can still start: give it in serious.';

// What a dispatch is, or an error that tells the planner what to do instead.
// Returns { kind, stage, key, forced }: the loop is at stage after the start, key counts the follow-ups of a task, and
// forced means that only the serious reason let it start.
function step({ loop, target, follow = null, review = false, reviewOf = false, study = false, check = false, serious = '' }) {
  const used = loop.ms / 60000, why = String(serious || '').trim();
  if (used >= target * HARD) throw new Error(`The run used ${minutes(loop.ms)} minutes of its ${target}-minute target. Nothing more can start. Call finish with the result, and put each open item in open.`);
  if (follow && (check || study)) throw new Error('A follow-up keeps the kind of its task. Omit check and study, or start a new task.');
  const retry = !!follow && ['stopped', 'failed'].includes(follow.status);
  const kind = follow ? (['check', 'study'].includes(follow.kind) ? follow.kind : review ? 'review' : loop.stage === 'build' ? 'build' : 'fix')
    : check ? 'check' : review ? (study || (!loop.built && !reviewOf) ? 'study' : 'review') : loop.stage === 'build' ? 'build' : 'fix';
  const over = used >= target && kind !== 'check';
  if (over && !why) throw new Error(`The run reached its ${target}-minute target. Merge what is ready, run the last check, and call finish with each open item in open. ${SERIOUS}`);
  if (kind === 'check') {
    if (loop.checked && !retry) throw new Error('The full check already ran on this work. Read its result with wait. A new check can start after a change.');
    return { kind, stage: loop.stage, key: null, forced: false };
  }
  if (kind === 'study') {
    if (loop.stage !== 'build') throw new Error('A study belongs before the review. Use read_file or search now.');
    return { kind, stage: loop.stage, key: null, forced: over };
  }
  const late = loop.stage === 'late' || (loop.stage === 'confirm' && kind === 'fix');
  if (late && !why) throw new Error(`The review, the fix round, and the confirmation are done. Put the other findings in open when you call finish. ${SERIOUS}`);
  const next = kind === 'review' ? { build: 'review', fix: 'confirm' } : { review: 'fix', confirm: 'late' };
  const stage = next[loop.stage] || loop.stage;
  const key = follow && !retry ? `${loop.n}:${stage}` : null;
  const again = !!key && (follow.followups?.[key] || 0) >= 1;
  if (again && !why) throw new Error(`Task ${follow.n} already had its follow-up in this round. ${stage === 'build' ? 'Merge it, and leave the rest for the review and the fix round.' : 'Put what is left in open when you call finish.'} ${SERIOUS}`);
  return { kind, stage, key, forced: over || late || again };
}

// Records that the dispatch of step() started.
function enter(loop, task, { kind, stage, key }) {
  loop.stage = stage;
  task.kind = kind;
  if (kind === 'build' || kind === 'fix') { loop.built = true; loop.checked = false; }
  if (kind === 'check') loop.checked = true;
  if (key) task.followups = { ...task.followups, [key]: (task.followups?.[key] || 0) + 1 };
}

// Engineer time by kind, for the ledger, the finish answer, and the run panel.
function timing(rounds = []) {
  return KINDS.map(kind => { const own = rounds.filter(r => r.kind === kind); return { kind, label: LABEL[kind], rounds: own.length, ms: own.reduce((sum, r) => sum + r.ms, 0) }; }).filter(x => x.rounds);
}
const timingText = rounds => timing(rounds).map(x => `${x.label} ${Math.round(x.ms / 60000)} min in ${x.rounds} round${x.rounds === 1 ? '' : 's'}`).join(', ');

module.exports = { newLoop, awakeMs, minutes, step, enter, timing, timingText, TICK_MS, SLEEP_MS, HARD };
