import { selectedEntry } from '../artifact-state.mjs';
import { reference } from '../../electron/artifacts.mjs';
import { completeMentions } from '../../electron/mention-syntax.mjs';
import { useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { ArrowUp, Square, Plus, Mic, Paperclip, AtSign, Sparkles, SquareSlash, ChevronLeft, Columns2, X } from 'lucide-react';
import { Menu, MenuItem, MenuSeparator } from './Menu.jsx';
import { modesOf } from '../labels.js';
import { useStore, getState, call, guard, toast, askConfirm, askText, setUi, newThread, openThread, openInSplit, focusPane, shipThread } from '../store.js';
import { isLong } from '../../electron/ship.mjs';
import { CommandMenu, useCommands, useMentionTargets, useMenuItems, trigger, builtin, BUILTINS, optionId } from './CommandMenu.jsx';
import { MentionChip } from './MentionChip.jsx';
import { startVoice, stopVoice, cancelVoice } from '../voice/voice.js';
import { PromptLibrary } from './PromptLibrary.jsx';
import { ModelPicker } from './ModelPicker.jsx';
import { Attachments } from './Attachments.jsx';
import { useLimits, refreshLimits, level, leftText, WARN, agoText, windowText } from '../limits.js';
import { Select } from './Select.jsx';

const MAX_IMAGE = 5 * 1024 * 1024; // the API limit for one image
const MAX_FILES = 10;
const MAX_SELECTED_SKILLS = 5;
const readData = file => new Promise((resolve, reject) => {
  const reader = new FileReader();
  reader.onload = () => resolve({ name: file.name || 'Pasted file', data: String(reader.result).split(',')[1] || '' });
  reader.onerror = () => reject(reader.error);
  reader.readAsDataURL(file);
});

const tokens = n => (n >= 1e6 ? `${+(n / 1e6).toFixed(1)}M` : n >= 1000 ? `${+(n / 1000).toFixed(1)}k` : String(n));
const cap = text => text.charAt(0).toUpperCase() + text.slice(1);

// The plan's usage windows for CLI subscriptions: the ring shows the session window (the shortest one) and turns
// amber at 80% and red at 95% of any window. The hover card shows every window, what is left, the resets, and the context size.
// API and local models have no plan limits, so their ring shows how full the context was after the last reply.
function UsageRing({ thread, preset }) {
  const cli = preset?.cli || null;
  const limits = useLimits(thread.connectionId, cli);
  const usage = thread.messages.findLast(m => m.role === 'assistant' && m.usage?.used != null)?.usage;
  const contextShare = usage?.window ? Math.max(0, Math.min(1, usage.used / usage.window)) : 0;
  const context = !usage ? 'Context: shows after the first reply.'
    : usage.window ? `Context: ${tokens(usage.used)} of ${tokens(usage.window)} tokens (${Math.round(contextShare * 100)}%)`
    : `Context: ${tokens(usage.used)} tokens. This model does not report its context size.`;
  const windows = limits?.windows || [];
  const known = windows.filter(w => w.used != null);
  const session = known[0];
  const share = session ? Math.max(0, Math.min(1, session.used / 100)) : windows.length ? 0 : contextShare;
  const tone = limits?.status === 'exhausted' ? 'full' : level(known.length ? Math.max(...known.map(w => w.used)) : windows.length ? 0 : contextShare * 100);
  const nearest = known.filter(w => w.used >= WARN).sort((a, b) => b.used - a.used)[0];
  // The label says all that the card shows, because the card opens only for the eye.
  const label = [limits?.plan, ...windows.map(w => (w.used == null ? `${w.label}: ${windowText(w)}` : `${w.label}: ${w.used}% used, ${leftText(w)}`)), limits?.old && `Last reading ${agoText(limits.at)}`, limits?.note, limits?.resets && resetsText(limits.resets), context].filter(Boolean).join('. ').replaceAll('..', '.');
  const r = 6.5;
  return (
    <>
      {nearest ? <span className={`limit-warn ${level(nearest.used)}`}><span className="limit-name">{nearest.label.replace(/ \(.*\)$/, '')}: </span>{leftText(nearest)}</span> : null}
      <span className={`usage-ring ${tone}`} aria-label={label} role="img" tabIndex={0} onMouseEnter={() => cli && refreshLimits(thread.connectionId, cli)}>
        <svg width="18" height="18" viewBox="0 0 18 18">
          <circle cx="9" cy="9" r={r} className="usage-track" />
          {share > 0 ? <circle cx="9" cy="9" r={r} className="usage-fill" pathLength="100" strokeDasharray={`${share * 100} ${100 - share * 100}`} transform="rotate(-90 9 9)" /> : null}
        </svg>
        <span className="usage-card" role="tooltip">
          {limits?.plan ? <span className="usage-plan">{limits.plan}</span> : cli && !limits ? <span className="usage-misc">Reading plan usage…</span> : null}
          {windows.map(w => (
            <span key={w.id} className="usage-row">
              <span className="usage-head"><span>{w.label}</span><span>{w.used == null ? '' : `${w.used}% used`}</span></span>
              <span className={`usage-bar ${level(w.used)}`}><i style={{ width: `${w.used || 0}%` }} /></span>
              <span className="usage-foot">{windowText(w)}</span>
            </span>
          ))}
          <span className="usage-misc">{context}</span>
          {limits?.note ? <span className="usage-misc">{limits.note}</span> : null}
          {limits?.resets ? <span className="usage-misc">{resetsText(limits.resets)}. Use it in Settings → Subscriptions.</span> : null}
          {windows.length && limits?.at ? <span className="usage-misc">{limits.old ? 'Last reading' : 'Updated'} {agoText(limits.at)}</span> : null}
        </span>
      </span>
    </>
  );
}

// The row under the box stays on one line. Each level hides one more item (`.composer-row[data-c1]` to `[data-c7]` in
// styles.css). fit() measures the items at full width and picks the lowest level at which they all fit, so nothing
// is hidden or cut while there is room. Past the last level the pickers get short (the model first).
const ROW_LEVELS = 7;
function useFitRow() {
  const ref = useRef(null);
  useLayoutEffect(() => {
    const row = ref.current;
    if (!row) return;
    const set = level => { for (let i = 1; i <= ROW_LEVELS; i++) row.toggleAttribute(`data-c${i}`, i <= level); };
    const overflows = () => { const right = row.getBoundingClientRect().right + 0.5; return [...row.children].some(child => child.getBoundingClientRect().right > right); };
    const fit = () => {
      row.setAttribute('data-measure', '');
      let level = 0;
      set(0);
      while (level < ROW_LEVELS && overflows()) set(++level);
      row.removeAttribute('data-measure');
    };
    fit();
    // Width changes, and label changes (model, access, effort, the limit warning).
    const resize = new ResizeObserver(fit), mutation = new MutationObserver(fit);
    resize.observe(row);
    mutation.observe(row, { childList: true, subtree: true, characterData: true });
    return () => { resize.disconnect(); mutation.disconnect(); };
  }, []);
  return ref;
}

// Voice input with one button: a click starts and the next click stops; a press longer than HOLD_MS is
// hold-to-talk and stops on release. Fn works the same way in the active pane (debounced briefly so Fn chords
// such as Fn+Delete do not start the microphone). Escape cancels.
const HOLD_MS = 350;
const FN_DEBOUNCE_MS = 100;
const isFn = e => e.key === 'Fn' || e.code === 'Fn';
function useVoiceControl(threadId) {
  const pressedAt = useRef(0);
  const fnTimer = useRef(0);
  const down = () => {
    const voice = getState().voice;
    if (voice.state === 'listening' && voice.threadId === threadId) { pressedAt.current = 0; stopVoice(); return; }
    if (voice.state !== 'idle') return;
    pressedAt.current = Date.now();
    startVoice(threadId);
  };
  const up = () => { if (pressedAt.current && Date.now() - pressedAt.current > HOLD_MS) stopVoice(); pressedAt.current = 0; };
  useEffect(() => {
    const active = () => {
      const s = getState();
      return s.ui.threadId === threadId && !s.ui.settings && !s.dialog && !s.viewer;
    };
    const clearFnTimer = () => { if (fnTimer.current) { clearTimeout(fnTimer.current); fnTimer.current = 0; } };
    const fnDown = () => {
      if (!active()) return;
      const voice = getState().voice;
      if (voice.state === 'listening' && voice.threadId === threadId) { clearFnTimer(); pressedAt.current = 0; stopVoice(); return; }
      if (voice.state !== 'idle' || pressedAt.current || fnTimer.current) return;
      pressedAt.current = Date.now();
      fnTimer.current = setTimeout(() => { fnTimer.current = 0; if (active() && getState().voice.state === 'idle') startVoice(threadId); }, FN_DEBOUNCE_MS);
    };
    const fnUp = () => {
      if (fnTimer.current) {
        clearFnTimer();
        pressedAt.current = 0;
        if (active() && getState().voice.state === 'idle') startVoice(threadId);
        return;
      }
      if (pressedAt.current) up();
    };
    const fnCancel = () => {
      if (fnTimer.current) { clearFnTimer(); pressedAt.current = 0; return; }
      if (!pressedAt.current) return;
      pressedAt.current = 0;
      const voice = getState().voice;
      if (voice.threadId === threadId && (voice.state === 'starting' || voice.state === 'listening')) cancelVoice();
    };
    const onDown = e => {
      const voice = getState().voice;
      if (e.key === 'Escape' && voice.threadId === threadId && (voice.state === 'listening' || voice.state === 'starting')) { e.preventDefault(); clearFnTimer(); pressedAt.current = 0; cancelVoice(); return; }
      if (isFn(e) && !e.metaKey && !e.ctrlKey && !e.altKey && !e.shiftKey && !e.repeat && active()) { e.preventDefault(); fnDown(); }
      else if ((pressedAt.current || fnTimer.current) && !isFn(e) && active()) fnCancel();
    };
    const onUp = e => { if (isFn(e) && (pressedAt.current || fnTimer.current)) fnUp(); };
    const onBlur = () => { if (fnTimer.current) { clearFnTimer(); pressedAt.current = 0; } };
    const offFn = window.orin.on('fn-key', type => {
      if (type === 'down') fnDown();
      else if (type === 'up') fnUp();
      else if (type === 'cancel') fnCancel();
    });
    window.addEventListener('keydown', onDown);
    window.addEventListener('keyup', onUp);
    window.addEventListener('blur', onBlur);
    return () => {
      clearFnTimer();
      offFn();
      window.removeEventListener('keydown', onDown);
      window.removeEventListener('keyup', onUp);
      window.removeEventListener('blur', onBlur);
    };
  }, [threadId]);
  return { down, up };
}

function MicButton({ threadId }) {
  const voice = useStore(s => s.voice);
  const { down, up } = useVoiceControl(threadId);
  const mine = voice.threadId === threadId;
  const listening = mine && voice.state === 'listening';
  const busy = mine && (voice.state === 'transcribing' || voice.state === 'starting');
  const label = listening ? 'Stop (click, or release when holding)' : busy ? 'Finishing…' : 'Voice input: click to start, or hold to talk (Fn)';
  return (
    <button className={`icon-btn mic tip ${listening ? 'live' : ''} ${busy ? 'busy' : ''}`} data-tip={label} aria-label={label} aria-pressed={listening}
      disabled={voice.state !== 'idle' && !mine}
      style={listening ? { '--level': voice.level || 0 } : undefined}
      onPointerDown={e => { if (e.button === 0) { e.preventDefault(); down(); } }} onPointerUp={up} onPointerLeave={() => listening && up()}
      onKeyDown={e => { if ((e.key === 'Enter' || e.key === ' ') && !e.repeat) { e.preventDefault(); down(); } }} onKeyUp={e => { if (e.key === 'Enter' || e.key === ' ') up(); }}>
      {busy ? <span className="mini-spin" /> : <Mic size={16} />}
    </button>
  );
}

function VoiceStatus({ threadId }) {
  const voice = useStore(s => s.voice);
  if (voice.threadId !== threadId || voice.state === 'idle') return null;
  const text = voice.state === 'listening' ? 'Listening… the words show as you speak. Click the mic or release to finish. Esc cancels.'
    : voice.state === 'starting' ? 'Starting the microphone…' : 'Finishing the text…';
  return <div className="voice-status" role="status">{text}</div>;
}

// The rest of the first suggestion, then the newest earlier user message, that starts with the typed text.
const MIN_TYPED = 2;
const userText = m => (m.role === 'user' ? (m.parts || []).filter(p => p.type === 'text').map(p => p.text).join('\n') : '');
export function completion(text, suggestions, messages) {
  if (text.trim().length < MIN_TYPED || text.includes('\n') || /^[/@]/.test(text)) return '';
  const typed = text.toLowerCase();
  const earlier = messages.map(userText).filter(t => t && !t.includes('\n')).reverse();
  const match = [...suggestions, ...earlier].find(c => c.length > text.length && c.toLowerCase().startsWith(typed));
  return match ? match.slice(text.length) : '';
}

// Drafts (text and attachments) survive switching between conversations, and a restart: main keeps a copy
// (electron/drafts.js), written 300 ms after the last change. loadDrafts() fills them once before the first render.
const drafts = new Map();
const attachmentDrafts = new Map();
const skillDrafts = new Map();
// Trial approvals are scoped to this app session and never written to disk.
const skillTrialDrafts = new Map();
const saveTimers = new Map();
function persist(threadId) {
  clearTimeout(saveTimers.get(threadId));
  saveTimers.set(threadId, setTimeout(() => {
    saveTimers.delete(threadId);
    call('draft:set', threadId, { text: drafts.get(threadId) ?? '', files: attachmentDrafts.get(threadId) || [], skills: skillDrafts.get(threadId) || [] }).catch(() => {});
  }, getState().app?.threads.find(t => t.id === threadId)?.provisional ? 0 : 300));
}
export async function loadDrafts() {
  const saved = await call('draft:all');
  for (const [id, draft] of Object.entries(saved || {})) {
    if (!drafts.has(id)) drafts.set(id, draft.text);
    if (!attachmentDrafts.has(id) && draft.files.length) attachmentDrafts.set(id, draft.files);
    if (!skillDrafts.has(id) && draft.skills?.length) skillDrafts.set(id, draft.skills);
  }
}
// A mounted composer listens, so a draft set from outside (rewind, a suggestion) shows at once.
function updateSkillDraft(id, skills) {
  skillDrafts.set(id, skills);
  persist(id);
  window.dispatchEvent(new CustomEvent('orin-skill-draft', { detail: id }));
}
export function addSkillToDraft(id, skill) {
  const selected = skillDrafts.get(id) || [];
  if (selected.some(item => item.key === skill.skillKey)) return;
  if (!skill.skillKey) return;
  if (selected.length >= MAX_SELECTED_SKILLS) { toast('Choose up to five skills per request.'); return; }
  updateSkillDraft(id, [...selected, { key: skill.skillKey, name: skill.skillLabel || skill.name }]);
}

export function setTrialDraft(id, trial) {
  if (trial) skillTrialDrafts.set(id, trial);
  else skillTrialDrafts.delete(id);
  window.dispatchEvent(new CustomEvent('orin-skill-draft', { detail: id }));
}

export const getDraft = threadId => drafts.get(threadId) ?? '';
export const setDraft = (threadId, text) => { drafts.set(threadId, text); persist(threadId); window.dispatchEvent(new CustomEvent('orin-draft', { detail: threadId })); };

const NO_TASKS = [];
const TASK_KIND = { local_bash: 'Shell', local_agent: 'Agent', local_workflow: 'Workflow' };
const clock = ms => { const s = Math.max(0, Math.floor(ms / 1000)); return s < 3600 ? `${Math.floor(s / 60)}:${String(s % 60).padStart(2, '0')}` : `${Math.floor(s / 3600)}h ${Math.floor(s / 60) % 60}m`; };

// Background tasks of the conversation's Claude Code process. The next message goes into the same process,
// and the CLI answers by itself when a task ends.
function TaskStrip({ threadId, tasks, running }) {
  const [now, setNow] = useState(Date.now());
  const [stopping, setStopping] = useState(() => new Set());
  useEffect(() => { const timer = setInterval(() => setNow(Date.now()), 1000); return () => clearInterval(timer); }, []);
  const stop = id => { setStopping(s => new Set(s).add(id)); call('run:stop-task', threadId, id).catch(error => { toast(error); setStopping(s => { const n = new Set(s); n.delete(id); return n; }); }); };
  return (
    <div className="task-strip" role="status" aria-label="Background tasks">
      <div className="task-head">{running ? 'Background tasks' : 'Waiting for background work'} · {tasks.length}</div>
      {tasks.map(t => (
        <div key={t.id} className="task-row">
          <span className="task-kind">{TASK_KIND[t.type] || 'Task'}</span>
          <span className="task-name" title={t.description}>{t.description || t.id}</span>
          <span className="task-time">{clock(now - t.startedAt)}</span>
          <button className="task-stop" disabled={stopping.has(t.id)} onClick={() => stop(t.id)} aria-label={`Stop ${t.description || 'task'}`}>{stopping.has(t.id) ? 'Stopping' : 'Stop'}</button>
        </div>
      ))}
    </div>
  );
}

// A comparison copy says what it compares with and where it works. With its own worktree, Apply moves its file
// changes into the user's folder after a confirm that lists them; a change that does not fit moves nothing.
function CompareStrip({ thread, running }) {
  const original = useStore(s => s.app.threads.find(t => t.id === thread.compare.with));
  const [busy, setBusy] = useState(false);
  const apply = guard(async () => {
    setBusy(true);
    try {
      const { files, stat } = await call('compare:changes', thread.id);
      if (!files.length) { toast('The copy changed no files.'); return; }
      if (!await askConfirm({ title: `Apply ${files.length} changed file${files.length === 1 ? '' : 's'} to your folder?`, message: stat, confirmLabel: 'Apply' })) return;
      const result = await call('compare:apply', thread.id);
      toast(result.applied ? `Applied ${result.files.length} file${result.files.length === 1 ? '' : 's'} to your folder.` : `Nothing applied: ${result.error}`);
    } finally { setBusy(false); }
  });
  return (
    <div className="task-strip compare-strip" role="status" aria-label="Comparison copy">
      <div className="task-row">
        <span className="task-name">Copy of “{original?.title || 'a deleted conversation'}” · {thread.compare.worktree ? 'edits its own git worktree' : 'read only'}</span>
        {thread.compare.worktree ? <button className="task-stop" disabled={running || busy} onClick={apply}>Apply to my folder</button> : null}
      </div>
    </div>
  );
}

export function Composer({ thread, workspace, modelLabel }) {
  const view = useStore(s => s.ui.panel === 'artifacts' && s.ui.artifact?.threadId === thread.id ? s.ui.artifact : null);
  const pinned = useStore(s => s.ui.artifactDrafts?.[thread.id]);
  const selectedArtifact = view ? selectedEntry(thread.messages, view) : null;
  const artifact = view ? view.block && !view.removed && !view.live && reference(thread.id, selectedArtifact || view.block) : pinned;
  const removeArtifact = () => {
    const ui = getState().ui;
    setUi({ artifactDrafts: { ...ui.artifactDrafts, [thread.id]: null },
      ...(view && ui.artifact === view ? { artifact: { ...view, removed: true } } : {}) });
  };
  const row = useFitRow();
  const running = useStore(s => !!s.live[thread.id]);
  const tasks = useStore(s => s.tasks[thread.id]) || NO_TASKS;
  const waiting = tasks.length > 0; // settings stay fixed while the process waits for its tasks
  const app = useStore(s => s.app);
  const [selection, setSelection] = useState(() => skillDrafts.get(thread.id) || []);
  const [trial, setTrial] = useState(() => skillTrialDrafts.get(thread.id));
  const [trialStatus, setTrialStatus] = useState(null);
  const choices = useCommands(selection.length > 0, workspace.id, thread);
  useEffect(() => {
    const sync = event => {
      if (event.detail !== thread.id) return;
      setSelection(skillDrafts.get(thread.id) || []);
      setTrial(skillTrialDrafts.get(thread.id));
    };
    window.addEventListener('orin-skill-draft', sync);
    return () => window.removeEventListener('orin-skill-draft', sync);
  }, [thread.id]);
  useEffect(() => {
    setTrialStatus(null);
    if (!trial?.id) return;
    let live = true;
    call('skills:trial-status', trial.id, thread.id).then(value => { if (live) setTrialStatus(value); }, () => { if (live) setTrialStatus('unavailable'); });
    return () => { live = false; };
  }, [trial?.id, thread.id, thread.model, thread.connectionId]);
  const unavailable = thread.planner ? selection.length > 0 || !!trial
    : selection.some(skill => choices && !choices.some(item => item.skillKey === skill.key)) ||
      trial && trialStatus && trialStatus !== 'available';
  const [text, setText] = useState(() => drafts.get(thread.id) ?? '');
  const [files, updateFiles] = useState(() => attachmentDrafts.get(thread.id) || []);
  const setFiles = next => updateFiles(previous => { const value = typeof next === 'function' ? next(previous) : next; attachmentDrafts.set(thread.id, value); persist(thread.id); return value; }); // file parts already copied into the thread's folder
  const input = useRef(null);
  const mirror = useRef(null);
  const connection = app.connections.find(c => c.id === thread.connectionId);
  const preset = connection && app.presets[connection.preset];
  const isCli = preset?.kind === 'cli';
  const modes = preset ? modesOf(app.modes, preset) : app.modes.api;
  const mode = modes.find(m => m.id === thread.mode) || modes[0];

  const update = value => { setText(value); drafts.set(thread.id, value); persist(thread.id); };
  const [caret, setCaret] = useState(null);
  const hasAt = text.includes('@');
  const mentionTargets = useMentionTargets(hasAt, workspace.id, thread.id);
  const chips = useMemo(
    () => (hasAt && mentionTargets.length ? completeMentions(text, mentionTargets, { caret }) : []),
    [hasAt, mentionTargets, text, caret]
  );
  const hasChips = chips.length > 0;
  // The / or @ menu follows the caret. A closed menu stays closed until the trigger word changes.
  const [menu, setMenu] = useState(null);
  const [index, setIndex] = useState(0);
  const dismissed = useRef(null); // a ref, so an onSelect in the same event sees the Escape at once
  const items = useMenuItems(menu, workspace.id, thread, mentionTargets);
  const follow = (value, caret) => {
    const found = trigger(value, caret);
    const key = found && `${found.kind}:${found.start}`;
    if (!found) dismissed.current = null;
    const next = found && key !== dismissed.current ? found : null;
    setMenu(open => (open?.kind === next?.kind && open?.start === next?.start && open?.query === next?.query ? open : next));
    if (next?.query !== menu?.query || next?.kind !== menu?.kind) setIndex(0);
  };
  // The ghost text: the first suggested reply shows in the empty box, and Tab takes it.
  const last = thread.messages.at(-1);
  const suggestions = !running && last?.role === 'assistant' ? (last.suggestions || []).slice(0, 3) : [];
  const ghost = !text ? suggestions[0] || '' : '';
  // While the user types, the rest of a matching suggestion or earlier message shows after the caret. Tab or → takes it.
  const [atEnd, setAtEnd] = useState(true);
  const rest = !menu && atEnd ? completion(text, suggestions, thread.messages) : '';
  // The box fits its text on every change: typing, a send that clears it, voice input, or a restored draft.
  useLayoutEffect(() => {
    const el = input.current;
    if (!el) return;
    el.style.height = 'auto';
    if (text) el.style.height = Math.min(el.scrollHeight, 260) + 'px';
    if (mirror.current) mirror.current.scrollTop = el.scrollTop;
  }, [text]);
  useEffect(() => {
    const onDraft = e => { if (e.detail === thread.id) { setText(drafts.get(thread.id) ?? ''); input.current?.focus(); } };
    window.addEventListener('orin-draft', onDraft);
    return () => window.removeEventListener('orin-draft', onDraft);
  }, [thread.id]);
  // Any file type. Main copies it into the thread's folder; a pasted file without a path is sent as bytes.
  const add = parts => setFiles(list => [...list, ...parts].slice(0, MAX_FILES));
  const attach = guard(async list => {
    for (const file of [...list]) {
      if (!isCli && file.type?.startsWith('image/') && file.size > MAX_IMAGE) throw new Error(`${file.name} is larger than 5 MB, the image limit for API models.`);
      const source = window.orin.pathFor?.(file);
      add(source ? await call('files:attach', thread.id, [source]) : [await call('files:attach-data', thread.id, await readData(file))]);
    }
  });
  const pick = guard(async () => add(await call('files:pick', thread.id)));
  // File > Attach Files (⌘U) reaches the composer of the active pane.
  useEffect(() => {
    const onAttach = e => { if (e.detail === thread.id) pick(); };
    window.addEventListener('orin-attach', onAttach);
    return () => window.removeEventListener('orin-attach', onAttach);
  });
  // The + menu's "Add from workspace": an @ at the caret opens the file search.
  const mention = () => {
    const el = input.current;
    const caret = el.selectionStart ?? text.length, before = text.slice(0, caret);
    const pad = before && !/\s$/.test(before) ? ' ' : '';
    const value = before + pad + '@' + text.slice(caret), at = caret + pad.length + 1;
    update(value);
    requestAnimationFrame(() => { el.focus(); el.setSelectionRange(at, at); setCaret(at); dismissed.current = null; follow(value, at); });
  };
  // Orchestaff's own commands run here, for every model, and never go to the model.
  const signal = name => window.dispatchEvent(new CustomEvent('orin-picker', { detail: `${thread.id}:${name}` }));
  const runBuiltin = guard(async ({ name, args }) => {
    update(''); setMenu(null);
    if (name === 'clear') {
      if (running) throw new Error('Stop the reply first.');
      focusPane(thread.id);
      const fresh = await call('thread:new', workspace.id, { connectionId: thread.connectionId, model: thread.model, effort: thread.effort, mode: thread.mode });
      await openThread(fresh.id);
      toast('New conversation. The old one is in the sidebar.');
    }
    if (name === 'ship') {
      if (await call('ship:own', workspace.id)) {
        toast('This workspace has its own /ship, so it goes to the model. For the app’s Ship, use the conversation menu.');
        await call('run:send', thread.id, { text: '/ship' });
      } else await shipThread(thread.id);
    }
    if (name === 'effort' && !(preset?.efforts?.length > 1)) throw new Error('This model has no effort levels.');
    if (name === 'model' || name === 'effort' || name === 'access') signal(name);
    if (name === 'rename') { const title = args || await askText('Conversation name', thread.title); if (title) await call('thread:rename', thread.id, title); }
    if (name === 'attach') await pick();
    if (name === 'split') await newThread(workspace.id, { split: true });
    if (name === 'skills' || name === 'changes') setUi({ panel: name === 'skills' ? 'skills' : 'git' });
    if (name === 'settings') setUi({ settings: 'models' });
  });
  // A picked command: Orchestaff commands without arguments run at once; other commands go at the start of the text.
  // From the / menu, the typed "/word" is replaced; from the + menu, the whole text follows the command.
  const command = (item, rest = text) => {
    const el = input.current;
    if (item.kind === 'builtin' && !item.hint) { runBuiltin({ name: item.name, args: '' }); return; }
    update(`/${item.name} ${rest.trimStart()}`); setMenu(null);
    requestAnimationFrame(() => { el.focus(); el.setSelectionRange(item.name.length + 2, item.name.length + 2); setCaret(item.name.length + 2); });
  };
  // A picked item: commands as above; files go into the text.
  const choose = item => {
    const el = input.current;
    if (menu.kind === 'slash') {
      const rest = text.slice(el.selectionStart).replace(/^\S*/, '');
      if (item.kind === 'skill') {
        addSkillToDraft(thread.id, item);
        update(rest.trimStart());
        setMenu(null);
      } else command(item, rest);
      return;
    }
    const caret = el.selectionStart;
    const ref = item.name.replace(/ /g, '\\ ');
    const head = text.slice(0, menu.start) + '@' + ref + (item.kind === 'folder' ? '' : ' ');
    const value = head + text.slice(caret).replace(/^\S*/, '');
    update(value);
    // A folder keeps the menu open, so the search goes on inside it.
    if (item.kind === 'folder') follow(value, head.length); else setMenu(null);
    requestAnimationFrame(() => { el.setSelectionRange(head.length, head.length); setCaret(head.length); });
  };
  const onKey = e => {
    if (e.key === 'Backspace' && !e.nativeEvent.isComposing && !e.metaKey && !e.ctrlKey && !e.altKey && !e.shiftKey) {
      const el = e.currentTarget;
      if (el.selectionStart === el.selectionEnd) {
        const hit = chips.find(c => c.end === el.selectionStart);
        if (hit) {
          e.preventDefault();
          el.setSelectionRange(hit.start, hit.end);
          document.execCommand('delete');
          return;
        }
      }
    }
    if (menu && (e.key === 'ArrowDown' || e.key === 'ArrowUp') && items.length) { e.preventDefault(); setIndex(i => (i + (e.key === 'ArrowDown' ? 1 : items.length - 1)) % items.length); return; }
    if (menu && (e.key === 'Enter' || e.key === 'Tab') && items[index] && !e.shiftKey && !e.nativeEvent.isComposing) { e.preventDefault(); choose(items[index]); return; }
    if (menu && e.key === 'Escape') { e.preventDefault(); e.stopPropagation(); dismissed.current = `${menu.kind}:${menu.start}`; setMenu(null); return; }
    if (e.key === 'Tab' && !e.shiftKey && ghost) { e.preventDefault(); update(ghost); return; }
    if (((e.key === 'Tab' && !e.shiftKey) || (e.key === 'ArrowRight' && !e.metaKey && !e.altKey)) && rest) { e.preventDefault(); update(text + rest); return; }
    if (e.key === 'Enter' && !e.shiftKey && !e.nativeEvent.isComposing) { e.preventDefault(); send(); }
  };
  const send = guard(async () => {
    if (running || (!text.trim() && !files.length)) return;
    if (unavailable) { toast('Remove the unavailable skill or choose a supported model.'); return; }
    const own = !files.length && builtin(text);
    if (own) { runBuiltin(own); return; }
    if (getState().voice.threadId === thread.id && getState().voice.state !== 'idle') await stopVoice({ finish: true });
    // Text typed while the send was on its way stays in the box; only what was sent is cleared.
    const sent = getDraft(thread.id), sentFiles = files;
    const sentSkills = skillDrafts.get(thread.id) || [];
    const sentTrial = skillTrialDrafts.get(thread.id);
    await call('run:send', thread.id, {
      artifact: artifact || undefined, text: sent, files: sentFiles.map(({ path, name }) => ({ path, name })),
      skills: sentSkills.map(skill => skill.key), trialId: sentTrial?.id
    });
    if (sentSkills.length) updateSkillDraft(thread.id, (skillDrafts.get(thread.id) || []).filter(skill => !sentSkills.includes(skill)));
    if (sentTrial && skillTrialDrafts.get(thread.id) === sentTrial) setTrialDraft(thread.id, null);
    if (pinned && pinned === getState().ui.artifactDrafts?.[thread.id]) removeArtifact();
    if (getDraft(thread.id) === sent) update('');
    setFiles(list => list.filter(f => !sentFiles.includes(f)));
  });
  // Compare: the same message goes to this conversation and to a copy on the chosen model, side by side.
  const [comparing, setComparing] = useState(false);
  const compareWith = guard(async (connectionId, model) => {
    setComparing(false);
    if (running || (!text.trim() && !files.length) || skillDrafts.get(thread.id)?.length || skillTrialDrafts.has(thread.id)) return;
    const other = app.connections.find(c => c.id === connectionId);
    const code = workspace.kind === 'code';
    if (!await askConfirm({ title: `Compare with ${model || other?.name || 'that model'}?`, confirmLabel: 'Send to both',
      message: `Your message goes to this conversation and to a copy on ${other?.name || 'the other model'}. The copy is one more reply on that plan or key.${code ? ' In git, the copy edits its own worktree; your folder changes only when you apply its changes. Without git, the copy is read only.' : ''}` })) return;
    const sent = getDraft(thread.id), sentFiles = files;
    const { copyId } = await call('compare:start', thread.id, { connectionId, model, artifact: artifact || undefined, text: sent, files: sentFiles.map(({ path, name }) => ({ path, name })) });
    if (pinned && pinned === getState().ui.artifactDrafts?.[thread.id]) removeArtifact();
    if (getDraft(thread.id) === sent) update('');
    setFiles(list => list.filter(f => !sentFiles.includes(f)));
    await openInSplit(copyId).catch(() => toast('The copy is in the sidebar. Close a pane to show it here.'));
  });
  const setting = patch => guard(() => call('thread:settings', thread.id, patch))();
  const onAccess = async id => {
    if (id === 'full' && !await askConfirm({ title: isCli ? 'Turn on full access?' : 'Allow tools without asking?', message: isCli ? 'The agent can run any tool without approval in this conversation, including outside this folder.' : 'Connected tools run without asking in this conversation.', confirmLabel: 'Turn on', danger: true })) return;
    setting({ mode: id });
  };

  const mirrorNodes = useMemo(() => {
    if (!hasChips) return <span>{text}</span>;
    const parts = [];
    let cursor = 0;
    for (const chip of chips) {
      if (chip.start > cursor) parts.push(<span key={`t-${cursor}`}>{text.slice(cursor, chip.start)}</span>);
      const connection = app.connections.find(c => c.id === chip.target.connectionId);
      const tokenText = text.slice(chip.start, chip.end);
      parts.push(<MentionChip key={`c-${chip.start}`} mention={chip.target.ref} text={tokenText} connection={connection} />);
      cursor = chip.end;
    }
    if (cursor < text.length) parts.push(<span key={`t-${cursor}`}>{text.slice(cursor)}</span>);
    return parts;
  }, [hasChips, chips, text, app.connections]);

  return (
    <div className="composer-wrap">
      <CommandMenu id={`commands-${thread.id}`} open={menu} items={items} index={index} onPick={choose} onHover={setIndex} />
      {waiting ? <TaskStrip threadId={thread.id} tasks={tasks} running={running} /> : null}
      {thread.compare ? <CompareStrip thread={thread} running={running} /> : null}
      {!running && !waiting && !thread.shipped && !thread.shipDismissed && thread.task == null && !thread.worktree && !thread.compare && !thread.automation && isLong(thread.messages) ? (
        <div className="ship-hint"><span>This conversation is long. Ship it and continue in a new one.</span>
          <button className="link" onClick={guard(() => shipThread(thread.id))}>Ship…</button>
          <button className="link" onClick={guard(() => call('ship:dismiss', thread.id))}>Dismiss</button></div>
      ) : null}
      {suggestions.length && !text && !menu ? (
        <SuggestionRow suggestions={suggestions} onPick={s => { update(s); input.current?.focus(); }} />
      ) : null}
      <div className="composer" onDragOver={e => e.preventDefault()} onDrop={e => { e.preventDefault(); attach(e.dataTransfer.files); }}>
        {artifact && <div className="composer-skills"><button className="skill-chip" onClick={removeArtifact}
          aria-label="Remove artifact reference">Artifact {artifact.slug} v{artifact.version || '?'}<X size={12} /></button></div>}
        {files.length ? <Attachments files={files} size="sm" onRemove={i => setFiles(list => list.filter((_, j) => j !== i))} /> : null}
        {(selection.length > 0 || trial) && <div className="composer-skills" role="group" aria-label="Skills for next message">
          {selection.map(skill => {
            const choice = choices?.find(item => item.skillKey === skill.key);
            return <button className="skill-chip" key={skill.key} aria-label={'Remove skill ' + skill.name}
              data-unavailable={!!(thread.planner || choices && !choice)}
              onClick={() => updateSkillDraft(thread.id, selection.filter(item => item.key !== skill.key))}>
              <Sparkles size={12} />{skill.name}
              {choice?.name && choice.name !== skill.name && <span className="muted">{choice.name}</span>}
              <X size={12} />
            </button>;
          })}
          {trial && <button className="skill-chip" aria-label={'Remove trial ' + trial.name}
            data-unavailable={!!(thread.planner || trialStatus && trialStatus !== 'available')} onClick={guard(async () => {
              await call('skills:trial-dismiss', trial.id, thread.id);
              if (skillTrialDrafts.get(thread.id) === trial) setTrialDraft(thread.id, null);
            })}><Sparkles size={12} />Try once · {trial.name}<X size={12} /></button>}
          {unavailable && <span role="status" className="skill-chip-warning">Unavailable for this conversation. Switch models or remove the skill.</span>}
        </div>}
        <div className="input-box">
          {/* The mirror repeats the typed text behind the box: it shows the rest of a completion, and ⌘F finds typed words in it. */}
          <div className={hasChips ? 'ghost-mirror has-chips' : 'ghost-mirror'} ref={mirror} aria-hidden="true">
            {mirrorNodes}
            {rest ? <span className="ghost-rest">{rest}</span> : text.endsWith('\n') ? <br /> : null}
          </div>
          <textarea
            ref={input} autoFocus={getState().ui.threadId === thread.id} rows={1} value={text}
            className={[ghost && 'ghost', hasChips && 'has-chips'].filter(Boolean).join(' ') || undefined}
            placeholder={ghost || `Message ${thread.planner ? 'the Overseer' : modelLabel.split(' · ')[0]}… (/ for commands, @ for agents and files)`}
            aria-label={`Message ${thread.planner ? 'the Overseer' : modelLabel.split(' · ')[0]}`} aria-autocomplete="list" aria-haspopup="listbox"
            aria-controls={menu ? `commands-${thread.id}` : undefined} aria-activedescendant={menu && items[index] ? optionId(`commands-${thread.id}`, index) : undefined}
            onFocus={e => setCaret(e.target.selectionStart)}
            onChange={e => { setCaret(e.target.selectionStart); update(e.target.value); follow(e.target.value, e.target.selectionStart); }}
            onSelect={e => { setAtEnd(e.target.selectionStart === e.target.value.length); setCaret(e.target.selectionStart); if (menu || e.target.value.includes('@') || e.target.value.startsWith('/')) follow(e.target.value, e.target.selectionStart); }}
            onBlur={() => { setMenu(null); setCaret(null); }}
            onPaste={e => { const files = [...e.clipboardData.files]; if (files.length) { e.preventDefault(); attach(files); } }}
            onKeyDown={onKey}
            onScroll={e => { if (mirror.current) mirror.current.scrollTop = e.currentTarget.scrollTop; }}
          />
        </div>
        {ghost || rest ? <kbd className="ghost-key" title="Press Tab to use the suggestion">Tab</kbd> : null}
        {running
          ? <button className="send stop" title="Stop" onClick={guard(() => call('run:stop', thread.id))}><Square size={11} fill="currentColor" /></button>
          : <button className="send" title="Send (Enter)" disabled={!!unavailable || (!text.trim() && !files.length)} onClick={send}><ArrowUp size={15} strokeWidth={2.4} /></button>}
      </div>
      <VoiceStatus threadId={thread.id} />
      <div className="composer-row" ref={row}>
        <AddButton thread={thread} workspace={workspace} onUpload={pick} onMention={workspace.kind === 'chats' ? null : mention} onCommand={item => {
          if (item.kind !== 'skill') command(item);
          else { addSkillToDraft(thread.id, item); input.current?.focus(); }
        }}
          onCompare={selection.length || trial || running || waiting || thread.planner || thread.task != null || (!text.trim() && !files.length) ? null : () => setComparing(true)} />
        {comparing ? <ModelPicker thread={thread} label="Compare with…" onChoose={compareWith} onDismiss={() => setComparing(false)} /> : null}
        <MicButton threadId={thread.id} />
        <Select chip options={modes} value={mode.id} disabled={running || waiting} onPick={onAccess} title={mode.detail} danger={mode.danger} label="Access mode" openKey={`${thread.id}:access`} />
        <PromptLibrary draft={text} messages={thread.messages} insert={body => {
          setMenu(null);
          update(text ? text + '\n\n' + body : body);
          requestAnimationFrame(() => {
            const el = input.current;
            if (el) { el.focus(); el.setSelectionRange(el.value.length, el.value.length); }
          });
        }} />
        <span className="grow" />
        <ModelPicker thread={thread} label={thread.planner ? `Overseer · ${modelLabel.split(' · ')[0]}` : modelLabel} disabled={running || waiting} openKey={`${thread.id}:model`} />
        {preset?.efforts?.length > 1 ? (
          <Select chip options={preset.efforts.map(e => [e, e ? cap(e) : 'Default effort'])} value={thread.effort} disabled={running || waiting} onPick={effort => setting({ effort })} title="Effort" label="Effort" align="end" openKey={`${thread.id}:effort`} />
        ) : null}
        <UsageRing thread={thread} preset={preset} />
      </div>
    </div>
  );
}

// The + menu: add files, then Orchestaff's commands and the workspace's skills and commands as lists of their own.
// The lists open in place with a Back row, so the menu never needs a second popover.
function AddButton({ thread, workspace, onUpload, onMention, onCommand, onCompare }) {
  const [anchor, setAnchor] = useState(null);
  const [page, setPage] = useState('main');
  const commands = useCommands(page !== 'main', workspace.id, thread);
  const button = useRef(null);
  const close = () => { setAnchor(null); setPage('main'); };
  const run = fn => () => { close(); fn(); };
  const list = page === 'skills' ? (commands || []).filter(c => c.kind === 'skill')
    : [...BUILTINS.map(c => ({ ...c, kind: 'builtin' })), ...(commands || []).filter(c => c.kind === 'command')];
  return <>
    <button ref={button} className="icon-btn tip" data-tip="Add files and more" aria-label="Add files and more" aria-haspopup="menu" aria-expanded={!!anchor}
      onClick={e => (anchor ? close() : setAnchor(e.currentTarget.getBoundingClientRect()))}><Plus size={16} /></button>
    {anchor ? (
      <Menu key={page} anchor={anchor} trigger={button.current} onClose={close} label={page === 'main' ? 'Add files and more' : page === 'skills' ? 'Skills' : 'Commands'}>
        {page === 'main' ? <>
          <MenuItem icon={Paperclip} hint="⌘U" onClick={run(onUpload)}>Upload files</MenuItem>
          {onMention ? <MenuItem icon={AtSign} hint="@" onClick={run(onMention)}>Add from workspace</MenuItem> : null}
          <MenuItem icon={Columns2} disabled={!onCompare} title={onCompare ? 'Send this message to two models side by side' : 'Write a message first; not during a reply or in an Overseer run'} onClick={onCompare ? run(onCompare) : undefined}>Compare with another model…</MenuItem>
          <MenuSeparator />
          <MenuItem icon={Sparkles} more onClick={() => setPage('skills')}>Skills</MenuItem>
          <MenuItem icon={SquareSlash} more hint="/" onClick={() => setPage('commands')}>Commands</MenuItem>
        </> : <>
          <MenuItem icon={ChevronLeft} onClick={() => setPage('main')}>{page === 'skills' ? 'Skills' : 'Commands'}</MenuItem>
          <MenuSeparator />
          {!commands && page === 'skills' ? <MenuItem disabled>Loading…</MenuItem> : null}
          {commands && !list.length ? <MenuItem disabled>No skills found for this workspace.</MenuItem> : null}
          {list.map(item => (
            <MenuItem key={`${item.kind}:${item.name}:${item.source || ''}`} title={item.description} onClick={run(() => onCommand(item))}>/{item.name}</MenuItem>
          ))}
        </>}
      </Menu>
    ) : null}
  </>;
}

// Measure natural chip widths before paint and on pane resize. Hidden chips remain measurable.
function SuggestionRow({ suggestions, onPick }) {
  const row = useRef(null);
  useLayoutEffect(() => {
    const el = row.current;
    const fit = () => {
      let used = 0;
      for (const chip of el.children) {
        const width = chip.getBoundingClientRect().width;
        const fits = used + width <= el.clientWidth;
        chip.style.visibility = fits ? 'visible' : 'hidden';
        chip.inert = !fits;
        chip.setAttribute('aria-hidden', String(!fits));
        used += width + 6;
      }
    };
    fit();
    const observer = new ResizeObserver(fit);
    observer.observe(el);
    // Font loading can change chip widths without changing the row width.
    for (const chip of el.children) observer.observe(chip);
    document.fonts?.ready.then(fit).catch(() => {});
    return () => observer.disconnect();
  }, [suggestions.join('\0')]);
  return <div ref={row} className="suggestions" role="group" aria-label="Suggested replies">
    {suggestions.map(s => <button key={s} className="suggestion" onClick={() => onPick(s)}>{s}</button>)}
  </div>;
}
