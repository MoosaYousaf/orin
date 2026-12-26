const crypto = require('node:crypto');
const { isDeepStrictEqual } = require('node:util');
const spend = require('../spend');
const { planUse, windowsFor } = require('../overseer');
const { Slots } = require('./queue');
const { LIVE, TERMINAL } = require('./executions');
const { LIMITS, reportsOf, brief, parse, assigns, results, exit } = require('./team');
const { textOf } = require('../providers/transcript');
const { needsScheduler } = require('./schema');
const { checkChains } = require('./store');

// Runs routines through the normal Runner, one conversation per execution, so a routine reply looks and behaves like
// any other reply. The coordinator adds what a person at the keyboard otherwise does:
// - Durable executions (executions.js): the record is written before each step, keyed so that one scheduled time runs
//   at most once, also after a restart.
// - Order and locks (queue.js): one automated execution per workspace, one per provider, never next to a running
//   conversation or background task in the same workspace.
// - Budget before dispatch: an API connection at its monthly spend limit, or a CLI plan that Orchestaff reads as exhausted,
//   blocked, or at 90 % or more, pauses the execution. Unknown plan usage does not pause it: the user chose this model,
//   the same as for a message they send.
// - Approvals: a request from a scheduled execution waits up to the routine's approvalMinutes ('pause') or is denied at
//   once ('stop'). Either way, when nobody answered, the run stops and the execution pauses for review.
// - Restart: work that was in progress is "interrupted" and never started again automatically, because an action
//   outside Orchestaff may already have happened. Queued work never started, so it still runs (a skipped schedule time
//   older than the grace period is canceled instead).
// - Unattended work: a routine with resume 'continue' does not wait for a person after a plan limit or a restart. Its
//   execution pauses with resumeAt and goes on by itself: after the limit resets, or at the next launch. The agent is
//   told to check what already happened. This needs the recovery access (Orchestaff Pro), like the manual recovery.
// - Teams (team.js): a manager's reply can assign tasks to its direct reports. Each task is an execution of the same
//   routine, and the manager gets one more turn when all of them ended. Any canceled or interrupted part stops the team.
//   Before that turn, the user's check command runs on a copy of the files (check.js). The check decides, not the
//   manager: a run that ends while the files fail it is failed, and starts no other routine.

const GRACE_MS = 10 * 60 * 1000;
const TICK_MS = 60 * 1000;
const PLAN_CEILING = 90;
const RESET_MARGIN_MS = 60 * 1000; // The provider's clock can be a little behind.
const MAX_RESTARTS = 3;
const OPEN = ['queued', 'starting', 'running', 'waiting', 'paused'];
const REVIEW = 'Review its conversation before you run it again.';
const PAUSED = 'Review its conversation, then resume or cancel it.';

// The latest scheduled time at or before now, in local time for daily and weekly schedules. Interval schedules count
// from anchor (the routine's creation time).
function latestOccurrence(schedule, anchor, now) {
  if (schedule?.kind === 'interval') {
    const step = schedule.minutes * 60 * 1000;
    return now < anchor + step ? null : anchor + Math.floor((now - anchor) / step) * step;
  }
  if (schedule?.kind !== 'daily' && schedule?.kind !== 'weekly') return null;
  const [hour, minute] = schedule.at.split(':').map(Number);
  const today = new Date(now);
  for (let back = 0; back <= 7; back++) {
    const at = new Date(today.getFullYear(), today.getMonth(), today.getDate() - back, hour, minute).getTime();
    if (at > now || (schedule.kind === 'weekly' && new Date(at).getDay() !== schedule.day)) continue;
    return at;
  }
  return null;
}

// The first scheduled time after now, by the same rules as latestOccurrence.
function nextOccurrence(schedule, anchor, now) {
  if (schedule?.kind === 'interval') {
    const step = schedule.minutes * 60 * 1000;
    return anchor + (Math.max(0, Math.floor((now - anchor) / step)) + 1) * step;
  }
  if (schedule?.kind !== 'daily' && schedule?.kind !== 'weekly') return null;
  const [hour, minute] = schedule.at.split(':').map(Number);
  const today = new Date(now);
  for (let ahead = 0; ahead <= 7; ahead++) {
    const at = new Date(today.getFullYear(), today.getMonth(), today.getDate() + ahead, hour, minute).getTime();
    if (at > now && (schedule.kind === 'daily' || new Date(at).getDay() === schedule.day)) return at;
  }
  return null;
}

// When every window at or above the ceiling has reset, or null when one of them has no known time.
function resetOf(reading, model, ceiling = PLAN_CEILING) {
  const full = windowsFor(reading, model).filter(w => w.used >= ceiling);
  if (!full.length) return reading?.resetsAt ?? null;
  return full.every(w => w.resetsAt) ? Math.max(...full.map(w => w.resetsAt)) : null;
}

class Coordinator {
  // automation: AutomationStore. log: ExecutionLog. store: the main store (threads, workspaces, spend). limits: plan usage
  // (electron/limits.js), optional. decisions: PendingDecisions, so the coordinator sees approvals of its runs.
  constructor({ automation, log, runner, store, limits = null, decisions = null, send = () => {}, now = Date.now, perProvider = 1, recovery = () => null, learning = () => null, check = () => null, advancedSchedule = automation.advancedSchedule }) {
    Object.assign(this, { automation, log, runner, store, limits, decisions, send, now, recovery, learning, check, advancedSchedule });
    this.slots = new Slots({ perProvider });
    this.threads = new Map(); // live thread id -> execution id
    this.pausing = new Map(); // execution id -> reason; the run stops, then the execution pauses
    this.canceling = new Set();
    this.checking = new Map(); // execution id -> AbortController of its check
    this.closed = false;
    this.pumping = null;
    this.again = false;
    this.timer = null;
    this.unsubscribe = decisions ? decisions.subscribe((type, entry, record) => this.onDecision(type, entry, record)) : null;
  }

  set(id, patch) {
    const record = this.log.update(id, patch);
    this.send('automation-changed', { executionId: id, state: record.state });
    if (patch.state === 'canceled') this.stopTeam(record);
    return record;
  }
  owns(threadId) { return this.threads.has(threadId); }
  active(routineId) { return this.log.list({ states: OPEN, source: routineId }).length > 0; }
  // A conversation or background task of the user's runs in this workspace.
  busy(workspaceId) {
    const inWorkspace = id => !this.owns(id) && this.store.data.threads.find(t => t.id === id)?.workspaceId === workspaceId;
    return [...this.runner.runs.keys()].some(inWorkspace) || [...this.runner.tasks.keys()].some(inWorkspace);
  }
  // An execution holds or waits for this workspace.
  usesWorkspace(workspaceId) { return this.slots.holds(workspaceId) || this.log.list({ states: [...LIVE] }).some(e => e.workspaceId === workspaceId); }

  submit(routine, trigger, key = `${routine.id}@${trigger.scheduledFor}`) {
    const agent = this.automation.get('agents', routine.agentId);
    const result = this.log.create({ key, source: { kind: 'routine', id: routine.id }, workspaceId: routine.workspaceId, connectionId: agent?.connectionId || null, model: agent?.model || '', trigger });
    if (!result.duplicate) this.send('automation-changed', { executionId: result.record.id, state: result.record.state });
    return result;
  }
  // The user's "Run now". A routine that is turned off can still run by hand; its agent must be on.
  runNow(routineId) {
    const routine = this.automation.get('routines', routineId);
    if (!routine) throw new Error('Routine not found.');
    if (routine.held) throw new Error('This routine is past your plan limit. Turn another routine off first.');
    if (!routine.workspaceId) throw new Error('Choose a workspace for this routine first.');
    if (this.active(routineId)) throw new Error('This routine is already queued, running, or paused.');
    const { record } = this.submit(routine, { kind: 'manual' }, `${routineId}@manual-${crypto.randomUUID()}`);
    this.pump();
    return record;
  }

  // Each explicit recovery has its own record. The original failure and scheduled key stay intact.
  recoverRun(id, mode) {
    if (!this.recovery()) throw new Error('Routine recovery requires Orchestaff Pro.');
    const source = this.log.get(id);
    if (!['failed', 'interrupted'].includes(source?.state) || !['retry', 'continue'].includes(mode)) throw new Error('Invalid recovery request.');
    if (source.delegation) throw new Error('Another agent assigned this run. Run the routine again instead.');
    const routine = this.automation.get('routines', source.source.id);
    if (!routine || routine.held || !routine.workspaceId || routine.workspaceId !== source.workspaceId) throw new Error('Routine unavailable in the original workspace.');
    if (this.active(routine.id)) throw new Error('This routine already has an open run.');
    const agent = this.automation.get('agents', routine.agentId);
    if (!agent?.active || agent.held) throw new Error('The agent is unavailable.');
    const recovery = { mode, from: id, routineAt: routine.updatedAt, agentAt: agent.updatedAt };
    let threadId = null;
    if (mode === 'continue') {
      const thread = this.store.data.threads.find(t => t.id === source.threadId);
      const owner = source.trigger.recovery?.owner || source.id;
      if (!thread?.messages.at(-1)?.id || thread.workspaceId !== source.workspaceId || thread.automation?.executionId !== owner ||
          thread.automation.routineId !== routine.id || thread.updatedAt > source.endedAt ||
          (source.replyId && thread.messages.at(-1).id !== source.replyId) ||
          routine.updatedAt > source.startedAt || agent.updatedAt > source.startedAt ||
          agent.connectionId !== source.connectionId || agent.model !== source.model) {
        throw new Error('The original conversation or its settings changed or are unavailable. Review the run before retrying.');
      }
      threadId = thread.id;
      Object.assign(recovery, { owner, messageId: thread.messages.at(-1).id });
    }
    const { record } = this.log.create({ key: routine.id + '@manual-' + crypto.randomUUID(), source: source.source,
      workspaceId: routine.workspaceId, connectionId: agent.connectionId, model: agent.model, threadId, trigger: { kind: 'manual', recovery } });
    this.send('automation-changed', { executionId: record.id, state: record.state });
    this.pump();
    return record;
  }

  // Whether the routine goes on by itself after a plan limit or a restart.
  unattended(execution) {
    const routine = this.automation.get('routines', execution.source?.id);
    return routine?.resume === 'continue' && !routine.held && !!this.recovery();
  }
  // Paused work whose time to go on has come.
  wake(now) {
    for (const execution of this.log.list({ states: ['paused'] })) {
      if (!execution.resumeAt || execution.resumeAt > now) continue;
      if (!this.unattended(execution)) { this.set(execution.id, { resumeAt: null, reason: `The run stopped before its end. ${PAUSED}` }); continue; }
      // The user can write in the conversation while it waits. The run goes on after that reply.
      if (!execution.threadId || !this.runner.runs.has(execution.threadId)) this.set(execution.id, { state: 'queued', reason: '', resumeAt: null, auto: true });
    }
  }
  // Orchestaff stops during this execution, and its routine is set to go on: it waits for the next launch. Returns false when
  // it must be reviewed instead. "starting" is saved before the run begins, so that work starts again from the top.
  park(execution) {
    const routine = this.automation.get('routines', execution.source?.id);
    if (routine?.resume !== 'continue' || (execution.restarts || 0) >= MAX_RESTARTS) return false;
    const began = execution.state !== 'starting';
    const own = !execution.delegation?.reportOf && !execution.trigger.recovery;
    this.log.update(execution.id, { state: 'paused', reason: 'Orchestaff stopped during this execution. It goes on when Orchestaff is open.', resumeAt: this.now(), restarts: (execution.restarts || 0) + 1,
      ...(began ? {} : { attempts: execution.attempts - 1, ...(own ? { threadId: null } : {}) }) });
    return true;
  }

  // Scheduled times that are due now. A time at or before the routine's last change never runs, so a new or edited
  // routine does not start for a time that already passed. missed 'skip' runs a time only within the grace period;
  // 'once' runs the latest missed time once. A routine that still has open work skips the new time.
  tick(now = this.now()) {
    if (this.closed) return [];
    const queued = [];
    try { this.wake(now); } catch (error) { console.warn('A paused routine could not go on:', error.message); }
    for (const routine of this.automation.list('routines')) {
      try { const record = this.due(routine, now); if (record) queued.push(record); }
      catch (error) { console.warn('A routine could not be scheduled:', error.message); }
    }
    // Queued work can outlive the app or a background task without another schedule becoming due.
    if (queued.length || this.log.list({ states: ['queued'] }).length) this.pump();
    return queued;
  }
  // Whether the routine's schedule can start it: it is on and in the plan, with a workspace and an agent that is on.
  scheduled(routine) {
    if (!routine.enabled || routine.held || !routine.workspaceId || routine.schedule.kind === 'manual') return false;
    const agent = this.automation.get('agents', routine.agentId);
    return !!agent?.active && !agent.held;
  }
  occurrence(routine, now, direction) {
    const { schedule, createdAt } = routine;
    if (!this.scheduled(routine) || schedule.kind === 'event') return null;
    if (schedule.kind !== 'advanced') return (direction === 'next' ? nextOccurrence : latestOccurrence)(schedule, createdAt, now);
    try {
      const at = this.advancedSchedule()?.[direction](schedule, now);
      return Number.isSafeInteger(at) && (direction === 'next' ? at > now : at <= now) ? at : null;
    } catch { return null; }
  }
  nextRun(routine, now = this.now()) { return this.occurrence(routine, now, 'next'); }
  // The new execution for the routine's latest due time, or null.
  due(routine, now) {
    const at = this.occurrence(routine, now, 'latest');
    if (at == null || at <= routine.updatedAt || (routine.missed === 'skip' && now - at > GRACE_MS)) return null;
    if (this.log.byKey(`${routine.id}@${at}`) || this.active(routine.id)) return null;
    const { record, duplicate } = this.submit(routine, { kind: 'schedule', scheduledFor: at, advanced: routine.schedule.kind === 'advanced' });
    return duplicate ? null : record;
  }
  matches(schedule, event) {
    try { return this.advancedSchedule()?.matches(schedule, event) === true; }
    catch { return false; }
  }
  // Only successful local actions call this. A scheduler fault must never fail the originating action.
  onEvent(workspaceId, event, identity) {
    const queued = [];
    try {
      if (this.closed || !workspaceId || !identity || !this.advancedSchedule()) return queued;
      const routines = this.automation.list('routines');
      if (event.event === 'success') {
        const previous = routines.find(r => r.id === event.routineId && r.workspaceId === workspaceId);
        if (!previous) return queued;
        checkChains(routines, [previous]);
      }
      const key = crypto.createHash('sha256').update(identity).digest('hex');
      for (const routine of routines) {
        if (routine.workspaceId !== workspaceId || routine.schedule.kind !== 'event' || !this.scheduled(routine) ||
            !this.matches(routine.schedule, event) || this.active(routine.id)) continue;
        const result = this.submit(routine, { kind: 'schedule', scheduledFor: this.now(), event }, `${routine.id}@${event.event}-${key}`);
        if (!result.duplicate) queued.push(result.record);
      }
      if (queued.length) this.pump();
    } catch (error) { console.warn('A routine event could not be scheduled:', error.message); }
    return queued;
  }
  // Recheck after restarts, schedule edits, pauses and asynchronous budget reads.
  allowed(execution, routine) {
    const { trigger } = execution;
    if (trigger.recovery) {
      const r = trigger.recovery;
      const agent = this.automation.get('agents', routine.agentId);
      if (!this.recovery() || routine.workspaceId !== execution.workspaceId || routine.updatedAt !== r.routineAt || agent?.updatedAt !== r.agentAt) return false;
      if (r.mode === 'continue' && !execution.attempts) {
        const thread = this.store.data.threads.find(t => t.id === execution.threadId);
        return !!thread && thread.messages.at(-1)?.id === r.messageId && thread.automation?.executionId === r.owner;
      }
    }
    if (trigger.kind !== 'schedule') return true;
    if (!routine.enabled) return false;
    if (trigger.event) return routine.workspaceId === execution.workspaceId && routine.schedule.kind === 'event' &&
      this.matches(routine.schedule, trigger.event);
    if (trigger.advanced || needsScheduler(routine.schedule)) return routine.schedule.kind === 'advanced' &&
      trigger.advanced === true && trigger.scheduledFor > routine.updatedAt &&
      routine.workspaceId === execution.workspaceId && !!this.advancedSchedule();
    return true;
  }
  // Whether the Mac has to stay awake: work is open or goes on by itself, or a schedule can start work.
  needsMac() { return this.log.list({ states: ['queued', ...LIVE] }).length > 0 || this.log.list({ states: ['paused'] }).some(e => e.resumeAt) || this.automation.list('routines').some(r => this.scheduled(r)); }
  start({ powerMonitor } = {}) {
    this.timer = setInterval(() => this.tick(), TICK_MS);
    this.timer.unref?.();
    // After the Mac wakes, times missed during sleep follow the routine's missed setting.
    powerMonitor?.on('resume', () => this.tick());
    this.tick();
  }

  // Starts queued executions, oldest first, while their workspace and provider are free. Calls during a pass run one
  // more pass after it.
  pump() {
    if (this.closed) return Promise.resolve();
    this.again = true;
    if (this.pumping) return this.pumping;
    this.pumping = (async () => {
      while (this.again && !this.closed) {
        this.again = false;
        for (const execution of this.log.list({ states: ['queued'] })) {
          if (this.closed) return;
          await this.consider(execution).catch(error => { if (this.log.get(execution.id)?.state === 'queued') this.set(execution.id, { state: 'canceled', reason: error.message }); });
        }
      }
    })().finally(() => {
      this.pumping = null;
      // A call that came after the last pass but before this point still gets its pass.
      if (this.again && !this.closed) this.pump();
    });
    return this.pumping;
  }
  async consider(execution) {
    const routine = this.automation.get('routines', execution.source?.id);
    const agent = routine && this.automation.get('agents', execution.delegation?.agentId || routine.agentId);
    const scheduled = execution.trigger.kind === 'schedule';
    const unavailable = execution.trigger.recovery ? 'Recovery access or the original settings changed.' : 'The schedule has changed or is unavailable.';
    const reason = !routine ? 'The routine was removed.' : !agent ? 'The agent was removed.' : !routine.workspaceId ? 'The routine has no workspace.'
      : routine.held || agent.held ? 'This routine or its agent is past your plan limit.' : !agent.active ? 'The agent is turned off.'
      : scheduled && !routine.enabled ? 'The routine was turned off.'
      : !this.allowed(execution, routine) ? unavailable : null;
    if (reason) { this.set(execution.id, { state: 'canceled', reason }); return; }
    const prior = execution.threadId && this.store.data.threads.find(t => t.id === execution.threadId);
    if (execution.threadId && (prior?.workspaceId !== routine.workspaceId || prior?.automation?.executionId !== (execution.delegation?.owner || execution.trigger.recovery?.owner || execution.id))) {
      this.set(execution.id, { state: 'canceled', reason: 'The original conversation is no longer available in this workspace. Review before starting a new run.' });
      return;
    }
    const claim = { workspaceId: routine.workspaceId, provider: agent.connectionId };
    if (!this.slots.free(claim) || this.busy(routine.workspaceId)) return;
    const blocked = await this.budget(agent);
    if (this.closed || this.log.get(execution.id)?.state !== 'queued') return;
    // The user can edit or disable the routine, remove its workspace or start work while the CLI responds.
    if (!this.allowed(execution, routine)) {
      this.set(execution.id, { state: 'canceled', reason: unavailable });
      return;
    }
    if (!isDeepStrictEqual(this.automation.get('routines', routine.id), routine) ||
        !isDeepStrictEqual(this.automation.get('agents', agent.id), agent)) {
      this.again = true;
      return;
    }
    if (this.busy(routine.workspaceId)) return;
    if (execution.threadId && (!this.store.data.threads.includes(prior) || prior.workspaceId !== routine.workspaceId)) { this.again = true; return; }
    if (blocked) { this.waitForRoom(execution, blocked); return; }
    if (!this.slots.take(execution.id, claim)) return;
    this.dispatch(this.log.get(execution.id), routine, agent).catch(error => console.warn('A routine execution could not be saved:', error.message));
  }
  // resetsAt is the time when the plan has room again, or null when nobody reported it.
  waitForRoom(execution, { reason, resetsAt }) {
    const goesOn = resetsAt > this.now() && this.unattended(execution);
    this.set(execution.id, goesOn ? { state: 'paused', reason: `${reason} It goes on by itself after the limit resets.`, resumeAt: resetsAt + RESET_MARGIN_MS }
      : { state: 'paused', reason: `${reason} Resume it when there is room.`, resumeAt: null });
  }
  // A run that failed because its plan ran out, not for another reason.
  async ranOut(execution) {
    const agent = this.automation.get('agents', execution.agentId);
    if (!agent || !this.unattended(execution)) return null;
    const { connection, preset } = this.runner.resolve(agent.connectionId);
    if (preset.kind !== 'cli' || !this.limits?.supports(preset.cli)) return null;
    const reading = await this.limits.get(preset.cli, { force: true });
    const resetsAt = reading?.status === 'exhausted' ? resetOf(reading, agent.model, 100) : null;
    return resetsAt > this.now() ? { reason: `${connection.name} reached its plan limit during the run.`, resetsAt } : null;
  }
  async budget(agent) {
    const { connection, preset } = this.runner.resolve(agent.connectionId);
    if (preset.kind !== 'cli') return spend.over(this.store.data, connection) ? { reason: `${connection.name} reached its monthly spend limit.`, resetsAt: null } : null;
    if (!this.limits?.supports(preset.cli)) return null;
    const reading = await this.limits.get(preset.cli).catch(() => null);
    const resetsAt = resetOf(reading, agent.model);
    // A block without current numbers ends when its window resets.
    if (reading?.status === 'exhausted' || (reading?.blocked && !(reading.resetsAt <= this.now()))) return { reason: `${connection.name} plan usage is at its limit.`, resetsAt };
    const used = planUse(reading, agent.model);
    return used != null && used >= PLAN_CEILING ? { reason: `${connection.name} plan usage is at ${Math.round(used)} %.`, resetsAt } : null;
  }

  async dispatch(execution, routine, agent) {
    const id = execution.id, { delegation } = execution;
    let threadId = null;
    try {
      // "starting" is saved before the conversation exists, so a crash here is found at the next launch.
      this.set(id, { state: 'starting', agentId: agent.id, agentName: agent.name, routineName: routine.name, mode: agent.mode, workspaceId: routine.workspaceId, connectionId: agent.connectionId, model: agent.model, attempts: execution.attempts + 1 });
      const resumed = !!execution.threadId;
      threadId = resumed ? execution.threadId
        : this.store.addThread(routine.workspaceId, { title: (delegation ? `${agent.name}: ${delegation.task}` : routine.name).slice(0, 64), connectionId: agent.connectionId, model: '', effort: '', mode: agent.mode, automation: { routineId: routine.id, executionId: id } }).id;
      this.threads.set(threadId, id);
      this.set(id, { threadId });
      this.runner.setThreadSettings(threadId, { connectionId: agent.connectionId, model: agent.model, effort: agent.effort, mode: agent.mode });
      const continuing = execution.trigger.recovery?.mode === 'continue' && !execution.attempts;
      const reporting = delegation?.reportOf && !execution.attempts;
      // Still "starting": after a restart, this turn begins again with its check.
      if (reporting && !await this.verify(id)) return await this.finish(id, null);
      const { team, left } = this.team(execution, agent.id);
      const text = continuing ? this.recovery() : resumed && !reporting ? (execution.auto && this.recovery()) || 'Continue the task. Earlier, Orchestaff paused it for review.'
        : [reporting ? this.results(delegation.reportOf, this.log.get(id).check) : agent.instructions, reporting ? '' : this.automation.notesPrompt(agent.id, routine.workspaceId), reporting ? '' : delegation?.task || routine.prompt, team.length ? brief(team, left) : '', this.learns(agent)?.prompt].filter(Boolean).join('\n\n');
      this.set(id, { state: 'running' });
      this.runner.start(threadId, { text });
    } catch (error) {
      this.threads.delete(threadId);
      this.slots.release(id);
      if (!this.closed) this.settled(this.set(id, { state: 'failed', reason: error.message }));
      this.pump();
      return;
    }
    let reply = await this.runner.done(threadId);
    // A manager can edit files too, so its last word is checked again when the files changed since the check.
    if (delegation?.reportOf && reply && !reply.error && !reply.stopped && !this.pausing.has(id) && !(this.team(execution, agent.id).team.length && assigns(textOf(reply.parts || [])))) {
      try { await this.verify(id, true); } catch (error) { reply = { ...reply, error: error.message }; }
    }
    await this.finish(id, reply);
  }
  // Runs the user's check command and saves the result in the execution. Returns false when it was stopped.
  async verify(id, settled = false) {
    const execution = this.log.get(id), check = !this.closed && !this.canceling.has(id) && this.check(execution.workspaceId);
    if (check === null) { if (execution.check) this.set(id, { check: null }); return true; }
    if (!check) return false;
    const stop = new AbortController();
    this.checking.set(id, stop);
    const last = execution.check || this.tree(execution).findLast(e => e.check?.passed)?.check || null;
    this.set(id, { checking: true });
    let result = null;
    try { result = await check({ id, signal: stop.signal, last, settled }); } finally { this.checking.delete(id); }
    if (this.closed) return false;
    this.set(id, { checking: false, ...(result ? { check: result } : {}) });
    return !!result;
  }
  async finish(id, reply) {
    const limit = reply?.error && !this.closed ? await this.ranOut(this.log.get(id)).catch(() => null) : null;
    const execution = this.log.get(id);
    if (execution) this.threads.delete(execution.threadId);
    this.slots.release(id);
    const pause = this.pausing.get(id);
    this.pausing.delete(id);
    const canceled = this.canceling.delete(id);
    if (this.closed || !execution || !LIVE.has(execution.state)) return;
    if (canceled) this.set(id, { state: 'canceled', reason: 'Canceled.' });
    else if (pause) this.set(id, { state: 'paused', reason: pause });
    else if (!reply) this.set(id, { state: 'canceled', reason: 'The run stopped before a reply.' });
    else if (limit) this.waitForRoom(execution, limit);
    else if (reply.error) this.settled(this.set(id, { state: 'failed', replyId: reply.id, reason: String(reply.error).slice(0, 500) }));
    else if (reply.stopped) this.set(id, { state: 'canceled', reason: 'The run was stopped.' });
    else {
      let assigned = 0, problem = null;
      try { assigned = this.assign(execution, reply); } catch (error) { problem = error.message; }
      if (problem) {
        const record = this.set(id, { state: 'failed', replyId: reply.id, reason: problem });
        // Some tasks can exist when a record could not be written.
        if (this.tasks(id).length) this.stopTeam(record); else this.settled(record);
      } else {
        const failed = !assigned && execution.check?.passed === false;
        const notes = failed || assigned ? null : this.learn(execution, reply);
        const record = this.set(id, { ...(notes ? { notes } : {}), state: failed ? 'failed' : 'completed', replyId: reply.id, reason: failed ? `The check failed (${exit(execution.check)}): ${execution.check.command}`.slice(0, 500) : '' });
        if (notes) this.showNotes(record, reply);
        if (!assigned) this.settled(record);
      }
    }
    this.pump();
  }

  // How a run writes notes for its agent: { prompt, read(text) } of the official build, or null. read returns the changes
  // in a reply, or null, and throws for a block that it cannot use.
  learns(agent) { return agent && agent.learn !== false ? this.learning() : null; }
  // Saves what a completed run learned: { added, removed }, or { problem }. Notes never change the state of the run.
  learn(execution, reply) {
    const agent = this.automation.get('agents', execution.delegation?.agentId || execution.agentId);
    try {
      const changes = this.learns(agent)?.read(textOf(reply.parts || []));
      return changes ? this.automation.learn(agent.id, changes, { workspaceId: execution.workspaceId, executionId: execution.id }) : null;
    } catch (error) { return { problem: String(error.message).slice(0, 300) }; }
  }

  // The reply shows what happened to its notes in place of the block (Message.jsx).
  showNotes({ threadId, agentId, notes }, reply) {
    try {
      this.store.patchMessage(threadId, reply.id, { memory: { agentId, ...notes } });
      this.send('thread-changed', { threadId });
    } catch (error) { console.warn('A reply does not show its notes:', error.message); }
  }

  // Teams. delegation = { root, parent, agentId, depth, task } for a task, and { root, parent, agentId, depth, owner,
  // reportOf } for the turn in which a manager gets the results of execution reportOf. parent is the execution that
  // assigned the work, owner is the execution that started the conversation.
  tree(execution) {
    const root = execution.delegation?.root || execution.id;
    return this.log.list({ source: execution.source.id }).filter(e => e.id === root || e.delegation?.root === root);
  }
  tasks(id) { return this.log.list().filter(e => e.delegation?.parent === id && !e.delegation.reportOf); }
  team(execution, agentId) {
    const left = LIMITS.total - this.tree(execution).filter(e => e.delegation?.task).length;
    const open = left > 0 && (execution.delegation?.depth || 0) < LIMITS.depth;
    return { left, team: open ? reportsOf(this.automation.list('agents'), agentId) : [] };
  }
  // Creates the tasks of a manager's reply. Returns how many.
  assign(execution, reply) {
    const agentId = execution.delegation?.agentId || execution.agentId;
    const { team, left } = this.team(execution, agentId);
    if (!team.length) return 0;
    const list = parse(textOf(reply.parts || []), team, left);
    for (const [i, { agentId: to, task }] of list.entries()) {
      const agent = team.find(a => a.id === to);
      this.add(execution, `${execution.id}@task-${i}`, agent, { parent: execution.id, depth: (execution.delegation?.depth || 0) + 1, task });
    }
    return list.length;
  }
  add(from, key, agent, delegation, threadId = null) {
    const { recovery, ...trigger } = from.trigger;
    const { record, duplicate } = this.log.create({ key, source: from.source, workspaceId: from.workspaceId, connectionId: agent?.connectionId || null, model: agent?.model || '', trigger, threadId,
      delegation: { root: from.delegation?.root || from.id, agentId: agent?.id || from.agentId, ...delegation } });
    if (!duplicate) this.send('automation-changed', { executionId: record.id, state: record.state });
  }
  // The last execution of a task, after the turns with results from its own team, or null while work is open.
  last(execution) {
    const report = this.log.byKey(`${execution.id}@report`);
    if (report) return this.last(report);
    return TERMINAL.has(execution.state) && !(execution.state === 'completed' && this.tasks(execution.id).length) ? execution : null;
  }
  // An agent ended its part. Its manager gets a turn when the whole team ended; without a manager the routine is done.
  settled(execution) {
    if (execution.delegation?.parent) this.report(execution.delegation.parent);
    else if (execution.state === 'completed') this.onEvent(execution.workspaceId, { event: 'success', routineId: execution.source.id }, execution.id);
  }
  report(id) {
    const from = this.log.get(id), tasks = this.tasks(id);
    if (from?.state !== 'completed' || !tasks.length || !tasks.every(t => ['completed', 'failed'].includes(this.last(t)?.state))) return;
    const agentId = from.delegation?.agentId || from.agentId;
    this.add(from, `${id}@report`, this.automation.get('agents', agentId) || { id: agentId }, { parent: from.delegation?.parent || null, depth: from.delegation?.depth || 0,
      owner: from.delegation?.owner || from.trigger.recovery?.owner || from.id, reportOf: id }, from.threadId);
  }
  results(id, check) {
    return results(this.tasks(id).map(task => {
      const end = this.last(task) || task;
      const message = this.store.data.threads.find(t => t.id === end.threadId)?.messages.find(m => m.id === end.replyId);
      return { name: task.agentName || 'Agent', task: task.delegation.task, state: end.state, reason: end.reason, text: textOf(message?.parts || []) };
    }), check);
  }
  stopTeam(execution) {
    for (const { id } of this.tree(execution)) {
      const state = this.log.get(id)?.state;
      if (state === 'queued' || state === 'paused') this.set(id, { state: 'canceled', reason: 'The team was stopped.' });
      else if (LIVE.has(state) && !this.canceling.has(id)) this.cancel(id);
    }
  }

  // Runner asks for this when one of the coordinator's conversations opens an approval or a question.
  decisionContext(threadId) {
    const id = this.threads.get(threadId);
    const execution = id && this.log.get(id);
    if (!execution) return {};
    const routine = this.automation.get('routines', execution.source?.id);
    // A run the user started or resumed has a person to answer; a scheduled run follows the routine's setting. A run that
    // went on by itself has nobody.
    const policy = execution.trigger.kind === 'manual' || (execution.attempts > 1 && !execution.auto) ? 'pause' : routine?.approvals || 'pause';
    return { executionId: id, unattended: { policy }, expiresAt: this.now() + (routine?.approvalMinutes || 1440) * 60 * 1000 };
  }
  onDecision(type, entry, record) {
    const id = entry.executionId;
    const execution = id && !this.closed && this.log.get(id);
    if (!execution || !LIVE.has(execution.state)) return;
    if (type === 'open') { if (execution.state === 'running') this.set(id, { state: 'waiting' }); return; }
    try { this.log.noteDecision(id, { kind: record.kind, tool: record.tool, server: record.server, outcome: record.outcome, at: record.settledAt }); }
    catch { console.warn('Could not save a routine decision.'); }
    if (record.outcome === 'expired' || record.outcome === 'unattended') {
      this.pausing.set(id, record.outcome === 'expired'
        ? `A request waited longer than the routine allows. ${PAUSED}`
        : `The routine needed an approval and is set to stop. ${PAUSED}`);
      // Not inside the tool call that asked: the stop runs after it returns the denial.
      setImmediate(() => { if (this.threads.get(execution.threadId) === id && this.pausing.has(id)) this.runner.stop(execution.threadId); });
    } else if (execution.state === 'waiting' && ![...(this.decisions?.entries.values() || [])].some(e => e.executionId === id)) {
      this.set(id, { state: 'running' });
    }
  }

  cancel(id) {
    const execution = this.log.get(id);
    if (!execution) throw new Error('Execution not found.');
    if (execution.state === 'queued' || execution.state === 'paused') { this.set(id, { state: 'canceled', reason: 'Canceled.' }); this.pump(); return true; }
    if (!LIVE.has(execution.state)) return false;
    this.canceling.add(id);
    this.checking.get(id)?.abort();
    this.runner.stop(execution.threadId);
    return true;
  }
  // A paused execution goes back in the queue. It continues in its own conversation when that still exists.
  resume(id) {
    const execution = this.log.get(id);
    if (execution?.state !== 'paused') throw new Error('Only a paused execution can resume.');
    if (execution.threadId && this.runner.runs.has(execution.threadId)) throw new Error('Its conversation is running. Wait for it to finish.');
    this.set(id, { state: 'queued', reason: '', resumeAt: null, auto: false });
    this.pump();
    return this.log.get(id);
  }
  // The routine was deleted: its open work ends too, because nothing could resume it.
  forgetRoutine(routineId) {
    for (const execution of this.log.list({ states: OPEN, source: routineId })) this.cancel(execution.id);
  }
  // The workspace was removed: work that waits for it ends.
  forgetWorkspace(workspaceId) {
    for (const execution of this.log.list({ states: ['queued', 'paused'] })) {
      if (execution.workspaceId === workspaceId) this.set(execution.id, { state: 'canceled', reason: 'The workspace was removed.' });
    }
  }

  // At launch, before anything runs.
  recover() {
    for (const execution of this.log.list({ states: [...LIVE] })) {
      try { this.park(execution); } catch (error) { console.warn('A routine execution could not wait for its next start:', error.message); }
    }
    const interrupted = this.log.recover(`Orchestaff stopped during this execution. ${REVIEW}`);
    for (const execution of this.log.list({ states: ['queued'] })) {
      const routine = this.automation.get('routines', execution.source?.id);
      if (!execution.delegation && execution.trigger.kind === 'schedule' && !execution.trigger.event && routine?.missed !== 'once' && this.now() - execution.trigger.scheduledFor > GRACE_MS) {
        try { this.log.update(execution.id, { state: 'canceled', reason: 'Orchestaff was closed at the scheduled time.' }); } catch {}
      }
    }
    // A team with an interrupted part does not go on. A finished team whose manager has no turn yet gets it.
    const all = this.log.list();
    for (const root of new Set(all.map(e => e.delegation?.root).filter(Boolean))) {
      const tree = all.filter(e => e.id === root || e.delegation?.root === root);
      try {
        if (tree.some(e => e.state === 'interrupted')) this.stopTeam(tree.find(e => e.delegation));
        else for (const id of new Set(tree.map(e => e.delegation?.parent).filter(Boolean))) if (!this.log.byKey(`${id}@report`)) this.report(id);
      } catch (error) { console.warn('A team could not be restored:', error.message); }
    }
    return interrupted;
  }
  // At quit. Runs that are still going are interrupted, or wait for the next launch when their routine goes on by itself.
  close() {
    if (this.closed) return;
    this.closed = true;
    clearInterval(this.timer);
    this.unsubscribe?.();
    for (const stop of this.checking.values()) stop.abort();
    // A failed write must not stop the rest of the quit (conversations are saved after this).
    for (const execution of this.log.list({ states: [...LIVE] })) {
      try { if (!this.park(execution)) this.log.update(execution.id, { state: 'interrupted', reason: `Orchestaff quit during this execution. ${REVIEW}` }); } catch {}
    }
  }
}

module.exports = { Coordinator, OPEN, latestOccurrence, nextOccurrence, GRACE_MS, PLAN_CEILING };
