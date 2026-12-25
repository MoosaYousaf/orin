import { useEffect, useState } from 'react';
import { call, errorText, guard, toast, useStore } from '../store.js';
import { ProviderLogo, guessLogo, logoChoices } from './ProviderLogo.jsx';
import { Select } from './Select.jsx';

const PROTOCOLS = [
  { id: 'acp', label: 'Agent Client Protocol (ACP)', detail: 'Tools, approvals, models, and sessions. Most agent CLIs have it.' },
  { id: 'text', label: 'Plain text', detail: 'Orchestaff writes the conversation to the command and shows what it prints.' }
];
const quote = arg => (/[\s"']/.test(arg) ? (arg.includes('"') ? `'${arg}'` : `"${arg}"`) : arg);

// Adds a CLI to the model menu: a known one with one click, or any other command. initial: a custom CLI to change.
export function CliForm({ initial, onDone }) {
  const added = useStore(s => s.app.clis);
  const [known, setKnown] = useState([]);
  const [agent, setAgent] = useState(null); // a known CLI, or 'other'
  const [form, setForm] = useState(() => (initial ? { ...initial, args: initial.args.map(quote).join(' ') } : { name: '', command: '', args: '', protocol: 'acp', logo: null }));
  const [busy, setBusy] = useState(false);
  useEffect(() => { if (!initial) call('cli:known').then(setKnown, toast); }, [initial]);
  const field = key => e => setForm({ ...form, [key]: e.target.value });
  const other = !!initial || agent === 'other';
  // The logo follows the name until the user picks one.
  const logo = form.logo ?? guessLogo(`${form.name} ${form.command}`);
  const free = known.filter(k => !added.some(c => c.agent === k.id)).sort((a, b) => b.installed - a.installed);
  const chosen = known.find(k => k.id === agent);
  const save = guard(async () => {
    setBusy(true);
    try {
      const id = await call('cli:save', other ? { ...form, logo, id: initial?.id } : { agent });
      const name = other ? form.name.trim() : chosen.name;
      onDone();
      if (chosen && !chosen.installed) { toast(`${name} is in the model menu. Install its CLI, sign in from Terminal, then rescan.`); return; }
      try { await call('models:refresh', id); toast(`${name} is in the model menu.`); }
      catch (error) { toast(`${name} is in the model menu, but its model list did not load: ${errorText(error)}`); }
    } finally { setBusy(false); }
  });
  return (
    <div className="form cli-form" role="group" aria-label={initial ? `Change ${initial.name}` : 'Add a CLI'}>
      {!initial ? <div className="preset-grid">
        {free.map(k => (
          <button key={k.id} aria-pressed={agent === k.id} className={`preset cli-choice ${agent === k.id ? 'selected' : ''}`} onClick={() => setAgent(k.id)}>
            <ProviderLogo connection={{ added: true, logo: k.logo, name: k.name }} size={18} />
            <span><strong>{k.name}</strong><span>{k.installed ? 'Installed' : k.company}</span></span>
          </button>
        ))}
        <button aria-pressed={other} className={`preset cli-choice ${other ? 'selected' : ''}`} onClick={() => setAgent('other')}>
          <span><strong>Other CLI</strong><span>Any command</span></span>
        </button>
      </div> : null}
      {other ? <>
        <label className="field"><span>Name</span><input value={form.name} onChange={field('name')} placeholder="My CLI" /></label>
        <label className="field"><span>Command or full path</span><input value={form.command} onChange={field('command')} placeholder="mycli" spellCheck={false} autoComplete="off" /></label>
        <label className="field"><span>Arguments</span><input value={form.args} onChange={field('args')} placeholder={form.protocol === 'acp' ? 'acp' : '--print'} spellCheck={false} autoComplete="off" /></label>
        <label className="field"><span>How Orchestaff talks to it</span><Select label="Protocol" value={form.protocol} onPick={protocol => setForm({ ...form, protocol })} options={PROTOCOLS} /></label>
        <label className="field"><span>Logo</span><Select label="Logo" value={logo} onPick={next => setForm({ ...form, logo: next })} options={logoChoices} /></label>
        <p className="hint">Orchestaff runs this command on your Mac with your account. Add only a CLI that you trust. Prompts go through standard input.</p>
      </> : null}
      {chosen && !chosen.installed ? <p className="hint">Orchestaff did not find <code>{chosen.command}</code> on this Mac. You can add it now and install it later.</p> : null}
      <div className="form-actions"><button className="btn" onClick={onDone}>Cancel</button><button className="btn primary" disabled={busy || (other ? !form.name.trim() || !form.command.trim() : !chosen)} onClick={save}>{initial ? 'Save' : 'Add to the model menu'}</button></div>
    </div>
  );
}
