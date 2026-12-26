// Versioned record formats for Application Support/Orin/Automation. Both editions read and write these formats, so a
// downgrade or a community build keeps every record. Validators discard unrecognized configuration fields.
// User-authored text is saved and exported, so it must not contain secrets.

const VERSION = 1;
const KINDS = ['agents', 'routines', 'workflows'];
const ID = /^[A-Za-z0-9_-]{1,64}$/;
const TIME = /^([01]\d|2[0-3]):[0-5]\d$/;
const MODES = ['ask', 'default', 'read', 'auto', 'full'];
const MIN_INTERVAL = 15, MAX_INTERVAL = 7 * 24 * 60;

function fail(message) { throw new Error(message); }
const id = (value, what = 'id') => (typeof value === 'string' && ID.test(value) ? value : fail(`Invalid ${what}.`));
const optionalId = (value, what) => (value == null || value === '' ? null : id(value, what));
const text = (value, max, what, required = false) => {
  if (value == null) value = '';
  if (typeof value !== 'string') fail(`Invalid ${what}.`);
  const trimmed = value.trim();
  if (required && !trimmed) fail(`${what[0].toUpperCase()}${what.slice(1)} is required.`);
  if (trimmed.length > max) fail(`${what[0].toUpperCase()}${what.slice(1)} is too long.`);
  return trimmed;
};
const time = value => (Number.isSafeInteger(value) && value > 0 ? value : fail('Invalid time.'));
const flag = value => value === true;

function schedule(value) {
  const kind = value?.kind;
  if (kind === 'manual') return { kind };
  if (kind === 'advanced') {
    const { days, times } = value;
    if (!Array.isArray(days) || !days.length || days.length > 7 ||
        [...days].some(day => !Number.isInteger(day) || day < 0 || day > 6)) fail('Choose days from Sunday to Saturday.');
    if (!Array.isArray(times) || !times.length || times.length > 24 ||
        [...times].some(at => typeof at !== 'string' || !TIME.test(at))) fail('Give 1 to 24 times as HH:MM.');
    return { kind, days: [...new Set(days)].sort(), times: [...new Set(times)].sort() };
  }
  if (kind === 'event') {
    const { event } = value;
    if (event === 'success') return { kind, event, routineId: id(value.routineId, 'previous routine') };
    if (event === 'commit' || event === 'pullRequest') return { kind, event };
    fail('Unknown routine event.');
  }
  if (kind === 'interval') {
    if (!Number.isSafeInteger(value.minutes) || value.minutes < MIN_INTERVAL || value.minutes > MAX_INTERVAL) fail(`An interval is ${MIN_INTERVAL} minutes to 7 days.`);
    return { kind, minutes: value.minutes };
  }
  if (kind === 'daily' || kind === 'weekly') {
    if (typeof value.at !== 'string' || !TIME.test(value.at)) fail('Give the time as HH:MM.');
    if (kind === 'daily') return { kind, at: value.at };
    if (!Number.isSafeInteger(value.day) || value.day < 0 || value.day > 6) fail('Give the day as 0 (Sunday) to 6.');
    return { kind, day: value.day, at: value.at };
  }
  return fail('Unknown schedule.');
}

// A record whose workspace was removed keeps its settings, loses the reference, and cannot run until the user
// chooses a workspace again.
const detached = raw => (raw.detachedWorkspace == null ? {} : { detachedWorkspace: id(raw.detachedWorkspace, 'workspace') });

const validators = {
  agents(raw) {
    return {
      id: id(raw.id), name: text(raw.name, 100, 'name', true),
      workspaceId: optionalId(raw.workspaceId, 'workspace'),
      connectionId: id(raw.connectionId, 'connection'), model: text(raw.model, 200, 'model'), effort: text(raw.effort, 40, 'effort'),
      mode: MODES.includes(raw.mode) ? raw.mode : fail('Unknown access mode.'),
      instructions: text(raw.instructions, 20000, 'instructions'),
      // The agent this one reports to (team.js).
      ...(raw.managerId ? { managerId: id(raw.managerId, 'manager') } : {}),
      // Off: its runs read its notes and write none (memory.js).
      ...(raw.learn === false ? { learn: false } : {}),
      active: flag(raw.active), createdAt: time(raw.createdAt), updatedAt: time(raw.updatedAt), ...detached(raw)
    };
  },
  routines(raw) {
    const record = {
      id: id(raw.id), name: text(raw.name, 100, 'name', true), agentId: id(raw.agentId, 'agent'),
      workspaceId: optionalId(raw.workspaceId, 'workspace'), prompt: text(raw.prompt, 20000, 'prompt', true),
      schedule: schedule(raw.schedule), enabled: flag(raw.enabled),
      // missed: what a schedule does after the Mac slept or Orchestaff was closed. skip: wait for the next time. once: run the
      // latest missed time once. approvals: pause (wait for the user, up to approvalMinutes) or stop (deny at once).
      // resume: what an unfinished run does after a plan limit or a restart. review: wait for the user. continue: go on.
      missed: ['skip', 'once'].includes(raw.missed) ? raw.missed : 'skip',
      approvals: ['pause', 'stop'].includes(raw.approvals) ? raw.approvals : 'pause',
      ...(raw.resume === 'continue' ? { resume: 'continue' } : {}),
      approvalMinutes: Number.isSafeInteger(raw.approvalMinutes) && raw.approvalMinutes >= 1 && raw.approvalMinutes <= 10080 ? raw.approvalMinutes : 1440,
      createdAt: time(raw.createdAt), updatedAt: time(raw.updatedAt), ...detached(raw)
    };
    if (record.enabled && !record.workspaceId) fail('Choose a workspace before you turn the routine on.');
    return record;
  },
  workflows(raw) {
    if (!Array.isArray(raw.steps) || !raw.steps.length || raw.steps.length > 20) fail('A workflow has 1 to 20 steps.');
    const steps = raw.steps.map(step => ({ id: id(step?.id, 'step'), name: text(step?.name, 100, 'step name', true), agentId: id(step?.agentId, 'agent'), prompt: text(step?.prompt, 20000, 'step prompt', true) }));
    if (new Set(steps.map(s => s.id)).size !== steps.length) fail('Step ids must be unique.');
    return {
      id: id(raw.id), name: text(raw.name, 100, 'name', true), workspaceId: optionalId(raw.workspaceId, 'workspace'), steps,
      createdAt: time(raw.createdAt), updatedAt: time(raw.updatedAt), ...detached(raw)
    };
  }
};

function validate(kind, raw) {
  if (!validators[kind]) fail('Unknown automation collection.');
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) fail('Invalid record.');
  return validators[kind](raw);
}

const FORMAT = kind => `orin-automation-${kind}`;
const EXPORT_FORMAT = 'orin-automation-export';

const needsScheduler = schedule => schedule.kind === 'advanced' || schedule.kind === 'event';

module.exports = { VERSION, KINDS, MODES, FORMAT, EXPORT_FORMAT, validate, schedule, needsScheduler };
