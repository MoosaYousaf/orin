import { useEffect, useState } from 'react';
import { RefreshCw } from 'lucide-react';
import { call, guard, toast } from '../store.js';

export function CliUpdate({ cli, title }) {
  const [status, setStatus] = useState(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  useEffect(() => {
    let active = true;
    call('cli:status', cli).then(value => { if (active) setStatus(value); }, e => { if (active) setError(String(e.message || e)); });
    return () => { active = false; };
  }, [cli]);
  useEffect(() => {
    if (!status?.updating) return;
    const timer = setTimeout(() => { call('cli:status', cli).then(setStatus, toast); }, 2000);
    return () => clearTimeout(timer);
  }, [cli, status]);
  const update = guard(async () => {
    setBusy(true); setError('');
    try {
      const value = await call('cli:update', cli);
      setStatus(value);
      if (value.modelError) setError(`${title} updated, but its models could not be refreshed: ${value.modelError}`);
      else toast(`${value.version} ready. ${title} models refreshed.`);
    } catch (e) { setError(String(e.message || e).replace(/^Error invoking remote method '[^']+': (Error: )?/, '')); }
    finally { setBusy(false); }
  });
  return <div className="plan-note">
    <div className="shortcut-row">
      <span title={status?.executable || ''}>{status?.version || `${title} CLI`}{status?.managed ? ' · Managed by Orin' : ''}</span>
      <button className="btn sm" disabled={busy || status?.updating} onClick={update}><RefreshCw size={12} className={busy ? 'spinning' : ''} />{busy ? 'Updating…' : 'Update to latest'}</button>
    </div>
    {busy ? <p className="hint" role="status">Installing and checking the new CLI. macOS may take up to two minutes to verify its first launch.</p> : null}
    <p className="hint">Installs the latest official {title} CLI for Orin {cli === 'agy' ? 'from Google’s verified release' : 'using npm'}. New CLI processes use it immediately; active sessions continue. Your sign-in is shared. Models depend on your account.</p>
    {error ? <p className="hint warn" role="alert">{error}</p> : null}
  </div>;
}
