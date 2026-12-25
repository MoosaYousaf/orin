import { Download, Trash2, X, HardDrive, Cpu, Boxes } from 'lucide-react';
import { useStore, call, guard, askConfirm, copyText, refresh, setUi, openMarket } from '../store.js';

const GB = 1e9;
const size = bytes => (bytes >= GB ? `${(bytes / GB).toFixed(bytes >= 10 * GB ? 0 : 1)} GB` : `${Math.max(1, Math.round(bytes / 1e6))} MB`);
function Bar({ value, label }) { return <div className="bar" role="progressbar" aria-label={label} aria-valuenow={Math.round(value * 100)}><i style={{ width: `${Math.round(Math.max(0, Math.min(1, value)) * 100)}%` }} /></div>; }

function Engine({ engine }) {
  const { installed, install, tools, server, tag } = engine;
  const ready = tools.cmake && tools.compiler;
  return (
    <li className="row local-engine">
      <Cpu size={15} />
      <div className="row-main">
        <strong>Local engine</strong>
        {install && !install.error ? <><span>{install.step}</span><Bar label="Local engine install" value={install.progress ?? 0} /></>
          : installed ? <span>llama.cpp {tag}{server ? ` · ${server.ready ? 'running' : 'loading'} ${server.model.split('/').pop()}` : ' · stopped'}</span>
          : <span>Runs the models on this Mac. Orchestaff builds it once from source (10 to 40 minutes).</span>}
        {install?.error ? <span className="hint warn">{install.error}</span> : null}
        {!installed && !install && !ready ? <span className="hint warn">Needs developer tools: {[!tools.compiler && 'the Xcode Command Line Tools', !tools.cmake && 'CMake'].filter(Boolean).join(' and ')}. Run <code>{tools.command}</code> in Terminal, then select <button className="link" onClick={guard(refresh)}>Check again</button>.</span> : null}
      </div>
      {install && !install.error ? <button className="btn sm" onClick={guard(() => call('local:cancel-install'))}>Cancel</button>
        : !installed && !ready ? <button className="btn sm" onClick={() => copyText(tools.command, 'Install command')}>Copy command</button>
        : !installed ? <button className="btn sm primary" onClick={guard(() => call('local:install-engine'))}>{install?.error ? 'Try again' : 'Install'}</button>
        : server ? <button className="btn sm" title="Free the memory the model uses" onClick={guard(() => call('local:unload'))}>Unload</button> : null}
    </li>
  );
}

export function LocalModels() {
  const local = useStore(s => s.app.local);
  const jobs = local.downloads.filter(j => j.state !== 'done');
  const ram = local.engine.memory;
  return (
    <>
      <h3>On this Mac</h3>
      <p className="hint">Models downloaded from the Model Library run here, with no account and no network use. This Mac has {Math.round(ram / 2 ** 30)} GB of memory: files up to about {size(ram * 0.45 - 0.6 * GB)} run well. Only one model is in memory at a time, and it unloads after 10 idle minutes.</p>
      <ul className="rows">
        <Engine engine={local.engine} />
        {local.models.map(m => (
          <li key={m.id} className="row">
            <HardDrive size={15} />
            <div className="row-main"><strong>{m.repo.split('/')[1].replace(/-GGUF$/i, '')} · {m.quant || 'GGUF'}</strong><span>{m.repo} · {size(m.size)}{local.engine.server?.model === m.id ? ' · in memory' : ''}</span></div>
            <button className="icon-btn sm" title="Delete from this Mac" aria-label={`Delete ${m.name} from this Mac`} onClick={guard(async () => { if (await askConfirm({ title: `Delete ${m.name}?`, message: `The ${size(m.size)} file is removed from this Mac. You can download it again.`, confirmLabel: 'Delete', danger: true })) await call('local:remove', m.id); })}><Trash2 size={13} /></button>
          </li>
        ))}
        {jobs.map(j => (
          <li key={j.id} className="row">
            <Download size={15} />
            <div className="row-main"><strong>{j.name}</strong>{j.state === 'failed' ? <span className="hint warn">{j.error}</span> : <><span>{size(j.done)} of {size(j.size)}</span><Bar label={`Download of ${j.name}`} value={j.size ? j.done / j.size : 0} /></>}</div>
            <button className="icon-btn sm" title={j.state === 'failed' ? 'Dismiss' : 'Cancel the download'} aria-label={`${j.state === 'failed' ? 'Dismiss' : 'Cancel the download of'} ${j.name}`} onClick={guard(() => call('local:cancel', j.id))}><X size={13} /></button>
          </li>
        ))}
      </ul>
      {!local.models.length && !jobs.length ? <p className="muted">No models on this Mac yet.</p> : null}
      <button className="btn" onClick={() => { setUi({ settings: null }); openMarket('open'); }}><Boxes size={14} /> Find models in the Model Library</button>
    </>
  );
}
