import { AdvancedSkills } from './Skills.jsx';
import { Component, useEffect, useRef, useState } from 'react';
import { useModal } from '../focus.js';
import { settingsPages } from '../extensions/index.js';
import { X, Plus, RefreshCw, Trash2, ExternalLink, Plug, Cpu, SlidersHorizontal, Pencil, Terminal, LogIn, LogOut, BookOpen, ChartColumn } from 'lucide-react';
import { useStore, setUi, call, guard, toast, askConfirm, errorText } from '../store.js';
import { routeIcon } from './ModelPicker.jsx';
import { UsagePane } from './Usage.jsx';
import { LocalModels } from './LocalModels.jsx';
import { CliUpdate } from './CliUpdate.jsx';
import { CliForm } from './CliForm.jsx';
import { ProviderLogo, companyOf } from './ProviderLogo.jsx';
import { routeLabel } from '../labels.js';
import { agoText, level, refreshLimits, resetsText, useLimits, windowText } from '../limits.js';
import { Select } from './Select.jsx';

const sections = [
  { id: 'subscriptions', label: 'Subscriptions', icon: Terminal },
  { id: 'models', label: 'Models', icon: Cpu },
  { id: 'usage', label: 'Usage', icon: ChartColumn },
  { id: 'connectors', label: 'Connectors', icon: Plug },
  { id: 'skills', label: 'Skills', icon: BookOpen },
  { id: 'general', label: 'General', icon: SlidersHorizontal }
];
const ADDABLE = ['anthropic', 'openai', 'google', 'openrouter', 'deepseek', 'mistral', 'groq', 'xai', 'github-models', 'ollama', 'lmstudio', 'custom'];

function Status({ ok, children }) { return <span className={`status ${ok ? 'ok' : 'off'}`}><i />{children}</span>; }

function ConnectionForm({ initial, onDone }) {
  const presets = useStore(s => s.app.presets);
  const [form, setForm] = useState(initial || { preset: 'anthropic', name: '', baseURL: '', apiKey: '' });
  const preset = presets[form.preset];
  const field = key => e => setForm({ ...form, [key]: e.target.value });
  const save = guard(async () => {
    const id = await call('connection:save', { ...form, name: form.name || preset.name });
    try { const models = await call('models:refresh', id); toast(`${form.name || preset.name}: ${models.length} models available.`); }
    catch (error) { toast(`Saved, but the model list did not load: ${errorText(error)}`); }
    onDone();
  });
  return (
    <div className="form">
      {!initial ? (
        <div className="preset-grid">
          {ADDABLE.map(id => (
            <button key={id} aria-pressed={form.preset === id} className={`preset ${form.preset === id ? 'selected' : ''}`} onClick={() => setForm({ ...form, preset: id, baseURL: presets[id].baseURL })}>
              <strong>{presets[id].name}</strong><span>{routeLabel[presets[id].route]}</span>
            </button>
          ))}
        </div>
      ) : null}
      <label className="field"><span>Name</span><input value={form.name} onChange={field('name')} placeholder={preset.name} /></label>
      {preset.kind === 'openai' ? <label className="field"><span>Base URL</span><input value={form.baseURL || ''} onChange={field('baseURL')} placeholder="https://…/v1" /></label> : null}
      {preset.needsKey || form.preset === 'custom' ? (
        <label className="field">
          <span>API key {initial?.hasKey ? '(saved, enter a new one to replace it)' : ''} {preset.keyUrl ? <button className="link" onClick={() => call('open:external', preset.keyUrl)}>Get a key <ExternalLink size={11} /></button> : null}</span>
          <input type="password" value={form.apiKey || ''} onChange={field('apiKey')} placeholder={initial?.hasKey ? '••••••••' : 'Paste your key'} autoComplete="off" />
        </label>
      ) : null}
      {preset.route === 'key' ? (
        <label className="field">
          <span>Monthly spend limit in USD (optional)</span>
          <input type="number" min="0" step="1" value={form.monthlyLimit ?? ''} onChange={field('monthlyLimit')} placeholder="No limit" />
        </label>
      ) : null}
      {preset.route === 'key' ? <p className="hint">Orchestaff estimates cost from token counts and public prices, and stops new replies at the limit. A reply in progress can go over. Your provider's bill is the real figure.</p> : null}
      {preset.route === 'local' ? <p className="hint">Start {preset.name} first. Orchestaff lists the models it has downloaded.</p> : null}
      <p className="hint">Keys are encrypted with your macOS Keychain and stay on this Mac.</p>
      <div className="form-actions"><button className="btn" onClick={onDone}>Cancel</button><button className="btn primary" onClick={save}>Save and test</button></div>
    </div>
  );
}

function ModelsPane() {
  const connections = useStore(s => s.app.connections);
  const hiddenFamilies = useStore(s => s.app.preferences?.hiddenFamilies) || [];
  const presets = useStore(s => s.app.presets);
  const [editing, setEditing] = useState(null); // 'new' | connection
  const clis = connections.filter(c => c.kind === 'cli');
  // The built-in "On this Mac" connection has its own section below.
  const apis = connections.filter(c => c.kind !== 'cli' && c.preset !== 'orin-local');
  const removed = connections.filter(c => hiddenFamilies.includes(c.id));
  return (
    <>
      <h2>Models</h2>
      <p className="lede">Use subscriptions through their official CLIs, add API keys, or point Orchestaff at a local model server.</p>
      <p className="hint">Subscriptions through official CLIs ({clis.filter(c => c.ready).length} of {clis.length} ready) have their own page: <button className="link" onClick={() => setUi({ settings: 'subscriptions' })}>Subscriptions</button>.</p>
      {removed.length ? <>
        <h3>Removed from the model menu</h3>
        <ul className="rows removed-families">
          {removed.map(c => <li key={c.id} className="row">
            <div className="row-main"><strong>{c.name}</strong><span>{routeLabel[c.route]}</span></div>
            <button className="btn" onClick={guard(() => call('models:hide-family', c.id, false))}>Restore</button>
          </li>)}
        </ul>
      </> : null}
      <h3>API keys and local models</h3>
      {editing ? <ConnectionForm initial={editing === 'new' ? null : editing} onDone={() => setEditing(null)} /> : null}
      <ul className="rows">
        {apis.map(c => {
          const Icon = routeIcon[c.route];
          return (
            <li key={c.id} className="row">
              <Icon size={15} />
              <div className="row-main"><strong>{c.name}</strong><span>{c.detail}{c.route === 'key' && (c.spent > 0 || c.monthlyLimit) ? ` · This month: about $${(c.spent || 0).toFixed(2)}${c.monthlyLimit ? ` of $${Number(c.monthlyLimit).toFixed(2)}` : ''}` : ''}</span></div>
              <Status ok={c.ready && !c.capped}>{c.capped ? 'Limit reached' : c.ready ? routeLabel[c.route] : 'Needs key'}</Status>
              <button className="icon-btn sm" title="Reload models" aria-label={`Reload ${c.name} models`} onClick={guard(async () => { const m = await call('models:refresh', c.id); toast(`${c.name}: ${m.length} models.`); })}><RefreshCw size={13} /></button>
              <button className="icon-btn sm" title="Edit" aria-label={`Edit ${c.name}`} onClick={() => setEditing({ ...c, apiKey: '' })}><Pencil size={13} /></button>
              <button className="icon-btn sm" title="Remove" aria-label={`Remove ${c.name}`} onClick={guard(async () => { if (await askConfirm({ title: `Remove ${c.name}?`, message: 'Its saved API key is deleted too.', confirmLabel: 'Remove', danger: true })) await call('connection:remove', c.id); })}><Trash2 size={13} /></button>
            </li>
          );
        })}
      </ul>
      {!editing ? <button className="btn" onClick={() => setEditing('new')}><Plus size={14} /> Add a provider</button> : null}
      <LocalModels />
    </>
  );
}

const RESET_OUTCOME = {
  reset: 'The Codex limits are reset.',
  nothingToReset: 'Codex kept the reset, because too little of your plan is used.',
  noCredit: 'Codex found no banked reset.',
  alreadyRedeemed: 'That reset was already used.'
};
// Codex lets its CLI use a banked reset. Claude offers its resets only on its own usage page.
const CLAUDE_USAGE_URL = 'https://claude.ai/settings/usage';
function PlanResets({ connection, cli, resets }) {
  const [busy, setBusy] = useState(false);
  if (cli === 'claude') return <span className="plan-note">Claude offers limit resets only on its own page. <button className="link" onClick={() => call('open:external', CLAUDE_USAGE_URL).catch(toast)}>Open Claude usage <ExternalLink size={11} /></button></span>;
  if (!resets) return null;
  const use = guard(async () => {
    if (!await askConfirm({ title: 'Use a banked Codex reset?', message: `You have ${resetsText(resets)}. Codex restores the limits that the reset covers. You cannot undo this.`, confirmLabel: 'Use reset' })) return;
    setBusy(true);
    try { const outcome = await call('limits:reset', connection.id); toast(RESET_OUTCOME[outcome] || 'Codex gave an unknown answer. Check your usage.'); }
    finally { setBusy(false); }
  });
  return <div className="plan-resets"><span className="plan-note">{resetsText(resets)}</span><button className="btn sm" disabled={busy} onClick={use}>{busy ? 'Resetting…' : 'Use reset'}</button></div>;
}
// Subscription CLIs, grouped by state: ready (with the plan and its usage windows) and not installed.
function PlanUsage({ connection, cli }) {
  const reading = useLimits(connection.id, cli);
  if (!reading) return <span className="plan-note">Reading plan usage…</span>;
  return (
    <div className="plan-windows">
      {reading.plan ? <span className="plan-name">{reading.plan}</span> : null}
      {reading.windows.map(w => (
        <div key={w.id} className={`plan-window ${level(w.used)}`}>
          <span className="plan-label">{w.label}</span>
          <span className="plan-bar" role="img" aria-label={w.used == null ? 'No reading since the reset' : `${w.used}% used`}><i style={{ width: `${w.used || 0}%` }} /></span>
          <span className="plan-left">{windowText(w)}</span>
        </div>
      ))}
      {reading.windows.length ? <span className="plan-note">{reading.old ? 'Last reading' : 'Updated'} {agoText(reading.at)}</span> : null}
      {reading.note ? <span className="plan-note">{reading.note}</span> : null}
      <PlanResets connection={connection} cli={cli} resets={reading.resets} />
    </div>
  );
}
// signedIn comes from the CLI's own status command. It is null when the CLI does not say.
function SubscriptionCard({ connection, preset, saved, onEdit }) {
  const [account, setAccount] = useState(null);
  const [changing, setChanging] = useState(false);
  const load = () => call('cli:account', connection.id).then(setAccount, toast);
  useEffect(() => { if (connection.ready) load(); }, [connection.id, connection.ready]);
  const change = (channel, done) => guard(async () => {
    setChanging(true);
    try { await call(channel, connection.id); toast(`${connection.name}: ${done}.`); }
    finally { setChanging(false); await load(); refreshLimits(connection.id, preset.cli, 0); }
  });
  const signOut = guard(async () => {
    if (await askConfirm({ title: `Sign out of ${connection.name}?`, message: 'Terminal and other apps use the same sign-in, so they are signed out too. Conversations with this CLI stop working until you sign in again.', confirmLabel: 'Sign out', danger: true })) await change('cli:sign-out', 'signed out')();
  });
  const state = !connection.ready ? 'Not found' : !account ? 'Checking…' : account.signedIn ? 'Signed in' : account.signedIn === false ? 'Signed out' : 'Installed';
  return (
    <li className="sub-card">
      <div className="sub-head">
        <ProviderLogo connection={connection} size={16} />
        <div className="row-main"><strong>{connection.name}</strong><span>{[companyOf(connection) || (saved ? preset.agent.command : ''), preset.note || (connection.ready ? 'Uses your CLI sign-in, with its tools and file access.' : '')].filter(Boolean).join(' · ')}</span></div>
        <Status ok={!!account && account.signedIn !== false}>{state}</Status>
        {account?.signedIn && account.canSignOut ? <button className="btn sm" disabled={changing} onClick={signOut}><LogOut size={13} /> Sign out</button> : null}
        {account && !account.signedIn && account.canSignIn ? <button className="btn sm" disabled={changing} onClick={change('cli:sign-in', 'signed in')}><LogIn size={13} /> {changing ? 'Finish in your browser…' : 'Sign in'}</button> : null}
        {saved && !saved.agent ? <button className="icon-btn sm" title="Edit" aria-label={`Edit ${connection.name}`} onClick={onEdit}><Pencil size={13} /></button> : null}
        {saved ? <button className="icon-btn sm" title="Remove" aria-label={`Remove ${connection.name}`} onClick={guard(async () => { if (await askConfirm({ title: `Remove ${connection.name}?`, message: 'It leaves the model menu. The CLI itself and its sign-in stay on this Mac.', confirmLabel: 'Remove', danger: true })) await call('cli:remove', connection.id); })}><Trash2 size={13} /></button> : null}
      </div>
      {account?.signedIn === false && !account.canSignIn ? <span className="plan-note">Run <code>{preset.cli} login</code> in Terminal to sign in.</span> : null}
      {connection.ready ? (saved ? (preset.agent.login ? <span className="plan-note">To sign in, run <code>{preset.agent.login}</code> in Terminal.</span> : null) : <PlanUsage connection={connection} cli={preset.cli} />) : <span className="plan-note">Install the CLI and sign in from Terminal, then rescan.</span>}
      {['codex', 'claude', 'agy'].includes(preset.cli) ? <CliUpdate cli={preset.cli} title={connection.name} /> : null}
    </li>
  );
}
function SubscriptionsPane() {
  const connections = useStore(s => s.app.connections);
  const presets = useStore(s => s.app.presets);
  const saved = useStore(s => s.app.clis);
  const addCli = useStore(s => s.ui.addCli);
  const [editing, setEditing] = useState(addCli ? 'new' : null); // 'new' | a saved CLI
  useEffect(() => { if (addCli) setUi({ addCli: false }); }, [addCli]);
  const clis = connections.filter(c => c.kind === 'cli');
  const groups = [['Ready', clis.filter(c => c.ready)], ['Not installed', clis.filter(c => !c.ready)]];
  return (
    <>
      <h2>Subscriptions</h2>
      <p className="lede">Plans you already pay for, used through their official CLIs. Orchestaff reads plan usage for free; it never uses a paid request to check. <button className="icon-btn sm" title="Look for installed CLIs again" onClick={guard(() => call('clis:rescan'))}><RefreshCw size={12} /></button></p>
      {editing ? <CliForm key={editing.id || 'new'} initial={editing === 'new' ? null : editing} onDone={() => setEditing(null)} /> : <button className="btn" onClick={() => setEditing('new')}><Plus size={14} /> Add a CLI</button>}
      {groups.map(([title, list]) => list.length ? (
        <section key={title}>
          <h3>{title}</h3>
          <ul className="rows sub-list">{list.map(c => <SubscriptionCard key={c.id} connection={c} preset={presets[c.preset]} saved={saved.find(s => s.id === c.id)} onEdit={() => setEditing(saved.find(s => s.id === c.id))} />)}</ul>
        </section>
      ) : null)}
    </>
  );
}

const CONNECTOR_PRESETS = [
  { label: 'OpenMarket', note: 'Sign in to connect your charts.', value: { name: 'OpenMarket', transport: 'http', url: 'https://mcp.openmarket.xyz/', oauth: true } },
  { label: 'Notion', note: 'Sign in with your Notion account.', value: { name: 'Notion', transport: 'http', url: 'https://mcp.notion.com/mcp', oauth: true } },
  { label: 'GitHub', note: 'Needs a personal access token.', value: { name: 'GitHub', transport: 'http', url: 'https://api.githubcopilot.com/mcp/', headers: [['Authorization', 'Bearer ']] } },
  { label: 'Files', note: 'Read and write one folder on this Mac.', value: { name: 'Files', transport: 'stdio', command: 'npx', args: '-y @modelcontextprotocol/server-filesystem ~/Documents' } },
  { label: 'Local command', note: 'Any stdio MCP server.', value: { name: '', transport: 'stdio', command: '', args: '' } },
  { label: 'Remote URL', note: 'Any Streamable HTTP MCP server.', value: { name: '', transport: 'http', url: '', oauth: false } }
];

function Pairs({ label, pairs, onChange, savedKeys }) {
  return (
    <div className="field" role="group" aria-label={label}>
      <span>{label}</span>
      {pairs.map(([k, v], i) => (
        <div key={i} className="pair">
          <input value={k} aria-label={`Name ${i + 1}`} placeholder="NAME" onChange={e => onChange(pairs.map((p, j) => (j === i ? [e.target.value, p[1]] : p)))} />
          <input type="password" value={v} aria-label={`Value of ${k || `name ${i + 1}`}`} placeholder={savedKeys.includes(k) ? '•••• saved' : 'value'} onChange={e => onChange(pairs.map((p, j) => (j === i ? [p[0], e.target.value] : p)))} />
          <button className="icon-btn sm" aria-label={`Remove ${k || `name ${i + 1}`}`} onClick={() => onChange(pairs.filter((_, j) => j !== i))}><X size={12} /></button>
        </div>
      ))}
      <button className="link" aria-label={`Add to ${label}`} onClick={() => onChange([...pairs, ['', '']])}><Plus size={11} /> Add</button>
    </div>
  );
}

function ConnectorForm({ initial, onDone }) {
  const [form, setForm] = useState(() => initial
    ? { ...initial, args: (initial.args || []).join(' '), env: initial.envKeys.map(k => [k, '']), headers: initial.headerKeys.map(k => [k, '']) }
    : { ...CONNECTOR_PRESETS[0].value, env: [], headers: [] });
  const chosen = value => form.name === value.name && form.transport === value.transport && form.url === value.url;
  const field = key => e => setForm({ ...form, [key]: e.target.type === 'checkbox' ? e.target.checked : e.target.value });
  const save = guard(async () => {
    const id = await call('mcp:save', { ...form, args: (form.args || '').split(/\s+/).filter(Boolean), env: Object.fromEntries(form.env), headers: Object.fromEntries(form.headers) });
    onDone();
    if (form.oauth) toast(`${form.name} saved. Click Connect to approve access in your browser.`);
    else await call('mcp:connect', id).catch(toast);
  });
  return (
    <div className="form">
      {!initial ? (
        <div className="preset-grid">
          {CONNECTOR_PRESETS.map(p => (
            <button key={p.label} aria-pressed={chosen(p.value)} className={`preset ${chosen(p.value) ? 'selected' : ''}`} onClick={() => setForm({ env: [], headers: [], ...p.value })}>
              <strong>{p.label}</strong><span>{p.note}</span>
            </button>
          ))}
        </div>
      ) : null}
      <label className="field"><span>Name</span><input value={form.name} onChange={field('name')} /></label>
      {form.transport === 'stdio' ? (
        <>
          <label className="field"><span>Command</span><input value={form.command} onChange={field('command')} placeholder="npx" /></label>
          <label className="field"><span>Arguments</span><input value={form.args} onChange={field('args')} placeholder="-y @scope/server" /></label>
          <Pairs label="Environment variables" pairs={form.env} savedKeys={initial?.envKeys || []} onChange={env => setForm({ ...form, env })} />
        </>
      ) : (
        <>
          <label className="field"><span>Server URL</span><input value={form.url} onChange={field('url')} placeholder="https://…/mcp" /></label>
          <label className="check"><input type="checkbox" checked={!!form.oauth} onChange={field('oauth')} /> Sign in with OAuth</label>
          {!form.oauth ? <Pairs label="Headers" pairs={form.headers} savedKeys={initial?.headerKeys || []} onChange={headers => setForm({ ...form, headers })} /> : null}
        </>
      )}
      <p className="hint">Secrets are encrypted with your macOS Keychain.</p>
      <div className="form-actions"><button className="btn" onClick={onDone}>Cancel</button><button className="btn primary" onClick={save}>Save</button></div>
    </div>
  );
}

const stateText = { connected: 'Connected', connecting: 'Connecting…', authorizing: 'Finish in your browser…', 'needs-auth': 'Not connected', error: 'Error', disconnected: 'Not connected' };

function ConnectorsPane() {
  const servers = useStore(s => s.app.mcpServers);
  const status = useStore(s => s.app.mcpStatus);
  const [editing, setEditing] = useState(null);
  return (
    <>
      <h2>Connectors</h2>
      <p className="lede">MCP servers give models tools and data, such as Notion pages, GitHub, or local files. API and local models ask before each tool call. Claude Code also gets connectors that do not use OAuth.</p>
      {editing ? <ConnectorForm initial={editing === 'new' ? null : editing} onDone={() => setEditing(null)} /> : null}
      <ul className="rows">
        {servers.map(s => {
          const st = status[s.id] || {};
          const connected = s.enabled && st.state === 'connected';
          const busy = st.state === 'connecting' || st.state === 'authorizing';
          const detail = st.error || (connected ? `${st.toolCount} ${st.toolCount === 1 ? 'tool' : 'tools'}` : s.transport === 'stdio' ? `${s.command} ${(s.args || []).join(' ')}` : s.url);
          return (
            <li key={s.id} className="row">
              <Plug size={15} />
              <div className="row-main"><strong>{s.name}</strong><span title={detail}>{detail}</span></div>
              <Status ok={connected}>{s.enabled ? stateText[st.state] || 'Not connected' : 'Off'}</Status>
              {connected ? (
                <>
                  <button className="btn sm" onClick={guard(() => call('mcp:connect', s.id))}>Reconnect</button>
                  <button className="btn sm" onClick={guard(() => call('mcp:disconnect', s.id))} title={s.oauth ? 'Turn off and delete the saved sign-in' : 'Turn off'}>Disconnect</button>
                </>
              ) : (
                <button className="btn sm primary" disabled={busy} onClick={guard(() => call('mcp:connect', s.id))} title={s.oauth ? 'Opens the provider’s page in your browser to approve access' : 'Start the connector and load its tools'}>Connect</button>
              )}
              <button className="icon-btn sm" title="Edit" aria-label={`Edit ${s.name}`} onClick={() => setEditing(s)}><Pencil size={13} /></button>
              <button className="icon-btn sm" title="Remove" aria-label={`Remove ${s.name}`} onClick={guard(async () => { if (await askConfirm({ title: `Remove ${s.name}?`, message: 'Its saved settings and sign-in are deleted.', confirmLabel: 'Remove', danger: true })) await call('mcp:remove', s.id); })}><Trash2 size={13} /></button>
            </li>
          );
        })}
      </ul>
      {!servers.length && !editing ? <p className="muted">No connectors yet.</p> : null}
      {!editing ? <button className="btn" onClick={() => setEditing('new')}><Plus size={14} /> Add a connector</button> : null}
    </>
  );
}

// Accelerator text from a key press: modifiers first, then the key, in Electron's format.
function accelerator(e) {
  if (['Meta', 'Control', 'Alt', 'Shift'].includes(e.key)) return null;
  const mods = [e.metaKey && 'Command', e.ctrlKey && 'Control', e.altKey && 'Alt', e.shiftKey && 'Shift'].filter(Boolean);
  const key = e.code === 'Space' ? 'Space' : /^Key[A-Z]$/.test(e.code) ? e.code.slice(3) : /^Digit\d$/.test(e.code) ? e.code.slice(5) : /^F\d+$/.test(e.key) ? e.key : null;
  return mods.length && key ? [...mods, key].join('+') : null;
}
const shortcutLabel = a => a.replace(/Command\+?/g, '⌘').replace(/Control\+?/g, '⌃').replace(/Alt\+?/g, '⌥').replace(/Shift\+?/g, '⇧').replace('Space', ' Space');

function DesktopSection() {
  const desk = useStore(s => s.app.desktop);
  const prefs = useStore(s => s.app.preferences);
  const [recording, setRecording] = useState(false);
  const [checking, setChecking] = useState(false);
  const setPref = patch => guard(() => call('prefs:set', patch))();
  const check = async () => { setChecking(true); try { await call('update:check'); } catch (error) { toast(error); } finally { setChecking(false); } };
  const u = desk.update;
  return (
    <>
      <h3>Desktop</h3>
      <label className="check"><input type="checkbox" checked={desk.notify} onChange={e => setPref({ notify: e.target.checked })} /> Notify me when a reply finishes or needs approval while Orchestaff is in the background</label>
      <label className="check"><input type="checkbox" checked={!!desk.quietHours?.enabled} onChange={e => setPref({ quietHours: { ...desk.quietHours, enabled: e.target.checked } })} /> Quiet hours for notifications</label>
      {desk.quietHours?.enabled ? (
        <div className="shortcut-row">
          <span>Silence notices, sound, and Dock bounce</span>
          <label>From <input type="time" aria-label="Quiet hours start" value={desk.quietHours.start} onChange={e => e.target.value && setPref({ quietHours: { ...desk.quietHours, start: e.target.value } })} /></label>
          <label>to <input type="time" aria-label="Quiet hours end" value={desk.quietHours.end} onChange={e => e.target.value && setPref({ quietHours: { ...desk.quietHours, end: e.target.value } })} /></label>
        </div>
      ) : null}
      <label className="check"><input type="checkbox" disabled={!desk.packaged} checked={desk.openAtLogin} onChange={e => setPref({ openAtLogin: e.target.checked })} /> Open Orchestaff at login</label>
      <label className="check"><input type="checkbox" checked={desk.keepAwake} onChange={e => setPref({ keepAwake: e.target.checked })} /> Keep this Mac awake while a routine is on or runs</label>
      {desk.keepAwake ? <p className="hint">Keep the Mac connected to power and its lid open. A closed lid still puts it to sleep.</p> : null}
      {!desk.packaged ? <p className="hint">Open at login works in the installed app. Run <code>npm run install:mac</code> to install Orchestaff in Applications.</p> : null}
      <div className="shortcut-row">
        <span>Show Orchestaff from any app</span>
        <button className={`btn sm shortcut ${recording ? 'on' : ''}`} onClick={() => setRecording(true)} onBlur={() => setRecording(false)}
          aria-label={`Shortcut that shows Orchestaff: ${recording ? 'press keys' : desk.shortcut || 'off'}`}
          onKeyDown={e => { if (!recording) return; if (e.key === 'Tab') return setRecording(false); e.preventDefault(); if (e.key === 'Escape') return setRecording(false); const a = accelerator(e); if (a) { setRecording(false); setPref({ shortcut: a }); } }}>
          {recording ? 'Press keys…' : desk.shortcut ? shortcutLabel(desk.shortcut) : 'Off'}
        </button>
        {desk.shortcut ? <button className="btn sm" onClick={() => setPref({ shortcut: '' })}>Turn off</button> : <button className="btn sm" onClick={() => setPref({ shortcut: 'Alt+Space' })}>Use ⌥ Space</button>}
      </div>
      {desk.shortcutError ? <p className="hint warn">{desk.shortcutError}</p> : null}
      <h3>Updates</h3>
      <div className="shortcut-row">
        <span>Orchestaff {desk.version}{u?.newer ? <> · <strong>{u.latest}</strong> is available</> : u?.latest ? ' · up to date' : ''}</span>
        {u?.newer ? <button className="btn sm" onClick={guard(() => call('update:open'))}>Get {u.latest}</button> : null}
        <button className="btn sm" disabled={checking} onClick={check}>{checking ? 'Checking…' : 'Check now'}</button>
      </div>
      <p className="hint">{u?.error ? `${u.error} ` : ''}{prefs.autoConnect !== false ? 'Orchestaff checks GitHub Releases when it starts and once a day.' : 'Automatic checks are off (see Privacy).'} It does not install updates itself, because unsigned apps cannot update in place. From source, run <code>git pull</code> and <code>npm run install:mac</code>.</p>
    </>
  );
}

// Languages that Apple speech recognition supports on this Mac without a network. The user picks one.
const LANGUAGES = [['en', 'English'], ['es', 'Spanish'], ['fr', 'French'], ['de', 'German'], ['it', 'Italian'], ['pt', 'Portuguese'], ['nl', 'Dutch'],
  ['ar', 'Arabic'], ['hi', 'Hindi'], ['tr', 'Turkish'], ['ru', 'Russian'], ['uk', 'Ukrainian'], ['pl', 'Polish'], ['zh', 'Chinese'], ['ja', 'Japanese'],
  ['ko', 'Korean'], ['vi', 'Vietnamese'], ['id', 'Indonesian'], ['sv', 'Swedish']];

function VoiceSection() {
  const voice = useStore(s => s.app.voice);
  const setVoice = patch => guard(() => call('prefs:set', { voice: patch }))();
  return (
    <>
      <h3>Voice input</h3>
      <p className="hint">Click the microphone to start and click again to stop, or hold it to talk and release to stop. <kbd>Fn</kbd> works the same way, and Esc cancels. The words show in the message box while you speak. Apple speech recognition runs on this Mac; audio is not sent anywhere. The first use asks for the Speech Recognition permission.</p>
      {!voice.available ? <p className="hint warn">The speech helper is missing from this copy of Orchestaff. Install the Xcode Command Line Tools (xcode-select --install), then run npm run build.</p> : null}
      <label className="field voice-language"><span>Language you speak</span>
        <Select label="Language you speak" value={voice.language} onPick={language => setVoice({ language })} options={LANGUAGES} />
      </label>
    </>
  );
}

// Screen control needs two macOS permissions. The user grants them in System Settings, so the state is read again on return.
function ScreenSection() {
  const screen = useStore(s => s.app.screen);
  const [access, setAccess] = useState(null);
  const active = screen.on && screen.available;
  useEffect(() => {
    if (!active) return;
    const read = () => call('screen:status').then(setAccess, toast);
    read();
    window.addEventListener('focus', read);
    return () => window.removeEventListener('focus', read);
  }, [active]);
  return (
    <>
      <h3>Screen control</h3>
      <label className="check"><input type="checkbox" disabled={!screen.available} checked={screen.on} onChange={e => guard(() => call('prefs:set', { screen: e.target.checked }))()} /> Let models see and use other apps on this Mac</label>
      <p className="hint">Claude Code, Codex, API, and local models can look at one app’s window, click, scroll, and type in it. Orchestaff asks before the first look at each app and before every set of actions, in every access mode. The picture goes to the provider of the model. Press any key to stop a set of actions. Password managers, Keychain Access, System Settings, and Orchestaff itself are off limits.</p>
      {!screen.available ? <p className="hint warn">The screen helper is missing from this copy of Orchestaff. Install the Xcode Command Line Tools (xcode-select --install), then run npm run build.</p> : null}
      {active && access ? (
        <div className="shortcut-row screen-access">
          <Status ok={access.accessibility}>Accessibility (click and type)</Status>
          <Status ok={access.capture}>Screen Recording (pictures)</Status>
          {!access.accessibility || !access.capture ? <button className="btn sm" onClick={guard(() => call('screen:allow').then(setAccess))}>Ask macOS</button> : null}
        </div>
      ) : null}
      {active && access && !(access.accessibility && access.capture) ? <p className="hint">Turn Orchestaff on in System Settings → Privacy &amp; Security → Accessibility and Screen Recording. macOS can ask you to reopen Orchestaff. If a switch is already on, it belongs to an older copy: select Orchestaff in that list, click the minus button, then click Ask macOS again.</p> : null}
    </>
  );
}

// The Overseer plans on the model chosen in the menu and gives tasks to engineers. The user picks which models may be engineers.
function OverseerSection() {
  const prefs = useStore(s => s.app.preferences.overseer) || {};
  const [list, setList] = useState(null);
  useEffect(() => { call('overseer:candidates').then(setList, toast); }, []);
  const setOverseer = patch => guard(() => call('prefs:set', { overseer: { ...prefs, ...patch } }))();
  // Turning a model on removes it from exclude and adds it to include; turning it off does the opposite.
  const toggle = c => {
    const without = key => (prefs[key] || []).filter(x => x !== c.id);
    setOverseer(c.on ? { exclude: [...without('exclude'), c.id], include: without('include') } : { include: [...without('include'), c.id], exclude: without('exclude') });
    setList(list.map(x => (x.id === c.id ? { ...x, on: !c.on } : x)));
  };
  return (
    <>
      <h3>Overseer</h3>
      <p className="hint">Turn on Overseer in the model menu of a code conversation in git, then choose the model that plans. Claude Code, Codex, API, and local models can plan; a strong model plans best. The Overseer writes a plan and gives each task to an engineer, in its own git worktree. For each task, Orchestaff skips plans at 90% usage or higher and prefers a different plan from the Overseer's. You apply or discard the result.</p>
      <h3>Engineers</h3>
      <p className="hint">The models the Overseer may give tasks to. Engineers edit files and run commands, so only the models of your CLIs can be engineers. A CLI is on after it answered in one of your conversations.</p>
      <label className="check"><input type="checkbox" checked={!!prefs.allowUnknownUsage} onChange={e => setOverseer({ allowUnknownUsage: e.target.checked })} /> Allow CLI engineers when plan usage is unknown</label>
      <p className="hint">These engineers are a fallback. Orchestaff can only enforce plan budgets for reported windows. You can always select a model yourself.</p>
      {list?.length ? (
        <div className="overseer-models">
          {list.map(c => (
            <label key={c.id} className="check"><input type="checkbox" checked={c.on} onChange={() => toggle(c)} /> {c.label} <span className="muted">· {c.tier}</span></label>
          ))}
        </div>
      ) : list ? <p className="hint warn">No CLI is ready. Install Claude Code, Codex, or Antigravity.</p> : null}
    </>
  );
}

function GeneralPane() {
  const prefs = useStore(s => s.app.preferences);
  const [system, setSystem] = useState(prefs.systemPrompt);
  const setPref = patch => guard(() => call('prefs:set', patch))();
  return (
    <>
      <h2>General</h2>
      <h3>Appearance</h3>
      <div className="segmented" role="group" aria-label="Appearance">
        {['dark', 'light', 'system'].map(t => <button key={t} aria-pressed={prefs.theme === t} className={prefs.theme === t ? 'on' : ''} onClick={() => setPref({ theme: t })}>{t[0].toUpperCase() + t.slice(1)}</button>)}
      </div>
      <OverseerSection />
      <h3>Suggested replies</h3>
      <label className="check"><input type="checkbox" checked={!!prefs.suggestReplies} onChange={e => setPref({ suggestReplies: e.target.checked })} /> Suggest the next message for every model</label>
      <p className="hint">With this on, supported models make up to three suggestions. Only suggestions that fit on one line above the message box are shown. Each reply makes one extra short request. Claude Code and the Anthropic API use Claude Haiku for it. Other providers use the same model. API models use tokens; Claude Code and Codex use a little of your plan; Copilot and local models skip suggestions to save requests and loading time. Suggestions show as buttons above the message box, and the first shows in the empty box. While you type, the rest of a matching suggestion or earlier message shows in gray. Press Tab to use it.</p>
      <h3>Instructions for API and local models</h3>
      <textarea className="system-prompt" aria-label="Instructions for API and local models" rows={6} value={system} onChange={e => { setSystem(e.target.value); setPref({ systemPrompt: e.target.value }); }} onBlur={() => system !== prefs.systemPrompt && setPref({ systemPrompt: system })} placeholder="For example: Answer briefly. Use metric units." />
      <p className="hint">CLI agents use their own instructions, such as CLAUDE.md or AGENTS.md.</p>
      <VoiceSection />
      <ScreenSection />
      <DesktopSection />
      <h3>Privacy</h3>
      <p className="hint">Orchestaff has no account, no server of its own, and no analytics. Conversations, attached files, and settings stay in this Mac’s Application Support folder. Orchestaff encrypts only keys and sign-ins, so turn on FileVault to protect the rest.</p>
      <p className="hint">Your messages, attached files, and tool results go to the model you choose. If you change the model, the new one can get the earlier conversation. The Overseer also sends tasks to its engineers. Connectors that are on get the requests the model makes to them. Each provider, CLI, and connector has its own privacy policy.</p>
      <label className="check"><input type="checkbox" checked={prefs.autoConnect !== false} onChange={e => setPref({ autoConnect: e.target.checked })} /> Connect automatically for updates, skills, and model lists</label>
      <p className="hint">With this on, Orchestaff asks GitHub for new versions of Orchestaff and for skill listings and updates, and models.dev for the model list. It asks the Codex and Antigravity CLIs for their models. These requests contain no conversations. Skill requests use your GitHub CLI sign-in if you have one. With this off, Orchestaff does not tell you about new versions: use Check now above. Orchestaff still connects when you use a feature that needs it.</p>
      <p className="hint">If you delete a conversation, Orchestaff deletes its copy and its attached files. CLIs and providers keep their own history. The README lists every connection.</p>
    </>
  );
}

function SkillSettings() {
  const workspaces = useStore(s => s.app.workspaces);
  const current = useStore(s => s.ui.skillsPage || s.ui.workspaceId);
  const [selected, setSelected] = useState(current);
  const workspaceId = workspaces.find(w => w.id === selected)?.id || workspaces[0]?.id;
  return <>
    <h2>Skills</h2>
    <label className="skill-workspace">Workspace <Select label="Workspace" value={workspaceId} onPick={setSelected} options={workspaces.map(w => [w.id, w.name])} /></label>
    {workspaceId && <AdvancedSkills key={workspaceId} workspaceId={workspaceId} />}
  </>;
}

class ExtensionPage extends Component {
  state = { failed: false };
  static getDerivedStateFromError() { return { failed: true }; }
  render() { return this.state.failed ? <p>Additional settings unavailable.</p> : this.props.children; }
}

export default function Settings() {
  const ids = useStore(s => s.app.access?.settingsPages?.join(',') || '');
  const [pages, setPages] = useState([]);
  useEffect(() => {
    let canceled = false;
    if (ids) settingsPages(ids.split(',')).then(next => { if (!canceled) setPages(next); });
    return () => { canceled = true; };
  }, [ids]);
  const section = useStore(s => s.ui.settings);
  const additional = ids ? pages : [];
  const Page = additional.find(page => page.id === section)?.Component;
  const close = () => setUi({ settings: null });
  const box = useRef(null);
  useModal(box, close, { first: '[aria-current]' });
  return (
    <div className="overlay" onMouseDown={e => { if (e.target === e.currentTarget) close(); }} onKeyDown={e => { if (e.key === 'Escape' && !e.defaultPrevented) close(); }}>
      <div className="settings" role="dialog" aria-modal="true" aria-label="Settings" tabIndex={-1} ref={box}>
        <nav className="settings-nav" aria-label="Settings pages">
          {sections.map(s => <button key={s.id} aria-current={section === s.id ? 'page' : undefined} className={section === s.id ? 'on' : ''} onClick={() => setUi({ settings: s.id })}><s.icon size={15} /> {s.label}</button>)}
          {additional.map(page => <button key={page.id} aria-current={section === page.id ? 'page' : undefined} className={section === page.id ? 'on' : ''} onClick={() => setUi({ settings: page.id })}><page.icon size={15} /> {page.label}</button>)}
        </nav>
        <div className="settings-body">
          <button className="icon-btn settings-close" title="Close (Esc)" aria-label="Close Settings" onClick={close}><X size={16} /></button>
          {Page ? <ExtensionPage key={section}><Page /></ExtensionPage> : section === 'skills' ? <SkillSettings /> : section === 'connectors' ? <ConnectorsPane /> : section === 'general' ? <GeneralPane /> : section === 'usage' ? <UsagePane /> : section === 'subscriptions' ? <SubscriptionsPane /> : <ModelsPane />}
        </div>
      </div>
    </div>
  );
}
