import { agentPageTarget } from './agents-nav.mjs';
import { reference } from '../electron/artifacts.mjs';
import { safe } from '../electron/ship.mjs';
import { artifactStream, panelSize, selectedEntry } from './artifact-state.mjs';
import { useSyncExternalStore } from 'react';
import { moveArea } from './focus.js';
import { LAYOUTS, equal, place, removeSlot, choose } from './layouts.mjs';

export { equal };

// One external store for the whole window. Components subscribe to the slice they render,
// so a streaming token re-renders only the live message.
const api = window.orin;
export const call = (channel, ...args) => api.invoke(channel, ...args);

let state = {
  app: null,
  threads: {}, // id -> thread with messages
  live: {}, // threadId -> streaming parts
  started: {}, // threadId -> when the running turn started (ms)
  tasks: {}, // threadId -> background tasks of its open Claude Code process
  approvals: [], // approval requests and model questions; questions carry `questions`
  questionDrafts: {}, // requestId -> { picked: { qId: string[] }, other: { qId: string } }
  // panes: the thread IDs (or null for empty slots) in the current layout; threadId is the active pane.
  // layout: preset id from layouts.mjs. cols/rows: track fractions.
  // agentsPage: the open part of the Agents page, 'runs', 'routines', 'memory', or 'profile', for agentsPick. It covers the conversation, as skillsPage does.
  // terminal: the Terminal page is open. tabs: the page each sidebar tab (chat, code) showed last.
  ui: { view: null, workspaceId: null, threadId: null, projectId: null, terminal: false, market: false, skillsPage: null, agentsPage: null, agentsPick: 'all', agentsStarter: null, agentsDraft: 0, agentsLast: { part: 'runs', pick: 'all' }, agentsReset: 0, agentsDirty: false, focusRequests: 0, searchTarget: null, panes: [], layout: 'single', cols: [1], rows: [1], focus: false, panel: null, settings: null, sidebar: true, tabs: {} },
  toast: null,
  limits: {}, // cli -> plan limits reading (see renderer/limits.js)
  runs: {}, // planner run id -> run (electron/planner.js view)
  voice: { state: 'idle' }, // idle | starting | listening | transcribing; threadId, level (0..1)
  viewer: null, // { threadId, files, index, back }: the file viewer (components/Viewer.jsx)
  dialog: null // { kind: 'text' | 'confirm', title, message, value, confirmLabel, danger, resolve }
};
const listeners = new Set();
const emit = () => listeners.forEach(l => l());
export const getState = () => state;
export function set(patch) {
  const previous = state.ui;
  state = { ...state, ...(typeof patch === 'function' ? patch(state) : patch) };
  // A full drawer would interrupt typing or hide an approval. Keep the pill
  // available for manual opening when there isn't room for automatic preview.
  if (previous.panel !== 'artifacts' && state.ui.panel === 'artifacts' && state.ui.artifact?.automatic &&
      panelSize(window.innerWidth, state.ui.sidebar, state.ui.cols.length).drawer) {
    state.ui = { ...state.ui, panel: previous.panel, artifact: null };
  }
  const ui = state.ui;
  if (previous.panel === 'artifacts' && previous.artifact &&
      (ui.threadId !== previous.threadId || ui.panel !== 'artifacts')) {
    const { threadId, back } = previous.artifact;
    const entry = selectedEntry(state.threads[threadId]?.messages, previous.artifact);
    const remembered = entry ? { ...ui.artifactHistory, [threadId]: reference(threadId, entry) } : ui.artifactHistory;
    state.ui = { ...ui, artifactHistory: remembered, artifact: null,
      panel: ui.panel === 'artifacts' ? back : ui.panel };
  }
  emit();
}
const applyUi = patch => set(s => ({ ui: { ...s.ui, ...(patch.panes && patch.panes !== s.ui.panes ? { replacements: {}, pending: {} } : {}), ...patch, ...(patch.agentsPage === null ? { agentsDirty: false } : {}) } }));
export function setUi(patch) {
  const { ui } = state;
  const leavesDraft = ('agentsPage' in patch && patch.agentsPage !== ui.agentsPage) ||
    ('agentsPick' in patch && patch.agentsPick !== ui.agentsPick) ||
    ('agentsDraft' in patch && patch.agentsDraft !== ui.agentsDraft);
  const apply = () => applyUi(patch);
  return leavesDraft ? leaveAgentDraft(apply) : apply();
}
const subscribe = listener => { listeners.add(listener); return () => listeners.delete(listener); };
export const useStore = selector => useSyncExternalStore(subscribe, () => selector(state));

// The text of an error for the user, without the prefix that Electron adds to an error from main.
export const errorText = error => String(error?.message || error).replace(/^Error invoking remote method '[^']+': (Error: )?/, '');
let toastTimer;
export function toast(message) {
  clearTimeout(toastTimer);
  set({ toast: errorText(message) });
  toastTimer = setTimeout(() => set({ toast: null }), 4200);
}
// Copies text through main and confirms it. Returns true when the text is on the clipboard.
export async function copyText(text, what = 'Text') {
  try { await call('clipboard:write', text); toast(`${what} copied to the clipboard`); return true; } catch (error) { toast(error); return false; }
}
// Wraps an action so a failure shows a toast instead of an unhandled rejection.
export const guard = fn => async (...args) => { try { return await fn(...args); } catch (error) { toast(error); } };

// The sidebar shows Chat (general chats and projects) or Code (folders). A workspace fits the view of its kind.
export const fitsView = (workspace, view) => !!workspace && (view === 'chat') === (workspace.kind !== 'code');

export async function refresh() {
  const app = await call('state');
  const { ui } = state;
  const view = ui.view || (app.workspaces.some(w => w.kind === 'code') ? 'code' : 'chat');
  const current = app.workspaces.find(w => w.id === ui.workspaceId);
  const fallbackId = fitsView(current, view) ? current.id : app.workspaces.find(w => fitsView(w, view))?.id || null;
  const exists = id => app.threads.some(t => t.id === id);
  const mapped = ui.panes.map(id => (id && exists(id) ? id : null));
  const empty = mapped.length > 0 && !mapped.some(Boolean);
  const layout = empty || !LAYOUTS[ui.layout] ? 'single' : ui.layout;
  const panes = empty ? [] : mapped;
  const cols = panes.length && ui.cols.length === LAYOUTS[layout].cols ? ui.cols : equal(LAYOUTS[layout].cols);
  const rows = panes.length && ui.rows.length === LAYOUTS[layout].rows ? ui.rows : equal(LAYOUTS[layout].rows);
  // When the open thread was deleted, the first remaining pane takes over. No open thread (home or a project page) stays that way.
  const threadId = !ui.threadId || exists(ui.threadId) ? ui.threadId : panes.find(Boolean) || null;
  const workspaceId = app.threads.find(t => t.id === threadId)?.workspaceId ?? fallbackId;
  const projectId = app.workspaces.some(w => w.id === ui.projectId && w.kind === 'project') ? ui.projectId : null;
  set({ app, tasks: app.background || {}, ui: { ...ui, view, workspaceId, threadId, projectId, panes, layout, cols, rows } });
  if (app.warning && !refresh.warned) { refresh.warned = true; toast(app.warning); }
}
export async function loadThread(id) {
  if (!id) return;
  const thread = await call('thread', id);
  set(s => ({ threads: { ...s.threads, [id]: thread }, live: thread.live ? { ...s.live, [id]: thread.live } : s.live, started: thread.startedAt ? { ...s.started, [id]: thread.startedAt } : s.started }));
}
// The planner runs of a conversation (electron/planner.js); later changes arrive with the 'planner' event.
export async function loadRuns(threadId) {
  const list = await call('planner:runs', threadId);
  set(s => ({ runs: { ...s.runs, ...Object.fromEntries(list.map(r => [r.id, r])) } }));
}
export const MAX_PANES = 4;

const resetAxes = id => ({ cols: equal(LAYOUTS[id].cols), rows: equal(LAYOUTS[id].rows) });
const emptyPanes = () => ({ panes: [], layout: 'single', cols: [1], rows: [1] });

// Opening a thread shows it in the active pane. A thread that is already in a pane gets focus instead.
function nextFor(id, split, prefer) {
  const { panes, layout, threadId } = state.ui;
  if (!threadId || !panes.includes(threadId)) return { layout: 'single', panes: [id] };
  if (panes.includes(id)) return { layout, panes };
  if (split) return place({ layout, panes, threadId }, id, prefer);
  return { layout, panes: panes.map(p => (p === threadId ? id : p)) };
}
export function focusPane(id) { if (id && id !== state.ui.threadId) show(id); }
function show(id, split = false, prefer = 'cols') {
  const thread = state.app.threads.find(t => t.id === id);
  const workspace = state.app.workspaces.find(w => w.id === thread?.workspaceId);
  const view = workspace ? (workspace.kind === 'code' ? 'code' : 'chat') : state.ui.view;
  const leaving = view !== state.ui.view;
  // A thread of the other tab starts a new layout there; the tab it leaves keeps its page.
  const next = leaving ? { layout: 'single', panes: [id] } : nextFor(id, split, prefer);
  const axes = next.layout === state.ui.layout && !leaving ? { cols: state.ui.cols, rows: state.ui.rows } : resetAxes(next.layout);
  return setUi({ threadId: id, projectId: null, terminal: false, market: false, skillsPage: null, agentsPage: null, searchTarget: null, ...next, ...axes,
    workspaceId: workspace?.id ?? state.ui.workspaceId, view, tabs: leaving ? remembered() : state.ui.tabs });
}

// The page of the current tab, kept so the tab opens on it again.
const remembered = () => {
  const { tabs, view, threadId, projectId, terminal, panes, layout, cols, rows, workspaceId } = state.ui;
  return { ...tabs, [view]: { threadId, projectId, terminal, panes, layout, cols, rows, workspaceId } };
};
// Switching tabs opens the page the tab showed last. A tab that showed nothing yet opens its newest conversation.
export function switchView(next) {
  return leaveAgentDraft(() => showView(next));
}

function showView(next) {
  const { ui, app } = state;
  if (next === ui.view) return setUi({ skillsPage: null, agentsPage: null });
  const tabs = remembered();
  const saved = tabs[next];
  const exists = id => app.threads.some(t => t.id === id);
  const inTab = w => fitsView(w, next);
  const fallbackWorkspace = (next === 'chat' ? app.workspaces.find(w => w.kind === 'chats') : app.workspaces.find(inTab))?.id || null;
  const workspaceId = inTab(app.workspaces.find(w => w.id === saved?.workspaceId)) ? saved.workspaceId : fallbackWorkspace;
  const page = { threadId: null, projectId: null, terminal: false, ...emptyPanes() };
  if (saved?.terminal) page.terminal = true;
  else if (saved?.panes?.some(id => id && exists(id))) {
    const layout = LAYOUTS[saved.layout] ? saved.layout : 'single';
    const mapped = saved.panes.map(id => (id && exists(id) ? id : null));
    const panes = mapped.length === LAYOUTS[layout].slots ? mapped : [...mapped.slice(0, LAYOUTS[layout].slots), ...Array(Math.max(0, LAYOUTS[layout].slots - mapped.length)).fill(null)];
    const threadId = saved.threadId && exists(saved.threadId) ? saved.threadId : panes.find(Boolean) || null;
    const cols = saved.cols?.length === LAYOUTS[layout].cols ? saved.cols : equal(LAYOUTS[layout].cols);
    const rows = saved.rows?.length === LAYOUTS[layout].rows ? saved.rows : equal(LAYOUTS[layout].rows);
    Object.assign(page, { threadId, panes, layout, cols, rows });
  } else if (saved?.projectId && app.workspaces.some(w => w.id === saved.projectId && w.kind === 'project')) page.projectId = saved.projectId;
  else if (!saved) {
    const newest = app.threads.filter(t => !t.provisional && inTab(app.workspaces.find(w => w.id === t.workspaceId))).toSorted((a, b) => b.updatedAt - a.updatedAt)[0];
    if (newest) Object.assign(page, { threadId: newest.id, panes: [newest.id], layout: 'single', cols: [1], rows: [1], workspaceId: newest.workspaceId });
  }
  setUi({ view: next, workspaceId, market: false, skillsPage: null, agentsPage: null, ...page, tabs });
  if (page.threadId) loadThread(page.threadId).catch(toast);
}
export const openSkills = (workspaceId, tab = 'mine') => setUi({ skillsTab: tab, skillsPage: workspaceId || state.ui.workspaceId || state.app.workspaces[0]?.id || true, agentsPage: null, settings: null });
// Confirm before replacing a form or starting navigation with side effects.
let discardingAgentDraft = false;
function leaveAgentDraft(proceed) {
  if (!state.ui.agentsPage || !state.ui.agentsDirty) return proceed();
  if (discardingAgentDraft) return;
  discardingAgentDraft = true;
  const form = state.ui.agentsDirty === 'routine' ? 'routine' : 'profile';
  return askConfirm({ title: `Discard the changes to this ${form}?`, message: 'They are not saved yet.', confirmLabel: 'Discard', danger: true })
    .then(discard => {
      if (!discard) return;
      applyUi({ agentsDirty: false, agentsReset: state.ui.agentsReset + 1 });
      return proceed();
    })
    .finally(() => { discardingAgentDraft = false; });
}

// The mode button resumes the last saved selection. A new form is only opened by an explicit request.
export function openAgents(part, pick, starter = null) {
  const target = agentPageTarget(state.ui.agentsLast, part, pick);
  return setUi({
    agentsPage: target.part, agentsPick: target.pick, skillsPage: null, settings: null,
    ...(target.pick === 'new'
      ? { agentsStarter: starter, agentsDraft: state.ui.agentsDraft + 1 }
      : { agentsStarter: null, agentsLast: target })
  });
}
export function openRequests() {
  return leaveAgentDraft(() => {
    const target = { part: 'runs', pick: 'all' };
    applyUi({
      agentsPage: target.part, agentsPick: target.pick, agentsStarter: null, agentsLast: target,
      skillsPage: null, settings: null, focusRequests: (state.ui.focusRequests || 0) + 1
    });
  });
}
export function ackFocusRequests(token) {
  if (token && state.ui.focusRequests === token) applyUi({ focusRequests: 0 });
}
export const openProject = id => setUi({ projectId: id, threadId: null, terminal: false, market: false, skillsPage: null, agentsPage: null, workspaceId: id, ...emptyPanes() });
export const openTerminal = () => setUi({ skillsPage: null, agentsPage: null, terminal: true, threadId: null, projectId: null, market: false, ...emptyPanes() });
export const openMarket = tab => setUi({ skillsPage: null, agentsPage: null, market: true, terminal: false, threadId: null, projectId: null, ...emptyPanes(), ...(typeof tab === 'string' ? { marketTab: tab } : {}) });
export const openThread = async id => leaveAgentDraft(async () => {
  show(id);
  await loadThread(id);
});
export const openSearchResult = async (id, messageId, query) => leaveAgentDraft(async () => {
  show(id);
  setUi({ searchTarget: { threadId: id, messageId, query } });
  await loadThread(id);
});
export const openInSplit = async (id, prefer = 'cols') => leaveAgentDraft(async () => {
  if (state.ui.threadId && state.ui.panes.includes(state.ui.threadId) && !state.ui.panes.includes(id)) {
    place({ layout: state.ui.layout, panes: state.ui.panes, threadId: state.ui.threadId }, id, prefer);
  }
  show(id, true, prefer);
  await loadThread(id);
});
const workspaceOf = id => state.app.threads.find(t => t.id === id)?.workspaceId;
let operation = 0;
function reserve(next, indexes, workspaceId) {
  const pending = {};
  for (const index of indexes) pending[index] = { token: ++operation, workspaceId };
  setUi({ ...next, pending });
  return pending;
}

async function populate(index, request, focus) {
  try {
    const thread = await call('thread:new', request.workspaceId, undefined, true);
    const { ui } = state;
    if (ui.pending?.[index] !== request || ui.panes[index] !== null) return;
    const pending = { ...ui.pending };
    delete pending[index];
    const panes = ui.panes.map((id, i) => i === index ? thread.id : id);
    set(s => ({
      app: { ...s.app, threads: [thread, ...s.app.threads.filter(t => t.id !== thread.id)] },
      threads: { ...s.threads, [thread.id]: thread },
      ui: { ...s.ui, panes, pending, ...(focus ? { threadId: thread.id, workspaceId: thread.workspaceId } : {}) }
    }));
    if (focus) requestAnimationFrame(() => {
      if (state.ui.threadId === thread.id) document.querySelector('.pane.active .composer textarea')?.focus();
    });
  } catch (error) {
    if (state.ui.pending?.[index] !== request) return;
    setUi({ pending: { ...state.ui.pending, [index]: { ...request, failed: true } } });
    toast(error);
  }
}

export function setLayout(id) {
  const { layout, panes, threadId } = state.ui;
  if (!LAYOUTS[id] || !threadId || !panes.length) return;
  const next = choose({ layout, panes, threadId }, id);
  const active = next.panes.includes(threadId) ? threadId : next.panes.find(Boolean) || null;
  const indexes = next.panes.flatMap((item, i) => item === null ? [i] : []);
  const pending = reserve({ ...next, ...resetAxes(next.layout), threadId: active }, indexes, workspaceOf(threadId));
  return Promise.all(indexes.map(i => populate(i, pending[i], false)));
}
export const fillSlot = async (index, id) => leaveAgentDraft(() => showInSlot(index, id));
async function showInSlot(index, id) {
  const { panes } = state.ui;
  if (panes.includes(id)) { focusPane(id); await loadThread(id); return; }
  if (index < 0 || index >= panes.length) { await openThread(id); return; }
  const next = panes.map((p, i) => (i === index ? id : p));
  setUi({ panes: next, pending: { ...state.ui.pending, [index]: undefined }, workspaceId: workspaceOf(id), threadId: id, projectId: null, terminal: false, market: false, skillsPage: null, agentsPage: null, searchTarget: null });
  await loadThread(id);
}
export function closeSlot(index) {
  const { panes, layout, threadId } = state.ui;
  if (index < 0 || index >= panes.length) return;
  const next = removeSlot({ layout, panes }, index);
  if (!next.panes.some(Boolean)) { setUi({ threadId: null, ...emptyPanes() }); return; }
  let active = threadId;
  if (!next.panes.includes(threadId)) {
    let best = -1, dist = Infinity;
    next.panes.forEach((p, i) => {
      if (!p) return;
      const d = Math.abs(i - index);
      if (d < dist) { dist = d; best = i; }
    });
    active = best >= 0 ? next.panes[best] : next.panes.find(Boolean) || null;
  }
  const axes = next.layout === layout ? {} : resetAxes(next.layout);
  setUi({ ...next, ...axes, pending: {}, threadId: active, workspaceId: workspaceOf(active) });
}
export function closePane(id) {
  const index = state.ui.panes.indexOf(id);
  if (index !== -1) closeSlot(index);
}
// Without a workspace id, the new conversation goes to the selected workspace if it fits the view, else the first that fits.
export const newThread = async (workspaceId, options) => leaveAgentDraft(() => createThread(workspaceId, options));
async function createThread(workspaceId, { split = false, prefer = 'cols', slot = null } = {}) {
  const { app, ui } = state;
  if (split || slot !== null) workspaceId ??= workspaceOf(ui.threadId);
  const selected = app.workspaces.find(w => w.id === ui.workspaceId);
  workspaceId ??= fitsView(selected, ui.view) ? selected.id : app.workspaces.find(w => fitsView(w, ui.view))?.id;
  if (!workspaceId) {
    if (ui.view !== 'code') { setUi({ settings: 'models' }); return; }
    const chosen = await call('workspace:choose');
    if (!chosen) return;
    workspaceId = chosen.id;
  }
  if (split && slot === null && ui.panes.includes(ui.threadId) && ui.threadId) {
    if (Object.values(ui.pending || {}).some(r => r && !r.failed)) throw new Error('Panes are still opening.');
    const marker = Symbol();
    const next = place(ui, marker, prefer);
    const index = next.panes.indexOf(marker);
    next.panes = next.panes.map(id => id === marker ? null : id);
    const pending = reserve({ ...next, agentsPage: null, ...(next.layout !== ui.layout ? resetAxes(next.layout) : {}) }, [index], workspaceId);
    return populate(index, pending[index], true);
  }
  const previous = ui.panes[slot];
  const token = ++operation;
  if (slot !== null) setUi({ replacements: { ...ui.replacements, [slot]: token } });
  const thread = await call('thread:new', workspaceId);
  set(s => ({ threads: { ...s.threads, [thread.id]: thread }, app: { ...s.app, threads: [thread, ...s.app.threads.filter(t => t.id !== thread.id)] } }));
  if (slot !== null && (state.ui.replacements?.[slot] !== token || state.ui.panes[slot] !== previous || state.ui.layout !== ui.layout)) return thread;
  if (slot !== null && slot >= 0 && slot < state.ui.panes.length) {
    const panes = state.ui.panes.map((p, i) => (i === slot ? thread.id : p));
    setUi({ panes, pending: { ...state.ui.pending, [slot]: undefined }, workspaceId, threadId: thread.id, projectId: null, terminal: false, market: false, skillsPage: null, agentsPage: null, searchTarget: null });
  } else {
    show(thread.id, split, prefer);
  }
  await refresh();
  return thread;
}

export function start() {
  api.on('changed', () => refresh().catch(toast));
  // Engine status and download progress arrive on their own, without a full refresh.
  api.on('planner', run => set(s => ({ runs: { ...s.runs, [run.id]: run } })));
  api.on('local', patch => set(s => (s.app ? { app: { ...s.app, local: { ...s.app.local, ...patch } } } : {})));
  api.on('thread-changed', ({ threadId }) => { if (state.threads[threadId] || state.ui.threadId === threadId) loadThread(threadId).catch(toast); refresh().catch(toast); });
  api.on('tasks', ({ threadId, tasks }) => set(s => {
    const next = { ...s.tasks };
    if (tasks.length) next[threadId] = tasks; else delete next[threadId];
    return { tasks: next };
  }));
  const streams = new Map();
  api.on('run-update', ({ threadId, parts }) => {
    if (!streams.has(threadId)) streams.set(threadId, artifactStream(threadId));
    set(s => ({ live: { ...s.live, [threadId]: parts }, ui: streams.get(threadId)(s.ui, parts) }));
  });
  api.on('run-state', ({ threadId, running, error, startedAt, messageId }) => {
    if (running || !streams.has(threadId)) streams.set(threadId, artifactStream(threadId));
    const stream = streams.get(threadId);
    if (running) set(s => ({ live: { ...s.live, [threadId]: s.live[threadId] || [] }, started: { ...s.started, [threadId]: startedAt || Date.now() } }));
    // Drop the live copy only after the saved reply has loaded, so the reply never flickers out.
    else loadThread(threadId).catch(toast).finally(() => set(s => {
      if (streams.get(threadId) !== stream) return {};
      streams.delete(threadId);
      const saved = s.threads[threadId]?.messages.find(m => m.id === messageId);
      const ui = stream(s.ui, saved?.parts || [], saved || { stopped: true });
      const live = { ...s.live };
      delete live[threadId];
      const questionDrafts = { ...s.questionDrafts };
      for (const a of s.approvals) if (a.threadId === threadId) delete questionDrafts[a.id];
      return { live, ui, approvals: s.approvals.filter(a => a.threadId !== threadId), questionDrafts };
    }));
    if (error) toast(error);
  });
  // Main keeps the pending requests. A window that opens or reloads loads them once; the events keep it current.
  // A request that ended before the snapshot arrived stays ended.
  let ended = new Set();
  const add = request => set(s => (ended?.has(request.id) || s.approvals.some(a => a.id === request.id) ? {} : { approvals: [...s.approvals, request] }));
  api.on('approval', add);
  api.on('question', add);
  api.on('approval-done', ({ id }) => {
    ended?.add(id);
    set(s => {
      const questionDrafts = { ...s.questionDrafts };
      delete questionDrafts[id];
      return { approvals: s.approvals.filter(a => a.id !== id), questionDrafts };
    });
  });
  call('decisions:pending').then(list => list.forEach(add)).catch(toast).finally(() => { ended = null; });
  api.on('open-thread', id => guard(openThread)(id));
  try { api.on('open-requests', () => guard(openRequests)()); } catch { /* Main/preload may not emit open-requests yet. */ }
  api.on('menu', action => {
    if (action === 'next-area') moveArea(1);
    if (action === 'previous-area') moveArea(-1);
    if (action === 'settings') setUi({ settings: 'models' });
    if (action === 'new-thread') guard(newThread)();
    if (action === 'sidebar') setUi({ sidebar: !state.ui.sidebar });
    if (action === 'sidebar-search') leaveAgentDraft(() => {
      setUi({ agentsPage: null, sidebar: true, focus: false });
      requestAnimationFrame(() => document.querySelector('[aria-label="Search conversations"]')?.focus());
    });
    if (action === 'split') {
      if (state.ui.terminal) window.dispatchEvent(new CustomEvent('orin-terminal', { detail: 'split-right' }));
      else guard(() => newThread(undefined, { split: true, prefer: 'cols' }))();
    }
    if (action === 'split-down') {
      if (state.ui.terminal) window.dispatchEvent(new CustomEvent('orin-terminal', { detail: 'split-down' }));
      else guard(() => newThread(undefined, { split: true, prefer: 'rows' }))();
    }
    if (action === 'focus') toggleFocus();
    if (action === 'attach' && state.ui.threadId) window.dispatchEvent(new CustomEvent('orin-attach', { detail: state.ui.threadId }));
    if (action.startsWith('find-')) window.dispatchEvent(new CustomEvent('orin-find', { detail: action.slice(5) }));
    if (action === 'focus-off' && state.ui.focus) setUi({ focus: false });
    if (action === 'import') guard(importThread)();
  });
  refresh().catch(toast);
}

export function setQuestionDraft(id, update) {
  set(s => {
    const prev = s.questionDrafts[id] || { picked: {}, other: {} };
    const next = typeof update === 'function' ? update(prev) : update;
    const questionDrafts = { ...s.questionDrafts };
    if (next == null) delete questionDrafts[id];
    else questionDrafts[id] = next;
    return { questionDrafts };
  });
}

export async function answerApproval(id, decision, { silent = false } = {}) {
  const settled = await call('run:approve', id, decision);
  set(s => {
    const questionDrafts = { ...s.questionDrafts };
    delete questionDrafts[id];
    return { approvals: s.approvals.filter(a => a.id !== id), questionDrafts };
  });
  if (!silent && settled === false) toast('This request was already answered or has ended.');
  return settled;
}

export async function answerQuestion(id, answers, { silent = false } = {}) {
  const settled = await call('run:answer', id, answers);
  set(s => {
    const questionDrafts = { ...s.questionDrafts };
    delete questionDrafts[id];
    return { approvals: s.approvals.filter(a => a.id !== id), questionDrafts };
  });
  if (!silent && settled === false) toast('These questions were already answered or have ended.');
  return settled;
}

// In-app dialogs. Electron has no window.prompt, and the native confirm sheet does not match the app.
// askText resolves to the text or null; askConfirm resolves to true or false.
const dialogQueue = [];
function enqueueDialog(options) { return new Promise(resolve => {
  const dialog = { ...options, resolve };
  if (state.dialog) dialogQueue.push(dialog); else set({ dialog });
}); }
export const askText = (title, value = '') => enqueueDialog({ kind: 'text', title, value });
export const askConfirm = ({ title, message = '', confirmLabel = 'OK', danger = false }) => enqueueDialog({ kind: 'confirm', title, message, confirmLabel, danger });
export function closeDialog(result) {
  state.dialog?.resolve(result);
  set({ dialog: dialogQueue.shift() || null });
}

// File → Import Conversation: into the current workspace (or the first one), then open it.
export const importThread = async () => leaveAgentDraft(importConversation);
async function importConversation() {
  const workspaceId = state.ui.workspaceId || state.app.workspaces[0]?.id;
  if (!workspaceId) throw new Error('Add a workspace first.');
  const id = await call('thread:import', workspaceId);
  if (id) { await openThread(id); toast('Conversation imported. The next message sends the transcript to the model.'); }
}

export async function exportThread(thread, format) {
  const file = await call('thread:export', thread.id, format);
  if (file) toast(`Saved ${file.split('/').pop()}.`);
}

// Ship: the model writes the handoff in the conversation, then the dialog opens (components/Ship.jsx). A user who left
// the conversation in the meantime is not interrupted.
export async function shipThread(id) {
  if (!state.ui.panes.includes(id) && state.ui.threadId !== id) await openThread(id);
  const ship = await call('ship:start', id);
  if (!ship) return;
  await loadThread(id);
  if (state.ui.threadId === id && !state.ui.settings && !state.dialog) setUi({ ship: { threadId: id, ...ship } });
  else toast('The handoff is ready. Choose Ship again in its conversation to open it.');
}

export async function deleteThread(thread) {
  let message = 'The conversation is deleted from Orchestaff. You cannot undo this.';
  // After Ship, the check runs again: files can have changed since then.
  if (thread.shipped) {
    const { checks, attachments } = await call('ship:check', thread.id);
    const open = checks.filter(c => c.state !== 'ok').map(c => c.text);
    message = [safe(checks) ? 'It is safe to delete.' : 'It is not safe to delete yet.', ...open, attachments.length ? `Its attached files are deleted too: ${attachments.join(', ')}.` : '', 'You cannot undo this.'].filter(Boolean).join(' ');
  }
  if (!await askConfirm({ title: `Delete “${thread.title}”?`, message, confirmLabel: 'Delete', danger: true })) return;
  await call('thread:delete', thread.id);
  closePane(thread.id);
}

// Focus mode: one pane, edge to edge, no sidebar or toolbars, in macOS full screen. Escape or the shortcut leaves it
// and keeps full screen.
export function toggleFocus(on = !state.ui.focus) {
  setUi({ focus: on });
  // Leaving focus mode keeps the window as it is; only the layout inside the app changes.
  if (on) call('window:fullscreen', true).catch(() => {});
}
