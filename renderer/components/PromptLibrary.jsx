import { useRef, useState } from 'react';
import { BookOpen, Bookmark, Heart, Star, X } from 'lucide-react';
import { call, copyText, toast, askText } from '../store.js';
import { blanks, fill } from '../blanks.mjs';

// Starter prompts. {{name}} is a blank: Orin asks for its value when the prompt is chosen.
const picks = [
  'Trace this bug from user action to the first incorrect state: {{bug}}. Reproduce it, write a failing regression test, then make the smallest fix and rerun the test.',
  'Review the current diff for regressions. Rank findings by impact, cite file and line, and include a concrete reproduction for each. Do not edit files.',
  'Map the path from {{UI control}} to persistent storage. Identify who owns each state transition and where cancellation or retries can lose data.',
  'Compare two implementation approaches for {{change}} against the same constraints. Recommend one, list the tradeoffs, and outline a reversible first change. Wait before editing.',
  'Profile {{workflow}} with a small and a large input. Identify the dominant cost, change one thing, then report before and after measurements.',
  'Write a handoff covering the goal, decisions, files changed, tests run, remaining uncertainty, and the next useful step. Omit credentials and private data.'
];
const tabs = ['Picks', 'Favorites', 'Saved', 'Recent', 'Community'];
const textOf = m => m.parts.filter(p => p.type === 'text').map(p => p.text).join('\n\n');

// Asks for each blank in order. Null when the user cancels one.
async function fillBlanks(body) {
  const values = {};
  for (const name of blanks(body)) {
    const value = await askText(`Fill in “${name}”`);
    if (value === null) return null;
    values[name] = value;
  }
  return fill(body, values);
}

// The book between the access and model controls. The library lives in main (electron/prompts.js);
// Recent comes from this conversation's own messages.
export function PromptLibrary({ draft, messages, insert }) {
  const modal = useRef(null);
  const [data, setData] = useState(null);
  const [tab, setTab] = useState('Picks');
  const [query, setQuery] = useState('');
  const [notice, setNotice] = useState('');
  const [pack, setPack] = useState('');
  const open = async () => {
    try { setData(await call('prompts:get')); } catch (error) { toast(error); return; }
    setNotice(''); setQuery(''); setPack('');
    modal.current.showModal();
    requestAnimationFrame(() => modal.current?.querySelector('input')?.focus());
  };
  // Every change returns the whole library; an error shows in the status line.
  const change = async (channel, ...args) => {
    try { setData(await call(channel, ...args)); setNotice(''); return true; } catch (error) { setNotice(String(error?.message || error).replace(/^Error invoking remote method '[^']+': (Error: )?/, '')); return false; }
  };
  const select = name => { setTab(name); setQuery(''); setNotice(''); };
  const choose = async body => {
    modal.current.close();
    const filled = await fillBlanks(body);
    if (filled !== null) insert(filled);
  };
  const recent = () => [...new Set(messages.filter(m => m.role === 'user').reverse().map(textOf).filter(s => s.trim()))].slice(0, 30);
  const source = data && ({ Picks: picks, Favorites: data.favorites, Saved: data.saved, Community: data.community }[tab] ?? recent());
  const rows = source?.filter(s => s.toLowerCase().includes(query.trim().toLowerCase()));
  return <>
    <button className="icon-btn tip" data-tip="Prompt library" aria-label="Prompt library" aria-haspopup="dialog" onClick={open}><BookOpen size={16} /></button>
    <dialog className={data ? 'prompt-library dialog' : 'prompt-library'} ref={modal} aria-label="Prompt library" onClose={() => setData(null)}
      onClick={e => { if (e.target === modal.current) modal.current.close(); }}>
      {data && <section>
        <header><strong>Prompt library</strong><span className="grow" />
          <button className="btn" disabled={!draft.trim() || data.saved.includes(draft)} onClick={async () => { if (await change('prompts:add', 'saved', draft)) select('Saved'); }}>Save draft</button>
          <button className="icon-btn" aria-label="Close library" onClick={() => modal.current.close()}><X size={16} /></button>
        </header>
        <input type="search" aria-label="Search prompts" placeholder="Search prompts" value={query} onChange={e => setQuery(e.target.value)} />
        <nav>{tabs.map(name => <button key={name} aria-pressed={name === tab} onClick={() => select(name)}>{name}</button>)}</nav>
        {tab === 'Community' && <>
          <small>Imported packs and likes stay on this Mac. Review the text before you send it.</small>
          <header><input aria-label="Prompt pack" placeholder='Paste a pack like ["Review my diff"]' value={pack} onChange={e => setPack(e.target.value)} />
            <button className="btn" disabled={!pack.trim()} onClick={async () => { if (await change('prompts:import', pack)) { setPack(''); setQuery(''); } }}>Import</button></header>
        </>}
        {tab === 'Recent' && <small>Last 30 distinct inputs in this conversation, text only</small>}
        <div className="prompt-list">
          {!rows.length && <p>{query ? 'No matching prompts.' : tab === 'Community' ? 'Import a pack, or copy one from Saved to share it.' : 'No prompts here yet.'}</p>}
          {rows.map(body => <article key={body}>
            <button className="prompt-body" title={blanks(body).length ? 'Fill in the blanks, then add to the draft' : 'Add to the draft'} onClick={() => choose(body)}>{body}</button>
            <button className="icon-btn" title="Favorite" aria-label="Favorite" aria-pressed={data.favorites.includes(body)} onClick={() => change('prompts:toggle', 'favorites', body)}><Star size={15} /></button>
            <button className="icon-btn" title="Save" aria-label="Save prompt" aria-pressed={data.saved.includes(body)} onClick={() => change('prompts:toggle', 'saved', body)}><Bookmark size={15} /></button>
            {tab === 'Saved' && <button className="btn" onClick={async () => setNotice(await copyText(JSON.stringify([body]), 'Prompt pack') ? 'Prompt pack copied.' : 'Copy failed.')}>Copy pack</button>}
            {tab === 'Community' && <>
              <button className="icon-btn" title="Like" aria-label="Like" aria-pressed={data.liked.includes(body)} onClick={() => change('prompts:toggle', 'liked', body)}><Heart size={15} /></button>
              <button className="icon-btn" title="Remove from community" aria-label="Remove from community" onClick={() => change('prompts:remove-community', body)}><X size={15} /></button>
            </>}
          </article>)}
        </div>
        <small role="status">{notice || 'Choose a prompt to add it to your draft. {{name}} marks a blank. You decide when to send.'}</small>
      </section>}
    </dialog>
  </>;
}
