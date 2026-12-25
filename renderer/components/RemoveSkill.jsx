import { useEffect, useRef, useState } from 'react';
import { call, guard, toast, useStore } from '../store.js';

const READER_NAMES = { claude: 'Claude Code', codex: 'Codex', agy: 'Antigravity' };
const NOTE = 'You can put files back from the Trash in Finder. Orchestaff does not restore the skill\'s settings.';

const shortHome = filePath => String(filePath || '').replace(/^\/(?:Users|home)\/[^/]+(?=\/|$)/, '~');
const relWorkspace = (filePath, wsPath) => {
  if (!wsPath) return filePath;
  const prefix = wsPath.endsWith('/') ? wsPath : wsPath + '/';
  return filePath.startsWith(prefix) ? filePath.slice(prefix.length) : filePath;
};
const readerLabel = readers => {
  const list = [...new Set((readers || []).map(r => READER_NAMES[r]).filter(Boolean))];
  return list.length ? list.join(' / ') : 'CLI tools';
};

export function RemoveSkillDialog({ target, workspaceId, onClose }) {
  const ref = useRef(null);
  const workspaces = useStore(s => s.app?.workspaces || []);
  const workspace = workspaces.find(w => w.id === workspaceId);
  const [view, setView] = useState(null);
  const [error, setError] = useState('');
  const [includeAdopted, setIncludeAdopted] = useState(false);
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    ref.current?.showModal();
  }, []);

  useEffect(() => {
    if (target.kind !== 'library') return;
    let live = true;
    setView(null);
    setError('');
    setIncludeAdopted(false);
    call('skills:list', workspaceId).then(
      result => { if (live) setView(result); },
      problem => { if (live) setError(problem.message); }
    );
    return () => { live = false; };
  }, [target, workspaceId]);

  const skill = target.kind === 'library' ? view?.library.find(s => s.name === target.name) : null;
  const others = target.kind === 'library' && view ? view.found.filter(f => f.name === target.name) : [];
  const copy = target.kind === 'external' ? target.copy : null;
  const bulk = target.kind === 'bulk' ? target.skills : [];

  const title = target.kind === 'bulk'
    ? `Remove ${bulk.length} skill${bulk.length === 1 ? '' : 's'}?`
    : `Remove ${target.kind === 'library' ? target.name : copy.name}?`;

  const movedCopies = skill
    ? skill.placed.filter(p => !skill.changed.includes(p) && (includeAdopted || !skill.adopted.includes(p)))
    : [];
  const keptOriginals = skill && !includeAdopted ? skill.adopted : [];

  const canTurnOff = target.kind === 'library'
    ? !!skill?.active
    : target.kind === 'external'
      ? !!copy?.active
      : false;

  const missingLibrary = target.kind === 'library' && view && !skill;
  const loadingLibrary = target.kind === 'library' && !view && !error;

  const turnOff = guard(async () => {
    setBusy(true);
    try {
      if (target.kind === 'library' && skill) {
        await call('skills:toggle', workspaceId, skill.name, false);
        toast(`Turned off ${skill.name} here.`);
      } else if (copy) {
        await call('skills:external', workspaceId, copy.path, false);
        toast(`Turned off ${copy.name} here.`);
      }
      onClose(false);
    } finally { setBusy(false); }
  });

  const confirm = guard(async () => {
    setBusy(true);
    try {
      if (target.kind === 'library') {
        if (!skill) throw new Error('This skill is no longer in My Skills.');
        await call('skills:remove', skill.name, skill.id, includeAdopted);
        toast(`Removed ${skill.name}. Its files are in the Trash.`);
      } else if (copy) {
        await call('skills:remove-external', workspaceId, copy.path);
        toast(`Removed ${copy.name}. Its files are in the Trash.`);
      } else if (target.kind === 'bulk') {
        const failed = [];
        for (const item of bulk) {
          try { await call('skills:remove', item.name, item.id); }
          catch (problem) { failed.push(`${item.name} (${problem.message})`); }
        }
        if (failed.length) {
          throw new Error(`Removed ${bulk.length - failed.length} of ${bulk.length} skills. Could not finish removing ${failed.join(', ')}`);
        }
        toast(`Removed ${bulk.length} skill${bulk.length === 1 ? '' : 's'}. Their files are in the Trash.`);
      }
      onClose(true);
    } finally { setBusy(false); }
  });

  return (
    <dialog ref={ref} className="dialog remove-skill-dialog" aria-labelledby="remove-skill-title"
      onCancel={event => { event.preventDefault(); if (!busy) onClose(false); }}>
      <header className="dialog-title" id="remove-skill-title">{title}</header>
      {error && <p className="hint warn" role="alert">{error}</p>}
      {loadingLibrary && <p className="muted">Loading skill details…</p>}
      {missingLibrary && <p className="muted">This skill is no longer in My Skills.</p>}

      {target.kind === 'library' && skill && <>
        <p>Orchestaff stops using it in every workspace and moves its files to the Trash.</p>
        {skill.adopted.length > 0 && (
          <label className="remove-skill-check">
            <input type="checkbox" checked={includeAdopted} onChange={e => setIncludeAdopted(e.target.checked)} />
            Also move the original copies to the Trash
          </label>
        )}
        <details className="remove-skill-details">
          <summary>What changes</summary>
          <div><strong>Moves to the Trash:</strong></div>
          <ul>
            <li>{shortHome(skill.path)}</li>
            {movedCopies.map(p => <li key={p}>{shortHome(p)}</li>)}
          </ul>
          {(skill.changed.length > 0 || keptOriginals.length > 0 || others.length > 0) && <>
            <div><strong>Stays:</strong></div>
            <ul>
              {skill.changed.map(p => <li key={`chg:${p}`}>{shortHome(p)} (edited copy)</li>)}
              {keptOriginals.map(p => <li key={`orig:${p}`}>{shortHome(p)} (original copy)</li>)}
              {others.map(f => <li key={`other:${f.path}`}>{shortHome(f.path)} (other copy with this name)</li>)}
            </ul>
          </>}
        </details>
      </>}

      {copy && copy.kind === 'personal' && <>
        <p>Moves {shortHome(copy.path)} to the Trash. {readerLabel(copy.readers)} stop loading it in every project.</p>
        <details className="remove-skill-details">
          <summary>What changes</summary>
          <div>{shortHome(copy.path)}</div>
        </details>
      </>}

      {copy && copy.kind === 'repository' && <>
        <p>Moves {relWorkspace(copy.path, workspace?.path)} to the Trash. The folder is part of this workspace, so git shows it as deleted.</p>
        <details className="remove-skill-details">
          <summary>What changes</summary>
          <div>{shortHome(copy.path)}</div>
        </details>
      </>}

      {target.kind === 'bulk' && <>
        <p>Orchestaff stops using {bulk.map(s => s.name).join(', ')} in every workspace and moves their files to the Trash.</p>
        <details className="remove-skill-details">
          <summary>What changes</summary>
          <ul>
            {bulk.map(s => <li key={s.id}>{s.name}</li>)}
          </ul>
        </details>
      </>}

      <p className="muted">{NOTE}</p>
      <footer className="dialog-actions">
        <button className="btn" disabled={busy} onClick={() => onClose(false)}>Cancel</button>
        {canTurnOff && <button className="btn" disabled={busy} onClick={turnOff}>Turn off here instead</button>}
        <button className="btn danger" disabled={busy || loadingLibrary || missingLibrary || !!error} onClick={confirm}>Remove</button>
      </footer>
    </dialog>
  );
}
