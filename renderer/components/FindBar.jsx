import { useEffect, useRef, useState } from 'react';
import { ChevronUp, ChevronDown, X } from 'lucide-react';

const MAX = 1000;

// Every case-insensitive match of the query in the text under root, as Ranges. A match can cross element
// boundaries (for example **bold** text inside a sentence). Collapsed thinking and tool output are not in the page.
function find(root, query) {
  if (!root || !query) return [];
  const nodes = [], starts = [];
  let text = '';
  const walker = document.createTreeWalker(root, NodeFilter.SHOW_TEXT, { acceptNode: n => (n.parentElement?.closest('.find-bar, script, style') ? NodeFilter.FILTER_REJECT : NodeFilter.FILTER_ACCEPT) });
  for (let n = walker.nextNode(); n; n = walker.nextNode()) { nodes.push(n); starts.push(text.length); text += n.data; }
  const haystack = text.toLowerCase(), needle = query.toLowerCase();
  const at = offset => { let lo = 0, hi = nodes.length - 1; while (lo < hi) { const mid = (lo + hi + 1) >> 1; if (starts[mid] <= offset) lo = mid; else hi = mid - 1; } return lo; };
  const ranges = [];
  for (let i = haystack.indexOf(needle); i >= 0 && ranges.length < MAX; i = haystack.indexOf(needle, i + needle.length)) {
    const a = at(i), b = at(i + needle.length - 1);
    const range = document.createRange();
    range.setStart(nodes[a], i - starts[a]);
    range.setEnd(nodes[b], i + needle.length - starts[b]);
    ranges.push(range);
  }
  return ranges;
}

// Find in the conversation (⌘F). Matches are painted with the CSS Custom Highlight API, so the page is not changed.
// Enter or ⌘G goes to the next match, Shift+Enter or ⇧⌘G to the previous one, and Esc closes the bar.
export function FindBar({ root, scroller, active, onClose }) {
  const [query, setQuery] = useState('');
  const [matches, setMatches] = useState([]);
  const [index, setIndex] = useState(0);
  const input = useRef(null);
  const jump = useRef(true); // scroll to the current match after the next search

  // Search again when the query changes and when the conversation changes (new output, loaded messages).
  useEffect(() => {
    const run = () => { const found = find(root.current, query.trim()); setMatches(found); setIndex(i => (found.length ? Math.min(i, found.length - 1) : 0)); };
    jump.current = true;
    setIndex(0);
    run();
    let timer;
    const observer = new MutationObserver(() => { clearTimeout(timer); timer = setTimeout(run, 150); });
    if (root.current) observer.observe(root.current, { childList: true, subtree: true, characterData: true });
    return () => { observer.disconnect(); clearTimeout(timer); };
  }, [query, root]);

  useEffect(() => {
    if (!window.CSS?.highlights) return;
    CSS.highlights.set('orin-find', new Highlight(...matches));
    if (matches[index]) CSS.highlights.set('orin-find-current', new Highlight(matches[index]));
    else CSS.highlights.delete('orin-find-current');
    const range = matches[index], box = scroller.current;
    if (range && box && jump.current) {
      jump.current = false;
      const r = range.getBoundingClientRect(), view = box.getBoundingClientRect();
      const bottom = view.bottom - (parseFloat(getComputedStyle(box).getPropertyValue('--composer-h')) || 0);
      if (r.top < view.top + 8 || r.bottom > bottom - 8) box.scrollTop += r.top - (view.top + (bottom - view.top) / 2);
    }
  }, [matches, index, scroller]);
  useEffect(() => () => { CSS.highlights?.delete('orin-find'); CSS.highlights?.delete('orin-find-current'); }, []);

  const step = by => { if (!matches.length) return; jump.current = true; setIndex(i => (i + by + matches.length) % matches.length); };
  const stepRef = useRef(step), activeRef = useRef(active);
  stepRef.current = step;
  activeRef.current = active;
  useEffect(() => {
    const on = e => {
      if (!activeRef.current) return;
      if (e.detail === 'open') { input.current?.focus(); input.current?.select(); }
      else stepRef.current(e.detail === 'prev' ? -1 : 1);
    };
    window.addEventListener('orin-find', on);
    return () => window.removeEventListener('orin-find', on);
  }, []);

  return (
    <div className="find-bar" role="search">
      <input ref={input} autoFocus value={query} placeholder="Find in conversation" aria-label="Find in conversation" spellCheck={false}
        onChange={e => setQuery(e.target.value)}
        onKeyDown={e => {
          if (e.key === 'Enter') { e.preventDefault(); step(e.shiftKey ? -1 : 1); }
          if (e.key === 'Escape') { e.preventDefault(); e.stopPropagation(); onClose(); }
        }} />
      <span className="find-count" aria-live="polite">{query.trim() ? (matches.length ? `${index + 1}/${matches.length}${matches.length >= MAX ? '+' : ''}` : 'No results') : ''}</span>
      <button className="icon-btn" title="Previous (⇧⌘G)" aria-label="Previous match" disabled={!matches.length} onClick={() => step(-1)}><ChevronUp size={15} /></button>
      <button className="icon-btn" title="Next (⌘G)" aria-label="Next match" disabled={!matches.length} onClick={() => step(1)}><ChevronDown size={15} /></button>
      <button className="icon-btn" title="Close (Esc)" aria-label="Close find" onClick={onClose}><X size={15} /></button>
    </div>
  );
}
