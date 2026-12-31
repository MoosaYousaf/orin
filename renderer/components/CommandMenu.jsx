import { useTopLayer } from './useTopLayer.js';
import { useEffect, useLayoutEffect, useRef, useState } from 'react';
import { Folder, FileText, Sparkles, SquareSlash, TerminalSquare } from 'lucide-react';
import { call, useStore } from '../store.js';
import { ProviderLogo } from './ProviderLogo.jsx';

// The / and @ menus of the composer. "/" at the start of the message lists Orchestaff's own commands, then the
// custom commands and skills found on disk (see electron/commands.js). "@" before a word lists the
// agents and models that can take a part of the work (electron/named.js), then the workspace files.
// Orchestaff's commands run in the app for every model; file commands go to the model (Claude Code runs its own).
export const BUILTINS = [
  { name: 'clear', description: 'Start a new conversation with the same model. This one stays in the sidebar.' },
  { name: 'ship', description: 'Commit and push what you choose, then continue in a new conversation with a handoff.' },
  // send: the command goes to the model as a message; the main process handles it.
  { name: 'compact', description: 'Summarize the earlier turns to free context. API, local models, and Claude Code.', hint: '[focus]', send: true },
  { name: 'model', description: 'Choose the model.' },
  { name: 'effort', description: 'Choose the effort level.' },
  { name: 'access', description: 'Choose the access mode.' },
  { name: 'rename', description: 'Rename this conversation.', hint: '[name]' },
  { name: 'attach', description: 'Attach files.' },
  { name: 'split', description: 'Open a new conversation in a split pane.' },
  { name: 'skills', description: 'Show the skills panel.' },
  { name: 'changes', description: 'Show the changes panel.' },
  { name: 'settings', description: 'Open settings.' }
];
export const builtin = text => {
  const match = text.trim().match(/^\/(\w+)(?:\s+([\s\S]*))?$/);
  const command = match && BUILTINS.find(c => c.name === match[1] && !c.send);
  return command ? { name: command.name, args: (match[2] || '').trim() } : null;
};

// The token at the caret that opens a menu: "/name" as the first word, or "@path" after a space or at the start.
export function trigger(text, caret) {
  const before = text.slice(0, caret);
  const slash = before.match(/^\/([\w.:-]*)$/);
  if (slash) return { kind: 'slash', query: slash[1], start: 0 };
  const at = before.match(/(?:^|\s)@((?:[^\s\\]|\\ )*)$/);
  if (at) return { kind: 'mention', query: at[1].replace(/\\ /g, ' '), start: caret - at[1].length - 1 };
  return null;
}

const rank = (list, q) => {
  q = q.toLowerCase();
  return list.filter(c => !q || c.name.toLowerCase().includes(q)).sort((a, b) => (b.name.toLowerCase().startsWith(q) ? 1 : 0) - (a.name.toLowerCase().startsWith(q) ? 1 : 0));
};

export function useCommands(open, workspaceId, { connectionId, model, id }) {
  const [commands, setCommands] = useState(null);
  useEffect(() => {
    setCommands(null);
    if (!open) return;
    let revision = 0;
    const load = () => {
      const current = ++revision;
      call('commands:list', workspaceId, connectionId, model, id).catch(() => []).then(items => {
        if (current === revision) setCommands(items);
      });
    };
    load();
    const unsubscribe = window.orin.on('skills-changed', load);
    return () => { revision++; unsubscribe(); };
  }, [open, workspaceId, connectionId, model, id]);
  return commands;
}

export function useMentionTargets(active, workspaceId, threadId) {
  const [targets, setTargets] = useState([]);
  const scope = useRef({ threadId, workspaceId });
  useEffect(() => {
    const switched = scope.current.threadId !== threadId || scope.current.workspaceId !== workspaceId;
    scope.current = { threadId, workspaceId };
    if (switched || !active || !workspaceId) setTargets([]);
    if (!active || !workspaceId) return;
    let live = true, timer = 0;
    const load = () => call('mentions:targets', workspaceId).then(
      list => { if (live && Array.isArray(list)) setTargets(list); },
      () => {}
    );
    load();
    const schedule = () => { clearTimeout(timer); timer = setTimeout(() => { timer = 0; if (live) load(); }, 300); };
    const offChanged = window.orin.on('changed', schedule);
    const offAutomation = window.orin.on('automation-changed', schedule);
    return () => { live = false; clearTimeout(timer); offChanged(); offAutomation(); };
  }, [active, workspaceId, threadId]);
  return targets;
}

export function useMenuItems(open, workspaceId, thread, targets = []) {
  const commands = useCommands(open?.kind === 'slash', workspaceId, thread);
  const [files, setFiles] = useState([]);
  const kind = open?.kind, query = open?.query ?? '';
  useEffect(() => {
    if (kind !== 'mention' || !workspaceId) return;
    let live = true;
    const timer = setTimeout(() => call('files:search', workspaceId, query).then(list => { if (live) setFiles(list); }, () => {}), 60);
    return () => { live = false; clearTimeout(timer); };
  }, [kind, query, workspaceId]);
  if (kind === 'slash') return [...rank(BUILTINS.map(c => ({ ...c, kind: 'builtin' })), query), ...rank(commands || [], query)].slice(0, 60);
  if (kind === 'mention') {
    const words = query.toLowerCase().split(/[\s-]+/).filter(Boolean);
    const called = targets.filter(t => words.every(w => `${t.ref} ${t.label}`.toLowerCase().includes(w)));
    // An empty search keeps room for files; a typed word shows every match.
    return [...called.slice(0, words.length ? 20 : 8).map(t => ({ ...t, kind: t.kind, name: t.ref, title: t.name })), ...files.map(p => ({ kind: p.endsWith('/') ? 'folder' : 'file', name: p }))];
  }
  return [];
}

const ICONS = { builtin: SquareSlash, command: TerminalSquare, skill: Sparkles, file: FileText, folder: Folder };
const SOURCE = { builtin: 'Orchestaff', command: 'Command', skill: 'Skill' };

// The message box keeps the focus and names the current option with aria-activedescendant.
export const optionId = (list, i) => `${list}-${i}`;
export function CommandMenu({ id, open, items, index, onPick, onHover }) {
  const list = useRef(null);
  const connections = useStore(s => s.app.connections);
  useTopLayer(list, !!open, true);
  useLayoutEffect(() => { list.current?.querySelector('[aria-selected="true"]')?.scrollIntoView({ block: 'nearest' }); }, [index]);
  if (!open) return null;
  const empty = open.kind === 'mention' ? 'No matching agents or files in this workspace.' : 'No matching commands.';
  return (
    <div popover="manual" id={id} className="popover cmd-menu" role="listbox" aria-label={open.kind === 'mention' ? 'Agents and files' : 'Commands'} ref={list} onMouseDown={e => e.preventDefault()}>
      {!items.length ? <div className="cmd-empty">{empty}</div> : null}
      {items.map((item, i) => {
        if (item.kind === 'agent' || item.kind === 'model') {
          const connection = connections.find(c => c.id === item.connectionId);
          return (
            <button key={`${item.kind}:${item.name}`} id={optionId(id, i)} tabIndex={-1} role="option" aria-selected={i === index} className={`cmd-item cmd-call ${i === index ? 'active' : ''}`}
              onMouseEnter={() => onHover(i)} onClick={() => onPick(item)}>
              <span className="cmd-icon">{connection ? <ProviderLogo connection={connection} size={14} /> : null}</span>
              <span className="cmd-call-name">{item.title}</span>
              <span className="cmd-desc">{item.label.split(' · ').slice(1).join(' · ')}{item.readOnly ? ' · Read only' : ''}</span>
              <span className="cmd-source">{item.kind === 'agent' ? 'Agent' : 'Model'}</span>
            </button>
          );
        }
        const Icon = ICONS[item.kind];
        const path = item.kind === 'file' || item.kind === 'folder';
        const slash = path ? '' : '/';
        const cut = path ? item.name.replace(/\/$/, '').lastIndexOf('/') + 1 : 0;
        return (
          <button key={`${item.kind}:${item.name}:${item.source || ''}`} id={optionId(id, i)} tabIndex={-1} role="option" aria-selected={i === index} className={`cmd-item ${i === index ? 'active' : ''}`}
            onMouseEnter={() => onHover(i)} onClick={() => onPick(item)}>
            <Icon size={14} className="cmd-icon" />
            {path
              ? <span className="cmd-name"><span className="cmd-dir">{item.name.slice(0, cut)}</span>{item.name.slice(cut)}</span>
              : <span className="cmd-name">{slash}{item.name}{item.hint ? <span className="cmd-hint"> {item.hint}</span> : null}</span>}
            {item.description ? <span className="cmd-desc">{item.description}</span> : null}
            {!path ? <span className="cmd-source">{item.kind === 'builtin' ? SOURCE.builtin : `${SOURCE[item.kind]} · ${item.source}`}</span> : null}
          </button>
        );
      })}
    </div>
  );
}
