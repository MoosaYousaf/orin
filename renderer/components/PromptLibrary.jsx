import { useRef, useState } from 'react';
import { Bookmark, Heart, Star, X, RefreshCw, Upload, Flag } from 'lucide-react';
import { call, copyText, toast, askText, askConfirm } from '../store.js';
import { blanks, fill } from '../blanks.mjs';

const tabs = ['Favorites', 'Saved', 'Recent', 'Community'];
const textOf = m => m.parts.filter(p => p.type === 'text').map(p => p.text).join('\n\n');
const clean = error => String(error?.message || error).replace(/^Error invoking remote method '[^']+': (Error: )?/, '');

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
// A bookcase with one shelf: two books stand and one leans on the top shelf, two stand below. It is drawn on a
// 16-unit grid with lines on pixel centers, so it stays sharp at 16 px on a 1x display. The stroke matches a
// 16 px Lucide icon (2 units on 24 = 1.33 px).
function BookshelfIcon() {
  return (
    <svg className="bookshelf-icon" width="16" height="16" viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.33" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
      <rect x="1.5" y="1.5" width="13" height="13" rx="1" />
      <path d="M1.5 8.5h13" />
      <path d="M4.5 4v4.5" /><path d="M7.5 4.5v4" /><path d="m9.5 4.5 2 4" />
      <path d="M8.5 11v3.5" /><path d="M11.5 11.5v3" />
    </svg>
  );
}

export function PromptLibrary({ draft, messages, insert }) {
  const modal = useRef(null);
  const [data, setData] = useState(null);
  const [tab, setTab] = useState('Favorites');
  const [query, setQuery] = useState('');
  const [notice, setNotice] = useState('');
  const [pack, setPack] = useState('');
  // The GitHub market: { items, error } once loaded; null while loading or before the Community tab opens.
  const [market, setMarket] = useState(null);
  const [marketError, setMarketError] = useState('');
  const loadMarket = async refresh => {
    setMarketError('');
    try { const result = await call('prompt-market:list', refresh); setMarket(result); if (result.error) setMarketError(result.error); }
    catch (error) { setMarket({ items: [] }); setMarketError(clean(error)); }
  };
  const open = async () => {
    try { setData(await call('prompts:get')); } catch (error) { toast(error); return; }
    setNotice(''); setQuery(''); setPack(''); setMarket(null);
    if (tab === 'Community') loadMarket(false);
    modal.current.showModal();
    requestAnimationFrame(() => modal.current?.querySelector('input')?.focus());
  };
  // Every change returns the whole library; an error shows in the status line.
  const change = async (channel, ...args) => {
    try { setData(await call(channel, ...args)); setNotice(''); return true; } catch (error) { setNotice(clean(error)); return false; }
  };
  const select = name => { setTab(name); setQuery(''); setNotice(''); if (name === 'Community' && !market) loadMarket(false); };
  const like = async item => {
    const on = !data.liked.includes(`gh#${item.number}`);
    try { const result = await call('prompt-market:like', item.number, on); setData(result.library); setMarket({ items: result.items }); setNotice(''); }
    catch (error) { setNotice(clean(error)); }
  };
  // A report is a public 👎 on GitHub. Reported prompts are hidden; the prompt gate removes them for everyone.
  const report = async item => {
    modal.current.close();
    if (!await askConfirm({ title: 'Report this prompt?', confirmLabel: 'Report', danger: true, message: 'Orin adds a 👎 with your GitHub account (others can see it) and hides the prompt here. Prompts with 3 or more reports, and more reports than likes, are removed from the market.' })) return;
    try { await call('prompt-market:report', item.number); toast('Reported. The prompt is hidden.'); } catch (error) { toast(error); }
  };
  // Publishing makes the text public on GitHub, so Orin names the place and asks first.
  const publish = async body => {
    modal.current.close();
    const title = await askText('Name the prompt for the community', body.replace(/\s+/g, ' ').trim().slice(0, 60));
    if (title === null) return;
    if (!await askConfirm({ title: 'Publish this prompt on GitHub?', confirmLabel: 'Publish', message: 'Orin opens a public issue in the Orin repository with your GitHub account. Anyone can read it. An automatic check lists it in a minute or two, or closes it with the reason.' })) return;
    try { const url = await call('prompt-market:publish', title, body); toast(url ? `Published for review: ${url}` : 'Published for review.'); } catch (error) { toast(error); }
  };
  const choose = async body => {
    modal.current.close();
    const filled = await fillBlanks(body);
    if (filled !== null) insert(filled);
  };
  const recent = () => [...new Set(messages.filter(m => m.role === 'user').reverse().map(textOf).filter(s => s.trim()))].slice(0, 30);
  const source = data && ({ Favorites: data.favorites, Saved: data.saved, Community: data.community }[tab] ?? recent());
  const rows = source?.filter(s => s.toLowerCase().includes(query.trim().toLowerCase()));
  return <>
    <button className="chip prompt-library-btn" aria-label="Prompt library" aria-haspopup="dialog" onClick={open}><BookshelfIcon />Prompt library</button>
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
          <header><small>From GitHub: prompts that passed the automatic check. Review the text before you send it.</small><span className="grow" />
            <button className="icon-btn" aria-label="Reload community prompts" title="Reload" onClick={() => { setMarket(null); loadMarket(true); }}><RefreshCw size={14} /></button></header>
          {marketError ? <small role="alert">{marketError}</small> : null}
        </>}
        {tab === 'Recent' && <small>Last 30 distinct inputs in this conversation, text only</small>}
        <div className="prompt-list">
          {tab === 'Community' && !market ? <p>Loading community prompts…</p> : null}
          {tab === 'Community' && market?.items.filter(i => `${i.title}\n${i.text}`.toLowerCase().includes(query.trim().toLowerCase())).map(item => <article key={`gh${item.number}`} className="market-prompt">
            <button className="prompt-body" title={`By ${item.author}. Add to the draft`} onClick={() => choose(item.text)}><strong>{item.title.replace(/^Prompt:\s*/i, '')}</strong>{'\n'}{item.text}</button>
            <button className="icon-btn like-count" title="Like on GitHub" aria-label="Like on GitHub" aria-pressed={data.liked.includes(`gh#${item.number}`)} onClick={() => like(item)}><Heart size={15} /><span>{item.likes}</span></button>
            <button className="icon-btn" title="Favorite" aria-label="Favorite" aria-pressed={data.favorites.includes(item.text)} onClick={() => change('prompts:toggle', 'favorites', item.text)}><Star size={15} /></button>
            <button className="icon-btn" title="Save" aria-label="Save prompt" aria-pressed={data.saved.includes(item.text)} onClick={() => change('prompts:toggle', 'saved', item.text)}><Bookmark size={15} /></button>
            <button className="icon-btn" title="Report" aria-label="Report" onClick={() => report(item)}><Flag size={15} /></button>
          </article>)}
          {tab === 'Community' && market && !market.items.length && !marketError ? <p>No reviewed prompts yet. Publish one from Saved.</p> : null}
          {tab === 'Community' && <>
            <small className="prompt-section">Imported packs (on this Mac)</small>
            <header className="pack-import"><input aria-label="Prompt pack" placeholder='Paste a pack like ["Review my diff"]' value={pack} onChange={e => setPack(e.target.value)} />
              <button className="btn" disabled={!pack.trim()} onClick={async () => { if (await change('prompts:import', pack)) { setPack(''); setQuery(''); } }}>Import</button></header>
          </>}
          {!rows.length && tab !== 'Community' && <p>{query ? 'No matching prompts.' : 'No prompts here yet.'}</p>}
          {rows.map(body => <article key={body}>
            <button className="prompt-body" title={blanks(body).length ? 'Fill in the blanks, then add to the draft' : 'Add to the draft'} onClick={() => choose(body)}>{body}</button>
            <button className="icon-btn" title="Favorite" aria-label="Favorite" aria-pressed={data.favorites.includes(body)} onClick={() => change('prompts:toggle', 'favorites', body)}><Star size={15} /></button>
            <button className="icon-btn" title="Save" aria-label="Save prompt" aria-pressed={data.saved.includes(body)} onClick={() => change('prompts:toggle', 'saved', body)}><Bookmark size={15} /></button>
            {tab === 'Saved' && <>
              <button className="icon-btn" title="Publish to the community on GitHub" aria-label="Publish" onClick={() => publish(body)}><Upload size={15} /></button>
              <button className="btn" onClick={async () => setNotice(await copyText(JSON.stringify([body]), 'Prompt pack') ? 'Prompt pack copied.' : 'Copy failed.')}>Copy pack</button>
            </>}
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
