import { createContext, useEffect, useRef, useState } from 'react';
import { ChevronUp, ChevronDown, X } from 'lucide-react';

export const DetailsQuery = createContext('');
const MAX = 1000;
const BLOCK = 'p, li, td, th, pre, blockquote, h1, h2, h3, h4, h5, h6, div, button, label, summary';

// Every case-insensitive match of the query in the visible text of the window, as Ranges. A match can cross element
// boundaries (for example **bold** text inside a sentence). Typed text is found through the composer's mirror,
// which repeats the text of the message box behind it.
// opacity: false counts transparent text as visible, for text that is still fading in (a new last message starts at opacity 0).
export function find(root, query, { opacity = true } = {}) {
  if (!root || !query) return [];
  const nodes = [], starts = [], seen = new Map();
  const visible = el => {
    if (!seen.has(el)) seen.set(el, el.checkVisibility ? el.checkVisibility({ visibilityProperty: true, opacityProperty: opacity }) : el.getClientRects().length > 0);
    return seen.get(el);
  };
  let text = '';
  const walker = document.createTreeWalker(root, NodeFilter.SHOW_TEXT, {
    acceptNode: n => (!n.data.trim() || n.parentElement?.closest('.find-bar, .prompt-library, .ghost-rest, script, style, svg, textarea') || !visible(n.parentElement) ? NodeFilter.FILTER_REJECT : NodeFilter.FILTER_ACCEPT)
  });
  // Text of inline elements (bold, code, links) joins its sentence; a boundary between blocks is a stop, so a match
  // never joins two lines, cells, or labels.
  let block = null;
  for (let n = walker.nextNode(); n; n = walker.nextNode()) {
    const own = n.parentElement.closest(BLOCK);
    if (block && own !== block) text += '\u0000';
    block = own;
    nodes.push(n); starts.push(text.length); text += n.data;
  }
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

// Scrolls the nearest scrolling box so the match sits in its middle. In a conversation the composer covers the
// bottom of the scroller, so that part does not count as visible.
function reveal(range) {
  let box = range.startContainer.parentElement;
  while (box && !(box.scrollHeight > box.clientHeight + 1 && /auto|scroll/.test(getComputedStyle(box).overflowY))) box = box.parentElement;
  if (!box) return;
  const r = range.getBoundingClientRect(), view = box.getBoundingClientRect();
  const bottom = view.bottom - (box.matches('.scroller') ? parseFloat(getComputedStyle(box).getPropertyValue('--composer-h')) || 0 : 0);
  if (r.top < view.top + 8 || r.bottom > bottom - 8) box.scrollTop += r.top - (view.top + (bottom - view.top) / 2);
}

// Find in the window (⌘F): the main view and text being typed. Matches are painted with the CSS
// Custom Highlight API, so the page is not changed. Enter or ⌘G goes to the next match, Shift+Enter or ⇧⌘G to the
// previous one, and Esc closes the bar.
export function FindBar({ onClose, onDetails }) {
  const [include, setInclude] = useState(false);
  const [query, setQuery] = useState('');
  useEffect(() => {
    const timer = setTimeout(() => onDetails(include ? query.trim().toLowerCase() : ''), include ? 180 : 0);
    return () => clearTimeout(timer);
  }, [include, query, onDetails]);
  useEffect(() => () => onDetails(''), [onDetails]);
  const [matches, setMatches] = useState([]);
  const [index, setIndex] = useState(0);
  const input = useRef(null);
  const jump = useRef(true); // scroll to the current match after the next search

  // Search again when the query changes and when the window changes (new output, typing, another conversation).
  useEffect(() => {
    const root = document.querySelector('main.main');
    const run = () => { const found = find(root, query.trim()); setMatches(found); setIndex(i => (found.length ? Math.min(i, found.length - 1) : 0)); };
    jump.current = true;
    setIndex(0);
    run();
    let timer;
    const observer = new MutationObserver(() => {
      if (!query.trim()) return;
      if (!timer) timer = setTimeout(() => { timer = null; run(); }, 150);
    });
    if (root) observer.observe(root, { childList: true, subtree: true, characterData: true });
    return () => { observer.disconnect(); clearTimeout(timer); };
  }, [query]);

  useEffect(() => {
    if (!window.CSS?.highlights) return;
    CSS.highlights.set('orin-find', new Highlight(...matches));
    if (matches[index]) CSS.highlights.set('orin-find-current', new Highlight(matches[index]));
    else CSS.highlights.delete('orin-find-current');
    if (matches[index] && jump.current) { jump.current = false; reveal(matches[index]); }
  }, [matches, index]);
  useEffect(() => () => { CSS.highlights?.delete('orin-find'); CSS.highlights?.delete('orin-find-current'); }, []);

  const step = by => { if (!matches.length) return; jump.current = true; setIndex(i => (i + by + matches.length) % matches.length); };
  const stepRef = useRef(step);
  stepRef.current = step;
  useEffect(() => {
    const on = e => {
      if (e.detail === 'open') { input.current?.focus(); input.current?.select(); }
      else stepRef.current(e.detail === 'prev' ? -1 : 1);
    };
    window.addEventListener('orin-find', on);
    return () => window.removeEventListener('orin-find', on);
  }, []);

  return (
    <div className="find-bar" role="search" onKeyDown={e => {
      if (e.key === 'Escape') { e.preventDefault(); e.stopPropagation(); onClose(); }
    }}>
      <input ref={input} autoFocus value={query} placeholder="Find in main view" aria-label="Find in window" spellCheck={false}
        onChange={e => setQuery(e.target.value)}
        onKeyDown={e => {
          if (e.key === 'Enter') { e.preventDefault(); step(e.shiftKey ? -1 : 1); }
        }} />
      <label title="Temporarily reveal matching tools and thinking"><input type="checkbox" checked={include} onChange={e => { setInclude(e.target.checked); jump.current = true; input.current?.focus(); }} />Details</label>
      <span className="find-count" aria-live="polite">{query.trim() ? (matches.length ? `${index + 1}/${matches.length}${matches.length >= MAX ? '+' : ''}` : 'No results') : ''}</span>
      <button className="icon-btn" title="Previous (⇧⌘G)" aria-label="Previous match" disabled={!matches.length} onClick={() => step(-1)}><ChevronUp size={15} /></button>
      <button className="icon-btn" title="Next (⌘G)" aria-label="Next match" disabled={!matches.length} onClick={() => step(1)}><ChevronDown size={15} /></button>
      <button className="icon-btn" title="Close (Esc)" aria-label="Close find" onClick={onClose}><X size={15} /></button>
    </div>
  );
}
